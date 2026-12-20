// Hosted MCP invocation adapter: composes the deterministic authorization /
// receipt ledger with explicitly injected transport and independent observer
// ports. It never opens a network connection, stores credentials, retries a
// dispatched side effect, or declares task success.
import { canonicalDigest as digest } from '../contentDigest.js';
import { exactKeys, isRecord, safeCount, validActionIdentity, validDigest, validEvidenceRefs, } from './invocationCommon.js';
import { McpInvocationLedger, } from './mcpInvocation.js';
const TRANSPORT_STATUSES = new Set(['returned', 'failed', 'unknown']);
const TRANSPORT_REASONS = new Set([
    'returned', 'tool-failed', 'rejected-before-dispatch', 'dispatch-unknown',
    'timeout', 'transport-error', 'malformed-result',
]);
const RECEIPT_STATUSES = new Set(['verified', 'failed', 'unverified']);
const RECEIPT_SOURCES = new Set(['independent-observer', 'executor-self-report']);
function validReceiptInput(value) {
    return isRecord(value) && exactKeys(value, [
        'invocationId', 'action', 'lifecycleRunIdDigest', 'source', 'status', 'resultDigest',
        'resultBytes', 'revision', 'observedAt', 'evidenceRefs',
    ]) && typeof value.invocationId === 'string' && /^mcp-[0-9a-f]{64}$/.test(value.invocationId)
        && validActionIdentity(value.action) && validDigest(value.lifecycleRunIdDigest)
        && typeof value.source === 'string' && RECEIPT_SOURCES.has(value.source)
        && typeof value.status === 'string' && RECEIPT_STATUSES.has(value.status)
        && validDigest(value.resultDigest) && safeCount(value.resultBytes) && validDigest(value.revision)
        && safeCount(value.observedAt) && validEvidenceRefs(value.evidenceRefs);
}
function boundedTimeout(value, fallback) {
    return typeof value === 'number' && Number.isFinite(value)
        ? Math.min(60000, Math.max(1, Math.floor(value))) : fallback;
}
function validTransportResult(value) {
    if (!isRecord(value) || !exactKeys(value, [
        'status', 'resultDigest', 'resultBytes', 'revision', 'observedAt', 'evidenceRefs', 'reasonCode',
    ]) || typeof value.status !== 'string' || !TRANSPORT_STATUSES.has(value.status)
        || (value.resultDigest !== null && !validDigest(value.resultDigest)) || !safeCount(value.resultBytes)
        || (value.revision !== null && !validDigest(value.revision))
        || (value.observedAt !== null && !safeCount(value.observedAt)) || !validEvidenceRefs(value.evidenceRefs)
        || typeof value.reasonCode !== 'string' || !TRANSPORT_REASONS.has(value.reasonCode))
        return false;
    if (value.reasonCode === 'returned')
        return value.status === 'returned';
    if (value.reasonCode === 'tool-failed' || value.reasonCode === 'rejected-before-dispatch')
        return value.status === 'failed';
    if (value.reasonCode === 'dispatch-unknown' || value.reasonCode === 'timeout'
        || value.reasonCode === 'transport-error' || value.reasonCode === 'malformed-result') {
        return value.status === 'unknown';
    }
    return false;
}
function syntheticTransport(reasonCode, now) {
    const summaryDigest = digest({ synthetic: true, reasonCode });
    return {
        status: reasonCode === 'timeout' || reasonCode === 'transport-error'
            || reasonCode === 'dispatch-unknown' || reasonCode === 'malformed-result' ? 'unknown' : 'failed',
        resultDigest: summaryDigest,
        resultBytes: 0,
        revision: summaryDigest,
        observedAt: safeCount(now) ? now : 0,
        evidenceRefs: [],
        reasonCode,
    };
}
function transportOutcomeStatus(result) {
    if (result.reasonCode === 'timeout')
        return 'timeout';
    if (result.reasonCode === 'transport-error')
        return 'error';
    if (result.reasonCode === 'malformed-result')
        return 'malformed';
    return result.status;
}
export class McpInvocationAdapter {
    ledger;
    transport;
    observer;
    now;
    timeoutMs;
    observerTimeoutMs;
    constructor(options = {}) {
        this.ledger = new McpInvocationLedger(options.policy, { now: options.now ?? (() => 0) });
        this.transport = options.transport;
        this.observer = options.observer;
        this.now = options.now ?? (() => 0);
        this.timeoutMs = boundedTimeout(options.timeoutMs, 5000);
        this.observerTimeoutMs = boundedTimeout(options.observerTimeoutMs, 1000);
    }
    registerTool(tool) {
        return this.ledger.registerTool(tool);
    }
    getTool(toolId) {
        return this.ledger.getTool(toolId);
    }
    isReady() {
        return this.transport !== undefined && this.observer !== undefined;
    }
    async invoke(request, hooks = {}) {
        const decision = this.ledger.authorize(request);
        if (decision.status !== 'allow' || decision.invocationId === null) {
            return {
                decision,
                dispatched: false,
                transportStatus: 'not-called',
                transport: null,
                receipt: null,
                reasonCodes: [...decision.reasonCodes],
                authority: 'action-receipt-only',
                successDeclared: false,
            };
        }
        const invocationId = decision.invocationId;
        const binding = {
            invocationId,
            at: this.now(),
            action: request.action,
            lifecycleRunIdDigest: request.lifecycleRunIdDigest,
        };
        const blocked = (code) => {
            const receipt = this.ledger.abort(binding);
            return {
                decision,
                dispatched: false,
                transportStatus: 'not-called',
                transport: null,
                receipt,
                reasonCodes: receipt === null ? [code] : [code, receipt.reasonCode],
                authority: 'action-receipt-only',
                successDeclared: false,
            };
        };
        if (this.transport === undefined)
            return blocked('transport-unavailable');
        if (this.observer === undefined)
            return blocked('observer-unavailable');
        const tool = this.ledger.getTool(request.toolId);
        if (tool === undefined)
            return blocked('transport-error');
        const boundary = this.ledger.markDispatched(binding);
        if (!boundary.ok) {
            return {
                decision,
                dispatched: false,
                transportStatus: 'not-called',
                transport: null,
                receipt: null,
                reasonCodes: [boundary.reasonCode ?? 'invalid-transition'],
                authority: 'action-receipt-only',
                successDeclared: false,
            };
        }
        try {
            await hooks.onDispatch?.();
        }
        catch {
            const result = syntheticTransport('transport-error', this.now());
            const settlement = this.settleObserved(invocationId, request, result, { kind: 'empty' });
            return {
                decision,
                dispatched: false,
                transportStatus: 'error',
                transport: result,
                receipt: settlement.receipt,
                reasonCodes: [...new Set([
                        'transport-error',
                        ...(settlement.reason === undefined ? [] : [settlement.reason]),
                        ...(settlement.receipt === null ? ['settlement-unavailable'] : [settlement.receipt.reasonCode]),
                    ])],
                authority: 'action-receipt-only',
                successDeclared: false,
            };
        }
        const controller = new AbortController();
        const transport = await this.bounded(() => this.transport.invoke({
            invocationId,
            serverId: tool.serverId,
            toolId: tool.id,
            arguments: request.arguments,
            timeoutMs: this.timeoutMs,
            signal: controller.signal,
        }), this.timeoutMs, () => {
            controller.abort();
            return syntheticTransport('timeout', this.now());
        }).catch(() => syntheticTransport('transport-error', this.now()));
        const result = validTransportResult(transport) ? transport : syntheticTransport('malformed-result', this.now());
        const observerAttempt = await this.bounded(() => this.observer.observe({
            invocationId,
            action: request.action,
            lifecycleRunIdDigest: request.lifecycleRunIdDigest,
            transport: result,
        }).then(value => value === null ? { kind: 'empty' } : { kind: 'receipt', value }), this.observerTimeoutMs, () => ({ kind: 'timeout' })).catch(() => ({ kind: 'error' }));
        const settlement = this.settleObserved(invocationId, request, result, observerAttempt);
        const adapterReasons = [];
        if (result.reasonCode === 'rejected-before-dispatch')
            adapterReasons.push('transport-rejected-before-dispatch');
        else if (result.reasonCode === 'timeout')
            adapterReasons.push('transport-timeout');
        else if (result.reasonCode === 'transport-error')
            adapterReasons.push('transport-error');
        else if (result.reasonCode === 'malformed-result')
            adapterReasons.push('transport-malformed');
        else if (result.status === 'unknown')
            adapterReasons.push('transport-unknown');
        if (settlement.reason !== undefined)
            adapterReasons.push(settlement.reason);
        return {
            decision,
            dispatched: true,
            transportStatus: transportOutcomeStatus(result),
            transport: result,
            receipt: settlement.receipt,
            reasonCodes: [...new Set([
                    ...adapterReasons,
                    ...(settlement.receipt === null ? ['settlement-unavailable'] : [settlement.receipt.reasonCode]),
                ])],
            authority: 'action-receipt-only',
            successDeclared: false,
        };
    }
    summary() {
        return this.ledger.summary();
    }
    snapshot() {
        return this.ledger.snapshot();
    }
    reset() {
        this.ledger.reset();
    }
    settleObserved(invocationId, request, transport, observed) {
        const fallback = (reason) => {
            const now = this.now();
            const summaryDigest = digest({ invocationId, transport });
            return {
                receipt: this.ledger.settle({
                    invocationId,
                    action: request.action,
                    lifecycleRunIdDigest: request.lifecycleRunIdDigest,
                    source: 'executor-self-report',
                    status: 'unverified',
                    resultDigest: transport.resultDigest ?? summaryDigest,
                    resultBytes: transport.resultBytes,
                    revision: transport.revision ?? summaryDigest,
                    observedAt: transport.observedAt ?? now,
                    evidenceRefs: transport.evidenceRefs,
                    now,
                }),
                ...(reason === undefined ? {} : { reason }),
            };
        };
        if (observed.kind === 'empty')
            return fallback('observer-unavailable');
        if (observed.kind === 'timeout')
            return fallback('observer-timeout');
        if (observed.kind === 'error')
            return fallback('observer-error');
        if (!validReceiptInput(observed.value))
            return fallback('observer-malformed');
        if (observed.value.source !== 'independent-observer')
            return fallback('observer-mismatch');
        if (observed.value.invocationId !== invocationId
            || digest(observed.value.action) !== digest(request.action)
            || observed.value.lifecycleRunIdDigest !== request.lifecycleRunIdDigest)
            return fallback('observer-mismatch');
        return { receipt: this.ledger.settle({ ...observed.value, now: this.now() }) };
    }
    async bounded(operation, timeoutMs, onTimeout) {
        let timer;
        const timeout = new Promise(resolve => {
            timer = setTimeout(() => resolve(onTimeout()), timeoutMs);
        });
        try {
            return await Promise.race([Promise.resolve().then(operation), timeout]);
        }
        finally {
            if (timer !== undefined)
                clearTimeout(timer);
        }
    }
}
