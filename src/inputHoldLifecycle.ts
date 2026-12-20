// Durable input-hold leases: closed WAL schema, secret-safe correlation and a
// pure bounded recovery reducer. This module never performs physical I/O.
import { createHash, randomBytes } from 'node:crypto';

export type InputHoldEventType =
  | 'acquire-intent'
  | 'acquired'
  | 'release-intent'
  | 'released'
  | 'release-failed'
  | 'expiry-observed'
  | 'release-all-intent'
  | 'release-all-completed';

export type InputHoldLifecycleState =
  | 'idle'
  | 'acquiring'
  | 'held'
  | 'releasing'
  | 'released'
  | 'release-failed'
  | 'expiry-unverified'
  | 'acquire-unknown'
  | 'release-unknown'
  | 'orphan';

interface DurableInputHoldEventBase {
  v: 1;
  holdLifecycleId: string;
  at: number;
  holdRef?: string;
  ttlMs?: number;
  expiresAt?: number;
  reasonCode?: string;
  surface: 'host:0';
}

export type DurableInputHoldEvent =
  | (DurableInputHoldEventBase & {
      event: 'acquire-intent' | 'acquired' | 'release-intent' | 'released' | 'release-failed' | 'expiry-observed';
      kind: 'key' | 'mouse';
      targetDigest: string;
      releasedCount?: never;
    })
  | (DurableInputHoldEventBase & {
      event: 'release-all-intent';
      kind?: never;
      targetDigest?: never;
      holdRef?: never;
      ttlMs?: never;
      expiresAt?: never;
      releasedCount?: never;
      reasonCode: string;
    })
  | (DurableInputHoldEventBase & {
      event: 'release-all-completed';
      kind?: never;
      targetDigest?: never;
      holdRef?: never;
      ttlMs?: never;
      expiresAt?: never;
      releasedCount: number;
      reasonCode: string;
    });

export interface DurableInputHoldWalRow {
  seq: number;
  hash: string;
  event: DurableInputHoldEvent;
}

export type InputHoldRecoveryClass =
  | 'acquire-unknown'
  | 'held'
  | 'expiry-unverified'
  | 'release-unknown'
  | 'release-failed'
  | 'released'
  | 'orphan'
  | 'duplicate'
  | 'incomplete';

export type InputHoldRecommendedAction =
  | 'inspect-input-holds'
  | 'release-required'
  | 'human-review-required'
  | 'none'
  | 'integrity-review-required';

export interface InputHoldRecovery {
  holdLifecycleId: string;
  classification: InputHoldRecoveryClass;
  recommendedAction: InputHoldRecommendedAction;
  kind: 'key' | 'mouse';
  targetDigest: string;
  holdRef?: string;
  ttlMs?: number;
  expiresAt?: number;
  reasonCode?: string;
  surface: 'host:0';
  firstAt: number;
  lastAt: number;
  firstSeq: number;
  lastSeq: number;
  eventCount: number;
}

export interface InputHoldRecoveryReport {
  ok: boolean;
  holds: InputHoldRecovery[];
  integrityIssues: Array<{ code: string; holdLifecycleId?: string; seq?: number }>;
  evicted: number;
}

const EVENT_TYPES = new Set<InputHoldEventType>([
  'acquire-intent', 'acquired', 'release-intent', 'released', 'release-failed',
  'expiry-observed', 'release-all-intent', 'release-all-completed',
]);
const BASE_KEYS = new Set([
  'v', 'holdLifecycleId', 'event', 'at', 'kind', 'targetDigest', 'holdRef',
  'ttlMs', 'expiresAt', 'reasonCode', 'releasedCount', 'surface',
]);
const RECOVERY_MAX = 256;
const RECOVERY_MAX_ISSUES = 50;

