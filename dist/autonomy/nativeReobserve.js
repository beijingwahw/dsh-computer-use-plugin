import { isDeepStrictEqual } from 'node:util';
import { imageDigest } from '../perceptualHash.js';
import { matchesNativeHit, nativeLanding } from './nativeLanding.js';
import { captureRuntime } from './runtime.surface.js';
import { normalizeUiaPerceptionPayload } from './uiaPerception.js';
// This verifier never publishes a new baseline, dispatches an action, or
// asks a model to reinterpret changed content. It can only attest the return
// of the original observation, before policy has proposed an input.
export async function confirmNativeReturn(deps, before, changed, original, fresh, point, surface, current, started, remainingMs) {
    const points = deps.nativeWatchPoints;
    const grid = before.grid;
    if (!points?.length || !grid || !changed.grid || !grid.centers || !changed.grid.centers ||
        !Number.isFinite(remainingMs) || remainingMs < 1800 || before.scope !== changed.scope ||
        grid.width !== changed.grid.width || grid.height !== changed.grid.height ||
        grid.centers !== changed.grid.centers || !isDeepStrictEqual(original, fresh) ||
        !points.some(p => p.nx === point.nx && p.ny === point.ny && p.label === point.label && p.role === point.role) ||
        (point.role !== 'checkbox' && point.role !== 'radio'))
        return false;
    for (const candidate of points) {
        const hit = nativeLanding(original, candidate.label, grid.width, grid.height);
        if (!hit || candidate.role !== hit.control.role || candidate.nx !== hit.x / grid.width ||
            candidate.ny !== hit.y / grid.height)
            return false;
    }
    const live = () => current() && performance.now() - started < 1200;
    const read = async () => {
        if (!live())
            return false;
        const hit = await deps.probe?.hitTestPoint?.(point.nx, point.ny);
        if (!live() || !matchesNativeHit(hit, point.role, point.label))
            return false;
        const tree = normalizeUiaPerceptionPayload(await deps.uiaElements?.({ width: grid.width, height: grid.height }));
        return live() && isDeepStrictEqual(original, tree);
    };
    // Check the intervening state too. Two restored observations must be
    // consecutive. A second change, even outside the landing, ends recovery.
    if (!await read())
        return false;
    const wait = deps.sleep ?? ((ms) => new Promise(resolve => setTimeout(resolve, ms)));
    for (let i = 0; i < 2; i++) {
        await wait(60);
        if (!live())
            return false;
        const restored = await captureRuntime(deps, surface);
        if (!live() || imageDigest(restored) !== before.digest || !await read())
            return false;
    }
    return live();
}
