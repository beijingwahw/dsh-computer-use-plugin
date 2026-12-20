// Evidence-Bound MCP Invocation Core: deterministic, bounded, secret-safe tool
// authorization and independent receipt settlement. It never opens a network
// connection, invokes a tool, executes code, or declares task success.
import { canonicalDigest as digest } from '../contentDigest';
import { positiveLimit as boundedCount } from '../dialects/numbers';
import { canonicalJson } from '../dialects/canonical';
import {
  cleanStringList,
  exactKeys,
  isRecord,
  normalizeInvocationPolicyInput as normalizePolicyInput,
  safeCount,
  validActionIdentity,
  validDigest,
  validEvidenceRefs,
  validInvocationRequest,
  validInvocationSnapshotPolicy as validSnapshotPolicy,
} from './invocationCommon';

export type McpRiskTier = 'benign' | 'sensitive' | 'destructive';
export type McpDecisionStatus = 'allow' | 'deny' | 'escalate';
export type McpInvocationStatus =
  | 'authorized' | 'dispatched' | 'verified' | 'failed'
  | 'unverified' | 'aborted' | 'expired';
export type McpReceiptSource = 'independent-observer' | 'executor-self-report';
export type McpReceiptStatus = 'verified' | 'failed' | 'unverified';

export type McpReasonCode =
  | 'disabled' | 'invalid-policy' | 'invalid-tool' | 'tool-not-allowed' | 'tool-not-found'
  | 'action-not-supported' | 'surface-mismatch' | 'session-mismatch' | 'lifecycle-mismatch'
  | 'invalid-request' | 'invalid-time' | 'invocation-expired' | 'argument-too-large'
  | 'argument-invalid' | 'sensitive-argument' | 'risk-denied' | 'approval-required'
  | 'approval-mismatch' | 'approval-expired' | 'invocation-replay' | 'capacity-exceeded'
  | 'invalid-transition' | 'invocation-not-found' | 'receipt-invalid' | 'receipt-stale'
  | 'receipt-not-independent' | 'verified' | 'failed' | 'unverified' | 'aborted' | 'expired';

export interface McpActionIdentity {
  kind: string;
  targetDigest: string | null;
  payloadDigest: string | null;
  surface: string | null;
  sessionDigest: string;
}

export interface McpToolInput {
  id: string;
  serverId: string;
  supportedActionKinds: string[];
  riskTier: McpRiskTier;
  sideEffect: boolean;
  verifiable: boolean;
  allowedSurfaces: string[];
  approvalScopeDigest: string | null;
  allowSensitiveArguments: boolean;
  maxArgumentBytes: number;
  provenance: string[];
}

export interface McpTool extends McpToolInput {
  digest: string;
}

export interface McpPolicyInput {
  version: 1;
  enabled: boolean;
  allowedToolIds: string[];
  allowedSurfaces: string[];
  allowedSessionDigests: string[];
  allowedRiskTiers: McpRiskTier[];
  allowedLifecycleRunIdDigests: string[];
  requireApprovalForSideEffects: boolean;
  maxArgumentBytes: number;
  maxResponseBytes: number;
  maxInvocations: number;
  maxReceiptAgeMs: number;
  requireIndependentReceipt: boolean;
}

export interface McpPolicy extends McpPolicyInput {
  digest: string;
}

export interface McpApprovalAttestation {
  tokenDigest: string;
  scopeDigest: string;
  expiresAt: number;
}

export interface McpInvocationRequest {
  toolId: string;
  action: McpActionIdentity;
  arguments: Record<string, unknown>;
  lifecycleRunIdDigest: string;
  /** Optional host-owned world observation binding; never model-authored. */
  observationDigest?: string;
  evidenceRefs: string[];
  requestedAt: number;
  expiresAt: number;
  approval?: McpApprovalAttestation;
}

export interface McpInvocationDecision {
  invocationId: string | null;
  status: McpDecisionStatus;
  reasonCodes: McpReasonCode[];
  toolDigest: string | null;
  actionDigest: string;
  argumentDigest: string;
  argumentKeyCount: number;
  argumentBytes: number;
  sensitiveArguments: boolean;
  createdAt: number;
  expiresAt: number;
  digest: string;
}

export interface McpBoundaryResult {
  ok: boolean;
  reasonCode?: McpReasonCode;
}

export interface McpDispatchInput {
  invocationId: string;
  at: number;
  action: McpActionIdentity;
  lifecycleRunIdDigest: string;
}

export interface McpReceiptInput {
  invocationId: string;
  action: McpActionIdentity;
  lifecycleRunIdDigest: string;
  source: McpReceiptSource;
  status: McpReceiptStatus;
  resultDigest: string;
  resultBytes: number;
  revision: string;
  observedAt: number;
  evidenceRefs: string[];
}

export interface McpReceipt {
  invocationId: string;
  source: McpReceiptSource;
  status: McpReceiptStatus;
  reasonCode: McpReasonCode;
  resultDigest: string;
  resultBytes: number;
  revision: string;
  observedAt: number;
  settledAt: number;
  evidenceRefs: string[];
  digest: string;
}

export interface McpInvocationSummary {
  tools: number;
  invocations: number;
  authorized: number;
  dispatched: number;
  verified: number;
  failed: number;
  unverified: number;
  aborted: number;
  expired: number;
  lastReasonCode: McpReasonCode | null;
}

