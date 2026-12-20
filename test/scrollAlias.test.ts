// test/scrollAlias.test.ts
// 相位相关核大幅滚动混叠执法册（全窗 + 重叠感知置信门）。
//
// 真实缺口（生产可达，比意图规则更毒 —— 主滚动工具 scroll_page）：
// estimateRowShift/estimateColShift 缺省 searchRange=16（±25% 屏高）。对周期/
// 准周期内容（文本行距即准周期），真位移超窗 ⇒ 混叠到窗缘，且**残差极低**
// （周期别名平移假设照样成立）⇒ 残差门控抓不住 ⇒ judgeScroll 报
// directionConsistent=false「DIRECTION MISMATCH / natural scrolling may be
// inverted」—— 成功的 17 行下滚被报「方向相反、滚动可能反转」，主动误导模型
// 反向补偿。离线复算铁证：真 17 行下移 → 旧缺省窗 est=-6.17 residual=0.019
// → judgeScroll(up) dirConsistent=false。
//
// 升级（单一数学核 phaseCorrelate1D）：① 缺省搜索窗 → 全窗 n-1（真平移恒为
// 候选，纯平移 residual=0 全局最小 ⇒ 精确恢复，不再混叠）；② 重叠感知置信门
// reliable = 重叠(n-|bestS|) ≥ ceil(n/2)（小重叠的大位移/噪声伪匹配不可信 ⇒
// judgeScroll 诚实降级，绝不报相反方向）。raw shift/residual/bestInteger 语义
// 不变（reliable 纯增量字段）；stillTranslating/visualDiff 不读 reliable ⇒ 零涟漪。
//
// 全离线确定性：纯数学核直测（无需 adapter）；纯平移用主信号窗口构造
// （after[i]=before[i-shift]，无 wrap 不连续 ⇒ 残差近零）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { estimateRowShift, estimateColShift, judgeScroll } from '../src/motionEstimator.ts';

const GRID = 64;

/** 主信号窗口构造纯平移：after[i] = before[i - shift]（shift>0 = 内容下移）。 */
function translatedRows(shift: number): { before: number[]; after: number[] } {
  const k = Math.abs(shift);
  const master = Array.from({ length: GRID + k }, (_, i) => 128 + 60 * Math.sin(i / 3.7));
  const before = shift >= 0 ? master.slice(k) : master.slice(0, GRID);
  const after = shift >= 0 ? master.slice(0, GRID) : master.slice(k);
  return { before, after };
}

test('混叠①：17 行下移（> 旧 ±16 窗）⇒ 缺省全窗精确恢复 + judgeScroll 判向一致（旧窗混叠误报相反）', () => {
  const { before, after } = translatedRows(17);
  const est = estimateRowShift(before, after); // 缺省窗
  assert.equal(est.bestInteger, 17, `真 17 行下移须精确恢复（旧 ±16 混叠到 -6）：${JSON.stringify(est)}`);
  assert.ok(est.residual < 0.2, `纯平移残差近零：${est.residual}`);
  assert.equal(est.reliable, true, '重叠 47 ≥ 32 ⇒ 可信');
  // 内容下移(shift>0) = 用户向上滚 ⇒ judgeScroll('up') 方向一致
  const v = judgeScroll(est, 'up');
  assert.equal(v.effective, true);
  assert.equal(v.directionConsistent, true, `成功下滚不得报「方向相反/滚动反转」（旧窗毒性误报）：${JSON.stringify(v)}`);
});

test('混叠②：25 行下移（> 旧 ±16 窗，≤ 半屏）⇒ 精确恢复 + 判向一致', () => {
  const { before, after } = translatedRows(25);
  const est = estimateRowShift(before, after);
  assert.equal(est.bestInteger, 25, `25 行须精确恢复（旧窗混叠）：${JSON.stringify(est)}`);
  assert.equal(est.reliable, true, '重叠 39 ≥ 32 ⇒ 可信');
  assert.equal(judgeScroll(est, 'up').directionConsistent, true);
});

test('混叠③：57 行下移（PageDown ~89% 屏，重叠 7 < 32）⇒ reliable=false 诚实降级，绝不报相反方向', () => {
  const { before, after } = translatedRows(57);
  const est = estimateRowShift(before, after);
  // 全窗找到真位移 57，但重叠仅 7 行 ⇒ 不可信（小重叠无法区分真平移与噪声伪匹配）
  assert.equal(est.bestInteger, 57, `全窗须找到真位移（非混叠）：${JSON.stringify(est)}`);
  assert.equal(est.reliable, false, '重叠 7 < ceil(64/2)=32 ⇒ 不可信（重叠门）');
  const v = judgeScroll(est, 'up');
  assert.equal(v.effective, false, '不可信大位移 ⇒ 不判生效（诚实降级）');
  assert.equal(v.directionConsistent, null, `方向诚实缺席，绝不报 false（旧窗毒性「滚动反转」误报）：${JSON.stringify(v)}`);
  assert.equal(v.atBoundary, false, '大位移非边界');
});

test('混叠④：噪声（无关图案）⇒ 全窗下重叠门/残差门拒绝（不判生效）', () => {
  const before = Array.from({ length: GRID }, (_, i) => 128 + 60 * Math.sin(i / 3.7));
  const after = Array.from({ length: GRID }, (_, i) => 128 + 60 * Math.sin(i / 1.3 + 2.1));
  const est = estimateRowShift(before, after);
  const v = judgeScroll(est, 'down');
  assert.equal(v.effective, false, `噪声不得判生效（全窗伪匹配须被重叠门/残差门拒绝）：${JSON.stringify(est)} → ${JSON.stringify(v)}`);
});

