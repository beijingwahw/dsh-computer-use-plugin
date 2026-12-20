// Shared entropy-guided zoom pyramid pure functions.
// Kept outside tools/ and autonomy/ so both layers can consume them without a reverse dependency.
export const PYRAMID_DEFAULTS = { maxDepth: 3, epsilonRel: 0.12, epsilonAbs: 2.0 };
/** Stop when depth budget, absolute entropy floor, or relative gain exhaustion is reached. */
export function pyramidShouldStop(prevEntropy, curEntropy, depth, p = PYRAMID_DEFAULTS) {
    if (depth >= p.maxDepth)
        return true;
    if (curEntropy < p.epsilonAbs)
        return true;
    if (depth > 0 && prevEntropy > 0 && (curEntropy - prevEntropy) < p.epsilonRel * prevEntropy)
        return true;
    return false;
}
/** Select the highest-information intersecting zone that still contains the requested focus. */
export function nextPyramidRegion(current, salience, focus) {
    for (const zone of salience.zones) {
        const x0 = Math.max(current.x, zone.x);
        const y0 = Math.max(current.y, zone.y);
        const x1 = Math.min(current.x + current.width, zone.x + zone.width);
        const y1 = Math.min(current.y + current.height, zone.y + zone.height);
        if (x1 - x0 < 0.02 || y1 - y0 < 0.02)
            continue;
        if (focus.x < x0 || focus.x > x1 || focus.y < y0 || focus.y > y1)
            continue;
        return { region: { x: x0, y: y0, width: x1 - x0, height: y1 - y0 }, entropy: zone.entropy };
    }
    return null;
}
