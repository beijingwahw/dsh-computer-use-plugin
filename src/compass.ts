// src/compass.ts
// Σ 纪元（Σ-4 罗盘）：planner 第一次看海图 —— Θ 造好的 route() 世界图景
// 接进任务拆解决策面。
//
// 旧况：worldModel 与 actionDynamics 都有 route()（Dijkstra 比特最短路，
// Θ-2），self_diagnose 也有 bestRouteDigest 观测面 —— 但 planner 拆解
// 任务时是睁眼瞎：start_complex_task 只把裸 userPrompt 递给规划 LLM，
// 历史积累的转移统计从不参与决策。GENESIS「缝隙诚实」明载：意图→目标
// 场景型的映射待自己的纪元 —— 本器官就是那个纪元。
//
// 意图→目标映射的载体是 Σ-4 的场景命名（actionDynamics.labelType）：没有
// 标签，typeId（scene-N）是 LLM 读不懂的黑话；有了标签，"打开设置并切换
// 深色模式"能匹配到 "scene-7 (dark mode toggle)" —— 词面重合即候选目标。
//
// 诚实边界（与 foresee 同律）：无类型/无标签/词面不交/无已知路线 ⇒ null
// （诚实的无知 —— 罗盘没画过的海不装懂）。建议只披露不指挥：以「历史
// 转移统计」的身份进入规划提示，拆解权仍在规划 LLM（前额叶出意见，
// 不 seizure 运动皮层）。
import { actionDynamics, labelTokens } from './actionDynamics';
import type { WorldRoute } from './worldGraph';

/** 罗盘建议的形状（面向规划的紧凑文本 —— Token 预算律） */
export interface CompassAdvice {
  /** 当前场景（带名；无判归 ⇒ null —— 罗盘不知道船在哪） */
  currentType: string | null;
  /** 意图命中的候选目标场景（词面重合降序，≤2） */
  candidates: Array<{ typeId: string; label: string; overlap: number }>;
  /** 当前场景 → 候选的已知路线（null = 没画过这条海图） */
  routes: Array<{ target: string; route: WorldRoute | null }>;
  /** 进规划提示的最终文本（null = 诚实无知，不浪费 Token） */
  text: string | null;
}

/** 候选目标上限 */
const CANDIDATE_CAP = 2;
/** 建议文本长度上限（规划提示的 Token 预算律） */
const ADVICE_TEXT_CAP = 1200;

/**
 * 罗盘主入口（纯读，无副作用）：给定任务意图，从世界图景铸造规划建议。
 *
 * 判决序：
 *   ① 当前场景缺席 ⇒ null（不知道船在哪，海图再好也没法导航）；
 *   ② 意图词面 × 类型标签重合打分 —— 取 top 候选（≤2）；无候选 ⇒ null；
 *   ③ 逐候选 route()（Θ-2 有效视图定价）；全部无路线 ⇒ 仍出建议
 *      （"目标可认但无已知路线"本身是有价值的航海情报 —— 模型知道
 *      这段要自己探索，且事后 observe 会让下一次有图可查）。
 */
export function worldAdvice(intent: string, now: number = Date.now()): CompassAdvice | null {
  const current = actionDynamics.currentType();
  if (!current) return null;

  const intentTokens = new Set(labelTokens(intent ?? ''));
  if (intentTokens.size === 0) return null;

  const digest = actionDynamics.stats(now);
  if (digest.types === 0 || digest.transitions === 0) return null;

  const scored: Array<{ typeId: string; label: string; overlap: number }> = [];
  // 意图 → 候选目标：标签词面重合（标签缺席的类型不参选 —— 无名者不可指路）
  for (const typeId of actionDynamics.labeledTypeIds()) {
    if (typeId === current) continue;
    const label = actionDynamics.typeLabel(typeId);
    if (!label) continue;
    let overlap = 0;
    for (const tok of labelTokens(label)) {
      if (intentTokens.has(tok)) overlap += 1;
    }
    if (overlap > 0) scored.push({ typeId, label, overlap });
  }
  if (scored.length === 0) return null;
  scored.sort((a, b) => b.overlap - a.overlap || a.typeId.localeCompare(b.typeId));
  const candidates = scored.slice(0, CANDIDATE_CAP);

  const routes = candidates.map(c => ({
    target: c.typeId,
    route: actionDynamics.route(current, c.typeId, now),
  }));

  return { currentType: current, candidates, routes, text: renderAdvice(current, candidates, routes) };
}

/** 建议文本渲染（纯函数）：统计身份披露 + 路线情报 + 诚实边界声明 */
function renderAdvice(
  current: string,
  candidates: Array<{ typeId: string; label: string; overlap: number }>,
  routes: Array<{ target: string; route: WorldRoute | null }>,
): string | null {
  const named = (id: string, label?: string) => {
    const l = label ?? actionDynamics.typeLabel(id);
    return l ? `${id} "${l}"` : id;
  };
  const lines: string[] = [
    '[WORLD-MODEL ADVICE — learned screen-transition statistics from past sessions; informational, not commands]',
    `Current scene: ${named(current)}`,
  ];
  for (const c of candidates) {
    lines.push(`Intent-relevant scene type: ${named(c.typeId, c.label)} (label overlap ${c.overlap})`);
  }
  for (const r of routes) {
    if (r.route && r.route.steps.length > 0) {
      const hops = r.route.steps
        .map(s => `${named(s.from)} -[${s.action} p=${s.successProb}]-> ${named(s.to)}`)
        .join(' ');
      lines.push(`Known route ${named(current)} -> ${named(r.target)}: ${hops} (weakest edge n=${r.route.evidence})`);
    } else {
      lines.push(`No known route yet ${named(current)} -> ${named(r.target)} — this leg needs exploration; verify each step by its effect anchor.`);
    }
  }
  lines.push('Use the routes as prior expectations: prefer steps with strong history, but always confirm with the effect verification each tool returns.');
  const text = lines.join('\n');
  return text.length <= ADVICE_TEXT_CAP ? text : text.slice(0, ADVICE_TEXT_CAP) + '…';
}
