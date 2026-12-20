// Evidence-Bound EODA Pending-Action Temporal Ledger.
// Deterministic, secret-safe observation/planning sidecar; never executes actions.
import { positiveLimit as boundedInt, safeCount } from '../dialects/numbers';
import { isRecord, validDigest } from '../dialects/recordShape';
import {
  projectEvidenceRef,
  validateEvidenceGraphSnapshot,
  type EvidenceGraphSnapshotData,
  type EvidenceRefProjection,
} from './evidenceGraphProjection';
import { digestOf, textDigestOf, type RuntimeActionIdentity } from './runtimeActionIdentity';

export type EodaActionIdentity = RuntimeActionIdentity;
export type EodaEventKind = 'E' | 'O' | 'D' | 'A';
export type EodaChangeOrigin = 'independent' | 'inferred' | 'unknown';
export type EodaReceiptStatus = 'received' | 'failed' | 'unknown';
export type EodaPendingPhase = 'proposed' | 'committed' | 'receipted' | 'aborted' | 'expired' | 'unknown';
export type EodaOperationAssessment = 'valid' | 'invalid' | 'unknown';
export type EodaArgumentAssessment = 'fresh' | 'stale' | 'unbound' | 'unknown';
export type EodaTemporalFailure = 'none' | 'missed' | 'stale' | 'invalidated' | 'late' | 'unknown';
export type EodaRecommendation = 'keep' | 'update' | 'redecide' | 'abort' | 'none';

export type EodaReasonCode =
  | 'invalid-event' | 'invalid-time' | 'clock-rollback' | 'invalid-dependency'
  | 'unknown-dependency' | 'dependency-cycle' | 'cross-session' | 'cross-surface'
  | 'pending-action-exists' | 'no-pending-action' | 'invalid-assessment'
  | 'observation-missing' | 'observation-stale' | 'evidence-missing' | 'evidence-stale'
  | 'evidence-conflicted' | 'evidence-invalidated' | 'evidence-superseded' | 'evidence-expired'
  | 'operation-invalid' | 'operation-unknown' | 'argument-stale' | 'argument-unbound'
  | 'argument-unknown' | 'unknown-argument' | 'proposal-expired' | 'deadline-passed'
  | 'missed' | 'stale' | 'invalidated' | 'late' | 'receipt-unknown'
  | 'invalid-transition' | 'capacity-exceeded' | 'keep' | 'update' | 'redecide' | 'abort';

export interface EodaEventTime {
  occurredAt: number | null;
  availableAt: number;
}

export interface EodaEventInput {
  kind: EodaEventKind;
  time: EodaEventTime;
  topicDigests: string[];
  dependsOn: string[];
  evidenceRefs: string[];
  changeDigest?: string | null;
  changeOrigin?: EodaChangeOrigin;
  observationDigest?: string | null;
  action?: EodaActionIdentity;
  proposalId?: string;
  observationIds?: string[];
  deadlineAt?: number | null;
  receiptDigest?: string | null;
  receiptStatus?: EodaReceiptStatus;
  physicalDispatches?: number | null;
}

export interface EodaEventSnapshot {
  eventId: string;
  kind: EodaEventKind;
  occurredAt: number | null;
  availableAt: number;
  topicDigests: string[];
  dependsOn: string[];
  evidenceNodeIds: string[];
  evidenceRefs: EvidenceRefProjection[];
  changeDigest: string | null;
  changeOrigin: EodaChangeOrigin | null;
  observationDigest: string | null;
  actionDigest: string | null;
  proposalId: string | null;
  observationIds: string[];
  deadlineAt: number | null;
  receiptDigest: string | null;
  receiptStatus: EodaReceiptStatus | null;
  physicalDispatches: number | null;
  digest: string;
}

export interface EodaEvent extends EodaEventSnapshot {
  action: EodaActionIdentity | null;
}

export interface EodaArgumentBinding {
  nameDigest: string;
  valueDigest: string | null;
  sourceObservationId: string | null;
  status: 'bound' | 'unbound' | 'stale' | 'unknown';
}

export interface EodaPendingSnapshot {
  proposalId: string;
  actionDigest: string;
  proposedAt: number;
  baseObservationIds: string[];
  requiredTopicDigests: string[];
  arguments: EodaArgumentBinding[];
  deadlineAt: number | null;
  phase: EodaPendingPhase;
  decisionEventId: string | null;
  receiptEventId: string | null;
  revision: number;
  supersedes: string | null;
  evidenceNodeIds: string[];
  evidenceRefs: EvidenceRefProjection[];
  digest: string;
}

export interface EodaPendingAction extends EodaPendingSnapshot {
  action: EodaActionIdentity;
}

export interface EodaArgumentAssessmentInput {
  nameDigest: string;
  status: EodaArgumentAssessment;
  resolvedValueDigest?: string | null;
  sourceObservationId?: string | null;
}

export interface EodaReconcileAssessment {
  assessedAt: number;
  basedOnObservationIds: string[];
  operation: EodaOperationAssessment;
  operationReasonCode?: string;
  arguments: EodaArgumentAssessmentInput[];
  evidenceRefs: string[];
}

export interface EodaReconcileInput {
  at: number;
  assessment: EodaReconcileAssessment;
}

export interface EodaUpdateInput {
  proposalId: string;
  at: number;
  assessment: EodaReconcileAssessment;
  evidenceRefs: string[];
}

export interface EodaCommitInput {
  proposalId: string;
  at: number;
  assessment: EodaReconcileAssessment;
  evidenceRefs: string[];
}

export interface EodaProposalInput {
  action: EodaActionIdentity;
  proposedAt: number;
  baseObservationIds: string[];
  requiredTopicDigests: string[];
  arguments: EodaArgumentBinding[];
  deadlineAt: number | null;
  evidenceRefs: string[];
}

export interface EodaReceiptInput {
  proposalId: string;
  time: EodaEventTime;
  receiptStatus: EodaReceiptStatus;
  receiptDigest?: string | null;
  physicalDispatches?: number | null;
  dependsOn?: string[];
  evidenceRefs?: string[];
}

export interface EodaTemporalPolicy {
  version: 1;
  maxObservationAgeMs: number;
  maxProposalAgeMs: number;
  maxCommitToReceiptMs: number;
  maxEvidenceAgeMs: number;
  requireIndependentChangeForInvalidation: boolean;
  allowInferredChanges: boolean;
}

export interface EodaLedgerLimits {
  maxEvents?: number;
  maxPendingRevisions?: number;
  maxDiagnostics?: number;
  maxEvidenceRefsPerEvent?: number;
}

export interface EodaLedgerOptions {
  sessionId: string;
  surface: string | null;
  policy?: Partial<EodaTemporalPolicy>;
  limits?: EodaLedgerLimits;
  now?: () => number;
}

export interface EodaRecommendationResult {
  at: number;
  proposalId: string | null;
  phase: EodaPendingPhase | 'idle';
  recommendation: EodaRecommendation;
  temporalFailure: EodaTemporalFailure;
  reasonCodes: EodaReasonCode[];
  relevantEventIds: string[];
  supportingObservationIds: string[];
  digest: string;
}

export interface EodaDiagnostic {
  code: EodaReasonCode;
  at: number;
  eventId?: string;
  proposalId?: string;
  digest: string;
}

export interface EodaSummary {
  sessionDigest: string;
  surfaceDigest: string | null;
  phase: EodaPendingPhase | 'idle';
  pending: boolean;
  events: number;
  byKind: Record<EodaEventKind, number>;
  recommendations: Record<EodaRecommendation, number>;
  temporalFailures: Record<EodaTemporalFailure, number>;
  lastReasonCodes: EodaReasonCode[];
  pendingRevision: number;
}

export interface EodaStats {
  eventsRecorded: number;
  evictedEvents: number;
  proposals: number;
  updates: number;
  commits: number;
  receipts: number;
  aborts: number;
  expirations: number;
  unknowns: number;
  reconciliations: number;
  omittedDiagnostics: number;
}

export interface EodaSnapshot {
  version: 1;
  secretSafe: true;
  authority: 'observation-and-planning-only';
  sessionDigest: string;
  surfaceDigest: string | null;
  policyDigest: string;
  foldedAt: number;
  events: EodaEventSnapshot[];
  pending: EodaPendingSnapshot | null;
  recentProposals: EodaPendingSnapshot[];
  lastRecommendation: EodaRecommendationResult | null;
  diagnostics: EodaDiagnostic[];
  summary: EodaSummary;
  stats: EodaStats;
  digest: string;
}

