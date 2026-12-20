import test from 'node:test';
import assert from 'node:assert/strict';
import {Script} from 'node:vm';
import {createBrowserGoal,isBrowserCriterion,parseBrowserGoal} from '../src/autonomy/browserGoal.ts';
import {parseScroll,validScroll,planScroll} from '../src/autonomy/browserScroll.ts';
import {prepareScroll,scrollBinding} from '../src/autonomy/browserScrollDriver.ts';
import {scrollWorld} from '../src/autonomy/browserScrollWorld.ts';
import type {PolicyContext} from '../src/autonomy/policyEngine.ts';
import type {BrowserStateGuard} from '../src/autonomy/browserState.ts';

const goal='Scroll textarea "Notes" to the bottom, then click Submit.';
const query=parseScroll(goal)!;
const {regionScroll:q,label}=query;
test('regional scrolling separates the requested edge and the explicit submit capability',()=>{
  assert.doesNotThrow(()=>new Script('('+scrollWorld+')'));
  assert.deepEqual(parseBrowserGoal(goal),query);
  assert.deepEqual(q,{kind:'textarea',name:'Notes',edge:'bottom',submit:true});
  assert.deepEqual(parseBrowserGoal('将区域「备忘录」滚动到顶部。')?.regionScroll,
    {kind:'region',name:'备忘录',edge:'top'});
  assert.deepEqual(parseBrowserGoal('Scroll the textarea to the top of the text hit submit.')?.regionScroll,
    {kind:'textarea',edge:'top',submit:true});
  assert.equal(parseBrowserGoal('将文本框滚动到底部，然后点击提交。')?.label,'提交');
  for(const s of ['Scroll region to the top',goal+' again','Scroll the page to the bottom.',
    'Scroll textarea "Ｄｅｌｅｔｅ" to the top','Scroll textarea "A\u200b" to the top',
    'Scroll textarea "A" to the top, then click Save.',goal+'\n',goal+' Verify saved.'])
    assert.ok(!parseBrowserGoal(s)?.regionScroll,s);
  for(const b of [{...q,submit:undefined},{...q,name:''},{...q,delta:17},{...q,kind:'page'}])
    assert.ok(!validScroll(b as typeof q,label));
  assert.ok(!validScroll(q,'Save'));
  assert.ok(isBrowserCriterion('SCROLL WEB REGION'));
});

test('every legal distance is divided into exact monotone bounded segments',()=>{
  for(const edge of ['top','bottom'] as const){
    for(let max=1;max<=14336;max+=17){
      const start=edge==='top'?max:0;
      const p=planScroll({...q,edge},start,max);
      assert.equal(p.offsets[0],start);
      assert.equal(p.offsets.at(-1),max-start);
      assert.equal(p.steps,Math.ceil(max/2048)+1);
      for(let i=1;i<p.offsets.length;i++){
        const n=(p.offsets[i]-p.offsets[i-1])*(edge==='top'?-1:1);
        assert.ok(n>=1&&n<=2048&&Number.isSafeInteger(n));
      }
      assert.ok(Object.isFrozen(p)&&Object.isFrozen(p.offsets));
    }
  }
  assert.deepEqual(planScroll({kind:'textarea',edge:'top'},0,1),{offsets:[0],steps:0,submit:false});
  for(const [a,b] of [[1,0],[1.5,2],[-1,1],[2,1],[0,14337],[0,Infinity],[NaN,10]])
    assert.throws(()=>planScroll(q,a,b));
});

