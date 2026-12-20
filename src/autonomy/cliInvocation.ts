// Evidence-Bound CLI Invocation Core: deterministic, bounded, secret-safe tool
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

export type CliRiskTier = 'benign' | 'sensitive' | 'destructive';
export type CliDecisionStatus = 'allow' | 'deny' | 'escalate';
export type CliInvocationStatus =
  | 'authorized' | 'dispatched' | 'verified' | 'failed'
  | 'unverified' | 'aborted' | 'expired';
export type CliReceiptSource = 'independent-observer' | 'executor-self-report' | 'synthetic-fallback';
export type CliReceiptStatus = 'verified' | 'failed' | 'unverified';

export type CliReasonCode =
  | 'disabled' | 'invalid-policy' | 'invalid-tool' | 'tool-not-allowed' | 'tool-not-found'
  | 'action-not-supported' | 'surface-mismatch' | 'session-mismatch' | 'lifecycle-mismatch'
  | 'invalid-request' | 'invalid-time' | 'invocation-expired' | 'argument-too-large'
  | 'argument-invalid' | 'sensitive-argument' | 'risk-denied' | 'approval-required'
  | 'approval-mismatch' | 'approval-expired' | 'invocation-replay' | 'capacity-exceeded'
  | 'invalid-transition' | 'invocation-not-found' | 'receipt-invalid' | 'receipt-stale'
  | 'receipt-not-independent' | 'verified' | 'failed' | 'unverified' | 'aborted' | 'expired';

export interface CliActionIdentity {
  kind: string;
  targetDigest: string | null;
  payloadDigest: string | null;
  surface: string | null;
  sessionDigest: string;
}

export type CliArgumentType = 'string' | 'number' | 'integer' | 'boolean';

export interface CliArgumentSchema {
  type: CliArgumentType;
  required: boolean;
  min?: number;
  max?: number;
  minLength?: number;
  maxLength?: number;
  enum?: Array<string | number | boolean>;
}

export interface CliToolInput {
  id: string;
  executable: string;
  fixedArgs: string[];
  argumentOrder: string[];
  argumentSchema: Record<string, CliArgumentSchema>;
  cwd?: string;
  supportedActionKinds: string[];
  riskTier: CliRiskTier;
  sideEffect: boolean;
  verifiable: boolean;
  allowedSurfaces: string[];
  approvalScopeDigest: string | null;
  allowSensitiveArguments: boolean;
  maxArgumentBytes: number;
  provenance: string[];
}

export interface CliTool extends CliToolInput {
  digest: string;
  launchDigest: string;
  schemaDigest: string;
}

export interface CliSnapshotTool {
  id: string;
  digest: string;
  launchDigest: string;
  schemaDigest: string;
  argumentOrder: string[];
  supportedActionKinds: string[];
  riskTier: CliRiskTier;
  sideEffect: boolean;
  verifiable: boolean;
  allowedSurfaces: string[];
  approvalScopeDigest: string | null;
  allowSensitiveArguments: boolean;
  maxArgumentBytes: number;
  provenance: string[];
}

export interface CliPolicyInput {
  version: 1;
  enabled: boolean;
  allowedToolIds: string[];
  allowedSurfaces: string[];
  allowedSessionDigests: string[];
  allowedRiskTiers: CliRiskTier[];
  allowedLifecycleRunIdDigests: string[];
  requireApprovalForSideEffects: boolean;
  maxArgumentBytes: number;
  maxResponseBytes: number;
  maxInvocations: number;
  maxReceiptAgeMs: number;
  requireIndependentReceipt: boolean;
}

export interface CliPolicy extends CliPolicyInput {
  digest: string;
}

export interface CliApprovalAttestation {
  tokenDigest: string;
  scopeDigest: string;
  expiresAt: number;
}

export interface CliInvocationRequest {
  toolId: string;
  action: CliActionIdentity;
  arguments: Record<string, unknown>;
  lifecycleRunIdDigest: string;
  /** Optional host-owned world observation binding; never model-authored. */
  observationDigest?: string;
  evidenceRefs: string[];
  requestedAt: number;
  expiresAt: number;
  approval?: CliApprovalAttestation;
}

