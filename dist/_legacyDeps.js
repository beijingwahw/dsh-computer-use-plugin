// Kept at the existing import path for released clients and offline replay tools.
// Both packages are runtime dependencies. Cache the pending import itself so
// concurrent callers share one validated module or the same diagnostic error.
function lazyModule(pkg, load) {
    let pending;
    return () => pending ??= load().catch((cause) => {
        throw new Error(`[image-runtime] Failed to load ${pkg}. Check the plugin installation and Node runtime.`, { cause });
    });
}
export const getSharp = lazyModule('sharp', async () => {
    const mod = await import('sharp');
    const fn = mod?.default?.default ?? mod?.default ?? mod;
    if (typeof fn !== 'function')
        throw new TypeError('sharp export is not callable');
    return fn;
});
export const getTesseract = lazyModule('tesseract.js', async () => {
    const mod = await import('tesseract.js');
    const api = mod?.default?.default ?? mod?.default ?? mod;
    if (typeof api?.createWorker !== 'function')
        throw new TypeError('tesseract.js missing createWorker');
    return api;
});
