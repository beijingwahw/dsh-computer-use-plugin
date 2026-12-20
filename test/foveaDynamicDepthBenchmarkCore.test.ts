import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import sharp from 'sharp';
import {
  captureRequest,
  framePng,
  loadCases,
  loadReplay,
  makeClient,
  parseArgs,
  priorMetadata,
  runArm,
} from '../bench/probe-fovea-focus-dynamic-depth.mjs';
import {
  assessFoveaDynamicDepthEvidence,
  foveaDynamicDepthEvidenceDigest,
  validateFoveaDynamicDepthRows,
  type FoveaDynamicDepthRunRow,
} from '../bench/foveaDynamicDepthBenchmarkCore.mjs';
import {
  FOVEA_FOCUS_ARMS,
  summarizeActiveRoiArm,
  type ActiveRoiArmRecord,
  type ActiveRoiArmSummary,
} from '../bench/activeRoiBenchmarkCore.mjs';

const box = { x0: 10, y0: 20, x1: 110, y1: 60 };
const score = (hit: boolean, targetIou: number) => ({
  labelMatched: true, hit, targetIou, centerErrorPx: hit ? 0 : 10,
  predictionCount: 1, matchedPredictionIndex: 0, ok: true,
});
const execFileAsync = promisify(execFile);
const hexDigest = (value: number): string => value.toString(16).padStart(2, '0').repeat(32).slice(0, 64);
const request = (index: number) => ({
  width: 1000 - index,
  height: 700 - index,
  tokens: 200 - index,
  imageSha256: hexDigest(index + 1),
  promptSha256: hexDigest(index + 5),
  requestSha256: hexDigest(index + 9),
  cacheHit: false,
});
const foveaReport = (depth: number, reason: string) => ({
  sampleCount: 2, usedSampleCount: 2, omittedSampleCount: 0,
  clusterCount: 1, omittedClusterCount: 0, widthCandidates: 1,
  selectedClusterId: 'c1', depth, maxDepth: 3, consistency: depth > 1 ? 0.74 : 0,
  densityWarp: 1.18, roiAreaRatio: 0.02,
  notes: ['coordinate-clusters', 'density-warp', reason],
});

function arm(name: string, overrides: Partial<ActiveRoiArmRecord> = {}): ActiveRoiArmRecord {
  const depth = name === 'fovea';
  const passes = depth
    ? [
        { index: 1, reason: 'initial', roi: null, ok: true, strategy: 'vlm', elementCount: 1, result: { ok: true } },
        { index: 2, reason: 'fovea-consistency', roi: box, ok: true, strategy: 'vlm', elementCount: 1, result: { ok: true }, fovea: foveaReport(2, 'fovea-consistency') },
      ]
    : [{ index: 1, reason: 'initial', roi: null, ok: true, strategy: 'vlm', elementCount: 1, result: { ok: true } }];
  return {
    ok: true,
    passCount: passes.length,
    requests: passes.map((_, index) => request(index)),
    cacheHits: 0,
    passes,
    unresolvedLabels: ['OCCLUDED'],
    latencyMs: 10,
    rawScore: score(name === 'fovea', name === 'fovea' ? 0.9 : 0.1),
    score: score(name === 'fovea', name === 'fovea' ? 0.9 : 0.1),
    rawElements: [{ label: 'TARGET', role: 'text', bbox: box, confidence: 1, source: 'vlm' }],
    elements: [{ label: 'TARGET', role: 'text', bbox: box, confidence: 1, source: 'vlm' }],
    ...overrides,
  };
}

function row(overrides: Partial<FoveaDynamicDepthRunRow> = {}): FoveaDynamicDepthRunRow {
  return {
    caseId: 'dynamic-delta-10',
    family: 'synthetic-dynamic',
    run: 1,
    localEvidenceMode: 'none',
    prior: {
      sourceKind: 'vlm-frame-1',
      groundTruthUsedForPrior: false,
      priorFrameSha256: hexDigest(1),
      currentFrameSha256: hexDigest(2),
      priorRequestSha256: hexDigest(3),
      priorRequestCacheHit: false,
      targetDeltaPx: 10,
      state: {
        plan: {
          reason: 'fovea-width', roi: box, clusterId: 'c1', center: { x: 500, y: 325 },
          densityWarp: 1.18, depth: 1, consistency: 0, score: 10,
          notes: ['coordinate-clusters', 'density-warp', 'fovea-width'],
        },
      },
      report: foveaReport(1, 'fovea-width'),
    },
    arms: Object.fromEntries(FOVEA_FOCUS_ARMS.map(name => [name, arm(name)])),
    ...overrides,
  };
}

