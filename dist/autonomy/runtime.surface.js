// Runtime Surface Director 的自主环适配助手：无 director 时完整回落旧调用形状。
import * as backend from '../physicalBackend.js';
export async function resolveRuntimeSurface(deps, request = {}) {
    if (!deps.surfaceDirector)
        return null;
    const decision = await deps.surfaceDirector.resolve({
        windowId: deps.activeTargetWindowId?.() ?? deps.targetWindowId,
        surfaceHint: await deps.surfaceHint?.(),
        ...request,
    });
    if (!decision.ok)
        throw new Error(`surface director rejected target (${decision.issue})`);
    return decision.surface;
}
const readers = new WeakMap();
export async function captureRuntime(deps, surface) {
    const target = surface === undefined ? await resolveRuntimeSurface(deps) : surface;
    if (!deps.capture && process.platform === 'win32' && deps.lastSnapshotRef &&
        (target === null || /^host:\d+$/.test(target))) {
        let read = readers.get(deps.lastSnapshotRef);
        if (!read) {
            read = backend.createCleanFrameReader();
            readers.set(deps.lastSnapshotRef, read);
        }
        return read(target ?? undefined, deps.activeTargetWindowId?.() ?? deps.targetWindowId ?? null, deps.onCleanCapture);
    }
    const capture = deps.capture ?? ((selected) => selected === undefined ? backend.captureCleanPng() : backend.captureCleanPng(undefined, selected));
    return target === null ? capture() : capture(target);
}
export function runtimeEvidenceSurface(deps) {
    try {
        const explicit = deps.evidenceSurface?.();
        if (explicit !== undefined && explicit !== null)
            return explicit;
    }
    catch { /* 显式证据表面故障时继续尝试 director */ }
    try {
        const directed = deps.surfaceDirector?.current();
        if (directed !== undefined && directed !== null)
            return directed;
    }
    catch { /* director 故障不阻塞证据旁路 */ }
    try {
        return deps.activeTargetWindowId?.() ?? deps.targetWindowId ?? null;
    }
    catch {
        return null;
    }
}
