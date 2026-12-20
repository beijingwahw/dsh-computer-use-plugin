import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBrowserGoal, parseBrowserGoal } from '../src/autonomy/browserGoal.ts';
import { Script } from 'node:vm';
import { movedButtons, sequenceSource, validSequence } from '../src/autonomy/browserSequence.ts';
import type { PreparedBrowserClick } from '../src/autonomy/browserTarget.ts';
import type { PolicyContext } from '../src/autonomy/policyEngine.ts';
import { createExecute } from '../src/autonomy/runtime.ts';
import { createAutonomousRunTool } from '../src/tools/autonomousRun.ts';
import type { Config } from '../src/config.ts';

const goal = 'Click button A, wait 2 seconds, then click button "B, C", then wait for button "End" to appear and click it, then verify status "Ready".';
const query = parseBrowserGoal(goal)!;
const steps = [
  {label:'A', delay:0, reveal:false},
  {label:'B, C', delay:2000, reveal:false},
  {label:'End', delay:0, reveal:true},
];

test('compile literal names, delays, reveal conditions and a single terminal assertion', () => {
  assert.deepEqual(query, {role:'button', label:'End', expectedStatus:'Ready', sequence:steps});
  assert.deepEqual(parseBrowserGoal('点击「A」按钮，等待 2 秒，然后点击“B, C”按钮，等到「End」按钮出现后点击它，然后确认状态「Ready」'), query);
  assert.equal(parseBrowserGoal('Click button ONE, wait 1 seconds, then click button TWO.')?.sequence?.[1].delay, 1000);
  assert.equal(parseBrowserGoal('Click button "A, then click button B", then click button C.')?.sequence?.length, 2);
  assert.equal(parseBrowserGoal('Click button "Start"')?.sequence, undefined);
  assert.ok(Object.isFrozen(query.sequence) && Object.isFrozen(query.sequence?.[0]));
});

test('reject drift in grammar or bounds, including hidden clauses and confusable duplicate names', () => {
  for (const text of [
    'Click button A, then click button Ａ', 'Click button "Go", then click button go',
    'Click button A, wait 6 seconds, then click button B', 'Click button A, then click link "B"',
    'Click button A, wait 1.5 seconds, then click button B', 'Click button A, then click button B or C',
    'Click button A, then wait for button "B" to appear and click it twice', goal + ' Then reload',
    'Click button A, wait 5 seconds, then click button B, wait 4 seconds, then click button C, wait 4 seconds, then click button D',
    'Click button A, wait 1 second, then wait for button "B" to appear and click it',
    '点击「前进」按钮，然后点击「返回」链接', '点击「前进」按钮，等待 0 秒，然后点击「返回」按钮',
    'In tab "Tab", click button A, then click button B', 'Click button A, then click button B\u200d',
    Array.from({length:9},(_,i)=>'click button X'+i).join(', then '),
  ]) assert.equal(parseBrowserGoal(text), null, text);
  assert.equal(validSequence(steps,'A'),false);
  for (const change of [{delay:500}, {delay:1e9}, {reveal:true}, {label:''}, {label:' B'}]) {
    assert.equal(validSequence([{...steps[0],...change}, ...steps.slice(1)],'End'),false);
  }
});

function prepare(events:number[], mode='', at=0):PreparedBrowserClick {
  return {
    proof:{kind:'button',x:.1,y:.2,w:.3,h:.1,sequenceIndex:at},
    intervalMs:at===1?2012:at===2?530:undefined,
    async capture(){return Buffer.alloc(0);}, async release(){},
    async activate(before) {before(); events.push(at); return mode==='lost'?'uncertain':'observed';},
    async followUp(){
      if (mode==='expired') throw Error('closed');
      if (mode==='missing') return {confirmed:true};
      if (at===2) return {confirmed:mode!=='no-status'};
      return {confirmed:mode!=='unstable', next:prepare(events,mode,mode==='skip'?at+2:at+1)};
    },
  };
}
const context = (criterion:string, step=0) => ({
  spec:{goal,successCriteria:[criterion]},snapshot:{width:500,height:300,popups:[]},history:Array(step).fill({}),
} as unknown as PolicyContext);

