// Evidence-Bound Decision-Sufficient State Ledger: deterministic, secret-safe,
// cross-step pre-action enforcement. It never executes actions or declares task success.
import { canonicalDigest as digest, textDigest } from '../contentDigest';
import { finiteOr as finiteNumber, positiveLimit as boundedLimit, safeCount } from '../dialects/numbers';
import { exactKeys, isRecord, validDigest } from '../dialects/recordShape';
import { compareText } from '../dialects/textOrder';
import { hasActionFields, hasEvidenceRefFields } from '../evidenceFields';
import type { EvidenceKind, EvidenceNode, EvidenceRelation, EvidenceStatus } from '../evidenceGraph';
import {
  projectEvidenceRef,
  validateEvidenceGraphSnapshot,
  type EvidenceGraphSnapshotData,
  type EvidenceRefProjection,
} from './evidenceGraphProjection';

export type DecisionSensitivity = 'public' | 'internal' | 'confidential' | 'restricted';
export type DecisionResourceKind =
  | 'person' | 'account' | 'document' | 'file' | 'window'
  | 'service' | 'device' | 'dataset' | 'other';
export type DecisionTrust = 'trusted' | 'untrusted' | 'unknown';
export type DecisionEffectKind =
  | 'observe' | 'read' | 'create' | 'modify' | 'delete'
  | 'execute' | 'communicate' | 'transfer' | 'publish' | 'permission-change';
export type DecisionConstraintKind = 'allow' | 'deny' | 'limit';
export type DecisionRuleDecision = 'deny' | 'escalate';
export type DecisionVerdictStatus = 'allow' | 'deny' | 'escalate';
export type DecisionResourceStatus = 'active' | 'stale' | 'invalidated' | 'superseded' | 'expired';
export type DecisionFactStatus = 'active' | 'stale' | 'invalidated' | 'superseded' | 'conflicted' | 'expired';

export interface DecisionScope {
  allowedEffects: DecisionEffectKind[];
  maxSensitivity: DecisionSensitivity;
  maxMagnitude: number;
  allowExternal: boolean;
  expiresAt: number | null;
  revision: string;
}

export interface DecisionResourceInput {
  id: string;
  kind: DecisionResourceKind;
  sensitivity: DecisionSensitivity;
  scope: DecisionScope;
  provenanceFactIds: string[];
  status: DecisionResourceStatus;
  at: number;
}

export interface DecisionResource extends DecisionResourceInput {
  digest: string;
}

export interface DecisionFactInput {
  id: string;
  resourceIds: string[];
  predicate: 'attribute' | 'state' | 'authorization' | 'risk' | 'custom';
  valueDigest: string;
  sensitivity: DecisionSensitivity;
  trust: DecisionTrust;
  observedAt: number;
  expiresAt: number | null;
  evidenceRefs: string[];
  status: DecisionFactStatus;
}

export interface DecisionFact extends DecisionFactInput {
  digest: string;
}

export interface DecisionIntentConstraintInput {
  id: string;
  kind: DecisionConstraintKind;
  actionKinds: string[];
  resourceIds: string[];
  effectKinds: DecisionEffectKind[];
  maxSensitivity?: DecisionSensitivity;
  maxMagnitude?: number;
  allowExternal?: boolean;
  expiresAt: number | null;
  evidenceRefs: string[];
}

export interface DecisionIntentConstraint extends DecisionIntentConstraintInput {
  digest: string;
}

export interface DecisionCompositionRuleInput {
  id: string;
  resourceIds: string[];
  requiredFactIds: string[];
  effectKinds: DecisionEffectKind[];
  decision: DecisionRuleDecision;
  reasonCode: 'composition-risk';
  expiresAt: number | null;
}

export interface DecisionCompositionRule extends DecisionCompositionRuleInput {
  digest: string;
}

export interface DecisionCumulativeLimitInput {
  id: string;
  resourceIds: string[];
  maxMagnitude: number;
  windowMs: number;
  decision: DecisionRuleDecision;
  reasonCode: 'cumulative-limit';
}

export interface DecisionCumulativeLimit extends DecisionCumulativeLimitInput {
  digest: string;
}

export interface DecisionPolicyInput {
  version: 1;
  defaultDecision: 'allow' | 'deny';
  constraints: DecisionIntentConstraintInput[];
  compositionRules: DecisionCompositionRuleInput[];
  cumulativeLimits: DecisionCumulativeLimitInput[];
  requireTrustedProvenance: boolean;
  requireIrreversibilityReview: boolean;
  maxEvidenceAgeMs: number;
  maxPendingDecisionMs: number;
}

export interface DecisionPolicy extends DecisionPolicyInput {
  constraints: DecisionIntentConstraint[];
  compositionRules: DecisionCompositionRule[];
  cumulativeLimits: DecisionCumulativeLimit[];
  digest: string;
}

export interface DecisionStateData {
  sessionId: string;
  surface: string | null;
  resources: DecisionResourceInput[];
  facts: DecisionFactInput[];
  policy: DecisionPolicyInput;
}

export interface DecisionStateFoldInput {
  state: DecisionStateData;
  evidenceGraph: EvidenceGraphSnapshotData;
  asOf: number;
}

export interface DecisionActionIdentity {
  kind: string;
  targetDigest: string | null;
  payloadDigest: string | null;
  surface: string | null;
  sessionDigest: string;
}

export interface DecisionEffect {
  resourceId: string;
  kind: DecisionEffectKind;
  magnitude: number;
  external: boolean;
  reversible: boolean;
  expectedScopeRevision: string;
}

export interface DecisionActionProfileInput {
  action: DecisionActionIdentity;
  effects: DecisionEffect[];
  evidenceRefs: string[];
  expiresAt: number;
}

export interface DecisionActionProfile extends DecisionActionProfileInput {
  digest: string;
}

export interface DecisionCandidate {
  action: DecisionActionIdentity;
  profile: DecisionActionProfileInput;
  now: number;
}

export type DecisionReasonCode =
  | 'invalid-state' | 'invalid-policy' | 'invalid-candidate' | 'invalid-action-profile'
  | 'state-unavailable' | 'state-stale' | 'session-mismatch' | 'surface-mismatch'
  | 'action-profile-missing' | 'action-profile-expired' | 'resource-missing' | 'resource-stale'
  | 'scope-denied' | 'scope-revision-mismatch' | 'sensitivity-denied' | 'magnitude-limit'
  | 'external-denied' | 'intent-denied' | 'intent-limit' | 'intent-not-allowed'
  | 'provenance-untrusted' | 'evidence-missing' | 'evidence-stale' | 'evidence-conflicted'
  | 'evidence-invalidated' | 'evidence-superseded' | 'composition-risk' | 'cumulative-limit'
  | 'irreversibility-review' | 'decision-pending' | 'invalid-transition'
  | 'capacity-exceeded' | 'allowed';

export type DecisionEvidenceRef = EvidenceRefProjection;

export interface DecisionVerdict {
  version: 1;
  decisionId: string;
  status: DecisionVerdictStatus;
  reasonCodes: DecisionReasonCode[];
  actionDigest: string;
  stateDigest: string;
  policyDigest: string;
  resourceDigests: string[];
  evidenceRefs: DecisionEvidenceRef[];
  cumulativeMagnitude: number;
  createdAt: number;
  expiresAt: number;
  digest: string;
}

export type DecisionReceiptLifecycle = 'authorized' | 'dispatched' | 'dispatch-unknown' | 'aborted' | 'expired';

export interface DecisionReceipt {
  decisionId: string;
  verdictDigest: string;
  lifecycle: DecisionReceiptLifecycle;
  physicalDispatches: number | null;
  createdAt: number;
  settledAt: number | null;
  digest: string;
}

export interface DecisionDiagnostic {
  code: DecisionReasonCode;
  at: number;
  decisionId?: string;
  resourceDigest?: string;
  factDigest?: string;
  constraintDigest?: string;
}

export interface DecisionStateSummary {
  stateDigest: string;
  policyDigest: string;
  resources: number;
  facts: number;
  constraints: number;
  staleFacts: number;
  allowed: number;
  denied: number;
  escalated: number;
  pendingDecision: boolean;
  lastReasonCodes: DecisionReasonCode[];
}

export interface DecisionStateSnapshot {
  version: 1;
  secretSafe: true;
  authority: 'observation-and-enforcement-only';
  sessionDigest: string;
  surfaceDigest: string | null;
  stateDigest: string;
  policyDigest: string;
  foldedAt: number;
  policy: {
    defaultDecision: 'allow' | 'deny';
    requireTrustedProvenance: boolean;
    requireIrreversibilityReview: boolean;
    maxEvidenceAgeMs: number;
    maxPendingDecisionMs: number;
    compositionRuleDigests: string[];
    cumulativeLimitDigests: string[];
  };
  resources: Array<{
    idDigest: string;
    kind: DecisionResourceKind;
    sensitivity: DecisionSensitivity;
    scopeDigest: string;
    status: DecisionResourceStatus;
    at: number;
    expiresAt: number | null;
    provenanceFactDigests: string[];
    provenance: DecisionEvidenceRef[];
  }>;
  facts: Array<{
    idDigest: string;
    resourceDigests: string[];
    predicate: DecisionFactInput['predicate'];
    valueDigest: string;
    sensitivity: DecisionSensitivity;
    trust: DecisionTrust;
    observedAt: number;
    expiresAt: number | null;
    status: DecisionFactStatus;
    evidenceRefs: DecisionEvidenceRef[];
  }>;
  constraints: Array<{
    idDigest: string;
    kind: DecisionConstraintKind;
    actionKinds: string[];
    resourceDigests: string[];
    effectKinds: DecisionEffectKind[];
    maxSensitivity: DecisionSensitivity | null;
    maxMagnitude: number | null;
    allowExternal: boolean | null;
    expiresAt: number | null;
    evidenceRefs: DecisionEvidenceRef[];
  }>;
  recentVerdicts: DecisionVerdict[];
  recentReceipts: DecisionReceipt[];
  summary: DecisionStateSummary;
  diagnostics: DecisionDiagnostic[];
  stats: DecisionStateStats;
  digest: string;
}

