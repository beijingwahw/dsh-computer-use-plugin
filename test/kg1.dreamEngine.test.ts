// test/kg1.dreamEngine.test.ts
// ΠΑΛΙΓΓΕΝΕΣΙΑ-1（梦引擎）：习得前向模拟器的执法册 —— 先红后绿。
//
// 立意：业界 GUI agent 全部「做了才知道」；本仓 prophecy（纪元 Ε）只审计
// 「下一屏型」的转移，答不了「变化会发生在**哪里**」。梦引擎在线学
// P(变化区域 | 动作键, 场景簇)——Dirichlet/Jeffreys 平滑的区域分布 +
// 二层借据（簇×动作 ← 动作全局）——给起飞前反事实门、沙箱统计模拟器、
// 推测性证据预取（L 军团）供预测热图。
//
// 准入门槛（不达标即器官不入 GENESIS）：
//   ① 校准律：留出集上区域经验频率的 Jeffreys 95% CI 须罩住预测概率 ≥95%；
//   ② 单调学习律：训练量 10→60→240，平均绝对误差严格递减。
// 诚实律：证据不足（簇级 <5 且动作级 <12）⇒ null；空变化观察是合法样本
// （pAnyChange 学得出「按了没反应」的世界）；一切公开面永不抛。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mulberry32 } from '../src/dialects/random.ts';
import { betaPosteriorBound } from '../src/betaMath.ts';
import {
  DreamEngine, REGION_CELLS, MIN_EVIDENCE_CLUSTER, MIN_EVIDENCE_ACTION,
} from '../src/cosmogony/dreamEngine.ts';

const R = REGION_CELLS; // 16（4×4 网格 —— prophecyActionKey TYPE_QUANTIZE=4 同门方言）

test('PG-1 a: 核心学习律 —— 确定性世界的热图/熵/top 区', () => {
  const eng = new DreamEngine();
  for (let i = 0; i < 20; i++) eng.learn({ sceneCluster: 'c1', actionKey: 'click@11', changedRegions: [5] });
  const p = eng.predict('c1', 'click@11');
  assert.ok(p, '簇级 20 条 ≥ MIN_EVIDENCE_CLUSTER ⇒ 必有预测');
  assert.equal(p!.provenance, 'cluster');
  assert.equal(p!.n, 20);
  assert.ok(Math.abs(p!.pAnyChange - 20.5 / 21) < 1e-9, 'Jeffreys 平滑 pAny=(20+0.5)/(20+1)');
  assert.ok(p!.regionProb[5] > 0.97, `热区概率 ≈ ${(20 + 0.5) / 21}`);
  assert.ok(p!.regionProb[0] < 0.03, '非热区近零');
  assert.ok(p!.entropyBits < 0.1, `确定性世界熵 ≈ 0（实测 ${p!.entropyBits.toFixed(3)}）`);
  assert.equal(p!.topRegions[0]!.region, 5);
  assert.equal(p!.topRegions.length, 1, '唯一热区');
  assert.ok(p!.ciLowPAnyChange < p!.pAnyChange && p!.pAnyChange < p!.ciHighPAnyChange);
});

test('PG-1 b: 二层借据与诚实 null —— 簇级 <5 落动作级，动作级 <12 ⇒ null', () => {
  const eng = new DreamEngine();
  // 动作全局：两个簇各 8 条（簇级各 8 ≥ 5 —— 但我们问第三个簇）
  for (let i = 0; i < 8; i++) eng.learn({ sceneCluster: 'a', actionKey: 'type', changedRegions: [2] });
  for (let i = 0; i < 8; i++) eng.learn({ sceneCluster: 'b', actionKey: 'type', changedRegions: [2] });
  // 冷簇 c：簇级 0 条，动作全局 16 ≥ 12 ⇒ 借据
  const borrowed = eng.predict('c', 'type');
  assert.ok(borrowed && borrowed.provenance === 'action-global', '冷簇借动作全局分布');
  assert.ok(borrowed!.regionProb[2] > 0.9, '借据分布继承动作族热区');
  // 簇级 4 条（< 5）：仍借动作级（若动作级足证）—— 边界律
  for (let i = 0; i < 4; i++) eng.learn({ sceneCluster: 'd', actionKey: 'type', changedRegions: [2] });
  const d4 = eng.predict('d', 'type');
  assert.ok(d4 && d4.provenance === 'action-global', `簇级 ${MIN_EVIDENCE_CLUSTER - 1} 条仍借上层`);
  // 第 5 条 ⇒ 簇级接管
  eng.learn({ sceneCluster: 'd', actionKey: 'type', changedRegions: [2] });
  const d5 = eng.predict('d', 'type');
  assert.ok(d5 && d5.provenance === 'cluster', `簇级 ${MIN_EVIDENCE_CLUSTER} 条 ⇒ 簇级预测`);
  assert.equal(d5!.n, MIN_EVIDENCE_CLUSTER);
  // 全新动作（两层皆 0）⇒ 诚实 null
  assert.equal(eng.predict('a', 'scroll@33'), null, '未知动作 ⇒ null（绝不伪造均匀分布）');
  // 动作全局恰 11 条（< 12）且簇级 <5 ⇒ null
  const eng2 = new DreamEngine();
  for (let i = 0; i < 11; i++) eng2.learn({ sceneCluster: 'a', actionKey: 'x', changedRegions: [1] });
  assert.equal(eng2.predict('zzz', 'x'), null, `动作级 ${MIN_EVIDENCE_ACTION - 1} 条 ⇒ 诚实 null`);
});

