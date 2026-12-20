// test/kg7.hierSelfModel.test.ts
// ΠΑΛΙΓΓΕΝΕΣΙΑ-7（分层自模型）：三层经验贝叶斯收缩的执法册 —— 先红后绿。
//
// 病灶（纪元 Ι 遗留）：SelfModel 是扁平 Beta —— 每格独立记账，冷启动格
// （新场景 × 旧动作 / 旧场景 × 新动作）诚实返回 null，已知动作的全局胜率、
// 已知场景的族群胜率全部在场却**借不出来**；小样本格的 Laplace 均值方差大。
//
// 修法（PG-7）：β-二项部分池化 —— 叶（动作×场景）借据于动作轴父（同动作
// 全场景）与场景轴父（同场景全动作），两父再各借据于全局；借据权重按父级
// **叶外证据量**分权（κ=8 总强度），估计 = (s + Σwᵢ·mᵢ)/(n+κ)。可信区间用
// 有效后验 Beta(α=est·nEff, β=(1−est)·nEff) 的精确分位（regularizedBeta
// 二分），借据 ⇒ 带宽 CI，诚实标 provenance（own/borrowed）。
//
// 准入门槛（不达标即器官不入 GENESIS）：
//   ① 留出集 MSE 严格低于扁平 Laplace（同种子配对审判）；
//   ② 95% 名义区间覆盖率 ≥0.90（正态近似欠覆盖的诚实护栏，实测数入册）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mulberry32 } from '../src/dialects/random.ts';
import { SelfModel, sceneBucketFromFingerprint } from '../src/selfmodel/index.ts';
import {
  hierCompetenceFromCells, hierCompetence, hierAdviseConfidence,
  HIER_KAPPA, type HierCompetenceReport,
} from '../src/cosmogony/hierSelfModel.ts';

/** 合成快照行（SelfModelSnapshot['cells'] 方言，zero-时基 —— 纯函数不触时钟） */
type Row = { key: string; s: number; f: number; lastTs: number };
const row = (key: string, s: number, f: number): Row => ({ key, s, f, lastTs: 0 });

test('PG-7 a: 三层收缩核心 —— 借据定律与配比代数', () => {
  // 语料：click 族强（17/20）、aaa 场景族中庸（10/20）、全局 18/30
  const cells: Row[] = [
    row('click|aaa', 9, 1),
    row('click|bbb', 8, 2),
    row('type|aaa', 1, 9),
  ];

  // ① 叶有据：估计严格夹在叶原始 Laplace 与父级之间，provenance=own
  const own = hierCompetenceFromCells(cells, { actionKind: 'click', sceneBucket: 'aaa' });
  assert.ok(own, '叶有据 ⇒ 必有报告');
  assert.equal(own!.provenance, 'own');
  assert.equal(own!.n, 10);
  assert.equal(own!.nEff, 10 + HIER_KAPPA, '有效证据量 = n + κ（配比代数立法）');
  const leafRaw = (9 + 1) / (10 + 2); // 扁平 Laplace 0.8333
  const mA = (17 + 1) / (20 + 2);     // 动作轴父 0.8182
  assert.ok(own!.mean < leafRaw, `收缩必须低于叶原始 (${own!.mean} < ${leafRaw})`);
  assert.ok(own!.mean > Math.min(mA, 0.5) - 1e-9, '收缩不得跌破最弱父级');
  assert.ok(own!.ciLow < own!.mean && own!.mean < own!.ciHigh, '均值必在区间内');
  assert.ok(own!.ciLow >= 0 && own!.ciHigh <= 1, '区间夹 [0,1]');

  // ② 冷叶（新场景 × 旧动作）：借据动作轴父 —— provenance=borrowed、带宽 CI
  const borrowed = hierCompetenceFromCells(cells, { actionKind: 'click', sceneBucket: 'ccc' });
  assert.ok(borrowed, '动作族在场 ⇒ 冷叶可借');
  assert.equal(borrowed!.provenance, 'borrowed');
  assert.equal(borrowed!.n, 0);
  const mA2 = (17 + 1) / (20 + 2), mG = (18 + 1) / (30 + 2);
  assert.ok(borrowed!.mean > Math.min(mA2, mG) - 1e-9 && borrowed!.mean < Math.max(mA2, mG) + 1e-9,
    `冷叶估计必在在场父级张成的区间内 (${borrowed!.mean})`);
  assert.ok(borrowed!.ciHigh - borrowed!.ciLow > own!.ciHigh - own!.ciLow,
    '借据 ⇒ CI 必须更宽（诚实的不确定度）');

  // ③ 全库无据（总冷启动）⇒ null —— 诚实律：无中生有的先验即伪造
  assert.equal(hierCompetenceFromCells([], { actionKind: 'click', sceneBucket: 'aaa' }), null);
  assert.equal(hierCompetenceFromCells([], { actionKind: 'click' }), null);

  // ④ 单轴叶（无场景桶）也能借动作轴父（同族单轴 + 双轴行同库共存）
  const solo = hierCompetenceFromCells([row('click', 5, 5), row('click|aaa', 9, 1)],
    { actionKind: 'click', sceneBucket: 'bbb' });
  assert.ok(solo && solo.provenance === 'borrowed', '无桶场景冷叶借单轴族');
});

