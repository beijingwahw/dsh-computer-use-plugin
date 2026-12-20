import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import {
  SEMANTIC_FOVEA_CASES,
  benchmarkEnvelopeAt,
  benchmarkPairBudgetMatches,
  benchmarkTargetCenter,
  compareBenchmarkArmSummaries,
  scoreBenchmarkTarget,
  summarizeBenchmarkScores,
  validateSemanticFoveaCasePlan,
} from '../bench/semanticFoveaBenchmarkCore.mjs';
import { gazeRouter } from '../src/vlm/codec.ts';
import { semanticFoveaRouter } from '../src/vlm/semanticFovea.ts';

const execFileAsync = promisify(execFile);
const target = {
  id: 'save',
  label: 'Save Report',
  bbox: { x0: 100, y0: 100, x1: 200, y1: 140 },
};

test('semantic-fovea benchmark: case plan is bounded, unique and complete', () => {
  assert.equal(validateSemanticFoveaCasePlan(), true);
  assert.equal(SEMANTIC_FOVEA_CASES.length, 4);
  assert.deepEqual([...new Set(SEMANTIC_FOVEA_CASES.map(item => item.family))].sort(), ['edge', 'notepad']);
  assert.throws(() => validateSemanticFoveaCasePlan([SEMANTIC_FOVEA_CASES[0]!, SEMANTIC_FOVEA_CASES[0]!]), /unique/);
  assert.throws(() => validateSemanticFoveaCasePlan([]), /empty/);
});

test('semantic-fovea benchmark: target center and 4x4 envelope stay in normalized source space', () => {
  assert.deepEqual(benchmarkTargetCenter(target, 400, 400), { x: 0.375, y: 0.3 });
  assert.deepEqual(benchmarkEnvelopeAt({ x: 0.375, y: 0.3 }), [{ x: 0.375, y: 0.375, weight: 1 }]);
  assert.deepEqual(benchmarkEnvelopeAt({ x: 2, y: -1 }), [{ x: 0.875, y: 0.125, weight: 1 }]);
  assert.throws(() => benchmarkTargetCenter(target, 0, 400), /invalid/);
  assert.throws(() => benchmarkTargetCenter({ ...target, bbox: { x0: 500, y0: 0, x1: 600, y1: 10 } }, 400, 400), /outside/);
});

test('semantic-fovea benchmark: production router selects the target for an off-center real target', () => {
  const center = benchmarkTargetCenter(target, 400, 400);
  const base = gazeRouter([]);
  const decision = semanticFoveaRouter({
    intent: target.label,
    landmarks: [{ description: target.label, normalized: center, score: 1 }],
    envelope: benchmarkEnvelopeAt(center),
    base,
  });
  assert.equal(decision.route, 'semantic');
  assert.deepEqual(decision.center, center);
  assert.ok(decision.score > base.score);
});

test('semantic-fovea benchmark: target scoring requires exact label, IoU and center containment', () => {
  const exact = scoreBenchmarkTarget(target, [{ label: 'Save Report', bbox: { ...target.bbox } }]);
  assert.equal(exact.labelMatched, true);
  assert.equal(exact.hit, true);
  assert.equal(exact.targetIou, 1);
  assert.equal(exact.centerErrorPx, 0);

  const lowIou = scoreBenchmarkTarget(target, [{ label: 'Save Report', bbox: { x0: 100, y0: 100, x1: 110, y1: 110 } }]);
  assert.equal(lowIou.labelMatched, true);
  assert.equal(lowIou.hit, false);
  assert.ok(lowIou.targetIou > 0 && lowIou.targetIou < 0.5);

  const outside = scoreBenchmarkTarget(target, [{ label: 'Save Report', bbox: { x0: 300, y0: 300, x1: 400, y1: 340 } }]);
  assert.equal(outside.labelMatched, true);
  assert.equal(outside.hit, false);
  assert.equal(outside.targetIou, 0);

  const wrongLabel = scoreBenchmarkTarget(target, [{ label: 'Cancel', bbox: { ...target.bbox } }]);
  assert.equal(wrongLabel.labelMatched, false);
  assert.equal(wrongLabel.hit, false);
  assert.equal(wrongLabel.matchedPredictionIndex, null);
});

