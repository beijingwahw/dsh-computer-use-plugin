import { inkEdges, readInk, recoverGaps } from './textInk.js';
import { resolveSpan } from './textSpan.js';
const height = (b) => b.y1 - b.y0;
const median = (a) => a.sort((x, y) => x - y)[Math.floor(a.length / 2)];
const valid = (b, w, h) => b && [b.x0, b.y0, b.x1, b.y1].every(Number.isSafeInteger) &&
    b.x0 >= 0 && b.y0 >= 0 && b.x1 > b.x0 && b.y1 > b.y0 && b.x1 <= w && b.y1 <= h;
// OCR's paragraph grouping can split every line, particularly on justified
// text. Estimate ordinary line pitch from neighbouring lines in reading order.
function reconstruct(blocks, w, h) {
    const lines = blocks.flatMap(b => b.paragraphs.flatMap(p => p.lines)).filter(l => l.words.length);
    if (!lines.length || lines.length > 1500)
        return [];
    if (lines.some(l => !valid(l.bbox, w, h) || l.words.some(t => !valid(t.bbox, w, h) || !t.text?.trim())))
        return [];
    if (lines.reduce((n, l) => n + l.words.reduce((a, v) => a + v.text.length, 0), 0) > 80000)
        return [];
    // A decoration or a tall symbol can corrupt a line box. Use the common
    // baseline and the typical word height, not the tallest word, for spacing.
    const info = lines.map(l => ({
        base: median(l.words.map(t => t.bbox.y1)),
        size: median(l.words.map(t => height(t.bbox))),
        marker: /^(?:[•▪◦*]|\d+[.)])$/u.test(l.words[0].text) && l.words.length > 1
    }));
    const body = lines.flatMap((l, i) => l.words.length >= 5 ? [i] : []);
    const typical = body.length ? body : lines.map((_, i) => i);
    const size = median(typical.map(i => height(lines[i].bbox)));
    const font = median(typical.map(i => info[i].size));
    const steps = info.slice(1).map((l, i) => l.base - info[i].base).filter(d => d > size * .64 && d <= 3.6 * size);
    const seed = steps.sort((a, b) => a - b)[Math.floor(steps.length * .33)];
    const pitch = steps.length >= 3 ? median(steps.filter(d => Math.abs(d - seed) < seed * .16)) : size * 1.6;
    // Boundaries of a tall OCR word may include the next row. Prefer
    // the line's top if the line height and typical height agree.
    const tops = lines.map((l, i) => height(l.bbox) > size * 1.25 && info[i].size < font * 1.15 && l.words.length >= 4 ?
        info[i].base - Math.min(font, size) : l.bbox.y0);
    const paragraphs = [];
    let prev, previousIndex = 0;
    for (const [i, line] of lines.entries()) {
        const b = line.bbox, meta = info[i];
        if ((b.y1 < h * .09 || b.y0 > h * .92) && height(b) < size * 1.15 &&
            (line.words.length <= 3 || !/[\p{L}\p{N}]/u.test(line.words[0].text)))
            continue;
        const first = !paragraphs.length;
        const last = paragraphs.at(-1);
        const gap = prev ? tops[i] - tops[previousIndex] : 0;
        const next = info[i + 1];
        const after = next ? tops[i + 1] - tops[i] : Infinity;
        const narrow = b.x1 - b.x0 < w * .58 && line.words.length < 8;
        const short = narrow && !/[.!?。！？,;:]$/u.test(line.words.at(-1).text);
        const title = first && !!next && after > pitch * 1.22 && (height(b) > size * 1.03 || short && after > pitch * 1.45);
        const continuation = last?.kind === 'title' && prev && height(b) >= height(prev.bbox) * .75 && meta.size > font * 1.08 &&
            b.y0 > prev.bbox.y0 && b.y0 - prev.bbox.y0 <= Math.max(pitch, height(prev.bbox) * 1.85) && b.y0 - prev.bbox.y0 < height(b) * 1.95;
        const separated = gap > pitch * 1.25 && after > pitch * 1.02;
        const heading = !meta.marker && (meta.size > font * 1.4 && height(b) > size * 1.15 ||
            short && separated && (meta.size > font * 1.08 || gap > pitch * 1.4));
        const kind = title || continuation ? 'title' : heading ? 'heading' : 'paragraph';
        const join = prev && last?.kind === kind && (continuation || kind === 'paragraph' && !meta.marker && gap > size * .52 && gap < pitch * 1.25) &&
            b.x0 < prev.bbox.x1 && prev.bbox.x0 < b.x1;
        const p = join ? last : { kind, text: '', tokens: [] };
        if (!join)
            paragraphs.push(p);
        (p.lines ??= []).push(p.text.length);
        for (const word of line.words) {
            if (p.text && !/^[,.;:!?)]/u.test(word.text) && !/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]$/u.test(p.text))
                p.text += ' ';
            p.tokens.push({ offset: p.text.length, word });
            p.text += word.text;
        }
        prev = line;
        previousIndex = i;
    }
    return paragraphs;
}
// OCR sometimes assigns overlapping boxes to neighbouring letters. Require
// one distinct ink island per symbol before using a pixel boundary. Touching
// glyphs, low contrast and ligatures fall back to ordinary OCR boxes.
export function glyphColumns(word, rgb, width, height) {
    const b = word.bbox, n = word.symbols?.length ?? 0;
    if (!valid(b, width, height) || n < 2 || n > 64 || rgb.length !== width * height * 3 ||
        (b.x1 - b.x0) * (b.y1 - b.y0) > 90000)
        return null;
    const left = Math.max(0, b.x0 - 1), right = Math.min(width, b.x1 + 1);
    const light = (x, y) => {
        const i = 3 * (y * width + x);
        return (rgb[i] * 3 + rgb[i + 1] * 6 + rgb[i + 2]) / 10;
    };
    const sides = [];
    for (let y = b.y0; y < b.y1; y++)
        sides.push(light(left, y), light(right - 1, y));
    const background = median(sides), profile = [];
    for (let x = left; x < right; x++) {
        let peak = 0;
        for (let y = b.y0; y < b.y1; y++)
            peak = Math.max(peak, Math.abs(background - light(x, y)));
        profile.push(peak);
    }
    const peak = profile.reduce((a, b) => Math.max(a, b), 0);
    if (peak < 50)
        return null;
    for (const contrast of [.32, .48, .21, .60]) {
        const groups = [];
        for (let j = 0; j < profile.length; j++)
            if (profile[j] >= peak * contrast) {
                const x = left + j, prior = groups.at(-1);
                if (prior?.x1 === x)
                    prior.x1++;
                else
                    groups.push({ x0: x, x1: x + 1 });
            }
        if (groups.length === n && groups.every((g, i) => {
            const s = word.symbols[i].bbox;
            return valid(s, width, height) && g.x1 > s.x0 && g.x0 < s.x1;
        }))
            return groups;
    }
    return null;
}
// Boundary evidence must come from OCR on this frame. No raw screen text,
// word list or unverified proportional interpolation is returned to the caller.
export function opticalSpan(q, blocks, width, height, rgb) {
    if (![width, height].every(n => Number.isSafeInteger(n) && n > 0) || width * height > 16000000 || !Array.isArray(blocks))
        return null;
    const doc = reconstruct(blocks, width, height);
    if (q.kind === 'style') {
        if (!rgb)
            return null;
        if (['cyan-bg', 'yellow-bg'].includes(q.anchor)) {
            // A highlight can inflate the OCR line height to a heading. For
            // unscoped fill requests compare the other words against body text.
            if (!q.scope) {
                const normal = median(doc.flatMap(p => p.tokens.map(t => t.word.bbox.y1 - t.word.bbox.y0)));
                for (const p of doc)
                    if (p.kind === 'heading' && p.tokens.length >= 4 &&
                        p.tokens.filter(t => t.word.bbox.y1 - t.word.bbox.y0 <= normal * 1.3).length >= p.tokens.length / 2)
                        p.kind = 'paragraph';
            }
            if (!q.value && !recoverGaps(doc, rgb, width, height, q.anchor))
                return null;
        }
        if (!readInk(doc, rgb, width, height))
            return null;
    }
    const range = resolveSpan(q, doc, true);
    if (!range)
        return null;
    const point = ({ block, offset }, end) => {
        const at = offset - Number(end);
        const token = doc[block].tokens.find(t => at >= t.offset && at < t.offset + t.word.text.length);
        if (!token)
            return null;
        const { word } = token;
        const b = rgb && q.kind === 'style' && !q.value ? inkEdges(word.bbox, q.anchor, rgb, width, height) : word.bbox;
        const symbols = word.symbols ?? [];
        let edge = end ? b.x1 : b.x0;
        if (at - token.offset !== (end ? word.text.length - 1 : 0)) {
            if (symbols.map(s => s.text).join('') !== word.text)
                return null;
            let i = token.offset;
            const index = symbols.findIndex(s => { i += s.text.length; return i > at; });
            const g = symbols[index]?.bbox;
            if (!g || !valid(g, width, height))
                return null;
            if (offset !== (end ? i : i - symbols[index].text.length))
                return null;
            const ink = rgb && (q.kind === 'inside' || q.kind === 'titlePart') ? glyphColumns(word, rgb, width, height)?.[index] : null;
            edge = end ? (ink ?? g).x1 : (ink ?? g).x0;
        }
        const y = (b.y0 + b.y1) / 2 / height;
        return { caret: { x: Math.min(edge, width - 1) / width, y }, center: { x: (b.x0 + b.x1) / 2 / width, y } };
    };
    const a = point(range.start, false), b = point(range.end, true);
    if (!a || !b || a.caret.x === b.caret.x && a.caret.y === b.caret.y)
        return null;
    return { start: a.caret, end: b.caret, wordCenters: [a.center, b.center] };
}
