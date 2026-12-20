// Shared opt-in durability orchestration for physical input-hold leases.
// Pure correlation and WAL helpers only; callers remain responsible for physical I/O.
import type { ActiveInputHold } from './physicalExecution/contracts';
import { journal } from './journal';
import {
  createDurableInputHoldLifecycleId,
  durableInputHoldRef,
  durableInputHoldTargetDigest,
  type DurableInputHoldEvent,
  type InputHoldLifecycleState,
  type InputHoldRecovery,
  type InputHoldRecommendedAction,
} from './inputHoldLifecycle';
import { queryDurableInputHoldRecovery } from './inputHoldRecovery';

export interface InputHoldLifecycleConfig {
  actionSpineInputHoldLifecycle?: boolean;
  actionSpineLifecycle?: boolean;
  actionSpineLifecycleDurable?: boolean;
}

export interface DurableInputHoldBinding {
  holdLifecycleId: string;
  kind: 'key' | 'mouse';
  targetDigest: string;
  holdRef?: string;
  ttlMs?: number;
  expiresAt?: number;
}

export interface DurableInputHoldAnchorInput {
  holdLifecycleId: string;
  holdRef?: string;
  kind?: 'key' | 'mouse';
  state: InputHoldLifecycleState | 'release-all-unknown';
  ttlMs?: number;
  expiresAt?: number;
  disposition: InputHoldRecommendedAction;
  reasonCode?: string;
}

const MAX_REMEMBERED_LEASES = 128;
const remembered = new Map<string, DurableInputHoldBinding & { holdId: string }>();
const rememberedByRef = new Map<string, string>();

export function inputHoldLifecycleRequested(config?: InputHoldLifecycleConfig): boolean {
  return config?.actionSpineInputHoldLifecycle === true;
}

export function inputHoldLifecycleConfigError(config?: InputHoldLifecycleConfig): string | null {
  if (!inputHoldLifecycleRequested(config)) return null;
  if (config?.actionSpineLifecycle !== true || config.actionSpineLifecycleDurable !== true) {
    return 'actionSpineInputHoldLifecycle requires actionSpineLifecycle and actionSpineLifecycleDurable';
  }
  return null;
}

function durableInputHoldReasonCode(value: unknown): string {
  if (typeof value !== 'string') return 'explicit';
  const trimmed = value.trim();
  return /^[a-z0-9][a-z0-9._-]{0,63}$/.test(trimmed) ? trimmed : 'custom';
}

export function durableInputHoldAnchor(input: DurableInputHoldAnchorInput): Record<string, unknown> {
  return {
    input_hold: {
      lifecycle_id: input.holdLifecycleId,
      ...(input.holdRef !== undefined ? { hold_ref: input.holdRef } : {}),
      ...(input.kind !== undefined ? { kind: input.kind } : {}),
      state: input.state,
      ...(input.ttlMs !== undefined ? { ttl_ms: input.ttlMs } : {}),
      ...(input.expiresAt !== undefined ? { expires_at: input.expiresAt } : {}),
      disposition: input.disposition,
      ...(input.reasonCode !== undefined ? { reason_code: input.reasonCode } : {}),
    },
  };
}

function commit(event: DurableInputHoldEvent): boolean {
  const result = journal.appendDurableInputHold(event);
  return result.ok && result.skipped === undefined;
}

function evictOldest(): void {
  const oldest = remembered.keys().next().value as string | undefined;
  if (oldest === undefined) return;
  const binding = remembered.get(oldest);
  remembered.delete(oldest);
  if (binding?.holdRef !== undefined && rememberedByRef.get(binding.holdRef) === oldest) {
    rememberedByRef.delete(binding.holdRef);
  }
}

function rememberDurableInputHoldLease(holdId: string, binding: DurableInputHoldBinding): void {
  const previous = remembered.get(holdId);
  if (previous?.holdRef !== undefined && rememberedByRef.get(previous.holdRef) === holdId) {
    rememberedByRef.delete(previous.holdRef);
  }
  if (binding.holdRef !== undefined) rememberedByRef.set(binding.holdRef, holdId);
  remembered.set(holdId, { ...binding, holdId });
  if (remembered.size > MAX_REMEMBERED_LEASES) evictOldest();
}

async function resolveDurableInputHoldLease(
  identifier: string,
  getInputHolds?: () => Promise<ActiveInputHold[]>,
): Promise<{ ok: true; binding: DurableInputHoldBinding; holdId: string } | { ok: false }> {
  const direct = remembered.get(identifier);
  if (direct !== undefined) return { ok: true, binding: direct, holdId: direct.holdId };
  const refId = rememberedByRef.get(identifier);
  if (refId !== undefined) {
    const byRef = remembered.get(refId);
    if (byRef !== undefined) return { ok: true, binding: byRef, holdId: byRef.holdId };
  }

  const holdRef = /^[0-9a-f]{16}$/.test(identifier) ? identifier : durableInputHoldRef(identifier);
  let active: ActiveInputHold | undefined;
  if (getInputHolds !== undefined) {
    try {
      const holds = await getInputHolds();
      active = holds.find(item => item.hold_id === identifier || durableInputHoldRef(item.hold_id) === identifier);
    } catch {
      active = undefined;
    }
  }
  const recovery = queryDurableInputHoldRecovery(undefined, { limit: 50, includeReleased: false });
  const match: InputHoldRecovery | undefined = recovery.holds.find(item => item.holdRef === holdRef);
  if (match === undefined) return { ok: false };
  const holdId = active?.hold_id ?? (identifier !== holdRef ? identifier : undefined);
  if (holdId === undefined) return { ok: false };
  const binding: DurableInputHoldBinding = {
    holdLifecycleId: match.holdLifecycleId,
    kind: match.kind,
    targetDigest: match.targetDigest,
    holdRef: match.holdRef,
    ...(match.ttlMs !== undefined ? { ttlMs: match.ttlMs } : {}),
    ...(match.expiresAt !== undefined ? { expiresAt: match.expiresAt } : {}),
  };
  rememberDurableInputHoldLease(holdId, binding);
  return { ok: true, binding, holdId };
}