export interface McpInvocationSnapshot {
  version: 1;
  secretSafe: true;
  authority: 'observation-and-enforcement-only';
  policy: {
    version: 1;
    digest: string;
    enabled: boolean;
    allowedToolIds: string[];
    allowedSurfaces: string[];
    allowedSessionDigests: string[];
    allowedRiskTiers: McpRiskTier[];
    allowedLifecycleRunIdDigests: string[];
    requireApprovalForSideEffects: boolean;
    maxArgumentBytes: number;
    maxResponseBytes: number;
    maxInvocations: number;
    maxReceiptAgeMs: number;
    requireIndependentReceipt: boolean;
  };
  tools: Array<{
    id: string;
    digest: string;
    serverId: string;
    supportedActionKinds: string[];
    riskTier: McpRiskTier;
    sideEffect: boolean;
    verifiable: boolean;
    allowedSurfaces: string[];
    approvalScopeDigest: string | null;
    allowSensitiveArguments: boolean;
    maxArgumentBytes: number;
    provenance: string[];
  }>;
  invocations: Array<{
    invocationId: string;
    toolId: string;
    toolDigest: string;
    actionDigest: string;
    argumentDigest: string;
    observationDigest: string | null;
    lifecycleRunIdDigest: string;
    argumentKeyCount: number;
    argumentBytes: number;
    sensitiveArguments: boolean;
    status: McpInvocationStatus;
    createdAt: number;
    expiresAt: number;
    settledAt: number | null;
    toolDispatches: number;
    receiptDigest: string | null;
  }>;
  receipts: McpReceipt[];
  summary: McpInvocationSummary;
  diagnostics: Array<{ code: McpReasonCode; invocationId?: string; toolId?: string }>;
  /** Internal binding for summary/diagnostics/stats; not an authenticity signature. */
  auditDigest: string;
  stats: {
    registers: number;
    authorizations: number;
    boundaries: number;
    settlements: number;
    aborts: number;
    omittedDiagnostics: number;
  };
  digest: string;
}

export interface McpInvocationLedgerPort {
  registerTool(tool: McpToolInput): { ok: boolean; reason?: McpReasonCode; digest?: string };
  getTool(toolId: string): McpTool | undefined;
  authorize(request: McpInvocationRequest): McpInvocationDecision;
  markDispatched(input: McpDispatchInput): McpBoundaryResult;
  settle(input: McpReceiptInput & { now: number }): McpReceipt | null;
  abort(input: McpDispatchInput): McpReceipt | null;
  summary(): McpInvocationSummary;
  snapshot(): McpInvocationSnapshot;
  reset(): void;
}

const MAX_TOOLS = 128;
const MAX_INVOCATIONS = 4_096;
const MAX_DIAGNOSTICS = 64;
const MAX_ARGUMENT_BYTES = 65_536;
const MAX_RESPONSE_BYTES = 1_048_576;
const MAX_ARGUMENT_DEPTH = 16;
const MAX_ARGUMENT_ITEMS = 64;
const MAX_STRING_CHARS = 4_096;
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const INVOCATION_ID_RE = /^mcp-[0-9a-f]{64}$/;
const CONTROL_RE = /[\u0000-\u001f\u007f]/;
const RISK_TIERS = new Set<McpRiskTier>(['benign', 'sensitive', 'destructive']);
const INVOCATION_STATUSES = new Set<McpInvocationStatus>([
  'authorized', 'dispatched', 'verified', 'failed', 'unverified', 'aborted', 'expired',
]);
const RECEIPT_STATUSES = new Set<McpReceiptStatus>(['verified', 'failed', 'unverified']);
const RECEIPT_SOURCES = new Set<McpReceiptSource>(['independent-observer', 'executor-self-report']);
const REASON_CODES = new Set<McpReasonCode>([
  'disabled', 'invalid-policy', 'invalid-tool', 'tool-not-allowed', 'tool-not-found',
  'action-not-supported', 'surface-mismatch', 'session-mismatch', 'lifecycle-mismatch',
  'invalid-request', 'invalid-time', 'invocation-expired', 'argument-too-large',
  'argument-invalid', 'sensitive-argument', 'risk-denied', 'approval-required',
  'approval-mismatch', 'approval-expired', 'invocation-replay', 'capacity-exceeded',
  'invalid-transition', 'invocation-not-found', 'receipt-invalid', 'receipt-stale',
  'receipt-not-independent', 'verified', 'failed', 'unverified', 'aborted', 'expired',
]);
const SENSITIVE_KEY_RE = /^(?:password|passwd|token|secret|api[_-]?key|authorization|cookie|credential|private[_-]?key)$/i;

function normalizeToolInput(value: unknown): McpToolInput | null {
  if (!isRecord(value) || !exactKeys(value, [
    'id', 'serverId', 'supportedActionKinds', 'riskTier', 'sideEffect', 'verifiable',
    'allowedSurfaces', 'approvalScopeDigest', 'allowSensitiveArguments', 'maxArgumentBytes', 'provenance',
  ])) return null;
  const id = typeof value.id === 'string' ? value.id.trim() : '';
  const serverId = typeof value.serverId === 'string' ? value.serverId.trim() : '';
  const supportedActionKinds = cleanStringList(value.supportedActionKinds, 32, 64);
  const allowedSurfaces = cleanStringList(value.allowedSurfaces, 32, 256);
  const provenance = cleanStringList(value.provenance, 32, 256, true);
  if (!ID_RE.test(id) || !ID_RE.test(serverId) || supportedActionKinds === null || allowedSurfaces === null
      || provenance === null || typeof value.riskTier !== 'string' || !RISK_TIERS.has(value.riskTier as McpRiskTier)
      || typeof value.sideEffect !== 'boolean' || typeof value.verifiable !== 'boolean'
      || (value.sideEffect && !value.verifiable)
      || !(value.approvalScopeDigest === null || validDigest(value.approvalScopeDigest))
      || typeof value.allowSensitiveArguments !== 'boolean' || !safeCount(value.maxArgumentBytes)
      || value.maxArgumentBytes < 1 || value.maxArgumentBytes > MAX_ARGUMENT_BYTES) return null;
  return {
    id,
    serverId,
    supportedActionKinds,
    riskTier: value.riskTier as McpRiskTier,
    sideEffect: value.sideEffect,
    verifiable: value.verifiable,
    allowedSurfaces,
    approvalScopeDigest: value.approvalScopeDigest,
    allowSensitiveArguments: value.allowSensitiveArguments,
    maxArgumentBytes: value.maxArgumentBytes,
    provenance,
  };
}

