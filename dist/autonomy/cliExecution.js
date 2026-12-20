// Default-off hosted CLI execution port for the autonomy loop. The gateway
// adapts the invocation ledger to runtime action identities; it never constructs
// transports, discovers servers, stores credentials, retries, or declares task
// success.
import { canonicalDigest as digest } from '../contentDigest.js';
import { safeCount } from '../dialects/numbers.js';
import { isPlainRecord as isRecord, validDigest } from '../dialects/recordShape.js';
import { isTaskEvidenceResult } from './invocationCommon.js';
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const EVIDENCE_REF_RE = /^ev:[1-9]\d*$/;
const CONTROL_RE = /[\u0000-\u001f\u007f]/;
const REQUEST_REQUIRED_KEYS = [
    'toolId', 'arguments', 'surface', 'sessionDigest',
    'lifecycleRunIdDigest', 'evidenceRefs', 'requestedAt', 'expiresAt',
];
const REQUEST_ALLOWED_KEYS = [...REQUEST_REQUIRED_KEYS, 'observationDigest', 'approval'];
function validSurface(value) {
    return typeof value === 'string' && value.length > 0 && value.length <= 256
        && value === value.trim() && !CONTROL_RE.test(value);
}
function validEvidenceRefs(value) {
    return Array.isArray(value) && value.length <= 32
        && value.every(item => typeof item === 'string' && item.length <= 96 && EVIDENCE_REF_RE.test(item))
        && new Set(value).size === value.length;
}
export function isCliTaskEvidenceResult(value) {
    return isTaskEvidenceResult(value);
}
function validRequest(value) {
    if (!isRecord(value) || !REQUEST_REQUIRED_KEYS.every(key => Object.hasOwn(value, key)))
        return false;
    if (Object.keys(value).some(key => !REQUEST_ALLOWED_KEYS.includes(key)))
        return false;
    return typeof value.toolId === 'string' && ID_RE.test(value.toolId)
        && isRecord(value.arguments) && validSurface(value.surface)
        && validDigest(value.sessionDigest) && validDigest(value.lifecycleRunIdDigest)
        && (value.observationDigest === undefined || validDigest(value.observationDigest))
        && validEvidenceRefs(value.evidenceRefs) && safeCount(value.requestedAt)
        && safeCount(value.expiresAt) && value.expiresAt > value.requestedAt
        && (value.approval === undefined || isRecord(value.approval));
}
function copyTool(tool) {
    return {
        id: tool.id,
        digest: tool.digest,
        supportedActionKinds: [...tool.supportedActionKinds],
        riskTier: tool.riskTier,
        sideEffect: tool.sideEffect,
        verifiable: tool.verifiable,
        allowedSurfaces: [...tool.allowedSurfaces],
        approvalScopeDigest: tool.approvalScopeDigest,
    };
}
function outcome(input) {
    return {
        invocationId: input.invocationId ?? null,
        status: input.status,
        reasonCodes: [...input.reasonCodes],
        dispatched: input.dispatched ?? false,
        transportStatus: input.transportStatus ?? 'not-called',
        resultDigest: input.resultDigest ?? null,
        resultBytes: input.resultBytes ?? 0,
        revision: input.revision ?? null,
        observedAt: input.observedAt ?? null,
        receiptDigest: input.receiptDigest ?? null,
        exitCode: input.exitCode ?? null,
        signal: input.signal ?? null,
        stdoutDigest: input.stdoutDigest ?? null,
        stdoutBytes: input.stdoutBytes ?? 0,
        stderrDigest: input.stderrDigest ?? null,
        stderrBytes: input.stderrBytes ?? 0,
        authority: 'action-receipt-only',
        successDeclared: false,
    };
}
export class CliExecutionGateway {
    adapter;
    now;
    constructor(options) {
        this.adapter = options.adapter;
        this.now = options.now ?? (() => 0);
    }
    registerTool(tool) {
        return this.adapter.registerTool(tool);
    }
    describe() {
        try {
            const snapshot = this.adapter.snapshot();
            const ready = this.adapter.isReady();
            const available = ready && snapshot.policy.enabled && snapshot.tools.length > 0;
            return {
                available,
                supportedKinds: available ? ['cli_invoke'] : [],
                toolCount: snapshot.tools.length,
                reason: !snapshot.policy.enabled
                    ? 'CLI execution policy is disabled'
                    : !ready
                        ? 'CLI transport or independent observer is absent'
                        : snapshot.tools.length === 0
                            ? 'no CLI tools are registered'
                            : 'trusted CLI execution port is configured',
            };
        }
        catch {
            return {
                available: false,
                supportedKinds: [],
                toolCount: 0,
                reason: 'CLI execution port is unavailable',
            };
        }
    }
    resolve(input) {
        if (typeof input?.toolId !== 'string' || !ID_RE.test(input.toolId))
            return null;
        const tool = this.adapter.getTool(input.toolId);
        return tool === undefined ? null : copyTool(tool);
    }
    async invoke(request, hooks = {}) {
        if (!validRequest(request)) {
            return outcome({ status: 'error', reasonCodes: ['invalid-request'] });
        }
        if (hooks.onDispatch !== undefined && typeof hooks.onDispatch !== 'function') {
            return outcome({ status: 'error', reasonCodes: ['invalid-request'] });
        }
        const tool = this.resolve({ toolId: request.toolId });
        if (tool === null) {
            return outcome({ status: 'denied', reasonCodes: ['tool-not-found'] });
        }
        let payloadDigest;
        try {
            payloadDigest = digest(request.arguments);
        }
        catch {
            return outcome({ status: 'error', reasonCodes: ['invalid-request'] });
        }
        const action = {
            kind: 'cli.invoke',
            targetDigest: digest({ toolId: request.toolId }),
            payloadDigest,
            surface: request.surface,
            sessionDigest: request.sessionDigest,
        };
        let invoked;
        try {
            invoked = await this.adapter.invoke({
                toolId: request.toolId,
                action,
                arguments: request.arguments,
                lifecycleRunIdDigest: request.lifecycleRunIdDigest,
                ...(request.observationDigest === undefined ? {} : { observationDigest: request.observationDigest }),
                evidenceRefs: request.evidenceRefs,
                requestedAt: request.requestedAt,
                expiresAt: request.expiresAt,
                ...(request.approval === undefined ? {} : { approval: request.approval }),
            }, hooks);
        }
        catch {
            return outcome({ status: 'error', reasonCodes: ['gateway-error'] });
        }
        if (invoked.decision.status === 'deny') {
            return outcome({
                invocationId: invoked.decision.invocationId,
                status: 'denied',
                reasonCodes: invoked.reasonCodes,
            });
        }
        if (invoked.decision.status === 'escalate') {
            return outcome({
                invocationId: invoked.decision.invocationId,
                status: 'escalated',
                reasonCodes: invoked.reasonCodes,
            });
        }
        const transportFailure = invoked.transportStatus === 'timeout'
            || invoked.transportStatus === 'error'
            || invoked.transportStatus === 'malformed'
            || invoked.transportStatus === 'unknown';
        const status = !invoked.dispatched && invoked.transportStatus === 'not-called'
            ? 'error'
            : transportFailure
                ? 'error'
                : invoked.receipt?.status === 'verified'
                    ? 'verified'
                    : invoked.receipt?.status === 'failed'
                        ? 'failed'
                        : 'unverified';
        return outcome({
            invocationId: invoked.decision.invocationId,
            status,
            reasonCodes: invoked.reasonCodes,
            dispatched: invoked.dispatched,
            transportStatus: invoked.transportStatus,
            resultDigest: invoked.transport?.resultDigest ?? invoked.receipt?.resultDigest ?? null,
            resultBytes: invoked.transport?.resultBytes ?? invoked.receipt?.resultBytes ?? 0,
            revision: invoked.transport?.revision ?? invoked.receipt?.revision ?? null,
            observedAt: invoked.transport?.observedAt ?? invoked.receipt?.observedAt ?? this.now(),
            receiptDigest: invoked.receipt?.digest ?? null,
            exitCode: invoked.transport?.exitCode ?? null,
            signal: invoked.transport?.signal ?? null,
            stdoutDigest: invoked.transport?.stdoutDigest ?? null,
            stdoutBytes: invoked.transport?.stdoutBytes ?? 0,
            stderrDigest: invoked.transport?.stderrDigest ?? null,
            stderrBytes: invoked.transport?.stderrBytes ?? 0,
        });
    }
    snapshot() {
        return this.adapter.snapshot();
    }
}
