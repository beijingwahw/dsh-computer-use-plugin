// ─── 宿主窗口标记（纯数据 + 纯函数） ───
/**
 * R2-3：缺省宿主窗口标记（小写子串匹配）。
 * 实测（本机 Get-Process）：宿主进程名与主窗口标题均为 "DeepSeek Harness"；
 * 'dsh' 是日志/文档里的通用简称 —— 双标记降低标题方言漂移的漏判面。
 * 可经 config.hostWindowMarkersCsv 覆盖（换宿主发行版/改窗口标题时）。
 */
export const HOST_WINDOW_MARKERS_DEFAULT = ['dsh', 'deepseek harness'];
/** R2-3：标记 CSV → 小写标记表（空串/空白项丢弃；全空 ⇒ 缺省表兜底）。纯函数。 */
export function parseHostMarkersCsv(csv, fallback = HOST_WINDOW_MARKERS_DEFAULT) {
    const raw = typeof csv === 'string' ? csv : '';
    const items = raw.split(',').map((s) => s.trim().toLowerCase()).filter((s) => s !== '');
    return items.length > 0 ? items : [...fallback];
}
/**
 * R2-3：前台标题是否命中宿主窗口标记（小写子串）。纯函数、永不抛。
 * null/空标题（无前台窗口可读、桌面焦点）⇒ false —— 诚实方向：证据缺失
 * 不算宿主抢焦（拦截面只认正证据）。
 */
