// src/deliberation/verifierEnsemble.ts
// Γ 纪元（Γ-1 验证器合奏 · journal 侧全形态）：验证器从法官升格为教练。
//
// 学术依据：Weaver（NeurIPS 2025：弱验证器合奏收缩生成-验证差距 14.5%）；
// BoN-MAV（arXiv:2502.20379：扩展验证器数量比扩展采样数量更有效）；
// bBoN（轨迹级行为验证器 ⇒ OSWorld-Verified 首超人类）。沙箱形态已在
// dreamSearch.scoreRehearsal 服役（排练证据合奏）；本器官是 **journal 侧**
// 的对偶：真机轨迹的四层验证栈证据（effect_detected / noop / FAILED /
// GUARD_BLOCKED）合成一个 [0,1] 轨迹分 —— v1 **observational**（只进
// self_diagnose 报告与遥测，不拦截不择优 —— 拦截权在既有闸门，选择权
// 待电池数据拟合权重后接入 planBeam/dreamSearch 的先验面）。
//
// 合奏分 v1（权重为出册等权族的工程先验，电池 v2 多轮数据到位后经
// 标定原子换血 —— 证-1 双轨制的后续批次）：
//   · effectRate   0.5 —— 动作有效比率（四层验证栈的正证据主面）
//   · successRate  0.3 —— 状态协议成功率（resultContract 的五态裁决）
//   · noopPenalty  0.2 —— 无效动作占比的罚面（烧钱不产出）
//   · guardBlocks  罚 0.1×min(n,3)/3 —— 守卫拦截是早期预警（轻度罚：
//   拦截本身是系统在工作，不是失败）
// 无动作条目（纯观察/标记流）⇒ 组件 null + score null（诚实缺席 ——
// 没有可验证的东西就不打分）。纯函数、确定性。

import type { JournalEntry } from '../journal';

// ─── Γ-1 权重双轨（M4 收官批）：拟合值装载面（与 calibration 双轨同律）───
//
// 缺省 = 出册等权族（零回归）；拟合产物（bench/fit-shape.mjs 消费
// ensembleFit.fitEnsembleWeights 产出）经 applyEnsembleWeights 装载；
// driftReport 披露换血幅度（self_diagnose/审计面）。

import { CANONICAL_WEIGHTS, type EnsembleWeights } from '../ensembleFit';

let activeWeights: EnsembleWeights = { ...CANONICAL_WEIGHTS };

/** 装载拟合权重（域执法：负值/NaN 拒绝 —— 坏拟合不上岗） */
export function applyEnsembleWeights(w: Partial<EnsembleWeights>): { applied: boolean; reason?: string } {
  const merged = { ...activeWeights, ...w };
  const vals = [merged.effectRate, merged.successRate, merged.antiNoop, merged.guardPenalty];
  if (vals.some(v => typeof v !== 'number' || !Number.isFinite(v) || v < 0)) {
    return { applied: false, reason: 'weights must be finite non-negative' };
  }
  activeWeights = merged;
  return { applied: true };
}

/** 回退出册权重（测试隔离/卸载共用） */
export function resetEnsembleWeights(): void {
  activeWeights = { ...CANONICAL_WEIGHTS };
}

export function activeEnsembleWeights(): EnsembleWeights {
  return { ...activeWeights };
}

export interface EnsembleDriftEntry {
  key: keyof EnsembleWeights;
  canonical: number;
  active: number;
  driftPct: number;
}

/** 换血披露：与出册权重的偏离（>30% 即值得在 self_diagnose 说出来） */
export function ensembleWeightDrift(): EnsembleDriftEntry[] {
  return (Object.keys(CANONICAL_WEIGHTS) as Array<keyof EnsembleWeights>).map(key => {
    const canonical = CANONICAL_WEIGHTS[key];
    const active = activeWeights[key];
    return {
      key, canonical, active,
      driftPct: Math.round(Math.abs(active - canonical) / canonical * 1000) / 10,
    };
  });
}

export interface EnsembleComponents {
  actions: number;
  effectRate: number | null;
  successRate: number | null;
  noopRate: number | null;
  guardBlocks: number;
}

export interface TrajectoryScore {
  /** null = 证据缺席（无动作条目）—— 不打分是诚实，0 分是判决 */
  score: number | null;
  components: EnsembleComponents;
}

/** 轨迹合奏打分（纯函数）：journal 切片 → [0,1] + 分项披露 */
export function scoreTrajectory(entries: readonly JournalEntry[]): TrajectoryScore {
  const actions = entries.filter(e => e.tool !== 'GUARD_BLOCKED' && e.status !== 'MARKER');
  const guardBlocks = entries.filter(e => e.tool === 'GUARD_BLOCKED').length;
  if (actions.length === 0) {
    return {
      score: null,
      components: { actions: 0, effectRate: null, successRate: null, noopRate: null, guardBlocks },
    };
  }
  const detected = actions.filter(a => a.effect_detected === true).length;
  const noop = actions.filter(a => a.effect_detected === false).length;
  const ok = actions.filter(a => a.status === 'SUCCESS').length;
  const effectRate = detected / actions.length;
  const noopRate = noop / actions.length;
  const successRate = ok / actions.length;
  const w = activeEnsembleWeights();
  const guardPenalty = w.guardPenalty * Math.min(guardBlocks, 3) / 3;
  const raw = w.effectRate * effectRate + w.successRate * successRate + w.antiNoop * (1 - noopRate) - guardPenalty;
  const score = Math.max(0, Math.min(1, raw));
  return {
    score: Math.round(score * 1000) / 1000,
    components: {
      actions: actions.length,
      effectRate: Math.round(effectRate * 1000) / 1000,
      successRate: Math.round(successRate * 1000) / 1000,
      noopRate: Math.round(noopRate * 1000) / 1000,
      guardBlocks,
    },
  };
}

/** 一行式读数（self_diagnose/遥测的紧凑展示面） */
export function trajectoryReading(t: TrajectoryScore): string {
  if (t.score === null) {
    return `verifier-ensemble: no verifiable actions in window (${t.components.guardBlocks} guard block(s))`;
  }
  const c = t.components;
  // 读数披露实际生效的权重族（applyEnsembleWeights 换血后不再是出册
  // 0.5/0.3/0.2 —— 读数与打分同源，否则观测面谎报公式）
  const w = activeEnsembleWeights();
  return `verifier-ensemble: ${t.score} = ${w.effectRate}×effect(${c.effectRate}) + ${w.successRate}×success(${c.successRate}) ` +
    `+ ${w.antiNoop}×anti-noop(${c.actions > 0 ? Math.round((1 - (c.noopRate ?? 0)) * 1000) / 1000 : 0}) ` +
    `- guards(${c.guardBlocks}) over ${c.actions} action(s)`;
}