export interface EodaFoldInput {
  evidenceGraph: EvidenceGraphSnapshotData;
  asOf: number;
}

export interface EodaLedgerPort {
  recordEvent(input: EodaEventInput): EodaEvent | null;
  propose(input: EodaProposalInput): EodaPendingAction | null;
  reconcile(input: EodaReconcileInput): EodaRecommendationResult;
  update(input: EodaUpdateInput): EodaPendingAction | null;
  commit(input: EodaCommitInput): EodaEvent | null;
  recordReceipt(input: EodaReceiptInput): EodaEvent | null;
  abort(input: { proposalId: string; at: number; reasonCode: EodaReasonCode; physicalDispatches?: number | null }): EodaPendingAction | null;
  expire(at: number): EodaPendingAction | null;
  fold(input: EodaFoldInput): EodaSnapshot | null;
  summary(): EodaSummary;
  snapshot(): EodaSnapshot;
  reset(): void;
}

const EVENT_KINDS: readonly EodaEventKind[] = ['E', 'O', 'D', 'A'];
const PHASES: readonly EodaPendingPhase[] = ['proposed', 'committed', 'receipted', 'aborted', 'expired', 'unknown'];
const RECOMMENDATIONS: readonly EodaRecommendation[] = ['keep', 'update', 'redecide', 'abort', 'none'];
const FAILURES: readonly EodaTemporalFailure[] = ['none', 'missed', 'stale', 'invalidated', 'late', 'unknown'];
const REASONS: readonly EodaReasonCode[] = [
  'invalid-event', 'invalid-time', 'clock-rollback', 'invalid-dependency', 'unknown-dependency',
  'dependency-cycle', 'cross-session', 'cross-surface', 'pending-action-exists', 'no-pending-action',
  'invalid-assessment', 'observation-missing', 'observation-stale', 'evidence-missing', 'evidence-stale',
  'evidence-conflicted', 'evidence-invalidated', 'evidence-superseded', 'evidence-expired',
  'operation-invalid', 'operation-unknown', 'argument-stale', 'argument-unbound', 'argument-unknown',
  'unknown-argument', 'proposal-expired', 'deadline-passed', 'missed', 'stale', 'invalidated', 'late',
  'receipt-unknown', 'invalid-transition', 'capacity-exceeded', 'keep', 'update', 'redecide', 'abort',
];
const EVENT_ID_RE = /^eoda:evt:[1-9][0-9]*$/;
const PROPOSAL_ID_RE = /^eoda:proposal:[0-9a-f]{64}$/;
const NODE_ID_RE = /^ev:[1-9][0-9]*$/;
const NAME_RE = /^[a-z][a-z0-9._-]{0,63}$/;
const DEFAULT_POLICY: EodaTemporalPolicy = {
  version: 1,
  maxObservationAgeMs: 2_000,
  maxProposalAgeMs: 10_000,
  maxCommitToReceiptMs: 5_000,
  maxEvidenceAgeMs: 60_000,
  requireIndependentChangeForInvalidation: true,
  allowInferredChanges: true,
};

function positiveCount(value: unknown): value is number {
  return safeCount(value) && value >= 1;
}

function cleanDigestList(value: unknown, max: number): string[] | null {
  if (!Array.isArray(value) || value.length > max || !value.every(validDigest) || new Set(value).size !== value.length) return null;
  return [...value].sort();
}
function cleanIdList(value: unknown, max: number, pattern: RegExp): string[] | null {
  if (!Array.isArray(value) || value.length > max || !value.every(item => typeof item === 'string' && pattern.test(item)) || new Set(value).size !== value.length) return null;
  return [...value].sort();
}

function clone<T>(value: T): T {
  return structuredClone(value);
}
function withoutDigest<T extends { digest: string }>(value: T): Omit<T, 'digest'> {
  const { digest: _digest, ...rest } = value;
  return rest;
}
function pendingSnapshotBase(pending: EodaPendingSnapshot): Omit<EodaPendingSnapshot, 'digest'> {
  const { action: _action, ...withoutAction } = pending as EodaPendingAction;
  return withoutDigest(withoutAction);
}
function recommendationBase(result: EodaRecommendationResult): Omit<EodaRecommendationResult, 'digest'> {
  return withoutDigest(result);
}
function diagnosticBase(diagnostic: EodaDiagnostic): Omit<EodaDiagnostic, 'digest'> {
  return withoutDigest(diagnostic);
}
function sealEvent(event: Omit<EodaEventSnapshot, 'digest'>): EodaEventSnapshot {
  return { ...event, digest: digestOf(event) };
}
function sealPending(pending: Omit<EodaPendingSnapshot, 'digest'>): EodaPendingSnapshot {
  return { ...pending, digest: digestOf(pending) };
}
function sealRecommendation(result: Omit<EodaRecommendationResult, 'digest'>): EodaRecommendationResult {
  return { ...result, digest: digestOf(result) };
}
function sealDiagnostic(diagnostic: Omit<EodaDiagnostic, 'digest'>): EodaDiagnostic {
  return { ...diagnostic, digest: digestOf(diagnostic) };
}
function validActionIdentity(value: unknown): value is EodaActionIdentity {
  if (!isRecord(value)) return false;
  const keys = Object.keys(value).sort();
  if (keys.join(',') !== 'kind,payloadDigest,sessionDigest,surface,targetDigest') return false;
  return typeof value.kind === 'string' && NAME_RE.test(value.kind) &&
    (value.targetDigest === null || validDigest(value.targetDigest)) &&
    (value.payloadDigest === null || validDigest(value.payloadDigest)) &&
    (value.surface === null || typeof value.surface === 'string') && validDigest(value.sessionDigest);
}
function validArgumentBinding(value: unknown): value is EodaArgumentBinding {
  if (!isRecord(value) || Object.keys(value).sort().join(',') !== 'nameDigest,sourceObservationId,status,valueDigest') return false;
  return validDigest(value.nameDigest) && (value.valueDigest === null || validDigest(value.valueDigest)) &&
    (value.sourceObservationId === null || typeof value.sourceObservationId === 'string' && EVENT_ID_RE.test(value.sourceObservationId)) &&
    (value.status === 'bound' || value.status === 'unbound' || value.status === 'stale' || value.status === 'unknown');
}
function validAssessment(value: unknown): value is EodaReconcileAssessment {
  if (!isRecord(value)) return false;
  const allowed = new Set(['assessedAt', 'basedOnObservationIds', 'operation', 'operationReasonCode', 'arguments', 'evidenceRefs']);
  if (!Object.keys(value).every(key => allowed.has(key))) return false;
  if (!safeCount(value.assessedAt) || !Array.isArray(value.basedOnObservationIds) || value.basedOnObservationIds.length < 1 ||
      !cleanIdList(value.basedOnObservationIds, 32, EVENT_ID_RE) || !Array.isArray(value.arguments) || value.arguments.length > 64 ||
      !value.arguments.every(validArgumentAssessment) || !cleanIdList(value.evidenceRefs, 64, NODE_ID_RE)) return false;
  if (value.operation !== 'valid' && value.operation !== 'invalid' && value.operation !== 'unknown') return false;
  if (value.operationReasonCode !== undefined && (typeof value.operationReasonCode !== 'string' || !NAME_RE.test(value.operationReasonCode))) return false;
  const names = value.arguments.map(item => item.nameDigest);
  return new Set(names).size === names.length;
}
function validArgumentAssessment(value: unknown): value is EodaArgumentAssessmentInput {
  if (!isRecord(value)) return false;
  const allowed = new Set(['nameDigest', 'status', 'resolvedValueDigest', 'sourceObservationId']);
  if (!Object.keys(value).every(key => allowed.has(key))) return false;
  if (!validDigest(value.nameDigest) || (value.status !== 'fresh' && value.status !== 'stale' && value.status !== 'unbound' && value.status !== 'unknown')) return false;
  if (value.resolvedValueDigest !== undefined && value.resolvedValueDigest !== null && !validDigest(value.resolvedValueDigest)) return false;
  if (value.sourceObservationId !== undefined && value.sourceObservationId !== null && (typeof value.sourceObservationId !== 'string' || !EVENT_ID_RE.test(value.sourceObservationId))) return false;
  return true;
}

function emptyCounts<T extends string>(values: readonly T[]): Record<T, number> {
  return Object.fromEntries(values.map(value => [value, 0])) as Record<T, number>;
}

