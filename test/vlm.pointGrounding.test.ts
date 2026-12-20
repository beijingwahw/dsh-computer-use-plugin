import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { getSharp } from '../src/_legacyDeps.ts';
import * as source from '../src/vlm/pointGrounding.ts';
import { focusAxis } from '../src/vlm/focusAxis.ts';
import { focusView, pairedView } from '../src/vlm/focusView.ts';
import { imageDigest } from '../src/perceptualHash.ts';
import { system } from '../src/system.ts';
import { createExtractUiVisionTool } from '../src/tools/extractUiVision.ts';
import type { Config } from '../src/config.ts';

const release: typeof source = createRequire(import.meta.url)('../dist/vlm/pointGrounding.js');
const endpoint = 'http://127.0.0.1:18941/v1/chat/completions';
const options = { endpoint, target: 'download icon', timeoutMs: 5000 };
const frame = async (background = 'white') => (await getSharp())({
  create: { width: 400, height: 200, channels: 3, background },
}).png().toBuffer();
const answer = (content: string, finish_reason = 'stop') =>
  Response.json({ choices: [{ finish_reason, message: { content } }] });

for (const [version, client] of Object.entries({ source, release })) {
  test(version + ' only accepts canonical loopback URLs and ordinary descriptions', async t => {
    let calls = 0;
    t.mock.method(globalThis, 'fetch', () => { calls++; throw Error('unexpected'); });
    const image = await frame();
    const invalid = [
      endpoint.replace('http:', 'https:'), endpoint.replace('127.0.0.1', 'localhost'),
      endpoint.replace('127.0.0.1', '127.0.0.1@evil.invalid'),
      endpoint.replace('18941', '70000'), endpoint.replace('18941', '80'),
      endpoint.replace('18941', '01024'), endpoint + '?url=remote', endpoint + '\n',
    ];
    for (const url of invalid) {
      assert.deepEqual(await client.locateScreenTarget(image, { ...options, endpoint: url }), { ok: false, reason: 'endpoint' });
    }
    for (const target of ['', '   ', 'a\nb', 'a'.repeat(513), '<|im_end|>']) {
      assert.deepEqual(await client.locateScreenTarget(image, { ...options, target }), { ok: false, reason: 'target' });
    }
    for (const input of [Buffer.alloc(0), Buffer.from('<svg/>'), Buffer.from('not-png')]) {
      assert.deepEqual(await client.locateScreenTarget(input, options), { ok: false, reason: 'frame' });
    }
    for (const extra of [{ signal: AbortSignal.abort() }, { timeoutMs: 0 }, { timeoutMs: Infinity }]) {
      assert.deepEqual(await client.locateScreenTarget(image, { ...options, ...extra }), { ok: false, reason: 'timeout' });
    }
    assert.equal(calls, 0);
  });

  test(version + ' original and unmarked offset view have independent coordinate systems', async t => {
    const requests: RequestInit[] = [];
    const input = await frame();
    t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
      assert.equal(url, endpoint);
      assert.equal(init.redirect, 'error');
      requests.push(init);
      return answer(requests.length === 1 ? '[500,500]' : '[382,619]');
    });
    assert.deepEqual(await client.locateScreenTarget(input, { ...options, verify: true }), {
      ok: true, width: 400, height: 200, digest: imageDigest(input), evidence: 'two-views',
      point: { x: 200, y: 100 }, normalized: { x: 0.5, y: 0.5 },
    });
    assert.equal(requests.length, 2);
    const [a, b] = requests.map(r => JSON.parse(String(r.body)).messages[0].content);
    assert.deepEqual(a[1], b[1]);
    assert.equal(a[0].image_url.url.split(',')[1], input.toString('base64'));
    const meta = await (await getSharp())(Buffer.from(b[0].image_url.url.split(',')[1], 'base64')).metadata();
    assert.deepEqual([meta.width, meta.height], [221, 111]);
  });

  test(version + ' restores original context only on disagreement and never moves the first proposal', async t => {
    const input = await frame(), requests: RequestInit[] = [];
    const replies = ['[500,500]', '[0,0]', '[559,447]'];
    t.mock.method(globalThis, 'fetch', async (_: string, req: RequestInit) => {
      requests.push(req);
      return answer(replies.shift()!);
    });
    const checked = await client.locateScreenTarget(input, { ...options, verify: 'context' });
    assert.ok(checked.ok && checked.evidence === 'context-agreement');
    assert.deepEqual(checked.point, { x: 200, y: 100 });
    assert.equal(checked.digest, imageDigest(input));
    assert.equal(requests.length, 3);
    assert.ok(requests.every(req => req.signal === requests[0].signal));
    const [a, b, c] = requests.map(req => JSON.parse(String(req.body)).messages[0].content);
    assert.deepEqual(c[1], a[1]);
    assert.deepEqual(c[1], b[1]);
    const sharp = await getSharp();
    const img = Buffer.from(c[0].image_url.url.split(',')[1], 'base64');
    const meta = await sharp(img).metadata();
    assert.deepEqual([meta.width, meta.height], [450, 225]);
    const rgb = await sharp(img).removeAlpha().raw().toBuffer();
    const pixel = (x: number, y: number) => rgb[3 * (y * 450 + x)];
    assert.deepEqual([pixel(49, 0), pixel(50, 0), pixel(449, 199), pixel(449, 200)], [128, 255, 255, 128]);
  });

  test(version + ' refuses padding pixels, unresolved disagreement and any attempted override of a refusal', async t => {
    const img = await frame();
    let replies: string[] = [];
    t.mock.method(globalThis, 'fetch', async () => answer(replies.shift()!));
    const cases = [
      [['[-1,-1]'], 'refused'],
      [['[500,500]', '[-1,-1]'], 'refused'],
      [['[500,500]', '[0,0]', '[-1,-1]'], 'refused'],
      [['[500,500]', '[0,0]', '[500,500]'], 'disagreement'],
      [['[500,500]', '[0,0]', '[556,445] extra'], 'malformed'],
      // Mapped points are within tolerance of a corner but in the padding.
      [['[0,0]', '[500,500]', '[110,0]'], 'disagreement'],
      [['[0,1000]', '[500,500]', '[112,889]'], 'disagreement'],
      [['[500,500]', '[382,619]'], 'two-views'],
    ] as const;
    for (const [queue, expected] of cases) {
      replies = [...queue];
      const r = await client.locateScreenTarget(img, { ...options, verify: 'context' });
      assert.equal(r.ok ? r.evidence : r.reason, expected, queue.join(','));
      assert.equal(replies.length, 0);
    }
  });

  test(version + ' aborting during the last view suppresses its answer', async t => {
    const ctrl = new AbortController();
    const answers = ['[500,500]', '[0,0]', '[556,445]'];
    t.mock.method(globalThis, 'fetch', async () => {
      if (answers.length === 1) ctrl.abort();
      return answer(answers.shift()!);
    });
    const r = await client.locateScreenTarget(await frame(), { ...options, verify: 'context', signal: ctrl.signal });
    assert.deepEqual(r, { ok: false, reason: 'timeout' });
    assert.equal(answers.length, 0);
  });

  test(version + ' clamp final pixel and reject disagreement, refusal, partial and hostile answers', async t => {
    const img = await frame();
    const queue = [
      ...['[1000, 1000]', '[800,800]', '[0,0]', '[0,0]', '[-1,-1]', '[-1, 1]', '[1,1001]', '[0.5,42]',
          '[7,8] click', '[7,8]\n[9,10]', ' '.repeat(33000) + '[7,8]'].map(s => answer(s)),
      answer('[1,2]', 'length'), Response.json({ choices: [{ finish_reason: 'stop', message: { content: '[1,2]', tool_calls: [] } }] }),
      new Response('{'), new Response(null), new Response('bad', { status: 401 }),
    ];
    t.mock.method(globalThis, 'fetch', async () => {
      if (!queue.length) throw Error('offline');
      return queue.shift();
    });
    const last = await client.locateScreenTarget(img, options);
    assert.ok(last.ok && last.evidence === 'single-view');
    assert.deepEqual(last.point, { x: 399, y: 199 });
    const checked = { ...options, verify: true };
    assert.deepEqual(await client.locateScreenTarget(img, checked), { ok: false, reason: 'disagreement' });
    assert.deepEqual(await client.locateScreenTarget(img, checked), { ok: false, reason: 'refused' });
    for (let i = 0; i < 10; i++) {
      assert.deepEqual(await client.locateScreenTarget(img, options), { ok: false, reason: 'malformed' });
    }
    for (let i = 0; i < 2; i++) {
      assert.deepEqual(await client.locateScreenTarget(img, options), { ok: false, reason: 'unavailable' });
    }
  });
}

test('contextCheck is explicit, local-only and revalidates the actual landing after recovery', async t => {
  const [a, b] = await Promise.all([frame(), frame('red')]);
  const images = [a, a, a, a, b];
  const answers = ['[500,500]', '[0,0]', '[500,500]', '[0,0]', '[556,445]', '[500,500]', '[0,0]', '[556,445]'];
  t.mock.method(system, 'captureScreen', async () => images.shift());
  t.mock.method(globalThis, 'fetch', async () => answer(answers.shift()!));
  const invoke = async (contextCheck?: unknown, localVisionApi = endpoint) => {
    const tool = createExtractUiVisionTool({ localVisionApi, visionApiTimeoutMs: 5000 } as Config);
    return JSON.parse(await (tool as unknown as { execute(a: object): Promise<string> }).execute({ target: 'icon', contextCheck }));
  };
  await assert.rejects(invoke('false'), /contextCheck.*boolean/);
  assert.equal((await invoke(true, 'https://outside.invalid')).status, 'FAILED');
  assert.equal(images.length, 5);
  assert.match(JSON.stringify(await invoke(false)), /disagreement/);
  const result = await invoke(true);
  assert.equal(result.state_anchor.evidence, 'context-agreement');
  assert.deepEqual(result.state_anchor.elements[0].center_normalized, { x: 0.5, y: 0.5 });
  assert.match(JSON.stringify(await invoke(true)), /stale-frame/);
  assert.deepEqual([images.length, answers.length], [0, 0]);
});

