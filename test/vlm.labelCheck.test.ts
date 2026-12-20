import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import * as check from '../src/vlm/labelCheck.ts';
import * as ocr from '../src/textReader.ts';
import { getSharp } from '../src/_legacyDeps.ts';
import { system } from '../src/system.ts';
import { createExtractUiVisionTool } from '../src/tools/extractUiVision.ts';
import type { Config } from '../src/config.ts';

const require = createRequire(import.meta.url);
const size = { width: 400, height: 200 };
const point = { x: 200, y: 100 };

function word(text: string, x0 = 173, x1 = 227, y = 100): ocr.OcrWord {
  return { text, confidence: 81,
    bbox_normalized: { x0: x0 / 400, x1: x1 / 400, y0: (y - 6) / 200, y1: (y + 6) / 200 },
    center_normalized: { x: (x0 + x1) / 800, y: y / 200 } };
}

const packages = [
  { name: 'source', check, ocr, system, createExtractUiVisionTool },
  { name: 'release', check: require('../dist/vlm/labelCheck.js') as typeof check,
    ocr: require('../dist/textReader.js') as typeof ocr, system: require('../dist/system.js').system as typeof system,
    createExtractUiVisionTool: require('../dist/tools/extractUiVision.js').createExtractUiVisionTool as typeof createExtractUiVisionTool },
];

