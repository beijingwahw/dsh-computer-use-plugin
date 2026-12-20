import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { parseStateDocument, projectState, projectSavedFields, STATE_BYTES } from '../src/autonomy/stateDelta.ts';
import { bindBrowserState, type BrowserStateSource } from '../src/autonomy/browserState.ts';
import { createBrowserGoal, parseBrowserGoal } from '../src/autonomy/browserGoal.ts';
import type { PreparedBrowserClick } from '../src/autonomy/browserTarget.ts';
import type { PolicyContext } from '../src/autonomy/policyEngine.ts';
import { createAutonomousRunTool } from '../src/tools/autonomousRun.ts';
import type { Config } from '../src/config.ts';

const page = 'https://example.invalid/settings';
const goal = 'Click button "Save"';
const criterion = 'CLICK WEB BUTTON: "Save"';
const encode = JSON.stringify;
const initial = { item: { id: 'private-key', saved: false }, revision: 2, other: [1,null,'保留'] };
const original = encode(initial);
const expected = encode({...initial, item: {...initial.item,saved:true}, revision:3});
const edits = [
  { pointer:'/item/id', before:'private-key', after:'private-key' },
  { pointer:'/item/saved', before:false, after:true },
  { pointer:'/revision', before:2, after:3 },
];
const spec = { version:1, goal, pageUrl:page, changes:edits };
const plan = encode(spec);
const deadline = () => performance.now()+10_000;
const req = () => ({goal,successCriteria:[criterion],specRevision:null,observedAt:Date.now()});
function fixture() {
  const data = { text:original, calls:0 };
  const source: BrowserStateSource = {
    plan,
    async read(signal) { data.calls++; signal.throwIfAborted(); return data.text; },
  };
  const bind = (key?: string) => bindBrowserState('', source, goal, page, deadline(), key).then(g=>g!);
  return { data, source, bind };
}

test('state equality binds the whole document, order-insensitive objects and ordered arrays', () => {
  const snapshot = projectState(original, edits);
  assert.equal(snapshot.fields,2);
  assert.equal(snapshot.compare(original),'baseline');
  assert.equal(snapshot.compare(expected),'expected');
  assert.equal(snapshot.compare(encode({other:initial.other,revision:3,item:{saved:true,id:'private-key'}})),'expected');
  for (const extra of [{other:[1,'保留',null]}, {extra:true},{revision:'3'}, {revision:4}, {item:{saved:1,id:'private-key'}}]) {
    assert.equal(snapshot.compare(encode({...JSON.parse(expected),...extra})),'conflict');
  }
  assert.ok(!encode(snapshot).includes('private-key'));
});

test('typed JSON pointer edits support explicit add, deletion, array replacement and escaped names', () => {
  const snapshot = projectState('{"a/b":{"~z":[null]},"gone":0}',[
    {pointer:'/a~1b/~0z/0',before:null,after:true},
    {pointer:'/empty',after:null},
    {pointer:'/gone',before:0},
  ]);
  assert.equal(snapshot.compare('{"empty":null,"a/b":{"~z":[true]}}'),'expected');
  assert.equal(snapshot.compare('{"a/b":{"~z":[true]}}'),'conflict');
  assert.equal(snapshot.fields,3);
});

test('ambiguous serialized values, duplicate names, numeric rounding, invalid Unicode and resource excess fail closed', () => {
  for (const bad of [null,1,'','null','[]','{"a":1,"a":2}','{"x":{"a":0,"\\u0061":1}}',
    '{"a":{"b":3},"a":{}}','{"x":-0}','{"x":9007199254740992}','{"x":1.0000000000000000001}',
    '{"x":0e0}','{"x":1e+40}','{"x":"\\uD800"}','{"\\uDFFF":1}',
    encode({d:'x'.repeat(STATE_BYTES)}),encode({d:'字'.repeat(90_000)}),encode({k:new Array(16_384).fill(1)}),
    '{"k":'+'['.repeat(33)+'0'+']'.repeat(33)+'}']) assert.throws(()=>parseStateDocument(bad), /Invalid state document/);
  const strings = { 'a:b': 'quoted ": , \\\\ 2e10 1.4', x:[true,false,null,'😀'] };
  assert.deepEqual(parseStateDocument(encode(strings)),strings);
});

