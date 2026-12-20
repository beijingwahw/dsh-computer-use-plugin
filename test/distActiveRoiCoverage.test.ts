import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import sharp from 'sharp';

const require = createRequire(import.meta.url);
const { planActiveRoi } = require('../dist/vlm/activeRoiPlanner.js');
const { runGroundingSpine } = require('../dist/vlm/groundingSpine.js');

function box(x0: number, y0: number, x1: number, y1: number) {
  return { x0, y0, x1, y1 };
}

function local(label: string, bbox: any) {
  return { label, bbox, confidence: 0.98, role: 'button', source: 'uia' };
}

function grounded(label: string, bbox: any, confidence = 0.9) {
  return {
    id: label, label, role: 'button', bbox, confidence, source: 'vlm',
    center: { x: (bbox.x0 + bbox.x1) / 2, y: (bbox.y0 + bbox.y1) / 2 },
  };
}

async function png(width = 800, height = 600): Promise<Buffer> {
  return sharp({ create: { width, height, channels: 3, background: '#303030' } }).png().toBuffer();
}

function scriptedClient(replies: Array<{ ok: boolean; value?: unknown; error?: string }>) {
  const requests: any[] = [];
  let index = 0;
  return {
    requests,
    client: {
      configured: true,
      chatJson: async (req: any) => {
        requests.push(req);
        const reply = replies[Math.min(index++, replies.length - 1)]!;
        return { ok: reply.ok, value: reply.value, error: reply.error, raw: JSON.stringify(reply.value ?? {}) };
      },
    },
  };
}

