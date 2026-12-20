// src/workflowInduce.ts
// Λ 纪元（Λ-2 工作流归纳 · 忆-3 预留 LLM 空槽的真实现）：
// 成功轨迹 → LLM 离线归纳参数化工作流伪代码 → knowledgeBase 'workflow' 层。
//
// 学术依据：AWM（arXiv:2409.07429：轨迹→可复用工作流伪代码，WebArena
// +51.1% rel）；ExpeL（长程操作宜轨迹/程序形态——并用最佳）；ACE 的
// 「生成」模块。与技能库（动作序列宏）**双形态并存**（Mem^p 双粒度）：
// 工作流是给 LLM 读的自然语言伪代码 + 槽位（可作 few-shot 范例与
// planner 建议），技能是给确定性执行器的步序列——一个供读、一个供跑。
//
// 诚实律：
//   · 归纳失败/形状不合法 ⇒ null（诚实缺席——绝不把散文伪装成工作流）；
//   · 伪代码必须可溯源（步号引用轨迹里的工具名——防伪因果，与教训层同律）；
//   · 离线作业（任务终局触发、可关）—— 不占动作链路的关键路径。

export interface WorkflowCard {
  name: string;
  description: string;
  /** ≤600 字符的编号伪代码（每步引用轨迹中的工具名） */
  pseudo: string;
  /** 参数槽名（供下次调用绑定） */
  slots: string[];
}

export const WF_NAME_MAX = 40;
export const WF_DESC_MAX = 120;
export const WF_PSEUDO_MAX = 600;
export const WF_SLOTS_MAX = 6;
export const WF_SLOT_NAME_MAX = 24;

/** 归纳提示（纯函数）：约束 = 编号伪代码/工具名溯源/槽位显式/结构不确定即拒 */
export function buildWorkflowPrompt(task: string, trajectoryDigest: string): string {
  return [
    '你是一个桌面自动化工作流归纳器。以下是刚成功完成的任务及其动作轨迹摘要（一行一动：tool@status±effect）。',
    '请把它归纳为一条**可复用的工作流伪代码**，规则：',
    `1. 输出严格 JSON：{"name": "≤${WF_NAME_MAX}字符", "description": "≤${WF_DESC_MAX}字符", "pseudo": "编号步骤", "slots": ["槽位名"]}`,
    `2. pseudo ≤${WF_PSEUDO_MAX}字符，每步以数字编号开头，且**必须引用轨迹中实际出现的工具名**（如 click_mouse/type_text）——没有证据的步骤是伪因果，禁止编造；`,
    '3. 任务特定的值（文件名/网址/搜索词）抽象为槽位并在 pseudo 中以 {槽位名} 引用，槽位列进 slots（≤6 个）；',
    '4. 轨迹若无清晰可复用结构（步数过少/纯探索），输出 {"refuse": "原因"} —— 拒绝归纳是诚实，硬凑是债。',
    '',
    `任务：${task}`,
    '',
    `轨迹摘要：${trajectoryDigest}`,
  ].join('\n');
}

/** 形状验证（纯函数）：预算域 + 工具名溯源（pseudo 至少引用一个真实工具词根） */
export function validateWorkflow(raw: string): { ok: boolean; card?: WorkflowCard; reason?: string } {
  let obj: any;
  try {
    obj = JSON.parse(raw.trim().replace(/^```(json)?/g, '').replace(/```$/g, '').trim());
  } catch {
    return { ok: false, reason: 'non-JSON output' };
  }
  if (obj?.refuse) return { ok: false, reason: `refused: ${String(obj.refuse).slice(0, 80)}` };
  const name = typeof obj?.name === 'string' ? obj.name.trim() : '';
  const description = typeof obj?.description === 'string' ? obj.description.trim() : '';
  const pseudo = typeof obj?.pseudo === 'string' ? obj.pseudo.trim() : '';
  const slots = Array.isArray(obj?.slots)
    ? obj.slots.filter((s: unknown) => typeof s === 'string' && s.trim()).map((s: string) => s.trim().slice(0, WF_SLOT_NAME_MAX))
    : [];
  if (!name || name.length > WF_NAME_MAX) return { ok: false, reason: 'name missing or over budget' };
  if (!description || description.length > WF_DESC_MAX) return { ok: false, reason: 'description missing or over budget' };
  if (pseudo.length < 20 || pseudo.length > WF_PSEUDO_MAX) return { ok: false, reason: `pseudo out of budget (${pseudo.length})` };
  if (!/^\s*1[.、)]/.test(pseudo)) return { ok: false, reason: 'pseudo must start with numbered steps' };
  // 工具名溯源：至少引用一个真实工具词根（防编造步骤）
  const TOOL_ROOTS = /(click|type|scroll|hotkey|drag|switch|screenshot|find_text|read_text|zoom|open_url|skill)/;
  if (!TOOL_ROOTS.test(pseudo)) return { ok: false, reason: 'pseudo cites no real tool (anti-fabrication)' };
  if (slots.length > WF_SLOTS_MAX) return { ok: false, reason: `too many slots (${slots.length})` };
  return { ok: true, card: { name, description, pseudo, slots } };
}

/**
 * 归纳编排（薄编排）：chat 缺席/抛错/验证失败/模型拒绝 ⇒ null（诚实缺席）。
 * 成功 ⇒ WorkflowCard（调用方入 knowledgeBase 'workflow' 层）。
 */
export async function induceWorkflow(
  chat: (system: string, user: string) => Promise<string>,
  task: string,
  trajectoryDigest: string,
): Promise<WorkflowCard | null> {
  try {
    const raw = await chat(
      '你是工作流归纳器：只输出严格 JSON（或 {"refuse": "..."}）。',
      buildWorkflowPrompt(task, trajectoryDigest),
    );
    const v = validateWorkflow(raw);
    return v.ok ? v.card! : null;
  } catch {
    return null;
  }
}
