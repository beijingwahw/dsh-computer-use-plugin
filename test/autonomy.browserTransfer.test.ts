import test from 'node:test';
import assert from 'node:assert/strict';
import { Script } from 'node:vm';
import { parseBrowserGoal, createBrowserGoal } from '../src/autonomy/browserGoal.ts';
import { validTransfer, bindTransfer } from '../src/autonomy/browserTransfer.ts';
import { transferSource } from '../src/autonomy/browserTransferWorld.ts';
import { prepareBrowserClick, boundTransfer } from '../src/autonomy/browserTarget.ts';
import { browserTextMarker } from '../src/autonomy/browserText.ts';
import { projectTransfer } from '../src/autonomy/stateDelta.ts';
import { bindBrowserState } from '../src/autonomy/browserState.ts';
import { createAutonomousRunTool } from '../src/tools/autonomousRun.ts';
import type { PolicyContext } from '../src/autonomy/policyEngine.ts';
import type { Config } from '../src/config.ts';

const goal='Copy table "Town" to "City" and press "Save"';
const page='https://example.invalid/form';
const query=parseBrowserGoal(goal)!;
const request={...query,reachCheck:true};
const deadline=()=>performance.now()+10000;
const row={key:'Town',name:'City',ax:'City',value:'PrivateTown'};

test('only a bounded relation and one explicit terminal control can be compiled',()=>{
  new Script(transferSource);
  assert.deepEqual(query.transfer,{source:'table',pairs:[{key:'Town',target:'City'}]});
  assert.deepEqual(parseBrowserGoal('将表格中「城市」的值填入「目的地」，再将表格中「团队」的值填入「队伍」，然后点击「保存」按钮，然后确认状态「已保存」'),
    {role:'button',label:'保存',expectedStatus:'已保存',transfer:{source:'table',
      pairs:[{key:'城市',target:'目的地'},{key:'团队',target:'队伍'}]}});
  assert.deepEqual(parseBrowserGoal('按标签将表格中的值填入表单，然后点击「保存」按钮')?.transfer,{source:'matching'});
  assert.deepEqual(parseBrowserGoal('将文本区「摘要」的内容填入「备注」，然后点击「保存」按钮')?.transfer,
    {source:'textarea',target:'备注',name:'摘要',ordinal:0});
  assert.deepEqual(parseBrowserGoal('Copy the text from the 11th text area and paste it into the textbox and press Submit.')?.transfer,
    {source:'textarea',name:'',target:'',ordinal:11});
  for(const bad of [goal.replace('Town','Password'),goal.replace('City','密码'),goal.replace('Save','Delete'),
    goal.replace(' and press',' and copy table "Other" to "city" and press'),goal+' and click "Save"',
    goal+' then read more',goal.replace('Town','To\u200bwn'),goal.slice(0,27),
    'Copy the text from the 2th text area and paste it into the textbox and press Submit.',
    'Copy the text from the 17th text area and paste it into the textbox and press Submit.']){
    assert.equal(parseBrowserGoal(bad),null,bad);
  }
  assert.equal(validTransfer({source:'matching',other:1} as any),false);
});

test('isolated-world data cannot redirect a binding, add targets or inject commands',()=>{
  const rows=[{...row}];
  const b=bindTransfer(query.transfer!,rows);
  rows[0].value='Changed';
  assert.equal(b.text.fields[0].expected,row.value);
  assert.throws(()=>{(b.keys as string[]).push('New');});
  assert.throws(()=>{(b.text.fields[0] as any).expected='Changed';});
  for(const bad of [{key:'City'},{name:'Other'},{ax:'Other'},{extra:true},{value:'x\nY'},{value:' x'},
    {value:'X'.repeat(129)},{value:'<b>New</b>'},{value:'x '},{value:''}]){
    assert.throws(()=>bindTransfer(query.transfer!,[{...row,...bad}]));
  }
  for(const raw of [null,[],[row,row],new Array(1)])assert.throws(()=>bindTransfer(query.transfer!,raw));
  assert.throws(()=>bindTransfer({source:'matching'},[row]));
  const area=bindTransfer({source:'textarea',name:'Town',ordinal:0,target:'City'},[{...row,value:'East  '}]);
  assert.equal(area.text.fields[0].expected,'East  ');
});

