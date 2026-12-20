// test/kg6.askEconomics.test.ts
// ΠΑΛΙΓΓΕΝΕΣΙΑ-6（问询经济学）：价值-信息决策的执法册 —— 先红后绿。
//
// 病灶：现 uncertainty 门/审批流的「何时打扰人」没有经济学——阈值是拍脑袋
// 常数：要么过度问询（人被磨成自动点允许），要么漏问（高危径行）。修法：
// 期望成本最小化 —— {径行, 廉复核, 问人, 中止} 四动作各算期望成本，argmin
// 带干预升序破平（能不打扰就不打扰）；问询须以 margin（校准噪声带）净胜
// 一切替代，防噪声抖动下反复打扰。
//
// 准入门槛（收益矩阵属性）：
//   ① 低价区绝不问：E[径行]+噪声带 < 问询成本 ⇒ action ≠ 'ask'；
//   ② 高价区必问（或更贵的 abort 才能赢）：E[径行] 远超问询 ⇒ 不许径行/廉复核；
//   ③ 对伤害单调：harm 扫升 ⇒ 干预等级只升不降（proceed<verify<ask<abort）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mulberry32 } from '../src/dialects/random.ts';
import { decideAsk, DEFAULT_NOISE_EPS, type AskInput } from '../src/cosmogony/askEconomics.ts';

const in0 = (o: Partial<AskInput>): AskInput => ({
  pError: 0.1, harmCost: 100, verifyCost: 5, askCost: 20, abortCost: 400, verifyPower: 0.8,
  ...o,
});

test('PG-6 a: 四动作期望成本与 argmin（手算对照）', () => {
  // 基例：E[径行]=0.1×100=10 < verify=5+(0.2)×10=7? 不：7<10 ⇒ verify 赢？
  // verify=5+0.2×10=7 ⇒ argmin=verify（廉复核比径行便宜）
  const a = decideAsk(in0({}));
  assert.ok(a);
  assert.equal(a!.action, 'verify');
  assert.ok(Math.abs(a!.expectedCost - 7) < 1e-9);

  // 复核贵且误率低 ⇒ 径行：E=2 < verify=30+0.2×2
  const b = decideAsk(in0({ pError: 0.02, harmCost: 100, verifyCost: 30 }));
  assert.equal(b!.action, 'proceed');

  // 高危：E=0.5×1000=500 ⇒ 问询（20）须以 margin 净胜 abort（400）与 verify
  const c = decideAsk(in0({ pError: 0.5, harmCost: 1000 }));
  assert.equal(c!.action, 'ask');

  // 中止最便宜：abort=10 < ask=20 且 < E ⇒ abort
  const d = decideAsk(in0({ pError: 0.5, harmCost: 1000, abortCost: 10 }));
  assert.equal(d!.action, 'abort');
  assert.ok(d!.expectedCost <= 10 + 1e-9);
});

test('PG-6 b: 低价区绝不问（含校准噪声带 · 属性扫描）', () => {
  const rng = mulberry32(31337);
  for (let i = 0; i < 500; i++) {
    const pError = rng() * 0.5, harm = rng() * 200 + 1;
    const verifyCost = rng() * 30 + 1, askCost = rng() * 40 + 10, abortCost = askCost + rng() * 100;
    const verifyPower = rng();
    // 低价区条件：即使 pError 上浮噪声带，径行期望仍低于问询成本
    const noisyE = (pError + DEFAULT_NOISE_EPS) * harm;
    if (noisyE >= askCost) continue;
    const d = decideAsk(in0({ pError, harmCost: harm, verifyCost, askCost, abortCost, verifyPower }));
    assert.ok(d);
    assert.notEqual(d!.action, 'ask',
      `低价区不许问：E=${(pError * harm).toFixed(2)}+噪声 < ask=${askCost.toFixed(2)}`);
  }
});