test('PG-7 b: 准入审判① —— 留出集 MSE 严格低于扁平 Laplace（同种子配对）', () => {
  // 层级生成世界：全局基 0.55 + 动作潜能偏移 + 场景效应半权 —— 正是 PG-7
  // 立法所假设的世界形状（若世界真扁平，借据无效，器官该死 —— 本审判即试金石）
  const rng = mulberry32(20261123);
  const KINDS = 24, SCENES = 40;
  const aOff: number[] = [], sEff: number[] = [];
  for (let k = 0; k < KINDS; k++) aOff.push((rng() - 0.5) * 0.7);            // 动作潜能 ±0.35
  for (let b = 0; b < SCENES; b++) sEff.push((rng() - 0.5) * 0.36);          // 场景效应 ±0.18
  const truthP = (k: number, b: number) =>
    Math.min(0.98, Math.max(0.02, 0.55 + aOff[k] + 0.5 * sEff[b]));

  // 全库生成：每格 n ∈ 1..6 的小样本（小样本正是收缩的主场）
  const cells: Row[] = [];
  const held: Array<{ k: number; b: number; bucket: string }> = [];
  for (let k = 0; k < KINDS; k++) {
    for (let b = 0; b < SCENES; b++) {
      const n = 1 + Math.floor(rng() * 6);
      let s = 0;
      for (let i = 0; i < n; i++) if (rng() < truthP(k, b)) s++;
      cells.push(row(`k${k}|b${b.toString(16).padStart(2, '0')}`, s, n - s));
      if (rng() < 0.35) held.push({ k, b, bucket: `b${b.toString(16).padStart(2, '0')}` });
    }
  }
  assert.ok(held.length >= 200, `留出集须 ≥200 格（实得 ${held.length}）`);

  // 配对审判：同一格，扁平 Laplace（仅本格数据）vs PG-7 收缩（全库借据），
  // 真值 = 该格生成参数（未来无穷试验的极限 —— 判 MSE 对「预测未来」的语义）
  let mseFlat = 0, mseHier = 0, hierWins = 0;
  for (const h of held) {
    const key = `k${h.k}|${h.bucket}`;
    const r = cells.find(c => c.key === key)!;
    const pTrue = truthP(h.k, h.b);
    const flat = (r.s + 1) / (r.s + r.f + 2);
    const hier = hierCompetenceFromCells(cells, { actionKind: `k${h.k}`, sceneBucket: h.bucket })!;
    assert.ok(hier, `留出格 ${key} 必有报告`);
    mseFlat += (flat - pTrue) ** 2;
    mseHier += (hier.mean - pTrue) ** 2;
    if ((hier.mean - pTrue) ** 2 < (flat - pTrue) ** 2) hierWins++;
  }
  mseFlat /= held.length; mseHier /= held.length;
  // 准入门槛：严格更低（不是打平）—— 且逐格胜率过半（不是靠少数格拉均值）
  assert.ok(mseHier < mseFlat,
    `MSE 准入失败：hier=${mseHier.toFixed(5)} flat=${mseFlat.toFixed(5)}`);
  assert.ok(hierWins > held.length / 2, `逐格胜率须过半（${hierWins}/${held.length}）`);
});

test('PG-7 c: 准入审判② —— 95% 名义区间覆盖率 ≥0.90（诚实护栏）', () => {
  const rng = mulberry32(7331);
  const KINDS = 20, SCENES = 30;
  const aOff: number[] = [], sEff: number[] = [];
  for (let k = 0; k < KINDS; k++) aOff.push((rng() - 0.5) * 0.7);
  for (let b = 0; b < SCENES; b++) sEff.push((rng() - 0.5) * 0.36);
  const truthP = (k: number, b: number) =>
    Math.min(0.98, Math.max(0.02, 0.55 + aOff[k] + 0.5 * sEff[b]));
  const cells: Row[] = [];
  const probes: Array<{ k: number; b: number; bucket: string }> = [];
  for (let k = 0; k < KINDS; k++) {
    for (let b = 0; b < SCENES; b++) {
      const n = 1 + Math.floor(rng() * 6);
      let s = 0;
      for (let i = 0; i < n; i++) if (rng() < truthP(k, b)) s++;
      cells.push(row(`k${k}|b${b.toString(16).padStart(2, '0')}`, s, n - s));
      if (rng() < 0.7) probes.push({ k, b, bucket: `b${b.toString(16).padStart(2, '0')}` });
    }
  }
  let covered = 0;
  for (const p of probes) {
    const rep = hierCompetenceFromCells(cells, { actionKind: `k${p.k}`, sceneBucket: p.bucket })!;
    const t = truthP(p.k, p.b);
    if (t >= rep.ciLow && t <= rep.ciHigh) covered++;
  }
  const cov = covered / probes.length;
  assert.ok(cov >= 0.90,
    `覆盖率准入失败：${cov.toFixed(3)} < 0.90（${covered}/${probes.length}）`);
});

