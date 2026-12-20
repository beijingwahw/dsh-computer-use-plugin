import { test } from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import type { GlmClient, GlmVisionRequest } from '../src/vlm/glmClient.ts';
import { kernelRegistry } from '../src/kernel/registry.ts';
import { createPerceive } from '../src/autonomy/runtime.perceive.ts';

async function frame(): Promise<Buffer> {
  return sharp({ create: { width: 400, height: 240, channels: 3, background: '#203040' } }).png().toBuffer();
}

function fakeClient(secondaryConfidence = 0.95): { client: GlmClient; jsonCalls: Array<{ width: number; height: number }> } {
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
        ? { ok: true, value: { elements: [{ id: 't0', label: 'TARGET', role: 'button', bbox: [60, 40, 120, 80], confidence: 0.4 }] }, raw: '{"elements":[]}' }
        : { ok: true, value: { elements: [{ id: 't1', label: 'TARGET', role: 'button', bbox: [5, 5, 45, 35], confidence: secondaryConfidence }] }, raw: '{"elements":[]}' };
    },
  } as unknown as GlmClient;
  return { client, jsonCalls };
}

test('runtime perception wires opt-in FoveaFocus into the default grounding spine', async () => {
  kernelRegistry.register({ key: 'grounding.activePerception', organ: 'perception', defaultValue: 1, min: 0, max: 1, note: 'test' });
  kernelRegistry.register({ key: 'grounding.activeMaxPasses', organ: 'perception', defaultValue: 2, min: 1, max: 3, note: 'test' });
  kernelRegistry.register({ key: 'grounding.foveaFocus', organ: 'perception', defaultValue: 1, min: 0, max: 1, note: 'test' });
  kernelRegistry.register({ key: 'grounding.verifyZoom', organ: 'perception', defaultValue: 0, min: 0, max: 1, note: 'test' });
  kernelRegistry.set('grounding.activePerception', 1);
  kernelRegistry.set('grounding.activeMaxPasses', 2);
  kernelRegistry.set('grounding.foveaFocus', 1);
  kernelRegistry.set('grounding.verifyZoom', 0);
  try {
    const { client, jsonCalls } = fakeClient();
    const perceive = createPerceive({
      capture: async () => frame(),
      imageSize: async () => ({ width: 400, height: 240 }),
      dhashOf: async () => 'd'.repeat(16),
      readWords: async () => [],
      client,
      uiaElements: async () => ({ elements: [], windowRect: null }),
      now: () => 1_234,
    });
    const snap = await perceive();
    assert.equal(jsonCalls.length, 2);
    assert.ok(jsonCalls[1]!.width < 400 && jsonCalls[1]!.height < 240);
    assert.ok(snap.notes?.includes('grounding-fovea-focus:1'));
    assert.ok(snap.notes?.includes('grounding-fovea-width:1'));
    assert.equal(snap.elements[0]?.label, 'TARGET');
  } finally {
    kernelRegistry.set('grounding.activePerception', 0);
    kernelRegistry.set('grounding.activeMaxPasses', 2);
    kernelRegistry.set('grounding.foveaFocus', 0);
    kernelRegistry.set('grounding.verifyZoom', 1);
  }
});

test('runtime perception wires opt-in conservative active merge into the default grounding spine', async () => {
  kernelRegistry.register({ key: 'grounding.activePerception', organ: 'perception', defaultValue: 1, min: 0, max: 1, note: 'test' });
  kernelRegistry.register({ key: 'grounding.activeMaxPasses', organ: 'perception', defaultValue: 2, min: 1, max: 3, note: 'test' });
  kernelRegistry.register({ key: 'grounding.foveaFocus', organ: 'perception', defaultValue: 0, min: 0, max: 1, note: 'test' });
  kernelRegistry.register({ key: 'grounding.conservativeActiveMerge', organ: 'perception', defaultValue: 1, min: 0, max: 1, note: 'test' });
  kernelRegistry.register({ key: 'grounding.verifyZoom', organ: 'perception', defaultValue: 0, min: 0, max: 1, note: 'test' });
  kernelRegistry.set('grounding.activePerception', 1);
  kernelRegistry.set('grounding.activeMaxPasses', 2);
  kernelRegistry.set('grounding.foveaFocus', 0);
  kernelRegistry.set('grounding.conservativeActiveMerge', 1);
  kernelRegistry.set('grounding.verifyZoom', 0);
  try {
    const { client, jsonCalls } = fakeClient(0.5);
    const perceive = createPerceive({
      capture: async () => frame(),
      imageSize: async () => ({ width: 400, height: 240 }),
      dhashOf: async () => 'f'.repeat(16),
      readWords: async () => [],
      client,
      uiaElements: async () => ({ elements: [], windowRect: null }),
      now: () => 1_234,
    });
    const snap = await perceive();
    assert.equal(jsonCalls.length, 2);
    assert.ok(snap.notes?.includes('grounding-conservative-active-merge:1'));
    assert.ok(snap.notes?.includes('grounding-conservative-active-merge-counts:1/1/0/0/0/0'));
    assert.deepEqual(snap.elements[0]?.bbox, { x0: 60, y0: 40, x1: 120, y1: 80 });
  } finally {
    kernelRegistry.set('grounding.activePerception', 0);
    kernelRegistry.set('grounding.activeMaxPasses', 2);
    kernelRegistry.set('grounding.foveaFocus', 0);
    kernelRegistry.set('grounding.conservativeActiveMerge', 0);
    kernelRegistry.set('grounding.verifyZoom', 1);
  }
});

