import { measuredError, middle, separation, toleranceOf } from './browserSpatial.js';
export const isPlacement = (spec) => ['center', 'midpoint', 'perpendicular', 'bisector'].includes(spec.op);
const shift = (a, d) => ({ x: a.x + d.x, y: a.y + d.y });
// The observed outline must have passed the ordinary shape and pixel checks.
// Predict a local translation. Only the end attached to the marker moves.
// A single sample cannot establish a global mapping or authorize another click.
export function pointAdjustment(spec, scene, path, points) {
    if (!isPlacement(spec) || path.points.length !== 1)
        return null;
    const prior = measuredError(spec, scene, points);
    if (!prior || prior.worst <= .000001)
        return null;
    const found = middle(points[0]), at = path.points[0];
    const delta = { x: Math.round(at.x - found.x), y: Math.round(at.y - found.y) };
    const size = Math.hypot(delta.x, delta.y);
    const p = shift(at, delta), marker = shift(found, delta), b = scene.box;
    if (!(size >= 1 && size <= 3 && separation(marker, at) <= .15 && separation(marker, path.aim) <= .9) ||
        p.x < b.x + 4 || p.y < b.y + 4 || p.x >= b.x + b.w - 4 || p.y >= b.y + b.h - 4)
        return null;
    const expected = [{ ...points[0], ...shift(points[0], delta) }];
    for (const line of points.slice(1)) {
        if (!line.ends || line.kind !== 'line')
            return null;
        const [a, b] = line.ends;
        const [near, far] = separation(a, found) < separation(b, found) ? [a, b] : [b, a];
        if (separation(near, found) > 1.25 || separation(far, found) < 8)
            return null;
        expected.push({ ...line, ends: [shift(near, delta), far] });
    }
    const predicted = measuredError(spec, scene, expected);
    const limit = toleranceOf(spec);
    const improves = (m) => !!m && m.unit === prior.unit && m.worst < prior.worst && m.marker <= prior.marker &&
        m.within !== false && (limit === undefined || m.worst <= limit);
    if (!predicted || !improves(predicted))
        return null;
    return {
        path: { ...path, points: [p] }, predicted, delta,
        matches(actual) {
            if (actual.length !== expected.length || actual[0]?.kind !== 'circle' || !improves(measuredError(spec, scene, actual)) ||
                separation(middle(actual[0]), marker) > .15 || separation(middle(actual[0]), path.aim) > .9 ||
                Math.abs(actual[0].w - expected[0].w) > .05 || Math.abs(actual[0].h - expected[0].h) > .05 ||
                actual[0].blue !== expected[0].blue)
                return false;
            return expected.slice(1).every((line, i) => {
                const other = actual[i + 1];
                if (other?.kind !== 'line' || !other.ends)
                    return false;
                const [a, b] = line.ends, [u, v] = other.ends;
                return separation(a, u) <= .15 && separation(b, v) <= .15 || separation(a, v) <= .15 && separation(b, u) <= .15;
            });
        }
    };
}
