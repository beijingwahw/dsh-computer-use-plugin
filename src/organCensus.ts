// src/organCensus.ts
// U 纪元（U-4 自省层）：器官册 —— 51 件数学器官的运行时 census
// （融合注：远程 Δ infra 簇立法时 33 件；本地 Ω/Ψ/Φ 扩编至 51 件）。
//
// 立法：每件器官登记（名 / 层 / 数学根基 / 自检 λ）。quality_checkup 的
// 自省段逐件点名自检 —— 器官不健康（自检 false）即 AMBER。genesis 的
// "premature-impl" 规则至此有了对称面：impl 后的 **operational census**。
//
// 纪元 Δ（infra 簇）双修：
//   1. 自检去装饰化 —— 确有环境依赖的器官挂真探针（只读探测，绝不铸造
//      网络请求/子进程）；纯数学器官如实标注 `static: true`：λ 演算纯函数
//      没有可探测的环境面，自检恒真是诚实而非装饰。
//   2. hedge-actor 描述纠偏 —— 乘性权重已在 V 纪元审判日被推翻，现实是
//      通道成功率 EMA 仲裁（见 orchestrator.ts 的 channelEma/EMA_ALPHA）。
import { createRequire } from 'node:module';

import { noiseCalibrator } from './noiseCalibrator';
import { autonomicRoster } from './autonomic';
import { actionDynamics } from './actionDynamics';
import { limbic } from './arousal';
// ΑΚΜΗ 纪元：已证事实账 + 否定辖域（纯函数器官，无环装载）
import {
  recordVerifiedFact, lookupVerifiedFact, VERIFIED_FACT_TTL_MS,
} from './verifiedFacts';
import { negationScopedDanger } from './negationScope';
import { matchesDangerPatterns, DEFAULT_DANGER_PATTERNS } from './riskGate';
// Ψ 纪元（Ψ-3）：器官装载面 —— census 的完整语义包含「器官已在册」本身。
// 引入器官模块 = 触发它们的自主神经注册（副作用即契约）；下列模块均不
// 反向依赖 census/doctor（无环已验），census 因此成为最小完整装载点。
//
// 融合注（Ψ-3 × lint:cycle 断桥）：guards/index 曾列于此装载面，但它经
// auditGuard → tools/index → observabilityTools → organCensus 反向依赖 census，
// 构成全 value 边闭环（运行时循环依赖 —— cycle_lint 红）。故移出装载面：
// popup-sense 器官在生产由 index.ts 挂载守卫时注册、在测试由 Ψ-3 点名册显式
// import guards/index 注册（epochPsi.test.ts 直接引入，不依赖 census 装载它）。
// census 仍装载其余 16 个器官模块（roster ≥ 10，autonomicRegistryHealthy 恒绿），
// 册面 51 件静态器官与 U-4 消费律（observabilityTools → census）均不受影响。
import './swarm';
import './telemetry';
import './contextManager';
import './uiMemory';
import './probeMemory';
import './journal';
import './visualDiff';
import './skillLibrary';
import './failureMemory';
import './subAgent';
import './quantumSense';
import './focusTracker';
import './oscillationTracker';
import './motorTiming';
// Φ 纪元（Φ-1/Φ-2）：前额叶与边缘系统的自主神经注册同样经装载点生效
import './actionDynamics';
import './arousal';

// Δ/M1 纪元（实-6 首批）：自检真探针的数学单源 import（全部无环已验 ——
// 这些模块均不反向依赖 census/doctor）。语义抽检原则：每件器官用一条
// 已知恒等式/合成输入做廉价验证 —— 自检不是重跑器官，是抽问器官。
import { mmrRoot, mmrInclusionProof, mmrVerify, mmrDeterministic } from './proof';
import { hammingDistance, similarity, hexToBits } from './perceptualHash';
import { approximateSubstring, fuzzyIncludes, confusionSubCost, ocrFuzzyIncludes } from './fuzzy';
import { regularizedBeta } from './betaMath';
import { cohensH } from './knowledge/metrics';
import { focusTracker } from './focusTracker';
import { nmsElements, type UIElement } from './uiExtractor';
import { trackElements, resetElementTracker } from './elementTracker';
import { ltlG, violationsOf, mineTraceProperties } from './ltlf';
import { actorChannelWeights } from './orchestrator';
import { motorTiming } from './motorTiming';
import { calibrateNcdThreshold } from './calibration';
import { spatialDisplacement } from './visualDiff';

function mmrProofHealthy(): boolean {
  try {
    const leaves = ['alpha', 'beta', 'gamma', 'delta'];
    const root = mmrRoot(leaves);
    const proof = mmrInclusionProof(leaves, 2);
    return !!proof && mmrVerify(proof, root) && mmrDeterministic(leaves, leaves);
  } catch { return false; }
}

