import test from 'node:test';
import assert from 'node:assert/strict';
import { Script } from 'node:vm';
import { parseBrowserGoal, createBrowserGoal, isBrowserCriterion } from '../src/autonomy/browserGoal.ts';
import { validForm, formProgress, parseForm } from '../src/autonomy/browserForm.ts';
import { formSource } from '../src/autonomy/browserFormWorld.ts';
import { prepareBrowserClick } from '../src/autonomy/browserTarget.ts';
import { browserTextMarker } from '../src/autonomy/browserText.ts';
import { projectSteps } from '../src/autonomy/stateDelta.ts';
import { bindBrowserState } from '../src/autonomy/browserState.ts';
import { createAutonomousRunTool } from '../src/tools/autonomousRun.ts';
import type { PolicyContext } from '../src/autonomy/policyEngine.ts';
import type { Config } from '../src/config.ts';

const page='http://localhost/preferences';
const deadline=()=>performance.now()+8000;
const goal='Check "Digest" and fill "City" with "LakeTown"';
const query=parseBrowserGoal(goal)!;
const plan=query.formPlan!;
const request={...query,reachCheck:true};
const spec={title:'Library',button:'Find',pattern:'Find {Subject} books by {Author} from {Year}.'};
const lookup='Find geology books by Anne Smith from 2007.';

test('review and submit are distinct operations even for identical edits',()=>{
  new Script(formSource);
  assert.deepEqual(plan,{finish:'review',fields:[
    {kind:'checkbox',label:'Digest',expected:'on'},{kind:'textbox',label:'City',expected:'LakeTown'}]});
  assert.deepEqual(parseBrowserGoal('勾选「Digest」，在「City」中输入「LakeTown」，然后核对'),query);
  const save=parseBrowserGoal(goal+' and press "Save", then verify status "Saved".');
  assert.deepEqual(save,{...query,formPlan:{...plan,finish:'button'},label:'Save',expectedStatus:'Saved'});
  assert.equal(parseBrowserGoal('Fill "City" with "Oak and Hill", then review.')?.formPlan?.finish,'review');
  assert.equal(parseBrowserGoal('Fill "City" with "Oak" and press "Save"')?.text?.fields.length,1);
  assert.equal(isBrowserCriterion('REVIEW WEB FORM'),true);
  for(const s of [goal+' then verify status "Saved"',goal+' and submit',goal+' and press "Delete"',
    goal+' and press "Save" twice',goal+' and check "DIGEST"',goal+' then review and click "Go"',
    goal.replace('City','Password'),goal.replace('City','City\u200b'),goal+' and review then submit',
    goal.replace('LakeTown',''),goal.replace('LakeTown','x'.repeat(129)), 'Fill "City" with "Oak"']){
    assert.equal(parseBrowserGoal(s),null,s);
  }
  assert.equal(validForm({...plan,finish:'button'},'Delete'),false);
  assert.equal(validForm({...plan,fields:[...plan.fields,{...plan.fields[0],label:'Ｄｉｇｅｓｔ'}]},query.label),false);
});

test('ordinal requests require a valid position, compatible verb and typed literal',()=>{
  const sample='Check the 3rd radio button and enter the number "18" into the 2nd textbox.';
  const fields=[{kind:'radio',ordinal:3,label:'',expected:'on'},{kind:'textbox',ordinal:2,label:'',expected:'18'}];
  assert.deepEqual(parseBrowserGoal(sample)?.formPlan,{fields,finish:'review'});
  assert.deepEqual(parseBrowserGoal('选择第3个单选项，在第2个文本框中输入「18」，然后点击「提交」按钮')?.formPlan,
    {fields,finish:'button'});
  for(const s of [sample.replace('3rd','3th'),sample.replace('2nd','17th'),sample.replace('18','abc'),
    sample.replace('Check','Uncheck'),sample.replace('3rd','0th'),'选择第3个复选框，在第2个文本框中输入「18」']){
    assert.equal(parseForm(s),null,s);
  }
});

