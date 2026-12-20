import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { getEventListeners } from 'node:events';
import { setImmediate as nextTurn } from 'node:timers/promises';
import sharp from 'sharp';
import * as backend from '../src/physicalBackend.ts';
import * as textReader from '../src/textReader.ts';
import { TaskDeadline } from '../src/taskDeadline.ts';

const digest = (buf: Buffer) => createHash('sha256').update(buf).digest('hex');
const image = () => sharp({ create: { width: 100, height: 80, channels: 3, background: '#123456' } }).png().toBuffer();
const l1 = (name: string) => ({ source: 'L1-tree', role: 'button', name, rect: { x: 0.1, y: 0.1, width: 0.2, height: 0.1 } });
const l2 = (name: string) => ({ source: 'L2-ocr', role: 'text', name, score: 0.9, rect: { x: 0.1, y: 0.1, width: 0.2, height: 0.1 } });
const receipt = (buf: Buffer, name: string) => ({ image_sha256: digest(buf), width: 100, height: 80, elements: [l2(name)] });
const screenshot = (buf: Buffer) => ({ ok: true, value: {
  transport: 'base64', name: '', size: buf.length, shape: [80, 100, 3], dtype: 'uint8', stride: 300,
  format: 'PNG', width: 100, height: 80, captured_at: 1, image_base64: buf.toString('base64'),
  dhash: null, phash: null, region_dhash: null, unchanged: false, frame_id: null,
} });

afterEach(async () => {
  backend._setAdapterForTests(null);
  textReader._setServerOcrFailedAt_forTest(0);
  textReader._setWorkerFactory_forTest(null);
  await textReader.disposeOcr();
});

function gate() {
  let open!: () => void;
  const ready = new Promise<void>(resolve => { open = resolve; });
  return { ready, open };
}

const solid = (background: string) =>
  sharp({ create: { width: 48, height: 32, channels: 3, background } }).png().toBuffer();
const answer = (text: string) => ({ data: { text, confidence: 97, words: [
  { text, confidence: 97, bbox: { x0: 4, y0: 8, x1: 28, y1: 24 } },
] } });

test('one blocked worker receives A and C once each, never the cancelled B', async () => {
  const [a, b, c] = await Promise.all(['red','green','blue'].map(solid));
  const held = gate(), controller = new AbortController();
  let active = 0, peak = 0;
  const calls: string[] = [];
  textReader._setWorkerFactory_forTest(async () => ({
    async recognize(input) {
      const name = [a,b,c].findIndex(buf => buf.equals(input as Buffer));
      const label = ['A','B','C'][name]!;
      calls.push(label);
      peak = Math.max(peak, ++active);
      await held.ready;
      active--;
      return answer(label);
    },
    async terminate() {},
  }));
  const pending = Promise.all([
    textReader.readText(a), textReader.readText(Buffer.from(a), 'ENG'),
    textReader.readText(b, 'eng', controller.signal).catch(error => {
      assert.equal(error, controller.signal.reason);
      return null;
    }),
    textReader.readText(c), textReader.readText(Buffer.from(c)),
  ]);
  try {
    await nextTurn();
    controller.abort();
    await nextTurn();
    assert.deepEqual(calls, ['A']);
    assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
  } finally {
    held.open();
  }
  const results = await pending;
  assert.deepEqual(calls, ['A','C']);
  assert.equal(peak, 1);
  assert.deepEqual(results.map(r => r?.text), ['A','A',undefined,'C','C']);
  const first = results[0]!.words[0]!, second = results[1]!.words[0]!;
  first.text = 'mutated';
  first.center_normalized.x = 0;
  first.bbox_normalized.y0 = 0;
  assert.equal(second.text, 'A');
  assert.equal(second.center_normalized.x, 16/48);
  assert.equal(second.bbox_normalized.y0, 8/32);
  assert.equal((await textReader.readText(a)).text, 'A');
  assert.deepEqual(calls, ['A','C','A'], 'completed results are never cached');
});

