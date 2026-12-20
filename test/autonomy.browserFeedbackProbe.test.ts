import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Script} from 'node:vm';
import {feedbackNodeBatch,finishFeedbackChecks,observationDelay,sameFeedbackHandlers,sameFeedbackNode,sameFeedbackNodes,sameFeedbackWindow} from '../src/autonomy/browserFeedbackProbe.ts';

test('one isolated read checks all slots including repeated handles and changed middle nodes',()=>{
  const same=new Script('('+sameFeedbackNodes+')').runInNewContext();
  const doc={},first={},label={},nodes=[first,label];
  const lookup={plannedNode:(i:number)=>i<0?doc:nodes[i]};
  const args=[-2,doc,0,first,1,label,-3,doc];
  assert.equal(same.call(lookup,...args),true);
  assert.equal(same.call(lookup,...Array(32).fill([1,label]).flat()),true);
  for(const input of [[],[1],[0,label],[4,undefined],[1,null],['1',label],Array(33).fill([1,label]).flat()])
    assert.equal(same.call(lookup,...input),false);
  nodes[1]={};
  assert.equal(same.call(lookup,...args),false);
  assert.throws(()=>same.call({plannedNode(){throw Error('gone')}},...args));
});

test('slot batches are bounded and isolated by document and observation turn',async()=>{
  const calls:unknown[][]=[];
  let finish!:(value:boolean)=>void;
  const first=new Promise<boolean>(resolve=>{finish=resolve});
  const inspect=feedbackNodeBatch(async args=>{
    calls.push(args);
    if(calls.length===1)return first;
    return false;
  });
  const other=feedbackNodeBatch(async()=>true);
  const pending=Array.from({length:33},(_,i)=>inspect(i,'el'+i));
  assert.equal(await other(0,'el0'),true);
  assert.equal(calls.length,2);
  assert.equal(calls[0].length,64);
  assert.deepEqual(calls[1],[{value:32},{objectId:'el32'}]);
  assert.equal(await pending[32],false);
  assert.equal(await inspect(0,'el0'),false);
  assert.equal(calls.length,3);
  finish(true);
  assert.ok((await Promise.all(pending.slice(0,32))).every(Boolean));
});

test('rejected, malformed or late node evidence never leaves peers waiting or authorizes a retry',async()=>{
  for(const result of [undefined,1,'true',null,false]){
    let count=0;
    const check=feedbackNodeBatch(async()=>{if(++count===1)throw Error('lost');return result});
    for(let i=0;i<2;i++)assert.deepEqual(await Promise.all([check(0,'a'),check(-2,'b')]),[false,false]);
    assert.equal(await check(NaN,'a'),false);
    assert.equal(await check(0,''),false);
    assert.equal(count,2);
  }
});

test('adaptive observation delay is fast for stable pages and bounded during churn',()=>{
  assert.deepEqual([0,1,2,3,99].map(n=>observationDelay(n)),[16,32,64,80,80]);
  assert.deepEqual([0,1,2,3].map(n=>observationDelay(n,40)),[16,32,40,40]);
  assert.deepEqual([0,1,2,3].map(n=>observationDelay(n,55)),[16,32,55,55]);
  assert.equal(observationDelay(-1),16);
});

test('feedback probes check the exact element anew at each slot without text equality',()=>{
  const probe=new Script('('+sameFeedbackNode+')').runInNewContext();
  const target={text:'Canada'};
  const nodes=new Map<number,object>([[-2,{}],[0,{}],[51,target],[100,{text:'Canada'}]]);
  const lookup={plannedNode:(slot:number)=>nodes.get(slot)};
  for(const [slot,node] of nodes)assert.equal(probe.call(lookup,slot,node),true);
  assert.equal(probe.call(lookup,100,target),false);
  nodes.set(51,{...target});
  assert.equal(probe.call(lookup,51,target),false);
  nodes.delete(51);
  assert.equal(probe.call(lookup,51,target),false);
  assert.throws(()=>probe.call({plannedNode(){throw Error('expired')}},51,target),/expired/);
});

