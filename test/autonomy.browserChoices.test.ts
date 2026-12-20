import { approveEdit, preparedEdits } from './browserEditFixture.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBrowserGoal, parseBrowserGoal } from '../src/autonomy/browserGoal.ts';
import { choiceProgress, validChoices, type BrowserChoices } from '../src/autonomy/browserChoices.ts';
import type { PolicyContext } from '../src/autonomy/policyEngine.ts';
import { createExecute } from '../src/autonomy/runtime.ts';
import { createAutonomousRunTool } from '../src/tools/autonomousRun.ts';
import type { Config } from '../src/config.ts';

const goal='Check "Digest", uncheck "Ads", select radio "Weekly", then click button "Save", then verify status "Saved".';
const query = parseBrowserGoal(goal)!;
const plan = query.choices!;
const fields = [
  {label:'Digest',kind:'checkbox',checked:true}, {label:'Ads',kind:'checkbox',checked:false},
  {label:'Weekly',kind:'radio',checked:true},
] as const;
const types = fields.map(f=>f.kind);
const initial = [false,false,false];

test('explicit choice grammar compiles mixed localized actions, retaining punctuation inside names', () => {
  const expected = {role:'button',label:'Save',choices:{fields},expectedStatus:'Saved'};
  assert.deepEqual(query,expected);
  assert.deepEqual(parseBrowserGoal('勾选「Digest」，取消勾选「Ads」，选择单选项「Weekly」，然后点击「Save」按钮，然后确认状态「Saved」'),expected);
  assert.deepEqual(parseBrowserGoal('勾选「安静，睡眠」，然后点击「应用」按钮')?.choices,
    {fields:[{label:'安静，睡眠',kind:'checkbox',checked:true}]});
  assert.equal(parseBrowserGoal('Check "A, B", then click button "Go".')?.choices?.fields[0].label,'A, B');
  assert.deepEqual(parseBrowserGoal('Select A, b2 and click OK.')?.choices,
    {exact:true,fields:['A','b2'].map(label=>({label,kind:'choice',checked:true}))});
  assert.deepEqual(parseBrowserGoal('Select nothing and click OK.')?.choices,{exact:true,fields:[]});
});

test('no inferred opposite action, second submission, repeated field, stray verb or conflicting search', () => {
  for (const g of [
    'Select A, A and click OK.', 'Select nothing, A and click Save', 'Check "A", uncheck "A", then click button "Save"',
    'Select "A" and click OK.', 'Select A and click Confirm and click OK.', 'Select * and click Apply.',
    'Select A or B and click Save.', 'Check "A", , then click button "Save"', 'Check " A", then click button "Save"',
    'Check "A", then click link "Save"', 'Check "A", then click button "OK", then click button "Save"',
    'Check "A", then click button "Save" later', 'Select A\nand click OK', '勾选「甲」，然后点击「乙」链接',
    '切换标签页，找到并勾选「甲」，然后点击「乙」按钮','Clear radio "A", then click button "OK"',
    'Check "A", then click button "Save", then verify status ""',
    'Select '+Array.from({length:17},(_,i)=>'a'+i).join(', ')+' and click Save',
  ]) assert.equal(parseBrowserGoal(g),null,g);
  for (const raw of [null,{}, {fields:[]},{fields:[null]}, {fields,exact:false}, {fields,exact:true},
    {fields:[{...fields[2],checked:false}]}, {fields:[{...fields[1],kind:'choice'}]},
    {fields:[{...fields[0],label:'A'.repeat(129)}]}]) assert.equal(validChoices(raw as BrowserChoices),false);
});

test('host independently recomputes differences on every continuation and rejects drift', () => {
  const evidence={at:0,types,initial};
  const first=choiceProgress(plan,evidence,'checkbox');
  assert.deepEqual(first.writes,[0,2]);
  assert.throws(()=>{(first.writes as number[]).push(3);});
  const second=choiceProgress(plan,{...evidence,at:1},'radio',first);
  const last=choiceProgress(plan,{...evidence,at:2},'button',second);
  assert.throws(()=>choiceProgress(plan,{...evidence,at:3},'button',last));
  for (const invalid of [undefined,null,{},evidence,{...evidence,at:2},
    {at:1,initial:[],types},{at:1,initial,types:[]},{at:1,initial,types:types.map(()=> 'checkbox')},
    {at:1,initial:[false,true,false],types},{at:1,initial:[true,false,false],types},
    {at:1,initial:[false,false,1],types}]) assert.throws(()=>choiceProgress(plan,invalid,'radio',first));
  assert.throws(()=>choiceProgress(plan,evidence,'button'));
  assert.throws(()=>choiceProgress(plan,{...evidence,at:2},'checkbox',second));
  const exact=parseBrowserGoal('Select A, B and click OK')!.choices!;
  for (const pair of [['checkbox','radio'],['radio','radio']]) {
    assert.throws(()=>choiceProgress(exact,{at:0,types:pair,initial:[false,false]},pair[0]));
  }
  assert.equal(choiceProgress(plan,{...evidence,initial:fields.map(f=>f.checked)},'button').writes.length,0);
});