function inspectArguments(value: unknown, maxBytes: number): {
  valid: boolean;
  ok: boolean;
  canonical: string;
  bytes: number;
  keyCount: number;
  sensitive: boolean;
} {
  const empty = { valid: false, ok: false, canonical: 'null', bytes: 0, keyCount: 0, sensitive: false };
  if (!isRecord(value)) return empty;
  let sensitive = false;
  let items = 0;
  const seen = new WeakSet<object>();
  const walk = (item: unknown, depth: number): boolean => {
    if (depth > MAX_ARGUMENT_DEPTH || ++items > MAX_ARGUMENT_ITEMS) return false;
    if (item === null || typeof item === 'boolean') return true;
    if (typeof item === 'string') return item.length <= MAX_STRING_CHARS && !CONTROL_RE.test(item);
    if (typeof item === 'number') return Number.isFinite(item);
    if (typeof item !== 'object') return false;
    if (seen.has(item)) return false;
    seen.add(item);
    try {
      if (Array.isArray(item)) {
        for (let index = 0; index < item.length; index += 1) {
          if (!Object.hasOwn(item, index) || !walk(item[index], depth + 1)) return false;
        }
        return true;
      }
      for (const key of Object.keys(item)) {
        if (SENSITIVE_KEY_RE.test(key)) sensitive = true;
        if (!walk((item as Record<string, unknown>)[key], depth + 1)) return false;
      }
      return true;
    } finally {
      seen.delete(item);
    }
  };
  try {
    if (!walk(value, 0)) return { ...empty, sensitive };
    const canonical = canonicalJson(value);
    const bytes = Buffer.byteLength(canonical, 'utf8');
    return { valid: true, ok: bytes <= maxBytes, canonical, bytes, keyCount: Object.keys(value).length, sensitive };
  } catch {
    return { ...empty, sensitive };
  }
}

function decisionDigest(value: Omit<McpInvocationDecision, 'digest'>): string {
  return digest(value);
}

function receiptDigest(value: Omit<McpReceipt, 'digest'>): string {
  return digest(value);
}

function snapshotDigest(value: Omit<McpInvocationSnapshot, 'digest'>): string {
  return digest(value);
}

function validDispatchInput(value: unknown): value is McpDispatchInput {
  return isRecord(value) && exactKeys(value, ['invocationId', 'at', 'action', 'lifecycleRunIdDigest'])
    && typeof value.invocationId === 'string' && INVOCATION_ID_RE.test(value.invocationId)
    && safeCount(value.at) && validActionIdentity(value.action) && validDigest(value.lifecycleRunIdDigest);
}

function validSettlementInput(value: unknown): value is McpReceiptInput & { now: number } {
  return isRecord(value) && exactKeys(value, [
    'invocationId', 'action', 'lifecycleRunIdDigest', 'source', 'status', 'resultDigest',
    'resultBytes', 'revision', 'observedAt', 'evidenceRefs', 'now',
  ]) && typeof value.invocationId === 'string' && INVOCATION_ID_RE.test(value.invocationId)
    && validActionIdentity(value.action) && validDigest(value.lifecycleRunIdDigest)
    && typeof value.source === 'string' && RECEIPT_SOURCES.has(value.source as McpReceiptSource)
    && typeof value.status === 'string' && RECEIPT_STATUSES.has(value.status as McpReceiptStatus)
    && validDigest(value.resultDigest) && safeCount(value.resultBytes) && validDigest(value.revision)
    && safeCount(value.observedAt) && validEvidenceRefs(value.evidenceRefs) && safeCount(value.now);
}

const DISABLED_POLICY_INPUT: McpPolicyInput = {
  version: 1,
  enabled: false,
  allowedToolIds: [],
  allowedSurfaces: [],
  allowedSessionDigests: [],
  allowedRiskTiers: [],
  allowedLifecycleRunIdDigests: [],
  requireApprovalForSideEffects: true,
  maxArgumentBytes: MAX_ARGUMENT_BYTES,
  maxResponseBytes: MAX_RESPONSE_BYTES,
  maxInvocations: MAX_INVOCATIONS,
  maxReceiptAgeMs: 60_000,
  requireIndependentReceipt: true,
};

interface StoredInvocation {
  invocationId: string;
  toolId: string;
  toolDigest: string;
  action: McpActionIdentity;
  actionDigest: string;
  argumentDigest: string;
  observationDigest: string | null;
  argumentKeyCount: number;
  argumentBytes: number;
  sensitiveArguments: boolean;
  lifecycleRunIdDigest: string;
  evidenceRefs: string[];
  status: McpInvocationStatus;
  createdAt: number;
  expiresAt: number;
  settledAt: number | null;
  toolDispatches: number;
  receiptDigest: string | null;
}

export interface McpInvocationLedgerOptions {
  now?: () => number;
  maxTools?: number;
  maxDiagnostics?: number;
}

export class McpInvocationLedger implements McpInvocationLedgerPort {
  private readonly policy: McpPolicy;
  private readonly now: () => number;
  private readonly maxTools: number;
  private readonly maxDiagnostics: number;
  private readonly tools = new Map<string, McpTool>();
  private readonly invocations = new Map<string, StoredInvocation>();
  private readonly receipts = new Map<string, McpReceipt>();
  private diagnostics: Array<{ code: McpReasonCode; invocationId?: string; toolId?: string }> = [];
  private lastReasonCode: McpReasonCode | null = null;
  private stats = {
    registers: 0,
    authorizations: 0,
    boundaries: 0,
    settlements: 0,
    aborts: 0,
    omittedDiagnostics: 0,
  };