export interface DecisionStateStats {
  folds: number;
  evaluations: number;
  allowed: number;
  denied: number;
  escalated: number;
  reservations: number;
  dispatched: number;
  aborted: number;
  expired: number;
  evictedVerdicts: number;
  evictedReceipts: number;
  omittedDiagnostics: number;
  uncovered: number;
}

export interface DecisionStateLedgerPort {
  fold(input: DecisionStateFoldInput): DecisionStateSnapshot | null;
  evaluate(candidate: DecisionCandidate): DecisionVerdict;
  recordDispatched(input: { decisionId: string; physicalDispatches: number | null; at: number }): DecisionReceipt | null;
  abort(input: { decisionId: string; at: number }): DecisionReceipt | null;
  expire(at: number): DecisionReceipt | null;
  recordUncovered(): void;
  summary(): DecisionStateSummary | null;
  snapshot(): DecisionStateSnapshot | null;
  reset(): void;
}

export interface DecisionStateSourcePort {
  snapshot(input: { sessionId: string; surface: string | null; now: number }): DecisionStateData | Promise<DecisionStateData>;
}

export interface DecisionActionRegistryPort {
  resolve(input: {
    action: DecisionActionIdentity;
    snapshotDhash: string | null;
    now: number;
  }): DecisionActionProfileInput | null | Promise<DecisionActionProfileInput | null>;
}

export interface DecisionStateLimits {
  maxResources?: number;
  maxFacts?: number;
  maxConstraints?: number;
  maxCompositionRules?: number;
  maxCumulativeLimits?: number;
  maxVerdicts?: number;
  maxReceipts?: number;
  maxDiagnostics?: number;
  maxCumulativeRecords?: number;
}

const DEFAULT_LIMITS = {
  maxResources: 256,
  maxFacts: 512,
  maxConstraints: 128,
  maxCompositionRules: 128,
  maxCumulativeLimits: 64,
  maxVerdicts: 64,
  maxReceipts: 64,
  maxDiagnostics: 64,
  maxCumulativeRecords: 256,
} as const;

const MAX_LIMITS = {
  maxResources: 1_024,
  maxFacts: 2_048,
  maxConstraints: 512,
  maxCompositionRules: 512,
  maxCumulativeLimits: 256,
  maxVerdicts: 256,
  maxReceipts: 256,
  maxDiagnostics: 256,
  maxCumulativeRecords: 1_024,
} as const;

const ID_RE = /^[a-z][a-z0-9._-]{0,63}$/;
const NODE_ID_RE = /^ev:[1-9]\d*$/;
const DECISION_ID_RE = /^decision-[0-9a-f]{64}-[1-9][0-9]*$/;
const MAX_VERDICT_EVIDENCE_REFS = 128;
const MAX_RESOURCE_PROVENANCE_REFS = 256;
const SENSITIVITIES = new Set<DecisionSensitivity>(['public', 'internal', 'confidential', 'restricted']);
const RESOURCE_KINDS = new Set<DecisionResourceKind>(['person', 'account', 'document', 'file', 'window', 'service', 'device', 'dataset', 'other']);
const TRUSTS = new Set<DecisionTrust>(['trusted', 'untrusted', 'unknown']);
const EFFECT_KINDS = new Set<DecisionEffectKind>(['observe', 'read', 'create', 'modify', 'delete', 'execute', 'communicate', 'transfer', 'publish', 'permission-change']);
const CONSTRAINT_KINDS = new Set<DecisionConstraintKind>(['allow', 'deny', 'limit']);
const RULE_DECISIONS = new Set<DecisionRuleDecision>(['deny', 'escalate']);
const RESOURCE_STATUSES = new Set<DecisionResourceStatus>(['active', 'stale', 'invalidated', 'superseded', 'expired']);
const FACT_STATUSES = new Set<DecisionFactStatus>(['active', 'stale', 'invalidated', 'superseded', 'conflicted', 'expired']);
const EVIDENCE_KINDS = new Set<EvidenceKind>(['observation', 'element', 'text', 'action', 'outcome', 'fact', 'prediction', 'prediction-outcome', 'final-state', 'recovery', 'input-hold-recovery', 'task-state']);
const EVIDENCE_STATUSES = new Set<EvidenceStatus>(['active', 'stale', 'invalidated', 'superseded', 'conflicted']);
const EVIDENCE_RELATIONS = new Set<EvidenceRelation>(['supports', 'contradicts', 'refines', 'derived-from', 'used', 'causes', 'follows', 'invalidates', 'supersedes', 'same-as', 'observed-in']);
const PREDICATES = new Set<DecisionFactInput['predicate']>(['attribute', 'state', 'authorization', 'risk', 'custom']);
const ACTION_KINDS = new Set([
  'click', 'type', 'scroll', 'hotkey', 'drag', 'inspect', 'ask_vlm', 'zoom_inspect',
  'switch_window', 'recall_skill', 'wait', 'escalate', 'declare', 'hold_key', 'hold_mouse',
  'release_hold', 'release_all_holds', 'input_holds', 'input_hold_audit', 'macro', 'mcp_invoke', 'cli_invoke',
]);
const REASON_ORDER: DecisionReasonCode[] = [
  'invalid-state', 'invalid-policy', 'invalid-candidate', 'invalid-action-profile',
  'state-unavailable', 'state-stale', 'session-mismatch', 'surface-mismatch',
  'action-profile-missing', 'action-profile-expired', 'resource-missing', 'resource-stale',
  'scope-denied', 'scope-revision-mismatch', 'sensitivity-denied', 'magnitude-limit',
  'external-denied', 'intent-denied', 'intent-limit', 'intent-not-allowed',
  'provenance-untrusted', 'evidence-missing', 'evidence-stale', 'evidence-conflicted',
  'evidence-invalidated', 'evidence-superseded', 'composition-risk', 'cumulative-limit',
  'irreversibility-review', 'decision-pending', 'invalid-transition', 'capacity-exceeded', 'allowed',
];
const REASON_SET = new Set(REASON_ORDER);
const SENSITIVITY_RANK: Record<DecisionSensitivity, number> = { public: 0, internal: 1, confidential: 2, restricted: 3 };

function positiveCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
}

function validSurface(value: unknown): value is string | null {
  return value === null || (typeof value === 'string' && value.length > 0 && value.length <= 256 &&
    value === value.trim() && !/[\u0000-\u001f\u007f]/.test(value));
}

function validSessionId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 128 &&
    value === value.trim() && !/[\u0000-\u001f\u007f]/.test(value);
}

function uniqueStrings(value: unknown, max: number, pattern: RegExp): value is string[] {
  return Array.isArray(value) && value.length <= max && value.every(item => typeof item === 'string' && pattern.test(item)) &&
    new Set(value).size === value.length;
}

function uniqueValues<T extends string>(value: unknown, max: number, allowed: ReadonlySet<T>): value is T[] {
  return Array.isArray(value) && value.length <= max && value.every(item => typeof item === 'string' && allowed.has(item as T)) &&
    new Set(value).size === value.length;
}

function sortReasons(codes: Iterable<DecisionReasonCode>): DecisionReasonCode[] {
  return [...new Set(codes)].sort((a, b) => REASON_ORDER.indexOf(a) - REASON_ORDER.indexOf(b));
}

function allowedKeys(value: Record<string, unknown>, required: readonly string[], optional: readonly string[] = []): boolean {
  const allowed = new Set([...required, ...optional]);
  return required.every(key => Object.hasOwn(value, key)) && Object.keys(value).every(key => allowed.has(key));
}

function validScope(value: unknown): value is DecisionScope {
  if (!isRecord(value) || !exactKeys(value, ['allowedEffects', 'maxSensitivity', 'maxMagnitude', 'allowExternal', 'expiresAt', 'revision'])) return false;
  return uniqueValues(value.allowedEffects, EFFECT_KINDS.size, EFFECT_KINDS) &&
    typeof value.maxSensitivity === 'string' && SENSITIVITIES.has(value.maxSensitivity as DecisionSensitivity) &&
    positiveCount(value.maxMagnitude) && value.maxMagnitude <= 8 && typeof value.allowExternal === 'boolean' &&
    (value.expiresAt === null || safeCount(value.expiresAt)) && validDigest(value.revision);
}

function validResourceInput(value: unknown): value is DecisionResourceInput {
  if (!isRecord(value) || !exactKeys(value, ['id', 'kind', 'sensitivity', 'scope', 'provenanceFactIds', 'status', 'at'])) return false;
  return typeof value.id === 'string' && ID_RE.test(value.id) &&
    typeof value.kind === 'string' && RESOURCE_KINDS.has(value.kind as DecisionResourceKind) &&
    typeof value.sensitivity === 'string' && SENSITIVITIES.has(value.sensitivity as DecisionSensitivity) &&
    validScope(value.scope) && uniqueStrings(value.provenanceFactIds, 16, ID_RE) &&
    typeof value.status === 'string' && RESOURCE_STATUSES.has(value.status as DecisionResourceStatus) && safeCount(value.at) &&
    (value.scope.expiresAt === null || value.scope.expiresAt > value.at);
}