test('runtime perception carries opt-in FoveaFocus state across changed frames for depth refinement', async () => {
  kernelRegistry.register({ key: 'grounding.activePerception', organ: 'perception', defaultValue: 1, min: 0, max: 1, note: 'test' });
  kernelRegistry.register({ key: 'grounding.activeMaxPasses', organ: 'perception', defaultValue: 3, min: 1, max: 3, note: 'test' });
  kernelRegistry.register({ key: 'grounding.foveaFocus', organ: 'perception', defaultValue: 1, min: 0, max: 1, note: 'test' });
  kernelRegistry.register({ key: 'grounding.foveaFocusCrossFrame', organ: 'perception', defaultValue: 1, min: 0, max: 1, note: 'test' });
  kernelRegistry.register({ key: 'grounding.conservativeActiveMerge', organ: 'perception', defaultValue: 1, min: 0, max: 1, note: 'test' });
  kernelRegistry.register({ key: 'grounding.verifyZoom', organ: 'perception', defaultValue: 0, min: 0, max: 1, note: 'test' });
  kernelRegistry.set('grounding.activePerception', 1);
  kernelRegistry.set('grounding.activeMaxPasses', 3);
  kernelRegistry.set('grounding.foveaFocus', 1);
  kernelRegistry.set('grounding.foveaFocusCrossFrame', 1);
  kernelRegistry.set('grounding.conservativeActiveMerge', 1);
  kernelRegistry.set('grounding.verifyZoom', 0);
  try {
    const replies = [
      { elements: [
        { id: 't0', label: 'TARGET', role: 'button', bbox: [60, 40, 120, 80], confidence: 0.95 },
        { id: 'o0', label: 'OCCLUDED', role: 'button', bbox: [260, 40, 320, 80], confidence: 0.95 },
      ] },
      { elements: [{ id: 't1', label: 'TARGET', role: 'button', bbox: [70, 50, 130, 90], confidence: 0.95 }] },
      { elements: [{ id: 't2', label: 'TARGET', role: 'button', bbox: [5, 5, 45, 35], confidence: 0.95 }] },
    ];
    let index = 0;
    const jsonCalls: Array<{ width: number; height: number }> = [];
    const client = {
      configured: true,
      chat: async () => ({ ok: true, text: JSON.stringify({ sceneLabel: 'native form', appGuess: 'desktop app', pageState: 'ready', affordances: [], confidence: 0.9 }) }),
      chatJson: async (req: GlmVisionRequest) => {
        const bytes = Buffer.from(req.images[0]?.base64 ?? '', 'base64');
        const meta = await sharp(bytes).metadata();
        jsonCalls.push({ width: meta.width ?? 0, height: meta.height ?? 0 });
        const value = replies[Math.min(index++, replies.length - 1)]!;
        return { ok: true, value, raw: JSON.stringify(value) };
      },
    } as unknown as GlmClient;
    const frames = [
      await sharp({ create: { width: 400, height: 240, channels: 3, background: '#203040' } }).png().toBuffer(),
      await sharp({ create: { width: 400, height: 240, channels: 3, background: '#405060' } }).png().toBuffer(),
    ];
    let frameIndex = 0;
    let now = 1_000;
    const perceive = createPerceive({
      capture: async () => frames[Math.min(frameIndex++, frames.length - 1)]!,
      imageSize: async () => ({ width: 400, height: 240 }),
      dhashOf: async () => frameIndex === 1 ? 'a'.repeat(16) : 'b'.repeat(16),
      readWords: async () => [],
      client,
      uiaElements: async () => [
        { label: 'TARGET', bbox: { x0: 60, y0: 40, x1: 120, y1: 80 }, confidence: 0.98, role: '', source: 'uia' },
        { label: 'OCCLUDED', bbox: { x0: 260, y0: 40, x1: 320, y1: 80 }, confidence: 0.98, role: '', source: 'uia' },
      ],
      now: () => now++,
    });
    const first = await perceive();
    assert.equal(jsonCalls.length, 1);
    assert.ok(first.notes?.includes('grounding-fovea-cross-frame:1'));
    assert.ok(first.notes?.includes('grounding-fovea-state-depth:1'));
    assert.ok(!first.notes?.includes('grounding-fovea-prior:1'));

    const second = await perceive();
    assert.equal(jsonCalls.length, 3, JSON.stringify(second.notes));
    assert.ok(jsonCalls[2]!.width < 400 && jsonCalls[2]!.height < 240);
    assert.ok(second.notes?.includes('grounding-fovea-prior:1'));
    assert.ok(second.notes?.includes('grounding-fovea-depth:1'));
    assert.ok(second.notes?.includes('grounding-fovea-state-depth:2'));
    assert.deepEqual(second.elements[0]?.bbox, { x0: 70, y0: 50, x1: 130, y1: 90 });
  } finally {
    kernelRegistry.set('grounding.activePerception', 0);
    kernelRegistry.set('grounding.activeMaxPasses', 2);
    kernelRegistry.set('grounding.foveaFocus', 0);
    kernelRegistry.set('grounding.foveaFocusCrossFrame', 0);
    kernelRegistry.set('grounding.conservativeActiveMerge', 0);
    kernelRegistry.set('grounding.verifyZoom', 1);
  }
});

