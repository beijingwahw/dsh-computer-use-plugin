import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planFoveaFocus, type FoveaFocusInput } from '../src/vlm/foveaFocus.ts';
import type { Bbox } from '../src/vlm/codec.ts';
import type { GroundedElement } from '../src/vlm/grounding.ts';
import type { LocalElement } from '../src/vlm/arbitration.ts';

function box(x0: number, y0: number, x1: number, y1: number): Bbox {
  return { x0, y0, x1, y1 };
}

function grounded(label: string, bbox: Bbox, confidence = 0.9): GroundedElement {
  return {
    id: label,
    label,
    role: 'button',
    bbox,
    center: { x: (bbox.x0 + bbox.x1) / 2, y: (bbox.y0 + bbox.y1) / 2 },
    confidence,
    source: 'vlm',
  };
}

function local(label: string, bbox: Bbox): LocalElement {
  return { label, bbox, confidence: 0.98, role: 'button', source: 'uia' };
}

function input(overrides: Partial<FoveaFocusInput> = {}): FoveaFocusInput {
  return { width: 800, height: 600, ...overrides };
}

function contains(outer: Bbox, inner: Bbox): boolean {
  return outer.x0 <= inner.x0 && outer.y0 <= inner.y0 && outer.x1 >= inner.x1 && outer.y1 >= inner.y1;
}

test('fovea focus: invalid dimensions and absent coordinates return null', () => {
  assert.equal(planFoveaFocus(input()), null);
  assert.equal(planFoveaFocus(input({ width: 0, height: 600 })), null);
  assert.equal(planFoveaFocus(input({ elements: [] })), null);
  assert.equal(planFoveaFocus(input({ elements: {} as never })), null);
});

test('fovea focus: candidate labels steer width search toward the matching coordinate cluster', () => {
  const noiseA = grounded('Noise A', box(40, 40, 60, 60), 0.95);
  const noiseB = grounded('Noise B', box(65, 45, 85, 65), 0.95);
  const targetA = grounded('Target', box(490, 290, 510, 310), 0.55);
  const targetB = grounded('Target', box(515, 305, 535, 325), 0.55);
  const selected = planFoveaFocus(input({
    candidateLabels: ['Target'],
    elements: [noiseA, noiseB, targetA, targetB],
  }));
  assert.ok(selected);
  assert.equal(selected.report.sampleCount, 4);
  assert.equal(selected.report.usedSampleCount, 4);
  assert.equal(selected.report.clusterCount, 2);
  assert.equal(selected.report.widthCandidates, 2);
  assert.equal(selected.plan.reason, 'fovea-width');
  assert.ok(selected.plan.densityWarp > 1);
  assert.ok(contains(selected.plan.roi, targetA.bbox));
  assert.ok(contains(selected.plan.roi, targetB.bbox));
  assert.ok(selected.plan.roi.x0 >= 0 && selected.plan.roi.y0 >= 0);
  assert.ok(selected.plan.roi.x1 <= 800 && selected.plan.roi.y1 <= 600);
  assert.ok(selected.report.roiAreaRatio <= 0.16);
});

test('fovea focus: width candidates are bounded and output is deterministic under permutation', () => {
  const elements = [
    grounded('A', box(50, 50, 70, 70)),
    grounded('B', box(250, 100, 270, 120)),
    grounded('C', box(500, 300, 520, 320)),
  ];
  const base = input({ elements, maxWidthCandidates: 2 });
  const selected = planFoveaFocus(base);
  assert.ok(selected);
  assert.equal(selected.report.widthCandidates, 2);
  assert.deepEqual(planFoveaFocus({ ...base, elements: [...elements].reverse() }), selected);
});

test('fovea focus: nearby repeat enters consistency-gated depth refinement', () => {
  const first = planFoveaFocus(input({
    candidateLabels: ['Target'],
    elements: [grounded('Target', box(390, 290, 410, 310), 0.5)],
  }));
  assert.ok(first);
  const second = planFoveaFocus(input({
    candidateLabels: ['Target'],
    elements: [grounded('Target', box(400, 300, 420, 320), 0.7)],
    previous: { plan: first.plan },
  }));
  assert.ok(second);
  assert.equal(second.plan.depth, 2);
  assert.equal(second.plan.reason, 'fovea-consistency');
  assert.ok(second.plan.consistency > 0.65 && second.plan.consistency < 0.92);
  assert.equal(second.report.depth, 2);
});

