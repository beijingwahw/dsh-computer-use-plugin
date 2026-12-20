import { createHash } from 'node:crypto';

// Keep the expected digest independent of the production evidence encoders.
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    return Object.fromEntries(Object.keys(record).sort().map(key => [key, canonical(record[key])]));
  }
  return value;
}

export function sha(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

export function digest(value: unknown): string {
  return sha(JSON.stringify(canonical(value)));
}
