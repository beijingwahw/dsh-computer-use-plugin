import { test as nodeTest, type TestFn, type TestOptions } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import sharp from 'sharp';
import {
  candidatePayload,
  frameCropBox,
  loadCases,
  parseArgs,
  relativeTargetBox,
  visibleInkBox,
} from '../bench/foveaRealScreenCrossFrameCore.mjs';

const execFileAsync = promisify(execFile);
const CHILD_TIMEOUT_MS = process.env.GITHUB_ACTIONS === 'true' ? 120_000 : 30_000;
const test = (
  name: string,
  optionsOrFn: TestOptions | TestFn,
  maybeFn?: TestFn,
) => typeof optionsOrFn === 'function'
  ? nodeTest(name, { concurrency: false }, optionsOrFn)
  : nodeTest(name, { ...optionsOrFn, concurrency: false }, maybeFn);
const sha256 = (value: Buffer | string) => createHash('sha256').update(value).digest('hex');

async function png(width = 320, height = 240, background = '#203040'): Promise<Buffer> {
  return sharp({ create: { width, height, channels: 3, background } }).png().toBuffer();
}

async function fixtureDir(): Promise<{ outDir: string; prior: Buffer; current: Buffer; truth: Buffer }> {
  const outDir = await mkdtemp(join(tmpdir(), 'dsh-fovea-real-screen-test-'));
  const fixtures = join(outDir, 'fixtures');
  await mkdir(fixtures, { recursive: true });
  const prior = await png();
  const current = await png(320, 240, '#405060');
  const truth = Buffer.from(JSON.stringify({
    priorTarget: { x0: 100, y0: 80, x1: 140, y1: 120 },
    target: { x0: 104, y0: 80, x1: 144, y1: 120 },
    width: 320,
    height: 240,
  }));
  await writeFile(join(fixtures, 'case-prior.png'), prior);
  await writeFile(join(fixtures, 'case-current.png'), current);
  await writeFile(join(fixtures, 'case-truth.json'), truth);
  await writeFile(join(outDir, 'fixture-manifest.json'), JSON.stringify([{
    caseId: 'case',
    family: 'real-screen-dynamic',
    targetDeltaPx: 4,
    priorFile: 'case-prior.png',
    currentFile: 'case-current.png',
    groundTruthFile: 'case-truth.json',
    priorFrameSha256: sha256(prior),
    currentFrameSha256: sha256(current),
    groundTruthSha256: sha256(truth),
    width: 320,
    height: 240,
  }]));
  return { outDir, prior, current, truth };
}

test('real-screen cross-frame probe: arguments and geometry helpers are deterministic', () => {
  assert.equal(parseArgs(['--runs', '2']).runs, 2);
  assert.equal(parseArgs(['--ocr-anchors']).ocrAnchors, true);
  assert.equal(parseArgs(['--replay-only', '--replay-from', 'saved']).replayFrom, resolve('saved'));
  assert.throws(() => parseArgs(['--replay-from', 'saved']), /requires --replay-only/);
  assert.throws(() => parseArgs(['--replay-only', '--offline-only']), /mutually exclusive/);
  assert.throws(() => parseArgs(['--runs', '0']), /1\.\.10/);
  assert.throws(() => parseArgs(['--unknown']), /unknown argument/);
  const crop = frameCropBox({ x: 100, y: 50, width: 800, height: 600 }, 1600, 900, 1920, 1080);
  assert.deepEqual(crop, { x0: 83, y0: 41, x1: 750, y1: 542 });
  const target = relativeTargetBox(
    { x: 500, y: 300, width: 120, height: 40 },
    { x: 100, y: 50, width: 800, height: 600 },
    crop!, 1600, 900, 1920, 1080,
  );
  assert.ok(target);
  assert.ok(Math.abs(target.x0 - 333.6666666666667) < 1e-9);
  assert.ok(Math.abs(target.y0 - 209) < 1e-9);
  assert.equal(frameCropBox({ x: 0, y: 0, width: 0, height: 1 }, 100, 100, 100, 100), null);
  assert.equal(relativeTargetBox({ x: 0, y: 0, width: 1, height: 1 }, { x: 0, y: 0, width: 1, height: 1 }, { x0: 0, y0: 0, x1: 1, y1: 1 }, 0, 1, 1, 1), null);
});

