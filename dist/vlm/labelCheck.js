import { getSharp } from '../_legacyDeps.js';
// Compare literal glyphs, including case and punctuation. Never strip digits,
// merge confusables, or accept a substring of a longer token.
export function validLabel(value) {
    return typeof value === 'string' && value.length <= 80 && !!value.trim()
        && !/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(value) && /[\p{L}\p{N}]/u.test(value);
}
const scaleFor = (size) => Math.min(3, Math.max(1, Math.min(size.width, size.height) / 1080));
export function labelRegion(size, point, label, expanded = false) {
    const scale = scaleFor(size);
    const rx = Math.ceil(Math.max(expanded ? 126 : 95, Math.min(360, label.length * 9)) * scale);
    const ry = Math.ceil((expanded ? 33 : 21) * scale);
    return {
        x0: Math.max(0, point.x - rx), x1: Math.min(size.width, point.x + rx),
        y0: Math.max(0, point.y - ry), y1: Math.min(size.height, point.y + ry),
    };
}
function lineJoin(left, right) {
    const h = Math.min(left.y1 - left.y0, right.y1 - right.y0);
    const gap = right.x0 - left.x1;
    if (gap < -0.1 * h || gap > 0.65 * h ||
        Math.min(left.y1, right.y1) - Math.max(left.y0, right.y0) < 0.6 * h)
        return null;
    return /\p{Script=Han}$/u.test(left.text) && /^\p{Script=Han}/u.test(right.text) ? '' : ' ';
}
const literal = (s) => s.normalize('NFC').trim().replace(/ +/g, ' ');
// Stop at a *complete* run of background on each side of the point.
// Never interpret the edge of the search window itself as whitespace.
function enclosedRun(mask, center, gap) {
    let first = -1, last = -1, blank = 0;
    for (let i = center; i >= 0; --i) {
        blank = mask[i] ? 0 : blank + 1;
        if (blank === gap) {
            first = i + gap;
            break;
        }
    }
    blank = 0;
    for (let i = center; i < mask.length; ++i) {
        blank = mask[i] ? 0 : blank + 1;
        if (blank === gap) {
            last = i - gap + 1;
            break;
        }
    }
    return first >= 0 && last > first ? { first, last } : null;
}
/** Infer a single token's extent from pixels without seeing the requested
 * spelling. A clipped, ambiguous or unstable extent cannot trigger a retry.
 * The caller must revalidate the full search window, including the gutters. */