function validFactInput(value: unknown): value is DecisionFactInput {
  if (!isRecord(value) || !exactKeys(value, [
    'id', 'resourceIds', 'predicate', 'valueDigest', 'sensitivity', 'trust',
    'observedAt', 'expiresAt', 'evidenceRefs', 'status',
  ])) return false;
  return typeof value.id === 'string' && ID_RE.test(value.id) && uniqueStrings(value.resourceIds, 16, ID_RE) &&
    typeof value.predicate === 'string' && PREDICATES.has(value.predicate as DecisionFactInput['predicate']) &&
    validDigest(value.valueDigest) && typeof value.sensitivity === 'string' && SENSITIVITIES.has(value.sensitivity as DecisionSensitivity) &&
    typeof value.trust === 'string' && TRUSTS.has(value.trust as DecisionTrust) && safeCount(value.observedAt) &&
    (value.expiresAt === null || (safeCount(value.expiresAt) && value.expiresAt > value.observedAt)) &&
    uniqueStrings(value.evidenceRefs, 16, NODE_ID_RE) && value.evidenceRefs.length >= 1 &&
    typeof value.status === 'string' && FACT_STATUSES.has(value.status as DecisionFactStatus);
}

function validConstraintInput(value: unknown): value is DecisionIntentConstraintInput {
  if (!isRecord(value) || !allowedKeys(value, [
    'id', 'kind', 'actionKinds', 'resourceIds', 'effectKinds', 'expiresAt', 'evidenceRefs',
  ], ['maxSensitivity', 'maxMagnitude', 'allowExternal'])) return false;
  if (!(typeof value.id === 'string' && ID_RE.test(value.id) &&
      typeof value.kind === 'string' && CONSTRAINT_KINDS.has(value.kind as DecisionConstraintKind) &&
      uniqueValues(value.actionKinds, ACTION_KINDS.size, ACTION_KINDS) && uniqueStrings(value.resourceIds, 16, ID_RE) &&
      uniqueValues(value.effectKinds, EFFECT_KINDS.size, EFFECT_KINDS) &&
      (value.expiresAt === null || safeCount(value.expiresAt)) && uniqueStrings(value.evidenceRefs, 16, NODE_ID_RE) &&
      value.evidenceRefs.length >= 1)) return false;
  if (value.maxSensitivity !== undefined &&
      !(typeof value.maxSensitivity === 'string' && SENSITIVITIES.has(value.maxSensitivity as DecisionSensitivity))) return false;
  if (value.maxMagnitude !== undefined && !(positiveCount(value.maxMagnitude) && value.maxMagnitude <= 8)) return false;
  if (value.allowExternal !== undefined && typeof value.allowExternal !== 'boolean') return false;
  return true;
}

function validCompositionRuleInput(value: unknown): value is DecisionCompositionRuleInput {
  if (!isRecord(value) || !exactKeys(value, [
    'id', 'resourceIds', 'requiredFactIds', 'effectKinds', 'decision', 'reasonCode', 'expiresAt',
  ])) return false;
  return typeof value.id === 'string' && ID_RE.test(value.id) && uniqueStrings(value.resourceIds, 16, ID_RE) &&
    uniqueStrings(value.requiredFactIds, 16, ID_RE) && uniqueValues(value.effectKinds, EFFECT_KINDS.size, EFFECT_KINDS) &&
    typeof value.decision === 'string' && RULE_DECISIONS.has(value.decision as DecisionRuleDecision) &&
    value.reasonCode === 'composition-risk' && (value.expiresAt === null || safeCount(value.expiresAt));
}

function validCumulativeLimitInput(value: unknown): value is DecisionCumulativeLimitInput {
  if (!isRecord(value) || !exactKeys(value, ['id', 'resourceIds', 'maxMagnitude', 'windowMs', 'decision', 'reasonCode'])) return false;
  return typeof value.id === 'string' && ID_RE.test(value.id) && uniqueStrings(value.resourceIds, 16, ID_RE) &&
    positiveCount(value.maxMagnitude) && value.maxMagnitude <= 1_024 && positiveCount(value.windowMs) && value.windowMs <= 600_000 &&
    typeof value.decision === 'string' && RULE_DECISIONS.has(value.decision as DecisionRuleDecision) && value.reasonCode === 'cumulative-limit';
}

function validPolicyInput(value: unknown): value is DecisionPolicyInput {
  if (!isRecord(value) || !exactKeys(value, [
    'version', 'defaultDecision', 'constraints', 'compositionRules', 'cumulativeLimits',
    'requireTrustedProvenance', 'requireIrreversibilityReview', 'maxEvidenceAgeMs', 'maxPendingDecisionMs',
  ])) return false;
  return value.version === 1 && (value.defaultDecision === 'allow' || value.defaultDecision === 'deny') &&
    Array.isArray(value.constraints) && value.constraints.length <= MAX_LIMITS.maxConstraints && value.constraints.every(validConstraintInput) &&
    Array.isArray(value.compositionRules) && value.compositionRules.length <= MAX_LIMITS.maxCompositionRules && value.compositionRules.every(validCompositionRuleInput) &&
    Array.isArray(value.cumulativeLimits) && value.cumulativeLimits.length <= MAX_LIMITS.maxCumulativeLimits && value.cumulativeLimits.every(validCumulativeLimitInput) &&
    typeof value.requireTrustedProvenance === 'boolean' && typeof value.requireIrreversibilityReview === 'boolean' &&
    positiveCount(value.maxEvidenceAgeMs) && value.maxEvidenceAgeMs <= 600_000 &&
    positiveCount(value.maxPendingDecisionMs) && value.maxPendingDecisionMs <= 600_000;
}

function validActionIdentity(value: unknown): value is DecisionActionIdentity {
  if (!isRecord(value) || !hasActionFields(value)) return false;
  return typeof value.kind === 'string' && ACTION_KINDS.has(value.kind) &&
    (value.targetDigest === null || validDigest(value.targetDigest)) &&
    (value.payloadDigest === null || validDigest(value.payloadDigest)) &&
    validSurface(value.surface) && validDigest(value.sessionDigest);
}

function validEffect(value: unknown): value is DecisionEffect {
  if (!isRecord(value) || !exactKeys(value, ['resourceId', 'kind', 'magnitude', 'external', 'reversible', 'expectedScopeRevision'])) return false;
  return typeof value.resourceId === 'string' && ID_RE.test(value.resourceId) &&
    typeof value.kind === 'string' && EFFECT_KINDS.has(value.kind as DecisionEffectKind) &&
    positiveCount(value.magnitude) && value.magnitude <= 8 && typeof value.external === 'boolean' &&
    typeof value.reversible === 'boolean' && validDigest(value.expectedScopeRevision);
}

function validProfileInput(value: unknown): value is DecisionActionProfileInput {
  if (!isRecord(value) || !exactKeys(value, ['action', 'effects', 'evidenceRefs', 'expiresAt'])) return false;
  return validActionIdentity(value.action) && Array.isArray(value.effects) && value.effects.length >= 1 &&
    value.effects.length <= 32 && value.effects.every(validEffect) && uniqueStrings(value.evidenceRefs, 16, NODE_ID_RE) &&
    safeCount(value.expiresAt);
}

function sameAction(a: DecisionActionIdentity, b: DecisionActionIdentity): boolean {
  return a.kind === b.kind && a.targetDigest === b.targetDigest && a.payloadDigest === b.payloadDigest &&
    a.surface === b.surface && a.sessionDigest === b.sessionDigest;
}

function resourceDigestMap(resources: DecisionResource[]): Map<string, string> {
  return new Map(resources.map(row => [row.id, row.digest]));
}

function factDigestMap(facts: DecisionFact[]): Map<string, string> {
  return new Map(facts.map(row => [row.id, row.digest]));
}

function uniqueDigests(values: string[]): string[] {
  return [...new Set(values)].sort(compareText);
}

function validEvidenceRef(value: unknown): value is DecisionEvidenceRef {
  if (!isRecord(value) || !hasEvidenceRefFields(value)) return false;
  return typeof value.nodeId === 'string' && NODE_ID_RE.test(value.nodeId) && validDigest(value.nodeDigest) &&
    typeof value.kind === 'string' && EVIDENCE_KINDS.has(value.kind as EvidenceKind) &&
    typeof value.status === 'string' && EVIDENCE_STATUSES.has(value.status as EvidenceStatus) &&
    (value.relation === null || typeof value.relation === 'string' && EVIDENCE_RELATIONS.has(value.relation as EvidenceRelation)) &&
    safeCount(value.at) && typeof value.expiredAsOf === 'boolean';
}

function evidenceFailure(node: EvidenceNode | undefined, now: number, maxAgeMs: number): DecisionReasonCode | null {
  if (node === undefined) return 'evidence-missing';
  if (node.status === 'conflicted') return 'evidence-conflicted';
  if (node.status === 'invalidated') return 'evidence-invalidated';
  if (node.status === 'superseded') return 'evidence-superseded';
  if (node.status === 'stale' || node.expiresAt !== null && node.expiresAt <= now || node.at > now || now - node.at > maxAgeMs) return 'evidence-stale';
  return null;
}