function perceptualHashHealthy(): boolean {
  try {
    // 融合注：ΝΩ-24 域检后 hexToBits 恰 16 hex 才展开（非法 null）——
    // 夹具随域检迁移到 16-hex；E1 反相律下全 0 hex ⇔ 全 1 位串，距离仍 64。
    const a = hexToBits('f0f0f0f0f0f0f0f0');
    if (a === null) return false;
    return hammingDistance(a, a) === 0 && similarity(a, a) === 1
      && hammingDistance(hexToBits('0000000000000000')!, hexToBits('ffffffffffffffff')!) === 64;
  } catch { return false; }
}

function fuzzySubstringHealthy(): boolean {
  try {
    const exact = approximateSubstring('abc', 'xxabcyy');
    return exact?.distance === 0 && fuzzyIncludes('sitten', 'kitten');
  } catch { return false; }
}

function ocrConfusionHealthy(): boolean {
  try {
    return confusionSubCost('0', 'o') === 0.25 && confusionSubCost('己', '已') === 0.25
      && ocrFuzzyIncludes('确定', '确宝') === false;
  } catch { return false; }
}

function betaBreakerHealthy(): boolean {
  try { return Math.abs(regularizedBeta(0.5, 0.5, 0.5) - 0.5) < 1e-9; } catch { return false; }
}

function effectSizeHealthy(): boolean {
  try {
    const h = cohensH(0.5, 0.9);
    return h !== null && Number.isFinite(h) && Math.abs(h) > 0.5; // 带符号：|2·(asin√0.9 − asin√0.5)| ≈ 0.93
  } catch { return false; }
}

function focusVelocityHealthy(): boolean {
  try {
    const p = focusTracker.predicted();
    return Number.isFinite(p.x) && Number.isFinite(p.y);
  } catch { return false; }
}

function nmsHealthy(): boolean {
  try {
    const mk = (id: number): UIElement => ({ id, name: 'x', role: 'button', rect: { x: 10, y: 10, width: 20, height: 8 } });
    return nmsElements([mk(1), mk(2)]).length === 1;
  } catch { return false; }
}

function stableElementIdsHealthy(): boolean {
  try {
    resetElementTracker();
    const rect = { x: 0.1, y: 0.1, width: 0.05, height: 0.02 };
    const first = trackElements([rect]);
    const again = trackElements([rect]);
    const ok = first.length === 1 && again.length === 1 && first[0] === again[0];
    resetElementTracker();
    return ok;
  } catch { resetElementTracker(); return false; }
}

function equivariantTrackHealthy(): boolean {
  try {
    resetElementTracker();
    const ids1 = trackElements([{ x: 0.2, y: 0.2, width: 0.04, height: 0.02 }]);
    const ids2 = trackElements([{ x: 0.205, y: 0.2, width: 0.04, height: 0.02 }]);
    const ok = ids1.length === 1 && ids2.length === 1 && ids1[0] === ids2[0];
    resetElementTracker();
    return ok;
  } catch { resetElementTracker(); return false; }
}

function ltlfEnforcerHealthy(): boolean {
  try {
    return ltlG(() => true, 3) === true && violationsOf(i => i % 2 === 1, 4).length === 2;
  } catch { return false; }
}

function ltlfMinerHealthy(): boolean {
  try { return mineTraceProperties([]).length === 0; } catch { return false; }
}

function hedgeActorHealthy(): boolean {
  try {
    const w = actorChannelWeights();
    return [w.agents, w.skill].every(v => Number.isFinite(v) && v >= 0 && v <= 1);
  } catch { return false; }
}

function motorTimingHealthy(): boolean {
  try {
    const s = motorTiming.stats();
    return Number.isFinite(s.global.ewma) && s.global.ewma >= 0;
  } catch { return false; }
}

function calibrationLoopsHealthy(): boolean {
  try {
    const t = calibrateNcdThreshold([
      { similarity: 0.9, relevant: true }, { similarity: 0.85, relevant: true },
      { similarity: 0.82, relevant: true }, { similarity: 0.8, relevant: true },
      { similarity: 0.2, relevant: false }, { similarity: 0.15, relevant: false },
      { similarity: 0.12, relevant: false }, { similarity: 0.1, relevant: false },
    ]); // 8 对（标定原子的最小样本律）
    return t !== null && Number.isFinite(t.threshold) && t.threshold >= 0.25 && t.threshold <= 0.8
      && t.tpr === 1 && t.fpr === 0; // 干净分离 ⇒ Youden J=1 完美分类
  } catch { return false; }
}

function w1InfoViewHealthy(): boolean {
  try {
    const empty = spatialDisplacement({ x: 0.5, y: 0.5 }, []);
    const far = spatialDisplacement({ x: 0.5, y: 0.5 }, [
      { index: 0, center: { x: 0.9, y: 0.9 }, tiles_changed: 5 } as never,
    ]);
    return empty.w1 === 0 && empty.infoRatio === 1 && far.w1 > 0.3;
  } catch { return false; }
}

