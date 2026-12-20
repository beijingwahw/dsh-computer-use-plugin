import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import sharp from 'sharp';
import * as backend from '../src/physicalBackend.ts';
import * as textReader from '../src/textReader.ts';
import { makeDefaultReadWords } from '../src/autonomy/runtime.perceive.ts';
import { PhysicalExecutionAdapterImpl } from '../src/physicalExecution/adapter.ts';

const digest = (buf: Buffer) => createHash('sha256').update(buf).digest('hex');
const image = (width = 100, height = 80, background = '#123456') =>
  sharp({ create: { width, height, channels: 3, background } }).png().toBuffer();
const element = (name = 'supplied-image', score: unknown = 0.75) => ({
  source: 'L2-ocr', role: 'text', name, score,
  rect: { x: 0.1, y: 0.25, width: 0.4, height: 0.5 },
});
const receipt = (buf: Buffer, elements = [element()], width = 100, height = 80) => ({
  image_sha256: digest(buf), width, height, elements,
});

function injectOcr(handler: (args: { imageBase64: string }) => Promise<unknown>) {
  const calls = { capture: 0, tree: 0, ocr: 0 };
  backend._setAdapterForTests({
    ocrImage: async (args: { imageBase64: string }) => { calls.ocr++; return handler(args); },
    getUiTree: async () => {
      calls.tree++;
      return { ok: true, value: { elements: [element('WRONG-FRAME')], funnel_depth: 'L2', fault: null } };
    },
    takeScreenshot: async () => { calls.capture++; throw new Error('must not capture'); },
  } as never);
  return calls;
}

function fakeLegacy(seen: Buffer[], fail = false) {
  textReader._setWorkerFactory_forTest(async () => ({
    recognize: async (buf: Buffer) => {
      seen.push(Buffer.from(buf));
      if (fail) throw new Error('offline OCR unavailable');
      return { data: { text: 'same-buffer', words: [
        { text: 'same-buffer', confidence: 80, bbox: { x0: 10, y0: 20, x1: 50, y1: 60 } },
      ] } };
    },
    terminate: async () => {},
  } as never));
}

afterEach(async () => {
  backend._setAdapterForTests(null);
  textReader._setServerOcrFailedAt_forTest(0);
  textReader._setWorkerFactory_forTest(null);
  await textReader.disposeOcr();
});

test('autonomous server OCR uses supplied bytes and their pixel domain, not live UI tree', async () => {
  const buf = await image();
  const legacy: Buffer[] = [];
  fakeLegacy(legacy);
  const calls = injectOcr(async args => {
    assert.deepEqual(Buffer.from(args.imageBase64, 'base64'), buf);
    return { ok: true, value: receipt(buf) };
  });
  const words = await makeDefaultReadWords('eng', { serverFirst: true })(buf);
  assert.deepEqual(words, [{ label: 'supplied-image', confidence: 0.75,
    bbox: { x0: 10, y0: 20, x1: 50, y1: 60 } }]);
  assert.deepEqual(calls, { ocr: 1, tree: 0, capture: 0 });
  assert.equal(legacy.length, 0);
});

for (const failure of ['unsupported', 'transport', 'wrong-digest', 'wrong-size', 'malformed', 'throw']) {
  test(`supplied-image OCR ${failure} falls back only to the original buffer`, async () => {
    const buf = await image();
    const seen: Buffer[] = [];
    fakeLegacy(seen);
    const calls = injectOcr(async () => {
      if (failure === 'throw') throw new Error('offline rejection');
      if (failure === 'unsupported' || failure === 'transport') {
        return { ok: false, error: { kind: 'transport_error', detail: failure } };
      }
      const value = receipt(buf);
      if (failure === 'wrong-digest') value.image_sha256 = '0'.repeat(64);
      if (failure === 'wrong-size') value.width++;
      return { ok: true, value: failure === 'malformed' ? {} : value };
    });
    const words = await makeDefaultReadWords('eng', { serverFirst: true })(buf);
    assert.equal(words[0]?.label, 'same-buffer');
    assert.deepEqual(seen, [buf]);
    assert.deepEqual(calls, { ocr: 1, tree: 0, capture: 0 });
  });
}

