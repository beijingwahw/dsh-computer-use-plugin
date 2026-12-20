import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createSqliteDispatchWitness} from '../src/autonomy/browserSettlementSqlite.ts';
import {bindBrowserState,checkBrowserSettlement,type BrowserStateSource} from '../src/autonomy/browserState.ts';
import {parseBrowserGoal} from '../src/autonomy/browserGoal.ts';
import {createAutonomousRunTool} from '../src/tools/autonomousRun.ts';
import type {Config} from '../src/config.ts';

const page='https://example.invalid/form';
const goal='Fill "City" with "Genoa" and select "Team" options "West" + "East" and press "Apply", then verify committed fields.';
const fields=parseBrowserGoal(goal)!.text!.fields;
const shape={textFields:2,fields,verifySaved:'commit'} as const;
const target=JSON.stringify(['http://127.0.0.1:2111','test']);
const deadline=()=>performance.now()+6000;
const request={goal,successCriteria:['click'],specRevision:null,observedAt:0};
const config={autonomyEnabled:true,autonomyTimeBudgetSec:10,autonomyMaxSteps:5,autonomyBrowserText:true,
  autonomyBrowserFields:true,autonomyBrowserMultiSelect:true,autonomyBrowserEndpoint:'http://127.0.0.1:2111',
  autonomyBrowserPageUrl:page,autonomyBrowserTargetId:'test'} as Config;

function fixture(){
  const operation='private-operation-0123456';
  const initial={key:'private-record',v:2,city:'',team:[] as string[],memo:'untouched',tx:{operation,phase:'reserved'}};
  const draft={...initial,v:3,city:'Genoa'};
  const candidate={...draft,v:4,team:['West','East'],tx:{operation,phase:'pending'}};
  const settled={...candidate,team:['East','West'],tx:{operation,phase:'committed'}};
  const state={live:initial,record:initial,events:[] as string[],reads:0,checks:0};
  const plan=JSON.stringify({version:4,goal,pageUrl:page,settleMs:150,record:{pointer:'/key',value:initial.key},
    revision:{pointer:'/v',value:2},commit:{pointer:'/tx',operation},fields:[
      {label:'City',kind:'textbox',pointer:'/city',timing:'edit'},
      {label:'Team',kind:'multiselect',pointer:'/team',timing:'submit'}]});
  const entry=()=>({operation,initial,candidate,current:state.record,events:state.events});
  const source:BrowserStateSource={
    plan,async read(){state.reads++;return JSON.stringify(state.live);},
    settlement:{key:randomBytes(32),async read(id,signal){
      assert.equal(id,operation);
      signal.throwIfAborted();
      state.checks++;
      return JSON.stringify(state.events.length?entry():{operation,events:[]});
    }},
  };
  const bind=async()=> (await bindBrowserState('',source,goal,page,deadline(),target,shape))!;
  const check=(ref:string,src=source,end=deadline())=>checkBrowserSettlement('',src,goal,page,end,target,fields,ref);
  const publish=(events:string[],record:typeof initial)=>{
    state.events=events;
    state.live=state.record=record;
  };
  const submit=async()=>{
    const guard=await bind();
    assert.ok(guard.selectTextEdits([0,1]));
    assert.ok(await guard.preflight());
    state.live=draft;
    assert.ok(await guard.advance(0));
    assert.ok(await guard.preflight());
    assert.ok(await guard.advance(1));
    assert.ok(await guard.preflight());
    assert.equal(guard.settlementReference(false),undefined);
    return guard;
  };
  const confirmed=async()=>{
    const guard=await submit();
    try{
      publish(['accepted','settled'],settled);
      assert.equal((await guard.observer(undefined,()=>true)(request)).status,'pass');
      assert.ok(guard.report().journal_bound);
      const ref=guard.settlementReference(true)!;
      assert.match(ref,/^bc1\./);
      return ref;
    }finally{guard.close();}
  };
  return {state,source,operation,initial,draft,candidate,settled,entry,bind,check,publish,submit,confirmed};
}

test('read-only follow-up reopens fresh host channels and distinguishes later reversal from cancellation',async()=>{
  const f=fixture();
  const ref=await f.confirmed();
  const reboot={...f.source,settlement:{...f.source.settlement!,key:Buffer.from(f.source.settlement!.key)}};
  const tool=createAutonomousRunTool(config,{browserStateSource:reboot});
  const args={goal,settlement_ref:ref,browser_goal:'reconcile'};
  const raw=await tool.execute(args);
  assert.doesNotMatch(raw,/private-|Genoa|untouched|example\.invalid|bc1\.|resume_token/);
  const reply=JSON.parse(raw);
  assert.equal(reply.status,'SUCCESS');
  const check=reply.state_anchor.browser_settlement;
  assert.ok(check.read_only && check.commit_verified && check.samples>=3 && check.sample_span_ms>=150);
  f.publish(['accepted','cancelled'],f.draft);
  assert.equal((await f.check(ref)).status,'conflict');
  f.publish(['accepted','settled','reversed'],f.draft);
  const reversal=JSON.parse(await tool.execute(args));
  assert.equal(reversal.status,'FAILED');
  assert.equal(reversal.state_anchor.browser_settlement.status,'reversed');
  assert.equal(reversal.state_anchor.browser_settlement.commit_verified,false);
});

test('an observed pending job survives timeout and supports repeat reads but cannot replay an action',async()=>{
  const f=fixture();
  const guard=await f.submit();
  let ref:string;
  try{
    f.publish(['accepted'],f.candidate);
    assert.equal((await guard.observer(undefined,()=>true)(request)).status,'fail');
    assert.equal(guard.report().status,'pending');
    assert.equal(guard.settlementReference(true),undefined);
    ref=guard.settlementReference(false)!;
    assert.match(ref,/^bs1\./);
  }finally{guard.close();}
  assert.equal(guard.settlementReference(false),undefined);
  assert.equal((await f.check(ref,f.source,performance.now()+145)).status,'pending');
  f.publish(['accepted','cancelled'],f.draft);
  assert.equal((await f.check(ref)).status,'cancelled');
  const calls=f.state.reads;
  for(const input of [{browser_goal:'execute'},{browser_goal:'preview'},{},{browser_goal:'reconcile',native_goal:'execute'},
      {browser_goal:'reconcile',success_criteria:[]},{browser_goal:'reconcile',max_steps:2}]){
    const tool=createAutonomousRunTool(config,{browserStateSource:f.source});
    assert.equal(JSON.parse(await tool.execute({goal,settlement_ref:ref,...input})).status,'FAILED');
  }
  assert.equal(f.state.reads,calls);
});

test('no reference can bypass stale consent, a final veto, a missing click or an uncertain activation',async()=>{
  for(const mode of ['ineligible','veto','uncertain']){
    const f=fixture();
    const guard=await f.submit();
    try{
      f.publish(['accepted','settled'],f.settled);
      if(mode==='uncertain')await guard.reconcile();
      else {
        const answer=await guard.observer(mode==='veto'?async()=>({status:'fail',evidence:'veto'}):undefined,
          ()=>mode!=='ineligible')(request);
        assert.notEqual(answer.status,'pass');
      }
      assert.equal(guard.settlementReference(false),undefined);
      assert.equal(guard.settlementReference(true),undefined);
    }finally{guard.close();}
  }
});

