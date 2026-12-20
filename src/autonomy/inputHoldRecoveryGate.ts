// Read-only autonomy gate for durable input-hold recovery. It never releases,
// acquires, mutates the WAL, or treats a recovery query as physical evidence.
import type { ActiveInputHold } from '../physicalExecution/contracts';
import type { InputHoldRecovery, InputHoldRecoveryClass } from '../inputHoldLifecycle';
import {
  queryDurableInputHoldRecovery,
  type DurableInputHoldRecoveryQueryOptions,
  type DurableInputHoldRecoveryQueryResult,
} from '../inputHoldRecovery';

export type AutonomyInputHoldRecoveryGateFailure = 'integrity' | 'human-review';

export type AutonomyInputHoldRecoveryGateDecision =
  | { ok: true; pending: InputHoldRecovery[] }
  | { ok: false; kind: AutonomyInputHoldRecoveryGateFailure; reasonCode: string; message: string };

export interface AutonomyInputHoldRecoveryGateInput {
  query?: (
    walPath?: string,
    options?: DurableInputHoldRecoveryQueryOptions,
  ) => DurableInputHoldRecoveryQueryResult;
}

export type AutonomyInputHoldObservationDecision =
  | { ok: true }
  | { ok: false; reasonCode: string; message: string };

export interface AutonomyInputHoldObservationInput {
  pending: readonly InputHoldRecovery[];
  getInputHolds: () => Promise<ActiveInputHold[]>;
  surface: string | null;
  snapshotTakenAt: number;
}

const UNRESOLVED = new Set<InputHoldRecoveryClass>([
  'acquire-unknown',
  'held',
  'expiry-unverified',
  'release-unknown',
  'release-failed',
  'orphan',
  'duplicate',
  'incomplete',
]);

function failed(
  kind: AutonomyInputHoldRecoveryGateFailure,
  reasonCode: string,
  message: string,
): AutonomyInputHoldRecoveryGateDecision {
  return { ok: false, kind, reasonCode, message };
}

function observationFailed(reasonCode: string, message: string): AutonomyInputHoldObservationDecision {
  return { ok: false, reasonCode, message };
}

function integrityFailure(result: DurableInputHoldRecoveryQueryResult): boolean {
  const capability = result.state_anchor.capability;
  return result.status === 'FAILED'
    || result.error !== undefined
    || result.state_anchor.quarantined > 0
    || result.state_anchor.evicted > 0
    || result.state_anchor.truncated === true
    || result.integrity_issues.length > 0
    || capability.incompleteHistory === true
    || capability.directoryFsync === 'failed'
    || (capability.singleWriter && capability.lock !== 'acquired' && capability.lock !== 'stale-recovered');
}

/** Evaluate only durable WAL facts. Physical confirmation is a separate phase. */
export function evaluateAutonomyInputHoldRecoveryGate(
  input: AutonomyInputHoldRecoveryGateInput = {},
): AutonomyInputHoldRecoveryGateDecision {
  const query = input.query ?? queryDurableInputHoldRecovery;
  let current: DurableInputHoldRecoveryQueryResult;
  try {
    current = query(undefined, {
      includeReleased: false,
      includeIntegrityIssues: true,
      limit: 50,
    });
  } catch {
    return failed('integrity', 'input-hold-history-unreadable',
      'Durable input-hold history could not be read; no autonomous action was dispatched.');
  }
  if (integrityFailure(current)) {
    return failed('integrity', 'input-hold-history-integrity-unknown',
      'Durable input-hold history is missing, damaged, or bounded incompletely; no autonomous action was dispatched.');
  }

  const unresolved = current.holds.filter(item => UNRESOLVED.has(item.classification));
  if (unresolved.some(item => item.classification === 'orphan'
    || item.classification === 'duplicate'
    || item.classification === 'incomplete')) {
    return failed('integrity', 'input-hold-history-integrity-unknown',
      'Durable input-hold history contains orphaned, duplicate, or incomplete records; no autonomous action was dispatched.');
  }
  if (unresolved.some(item => item.classification === 'acquire-unknown')) {
    return failed('human-review', 'input-hold-acquire-unknown',
      'An input hold was intended but not confirmed; inspect input_holds/input_hold_audit before any autonomous dispatch.');
  }
  if (unresolved.some(item => item.classification === 'release-unknown')) {
    return failed('human-review', 'input-hold-release-unknown',
      'An input hold release has no confirmed terminal receipt; inspect physical input state before any autonomous dispatch.');
  }
  if (unresolved.some(item => item.classification === 'release-failed')) {
    return failed('human-review', 'input-hold-release-failed',
      'An input hold has a confirmed release failure; resolve it explicitly before any autonomous dispatch.');
  }
  if (unresolved.some(item => item.classification === 'held')) {
    return failed('human-review', 'input-hold-still-held',
      'An input lease remains held; release it explicitly or wait for verified TTL expiry before autonomous dispatch.');
  }

  return { ok: true, pending: unresolved.filter(item => item.classification === 'expiry-unverified') };
}

/**
 * Confirm that an expired-but-unverified lease is physically absent. This does
 * not close the WAL record; it only permits dispatch after fresh observation.
 */
export async function reviewAutonomyInputHoldRecovery(
  input: AutonomyInputHoldObservationInput,
): Promise<AutonomyInputHoldObservationDecision> {
  if (input.pending.length === 0) return { ok: true };
  if (input.surface === null || input.surface === '') {
    return observationFailed('input-hold-surface-unknown',
      'The current surface is unknown; host input-hold recovery cannot be confirmed safely.');
  }
  if (input.surface.startsWith('android:')) return { ok: true };
  if (!/^host:(0|[1-9]\d*)$/.test(input.surface)) {
    return observationFailed('input-hold-surface-unknown',
      'The current surface is not a canonical host identity; host input-hold recovery cannot be confirmed safely.');
  }
  const lastAt = input.pending.reduce((max, item) => Math.max(max, item.lastAt), 0);
  if (!Number.isSafeInteger(input.snapshotTakenAt) || input.snapshotTakenAt < lastAt) {
    return observationFailed('input-hold-observation-stale',
      'The input-hold recovery observation predates the latest unresolved lease event.');
  }
  let active: ActiveInputHold[];
  try {
    active = await input.getInputHolds();
  } catch {
    return observationFailed('input-hold-state-unreadable',
      'Physical input-hold state could not be read; no autonomous action was dispatched.');
  }
  if (!Array.isArray(active)) {
    return observationFailed('input-hold-state-unreadable',
      'Physical input-hold state was malformed; no autonomous action was dispatched.');
  }
  if (active.length > 0) {
    return observationFailed('input-holds-still-active',
      'Physical input leases are still active; release them explicitly before autonomous dispatch.');
  }
  return { ok: true };
}
