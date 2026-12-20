import { createHash } from 'node:crypto';
import { getSharp } from '../_legacyDeps.js';
import { dhash, imageDigest } from '../perceptualHash.js';
import { captureRuntime, resolveRuntimeSurface } from './runtime.surface.js';
const TILE = 64;
const MARGIN = 16;
// Only cache successful built-in decoding. Caller-provided sensors remain live.
const frameHashes = new WeakMap();
export function visualScope(deps, surface) {
    return JSON.stringify([surface, deps.activeTargetWindowId?.() ?? deps.targetWindowId ?? null]);
}
// Only the hashes survive the decode. Bound both the pixel budget and the
// longest side so a pathological aspect ratio cannot allocate millions of tiles.
async function tileGrid(image, watch) {
    try {
        const sharp = await getSharp();
        const decoder = sharp(image, { limitInputPixels: 36000000 });
        const { width, height } = await decoder.metadata();
        if (width > 16384 || height > 16384)
            return null;
        const pixels = await decoder.ensureAlpha().raw().toBuffer();
        if (pixels.length !== width * height * 4)
            return null;
        const hashes = [];
        const tile = Buffer.allocUnsafe(TILE * TILE * 4);
        for (let y = 0; y < height; y += TILE) {
            for (let x = 0; x < width; x += TILE) {
                const bytes = Math.min(TILE, width - x) * 4;
                let offset = 0;
                for (let row = y; row < Math.min(height, y + TILE); row++) {
                    const start = (row * width + x) * 4;
                    offset += pixels.copy(tile, offset, start, start + bytes);
                }
                hashes.push(createHash('sha256').update(tile.subarray(0, offset)).digest('hex'));
            }
        }
        // Commit to every preflighted 9x9 landing core, including the untouched
        // suffix. This uses the existing decode and retains no screenshot pixels.
        const result = { width, height, hashes };
        if (watch?.length && watch.length <= 32) {
            const centers = createHash('sha256');
            for (const p of watch) {
                const x = Math.round(p.nx * width), y = Math.round(p.ny * height);
                if (!Number.isSafeInteger(x) || !Number.isSafeInteger(y) ||
                    x < 4 || x + 4 >= width || y < 4 || y + 4 >= height)
                    return result;
                centers.update(JSON.stringify([x, y]));
                for (let j = y - 4; j <= y + 4; j++) {
                    const offset = (j * width + x - 4) * 4;
                    centers.update(pixels.subarray(offset, offset + 36));
                }
            }
            result.centers = centers.digest('hex');
        }
        return result;
    }
    catch {
        return null;
    }
}
export async function observeFrame(image, scope, previous, watch) {
    return gridForDigest(image, scope, previous, imageDigest(image), watch);
}
async function gridForDigest(image, scope, previous, digest, watch) {
    const watched = watch?.length && watch.length <= 32 ? JSON.stringify(watch.map(p => [p.nx, p.ny])) : undefined;
    if (previous?.grid && previous.scope === scope && previous.digest === digest && previous.watched === watched)
        return previous;
    return { scope, digest, grid: await tileGrid(image, watch), ...(watched ? { watched } : {}) };
}
export async function measureFrame(deps, image, scope, previous, watch, exact = false, observed = previous) {
    const digest = previous !== undefined || observed ? imageDigest(image) : undefined;
    if (exact && observed && digest !== observed.digest)
        return { hash: null, frame: undefined };
    const cached = !deps.dhashOf && observed?.scope === scope && observed.digest === digest
        ? frameHashes.get(observed) : undefined;
    const [hash, frame] = await Promise.all([
        cached ?? (deps.dhashOf ?? dhash)(image).catch(() => null),
        previous === undefined ? undefined : gridForDigest(image, scope, previous, digest, watch),
    ]);
    if (frame && hash && !deps.dhashOf)
        frameHashes.set(frame, hash);
    return { hash, frame };
}
/** Check every decoded tile used by an OCR crop, including text outside the landing tile. */
export function samePixelRegion(before, after, box) {
    if (before.scope !== after.scope)
        return false;
    const a = before.grid, b = after.grid;
    if (!a || !b || a.width !== b.width || a.height !== b.height)
        return false;
    const { x0, y0, x1, y1 } = box;
    if (![x0, y0, x1, y1].every(Number.isInteger) || x0 < 0 || x0 >= x1 || x1 > a.width ||
        y0 < 0 || y0 >= y1 || y1 > a.height)
        return false;
    const cols = Math.ceil(a.width / TILE);
    for (let y = Math.floor(y0 / TILE); y * TILE < y1; y++) {
        for (let x = Math.floor(x0 / TILE); x * TILE < x1; x++) {
            const i = y * cols + x;
            if (!a.hashes[i] || a.hashes[i] !== b.hashes[i])
                return false;
        }
    }
    return true;
}
// Compare all cells overlapping the landing neighbourhood, including cells
// across a tile seam. Screen edges are inclusive in normalised pointer space.
export function sameLandings(before, after, points) {
    if (before.scope !== after.scope || !points.length)
        return false;
    if (points.some(({ nx, ny }) => !Number.isFinite(nx) || !Number.isFinite(ny)
        || nx < 0 || nx > 1 || ny < 0 || ny > 1))
        return false;
    if (before.digest === after.digest)
        return true;
    const a = before.grid, b = after.grid;
    if (!a || !b || a.width !== b.width || a.height !== b.height)
        return false;
    const cols = Math.ceil(a.width / TILE);
    const cell = (n, size) => Math.floor(Math.max(0, Math.min(size - 1, n)) / TILE);
    return points.every(({ nx, ny }) => {
        const x = nx * a.width, y = ny * a.height;
        for (let j = cell(y - MARGIN, a.height); j <= cell(y + MARGIN, a.height); j++) {
            for (let i = cell(x - MARGIN, a.width); i <= cell(x + MARGIN, a.width); i++) {
                if (a.hashes[j * cols + i] !== b.hashes[j * cols + i])
                    return false;
            }
        }
        return true;
    });
}
/** W1, dHash and target checks share the capture port. Samples never publish
 * a new perception baseline, even if they complete after a dispatch timeout. */
export function createFramePorts(deps) {
    // buildAutonomyStack fills missing ports on the host deps. A subsequent
    // run on the same tool retains that port and its lastSnapshotRef. Keep
    // both readers attached to the same visual reference as the new writer.
    const reference = deps.preDispatchFrameHash?.visual?.reference ?? { current: null };
    const surface = () => deps.surfaceDirector?.current() ?? null;
    const sample = async (baseline, exact = false) => {
        try {
            const observed = reference.current;
            const selected = surface() ?? await resolveRuntimeSurface(deps);
            const scope = visualScope(deps, selected);
            const image = await captureRuntime(deps, selected);
            if (!Buffer.isBuffer(image) || image.length === 0)
                return null;
            if (observed && observed.scope !== scope)
                return null;
            const { hash, frame } = await measureFrame(deps, image, scope, baseline, undefined, exact, observed);
            if (!hash?.trim() || scope !== visualScope(deps, surface()) || observed !== reference.current)
                return null;
            return { hash, frame };
        }
        catch {
            return null;
        }
    };
    const frameHash = async () => (await sample(undefined, true))?.hash ?? null;
    const preDispatchFrameHash = Object.assign(async () => (await sample())?.hash ?? null, { visual: { reference, sample } });
    return { reference, frameHash, preDispatchFrameHash };
}