test('binding rejects an already spent operation even when the record has rolled back and locks by operation',async()=>{
  const f=fixture();
  const guard=await f.bind();
  try{
    await assert.rejects(bindBrowserState('',{...f.source},goal,page,deadline(),'other-target',shape));
    assert.ok(guard.selectTextEdits([0,1]));
    f.state.events=['accepted','cancelled'];
    assert.equal(await guard.preflight(),false);
  }finally{guard.close();}
  await assert.rejects(f.bind());
  f.state.events=[];
  f.source.settlement!.key=Buffer.alloc(4);
  await assert.rejects(f.bind());
});

test('changed host, key, reference, tenant, goal or extra verifier cannot read the result',async t=>{
  const f=fixture();
  const ref=await f.confirmed();
  const reads=f.state.reads;
  const src=f.source;
  const args={goal,browser_goal:'reconcile',settlement_ref:ref};
  for(const bad of ['',ref.slice(1),ref+'\n',ref.replace(/^bc/,'bs'),ref+'.',ref.slice(0,-1)+(ref.endsWith('0')?'1':'0')]){
    assert.equal((await f.check(bad)).status,'invalid');
  }
  for(const changed of [{...src,plan:src.plan+' '},{...src,settlement:{...src.settlement!,key:randomBytes(32)}}])
    assert.equal((await f.check(ref,changed)).status,'invalid');
  const other=createAutonomousRunTool({...config,autonomyBrowserTargetId:'different'},{browserStateSource:src});
  assert.equal(JSON.parse(await other.execute(args)).status,'FAILED');
  const gated=createAutonomousRunTool(config,{browserStateSource:src,finalStateObserver:async()=>({status:'fail',evidence:'veto'})});
  assert.equal(JSON.parse(await gated.execute(args)).status,'FAILED');
  const tool=createAutonomousRunTool(config,{browserStateSource:src});
  assert.equal(JSON.parse(await tool.execute({...args,goal:goal.replace('Genoa','Paris')})).status,'FAILED');
  const now=Date.now();
  t.mock.method(Date,'now',()=>now+901000);
  assert.equal((await f.check(ref)).status,'expired');
  t.mock.restoreAll();
  assert.equal(f.state.reads,reads);
});

test('settlement compares the actual initial record, complete candidate, terminal state and history',async()=>{
  const f=fixture();
  const ref=await f.confirmed();
  const cases=[
    {events:['accepted','settled','settled']},{events:['settled']},{events:['accepted']},{extra:true},
    {operation:f.operation+'-2'},{initial:{...f.initial,memo:'changed'}},
    {candidate:f.settled},{candidate:{...f.candidate,team:['West']}},
    {current:{...f.settled,v:5}},{current:{...f.settled,tx:{...f.settled.tx,operation:f.operation+'-2'}}},
  ];
  for(const bad of cases){
    const src={...f.source,settlement:{...f.source.settlement!,async read(){return JSON.stringify({...f.entry(),...bad});}}};
    const r=await f.check(ref,src);
    assert.equal(r.status,'conflict');
    assert.equal(r.commit_verified,false);
  }
  f.state.live={...f.settled,memo:'foreign write'};
  assert.equal((await f.check(ref)).status,'conflict');
});

test('concurrent checks serialize on the original binding and a changing reader loses authority',async()=>{
  const f=fixture();
  const ref=await f.confirmed();
  const a=f.check(ref);
  await assert.rejects(f.check(ref));
  assert.equal((await a).status,'confirmed');
  const reader=f.source.settlement!.read;
  f.source.settlement!.read=async(id,s)=>{
    f.source.settlement!.read=reader;
    return reader(id,s);
  };
  assert.equal((await f.check(ref)).status,'unavailable');
  assert.equal((await f.check(ref)).status,'confirmed');
});

test('a stalled or malformed journal, reader regression or expired deadline never grants confirmation',async()=>{
  const f=fixture();
  const ref=await f.confirmed();
  const reader=f.source.settlement!.read;
  let aborted=false;
  f.source.settlement!.read=async(_id,signal)=>new Promise((_resolve,reject)=>{
    signal.addEventListener('abort',()=>{aborted=true;reject(new Error('private'));});
  });
  assert.equal((await f.check(ref,f.source,performance.now()+140)).status,'unavailable');
  assert.equal(aborted,true);
  f.source.settlement!.read=async()=>'{"operation":"a","operation":"b"}';
  assert.equal((await f.check(ref)).status,'unavailable');
  f.source.settlement!.read=reader;
  let visits=0;
  f.source.read=async()=>JSON.stringify(++visits===1?f.settled:f.candidate);
  assert.equal((await f.check(ref)).status,'conflict');
  assert.equal((await f.check(ref,f.source,performance.now()-1)).status,'unavailable');
});

function interruptedFixture(onTick:(f:ReturnType<typeof fixture>,tick:number,signal:AbortSignal)=>Promise<void>){
  const f=fixture();
  const reader=f.source.settlement!.read;
  let tick=0;
  f.source.settlement!.read=async(id,signal)=>{
    if(f.state.events.length)await onTick(f,++tick,signal);
    return reader(id,signal);
  };
  return f;
}

const stall=(signal:AbortSignal)=>new Promise<void>((_,reject)=>{
  signal.addEventListener('abort',()=>reject(new Error('aborted')),{once:true});
});

test('a timeout after a complete pending observation allows only a fresh read, including after restart',async()=>{
  const f=interruptedFixture(async(_,n,s)=>{if(n===2)await stall(s);});
  const guard=await f.submit();
  let ref:string;
  try{
    f.publish(['accepted'],f.candidate);
    assert.equal((await guard.observer(undefined,()=>true)(request)).status,'error');
    assert.equal(guard.report().status,'unavailable');
    assert.equal(guard.report().observation_stop,'read_timeout');
    assert.equal(guard.report().settlement_observation,'pending');
    assert.equal(guard.settlementReference(true),undefined);
    ref=guard.settlementReference(false)!;
    assert.match(ref,/^bs1\./);
  }finally{guard.close();}
  assert.equal(guard.settlementReference(false),undefined);
  f.publish(['accepted','settled'],f.settled);
  const result=await f.check(ref,{...f.source,settlement:{...f.source.settlement!}});
  assert.equal(result.status,'confirmed');
  assert.ok(result.read_only && result.commit_verified && result.samples>=3 && result.sample_span_ms!>=150);
});

test('an interrupted committed observation has a distinct signed stage and forbids rewritten history',async()=>{
  const f=interruptedFixture(async(_,n,s)=>{if(n===2)await stall(s);});
  const guard=await f.submit();
  let ref:string;
  try{
    f.publish(['accepted','settled'],f.settled);
    assert.equal((await guard.observer(undefined,()=>true)(request)).status,'error');
    assert.equal(guard.report().settlement_observation,'observed');
    assert.equal(guard.settlementReference(true),undefined);
    ref=guard.settlementReference(false)!;
    assert.match(ref,/^bu1\./);
  }finally{guard.close();}
  for(const prefix of ['bs1','bc1'])assert.equal((await f.check(prefix+ref.slice(3))).status,'invalid');
  assert.equal((await f.check(ref)).status,'confirmed');
  f.state.live=f.candidate;
  assert.equal((await f.check(ref)).status,'conflict');
  f.publish(['accepted'],f.candidate);
  assert.equal((await f.check(ref)).status,'conflict');
  f.publish(['accepted','cancelled'],f.draft);
  assert.equal((await f.check(ref)).status,'conflict');
  f.publish(['accepted','settled','reversed'],f.draft);
  assert.equal((await f.check(ref)).status,'reversed');
});

