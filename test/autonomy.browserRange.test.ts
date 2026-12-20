import test from 'node:test';
import assert from 'node:assert/strict';
import {Script} from 'node:vm';
import {parseBrowserGoal,createBrowserGoal} from '../src/autonomy/browserGoal.ts';
import {prepareBrowserClick,type PreparedBrowserClick} from '../src/autonomy/browserTarget.ts';
import {parseRange,rangePlan,validRange,type RangeQuery} from '../src/autonomy/browserRange.ts';
import {prepareRange,rangeBinding,type RangeSample} from '../src/autonomy/browserRangeDriver.ts';
import {rangeWorld} from '../src/autonomy/browserRangeWorld.ts';
import type {PolicyContext} from '../src/autonomy/policyEngine.ts';
import {createExecute} from '../src/autonomy/runtime.ts';

const goal='Set the slider to 6 and click Apply.';
const query=parseRange(goal)!;
const value=(value:number,step=1)=>({value,step});

test('integer requests preserve order, exact commit caption and explicit additional choice',()=>{
  new Script(rangeWorld);
  assert.deepEqual(parseBrowserGoal('将滑块调到6，点击「Apply」。'),query);
  assert.deepEqual(parseBrowserGoal('Select -1 with the spinner and hit Submit.'),
    parseRange('将步进器调到-1，点击「Submit」。'));
  assert.deepEqual(parseBrowserGoal('Set the sliders to the combination [1,0, -3] and submit.'),
    parseRange('将滑块依次调到[1,0,-3]，然后点击「Submit」。'));
  assert.deepEqual(parseRange('Select 2 with the slider, click the 3rd checkbox, then hit Submit.')?.range,
    {kind:'slider',targets:[2],checkbox:3});
  for(const s of [goal+'\n',goal+' and repeat',goal.replace('6','06'),goal.replace('6','6.0'),
    goal.replace('6','-0'),goal.replace('6','1e3'),goal.replace('6','1000001'),goal.replace('Apply','Pay'),
    '将步进器调到[1,2]，点击「应用」','将滑块调到[1]，点击「应用」','将滑块依次调到1，点击「提交」',
    '将滑块调到[1,2,3,4,5,6,7]，点击「完成」','将滑块调到1，点击第0个复选框，点击「应用」',
    'Select 2 with the slider, click the 1th checkbox, then hit Submit.'])assert.equal(parseRange(s),null,s);
  for(const q of [null,{},[],{kind:'slider',targets:new Array(1)},{kind:'slider',targets:[NaN]},
    {kind:'spinner',targets:[1],checkbox:1},{...query.range,extra:'hidden'},{...query.range,checkbox:undefined}])
    assert.equal(validRange(q as RangeQuery),false);
});

test('projection checks the entire lattice and both budgets before starting',()=>{
  const q:RangeQuery={kind:'slider',targets:[6,-2,4],checkbox:2};
  const state=[value(0,2),value(3),value(4)];
  const p=rangePlan(q,state,[false,false,false]);
  assert.deepEqual(p,{terminal:6,presses:8,changes:[{slot:0,key:'ArrowUp',count:3},
    {slot:1,key:'ArrowDown',count:5},{slot:4,count:0}]});
  assert.ok(p && Object.isFrozen(p.changes) && Object.isFrozen(p.changes[0]));
  for(const v of [value(4,0),value(0,4),value(4.5),value(NaN),value(0,-1),value(-95),
    {...value(0),max:5},{...value(7),min:7},{...value(0,2),min:-3},{...value(0),min:1}])
    assert.equal(rangePlan(query.range,[v],[]),null);
  for(const boxes of [[],[false],[true,false],[false,true],Array(9).fill(false)])
    assert.equal(rangePlan(q,state,boxes),null);
  assert.equal(rangePlan({...q,targets:[100,29]},[value(0),value(0)],[false,false]),null);
  assert.equal(rangePlan({...q,targets:[100,28]},[value(0),value(0)],[false,false])!.presses,128);
  assert.equal(rangePlan(query.range,[value(6)],[])!.changes.length,0);
  for(let base=-24;base<25;base++)for(let step=1;step<=9;step++){
    const plan=rangePlan(query.range,[value(base,step)],[]);
    assert.equal(!!plan,Math.abs(6-base)%step===0);
    if(plan)assert.equal(plan.presses*step,Math.abs(6-base));
  }
});

test('lost down or up acknowledgements cannot trigger retries or another key',async()=>{
  for(const failure of ['rawKeyDown','keyUp','malformed']){
    const {action,sent}=await fixture(failure);
    assert.equal(await action.activate(()=>{}),'uncertain');
    assert.equal(await action.activate(()=>assert.fail('retry')),'refused');
    assert.deepEqual(sent,['rawKeyDown','keyUp']);
    const binding=rangeBinding(action,query.range,query.label);
    assert.equal(binding?.attempted,1);
    assert.equal(binding?.completed,0);
  }
});

function sample(v=0):RangeSample{
  const point=(y:number)=>({x:.1,y:y/100,w:.6,h:.2,point:{x:40,y:y+10,width:100,height:100}});
  return {values:[value(v,2)],checked:[],points:[{...point(10),kind:'slider'},{...point(50),kind:'button'}],
    positions:[null],layout:[[10,10,60,20],[10,50,60,20]],sources:[],
    types:[{role:'slider',name:'Volume'},{role:'button',name:'Apply'}]};
}