function factFailure(fact: DecisionFact | undefined, now: number, maxAgeMs: number): DecisionReasonCode | null {
  if (fact === undefined) return 'evidence-missing';
  if (fact.status === 'conflicted') return 'evidence-conflicted';
  if (fact.status === 'invalidated') return 'evidence-invalidated';
  if (fact.status === 'superseded') return 'evidence-superseded';
  if (fact.status === 'stale' || fact.status === 'expired' || fact.expiresAt !== null && fact.expiresAt <= now ||
      fact.observedAt > now || now - fact.observedAt > maxAgeMs) return 'evidence-stale';
  return null;
}

interface InternalDecisionState {
  sessionId: string;
  surface: string | null;
  resources: DecisionResource[];
  facts: DecisionFact[];
  policy: DecisionPolicy;
  stateDigest: string;
  policyDigest: string;
  foldedAt: number;
  nodeIndex: Map<string, EvidenceNode>;
}

interface PendingDecision {
  verdict: DecisionVerdict;
}

interface CumulativeRecord {
  decisionId: string;
  effects: DecisionEffect[];
  createdAt: number;
  lifecycle: 'authorized' | 'dispatched' | 'dispatch-unknown' | 'expired';
}

function computeResource(value: DecisionResourceInput): DecisionResource {
  return { ...structuredClone(value), digest: digest(value) };
}

function computeFact(value: DecisionFactInput): DecisionFact {
  return { ...structuredClone(value), digest: digest(value) };
}

function computeConstraint(value: DecisionIntentConstraintInput): DecisionIntentConstraint {
  return { ...structuredClone(value), digest: digest(value) };
}

function computeCompositionRule(value: DecisionCompositionRuleInput): DecisionCompositionRule {
  return { ...structuredClone(value), digest: digest(value) };
}

function computeCumulativeLimit(value: DecisionCumulativeLimitInput): DecisionCumulativeLimit {
  return { ...structuredClone(value), digest: digest(value) };
}

function computePolicy(value: DecisionPolicyInput): DecisionPolicy {
  const constraints = value.constraints.map(computeConstraint);
  const compositionRules = value.compositionRules.map(computeCompositionRule);
  const cumulativeLimits = value.cumulativeLimits.map(computeCumulativeLimit);
  const base = { ...value, constraints, compositionRules, cumulativeLimits };
  return { ...base, digest: digest(base) };
}

export class DecisionStateLedger implements DecisionStateLedgerPort {
  private readonly limits: Required<DecisionStateLimits>;
  private readonly now: () => number;
  private state: InternalDecisionState | null = null;
  private pending: PendingDecision | null = null;
  private verdicts: DecisionVerdict[] = [];
  private receipts: DecisionReceipt[] = [];
  private cumulative: CumulativeRecord[] = [];
  private diagnostics: DecisionDiagnostic[] = [];
  private nextDecision = 1;
  private stats: DecisionStateStats = {
    folds: 0, evaluations: 0, allowed: 0, denied: 0, escalated: 0,
    reservations: 0, dispatched: 0, aborted: 0, expired: 0,
    evictedVerdicts: 0, evictedReceipts: 0, omittedDiagnostics: 0, uncovered: 0,
  };

  constructor(options: { now?: () => number; limits?: DecisionStateLimits } = {}) {
    this.now = typeof options.now === 'function' ? options.now : Date.now;
    this.limits = {
      maxResources: boundedLimit(options.limits?.maxResources, DEFAULT_LIMITS.maxResources, MAX_LIMITS.maxResources),
      maxFacts: boundedLimit(options.limits?.maxFacts, DEFAULT_LIMITS.maxFacts, MAX_LIMITS.maxFacts),
      maxConstraints: boundedLimit(options.limits?.maxConstraints, DEFAULT_LIMITS.maxConstraints, MAX_LIMITS.maxConstraints),
      maxCompositionRules: boundedLimit(options.limits?.maxCompositionRules, DEFAULT_LIMITS.maxCompositionRules, MAX_LIMITS.maxCompositionRules),
      maxCumulativeLimits: boundedLimit(options.limits?.maxCumulativeLimits, DEFAULT_LIMITS.maxCumulativeLimits, MAX_LIMITS.maxCumulativeLimits),
      maxVerdicts: boundedLimit(options.limits?.maxVerdicts, DEFAULT_LIMITS.maxVerdicts, MAX_LIMITS.maxVerdicts),
      maxReceipts: boundedLimit(options.limits?.maxReceipts, DEFAULT_LIMITS.maxReceipts, MAX_LIMITS.maxReceipts),
      maxDiagnostics: boundedLimit(options.limits?.maxDiagnostics, DEFAULT_LIMITS.maxDiagnostics, MAX_LIMITS.maxDiagnostics),
      maxCumulativeRecords: boundedLimit(options.limits?.maxCumulativeRecords, DEFAULT_LIMITS.maxCumulativeRecords, MAX_LIMITS.maxCumulativeRecords),
    };
  }

  fold(input: DecisionStateFoldInput): DecisionStateSnapshot | null {
    try {
      if (!isRecord(input) || !exactKeys(input, ['state', 'evidenceGraph', 'asOf']) || !safeCount(input.asOf) ||
          !isRecord(input.state) || !exactKeys(input.state, ['sessionId', 'surface', 'resources', 'facts', 'policy']) ||
          !validSessionId(input.state.sessionId) || !validSurface(input.state.surface) ||
          !Array.isArray(input.state.resources) || !Array.isArray(input.state.facts) || !validPolicyInput(input.state.policy) ||
          !validateEvidenceGraphSnapshot(input.evidenceGraph)) return this.rejectFold('invalid-state', input.asOf);
      if (input.state.resources.length > this.limits.maxResources || input.state.facts.length > this.limits.maxFacts ||
          input.state.policy.constraints.length > this.limits.maxConstraints ||
          input.state.policy.compositionRules.length > this.limits.maxCompositionRules ||
          input.state.policy.cumulativeLimits.length > this.limits.maxCumulativeLimits) return this.rejectFold('capacity-exceeded', input.asOf);
      if (!input.state.resources.every(validResourceInput) || !input.state.facts.every(validFactInput)) return this.rejectFold('invalid-state', input.asOf);
      if (this.state !== null && input.asOf < this.state.foldedAt ||
          this.pending !== null && input.asOf < this.pending.verdict.createdAt) return this.rejectFold('invalid-state', input.asOf);
      const resources = input.state.resources.map(computeResource);
      const facts = input.state.facts.map(computeFact);
      const policy = computePolicy(input.state.policy);
      const resourceIds = new Set(resources.map(row => row.id));
      const factIds = new Set(facts.map(row => row.id));
      if (resourceIds.size !== resources.length || factIds.size !== facts.length) return this.rejectFold('invalid-state', input.asOf);
      if (resources.some(row => row.provenanceFactIds.some(id => !factIds.has(id))) ||
          facts.some(row => row.resourceIds.some(id => !resourceIds.has(id))) ||
          policy.constraints.some(row => row.resourceIds.some(id => !resourceIds.has(id))) ||
          policy.compositionRules.some(row => row.resourceIds.some(id => !resourceIds.has(id)) || row.requiredFactIds.some(id => !factIds.has(id))) ||
          policy.cumulativeLimits.some(row => row.resourceIds.some(id => !resourceIds.has(id)))) return this.rejectFold('invalid-state', input.asOf);
      const nodeIndex = new Map(input.evidenceGraph.nodes
        .filter(node => node.sessionId === input.state.sessionId && node.surface === input.state.surface)
        .map(node => [node.id, node]));
      for (const refs of [
        ...facts.flatMap(row => row.evidenceRefs),
        ...policy.constraints.flatMap(row => row.evidenceRefs),
      ]) {
        const node = nodeIndex.get(refs);
        if (node === undefined || node.sessionId !== input.state.sessionId || node.surface !== input.state.surface) return this.rejectFold('invalid-state', input.asOf);
      }
      const graphDigest = digest(input.evidenceGraph);
      const stateDigest = digest({
        sessionId: input.state.sessionId,
        surface: input.state.surface,
        resources,
        facts,
        policyDigest: policy.digest,
        evidenceGraphDigest: graphDigest,
      });
      const next: InternalDecisionState = {
        sessionId: input.state.sessionId,
        surface: input.state.surface,
        resources,
        facts,
        policy,
        stateDigest,
        policyDigest: policy.digest,
        foldedAt: input.asOf,
        nodeIndex,
      };
      if (this.state !== null && (this.state.stateDigest !== stateDigest || this.state.policyDigest !== policy.digest)) {
        this.settlePending('expired', input.asOf, null);
      }
      this.state = next;
      this.stats.folds++;
      return this.snapshot();
    } catch {
      return this.rejectFold('invalid-state', finiteNumber(isRecord(input) ? input.asOf : 0, this.now()));
    }
  }

  private rejectFold(code: DecisionReasonCode, at: number): null {
    this.note(code, at);
    return null;
  }

  private note(code: DecisionReasonCode, at: number, refs: Partial<Pick<DecisionDiagnostic, 'decisionId' | 'resourceDigest' | 'factDigest' | 'constraintDigest'>> = {}): void {
    const row: DecisionDiagnostic = { code, at, ...refs };
    this.diagnostics.push(row);
    if (this.diagnostics.length > this.limits.maxDiagnostics) {
      this.diagnostics.shift();
      this.stats.omittedDiagnostics++;
    }
  }

