// test/perceiveParallel.bench.ts —— 感知关键路径升级守卫（createPerceive 独立传感器并行化）。
//
// 升级（runtime.perceive.ts createPerceive）：imageSize / dhashOf / readWords 三
//   独立传感器（皆只依赖 capture 出的 buf）由顺序 await 改 Promise.all 并行 ——
//   把 dhash 的 I/O 时延从 OCR 之前的关键路径上移除。各自降级 catch 保留
//   （dhashOf→null / readWords→[]），capture 失败仍上抛、imageSize 失败仍上抛。
//
// 测速取证（perceive_probe，真 dhash + 真离线 tesseract，1920×1080 真文字帧，
//   三轮）：dhash ~33ms / OCR ~920ms / 顺序 ~950ms / 并行 ~922ms ⇒ 省 ~24-30ms
//   （≈ dhash 时延），speedup 1.026 / 1.032 / 1.033 —— **单调稳健**（恒 ≤ 顺序，
//   无 raw 中转开销；与已回退的解码共享 0.90× 有时更慢本质不同）。离线 OCR 主导
//   故相对 ~3%；生产快 OCR（D-5 服务端 L2）域 dhash 占比更高 ⇒ 相对收益更大。
//   绝对节省 = 每帧 dhash 时延（1080p ~33ms），跨任务累积。
//
// 本基准职责：守卫并行化的**零行为回归契约**（假件确定性，升级前后俱绿）——
//   ① 快照正确 + 三传感器各调一次；② 降级隔离（一传感器失败不拖垮另一）；
//   ③ ΝΩ-14 变化门控保持（屏未变 ⇒ groundVlm 复用零拨、OCR 照跑）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { createPerceive } from '../src/autonomy/runtime.perceive.ts';
import { GlmClient, resetGlmClient } from '../src/vlm/glmClient.ts';

const ge = (id: string, label: string, box: [number, number, number, number], confidence: number) => ({
  id, label, role: 'button',
  bbox: { x0: box[0], y0: box[1], x1: box[2], y1: box[3] },
  center: { x: (box[0] + box[2]) / 2, y: (box[1] + box[3]) / 2 },
  confidence, source: 'vlm' as const,
});
const le = (label: string, box: [number, number, number, number], confidence: number) => ({
  label, bbox: { x0: box[0], y0: box[1], x1: box[2], y1: box[3] }, confidence,
});

async function offline<T>(fn: () => Promise<T>): Promise<T> {
  const keys = ['GLM_API_KEY', 'ZHIPUAI_API_KEY', 'ZAI_API_KEY'] as const;
  const saved = keys.map(k => [k, process.env[k]] as const);
  try {
    for (const k of keys) delete process.env[k];
    resetGlmClient();
    return await fn();
  } finally {
    for (const [k, v] of saved) { if (v !== undefined) process.env[k] = v; }
    resetGlmClient();
  }
}

// ═══ ① 快照正确 + 三传感器各调一次（并行不丢调用、不改产物） ═══
test('perceiveParallel①: 快照正确 + imageSize/dhashOf/readWords 各调一次', async () => {
  await offline(async () => {
    let nSize = 0, nHash = 0, nOcr = 0;
    const perceive = createPerceive({
      capture: async () => Buffer.from('frame'),
      imageSize: async () => { nSize++; return { width: 800, height: 600 }; },
      dhashOf: async () => { nHash++; return 'ab'.repeat(16); },
      readWords: async () => { nOcr++; return [le('登录', [0, 0, 100, 40], 0.8)]; },
      groundVlm: async () => [],
      now: () => 1000,
    });
    const snap = await perceive();
    assert.equal(nSize, 1, 'imageSize 恰调一次');
    assert.equal(nHash, 1, 'dhashOf 恰调一次');
    assert.equal(nOcr, 1, 'readWords 恰调一次');
    assert.equal(snap.width, 800);
    assert.equal(snap.height, 600);
    assert.equal(snap.dhash, 'ab'.repeat(16));
    assert.equal(snap.textDigest, '登录');
    assert.equal(snap.elements.length, 1);
    assert.equal(snap.elements[0].label, '登录');
  });
});