test('real-screen cross-frame probe: visible ink truth is derived independently inside the native control box', async () => {
  const raw = Buffer.alloc(100 * 100 * 3, 255);
  for (let y = 30; y < 40; y++) {
    for (let x = 10; x < 20; x++) {
      const offset = (y * 100 + x) * 3;
      raw[offset] = 0;
      raw[offset + 1] = 0;
      raw[offset + 2] = 0;
    }
  }
  const image = await sharp(raw, { raw: { width: 100, height: 100, channels: 3 } }).png().toBuffer();
  assert.deepEqual(await visibleInkBox(image, { x0: 0, y0: 0, x1: 100, y1: 100 }), { x0: 10, y0: 30, x1: 20, y1: 40 });
  assert.deepEqual(await visibleInkBox(image, { x0: 50, y0: 50, x1: 80, y1: 80 }), null);
});

test('real-screen cross-frame probe: candidate payload exposes labels without structured local evidence', () => {
  const payload = candidatePayload();
  assert.deepEqual(payload.map(item => item.label), ['TARGET', 'OCCLUDED']);
  assert.ok(payload.every(item => item.role === '' && item.source === 'uia'));
  assert.ok(payload.every(item => item.bbox.x0 === 0 && item.bbox.y0 === 0 && item.bbox.x1 === 1 && item.bbox.y1 === 1));
});