test('semantic-fovea benchmark: summaries and three-way comparison do not turn ties into wins', () => {
  const rows = [
    { hit: true, targetIou: 0.9, labelMatched: true, centerErrorPx: 2, predictionCount: 1, matchedPredictionIndex: 0, ok: true },
    { hit: false, targetIou: 0.2, labelMatched: true, centerErrorPx: 30, predictionCount: 1, matchedPredictionIndex: 0, ok: true },
    { hit: false, targetIou: 0, labelMatched: false, centerErrorPx: null, predictionCount: 0, matchedPredictionIndex: null, ok: false },
  ];
  const summary = summarizeBenchmarkScores(rows);
  assert.equal(summary.observations, 3);
  assert.equal(summary.hits, 1);
  assert.equal(summary.hitRate, 1 / 3);
  assert.equal(summary.requestFailures, 1);
  assert.equal(compareBenchmarkArmSummaries(summary, summary).quality.verdict, 'tie');
  assert.equal(compareBenchmarkArmSummaries(summary, { ...summary, hitRate: 0.5, meanTargetIou: 0.4 }).quality.verdict, 'improved');
  assert.equal(compareBenchmarkArmSummaries(summary, { ...summary, hitRate: 0.2 }).quality.verdict, 'degraded');
  assert.equal(summarizeBenchmarkScores([]).hitRate, null);
});

test('semantic-fovea benchmark: equal actual request budgets require identical dimensions and token estimates', () => {
  assert.equal(benchmarkPairBudgetMatches({ width: 376, height: 251, tokens: 126 }, { width: 376, height: 251, tokens: 126 }), true);
  assert.equal(benchmarkPairBudgetMatches({ width: 376, height: 251, tokens: 126 }, { width: 375, height: 251, tokens: 126 }), false);
  assert.equal(benchmarkPairBudgetMatches(null, { width: 376, height: 251, tokens: 126 }), false);
});