// ─── ΠΑΛΙΓΓΕΝΕΣΙΑ 纪元（再造纪元）健康探针 ───
import { hierCompetenceFromCells } from './cosmogony/hierSelfModel';
import { DreamEngine } from './cosmogony/dreamEngine';
import { RegretArbiter } from './cosmogony/regretArbiter';
import { decideAsk } from './cosmogony/askEconomics';
import { induceProgram, runProgram } from './cosmogony/programOrgan';
import { dreamGymCampaign, makeCurriculumCells } from './cosmogony/dreamGym';
import { mulberry32 as _pg2Rng } from './dialects/random';

/** PG-2：课程生产线 —— 战役确定性 + 失败收割 + 不害律（超优性主张已否决
 *  如实入册：强族结构+分层借据下四尺 10 种子配对 3-5/10 无显著增益） */
function dreamGymHealthy(): boolean {
  try {
    const cells = makeCurriculumCells(_pg2Rng(2026));
    const r = dreamGymCampaign({ cells, budget: 60, curriculum: 'zpd', seed: 7 });
    const again = dreamGymCampaign({ cells, budget: 60, curriculum: 'zpd', seed: 7 });
    return r.attempts === 60 && r.ledger.length === 60
      && r.meanAbsError === again.meanAbsError
      && r.stats().cells === 40;
  } catch {
    return false;
  }
}

/** PG-3：程序器官 —— LGG 反统一三示范归纳 + 槽绑定复现 + 守卫拒跑（执法册
 *  kg3：留出第 4 示范精确复现、族外 honest null、守卫破坏指认破约步） */
function programOrganHealthy(): boolean {
  try {
    const demo = (p: number) => ({ steps: [
      { action: p < 0 ? { kind: 'x' } : { kind: 'click', region: [0, 3] as [number, number] }, pre: { s: true } },
      { action: { kind: 'click', region: [p, 1] as [number, number] }, pre: { t: true } },
    ] });
    const prog = induceProgram([demo(1), demo(2), demo(3)]);
    if (!prog || prog.paramSlots !== 1) return false;
    const run = runProgram(prog, { param: 2 });
    const bad = runProgram(prog, { param: 2 }, { s: true, t: false });
    return !!run.ok && run.actions?.length === 2
      && run.actions[1]?.region?.[0] === 2
      && bad.ok === false && bad.violatedStep === 1;
  } catch {
    return false;
  }
}

/** PG-6：问询经济学 —— 四动作期望成本 argmin 的两态往返（低价径行/复核 +
 *  高价必问；执法册 kg6：低价区绝不问（500 属性扫描）、对伤害单调、域外 null） */
function askEconomicsHealthy(): boolean {
  try {
    const low = decideAsk({ pError: 0.02, harmCost: 100, verifyCost: 30, askCost: 20, abortCost: 400, verifyPower: 0.8 });
    const high = decideAsk({ pError: 0.5, harmCost: 1000, verifyCost: 5, askCost: 20, abortCost: 400, verifyPower: 0.8 });
    return !!low && (low.action === 'proceed' || low.action === 'verify')
      && !!high && high.action === 'ask'
      && decideAsk(null) === null;
  } catch {
    return false;
  }
}

/** PG-4：无悔仲裁 —— 混合∝正遗憾 + 冷启动逐字节 fallback（准入审判数字：
 *  对抗 iid 世界 T=3000/N=3 外部遗憾 13.66 = 0.24·√(T·lnN)（深度无悔）、
 *  定世界 500 轮最优臂权重 ≥0.9 —— 见 test/kg4.regretArbiter.test.ts） */
function regretArbiterHealthy(): boolean {
  try {
    const arb = new RegretArbiter({ arms: 3, fallbackWeights: [0.6, 0.3, 0.1] });
    const cold = arb.mixture('cold');
    const fbOk = cold[0] === 0.6 && cold[1] === 0.3 && cold[2] === 0.1; // 逐字节冷启动律
    for (let t = 0; t < 200; t++) arb.observe('hot', [0.2, 0.95, 0.4]);
    const m = arb.mixture('hot');
    return fbOk && m[1] > 0.9 && arb.mixture('cold')[0] === 0.6;
  } catch {
    return false;
  }
}

/** PG-1：梦引擎 —— 习得前向模拟器的确定性世界往返（20 条单调样本 ⇒ 热区
 *  预测命中 + 诚实 null；准入审判数字：校准区间重叠率 ≥0.95（480 三元组）、
 *  单调学习律 10→60→240 严格递减 —— 见 test/kg1.dreamEngine.test.ts） */
function dreamEngineHealthy(): boolean {
  try {
    const eng = new DreamEngine();
    for (let i = 0; i < 20; i++) eng.learn({ sceneCluster: 'c1', actionKey: 'click@11', changedRegions: [5] });
    const p = eng.predict('c1', 'click@11');
    return !!p && p.provenance === 'cluster' && p.regionProb[5] > 0.9
      && p.entropyBits < 0.1 && eng.predict('c1', 'never') === null;
  } catch {
    return false;
  }
}

