import { approveEdit, preparedEdits } from './browserEditFixture.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Script } from 'node:vm';
import { createBrowserGoal, parseBrowserGoal } from '../src/autonomy/browserGoal.ts';
import { browserTextMarker, textProgress, validBrowserText } from '../src/autonomy/browserText.ts';
import { textSource } from '../src/autonomy/browserTextWorld.ts';
import { bindBrowserState } from '../src/autonomy/browserState.ts';
import { prepareBrowserClick } from '../src/autonomy/browserTarget.ts';
import { matchesAccessibleButton } from '../src/autonomy/browserReach.ts';
import { createExecute } from '../src/autonomy/runtime.ts';
import { createAutonomousRunTool } from '../src/tools/autonomousRun.ts';
import type { Config } from '../src/config.ts';
import type { PolicyContext } from '../src/autonomy/policyEngine.ts';

const page='https://example.invalid/form';
const goal='Fill "City" with "PrivateTown" and fill "Group" with "PrivateTeam" and press "Save".';
const query=parseBrowserGoal(goal)!;
const text=query.text!;
const deadline=()=>performance.now()+10000;

test('form grammar shares the literal parser and never infers the final action',()=>{
  assert.deepEqual(text.fields,[{label:'City',expected:'PrivateTown'},{label:'Group',expected:'PrivateTeam'}]);
  assert.equal(query.label,'Save');
  assert.deepEqual(parseBrowserGoal('在「城市」中输入「杭州」，在「备注」中输入「周四」，然后点击「保存」按钮，然后确认状态「已完成」'),
    {role:'button',label:'保存',expectedStatus:'已完成',text:{fields:[{label:'城市',expected:'杭州'},{label:'备注',expected:'周四'}]}});
  assert.deepEqual(parseBrowserGoal('Type "Abc" in all upper case letters in the text input and press Submit.')?.text?.fields,
    [{label:'',expected:'ABC'}]);
  assert.equal(parseBrowserGoal('Enter "London" into the text field and press Submit.')?.text?.fields[0].expected,'London');
  assert.equal(parseBrowserGoal('Fill "City" with "New York, NY", then click button "Apply"')?.text?.fields[0].expected,'New York, NY');
  for (const wrong of [
    'Fill "City" with "Boston"','Fill "City" with "" and press "OK"',goal+' Click button End.',
    goal.replace('Group','city'),goal.replace('Group','Password'),goal.replace('Group','账号'),
    goal.replace('Save','Delete'),goal.replace('PrivateTeam','Hi\nTeam'),goal.replace('PrivateTeam','\u200b'),
    'Fill field below "City" with "Paris" and press "OK"', 'In the tab "Work", '+goal,
    'Fill "Group" with "Q" and press Submit, then click button "Save".',
    'Fill "City" with "A" and fill "City" with "B" and press Submit.',
    'Enter "A" into the text field and fill "City" with "B" and press Submit.',
  ]) assert.equal(parseBrowserGoal(wrong),null,wrong);
  new Script(textSource);
});

test('untrusted text bindings and contradictory control modes fail before browser access',async()=>{
  let reads=0;
  for(const [i,param] of [{...query},{...query,role:'link'}, {...query,sequence:[]},
    {...query,route:{kind:'tabs'}},{...query,choices:{fields:[]}}, {...query,text:{fields:[]}}].entries()){
    await assert.rejects(prepareBrowserClick({...param,reachCheck:i!==0} as typeof query,page,async()=>{reads++;return {};},3000,()=>false));
  }
  assert.equal(reads,0);
  assert.equal(validBrowserText({fields:[{label:'passcode',expected:'x'}]}),false);
  const tool=createAutonomousRunTool({autonomyEnabled:true,autonomyBrowserText:false} as Config);
  const msg=await tool.execute({browser_goal:'execute',goal,autonomyBrowserText:true});
  assert.match(msg,/text editing disabled/i);
  assert.doesNotMatch(msg,/Private/);
});

test('field names require one accessible editable node and the right exact role',()=>{
  const n={backendDOMNodeId:8,ignored:false,role:{value:'textbox'},name:{value:'City'},properties:[]};
  assert.equal(matchesAccessibleButton([n],8,'City','textbox'),true);
  assert.equal(matchesAccessibleButton([n],8,'City'),false);
  for(const invalid of [[n,n],[{...n,role:{value:'searchbox'}}],[{...n,ignored:true}],
    [{...n,properties:[{name:'readonly',value:{value:true}}]}],[{...n,backendDOMNodeId:9}]]){
    assert.equal(matchesAccessibleButton(invalid,8,'City','textbox'),false);
  }
});

test('initial match vector is immutable and cannot be re-ordered across continuations',()=>{
  const first=textProgress(text,{initial:[true,false],at:0},'textbox');
  assert.deepEqual(first.writes,[1]);
  assert.throws(()=>{(first.writes as number[]).push(2);});
  assert.equal(textProgress(text,{initial:[true,false],at:1},'button',first).at,1);
  for(const bad of [null,{}, {at:1,initial:[0,1]},{at:1,initial:[false,true]},{at:1,initial:[]},
    {at:0,initial:[true,false]}, {at:2,initial:[true,false]}]){
    assert.throws(()=>textProgress(text,bad,'button',first));
  }
  assert.throws(()=>textProgress(text,{at:0,initial:[false,true]},'button'));
  assert.equal(textProgress(text,{at:0,initial:[true,true]},'button').writes.length,0);
});