test('semantic-fovea benchmark: offline CLI validates accepted crops with zero VLM requests', async () => {
  const outDir = await mkdtemp(join(tmpdir(), 'dsh-semantic-fovea-offline-'));
  try {
    const script = join(import.meta.dirname, '..', 'bench', 'probe-semantic-fovea-vlm-ab.mjs');
    await execFileAsync(process.execPath, [script, '--offline-only', '--out-dir', outDir], { timeout: 30_000 });
    const report = JSON.parse(await readFile(join(outDir, 'offline-check.json'), 'utf8'));
    assert.equal(report.status, 'PASS');
    assert.equal(report.requestCount, 0);
    assert.equal(report.cases, 4);
    assert.equal(report.boundaries.vlmCalled, false);
    assert.equal(report.boundaries.topLevelGoalComplete, false);
    assert.ok(report.rows.every((row: { budgetMatch: boolean; distinctImages: boolean }) => row.budgetMatch && row.distinctImages));
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
});

test('semantic-fovea benchmark: blur mode keeps full image geometry with equal arm budgets', async () => {
  const outDir = await mkdtemp(join(tmpdir(), 'dsh-semantic-fovea-blur-'));
  try {
    const script = join(import.meta.dirname, '..', 'bench', 'probe-semantic-fovea-vlm-ab.mjs');
    await execFileAsync(process.execPath, [script, '--offline-only', '--fovea-mode', 'blur', '--out-dir', outDir], { timeout: 30_000 });
    const report = JSON.parse(await readFile(join(outDir, 'offline-check.json'), 'utf8'));
    assert.equal(report.status, 'PASS');
    assert.equal(report.foveaMode, 'blur');
    assert.equal(report.requestCount, 0);
    assert.ok(report.rows.every((row: {
      width: number;
      height: number;
      budgetMatch: boolean;
      distinctImages: boolean;
      geometric: { width: number; height: number; strategy: string; insetRect: unknown };
      semantic: { width: number; height: number; strategy: string; insetRect: unknown };
    }) => row.budgetMatch && row.distinctImages
      && row.geometric.width === row.width && row.geometric.height === row.height
      && row.semantic.width === row.width && row.semantic.height === row.height
      && row.geometric.strategy.includes('+fovea') && !row.geometric.strategy.includes('+inset')
      && row.semantic.strategy.includes('+fovea') && !row.semantic.strategy.includes('+inset')
      && row.geometric.insetRect === null && row.semantic.insetRect === null));
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
});

test('semantic-fovea benchmark: coordinate-space selector is recorded without changing offline budgets', async () => {
  const outDir = await mkdtemp(join(tmpdir(), 'dsh-semantic-fovea-coords-'));
  try {
    const script = join(import.meta.dirname, '..', 'bench', 'probe-semantic-fovea-vlm-ab.mjs');
    await execFileAsync(process.execPath, [script, '--offline-only', '--coordinate-space', 'normalized', '--out-dir', outDir], { timeout: 30_000 });
    const report = JSON.parse(await readFile(join(outDir, 'offline-check.json'), 'utf8'));
    assert.equal(report.status, 'PASS');
    assert.equal(report.coordinateSpace, 'normalized');
    assert.equal(report.requestCount, 0);
    assert.ok(report.rows.every((row: { budgetMatch: boolean; distinctImages: boolean }) => row.budgetMatch && row.distinctImages));
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
});

test('semantic-fovea benchmark: replay rejects a saved coordinate-space mismatch before requests', async () => {
  const outDir = await mkdtemp(join(tmpdir(), 'dsh-semantic-fovea-coord-replay-'));
  try {
    const script = join(import.meta.dirname, '..', 'bench', 'probe-semantic-fovea-vlm-ab.mjs');
    const replies = [];
    for (const item of SEMANTIC_FOVEA_CASES) {
      for (const arm of ['geometric', 'semantic']) {
        replies.push({ key: `${item.id}:1:${arm}`, reply: { elements: [] } });
      }
    }
    await writeFile(join(outDir, 'raw-replies.json'), JSON.stringify({
      model: 'fixture', foveaMode: 'inset', coordinateSpace: 'encoded', runs: replies,
    }));
    let failure: unknown = null;
    try {
      await execFileAsync(process.execPath, [script, '--runs', '1', '--replay-only', '--coordinate-space', 'normalized', '--out-dir', outDir], { timeout: 30_000 });
    } catch (error) {
      failure = error;
    }
    assert.ok(failure, 'coordinate-space mismatch must fail closed');
    assert.match(String(failure), /coordinate space/);
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
});

test('semantic-fovea benchmark: replay CLI is zero-network and fails closed on digest mismatch', async () => {
  const outDir = await mkdtemp(join(tmpdir(), 'dsh-semantic-fovea-replay-'));
  try {
    const script = join(import.meta.dirname, '..', 'bench', 'probe-semantic-fovea-vlm-ab.mjs');
    const replies = [];
    for (const item of SEMANTIC_FOVEA_CASES) {
      for (const arm of ['geometric', 'semantic']) {
        replies.push({ key: `${item.id}:1:${arm}`, reply: { elements: [] } });
      }
    }
    await writeFile(join(outDir, 'raw-replies.json'), JSON.stringify({ model: 'fixture', runs: replies }));
    await writeFile(join(outDir, 'runs.json'), JSON.stringify({ evidenceDigest: 'deliberately-wrong' }));
    let failure: unknown = null;
    try {
      await execFileAsync(process.execPath, [script, '--runs', '1', '--replay-only', '--out-dir', outDir], { timeout: 30_000 });
    } catch (error) {
      failure = error;
    }
    assert.ok(failure, 'digest mismatch must exit nonzero');
    const report = JSON.parse(await readFile(join(outDir, 'summary-replay.json'), 'utf8'));
    assert.equal(report.status, 'FAIL');
    assert.equal(report.requestCount, 0);
    assert.equal(report.replayMatches, false);
    assert.equal(report.allRequestsOk, true);
    assert.equal(report.boundaries.topLevelGoalComplete, false);
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
});
