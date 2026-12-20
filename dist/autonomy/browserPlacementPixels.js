import { getSharp } from '../_legacyDeps.js';
import { center } from './browserPlacement.js';
export async function placementPixels(b, data) {
    if (typeof data !== 'string' || data.length > 16000000)
        throw Error('Missing placement screenshot');
    const sharp = await getSharp();
    const image = sharp(Buffer.from(data, 'base64'), { limitInputPixels: 24000000 });
    const meta = await image.metadata();
    const scale = [1, b.scale].find(k => Math.abs(meta.width - b.width * k) <= .51 && Math.abs(meta.height - b.height * k) <= .51);
    if (meta.format !== 'png' || !scale)
        throw Error('Inconsistent pixel scale');
    const rgb = await image.removeAlpha().raw().toBuffer(), info = meta;
    if (rgb.length !== 3 * info.width * info.height)
        throw Error('Unexpected pixel format');
    const sample = (x, y, color) => {
        const u = Math.floor(x * scale), v = Math.floor(y * scale);
        if (u < 0 || v < 0 || u >= info.width || v >= info.height)
            return false;
        const i = 3 * (v * info.width + u);
        return Math.max(Math.abs(rgb[i] - (color >> 16)), Math.abs(rgb[i + 1] - ((color >> 8) & 255)), Math.abs(rgb[i + 2] - (color & 255))) <= 10;
    };
    const inner = (m, color, exclude) => {
        const a = center(m);
        let seen = 0;
        for (const dx of [-.35, .35])
            for (const dy of [-.35, .35]) {
                const x = a.x + m.w * dx, y = a.y + m.h * dy;
                if (exclude && x >= exclude.x - 1 && x <= exclude.x + exclude.w + 1 && y >= exclude.y - 1 && y <= exclude.y + exclude.h + 1)
                    continue;
                if (sample(x, y, color))
                    seen++;
            }
        return seen >= 2;
    };
    for (const m of b.pieces) {
        if (m.kind === 'box') {
            if (!inner(m, m.rgb))
                throw Error('Covered source box');
        }
        else {
            const c = center(m);
            for (const dx of [-1, 0, 1])
                for (const dy of [0, 1]) {
                    if (!sample(c.x + dx, c.y + dy, m.rgb))
                        throw Error('Covered shape');
                }
        }
    }
    for (const bin of b.bins) {
        if (typeof bin.rgb === 'number') {
            if (!inner(bin, bin.rgb, b.pieces[0]))
                throw Error('Covered destination');
        }
        else {
            for (const t of [.2, .5, .8]) {
                const x = bin.x + bin.w * t, y = bin.y + bin.h * t;
                if (![bin.x, bin.x + bin.w].every(u => sample(u, y, 0)) ||
                    ![bin.y, bin.y + bin.h].every(v => sample(x, v, 0)))
                    throw Error('Missing visible outline');
            }
        }
    }
    return { rgb, width: info.width, scale };
}
// Nothing outside the old and new footprints of the same identity may
// change. Ignore only the independently verified terminal button.
export function changedOnlyPiece(b, before, after, old, next, button) {
    return compareBoard(b, before, after, button, { old, next });
}
export function compareBoard(b, before, after, button, moved) {
    const { surface: r } = b, scale = before.scale;
    if (before.scale !== after.scale || before.width !== after.width || before.rgb.length !== after.rgb.length)
        return false;
    const contains = (m, x, y, gap) => x >= m.x - gap && x < m.x + m.w + gap && y >= m.y - gap && y < m.y + m.h + gap;
    let changes = 0, rounding = 0;
    // Only subpixel boundaries of a known primitive can be rerasterized.
    // Flat regions, the bin outlines and the rest of the board stay exact.
    const edge = (m, x, y) => {
        if (m.kind === 'box' || !contains(m, x, y, 1 / scale))
            return false;
        const dx = Math.abs(x - m.x - m.w / 2), dy = y - m.y;
        const d = m.kind === 'circle' ? Math.abs(Math.hypot(dx, dy - m.h / 2) - m.w / 2) :
            m.kind === 'triangle' ? Math.min(Math.abs(dy - m.h), Math.abs(dx - m.w * dy / (2 * m.h))) :
                Math.min(Math.abs(dx - m.w / 2), Math.abs(dy), Math.abs(dy - m.h));
        return d * scale <= 1;
    };
    const limit = b.pieces.reduce((n, m) => n + Math.ceil((m.w + m.h) * 2 * scale), 0);
    for (let y = Math.floor(r.y * scale); y < Math.ceil((r.y + r.h) * scale); y++)
        for (let x = Math.floor(r.x * scale); x < Math.ceil((r.x + r.w) * scale); x++) {
            const k = (y * before.width + x) * 3;
            if (before.rgb[k] === after.rgb[k] && before.rgb[k + 1] === after.rgb[k + 1] && before.rgb[k + 2] === after.rgb[k + 2])
                continue;
            const u = (x + .5) / scale, v = (y + .5) / scale;
            if (contains(button, u, v, 0))
                continue;
            if (!moved || !contains(moved.old, u, v, 1) && !contains(moved.next, u, v, 1)) {
                // An edge-only difference never contributes to proof of motion.
                const blend = (pic, m) => {
                    const base = [m.rgb >> 16, (m.rgb >> 8) & 255, m.rgb & 255], min = Math.min(...base);
                    if (min === 255)
                        return false;
                    const alpha = (255 - pic.rgb[k + base.indexOf(min)]) / (255 - min);
                    return alpha >= 0 && alpha <= 1 && base.every((c, i) => Math.abs(255 - alpha * (255 - c) - pic.rgb[k + i]) <= 1);
                };
                if (++rounding > limit || ![0, 1, 2].every(i => Math.abs(before.rgb[k + i] - after.rgb[k + i]) <= 20) ||
                    !b.pieces.some(m => edge(m, u, v) && blend(before, m) && blend(after, m)))
                    return false;
                continue;
            }
            changes++;
        }
    return moved ? changes >= 4 : changes === 0;
}
