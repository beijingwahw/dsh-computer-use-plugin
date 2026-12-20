// test/scrollVerdictSweep.test.ts
// 判决层 judgeScroll 全位移域端到端物理真值执法册 —— #20/#22 验证链的完成。
//
// scrollSweep（#22）证了**估计器**全域精确恢复（bestInteger===T）；本册把验证链
// 延到**判决层**（模型直读的消费面）：对非周期主信号纯平移真位移 T，
// estimateRowShift/estimateColShift → judgeScroll 四方向，断言 effective /
// directionConsistent / atBoundary 逐一**对齐物理真值**（而非重实现 judgeScroll
// 的公式 ⇒ 能揭示符号约定错误、reliable 门控漏判、边界误判）。
//
// 物理真值（与 judgeScroll 立法同律，独立从 T 推导）：
//   reliable = (n-|T| ≥ ceil(n/2))；|T|≥2 ⇒ |shift|≥1.5、residual≈0 ⇒
//   effective = reliable；纵向 scroll up ⇒ 内容下移(T>0) 方向一致、down ⇒ T<0；
//   水平 scroll right ⇒ 内容左移(T<0) 一致、left ⇒ T>0；T≠0 ⇒ atBoundary=false。
//   reliable=false（|T|>半窗）⇒ effective=false、directionConsistent=**null**
//   （诚实降级，绝不报相反 —— #20 根治的毒性误报域）。
//
// |T|=1 排除严格 effective 断言：亚单位抛物线细化可令 shift 跌破 1 阈值
// （边界敏感，非缺陷）；T=0 边界另案钉死。全离线确定性，纯数学核直测。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { estimateRowShift, estimateColShift, judgeScroll } from '../src/motionEstimator.ts';

function translated(n: number, shift: number, master: (i: number) => number) {
  const k = Math.abs(shift);
  const m = Array.from({ length: n + k }, (_, i) => master(i));
  const before = shift >= 0 ? m.slice(k) : m.slice(0, n);
  const after = shift >= 0 ? m.slice(0, n) : m.slice(k);
  return { before, after };
}
const smooth = (i: number) => 128 + 60 * Math.sin(i / 3.7);

test('判决域①：纵向 n=64 全位移 T=±2..±63 × {up,down} —— effective/directionConsistent/atBoundary 对齐物理真值 + 反向互斥', () => {
  const n = 64, half = Math.ceil(n / 2);
  for (let T = -(n - 1); T <= n - 1; T++) {
    if (Math.abs(T) < 2) continue;
    const { before, after } = translated(n, T, smooth);
    const est = estimateRowShift(before, after);
    const effective = n - Math.abs(T) >= half; // reliable 门（|shift|≥1.5、residual≈0）
    const up = judgeScroll(est, 'up');
    const down = judgeScroll(est, 'down');
    assert.equal(up.effective, effective, `T=${T} up effective 须=reliable(${effective})：${JSON.stringify(est)}`);
    assert.equal(down.effective, effective, `T=${T} down effective`);
    assert.equal(up.directionConsistent, effective ? T > 0 : null, `T=${T} up 方向（内容下移 T>0 一致）`);
    assert.equal(down.directionConsistent, effective ? T < 0 : null, `T=${T} down 方向（内容上移 T<0 一致）`);
    assert.equal(up.atBoundary, false, `T=${T} up 非边界`);
    assert.equal(down.atBoundary, false, `T=${T} down 非边界`);
    if (effective) {
      // 毒性反向守卫：两方向判决必互斥（绝不把相反方向报成一致 —— #20 根治域）
      assert.equal(up.directionConsistent, !down.directionConsistent, `T=${T} up/down 方向判决须互斥`);
    }
  }
});

test('判决域②：纵向 T=0 真静止 —— effective=false / directionConsistent=null / atBoundary=true（边界零回归）', () => {
  const { before } = translated(64, 0, smooth);
  const est = estimateRowShift(before, [...before]);
  for (const dir of ['up', 'down'] as const) {
    const v = judgeScroll(est, dir);
    assert.equal(v.effective, false, `${dir} 静止不判生效`);
    assert.equal(v.directionConsistent, null, `${dir} 静止方向诚实缺席`);
    assert.equal(v.atBoundary, true, `${dir} 真静止 ⇒ 边界`);
  }
});

test('判决域③：水平 n=32 全位移 T=±2..±31 × {left,right}+colEst —— 判决对齐物理真值（横向对偶）', () => {
  const n = 32, half = Math.ceil(n / 2);
  const rowStub = { shift: 0, residual: 1, bestInteger: 0 }; // 水平臂只认 colEst
  for (let T = -(n - 1); T <= n - 1; T++) {
    if (Math.abs(T) < 2) continue;
    const { before, after } = translated(n, T, smooth);
    const colEst = estimateColShift(before, after);
    const effective = n - Math.abs(T) >= half;
    const right = judgeScroll(rowStub, 'right', colEst);
    const left = judgeScroll(rowStub, 'left', colEst);
    assert.equal(right.effective, effective, `T=${T} right effective`);
    assert.equal(left.effective, effective, `T=${T} left effective`);
    assert.equal(right.directionConsistent, effective ? T < 0 : null, `T=${T} right 方向（内容左移 T<0 一致）`);
    assert.equal(left.directionConsistent, effective ? T > 0 : null, `T=${T} left 方向（内容右移 T>0 一致）`);
    assert.equal(right.atBoundary, false, `T=${T} right 非边界`);
    assert.equal(left.atBoundary, false, `T=${T} left 非边界`);
    if (effective) {
      assert.equal(right.directionConsistent, !left.directionConsistent, `T=${T} left/right 方向判决须互斥`);
    }
  }
});

test('判决域④：水平 colEst 缺席降级 —— directionConsistent 诚实 null，effective 仍按行证据（旧行为零回归）', () => {
  const { before, after } = translated(64, 10, smooth); // T=10 reliable（重叠 54≥32）
  const est = estimateRowShift(before, after);
  const v = judgeScroll(est, 'right'); // 无 colEst
  assert.equal(v.directionConsistent, null, '列证据缺席 ⇒ 方向诚实缺席（绝不臆判）');
  assert.equal(v.effective, true, 'T=10 行证据可信大位移 ⇒ effective（旧行为臂）');
  assert.equal(v.atBoundary, false);
});

test('判决域⑤：噪声（无关图案）× 四方向 —— effective 全 false（全窗伪匹配须被门拒）', () => {
  const a = Array.from({ length: 64 }, (_, i) => 128 + 60 * Math.sin(i / 3.7));
  const b = Array.from({ length: 64 }, (_, i) => 128 + 60 * Math.sin(i / 1.3 + 2.1));
  const est = estimateRowShift(a, b);
  for (const dir of ['up', 'down', 'left', 'right'] as const) {
    assert.equal(judgeScroll(est, dir).effective, false, `噪声对 ${dir} 不得判生效：${JSON.stringify(est)}`);
  }
});