test('successful empty supplied-image OCR does not recapture or invoke legacy', async () => {
  const buf = await image();
  const seen: Buffer[] = [];
  fakeLegacy(seen);
  const calls = injectOcr(async () => ({ ok: true, value: receipt(buf, []) }));
  assert.deepEqual(await makeDefaultReadWords('eng', { serverFirst: true })(buf), []);
  assert.equal(seen.length, 0);
  assert.deepEqual(calls, { ocr: 1, tree: 0, capture: 0 });
});

test('unmeasured confidence and invalid geometry are not autonomous evidence', async () => {
  const buf = await image();
  const invalid = [null, undefined, NaN, Infinity, '0.9', -1, 2].map(score => element('unmeasured', score));
  invalid[1].score = undefined;
  const unstable = { ...element('low-agreement', 0.49), score_kind: 'cross-scale-iou' };
  const geometries = [
    { x: NaN, y: 0, width: 0.1, height: 0.1 },
    { x: -0.1, y: 0, width: 0.1, height: 0.1 },
    { x: 0.9, y: 0, width: 0.2, height: 0.1 },
    { x: 0, y: 0, width: 0, height: 0.1 },
  ];
  injectOcr(async () => ({ ok: true, value: receipt(buf, [
    element('measured'), ...invalid,
    unstable,
    ...geometries.map(rect => ({ ...element('invalid-box'), rect })),
    { ...element('wrong-source'), source: 'L1-tree' },
    element('   '),
  ]) }));
  const words = await makeDefaultReadWords('eng', { serverFirst: true })(buf);
  assert.deepEqual(words.map(w => [w.label, w.confidence]), [['measured', 0.75]]);
});

test('concurrent different image sizes retain separate identity and coordinates', async () => {
  const a = await image();
  const b = await image(200, 160, '#654321');
  let releaseA!: () => void;
  const waitA = new Promise<void>(resolve => { releaseA = resolve; });
  const calls = injectOcr(async args => {
    const buf = Buffer.from(args.imageBase64, 'base64');
    const isA = buf.equals(a);
    if (isA) await waitA;
    else releaseA();
    return { ok: true, value: receipt(buf, [element(isA ? 'A' : 'B')], isA ? 100 : 200, isA ? 80 : 160) };
  });
  const read = makeDefaultReadWords('eng', { serverFirst: true });
  const [wa, wb] = await Promise.all([read(a), read(b)]);
  assert.deepEqual(wa[0], { label: 'A', confidence: 0.75, bbox: { x0: 10, y0: 20, x1: 50, y1: 60 } });
  assert.deepEqual(wb[0], { label: 'B', confidence: 0.75, bbox: { x0: 20, y0: 40, x1: 100, y1: 120 } });
  assert.deepEqual(calls, { ocr: 2, tree: 0, capture: 0 });
});

test('both OCR engines unavailable rejects instead of inventing a new frame', async () => {
  const buf = await image();
  const seen: Buffer[] = [];
  fakeLegacy(seen, true);
  const calls = injectOcr(async () => ({ ok: false, error: { kind: 'ocr_unavailable', detail: 'disabled' } }));
  await assert.rejects(makeDefaultReadWords('eng', { serverFirst: true })(buf), /offline OCR unavailable/);
  assert.deepEqual(seen, [buf]);
  assert.deepEqual(calls, { ocr: 1, tree: 0, capture: 0 });
});

test('legacy-only autonomy preserves its supplied buffer without contacting the server', async () => {
  const buf = await image();
  const seen: Buffer[] = [];
  fakeLegacy(seen);
  const calls = injectOcr(async () => { throw new Error('server forbidden'); });
  const words = await makeDefaultReadWords('eng', { serverFirst: false })(buf);
  assert.equal(words[0]?.label, 'same-buffer');
  assert.deepEqual(seen, [buf]);
  assert.deepEqual(calls, { ocr: 0, tree: 0, capture: 0 });
});