test('runtime perception invalidates FoveaFocus prior when candidate labels change', async () => {
  kernelRegistry.register({ key: 'grounding.activePerception', organ: 'perception', defaultValue: 1, min: 0, max: 1, note: 'test' });
  kernelRegistry.register({ key: 'grounding.activeMaxPasses', organ: 'perception', defaultValue: 3, min: 1, max: 3, note: 'test' });
  kernelRegistry.register({ key: 'grounding.foveaFocus', organ: 'perception', defaultValue: 1, min: 0, max: 1, note: 'test' });
  kernelRegistry.register({ key: 'grounding.foveaFocusCrossFrame', organ: 'perception', defaultValue: 1, min: 0, max: 1, note: 'test' });
  kernelRegistry.register({ key: 'grounding.conservativeActiveMerge', organ: 'perception', defaultValue: 1, min: 0, max: 1, note: 'test' });
  kernelRegistry.register({ key: 'grounding.verifyZoom', organ: 'perception', defaultValue: 0, min: 0, max: 1, note: 'test' });
  kernelRegistry.set('grounding.activePerception', 1);
  kernelRegistry.set('grounding.activeMaxPasses', 3);
  kernelRegistry.set('grounding.foveaFocus', 1);
  kernelRegistry.set('grounding.foveaFocusCrossFrame', 1);
  kernelRegistry.set('grounding.conservativeActiveMerge', 1);
  kernelRegistry.set('grounding.verifyZoom', 0);
  try {
    const replies = [
      { elements: [
        { id: 't0', label: 'TARGET', role: 'button', bbox: [60, 40, 120, 80], confidence: 0.95 },
        { id: 'o0', label: 'OCCLUDED', role: 'button', bbox: [260, 40, 320, 80], confidence: 0.95 },
      ] },
      { elements: [
        { id: 't1', label: 'TARGET', role: 'button', bbox: [70, 50, 130, 90], confidence: 0.4 },
        { id: 'x1', label: 'OTHER', role: 'button', bbox: [260, 40, 320, 80], confidence: 0.95 },
      ] },
      { elements: [{ id: 't2', label: 'TARGET', role: 'button', bbox: [5, 5, 45, 35], confidence: 0.95 }] },
    ];
    let index = 0;
    let labels = ['TARGET', 'OCCLUDED'];
    const client = {
      configured: true,
      chat: async () => ({ ok: true, text: JSON.stringify({ sceneLabel: 'native form', appGuess: 'desktop app', pageState: 'ready', affordances: [], confidence: 0.9 }) }),
      chatJson: async () => {
        const value = replies[Math.min(index++, replies.length - 1)]!;
        return { ok: true, value, raw: JSON.stringify(value) };
      },
    } as unknown as GlmClient;
    const frames = [
      await sharp({ create: { width: 400, height: 240, channels: 3, background: '#203040' } }).png().toBuffer(),
      await sharp({ create: { width: 400, height: 240, channels: 3, background: '#405060' } }).png().toBuffer(),
    ];
    let frameIndex = 0;
    const perceive = createPerceive({
      capture: async () => frames[Math.min(frameIndex++, frames.length - 1)]!,
      imageSize: async () => ({ width: 400, height: 240 }),
      dhashOf: async () => frameIndex === 1 ? 'a'.repeat(16) : 'b'.repeat(16),
      readWords: async () => [],
      client,
      uiaElements: async () => labels.map((label, i) => ({
        label,
        bbox: { x0: 60 + i * 200, y0: 40, x1: 120 + i * 200, y1: 80 },
        confidence: 0.98,
        role: '',
        source: 'uia' as const,
      })),
      now: () => 1_000 + frameIndex,
    });
    await perceive();
    labels = ['TARGET', 'OTHER'];
    const second = await perceive();
    assert.equal(index, 3);
    assert.ok(!second.notes?.includes('grounding-fovea-prior:1'));
    assert.match(second.notes?.join('\n') ?? '', /grounding-fovea-width:[1-9]/);
    assert.ok(second.notes?.includes('grounding-fovea-depth:0'));
    assert.ok(second.notes?.includes('grounding-fovea-state-depth:1'));
  } finally {
    kernelRegistry.set('grounding.activePerception', 0);
    kernelRegistry.set('grounding.activeMaxPasses', 2);
    kernelRegistry.set('grounding.foveaFocus', 0);
    kernelRegistry.set('grounding.foveaFocusCrossFrame', 0);
    kernelRegistry.set('grounding.conservativeActiveMerge', 0);
    kernelRegistry.set('grounding.verifyZoom', 1);
  }
});

