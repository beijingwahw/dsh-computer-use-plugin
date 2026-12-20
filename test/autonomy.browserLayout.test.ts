import test from 'node:test';
import { createExecute } from '../src/autonomy/runtime.ts';
import assert from 'node:assert/strict';
import { Script } from 'node:vm';
import { createBrowserGoal, parseBrowserGoal } from '../src/autonomy/browserGoal.ts';
import { prepareBrowserClick } from '../src/autonomy/browserTarget.ts';
import { rowBinding } from '../src/autonomy/browserLayout.ts';
import { layoutSource } from '../src/autonomy/browserLayoutWorld.ts';
import { validForm } from '../src/autonomy/browserForm.ts';
import { browserTextMarker } from '../src/autonomy/browserText.ts';
import type { PolicyContext } from '../src/autonomy/policyEngine.ts';

const page='http://localhost/archives';
const base={title:'Library',pattern:'Find {Topic} by {Writer}.',button:'Find'};
const rows={aliases:{Topic:['Field'],Writer:['Author']},buttons:['Search','Go!'],untitled:true};
const template=JSON.stringify({...base,rows});
const goal='Find CoralReef by LakeTown.';
const query=parseBrowserGoal(goal,undefined,template)!;
const plan=query.formPlan!;
const witness={side:2,slots:[[1,':',true],[1,'',false]],button:1,titled:false};
const deadline=()=>performance.now()+5000;

test('a row request binds exact fields with no inferred alias or click',()=>{
  new Script(layoutSource);
  const direct='By row, fill "City" with "Spring" and fill "Team" with "Blue"';
  const draft=parseBrowserGoal(direct)!;
  assert.equal(draft.formPlan?.finish,'review');
  assert.deepEqual(draft.formPlan?.rows,{aliases:[[],[]],buttons:[],untitled:true});
  assert.deepEqual(parseBrowserGoal('按行填写，在「City」中输入「Spring」，在「Team」中输入「Blue」，然后核对'),draft);
  assert.equal(parseBrowserGoal(direct+' and press "Save"')?.formPlan?.finish,'button');
  assert.equal(parseBrowserGoal(direct.slice(8)+' and press "Save"')?.formPlan,undefined);
  for(const s of [direct+' and press "Delete"',direct+' and press "Save" again',direct+' then verify status "OK"',
    direct.replace('Team','city'),direct.replace('Team','Password'),direct+' and check "Digest"',
    'By row, fill "City" with "Spring"','By row, enter "One" into the 1st textbox and fill "City" with "Spring"']){
    assert.equal(parseBrowserGoal(s),null,s);
  }
  assert.equal(validForm({...draft.formPlan!,rows:plan.rows},draft.label),false);
});

test('row vocabulary is opt-in, bounded, injective and isolated from the sentence values',()=>{
  assert.equal(parseBrowserGoal(goal),null);
  assert.equal(parseBrowserGoal(goal,undefined,JSON.stringify(base))?.formPlan?.rows,undefined);
  assert.deepEqual(plan.rows,{aliases:[['Field'],['Author']],buttons:['Search','Go!'],untitled:true});
  for(const bad of [null,[],{}, {...rows,selector:'#submit'}, {...rows,untitled:'true'},
    {...rows,aliases:{Other:['Name']}},{...rows,aliases:{Topic:'Title'}},
    ...[['Writer'],['writer'],['ＷＲＩＴＥＲ'],['Author','Author'],['A','B','C','D'],['Password'],
        ['付款'],['Submit','Find'],['Search'],['Field:'],['x'.repeat(20)]].map(group=>({...rows,aliases:{Topic:group}})),
    ...[['Delete'],['Save'],['Search','search'],['find'],['Go!!'],['Go!','Go','Search','Submit']].map(buttons=>({...rows,buttons}))]){
    assert.equal(parseBrowserGoal(goal,undefined,JSON.stringify({...base,rows:bad})),null,JSON.stringify(bad));
  }
  assert.equal(parseBrowserGoal('Find CoralReef by LakeTown then click Submit.',undefined,template),null);
  assert.equal(parseBrowserGoal(goal,undefined,template.replace('"buttons":','"buttons":[],"buttons":')),null);
});

