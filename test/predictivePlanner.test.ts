import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EvidenceGraph } from '../src/evidenceGraph.ts';
import {
  planPredictively,
  type PredictivePlannerRequest,
  type PredictiveWorldModelPort,
} from '../src/autonomy/predictivePlanner.ts';
import { actionSignature } from '../src/autonomy/counterfactual.ts';
import { criterionEvidenceSubject } from '../src/autonomy/evidenceGraphAdapters.ts';
import type { PolicyAction } from '../src/autonomy/policyEngine.ts';
import type { WorldSnapshot } from '../src/autonomy/worldSnapshot.ts';
import type { PredictiveCalibrationFeedback } from '../src/autonomy/predictiveOutcome.ts';

function snapshot(): WorldSnapshot {
  return {
    takenAt: 1_000,
    width: 1_920,
    height: 1_080,
    dhash: 'a'.repeat(16),
    elements: [],
    textDigest: '',
    popups: [],
    focusedRegion: null,
    sceneLabel: '',
    degraded: [],
  };
}

function click(label: string, criterion = label.toLowerCase(), x = 100, y = 100): PolicyAction {
  return {
    kind: 'click',
    target: { label, bbox: { x0: x, y0: y, x1: x + 80, y1: y + 40 }, center: { x: x + 40, y: y + 20 } },
    payload: { criterion: `text:${criterion}` },
    rationale: `click ${label}`,
    expectedEffect: `${label} activated`,
    utility: 0.8,
    riskTier: 'benign',
  };
}

function request(overrides: Partial<PredictivePlannerRequest> = {}): PredictivePlannerRequest {
  return {
    snapshot: snapshot(),
    spec: { goal: 'choose', successCriteria: ['text:alpha', 'text:beta'] },
    candidates: [click('Alpha', 'alpha'), click('Beta', 'beta', 1_000, 600)],
    history: [],
    budgetRemaining: { steps: 5, ms: 1_000 },
    sessionId: 's1',
    surface: 'win32:1',
    now: () => 0,
    options: { maxDepth: 2, beamWidth: 2, maxNodes: 16, maxModelReads: 16, maxDurationMs: 25 },
    ...overrides,
  };
}

test('predictive planner: a single candidate performs no model or graph work', () => {
  let modelReads = 0;
  let graphQueries = 0;
  const graph = { query: () => { graphQueries++; return []; }, conflicts: () => [] } as unknown as EvidenceGraph;
  const worldModel: PredictiveWorldModelPort = { predict: () => { modelReads++; return { top: null }; } };
  const only = click('Only', 'only');
  const result = planPredictively(request({ candidates: [only], worldModel, evidenceGraph: graph }))!;
  assert.equal(result.chosen, only);
  assert.equal(result.path.length, 0);
  assert.equal(result.budget.nodes, 0);
  assert.equal(result.budget.modelReads, 0);
  assert.equal(modelReads, 0);
  assert.equal(graphQueries, 0);
});

test('predictive planner: search is deterministic and stays inside the candidate set', () => {
  const input = request({
    worldModel: {
      predict: (_from, actionKey) => actionKey.includes('22')
        ? { top: { typeId: 'screen-beta', prob: 0.9 }, evidence: 4 }
        : { top: { typeId: 'screen-alpha', prob: 0.2 }, evidence: 2 },
    },
  });
  const first = planPredictively(input)!;
  const second = planPredictively(input)!;
  assert.deepEqual(first, second);
  const allowed = new Set(input.candidates.map(actionSignature));
  assert.ok(allowed.has(actionSignature(first.chosen)));
  assert.deepEqual(new Set(first.ranked.map(row => row.signature)), allowed);
  assert.ok(first.path.every(step => allowed.has(step.signature)));
  assert.equal(first.chosen, first.path[0]?.action);
  assert.equal(first.path[0]?.modelBacked, true);
  assert.ok(first.budget.nodes <= 16);
  assert.ok(first.budget.modelReads <= 16);
});

test('predictive planner: world-model transition probability can change the winner', () => {
  const result = planPredictively(request({
    candidates: [click('Alpha', 'alpha'), click('Beta', 'beta', 1_000, 600)],
    worldModel: {
      predict: (_from, actionKey) => actionKey.includes('22')
        ? { top: { typeId: 'screen-beta', prob: 0.9 }, evidence: 8 }
        : { top: { typeId: 'screen-alpha', prob: 0.1 }, evidence: 2 },
    },
    options: { maxDepth: 1, beamWidth: 2, maxNodes: 8, maxModelReads: 8, maxDurationMs: 25 },
  }))!;
  assert.equal(actionSignature(result.chosen), actionSignature(click('Beta', 'beta', 1_000, 600)));
  assert.equal(result.budget.modelReads, 2);
  assert.ok(result.ranked[0]!.score > result.ranked[1]!.score);
});