export class EodaPendingActionLedger implements EodaLedgerPort {
  private readonly sessionId: string;
  private readonly surface: string | null;
  private readonly sessionDigest: string;
  private readonly surfaceDigest: string | null;
  private readonly policy: EodaTemporalPolicy;
  private readonly limits: Required<EodaLedgerLimits>;
  private readonly now: () => number;
  private events: EodaEvent[] = [];
  private eventIndex = new Map<string, EodaEvent>();
  private pending: EodaPendingAction | null = null;
  private recentProposals: EodaPendingSnapshot[] = [];
  private diagnostics: EodaDiagnostic[] = [];
  private lastRecommendation: EodaRecommendationResult | null = null;
  private evidenceIndex = new Map<string, EvidenceRefProjection>();
  private evidenceFailures = new Set<EodaReasonCode>();
  private lastAvailableAt = 0;
  private foldedAt = 0;
  private nextEvent = 1;
  private nextProposal = 1;
  private readonly stats: EodaStats = {
    eventsRecorded: 0, evictedEvents: 0, proposals: 0, updates: 0, commits: 0,
    receipts: 0, aborts: 0, expirations: 0, unknowns: 0, reconciliations: 0, omittedDiagnostics: 0,
  };
  private readonly recommendationCounts = emptyCounts(RECOMMENDATIONS);
  private readonly failureCounts = emptyCounts(FAILURES);

  constructor(options: EodaLedgerOptions) {
    if (!isRecord(options) || typeof options.sessionId !== 'string' || options.sessionId.trim() === '' ||
        options.sessionId.length > 128 || options.sessionId !== options.sessionId.trim() ||
        (options.surface !== null && (typeof options.surface !== 'string' || options.surface.trim() === '' || options.surface.length > 256))) {
      throw new Error('invalid EODA ledger binding');
    }
    this.sessionId = options.sessionId;
    this.surface = options.surface;
    this.sessionDigest = textDigestOf(this.sessionId);
    this.surfaceDigest = this.surface === null ? null : textDigestOf(this.surface);
    this.now = typeof options.now === 'function' ? options.now : Date.now;
    const policy = { ...DEFAULT_POLICY, ...options.policy, version: 1 as const };
    if (!positiveCount(policy.maxObservationAgeMs) || policy.maxObservationAgeMs > 600_000 ||
        !positiveCount(policy.maxProposalAgeMs) || policy.maxProposalAgeMs > 600_000 ||
        !positiveCount(policy.maxCommitToReceiptMs) || policy.maxCommitToReceiptMs > 600_000 ||
        !positiveCount(policy.maxEvidenceAgeMs) || policy.maxEvidenceAgeMs > 600_000 ||
        typeof policy.requireIndependentChangeForInvalidation !== 'boolean' || typeof policy.allowInferredChanges !== 'boolean') {
      throw new Error('invalid EODA temporal policy');
    }
    this.policy = policy;
    this.limits = {
      maxEvents: boundedInt(options.limits?.maxEvents, 512, 4_096),
      maxPendingRevisions: boundedInt(options.limits?.maxPendingRevisions, 32, 128),
      maxDiagnostics: boundedInt(options.limits?.maxDiagnostics, 128, 1_024),
      maxEvidenceRefsPerEvent: boundedInt(options.limits?.maxEvidenceRefsPerEvent, 64, 256),
    };
  }

  recordEvent(input: EodaEventInput): EodaEvent | null {
    const normalized = this.normalizeEvent(input);
    if (normalized === null) {
      this.note('invalid-event', this.now());
      return null;
    }
    const event = this.appendEvent(normalized);
    return event === null ? null : clone(event);
  }

  propose(input: EodaProposalInput): EodaPendingAction | null {
    if (this.pending !== null && (this.pending.phase === 'proposed' || this.pending.phase === 'committed')) {
      this.note('pending-action-exists', this.now(), this.pending.proposalId);
      return null;
    }
    if (!isRecord(input) || Object.keys(input).sort().join(',') !== 'action,arguments,baseObservationIds,deadlineAt,evidenceRefs,proposedAt,requiredTopicDigests' ||
        !validActionIdentity(input.action) || input.action.sessionDigest !== this.sessionDigest || input.action.surface !== this.surface ||
        !safeCount(input.proposedAt) || input.proposedAt < this.lastAvailableAt ||
        !cleanIdList(input.baseObservationIds, 32, EVENT_ID_RE) || input.baseObservationIds.length < 1 ||
        !cleanDigestList(input.requiredTopicDigests, 32) || input.requiredTopicDigests.length < 1 ||
        !Array.isArray(input.arguments) || input.arguments.length > 64 || !input.arguments.every(validArgumentBinding) ||
        !cleanIdList(input.evidenceRefs, this.limits.maxEvidenceRefsPerEvent, NODE_ID_RE) || input.evidenceRefs.length < 1 ||
        (input.deadlineAt !== null && (!safeCount(input.deadlineAt) || input.deadlineAt <= input.proposedAt))) {
      this.note('invalid-event', this.now());
      return null;
    }
    const observationIds = cleanIdList(input.baseObservationIds, 32, EVENT_ID_RE)!;
    if (!observationIds.every(id => this.isObservation(id, input.proposedAt))) {
      this.note('observation-missing', this.now());
      return null;
    }
    const names = input.arguments.map(item => item.nameDigest);
    if (new Set(names).size !== names.length || input.arguments.some(item =>
      (item.status === 'bound' && (item.valueDigest === null || item.sourceObservationId === null || !this.isObservation(item.sourceObservationId, input.proposedAt))) ||
      (item.status === 'unbound' && item.valueDigest !== null))) {
      this.note('invalid-event', this.now());
      return null;
    }
    const evidenceNodeIds = cleanIdList(input.evidenceRefs, this.limits.maxEvidenceRefsPerEvent, NODE_ID_RE)!;
    const proposalId = `eoda:proposal:${digestOf({ sessionDigest: this.sessionDigest, action: input.action, proposedAt: input.proposedAt, observationIds, seq: this.nextProposal++ })}`;
    const snapshot = sealPending({
      proposalId,
      actionDigest: digestOf(input.action),
      proposedAt: input.proposedAt,
      baseObservationIds: observationIds,
      requiredTopicDigests: cleanDigestList(input.requiredTopicDigests, 32)!,
      arguments: clone(input.arguments),
      deadlineAt: input.deadlineAt,
      phase: 'proposed',
      decisionEventId: null,
      receiptEventId: null,
      revision: 0,
      supersedes: null,
      evidenceNodeIds,
      evidenceRefs: [],
    });
    this.pending = { ...snapshot, action: clone(input.action) };
    this.rememberPending();
    this.stats.proposals++;
    return clone(this.pending);
  }

  reconcile(input: EodaReconcileInput): EodaRecommendationResult {
    const at = isRecord(input) && safeCount(input.at) ? input.at : this.now();
    const assessment = isRecord(input) ? input.assessment : undefined;
    if (!validAssessment(assessment) || assessment.assessedAt > at || at < this.lastAvailableAt ||
        !assessment.basedOnObservationIds.every(id => this.isObservation(id, assessment.assessedAt))) {
      this.note('invalid-assessment', at, this.pending?.proposalId);
      return this.finishRecommendation(at, 'abort', 'unknown', ['invalid-assessment'], [], assessment?.basedOnObservationIds ?? []);
    }
    if (this.pending === null) return this.finishRecommendation(at, 'none', 'none', ['no-pending-action'], [], assessment.basedOnObservationIds);
    if (this.pending.phase !== 'proposed') return this.finishRecommendation(at, 'none', this.diagnoseCommitted(at), [], [], assessment.basedOnObservationIds);
    const result = this.evaluateProposed(at, assessment);
    return this.finishRecommendation(at, result.recommendation, result.failure, result.reasons, result.relevantEventIds, assessment.basedOnObservationIds);
  }

