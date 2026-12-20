// test/kg4.regretArbiter.test.ts
// ΠΑΛΙΓΓΕΝΕΣΙΑ-4（无悔仲裁）：Hart–Mas-Colell 遗憾匹配的执法册 —— 先红后绿。
//
// 病灶：通道仲裁（orchestrator 的 EMA）/ensemble BoN 选派都是「追指数」——
// 无任何理论保证：对抗性漂移（供应商质量轮转、任务族偏移）下可以线性后悔。
// 修法：遗憾匹配（regret matching）—— 上下文桶上维护各臂对实现混合收益的
// 累积遗憾，混合概率 ∝ 正遗憾（Hart–Mas-Colell 2000：外部遗憾
// O(√(T·lnN))，对抗世界无悔）。
//
// 准入门槛：
//   ① 对抗 iid 世界外部遗憾 ≤ 4·√(T·lnN)（同种子实测）；
//   ② 定世界收敛：固定最优臂世界 500 轮后 mixture 最优臂权重 ≥0.9；
//   ③ 冷启动逐字节 = 消费方 fallback 权重（零回归律的仲裁面）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mulberry32 } from '../src/dialects/random.ts';
import { RegretArbiter } from '../src/cosmogony/regretArbiter.ts';

test('PG-4 a: 遗憾匹配核心律 —— 混合 ∝ 正遗憾，非正不掺', () => {
  const arb = new RegretArbiter({ arms: 3 });
  // 直接灌 regrets：observe 全信息面（rewards 向量）逐轮累积
  // 轮 1：rewards [1, 0.8, 0]，均匀混合 ⇒ 遗憾 [+,−,−] → 混合偏臂 0
  arb.observe('ctx', [1, 0.8, 0]);
  let m = arb.mixture('ctx');
  assert.ok(m[0] > m[1] && m[1] >= 0, '臂 0 遗憾最大 ⇒ 权重最大');
  assert.equal(m.length, 3);
  // 全负/全零遗憾 ⇒ 均匀（诚实：无优势证据 ⇒ 不偏袒）
  const arb2 = new RegretArbiter({ arms: 3 });
  arb2.observe('ctx', [0.5, 0.5, 0.5]);
  assert.deepEqual(arb2.mixture('ctx'), [1 / 3, 1 / 3, 1 / 3], '无遗憾差 ⇒ 均匀');
  // 归一律
  const sum = m.reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(sum - 1) < 1e-9, '混合归一');
});

test('PG-4 b: 准入审判① —— 对抗 iid 世界外部遗憾 ≤ 4·√(T·lnN)', () => {
  const T = 3000, N = 3;
  const rng = mulberry32(20261125);
  const arb = new RegretArbiter({ arms: N });
  const totals = new Array(N).fill(0);
  let got = 0;
  const pickRng = mulberry32(777);
  for (let t = 0; t < T; t++) {
    const rewards = Array.from({ length: N }, () => rng());
    const m = arb.mixture('adv');
    // 实现收益 = 混合期望（确定性 —— 判 regret 的标准口径）
    for (let i = 0; i < N; i++) {
      got += m[i] * rewards[i];
      totals[i] += rewards[i];
    }
    arb.observe('adv', rewards);
    arb.pick('adv', pickRng); // 驱动 pick 面（混合消费同源）
  }
  const best = Math.max(...totals);
  const regret = best - got;
  const bound = 4 * Math.sqrt(T * Math.log(N));
  assert.ok(regret >= -1e-9, '遗憾非负（事后最优 ≥ 任何策略）');
  assert.ok(regret <= bound,
    `无悔准入失败：regret ${regret.toFixed(1)} > 4√(T·lnN)=${bound.toFixed(1)}`);
  assert.ok(got >= T * 0.4, `总收益合理（${got.toFixed(0)}/${T}，iid U[0,1] 期望 ~0.5T）`);
});

test('PG-4 c: 准入审判② —— 定世界收敛（500 轮后最优臂权重 ≥0.9）', () => {
  const arb = new RegretArbiter({ arms: 4 });
  for (let t = 0; t < 500; t++) {
    // 臂 2 恒优（0.9），其余 0.3/0.4/0.5
    arb.observe('fixed', [0.3, 0.4, 0.9, 0.5]);
  }
  const m = arb.mixture('fixed');
  assert.ok(m[2] >= 0.9, `定世界收敛失败：最优臂权重 ${m[2].toFixed(3)} < 0.9`);
});

test('PG-4 d: 冷启动逐字节 = fallback（零回归律）+ 上下文隔离', () => {
  const fallback = [0.7, 0.2, 0.1];
  const arb = new RegretArbiter({ arms: 3, fallbackWeights: fallback });
  assert.deepEqual(arb.mixture('cold'), fallback, '零观察 ⇒ 逐字节 fallback');
  for (let t = 0; t < 50; t++) arb.observe('hot', [1, 0, 0]);
  assert.deepEqual(arb.mixture('cold'), fallback, '他上下文的学习不污染冷上下文');
  assert.ok(arb.mixture('hot')[0] > 0.9, '热上下文正常收敛');
  // 缺省 fallback = 均匀
  const arb2 = new RegretArbiter({ arms: 3 });
  assert.deepEqual(arb2.mixture('x'), [1 / 3, 1 / 3, 1 / 3]);
});

test('PG-4 e: 边界免疫 + 确定性 + 容量律 + 快照往返', () => {
  // 垃圾入参全吸收
  const arb = new RegretArbiter({ arms: 3 });
  assert.doesNotThrow(() => arb.observe(null as never, [1, 0, 0]));
  assert.doesNotThrow(() => arb.observe('c', 'junk' as never));
  assert.doesNotThrow(() => arb.observe('c', [2, -1, NaN])); // 越界/坏值按域外拒绝
  assert.doesNotThrow(() => arb.mixture(null as never));
  assert.deepEqual(arb.mixture('c'), [1 / 3, 1 / 3, 1 / 3], '坏观察不入账');
  // 确定性：同种子 pick 可复现
  const a1 = new RegretArbiter({ arms: 3 });
  const a2 = new RegretArbiter({ arms: 3 });
  for (let t = 0; t < 30; t++) { const r = [Math.sin(t) * 0.5 + 0.5, Math.cos(t) * 0.5 + 0.5, 0.5]; a1.observe('k', r); a2.observe('k', r); }
  const r1 = mulberry32(42), r2 = mulberry32(42);
  for (let i = 0; i < 20; i++) assert.equal(a1.pick('k', r1), a2.pick('k', r2), '同种子同选');
  // 容量律：桶 LRU 上界
  const cap = new RegretArbiter({ arms: 2, maxContexts: 8 });
  for (let i = 0; i < 20; i++) cap.observe(`ctx${i}`, [1, 0]);
  assert.ok(cap.stats().contexts <= 8, `上下文桶有界（${cap.stats().contexts} ≤ 8）`);
  // 快照往返
  const s = a1.dump();
  const b = new RegretArbiter({ arms: 3 });
  b.restore(s);
  assert.deepEqual(b.mixture('k'), a1.mixture('k'), '快照往返 ⇒ 混合逐字节等价');
  assert.doesNotThrow(() => b.restore('junk' as never));
  // pick 无注入随机源 ⇒ 退化确定序（最高遗憾臂）
  const p = a1.pick('k');
  assert.ok(Number.isInteger(p) && p >= 0 && p < 3);
});
