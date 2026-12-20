import test from 'node:test';
import assert from 'node:assert/strict';
import { Script } from 'node:vm';
import { bindRecord, matchRecord, protectedTerm } from '../src/autonomy/browserRecord.ts';
import { recordSource } from '../src/autonomy/browserRecordWorld.ts';
import { createBrowserGoal, parseBrowserGoal } from '../src/autonomy/browserGoal.ts';
import { validForm } from '../src/autonomy/browserForm.ts';
import { browserTextMarker } from '../src/autonomy/browserText.ts';
import { prepareBrowserClick } from '../src/autonomy/browserTarget.ts';
import type { PolicyContext } from '../src/autonomy/policyEngine.ts';

const goal='Draft from {"* Name":"SpringSample","firstName":"NearSample"}';
const query=parseBrowserGoal(goal)!;

test('a record only authorizes a bounded, literal, review-only draft',()=>{
  new Script(recordSource);
  assert.equal(query.formPlan?.finish,'review');
  assert.equal(query.formPlan?.record,true);
  assert.deepEqual(parseBrowserGoal(goal.replace('Draft from ','从记录填写草稿，')),query);
  for(const key of ['收货信息 > 城市','@company_name','Name *','URL','First_Name','* Name','Shipping > @shipping_city']){
    assert.equal(parseBrowserGoal('Draft from '+JSON.stringify({[key]:'杭州'}))?.formPlan?.record,true,key);
  }
  for(const key of ['pin','userPin','paymentCard','银行账号','Secret','Token','SSN','authenticator','Password',
    'Billing > * Card','@password','@name *','@','__proto__','constructor','prototype','x > y > z','1','* Name *','*Name','>',' *','■']){
    assert.equal(parseBrowserGoal('Draft from '+JSON.stringify({[key]:'Test'})),null,key);
  }
  for(const extra of [', then review',', then press "Save"',' Then verify status "Found".','，点击「提交」']){
    assert.equal(parseBrowserGoal(goal+extra),null);
  }
  for(const body of ['{}','[]','{"N":"One","N":"Two"}','{"N":"One","\\u004e":"Two"}',
    '{"N":"One","ｎ":"Two"}','{"N":null}','{"N":0}','{"N":true}','{"N":{}}','{"N":"a\\nb"}',
    '{"N":""}','{"N":" a"}','{"N":"javascript:alert(1)"}','{"N":"https://example.org/?token=1"}',
    JSON.stringify({City:'x'.repeat(129)}),JSON.stringify(Object.fromEntries(Array.from({length:9},(_,i)=>['Key'+i,'A'])))]){
    assert.equal(parseBrowserGoal('Draft from '+body),null,body);
  }
  const p=query.formPlan!;
  for(const change of [{finish:'button' as const},{rows:undefined},{tableTitle:undefined},{fields:[{...p.fields[0],ordinal:1}]},
    {fields:[{...p.fields[0],kind:'checkbox' as const}]},{fields:[{...p.fields[0],selector:'input'}]}]){
    assert.equal(validForm({...p,...change},query.label),false);
  }
});

test('sensitive acronyms respect lexical boundaries in both host and isolated world',()=>{
  const embedded=new Script('('+protectedTerm.toString()+')').runInNewContext() as typeof protectedTerm;
  for(const key of ['SSN','userSSN','userSsn','userSSNNumber','user_ssn','ＳＳＮ','employee.ssn','SSN-last','SSNNumber','userPin','PIN Code','IBAN']){
    assert.ok(protectedTerm(key) && embedded(key),key);
  }
  for(const key of ['businessName','Business Name (if applicable)','business_number','className','shipping']){
    assert.ok(!protectedTerm(key) && !embedded(key),key);
  }
});

