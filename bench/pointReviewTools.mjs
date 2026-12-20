// The release read-only tool receives captures from an isolated browser and
// the exact previously recorded model replies. It cannot dispatch input.
import { createHash } from 'node:crypto';
import { createInterface } from 'node:readline';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';

process.env.DSH_FORCE_LEGACY_SYSTEM = '1';
const localVisionApi = 'http://127.0.0.1:18941/v1/chat/completions';
const load = f => import(pathToFileURL(resolve(process.argv[2],f)));
const {system} = await load('system.js');
const {createExtractUiVisionTool} = await load('tools/extractUiVision.js');
const tool = createExtractUiVisionTool({localVisionApi,visionApiTimeoutMs:15000});
const review = process.argv[3] === 'checked';
const pixels = process.argv[3] === 'pixels';
const hash = v => createHash('sha256').update(v).digest('hex');
const reader = createInterface({input:process.stdin,crlfDelay:Infinity})[Symbol.asyncIterator]();
const send = r => console.log(JSON.stringify(r));
for (const method of Object.keys(system)) {
  if (typeof system[method] === 'function') system[method] = () => { throw Error('Unexpected port ' + method); };
}
for (;;) {
  const line = await reader.next();
  if (line.done) break;
  const {target,trace} = JSON.parse(line.value);
  let captures = 0, cursor = 0, frame;
  system.captureScreen = async () => {
    assert.ok(++captures <= 2);
    send({capture:true});
    const image = Buffer.from(JSON.parse((await reader.next()).value),'base64');
    if (!frame) frame = hash(image);
    assert.equal(hash(image),frame);
    return image;
  };
  globalThis.fetch = async (url,init) => {
    assert.equal(url,localVisionApi);
    const {digest,text,finish} = trace[cursor++];
    assert.equal(hash(init.body),digest);
    return Response.json({choices:[{message:{content:text},finish_reason:finish}]});
  };
  const result = JSON.parse(await tool.execute({target,...(pixels ? {pixelCheck:true} : {}),...(review ? {actionabilityCheck:true} : {})}));
  const anchor = result.state_anchor;
  assert.equal(cursor,trace.length);
  if (result.status === 'FAILED') {
    assert.ok(captures === 1 && !anchor?.elements);
    send({reason:anchor.error,point:null,frame});
  } else {
    assert.equal(result.status,'SUCCESS');
    assert.equal(anchor.frame_sha256,frame);
    assert.equal(captures,2);
    assert.equal(anchor.actionabilityChecked === true,review);
    assert.equal(anchor.pixelChecked === true,pixels || review);
    const {x,y} = anchor.elements[0].center_normalized;
    const point = [320*x,320*y];
    assert.ok(point.every(n=>Number.isInteger(n) && n>=0 && n<320));
    send({reason:null,point,frame});
  }
}