async function fixture(fault='',max=2100,start=100,request=query){
  let live=true,reads=0;
  const events:string[]=[],deltas:number[]=[];
  const rect=(kind:string,y:number)=>({kind,x:.2,y,w:.2,h:.2,point:{x:30,y:y*100+10,width:100,height:100}});
  const first=await prepareScroll(request.regionScroll,request.label,{
    live:()=>live,async release(){live=false},async capture(){return Buffer.alloc(0)},async checkPage(){},
    async pin(slot){
      return {id:slot+10,events:slot===1?fault==='second'?['click','click']:['click']:
        fault==='bubble'&&slot===2?['click']:[],verify:async()=>!(fault==='listeners'&&events.length)};
    },
    async paint(x,y,id,ignore){return ignore&&!(fault==='overlay'&&x===32&&id===10)},
    async ax(id){
      return [{ignored:false,backendDOMNodeId:id,role:{value:id===10?'textbox':'button'},
        properties:id===10?[{name:'multiline',value:{value:fault!=='single'}},{name:'readonly',value:{value:false}}]:[],
        name:{value:id===10?fault==='wrong'?'Other':'Notes':label}}];
    },
    async stage(op,...args){
      if(op==='initial')return {start,max,depth:3,readonly:false,proof:rect('scroll',.2),
        terminal:request.regionScroll.submit?rect('button',.6):undefined};
      if(op==='armWheel')return fault!=='disarmed';
      if(op==='sample')return fault==='missing'||fault==='unstable'&&reads++>0?false:'settled';
      if(op==='advance')return fault!=='drift';
      if(op==='mouse'&&args[0]==='pressed')return fault!=='after_press';
      if(op==='mouse'&&['finish','cancel'].includes(String(args[0])))
        return {event:'observed',trusted:true,x:30,y:70,elapsed:null};
      return true;
    },
    async request(method,p){
      assert.equal(method,'Input.dispatchMouseEvent');
      events.push(String(p?.type));
      if(p?.type==='mouseWheel'){
        deltas.push(Number(p.deltaY));
        if(fault==='lost')throw Error('lost');
        if(fault==='malformed')return {unexpected:true};
      }
      if(fault==='release'&&p?.type==='mouseReleased')throw Error('lost release');
      return {};
    }
  });
  return {first,events,deltas};
}

test('wrong accessible role/name, paint or listener evidence stops preparation',async()=>{
  for(const fault of ['single','wrong','overlay','second','bubble'])await assert.rejects(fixture(fault),fault);
});
test('scroll plan is bound to this goal, step, session and input budget',async()=>{
  const {first}=await fixture();
  const bound=scrollBinding(first,q,label);
  assert.ok(bound);
  assert.ok(!scrollBinding({...first},q,label));
  assert.ok(!createBrowserGoal(goal,query,first,Infinity,undefined,1).canOffer());
  assert.ok(!createBrowserGoal(goal,{role:'button',label},first,Infinity).canOffer());
  assert.ok(!createBrowserGoal(goal.replace('bottom','top'),query,first,Infinity).canOffer());
  assert.ok(!createBrowserGoal(goal,{...query,regionScroll:{...q,name:'Other'}},first,Infinity).canOffer());
  assert.ok(!createBrowserGoal(goal,{...query,sole:true},first,Infinity).canOffer());
  assert.ok(!createBrowserGoal(goal,query,{...first},Infinity).canOffer());
  assert.equal(await first.activate(()=>{}),'observed');
  const next=(await first.followUp!()).next!;
  assert.equal(bound.plan,scrollBinding(next,q,label)?.plan);
  assert.ok(!createBrowserGoal(goal,query,next,Infinity).canOffer());
  assert.deepEqual(await first.followUp!(),{confirmed:false});
  await first.release();
  assert.ok(!scrollBinding(next,q,label));
  assert.equal(await next.activate(()=>{}),'refused');
});

test('missing acknowledgements, interrupted motion and changed listeners never authorize a replay',async()=>{
  for(const fault of ['lost','malformed','unstable','missing','drift','listeners','disarmed','guard','state']){
    const {first,events}=await fixture(fault);
    const sent=!['disarmed','guard','state'].includes(fault);
    assert.equal(await first.activate(()=>{},async()=>fault!=='state',undefined,()=>fault!=='guard'),sent?'uncertain':'refused',fault);
    assert.deepEqual(await first.followUp!(),{confirmed:false});
    assert.equal(await first.activate(()=>{}),'refused');
    assert.deepEqual(events,sent?['mouseWheel']:[]);
    const w=scrollBinding(first,q,label)!.wheel!;
    assert.ok(!w.verified&&w.sent===sent);
    assert.equal(w.acknowledged,sent&&!['lost','malformed'].includes(fault));
  }
});