const prepare=(steps:string[],mode='normal')=>preparedEdits(query,(_,kind)=>steps.push(kind),mode);
const context=(criterion:string, step=0) => ({
  spec:{goal,successCriteria:[criterion]},snapshot:{width:500,height:300,popups:[]},history:Array(step).fill({}),
} as unknown as PolicyContext);

test('each difference needs a fresh policy decision, prior steps and forged approvals cannot replay',async()=>{
  const steps:string[]=[];
  const web=createBrowserGoal(goal,query,await prepare(steps),performance.now()+4000);
  const execute=createExecute({browserGoal:web,spec:context(web.criterion).spec});
  for (const [i,label] of ['Digest','Weekly','Save'].entries()) {
    const ctx=context(web.criterion,i);
    const {action}=await web.decide(ctx);
    assert.equal(action.target?.label,label);
    assert.equal(action.riskTier,'sensitive');
    assert.equal(web.proves(web.criterion),false);
    assert.ok(approveEdit(web,action));
    await execute({...action,riskTier:'benign'});
    await execute({...action,payload:{...action.payload,browserStep:i+1}});
    assert.equal(steps.length,i);
    assert.equal(web.verifiedChoiceCount(i),0);
    assert.equal((await execute(action)).outcome,'progress');
    assert.equal(web.verifiedChoiceCount(i),i<2?i+1:0);
    assert.equal(web.verifiedChoiceCount(i+1),0);
    assert.equal((await execute(action)).outcome,'no_effect');
  }
  assert.deepEqual(steps,['checkbox','radio','button']);
  assert.equal(web.proves(web.criterion),true);
  const report=web.report(true);
  assert.equal(report.downstream_verified,false);
  assert.equal(report.status_verified,true);
  assert.equal(report.form?.verified_at_button,true);
  assert.deepEqual(report.form?.edits.map(e=>e.index),[0,2]);
  assert.ok(!JSON.stringify(report).includes('Digest'));
});

test('missing, unstable or corrupt continuation and lost replies leave the final button unissued',async()=>{
  for (const mode of ['loss','broken','drift','missing','unstable']) {
    const steps:string[]=[];
    const web=createBrowserGoal(goal,query,await prepare(steps,mode),performance.now()+3000);
    assert.ok(approveEdit(web,(await web.decide(context(web.criterion))).action));
    assert.equal(await web.activate(()=>{}),mode==='loss'?'uncertain':'incomplete');
    assert.equal((await web.decide(context(web.criterion,web.step))).action.kind,'escalate');
    assert.equal(await web.activate(()=>{}),'refused');
    assert.equal(web.verifiedChoiceCount(0),0);
    assert.deepEqual(steps,['checkbox']);
    assert.equal(web.report().event,'not_sent');
    assert.equal(web.report().form?.verified_at_button,false);
    assert.equal(web.proves(web.criterion),false);
  }
});

test('risk takes the maximum over the entire plan, including a later option',async()=>{
  const risky=goal.replace('Weekly','Delete');
  assert.equal(createBrowserGoal(risky,parseBrowserGoal(risky)!,await prepare([]),performance.now()+3000).tier,'destructive');
});

test('disabled or dry-run writes stay outside the browser, even with injected arguments', async()=>{
  let fetches=0;
  for (const enabled of [false,true]) {
    const tool=createAutonomousRunTool({autonomyEnabled:true,autonomyBrowserChoices:enabled,
      autonomyTimeBudgetSec:10,dryRun:enabled} as Config,{webBrowserDriver:{
        endpoint:'http://127.0.0.1:1',targetId:'bound',expectedPageUrl:'https://example.invalid/',
        fetch:async()=>{fetches++;throw Error();},
      }});
    for (const mode of enabled?['execute']:['preview','execute']) {
      const value=JSON.parse(await tool.execute({goal,browser_goal:mode,autonomyBrowserChoices:true}));
      assert.equal(value.status,'FAILED');
    }
  }
  assert.equal(fetches,0);
});

const scopedGoal = 'In the tab "Preferences", ' + goal;
const scoped = parseBrowserGoal(scopedGoal)!;
const panel=(steps:string[],mode='normal',name='Preferences',kind:'tab'|'section'='tab')=>
  preparedEdits(scoped,(_,k)=>steps.push(k),mode,{name,kind});

