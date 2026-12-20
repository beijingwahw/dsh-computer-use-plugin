// test/scrollSweep.test.ts
// 全窗修复（#61）正确性域的性质扫掠执法册 —— 巩固，非新缺陷。
//
// scrollAlias.test.ts 钉住了代表性位移点（17/25/57/3/周期±8±20）；本册把
// 「缺省全窗 n-1 精确恢复真平移」从抽样升级为**全域不变量**：对非周期/准周期
// 主信号，遍历真位移 T=±1..±(n-1) 纯平移，断言 estimateRowShift/estimateColShift
// 缺省窗逐一精确恢复 bestInteger===T（无任何混叠）+ 残差近零 + 亚单位位移 ±0.5 内
// + reliable 恰好等于「重叠(n-|T|) ≥ ceil(n/2)」（置信门边界逐位移精确）。
//
// 为何只对非周期/准周期信号断言全域精确恢复：周期内容（周期 P<n）的大位移
// 本质歧义 —— T 与 T±P 物理不可分，重叠平局门只能取最小幅代表（|T|<P/2 才无
// 歧义，scrollAlias⑨ 已正确覆盖该域）。文本行距是**准周期**（非严格周期），
// 真平移恒为唯一零误差候选 ⇒ 全域精确恢复成立。这正是 #61 修复的目标域：
// 旧 ±16 窗对 T>16 必混叠（本扫掠对旧代码红），全窗根治。
//
// 全离线确定性：纯数学核直测，主信号窗口构造纯平移（无 wrap 不连续）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { estimateRowShift, estimateColShift, judgeScroll } from '../src/motionEstimator.ts';

/** 主信号窗口构造纯平移：after[i]=before[i-shift]（shift>0=内容下移/右移）。 */
function translated(n: number, shift: number, master: (i: number) => number) {
  const k = Math.abs(shift);
  const m = Array.from({ length: n + k }, (_, i) => master(i));
  const before = shift >= 0 ? m.slice(k) : m.slice(0, n);
  const after = shift >= 0 ? m.slice(0, n) : m.slice(k);
  return { before, after };
}

// 平滑非周期（无理频率 ⇒ 整数网格上不重复；与 scrollAlias 主信号同族，已证无碰撞）
const smooth = (i: number) => 128 + 60 * Math.sin(i / 3.7);
// 文本样准周期：大尺度双正弦 + 3 行微图案（行距）+ 微趋势（破严格周期/保单射）
const textLike = (i: number) =>
  128 + 40 * Math.sin(i / 3.7) + 17 * Math.sin(i / 1.13) + 5 * (i % 3) + 0.15 * i;

interface Est { shift: number; residual: number; bestInteger: number; reliable?: boolean }

/** 全域扫掠：每个真位移 T 缺省全窗精确恢复 + 残差近零 + reliable 边界精确。 */
function sweep(
  n: number,
  master: (i: number) => number,
  estimate: (a: number[], b: number[]) => Est,
  axis: string,
) {
  const half = Math.ceil(n / 2);
  for (let T = -(n - 1); T <= n - 1; T++) {
    if (T === 0) continue;
    const { before, after } = translated(n, T, master);
    const est = estimate(before, after); // 缺省窗 = 全窗 n-1
    assert.equal(est.bestInteger, T,
      `${axis} n=${n} 真位移 ${T} 须精确恢复（全窗无混叠；旧 ±16 窗对 |T|>16 混叠）：${JSON.stringify(est)}`);
    assert.ok(est.residual < 0.01,
      `${axis} n=${n} T=${T} 纯平移残差近零：${est.residual}`);
    assert.ok(Math.abs(est.shift - T) <= 0.5,
      `${axis} n=${n} T=${T} 亚单位位移须在 ±0.5 内：${est.shift}`);
    assert.equal(est.reliable, n - Math.abs(T) >= half,
      `${axis} n=${n} T=${T} reliable 须等于「重叠 ${n - Math.abs(T)} ≥ ${half}」`);
  }
}

test('扫掠①：行 n=64 平滑非周期 —— 全位移域 T=±1..±63 精确恢复 + reliable 边界逐位移精确', () => {
  sweep(64, smooth, estimateRowShift, 'row');
});

test('扫掠②：行 n=64 文本样准周期 —— 全域精确恢复（行距微图案不致混叠，#61 目标域）', () => {
  sweep(64, textLike, estimateRowShift, 'row');
});

test('扫掠③：列 n=32 平滑非周期 —— 全域 T=±1..±31 精确恢复 + reliable 边界（ceil(32/2)=16）', () => {
  sweep(32, smooth, estimateColShift, 'col');
});

test('扫掠④：列 n=32 文本样准周期 —— 全域精确恢复（横向对偶同律）', () => {
  sweep(32, textLike, estimateColShift, 'col');
});

test('扫掠⑤：reliable 置信门边界精确 —— n=64 半窗 32 / n=32 半窗 16 两侧逐位移翻转', () => {
  // 行 n=64：T=32 重叠 32≥32 可信；T=33 重叠 31<32 不可信（边界两侧）
  const r32 = translated(64, 32, smooth);
  const r33 = translated(64, 33, smooth);
  assert.equal(estimateRowShift(r32.before, r32.after).reliable, true);
  assert.equal(estimateRowShift(r33.before, r33.after).reliable, false);
  // 列 n=32：T=16 重叠 16≥16 可信；T=17 重叠 15<16 不可信
  const c16 = translated(32, 16, smooth);
  const c17 = translated(32, 17, smooth);
  assert.equal(estimateColShift(c16.before, c16.after).reliable, true);
  assert.equal(estimateColShift(c17.before, c17.after).reliable, false);
});

test('扫掠⑥：噪声全域拒绝 —— 无关图案对任意请求方向 judgeScroll 不判生效（全窗伪匹配须被门拒）', () => {
  const a = Array.from({ length: 64 }, (_, i) => 128 + 60 * Math.sin(i / 3.7));
  const b = Array.from({ length: 64 }, (_, i) => 128 + 60 * Math.sin(i / 1.3 + 2.1));
  const est = estimateRowShift(a, b);
  for (const dir of ['up', 'down'] as const) {
    assert.equal(judgeScroll(est, dir).effective, false,
      `噪声对 ${dir} 不得判生效：${JSON.stringify(est)}`);
  }
});