for (const pkg of packages) {
  test(pkg.name + ' requires exact, measured literal text aligned with the landing', () => {
    const region = pkg.check.labelRegion(size, point, 'OK');
    assert.deepEqual(region, { x0: 105, x1: 295, y0: 79, y1: 121 });
    assert.deepEqual(pkg.check.labelRegion(size, point, 'OK', true), { x0: 74, x1: 326, y0: 67, y1: 133 });
    const matches = (label: string, ...words: ocr.OcrWord[]) =>
      pkg.check.supportsLabel(words, size, point, region, label);
    for (const invalid of ['', ' ', 'OK\n', 'S\u200bave', 'A\u202eB', 'x'.repeat(81), '\ud800', '…']) {
      assert.equal(pkg.check.validLabel(invalid), false);
    }
    assert.ok(matches('OK', word('OK')));
    assert.ok(matches('Café', word('Cafe\u0301')));
    assert.ok(matches('Save as', word('Save', 169, 198), word('as', 202, 220)));
    assert.ok(matches('打开', word('打', 188, 199), word('开', 200, 211)));
    for (const token of ['Okay', 'ok', 'ΟK', 'OK!', 'OK2', 'O K']) assert.ok(!matches('OK', word(token)));
    assert.ok(!matches('Save as', word('Save', 169, 192), word('as', 208, 222)));
    assert.ok(!matches('Save as', word('Save', 169, 198), word('as', 202, 220, 110)));
    assert.ok(!matches('OK', word('OK', 220, 227), word('No')));
    assert.ok(!matches('OK', word('OK', 185, 215, 111)));
    assert.ok(!matches('OK', word('OK', 108, 217)));
    assert.ok(!matches('OK', word('OK', 190, 292)));
    assert.ok(!matches('OK', word('OK'), word('OK', 174, 225)));
    assert.ok(matches('OK', word('OK'), word('OK', 243, 279)));
    assert.ok(!matches('OK', word('OK', 149, 177), word('OK', 221, 252)));
    assert.ok(!matches('OK', { ...word('OK'), confidenceAssumed: true }));
    for (const confidence of [0, -1, NaN, Infinity, 101]) {
      assert.ok(!matches('OK', { ...word('OK'), confidence }));
    }
  });

  test(pkg.name + ' infers a stable token extent only from separated pixels', async () => {
    const sharp = await getSharp();
    const signal = AbortSignal.timeout(5000);
    const area = pkg.check.labelRegion(size, point, 'OK', true);
    const rect = (x: number, w: number, y = 90, h = 20, fill = 'black') =>
      '<rect x="' + x + '" y="' + y + '" width="' + w + '" height="' + h + '" fill="' + fill + '"/>';
    const render = (svg: string) => sharp(Buffer.from('<svg width="400" height="200">' +
      rect(0, 400, 0, 200, 'white') + svg + '</svg>')).png().toBuffer();
    const token = rect(184, 32);
    const region = async (other: string) => pkg.check.isolatedLabelRegion(
      await render(token + other), size, point, area, signal);
    const crop = { x0: 179, y0: 85, x1: 221, y1: 115 };
    assert.deepEqual(await region(''), crop);
    assert.deepEqual(await region(rect(218, 2, 65, 70)), crop);
    assert.deepEqual(await region(rect(221, 15, 90, 20, 'blue')), crop);
    // Preserve punctuation even past an eight-pixel gap. Keep nearby monochrome suffixes.
    assert.deepEqual(await region(rect(224, 2)), { ...crop, x1: 231 });
    assert.deepEqual(await region(rect(221, 15)), { ...crop, x1: 241 });
    assert.equal(await region(rect(216, 2, 65, 70)), null);
    assert.equal(await region(rect(200, 2, 65, 70)), null);
    assert.equal(await region(rect(81, 112)), null);
    assert.equal(await region(rect(207, 4, 108, 11) + rect(210, 12, 117, 2)), null);
    const transparent = await sharp({ create: { ...size, channels: 4, background: '#0000' } }).png().toBuffer();
    assert.equal(await pkg.check.isolatedLabelRegion(transparent, size, point, area, signal), null);
    const frame = await render(token);
    assert.equal(await pkg.check.isolatedLabelRegion(frame, size, point, { ...area, x1: 401 }, signal), null);
    assert.equal(await pkg.check.isolatedLabelRegion(frame, size, { x: 200, y: 70 }, area, signal), null);
    await assert.rejects(pkg.check.isolatedLabelRegion(frame, size, point, area, AbortSignal.abort()), /abort/i);
  });

  test(pkg.name + ' isolation is opt-in, keeps the original point and rechecks the search region', async t => {
    const sharp = await getSharp();
    const image = await sharp(Buffer.from('<svg width="400" height="200"><rect width="400" height="200" fill="white"/>' +
      '<rect x="184" y="90" width="32" height="20"/></svg>')).png().toBuffer();
    const stale = await sharp(image).composite([{ input: Buffer.from(
      '<svg width="400" height="200"><rect x="322" y="90" width="3" height="3"/></svg>') }]).png().toBuffer();
    let reads = 0, calls = 0, captures = 0, after = image, text = 'OK';
    await pkg.ocr.disposeOcr();
    pkg.ocr._setWorkerFactory_forTest(async () => ({
      async recognize(montage) {
        reads++;
        const small = (await sharp(montage as Buffer).metadata()).width === 112;
        return { data: { text: '', confidence: 98, words: small ? [{
          text, confidence: 94, bbox: { x0: 24, x1: 88, y0: 24, y1: 64 },
        }] : [] } };
      },
      async terminate() {},
    }));
    t.after(async () => { pkg.ocr._setWorkerFactory_forTest(null); await pkg.ocr.disposeOcr(); });
    t.mock.method(globalThis, 'fetch', async () => Response.json({
      choices: [{ finish_reason: 'stop', message: { content: calls++ % 2 ? '[382,619]' : '[500,500]' } }],
    }));
    t.mock.method(pkg.system, 'captureScreen', async () => captures++ ? after : image);
    const tool = pkg.createExtractUiVisionTool({ localVisionApi: 'http://127.0.0.1:18941/v1/chat/completions',
      ocrLang: 'eng', enableOcr: true, visionApiTimeoutMs: 5000 } as Config);
    const invoke = async (args: object) => {
      captures = 0;
      return JSON.parse(await (tool as unknown as { execute(a: object): Promise<string> }).execute(args));
    };
    const args = { target: 'button OK', requiredLabel: 'OK', isolateLabel: true };
    assert.equal((await invoke({ isolateLabel: true, target: 'OK' })).status, 'FAILED');
    await assert.rejects(invoke({ ...args, isolateLabel: 'true' }), /isolateLabel.*boolean/);
    assert.equal(calls + captures + reads, 0);
    assert.equal((await invoke({ ...args, isolateLabel: false })).state_anchor.error, 'label-unconfirmed');
    assert.equal((await invoke({ ...args, requiredLabel: 'OK now' })).state_anchor.error, 'label-unconfirmed');
    assert.equal(reads, 4);
    const success = (await invoke(args)).state_anchor;
    assert.equal(success.labelIsolated, true);
    assert.equal(success.labelChecked, true);
    assert.deepEqual(success.elements, [{ center_normalized: { x: 0.5, y: 0.5 } }]);
    assert.deepEqual([captures, calls, reads], [2, 6, 7]);
    after = stale;
    const rejected = (await invoke(args)).state_anchor;
    assert.equal(rejected.error, 'stale-frame');
    assert.ok(!rejected.elements && !rejected.labelIsolated);
    text = 'OK2';
    assert.equal((await invoke(args)).state_anchor.error, 'label-unconfirmed');
    assert.equal(captures, 1);
  });

  test(pkg.name + ' dark text crops are inverted locally without mutating the source', async () => {
    const sharp = await getSharp();
    await pkg.ocr.disposeOcr();
    const sampled: number[] = [];
    pkg.ocr._setWorkerFactory_forTest(async () => ({
      async recognize(image) {
        const center = await sharp(image as Buffer).extract({ left: 73, top: 39, width: 1, height: 1 })
          .grayscale().raw().toBuffer();
        sampled.push(center[0]);
        return { data: { text: '', confidence: 0, words: [] } };
      },
      async terminate() {},
    }));
    try {
      for (const background of ['#141414', '#cdcdcd']) {
        const original = await sharp({ create: { ...size, channels: 3, background } }).png().toBuffer();
        const before = Buffer.from(original);
        const regions = [pkg.check.labelRegion(size, point, 'label')];
        await pkg.ocr.readTextControlRegions(original, regions, 'eng', undefined, { offline: true, normalizePolarity: true });
        await pkg.ocr.readTextControlRegions(original, regions, 'eng');
        assert.ok(before.equals(original));
      }
      assert.deepEqual(sampled, [235,20,205,205]);
    } finally {
      pkg.ocr._setWorkerFactory_forTest(null);
      await pkg.ocr.disposeOcr();
    }
  });

  test(pkg.name + ' never falls back to a network language download', async () => {
    const sharp = await getSharp();
    const image = await sharp({ create: { ...size, channels: 3, background: 'white' } }).png().toBuffer();
    const signal = AbortSignal.timeout(2000);
    const read = (lang: string) => pkg.ocr.readTextControlRegions(image, [pkg.check.labelRegion(size, point, 'OK')], lang, signal, { offline: true });
    await assert.rejects(read('../eng'), /Invalid OCR language/);
    await assert.rejects(read('absent_dsh_ocr'), /ENOENT/);
    await pkg.ocr.disposeOcr();
  });

  test(pkg.name + ' checks the actual crop winner, including distant text pixels on the second capture', async t => {
    const sharp = await getSharp();
    const image = await sharp({ create: { ...size, channels: 3, background: 'white' } }).png().toBuffer();
    const change = async (x: number) => sharp(image).composite([{ input: Buffer.from(
      '<svg width="400" height="200"><rect x="' + x + '" y="100" width="3" height="5" fill="black"/></svg>') }]).png().toBuffer();
    let after = image, captures = 0, calls = 0, reads = 0;
    let recognized = 'OK', wait = false, error = false;
    let resume!: () => void;
    await pkg.ocr.disposeOcr();
    pkg.ocr._setWorkerFactory_forTest(async lang => {
      assert.equal(lang, 'eng');
      return {
        async recognize(montage) {
          reads++;
          if (wait) await new Promise<void>(resolve => { resume = resolve; });
          if (error) throw Error('private detail');
          // The candidate is at x=222. A label centered 20px to its left is wrong.
          const wide = (await sharp(montage as Buffer).metadata()).width === 532;
          const start = (recognized === 'wrong-point' ? 151 : 191) + (wide ? 62 : 0);
          const dy = wide ? 24 : 0;
          return { data: { text: '', confidence: 98, words: [{
            text: recognized === 'wrong-point' || (wide && recognized === 'retry') ? 'OK' : recognized, confidence: 95,
            bbox: { x0: start, x1: start + 26, y0: 45 + dy, y1: 67 + dy },
          }] } };
        },
        async terminate() {},
      };
    });
    t.after(async () => { pkg.ocr._setWorkerFactory_forTest(null); await pkg.ocr.disposeOcr(); });
    const replies = ['[500,500]', '[482,625]', '[609,445]'];
    t.mock.method(globalThis, 'fetch', async () => Response.json({
      choices: [{ finish_reason: 'stop', message: { content: replies[calls++ % 3] } }],
    }));
    let samples: Buffer[] = [];
    t.mock.method(pkg.system, 'captureScreen', async () => { captures++; return samples.shift(); });
    const ask = { target: 'button OK', requiredLabel: 'OK', contextCheck: true, quorumCheck: true };
    async function invoke(args: object, enableOcr = true, visionApiTimeoutMs = 5000) {
      samples = [image, after];
      const tool = pkg.createExtractUiVisionTool({ localVisionApi: 'http://127.0.0.1:18941/v1/chat/completions',
        ocrLang: 'eng', enableOcr, visionApiTimeoutMs } as Config);
      return JSON.parse(await (tool as unknown as { execute(a: object): Promise<string> }).execute(args));
    }
    assert.equal((await invoke(ask, false)).status, 'FAILED');
    assert.equal((await invoke({ requiredLabel: 'OK' })).status, 'FAILED');
    assert.equal((await invoke({ ...ask, requiredLabel: ' ' })).status, 'FAILED');
    assert.equal(captures + calls + reads, 0);
    const result = await invoke(ask);
    assert.equal(result.state_anchor.labelChecked, true);
    assert.equal(result.state_anchor.evidence, 'crop-context-agreement');
    assert.deepEqual(result.state_anchor.elements, [{ center_normalized: { x: 222 / 400, y: 0.5 } }]);
    assert.deepEqual([captures,calls,reads], [2,3,1]);
    recognized = 'OK2';
    const rejected = await invoke(ask);
    assert.equal(rejected.state_anchor.error, 'label-unconfirmed');
    assert.ok(!rejected.state_anchor.elements);
    assert.doesNotMatch(JSON.stringify(rejected), /OK2/);
    recognized = 'wrong-point';
    assert.equal((await invoke(ask)).state_anchor.error, 'label-unconfirmed');
    recognized = 'OK';
    after = await change(303);
    assert.equal((await invoke(ask)).state_anchor.error, 'stale-frame');
    assert.equal((await invoke({ target: ask.target, contextCheck: true, quorumCheck: true })).status, 'SUCCESS');
    assert.equal(reads, 6);
    recognized = 'retry';
    after = image;
    assert.equal((await invoke(ask)).state_anchor.labelChecked, true);
    assert.equal(reads, 8);
    after = await change(340); // Outside the narrow crop's tiles, inside the wider crop.
    assert.equal((await invoke(ask)).state_anchor.error, 'stale-frame');
    recognized = 'OK';
    after = await change(395);
    assert.equal((await invoke(ask)).status, 'SUCCESS');
    error = true;
    const failed = await invoke(ask);
    assert.equal(failed.state_anchor.error, 'label-unavailable');
    assert.doesNotMatch(JSON.stringify(failed), /private detail/);
    error = false;
    wait = true;
    const keepAlive = setTimeout(() => resume?.(), 2000);
    try {
      const expired = await invoke(ask, true, 250);
      assert.equal(expired.state_anchor.error, 'timeout');
      assert.ok(!expired.state_anchor.elements);
      resume?.();
    } finally {
      clearTimeout(keepAlive);
    }
  });
}