test('scoped choices require one explicit panel, quoted labels and no free exploration',()=>{
  assert.deepEqual(scoped,{...query,route:{kind:'tabs',within:'Preferences'}});
  assert.deepEqual(parseBrowserGoal('在「首选项」折叠区中勾选「甲」，然后点击「乙」按钮'),{
    choices:{fields:[{label:'甲',kind:'checkbox',checked:true}]},
    role:'button',label:'乙',route:{kind:'sections',within:'首选项'},
  });
  assert.deepEqual(parseBrowserGoal('In section "P", Select A, B and click Go.')?.route,{kind:'sections',within:'P'});
  for (const prefix of ['Switch between the tabs to find and ', 'Expand sections to find and ',
      'In tab "A", In tab "B", ', 'In tab "", ', 'In tab " Preferences", ']) {
    assert.equal(parseBrowserGoal(prefix + goal),null,prefix);
  }
});

test('navigate first, then bind only the newly observed form, preserving global step authorization',async()=>{
  const steps:string[]=[];
  const web=createBrowserGoal(scopedGoal,scoped,await panel(steps),performance.now()+5000,undefined,4);
  assert.equal(web.report().form,undefined);
  const ctx={...context(web.criterion),spec:{...context(web.criterion).spec!,goal:scopedGoal}};
  const execute=createExecute({browserGoal:web,spec:ctx.spec});
  const expected=['tab','checkbox','radio','button'];
  for(const [index,label] of ['Preferences','Digest','Weekly','Save'].entries()){
    const {action}=await web.decide({...ctx,history:Array(index).fill({})});
    assert.equal(action.target?.label,label);
    assert.equal(action.payload?.browserStep,index);
    assert.equal(web.proves(web.criterion),false);
    assert.ok(approveEdit(web,action));
    const result=await execute(action);
    assert.equal(result.outcome,'progress',String(result.note));
    assert.equal((await execute(action)).outcome,'no_effect');
    assert.deepEqual(steps,expected.slice(0,index+1));
  }
  const report=web.report();
  assert.equal(web.proves(web.criterion),true);
  assert.deepEqual(report.navigation,[{index:1,event:'observed',verified:true}]);
  assert.deepEqual(report.form?.edits.map(e=>e.index),[0,2]);
  assert.equal(report.form?.verified_at_button,true);
  assert.equal(report.status_verified,true);
});

test('no action on an unrelated, wrong-role, destructive or duplicate navigation step',async()=>{
  for(const scenario of ['wrong-name','wrong-type','destructive','repeat','skipped-field','missing','budget','short']){
    const steps:string[]=[];
    if(scenario==='wrong-name'||scenario==='wrong-type'){
      await assert.rejects(panel(steps,scenario,scenario==='wrong-name'?'Other':'Preferences',
        scenario==='wrong-type'?'section':'tab'),/role conflict/);
      assert.deepEqual(steps,[]);
      continue;
    }
    const first=await panel(steps,scenario);
    const command=scenario==='destructive'?scopedGoal.replace('Preferences','Delete'):scopedGoal;
    const web=createBrowserGoal(command,parseBrowserGoal(command)!,first,performance.now()+5000,undefined,
      scenario==='budget'?3:scenario==='short'?1:4);
    const ctx=context(web.criterion);
    const result=await web.decide({...ctx,spec:{...ctx.spec!,goal:command}});
    if (scenario==='destructive') assert.equal(result.action.kind,'escalate');
    else assert.ok(approveEdit(web,result.action));
    const status=await web.activate(()=>{});
    assert.ok(['refused','incomplete'].includes(status));
    assert.equal(await web.activate(()=>{}),'refused');
    assert.deepEqual(steps,['destructive','short'].includes(scenario)?[]:['tab']);
    assert.equal(web.proves(web.criterion),false);
    if (scenario==='budget') {
      assert.equal(web.report().panel_stop,'insufficient_steps');
      assert.equal(web.report().form?.feedback.next,'inspect');
    }
    if (steps.length){
      assert.equal(web.report().edit_history?.[0].kind,'panel');
      if(!web.report().form)assert.equal(web.report().pending_feedback?.next,'inspect');
    }
    if (scenario==='missing') assert.equal(web.report().panel_stop,'target_not_seen');
    assert.equal(web.report().form?.edits.length??0,0);
  }
});

test('a named panel form needs both host settings before any socket can open',async()=>{
  let connections=0;
  for(const [explore,choices] of [[false,false],[true,false],[false,true]]) {
    const tool=createAutonomousRunTool({autonomyEnabled:true,autonomyMaxSteps:10,autonomyTimeBudgetSec:10,
      autonomyBrowserExplore:explore,autonomyBrowserChoices:choices} as Config,{webBrowserDriver:{
        endpoint:'http://127.0.0.1:1',targetId:'bound',expectedPageUrl:'https://example.invalid/',
        fetch:async()=>{connections++;throw Error();},
      }});
    for(const mode of ['preview','execute']) {
      const reply=await tool.execute({goal:scopedGoal,browser_goal:mode,autonomyBrowserExplore:true,autonomyBrowserChoices:true});
      assert.equal(JSON.parse(reply).status,'FAILED');
    }
  }
  assert.equal(connections,0);
});
