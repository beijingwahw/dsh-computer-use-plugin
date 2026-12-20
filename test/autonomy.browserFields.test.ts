import test from 'node:test';
import assert from 'node:assert/strict';
import { GoalStateMachine } from '../src/autonomy/goalState.ts';
import { runAutonomousLoop } from '../src/autonomy/autoPilot.ts';
import { fieldRoles, fieldValue, isField, matchesListSelection } from '../src/autonomy/browserFields.ts';
import { parseFocus, validFocus } from '../src/autonomy/browserFocus.ts';
import { parseBrowserGoal, createBrowserGoal, isBrowserCriterion } from '../src/autonomy/browserGoal.ts';
import { prepareBrowserClick, type PreparedBrowserClick } from '../src/autonomy/browserTarget.ts';
import { validBrowserText, textProgress } from '../src/autonomy/browserText.ts';
import { matchesAccessibleButton } from '../src/autonomy/browserReach.ts';
import { createAutonomousRunTool } from '../src/tools/autonomousRun.ts';
import { createExecute } from '../src/autonomy/runtime.ts';
import type { PolicyContext } from '../src/autonomy/policyEngine.ts';
import type { Config } from '../src/config.ts';

test('only the current browser session can prove focus or click, even when OCR and prior status match',async()=>{
  for(const kind of ['focus','click'] as const){
    for(const source of ['visible','prior','receipt','live']){
      const criterion=kind==='focus'?'FOCUS WEB HELD: "City"':'CLICK WEB BUTTON: "Review"';
      const goal=new GoalStateMachine({goal:'Bound action',successCriteria:[criterion],maxSteps:2},()=>1);
      if(source==='prior')goal.recordCriterion(0,'met');
      let dispatched=false;
      const loop=await runAutonomousLoop({
        goal,
        perceive:async()=>({takenAt:1,width:500,height:400,dhash:'9f3a',elements:[],textDigest:criterion,
          popups:[],focusedRegion:null,sceneLabel:'Test',degraded:[]}),
        policy:{decide:async()=>({action:{kind,payload:{criterion,grounding:'browser-control'},
          riskTier:'sensitive',utility:1,rationale:'检查当前会话',expectedEffect:'核对操作'},
          uncertain:false,degraded:false})},
        execute:async()=>{
          dispatched=true;
          return {outcome:'progress',physicalDispatches:0,
            ...(source==='receipt'?{criteriaEvidence:[{index:0,status:'met' as const}]}:{})};
        },
        browserGoal:{
          matches:()=>true,proves:c=>source==='live' && c===criterion && dispatched,
          verifiedChoiceCount:()=>0,
        },
        criteriaRecheck:async()=>criterion,
        now:()=>1,sleep:async()=>{},
      });
      assert.equal(loop.phase==='achieved',source==='live',kind+' '+source);
      assert.equal(goal.progress.criteriaStatus[0]?.status==='met',source==='live',kind+' '+source);
    }
  }
});

test('calendar order is explicit and date conversion does not depend on timezone or JS rollover',()=>{
  assert.equal(fieldValue('date','02/04/2028'),null);
  assert.equal(fieldValue('date','02/04/2028','mdy'),'2028-02-04');
  assert.equal(fieldValue('date','02/04/2028','dmy'),'2028-04-02');
  assert.equal(fieldValue('date','2028年2月29日'),'2028-02-29');
  assert.equal(fieldValue('date','2000-02-29'),'2000-02-29');
  for (const invalid of ['1900-02-29','0000-01-01','2024-11-31','2024-00-01','2024-13-01','04/31/2026','31/03/2026']) {
    assert.equal(fieldValue('date',invalid,'mdy'),null);
  }
  const goal='Enter 04/02/2026 as the date and hit submit.';
  assert.equal(parseBrowserGoal(goal),null);
  assert.deepEqual(parseBrowserGoal(goal,'mdy'),{label:'Submit',role:'button',
    text:{fields:[{label:'',kind:'date',expected:'2026-04-02'}]}});
  assert.equal(parseBrowserGoal(goal,'month'),null);
});