test('require a fresh decision at every step and publish only contiguous event receipts', async()=>{
  const events:number[]=[];
  const session=createBrowserGoal(goal,query,prepare(events),performance.now()+5000);
  const execute=createExecute({browserGoal:session,spec:context(session.criterion).spec});
  for (const [index,step] of steps.entries()) {
    assert.equal(session.proves(session.criterion),false);
    const {action}=await session.decide(context(session.criterion,index));
    assert.equal(action.target?.label,step.label);
    assert.equal(action.riskTier,'sensitive');
    await execute({...action,riskTier:'benign'});
    await execute({...action,payload:{...action.payload,browserStep:index+1}});
    assert.equal(events.length,index);
    assert.equal((await execute(action)).outcome,'progress');
    assert.equal(session.verifiedSequenceCount(index),index===2?0:index+1);
    assert.equal(session.verifiedSequenceCount(index-1),0);
    assert.equal((await execute(action)).outcome,'no_effect');
  }
  assert.deepEqual(events,[0,1,2]);
  const report=session.report(true);
  assert.equal(session.proves(session.criterion),true);
  assert.equal(report.downstream_verified,false);
  assert.equal(report.status_verified,true);
  assert.deepEqual(report.sequence,{requested:3,observed:3,terminal_verified:true,entries:[
    {index:0,event:'observed',next_bound:true},
    {index:1,event:'observed',next_bound:true,interval_ms:2012},
    {index:2,event:'observed',next_bound:false,interval_ms:530},
  ]});
  assert.ok(!JSON.stringify(report).includes('B, C'));
});

test('lost acknowledgements, skipped steps and a wrong final status never prove success or allow replay', async()=>{
  for (const mode of ['missing','lost','skip','expired','unstable','no-status']) {
    const events:number[]=[];
    const session=createBrowserGoal(goal,query,prepare(events,mode),performance.now()+5000);
    for (let i=0;i<(mode==='no-status'?3:1);i++){
      await session.decide(context(session.criterion,i));
      assert.equal(await session.activate(()=>{}),mode==='lost'?'uncertain':mode==='no-status'&&i<2?'advanced':'incomplete');
    }
    assert.equal(await session.activate(()=>{}),'refused');
    assert.equal(session.verifiedSequenceCount(0),0);
    assert.equal(session.proves(session.criterion),false);
    assert.equal(session.report().sequence?.terminal_verified,false);
    assert.deepEqual(events,mode==='no-status'?[0,1,2]:[0]);
    assert.equal(session.report().event,mode==='no-status'?'observed':'not_sent');
  }
});

test('propagate maximum risk and reject an insufficient step budget before the first offer',()=>{
  const risky=goal.replace('B, C','Delete');
  assert.equal(createBrowserGoal(risky,parseBrowserGoal(risky)!,prepare([]),Infinity).tier,'destructive');
  assert.equal(createBrowserGoal(goal,query,prepare([]),Infinity,undefined,2).canOffer(),false);
  assert.equal(createBrowserGoal(goal,query,prepare([],'',1),Infinity).canOffer(),false);
});

test('caller cannot opt in or bypass dry run and two operations cannot own the same page',async()=>{
  let count=0;
  let unblock!:()=>void;
  const block=new Promise<void>(resolve=>{unblock=resolve;});
  const tool=(enabled:boolean,dryRun=false)=>createAutonomousRunTool({autonomyEnabled:true,autonomyBrowserSequence:enabled,
    autonomyTimeBudgetSec:10,dryRun} as Config,{webBrowserDriver:{
      endpoint:'http://127.0.0.1:1',targetId:'sequence-bound',expectedPageUrl:'https://example.invalid/',
      fetch:async()=>{count++; await block; throw Error('offline');},
    }});
  const args={goal,browser_goal:'execute',autonomyBrowserSequence:true};
  await tool(false).execute(args);
  await tool(true,true).execute(args);
  assert.equal(count,0);
  const first=tool(true).execute(args);
  try {
    const second=JSON.parse(await tool(true).execute({...args,goal:'Click button "A"'}));
    assert.match(second.action,/in progress/);
  } finally { unblock(); await first; }
  assert.equal(count,1);
  await tool(true).execute(args);
  assert.equal(count,2);
});

const projection=(sequenceIndex:number,x=125)=>({
  sequenceIndex,x:x/500-.15,y:.2,w:.3,h:.1,pageOffset:[0,0] as [number,number],
  point:{x,y:75,width:500,height:300},
});

test('host rebases only pending literal steps in the same viewport and records graph changes',()=>{
  const first=projection(0), next=projection(1), before=[first,next];
  const project=(patch:Partial<typeof next>)=>movedButtons(steps,1,before,[first,{...next,...patch}]);
  assert.deepEqual(project({}),[]);
  const changed=project(projection(1,190));
  assert.ok(Object.isFrozen(changed));
  assert.deepEqual(changed,[1]);
  assert.deepEqual(project({point:Object.assign({...next.point},{peer:0})}),[1]);
  assert.deepEqual(movedButtons(steps,2,before,[...before,projection(2)]),[]);
  for(const patch of [{sequenceIndex:0},{w:.31},{h:.11},{point:undefined},
    {point:{...next.point,width:501}},{pageOffset:[0,1] as [number,number]}]){
    assert.throws(()=>project(patch),/geometry/);
  }
  assert.throws(()=>movedButtons(steps,1,before,[...before,projection(2)]),/geometry/);
  assert.throws(()=>movedButtons(steps,0,before,before),/geometry/);
  assert.throws(()=>movedButtons(steps,1,before,[first]),/geometry/);
});

