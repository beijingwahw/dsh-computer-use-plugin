// Pure metric/fixture regressions for the real VLM grounding A/B benchmark.
// Zero network, zero model calls, zero clock: the model-facing probe lives in bench/.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const load = (p: string): Promise<any> => import(p);
const core = await load(new URL('../bench/groundingBenchmarkCore.mjs', import.meta.url).href);

test('grounding benchmark grid prompt instruction is appended exactly once', () => {
  assert.equal(core.appendGridPrompt('base'), `base${core.GRID_PROMPT_INSTRUCTION}`);
  assert.equal(core.appendGridPrompt(`base${core.GRID_PROMPT_INSTRUCTION}`), `base${core.GRID_PROMPT_INSTRUCTION}`);
  assert.equal(core.appendGridPrompt(''), core.GRID_PROMPT_INSTRUCTION);
});

test('grounding benchmark fixture is bounded, unique, and renders every label', () => {
  const gt = core.fixtureGroundTruth();
  assert.equal(gt.length, 13);
  assert.equal(new Set(gt.map((el: any) => el.id)).size, gt.length);
  assert.equal(new Set(gt.map((el: any) => el.label)).size, gt.length);
  for (const el of gt) {
    assert.ok(el.bbox.x0 >= 0 && el.bbox.y0 >= 0);
    assert.ok(el.bbox.x1 <= core.FIXTURE_WIDTH && el.bbox.y1 <= core.FIXTURE_HEIGHT);
    assert.ok(el.bbox.x1 > el.bbox.x0 && el.bbox.y1 > el.bbox.y0);
  }
  const svg = core.fixtureSvg();
  for (const el of gt) assert.ok(svg.includes(el.label), el.label);
  assert.ok(svg.includes(`width="${core.FIXTURE_WIDTH}"`));
  assert.ok(svg.includes(`height="${core.FIXTURE_HEIGHT}"`));
});

test('grounding benchmark exact predictions score perfect hits with no false positives', () => {
  const gt = core.fixtureGroundTruth();
  const preds = gt.map((el: any) => ({
    label: el.label,
    role: el.role,
    bbox: { ...el.bbox },
    center: core.bboxCenter(el.bbox),
    confidence: 0.95,
  }));
  const score = core.scorePredictions(gt, preds);
  assert.equal(score.hitCount, gt.length);
  assert.equal(score.hitRate, 1);
  assert.equal(score.labelMatchRate, 1);
  assert.equal(score.meanMatchedIou, 1);
  assert.equal(score.meanMatchedCenterErrorPx, 0);
  assert.equal(score.falsePositiveCount, 0);
  assert.equal(score.highConfidenceFalsePositiveRate, 0);
});

test('grounding benchmark shifted boxes lose IoU and can miss despite matching labels', () => {
  const gt = [{ id: 'a', label: 'Alpha', bbox: { x0: 0, y0: 0, x1: 100, y1: 50 } }];
  const preds = [{ label: 'Alpha', bbox: { x0: 80, y0: 0, x1: 180, y1: 50 }, confidence: 0.99 }];
  const score = core.scorePredictions(gt, preds);
  assert.equal(score.hitCount, 0);
  assert.equal(score.labelMatchRate, 1);
  assert.ok(score.meanMatchedIou > 0 && score.meanMatchedIou < core.HIT_IOU_MIN);
  assert.equal(score.misses[0].reason, 'center-outside');
});

test('grounding benchmark matching is one-to-one and duplicate predictions become false positives', () => {
  const gt = [{ id: 'a', label: 'Alpha', bbox: { x0: 0, y0: 0, x1: 100, y1: 50 } }];
  const preds = [
    { label: 'Alpha', bbox: { x0: 0, y0: 0, x1: 100, y1: 50 }, confidence: 0.9 },
    { label: 'Alpha', bbox: { x0: 0, y0: 0, x1: 100, y1: 50 }, confidence: 0.95 },
  ];
  const score = core.scorePredictions(gt, preds);
  assert.equal(score.hitCount, 1);
  assert.equal(score.falsePositiveCount, 1);
  assert.equal(score.highConfidenceFalsePositiveCount, 1);
  assert.equal(score.highConfidenceFalsePositiveRate, 0.5);
});