test('fovea focus: high-consistency repeat and max-depth exhaustion stop refinement', () => {
  const first = planFoveaFocus(input({
    candidateLabels: ['Target'],
    elements: [grounded('Target', box(390, 290, 410, 310), 0.5)],
  }));
  assert.ok(first);
  assert.equal(planFoveaFocus(input({
    candidateLabels: ['Target'],
    elements: [grounded('Target', box(390, 290, 410, 310), 0.7)],
    previous: { plan: first.plan },
  })), null);
  assert.equal(planFoveaFocus(input({
    candidateLabels: ['Target'],
    elements: [grounded('Target', box(400, 300, 420, 320), 0.7)],
    previous: { plan: { ...first.plan, depth: 2 } },
    maxDepth: 2,
  })), null);
});

test('fovea focus: repeated history lowers novelty score without changing bounds', () => {
  const elements = [grounded('Target', box(390, 290, 410, 310), 0.5)];
  const fresh = planFoveaFocus(input({ candidateLabels: ['Target'], elements }));
  assert.ok(fresh);
  const repeated = planFoveaFocus(input({
    candidateLabels: ['Target'],
    elements,
    history: [{ roi: fresh.plan.roi, reason: fresh.plan.reason }],
  }));
  assert.ok(repeated);
  assert.ok(repeated.plan.score < fresh.plan.score);
  assert.ok(repeated.report.roiAreaRatio <= 0.16);
});

test('fovea focus: sample cap is explicit and reports remain secret-safe', () => {
  const elements = Array.from({ length: 70 }, (_, index) =>
    grounded(`Secret-${index}`, box(100 + index, 100, 110 + index, 110), 0.5));
  const selected = planFoveaFocus(input({ elements }));
  assert.ok(selected);
  assert.equal(selected.report.sampleCount, 70);
  assert.equal(selected.report.usedSampleCount, 64);
  assert.equal(selected.report.omittedSampleCount, 6);
  assert.ok(selected.report.notes.includes('samples-capped:6'));
  assert.doesNotMatch(JSON.stringify(selected.report), /Secret-|Secret-\d+/);
});

test('fovea focus: unique local disagreement anchors the ROI to structured evidence', () => {
  const vlmBox = box(40, 40, 60, 60);
  const localBox = box(500, 300, 540, 340);
  const selected = planFoveaFocus(input({
    candidateLabels: ['Target'],
    elements: [grounded('Target', vlmBox, 0.4)],
    localElements: [local('Target', localBox)],
  }));
  assert.ok(selected);
  assert.ok(contains(selected.plan.roi, localBox));
  assert.ok(!contains(selected.plan.roi, vlmBox));
  assert.deepEqual(selected.plan.center, { x: 520, y: 320 });
  assert.ok(selected.plan.notes.includes('local-disagreement-verified'));
  assert.ok(selected.report.notes.includes('local-disagreement-verified'));
});

test('fovea focus: local verification preserves legacy floating-point edge expansion', () => {
  const localBox = box(14.625, 259.625, 222.75, 282);
  const selected = planFoveaFocus({
    width: 312,
    height: 282,
    candidateLabels: ['另存为'],
    elements: [grounded('另存为', box(248, 257, 279, 275), 0.4)],
    localElements: [local('另存为', localBox)],
  });
  assert.ok(selected);
  assert.deepEqual(selected.plan.roi, { x0: 0, y0: 254, x1: 275, y1: 282 });
  assert.ok(selected.plan.notes.includes('local-disagreement-verified'));
});

test('fovea focus: local verification uses active-planner geometry when its hard bounds pass', () => {
  const selected = planFoveaFocus({
    width: 312,
    height: 282,
    candidateLabels: ['文件'],
    elements: [grounded('文件', box(10, 20, 50, 40), 0.4)],
    localElements: [local('文件', box(9.625, 39, 54.625, 69))],
  });
  assert.ok(selected);
  assert.deepEqual(selected.plan.roi, { x0: 0, y0: 31, x1: 67, y1: 77 });
  assert.ok(selected.plan.notes.includes('local-disagreement-verified'));
});

test('fovea focus: malformed optional state fails soft and ROI limits hold', () => {
  const selected = planFoveaFocus(input({
    elements: [grounded('Target', box(0, 0, 800, 600), 0.2)],
    maxRoiAreaRatio: 0.05,
    minRoiSize: 256,
  }));
  assert.ok(selected);
  assert.ok(selected.report.roiAreaRatio <= 0.05 + 1e-9);
  assert.equal(planFoveaFocus(input({
    elements: [grounded('Target', box(10, 10, 30, 30))],
    previous: { plan: { ...selected.plan, center: { x: Number.NaN, y: 0 } } },
  })), null);
});
