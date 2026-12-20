import { test } from 'node:test';
import fs from 'node:fs/promises';
import { mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { dispatchBoundMouse, type MouseReceipt } from '../src/autonomy/browserMouse.ts';
import { bindBrowserState } from '../src/autonomy/browserState.ts';
import { projectSteps } from '../src/autonomy/stateDelta.ts';
import { prepareBrowserClick } from '../src/autonomy/browserTarget.ts';
import { createBrowserGoal } from '../src/autonomy/browserGoal.ts';
import type { PolicyContext } from '../src/autonomy/policyEngine.ts';

const point = {x:57,y:22,width:800,height:400};
const observed = {event:'observed',trusted:true,elapsed:null,x:57,y:22};
function fixture(fault='', ack:unknown=observed) {
  const log: MouseReceipt={press:'not_sent',release:'not_sent',release_acknowledged:false,trusted_click:false,stage:'before_press'};
  const trace:string[]=[];
  const positions:number[][]=[];
  const run=()=>dispatchBoundMouse(point,{
    async request(method, params={}) {
      assert.equal(method,'Input.dispatchMouseEvent');
      assert.equal(params.button,'left');
      assert.equal(params.buttons,params.type==='mousePressed'?1:0);
      trace.push(String(params.type));
      positions.push([Number(params.x),Number(params.y)]);
      if (fault===params.type || fault==='disconnect') throw Error('lost');
      return fault==='error-reply'?{error:'invalid'}:{};
    },
    async stage(phase) {
      trace.push(phase);
      if (fault===phase+'-lost') throw Error('offline');
      if (phase==='cancel' && fault==='recheck') return ack;
      return phase==='finish'?ack:phase!==fault;
    },
    beforeSend(){trace.push('boundary');if(fault==='boundary') throw Error('revoked');},
    fresh(){return fault!=='expired' && (fault!=='expired-down' || !trace.includes('mousePressed'));},
    async recheck(){trace.push('recheck');return fault!=='recheck';},
  },log);
  return {trace,positions,log,run};
}

test('one browser mouse action has one authorization and a fresh release check',async()=>{
  const f=fixture();
  assert.deepEqual(await f.run(),{event:'observed',elapsed:null});
  assert.deepEqual(f.trace,['arm','boundary','mousePressed','pressed','recheck','allow','mouseReleased','finish']);
  assert.deepEqual(f.positions,[[57,22],[57,22]]);
  assert.deepEqual(f.log,{press:'acknowledged',release:'normal',release_acknowledged:true,trusted_click:true,stage:'verified'});
});

test('expired, revoked or unarmed plans never press or release',async()=>{
  for (const mode of ['expired','arm','arm-lost','boundary']) {
    const f=fixture(mode);
    if (mode==='arm-lost'||mode==='boundary') await assert.rejects(f.run());
    else assert.equal(await f.run(),'refused');
    assert.deepEqual(f.positions,[]);
    assert.equal(f.trace.at(-1),'cancel');
    assert.equal(f.log.press,'not_sent');
  }
});

test('a trusted cleanup click is disclosed and never counts as the requested activation',async()=>{
  for (const ack of [{cleanup_click:true},{cleanup_click:'true'},false,null]) {
    const f=fixture('recheck',ack);
    assert.equal(await f.run(),'uncertain');
    assert.equal(f.log.cleanup_click,ack && typeof ack==='object' && ack.cleanup_click===true?true:undefined);
    assert.equal(f.log.trusted_click,false);
    assert.deepEqual(f.positions,[[57,22],[-8,-8]]);
  }
});

test('cleanup is attempted once after possible press, even after transport loss or expiry',async()=>{
  for(const mode of ['mousePressed','disconnect','pressed','pressed-lost','allow','allow-lost','expired-down','recheck','error-reply']){
    const f=fixture(mode);
    assert.equal(await f.run(),'uncertain');
    assert.deepEqual(f.positions,[[57,22],[-8,-8]]);
    assert.equal(f.log.release,'cleanup');
    assert.equal(f.log.release_acknowledged,!['disconnect','error-reply'].includes(mode));
    assert.equal(f.log.trusted_click,false);
    assert.equal(f.trace.at(-1),'cancel');
  }
});

test('never repeat normal release after missing reply, missing evidence or untrusted events',async()=>{
  for(const mode of ['mouseReleased','finish-lost']) {
    const f=fixture(mode);
    assert.equal(await f.run(),'uncertain');
    assert.deepEqual(f.positions,[[57,22],[57,22]]);
    assert.equal(f.log.release_acknowledged,mode==='finish-lost');
    assert.equal(f.log.trusted_click,false);
  }
  for(const ack of [false,{},null,{...observed,x:1},{...observed,trusted:false},{...observed,elapsed:NaN},{...observed,event:'uncertain'}]){
    const f=fixture('',ack);
    assert.equal(await f.run(),'uncertain');
    assert.equal(f.log.trusted_click,false);
  }
});

test('browser mouse input cannot bypass reachability, role, or sequence checks',async()=>{
  let reads=0;
  for (const req of [{role:'button' as const},{role:'link' as const,reachCheck:true},
    {role:'button' as const,sequence:[{label:'A',delay:0,reveal:false},{label:'B',delay:0,reveal:false}]}]) {
    await assert.rejects(prepareBrowserClick({...req,nativeInput:true,label:'B'},'https://example.invalid/',
      async()=>{reads++;return {};},1000,()=>false));
  }
  assert.equal(reads,0);
});

const goal='Click button A, then click button B, then click button C.';
const page='https://example.invalid/';
const doc=(n:number)=>JSON.stringify({record:'PRIVATE',n,other:false});
const edits=(before:number,after:number)=>[{pointer:'/n',before,after}];
const steps=[edits(0,1),[],edits(1,2)];
const plan=JSON.stringify({version:2,pageUrl:page,goal,steps});
const session=async (next=plan,count=3)=>{
  const data={raw:doc(0)};
  const guard=await bindBrowserState('',{plan:next,async read(){return data.raw;}},goal,page,performance.now()+6000,undefined,count);
  return {data,guard:guard!};
};

test('an atomic publication may be read again only before first evidence of a staged write', async t=>{
  const root=mkdtempSync(join(tmpdir(),'dsh-publish-'));
  t.after(()=>rmSync(root,{force:true,recursive:true}));
  const path=join(root,'binding.json'), stateFile=join(root,'state.json');
  const stage={...JSON.parse(plan),stateFile};
  const realOpen=fs.open;
  let fault='', remaining=0, collisions=0, skip=0;
  fs.open=(async (...args:Parameters<typeof realOpen>)=>{
    if (remaining && args[0]===(fault==='plan'?path:stateFile) && skip--<=0) {
      // Publish between stat and open. Windows may deny renaming an open file.
      collisions++;
      remaining--;
      const data=fault==='plan'?JSON.stringify(stage):doc(fault==='conflict'?9:1);
      if(fault==='in-place')writeFileSync(stateFile,data+' ');
      else {
        writeFileSync(join(root,'next'),data);
        renameSync(join(root,'next'),fault==='plan'?path:stateFile);
      }
    }
    return realOpen(...args);
  }) as typeof realOpen;
  syncBuiltinESMExports();
  t.after(()=>{fs.open=realOpen;syncBuiltinESMExports();});
  for(const mode of ['publish','twice','plan','in-place','preflight','after-match','conflict','preserve','confirmed']){
    writeFileSync(path,JSON.stringify(stage));
    writeFileSync(stateFile,doc(0));
    const guard=(await bindBrowserState(path,undefined,goal,page,performance.now()+6000,undefined,3))!;
    if (['after-match','preserve','confirmed'].includes(mode)) writeFileSync(stateFile,doc(1));
    if (mode==='preserve') assert.equal(await guard.advance(0),true);
    if (mode==='confirmed') assert.equal(await guard.reconcile(),'matched');
    collisions=0;remaining=mode==='twice'?2:1;skip=mode==='after-match'?1:0;fault=mode;
    if (mode==='preflight') assert.equal(await guard.preflight(),false);
    else assert.equal(await guard.reconcile(),mode==='publish'?'matched':mode==='conflict'?'conflict':'unavailable',mode);
    assert.equal(collisions,mode==='twice'?2:1,mode);
    assert.equal(guard.report().publication_rereads??0,['publish','twice','conflict'].includes(mode)?1:0,mode);
    guard.close();
  }
});

test('compile every checkpoint against its predecessor and keep record data out of receipts',()=>{
  const vector=projectSteps(doc(0),steps,3);
  assert.equal(vector[0].compare(doc(1)),'expected');
  assert.equal(vector[1].compare(doc(1)),'baseline');
  assert.equal(vector[1].compare(doc(0)),'conflict');
  assert.equal(vector[2].compare(doc(2)),'expected');
  assert.ok(!JSON.stringify(vector).includes('PRIVATE'));
  for(const wrong of [[edits(0,1),edits(0,2)],[edits(0,1),edits(1,0)],[edits(0,1),[]],
    [edits(0,1),edits(1,2),edits(2,1)],[edits(0,1)],[[],[],[]]]) {
    assert.throws(()=>projectSteps(doc(0),wrong,wrong.length));
  }
});

test('mixed versions, stale later requirements and the wrong step count cannot start',async()=>{
  for(const changes of [{version:1},{changes:edits(0,2)},{steps:[edits(0,1),[],edits(0,2)]},{steps:[]}]){
    await assert.rejects(session(JSON.stringify({...JSON.parse(plan),...changes})));
  }
  await assert.rejects(session(plan,4));
  await assert.rejects(bindBrowserState('',{plan,async read(){return doc(0);}},goal,page,performance.now()+2000));
});

test('checkpoints need stable observed progress, a new preflight, and the last independent read',async()=>{
  const {guard,data}=await session();
  const verify=guard.observer(undefined,()=>true);
  const req={goal,successCriteria:[],specRevision:null,observedAt:Date.now()};
  assert.equal((await verify(req)).status,'error');
  assert.equal(await guard.advance(1),false);
  assert.equal(await guard.preflight(),true);
  data.raw=doc(1);
  assert.equal(await guard.advance(0),true);
  assert.equal(await guard.advance(0),false);
  assert.equal(await guard.preflight(),true);
  assert.equal(await guard.advance(1),true);
  assert.equal(await guard.preflight(),true);
  data.raw=doc(2);
  assert.equal((await verify(req)).status,'pass');
  assert.deepEqual(guard.report().checkpoints?.map(c=>[c.index,c.fields]),[[0,1],[1,0]]);
  assert.ok(!JSON.stringify(guard.report()).includes('PRIVATE'));
  guard.close();
});

test('early completion and side effects at preserved steps block future writes',async()=>{
  const first=await session();
  first.data.raw=doc(2);
  assert.equal(await first.guard.advance(0),false);
  assert.equal(first.guard.report().status,'conflict');
  assert.equal(await first.guard.preflight(),false);
  first.guard.close();
  const second=await session();
  second.data.raw=doc(1);
  assert.equal(await second.guard.advance(0),true);
  second.data.raw=doc(2);
  assert.equal(await second.guard.advance(1),false);
  assert.equal(await second.guard.preflight(),false);
  second.guard.close();
});

test('a native action cannot claim success without its exact input receipt',async()=>{
  const web=createBrowserGoal(goal,{label:'C',role:'button'},{
    inputMode:'native',proof:{kind:'button',point,x:0,y:0,w:.5,h:.5},
    async release(){},async capture(){return Buffer.alloc(1);},
    async activate(before){before();return 'observed';},
  },Infinity);
  await web.decide({snapshot:{width:800,height:400,popups:[]},history:[],
    spec:{goal,successCriteria:[web.criterion]}} as unknown as PolicyContext);
  assert.equal(await web.activate(()=>{}),'uncertain');
  assert.equal(web.proves(web.criterion),false);
  assert.equal(await web.activate(()=>{}),'refused');
});