test('grounding benchmark label mismatches are false positives even with perfect geometry', () => {
  const gt = [{ id: 'a', label: 'Save Report', bbox: { x0: 0, y0: 0, x1: 100, y1: 50 } }];
  const preds = [{ label: 'Save', bbox: { x0: 0, y0: 0, x1: 100, y1: 50 }, confidence: 0.99 }];
  const score = core.scorePredictions(gt, preds);
  assert.equal(score.hitCount, 0);
  assert.equal(score.labelMatchRate, 0);
  assert.equal(score.falsePositiveCount, 1);
  assert.equal(score.misses[0].reason, 'unmatched');
});

test('grounding benchmark deduplicates same-label overlap while preserving distinct targets', () => {
  const predictions = [
    { label: 'Save', bbox: { x0: 0, y0: 0, x1: 100, y1: 50 }, confidence: 0.7 },
    { label: 'Save', bbox: { x0: 10, y0: 5, x1: 110, y1: 55 }, confidence: 0.9 },
    { label: 'Save', bbox: { x0: 300, y0: 0, x1: 400, y1: 50 }, confidence: 0.8 },
    { label: 'Cancel', bbox: { x0: 0, y0: 0, x1: 100, y1: 50 }, confidence: 0.95 },
    { label: '', bbox: { x0: 500, y0: 0, x1: 550, y1: 50 }, confidence: 0.5 },
    { label: '', bbox: { x0: 500, y0: 0, x1: 550, y1: 50 }, confidence: 0.6 },
  ];
  const deduped = core.dedupePredictions(predictions);
  assert.equal(deduped.length, 5);
  assert.equal(deduped[0].confidence, 0.9, 'higher-confidence duplicate wins while original slot order is preserved');
  assert.equal(deduped[1].label, 'Save');
  assert.equal(deduped[2].label, 'Cancel');
  assert.equal(deduped.filter((p: any) => p.label === '').length, 2, 'empty labels are not spatially clustered');
});

test('grounding benchmark summaries average finite metrics and preserve miss labels', () => {
  const gt = [
    { id: 'a', label: 'Alpha', bbox: { x0: 0, y0: 0, x1: 100, y1: 50 } },
    { id: 'b', label: 'Beta', bbox: { x0: 120, y0: 0, x1: 220, y1: 50 } },
  ];
  const a = core.scorePredictions(gt, [
    { label: 'Alpha', bbox: { ...gt[0].bbox }, confidence: 0.9 },
  ]);
  const b = core.scorePredictions(gt, [
    { label: 'Alpha', bbox: { ...gt[0].bbox }, confidence: 0.9 },
    { label: 'Beta', bbox: { ...gt[1].bbox }, confidence: 0.9 },
  ]);
  const summary = core.summarizeScores([a, b]);
  assert.equal(summary.runs, 2);
  assert.equal(summary.hitRate, 0.75);
  assert.deepEqual(summary.missLabels, ['Beta']);
});

test('grounding benchmark arm comparison reports signed deltas and quality direction', () => {
  const baseline = { hitRate: 0.5, falsePositiveRate: 0.4, highConfidenceFalsePositiveRate: 0.5 };
  const candidate = { hitRate: 0.75, falsePositiveRate: 0.2, highConfidenceFalsePositiveRate: 0.25 };
  const comparison = core.compareArmSummaries(baseline, candidate);
  assert.equal(comparison.delta.hitRate, 0.25);
  assert.equal(comparison.delta.falsePositiveRate, -0.2);
  assert.equal(comparison.quality.hitRateNonDecreasing, true);
  assert.equal(comparison.quality.falsePositiveRateNonIncreasing, true);
  assert.equal(comparison.quality.highConfidenceFalsePositiveRateNonIncreasing, true);
});

test('grounding benchmark malformed boxes never count as hits', () => {
  const gt = [{ id: 'a', label: 'Alpha', bbox: { x0: 0, y0: 0, x1: 100, y1: 50 } }];
  for (const bbox of [null, {}, { x0: 0, y0: 0, x1: 0, y1: 0 }, { x0: NaN, y0: 0, x1: 1, y1: 1 }]) {
    const score = core.scorePredictions(gt, [{ label: 'Alpha', bbox, confidence: 1 }]);
    assert.equal(score.hitCount, 0);
    assert.equal(score.falsePositiveCount, 1);
  }
});