const prepare=(log:number[],mode='')=>preparedEdits(query,i=>log.push(i),mode);

const context=(criterion:string,i=0)=>({
  spec:{goal:browserTextMarker,successCriteria:[criterion]},snapshot:{width:500,height:400,popups:[]},history:Array(i).fill({}),
} as unknown as PolicyContext);

test('text action values are bound outside policy history, checked with the real goal and never routed to OS type',async()=>{
  const log:number[]=[];
  const session=createBrowserGoal(goal,query,await prepare(log),deadline());
  const execute=createExecute({browserGoal:session,spec:context(session.criterion).spec});
  const approvals:unknown[]=[];
  const rules=session.constitution({check(a,ctx){
    assert.equal(ctx.goalText,goal);
    approvals.push(a.payload?.text??a.target?.label);
    return {allowed:true,requiresApproval:false,riskTier:'sensitive',reason:'PrivateTown'};
  }});
  for(let i=0;i<3;i++){
    const {action}=await session.decide(context(session.criterion,i));
    assert.equal(action.kind,i===2?'click':'type');
    assert.doesNotMatch(JSON.stringify(action),/Private/);
    const decision=rules.check(action,{goalText:browserTextMarker,stepsTaken:i,consecutiveNoEffect:0});
    assert.equal(decision.allowed,true);
    assert.doesNotMatch(JSON.stringify(decision),/Private/);
    for(const invalid of [{...action,kind:i===2?'type' as const:'click' as const},
      {...action,payload:{...action.payload,text:'override'}}, {...action,payload:{...action.payload,browserStep:i+1}}]){
      assert.notEqual((await execute(invalid)).outcome,'progress');
    }
    assert.equal(log.length,i);
    assert.equal((await execute(action)).outcome,'progress');
    assert.notEqual((await execute(action)).outcome,'progress');
    assert.equal(log.length,i+1);
    assert.equal(session.proves(session.criterion),i===2);
    assert.equal(session.verifiedChoiceCount(i),i===2?0:i+1);
  }
  assert.deepEqual(approvals,['PrivateTown','PrivateTeam','Save','PrivateTeam','Save','Save']);
  assert.equal(session.report().form?.verified_at_button,true);
  assert.doesNotMatch(JSON.stringify(session.report()),/Private/);
});

test('final button approval is checked before the first field edit',async()=>{
  const log:number[]=[];
  const session=createBrowserGoal(goal,query,await prepare(log),deadline());
  const rules=session.constitution({check(a){return {allowed:true,requiresApproval:a.kind==='click',riskTier:'sensitive',reason:'PrivateTown'};}});
  const {action}=await session.decide(context(session.criterion));
  const decision=rules.check(action,{goalText:browserTextMarker,stepsTaken:0,consecutiveNoEffect:0});
  assert.equal(decision.requiresApproval,true);
  assert.doesNotMatch(JSON.stringify(decision),/Private/);
  assert.deepEqual(log,[]);
});

test('failed field receipts, missing feedback or changed continuation consume a single edit',async()=>{
  for(const mode of ['lost','conflict','missing','drift','broken','budget']){
    const log:number[]=[];
    const session=createBrowserGoal(goal,query,await prepare(log,mode),deadline(),undefined,mode==='budget'?2:3);
    assert.ok(approveEdit(session,(await session.decide(context(session.criterion))).action));
    const status=await session.activate(()=>{});
    assert.equal(status,mode==='budget'?'refused':mode==='lost'?'uncertain':'incomplete');
    assert.equal(await session.activate(()=>{}),'refused');
    assert.deepEqual(log,mode==='budget'?[]:[0]);
    assert.equal(session.proves(session.criterion),false);
    assert.equal(session.report().event,'not_sent');
  }
});

test('autosave slots retain original request indices and cannot skip a mandatory change',async()=>{
  const change=(before:number)=>[{pointer:'/n',before,after:before+1}];
  let n=0;
  const bind=async(steps:unknown[])=> (await bindBrowserState('',{
    plan:JSON.stringify({goal,pageUrl:page,version:2,steps}),async read(){return JSON.stringify({n});}
  },goal,page,deadline(),undefined,{textFields:steps.length-1}))!;
  const omitted=await bind([change(0),change(1),change(2)]);
  assert.equal(omitted.selectTextEdits([1]),false);
  assert.equal(await omitted.preflight(),false);
  omitted.close();
  for (const wrong of [[1,1],[1,0],[-1],[2],[1.5]]) {
    const bad=await bind([[],[],change(0)]);
    assert.equal(bad.selectTextEdits(wrong),false);
    bad.close();
  }
  const kept=await bind([[],change(0),change(1)]);
  assert.equal(kept.selectTextEdits([1]),true);
  assert.equal(kept.selectTextEdits([0,1]),false);
  assert.deepEqual(kept.report().step_indices,[1,2]);
  assert.equal(await kept.preflight(),true);
  n=1;
  assert.equal(await kept.advance(0),true);
  assert.equal(kept.report().checkpoints?.[0].index,1);
  assert.equal(await kept.preflight(),true);
  n=2;
  assert.equal(await kept.reconcile(),'matched');
  kept.close();
  n=0;
  const all=await bind([...Array(8).fill([]),change(0)]);
  assert.ok(all.selectTextEdits([]));
  assert.equal(all.report().current_step,8);
  all.close();
});