test('untrusted interruption, missing evidence, extra verification and uncertain events never issue a reference',async()=>{
  for(const mode of ['first','exception','rotated','veto','uncertain','partial','disagreement']){
    const f=interruptedFixture(async(f,n,s)=>{
      if(mode==='partial' && n===1)f.state.live=f.settled;
      if(mode==='disagreement' && n===1){ f.state.events.push('settled'); f.state.record=f.settled; }
      if(n===(mode==='first'?1:2)){
        if(mode==='exception')throw new Error('Observation timed out');
        if(mode==='rotated')f.source.settlement!.key=randomBytes(32);
        await stall(s);
      }
    });
    const guard=await f.submit();
    try{
      f.publish(['accepted'],f.candidate);
      if(mode==='uncertain')await guard.reconcile();
      const prior=mode==='veto'?async()=>({status:'fail' as const,evidence:'veto'}):undefined;
      assert.equal((await guard.observer(prior,()=>true)(request)).status,'error',mode);
      assert.equal(guard.report().observation_stop,mode==='exception'?'read_error':'read_timeout',mode);
      assert.equal(guard.settlementReference(false),undefined,mode);
      assert.equal(guard.settlementReference(true),undefined,mode);
    }finally{guard.close();}
  }
});

test('a live contradiction is final even when the next journal read would stall',async()=>{
  for(const mode of ['foreign','rollback']){
    let calls=0;
    const f=interruptedFixture(async(f,n,s)=>{
      calls++;
      if(n>1)await stall(s);
      f.state.live=mode==='foreign'?{...f.candidate,memo:'other'}:f.draft;
    });
    const guard=await f.submit();
    try{
      f.publish(['accepted'],f.candidate);
      assert.equal((await guard.observer(undefined,()=>true)(request)).status,'fail');
      assert.equal(guard.report().status,mode==='foreign'?'conflict':'reverted');
      assert.equal(calls,1);
      assert.equal(guard.settlementReference(false),undefined);
    }finally{guard.close();}
  }
});

function witnessed(){
  const f=interruptedFixture(async(_,n,s)=>{if(n===2)await stall(s);});
  const rows=new Map<string,string>();
  const store={
    async exists(id:string,signal:AbortSignal){signal.throwIfAborted();return rows.has(id);},
    async compareAndSet(id:string,allowed:readonly string[]|null,next:string,signal:AbortSignal){
      signal.throwIfAborted();
      for(const opaque of [id,...allowed??[],next])assert.match(opaque,/^[a-f0-9]{64}$/);
      const previous=rows.get(id);
      if(allowed===null?previous!==undefined:!previous || !allowed.includes(previous))return false;
      rows.set(id,next);
      return true;
    },
  };
  f.source.settlement!.witness=store;
  const issue=async()=>{
    const guard=await f.submit();
    try{
      f.publish(['accepted'],f.candidate);
      assert.equal((await guard.observer(undefined,()=>true)(request)).status,'error');
      return guard.settlementReference(false);
    }finally{guard.close();}
  };
  return {...f,store,rows,issue};
}

test('reusing an original pending reference cannot erase a confirmed or reversed outcome across sessions',async()=>{
  const f=witnessed();
  const ref=(await f.issue())!;
  assert.match(ref,/^bs2\./);
  assert.equal(f.rows.size,1);
  const fresh=()=>({...f.source,settlement:{...f.source.settlement!,witness:{...f.store}}});
  const reread=()=>f.check(ref,fresh());
  f.publish(['accepted','settled'],f.settled);
  const verified=await reread();
  assert.ok(verified.history_guard && verified.commit_verified);
  assert.equal((await reread()).status,'confirmed');
  f.publish(['accepted','cancelled'],f.draft);
  assert.equal((await reread()).status,'conflict');
  f.publish(['accepted'],f.candidate);
  assert.equal((await f.check(ref,fresh(),performance.now()+340)).status,'conflict');
  f.publish(['accepted','settled','reversed'],f.draft);
  assert.equal((await reread()).status,'reversed');
  assert.equal((await reread()).status,'reversed');
  f.publish(['accepted','settled'],f.settled);
  assert.equal((await reread()).status,'conflict');
  f.publish([],f.initial);
  await assert.rejects(f.bind());
});

test('cancellation is terminal, history store loss and downgraded references fail closed',async()=>{
  const f=witnessed();
  const ref=(await f.issue())!;
  f.publish(['accepted','cancelled'],f.draft);
  assert.equal((await f.check(ref)).status,'cancelled');
  assert.equal((await f.check(ref)).status,'cancelled');
  f.publish(['accepted','settled'],f.settled);
  assert.equal((await f.check(ref)).status,'conflict');
  const reads=f.state.reads;
  const plain={...f.source,settlement:{...f.source.settlement!,witness:undefined}};
  assert.equal((await f.check(ref,plain)).status,'invalid');
  assert.equal((await f.check(ref.replace('bs2','bs1'),plain)).status,'invalid');
  assert.equal(f.state.reads,reads);
  f.rows.clear();
  assert.equal((await f.check(ref)).status,'conflict');
  assert.equal(f.rows.size,0);
  f.store.compareAndSet=async()=>{throw new Error('private database failure');};
  assert.equal((await f.check(ref)).status,'unavailable');
});

test('a concurrent conflicting witness cannot be overwritten, and a lost registration never issues a reference',async()=>{
  const f=witnessed();
  const original=f.store.compareAndSet;
  f.store.compareAndSet=async(id,allowed,value,signal)=>{
    f.rows.set(id,'0'.repeat(64));
    return original(id,allowed,value,signal);
  };
  assert.equal(await f.issue(),undefined);
  const g=witnessed();
  const ref=(await g.issue())!;
  const update=g.store.compareAndSet;
  g.store.compareAndSet=async(id,allowed,value,signal)=>{
    g.rows.set(id,'1'.repeat(64));
    return update(id,allowed,value,signal);
  };
  g.publish(['accepted','settled'],g.settled);
  assert.equal((await g.check(ref)).status,'conflict');
});

test('confirmed submissions resample after recording the witness and reject loss of storage',async()=>{
  for(const mode of ['valid','changed','error','missing']){
    const f=fixture();
    let written=false;
    f.source.settlement!.witness={async exists(){return false;},async compareAndSet(){
      if(mode==='error')throw new Error('failed');
      if(mode==='missing')return false;
      if(mode==='changed')f.state.live=f.draft;
      written=true;
      return true;
    }};
    const guard=await f.submit();
    try{
      f.publish(['accepted','settled'],f.settled);
      const result=await guard.observer(undefined,()=>true)(request);
      assert.equal(result.status==='pass',mode==='valid');
      assert.equal(written,mode==='valid'||mode==='changed');
      if(mode==='valid')assert.match(guard.settlementReference(true)!,/^bc2\./);
      else assert.equal(guard.settlementReference(true),undefined);
    }finally{guard.close();}
  }
});

test('a slow history update cannot confirm a projection that changed before the update returned',async()=>{
  const f=witnessed();
  const ref=(await f.issue())!;
  f.publish(['accepted','settled'],f.settled);
  const update=f.store.compareAndSet;
  f.store.compareAndSet=async(...args)=>{
    const ok=await update(...args);
    f.state.live={...f.settled,memo:'changed'};
    return ok;
  };
  const result=await f.check(ref);
  assert.equal(result.status,'conflict');
  assert.equal(result.commit_verified,false);
  f.store.compareAndSet=update;
  f.publish(['accepted','settled','reversed'],f.draft);
  assert.equal((await f.check(ref)).status,'reversed');
});

function corroborated(){
  const f=witnessed();
  const authority={id:'origin-v1',async read(operation:string,signal:AbortSignal){
    signal.throwIfAborted();
    assert.equal(operation,f.operation);
    return JSON.stringify(f.state.events.length?f.entry():{events:[],operation});
  }};
  f.source.settlement!.authority=authority;
  return {...f,authority};
}

