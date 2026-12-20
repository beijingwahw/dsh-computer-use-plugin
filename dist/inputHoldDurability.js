import { journal } from './journal.js';
import { createDurableInputHoldLifecycleId, durableInputHoldRef, durableInputHoldTargetDigest, } from './inputHoldLifecycle.js';
import { queryDurableInputHoldRecovery } from './inputHoldRecovery.js';
const MAX_REMEMBERED_LEASES = 128;
const remembered = new Map();
const rememberedByRef = new Map();
export function inputHoldLifecycleRequested(config) {
    return config?.actionSpineInputHoldLifecycle === true;
}
export function inputHoldLifecycleConfigError(config) {
    if (!inputHoldLifecycleRequested(config))
        return null;
    if (config?.actionSpineLifecycle !== true || config.actionSpineLifecycleDurable !== true) {
        return 'actionSpineInputHoldLifecycle requires actionSpineLifecycle and actionSpineLifecycleDurable';
    }
    return null;
}
function durableInputHoldReasonCode(value) {
    if (typeof value !== 'string')
        return 'explicit';
    const trimmed = value.trim();
    return /^[a-z0-9][a-z0-9._-]{0,63}$/.test(trimmed) ? trimmed : 'custom';
}
export function durableInputHoldAnchor(input) {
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
function commit(event) {
    const result = journal.appendDurableInputHold(event);
    return result.ok && result.skipped === undefined;
}
function evictOldest() {
    const oldest = remembered.keys().next().value;
    if (oldest === undefined)
        return;
    const binding = remembered.get(oldest);
    remembered.delete(oldest);
    if (binding?.holdRef !== undefined && rememberedByRef.get(binding.holdRef) === oldest) {
        rememberedByRef.delete(binding.holdRef);
    }
}
function rememberDurableInputHoldLease(holdId, binding) {
    const previous = remembered.get(holdId);
    if (previous?.holdRef !== undefined && rememberedByRef.get(previous.holdRef) === holdId) {
        rememberedByRef.delete(previous.holdRef);
    }
    if (binding.holdRef !== undefined)
        rememberedByRef.set(binding.holdRef, holdId);
    remembered.set(holdId, { ...binding, holdId });
    if (remembered.size > MAX_REMEMBERED_LEASES)
        evictOldest();
}
async function resolveDurableInputHoldLease(identifier, getInputHolds) {
    const direct = remembered.get(identifier);
    if (direct !== undefined)
        return { ok: true, binding: direct, holdId: direct.holdId };
    const refId = rememberedByRef.get(identifier);
    if (refId !== undefined) {
        const byRef = remembered.get(refId);
        if (byRef !== undefined)
            return { ok: true, binding: byRef, holdId: byRef.holdId };
    }
    const holdRef = /^[0-9a-f]{16}$/.test(identifier) ? identifier : durableInputHoldRef(identifier);
    let active;
    if (getInputHolds !== undefined) {
        try {
            const holds = await getInputHolds();
            active = holds.find(item => item.hold_id === identifier || durableInputHoldRef(item.hold_id) === identifier);
        }
        catch {
            active = undefined;
        }
    }
    const recovery = queryDurableInputHoldRecovery(undefined, { limit: 50, includeReleased: false });
    const match = recovery.holds.find(item => item.holdRef === holdRef);
    if (match === undefined)
        return { ok: false };
    const holdId = active?.hold_id ?? (identifier !== holdRef ? identifier : undefined);
    if (holdId === undefined)
        return { ok: false };
    const binding = {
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
export function prepareDurableInputHoldAcquire(kind, target, ttlMs, now) {
    const binding = {
        holdLifecycleId: createDurableInputHoldLifecycleId(),
        kind,
        targetDigest: durableInputHoldTargetDigest(target),
        ttlMs,
        expiresAt: now + ttlMs,
    };
    const event = {
        v: 1,
        holdLifecycleId: binding.holdLifecycleId,
        event: 'acquire-intent',
        at: now,
        kind,
        targetDigest: binding.targetDigest,
        ttlMs,
        expiresAt: binding.expiresAt,
        surface: 'host:0',
    };
    return commit(event) ? { ok: true, binding } : { ok: false, error: 'durable-intent-failed', binding };
}
export function completeDurableInputHoldAcquire(binding, holdId, now) {
    const holdRef = durableInputHoldRef(holdId);
    rememberDurableInputHoldLease(holdId, { ...binding, holdRef });
    const event = {
        v: 1,
        holdLifecycleId: binding.holdLifecycleId,
        event: 'acquired',
        at: now,
        kind: binding.kind,
        targetDigest: binding.targetDigest,
        holdRef,
        ttlMs: binding.ttlMs,
        expiresAt: binding.expiresAt,
        surface: 'host:0',
    };
    return commit(event) ? { ok: true, holdRef } : { ok: false, error: 'durable-acquired-failed', holdRef };
}
export async function prepareDurableInputHoldRelease(identifier, getInputHolds, now) {
    const resolved = await resolveDurableInputHoldLease(identifier, getInputHolds);
    if (!resolved.ok || resolved.binding.holdRef === undefined)
        return { ok: false, error: 'input-hold-binding-unavailable' };
    const event = {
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
export function completeDurableInputHoldRelease(binding, holdId, released, reason, now) {
    const reasonCode = durableInputHoldReasonCode(reason);
    const event = {
        v: 1,
        holdLifecycleId: binding.holdLifecycleId,
        event: released ? 'released' : 'release-failed',
        at: now,
        kind: binding.kind,
        targetDigest: binding.targetDigest,
        holdRef: binding.holdRef,
        reasonCode,
        surface: 'host:0',
    };
    if (!commit(event))
        return { ok: false, error: 'durable-release-settlement-failed' };
    if (released) {
        remembered.delete(holdId);
        if (binding.holdRef !== undefined && rememberedByRef.get(binding.holdRef) === holdId) {
            rememberedByRef.delete(binding.holdRef);
        }
        return { ok: true };
    }
    return { ok: false, error: 'release-failed' };
}
export function prepareDurableInputHoldReleaseAll(reason, now) {
    const holdLifecycleId = createDurableInputHoldLifecycleId();
    const reasonCode = durableInputHoldReasonCode(reason);
    const event = {
        v: 1,
        holdLifecycleId,
        event: 'release-all-intent',
        at: now,
        reasonCode,
        surface: 'host:0',
    };
    return commit(event) ? { ok: true, holdLifecycleId, reasonCode } : { ok: false, error: 'durable-intent-failed' };
}
export function completeDurableInputHoldReleaseAll(holdLifecycleId, releasedCount, reasonCode, now) {
    const event = {
        v: 1,
        holdLifecycleId,
        event: 'release-all-completed',
        at: now,
        reasonCode,
        releasedCount,
        surface: 'host:0',
    };
    if (!commit(event))
        return { ok: false, error: 'durable-release-all-settlement-failed' };
    remembered.clear();
    rememberedByRef.clear();
    return { ok: true };
}
export function resetDurableInputHoldLeasesForTest() {
    remembered.clear();
    rememberedByRef.clear();
}