test('an abandoned running frame cannot answer a new request for identical bytes', async () => {
  const frame = await image();
  const entered = gate(), held = gate(), controller = new AbortController();
  let calls = 0, inspected = 0;
  textReader._setWorkerFactory_forTest(async () => ({
    async recognize() {
      if (++calls !== 1) return answer('fresh');
      entered.open();
      await held.ready;
      return { get data() { inspected++; return answer('stale').data; } };
    },
    async terminate() {},
  }));
  const old = textReader.readText(frame, 'eng', controller.signal);
  await entered.ready;
  controller.abort();
  await assert.rejects(old, { name: 'AbortError' });
  const next = textReader.readText(frame);
  await nextTurn();
  assert.equal(calls, 1);
  held.open();
  assert.equal((await next).text, 'fresh');
  assert.deepEqual([calls,inspected], [2,0]);
});

test('a live peer survives cancellation while the queued caller keeps its own pixel snapshot', async () => {
  const frame = await image(), mutable = await solid('red');
  const wanted = digest(mutable);
  const entered = gate(), held = gate(), controller = new AbortController();
  const calls: string[] = [];
  textReader._setWorkerFactory_forTest(async () => ({
    async recognize(input) {
      calls.push(digest(input as Buffer));
      entered.open();
      await held.ready;
      return answer('ok');
    },
    async terminate() {},
  }));
  const first = textReader.readText(frame, 'eng', controller.signal);
  await entered.ready;
  const peer = textReader.readText(frame);
  const other = textReader.readText(mutable);
  mutable.fill(0);
  controller.abort();
  await assert.rejects(first, { name: 'AbortError' });
  held.open();
  assert.equal((await peer).text, 'ok');
  const fresh = await other;
  assert.equal(fresh.words[0].bbox_normalized.x0, 4/48);
  assert.deepEqual(calls, [digest(frame),wanted]);
});

test('implicit deadline removes queued work without poisoning the next reader', async () => {
  const frame = await image(), delayed = await solid('yellow');
  const held = gate(), entered = gate();
  let calls = 0;
  textReader._setWorkerFactory_forTest(async () => ({
    async recognize() {
      calls++;
      entered.open();
      await held.ready;
      return answer('ok');
    },
    async terminate() {},
  }));
  const first = textReader.readText(frame);
  await entered.ready;
  try {
    await assert.rejects(new TaskDeadline(40).observe('ocr', () => textReader.readText(delayed)),
      /deadline reached during ocr/);
  } finally {
    held.open();
  }
  await first;
  await nextTurn();
  assert.equal(calls, 1);
  assert.equal((await textReader.readText(delayed)).text, 'ok');
  assert.equal(calls, 2);
});

test('each queued reader checks its own task clock before dispatch, even before abort timers fire', async () => {
  const first = await image(), skipped = await solid('blue'), shared = await solid('yellow');
  const held = gate(), entered = gate();
  const seen: string[] = [];
  textReader._setWorkerFactory_forTest(async () => ({
    async recognize(bytes: Buffer) {
      seen.push(digest(bytes));
      entered.open();
      await held.ready;
      return answer('ok');
    },
    async terminate() {},
  }));
  let elapsed = 0;
  const initial = textReader.readText(first);
  await entered.ready;
  const expired = [skipped, shared].map(bytes => assert.rejects(
    new TaskDeadline(10_000, () => elapsed).observe('find', () =>
      textReader.readText(bytes, 'eng', new AbortController().signal)), /deadline reached during find/));
  const live = new TaskDeadline(10_000).observe('lookup', () => textReader.readText(shared));
  elapsed = 10_001;
  held.open();
  await Promise.all([initial, ...expired]);
  assert.equal((await live).text, 'ok');
  assert.deepEqual(seen, [digest(first), digest(shared)]);
});

test('a failed shared recognition releases the queue and supports a fresh retry', async () => {
  const frame = await image(), other = await solid('blue');
  let calls = 0;
  const controllers = [new AbortController(),new AbortController()];
  textReader._setWorkerFactory_forTest(async () => ({
    async recognize() {
      if (++calls === 1) throw new Error('shared failure');
      return answer('next');
    },
    async terminate() {},
  }));
  const [a,b,c] = await Promise.allSettled([
    ...controllers.map(ctrl => textReader.readText(frame, 'eng', ctrl.signal)),
    textReader.readText(other),
  ]);
  assert.deepEqual([a.status,b.status,c.status], ['rejected','rejected','fulfilled']);
  for (const ctrl of controllers) assert.equal(getEventListeners(ctrl.signal, 'abort').length, 0);
  assert.equal(calls, 2);
  assert.equal((await textReader.readText(frame)).text, 'next');
  assert.equal(calls, 3);
});

