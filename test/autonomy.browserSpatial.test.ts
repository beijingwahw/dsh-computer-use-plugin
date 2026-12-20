import assert from 'node:assert/strict';
import test from 'node:test';
import {Script} from 'node:vm';
import {createBrowserGoal,parseBrowserGoal} from '../src/autonomy/browserGoal.ts';
import {prepareBrowserClick,type PreparedBrowserClick} from '../src/autonomy/browserTarget.ts';
import {spatialSource} from '../src/autonomy/browserSpatialWorld.ts';
import {checkEffect,parseSpatial,planStroke,validSpatial,middle,separation,type Diagram,type Mark,type Spatial,type XY} from '../src/autonomy/browserSpatial.ts';
import {pointCalibration} from '../src/autonomy/browserPointCalibration.ts';
import {dispatchStroke,strokeLog} from '../src/autonomy/browserStroke.ts';

const circle=(x:number,y:number,r=15,blue=false):Mark=>({x:x-r,y:y-r,w:r*2,h:r*2,kind:'circle',blue});
const line=(p:Mark,q:Mark):Mark=>{
  const a=middle(p),b=middle(q);
  return {kind:'line',blue:false,x:Math.min(a.x,b.x),y:Math.min(a.y,b.y),
    w:Math.abs(a.x-b.x),h:Math.abs(a.y-b.y),ends:[a,b]};
};
const scene=(...marks:Mark[]):Diagram=>({width:640,height:520,box:{x:10,y:10,w:600,h:450},marks});
const drag:Spatial={op:'move',shape:'circle',direction:'right',pixels:60};
const place:Spatial={op:'place'};
const board=scene(circle(80,120));
const goal='Drag the circle right by 60 pixels then press Submit.';

test('bilingual geometry instructions bind exactly one operation and one terminal',()=>{
  new Script(spatialSource);
  assert.deepEqual(parseBrowserGoal(goal),{role:'button',label:'Submit',spatial:drag});
  for(const [cmd,op] of [
    ['将圆形向右拖动60像素，点击「核对」。','move'],['将圆形拖到矩形框中心，点击「核对」。','place'],
    ['Drag the circle into the rectangle then press Submit.','place'],
    ['Draw a vertical line that runs through the dot, then press submit.','vertical'],
    ['过标记点画水平线，点击「确认」。','horizontal'],['以标记点为圆心画圆，点击「核对」。','ring'],
    ['Find and click on the center of the circle, then press submit.','center'],
    ['点击两点的中点，点击「核对」。','midpoint'],['以蓝点为顶点补出直角，点击「核对」。','perpendicular'],
    ['Create a line that bisects the angle evenly in two, then press submit.','bisector'],
  ])assert.equal(parseBrowserGoal(cmd)?.spatial?.op,op,cmd);
  for(const raw of ['60.5','-60','513','1','060','x'])assert.equal(parseSpatial(goal.replace('60',raw)),null);
  for(const cmd of [goal+' again',goal.replace('right','left or right'),goal.replace('Submit','"Delete"'),
    goal.replace('then press Submit.',''),goal.replace('circle','captcha'),goal.replace('circle','circle\n')])assert.equal(parseSpatial(cmd),null);
  for(const s of [null,{},[],{...drag,x:0},{op:'center',pixels:4},{...drag,pixels:null},{...drag,direction:'constructor'}])
    assert.equal(validSpatial(s as Spatial),false);
});

test('untagged or mixed prepared actions cannot authorize diagram input',async()=>{
  const fake={proof:{kind:'diagram',point:{x:50,y:100,width:100,height:300}},inputMode:'native'} as PreparedBrowserClick;
  assert.equal(createBrowserGoal(goal,parseSpatial(goal)!,fake,Infinity).canOffer(),false);
  let calls=0;
  for(const extra of [{},{reachCheck:true},{reachCheck:true,nativeInput:true,sole:true as const},
      {reachCheck:true,nativeInput:true,label:'Other'},{reachCheck:true,nativeInput:true,expectedStatus:'ok'}]){
    await assert.rejects(prepareBrowserClick({...parseSpatial(goal)!,...extra},'file:///app.html',
      async()=>{calls++;return {};},2000,()=>false));
  }
  assert.equal(calls,0);
});

test('joint placement rejects undersized targets and checks both containment and center',()=>{
  const box:Mark={kind:'rect',blue:false,x:250,y:270,w:60,h:86};
  const s=scene(box,board.marks[0]);
  const path=planStroke(place,s)!;
  assert.deepEqual(path.aim,{x:280,y:313});
  assert.equal(checkEffect(place,s,path,{moved:circle(280,313)}),0);
  assert.equal(checkEffect(place,s,path,{moved:circle(284,313)}),null);
  assert.equal(checkEffect(place,s,path,{moved:circle(280,313,43)}),null);
  for(const unsafe of [scene(box),scene(box,circle(280,313)),scene(box,circle(50,60,29)),
      scene(box,box,circle(80,120)),scene({...box,w:NaN},circle(90,120)),
      scene(circle(80,120),{...box,x:608}),scene(...new Array(2))])assert.equal(planStroke(place,unsafe),null);
  assert.equal(planStroke({...drag,pixels:512},scene(circle(120,120))),null);
});