test('only globally unique assignments survive, including outside alternatives and permutation cycles',()=>{
  assert.deepEqual(matchRecord(['* Name','firstName'],['First Name','Last Name:']),[1,0]);
  assert.deepEqual(matchRecord(['Home > City','Office > City'],['City','City'],['Office','Home']),[1,0]);
  assert.deepEqual(matchRecord(['XMLParser','e_mail','城市'],['城市：','XML Parser *','E-Mail']),[1,2,0]);
  assert.deepEqual(matchRecord(['@company_name'],['Full Company Name'],[],['company_name']),[0]);
  assert.equal(matchRecord(['@company_name'],['Person Name'],[],['company_name']),null);
  assert.equal(matchRecord(['@company_name'],['Full Company Name'],[],['Company_name']),null);
  assert.equal(matchRecord(['First'],['First Name']),null);
  assert.equal(matchRecord(['* Name'],['Surname']),null);
  assert.equal(matchRecord(['* Name','First Name'],['First Name','Middle Name','Last Name']),null);
  assert.equal(matchRecord(['First *','* Name'],['First Name','First Other Name']),null);
  assert.equal(matchRecord(['FirstName','first_name'],['First Name','Last Name']),null);
  assert.equal(matchRecord(['City'],['City',...Array(96).fill('Other')]),null);
});

test('compare the solver and the embedded copy with brute-force enumeration on 4096 small graphs',()=>{
  const embedded=new Script('('+matchRecord.toString()+')').runInNewContext() as typeof matchRecord;
  const names=['Sea Star','Sea Bird','Red Star','Blue Bird','Red Bird'];
  const specs=['Sea *','Red *','* Star','* Bird',...names];
  let seed=8241;
  function pick<T>(items:T[]){
    seed=(Math.imul(seed,1664525)+1013904223)>>>0;
    return items[(seed>>>8)%items.length];
  }
  for(let n=0;n<4096;n++){
    const keys=Array.from({length:1+n%4},()=>pick(specs));
    const captions=Array.from({length:1+Math.floor(n/4)%6},()=>pick(names));
    const assignments:number[][]=[];
    function visit(path:number[]){
      if(path.length===keys.length){assignments.push(path);return;}
      const spec=keys[path.length].split(' ');
      captions.forEach((label,i)=>{
        const words=label.split(' ');
        if(!path.includes(i) && spec.every((v,j)=>v==='*' || v===words[j]))visit([...path,i]);
      });
    }
    visit([]);
    const expected=assignments.length===1?assignments[0]:null;
    assert.deepEqual(matchRecord(keys,captions),expected);
    assert.equal(JSON.stringify(embedded(keys,captions)),JSON.stringify(expected));
  }
});

test('host rejects contradictory or unsafe captions and keeps only a frozen binding',()=>{
  const witness=[['Last Name',true,'',''],['First Name',true,'','']];
  const keys=query.formPlan!.fields.map(f=>f.label);
  const b=bindRecord(keys,witness);
  assert.equal(b.wildcards,1);
  assert.equal(b.reformatted,1);
  assert.throws(()=>{(b.labels as string[])[0]='Other';});
  for(const w of [[],[...witness].reverse(),...[['Card Name',true,'',''],['Other Name',1,'',''],
    ['Other Name',true,'','id'],['Other Name',true,'Group',''],['Other Name',true,'','','extra']].map(r=>[r,witness[1]])]){
    assert.throws(()=>bindRecord(keys,w));
  }
  assert.throws(()=>bindRecord(['@client'],[['Client Name',true,'','client_name']]));
  assert.throws(()=>bindRecord(['Home > City'],[['City',true,'Office','']]));
});