test('混叠⑤：边界（前后帧全同）⇒ shift=0 residual=0 reliable=true + atBoundary（零回归守卫）', () => {
  const { before } = translatedRows(0);
  const est = estimateRowShift(before, [...before]);
  assert.equal(est.shift, 0);
  assert.equal(est.residual, 0);
  assert.equal(est.reliable, true, '零位移重叠满 ⇒ 可信');
  const v = judgeScroll(est, 'down');
  assert.equal(v.atBoundary, true);
  assert.equal(v.effective, false);
});

test('混叠⑥：小幅 3 行（旧窗内）⇒ 精确恢复 + 判向一致（清洁案逐字节零回归）', () => {
  const { before, after } = translatedRows(3);
  const est = estimateRowShift(before, after);
  assert.equal(est.bestInteger, 3);
  assert.equal(est.reliable, true);
  assert.equal(judgeScroll(est, 'up').directionConsistent, true);
});

test('混叠⑦：reliable 纯增量 —— n<4 守卫不加字段（向后兼容 deepEqual）；行/列共享核同律', () => {
  // n<4 守卫：旧契约 {shift:0,residual:1,bestInteger:0} 逐字节保持（无 reliable 键）
  assert.deepEqual(estimateRowShift([1, 2], [1, 2]), { shift: 0, residual: 1, bestInteger: 0 });
  assert.deepEqual(estimateColShift([1, 2], [1, 2]), { shift: 0, residual: 1, bestInteger: 0 });
  // 行/列共享数学核 ⇒ 同输入同输出（含 reliable）
  const a = Array.from({ length: 40 }, (_, i) => 10 * i);
  const b = Array.from({ length: 40 }, (_, y) => 10 * (y - 4));
  assert.deepEqual(estimateRowShift(a, b), estimateColShift(a, b));
  // 合成估计（无 reliable 字段，既有 judgeScroll 测试形态）⇒ 视为可信，旧行为不变
  assert.deepEqual(
    judgeScroll({ shift: -8, residual: 0.1, bestInteger: -8 }, 'down'),
    { effective: true, directionConsistent: true, atBoundary: false },
  );
});

test('混叠⑧：水平列移大位移重叠门同律（横向对偶 —— scroll_page 列证据消费面）', () => {
  // 32 条带列网格（COLUMN_STRIP_COUNT 同律）：纯平移 20 列（> 半网格 16）⇒ 不可信
  const N = 32;
  const k = 20;
  const master = Array.from({ length: N + k }, (_, i) => 128 + 60 * Math.sin(i / 3.7));
  const colsA = master.slice(k);
  const colsB = master.slice(0, N);
  const est = estimateColShift(colsA, colsB); // 缺省全窗
  assert.equal(est.bestInteger, 20, `全窗找到真列移：${JSON.stringify(est)}`);
  assert.equal(est.reliable, false, '重叠 12 < ceil(32/2)=16 ⇒ 不可信');
  // scroll right ⇒ 内容左移(shift<0)；这里内容右移 20 ⇒ judgeScroll('right') 不可信降级
  const v = judgeScroll({ shift: 0, residual: 1, bestInteger: 0 }, 'right', est);
  assert.equal(v.effective, false, '不可信列移 ⇒ 不判生效');
  assert.equal(v.directionConsistent, null, '方向诚实缺席（不报相反）');
});

test('混叠⑨：周期内容正/负位移 —— 重叠平局门防 s±n 别名翻转（全窗回归钉，纯数学无 sharp）', () => {
  // 循环斜坡 v(x)=4·(x mod 64)：周期 64 ⇒ e(s)=0 在 s≡T(mod 64) 处恒成立。
  // 全窗 [-63,63] 下真位移 T 与别名 T-64 等误差（均 0）；升序搜索先命中负别名，
  // 若无重叠平局门 ⇒ bestInteger 翻转为 T-64（重叠仅 T）且 reliable=false（毒性回归）。
  // 重叠平局门偏好重叠更大者（64-|T|）⇒ 真位移 T 胜出。正/负 T 双向执法。
  const W = 64;
  const ramp = (offset: number) => Array.from({ length: W }, (_, x) => 4 * (((x - offset) % W + W) % W));
  for (const T of [8, -8, 20, -20]) {
    const before = ramp(0);
    const after = ramp(T); // 内容右移 T（T<0 = 左移）
    const est = estimateColShift(before, after);
    assert.equal(est.bestInteger, T, `周期斜坡真位移 ${T} 须精确恢复（防 ${T - Math.sign(T) * W} 别名翻转）：${JSON.stringify(est)}`);
    assert.equal(est.residual, 0, '循环斜坡纯平移残差恒零');
    assert.equal(est.reliable, true, `重叠 ${W - Math.abs(T)} ≥ 32 ⇒ 可信`);
  }
  // 端到端：内容右移 8 ⇒ scroll left 方向一致（judgeScroll 水平臂消费 reliable）
  const est8 = estimateColShift(ramp(0), ramp(8));
  const left = judgeScroll({ shift: 0, residual: 1, bestInteger: 0 }, 'left', est8);
  assert.equal(left.effective, true);
  assert.equal(left.directionConsistent, true);
  assert.equal(judgeScroll({ shift: 0, residual: 1, bestInteger: 0 }, 'right', est8).directionConsistent, false);
});