test('predictive planner: observed calibration damps model weight without changing candidates', () => {
  const alpha = click('Alpha', 'alpha');
  const beta = click('Beta', 'beta', 1_000, 600);
  alpha.utility = 0.9;
  beta.utility = 0.8;
  const worldModel: PredictiveWorldModelPort = {
    predict: (_from, actionKey) => actionKey.includes('22')
      ? { top: { typeId: 'screen-beta', prob: 0.9 }, evidence: 8 }
      : { top: { typeId: 'screen-alpha', prob: 0.1 }, evidence: 2 },
  };
  const options = { maxDepth: 1, beamWidth: 2, maxNodes: 8, maxModelReads: 8, maxDurationMs: 25 };
  const baseline = planPredictively(request({ candidates: [alpha, beta], worldModel, options }))!;
  const calibration: PredictiveCalibrationFeedback = {
    version: 1, secretSafe: true, observed: 4, matchRate: 0, meanBrierScore: 1,
    reliability: 0, applied: true, reason: 'degraded',
  };
  const damped = planPredictively(request({ candidates: [alpha, beta], worldModel, options, calibration }))!;
  assert.equal(baseline.chosen, beta);
  assert.equal(damped.calibration?.reliability, 0);
  assert.ok(baseline.ranked.find(row => row.signature === actionSignature(beta))!.modelAdjustment > 0);
  assert.ok(damped.ranked.every(row => row.modelAdjustment === 0));
  assert.deepEqual(new Set(damped.ranked.map(row => row.signature)), new Set([actionSignature(alpha), actionSignature(beta)]));
});

test('predictive planner: cold-start and malformed calibration are neutral', () => {
  const worldModel: PredictiveWorldModelPort = {
    predict: (_from, actionKey) => actionKey.includes('22')
      ? { top: { typeId: 'screen-beta', prob: 0.9 }, evidence: 8 }
      : { top: { typeId: 'screen-alpha', prob: 0.1 }, evidence: 2 },
  };
  const options = { maxDepth: 1, beamWidth: 2, maxNodes: 8, maxModelReads: 8, maxDurationMs: 25 };
  const baseline = planPredictively(request({ worldModel, options }))!;
  const cold = planPredictively(request({ worldModel, options, calibration: {
    version: 1, secretSafe: true, observed: 3, matchRate: 0, meanBrierScore: 1,
    reliability: 0, applied: false, reason: 'insufficient-observations',
  } }))!;
  assert.deepEqual(cold, baseline);
  const malformed = planPredictively(request({ worldModel, options, calibration: {
    version: 1, secretSafe: true, observed: 4, matchRate: 0, meanBrierScore: 1,
    reliability: Number.NaN, applied: true, reason: 'degraded',
  } }))!;
  assert.deepEqual(malformed, baseline);
});

test('predictive planner: evidence support and unresolved conflicts affect ranking', () => {
  const graph = new EvidenceGraph({ now: () => 1_000 });
  const alphaSubject = criterionEvidenceSubject('win32:1', 'text:alpha');
  const betaSubject = criterionEvidenceSubject('win32:1', 'text:beta');
  graph.addNode({ kind: 'fact', subject: alphaSubject, claim: 'alpha=true', source: 'verifier', sessionId: 's1', surface: 'win32:1', scope: 'fact:win32:1', at: 900 });
  graph.addNode({ kind: 'fact', subject: alphaSubject, claim: 'alpha=false', source: 'verifier', sessionId: 's1', surface: 'win32:1', scope: 'fact:win32:1', at: 950 });
  graph.addNode({ kind: 'fact', subject: betaSubject, claim: 'beta=true', source: 'verifier', sessionId: 's1', surface: 'win32:1', scope: 'fact:win32:1', at: 975 });
  const result = planPredictively(request({ evidenceGraph: graph, options: { maxDepth: 1, beamWidth: 2, maxNodes: 8, maxModelReads: 0, maxDurationMs: 25 } }))!;
  assert.equal(actionSignature(result.chosen), actionSignature(click('Beta', 'beta', 1_000, 600)));
  assert.ok(result.ranked.find(row => row.signature === actionSignature(click('Alpha', 'alpha')))!.conflictPenalty > 0);
  assert.ok(result.ranked.find(row => row.signature === actionSignature(click('Beta', 'beta', 1_000, 600)))!.evidenceAdjustment > 0);
});