  constructor(policy: McpPolicyInput = DISABLED_POLICY_INPUT, options: McpInvocationLedgerOptions = {}) {
    const normalized = normalizePolicyInput(policy);
    if (normalized === null) throw new TypeError('invalid MCP invocation policy');
    this.policy = Object.freeze({ ...normalized, digest: digest(normalized) });
    this.now = options.now ?? (() => 0);
    this.maxTools = boundedCount(options.maxTools, MAX_TOOLS, MAX_TOOLS);
    this.maxDiagnostics = boundedCount(options.maxDiagnostics, MAX_DIAGNOSTICS, MAX_DIAGNOSTICS);
  }

  registerTool(tool: McpToolInput): { ok: boolean; reason?: McpReasonCode; digest?: string } {
    this.stats.registers += 1;
    const normalized = normalizeToolInput(tool);
    if (normalized === null) return { ok: false, reason: 'invalid-tool' };
    const toolDigest = digest(normalized);
    const existing = this.tools.get(normalized.id);
    if (existing !== undefined) {
      return existing.digest === toolDigest
        ? { ok: true, digest: toolDigest }
        : { ok: false, reason: 'invalid-tool' };
    }
    if (this.tools.size >= this.maxTools) return { ok: false, reason: 'invalid-tool' };
    this.tools.set(normalized.id, { ...normalized, digest: toolDigest });
    return { ok: true, digest: toolDigest };
  }

  getTool(toolId: string): McpTool | undefined {
    const tool = this.tools.get(toolId);
    return tool === undefined ? undefined : {
      ...tool,
      supportedActionKinds: [...tool.supportedActionKinds],
      allowedSurfaces: [...tool.allowedSurfaces],
      provenance: [...tool.provenance],
    };
  }

  authorize(request: McpInvocationRequest): McpInvocationDecision {
    this.stats.authorizations += 1;
    const observedNow = this.now();
    const now = safeCount(observedNow) ? observedNow : 0;
    const actionDigest = validActionIdentity(request?.action) ? digest(request.action) : digest({ invalidAction: true });
    const inspected = inspectArguments(request?.arguments, this.policy.maxArgumentBytes);
    const argumentDigest = inspected.valid ? digest({ canonical: inspected.canonical }) : digest({ invalidArguments: true });
    const tool = typeof request?.toolId === 'string' ? this.tools.get(request.toolId) : undefined;
    const base = {
      toolDigest: tool?.digest ?? null,
      actionDigest,
      argumentDigest,
      argumentKeyCount: inspected.keyCount,
      argumentBytes: inspected.bytes,
      sensitiveArguments: inspected.sensitive,
      createdAt: safeCount(request?.requestedAt) ? request.requestedAt : now,
      expiresAt: safeCount(request?.expiresAt) ? request.expiresAt : now,
    };
    const deny = (code: McpReasonCode, status: McpDecisionStatus = 'deny'): McpInvocationDecision => {
      const diagnosticToolId = typeof request?.toolId === 'string' && ID_RE.test(request.toolId)
        ? request.toolId
        : undefined;
      this.note(code, undefined, diagnosticToolId);
      const body: Omit<McpInvocationDecision, 'digest'> = {
        ...base, invocationId: null, status, reasonCodes: [code],
      };
      return { ...body, digest: decisionDigest(body) };
    };
    if (!validInvocationRequest(request)) return deny('invalid-request');
    if (!safeCount(observedNow)) return deny('invalid-time');
    if (!this.policy.enabled) return deny('disabled');
    if (tool === undefined) return deny('tool-not-found');
    if (!this.policy.allowedToolIds.includes(tool.id)) return deny('tool-not-allowed');
    if (!tool.supportedActionKinds.includes(request.action.kind)) return deny('action-not-supported');
    if (request.action.surface === null || !this.policy.allowedSurfaces.includes(request.action.surface)
        || !tool.allowedSurfaces.includes(request.action.surface)) return deny('surface-mismatch');
    if (!this.policy.allowedSessionDigests.includes(request.action.sessionDigest)) return deny('session-mismatch');
    if (!this.policy.allowedLifecycleRunIdDigests.includes(request.lifecycleRunIdDigest)) return deny('lifecycle-mismatch');
    if (!this.policy.allowedRiskTiers.includes(tool.riskTier)) return deny('risk-denied');
    const argumentLimit = Math.min(this.policy.maxArgumentBytes, tool.maxArgumentBytes);
    const checked = inspectArguments(request.arguments, argumentLimit);
    if (!checked.valid) return deny('argument-invalid');
    if (!checked.ok) return deny('argument-too-large');
    if (checked.sensitive && !tool.allowSensitiveArguments) return deny('sensitive-argument');
    const approvalRequired = (tool.sideEffect && this.policy.requireApprovalForSideEffects)
      || tool.approvalScopeDigest !== null;
    if (approvalRequired && request.approval === undefined) return deny('approval-required', 'escalate');
    if (request.approval !== undefined) {
      if (request.approval.expiresAt <= now) return deny('approval-expired');
      if (tool.approvalScopeDigest !== null && request.approval.scopeDigest !== tool.approvalScopeDigest) {
        return deny('approval-mismatch');
      }
    }
    if (request.requestedAt > now) return deny('invalid-time');
    if (now >= request.expiresAt) return deny('invocation-expired');
    const invocationId = `mcp-${digest({
      toolDigest: tool.digest,
      actionDigest,
      argumentDigest,
      observationDigest: request.observationDigest ?? null,
      lifecycleRunIdDigest: request.lifecycleRunIdDigest,
    })}`;
    if (this.invocations.has(invocationId)) return deny('invocation-replay');
    if (!this.makeRoom()) return deny('capacity-exceeded');
    const body = {
      invocationId,
      status: 'allow' as const,
      reasonCodes: [] as McpReasonCode[],
      ...base,
    };
    const decision: McpInvocationDecision = { ...body, digest: decisionDigest(body) };
    this.invocations.set(invocationId, {
      invocationId,
      toolId: tool.id,
      toolDigest: tool.digest,
      action: { ...request.action },
      actionDigest,
      argumentDigest,
      observationDigest: request.observationDigest ?? null,
      argumentKeyCount: checked.keyCount,
      argumentBytes: checked.bytes,
      sensitiveArguments: checked.sensitive,
      lifecycleRunIdDigest: request.lifecycleRunIdDigest,
      evidenceRefs: [...request.evidenceRefs],
      status: 'authorized',
      createdAt: request.requestedAt,
      expiresAt: request.expiresAt,
      settledAt: null,
      toolDispatches: 0,
      receiptDigest: null,
    });
    this.lastReasonCode = null;
    return decision;
  }