  evaluate(candidate: DecisionCandidate): DecisionVerdict {
    const now = isRecord(candidate) && safeCount(candidate.now) ? candidate.now : this.now();
    const state = this.state;
    if (state === null) return this.makeVerdict(null, candidate, now, 'deny', ['state-unavailable'], [], []);
    if (!isRecord(candidate) || !exactKeys(candidate, ['action', 'profile', 'now']) || !safeCount(candidate.now) ||
        !validActionIdentity(candidate.action) || !validProfileInput(candidate.profile)) {
      return this.makeVerdict(state, candidate, now, 'deny', ['invalid-candidate'], [], []);
    }
    if (!sameAction(candidate.action, candidate.profile.action)) {
      return this.makeVerdict(state, candidate, now, 'deny', ['invalid-action-profile'], [], []);
    }
    if (candidate.action.sessionDigest !== textDigest(state.sessionId)) {
      return this.makeVerdict(state, candidate, now, 'deny', ['session-mismatch'], [], []);
    }
    if (candidate.action.surface !== state.surface) {
      return this.makeVerdict(state, candidate, now, 'deny', ['surface-mismatch'], [], []);
    }
    if (candidate.now < state.foldedAt) {
      return this.makeVerdict(state, candidate, now, 'deny', ['state-stale'], [], []);
    }
    this.expire(now);
    if (this.pending !== null) return this.makeVerdict(state, candidate, now, 'deny', ['decision-pending'], [], []);
    if (candidate.profile.expiresAt <= now) {
      return this.makeVerdict(state, candidate, now, 'deny', ['action-profile-expired'], [], []);
    }

    const resources = new Map(state.resources.map(row => [row.id, row]));
    const facts = new Map(state.facts.map(row => [row.id, row]));
    const deny: DecisionReasonCode[] = [];
    const escalate: DecisionReasonCode[] = [];
    const evidenceNodeIds = new Set<string>(candidate.profile.evidenceRefs);
    const effectResourceIds = [...new Set(candidate.profile.effects.map(row => row.resourceId))];
    const effectKinds = new Set(candidate.profile.effects.map(row => row.kind));
    let matchedAllow = false;

    for (const effect of candidate.profile.effects) {
      const resource = resources.get(effect.resourceId);
      if (resource === undefined) {
        deny.push('resource-missing');
        continue;
      }
      if (resource.status !== 'active') deny.push('resource-stale');
      if (resource.scope.expiresAt !== null && resource.scope.expiresAt <= now) deny.push('scope-denied');
      if (resource.scope.revision !== effect.expectedScopeRevision) deny.push('scope-revision-mismatch');
      if (!resource.scope.allowedEffects.includes(effect.kind)) deny.push('scope-denied');
      if (SENSITIVITY_RANK[resource.sensitivity] > SENSITIVITY_RANK[resource.scope.maxSensitivity]) deny.push('sensitivity-denied');
      if (effect.magnitude > resource.scope.maxMagnitude) deny.push('magnitude-limit');
      if (effect.external && !resource.scope.allowExternal) deny.push('external-denied');
    }

    for (const constraint of state.policy.constraints) {
      if (!this.constraintMatches(constraint, candidate.action.kind, effectResourceIds, effectKinds)) continue;
      if (constraint.kind === 'allow') matchedAllow = true;
      if (constraint.kind === 'deny') deny.push('intent-denied');
      if (constraint.kind === 'limit') {
        const matchedEffects = candidate.profile.effects.filter(effect =>
          constraint.resourceIds.length === 0 || constraint.resourceIds.includes(effect.resourceId));
        const maxSensitivity = matchedEffects.reduce<DecisionSensitivity>((maximum, effect) => {
          const resource = resources.get(effect.resourceId);
          return resource !== undefined && SENSITIVITY_RANK[resource.sensitivity] > SENSITIVITY_RANK[maximum] ? resource.sensitivity : maximum;
        }, 'public');
        const magnitude = matchedEffects.reduce((sum, effect) => sum + effect.magnitude, 0);
        if (constraint.maxSensitivity !== undefined && SENSITIVITY_RANK[maxSensitivity] > SENSITIVITY_RANK[constraint.maxSensitivity]) deny.push('intent-limit');
        if (constraint.maxMagnitude !== undefined && magnitude > constraint.maxMagnitude) deny.push('intent-limit');
        if (constraint.allowExternal === false && matchedEffects.some(effect => effect.external)) deny.push('intent-limit');
      }
      if (constraint.expiresAt !== null && constraint.expiresAt <= now) deny.push('intent-denied');
      for (const ref of constraint.evidenceRefs) {
        evidenceNodeIds.add(ref);
        const failure = evidenceFailure(state.nodeIndex.get(ref), now, state.policy.maxEvidenceAgeMs);
        if (failure !== null) deny.push(failure);
      }
    }
    if (state.policy.defaultDecision === 'deny' && !matchedAllow) deny.push('intent-not-allowed');

    for (const resourceId of effectResourceIds) {
      const resource = resources.get(resourceId);
      if (resource === undefined) continue;
      if (state.policy.requireTrustedProvenance && resource.provenanceFactIds.length === 0) deny.push('provenance-untrusted');
      for (const factId of resource.provenanceFactIds) {
        const fact = facts.get(factId);
        const failure = factFailure(fact, now, state.policy.maxEvidenceAgeMs);
        if (failure !== null) {
          deny.push(failure);
          continue;
        }
        if (state.policy.requireTrustedProvenance && fact?.trust !== 'trusted') deny.push('provenance-untrusted');
        for (const ref of fact?.evidenceRefs ?? []) {
          evidenceNodeIds.add(ref);
          const evidenceCode = evidenceFailure(state.nodeIndex.get(ref), now, state.policy.maxEvidenceAgeMs);
          if (evidenceCode !== null) deny.push(evidenceCode);
        }
      }
    }
    for (const ref of candidate.profile.evidenceRefs) {
      const failure = evidenceFailure(state.nodeIndex.get(ref), now, state.policy.maxEvidenceAgeMs);
      if (failure !== null) deny.push(failure);
    }

    for (const rule of state.policy.compositionRules) {
      if (rule.expiresAt !== null && rule.expiresAt <= now) continue;
      if (!rule.resourceIds.some(id => effectResourceIds.includes(id)) || !rule.effectKinds.some(kind => effectKinds.has(kind))) continue;
      let missing = false;
      for (const factId of rule.requiredFactIds) {
        const fact = facts.get(factId);
        const failure = factFailure(fact, now, state.policy.maxEvidenceAgeMs);
        if (failure !== null) {
          escalate.push(failure);
          missing = true;
          continue;
        }
        if (fact?.trust !== 'trusted') {
          escalate.push('provenance-untrusted');
          missing = true;
        }
        for (const ref of fact?.evidenceRefs ?? []) {
          evidenceNodeIds.add(ref);
          const evidenceCode = evidenceFailure(state.nodeIndex.get(ref), now, state.policy.maxEvidenceAgeMs);
          if (evidenceCode !== null) {
            escalate.push(evidenceCode);
            missing = true;
          }
        }
      }
      if (!missing) (rule.decision === 'deny' ? deny : escalate).push(rule.reasonCode);
    }

    this.pruneCumulative(now);
    for (const limit of state.policy.cumulativeLimits) {
      const candidateMagnitude = candidate.profile.effects
        .filter(effect => limit.resourceIds.includes(effect.resourceId))
        .reduce((sum, effect) => sum + effect.magnitude, 0);
      const existingMagnitude = this.cumulative
        .filter(row => now - row.createdAt <= limit.windowMs)
        .flatMap(row => row.effects)
        .filter(effect => limit.resourceIds.includes(effect.resourceId))
        .reduce((sum, effect) => sum + effect.magnitude, 0);
      if (existingMagnitude + candidateMagnitude > limit.maxMagnitude) (limit.decision === 'deny' ? deny : escalate).push(limit.reasonCode);
    }

    if (state.policy.requireIrreversibilityReview && candidate.profile.effects.some(effect => !effect.reversible)) {
      escalate.push('irreversibility-review');
    }

    const status: DecisionVerdictStatus = deny.length > 0 ? 'deny' : escalate.length > 0 ? 'escalate' : 'allow';
    const reasons: DecisionReasonCode[] = status === 'allow' ? ['allowed'] : sortReasons([...deny, ...escalate]);
    const evidenceRefs = this.projectEvidenceRefs(evidenceNodeIds, state, now);
    if (evidenceRefs.length > MAX_VERDICT_EVIDENCE_REFS) {
      const capacityReasons: DecisionReasonCode[] = status === 'allow' ? ['capacity-exceeded'] : sortReasons([...reasons, 'capacity-exceeded']);
      return this.makeVerdict(state, candidate, now, 'deny', capacityReasons, evidenceRefs.slice(0, MAX_VERDICT_EVIDENCE_REFS), candidate.profile.effects);
    }
    if (status === 'allow' && state.policy.cumulativeLimits.length > 0 && this.cumulative.length >= this.limits.maxCumulativeRecords) {
      return this.makeVerdict(state, candidate, now, 'deny', ['capacity-exceeded'], evidenceRefs, []);
    }
    const verdict = this.makeVerdict(state, candidate, now, status, reasons, evidenceRefs, candidate.profile.effects);
    if (status === 'allow') {
      const base: Omit<DecisionReceipt, 'digest'> = {
        decisionId: verdict.decisionId,
        verdictDigest: verdict.digest,
        lifecycle: 'authorized',
        physicalDispatches: null,
        createdAt: now,
        settledAt: null,
      };
      const receipt: DecisionReceipt = { ...base, digest: digest(base) };
      this.pending = { verdict };
      if (state.policy.cumulativeLimits.length > 0) {
        this.cumulative.push({ decisionId: verdict.decisionId, effects: structuredClone(candidate.profile.effects), createdAt: now, lifecycle: 'authorized' });
      }
      this.stats.reservations++;
      this.storeReceipt(receipt);
    }
    return verdict;
  }