test('predictive planner: active recovery uncertainty demotes the interrupted action family', () => {
  const graph = new EvidenceGraph({ now: () => 1_000 });
  graph.addNode({
    kind: 'recovery',
    subject: 'recovery:1111111111111111:win32:1',
    claim: 'interrupted-post-boundary',
    value: { actionKey: 'autonomy:click', runId: '1111111111111111' },
    source: 'system',
    sessionId: 's1',
    surface: 'win32:1',
    scope: 'recovery:1111111111111111',
    at: 900,
  });
  const alpha = click('Alpha', 'alpha');
  const scroll: PolicyAction = {
    kind: 'scroll',
    payload: { direction: 'down', amount: 1 },
    rationale: 'inspect more content',
    expectedEffect: 'page moves',
    utility: 0.8,
    riskTier: 'benign',
  };
  const result = planPredictively(request({
    candidates: [alpha, scroll],
    evidenceGraph: graph,
    options: { maxDepth: 1, beamWidth: 2, maxNodes: 8, maxModelReads: 0, maxDurationMs: 25 },
  }))!;
  assert.equal(actionSignature(result.chosen), actionSignature(scroll));
  assert.ok(result.ranked.find(row => row.signature === actionSignature(alpha))!.evidenceAdjustment < 0);
  assert.equal(result.ranked.find(row => row.signature === actionSignature(scroll))!.evidenceAdjustment, 0);
});

test('predictive planner: node and model-read budgets are hard caps with honest exhaustion', () => {
  const nodeCapped = planPredictively(request({
    worldModel: { predict: () => ({ top: { typeId: 'screen-next', prob: 0.8 }, evidence: 1 }) },
    options: { maxDepth: 5, beamWidth: 4, maxNodes: 3, maxModelReads: 16, maxDurationMs: 25 },
  }))!;
  assert.ok(nodeCapped.budget.nodes <= 3);
  assert.equal(nodeCapped.budget.exhausted, true);

  let reads = 0;
  const readCapped = planPredictively(request({
    worldModel: { predict: () => { reads++; return { top: { typeId: 'screen-next', prob: 0.8 }, evidence: 1 }; } },
    options: { maxDepth: 3, beamWidth: 2, maxNodes: 16, maxModelReads: 1, maxDurationMs: 25 },
  }))!;
  assert.ok(reads <= 1);
  assert.ok(readCapped.budget.modelReads <= 1);
  assert.equal(readCapped.budget.exhausted, true);
});

test('predictive planner: duration and remaining-task budgets stop search without blocking fallback', () => {
  let clock = 0;
  const timed = planPredictively(request({
    now: () => (clock += 10),
    options: { maxDepth: 3, beamWidth: 2, maxNodes: 16, maxModelReads: 16, maxDurationMs: 15 },
  }))!;
  assert.equal(timed.budget.exhausted, true);
  assert.equal(timed.path.length, 0);
  assert.ok(timed.ranked.length > 0);

  const noTaskBudget = planPredictively(request({ budgetRemaining: { steps: 0, ms: 1_000 } }))!;
  assert.equal(noTaskBudget.budget.exhausted, true);
  assert.equal(noTaskBudget.budget.modelReads, 0);
  assert.equal(noTaskBudget.path.length, 0);
});

test('predictive planner: explicit preferred action remains decisive', () => {
  const alpha = click('Alpha', 'alpha');
  const result = planPredictively(request({
    candidates: [alpha, click('Beta', 'beta', 1_000, 600)],
    preferredActionKeys: [actionSignature(alpha)],
    worldModel: {
      predict: (_from, actionKey) => actionKey.includes('22')
        ? { top: { typeId: 'screen-beta', prob: 0.95 }, evidence: 10 }
        : { top: { typeId: 'screen-alpha', prob: 0.05 }, evidence: 1 },
    },
  }))!;
  assert.equal(result.chosen, alpha);
});

test('predictive planner: model and evidence failures are fail-soft', () => {
  const graph = {
    query: () => { throw new Error('graph offline'); },
    conflicts: () => { throw new Error('graph offline'); },
  } as unknown as EvidenceGraph;
  const result = planPredictively(request({
    worldModel: { predict: () => { throw new Error('model offline'); } },
    evidenceGraph: graph,
  }))!;
  assert.ok(result.chosen);
  assert.ok(result.ranked.length > 0);
  assert.ok(result.path.length > 0);
});

test('predictive planner: malformed candidate sets return null instead of inventing actions', () => {
  assert.equal(planPredictively(request({ candidates: [] })), null);
  assert.equal(planPredictively(request({ candidates: [null as never] })), null);
  assert.equal(planPredictively(request({ candidates: [{ ...click('Bad'), riskTier: 'unknown' as never }] })), null);
});