  markDispatched(input: McpDispatchInput): McpBoundaryResult {
    if (!validDispatchInput(input)) return { ok: false, reasonCode: 'invalid-request' };
    const invocation = this.invocations.get(input.invocationId);
    if (invocation === undefined) return { ok: false, reasonCode: 'invocation-not-found' };
    if (invocation.status !== 'authorized') return { ok: false, reasonCode: 'invalid-transition' };
    if (input.at >= invocation.expiresAt) {
      invocation.status = 'expired';
      invocation.settledAt = input.at;
      this.note('invocation-expired', input.invocationId, invocation.toolId);
      return { ok: false, reasonCode: 'invocation-expired' };
    }
    if (input.at < invocation.createdAt) return { ok: false, reasonCode: 'invalid-time' };
    if (digest(input.action) !== invocation.actionDigest
        || input.lifecycleRunIdDigest !== invocation.lifecycleRunIdDigest) {
      this.note('lifecycle-mismatch', input.invocationId, invocation.toolId);
      return { ok: false, reasonCode: 'lifecycle-mismatch' };
    }
    invocation.status = 'dispatched';
    invocation.toolDispatches = 1;
    this.stats.boundaries += 1;
    return { ok: true };
  }

  settle(input: McpReceiptInput & { now: number }): McpReceipt | null {
    if (!validSettlementInput(input)) {
      this.note('receipt-invalid');
      return null;
    }
    const invocation = this.invocations.get(input.invocationId);
    if (invocation === undefined) {
      this.note('invocation-not-found', input.invocationId);
      return null;
    }
    if (invocation.status !== 'dispatched') {
      this.note('invalid-transition', input.invocationId, invocation.toolId);
      return null;
    }
    let reason: McpReasonCode;
    let status: McpReceiptStatus;
    if (digest(input.action) !== invocation.actionDigest
        || input.lifecycleRunIdDigest !== invocation.lifecycleRunIdDigest) {
      reason = 'lifecycle-mismatch';
      status = 'unverified';
    } else if (input.resultBytes > this.policy.maxResponseBytes || input.observedAt > input.now
        || input.now - input.observedAt > this.policy.maxReceiptAgeMs) {
      reason = input.observedAt > input.now || input.now - input.observedAt > this.policy.maxReceiptAgeMs
        ? 'receipt-stale' : 'receipt-invalid';
      status = 'unverified';
    } else if (this.policy.requireIndependentReceipt && input.source !== 'independent-observer') {
      reason = 'receipt-not-independent';
      status = 'unverified';
    } else if (input.status === 'verified' && !this.tools.get(invocation.toolId)?.verifiable) {
      reason = 'receipt-invalid';
      status = 'unverified';
    } else if (input.status === 'failed') {
      reason = 'failed';
      status = 'failed';
    } else if (input.status === 'unverified') {
      reason = 'unverified';
      status = 'unverified';
    } else {
      reason = 'verified';
      status = 'verified';
    }
    const body: Omit<McpReceipt, 'digest'> = {
      invocationId: input.invocationId,
      source: input.source,
      status,
      reasonCode: reason,
      resultDigest: input.resultDigest,
      resultBytes: input.resultBytes,
      revision: input.revision,
      observedAt: input.observedAt,
      settledAt: input.now,
      evidenceRefs: [...input.evidenceRefs],
    };
    const receipt: McpReceipt = { ...body, digest: receiptDigest(body) };
    this.receipts.set(input.invocationId, receipt);
    invocation.status = status;
    invocation.settledAt = input.now;
    invocation.receiptDigest = receipt.digest;
    this.stats.settlements += 1;
    this.note(reason, input.invocationId, invocation.toolId);
    return receipt;
  }

  abort(input: McpDispatchInput): McpReceipt | null {
    if (!validDispatchInput(input)) return null;
    const invocation = this.invocations.get(input.invocationId);
    if (invocation === undefined || invocation.status !== 'authorized' || input.at < invocation.createdAt) return null;
    if (digest(input.action) !== invocation.actionDigest
        || input.lifecycleRunIdDigest !== invocation.lifecycleRunIdDigest) return null;
    const expired = input.at >= invocation.expiresAt;
    const body = {
      invocationId: input.invocationId,
      source: 'executor-self-report' as const,
      status: 'unverified' as const,
      reasonCode: expired ? 'expired' as const : 'aborted' as const,
      resultDigest: digest({ aborted: input.invocationId, at: input.at }),
      resultBytes: 0,
      revision: digest({ abort: input.invocationId, at: input.at }),
      observedAt: input.at,
      settledAt: input.at,
      evidenceRefs: [],
    };
    const receipt: McpReceipt = { ...body, digest: receiptDigest(body) };
    this.receipts.set(input.invocationId, receipt);
    invocation.status = expired ? 'expired' : 'aborted';
    invocation.settledAt = input.at;
    invocation.receiptDigest = receipt.digest;
    this.stats.aborts += 1;
    this.note(receipt.reasonCode, input.invocationId, invocation.toolId);
    return receipt;
  }

