// Shared secret-safe runtime action identity for autonomy enforcement sidecars.
import { canonicalDigest as digestOf, textDigest as textDigestOf } from '../contentDigest';
export { digestOf, textDigestOf };
import type { RuntimePolicyAction } from './runtime.types';

export interface RuntimeActionIdentity {
  kind: string;
  targetDigest: string | null;
  payloadDigest: string | null;
  surface: string | null;
  sessionDigest: string;
}

function payloadDigestOf(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  try { return digestOf(value); } catch { return digestOf('<unserializable-payload>'); }
}

export function buildRuntimeActionIdentity(
  action: RuntimePolicyAction,
  surface: string | null,
  sessionDigest: string,
): RuntimeActionIdentity {
  const target = action.target;
  return {
    kind: action.kind,
    targetDigest: target === undefined ? null : digestOf({
      label: target.label,
      bbox: target.bbox,
      center: target.center,
    }),
    payloadDigest: payloadDigestOf(action.payload),
    surface,
    sessionDigest,
  };
}