test('rebuild only authorized captions, buttons and suffixes from an immutable witness',()=>{
  const bind=(value:unknown,allow=true)=>rowBinding({...plan.rows!,untitled:allow},['Topic','Writer'],'Find',value);
  const result=bind(witness)!;
  assert.deepEqual(result,{labels:['Field:','Author'],button:'Search',side:'above',associated:[true,false],titled:false,aliasCount:2});
  assert.throws(()=>{(result.labels as string[])[0]='Other';});
  assert.throws(()=>bind(witness,false));
  assert.equal(bind(null),undefined);
  for(const change of [{extra:true},{side:-1},{side:'left'},{side:4},{button:-1},{button:1.5},{button:3},
    {titled:1},{slots:[[0,'',true]]},{slots:[[0,'',true],[0,'x',false]]},{slots:[[0,'',true],[2,'',false]]},
    {slots:[[0,'',true],[0,'','false']]},{slots:[[0,'',true],[0,'',false,0]]}]){
    assert.throws(()=>bind({...witness,...change}));
  }
});

async function simulate(fault='') {
  const proof=(at:number)=>({kind:at===2?'button':'textbox',x:.125+at*.25,y:.1,w:.15,h:.1,
    point:{x:100+125*at,y:60,width:500,height:400},form:{initial:[false,false],domains:['textbox','textbox'],at}});
  const send=async(m:string,p:any={})=>{
    if(m==='Page.getFrameTree')return {frameTree:{frame:{url:page,id:'frame',loaderId:'loader'}}};
    if(m==='Page.createIsolatedWorld')return {executionContextId:42};
    if(m==='Runtime.evaluate')return {result:{objectId:'binding'}};
    if(m==='Runtime.callFunctionOn'){
      const fn=p.functionDeclaration, i=p.arguments?.[0]?.value;
      if(fn.includes('this.layout()'))return {result:{value:fault==='index'?{...witness,button:7}:witness}};
      if(fn.includes('this.headers()'))return {result:{value:fault==='count'?[]:[[10,20],[25,20]]}};
      if(fn.includes('this.header('))return {result:{objectId:String(1+i)}};
      if(fn.includes('this.headerText('))return {result:{objectId:String(6+(fault==='same'?0:i))}};
      if(fn.includes('this.proof'))return {result:{value:proof(0)}};
      if(fn.includes('this.plannedNode('))return {result:{objectId:String(3+i)}};
      if(fn.includes('this.plannedProof('))return {result:{value:proof(i)}};
      if(fn.includes('this.node'))return {result:{objectId:'3'}};
      if(fn.includes('this.current()')||fn.includes('this.close()'))return {result:{value:true}};
    }
    if(m==='DOM.describeNode')return {node:{backendNodeId:Number(p.objectId)}};
    if(m==='DOM.resolveNode')return {object:{objectId:'main'}};
    if(m==='DOMDebugger.getEventListeners')return {listeners:[]};
    if(m==='DOM.getNodeForLocation')return {frameId:'frame',backendNodeId:p.x===10?1:p.x===25?fault==='cover'?42:2:p.x<160?3:p.x<300?4:5};
    if(m==='Accessibility.getPartialAXTree'){
      assert.equal(p.fetchRelatives,false);
      const id=p.backendNodeId;
      const label=id===6 && fault==='caption'?'Topic':id===5 && fault==='verb'?'Find':
        id===3 && fault==='field'?'Topic':id===3 || id===6?'Field:':id===7?'Author':id===5?'Search':'';
      return {nodes:[{backendDOMNodeId:id,ignored:false,role:{value:id>=6?'StaticText':id===5?'button':'textbox'},
        name:{value:label},properties:[]}]};
    }
    if(m==='Runtime.releaseObjectGroup')return {};
    throw new Error(m+' '+p.functionDeclaration);
  };
  return prepareBrowserClick({...query,reachCheck:true},page,send,3000,()=>false);
}

