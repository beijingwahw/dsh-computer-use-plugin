// Read-only crash recovery composition for the durable Action Lifecycle WAL.
// It never dispatches, approves, settles or compensates an interrupted action.
import {
  journal,
  readDurableActionLifecycleWal,
  type DurableWalCapability,
} from './journal';
import {
  recoverDurableActionLifecycleEvents,
  type DurableActionLifecycleRecovery,
  type DurableActionLifecycleRecoveryClass,
  type DurableActionLifecycleRecoveryReport,
} from './actionLifecycleJournal';
import { normalizeReversalPlanBinding } from './reversalPlanBinding';

export interface DurableActionLifecycleJournalRecovery {
  ok: boolean;
  quarantined: number;
  incompleteHistory: boolean;
  integrityIssues: string[];
  report: DurableActionLifecycleRecoveryReport;
  error?: string;
}

export function recoverDurableActionLifecycleJournal(walPath?: string): DurableActionLifecycleJournalRecovery {
  try {
    const wal = readDurableActionLifecycleWal(walPath);
    const report = recoverDurableActionLifecycleEvents(wal.rows, { incompleteHistory: wal.incompleteHistory });
    return {
      ok: wal.ok && report.ok,
      quarantined: wal.quarantined,
      incompleteHistory: wal.incompleteHistory,
      integrityIssues: [...wal.integrityIssues],
      report,
      ...(wal.error !== undefined ? { error: wal.error } : {}),
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      quarantined: 0,
      incompleteHistory: true,
      integrityIssues: ['recovery-failed'],
      report: { ok: false, lifecycles: [], integrityIssues: [{ code: 'recovery-failed' }], evicted: 0 },
      error: message,
    };
  }
}

export interface DurableActionLifecycleRecoveryQueryOptions {
  limit?: number;
  surface?: string;
  runId?: string;
  classification?: DurableActionLifecycleRecoveryClass;
  includeSettled?: boolean;
  includeIntegrityIssues?: boolean;
  /** Internal injection surface for deterministic tests; production uses the WAL reader. */
  readWal?: (walPath?: string) => DurableActionLifecycleJournalRecovery;
  /** Internal injection surface for deterministic tests; production reads the journal capability. */
  capability?: () => DurableWalCapability;
}

export interface DurableActionLifecycleRecoveryQueryResult {
  status: 'SUCCESS' | 'DEGRADED' | 'FAILED';
  state_anchor: {
    durable: true;
    capability: DurableWalCapability;
    counts: {
      total: number;
      settled: number;
      interrupted_post_boundary: number;
      aborted_or_not_dispatched: number;
      orphan: number;
      duplicate_terminal: number;
      incomplete_history: number;
    };
    quarantined: number;
    evicted: number;
    truncated: boolean;
  };
  recoveries: DurableActionLifecycleRecovery[];
  integrity_issues: DurableActionLifecycleRecoveryReport['integrityIssues'];
  next_step: string;
  error?: 'invalid-query' | 'wal-missing' | 'wal-unreadable' | 'recovery-failed';
}

const RECOVERY_CLASSES = new Set<DurableActionLifecycleRecoveryClass>([
  'aborted-or-not-dispatched', 'interrupted-post-boundary', 'settled',
  'orphan-settlement', 'orphan-event', 'duplicate-terminal', 'incomplete-history',
]);

function emptyCapability(): DurableWalCapability {
  return {
    level: 'os-delivery', singleWriter: false, platform: process.platform,
    directoryFsync: 'not-configured', lock: 'not-configured', adopted: false,
    walTip: null, walSeq: null, boot: null, incompleteHistory: true,
  };
}

function safeCapability(read: () => DurableWalCapability): DurableWalCapability {
  try { return read(); } catch { return emptyCapability(); }
}

function queryLimit(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 10;
  return Math.max(1, Math.min(50, Math.floor(value)));
}

function countsOf(lifecycles: readonly DurableActionLifecycleRecovery[]): DurableActionLifecycleRecoveryQueryResult['state_anchor']['counts'] {
  const counts = {
    total: lifecycles.length,
    settled: 0,
    interrupted_post_boundary: 0,
    aborted_or_not_dispatched: 0,
    orphan: 0,
    duplicate_terminal: 0,
    incomplete_history: 0,
  };
  for (const item of lifecycles) {
    if (item.classification === 'settled') counts.settled++;
    else if (item.classification === 'interrupted-post-boundary') counts.interrupted_post_boundary++;
    else if (item.classification === 'aborted-or-not-dispatched') counts.aborted_or_not_dispatched++;
    else if (item.classification === 'orphan-settlement' || item.classification === 'orphan-event') counts.orphan++;
    else if (item.classification === 'duplicate-terminal') counts.duplicate_terminal++;
    else if (item.classification === 'incomplete-history') counts.incomplete_history++;
  }
  return counts;
}

