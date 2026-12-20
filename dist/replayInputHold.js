import { completeDurableInputHoldAcquire, completeDurableInputHoldRelease, completeDurableInputHoldReleaseAll, durableInputHoldAnchor, inputHoldLifecycleConfigError, prepareDurableInputHoldAcquire, prepareDurableInputHoldRelease, prepareDurableInputHoldReleaseAll, } from './inputHoldDurability.js';
const HOLD_WRITES = new Set(['hold_key', 'hold_mouse', 'release_hold', 'release_all_holds']);
export function replayInputHoldEnabled(config) {
    return config?.actionSpineInputHoldLifecycle === true;
}
/** Read the macro-start lease baseline before any recorded release can be aliased. */
export async function loadReplayInputHoldBaseline(config, port) {
    if (!replayInputHoldEnabled(config))
        return [];
    const error = inputHoldLifecycleConfigError(config);
    if (error !== null)
        throw new Error(error);
    return port.getInputHolds();
}
export async function executeReplayInputHold(step, config, port) {
    const a = step.args ?? {};
    const configError = inputHoldLifecycleConfigError(config);
    if (configError !== null) {
        return { ok: false, line: `FAILED: ${configError}` };
    }
    if (config.dryRun === true) {
        return { ok: true, line: 'SKIPPED (model-side dry-run) input hold' };
    }
    if (step.tool === 'hold_key' || step.tool === 'hold_mouse') {
        const kind = step.tool === 'hold_key' ? 'key' : 'mouse';
        const target = kind === 'key' ? a.key : a.button ?? 'left';
        const ttlMs = typeof a.ttl_ms === 'number' ? a.ttl_ms : 30000;
        if ((kind === 'key' && (typeof target !== 'string' || target.trim() === '' || target.length > 64))
            || (kind === 'mouse' && target !== 'left' && target !== 'right' && target !== 'middle')
            || !Number.isInteger(ttlMs) || ttlMs < 1 || ttlMs > 120000) {
            return { ok: false, line: 'FAILED: invalid input-hold acquisition arguments' };
        }
        const now = Date.now();
        const prepared = prepareDurableInputHoldAcquire(kind, target, ttlMs, now);
        if (!prepared.ok) {
            return {
                ok: false,
                line: 'FAILED: durable-input-hold-intent-failed',
                inputHold: durableInputHoldAnchor({
                    holdLifecycleId: prepared.binding.holdLifecycleId, kind, state: 'idle',
                    disposition: 'none', reasonCode: 'durable-intent-failed',
                }).input_hold,
            };
        }
        let value;
        try {
            value = kind === 'key'
                ? await port.holdKey(target, ttlMs)
                : await port.holdMouse(target, ttlMs);
        }
        catch {
            return {
                ok: false,
                line: 'FAILED: physical-input-hold-state-unknown',
                inputHold: durableInputHoldAnchor({
                    holdLifecycleId: prepared.binding.holdLifecycleId, kind, state: 'acquire-unknown',
                    ttlMs, expiresAt: prepared.binding.expiresAt, disposition: 'inspect-input-holds', reasonCode: 'acquire-unknown',
                }).input_hold,
            };
        }
        if (!value.held || typeof value.hold_id !== 'string' || value.hold_id === '') {
            return {
                ok: false,
                line: 'FAILED: physical-input-hold-state-unknown',
                inputHold: durableInputHoldAnchor({
                    holdLifecycleId: prepared.binding.holdLifecycleId, kind, state: 'acquire-unknown',
                    ttlMs, expiresAt: prepared.binding.expiresAt, disposition: 'inspect-input-holds', reasonCode: 'acquire-unknown',
                }).input_hold,
            };
        }
        const completed = completeDurableInputHoldAcquire(prepared.binding, value.hold_id, Date.now());
        if (!completed.ok) {
            return {
                ok: false,
                line: 'FAILED: physical-input-hold-state-unknown',
                createdHoldId: value.hold_id,
                inputHold: durableInputHoldAnchor({
                    holdLifecycleId: prepared.binding.holdLifecycleId, holdRef: completed.holdRef, kind, state: 'acquire-unknown',
                    ttlMs, expiresAt: prepared.binding.expiresAt, disposition: 'inspect-input-holds', reasonCode: 'durable-acquired-failed',
                }).input_hold,
            };
        }
        return {
            ok: true,
            line: `held ${kind} lease ${completed.holdRef}`,
            createdHoldId: value.hold_id,
            inputHold: durableInputHoldAnchor({
                holdLifecycleId: prepared.binding.holdLifecycleId, holdRef: completed.holdRef, kind, state: 'held',
                ttlMs, expiresAt: prepared.binding.expiresAt, disposition: 'release-required',
            }).input_hold,
        };
    }
    if (step.tool === 'release_hold') {
        const identifier = a.hold_id;
        if (typeof identifier !== 'string' || identifier.trim() === '' || identifier.length > 128) {
            return { ok: false, line: 'FAILED: invalid input-hold release identity' };
        }
        const prepared = await prepareDurableInputHoldRelease(identifier, () => port.getInputHolds(), Date.now());
        if (!prepared.ok) {
            return { ok: false, line: `FAILED: ${prepared.error}` };
        }
        let value;
        try {
            value = await port.releaseHold(prepared.holdId);
        }
        catch {
            return {
                ok: false,
                line: 'FAILED: physical-input-release-state-unknown',
                inputHold: durableInputHoldAnchor({
                    holdLifecycleId: prepared.binding.holdLifecycleId, holdRef: prepared.binding.holdRef,
                    kind: prepared.binding.kind, state: 'release-unknown', disposition: 'inspect-input-holds', reasonCode: 'release-unknown',
                }).input_hold,
            };
        }
        const completed = completeDurableInputHoldRelease(prepared.binding, prepared.holdId, value.released === true, value.reason ?? 'explicit', Date.now());
        if (!completed.ok || !value.released) {
            const state = completed.error === 'release-failed' ? 'release-failed' : 'release-unknown';
            return {
                ok: false,
                line: `FAILED: input-hold-release-${state}`,
                inputHold: durableInputHoldAnchor({
                    holdLifecycleId: prepared.binding.holdLifecycleId, holdRef: prepared.binding.holdRef,
                    kind: prepared.binding.kind, state, disposition: state === 'release-failed' ? 'human-review-required' : 'inspect-input-holds',
                    reasonCode: state,
                }).input_hold,
            };
        }
        return {
            ok: true,
            line: `released input lease ${prepared.binding.holdRef}`,
            releasedHoldId: prepared.holdId,
            inputHold: durableInputHoldAnchor({
                holdLifecycleId: prepared.binding.holdLifecycleId, holdRef: prepared.binding.holdRef,
                kind: prepared.binding.kind, state: 'released', disposition: 'none', reasonCode: 'released',
            }).input_hold,
        };
    }
    const reason = typeof a.reason === 'string' && a.reason.trim() !== '' ? a.reason : 'explicit';
    if (reason.length > 64)
        return { ok: false, line: 'FAILED: invalid input-hold release-all reason' };
    const prepared = prepareDurableInputHoldReleaseAll(reason, Date.now());
    if (!prepared.ok)
        return { ok: false, line: 'FAILED: durable-input-hold-release-all-intent-failed' };
    let value;
    try {
        value = await port.releaseAllHolds(reason);
    }
    catch {
        return {
            ok: false,
            line: 'FAILED: physical-input-release-all-state-unknown',
            inputHold: durableInputHoldAnchor({
                holdLifecycleId: prepared.holdLifecycleId, state: 'release-all-unknown',
                disposition: 'inspect-input-holds', reasonCode: 'release-all-unknown',
            }).input_hold,
        };
    }
    const completed = completeDurableInputHoldReleaseAll(prepared.holdLifecycleId, typeof value.released === 'number' ? value.released : -1, prepared.reasonCode, Date.now());
    if (!completed.ok) {
        return {
            ok: false,
            line: 'FAILED: durable-input-hold-release-all-settlement-failed',
            inputHold: durableInputHoldAnchor({
                holdLifecycleId: prepared.holdLifecycleId, state: 'release-all-unknown',
                disposition: 'inspect-input-holds', reasonCode: 'release-all-unknown',
            }).input_hold,
        };
    }
    return {
        ok: true,
        line: `released all input leases (${value.released})`,
        releasedAllHolds: true,
        inputHold: durableInputHoldAnchor({
            holdLifecycleId: prepared.holdLifecycleId, state: 'released', disposition: 'none', reasonCode: prepared.reasonCode,
        }).input_hold,
    };
}
export async function cleanupReplayInputHolds(holdIds, config, port) {
    const results = [];
    for (const holdId of holdIds) {
        if (!replayInputHoldEnabled(config)) {
            try {
                const released = await port.releaseHold(holdId);
                results.push({ holdId, ok: released.released === true });
            }
            catch {
                results.push({ holdId, ok: false });
            }
            continue;
        }
        const receipt = await executeReplayInputHold({ tool: 'release_hold', args: { hold_id: holdId } }, config, port);
        results.push({ holdId, ok: receipt.ok });
    }
    return results;
}
export function isReplayInputHoldWrite(tool) {
    return HOLD_WRITES.has(tool);
}
/** Macro-local correlation from recorded lease identities to newly created service leases. */
export class ReplayInputHoldTracker {
    created = [];
    released = new Set();
    preexisting = new Set();
    aliases = new Map();
    anchorByHold = new Map();
    constructor(preexisting = []) {
        this.reset(preexisting);
    }
    reset(preexisting = []) {
        this.created.length = 0;
        this.released.clear();
        this.preexisting.clear();
        for (const holdId of preexisting) {
            if (typeof holdId === 'string' && holdId !== '')
                this.preexisting.add(holdId);
        }
        this.aliases.clear();
        this.anchorByHold.clear();
    }
    record(receipt) {
        if (receipt.createdHoldId !== undefined) {
            this.preexisting.delete(receipt.createdHoldId);
            this.created.push(receipt.createdHoldId);
            if (receipt.inputHold !== undefined)
                this.anchorByHold.set(receipt.createdHoldId, receipt.inputHold);
        }
        if (receipt.releasedHoldId !== undefined) {
            this.released.add(receipt.releasedHoldId);
            this.anchorByHold.delete(receipt.releasedHoldId);
        }
        if (receipt.releasedAllHolds === true) {
            this.released.clear();
            this.aliases.clear();
            this.anchorByHold.clear();
            for (const holdId of this.created)
                this.released.add(holdId);
        }
    }
    resolve(identifier) {
        const alias = this.aliases.get(identifier);
        if (alias !== undefined)
            return alias;
        if (this.created.includes(identifier) || this.preexisting.has(identifier))
            return identifier;
        const open = this.created.filter(holdId => !this.released.has(holdId));
        if (open.length === 1) {
            this.aliases.set(identifier, open[0]);
            return open[0];
        }
        return identifier;
    }
    holdIds() {
        return this.created.filter(holdId => !this.released.has(holdId));
    }
    anchors() {
        return this.holdIds()
            .map(holdId => this.anchorByHold.get(holdId))
            .filter((anchor) => anchor !== undefined);
    }
}
