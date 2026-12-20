// Shared validation contracts for hosted invocation ledgers. MCP and CLI have
// different execution transports but identical authorization, request, policy,
// receipt and snapshot integrity semantics; keeping those rules single-source
// prevents one channel from drifting into a weaker gate.

import { canonicalDigest as invocationDigest } from '../contentDigest';
import { safeCount } from '../dialects/numbers';
import { exactKeys, isPlainRecord as isRecord } from '../dialects/recordShape';
import { hasActionFields } from '../evidenceFields';
export { exactKeys, isRecord, safeCount };
export type InvocationRiskTier = 'benign' | 'sensitive' | 'destructive';

export interface InvocationActionIdentity {
  kind: string;
  targetDigest: string | null;
  payloadDigest: string | null;
  surface: string | null;
  sessionDigest: string;
}

export interface InvocationApprovalAttestation {
  tokenDigest: string;
  scopeDigest: string;
  expiresAt: number;
}

export interface InvocationPolicyInput {
  version: 1;
  enabled: boolean;
  allowedToolIds: string[];
  allowedSurfaces: string[];
  allowedSessionDigests: string[];
  allowedRiskTiers: InvocationRiskTier[];
  allowedLifecycleRunIdDigests: string[];
  requireApprovalForSideEffects: boolean;
  maxArgumentBytes: number;
  maxResponseBytes: number;
  maxInvocations: number;
  maxReceiptAgeMs: number;
  requireIndependentReceipt: boolean;
}

export interface InvocationRequest {
  toolId: string;
  action: InvocationActionIdentity;
  arguments: Record<string, unknown>;
  lifecycleRunIdDigest: string;
  observationDigest?: string;
  evidenceRefs: string[];
  requestedAt: number;
  expiresAt: number;
  approval?: InvocationApprovalAttestation;
}

export interface TaskEvidenceResult {
  criteriaEvidence: Array<{ index: number; status: 'met' | 'violated' }>;
  evidenceRefs?: string[];
}

export interface InvocationSnapshotPolicy extends InvocationPolicyInput {
  digest: string;
}

const INVOCATION_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const INVOCATION_DIGEST_RE = /^[0-9a-f]{64}$/;
const INVOCATION_EVIDENCE_REF_RE = /^ev:[1-9]\d*$/;
const INVOCATION_CONTROL_RE = /[\u0000-\u001f\u007f]/;
const INVOCATION_RISK_TIERS = new Set<InvocationRiskTier>(['benign', 'sensitive', 'destructive']);
const INVOCATION_MAX_TOOLS = 128;
const INVOCATION_MAX_ARGUMENT_BYTES = 65_536;
const INVOCATION_MAX_RESPONSE_BYTES = 1_048_576;
const INVOCATION_MAX_INVOCATIONS = 4_096;

export function validDigest(value: unknown): value is string {
  return typeof value === 'string' && INVOCATION_DIGEST_RE.test(value);
}

function validSurface(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 256
    && value === value.trim() && !INVOCATION_CONTROL_RE.test(value);
}

export function cleanStringList(value: unknown, maxItems: number, maxChars: number, allowEmpty = false): string[] | null {
  if (!Array.isArray(value) || value.length > maxItems || (!allowEmpty && value.length === 0)) return null;
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string') return null;
    const text = item.normalize('NFKC').replace(/\s+/g, ' ').trim();
    if (text === '' || text.length > maxChars || INVOCATION_CONTROL_RE.test(text)) return null;
    out.push(text);
  }
  return [...new Set(out)].sort((a, b) => a < b ? -1 : a > b ? 1 : 0);
}

export function validEvidenceRefs(value: unknown): value is string[] {
  return Array.isArray(value) && value.length <= 32
    && value.every(item => typeof item === 'string' && item.length <= 96 && INVOCATION_EVIDENCE_REF_RE.test(item))
    && new Set(value).size === value.length;
}

export function validActionIdentity(value: unknown): value is InvocationActionIdentity {
  return isRecord(value) && hasActionFields(value)
    && typeof value.kind === 'string' && value.kind.length > 0 && value.kind.length <= 64
    && (value.targetDigest === null || validDigest(value.targetDigest))
    && (value.payloadDigest === null || validDigest(value.payloadDigest))
    && (value.surface === null || validSurface(value.surface)) && validDigest(value.sessionDigest);
}

function validApproval(value: unknown): value is InvocationApprovalAttestation {
  return isRecord(value) && exactKeys(value, ['tokenDigest', 'scopeDigest', 'expiresAt'])
    && validDigest(value.tokenDigest) && validDigest(value.scopeDigest) && safeCount(value.expiresAt);
}

