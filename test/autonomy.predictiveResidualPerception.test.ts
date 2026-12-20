import { test } from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import type { GlmClient, GlmVisionRequest } from '../src/vlm/glmClient.ts';
import { kernelRegistry } from '../src/kernel/registry.ts';
import { createPerceive } from '../src/autonomy/runtime.perceive.ts';
import type { PredictiveResidualState } from '../src/autonomy/predictiveResidual.ts';

async function frame(): Promise<Buffer> {
  return sharp({ create: { width: 400, height: 240, channels: 3, background: '#203040' } }).png().toBuffer();
}

function fakeClient(): {
  client: GlmClient;
  jsonCalls: Array<{ width: number; height: number }>;
} {
  const jsonCalls: Array<{ width: number; height: number }> = [];
  let index = 0;
  const client = {
    configured: true,
    chat: async () => ({
      ok: true,
      text: JSON.stringify({ sceneLabel: 'native form', appGuess: 'desktop app', pageState: 'ready', affordances: [], confidence: 0.9 }),
    }),
    chatJson: async (req: GlmVisionRequest) => {
      const bytes = Buffer.from(req.images[0]?.base64 ?? '', 'base64');
      const meta = await sharp(bytes).metadata();
      jsonCalls.push({ width: meta.width ?? 0, height: meta.height ?? 0 });
      index++;
      return index === 1
        ? { ok: true, value: { elements: [{ id: 'r0', label: 'RESIDUAL', role: 'button', bbox: [60, 40, 120, 80], confidence: 0.7 }] }, raw: '{"elements":[]}' }
        : { ok: true, value: { elements: [{ id: 'r', label: 'RESIDUAL', role: 'button', bbox: [5, 5, 45, 35], confidence: 0.9 }] }, raw: '{"elements":[]}' };
    },
  } as unknown as GlmClient;
  return { client, jsonCalls };
}

test('runtime perception consumes a predictive residual once and crops the window-local ROI', async () => {
  kernelRegistry.register({ key: 'grounding.activePerception', organ: 'perception', defaultValue: 1, min: 0, max: 1, note: 'test' });
  kernelRegistry.register({ key: 'grounding.activeMaxPasses', organ: 'perception', defaultValue: 2, min: 1, max: 3, note: 'test' });
  kernelRegistry.register({ key: 'grounding.activeRoiPlanner', organ: 'perception', defaultValue: 1, min: 0, max: 1, note: 'test' });
  kernelRegistry.register({ key: 'grounding.verifyZoom', organ: 'perception', defaultValue: 0, min: 0, max: 1, note: 'test' });
  kernelRegistry.set('grounding.activePerception', 1);
  kernelRegistry.set('grounding.activeMaxPasses', 2);
  kernelRegistry.set('grounding.activeRoiPlanner', 1);
  kernelRegistry.set('grounding.verifyZoom', 0);
  try {
    const { client, jsonCalls } = fakeClient();
    const state: PredictiveResidualState = {
      current: {
        sourceType: 'a'.repeat(16),
        expectedType: 'b'.repeat(16),
        probability: 0.4,
        modelEvidence: 4,
        conflicts: 0,
        bbox: { x0: 100, y0: 60, x1: 160, y1: 100 },
        step: 1,
      },
    };
    const perceive = createPerceive({
      capture: async () => frame(),
      imageSize: async () => ({ width: 400, height: 240 }),
      dhashOf: async () => 'c'.repeat(16),
      readWords: async () => [],
      client,
      uiaElements: async () => ({
        elements: [],
        windowRect: { x0: 40, y0: 20, x1: 300, y1: 180 },
      }),
      predictiveResidualState: state,
      now: () => 1_234,
    });
    const snap = await perceive();
    assert.equal(state.current, null);
    assert.deepEqual(jsonCalls, [{ width: 260, height: 160 }, { width: 90, height: 60 }]);
    assert.ok(snap.notes?.includes('grounding-active-roi-predictive-residual:1'));
    assert.equal(snap.elements[0]?.label, 'RESIDUAL');
  } finally {
    kernelRegistry.set('grounding.activePerception', 0);
    kernelRegistry.set('grounding.activeMaxPasses', 2);
    kernelRegistry.set('grounding.activeRoiPlanner', 0);
    kernelRegistry.set('grounding.verifyZoom', 1);
  }
});

test('runtime perception clears a stale residual without adding a pass when active ROI is off', async () => {
  kernelRegistry.register({ key: 'grounding.activePerception', organ: 'perception', defaultValue: 0, min: 0, max: 1, note: 'test' });
  kernelRegistry.register({ key: 'grounding.activeMaxPasses', organ: 'perception', defaultValue: 2, min: 1, max: 3, note: 'test' });
  kernelRegistry.register({ key: 'grounding.activeRoiPlanner', organ: 'perception', defaultValue: 0, min: 0, max: 1, note: 'test' });
  kernelRegistry.register({ key: 'grounding.verifyZoom', organ: 'perception', defaultValue: 0, min: 0, max: 1, note: 'test' });
  kernelRegistry.set('grounding.activePerception', 0);
  kernelRegistry.set('grounding.activeMaxPasses', 2);
  kernelRegistry.set('grounding.activeRoiPlanner', 0);
  kernelRegistry.set('grounding.verifyZoom', 0);
  try {
    const { client, jsonCalls } = fakeClient();
    const state: PredictiveResidualState = {
      current: {
        sourceType: 'a'.repeat(16), expectedType: 'b'.repeat(16), probability: 0.4,
        modelEvidence: 4, conflicts: 0, bbox: { x0: 100, y0: 60, x1: 160, y1: 100 }, step: 1,
      },
    };
    const perceive = createPerceive({
      capture: async () => frame(),
      imageSize: async () => ({ width: 400, height: 240 }),
      dhashOf: async () => 'c'.repeat(16),
      readWords: async () => [],
      client,
      uiaElements: async () => ({ elements: [], windowRect: null }),
      predictiveResidualState: state,
      now: () => 1_234,
    });
    const snap = await perceive();
    assert.equal(state.current, null);
    assert.equal(jsonCalls.length, 1);
    assert.ok(!snap.notes?.includes('grounding-active-roi-predictive-residual:1'));
  } finally {
    kernelRegistry.set('grounding.activePerception', 0);
    kernelRegistry.set('grounding.activeMaxPasses', 2);
    kernelRegistry.set('grounding.activeRoiPlanner', 0);
    kernelRegistry.set('grounding.verifyZoom', 1);
  }
});
