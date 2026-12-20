// Default-off hosted CLI execution port for the autonomy loop. The gateway
// adapts the invocation ledger to runtime action identities; it never constructs
// transports, discovers servers, stores credentials, retries, or declares task
// success.
import { canonicalDigest as digest } from '../contentDigest';
import { safeCount } from '../dialects/numbers';
import { isPlainRecord as isRecord, validDigest } from '../dialects/recordShape';
import { isTaskEvidenceResult } from './invocationCommon';
import {
  CliInvocationAdapter,
  type CliTransportOutcomeStatus,
} from './cliInvocationAdapter';
import type {
  CliApprovalAttestation,
  CliReasonCode,
  CliTool,
  CliToolInput,
} from './cliInvocation';

export type CliExecutionStatus =
  | 'verified' | 'failed' | 'unverified' | 'denied' | 'escalated' | 'error';

export interface CliExecutionTool {
  id: string;
  digest: string;
  supportedActionKinds: readonly string[];
  riskTier: 'benign' | 'sensitive' | 'destructive';
  sideEffect: boolean;
  verifiable: boolean;
  allowedSurfaces: readonly string[];
  approvalScopeDigest: string | null;
}

export interface CliExecutionRequest {
  toolId: string;
  arguments: Record<string, unknown>;
  surface: string | null;
  sessionDigest: string;
  lifecycleRunIdDigest: string;
  /** Optional host-owned observation binding; the model cannot author it. */
  observationDigest?: string;
  evidenceRefs: string[];
  requestedAt: number;
  expiresAt: number;
  approval?: CliApprovalAttestation;
}

export interface CliExecutionOutcome {
  invocationId: string | null;
  status: CliExecutionStatus;
  reasonCodes: string[];
  dispatched: boolean;
  transportStatus: CliTransportOutcomeStatus;
  resultDigest: string | null;
  resultBytes: number;
  revision: string | null;
  observedAt: number | null;
  receiptDigest: string | null;
  exitCode: number | null;
  signal: string | null;
  stdoutDigest: string | null;
  stdoutBytes: number;
  stderrDigest: string | null;
  stderrBytes: number;
  authority: 'action-receipt-only';
  successDeclared: false;
}

export interface CliTaskEvidenceRequest {
  invocationId: string | null;
  toolId: string;
  actionDigest: string;
  outcomeStatus: CliExecutionStatus;
  resultDigest: string | null;
  revision: string | null;
  surface: string | null;
  sessionDigest: string;
  lifecycleRunIdDigest: string;
  snapshotDhash: string | null;
  now: number;
}

export interface CliTaskEvidenceResult {
  criteriaEvidence: Array<{ index: number; status: 'met' | 'violated' }>;
  evidenceRefs?: string[];
}

/** Host-trusted, read-only task evidence observer. It cannot execute tools or declare task success. */
export interface CliTaskEvidencePort {
  observe(request: CliTaskEvidenceRequest): Promise<CliTaskEvidenceResult | null>;
}

export interface CliExecutionDescription {
  available: boolean;
  supportedKinds: readonly string[];
  toolCount: number;
  reason: string;
}

export interface CliExecutionPort {
  describe(): CliExecutionDescription;
  resolve(input: { toolId: string }): CliExecutionTool | null;
  invoke(
    request: CliExecutionRequest,
    hooks?: { onDispatch?: () => void | Promise<void> },
  ): Promise<CliExecutionOutcome>;
  snapshot?(): unknown;
}

export interface CliExecutionGatewayOptions {
  adapter: CliInvocationAdapter;
  now?: () => number;
}

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const EVIDENCE_REF_RE = /^ev:[1-9]\d*$/;
const CONTROL_RE = /[\u0000-\u001f\u007f]/;
const REQUEST_REQUIRED_KEYS = [
  'toolId', 'arguments', 'surface', 'sessionDigest',
  'lifecycleRunIdDigest', 'evidenceRefs', 'requestedAt', 'expiresAt',
] as const;
const REQUEST_ALLOWED_KEYS = [...REQUEST_REQUIRED_KEYS, 'observationDigest', 'approval'] as const;