  summary(): McpInvocationSummary {
    const counts: Record<McpInvocationStatus, number> = {
      authorized: 0, dispatched: 0, verified: 0, failed: 0,
      unverified: 0, aborted: 0, expired: 0,
    };
    for (const invocation of this.invocations.values()) counts[invocation.status] += 1;
    return {
      tools: this.tools.size,
      invocations: this.invocations.size,
      authorized: counts.authorized,
      dispatched: counts.dispatched,
      verified: counts.verified,
      failed: counts.failed,
      unverified: counts.unverified,
      aborted: counts.aborted,
      expired: counts.expired,
      lastReasonCode: this.lastReasonCode,
    };
  }

  snapshot(): McpInvocationSnapshot {
    const tools = [...this.tools.values()].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
      .map(tool => ({ ...tool, supportedActionKinds: [...tool.supportedActionKinds], allowedSurfaces: [...tool.allowedSurfaces], provenance: [...tool.provenance] }));
    const invocations = [...this.invocations.values()]
      .sort((a, b) => a.createdAt - b.createdAt || (a.invocationId < b.invocationId ? -1 : a.invocationId > b.invocationId ? 1 : 0))
      .map(invocation => ({
        invocationId: invocation.invocationId,
        toolId: invocation.toolId,
        toolDigest: invocation.toolDigest,
        actionDigest: invocation.actionDigest,
        argumentDigest: invocation.argumentDigest,
        observationDigest: invocation.observationDigest,
        lifecycleRunIdDigest: invocation.lifecycleRunIdDigest,
        argumentKeyCount: invocation.argumentKeyCount,
        argumentBytes: invocation.argumentBytes,
        sensitiveArguments: invocation.sensitiveArguments,
        status: invocation.status,
        createdAt: invocation.createdAt,
        expiresAt: invocation.expiresAt,
        settledAt: invocation.settledAt,
        toolDispatches: invocation.toolDispatches,
        receiptDigest: invocation.receiptDigest,
      }));
    const receipts = [...this.receipts.values()]
      .sort((a, b) => a.settledAt - b.settledAt || (a.invocationId < b.invocationId ? -1 : a.invocationId > b.invocationId ? 1 : 0))
      .map(receipt => ({ ...receipt, evidenceRefs: [...receipt.evidenceRefs] }));
    const summary = this.summary();
    const diagnostics = this.diagnostics.map(item => ({ ...item }));
    const stats = { ...this.stats };
    const auditDigest = digest({ summary, diagnostics, stats });
    const body = {
      version: 1 as const,
      secretSafe: true as const,
      authority: 'observation-and-enforcement-only' as const,
      policy: {
        version: 1 as const,
        digest: this.policy.digest,
        enabled: this.policy.enabled,
        allowedToolIds: [...this.policy.allowedToolIds],
        allowedSurfaces: [...this.policy.allowedSurfaces],
        allowedSessionDigests: [...this.policy.allowedSessionDigests],
        allowedRiskTiers: [...this.policy.allowedRiskTiers],
        allowedLifecycleRunIdDigests: [...this.policy.allowedLifecycleRunIdDigests],
        requireApprovalForSideEffects: this.policy.requireApprovalForSideEffects,
        maxArgumentBytes: this.policy.maxArgumentBytes,
        maxResponseBytes: this.policy.maxResponseBytes,
        maxInvocations: this.policy.maxInvocations,
        maxReceiptAgeMs: this.policy.maxReceiptAgeMs,
        requireIndependentReceipt: this.policy.requireIndependentReceipt,
      },
      tools,
      invocations,
      receipts,
      summary,
      diagnostics,
      auditDigest,
      stats,
    };
    return { ...body, digest: snapshotDigest(body) };
  }

  reset(): void {
    this.invocations.clear();
    this.receipts.clear();
    this.diagnostics = [];
    this.lastReasonCode = null;
    this.stats = {
      registers: 0,
      authorizations: 0,
      boundaries: 0,
      settlements: 0,
      aborts: 0,
      omittedDiagnostics: 0,
    };
  }

  private makeRoom(): boolean {
    return this.invocations.size < this.policy.maxInvocations;
  }

  private note(code: McpReasonCode, invocationId?: string, toolId?: string): void {
    this.lastReasonCode = code;
    const item: { code: McpReasonCode; invocationId?: string; toolId?: string } = { code };
    if (invocationId !== undefined) item.invocationId = invocationId;
    if (toolId !== undefined) item.toolId = toolId;
    if (this.diagnostics.length >= this.maxDiagnostics) {
      this.diagnostics.shift();
      this.stats.omittedDiagnostics += 1;
    }
    this.diagnostics.push(item);
  }
}

function validSnapshotTool(value: unknown): value is McpInvocationSnapshot['tools'][number] {
  if (!isRecord(value) || !exactKeys(value, [
    'id', 'digest', 'serverId', 'supportedActionKinds', 'riskTier', 'sideEffect', 'verifiable',
    'allowedSurfaces', 'approvalScopeDigest', 'allowSensitiveArguments', 'maxArgumentBytes', 'provenance',
  ]) || !validDigest(value.digest)) return false;
  const { digest: snapshotToolDigest, ...input } = value;
  const normalized = normalizeToolInput(input);
  return normalized !== null && digest(normalized) === snapshotToolDigest && digest(input) === digest(normalized);
}