export async function isolatedLabelRegion(image, size, point, area, signal) {
    signal.throwIfAborted();
    const { x0: left, y0: top, x1, y1 } = area;
    const width = x1 - left, height = y1 - top, x = point.x - left, y = point.y - top;
    const s = scaleFor(size), px = (n) => Math.ceil(n * s);
    if (![left, top, width, height, x, y].every(Number.isSafeInteger) ||
        left < 0 || top < 0 || x1 > size.width || y1 > size.height ||
        width > 2160 || height > 198 || x < 0 || x >= width || y < px(10) || y + px(12) > height)
        return null;
    const sharp = await getSharp();
    const pixels = await sharp(image).extract({ left, top, width, height }).ensureAlpha().raw().toBuffer();
    signal.throwIfAborted();
    if (pixels.length !== 4 * width * height)
        return null;
    const gray = new Uint8Array(width * height);
    const bins = new Uint32Array(16);
    for (let i = 0; i < gray.length; i++) {
        const offset = 4 * i;
        if (pixels[offset + 3] !== 255)
            return null;
        gray[i] = (54 * pixels[offset] + 183 * pixels[offset + 1] + 19 * pixels[offset + 2]) >> 8;
        bins[gray[i] >> 4]++;
    }
    const peak = Math.max(...bins);
    if (peak < gray.length * 0.35)
        return null;
    const background = bins.indexOf(peak) * 16 + 8;
    const ink = (i) => Math.abs(gray[i] - background) > 60;
    // A continuous vertical rule through the full band can terminate a
    // token even when it has too little padding for an ordinary word space.
    const rule = new Uint8Array(width);
    for (let col = 0; col < width; col++) {
        let first = y, last = y;
        while (first > 0 && ink((first - 1) * width + col))
            first--;
        while (last < height && ink(last * width + col))
            last++;
        if (first <= y - px(16) && last >= y + px(16) && last - first >= px(40))
            rule[col] = 1;
    }
    if (rule[x])
        return null;
    function columns(start, end) {
        const occupied = new Uint8Array(width);
        const chroma = new Uint8Array(width);
        for (let row = start; row < end; row++) {
            for (let col = 0; col < width; col++) {
                const i = row * width + col;
                if (!ink(i))
                    continue;
                occupied[col] = 1;
                const r = pixels[i * 4], g = pixels[i * 4 + 1], b = pixels[i * 4 + 2];
                chroma[col] = Math.max(chroma[col], Math.max(r, g, b) - Math.min(r, g, b));
            }
        }
        function edge(step) {
            let blank = 0;
            for (let col = x; col >= 0 && col < width; col += step) {
                if (rule[col])
                    return blank >= 2 ? col - blank * step : null;
                if (occupied[col]) {
                    blank = 0;
                    continue;
                }
                blank++;
                if (blank >= px(14))
                    return col - (blank - 1) * step;
                // Shorter word spaces require an independent change of ink color,
                // e.g. from a saturated hyperlink to adjacent neutral body text.
                if (blank >= px(5) && col + step >= 0 && col + step < width && occupied[col + step]) {
                    const inside = col - blank * step;
                    if (inside < 0 || inside >= width || !occupied[inside])
                        return null;
                    if (Math.abs(chroma[inside] - chroma[col + step]) >= 100)
                        return inside + step;
                }
            }
            return null;
        }
        const l = edge(-1), r = edge(1);
        return l !== null && r !== null && l + 1 < r ? { first: l + 1, last: r } : null;
    }
    const span = columns(y - px(10), y + px(12));
    if (!span)
        return null;
    const rows = new Uint8Array(height);
    for (let row = 0; row < height; row++) {
        for (let col = span.first; col < span.last; col++)
            if (ink(row * width + col))
                rows[row] = 1;
    }
    const line = enclosedRun(rows, y, px(3));
    if (!line || line.last - line.first < px(7) || line.last - line.first > px(42))
        return null;
    const refined = columns(line.first, line.last);
    if (!refined || refined.first !== span.first || refined.last !== span.last)
        return null;
    // Control OCR will inset by 3. Retain at most two blank pixels per side.
    return {
        x0: Math.max(left, left + span.first - 5), x1: Math.min(x1, left + span.last + 5),
        y0: Math.max(top, top + line.first - 5), y1: Math.min(y1, top + line.last + 5),
    };
}
/** A word box must cover the proposed landing, not just occur in the screenshot. */
export function supportsLabel(raw, size, point, region, label) {
    if (!validLabel(label) || raw.length > 256)
        return false;
    const expected = literal(label);
    const t = 4 * scaleFor(size);
    const words = [];
    for (const word of raw) {
        if (word.confidenceAssumed || !Number.isFinite(word.confidence) || word.confidence <= 0 ||
            word.confidence > 100 || typeof word.text !== 'string' || !word.text.trim())
            continue;
        const b = word.bbox_normalized;
        const x0 = b.x0 * size.width, x1 = b.x1 * size.width;
        const y0 = b.y0 * size.height, y1 = b.y1 * size.height;
        // Control OCR insets each side by 3 px. A clipped prefix must not
        // authenticate a shorter label. Apply this check even at the screen edge.
        if (x0 > region.x0 + 3 && x1 < region.x1 - 3 && y0 > region.y0 + 3 && y1 < region.y1 - 3 &&
            x1 > x0 && y1 > y0)
            words.push({ text: literal(word.text), x0, y0, x1, y1 });
    }
    let matches = 0;
    for (let i = 0; i < words.length; i++) {
        const left = words[i];
        let text = left.text, top = left.y0, bottom = left.y1;
        for (let j = i; j < words.length; j++) {
            const right = words[j];
            if (j > i) {
                const sep = lineJoin(words[j - 1], right);
                if (sep === null)
                    break;
                text += sep + right.text;
                top = Math.max(top, right.y0);
                bottom = Math.min(bottom, right.y1);
            }
            if (!expected.startsWith(text))
                break;
            if (text !== expected)
                continue;
            if (bottom > top && point.x >= left.x0 - t && point.x <= right.x1 + t &&
                point.y >= top - t && point.y <= bottom + t)
                matches++;
            break;
        }
    }
    return matches === 1;
}