test('dist active ROI coverage: planner handles single, shared, distant, ambiguous, residual, history, and malformed inputs', () => {
  assert.equal(planActiveRoi({ width: 800, height: 600 }), null);
  assert.equal(planActiveRoi({ width: 0, height: 600 }), null);

  const alpha = local('Alpha', box(100, 100, 140, 140));
  const beta = local('Beta', box(180, 110, 220, 150));
  const single = planActiveRoi({ width: 800, height: 600, candidateLabels: ['Alpha'], localElements: [alpha] });
  assert.equal(single.reason, 'missing-label');
  assert.equal(single.targets.length, 1);

  const shared = planActiveRoi({ width: 800, height: 600, candidateLabels: ['Beta', 'Alpha'], localElements: [beta, alpha] });
  assert.equal(shared.reason, 'shared-multi-target');
  assert.equal(shared.targets.length, 2);
  assert.ok(shared.notes.includes('shared-roi'));

  const far = planActiveRoi({
    width: 800, height: 600, candidateLabels: ['Alpha', 'Beta'],
    localElements: [local('Alpha', box(40, 40, 80, 80)), local('Beta', box(700, 500, 740, 540))],
  });
  assert.equal(far.targets.length, 1);

  const ambiguous = planActiveRoi({
    width: 800, height: 600, candidateLabels: ['Alpha'],
    elements: [grounded('Alpha', box(20, 20, 50, 50)), grounded('Alpha', box(60, 60, 90, 90))],
    localElements: [local('Alpha', box(300, 100, 340, 140))],
  });
  assert.equal(ambiguous.reason, 'ambiguous');
  assert.ok(ambiguous.targets[0].signals.includes('ambiguous'));

  const low = planActiveRoi({ width: 800, height: 600, elements: [grounded('Beta', box(400, 200, 440, 240), 0.2)] });
  assert.equal(low.reason, 'low-confidence');

  const disagreement = planActiveRoi({
    width: 800, height: 600, candidateLabels: ['Alpha'],
    elements: [grounded('Alpha', box(0, 0, 20, 20), 0.95)],
    localElements: [local('Alpha', box(300, 100, 340, 140))],
  });
  assert.equal(disagreement.reason, 'local-disagreement');

  const residualBox = box(500, 300, 540, 340);
  const residual = planActiveRoi({
    width: 800, height: 600,
    elements: [grounded('Alpha', residualBox, 0.7)],
    residualTargets: [{ label: 'Gamma', bbox: residualBox, weight: 0.99 }],
  });
  assert.equal(residual.reason, 'predictive-residual');
  assert.ok(residual.notes.includes('predictive-residual'));

  const uncorroborated = planActiveRoi({
    width: 800, height: 600,
    candidateLabels: ['Alpha'],
    elements: [grounded('Beta', box(100, 100, 140, 140), 0.5)],
    residualTargets: [{ label: 'Gamma', bbox: residualBox, weight: 0.99 }],
  });
  assert.equal(uncorroborated.reason, 'low-confidence');
  assert.ok(uncorroborated.notes.includes('predictive-residual-uncorroborated'));
  assert.ok(!uncorroborated.targets.some((target: any) => target.signals.includes('predictive-residual')));

  const alreadyConfident = planActiveRoi({
    width: 800, height: 600,
    candidateLabels: ['Alpha'],
    elements: [grounded('Alpha', residualBox, 0.95), grounded('Beta', box(100, 100, 140, 140), 0.5)],
    residualTargets: [{ label: 'Gamma', bbox: residualBox, weight: 0.99 }],
  });
  assert.equal(alreadyConfident.reason, 'low-confidence');
  assert.ok(alreadyConfident.notes.includes('predictive-residual-already-confident'));
  assert.ok(!alreadyConfident.targets.some((target: any) => target.signals.includes('predictive-residual')));

  const suppressed = planActiveRoi({
    width: 800, height: 600,
    candidateLabels: ['Alpha'],
    localElements: [local('Alpha', box(100, 100, 300, 300))],
    residualTargets: [{ label: 'Gamma', bbox: box(500, 300, 540, 340), weight: 0.99 }],
  });
  assert.equal(suppressed.reason, 'missing-label');
  assert.equal(suppressed.targets.length, 1);
  assert.equal(suppressed.targets[0].label, 'Alpha');
  assert.ok(suppressed.notes.includes('predictive-residual-suppressed-by-local'));
  assert.ok(!suppressed.targets.some((target: any) => target.signals.includes('predictive-residual')));
  assert.equal(planActiveRoi({
    width: 800, height: 600,
    candidateLabels: ['Alpha'],
    localElements: [local('Alpha', box(100, 100, 140, 140))],
    elements: [grounded('Alpha', box(100, 100, 140, 140), 0.95)],
    residualTargets: [{ label: 'Gamma', bbox: box(500, 300, 540, 340), weight: 0.99 }],
  }), null);

  const retry = planActiveRoi({
    width: 800, height: 600, candidateLabels: ['Alpha'], localElements: [alpha],
    history: [{ roi: single.roi, reason: single.reason, unresolvedLabels: ['Alpha'] }],
  });
  assert.ok(retry.notes.includes('repeat-target-expanded'));
  assert.ok(retry.informationGain < single.informationGain);

  const fovea = planActiveRoi({ width: 800, height: 600, candidateLabels: ['Alpha'], foveaCenter: { x: 0.5, y: 0.5 } });
  assert.equal(fovea.targets[0].signals[0], 'fovea-prior');
  assert.equal(planActiveRoi({ width: 800, height: 600, candidateLabels: 'bad' }), null);
  assert.equal(planActiveRoi({ width: 800, height: 600, elements: {} }), null);
});

