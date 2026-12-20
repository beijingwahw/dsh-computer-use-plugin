import {searchPoint,type PointSearch} from './browserPointSearch';
import {pointAdjustment,isPlacement,type Adjustment} from './browserPointRefinement';
import {pointCalibration} from './browserPointCalibration';
import {getSharp} from '../_legacyDeps';
import {middle,planStroke,pointError,toleranceOf,type Diagram,type Spatial,type Stroke,type XY} from './browserSpatial';
import {dispatchStroke,strokeLog,type StrokeLog} from './browserStroke';
import type {PreparedBrowserClick} from './browserTarget';
import type {WebBrowserTransport} from './webBrowser';

type Refinement={search?:PointSearch;policy?:'minimax';attempted:boolean;verified:boolean;predicted?:Adjustment['predicted'];delta?:XY;second?:StrokeLog};
type Binding={signature:string;stage:'gesture'|'adjust'|'submit';refinement?:Refinement;live:()=>boolean;log:StrokeLog;path:Stroke;prediction?:{unit:'deg'|'px';value:number;limit?:number};accept?:()=>void};
const bindings=new WeakMap<PreparedBrowserClick,Binding>();
export function spatialBinding(action:PreparedBrowserClick,spec?:Spatial,label?:string){
  const b=bindings.get(action);
  if(!b || !b.live() || b.signature!==JSON.stringify([spec,label]))return undefined;
  const {stage,path,log}=b;
  return {stage,...(b.refinement?{refinement:structuredClone(b.refinement)}:{}),kind:path.points.length===1?'click' as const:'drag' as const,
    start:{...path.points[0]},end:{...path.points[path.points.length-1]},count:path.points.length,
    ...(b.prediction?{prediction:{...b.prediction}}:{}),receipt:structuredClone(log)};
}
export function acceptCalibratedPoint(action:PreparedBrowserClick){
  const b=bindings.get(action);
  if(b?.stage==='gesture' && b.live())b.accept?.();
}
export const isSpatialAction=(action:PreparedBrowserClick)=>bindings.has(action);
type Port={
  live:()=>boolean;
  request:WebBrowserTransport['request'];
  stage:(name:string,...args:unknown[])=>Promise<unknown>;
  hit:(p:XY)=>Promise<boolean>;
  stable:()=>Promise<boolean>;
  checkPage:()=>Promise<void>;
  terminal:PreparedBrowserClick;
  refinement?:boolean;
  pointSearch?:boolean;
  calibration?:Parameters<typeof pointCalibration>[0];
};

