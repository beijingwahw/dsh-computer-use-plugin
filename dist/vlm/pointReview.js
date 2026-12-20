// Look for a separate bright panel surrounded by a darker surface. This can
// veto a point in the dimmed background, never authorize one inside a panel.
function separatePanel(mask, width, height, x, y) {
    const stack = [];
    for (let i = 0; i < mask.length; i++) {
        if (!mask[i])
            continue;
        mask[i] = 0;
        stack.push(i);
        let count = 0, left = width, top = height, right = 0, bottom = 0;
        while (stack.length) {
            const n = stack.pop(), col = n % width, row = Math.floor(n / width);
            count++;
            left = Math.min(col, left);
            right = Math.max(col, right);
            top = Math.min(row, top);
            bottom = Math.max(row, bottom);
            for (const next of [n - width, n + width, col ? n - 1 : -1, col < width - 1 ? n + 1 : -1]) {
                if (mask[next]) {
                    mask[next] = 0;
                    stack.push(next);
                }
            }
        }
        const w = right - left + 1, h = bottom - top + 1;
        if (!left || !top || right === width - 1 || bottom === height - 1 ||
            Math.min(w, h) < 6 || count < mask.length * .008 || count > mask.length * .68 ||
            count < .5 * w * h)
            continue;
        if (x < left - 1 || x >= right + 2 || y < top - 1 || y >= bottom + 2)
            return true;
    }
    return false;
}
/** Conservative screenshot evidence, computed on the original pixels before
 * adding a marker. Luminance spread is a heuristic, not a UIA enabled state. */
export async function reviewPixels(sharp, image, width, height, point, signal) {
    const side = Math.min(width, height);
    if (side < 40 || Math.max(width, height) > 8 * side)
        return 'frame';
    const raw = await sharp(image).ensureAlpha().raw().toBuffer();
    signal.throwIfAborted();
    if (raw.length !== width * height * 4)
        return 'frame';
    const radius = Math.max(10, Math.round(side * .014));
    const histogram = new Uint32Array(256);
    let size = 0, light = 0;
    for (let y = Math.max(0, point.y - radius); y <= Math.min(height - 1, point.y + radius); y++) {
        for (let x = Math.max(0, point.x - 2 * radius); x <= Math.min(width - 1, point.x + 2 * radius); x++) {
            const n = 4 * (y * width + x);
            if (raw[n + 3] !== 255)
                return 'frame';
            const r = raw[n], g = raw[n + 1], b = raw[n + 2];
            histogram[Math.round(.299 * r + .587 * g + .114 * b)]++;
            if (Math.min(r, g, b) > 210)
                light++;
            size++;
        }
    }
    function quantile(q) {
        let sum = 0;
        for (let i = 0; i < histogram.length; i++)
            if ((sum += histogram[i]) >= q * size)
                return i;
        return 255;
    }
    const high = quantile(.99);
    if (!size || high - quantile(.01) < 96)
        return 'weak-contrast';
    if (light < .02 * size && high <= 205) {
        const pitch = Math.max(3, Math.round(side / 72));
        const cols = Math.round(width / pitch), rows = Math.round(height / pitch);
        const mask = new Uint8Array(cols * rows);
        const stride = Math.max(1, Math.floor(side / 500));
        for (let j = 0; j < rows; j++) {
            const y0 = Math.floor(j * height / rows), y1 = Math.floor((j + 1) * height / rows);
            for (let i = 0; i < cols; i++) {
                const x0 = Math.floor(i * width / cols), x1 = Math.floor((i + 1) * width / cols);
                let bright = 0, pixels = 0;
                for (let y = y0; y < y1; y += stride)
                    for (let x = x0; x < x1; x += stride) {
                        const n = (y * width + x) * 4;
                        if (raw[n + 3] === 255 && Math.min(raw[n], raw[n + 1], raw[n + 2]) > 210)
                            bright++;
                        pixels++;
                    }
                if (bright > .35 * pixels)
                    mask[j * cols + i] = 1;
            }
        }
        if (separatePanel(mask, cols, rows, point.x * cols / width, point.y * rows / height))
            return 'dimmed-region';
    }
    return null;
}
/** A hollow marker on a fresh copy. Only validated pixel dimensions enter the SVG. */
export async function markProposal(sharp, image, width, height, point) {
    const radius = Math.max(10, Math.round(Math.min(width, height) * .021));
    const svg = Buffer.from('<svg width="' + width + '" height="' + height + '"><circle cx="' +
        point.x + '" cy="' + point.y + '" r="' + radius + '" stroke="red" stroke-width="4" fill="none"/></svg>');
    return sharp(image).composite([{ input: svg }]).png().toBuffer();
}