test('an earlier internally consistent but false replica cannot claim the history slot',async()=>{
  const f=corroborated();
  const ref=(await f.issue())!;
  assert.match(ref,/^bs3\./);
  const original=f.authority.read;
  const accepted=[...f.rows.values()];
  f.publish(['accepted','settled'],f.settled);
  f.authority.read=async()=>JSON.stringify({...f.entry(),events:['accepted','cancelled'],current:f.draft});
  assert.equal((await f.check(ref)).status,'conflict');
  assert.deepEqual([...f.rows.values()],accepted);
  f.publish(['accepted','cancelled'],f.draft);
  f.authority.read=original;
  const r=await f.check(ref);
  assert.equal(r.status,'cancelled');
  assert.ok(r.authority_bound && r.history_guard && !r.commit_verified);
});

test('a corroborated receipt is pinned to its authority with no single-reader fallback',async()=>{
  const f=corroborated();
  const ref=(await f.issue())!;
  const journal=f.source.settlement!;
  const reads=f.state.reads;
  for(const authority of [undefined,{...f.authority,id:'different'}]){
    const src={...f.source,settlement:{...journal,authority}};
    assert.equal((await f.check(ref,src)).status,'invalid');
    assert.equal((await f.check(ref.replace('bs3','bs2'),src)).status,'invalid');
  }
  assert.equal(f.state.reads,reads);
  f.publish(['accepted','settled'],f.settled);
  const original=f.authority.read;
  const snapshot=[...f.rows.values()];
  for(const value of ['{"a":1,"a":2}',JSON.stringify({...f.entry(),candidate:{...f.candidate,memo:'wrong'}})]){
    f.authority.read=async()=>value;
    assert.equal((await f.check(ref)).status,value.startsWith('{"a"')?'unavailable':'conflict');
  }
  f.authority.read=async()=>{throw new Error('private');};
  assert.equal((await f.check(ref)).status,'unavailable');
  assert.deepEqual([...f.rows.values()],snapshot);
  f.authority.read=original;
  assert.equal((await f.check(ref)).status,'confirmed');
  f.publish(['accepted','settled','reversed'],f.draft);
  assert.equal((await f.check(ref)).status,'reversed');
});

test('invalid authority setup and contradictory changes during execution fail before issuance',async()=>{
  const f=corroborated(),journal=f.source.settlement!;
  const original=f.authority.read;
  f.authority.read=journal.read;
  await assert.rejects(f.bind());
  f.authority.read=original;
  journal.witness=undefined;
  await assert.rejects(f.bind());
  journal.witness=f.store;
  f.authority.read=async(id,signal)=>f.state.events.length?
    JSON.stringify({...f.entry(),initial:{...f.initial,memo:'unexpected'}}):original(id,signal);
  const guard=await f.submit();
  try{
    f.publish(['accepted'],f.candidate);
    assert.equal((await guard.observer(undefined,()=>true)(request)).status,'fail');
    assert.equal(guard.report().status,'conflict');
    assert.equal(guard.settlementReference(false),undefined);
    assert.equal(f.rows.size,0);
  }finally{guard.close();}
});

function dispatchFixture(interrupt=false){
  const f=witnessed();
  if(!interrupt)f.source.settlement!.read=async(operation,signal)=>{
    signal.throwIfAborted();
    assert.equal(operation,f.operation);
    return JSON.stringify(f.state.events.length?f.entry():{operation,events:[]});
  };
  let ref='',claims=0;
  const dispatch={
    async claim(id:string,mark:string,reference:string,signal:AbortSignal){
      claims++;
      if(!await f.store.compareAndSet(id,null,mark,signal))return false;
      ref=reference;
      return true;
    },
    async lookup(id:string,signal:AbortSignal){
      signal.throwIfAborted();
      const mark=f.rows.get(id);
      return mark?{mark,reference:ref}:null;
    },
  };
  const journal=f.source.settlement!;
  journal.witness={...f.store,dispatch};
  const recover=(stop=deadline())=>checkBrowserSettlement('',f.source,goal,page,stop,target,fields,undefined,true);
  return {...f,journal,dispatch,recover,ref:()=>ref,claims:()=>claims};
}

test('claim precedes autosaves, survives a crash without a reference, and never transfers to another writer',async()=>{
  const f=dispatchFixture();
  const preview=await bindBrowserState('',f.source,goal,page,deadline(),undefined,shape);
  assert.equal(f.claims(),0);
  preview?.close();
  assert.equal((await f.recover()).status,'invalid');
  const a=await f.bind();
  assert.equal(a.report().dispatch_guard,true);
  assert.equal(a.report().dispatch_claimed,false);
  assert.ok(a.selectTextEdits([0,1]));
  assert.ok(await a.preflight());
  assert.ok(await a.preflight());
  assert.equal(a.report().dispatch_claimed,true);
  assert.equal(f.claims(),1);
  assert.match(f.ref(),/^bd4\./);
  a.close();
  await assert.rejects(f.bind());
  assert.equal((await f.recover()).status,'unobserved');
  assert.equal((await f.check(f.ref())).status,'invalid');
  f.publish(['accepted'],f.candidate);
  assert.equal((await f.recover()).status,'pending');
  f.publish(['accepted','settled'],f.settled);
  const r=await f.recover();
  assert.ok(r.commit_verified && r.dispatch_recovery && !r.input_verified && r.samples>=4);
  f.publish(['accepted','cancelled'],f.draft);
  assert.equal((await f.recover()).status,'conflict');
  f.publish(['accepted','settled','reversed'],f.draft);
  assert.equal((await f.recover()).status,'reversed');
  f.publish([],f.initial);
  assert.equal((await f.recover()).status,'conflict');
  await assert.rejects(f.bind());
});

test('restart reads the signed host claim only, with no input, browser lookup or weakened verification',async()=>{
  const f=dispatchFixture();
  (await f.submit()).close();
  f.publish(['accepted','settled'],f.settled);
  let browser=0;
  const deps={browserStateSource:f.source,webBrowserDriver:{
    endpoint:config.autonomyBrowserEndpoint,targetId:config.autonomyBrowserTargetId,expectedPageUrl:page,
    fetch:async()=>{browser++;throw Error('unexpected fetch')},
  }};
  const tool=createAutonomousRunTool(config,deps);
  const args={goal,browser_goal:'recover_commit'};
  const raw=await tool.execute(args);
  const reply=JSON.parse(raw);
  assert.equal(reply.status,'SUCCESS');
  assert.equal(reply.state_anchor.browser_settlement.input_verified,false);
  assert.doesNotMatch(raw,/Genoa|private-|bd4\.|example\.invalid|resume_token|settlement_ref/);
  const reads=f.state.reads;
  for(const extra of [{settlement_ref:f.ref()},{goal:goal+' Extra'},{max_steps:3},{native_goal:'execute'},
      {success_criteria:['fail']},{operation:f.operation},{windowId:'any'}]){
    assert.equal(JSON.parse(await tool.execute({...args,...extra})).status,'FAILED');
  }
  const gated=createAutonomousRunTool(config,{...deps,finalStateObserver:async()=>({status:'fail',evidence:'stop'})});
  for(const browser_goal of ['recover_commit','execute'])assert.equal(JSON.parse(await gated.execute({goal,browser_goal})).status,'FAILED');
  assert.equal(browser,0);
  assert.equal(f.state.reads,reads);
});