test('both host flags and a single operation type are required before browser access',async()=>{
  let reads=0;
  for(const op of [query,{...request,text:{}},{...request,choices:{}},{...request,role:'link'},
    {...request,sequence:[]},{...request,route:{}},{...request,focus:{}}]){
    await assert.rejects(prepareBrowserClick(op as typeof request,page,async()=>{reads++;return {};},1000,()=>false));
  }
  assert.equal(reads,0);
  for(const text of [true,false]){
    const tool=createAutonomousRunTool({autonomyEnabled:true,autonomyBrowserText:text,autonomyBrowserTransfer:!text} as Config);
    const msg=await tool.execute({browser_goal:'execute',goal,autonomyBrowserTransfer:true,autonomyBrowserText:true});
    assert.match(msg,text?/transfer disabled/i:/text editing disabled/i);
  }
});

function simulate(opts:{points?:number[][];second?:number;cover?:boolean}={}) {
  const proof=(at:number)=>({kind:at?'button':'textbox',x:at?.5:.1,y:.1,w:.2,h:.1,
    point:{x:at?300:100,y:60,width:500,height:400},form:{initial:[false],domains:['textbox'],at}});
  const send=async(m:string,p:any={})=>{
    if(m==='Page.getFrameTree')return {frameTree:{frame:{url:page,id:'frame',loaderId:'loader'}}};
    if(m==='Page.createIsolatedWorld')return {executionContextId:42};
    if(m==='Runtime.evaluate')return {result:{objectId:'binding'}};
    if(m==='Runtime.callFunctionOn'){
      const fn=p.functionDeclaration, i=p.arguments?.[0]?.value;
      if(fn.includes('this.binding()'))return {result:{value:{values:[row],points:opts.points??[[15,20],[25,20]]}}};
      if(fn.includes('this.source('))return {result:{objectId:String(i?opts.second??2:1)}};
      if(fn.includes('this.proof'))return {result:{value:proof(0)}};
      if(fn.includes('this.plannedNode('))return {result:{objectId:String(3+i)}};
      if(fn.includes('this.plannedProof('))return {result:{value:proof(i)}};
      if(fn.includes('this.node'))return {result:{objectId:'3'}};
      if(fn.includes('this.current()')||fn.includes('this.close()'))return {result:{value:true}};
    }
    if(m==='DOM.describeNode')return {node:{backendNodeId:Number(p.objectId)}};
    if(m==='DOM.resolveNode')return {object:{objectId:'main'}};
    if(m==='DOMDebugger.getEventListeners')return {listeners:[]};
    if(m==='DOM.getNodeForLocation')return {frameId:'frame',backendNodeId:p.x===15?(opts.cover?9:1):
      p.x===25?opts.second??2:p.x<200?3:4};
    if(m==='Accessibility.getPartialAXTree')return {nodes:[{backendDOMNodeId:p.backendNodeId,ignored:false,
      role:{value:p.backendNodeId===3?'textbox':'button'},name:{value:p.backendNodeId===3?'City':'Save'},properties:[]}]};
    if(m==='Runtime.releaseObjectGroup')return {};
    throw new Error(m+' '+p.functionDeclaration);
  };
  return prepareBrowserClick(request,page,send,3000,()=>false);
}

test('source nodes require disjoint identities, paint hits and a fresh dispatch check',async()=>{
  for(const o of [{points:[[15,20]]},{second:1},{second:3},{cover:true}])await assert.rejects(simulate(o));
  const opts={cover:false};
  const click=await simulate(opts);
  opts.cover=true;
  let sent=0;
  assert.equal(await click.activate(()=>{sent++;}),'refused');
  opts.cover=false;
  assert.equal(await click.activate(()=>{sent++;}),'refused');
  assert.equal(sent,0);
  await click.release();
});

