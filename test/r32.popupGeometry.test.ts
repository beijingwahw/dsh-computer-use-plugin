// test/r32.popupGeometry.test.ts
// ΤΕΛ-6（真机校准立法，2026-11-18 run smoke-k3-single seq32）：几何通道四边暗环
// 约束 + legacy sharp 两阶段修复的回归钉。真机证据：开始菜单搜索 flyout 的锚边
// 亮板被旧「中央亮匀」单判据命中（单帧 +4 nats 立即 ON，3 RPM 配额下白烧步数）。
// 模态 = 中央亮板 + 四周暗背景；锚边 OS 面锚侧环必亮 ⇒ 排除。真机帧 fixture 原样
// 入册（test/fixtures/popupStartMenuReal.png，744K，run 截图原帧）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { detectPopupHeuristic, detectPopup, resetPopupBelief } from '../src/popupDetector.ts';
import { getSharp } from '../src/_legacyDeps.ts';

const sharp = await getSharp();

/** 合成帧：fn(x,y)→灰度值，raw RGB 三通道 */
async function frame(w: number, h: number, fn: (x: number, y: number) => number): Promise<Buffer> {
  const raw = Buffer.alloc(w * h * 3);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const v = fn(x, y);
    const i = (y * w + x) * 3;
    raw[i] = v; raw[i + 1] = v; raw[i + 2] = v;
  }
  return sharp!(raw, { raw: { width: w, height: h, channels: 3 } }).png().toBuffer();
}

test('ΤΕΛ-6 a: 中央模态（亮匀中心 + 四周暗环）⇒ 几何命中（检测使命不回归）', async (t) => {
  if (!sharp) return t.skip('sharp absent');
  const buf = await frame(200, 200, (x, y) => (x >= 60 && x < 140 && y >= 60 && y < 140 ? 240 : 20));
  assert.equal(await detectPopupHeuristic(null, buf), true);
});

test('ΤΕΛ-6 b: 右锚亮板（开始菜单 flyout 形态，旧判据命中）⇒ 暗环约束排除', async (t) => {
  if (!sharp) return t.skip('sharp absent');
  // 右侧 70% 全高亮柱：中央 40% 裁剪全亮匀（旧判据 true），右环全亮 ⇒ 新判据 false
  const buf = await frame(200, 200, (x) => (x >= 60 ? 240 : 20));
  assert.equal(await detectPopupHeuristic(null, buf), false);
});

test('ΤΕΛ-6 c: 底锚亮板（任务栏 flyout 形态，旧判据命中）⇒ 暗环约束排除', async (t) => {
  if (!sharp) return t.skip('sharp absent');
  const buf = await frame(200, 200, (_x, y) => (y >= 60 ? 240 : 20));
  assert.equal(await detectPopupHeuristic(null, buf), false);
});

test('ΤΕΛ-6 d: 真机开始菜单帧（fixture 原帧）⇒ 几何不命中', async (t) => {
  if (!sharp) return t.skip('sharp absent');
  const buf = readFileSync(new URL('./fixtures/popupStartMenuReal.png', import.meta.url));
  assert.equal(await detectPopupHeuristic(null, buf), false);
});

test('ΤΕΛ-6 e: 真机帧首帧 detectPopup（OCR 关）⇒ 不 latch（belief 先验清洁）', async (t) => {
  if (!sharp) return t.skip('sharp absent');
  resetPopupBelief();
  const buf = readFileSync(new URL('./fixtures/popupStartMenuReal.png', import.meta.url));
  const d = await detectPopup(buf, { enableOcr: false });
  assert.equal(d.popup, false);
  assert.equal(d.geometric, false);
  resetPopupBelief();
});

test('ΤΕΛ-6 f: legacy 两阶段修复钉 —— 中央亮匀帧几何命中（旧单阶段 stats 恒同 ⇒ 永假）', async (t) => {
  if (!sharp) return t.skip('sharp absent');
  // 与 a 同帧：旧实现 extract+stats 单阶段返回全图统计 ⇒ cStd==gStd ⇒ 永假；
  // 两阶段（extract→toBuffer→stats）后中央统计真实 ⇒ 命中。
  const buf = await frame(200, 200, (x, y) => (x >= 60 && x < 140 && y >= 60 && y < 140 ? 240 : 20));
  const oneStage = await sharp!(buf).extract({ left: 60, top: 60, width: 80, height: 80 }).stats();
  const full = await sharp!(buf).stats();
  const same = oneStage.channels.every((c: { mean: number }, i: number) => Math.abs(c.mean - full.channels[i].mean) < 1e-9);
  assert.equal(same, true); // sharp 语义钉：stats 不反映 extract（修复的前提事实）
  assert.equal(await detectPopupHeuristic(null, buf), true);
});