test('dist active ROI coverage: grounding spine shares one crop and composes nested offsets', async () => {
  const image = await png();
  const alpha = local('Alpha', box(100, 100, 140, 140));
  const beta = local('Beta', box(180, 110, 220, 150));
  const replies: Array<{ ok: boolean; value?: unknown; error?: string }> = [
    { ok: true, value: { elements: [] } },
    { ok: true, value: { elements: [] } },
  ];
  const fake = scriptedClient(replies);
  const crops: any[] = [];
  const shared = await runGroundingSpine({
    image, width: 800, height: 600, client: fake.client, verifyGate: false,
    candidateLabels: ['Alpha', 'Beta'], localElements: [alpha, beta],
    activePerception: true, activeRoiPlanner: true, maxPasses: 2,
    crop: async (_image: Buffer, roi: any) => {
      crops.push(roi);
      replies[1]!.value = { elements: [
        grounded('Alpha', box(alpha.bbox.x0 - roi.x0, alpha.bbox.y0 - roi.y0, alpha.bbox.x1 - roi.x0, alpha.bbox.y1 - roi.y0)),
        grounded('Beta', box(beta.bbox.x0 - roi.x0, beta.bbox.y0 - roi.y0, beta.bbox.x1 - roi.x0, beta.bbox.y1 - roi.y0)),
      ] };
      return image;
    },
  });
  assert.equal(crops.length, 1);
  assert.equal(shared.passes[1].reason, 'shared-multi-target');
  assert.equal(shared.passes[1].plan.targets.length, 2);
  assert.deepEqual(shared.elements.map((item: any) => item.label).sort(), ['Alpha', 'Beta']);
  assert.ok(shared.notes.includes('grounding-active-roi-planner:1'));
  assert.ok(shared.notes.includes('grounding-active-roi-shared:1'));

  const targetBox = box(300, 150, 380, 200);
  const target = local('Target', targetBox);
  const nestedReplies: Array<{ ok: boolean; value?: unknown; error?: string }> = [
    { ok: true, value: { elements: [] } },
    { ok: true, value: { elements: [] } },
    { ok: true, value: { elements: [] } },
  ];
  const nestedFake = scriptedClient(nestedReplies);
  const nestedCrops: any[] = [];
  const nested = await runGroundingSpine({
    image, width: 800, height: 600, client: nestedFake.client, verifyGate: false,
    candidateLabels: ['Target'], localElements: [target],
    activePerception: true, activeRoiPlanner: true, maxPasses: 3,
    crop: async (_image: Buffer, roi: any) => {
      nestedCrops.push(roi);
      if (nestedCrops.length === 2) {
        const ox = nestedCrops[0].x0 + nestedCrops[1].x0;
        const oy = nestedCrops[0].y0 + nestedCrops[1].y0;
        nestedReplies[2]!.value = { elements: [grounded('Target', box(targetBox.x0 - ox, targetBox.y0 - oy, targetBox.x1 - ox, targetBox.y1 - oy))] };
      }
      return image;
    },
  });
  assert.equal(nestedCrops.length, 2);
  assert.deepEqual(nested.passes[2].roi, {
    x0: nestedCrops[0].x0 + nestedCrops[1].x0,
    y0: nestedCrops[0].y0 + nestedCrops[1].y0,
    x1: nestedCrops[0].x0 + nestedCrops[1].x1,
    y1: nestedCrops[0].y0 + nestedCrops[1].y1,
  });
  assert.deepEqual(nested.rawElements[0].bbox, targetBox);
});

