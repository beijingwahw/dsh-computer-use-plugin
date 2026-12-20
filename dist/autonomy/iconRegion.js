import { isDeepStrictEqual } from 'node:util';
import { sameControlToken } from './controlEvidence.js';
import { matchesNativeHit, nativeLanding, sameNativeLanding } from './nativeLanding.js';
const inside = (p, b) => p.x >= b.x0 && p.y >= b.y0 && p.x < b.x1 && p.y < b.y1;
// Only a literal named button has enough independent semantics to plan a
// landing before vision runs. A qualified description keeps point semantics.
export function regionButton(target) {
    const m = /^(?:"([^"]+)"|「([^」]+)」|“([^”]+)”)(?: button|按钮)$/iu.exec(target);
    return m ? m[1] ?? m[2] ?? m[3] : null;
}
/** Bind the accessible button, its local obstacles and a free interior
 * before the first model request. The model has no way to change the plan. */
export function planButtonRegion(tree, label, width, height) {
    const initial = nativeLanding(tree, label, width, height);
    if (!initial || initial.control.role !== 'button' || !label || label !== label.trim() ||
        /[\p{Cc}\p{Cf}"“”「」]/u.test(label))
        return null;
    const { control, x, y, win, radius } = initial;
    const { bbox, controlToken } = control;
    if (!sameControlToken(controlToken, controlToken, true))
        return null;
    const fold = (s) => s.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
    const others = (t, self) => {
        const intersects = (b) => b.x1 > bbox.x0 && b.x0 < bbox.x1 && b.y1 > bbox.y0 && b.y0 < bbox.y1;
        const peers = t.elements.filter(e => e !== self);
        const disabled = t.disabledControls ?? [];
        if ([...peers, ...disabled].some(e => fold(e.label) === fold(label) || e.controlToken === controlToken))
            return null;
        return { enabled: peers.filter(e => intersects(e.bbox)), disabled: disabled.filter(e => intersects(e.bbox)) };
    };
    const obstacles = others(tree, control);
    if (!obstacles)
        return null;
    const center = { x, y };
    const accepts = (t) => {
        const candidate = nativeLanding(t, label, width, height);
        return !!candidate && sameNativeLanding(candidate, win, bbox, 'button', center, radius) &&
            candidate.control.controlToken === controlToken && isDeepStrictEqual(obstacles, others(t, candidate.control));
    };
    const points = [center];
    const visual = (offsetX, offsetY) => ({
        landing: { x: x - offsetX, y: y - offsetY },
        assess(a, b) {
            const pair = [a, b].map(p => ({ x: p.x + offsetX, y: p.y + offsetY }));
            if (pair.some(p => !inside(p, bbox) || obstacles.disabled.some(e => inside(p, e.bbox))))
                return null;
            points.push(...pair);
            if (pair.some(p => obstacles.enabled.some(e => inside(p, e.bbox))))
                return 'overlap';
            // Large containers must not turn distant clicks into agreement.
            const limit = Math.min(48, (bbox.x1 - bbox.x0) / 3, (bbox.y1 - bbox.y0) / 3);
            return Math.hypot(a.x - b.x, a.y - b.y) <= limit ? 'interior' : 'distant';
        },
    });
    async function probe(deps, current) {
        const r = Math.min(radius, 4);
        for (const [dx, dy] of [[-r, 0], [r, 0], [0, -r], [0, r], [0, 0]]) {
            if (!current())
                return false;
            const hit = await deps.probe?.hitTestPoint?.((x + dx) / width, (y + dy) / height);
            if (!current() || !matchesNativeHit(hit, 'button', label) ||
                !sameControlToken(controlToken, hit?.controlToken, true))
                return false;
        }
        return true;
    }
    return { control, center, accepts, points, visual, probe };
}
