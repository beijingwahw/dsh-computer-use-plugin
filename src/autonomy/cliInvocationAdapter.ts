// Hosted CLI invocation adapter: composes the deterministic authorization /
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
  CliInvocationLedger,
  buildCliArgv,
  type CliActionIdentity,
  type CliInvocationDecision,
  type CliInvocationRequest,
  type CliInvocationSnapshot,
  type CliInvocationSummary,
  type CliPolicyInput,
  type CliReceipt,
  type CliReceiptInput,
  type CliReasonCode,
  type CliTool,
  type CliToolInput,
} from './cliInvocation';

export type CliTransportStatus = 'returned' | 'failed' | 'unknown';
export type CliTransportReasonCode =
  | 'returned' | 'tool-failed' | 'rejected-before-dispatch' | 'dispatch-unknown'
  | 'timeout' | 'transport-error' | 'malformed-result';
export type CliAdapterReasonCode =
  | 'transport-unavailable' | 'transport-rejected-before-dispatch' | 'observer-unavailable'
  | 'transport-timeout' | 'transport-error' | 'transport-malformed' | 'transport-unknown'
  | 'observer-timeout' | 'observer-error'
  | 'observer-malformed' | 'observer-mismatch' | 'settlement-unavailable';
export type CliTransportOutcomeStatus =
  | 'not-called' | 'returned' | 'failed' | 'unknown' | 'timeout' | 'error' | 'malformed';

export interface CliTransportRequest {
  invocationId: string;
  toolId: string;
  executable: string;
  argv: string[];
  cwd?: string;
  timeoutMs: number;
  maxStdoutBytes: number;
  maxStderrBytes: number;
  signal: AbortSignal;
}

export interface CliTransportResult {
  status: CliTransportStatus;
  reasonCode: CliTransportReasonCode;
  exitCode: number | null;
  signal: string | null;
  stdoutDigest: string | null;
  stdoutBytes: number;
  stderrDigest: string | null;
  stderrBytes: number;
  resultDigest: string | null;
  resultBytes: number;
  revision: string | null;
  observedAt: number | null;
  evidenceRefs: string[];
}

export interface CliTransportPort {
  invoke(request: CliTransportRequest): Promise<CliTransportResult>;
}

export interface CliObserverRequest {
  invocationId: string;
  action: CliActionIdentity;
  lifecycleRunIdDigest: string;
  transport: CliTransportResult;
}

export interface CliIndependentObserverPort {
  observe(request: CliObserverRequest): Promise<CliReceiptInput | null>;
}

export interface CliInvocationAdapterOptions {
  policy?: CliPolicyInput;
  transport?: CliTransportPort;
  observer?: CliIndependentObserverPort;
  now?: () => number;
  timeoutMs?: number;
  observerTimeoutMs?: number;
  maxStdoutBytes?: number;
  maxStderrBytes?: number;
}

export interface CliInvocationHooks {
  /** Called exactly once after the ledger dispatch boundary and before transport. */
  onDispatch?: () => void | Promise<void>;
}

export interface CliInvocationOutcome {
  decision: CliInvocationDecision;
  dispatched: boolean;
  transportStatus: CliTransportOutcomeStatus;
  transport: CliTransportResult | null;
  receipt: CliReceipt | null;
  reasonCodes: Array<CliReasonCode | CliAdapterReasonCode>;
  authority: 'action-receipt-only';
  successDeclared: false;
}

const TRANSPORT_STATUSES = new Set<CliTransportStatus>(['returned', 'failed', 'unknown']);
const TRANSPORT_REASONS = new Set<CliTransportReasonCode>([
  'returned', 'tool-failed', 'rejected-before-dispatch', 'dispatch-unknown',
  'timeout', 'transport-error', 'malformed-result',
]);
const RECEIPT_STATUSES = new Set(['verified', 'failed', 'unverified']);
const RECEIPT_SOURCES = new Set(['independent-observer', 'executor-self-report', 'synthetic-fallback']);

type ObserverAttempt =
  | { kind: 'receipt'; value: CliReceiptInput }
  | { kind: 'empty' }
  | { kind: 'timeout' }
  | { kind: 'error' };