test('angle topology, exact midpoints and integer lattice accuracy across rotations',()=>{
  const a=circle(300,230,4,true);
  for(let i=0;i<360;i++){
    const t=i*Math.PI/180;
    const ray=(d:number)=>circle(300+140*Math.cos(t+d),230+140*Math.sin(t+d),4);
    const b=ray(0),c=ray(1.4),ab=line(a,b),ac=line(a,c);
    const p=planStroke({op:'perpendicular'},scene(a,b,ab))!.aim;
    const q=planStroke({op:'bisector'},scene(ac,c,a,b,ab))!.aim;
    const dot=(v:XY,d:number)=>((v.x-300)*Math.cos(t+d)+(v.y-230)*Math.sin(t+d))/separation(v,middle(a));
    assert.ok(Math.abs(dot(p,0))<.01);
    assert.ok(dot(q,.7)>.9999);
    const mid=planStroke({op:'midpoint'},scene(b,c))!;
    assert.ok(separation(mid.aim,mid.points[0])<=Math.SQRT1_2);
    assert.equal(planStroke({op:'bisector'},scene(a,b,c,ab,ab)),null);
    assert.equal(planStroke({op:'perpendicular'},scene(a,c,ab)),null);
  }
});

test('circle and line require a complete ordered path through the requested feature',()=>{
  const s=scene(circle(100,82,4));
  for(const op of ['ring','horizontal','vertical'] as const){
    const p=planStroke({op},s)!;
    const start=p.points[0],end=p.points.at(-1)!;
    const curve=Array.from({length:65},(_,i)=>op==='ring'?
      {x:100+p.radius*Math.cos(Math.PI*i/32),y:82+p.radius*Math.sin(Math.PI*i/32)}:
      {x:start.x+(end.x-start.x)*i/64,y:start.y+(end.y-start.y)*i/64});
    assert.ok(checkEffect({op},s,p,{curve})!<.01);
    const flat=curve.map(()=>start);
    const kink=curve.map((v,i)=>i===17?{x:v.x+11,y:v.y+11}:v);
    for(const wrong of [flat,kink,curve.slice(1),[...curve].reverse(),new Array(65)])
      assert.equal(checkEffect({op},s,p,{curve:wrong}),null);
  }
  assert.equal(planStroke({op:'ring'},board),null);
  assert.equal(planStroke({op:'center'},s),null);
});

test('lost acknowledgements never cause a retry and trigger at most one release',async()=>{
  const s=scene(circle(170,180,4)),spec={op:'horizontal'} as const,p=planStroke(spec,s)!;
  for(const fault of ['press','move','release','stale','denied','malformed','guard','no-paint']){
    const log=strokeLog();
    const events:string[]=[];
    let boundary=0,closed=0;
    const ok=await dispatchStroke(spec,s,p,{
      live:()=>fault!=='stale'||!events.length,
      beforeSend:()=>{if(fault==='denied')throw Error();boundary++;},
      async request(method,args){
        assert.equal(method,'Input.dispatchMouseEvent');
        const event=args!.clickCount===0?String(args!.type):'unexpectedClickCount';
        events.push(event);
        if(event==={press:'mousePressed',move:'mouseMoved',release:'mouseReleased'}[fault])throw Error();
        return fault==='malformed'?{oops:true}:{};
      },
      async stage(name){
        if(name==='close')closed++;
        if(name==='finish')return {};
        return fault!=='guard'||name!=='arm';
      },async check(){return true;},
    },log);
    assert.equal(ok,false);
    assert.equal(closed,1);
    assert.equal(boundary,['guard','denied'].includes(fault)?0:1);
    for(const name of ['mousePressed','mouseReleased'])assert.equal(events.filter(e=>e===name).length,boundary);
    if(fault==='move')assert.equal(events.filter(e=>e==='mouseMoved').length,1);
    if(fault==='release')assert.equal(log.acknowledged,false);
  }
});

