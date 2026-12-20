/** Object shape checks. Parsing an arbitrary object and trusting plain data are distinct contracts. */
export function isRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}
export function isPlainRecord(value) {
    if (!isRecord(value))
        return false;
    const prototype = Object.getPrototypeOf(value);
    return prototype === Object.prototype || prototype === null;
}
/** Own enumerable string keys, independent of order. Compile fixed schemas once. */
export function keyMatcher(keys) {
    const allowed = new Set(keys);
    return value => {
        const actual = Object.keys(value);
        if (actual.length !== allowed.size)
            return false;
        for (const key of actual)
            if (!allowed.has(key))
                return false;
        return true;
    };
}
/** For dynamic fields. Never memoize caller-owned arrays or records. */
export function exactKeys(value, keys) {
    return keyMatcher(keys)(value);
}
export function validDigest(value) {
    return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
}