function summaries(rows: readonly FoveaDynamicDepthRunRow[]): Record<string, ActiveRoiArmSummary> {
  return Object.fromEntries(FOVEA_FOCUS_ARMS.map(name => [name, summarizeActiveRoiArm(rows, name)]));
}

test('FoveaFocus dynamic depth benchmark: prior state and rows are digest-bound', () => {
  const rows = [row()];
  assert.equal(validateFoveaDynamicDepthRows(rows, FOVEA_FOCUS_ARMS), true);
  assert.equal(foveaDynamicDepthEvidenceDigest(rows, FOVEA_FOCUS_ARMS), foveaDynamicDepthEvidenceDigest([row()], FOVEA_FOCUS_ARMS));
  const changedPrior = [row({ prior: { ...row().prior, targetDeltaPx: 20 } })];
  assert.notEqual(foveaDynamicDepthEvidenceDigest(changedPrior, FOVEA_FOCUS_ARMS), foveaDynamicDepthEvidenceDigest(rows, FOVEA_FOCUS_ARMS));
  const badPrior = [row({ prior: { ...row().prior, groundTruthUsedForPrior: true } as never })];
  assert.throws(() => validateFoveaDynamicDepthRows(badPrior, FOVEA_FOCUS_ARMS), /invalid FoveaFocus dynamic prior/);
});

test('FoveaFocus dynamic depth benchmark: assessment is mechanism-only and fails closed', () => {
  const rows = [row()];
  const pass = assessFoveaDynamicDepthEvidence({ summaries: summaries(rows), comparisons: [{ quality: { verdict: 'tie' } }], rows });
  assert.equal(pass.status, 'PASS');
  assert.equal(pass.benefit, 'mechanism-only');
  assert.equal(pass.depthObserved, true);
  assert.equal(pass.priorBound, true);
  assert.deepEqual(pass.reasonCodes, []);

  const degraded = assessFoveaDynamicDepthEvidence({ summaries: summaries(rows), comparisons: [{ quality: { verdict: 'degraded' } }], rows });
  assert.equal(degraded.status, 'FAIL');
  assert.ok(degraded.reasonCodes.includes('quality-degraded'));

  const noDepth = assessFoveaDynamicDepthEvidence({
    summaries: { fovea: { ...summaries(rows).fovea!, foveaMaxDepth: 1, foveaRefinements: 0, foveaReasons: { 'fovea-width': 1 } } },
    comparisons: [{ quality: { verdict: 'tie' } }], rows,
  });
  assert.equal(noDepth.status, 'INCONCLUSIVE');
  assert.ok(noDepth.reasonCodes.includes('depth-not-observed'));

  const expectedFallback = assessFoveaDynamicDepthEvidence({
    summaries: { fovea: { ...summaries(rows).fovea!, failureCodes: { 'unresolved-label': 1, 'missing-fovea-plan': 1 } } },
    comparisons: [{ quality: { verdict: 'tie' } }], rows,
  });
  assert.equal(expectedFallback.status, 'PASS');
  assert.deepEqual(expectedFallback.reasonCodes, []);
});