function recordOf(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function optionalDigest(value: unknown): string | undefined | null {
  if (value === undefined) return undefined;
  return typeof value === 'string' && /^[0-9a-f]{16}$/.test(value) ? value : null;
}

function optionalReason(value: unknown): string | undefined | null {
  if (value === undefined) return undefined;
  return typeof value === 'string' && /^[a-z0-9][a-z0-9._-]{0,63}$/.test(value) ? value : null;
}

function optionalTtl(value: unknown): number | undefined | null {
  if (value === undefined) return undefined;
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 120_000
    ? value
    : null;
}

function optionalTime(value: unknown): number | undefined | null {
  if (value === undefined) return undefined;
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

/** Strict closed-schema sanitizer. Unknown keys or inconsistent stages reject the row. */
export function sanitizeDurableInputHoldEvent(value: unknown): DurableInputHoldEvent | null {
  const raw = recordOf(value);
  if (raw === null || Object.keys(raw).some(key => !BASE_KEYS.has(key))) return null;
  if (raw.v !== 1 || typeof raw.holdLifecycleId !== 'string' || !/^IHL-[0-9a-f]{32}$/.test(raw.holdLifecycleId)) return null;
  if (typeof raw.event !== 'string' || !EVENT_TYPES.has(raw.event as InputHoldEventType)) return null;
  if (typeof raw.at !== 'number' || !Number.isSafeInteger(raw.at) || raw.at < 0) return null;
  if (raw.surface !== 'host:0') return null;

  const holdRef = optionalDigest(raw.holdRef);
  const reasonCode = optionalReason(raw.reasonCode);
  const ttlMs = optionalTtl(raw.ttlMs);
  const expiresAt = optionalTime(raw.expiresAt);
  const releasedCount = raw.releasedCount === undefined
    ? undefined
    : typeof raw.releasedCount === 'number' && Number.isInteger(raw.releasedCount)
      && raw.releasedCount >= 0 && raw.releasedCount <= 8
      ? raw.releasedCount
      : null;
  if (holdRef === null || reasonCode === null || ttlMs === null || expiresAt === null || releasedCount === null) return null;

  const event = raw.event as InputHoldEventType;
  const base = {
    v: 1 as const,
    holdLifecycleId: raw.holdLifecycleId,
    at: raw.at,
    surface: 'host:0' as const,
  };

  if (event === 'release-all-intent') {
    if (reasonCode === undefined || raw.kind !== undefined || raw.targetDigest !== undefined
      || raw.holdRef !== undefined || raw.ttlMs !== undefined || raw.expiresAt !== undefined || raw.releasedCount !== undefined) return null;
    return { ...base, event, reasonCode };
  }
  if (event === 'release-all-completed') {
    if (reasonCode === undefined || releasedCount === undefined || raw.kind !== undefined || raw.targetDigest !== undefined
      || raw.holdRef !== undefined || raw.ttlMs !== undefined || raw.expiresAt !== undefined) return null;
    return { ...base, event, reasonCode, releasedCount };
  }

  if (raw.kind !== 'key' && raw.kind !== 'mouse') return null;
  if (typeof raw.targetDigest !== 'string' || !/^[0-9a-f]{16}$/.test(raw.targetDigest)) return null;
  if (event === 'acquire-intent' || event === 'acquired') {
    if (ttlMs === undefined || expiresAt === undefined || expiresAt <= raw.at || raw.releasedCount !== undefined) return null;
    if (event === 'acquire-intent' && raw.holdRef !== undefined) return null;
    if (event === 'acquired' && holdRef === undefined) return null;
  } else if (event === 'release-intent') {
    if (holdRef === undefined || raw.ttlMs !== undefined || raw.expiresAt !== undefined || raw.releasedCount !== undefined) return null;
  } else if (holdRef === undefined || reasonCode === undefined || raw.ttlMs !== undefined || raw.expiresAt !== undefined || raw.releasedCount !== undefined) {
    return null;
  }

  return {
    ...base,
    event,
    kind: raw.kind,
    targetDigest: raw.targetDigest,
    ...(holdRef !== undefined ? { holdRef } : {}),
    ...(ttlMs !== undefined ? { ttlMs } : {}),
    ...(expiresAt !== undefined ? { expiresAt } : {}),
    ...(reasonCode !== undefined ? { reasonCode } : {}),
  };
}

export function createDurableInputHoldLifecycleId(): string {
  return `IHL-${randomBytes(16).toString('hex')}`;
}

/** One-way correlation values; raw targets and lease ids never enter the WAL. */
export function durableInputHoldTargetDigest(target: string): string {
  return createHash('sha256').update(target.trim().toLowerCase()).digest('hex').slice(0, 16);
}

export function durableInputHoldRef(holdId: string): string {
  return createHash('sha256').update(holdId).digest('hex').slice(0, 16);
}

interface HoldAggregate {
  holdLifecycleId: string;
  state: InputHoldLifecycleState;
  kind: 'key' | 'mouse';
  targetDigest: string;
  holdRef?: string;
  ttlMs?: number;
  expiresAt?: number;
  reasonCode?: string;
  firstAt: number;
  lastAt: number;
  firstSeq: number;
  lastSeq: number;
  eventCount: number;
  events: Set<InputHoldEventType>;
  orphan: boolean;
  duplicate: boolean;
}

function classificationOf(item: HoldAggregate, now: number, incompleteHistory: boolean): InputHoldRecoveryClass {
  if (item.duplicate) return 'duplicate';
  if (item.orphan) return incompleteHistory ? 'incomplete' : 'orphan';
  if (item.state === 'acquiring') return 'acquire-unknown';
  if (item.state === 'held') return item.expiresAt !== undefined && now > item.expiresAt ? 'expiry-unverified' : 'held';
  if (item.state === 'releasing') return 'release-unknown';
  if (item.state === 'release-failed') return 'release-failed';
  if (item.state === 'expiry-unverified') return 'expiry-unverified';
  return 'released';
}

function recommendationOf(classification: InputHoldRecoveryClass): InputHoldRecommendedAction {
  switch (classification) {
    case 'acquire-unknown':
    case 'expiry-unverified':
    case 'release-unknown': return 'inspect-input-holds';
    case 'held': return 'release-required';
    case 'release-failed': return 'human-review-required';
    case 'released': return 'none';
    default: return 'integrity-review-required';
  }
}

function nextState(state: InputHoldLifecycleState, event: InputHoldEventType): InputHoldLifecycleState | null {
  switch (state) {
    case 'acquiring':
      return event === 'acquired' ? 'held' : null;
    case 'held':
      if (event === 'release-intent') return 'releasing';
      if (event === 'expiry-observed') return 'expiry-unverified';
      return null;
    case 'releasing':
      if (event === 'released') return 'released';
      if (event === 'release-failed') return 'release-failed';
      return null;
    case 'expiry-unverified':
    case 'release-failed':
      if (event === 'release-intent') return 'releasing';
      if (event === 'released') return 'released';
      return null;
    default:
      return null;
  }
}

/** Pure bounded reducer over validated WAL rows; performs no I/O or recovery actions. */
export function recoverDurableInputHoldEvents(
  rows: readonly DurableInputHoldWalRow[],
  options: { maxHolds?: number; incompleteHistory?: boolean; now?: number } = {},
): InputHoldRecoveryReport {
  const maxHolds = Number.isFinite(options.maxHolds)
    ? Math.max(1, Math.min(RECOVERY_MAX, Math.floor(options.maxHolds as number)))
    : RECOVERY_MAX;
  const now = Number.isSafeInteger(options.now) && (options.now as number) >= 0 ? options.now as number : 0;
  const incompleteHistory = options.incompleteHistory === true;
  const aggregates = new Map<string, HoldAggregate>();
  const integrityIssues: InputHoldRecoveryReport['integrityIssues'] = [];
  let evicted = 0;
  const issue = (value: InputHoldRecoveryReport['integrityIssues'][number]): void => {
    if (integrityIssues.length < RECOVERY_MAX_ISSUES) integrityIssues.push(value);
  };
  const ordered = [...rows].sort((a, b) => {
    const aSeq = Number.isSafeInteger(a?.seq) ? a.seq : 0;
    const bSeq = Number.isSafeInteger(b?.seq) ? b.seq : 0;
    return aSeq - bSeq;
  });
  let releaseAllIntentId: string | null = null;
  let releaseAllIntentAt: number | null = null;

  for (const row of ordered) {
    const event = sanitizeDurableInputHoldEvent(row?.event);
    if (event === null || !Number.isSafeInteger(row?.seq) || row.seq < 0 || typeof row?.hash !== 'string' || !/^[0-9a-f]{64}$/.test(row.hash)) {
      issue({ code: 'invalid-wal-row', ...(Number.isSafeInteger(row?.seq) ? { seq: row.seq } : {}) });
      continue;
    }

    if (event.event === 'release-all-intent') {
      if (releaseAllIntentId !== null) issue({ code: 'duplicate-release-all-intent', seq: row.seq });
      releaseAllIntentId = event.holdLifecycleId;
      releaseAllIntentAt = event.at;
      continue;
    }
    if (event.event === 'release-all-completed') {
      if (releaseAllIntentId === null) {
        issue({ code: 'orphan-release-all', seq: row.seq });
        continue;
      }
      if (releaseAllIntentId !== event.holdLifecycleId) {
        issue({ code: 'release-all-identity-mismatch', seq: row.seq });
        releaseAllIntentId = null;
        releaseAllIntentAt = null;
        continue;
      }
      if (releaseAllIntentAt !== null && event.at < releaseAllIntentAt) {
        issue({ code: 'timestamp-regression', holdLifecycleId: event.holdLifecycleId, seq: row.seq });
        continue;
      }
      releaseAllIntentId = null;
      releaseAllIntentAt = null;
      const candidates = [...aggregates.values()].filter(item => item.state !== 'released' && !item.orphan);
      if (event.releasedCount < candidates.length) {
        issue({ code: 'release-all-count-mismatch', seq: row.seq });
        continue;
      }
      for (const item of candidates) {
        item.state = 'released';
        item.reasonCode = event.reasonCode;
        item.lastAt = Math.max(item.lastAt, event.at);
        item.lastSeq = Math.max(item.lastSeq, row.seq);
        item.eventCount++;
        item.events.add('released');
      }
      continue;
    }

    let item = aggregates.get(event.holdLifecycleId);
    if (item === undefined) {
      if (aggregates.size >= maxHolds) {
        const oldest = aggregates.keys().next().value as string | undefined;
        if (oldest !== undefined) aggregates.delete(oldest);
        evicted++;
      }
      item = {
        holdLifecycleId: event.holdLifecycleId,
        state: event.event === 'acquire-intent' ? 'acquiring' : 'orphan',
        kind: event.kind,
        targetDigest: event.targetDigest,
        ...(event.holdRef !== undefined ? { holdRef: event.holdRef } : {}),
        ...(event.ttlMs !== undefined ? { ttlMs: event.ttlMs } : {}),
        ...(event.expiresAt !== undefined ? { expiresAt: event.expiresAt } : {}),
        ...(event.reasonCode !== undefined ? { reasonCode: event.reasonCode } : {}),
        firstAt: event.at,
        lastAt: event.at,
        firstSeq: row.seq,
        lastSeq: row.seq,
        eventCount: 1,
        events: new Set([event.event]),
        orphan: event.event !== 'acquire-intent',
        duplicate: false,
      };
      aggregates.set(event.holdLifecycleId, item);
      const created = item;
      if (created.orphan) issue({ code: 'orphan-event', holdLifecycleId: event.holdLifecycleId, seq: row.seq });
      continue;
    }

    if (event.kind !== item.kind || event.targetDigest !== item.targetDigest
      || (event.holdRef !== undefined && item.holdRef !== undefined && event.holdRef !== item.holdRef)
      || (event.ttlMs !== undefined && item.ttlMs !== undefined && event.ttlMs !== item.ttlMs)
      || (event.expiresAt !== undefined && item.expiresAt !== undefined && event.expiresAt !== item.expiresAt)) {
      issue({ code: 'identity-mismatch', holdLifecycleId: event.holdLifecycleId, seq: row.seq });
      continue;
    }
    if (event.at < item.lastAt) {
      issue({ code: 'timestamp-regression', holdLifecycleId: event.holdLifecycleId, seq: row.seq });
      continue;
    }
    const next = nextState(item.state, event.event);
    if (item.events.has(event.event) && next === null) {
      if (event.event === 'released') item.duplicate = true;
      issue({ code: event.event === 'released' ? 'duplicate-terminal' : 'duplicate-stage', holdLifecycleId: event.holdLifecycleId, seq: row.seq });
      continue;
    }
    item.firstAt = Math.min(item.firstAt, event.at);
    item.lastAt = Math.max(item.lastAt, event.at);
    item.firstSeq = Math.min(item.firstSeq, row.seq);
    item.lastSeq = Math.max(item.lastSeq, row.seq);
    item.eventCount++;
    item.events.add(event.event);
    if (event.holdRef !== undefined) item.holdRef = event.holdRef;
    if (event.ttlMs !== undefined) item.ttlMs = event.ttlMs;
    if (event.expiresAt !== undefined) item.expiresAt = event.expiresAt;
    if (event.reasonCode !== undefined) item.reasonCode = event.reasonCode;
    if (next === null) issue({ code: 'illegal-transition', holdLifecycleId: event.holdLifecycleId, seq: row.seq });
    else item.state = next;
  }

  if (incompleteHistory) issue({ code: 'incomplete-history' });
  if (releaseAllIntentId !== null) issue({ code: 'release-all-unknown' });
  const holds = [...aggregates.values()].map(item => {
    const classification = classificationOf(item, now, incompleteHistory);
    return {
      holdLifecycleId: item.holdLifecycleId,
      classification,
      recommendedAction: recommendationOf(classification),
      kind: item.kind,
      targetDigest: item.targetDigest,
      ...(item.holdRef !== undefined ? { holdRef: item.holdRef } : {}),
      ...(item.ttlMs !== undefined ? { ttlMs: item.ttlMs } : {}),
      ...(item.expiresAt !== undefined ? { expiresAt: item.expiresAt } : {}),
      ...(item.reasonCode !== undefined ? { reasonCode: item.reasonCode } : {}),
      surface: 'host:0' as const,
      firstAt: item.firstAt,
      lastAt: item.lastAt,
      firstSeq: item.firstSeq,
      lastSeq: item.lastSeq,
      eventCount: item.eventCount,
    };
  });
  return { ok: integrityIssues.length === 0 && evicted === 0, holds, integrityIssues, evicted };
}