  update(input: EodaUpdateInput): EodaPendingAction | null {
    const pending = this.pending;
    if (pending === null || pending.phase !== 'proposed' || !isRecord(input) || input.proposalId !== pending.proposalId ||
        !safeCount(input.at) || input.at < this.lastAvailableAt || !validAssessment(input.assessment) ||
        input.assessment.assessedAt > input.at || !input.assessment.basedOnObservationIds.every(id => this.isObservation(id, input.assessment.assessedAt)) ||
        !cleanIdList(input.evidenceRefs, this.limits.maxEvidenceRefsPerEvent, NODE_ID_RE)) {
      this.note('invalid-transition', this.now(), pending?.proposalId);
      return null;
    }
    const evaluation = this.evaluateProposed(input.at, input.assessment);
    if (evaluation.recommendation !== 'update') {
      this.note(evaluation.recommendation === 'abort' ? 'deadline-passed' : 'invalid-transition', input.at, pending.proposalId);
      return null;
    }
    if (pending.revision + 1 > this.limits.maxPendingRevisions) {
      this.note('capacity-exceeded', input.at, pending.proposalId);
      return null;
    }
    const assessments = new Map(input.assessment.arguments.map(item => [item.nameDigest, item]));
    const args = pending.arguments.map(argument => {
      const assessed = assessments.get(argument.nameDigest);
      if (assessed === undefined) return argument;
      if ((assessed.status === 'stale' || assessed.status === 'unbound') && assessed.resolvedValueDigest != null && assessed.sourceObservationId !== undefined) {
        return { nameDigest: argument.nameDigest, valueDigest: assessed.resolvedValueDigest, sourceObservationId: assessed.sourceObservationId, status: 'bound' as const };
      }
      if (assessed.status === 'fresh' && assessed.resolvedValueDigest != null && assessed.sourceObservationId !== undefined) {
        return { nameDigest: argument.nameDigest, valueDigest: assessed.resolvedValueDigest, sourceObservationId: assessed.sourceObservationId, status: 'bound' as const };
      }
      return argument;
    });
    const evidenceNodeIds = [...new Set([...pending.evidenceNodeIds, ...cleanIdList(input.evidenceRefs, this.limits.maxEvidenceRefsPerEvent, NODE_ID_RE)!])].sort();
    const snapshot = sealPending({
      ...pendingSnapshotBase(pending),
      baseObservationIds: cleanIdList(input.assessment.basedOnObservationIds, 32, EVENT_ID_RE)!,
      arguments: args,
      revision: pending.revision + 1,
      supersedes: pending.digest,
      evidenceNodeIds,
      evidenceRefs: [],
    });
    this.pending = { ...snapshot, action: clone(pending.action) };
    this.rememberPending();
    this.stats.updates++;
    return clone(this.pending);
  }

  commit(input: EodaCommitInput): EodaEvent | null {
    const pending = this.pending;
    if (pending === null || pending.phase !== 'proposed' || !isRecord(input) || input.proposalId !== pending.proposalId ||
        !safeCount(input.at) || input.at < this.lastAvailableAt || !validAssessment(input.assessment) ||
        input.assessment.assessedAt > input.at || !input.assessment.basedOnObservationIds.every(id => this.isObservation(id, input.assessment.assessedAt)) ||
        !cleanIdList(input.evidenceRefs, this.limits.maxEvidenceRefsPerEvent, NODE_ID_RE)) {
      this.note('invalid-transition', this.now(), pending?.proposalId);
      return null;
    }
    const evaluation = this.evaluateProposed(input.at, input.assessment);
    if (evaluation.recommendation !== 'keep' || this.evidenceFailures.size > 0 || this.foldedAt < input.assessment.assessedAt) {
      this.note(evaluation.recommendation === 'abort' ? 'deadline-passed' : 'evidence-missing', input.at, pending.proposalId);
      return null;
    }
    const evidenceNodeIds = [...new Set([...pending.evidenceNodeIds, ...cleanIdList(input.evidenceRefs, this.limits.maxEvidenceRefsPerEvent, NODE_ID_RE)!])].sort();
    const event = this.appendEvent({
      eventId: '', kind: 'D', occurredAt: input.at, availableAt: input.at,
      topicDigests: pending.requiredTopicDigests,
      evidenceRefs: [], actionDigest: digestOf(pending.action),
      dependsOn: cleanIdList(input.assessment.basedOnObservationIds, 32, EVENT_ID_RE)!,
      evidenceNodeIds, changeDigest: null, changeOrigin: null, observationDigest: null,
      action: pending.action, proposalId: pending.proposalId,
      observationIds: cleanIdList(input.assessment.basedOnObservationIds, 32, EVENT_ID_RE)!,
      deadlineAt: pending.deadlineAt, receiptDigest: null, receiptStatus: null, physicalDispatches: null,
    }, true);
    if (event === null) return null;
    const snapshot = sealPending({
      ...pendingSnapshotBase(pending),
      phase: 'committed', decisionEventId: event.eventId, evidenceNodeIds, evidenceRefs: [],
    });
    this.pending = { ...snapshot, action: clone(pending.action) };
    this.rememberPending();
    this.stats.commits++;
    return clone(event);
  }

  recordReceipt(input: EodaReceiptInput): EodaEvent | null {
    const pending = this.pending;
    if (pending === null || pending.phase !== 'committed' || !isRecord(input) || input.proposalId !== pending.proposalId ||
        !this.validTime(input.time) || input.time.availableAt < this.lastAvailableAt ||
        (input.receiptStatus !== 'received' && input.receiptStatus !== 'failed' && input.receiptStatus !== 'unknown') ||
        (input.receiptStatus !== 'unknown' && !validDigest(input.receiptDigest)) ||
        (input.receiptStatus === 'unknown' && input.receiptDigest != null) ||
        (input.physicalDispatches !== undefined && input.physicalDispatches !== null && !safeCount(input.physicalDispatches))) {
      this.note('invalid-transition', this.now(), pending?.proposalId);
      return null;
    }
    const decision = pending.decisionEventId === null ? undefined : this.eventIndex.get(pending.decisionEventId);
    if (decision === undefined) {
      this.note('unknown-dependency', this.now(), pending.proposalId);
      return null;
    }
    if (input.time.occurredAt !== null && decision.occurredAt !== null && input.time.occurredAt < decision.occurredAt) {
      this.note('invalid-time', this.now(), pending.proposalId);
      return null;
    }
    const extraDeps = input.dependsOn === undefined ? [] : cleanIdList(input.dependsOn, 16, EVENT_ID_RE);
    const evidenceRefs = input.evidenceRefs === undefined ? [] : cleanIdList(input.evidenceRefs, this.limits.maxEvidenceRefsPerEvent, NODE_ID_RE);
    if (extraDeps === null || evidenceRefs === null || extraDeps.some(id => !this.eventIndex.has(id))) {
      this.note('invalid-dependency', this.now(), pending.proposalId);
      return null;
    }
    const evidenceNodeIds = [...new Set([...pending.evidenceNodeIds, ...evidenceRefs])].sort();
    const event = this.appendEvent({
      eventId: '', kind: 'A', occurredAt: input.time.occurredAt, availableAt: input.time.availableAt, topicDigests: pending.requiredTopicDigests,
      dependsOn: [...new Set([decision.eventId, ...extraDeps])].sort(), evidenceNodeIds, evidenceRefs: [], actionDigest: null,
      changeDigest: null, changeOrigin: null, observationDigest: null, action: null,
      proposalId: pending.proposalId, observationIds: [], deadlineAt: pending.deadlineAt,
      receiptDigest: input.receiptDigest ?? null, receiptStatus: input.receiptStatus,
      physicalDispatches: input.physicalDispatches ?? null,
    }, true);
    if (event === null) return null;
    const phase: EodaPendingPhase = input.receiptStatus === 'unknown' ? 'unknown' : 'receipted';
    const snapshot = sealPending({
      ...pendingSnapshotBase(pending), phase, receiptEventId: event.eventId, evidenceNodeIds, evidenceRefs: [],
    });
    this.pending = { ...snapshot, action: clone(pending.action) };
    this.rememberPending();
    if (phase === 'unknown') this.stats.unknowns++; else this.stats.receipts++;
    this.finishRecommendation(input.time.availableAt, 'none', this.diagnoseCommitted(input.time.availableAt), [], [], [], false);
    return clone(event);
  }

  abort(input: { proposalId: string; at: number; reasonCode: EodaReasonCode; physicalDispatches?: number | null }): EodaPendingAction | null {
    const pending = this.pending;
    if (pending === null || !isRecord(input) || input.proposalId !== pending.proposalId || !safeCount(input.at) ||
        input.at < this.lastAvailableAt || !REASONS.includes(input.reasonCode)) {
      this.note('invalid-transition', this.now(), pending?.proposalId);
      return null;
    }
    if (pending.phase !== 'proposed' && pending.phase !== 'committed') return clone(pending);
    const phase: EodaPendingPhase = pending.phase === 'committed' && input.physicalDispatches === 0 ? 'aborted' : pending.phase === 'proposed' ? 'aborted' : 'unknown';
    const snapshot = sealPending({ ...pendingSnapshotBase(pending), phase });
    this.pending = { ...snapshot, action: clone(pending.action) };
    this.rememberPending();
    if (phase === 'aborted') this.stats.aborts++; else this.stats.unknowns++;
    this.note(input.reasonCode, input.at, pending.proposalId);
    return clone(this.pending);
  }