test('wrong paint, repeated node, wrong AX caption and similar button veto before input',async()=>{
  for(const k of ['count','index','same','cover','caption','field','verb'])await assert.rejects(simulate(k));
});

test('the actual bound verb and real row names reach the host before any dispatch',async()=>{
  const click=await simulate();
  const create=(raw=template)=>createBrowserGoal(goal,query,click,deadline(),undefined,10,raw);
  const session=create();
  assert.equal(session.canOffer(),true);
  assert.equal(session.criterion,'CLICK WEB BUTTON: "Search"');
  assert.equal(create(JSON.stringify(base)).canOffer(),false);
  assert.equal(create(template.replace('Go!','Submit')).canOffer(),false);
  assert.equal(createBrowserGoal(goal,query,{...click},deadline(),undefined,10,template).canOffer(),false);
  const {action}=await session.decide({spec:{goal:browserTextMarker,successCriteria:[session.criterion]},
    history:[],snapshot:{width:500,height:400,popups:[]}} as unknown as PolicyContext);
  const seen:unknown[]=[];
  const rules=session.constitution({check(a,c){
    seen.push([c.goalText,a.kind,a.target?.label,a.payload?.text]);
    return {allowed:a.kind!=='click',requiresApproval:false,riskTier:'sensitive',reason:'LakeTown'};
  }});
  const decision=rules.check(action,{goalText:browserTextMarker,stepsTaken:0,consecutiveNoEffect:0});
  assert.equal(decision.allowed,false);
  assert.deepEqual(seen,[[goal,'type','Field:','CoralReef'],[goal,'type','Author','LakeTown'],[goal,'click','Search',undefined]]);
  assert.doesNotMatch(JSON.stringify([action,session.report(),decision]),/Author|Field:|LakeTown|CoralReef/);
  await click.release();
  assert.equal(session.canOffer(),false);
});

test('one changed frame discards only an unactivated form offer and requires a new policy check',async()=>{
  for(const variant of ['changed','missing','invalid','twice','consumed']){
    const click=await simulate();
    const session=createBrowserGoal(goal,query,click,deadline(),undefined,10,template);
    const ctx={spec:{goal:browserTextMarker,successCriteria:[session.criterion],maxSteps:5,timeBudgetSec:20},
      history:[],snapshot:{width:500,height:400,popups:[],dhash:'0000'}} as unknown as PolicyContext;
    const {action}=await session.decide(ctx);
    const rules=session.constitution({check:()=>({allowed:true,requiresApproval:false,riskTier:'sensitive',reason:'ok'})});
    const check=(a:typeof action)=>rules.check(a,{goalText:browserTextMarker,stepsTaken:0,consecutiveNoEffect:0}).allowed;
    assert.equal(check(action),true);
    const fresh=variant==='missing'?null:variant==='invalid'?'?':'1000';
    const execute=createExecute({browserGoal:session,spec:ctx.spec,lastSnapshotRef:{current:ctx.snapshot},
      preDispatchFrameHash:async()=>fresh});
    if(variant==='consumed'){
      await session.activate(()=>{});
      session.discardUnsentOffer(0);
      assert.equal((await session.decide(ctx)).action.kind,'escalate');
      assert.equal(session.observation,undefined);
    }else{
      const result=await execute(action);
      assert.equal(result.dispatchFreshness,'stale');
      assert.equal(result.outcome,'no_effect');
      assert.deepEqual(session.report().form?.edits,[]);
      const next=(await session.decide(ctx)).action;
      if(variant==='changed'||variant==='twice'){
        assert.equal(next.kind,'type');
        assert.equal(session.report().form?.discarded_offers,1);
        assert.equal(check(action),false);
        assert.equal(check(next),true);
        assert.equal((await execute(action)).dispatchFreshness,undefined);
        if(variant==='twice'){
          assert.equal((await execute(next)).dispatchFreshness,'stale');
          assert.equal((await session.decide(ctx)).action.kind,'escalate');
        }
      }else assert.equal(next.kind,'escalate');
    }
    await click.release();
  }
});
