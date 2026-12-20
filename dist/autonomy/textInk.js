const median = (x) => x.sort((a, b) => a - b)[x.length >> 1] ?? 0;
const valid = (b, w, h) => b && [b.x0, b.y0, b.x1, b.y1].every(Number.isInteger) &&
    b.x0 >= 0 && b.y0 >= 0 && b.x1 <= w && b.y1 <= h && b.x0 < b.x1 && b.y0 < b.y1;
// On inverted highlights OCR can drop a whole word. Only recover an
// unquoted swatch between two neighbours on the same baseline. Require
// a solid top and bottom, text-like holes and clear space on both sides.
function gapInk(left, right, rgb, w, h, style) {
    const size = Math.max(left.y1 - left.y0, right.y1 - right.y0);
    const a = left.x1, b = right.x0;
    const mid = Math.round((left.y0 + left.y1 + right.y0 + right.y1) / 4);
    if (b - a < size || b - a > size * 30 || size < 6 || size > 180 ||
        Math.min(left.y1, right.y1) - Math.max(left.y0, right.y0) < size * .5)
        return;
    let count = 0, x0 = b, x1 = a, y0 = h, y1 = 0;
    const low = Math.max(0, mid - size * 2), high = Math.min(h, mid + size * 2);
    const rows = new Uint16Array(high - low);
    for (let y = low; y < high; y++)
        for (let x = a; x < b; x++) {
            const i = 3 * (y * w + x), r = rgb[i], g = rgb[i + 1], blue = rgb[i + 2];
            if (style === 'cyan-bg' ? r < 125 && g > 170 && blue > 170 : r > 180 && g > 155 && blue < 105) {
                x0 = Math.min(x0, x);
                x1 = Math.max(x1, x + 1);
                y0 = Math.min(y0, y);
                y1 = Math.max(y1, y + 1);
                count++;
                rows[y - low]++;
            }
        }
    const width = x1 - x0, height = y1 - y0;
    if (x0 <= a || x1 >= b || width < size * .6 || height < size * .75 || height > size * 2.5 ||
        Math.abs((y0 + y1) / 2 - mid) > size * .4 || x0 - a > size * 1.4 || b - x1 > size * 1.4 ||
        count < width * height * .53 || count > width * height * .94 ||
        rows[y0 - low] < width * .9 || rows[y1 - low - 1] < width * .9)
        return;
    let inkRows = 0;
    for (let y = y0; y < y1; y++) {
        const n = rows[y - low];
        if (n < width * .15)
            return;
        if (n < width * .85)
            inkRows++;
    }
    if (inkRows > height * .28)
        return { x0, y0, x1, y1 };
}
export function recoverGaps(doc, rgb, w, h, style) {
    if (rgb.length !== 3 * w * h || doc.length > 512)
        return false;
    let budget = 0;
    for (const p of doc) {
        if (p.kind !== 'paragraph')
            continue;
        const tokens = [];
        let text = '';
        for (const [i, token] of p.tokens.entries()) {
            const prev = p.tokens[i - 1];
            const box = token.word.bbox;
            if (prev) {
                const left = prev.word.bbox;
                const size = Math.max(left.y1 - left.y0, box.y1 - box.y0);
                if ((budget += Math.max(0, box.x0 - left.x1) * 4 * size) > 8000000)
                    return false;
                const bbox = gapInk(left, box, rgb, w, h, style);
                if (bbox) {
                    text += ' ';
                    tokens.push({ offset: text.length, word: { text: '\ufffc', bbox } });
                    text += '\ufffc';
                }
                text += p.text.slice(prev.offset + prev.word.text.length, token.offset);
            }
            tokens.push({ offset: text.length, word: token.word });
            text += token.word.text;
        }
        p.tokens = tokens;
        p.text = text;
    }
    return true;
}
// A contrasting fill may cause OCR to retain only the final glyph. Look
// for the same two uninterrupted border strips above and below the word.
// For bold text, the last stem may continue beyond the original word box.
export function inkEdges(b, style, rgb, w, h) {
    const { x0, x1, y0, y1 } = b;
    const size = y1 - y0;
    if (size < 6 || size > 180 || x1 - x0 > 1800)
        return b;
    if (style === 'cyan-bg' || style === 'yellow-bg') {
        const pad = Math.ceil(size * .72);
        const isFill = (x, y) => {
            const i = 3 * (y * w + x), r = rgb[i], g = rgb[i + 1], blue = rgb[i + 2];
            return style === 'cyan-bg' ? r < 125 && g > 170 && blue > 170 : r > 180 && g > 155 && blue < 105;
        };
        const strip = (start, dir) => {
            const x = (x0 + x1) >> 1;
            let best = null;
            for (let j = -Math.floor(size * .25); j <= pad; j++) {
                const y = start + dir * j;
                if (y < 0 || y >= h || !isFill(x, y))
                    continue;
                let a = x, z = x + 1;
                while (a > 0 && a > x0 - 12 * size && isFill(a - 1, y))
                    a--;
                while (z < w && z < x1 + 12 * size && isFill(z, y))
                    z++;
                if (a <= x0 + size && x1 - size <= z && z - a >= (x1 - x0) * .4 && a > x0 - 12 * size && z < x1 + 12 * size && a > 0 && z < w &&
                    (!best || z - a > best[1] - best[0]))
                    best = [a, z];
            }
            return best;
        };
        const top = strip(y0, -1), bottom = strip(y1 - 1, 1);
        if (top && bottom && top[0] === bottom[0] && top[1] === bottom[1]) {
            const [a, z] = top;
            let count = 0;
            for (let y = y0; y < y1; y++)
                for (let x = a; x < z; x++)
                    if (isFill(x, y))
                        count++;
            const ratio = count / ((z - a) * size);
            if (ratio > .32 && ratio < .95)
                return { ...b, x0: a, x1: z };
        }
    }
    else if (style.split(' ').includes('bold') && y0 > 1 && y1 + 1 < h) {
        const edge = (x, step) => {
            const occupied = (k) => {
                const top = 3 * ((y0 - 2) * w + k), bottom = 3 * ((y1 + 1) * w + k);
                let n = 0;
                for (let y = y0; y < y1; y++) {
                    const i = 3 * (y * w + k);
                    for (let c = 0; c < 3; c++)
                        if (Math.abs(rgb[i + c] - rgb[top + c]) > 70 && Math.abs(rgb[i + c] - rgb[bottom + c]) > 70) {
                            n++;
                            break;
                        }
                }
                return n >= 1;
            };
            if (!occupied(x - step))
                return x;
            let k = x;
            while (k > 0 && k < w - 1 && Math.abs(k - x) < size * 1.2 && occupied(k))
                k += step;
            return k <= 0 || k >= w - 1 || Math.abs(k - x) >= size * 1.2 ? x : k;
        };
        return { ...b, x0: edge(x0 - 1, -1) + 1, x1: edge(x1, 1) };
    }
    return b;
}
// Relative ink measurements are only meaningful against an ordinary body
// typeface on the same page. Do not turn OCR confidence into style evidence.
export function readInk(doc, rgb, w, h) {
    if (!rgb || rgb.length !== 3 * w * h || doc.length > 512)
        return false;
    const words = doc.filter(p => p.kind === 'paragraph').flatMap(p => p.tokens);
    if (!words.length || words.length > 6000 || words.some(t => !valid(t.word.bbox, w, h)))
        return false;
    const size = median(words.map(t => t.word.bbox.y1 - t.word.bbox.y0));
    if (size < 6 || size > 180)
        return false;
    let budget = 0;
    const samples = [];
    for (const p of doc) {
        if (p.kind !== 'paragraph')
            continue;
        p.runs = [];
        for (const { word, offset } of p.tokens) {
            const { x0, y0, x1, y1 } = word.bbox, width = x1 - x0, height = y1 - y0;
            const start = offset, end = offset + word.text.length;
            if ((budget += width * height) > 8000000)
                return false;
            if (width < 2 || height < 3 || height > size * 2.5 || width > 1800)
                continue;
            const pad = Math.floor(size * .32);
            const low = Math.max(0, y0 - 1), high = Math.min(h, y1 + pad);
            // A narrow perimeter estimates background polarity on dark and light surfaces.
            const background = [];
            for (const y of [low, Math.min(high - 1, y1 + 1)])
                for (let x = x0; x < x1; x += 3) {
                    const i = (y * w + x) * 3;
                    background.push((rgb[i] + rgb[i + 1] + rgb[i + 2]) / 3);
                }
            const base = median(background), light = base >= 128;
            const styles = [];
            const ink = new Uint8Array(width * height);
            const colors = [0, 0, 0, 0, 0, 0];
            let area = 0, underline = false, strike = false;
            let left = x1, top = y1, right = x0, bottom = y0;
            for (let y = low; y < high; y++) {
                let consecutive = 0, longest = 0, solid = 0;
                for (let x = x0; x < x1; x++) {
                    const i = (y * w + x) * 3, r = rgb[i], g = rgb[i + 1], b = rgb[i + 2], max = Math.max(r, g, b), min = Math.min(r, g, b);
                    const chroma = max - min;
                    const mark = light ? (r + g + b < 490 || min < 85 && chroma > 80 && r + g + b < 515) :
                        (r + g + b > 3 * base + 160 || chroma >= 50 && max >= base + 60);
                    if (mark)
                        solid++;
                    if (mark)
                        longest = Math.max(++consecutive, longest);
                    else
                        consecutive = 0;
                    if (y < y0 || y >= y1)
                        continue;
                    const cyan = r < 125 && g > 170 && b > 170;
                    if (cyan || r > 180 && g > 155 && b < 105) {
                        colors[cyan ? 4 : 5]++;
                        left = Math.min(left, x);
                        right = Math.max(right, x + 1);
                        top = Math.min(top, y);
                        bottom = Math.max(bottom, y + 1);
                    }
                    if (!mark)
                        continue;
                    area++;
                    ink[(y - y0) * width + x - x0] = 1;
                    if (max - min >= 50) {
                        colors[0]++;
                        if (r - Math.max(g, b) > 42)
                            colors[1]++;
                        if (g - Math.max(r, b) > 42)
                            colors[2]++;
                        if (b - Math.max(r, g) > 42)
                            colors[3]++;
                    }
                }
                // Underlines often break for descenders (CSS skip-ink).
                if (longest >= Math.max(size * .7, width * .86) || width > size * 1.4 && solid >= width * .84 && longest >= width * .42) {
                    if (y >= y1 - size * .28)
                        underline = true;
                    if (y > y0 + height * .24 && y < y1 - height * .24)
                        strike = true;
                }
            }
            // Some engines pad a highlighted word with parts of both neighbours.
            // Tighten only a mostly filled rectangle centred on this token.
            const fill = (right - left) * (bottom - top);
            const clipped = fill >= width * height * .35 && Math.max(colors[4], colors[5]) > fill * .52 &&
                Math.abs(left + right - x0 - x1) < width * .35 && Math.abs(top + bottom - y0 - y1) < height * .35;
            const backgroundArea = clipped ? fill : width * height;
            if (colors[4] + colors[5] > backgroundArea * .42) {
                // A filled background is not foreground ink or a decoration.
                area = 0;
                colors.fill(0, 0, 4);
            }
            if (underline && area)
                styles.push('underline');
            if (strike && area)
                styles.push('strike');
            for (const [k, label] of ['colored', 'red', 'green', 'blue', 'cyan-bg', 'yellow-bg'].entries()) {
                if (colors[k] > Math.max(3, k < 4 ? area * .45 : backgroundArea * .42))
                    styles.push(label);
            }
            let perimeter = 0;
            for (let y = 0; y < height; y++)
                for (let x = 0; x < width; x++) {
                    const pos = y * width + x;
                    if (!ink[pos])
                        continue;
                    if (!x || !ink[pos - 1])
                        perimeter++;
                    if (x === width - 1 || !ink[pos + 1])
                        perimeter++;
                    if (!y || !ink[pos - width])
                        perimeter++;
                    if (y === height - 1 || !ink[pos + width])
                        perimeter++;
                }
            // Straighten the stems at different shear angles. Italic strokes
            // concentrate into fewer columns when the lower rows shift right.
            let slant = 0, strength = 0;
            if (area > 12 && height >= size * .5 && /[\p{L}\p{N}]/u.test(word.text)) {
                const bins = new Uint16Array(width + height + 2);
                let best = 0, straight = 0;
                for (const slope of [0, .06, -.06, .12, -.12, .18, -.18, .24, -.24, .30, -.30, .36, -.36]) {
                    bins.fill(0);
                    let score = 0;
                    for (let y = 0; y < height; y++) {
                        const shift = Math.round(height * .5 + slope * y);
                        for (let x = 0; x < width; x++)
                            if (ink[y * width + x])
                                score += 2 * (bins[x + shift]++) + 1;
                    }
                    if (!slope)
                        straight = score;
                    if (score > best) {
                        slant = slope;
                        best = score;
                    }
                }
                strength = best / straight - 1;
            }
            const sample = { text: word.text, start, end, styles, stroke: area / Math.max(1, perimeter), slant, strength, scale: height, length: word.text.length };
            samples.push(sample);
            p.runs.push({ start, end, styles });
        }
    }
    const normal = samples.filter(s => s.scale >= size * .6 && s.length >= 3 && s.stroke > 0);
    if (normal.length >= 6) {
        const stroke = median(normal.map(s => s.stroke));
        const variation = median(normal.map(s => Math.abs(stroke - s.stroke)));
        const slope = median(normal.map(s => s.slant));
        // A repeated word at the same scale provides a control for the
        // typeface and the particular mix of wide and narrow characters.
        const controls = new Map();
        for (const s of normal) {
            const group = controls.get(s.text) ?? [];
            if (group.length < 16)
                group.push(s);
            controls.set(s.text, group);
        }
        for (const s of samples) {
            // At small sizes a single capital can dominate a short word.
            const delta = s.length < 3 && size < 16 ? .40 : .23;
            const maximum = size < 16 ? 2.85 : 2.25;
            const peers = controls.get(s.text);
            const contrast = s.length >= 4 && peers?.some(t => t !== s && Math.abs(t.scale - s.scale) <= 1 &&
                Math.abs(t.stroke - stroke) <= Math.max(variation * 2, stroke * .08) && s.stroke > t.stroke * 1.18);
            const limit = contrast ? .15 : delta;
            if (s.stroke < stroke * maximum && s.stroke > stroke + Math.max(limit * stroke, 3 * variation) && s.scale >= size * .5)
                s.styles.push('bold');
            if (s.slant - slope >= .12 && s.strength > .065)
                s.styles.push('italic');
        }
    }
    return true;
}
