// Offline test harness. Each saved reply is bound to its exact request body.
// Only the image and task description are passed to a predictor.
import { createInterface } from 'node:readline';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import assert from 'node:assert/strict';

const { isPointEndpoint, locateScreenTarget } = await import(pathToFileURL(resolve(process.argv[2], 'vlm/pointGrounding.js')).href);
const phase = process.argv[3];
assert(['base', 'compare', 'audit'].includes(phase));
const endpoint = phase === 'audit' ? 'http://127.0.0.1:17271/v1/chat/completions' : process.env.DSH_POINT_ENDPOINT;
assert(isPointEndpoint(endpoint));
const hash = body => createHash('sha256').update(body).digest('hex');
const live = globalThis.fetch;

for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
  const { image, instruction, saved } = JSON.parse(line);
  const frame = Buffer.from(image, 'base64');
  const history = [], opts = { endpoint, target: instruction, timeoutMs: 30000 };
  const start = performance.now();
  async function run(verify, prefix, budget = 0) {
    let pos = 0;
    const trace = [];
    globalThis.fetch = async (url, init) => {
      assert.equal(url, endpoint);
      const digest = hash(init.body);
      let record = prefix[pos++];
      if (!record) {
        assert(phase !== 'audit' && budget-- > 0, 'Unexpected inference request');
        const response = await live(url, init);
        assert(response.ok);
        const choices = (await response.json()).choices;
        assert(choices.length === 1 && choices[0].finish_reason === 'stop' && choices[0].message.tool_calls == null);
        const text = choices[0].message.content;
        assert(typeof text === 'string' && text.length <= 80);
        record = { digest, text };
        history.push({ ...record, ms: Math.round(performance.now() - start) });
      }
      assert.equal(record.digest, digest);
      trace.push(record.digest);
      return Response.json({ choices: [{ finish_reason: 'stop', message: { content: record.text } }] });
    };
    const r = await locateScreenTarget(frame, { ...opts, verify });
    if (!r.ok) assert(['refused', 'disagreement'].includes(r.reason), 'Invalid response or replay: ' + r.reason);
    assert(pos >= prefix.length && pos === trace.length);
    return { output: r.ok ? [r.point.x, r.point.y] : r.reason, evidence: r.evidence ?? null, calls: pos };
  }
  try {
    const base = saved?.base ?? [];
    const context = await run('context', base, phase === 'base' ? 3 : 0);
    const source = saved?.base ?? history;
    const single = await run(false, source.slice(0, 1));
    const strict = await run(true, source.slice(0, 2));
    const common = { frame: hash(frame), instruction: hash(instruction), single, strict, context };
    if (phase === 'base') {
      process.stdout.write(JSON.stringify({ ...common, base: history }) + '\n');
      continue;
    }
    for (const key of Object.keys(common)) assert.deepEqual(common[key], saved[key]);
    const prefix = source.slice(0, 2);
    const focus = await run('focus', [...prefix, ...(saved.extra ?? [])], phase === 'compare' ? 1 : 0);
    if (strict.output !== 'disagreement') assert.deepEqual(focus, strict);
    assert.equal(focus.calls, context.calls);
    if (phase === 'audit') assert.deepEqual(focus, saved.focus);
    process.stdout.write(JSON.stringify({ focus, extra: phase === 'compare' ? history : saved.extra }) + '\n');
  } finally { globalThis.fetch = live; }
}
