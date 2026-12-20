import { createHash } from 'node:crypto';
import { gridProbes } from './browserGrid.js';
import { getSharp } from '../_legacyDeps.js';
import { outlineSides } from './browserOutline.js';
const channels = (rgb) => [rgb >> 16, (rgb >> 8) & 255, rgb & 255];
const difference = (a, b) => Math.max(...a.map((c, i) => Math.abs(c - b[i])));
export function validateScene(s) {
    if (!s || !Array.isArray(s.items) || !Array.isArray(s.buttons) || !s.items.length || s.items.length > 48 || s.buttons.length > 16 ||
        ![s.width, s.height].every(n => Number.isSafeInteger(n) && n >= 32 && n <= 12000) ||
        !Number.isFinite(s.scale) || s.scale < .5 || s.scale > 5 || !Number.isInteger(s.bg) || s.bg < 0 || s.bg > 0xffffff)
        return false;
    const check = (r) => r && [r.x, r.y, r.w, r.h].every(Number.isFinite) && r.x >= 0 && r.y >= 0 &&
        r.w >= 2 && r.h >= 5 && r.x + r.w <= s.width && r.y + r.h <= s.height;
    const maxArea = 4000000 / Math.max(1, s.scale * s.scale);
    if (!check(s.box) || s.box.w * s.box.h > maxArea || s.items.some(m => !check(m) ||
        !Number.isInteger(m.rgb) || m.rgb < 0 || m.rgb > 0xffffff || !Number.isFinite(m.size) || m.size <= 0 ||
        m.x + m.w / 2 < s.box.x || m.y + m.h / 2 < s.box.y || m.x + m.w / 2 >= s.box.x + s.box.w || m.y + m.h / 2 >= s.box.y + s.box.h ||
        (m.kind === 'letter' ? !/^[a-zA-Z]$/.test(m.glyph ?? '') : m.kind === 'digit' ? !/^\d$/.test(m.glyph ?? '') : m.glyph !== undefined)))
        return false;
    if (s.items.reduce((a, m) => a + m.w * m.h, 0) > maxArea)
        return false;
    return s.buttons.every(b => check(b) && b.w >= 8 && b.h >= 8 && typeof b.name === 'string') &&
        new Set(s.buttons.map(b => b.name)).size === s.buttons.length;
}
export async function readFigurePixels(s, raw) {
    if (!validateScene(s) || typeof raw !== 'string' || raw.length > 16000000)
        throw Error('Invalid scene');
    const sharp = await getSharp();
    const image = sharp(Buffer.from(raw, 'base64'), { limitInputPixels: 24000000 });
    const meta = await image.metadata();
    // A second CDP connection can deliver CSS-sized screenshots even
    // when devicePixelRatio is emulated. Reject any third coordinate frame.
    if (meta.format !== 'png' || ![1, s.scale].some(k => Math.abs(meta.width - s.width * k) <= 1 && Math.abs(meta.height - s.height * k) <= 1))
        throw Error('Viewport scale mismatch');
    const sx = meta.width / s.width, sy = meta.height / s.height;
    const r = s.box, left = Math.round(r.x * sx), top = Math.round(r.y * sy);
    const width = Math.round((r.x + r.w) * sx) - left, height = Math.round((r.y + r.h) * sy) - top;
    if (width * height > 4100000)
        throw Error('Excessive figure area');
    const data = await image.extract({ left, top, width, height }).removeAlpha().raw().toBuffer();
    if (data.length !== width * height * 3)
        throw Error('Invalid sample');
    const pixel = (x, y) => {
        const i = 3 * (x + y * width);
        return [data[i], data[i + 1], data[i + 2]];
    };
    const bg = channels(s.bg);
    if (s.board) {
        const { rows, ink, marks, terminal } = s.board;
        if (s.cards || s.grid || marks.length !== s.items.length || ink.length !== 2 * rows.length ||
            ink.length && ink.length !== s.items.length)
            throw Error('Invalid board');
        // The native button bevel and background can change on press. Compare
        // foreground glyph masks, colour swatches and numeric labels instead.
        const mask = Buffer.alloc(width * height);
        const check = (b, rgb, solid = false, exact = false) => {
            const fill = channels(rgb);
            const x0 = Math.ceil(b.x * sx) - left, y0 = Math.ceil(b.y * sy) - top;
            const x1 = Math.floor((b.x + b.w) * sx) - left, y1 = Math.floor((b.y + b.h) * sy) - top;
            if (x0 < 0 || x1 > width || y0 < 0 || y1 > height || x1 <= x0 || y1 <= y0)
                throw Error('Choice outside sample');
            let count = 0;
            for (let y = y0; y < y1; y++)
                for (let x = x0; x < x1; x++) {
                    if (difference(pixel(x, y), fill) <= (solid ? 3 : 36)) {
                        count++;
                        mask[x + y * width] = 1;
                    }
                }
            if (count < Math.max(3, (x1 - x0) * (y1 - y0) * (solid ? .88 : .023)))
                throw Error('Missing choice paint');
            if (exact && difference(fill, bg) < 65)
                throw Error('Indistinct number');
        };
        for (const label of rows)
            check(label, label.rgb, false, true);
        for (const [i, m] of s.items.entries()) {
            if (ink.length) {
                if (difference(channels(ink[i].rgb), channels(m.rgb)) < 65)
                    throw Error('Indistinct choice');
                check(ink[i], ink[i].rgb);
            }
            else {
                check(m, m.rgb, true);
                const border = marks[i];
                if (border !== null) {
                    for (const [x, y] of [[m.x - 1, m.y + m.h / 2], [m.x + m.w, m.y + m.h / 2], [m.x + m.w / 2, m.y - 1], [m.x + m.w / 2, m.y + m.h]]) {
                        const a = Math.floor((x + .5) * sx) - left, b = Math.floor((y + .5) * sy) - top;
                        if (a < 0 || a >= width || b < 0 || b >= height || difference(pixel(a, b), channels(border)) > 8)
                            throw Error('Missing selection border');
                    }
                }
            }
        }
        check(terminal, terminal.rgb);
        return { data: mask, sides: undefined, faceDigest: undefined };
    }
    if (s.cards) {
        const { open, ink } = s.cards;
        let faceDigest;
        if (s.grid || s.items.length > 8 || open < -1 || open >= s.items.length || !Number.isInteger(open) ||
            (open >= 0) !== !!ink)
            throw Error('Invalid card face');
        const coverage = (box, min) => {
            const fill = channels(box.rgb);
            const x0 = Math.ceil(box.x * sx) - left, y0 = Math.ceil(box.y * sy) - top;
            const x1 = Math.floor((box.x + box.w) * sx) - left, y1 = Math.floor((box.y + box.h) * sy) - top;
            if (x0 < 0 || x1 > width || y0 < 0 || y1 > height || x1 <= x0 || y1 <= y0)
                throw Error('Card out of frame');
            let support = 0;
            for (let y = y0; y < y1; y++)
                for (let x = x0; x < x1; x++)
                    if (difference(pixel(x, y), fill) <= 24)
                        support++;
            if (support < Math.max(4, (x1 - x0) * (y1 - y0) * min))
                throw Error('Missing card paint');
        };
        for (const [i, m] of s.items.entries()) {
            if (i !== open && difference(channels(m.rgb), bg) < 50)
                throw Error('Indistinct card back');
            coverage(m, i === open ? .48 : .18);
            if (i === open) {
                const digest = createHash('sha256');
                const x0 = Math.ceil(m.x * sx) - left, x1 = Math.floor((m.x + m.w) * sx) - left;
                for (let y = Math.ceil(m.y * sy) - top; y < Math.floor((m.y + m.h) * sy) - top; y++)
                    digest.update(data.subarray((y * width + x0) * 3, (y * width + x1) * 3));
                faceDigest = digest.digest('hex');
            }
        }
        if (ink) {
            if (difference(channels(ink.rgb), channels(s.items[open].rgb)) < 90)
                throw Error('Indistinct card ink');
            coverage(ink, .035);
        }
        return { data, sides: undefined, faceDigest };
    }
    if (s.grid) {
        const { axes, labels } = s.grid;
        const probes = gridProbes(s);
        for (const [i, m] of [...axes, ...labels].entries()) {
            const ink = channels(m.rgb);
            if (difference(ink, bg) < 60)
                throw Error('Indistinct grid evidence');
            const hasInk = (a, b) => a >= 0 && b >= 0 && a < width && b < height &&
                difference(pixel(a, b), ink) <= difference(ink, bg) * .73;
            if (i < axes.length) {
                for (const p of probes[i]) {
                    const x = Math.round(p.x * sx) - left, y = Math.round(p.y * sy) - top;
                    if (![-1, 0, 1].some(k => hasInk(x + (m.h ? k : 0), y + (m.w ? k : 0))))
                        throw Error('Missing grid axis');
                }
            }
            else {
                let count = 0;
                for (let y = Math.floor(m.y * sy) - top; y < Math.ceil((m.y + m.h) * sy) - top; y++)
                    for (let x = Math.floor(m.x * sx) - left; x < Math.ceil((m.x + m.w) * sx) - left; x++)
                        if (hasInk(x, y))
                            count++;
                if (count < Math.max(3, m.w * m.h * sx * sy * .035))
                    throw Error('Missing grid label');
            }
        }
    }
    if (s.items[0].kind === 'canvas') {
        // Two contrast thresholds must independently produce the same answer.
        const sides = (cut) => {
            const ink = [];
            let x0 = width, y0 = height, x1 = 0, y1 = 0;
            for (let y = 0; y < height; y++)
                for (let x = 0; x < width; x++) {
                    if (difference(pixel(x, y), bg) < cut)
                        continue;
                    if (!x || !y || x === width - 1 || y === height - 1 || ink.length >= 100000)
                        return null;
                    ink.push({ x, y });
                    x0 = Math.min(x0, x);
                    x1 = Math.max(x1, x);
                    y0 = Math.min(y0, y);
                    y1 = Math.max(y1, y);
                }
            return outlineSides(ink, Math.max(x1 - x0, y1 - y0));
        };
        const n = sides(80);
        if (!n || n !== sides(150))
            throw Error('Unresolved outline');
        return { data, sides: n };
    }
    for (const m of s.items) {
        const fill = channels(m.rgb), swatch = m.kind === 'swatch';
        const text = m.kind === 'letter' || m.kind === 'digit';
        const x0 = Math.max(0, Math.floor(m.x * sx) - left), x1 = Math.min(width, Math.ceil((m.x + m.w) * sx) - left);
        const y0 = Math.max(0, Math.floor(m.y * sy) - top), y1 = Math.min(height, Math.ceil((m.y + m.h) * sy) - top);
        const contrast = difference(fill, bg);
        if (!swatch && contrast < 36 || x1 <= x0 || y1 <= y0)
            throw Error('Indistinct item');
        let support = 0, edge = 0, total = 0;
        for (let y = y0; y < y1; y++)
            for (let x = x0; x < x1; x++) {
                const p = pixel(x, y);
                const close = difference(p, fill) <= (text ? Math.min(95, contrast * .4) : 12);
                const border = x - x0 < 2 * sx || x1 - x <= 2 * sx || y - y0 < 2 * sy || y1 - y <= 2 * sy;
                if (swatch && border) {
                    if (difference(p, bg) >= 36)
                        edge++;
                    continue;
                }
                total++;
                if (close)
                    support++;
            }
        const fraction = swatch ? .98 : text ? .012 : m.kind === 'triangle' ? .22 : m.kind === 'circle' ? .48 : .68;
        if (support < Math.max(2, total * fraction) || swatch && contrast < 36 && edge < Math.min(x1 - x0, y1 - y0))
            throw Error('Insufficient painted support');
    }
    return { data, sides: undefined };
}
