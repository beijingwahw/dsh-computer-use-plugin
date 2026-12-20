const colors = { red: 0xff0000, green: 0x008000, blue: 255, black: 0, magenta: 0xff00ff,
    aqua: 0xffff, cyan: 0xffff, yellow: 0xffff00, orange: 0xffa500, purple: 0x800080 };
const shapes = ['circle', 'triangle', 'rectangle'];
const names = { 圆形: 'circle', 三角形: 'triangle', 矩形: 'rectangle', 红色: 'red', 蓝色: 'blue', 绿色: 'green',
    品红色: 'magenta', 青色: 'aqua', 黑色: 'black', 黄色: 'yellow', 橙色: 'orange', 紫色: 'purple' };
export function validPlacement(q, label) {
    return !!q && typeof q === 'object' && Object.keys(q).length === 3 && ['kind', 'match', 'submit'].every(k => Object.hasOwn(q, k)) &&
        typeof q.match === 'string' && (q.kind === 'inside' ? q.match === 'smaller' :
        (q.kind === 'collect' || q.kind === 'split') && (shapes.includes(q.match) || Object.hasOwn(colors, q.match))) &&
        (q.submit === 'none' ? label === 'Place objects' : q.submit === 'implicit' ? label === 'Submit' :
            q.submit === 'explicit' && /^(?:Submit|Check|提交|核对)$/u.test(label));
}
export function parsePlacement(raw, implicit = false) {
    if (typeof raw !== 'string' || raw.length > 180 || /[\p{C}\p{Zl}\p{Zp}]/u.test(raw))
        return null;
    const end = /(?:,? (?:then|and) (?:click|press) (Submit|Check)|[，,]然后点击(提交|核对))[.。]?$/u.exec(raw);
    const goal = end ? raw.slice(0, end.index) : raw.replace(/[.。]$/u, '');
    const label = end?.[1] ?? end?.[2] ?? (implicit ? 'Submit' : 'Place objects');
    const make = (kind, match) => {
        const placement = { kind, match, submit: end ? 'explicit' : implicit ? 'implicit' : 'none' };
        return validPlacement(placement, label) ? { role: 'button', placement, label } : null;
    };
    if (/^(?:Drag the smaller box (?:so that it is completely inside|into) the larger box|将小方框完全拖入大方框)$/u.test(goal))
        return make('inside', 'smaller');
    const en = /^Drag all (?:(circle|triangle|rectangle)s|([a-z]+) shapes) into the (black box|left box, and everything else into the right box)$/u.exec(goal);
    if (en && (!en[2] || Object.hasOwn(colors, en[2])))
        return make(en[3] === 'black box' ? 'collect' : 'split', en[1] ?? en[2]);
    const zh = /^将所有(圆形|矩形|三角形|[\p{Script=Han}]{1,2}色图形)拖入(黑框|左框，其余拖入右框)$/u.exec(goal);
    if (zh)
        return make(zh[2] === '黑框' ? 'collect' : 'split', names[zh[1].replace(/图形$/u, '')]);
    return null;
}
export const center = (m) => ({ x: m.x + m.w / 2, y: m.y + m.h / 2 });
export const round = (p) => ({ x: Math.round(p.x), y: Math.round(p.y) });
export const inside = (b, m, gap = 0) => m.x >= b.x + gap && m.y >= b.y + gap && m.x + m.w <= b.x + b.w - gap && m.y + m.h <= b.y + b.h - gap;
export const apart = (a, b, gap = 0) => a.x + a.w + gap <= b.x || a.y + a.h + gap <= b.y || b.x + b.w + gap <= a.x || b.y + b.h + gap <= a.y;
const distance = (a, b) => (a.x - b.x) ** 2 + (a.y - b.y) ** 2;
// Exact minimum sum of squared distances for a fixed set of disjoint slots.
// At most eight pieces. A mask represents assigned identities, not positions.
export function assignSlots(starts, slots) {
    if (starts.length > 8 || slots.length > 16 || slots.length < starts.length)
        return null;
    const dp = new Map([[0, { cost: 0, indices: [] }]]);
    for (const [j, p] of slots.entries()) {
        for (const [mask, v] of [...dp])
            for (let i = 0; i < starts.length; i++) {
                if (mask & (1 << i))
                    continue;
                const cost = v.cost + distance(p, starts[i]), next = mask | (1 << i);
                if (cost >= (dp.get(next)?.cost ?? Infinity) || !Number.isFinite(cost))
                    continue;
                const indices = v.indices.slice();
                indices[i] = j;
                dp.set(next, { cost, indices });
            }
    }
    return dp.get((1 << starts.length) - 1) ?? null;
}
export function placementPlan(q, b) {
    if (!b || !Array.isArray(b.pieces) || !Array.isArray(b.bins))
        return null;
    const { pieces, bins, width, height, scale, surface } = b;
    const rect = (r) => r && [r.x, r.y, r.w, r.h].every(Number.isFinite) && r.w >= 10 && r.h >= 10 && r.x >= 0 && r.y >= 0 && r.x + r.w <= width && r.y + r.h <= height;
    if (!q || !validPlacement(q, q.submit === 'none' ? 'Place objects' : 'Submit') ||
        ![width, height].every(n => Number.isSafeInteger(n) && n >= 60 && n <= 8192) || !Number.isFinite(scale) || !(scale >= 1 && scale <= 4) ||
        !rect(surface) || surface.w * surface.h > 2000000 || !pieces.length || pieces.length > 8 ||
        bins.length !== (q.kind === 'split' ? 2 : 1) || bins.some(r => !rect(r)) ||
        pieces.some(m => !rect(m) || !Number.isSafeInteger(m.rgb) || m.rgb < 0 || m.rgb > 0xffffff ||
            (q.kind === 'inside' ? m.kind !== 'box' : !shapes.includes(m.kind))))
        return null;
    const moves = [], retained = [];
    if (q.kind === 'inside') {
        const [m] = pieces, [bin] = bins;
        if (pieces.length !== 1 || m.w + 6 > bin.w || m.h + 6 > bin.h ||
            !inside(surface, bin, -4) || !inside(surface, m, -4))
            return null;
        if (inside(bin, m, 1))
            retained.push(0);
        else
            moves.push({ from: 0, to: 0, aim: round(center(bin)) });
    }
    else {
        if (bins.some(r => !inside(surface, r, 1)) || bins.length === 2 && bins[0].x + bins[0].w + 2 > bins[1].x ||
            pieces.some((m, i) => !inside(surface, m, 1) || m.w > 100 || m.h > 100 ||
                pieces.slice(0, i).some(n => !apart(m, n, 1))))
            return null;
        const classes = pieces.map(m => (m.kind === q.match || m.rgb === colors[q.match]) ? 0 : 1);
        // Recover by solving the residual problem against the live layout.
        // Partial intersections, wrong bins and unrelated occupants are ambiguous.
        for (const [i, m] of pieces.entries()) {
            const bin = bins[classes[i]];
            if (bin && inside(bin, m, 2))
                retained.push(i);
            else if (bins.some(r => !apart(m, r, 1)))
                return null;
        }
        for (const [to, r] of bins.entries()) {
            const ids = pieces.map((_, i) => i).filter(i => classes[i] === to && !retained.includes(i));
            if (!ids.length)
                continue;
            const starts = ids.map(i => center(pieces[i]));
            const w = Math.max(...ids.map(i => pieces[i].w)), h = Math.max(...ids.map(i => pieces[i].h));
            const cols = Math.min(4, Math.floor((r.w - 3) / (w + 3))), rows = Math.min(4, Math.floor((r.h - 3) / (h + 3)));
            if (cols * rows < ids.length || cols < 1 || rows < 1)
                return null;
            const slots = Array.from({ length: rows * cols }, (_, j) => round({
                x: r.x + 1.5 + (j % cols + .5) * (r.w - 3) / cols, y: r.y + 1.5 + (Math.floor(j / cols) + .5) * (r.h - 3) / rows
            }))
                .filter(p => retained.every(i => apart({ x: p.x - w / 2, y: p.y - h / 2, w, h }, pieces[i], 2)));
            const best = assignSlots(starts, slots);
            if (!best)
                return null;
            for (const [i, from] of ids.entries())
                moves.push({ from, to, aim: slots[best.indices[i]] });
        }
    }
    if (!moves.length && !retained.length)
        return null;
    // A matching page cannot tell us whether an earlier submission took effect.
    // Never turn an already satisfied layout into a fresh submit-only operation.
    const submit = moves.length > 0 && q.submit !== 'none';
    moves.sort((a, b) => a.from - b.from);
    return Object.freeze({ retained: Object.freeze(retained), moves: Object.freeze(moves.map(m => Object.freeze({ ...m, aim: Object.freeze(m.aim) }))),
        submit, steps: moves.length + Number(submit), pieces: pieces.length, bins: bins.length });
}
// Check the whole configuration against the starting scene at each boundary.
// A displacement estimate can guide the pointer, never relax the final test.
export function verifiedLayout(initial, current, plan, completed) {
    if (!Number.isInteger(completed) || completed < 0 || completed > plan.moves.length || !current ||
        current.pieces?.length !== initial.pieces.length || current.width !== initial.width || current.height !== initial.height ||
        current.scale !== initial.scale || JSON.stringify(initial.bins) !== JSON.stringify(current.bins) ||
        JSON.stringify(initial.surface) !== JSON.stringify(current.surface))
        return false;
    return initial.pieces.every((m, i) => {
        const v = current.pieces[i], move = plan.moves.slice(0, completed).find(a => a.from === i);
        if (!v || m.kind !== v.kind || m.rgb !== v.rgb || Math.abs(m.w - v.w) > .001 || Math.abs(m.h - v.h) > .001 ||
            ![v.x, v.y, v.w, v.h].every(Number.isFinite))
            return false;
        if (!move)
            return m.x === v.x && m.y === v.y;
        return inside(initial.bins[move.to], v, 2) && distance(center(v), move.aim) <= .82 &&
            current.pieces.every((p, j) => j === i || apart(v, p, 1));
    });
}