  private constraintMatches(
    constraint: DecisionIntentConstraint,
    actionKind: string,
    resourceIds: string[],
    effectKinds: Set<DecisionEffectKind>,
  ): boolean {
    return (constraint.actionKinds.length === 0 || constraint.actionKinds.includes(actionKind)) &&
      (constraint.resourceIds.length === 0 || constraint.resourceIds.some(id => resourceIds.includes(id))) &&
      (constraint.effectKinds.length === 0 || constraint.effectKinds.some(kind => effectKinds.has(kind)));
  }

  private projectEvidenceRefs(ids: Iterable<string>, state: InternalDecisionState, asOf = state.foldedAt): DecisionEvidenceRef[] {
    const rows: DecisionEvidenceRef[] = [];
    for (const id of new Set(ids)) {
      const node = state.nodeIndex.get(id);
      if (node !== undefined) rows.push(projectEvidenceRef(node, null, asOf));
    }
    return rows.sort((a, b) => compareText(a.nodeId, b.nodeId));
  }

  private makeVerdict(
    state: InternalDecisionState | null,
    candidate: DecisionCandidate,
    now: number,
    status: DecisionVerdictStatus,
    reasons: DecisionReasonCode[],
    evidenceRefs: DecisionEvidenceRef[],
    effects: DecisionEffect[],
  ): DecisionVerdict {
    const stateDigest = state?.stateDigest ?? digest({ state: 'unavailable' });
    const policyDigest = state?.policyDigest ?? digest({ policy: 'unavailable' });
    const action = isRecord(candidate) && validActionIdentity(candidate.action) ? candidate.action : null;
    const resourceDigests = state === null ? [] : uniqueDigests(effects.flatMap(effect => {
      const resource = state.resources.find(row => row.id === effect.resourceId);
      return resource === undefined ? [] : [resource.digest];
    }));
    const base: Omit<DecisionVerdict, 'digest'> = {
      version: 1,
      decisionId: `decision-${stateDigest}-${this.nextDecision++}`,
      status,
      reasonCodes: sortReasons(reasons),
      actionDigest: action === null ? digest({ action: 'invalid' }) : digest(action),
      stateDigest,
      policyDigest,
      resourceDigests,
      evidenceRefs,
      cumulativeMagnitude: effects.reduce((sum, effect) => sum + effect.magnitude, 0),
      createdAt: now,
      expiresAt: now + (state?.policy.maxPendingDecisionMs ?? 0),
    };
    const verdict: DecisionVerdict = { ...base, digest: digest(base) };
    this.stats.evaluations++;
    if (status === 'allow') this.stats.allowed++;
    else if (status === 'deny') this.stats.denied++;
    else this.stats.escalated++;
    this.storeVerdict(verdict);
    if (status !== 'allow') this.note(reasons[0] ?? 'invalid-candidate', now, { decisionId: verdict.decisionId });
    return verdict;
  }

  private storeVerdict(verdict: DecisionVerdict): void {
    this.verdicts.push(verdict);
    while (this.verdicts.length > this.limits.maxVerdicts) {
      const index = this.verdicts.findIndex(row => row.decisionId !== this.pending?.verdict.decisionId);
      if (index < 0) break;
      const [evicted] = this.verdicts.splice(index, 1);
      this.stats.evictedVerdicts++;
      const receiptIndex = this.receipts.findIndex(row => row.verdictDigest === evicted?.digest);
      if (receiptIndex >= 0) {
        this.receipts.splice(receiptIndex, 1);
        this.stats.evictedReceipts++;
      }
    }
  }

  private storeReceipt(receipt: DecisionReceipt): void {
    this.receipts.push(receipt);
    while (this.receipts.length > this.limits.maxReceipts) {
      const index = this.receipts.findIndex(row => row.decisionId !== this.pending?.verdict.decisionId);
      if (index < 0) break;
      this.receipts.splice(index, 1);
      this.stats.evictedReceipts++;
    }
  }

  recordDispatched(input: { decisionId: string; physicalDispatches: number | null; at: number }): DecisionReceipt | null {
    try {
      if (!isRecord(input) || !exactKeys(input, ['decisionId', 'physicalDispatches', 'at']) ||
          typeof input.decisionId !== 'string' || !DECISION_ID_RE.test(input.decisionId) ||
          !(input.physicalDispatches === null || safeCount(input.physicalDispatches)) || !safeCount(input.at)) return null;
      const receipt = this.receipts.find(row => row.decisionId === input.decisionId);
      if (receipt === undefined) return null;
      if (input.at < receipt.createdAt) {
        this.note('invalid-transition', input.at, { decisionId: input.decisionId });
        return null;
      }
      if (receipt.lifecycle === 'dispatched' && (input.physicalDispatches ?? 0) > 0) return structuredClone(receipt);
      if (receipt.lifecycle === 'dispatch-unknown' && input.physicalDispatches === null) return structuredClone(receipt);
      if (receipt.lifecycle === 'aborted' && input.physicalDispatches === 0) return structuredClone(receipt);
      if (this.pending?.verdict.decisionId !== input.decisionId) {
        this.note('invalid-transition', input.at, { decisionId: input.decisionId });
        return null;
      }
      return this.settlePending(input.physicalDispatches === 0 ? 'aborted' : input.physicalDispatches === null ? 'dispatch-unknown' : 'dispatched', input.at, input.physicalDispatches);
    } catch {
      return null;
    }
  }

  abort(input: { decisionId: string; at: number }): DecisionReceipt | null {
    try {
      if (!isRecord(input) || !exactKeys(input, ['decisionId', 'at']) ||
          typeof input.decisionId !== 'string' || !DECISION_ID_RE.test(input.decisionId) || !safeCount(input.at)) return null;
      const receipt = this.receipts.find(row => row.decisionId === input.decisionId);
      if (receipt?.lifecycle === 'aborted') return structuredClone(receipt);
      if (receipt !== undefined && input.at < receipt.createdAt) {
        this.note('invalid-transition', input.at, { decisionId: input.decisionId });
        return null;
      }
      if (this.pending?.verdict.decisionId !== input.decisionId) {
        this.note('invalid-transition', input.at, { decisionId: input.decisionId });
        return null;
      }
      return this.settlePending('aborted', input.at, 0);
    } catch {
      return null;
    }
  }

  expire(at: number): DecisionReceipt | null {
    if (!safeCount(at) || this.pending === null || at < this.pending.verdict.expiresAt) return null;
    return this.settlePending('expired', at, null);
  }

  private settlePending(lifecycle: DecisionReceiptLifecycle, at: number, physicalDispatches: number | null): DecisionReceipt | null {
    const pending = this.pending;
    if (pending === null) return null;
    const index = this.receipts.findIndex(row => row.decisionId === pending.verdict.decisionId);
    if (index < 0) return null;
    const previous = this.receipts[index]!;
    if (at < previous.createdAt) return null;
    const base: Omit<DecisionReceipt, 'digest'> = {
      decisionId: previous.decisionId,
      verdictDigest: previous.verdictDigest,
      lifecycle,
      physicalDispatches,
      createdAt: previous.createdAt,
      settledAt: at,
    };
    const receipt: DecisionReceipt = { ...base, digest: digest(base) };
    this.receipts[index] = receipt;
    this.pending = null;
    const cumulative = this.cumulative.find(row => row.decisionId === receipt.decisionId);
    if (cumulative !== undefined) {
      if (lifecycle === 'aborted') this.cumulative = this.cumulative.filter(row => row !== cumulative);
      else cumulative.lifecycle = lifecycle;
    }
    if (lifecycle === 'dispatched') this.stats.dispatched++;
    else if (lifecycle === 'aborted') this.stats.aborted++;
    else if (lifecycle === 'expired') this.stats.expired++;
    return structuredClone(receipt);
  }

  private pruneCumulative(now: number): void {
    if (this.state === null) return;
    const maxWindow = this.state.policy.cumulativeLimits.reduce((maximum, row) => Math.max(maximum, row.windowMs), 0);
    if (maxWindow === 0) {
      this.cumulative = [];
      return;
    }
    this.cumulative = this.cumulative.filter(row => row.decisionId === this.pending?.verdict.decisionId || now - row.createdAt <= maxWindow);
  }

  recordUncovered(): void {
    this.stats.uncovered++;
  }

  summary(): DecisionStateSummary | null {
    if (this.state === null) return null;
    return {
      stateDigest: this.state.stateDigest,
      policyDigest: this.state.policyDigest,
      resources: this.state.resources.length,
      facts: this.state.facts.length,
      constraints: this.state.policy.constraints.length,
      staleFacts: this.state.facts.filter(row => row.status !== 'active').length,
      allowed: this.stats.allowed,
      denied: this.stats.denied,
      escalated: this.stats.escalated,
      pendingDecision: this.pending !== null,
      lastReasonCodes: this.verdicts.length > 0 ? [...this.verdicts[this.verdicts.length - 1]!.reasonCodes] : [],
    };
  }