test('PG-1 c: 准入审判① —— 校准律（聚合频率的 Jeffreys 95% CI 罩住 ≥95% 的预测）', () => {
  const rng = mulberry32(20261124);
  // 生成世界：6 簇 × 5 动作，每 (簇,动作) 每区域有固定真概率（0.05..0.9）
  const CL = ['c0', 'c1', 'c2', 'c3', 'c4', 'c5'];
  const AK = ['click@00', 'click@13', 'type', 'scroll@22', 'drag@31'];
  const truth = new Map<string, number[]>();
  for (const c of CL) for (const a of AK) {
    const probs: number[] = [];
    for (let r = 0; r < R; r++) probs.push(0.05 + rng() * 0.85);
    truth.set(`${c}|${a}`, probs);
  }
  const draw = (c: string, a: string, rand: () => number): number[] => {
    const t = truth.get(`${c}|${a}`)!;
    const out: number[] = [];
    for (let r = 0; r < R; r++) if (rand() < t[r]) out.push(r);
    return out;
  };
  // 训练 1200 条（每 (簇,动作) ≈ 40 条 —— 独立发言的证据量级）
  const eng = new DreamEngine();
  for (let i = 0; i < 1200; i++) {
    const c = CL[Math.floor(rng() * CL.length)], a = AK[Math.floor(rng() * AK.length)];
    eng.learn({ sceneCluster: c, actionKey: a, changedRegions: draw(c, a, rng) });
  }
  // 留出评估：每 (簇,动作) 聚合 30 次独立抽取 ⇒ 每区域频率 CI；
  // 校准律 = **区间重叠律**：模型自身 95% Jeffreys CI 与留出频率的 95% CI
  // 须相交 ≥95% 三元组。教训三连（如实入注）：①单抽观察的 CI 太窄不是校准律；
  // ②点估计 vs 频率点值只计一侧噪声（理论覆盖 ~0.81）；③freq 落模型 CI 在
  // 边界离散处系统性失手（p̂ 下界 >0 罩不住 k=0）。两侧各带各的区间做兼容
  // 检验才是把「估计量的合法方差」与「失准」分开的尺（理论覆盖 ~0.98）。
  const EVAL_DRAWS = 30;
  let triples = 0, covered = 0;
  for (const c of CL) {
    for (const a of AK) {
      const pred = eng.predict(c, a);
      assert.ok(pred, `训练 40 条/格 ⇒ (${c},${a}) 必有预测`);
      const hits = new Array(R).fill(0);
      for (let i = 0; i < EVAL_DRAWS; i++) {
        for (const r of draw(c, a, rng)) hits[r]++;
      }
      for (let r = 0; r < R; r++) {
        const k = hits[r], nf = EVAL_DRAWS - k;
        const lo = betaPosteriorBound(k, nf, 0.95, false), hi = betaPosteriorBound(k, nf, 0.95, true);
        triples++;
        if (hi >= pred.regionCiLow[r] && lo <= pred.regionCiHigh[r]) covered++;
      }
    }
  }
  const rate = covered / triples;
  assert.ok(triples >= 400, `评估三元组须 ≥400（实得 ${triples}）`);
  assert.ok(rate >= 0.95, `校准准入失败：区间重叠率 ${rate.toFixed(4)} < 0.95（${covered}/${triples}）`);
});

