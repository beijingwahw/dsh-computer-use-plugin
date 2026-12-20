import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planActiveRoi, type ActiveRoiPlannerInput } from '../src/vlm/activeRoiPlanner.ts';
import type { Bbox } from '../src/vlm/codec.ts';
import type { GroundedElement } from '../src/vlm/grounding.ts';
import type { LocalElement } from '../src/vlm/arbitration.ts';

function box(x0: number, y0: number, x1: number, y1: number): Bbox {
  return { x0, y0, x1, y1 };
}

function grounded(label: string, bbox: Bbox, confidence = 0.9): GroundedElement {
  return {
    id: label, label, role: 'button', bbox,
    center: { x: (bbox.x0 + bbox.x1) / 2, y: (bbox.y0 + bbox.y1) / 2 },
    confidence, source: 'vlm',
  };
}

function local(label: string, bbox: Bbox): LocalElement {
  return { label, bbox, confidence: 0.98, role: 'button', source: 'uia' };
}

function input(overrides: Partial<ActiveRoiPlannerInput> = {}): ActiveRoiPlannerInput {
  return { width: 800, height: 600, ...overrides };
}

function contains(outer: Bbox, inner: Bbox): boolean {
  return outer.x0 <= inner.x0 && outer.y0 <= inner.y0 && outer.x1 >= inner.x1 && outer.y1 >= inner.y1;
}

test('active ROI planner: no signal and invalid dimensions return null', () => {
  assert.equal(planActiveRoi(input()), null);
  assert.equal(planActiveRoi(input({ width: 0, height: 600 })), null);
  assert.equal(planActiveRoi(input({ candidateLabels: ['Alpha'] })), null);
});

test('active ROI planner: a missing local target produces one bounded expanded ROI', () => {
  const target = local('Alpha', box(100, 100, 140, 140));
  const plan = planActiveRoi(input({ candidateLabels: ['Alpha'], localElements: [target] }));
  assert.ok(plan);
  assert.equal(plan.reason, 'missing-label');
  assert.equal(plan.targets.length, 1);
  assert.equal(plan.targets[0]?.label, 'Alpha');
  assert.deepEqual(plan.targets[0]?.signals, ['missing-label']);
  assert.ok(contains(plan.roi, target.bbox));
  assert.ok(plan.roi.x0 >= 0 && plan.roi.y0 >= 0 && plan.roi.x1 <= 800 && plan.roi.y1 <= 600);
  assert.ok(plan.informationGain > 0 && plan.cost > 0);
  assert.ok(Math.abs(plan.score - plan.informationGain / plan.cost) < 0.00001);
});

test('active ROI planner: nearby missing targets share one crop', () => {
  const alpha = local('Alpha', box(100, 100, 140, 140));
  const beta = local('Beta', box(180, 110, 220, 150));
  const plan = planActiveRoi(input({ candidateLabels: ['Beta', 'Alpha'], localElements: [beta, alpha] }));
  assert.ok(plan);
  assert.equal(plan.reason, 'shared-multi-target');
  assert.equal(plan.targets.length, 2);
  assert.deepEqual(plan.targets.map(target => target.label), ['Alpha', 'Beta']);
  assert.ok(contains(plan.roi, alpha.bbox));
  assert.ok(contains(plan.roi, beta.bbox));
  assert.ok(plan.notes.includes('shared-roi'));
});

test('active ROI planner: distant targets are not merged beyond hard ROI bounds', () => {
  const alpha = local('Alpha', box(40, 40, 80, 80));
  const beta = local('Beta', box(700, 500, 740, 540));
  const plan = planActiveRoi(input({ candidateLabels: ['Alpha', 'Beta'], localElements: [alpha, beta] }));
  assert.ok(plan);
  assert.equal(plan.targets.length, 1);
  assert.equal(plan.reason, 'missing-label');
  assert.ok(contains(plan.roi, plan.targets[0]!.bbox));
});