test('PG-7 d: 边界免疫 + 确定性 + SelfModel 实例整合 + 零回归律', () => {
  // ① 垃圾入参永不抛（运行层铁律，与 selfmodel 同门）
  const junk: unknown[] = [null, undefined, 42, 'x', {}, { key: 1 }, [[]], NaN];
  for (const j of junk) {
    assert.doesNotThrow(() => { hierCompetenceFromCells(j as never, { actionKind: 'click' }); });
    assert.doesNotThrow(() => { hierCompetenceFromCells([row('a', 1, 0)], j as never); });
  }
  assert.equal(hierCompetenceFromCells([row('a', 1, 0)], { actionKind: '' }), null, '空动作类 ⇒ null');

  // ② 确定性：同库同格 ⇒ 逐字节同报告（纯函数，无钟无随机）
  const cells = [row('click|aaa', 9, 1), row('click|bbb', 8, 2), row('type|aaa', 1, 9)];
  const r1 = hierCompetenceFromCells(cells, { actionKind: 'click', sceneBucket: 'aaa' });
  const r2 = hierCompetenceFromCells(cells, { actionKind: 'click', sceneBucket: 'aaa' });
  assert.deepEqual(r1, r2);

  // ③ SelfModel 实例整合：真实账本（dump）→ 分层读数；闸门面（指纹入、桶化在内）
  // 桶用合法 6 位十六进制方言（纪元 Ι cellKey 执法 —— 非法桶会降级单轴）
  const model = new SelfModel();
  model.configure({ now: () => 1000 });
  for (let i = 0; i < 12; i++) model.recordOutcome({ actionKind: 'click', sceneBucket: 'a0a0a0' }, i < 11);
  for (let i = 0; i < 8; i++) model.recordOutcome({ actionKind: 'click', sceneBucket: 'b0b0b0' }, i < 5);
  const viaModel = hierCompetence(model, { actionKind: 'click', sceneBucket: 'a0a0a0' });
  assert.ok(viaModel && viaModel.provenance === 'own' && viaModel.n === 12);
  const advice = hierAdviseConfidence(model, 'click', '0101'.repeat(16));
  assert.ok(advice, '闸门面：64 位 dhash 指纹 → 桶化 → 分层置信');
  assert.ok(advice!.confidence > 0 && advice!.confidence < 1);
  const adviceCold = hierAdviseConfidence(model, 'never_seen_kind', null);
  assert.ok(adviceCold && adviceCold.provenance === 'borrowed', '新动作借全局/场景父');
  assert.equal(hierAdviseConfidence(new SelfModel(), 'click', null), null, '空账本 ⇒ null（总冷启动诚实）');
  assert.ok(sceneBucketFromFingerprint('0101'.repeat(16)), '方言前提自检：64 位位串可桶化');

  // ④ 零回归律：PG-7 不改扁平面 —— selfModel.adviseConfidence 语义逐字节旧律
  const flatAdvice = model.adviseConfidence('click', 'a0a0a0');
  assert.ok(flatAdvice, '12 条证据 ≥ minEvidence(8) ⇒ 扁平面照常出声');
  assert.equal(flatAdvice!.confidence, 12 / 14, '扁平面均值 = (s+1)/(n+2)，与纪元 Ι 逐字节同');
  const flatCold = model.adviseConfidence('type', null);
  assert.equal(flatCold, null, '扁平面对 0 证据格恒 null —— PG-7 不触碰该律');
});

test('PG-7 e: 报告形状立法 —— provenance/区间/有效证据量的不变式族', () => {
  const cells = [row('click|aaa', 9, 1), row('click|bbb', 8, 2), row('type|aaa', 1, 9),
    row('drag|ccc', 3, 3)];
  const seen = new Set<string>();
  for (const kind of ['click', 'type', 'drag', 'cold']) {
    for (const bucket of ['aaa', 'bbb', 'ccc', 'ddd']) {
      const rep = hierCompetenceFromCells(cells, { actionKind: kind, sceneBucket: bucket });
      if (rep === null) continue;
      seen.add(kind + bucket);
      const inv: HierCompetenceReport = rep;
      assert.ok(inv.mean > 0 && inv.mean < 1, '均值严格开区间（Laplace 平滑 ⇒ 无 0/1 端点）');
      assert.ok(inv.ciLow <= inv.mean && inv.mean <= inv.ciHigh);
      assert.ok(inv.nEff >= HIER_KAPPA, '有效证据量 ≥ κ（借据底座）');
      assert.ok(inv.nEff === inv.n + HIER_KAPPA);
      assert.equal(inv.ciLow >= 0 && inv.ciHigh <= 1, true);
    }
  }
  assert.ok(seen.size >= 12, `全景读数面覆盖足够（${seen.size} 格）`);
});