test('failed or ambiguous claim, adapter replacement, missing or superseded rows cannot pass preflight',async()=>{
  for(const fault of ['denied','lost','marked','removed','replaced','bad-reference','other-commit']){
    const f=dispatchFixture();
    const claim=f.dispatch.claim;
    f.dispatch.claim=async(...args)=>{
      if(fault==='denied')return false;
      const ok=await claim(...args);
      if(fault==='lost')throw Error('connection closed');
      if(fault==='marked')f.rows.set(args[0],'1'.repeat(64));
      if(fault==='removed')f.rows.clear();
      if(fault==='replaced')f.journal.witness={...f.store};
      if(fault==='other-commit')f.publish(['accepted','settled'],f.settled);
      return ok;
    };
    if(fault==='bad-reference')f.dispatch.lookup=async id=>({mark:f.rows.get(id)!,reference:'bad'});
    const a=await f.bind();
    try{
      assert.ok(a.selectTextEdits([0,1]));
      assert.ok(!await a.preflight(),fault);
      assert.ok(!a.fresh());
      assert.ok(!await a.preflight());
      assert.equal(a.settlementReference(false),undefined);
    }finally{a.close();}
    if(fault==='lost'){
      await assert.rejects(f.bind());
      assert.equal((await f.recover()).status,'unobserved');
    }
  }
});

test('a signed reference and a crash lookup share the same monotone stage even under racing readers',async()=>{
  const f=dispatchFixture(true);
  const guard=await f.submit();
  let ref:string;
  try{
    f.publish(['accepted','settled'],f.settled);
    // The interrupted fixture intentionally stalls the second journal read.
    assert.equal((await guard.observer(undefined,()=>true)(request)).status,'error');
    ref=guard.settlementReference(false)!;
    assert.match(ref,/^bu4\./);
  }finally{guard.close();}
  f.publish(['accepted','cancelled'],f.draft);
  assert.equal((await f.recover()).status,'conflict');
  f.publish(['accepted','settled'],f.settled);
  assert.equal((await f.check(ref)).status,'confirmed');
  const update=f.journal.witness!.compareAndSet;
  f.journal.witness!.compareAndSet=async(...args)=>{
    const ok=await update(...args);
    f.publish(['accepted','settled','reversed'],f.draft);
    return ok;
  };
  assert.equal((await f.recover()).status,'conflict');
  assert.equal((await f.check(ref)).status,'reversed');
  f.publish(['accepted','settled'],f.settled);
  assert.equal((await f.recover()).status,'conflict');
});

test('an interrupted reader retains the first unanimous prefix before stability, never a success ticket',async()=>{
  for(const state of ['settled','reversed','cancelled'] as const){
    const f=dispatchFixture();
    (await f.submit()).close();
    const original=f.source.read;
    const before=[...f.rows.values()];
    let reads=0;
    f.source.read=async s=>{
      if(++reads===2)throw new Error('read interrupted');
      return original(s);
    };
    f.publish(state==='reversed'?['accepted','settled','reversed']:['accepted',state],
      state==='settled'?f.settled:f.draft);
    const cut=await f.recover();
    assert.equal(cut.status,'unavailable');
    assert.equal(cut.samples,1);
    assert.equal(cut.commit_verified,false);
    assert.notDeepEqual([...f.rows.values()],before);
    f.source.read=original;
    f.publish(['accepted'],f.candidate);
    assert.equal((await f.recover()).status,'conflict');
    f.publish(state==='settled'?['accepted','cancelled']:['accepted','settled'],
      state==='settled'?f.draft:f.settled);
    assert.equal((await f.recover()).status,'conflict');
    f.publish(state==='cancelled'?['accepted','cancelled']:['accepted','settled','reversed'],f.draft);
    assert.equal((await f.recover()).status,state==='cancelled'?'cancelled':'reversed');
    await assert.rejects(f.bind());
    assert.equal(f.claims(),1);
  }
});

test('a failed recovery cannot erase a cancellation observed through a signed pending reference',async()=>{
  const f=witnessed();
  const ref=(await f.issue())!;
  const original=f.source.read;
  let calls=0;
  f.source.read=async signal=>{
    if(++calls===2)throw new Error();
    return original(signal);
  };
  f.publish(['accepted','cancelled'],f.draft);
  assert.equal((await f.check(ref)).status,'unavailable');
  f.source.read=original;
  f.publish(['accepted','settled'],f.settled);
  assert.equal((await f.check(ref)).status,'conflict');
  f.publish(['accepted','cancelled'],f.draft);
  assert.equal((await f.check(ref)).status,'cancelled');
});

test('only complete agreement may pin an interrupted execution, including a negative terminal event',async()=>{
  for(const fault of ['disagree','foreign','cancelled','reversed','pending','settled']){
    const f=dispatchFixture();
    const old=f.journal.read;
    let reads=0;
    f.journal.authority={id:'second',async read(id,signal){
      if(f.state.events.length){
        if(fault==='disagree')return JSON.stringify({operation:id,events:[]});
        if(++reads===2)throw new Error('cut');
      }
      return old(id,signal);
    }};
    const guard=await f.submit();
    const before=[...f.rows.values()];
    const negative=fault==='cancelled'||fault==='reversed';
    f.publish(fault==='cancelled'?['accepted','cancelled']:fault==='reversed'?['accepted','settled','reversed']:
      fault==='pending'?['accepted']:['accepted','settled'],negative?f.draft:fault==='pending'?f.candidate:f.settled);
    if(fault==='foreign')f.state.live={...f.settled,memo:'changed'};
    try{
      assert.notEqual((await guard.observer(undefined,()=>true)(request)).status,'pass');
      assert.equal(guard.settlementReference(false),undefined);
      assert.equal(guard.settlementReference(true),undefined);
    }finally{guard.close();}
    if(fault==='disagree'||fault==='foreign')assert.deepEqual([...f.rows.values()],before);
    else {
      assert.notDeepEqual([...f.rows.values()],before);
      f.publish([],f.initial);
      assert.equal((await f.recover()).status,'conflict');
    }
  }
});

test('the executor retains a fully corroborated reversal even when a live rollback is already decisive',async()=>{
  for(const mode of ['during','after','unavailable','no-proof','cancelled']){
    const f=dispatchFixture();
    const update=f.journal.witness!.compareAndSet;
    const reader=f.journal.read;
    let writes=0,reads=0;
    f.journal.witness!.compareAndSet=async(...args)=>{
      const ok=await update(...args);
      if(ok && ++writes===(mode==='after'?2:1)){
        if(mode==='no-proof')f.state.live=f.draft;
        else f.publish(mode==='cancelled'?['accepted','cancelled']:['accepted','settled','reversed'],f.draft);
      }
      return ok;
    };
    f.journal.read=async(id,s)=>{
      if(f.state.events.length && ++reads===2 && mode==='unavailable')throw new Error('disconnected');
      return reader(id,s);
    };
    const guard=await f.submit();
    try{
      if(mode==='cancelled')f.publish(['accepted'],f.candidate);
      else f.publish(['accepted','settled'],f.settled);
      assert.equal((await guard.observer(undefined,()=>true)(request)).status,'fail');
      assert.equal(guard.report().status,'reverted');
      assert.equal(guard.settlementReference(false),undefined);
      assert.equal(guard.settlementReference(true),undefined);
    }finally{guard.close();}
    f.journal.witness!.compareAndSet=update;
    f.journal.read=reader;
    f.publish(['accepted','settled'],f.settled);
    const later=await f.recover();
    assert.equal(later.status,mode==='unavailable'||mode==='no-proof'?'confirmed':'conflict',mode);
    assert.ok(reads>=2);
    assert.equal(writes,mode==='after'?3:mode==='unavailable'||mode==='no-proof'?1:2,mode);
    assert.equal(f.claims(),1);
  }
});

