import { unsafePanelText } from './browserPanelAction.js';
const scrollLabel = 'Scroll region';
const safeName = (s) => typeof s === 'string' && s.length <= 64 &&
    !unsafePanelText(s) && !unsafePanelText(s.normalize('NFKC')) && !/[\p{C}]/u.test(s);
export function validScroll(q, label) {
    return !!q && typeof q === 'object' && !Array.isArray(q) &&
        Object.keys(q).every(k => ['kind', 'edge', 'name', 'submit'].includes(k)) &&
        Object.hasOwn(q, 'kind') && ['textarea', 'region'].includes(q.kind) &&
        Object.hasOwn(q, 'edge') && ['top', 'bottom'].includes(q.edge) &&
        (Object.hasOwn(q, 'name') ? safeName(q.name) : q.name === undefined && q.kind === 'textarea') &&
        (Object.hasOwn(q, 'submit') ? q.submit === true && ['Submit', '提交'].includes(label) :
            q.submit === undefined && label === scrollLabel);
}
export function parseScroll(goal) {
    if (typeof goal !== 'string' || goal.length > 260 || /[\p{C}\p{Zl}\p{Zp}]/u.test(goal))
        return null;
    const en = /^Scroll (?:the )?(text ?area|region)(?: "([^"]+)")? to the (top|bottom)(?: of the text)?(?:,? (?:(?:and |then )?(?:click|hit|press) (submit)))?\.?$/iu.exec(goal);
    const zh = /^请?将(文本框|区域)(?:「([^」]+)」)?滚动到(顶部|底部)(?:，?(?:然后|并)?点击(提交))?。?$/u.exec(goal);
    const match = en ?? zh;
    if (!match)
        return null;
    const [, type, name, edge, submit] = match;
    const regionScroll = { kind: /^(?:region|区域)$/iu.test(type) ? 'region' : 'textarea',
        edge: /^(?:top|顶部)$/iu.test(edge) ? 'top' : 'bottom', ...(name ? { name } : {}), ...(submit ? { submit: true } : {}) };
    const label = submit ? (en ? 'Submit' : '提交') : scrollLabel;
    return validScroll(regionScroll, label) ? { role: 'button', label, regionScroll } : null;
}
export function planScroll(q, start, max) {
    if (![start, max].every(Number.isSafeInteger) || max < 1 || max > 1000000 || start < 0 || start > max)
        throw Error('Invalid regional scroll geometry');
    const end = q.edge === 'top' ? 0 : max;
    const count = Math.ceil(Math.abs(end - start) / 2048);
    if (count > 7)
        throw Error('Regional scroll exceeds input budget');
    // Evenly split the distance to avoid a tiny final motion. Every boundary
    // must be observed before another dispatch can be considered.
    const offsets = Array.from({ length: count + 1 }, (_, i) => i ? start + Math.round((end - start) * i / count) : start);
    return Object.freeze({ offsets: Object.freeze(offsets), steps: count + Number(!!q.submit), submit: !!q.submit });
}
