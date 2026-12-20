import { validateScene } from './browserFigurePixels.js';
export function parseNumberOrder(s) {
    const m = /^(?:click (?:on )?the numbers in (ascending|descending) order|按(升|降)序点击数字)[.。]?$/iu.exec(s);
    if (!m)
        return null;
    return { op: 'order', direction: m[1]?.toLowerCase() === 'ascending' || m[2] === '升' ? 'ascending' : 'descending' };
}
const center = (m) => ({ x: m.x + m.w / 2, y: m.y + m.h / 2 });
const apart = (a, b) => a.x + a.w + 2 <= b.x || b.x + b.w + 2 <= a.x || a.y + a.h + 2 <= b.y || b.y + b.h + 2 <= a.y;
const covered = (a, b) => {
    const v = center(a), w = center(b);
    return Math.abs(v.x - w.x) <= Math.min(4, b.w * .22) && Math.abs(v.y - w.y) <= Math.min(4, b.h * .22) &&
        b.w >= a.w * .7 && b.w <= a.w * 2.6 && b.h >= a.h * .65 && b.h <= a.h * 1.8;
};
function consistent(s) {
    if (!validateScene(s) || s.grid || s.buttons.length || s.items.length > 10)
        return false;
    const r = s.box;
    return Array.from(s.items).every((m, i) => m && m.w >= 6 && m.h >= 9 && m.w <= 100 && m.h <= 120 &&
        m.x >= r.x && m.y >= r.y && m.x + m.w <= r.x + r.w && m.y + m.h <= r.y + r.h &&
        s.items.slice(0, i).every(b => apart(m, b)));
}
// Only previously visible numerals establish order. After a transition the
// surviving regions must admit a bijection to the entire unconsumed suffix.
// No nearest-neighbour fallback and no dependence on DOM order or IDs.
export function rememberNumbers(q, s) {
    if (!q || q.op !== 'order' || !['ascending', 'descending'].includes(q.direction) ||
        !consistent(s) || s.items.length < 2 || s.items.some(m => m.kind !== 'digit') ||
        new Set(s.items.map(m => m.glyph)).size !== s.items.length)
        return null;
    const sign = q.direction === 'ascending' ? 1 : -1;
    const ordered = s.items.slice().sort((a, b) => sign * (Number(a.glyph) - Number(b.glyph)));
    const frame = (v) => JSON.stringify([v.width, v.height, v.scale, v.bg, v.box.x, v.box.y, v.box.w, v.box.h]);
    const key = frame(s);
    const original = structuredClone(ordered);
    const index = ordered.map(m => s.items.indexOf(m));
    const count = index.length;
    return { count, initial: index[0], match(next, step) {
            if (!Number.isInteger(step) || step < 1 || step >= count || !consistent(next) || frame(next) !== key ||
                next.items.length !== count - step)
                return null;
            const remaining = original.slice(step);
            const hidden = next.items.every(m => m.kind === 'rectangle' && m.rgb === next.items[0].rgb &&
                Math.abs(m.w - next.items[0].w) < .001 && Math.abs(m.h - next.items[0].h) < .001);
            if (!hidden && !next.items.every(m => m.kind === 'digit'))
                return null;
            const order = remaining.map(a => {
                const hits = next.items.map((b, i) => ({ b, i })).filter(({ b }) => hidden ? covered(a, b) :
                    a.glyph === b.glyph && a.rgb === b.rgb && a.size === b.size && a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h);
                return hits.length === 1 ? hits[0].i : -1;
            });
            if (order.includes(-1) || new Set(order).size !== order.length)
                return null;
            return { hidden, order };
        } };
}
