import { test } from 'node:test';
import { BrowserEditRun } from '../src/autonomy/browserEditRun.ts';
import assert from 'node:assert/strict';
import { editProgress, editSchedule, matchesEdit, editFeedback } from '../src/autonomy/browserEditPlan.ts';
import { formScopeMatches } from '../src/autonomy/browserTarget.ts';
import { createBrowserGoal, parseBrowserGoal } from '../src/autonomy/browserGoal.ts';
import type { PolicyContext } from '../src/autonomy/policyEngine.ts';
import { planViews, type ViewPlan } from '../src/autonomy/browserViewport.ts';
import { approveEdit, preparedEdits } from './browserEditFixture.ts';

const goal='Fill "City" with "Genoa" and fill "Group" with "Lake" and press "Save".';
const query=parseBrowserGoal(goal)!;
const context=(session:ReturnType<typeof createBrowserGoal>)=>({
  spec:{goal:session.sessionGoal,successCriteria:[session.criterion]},snapshot:{width:500,height:400,popups:[]},
  history:Array(session.step).fill({}),
} as unknown as PolicyContext);

test('sparse schedules retain the original slots across a panel or intervening scrolls',()=>{
  const domains=['textbox','textbox','textbox'] as const;
  const initial=[false,true,false];
  const plan=editProgress(domains,{initial,domains,at:0},'textbox');
  initial[0]=true;
  assert.deepEqual(plan.writes,[0,2]);
  const panel=editSchedule(plan,false,1);
  assert.deepEqual(panel.map(s=>[s.step,s.slot]),[[1,0],[2,2],[3,undefined]]);
  assert.ok([plan,plan.types,plan.writes,panel,...panel].every(Object.isFrozen));
  const views={writes:[0,2],steps:[{kind:'textbox',slot:0,at:0},{kind:'scroll',at:1},
    {kind:'textbox',slot:2,at:1},{kind:'review',at:2}]} as unknown as ViewPlan;
  const steps=editSchedule(plan,true,0,views);
  assert.deepEqual(steps.map(s=>s.at),[0,1,1,2]);
  assert.equal(matchesEdit(plan,steps[2],{kind:'textbox',form:plan}),false);
  assert.throws(()=>editSchedule(plan,true,1,views));
  assert.throws(()=>editSchedule(plan,true,0,{...views,writes:[2,0]}));
  assert.throws(()=>editProgress(domains,{initial,at:0},'textbox'));
  assert.throws(()=>editProgress(domains,{domains,initial,at:1},'button',plan));
  assert.throws(()=>editProgress(domains,{domains,initial:Array(3),at:0},'textbox'));
  assert.throws(()=>editProgress(domains,{domains,initial,at:0,other:true},'textbox'));
});

test('a policy veto on any pending literal cancels even an earlier approval for this step',async()=>{
  const sends:number[]=[];
  const first=await preparedEdits(query,i=>sends.push(i));
  const s=createBrowserGoal(goal,query,first,performance.now()+5000);
  const {action}=await s.decide(context(s));
  assert.equal(await s.activate(()=>{}),'refused');
  assert.ok(approveEdit(s,action));
  const seen:unknown[]=[];
  const decision=s.constitution({check(a){
    seen.push(a.payload?.text);
    return {allowed:a.payload?.text!=='Lake',requiresApproval:false,riskTier:'sensitive',reason:'Lake'};
  }}).check(action,{goalText:s.sessionGoal,stepsTaken:0,consecutiveNoEffect:0});
  assert.deepEqual(seen,['Genoa','Lake']);
  assert.equal(decision.allowed,false);
  assert.doesNotMatch(JSON.stringify([decision,s.editPlan,s.report()]),/Genoa|Lake/);
  assert.equal(await s.activate(()=>{}),'refused');
  assert.deepEqual(s.report().form?.feedback.not_sent_slots,[0,1]);
  assert.equal(s.report().form?.feedback.next,'review_plan');
  assert.deepEqual(sends,[]);
});