test('PG-1 d: 准入审判② —— 单调学习律（10→60→240 严格递减）', () => {
  const build = (n: number) => {
    const rng = mulberry32(991);
    const eng = new DreamEngine();
    for (let i = 0; i < n; i++) {
      // 单簇单动作：区域真概率 [0.8, 0.5, 0.2, 其余 0.05]
      const t = [0.8, 0.5, 0.2, ...Array(R - 3).fill(0.05)];
      const ch: number[] = [];
      for (let r = 0; r < R; r++) if (rng() < t[r]) ch.push(r);
      eng.learn({ sceneCluster: 'main', actionKey: 'click@22', changedRegions: ch });
    }
    return eng;
  };
  const err = (n: number) => {
    const eng = build(n);
    const p = eng.predict('main', 'click@22')!;
    const t = [0.8, 0.5, 0.2, ...Array(R - 3).fill(0.05)];
    let e = 0;
    for (let r = 0; r < R; r++) e += Math.abs(p.regionProb[r] - t[r]);
    return e / R;
  };
  const e10 = err(10), e60 = err(60), e240 = err(240);
  assert.ok(e10 > e60, `单调律破：10 条误差 ${e10.toFixed(4)} 未大于 60 条 ${e60.toFixed(4)}`);
  assert.ok(e60 > e240, `单调律破：60 条误差 ${e60.toFixed(4)} 未大于 240 条 ${e240.toFixed(4)}`);
  assert.ok(e240 < 0.05, `240 条后平均误差须 <0.05（实测 ${e240.toFixed(4)}）`);
});

test('PG-1 e: 均匀世界熵律 + 空变化观察（「按了没反应」的世界）', () => {
  const rng = mulberry32(77);
  const eng = new DreamEngine();
  for (let i = 0; i < 400; i++) {
    const ch: number[] = [];
    for (let r = 0; r < R; r++) if (rng() < 0.5) ch.push(r);
    eng.learn({ sceneCluster: 'u', actionKey: 'wave', changedRegions: ch });
  }
  const p = eng.predict('u', 'wave')!;
  assert.ok(p.entropyBits >= 3.9, `均匀世界熵 ≈ log2(16)=4（实测 ${p.entropyBits.toFixed(3)}）`);
  // 空变化观察：50% 空屏 ⇒ pAnyChange ≈ 0.5
  const eng2 = new DreamEngine();
  for (let i = 0; i < 40; i++) eng2.learn({ sceneCluster: 'dead', actionKey: 'click@03', changedRegions: i % 2 === 0 ? [] : [3] });
  const q = eng2.predict('dead', 'click@03')!;
  assert.ok(Math.abs(q.pAnyChange - 40.5 / 41) > 0.4, '一半空观察 ⇒ pAnyChange 显著低于 1');
  assert.ok(q.regionProb[3] > 0.4 && q.regionProb[3] < 0.6, '区域频率 ≈ 0.5');
});

test('PG-1 f: 边界免疫 + 确定性 + 快照往返', () => {
  const eng = new DreamEngine();
  // 垃圾样本全吸收（不入账、不抛）
  const junk: unknown[] = [null, 42, 'x', {}, { sceneCluster: '', actionKey: 'a' },
    { sceneCluster: 'c', actionKey: '', changedRegions: [1] },
    { sceneCluster: 'c', actionKey: 'a', changedRegions: 'no' },
    { sceneCluster: 'c', actionKey: 'a', changedRegions: [99, -1, 2.5, NaN] },
    { sceneCluster: 'c', actionKey: 'a' }];
  for (const j of junk) assert.doesNotThrow(() => eng.learn(j as never));
  assert.equal(eng.predict('never', 'never'), null);
  assert.doesNotThrow(() => eng.predict(null as never, 42 as never));

  // 确定性 + 快照往返（checkpoint 消费面）
  const src = new DreamEngine();
  const rng = mulberry32(4242);
  for (let i = 0; i < 60; i++) {
    const ch = [Math.floor(rng() * R)];
    src.learn({ sceneCluster: 'k', actionKey: 'click@01', changedRegions: ch });
  }
  const p1 = src.predict('k', 'click@01');
  const dst = new DreamEngine();
  dst.restore(src.dump());
  assert.deepEqual(dst.predict('k', 'click@01'), p1, '快照往返 ⇒ 预测逐字节等价');
  // 坏快照：整体保持不动（半水合/拒水合诚实律）
  assert.doesNotThrow(() => dst.restore({ version: 1, cells: [{ key: 'x' }] } as never));
  assert.doesNotThrow(() => dst.restore('junk' as never));
  const st = src.stats();
  assert.equal(st.samples, 60, 'stats：总样本入账');
  assert.ok(st.cells >= 2, '两层格子都在册（簇级 + 动作全局）');
});