export function prepareDurableInputHoldAcquire(
  kind: 'key' | 'mouse',
  target: string,
  ttlMs: number,
  now: number,
): { ok: true; binding: DurableInputHoldBinding } | { ok: false; error: 'durable-intent-failed'; binding: DurableInputHoldBinding } {
  const binding: DurableInputHoldBinding = {
    holdLifecycleId: createDurableInputHoldLifecycleId(),
    kind,
    targetDigest: durableInputHoldTargetDigest(target),
    ttlMs,
    expiresAt: now + ttlMs,
  };
  const event: DurableInputHoldEvent = {
    v: 1,
    holdLifecycleId: binding.holdLifecycleId,
    event: 'acquire-intent',
    at: now,
    kind,
    targetDigest: binding.targetDigest,
    ttlMs,
    expiresAt: binding.expiresAt as number,
    surface: 'host:0',
  };
  return commit(event) ? { ok: true, binding } : { ok: false, error: 'durable-intent-failed', binding };
}

export function completeDurableInputHoldAcquire(
  binding: DurableInputHoldBinding,
  holdId: string,
  now: number,
): { ok: true; holdRef: string } | { ok: false; error: 'durable-acquired-failed'; holdRef: string } {
  const holdRef = durableInputHoldRef(holdId);
  rememberDurableInputHoldLease(holdId, { ...binding, holdRef });
  const event: DurableInputHoldEvent = {
    v: 1,
    holdLifecycleId: binding.holdLifecycleId,
    event: 'acquired',
    at: now,
    kind: binding.kind,
    targetDigest: binding.targetDigest,
    holdRef,
    ttlMs: binding.ttlMs as number,
    expiresAt: binding.expiresAt as number,
    surface: 'host:0',
  };
  return commit(event) ? { ok: true, holdRef } : { ok: false, error: 'durable-acquired-failed', holdRef };
}

export async function prepareDurableInputHoldRelease(
  identifier: string,
  getInputHolds: (() => Promise<ActiveInputHold[]>) | undefined,
  now: number,
): Promise<{ ok: true; binding: DurableInputHoldBinding; holdId: string } | { ok: false; error: 'input-hold-binding-unavailable' | 'durable-intent-failed' }> {
  const resolved = await resolveDurableInputHoldLease(identifier, getInputHolds);
  if (!resolved.ok || resolved.binding.holdRef === undefined) return { ok: false, error: 'input-hold-binding-unavailable' };
  const event: DurableInputHoldEvent = {
    v: 1,
    holdLifecycleId: resolved.binding.holdLifecycleId,
    event: 'release-intent',
    at: now,
    kind: resolved.binding.kind,
    targetDigest: resolved.binding.targetDigest,
    holdRef: resolved.binding.holdRef,
    surface: 'host:0',
  };
  return commit(event) ? resolved : { ok: false, error: 'durable-intent-failed' };
}

export function completeDurableInputHoldRelease(
  binding: DurableInputHoldBinding,
  holdId: string,
  released: boolean,
  reason: unknown,
  now: number,
): { ok: boolean; error?: 'release-failed' | 'durable-release-settlement-failed' } {
  const reasonCode = durableInputHoldReasonCode(reason);
  const event: DurableInputHoldEvent = {
    v: 1,
    holdLifecycleId: binding.holdLifecycleId,
    event: released ? 'released' : 'release-failed',
    at: now,
    kind: binding.kind,
    targetDigest: binding.targetDigest,
    holdRef: binding.holdRef as string,
    reasonCode,
    surface: 'host:0',
  };
  if (!commit(event)) return { ok: false, error: 'durable-release-settlement-failed' };
  if (released) {
    remembered.delete(holdId);
    if (binding.holdRef !== undefined && rememberedByRef.get(binding.holdRef) === holdId) {
      rememberedByRef.delete(binding.holdRef);
    }
    return { ok: true };
  }
  return { ok: false, error: 'release-failed' };
}

export function prepareDurableInputHoldReleaseAll(
  reason: unknown,
  now: number,
): { ok: true; holdLifecycleId: string; reasonCode: string } | { ok: false; error: 'durable-intent-failed' } {
  const holdLifecycleId = createDurableInputHoldLifecycleId();
  const reasonCode = durableInputHoldReasonCode(reason);
  const event: DurableInputHoldEvent = {
    v: 1,
    holdLifecycleId,
    event: 'release-all-intent',
    at: now,
    reasonCode,
    surface: 'host:0',
  };
  return commit(event) ? { ok: true, holdLifecycleId, reasonCode } : { ok: false, error: 'durable-intent-failed' };
}

export function completeDurableInputHoldReleaseAll(
  holdLifecycleId: string,
  releasedCount: number,
  reasonCode: string,
  now: number,
): { ok: boolean; error?: 'durable-release-all-settlement-failed' } {
  const event: DurableInputHoldEvent = {
    v: 1,
    holdLifecycleId,
    event: 'release-all-completed',
    at: now,
    reasonCode,
    releasedCount,
    surface: 'host:0',
  };
  if (!commit(event)) return { ok: false, error: 'durable-release-all-settlement-failed' };
  remembered.clear();
  rememberedByRef.clear();
  return { ok: true };
}

export function resetDurableInputHoldLeasesForTest(): void {
  remembered.clear();
  rememberedByRef.clear();
}