test('focus view refuses transparency and bounds the raster on large displays', async () => {
  const sharp=await getSharp();
  const img=await sharp(Buffer.from('<svg width="512" height="256"><circle cx="48" cy="10" r="6"/></svg>')).png().toBuffer();
  const signal=new AbortController().signal;
  assert.equal(await focusView(sharp,img,512,256,{x:48,y:10},signal),null);
  const image=await sharp(Buffer.from('<svg width="3000" height="1800"><rect width="3000" height="1800" fill="white"/>'+
      '<rect x="2992" y="0" width="8" height="7" fill="black"/></svg>')).png().toBuffer();
  const view=await focusView(sharp,image,3000,1800,{x:2999,y:0},signal);
  assert.ok(view && view.width*view.height<=4194304);
  assert.ok(view.confirms({x:view.width-1,y:0},4));
  assert.ok(!view.confirms({x:view.width,y:0},4));
  const meta=await sharp(view.png).metadata();
  assert.deepEqual([meta.width,meta.height],[view.width,view.height]);
});

test('focus resampling yields to cancellation before any extra inference',async t=>{
  const sharp=await getSharp();
  const image=await sharp(Buffer.from('<svg width="900" height="600"><rect width="900" height="600" fill="white"/>'+
      '<circle cx="300" cy="200" r="12"/></svg>')).png().toBuffer();
  const stop=new AbortController();
  let count=0;
  t.mock.method(globalThis,'fetch',async()=>{
    if(++count===2)setImmediate(()=>stop.abort());
    return answer(count===1?'[333,333]':'[0,0]');
  });
  const r=await source.locateScreenTarget(image,{...options,signal:stop.signal,verify:'focus'});
  assert.deepEqual(r,{ok:false,reason:'timeout'});
  assert.equal(count,2);
});

test('a focus view keeps both screen edges, concentrates samples, and round trips pixel centres', async () => {
  for (const extent of [40,97,320,1920,16384]) {
    for (const p of [.5,extent/4,extent/2,extent-.5]) {
      const axis=focusAxis(extent,p);
      assert.equal(axis.project(0),0);
      assert.equal(axis.invert(extent),extent);
      assert.ok(axis.project(p+.5)-axis.project(p-.5)>1.9);
      let previous=-1;
      for (let i=0;i<extent;i++) {
        const z=axis.project(i+.5);
        assert.ok(z>previous && z<extent);
        previous=z;
        assert.ok(Math.abs(axis.invert(z)-(i+.5))<1e-8);
        assert.ok(axis.index[i]+1<extent && axis.weight[i]>=0 && axis.weight[i]<=1);
      }
      for (const outside of [-1,extent+1,NaN,Infinity]) {
        assert.throws(()=>axis.project(outside));
        assert.throws(()=>axis.invert(outside));
      }
    }
  }
  for (const [w,f] of [[1,0],[16385,5],[80.5,1],[50,-1],[50,NaN],[60,60]]) assert.throws(()=>focusAxis(w,f));
  const sharp=await getSharp(), signal=new AbortController().signal;
  const image=await sharp(Buffer.from('<svg width="401" height="201"><rect width="401" height="201" fill="white"/>'+
    '<rect width="12" height="201" fill="red"/><rect x="388" width="13" height="201" fill="blue"/>'+
    '<rect x="285" y="36" width="9" height="9" fill="black"/></svg>')).png().toBuffer();
  const focus={x:289,y:40};
  const view=await focusView(sharp,image,401,201,focus,signal);
  assert.ok(view);
  const pixels=await sharp(view.png).removeAlpha().raw().toBuffer();
  assert.deepEqual([...pixels.subarray(0,3)],[255,0,0]);
  assert.deepEqual([...pixels.subarray(-3)],[0,0,255]);
  const x=Math.floor(focusAxis(401,289.5).project(289.5));
  const y=Math.floor(focusAxis(201,40.5).project(40.5));
  assert.ok(view.confirms({x,y},4));
  assert.ok(!view.confirms({x:x+6,y},4));
  assert.ok(!view.confirms({x:NaN,y},4) && !view.confirms({x,y:-1},4) && !view.confirms({x,y},Infinity));
  const black=(x:number,y:number)=>pixels[(x+401*y)*3]===0 && pixels[(x+401*y)*3+2]===0;
  assert.ok(black(x-7,y-7) && black(x+7,y+7));
  assert.ok(!black(focus.x,focus.y));
  assert.equal(await focusView(sharp,await frame(),400,200,{x:199,y:99},signal),null);
  await assert.rejects(focusView(sharp,image,401,201,focus,AbortSignal.abort()));
});

for (const [name,client] of Object.entries({ source, release })) {
  test(name+' focus is only consulted on disagreement and never moves the first proposal',async t=>{
    const input=await reviewImage(), digest=imageDigest(input);
    const copy=Buffer.from(input);
    const replies:string[]=[];
    const observed:{signal:AbortSignal; text:string}[]=[];
    t.mock.method(globalThis,'fetch',async (url:string,req:RequestInit)=>{
      const body=JSON.parse(String(req.body));
      observed.push({signal:req.signal!,text:body.messages[0].content[1].text});
      assert.equal(url,endpoint);
      return answer(replies.shift()!);
    });
    const first='[500,500]', crop='[382,619]', far='[0,0]', offset='[556,445]', clear='[-1,-1]';
    for (const [mode,answers,decision] of [
      ['focus',[first,crop],'two-views'],
      ['focus',[clear],'refused'],['focus',[first,clear],'refused'],
      ['focus',[first,far,first],'focus-agreement'],
      ['focus',[first,far,'[516,500]'],'disagreement'],
      ['focus',[first,far,clear],'refused'],
      ['focus',[first,far,'[10,1001]'],'malformed'],
      ['consensus',[first,far,far],'disagreement'],
      ['consensus',[first,far,clear],'refused'],
      ['consensus',[first,far,offset,first],'consensus-agreement'],
      ['consensus',[first,far,offset,far],'disagreement'],
      ['consensus',[first,far,offset,clear],'refused'],
      ['consensus',[first,far,offset,first,'NO'],'negative-review'],
      ['consensus',[first,far,offset,first,'YES'],'consensus-agreement'],
    ] as const) {
      replies.push(...answers);
      observed.length=0;
      const result=await client.locateScreenTarget(input,{...options,verify:mode,actionabilityCheck:answers.length===5});
      assert.equal(result.ok?result.evidence:result.reason,decision);
      assert.equal(observed.length,answers.length);
      assert.equal(replies.length,0);
      assert.ok(observed.every(r=>r.signal===observed[0].signal));
      assert.ok(observed.slice(0,4).every(r=>r.text===observed[0].text));
      if(result.ok) {
        assert.deepEqual(result.point,{x:200,y:100});
        assert.equal(result.digest,digest);
        if (answers.length===5) assert.ok(result.pixelChecked && result.actionabilityChecked);
      }
    }
    assert.deepEqual(input,copy);
    const invalid={...options,verify:'false' as unknown as boolean};
    const before=observed.length;
    assert.deepEqual(await client.locateScreenTarget(input,invalid),{ok:false,reason:'target'});
    assert.equal(observed.length,before);
  });
}

test('read-only focus cannot skip the second capture, even with both reviewers enabled',async t=>{
  const a=await reviewImage(), b=await frame('red');
  const frames=[a,a,a,a,a,b];
  const first='[500,500]',far='[0,0]',offset='[556,445]';
  const replies=[first,far,first,first,far,offset,first,first,far,offset,first];
  t.mock.method(system,'captureScreen',async ()=>frames.shift());
  t.mock.method(globalThis,'fetch',async ()=>answer(replies.shift()!));
  const tool=createExtractUiVisionTool({localVisionApi:endpoint,visionApiTimeoutMs:5000} as Config);
  const invoke=async(focusCheck:unknown,contextCheck=false)=>JSON.parse(
    await (tool as unknown as {execute(a:object):Promise<string>}).execute({target:'icon',focusCheck,contextCheck}));
  await assert.rejects(invoke('true'),/focusCheck.*boolean/);
  assert.equal((await invoke(true)).state_anchor.evidence,'focus-agreement');
  assert.equal((await invoke(true,true)).state_anchor.evidence,'consensus-agreement');
  assert.match(JSON.stringify(await invoke(true,true)),/stale-frame/);
  assert.equal(frames.length+replies.length,0);
});

const primary = '[500,500]', nearby = '[482,625]', alternate = '[613,503]';