test('plain calendar and decimal domains reject coercion, exponents, ambiguous hours and zone suffixes',()=>{
  assert.equal(fieldValue('time','12:01 am'),'00:01');
  assert.equal(fieldValue('time','12:01 PM'),'12:01');
  assert.equal(fieldValue('time','1:59 pm'),'13:59');
  assert.equal(fieldValue('datetime-local','2028-02-29 9:28'),'2028-02-29T09:28');
  assert.equal(fieldValue('month','2028-12'),'2028-12');
  for(const v of ['24:00','6:5','03:11Z','10:00:00','0:01 am','13:12 PM','9:60'])assert.equal(fieldValue('time',v),null);
  for(const v of ['2027-02-29T22:02','2028-02-29T14:21Z','2028-02-29 14:21+11'])assert.equal(fieldValue('datetime-local',v),null);
  assert.equal(fieldValue('month','2026-13'),null);
  for(const v of ['-0','+01','020','1e3','0.0000001','1,100','2.','Infinity','999999999999.9999'])assert.equal(fieldValue('number',v),null);
  assert.equal(fieldValue('number','-12.50'),'-12.50');
  assert.equal(isField('constructor'),false);
  assert.equal(isField('__proto__'),false);
});

const goal='在「日期」中输入日期「2028年2月29日」，在「时间」中输入时间「9:05」，在「区域」中选择「蓝区」值为「B」，在「备注」中输入「保留」，然后点击「保存」按钮，然后确认状态「已保存」';
test('mixed plans keep quoted content, selection identity and caller order, disallow unsafe or inferred targets',()=>{
  assert.deepEqual(parseBrowserGoal(goal)?.text?.fields,[
    {label:'日期',expected:'2028-02-29',kind:'date'},{label:'时间',expected:'09:05',kind:'time'},
    {label:'区域',kind:'select',option:'蓝区',expected:'B'},{label:'备注',expected:'保留'}]);
  const selection='Select "Team" option "Blue and Red" with value "br" and press "Apply"';
  assert.equal(parseBrowserGoal(selection)?.text?.fields[0].option,'Blue and Red');
  for(const g of [goal.replace('「备注」','「区域」'),goal.replace('蓝区','删除'),goal.replace('「日期」','「密码」'),
    goal.replace('9:05','99:99'),goal.replace('然后点击「保存」按钮，',''),goal+'，清空历史',
    'Fill date "Start" with "2028-02-29"','Fill date "Start" with "2028-02-29" and press "Delete"',
    'Enter 12:01 as the time and press Submit, then click button "OK".'])assert.equal(parseBrowserGoal(g),null,g);
  for(const f of [{kind:'time',expected:'1:00 pm'},{kind:'date',expected:'04/01/2024'},
    {kind:'number',expected:'01'},{kind:'select',expected:'Hidden'},{kind:'constructor',expected:'x'},
    {kind:'textbox',expected:'2',option:'x'},{kind:'date',expected:'not a date'}]){
    assert.ok(!validBrowserText({fields:[{label:'Ordinary',...f}]} as never));
  }
});

test('a multiselect has an explicit, bounded set of literals in English or Chinese',()=>{
  const en='Fill "City" with "Tower" and select "Team" options "Delta" + "Alpha" and press "Apply"';
  const zh='在「团队」中多选「蓝区」、「红区」，然后点击「保存」按钮';
  assert.deepEqual(parseBrowserGoal(en)?.text?.fields,[{label:'City',expected:'Tower'},
    {kind:'multiselect',label:'Team',values:['Delta','Alpha']}]);
  assert.deepEqual(parseBrowserGoal(zh)?.text?.fields,[{kind:'multiselect',label:'团队',values:['蓝区','红区']}]);
  assert.deepEqual(parseBrowserGoal('Select Ella, Mike from the scroll list and click Submit.')?.text?.fields,
    [{kind:'multiselect',label:'',values:['Ella','Mike']}]);
  assert.deepEqual(parseBrowserGoal('Select "Team" options "A, B" + "Red and Blue" and press "Apply"')?.text?.fields[0].values,
    ['A, B','Red and Blue']);
  assert.equal(fieldValue('multiselect','Blue'),null);
  assert.equal(fieldRoles.multiselect,'listbox');
  for(const body of ['Select A or B','Select A and B','Select A,','Select A, Ａ','Select A, a','Select only A',
      'Select A, B, C, D, E, F, G, H, I','Select A, then click C','Select A\nB','Select A, Delete']){
    assert.equal(parseBrowserGoal(body+' from the scroll list and click Submit.'),null,body);
  }
  for(const suffix of ['"One" +','"One" or "Two"','"One" + "one"','"One" + "Two" with value "code"','""'])
    assert.equal(parseBrowserGoal('Select "Team" options '+suffix+' and press "Apply"'),null,suffix);
  assert.equal(parseBrowserGoal('Select "Team" options "One" + "Two"'),null);
});