const sampleBoard={...board,mapping:[2,1,0,0,1,10,10]};
const observation=(scope:string,x:number,y=160,clock?:()=>number)=>{
  const s={...sampleBoard,marks:[circle(x,y)]};
  const p=planStroke({op:'center'},s)!;
  return pointCalibration({origin:'http://localhost:8051',target:'tab',url:scope},{op:'center'},'Submit',s,p,clock)!;
};
function train(scope:string,dx:number,dy:number,x:number,accept=true,clock?:()=>number){
  const a=observation(scope,x,160,clock),p=a.plan.points[0];
  const consistent=a.observe({x:p.x+dx,y:p.y+dy});
  a.settle(accept && consistent);
  return a.preview;
}
test('feedback requires two different placements and excludes its own corrected input',()=>{
  const scope='file:///different';
  assert.equal(train(scope,2,-1,90).support,0);
  for(const x of [90,91,88,93,92,220])assert.equal(train(scope,2,-1,x).support,1);
  for(let i=0;i<20;i++){
    const t=observation(scope,312);
    assert.deepEqual(t.preview,{mode:'compensated',support:2,correction:{x:-2,y:1}});
    assert.deepEqual(t.nominal,{x:312,y:160});
    assert.deepEqual(t.plan.points,[{x:310,y:161}]);
    assert.deepEqual(t.plan.aim,{x:312,y:160});
    assert.equal(t.observe({x:312,y:160}),true);
    assert.equal(t.observe({x:311,y:160}),false);
    t.settle(true);
    t.settle(false);
  }
  const drift=observation(scope,355);
  assert.equal(drift.observe({x:354,y:160}),false);
  drift.settle(true);
  assert.equal(observation(scope,355).preview.support,0);
});
test('calibration does not leak across tab, URL, button, viewport, scale or operation',()=>{
  const url='file:///private';
  const spec={op:'center'} as const,base={origin:'http://localhost:8051',target:'tab',url};
  const path=planStroke(spec,sampleBoard)!;
  train(url,-2,2,100);
  train(url,-2,2,200);
  assert.equal(observation(url,300).preview.support,2);
  for(const ctx of [{...base,origin:'http://localhost:9051'},{...base,target:'other'},{...base,url:url+'?q=2'}])
    assert.equal(pointCalibration(ctx,spec,'Submit',sampleBoard,path)!.preview.support,0);
  for(const other of [{...sampleBoard,width:700},{...sampleBoard,mapping:[1,1,0,0,1,10,10]},
      {...sampleBoard,mapping:[2,1.5,0,0,1.5,10,10]},{...sampleBoard,box:{...board.box,y:30}}])
    assert.equal(pointCalibration(base,spec,'Submit',other,path)!.preview.support,0);
  assert.equal(pointCalibration(base,spec,'Apply',sampleBoard,path)!.preview.support,0);
  assert.equal(pointCalibration(base,{op:'midpoint'},'Submit',sampleBoard,path)!.preview.support,0);
  assert.equal(pointCalibration(undefined,spec,'Submit',sampleBoard,path),undefined);
  assert.equal(pointCalibration(base,spec,'Submit',board,path),undefined);
  assert.equal(pointCalibration(base,drag,'Submit',sampleBoard,path),undefined);
  assert.equal(pointCalibration(base,spec,'Submit',{...sampleBoard,mapping:[1,1,1,0,1,0,0]},path),undefined);
});
test('unconfirmed, excessive, fractional, expired or conflicting feedback cannot train',()=>{
  let now=performance.now();
  const clock=()=>now;
  const url='file:///age';
  const stale=observation(url,80,160,clock);
  for(const [x,y] of [[3,1],[4,0],[1,2.5],[0,0],[NaN,2],[Infinity,0]])
    assert.equal(train(url,x,y,120,true,clock).support,0);
  assert.equal(train(url,1,2,120,false,clock).support,0);
  assert.equal(train(url,1,2,120,true,clock).support,0);
  assert.equal(stale.current(),false);
  assert.equal(stale.observe({x:80,y:160}),false);
  stale.settle(false);
  assert.equal(train(url,2,2,240,true,clock).support,1);
  assert.equal(train(url,-2,-2,200,true,clock).support,0);
  assert.equal(train(url,-2,-2,300,true,clock).support,1);
  now+=599000;
  assert.equal(train(url,-2,-2,400,true,clock).support,2);
  const prepared=observation(url,421,160,clock);
  now+=1000;
  assert.equal(prepared.current(),false);
  assert.equal(observation(url,420,160,clock).preview.support,0);
});
test('offset capacity is bounded and an unsafe corrected point fails closed',()=>{
  const scope='file:///edge',s=sampleBoard;
  train(scope,3,0,90);
  train(scope,3,0,240);
  const ctx={origin:'http://localhost:8051',target:'tab',url:scope};
  const plan=planStroke({op:'center'},s)!;
  assert.throws(()=>pointCalibration(ctx,{op:'center'},'Submit',s,{...plan,points:[{x:15,y:60}]}),/outside/);
  for(let i=0;i<64;i++)train('file:///new-'+i,1,0,80);
  assert.equal(observation(scope,240).preview.support,0);
});
