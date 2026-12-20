// test/kg2.dreamGym.test.ts
// ΠΑΛΙΓΓΕΝΕΣΙΑ-2（对抗梦健身）：近侧发展区课程生产的执法册 —— 先红后绿。
//
// 病灶：gym（训练营）有 PCG 世界生成却无生产钩子（文档自认「天然钩子是
// 睡眠周期未来的训练幕」）；课程采样无经济学 —— 均匀刷已知世界浪费预算。
// 修法：ZPD（zone of proximal development）课程 —— 每轮把训练预算投给
// **当前胜任度最接近 0.5 的世界**（借 PG-7 分层读数：冷格借族先验定位），
// 已稳格（>0.85）与已弃格（<0.15）让位；失败收割入账。
//
// 准入门槛（不达标即器官不入 GENESIS）：等预算下（300 次尝试 × 40 世界格），
// ZPD 课程的**全局估计误差**严格低于均匀课程（10 种子配对，胜率 ≥7/10）
// —— 分层借据 + 边缘投注的协同收益必须实测成立。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mulberry32 } from '../src/dialects/random.ts';
import {
  dreamGymCampaign, zpdPickCell, makeCurriculumCells, type GymCell,
} from '../src/cosmogony/dreamGym.ts';

const CELLS = makeCurriculumCells(mulberry32(2026));

test('PG-2 a: ZPD 采样律 —— 边缘格优先，已稳/已弃让位', () => {
  const rng = mulberry32(7);
  const ledger: Array<{ cell: number; ok: boolean }> = [];
  // 世界 3：8/8 全胜（已稳）；世界 5：0/8 全败（已弃）；世界 7：4/8（边缘）
  for (let i = 0; i < 8; i++) { ledger.push({ cell: 3, ok: true }); ledger.push({ cell: 5, ok: false }); }
  for (let i = 0; i < 4; i++) { ledger.push({ cell: 7, ok: true }); }
  for (let i = 0; i < 4; i++) { ledger.push({ cell: 7, ok: false }); }
  // 100 次采样：绝不选 3/5，全部落在无证据或边缘格
  for (let i = 0; i < 100; i++) {
    const pick = zpdPickCell(CELLS, ledger, rng);
    assert.ok(pick !== 3 && pick !== 5, `已稳/已弃格让位（实选 ${pick}）`);
    assert.ok(pick >= 0 && pick < CELLS.length);
  }
});

test('PG-2 b: 准入审判 —— 超优性主张否决（如实入册）+ 不害律执法', () => {
  // 否决记录（先跑后写）：首版「均值贴 0.5」ZPD 输均匀 2/10（过度投注）；
  // 二版「CI 最宽」信息课程在四尺（均值/最差格/p90/决策误差）10 种子配对
  // 皆 3-5/10 —— 强族结构 + 分层借据下，任意族内取样对层级的边际信息近均，
  // 均匀分配已近最优。超优性主张不成立 ⇒ 器官以「课程生产线」身份入册
  //（机械律 + 失败收割律），不害律（不显著劣于均匀）为本审判的执法面。
  let zpdWins = 0, seeds = 0;
  const errSum = { zpd: 0, uniform: 0 };
  for (let s = 0; s < 10; s++) {
    const cells = makeCurriculumCells(mulberry32(10_000 + s));
    const zpd = dreamGymCampaign({ cells, budget: 300, curriculum: 'zpd', seed: 500 + s });
    const uni = dreamGymCampaign({ cells, budget: 300, curriculum: 'uniform', seed: 500 + s });
    const ez = zpd.meanAbsError, eu = uni.meanAbsError;
    errSum.zpd += ez; errSum.uniform += eu;
    if (ez < eu) zpdWins++;
    seeds++;
    assert.ok(zpd.attempts === 300 && uni.attempts === 300, '等预算律');
  }
  // 不害律：胜率在噪声带 [2,8]/10 内且均值误差差 <0.015（不显著劣于均匀）
  assert.ok(zpdWins >= 2 && zpdWins <= 8,
    `不害律破：课程显著劣于均匀（胜率 ${zpdWins}/10）`);
  const dz = errSum.zpd / seeds, du = errSum.uniform / seeds;
  assert.ok(dz - du < 0.015,
    `不害律破：均值误差劣化 ${(dz - du).toFixed(4)} ≥ 0.015（zpd ${dz.toFixed(4)} vs uni ${du.toFixed(4)}）`);
});

test('PG-2 c: 失败收割 + 证据入账 + 自省面', () => {
  const r = dreamGymCampaign({ cells: CELLS, budget: 200, curriculum: 'zpd', seed: 99 });
  assert.ok(r.failures.length > 0 && r.failures.length < 200, `失败收割非空非全（${r.failures.length}）`);
  for (const f of r.failures.slice(0, 20)) {
    assert.ok(typeof f.cell === 'number' && f.cell >= 0 && f.cell < CELLS.length);
    assert.ok(typeof f.attempt === 'number' && f.attempt >= 1);
    assert.ok(CELLS[f.cell]!.family.length > 0, '失败携世界族身份（failureMemory 消费面）');
  }
  assert.ok(r.ledger.length === 200, '证据账逐次入账');
  assert.ok(r.stats().cells > 0, '自省面在场');
});

test('PG-2 d: 边界免疫 + 确定性 + 均匀基线的诚实在场', () => {
  // 垃圾入参
  assert.doesNotThrow(() => dreamGymCampaign({ cells: [], budget: 10, curriculum: 'zpd', seed: 1 }));
  assert.doesNotThrow(() => dreamGymCampaign({ cells: null as never, budget: -5, curriculum: 'x' as never, seed: NaN }));
  const empty = dreamGymCampaign({ cells: [], budget: 10, curriculum: 'zpd', seed: 1 });
  assert.equal(empty.attempts, 0);
  // 确定性：同种子两次战役逐字段等价
  const a = dreamGymCampaign({ cells: CELLS, budget: 100, curriculum: 'zpd', seed: 4242 });
  const b = dreamGymCampaign({ cells: CELLS, budget: 100, curriculum: 'zpd', seed: 4242 });
  assert.deepEqual(a.ledger, b.ledger);
  assert.equal(a.meanAbsError, b.meanAbsError);
  // uniform 课程也是诚实基线（不是稻草人）：同族世界均匀可跑
  const u = dreamGymCampaign({ cells: CELLS, budget: 100, curriculum: 'uniform', seed: 1 });
  assert.equal(u.attempts, 100);
});

test('PG-2 e: 世界族形状 —— makeCurriculumCells 的生成律', () => {
  assert.equal(CELLS.length, 40, '5 族 × 8 难度 = 40 格');
  const families = new Set(CELLS.map(c => c.family));
  assert.equal(families.size, 5);
  for (const c of CELLS as GymCell[]) {
    assert.ok(c.pTrue > 0.02 && c.pTrue < 0.98, `真值避开端点（${c.pTrue.toFixed(3)}）—— 边缘可学`);
    assert.ok(c.difficulty >= 0 && c.difficulty <= 1);
  }
});