test('only a trusted literal template may authorize the table search',()=>{
  const compiled=parseForm(lookup,JSON.stringify(spec));
  assert.deepEqual(compiled?.formPlan.fields.map(f=>[f.label,f.expected]),[
    ['Subject','geology'],['Author','Anne Smith'],['Year','2007']]);
  assert.equal(compiled?.label,'Find');
  assert.equal(parseBrowserGoal(lookup),null);
  for (const bad of [{button:'Save'},{title:'Delete'},{other:true},{pattern:'Find {A}{B}.'},
      {pattern:'Find {A} books by {a} from {Year}.'},{pattern:'Find {Password} books by {B} from {C}.'}]){
    assert.equal(parseForm(lookup,JSON.stringify({...spec,...bad})),null);
  }
  for (const s of ['2007 and click Save','2007 do not submit','2007，别提交','2007\n','2007 then stop',
      '2007 ｄｏ ｎｏｔ submit','2007 without saving','2007 from 1999','2007}']){
    assert.equal(parseBrowserGoal(lookup.replace('2007',s),undefined,JSON.stringify(spec)),null,s);
  }
  assert.equal(parseForm(lookup,JSON.stringify(spec).replace('{','{"title":"Library",')),null);
});

test('prefix reconstruction rejects forged skips, domain swaps, jumps and terminal substitution',()=>{
  const raw={at:0,domains:['checkbox','textbox'],initial:[true,false]};
  const first=formProgress(plan,raw,'textbox');
  assert.deepEqual(first.writes,[1]);
  assert.throws(()=>{(first.writes as number[]).push(0);});
  assert.throws(()=>formProgress(plan,raw,'review'));
  assert.throws(()=>formProgress(plan,{...raw,initial:[false,'false']},'checkbox'));
  const last={...raw,at:1};
  assert.equal(formProgress(plan,last,'review',first).at,1);
  assert.throws(()=>formProgress(plan,last,'button',first));
  for(const bad of [{initial:[false,true]},{domains:['radio','textbox']},{at:0},{at:2}]){
    assert.throws(()=>formProgress(plan,{...last,...bad},'review',first));
  }
});

test('request parameters cannot opt into browser input or re-purpose a review',async()=>{
  let reads=0;
  for(const op of [query,{...request,text:{}},{...request,choices:{}},{...request,role:'link'},
    {...request,sequence:[]},{...request,route:{}},{...request,focus:{}},{...request,nativeInput:true},
    {...request,expectedStatus:'Saved'},{...request,transfer:{}}]){
    await assert.rejects(prepareBrowserClick(op as typeof request,page,async()=>{reads++;return {};},1000,()=>false));
  }
  assert.equal(reads,0);
  const flags={autonomyBrowserText:true,autonomyBrowserChoices:true,autonomyBrowserForms:true};
  for(const [flag,why] of Object.entries({autonomyBrowserText:/text editing disabled/i,
    autonomyBrowserChoices:/choices disabled/i,autonomyBrowserForms:/forms disabled/i})){
    const tool=createAutonomousRunTool({autonomyEnabled:true,...flags,[flag]:false} as Config);
    assert.match(await tool.execute({browser_goal:'execute',goal,...flags}),why);
  }
});

