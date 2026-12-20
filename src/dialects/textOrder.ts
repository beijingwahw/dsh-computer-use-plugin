/** Stable UTF-16 lexicographic order. Locale settings must not affect persisted evidence. */
export function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
