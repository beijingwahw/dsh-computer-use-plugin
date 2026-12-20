// Hosted MCP invocation adapter: composes the deterministic authorization /
// receipt ledger with explicitly injected transport and independent observer
// ports. It never opens a network connection, stores credentials, retries a
// dispatched side effect, or declares task success.
import { canonicalDigest as digest } from '../contentDigest';
import {
  exactKeys,
  isRecord,
  safeCount,
  validActionIdentity,
  validDigest,
  validEvidenceRefs,
} from './invocationCommon';
import {
  McpInvocationLedger,
  type McpActionIdentity,
  type McpInvocationDecision,
  type McpInvocationRequest,
  type McpInvocationSnapshot,
  type McpInvocationSummary,
  type McpPolicyInput,
  type McpReceipt,
  type McpReceiptInput,
  type McpReasonCode,
  type McpTool,
  type McpToolInput,
} from './mcpInvocation';

export type McpTransportStatus = 'returned' | 'failed' | 'unknown';
export type McpTransportReasonCode =
  | 'returned' | 'tool-failed' | 'rejected-before-dispatch' | 'dispatch-unknown'
  | 'timeout' | 'transport-error' | 'malformed-result';
export type McpAdapterReasonCode =
  | 'transport-unavailable' | 'transport-rejected-before-dispatch' | 'observer-unavailable'
  | 'transport-timeout' | 'transport-error' | 'transport-malformed' | 'transport-unknown'
  | 'observer-timeout' | 'observer-error'
  | 'observer-malformed' | 'observer-mismatch' | 'settlement-unavailable';
export type McpTransportOutcomeStatus =
  | 'not-called' | 'returned' | 'failed' | 'unknown' | 'timeout' | 'error' | 'malformed';

export interface McpTransportRequest {
  invocationId: string;
  serverId: string;
  toolId: string;
  arguments: Record<string, unknown>;
  timeoutMs: number;
  signal: AbortSignal;
}

export interface McpTransportResult {
  status: McpTransportStatus;
  resultDigest: string | null;
  resultBytes: number;
  revision: string | null;
  observedAt: number | null;
  evidenceRefs: string[];
  reasonCode: McpTransportReasonCode;
}

export interface McpTransportPort {
  invoke(request: McpTransportRequest): Promise<McpTransportResult>;
}

export interface McpObserverRequest {
  invocationId: string;
  action: McpActionIdentity;
  lifecycleRunIdDigest: string;
  transport: McpTransportResult;
}

export interface McpIndependentObserverPort {
  observe(request: McpObserverRequest): Promise<McpReceiptInput | null>;
}

export interface McpInvocationAdapterOptions {
  policy?: McpPolicyInput;
  transport?: McpTransportPort;
  observer?: McpIndependentObserverPort;
  now?: () => number;
  timeoutMs?: number;
  observerTimeoutMs?: number;
}

export interface McpInvocationHooks {
  /** Called exactly once after the ledger dispatch boundary and before transport. */
  onDispatch?: () => void | Promise<void>;
}

export interface McpInvocationOutcome {
  decision: McpInvocationDecision;
  dispatched: boolean;
  transportStatus: McpTransportOutcomeStatus;
  transport: McpTransportResult | null;
  receipt: McpReceipt | null;
  reasonCodes: Array<McpReasonCode | McpAdapterReasonCode>;
  authority: 'action-receipt-only';
  successDeclared: false;
}

const TRANSPORT_STATUSES = new Set<McpTransportStatus>(['returned', 'failed', 'unknown']);
const TRANSPORT_REASONS = new Set<McpTransportReasonCode>([
  'returned', 'tool-failed', 'rejected-before-dispatch', 'dispatch-unknown',
  'timeout', 'transport-error', 'malformed-result',
]);
const RECEIPT_STATUSES = new Set(['verified', 'failed', 'unverified']);
const RECEIPT_SOURCES = new Set(['independent-observer', 'executor-self-report']);

