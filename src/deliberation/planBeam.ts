// src/deliberation/planBeam.ts
// Γ 纪元（Γ-2 计划级 Best-of-N · M2 战役编-1）：验证器从法官升格为教练。
//
// 学术依据：BoN-MAV（arXiv:2502.20379「扩展验证器 > 扩展采样」）；Agent S3
// wide scaling（轨迹级 BoN + 仲裁，LLM 调用 −52% 的扁平路线）；bBoN（轨迹级
// 行为验证器把 OSWorld-Verified 推过人类基线）。本器官是它们的推理时微缩：
// planner 的单次拆解升格为 breadth 份候选 → **symbolic 评估**（零额外 LLM
// 调用）择优执行。
//
// 打分面（全部可披露、可证伪 —— 比特经济学 §5 的计划级形态）：
//   · economy  步骤经济：更短的计划更便宜（Agent S3：少步骤 = 少 LLM 调用）；
//   · skill    技能覆盖：子任务命中高可靠技能 ⇒ 已验证的便宜路径；
//   · world    世界知识：子任务意图在世界图上有低比特路线 ⇒ 已知地形。
//   三面缺席时自动重归一（诚实降级：没有的面不假装有分数）。
//
// 多样性来源：规划立场提示（最少步骤 / 可验证性优先）—— ChatFn 无温度面，
// 立场差异是零成本的采样多样性。breadth=1 ⇒ 逐位旧行为（零回归律：
// 不加立场后缀、不评分、单次调用）。
//
// 纯函数岛纪律：scorePlan/samplePlans 依赖全注入；planner 保持纯函数岛
//（候选是数据，不是依赖）。

import { planTasks, topoSortSubTasks, emitPlanReadyChain, type SubTask, type ChatFn, type PlanTasksOptions } from '../planner';

// ─── 打分面 ───

export interface BeamScoringDeps {
  /** 子任务 → 技能覆盖（缺席 = 无技能面）。score 为匹配分 [0,1]，reliability 为 Laplace 可靠度 */
  skillCoverage?: (subtask: string) => { score: number; reliability: number } | null;
  /** 子任务 → 世界图路线代价（缺席 = 无海图）。bits 越低 = 越是已知路径 */
  routeBits?: (subtask: string) => number | null;
}

export interface PlanScore {
  score: number;
  breakdown: {
    economy: number;
    skill: number | null;
    world: number | null;
    steps: number;
  };
}

/**
 * 计划打分（纯函数）。economy 在候选集内相对最短计划归一（最短 = 1.0），
 * 因此 scorePlan 接受 minSteps 上下文 —— 单独调用时与自身比较（= 1.0）。
 * 权重：economy 0.4 / skill 0.35 / world 0.25（面缺席时按在场权重重归一）。
 */
export function scorePlan(plan: SubTask[], deps: BeamScoringDeps = {}, minSteps?: number): PlanScore {
  const n = plan.length;
  const min = Math.max(1, minSteps ?? n);
  const economy = n <= 0 ? 0 : Math.min(1, min / Math.max(1, n));

  let skill: number | null = null;
  if (deps.skillCoverage && n > 0) {
    let acc = 0;
    for (const t of plan) {
      const hit = deps.skillCoverage(t.action);
      acc += hit ? hit.score * hit.reliability : 0;
    }
    skill = acc / n;
  }

  let world: number | null = null;
  if (deps.routeBits && n > 0) {
    let bits = 0, known = 0;
    for (const t of plan) {
      const b = deps.routeBits(t.action);
      if (b !== null && Number.isFinite(b)) { bits += b; known++; }
    }
    // 已知路线的平均比特 → 知识面分：0 比特 = 1.0，8 比特 = 0.5（饱和参考）
    world = known > 0 ? 1 / (1 + (bits / known) / 8) : 0;
  }

  const faces: Array<{ w: number; v: number }> = [{ w: 0.4, v: economy }];
  if (skill !== null) faces.push({ w: 0.35, v: skill });
  if (world !== null) faces.push({ w: 0.25, v: world });
  const wSum = faces.reduce((s, f) => s + f.w, 0);
  const score = wSum > 0 ? faces.reduce((s, f) => s + f.v * f.w, 0) / wSum : 0;
  return { score: Math.round(score * 1000) / 1000, breakdown: { economy: Math.round(economy * 1000) / 1000, skill, world, steps: n } };
}

// ─── 多样性采样 ───

