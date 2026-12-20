export const TAB_IDENTITY_SETTLE_MS = 300;
/** Browsers may decorate inactive tab titles with a trailing separator; it is not tab identity. */
function tabSignatureName(name) {
    return name.replace(/[\s\u00A0]+[-\u2013\u2014][\s\u00A0]*$/u, '').trim();
}
function summarizeActiveTabs(elements) {
    const items = (elements ?? []).filter(e => e.role === 'tabitem');
    const tabs = items.map(e => typeof e.name === 'string' ? e.name : '');
    const signature = JSON.stringify(items.map(e => [
        typeof e.name === 'string' ? tabSignatureName(e.name) : '',
        e.rect?.x ?? null, e.rect?.y ?? null, e.rect?.width ?? null, e.rect?.height ?? null,
    ]));
    const empty = { status: 'unavailable', tabs, activeIndex: null, signature };
    if (items.length === 0 || items.some(e => typeof e.selected !== 'boolean'))
        return empty;
    const selected = items.flatMap((e, index) => e.selected === true ? [index] : []);
    if (selected.length !== 1)
        return { ...empty, status: 'ambiguous' };
    return { status: 'observed', tabs, activeIndex: selected[0], signature };
}
function judgeTabIdentity(before, after) {
    if (before.status === 'unavailable' || after.status === 'unavailable') {
        return { outcome: 'unavailable', before, after };
    }
    if (before.status === 'ambiguous' || after.status === 'ambiguous' || before.signature !== after.signature) {
        return { outcome: 'ambiguous', before, after };
    }
    return {
        outcome: before.activeIndex === after.activeIndex ? 'unchanged' : 'changed',
        before,
        after,
    };
}
export async function observeTabSwitch(capture, deliver, settleMs = TAB_IDENTITY_SETTLE_MS) {
    let before;
    try {
        before = summarizeActiveTabs(await capture());
    }
    catch {
        before = summarizeActiveTabs(null);
    }
    const delivery = await deliver();
    if (before.status !== 'observed') {
        return { identity: { outcome: before.status, before }, delivery };
    }
    if (settleMs > 0)
        await new Promise(resolve => setTimeout(resolve, settleMs));
    let after;
    try {
        after = summarizeActiveTabs(await capture());
    }
    catch {
        after = summarizeActiveTabs(null);
    }
    return { identity: judgeTabIdentity(before, after), delivery };
}