async function simulate() {
  const kinds=['checkbox','textbox','review'];
  const proof=(at:number)=>({kind:kinds[at],x:at?.5:.1,y:.1,w:.2,h:.1,
    point:{x:at?300:100,y:60,width:500,height:400},form:{initial:[false,false],domains:kinds.slice(0,2),at}});
  const send=async(m:string,p:any={})=>{
    if(m==='Page.getFrameTree')return {frameTree:{frame:{url:page,id:'frame',loaderId:'loader'}}};
    if(m==='Page.createIsolatedWorld')return {executionContextId:42};
    if(m==='Runtime.evaluate')return {result:{objectId:'binding'}};
    if(m==='Runtime.callFunctionOn'){
      const fn=p.functionDeclaration, i=p.arguments?.[0]?.value;
      if(fn.includes('this.headers()'))return {result:{value:[]}};
      if(fn.includes('this.proof'))return {result:{value:proof(0)}};
      if(fn.includes('this.plannedNode('))return {result:{objectId:String(i?4:3)}};
      if(fn.includes('this.plannedProof('))return {result:{value:proof(i)}};
      if(fn.includes('this.node'))return {result:{objectId:'3'}};
      if(fn.includes('this.current()')||fn.includes('this.close()'))return {result:{value:true}};
    }
    if(m==='DOM.describeNode')return {node:{backendNodeId:Number(p.objectId)}};
    if(m==='DOM.resolveNode')return {object:{objectId:'main'}};
    if(m==='DOMDebugger.getEventListeners')return {listeners:[]};
    if(m==='DOM.getNodeForLocation')return {frameId:'frame',backendNodeId:p.x<200?3:4};
    if(m==='Accessibility.getPartialAXTree')return {nodes:[{backendDOMNodeId:p.backendNodeId,ignored:false,
      role:{value:p.backendNodeId===3?'checkbox':'textbox'},name:{value:p.backendNodeId===3?'Digest':'City'},properties:[]}]};
    if(m==='Runtime.releaseObjectGroup')return {};
    throw new Error(m+' '+p.functionDeclaration);
  };
  return prepareBrowserClick(request,page,send,3000,()=>false);
}

test('later text is checked before the first click and kept out of action history',async()=>{
  const click=await simulate();
  const session=createBrowserGoal(goal,query,click,deadline());
  assert.equal(session.canOffer(),true);
  assert.equal(createBrowserGoal(goal,{...query,formPlan:undefined},click,deadline()).canOffer(),false);
  assert.equal(createBrowserGoal(goal.replace('LakeTown','Elsewhere'),query,click,deadline()).canOffer(),false);
  assert.equal(createBrowserGoal(goal,query,{...click},deadline()).canOffer(),false);
  const {action}=await session.decide({spec:{goal:browserTextMarker,successCriteria:[session.criterion]},
    history:[],snapshot:{width:500,height:400,popups:[]}} as unknown as PolicyContext);
  const seen:unknown[]=[];
  const rules=session.constitution({check(a,c){
    seen.push([c.goalText,a.kind,a.target?.label,a.payload?.text]);
    return {allowed:a.kind!=='type',requiresApproval:false,riskTier:'sensitive',reason:'LakeTown'};
  }});
  const decision=rules.check(action,{goalText:browserTextMarker,stepsTaken:0,consecutiveNoEffect:0});
  assert.equal(decision.allowed,false);
  assert.deepEqual(seen,[[goal,'click','Digest',undefined],[goal,'type','City','LakeTown']]);
  assert.doesNotMatch(JSON.stringify([action,session.report(),decision,click]),/Digest|LakeTown|City/);
  await click.release();
  assert.equal(session.canOffer(),false);
});

test('review reserves a strictly read-only final checkpoint and rejects legacy plans',async()=>{
  const before=JSON.stringify({city:'',saved:false});
  const edit=[{pointer:'/city',before:'',after:'LakeTown'}];
  const commit=[{pointer:'/saved',before:false,after:true}];
  const steps=[[],edit,[]];
  const projected=projectSteps(before,steps,3,true,true);
  assert.equal(projected[2].compare(JSON.stringify({city:'LakeTown',saved:false})),'baseline');
  assert.equal(projected[2].compare(JSON.stringify({city:'LakeTown',saved:true})),'conflict');
  assert.throws(()=>projectSteps(before,steps,3,true));
  assert.throws(()=>projectSteps(before,[[],edit,commit],3,true,true));
  const src={plan:JSON.stringify({goal,pageUrl:page,version:2,steps}),read:async()=>before};
  const state=await bindBrowserState(undefined,src,goal,page,deadline(),undefined,{textFields:2,review:true});
  assert.ok(state);
  try {
    assert.equal(state.selectTextEdits([]),false);
    assert.equal(state.selectTextEdits([1]),true);
    assert.deepEqual(state.report().step_indices,[1,2]);
    assert.equal(state.report().read_only_final,true);
  }finally{state.close();}
  src.plan=JSON.stringify({goal,pageUrl:page,version:1,changes:commit});
  for(const review of [true,false]){
    await assert.rejects(bindBrowserState(undefined,src,goal,page,deadline(),undefined,{textFields:2,review}));
  }
});