function validSurface(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 256
    && value === value.trim() && !CONTROL_RE.test(value);
}

function validEvidenceRefs(value: unknown): value is string[] {
  return Array.isArray(value) && value.length <= 32
    && value.every(item => typeof item === 'string' && item.length <= 96 && EVIDENCE_REF_RE.test(item))
    && new Set(value).size === value.length;
}

export function isCliTaskEvidenceResult(value: unknown): value is CliTaskEvidenceResult {
  return isTaskEvidenceResult(value);
}

function validRequest(value: unknown): value is CliExecutionRequest {
  if (!isRecord(value) || !REQUEST_REQUIRED_KEYS.every(key => Object.hasOwn(value, key))) return false;
  if (Object.keys(value).some(key => !REQUEST_ALLOWED_KEYS.includes(key as typeof REQUEST_ALLOWED_KEYS[number]))) return false;
  return typeof value.toolId === 'string' && ID_RE.test(value.toolId)
    && isRecord(value.arguments) && validSurface(value.surface)
    && validDigest(value.sessionDigest) && validDigest(value.lifecycleRunIdDigest)
    && (value.observationDigest === undefined || validDigest(value.observationDigest))
    && validEvidenceRefs(value.evidenceRefs) && safeCount(value.requestedAt)
    && safeCount(value.expiresAt) && value.expiresAt > value.requestedAt
    && (value.approval === undefined || isRecord(value.approval));
}

function copyTool(tool: CliTool): CliExecutionTool {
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

function outcome(input: {
  invocationId?: string | null;
  status: CliExecutionStatus;
  reasonCodes: string[];
  dispatched?: boolean;
  transportStatus?: CliTransportOutcomeStatus;
  resultDigest?: string | null;
  resultBytes?: number;
  revision?: string | null;
  observedAt?: number | null;
  receiptDigest?: string | null;
  exitCode?: number | null;
  signal?: string | null;
  stdoutDigest?: string | null;
  stdoutBytes?: number;
  stderrDigest?: string | null;
  stderrBytes?: number;
}): CliExecutionOutcome {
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

export class CliExecutionGateway implements CliExecutionPort {
  private readonly adapter: CliInvocationAdapter;
  private readonly now: () => number;

  constructor(options: CliExecutionGatewayOptions) {
    this.adapter = options.adapter;
    this.now = options.now ?? (() => 0);
  }

  registerTool(tool: CliToolInput): { ok: boolean; reason?: CliReasonCode; digest?: string } {
    return this.adapter.registerTool(tool);
  }

  describe(): CliExecutionDescription {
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
    } catch {
      return {
        available: false,
        supportedKinds: [],
        toolCount: 0,
        reason: 'CLI execution port is unavailable',
      };
    }
  }

  resolve(input: { toolId: string }): CliExecutionTool | null {
    if (typeof input?.toolId !== 'string' || !ID_RE.test(input.toolId)) return null;
    const tool = this.adapter.getTool(input.toolId);
    return tool === undefined ? null : copyTool(tool);
  }

  async invoke(
    request: CliExecutionRequest,
    hooks: { onDispatch?: () => void | Promise<void> } = {},
  ): Promise<CliExecutionOutcome> {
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
    let payloadDigest: string;
    try {
      payloadDigest = digest(request.arguments);
    } catch {
      return outcome({ status: 'error', reasonCodes: ['invalid-request'] });
    }
    const action = {
      kind: 'cli.invoke',
      targetDigest: digest({ toolId: request.toolId }),
      payloadDigest,
      surface: request.surface,
      sessionDigest: request.sessionDigest,
    };
    let invoked: Awaited<ReturnType<CliInvocationAdapter['invoke']>>;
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
    } catch {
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
    const status: CliExecutionStatus = !invoked.dispatched && invoked.transportStatus === 'not-called'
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

  snapshot(): unknown {
    return this.adapter.snapshot();
  }
}