test('list evidence checks both positive and negative membership and the full accessible option inventory',()=>{
  const ax=(name:string,selected:unknown,id:number)=>({role:{value:'option'},name:{value:name},
    properties:[{name:'selected',value:{value:selected}}],backendDOMNodeId:id,ignored:false});
  const a=ax('Alpha',true,1),b=ax('Beta',false,2),c=ax('Delta',true,3);
  const check=(nodes:unknown,filled=true)=>matchesListSelection(nodes,['Alpha','Beta','Delta'],['Delta','Alpha'],filled);
  assert.ok(check([a,b,c]));
  assert.ok(check([ax('Alpha',false,1),b,ax('Delta',false,3)],false));
  assert.ok(!check([a,b,c],false));
  for(const bad of [[a,b],[c,b,a],[a,b,ax('Delta',false,3)],[a,ax('Beta',true,2),c],[a,b,ax('Delta',true,1)],
    [a,{...b,ignored:true},c],[a,ax('Beta','false',2),c],[a,b,{...c,properties:[]}],[a,b,ax('Other',true,3)],
    [a,b,{...c,properties:[...c.properties,...c.properties]}],[a,null,c]])assert.ok(!check(bad));
});

test('multiselect rejects scalar overrides and needs all three host gates even in preview',async()=>{
  const request='Select "Team" options "Delta" + "Alpha" and press "Apply"';
  const q=parseBrowserGoal(request)!;
  let calls=0;
  for(const props of [{expected:'Delta'},{option:'Delta'},{values:[]},{values:['Alpha','Ａlpha']},{values:'Alpha'},
    {values:['Alpha','']},{values:['Alpha','Delete']},{standalone:true}]){
    const bad={fields:[{...q.text!.fields[0],...props}]} as never;
    assert.ok(!validBrowserText(bad));
    await assert.rejects(prepareBrowserClick({...q,text:bad,reachCheck:true},'https://example.invalid/',async()=>{
      calls++;return {};
    },3000,()=>false));
  }
  assert.equal(calls,0);
  const gates={autonomyBrowserFields:true,autonomyBrowserText:true,autonomyBrowserMultiSelect:true};
  for(const gate of Object.keys(gates)){
    const tool=createAutonomousRunTool({autonomyEnabled:true,...gates,[gate]:false} as Config);
    for(const mode of ['preview','execute']){
      const result=await tool.execute({...gates,browser_goal:mode,goal:request});
      assert.match(result,/disabled/i);
      assert.doesNotMatch(result,/Delta|Alpha/);
    }
  }
});

test('field kind and pending vector are immutable evidence, including when a field is skipped',()=>{
  const text=parseBrowserGoal(goal)!.text!;
  const proof={at:0,initial:[true,false,false,true],domains:['date','time','select','textbox']};
  const first=textProgress(text,proof,'time');
  assert.deepEqual(first.writes,[1,2]);
  assert.throws(()=>textProgress(text,proof,'textbox'));
  assert.throws(()=>textProgress(text,{...proof,domains:undefined},'time'));
  const second=textProgress(text,{...proof,at:1},'select',first);
  assert.throws(()=>textProgress(text,{...proof,at:1,domains:['month','time','select','textbox']},'select',first));
  assert.equal(textProgress(text,{...proof,at:2},'button',second).at,2);
  for(const role of Object.values(fieldRoles)){
    const node={backendDOMNodeId:4,ignored:false,role:{value:role},name:{value:'Day'},properties:[]};
    assert.ok(matchesAccessibleButton([node],4,'Day',role));
    assert.ok(!matchesAccessibleButton([node],4,'Day'));
    assert.ok(!matchesAccessibleButton([{...node,properties:[{name:'readonly',value:{value:true}}]}],4,'Day',role));
  }
});

