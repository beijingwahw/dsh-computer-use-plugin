// Pure compensation recovery policy for dangerous tool/host callers.
// It never executes compensation and never treats compensation as task success.
import type {
  CompensationLifecycleOutcome,
  CompensationLifecyclePhase,
  CompensationLifecycleSnapshot,
} from './compensationLifecycle';
import type { CompensationTrackingReceipt } from './compensationTracker';

export type CompensationRecoveryDisposition =
  | 'wait' | 'retry-allowed' | 'blocked' | 'human-required' | 'unknown';

export interface CompensationRecovery {
  planId: string;
  status: CompensationLifecyclePhase;
  disposition: CompensationRecoveryDisposition;
  reasonCode: string;
  acknowledgedAt: number | null;
}

export const COMPENSATION_RECOVERY_MAX_WAIT_MS = 5_000;

/** Compact secret-safe anchor for tool state_anchor output. */
export function compensationStateAnchor(
  receipt: CompensationTrackingReceipt | undefined,
): Record<string, unknown> {
  if (receipt === undefined) return {};
  const recovery = compensationRecoveryOf(receipt.snapshot);
  if (recovery === null) return {};
  return {
    compensation: {
      plan_id: recovery.planId,
      status: recovery.status,
      disposition: recovery.disposition,
      reason_code: recovery.reasonCode,
      ...(recovery.acknowledgedAt !== null ? { acknowledged_at: recovery.acknowledgedAt } : {}),
    },
  };
}

function outcomeOf(snapshot: CompensationLifecycleSnapshot): CompensationLifecycleOutcome | null {
  return snapshot.outcome;
}

/** Null means no trustworthy compensation record; callers must fail closed. */
export function compensationRecoveryOf(
  snapshot: CompensationLifecycleSnapshot | null,
): CompensationRecovery | null {
  if (snapshot === null || typeof snapshot !== 'object' || Array.isArray(snapshot)) return null;
  const planId = typeof snapshot.planId === 'string' ? snapshot.planId.trim() : '';
  if (planId === '') return null;
  const outcome = outcomeOf(snapshot);
  const effective: CompensationLifecycleOutcome | CompensationLifecyclePhase | null =
    outcome ?? snapshot.phase;
  let disposition: CompensationRecoveryDisposition;
  let reasonCode: string;
  switch (effective) {
    case 'verified':
      disposition = 'retry-allowed';
      reasonCode = 'compensation-verified';
      break;
    case 'unverified':
      disposition = 'blocked';
      reasonCode = 'compensation-unverified';
      break;
    case 'degraded':
      disposition = 'blocked';
      reasonCode = 'compensation-degraded';
      break;
    case 'failed':
    case 'human-attention':
      disposition = 'human-required';
      reasonCode = 'compensation-human-attention';
      break;
    case 'requested':
    case 'claimed':
    case 'executing':
    case 'verifying':
      disposition = 'wait';
      reasonCode = 'compensation-in-flight';
      break;
    default:
      disposition = 'unknown';
      reasonCode = 'compensation-status-unavailable';
      break;
  }
  return {
    planId,
    status: snapshot.phase,
    disposition,
    reasonCode,
    acknowledgedAt: typeof snapshot.acknowledgedAt === 'number' && Number.isFinite(snapshot.acknowledgedAt)
      ? snapshot.acknowledgedAt
      : null,
  };
}

/** Wait at most timeoutMs for terminal compensation; timeout returns the live snapshot. */
export async function waitForCompensation(
  receipt: CompensationTrackingReceipt,
  timeoutMs: number,
): Promise<CompensationLifecycleSnapshot> {
  const timeout = Math.max(0, Math.min(
    COMPENSATION_RECOVERY_MAX_WAIT_MS,
    typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) ? Math.floor(timeoutMs) : 0,
  ));
  if (timeout === 0) return receipt.snapshot;
  return await new Promise<CompensationLifecycleSnapshot>(resolve => {
    let settled = false;
    const finish = (): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(receipt.snapshot);
    };
    const timer = setTimeout(finish, timeout);
    timer.unref?.();
    void receipt.done.then(finish, finish);
  });
}
