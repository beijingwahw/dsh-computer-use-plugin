import test from 'node:test';
import assert from 'node:assert/strict';
import {Script} from 'node:vm';
import {createBrowserGoal,parseBrowserGoal,isBrowserCriterion} from '../src/autonomy/browserGoal.ts';
import {prepareBrowserClick} from '../src/autonomy/browserTarget.ts';
import {prepareHighlight,highlightBinding} from '../src/autonomy/browserHighlightDriver.ts';
import {highlightWorld} from '../src/autonomy/browserHighlightWorld.ts';
import {parseSpanGoal,resolveSpan,validSpan,type TextBlock} from '../src/autonomy/textSpan.ts';
import {opticalSpan} from '../src/autonomy/opticalSpan.ts';
import type {PolicyContext} from '../src/autonomy/policyEngine.ts';

const goal='Highlight "blue".';
const query=parseSpanGoal(goal)!;
const q=query.highlight;
const doc:TextBlock[]=[
  {kind:'title',text:'Ocean'}, {kind:'heading',text:'Waves'},
  {kind:'paragraph',text:'The blue sky. A green fish.'}, {kind:'paragraph',text:'深蓝色的海。'},
];
const parse=(s:string)=>parseSpanGoal(s)!.highlight;
const span=(s:string,blocks=doc)=>resolveSpan(parse(s),blocks);

test('text goal grammar separates terminal permission and structural constraints',async()=>{
  new Script('('+highlightWorld+')');
  assert.ok(isBrowserCriterion('HIGHLIGHT WEB TEXT'));
  assert.deepEqual(parseBrowserGoal(goal),query);
  assert.equal(query.label,'Text selection');
  assert.equal(parseBrowserGoal('Highlight the text in the 3rd paragraph and click submit.')?.label,'Submit');
  assert.equal(parseBrowserGoal('选中第1至第2段，点击「提交」。')?.label,'提交');
  assert.equal(parse('选中第2段中的「蓝色」。').scope,2);
  assert.equal(parse('Highlight the text in the paragraph below.').rule,'unique');
  assert.equal(parse('Highlight the last 2 sentences.').count,2);
  assert.equal(parse('Highlight 2 consecutive sentences beginning with sentence 11 in paragraph 6.').index,11);
  assert.equal(parse('Highlight the 12th sentence.').index,12);
  assert.equal(parse('Highlight the first heading.').index,1);
  assert.equal(parse('Highlight the header "Waves".').kind,'heading');
  for(const bad of ['Select the 3th paragraph.','Highlight paragraphs 9 through 4.',
      'Highlight the text in the 0th paragraph.',goal+'\n',goal+' then delete it','Highlight the first paragraph and click Pay.',
      'Highlight "text" and click Done and click Submit.','Highlight the sentence starting with fish and click Apply.',
      'Highlight "foo" in the 0th paragraph.','选中第2至第1段。','选中「中」，点击「支付」。','Highlight the paragraph from "a" to ".".',
      'Select the 13rd sentence.','Mark the extent of the title.','Highlight the word.','Select an option.']){
    assert.equal(parseSpanGoal(bad),null,bad);
  }
  for(const patch of [{scope:100},{index:2},{count:2},{kind:'script'},{value:''},{value:'\u202e'},{kind:'inside'},
    {extra:true},{anchor:'a'},{count:NaN},{rule:'index'}])assert.equal(validSpan({...q,...patch} as typeof q,query.label),false);
  assert.equal(validSpan(q,'Pay'),false);
  let reads=0;
  for(const request of [query,{...query,label:'Pay',nativeInput:true,reachCheck:true},
      {...query,nativeInput:true,reachCheck:true,sole:true as const}]){
    await assert.rejects(prepareBrowserClick(request,'https://example.test/',async()=>{reads++;return {}},1000,()=>false));
  }
  assert.equal(reads,0);
});

test('half-open offsets preserve exact text, disallow ambiguity and respect paragraph boundaries',()=>{
  const at=(block:number,offset:number)=>({block,offset});
  assert.deepEqual(span(goal),{start:at(2,4),end:at(2,8)});
  assert.deepEqual(span('Highlight the 2nd sentence of paragraph 1.'),{start:at(2,14),end:at(2,27)});
  assert.deepEqual(span('Highlight "ish" within "fish".'),{start:at(2,23),end:at(2,26)});
  assert.deepEqual(span('Highlight the word "sky".'),{start:at(2,9),end:at(2,12)});
  assert.deepEqual(span('选中第1至第2段。'),{start:at(2,0),end:at(3,6)});
  assert.deepEqual(span('选中第2段中的「蓝色」。'),{start:at(3,1),end:at(3,3)});
  assert.deepEqual(span('Highlight the heading containing "ave".'),{start:at(1,0),end:at(1,5)});
  assert.deepEqual(span('Highlight the document title.'),{start:at(0,0),end:at(0,5)});
  for(const g of ['Select the paragraph from "the" to "fish".','Select the paragraph starting with "the blue".',
    'Highlight the paragraph ending in "fish".','Highlight the first paragraph.']){
    assert.deepEqual(span(g),{start:at(2,0),end:at(2,27)});
  }
  assert.equal(span('Highlight the word "ish".'),null);
  assert.equal(span('Highlight "i" within "finish".',[{kind:'paragraph',text:'finish'}]),null);
  assert.equal(span(goal,[...doc,...doc]),null);
  assert.equal(span('Highlight the first sentence in paragraph 4.'),null);
  assert.equal(span('Highlight the paragraph.'),null);
  assert.equal(span('Highlight paragraphs 1 through 2.',[doc[2],doc[1],doc[3]]),null);
  assert.equal(span('Highlight paragraphs 2 through 3.'),null);
  assert.equal(span('Highlight the last 4 sentences.'),null);
  assert.equal(span(goal,[{kind:'paragraph',text:'blue'.repeat(4001)}]),null);
});