function watch(reflow=true){
  let now=0;
  const parent={attributes:[],scrollLeft:0,scrollTop:0};
  const node=()=>({parentElement:parent,attributes:[] as {name:string;value:string}[],scrollLeft:0,scrollTop:0,
    innerHTML:'text',hasAttribute:()=>false,closest:()=>null,getElementsByTagName:()=>[]});
  const elements=[node(),node(),node()], left=[20,150,300], widths=[112,112,112];
  const find=(_:unknown,label:string)=>{
    const i=steps.findIndex(s=>s.label===label),x=left[i];
    if(x<0)return undefined;
    return {el:elements[i],kind:'button',proof:{point:{x:x+56}},box:[x,40,widths[i],56,850,440,0,0,1,x+56,68]};
  };
  type Sample=ReturnType<typeof find>;
  const same=(a:Sample,b:Sample)=>a && b && a.el===b.el && a.box.every((x,i)=>x===b.box[i]);
  const make=new Script(sequenceSource).runInNewContext({document:{body:{}},performance:{now:()=>now}});
  const program=make(steps.map(s=>({...s,reveal:false})),find,same,false,reflow);
  assert.ok(program.scan());
  assert.equal(program.advance(0),false);
  program.record(0);
  assert.equal(program.advance(0),true);
  return {program,elements,left,widths,parent,at:(t:number)=>{now=t;return program.scan(true);}};
}

test('stabilize the complete suffix before replacing any proof, then lock it through dispatch',()=>{
  const {program,left,at}=watch();
  const previous=program.proof(1);
  left[1]+=30;
  assert.equal(program.scan(),null);
  assert.equal(at(1),'settling');
  left[2]+=10;
  assert.equal(at(201),'settling');
  assert.equal(at(449),'settling');
  assert.equal(program.proof(1),previous);
  assert.equal(at(451).proof.point.x,236);
  assert.equal(previous.point.x,206);
  assert.equal(program.proof(2).point.x,366);
  left[2]++;
  assert.equal(at(800),null);
  assert.equal(program.scan(),null);
  const fixed=watch(false);
  fixed.left[1]++;
  assert.equal(fixed.at(1000),null);
});

test('movement does not excuse changed ownership, missing targets, scroll or resize',()=>{
  for(const mutate of [
    (f:ReturnType<typeof watch>)=>{f.elements[2]={...f.elements[2]};},
    (f:ReturnType<typeof watch>)=>{f.elements[1].parentElement={...f.parent};},
    (f:ReturnType<typeof watch>)=>{f.elements[2].attributes.push({name:'data-key',value:'other'});},
    (f:ReturnType<typeof watch>)=>{f.elements[2].innerHTML='other';},
    (f:ReturnType<typeof watch>)=>{f.parent.scrollTop++;},
    (f:ReturnType<typeof watch>)=>{f.left[2]=-1;},
    (f:ReturnType<typeof watch>)=>{f.widths[1]++;},
  ]){
    const f=watch();
    f.left[1]++;
    assert.equal(f.at(1),'settling');
    mutate(f);
    assert.equal(f.at(501),null);
  }
});

test('native policy and final dispatch both bind the latest point and bounds',async()=>{
  const events:number[]=[];
  function bind(i:number):PreparedBrowserClick{
    return {...prepare(events,'',i),inputMode:'native',proof:{kind:'button',...projection(i,i?230:125)},
      mouse:{stage:'verified',press:'acknowledged',release:'normal',release_acknowledged:true,trusted_click:true},
      ...(i?{repositioned:[1]}:{}), async followUp(){return {confirmed:true,next:bind(i+1)};}};
  }
  const session=createBrowserGoal(goal,query,bind(0),performance.now()+5000);
  const execute=createExecute({browserGoal:session,spec:context(session.criterion).spec});
  const policy=session.constitution({check:()=>({allowed:true,riskTier:'sensitive',requiresApproval:true,reason:'test'})});
  const ctx={goalText:goal} as Parameters<typeof policy.check>[1];
  const first=(await session.decide(context(session.criterion))).action;
  assert.ok(policy.check(first,ctx).allowed);
  await execute(first);
  const {action}=await session.decide(context(session.criterion,1));
  assert.ok(policy.check(action,ctx).allowed);
  for(const bad of [
    {...action,target:{...action.target!,center:first.target!.center}},
    {...action,target:{...action.target!,bbox:first.target!.bbox}},
    ...[{keys:['Enter']},{end:{x:30,y:40}},{text:'X'},{evidence:'link'}]
      .map(patch=>({...action,payload:{...action.payload,...patch}})),
  ]){
    assert.equal(policy.check(bad,ctx).allowed,false);
    await execute(bad);
    assert.deepEqual(events,[0]);
  }
  await execute(action);
  assert.deepEqual(events,[0,1]);
});