export function normalizeInvocationPolicyInput(value: unknown): InvocationPolicyInput | null {
  if (!isRecord(value) || !exactKeys(value, [
    'version', 'enabled', 'allowedToolIds', 'allowedSurfaces', 'allowedSessionDigests',
    'allowedRiskTiers', 'allowedLifecycleRunIdDigests', 'requireApprovalForSideEffects', 'maxArgumentBytes',
    'maxResponseBytes', 'maxInvocations', 'maxReceiptAgeMs', 'requireIndependentReceipt',
  ]) || value.version !== 1 || typeof value.enabled !== 'boolean') return null;
  const allowedToolIds = cleanStringList(value.allowedToolIds, INVOCATION_MAX_TOOLS, 128, true);
  const allowedSurfaces = cleanStringList(value.allowedSurfaces, 32, 256, true);
  const allowedSessionDigests = cleanStringList(value.allowedSessionDigests, 32, 64, true);
  const allowedRiskTiers = cleanStringList(value.allowedRiskTiers, 3, 16, true);
  const allowedLifecycleRunIdDigests = cleanStringList(value.allowedLifecycleRunIdDigests, 32, 64, true);
  if (allowedToolIds === null || allowedSurfaces === null || allowedSessionDigests === null
      || allowedRiskTiers === null || allowedLifecycleRunIdDigests === null
      || !allowedSessionDigests.every(item => INVOCATION_DIGEST_RE.test(item))
      || !allowedLifecycleRunIdDigests.every(item => INVOCATION_DIGEST_RE.test(item))
      || !allowedRiskTiers.every(tier => INVOCATION_RISK_TIERS.has(tier as InvocationRiskTier))
      || typeof value.requireApprovalForSideEffects !== 'boolean' || !safeCount(value.maxArgumentBytes)
      || value.maxArgumentBytes < 1 || value.maxArgumentBytes > INVOCATION_MAX_ARGUMENT_BYTES
      || !safeCount(value.maxResponseBytes) || value.maxResponseBytes < 1
      || value.maxResponseBytes > INVOCATION_MAX_RESPONSE_BYTES || !safeCount(value.maxInvocations)
      || value.maxInvocations < 1 || value.maxInvocations > INVOCATION_MAX_INVOCATIONS
      || !safeCount(value.maxReceiptAgeMs) || value.maxReceiptAgeMs > 600_000
      || typeof value.requireIndependentReceipt !== 'boolean') return null;
  return {
    version: 1,
    enabled: value.enabled,
    allowedToolIds,
    allowedSurfaces,
    allowedSessionDigests,
    allowedRiskTiers: allowedRiskTiers as InvocationRiskTier[],
    allowedLifecycleRunIdDigests,
    requireApprovalForSideEffects: value.requireApprovalForSideEffects,
    maxArgumentBytes: value.maxArgumentBytes,
    maxResponseBytes: value.maxResponseBytes,
    maxInvocations: value.maxInvocations,
    maxReceiptAgeMs: value.maxReceiptAgeMs,
    requireIndependentReceipt: value.requireIndependentReceipt,
  };
}

export function validInvocationRequest(value: unknown): value is InvocationRequest {
  if (!isRecord(value)) return false;
  const required = [
    'toolId', 'action', 'arguments', 'lifecycleRunIdDigest', 'evidenceRefs', 'requestedAt', 'expiresAt',
  ];
  const allowed = new Set([...required, 'approval', 'observationDigest']);
  if (!required.every(key => Object.hasOwn(value, key)) || Object.keys(value).some(key => !allowed.has(key))) return false;
  return typeof value.toolId === 'string' && INVOCATION_ID_RE.test(value.toolId) && validActionIdentity(value.action)
    && isRecord(value.arguments) && validDigest(value.lifecycleRunIdDigest) && validEvidenceRefs(value.evidenceRefs)
    && (value.observationDigest === undefined || validDigest(value.observationDigest))
    && safeCount(value.requestedAt) && safeCount(value.expiresAt) && value.expiresAt > value.requestedAt
    && (value.approval === undefined || validApproval(value.approval));
}

export function isTaskEvidenceResult(value: unknown): value is TaskEvidenceResult {
  if (!isRecord(value) || !Object.hasOwn(value, 'criteriaEvidence')
      || Object.keys(value).some(key => key !== 'criteriaEvidence' && key !== 'evidenceRefs')
      || !Array.isArray(value.criteriaEvidence) || value.criteriaEvidence.length > 64
      || (value.evidenceRefs !== undefined && !validEvidenceRefs(value.evidenceRefs))) return false;
  const indices = new Set<number>();
  for (const item of value.criteriaEvidence) {
    if (!isRecord(item) || !exactKeys(item, ['index', 'status'])
        || !safeCount(item.index) || (item.status !== 'met' && item.status !== 'violated')
        || indices.has(item.index)) return false;
    indices.add(item.index);
  }
  return true;
}

export function validInvocationSnapshotPolicy(value: unknown): value is InvocationSnapshotPolicy {
  if (!isRecord(value) || !exactKeys(value, [
    'version', 'digest', 'enabled', 'allowedToolIds', 'allowedSurfaces', 'allowedSessionDigests',
    'allowedRiskTiers', 'allowedLifecycleRunIdDigests', 'requireApprovalForSideEffects',
    'maxArgumentBytes', 'maxResponseBytes', 'maxInvocations', 'maxReceiptAgeMs', 'requireIndependentReceipt',
  ]) || !validDigest(value.digest)) return false;
  const { digest: snapshotPolicyDigest, ...input } = value;
  const normalized = normalizeInvocationPolicyInput(input);
  return normalized !== null && invocationDigest(normalized) === snapshotPolicyDigest
    && invocationDigest(input) === invocationDigest(normalized);
}