test('a reversal during sampling or the post-write read invalidates the window and survives a restart',async()=>{
  for(const when of ['sample','final']){
    const f=dispatchFixture();
    (await f.submit()).close();
    const read=f.source.read;
    const update=f.journal.witness!.compareAndSet;
    let calls=0,writes=0;
    f.journal.witness!.compareAndSet=async(...args)=>{
      const ok=await update(...args);
      if(ok)writes++;
      return ok;
    };
    f.source.read=async signal=>{
      calls++;
      if(when==='sample'?calls===2:writes===2)f.publish(['accepted','settled','reversed'],f.draft);
      return read(signal);
    };
    f.publish(['accepted','settled'],f.settled);
    const first=await f.recover();
    assert.equal(first.status,'conflict');
    assert.equal(first.commit_verified,false);
    assert.equal(writes,when==='sample'?2:3);
    f.source.read=read;
    f.publish(['accepted','settled'],f.settled);
    assert.equal((await f.recover()).status,'conflict');
    f.publish(['accepted','settled','reversed'],f.draft);
    assert.equal((await f.recover()).status,'reversed');
  }
});

test('the last application read cannot certify a displaced dispatch claim or a competing stage',async()=>{
  for(const mode of ['execute','recover','reconcile']){
    const f=dispatchFixture();
    const update=f.journal.witness!.compareAndSet,lookup=f.dispatch.lookup,read=f.journal.read;
    let armed=false,writes=0,changed=false;
    f.journal.witness!.compareAndSet=async(...args)=>{
      const ok=await update(...args);
      if(armed && ok)writes++;
      return ok;
    };
    f.journal.read=async(id,signal)=>{
      const snapshot=await read(id,signal);
      if(writes===2){
        changed=true;
        // Another connection advances the mark while a stale, but internally
        // consistent, application snapshot is on its way back.
        if(mode==='execute')f.rows.set([...f.rows.keys()][0],'f'.repeat(64));
        if(mode==='recover')f.rows.clear();
      }
      return snapshot;
    };
    f.dispatch.lookup=async(id,signal)=>{
      const row=await lookup(id,signal);
      return row && changed && mode==='reconcile' ? {...row,reference:row.reference.replace(/^bd4/,'bd5')} : row;
    };
    const guard=await f.submit();
    try{
      f.publish(['accepted','settled'],f.settled);
      armed=mode==='execute';
      if(mode==='execute'){
        assert.equal((await guard.observer(undefined,()=>true)(request)).status,'fail');
        assert.equal(guard.report().status,'conflict');
        assert.equal(guard.settlementReference(true),undefined);
      }else{
        let reference:string|undefined;
        if(mode==='reconcile'){
          assert.equal((await guard.observer(undefined,()=>true)(request)).status,'pass');
          reference=guard.settlementReference(true);
          assert.ok(reference);
        }
        guard.close();
        armed=true;
        const result=await (reference?f.check(reference):f.recover());
        assert.equal(result.status,'conflict');
        assert.equal(result.commit_verified,false);
      }
      assert.ok(changed);
      assert.equal(writes,2);
      assert.equal(f.claims(),1);
    }finally{guard.close();}
  }
});

test('the final dispatch lookup shares the deadline, binding and lifetime of the original check',async t=>{
  const now=Date.now;
  let expired=false;
  t.mock.method(Date,'now',()=>now()+(expired?16*60_000:0));
  for(const fault of ['expired','changed','timeout']){
    expired=false;
    const f=dispatchFixture();
    (await f.submit()).close();
    f.publish(['accepted','settled'],f.settled);
    const lookup=f.dispatch.lookup;
    let calls=0,aborted=false;
    f.dispatch.lookup=async(id,s)=>{
      const row=await lookup(id,s);
      if(++calls===2){
        if(fault==='expired')expired=true;
        if(fault==='changed')f.source.plan+=' ';
        if(fault==='timeout'){
          s.addEventListener('abort',()=>{aborted=true;},{once:true});
          await stall(s);
        }
      }
      return row;
    };
    const result=await f.recover();
    assert.equal(result.status,fault==='expired'?'expired':'unavailable');
    assert.equal(result.commit_verified,false);
    assert.equal(aborted,fault==='timeout');
    assert.equal(calls,2);
    assert.equal(f.claims(),1);
  }
});

test('a missing, late, ambiguous or competing witness update cannot establish a stable commit',async()=>{
  for(const fault of ['false','throw','late','unknown','changed','removed']){
    const f=dispatchFixture();
    (await f.submit()).close();
    const update=f.journal.witness!.compareAndSet;
    f.journal.witness!.compareAndSet=async(...args)=>{
      if(fault==='false')return false;
      if(fault==='throw')throw new Error('lost store');
      if(fault==='late'){await stall(args[3]);return true;}
      if(fault==='removed')f.rows.clear();
      const ok=await update(...args);
      if(fault==='changed')f.source.plan+=' ';
      if(fault==='unknown')throw new Error('lost response');
      return ok;
    };
    f.publish(['accepted','settled'],f.settled);
    const r=await f.recover(fault==='late'?performance.now()+150:deadline());
    assert.equal(r.commit_verified,false);
    assert.equal(r.status,fault==='false'||fault==='removed'?'conflict':'unavailable');
    if(fault==='unknown'){
      f.journal.witness!.compareAndSet=update;
      f.publish(['accepted','cancelled'],f.draft);
      assert.equal((await f.recover()).status,'conflict');
    }
  }
});

test('await_commit waits through empty and pending states without ever obtaining a browser or another claim',async()=>{
  for(const terminal of ['settled','cancelled','lost']){
    const f=dispatchFixture();
    (await f.submit()).close();
    const read=f.source.read;
    let calls=0,browser=0;
    f.source.read=async signal=>{
      calls++;
      if(calls===2)f.publish(['accepted'],f.candidate);
      if(calls===3){
        if(terminal==='lost')f.publish([],f.initial);
        else f.publish(['accepted',terminal],terminal==='settled'?f.settled:f.draft);
      }
      return read(signal);
    };
    const tool=createAutonomousRunTool(config,{browserStateSource:f.source,webBrowserDriver:{
      endpoint:config.autonomyBrowserEndpoint,targetId:config.autonomyBrowserTargetId,expectedPageUrl:page,
      fetch:async()=>{browser++;throw Error('unexpected browser access');},
    }});
    const args={goal,browser_goal:'await_commit'};
    for(const extra of [{settlement_ref:f.ref()},{goal:goal+' Extra'},{max_steps:3},{native_goal:'execute'},
        {success_criteria:['fail']},{operation:f.operation},{windowId:'any'}])
      assert.equal(JSON.parse(await tool.execute({...args,...extra})).status,'FAILED');
    assert.equal(calls,0);
    const raw=await tool.execute(args);
    assert.doesNotMatch(raw,/Genoa|private-|bd4\.|example\.invalid|resume_token|settlement_ref/);
    const r=JSON.parse(raw);
    assert.equal(r.status,terminal==='settled'?'SUCCESS':'FAILED');
    const state=r.state_anchor.browser_settlement;
    assert.ok(state.read_only&&state.wait_requested&&state.history_guard&&state.dispatch_recovery);
    assert.equal(state.input_verified,false);
    assert.equal(state.status,terminal==='settled'?'confirmed':terminal==='lost'?'conflict':'cancelled');
    if(terminal!=='lost')assert.ok(state.samples>=6 && state.sample_span_ms>=150);
    assert.equal(f.claims(),1);
    assert.equal(browser,0);
  }
});

