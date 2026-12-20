// Most OCR results are single ASCII tokens. Skip Unicode normalization
// and whitespace folding only when both would be exact no-ops.
export const captionKey = (s) => /^[!-~]+$/.test(s)
    ? s.toLowerCase()
    : s.normalize('NFKC').toLowerCase().trim().replace(/\s+/g, ' ');
export function usable(el) {
    const b = el?.bbox;
    const p = el?.center;
    return !!b && !!p && [b.x0, b.x1, b.y0, b.y1, p.x, p.y].every(Number.isFinite)
        && b.x0 >= 0 && b.y0 >= 0 && b.x0 < b.x1 && b.y0 < b.y1
        && p.x >= b.x0 && p.x < b.x1 && p.y >= b.y0 && p.y < b.y1;
}
export function word(el) {
    return !!el && el.source === 'local' && el.role === 'unknown' && el.interactive === null;
}
// A weak reading can justify one closer observation, never a click.
// Require a full word, or a matching CJK bigram when OCR corrupted a glyph.
export function weakReading(elements, criterion, width, height) {
    if (!criterion || criterion.length > 128 || !(width > 0 && height > 0))
        return;
    const key = captionKey(criterion);
    let region;
    for (const el of elements) {
        if (!word(el) || !usable(el) || !(el.confidence >= 0.35 && el.confidence < 0.6)
            || el.bbox.x1 > width || el.bbox.y1 > height || typeof el.label !== 'string' || el.label.length > 64)
            continue;
        const text = captionKey(el.label);
        if (text.length < 2)
            continue;
        if (text !== key && !Array.from(text.matchAll(/(?=(\p{Script=Han}{2}))/gu)).some(m => key.includes(m[1])))
            continue;
        if (region)
            return;
        region = el.bbox;
    }
    return region;
}
// A word box is not a control. Reconstruct only an isolated, contiguous text run.
// Use an observed constituent's centre, never a midpoint in an unobserved gap.
export function readRun(elements, start, parts, visit) {
    let current = elements[start], landing = current, index = start;
    let confidence = 1;
    for (let i = 0; i < parts.length; i++) {
        if (!word(current) || typeof current.label !== 'string' || !usable(current) || !(current.confidence >= 0.6 && current.confidence <= 1)
            || captionKey(current.label) !== parts[i])
            return null;
        visit?.(current);
        confidence = Math.min(confidence, current.confidence);
        const a = current.bbox, h = a.y1 - a.y0;
        let next = -1;
        for (let j = 0; j < elements.length; j++) {
            const peer = elements[j], b = peer?.bbox;
            if (peer === current || !b || peer.role !== 'unknown' || peer.source !== 'local')
                continue;
            const small = Math.min(h, b.y1 - b.y0);
            if (small <= 0 || Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0) < 0.65 * small)
                continue;
            // Some OCR engines pad a short word enough to overlap the next
            // glyph. Accept a small shared edge only, never nested/stacked boxes.
            const centred = Math.abs(a.y0 + a.y1 - b.y0 - b.y1) <= small * 0.5;
            const overlap = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
            const padding = Math.max(h, b.y1 - b.y0) / small;
            const maxGap = small * (centred && padding >= 2 ? 0.8 : 0.65);
            if (overlap > 0 && (!centred || overlap > Math.min(small, a.x1 - a.x0, b.x1 - b.x0) / 4))
                return null;
            if (b.x0 < a.x0) {
                if (i === 0 && a.x0 - b.x1 <= maxGap)
                    return null;
                continue;
            }
            if (b.x0 - a.x1 > maxGap)
                continue;
            if (next >= 0 || padding > (centred ? 3.5 : 1.8))
                return null;
            next = j;
        }
        if (i === parts.length - 1) {
            if (next >= 0)
                return null;
            return { index, element: { ...landing, confidence, label: parts.join(' ') } };
        }
        if (next < 0)
            return null;
        current = elements[next];
        if (current.bbox.x1 - current.bbox.x0 > landing.bbox.x1 - landing.bbox.x0) {
            landing = current;
            index = next;
        }
    }
    return null;
}
// An OCR menu bar needs other separated captions along the top of the observation.
export function menuCaption(elements, el) {
    if (!word(el) || !usable(el))
        return false;
    const { x0, x1, y0, y1 } = el.bbox, height = y1 - y0;
    if (y0 > height * 6)
        return false;
    let neighbours = 0;
    for (const peer of elements) {
        if (peer === el || !word(peer) || !usable(peer) || peer.confidence < 0.6)
            continue;
        const b = peer.bbox, gap = Math.max(b.x0 - x1, x0 - b.x1);
        if (Math.abs(peer.center.y - el.center.y) <= height / 3 && gap >= height * 0.8 && gap < height * 12) {
            if (++neighbours >= 2)
                return true;
        }
    }
    return false;
}