for (const [name, client] of Object.entries({ source, release })) {
  test(name + ' quorum chooses exactly one prior hypothesis and keeps the three-call limit', async t => {
    const image = await reviewImage();
    const replies: string[] = [];
    const signals = new Set<AbortSignal>();
    t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
      signals.add(init.signal!);
      return answer(replies.shift()!);
    });
    async function run(...seq: string[]) {
      signals.clear();
      replies.push(...seq);
      const result = await client.locateScreenTarget(image, { ...options, verify: 'quorum' });
      assert.equal(signals.size, 1);
      assert.deepEqual(replies, []);
      return result.ok ? [result.point, result.evidence] : result.reason;
    }
    const first = { x: 200, y: 100 };
    assert.deepEqual(await run(primary, '[382,619]'), [first, 'two-views']);
    assert.deepEqual(await run(primary, nearby, primary), [first, 'focus-agreement']);
    assert.deepEqual(await run(primary, nearby, alternate), [{ x: 222, y: 100 }, 'crop-focus-agreement']);
    assert.equal(await run(primary, nearby, '[575,500]'), 'disagreement');
    assert.equal(await run(primary, nearby, '[627,503]'), 'disagreement'); // inverse alone would pass
    assert.equal(await run(primary, nearby, '[-1,-1]'), 'refused');
    assert.equal(await run(primary, nearby, 'YES'), 'malformed');
    assert.equal(await run(primary, '[-1,-1]'), 'refused');
    assert.equal(await run('[-1,-1]'), 'refused');
    assert.deepEqual(await run(primary, '[0,0]', '[556,445]'), [first, 'context-agreement']);
    assert.equal(await run(primary, '[0,0]', '[369,145]'), 'disagreement');
    assert.equal(await run(primary, '[0,0]', '[0,0]'), 'disagreement');
    assert.deepEqual(await client.locateScreenTarget(image, { ...options, verify: 'quorum',
      buttonRegion: { landing: first, assess: () => 'interior' } }), { ok: false, reason: 'target' });
  });

  test(name + ' offset quorum keeps original successes and rescues only nearby valid misses', async t => {
    const image = await reviewImage();
    const replies: string[] = [];
    t.mock.method(globalThis, 'fetch', async () => answer(replies.shift()!));
    const req = { ...options, verify: 'context-quorum' as const };
    async function run(crop: string, offset: string) {
      replies.push(primary, crop, offset);
      const result = await client.locateScreenTarget(image, req);
      assert.deepEqual(replies, []);
      return result.ok ? [result.point, result.evidence] : result.reason;
    }
    const original = [{ x: 200, y: 100 }, 'context-agreement'];
    assert.deepEqual(await run(nearby, '[556,445]'), original);
    assert.deepEqual(await run('[410,625]', '[563,445]'), original); // both within 4 px
    assert.deepEqual(await run(nearby, '[609,445]'), [{ x: 222, y: 100 }, 'crop-context-agreement']);
    assert.equal(await run(nearby, '[580,445]'), 'disagreement');
    assert.equal(await run('[0,0]', '[369,145]'), 'disagreement');
    assert.equal(await run(nearby, '[0,0]'), 'disagreement');
    assert.equal(await run(nearby, '[-1,-1]'), 'refused');
    assert.equal(await run(nearby, 'YES'), 'malformed');
    assert.deepEqual(await client.locateScreenTarget(image, { ...req,
      buttonRegion: { landing: { x: 200, y: 100 }, assess: () => 'interior' } }),
    { ok: false, reason: 'target' });
  });

  test(name + ' quorum checks pixels and the marker on the winning candidate', async t => {
    const sharp = await getSharp();
    const replies = [primary, nearby, alternate, primary, nearby, alternate, 'NO'];
    let marked: Buffer | undefined;
    t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
      const val = replies.shift()!;
      if (val === 'NO') {
        const url = JSON.parse(String(init.body)).messages[0].content[0].image_url.url;
        marked = Buffer.from(url.split(',')[1], 'base64');
      }
      return answer(val);
    });
    const req = { ...options, verify: 'quorum' as const, actionabilityCheck: true };
    assert.deepEqual(await client.locateScreenTarget(await reviewImage(), req),
      { ok: false, reason: 'weak-contrast' });
    const img = await sharp(Buffer.from('<svg width="400" height="200"><rect width="400" height="200" fill="white"/>' +
      '<rect x="217" y="90" width="8" height="20"/></svg>')).png().toBuffer();
    assert.deepEqual(await client.locateScreenTarget(img, req), { ok: false, reason: 'negative-review' });
    assert.ok(marked);
    const raw = await sharp(marked).ensureAlpha().raw().toBuffer();
    const onRing = 4 * (400 * 100 + 232);
    assert.ok(raw[onRing] > 200 && raw[onRing + 1] < 60);
    assert.equal(replies.length, 0);
  });
}

test('quorum is explicit, exclusive and rechecks the crop location on a fresh capture', async t => {
  const original = await reviewImage();
  const sharp = await getSharp();
  const changed = await sharp(original).composite([{ input: Buffer.from(
    '<svg width="400" height="200"><rect x="220" y="98" width="5" height="5"/></svg>') }]).png().toBuffer();
  const captures = [original, original, original, changed, original, original, original, changed];
  const replies = [primary, nearby, alternate, primary, nearby, alternate,
    primary, nearby, '[609,445]', primary, nearby, '[609,445]'];
  t.mock.method(system, 'captureScreen', async () => captures.shift());
  t.mock.method(globalThis, 'fetch', async () => answer(replies.shift()!));
  const invoke = async (args: object, localVisionApi = endpoint) => {
    const tool = createExtractUiVisionTool({ localVisionApi, visionApiTimeoutMs: 5000 } as Config);
    return JSON.parse(await (tool as unknown as { execute(a: object): Promise<string> }).execute(args));
  };
  const ask = { target: 'icon', quorumCheck: true };
  await assert.rejects(invoke({ ...ask, quorumCheck: 1 }), /quorumCheck.*boolean/);
  for (const req of [{ ...ask, contextCheck: true, focusCheck: true }, { ...ask, focusCheck: true }, { quorumCheck: true }]) {
    assert.equal((await invoke(req)).status, 'FAILED');
  }
  assert.equal((await invoke(ask, 'https://external.invalid')).status, 'FAILED');
  assert.equal(captures.length, 8);
  const found = await invoke(ask);
  assert.equal(found.state_anchor.evidence, 'crop-focus-agreement');
  assert.deepEqual(found.state_anchor.elements, [{ center_normalized: { x: 222/400, y: .5 } }]);
  assert.match(JSON.stringify(await invoke(ask)), /stale-frame/);
  const context = { ...ask, contextCheck: true };
  const other = await invoke(context);
  assert.equal(other.state_anchor.evidence, 'crop-context-agreement');
  assert.deepEqual(other.state_anchor.elements, found.state_anchor.elements);
  assert.match(JSON.stringify(await invoke(context)), /stale-frame/);
  assert.equal(captures.length + replies.length, 0);
});

for (const [name, client] of Object.entries({ source, release })) {
  test(name + ' adaptive observations are bounded by local offset support and a single cancellation signal', async t => {
    const image = await reviewImage();
    const req = { ...options, verify: 'adaptive' as const };
    const signals = new Set<AbortSignal>();
    const replies: string[] = [];
    t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
      signals.add(init.signal!);
      return answer(replies.shift()!);
    });
    async function predict(...answers: string[]) {
      replies.push(...answers);
      signals.clear();
      const r = await client.locateScreenTarget(image, req);
      assert.deepEqual(replies, []);
      assert.equal(signals.size, 1);
      return r.ok ? [r.point, r.evidence, r.alternativeNormalized] : r.reason;
    }
    const a = { x: 200, y: 100 }, b = { x: 222, y: 100 };
    const mid = '[580,445]'; // (211,100), 11 pixels from both. t=4 and 4t=16.
    assert.deepEqual(await predict(primary, '[382,619]'), [a, 'two-views', undefined]);
    assert.deepEqual(await predict(primary, nearby, '[556,445]'), [a, 'context-agreement', undefined]);
    assert.deepEqual(await predict(primary, nearby, '[605,445]'), [b, 'crop-context-agreement', undefined]);
    assert.deepEqual(await predict(primary, nearby, mid, primary), [a, 'adaptive-original', {x:.555,y:.5}]);
    assert.deepEqual(await predict(primary, nearby, mid, alternate), [b, 'adaptive-crop', {x:.5,y:.5}]);
    // A focus vote for the other point cannot escape the fourth-view eligibility test.
    assert.deepEqual(await predict(primary, nearby, '[569,445]', alternate), [b, 'adaptive-crop', {x:.5,y:.5}]);
    assert.equal(await predict(primary, nearby, '[567,445]', alternate), 'disagreement');
    assert.equal(await predict(primary, nearby, mid, '[627,503]'), 'disagreement');
    assert.equal(await predict(primary, nearby, mid, '[575,500]'), 'disagreement');
    assert.equal(await predict(primary, nearby, '[518,445]'), 'disagreement');
    assert.equal(await predict(primary, nearby, '[0,0]'), 'disagreement');
    assert.equal(await predict(primary, nearby, '[999,999]'), 'disagreement');
    assert.equal(await predict(primary, '[0,0]', mid), 'disagreement');
    assert.equal(await predict(primary, nearby, mid, 'YES'), 'malformed');
    assert.equal(await predict(primary, nearby, 'invalid'), 'malformed');
    for (const prefix of [[], [primary], [primary, nearby], [primary, nearby, mid]]) {
      assert.equal(await predict(...prefix, '[-1,-1]'), 'refused');
    }
    signals.clear();
    assert.deepEqual(await client.locateScreenTarget(image, { ...req,
      buttonRegion: { landing: a, assess: () => 'interior' } }), { ok:false, reason:'target' });
    assert.equal(signals.size, 0);
  });

  test(name + ' adaptive decisions still undergo the original vetoes and respect late cancellation', async t => {
    const image = await reviewImage();
    const ctrl = new AbortController();
    const req = { ...options, verify: 'adaptive' as const, signal:ctrl.signal };
    const start = [primary, nearby, '[580,445]'];
    const replies = [...start, alternate, ...start, primary, 'NO', ...start, primary, 'YES', ...start, primary];
    const calls: number[] = [];
    t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
      const body = JSON.parse(init.body as string);
      calls.push(body.max_tokens);
      const value = replies.shift()!;
      if (!replies.length) ctrl.abort();
      return answer(value);
    });
    assert.deepEqual(await client.locateScreenTarget(image, {...req, pixelCheck:true}), {ok:false,reason:'weak-contrast'});
    assert.deepEqual(await client.locateScreenTarget(image, {...req, actionabilityCheck:true}), {ok:false,reason:'negative-review'});
    const ok = await client.locateScreenTarget(image, {...req, actionabilityCheck:true});
    assert.ok(ok.ok && ok.evidence==='adaptive-original' && ok.pixelChecked && ok.actionabilityChecked);
    assert.deepEqual(await client.locateScreenTarget(image, req), {ok:false,reason:'timeout'});
    assert.deepEqual(calls,[32,32,32,32, 32,32,32,32,8, 32,32,32,32,8, 32,32,32,32]);
  });
}

