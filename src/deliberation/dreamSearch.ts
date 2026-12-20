// src/deliberation/dreamSearch.ts
// Γ 纪元（Γ-3 梦境搜索 · M2 战役沙-3）：验证器从法官升格为教练的压轴件。
//
// 学术依据：WebDreamer/WMA（TMLR 2025：执行前用世界模型模拟候选动作再打分）；
// MobileDreamer（arXiv:2602.16855：结构化草图胜像素世界模型）；bBoN（验证器
// > 采样数）。本项目独有形态：**零幻觉模拟器** —— 候选动作序列在沙箱的
// 铸币世界（sandbox/mint 从真机证据铸造的确定性控件集）里排练，ioMutex
// 约束下的单躯体在梦里获得并行性。前沿用 LLM 幻觉当世界模型；我们的梦
// 用已验证的世界碎片拼成。
//
// Γ-1（验证器合奏）的沙箱形态 v1 —— scoreRehearsal：确定性合奏打分：
//   · verdict 主分（passed 0.6 / degraded 0.3 / failed·aborted 0）
//   · 步通过率 0.3（effectDetected ∨ expectationMet 计通过）
//   · 期望锚定加分 0.1（声明了 expect 且全中 —— L4 是最强证据层）
// 分项披露可审计；后续纪元把 journal 侧验证栈并入合奏（权重拟合）。
//
// 诚实边界（梦境的执法边界 —— 本器官最重要的立法）：
//   梦只裁决**交互结构**（点哪个控件、按什么顺序、输入到哪），绝不裁决
//   **语义后果**（邮件内容对不对、数据删了能不能恢复）。结构性平局 ⇒
//   abstain；证据层不完整（degraded-only）⇒ abstain；全部失败 ⇒ abstain
//   并如实报告（排练证据保留 —— 排除死路本身是情报）。梦话不当证据。
//
// 纯函数岛纪律：scoreRehearsal/dreamSearch 依赖全注入（rehearse 槽测试
// 注入桩；生产由沙箱引擎供血）。

import type { ActionChain, RehearsalOutcome, SandboxAction, VirtualWidget } from '../sandbox/types';

export interface DreamCandidate {
  id: string;
  /** 一句话策略（审计面 —— 排名披露随行） */
  description: string;
  actions: SandboxAction[];
}

export interface DreamInput {
  /** 子任务描述（审计与日志面） */
  task: string;
  /** 铸币世界（sandbox/mint 从真机证据铸造；空 = 无梦可做） */
  scene: VirtualWidget[];
  candidates: DreamCandidate[];
  budgetMs?: number;
  entrySceneFingerprint?: string;
}

export interface DreamRankEntry {
  id: string;
  description: string;
  score: number;
  verdict: RehearsalOutcome['verdict'];
  stepsPassed: number;
  stepsTotal: number;
  failedAtIndex: number | null;
  expectationMet: number | null;
  layers: string[];
}

export interface DreamVerdict {
  /** false = abstain（梦不能裁决 —— 调用方回到真机探索，梦话不当证据） */
  decidable: boolean;
  reason: string;
  ranking: DreamRankEntry[];
  winner: string | null;
}

/** Γ-1 v1：排练回执 → [0,1] 合奏分（确定性，分项披露见头注） */
export function scoreRehearsal(o: RehearsalOutcome): { score: number; stepsPassed: number; stepsTotal: number } {
  const stepsTotal = o.steps.length;
  const stepsPassed = o.steps.filter(s => s.effectDetected === true || s.expectationMet === true).length;
  const base = o.verdict === 'passed' ? 0.6 : o.verdict === 'degraded' ? 0.3 : 0;
  const stepRate = stepsTotal > 0 ? stepsPassed / stepsTotal : 0;
  const declared = o.steps.filter(s => s.expectationMet !== null);
  const metAll = declared.length > 0 && declared.every(s => s.expectationMet === true);
  const score = Math.max(0, Math.min(1, base + 0.3 * stepRate + (metAll ? 0.1 : 0)));
  return { score: Math.round(score * 1000) / 1000, stepsPassed, stepsTotal };
}

function toRankEntry(c: DreamCandidate, o: RehearsalOutcome): DreamRankEntry {
  const s = scoreRehearsal(o);
  return {
    id: c.id,
    description: c.description,
    score: s.score,
    verdict: o.verdict,
    stepsPassed: s.stepsPassed,
    stepsTotal: s.stepsTotal,
    failedAtIndex: o.failedAtIndex,
    expectationMet: o.steps.some(st => st.expectationMet === true)
      ? o.steps.filter(st => st.expectationMet === true).length : null,
    layers: [...o.verificationLayers],
  };
}

/**
 * 梦境搜索：K 条候选在铸币世界里排练 → 合奏打分排名 → 胜者或诚实 abstain。
 * rehearse 槽 = 沙箱引擎的排练面（测试注入桩）。确定性平局判决：分同 ⇒
 * 候选序（先到者胜 —— 测试可断言）。
 */
export async function dreamSearch(
  rehearse: (chain: ActionChain) => Promise<RehearsalOutcome>,
  input: DreamInput,
): Promise<DreamVerdict> {
  const { task, scene, candidates, budgetMs, entrySceneFingerprint } = input;

  if (!candidates || candidates.length === 0) {
    return { decidable: false, reason: 'no candidates to dream', ranking: [], winner: null };
  }
  if (!scene || scene.length === 0) {
    return { decidable: false, reason: 'no minted scene — dreams need world evidence (call mint first)', ranking: [], winner: null };
  }

  const ranked: DreamRankEntry[] = [];
  for (let i = 0; i < candidates.length; i++) {
    const c = candidates[i];
    const chain: ActionChain = {
      id: `dream-${i}-${c.id}`,
      actions: c.actions,
      budgetMs,
      entrySceneFingerprint,
      origin: 'manual',
      virtualScene: scene,
    };
    const outcome = await rehearse(chain);
    ranked.push(toRankEntry(c, outcome));
  }
  ranked.sort((a, b) => b.score - a.score);

  const top = ranked[0];
  if (top.score <= 0) {
    return {
      decidable: false,
      reason: `all ${ranked.length} candidates failed in the dream (widget world rejects every route) — ruling out dead ends is intel, not a verdict`,
      ranking: ranked, winner: null,
    };
  }
  const runnerUp = ranked[1];
  if (runnerUp && Math.abs(runnerUp.score - top.score) < 1e-9 && top.score >= 0.6) {
    return {
      decidable: false,
      reason: 'structural tie at the top — dreams judge interaction structure, NEVER semantics; both routes work in the widget world',
      ranking: ranked, winner: null,
    };
  }
  if (top.score < 0.6) {
    return {
      decidable: false,
      reason: `best dream evidence is degraded (score ${top.score} < 0.6, verification layers incomplete) — abstaining rather than guessing`,
      ranking: ranked, winner: null,
    };
  }
  return {
    decidable: true,
    reason: `winner rehearsed cleanly in the minted world (score ${top.score}, ${top.stepsPassed}/${top.stepsTotal} steps, layers: ${top.layers.join(',') || 'none'}) — interaction structure verified; semantic consequences remain for the real machine`,
    ranking: ranked,
    winner: top.id,
  };
}