/** PG-7：分层自模型 —— 三层收缩核心的借据两态往返（own 有据收缩 / borrowed 冷叶借据；
 *  准入审判数字：留出集 MSE 0.0297→0.0094（−68.2%，逐格胜率 298/347）、95% 名义
 *  区间覆盖率 0.9952 —— 见 test/kg7.hierSelfModel.test.ts 执法册） */
function hierSelfModelHealthy(): boolean {
  try {
    const cells = [
      { key: 'click|a0a0a0', s: 9, f: 1, lastTs: 0 },
      { key: 'click|b0b0b0', s: 8, f: 2, lastTs: 0 },
    ];
    const own = hierCompetenceFromCells(cells, { actionKind: 'click', sceneBucket: 'a0a0a0' });
    const cold = hierCompetenceFromCells(cells, { actionKind: 'type', sceneBucket: 'c0c0c0' });
    return !!own && own.provenance === 'own' && own.mean > 0 && own.mean < 1
      && !!cold && cold.provenance === 'borrowed' && cold.n === 0
      && cold.ciHigh - cold.ciLow > own.ciHigh - own.ciLow;
  } catch {
    return false;
  }
}

// ─── ΑΚΜΗ 纪元健康探针 ───

/** ΑΚΜΗ-1：已证事实账 —— 记账/查账/TTL 往返（隔离会话键 '__akme_selfcheck__'
 *  不与真实会话键相交；同判据覆盖刷新 ⇒ 重复点名幂等，残留 TTL 15min 自然过期） */
function verifiedFactsHealthy(): boolean {
  try {
    const r = recordVerifiedFact({
      sessionId: '__akme_selfcheck__', criterion: 'text:selfcheck', kind: 'expected_text',
      fingerprint: null,
    }, 1000);
    const hit = lookupVerifiedFact('text:selfcheck', { sessionId: '__akme_selfcheck__', fingerprint: null, now: 2000 });
    const expired = lookupVerifiedFact('text:selfcheck', { sessionId: '__akme_selfcheck__', fingerprint: null, now: 1000 + VERIFIED_FACT_TTL_MS + 1 });
    return !!hit && hit.id === r.id && expired === null;
  } catch {
    return false;
  }
}

/** ΑΚΜΗ-3：否定辖域 —— 与 matchesDangerPatterns 的 parity + 辖域管辖两态 */
function negationScopeHealthy(): boolean {
  try {
    const csv = DEFAULT_DANGER_PATTERNS;
    const parity = negationScopedDanger('点击删除按钮', csv).dangerous === matchesDangerPatterns('点击删除按钮', csv)
      && negationScopedDanger('点击设置', csv).dangerous === matchesDangerPatterns('点击设置', csv);
    const governed = !negationScopedDanger('拖到归档区（不涉及删除）', csv).dangerous
      && negationScopedDanger('删除后不恢复', csv).dangerous;
    return parity && governed;
  } catch {
    return false;
  }
}

function noiseCalibratorHealthy(): boolean {
  try {
    const s = noiseCalibrator.stats();
    return Number.isFinite(s.mean) && Number.isFinite(s.stdev);
  } catch {
    return false;
  }
}

function autonomicRegistryHealthy(): boolean {
  try {
    const roster = autonomicRoster();
    return roster.length >= 10 && new Set(roster).size === roster.length;
  } catch {
    return false;
  }
}

/** Φ 纪元：前额叶动力学自检 —— stats 数值有限且开关状态可读 */
function actionDynamicsHealthy(): boolean {
  try {
    const s = actionDynamics.stats();
    return Number.isFinite(s.types) && Number.isFinite(s.transitions) && Number.isFinite(s.observations);
  } catch {
    return false;
  }
}

/** Φ 纪元：边缘系统自检 —— 唤醒度有界 [0,1] */
function limbicHealthy(): boolean {
  try {
    const s = limbic.stats();
    return Number.isFinite(s.level) && s.level >= 0 && s.level <= 1;
  } catch {
    return false;
  }
}

export interface OrganSpec {
  id: string;
  layer: string;
  math: string;
  /**
   * 自检：true = 器官可用（依赖在场 + 语义抽检通过）；false = 降级中。
   * 契约是同步 boolean（消费方 organCensus() 同步点名）—— 探针不得
   * 发起网络/进程，只做本地只读探测。
   */
  selfCheck: () => boolean;
  /**
   * 纯数学器官标记：无环境依赖（代码在场即数学在场），自检恒真。
   * 未标注的器官挂真环境探针 —— 供审计分辨「真检」与「恒真」。
   */
  static?: boolean;
}