// Compare only pixels in the visible drawing surface. Do not persist raw
// images. Use lossless captures so a changed preview cannot pass by tolerance.
async function pixels(scene:Diagram,port:Port){
  const r=scene.box;
  const left=Math.floor(r.x),top=Math.floor(r.y);
  const w=Math.ceil(r.x+r.w)-left,h=Math.ceil(r.y+r.h)-top;
  await port.checkPage();
  // Chromium may override device scale while taking a clipped screenshot.
  // Capture the viewport without emulation changes, then crop in memory.
  const raw=await port.request('Page.captureScreenshot',{format:'png',fromSurface:true,
    captureBeyondViewport:false}) as {data?:unknown};
  if(typeof raw?.data!=='string'||raw.data.length>16000000)throw new Error('Invalid drawing sample');
  const sharp=await getSharp();
  const image=sharp(Buffer.from(raw.data,'base64'),{limitInputPixels:24000000});
  const meta=await image.metadata();
  const sx=meta.width/scene.width,sy=meta.height/scene.height;
  if(meta.format!=='png'||sx<.5||sx>5||Math.abs(sx-sy)>.01)throw new Error('Unexpected viewport dimensions');
  const rgb=await image.extract({left:Math.round(left*sx),top:Math.round(top*sy),
    width:Math.round((left+w)*sx)-Math.round(left*sx),height:Math.round((top+h)*sy)-Math.round(top*sy)})
    .removeAlpha().resize(w,h,{fit:'fill'}).raw().toBuffer();
  if(rgb.length!==3*w*h)throw new Error('Unexpected color channels');
  // A separately bound terminal button may overlap the edge of the SVG.
  // Exclude its exact CSS footprint from the comparison. Every waypoint
  // must still pass both the browser paint probe and the SVG hit test.
  const button=port.terminal.proof;
  const x0=Math.max(left,Math.floor(button.x*scene.width)),y0=Math.max(top,Math.floor(button.y*scene.height));
  const x1=Math.min(left+w,Math.ceil((button.x+button.w)*scene.width)),y1=Math.min(top+h,Math.ceil((button.y+button.h)*scene.height));
  if(x1>x0 && y1>y0){
    if((x1-x0)*(y1-y0)>w*h*.08)throw new Error('Excessive overlap');
    for(let y=y0;y<y1;y++)rgb.fill(0,3*((y-top)*w+x0-left),3*((y-top)*w+x1-left));
  }
  const at=(p:XY)=>3*((Math.round(p.y)-top)*w+Math.round(p.x)-left);
  await port.checkPage();
  return {rgb,at,w,h};
}
type Sample=Awaited<ReturnType<typeof pixels>>;
function visible(scene:Diagram,image:Sample){
  const {rgb,at}=image;
  return scene.marks.every(m=>{
    if(m.kind==='line'){
      if(!m.ends)return false;
      const [a,b]=m.ends;
      const l=Math.hypot(b.x-a.x,b.y-a.y);
      if(l<1)return false;
      const nx=(a.y-b.y)/l,ny=(b.x-a.x)/l;
      // Check contrast across the line, including thin antialiased strokes.
      return [.25,.5,.75].every(t=>{
        const samples=[-3,-1,0,1,3].map(k=>at({x:a.x+(b.x-a.x)*t+nx*k,y:a.y+(b.y-a.y)*t+ny*k}));
        return [0,1,2].some(j=>{
          const v=samples.map(i=>rgb[i+j]);
          return Math.max(...v)-Math.min(...v)>24;
        });
      });
    }
    const c=middle(m);
    let contrast=0;
    for(let i=0;i<12;i++){
      const t=i*Math.PI/6;
      const a=at(c);
      let different=false;
      for(const k of [-1,0,1,2]){
        const factor=m.kind==='rect'?Math.max(Math.abs(Math.cos(t)),Math.abs(Math.sin(t))):1;
        const b=at({x:c.x+Math.cos(t)/factor*(m.w/2+k),y:c.y+Math.sin(t)/factor*(m.h/2+k)});
        if([0,1,2].some(j=>Math.abs(rgb[a+j]-rgb[b+j])>24))different=true;
      }
      if(different)contrast++;
    }
    return contrast>=3;
  });
}

function changedAlongStroke(spec:Spatial,path:Stroke,before:Sample,after:Sample,scene:Diagram){
  if(before.w!==after.w||before.h!==after.h)return false;
  const {w,h,at,rgb}=before;
  const changed=(p:XY,radius:number)=>{
    const index=at(p)/3,x=index%w,y=Math.floor(index/w);
    let count=0;
    for(let v=Math.max(0,y-radius);v<=Math.min(h-1,y+radius);v++){
      for(let u=Math.max(0,x-radius);u<=Math.min(w-1,x+radius);u++){
        const n=(v*w+u)*3;
        if(Math.max(Math.abs(rgb[n]-after.rgb[n]),Math.abs(rgb[n+1]-after.rgb[n+1]),
           Math.abs(rgb[n+2]-after.rgb[n+2]))>20)count++;
      }
    }
    return count;
  };
  if(spec.op==='move'||spec.op==='place'){
    // Translated white shapes can change only at their outlines.
    const m=spec.op==='place'?scene.marks.find(m=>m.kind==='circle')!:scene.marks[0];
    const radius=Math.ceil(Math.max(m.w,m.h)/2)+2;
    return changed(path.aim,radius)>=8 && changed(path.center,radius)>=8;
  }
  if(path.points.length===1)return changed(path.aim,6)>=5;
  return path.points.filter(p=>changed(p,path.radius?5:3)>=2).length>=path.points.length*.7;
}

