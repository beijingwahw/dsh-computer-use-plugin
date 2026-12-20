import { getSharp } from '../_legacyDeps.js';
const color = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffff;
const rgb = (n) => [n >> 16, (n >> 8) & 255, n & 255];
// CDP hit tests may pass through an opaque SVG painted with pointer-events:
// none. Require visible foreground AND substrate in the rendered label box.
// Hold only the local glyph mask for this action, never expose or log pixels.
export async function radialInk(box, ink, png, prior) {
    const { width: vw, height: vh } = box.point;
    if (!ink || !color(ink.foreground) || !color(ink.background) || !Number.isFinite(ink.scale) ||
        ink.scale < 0.5 || ink.scale > 5 || typeof png !== 'string' || !png || png.length > 16000000 ||
        ![box.x, box.y, box.w, box.h].every(Number.isFinite) || box.x < 0 || box.y < 0 ||
        box.w <= 0 || box.h <= 0 || box.x + box.w > 1.000001 || box.y + box.h > 1.000001 ||
        ![vw, vh].every(n => Number.isSafeInteger(n) && n > 0 && n <= 12000))
        throw Error('Invalid radial paint evidence');
    const sharp = await getSharp();
    const image = sharp(Buffer.from(png, 'base64'), { limitInputPixels: 24000000 });
    const meta = await image.metadata();
    if (meta.format !== 'png' || ![1, ink.scale].some(k => Math.abs(meta.width - vw * k) <= 0.51 && Math.abs(meta.height - vh * k) <= 0.51))
        throw Error('Inconsistent radial viewport');
    const left = Math.round(box.x * meta.width), top = Math.round(box.y * meta.height);
    const width = Math.round((box.x + box.w) * meta.width) - left, height = Math.round((box.y + box.h) * meta.height) - top;
    if (width * height > 500000 || width < 4 || height < 4 || prior && (width !== prior.width || height !== prior.height))
        throw Error('Invalid or changed glyph region');
    const data = await image.extract({ left, top, width, height }).removeAlpha().raw().toBuffer();
    const fg = rgb(ink.foreground), bg = rgb(ink.background);
    const contrast = Math.max(...fg.map((v, i) => Math.abs(v - bg[i])));
    if (data.length !== 3 * width * height || contrast < 70)
        throw Error('Indistinguishable radial text');
    const indices = [];
    let backing = 0;
    for (let i = 0; i < data.length; i += 3) {
        const gap = (c) => Math.max(Math.abs(c[0] - data[i]), Math.abs(c[1] - data[i + 1]), Math.abs(c[2] - data[i + 2]));
        if (gap(fg) <= Math.min(50, contrast * .35))
            indices.push(i / 3);
        // Some controls make the colored sector translucent on hover.
        else if (gap(bg) <= Math.min(75, contrast * .45))
            backing++;
    }
    if (indices.length < Math.max(3, width * height * .006) || backing < width * height * .06)
        throw Error('Missing rendered radial text or backing');
    if (prior) {
        const found = new Set(indices);
        const common = prior.indices.reduce((n, i) => n + Number(found.has(i)), 0);
        if (common < .82 * Math.max(prior.indices.length, indices.length))
            throw Error('Changed radial text mask');
    }
    return { width, height, indices };
}
