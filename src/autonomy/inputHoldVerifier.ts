// Secret-safe verifier evidence for physical input-hold lease actions.
// This adapter is pure: it never reads or mutates physical hold state.
import type { PolicyAction } from './policyEngine';
import type { ExecOutcome } from './runtime.types';
import type { VerifierReportInput } from './verifierEnsemble';

export type PhysicalInputHoldActionKind =
  | 'hold_key'
  | 'hold_mouse'
  | 'release_hold'
  | 'release_all_holds';

const PHYSICAL_ACTIONS = new Set<PhysicalInputHoldActionKind>([
  'hold_key', 'hold_mouse', 'release_hold', 'release_all_holds',
]);
const INPUT_HOLD_ACTIONS = new Set<string>([
  ...PHYSICAL_ACTIONS, 'input_holds', 'input_hold_audit',
]);
const STATES = new Set([
  'idle', 'acquiring', 'held', 'releasing', 'released', 'release-failed',
  'expiry-unverified', 'acquire-unknown', 'release-unknown', 'orphan', 'release-all-unknown',
]);
const EXPECTED_STATE: Record<PhysicalInputHoldActionKind, string> = {
  hold_key: 'held',
  hold_mouse: 'held',
  release_hold: 'released',
  release_all_holds: 'released',
};

export interface InputHoldVerifierContext {
  step: number;
  at: number;
  surface: string | null;
}

function recordOf(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function safeReason(value: unknown): string | null {
  if (value === undefined) return null;
  return typeof value === 'string' && /^[a-z0-9][a-z0-9._-]{0,63}$/.test(value)
    ? value
    : 'invalid-reason';
}

export function isPhysicalInputHoldAction(kind: unknown): kind is PhysicalInputHoldActionKind {
  return typeof kind === 'string' && PHYSICAL_ACTIONS.has(kind as PhysicalInputHoldActionKind);
}

export function isInputHoldAction(kind: unknown): boolean {
  return typeof kind === 'string' && INPUT_HOLD_ACTIONS.has(kind);
}

export function inputHoldVerifierReport(
  action: Pick<PolicyAction, 'kind'> | null | undefined,
  outcome: ExecOutcome,
  context: InputHoldVerifierContext,
): VerifierReportInput | null {
  if (!action || !isPhysicalInputHoldAction(action.kind) || !outcome || typeof outcome !== 'object') return null;
  const hasAnchor = outcome.inputHold !== undefined;
  const anchor = recordOf(outcome.inputHold);
  const rawState = anchor?.state;
  const state = typeof rawState === 'string' && STATES.has(rawState) ? rawState : null;
  const reason = safeReason(anchor?.reason_code);
  const lifecycleValid = anchor !== null && typeof anchor.lifecycle_id === 'string'
    && /^IHL-[0-9a-f]{32}$/.test(anchor.lifecycle_id);
  const malformed = hasAnchor && (anchor === null || state === null || !lifecycleValid || reason === 'invalid-reason');
  const progress = outcome.outcome === 'progress';
  const passed = progress && (!hasAnchor || (!malformed && state === EXPECTED_STATE[action.kind]));
  const summaryState = state ?? (hasAnchor ? 'invalid-state' : progress ? 'legacy-success' : 'unknown');
  const step = Number.isSafeInteger(context.step) && context.step >= 0 ? context.step : 0;
  const at = Number.isFinite(context.at) ? context.at : 0;
  const surface = typeof context.surface === 'string' && context.surface.trim() !== ''
    ? context.surface.trim().slice(0, 256)
    : null;
  return {
    kind: 'system',
    scope: 'process',
    status: passed ? 'pass' : 'fail',
    trusted: true,
    independent: true,
    sourceRef: `autonomy:input-hold:${step}`,
    at,
    surface,
    summary: `state=${summaryState}${reason === null ? '' : ` reason=${reason}`}`,
  };
}