test('re-observation, changed payload, geometry and a new step cannot reuse approval',async()=>{
  const sends:number[]=[];
  const s=createBrowserGoal(goal,query,await preparedEdits(query,i=>sends.push(i)),performance.now()+5000);
  const old=(await s.decide(context(s))).action;
  assert.ok(approveEdit(s,old));
  s.discardUnsentOffer(0);
  const {action}=await s.decide(context(s));
  assert.equal(approveEdit(s,old),false);
  assert.equal(approveEdit(s,{...action,payload:{...action.payload,keys:['Enter']}}),false);
  assert.equal(approveEdit(s,{...action,target:{...action.target!,center:{x:1,y:1}}}),false);
  assert.equal(await s.activate(()=>{}),'refused');
  assert.ok(approveEdit(s,action));
  assert.equal(await s.activate(()=>{}),'advanced');
  await s.decide(context(s));
  assert.equal(await s.activate(()=>{}),'refused');
  assert.deepEqual(sends,[0]);
  assert.deepEqual(s.report().form?.feedback.confirmed_slots,[0]);
  assert.equal(s.report().form?.feedback.next,'inspect');
});

test('proof copies, swapped fields, another world and released handles fail scope checks',async()=>{
  const first=await preparedEdits(query,()=>{});
  const other=await preparedEdits(query,()=>{});
  assert.ok(formScopeMatches(first,query));
  assert.equal(formScopeMatches(other,query,first),false);
  assert.equal(formScopeMatches({...first},query),false);
  const s=createBrowserGoal(goal.replace('Lake','Sea'),query,first,performance.now()+5000);
  assert.equal((await s.decide(context(s))).action.kind,'escalate');
  const live=createBrowserGoal(goal,query,first,performance.now()+5000);
  assert.ok(approveEdit(live,(await live.decide(context(live))).action));
  await first.release();
  assert.equal(await live.activate(()=>assert.fail()),'refused');
  assert.equal(formScopeMatches(first,query),false);
  await other.release();
});

test('feedback separates input events, vector readbacks, host checkpoints and a claimed commit',()=>{
  const evidence=[{index:1,event:'observed',verified:true},{index:3,event:'observed',verified:false},
    {index:4,event:'uncertain',verified:false}] as const;
  const state={dispatch_claimed:true,checkpoints:[{index:1,fields:0},{index:3,fields:2}]};
  const report=editFeedback([1,3,4,6],evidence,'not_sent',false,false,state);
  assert.deepEqual(report,{observed_slots:[1,3],confirmed_slots:[1],uncertain_slots:[4],not_sent_slots:[6],
    terminal:'not_sent',business_checkpoints:[3],business:'unconfirmed',next:'recover_commit',automatic_retry:false});
  assert.equal(editFeedback([],[],'observed',true,false,state).next,'recover_commit');
  assert.equal(editFeedback([],[],'observed',true,true,state).business,'verified');
  assert.equal(editFeedback([],[],'observed',true,false).business,'not_bound');
});

test('a concurrent caller cannot spend the same authorization twice',async()=>{
  const sends:number[]=[];
  const first=await preparedEdits(query,i=>sends.push(i));
  const s=createBrowserGoal(goal,query,first,performance.now()+5000);
  const {action}=await s.decide(context(s));
  assert.ok(approveEdit(s,action));
  const run=()=>s.activate(()=>{});
  assert.deepEqual(await Promise.all([run(),run(),run()]),['advanced','refused','refused']);
  assert.deepEqual(sends,[0]);
  const next=(await s.decide(context(s))).action;
  assert.ok(approveEdit(s,next));
  assert.equal(approveEdit(s,action),false);
  assert.equal(await run(),'refused');
  assert.deepEqual(sends,[0]);
  await first.release();
});

test('a policy failure after approving the first literal reveals no text and sends nothing',async()=>{
  const first=await preparedEdits(query,()=>assert.fail());
  const s=createBrowserGoal(goal,query,first,performance.now()+5000);
  const {action}=await s.decide(context(s));
  const decision=s.constitution({check(a){
    if(a.payload?.text==='Lake')throw Error('Lake');
    return {allowed:true,requiresApproval:false,riskTier:'sensitive',reason:'Genoa'};
  }}).check(action,{goalText:s.sessionGoal,stepsTaken:0,consecutiveNoEffect:0});
  assert.equal(decision.allowed,false);
  assert.equal(await s.activate(()=>assert.fail()),'refused');
  assert.doesNotMatch(JSON.stringify([s.report(),decision]),/Lake|Genoa/);
  await first.release();
});