test('PG-6 c: 高价区必升级 —— 绝不径行；复核残余高 ⇒ 必问/必中止（定理面）', () => {
  const rng = mulberry32(4711);
  for (let i = 0; i < 300; i++) {
    const pError = 0.3 + rng() * 0.6, harm = rng() * 4000 + 500;
    const verifyCost = rng() * 50, askCost = 5 + rng() * 30, abortCost = askCost + 50 + rng() * 200;
    const verifyPower = rng() * 0.95;
    const d = decideAsk(in0({ pError, harmCost: harm, verifyCost, askCost, abortCost, verifyPower }));
    assert.ok(d);
    assert.notEqual(d!.action, 'proceed',
      `高价区（E=${(pError * harm).toFixed(0)}）绝不径行：实得 ${d!.action}`);
    // 升级定理：廉复核残余风险若仍高于问询成本 + 噪声带 ⇒ ask 资格成立 ⇒ 必问/必中止
    const eVerify = verifyCost + (1 - verifyPower) * pError * harm;
    if (eVerify > askCost + 0.05 * harm && pError * harm > askCost + 0.05 * harm) {
      assert.ok(d!.action === 'ask' || d!.action === 'abort',
        `残余风险（${eVerify.toFixed(0)}）> 问询（${askCost.toFixed(0)}）+噪声带 ⇒ 必问/中止：实得 ${d!.action}`);
    }
  }
});

test('PG-6 d: 对伤害单调 —— 干预等级只升不降', () => {
  const rank = { proceed: 0, verify: 1, ask: 2, abort: 3 } as const;
  let last = -1;
  for (let harm = 1; harm <= 2000; harm += 7) {
    const d = decideAsk(in0({ pError: 0.2, harmCost: harm }));
    assert.ok(d);
    const r = rank[d!.action];
    assert.ok(r >= last, `单调律破：harm=${harm} 动作降级 ${d!.action}`);
    last = r;
  }
  assert.ok(last === 2, `扫到 harm=2000 须升到 ask（abort=400 固定贵于 ask=20；实得 rank=${last}）`);
  // abort 便宜时梯子到顶
  let lastB = -1;
  for (let harm = 1; harm <= 2000; harm += 7) {
    const d = decideAsk(in0({ pError: 0.2, harmCost: harm, abortCost: 8 }));
    assert.ok(d);
    lastB = Math.max(lastB, rank[d!.action]);
  }
  assert.ok(lastB === 3, 'abort=8 便宜时梯子须到顶 abort');
});

test('PG-6 e: 边界免疫 + 确定性 + null 诚实', () => {
  // 垃圾入参 ⇒ null（消费方回退旧路径 —— 零回归律）
  const junk: unknown[] = [null, 42, 'x', {}, { pError: 'x' },
    { pError: 1.5, harmCost: 10, verifyCost: 1, askCost: 1, abortCost: 1 },
    { pError: 0.1, harmCost: -5, verifyCost: 1, askCost: 1, abortCost: 1 },
    { pError: 0.1, harmCost: 10, verifyCost: 1, askCost: 0, abortCost: 1 }];
  for (const j of junk) assert.equal(decideAsk(j as never), null, `垃圾 ⇒ null`);
  // 确定性
  const i = in0({ pError: 0.25, harmCost: 777 });
  assert.deepEqual(decideAsk(i), decideAsk(i));
  // verifyPower 域外拒绝
  assert.equal(decideAsk(in0({ verifyPower: 1.5 })), null);
  assert.equal(decideAsk(in0({ verifyPower: -0.1 })), null);
  // 决策报告形状：期望成本 + 各动作成本明细（审计面）
  const d = decideAsk(in0({ pError: 0.3, harmCost: 600 }))!;
  assert.ok(d.costs && typeof d.costs.proceed === 'number' && typeof d.costs.ask === 'number');
  assert.ok(d.margin > 0, '问询净胜须有正 margin（噪声带立法）');
});