// ─── Δ 纪元：真自检探针 ───
//
// 感知/模糊器官的 legacy 路径依赖 devDeps 原生包（sharp / tesseract.js，
// 生产安装会被剥离）。探针用 createRequire 的同步 CJS 加载做真探测：
// 包缺席或原生绑定损坏同样抛错（resolve 只证包在场，不证可加载）。
// 与 _legacyDeps.getSharp/getTesseract 共享同一 CJS 模块缓存 —— 探针
// 先行加载即预热二者的后续动态 import，两次询问不会给出相左的事实。

const nodeRequire = createRequire(import.meta.url);

/** sharp 可用性 —— pHash/ringHash/dHash 像素解码的地基（legacy 路径） */
function probeSharp(): boolean {
  try {
    const mod = nodeRequire('sharp') as { default?: unknown } | ((...a: unknown[]) => unknown);
    const fn = typeof mod === 'function' ? mod : mod?.default;
    return typeof fn === 'function';
  } catch {
    return false;
  }
}

/** tesseract.js 可用性 —— legacy OCR 地基（fuzzy-substring 的 ⌈m/6⌉ 容差吃 OCR 文本） */
function probeTesseract(): boolean {
  try {
    const mod = nodeRequire('tesseract.js') as { default?: { createWorker?: unknown } } | { createWorker?: unknown };
    const fn = (typeof mod === 'object' && mod !== null && 'default' in mod ? mod.default : mod) as { createWorker?: unknown };
    return typeof fn?.createWorker === 'function';
  } catch {
    return false;
  }
}