export interface CliInvocationDecision {
  invocationId: string | null;
  status: CliDecisionStatus;
  reasonCodes: CliReasonCode[];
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

export interface CliBoundaryResult {
  ok: boolean;
  reasonCode?: CliReasonCode;
}

export interface CliDispatchInput {
  invocationId: string;
  at: number;
  action: CliActionIdentity;
  lifecycleRunIdDigest: string;
}

export interface CliReceiptInput {
  invocationId: string;
  action: CliActionIdentity;
  lifecycleRunIdDigest: string;
  source: CliReceiptSource;
  status: CliReceiptStatus;
  resultDigest: string;
  resultBytes: number;
  revision: string;
  observedAt: number;
  evidenceRefs: string[];
}

export interface CliReceipt {
  invocationId: string;
  source: CliReceiptSource;
  status: CliReceiptStatus;
  reasonCode: CliReasonCode;
  resultDigest: string;
  resultBytes: number;
  revision: string;
  observedAt: number;
  settledAt: number;
  evidenceRefs: string[];
  digest: string;
}

export interface CliInvocationSummary {
  tools: number;
  invocations: number;
  authorized: number;
  dispatched: number;
  verified: number;
  failed: number;
  unverified: number;
  aborted: number;
  expired: number;
  lastReasonCode: CliReasonCode | null;
}

export interface CliInvocationSnapshot {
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
    allowedRiskTiers: CliRiskTier[];
    allowedLifecycleRunIdDigests: string[];
    requireApprovalForSideEffects: boolean;
    maxArgumentBytes: number;
    maxResponseBytes: number;
    maxInvocations: number;
    maxReceiptAgeMs: number;
    requireIndependentReceipt: boolean;
  };
  tools: CliSnapshotTool[];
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
    status: CliInvocationStatus;
    createdAt: number;
    expiresAt: number;
    settledAt: number | null;
    toolDispatches: number;
    receiptDigest: string | null;
  }>;
  receipts: CliReceipt[];
  summary: CliInvocationSummary;
  diagnostics: Array<{ code: CliReasonCode; invocationId?: string; toolId?: string }>;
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