async function fixture(failure=''){
  let live=true,position=0,guarded=0;
  const sent:string[]=[];
  const first=sample();
  if(failure==='name')first.types[1].name='Delete';
  if(failure==='position')first.points[0]={...first.points[0],x:.8};
  if(failure==='role')first.types[0].role='spinbutton';
  const action=await prepareRange(query.range,query.label,{
    live:()=>live,async checkPage(){},async capture(){return Buffer.alloc(0);},async release(){live=false;},
    async bind(){return async()=>failure!=='change'||position===0;},
    async request(method,p){
      sent.push(String(p?.type));
      if(method==='Input.dispatchKeyEvent' && p?.type==='keyUp')position+=2;
      if(p?.type===failure||failure==='lost')throw Error();
      if(failure==='malformed')return null;
      return {};
    },
    async stage(name,...args){
      if(name==='sample')return first;
      if(name==='advance')return sample(position+(failure==='lie'?2:0));
      if(name==='mouse' && args[0]==='finish')return {event:'observed',trusted:true,x:40,y:60,elapsed:null};
      if(name==='start' && failure==='focus')return false;
      return true;
    }
  });
  return {action,sent,guard:()=>++guarded<3};
}

test('prepared identity, live capability, goal text and step budget are all mandatory',async()=>{
  const {action,sent}=await fixture();
  const session=createBrowserGoal(goal,query,action,Infinity);
  assert.equal(session.canOffer(),true);
  assert.equal(session.rangePlan?.presses,3);
  assert.equal(createBrowserGoal(goal,query,action,Infinity,undefined,1).canOffer(),false);
  assert.equal(createBrowserGoal(goal.replace('6','4'),query,action,Infinity).canOffer(),false);
  assert.equal(createBrowserGoal(goal,{...query,sole:true},action,Infinity).canOffer(),false);
  assert.equal(createBrowserGoal(goal,query,{...action} as PreparedBrowserClick,Infinity).canOffer(),false);
  for(const extra of [{},{reachCheck:true},{reachCheck:true,nativeInput:true,sole:true as const},
    {reachCheck:true,nativeInput:true,label:'Save'},{reachCheck:true,nativeInput:true,expectedStatus:'ok'}])
    await assert.rejects(prepareBrowserClick({...query,...extra},'file:///control.html',async()=>{sent.push('bad');return {}},2000,()=>false));
  assert.deepEqual(sent,[]);
  await action.release();
  assert.equal(rangeBinding(action,query.range,query.label),undefined);
  assert.equal(session.canOffer(),false);
  for(const fault of ['position','role','name'])await assert.rejects(fixture(fault));
});

test('one changed readback, handler, focus, guard or lost receipt consumes the entire offer',async()=>{
  for(const fault of ['lie','change','focus','lost','guard','state']){
    const {action,sent,guard}=await fixture(fault);
    const result=await action.activate(()=>{},async()=>fault!=='state',()=>true,fault==='guard'?guard:undefined);
    assert.equal(result,fault==='state'?'refused':'uncertain',fault);
    assert.equal(await action.activate(()=>assert.fail('retry')),'refused');
    assert.equal((await action.followUp!()).confirmed,false);
    assert.deepEqual(sent,['state','focus'].includes(fault)?[]:['rawKeyDown','keyUp'],fault);
  }
});

test('runtime confines keys to the live browser, approval includes terminal and evidence requires exact submission',async()=>{
  const {action:prepared,sent}=await fixture();
  const s=createBrowserGoal(goal,query,prepared,Infinity);
  const ctx={spec:{goal:s.sessionGoal,successCriteria:[s.criterion]},snapshot:{width:400,height:250,popups:[]},
    history:[]} as unknown as PolicyContext;
  const {action}=await s.decide(ctx);
  const labels:string[]=[];
  const gate=s.constitution({check(a){
    labels.push(a.target!.label);
    return {allowed:a.target!.label!=='Apply',requiresApproval:false,reason:'',riskTier:'sensitive'};
  }});
  const auth={goalText:s.sessionGoal} as Parameters<typeof gate.check>[1];
  assert.equal(gate.check(action,auth).allowed,false);
  assert.deepEqual(labels,['Volume','Apply']);
  const exec=createExecute({browserGoal:s,spec:ctx.spec});
  const blocked=createExecute({browserGoal:s,spec:ctx.spec,hotkeyBlacklistCsv:'up'});
  await blocked(action);
  for(const extra of [{keys:['Enter']},{keys:['ArrowUp','ArrowUp']},{presses:4},{browserStep:1}]){
    const tampered={...action,payload:{...action.payload,...extra}};
    assert.equal(gate.check(tampered,auth).allowed,false);
    await exec(tampered);
  }
  assert.deepEqual(sent,[]);
  assert.equal((await exec(action)).outcome,'progress');
  assert.equal(s.proves(s.criterion),false);
  assert.equal(s.verifiedSequenceCount(0),1);
  assert.equal(s.report().range!.entries[0].verified,3);
  const final=(await s.decide({...ctx,history:[{}] as PolicyContext['history']})).action;
  assert.equal(final.kind,'click');
  assert.equal((await exec(final)).outcome,'progress');
  assert.equal(s.proves(s.criterion),true);
  assert.equal(s.report().range?.verified_at_submit,true);
  assert.deepEqual(sent,[...Array(3).fill(['rawKeyDown','keyUp']).flat(),'mousePressed','mouseReleased']);
  assert.equal((await prepared.followUp!()).confirmed,false);
  await prepared.release();
});