type Session=ReturnType<typeof createBrowserGoal>;
async function offer(s:Session,deny=false){
  const {action}=await s.decide({spec:{goal:s.sessionGoal,successCriteria:[s.criterion]},
    snapshot:{width:500,height:320,popups:[]},history:Array(s.step).fill({})} as unknown as PolicyContext);
  const gate=s.constitution({check(a){return {allowed:!(deny&&a.kind==='click'),requiresApproval:false,
    riskTier:'sensitive',reason:'Notes'}}});
  const ctx={goalText:s.sessionGoal} as Parameters<typeof gate.check>[1];
  assert.ok(!gate.check({...action,payload:{...action.payload,amount:10}},ctx).allowed);
  assert.ok(!gate.check({...action,target:{...action.target!,center:{x:0,y:0}}},ctx).allowed);
  assert.equal(await s.activate(()=>{}),'refused');
  const result=gate.check(action,ctx);
  assert.equal(result.allowed,!deny);
  assert.ok(!JSON.stringify([action,result,s.report(),s.sessionGoal]).includes('Notes'));
  return action.kind;
}

test('every transition needs policy, event evidence, a new binding and the ordered host checkpoint',async()=>{
  const {first,events,deltas}=await fixture('',4601);
  const checkpoints:number[]=[];
  const state={preflight:async()=>true,fresh:()=>true,report:()=>({status:'ready'}),
    advance:async(i:number)=>{checkpoints.push(i);return true}} as unknown as BrowserStateGuard;
  const s=createBrowserGoal(goal,query,first,Infinity,state,4);
  for(let i=0;i<4;i++){
    assert.ok(!s.proves(s.criterion));
    assert.equal(await offer(s),i===3?'click':'scroll');
    assert.equal(await s.activate(()=>{}),i===3?'observed':'advanced');
    if(i<3)assert.equal(s.verifiedSequenceCount(i),i+1);
  }
  assert.deepEqual(checkpoints,[0,1,2]);
  assert.deepEqual(deltas,[1500,1501,1500]);
  assert.deepEqual(events,['mouseWheel','mouseWheel','mouseWheel','mousePressed','mouseReleased']);
  assert.ok(s.proves(s.criterion));
  assert.ok(s.report().region_scroll?.submitted);
  assert.ok(!s.report().downstream_verified);
});
test('future submit veto and failed checkpoint both prevent the click',async()=>{
  for(const deny of [true,false]){
    const {first,events}=await fixture();
    const state={preflight:async()=>true,fresh:()=>true,advance:async()=>false,report:()=>({status:'ready'})} as unknown as BrowserStateGuard;
    const s=createBrowserGoal(goal,query,first,Infinity,state);
    await offer(s,deny);
    assert.equal(await s.activate(()=>{}),deny?'refused':'incomplete');
    assert.deepEqual(events,deny?[]:['mouseWheel']);
    assert.ok(!s.proves(s.criterion));
  }
});
test('no wheel at the requested boundary, no inferred submit, no retry after a lost release',async()=>{
  const plain='Scroll textarea "Notes" to the bottom.';
  const req=parseScroll(plain)!;
  const idle=await fixture('',200,200,req);
  assert.equal(await idle.first.activate(()=>{}),'refused');
  assert.deepEqual(idle.events,[]);
  const {first,events}=await fixture('',200,50,req);
  const s=createBrowserGoal(plain,req,first,Infinity);
  assert.equal(await offer(s),'scroll');
  assert.equal(await s.activate(()=>{}),'observed');
  assert.ok(s.proves('SCROLL WEB REGION')&&!s.report().region_scroll?.submitted);
  assert.deepEqual(events,['mouseWheel']);
  for(const fault of ['release','after_press']){
    const f=await fixture(fault,200,200);
    const g=createBrowserGoal(goal,query,f.first,Infinity);
    assert.equal(await offer(g),'click');
    assert.equal(await g.activate(()=>{}),'uncertain');
    assert.equal(await g.activate(()=>{}),'refused');
    assert.deepEqual(f.events,['mousePressed','mouseReleased']);
    assert.equal(g.report().mouse?.release,fault==='release'?'normal':'cleanup');
    assert.ok(!g.proves(g.criterion));
  }
});