test('adaptive read-only tool rechecks both controls and does not expose the losing point', async t => {
  const original = await reviewImage();
  const sharp = await getSharp();
  const change = (x:number) => sharp(original).composite([{input:Buffer.from(
    '<svg width="400" height="200"><rect x="'+x+'" y="98" width="3" height="3"/></svg>')}]).png().toBuffer();
  const captures = [original,original,original,await change(220),original,await change(186),original,await change(360)];
  const replies = Array(4).fill([primary,nearby,'[580,445]',alternate]).flat();
  t.mock.method(system,'captureScreen',async()=>captures.shift());
  t.mock.method(globalThis,'fetch',async()=>answer(replies.shift()!));
  const invoke = async (args:object, localVisionApi=endpoint) => {
    const tool=createExtractUiVisionTool({localVisionApi,visionApiTimeoutMs:5000} as Config);
    return JSON.parse(await (tool as unknown as {execute(a:object):Promise<string>}).execute(args));
  };
  const ask={adaptiveCheck:true,target:'icon'};
  await assert.rejects(invoke({...ask,adaptiveCheck:1}),/adaptiveCheck.*boolean/);
  for(const key of ['contextCheck','focusCheck','quorumCheck']) {
    assert.equal((await invoke({...ask,[key]:true})).status,'FAILED');
  }
  assert.equal((await invoke(ask,'https://external.invalid')).status,'FAILED');
  assert.equal((await invoke({adaptiveCheck:true})).status,'FAILED');
  assert.equal(captures.length,8);
  const ok=await invoke(ask);
  assert.equal(ok.state_anchor.evidence,'adaptive-crop');
  assert.deepEqual(ok.state_anchor.elements,[{center_normalized:{x:.555,y:.5}}]);
  assert.ok(!JSON.stringify(ok).includes('alternativeNormalized'));
  assert.match(JSON.stringify(await invoke(ask)),/stale-frame/);
  // x=186 changes only the first point's left neighbor tile.
  assert.match(JSON.stringify(await invoke(ask)),/stale-frame/);
  assert.equal((await invoke(ask)).status,'SUCCESS');
  assert.equal(captures.length+replies.length,0);
});

function scoredChoice(text: string, support: number) {
  const logprob = Math.log1p(-Math.exp(-support));
  const first = { token: '[', logprob, top_logprobs: [
    { token: '[', logprob }, { token: '[-', logprob: -support - .1 }, { token: '1', logprob: -support - 3 },
  ] };
  const content = [first, ...Array.from(text.slice(1), token => ({ token, logprob: -1, top_logprobs: [] }))];
  return { message: { content: text }, finish_reason: 'stop', logprobs: { content } };
}

for (const [version, client] of Object.entries({ source, release })) {
  test(version + ' selective review routes two views without changing the landing or dropping vetoes', async t => {
    const img = await reviewImage();
    const req = { ...options, selectiveCheck: true };
    const calls: RequestInit[] = [];
    const pending: Response[] = [];
    t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
      calls.push(init);
      return pending.shift()!;
    });
    async function run(a: number, b: number, extra = {}, tail: string[] = [], input = img) {
      calls.length = 0;
      pending.push(Response.json({ choices: [scoredChoice(primary, a)] }),
        Response.json({ choices: [scoredChoice('[382,619]', b)] }), ...tail.map(text => answer(text)));
      const result = await client.locateScreenTarget(input, { ...req, ...extra });
      assert.equal(calls.length, 2 + tail.length);
      assert.equal(new Set(calls.map(r => r.signal)).size, 1);
      for (const [i, call] of calls.entries()) {
        const body = JSON.parse(String(call.body));
        assert.equal(body.logprobs, i < 2 ? true : undefined);
        assert.equal(body.top_logprobs, i < 2 ? 3 : undefined);
      }
      assert.equal(pending.length, 0);
      return result;
    }
    assert.deepEqual(await run(4, 5.99), { ok: false, reason: 'uncertain-target' });
    assert.deepEqual(await run(5, 5, {}, ['NO']), { ok: false, reason: 'negative-review' });
    const middle = await run(6, 9.99, {}, ['YES']);
    assert.ok(middle.ok && middle.actionabilityChecked && middle.selectiveChecked && middle.pixelChecked);
    const high = await run(8, 8);
    assert.ok(high.ok && high.selectiveChecked && high.pixelChecked && high.actionabilityChecked === undefined);
    assert.deepEqual(high.point, { x: 200, y: 100 });
    assert.deepEqual(middle.point, high.point);
    assert.deepEqual(await run(50, 5, {}, ['maybe']), { ok: false, reason: 'malformed' });
    assert.deepEqual(await run(9, 9, { actionabilityCheck: true }, ['NO']), { ok: false, reason: 'negative-review' });
    assert.deepEqual(await run(9, 9, { identityCheck: true }, ['A file icon', 'NO']), { ok: false, reason: 'identity-unconfirmed' });
    assert.deepEqual(await run(9, 9, {}, [], await frame()), { ok: false, reason: 'weak-contrast' });
  });

  test(version + ' agreementCheck keeps the first two proposals after recovery and never moves a reviewed point', async t => {
    const image = await reviewImage();
    const req = { ...options, agreementCheck: true };
    const controller = new AbortController();
    const calls: RequestInit[] = [];
    const queue: Response[] = [];
    t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
      calls.push(init);
      if (cancel && queue.length === 1) controller.abort();
      return queue.shift()!;
    });
    let cancel = false;
    for (const extra of [{ agreementCheck: 1 }, { selectiveCheck: null }, { verify: true }, { buttonRegion: {} }]) {
      assert.deepEqual(await client.locateScreenTarget(image, { ...req, ...extra } as typeof req), { ok: false, reason: 'target' });
    }
    assert.equal(calls.length, 0);
    async function run(crop: string, tail: string[] = [], extra = {}, support = 9, input = image) {
      calls.length = 0;
      queue.push(...[primary, crop].map(p => Response.json({ choices: [scoredChoice(p, support)] })),
        ...tail.map(p => answer(p)));
      const result = await client.locateScreenTarget(input, { ...req, ...extra });
      assert.equal(calls.length, 2 + tail.length);
      assert.equal(queue.length, 0);
      assert.equal(new Set(calls.map(c => c.signal)).size, 1);
      assert.deepEqual(calls.map(c => JSON.parse(String(c.body)).logprobs), [true, true, ...tail.map(() => undefined)]);
      return result;
    }
    // 400x200, t = 4. The first point is (200,100). Test the exact boundary and both axes.
    const close = '[390,625]', far = '[394,625]';
    const equal = await run(close);
    assert.ok(equal.ok && equal.agreementChecked && equal.selectiveChecked && equal.pixelChecked);
    assert.equal(equal.actionabilityChecked, undefined);
    const original = await run(far, [], { selectiveCheck: true, agreementCheck: false });
    assert.ok(original.ok && !original.agreementChecked && !original.actionabilityChecked);
    assert.deepEqual(await run(far, ['NO']), { ok: false, reason: 'negative-review' });
    assert.deepEqual(await run('[390,619]', ['?']), { ok: false, reason: 'malformed' });
    const confirmed = await run(far, ['YES'], { selectiveCheck: true });
    assert.ok(confirmed.ok && confirmed.agreementChecked && confirmed.actionabilityChecked);
    assert.deepEqual(confirmed.point, original.point);
    const rescued = await run(nearby, ['[556,445]', 'YES']);
    assert.ok(rescued.ok && rescued.actionabilityChecked && rescued.evidence === 'context-agreement');
    assert.deepEqual(rescued.point, original.point);
    assert.deepEqual(await run(far, [], {}, 4), { ok: false, reason: 'uncertain-target' });
    assert.deepEqual(await run(close, ['NO'], {}, 6), { ok: false, reason: 'negative-review' });
    assert.deepEqual(await run(close, ['NO'], { actionabilityCheck: true }), { ok: false, reason: 'negative-review' });
    assert.deepEqual(await run(far, ['YES', 'Toolbar', 'NO'], { identityCheck: true }),
      { ok: false, reason: 'identity-unconfirmed' });
    assert.deepEqual(await run(far, [], {}, 9, await frame()), { ok: false, reason: 'weak-contrast' });
    cancel = true;
    assert.deepEqual(await run(far, ['YES'], { signal: controller.signal }), { ok: false, reason: 'timeout' });
  });

  test(version + ' agreementCheck measures a refined point against both original views', async t => {
    const sharp = await getSharp();
    const image = await sharp(Buffer.from('<svg width="2000" height="1800"><rect width="2000" height="1800" fill="white"/>' +
      '<rect x="996" y="874" width="20" height="52"/></svg>')).png().toBuffer();
    // First two x positions 1000 and 1011 fit t/2 = 12. Refine near either or between them.
    const queue: Response[] = [];
    t.mock.method(globalThis, 'fetch', async () => queue.shift()!);
    for (const [detail, review] of [['[644,380]', true], ['[590,380]', true], ['[608,380]', false]] as const) {
      queue.push(...[primary, '[390,620]'].map(p => Response.json({ choices: [scoredChoice(p, 9)] })),
        answer(detail));
      if (review) queue.push(answer('YES'));
      const result = await client.locateScreenTarget(image, { ...options, agreementCheck: true });
      assert.ok(result.ok && result.evidence === 'scale-detail' && result.agreementChecked);
      assert.equal(!!result.actionabilityChecked, review);
      assert.equal(queue.length, 0);
    }
  });

  test(version + ' selective review fails closed on unsupported or inconsistent probabilities', async t => {
    const img = await reviewImage();
    const req = { ...options, selectiveCheck: true };
    let calls = 0;
    let next: Response;
    t.mock.method(globalThis, 'fetch', async () => { calls++; return next; });
    for (const extra of [{ selectiveCheck: 1 }, { verify: false }, { verify: 'paired' }, { buttonRegion: {} }]) {
      assert.deepEqual(await client.locateScreenTarget(img, { ...req, ...extra } as typeof req), { ok: false, reason: 'target' });
    }
    assert.equal(calls, 0);
    next = answer('[-1,-1]');
    assert.deepEqual(await client.locateScreenTarget(img, req), { ok: false, reason: 'refused' });
    const c = scoredChoice(primary, 9);
    const [first, ...tail] = c.logprobs.content;
    const [a, b, d] = first.top_logprobs;
    for (const content of [undefined, {}, [], [null], [first], [first, ...tail, first],
      [{ ...first, logprob: null }, ...tail], [{ ...first, token: ' ' }, ...tail],
      ...[[a], [b, a, d], [a, b, b], [a, null, d], [a, b, { token: 'X', logprob: 0 }],
        [a, b, { token: 'X', logprob: -2 }], [a, b, { token: 'Y', logprob: '-8' }]]
        .map(top_logprobs => [{ ...first, top_logprobs }, ...tail])]) {
      next = Response.json({ choices: [{ ...c, logprobs: { content } }] });
      const before: number = calls;
      assert.deepEqual(await client.locateScreenTarget(img, req), { ok: false, reason: 'malformed' });
      assert.equal(calls, before + 1);
    }
  });
}

