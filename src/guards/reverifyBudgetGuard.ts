// src/guards/reverifyBudgetGuard.ts
// ΑΚΜΗ-1（复核预算守卫）：终局复核经济学的执法面 —— R33 在案① 的修法半二。
//
// 病灶（r33a 实录）：判据已 verify 后模型反复 find_text/zoom_inspect/read_text
// 同一目标 —— 每轮复核都是真金白银（截图/OCR/等待），信息增益为零，烧穿
// 10min 钳制档。防死循环守卫（repeatActionGuard）只管 ACTION_TOOLS —— 复核类
// 观察工具不在其管辖，正当：读屏是合法侦察。本守卫不改那个边界，只拦一种
// 精确形态：**已证事实的复核**（verifiedFacts 账上命中的判据/动作点）。
//
// 拦截律（精确匹配，宁漏勿杀）：
//   · find_text(keyword)：keyword 与已证判据文本（去 text:/change:/… 前缀）
//     模糊互含（fuzzyIncludes 双向 —— OCR 容差与 R-1 模糊层同律）⇒ 拦；
//   · zoom_inspect(x,y) / read_text(x,y)：与已证动作点 Chebyshev 距 ≤0.12
//     （归一化 ≈1080p 上 ~130px —— 同一控件簇）⇒ 拦；无坐标（全屏 read）⇒ 不拦；
//   · take_screenshot 永不拦（基础观察面 + 逃生门 —— 拦截话术明示可改道）；
//   · 事实新鲜度 = TTL（15min）内 + 同会话 + 同 surface（缺席仅匹配旧主屏）。
//     诚实边界：守卫执行点无当前世界
//     指纹可比（指纹同屏律在锚点级 lookup 消费面执法 —— 那里指纹在手）；
//     TTL 内世界大变（弹窗/切窗）的极端情形由拦截话术的 take_screenshot
//     逃生门兜底（模型确需新视界时零成本改道）。
//
// 拦截即完成信号（ΑΚΜΗ-2 同律话术）：ALREADY VERIFIED + 证据回指 + 决定性
// 指引（推进下一子任务 / 全判据已满足即报告完成）—— 复核被拦截时模型拿到
// 的不是拒绝，是「这一步已经做完了」的世界证词。
import type { Context } from '@deepseek-ai/cordis';
import { onToolPre } from './hooks';
import { listVerifiedFacts, VERIFIED_FACT_TTL_MS, type VerifiedFact } from '../verifiedFacts';
import { fuzzyIncludes } from '../fuzzy';

/** 近点匹配半径（归一化 Chebyshev）—— 同一控件簇（模块内立法常量，不外溢） */
const REVERIFY_POINT_RADIUS = 0.12;

/** 拦截话术（完成信号）：证据回指 + 决定性指引 + 逃生门 */
function reverifyBlocked(fact: VerifiedFact, tool: string, via: string): string {
  const crit = fact.criterion.replace(/^(text|change|effect|typed):/, '') || fact.criterion;
  return `[Guard Blocked]: ALREADY VERIFIED — criterion "${crit}" was confirmed by world evidence ` +
    `(${fact.evidenceRef || 'verified action'}, fact #${fact.id}) and remains fresh in this session${fact.surface !== undefined ? ` on ${fact.surface}` : ''}. ` +
    `Re-running ${tool} (${via}) burns budget without new information — do NOT re-verify. ` +
    `Proceed to the NEXT subtask/action; if all criteria are met, report task completion NOW. ` +
    `(If you truly need a fresh look at the world state, take_screenshot is not restricted.)`;
}

/** 判据文本匹配（纯函数）：keyword 与已证判据模糊互含 */
function factMatchesKeyword(fact: VerifiedFact, keyword: string): boolean {
  const kw = typeof keyword === 'string' ? keyword.trim() : '';
  if (!kw) return false;
  const bare = fact.criterion.replace(/^(text|change|effect|typed):/, '');
  if (!bare) return false;
  // 双向模糊互含：模型用更短/更长/OCR 近似的词找同一目标都算复核
  return fuzzyIncludes(kw, bare) || fuzzyIncludes(bare, kw);
}

/** 近点匹配（纯函数）：已证动作点与查询点 Chebyshev 距 ≤ 半径 */
function factMatchesPoint(fact: VerifiedFact, x: number, y: number): boolean {
  if (!fact.point) return false;
  if (!Number.isFinite(x) || !Number.isFinite(y)) return false;
  return Math.max(Math.abs(fact.point.x - x), Math.abs(fact.point.y - y)) <= REVERIFY_POINT_RADIUS;
}

export function registerReverifyBudgetGuard(ctx: Context, clock: () => number = Date.now): void {
  onToolPre(ctx, async (call, next) => {
    try {
      const name = call?.name;
      if (name !== 'find_text' && name !== 'zoom_inspect' && name !== 'read_text') return next();
      const sessionId = typeof call.sessionId === 'string' && call.sessionId ? call.sessionId : '_anon';
      const surface = typeof (call.args ?? {}).surface === 'string' ? (call.args as { surface: string }).surface : undefined;
      const now = clock();
      const fresh = listVerifiedFacts(sessionId).filter(f =>
        f.surface === surface && now - f.at >= -60_000 && now - f.at <= VERIFIED_FACT_TTL_MS);
      if (fresh.length === 0) return next();

      if (name === 'find_text') {
        const keyword = (call.args ?? {}).keyword;
        if (typeof keyword !== 'string' || !keyword.trim()) return next();
        const hit = fresh.find(f => factMatchesKeyword(f, keyword));
        return hit ? reverifyBlocked(hit, 'find_text', `keyword="${keyword.slice(0, 40)}"`) : next();
      }

      // zoom_inspect / read_text：近点匹配（无坐标 ⇒ 新侦察，放行）
      const { x, y } = call.args ?? {};
      if (typeof x !== 'number' || typeof y !== 'number') return next();
      const hit = fresh.find(f => factMatchesPoint(f, x, y));
      return hit
        ? reverifyBlocked(hit, name as string, `point=(${x.toFixed(3)},${y.toFixed(3)})`)
        : next();
    } catch {
      return next(); // 防御式：守卫故障 ⇒ 放行（宁漏勿杀 —— 与 repeatActionGuard 同律）
    }
  });
}
