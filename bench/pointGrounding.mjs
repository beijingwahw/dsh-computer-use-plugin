// Isolated evaluator. Only screenshot bytes and a natural-language query cross this boundary.
import { createInterface } from 'node:readline';
import { isPointEndpoint, locateScreenTarget } from '../src/vlm/pointGrounding.ts';

const endpoint = process.env.DSH_POINT_ENDPOINT;
if (!isPointEndpoint(endpoint)) throw new Error('Expected a loopback DSH_POINT_ENDPOINT');
const send = globalThis.fetch;
for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
  const { image, instruction } = JSON.parse(line);
  const frame = Buffer.from(image, 'base64');
  const options = { endpoint, target: instruction, timeoutMs: 30000 };
  // Pair the two arms on the identical first model output. No production
  // API for bypassing verification or retrieving a rejected proposal.
  let first, body;
  try {
    globalThis.fetch = async (url, init) => {
      const response = await send(url, init);
      first = response.clone();
      body = init.body;
      return response;
    };
    const start = performance.now();
    const proposal = await locateScreenTarget(frame, options);
    const middle = performance.now();
    let checked = proposal;
    if (proposal.ok) {
      globalThis.fetch = async (url, init) => {
        if (body === init.body) {
          body = undefined;
          return first;
        }
        return send(url, init);
      };
      checked = await locateScreenTarget(frame, { ...options, verify: true });
      if (body !== undefined) throw new Error('Could not reproduce the initial request');
    } else {
      await first?.body?.cancel();
    }
    const unpack = r => r.ok ? [r.point.x, r.point.y] : r.reason;
    process.stdout.write(JSON.stringify({
      single: unpack(proposal), checked: unpack(checked),
      single_ms: Math.round(middle - start), total_ms: Math.round(performance.now() - start),
    }) + '\n');
  } finally {
    globalThis.fetch = send;
  }
}
