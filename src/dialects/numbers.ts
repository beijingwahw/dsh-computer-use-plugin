/** Numeric domains used by persisted records and observation budgets. */
export function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

export function safeCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

export function isUnit(value: unknown): value is number {
  return isFiniteNumber(value) && value >= 0 && value <= 1;
}

export function finiteOr(value: unknown, fallback = 0): number {
  return isFiniteNumber(value) ? value : fallback;
}

export function clampUnit(value: number): number {
  return Math.max(0, Math.min(1, value));
}

/** Deliberately do not clamp the fallback. Some callers use zero to disable work. */
export function boundedInteger(value: unknown, fallback: number, min: number, max: number): number {
  return isFiniteNumber(value) ? Math.min(max, Math.max(min, Math.floor(value))) : fallback;
}

export function positiveLimit(value: unknown, fallback: number, max: number): number {
  return boundedInteger(value, fallback, 1, max);
}
