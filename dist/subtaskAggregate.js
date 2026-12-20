/** 聚合锚常量（立法面）：机读锚名 + 披露上界 */
const ANCHOR_NAME = 'subtask_complete';
const USER_REQUEST_CAP = 120;
const CRITERION_CAP = 80;
const EVIDENCE_REF_CAP = 60;
const SAMPLE_CAP = 5;
/** 下游 includes() 嗅探标记族 —— 锚块文本绝不携带（敌意输入就地消毒） */
const MARKER_RE = /\[(?:FAILED|TIMEOUT|SUCCESS|RECOVERED|Planner|Replan|Resume|Barrier|Guard Blocked)\]/g;
/** 标记消毒（纯函数）：嗅探标记字面 → 圆括号形式（语义保留、嗅探免疫） */
function neutralizeMarkers(s) {
    return s.replace(MARKER_RE, m => `(${m.slice(1, -1)})`);
}
function clip(s, cap) {
    return s.length <= cap ? s : `${s.slice(0, Math.max(0, cap - 1))}…`;
}
/**
 * 行分类（纯函数、防御式）：`Task #<id> (<action>): <result>` → 判决。
 * 非法形状（非数字 id / 空 action / 无结果分隔）⇒ null；调用方把 Task 形状的
 * null 行计入未结分母，避免多行 action 或畸形失败被静默漏报。
 * verdict 优先序：TIMEOUT > FAILED > RECOVERED > SUCCESS > unmarked
 *（编排器重规划会把败行改写为 RECOVERED —— 单行单标记，序仅防御重影）。
 */
function parseSubtaskLine(line) {
    if (typeof line !== 'string')
        return null;
    const m = /^Task #(\d+) \((.*?)\): (.*)$/.exec(line);
    if (!m)
        return null;
    const id = Number(m[1]);
    if (!Number.isInteger(id) || id <= 0 || id > Number.MAX_SAFE_INTEGER)
        return null;
    const action = m[2].trim();
    if (!action)
        return null;
    const result = m[3];
    let verdict;
    if (result.includes('[TIMEOUT]'))
        verdict = 'timeout';
    else if (result.includes('[FAILED]'))
        verdict = 'failed';
    else if (result.includes('[RECOVERED]'))
        verdict = 'recovered';
    else if (result.includes('[SUCCESS]'))
        verdict = 'success';
    else
        verdict = 'unmarked';
    return { id, action, verdict };
}
/**
 * 事实差分（纯函数、防御式绝不抛）：after 中 id 不在 before 的条目 =
 * 「本次运行新铸」。同判据覆盖刷新产生新 id —— 计入（最新证据是新证）。
 */
export function diffVerifiedFacts(before, after) {
    try {
        const seen = new Set((Array.isArray(before) ? before : [])
            .map(f => f?.id)
            .filter((id) => typeof id === 'number'));
        return (Array.isArray(after) ? after : [])
            .filter(f => f && typeof f?.id === 'number' && !seen.has(f.id));
    }
    catch {
        return [];
    }
}
/**
 * 聚合铸造（纯函数、防御式绝不抛）：报告行 × 新铸事实 → subtask_complete 锚。
 * 零 Task 行（planner 失败 / 空报告 / 续跑纯回放窗）⇒ null —— 无执行轨迹
 * 即无聚合面，不伪造（零回归律：调用方对 null 原样返回报告）。仅有畸形
 * Task 行或独立终态行时仍铸造非决定性锚，让未结状态显式暴露给终局消费面。
 */
