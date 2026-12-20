// The driver receives only PNG bytes and an instruction. Both dist builds see
// the same model outputs for byte-identical requests. No UI or input ports.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createInterface } from 'node:readline';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
const load = s => import(pathToFileURL(resolve(s, 'vlm/pointGrounding.js')));
const [previous, current] = await Promise.all(process.argv.slice(2, 4).map(load));
const live = process.argv[4] === 'live';
const endpoint = live ? process.env.DSH_POINT_ENDPOINT : 'http://127.0.0.1:18941/v1/chat/completions';
assert.ok(current.isPointEndpoint(endpoint));
const request = globalThis.fetch;
const hash = s => createHash('sha256').update(s).digest('hex');
const point = r => r.ok ? [r.point.x, r.point.y] : r.reason;
for await (const line of createInterface({input: process.stdin})) {
  const {image, target, replay} = JSON.parse(line);
  assert.equal(live, replay === undefined);
  const inputs = Buffer.from(image, 'base64');
  const opts = {endpoint, target, timeoutMs: 60000, verify: true};
  const trace = [];
  let step = 0;
  async function respond(url, init) {
    assert.ok(url === endpoint && init.redirect === 'error' && init.method === 'POST');
    const digest = hash(init.body);
    if (step === trace.length) {
      if (live) {
        const now = performance.now();
        const response = await request(url, init);
        assert.ok(response.ok);
        const json = await response.clone().json();
        assert.equal(json.choices.length, 1);
        const choice = json.choices[0];
        assert.ok(!choice.message.tool_calls && typeof choice.message.content === 'string');
        const raw = choice.message.content;
        // Store only protocol answers. Reject unrelated strings in public logs.
        const text = /^[\s\[\],0-9-]{1,64}$|^\s*(?:yes|no)[.!]?\s*$/i.test(raw) ? raw : '<invalid>';
        trace.push({digest, text, finish: choice.finish_reason, ms: Math.round(performance.now()-now)});
        step++;
        return response;
      }
      trace.push(replay[step]);
    }
    const row = trace[step++];
    assert.equal(row.digest, digest);
    return Response.json({choices:[{message:{content:row.text}, finish_reason:row.finish}]});
  }
  globalThis.fetch = respond;
  const started = performance.now();
  const checked = await current.locateScreenTarget(inputs, {...opts, actionabilityCheck:true});
  const ms = Math.round(performance.now()-started);
  if (!live) assert.equal(step, replay.length);
  const total = step;
  if (checked.ok) assert.equal(checked.actionabilityChecked,true);
  step = 0;
  const old = await previous.locateScreenTarget(inputs, opts);
  const first = step;
  assert.ok(first <= total && first > 0 && total <= first + 1);
  step = 0;
  const off = await current.locateScreenTarget(inputs, opts);
  assert.equal(first,step);
  assert.deepEqual(off,old);
  if (checked.ok || !old.ok) assert.deepEqual(point(checked),point(old));
  assert.equal(trace.length,total);
  const result = {baseline:point(old),checked:point(checked),baseCalls:first,trace};
  if (process.argv.includes('--pixels')) {
    step = 0;
    const pixels = await current.locateScreenTarget(inputs, {...opts,pixelCheck:true});
    assert.equal(step,first);
    assert.equal(trace.length,total);
    if (pixels.ok) assert.ok(pixels.pixelChecked && !pixels.actionabilityChecked);
    const expected = ['dimmed-region','weak-contrast'].includes(checked.reason) ? checked : old;
    assert.deepEqual(point(pixels),point(expected));
    result.pixels = point(pixels);
  }
  console.log(JSON.stringify(live ? {...result,ms} : result));
}