/** 器官册（O/P/Q/R/S/T/U 七纪元铸）—— 新器官入册一行；纯数学器官标 static，环境依赖器官挂真探针 */
export const ORGAN_CENSUS: readonly OrganSpec[] = [
  // 融合注：本地 51 件全册（33 + Ω 6 + 进化链 5 + Ψ 4 + Φ 3）为体，
  // 远程 Δ infra 簇立法为衣 —— 纯数学/内存抽检器官如实标 static: true；
  // 4 件环境依赖器官（phash-dct/ringhash-rot/dejavu-dual-fp/fuzzy-substring）
  // 挂真探针（probeSharp/probeTesseract），有语义抽检者与探针合取。
  { id: 'mmr-proof', layer: '证明', math: 'Merkle Mountain Range（叶数 2^k 分解 + 峰袋）', selfCheck: mmrProofHealthy, static: true },
  { id: 'phash-dct', layer: '感知', math: 'DCT-II 低频谱（Zauner 2010；DC 排除亮度不变）', selfCheck: () => probeSharp() && perceptualHashHealthy() },
  { id: 'ringhash-rot', layer: '感知', math: '质心环带分布（旋转不变第三指）', selfCheck: probeSharp },
  { id: 'sprt-popup', layer: '决策', math: 'Wald 序贯检验（Wald–Wolfowitz 最优停止）', selfCheck: () => true, static: true },
  { id: 'dirichlet-entropy', layer: '知识', math: 'Dirichlet(1) 平滑预测熵 + 集中度', selfCheck: () => true, static: true },
  { id: 'skill-phylogeny', layer: '记忆', math: '演化谱系（parents/generation/灭绝剪枝）', selfCheck: () => true, static: true },
  { id: 'effect-size', layer: '证据', math: "Cohen's h + Mann–Whitney U（并列校正）", selfCheck: effectSizeHealthy, static: true },
  { id: 'thompson-crystals', layer: '探索', math: 'Beta(s+1,f+1) 后验抽样排序', selfCheck: () => true, static: true },
  { id: 'focus-velocity', layer: '运动', math: '一阶差分速度外推（钳半屏）', selfCheck: focusVelocityHealthy, static: true },
  { id: 'fuzzy-substring', layer: '模糊', math: '子串编辑距离 DP（⌈m/6⌉ OCR 容差）', selfCheck: () => probeTesseract() && fuzzySubstringHealthy() },
  { id: 'bm25-retrieval', layer: '检索', math: 'BM25（k1=1.2/b=0.75，语料级 IDF）', selfCheck: () => true, static: true },
  { id: 'beta-breaker', layer: '熔断', math: 'Beta-Bernoulli 上尾 ≥0.95（I_x Lentz）', selfCheck: betaBreakerHealthy, static: true },
  { id: 'cp-anchor-v4', layer: '快照', math: 'journal/sandbox 双 MMR 锚 + 恢复验证', selfCheck: () => true, static: true },
  { id: 'stable-element-ids', layer: '视觉', math: 'IoU 贪心跟踪（0.4 阈值，≤5 帧续号）', selfCheck: stableElementIdsHealthy, static: true },
  { id: 'rrf-recall', layer: '召回', math: '倒数排名融合 Σ1/(60+rank)', selfCheck: () => true, static: true },
  { id: 'reservoir-quantiles', layer: '过程', math: 'Vitter 蓄水库草图 + 序统计', selfCheck: () => true, static: true },
  // Δ 纪元纠偏：乘性权重（w←w·exp(−η·loss)）在 V 纪元审判日被推翻（劣质通道
  // 周期性复辟 110/151）；现实是通道成功率 EMA 仲裁（orchestrator.ts 实现）
  { id: 'hedge-actor', layer: '决策', math: '通道成功率 EMA 仲裁（α=0.15，Laplace 初值 0.5；只更新被选通道，argmax 平权 ⇒ agents 优先）', selfCheck: hedgeActorHealthy, static: true },
  { id: 'beta-trust-landmark', layer: '记忆', math: '(s+1)/(s+2) 后验信任', selfCheck: () => true, static: true },
  { id: 'ltlf-enforcer', layer: '规约', math: '挖掘性质在线执法（mine→enforce）', selfCheck: ltlfEnforcerHealthy, static: true },
  { id: 'dejavu-dual-fp', layer: '认知', math: 'dHash×pHash 双指共识（≥0.85）', selfCheck: probeSharp },
  { id: 'quantized-signature', layer: '行为', math: '0.01 网格量化签名（≈20px@1080p）', selfCheck: () => true, static: true },
  { id: 'verdict-coalescing', layer: '通道', math: '同链去重（保最新）', selfCheck: () => true, static: true },
  { id: 'full-jitter-backoff', layer: '服务', math: 'uniform(0, base·2^n) 全抖动', selfCheck: () => true, static: true },
  { id: 'counterfactual-h', layer: '证据', math: "反事实 Cohen's h + Laplace 路线率", selfCheck: () => true, static: true },
  { id: 'nms-elements', layer: '视觉', math: '非极大值抑制（IoU≥0.6 面积降序贪心）', selfCheck: nmsHealthy, static: true },
  { id: 'guard-chain-proof', layer: '证明', math: '守卫裁决 GUARD_BLOCKED 入链', selfCheck: () => true, static: true },
  { id: 'gpd-pwm', layer: '统计', math: 'PWM 主估计 + 矩法交叉证人（一致性裁决）', selfCheck: () => true, static: true },
  { id: 'cusum-twosided', layer: '统计', math: '双边 CUSUM + 环前终身基线', selfCheck: () => true, static: true },
  { id: 'w1-info-view', layer: '空间', math: '熵加权 W₁（w1Info/infoRatio 双视图）', selfCheck: w1InfoViewHealthy, static: true },
  { id: 'teleport-field', layer: '空间', math: '相干位移场（≥2 特征同矢量共移）', selfCheck: () => true, static: true },
  { id: 'ltlf-miner', layer: '规约', math: '三族挖掘（支持度≥3 零反例立法）', selfCheck: ltlfMinerHealthy, static: true },
  { id: 'calibration-loops', layer: '标定', math: 'A² MC 自举 / Kalman QR / Schmitt / NCD-Youden', selfCheck: calibrationLoopsHealthy, static: true },
  { id: 'bcr-gate', layer: '免疫', math: 'Bug 类注册表 BC-1..4 机械检测闸', selfCheck: () => true, static: true },
  // ── Ω 纪元（智人纪元）：全链路深读后的进化六件 ──
  { id: 'darwin-shaper', layer: '塑形', math: 'System Events AppleScript（frontmost+AXRaise；引号转义律）', selfCheck: () => true, static: true },
  { id: 'causal-where', layer: '感知', math: 'frameDiff 连通域 × 动作点欧氏距离（因果一致性）', selfCheck: () => true, static: true },
  { id: 'progressive-cooldown', layer: '熔断', math: '指数退避 2^(k-1) 封顶 8（成功归零阶梯）', selfCheck: () => true, static: true },
  { id: 'idempotent-retry', layer: '传输', math: '幂等读单次重试（transport_error 同族；timeout/业务失败永不）', selfCheck: () => true, static: true },
  { id: 'uia-batch', layer: '感知', math: '批量 UIA 点查询（N 点 1 RTT + 版本偏斜回退律）', selfCheck: () => true, static: true },
  { id: 'numeric-version', layer: '传输', math: '逐段数值版本比较（字典序缺陷根除）', selfCheck: () => true, static: true },
  // ── 进化链（E1–E6）：层级先验/等变跟踪/混淆加权/噪声自标定/双证信任 ──
  { id: 'fleet-beta-prior', layer: '熔断', math: '跨会话矩法拟合 Beta 先验（收缩限幅 [2,13]）', selfCheck: () => true, static: true },
  { id: 'equivariant-track', layer: '视觉', math: '全局平移共识 + 钉死 chrome 双族保号', selfCheck: equivariantTrackHealthy, static: true },
  { id: 'ocr-confusion-cost', layer: '模糊', math: '混淆族加权代价（l→1/O→0 近免费，跨族全价）', selfCheck: ocrConfusionHealthy, static: true },
  { id: 'noise-calibrator', layer: '验证', math: '滑窗 μ+2σ 在线容差标定（限幅 [1,3]）', selfCheck: () => noiseCalibratorHealthy(), static: true },
  { id: 'dual-evidence-beta', layer: '记忆', math: '成败双证 Beta 信任（失败证据进后验分母）', selfCheck: () => true, static: true },
  // ── Ψ 纪元（神经纪元）：反射下沉 / 心跳自愈 / 自主神经 / 小脑计时 ──
  { id: 'spinal-reflex', layer: '传输', math: 'settle 轮询服务端自旋（N+1 往返坍缩为 1；容差主权留脑端）', selfCheck: () => true, static: true },
  { id: 'pacemaker', layer: '服务', math: 'transport 死亡判决律（探活→复活→单次重试；冷却窗抗风暴）', selfCheck: () => true, static: true },
  { id: 'autonomic-registry', layer: '自主神经', math: '器官出生地自注册 + order 稳定复位序（单器官失败隔离）', selfCheck: autonomicRegistryHealthy, static: true },
  { id: 'motor-timing', layer: '运动', math: '每工具族潜伏期 EWMA(α=0.3)×0.6 首查律（钳幅 [50,400]）', selfCheck: motorTimingHealthy, static: true },
  // ── Φ 纪元（心智纪元）：前额叶预演 / 边缘系统唤醒 / 运动通路髓鞘化 ──
  { id: 'prefrontal-dynamics', layer: '决策', math: '场景类型在线聚类（双指共识 ≥0.90/0.85）× Jeffreys Beta(½,½) 后验预演 + Laplace 意外比特', selfCheck: actionDynamicsHealthy, static: true },
  { id: 'limbic-arousal', layer: '调制', math: '噪声或唤醒标量（惊吓即刻/平复 τ=90s）增益调度 settle/视野/钉扎（0 ⇒ 恒等）', selfCheck: limbicHealthy, static: true },
  { id: 'myelin-action', layer: '传输', math: '动作-证据原子（前帧→动作→判稳→证据帧同锁 1 往返；因果纯度配对）', selfCheck: () => true, static: true },
  // ── ΑΚΜΗ 纪元（巅峰纪元）：终局复核经济学 / 否定辖域安全闸 / 死输出普查 ──
  { id: 'verified-facts', layer: '记忆', math: '已证事实账（判据 × 世界指纹 dHash 相似 ≥0.9 同屏 × TTL 15min；覆盖刷新单值事实）', selfCheck: verifiedFactsHealthy, static: true },
  { id: 'reverify-budget', layer: '行为', math: '复核预算守卫（已证判据文本互含 ∪ 动作点 Chebyshev ≤0.12 ⇒ 拦截 + ALREADY VERIFIED 完成信号）', selfCheck: () => true, static: true },
  { id: 'negation-scope', layer: '免疫', math: '否定辖域判决（前置线索 × 连接词窗 ≤8 字 × 再肯定后缀翻案；世界通道永不减除）', selfCheck: negationScopeHealthy, static: true },
  // ── ΠΑΛΙΓΓΕΝΕΣΙΑ 纪元（再造纪元）：创世器官（分层自模型起步，余件逐波入册） ──
  { id: 'hier-selfmodel', layer: '自省', math: '三层经验贝叶斯收缩（β-二项部分池化：叶←动作轴×场景轴←全局，κ=8 叶外证据分权 + 精确 Beta 分位 CI + provenance 借据溯源）', selfCheck: hierSelfModelHealthy, static: true },
  { id: 'dream-engine', layer: '预言', math: '习得前向模拟 P(变化区域|动作键,场景簇)：4×4 区域 Jeffreys 平滑分布 + 二层借据（簇≥5→动作≥12→诚实 null）+ 每区域 95% CI + 香农熵', selfCheck: dreamEngineHealthy, static: true },
  { id: 'regret-arbiter', layer: '决策', math: 'Hart–Mas-Colell 遗憾匹配（全信息：Rᵢ+=rᵢ−m·r，混合∝正遗憾；外部遗憾 O(√(T·lnN))，实测 0.24×；冷启动逐字节 fallback）', selfCheck: regretArbiterHealthy, static: true },
  { id: 'ask-economics', layer: '决策', math: '价值-信息决策（四动作期望成本 argmin + 干预升序破平 + ε=0.05 噪声带资格律：ask/abort 须净胜 pError−ε 保守评估的风险容忍动作）', selfCheck: askEconomicsHealthy, static: true },
  { id: 'program-organ', layer: '决策', math: 'LGG 反统一程序综合（逐位置最小泛化：变异坐标开参数槽×守卫=恒同前置谓词交集×一票否决形状律；区域绑定夹 [0,3] 量化域）', selfCheck: programOrganHealthy, static: true },
  { id: 'dream-gym', layer: '训练', math: '课程生产线（CI 最宽投注×分层借据×失败收割；超优性主张否决在案：强族结构下四尺 3-5/10 无显著增益 —— 不害律执法）', selfCheck: dreamGymHealthy, static: true },
];