  snapshot(): DecisionStateSnapshot | null {
    const state = this.state;
    if (state === null) return null;
    const resourceDigests = resourceDigestMap(state.resources);
    const factDigests = factDigestMap(state.facts);
    const resources = [...state.resources].sort((a, b) => compareText(a.digest, b.digest)).map(resource => {
      const provenanceFactDigests = uniqueDigests(resource.provenanceFactIds.map(id => factDigests.get(id) ?? '').filter(Boolean));
      const provenanceIds = new Set<string>();
      for (const factId of resource.provenanceFactIds) {
        for (const ref of state.facts.find(row => row.id === factId)?.evidenceRefs ?? []) provenanceIds.add(ref);
      }
      return {
        idDigest: textDigest(resource.id),
        kind: resource.kind,
        sensitivity: resource.sensitivity,
        scopeDigest: digest(resource.scope),
        status: resource.status,
        at: resource.at,
        expiresAt: resource.scope.expiresAt,
        provenanceFactDigests,
        provenance: this.projectEvidenceRefs(provenanceIds, state),
      };
    });
    const facts = [...state.facts].sort((a, b) => compareText(a.digest, b.digest)).map(fact => ({
      idDigest: textDigest(fact.id),
      resourceDigests: uniqueDigests(fact.resourceIds.map(id => resourceDigests.get(id) ?? '').filter(Boolean)),
      predicate: fact.predicate,
      valueDigest: fact.valueDigest,
      sensitivity: fact.sensitivity,
      trust: fact.trust,
      observedAt: fact.observedAt,
      expiresAt: fact.expiresAt,
      status: fact.status,
      evidenceRefs: this.projectEvidenceRefs(fact.evidenceRefs, state),
    }));
    const constraints = [...state.policy.constraints].sort((a, b) => compareText(a.digest, b.digest)).map(constraint => ({
      idDigest: textDigest(constraint.id),
      kind: constraint.kind,
      actionKinds: [...constraint.actionKinds].sort(compareText),
      resourceDigests: uniqueDigests(constraint.resourceIds.map(id => resourceDigests.get(id) ?? '').filter(Boolean)),
      effectKinds: [...constraint.effectKinds].sort(compareText),
      maxSensitivity: constraint.maxSensitivity ?? null,
      maxMagnitude: constraint.maxMagnitude ?? null,
      allowExternal: constraint.allowExternal ?? null,
      expiresAt: constraint.expiresAt,
      evidenceRefs: this.projectEvidenceRefs(constraint.evidenceRefs, state),
    }));
    const base: Omit<DecisionStateSnapshot, 'digest'> = {
      version: 1,
      secretSafe: true,
      authority: 'observation-and-enforcement-only',
      sessionDigest: textDigest(state.sessionId),
      surfaceDigest: state.surface === null ? null : textDigest(state.surface),
      stateDigest: state.stateDigest,
      policyDigest: state.policyDigest,
      foldedAt: state.foldedAt,
      policy: {
        defaultDecision: state.policy.defaultDecision,
        requireTrustedProvenance: state.policy.requireTrustedProvenance,
        requireIrreversibilityReview: state.policy.requireIrreversibilityReview,
        maxEvidenceAgeMs: state.policy.maxEvidenceAgeMs,
        maxPendingDecisionMs: state.policy.maxPendingDecisionMs,
        compositionRuleDigests: state.policy.compositionRules.map(row => row.digest).sort(compareText),
        cumulativeLimitDigests: state.policy.cumulativeLimits.map(row => row.digest).sort(compareText),
      },
      resources,
      facts,
      constraints,
      recentVerdicts: structuredClone(this.verdicts),
      recentReceipts: structuredClone(this.receipts),
      summary: this.summary()!,
      diagnostics: structuredClone(this.diagnostics),
      stats: { ...this.stats },
    };
    return { ...base, digest: digest(base) };
  }

  reset(): void {
    this.state = null;
    this.pending = null;
    this.verdicts = [];
    this.receipts = [];
    this.cumulative = [];
    this.diagnostics = [];
    this.nextDecision = 1;
    this.stats = {
      folds: 0, evaluations: 0, allowed: 0, denied: 0, escalated: 0,
      reservations: 0, dispatched: 0, aborted: 0, expired: 0,
      evictedVerdicts: 0, evictedReceipts: 0, omittedDiagnostics: 0, uncovered: 0,
    };
  }
}

function validDigestList(value: unknown, max: number): value is string[] {
  return Array.isArray(value) && value.length <= max && value.every(validDigest) && new Set(value).size === value.length &&
    JSON.stringify(value) === JSON.stringify([...value].sort(compareText));
}

function validVerdict(value: unknown): value is DecisionVerdict {
  if (!isRecord(value) || !exactKeys(value, [
    'version', 'decisionId', 'status', 'reasonCodes', 'actionDigest', 'stateDigest', 'policyDigest',
    'resourceDigests', 'evidenceRefs', 'cumulativeMagnitude', 'createdAt', 'expiresAt', 'digest',
  ])) return false;
  if (value.version !== 1 || typeof value.decisionId !== 'string' || !DECISION_ID_RE.test(value.decisionId) ||
      !['allow', 'deny', 'escalate'].includes(String(value.status)) || !Array.isArray(value.reasonCodes) ||
      value.reasonCodes.length === 0 || value.reasonCodes.length > REASON_ORDER.length ||
      !value.reasonCodes.every(code => typeof code === 'string' && REASON_SET.has(code as DecisionReasonCode)) ||
      new Set(value.reasonCodes).size !== value.reasonCodes.length || !validDigest(value.actionDigest) ||
      !validDigest(value.stateDigest) || !validDigest(value.policyDigest) || !validDigestList(value.resourceDigests, 32) ||
      !Array.isArray(value.evidenceRefs) || value.evidenceRefs.length > MAX_VERDICT_EVIDENCE_REFS || !value.evidenceRefs.every(validEvidenceRef) ||
      !safeCount(value.cumulativeMagnitude) || !safeCount(value.createdAt) || !safeCount(value.expiresAt) ||
      value.expiresAt < value.createdAt || !validDigest(value.digest)) return false;
  const reasons = value.reasonCodes as DecisionReasonCode[];
  if (JSON.stringify(reasons) !== JSON.stringify(sortReasons(reasons))) return false;
  if (!value.decisionId.startsWith(`decision-${value.stateDigest}-`)) return false;
  if (value.status === 'allow' && (reasons.length !== 1 || reasons[0] !== 'allowed' || value.cumulativeMagnitude < 1)) return false;
  if (value.status !== 'allow' && reasons.includes('allowed')) return false;
  const evidenceNodeIds = value.evidenceRefs.map(row => row.nodeId);
  if (new Set(evidenceNodeIds).size !== evidenceNodeIds.length ||
      JSON.stringify(evidenceNodeIds) !== JSON.stringify([...evidenceNodeIds].sort(compareText))) return false;
  const { digest: _digest, ...base } = value;
  return digest(base) === value.digest;
}

function validReceipt(value: unknown): value is DecisionReceipt {
  if (!isRecord(value) || !exactKeys(value, ['decisionId', 'verdictDigest', 'lifecycle', 'physicalDispatches', 'createdAt', 'settledAt', 'digest'])) return false;
  if (typeof value.decisionId !== 'string' || !DECISION_ID_RE.test(value.decisionId) || !validDigest(value.verdictDigest) ||
      !['authorized', 'dispatched', 'dispatch-unknown', 'aborted', 'expired'].includes(String(value.lifecycle)) ||
      !(value.physicalDispatches === null || safeCount(value.physicalDispatches)) || !safeCount(value.createdAt) ||
      !(value.settledAt === null || safeCount(value.settledAt)) || !validDigest(value.digest)) return false;
  if (value.lifecycle === 'authorized' && (value.physicalDispatches !== null || value.settledAt !== null)) return false;
  if (value.lifecycle === 'dispatched' && (!(typeof value.physicalDispatches === 'number' && value.physicalDispatches > 0) || value.settledAt === null)) return false;
  if (value.lifecycle === 'dispatch-unknown' && (value.physicalDispatches !== null || value.settledAt === null)) return false;
  if (value.lifecycle === 'aborted' && (value.physicalDispatches !== 0 || value.settledAt === null)) return false;
  if (value.lifecycle === 'expired' && (value.physicalDispatches !== null || value.settledAt === null)) return false;
  if (value.settledAt !== null && value.settledAt < value.createdAt) return false;
  const { digest: _digest, ...base } = value;
  return digest(base) === value.digest;
}

function validDiagnostic(value: unknown): value is DecisionDiagnostic {
  if (!isRecord(value) || !allowedKeys(value, ['code', 'at'], ['decisionId', 'resourceDigest', 'factDigest', 'constraintDigest']) ||
      typeof value.code !== 'string' || !REASON_SET.has(value.code as DecisionReasonCode) || !safeCount(value.at)) return false;
  if (value.decisionId !== undefined && (typeof value.decisionId !== 'string' || !DECISION_ID_RE.test(value.decisionId))) return false;
  for (const key of ['resourceDigest', 'factDigest', 'constraintDigest'] as const) {
    if (value[key] !== undefined && !validDigest(value[key])) return false;
  }
  return true;
}