// ═══ ② 降级隔离：一传感器失败不拖垮另一（并行 catch 保留独立降级） ═══
test('perceiveParallel②: dhash 失败⇒null 但 OCR 照跑；OCR 失败⇒[] 但 dhash 在场', async () => {
  await offline(async () => {
    // dhashOf 抛 ⇒ fingerprint null（degraded 记 dhash），OCR 产物仍在
    let ocrRan = 0;
    const p1 = createPerceive({
      capture: async () => Buffer.from('f'),
      imageSize: async () => ({ width: 800, height: 600 }),
      dhashOf: async () => { throw new Error('hash boom'); },
      readWords: async () => { ocrRan++; return [le('设置', [0, 0, 80, 30], 0.9)]; },
      groundVlm: async () => [],
      now: () => 1000,
    });
    const s1 = await p1();
    assert.equal(ocrRan, 1, 'dhash 失败不拖垮 OCR（并行各自降级）');
    assert.equal(s1.dhash, null);
    assert.ok(s1.degraded.includes('dhash'), '降级清单诚实记 dhash');
    assert.equal(s1.textDigest, '设置', 'OCR 产物照常入快照');

    // readWords 抛 ⇒ words []，dhash 产物仍在
    let hashRan = 0;
    const p2 = createPerceive({
      capture: async () => Buffer.from('f'),
      imageSize: async () => ({ width: 800, height: 600 }),
      dhashOf: async () => { hashRan++; return 'cd'.repeat(16); },
      readWords: async () => { throw new Error('ocr boom'); },
      groundVlm: async () => [],
      now: () => 1000,
    });
    const s2 = await p2();
    assert.equal(hashRan, 1, 'OCR 失败不拖垮 dhash');
    assert.equal(s2.dhash, 'cd'.repeat(16));
    assert.deepEqual(s2.elements, [], 'OCR 失败 ⇒ 词表空（诚实降级）');
  });
});

// ═══ ③ ΝΩ-14 变化门控保持：屏未变 ⇒ groundVlm 复用零拨、OCR 每帧照跑 ═══
test('perceiveParallel③: 静屏两帧 groundVlm 仅一拨 + OCR 两跑（门控不因并行破坏）', async () => {
  await offline(async () => {
    let groundCalls = 0, ocrCalls = 0, t = 1000;
    const perceive = createPerceive({
      capture: async () => Buffer.from('static'),
      imageSize: async () => ({ width: 800, height: 600 }),
      dhashOf: async () => 'ab'.repeat(16),
      readWords: async () => { ocrCalls++; return [le('登录', [0, 0, 100, 40], 0.8)]; },
      groundVlm: async () => { groundCalls++; return [ge('g1', '登录', [0, 0, 100, 40], 0.9)]; },
      now: () => t,
    });
    const s1 = await perceive();
    assert.equal(groundCalls, 1, '首轮全价接地');
    t = 2500;
    const s2 = await perceive();
    assert.equal(groundCalls, 1, '屏未变 ⇒ 复用上帧 vlm，零拨');
    assert.equal(ocrCalls, 2, 'OCR 每帧照跑');
    assert.deepEqual(s2.notes, ['vlm-reused-unchanged'], '门控诚实申报');
    assert.deepEqual(s2.elements, s1.elements, '复用帧元素账一致');
  });
});

function signal() {
  let fire!: () => void;
  const ready = new Promise<void>(resolve => { fire = resolve; });
  return { ready, fire };
}

// ═══ ④ 次级慢传感器并行：popup detector 与 scene semantics 同帧启动 ═══
test('perceiveParallel④: 慢 popup 与场景语义并行启动，结果仍在同一快照合并', async () => {
  await offline(async () => {
    const image = await sharp({
      create: { width: 24, height: 16, channels: 3, background: '#203040' },
    }).png().toBuffer();
    const popupStarted = signal();
    const sceneStarted = signal();
    const release = signal();
    let groundingCalls = 0;
    const client = new GlmClient({ apiKey: '' });
    client.chat = async () => {
      sceneStarted.fire();
      await release.ready;
      return {
        ok: true, model: 'offline', latencyMs: 0,
        text: JSON.stringify({
          sceneLabel: '慢场景', appGuess: '测试应用', pageState: 'ready',
          affordances: [], confidence: 0.9,
        }),
      };
    };
    const perceive = createPerceive({
      capture: async () => image,
      imageSize: async () => ({ width: 24, height: 16 }),
      dhashOf: async () => 'ab'.repeat(16),
      readWords: async () => [],
      groundVlm: async () => { groundingCalls++; return []; },
      popupNotes: async () => {
        popupStarted.fire();
        await release.ready;
        return ['慢弹窗'];
      },
      client,
      now: () => 1000,
    });
    const pending = perceive();
    // Only the two start signals open the gate. A serialized implementation
    // deadlocks here, so bound the test and release both branches on failure.
    let timer: NodeJS.Timeout | undefined;
    try {
      const result = await Promise.race([
        Promise.all([popupStarted.ready, sceneStarted.ready]).then(() => 'both-started'),
        pending.then(() => 'finished'),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('弹窗与语义传感器未能并发启动')), 5000);
        }),
      ]);
      assert.equal(result, 'both-started', '感知在取得弹窗与语义证据之前结束');
      assert.equal(groundingCalls, 0);
    } finally {
      clearTimeout(timer);
      release.fire();
    }
    const snap = await pending;
    assert.equal(groundingCalls, 1);
    assert.deepEqual(snap.popups, ['慢弹窗']);
    assert.equal(snap.sceneLabel, '慢场景');
  });
});
