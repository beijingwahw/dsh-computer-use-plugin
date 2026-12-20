// Only the capture port is supplied by the isolated browser harness.
// This process has no page handle, task identity, seed, DOM or ground truth.
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';

process.env.DSH_FORCE_LEGACY_SYSTEM = '1';
const load = name => import(pathToFileURL(resolve(process.argv[2], name)).href);
const { system } = await load('system.js');
const { isPointEndpoint } = await load('vlm/pointGrounding.js');
const { createExtractUiVisionTool } = await load('tools/extractUiVision.js');
const localVisionApi = process.env.DSH_POINT_ENDPOINT;
if (!isPointEndpoint(localVisionApi)) throw new Error('Loopback DSH_POINT_ENDPOINT required');
const tool = createExtractUiVisionTool({ localVisionApi, visionApiTimeoutMs: 30000 });
const contextCheck = process.env.DSH_BENCH_CONTEXT === '1';
const input = createInterface({ input: process.stdin, crlfDelay: Infinity })[Symbol.asyncIterator]();
const reply = obj => process.stdout.write(JSON.stringify(obj) + '\n');
while (true) {
  const { value, done } = await input.next();
  if (done) break;
  const { instruction, image } = JSON.parse(value);
  const initial = Buffer.from(image, 'base64');
  let captures = 0;
  system.captureScreen = async () => {
    if (++captures === 1) return initial;
    if (captures !== 2) throw new Error('Unexpected capture');
    reply({ sample: true });
    return Buffer.from(JSON.parse((await input.next()).value).image, 'base64');
  };
  const result = JSON.parse(await tool.execute({ target: instruction, ...(contextCheck ? { contextCheck } : {}) }));
  const a = result.state_anchor;
  if (result.status === 'FAILED') {
    reply({ point: null, reason: a.error });
    continue;
  }
  const allowed = a.evidence === 'two-views' || (contextCheck && a.evidence === 'context-agreement');
  if (!allowed || captures !== 2 ||
      a.frame_sha256 !== createHash('sha256').update(initial).digest('hex')) {
    throw new Error('Missing verification');
  }
  const { x, y } = a.elements[0].center_normalized;
  if (![x, y].every(n => Number.isFinite(n) && n >= 0 && n < 1)) throw new Error('Out-of-view point');
  reply({ point: [x, y], reason: null, ...(contextCheck ? { evidence: a.evidence } : {}) });
}