test('reversed, weak, overlapping, absent and inherited fields cannot authorize mutation', () => {
  const v = edits[2];
  for (const changes of [[],[{}], [edits[0]], [v,v], [v,{...v,pointer:'/revision/child'}], [v,edits[0],edits[0]],
    [{...v,before:'2'}],[{...v,extra:1}],[{...v,after:{}}],[{...v,pointer:''}],
    [{pointer:'/other/01',before:null,after:1}], [{pointer:'/other/0',before:1}],[{pointer:'/other/length',after:1}],
    [{pointer:'/other/3',after:'new'}],[{pointer:'/item',after:true}], [{pointer:'/missing/child',after:3}],
    [{pointer:'/bad~5',after:2}], [{pointer:'/__proto__/p',after:'x'}], [{pointer:'/constructor',after:1}],
    [{pointer:'/z',before:null}], [{pointer:'/other/2',after:'gone'}],new Array(65).fill(v)]) {
    assert.throws(()=>projectState(original, changes));
  }
  assert.throws(()=>projectState(expected,edits));
  assert.throws(()=>projectState(encode({...initial, item:{id:'another',saved:false}}),edits));
});

test('state sources must match the exact host page, goal and shape without revealing fields', async () => {
  const {source,data} = fixture();
  assert.equal(await bindBrowserState('',undefined,goal,page,deadline()),undefined);
  for (const bad of [{...spec,version:2},{...spec,pageUrl:page+'#changed'},{...spec,goal:goal+'.'},
    {...spec,stateFile:'/tmp/other'},{...spec,extra:1},{...spec,changes:[]},{...spec,changes:[edits[0]]}]) {
    await assert.rejects(bindBrowserState('',{...source,plan:encode(bad)},goal,page,deadline()), /binding unavailable/);
  }
  for (const path of [null,'relative','\\\\server\\dir','//server/dir',' ']) {
    await assert.rejects(bindBrowserState(path,undefined,goal,page,deadline()));
  }
  for (const raw of [expected,'malformed',encode({private:true})]) {
    data.text=raw;
    await assert.rejects(bindBrowserState('',source,goal,page,deadline()),/^Error: Browser state binding unavailable$/);
  }
  await assert.rejects(bindBrowserState('',source,goal,page,performance.now()-1));
});

test('the same page or data source cannot have two active writers, including pending reads', async () => {
  const {source,bind,data} = fixture();
  const first = bind('page');
  await assert.rejects(bind('page2'));
  await assert.rejects(fixture().bind('page'));
  const current=await first;
  current.close();
  const second=await bind('page');
  current.close();
  await assert.rejects(bind('page'));
  second.close();
  data.text=expected;
  await assert.rejects(bind('page'));
  data.text=original;
  const third=await bindBrowserState('',source,goal,page,deadline(),'page');
  third!.close();
});

