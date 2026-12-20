// src/lessonWriter.ts
// Λ 纪元（Λ-3 tips 教训层 · M2 战役忆-2）：任务终局的教训双写（成败皆写）。
//
// 学术依据：Mobile-Agent-E（tips + shortcuts 双层经验，+22pp abs）；
// ExpeL（文字洞见宜搜索型、轨迹宜长程操作——并用最佳）；Kamoi TACL 2024
//（无外部反馈的自我总结不可信——**教训必须引用 journal 里的具体证据**，
// 这里的证据源是执行轨迹里的步号/工具/验证结果，不是模型自省）。
//
// 形态：≤160 字符的单条教训文本（「Edge 的下载栏会遮挡底部元素，先滚一屏」），
// 写入 failureMemory 正区（tips）—— match_skill 输出从「负对照警告」升格为
// 「正负教训区」。验证律：长度域内 + 必须引用步号/工具证据（防伪因果）。
// 纯函数岛纪律：buildPrompt/validate 纯函数；writeLesson 薄编排（注入 chat）。

export const LESSON_MIN_CHARS = 8;
export const LESSON_MAX_CHARS = 160;

/** 教训提示（纯函数）：约束 = 简短、引用证据、成败皆可写、不装因果 */
export function buildLessonPrompt(taskDigest: string): string {
  return [
    '你是一个桌面自动化智能体的教训提炼器。以下是刚结束任务的执行轨迹摘要。',
    '请输出**一条**可复用的教训（tip），规则：',
    `1. 长度 ${LESSON_MIN_CHARS}-${LESSON_MAX_CHARS} 字符，单条，不要列表不要解释；`,
    '2. 必须引用轨迹中的具体证据（工具名或步号，如 click_mouse/Task #2）——没有证据支撑的总结是伪因果，拒绝输出；',
    '3. 面向未来同类任务的可操作建议（先做什么/避开什么），成败经验皆可；',
    '4. 直接输出教训文本本身，不要前后缀。',
    '',
    taskDigest,
  ].join('\n');
}

/** 教训验证（纯函数）：长度域 + 证据引用（数字步号或常见工具名词根） */
export function validateLesson(raw: string): { ok: boolean; lesson?: string; reason?: string } {
  const lesson = (raw ?? '').trim().replace(/^["'「『]|["'」』]$/g, '').trim();
  if (lesson.length < LESSON_MIN_CHARS) return { ok: false, reason: `too short (<${LESSON_MIN_CHARS})` };
  if (lesson.length > LESSON_MAX_CHARS) return { ok: false, reason: `too long (>${LESSON_MAX_CHARS})` };
  const citesEvidence = /\d|screenshot|click|type|scroll|hotkey|drag|switch|skill|replan|窗口|步|截图|点击|输入/i.test(lesson);
  if (!citesEvidence) return { ok: false, reason: 'no step/tool evidence cited (anti-pseudo-causality)' };
  return { ok: true, lesson };
}

/** 提炼教训（薄编排）：chat 缺席/抛错/验证失败 ⇒ null（诚实缺席，不阻塞主流程） */
export async function writeLesson(
  chat: (system: string, user: string) => Promise<string>,
  taskDigest: string,
): Promise<string | null> {
  try {
    const raw = await chat(
      '你是教训提炼器：只输出一条简短、有证据引用的可复用教训文本。',
      buildLessonPrompt(taskDigest),
    );
    const v = validateLesson(raw);
    return v.ok ? v.lesson! : null;
  } catch {
    return null;
  }
}