test('optical endpoints use measured character edges and never guess missing subword locations',()=>{
  const bbox=(x0:number,x1:number,y0=50)=>({x0,x1,y0,y1:y0+10});
  const word={text:'fish',bbox:bbox(20,60),symbols:[...'fish'].map((text,i)=>({text,bbox:bbox(20+i*10,30+i*10)}))};
  const data=[{paragraphs:[{lines:[{bbox:bbox(20,60),words:[word]}]}]}];
  const inner=parse('Highlight "is" within "fish".');
  const result=opticalSpan(inner,data,100,100);
  assert.deepEqual(result,{start:{x:.3,y:.55},end:{x:.5,y:.55},wordCenters:[{x:.4,y:.55},{x:.4,y:.55}]});
  assert.equal(opticalSpan(inner,data,100000,10000),null);
  assert.equal(opticalSpan(inner,data,30,100),null);
  assert.equal(opticalSpan(inner,[],100,100),null);
  word.symbols=[];
  assert.equal(opticalSpan(inner,data,100,100),null);
  assert.equal(opticalSpan(parse('Highlight "fish".'),data,100,100)?.end.x,.6);
  assert.equal(parseSpanGoal('Mark the extent of the header Biography',true)?.highlight.value,'Biography');
  assert.equal(parseSpanGoal('Mark the organization "UN"',true)?.highlight.value,'UN');
  assert.equal(parseSpanGoal('Trace 2 sentences starting with Le',true)?.highlight.count,2);
  assert.equal(parseSpanGoal('Click and drag to select if in the word "artifact"',true)?.highlight.kind,'inside');
  assert.equal(parseSpanGoal('Find the word "London" and select it',true)?.highlight.kind,'word');
  assert.equal(parseSpanGoal('Swipe across the italic text',true)?.highlight.anchor,'italic');
});

async function fixture(fault=''){
  const sent:string[]=[];
  let live=true;
  const a=await prepareHighlight(q,query.label,{
    live:()=>live,async checkPage(){},async capture(){return Buffer.alloc(0)},async release(){live=false},
    async request(_,p){sent.push(p?.clickCount===0?String(p.type):'unexpectedClickCount');if(fault===p?.type)throw Error();return {}},
    async paint(){return fault!=='overlay'},
    async pin(i){return {id:i+1,events:fault==='handler'?['click']:[],verify:async()=>fault!=='listener'||!sent.length}},
    async ax(id){return [{ignored:false,backendDOMNodeId:id,role:{value:'StaticText'},name:{value:fault==='ax'?'sky':'blue'},properties:[]}]},
    async stage(method){
      if(method==='sample')return {names:['blue'],owners:1,doc:[{kind:'paragraph',text:'blue'}],end:null};
      if(method==='bind')return {width:100,height:100,a:{x:10,y:20,owner:0},b:{x:fault==='bounds'?120:35,y:20,owner:0}};
      return method!==fault;
    }
  });
  return {a,sent};
}

test('selection input is single use with exactly one release attempt on loss or invalidation',async()=>{
  for(const fault of ['overlay','ax','bounds','handler','current'])await assert.rejects(fixture(fault));
  for(const fault of ['start','mousePressed','move','mouseMoved','listener','ready','allow','mouseReleased','finish']){
    const {a,sent}=await fixture(fault);
    assert.equal(await a.activate(()=>{}),fault==='start'?'refused':'uncertain');
    assert.equal(await a.activate(()=>{}),'refused');
    assert.equal(sent.filter(x=>x==='mousePressed').length,Number(fault!=='start'));
    assert.equal(sent.filter(x=>x==='mouseReleased').length,Number(fault!=='start'));
    assert.equal((await a.followUp!()).confirmed,false);
  }
});

test('live range capability cannot be substituted, widened or replayed as evidence',async()=>{
  const {a,sent}=await fixture();
  assert.ok(highlightBinding(a,q,query.label));
  assert.equal(highlightBinding({...a},q,query.label),undefined);
  assert.equal(createBrowserGoal(goal,query,a,Infinity,undefined,0).canOffer(),false);
  assert.equal(createBrowserGoal('Highlight "sky".',query,a,Infinity).canOffer(),false);
  const s=createBrowserGoal(goal,query,a,Infinity);
  assert.ok(!s.sessionGoal.includes('blue'));
  const ctx={spec:{goal:s.sessionGoal,successCriteria:[s.criterion]},snapshot:{width:400,height:250,popups:[]},
    history:[]} as unknown as PolicyContext;
  const {action}=await s.decide(ctx);
  const gate=s.constitution({check(a){return {allowed:a.target!.label==='Select text',requiresApproval:false,reason:'',riskTier:'sensitive'}}});
  const context={goalText:s.sessionGoal} as Parameters<typeof gate.check>[1];
  assert.ok(gate.check(action,context).allowed);
  assert.equal(gate.check({...action,payload:{...action.payload,end:{x:0,y:0}}},context).allowed,false);
  assert.equal(await s.activate(()=>{}),'observed');
  assert.ok(s.proves(s.criterion));
  assert.equal(s.report().highlight?.verified,true);
  assert.equal(JSON.stringify(s.report()).includes('blue'),false);
  assert.deepEqual(sent,['mousePressed','mouseMoved','mouseReleased']);
  await a.release();
  assert.equal(s.canOffer(),false);
});