test('a prepared transfer is scoped to its instruction and revoked on release',async()=>{
  const click=await simulate();
  const session=createBrowserGoal(goal,query,click,deadline());
  assert.equal(session.canOffer(),true);
  const other={...query,transfer:undefined,text:boundTransfer(click,query)!.text};
  assert.equal(createBrowserGoal(goal,other,click,deadline()).canOffer(),false);
  assert.equal(createBrowserGoal(goal.replace('Town','Other'),query,click,deadline()).canOffer(),false);
  assert.equal(createBrowserGoal(goal,{...query,expectedStatus:'New'},click,deadline()).canOffer(),false);
  assert.equal(createBrowserGoal(goal,query,{...click},deadline()).canOffer(),false);
  const {action}=await session.decide({spec:{goal:browserTextMarker,successCriteria:[session.criterion]},
    history:[],snapshot:{width:500,height:400,popups:[]}} as unknown as PolicyContext);
  const seen:unknown[]=[];
  const rules=session.constitution({check(a,c){
    seen.push([c.goalText,a.target?.label,a.payload?.text]);
    return {allowed:true,requiresApproval:false,riskTier:'sensitive',reason:'PrivateTown'};
  }});
  const decision=rules.check(action,{goalText:browserTextMarker,stepsTaken:0,consecutiveNoEffect:0});
  assert.equal(decision.allowed,true);
  assert.deepEqual(seen,[[goal,'City','PrivateTown'],[goal,'Save',undefined]]);
  assert.doesNotMatch(JSON.stringify([action,session.report(),decision,click]),/Private|Town|City/);
  await click.release();
  assert.equal(boundTransfer(click,query),undefined);
  assert.equal(session.canOffer(),false);
  assert.equal(createBrowserGoal(goal,other,click,deadline()).canOffer(),false);
});

const documentAt=(city='',saved=false)=>JSON.stringify({original:{town:'PrivateTown'},draft:{city},saved,other:1});
const observed=[{key:'Town',field:'City',value:'PrivateTown',write:true}];
const copy={key:'Town',field:'City',from:'/original/town',to:'/draft/city'};
const spec={version:3,pageUrl:page,goal,copies:[copy],timing:'edit',commit:[{pointer:'/saved',before:false,after:true}]};

test('host projection distinguishes autosave from persistence at commit and checks unrelated state',()=>{
  for(const timing of ['edit','submit']){
    const [edit,commit]=projectTransfer(documentAt(),{...spec,timing},observed);
    assert.equal(edit.compare(documentAt()),'baseline');
    assert.equal(edit.compare(documentAt(row.value)),timing==='edit'?'expected':'conflict');
    const final=documentAt(row.value,true);
    assert.equal(commit.compare(final),'expected');
    assert.equal(commit.compare(final.replace('1','2')),'conflict');
    assert.equal(commit.compare(final.replace('PrivateTown','Other')),'conflict');
    assert.equal(commit.compare(documentAt('Other',true)),'conflict');
  }
});

test('a wrong source, occupied destination, aliasing path or changed pairing cannot be projected',()=>{
  for(const invalid of [{copies:[]},{copies:new Array(1)},{commit:[]},{timing:'later'},
    ...[{key:'Other'},{field:'Other'},{from:'/missing'},{to:copy.from},{from:'/original/town~3'},{extra:true}].map(
      change=>({copies:[{...copy,...change}]})),
    ...[copy.from,copy.to,'/original','/draft','/draft/city/sub'].map(pointer=>({commit:[{pointer,after:true}]}))]){
    assert.throws(()=>projectTransfer(documentAt(),{...spec,...invalid},observed));
  }
  assert.throws(()=>projectTransfer(documentAt('Different'),spec,observed));
  assert.throws(()=>projectTransfer(documentAt(),spec,[{...observed[0],value:'Other'}]));
  assert.throws(()=>projectTransfer(documentAt(row.value),spec,observed));
  const many={...spec,copies:[copy,{...copy,field:'Second',to:'/draft/second'}]};
  const doc=documentAt().replace('"city":""','"city":"","second":""');
  assert.equal(projectTransfer(doc,many,[...observed,{...observed[0],field:'Second'}]).length,3);
});

test('host guard fixes the edit mask before replaying a preserved slot',async()=>{
  const src={plan:JSON.stringify(spec),read:async()=>documentAt(row.value)};
  await assert.rejects(bindBrowserState(undefined,src,goal,page,deadline(),undefined,{textFields:1}));
  const state=await bindBrowserState(undefined,src,goal,page,deadline(),undefined,
    {textFields:1,transfer:[{...observed[0],write:false}]});
  assert.ok(state);
  try {
    assert.equal(state.selectTextEdits([0]),false);
    assert.equal(state.selectTextEdits([]),true);
    assert.deepEqual(state.report().step_indices,[1]);
    assert.equal(state.report().source_matched,true);
    assert.doesNotMatch(JSON.stringify(state.report()),/Private|Town|City/);
    assert.equal(await state.preflight(),true);
  } finally {state.close();}
});
