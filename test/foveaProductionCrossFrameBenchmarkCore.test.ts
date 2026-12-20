import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import sharp from 'sharp';
import {
  PRODUCTION_CROSS_FRAME_ARMS,
  assessProductionCrossFrameEvidence,
  compareProductionCrossFrameArms,
  productionCrossFrameEvidenceDigest,
  summarizeProductionCrossFrameArm,
  validateProductionCrossFrameRows,
  type ProductionCrossFrameRow,
} from '../bench/foveaProductionCrossFrameBenchmarkCore.mjs';

const execFileAsync = promisify(execFile);
function childEnv(): NodeJS.ProcessEnv {
  // The Node test runner re-injects NODE_V8_COVERAGE into spawned children when
  // the key is absent. An explicit empty value keeps probe subprocesses out of
  // the parent coverage denominator; their behavior is still asserted here.
  return { ...process.env, NODE_V8_COVERAGE: '' };
}
const probeModuleUrl = pathToFileURL(resolve(import.meta.dirname, '..', 'bench', 'probe-fovea-focus-production-cross-frame.mjs')).href;
const dynamicProbeModuleUrl = pathToFileURL(resolve(import.meta.dirname, '..', 'bench', 'probe-fovea-focus-dynamic-depth.mjs')).href;
async function runProbeModule(source: string, args: readonly string[] = []): Promise<any> {
  const outDir = await mkdtemp(join(tmpdir(), 'dsh-production-cross-frame-helper-'));
  try {
    const script = join(outDir, 'probe-test.mjs');
    await writeFile(script, source);
    const { stdout } = await execFileAsync(process.execPath, [script, ...args], { timeout: 30_000, maxBuffer: 1024 * 1024, env: childEnv() });
    return JSON.parse(stdout.trim());
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
}
const hexDigest = (value: number): string => value.toString(16).padStart(2, '0').repeat(32).slice(0, 64);
const request = (index: number, cacheHit = false) => ({
  width: 1000 - index,
  height: 700 - index,
  tokens: 200 - index,
  imageSha256: hexDigest(index + 1),
  promptSha256: hexDigest(index + 5),
  requestSha256: hexDigest(index + 9),
  cacheHit,
});
const score = (hit: boolean, targetIou: number) => ({
  labelMatched: true,
  hit,
  targetIou,
  centerErrorPx: hit ? 0 : 10,
  predictionCount: 1,
  matchedPredictionIndex: 0,
  ok: true,
});
const frame = (notes: string[] = [], requests = [request(1)]) => ({
  ok: true,
  dhash: 'a'.repeat(16),
  notes,
  elements: [{ label: 'TARGET', bbox: { x0: 470, y0: 350, x1: 530, y1: 390 } }],
  score: score(true, 0.9),
  requests,
});
const arm = (name: string) => ({
  ok: true,
  localEvidenceMode: 'none' as const,
  localEvidenceInjected: false,
  firstFrame: frame(name === 'fovea-cross-frame' ? ['grounding-fovea-cross-frame:1', 'grounding-fovea-state-depth:1'] : []),
  secondFrame: frame(name === 'fovea-cross-frame'
    ? ['grounding-fovea-prior:1', 'grounding-fovea-depth:1', 'grounding-fovea-state-depth:2']
    : [], name === 'fovea-cross-frame' ? [request(2), request(3)] : [request(2)]),
});
const row = (): ProductionCrossFrameRow => ({
  caseId: 'dynamic-delta-10',
  family: 'synthetic-dynamic',
  run: 1,
  targetDeltaPx: 10,
  priorFrameSha256: hexDigest(1),
  currentFrameSha256: hexDigest(2),
  groundTruthSha256: hexDigest(3),
  localEvidenceMode: 'none',
  arms: Object.fromEntries(PRODUCTION_CROSS_FRAME_ARMS.map(name => [name, arm(name)])),
});

test('production cross-frame benchmark: rows are validated, summarized and digest-bound', () => {
  const rows = [row()];
  assert.equal(validateProductionCrossFrameRows(rows, PRODUCTION_CROSS_FRAME_ARMS), true);
  assert.equal(productionCrossFrameEvidenceDigest(rows, PRODUCTION_CROSS_FRAME_ARMS), productionCrossFrameEvidenceDigest([row()], PRODUCTION_CROSS_FRAME_ARMS));
  const changed = [row()];
  changed[0]!.arms['fovea-cross-frame']!.secondFrame.notes.push('grounding-fovea-state-depth:3');
  assert.notEqual(productionCrossFrameEvidenceDigest(changed, PRODUCTION_CROSS_FRAME_ARMS), productionCrossFrameEvidenceDigest(rows, PRODUCTION_CROSS_FRAME_ARMS));
  const realScreenRows = [{ ...row(), family: 'real-screen-dynamic' as const }];
  assert.equal(validateProductionCrossFrameRows(realScreenRows, PRODUCTION_CROSS_FRAME_ARMS), true);
  assert.notEqual(productionCrossFrameEvidenceDigest(realScreenRows, PRODUCTION_CROSS_FRAME_ARMS), productionCrossFrameEvidenceDigest(rows, PRODUCTION_CROSS_FRAME_ARMS));
  assert.throws(() => validateProductionCrossFrameRows([{ ...row(), run: 0 }], PRODUCTION_CROSS_FRAME_ARMS), /unique/);
  assert.throws(() => validateProductionCrossFrameRows([{ ...row(), arms: {} } as never], PRODUCTION_CROSS_FRAME_ARMS), /invalid production cross-frame arm/);
  assert.throws(() => validateProductionCrossFrameRows([{ ...row(), localEvidenceMode: 'bad' } as never], PRODUCTION_CROSS_FRAME_ARMS), /local evidence mode/);
  const mismatched = row();
  mismatched.arms.single!.localEvidenceMode = 'uia';
  mismatched.arms.single!.localEvidenceInjected = true;
  assert.throws(() => validateProductionCrossFrameRows([mismatched], PRODUCTION_CROSS_FRAME_ARMS), /invalid production cross-frame arm/);
  const localRows = [row()];
  localRows[0]!.localEvidenceMode = 'uia';
  for (const name of PRODUCTION_CROSS_FRAME_ARMS) {
    localRows[0]!.arms[name]!.localEvidenceMode = 'uia';
    localRows[0]!.arms[name]!.localEvidenceInjected = true;
  }
  assert.equal(validateProductionCrossFrameRows(localRows, PRODUCTION_CROSS_FRAME_ARMS), true);
  assert.notEqual(productionCrossFrameEvidenceDigest(localRows, PRODUCTION_CROSS_FRAME_ARMS), productionCrossFrameEvidenceDigest(rows, PRODUCTION_CROSS_FRAME_ARMS));
  const localSummary = summarizeProductionCrossFrameArm(localRows, 'single');
  assert.equal(localSummary.localEvidenceMode, 'uia');
  assert.equal(localSummary.localEvidenceInjected, true);

  const summary = summarizeProductionCrossFrameArm(rows, 'fovea-cross-frame');
  assert.equal(summary.observations, 1);
  assert.equal(summary.hits, 1);
  assert.equal(summary.totalRequests, 3);
  assert.equal(summary.crossFrameStateObservations, 1);
  assert.equal(summary.priorObservations, 1);
  assert.equal(summary.depthObservations, 1);
  assert.equal(summary.maxDepth, 2);
  assert.equal(summary.refinements, 1);
  assert.equal(summary.localEvidenceMode, 'none');
  assert.equal(summary.localEvidenceInjected, false);
  assert.doesNotMatch(JSON.stringify(summary), /TARGET/);
});

test('production cross-frame benchmark: OCR mode and visible-text scores are explicitly validated', () => {
  const rows = [row()];
  rows[0]!.localEvidenceMode = 'ocr';
  for (const name of PRODUCTION_CROSS_FRAME_ARMS) {
    rows[0]!.arms[name]!.localEvidenceMode = 'ocr';
    rows[0]!.arms[name]!.localEvidenceInjected = true;
  }
  rows[0]!.arms.single!.secondFrame.visibleScore = score(true, 0.8);
  assert.equal(validateProductionCrossFrameRows(rows, PRODUCTION_CROSS_FRAME_ARMS), true);
  const summary = summarizeProductionCrossFrameArm(rows, 'single');
  assert.equal(summary.localEvidenceMode, 'ocr');
  assert.equal(summary.localEvidenceInjected, true);
  assert.equal(summary.visibleHits, 1);
  assert.equal(summary.visibleMeanTargetIou, 0.8);
  assert.notEqual(productionCrossFrameEvidenceDigest(rows, PRODUCTION_CROSS_FRAME_ARMS), productionCrossFrameEvidenceDigest([row()], PRODUCTION_CROSS_FRAME_ARMS));
});

test('production cross-frame benchmark: assessment requires production state, prior, depth and no regression', () => {
  const rows = [row()];
  const summaries = Object.fromEntries(PRODUCTION_CROSS_FRAME_ARMS.map(name => [name, summarizeProductionCrossFrameArm(rows, name)]));
  const comparisons = [
    compareProductionCrossFrameArms(summaries.single!, summaries['fovea-cross-frame']!),
    compareProductionCrossFrameArms(summaries.fovea!, summaries['fovea-cross-frame']!),
  ];
  const pass = assessProductionCrossFrameEvidence({ summaries, comparisons, rows });
  assert.equal(pass.status, 'PASS');
  assert.equal(pass.benefit, 'mechanism-only');
  assert.equal(pass.productionPath, true);
  assert.deepEqual(pass.reasonCodes, []);

  const noDepthRows = [row()];
  noDepthRows[0]!.arms['fovea-cross-frame']!.secondFrame.notes = ['grounding-fovea-prior:1'];
  const noDepthSummaries = Object.fromEntries(PRODUCTION_CROSS_FRAME_ARMS.map(name => [name, summarizeProductionCrossFrameArm(noDepthRows, name)]));
  const noDepth = assessProductionCrossFrameEvidence({ summaries: noDepthSummaries, comparisons, rows: noDepthRows });
  assert.equal(noDepth.status, 'INCONCLUSIVE');
  assert.ok(noDepth.reasonCodes.includes('depth-not-observed'));

  const degraded = assessProductionCrossFrameEvidence({
    summaries,
    comparisons: [{ quality: { verdict: 'degraded' } }],
    rows,
  });
  assert.equal(degraded.status, 'FAIL');
  assert.ok(degraded.reasonCodes.includes('quality-degraded'));
});

test('production cross-frame probe: arguments and scripted scene client are deterministic', async () => {
  const result = await runProbeModule(`
    import { parseArgs, makeProductionClient } from ${JSON.stringify(probeModuleUrl)};
    const errors = [];
    for (const argv of [['--replay-only', '--offline-only'], ['--runs', '0'], ['--unknown']]) {
      try { parseArgs(argv); } catch (error) { errors.push(String(error.message)); }
    }
    const recordings = [];
    const cache = new Map();
    const seenRequests = new Set();
    let network = 0;
    const realClient = { configured: true, chatJson: async () => ({ ok: true, value: { elements: [] }, raw: '{}' }) };
    const client = makeProductionClient({
      realClient, mode: 'real', run: 1, cache, seenRequests, recordings,
      onNetwork: () => { network++; }, timeoutMs: 1000,
    });
    const scene = await client.chat();
    console.log(JSON.stringify({
      runs: parseArgs(['--runs', '2']).runs,
      localEvidence: parseArgs(['--local-evidence']).localEvidence,
      errors,
      sceneOk: scene.ok,
      sceneLabel: JSON.parse(scene.text).sceneLabel,
      network,
      recordings: recordings.length,
    }));
  `);
  assert.equal(result.runs, 2);
  assert.equal(result.localEvidence, true);
  assert.equal(result.errors.length, 3);
  assert.match(result.errors[0], /mutually exclusive/);
  assert.match(result.errors[1], /1\.\.10/);
  assert.match(result.errors[2], /unknown argument/);
  assert.equal(result.sceneOk, true);
  assert.equal(result.sceneLabel, 'synthetic dynamic fixture');
  assert.equal(result.network, 0);
  assert.equal(result.recordings, 0);
});

test('production cross-frame probe: createPerceive carries state and triggers depth only in the cross-frame arm', async () => {
  const outDir = await mkdtemp(join(tmpdir(), 'dsh-production-cross-frame-cases-'));
  try {
    const result = await runProbeModule(`
      import { loadCases } from ${JSON.stringify(dynamicProbeModuleUrl)};
      import { runProductionArm } from ${JSON.stringify(probeModuleUrl)};
      const [item] = await loadCases(process.argv[2]);
      const replies = [
        { elements: [
          { id: 't0', label: 'TARGET', role: 'button', bbox: [470, 350, 530, 390], confidence: 0.95 },
          { id: 'o0', label: 'OCCLUDED', role: 'button', bbox: [690, 350, 750, 390], confidence: 0.95 },
        ] },
        { elements: [{ id: 't1', label: 'TARGET', role: 'button', bbox: [480, 360, 540, 400], confidence: 0.95 }] },
        { elements: [{ id: 't2', label: 'TARGET', role: 'button', bbox: [5, 5, 45, 35], confidence: 0.95 }] },
      ];
      let index = 0;
      const realClient = {
        configured: true,
        chatJson: async () => {
          const value = replies[Math.min(index++, replies.length - 1)];
          return { ok: true, value, raw: JSON.stringify(value) };
        },
      };
      const recordings = [];
      const cross = await runProductionArm({
        item, run: 1, arm: 'fovea-cross-frame', realClient, mode: 'real',
        cache: new Map(), seenRequests: new Set(), recordings,
        onNetwork: () => {}, timeoutMs: 1000,
      });
      index = 0;
      const noCross = await runProductionArm({
        item, run: 1, arm: 'fovea', realClient, mode: 'real',
        cache: new Map(), seenRequests: new Set(), recordings: [],
        onNetwork: () => {}, timeoutMs: 1000,
      });
      console.log(JSON.stringify({ cross, noCross, recordings: recordings.length }));
    `, [outDir]);
    assert.equal(result.cross.ok, true);
    assert.ok(result.cross.firstFrame.notes.includes('grounding-fovea-cross-frame:1'));
    assert.ok(result.cross.secondFrame.notes.includes('grounding-fovea-prior:1'));
    assert.ok(result.cross.secondFrame.notes.includes('grounding-fovea-depth:1'));
    assert.equal(result.cross.secondFrame.requests.length, 2);
    assert.equal(result.recordings, 3);
    assert.equal(result.noCross.ok, true);
    assert.ok(!result.noCross.firstFrame.notes.includes('grounding-fovea-cross-frame:1'));
    assert.ok(!result.noCross.secondFrame.notes.includes('grounding-fovea-prior:1'));
    assert.equal(result.noCross.secondFrame.requests.length, 1);
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
});

test('production cross-frame probe: custom frame geometry, prior truth and candidate payload are consumed', async () => {
  const image = await sharp({ create: { width: 320, height: 240, channels: 3, background: '#303040' } }).png().toBuffer();
  const currentImage = await sharp({ create: { width: 320, height: 240, channels: 3, background: '#405060' } }).png().toBuffer();
  const result = await runProbeModule(`
    import { runProductionArm } from ${JSON.stringify(probeModuleUrl)};
    const image = Buffer.from(${JSON.stringify(image.toString('base64'))}, 'base64');
    const currentImage = Buffer.from(${JSON.stringify(currentImage.toString('base64'))}, 'base64');
    const item = {
      id: 'custom-geometry',
      priorImage: image,
      currentImage,
      width: 320,
      height: 240,
      priorTarget: { id: 'target', label: 'ALPHA', bbox: { x0: 100, y0: 80, x1: 140, y1: 120 } },
      target: { id: 'target', label: 'ALPHA', bbox: { x0: 104, y0: 80, x1: 144, y1: 120 } },
      sceneLabel: 'custom geometry fixture',
      uiaPayload: () => [
        { label: 'ALPHA', bbox: { x0: 0, y0: 0, x1: 1, y1: 1 }, confidence: 0.98, role: '', source: 'uia' },
        { label: 'BETA', bbox: { x0: 0, y0: 0, x1: 1, y1: 1 }, confidence: 0.98, role: '', source: 'uia' },
      ],
    };
    const replies = [
      { elements: [
        { id: 'a0', label: 'ALPHA', role: 'button', bbox: [100, 80, 140, 120], confidence: 0.95 },
        { id: 'b0', label: 'BETA', role: 'button', bbox: [220, 80, 260, 120], confidence: 0.95 },
      ] },
      { elements: [{ id: 'a1', label: 'ALPHA', role: 'button', bbox: [104, 80, 144, 120], confidence: 0.95 }] },
      { elements: [{ id: 'a2', label: 'ALPHA', role: 'button', bbox: [5, 5, 45, 35], confidence: 0.95 }] },
    ];
    let index = 0;
    const realClient = {
      configured: true,
      chatJson: async () => {
        const value = replies[Math.min(index++, replies.length - 1)];
        return { ok: true, value, raw: JSON.stringify(value) };
      },
    };
    const recordings = [];
    const arm = await runProductionArm({
      item, run: 1, arm: 'fovea-cross-frame', realClient, mode: 'real',
      cache: new Map(), seenRequests: new Set(), recordings,
      onNetwork: () => {}, timeoutMs: 1000,
    });
    console.log(JSON.stringify({ arm, recordings: recordings.length, requests: recordings.map(record => record.request) }));
  `);
  assert.equal(result.arm.ok, true);
  assert.equal(result.arm.firstFrame.score.hit, true);
  assert.equal(result.arm.secondFrame.score.hit, true);
  assert.ok(result.arm.firstFrame.notes.includes('vlm-candidate-labels:2'));
  assert.ok(result.arm.secondFrame.notes.includes('grounding-fovea-prior:1'));
  assert.ok(result.requests.every((request: { width: number; height: number }) => request.width <= 320 && request.height <= 240));
  assert.equal(result.recordings, 3);
});

test('production cross-frame probe: default mode never injects structured local boxes', async () => {
  const image = await sharp({ create: { width: 320, height: 240, channels: 3, background: '#303040' } }).png().toBuffer();
  const currentImage = await sharp({ create: { width: 320, height: 240, channels: 3, background: '#405060' } }).png().toBuffer();
  const result = await runProbeModule(`
    import { runProductionArm } from ${JSON.stringify(probeModuleUrl)};
    const image = Buffer.from(${JSON.stringify(image.toString('base64'))}, 'base64');
    const currentImage = Buffer.from(${JSON.stringify(currentImage.toString('base64'))}, 'base64');
    const item = {
      id: 'local-evidence-leak-guard',
      priorImage: image,
      currentImage,
      width: 320,
      height: 240,
      priorTarget: { id: 'target', label: 'TARGET', bbox: { x0: 100, y0: 80, x1: 140, y1: 120 } },
      target: { id: 'target', label: 'TARGET', bbox: { x0: 104, y0: 80, x1: 144, y1: 120 } },
      uiaPayload: () => [
        { label: 'TARGET', bbox: { x0: 100, y0: 80, x1: 140, y1: 120 }, confidence: 0.98, role: '', source: 'uia' },
        { label: 'OCCLUDED', bbox: { x0: 220, y0: 80, x1: 260, y1: 120 }, confidence: 0.98, role: '', source: 'uia' },
      ],
    };
    const realClient = { configured: true, chatJson: async () => ({ ok: true, value: { elements: [] }, raw: '{"elements":[]}' }) };
    const arm = await runProductionArm({
      item, run: 1, arm: 'single', realClient, mode: 'real',
      cache: new Map(), seenRequests: new Set(), recordings: [],
      onNetwork: () => {}, timeoutMs: 1000,
    });
    console.log(JSON.stringify(arm));
  `);
  assert.equal(result.ok, true);
  for (const frame of [result.firstFrame, result.secondFrame]) {
    assert.ok(frame.elements.length > 0);
    assert.ok(frame.elements.every((element: { source: string; bbox: { x0: number; y0: number; x1: number; y1: number } }) =>
      element.source === 'local'
      && element.bbox.x0 === 0 && element.bbox.y0 === 0
      && element.bbox.x1 === 1 && element.bbox.y1 === 1));
  }
});

test('production cross-frame probe: explicit uia mode injects structured local boxes and reports them', async () => {
  const image = await sharp({ create: { width: 320, height: 240, channels: 3, background: '#303040' } }).png().toBuffer();
  const currentImage = await sharp({ create: { width: 320, height: 240, channels: 3, background: '#405060' } }).png().toBuffer();
  const result = await runProbeModule(`
    import { runProductionArm } from ${JSON.stringify(probeModuleUrl)};
    const image = Buffer.from(${JSON.stringify(image.toString('base64'))}, 'base64');
    const currentImage = Buffer.from(${JSON.stringify(currentImage.toString('base64'))}, 'base64');
    const item = {
      id: 'local-evidence-explicit',
      priorImage: image,
      currentImage,
      width: 320,
      height: 240,
      priorTarget: { id: 'target', label: 'TARGET', bbox: { x0: 100, y0: 80, x1: 140, y1: 120 } },
      target: { id: 'target', label: 'TARGET', bbox: { x0: 104, y0: 80, x1: 144, y1: 120 } },
      uiaPayload: () => [
        { label: 'TARGET', bbox: { x0: 100, y0: 80, x1: 140, y1: 120 }, confidence: 0.98, role: '', source: 'uia' },
        { label: 'OCCLUDED', bbox: { x0: 220, y0: 80, x1: 260, y1: 120 }, confidence: 0.98, role: '', source: 'uia' },
      ],
    };
    const realClient = { configured: true, chatJson: async () => ({ ok: true, value: { elements: [] }, raw: '{"elements":[]}' }) };
    const arm = await runProductionArm({
      item, run: 1, arm: 'single', realClient, mode: 'real',
      cache: new Map(), seenRequests: new Set(), recordings: [],
      onNetwork: () => {}, timeoutMs: 1000, localEvidenceMode: 'uia',
    });
    console.log(JSON.stringify(arm));
  `);
  assert.equal(result.ok, true);
  assert.equal(result.localEvidenceMode, 'uia');
  assert.equal(result.localEvidenceInjected, true);
  assert.ok(result.firstFrame.elements.some((element: { bbox: { x0: number; x1: number } }) => element.bbox.x0 === 100 && element.bbox.x1 === 140));
});

test('production cross-frame probe: OCR mode refines a unique exact-label VLM box and reports visible truth', async () => {
  const image = await sharp({ create: { width: 400, height: 400, channels: 3, background: '#ffffff' } }).png().toBuffer();
  const currentImage = await sharp({ create: { width: 400, height: 400, channels: 3, background: '#f0f0f0' } }).png().toBuffer();
  const result = await runProbeModule(`
    import { runProductionArm } from ${JSON.stringify(probeModuleUrl)};
    const image = Buffer.from(${JSON.stringify(image.toString('base64'))}, 'base64');
    const currentImage = Buffer.from(${JSON.stringify(currentImage.toString('base64'))}, 'base64');
    const item = {
      id: 'ocr-anchor',
      priorImage: image,
      currentImage,
      width: 400,
      height: 400,
      priorTarget: { id: 'target', label: 'TARGET', bbox: { x0: 301, y0: 254, x1: 365, y1: 267 } },
      target: { id: 'target', label: 'TARGET', bbox: { x0: 301, y0: 254, x1: 365, y1: 267 } },
      priorVisibleTarget: { id: 'visible', label: 'TARGET', bbox: { x0: 301, y0: 254, x1: 365, y1: 267 } },
      visibleTarget: { id: 'visible', label: 'TARGET', bbox: { x0: 301, y0: 254, x1: 365, y1: 267 } },
    };
    const realClient = { configured: true, chatJson: async () => ({
      ok: true,
      value: { elements: [{ id: 'v1', label: 'TARGET', role: 'text', bbox: [285, 215, 335, 255], confidence: 1 }] },
      raw: '{"elements":[]}',
    }) };
    const readWords = async () => [{ label: 'TARGET', bbox: { x0: 301, y0: 254, x1: 365, y1: 267 }, confidence: 0.96 }];
    const arm = await runProductionArm({
      item, run: 1, arm: 'single', realClient, mode: 'real',
      cache: new Map(), seenRequests: new Set(), recordings: [],
      onNetwork: () => {}, timeoutMs: 1000, localEvidenceMode: 'ocr', readWords,
    });
    console.log(JSON.stringify(arm));
  `);
  assert.equal(result.ok, true);
  assert.equal(result.localEvidenceMode, 'ocr');
  assert.equal(result.localEvidenceInjected, true);
  assert.deepEqual(result.secondFrame.elements[0].bbox, { x0: 301, y0: 254, x1: 365, y1: 267 });
  assert.equal(result.secondFrame.visibleScore.hit, true);
  assert.ok(result.secondFrame.notes.includes('vlm-local-refined:1'));
});

test('production cross-frame benchmark: offline CLI builds fixtures without VLM calls', async () => {
  const outDir = await mkdtemp(join(tmpdir(), 'dsh-production-cross-frame-offline-'));
  try {
    const script = join(import.meta.dirname, '..', 'bench', 'probe-fovea-focus-production-cross-frame.mjs');
    await execFileAsync(process.execPath, [script, '--offline-only', '--out-dir', outDir], { timeout: 30_000, env: childEnv() });
    const report = JSON.parse(await readFile(join(outDir, 'offline-check.json'), 'utf8'));
    const manifest = JSON.parse(await readFile(join(outDir, 'fixture-manifest.json'), 'utf8'));
    assert.equal(report.status, 'PASS');
    assert.equal(report.requestCount, 0);
    assert.equal(report.productionPath, true);
    assert.equal(report.priorSourceKind, 'production-perceive-frame-1');
    assert.equal(report.groundTruthUsedForPrior, false);
    assert.equal(report.sceneSemanticsScripted, true);
    assert.equal(report.localEvidenceMode, 'none');
    assert.equal(report.localEvidenceInjected, false);
    assert.equal(report.boundaries.localEvidenceInjected, false);
    assert.equal(report.boundaries.topLevelGoalComplete, false);
    assert.equal(manifest.length, 3);
    assert.ok(manifest.every((item: { productionPath: boolean; localEvidenceMode: string; localEvidenceInjected: boolean; maxPasses: number }) =>
      item.productionPath && item.localEvidenceMode === 'none' && !item.localEvidenceInjected && item.maxPasses === 3));
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
});