test('dual read requires equal plans, equal initial snapshots and a stable result on both sources', async t => {
  const dir=mkdtempSync(join(tmpdir(),'dsh-state-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const stateFile=join(dir,'state.json'), path=join(dir,'plan.json');
  const {source,data}=fixture();
  const bind=()=>bindBrowserState(path,source,goal,page,deadline(),'page').then(r=>r!);
  writeFileSync(path,encode({...spec,stateFile}));
  writeFileSync(stateFile,original);
  const changedPlan={...spec,changes:edits.slice(1)};
  await assert.rejects(bindBrowserState(path,{...source,plan:encode(changedPlan)},goal,page,deadline()));
  data.text=expected;
  await assert.rejects(bind());
  data.text=original;
  const paired=await bind();
  await assert.rejects(bindBrowserState(path,undefined,goal,page,deadline(),'other-page'));
  assert.equal(await paired.preflight(),true);
  data.text=expected;
  writeFileSync(stateFile,expected);
  assert.equal(await paired.reconcile(),'matched');
  assert.equal(paired.report().source,'host_and_file');
  writeFileSync(stateFile,original);
  assert.equal(await paired.reconcile(),'reverted');
  paired.close();
  data.text=original;
  const changed=await bind();
  writeFileSync(path,'{}');
  assert.equal(await changed.preflight(),false);
  assert.equal(changed.report().status,'unavailable');
  changed.close();
});

test('replaced snapshot providers, late unrelated changes and missing channels veto preflight', async () => {
  for (const mode of ['plan','read','source','changed','closed']) {
    const {source,data,bind}=fixture();
    const state=await bind();
    assert.equal(state.fresh(),false);
    state.close();
    const next=await bind();
    assert.ok(await next.preflight());
    assert.equal(next.fresh(),true);
    if (mode==='plan') source.plan=encode({...spec,goal:'other'});
    if (mode==='source') source.read=async()=>original;
    if (mode==='read') data.text='not-json';
    if (mode==='changed') data.text=expected;
    if (mode==='closed') next.close();
    assert.equal(await next.preflight(),false);
    assert.equal(next.fresh(),false);
    assert.ok(!encode(next.report()).includes('private-key'));
    next.close();
  }
});

test('reconciliation rejects collateral changes, partial writes, and transient matches', async () => {
  for (const [raw,verdict] of [[encode({...initial,revision:3}),'conflict'],
    [encode({...JSON.parse(expected),other:[1]}),'conflict'],['{"incomplete"','unavailable']] as const) {
    const {data,bind}=fixture();
    const state=await bind();
    data.text=raw;
    assert.equal(await state.reconcile(),verdict);
    data.text=expected;
    assert.equal(await state.reconcile(),verdict);
  }
  let index=0;
  const sequence = [original,expected,original,expected];
  const state = await bindBrowserState('',{plan,async read(){return sequence[index++];}},goal,page,deadline());
  assert.equal(await state!.reconcile(),'reverted');
  assert.equal(index,3);
});

test('delayed writes need multiple observations, additional final-state vetoes remain authoritative', async () => {
  for (const veto of ['fail','pass','reverted'] as const) {
    const {bind,data,source}=fixture();
    const read = source.read;
    source.read = async signal => {
      const sample = await read(signal);
      // First read establishes the baseline. Keep the first post-click read
      // unchanged, then publish the new state before the next read.
      if (data.calls === 2) data.text=expected;
      return sample;
    };
    const state=await bind();
    let called=0;
    const observer = state.observer(async request=>{
      assert.equal(request.goal,goal);
      called++;
      if (veto==='reverted') data.text=original;
      return {status:veto==='fail'?'fail':'pass',evidence:'additional check'};
    },r=>r.goal===goal);
    assert.equal((await observer({...req(),goal:'other'})).status,'error');
    const result=observer(req());
    assert.equal((await result).status,veto==='pass'?'pass':'fail');
    assert.equal(called,1);
    assert.ok(data.calls>=5);
    assert.equal(state.report().status,veto==='reverted'?'reverted':'matched');
    state.close();
    assert.equal((await observer(req())).status,'error');
  }
});

test('abort a stalled host sample within the task budget and free its reservation',async()=>{
  let aborted=false;
  const source: BrowserStateSource={plan,read(signal) {
    return new Promise((_resolve,reject)=>{
      signal.addEventListener('abort',()=>{aborted=true;reject(new Error('private-key'));});
    });
  }};
  await assert.rejects(bindBrowserState('',source,goal,page,performance.now()+100,'slow'),/binding unavailable/);
  assert.equal(aborted,true);
  const {bind}=fixture();
  (await bind('slow')).close();
});

test('host comparison after lost reply cannot authorize completion or retry', async () => {
  const {data,bind}=fixture();
  const guard=await bind();
  let dispatched=0;
  const prepared: PreparedBrowserClick={
    proof:{kind:'button',x:.1,y:.1,w:.2,h:.15},
    async activate(before,validate) {
      assert.ok(await validate!());
      before();
      dispatched++;
      data.text=expected;
      return 'uncertain';
    },
    async capture(){return Buffer.alloc(1);}, async release(){},
  };
  const browser=createBrowserGoal(goal,{role:'button',label:'Save'},prepared,deadline(),guard);
  await browser.decide({snapshot:{width:400,height:220,popups:[]},history:[],spec:req()} as unknown as PolicyContext);
  assert.equal(await browser.activate(()=>{}),'uncertain');
  assert.equal(browser.report().state_transition?.status,'matched');
  assert.equal(browser.report(true).downstream_verified,false);
  assert.equal(browser.proves(criterion),false);
  assert.equal(await browser.activate(()=>{}),'refused');
  assert.equal(dispatched,1);
});

const saveGoal='Fill "City" with "Genoa" and select "Team" options "West" + "East" and press "Apply", then verify status "Saved", then verify saved fields.';
const savedFields=parseBrowserGoal(saveGoal)!.text!.fields;
const row={key:'key-hidden',version:4,data:{city:'',team:[]},unrelated:[1,2,3]};
const formSpec={
  version:4,goal:saveGoal,pageUrl:page,record:{pointer:'/key',value:row.key},revision:{pointer:'/version',value:4},
  fields:[{label:'City',kind:'textbox',pointer:'/data/city',timing:'edit'},
          {label:'Team',kind:'multiselect',pointer:'/data/team',timing:'submit'}],
};
const during={...row,version:5,data:{...row.data,city:'Genoa'}};
const after={...during,version:6,data:{city:'Genoa',team:['West','East']}};
const savedShape={textFields:2,fields:savedFields,verifySaved:true} as const;

test('saved fields are explicit, bilingual, and cannot be downgraded to a visible status',async()=>{
  const parsed=parseBrowserGoal(saveGoal)!;
  assert.ok(parsed.verifySaved);
  assert.equal(parsed.expectedStatus,'Saved');
  assert.equal(parseBrowserGoal('在「团队」中多选「红区」、「蓝区」，然后点击「保存」按钮，然后核对已保存字段。')?.verifySaved,true);
  assert.equal(parseBrowserGoal('Fill "City" with "Genoa" and press "Apply", then verify saved fields.')?.verifySaved,true);
  for(const prefix of ['Click button "Save"','Select radio "Yes" and press "Apply"','Press Submit','Fill "City" with "Genoa"'])
    assert.equal(parseBrowserGoal(prefix+', then verify saved fields.'),null,prefix);
  let sockets=0;
  for(const source of [undefined,{plan:encode({...spec,goal:saveGoal}),async read(){return original;}},
    {plan:encode({...formSpec,fields:[formSpec.fields[1]]}),async read(){return encode(row);}}]){
    const tool=createAutonomousRunTool({autonomyEnabled:true,autonomyTimeBudgetSec:10,autonomyMaxSteps:5,
      autonomyBrowserText:true,autonomyBrowserFields:true,autonomyBrowserMultiSelect:true} as Config,{
      browserStateSource:source,
      webBrowserDriver:{endpoint:'http://127.0.0.1:1111',targetId:'test',expectedPageUrl:page,
        fetch:async()=>{sockets++;throw Error('unexpected');}},
    });
    for(const browser_goal of ['preview','execute']){
      const reply=await tool.execute({goal:saveGoal,browser_goal,plan:formSpec,autonomyBrowserStatePath:'untrusted'});
      assert.equal(JSON.parse(reply).status,'FAILED');
      assert.doesNotMatch(reply,/Genoa|key-hidden|West|East|untrusted/);
    }
  }
  assert.equal(sockets,0);
});

test('saved projection checks every member, unknown fields and exact versions without sorting unrelated arrays',()=>{
  const {steps,writes,sets,autosaves}=projectSavedFields(encode(row),formSpec,savedFields);
  assert.deepEqual(writes,[true,true]);
  assert.equal(sets,1); assert.equal(autosaves,1);
  assert.deepEqual(steps.map(s=>s.fields),[2,0,2]);
  const [edit,preserve,submit]=steps;
  assert.equal(edit.compare(encode(during)),'expected');
  assert.equal(preserve.compare(encode(during)),'baseline');
  assert.equal(preserve.compare(encode(after)),'conflict');
  assert.equal(submit.compare(encode(during)),'baseline');
  for(const team of [['West','East'],['East','West']])
    assert.equal(submit.compare(encode({...after,data:{...after.data,team}})),'expected');
  for(const team of ['West','West,East',null,[],['East'],['East','West','West'],['East','west'],['West','East',null],['West','East','South']])
    assert.equal(submit.compare(encode({...after,data:{...after.data,team}})),'conflict');
  for(const error of [{key:'different'},{other:true},{unrelated:[2,1,3]},{version:7},{version:5},{data:{team:['East','West']}}])
    assert.equal(submit.compare(encode({...after,...error})),'conflict');
  assert.throws(()=>projectState(encode(row),[{pointer:'/data/team',before:[],after:['East','West']}]));
});

test('saved field addresses and timing are host-only, disjoint and complete, including escaped aliases',()=>{
  const [city,team]=formSpec.fields;
  for(const bad of [{record:{pointer:'/key',value:'different'}},{revision:{pointer:'/version',value:5}},
    {revision:{pointer:'/version',value:4,next:10}},{fields:[team,city]},{fields:[city]},{fields:[city,team,team]},
    ...['/data/city','/key','/version','/data','/data/city/0','/data/missing','/constructor','/data/team/0'].map(pointer=>({fields:[city,{...team,pointer}]})),
    ...[{label:'Other'},{kind:'select'},{timing:'later'},{after:['East']}].map(edit=>({fields:[city,{...team,...edit}]}))])
    assert.throws(()=>projectSavedFields(encode(row),{...formSpec,...bad},savedFields));
  for(const team of [null,['West'],['West','West'],['West','East','Extra'],['west','east']])
    assert.throws(()=>projectSavedFields(encode({...row,data:{city:'',team}}),formSpec,savedFields));
  const value=Number.MAX_SAFE_INTEGER;
  assert.throws(()=>projectSavedFields(encode({...row,version:value}),{...formSpec,revision:{pointer:'/version',value}},savedFields));
  const escaped=projectSavedFields(encode({...row,'a/b':{'~':[[]]}}),{...formSpec,
    fields:[city,{...team,pointer:'/a~1b/~0/0'}]},savedFields);
  assert.equal(escaped.steps[2].compare(encode({...during,version:6,'a/b':{'~':[['East','West']]}})),'expected');
});

test('v4 rejects unsupported hold times and does not report success after a delayed rollback',async()=>{
  let live=encode({...after,version:4});
  const source={plan:encode({...formSpec,settleMs:500}),async read(){return live;}};
  for(const settleMs of [0,149,1501,'500',null,150.5])
    await assert.rejects(bindBrowserState('',{...source,plan:encode({...formSpec,settleMs})},saveGoal,page,deadline(),undefined,savedShape));
  const state=(await bindBrowserState('',source,saveGoal,page,deadline(),undefined,savedShape))!;
  assert.ok(state.selectTextEdits([]));
  assert.ok(await state.preflight());
  live=encode({...after,version:5});
  const timer=setTimeout(()=>{live=encode({...after,version:4});},270);
  try{
    assert.equal((await state.observer(undefined,()=>true)(req())).status,'fail');
    assert.equal(state.report().status,'reverted');
    assert.equal(state.report().sample_span_ms,undefined);
  }finally{clearTimeout(timer);state.close();}
});

test('v4 binds preserved controls and requires a new final version even when no edit is needed',async()=>{
  let live=encode({...after,version:4});
  const source={plan:encode(formSpec),async read(){return live;}};
  const state=(await bindBrowserState('',source,saveGoal,page,deadline(),undefined,savedShape))!;
  assert.ok(state.bindsSavedFields(saveGoal,savedFields));
  assert.ok(!state.bindsSavedFields(saveGoal+'!',savedFields));
  assert.ok(!state.bindsSavedFields(saveGoal,[savedFields[1],savedFields[0]]));
  assert.equal(state.selectTextEdits([0,1]),false);
  assert.equal(state.selectTextEdits([]),true);
  assert.deepEqual(state.report().step_indices,[2]);
  assert.ok(await state.preflight());
  live=encode({...after,version:5});
  const result=await state.observer(undefined,()=>true)(req());
  assert.equal(result.status,'pass');
  assert.equal(state.report().changed_fields,1);
  assert.ok(state.report().sample_span_ms!>=500);
  assert.doesNotMatch(encode(state.report()),/West|East|key-hidden|Genoa|data|pointer/);
  state.close();
  assert.ok(!state.bindsSavedFields(saveGoal,savedFields));
  for(const invalid of [undefined,1,{textFields:2},{textFields:2,review:true}, {...savedShape,textFields:1}])
    await assert.rejects(bindBrowserState('',source,saveGoal,page,deadline(),undefined,invalid));
});

test('v4 never credits a scalar autosave or a reverted set and respects an independent final veto',async()=>{
  for(const mode of ['wrong','revert','veto','success']){
    let live=encode(row);
    const source={plan:encode(formSpec),async read(){return live;}};
    const state=(await bindBrowserState('',source,saveGoal,page,deadline(),undefined,savedShape))!;
    try{
      assert.ok(state.selectTextEdits([0,1]));
      assert.ok(await state.preflight());
      live=encode(mode==='wrong'?{...during,data:{city:'Genoa',team:'East'}}:during);
      assert.equal(await state.advance(0),mode!=='wrong');
      if(mode==='wrong'){assert.equal(state.report().status,'conflict');continue;}
      assert.ok(await state.preflight());
      assert.ok(await state.advance(1));
      assert.ok(await state.preflight());
      live=encode(after);
      const verdict=await state.observer(async()=>{
        if(mode==='revert')live=encode(during);
        return {status:mode==='veto'?'fail':'pass',evidence:'prior observer'};
      },()=>true)(req());
      assert.equal(verdict.status,mode==='success'?'pass':'fail');
      assert.equal(state.report().status,mode==='revert'?'reverted':'matched');
    }finally{state.close();}
  }
});

test('only a fresh operation can bind a committed-fields request, with no silent fallback',async()=>{
  const explicit=saveGoal.replace('saved fields','committed fields');
  assert.equal(parseBrowserGoal(explicit)?.verifySaved,'commit');
  assert.equal(parseBrowserGoal('在「团队」中多选「甲」、「乙」，然后点击「保存」按钮，然后核对提交凭据。')?.verifySaved,'commit');
  const op='synthetic-commit-37';
  const ticket={pointer:'/result',operation:op};
  const snapshot={...row,result:{operation:op,phase:'reserved'}};
  const shape={...savedShape,verifySaved:'commit' as const};
  const bind=(commit:unknown,doc:unknown=snapshot)=>bindBrowserState('',{
    plan:encode({...formSpec,goal:explicit,commit}),async read(){return encode(doc);}},
    explicit,page,deadline(),undefined,shape);
  for(const bad of [undefined,null,[],{...ticket,pointer:'/data'},{...ticket,pointer:'/version'},
    {...ticket,operation:'other-operation-37'},{...ticket,operation:'tiny'},{...ticket,phase:'committed'}])
    await assert.rejects(bind(bad));
  for(const phase of ['pending','committed','failed','aborted'])
    await assert.rejects(bind(ticket,{...snapshot,result:{operation:op,phase}}));
  const state=(await bind(ticket))!;
  assert.equal(state.bindsSavedFields(explicit,savedFields,true),true);
  assert.equal(state.report().operation_bound,true);
  assert.ok(!encode(state.report()).includes(op));
  state.close();
});

test('operation evidence rejects rollback, spliced data and another writer even on the same record and revision',async()=>{
  const operation='synthetic-operation-1';
  const goal=saveGoal.replace('saved fields','committed fields');
  const plan=encode({...formSpec,goal,settleMs:150,commit:{pointer:'/txn',operation}});
  const snapshot=(phase:string,op=operation)=>({...after,version:phase==='reserved'?4:5,txn:{operation:op,phase}});
  for(const mode of ['rollback','settle','foreign','mixed','aborted','direct','reopened']){
    let sequence=[snapshot('reserved')];
    const state=(await bindBrowserState('',{plan,async read(){
      return encode(sequence.length>1?sequence.shift():sequence[0]);
    }},goal,page,deadline(),undefined,{...savedShape,verifySaved:'commit'}))!;
    assert.ok(state.selectTextEdits([]));
    assert.ok(await state.preflight());
    const finish=snapshot('committed');
    sequence=[snapshot('pending'),mode==='rollback'?snapshot('reserved'):
      mode==='foreign'?snapshot('committed',operation+'-2'):mode==='aborted'?snapshot('aborted'):finish];
    if(mode==='direct')sequence=[finish];
    if(mode==='mixed')sequence[0].data={...after.data,team:['East']};
    if(mode==='reopened')sequence.push(snapshot('pending'));
    try{
      const verdict=await state.observer(undefined,()=>true)(req());
      const ok=mode==='settle'||mode==='direct';
      assert.equal(verdict.status,ok?'pass':'fail',mode);
      assert.equal(state.report().status,ok?'matched':
        mode==='reopened'||mode==='rollback'?'reverted':'conflict',mode);
      assert.equal(state.report().provisional_seen,mode!=='mixed' && mode!=='direct');
      assert.doesNotMatch(encode([state.report(),verdict]),/synthetic|West|East|Genoa|txn/);
    }finally{state.close();}
  }
});

test('reject a stale host plan before opening the browser, with no content in the error', async () => {
  const {data,source}=fixture();
  data.text=expected;
  let sockets=0;
  const tool=createAutonomousRunTool({
    autonomyEnabled:true,autonomyTimeBudgetSec:15,autonomyMaxSteps:3,
  } as Config,{
    webBrowserDriver:{
      endpoint:'http://127.0.0.1:1111',targetId:'example',expectedPageUrl:page,
      fetch:async()=>{sockets++;throw new Error('unexpected');},
    },
    browserStateSource:source,
  }) as unknown as { execute(args:Record<string,unknown>):Promise<string> };
  for (const mode of ['preview','execute']) {
    const reply=await tool.execute({goal,browser_goal:mode,browserStateSource:{plan:'untrusted'}});
    assert.equal(JSON.parse(reply).status,'FAILED');
    assert.equal(reply.includes('private-key'),false);
    assert.equal(reply.includes(page),false);
  }
  assert.equal(sockets,0);
});