test('selectiveCheck is local and read-only, with full-frame freshness even when no judge was needed', async t => {
  const img = await reviewImage();
  const sharp = await getSharp();
  const changed = await sharp(img).composite([{input:Buffer.from('<svg width="2" height="2"><rect width="2" height="2"/></svg>'),
    left:0,top:0}]).png().toBuffer();
  const captures = [img, changed, img, img, img];
  t.mock.method(system, 'captureScreen', async () => captures.shift());
  const replies = [primary, '[382,619]', primary, '[382,619]', primary, '[382,619]'];
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ choices: [scoredChoice(replies.shift()!, replies.length >= 2 ? 9 : 4)] }));
  const invoke = async (args: object, localVisionApi = endpoint) => {
    const tool = createExtractUiVisionTool({ localVisionApi, visionApiTimeoutMs: 5000 } as Config);
    return JSON.parse(await (tool as unknown as {execute(args:object):Promise<string>}).execute(args));
  };
  const req = { target: options.target, selectiveCheck: true };
  await assert.rejects(invoke({ ...req, selectiveCheck: 'true' }), /selectiveCheck.*boolean/);
  for (const flag of ['contextCheck','focusCheck','adaptiveCheck','pairedCheck','quorumCheck']) {
    assert.equal((await invoke({ ...req, [flag]: true })).status, 'FAILED');
  }
  assert.equal((await invoke({ selectiveCheck: true })).status, 'FAILED');
  assert.equal((await invoke(req, 'https://example.invalid')).status, 'FAILED');
  assert.equal(captures.length, 5);
  const changedResult = (await invoke(req)).state_anchor;
  assert.equal(changedResult.error, 'stale-frame');
  assert.equal(changedResult.elements, undefined);
  const good = (await invoke({ ...req, scaleCheck: true })).state_anchor;
  assert.ok(good.selectiveChecked && good.pixelChecked);
  assert.equal(good.actionabilityChecked, undefined);
  assert.equal(good.elements.length, 1);
  const withheld = (await invoke(req)).state_anchor;
  assert.equal(withheld.error, 'uncertain-target');
  assert.equal(withheld.elements, undefined);
  assert.deepEqual(captures, []);
  assert.deepEqual(replies, []);
});

test('agreementCheck exposes a fresh local result only when the selected point passes review', async t => {
  const img = await reviewImage();
  const shots = [img, await frame(), img, img, img];
  const replies: Response[] = [];
  t.mock.method(system, 'captureScreen', async () => shots.shift());
  t.mock.method(globalThis, 'fetch', async () => replies.shift()!);
  const invoke = async (args: object, localVisionApi = endpoint) => {
    const tool = createExtractUiVisionTool({ localVisionApi, visionApiTimeoutMs: 5000 } as Config);
    return JSON.parse(await (tool as unknown as {execute(args:object):Promise<string>}).execute(args));
  };
  const req = { target: options.target, agreementCheck: true };
  await assert.rejects(invoke({ ...req, agreementCheck: 1 }), /agreementCheck.*boolean/);
  for (const flag of ['contextCheck', 'focusCheck', 'adaptiveCheck', 'pairedCheck', 'quorumCheck']) {
    assert.equal((await invoke({ ...req, [flag]: true })).status, 'FAILED');
  }
  assert.equal((await invoke({ agreementCheck: true }, 'https://example.invalid')).status, 'FAILED');
  assert.equal((await invoke(req, 'https://example.invalid')).status, 'FAILED');
  assert.equal(shots.length, 5);
  for (const expected of ['stale-frame', 'negative-review', undefined]) {
    replies.push(...[primary, '[394,625]'].map(p => Response.json({ choices: [scoredChoice(p, 9)] })),
      answer(expected === 'negative-review' ? 'NO' : 'YES'));
    const state = (await invoke(req)).state_anchor;
    assert.equal(replies.length, 0);
    assert.equal(state.error, expected);
    if (expected) assert.equal(state.elements, undefined);
    else {
      assert.equal(state.elements.length, 1);
      assert.ok(state.agreementChecked && state.selectiveChecked && state.pixelChecked && state.actionabilityChecked);
    }
  }
  assert.deepEqual(shots, []);
});

async function reviewImage(dim = false) {
  const sharp = await getSharp();
  const ink = dim ? '<rect x="71" y="29" width="9" height="20"/>' :
    '<rect x="192" y="90" width="8" height="20"/>';
  const dialog = dim ? '<rect x="170" y="48" width="194" height="106" fill="white"/>' : '';
  return sharp(Buffer.from('<svg width="400" height="200"><rect width="400" height="200" fill="' +
    (dim ? '#aaaaaa' : 'white') + '"/>' + ink + dialog + '</svg>')).png().toBuffer();
}

for (const [kind, client] of Object.entries({ source, release })) {
  test(kind + ' visual vetoes cannot replace, move or independently approve a proposal', async t => {
    const img = await reviewImage();
    const check = { ...options, target: 'Click "Downloads"', actionabilityCheck: true };
    const copy = Buffer.from(img);
    const replies = ['[500,500]', '[382,619]', 'YES'];
    const payloads: any[] = [];
    t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
      assert.equal(url, endpoint);
      assert.equal(init.redirect, 'error');
      payloads.push(JSON.parse(String(init.body)));
      return answer(replies.shift()!);
    });
    const result = await client.locateScreenTarget(img, { ...check, verify: false });
    assert.ok(result.ok && result.actionabilityChecked && result.evidence === 'two-views');
    assert.deepEqual(result.point, { x: 200, y: 100 });
    assert.equal(result.digest, imageDigest(copy));
    assert.deepEqual(img, copy);
    const last = payloads[2].messages[0].content;
    assert.ok(last[1].text.includes(JSON.stringify(check.target)));
    assert.equal(payloads[2].max_tokens, 8);
    const marked = Buffer.from(last[0].image_url.url.split(',')[1], 'base64');
    const sharp = await getSharp();
    const pixels = await sharp(marked).removeAlpha().raw().toBuffer();
    const rgb = (x: number) => [...pixels.subarray((40000+x)*3, (40000+x+1)*3)];
    assert.deepEqual(rgb(210), [255,0,0]);
    assert.deepEqual(rgb(200), [255,255,255]);
    assert.equal(payloads.length, 3);
    for (const review of ['NO', 'Yes.', 'YES and click', '[900,100]', 'yes', '']) {
      replies.push('[500,500]', '[382,619]', review);
      assert.deepEqual(await client.locateScreenTarget(img, check),
        { ok:false, reason: review === 'NO' ? 'negative-review' : 'malformed' });
      assert.equal(replies.length, 0);
    }
    replies.push('[500,500]', '[900,100]');
    assert.deepEqual(await client.locateScreenTarget(img, check), { ok:false, reason:'disagreement' });
    replies.push('[-1,-1]');
    assert.deepEqual(await client.locateScreenTarget(img, check), { ok:false, reason:'refused' });
    assert.equal(payloads.length, 24);
  });

  test(kind + ' pixel checks stop before the marked query and refuse weak or dimmed proposals', async t => {
    const check = { ...options, actionabilityCheck:true };
    const replies = ['[500,500]', '[382,619]', '[200,200]', '[363,361]'];
    let count = 0;
    t.mock.method(globalThis, 'fetch', async () => { count++; return answer(replies.shift()!); });
    assert.deepEqual(await client.locateScreenTarget(await frame(), check), { ok:false, reason:'weak-contrast' });
    assert.deepEqual(await client.locateScreenTarget(await reviewImage(true), check), { ok:false, reason:'dimmed-region' });
    assert.deepEqual(await client.locateScreenTarget(await frame(), { ...check, actionabilityCheck: 'yes' as any }),
      { ok:false, reason:'target' });
    assert.equal(count, 4);
  });

  test(kind + ' malformed, interrupted or unavailable review cannot produce a point', async t => {
    const img = await reviewImage();
    const base = { ...options, actionabilityCheck:true };
    const controller = new AbortController();
    const replies = [answer('YES','length'), Response.json({}, {status:503}), answer('YES')];
    const signals: AbortSignal[] = [];
    t.mock.method(globalThis, 'fetch', async (_:unknown, init: RequestInit) => {
      signals.push(init.signal!);
      if (signals.length % 3 === 1) return answer('[500,500]');
      if (signals.length % 3 === 2) return answer('[382,619]');
      if (signals.length === 9) controller.abort();
      return replies.shift()!;
    });
    for (const reason of ['malformed','unavailable','timeout']) {
      assert.deepEqual(await client.locateScreenTarget(img, { ...base, signal:controller.signal }), {ok:false,reason});
      assert.equal(new Set(signals.slice(-3)).size,1);
    }
  });
}