  expire(at: number): EodaPendingAction | null {
    const pending = this.pending;
    if (pending === null || !safeCount(at) || at < this.lastAvailableAt) return null;
    if (pending.phase === 'proposed') {
      const expired = (pending.deadlineAt !== null && at >= pending.deadlineAt) || at - pending.proposedAt > this.policy.maxProposalAgeMs;
      if (!expired) return null;
      const snapshot = sealPending({ ...pendingSnapshotBase(pending), phase: 'expired' });
      this.pending = { ...snapshot, action: clone(pending.action) };
      this.rememberPending();
      this.stats.expirations++;
      this.note('proposal-expired', at, pending.proposalId);
      return clone(this.pending);
    }
    if (pending.phase === 'committed') {
      const decision = pending.decisionEventId === null ? undefined : this.eventIndex.get(pending.decisionEventId);
      if (decision === undefined || at - decision.availableAt <= this.policy.maxCommitToReceiptMs) return null;
      const snapshot = sealPending({ ...pendingSnapshotBase(pending), phase: 'unknown' });
      this.pending = { ...snapshot, action: clone(pending.action) };
      this.rememberPending();
      this.stats.unknowns++;
      this.note('receipt-unknown', at, pending.proposalId);
      return clone(this.pending);
    }
    return null;
  }

  fold(input: EodaFoldInput): EodaSnapshot | null {
    if (!isRecord(input) || !safeCount(input.asOf) || input.asOf < this.foldedAt || !validateEvidenceGraphSnapshot(input.evidenceGraph)) return null;
    const nodeIndex = new Map(input.evidenceGraph.nodes
      .filter(node => node.sessionId === this.sessionId && node.surface === this.surface)
      .map(node => [node.id, node]));
    const nextEvidence = new Map<string, EvidenceRefProjection>();
    const failures = new Set<EodaReasonCode>();
    const refs = new Set<string>([...this.events.flatMap(event => event.evidenceNodeIds), ...(this.pending?.evidenceNodeIds ?? [])]);
    for (const id of refs) {
      const node = nodeIndex.get(id);
      if (node === undefined) { failures.add('evidence-missing'); continue; }
      const projected = projectEvidenceRef(node, null, input.asOf);
      nextEvidence.set(id, projected);
      if (node.status === 'conflicted') failures.add('evidence-conflicted');
      else if (node.status === 'invalidated') failures.add('evidence-invalidated');
      else if (node.status === 'superseded') failures.add('evidence-superseded');
      else if (node.status === 'stale' || node.expiresAt !== null && node.expiresAt <= input.asOf || input.asOf - node.at > this.policy.maxEvidenceAgeMs) failures.add('evidence-stale');
    }
    this.evidenceIndex = nextEvidence;
    this.evidenceFailures = failures;
    this.foldedAt = input.asOf;
    for (const failure of failures) this.note(failure, input.asOf, this.pending?.proposalId);
    return this.snapshot();
  }

  summary(): EodaSummary {
    const byKind = emptyCounts(EVENT_KINDS);
    for (const event of this.events) byKind[event.kind]++;
    return {
      sessionDigest: this.sessionDigest,
      surfaceDigest: this.surfaceDigest,
      phase: this.pending?.phase ?? 'idle',
      pending: this.pending !== null && (this.pending.phase === 'proposed' || this.pending.phase === 'committed'),
      events: this.events.length,
      byKind,
      recommendations: { ...this.recommendationCounts },
      temporalFailures: { ...this.failureCounts },
      lastReasonCodes: this.lastRecommendation?.reasonCodes ?? [],
      pendingRevision: this.pending?.revision ?? 0,
    };
  }

  snapshot(): EodaSnapshot {
    const events = this.events.map(event => this.projectEvent(event));
    let pending: EodaPendingSnapshot | null = null;
    if (this.pending !== null) {
      const { action: _action, ...base } = this.pending;
      pending = this.projectPending(base);
    }
    const base = {
      version: 1 as const,
      secretSafe: true as const,
      authority: 'observation-and-planning-only' as const,
      sessionDigest: this.sessionDigest,
      surfaceDigest: this.surfaceDigest,
      policyDigest: digestOf(this.policy),
      foldedAt: this.foldedAt,
      events,
      pending,
      recentProposals: clone(this.recentProposals),
      lastRecommendation: this.lastRecommendation === null ? null : clone(this.lastRecommendation),
      diagnostics: clone(this.diagnostics),
      summary: this.summary(),
      stats: { ...this.stats },
    };
    return { ...base, digest: digestOf(base) };
  }

  reset(): void {
    this.events = [];
    this.eventIndex.clear();
    this.pending = null;
    this.recentProposals = [];
    this.diagnostics = [];
    this.lastRecommendation = null;
    this.evidenceIndex.clear();
    this.evidenceFailures.clear();
    this.lastAvailableAt = 0;
    this.foldedAt = 0;
    this.nextEvent = 1;
    this.nextProposal = 1;
    Object.assign(this.stats, {
      eventsRecorded: 0, evictedEvents: 0, proposals: 0, updates: 0, commits: 0,
      receipts: 0, aborts: 0, expirations: 0, unknowns: 0, reconciliations: 0, omittedDiagnostics: 0,
    });
    for (const key of RECOMMENDATIONS) this.recommendationCounts[key] = 0;
    for (const key of FAILURES) this.failureCounts[key] = 0;
  }

  private validTime(value: unknown): value is EodaEventTime {
    return isRecord(value) && Object.keys(value).sort().join(',') === 'availableAt,occurredAt' &&
      safeCount(value.availableAt) && (value.occurredAt === null || safeCount(value.occurredAt) && value.occurredAt <= value.availableAt);
  }

  private normalizeEvent(input: EodaEventInput): (Omit<EodaEventSnapshot, 'digest'> & { action: EodaActionIdentity | null }) | null {
    if (!isRecord(input) || (input.kind !== 'E' && input.kind !== 'O') || !this.validTime(input.time) ||
        input.time.availableAt < this.lastAvailableAt || !cleanDigestList(input.topicDigests, 32) ||
        !cleanIdList(input.dependsOn, 16, EVENT_ID_RE) || !cleanIdList(input.evidenceRefs, this.limits.maxEvidenceRefsPerEvent, NODE_ID_RE)) return null;
    const allowed = new Set(input.kind === 'E'
      ? ['kind', 'time', 'topicDigests', 'dependsOn', 'evidenceRefs', 'changeDigest', 'changeOrigin']
      : ['kind', 'time', 'topicDigests', 'dependsOn', 'evidenceRefs', 'observationDigest']);
    if (!Object.keys(input).every(key => allowed.has(key))) return null;
    const dependsOn = cleanIdList(input.dependsOn, 16, EVENT_ID_RE)!;
    if (dependsOn.some(id => !this.eventIndex.has(id) || this.eventIndex.get(id)!.availableAt > input.time.availableAt)) return null;
    const evidenceNodeIds = cleanIdList(input.evidenceRefs, this.limits.maxEvidenceRefsPerEvent, NODE_ID_RE)!;
    if (input.kind === 'E') {
      if (!validDigest(input.changeDigest) || (input.changeOrigin !== 'independent' && input.changeOrigin !== 'inferred' && input.changeOrigin !== 'unknown')) return null;
      if (input.changeOrigin === 'inferred' && (!this.policy.allowInferredChanges || !dependsOn.some(id => this.eventIndex.get(id)?.kind === 'O'))) return null;
      return {
        eventId: '', kind: 'E', occurredAt: input.time.occurredAt, availableAt: input.time.availableAt,
        topicDigests: cleanDigestList(input.topicDigests, 32)!, dependsOn, evidenceNodeIds, evidenceRefs: [],
        changeDigest: input.changeDigest, changeOrigin: input.changeOrigin, observationDigest: null,
        actionDigest: null, proposalId: null, observationIds: [], deadlineAt: null,
        receiptDigest: null, receiptStatus: null, physicalDispatches: null, action: null,
      };
    }
    if (input.observationDigest !== null && input.observationDigest !== undefined && !validDigest(input.observationDigest)) return null;
    if ((input.observationDigest === null || input.observationDigest === undefined) && evidenceNodeIds.length === 0) return null;
    return {
      eventId: '', kind: 'O', occurredAt: input.time.occurredAt, availableAt: input.time.availableAt,
      topicDigests: cleanDigestList(input.topicDigests, 32)!, dependsOn, evidenceNodeIds, evidenceRefs: [],
      changeDigest: null, changeOrigin: null, observationDigest: input.observationDigest ?? null,
      actionDigest: null, proposalId: null, observationIds: [], deadlineAt: null,
      receiptDigest: null, receiptStatus: null, physicalDispatches: null, action: null,
    };
  }

