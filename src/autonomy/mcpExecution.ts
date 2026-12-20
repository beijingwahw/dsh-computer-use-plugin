// Default-off hosted MCP execution port for the autonomy loop. The gateway
// adapts the invocation ledger to runtime action identities; it never constructs
// transports, discovers servers, stores credentials, retries, or declares task
// success.
import { canonicalDigest as digest } from '../contentDigest';
import { safeCount } from '../dialects/numbers';
import { isPlainRecord as isRecord, validDigest } from '../dialects/recordShape';
import { isTaskEvidenceResult } from './invocationCommon';
import {
  McpInvocationAdapter,
  type McpTransportOutcomeStatus,
} from './mcpInvocationAdapter';
import type {
  McpApprovalAttestation,
  McpReasonCode,
  McpTool,
  McpToolInput,
} from './mcpInvocation';

export type McpExecutionStatus =
  | 'verified' | 'failed' | 'unverified' | 'denied' | 'escalated' | 'error';

export interface McpExecutionTool {
  id: string;
  serverId: string;
  digest: string;
  supportedActionKinds: readonly string[];
  riskTier: 'benign' | 'sensitive' | 'destructive';
  sideEffect: boolean;
  verifiable: boolean;
  allowedSurfaces: readonly string[];
  approvalScopeDigest: string | null;
}

export interface McpExecutionRequest {
  serverId: string;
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
  approval?: McpApprovalAttestation;
}

export interface McpExecutionOutcome {
  invocationId: string | null;
  status: McpExecutionStatus;
  reasonCodes: string[];
  dispatched: boolean;
  transportStatus: McpTransportOutcomeStatus;
  resultDigest: string | null;
  resultBytes: number;
  revision: string | null;
  observedAt: number | null;
  receiptDigest: string | null;
  authority: 'action-receipt-only';
  successDeclared: false;
}

export interface McpTaskEvidenceRequest {
  invocationId: string | null;
  serverId: string;
  toolId: string;
  actionDigest: string;
  outcomeStatus: McpExecutionStatus;
  resultDigest: string | null;
  revision: string | null;
  surface: string | null;
  sessionDigest: string;
  lifecycleRunIdDigest: string;
  snapshotDhash: string | null;
  now: number;
}

export interface McpTaskEvidenceResult {
  criteriaEvidence: Array<{ index: number; status: 'met' | 'violated' }>;
  evidenceRefs?: string[];
}

/** Host-trusted, read-only task evidence observer. It cannot execute tools or declare task success. */
export interface McpTaskEvidencePort {
  observe(request: McpTaskEvidenceRequest): Promise<McpTaskEvidenceResult | null>;
}

export interface McpExecutionDescription {
  available: boolean;
  supportedKinds: readonly string[];
  toolCount: number;
  reason: string;
}

export interface McpExecutionPort {
  describe(): McpExecutionDescription;
  resolve(input: { serverId: string; toolId: string }): McpExecutionTool | null;
  invoke(
    request: McpExecutionRequest,
    hooks?: { onDispatch?: () => void | Promise<void> },
  ): Promise<McpExecutionOutcome>;
  snapshot?(): unknown;
}