test('pixel-only tool checks never require a marked inference, and cannot opt out of stronger review', async t => {
  const img = await reviewImage();
  const images = [img, img, img, await frame()];
  const replies = ['[500,500]', '[382,619]', '[500,500]', '[382,619]', 'NO', '[500,500]', '[382,619]'];
  t.mock.method(system, 'captureScreen', async () => images.shift());
  t.mock.method(globalThis, 'fetch', async () => answer(replies.shift()!));
  const tool = createExtractUiVisionTool({localVisionApi:endpoint, visionApiTimeoutMs:5000} as Config);
  const invoke = async (pixelCheck:unknown, actionabilityCheck = false) =>
    JSON.parse(await (tool as unknown as {execute(a:object):Promise<string>}).execute({target:'icon',pixelCheck,actionabilityCheck}));
  await assert.rejects(invoke('yes'), /pixelCheck.*boolean/);
  const loc = (await invoke(true)).state_anchor;
  assert.equal(loc.pixelChecked, true);
  assert.equal(loc.actionabilityChecked, undefined);
  assert.equal(loc.evidence, 'two-views');
  assert.equal(replies.length,5);
  assert.match(JSON.stringify(await invoke(true,true)),/negative-review/);
  assert.match(JSON.stringify(await invoke(true)),/weak-contrast/);
  assert.deepEqual([images,replies],[[],[]]);
});

test('read-only review is opt-in and a positive review still requires fresh pixels', async t => {
  const img = await reviewImage();
  const images = [img, img, img, img, await frame('blue')];
  const replies = ['[500,500]','[382,619]','NO', '[500,500]','[382,619]','YES', '[500,500]','[382,619]','YES'];
  t.mock.method(system, 'captureScreen', async () => images.shift());
  t.mock.method(globalThis, 'fetch', async () => answer(replies.shift()!));
  const tool = createExtractUiVisionTool({ localVisionApi:endpoint, visionApiTimeoutMs:5000 } as Config);
  const invoke = async (actionabilityCheck:unknown) =>
    JSON.parse(await (tool as unknown as {execute(a:object):Promise<string>}).execute({target:'icon',actionabilityCheck}));
  await assert.rejects(invoke('true'), /actionabilityCheck.*boolean/);
  const denied = await invoke(true);
  assert.match(JSON.stringify(denied), /negative-review/);
  assert.ok(!JSON.stringify(denied).includes('center_normalized'));
  assert.equal((await invoke(true)).state_anchor.actionabilityChecked,true);
  assert.match(JSON.stringify(await invoke(true)), /stale-frame/);
  assert.deepEqual([images,replies],[[],[]]);
});

for (const [kind, client] of Object.entries({ source, release })) {
  test(kind + ' identity check isolates the observation, reuses the marked point, and never returns a description', async t => {
    const target = 'Select "Invisible Request 731"';
    const caption = 'A dropdown marked "24-hour" in the Time group.';
    const img = await reviewImage();
    const input = Buffer.from(img);
    const replies = [primary, nearby, '[580,445]', primary, 'YES', caption, 'YES'];
    const history: any[] = [];
    const signals = new Set<AbortSignal>();
    t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
      assert.equal(url, endpoint);
      assert.equal(init.redirect, 'error');
      signals.add(init.signal!);
      history.push(JSON.parse(String(init.body)));
      return answer(replies.shift()!);
    });
    const result = await client.locateScreenTarget(img, { ...options, target, verify: 'adaptive',
      identityCheck: true, actionabilityCheck: true });
    assert.ok(result.ok && result.actionabilityChecked && result.identityChecked && result.pixelChecked);
    assert.deepEqual([result.point, result.evidence], [{x:200,y:100}, 'adaptive-original']);
    assert.equal(signals.size, 1);
    assert.equal(history.length, 7);
    assert.deepEqual(replies, []);
    assert.deepEqual(img, input);
    assert.ok(!JSON.stringify(result).includes('24-hour'));
    const [review, blind, text] = history.slice(-3);
    assert.equal(blind.messages.length, 1);
    assert.deepEqual(blind.messages[0].content[0], review.messages[0].content[0]);
    assert.equal(blind.messages[0].content.length, 2);
    assert.equal(blind.max_tokens, 60);
    assert.ok(!JSON.stringify(blind).includes('Invisible Request'));
    assert.equal(text.max_tokens, 8);
    assert.equal(text.messages.length, 1);
    const blocks = text.messages[0].content;
    assert.equal(blocks.length, 1);
    assert.equal(blocks[0].type, 'text');
    assert.ok(blocks[0].text.includes(JSON.stringify(target)));
    assert.ok(blocks[0].text.includes(JSON.stringify(caption)));
    assert.ok(!JSON.stringify(text).includes('image_url'));
  });

  test(kind + ' identity check cannot weaken spatial, pixel or actionability vetoes or approve native input', async t => {
    const img = await reviewImage();
    const req = { ...options, identityCheck:true, verify:false };
    const replies: string[] = [];
    let count = 0;
    t.mock.method(globalThis, 'fetch', async () => { count++; return answer(replies.shift()!); });
    const buttonRegion = { landing:{x:200,y:100}, assess:() => 'interior' as const };
    assert.deepEqual(await client.locateScreenTarget(img,{ ...req, buttonRegion }), {ok:false, reason:'target'});
    assert.deepEqual(await client.locateScreenTarget(img,{ ...req, identityCheck:'yes' as never }), {ok:false, reason:'target'});
    assert.equal(count,0);
    replies.push(primary, nearby);
    assert.deepEqual(await client.locateScreenTarget(img,req), {ok:false, reason:'disagreement'});
    replies.push(primary, '[382,619]');
    assert.deepEqual(await client.locateScreenTarget(await frame(),req), {ok:false, reason:'weak-contrast'});
    replies.push(primary, '[382,619]', 'NO');
    assert.deepEqual(await client.locateScreenTarget(img,{ ...req, actionabilityCheck:true }), {ok:false, reason:'negative-review'});
    replies.push(primary, '[382,619]', 'The Export button.', 'NO');
    assert.deepEqual(await client.locateScreenTarget(img,req), {ok:false, reason:'identity-unconfirmed'});
    assert.equal(count,11);
    assert.deepEqual(replies,[]);
  });

  test(kind + ' identity check rejects truncated, malformed and interrupted evidence at either stage', async t => {
    const img = await reviewImage();
    const req = { ...options, identityCheck:true };
    const caption = 'The Export button.';
    let sent = 0;
    const replies: Response[] = [];
    let abort: AbortController | undefined;
    t.mock.method(globalThis, 'fetch', async () => {
      sent++;
      const res = replies.shift()!;
      if (!replies.length) abort?.abort();
      return res;
    });
    async function verify(expected: string, ...last: Response[]) {
      const before = sent;
      replies.push(answer(primary), answer('[382,619]'), ...last);
      const result = await client.locateScreenTarget(img, { ...req, signal:abort?.signal });
      assert.deepEqual(result, {ok:false, reason:expected});
      assert.equal(sent-before, 2+last.length);
      assert.equal(replies.length,0);
    }
    for (const value of [' ', '[1,2]', 'YES', 'No.', 'N/A', 'X\nY', 'X\u202eY', 'abc<|end|>', 'a'.repeat(513)]) {
      await verify('malformed', answer(value));
    }
    await verify('malformed', answer(caption,'length'));
    await verify('malformed', answer(caption), answer('YES','length'));
    await verify('malformed', answer(caption), answer('YES. [111,222]'));
    await verify('malformed', answer(caption), answer('[200,100]'));
    await verify('malformed', answer(caption), Response.json({ choices:[{finish_reason:'stop',
      message:{content:'YES',tool_calls:[{}]}}] }));
    await verify('unavailable', new Response(null,{status:503}));
    await verify('unavailable', answer(caption), new Response(null,{status:500}));
    abort = new AbortController();
    await verify('timeout', answer(caption));
    abort = new AbortController();
    await verify('timeout', answer(caption), answer('YES'));
  });
}

test('read-only identity check rechecks distant context and rejects malformed options before capture', async t => {
  const sharp = await getSharp();
  const img = await reviewImage();
  const changed = await sharp(img).composite([{ input:Buffer.from(
    '<svg width="7" height="7"><rect width="7" height="7" fill="blue"/></svg>'), left:2, top:2 }]).png().toBuffer();
  const frames = [img, changed, img, changed, img, img, img];
  const caption = 'A private label in the title bar';
  const replies = [primary, '[382,619]', primary, '[382,619]', caption, 'YES',
    primary, '[382,619]', caption, 'YES', primary, '[382,619]', caption, 'NO'];
  t.mock.method(system, 'captureScreen', async () => frames.shift());
  t.mock.method(globalThis,'fetch',async()=>answer(replies.shift()!));
  const invoke = async (args:object, localVisionApi=endpoint) => {
    const tool = createExtractUiVisionTool({ localVisionApi, visionApiTimeoutMs:5000 } as Config);
    return JSON.parse(await (tool as unknown as { execute(a:object):Promise<string> }).execute(args));
  };
  const opt = {target:'Time format',identityCheck:true};
  await assert.rejects(invoke({...opt,identityCheck:'true'}), /identityCheck.*boolean/);
  assert.equal((await invoke({identityCheck:true})).status,'FAILED');
  assert.equal((await invoke(opt,'https://external.invalid')).status,'FAILED');
  assert.equal(frames.length,7);
  const plain = await invoke({...opt,identityCheck:false});
  assert.equal(plain.status,'SUCCESS');
  assert.equal(plain.state_anchor.identityChecked,undefined);
  const stale = await invoke(opt);
  assert.equal(stale.state_anchor.error,'stale-frame');
  assert.equal(stale.state_anchor.elements,undefined);
  const good = await invoke(opt);
  assert.equal(good.state_anchor.identityChecked,true);
  assert.equal(good.state_anchor.pixelChecked,true);
  assert.equal(good.state_anchor.actionabilityChecked,undefined);
  const bad = await invoke(opt);
  assert.equal(bad.state_anchor.error,'identity-unconfirmed');
  assert.ok(!JSON.stringify([stale,good,bad]).includes('private label'));
  assert.equal(bad.state_anchor.elements,undefined);
  assert.deepEqual([frames,replies],[[],[]]);
});