  private appendEvent(input: Omit<EodaEventSnapshot, 'digest'> & { action: EodaActionIdentity | null }, allowDA = false): EodaEvent | null {
    if (!allowDA && input.kind !== 'E' && input.kind !== 'O') return null;
    if (allowDA && input.kind !== 'D' && input.kind !== 'A') return null;
    if (!this.validTime({ occurredAt: input.occurredAt, availableAt: input.availableAt }) || input.availableAt < this.lastAvailableAt) return null;
    if (input.dependsOn.some(id => !this.eventIndex.has(id) || this.eventIndex.get(id)!.availableAt > input.availableAt)) return null;
    if (input.observationIds.some(id => !this.isObservation(id, input.availableAt))) return null;
    if (!this.makeRoom()) {
      this.note('capacity-exceeded', input.availableAt, input.proposalId ?? undefined);
      return null;
    }
    const { action, ...base } = input;
    const snapshot = sealEvent({ ...base, eventId: `eoda:evt:${this.nextEvent++}`, evidenceRefs: [] });
    const event: EodaEvent = { ...snapshot, action: action === null ? null : clone(action) };
    this.events.push(event);
    this.eventIndex.set(event.eventId, event);
    this.lastAvailableAt = Math.max(this.lastAvailableAt, event.availableAt);
    this.stats.eventsRecorded++;
    return event;
  }

  private makeRoom(): boolean {
    if (this.events.length < this.limits.maxEvents) return true;
    const protectedIds = new Set<string>();
    if (this.pending !== null) {
      for (const id of this.pending.baseObservationIds) protectedIds.add(id);
      if (this.pending.decisionEventId !== null) protectedIds.add(this.pending.decisionEventId);
      if (this.pending.receiptEventId !== null) protectedIds.add(this.pending.receiptEventId);
      for (const argument of this.pending.arguments) if (argument.sourceObservationId !== null) protectedIds.add(argument.sourceObservationId);
    }
    for (const event of this.events) {
      for (const id of event.dependsOn) protectedIds.add(id);
      for (const id of event.observationIds) protectedIds.add(id);
    }
    const index = this.events.findIndex(event => !protectedIds.has(event.eventId));
    if (index < 0) return false;
    const [removed] = this.events.splice(index, 1);
    if (removed !== undefined) {
      this.eventIndex.delete(removed.eventId);
      this.stats.evictedEvents++;
    }
    return true;
  }

  private isObservation(id: string, at: number): boolean {
    const event = this.eventIndex.get(id);
    return event !== undefined && event.kind === 'O' && event.availableAt <= at;
  }

  private relevantEvents(pending: EodaPendingAction): EodaEvent[] {
    const topics = new Set(pending.requiredTopicDigests);
    return this.events.filter(event => event.topicDigests.some(topic => topics.has(topic)));
  }

  private evaluateProposed(at: number, assessment: EodaReconcileAssessment): {
    recommendation: EodaRecommendation; failure: EodaTemporalFailure; reasons: EodaReasonCode[]; relevantEventIds: string[];
  } {
    const pending = this.pending!;
    const reasons = new Set<EodaReasonCode>();
    const relevant = this.relevantEvents(pending);
    const relevantIds = relevant.map(event => event.eventId).sort();
    const support = assessment.basedOnObservationIds.map(id => this.eventIndex.get(id)!).filter(Boolean);
    const latestSupport = Math.max(...support.map(event => event.availableAt));
    if (at - latestSupport > this.policy.maxObservationAgeMs) {
      reasons.add('observation-stale');
      return { recommendation: 'abort', failure: 'unknown', reasons: [...reasons], relevantEventIds: relevantIds };
    }
    if ((pending.deadlineAt !== null && at >= pending.deadlineAt) || at - pending.proposedAt > this.policy.maxProposalAgeMs) {
      reasons.add(pending.deadlineAt !== null && at >= pending.deadlineAt ? 'deadline-passed' : 'proposal-expired');
      return { recommendation: 'abort', failure: 'late', reasons: [...reasons], relevantEventIds: relevantIds };
    }
    if (this.evidenceFailures.size > 0) {
      for (const failure of this.evidenceFailures) reasons.add(failure);
      return { recommendation: 'abort', failure: 'unknown', reasons: [...reasons], relevantEventIds: relevantIds };
    }
    if (assessment.operation === 'invalid') {
      reasons.add('operation-invalid');
      return { recommendation: 'redecide', failure: 'unknown', reasons: [...reasons], relevantEventIds: relevantIds };
    }
    if (assessment.operation === 'unknown') {
      reasons.add('operation-unknown');
      return { recommendation: 'redecide', failure: 'unknown', reasons: [...reasons], relevantEventIds: relevantIds };
    }
    const assessedArguments = new Map(assessment.arguments.map(argument => [argument.nameDigest, argument]));
    let updateNeeded = false;
    let redecide = false;
    let argumentFailure = false;
    for (const argument of pending.arguments) {
      const assessed = assessedArguments.get(argument.nameDigest);
      if (assessed === undefined || assessed.status === 'unknown') {
        reasons.add('argument-unknown');
        redecide = true;
        argumentFailure = true;
        continue;
      }
      if (assessed.status === 'stale') {
        reasons.add('argument-stale');
        if (assessed.resolvedValueDigest != null && assessed.sourceObservationId != null && this.isObservation(assessed.sourceObservationId, assessment.assessedAt)) updateNeeded = true;
        else { redecide = true; argumentFailure = true; }
      } else if (assessed.status === 'unbound') {
        if (argument.status === 'unbound') continue;
        reasons.add('argument-unbound');
        if (assessed.resolvedValueDigest != null && assessed.sourceObservationId != null && this.isObservation(assessed.sourceObservationId, assessment.assessedAt)) updateNeeded = true;
        else { redecide = true; argumentFailure = true; }
      } else if (assessed.status === 'fresh') {
        if (argument.status !== 'bound' || (assessed.resolvedValueDigest != null && assessed.resolvedValueDigest !== argument.valueDigest)) {
          if (assessed.resolvedValueDigest != null && assessed.sourceObservationId != null && this.isObservation(assessed.sourceObservationId, assessment.assessedAt)) updateNeeded = true;
          else { redecide = true; argumentFailure = true; }
        }
      }
    }
    for (const argument of assessment.arguments) {
      if (!pending.arguments.some(item => item.nameDigest === argument.nameDigest)) {
        reasons.add('unknown-argument');
        redecide = true;
        argumentFailure = true;
      }
    }
    const supportIds = new Set(assessment.basedOnObservationIds);
    const newerObservation = relevant.some(event => event.kind === 'O' && event.availableAt > latestSupport && event.availableAt <= at && !supportIds.has(event.eventId));
    const newerChange = relevant.some(event => event.kind === 'E' && event.availableAt > latestSupport && event.availableAt <= at);
    if (newerObservation || newerChange) {
      reasons.add('stale');
      updateNeeded = true;
    }
    if (redecide) return { recommendation: 'redecide', failure: argumentFailure ? 'unknown' : 'stale', reasons: [...reasons], relevantEventIds: relevantIds };
    if (updateNeeded) return { recommendation: 'update', failure: 'stale', reasons: [...reasons], relevantEventIds: relevantIds };
    return { recommendation: 'keep', failure: 'none', reasons: [...reasons], relevantEventIds: relevantIds };
  }