test('focus has an event-only and a retained mode, with no extra implicit action',()=>{
  assert.deepEqual(parseFocus('Focus into the 2nd input textbox.')?.focus,{mode:'event',ordinal:2});
  assert.deepEqual(parseFocus('聚焦第2个输入框')?.focus,{mode:'held',ordinal:2});
  assert.deepEqual(parseFocus('保持焦点在「城市」文本框')?.focus,{mode:'held',name:'城市'});
  assert.ok(isBrowserCriterion('FOCUS WEB HELD: "City"'));
  for(const bad of ['Focus the 11st textbox','Focus the 0th textbox','Focus the 17th textbox','Focus the 01st textbox',
    'Focus into the textbox and submit','Focus the 2nd "Name" textbox','聚焦第0个输入框','Focus the textbox and click Submit']){
    assert.equal(parseBrowserGoal(bad),null,bad);
  }
  assert.ok(!validFocus({mode:'event',ordinal:1,name:'City'},'City'));
});

test('typed form and focus require host gates, not flags supplied to the tool',async()=>{
  const tool=createAutonomousRunTool({autonomyEnabled:true,autonomyBrowserText:true} as Config);
  for(const mode of ['preview','execute']){
    const result=await tool.execute({browser_goal:mode,goal,autonomyBrowserFields:true});
    assert.match(result,/Typed browser fields disabled/);
    assert.doesNotMatch(result,/蓝区|2028/);
    const focus=await tool.execute({browser_goal:mode,goal:'Focus the textbox',autonomyBrowserFocus:true});
    assert.match(focus,/Browser focus disabled/);
  }
  const noOrder=await tool.execute({browser_goal:'execute',goal:'Enter 01/02/2024 as the date and press Submit.',dateOrder:'mdy'});
  assert.match(noOrder,/binding unavailable/i);
});

test('focus cannot combine with input, clicks, or navigation before any browser access',async()=>{
  const q=parseBrowserGoal('Focus the textbox')!;
  let calls=0;
  for(const bad of [{role:'button'},{focus:undefined},{label:'Other'},{reachCheck:false},{nativeInput:true},
    {text:parseBrowserGoal(goal)!.text},{expectedStatus:'Done'},{route:{kind:'tabs'}},{sequence:[]}]){
    await assert.rejects(prepareBrowserClick({...q,reachCheck:true,...bad} as typeof q,'https://example.invalid/',async()=>{calls++;return {};},3000,()=>false));
  }
  assert.equal(calls,0);
});

test('focus cannot be authorized as a click, replayed, or proven by a stale event or transient blur',async()=>{
  for(const [goal,result,success] of [
    ['Focus the textbox','released',false],['Focus into the textbox','released',true],
    ['Focus the textbox','held',true],['Focus into the textbox',undefined,false],
  ] as const){
    let count=0;
    const prepared: PreparedBrowserClick={
      proof:{kind:'textbox',x:0.1,y:0.1,w:0.2,h:0.1,point:{x:100,y:60,width:500,height:400}},
      inputMode:'dom',focusResult:result,
      async capture(){return Buffer.alloc(0);},async release(){},
      async activate(before){before();count++;return 'observed';},
      async followUp(){return {confirmed:true};},
    };
    const session=createBrowserGoal(goal,parseBrowserGoal(goal)!,prepared,performance.now()+5000);
    const ctx={spec:{goal,successCriteria:[session.criterion]},snapshot:{width:500,height:400,popups:[]},
      history:[]} as unknown as PolicyContext;
    const exec=createExecute({browserGoal:session,spec:ctx.spec});
    assert.equal(session.proves(session.criterion),false);
    const {action}=await session.decide(ctx);
    assert.equal(action.kind,'focus');
    assert.equal(action.riskTier,'sensitive');
    for(const x of [{...action,kind:'click' as const},{...action,kind:'type' as const},
      {...action,payload:{...action.payload,text:'x'}},{...action,payload:{...action.payload,evidence:'date'}}]){
      assert.notEqual((await exec(x)).outcome,'progress');
    }
    assert.equal(count,0);
    assert.equal((await exec(action)).outcome==='progress',success);
    assert.equal(session.proves(session.criterion),success);
    assert.notEqual((await exec(action)).outcome,'progress');
    assert.equal(count,1);
  }
});