test('dist active ROI coverage: candidate scope is opt-in, count-only and preserves raw evidence', async () => {
  const image = await png();
  const targetBox = box(300, 150, 380, 200);
  const reply = { elements: [
    grounded('TARGET', box(305, 155, 375, 195)),
    grounded('Q4 REPORT', box(10, 10, 90, 50)),
  ] };
  const localElements = [local('Target', targetBox)];
  const unfilteredFake = scriptedClient([{ ok: true, value: reply }]);
  const unfiltered = await runGroundingSpine({
    image, width: 800, height: 600, client: unfilteredFake.client, verifyGate: false,
    candidateLabels: [' Target '], localElements,
  });
  assert.deepEqual(unfiltered.rawElements.map((item: any) => item.label).sort(), ['Q4 REPORT', 'TARGET']);
  assert.equal(unfiltered.candidateElements, undefined);
  assert.equal(unfiltered.candidateFilter, undefined);

  const scopedFake = scriptedClient([{ ok: true, value: reply }]);
  const scoped = await runGroundingSpine({
    image, width: 800, height: 600, client: scopedFake.client, verifyGate: false,
    candidateLabels: [' Target '], localElements, candidateScoped: true,
  });
  assert.deepEqual(scoped.rawElements.map((item: any) => item.label).sort(), ['Q4 REPORT', 'TARGET']);
  assert.deepEqual(scoped.candidateElements.map((item: any) => item.label), ['TARGET']);
  assert.deepEqual(scoped.candidateFilter, { candidateLabelCount: 1, inputCount: 2, outputCount: 1, removedCount: 1 });
  assert.deepEqual(scoped.elements.map((item: any) => item.label), ['TARGET']);
  assert.deepEqual(scoped.elements[0].bbox, targetBox);
  assert.ok(scoped.notes.includes('grounding-candidate-scope:1'));
  assert.ok(scoped.notes.includes('grounding-candidate-scope-removed:1'));
  assert.doesNotMatch(JSON.stringify(scoped.candidateFilter), /TARGET|Q4 REPORT/);

  const noLabelsFake = scriptedClient([{ ok: true, value: reply }]);
  const noLabels = await runGroundingSpine({
    image, width: 800, height: 600, client: noLabelsFake.client, verifyGate: false,
    candidateLabels: ['', '   '], candidateScoped: true,
  });
  assert.equal(noLabels.candidateElements, undefined);
  assert.equal(noLabels.candidateFilter, undefined);
  assert.ok(!noLabels.notes.some((note: string) => note.includes('candidate-scope')));
});

test('dist active ROI coverage: local refinement sufficiency skips redundant ROI passes with count-only audit', async () => {
  const image = await png();
  const targetBox = box(300, 150, 380, 200);
  const reply = { elements: [
    grounded('TARGET', box(10, 10, 90, 50)),
    grounded('Q4 REPORT', box(120, 10, 200, 50)),
  ] };
  const fake = scriptedClient([{ ok: true, value: reply }]);
  let crops = 0;
  const result = await runGroundingSpine({
    image, width: 800, height: 600, client: fake.client, verifyGate: false,
    candidateLabels: ['Target'], localElements: [local('Target', targetBox)],
    activePerception: true, maxPasses: 2, candidateScoped: true, localRefinementSufficiency: true,
    crop: async () => { crops++; return image; },
  });
  assert.equal(fake.requests.length, 1);
  assert.equal(crops, 0);
  assert.deepEqual(result.rawElements.map((item: any) => item.label).sort(), ['Q4 REPORT', 'TARGET']);
  assert.deepEqual(result.candidateElements.map((item: any) => item.label), ['TARGET']);
  assert.deepEqual(result.elements.map((item: any) => item.label), ['TARGET']);
  assert.deepEqual(result.elements[0].bbox, targetBox);
  assert.deepEqual(result.localSufficiency, {
    candidateLabelCount: 1, uniqueVlmLabelCount: 1, uniqueLocalLabelCount: 1, sufficient: true, skippedPasses: 1,
  });
  assert.ok(result.notes.includes('grounding-local-sufficiency:1'));
  assert.ok(result.notes.includes('grounding-local-sufficiency-skip:1'));
  assert.doesNotMatch(JSON.stringify(result.localSufficiency), /TARGET|Q4 REPORT/);
});