/** 规划立场提示（多样性来源；v0 = 空 = 逐位旧行为） */
const DIVERSITY_HINTS: readonly string[] = [
  '',
  '\n\n[规划立场：用最少的原子步骤完成 —— 步骤经济优先，能合并的合并，能省略的省略。]',
  '\n\n[规划立场：每一步都应有可观察的完成判据 —— 可验证性优先，宁可多一步验证也不留模糊步骤。]',
  '\n\n[规划立场：优先复用常见的应用内标准路径（菜单/快捷键），避免冷门操作序列。]',
];

export function diversityHint(variant: number): string {
  return DIVERSITY_HINTS[variant % DIVERSITY_HINTS.length];
}

/** 候选去重键：动作文本排序拼接（同计划不同 id/序 = 同键） */
export function planKey(plan: SubTask[]): string {
  return plan.map(t => t.action.trim()).sort().join('||');
}

export interface PlanCandidate {
  plan: SubTask[];
  variant: number;
  score: PlanScore;
}

export interface BeamReport {
  candidates: number;        // 实际产生的非空候选数
  duplicates: number;        // 被合并的重复候选
  chosenVariant: number;
  breakdown: PlanScore['breakdown'];
}

export interface BeamOutcome {
  plan: SubTask[];
  report: BeamReport | null; // breadth=1 ⇒ null（零回归：不评分不披露）
}

/**
 * 计划束：采 breadth 份候选 → symbolic 择优。
 * breadth ≤ 1 ⇒ 单次 planTasks 调用、提示逐位等于旧路径（零回归律）。
 * chat 异常/解析失败按候选缺席处理（planTasks 已内建 Δ-5 的 catch）。
 * 平局判决：分同 ⇒ 步骤少者 ⇒ variant 序小者（确定性 —— 测试可断言）。
 * planOpts（ΠΑΝ-40a 融合）：单宽度 ⇒ 透传 planTasks 第四参；多宽度 ⇒ 选优
 * 后发射一次（每候选发射会重复投喂同一链 —— 诚实缺席优于重复排练）。
 */
export async function runPlanBeam(
  userPrompt: string,
  chat: ChatFn | undefined,
  advice: string | null,
  breadth = 1,
  deps: BeamScoringDeps = {},
  planOpts?: PlanTasksOptions,
): Promise<BeamOutcome> {
  if (!chat) return { plan: [], report: null };
  const width = Math.max(1, Math.floor(breadth));

  if (width === 1) {
    const plan = planOpts
      ? await planTasks(userPrompt, chat, advice, planOpts)
      : await planTasks(userPrompt, chat, advice);
    return { plan, report: null };
  }

  const candidates: PlanCandidate[] = [];
  const seen = new Set<string>();
  let duplicates = 0;
  for (let v = 0; v < width; v++) {
    // 立场提示骑 advice 槽位（buildPlanningPrompt 语义：主需求在前、背景在后）
    const hint = diversityHint(v);
    const advised = advice ? advice + hint : (hint || null);
    const plan = await planTasks(userPrompt, chat, advised);
    if (plan.length === 0) continue;
    const key = planKey(plan);
    if (seen.has(key)) { duplicates++; continue; }
    seen.add(key);
    candidates.push({ plan, variant: v, score: { score: 0, breakdown: { economy: 0, skill: null, world: null, steps: plan.length } } });
  }
  if (candidates.length === 0) return { plan: [], report: null };

  const minSteps = Math.min(...candidates.map(c => c.plan.length));
  for (const c of candidates) c.score = scorePlan(c.plan, deps, minSteps);

  // 确定性 argmax：分 → 步数 → variant
  let best = candidates[0];
  for (const c of candidates) {
    if (c.score.score > best.score.score
      || (c.score.score === best.score.score && c.plan.length < best.plan.length)
      || (c.score.score === best.score.score && c.plan.length === best.plan.length && c.variant < best.variant)) {
      best = c;
    }
  }
  // ΠΑΝ-40a：选优后发射一次（与 planTasks 同一单源义务 —— 旁路收敛）
  emitPlanReadyChain(best.plan, planOpts);
  return {
    plan: best.plan,
    report: {
      candidates: candidates.length,
      duplicates,
      chosenVariant: best.variant,
      breakdown: best.score.breakdown,
    },
  };
}

// ─── 拓扑序复用（beam 产物统一走既有 DAG 执法）───

export { topoSortSubTasks };