async function prepare(fault=''){
  const proof=(i:number)=>({kind:i===2?'review':'textbox',x:i===0 ? .125 : .375,y:.1,w:.15,h:.1,
    point:{x:i===0?100:225,y:60,width:500,height:400},pageOffset:fault==='scroll'?[2,null]:[42,2249],
    form:{initial:[false,false],domains:['textbox','textbox'],at:i}});
  const send=async(method:string,p:any={})=>{
    if(method==='Page.getFrameTree')return {frameTree:{frame:{url:'http://localhost/docs',id:'f',loaderId:'l'}}};
    if(method==='Page.createIsolatedWorld')return {executionContextId:33};
    if(method==='Runtime.evaluate')return {result:{objectId:'binding'}};
    if(method==='Runtime.callFunctionOn'){
      const fn=p.functionDeclaration,i=p.arguments?.[0]?.value;
      if(fn.includes('this.recordLabels()'))return {result:{value:[['Last Name',true,'',''],['First Name',true,'','']]}};
      if(fn.includes('this.headers()'))return {result:{value:[[10,20],[25,20]]}};
      if(fn.includes('this.header('))return {result:{objectId:String(1+i)}};
      if(fn.includes('this.headerText('))return {result:{objectId:String(6+i)}};
      if(fn.includes('this.proof'))return {result:{value:proof(0)}};
      if(fn.includes('this.plannedNode('))return {result:{objectId:String(i===0?3:4)}};
      if(fn.includes('this.plannedProof('))return {result:{value:proof(i)}};
      if(fn.includes('this.node'))return {result:{objectId:'3'}};
      if(fn.includes('this.current()')||fn.includes('this.close()'))return {result:{value:true}};
    }
    if(method==='DOM.describeNode')return {node:{backendNodeId:Number(p.objectId)}};
    if(method==='DOM.resolveNode')return {object:{objectId:'main'}};
    if(method==='DOMDebugger.getEventListeners')return {listeners:[]};
    if(method==='DOM.getNodeForLocation'){
      assert.ok(p.y===2269||Math.abs(p.y-2309)<=3);
      return {frameId:'f',backendNodeId:p.x===52?1:p.x===67?fault==='cover'?42:2:p.x<160?3:4};
    }
    if(method==='Accessibility.getPartialAXTree'){
      const id=p.backendNodeId;
      const label=id===6 && fault==='caption'?'Alias':id===4 && fault==='future'?'Other':
        id===3||id===6?'Last Name':'First Name';
      return {nodes:[{backendDOMNodeId:id,ignored:false,role:{value:id>=6?'StaticText':'textbox'},
        name:{value:label+' '},properties:[]}]};
    }
    if(method==='Runtime.releaseObjectGroup')return {};
    throw new Error(method);
  };
  return prepareBrowserClick({...query,reachCheck:true},'http://localhost/docs',send,3000,()=>false);
}

test('CDP paint uses page coordinates but policy sees unchanged viewport points and actual labels',async()=>{
  for(const k of ['scroll','cover','caption','future'])await assert.rejects(prepare(k));
  const click=await prepare();
  const session=createBrowserGoal(goal,query,click,performance.now()+5000);
  assert.equal(click.proof.point?.y,60);
  assert.equal(createBrowserGoal(goal.replace('Spring','Fall'),query,click,performance.now()+5000).canOffer(),false);
  const {action}=await session.decide({spec:{goal:browserTextMarker,successCriteria:[session.criterion]},
    history:[],snapshot:{width:500,height:400,popups:[]}} as unknown as PolicyContext);
  const seen:unknown[]=[];
  const rules=session.constitution({check(a,c){
    seen.push([c.goalText,a.target?.label,a.payload?.text]);
    return {allowed:a.target?.label!=='First Name',requiresApproval:false,riskTier:'sensitive',reason:'NearSample'};
  }});
  const decision=rules.check(action,{goalText:browserTextMarker,stepsTaken:0,consecutiveNoEffect:0});
  assert.equal(decision.allowed,false);
  assert.deepEqual(seen,[[goal,'Last Name','SpringSample'],[goal,'First Name','NearSample']]);
  assert.doesNotMatch(JSON.stringify([action,session.report(),decision]),/Last Name|First Name|SpringSample|NearSample/);
  await click.release();
  assert.equal(session.canOffer(),false);
});