test('worker disposal rejects running and queued requests and isolates a replacement worker', async () => {
  const frame = await image(), other = await solid('blue');
  const entered = gate(), held = gate();
  let workers = 0, terminations = 0, initialCalls = 0;
  textReader._setWorkerFactory_forTest(async () => {
    const id = ++workers;
    return {
      async recognize() {
        if (id === 1) {
          initialCalls++;
          entered.open();
          await held.ready;
        }
        return answer(String(id));
      },
      async terminate() { terminations++; },
    };
  });
  const abandoned = Promise.allSettled([textReader.readText(frame), textReader.readText(other)]);
  await entered.ready;
  await textReader.disposeOcr();
  try {
    await nextTurn();
    const outcome = await Promise.race([abandoned, null]);
    assert.deepEqual(outcome?.map(v => v.status), ['rejected','rejected']);
    assert.equal((await textReader.readText(frame)).text, '2');
  } finally {
    held.open();
  }
  await nextTurn();
  assert.deepEqual([workers,terminations,initialCalls], [2,1,1]);
});

test('literal language strings cannot shadow a page segmentation mode or its offline pool', async () => {
  const frame = await image();
  const regions = [{ x0: 10, y0: 20, x1: 50, y1: 40 }];
  const created: string[] = [], modes: string[] = [];
  textReader._setWorkerFactory_forTest(async lang => {
    created.push(lang);
    return {
      async setParameters(args) { modes.push(args.tessedit_pageseg_mode); },
      async recognize() { return answer('ok'); },
      async terminate() {},
    };
  });
  await textReader.readText(frame, 'eng:psm6');
  await textReader.readTextControlRegions(frame, regions, 'eng');
  await textReader.readTextControlRegions(frame, regions, 'eng', undefined, { offline: true });
  assert.deepEqual(created, ['eng:psm6','eng','eng']);
  assert.deepEqual(modes, ['6','6']);
});

test('cancelling a worker waiter leaves the same-language initialization for the next reader', async () => {
  const buf = await image();
  const first = new AbortController(), second = new AbortController();
  const init = gate();
  let workers = 0, recognitions = 0, terminations = 0;
  textReader._setWorkerFactory_forTest(async () => {
    workers++;
    await init.ready;
    return {
      recognize: async () => { recognitions++; return { data: { text: 'kept', confidence: 97 } }; },
      terminate: async () => { terminations++; },
    };
  });
  const reason = new Error('observation expired');
  const cancelled = textReader.readText(buf, 'eng', first.signal).catch(error => error);
  const kept = textReader.readText(buf, 'eng', second.signal);
  first.abort(reason);
  try {
    await nextTurn();
    assert.equal(await Promise.race([cancelled, 'still waiting']), reason);
    assert.equal(getEventListeners(first.signal, 'abort').length, 0);
    assert.equal(recognitions, 0);
  } finally {
    init.open();
  }
  assert.equal((await kept).text, 'kept');
  assert.equal(getEventListeners(second.signal, 'abort').length, 0);
  assert.deepEqual([workers, recognitions, terminations], [1, 1, 0]);
});

for (const mode of ['control', 'full', 'fallback']) {
  test('aborted OCR stops waiting during recognition and discards a late result (' + mode + ')', async () => {
    const buf = await image();
    const entered = gate(), finish = gate();
    const controller = new AbortController();
    const { signal } = controller;
    let recognitions = 0, terminations = 0, lateReads = 0;
    textReader._setWorkerFactory_forTest(async () => ({
      recognize: async () => {
        recognitions++;
        entered.open();
        await finish.ready;
        if (mode === 'fallback') throw new Error('late recognition failure');
        return { get data() { lateReads++; return { text: 'stale', confidence: 97 }; } };
      },
      terminate: async () => { terminations++; },
    }));
    backend._setAdapterForTests({
      ocrImage: async () => ({ ok: false, error: { kind: 'transport_error', detail: 'offline' } }),
    } as never);
    const regions = Array.from({ length: 33 }, (_, x0) => ({ x0, y0: 0, x1: x0 + 32, y1: 32 }));
    const request = mode === 'fallback' ? textReader.readTextImage(buf, 'eng', signal)
      : mode === 'control' ? textReader.readTextControlRegions(buf, regions, 'eng', signal)
      : textReader.readText(buf, 'eng', signal);
    const result = request.catch(error => error);
    try {
      await entered.ready;
      controller.abort();
      await nextTurn();
      assert.equal(await Promise.race([result, 'still waiting']), signal.reason);
      assert.equal(getEventListeners(signal, 'abort').length, 0);
    } finally {
      finish.open();
    }
    await nextTurn();
    assert.deepEqual([recognitions, terminations, lateReads], [1, 0, 0]);
  });
}