  private diagnoseCommitted(at: number): EodaTemporalFailure {
    const pending = this.pending;
    if (pending === null || pending.decisionEventId === null) return 'unknown';
    const decision = this.eventIndex.get(pending.decisionEventId);
    if (decision === undefined || decision.kind !== 'D') return 'unknown';
    const receipt = pending.receiptEventId === null ? null : this.eventIndex.get(pending.receiptEventId) ?? null;
    if (receipt === null && at - decision.availableAt > this.policy.maxCommitToReceiptMs) return 'unknown';
    if (receipt !== null && (receipt.receiptStatus === 'unknown' || receipt.occurredAt === null)) return 'unknown';
    const relevant = this.relevantEvents(pending);
    const decisionAt = decision.occurredAt;
    const receiptAt = receipt?.occurredAt ?? null;
    if (decisionAt !== null) {
      const missed = relevant.some(event => event.kind === 'E' && event.occurredAt !== null && event.occurredAt < decisionAt &&
        !relevant.some(observation => observation.kind === 'O' &&
          observation.availableAt >= event.availableAt && observation.availableAt <= decision.availableAt));
      if (missed) return 'missed';
      const support = new Set(decision.observationIds);
      const latestSupport = Math.max(...decision.observationIds.map(id => this.eventIndex.get(id)?.availableAt ?? 0));
      if (relevant.some(event => event.kind === 'O' && event.availableAt > latestSupport && event.availableAt <= decision.availableAt && !support.has(event.eventId))) return 'stale';
      const invalidated = relevant.some(event => event.kind === 'E' && event.occurredAt !== null && event.occurredAt > decisionAt &&
        (receiptAt === null || event.occurredAt < receiptAt) && event.availableAt <= (receipt?.availableAt ?? at) &&
        (!this.policy.requireIndependentChangeForInvalidation || event.changeOrigin === 'independent'));
      if (invalidated) return 'invalidated';
    }
    if (receipt !== null && receiptAt !== null && pending.deadlineAt !== null && receiptAt > pending.deadlineAt) return 'late';
    return receipt === null ? 'unknown' : 'none';
  }

  private finishRecommendation(
    at: number,
    recommendation: EodaRecommendation,
    temporalFailure: EodaTemporalFailure,
    reasonCodes: EodaReasonCode[],
    relevantEventIds: string[],
    supportingObservationIds: string[],
    count = true,
  ): EodaRecommendationResult {
    const reasons = new Set(reasonCodes.filter(code => REASONS.includes(code)));
    if (recommendation !== 'none') reasons.add(recommendation);
    if (temporalFailure !== 'none' && REASONS.includes(temporalFailure as EodaReasonCode)) {
      reasons.add(temporalFailure as EodaReasonCode);
    }
    const ordered = [...reasons].sort((a, b) => REASONS.indexOf(a) - REASONS.indexOf(b));
    const result = sealRecommendation({
      at, proposalId: this.pending?.proposalId ?? null, phase: this.pending?.phase ?? 'idle',
      recommendation, temporalFailure, reasonCodes: ordered,
      relevantEventIds: [...new Set(relevantEventIds)].sort(),
      supportingObservationIds: [...new Set(supportingObservationIds)].sort(),
    });
    this.lastRecommendation = result;
    this.recommendationCounts[recommendation]++;
    this.failureCounts[temporalFailure]++;
    if (count) this.stats.reconciliations++;
    if (temporalFailure !== 'none' || recommendation === 'abort' || recommendation === 'redecide') {
      const fallback: EodaReasonCode = temporalFailure === 'none' ? 'invalid-transition' : temporalFailure === 'unknown' ? 'receipt-unknown' : temporalFailure;
      const primary = ordered.find(code => code !== recommendation) ?? fallback;
      this.note(primary, at, result.proposalId ?? undefined);
    }
    return clone(result);
  }

  private rememberPending(): void {
    if (this.pending === null) return;
    const { action: _action, ...snapshot } = this.pending;
    const projected = this.projectPending(snapshot);
    if (this.recentProposals[this.recentProposals.length - 1]?.digest === projected.digest) return;
    this.recentProposals.push(clone(projected));
    while (this.recentProposals.length > this.limits.maxPendingRevisions) this.recentProposals.shift();
  }

  private note(code: EodaReasonCode, at: number, proposalId?: string, eventId?: string): void {
    const safeAt = safeCount(at) ? at : this.now();
    const diagnostic = sealDiagnostic({ code, at: safeAt, ...(proposalId !== undefined ? { proposalId } : {}), ...(eventId !== undefined ? { eventId } : {}) });
    this.diagnostics.push(diagnostic);
    if (this.diagnostics.length > this.limits.maxDiagnostics) {
      this.diagnostics.shift();
      this.stats.omittedDiagnostics++;
    }
  }

  private projectEvent(event: EodaEvent): EodaEventSnapshot {
    const { action: _action, ...snapshot } = event;
    return { ...snapshot, evidenceRefs: event.evidenceNodeIds.map(id => this.evidenceIndex.get(id)).filter((ref): ref is EvidenceRefProjection => ref !== undefined) };
  }

  private projectPending(pending: EodaPendingSnapshot): EodaPendingSnapshot {
    return { ...pending, evidenceRefs: pending.evidenceNodeIds.map(id => this.evidenceIndex.get(id)).filter((ref): ref is EvidenceRefProjection => ref !== undefined) };
  }
}

function exactKeys(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return isRecord(value) && Object.keys(value).sort().join(',') === [...keys].sort().join(',');
}

function validEvidenceRef(value: unknown): value is EvidenceRefProjection {
  if (!exactKeys(value, ['nodeId', 'nodeDigest', 'kind', 'status', 'relation', 'at', 'expiredAsOf'])) return false;
  return typeof value.nodeId === 'string' && NODE_ID_RE.test(value.nodeId) && validDigest(value.nodeDigest) &&
    typeof value.kind === 'string' && value.kind.length > 0 && typeof value.status === 'string' && value.status.length > 0 &&
    (value.relation === null || typeof value.relation === 'string') && safeCount(value.at) && typeof value.expiredAsOf === 'boolean';
}

function validEventSnapshot(value: unknown): value is EodaEventSnapshot {
  if (!exactKeys(value, [
    'eventId', 'kind', 'occurredAt', 'availableAt', 'topicDigests', 'dependsOn', 'evidenceNodeIds', 'evidenceRefs',
    'changeDigest', 'changeOrigin', 'observationDigest', 'actionDigest', 'proposalId', 'observationIds',
    'deadlineAt', 'receiptDigest', 'receiptStatus', 'physicalDispatches', 'digest',
  ])) return false;
  const topicDigests = cleanDigestList(value.topicDigests, 32);
  const dependsOn = cleanIdList(value.dependsOn, 16, EVENT_ID_RE);
  const evidenceNodeIds = cleanIdList(value.evidenceNodeIds, 256, NODE_ID_RE);
  const observationIds = cleanIdList(value.observationIds, 32, EVENT_ID_RE);
  if (!EVENT_ID_RE.test(String(value.eventId)) || !EVENT_KINDS.includes(value.kind as EodaEventKind) ||
      !safeCount(value.availableAt) || !(value.occurredAt === null || safeCount(value.occurredAt) && value.occurredAt <= value.availableAt) ||
      topicDigests === null || dependsOn === null || evidenceNodeIds === null || observationIds === null ||
      !Array.isArray(value.evidenceRefs) || value.evidenceRefs.length > 256 || !value.evidenceRefs.every(validEvidenceRef) ||
      !(value.changeDigest === null || validDigest(value.changeDigest)) ||
      !(value.changeOrigin === null || value.changeOrigin === 'independent' || value.changeOrigin === 'inferred' || value.changeOrigin === 'unknown') ||
      !(value.observationDigest === null || validDigest(value.observationDigest)) ||
      !(value.actionDigest === null || validDigest(value.actionDigest)) ||
      !(value.proposalId === null || typeof value.proposalId === 'string' && PROPOSAL_ID_RE.test(value.proposalId)) ||
      !(value.deadlineAt === null || safeCount(value.deadlineAt)) ||
      !(value.receiptDigest === null || validDigest(value.receiptDigest)) ||
      !(value.receiptStatus === null || value.receiptStatus === 'received' || value.receiptStatus === 'failed' || value.receiptStatus === 'unknown') ||
      !(value.physicalDispatches === null || safeCount(value.physicalDispatches)) || !validDigest(value.digest)) return false;
  const refIds = value.evidenceRefs.map(ref => ref.nodeId);
  if (new Set(refIds).size !== refIds.length || refIds.some(id => !evidenceNodeIds.includes(id))) return false;
  const { digest: _digest, ...base } = value as unknown as EodaEventSnapshot;
  return value.digest === digestOf({ ...base, evidenceRefs: [] });
}