test('empty or pending records respect the wait budget, and a claim advancing under an empty read is a conflict',async()=>{
  const f=dispatchFixture();
  (await f.submit()).close();
  const wait=()=>checkBrowserSettlement('',f.source,goal,page,performance.now()+385,target,fields,undefined,true,true);
  const empty=await wait();
  assert.equal(empty.status,'unobserved');
  assert.ok(empty.samples>=2 && empty.samples<=4);
  const read=f.source.read;
  const old=[...f.rows.entries()][0];
  f.source.read=async s=>{f.rows.set(old[0],'1'.repeat(64));return read(s);};
  assert.equal((await f.recover()).status,'conflict');
  f.rows.set(...old);
  f.source.read=read;
  f.publish(['accepted'],f.candidate);
  const pending=await wait();
  assert.equal(pending.status,'pending');
  assert.ok(!pending.commit_verified && pending.samples>=2);
  assert.equal((await f.recover()).samples,1);
  f.publish([],f.initial);
  assert.equal((await wait()).status,'conflict');
  assert.equal((await checkBrowserSettlement('',f.source,goal,page,deadline(),target,fields,undefined,false,true)).status,'invalid');
});

test('host lookup authenticates the operation, original scope and time before opening the application',async t=>{
  const f=dispatchFixture();
  (await f.submit()).close();
  const reads=f.state.reads;
  const lookup=f.dispatch.lookup;
  for(const patch of [{reference:f.ref().replace('bd4','bs4')},{reference:f.ref().replace('bd4','bd5')},
      {reference:f.ref()+'x'},{mark:'0'.repeat(64)}]){
    f.dispatch.lookup=async(id,signal)=>({...await lookup(id,signal)!,...patch} as {mark:string;reference:string});
    assert.equal((await f.recover()).status,'invalid');
  }
  f.dispatch.lookup=lookup;
  f.source.plan+=' ';
  assert.equal((await f.recover()).status,'invalid');
  f.source.plan=f.source.plan.trim();
  const now=Date.now();
  t.mock.method(Date,'now',()=>now+901000);
  assert.equal((await f.recover()).status,'expired');
  t.mock.restoreAll();
  assert.equal(f.state.reads,reads);
});

test('SQLite dispatch uses independent persistent connections and rejects memory, unsafe sync or borrowed transactions',
  {skip:Number(process.versions.node.split('.')[0])<24},async()=>{
    const {DatabaseSync}=await import('node:sqlite');
    const memory=new DatabaseSync(':memory:');
    try{assert.throws(()=>createSqliteDispatchWitness(memory));}finally{memory.close();}
    const dir=mkdtempSync(join(tmpdir(),'dsh-witness-'));
    const file=join(dir,'witness.sqlite');
    const a=new DatabaseSync(file),b=new DatabaseSync(file);
    try{
      const f=fixture();
      const journal=f.source.settlement!;
      journal.dispatchDb=a;
      const guard=await f.submit();
      f.publish(['accepted','settled'],f.settled);
      assert.equal((await guard.observer(undefined,()=>true)(request)).status,'pass');
      const ref=guard.settlementReference(true)!;
      assert.match(ref,/^bc4\./);
      guard.close();
      journal.dispatchDb=b;
      assert.equal((await f.check(ref)).status,'confirmed');
      const witness=createSqliteDispatchWitness(b);
      const row=b.prepare('SELECT * FROM dsh_browser_dispatch_v1').get()!;
      assert.doesNotMatch(JSON.stringify(row),/Genoa|private-|untouched/);
      const signal=new AbortController().signal;
      assert.ok(!await witness.dispatch!.claim(String(row.id),String(row.mark),String(row.reference),signal));
      assert.ok(!await witness.compareAndSet(String(row.id),null,String(row.mark),signal));
      // A separate connection can invalidate the row after the terminal CAS
      // but before the application supplies its last, still matching snapshot.
      let samples=0;
      const read=journal.read;
      journal.read=async(id,s)=>{
        const doc=await read(id,s);
        if(++samples===4)a.prepare('DELETE FROM dsh_browser_dispatch_v1 WHERE id=?').run(row.id);
        return doc;
      };
      const displaced=await checkBrowserSettlement('',f.source,goal,page,deadline(),target,fields,undefined,true);
      assert.equal(samples,4);
      assert.equal(displaced.status,'conflict');
      assert.equal(displaced.commit_verified,false);
      assert.equal(await witness.dispatch!.lookup(String(row.id),signal),null);
      b.exec('BEGIN');
      await assert.rejects(witness.exists(String(row.id),signal));
      b.exec('ROLLBACK');
      b.exec('PRAGMA synchronous=OFF');
      assert.throws(()=>createSqliteDispatchWitness(b));
      await assert.rejects(witness.exists(String(row.id),signal));
      journal.witness=witness;
      await assert.rejects(f.check(ref));
    }finally{
      a.close();b.close();
      rmSync(dir,{recursive:true,force:true});
    }
  });

async function replacementFixture(stage='retired',authority=false){
  const f=fixture();
  const journal=f.source.settlement!;
  const rows=new Map<string,{mark:string;reference:string}>();
  let writes=0;
  const dispatch={
    async lookup(id:string){return rows.get(id)??null;},
    async claim(id:string,mark:string,reference:string){
      if(rows.has(id))return false;
      rows.set(id,{mark,reference});
      return true;
    },
    async replace(prior:{id:string;mark:string;reference:string;retired:string},id:string,mark:string,reference:string){
      const old=rows.get(prior.id);
      if(rows.has(id)||!old||old.mark!==prior.mark||old.reference!==prior.reference)return false;
      rows.set(prior.id,{...old,mark:prior.retired});
      rows.set(id,{mark,reference});
      writes++;
      return true;
    },
  };
  journal.witness={dispatch,async exists(id){return rows.has(id);},async compareAndSet(id,allowed,next){
    const row=rows.get(id);
    if(!row||!allowed?.includes(row.mark))return false;
    row.mark=next;
    return true;
  }};
  if(authority)journal.authority={id:'second',async read(id,s){return journal.read(id,s)}};
  const original=await f.bind();
  try{
    assert.ok(original.selectTextEdits([0,1]) && await original.preflight());
  }finally{original.close();}
  if(['pending','confirmed','cancelled'].includes(stage)){
    f.publish(stage==='pending'?['accepted']:['accepted',stage==='confirmed'?'settled':'cancelled'],
      stage==='pending'?f.candidate:stage==='confirmed'?f.settled:f.draft);
    const r=await checkBrowserSettlement('',f.source,goal,page,deadline(),target,fields,undefined,true);
    assert.equal(r.status,stage);
  }
  const operation='private-successor-123456';
  const checkpoint=stage==='empty'?f.initial:f.draft;
  const initial={...checkpoint,tx:{operation,phase:'reserved'}};
  const candidate={...f.candidate,tx:{operation,phase:'pending'}};
  const live={...f.settled,tx:{operation,phase:'committed'}};
  const proof:Record<string,unknown>={operation:f.operation,successor:operation,checkpoint,initial:f.initial,
    ...(stage==='cancelled'?{candidate:f.candidate,events:['accepted','cancelled','retired']}:{events:['retired']})};
  const plan=JSON.parse(f.source.plan);
  plan.commit.operation=operation;
  plan.replaces=f.operation;
  plan.revision.value=initial.v;
  const successor:BrowserStateSource={plan:JSON.stringify(plan),async read(){return JSON.stringify(f.state.live);},
    settlement:{...journal,predecessor:{plan:f.source.plan},async read(id){
      if(id===f.operation)return JSON.stringify(proof);
      assert.equal(id,operation);
      return JSON.stringify(f.state.events.length?{initial,candidate,operation,events:f.state.events,current:f.state.live}:
          {operation,events:[]});
    }}};
  if(authority)successor.settlement!.authority={id:'second',async read(id,s){return successor.settlement!.read(id,s)}};
  f.publish([],initial);
  const bind=async()=>(await bindBrowserState('',successor,goal,page,deadline(),target,{...shape,replacing:true}))!;
  return {...f,rows,dispatch,proof,successor,bindNext:bind,live,writes:()=>writes};
}