test('OCR listener cleanup covers pre-abort, worker rejection, retry and synchronous recognition errors', async () => {
  const buf = await image();
  const controller = new AbortController();
  let builds = 0;
  textReader._setWorkerFactory_forTest(async () => {
    if (++builds === 1) throw new Error('worker unavailable');
    return { recognize() { throw new Error('invalid input'); }, terminate: async () => {} };
  });
  await assert.rejects(textReader.readText(buf, 'eng', AbortSignal.abort()), { name: 'AbortError' });
  assert.equal(builds, 0);
  for (const expected of [/worker unavailable/, /invalid input/]) {
    await assert.rejects(textReader.readText(buf, 'eng', controller.signal), expected);
    assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
  }
  assert.equal(builds, 2);
});

test('OCR reliability: L1-depth plus L2-fault falls back to exact-frame OCR instead of success-empty', async () => {
  const buf = await image();
  let captures = 0;
  backend._setAdapterForTests({
    getUiTree: async () => ({ ok: true, value: {
      funnel_depth: 'L1', fault: { source: 'L2', detail: 'capture failed' }, elements: [l1('Save')],
    } }),
    takeScreenshot: async () => { captures++; return screenshot(buf); },
    ocrImage: async () => ({ ok: true, value: receipt(buf, 'Save') }),
  } as never);
  const result = await textReader.readTextAny(undefined, 'eng');
  assert.equal(result.text, 'Save');
  assert.equal(captures, 1);
});

test('OCR reliability: old-service merged L1 words without score use exact-frame OCR', async () => {
  const buf = await image();
  backend._setAdapterForTests({
    getUiTree: async () => ({ ok: true, value: {
      funnel_depth: 'L1', fault: null, elements: [l1('Save')],
    } }),
    takeScreenshot: async () => screenshot(buf),
    ocrImage: async () => ({ ok: true, value: receipt(buf, 'Save') }),
  } as never);
  const result = await textReader.readTextAny(undefined, 'eng');
  assert.equal(result.text, 'Save');
});

test('OCR reliability: genuine empty tree does not trigger a second capture', async () => {
  let captures = 0;
  backend._setAdapterForTests({
    getUiTree: async () => ({ ok: true, value: { funnel_depth: 'empty', fault: null, elements: [] } }),
    takeScreenshot: async () => { captures++; throw new Error('must not capture'); },
  } as never);
  const result = await textReader.readTextAny(undefined, 'eng');
  assert.equal(result.text, '');
  assert.equal(captures, 0);
});

test('OCR reliability: exact-frame server failure falls back to legacy with the same buffer', async () => {
  const buf = await image();
  const seen: Buffer[] = [];
  textReader._setWorkerFactory_forTest(async () => ({
    recognize: async (input: Buffer) => {
      seen.push(Buffer.from(input));
      return { data: { text: 'legacy-save', words: [
        { text: 'legacy-save', confidence: 80, bbox: { x0: 10, y0: 20, x1: 50, y1: 60 } },
      ] } };
    },
    terminate: async () => {},
  } as never));
  backend._setAdapterForTests({
    getUiTree: async () => ({ ok: true, value: {
      funnel_depth: 'L1', fault: { source: 'L2', detail: 'capture failed' }, elements: [l1('Save')],
    } }),
    takeScreenshot: async () => screenshot(buf),
    ocrImage: async () => ({ ok: false, error: { kind: 'transport_error', detail: 'offline' } }),
  } as never);
  const result = await textReader.readTextAny(undefined, 'eng');
  assert.equal(result.text, 'legacy-save');
  assert.deepEqual(seen, [buf]);
});

