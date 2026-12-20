import { defineTool } from '@deepseek-ai/dsh-tools';
import { system } from '../system.js';
import { toolErr, toolOk, toolOkNoAction } from '../toolResult.js';
import { assertActionAllowed } from './actionGate.js';
import { completeDurableInputHoldAcquire, completeDurableInputHoldRelease, completeDurableInputHoldReleaseAll, durableInputHoldAnchor, inputHoldLifecycleConfigError, inputHoldLifecycleRequested, prepareDurableInputHoldAcquire, prepareDurableInputHoldRelease, prepareDurableInputHoldReleaseAll, } from '../inputHoldDurability.js';
const HOLD_TTL_SCHEMA = {
    type: 'integer',
    description: 'Lease lifetime in milliseconds. The physical hold is released automatically at expiry (1–120000).',
};
function onlyKeys(args, allowed) {
    const extra = Object.keys(args).find(key => !allowed.includes(key));
    return extra === undefined ? null : extra;
}
function boundedText(value, maxLength) {
    return typeof value === 'string' && value.trim().length > 0 && value.length <= maxLength;
}
function boundedTtl(value) {
    return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 120000;
}
function denied(gate, action) {
    return toolErr(action, `Input-hold safety gate rejected this action (${gate.reason ?? 'unknown'}).`, 'Do not retry the same input-hold operation. Inspect active leases with input_holds or release them explicitly.');
}
function gate(kind, args, config) {
    const decision = assertActionAllowed(kind, args, config);
    return decision.allowed ? null : denied(decision, kind);
}
async function attempt(action, invoke, nextStep) {
    try {
        return invoke().then(value => toolOk(action, value, nextStep));
    }
    catch (error) {
        return toolErr(action, error?.message ?? String(error), nextStep);
    }
}
function durableConfigFailure(action, config) {
    if (!inputHoldLifecycleRequested(config))
        return null;
    const error = inputHoldLifecycleConfigError(config);
    return error === null ? null : toolErr(action, error, 'Enable actionSpineLifecycle and actionSpineLifecycleDurable with a configured journal path, or disable durable input holds.');
}
function holdUnknown(action, binding, result) {
    return toolErr(action, 'physical-input-hold-state-unknown', 'Do not retry acquisition. Inspect input_holds/input_hold_audit and release the lease explicitly if present; TTL remains the fallback.', { ...(result ?? {}), ...durableInputHoldAnchor({
            holdLifecycleId: binding.holdLifecycleId,
            kind: binding.kind,
            state: 'acquire-unknown',
            ...(binding.ttlMs !== undefined ? { ttlMs: binding.ttlMs } : {}),
            ...(binding.expiresAt !== undefined ? { expiresAt: binding.expiresAt } : {}),
            disposition: 'inspect-input-holds',
            reasonCode: 'acquire-unknown',
        }) });
}
async function durableAcquire(action, kind, target, ttlMs, invoke, nextStep, config) {
    const configFailure = durableConfigFailure(action, config);
    if (configFailure !== null)
        return configFailure;
    if (!inputHoldLifecycleRequested(config) || config?.dryRun === true) {
        return attempt(action, invoke, nextStep);
    }
    const now = Date.now();
    const prepared = prepareDurableInputHoldAcquire(kind, target, ttlMs, now);
    if (!prepared.ok) {
        return toolErr(action, 'durable-input-hold-intent-failed', 'No physical input hold was attempted. Configure a writable durable journal before retrying.', prepared.binding
            ? durableInputHoldAnchor({ holdLifecycleId: prepared.binding.holdLifecycleId, kind, state: 'idle', disposition: 'none', reasonCode: 'durable-intent-failed' })
            : {});
    }
    let value;
    try {
        value = await invoke();
    }
    catch {
        return holdUnknown(action, prepared.binding);
    }
    if (value.held !== true || typeof value.hold_id !== 'string' || value.hold_id === '') {
        return holdUnknown(action, prepared.binding, value);
    }
    const completed = completeDurableInputHoldAcquire(prepared.binding, value.hold_id, Date.now());
    if (!completed.ok)
        return holdUnknown(action, prepared.binding, value);
    return toolOk(action, {
        ...value,
        ...durableInputHoldAnchor({
            holdLifecycleId: prepared.binding.holdLifecycleId,
            holdRef: completed.holdRef,
            kind,
            state: 'held',
            ttlMs,
            expiresAt: prepared.binding.expiresAt,
            disposition: 'release-required',
        }),
    }, nextStep);
}
async function durableRelease(identifier, invoke, nextStep, config) {
    const configFailure = durableConfigFailure('release_hold', config);
    if (configFailure !== null)
        return configFailure;
    if (!inputHoldLifecycleRequested(config) || config?.dryRun === true) {
        return attempt('release_hold', () => invoke(identifier), nextStep);
    }
    const prepared = await prepareDurableInputHoldRelease(identifier, () => system.getInputHolds(), Date.now());
    if (!prepared.ok) {
        return toolErr('release_hold', prepared.error, 'No physical release was attempted. Inspect durable input-hold recovery and active leases before retrying.');
    }
    let value;
    try {
        value = await invoke(prepared.holdId);
    }
    catch {
        return toolErr('release_hold', 'physical-input-release-state-unknown', 'Do not assume the lease was released. Inspect input_holds/input_hold_audit and retry only after verification.', durableInputHoldAnchor({
            holdLifecycleId: prepared.binding.holdLifecycleId,
            holdRef: prepared.binding.holdRef,
            kind: prepared.binding.kind,
            state: 'release-unknown',
            disposition: 'inspect-input-holds',
            reasonCode: 'release-unknown',
        }));
    }
    const completed = completeDurableInputHoldRelease(prepared.binding, prepared.holdId, value.released === true, value.reason ?? 'explicit', Date.now());
    if (!completed.ok || value.released !== true) {
        const state = completed.error === 'release-failed' ? 'release-failed' : 'release-unknown';
        return toolErr('release_hold', completed.error ?? 'input-hold-release-failed', 'The input lease is not confirmed released. Inspect input_holds/input_hold_audit and release or review it manually.', { ...value, ...durableInputHoldAnchor({
                holdLifecycleId: prepared.binding.holdLifecycleId,
                holdRef: prepared.binding.holdRef,
                kind: prepared.binding.kind,
                state,
                disposition: state === 'release-failed' ? 'human-review-required' : 'inspect-input-holds',
                reasonCode: state,
            }) });
    }
    return toolOk('release_hold', {
        ...value,
        ...durableInputHoldAnchor({
            holdLifecycleId: prepared.binding.holdLifecycleId,
            holdRef: prepared.binding.holdRef,
            kind: prepared.binding.kind,
            state: 'released',
            disposition: 'none',
            reasonCode: 'released',
        }),
    }, nextStep);
}
async function durableReleaseAll(reason, invoke, nextStep, config) {
    const configFailure = durableConfigFailure('release_all_holds', config);
    if (configFailure !== null)
        return configFailure;
    if (!inputHoldLifecycleRequested(config) || config?.dryRun === true) {
        return attempt('release_all_holds', () => invoke(reason), nextStep);
    }
    const prepared = prepareDurableInputHoldReleaseAll(reason, Date.now());
    if (!prepared.ok) {
        return toolErr('release_all_holds', 'durable-input-hold-release-all-intent-failed', 'No physical release was attempted. Configure a writable durable journal before retrying.');
    }
    let value;
    try {
        value = await invoke(reason);
    }
    catch {
        return toolErr('release_all_holds', 'physical-input-release-all-state-unknown', 'Do not assume all leases were released. Inspect input_holds/input_hold_audit and retry only after verification.', durableInputHoldAnchor({
            holdLifecycleId: prepared.holdLifecycleId,
            state: 'release-all-unknown',
            disposition: 'inspect-input-holds',
            reasonCode: 'release-all-unknown',
        }));
    }
    const completed = completeDurableInputHoldReleaseAll(prepared.holdLifecycleId, typeof value.released === 'number' ? value.released : -1, prepared.reasonCode, Date.now());
    if (!completed.ok) {
        return toolErr('release_all_holds', 'durable-input-hold-release-all-settlement-failed', 'Physical release-all returned, but its durable terminal receipt is missing. Inspect recovery before trusting closure.', { ...value, ...durableInputHoldAnchor({
                holdLifecycleId: prepared.holdLifecycleId,
                state: 'release-all-unknown',
                disposition: 'inspect-input-holds',
                reasonCode: 'release-all-unknown',
            }) });
    }
    return toolOk('release_all_holds', {
        ...value,
        ...durableInputHoldAnchor({
            holdLifecycleId: prepared.holdLifecycleId,
            state: 'released',
            disposition: 'none',
            reasonCode: prepared.reasonCode,
        }),
    }, nextStep);
}
export function createHoldKeyTool(config) {
    return defineTool({
        name: 'hold_key',
        description: 'Holds one host keyboard key down across subsequent actions until release_hold, release_all_holds, or TTL expiry. ' +
            'Unlike an atomic hotkey, the key is not released after this call. Returns an opaque hold_id that must be used to release it.',
        parameters: {
            key: {
                type: 'string', required: true,
                description: 'Host key to hold (1–64 characters), for example alt, shift, or ctrl. Host-only; per-surface holds are unsupported.',
            },
            ttl_ms: HOLD_TTL_SCHEMA,
        },
        output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
        async execute(args) {
            const extra = onlyKeys(args, ['key', 'ttl_ms']);
            if (extra !== null)
                return toolErr('hold_key', `Unsupported input-hold parameter: ${extra}.`, 'Remove the parameter; input holds are host-only.');
            if (!boundedText(args.key, 64))
                return toolErr('hold_key', 'key must be a non-empty string of at most 64 characters.', 'Retry with one valid host key.');
            if (args.ttl_ms !== undefined && !boundedTtl(args.ttl_ms))
                return toolErr('hold_key', 'ttl_ms must be an integer from 1 through 120000.', 'Retry with a bounded integer TTL.');
            const rejected = gate('hold_key', args, config);
            if (rejected !== null)
                return rejected;
            return durableAcquire('hold_key', 'key', args.key, args.ttl_ms ?? 30000, () => system.holdKey(args.key, args.ttl_ms ?? 30000, undefined, config?.dryRun === true), 'Use the returned hold_id with release_hold when finished. Later hotkeys include this held key in safety checks.', config);
        },
    });
}
export function createHoldMouseTool(config) {
    return defineTool({
        name: 'hold_mouse',
        description: 'Holds one host mouse button down across subsequent actions until release_hold, release_all_holds, or TTL expiry. ' +
            'Returns an opaque hold_id; it does not perform an atomic click.',
        parameters: {
            button: {
                type: 'string', enum: ['left', 'right', 'middle'],
                description: 'Host mouse button to hold. Defaults to left.',
            },
            ttl_ms: HOLD_TTL_SCHEMA,
        },
        output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
        async execute(args) {
            const extra = onlyKeys(args, ['button', 'ttl_ms']);
            if (extra !== null)
                return toolErr('hold_mouse', `Unsupported input-hold parameter: ${extra}.`, 'Remove the parameter; input holds are host-only.');
            const button = args.button ?? 'left';
            if (button !== 'left' && button !== 'right' && button !== 'middle') {
                return toolErr('hold_mouse', 'button must be left, right, or middle.', 'Retry with a supported mouse button.');
            }
            if (args.ttl_ms !== undefined && !boundedTtl(args.ttl_ms))
                return toolErr('hold_mouse', 'ttl_ms must be an integer from 1 through 120000.', 'Retry with a bounded integer TTL.');
            const rejected = gate('hold_mouse', args, config);
            if (rejected !== null)
                return rejected;
            return durableAcquire('hold_mouse', 'mouse', button, args.ttl_ms ?? 30000, () => system.holdMouse(button, args.ttl_ms ?? 30000, undefined, config?.dryRun === true), 'Use the returned hold_id with release_hold when finished, or call release_all_holds to clear every active lease.', config);
        },
    });
}
export function createReleaseHoldTool(config) {
    return defineTool({
        name: 'release_hold',
        description: 'Releases one active host input hold using the opaque hold_id returned by hold_key or hold_mouse. ' +
            'Unknown or already-consumed lease IDs never trigger another physical release.',
        parameters: {
            hold_id: {
                type: 'string', required: true,
                description: 'Opaque lease identity (1–128 characters) returned by hold_key or hold_mouse.',
            },
        },
        output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
        async execute(args) {
            const extra = onlyKeys(args, ['hold_id']);
            if (extra !== null)
                return toolErr('release_hold', `Unsupported input-hold parameter: ${extra}.`, 'Retry with only hold_id.');
            if (!boundedText(args.hold_id, 128))
                return toolErr('release_hold', 'hold_id must be a non-empty string of at most 128 characters.', 'Use the hold_id returned by the original hold call.');
            const rejected = gate('release_hold', args, config);
            if (rejected !== null)
                return rejected;
            return durableRelease(args.hold_id, holdId => system.releaseHold(holdId, undefined, config?.dryRun === true), 'Call input_holds to verify that no unintended keys or mouse buttons remain held.', config);
        },
    });
}
export function createReleaseAllHoldsTool(config) {
    return defineTool({
        name: 'release_all_holds',
        description: 'Releases every active host input hold. Use at workflow completion, cancellation, or error recovery.',
        parameters: {
            reason: {
                type: 'string',
                description: 'Short audit reason for the release (1–64 characters). Defaults to explicit.',
            },
        },
        output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
        async execute(args) {
            const extra = onlyKeys(args, ['reason']);
            if (extra !== null)
                return toolErr('release_all_holds', `Unsupported input-hold parameter: ${extra}.`, 'Retry with only reason.');
            if (args.reason !== undefined && !boundedText(args.reason, 64))
                return toolErr('release_all_holds', 'reason must be a non-empty string of at most 64 characters.', 'Retry with a bounded audit reason.');
            const rejected = gate('release_all_holds', args, config);
            if (rejected !== null)
                return rejected;
            return durableReleaseAll(args.reason ?? 'explicit', reason => system.releaseAllHolds(reason, undefined, config?.dryRun === true), 'Call input_holds to confirm the host has no remaining held keys or mouse buttons.', config);
        },
    });
}
export function createInputHoldsTool() {
    return defineTool({
        name: 'input_holds',
        description: 'Lists active host input holds with opaque lease IDs, targets, TTLs, and remaining milliseconds. Read-only.',
        parameters: {},
        output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
        async execute(args) {
            if (Object.keys(args).length > 0)
                return toolErr('input_holds', 'input_holds accepts no parameters.', 'Retry with an empty argument object.');
            try {
                return toolOkNoAction({ holds: await system.getInputHolds() }, 'Release any unintended lease with release_hold, or clear all leases with release_all_holds.');
            }
            catch (error) {
                return toolErr('input_holds', error?.message ?? String(error), 'Check physical-service health before performing more keyboard or mouse actions.');
            }
        },
    });
}
export function createInputHoldAuditTool() {
    return defineTool({
        name: 'input_hold_audit',
        description: 'Reads the bounded host input-hold audit trail: acquisition, explicit release, expiry, release-all, and failures. Read-only.',
        parameters: {},
        output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
        async execute(args) {
            if (Object.keys(args).length > 0)
                return toolErr('input_hold_audit', 'input_hold_audit accepts no parameters.', 'Retry with an empty argument object.');
            try {
                return toolOkNoAction({ audit: await system.getInputHoldAudit() }, 'Correlate audit hold_id values with input_holds; release any unintended active lease explicitly.');
            }
            catch (error) {
                return toolErr('input_hold_audit', error?.message ?? String(error), 'Check physical-service health; do not infer that a failed release succeeded.');
            }
        },
    });
}
