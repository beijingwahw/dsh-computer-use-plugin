import { onToolPre } from './hooks.js';
import { listVerifiedFacts, VERIFIED_FACT_TTL_MS } from '../verifiedFacts.js';
import { fuzzyIncludes } from '../fuzzy.js';
/** 近点匹配半径（归一化 Chebyshev）—— 同一控件簇（模块内立法常量，不外溢） */
const REVERIFY_POINT_RADIUS = 0.12;
/** 拦截话术（完成信号）：证据回指 + 决定性指引 + 逃生门 */
function reverifyBlocked(fact, tool, via) {
    const crit = fact.criterion.replace(/^(text|change|effect|typed):/, '') || fact.criterion;
    return `[Guard Blocked]: ALREADY VERIFIED — criterion "${crit}" was confirmed by world evidence ` +
        `(${fact.evidenceRef || 'verified action'}, fact #${fact.id}) and remains fresh in this session${fact.surface !== undefined ? ` on ${fact.surface}` : ''}. ` +
        `Re-running ${tool} (${via}) burns budget without new information — do NOT re-verify. ` +
        `Proceed to the NEXT subtask/action; if all criteria are met, report task completion NOW. ` +
        `(If you truly need a fresh look at the world state, take_screenshot is not restricted.)`;
}
/** 判据文本匹配（纯函数）：keyword 与已证判据模糊互含 */
function factMatchesKeyword(fact, keyword) {
    const kw = typeof keyword === 'string' ? keyword.trim() : '';
    if (!kw)
        return false;
    const bare = fact.criterion.replace(/^(text|change|effect|typed):/, '');
    if (!bare)
        return false;
    // 双向模糊互含：模型用更短/更长/OCR 近似的词找同一目标都算复核
    return fuzzyIncludes(kw, bare) || fuzzyIncludes(bare, kw);
}
/** 近点匹配（纯函数）：已证动作点与查询点 Chebyshev 距 ≤ 半径 */
function factMatchesPoint(fact, x, y) {
    if (!fact.point)
        return false;
    if (!Number.isFinite(x) || !Number.isFinite(y))
        return false;
    return Math.max(Math.abs(fact.point.x - x), Math.abs(fact.point.y - y)) <= REVERIFY_POINT_RADIUS;
}
export function registerReverifyBudgetGuard(ctx, clock = Date.now) {
    onToolPre(ctx, async (call, next) => {
        try {
            const name = call?.name;
            if (name !== 'find_text' && name !== 'zoom_inspect' && name !== 'read_text')
                return next();
            const sessionId = typeof call.sessionId === 'string' && call.sessionId ? call.sessionId : '_anon';
            const surface = typeof (call.args ?? {}).surface === 'string' ? call.args.surface : undefined;
            const now = clock();
            const fresh = listVerifiedFacts(sessionId).filter(f => f.surface === surface && now - f.at >= -60000 && now - f.at <= VERIFIED_FACT_TTL_MS);
            if (fresh.length === 0)
                return next();
            if (name === 'find_text') {
                const keyword = (call.args ?? {}).keyword;
                if (typeof keyword !== 'string' || !keyword.trim())
                    return next();
                const hit = fresh.find(f => factMatchesKeyword(f, keyword));
                return hit ? reverifyBlocked(hit, 'find_text', `keyword="${keyword.slice(0, 40)}"`) : next();
            }
            // zoom_inspect / read_text：近点匹配（无坐标 ⇒ 新侦察，放行）
            const { x, y } = call.args ?? {};
            if (typeof x !== 'number' || typeof y !== 'number')
                return next();
            const hit = fresh.find(f => factMatchesPoint(f, x, y));
            return hit
                ? reverifyBlocked(hit, name, `point=(${x.toFixed(3)},${y.toFixed(3)})`)
                : next();
        }
        catch {
            return next(); // 防御式：守卫故障 ⇒ 放行（宁漏勿杀 —— 与 repeatActionGuard 同律）
        }
    });
}