test('OCR reliability: tesseract v7 blocks are requested and flattened into word coordinates', async () => {
  const buf = await image();
  const calls: unknown[][] = [];
  textReader._setWorkerFactory_forTest(async () => ({
    recognize: async (...args: unknown[]) => {
      calls.push(args);
      return { data: {
        text: 'Save Report',
        confidence: 90,
        blocks: [{ paragraphs: [{ lines: [{ words: [
          { text: 'Save', confidence: 91, bbox: { x0: 10, y0: 20, x1: 30, y1: 35 } },
          { text: 'Report', confidence: 89, bbox: { x0: 35, y0: 20, x1: 75, y1: 35 } },
        ] }] }] }],
      } };
    },
    terminate: async () => {},
  } as never));

  const result = await textReader.readText(buf, 'eng');
  assert.deepEqual(calls[0]?.slice(1), [{}, { blocks: true }]);
  assert.deepEqual(result.words.map(w => w.text), ['Save', 'Report']);
  assert.deepEqual(result.words[0]?.bbox_normalized, { x0: 0.1, y0: 0.25, x1: 0.3, y1: 0.4375 });
  assert.deepEqual(result.words[1]?.center_normalized, { x: 0.55, y: 0.34375 });
});

test('OCR reliability: control-region montage uses one sparse-layout pass and maps words back to source pixels', async () => {
  const buf = await image();
  const params: Record<string, unknown>[] = [];
  const calls: unknown[][] = [];
  textReader._setWorkerFactory_forTest(async () => ({
    setParameters: async (value: Record<string, unknown>) => { params.push(value); },
    recognize: async (...args: unknown[]) => {
      calls.push(args);
      return { data: {
        text: 'Save',
        confidence: 95,
        blocks: [{ paragraphs: [{ lines: [{ words: [
          { text: 'Save', confidence: 95, bbox: { x0: 20, y0: 20, x1: 88, y1: 48 } },
        ] }] }] }],
      } };
    },
    terminate: async () => {},
  } as never));

  const result = await textReader.readTextControlRegions(buf, [{ x0: 10, y0: 20, x1: 50, y1: 40 }], 'eng');
  assert.equal(calls.length, 1);
  assert.deepEqual(params, [{ tessedit_pageseg_mode: '6' }]);
  assert.deepEqual(calls[0]?.slice(1), [{}, { blocks: true }]);
  assert.deepEqual(result.words.map(w => w.text), ['Save']);
  assert.deepEqual(result.words[0]?.bbox_normalized, { x0: 0.13, y0: 0.2875, x1: 0.47, y1: 0.4625 });
  assert.deepEqual(result.words[0]?.center_normalized, { x: 0.3, y: 0.375 });
  assert.deepEqual(result.words[0]?.control_bbox_normalized, { x0: 0.1, y0: 0.25, x1: 0.5, y1: 0.5 });
});

test('OCR reliability: merging full-frame and control OCR preserves exact control provenance', () => {
  const full = { text: 'Save', confidence: 90, bbox_normalized: { x0: 0.12, y0: 0.3, x1: 0.2, y1: 0.4 }, center_normalized: { x: 0.16, y: 0.35 } };
  const control = { text: 'Save', confidence: 95, bbox_normalized: { x0: 0.12, y0: 0.3, x1: 0.2, y1: 0.4 }, center_normalized: { x: 0.16, y: 0.35 }, control_bbox_normalized: { x0: 0.1, y0: 0.25, x1: 0.5, y1: 0.5 } };
  const merged = textReader.mergeOcrResults({ text: 'Save', words: [full] }, { text: 'Save', words: [control] });
  assert.equal(merged.words.length, 1);
  assert.deepEqual(merged.words[0]?.control_bbox_normalized, control.control_bbox_normalized);
});

test('OCR reliability: callers can require exact-frame server OCR without legacy fallback', async () => {
  const buf = await image();
  let legacyCalls = 0;
  textReader._setWorkerFactory_forTest(async () => {
    legacyCalls++;
    throw new Error('legacy must not run');
  });
  backend._setAdapterForTests({
    ocrImage: async () => ({ ok: false, error: { kind: 'transport_error', detail: 'offline' } }),
  } as never);
  await assert.rejects(textReader.readTextImage(buf, 'eng', undefined, false), /transport_error/);
  assert.equal(legacyCalls, 0);
});