test('runtime perception binds FoveaFocus prior to window-crop coordinates and invalidates moved crops', async () => {
  kernelRegistry.register({ key: 'grounding.activePerception', organ: 'perception', defaultValue: 1, min: 0, max: 1, note: 'test' });
  kernelRegistry.register({ key: 'grounding.activeMaxPasses', organ: 'perception', defaultValue: 3, min: 1, max: 3, note: 'test' });
  kernelRegistry.register({ key: 'grounding.foveaFocus', organ: 'perception', defaultValue: 1, min: 0, max: 1, note: 'test' });
  kernelRegistry.register({ key: 'grounding.foveaFocusCrossFrame', organ: 'perception', defaultValue: 1, min: 0, max: 1, note: 'test' });
  kernelRegistry.register({ key: 'grounding.conservativeActiveMerge', organ: 'perception', defaultValue: 1, min: 0, max: 1, note: 'test' });
  kernelRegistry.register({ key: 'grounding.verifyZoom', organ: 'perception', defaultValue: 0, min: 0, max: 1, note: 'test' });
  kernelRegistry.set('grounding.activePerception', 1);
  kernelRegistry.set('grounding.activeMaxPasses', 3);
  kernelRegistry.set('grounding.foveaFocus', 1);
  kernelRegistry.set('grounding.foveaFocusCrossFrame', 1);
  kernelRegistry.set('grounding.conservativeActiveMerge', 1);
  kernelRegistry.set('grounding.verifyZoom', 0);
  try {
    const replies = [
      { elements: [
        { id: 't0', label: 'TARGET', role: 'button', bbox: [40, 30, 100, 70], confidence: 0.95 },
        { id: 'o0', label: 'OCCLUDED', role: 'button', bbox: [240, 30, 300, 70], confidence: 0.95 },
      ] },
      { elements: [{ id: 't1', label: 'TARGET', role: 'button', bbox: [50, 40, 110, 80], confidence: 0.95 }] },
      { elements: [{ id: 't2', label: 'TARGET', role: 'button', bbox: [5, 5, 45, 35], confidence: 0.95 }] },
      { elements: [
        { id: 't3', label: 'TARGET', role: 'button', bbox: [50, 40, 110, 80], confidence: 0.4 },
        { id: 'o3', label: 'OCCLUDED', role: 'button', bbox: [240, 30, 300, 70], confidence: 0.95 },
      ] },
      { elements: [{ id: 't4', label: 'TARGET', role: 'button', bbox: [5, 5, 45, 35], confidence: 0.95 }] },
    ];
    let index = 0;
    const client = {
      configured: true,
      chat: async () => ({ ok: true, text: JSON.stringify({ sceneLabel: 'native form', appGuess: 'desktop app', pageState: 'ready', affordances: [], confidence: 0.9 }) }),
      chatJson: async () => {
        const value = replies[Math.min(index++, replies.length - 1)]!;
        return { ok: true, value, raw: JSON.stringify(value) };
      },
    } as unknown as GlmClient;
    const frames = [
      await sharp({ create: { width: 400, height: 240, channels: 3, background: '#203040' } }).png().toBuffer(),
      await sharp({ create: { width: 400, height: 240, channels: 3, background: '#405060' } }).png().toBuffer(),
      await sharp({ create: { width: 400, height: 240, channels: 3, background: '#607080' } }).png().toBuffer(),
    ];
    let frameIndex = 0;
    let windowRect = { x0: 20, y0: 10, x1: 380, y1: 230 };
    const perceive = createPerceive({
      capture: async () => frames[Math.min(frameIndex++, frames.length - 1)]!,
      imageSize: async () => ({ width: 400, height: 240 }),
      dhashOf: async () => ['a', 'b', 'c'][Math.min(frameIndex - 1, 2)]!.repeat(16),
      readWords: async () => [],
      client,
      uiaElements: async () => ({
        windowRect,
        elements: [
          { label: 'TARGET', bbox: { x0: 60, y0: 40, x1: 120, y1: 80 }, confidence: 0.98, role: '', source: 'uia' },
          { label: 'OCCLUDED', bbox: { x0: 260, y0: 40, x1: 320, y1: 80 }, confidence: 0.98, role: '', source: 'uia' },
        ],
      }),
      now: () => 1_000 + frameIndex,
    });
    await perceive();
    const second = await perceive();
    assert.equal(index, 3);
    assert.ok(second.notes?.includes('grounding-fovea-prior:1'));
    assert.ok(second.notes?.includes('grounding-fovea-depth:1'));

    windowRect = { x0: 30, y0: 10, x1: 390, y1: 230 };
    const third = await perceive();
    assert.equal(index, 5);
    assert.ok(!third.notes?.includes('grounding-fovea-prior:1'));
    assert.match(third.notes?.join('\n') ?? '', /grounding-fovea-width:[1-9]/);
    assert.ok(third.notes?.includes('grounding-fovea-depth:0'));
  } finally {
    kernelRegistry.set('grounding.activePerception', 0);
    kernelRegistry.set('grounding.activeMaxPasses', 2);
    kernelRegistry.set('grounding.foveaFocus', 0);
    kernelRegistry.set('grounding.foveaFocusCrossFrame', 0);
    kernelRegistry.set('grounding.conservativeActiveMerge', 0);
    kernelRegistry.set('grounding.verifyZoom', 1);
  }
});

