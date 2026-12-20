import { test } from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import type { Bbox } from '../src/vlm/codec.ts';
import type { GroundedElement } from '../src/vlm/grounding.ts';
import type { LocalElement } from '../src/vlm/arbitration.ts';
import type { StructuredVisionPort, VisionChatRequest } from '../src/vlm/providers/types.ts';
import { runGroundingSpine } from '../src/vlm/groundingSpine.ts';
import { planFoveaFocus } from '../src/vlm/foveaFocus.ts';

async function solidPng(width = 800, height = 600): Promise<Buffer> {
  return sharp({ create: { width, height, channels: 3, background: '#303030' } }).png().toBuffer();
}

function element(label: string, bbox: Bbox, confidence = 0.9): GroundedElement {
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

function scriptedClient(replies: Array<{ ok: boolean; value?: unknown; error?: string }>): {
  client: StructuredVisionPort;
  requests: VisionChatRequest[];
} {
  const requests: VisionChatRequest[] = [];
  let index = 0;
  return {
    requests,
    client: {
      configured: true,
      chatJson: async <T>(req: VisionChatRequest) => {
        requests.push(req);
        const reply = replies[Math.min(index++, replies.length - 1)]!;
        return { ok: reply.ok, value: reply.value as T, error: reply.error, raw: JSON.stringify(reply.value ?? {}) };
      },
    },
  };
}

const targetBox: Bbox = { x0: 390, y0: 290, x1: 410, y1: 310 };
const localTarget: LocalElement = { label: 'Target', bbox: targetBox, confidence: 0.98, role: 'button', source: 'uia' };

test('grounding spine: FoveaFocus is opt-in and leaves the legacy active path unchanged when off', async () => {
  const image = await solidPng();
  const fake = scriptedClient([
    { ok: true, value: { elements: [element('Target', targetBox, 0.4)] } },
    { ok: true, value: { elements: [element('Target', targetBox, 0.95)] } },
  ]);
  const result = await runGroundingSpine({
    image, width: 800, height: 600, client: fake.client, verifyGate: false,
    candidateLabels: ['Target'], activePerception: true, maxPasses: 2,
    crop: async () => image,
  });
  assert.equal(result.ok, true);
  assert.equal(result.passes.length, 2);
  assert.equal(result.passes[1]!.reason, 'low-confidence');
  assert.equal(result.passes[1]!.fovea, undefined);
  assert.equal(result.foveaFocus, undefined);
  assert.ok(!result.notes.includes('grounding-fovea-focus:1'));
});

test('grounding spine: FoveaFocus selects a coordinate-cluster crop and exposes a secret-safe report', async () => {
  const image = await solidPng();
  const fake = scriptedClient([
    { ok: true, value: { elements: [element('Target', targetBox, 0.4)] } },
    { ok: true, value: { elements: [element('Target', { x0: 5, y0: 5, x1: 25, y1: 25 }, 0.95)] } },
  ]);
  const crops: Bbox[] = [];
  const result = await runGroundingSpine({
    image, width: 800, height: 600, client: fake.client, verifyGate: false,
    candidateLabels: ['Target'], activePerception: true, foveaFocus: true, maxPasses: 2,
    crop: async (_image, roi) => { crops.push(roi); return image; },
  });
  assert.equal(result.ok, true);
  assert.equal(crops.length, 1);
  assert.equal(result.passes[1]!.reason, 'fovea-width');
  assert.ok(result.passes[1]!.fovea);
  assert.equal(result.passes[1]!.fovea!.depth, 1);
  assert.ok(result.foveaFocus);
  assert.equal(result.foveaFocus!.passCount, 1);
  assert.equal(result.foveaFocus!.widthCandidates, 1);
  assert.ok(result.notes.includes('grounding-fovea-focus:1'));
  assert.ok(result.notes.includes('grounding-fovea-width:1'));
  assert.doesNotMatch(JSON.stringify(result.foveaFocus), /Target/);
  assert.deepEqual(result.elements[0]!.bbox, { x0: crops[0]!.x0 + 5, y0: crops[0]!.y0 + 5, x1: crops[0]!.x0 + 25, y1: crops[0]!.y0 + 25 });
});

test('grounding spine: FoveaFocus executes a real depth-refinement pass with bounded coordinate reinjection', async () => {
  const image = await solidPng();
  const cluster = (cx: number, cy: number, confidence: number): GroundedElement[] =>
    Array.from({ length: 40 }, (_, index) => element(
      'Target',
      { x0: cx - 5 + (index % 10), y0: cy - 5 + Math.floor(index / 10), x1: cx - 1 + (index % 10), y1: cy + 1 + Math.floor(index / 10) },
      confidence,
    ));
  const fake = scriptedClient([
    { ok: true, value: { elements: cluster(400, 300, 0.4) } },
    { ok: true, value: { elements: cluster(67.97, 60, 0.5) } },
    { ok: true, value: { elements: [element('Target', { x0: 38, y0: 50, x1: 58, y1: 70 }, 0.97)] } },
  ]);
  const crops: Bbox[] = [];
  const result = await runGroundingSpine({
    image, width: 800, height: 600, client: fake.client, verifyGate: false,
    candidateLabels: ['Target'], activePerception: true, foveaFocus: true, maxPasses: 3,
    crop: async (_image, roi) => { crops.push(roi); return image; },
  });
  assert.equal(result.ok, true);
  assert.equal(fake.requests.length, 3);
  assert.equal(crops.length, 2);
  assert.deepEqual(crops[0], { x0: 342, y0: 240, x1: 461, y1: 359 });
  assert.equal(result.passes[1]!.reason, 'fovea-width');
  assert.equal(result.passes[1]!.fovea!.depth, 1);
  assert.equal(result.passes[2]!.reason, 'fovea-consistency');
  assert.equal(result.passes[2]!.fovea!.depth, 2);
  assert.ok(result.passes[2]!.fovea!.consistency > 0.65 && result.passes[2]!.fovea!.consistency < 0.92);
  assert.equal(result.foveaFocus!.maxDepth, 2);
  assert.equal(result.foveaFocus!.refinements, 1);
  assert.deepEqual(crops[1], { x0: 45, y0: 36, x1: 93, y1: 83 });
  const pass3Roi = result.passes[2]!.roi!;
  assert.deepEqual(result.elements[0]!.bbox, {
    x0: pass3Roi.x0 + 38,
    y0: pass3Roi.y0 + 46,
    x1: pass3Roi.x0 + 48,
    y1: pass3Roi.y0 + 47,
  });
  assert.doesNotMatch(JSON.stringify(result.foveaFocus), /Target/);
});

test('grounding spine: FoveaFocus falls back to local-evidence active planning when no coordinates exist', async () => {
  const image = await solidPng();
  const fake = scriptedClient([
    { ok: true, value: { elements: [] } },
    { ok: true, value: { elements: [element('Target', { x0: 5, y0: 5, x1: 25, y1: 25 })] } },
  ]);
  const result = await runGroundingSpine({
    image, width: 800, height: 600, client: fake.client, verifyGate: false,
    candidateLabels: ['Target'], localElements: [localTarget],
    activePerception: true, foveaFocus: true, maxPasses: 2,
    crop: async () => image,
  });
  assert.equal(result.ok, true);
  assert.equal(result.passes[1]!.reason, 'missing-label');
  assert.equal(result.passes[1]!.fovea, undefined);
  assert.equal(result.foveaFocus!.passCount, 0);
  assert.ok(result.notes.includes('grounding-fovea-focus-idle:1'));
});

test('grounding spine: FoveaFocus does not add a pass when the active signal is already resolved', async () => {
  const image = await solidPng();
  const fake = scriptedClient([
    { ok: true, value: { elements: [element('Target', targetBox, 0.95)] } },
  ]);
  const result = await runGroundingSpine({
    image, width: 800, height: 600, client: fake.client, verifyGate: false,
    candidateLabels: ['Target'], activePerception: true, foveaFocus: true, maxPasses: 3,
  });
  assert.equal(result.ok, true);
  assert.equal(fake.requests.length, 1);
  assert.equal(result.passes.length, 1);
  assert.equal(result.foveaFocus!.passCount, 0);
  assert.ok(result.notes.includes('grounding-fovea-focus-idle:1'));
});

test('grounding spine: cross-frame FoveaFocus state is opt-in and derived without an active pass', async () => {
  const image = await solidPng();
  const fake = scriptedClient([
    { ok: true, value: { elements: [element('Target', targetBox, 0.95)] } },
  ]);
  const disabled = await runGroundingSpine({
    image, width: 800, height: 600, client: fake.client, verifyGate: false,
    candidateLabels: ['Target'], activePerception: true, foveaFocus: true, maxPasses: 3,
  });
  assert.equal(disabled.ok, true);
  assert.equal(disabled.foveaState, undefined);
  assert.ok(!disabled.notes.includes('grounding-fovea-cross-frame:1'));

  const enabled = await runGroundingSpine({
    image, width: 800, height: 600, client: fake.client, verifyGate: false,
    candidateLabels: ['Target'], activePerception: true, foveaFocus: true, foveaCrossFrame: true, maxPasses: 3,
  });
  assert.equal(enabled.ok, true);
  assert.equal(fake.requests.length, 2);
  assert.ok(enabled.foveaState);
  assert.equal(enabled.foveaState!.plan.depth, 1);
  assert.equal(enabled.foveaState!.plan.reason, 'fovea-width');
  assert.ok(enabled.notes.includes('grounding-fovea-cross-frame:1'));
  assert.ok(enabled.notes.includes('grounding-fovea-state-depth:1'));
  assert.doesNotMatch(JSON.stringify(enabled.foveaState), /Target/);
});

test('grounding spine: prior-frame FoveaFocus state seeds real depth refinement without local evidence', async () => {
  const image = await solidPng();
  const priorSelection = planFoveaFocus({
    width: 800,
    height: 600,
    candidateLabels: ['Target'],
    elements: [element('Target', targetBox, 0.95)],
  });
  assert.ok(priorSelection);
  const fake = scriptedClient([
    { ok: true, value: { elements: [element('Target', { x0: 390, y0: 320, x1: 410, y1: 340 }, 0.95)] } },
    { ok: true, value: { elements: [element('Target', { x0: 395, y0: 325, x1: 405, y1: 335 }, 0.99)] } },
  ]);
  const result = await runGroundingSpine({
    image, width: 800, height: 600, client: fake.client, verifyGate: false,
    candidateLabels: ['Target', 'Occluded'], foveaCenter: { x: 0.5, y: 0.5 },
    foveaState: priorSelection, activePerception: true, foveaFocus: true, maxPasses: 3,
    crop: async () => image,
  });
  assert.equal(result.ok, true);
  assert.equal(fake.requests.length, 2);
  assert.equal(result.passes[1]!.reason, 'fovea-consistency');
  assert.equal(result.passes[1]!.fovea!.depth, 2);
  assert.ok(result.passes[1]!.fovea!.consistency > 0.65 && result.passes[1]!.fovea!.consistency < 0.92);
  assert.equal(result.foveaFocus!.maxDepth, 2);
  assert.equal(result.foveaFocus!.refinements, 1);
  assert.deepEqual(result.unresolvedLabels, ['Occluded']);
});

test('grounding spine: malformed prior-frame FoveaFocus state fails soft to width search', async () => {
  const image = await solidPng();
  const fake = scriptedClient([
    { ok: true, value: { elements: [element('Target', targetBox, 0.4)] } },
    { ok: true, value: { elements: [element('Target', { x0: 5, y0: 5, x1: 25, y1: 25 }, 0.95)] } },
  ]);
  const result = await runGroundingSpine({
    image, width: 800, height: 600, client: fake.client, verifyGate: false,
    candidateLabels: ['Target'], foveaState: { plan: { ...priorSelectionPlan(), depth: 0 } } as never,
    activePerception: true, foveaFocus: true, maxPasses: 2,
    crop: async () => image,
  });
  assert.equal(result.ok, true);
  assert.equal(result.passes[1]!.reason, 'fovea-width');
  assert.equal(result.passes[1]!.fovea!.depth, 1);
});

function priorSelectionPlan() {
  return {
    reason: 'fovea-width' as const,
    roi: targetBox,
    clusterId: 'c1',
    center: { x: 400, y: 300 },
    densityWarp: 1.18,
    depth: 1,
    consistency: 0,
    score: 1,
    notes: ['coordinate-clusters'],
  };
}