for (const [version, client] of Object.entries({ source, release })) {
  test(version + ' paired votes must follow the same physical proposal across both orders', async t => {
    const image = await reviewImage();
    const calls: any[] = [];
    const signals = new Set<AbortSignal>();
    const responses: string[] = [];
    t.mock.method(globalThis,'fetch',async (_url:string, init:RequestInit)=>{
      signals.add(init.signal!);
      calls.push(JSON.parse(String(init.body)));
      return answer(responses.shift()!);
    });
    const predict = async (...values:string[]) => {
      calls.length=0;
      signals.clear();
      responses.push(...values);
      const v = await client.locateScreenTarget(image,{ ...options, verify:'paired' });
      assert.equal(calls.length,values.length);
      assert.deepEqual(responses,[]);
      assert.equal(signals.size,1);
      return v.ok ? [v.point,v.evidence,v.alternativeNormalized] : v.reason;
    };
    // A=(200,100), B=(260,100), offset=(230,100), t=4. The two
    // 50x50 tiles have centers at x=25 and x=83 in a 108x50 image.
    const pre=[primary,'[652,625]','[623,445]'];
    const left='[232,500]',right='[769,500]';
    assert.deepEqual(await predict(...pre,left,right),[{x:200,y:100},'paired-original',{x:.65,y:.5}]);
    const [forward,reverse]=calls.slice(3).map(v=>v.messages[0].content);
    assert.deepEqual(forward[1],reverse[1]);
    assert.deepEqual(forward[1],calls[0].messages[0].content[1]);
    assert.notEqual(forward[0].image_url.url,reverse[0].image_url.url);
    assert.deepEqual(await predict(...pre,right,left),[{x:260,y:100},'paired-crop',{x:.5,y:.5}]);
    for (const pair of [[left,left],[right,right],[left,primary],['[222,399]',right]]) {
      assert.equal(await predict(...pre,...pair),'disagreement');
    }
    // +/-4 pixels is just inside tolerance, +5 is outside. Support is not a new proposal.
    assert.deepEqual(await predict(...pre,'[269,500]',right),[{x:200,y:100},'paired-original',{x:.65,y:.5}]);
    assert.equal(await predict(...pre,'[278,500]',right),'disagreement');
    assert.equal(await predict(...pre,'[-1,-1]'),'refused');
    assert.equal(await predict(...pre,left,'[-1,-1]'),'refused');
    assert.equal(await predict(...pre,'BLUE'),'malformed');
    assert.equal(await predict(...pre,right,'[1001,500]'),'malformed');
    // x=232 is the 8t boundary, x=233 can still confirm B but not A.
    const offset=pre.slice(0,2);
    assert.deepEqual(await predict(...offset,'[627,445]',left,right),[{x:200,y:100},'paired-original',{x:.65,y:.5}]);
    assert.equal(await predict(...offset,'[629,445]',left,right),'disagreement');
    assert.equal(await predict(...offset,'[300,445]'),'disagreement');
    assert.equal(await predict(...offset,'[0,445]'),'disagreement');
    assert.equal(await predict(...offset,'[-1,-1]'),'refused');
    // Existing routes remain untouched, including an inconclusive focus vote.
    assert.deepEqual(await predict(primary,'[382,619]'),[{x:200,y:100},'two-views',undefined]);
    assert.deepEqual(await predict(...offset,'[556,445]'),[{x:200,y:100},'context-agreement',undefined]);
    assert.deepEqual(await predict(primary,nearby,'[580,445]',alternate),[{x:222,y:100},'adaptive-crop',{x:.5,y:.5}]);
    assert.equal(await predict(primary,nearby,'[580,445]','[627,503]'),'disagreement');
    assert.equal(await predict(primary,'[427,625]','[560,550]'),'disagreement');
    const before=calls.length;
    assert.deepEqual(await client.locateScreenTarget(image,{...options,verify:'paired',
      buttonRegion:{landing:{x:200,y:100},assess:()=> 'interior'}}),{ok:false,reason:'target'});
    assert.equal(calls.length,before);
  });

  test(version + ' paired checks preserve vetoes and stop on cancellation before the second order', async t => {
    const image = await reviewImage();
    const ctrl = new AbortController();
    const pre = [primary,'[652,625]','[623,445]'];
    const a = [...pre,'[232,500]','[769,500]'];
    const b = [...pre,'[769,500]','[232,500]'];
    const responses = [...b,...a,'NO',...a,'Toolbar download icon','NO',...pre,'[232,500]'];
    let count=0;
    t.mock.method(globalThis,'fetch',async ()=>{
      count++;
      const text=responses.shift()!;
      if (!responses.length) ctrl.abort();
      return answer(text);
    });
    const req={...options,verify:'paired' as const,signal:ctrl.signal};
    assert.deepEqual(await client.locateScreenTarget(image,{...req,pixelCheck:true}),{ok:false,reason:'weak-contrast'});
    assert.deepEqual(await client.locateScreenTarget(image,{...req,actionabilityCheck:true}),{ok:false,reason:'negative-review'});
    assert.deepEqual(await client.locateScreenTarget(image,{...req,identityCheck:true}),{ok:false,reason:'identity-unconfirmed'});
    assert.deepEqual(await client.locateScreenTarget(image,req),{ok:false,reason:'timeout'});
    assert.equal(count,22);
  });
}

for (const [version, client] of Object.entries({ source, release })) {
  test(version + ' scale lookup can refine an already close match, or stop at the medium crop', async t => {
    const image = await reviewImage();
    const replies = [primary, '[385,625]', primary, '[400,625]', '[610,380]',
      primary, nearby, '[390,380]', primary, nearby, '[587,380]'];
    const inputs: Buffer[] = [];
    const signals = new Set<AbortSignal>();
    t.mock.method(globalThis, 'fetch', async (_url:string, init:RequestInit) => {
      const [img, prompt] = JSON.parse(String(init.body)).messages[0].content;
      assert.ok(prompt.text.includes(options.target));
      inputs.push(Buffer.from(img.image_url.url.split(',')[1], 'base64'));
      signals.add(init.signal!);
      return answer(replies.shift()!);
    });
    const req = { ...options, verify: 'scale' as const };
    const early = await client.locateScreenTarget(image, req);
    assert.ok(early.ok && early.evidence === 'scale-crop');
    assert.deepEqual(early.point, { x:201, y:100 });
    assert.equal(inputs.length, 2);
    const fine = await client.locateScreenTarget(image, req);
    assert.ok(fine.ok && fine.evidence === 'scale-detail');
    assert.deepEqual(fine.point, { x:203, y:100 });
    assert.equal(fine.alternativeNormalized, undefined);
    assert.equal(signals.size, 2);
    const sharp = await getSharp();
    assert.deepEqual(inputs[4], await sharp(image).extract({ left:147, top:83, width:92, height:46 }).png().toBuffer());
    const returnsToFirst = await client.locateScreenTarget(image, req);
    assert.ok(returnsToFirst.ok && returnsToFirst.evidence === 'scale-detail');
    assert.deepEqual(returnsToFirst.point, { x:200, y:100 });
    // The third point is three pixels from B, outside 2t/3 even though it is within t.
    assert.deepEqual(await client.locateScreenTarget(image, req), { ok:false, reason:'disagreement' });
    assert.equal(replies.length, 0);
  });

  test(version + ' scale uses original edge pixels even beyond the medium crop and clamps 1000', async t => {
    const sharp = await getSharp();
    const image = await sharp(Buffer.from('<svg width="400" height="200"><rect width="400" height="200" fill="white"/>' +
      '<rect x="364" y="157" width="28" height="24" fill="red"/></svg>')).png().toBuffer();
    const replies = [primary, '[1000,1000]', '[620,380]', '[1000,1000]', '[975,975]', '[1000,1000]',
      '[0,0]', '[10,10]', '[0,0]'];
    const views: Buffer[] = [];
    t.mock.method(globalThis, 'fetch', async (_url:string, init:RequestInit) => {
      const [img] = JSON.parse(String(init.body)).messages[0].content;
      views.push(Buffer.from(img.image_url.url.split(',')[1], 'base64'));
      return answer(replies.shift()!);
    });
    const req = { ...options, verify:'scale' as const };
    const third = await client.locateScreenTarget(image, req);
    assert.ok(third.ok);
    assert.deepEqual(third.point, { x:336, y:141 });
    assert.deepEqual(views[2], await sharp(image).extract({ left:279, top:124, width:92, height:46 }).png().toBuffer());
    const edge = await client.locateScreenTarget(image, req);
    assert.ok(edge.ok);
    assert.deepEqual(edge.point, { x:399, y:199 });
    const origin = await client.locateScreenTarget(image, req);
    assert.ok(origin.ok);
    assert.deepEqual(origin.point, { x:0, y:0 });
    assert.equal(replies.length, 0);
  });

  test(version + ' scale rejects invalid, stale, unavailable and vetoed candidates without fallback', async t => {
    const sharp = await getSharp();
    const image = await reviewImage();
    const small = await sharp(image).resize(48, 30, {fit:'fill'}).png().toBuffer();
    const ctrl = new AbortController();
    const near = [primary, '[400,625]', '[580,380]'];
    const replies = [primary, nearby, '[-1,-1]', primary, nearby, '[1100,500]',
      primary, nearby, ...near, 'NO', ...near, 'A download control', 'NO',
      primary, '[652,625]', '[620,380]', primary, nearby];
    let calls = 0;
    t.mock.method(globalThis, 'fetch', async () => {
      calls++;
      const text = replies.shift()!;
      if (!replies.length) ctrl.abort();
      return answer(text);
    });
    const req = { ...options, verify:'scale' as const, signal:ctrl.signal };
    assert.deepEqual(await client.locateScreenTarget(image, { ...req,
      buttonRegion: { landing:{x:200,y:100}, assess:()=>'interior' } }), { ok:false, reason:'target' });
    assert.equal(calls, 0);
    assert.deepEqual(await client.locateScreenTarget(image, req), { ok:false, reason:'refused' });
    assert.deepEqual(await client.locateScreenTarget(image, req), { ok:false, reason:'malformed' });
    assert.deepEqual(await client.locateScreenTarget(small, req), { ok:false, reason:'frame' });
    assert.deepEqual(await client.locateScreenTarget(image, { ...req, actionabilityCheck:true }), { ok:false, reason:'negative-review' });
    assert.deepEqual(await client.locateScreenTarget(image, { ...req, identityCheck:true }), { ok:false, reason:'identity-unconfirmed' });
    assert.deepEqual(await client.locateScreenTarget(image, { ...req, pixelCheck:true }), { ok:false, reason:'weak-contrast' });
    assert.deepEqual(await client.locateScreenTarget(image, req), { ok:false, reason:'timeout' });
    assert.equal(replies.length, 0);
    assert.equal(calls, 22);
  });
}

