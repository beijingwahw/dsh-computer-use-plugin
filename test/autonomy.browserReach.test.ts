import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Script } from 'node:vm';
import { buttonPoint, buttonPointSource, matchesAccessibleButton } from '../src/autonomy/browserReach.ts';
import { sequenceDependencies, sequenceSource } from '../src/autonomy/browserSequence.ts';
import { prepareBrowserClick } from '../src/autonomy/browserTarget.ts';
import { createBrowserGoal } from '../src/autonomy/browserGoal.ts';
import type { PolicyContext } from '../src/autonomy/policyEngine.ts';
import type { WebBrowserTransport } from '../src/autonomy/webBrowser.ts';

const page = 'https://example.invalid/workspace';
const request = {role:'button',label:'Inspect',reachCheck:true} as const;
const bounds = {x:.1,y:.2,w:.2,h:.4};
const point = {x:100,y:80,width:500,height:200};
const ax = {backendDOMNodeId:7,ignored:false,name:{value:'Inspect'},role:{value:'button'},properties:[]};

test('require an integer CSS point with 3px of support and explicit peer evidence for an off-center hit',()=>{
  assert.deepEqual(buttonPoint(point,bounds),point);
  const edge={...point,x:53,peer:1};
  assert.ok(Object.isFrozen(buttonPoint(edge,bounds,0,2)));
  for (const change of [{x:51},{y:117},{x:60,peer:undefined},{x:53.25},{peer:0},{peer:2},{peer:null},
    {peer:'1'},{x:Infinity},{width:0},{height:NaN},{height:101000}]) {
    assert.throws(()=>buttonPoint({...edge,...change},bounds,0,2));
  }
  assert.throws(()=>buttonPoint(edge,bounds));
});

test('co-bound indices are gated, sorted, bounded, copied and frozen',()=>{
  const p = {...point,x:53,peers:[1,2]};
  const read = (value:unknown) => buttonPoint(value,bounds,0,3,true);
  assert.throws(()=>buttonPoint(p,bounds,0,3));
  assert.throws(()=>buttonPoint(p,bounds,0,9,true));
  assert.throws(()=>buttonPoint(p,bounds,3,3,true));
  assert.throws(()=>read({...p,peer:1}));
  for(const peers of [[],[1],[1,1],[2,1],[0,2],[1,3],[1,1.5],[1,'2'],Array(2),null,{}]){
    assert.throws(()=>read({...p,peers}));
  }
  const proof=read(p);
  p.peers.reverse();
  assert.deepEqual(proof.peers,[1,2]);
  assert.ok(Object.isFrozen(proof.peers));
});

test('the isolated world keeps a full 7x7 patch and discovers a second sibling outside the center',()=>{
  const parent={};
  const make=(name:string,x:number,width:number)=>({
    innerText:name,parentElement:parent,contains(n:unknown){return n===this;},closest(){return this;},
    getBoundingClientRect(){return {x,y:10,width,height:60,left:x,top:10,right:x+width,bottom:70};}
  });
  const a=make('a',120,160), b=make('b',185,100);
  const solve=(cover:ReturnType<typeof make>,layered=true)=>{
    const stack=(x:number)=>[cover,b,a].filter(el=>{
      const box=el.getBoundingClientRect();
      return box.left<=x && x<box.right;
    });
    const choose=new Script(buttonPointSource).runInNewContext({
      innerWidth:400,innerHeight:240,document:{elementFromPoint:(x:number)=>stack(x)[0],elementsFromPoint:stack}
    });
    return choose(a,a.getBoundingClientRect(),['a','b','c'].map(label=>({label})),(s:string)=>s,layered);
  };
  const c=make('c',85,93);
  const chosen=solve(c);
  assert.equal(chosen.point.x,181);
  assert.equal(chosen.point.y,40);
  assert.deepEqual([...chosen.point.peers],[1,2]);
  assert.equal(chosen.covers[1],c);
  assert.equal(solve(c,false),null);
  assert.equal(solve(make('c',85,94)),null);
  assert.equal(solve(make('foreign',85,93)),null);
  assert.equal(solve({...c,parentElement:{}}),null);
});