test('replacement binds the retired reservation, preserves all verified autosaves and survives another restart',async()=>{
  for(const stage of ['empty','retired','cancelled']){
    const f=await replacementFixture(stage,stage==='cancelled');
    const a=await f.bindNext();
    try{
      assert.ok(a.report().predecessor_verified);
      assert.equal(f.writes(),0);
      assert.ok(a.selectTextEdits(stage==='empty'?[0,1]:[1]));
      assert.ok(await a.preflight());
      if(stage==='empty'){
        f.state.live={...f.state.live,v:3,city:'Genoa'};
        assert.ok(await a.advance(0) && await a.preflight());
      }
      assert.ok(await a.advance(stage==='empty'?1:0));
      assert.ok(await a.preflight());
      assert.equal(f.writes(),1);
      f.publish(['accepted','settled'],f.live);
      assert.equal((await a.observer(undefined,()=>true)(request)).status,'pass');
      assert.match(a.settlementReference(true)!,stage==='cancelled'?/^bc5\./:/^bc4\./);
    }finally{a.close();}
    const check=await checkBrowserSettlement('',f.successor,goal,page,deadline(),target,fields,undefined,true);
    assert.ok(check.commit_verified);
    await assert.rejects(f.bindNext());
    assert.equal(f.rows.size,2);
  }
});

test('replacement refuses history rewrites, arbitrary successors, scope changes and invented intermediate states',async()=>{
  for(const fault of ['pending','confirmed','wrong-goal','key','old-plan','missing','record','bad-event','empty','alias',
    'future','wrong-state','checkpoint','cancel','authority','extra','confirmed-claim','no-replace','old-revision','splice']){
    const f=await replacementFixture(fault==='pending'||fault==='confirmed'?fault:'retired',fault==='authority');
    const j=f.successor.settlement!;
    const plan=JSON.parse(f.successor.plan);
    const row=[...f.rows.values()][0];
    if(fault==='wrong-goal')plan.goal+='!';
    if(fault==='key')j.key=randomBytes(32);
    if(fault==='old-plan')j.predecessor!.plan+=' ';
    if(fault==='missing')j.predecessor=undefined;
    if(fault==='record')f.proof.initial={...f.initial,memo:'changed'};
    if(fault==='bad-event')f.proof.events=['accepted','retired'];
    if(fault==='empty')f.proof.events=[];
    if(fault==='alias')plan.replaces=plan.commit.operation;
    if(fault==='future')f.proof.successor='future-operation-123';
    if(fault==='wrong-state')f.state.live={...f.state.live,memo:'changed'};
    if(fault==='checkpoint')f.proof.checkpoint=f.initial;
    if(fault==='cancel')f.proof.events=['accepted','cancelled','retired'];
    if(fault==='authority')j.authority!.read=async()=>JSON.stringify({...f.proof,successor:'wrong'});
    if(fault==='extra')f.proof.unknown=0;
    if(fault==='confirmed-claim')row.mark='1'.repeat(64);
    if(fault==='no-replace')j.witness!.dispatch!.replace=undefined;
    if(fault==='old-revision')plan.revision.value++;
    if(fault==='splice')row.reference=row.reference.slice(0,-1)+(row.reference.endsWith('a')?'b':'a');
    f.successor.plan=JSON.stringify(plan);
    await assert.rejects(f.bindNext(),Error,fault);
    assert.equal(f.writes(),0);
  }
});

test('changed retirement proof, competing writer or lost transaction response never enables a second dispatch',async()=>{
  for(const fault of ['before','during','compete','loss','removed']){
    const f=await replacementFixture();
    const replace=f.dispatch.replace;
    f.dispatch.replace=async(...args)=>{
      if(fault==='compete')f.rows.get(args[0].id)!.mark='a'.repeat(64);
      const ok=await replace(...args);
      if(fault==='loss')throw Error('ambiguous');
      if(fault==='during')f.proof.events=[];
      if(fault==='removed')f.rows.delete(args[0].id);
      return ok;
    };
    const a=await f.bindNext();
    try{
      assert.ok(a.selectTextEdits([1]));
      if(fault==='before')f.proof.events=[];
      assert.equal(await a.preflight(),false,fault);
      assert.ok(!a.fresh());
      assert.ok(!await a.preflight());
      assert.equal(f.writes(),Number(['loss','during','removed'].includes(fault)));
    }finally{a.close();}
    await assert.rejects(f.bindNext());
  }
});

test('ordinary execute, dry run, missing consent or a caller-supplied predecessor cannot request replacement',async()=>{
  const f=await replacementFixture();
  let browser=0;
  for(const [dryRun,mode,extra] of [[false,'execute',{}],[true,'replace_commit',{}],
      [false,'replace_commit',{settlement_ref:'fake'}],[false,'replace_commit',{operation:'arbitrary'}],
      [false,'replace_commit',{success_criteria:['x']}]] as const){
    const tool=createAutonomousRunTool({...config,dryRun},{browserStateSource:f.successor,
      webBrowserDriver:{endpoint:config.autonomyBrowserEndpoint,targetId:config.autonomyBrowserTargetId,
        expectedPageUrl:page,fetch:async()=>{browser++;throw Error()}}});
    assert.equal(JSON.parse(await tool.execute({goal,browser_goal:mode,...extra})).status,'FAILED');
  }
  assert.equal(browser,0);
  assert.equal(f.writes(),0);
});

test('SQLite successor reservation is all-or-nothing when either row conflicts',
  {skip:Number(process.versions.node.split('.')[0])<24},async()=>{
    const {DatabaseSync}=await import('node:sqlite');
    const dir=mkdtempSync(join(tmpdir(),'dsh-link-'));
    const db=new DatabaseSync(join(dir,'test.sqlite'));
    try{
      const w=createSqliteDispatchWitness(db).dispatch!;
      const s=new AbortController().signal;
      const id='1'.repeat(64),mark='2'.repeat(64),retired='3'.repeat(64),next='4'.repeat(64);
      const ref='bd4.'+Date.now()+'.'+id+'.'+mark;
      const row={id,mark,retired,reference:ref};
      assert.ok(await w.claim(id,mark,ref,s));
      assert.ok(await w.claim(next,mark,ref,s));
      assert.ok(!await w.replace!(row,next,mark,ref,s));
      assert.equal((await w.lookup(id,s))!.mark,mark);
      const unused='5'.repeat(64);
      assert.ok(!await w.replace!({...row,mark:next},unused,mark,ref,s));
      assert.equal(await w.lookup(unused,s),null);
      assert.ok(await w.replace!(row,unused,mark,ref,s));
      assert.equal((await w.lookup(id,s))!.mark,retired);
      assert.ok(!await w.replace!(row,'6'.repeat(64),mark,ref,s));
    }finally{db.close();rmSync(dir,{recursive:true,force:true});}
  });
