// Pure, secret-safe binding metadata for reversal escrow plans.
// Raw action hints are transient digest inputs only; persisted plans retain a
// canonical surface and a one-way target digest, never the hint itself.
import { computeTargetDigest } from './approval.security';
import type { RawActionShape } from './approval.shapes';
import { parseSurfaceId } from './physicalBackend.surface';

export interface ReversalPlanBinding {
  surface?: string;
  targetDigest?: string;
}

export type ReversalPlanBindingNormalization =
  | { ok: true; binding: ReversalPlanBinding }
  | { ok: false };

function canonicalPlanSurface(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 256 || /[\u0000-\u001f\u007f]/.test(value)) return null;
  const trimmed = value.trim();
  if (trimmed === '' || trimmed !== value) return null;
  try {
    const spec = parseSurfaceId(trimmed);
    if (spec.kind === 'host') {
      if (!Number.isSafeInteger(spec.index) || spec.index < 0) return null;
      const canonical = `host:${spec.index}`;
      return canonical === value ? canonical : null;
    }
    if (spec.serial === '' || spec.serial.trim() !== spec.serial || /\s/.test(spec.serial)) return null;
    const canonical = `android:${spec.serial}`;
    return canonical === value ? canonical : null;
  } catch {
    return null;
  }
}

function isTargetDigest(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
}

/** Normalize trusted mint inputs. Invalid or conflicting bindings fail closed. */
export function normalizeReversalPlanBinding(input: {
  surface?: unknown;
  targetHint?: unknown;
}): ReversalPlanBindingNormalization {
  try {
    if (input.surface !== undefined) {
      const surface = canonicalPlanSurface(input.surface);
      if (surface === null) return { ok: false };
    }
    if (input.targetHint === undefined) {
      const surface = input.surface === undefined ? undefined : canonicalPlanSurface(input.surface);
      return surface === null ? { ok: false } : { ok: true, binding: surface === undefined ? {} : { surface } };
    }
    if (input.targetHint === null || typeof input.targetHint !== 'object' || Array.isArray(input.targetHint)) {
      return { ok: false };
    }
    const hint = input.targetHint as RawActionShape;
    const hintSurface = hint.surface === undefined ? undefined : canonicalPlanSurface(hint.surface);
    if (hintSurface === null) return { ok: false };
    const explicitSurface = input.surface === undefined ? undefined : canonicalPlanSurface(input.surface);
    if (explicitSurface === null) return { ok: false };
    if (explicitSurface !== undefined && hintSurface !== undefined && explicitSurface !== hintSurface) {
      return { ok: false };
    }
    const normalizedHint = hintSurface === undefined ? hint : { ...hint, surface: hintSurface };
    const targetDigest = computeTargetDigest(normalizedHint);
    if (targetDigest === undefined) return { ok: false };
    const surface = explicitSurface ?? hintSurface;
    return {
      ok: true,
      binding: {
        ...(surface !== undefined ? { surface } : {}),
        targetDigest,
      },
    };
  } catch {
    return { ok: false };
  }
}

/** Strict WAL sanitization: malformed declared fields reject the whole row. */
export function sanitizeReversalPlanBinding(raw: {
  surface?: unknown;
  targetDigest?: unknown;
}): ReversalPlanBinding | null {
  const binding: ReversalPlanBinding = {};
  if (raw.surface !== undefined) {
    const surface = canonicalPlanSurface(raw.surface);
    if (surface === null || raw.surface !== surface) return null;
    binding.surface = surface;
  }
  if (raw.targetDigest !== undefined) {
    if (!isTargetDigest(raw.targetDigest)) return null;
    binding.targetDigest = raw.targetDigest;
  }
  return binding;
}
