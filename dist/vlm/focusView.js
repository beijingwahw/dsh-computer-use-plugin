import { focusAxis } from './focusAxis.js';
/** Keep both proposals at the same scale and at their tile centers even
 * at a display edge. The other proposal's center must be outside the tile. */
export async function pairedView(sharp, image, width, height, a, b, tolerance, signal) {
    signal.throwIfAborted();
    const separation = Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
    const half = Math.floor(Math.min(512, Math.min(width, height) / 8, separation - 1));
    if (half < Math.max(16, 4 * tolerance))
        return null;
    const side = 2 * half, stride = side + 8;
    const tile = async (p) => {
        signal.throwIfAborted();
        const left = Math.max(0, p.x - half), top = Math.max(0, p.y - half);
        const w = Math.min(width, p.x + half) - left, h = Math.min(height, p.y + half) - top;
        const input = await sharp(image).extract({ left, top, width: w, height: h }).png().toBuffer();
        return { input, left: left - p.x + half, top: top - p.y + half };
    };
    const first = await tile(a), second = await tile(b);
    const area = { left: 0, top: 0, width: stride + side, height: side };
    return {
        area,
        async render(swap) {
            signal.throwIfAborted();
            const [left, right] = swap ? [second, first] : [first, second];
            return sharp({ create: { width: area.width, height: side, channels: 3, background: '#888888' } })
                .composite([left, { ...right, left: stride + right.left }]).png().toBuffer();
        },
        // A detector cannot propose a new point. It can only support a real
        // pixel near the center of one patch, never the gutter or padding.
        identify(vote, swap) {
            const right = vote.x >= stride;
            const dx = vote.x - (right ? stride : 0) - half, dy = vote.y - half;
            const original = right === swap;
            const p = original ? a : b;
            if (Math.hypot(dx, dy) > tolerance || p.x + dx < 0 || p.x + dx >= width ||
                p.y + dy < 0 || p.y + dy >= height)
                return null;
            return original ? 'original' : 'crop';
        },
    };
}
/** Full-screen re-observation. Test a pre-existing candidate in BOTH
 * coordinate systems. The observed point is never used as a new proposal. */
export async function focusView(sharp, image, width, height, point, signal) {
    signal.throwIfAborted();
    if (Math.min(width, height) < 40 || Math.max(width, height) > 8 * Math.min(width, height))
        return null;
    const ratio = Math.min(1, Math.sqrt(4194304 / (width * height)));
    const w = Math.floor(width * ratio), h = Math.floor(height * ratio);
    const sx = w / width, sy = h / height;
    const fx = (point.x + .5) * sx, fy = (point.y + .5) * sy;
    const ax = focusAxis(w, fx), ay = focusAxis(h, fy);
    const source = sharp(image, { limitInputPixels: 36000000 });
    if (ratio < 1)
        source.resize(w, h, { fit: 'fill' });
    const data = await source.ensureAlpha().raw().toBuffer();
    signal.throwIfAborted();
    if (data.length !== w * h * 4)
        return null;
    for (let a = 3; a < data.length; a += 4)
        if (data[a] !== 255)
            return null;
    const rgb = Buffer.alloc(w * h * 3);
    const stride = w * 4;
    let distinct = false;
    for (let y = 0; y < h; y++) {
        if (y && y % 256 === 0) {
            await new Promise(resolve => setImmediate(resolve));
            signal.throwIfAborted();
        }
        const row = ay.index[y] * stride, v = ay.weight[y];
        for (let x = 0; x < w; x++) {
            const start = row + ax.index[x] * 4, u = ax.weight[x];
            for (let c = 0; c < 3; c++) {
                const a = start + c, b = a + stride;
                const top = data[a] + u * (data[a + 4] - data[a]);
                const bottom = data[b] + u * (data[b + 4] - data[b]);
                const value = Math.round(top + v * (bottom - top));
                if (value !== data[(y * w + x) * 4 + c])
                    distinct = true;
                rgb[(y * w + x) * 3 + c] = value;
            }
        }
    }
    // Identical pixels cannot corroborate the first view.
    if (!distinct)
        return null;
    const png = await sharp(rgb, { raw: { width: w, height: h, channels: 3 } }).png().toBuffer();
    signal.throwIfAborted();
    if (!png.length || png.length > 24 * 1024 * 1024)
        return null;
    return {
        png, width: w, height: h,
        confirms(other, tolerance, candidate) {
            if (!Number.isInteger(other.x) || !Number.isInteger(other.y) || other.x < 0 || other.x >= w ||
                other.y < 0 || other.y >= h || !Number.isFinite(tolerance) || tolerance <= 0)
                return false;
            if (candidate && (!Number.isInteger(candidate.x) || !Number.isInteger(candidate.y) ||
                candidate.x < 0 || candidate.x >= width || candidate.y < 0 || candidate.y >= height))
                return false;
            const cx = candidate ? (candidate.x + .5) * sx : fx;
            const cy = candidate ? (candidate.y + .5) * sy : fy;
            const x = other.x + .5, y = other.y + .5;
            return Math.hypot((ax.invert(x) - cx) / sx, (ay.invert(y) - cy) / sy) <= tolerance &&
                Math.hypot((ax.project(cx) - x) / sx, (ay.project(cy) - y) / sy) <= tolerance;
        },
    };
}