/** census 快照：逐件自检 —— 消费方（quality_checkup 自省段）点名单行展示 */
export function organCensus(): { total: number; healthy: number; degraded: string[] } {
  const degraded = ORGAN_CENSUS.filter(o => {
    try { return !o.selfCheck(); } catch { return true; }
  }).map(o => o.id);
  return { total: ORGAN_CENSUS.length, healthy: ORGAN_CENSUS.length - degraded.length, degraded };
}

// ─── ΠΑΝ-124：器官面漂移检测（器官册的静态形状是健康资产 —— 变化即事件） ───
//
// 病灶（C1-2 L1/L2 侧写）：器官册是纯静态数组 —— 运行时被注入/篡改/裁撤
// （测试污染、热插拔、未来装配代码）时无任何观测面；「51 件器官在岗」的
// 健康叙事对册面漂移失明。修法：模块装载时冻结基线快照（id/层/探针形态），
// organCensusDrift() 把**当前册**与基线逐项对比 —— 器官面任何变化即事件
// （新增/裁撤/层迁移/探针形态翻转 static↔环境探针），纯函数、确定性、
// 零成本（≤51 项比对）。消费面：quality_checkup 自省段/审计测试 —— 基线
// 之外多出来的器官不是「免费健康资产」，是需要解释的漂移。

