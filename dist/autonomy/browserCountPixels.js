import { createHash } from 'node:crypto';
import { getSharp } from '../_legacyDeps.js';
const fail = () => { throw Error('Visual count not corroborated'); };
const rgb = (s) => {
    if (typeof s !== 'string' || !/^rgb\(\d{1,3}, \d{1,3}, \d{1,3}\)$/.test(s))
        return fail();
    const c = s.slice(4, -1).split(', ').map(Number);
    if (c.some(v => v > 255))
        return fail();
    return c;
};
const diff = (a, b) => Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2]));
// Validate a fixed order of groups and operators, including their exact
// relationship to CDP hit probes. No DOM order assumption inside a group.
export function countWitness(shape, operands, raw, points) {
    const { width, height, dpr, marks, regions } = (raw ?? {});
    if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || !Number.isFinite(dpr) || dpr < 1 || dpr > 4 ||
        width < 1 || height < 1 || width > 16384 || height > 16384 || !Array.isArray(marks) || !Array.isArray(points) ||
        !operands.length || operands.length > 4 || !marks.length || marks.length > 43 || marks.length !== points.length)
        return fail();
    if ((shape !== 'square' && shape !== 'circle') || !Array.isArray(operands))
        return fail();
    const captions = [];
    for (const n of operands) {
        if (typeof n !== 'string' || !/^[1-9]\d?$/.test(n) || Number(n) > 40)
            return fail();
        if (captions.length)
            captions.push('+');
        captions.push(...Array(Number(n)).fill(undefined));
    }
    if (captions.length !== marks.length || marks.length - operands.length + 1 > 40)
        return fail();
    let left = width, top = height, right = 0, bottom = 0, floor = 0;
    const first = marks[0];
    const items = Array.from(marks, (m, i) => {
        const point = points[i], plus = !!captions[i];
        if (!m || !Array.isArray(m.box) || m.box.length !== 4 || !Array.from(m.box).every(Number.isFinite))
            return fail();
        const [x, y, w, h] = m.box;
        if (w < 8 || h < 8 || w > 96 || h > 96 || x < floor || x < 2 || y < 2 || x + w > width - 2 || y + h > height - 2 ||
            !Array.isArray(point) || point.length !== 2 || point[0] !== Math.floor(x + w / 2) || point[1] !== Math.floor(y + h / 2))
            return fail();
        if (plus) {
            if (x < right + 1 || m.border !== undefined || m.edge !== undefined)
                return fail();
            floor = x + w + 1;
        }
        else if (w !== h || w !== first.box[2] || m.color !== first.color || m.edge !== first.edge || m.border !== first.border ||
            typeof m.border !== 'number' || !Number.isFinite(m.border) || m.border < 0 || m.border > Math.min(3, w / 5))
            return fail();
        for (let j = 0; j < i; j++) {
            const [a, b, c, d] = marks[j].box;
            if (x < a + c + 1 && x + w + 1 > a && y < b + d + 1 && y + h + 1 > b)
                return fail();
        }
        left = Math.min(left, x);
        top = Math.min(top, y);
        right = Math.max(right, x + w);
        bottom = Math.max(bottom, y + h);
        return { x, y, w, h, plus, color: rgb(m.color), edge: rgb(plus ? m.color : m.edge), border: m.border ?? 0 };
    });
    // A wrapping group can paint past its parent, and an unoccupied part
    // of the board can contain unexpected paint. Inspect their union.
    if (!Array.isArray(regions) || regions.length < 1 || regions.length > 5 ||
        (regions.length !== operands.length + 1 && !(regions.length === 1 && operands.length === 1)))
        return fail();
    for (const r of regions) {
        if (!Array.isArray(r) || r.length !== 4 || !Array.from(r).every(Number.isFinite))
            return fail();
        const [u, v, w, h] = r;
        if (u < 2 || v < 2 || w < 3 || h < 3 || u + w > width - 2 || v + h > height - 2)
            return fail();
        left = Math.min(left, u);
        top = Math.min(top, v);
        right = Math.max(right, u + w);
        bottom = Math.max(bottom, v + h);
    }
    const x = Math.floor(left) - 2, y = Math.floor(top) - 2;
    const clip = { width: Math.ceil(right) + 2 - x, height: Math.ceil(bottom) + 2 - y };
    if (clip.width * clip.height * dpr * dpr > 1000000)
        return fail();
    let digest;
    // Segment the whole crop before consulting the predicted centers. A missed
    // component, merged pair or unexplained ink anywhere invalidates the count.
    function corroborate(pixels, w, h, scale) {
        if (pixels.length !== 3 * w * h)
            return fail();
        const n = w * h, bg = [pixels[0], pixels[1], pixels[2]];
        const distance = (i, c) => Math.max(Math.abs(pixels[3 * i] - c[0]), Math.abs(pixels[3 * i + 1] - c[1]), Math.abs(pixels[3 * i + 2] - c[2]));
        const mask = new Int16Array(n), queue = new Int32Array(n);
        for (let i = 0; i < n; i++)
            if (distance(i, bg) > 24)
                mask[i] = -1;
        const blobs = [];
        for (let i = 0; i < n; i++) {
            if (mask[i] !== -1)
                continue;
            if (blobs.length >= items.length)
                return fail();
            const id = blobs.length + 1;
            let a = w, b = h, c = 0, d = 0, area = 0;
            const visit = (j) => { if (mask[j] === -1) {
                mask[j] = id;
                queue[area++] = j;
            } };
            visit(i);
            for (let k = 0; k < area; k++) {
                const j = queue[k], u = j % w, v = Math.floor(j / w);
                if (!u || !v || u === w - 1 || v === h - 1)
                    return fail();
                a = Math.min(a, u);
                b = Math.min(b, v);
                c = Math.max(c, u + 1);
                d = Math.max(d, v + 1);
                visit(j - 1);
                visit(j + 1);
                visit(j - w);
                visit(j + w);
            }
            blobs.push({ a, b, c, d, area });
        }
        if (blobs.length !== items.length)
            return fail();
        // Layout can snap to a CSS pixel before device rasterization. Translate
        // from the actual rounded crop origin, then allow only the two roundings.
        const ox = Math.round(x * scale), oy = Math.round(y * scale), snap = .5 * scale + .85;
        const seen = new Set();
        for (const m of items) {
            const cx = (m.x + m.w / 2) * scale - ox, cy = (m.y + m.h / 2) * scale - oy;
            let id = mask[Math.floor(cy) * w + Math.floor(cx)];
            // A font baseline need not center the plus sign in its line box.
            if (m.plus)
                id = blobs.findIndex(r => r.a >= (m.x - x) * scale - 1 && r.c <= (m.x + m.w - x) * scale + 1 &&
                    r.b >= (m.y - y) * scale - 1 && r.d <= (m.y + m.h - y) * scale + 1) + 1;
            if (id <= 0 || seen.has(id) || diff(m.color, bg) < 55 || diff(m.edge, bg) < 55)
                return fail();
            seen.add(id);
            const { a, b, c, d, area } = blobs[id - 1], bw = c - a, bh = d - b;
            if (m.plus) {
                if (Math.min(bw, bh) < 5 || Math.abs(bw - bh) > Math.max(2, bw * .24) || area > bw * bh * .65)
                    return fail();
                let across = 0, down = 0, solid = 0;
                const cols = new Uint16Array(bw);
                for (let v = b; v < d; v++) {
                    let row = 0;
                    for (let u = a; u < c; u++) {
                        const j = v * w + u;
                        if (mask[j] !== id)
                            continue;
                        if (distance(j, m.color) < 32)
                            solid++;
                        row++;
                        cols[u - a]++;
                    }
                    if (Math.abs(v + .5 - (b + d) / 2) < bh * .21)
                        across = Math.max(across, row);
                }
                for (let i = 0; i < bw; i++)
                    if (Math.abs(i + .5 - bw / 2) < bw * .21)
                        down = Math.max(down, cols[i]);
                if (across < bw * .86 || down < bh * .86 || solid < area * .18)
                    return fail();
                continue;
            }
            const radius = m.w * scale / 2;
            if (Math.abs(a - cx + radius) > snap || Math.abs(c - cx - radius) > snap ||
                Math.abs(b - cy + radius) > snap || Math.abs(d - cy - radius) > snap)
                return fail();
            for (let v = b; v < d; v++)
                for (let u = a; u < c; u++) {
                    const dx = Math.abs(u + .5 - (a + c) / 2), dy = Math.abs(v + .5 - (b + d) / 2);
                    const inset = Math.min(bw, bh) / 2 - (shape === 'circle' ? Math.hypot(dx, dy) : Math.max(dx, dy));
                    const j = v * w + u;
                    if (inset > 1 && mask[j] !== id || inset < -1 && mask[j] === id)
                        return fail();
                    if (inset > m.border * scale + .95 && distance(j, m.color) > 12)
                        return fail();
                    if (inset > .85 && inset < m.border * scale - .85 && distance(j, m.edge) > 12)
                        return fail();
                }
        }
        const signature = createHash('sha256').update(pixels).digest('hex');
        if (digest !== undefined && digest !== signature)
            return fail();
        digest = signature;
    }
    return { captions, async verify(read) {
            // CDP clip can change the emulated device scale during capture. Keep
            // page metrics untouched and extract only the bound region locally.
            const shot = await read('Page.captureScreenshot', { format: 'png', fromSurface: true, captureBeyondViewport: false });
            if (typeof shot.data !== 'string' || shot.data.length > 16000000)
                return fail();
            const sharp = await getSharp();
            const image = sharp(Buffer.from(shot.data, 'base64'), { limitInputPixels: 24000000 });
            const meta = await image.metadata();
            // A second debugger session can receive a CSS-pixel surface.
            const scale = meta.width === width && meta.height === height ? 1 : dpr;
            if (meta.format !== 'png' || meta.channels !== 3 || Math.abs(width * scale - meta.width) > .51 ||
                Math.abs(height * scale - meta.height) > .51)
                return fail();
            const left = Math.round(x * scale), top = Math.round(y * scale);
            const w = Math.round((x + clip.width) * scale) - left, h = Math.round((y + clip.height) * scale) - top;
            corroborate(await image.extract({ left, top, width: w, height: h }).raw().toBuffer(), w, h, scale);
        } };
}