for (const [version, client] of Object.entries({ source, release })) {
  test(version + ' selects one scale policy by the medium pixel budget, before replies', async t => {
    const sharp = await getSharp();
    const req = { ...options, verify:'scale-auto' as const };
    const make = (w:number,h:number) => sharp({create:{ width:w, height:h, channels:3, background:'white' }}).png().toBuffer();
    const replies = [primary,'[381,621]',primary,'[381,621]',primary,'[381,621]',primary,'[470,625]','[-1,-1]'];
    t.mock.method(globalThis, 'fetch', async () => answer(replies.shift()!));
    // Use the actual crop extent. Math.ceil(1860 * .55) is 1024 in JS.
    const full = await make(1860,1860);
    assert.deepEqual(await client.locateScreenTarget(full,{ ...req,
      buttonRegion:{landing:{x:930,y:930},assess:()=>'interior'} }),{ok:false,reason:'target'});
    for (const [img, expected] of [[await make(1859,1860),'two-views'],[full,'scale-crop'],
      [await make(1440,2560),'scale-crop']] as const) {
      const result = await client.locateScreenTarget(img,req);
      assert.ok(result.ok && result.evidence===expected);
    }
    assert.deepEqual(await client.locateScreenTarget(full,req),{ok:false,reason:'refused'});
    assert.equal(replies.length,0);
  });
}

test('scaleCheck is exclusive, read-only and requires an unchanged full screen even on early exit', async t => {
  const sharp = await getSharp();
  const img = await reviewImage();
  const changed = await sharp(img).composite([{input:Buffer.from('<svg width="2" height="2"><rect width="2" height="2"/></svg>'),
    left:0,top:0}]).png().toBuffer();
  const captures = [img,changed,img,changed,img,img,img,img];
  const detail = [primary, nearby, '[556,445]'];
  const replies = [primary, '[385,625]', ...detail, ...detail, primary, '[385,625]'];
  t.mock.method(system, 'captureScreen', async () => captures.shift());
  t.mock.method(globalThis, 'fetch', async () => answer(replies.shift()!));
  const tool = createExtractUiVisionTool({ localVisionApi:endpoint, visionApiTimeoutMs:5000 } as Config);
  const invoke = async (args:object) => JSON.parse(await (tool as unknown as {execute(args:object):Promise<string>}).execute(args));
  const req = {target:'download icon', scaleCheck:true};
  await assert.rejects(invoke({...req,scaleCheck:'true'}), /scaleCheck.*boolean/);
  for (const option of ['adaptiveCheck','contextCheck','focusCheck','quorumCheck','pairedCheck']) {
    assert.equal((await invoke({...req,[option]:true})).status, 'FAILED');
  }
  assert.equal((await invoke({ scaleCheck:true })).status, 'FAILED');
  assert.equal(captures.length, 8);
  for (let i=0; i<2; i++) {
    const result = await invoke(req);
    assert.equal(result.state_anchor.error,'stale-frame');
    assert.equal(result.state_anchor.elements,undefined);
  }
  const result = await invoke({...req,pixelCheck:true});
  assert.equal(result.state_anchor.evidence,'context-agreement');
  assert.equal(result.state_anchor.pixelChecked,true);
  assert.equal(result.state_anchor.elements.length,1);
  assert.equal((await invoke({...req,scaleCheck:false})).state_anchor.evidence,'two-views');
  assert.deepEqual([replies,captures],[[],[]]);
});

test('paired view preserves edge pixels and rejects padding, gutter, short and coincident proposals',async ()=>{
  const sharp=await getSharp();
  const source=await sharp(Buffer.from('<svg width="320" height="200"><rect width="320" height="200" fill="red"/>'+
    '<rect x="160" width="160" height="200" fill="blue"/></svg>')).png().toBuffer();
  const signal=new AbortController().signal;
  const a={x:0,y:0},b={x:319,y:199};
  const view=await pairedView(sharp,source,320,200,a,b,4,signal);
  assert.ok(view);
  assert.deepEqual(view.area,{left:0,top:0,width:108,height:50});
  for (const swap of [false,true]) {
    const image: Buffer = await view.render(swap);
    const pixels: Buffer = await sharp(image).ensureAlpha().raw().toBuffer();
    const rgb = (x:number,y:number): number[] => [...pixels.subarray((y*108+x)*4,(y*108+x)*4+3)];
    const left=swap?83:25,right=swap?25:83;
    assert.deepEqual(rgb(left,25),[255,0,0]);
    assert.deepEqual(rgb(right,25),[0,0,255]);
    for (const pt of [{x:left-1,y:25},{x:right+1,y:25},{x:55,y:25},{x:left,y:24},{x:right,y:26}]) {
      assert.deepEqual(rgb(pt.x,pt.y),[136,136,136]);
      assert.equal(view.identify(pt,swap),null);
    }
    assert.equal(view.identify({x:left,y:25},swap),'original');
    assert.equal(view.identify({x:right,y:25},swap),'crop');
  }
  assert.equal(await pairedView(sharp,source,320,200,a,a,4,signal),null);
  assert.equal(await pairedView(sharp,source,320,200,a,{x:16,y:16},4,signal),null);
  assert.equal(await pairedView(sharp,source,320,200,a,b,7,signal),null);
  await assert.rejects(pairedView(sharp,source,320,200,a,b,4,AbortSignal.abort()));
});

test('paired lookup stays read-only, mutually exclusive and sensitive to distant changes after a rescue',async t=>{
  const sharp=await getSharp();
  const img=await reviewImage();
  const changed=await sharp(img).composite([{input:Buffer.from('<svg width="3" height="3"><rect width="3" height="3"/></svg>'),
    left:7,top:2}]).png().toBuffer();
  const images=[img,img,img,changed,img,img];
  const order=[primary,'[652,625]','[623,445]','[769,500]','[232,500]'];
  const replies=[...order,...order,primary,'[382,619]'];
  t.mock.method(system,'captureScreen',async()=>images.shift());
  t.mock.method(globalThis,'fetch',async()=>answer(replies.shift()!));
  const tool=createExtractUiVisionTool({localVisionApi:endpoint,visionApiTimeoutMs:5000} as Config);
  const invoke=async(args:object)=>JSON.parse(await (tool as unknown as {execute(args:object):Promise<string>}).execute(args));
  const req={target:'second icon',pairedCheck:true};
  await assert.rejects(invoke({...req,pairedCheck:'yes'}),/pairedCheck.*boolean/);
  assert.equal((await invoke({pairedCheck:true})).status,'FAILED');
  for (const option of ['contextCheck','quorumCheck','focusCheck','adaptiveCheck']) {
    assert.equal((await invoke({...req,[option]:true})).status,'FAILED');
  }
  assert.equal(images.length,6);
  const ok=await invoke(req);
  assert.equal(ok.status,'SUCCESS');
  assert.equal(ok.state_anchor.evidence,'paired-crop');
  assert.equal(ok.state_anchor.elements.length,1);
  assert.deepEqual(ok.state_anchor.elements[0].center_normalized,{x:.65,y:.5});
  assert.ok(!('alternativeNormalized' in ok.state_anchor));
  const bad=await invoke(req);
  assert.equal(bad.state_anchor.error,'stale-frame');
  assert.equal(bad.state_anchor.elements,undefined);
  assert.equal((await invoke({...req,pairedCheck:false})).state_anchor.evidence,'two-views');
  assert.deepEqual([images,replies],[[],[]]);
});

test('extract_ui_vision never publishes a stale or unconfirmed location', async t => {
  const [a, b] = await Promise.all([frame(), frame('red')]);
  const images = [a, a, a, b, a];
  const answers = ['[500,500]', '[382,619]', '[500,500]', '[382,619]', '[-1,-1]'];
  t.mock.method(system, 'captureScreen', async () => images.shift());
  t.mock.method(globalThis, 'fetch', async () => answer(answers.shift()!));
  const invoke = async (target?: string, localVisionApi = endpoint) => {
    const tool = createExtractUiVisionTool({ localVisionApi, visionApiTimeoutMs: 5000 } as Config);
    return JSON.parse(await (tool as unknown as { execute(a: object): Promise<string> }).execute(target === undefined ? {} : { target }));
  };
  assert.equal((await invoke()).status, 'FAILED');
  assert.equal((await invoke('find', 'https://external.invalid')).status, 'FAILED');
  assert.equal(images.length, 5);
  const good = await invoke('icon');
  assert.equal(good.state_anchor.evidence, 'two-views');
  assert.deepEqual(good.state_anchor.elements[0].center_normalized, { x: 0.5, y: 0.5 });
  assert.match(JSON.stringify(await invoke('icon')), /stale-frame/);
  assert.match(JSON.stringify(await invoke('icon')), /refused/);
  assert.deepEqual([images.length, answers.length], [0, 0]);
});