export interface CliInvocationLedgerPort {
  registerTool(tool: CliToolInput): { ok: boolean; reason?: CliReasonCode; digest?: string };
  getTool(toolId: string): CliTool | undefined;
  authorize(request: CliInvocationRequest): CliInvocationDecision;
  markDispatched(input: CliDispatchInput): CliBoundaryResult;
  settle(input: CliReceiptInput & { now: number }): CliReceipt | null;
  abort(input: CliDispatchInput): CliReceipt | null;
  summary(): CliInvocationSummary;
  snapshot(): CliInvocationSnapshot;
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
const MAX_COMMAND_CHARS = 1_024;
const MAX_ARGUMENT_CHARS = 4_096;
const MAX_FIXED_ARGS = 32;
const MAX_SCHEMA_PROPERTIES = 32;
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const INVOCATION_ID_RE = /^cli-[0-9a-f]{64}$/;
const CONTROL_RE = /[\u0000-\u001f\u007f]/;
const RISK_TIERS = new Set<CliRiskTier>(['benign', 'sensitive', 'destructive']);
const INVOCATION_STATUSES = new Set<CliInvocationStatus>([
  'authorized', 'dispatched', 'verified', 'failed', 'unverified', 'aborted', 'expired',
]);
const RECEIPT_STATUSES = new Set<CliReceiptStatus>(['verified', 'failed', 'unverified']);
const RECEIPT_SOURCES = new Set<CliReceiptSource>(['independent-observer', 'executor-self-report', 'synthetic-fallback']);
const REASON_CODES = new Set<CliReasonCode>([
  'disabled', 'invalid-policy', 'invalid-tool', 'tool-not-allowed', 'tool-not-found',
  'action-not-supported', 'surface-mismatch', 'session-mismatch', 'lifecycle-mismatch',
  'invalid-request', 'invalid-time', 'invocation-expired', 'argument-too-large',
  'argument-invalid', 'sensitive-argument', 'risk-denied', 'approval-required',
  'approval-mismatch', 'approval-expired', 'invocation-replay', 'capacity-exceeded',
  'invalid-transition', 'invocation-not-found', 'receipt-invalid', 'receipt-stale',
  'receipt-not-independent', 'verified', 'failed', 'unverified', 'aborted', 'expired',
]);
const SENSITIVE_KEY_RE = /^(?:password|passwd|token|secret|api[_-]?key|authorization|cookie|credential|private[_-]?key)$/i;
const SHELL_COMMANDS = new Set([
  'cmd.exe', 'command.com', 'powershell.exe', 'powershell', 'pwsh.exe', 'pwsh',
  'sh', 'bash', 'zsh', 'fish', 'cmd', 'ps',
]);

function commandBasename(command: string): string {
  const normalized = command.replace(/\\/g, '/');
  return normalized.slice(normalized.lastIndexOf('/') + 1).toLowerCase();
}

function validExecutable(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_COMMAND_CHARS
    && value === value.trim() && !CONTROL_RE.test(value) && !SHELL_COMMANDS.has(commandBasename(value));
}

function validArgv(value: unknown): value is string[] {
  return Array.isArray(value) && value.length <= MAX_FIXED_ARGS && Object.keys(value).length === value.length
    && value.every(arg => typeof arg === 'string' && arg.length <= MAX_ARGUMENT_CHARS && !CONTROL_RE.test(arg));
}

function validArgumentSchema(value: unknown): value is Record<string, CliArgumentSchema> {
  if (!isRecord(value) || Object.keys(value).length > MAX_SCHEMA_PROPERTIES) return false;
  for (const [key, raw] of Object.entries(value)) {
    if (!/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(key) || SENSITIVE_KEY_RE.test(key) || !isRecord(raw)) return false;
    const allowed = new Set(['type', 'required', 'min', 'max', 'minLength', 'maxLength', 'enum']);
    if (Object.keys(raw).some(item => !allowed.has(item)) || typeof raw.type !== 'string'
        || !['string', 'number', 'integer', 'boolean'].includes(raw.type) || typeof raw.required !== 'boolean') return false;
    if (raw.min !== undefined && (typeof raw.min !== 'number' || !Number.isFinite(raw.min))) return false;
    if (raw.max !== undefined && (typeof raw.max !== 'number' || !Number.isFinite(raw.max))) return false;
    if (raw.min !== undefined && raw.max !== undefined && raw.min > raw.max) return false;
    if (raw.minLength !== undefined && (!safeCount(raw.minLength) || raw.minLength > MAX_STRING_CHARS)) return false;
    if (raw.maxLength !== undefined && (!safeCount(raw.maxLength) || raw.maxLength > MAX_STRING_CHARS)) return false;
    if (raw.minLength !== undefined && raw.maxLength !== undefined && raw.minLength > raw.maxLength) return false;
    if (raw.enum !== undefined) {
      if (!Array.isArray(raw.enum) || raw.enum.length === 0 || raw.enum.length > 64
          || Object.keys(raw.enum).length !== raw.enum.length
          || !raw.enum.every(item => typeof item === 'string' || typeof item === 'boolean'
            || (typeof item === 'number' && Number.isFinite(item)))) return false;
      if (raw.type === 'string' && !raw.enum.every(item => typeof item === 'string' && item.length <= MAX_STRING_CHARS && !CONTROL_RE.test(item))) return false;
      if (raw.type === 'number' || raw.type === 'integer') {
        if (!raw.enum.every(item => typeof item === 'number' && Number.isFinite(item)
          && (raw.type !== 'integer' || Number.isSafeInteger(item)))) return false;
      }
      if (raw.type === 'boolean' && !raw.enum.every(item => typeof item === 'boolean')) return false;
    }
    if ((raw.type === 'string') && (raw.min !== undefined || raw.max !== undefined)) return false;
    if ((raw.type === 'boolean') && (raw.min !== undefined || raw.max !== undefined
      || raw.minLength !== undefined || raw.maxLength !== undefined)) return false;
    if ((raw.type === 'number' || raw.type === 'integer') && (raw.minLength !== undefined || raw.maxLength !== undefined)) return false;
  }
  return true;
}

function normalizeToolInput(value: unknown): CliToolInput | null {
  if (!isRecord(value)) return null;
  const required = [
    'id', 'executable', 'fixedArgs', 'argumentOrder', 'argumentSchema', 'supportedActionKinds',
    'riskTier', 'sideEffect', 'verifiable', 'allowedSurfaces', 'approvalScopeDigest',
    'allowSensitiveArguments', 'maxArgumentBytes', 'provenance',
  ];
  const allowed = new Set([...required, 'cwd']);
  if (!required.every(key => Object.hasOwn(value, key)) || Object.keys(value).some(key => !allowed.has(key))) return null;
  const id = typeof value.id === 'string' ? value.id.trim() : '';
  const schemaValue = value.argumentSchema;
  const supportedActionKinds = cleanStringList(value.supportedActionKinds, 32, 64);
  const allowedSurfaces = cleanStringList(value.allowedSurfaces, 32, 256);
  const provenance = cleanStringList(value.provenance, 32, 256, true);
  if (!ID_RE.test(id) || !validExecutable(value.executable) || !validArgv(value.fixedArgs)
      || !validArgumentSchema(schemaValue) || !Array.isArray(value.argumentOrder)
      || value.argumentOrder.length > MAX_SCHEMA_PROPERTIES || Object.keys(value.argumentOrder).length !== value.argumentOrder.length
      || !value.argumentOrder.every(key => typeof key === 'string' && Object.hasOwn(schemaValue, key))
      || new Set(value.argumentOrder).size !== value.argumentOrder.length
      || (value.cwd !== undefined && !validExecutable(value.cwd))
      || supportedActionKinds === null || allowedSurfaces === null || provenance === null
      || typeof value.riskTier !== 'string' || !RISK_TIERS.has(value.riskTier as CliRiskTier)
      || typeof value.sideEffect !== 'boolean' || typeof value.verifiable !== 'boolean'
      || (value.sideEffect && !value.verifiable)
      || !(value.approvalScopeDigest === null || validDigest(value.approvalScopeDigest))
      || typeof value.allowSensitiveArguments !== 'boolean' || !safeCount(value.maxArgumentBytes)
      || value.maxArgumentBytes < 1 || value.maxArgumentBytes > MAX_ARGUMENT_BYTES) return null;
  const schema = Object.fromEntries(Object.entries(schemaValue).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
    .map(([key, item]) => [key, { ...(item as CliArgumentSchema) }])) as Record<string, CliArgumentSchema>;
  return {
    id,
    executable: value.executable,
    fixedArgs: [...value.fixedArgs],
    argumentOrder: [...value.argumentOrder] as string[],
    argumentSchema: schema,
    ...(value.cwd === undefined ? {} : { cwd: value.cwd }),
    supportedActionKinds,
    riskTier: value.riskTier as CliRiskTier,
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

function validateSchemaArguments(schema: Record<string, CliArgumentSchema>, value: Record<string, unknown>): boolean {
  const keys = Object.keys(value);
  if (keys.some(key => !Object.hasOwn(schema, key))) return false;
  for (const [key, rule] of Object.entries(schema)) {
    if (!Object.hasOwn(value, key)) {
      if (rule.required) return false;
      continue;
    }
    const item = value[key];
    if (rule.type === 'string') {
      if (typeof item !== 'string' || item.length > MAX_STRING_CHARS || CONTROL_RE.test(item)) return false;
      if (rule.minLength !== undefined && item.length < rule.minLength) return false;
      if (rule.maxLength !== undefined && item.length > rule.maxLength) return false;
    } else if (rule.type === 'number' || rule.type === 'integer') {
      if (typeof item !== 'number' || !Number.isFinite(item)) return false;
      if (rule.type === 'integer' && !Number.isSafeInteger(item)) return false;
      if (rule.min !== undefined && item < rule.min) return false;
      if (rule.max !== undefined && item > rule.max) return false;
    } else if (typeof item !== 'boolean') return false;
    if (rule.enum !== undefined && !rule.enum.some(candidate => candidate === item)) return false;
  }
  return true;
}

export function buildCliArgv(tool: CliTool, args: Record<string, unknown>): string[] | null {
  if (!validateSchemaArguments(tool.argumentSchema, args)) return null;
  const argv = [...tool.fixedArgs];
  for (const key of tool.argumentOrder) {
    if (!Object.hasOwn(args, key)) continue;
    const value = args[key];
    argv.push(typeof value === 'string' ? value : value === true ? 'true' : value === false ? 'false' : String(value));
  }
  return argv.every(arg => arg.length <= MAX_ARGUMENT_CHARS && !CONTROL_RE.test(arg)) ? argv : null;
}

function decisionDigest(value: Omit<CliInvocationDecision, 'digest'>): string {
  return digest(value);
}

function receiptDigest(value: Omit<CliReceipt, 'digest'>): string {
  return digest(value);
}

function snapshotDigest(value: Omit<CliInvocationSnapshot, 'digest'>): string {
  return digest(value);
}

function validDispatchInput(value: unknown): value is CliDispatchInput {
  return isRecord(value) && exactKeys(value, ['invocationId', 'at', 'action', 'lifecycleRunIdDigest'])
    && typeof value.invocationId === 'string' && INVOCATION_ID_RE.test(value.invocationId)
    && safeCount(value.at) && validActionIdentity(value.action) && validDigest(value.lifecycleRunIdDigest);
}

function validSettlementInput(value: unknown): value is CliReceiptInput & { now: number } {
  return isRecord(value) && exactKeys(value, [
    'invocationId', 'action', 'lifecycleRunIdDigest', 'source', 'status', 'resultDigest',
    'resultBytes', 'revision', 'observedAt', 'evidenceRefs', 'now',
  ]) && typeof value.invocationId === 'string' && INVOCATION_ID_RE.test(value.invocationId)
    && validActionIdentity(value.action) && validDigest(value.lifecycleRunIdDigest)
    && typeof value.source === 'string' && RECEIPT_SOURCES.has(value.source as CliReceiptSource)
    && typeof value.status === 'string' && RECEIPT_STATUSES.has(value.status as CliReceiptStatus)
    && validDigest(value.resultDigest) && safeCount(value.resultBytes) && validDigest(value.revision)
    && safeCount(value.observedAt) && validEvidenceRefs(value.evidenceRefs) && safeCount(value.now);
}

const DISABLED_POLICY_INPUT: CliPolicyInput = {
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
  action: CliActionIdentity;
  actionDigest: string;
  argumentDigest: string;
  observationDigest: string | null;
  argumentKeyCount: number;
  argumentBytes: number;
  sensitiveArguments: boolean;
  lifecycleRunIdDigest: string;
  evidenceRefs: string[];
  status: CliInvocationStatus;
  createdAt: number;
  expiresAt: number;
  settledAt: number | null;
  toolDispatches: number;
  receiptDigest: string | null;
}

export interface CliInvocationLedgerOptions {
  now?: () => number;
  maxTools?: number;
  maxDiagnostics?: number;
}

export class CliInvocationLedger implements CliInvocationLedgerPort {
  private readonly policy: CliPolicy;
  private readonly now: () => number;
  private readonly maxTools: number;
  private readonly maxDiagnostics: number;
  private readonly tools = new Map<string, CliTool>();
  private readonly invocations = new Map<string, StoredInvocation>();
  private readonly receipts = new Map<string, CliReceipt>();
  private diagnostics: Array<{ code: CliReasonCode; invocationId?: string; toolId?: string }> = [];
  private lastReasonCode: CliReasonCode | null = null;
  private stats = {
    registers: 0,
    authorizations: 0,
    boundaries: 0,
    settlements: 0,
    aborts: 0,
    omittedDiagnostics: 0,
  };

  constructor(policy: CliPolicyInput = DISABLED_POLICY_INPUT, options: CliInvocationLedgerOptions = {}) {
    const normalized = normalizePolicyInput(policy);
    if (normalized === null) throw new TypeError('invalid CLI invocation policy');
    this.policy = Object.freeze({ ...normalized, digest: digest(normalized) });
    this.now = options.now ?? (() => 0);
    this.maxTools = boundedCount(options.maxTools, MAX_TOOLS, MAX_TOOLS);
    this.maxDiagnostics = boundedCount(options.maxDiagnostics, MAX_DIAGNOSTICS, MAX_DIAGNOSTICS);
  }

  registerTool(tool: CliToolInput): { ok: boolean; reason?: CliReasonCode; digest?: string } {
    this.stats.registers += 1;
    const normalized = normalizeToolInput(tool);
    if (normalized === null) return { ok: false, reason: 'invalid-tool' };
    const launchDigest = digest({
      executable: normalized.executable,
      fixedArgs: normalized.fixedArgs,
      ...(normalized.cwd === undefined ? {} : { cwd: normalized.cwd }),
    });
    const schemaDigest = digest(normalized.argumentSchema);
    const toolDigest = digest({
      id: normalized.id,
      launchDigest,
      schemaDigest,
      argumentOrder: normalized.argumentOrder,
      supportedActionKinds: normalized.supportedActionKinds,
      riskTier: normalized.riskTier,
      sideEffect: normalized.sideEffect,
      verifiable: normalized.verifiable,
      allowedSurfaces: normalized.allowedSurfaces,
      approvalScopeDigest: normalized.approvalScopeDigest,
      allowSensitiveArguments: normalized.allowSensitiveArguments,
      maxArgumentBytes: normalized.maxArgumentBytes,
      provenance: normalized.provenance,
    });
    const existing = this.tools.get(normalized.id);
    if (existing !== undefined) {
      return existing.digest === toolDigest
        ? { ok: true, digest: toolDigest }
        : { ok: false, reason: 'invalid-tool' };
    }
    if (this.tools.size >= this.maxTools) return { ok: false, reason: 'invalid-tool' };
    this.tools.set(normalized.id, { ...normalized, digest: toolDigest, launchDigest, schemaDigest });
    return { ok: true, digest: toolDigest };
  }

  getTool(toolId: string): CliTool | undefined {
    const tool = this.tools.get(toolId);
    return tool === undefined ? undefined : {
      ...tool,
      fixedArgs: [...tool.fixedArgs],
      argumentOrder: [...tool.argumentOrder],
      argumentSchema: Object.fromEntries(Object.entries(tool.argumentSchema).map(([key, value]) => [key, { ...value }])),
      supportedActionKinds: [...tool.supportedActionKinds],
      allowedSurfaces: [...tool.allowedSurfaces],
      provenance: [...tool.provenance],
    };
  }

  authorize(request: CliInvocationRequest): CliInvocationDecision {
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
    const deny = (code: CliReasonCode, status: CliDecisionStatus = 'deny'): CliInvocationDecision => {
      const diagnosticToolId = typeof request?.toolId === 'string' && ID_RE.test(request.toolId)
        ? request.toolId
        : undefined;
      this.note(code, undefined, diagnosticToolId);
      const body: Omit<CliInvocationDecision, 'digest'> = {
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
    if (!validateSchemaArguments(tool.argumentSchema, request.arguments)) return deny('argument-invalid');
    if (buildCliArgv(tool, request.arguments) === null) return deny('argument-invalid');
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
    const invocationId = `cli-${digest({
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
      reasonCodes: [] as CliReasonCode[],
      ...base,
    };
    const decision: CliInvocationDecision = { ...body, digest: decisionDigest(body) };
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
    return decision;
  }

  markDispatched(input: CliDispatchInput): CliBoundaryResult {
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

  settle(input: CliReceiptInput & { now: number }): CliReceipt | null {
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
    let reason: CliReasonCode;
    let status: CliReceiptStatus;
    if (digest(input.action) !== invocation.actionDigest
        || input.lifecycleRunIdDigest !== invocation.lifecycleRunIdDigest) {
      reason = 'lifecycle-mismatch';
      status = 'unverified';
    } else if (input.resultBytes > this.policy.maxResponseBytes || input.observedAt > input.now
        || input.now - input.observedAt > this.policy.maxReceiptAgeMs) {
      reason = input.observedAt > input.now || input.now - input.observedAt > this.policy.maxReceiptAgeMs
        ? 'receipt-stale' : 'receipt-invalid';
      status = 'unverified';
    } else if (input.status === 'unverified' && input.source === 'executor-self-report') {
      reason = 'receipt-not-independent';
      status = 'unverified';
    } else if (input.status === 'unverified') {
      reason = 'unverified';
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
    } else {
      reason = 'verified';
      status = 'verified';
    }
    const body: Omit<CliReceipt, 'digest'> = {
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
    const receipt: CliReceipt = { ...body, digest: receiptDigest(body) };
    this.receipts.set(input.invocationId, receipt);
    invocation.status = status;
    invocation.settledAt = input.now;
    invocation.receiptDigest = receipt.digest;
    this.stats.settlements += 1;
    this.note(reason, input.invocationId, invocation.toolId);
    return receipt;
  }

  abort(input: CliDispatchInput): CliReceipt | null {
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
    const receipt: CliReceipt = { ...body, digest: receiptDigest(body) };
    this.receipts.set(input.invocationId, receipt);
    invocation.status = expired ? 'expired' : 'aborted';
    invocation.settledAt = input.at;
    invocation.receiptDigest = receipt.digest;
    this.stats.aborts += 1;
    this.note(receipt.reasonCode, input.invocationId, invocation.toolId);
    return receipt;
  }

  summary(): CliInvocationSummary {
    const counts: Record<CliInvocationStatus, number> = {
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

  snapshot(): CliInvocationSnapshot {
    const tools: CliSnapshotTool[] = [...this.tools.values()].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
      .map(tool => ({
        id: tool.id,
        digest: tool.digest,
        launchDigest: tool.launchDigest,
        schemaDigest: tool.schemaDigest,
        argumentOrder: [...tool.argumentOrder],
        supportedActionKinds: [...tool.supportedActionKinds],
        riskTier: tool.riskTier,
        sideEffect: tool.sideEffect,
        verifiable: tool.verifiable,
        allowedSurfaces: [...tool.allowedSurfaces],
        approvalScopeDigest: tool.approvalScopeDigest,
        allowSensitiveArguments: tool.allowSensitiveArguments,
        maxArgumentBytes: tool.maxArgumentBytes,
        provenance: [...tool.provenance],
      }));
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

  private note(code: CliReasonCode, invocationId?: string, toolId?: string): void {
    this.lastReasonCode = code;
    const item: { code: CliReasonCode; invocationId?: string; toolId?: string } = { code };
    if (invocationId !== undefined) item.invocationId = invocationId;
    if (toolId !== undefined) item.toolId = toolId;
    if (this.diagnostics.length >= this.maxDiagnostics) {
      this.diagnostics.shift();
      this.stats.omittedDiagnostics += 1;
    }
    this.diagnostics.push(item);
  }
}

function validSnapshotTool(value: unknown): value is CliInvocationSnapshot['tools'][number] {
  if (!isRecord(value) || !exactKeys(value, [
    'id', 'digest', 'launchDigest', 'schemaDigest', 'argumentOrder', 'supportedActionKinds',
    'riskTier', 'sideEffect', 'verifiable', 'allowedSurfaces', 'approvalScopeDigest',
    'allowSensitiveArguments', 'maxArgumentBytes', 'provenance',
  ]) || typeof value.id !== 'string' || !ID_RE.test(value.id)
      || !validDigest(value.digest) || !validDigest(value.launchDigest) || !validDigest(value.schemaDigest)
      || !Array.isArray(value.argumentOrder) || value.argumentOrder.length > MAX_SCHEMA_PROPERTIES
      || Object.keys(value.argumentOrder).length !== value.argumentOrder.length
      || !value.argumentOrder.every(key => typeof key === 'string' && /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(key))
      || new Set(value.argumentOrder).size !== value.argumentOrder.length) return false;
  const supportedActionKinds = cleanStringList(value.supportedActionKinds, 32, 64);
  const allowedSurfaces = cleanStringList(value.allowedSurfaces, 32, 256);
  const provenance = cleanStringList(value.provenance, 32, 256, true);
  if (supportedActionKinds === null || allowedSurfaces === null || provenance === null
      || typeof value.riskTier !== 'string' || !RISK_TIERS.has(value.riskTier as CliRiskTier)
      || typeof value.sideEffect !== 'boolean' || typeof value.verifiable !== 'boolean'
      || (value.sideEffect && !value.verifiable)
      || !(value.approvalScopeDigest === null || validDigest(value.approvalScopeDigest))
      || typeof value.allowSensitiveArguments !== 'boolean' || !safeCount(value.maxArgumentBytes)
      || value.maxArgumentBytes < 1 || value.maxArgumentBytes > MAX_ARGUMENT_BYTES) return false;
  const expected = digest({
    id: value.id,
    launchDigest: value.launchDigest,
    schemaDigest: value.schemaDigest,
    argumentOrder: value.argumentOrder,
    supportedActionKinds,
    riskTier: value.riskTier,
    sideEffect: value.sideEffect,
    verifiable: value.verifiable,
    allowedSurfaces,
    approvalScopeDigest: value.approvalScopeDigest,
    allowSensitiveArguments: value.allowSensitiveArguments,
    maxArgumentBytes: value.maxArgumentBytes,
    provenance,
  });
  return expected === value.digest;
}

function validSnapshotInvocation(value: unknown): value is CliInvocationSnapshot['invocations'][number] {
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
    || !INVOCATION_STATUSES.has(value.status as CliInvocationStatus) || !safeCount(value.createdAt)
    || !safeCount(value.expiresAt) || value.expiresAt <= value.createdAt
    || (value.settledAt !== null && !safeCount(value.settledAt))
    || (value.toolDispatches !== 0 && value.toolDispatches !== 1)
    || (value.receiptDigest !== null && !validDigest(value.receiptDigest))) return false;
  const expectedInvocationId = `cli-${digest({
    toolDigest: value.toolDigest,
    actionDigest: value.actionDigest,
    argumentDigest: value.argumentDigest,
    observationDigest: value.observationDigest,
    lifecycleRunIdDigest: value.lifecycleRunIdDigest,
  })}`;
  return value.invocationId === expectedInvocationId;
}

function validSnapshotReceipt(value: unknown): value is CliReceipt {
  if (!isRecord(value) || !exactKeys(value, [
    'invocationId', 'source', 'status', 'reasonCode', 'resultDigest', 'resultBytes', 'revision',
    'observedAt', 'settledAt', 'evidenceRefs', 'digest',
  ]) || !validDigest(value.digest)) return false;
  if (typeof value.invocationId !== 'string' || !INVOCATION_ID_RE.test(value.invocationId)
      || typeof value.source !== 'string' || !RECEIPT_SOURCES.has(value.source as CliReceiptSource)
      || typeof value.status !== 'string' || !RECEIPT_STATUSES.has(value.status as CliReceiptStatus)
      || typeof value.reasonCode !== 'string' || !REASON_CODES.has(value.reasonCode as CliReasonCode)
      || !validDigest(value.resultDigest) || !safeCount(value.resultBytes) || !validDigest(value.revision)
      || !safeCount(value.observedAt) || !safeCount(value.settledAt) || !validEvidenceRefs(value.evidenceRefs)) return false;
  const { digest: snapshotReceiptDigest, ...body } = value;
  return receiptDigest(body as Omit<CliReceipt, 'digest'>) === snapshotReceiptDigest;
}

function validSnapshotSummary(value: unknown): value is CliInvocationSummary {
  return isRecord(value) && exactKeys(value, [
    'tools', 'invocations', 'authorized', 'dispatched', 'verified', 'failed', 'unverified',
    'aborted', 'expired', 'lastReasonCode',
  ]) && ['tools', 'invocations', 'authorized', 'dispatched', 'verified', 'failed', 'unverified', 'aborted', 'expired']
    .every(key => safeCount(value[key]))
    && (value.lastReasonCode === null || (typeof value.lastReasonCode === 'string'
      && REASON_CODES.has(value.lastReasonCode as CliReasonCode)));
}

export function verifyCliInvocationSnapshot(snapshot: unknown): boolean {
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
          || !REASON_CODES.has(diagnostic.code as CliReasonCode)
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
    const stats = snapshot.stats as CliInvocationSnapshot['stats'];
    const boundaryCount = snapshot.invocations.filter(invocation => invocation.toolDispatches === 1).length;
    const settledReceiptCount = snapshot.receipts.filter(receipt => receipt.reasonCode !== 'aborted' && receipt.reasonCode !== 'expired').length;
    const abortedReceiptCount = snapshot.receipts.length - settledReceiptCount;
    if (stats.authorizations < snapshot.invocations.length
        || stats.boundaries !== boundaryCount
        || stats.settlements !== settledReceiptCount
        || stats.aborts !== abortedReceiptCount) return false;
    if (digest({ summary: snapshot.summary, diagnostics: snapshot.diagnostics, stats }) !== snapshot.auditDigest) return false;
    const counts: Record<CliInvocationStatus, number> = {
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
    return snapshotDigest(body as Omit<CliInvocationSnapshot, 'digest'>) === snapshotDigestValue;
  } catch {
    return false;
  }
}
