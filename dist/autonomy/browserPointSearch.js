import { checkEffect, measuredError, middle, separation, validSpatial } from './browserSpatial.js';
import { isPlacement, pointAdjustment } from './browserPointRefinement.js';
const shifted = (a, d) => ({ x: a.x + d.x, y: a.y + d.y });
// The new circle and the attached end of each segment follow the input.
// Its remote endpoint stays fixed. Nothing here assumes access to the
// application's latent coordinate system or to the value of its reward.
function predict(points, delta) {
    const center = middle(points[0]);
    const model = [{ ...points[0], ...shifted(points[0], delta) }];
    for (const link of points.slice(1)) {
        if (!link.ends || link.kind !== 'line')
            return;
        const [a, b] = link.ends;
        const [near, far] = separation(a, center) < separation(b, center) ? [a, b] : [b, a];
        if (!(separation(near, center) <= 1.25 && separation(far, center) >= 8))
            return;
        const p = shifted(near, delta);
        model.push({ ...link, x: Math.min(p.x, far.x), y: Math.min(p.y, far.y),
            w: Math.abs(p.x - far.x), h: Math.abs(p.y - far.y), ends: [p, far] });
    }
    return model;
}
function agrees(model, actual) {
    if (actual.length !== model.length || actual[0]?.kind !== 'circle' ||
        !(separation(middle(actual[0]), middle(model[0])) <= .15 &&
            Math.abs(actual[0].w - model[0].w) <= .05 && Math.abs(actual[0].h - model[0].h) <= .05))
        return false;
    return model.every((m, i) => {
        const n = actual[i];
        if (!n || m.blue !== n.blue || m.kind !== n.kind)
            return false;
        if (!i)
            return true;
        if (!n.ends || n.ends.length !== 2)
            return false;
        const [a, b] = m.ends, [p, q] = n.ends;
        return separation(a, p) <= .15 && separation(b, q) <= .15 || separation(a, q) <= .15 && separation(b, p) <= .15;
    });
}
// Compare all 28 nonzero integer displacements in a radius-three disk.
// A tolerance is a hard bound. When the old policy already has a solution,
// accept a different solution only if it strictly beats its predicted loss.
export function searchPoint(spec, scene, path, points, compensated = false) {
    if (!validSpatial(spec) || !isPlacement(spec) || path.points.length !== 1 || !Array.isArray(points) || points.length > 3 ||
        !points[0] || !points.every(m => m && typeof m.blue === 'boolean' &&
        [m.x, m.y, m.w, m.h].every(Number.isFinite) && (!m.ends || m.ends.length === 2 &&
        m.ends.every(p => p && Number.isFinite(p.x) && Number.isFinite(p.y)))))
        return;
    const at = path.points[0], box = scene.box;
    if (!at || !Number.isSafeInteger(at.x) || !Number.isSafeInteger(at.y) ||
        checkEffect({ op: spec.op }, scene, path, { points }) === null)
        return;
    const prior = measuredError(spec, scene, points);
    if (!prior)
        return;
    const fallback = compensated || prior.within === true ? null : pointAdjustment(spec, scene, path, points);
    const reference = fallback?.predicted ?? prior;
    const report = { tested: 0, feasible: 0, reference, decision: fallback ? 'translation' : 'keep' };
    const keep = { report, choice: fallback };
    if (reference.worst === 0 || prior.within === true)
        return keep;
    const angular = prior.unit === 'deg';
    // Keep the intended aim under the marker. For angles a small increase
    // in marker error is allowed only if both errors stay within one degree.
    const radius = angular ? Math.min(3, points[0].w / 2) : .9;
    const eligible = (m) => m.unit === prior.unit && m.within !== false && m.worst < prior.worst &&
        m.worst < reference.worst && (!angular || m.marker <= reference.marker || m.worst <= 1);
    let best;
    for (let x = -3; x <= 3; x++)
        for (let y = -3; y <= 3; y++) {
            const size = x * x + y * y;
            if (!size || size > 9)
                continue;
            report.tested++;
            const delta = { x, y }, input = shifted(at, delta);
            if (input.x < box.x + 4 || input.y < box.y + 4 || input.x >= box.x + box.w - 4 || input.y >= box.y + box.h - 4)
                continue;
            const model = predict(points, delta);
            if (!model || separation(middle(model[0]), path.aim) > radius ||
                checkEffect(spec, scene, path, { points: model }) === null)
                continue;
            const metric = measuredError(spec, scene, model);
            if (!metric || !eligible(metric))
                continue;
            // Avoid another action for a microscopic gain. Crossing an explicit
            // user threshold takes priority over the minimum improvement.
            if (reference.within !== false && reference.worst - metric.worst < (angular ? .025 : .05))
                continue;
            report.feasible++;
            if (!best || metric.worst < best.metric.worst || metric.worst === best.metric.worst &&
                (metric.marker < best.metric.marker || metric.marker === best.metric.marker && size < best.size))
                best = { delta, input, model, metric, size };
        }
    if (!best)
        return keep;
    report.decision = 'search';
    const { input, metric, delta, model } = best;
    return { report, choice: {
            path: { ...path, points: [input] }, predicted: metric, delta,
            matches(actual) {
                if (!Array.isArray(actual) || !agrees(model, actual) || separation(middle(actual[0]), path.aim) > radius ||
                    checkEffect(spec, scene, path, { points: actual }) === null)
                    return false;
                const observed = measuredError(spec, scene, actual);
                return !!observed && eligible(observed);
            }
        } };
}