test('active ROI planner: ambiguity, low confidence, and local disagreement become explicit signals', () => {
  const localAlpha = local('Alpha', box(300, 100, 340, 140));
  const ambiguous = planActiveRoi(input({
    candidateLabels: ['Alpha'],
    elements: [grounded('Alpha', box(20, 20, 50, 50)), grounded('Alpha', box(60, 60, 90, 90))],
    localElements: [localAlpha],
  }));
  assert.ok(ambiguous);
  assert.equal(ambiguous.reason, 'ambiguous');
  assert.ok(ambiguous.targets[0]?.signals.includes('ambiguous'));
  assert.deepEqual(ambiguous.targets[0]?.bbox, localAlpha.bbox);

  const low = planActiveRoi(input({ elements: [grounded('Beta', box(400, 200, 440, 240), 0.2)] }));
  assert.ok(low);
  assert.equal(low.reason, 'low-confidence');
  assert.ok(low.targets[0]?.signals.includes('low-confidence'));

  const disagreement = planActiveRoi(input({
    candidateLabels: ['Alpha'],
    elements: [grounded('Alpha', box(0, 0, 20, 20), 0.95)],
    localElements: [localAlpha],
  }));
  assert.ok(disagreement);
  assert.equal(disagreement.reason, 'local-disagreement');
  assert.ok(disagreement.targets[0]?.signals.includes('local-disagreement'));
  assert.deepEqual(disagreement.targets[0]?.bbox, localAlpha.bbox);
});

test('active ROI planner: unique local candidate evidence suppresses predictive residuals', () => {
  const residual = box(500, 300, 540, 340);
  const plan = planActiveRoi(input({
    candidateLabels: ['Alpha'],
    localElements: [local('Alpha', box(100, 100, 300, 300))],
    residualTargets: [{ label: 'Gamma', bbox: residual, weight: 0.99 }],
  }));
  assert.ok(plan);
  assert.equal(plan.reason, 'missing-label');
  assert.equal(plan.targets.length, 1);
  assert.equal(plan.targets[0]?.label, 'Alpha');
  assert.deepEqual(plan.targets[0]?.signals, ['missing-label']);
  assert.ok(plan.notes.includes('predictive-residual-suppressed-by-local'));
  assert.ok(!plan.targets.some(target => target.signals.includes('predictive-residual')));
});

test('active ROI planner: predictive residuals require uncertain current-frame corroboration', () => {
  const residual = box(500, 300, 540, 340);
  const noLocal = planActiveRoi(input({
    candidateLabels: ['Alpha'],
    elements: [grounded('Alpha', residual, 0.7)],
    residualTargets: [{ label: 'Gamma', bbox: residual, weight: 0.99 }],
  }));
  assert.ok(noLocal);
  assert.equal(noLocal.reason, 'predictive-residual');
  assert.equal(noLocal.targets[0]?.label, 'Gamma');
  assert.ok(noLocal.targets[0]?.signals.includes('predictive-residual'));
  assert.ok(noLocal.notes.includes('predictive-residual'));
  assert.ok(!noLocal.notes.includes('predictive-residual-suppressed-by-local'));

  const ambiguousLocal = planActiveRoi(input({
    candidateLabels: ['Alpha'],
    localElements: [local('Alpha', box(100, 100, 140, 140)), local('Alpha', box(200, 200, 240, 240))],
    elements: [grounded('Alpha', residual, 0.7)],
    residualTargets: [{ label: 'Gamma', bbox: residual, weight: 0.99 }],
  }));
  assert.ok(ambiguousLocal);
  assert.equal(ambiguousLocal.reason, 'predictive-residual');
  assert.ok(ambiguousLocal.targets[0]?.signals.includes('predictive-residual'));
});

test('active ROI planner: uncorroborated and already-confident residuals do not trigger passes', () => {
  const residual = box(500, 300, 540, 340);
  const uncorroborated = planActiveRoi(input({
    candidateLabels: ['Alpha'],
    elements: [grounded('Beta', box(100, 100, 140, 140), 0.5)],
    residualTargets: [{ label: 'Gamma', bbox: residual, weight: 0.99 }],
  }));
  assert.ok(uncorroborated);
  assert.equal(uncorroborated.reason, 'low-confidence');
  assert.ok(uncorroborated.notes.includes('predictive-residual-uncorroborated'));
  assert.ok(!uncorroborated.targets.some(target => target.signals.includes('predictive-residual')));

  const alreadyConfident = planActiveRoi(input({
    candidateLabels: ['Alpha'],
    elements: [
      grounded('Alpha', residual, 0.95),
      grounded('Beta', box(100, 100, 140, 140), 0.5),
    ],
    residualTargets: [{ label: 'Gamma', bbox: residual, weight: 0.99 }],
  }));
  assert.ok(alreadyConfident);
  assert.equal(alreadyConfident.reason, 'low-confidence');
  assert.ok(alreadyConfident.notes.includes('predictive-residual-already-confident'));
  assert.ok(!alreadyConfident.targets.some(target => target.signals.includes('predictive-residual')));
});