for (const fallback of [false, true]) {
  test(`caller mutation cannot replace the image during ${fallback ? 'fallback' : 'server'} OCR`, async () => {
    const buf = await image();
    const original = Buffer.from(buf);
    const seen: Buffer[] = [];
    fakeLegacy(seen);
    const calls = injectOcr(async args => {
      assert.deepEqual(Buffer.from(args.imageBase64, 'base64'), original);
      return fallback
        ? { ok: false, error: { kind: 'ocr_unavailable', detail: 'disabled' } }
        : { ok: true, value: receipt(original) };
    });
    const pending = makeDefaultReadWords('eng', { serverFirst: true })(buf);
    buf.fill(0);
    const words = await pending;
    assert.equal(words[0]?.label, fallback ? 'same-buffer' : 'supplied-image');
    assert.deepEqual(seen, fallback ? [original] : []);
    assert.deepEqual(calls, { ocr: 1, tree: 0, capture: 0 });
  });
}

test('animated PNG is rejected before server or legacy OCR', async () => {
  const buf = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAACGFjVEwAAAACAAAAAPONk3AAAAAaZmNUTAAAAAAAAAAIAAAACAAAAAAAAAAAAAEAZAAAsAdcSAAAABJJREFUeJxj/M+AHTDhEB+kEgDNQQEP6EHibwAAABpmY1RMAAAAAQAAAAgAAAAIAAAAAAAAAAAAAQBkAAArdLacAAAAGGZkQVQAAAACeJxjZGD4z4ANMGEVHbQSAMtDAQ+LnnysAAAAAElFTkSuQmCC', 'base64');
  const seen: Buffer[] = [];
  fakeLegacy(seen);
  const calls = injectOcr(async () => { throw new Error('server forbidden'); });
  await assert.rejects(textReader.readTextImage(buf), /animated OCR image/);
  assert.deepEqual(seen, []);
  assert.deepEqual(calls, { ocr: 0, tree: 0, capture: 0 });
});

test('server image validation rejection cannot bypass into legacy OCR', async () => {
  const buf = await image();
  const seen: Buffer[] = [];
  fakeLegacy(seen);
  const calls = injectOcr(async () => ({ ok: false, error: { kind: 'invalid_args', detail: 'invalid image' } }));
  await assert.rejects(textReader.readTextImage(buf), error => error instanceof backend.PhysicalBackendError && error.kind === 'invalid_args');
  assert.deepEqual(seen, []);
  assert.deepEqual(calls, { ocr: 1, tree: 0, capture: 0 });
});

test('image OCR rejects unsupported images and byte/resize budgets before either engine', async () => {
  const seen: Buffer[] = [];
  fakeLegacy(seen);
  const calls = injectOcr(async () => { throw new Error('server forbidden'); });
  for (const buf of [Buffer.alloc(0), Buffer.alloc(16 * 1024 * 1024 + 1),
    await image(8193, 1), await image(4097, 10),
    Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>')]) {
    await assert.rejects(textReader.readTextImage(buf), /invalid or oversized OCR image/);
  }
  assert.deepEqual(seen, []);
  assert.deepEqual(calls, { ocr: 0, tree: 0, capture: 0 });
});

test('image OCR adapter sends bytes to the dedicated endpoint through HTTP', async () => {
  const buf = await image();
  const requests: Array<{ url?: string; method?: string; body: unknown }> = [];
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    requests.push({ url: req.url, method: req.method, body: JSON.parse(Buffer.concat(chunks).toString()) });
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ status: 'success', data: receipt(buf), latency_ms: 0 }));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  const adapter = new PhysicalExecutionAdapterImpl();
  adapter.configure({ baseUrl: `http://127.0.0.1:${port}/v1`, timeoutMs: 1000,
    keyPath: 'unused-offline-key', enableAuth: false });
  try {
    const result = await adapter.ocrImage({ imageBase64: buf.toString('base64') });
    assert.deepEqual(result, { ok: true, value: receipt(buf) });
    assert.deepEqual(requests, [{ url: '/v1/ocr_image', method: 'POST', body: { image_base64: buf.toString('base64') } }]);
  } finally {
    adapter.reset();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});