function validSnapshotInvocation(value: unknown): value is McpInvocationSnapshot['invocations'][number] {
  if (!isRecord(value) || !exactKeys(value, [
    'invocationId', 'toolId', 'toolDigest', 'actionDigest', 'argumentDigest', 'observationDigest',
    'lifecycleRunIdDigest', 'argumentKeyCount', 'argumentBytes', 'sensitiveArguments', 'status',
    'createdAt', 'expiresAt', 'settledAt', 'toolDispatches', 'receiptDigest',
  ]) || typeof value.invocationId !== 'string' || !INVOCATION_ID_RE.test(value.invocationId)
    || typeof value.toolId !== 'string' || !ID_RE.test(value.toolId) || !validDigest(value.toolDigest)
    || !validDigest(value.actionDigest) || !validDigest(value.argumentDigest)
    || (value.observationDigest !== null && !validDigest(value.observationDigest))
    || !validDigest(value.lifecycleRunIdDigest)
    || !safeCount(value.argumentKeyCount) || value.argumentKeyCount > MAX_ARGUMENT_ITEMS
    || !safeCount(value.argumentBytes) || typeof value.sensitiveArguments !== 'boolean' || typeof value.status !== 'string'
    || !INVOCATION_STATUSES.has(value.status as McpInvocationStatus) || !safeCount(value.createdAt)
    || !safeCount(value.expiresAt) || value.expiresAt <= value.createdAt
    || (value.settledAt !== null && !safeCount(value.settledAt))
    || (value.toolDispatches !== 0 && value.toolDispatches !== 1)
    || (value.receiptDigest !== null && !validDigest(value.receiptDigest))) return false;
  const expectedInvocationId = `mcp-${digest({
    toolDigest: value.toolDigest,
    actionDigest: value.actionDigest,
    argumentDigest: value.argumentDigest,
    observationDigest: value.observationDigest,
    lifecycleRunIdDigest: value.lifecycleRunIdDigest,
  })}`;
  return value.invocationId === expectedInvocationId;
}

function validSnapshotReceipt(value: unknown): value is McpReceipt {
  if (!isRecord(value) || !exactKeys(value, [
    'invocationId', 'source', 'status', 'reasonCode', 'resultDigest', 'resultBytes', 'revision',
    'observedAt', 'settledAt', 'evidenceRefs', 'digest',
  ]) || !validDigest(value.digest)) return false;
  if (typeof value.invocationId !== 'string' || !INVOCATION_ID_RE.test(value.invocationId)
      || typeof value.source !== 'string' || !RECEIPT_SOURCES.has(value.source as McpReceiptSource)
      || typeof value.status !== 'string' || !RECEIPT_STATUSES.has(value.status as McpReceiptStatus)
      || typeof value.reasonCode !== 'string' || !REASON_CODES.has(value.reasonCode as McpReasonCode)
      || !validDigest(value.resultDigest) || !safeCount(value.resultBytes) || !validDigest(value.revision)
      || !safeCount(value.observedAt) || !safeCount(value.settledAt) || !validEvidenceRefs(value.evidenceRefs)) return false;
  const { digest: snapshotReceiptDigest, ...body } = value;
  return receiptDigest(body as Omit<McpReceipt, 'digest'>) === snapshotReceiptDigest;
}

function validSnapshotSummary(value: unknown): value is McpInvocationSummary {
  return isRecord(value) && exactKeys(value, [
    'tools', 'invocations', 'authorized', 'dispatched', 'verified', 'failed', 'unverified',
    'aborted', 'expired', 'lastReasonCode',
  ]) && ['tools', 'invocations', 'authorized', 'dispatched', 'verified', 'failed', 'unverified', 'aborted', 'expired']
    .every(key => safeCount(value[key]))
    && (value.lastReasonCode === null || (typeof value.lastReasonCode === 'string'
      && REASON_CODES.has(value.lastReasonCode as McpReasonCode)));
}

