// Durable Action Lifecycle journal contracts, strict event sanitization and pure
// crash recovery. This module never touches approval, escrow or physical I/O.
import { createHash, randomBytes } from 'node:crypto';
import type { ActionSettlementVerdict } from './tools/actionSpine';
import { normalizeReversalPlanBinding } from './reversalPlanBinding';

export type DurableActionLifecycleStage = 'intent' | 'boundary' | 'settlement';

export type DurableActionLifecyclePhase =
  | 'idle' | 'preparing' | 'prepared' | 'reserving' | 'reserved'
  | 'dispatching' | 'dispatched' | 'verifying' | 'settling' | 'settled'
  | 'finished' | 'aborted' | 'failed';

export interface DurableActionLifecycleEvent {
  v: 1;
  lifecycleId: string;
  stage: DurableActionLifecycleStage;
  at: number;
  actionKey?: string;
  phase: DurableActionLifecyclePhase;
  dangerous: boolean;
  dryRun: boolean;
  dispatched?: boolean;
  boundaryCrossed?: boolean;
  settlement?: ActionSettlementVerdict;
  reasonCode?: string;
  tokenId?: string;
  planId?: string;
  runId?: string;
  surface?: string;
  windowId?: string;
  traceDigest?: string;
  /** Immutable run binding. Every lifecycle stage must carry the same digest. */
  bindingDigest?: string;
}

export interface DurableActionLifecycleWalRow {
  seq: number;
  hash: string;
  event: DurableActionLifecycleEvent;
}

export type DurableActionLifecycleRecoveryClass =
  | 'aborted-or-not-dispatched'
  | 'interrupted-post-boundary'
  | 'settled'
  | 'orphan-settlement'
  | 'orphan-event'
  | 'duplicate-terminal'
  | 'incomplete-history';

export type DurableActionLifecycleRecommendedAction =
  | 'verify-not-dispatched'
  | 'human-review-required'
  | 're-perceive-same-surface'
  | 'none'
  | 'integrity-review-required';

export interface DurableActionLifecycleRecovery {
  lifecycleId: string;
  classification: DurableActionLifecycleRecoveryClass;
  recommendedAction: DurableActionLifecycleRecommendedAction;
  actionKey?: string;
  phase?: DurableActionLifecyclePhase;
  dangerous?: boolean;
  dryRun?: boolean;
  settlement?: ActionSettlementVerdict;
  reasonCode?: string;
  runId?: string;
  surface?: string;
  planId?: string;
  windowId?: string;
  tokenId?: string;
  traceDigest?: string;
  bindingDigest?: string;
  firstAt: number;
  lastAt: number;
  firstSeq: number;
  lastSeq: number;
  eventCount: number;
}

export interface DurableActionLifecycleRecoveryReport {
  ok: boolean;
  lifecycles: DurableActionLifecycleRecovery[];
  integrityIssues: Array<{ code: string; lifecycleId?: string; seq?: number }>;
  evicted: number;
}

const BASE_KEYS = new Set([
  'v', 'lifecycleId', 'stage', 'at', 'phase', 'dangerous', 'dryRun',
  'actionKey', 'dispatched', 'boundaryCrossed', 'settlement', 'reasonCode',
  'tokenId', 'planId', 'runId', 'surface', 'windowId', 'traceDigest', 'bindingDigest',
]);
const PHASES = new Set<DurableActionLifecyclePhase>([
  'idle', 'preparing', 'prepared', 'reserving', 'reserved', 'dispatching',
  'dispatched', 'verifying', 'settling', 'settled', 'finished', 'aborted', 'failed',
]);
const SETTLEMENTS = new Set<ActionSettlementVerdict>([
  'not-applicable', 'aborted-pre-dispatch', 'consumed', 'redemption-failed', 'attempt-registered',
]);

function recordOf(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function optionalCode(value: unknown, pattern: RegExp, max: number): string | undefined | null {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || value.length > max || !pattern.test(value)) return null;
  return value;
}

function optionalSurface(value: unknown): string | undefined | null {
  if (value === undefined) return undefined;
  const normalized = normalizeReversalPlanBinding({ surface: value });
  return normalized.ok && normalized.binding.surface === value ? normalized.binding.surface : null;
}

