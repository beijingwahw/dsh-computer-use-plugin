import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  FOVEA_DEPTH_MAX_PASSES,
  assessFoveaDepthEvidence,
  foveaDepthEvidenceDigest,
  validateFoveaDepthRows,
} from '../bench/foveaDepthBenchmarkCore.mjs';
import {
  FOVEA_FOCUS_ARMS,
  summarizeActiveRoiArm,
  type ActiveRoiArmRecord,
  type ActiveRoiArmSummary,
  type ActiveRoiRunRow,
} from '../bench/activeRoiBenchmarkCore.mjs';

const box = { x0: 10, y0: 20, x1: 110, y1: 60 };
const score = (hit: boolean, targetIou: number) => ({
  labelMatched: true, hit, targetIou, centerErrorPx: hit ? 0 : 10,
  predictionCount: 1, matchedPredictionIndex: 0, ok: true,
});
const hexDigest = (value: number): string => value.toString(16).padStart(2, '0').repeat(32).slice(0, 64);
const request = (index: number) => ({
  width: 800 - index,
  height: 600 - index,
  tokens: 100 - index,
  imageSha256: hexDigest(index + 1),
  promptSha256: hexDigest(index + 5),
  requestSha256: hexDigest(index + 9),
  cacheHit: false,
});
const foveaReport = (depth: number, reason: string) => ({
  sampleCount: 20, usedSampleCount: 20, omittedSampleCount: 0,
  clusterCount: 1, omittedClusterCount: 0, widthCandidates: 1,
  selectedClusterId: 'c1', depth, maxDepth: 3, consistency: depth > 1 ? 0.68 : 0,
  densityWarp: 1.79, roiAreaRatio: 0.03,
  notes: ['coordinate-clusters', 'density-warp', reason],
});

function arm(name: string, overrides: Partial<ActiveRoiArmRecord> = {}): ActiveRoiArmRecord {
  const depth = name === 'fovea';
  const passes = depth
    ? [
        { index: 1, reason: 'initial', roi: null, ok: true, strategy: 'vlm', elementCount: 20, result: { ok: true } },
        { index: 2, reason: 'fovea-width', roi: box, ok: true, strategy: 'vlm', elementCount: 20, result: { ok: true }, fovea: foveaReport(1, 'fovea-width') },
        { index: 3, reason: 'fovea-consistency', roi: box, ok: true, strategy: 'vlm', elementCount: 1, result: { ok: true }, fovea: foveaReport(2, 'fovea-consistency') },
      ]
    : [{ index: 1, reason: 'initial', roi: null, ok: true, strategy: 'vlm', elementCount: 1, result: { ok: true } }];
  return {
    ok: true,
    passCount: passes.length,
    requests: passes.map((_, index) => request(index)),
    cacheHits: 0,
    passes,
    unresolvedLabels: [],
    latencyMs: 10,
    rawScore: score(name === 'fovea', name === 'fovea' ? 1 : 0.1),
    score: score(name === 'fovea', name === 'fovea' ? 1 : 0.1),
    rawElements: [{ label: 'Target', role: 'button', bbox: box, confidence: 0.9, source: 'vlm' }],
    elements: [{ label: 'Target', role: 'button', bbox: box, confidence: 0.9, source: 'vlm' }],
    ...overrides,
  };
}

function row(overrides: Partial<ActiveRoiRunRow> = {}): ActiveRoiRunRow {
  return {
    caseId: 'depth-case',
    family: 'synthetic',
    run: 1,
    localEvidenceMode: 'none',
    arms: Object.fromEntries(FOVEA_FOCUS_ARMS.map(name => [name, arm(name)])),
    ...overrides,
  };
}

function summaries(rows: readonly ActiveRoiRunRow[]): Record<string, ActiveRoiArmSummary> {
  return Object.fromEntries(FOVEA_FOCUS_ARMS.map(name => [name, summarizeActiveRoiArm(rows, name)]));
}

test('FoveaFocus depth benchmark: rows are bounded, deterministic, and digest-bound', () => {
  const rows = [row()];
  assert.equal(validateFoveaDepthRows(rows, FOVEA_FOCUS_ARMS), true);
  assert.equal(foveaDepthEvidenceDigest(rows, FOVEA_FOCUS_ARMS), foveaDepthEvidenceDigest([row()], FOVEA_FOCUS_ARMS));
  const changed = [row({ arms: { ...row().arms, fovea: arm('fovea', {
    passes: arm('fovea').passes.map((pass: any, index: number) => index === 2 ? { ...pass, fovea: foveaReport(3, 'fovea-consistency') } : pass),
  }) } })];
  assert.notEqual(foveaDepthEvidenceDigest(changed, FOVEA_FOCUS_ARMS), foveaDepthEvidenceDigest(rows, FOVEA_FOCUS_ARMS));
  const overBudget = arm('fovea', {
    passCount: 4,
    requests: [request(0), request(1), request(2), request(3)],
    passes: [
      ...arm('fovea').passes,
      { index: 4, reason: 'fovea-consistency', roi: box, ok: true, strategy: 'vlm', elementCount: 1, result: { ok: true }, fovea: foveaReport(3, 'fovea-consistency') },
    ],
  });
  assert.throws(() => validateFoveaDepthRows([row({ arms: { ...row().arms, fovea: overBudget } })], FOVEA_FOCUS_ARMS), /bounded/);
});

test('FoveaFocus depth benchmark: assessment is mechanism-only and fails closed on regressions', () => {
  const rows = [row()];
  const pass = assessFoveaDepthEvidence({ summaries: summaries(rows), comparisons: [{ quality: { verdict: 'tie' } }], rows });
  assert.equal(pass.status, 'PASS');
  assert.equal(pass.benefit, 'mechanism-only');
  assert.equal(pass.depthObserved, true);
  assert.deepEqual(pass.reasonCodes, []);

  const degraded = assessFoveaDepthEvidence({ summaries: summaries(rows), comparisons: [{ quality: { verdict: 'degraded' } }], rows });
  assert.equal(degraded.status, 'FAIL');
  assert.ok(degraded.reasonCodes.includes('quality-degraded'));

  const noDepth = assessFoveaDepthEvidence({
    summaries: {
      fovea: { ...summaries(rows).fovea!, foveaMaxDepth: 1, foveaRefinements: 0, foveaReasons: { 'fovea-width': 1 } },
    },
    comparisons: [{ quality: { verdict: 'tie' } }], rows,
  });
  assert.equal(noDepth.status, 'INCONCLUSIVE');
  assert.ok(noDepth.reasonCodes.includes('depth-not-observed'));
  assert.equal(FOVEA_DEPTH_MAX_PASSES, 3);
});
