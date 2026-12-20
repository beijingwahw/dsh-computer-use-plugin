// src/cosmogony/hierSelfModel.ts
// ΠΑΛΙΓΓΕΝΕΣΙΑ-7（分层自模型）：三层经验贝叶斯收缩 —— 纪元 Ι 扁平 Beta 的升维面。
//
// 病灶（纪元 Ι 遗留的诚实缝隙）：SelfModel 每格独立记账 —— 冷启动格（新场景 ×
// 旧动作 / 旧场景 × 新动作）诚实返回 null，而「该动作全场景胜 82%」「该场景
// 族群胜 50%」这类**在场知识借不出来**；小样本格的 Laplace 均值方差大。
// 修法（β-二项部分池化，empirical-Bayes multilevel 同门）：
//   · 三层：叶（动作×场景）← 动作轴父（同动作全场景）× 场景轴父（同场景全动作）
//     ← 全局。两父交叉（crossed random effects 的 pragmatic 形）。
//   · 借据分权：总强度 κ=8 按父级**叶外证据量**分权 ——
//     w_a = κ·nA'/(nA'+nS'+1)，w_s = κ·nS'/(nA'+nS'+1)，w_g = κ/(nA'+nS'+1)
//     （分母 +1 保证全局父永有一票 —— 任何父缺席时强度自动回流全局/另一父）。
//   · 估计：mean = (s + Σwᵢ·mᵢ)/(n+κ)，父级均值 mᵢ = (Sᵢ+1)/(Nᵢ+2)（Laplace
//     平滑，与纪元 Ι 同门）。nEff = n + κ —— 借据 ⇒ 有效证据量显式入账。
//   · 区间：有效后验 Beta(α=mean·nEff, β=(1−mean)·nEff) 的**精确分位**
//     （regularizedBeta 二分，与 betaBreaker/前额叶共用同一连分式单源）——
//     借据格 nEff 小 ⇒ 区间自然宽，不确定度诚实。
//   · provenance 立法：n ≥ 1 ⇒ 'own'（有据，收缩）；n = 0 ⇒ 'borrowed'
//     （纯借据）。消费方（PG-2 采样 / PG-6 问询经济学 / L10 守卫）按来源自裁。
//
// 诚实铁律：全库无据 ⇒ null（无中生有的先验即伪造）；一切公开面永不抛异常。
// 零回归律：本模块**不触碰**纪元 Ι 扁平面 —— selfModel.adviseConfidence 语义
// 逐字节不变；分层读数是新消费面（hierCompetence / hierAdviseConfidence）。
// 纯函数 + 实例门面（无新单例 ⇒ 无 W-1 义务）；快照方言 = SelfModel.dump().cells。
import { sceneBucketFromFingerprint, type SelfModelCell, type SelfModelSnapshot } from '../selfmodel';
import { regularizedBeta } from '../betaMath';

/** 借据总强度 κ（立法值）：与纪元 Ι DEFAULT_MIN_EVIDENCE 同门 —— 「8 条证据
 *  才独立发言」的对称面是「8 条借据强度才允许父级压过叶据」；叶 n ≥ κ 后
 *  父级权重 ≤ 一半。改值 = 修法，须过 kg7 准入审判重铸。 */
export const HIER_KAPPA = 8;

/** 区间分位的二分迭代数（60 次 ⇒ 区间宽度 2^-60，远低于浮点分辨 —— 确定性） */
const QUANTILE_BISECT_ITERS = 60;

/** 分层胜任度读数（CompetenceReport 的升维形：+nEff/provenance/hierarchical） */
export interface HierCompetenceReport {
  /** 本格自有证据量（衰减后有效值；0 = 纯借据） */
  n: number;
  /** 有效证据量 n + κ（借据显式入账 —— 区间宽度由它决定） */
  nEff: number;
  /** 收缩后验均值（0,1) 开区间） */
  mean: number;
  /** 95% 精确 Beta 分位下界 */
  ciLow: number;
  /** 95% 精确 Beta 分位上界 */
  ciHigh: number;
  /** 'own'（n≥1，有据收缩）| 'borrowed'（n=0，纯借据 —— 冷启动继承） */
  provenance: 'own' | 'borrowed';
  /** 溯源标记：分层自模型（区别于纪元 Ι 扁平 empirical） */
  hierarchical: true;
}