test('occlusion graph rejects cycles, missing bindings, replacement nodes and stale transitive peers',()=>{
  const create=new Script(sequenceSource).runInNewContext({document:{body:{}},performance:{now:()=>1}});
  const steps=[0,1,2].map(i=>({label:String(i),reveal:false,delay:0}));
  const build=(edges:number[][],mismatch=false)=>{
    const nodes=steps.map(()=>({hasAttribute:()=>false}));
    const records=edges.map((ids,i)=>({
      kind:'button',el:nodes[i],covers:ids.length?ids.map(j=>nodes[j]):undefined,
      proof:{point:ids.length===1?{peer:ids[0]}:{peers:ids}}
    }));
    if(mismatch)records[2].covers![0]={...nodes[1]};
    const program=create(steps,
      (_:unknown,label:string)=>records[Number(label)],(a:unknown,b:unknown)=>a===b,true);
    return {program,records};
  };
  const path=[[],[0],[1]];
  assert.equal(build([[2],[0],[1]]).program.scan(),null);
  assert.equal(build([[],[],[3]]).program.scan(),null);
  assert.equal(build(path,true).program.scan(),null);
  const {program,records}=build(path);
  for(let i=0;i<2;i++){
    assert.equal(program.scan(),records[i]);
    program.record(i);
    assert.ok(program.advance(i));
  }
  assert.equal(program.scan(),records[2]);
  records[0]={...records[0]};
  assert.equal(program.scan(),null);
});

test('host checks only remaining steps and their transitive blockers in one viewport',()=>{
  const steps=['A','B','C','D'].map(label=>({label,delay:0,reveal:false}));
  const chain=[{point},{point:{...point,peer:0}},{point:{...point,peers:[0,1]}},{point}];
  assert.deepEqual(sequenceDependencies(steps,2,chain,true),[0,1,3]);
  assert.deepEqual(sequenceDependencies(steps,3,chain,true),[]);
  assert.throws(()=>sequenceDependencies(steps,2,chain,false));
  assert.throws(()=>sequenceDependencies(steps,2,[{point:{...point,peer:2}},...chain.slice(1)],true));
  assert.throws(()=>sequenceDependencies(steps,2,[{point:{...point,width:600}},...chain.slice(1)],true));
  assert.throws(()=>sequenceDependencies(steps,2,chain.slice(0,-1),true));
  steps[3].reveal=true;
  assert.deepEqual(sequenceDependencies(steps,2,chain.slice(0,-1),true),[0,1]);
  assert.throws(()=>sequenceDependencies(steps,2,chain,true));
  assert.throws(()=>sequenceDependencies(steps,2,[...chain.slice(0,2),{point:{...point,peer:3}}],true));
});

test('layered search requires both a sequence and native dispatch before browser access',async()=>{
  const {s,open}=fixture();
  const sequence=['First','Inspect'].map(label=>({label,delay:0,reveal:false}));
  for(const bad of [{...request,layered:true,nativeInput:true},{...request,layered:true,sequence},
    {...request,layered:true,sequence,nativeInput:true,reachCheck:false},
    {...request,reflow:true,nativeInput:true},{...request,reflow:true,sequence},
    {...request,reflow:true,sequence,nativeInput:true,reachCheck:false}] as const){
    await assert.rejects(open(bad),/Invalid browser target request/);
  }
  assert.deepEqual(s.calls,[]);
});

test('accessibility evidence must identify the same unique enabled named button',()=>{
  assert.equal(matchesAccessibleButton([ax],7,'Inspect'),true);
  for (const invalid of [[],[ax,ax],undefined,[null],[{...ax,ignored:true}],[{...ax,role:{value:'link'}}],
    [{...ax,backendDOMNodeId:8}],[{...ax,name:{value:'inspect'}}],[{...ax,properties:null}],
    ...['disabled','busy','hidden'].map(name=>[{...ax,properties:[{name,value:{value:true}}]}])]) {
    assert.equal(matchesAccessibleButton(invalid,7,'Inspect'),false);
  }
});

function fixture() {
  const s={calls:[] as string[], hits:[] as unknown[], writes:0, releases:0, fault:'', raw:'', bound:true};
  const transport:WebBrowserTransport={
    async request(method,p={}) {
      s.calls.push(method);
      if (method==='Page.getFrameTree') return {frameTree:{frame:{id:'root',loaderId:'doc',url:page}}};
      if (method==='Page.createIsolatedWorld') return {executionContextId:2};
      if (method==='Runtime.evaluate') {
        s.raw=String(p.expression);
        // Compile exactly what would be sent, without running page code.
        new Script(s.raw);
        return {result:{objectId:'binding'}};
      }
      if (method==='Runtime.releaseObjectGroup') {s.releases++;return {};}
      if (method==='Runtime.callFunctionOn') {
        const body=String(p.functionDeclaration);
        if (body.includes('this.proof')) return {result:{value:{
          kind:'button',...bounds,...(s.fault==='missing-point'?{}:{point}),
        }}};
        if (body.includes('contains(')) return {result:{value:s.fault==='child'}};
        if (body.includes('this.node')) return {result:{objectId:'element'}};
        if (body.includes('this.current')) return {result:{value:s.bound}};
        if (body.includes('this.commit')) {s.writes++;return {result:{value:'observed'}};}
      }
      if (method==='DOM.describeNode') return {node:{backendNodeId:7}};
      if (method==='DOM.resolveNode') return {object:{objectId:'main'}};
      if (method==='DOMDebugger.getEventListeners') return {listeners:[]};
      if (method==='Accessibility.getPartialAXTree') {
        assert.equal(p.backendNodeId,7);
        assert.equal(p.fetchRelatives,false);
        return {nodes:s.fault==='name'?[]:[ax]};
      }
      if (method==='DOM.getNodeForLocation') {
        s.hits.push([p.x,p.y,p.ignorePointerEventsNone]);
        if (s.fault==='transport') throw Error('unavailable');
        const wrong = s.fault==='child' || s.fault==='paint' && p.ignorePointerEventsNone ||
          s.fault==='corner' && p.x===103 && p.y===83;
        return {backendNodeId:wrong?9:7,frameId:s.fault==='frame'?'other':'root'};
      }
      throw Error('unexpected request');
    }, async close(){},
  };
  return {s,open:(query:Parameters<typeof prepareBrowserClick>[0]=request)=>
    prepareBrowserClick(query,page,transport.request,2000,()=>false)};
}

