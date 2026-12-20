import type { PreparedBrowserClick } from './browserTarget';
import type { RecordBinding } from './browserRecord';
import { buttonPoint } from './browserReach';
import { planViews, visibleIn, type FieldBox, type Viewport } from './browserViewport';

type Proof=PreparedBrowserClick['proof'];
type Driver={
  record:RecordBinding;
  value:(fn:string,args?:unknown[])=>Promise<unknown>;
  checkPage:()=>Promise<void>;
  verifyHandlers:()=>Promise<void>;
  verifyHeaders:(proof:Proof,indices:Set<number>)=>Promise<void>;
  verifyField:(proof:Proof,slot:number)=>Promise<void>;
  register:(action:PreparedBrowserClick)=>void;
  capture:PreparedBrowserClick['capture'];
  release:PreparedBrowserClick['release'];
  until:number;
  timeoutMs:number;
};

// The plan is immutable but *not* evidence of a paint hit. Only a live,
// independently checked viewport contributes to the coverage set.
export async function prepareViews(driver:Driver):Promise<PreparedBrowserClick>{
  const {value,record,checkPage,capture,release}=driver;
  const raw=await value('function(){return this.viewport()}') as {
    viewport:Viewport; boxes:FieldBox[]; initial:boolean[];
  };
  if(!Array.isArray(raw.boxes) || !Array.isArray(raw.initial) || raw.boxes.length!==record.labels.length)
    throw new Error('Missing field geometry');
  const plan=planViews(raw.viewport,raw.boxes,raw.initial);
  const {viewport:{width,height},steps,writes,boxes}=plan;
  const types=Object.freeze(boxes.map(()=>'textbox' as const));
  const inspected=new Set<number>();
  function field(slot:number,y:number) {
    const b=boxes[slot];
    const box={x:b.x/width,y:(b.y-y)/height,w:b.w/width,h:b.h/height};
    const point=buttonPoint({x:Math.round(b.x+b.w/2),y:Math.round(b.y+b.h/2)-y,width,height},box);
    return {...box,point,pageOffset:Object.freeze([0,y] as const)};
  }
  const proofs:Proof[]=steps.map(({kind,at,y,slot})=>Object.freeze({
    kind,form:Object.freeze({types,writes,at}),
    ...(kind==='scroll'?{x:0,y:0,w:1,h:1}:field(slot,y)),
  }));
  const aligned=async(index:number)=>{
    const {at,y}=steps[index];
    return await value('function(i,y){return this.aligned(i,y)}',[at,y])===true;
  };
  async function verify(index:number){
    await checkPage();
    if(!await aligned(index))throw new Error('Viewport changed');
    const {y,kind}=steps[index];
    const headers=new Set<number>(),seen:number[]=[];
    await driver.verifyHandlers();
    for(const [slot,box] of boxes.entries()){
      if(!visibleIn(box,y,height))continue;
      headers.add(slot);
      const label=record.labels[slot],split=label.indexOf(' > ');
      if(split>=0){
        const legend=record.headers.indexOf(label.slice(0,split),boxes.length);
        if(legend<0)throw new Error('Missing group');
        headers.add(legend);
      }
      await driver.verifyField({kind:'textbox',...field(slot,y)},slot);
      seen.push(slot);
    }
    // The isolated world supplies document-relative header coordinates.
    await driver.verifyHeaders({kind:'scroll',x:0,y:0,w:1,h:1},headers);
    await checkPage();
    if(!await aligned(index))throw new Error('Unstable viewport');
    for(const slot of seen)inspected.add(slot);
    if(kind!=='scroll' && inspected.size!==boxes.length)throw new Error('Incomplete viewport coverage');
  }
  function prepare(index:number):PreparedBrowserClick{
    const {kind,at,y,to,slot}=steps[index];
    let spent=false,observed=false;
    const action:PreparedBrowserClick=Object.freeze({
      proof:proofs[index],record,views:Object.freeze({plan,index}),release,capture,inputMode:'dom',
      pendingFields:Object.freeze(proofs.slice(index+1).filter(p=>p.kind==='textbox')),
      async activate(beforeSend:()=>void,validateState?:()=>Promise<boolean>,fresh?:()=>boolean){
        if(spent)return 'refused' as const;
        spent=true;
        if(validateState && !await validateState())return 'refused' as const;
        try{await verify(index);}catch{return 'refused' as const;}
        if(fresh && !fresh())return 'refused' as const;
        beforeSend();
        try{
          const result=await value('function(...args){return this.perform(...args)}',
            [kind,at,y,to,slot,Math.min(driver.until,Date.now()+driver.timeoutMs)]);
          await checkPage();
          if(result==='refused')return 'refused' as const;
          if(result!=='observed')return 'uncertain' as const;
          observed=true;
          return 'observed' as const;
        }catch{return 'uncertain' as const;}
      },
      async followUp(){
        if(!observed || kind==='review')return {confirmed:false};
        observed=false;
        if(!await aligned(index+1))return {confirmed:false};
        await new Promise(resolve=>setTimeout(resolve,120));
        await verify(index+1);
        return {confirmed:true,next:prepare(index+1)};
      },
    });
    driver.register(action);
    return action;
  }
  await verify(0);
  return prepare(0);
}
