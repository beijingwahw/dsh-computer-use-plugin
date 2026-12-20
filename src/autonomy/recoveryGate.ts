// Opt-in autonomous recovery gate. It only reads durable lifecycle facts and
// returns a decision; it never dispatches, approves, settles or compensates.
import {
  durableActionLifecycleRunId,
  type DurableActionLifecycleRecovery,
  type DurableActionLifecycleRecoveryClass,
} from '../actionLifecycleJournal';
import {
  queryDurableActionLifecycleRecovery,
  type DurableActionLifecycleRecoveryQueryOptions,
  type DurableActionLifecycleRecoveryQueryResult,
} from '../actionLifecycleRecovery';

export type AutonomyRecoveryGateFailure =
  | 'configuration'
  | 'integrity'
  | 'dangerous'
  | 'legacy-unbound';

export type AutonomyRecoveryGateDecision =
  | { ok: true; runId: string; recoveries: DurableActionLifecycleRecovery[] }
  | { ok: false; kind: AutonomyRecoveryGateFailure; reasonCode: string; message: string };

export interface AutonomyRecoveryGateInput {
  token: string;
  toolName: 'autonomous_run' | 'autonomy_resume';
  startedAt?: number;
  query?: (
    walPath?: string,
    options?: DurableActionLifecycleRecoveryQueryOptions,
  ) => DurableActionLifecycleRecoveryQueryResult;
}

const UNRESOLVED = new Set<DurableActionLifecycleRecoveryClass>([
  'interrupted-post-boundary', 'orphan-settlement', 'orphan-event', 'duplicate-terminal', 'incomplete-history',
]);

function failed(kind: AutonomyRecoveryGateFailure, reasonCode: string, message: string): AutonomyRecoveryGateDecision {
  return { ok: false, kind, reasonCode, message };
}

function integrityFailure(result: DurableActionLifecycleRecoveryQueryResult): boolean {
  const capability = result.state_anchor.capability;
  return result.status === 'FAILED'
    || result.error !== undefined
    || capability.incompleteHistory
    || capability.directoryFsync === 'failed'
    || (capability.singleWriter && capability.lock !== 'acquired' && capability.lock !== 'stale-recovered')
    || result.state_anchor.quarantined > 0
    || result.state_anchor.evicted > 0
    || result.state_anchor.truncated === true
    || result.integrity_issues.length > 0;
}

/** Evaluate the read-only pre-dispatch recovery gate for one autonomous run. */
export function evaluateAutonomyRecoveryGate(input: AutonomyRecoveryGateInput): AutonomyRecoveryGateDecision {
  const query = input.query ?? queryDurableActionLifecycleRecovery;
  const runId = durableActionLifecycleRunId(input.token);
  let current: DurableActionLifecycleRecoveryQueryResult;
  try {
    current = query(undefined, {
      // Resume already requires a complete, untruncated view for legacy
      // actions. Derive both decisions from that single verified snapshot.
      ...(input.toolName === 'autonomous_run' ? { runId } : {}),
      includeSettled: false,
      includeIntegrityIssues: true,
      limit: 50,
    });
  } catch {
    return failed('integrity', 'recovery-history-unreadable',
      'Durable recovery history could not be read; no autonomous action was dispatched.');
  }
  if (integrityFailure(current)) {
    return failed('integrity', 'recovery-history-integrity-unknown',
      'Durable recovery history is missing, damaged, or bounded incompletely; no autonomous action was dispatched.');
  }
  const matching = current.recoveries.filter(item => item.runId === runId && UNRESOLVED.has(item.classification));
  if (matching.some(item => item.classification === 'interrupted-post-boundary' && item.dangerous === true)) {
    return failed('dangerous', 'dangerous-interrupted-action',
      'A dangerous autonomous action crossed its physical boundary without settlement; human review is required before any retry.');
  }
  if (matching.some(item => item.classification !== 'interrupted-post-boundary')) {
    return failed('integrity', 'recovery-history-orphaned',
      'Durable recovery history contains orphaned, duplicate, or incomplete lifecycle records; no autonomous action was dispatched.');
  }
  if (matching.some(item => item.dangerous !== false)) {
    return failed('integrity', 'recovery-risk-unknown',
      'An interrupted action has no trustworthy risk classification. Human review is required.');
  }
  const pending = matching.filter(item => item.classification === 'interrupted-post-boundary' && item.dangerous === false);
  if (pending.some(item => typeof item.surface !== 'string' || item.surface === '')) {
    return failed('integrity', 'recovery-surface-unknown',
      'An interrupted autonomous action has no trustworthy surface identity; human review is required before any retry.');
  }

  if (input.toolName === 'autonomy_resume') {
    if (!Number.isSafeInteger(input.startedAt) || (input.startedAt as number) < 0) {
      return failed('legacy-unbound', 'recovery-start-time-unknown',
        'The resumed pilot has no trustworthy start time; legacy unbound recovery cannot be excluded safely.');
    }
    const unbound = current.recoveries.filter(item =>
      item.runId === undefined
      && UNRESOLVED.has(item.classification)
      && item.lastAt >= (input.startedAt as number));
    if (unbound.length > 0) {
      return failed('legacy-unbound', 'legacy-recovery-unbound',
        'An unresolved lifecycle from the resumed run predates run correlation; human review is required before any retry.');
    }
  }

  return { ok: true, runId, recoveries: pending };
}