test('dist active ROI coverage: predictive residual targets add one bounded pass and stay observation-only', async () => {
  const image = await png();
  const residualBox = box(500, 300, 540, 340);
  const replies: Array<{ ok: boolean; value?: unknown; error?: string }> = [
    { ok: true, value: { elements: [{
      id: 'current', label: 'RESIDUAL', role: 'button', bbox: [500, 300, 540, 340], confidence: 0.7,
    }] } },
    { ok: true, value: { elements: [] } },
  ];
  const fake = scriptedClient(replies);
  const crops: any[] = [];
  const result = await runGroundingSpine({
    image, width: 800, height: 600, client: fake.client, verifyGate: false,
    activePerception: true, activeRoiPlanner: true, maxPasses: 2,
    activeRoiResidualTargets: [{ label: 'predictive-residual', bbox: residualBox, weight: 0.99 }],
    crop: async (_image: Buffer, roi: any) => {
      crops.push(roi);
      replies[1]!.value = { elements: [grounded('RESIDUAL', box(
        residualBox.x0 - roi.x0, residualBox.y0 - roi.y0, residualBox.x1 - roi.x0, residualBox.y1 - roi.y0,
      ))] };
      return image;
    },
  });
  assert.equal(crops.length, 1);
  assert.equal(result.passes[1].reason, 'predictive-residual');
  assert.ok(result.passes[1].plan.targets[0].signals.includes('predictive-residual'));
  assert.ok(result.notes.includes('grounding-active-roi-predictive-residual:1'));
  assert.deepEqual(result.rawElements[0].bbox, residualBox);
  assert.equal(result.elements[0].label, 'RESIDUAL');

  const inactiveReplies = scriptedClient([{ ok: true, value: { elements: [] } }]);
  let inactiveCrops = 0;
  const inactive = await runGroundingSpine({
    image, width: 800, height: 600, client: inactiveReplies.client, verifyGate: false,
    maxPasses: 1,
    activeRoiResidualTargets: [{ label: 'predictive-residual', bbox: residualBox, weight: 0.99 }],
    crop: async () => { inactiveCrops++; return image; },
  });
  assert.equal(inactiveCrops, 0);
  assert.equal(inactive.passes.length, 1);
  assert.ok(!inactive.notes.some((note: string) => note.includes('predictive-residual')));

  const localBox = box(100, 100, 140, 140);
  const suppressedReplies = scriptedClient([
    { ok: true, value: { elements: [] } },
    { ok: true, value: { elements: [] } },
  ]);
  let suppressedCrops = 0;
  const suppressed = await runGroundingSpine({
    image, width: 800, height: 600, client: suppressedReplies.client, verifyGate: false,
    candidateLabels: ['Alpha'], localElements: [local('Alpha', localBox)],
    activePerception: true, activeRoiPlanner: true, maxPasses: 2,
    activeRoiResidualTargets: [{ label: 'predictive-residual', bbox: residualBox, weight: 0.99 }],
    crop: async () => { suppressedCrops++; return image; },
  });
  assert.equal(suppressedCrops, 1);
  assert.equal(suppressed.passes[1].reason, 'missing-label');
  assert.ok(suppressed.passes[1].plan.notes.includes('predictive-residual-suppressed-by-local'));
  assert.ok(!suppressed.passes[1].plan.targets.some((target: any) => target.signals.includes('predictive-residual')));
  assert.ok(!suppressed.notes.some((note: string) => note.includes('grounding-active-roi-predictive-residual')));
});

test('dist active ROI coverage: conservative merge retains primary without material improvement', async () => {
  const image = await png();
  const primaryBox = box(300, 150, 380, 200);
  const fake = scriptedClient([
    { ok: true, value: { elements: [grounded('Target', primaryBox, 0.4)] } },
    { ok: true, value: { elements: [grounded('Target', box(5, 5, 25, 25), 0.5)] } },
  ]);
  const result = await runGroundingSpine({
    image, width: 800, height: 600, client: fake.client, verifyGate: false,
    candidateLabels: ['Target'], activePerception: true, conservativeActiveMerge: true, maxPasses: 2,
    crop: async () => image,
  });
  assert.deepEqual(result.rawElements[0].bbox, primaryBox);
  assert.deepEqual(result.activeMerge, {
    comparisons: 1, primaryRetained: 1, secondaryAdopted: 0, secondaryAdded: 0,
    confidenceImproved: 0, locallyVerified: 0,
  });
  assert.ok(result.notes.includes('grounding-conservative-active-merge-counts:1/1/0/0/0/0'));
});