test('check exact browser program, AX name, document and five paint samples at offer and dispatch',async()=>{
  for (const fault of ['','child']) {
    const {s,open}=fixture();
    s.fault=fault;
    const item=await open();
    assert.deepEqual(item.proof.point,point);
    const samples=[[100,80,false],[100,80,true],[97,77,true],[103,77,true],[97,83,true],[103,83,true]];
    assert.deepEqual(s.hits,samples);
    let boundary=0;
    assert.equal(await item.activate(()=>{boundary++;}),'observed');
    assert.equal(await item.activate(()=>{boundary++;}),'refused');
    assert.deepEqual(s.hits,[...samples,...samples]);
    assert.equal(boundary,1);
    assert.equal(s.writes,1);
    assert.equal(s.calls.filter(m=>m==='Accessibility.getPartialAXTree').length,2);
    await item.release();
    assert.equal(s.releases,1);
  }
});

test('fail closed before approval on missing point, unknown overlay, changed page or unsolicited evidence',async()=>{
  for (const mode of ['name','missing-point','paint','corner','transport','frame','current','unexpected']) {
    const {s,open}=fixture();
    s.fault=mode;
    s.bound=mode!=='current';
    await assert.rejects(open(mode==='unexpected'?{...request,reachCheck:false}:request));
    assert.equal(s.writes,0);
    assert.equal(s.releases,1);
  }
  const {s,open}=fixture();
  await assert.rejects(open({...request,role:'link'}));
  await assert.rejects(open({...request,route:{kind:'tabs'}}));
  assert.equal(s.calls.length,0);
});

test('native verification drains every independent hit probe before acting, even after a failed read',async()=>{
  for (const mode of ['paint','corner','frame','transport','name']) {
    const {s,open}=fixture();
    const item=await open({...request,nativeInput:true});
    const outcome=await item.activate(()=>{throw Error('unexpected dispatch');},async()=>{s.fault=mode;return true;});
    assert.equal(outcome,'refused');
    assert.equal(s.hits.length,12);
    assert.ok(!s.calls.includes('Input.dispatchMouseEvent'));
    await item.release();
  }
});

test('a post-preflight overlay, inaccessible button or hit test failure cannot cross the dispatch boundary',async()=>{
  for (const mode of ['paint','corner','frame','transport','name']) {
    const {s,open}=fixture();
    const item=await open();
    const outcome=await item.activate(()=>{throw Error('unexpected dispatch');},async()=>{s.fault=mode;return true;});
    assert.equal(outcome,'refused');
    assert.equal(s.writes,0);
    await item.release();
  }
});

test('the policy and receipts keep the measured point when screenshot and CSS dimensions differ',async()=>{
  const goal='Click button Inspect, then click button Review';
  const exposure={...point,x:60,peer:1};
  const session=createBrowserGoal(goal,{...request,label:'Review',sequence:[
    {label:'Inspect',delay:0,reveal:false},{label:'Review',delay:0,reveal:false},
  ]},{proof:{...bounds,kind:'button',point:exposure,sequenceIndex:0},async capture(){return Buffer.alloc(0);},
    async activate(){return 'refused';},async release(){}},Infinity);
  const {action}=await session.decide({snapshot:{width:1000,height:400,popups:[]},history:[],
    spec:{goal,successCriteria:[session.criterion]}} as unknown as PolicyContext);
  assert.deepEqual(action.target?.center,{x:120,y:160});
  assert.equal(await session.activate(()=>{}),'refused');
  assert.deepEqual(session.report().sequence?.entries[0].point,exposure);
  assert.equal(session.report().sequence?.observed,0);
});
