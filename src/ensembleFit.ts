// src/ensembleFit.ts
// Γ-1 权重拟合（M4 收官批）：验证器合奏的权重从「出册工程先验」升格为
// 「电池数据拟合值」的纯函数引擎。
//
// 学术依据：BoN-MAV（arXiv:2502.20379「扩展验证器 > 扩展采样」——验证器
// 质量是测试时搜索的上限）；Weaver（弱验证器合奏的权重可从判别力学习）。
// 数据形态：电池 v2 的每轮记录同时携带（a）判分器裁决 pass（金标）与
// （b）轨迹合奏分项组件（effectRate/successRate/antiNoop/guardBlocks）——
// 监督信号天然免费（judgment-supervised calibration）。
//
// 拟合律（诚实纪律）：
//   · 确定性网格搜索（权重单纯形上步长 0.1 的整点网格，平局取字典序最小
//     —— 可复现、可审计；不做连续优化的黑盒）；
//   · 目标 = 与 pass 的 Spearman 秩相关（量纲自由、对类别平衡不敏感）；
//   · **样本律**：正/负例各 <5 ⇒ 拒绝拟合（refused —— 数据不足时换值是
//     装懂；与 calibration 标定原子的最小样本律同族）；
//   · 产出带拟合质量（相关系数与样本数）—— 消费方披露用。
// 纯函数、零依赖。

export interface EnsembleRound {
  /** 判分器金标（该轮任务是否通过） */
  pass: boolean;
  components: { effectRate: number | null; successRate: number | null; noopRate: number | null; guardBlocks: number };
}

export interface EnsembleWeights {
  effectRate: number;
  successRate: number;
  antiNoop: number;
  /** 守卫罚系数（每档 ×0.1×min(n,3)/3 的乘子） */
  guardPenalty: number;
}

export const CANONICAL_WEIGHTS: EnsembleWeights = {
  effectRate: 0.5, successRate: 0.3, antiNoop: 0.2, guardPenalty: 0.1,
};

/** 以给定权重对一个分项组件集打分（与 scoreTrajectory 同式；纯函数） */
export function scoreComponents(c: EnsembleRound['components'], w: EnsembleWeights): number {
  const actions = 1; // 组件已归一 —— 权重域直接组合
  const eff = c.effectRate ?? 0;
  const suc = c.successRate ?? 0;
  const anti = 1 - (c.noopRate ?? 0);
  const guard = 0.1 * Math.min(c.guardBlocks, 3) / 3 * (w.guardPenalty / 0.1);
  return Math.max(0, Math.min(1, w.effectRate * eff + w.successRate * suc + w.antiNoop * anti - guard / actions));
}

/** Spearman 秩相关（并列取平均秩 —— 确定性） */
function spearman(xs: readonly number[], ys: readonly number[]): number {
  const n = xs.length;
  if (n < 2) return 0;
  const rank = (v: readonly number[]) => {
    const idx = v.map((x, i) => [x, i] as [number, number]).sort((a, b) => a[0] - b[0]);
    const r = new Array<number>(n);
    let i = 0;
    while (i < n) {
      let j = i;
      while (j + 1 < n && idx[j + 1][0] === idx[i][0]) j++;
      const avg = (i + j) / 2 + 1;
      for (let k = i; k <= j; k++) r[idx[k][1]] = avg;
      i = j + 1;
    }
    return r;
  };
  const rx = rank(xs), ry = rank(ys);
  const mx = rx.reduce((s, v) => s + v, 0) / n, my = ry.reduce((s, v) => s + v, 0) / n;
  let num = 0, dx = 0, dy = 0;
  for (let i = 0; i < n; i++) {
    num += (rx[i] - mx) * (ry[i] - my);
    dx += (rx[i] - mx) ** 2;
    dy += (ry[i] - my) ** 2;
  }
  return dx > 0 && dy > 0 ? num / Math.sqrt(dx * dy) : 0;
}

export interface FitResult {
  ok: boolean;
  reason?: string;
  weights?: EnsembleWeights;
  /** 拟合质量：分数与 pass 的 Spearman（拟合权重下） */
  correlation?: number;
  /** 出册权重下的相关系数（对照面 —— 拟合值必须 ≥ 此值才值得换血） */
  canonicalCorrelation?: number;
  n?: number;
  positives?: number;
  negatives?: number;
}

/** 元组字典序数值比较（平局裁决用）：JS 数组之间的 < 会把元素 stringify 后
 *  逐字符比较（[2,0,0,0] < [10,0,0,0] 判假；guardPenalty 档位 "0"<"10"<"15"
 *  <"20"<"5"）—— 拟合律「平局取字典序最小」必须逐元素数值比较才成立 */
function lexLess(a: number[], b: number[]): boolean {
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return a[i] < b[i];
  }
  return false;
}

/**
 * 拟合（纯函数，确定性）：权重单纯形整点网格（步长 0.1）上最大化与 pass 的
 * Spearman。样本律：正/负例各 ≥5 才拟合；数据不足 ⇒ refused。
 */
export function fitEnsembleWeights(rounds: readonly EnsembleRound[]): FitResult {
  const usable = rounds.filter(r =>
    r.components.effectRate !== null || r.components.successRate !== null || r.components.noopRate !== null);
  const pos = usable.filter(r => r.pass).length;
  const neg = usable.length - pos;
  if (pos < 5 || neg < 5) {
    return { ok: false, reason: `insufficient labels (pos=${pos}, neg=${neg}; need >=5 each)`, n: usable.length, positives: pos, negatives: neg };
  }
  const ys = usable.map(r => (r.pass ? 1 : 0));

  const evalW = (w: EnsembleWeights): number =>
    spearman(usable.map(r => scoreComponents(r.components, w)), ys);

  const canonicalCorrelation = evalW(CANONICAL_WEIGHTS);

  let best: { w: EnsembleWeights; corr: number } | null = null;
  // 三主权重在 [0,1] 步长 0.1 的单纯形整点（和 ≤1.2 容差后归一不必 —— 保持原式）；
  // guardPenalty ∈ {0, 0.05, 0.1, 0.15, 0.2}。网格 ≈ 数百点 × 数百样本 —— 毫秒级。
  for (let a = 0; a <= 10; a++) {
    for (let b = 0; b <= 10; b++) {
      for (let c = 0; c <= 10; c++) {
        const sum = a + b + c;
        if (sum === 0 || sum > 12) continue; // 主权重和 ∈ (0, 1.2]
        for (const g of [0, 0.05, 0.1, 0.15, 0.2]) {
          const w: EnsembleWeights = { effectRate: a / 10, successRate: b / 10, antiNoop: c / 10, guardPenalty: g };
          const corr = evalW(w);
          if (!best
            || corr > best.corr + 1e-12
            || (Math.abs(corr - best.corr) <= 1e-12
              && lexLess([a, b, c, g * 100],
                [best.w.effectRate * 10, best.w.successRate * 10, best.w.antiNoop * 10, best.w.guardPenalty * 100]))) {
            best = { w, corr };
          }
        }
      }
    }
  }
  if (!best) return { ok: false, reason: 'empty grid', n: usable.length };
  return {
    ok: true,
    weights: best.w,
    correlation: Math.round(best.corr * 1000) / 1000,
    canonicalCorrelation: Math.round(canonicalCorrelation * 1000) / 1000,
    n: usable.length, positives: pos, negatives: neg,
  };
}
