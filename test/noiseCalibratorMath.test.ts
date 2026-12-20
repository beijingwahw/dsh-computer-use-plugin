// test/noiseCalibratorMath.test.ts
// 噪声底自标定器 Welford 数学的独立两遍参考交叉验证执法册。
//
// noiseCalibrator 是整条判稳栈的统计底座（stableTolerance 喂 waitForStableHash/
// waitForStableFrame 的判距）。evolutionChain.test.ts 已钉特定样本点（冷启动
// 11/12、干净/噪声容差、NaN 拒绝、reset）；本册把**数值正确性**升级为对**独立
// 两遍参考**（先求均值再求平方和，非 Welford 单趟）的交叉验证 —— 两条独立算法
// 路径同判 ⇒ 能揭示 Welford 实现的序贯除数/增量更新误差（特定样本点抓不住的
// 累积数值漂移）。确定性 LCG 伪随机（可复现），多分布多窗长含滑窗。
//
// 另钉注释立法：「朴素窗无 EWMA 瞬态伪影」⇒ 常数流 stdev 恒 0（EWMA 启动瞬态
// σ 虚高 ≈40% 的病态在此不复现）；限幅 [1,3] 两侧；漂移适应（滑窗遗忘旧样本）。
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { noiseCalibrator, resetNoiseCalibrator } from '../src/noiseCalibrator.ts';

/** 独立两遍参考矩（样本方差 Bessel 校正）—— 与 Welford 算法独立 */
function refMoments(xs: number[]): { mean: number; stdev: number } {
  const n = xs.length;
  if (n === 0) return { mean: 0, stdev: 0 };
  const mean = xs.reduce((a, b) => a + b, 0) / n;
  const varr = n >= 2 ? xs.reduce((a, x) => a + (x - mean) ** 2, 0) / (n - 1) : 0;
  return { mean, stdev: Math.sqrt(Math.max(0, varr)) };
}

/** 确定性 LCG（Numerical Recipes 常数）—— 可复现伪随机，零 Math.random 非确定 */
function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}

const clampTol = (mean: number, stdev: number) => Math.min(3, Math.max(1, Math.round(mean + 2 * stdev)));

beforeEach(() => resetNoiseCalibrator());

test('数学①：Welford 单趟 vs 独立两遍参考 —— 多分布多窗长（含滑窗 64）mean/stdev 数值一致 + 容差精确', () => {
  for (const seed of [1, 7, 42, 123, 999]) {
    const rnd = lcg(seed);
    resetNoiseCalibrator();
    const samples: number[] = [];
    const N = 80; // > WINDOW 64 ⇒ 触发滑窗 shift
    for (let i = 0; i < N; i++) {
      const d = Math.floor(rnd() * 5); // H0 距离 0..4
      samples.push(d);
      noiseCalibrator.record(d);
    }
    const win = samples.slice(-64); // 滑窗后实际窗内容
    const ref = refMoments(win);
    const st = noiseCalibrator.stats();
    assert.equal(st.n, 64, `seed ${seed} 窗长 capped 64`);
    assert.ok(Math.abs(st.mean - ref.mean) <= 0.001, `seed ${seed} mean ${st.mean} vs 参考 ${ref.mean}`);
    assert.ok(Math.abs(st.stdev - ref.stdev) <= 0.001, `seed ${seed} stdev ${st.stdev} vs 参考 ${ref.stdev}`);
    assert.equal(noiseCalibrator.stableTolerance(), clampTol(ref.mean, ref.stdev),
      `seed ${seed} 容差须对独立参考精确（内部未舍入矩）`);
  }
});

test('数学②：冷启动边界 —— n=11 不参战恒 1；n=12 起参战（MIN_SAMPLES 逐位移精确）', () => {
  for (let i = 0; i < 11; i++) noiseCalibrator.record(3);
  assert.equal(noiseCalibrator.stableTolerance(), 1, '11 < 12 ⇒ 旧字面量 1');
  assert.equal(noiseCalibrator.stats().n, 11);
  noiseCalibrator.record(3); // 第 12 个
  // 12 个常数 3 ⇒ mean=3 stdev=0 ⇒ round(3)=3 clamp 3
  assert.equal(noiseCalibrator.stableTolerance(), 3, '12 样本起参战（常数 3 ⇒ 容差 3）');
});

test('数学③：限幅 [1,3] 两侧 —— 干净管线地板 1 / 高噪声天花板 3（H1 判别力不让渡）', () => {
  // 干净：全 0 ⇒ mean 0 stdev 0 ⇒ round 0 → 地板 1
  for (let i = 0; i < 20; i++) noiseCalibrator.record(0);
  assert.equal(noiseCalibrator.stableTolerance(), 1, '干净管线容差地板 1（永不比干净假设更严）');
  resetNoiseCalibrator();
  // 高噪声：0/6 交替 ⇒ mean 3 stdev≈3.07 ⇒ round(3+6.1)=9 → 天花板 3
  for (let i = 0; i < 20; i++) noiseCalibrator.record(i % 2 === 0 ? 0 : 6);
  assert.equal(noiseCalibrator.stableTolerance(), 3, '高噪声容差天花板 3（卡在场景切换距离之下）');
});

test('数学④：常数流 stdev 恒 0 —— 证「朴素窗无 EWMA 瞬态伪影」立法（启动期 σ 不虚高）', () => {
  // EWMA 在常数流启动瞬态 σ 虚高 ≈40%（注释病态）；朴素窗逐样本 stdev 恒 0
  for (let i = 1; i <= 30; i++) {
    noiseCalibrator.record(2);
    if (i >= 2) {
      assert.equal(noiseCalibrator.stats().stdev, 0, `第 ${i} 样本常数流 stdev 须恒 0（无瞬态伪影）`);
    }
  }
  assert.equal(noiseCalibrator.stableTolerance(), 2, '常数 2 ⇒ 容差 2（mean 2 + 2·0）');
});

test('数学⑤：漂移适应 —— 滑窗遗忘旧样本（环境噪声底变迁后容差追踪新分布）', () => {
  // 先喂 64 个干净 0 ⇒ 容差 1
  for (let i = 0; i < 64; i++) noiseCalibrator.record(0);
  assert.equal(noiseCalibrator.stableTolerance(), 1);
  // 再喂 64 个噪声 3 ⇒ 旧 0 全被滑窗挤出，窗内全 3 ⇒ mean 3 stdev 0 ⇒ 容差 3
  for (let i = 0; i < 64; i++) noiseCalibrator.record(3);
  assert.equal(noiseCalibrator.stats().n, 64);
  assert.equal(noiseCalibrator.stats().mean, 3, '旧样本已遗忘（窗内全 3）');
  assert.equal(noiseCalibrator.stableTolerance(), 3, '漂移后容差追踪新噪声底');
});

test('数学⑥：坏样本不毒化 —— NaN/Infinity/负数不入窗（record 守卫）', () => {
  for (let i = 0; i < 12; i++) noiseCalibrator.record(1);
  noiseCalibrator.record(NaN);
  noiseCalibrator.record(Infinity);
  noiseCalibrator.record(-1);
  assert.equal(noiseCalibrator.stats().n, 12, '坏样本俱不入窗');
  assert.equal(noiseCalibrator.stableTolerance(), 1, '窗内容不被毒化（全 1 ⇒ 容差 1）');
});