test('panel dispatch and slot progress share a prefix, never a field index',()=>{
  const plan={types:['textbox','textbox'] as const,writes:[1],at:0};
  const run=new BrowserEditRun();
  assert.throws(()=>run.bindAfterPanel(plan));
  assert.throws(()=>run.begin(0));
  assert.throws(()=>run.begin(0,-1));
  const first=run.begin(0,3);
  assert.equal(run.snapshot(false).feedback.next,'review_plan');
  first.sent();
  assert.throws(()=>first.sent());
  assert.equal(run.snapshot(false).feedback.next,'inspect');
  assert.throws(()=>run.begin(1));
  first.finish('observed');
  assert.throws(()=>run.bindAfterPanel(plan));
  first.confirm();
  assert.equal(run.bindAfterPanel(plan),3);
  assert.equal(run.verifiedPrefix(1),1);
  assert.throws(()=>run.bindAfterPanel(plan));
  assert.throws(()=>first.confirm());
  assert.throws(()=>first.finish('refused'));
  plan.writes[0]=0;
  const before=run.snapshot(false);
  assert.deepEqual(before.feedback.not_sent_slots,[1]);
  assert.equal(before.feedback.next,'inspect');
  before.path[0].verified=false;
  before.navigation.length=0;
  assert.equal(run.snapshot(false).path[0].verified,true);
  assert.equal(run.snapshot(false).navigation[0].index,3);
  assert.throws(()=>run.begin(2));
  const second=run.begin(1);
  assert.throws(()=>second.finish('observed'));
  second.sent();
  assert.throws(()=>second.finish('verified' as 'observed'));
  second.finish('observed');
  assert.throws(()=>run.begin(2));
  assert.equal(run.verifiedPrefix(2),0);
  second.confirm();
  assert.equal(run.verifiedPrefix(2),2);
  assert.throws(()=>run.begin(2,1));
  const last=run.begin(2);
  last.sent();
  assert.equal(run.terminal,'uncertain');
  last.finish('observed');
  assert.equal(run.complete,false);
  assert.equal(run.snapshot(true,{dispatch_claimed:true}).feedback.next,'recover_commit');
  last.confirm();
  assert.equal(run.complete,true);
  assert.equal(run.snapshot(true,{dispatch_claimed:true}).feedback.next,'none');
  assert.throws(()=>run.begin(3));
  assert.equal(run.verifiedPrefix(3),0);
  assert.deepEqual(run.snapshot(true).path.map(x=>x.kind),['panel','textbox','button']);
});

test('a viewport effect requires inspection even if no edits were issued',()=>{
  const plan={types:['textbox'] as const,writes:[0],at:0};
  const view=planViews({width:200,height:100,top:0,max:130},
    [{x:10,y:180,w:100,h:20,start:155,end:200}],[false]);
  assert.deepEqual(view.steps.map(s=>s.kind),['scroll','textbox','review']);
  assert.throws(()=>new BrowserEditRun(undefined,true,view));
  assert.throws(()=>new BrowserEditRun({...plan,at:1}));
  for(const outcome of ['refused','uncertain','observed'] as const){
    const run=new BrowserEditRun(plan,true,view);
    const scroll=run.begin(0);
    if(outcome!=='refused')scroll.sent();
    scroll.finish(outcome);
    const report=run.snapshot(false);
    assert.deepEqual(report.edits,[]);
    assert.deepEqual(report.feedback.not_sent_slots,[0]);
    assert.equal(report.feedback.next,outcome==='refused'?'review_plan':'inspect');
    assert.equal(report.feedback.automatic_retry,false);
    assert.equal(run.terminal,'not_sent');
    assert.throws(()=>run.begin(1));
    if(outcome!=='observed')assert.throws(()=>scroll.confirm());
    else {
      scroll.confirm();
      assert.equal(run.verifiedPrefix(1),1);
      run.begin(1).finish('refused');
      assert.equal(run.snapshot(false).feedback.next,'inspect');
    }
  }
  const edit={event:'observed' as const,index:1,verified:true};
  assert.throws(()=>editFeedback([0],[edit],'not_sent',false,false));
  assert.throws(()=>editFeedback([],[edit],'not_sent',false,false));
});

test('losing the live guard consumes the offer without entering the send boundary',async()=>{
  const prepared=await preparedEdits(query,()=>assert.fail());
  try{
    const s=createBrowserGoal(goal,query,prepared,performance.now()+5000);
    assert.ok(approveEdit(s,(await s.decide(context(s))).action));
    let holds=true;
    assert.equal(await s.activate(()=>assert.fail(),()=>{const prior=holds;holds=false;return prior;}),'refused');
    assert.equal(await s.activate(()=>assert.fail()),'refused');
    assert.equal(s.report().edit_history?.[0].event,'not_sent');
    assert.deepEqual(s.report().form?.feedback.not_sent_slots,[0,1]);
  }finally{await prepared.release();}
});