test('active ROI planner: suppressed residuals do not create a pass when local evidence is already consistent', () => {
  const targetBox = box(100, 100, 140, 140);
  const plan = planActiveRoi(input({
    candidateLabels: ['Alpha'],
    localElements: [local('Alpha', targetBox)],
    elements: [grounded('Alpha', targetBox, 0.95)],
    residualTargets: [{ label: 'Gamma', bbox: box(500, 300, 540, 340), weight: 0.99 }],
  }));
  assert.equal(plan, null);
});

test('active ROI planner: repeated history expands the retry ROI and lowers novelty', () => {
  const target = local('Alpha', box(100, 100, 140, 140));
  const first = planActiveRoi(input({ candidateLabels: ['Alpha'], localElements: [target] }));
  assert.ok(first);
  const retry = planActiveRoi(input({
    candidateLabels: ['Alpha'],
    localElements: [target],
    history: [{ roi: first.roi, reason: first.reason, unresolvedLabels: ['Alpha'] }],
  }));
  assert.ok(retry);
  assert.ok(retry.notes.includes('repeat-target-expanded'));
  assert.ok(retry.roi.x1 - retry.roi.x0 >= first.roi.x1 - first.roi.x0);
  assert.ok(retry.roi.y1 - retry.roi.y0 >= first.roi.y1 - first.roi.y0);
  assert.ok(retry.informationGain < first.informationGain);
});

test('active ROI planner: fovea prior is a bounded fallback for missing labels without local boxes', () => {
  const plan = planActiveRoi(input({ candidateLabels: ['Alpha'], foveaCenter: { x: 0.5, y: 0.5 } }));
  assert.ok(plan);
  assert.equal(plan.reason, 'missing-label');
  assert.equal(plan.targets[0]?.label, '');
  assert.deepEqual(plan.targets[0]?.signals, ['fovea-prior']);
  assert.ok(contains(plan.roi, box(300, 200, 500, 400)));
});

test('active ROI planner: target and ROI bounds are enforced', () => {
  const locals = ['Alpha', 'Beta', 'Gamma'].map((label, index) => local(label, box(100 + index * 30, 100, 130 + index * 30, 130)));
  const plan = planActiveRoi(input({ candidateLabels: ['Alpha', 'Beta', 'Gamma'], localElements: locals, maxTargets: 2 }));
  assert.ok(plan);
  assert.equal(plan.targets.length, 2);
  const ratio = ((plan.roi.x1 - plan.roi.x0) * (plan.roi.y1 - plan.roi.y0)) / (800 * 600);
  assert.ok(ratio <= 0.25);
  assert.ok(plan.roi.x1 - plan.roi.x0 >= 32 && plan.roi.y1 - plan.roi.y0 >= 32);
});

test('active ROI planner: output is deterministic across input permutations and malformed arrays fail soft', () => {
  const alpha = local('Alpha', box(100, 100, 140, 140));
  const beta = local('Beta', box(180, 110, 220, 150));
  const base: ActiveRoiPlannerInput = {
    width: 800,
    height: 600,
    candidateLabels: ['Alpha', 'Beta'],
    localElements: [alpha, beta],
    elements: [grounded('Gamma', box(400, 300, 440, 340), 0.3)],
    residualTargets: [{ label: 'Delta', bbox: box(500, 400, 540, 440), weight: 0.8 }],
    history: [{ roi: box(0, 0, 100, 100) }],
  };
  const permuted: ActiveRoiPlannerInput = {
    ...base,
    candidateLabels: [...base.candidateLabels!].reverse(),
    localElements: [...base.localElements!].reverse(),
    elements: [...base.elements!].reverse(),
    residualTargets: [...base.residualTargets!].reverse(),
    history: [...base.history!].reverse(),
  };
  assert.deepEqual(planActiveRoi(base), planActiveRoi(permuted));
  assert.equal(planActiveRoi(input({ candidateLabels: 'bad' as never })), null);
  assert.equal(planActiveRoi(input({ elements: {} as never })), null);
});