test('FoveaFocus dynamic depth probe: argument, fixture and request helpers are deterministic', async () => {
  assert.equal(parseArgs(['--runs', '2']).runs, 2);
  assert.equal(parseArgs(['--conservative-active-merge']).conservativeActiveMerge, true);
  assert.equal(parseArgs(['--replay-only', '--replay-from', 'baseline']).replayFrom, resolve('baseline'));
  assert.throws(() => parseArgs(['--replay-from', 'baseline']), /requires --replay-only/);
  assert.throws(() => parseArgs(['--unknown']), /unknown argument/);
  assert.throws(() => parseArgs(['--replay-only', '--offline-only']), /mutually exclusive/);
  assert.throws(() => parseArgs(['--runs', '0']), /1\.\.10/);
  const withOccluded = await framePng(500, true);
  const withoutOccluded = await framePng(500, false);
  const withMeta = await sharp(withOccluded).metadata();
  assert.equal(withMeta.width, 1000);
  assert.equal(withMeta.height, 700);
  assert.notDeepEqual(withOccluded, withoutOccluded);
  const outDir = await mkdtemp(join(tmpdir(), 'dsh-fovea-dynamic-cases-'));
  try {
    const cases = await loadCases(outDir);
    assert.equal(cases.length, 3);
    assert.deepEqual(cases.map(item => item.delta), [0, 10, 20]);
    assert.ok(cases.every(item => item.groundTruthSha256.length === 64));
    const request = await captureRequest({
      images: [{ base64: withOccluded.toString('base64'), mime: 'image/png' }],
      prompt: 'Find TARGET', system: 'locator', temperature: 0.1, maxTokens: 128, jsonMode: true,
    });
    assert.equal(request.width, 1000);
    assert.equal(request.height, 700);
    assert.match(request.requestSha256, /^[a-f0-9]{64}$/);
    assert.equal(request.requestSha256, createHash('sha256').update(JSON.stringify({
      imageSha256: request.imageSha256,
      promptSha256: request.promptSha256,
      systemSha256: createHash('sha256').update('locator').digest('hex'),
      temperature: 0.1,
      maxTokens: 128,
      jsonMode: true,
      imageCount: 1,
      mimes: ['image/png'],
    })).digest('hex'));
    await assert.rejects(captureRequest({ images: [] }), /no image/);
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
});

test('FoveaFocus dynamic depth probe: client cache, replay binding and prior metadata are strict', async () => {
  const image = await framePng(500, true);
  const req = { images: [{ base64: image.toString('base64'), mime: 'image/png' }], prompt: 'Find TARGET' };
  const request = await captureRequest(req);
  const recordings: any[] = [];
  const cache = new Map<string, any>();
  const seenRequests = new Set<string>();
  let network = 0;
  const realClient = { configured: true, chatJson: async () => ({ ok: true, value: { elements: [] }, raw: '{}' }) };
  const client = makeClient({ realClient, mode: 'real', replyMap: new Map(), run: 1, cache, seenRequests, recordings, onNetwork: () => { network++; }, timeoutMs: 1000 });
  await client.chatJson(req);
  await client.chatJson(req);
  assert.equal(network, 1);
  assert.deepEqual(recordings.map(record => record.request.cacheHit), [false, true]);

  const replayRecordings: any[] = [];
  const replaySeen = new Set<string>();
  const replay = makeClient({
    realClient, mode: 'replay', replyMap: new Map([[`1\u0000${request.requestSha256}`, { elements: [] }]]),
    run: 1, cache: new Map(), seenRequests: replaySeen, recordings: replayRecordings,
    onNetwork: () => { throw new Error('replay must not call network'); }, timeoutMs: 1000,
  });
  await replay.chatJson(req);
  await replay.chatJson(req);
  assert.deepEqual(replayRecordings.map(record => record.request.cacheHit), [false, true]);
  await assert.rejects(makeClient({
    realClient, mode: 'replay', replyMap: new Map(), run: 1, cache: new Map(), seenRequests: new Set(),
    recordings: [], onNetwork: () => {}, timeoutMs: 1000,
  }).chatJson(req), /saved reply missing/);

  const item = { priorFrameSha256: hexDigest(1), currentFrameSha256: hexDigest(2), delta: 10 } as any;
  const selection = { plan: { reason: 'fovea-width', roi: box, center: { x: 500, y: 325 }, depth: 1 }, report: foveaReport(1, 'fovea-width') };
  const prior = priorMetadata(item, selection, { requestSha256: hexDigest(3), cacheHit: false });
  assert.equal(prior.sourceKind, 'vlm-frame-1');
  assert.equal(prior.groundTruthUsedForPrior, false);
  assert.equal(prior.targetDeltaPx, 10);
});

test('FoveaFocus dynamic depth probe: replay loader rejects conflicting replies and runArm stays bounded', async () => {
  const outDir = await mkdtemp(join(tmpdir(), 'dsh-fovea-dynamic-replay-'));
  try {
    const requestSha256 = hexDigest(9);
    await writeFile(join(outDir, 'raw-replies.json'), JSON.stringify({ model: 'fixture', recordings: [
      { run: 1, request: { requestSha256 }, reply: { elements: [] } },
    ] }));
    await writeFile(join(outDir, 'runs.json'), JSON.stringify({ evidenceDigest: hexDigest(10) }));
    const loaded = await loadReplay(outDir);
    assert.equal(loaded.model, 'fixture');
    assert.deepEqual(loaded.replyMap.get(`1\u0000${requestSha256}`), { elements: [] });
    await writeFile(join(outDir, 'raw-replies.json'), JSON.stringify({ model: 'fixture', recordings: [
      { run: 1, request: { requestSha256 }, reply: { elements: [] } },
      { run: 1, request: { requestSha256 }, reply: { elements: [{ label: 'TARGET' }] } },
    ] }));
    await assert.rejects(loadReplay(outDir), /conflicting replies/);
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }

  const image = await framePng(500, false);
  const item = { id: 'dynamic-delta-0', currentImage: image, target: { id: 'target', label: 'TARGET', bbox: box } } as any;
  const prior = { state: { plan: { reason: 'fovea-width', roi: box, center: { x: 500, y: 325 }, depth: 1 } } };
  const result = await runArm({
    item, run: 1, arm: 'single', prior,
    realClient: { configured: true, chatJson: async () => ({ ok: true, value: { elements: [] }, raw: '{}' }) },
    mode: 'real', replyMap: new Map(), cache: new Map(), seenRequests: new Set(), recordings: [],
    onNetwork: () => {}, timeoutMs: 1000,
  });
  assert.equal(result.ok, true);
  assert.equal(result.passCount, 1);
  assert.equal(result.requests.length, 1);

  let call = 0;
  const conservative = await runArm({
    item, run: 1, arm: 'fovea', prior,
    realClient: { configured: true, chatJson: async () => {
      call++;
      return call === 1
        ? { ok: true, value: { elements: [{ label: 'TARGET', role: 'text', bbox: [470, 350, 530, 390], confidence: 0.4 }] }, raw: '{}' }
        : { ok: true, value: { elements: [{ label: 'TARGET', role: 'text', bbox: [5, 5, 25, 25], confidence: 0.5 }] }, raw: '{}' };
    } },
    mode: 'real', replyMap: new Map(), cache: new Map(), seenRequests: new Set(), recordings: [],
    onNetwork: () => {}, timeoutMs: 1000, conservativeActiveMerge: true,
  });
  assert.equal(conservative.ok, true);
  assert.deepEqual(conservative.activeMerge, {
    comparisons: 2, primaryRetained: 2, secondaryAdopted: 0, secondaryAdded: 0,
    confidenceImproved: 0, locallyVerified: 0,
  });
});

test('FoveaFocus dynamic depth benchmark: offline CLI builds two-frame fixtures without VLM calls', async () => {
  const outDir = await mkdtemp(join(tmpdir(), 'dsh-fovea-dynamic-offline-'));
  try {
    const script = join(import.meta.dirname, '..', 'bench', 'probe-fovea-focus-dynamic-depth.mjs');
    await execFileAsync(process.execPath, [script, '--offline-only', '--out-dir', outDir], { timeout: 30_000 });
    const report = JSON.parse(await readFile(join(outDir, 'offline-check.json'), 'utf8'));
    const manifest = JSON.parse(await readFile(join(outDir, 'fixture-manifest.json'), 'utf8'));
    assert.equal(report.status, 'PASS');
    assert.equal(report.requestCount, 0);
    assert.equal(report.cases, 3);
    assert.equal(report.priorSourceKind, 'vlm-frame-1');
    assert.equal(report.groundTruthUsedForPrior, false);
    assert.equal(report.boundaries.vlmCalled, false);
    assert.equal(report.boundaries.topLevelGoalComplete, false);
    assert.equal(manifest.length, 3);
    assert.ok(manifest.every((item: { localEvidenceMode: string; groundTruthUsedForPrior: boolean; maxPasses: number }) =>
      item.localEvidenceMode === 'none' && item.groundTruthUsedForPrior === false && item.maxPasses === 3));
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
});