export function verifyMcpInvocationSnapshot(snapshot: unknown): boolean {
  try {
    if (!isRecord(snapshot) || !exactKeys(snapshot, [
      'version', 'secretSafe', 'authority', 'policy', 'tools', 'invocations', 'receipts',
      'summary', 'diagnostics', 'auditDigest', 'stats', 'digest',
    ]) || snapshot.version !== 1 || snapshot.secretSafe !== true
        || snapshot.authority !== 'observation-and-enforcement-only' || !validDigest(snapshot.digest)
        || !validDigest(snapshot.auditDigest)
        || !validSnapshotPolicy(snapshot.policy) || !Array.isArray(snapshot.tools)
        || snapshot.tools.length > MAX_TOOLS || !snapshot.tools.every(validSnapshotTool)
        || !Array.isArray(snapshot.invocations) || snapshot.invocations.length > MAX_INVOCATIONS
        || snapshot.invocations.length > snapshot.policy.maxInvocations
        || (!snapshot.policy.enabled && snapshot.invocations.length !== 0)
        || !snapshot.invocations.every(validSnapshotInvocation) || !Array.isArray(snapshot.receipts)
        || snapshot.receipts.length > MAX_INVOCATIONS || !snapshot.receipts.every(validSnapshotReceipt)
        || !validSnapshotSummary(snapshot.summary) || !Array.isArray(snapshot.diagnostics)
        || snapshot.diagnostics.length > MAX_DIAGNOSTICS || !isRecord(snapshot.stats)) return false;
    const toolIds = new Set<string>();
    for (const tool of snapshot.tools) {
      if (toolIds.has(tool.id)) return false;
      toolIds.add(tool.id);
    }
    const toolsById = new Map(snapshot.tools.map(tool => [tool.id, tool]));
    const invocationIds = new Set<string>();
    for (const invocation of snapshot.invocations) {
      if (invocationIds.has(invocation.invocationId)) return false;
      invocationIds.add(invocation.invocationId);
      const tool = toolsById.get(invocation.toolId);
      if (tool === undefined || tool.digest !== invocation.toolDigest) return false;
      if (!snapshot.policy.allowedToolIds.includes(tool.id)
          || !snapshot.policy.allowedRiskTiers.includes(tool.riskTier)) return false;
      if (invocation.argumentBytes > Math.min(snapshot.policy.maxArgumentBytes, tool.maxArgumentBytes)) return false;
      const terminal = invocation.status === 'verified' || invocation.status === 'failed'
        || invocation.status === 'unverified' || invocation.status === 'aborted' || invocation.status === 'expired';
      if (terminal ? invocation.settledAt === null : invocation.settledAt !== null) return false;
      const expectedDispatches = invocation.status === 'dispatched' || invocation.status === 'verified'
        || invocation.status === 'failed' || invocation.status === 'unverified' ? 1 : 0;
      if (invocation.toolDispatches !== expectedDispatches) return false;
    }
    const receiptIds = new Set<string>();
    for (const receipt of snapshot.receipts) {
      if (receiptIds.has(receipt.invocationId)) return false;
      receiptIds.add(receipt.invocationId);
      if (receipt.resultBytes > snapshot.policy.maxResponseBytes) return false;
      const invocation = snapshot.invocations.find(item => item.invocationId === receipt.invocationId);
      if (invocation === undefined || invocation.receiptDigest !== receipt.digest
          || invocation.settledAt !== receipt.settledAt || receipt.settledAt < invocation.createdAt
          || receipt.observedAt > receipt.settledAt) return false;
      const tool = toolsById.get(invocation.toolId);
      if (tool === undefined) return false;
      if (receipt.status === 'verified' && (invocation.status !== 'verified' || !tool.verifiable
          || (snapshot.policy.requireIndependentReceipt && receipt.source !== 'independent-observer')
          || receipt.reasonCode !== 'verified')) return false;
      if (receipt.status === 'failed' && (invocation.status !== 'failed' || receipt.reasonCode !== 'failed')) return false;
      if (receipt.status === 'unverified' && (invocation.status !== 'unverified'
          && invocation.status !== 'aborted' && invocation.status !== 'expired')) return false;
      if (receipt.status === 'unverified' && (receipt.reasonCode === 'verified' || receipt.reasonCode === 'failed')) return false;
      if (invocation.status === 'aborted' && receipt.reasonCode !== 'aborted') return false;
      if (invocation.status === 'expired' && receipt.reasonCode !== 'expired') return false;
    }
    for (const invocation of snapshot.invocations) {
      if (invocation.receiptDigest !== null && !receiptIds.has(invocation.invocationId)) return false;
      if ((invocation.status === 'verified' || invocation.status === 'failed' || invocation.status === 'unverified'
          || invocation.status === 'aborted') && invocation.receiptDigest === null) return false;
    }
    for (const diagnostic of snapshot.diagnostics) {
      if (!isRecord(diagnostic) || typeof diagnostic.code !== 'string'
          || !REASON_CODES.has(diagnostic.code as McpReasonCode)
          || Object.keys(diagnostic).some(key => key !== 'code' && key !== 'invocationId' && key !== 'toolId')
          || (diagnostic.invocationId !== undefined && (typeof diagnostic.invocationId !== 'string'
            || !INVOCATION_ID_RE.test(diagnostic.invocationId)))
          || (diagnostic.toolId !== undefined && (typeof diagnostic.toolId !== 'string' || !ID_RE.test(diagnostic.toolId)))) return false;
    }
    const expectedLastReason = snapshot.diagnostics.length === 0
      ? null
      : snapshot.diagnostics[snapshot.diagnostics.length - 1]?.code ?? null;
    if (snapshot.summary.lastReasonCode !== expectedLastReason) return false;
    if (!exactKeys(snapshot.stats, [
      'registers', 'authorizations', 'boundaries', 'settlements', 'aborts', 'omittedDiagnostics',
    ]) || !Object.values(snapshot.stats).every(safeCount)) return false;
    const stats = snapshot.stats as McpInvocationSnapshot['stats'];
    const boundaryCount = snapshot.invocations.filter(invocation => invocation.toolDispatches === 1).length;
    const settledReceiptCount = snapshot.receipts.filter(receipt => receipt.reasonCode !== 'aborted' && receipt.reasonCode !== 'expired').length;
    const abortedReceiptCount = snapshot.receipts.length - settledReceiptCount;
    if (stats.authorizations < snapshot.invocations.length
        || stats.boundaries !== boundaryCount
        || stats.settlements !== settledReceiptCount
        || stats.aborts !== abortedReceiptCount) return false;
    if (digest({ summary: snapshot.summary, diagnostics: snapshot.diagnostics, stats }) !== snapshot.auditDigest) return false;
    const counts: Record<McpInvocationStatus, number> = {
      authorized: 0, dispatched: 0, verified: 0, failed: 0,
      unverified: 0, aborted: 0, expired: 0,
    };
    for (const invocation of snapshot.invocations) counts[invocation.status] += 1;
    const expectedSummary = {
      tools: snapshot.tools.length,
      invocations: snapshot.invocations.length,
      authorized: counts.authorized,
      dispatched: counts.dispatched,
      verified: counts.verified,
      failed: counts.failed,
      unverified: counts.unverified,
      aborted: counts.aborted,
      expired: counts.expired,
      lastReasonCode: snapshot.summary.lastReasonCode,
    };
    if (digest(expectedSummary) !== digest(snapshot.summary)) return false;
    const { digest: snapshotDigestValue, ...body } = snapshot;
    return snapshotDigest(body as Omit<McpInvocationSnapshot, 'digest'>) === snapshotDigestValue;
  } catch {
    return false;
  }
}