type ObserverAttempt =
  | { kind: 'receipt'; value: McpReceiptInput }
  | { kind: 'empty' }
  | { kind: 'timeout' }
  | { kind: 'error' };

function validReceiptInput(value: unknown): value is McpReceiptInput {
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

function boundedTimeout(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.min(60_000, Math.max(1, Math.floor(value))) : fallback;
}

function validTransportResult(value: unknown): value is McpTransportResult {
  if (!isRecord(value) || !exactKeys(value, [
    'status', 'resultDigest', 'resultBytes', 'revision', 'observedAt', 'evidenceRefs', 'reasonCode',
  ]) || typeof value.status !== 'string' || !TRANSPORT_STATUSES.has(value.status as McpTransportStatus)
    || (value.resultDigest !== null && !validDigest(value.resultDigest)) || !safeCount(value.resultBytes)
    || (value.revision !== null && !validDigest(value.revision))
    || (value.observedAt !== null && !safeCount(value.observedAt)) || !validEvidenceRefs(value.evidenceRefs)
    || typeof value.reasonCode !== 'string' || !TRANSPORT_REASONS.has(value.reasonCode as McpTransportReasonCode)) return false;
  if (value.reasonCode === 'returned') return value.status === 'returned';
  if (value.reasonCode === 'tool-failed' || value.reasonCode === 'rejected-before-dispatch') return value.status === 'failed';
  if (value.reasonCode === 'dispatch-unknown' || value.reasonCode === 'timeout'
      || value.reasonCode === 'transport-error' || value.reasonCode === 'malformed-result') {
    return value.status === 'unknown';
  }
  return false;
}

function syntheticTransport(reasonCode: McpTransportReasonCode, now: number): McpTransportResult {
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

function transportOutcomeStatus(result: McpTransportResult): McpTransportOutcomeStatus {
  if (result.reasonCode === 'timeout') return 'timeout';
  if (result.reasonCode === 'transport-error') return 'error';
  if (result.reasonCode === 'malformed-result') return 'malformed';
  return result.status;
}

export class McpInvocationAdapter {
  private readonly ledger: McpInvocationLedger;
  private readonly transport: McpTransportPort | undefined;
  private readonly observer: McpIndependentObserverPort | undefined;
  private readonly now: () => number;
  private readonly timeoutMs: number;
  private readonly observerTimeoutMs: number;

  constructor(options: McpInvocationAdapterOptions = {}) {
    this.ledger = new McpInvocationLedger(options.policy, { now: options.now ?? (() => 0) });
    this.transport = options.transport;
    this.observer = options.observer;
    this.now = options.now ?? (() => 0);
    this.timeoutMs = boundedTimeout(options.timeoutMs, 5_000);
    this.observerTimeoutMs = boundedTimeout(options.observerTimeoutMs, 1_000);
  }

  registerTool(tool: McpToolInput): { ok: boolean; reason?: McpReasonCode; digest?: string } {
    return this.ledger.registerTool(tool);
  }

  getTool(toolId: string): McpTool | undefined {
    return this.ledger.getTool(toolId);
  }

  isReady(): boolean {
    return this.transport !== undefined && this.observer !== undefined;
  }

  async invoke(request: McpInvocationRequest, hooks: McpInvocationHooks = {}): Promise<McpInvocationOutcome> {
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
    const blocked = (code: McpAdapterReasonCode): McpInvocationOutcome => {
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
    if (this.transport === undefined) return blocked('transport-unavailable');
    if (this.observer === undefined) return blocked('observer-unavailable');
    const tool = this.ledger.getTool(request.toolId);
    if (tool === undefined) return blocked('transport-error');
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
    } catch {
      const result = syntheticTransport('transport-error', this.now());
      const settlement = this.settleObserved(invocationId, request, result, { kind: 'empty' });
      return {
        decision,
        dispatched: false,
        transportStatus: 'error',
        transport: result,
        receipt: settlement.receipt,
        reasonCodes: [...new Set([
          'transport-error' as const,
          ...(settlement.reason === undefined ? [] : [settlement.reason]),
          ...(settlement.receipt === null ? ['settlement-unavailable' as const] : [settlement.receipt.reasonCode]),
        ])],
        authority: 'action-receipt-only',
        successDeclared: false,
      };
    }
    const controller = new AbortController();
    const transport = await this.bounded(
      () => this.transport!.invoke({
        invocationId,
        serverId: tool.serverId,
        toolId: tool.id,
        arguments: request.arguments,
        timeoutMs: this.timeoutMs,
        signal: controller.signal,
      }),
      this.timeoutMs,
      () => {
        controller.abort();
        return syntheticTransport('timeout', this.now());
      },
    ).catch(() => syntheticTransport('transport-error', this.now()));
    const result = validTransportResult(transport) ? transport : syntheticTransport('malformed-result', this.now());
    const observerAttempt = await this.bounded<ObserverAttempt>(
      () => this.observer!.observe({
        invocationId,
        action: request.action,
        lifecycleRunIdDigest: request.lifecycleRunIdDigest,
        transport: result,
      }).then(value => value === null ? { kind: 'empty' } : { kind: 'receipt', value }),
      this.observerTimeoutMs,
      () => ({ kind: 'timeout' }),
    ).catch((): ObserverAttempt => ({ kind: 'error' }));
    const settlement = this.settleObserved(invocationId, request, result, observerAttempt);
    const adapterReasons: McpAdapterReasonCode[] = [];
    if (result.reasonCode === 'rejected-before-dispatch') adapterReasons.push('transport-rejected-before-dispatch');
    else if (result.reasonCode === 'timeout') adapterReasons.push('transport-timeout');
    else if (result.reasonCode === 'transport-error') adapterReasons.push('transport-error');
    else if (result.reasonCode === 'malformed-result') adapterReasons.push('transport-malformed');
    else if (result.status === 'unknown') adapterReasons.push('transport-unknown');
    if (settlement.reason !== undefined) adapterReasons.push(settlement.reason);
    return {
      decision,
      dispatched: true,
      transportStatus: transportOutcomeStatus(result),
      transport: result,
      receipt: settlement.receipt,
      reasonCodes: [...new Set([
        ...adapterReasons,
        ...(settlement.receipt === null ? ['settlement-unavailable' as const] : [settlement.receipt.reasonCode]),
      ])],
      authority: 'action-receipt-only',
      successDeclared: false,
    };
  }

  summary(): McpInvocationSummary {
    return this.ledger.summary();
  }

  snapshot(): McpInvocationSnapshot {
    return this.ledger.snapshot();
  }

  reset(): void {
    this.ledger.reset();
  }

  private settleObserved(
    invocationId: string,
    request: McpInvocationRequest,
    transport: McpTransportResult,
    observed: ObserverAttempt,
  ): { receipt: McpReceipt | null; reason?: McpAdapterReasonCode } {
    const fallback = (reason?: McpAdapterReasonCode): { receipt: McpReceipt | null; reason?: McpAdapterReasonCode } => {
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
    if (observed.kind === 'empty') return fallback('observer-unavailable');
    if (observed.kind === 'timeout') return fallback('observer-timeout');
    if (observed.kind === 'error') return fallback('observer-error');
    if (!validReceiptInput(observed.value)) return fallback('observer-malformed');
    if (observed.value.source !== 'independent-observer') return fallback('observer-mismatch');
    if (observed.value.invocationId !== invocationId
        || digest(observed.value.action) !== digest(request.action)
        || observed.value.lifecycleRunIdDigest !== request.lifecycleRunIdDigest) return fallback('observer-mismatch');
    return { receipt: this.ledger.settle({ ...observed.value, now: this.now() }) };
  }

  private async bounded<T>(operation: () => Promise<T>, timeoutMs: number, onTimeout: () => T): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<T>(resolve => {
      timer = setTimeout(() => resolve(onTimeout()), timeoutMs);
    });
    try {
      return await Promise.race([Promise.resolve().then(operation), timeout]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }
}

