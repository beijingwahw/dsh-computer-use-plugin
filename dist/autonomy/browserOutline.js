const cross = (a, b, c) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
function hull(points) {
    const half = (p) => {
        const line = [];
        for (const q of p) {
            while (line.length > 1 && cross(line.at(-2), line.at(-1), q) <= 0)
                line.pop();
            line.push(q);
        }
        return line.slice(0, -1);
    };
    const sorted = points.slice().sort((a, b) => a.x - b.x || a.y - b.y);
    return [...half(sorted), ...half(sorted.reverse())];
}
/** Recover a single convex outline. Require agreement across two scales,
 * a significant turn at each vertex and continuous ink along every edge.
 * Reject unsupported contours rather than rounding an uncertain count. */
export function outlineSides(ink, span) {
    if (ink.length < 40 || ink.length > 100000 || span < 48 || span > 2000)
        return null;
    const polygon = hull(ink);
    if (polygon.length < 3 || polygon.length > 512)
        return null;
    const fit = (ratio) => {
        const v = polygon.slice();
        while (v.length > 3) {
            const offsets = v.map((q, i) => {
                const a = v.at(i - 1), b = v[(i + 1) % v.length];
                return cross(a, q, b) / distance(a, b);
            });
            const delta = Math.min(...offsets);
            if (delta > span * ratio)
                break;
            v.splice(offsets.indexOf(delta), 1);
        }
        return v;
    };
    const v = fit(.045);
    if (v.length < 3 || v.length > 8 || fit(.06).length !== v.length)
        return null;
    const edges = v.map((a, i) => {
        const b = v[(i + 1) % v.length], length = distance(a, b);
        return { a, b, length, bins: new Uint8Array(Math.max(4, Math.floor(length / 3))) };
    });
    for (const [i, { a, b, length }] of edges.entries()) {
        // A smooth curve may simplify to the same number of vertices twice.
        // Its outer boundary still bows away from the middle of each chord.
        for (const p of polygon) {
            const t = ((p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y)) / (length * length);
            if (t > .2 && t < .8 && -cross(a, b, p) / length > Math.max(Math.min(2.25, span * .04), span * .016))
                return null;
        }
        const prev = edges.at(i - 1);
        if (length < span * .12 || cross(prev.a, a, b) / (length * prev.length) < .35)
            return null;
    }
    for (const p of ink) {
        let on = false;
        for (const { a, b, length, bins } of edges) {
            const t = ((p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y)) / (length * length);
            if (t < -.02 || t > 1.02 || Math.abs(cross(a, b, p)) / length > Math.max(4, span * .085))
                continue;
            bins[Math.min(bins.length - 1, Math.max(0, Math.floor(t * bins.length)))] = 1;
            on = true;
        }
        if (!on)
            return null;
    }
    return edges.every(e => !e.bins.includes(0)) ? v.length : null;
}
