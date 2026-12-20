import { test } from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { kernelRegistry } from '../src/kernel/registry.ts';
import type { StructuredVisionPort, VisionChatRequest } from '../src/vlm/providers/types.ts';

const { groundElements, _resetGroundingCache_forTest } = await import('../src/vlm/grounding.ts');
const { buildGroundingSystemPrompt, buildGroundingUserPrompt } = await import('../src/vlm/som.ts');

function registerKernels(): void {
  const entries = [
    ['grounding.semanticCache', 0, 0, 1],
    ['codec.foveaMode', 1, 0, 1],
    ['codec.foveaSize', 0.5, 0.01, 1],
    ['codec.foveaPeripheryScale', 2, 1.01, 8],
  ] as const;
  for (const [key, defaultValue, min, max] of entries) {
    kernelRegistry.register({ key, organ: 'perception', defaultValue, min, max, note: 'coordinate-space test kernel' });
  }
}
registerKernels();

function fakeClient(reply: unknown, requests: Array<{ prompt: string; system: string }>): StructuredVisionPort {
  return {
    configured: true,
    chatJson: async <T>(req: VisionChatRequest) => {
      requests.push({ prompt: req.prompt, system: req.system ?? '' });
      return { ok: true, value: reply as T, raw: JSON.stringify(reply) };
    },
  };
}

async function solidPng(width: number, height: number): Promise<Buffer> {
  return sharp({ create: { width, height, channels: 3, background: '#303030' } }).png().toBuffer();
}

test('grounding coordinate space: default prompts remain byte-identical', () => {
  assert.equal(buildGroundingSystemPrompt(), buildGroundingSystemPrompt('original'));
  assert.equal(
    buildGroundingUserPrompt({ width: 1920, height: 1080, question: '找到保存按钮' }),
    buildGroundingUserPrompt({ width: 1920, height: 1080, question: '找到保存按钮', coordinateSpace: 'original' }),
  );
  assert.ok(buildGroundingSystemPrompt('normalized').includes('归一化坐标'));
  assert.ok(buildGroundingSystemPrompt('normalized').includes('不要输出像素坐标'));
  assert.ok(buildGroundingUserPrompt({ width: 376, height: 251, coordinateSpace: 'encoded' }).includes('输入图像实际像素尺寸：376×251'));
  assert.ok(buildGroundingUserPrompt({ width: 376, height: 251, coordinateSpace: 'normalized' }).includes('0 到 1 的归一化坐标'));
});

test('grounding coordinate space: encoded mode prompts actual image pixels and backmaps to source', async () => {
  const png = await solidPng(3200, 1600);
  const requests: Array<{ prompt: string; system: string }> = [];
  const client = fakeClient({
    elements: [{ id: 1, label: 'Save', role: 'button', bbox: [744, 362, 824, 422], confidence: 0.9 }],
  }, requests);
  const result = await groundElements(png, {
    client,
    width: 100,
    height: 100,
    coordinateSpace: 'encoded',
    verifyGate: false,
  });
  assert.equal(result.ok, true);
  assert.equal(requests.length, 1);
  assert.ok(requests[0]!.prompt.includes('1568×784'), requests[0]!.prompt);
  assert.ok(requests[0]!.prompt.includes('输入图像实际像素尺寸'));
  assert.equal(result.coordinateSpace, 'original');
  assert.equal(result.promptCoordinateSpace, 'encoded');
  assert.ok(result.strategy.includes('+encoded-coords'));
  assert.deepEqual(result.elements[0]!.bbox, { x0: 1518, y0: 739, x1: 1682, y1: 861 });
});

test('grounding coordinate space: normalized inset boxes use the same piecewise backmap', async () => {
  const png = await solidPng(1600, 800);
  const requests: Array<{ prompt: string; system: string }> = [];
  const client = fakeClient({
    elements: [{ id: 1, label: 'Target', role: 'button', bbox: [0.375, 0.25, 0.45, 0.4], confidence: 0.9 }],
  }, requests);
  const result = await groundElements(png, {
    client,
    coordinateSpace: 'normalized',
    foveaCenter: { x: 0.5, y: 0.5 },
    verifyGate: false,
  });
  assert.equal(result.ok, true);
  assert.equal(requests.length, 1);
  assert.ok(requests[0]!.system.includes('归一化坐标'));
  assert.ok(requests[0]!.prompt.includes('不要输出像素坐标'));
  assert.equal(result.coordinateSpace, 'original');
  assert.equal(result.promptCoordinateSpace, 'normalized');
  assert.ok(result.strategy.includes('+normalized-coords'));
  assert.deepEqual(result.elements[0]!.bbox, { x0: 700, y0: 300, x1: 760, y1: 360 });
});

test('grounding coordinate space: cache keys separate dialects and default result shape is unchanged', async () => {
  kernelRegistry.set('grounding.semanticCache', 1);
  _resetGroundingCache_forTest();
  try {
    const png = await solidPng(64, 48);
    const requests: Array<{ prompt: string; system: string }> = [];
    const client = fakeClient({ elements: [{ label: 'X', role: 'button', bbox: [8, 10, 40, 30], confidence: 0.8 }] }, requests);
    const original = await groundElements(png, { client, width: 64, height: 48, verifyGate: false });
    assert.equal(original.ok, true);
    assert.equal('promptCoordinateSpace' in original, false);
    const encoded = await groundElements(png, { client, width: 64, height: 48, coordinateSpace: 'encoded', verifyGate: false });
    assert.equal(encoded.ok, true);
    assert.equal(encoded.promptCoordinateSpace, 'encoded');
    assert.equal(requests.length, 2, 'different coordinate dialects must not share a cached reply');
    const sameDhash = await sharp({ create: { width: 64, height: 48, channels: 3, background: '#cccccc' } }).png().toBuffer();
    const opts = { client, width: 64, height: 48, verifyGate: false };
    await groundElements(sameDhash, opts);
    assert.equal(requests.length, 3, 'two solid colours have the same dHash, but different pixels');
    await groundElements(sameDhash, opts);
    assert.equal(requests.length, 3);
    await groundElements(sameDhash, { ...opts, bypassModelCache: true });
    assert.equal(requests.length, 4);
  } finally {
    kernelRegistry.set('grounding.semanticCache', 0);
    _resetGroundingCache_forTest();
  }
});

test('grounding coordinate space: invalid dialect fails closed before any VLM request', async () => {
  const requests: Array<{ prompt: string; system: string }> = [];
  const client = fakeClient({ elements: [] }, requests);
  const result = await groundElements(await solidPng(64, 48), {
    client,
    coordinateSpace: 'invalid' as never,
    verifyGate: false,
  });
  assert.equal(result.ok, false);
  assert.deepEqual(result.elements, []);
  assert.equal(requests.length, 0);
  assert.match(result.error ?? '', /unsupported grounding coordinate space/);
});