/** Strict closed-schema sanitizer. Unknown keys or inconsistent stages reject the row. */
export function sanitizeDurableActionLifecycleEvent(value: unknown): DurableActionLifecycleEvent | null {
  const raw = recordOf(value);
  if (raw === null || Object.keys(raw).some(key => !BASE_KEYS.has(key))) return null;
  if (raw.v !== 1 || typeof raw.lifecycleId !== 'string' || !/^ALC-[0-9a-f]{32}$/.test(raw.lifecycleId)) return null;
  if (raw.stage !== 'intent' && raw.stage !== 'boundary' && raw.stage !== 'settlement') return null;
  if (typeof raw.at !== 'number' || !Number.isSafeInteger(raw.at) || raw.at < 0) return null;
  if (typeof raw.phase !== 'string' || !PHASES.has(raw.phase as DurableActionLifecyclePhase)) return null;
  if (typeof raw.dangerous !== 'boolean' || typeof raw.dryRun !== 'boolean') return null;

  const actionKey = optionalCode(raw.actionKey, /^[a-z0-9][a-z0-9._:-]{0,127}$/, 128);
  const reasonCode = optionalCode(raw.reasonCode, /^[a-z0-9][a-z0-9._-]{0,63}$/, 64);
  const tokenId = optionalCode(raw.tokenId, /^[0-9a-f]{8}$/, 8);
  const planId = optionalCode(raw.planId, /^[A-Za-z0-9._:-]{1,64}$/, 64);
  const runId = optionalCode(raw.runId, /^[0-9a-f]{16}$/, 16);
  const windowId = optionalCode(raw.windowId, /^[A-Za-z0-9._:-]{1,64}$/, 64);
  const surface = optionalSurface(raw.surface);
  const traceDigest = optionalCode(raw.traceDigest, /^[0-9a-f]{64}$/, 64);
  const bindingDigest = optionalCode(raw.bindingDigest, /^[0-9a-f]{64}$/, 64);
  if (actionKey === null || reasonCode === null || tokenId === null || planId === null || runId === null
    || windowId === null || surface === null || traceDigest === null || bindingDigest === null) return null;

  const event: DurableActionLifecycleEvent = {
    v: 1,
    lifecycleId: raw.lifecycleId,
    stage: raw.stage,
    at: raw.at,
    phase: raw.phase as DurableActionLifecyclePhase,
    dangerous: raw.dangerous,
    dryRun: raw.dryRun,
    ...(actionKey !== undefined ? { actionKey } : {}),
    ...(reasonCode !== undefined ? { reasonCode } : {}),
    ...(tokenId !== undefined ? { tokenId } : {}),
    ...(planId !== undefined ? { planId } : {}),
    ...(runId !== undefined ? { runId } : {}),
    ...(surface !== undefined ? { surface } : {}),
    ...(windowId !== undefined ? { windowId } : {}),
    ...(traceDigest !== undefined ? { traceDigest } : {}),
    ...(bindingDigest !== undefined ? { bindingDigest } : {}),
  };

  if (raw.stage === 'intent') {
    if (raw.phase !== 'preparing' || raw.dispatched !== undefined || raw.boundaryCrossed !== undefined || raw.settlement !== undefined) return null;
  } else if (raw.stage === 'boundary') {
    if (raw.phase !== 'dispatched' || raw.dispatched !== true || raw.boundaryCrossed !== true || raw.settlement !== undefined) return null;
    event.dispatched = true;
    event.boundaryCrossed = true;
  } else {
    if (typeof raw.settlement !== 'string' || !SETTLEMENTS.has(raw.settlement as ActionSettlementVerdict)) return null;
    if (typeof raw.boundaryCrossed !== 'boolean' || typeof raw.dispatched !== 'boolean') return null;
    if (raw.boundaryCrossed && !raw.dispatched) return null;
    if (raw.phase !== 'settled' && raw.phase !== 'aborted' && raw.phase !== 'failed' && raw.phase !== 'finished') return null;
    event.settlement = raw.settlement as ActionSettlementVerdict;
    event.dispatched = raw.dispatched;
    event.boundaryCrossed = raw.boundaryCrossed;
  }
  return event;
}

export function createDurableActionLifecycleId(): string {
  return `ALC-${randomBytes(16).toString('hex')}`;
}

/** Secret-safe correlation for one autonomous pilot run; raw tokens never enter the WAL. */
export function durableActionLifecycleRunId(token: string): string {
  return createHash('sha256').update(token).digest('hex').slice(0, 16);
}

export function durableActionLifecycleTraceDigest(trace: readonly unknown[]): string {
  return createHash('sha256').update(JSON.stringify(trace)).digest('hex');
}

/**
 * Immutable lifecycle binding.  This digest is carried by every WAL stage so
 * recovery can distinguish a valid row with rewritten ownership fields from a
 * continuation of the same lifecycle.  Mutable target details such as the
 * escrow plan and surface are intentionally excluded because they may only be
 * learned during prepare, while authority/run identity is fixed at creation.
 */