/** 闸门建议面：分层校准置信（消费方按 provenance 自裁门槛） */
export interface HierSelfModelAdvice {
  confidence: number;
  n: number;
  nEff: number;
  provenance: 'own' | 'borrowed';
  source: 'hier-self-model';
}

/** 快照行方言（= SelfModelSnapshot['cells'] 单行；独立声明免循环导入形状耦合） */
interface LedgerRow { key: string; s: number; f: number; lastTs: number }

/** 合法快照行判定（防御式：坏行弃置，好行入账 —— 与 SelfModel.restore 同律） */
function validRow(r: unknown): r is LedgerRow {
  if (!r || typeof r !== 'object') return false;
  const x = r as { key?: unknown; s?: unknown; f?: unknown };
  return typeof x.key === 'string' && x.key.length > 0 && !x.key.includes('\n')
    && typeof x.s === 'number' && Number.isFinite(x.s) && x.s >= 0
    && typeof x.f === 'number' && Number.isFinite(x.f) && x.f >= 0;
}

/** Beta(p; a, b) 精确分位（二分 —— 单调 CDF 上确定性收敛；永不抛） */
function betaQuantile(p: number, a: number, b: number): number {
  let lo = 0, hi = 1;
  for (let i = 0; i < QUANTILE_BISECT_ITERS; i++) {
    const mid = (lo + hi) / 2;
    let cdf: number;
    try {
      cdf = regularizedBeta(mid, a, b);
    } catch {
      return mid; // 数值面塌 ⇒ 中点诚实兜底（区间语义仍近似成立）
    }
    if (!Number.isFinite(cdf)) return mid;
    if (cdf < p) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

/**
 * 分层收缩核心（纯函数，确定性 —— 无钟无随机）。
 *
 * cells 取 SelfModel.dump().cells 方言（key = kind 或 kind|bucket，桶为不透明
 * 串 —— 量化方言归 selfmodel，本核心不重铸）；cell 取 {actionKind, sceneBucket?}。
 * 全库无据 ⇒ null。永不抛异常。
 */
export function hierCompetenceFromCells(
  cells: unknown,
  cell: unknown,
  _opts?: { kappa?: number },
): HierCompetenceReport | null {
  try {
    // 参数防御：cell 必须有非空 actionKind（string）
    if (!cell || typeof cell !== 'object') return null;
    const c = cell as { actionKind?: unknown; sceneBucket?: unknown };
    const kind = typeof c.actionKind === 'string' ? c.actionKind.trim() : '';
    if (kind === '') return null;
    const bucket =
      typeof c.sceneBucket === 'string' && c.sceneBucket.trim() !== '' && !c.sceneBucket.includes('|')
        ? c.sceneBucket.trim()
        : null;
    if (!Array.isArray(cells)) return null;
    const kappa = HIER_KAPPA; // κ 立法值（_opts 预留位：改 κ = 修法须过准入审判）

    // 三层聚合：叶精确键 + 动作轴 + 场景轴 + 全局（父级含叶 —— 标准 EB 边际）
    let sLeaf = 0, fLeaf = 0, leafSeen = false;
    let sG = 0, nG = 0;
    let sA = 0, nA = 0;
    let sS = 0, nS = 0;
    const leafKey = bucket === null ? kind : `${kind}|${bucket}`;
    for (const raw of cells) {
      if (!validRow(raw)) continue;
      const s = raw.s, f = raw.f, w = s + f;
      if (w <= 0) continue; // 空格子不入任何层（与 SelfModel.restore 同律）
      sG += s; nG += w;
      const bar = raw.key.indexOf('|');
      if (bar < 0) {
        if (raw.key === kind) { sA += s; nA += w; }
      } else {
        const k = raw.key.slice(0, bar), b = raw.key.slice(bar + 1);
        if (k === kind) { sA += s; nA += w; }
        if (bucket !== null && b === bucket) { sS += s; nS += w; }
      }
      if (raw.key === leafKey) { sLeaf = s; fLeaf = f; leafSeen = true; }
    }
    if (nG <= 0) return null; // 总冷启动：无中生有的先验即伪造 —— 诚实 null

    const nL = leafSeen ? sLeaf + fLeaf : 0;
    const nAprime = Math.max(0, nA - nL);
    const nSprime = bucket !== null ? Math.max(0, nS - nL) : 0;

    // 父级均值（Laplace 平滑）与借据分权（分母 +1 ⇒ 全局父永有一票）
    const mA = nA > 0 ? (sA + 1) / (nA + 2) : null;
    const mS = nS > 0 && bucket !== null ? (sS + 1) / (nS + 2) : null;
    const mG = (sG + 1) / (nG + 2);
    const denom = nAprime + nSprime + 1;
    const wA = mA !== null ? (kappa * nAprime) / denom : 0;
    const wS = mS !== null ? (kappa * nSprime) / denom : 0;
    const wG = kappa / denom;

    const numerator = sLeaf + wA * (mA ?? 0) + wS * (mS ?? 0) + wG * mG;
    const nEff = nL + kappa;
    let mean = numerator / nEff;
    if (!Number.isFinite(mean)) return null;
    // 开区间护栏（数学上 mean ∈ (0,1)；浮点极端下夹回，绝不交 0/1 端点）
    if (mean <= 0) mean = 1e-9;
    if (mean >= 1) mean = 1 - 1e-9;

    const alpha = Math.max(1e-9, mean * nEff);
    const betaP = Math.max(1e-9, (1 - mean) * nEff);
    const ciLow = betaQuantile(0.025, alpha, betaP);
    const ciHigh = betaQuantile(0.975, alpha, betaP);

    return {
      n: nL,
      nEff,
      mean,
      ciLow,
      ciHigh,
      provenance: nL >= 1 ? 'own' : 'borrowed',
      hierarchical: true,
    };
  } catch {
    return null; // 运行层铁律：永不抛
  }
}

/**
 * 实例门面：对真实 SelfModel（或任何带 dump() 的账本）读分层胜任度。
 * dump 面缺席/坏 ⇒ null。永不抛。
 */
export function hierCompetence(
  model: unknown,
  cell: SelfModelCell,
): HierCompetenceReport | null {
  try {
    if (!model || typeof (model as { dump?: unknown }).dump !== 'function') return null;
    const snap = (model as { dump: () => SelfModelSnapshot | unknown }).dump() as
      { cells?: unknown } | null;
    if (!snap || !Array.isArray(snap.cells)) return null;
    return hierCompetenceFromCells(snap.cells, cell);
  } catch {
    return null;
  }
}

/**
 * 闸门建议面（分层版 adviseConfidence）：action 取字符串或带 kind 的动作对象；
 * sceneFingerprint 取原始指纹（64 位 dhash 位串或 6 位十六进制桶串 —— 桶化在
 * 本面内完成，调用方零方言）。总冷启动（全库无据）⇒ null —— 与纪元 Ι 诚实律
 * 同门；borrowed 建议照常出声（provenance 标记），消费方自裁门槛。永不抛。
 */
export function hierAdviseConfidence(
  model: unknown,
  action: unknown,
  sceneFingerprint?: unknown,
): HierSelfModelAdvice | null {
  try {
    const kind =
      typeof action === 'string'
        ? action.trim()
        : action && typeof action === 'object' && typeof (action as { kind?: unknown }).kind === 'string'
          ? (action as { kind: string }).kind.trim()
          : '';
    if (kind === '') return null;
    const bucket = sceneBucketFromFingerprint(sceneFingerprint);
    const rep = hierCompetence(
      model,
      bucket === null ? { actionKind: kind } : { actionKind: kind, sceneBucket: bucket },
    );
    if (rep === null) return null;
    if (!Number.isFinite(rep.mean) || rep.mean <= 0 || rep.mean >= 1) return null;
    return {
      confidence: rep.mean,
      n: rep.n,
      nEff: rep.nEff,
      provenance: rep.provenance,
      source: 'hier-self-model',
    };
  } catch {
    return null; // 建议绝不抛（运行层铁律）
  }
}