export function mintSubtaskAggregate(input) {
    try {
        if (!input || !Array.isArray(input.lines))
            return null;
        const infos = [];
        let unclassifiedTaskLines = 0;
        let standaloneFailed = 0;
        let standaloneTimeout = 0;
        for (const line of input.lines) {
            const info = parseSubtaskLine(line);
            if (info) {
                infos.push(info);
            }
            else if (typeof line === 'string' && /^\s*Task #/.test(line)) {
                unclassifiedTaskLines++;
            }
            else if (typeof line === 'string' && /^\s*\[FAILED\]/.test(line)) {
                standaloneFailed++;
            }
            else if (typeof line === 'string' && /^\s*\[TIMEOUT\]/.test(line)) {
                const skipped = /(\d+) task\(s\) skipped/.exec(line);
                const count = skipped ? Number(skipped[1]) : 1;
                standaloneTimeout += Number.isSafeInteger(count) && count > 0 ? count : 1;
            }
        }
        if (infos.length === 0 && unclassifiedTaskLines === 0 && standaloneFailed === 0 && standaloneTimeout === 0)
            return null;
        const facts = (Array.isArray(input.newFacts) ? input.newFacts : [])
            .filter(f => f && typeof f?.id === 'number' && typeof f?.criterion === 'string');
        const samples = facts
            .slice()
            .sort((a, b) => a.id - b.id)
            .slice(0, SAMPLE_CAP)
            .map(f => ({
            criterion: clip(neutralizeMarkers(String(f.criterion ?? '')), CRITERION_CAP),
            id: f.id,
            evidenceRef: clip(neutralizeMarkers(String(f.evidenceRef ?? '')), EVIDENCE_REF_CAP),
        }));
        const succeeded = infos.filter(i => i.verdict === 'success' || i.verdict === 'recovered').length;
        const failed = infos.filter(i => i.verdict === 'failed').length + standaloneFailed;
        const timeout = infos.filter(i => i.verdict === 'timeout').length + standaloneTimeout;
        const recovered = infos.filter(i => i.verdict === 'recovered').length;
        const total = infos.length + unclassifiedTaskLines + standaloneFailed + standaloneTimeout;
        const decisive = total > 0 && unclassifiedTaskLines === 0 && failed === 0 && timeout === 0 && succeeded === total;
        const rawRequest = typeof input.userRequest === 'string' ? input.userRequest.trim() : '';
        return {
            anchor: ANCHOR_NAME,
            userRequest: rawRequest ? clip(neutralizeMarkers(rawRequest), USER_REQUEST_CAP) : '(unnamed task)',
            total,
            succeeded,
            failed,
            timeout,
            recovered,
            verifiedCriteria: facts.length,
            verifiedSamples: samples,
            decisive,
        };
    }
    catch {
        return null; // 防御式：铸造故障 = 无锚（调用方按无聚合处理，绝不炸报告）
    }
}
/**
 * 渲染（纯函数、确定性 —— 键序固定的 JSON 单行 + 校准指引行）：
 *   · 机读行：`[SubtaskAggregate] {json}`（宿主/测试可解析的锚面）；
 *   · 指引行：全证 ⇒ 决定性完成话术；全自报 ⇒ 诚实 spot-check；有败 ⇒ 禁报。
 * 标记中性律：两行文本经 neutralize 输入面消毒，绝不携带嗅探标记字面。
 */
export function renderSubtaskAggregate(agg) {
    const machine = {
        anchor: agg.anchor,
        userRequest: agg.userRequest,
        total: agg.total,
        succeeded: agg.succeeded,
        failed: agg.failed,
        timeout: agg.timeout,
        recovered: agg.recovered,
        verifiedCriteria: agg.verifiedCriteria,
        verifiedSamples: agg.verifiedSamples,
        decisive: agg.decisive,
    };
    const json = JSON.stringify(machine);
    let guidance;
    if (!agg.decisive) {
        guidance = `Subtask endgame: ${agg.succeeded}/${agg.total} subtasks settled (${agg.failed} failed, ${agg.timeout} timed out) — ` +
            'do NOT report task completion; address the failed, timed-out, or unclassified steps above (replan or abort semantics apply).';
    }
    else if (agg.verifiedCriteria > 0) {
        const ids = agg.verifiedSamples.map(s => `#${s.id}`).join(', ');
        const ell = agg.verifiedSamples.length < agg.verifiedCriteria ? ', …' : '';
        guidance = `Subtask endgame: ${agg.succeeded}/${agg.total} subtasks settled with ${agg.verifiedCriteria} world-verified criteria minted this run` +
            (ids ? ` (fact ids: ${ids}${ell})` : '') +
            '. Criteria already verified need NO re-verification — if the user\'s request criteria are covered, report task completion NOW.';
    }
    else {
        guidance = `Subtask endgame: ${agg.succeeded}/${agg.total} subtasks settled, but all successes are actor-reported — ` +
            'no world-verified criteria were minted this run. A single take_screenshot spot-check of the end state is reasonable before claiming completion.';
    }
    return `[SubtaskAggregate] ${json}\n[SubtaskAggregate] ${guidance}`;
}