export interface McpExecutionGatewayOptions {
  adapter: McpInvocationAdapter;
  now?: () => number;
}

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const EVIDENCE_REF_RE = /^ev:[1-9]\d*$/;
const CONTROL_RE = /[\u0000-\u001f\u007f]/;
const REQUEST_REQUIRED_KEYS = [
  'serverId', 'toolId', 'arguments', 'surface', 'sessionDigest',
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

export function isMcpTaskEvidenceResult(value: unknown): value is McpTaskEvidenceResult {
  return isTaskEvidenceResult(value);
}

function validRequest(value: unknown): value is McpExecutionRequest {
  if (!isRecord(value) || !REQUEST_REQUIRED_KEYS.every(key => Object.hasOwn(value, key))) return false;
  if (Object.keys(value).some(key => !REQUEST_ALLOWED_KEYS.includes(key as typeof REQUEST_ALLOWED_KEYS[number]))) return false;
  return typeof value.serverId === 'string' && ID_RE.test(value.serverId)
    && typeof value.toolId === 'string' && ID_RE.test(value.toolId)
    && isRecord(value.arguments) && validSurface(value.surface)
    && validDigest(value.sessionDigest) && validDigest(value.lifecycleRunIdDigest)
    && (value.observationDigest === undefined || validDigest(value.observationDigest))
    && validEvidenceRefs(value.evidenceRefs) && safeCount(value.requestedAt)
    && safeCount(value.expiresAt) && value.expiresAt > value.requestedAt
    && (value.approval === undefined || isRecord(value.approval));
}

function copyTool(tool: McpTool): McpExecutionTool {
  return {
    id: tool.id,
    serverId: tool.serverId,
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
  status: McpExecutionStatus;
  reasonCodes: string[];
  dispatched?: boolean;
  transportStatus?: McpTransportOutcomeStatus;
  resultDigest?: string | null;
  resultBytes?: number;
  revision?: string | null;
  observedAt?: number | null;
  receiptDigest?: string | null;
}): McpExecutionOutcome {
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
    authority: 'action-receipt-only',
    successDeclared: false,
  };
}

export class McpExecutionGateway implements McpExecutionPort {
  private readonly adapter: McpInvocationAdapter;
  private readonly now: () => number;

  constructor(options: McpExecutionGatewayOptions) {
    this.adapter = options.adapter;
    this.now = options.now ?? (() => 0);
  }

  registerTool(tool: McpToolInput): { ok: boolean; reason?: McpReasonCode; digest?: string } {
    return this.adapter.registerTool(tool);
  }

  describe(): McpExecutionDescription {
    try {
      const snapshot = this.adapter.snapshot();
      const ready = this.adapter.isReady();
      const available = ready && snapshot.policy.enabled && snapshot.tools.length > 0;
      return {
        available,
        supportedKinds: available ? ['mcp_invoke'] : [],
        toolCount: snapshot.tools.length,
        reason: !snapshot.policy.enabled
          ? 'MCP execution policy is disabled'
          : !ready
            ? 'MCP transport or independent observer is absent'
            : snapshot.tools.length === 0
              ? 'no MCP tools are registered'
              : 'trusted MCP execution port is configured',
      };
    } catch {
      return {
        available: false,
        supportedKinds: [],
        toolCount: 0,
        reason: 'MCP execution port is unavailable',
      };
    }
  }

  resolve(input: { serverId: string; toolId: string }): McpExecutionTool | null {
    if (typeof input?.serverId !== 'string' || !ID_RE.test(input.serverId)
        || typeof input?.toolId !== 'string' || !ID_RE.test(input.toolId)) return null;
    const tool = this.adapter.getTool(input.toolId);
    return tool === undefined || tool.serverId !== input.serverId ? null : copyTool(tool);
  }

  async invoke(
    request: McpExecutionRequest,
    hooks: { onDispatch?: () => void | Promise<void> } = {},
  ): Promise<McpExecutionOutcome> {
    if (!validRequest(request)) {
      return outcome({ status: 'error', reasonCodes: ['invalid-request'] });
    }
    if (hooks.onDispatch !== undefined && typeof hooks.onDispatch !== 'function') {
      return outcome({ status: 'error', reasonCodes: ['invalid-request'] });
    }
    const tool = this.resolve({ serverId: request.serverId, toolId: request.toolId });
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
      kind: 'mcp.invoke',
      targetDigest: digest({ serverId: request.serverId, toolId: request.toolId }),
      payloadDigest,
      surface: request.surface,
      sessionDigest: request.sessionDigest,
    };
    let invoked: Awaited<ReturnType<McpInvocationAdapter['invoke']>>;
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
    const status: McpExecutionStatus = !invoked.dispatched && invoked.transportStatus === 'not-called'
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
    });
  }

  snapshot(): unknown {
    return this.adapter.snapshot();
  }
}
