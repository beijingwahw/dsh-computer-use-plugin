// Offline paired evaluation only. Replay the actual first and second responses
// so each comparator sees the *same* pixels, instruction and model samples.
import { createInterface } from 'node:readline';
import { createHash } from 'node:crypto';
import { isPointEndpoint, locateScreenTarget } from '../src/vlm/pointGrounding.ts';

const endpoint = process.env.DSH_POINT_ENDPOINT;
if (!isPointEndpoint(endpoint)) throw new Error('Expected a loopback endpoint');
const send = globalThis.fetch;
const hash = body => createHash('sha256').update(body).digest('hex');
const unpack = r => r.ok ? [r.point.x, r.point.y] : r.reason;

for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
  const { image, instruction } = JSON.parse(line);
  const frame = Buffer.from(image, 'base64');
  const opts = { endpoint, target: instruction, timeoutMs: 30000 };
  const samples = [];
  const started = performance.now();
  try {
    globalThis.fetch = async (url, init) => {
      const result = await send(url, init);
      samples.push({ hash: hash(init.body), response: result.clone(), ms: Math.round(performance.now() - started) });
      return result;
    };
    const context = await locateScreenTarget(frame, { ...opts, verify: 'context' });
    const elapsed = Math.round(performance.now() - started);
    async function replay(verify) {
      let pos = 0;
      globalThis.fetch = async (url, init) => {
        const s = samples[pos++];
        if (url !== endpoint || s?.hash !== hash(init.body)) throw new Error('Inconsistent replay');
        return s.response.clone();
      };
      return locateScreenTarget(frame, { ...opts, verify });
    }
    const single = await replay(false), strict = await replay(true);
    for (const r of [context, single, strict]) {
      if (!r.ok && !['disagreement', 'refused'].includes(r.reason)) throw new Error('Inference failed: ' + r.reason);
    }
    const calls = samples.length;
    if (calls !== (!single.ok ? 1 : strict.reason === 'disagreement' ? 3 : 2)) throw new Error('Unpaired calls');
    process.stdout.write(JSON.stringify({
      single: unpack(single), strict: unpack(strict), context: unpack(context),
      evidence: context.evidence ?? null, calls, elapsed, response_ms: samples.map(s => s.ms),
    }) + '\n');
  } finally {
    globalThis.fetch = send;
    for (const sample of samples) await sample.response.body?.cancel();
  }
}