/** ΠΑΝ-124：器官册形状的最小指纹（漂移检测的比对单元） */
export interface OrganCensusShape {
  id: string;
  layer: string;
  /** true = 纯数学器官（static 标记）；false = 挂环境探针 */
  static: boolean;
}

/** ΠΑΝ-124：器官面漂移事件（每事件 = 册面的一处形状变化） */
export interface OrganCensusDriftEvent {
  kind: 'organ-added' | 'organ-removed' | 'layer-changed' | 'probe-flip';
  id: string;
  detail: string;
}

/** ΠΑΝ-124：模块装载基线（冻结 —— 册面的「出厂形状」） */
const CENSUS_BASELINE: readonly OrganCensusShape[] = Object.freeze(
  ORGAN_CENSUS.map(o => ({ id: o.id, layer: o.layer, static: o.static === true })));

function censusShape(
  specs: ReadonlyArray<{ id: string; layer: string; static?: boolean }>,
): Map<string, OrganCensusShape> {
  const m = new Map<string, OrganCensusShape>();
  for (const o of specs) m.set(o.id, { id: o.id, layer: o.layer, static: o.static === true });
  return m;
}

/**
 * ΠΑΝ-124：器官册漂移比对（纯函数，确定性 —— 测试与跨版本对比的执法原子）。
 * prev/cur 任一侧缺席的 id 记 added/removed；layer 变化记 layer-changed；
 * static 标记翻转记 probe-flip（纯数学器官 ↔ 环境探针器官是健康语义的变化）。
 */
export function diffOrganCensus(
  prev: readonly OrganCensusShape[],
  cur: readonly OrganCensusShape[],
): OrganCensusDriftEvent[] {
  const p = censusShape(prev), c = censusShape(cur);
  const events: OrganCensusDriftEvent[] = [];
  for (const [id, cs] of c) {
    const ps = p.get(id);
    if (!ps) {
      events.push({ kind: 'organ-added', id, detail: `organ "${id}" (layer ${cs.layer}) not in baseline census` });
    } else {
      if (ps.layer !== cs.layer) {
        events.push({ kind: 'layer-changed', id, detail: `organ "${id}" layer ${ps.layer} -> ${cs.layer}` });
      }
      if (ps.static !== cs.static) {
        events.push({
          kind: 'probe-flip', id,
          detail: `organ "${id}" probe form ${ps.static ? 'static (pure math)' : 'environment probe'} -> ` +
            `${cs.static ? 'static (pure math)' : 'environment probe'}`,
        });
      }
    }
  }
  for (const [id] of p) {
    if (!c.has(id)) {
      events.push({ kind: 'organ-removed', id, detail: `organ "${id}" present in baseline census but absent now` });
    }
  }
  // 确定性输出序：kind 字典序 + id 字典序（无 Map 迭代序依赖）
  events.sort((a, b) => (a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return events;
}

/**
 * ΠΑΝ-124：当前册 vs 模块装载基线的漂移事件（ organside 变化即事件）。
 * 干净进程恒 []（执法测试锁定）；非空 ⇒ 册面被运行时改动 —— 上报给
 * quality_checkup 消费方作 AMBER 级注记（接线面：观测 API 在场，消费方
 * 按需点名 —— 与 organCensus() 同步契约）。
 */
export function organCensusDrift(): OrganCensusDriftEvent[] {
  return diffOrganCensus(CENSUS_BASELINE, ORGAN_CENSUS.map(o => ({
    id: o.id, layer: o.layer, static: o.static === true,
  })));
}