test('one listener check rejects any change of identity, even with identical source text',()=>{
  const probe=new Script('('+sameFeedbackHandlers+')').runInNewContext();
  const make=()=>function(){throw Error('must never be invoked')};
  const handlers=Array.from({length:32},make);
  for(const n of [1,2,8,32]){
    const pairs=handlers.slice(0,n).flatMap(f=>[f,f]);
    assert.equal(probe(...pairs),true);
    for(let i=1;i<pairs.length;i+=2){
      const changed=pairs.slice();
      changed[i]=make();
      assert.equal(String(pairs[i]),String(changed[i]));
      assert.equal(probe(...changed),false);
    }
  }
  const [a,b]=handlers;
  assert.equal(probe(a,b,b,a),false);
  for(const args of [[],[a],[a,a,a],[undefined,undefined],[null,null],[{},{}],Array(66).fill(a)])
    assert.equal(probe(...args),false);
});

test('the comparator does not invoke a hostile listener or use page iteration methods',()=>{
  const source=`const probe=(${sameFeedbackHandlers});
    const listener=new Proxy(()=>{}, {get(){throw Error('read')},apply(){throw Error('call')}});
    Array.prototype[Symbol.iterator]=()=>{throw Error('iterated')};
    Array.prototype.every=()=>true;
    Object.is=()=>true;
    [probe(listener,listener),probe(listener,()=>{})].join(',')`;
  assert.equal(new Script(source).runInNewContext(),'true,false');
});

test('parallel window queries require the original receiver even with zero handlers',()=>{
  const same=new Script('('+sameFeedbackWindow+')').runInNewContext();
  const first=Object.create(null),next=Object.create(null);
  const make=()=>()=>{},listener=make();
  assert.equal(same.call(first,first),true);
  assert.equal(same.call(next,first),false);
  assert.equal(same.call(first,first,listener),false);
  assert.equal(same.call(first,first,listener,make()),false);
  assert.equal(same.call(first,first,null,null),false);
  assert.equal(same.call(first,first,...Array(64).fill(listener)),true);
  assert.equal(same.call(next,first,...Array(64).fill(listener)),false);
  assert.equal(same.call(first,first,...Array(66).fill(listener)),false);
  assert.equal(same.call(null,null),false);
  assert.equal(same.call(first),false);
});

test('handler comparisons overlap only the final read and cannot outlive authorization',async()=>{
  const calls:string[]=[];
  let finish!:()=>void;
  const gate=new Promise<void>(done=>{finish=done});
  const result=finishFeedbackChecks([Promise.resolve(async()=>{
    calls.push('compare');
    await gate;
    calls.push('mismatch');
    return false;
  }),Promise.resolve(true)],async()=>{
    calls.push('page');
    finish();
    return true;
  });
  assert.equal(await result,false);
  assert.deepEqual(calls,['compare','page','mismatch']);
  assert.equal(await finishFeedbackChecks([Promise.resolve(async()=>true)],async()=>false),false);
  assert.equal(await finishFeedbackChecks([Promise.resolve(async()=>true)],async()=>true),true);
});

test('each wave rejects lost, skipped or malformed evidence and drains its peers',async()=>{
  let count=0;
  const read=async()=>{count++;return true};
  for(const value of [false,1,null,'ok',{},undefined]){
    assert.equal(await finishFeedbackChecks([Promise.resolve(value as boolean),Promise.resolve(read)],read),false);
  }
  assert.equal(await finishFeedbackChecks([Promise.resolve(read)]),false);
  assert.equal(await finishFeedbackChecks([Promise.reject(Error('detached'))],read),false);
  assert.equal(count,0);
  for(const value of [false,1,null,'ok',{},undefined]){
    assert.equal(await finishFeedbackChecks([Promise.resolve(async()=>value as boolean)],read),false);
  }
  const fail=()=>{throw Error('lost comparison')};
  assert.equal(await finishFeedbackChecks([Promise.resolve(fail),Promise.resolve(read)],read),false);
  assert.equal(count,8);
});