function failedQuery(
  capability: DurableWalCapability,
  error: NonNullable<DurableActionLifecycleRecoveryQueryResult['error']>,
  nextStep: string,
): DurableActionLifecycleRecoveryQueryResult {
  return {
    status: 'FAILED',
    state_anchor: {
      durable: true,
      capability,
      counts: { total: 0, settled: 0, interrupted_post_boundary: 0, aborted_or_not_dispatched: 0, orphan: 0, duplicate_terminal: 0, incomplete_history: 0 },
      quarantined: 0,
      evicted: 0,
      truncated: false,
    },
    recoveries: [],
    // A failed query is itself an integrity signal. Keep the public receipt
    // machine-readable even when no WAL rows could be loaded.
    integrity_issues: [{ code: error }],
    next_step: nextStep,
    error,
  };
}

/**
 * Bounded, secret-safe, side-effect-free execution recovery query.
 * Invalid filters are rejected before the WAL reader is invoked.
 */
export function queryDurableActionLifecycleRecovery(
  walPath?: string,
  options: DurableActionLifecycleRecoveryQueryOptions = {},
): DurableActionLifecycleRecoveryQueryResult {
  const capability = safeCapability(options.capability ?? (() => journal.durableWalCapability()));
  if (options.surface !== undefined) {
    const normalized = normalizeReversalPlanBinding({ surface: options.surface });
    if (!normalized.ok || normalized.binding.surface !== options.surface) {
      return failedQuery(capability, 'invalid-query', 'Invalid recovery query; no WAL read was performed.');
    }
  }
  if (options.runId !== undefined && (typeof options.runId !== 'string' || !/^[0-9a-f]{16}$/.test(options.runId))) {
    return failedQuery(capability, 'invalid-query', 'Invalid recovery query; no WAL read was performed.');
  }
  if (options.classification !== undefined && !RECOVERY_CLASSES.has(options.classification)) {
    return failedQuery(capability, 'invalid-query', 'Invalid recovery query; no WAL read was performed.');
  }

  let recovery: DurableActionLifecycleJournalRecovery;
  try {
    recovery = (options.readWal ?? recoverDurableActionLifecycleJournal)(walPath);
  } catch {
    return failedQuery(capability, 'recovery-failed', 'The recovery query failed; inspect the durable journal configuration.');
  }
  if (recovery.error !== undefined) {
    const missing = recovery.error.includes('no retained generation');
    return failedQuery(
      capability,
      missing ? 'wal-missing' : 'wal-unreadable',
      missing
        ? 'No durable WAL history is available; configure a readable journal path before querying recovery.'
        : 'The durable WAL is unreadable; repair or restore it before trusting execution history.',
    );
  }

  const counts = countsOf(recovery.report.lifecycles);
  const filtered = recovery.report.lifecycles
    .filter(item => options.classification !== undefined
      ? item.classification === options.classification
      : options.includeSettled === true || item.classification !== 'settled')
    .filter(item => options.surface === undefined || item.surface === options.surface)
    .filter(item => options.runId === undefined || item.runId === options.runId)
    .sort((a, b) => b.lastAt - a.lastAt || a.lifecycleId.localeCompare(b.lifecycleId));
  const limit = queryLimit(options.limit);
  const truncated = filtered.length > limit;
  const recoveries = filtered.slice(0, limit);
  // The WAL scanner can reject a generation even if all retained events
  // are well formed. Do not let event-level success mask that rejection.
  const integrity = [...recovery.report.integrityIssues];
  if (recovery.integrityIssues.length > 0 || !recovery.ok || !recovery.report.ok) {
    if (!integrity.length) integrity.push({ code: 'wal-integrity-failed' });
  }
  const capabilityDegraded = capability.incompleteHistory || capability.directoryFsync === 'failed'
    || (capability.singleWriter && capability.lock !== 'acquired' && capability.lock !== 'stale-recovered');
  const hasIntegrityIssue = integrity.length > 0 || recovery.quarantined > 0
    || recovery.report.evicted > 0 || recovery.incompleteHistory;
  const interrupted = counts.interrupted_post_boundary > 0;
  const dangerousInterrupted = recoveries.some(item => item.classification === 'interrupted-post-boundary' && item.dangerous === true)
    || recovery.report.lifecycles.some(item => item.classification === 'interrupted-post-boundary' && item.dangerous === true);
  const status = hasIntegrityIssue || interrupted || capabilityDegraded ? 'DEGRADED' : 'SUCCESS';
  let nextStep: string;
  if (dangerousInterrupted) {
    nextStep = 'Dangerous interrupted actions require human review; re-perceive the recorded surface before any retry.';
  } else if (interrupted) {
    nextStep = 'Re-perceive the recorded surface before any retry; do not automatically replay interrupted actions.';
  } else if (hasIntegrityIssue) {
    nextStep = 'Investigate WAL integrity issues before trusting execution history.';
  } else if (recovery.report.evicted > 0 || truncated) {
    nextStep = 'Narrow the recovery query; the report is bounded and older lifecycles may be omitted.';
  } else if (recoveries.length === 0) {
    nextStep = 'No matching interrupted lifecycles require action.';
  } else {
    nextStep = 'No interrupted lifecycles require action.';
  }
  return {
    status,
    state_anchor: {
      durable: true,
      capability,
      counts,
      quarantined: recovery.quarantined,
      evicted: recovery.report.evicted,
      truncated,
    },
    recoveries,
    integrity_issues: options.includeIntegrityIssues === false ? [] : integrity,
    next_step: nextStep,
  };
}
