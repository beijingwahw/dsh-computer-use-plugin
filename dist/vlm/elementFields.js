/** Shared fallback values and length limits for untrusted model fields. */
export const LABEL_FALLBACK = '未知元素';
const LABEL_MAX = 80;
export const ROLE_FALLBACK = 'unknown';
const ROLE_MAX = 24;
/** VLM 未给 confidence 时的中性记账值 */
const DEFAULT_CONFIDENCE = 0.5;
/** Accept either wire shape. Each consumer owns coordinate conversion and clipping. */
export function parseBbox(raw) {
    let ns;
    if (Array.isArray(raw)) {
        if (raw.length < 4)
            return null;
        ns = [raw[0], raw[1], raw[2], raw[3]];
    }
    else if (raw !== null && typeof raw === 'object') {
        const o = raw;
        ns = [o.x0, o.y0, o.x1, o.y1];
    }
    else {
        return null;
    }
    if (!ns.every(n => typeof n === 'number' && Number.isFinite(n)))
        return null;
    return { x0: ns[0], y0: ns[1], x1: ns[2], y1: ns[3] };
}
function strOr(raw, fallback, max) {
    if (typeof raw !== 'string')
        return fallback;
    const s = raw.trim();
    return s.length === 0 ? fallback : s.slice(0, max);
}
export function elementLabel(raw) {
    return strOr(raw, LABEL_FALLBACK, LABEL_MAX);
}
export function elementRole(raw) {
    return strOr(raw, ROLE_FALLBACK, ROLE_MAX);
}
export function confOr(raw) {
    if (typeof raw !== 'number' || !Number.isFinite(raw))
        return DEFAULT_CONFIDENCE;
    return Math.min(1, Math.max(0, raw));
}
export function foldLabel(value) {
    return typeof value === 'string'
        ? value.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim().slice(0, 128)
        : '';
}