export async function prepareSpatial(spec:Spatial,label:string,port:Port):Promise<PreparedBrowserClick>{
  const {terminal,stage,live}=port;
  const scene=await stage('diagram') as Diagram;
  const planned=planStroke(spec,scene);
  if(!planned||!terminal.proof.point||scene.width!==terminal.proof.point.width||scene.height!==terminal.proof.point.height)
    throw new Error('Ambiguous diagram');
  const relation=pointError(spec,scene,planned.points[0]);
  const limit=toleranceOf(spec);
  const prediction=relation?{unit:relation.unit,value:Math.ceil(relation.value*1e6)/1e6,
    ...(limit===undefined?{}:{limit})}:undefined;
  const calibration=pointCalibration(port.calibration,spec,label,scene,planned);
  const path=calibration?.plan??planned;
  const refinement:Refinement|undefined=port.refinement&&isPlacement(spec)?
    {attempted:false,verified:false,...(port.pointSearch?{policy:'minimax' as const}:{})}:undefined;
  let correction:Adjustment|null=null;
  const current=()=>!calibration || calibration.current();
  const log=strokeLog();
  if(calibration)log.calibration=calibration.preview;
  const check=async(p:XY)=>live()&&await port.hit(p);
  const nominalClear=async()=>!calibration || calibration.preview.mode==='observing' ||
    await check(calibration.nominal) &&
    await stage('sameHit',calibration.nominal,path.points[0])===true;
  const before=await pixels(scene,port);
  if(!visible(scene,before)||!await port.stable())throw new Error('Diagram unavailable');
  // Refuse a known obstruction before sending any part of a gesture.
  if(!await nominalClear())throw new Error('Obstructed goal');
  for(const p of path.points)if(!await check(p))throw new Error('Obstructed trajectory');
  if(JSON.stringify(await stage('diagram'))!==JSON.stringify(scene))throw new Error('Diagram changed during binding');
  const point=Object.freeze({...path.points[0],width:scene.width,height:scene.height});
  const box=scene.box;
  const signature=JSON.stringify([spec,label]);
  let used=false,confirmed=false,followed=false,after:Sample|undefined;
  const ready=async()=>!!after && live() && current() && await stage('verified')===true &&
    after.rgb.equals((await pixels(scene,port)).rgb) && await port.stable() && await stage('verified')===true;
  const submit:PreparedBrowserClick=Object.freeze({
    ...terminal,get mouse(){return terminal.mouse;},
    async activate(send:()=>void,verify?:()=>Promise<boolean>,fresh?:()=>boolean){
      if(!confirmed || !followed || correction&&!refinement?.verified || !await ready().catch(()=>false))return 'refused' as const;
      return terminal.activate(send,async()=>!!(!verify||await verify())&&await ready().catch(()=>false),
        ()=>current()&&(!fresh||fresh()));
    }
  });
  function adjust(choice:Adjustment,first:Sample,record:Refinement):PreparedBrowserClick{
    const next=choice.path;
    const aim=Object.freeze({...next.points[0],width:scene.width,height:scene.height});
    const second=record.second=strokeLog();
    let sent=false,advanced=false;
    const canReplace=async()=>await ready()&&await check(aim)&&await stage('canRefine',aim)===true;
    const step:PreparedBrowserClick=Object.freeze({
      capture:terminal.capture,inputMode:'native',release:action.release,
      proof:Object.freeze({...action.proof,point:aim}),terminal:terminal.proof,
      async activate(send:()=>void,verify?:()=>Promise<boolean>,fresh?:()=>boolean,within?:()=>boolean){
        if(sent||!followed||!confirmed)return 'refused' as const;
        sent=true;
        try{
          if(verify&&!await verify()||!await canReplace()||fresh&&!fresh())return 'refused' as const;
          const ok=await dispatchStroke(spec,scene,next,{...port,check,refinement:true,readPlacement:choice.matches,recheckPress:ready,
            live:()=>live()&&current()&&(!within||within()),
            beforeSend(){
              if(fresh&&!fresh())throw Error('Expired adjustment');
              send();record.attempted=true;
            }},second);
          if(!ok)return second.press==='not_sent'?'refused' as const:'uncertain' as const;
          after=await pixels(scene,port);
          second.pixels=changedAlongStroke(spec,next,first,after,scene)&&changedAlongStroke(spec,next,before,after,scene);
          if(!second.pixels||!await ready())return 'uncertain' as const;
          record.verified=true;
          return 'observed' as const;
        }catch{return second.press==='not_sent'?'refused' as const:'uncertain' as const;}
      },
      async followUp(){
        if(!record.verified||advanced)return {confirmed:false};
        advanced=true;
        return await ready()?{confirmed:true,next:submit}:{confirmed:false};
      }
    });
    bindings.set(step,{signature,stage:'adjust',live,log:second,path:next,refinement:record});
    return step;
  }
  const action:PreparedBrowserClick=Object.freeze({
    capture:terminal.capture,inputMode:'native',
    async release(){
      if(log.press!=='not_sent')calibration?.settle(false);
      await terminal.release();
    },
    proof:Object.freeze({kind:'diagram' as const,point,x:box.x/scene.width,y:box.y/scene.height,w:box.w/scene.width,h:box.h/scene.height}),
    terminal:terminal.proof,
    async activate(beforeSend:()=>void,verify?:()=>Promise<boolean>,fresh?:()=>boolean,withinBudget?:()=>boolean){
      if(used)return 'refused' as const;
      used=true;
      try{
        if(!live()||verify&&!await verify()||!await port.stable()||!before.rgb.equals((await pixels(scene,port)).rgb)||
           JSON.stringify(await stage('diagram'))!==JSON.stringify(scene)||!current()||
           !await nominalClear()||!await check(point)||fresh&&!fresh())return 'refused' as const;
        // Host state freshness gates the irreversible press. The document,
        // deadline and paint are checked through the subsequent motion.
        const ok=await dispatchStroke(spec,scene,path,{...port,check,refinement:false,observePoint:calibration?.observe,
          recheckPress:refinement?async()=>await port.stable()&&before.rgb.equals((await pixels(scene,port)).rgb):undefined,
          readPlacement:refinement?points=>{
            const compensated=calibration?.preview.mode==='compensated';
            if(refinement.policy==='minimax'){
              const result=searchPoint(spec,scene,path,points,compensated);
              if(!result)return false;
              correction=result.choice;
              refinement.search=result.report;
            }else if(!compensated)correction=pointAdjustment(spec,scene,path,points);
            if(correction){
              refinement.predicted=correction.predicted;
              refinement.delta=correction.delta;
            }
            return !!correction||log.relation?.within!==false;
          }:undefined,
          nominal:calibration?.preview.mode==='compensated'?calibration.nominal:undefined,live:()=>live()&&current()&&(!withinBudget||withinBudget()),
          beforeSend(){if(fresh&&!fresh())throw new Error('Stale input');beforeSend();}},log);
        if(!ok)return log.press==='not_sent'?'refused' as const:'uncertain' as const;
        after=await pixels(scene,port);
        log.pixels=changedAlongStroke(spec,path,before,after,scene);
        if(!log.pixels||!await ready())return 'uncertain' as const;
        confirmed=true;
        return 'observed' as const;
      }catch{return log.press==='not_sent'?'refused' as const:'uncertain' as const;}
    },
    async followUp(){
      if(!confirmed||followed)return {confirmed:false};
      followed=true;
      if(refinement&&correction&&after){
        const p=correction.path.points[0];
        if(!await ready()||!await check(p)||await stage('canRefine',p)!==true)return {confirmed:false};
        return {confirmed:true,next:adjust(correction,after,refinement)};
      }
      return await ready()?{confirmed:true,next:submit}:{confirmed:false};
    }
  });
  bindings.set(action,{signature,stage:'gesture',live,log,path,prediction,refinement,accept(){
    if(confirmed && followed && (!correction||refinement?.verified) && terminal.mouse?.stage==='verified' && terminal.mouse.trusted_click)
      calibration?.settle(true);
  }});
  bindings.set(submit,{signature,stage:'submit',live,log,path,refinement});
  return action;
}
