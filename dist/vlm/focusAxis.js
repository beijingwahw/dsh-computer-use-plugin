/** Integrate density along pixel edges. The focus is a source pixel centre.
 * Work in edge coordinates, so the two ends stay exactly at 0 and size.
 * The same inverse is used for rendering and for measuring the prediction.
 * Inspired by FoveaFocus (arXiv:2612.05094), with one fixed hypothesis. */
export function focusAxis(size, focus) {
    if (!Number.isInteger(size) || size < 2 || size > 16384 ||
        !Number.isFinite(focus) || focus < 0 || focus >= size)
        throw new RangeError('Invalid focus geometry');
    const edges = new Float64Array(size + 1);
    for (let i = 0; i < size; i++) {
        const z = (i + .5 - focus) / (.105 * size);
        edges[i + 1] = edges[i] + 1 + 2.5 * Math.exp(-.5 * z * z);
    }
    const scale = size / edges[size];
    for (let i = 1; i < size; i++)
        edges[i] *= scale;
    edges[size] = size;
    const project = (x) => {
        if (!Number.isFinite(x) || x < 0 || x > size)
            throw new RangeError('Outside source');
        const lo = Math.min(size - 1, Math.floor(x));
        return edges[lo] + (x - lo) * (edges[lo + 1] - edges[lo]);
    };
    const invert = (x) => {
        if (!Number.isFinite(x) || x < 0 || x > size)
            throw new RangeError('Outside focus view');
        let lo = 0, hi = size;
        while (hi - lo > 1) {
            const mid = (hi + lo) >>> 1;
            if (edges[mid] <= x)
                lo = mid;
            else
                hi = mid;
        }
        return lo + (x - edges[lo]) / (edges[hi] - edges[lo]);
    };
    const index = new Uint16Array(size), weight = new Float64Array(size);
    for (let i = 0; i < size; i++) {
        const x = Math.min(size - 1, Math.max(0, invert(i + .5) - .5));
        index[i] = Math.min(size - 2, Math.floor(x));
        weight[i] = x - index[i];
    }
    return { project, invert, index, weight };
}