test('real-screen cross-frame probe: saved fixtures are hash-bound and fail closed on tampering', async () => {
  const { outDir, prior, current } = await fixtureDir();
  try {
    const cases = await loadCases(outDir);
    assert.equal(cases.length, 1);
    assert.equal(cases[0]!.family, 'real-screen-dynamic');
    assert.deepEqual(cases[0]!.priorImage, prior);
    assert.deepEqual(cases[0]!.currentImage, current);
    assert.equal(cases[0]!.target.bbox.x0, 104);
    assert.ok(cases[0]!.uiaPayload().every(item => item.role === ''));
    await writeFile(join(outDir, 'fixtures', 'case-current.png'), await png(320, 240, '#ffffff'));
    await assert.rejects(loadCases(outDir), /hash mismatch/);
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
});

test('real-screen cross-frame probe: manifest rejects path traversal and malformed truth', async () => {
  const { outDir } = await fixtureDir();
  try {
    const manifestPath = join(outDir, 'fixture-manifest.json');
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
    manifest[0].priorFile = '../escape.png';
    await writeFile(manifestPath, JSON.stringify(manifest));
    await assert.rejects(loadCases(outDir), /file name/);
    manifest[0].priorFile = 'case-prior.png';
    await writeFile(manifestPath, JSON.stringify(manifest));
    await writeFile(join(outDir, 'fixtures', 'case-truth.json'), JSON.stringify({ priorTarget: {}, target: {}, width: 0, height: 0 }));
    const truthHash = sha256(await readFile(join(outDir, 'fixtures', 'case-truth.json')));
    manifest[0].groundTruthSha256 = truthHash;
    await writeFile(manifestPath, JSON.stringify(manifest));
    await assert.rejects(loadCases(outDir), /truth is invalid/);
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
});

test('real-screen cross-frame benchmark: replay-from copies hash-bound fixtures and reuses saved replies across evidence modes', { skip: process.platform !== 'win32' || process.env.GITHUB_ACTIONS === 'true' ? 'requires an interactive Windows screen capture session' : false }, async () => {
  const { outDir: sourceDir } = await fixtureDir();
  const outDir = await mkdtemp(join(tmpdir(), 'dsh-fovea-real-screen-replay-'));
  try {
    const generator = join(sourceDir, 'generate-replay.mjs');
    const coreUrl = pathToFileURL(resolve(import.meta.dirname, '..', 'bench', 'foveaRealScreenCrossFrameCore.mjs')).href;
    const probeUrl = pathToFileURL(resolve(import.meta.dirname, '..', 'bench', 'probe-fovea-focus-production-cross-frame.mjs')).href;
    await writeFile(generator, `
      import { writeFile } from 'node:fs/promises';
      import { loadCases } from ${JSON.stringify(coreUrl)};
      import { runProductionArm } from ${JSON.stringify(probeUrl)};
      const sourceDir = ${JSON.stringify(sourceDir)};
      const cases = await loadCases(sourceDir);
      const recordings = [];
      const realClient = {
        configured: true,
        chatJson: async () => ({
          ok: true,
          value: { elements: [{ id: 'v1', label: 'TARGET', role: 'text', bbox: [100, 80, 140, 120], confidence: 1 }] },
          raw: '{"elements":[]}',
        }),
      };
      for (const arm of ['single', 'active', 'fovea', 'fovea-cross-frame']) {
        await runProductionArm({
          item: { ...cases[0] }, run: 1, arm, realClient, mode: 'real',
          cache: new Map(), seenRequests: new Set(), recordings,
          onNetwork: () => {}, timeoutMs: 1000, localEvidenceMode: 'none',
        });
      }
      await writeFile(sourceDir + '/raw-replies.json', JSON.stringify({ model: 'glm-4v-flash', recordings }));
      await writeFile(sourceDir + '/runs.json', JSON.stringify({ model: 'glm-4v-flash', runs: 1, evidenceDigest: '0'.repeat(64) }));
    `);
    await execFileAsync(process.execPath, [generator], {
      timeout: CHILD_TIMEOUT_MS,
      env: { ...process.env, NODE_V8_COVERAGE: '' },
    });
    const script = join(import.meta.dirname, '..', 'bench', 'probe-fovea-focus-real-screen-cross-frame.mjs');
    await execFileAsync(process.execPath, [
      script, '--runs', '1', '--replay-only', '--ocr-anchors',
      '--replay-from', sourceDir, '--out-dir', outDir,
    ], { timeout: CHILD_TIMEOUT_MS, env: { ...process.env, NODE_V8_COVERAGE: '' } });
    const report = JSON.parse(await readFile(join(outDir, 'summary-replay.json'), 'utf8'));
    assert.notEqual(report.status, 'FAIL');
    assert.equal(report.requestCount, 0);
    assert.equal(report.replayMatches, true);
    assert.equal(report.replayMode, 'same-reply-cross-mode');
    assert.equal(report.localEvidenceMode, 'ocr');
    assert.equal(report.localEvidenceInjected, true);
    assert.equal(report.boundaries.ocrAnchorRefinement, true);
    const copiedManifest = JSON.parse(await readFile(join(outDir, 'fixture-manifest.json'), 'utf8'));
    assert.equal(copiedManifest[0].localEvidenceMode, 'ocr');
    assert.equal(copiedManifest[0].localEvidenceInjected, true);
  } finally {
    await rm(sourceDir, { recursive: true, force: true });
    await rm(outDir, { recursive: true, force: true });
  }
});

test('real-screen cross-frame benchmark: offline CLI validates saved fixtures without VLM calls', async () => {
  const { outDir } = await fixtureDir();
  try {
    const script = join(import.meta.dirname, '..', 'bench', 'probe-fovea-focus-real-screen-cross-frame.mjs');
    await execFileAsync(process.execPath, [script, '--offline-only', '--out-dir', outDir], {
      timeout: CHILD_TIMEOUT_MS,
      env: { ...process.env, NODE_V8_COVERAGE: '' },
    });
    const report = JSON.parse(await readFile(join(outDir, 'offline-check.json'), 'utf8'));
    assert.equal(report.status, 'PASS');
    assert.equal(report.requestCount, 0);
    assert.equal(report.realScreenCapture, true);
    assert.equal(report.cases, 1);
    assert.equal(report.priorSourceKind, 'real-screen-frame-1');
    assert.equal(report.groundTruthUsedForPrior, false);
    assert.equal(report.sceneSemanticsScripted, true);
    assert.equal(report.boundaries.topLevelGoalComplete, false);
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
});