test('runtime perception keeps FoveaFocus idle when active perception is disabled', async () => {
  kernelRegistry.register({ key: 'grounding.activePerception', organ: 'perception', defaultValue: 0, min: 0, max: 1, note: 'test' });
  kernelRegistry.register({ key: 'grounding.activeMaxPasses', organ: 'perception', defaultValue: 2, min: 1, max: 3, note: 'test' });
  kernelRegistry.register({ key: 'grounding.foveaFocus', organ: 'perception', defaultValue: 1, min: 0, max: 1, note: 'test' });
  kernelRegistry.register({ key: 'grounding.verifyZoom', organ: 'perception', defaultValue: 0, min: 0, max: 1, note: 'test' });
  kernelRegistry.set('grounding.activePerception', 0);
  kernelRegistry.set('grounding.activeMaxPasses', 2);
  kernelRegistry.set('grounding.foveaFocus', 1);
  kernelRegistry.set('grounding.verifyZoom', 0);
  try {
    const { client, jsonCalls } = fakeClient();
    const perceive = createPerceive({
      capture: async () => frame(),
      imageSize: async () => ({ width: 400, height: 240 }),
      dhashOf: async () => 'e'.repeat(16),
      readWords: async () => [],
      client,
      uiaElements: async () => ({ elements: [], windowRect: null }),
      now: () => 1_234,
    });
    const snap = await perceive();
    assert.equal(jsonCalls.length, 1);
    assert.ok(!snap.notes?.includes('grounding-fovea-focus:1'));
  } finally {
    kernelRegistry.set('grounding.activePerception', 0);
    kernelRegistry.set('grounding.activeMaxPasses', 2);
    kernelRegistry.set('grounding.foveaFocus', 0);
    kernelRegistry.set('grounding.verifyZoom', 1);
  }
});