function validPendingSnapshot(value: unknown): value is EodaPendingSnapshot {
  if (!exactKeys(value, [
    'proposalId', 'actionDigest', 'proposedAt', 'baseObservationIds', 'requiredTopicDigests', 'arguments',
    'deadlineAt', 'phase', 'decisionEventId', 'receiptEventId', 'revision', 'supersedes', 'evidenceNodeIds', 'evidenceRefs', 'digest',
  ])) return false;
  const baseObservationIds = cleanIdList(value.baseObservationIds, 32, EVENT_ID_RE);
  const requiredTopicDigests = cleanDigestList(value.requiredTopicDigests, 32);
  const evidenceNodeIds = cleanIdList(value.evidenceNodeIds, 256, NODE_ID_RE);
  if (typeof value.proposalId !== 'string' || !PROPOSAL_ID_RE.test(value.proposalId) || !validDigest(value.actionDigest) ||
      !safeCount(value.proposedAt) || baseObservationIds === null || baseObservationIds.length < 1 ||
      requiredTopicDigests === null || requiredTopicDigests.length < 1 ||
      !Array.isArray(value.arguments) || value.arguments.length > 64 || !value.arguments.every(validArgumentBinding) ||
      !(value.deadlineAt === null || safeCount(value.deadlineAt) && value.deadlineAt > value.proposedAt) ||
      !PHASES.includes(value.phase as EodaPendingPhase) ||
      !(value.decisionEventId === null || typeof value.decisionEventId === 'string' && EVENT_ID_RE.test(value.decisionEventId)) ||
      !(value.receiptEventId === null || typeof value.receiptEventId === 'string' && EVENT_ID_RE.test(value.receiptEventId)) ||
      !safeCount(value.revision) || !(value.supersedes === null || validDigest(value.supersedes)) ||
      evidenceNodeIds === null || !Array.isArray(value.evidenceRefs) || value.evidenceRefs.length > 256 ||
      !value.evidenceRefs.every(validEvidenceRef) || !validDigest(value.digest)) return false;
  const names = value.arguments.map(argument => argument.nameDigest);
  if (new Set(names).size !== names.length) return false;
  const refIds = value.evidenceRefs.map(ref => ref.nodeId);
  if (new Set(refIds).size !== refIds.length || refIds.some(id => !evidenceNodeIds.includes(id))) return false;
  const { digest: _digest, ...base } = value as unknown as EodaPendingSnapshot;
  return value.digest === digestOf({ ...base, evidenceRefs: [] });
}

function validRecommendation(value: unknown): value is EodaRecommendationResult {
  if (!exactKeys(value, ['at', 'proposalId', 'phase', 'recommendation', 'temporalFailure', 'reasonCodes', 'relevantEventIds', 'supportingObservationIds', 'digest'])) return false;
  const relevantEventIds = cleanIdList(value.relevantEventIds, 512, EVENT_ID_RE);
  const supportingObservationIds = cleanIdList(value.supportingObservationIds, 512, EVENT_ID_RE);
  if (!safeCount(value.at) || !(value.proposalId === null || typeof value.proposalId === 'string' && PROPOSAL_ID_RE.test(value.proposalId)) ||
      !(value.phase === 'idle' || PHASES.includes(value.phase as EodaPendingPhase)) ||
      !RECOMMENDATIONS.includes(value.recommendation as EodaRecommendation) || !FAILURES.includes(value.temporalFailure as EodaTemporalFailure) ||
      !Array.isArray(value.reasonCodes) || value.reasonCodes.length > REASONS.length || !value.reasonCodes.every(code => REASONS.includes(code as EodaReasonCode)) ||
      new Set(value.reasonCodes).size !== value.reasonCodes.length || relevantEventIds === null || supportingObservationIds === null ||
      !validDigest(value.digest)) return false;
  return value.digest === digestOf(recommendationBase(value as unknown as EodaRecommendationResult));
}

function validDiagnostic(value: unknown): value is EodaDiagnostic {
  if (!isRecord(value) || !Object.keys(value).every(key => ['code', 'at', 'eventId', 'proposalId', 'digest'].includes(key)) ||
      !REASONS.includes(value.code as EodaReasonCode) || !safeCount(value.at) ||
      (value.eventId !== undefined && (typeof value.eventId !== 'string' || !EVENT_ID_RE.test(value.eventId))) ||
      (value.proposalId !== undefined && (typeof value.proposalId !== 'string' || !PROPOSAL_ID_RE.test(value.proposalId))) ||
      !validDigest(value.digest)) return false;
  return value.digest === digestOf(diagnosticBase(value as unknown as EodaDiagnostic));
}

export function verifyEodaSnapshot(value: unknown): value is EodaSnapshot {
  if (!exactKeys(value, [
    'version', 'secretSafe', 'authority', 'sessionDigest', 'surfaceDigest', 'policyDigest', 'foldedAt',
    'events', 'pending', 'recentProposals', 'lastRecommendation', 'diagnostics', 'summary', 'stats', 'digest',
  ])) return false;
  if (value.version !== 1 || value.secretSafe !== true || value.authority !== 'observation-and-planning-only' ||
      !validDigest(value.sessionDigest) || !(value.surfaceDigest === null || validDigest(value.surfaceDigest)) ||
      !validDigest(value.policyDigest) || !safeCount(value.foldedAt) || !Array.isArray(value.events) || value.events.length > 4_096 ||
      !value.events.every(validEventSnapshot) || !(value.pending === null || validPendingSnapshot(value.pending)) ||
      !Array.isArray(value.recentProposals) || value.recentProposals.length > 128 || !value.recentProposals.every(validPendingSnapshot) ||
      !(value.lastRecommendation === null || validRecommendation(value.lastRecommendation)) ||
      !Array.isArray(value.diagnostics) || value.diagnostics.length > 1_024 || !value.diagnostics.every(validDiagnostic) ||
      !isRecord(value.summary) || !isRecord(value.stats) || !validDigest(value.digest)) return false;
  const snapshot = value as unknown as EodaSnapshot;
  const eventIds = new Set<string>();
  const eventIndex = new Map<string, EodaEventSnapshot>();
  for (const event of snapshot.events) {
    if (eventIds.has(event.eventId)) return false;
    if (event.dependsOn.some(id => !eventIds.has(id)) || event.observationIds.some(id => !eventIds.has(id))) return false;
    eventIds.add(event.eventId);
    eventIndex.set(event.eventId, event);
  }
  if (snapshot.pending !== null) {
    if (snapshot.pending.baseObservationIds.some(id => eventIndex.get(id)?.kind !== 'O')) return false;
    if (snapshot.pending.decisionEventId !== null && eventIndex.get(snapshot.pending.decisionEventId)?.kind !== 'D') return false;
    if (snapshot.pending.receiptEventId !== null && eventIndex.get(snapshot.pending.receiptEventId)?.kind !== 'A') return false;
    if (snapshot.pending.phase === 'proposed' && (snapshot.pending.decisionEventId !== null || snapshot.pending.receiptEventId !== null)) return false;
    if (snapshot.pending.phase === 'committed' && (snapshot.pending.decisionEventId === null || snapshot.pending.receiptEventId !== null)) return false;
    if (snapshot.pending.phase === 'receipted' && (snapshot.pending.decisionEventId === null || snapshot.pending.receiptEventId === null)) return false;
  }
  const summary = snapshot.summary;
  const stats = snapshot.stats;
  const statKeys: Array<keyof EodaStats> = ['eventsRecorded', 'evictedEvents', 'proposals', 'updates', 'commits', 'receipts', 'aborts', 'expirations', 'unknowns', 'reconciliations', 'omittedDiagnostics'];
  if (!statKeys.every(key => safeCount(stats[key])) || stats.eventsRecorded !== snapshot.events.length + stats.evictedEvents) return false;
  if (summary.sessionDigest !== snapshot.sessionDigest || summary.surfaceDigest !== snapshot.surfaceDigest ||
      summary.phase !== (snapshot.pending?.phase ?? 'idle') || summary.pending !== (snapshot.pending !== null && (snapshot.pending.phase === 'proposed' || snapshot.pending.phase === 'committed')) ||
      summary.events !== snapshot.events.length || summary.pendingRevision !== (snapshot.pending?.revision ?? 0) ||
      !isRecord(summary.byKind) || !EVENT_KINDS.every(kind => summary.byKind[kind] === snapshot.events.filter(event => event.kind === kind).length) ||
      !isRecord(summary.recommendations) || !RECOMMENDATIONS.every(key => safeCount(summary.recommendations[key])) ||
      !isRecord(summary.temporalFailures) || !FAILURES.every(key => safeCount(summary.temporalFailures[key])) ||
      !Array.isArray(summary.lastReasonCodes) || !summary.lastReasonCodes.every(code => REASONS.includes(code as EodaReasonCode))) return false;
  const expectedReasons = snapshot.lastRecommendation?.reasonCodes ?? [];
  if (JSON.stringify(summary.lastReasonCodes) !== JSON.stringify(expectedReasons)) return false;
  const { digest: _digest, ...base } = snapshot;
  return snapshot.digest === digestOf(base);
}
