// src/deliberation/replan.ts
// Γ 纪元（Γ-4 诊断重规划 · M2 战役编-2）：fail-fast 升格为有界重规划。
//
// 学术依据：AgentDebug（arXiv:2509.25370：五层错误分类 + 迭代恢复，
// ALFWorld/GAIA/WebShop ≤+26% rel）；Kamoi TACL 2024（内在自我纠错通常
// 失败 —— 纠错必须以**世界回击**为外部反馈）。本器官的反馈源是 Actor 的
// 失败回执（世界说了什么）而非模型自省 —— 「上次死于 X，避开 Y」的失败
// 条件化重规划。预算有界（缺省 0 = 零回归 fail-fast）：两次重规划后仍失败
// ⇒ 诚实中止（无限重试是烧钱，不是韧性）。
//
// 纯函数岛纪律：buildReplanPrompt / extractFailureReason 纯函数。
import type { SubTask } from '../planner';

/** 从 Actor 回执提取失败原因（[FAILED] 后的首句 —— 世界回击的摘要） */
export function extractFailureReason(actorResult: string): string {
  const m = actorResult.match(/\[FAILED\]\s*(.+)/);
  if (!m) return actorResult.slice(0, 160);
  return m[1].trim().slice(0, 200);
}

/**
 * 失败条件化重规划提示（纯函数）。三段式：
 *   ① 原始需求 + 已完成事实（新计划不得重做已完成步骤 —— 增量语义）；
 *   ② 失败 autopsy（世界回击：死于什么；教训：避开什么）；
 *   ③ 剩余工作（未被完成的原始子任务 —— 供参考但不强制照抄，
 *      重规划允许换路径，这正是重规划存在的意义）。
 */
export function buildReplanPrompt(
  userPrompt: string,
  completedActions: readonly string[],
  failedAction: string,
  failureReason: string,
  remainingActions: readonly string[],
  replanIndex: number,
): string {
  const done = completedActions.length > 0
    ? completedActions.map((a, i) => `  ${i + 1}. ${a}`).join('\n')
    : '  （无）';
  const remain = remainingActions.length > 0
    ? remainingActions.map(a => `  - ${a}`).join('\n')
    : '  （无 —— 失败的是最后一步）';
  return [
    `【重规划请求 #${replanIndex}】以下复杂任务执行中失败，请重新拆解**尚未完成的部分**。`,
    '',
    `原始需求：${userPrompt}`,
    '',
    '已完成（不要重做这些步骤，新计划从剩余工作开始）：',
    done,
    '',
    `失败步骤：「${failedAction}」`,
    `世界回击（失败原因）：${failureReason}`,
    '教训：新计划必须避开导致上述失败的做法（换路径/换工具/换前置条件），不要原样重试已失败的步骤。',
    '',
    '原始计划中尚未执行的步骤（参考，可重组）：',
    remain,
    '',
    '输出格式与首次规划相同：JSON 数组 [{"id":1,"action":"...","deps":[]}]，只含剩余工作。',
  ].join('\n');
}