function validReceiptInput(value: unknown): value is CliReceiptInput {
  return isRecord(value) && exactKeys(value, [
    'invocationId', 'action', 'lifecycleRunIdDigest', 'source', 'status', 'resultDigest',
    'resultBytes', 'revision', 'observedAt', 'evidenceRefs',
  ]) && typeof value.invocationId === 'string' && /^cli-[0-9a-f]{64}$/.test(value.invocationId)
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

function boundedByteLimit(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.min(8_388_608, Math.max(1, Math.floor(value))) : fallback;
}

function validTransportResult(value: unknown): value is CliTransportResult {
  if (!isRecord(value) || !exactKeys(value, [
    'status', 'reasonCode', 'exitCode', 'signal', 'stdoutDigest', 'stdoutBytes',
    'stderrDigest', 'stderrBytes', 'resultDigest', 'resultBytes', 'revision', 'observedAt', 'evidenceRefs',
  ]) || typeof value.status !== 'string' || !TRANSPORT_STATUSES.has(value.status as CliTransportStatus)
      || typeof value.reasonCode !== 'string' || !TRANSPORT_REASONS.has(value.reasonCode as CliTransportReasonCode)
      || !(value.exitCode === null || (typeof value.exitCode === 'number' && Number.isSafeInteger(value.exitCode)))
      || !(value.signal === null || (typeof value.signal === 'string' && value.signal.length > 0
        && value.signal.length <= 32 && !/[\u0000-\u001f\u007f]/.test(value.signal)))
      || (value.stdoutDigest !== null && !validDigest(value.stdoutDigest)) || !safeCount(value.stdoutBytes)
      || (value.stderrDigest !== null && !validDigest(value.stderrDigest)) || !safeCount(value.stderrBytes)
      || (value.resultDigest !== null && !validDigest(value.resultDigest)) || !safeCount(value.resultBytes)
      || (value.revision !== null && !validDigest(value.revision))
      || (value.observedAt !== null && !safeCount(value.observedAt)) || !validEvidenceRefs(value.evidenceRefs)) return false;
  if (value.stdoutBytes > 0 && value.stdoutDigest === null) return false;
  if (value.stderrBytes > 0 && value.stderrDigest === null) return false;
  if (value.reasonCode === 'returned') return value.status === 'returned' && value.exitCode === 0 && value.signal === null;
  if (value.reasonCode === 'tool-failed') return value.status === 'failed' && value.exitCode !== null && value.exitCode !== 0 && value.signal === null;
  if (value.reasonCode === 'rejected-before-dispatch') {
    return value.status === 'failed' && value.exitCode === null && value.signal === null
      && value.stdoutBytes === 0 && value.stderrBytes === 0;
  }
  if (value.reasonCode === 'dispatch-unknown' || value.reasonCode === 'timeout'
      || value.reasonCode === 'transport-error' || value.reasonCode === 'malformed-result') {
    return value.status === 'unknown';
  }
  return false;
}

function syntheticTransport(reasonCode: CliTransportReasonCode, now: number): CliTransportResult {
  const summaryDigest = digest({ synthetic: true, reasonCode });
  return {
    status: reasonCode === 'timeout' || reasonCode === 'transport-error'
      || reasonCode === 'dispatch-unknown' || reasonCode === 'malformed-result' ? 'unknown' : 'failed',
    reasonCode,
    exitCode: null,
    signal: null,
    stdoutDigest: null,
    stdoutBytes: 0,
    stderrDigest: null,
    stderrBytes: 0,
    resultDigest: summaryDigest,
    resultBytes: 0,
    revision: summaryDigest,
    observedAt: safeCount(now) ? now : 0,
    evidenceRefs: [],
  };
}

function transportOutcomeStatus(result: CliTransportResult): CliTransportOutcomeStatus {
  if (result.reasonCode === 'timeout') return 'timeout';
  if (result.reasonCode === 'transport-error') return 'error';
  if (result.reasonCode === 'malformed-result') return 'malformed';
  return result.status;
}

export class CliInvocationAdapter {
  private readonly ledger: CliInvocationLedger;
  private readonly transport: CliTransportPort | undefined;
  private readonly observer: CliIndependentObserverPort | undefined;
  private readonly now: () => number;
  private readonly timeoutMs: number;
  private readonly observerTimeoutMs: number;
  private readonly maxStdoutBytes: number;
  private readonly maxStderrBytes: number;

  constructor(options: CliInvocationAdapterOptions = {}) {
    this.ledger = new CliInvocationLedger(options.policy, { now: options.now ?? (() => 0) });
    this.transport = options.transport;
    this.observer = options.observer;
    this.now = options.now ?? (() => 0);
    this.timeoutMs = boundedTimeout(options.timeoutMs, 5_000);
    this.observerTimeoutMs = boundedTimeout(options.observerTimeoutMs, 1_000);
    this.maxStdoutBytes = boundedByteLimit(options.maxStdoutBytes, 1_048_576);
    this.maxStderrBytes = boundedByteLimit(options.maxStderrBytes, 1_048_576);
  }

  registerTool(tool: CliToolInput): { ok: boolean; reason?: CliReasonCode; digest?: string } {
    return this.ledger.registerTool(tool);
  }

  getTool(toolId: string): CliTool | undefined {
    return this.ledger.getTool(toolId);
  }

  isReady(): boolean {
    return this.transport !== undefined && this.observer !== undefined;
  }

  async invoke(request: CliInvocationRequest, hooks: CliInvocationHooks = {}): Promise<CliInvocationOutcome> {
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
    const blocked = (code: CliAdapterReasonCode): CliInvocationOutcome => {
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
    const argv = buildCliArgv(tool, request.arguments);
    if (argv === null) return blocked('transport-error');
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
        toolId: tool.id,
        executable: tool.executable,
        argv,
        ...(tool.cwd === undefined ? {} : { cwd: tool.cwd }),
        timeoutMs: this.timeoutMs,
        maxStdoutBytes: this.maxStdoutBytes,
        maxStderrBytes: this.maxStderrBytes,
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
    const adapterReasons: CliAdapterReasonCode[] = [];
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

  summary(): CliInvocationSummary {
    return this.ledger.summary();
  }

  snapshot(): CliInvocationSnapshot {
    return this.ledger.snapshot();
  }

  reset(): void {
    this.ledger.reset();
  }

  private settleObserved(
    invocationId: string,
    request: CliInvocationRequest,
    transport: CliTransportResult,
    observed: ObserverAttempt,
  ): { receipt: CliReceipt | null; reason?: CliAdapterReasonCode } {
    const fallback = (
      reason?: CliAdapterReasonCode,
      status: CliReceiptInput['status'] = 'unverified',
      source: CliReceiptInput['source'] = 'synthetic-fallback',
    ): { receipt: CliReceipt | null; reason?: CliAdapterReasonCode } => {
      const now = this.now();
      const summaryDigest = digest({ invocationId, transport });
      return {
        receipt: this.ledger.settle({
          invocationId,
          action: request.action,
          lifecycleRunIdDigest: request.lifecycleRunIdDigest,
          source,
          status,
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
    if (transport.status === 'unknown' || transport.reasonCode === 'rejected-before-dispatch') return fallback();
    if (observed.kind === 'empty') return fallback('observer-unavailable');
    if (observed.kind === 'timeout') return fallback('observer-timeout');
    if (observed.kind === 'error') return fallback('observer-error');
    if (!validReceiptInput(observed.value)) return fallback('observer-malformed');
    if (observed.value.source !== 'independent-observer') {
      return fallback('observer-mismatch', 'unverified', 'executor-self-report');
    }
    if (observed.value.invocationId !== invocationId
        || digest(observed.value.action) !== digest(request.action)
        || observed.value.lifecycleRunIdDigest !== request.lifecycleRunIdDigest) {
      return fallback('observer-mismatch', 'unverified', 'executor-self-report');
    }
    const settledValue = transport.reasonCode === 'tool-failed'
      ? { ...observed.value, status: 'failed' as const }
      : observed.value;
    return { receipt: this.ledger.settle({ ...settledValue, now: this.now() }) };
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