test('Popup incomplete or nonfinite frame statistics are unknown, not positive or clean', async () => {
  const backend = await import('../src/physicalBackend.ts');
  const { resetPopupSprt } = await import('../src/popupDetector.ts');
  const valid = { mean: 20, stdev: 1 };
  for (const regions of [
    [{ mean: 240, stdev: 1 }],
    [{ mean: 240, stdev: 1 }, valid, valid, valid],
    [{ mean: 240, stdev: 1 }, ...Array.from({ length: 7 }, () => valid), { mean: NaN, stdev: 1 }],
    [{ mean: 240, stdev: null }, ...Array.from({ length: 8 }, () => valid)],
  ]) {
    backend._setAdapterForTests({
      frameStats: async (_id: number, requested: object[]) => ({
        ok: true, value: { frame_id: 1, stats: requested.length ? regions : [{ mean: 80, stdev: 46 }] },
      }),
    } as never);
    try {
      assert.equal(await detectPopupHeuristic(1, null), null);
      const result = await detectPopup(null, { enableOcr: false }, 1);
      assert.equal(result.evidence.geometric, null);
    } finally {
      backend._setAdapterForTests(null);
      resetPopupBelief();
      resetPopupSprt();
    }
  }
});

for (const side of ['bottom', 'top', 'left', 'right'] as const) {
  for (const [w, h] of [[400, 400], [501, 333], [333, 501]]) {
    for (const modal of [false, true]) {
      test(`Popup edge sampling: ${modal ? 'central modal' : 'inset flyout'} ${side} ${w}x${h}`, async () => {
        const buf = await frame(w, h, (x, y) => {
          const nx = (x + 0.5) / w, ny = (y + 0.5) / h;
          const u = side === 'left' || side === 'right' ? ny : nx;
          const v = side === 'top' ? 1 - ny : side === 'left' ? 1 - nx : side === 'right' ? nx : ny;
          const panel = u >= 0.25 && u < 0.75 && v >= 0.22 && v < (modal ? 0.78 : 0.94);
          return panel || v >= 0.97 ? 240 : 20;
        });
        const backend = await import('../src/physicalBackend.ts');
        let calls = 0;
        backend._setAdapterForTests({
          frameStats: async (frameId: number, regions: Array<{ x: number; y: number; width: number; height: number }>) => {
            assert.equal(frameId, 73, 'every measurement must use the supplied frame');
            calls++;
            const stats = await Promise.all((regions.length ? regions : [null]).map(async r => {
              let image = sharp!(buf);
              if (r) image = image.extract({
                left: Math.round(r.x * w), top: Math.round(r.y * h),
                width: Math.round(r.width * w), height: Math.round(r.height * h),
              });
              const measured = await sharp!(await image.png().toBuffer()).stats();
              return { mean: measured.channels[0].mean, stdev: measured.channels[0].stdev };
            }));
            return { ok: true, value: { frame_id: frameId, stats } };
          },
        } as never);
        try {
          assert.equal(await detectPopupHeuristic(73, null), modal, 'frame-statistics path');
          assert.equal(await detectPopupHeuristic(null, buf), modal, 'supplied-image path');
          assert.equal(calls, 2, 'additional regions must not add service round trips');
        } finally {
          backend._setAdapterForTests(null);
        }
      });
    }
  }
}

test('ΤΕΛ-6 g: 全暗/全亮均匀帧 ⇒ 不命中（无中央亮板证据）', async (t) => {
  if (!sharp) return t.skip('sharp absent');
  assert.equal(await detectPopupHeuristic(null, await frame(200, 200, () => 20)), false);
  assert.equal(await detectPopupHeuristic(null, await frame(200, 200, () => 240)), false);
});