export function isHostWindowTitle(title, markers) {
    const t = typeof title === 'string' ? title.trim().toLowerCase() : '';
    if (t === '')
        return false;
    try {
        return markers.some((m) => typeof m === 'string' && m.trim() !== '' && t.includes(m.trim().toLowerCase()));
    }
    catch {
        return false; // 防御式：markers 非法输入按无标记处理
    }
}
/** R2-3：config 视图的标记表（缺省 true 开关的伴生数据源）。纯函数。 */
export function markersOfConfig(config) {
    return parseHostMarkersCsv(config?.hostWindowMarkersCsv);
}
let targetWindow = null;
let observedWindow = null;
/** R2-3：记录目标窗（switch_window / raise_window 成功路径调用）。空关键词不入账。 */
export function recordTargetWindow(rec) {
    const kw = typeof rec?.keyword === 'string' ? rec.keyword.trim() : '';
    if (kw === '')
        return; // 复焦依据必须是可重放的寻址词 —— 空词无复焦价值
    const title = typeof rec.matchedTitle === 'string' ? rec.matchedTitle.trim() : '';
    const windowId = typeof rec.windowId === 'string' ? rec.windowId.trim() : '';
    targetWindow = { keyword: kw, matchedTitle: title, ...(windowId !== '' ? { windowId } : {}), at: Date.now() };
}
/** R2-3：读取当前目标窗记账（无 ⇒ null）。只读视图，调用方不得篡改。 */
export function peekTargetWindow() {
    return targetWindow ? { ...targetWindow } : null;
}
export function observeScreenshotWindow(rec) {
    const title = typeof rec.foregroundTitle === 'string' ? rec.foregroundTitle.trim() : '';
    const windowId = typeof rec.windowId === 'string' ? rec.windowId.trim() : '';
    observedWindow = {
        foregroundTitle: title === '' ? null : title,
        ...(windowId !== '' ? { windowId } : {}),
        ...(rec.sessionId ? { sessionId: rec.sessionId } : {}),
        ...(rec.surface ? { surface: rec.surface } : {}),
        at: Date.now(),
    };
}
function peekObservedWindow() {
    return observedWindow ? { ...observedWindow } : null;
}
/** R2-3：清空目标窗记账（测试隔离 / 显式弃账）。 */
export function clearTargetWindow() {
    targetWindow = null;
}
/** R2-3：测试隔离入口 —— 全态复位（生产代码不得调用）。 */
export function _resetWindowFocusGuardForTest() {
    targetWindow = null;
    observedWindow = null;
}
export async function guardClickFocus(markers, ports) {
    const observed = peekObservedWindow();
    const target = peekTargetWindow();
    if (observed?.surface && !observed.surface.startsWith('host:')) {
        return {
            blocked: true,
            foreground_title: null,
            reason: 'latest screenshot belongs to a different surface; host click target is unproven',
        };
    }
    const expected = observed
        ? observed.foregroundTitle
        : (target?.matchedTitle.trim() || null);
    const expectedWindowId = observed?.windowId;
    if (!expected && !expectedWindowId) {
        return { blocked: true, foreground_title: null, reason: 'no observed click target window; take a fresh screenshot or switch_window first' };
    }
    let title = null;
    let windowId;
    try {
        if (typeof ports.probeIdentity === 'function') {
            const identity = await ports.probeIdentity();
            title = typeof identity?.title === 'string' ? identity.title : null;
            windowId = typeof identity?.windowId === 'string' ? identity.windowId.trim() || undefined : undefined;
        }
        else {
            title = ports.probeForeground ? await ports.probeForeground() : null;
        }
    }
    catch {
        return { blocked: true, foreground_title: null, reason: 'foreground probe failed; click target is unknown' };
    }
    if (expectedWindowId && windowId !== expectedWindowId) {
        return {
            blocked: true,
            foreground_title: title,
            reason: 'foreground window identity is unavailable or does not match the observed window_id; take a fresh screenshot',
        };
    }
    const readableTitle = typeof title === 'string' ? title.trim() : '';
    if (readableTitle !== '' && isHostWindowTitle(readableTitle, markers)) {
        return { blocked: true, foreground_title: readableTitle, reason: 'foreground window is the agent host itself; click was blocked' };
    }
    // 稳定 HWND 与截图观察一致即可授权点击；标题不可读不伪造，但也不抹掉身份。
    if (expectedWindowId && windowId === expectedWindowId
        && (expected === null || readableTitle === '' || readableTitle === expected)) {
        return { blocked: false, status: 'ok', foreground_title: readableTitle || null, ...(windowId ? { windowId } : {}) };
    }
    if (readableTitle === '') {
        return { blocked: true, foreground_title: null, reason: 'foreground title unavailable; click target is unknown' };
    }
    if (expected !== null && readableTitle !== expected) {
        return { blocked: true, foreground_title: readableTitle, reason: 'foreground window does not match the observed click target; take a fresh screenshot' };
    }
    return { blocked: false, status: 'ok', foreground_title: readableTitle, ...(windowId ? { windowId } : {}) };
}
export async function guardTypingFocus(markers, ports) {
    const probe = async () => {
        if (typeof ports.probeIdentity === 'function') {
            const identity = await ports.probeIdentity();
            if (identity)
                return identity;
        }
        return { title: ports.probeForeground ? await ports.probeForeground() : null };
    };
    let title = null;
    let windowId;
    try {
        const identity = await probe();
        title = identity?.title ?? null;
        windowId = typeof identity?.windowId === 'string' ? identity.windowId.trim() || undefined : undefined;
    }
    catch {
        return { blocked: true, foreground_title: null, reason: 'foreground probe failed; input target is unknown' };
    }
    if (typeof title !== 'string' || title.trim() === '') {
        return { blocked: true, foreground_title: null, reason: 'foreground title unavailable; input target is unknown' };
    }
    if (!isHostWindowTitle(title, markers)) {
        return { blocked: false, status: 'ok', foreground_title: title, ...(windowId ? { windowId } : {}) };
    }
    const target = peekTargetWindow();
    if (!target) {
        return {
            blocked: true, foreground_title: title,
            reason: 'foreground window is the agent host itself and no refocus target is recorded',
        };
    }
    if (typeof ports.refocus !== 'function') {
        return {
            blocked: true, foreground_title: title,
            reason: 'foreground window is the agent host itself and refocus channel is unavailable',
        };
    }
    let matched = null;
    let receiptWindowId;
    try {
        const receipt = await ports.refocus(target.keyword, target.windowId);
        matched = typeof receipt.matched === 'string' ? receipt.matched.trim() : null;
        receiptWindowId = typeof receipt.windowId === 'string' ? receipt.windowId.trim() || undefined : undefined;
    }
    catch (e) {
        return {
            blocked: true, foreground_title: title,
            reason: `refocus via "${target.keyword}" failed: ${e instanceof Error ? e.message : String(e)}`,
        };
    }
    let afterIdentity = null;
    try {
        afterIdentity = await probe();
    }
    catch {
        afterIdentity = null;
    }
    const after = afterIdentity?.title ?? null;
    const afterWindowId = typeof afterIdentity?.windowId === 'string' ? afterIdentity.windowId.trim() || undefined : undefined;
    if (target.windowId && (receiptWindowId !== target.windowId || afterWindowId !== target.windowId)) {
        return {
            blocked: true, foreground_title: after ?? title,
            reason: `refocus via "${target.keyword}" did not preserve the recorded window identity; observe again before typing`,
        };
    }
    if (matched && typeof after === 'string' && after.trim() === matched && !isHostWindowTitle(after, markers)) {
        return {
            blocked: false, status: 'refocused', foreground_title: after, was_host_title: title, refocus_keyword: target.keyword,
            ...(afterWindowId ? { windowId: afterWindowId } : {}),
        };
    }
    return {
        blocked: true, foreground_title: after ?? title,
        reason: `refocus via "${target.keyword}" did not verify the matched foreground target; observe again before typing`,
    };
}
