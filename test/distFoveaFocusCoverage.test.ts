import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import sharp from 'sharp';

const require = createRequire(import.meta.url);
const { planFoveaFocus } = require('../dist/vlm/foveaFocus.js');
const { runGroundingSpine } = require('../dist/vlm/groundingSpine.js');

function box(x0: number, y0: number, x1: number, y1: number) {
  return { x0, y0, x1, y1 };
}

function element(label: string, bbox: ReturnType<typeof box>, confidence = 0.9) {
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

test('dist FoveaFocus coverage: published planner is deterministic and secret-safe', () => {
  const input = {
    width: 800,
    height: 600,
    candidateLabels: ['Target'],
    elements: [element('Target', box(390, 290, 410, 310), 0.4)],
  };
  const selected = planFoveaFocus(input);
  assert.ok(selected);
  assert.equal(selected.plan.reason, 'fovea-width');
  assert.equal(selected.report.sampleCount, 1);
  assert.deepEqual(planFoveaFocus(input), selected);
  assert.doesNotMatch(JSON.stringify(selected.report), /Target/);
});

test('dist FoveaFocus coverage: published grounding spine consumes the opt-in planner', async () => {
  const image = await sharp({ create: { width: 800, height: 600, channels: 3, background: '#303040' } }).png().toBuffer();
  const replies = [
    { elements: [element('Target', box(390, 290, 410, 310), 0.4)] },
    { elements: [element('Target', box(5, 5, 25, 25), 0.95)] },
  ];
  let index = 0;
  const client = {
    configured: true,
    chatJson: async () => {
      const value = replies[Math.min(index++, replies.length - 1)];
      return { ok: true, value, raw: JSON.stringify(value) };
    },
  };
  const result = await runGroundingSpine({
    image,
    width: 800,
    height: 600,
    client,
    verifyGate: false,
    candidateLabels: ['Target'],
    activePerception: true,
    foveaFocus: true,
    maxPasses: 2,
    crop: async () => image,
  });
  assert.equal(result.ok, true);
  assert.equal(result.passes.length, 2);
  assert.equal(result.passes[1].reason, 'fovea-width');
  assert.equal(result.foveaFocus.passCount, 1);
  assert.ok(result.notes.includes('grounding-fovea-focus:1'));
});

test('dist FoveaFocus coverage: published spine accepts prior-frame state for depth refinement', async () => {
  const image = await sharp({ create: { width: 800, height: 600, channels: 3, background: '#303040' } }).png().toBuffer();
  const prior = planFoveaFocus({
    width: 800,
    height: 600,
    candidateLabels: ['Target'],
    elements: [element('Target', box(390, 290, 410, 310), 0.95)],
  });
  assert.ok(prior);
  const replies = [
    { elements: [element('Target', box(390, 320, 410, 340), 0.95)] },
    { elements: [element('Target', box(395, 325, 405, 335), 0.99)] },
  ];
  let index = 0;
  const client = {
    configured: true,
    chatJson: async () => {
      const value = replies[Math.min(index++, replies.length - 1)];
      return { ok: true, value, raw: JSON.stringify(value) };
    },
  };
  const result = await runGroundingSpine({
    image,
    width: 800,
    height: 600,
    client,
    verifyGate: false,
    candidateLabels: ['Target', 'Occluded'],
    foveaCenter: { x: 0.5, y: 0.5 },
    foveaState: prior,
    activePerception: true,
    foveaFocus: true,
    maxPasses: 3,
    crop: async () => image,
  });
  assert.equal(result.ok, true);
  assert.equal(result.passes[1].reason, 'fovea-consistency');
  assert.equal(result.passes[1].fovea.depth, 2);
  assert.equal(result.foveaFocus.refinements, 1);
});

test('dist FoveaFocus coverage: published spine applies opt-in OCR exact-label anchors', async () => {
  const image = await sharp({ create: { width: 400, height: 400, channels: 3, background: '#303040' } }).png().toBuffer();
  const client = {
    configured: true,
    chatJson: async () => {
      const value = { elements: [element('TARGET', box(285, 215, 335, 255))] };
      return { ok: true, value, raw: JSON.stringify(value) };
    },
  };
  const result = await runGroundingSpine({
    image,
    width: 400,
    height: 400,
    client,
    verifyGate: false,
    candidateLabels: ['TARGET'],
    localElements: [{ label: 'TARGET', bbox: box(301, 254, 365, 267), confidence: 0.96, source: 'ocr' }],
    ocrAnchorRefinement: true,
  });
  assert.equal(result.ok, true);
  assert.deepEqual(result.elements[0].bbox, box(301, 254, 365, 267));
  assert.ok(result.notes.includes('grounding-ocr-anchor-refinement:1'));
});

test('dist FoveaFocus coverage: published spine emits and consumes cross-frame state', async () => {
  const image = await sharp({ create: { width: 800, height: 600, channels: 3, background: '#303040' } }).png().toBuffer();
  const firstClient = {
    configured: true,
    chatJson: async () => {
      const value = { elements: [element('Target', box(390, 290, 410, 310), 0.95)] };
      return { ok: true, value, raw: JSON.stringify(value) };
    },
  };
  const first = await runGroundingSpine({
    image,
    width: 800,
    height: 600,
    client: firstClient,
    verifyGate: false,
    candidateLabels: ['Target'],
    activePerception: true,
    foveaFocus: true,
    foveaCrossFrame: true,
    maxPasses: 3,
    crop: async () => image,
  });
  assert.equal(first.ok, true);
  assert.ok(first.foveaState);
  assert.equal(first.foveaState.plan.depth, 1);
  assert.ok(first.notes.includes('grounding-fovea-cross-frame:1'));
  assert.doesNotMatch(JSON.stringify(first.foveaState), /Target/);

  const replies = [
    { elements: [element('Target', box(390, 320, 410, 340), 0.95)] },
    { elements: [element('Target', box(395, 325, 405, 335), 0.99)] },
  ];
  let index = 0;
  const secondClient = {
    configured: true,
    chatJson: async () => {
      const value = replies[Math.min(index++, replies.length - 1)];
      return { ok: true, value, raw: JSON.stringify(value) };
    },
  };
  const second = await runGroundingSpine({
    image,
    width: 800,
    height: 600,
    client: secondClient,
    verifyGate: false,
    candidateLabels: ['Target', 'Occluded'],
    foveaCenter: { x: first.foveaState.plan.center.x / 800, y: first.foveaState.plan.center.y / 600 },
    foveaState: first.foveaState,
    activePerception: true,
    foveaFocus: true,
    foveaCrossFrame: true,
    maxPasses: 3,
    crop: async () => image,
  });
  assert.equal(second.ok, true);
  assert.equal(second.passes[1].reason, 'fovea-consistency');
  assert.equal(second.passes[1].fovea.depth, 2);
  assert.ok(second.notes.includes('grounding-fovea-prior:1'));
  assert.ok(second.notes.includes('grounding-fovea-state-depth:2'));
});