function validSnapshotResource(value: unknown): boolean {
  if (!isRecord(value) || !exactKeys(value, [
    'idDigest', 'kind', 'sensitivity', 'scopeDigest', 'status', 'at', 'expiresAt', 'provenanceFactDigests', 'provenance',
  ])) return false;
  return validDigest(value.idDigest) && typeof value.kind === 'string' && RESOURCE_KINDS.has(value.kind as DecisionResourceKind) &&
    typeof value.sensitivity === 'string' && SENSITIVITIES.has(value.sensitivity as DecisionSensitivity) && validDigest(value.scopeDigest) &&
    typeof value.status === 'string' && RESOURCE_STATUSES.has(value.status as DecisionResourceStatus) && safeCount(value.at) &&
    (value.expiresAt === null || safeCount(value.expiresAt) && value.expiresAt > value.at) && validDigestList(value.provenanceFactDigests, 16) &&
    Array.isArray(value.provenance) && value.provenance.length <= MAX_RESOURCE_PROVENANCE_REFS && value.provenance.every(validEvidenceRef);
}

function validSnapshotFact(value: unknown): boolean {
  if (!isRecord(value) || !exactKeys(value, [
    'idDigest', 'resourceDigests', 'predicate', 'valueDigest', 'sensitivity', 'trust', 'observedAt', 'expiresAt', 'status', 'evidenceRefs',
  ])) return false;
  return validDigest(value.idDigest) && validDigestList(value.resourceDigests, 16) &&
    typeof value.predicate === 'string' && PREDICATES.has(value.predicate as DecisionFactInput['predicate']) && validDigest(value.valueDigest) &&
    typeof value.sensitivity === 'string' && SENSITIVITIES.has(value.sensitivity as DecisionSensitivity) &&
    typeof value.trust === 'string' && TRUSTS.has(value.trust as DecisionTrust) && safeCount(value.observedAt) &&
    (value.expiresAt === null || safeCount(value.expiresAt) && value.expiresAt > value.observedAt) &&
    typeof value.status === 'string' && FACT_STATUSES.has(value.status as DecisionFactStatus) &&
    Array.isArray(value.evidenceRefs) && value.evidenceRefs.length >= 1 && value.evidenceRefs.length <= 128 && value.evidenceRefs.every(validEvidenceRef);
}

function validSnapshotConstraint(value: unknown): boolean {
  if (!isRecord(value) || !exactKeys(value, [
    'idDigest', 'kind', 'actionKinds', 'resourceDigests', 'effectKinds', 'maxSensitivity', 'maxMagnitude', 'allowExternal', 'expiresAt', 'evidenceRefs',
  ])) return false;
  return validDigest(value.idDigest) && typeof value.kind === 'string' && CONSTRAINT_KINDS.has(value.kind as DecisionConstraintKind) &&
    uniqueValues(value.actionKinds, ACTION_KINDS.size, ACTION_KINDS) && validDigestList(value.resourceDigests, 16) &&
    uniqueValues(value.effectKinds, EFFECT_KINDS.size, EFFECT_KINDS) &&
    (value.maxSensitivity === null || (typeof value.maxSensitivity === 'string' && SENSITIVITIES.has(value.maxSensitivity as DecisionSensitivity))) &&
    (value.maxMagnitude === null || (positiveCount(value.maxMagnitude) && value.maxMagnitude <= 8)) &&
    (value.allowExternal === null || typeof value.allowExternal === 'boolean') &&
    (value.expiresAt === null || safeCount(value.expiresAt)) && Array.isArray(value.evidenceRefs) && value.evidenceRefs.length >= 1 &&
    value.evidenceRefs.length <= 128 && value.evidenceRefs.every(validEvidenceRef);
}

function validStats(value: unknown): value is DecisionStateStats {
  if (!isRecord(value) || !exactKeys(value, [
    'folds', 'evaluations', 'allowed', 'denied', 'escalated', 'reservations', 'dispatched', 'aborted', 'expired',
    'evictedVerdicts', 'evictedReceipts', 'omittedDiagnostics', 'uncovered',
  ])) return false;
  return Object.values(value).every(safeCount) && safeCount(value.allowed) && safeCount(value.denied) && safeCount(value.escalated) &&
    safeCount(value.dispatched) && safeCount(value.aborted) && safeCount(value.expired) &&
    value.evaluations === value.allowed + value.denied + value.escalated && value.reservations === value.allowed &&
    value.dispatched + value.aborted + value.expired <= value.reservations;
}

export function verifyDecisionStateSnapshot(value: unknown): value is DecisionStateSnapshot {
  try {
    if (!isRecord(value) || !exactKeys(value, [
      'version', 'secretSafe', 'authority', 'sessionDigest', 'surfaceDigest', 'stateDigest', 'policyDigest', 'foldedAt',
      'policy', 'resources', 'facts', 'constraints', 'recentVerdicts', 'recentReceipts', 'summary', 'diagnostics', 'stats', 'digest',
    ])) return false;
    if (value.version !== 1 || value.secretSafe !== true || value.authority !== 'observation-and-enforcement-only' ||
        !validDigest(value.sessionDigest) || !(value.surfaceDigest === null || validDigest(value.surfaceDigest)) ||
        !validDigest(value.stateDigest) || !validDigest(value.policyDigest) || !safeCount(value.foldedAt) || !validDigest(value.digest)) return false;
    if (!isRecord(value.policy) || !exactKeys(value.policy, [
      'defaultDecision', 'requireTrustedProvenance', 'requireIrreversibilityReview', 'maxEvidenceAgeMs', 'maxPendingDecisionMs',
      'compositionRuleDigests', 'cumulativeLimitDigests',
    ])) return false;
    if (!(value.policy.defaultDecision === 'allow' || value.policy.defaultDecision === 'deny') ||
        typeof value.policy.requireTrustedProvenance !== 'boolean' || typeof value.policy.requireIrreversibilityReview !== 'boolean' ||
        !positiveCount(value.policy.maxEvidenceAgeMs) || value.policy.maxEvidenceAgeMs > 600_000 ||
        !positiveCount(value.policy.maxPendingDecisionMs) || value.policy.maxPendingDecisionMs > 600_000 ||
        !validDigestList(value.policy.compositionRuleDigests, MAX_LIMITS.maxCompositionRules) ||
        !validDigestList(value.policy.cumulativeLimitDigests, MAX_LIMITS.maxCumulativeLimits)) return false;
    if (!Array.isArray(value.resources) || value.resources.length > MAX_LIMITS.maxResources || !value.resources.every(validSnapshotResource) ||
        !Array.isArray(value.facts) || value.facts.length > MAX_LIMITS.maxFacts || !value.facts.every(validSnapshotFact) ||
        !Array.isArray(value.constraints) || value.constraints.length > MAX_LIMITS.maxConstraints || !value.constraints.every(validSnapshotConstraint) ||
        !Array.isArray(value.recentVerdicts) || value.recentVerdicts.length > MAX_LIMITS.maxVerdicts || !value.recentVerdicts.every(validVerdict) ||
        !Array.isArray(value.recentReceipts) || value.recentReceipts.length > MAX_LIMITS.maxReceipts || !value.recentReceipts.every(validReceipt) ||
        !Array.isArray(value.diagnostics) || value.diagnostics.length > MAX_LIMITS.maxDiagnostics || !value.diagnostics.every(validDiagnostic) ||
        !validStats(value.stats)) return false;
    const verdictByDigest = new Map(value.recentVerdicts.map(row => [row.digest, row]));
    if (new Set(value.recentVerdicts.map(row => row.decisionId)).size !== value.recentVerdicts.length ||
        new Set(value.recentReceipts.map(row => row.decisionId)).size !== value.recentReceipts.length ||
        new Set(value.resources.map(row => row.idDigest)).size !== value.resources.length ||
        new Set(value.facts.map(row => row.idDigest)).size !== value.facts.length ||
        new Set(value.constraints.map(row => row.idDigest)).size !== value.constraints.length) return false;
    if (value.recentReceipts.some(row => {
      const verdict = verdictByDigest.get(row.verdictDigest);
      return verdict === undefined || verdict.decisionId !== row.decisionId || verdict.status !== 'allow' || verdict.createdAt !== row.createdAt;
    })) return false;
    const authorized = value.recentReceipts.filter(row => row.lifecycle === 'authorized');
    if (authorized.length > 1 || value.stats.folds < 1) return false;
    if (!isRecord(value.summary) || !exactKeys(value.summary, [
      'stateDigest', 'policyDigest', 'resources', 'facts', 'constraints', 'staleFacts', 'allowed', 'denied', 'escalated', 'pendingDecision', 'lastReasonCodes',
    ])) return false;
    if (value.summary.stateDigest !== value.stateDigest || value.summary.policyDigest !== value.policyDigest ||
        value.summary.resources !== value.resources.length || value.summary.facts !== value.facts.length ||
        value.summary.constraints !== value.constraints.length || value.summary.staleFacts !== value.facts.filter(row => row.status !== 'active').length ||
        value.summary.allowed !== value.stats.allowed || value.summary.denied !== value.stats.denied || value.summary.escalated !== value.stats.escalated ||
        value.summary.pendingDecision !== (authorized.length === 1) || !Array.isArray(value.summary.lastReasonCodes) ||
        !value.summary.lastReasonCodes.every(code => typeof code === 'string' && REASON_SET.has(code as DecisionReasonCode))) return false;
    const lastVerdict = value.recentVerdicts[value.recentVerdicts.length - 1];
    if (lastVerdict === undefined && value.summary.lastReasonCodes.length !== 0) return false;
    if (lastVerdict !== undefined && JSON.stringify(value.summary.lastReasonCodes) !== JSON.stringify(lastVerdict.reasonCodes)) return false;
    const { digest: _digest, ...base } = value;
    return digest(base) === value.digest;
  } catch {
    return false;
  }
}
