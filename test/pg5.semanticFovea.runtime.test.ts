// test/pg5.semanticFovea.runtime.test.ts
// PG-5 运行时可接线执法：ask_vlm 在 intent + UI 记忆 + 世界模型包络闭合时
// 把语义注视心直送编码；无 intent 时不读旁路、逐字节保持旧 Γ2 路径。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getSharp, type SharpLike } from '../src/_legacyDeps.ts';
import { createExecute, type RuntimeDeps } from '../src/autonomy/runtime.ts';
import { contextManager } from '../src/contextManager.ts';
import { kernelRegistry } from '../src/kernel/registry.ts';
import type { GlmClient } from '../src/vlm/glmClient.ts';

const { encodeForVlmMeta } = await import('../src/vlm/codec.ts');

let sharpCache: SharpLike | null = null;
async function requireSharp(): Promise<SharpLike> {
  if (!sharpCache) sharpCache = await getSharp();
  return sharpCache;
}

async function noisePng(): Promise<Buffer> {
  const s = await requireSharp();
  const width = 512, height = 384;
  const raw = Buffer.alloc(width * height * 3);
  let seed = 0x51f15e;
  for (let i = 0; i < raw.length; i += 3) {
    seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
    raw[i] = seed & 0xff; raw[i + 1] = (seed >>> 8) & 0xff; raw[i + 2] = (seed >>> 16) & 0xff;
  }
  return s(raw, { raw: { width, height, channels: 3 } }).png().toBuffer();
}

function fakeClient(): { client: GlmClient; calls: Array<{ images?: Array<{ base64?: string }> }> } {
  const calls: Array<{ images?: Array<{ base64?: string }> }> = [];
  const client = {
    configured: true,
    chat: async (req: { images?: Array<{ base64?: string }> }) => {
      calls.push(req);
      return { ok: true, text: 'ok' };
    },
  } as unknown as GlmClient;
  return { client, calls };
}

function snapshot(dhash = 'a'.repeat(64)) {
  return {
    takenAt: 1, width: 512, height: 384, dhash, elements: [], textDigest: '', popups: [],
    focusedRegion: null, sceneLabel: '', degraded: [],
  };
}

function registerFoveated(): void {
  kernelRegistry.register({ key: 'codec.foveated', organ: 'perception', defaultValue: 1, min: 0, max: 1, note: 'PG-5 runtime test' });
  kernelRegistry.set('codec.foveated', 1);
}

test('PG-5-runtime-a: ask_vlm 消费语义注视心（UI 记忆 + 世界模型包络）', async () => {
  const png = await noisePng();
  registerFoveated();
  contextManager.clearTaskAnchor();
  try {
    const fake = fakeClient();
    const deps: RuntimeDeps = {
      capture: async () => png,
      readWords: async () => [],
      client: fake.client,
      now: () => 1_000,
      sleep: async () => {},
      lastSnapshotRef: { current: snapshot() },
      uiMemory: {
        recall: () => [{ description: 'Save document', normalized: { x: 0.85, y: 0.15 }, score: 0.9 }],
      },
      worldModel: {
        predict: (_fromType, actionKey) => actionKey === 'click@30'
          ? { top: { typeId: 'saved', prob: 1 } }
          : { top: null },
      },
    };
    const execute = createExecute({ ...deps, spec: { goal: 'save document', successCriteria: [] } });
    const out = await execute({
      kind: 'ask_vlm', rationale: 'r', expectedEffect: '', utility: 0.5, riskTier: 'benign',
      payload: { question: 'Where should I click to save the document?' },
    });
    assert.ok(out.note?.includes('云脑答'));
    assert.equal(fake.calls.length, 1);
    const actual = fake.calls[0]?.images?.[0]?.base64 ?? '';
    const expected = await encodeForVlmMeta(png, { foveated: true, foveaCenter: { x: 0.85, y: 0.15 } });
    const base = await encodeForVlmMeta(png, { foveated: true, foveaCenter: { x: 0.5, y: 0.5 } });
    assert.equal(expected.ok && base.ok, true);
    assert.equal(actual, expected.value!.base64, '生产 ask_vlm 下发字节 = 语义注视参考路径');
    assert.notEqual(actual, base.value!.base64, '语义注视确实改变出图，而非静默忽略');
  } finally {
    kernelRegistry.set('codec.foveated', 0);
    contextManager.clearTaskAnchor();
  }
});

test('PG-5-runtime-b: 无 intent 不读 UI 记忆/世界模型，逐字节保持旧 Γ2 路径', async () => {
  const png = await noisePng();
  registerFoveated();
  contextManager.clearTaskAnchor();
  assert.ok(contextManager.recordTaskAnchor({
    bbox: { x0: 50, y0: 40, x1: 110, y1: 100 },
    viewport: { width: 512, height: 384 },
  }));
  try {
    const fake = fakeClient();
    let memoryReads = 0, modelReads = 0;
    const deps: RuntimeDeps = {
      capture: async () => png,
      readWords: async () => [],
      client: fake.client,
      now: () => 1_000,
      sleep: async () => {},
      lastSnapshotRef: { current: snapshot() },
      uiMemory: { recall: () => { memoryReads++; return []; } },
      worldModel: { predict: () => { modelReads++; return { top: null }; } },
    };
    const execute = createExecute({ ...deps, spec: { goal: '', successCriteria: [] } });
    await execute({
      kind: 'ask_vlm', rationale: 'r', expectedEffect: '', utility: 0.5, riskTier: 'benign', payload: {},
    });
    assert.equal(memoryReads, 0);
    assert.equal(modelReads, 0);
    const actual = fake.calls[0]?.images?.[0]?.base64 ?? '';
    const expected = await encodeForVlmMeta(png, { foveated: true, foveaCenter: contextManager.suggestFoveaCenter().center });
    assert.equal(expected.ok, true);
    assert.equal(actual, expected.value!.base64, '无 intent ⇒ 旧锚点/Γ2 编码逐字节不变');
  } finally {
    kernelRegistry.set('codec.foveated', 0);
    contextManager.clearTaskAnchor();
  }
});