export function durableActionLifecycleBindingDigest(input: {
  lifecycleId: string;
  dangerous: boolean;
  dryRun: boolean;
  actionKey?: string;
  tokenId?: string;
  runId?: string;
  windowId?: string;
}): string {
  return createHash('sha256').update(JSON.stringify({
    lifecycleId: input.lifecycleId,
    dangerous: input.dangerous,
    dryRun: input.dryRun,
    ...(input.actionKey !== undefined ? { actionKey: input.actionKey } : {}),
    ...(input.tokenId !== undefined ? { tokenId: input.tokenId } : {}),
    ...(input.runId !== undefined ? { runId: input.runId } : {}),
    ...(input.windowId !== undefined ? { windowId: input.windowId } : {}),
  })).digest('hex');
}

export const DURABLE_ACTION_LIFECYCLE_RECOVERY_MAX = 256;
export const DURABLE_ACTION_LIFECYCLE_RECOVERY_MAX_ISSUES = 50;

interface RecoveryAggregate {
  lifecycleId: string;
  stages: Set<DurableActionLifecycleStage>;
  firstSeq: number;
  lastSeq: number;
  eventCount: number;
  duplicateTerminal: boolean;
  inconsistent: boolean;
  actionKey?: string;
  phase?: DurableActionLifecyclePhase;
  dangerous?: boolean;
  dryRun?: boolean;
  settlement?: ActionSettlementVerdict;
  reasonCode?: string;
  runId?: string;
  surface?: string;
  planId?: string;
  windowId?: string;
  tokenId?: string;
  traceDigest?: string;
  /** Immutable authority/run binding digest, when emitted by the current writer. */
  bindingDigest?: string;
  firstAt: number;
  lastAt: number;
}

function classificationOf(item: RecoveryAggregate, incompleteHistory: boolean): DurableActionLifecycleRecoveryClass {
  if (item.duplicateTerminal) return 'duplicate-terminal';
  if (item.inconsistent) return 'incomplete-history';
  if (!item.stages.has('intent')) {
    if (item.stages.has('settlement')) return 'orphan-settlement';
    return incompleteHistory ? 'incomplete-history' : 'orphan-event';
  }
  if (!item.stages.has('boundary')) return 'aborted-or-not-dispatched';
  if (!item.stages.has('settlement')) return 'interrupted-post-boundary';
  return 'settled';
}

function recommendedActionOf(
  item: RecoveryAggregate,
  classification: DurableActionLifecycleRecoveryClass,
): DurableActionLifecycleRecommendedAction {
  if (classification === 'settled') return 'none';
  if (classification === 'aborted-or-not-dispatched') return 'verify-not-dispatched';
  if (classification === 'interrupted-post-boundary') {
    return item.dangerous === true ? 'human-review-required' : 're-perceive-same-surface';
  }
  return 'integrity-review-required';
}

