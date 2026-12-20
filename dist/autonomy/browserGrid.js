const integer = (n) => Number.isSafeInteger(n) && Math.abs(n) <= 99 && !Object.is(n, -0);
export const validGrid = (g) => g?.op === 'grid' && Object.keys(g).length === 3 &&
    Object.hasOwn(g, 'op') && Object.hasOwn(g, 'x') && Object.hasOwn(g, 'y') && integer(g.x) && integer(g.y);
export function parseGrid(goal) {
    if (typeof goal !== 'string' || goal.length > 160 || /[\p{C}\p{Zl}\p{Zp}]/u.test(goal))
        return null;
    const m = /^(?:click (?:on )?the grid coordinate |点击网格坐标\s*)[(（](-?[1-9]\d?|0)\s*[,，]\s*(-?[1-9]\d?|0)[)）][.。]?$/iu.exec(goal);
    if (!m || goal.includes('(') !== goal.includes(')'))
        return null;
    return { op: 'grid', x: Number(m[1]), y: Number(m[2]) };
}
const middle = (r) => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 });
// Probe visible axis segments between the zero point and adjacent dots.
// This avoids both the origin marker and the cells' click targets.
export function gridProbes(s) {
    const { axes, labels } = s.grid;
    const mid = s.items.map(middle);
    const xs = [...new Set(mid.map(p => p.x))].sort((a, b) => a - b);
    const ys = [...new Set(mid.map(p => p.y))].sort((a, b) => a - b);
    return [
        ...axes.map(a => {
            const values = a.w ? xs : ys;
            return values.slice(1).map((v, i) => {
                const c = (v + values[i]) / 2;
                return { x: a.w ? c : a.x, y: a.w ? a.y : c };
            });
        }),
        ...labels.map(l => [middle(l)]),
    ];
}
// Derive the complete affine map from the two axes and *every* visible
// tick. Neither the requested value nor DOM order participates in fitting.
export function solveGrid(q, s) {
    const grid = s.grid;
    if (!validGrid(q) || !grid || !Array.isArray(grid.axes) || grid.axes.length !== 2 ||
        !Array.isArray(grid.labels) || grid.labels.length < 7 || grid.labels.length > 20 ||
        s.buttons.length || s.items.length < 9 || s.items.length > 48)
        return null;
    const inside = (r) => r && [r.x, r.y, r.w, r.h].every(Number.isFinite) && r.w >= 0 && r.h >= 0 &&
        r.x >= s.box.x && r.y >= s.box.y && r.x + r.w <= s.box.x + s.box.w && r.y + r.h <= s.box.y + s.box.h;
    const { axes, labels } = grid;
    const ink = (r) => Number.isInteger(r.rgb) && r.rgb >= 0 && r.rgb <= 0xffffff;
    if (!Array.from(axes).every(a => inside(a) && ink(a)) ||
        !Array.from(labels).every(l => inside(l) && l.w >= 2 && l.w <= 75 && l.h >= 5 && l.h <= 50 && ink(l)))
        return null;
    const horizontal = axes.find(a => a.w >= 48 && a.h === 0);
    const vertical = axes.find(a => a.h >= 48 && a.w === 0);
    if (!horizontal || !vertical)
        return null;
    const origin = { x: vertical.x, y: horizontal.y };
    const size = s.items[0]?.w;
    if (!Array.from(s.items).every(m => inside(m) && m.kind === 'circle' && m.w >= 7 && m.w <= 24 &&
        Math.abs(m.w - m.h) < .05 && Math.abs(m.w - size) < .05))
        return null;
    const points = s.items.map(middle);
    const xs = [...new Set(points.map(c => c.x))].sort((a, b) => a - b);
    const ys = [...new Set(points.map(c => c.y))].sort((a, b) => a - b);
    if (xs.length * ys.length !== points.length || labels.length !== xs.length + ys.length + 1 ||
        new Set(points.map(p => p.x + ',' + p.y)).size !== points.length)
        return null;
    const fit = (values, zero, start, length) => {
        const i = values.findIndex(v => Math.abs(v - zero) < .1);
        const pitch = values[1] - values[0];
        if (i < 1 || i >= values.length - 1 || pitch < Math.max(20, size * 2.4) ||
            values[0] < start || values.at(-1) > start + length ||
            values.some((v, k) => Math.abs(v - zero - (k - i) * pitch) > .1))
            return;
        return { i, pitch };
    };
    const x = fit(xs, origin.x, horizontal.x, horizontal.w), y = fit(ys, origin.y, vertical.y, vertical.h);
    if (!x || !y)
        return null;
    const tags = new Set();
    const ticks = { x: new Map(), y: new Map() };
    for (const label of labels) {
        const p = middle(label);
        const dx = (p.x - origin.x) / x.pitch, dy = (p.y - origin.y) / y.pitch;
        const near = (a) => Math.abs(a) <= .22;
        const side = (a) => Math.abs(a) > .16 && Math.abs(a) < .55;
        const str = label.value;
        if (typeof str !== 'string')
            return null;
        if (['0', 'x', 'y'].includes(str)) {
            if (tags.has(str))
                return null;
            tags.add(str);
            if (str === '0' && (!side(dx) || !side(dy)))
                return null;
            if (str === 'x' && (Math.abs(dx) < 1 || Math.abs(dy) > .55 || Math.abs(p.x - horizontal.x) > x.pitch * .55 &&
                Math.abs(p.x - horizontal.x - horizontal.w) > x.pitch * .55))
                return null;
            if (str === 'y' && (Math.abs(dy) < 1 || Math.abs(dx) > .55 || Math.abs(p.y - vertical.y) > y.pitch * .55 &&
                Math.abs(p.y - vertical.y - vertical.h) > y.pitch * .55))
                return null;
            continue;
        }
        if (!/^-?[1-9]\d?$/.test(str))
            return null;
        const ix = Math.round(dx), iy = Math.round(dy), value = Number(str);
        const a = ix !== 0 && near(dx - ix) && side(dy) && ix + x.i >= 0 && ix + x.i < xs.length;
        const b = iy !== 0 && near(dy - iy) && side(dx) && iy + y.i >= 0 && iy + y.i < ys.length;
        if (a === b)
            return null;
        const axis = a ? ticks.x : ticks.y, key = a ? ix : iy;
        if (axis.has(key))
            return null;
        axis.set(key, value);
    }
    if (tags.size !== 3 || ticks.x.size !== xs.length - 1 || ticks.y.size !== ys.length - 1)
        return null;
    const step = (t) => {
        const scale = t.get(1);
        return scale && [...t].every(([i, n]) => n === i * scale) ? scale : undefined;
    };
    const sx = step(ticks.x), sy = step(ticks.y);
    if (!sx || !sy)
        return null;
    const col = x.i + q.x / sx, row = y.i + q.y / sy;
    const index = points.findIndex(p => p.x === xs[col] && p.y === ys[row]);
    if (index < 0)
        return null;
    return { index, name: 'Grid coordinate (' + q.x + ',' + q.y + ')', matches: 1,
        grid: { columns: xs.length, rows: ys.length, xStep: sx, yStep: sy } };
}
