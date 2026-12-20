import { createHash } from 'node:crypto';
import { separation } from './browserSpatial.js';
const digest = (v) => createHash('sha256').update(JSON.stringify(v)).digest('hex');
const lifetime = 10 * 60 * 1000, capacity = 64;
const offsets = new Map();
// Two positions sharing any of these shifted 24px tiles count as one sample.
// This excludes duplicate observations as well as near-adjacent clicks.
function cellsFor(key, p) {
    return [0, 1, 2, 3].map(i => digest([key, i,
        Math.floor((p.x + 12 * (i & 1)) / 24), Math.floor((p.y + 12 * (i >> 1)) / 24)]));
}
export function pointCalibration(context, spec, label, scene, path, clock = () => performance.now()) {
    if (!context || path.points.length !== 1 || !scene.mapping ||
        !['center', 'midpoint', 'perpendicular', 'bisector'].includes(spec.op))
        return;
    const { box, width, height, mapping } = scene;
    if (mapping.length !== 7 || !mapping.every(Number.isFinite) || mapping[0] <= 0 ||
        mapping[1] <= 0 || mapping[1] !== mapping[4] || mapping[2] !== 0 || mapping[3] !== 0)
        return;
    const key = digest([context.origin, context.target, context.url, spec.op, label, box, width, height, mapping]);
    const now = clock();
    if (!Number.isFinite(now))
        return;
    for (const [k, v] of offsets)
        if (now >= v.until)
            offsets.delete(k);
    const prior = offsets.get(key);
    const p = path.points[0];
    const nominal = { ...p };
    const cells = cellsFor(key, p);
    const delta = prior?.confirmed ? prior.delta : undefined;
    const input = delta ? { x: p.x - delta.x, y: p.y - delta.y } : p;
    const inside = input.x >= box.x + 4 && input.y >= box.y + 4 &&
        input.x < box.x + box.w - 4 && input.y < box.y + box.h - 4;
    // Never substitute an uncorrected click for an out-of-bounds correction.
    if (!inside)
        throw new Error('Corrected pointer outside drawing surface');
    const plan = delta ? { ...path, points: [input] } : path;
    const expiry = prior?.until ?? now + lifetime;
    const current = () => offsets.get(key) === prior && clock() < expiry;
    let sample, settled = false, consistent = false;
    return {
        plan, nominal,
        preview: { mode: delta ? 'compensated' : 'observing', support: delta ? 2 : prior ? 1 : 0,
            ...(delta ? { correction: { x: 0 - delta.x, y: 0 - delta.y } } : {}) },
        current,
        observe(marker) {
            if (settled || sample || !current() || !Number.isFinite(marker.x) || !Number.isFinite(marker.y))
                return false;
            sample = { x: marker.x - input.x, y: marker.y - input.y };
            consistent = !delta || (separation(sample, delta) <= .15 && separation(marker, path.aim) <= .9);
            return consistent;
        },
        settle(accepted) {
            if (settled)
                return;
            settled = true;
            if (!current())
                return;
            // Never commit an unconfirmed gesture or permit drift to accumulate.
            // The initial two samples establish a fixed offset and a fixed expiry.
            if (!accepted || !sample || !consistent) {
                offsets.delete(key);
                return;
            }
            const rounded = { x: Math.round(sample.x), y: Math.round(sample.y) };
            const size = Math.hypot(rounded.x, rounded.y);
            if (!(size >= 1 && size <= 3 && separation(sample, rounded) <= .15) ||
                prior && separation(rounded, prior.delta) !== 0) {
                offsets.delete(key);
                return;
            }
            if (prior) {
                if (!prior.confirmed && cells.every((c, i) => c !== prior.cells[i]))
                    offsets.set(key, { ...prior, confirmed: true });
                return;
            }
            if (offsets.size >= capacity)
                offsets.delete(offsets.keys().next().value);
            offsets.set(key, { until: now + lifetime, cells, delta: rounded, confirmed: false });
        }
    };
}