/** Pure bounded reducer over already WAL-validated rows; performs no I/O or recovery actions. */
export function recoverDurableActionLifecycleEvents(
  rows: readonly DurableActionLifecycleWalRow[],
  options: { maxLifecycles?: number; incompleteHistory?: boolean } = {},
): DurableActionLifecycleRecoveryReport {
  const maxLifecycles = Math.max(1, Math.min(DURABLE_ACTION_LIFECYCLE_RECOVERY_MAX, options.maxLifecycles ?? DURABLE_ACTION_LIFECYCLE_RECOVERY_MAX));
  const incompleteHistory = options.incompleteHistory === true;
  const aggregates = new Map<string, RecoveryAggregate>();
  const integrityIssues: DurableActionLifecycleRecoveryReport['integrityIssues'] = [];
  let evicted = 0;
  const issue = (value: DurableActionLifecycleRecoveryReport['integrityIssues'][number]): void => {
    if (integrityIssues.length < DURABLE_ACTION_LIFECYCLE_RECOVERY_MAX_ISSUES) integrityIssues.push(value);
  };

  for (const row of rows) {
    const event = sanitizeDurableActionLifecycleEvent(row?.event);
    if (event === null || !Number.isSafeInteger(row?.seq) || row.seq < 0 || typeof row?.hash !== 'string' || !/^[0-9a-f]{64}$/.test(row.hash)) {
      issue({ code: 'invalid-wal-row', ...(Number.isSafeInteger(row?.seq) ? { seq: row.seq } : {}) });
      continue;
    }
    const invalidBinding = event.bindingDigest !== undefined
      && event.bindingDigest !== durableActionLifecycleBindingDigest(event);
    let item = aggregates.get(event.lifecycleId);
    if (item === undefined) {
      if (aggregates.size >= maxLifecycles) {
        const oldest = aggregates.keys().next().value as string | undefined;
        if (oldest !== undefined) aggregates.delete(oldest);
        evicted++;
      }
      item = {
        lifecycleId: event.lifecycleId,
        stages: new Set(),
        firstSeq: row.seq,
        lastSeq: row.seq,
        eventCount: 0,
        duplicateTerminal: false,
        inconsistent: false,
        firstAt: event.at,
        lastAt: event.at,
      };
      aggregates.set(event.lifecycleId, item);
    }
    if (invalidBinding) {
      item.inconsistent = true;
      issue({ code: 'invalid-binding-digest', lifecycleId: event.lifecycleId, seq: row.seq });
    }
    // Validate relationships between individually valid rows. Trace digests
    // evolve, and prepare may bind a surface/plan after the intent.
    if (item.eventCount > 0) {
      const invalidOrder = row.seq <= item.lastSeq || event.at < item.lastAt || event.stage === 'intent'
        || item.stages.has('settlement')
        || (event.stage === 'settlement' && (event.boundaryCrossed !== item.stages.has('boundary')
          || event.dispatched !== event.boundaryCrossed));
      const rebound = event.dangerous !== item.dangerous || event.dryRun !== item.dryRun
        || event.runId !== item.runId || event.actionKey !== item.actionKey
        || event.tokenId !== item.tokenId || event.windowId !== item.windowId
        || event.bindingDigest !== item.bindingDigest
        || (item.stages.has('boundary') && (event.surface !== item.surface || event.planId !== item.planId));
      if (invalidOrder || rebound) {
        item.inconsistent = true;
        issue({ code: invalidOrder ? 'invalid-stage-transition' : 'lifecycle-binding-changed',
          lifecycleId: event.lifecycleId, seq: row.seq });
      }
    }
    item.firstSeq = Math.min(item.firstSeq, row.seq);
    item.lastSeq = Math.max(item.lastSeq, row.seq);
    item.firstAt = Math.min(item.firstAt, event.at);
    item.lastAt = Math.max(item.lastAt, event.at);
    if (item.eventCount === 0) {
      item.actionKey = event.actionKey;
      item.dryRun = event.dryRun;
      item.runId = event.runId;
      item.windowId = event.windowId;
      item.tokenId = event.tokenId;
      item.bindingDigest = event.bindingDigest;
    }
    item.dangerous = item.dangerous === true || event.dangerous;
    if (!item.stages.has('boundary')) {
      item.surface = event.surface;
      item.planId = event.planId;
    }
    item.phase = event.phase;
    if (event.settlement !== undefined) item.settlement = event.settlement;
    if (event.reasonCode !== undefined) item.reasonCode = event.reasonCode;
    if (event.traceDigest !== undefined) item.traceDigest = event.traceDigest;
    if (item.stages.has(event.stage)) {
      item.inconsistent = true;
      if (event.stage === 'settlement') item.duplicateTerminal = true;
      issue({ code: event.stage === 'settlement' ? 'duplicate-terminal' : 'duplicate-stage', lifecycleId: event.lifecycleId, seq: row.seq });
      continue;
    }
    item.stages.add(event.stage);
    item.eventCount++;
  }

  if (incompleteHistory) issue({ code: 'incomplete-history' });
  const lifecycles = [...aggregates.values()].map(item => {
    const classification = classificationOf(item, incompleteHistory);
    return {
      lifecycleId: item.lifecycleId,
      classification,
      recommendedAction: recommendedActionOf(item, classification),
      ...(item.actionKey !== undefined ? { actionKey: item.actionKey } : {}),
      ...(item.phase !== undefined ? { phase: item.phase } : {}),
      ...(item.dangerous !== undefined ? { dangerous: item.dangerous } : {}),
      ...(item.dryRun !== undefined ? { dryRun: item.dryRun } : {}),
      ...(item.settlement !== undefined ? { settlement: item.settlement } : {}),
      ...(item.reasonCode !== undefined ? { reasonCode: item.reasonCode } : {}),
      ...(item.runId !== undefined ? { runId: item.runId } : {}),
      ...(item.surface !== undefined ? { surface: item.surface } : {}),
      ...(item.planId !== undefined ? { planId: item.planId } : {}),
      ...(item.windowId !== undefined ? { windowId: item.windowId } : {}),
      ...(item.tokenId !== undefined ? { tokenId: item.tokenId } : {}),
      ...(item.traceDigest !== undefined ? { traceDigest: item.traceDigest } : {}),
      ...(item.bindingDigest !== undefined ? { bindingDigest: item.bindingDigest } : {}),
      firstAt: item.firstAt,
      lastAt: item.lastAt,
      firstSeq: item.firstSeq,
      lastSeq: item.lastSeq,
      eventCount: item.eventCount,
    };
  });
  // A validly signed row can still be semantically impossible when the
  // lifecycle starts at boundary/settlement. Surface that as an integrity
  // failure so recovery gates cannot treat an orphan as a trusted history.
  for (const item of lifecycles) {
    if (item.classification === 'orphan-event' || item.classification === 'orphan-settlement') {
      issue({ code: item.classification, lifecycleId: item.lifecycleId, seq: item.firstSeq });
    }
  }
  return { ok: integrityIssues.length === 0 && evicted === 0, lifecycles, integrityIssues, evicted };
}
