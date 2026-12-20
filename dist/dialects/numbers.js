/** Numeric domains used by persisted records and observation budgets. */
export function isFiniteNumber(value) {
    return typeof value === 'number' && Number.isFinite(value);
}
export function safeCount(value) {
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}
export function isUnit(value) {
    return isFiniteNumber(value) && value >= 0 && value <= 1;
}
export function finiteOr(value, fallback = 0) {
    return isFiniteNumber(value) ? value : fallback;
}
export function clampUnit(value) {
    return Math.max(0, Math.min(1, value));
}
/** Deliberately do not clamp the fallback. Some callers use zero to disable work. */
export function boundedInteger(value, fallback, min, max) {
    return isFiniteNumber(value) ? Math.min(max, Math.max(min, Math.floor(value))) : fallback;
}
export function positiveLimit(value, fallback, max) {
    return boundedInteger(value, fallback, 1, max);
}
