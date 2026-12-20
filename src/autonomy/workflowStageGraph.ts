// Evidence-Bound Workflow Stage Graph: deterministic, secret-safe long-horizon state.
// Observation/planning sidecar only; never executes actions or declares success.
import { canonicalDigest as digest } from '../contentDigest';
import { positiveLimit as boundedLimit, safeCount } from '../dialects/numbers';
import { exactKeys, isRecord } from '../dialects/recordShape';
import { compareText } from '../dialects/textOrder';
import { hasEvidenceRefFields } from '../evidenceFields';
import type { EvidenceKind, EvidenceStatus } from '../evidenceGraph';
import { buildEvidenceIndex, resolveStageEvidence, type StageEvidenceContext } from './workflowStageEvidence';
import {
  validateEvidenceGraphSnapshot,
  type EvidenceGraphSnapshotData,
  type EvidenceRefProjection,
} from './evidenceGraphProjection';
import type { EvidenceGraphAuditSummary } from '../evidenceGraphAudit';
import { TaskStateLedger, type TaskStateSnapshot } from './taskState';
import { verifyBehaviorNarrative, type BehaviorNarrative } from './behaviorNarrative';

export type WorkflowStageKind = 'prepare' | 'operate' | 'verify' | 'finalize' | 'custom';
export type WorkflowStageStatus =
  | 'pending' | 'ready' | 'active' | 'blocked'
  | 'verified' | 'failed' | 'skipped' | 'stale';
export type WorkflowEvidenceStatus =
  | 'bound' | 'partial' | 'missing' | 'stale'
  | 'conflicted' | 'invalidated' | 'superseded' | 'expired';
export type WorkflowStageDiagnosticCode =
  | 'invalid-plan' | 'duplicate-stage-id' | 'unknown-dependency'
  | 'self-dependency' | 'dependency-cycle' | 'invalid-terminal-stage'
  | 'dependency-not-verified' | 'entry-criteria-unmet' | 'exit-criteria-unmet'
  | 'checkpoint-pending' | 'checkpoint-failed' | 'checkpoint-missing'
  | 'evidence-missing' | 'evidence-partial' | 'evidence-stale' | 'evidence-conflicted'
  | 'evidence-invalidated' | 'evidence-superseded' | 'evidence-expired'
  | 'stage-omitted' | 'required-stage-skipped' | 'orphan-evidence'
  | 'error-propagation' | 'plan-drift' | 'unverified-terminal'
  | 'invalid-transition';

export type WorkflowStageRecoveryAction =
  | { kind: 'click'; label: string; role?: string; criterionIndex?: number }
  | { kind: 'type'; label: string; text: string; role?: string; criterionIndex?: number }
  | { kind: 'hotkey'; keys: string[]; criterionIndex?: number };

export interface WorkflowStageDefinition {
  id: string;
  kind: WorkflowStageKind;
  title: string;
  required: boolean;
  dependsOn: string[];
  entryCriteria: number[];
  exitCriteria: number[];
  requiredCheckpointIds: string[];
  evidenceNodeIds: string[];
  requiredEvidenceKinds: EvidenceKind[];
  recoveryActions?: WorkflowStageRecoveryAction[];
}

export interface WorkflowStagePlan {
  version: 1;
  stages: WorkflowStageDefinition[];
  terminalStageIds: string[];
}

export interface WorkflowStageTransition {
  stageId: string;
  status: 'active' | 'verified' | 'failed' | 'skipped';
  evidenceRefs?: string[];
  reasonCode?: string;
  at?: number;
}

export interface WorkflowStageFoldInput {
  plan: WorkflowStagePlan;
  taskState: TaskStateSnapshot;
  evidenceGraph: EvidenceGraphSnapshotData;
  evidenceAudit?: EvidenceGraphAuditSummary | null;
  behaviorNarrative?: BehaviorNarrative | null;
  asOf?: number;
}

export type WorkflowStageEvidenceRef = EvidenceRefProjection;

export interface WorkflowStageSnapshotStage {
  index: number;
  idDigest: string;
  kind: WorkflowStageKind;
  required: boolean;
  titleLength: number;
  titleDigest: string;
  dependsOn: number[];
  entryCriteria: number[];
  exitCriteria: number[];
  requiredCheckpointDigests: string[];
  requiredEvidenceKinds: EvidenceKind[];
  status: WorkflowStageStatus;
  firstSeenAt: number;
  enteredAt: number | null;
  verifiedAt: number | null;
  updatedAt: number;
  evidenceRefs: WorkflowStageEvidenceRef[];
  evidenceOmitted: number;
  evidenceStatus: WorkflowEvidenceStatus;
  version: number;
  supersedes: string | null;
  digest: string;
}

export interface WorkflowStageSummary {
  phase: string;
  stepIndex: number;
  taskRevision: number;
  total: number;
  required: number;
  verified: number;
  active: number;
  blocked: number;
  failed: number;
  skipped: number;
  stale: number;
  staleStageIndexes: number[];
  readyStageIndexes: number[];
  activeStageIndexes: number[];
  unmetRequiredStageIndexes: number[];
  terminalReady: boolean;
  planDrift: boolean;
}

export interface WorkflowStageDiagnostic {
  code: WorkflowStageDiagnosticCode;
  stageIndex?: number;
  dependencyIndex?: number;
  nodeId?: string;
  digest?: string;
}

export interface WorkflowStageStats {
  total: number;
  required: number;
  verified: number;
  active: number;
  blocked: number;
  failed: number;
  skipped: number;
  stale: number;
  diagnostics: number;
  omittedDiagnostics: number;
  transitions: number;
  folds: number;
  inherited: number;
  revised: number;
}

export interface WorkflowStageSnapshot {
  version: 1;
  secretSafe: true;
  authority: 'observation-and-planning-only';
  planDigest: string;
  sessionDigest: string;
  surfaceDigest: string | null;
  goalDigest: string;
  goalLength: number;
  taskRevision: number;
  evidenceAuditDigest: string | null;
  behaviorNarrativeDigest: string | null;
  foldedAt: number;
  stages: WorkflowStageSnapshotStage[];
  summary: WorkflowStageSummary;
  diagnostics: WorkflowStageDiagnostic[];
  stats: WorkflowStageStats;
  digest: string;
}

export interface WorkflowStageLedgerPort {
  fold(input: WorkflowStageFoldInput): WorkflowStageSnapshot | null;
  recordTransition(transition: WorkflowStageTransition): boolean;
  snapshot(): WorkflowStageSnapshot | null;
  reset(): void;
}

export interface WorkflowStageLimits {
  maxStages?: number;
  maxEvidenceRefs?: number;
  maxDiagnostics?: number;
}

const DEFAULT_LIMITS = { maxStages: 256, maxEvidenceRefs: 16, maxDiagnostics: 128 } as const;
const MAX_LIMITS = { maxStages: 256, maxEvidenceRefs: 64, maxDiagnostics: 1_024 } as const;
const MAX_DEPENDENCIES = 32;
const MAX_CRITERIA = 64;
const MAX_CHECKPOINTS = 64;
const MAX_EXPLICIT_EVIDENCE = 64;
const MAX_EVIDENCE_KINDS = 16;
const MAX_TITLE = 256;
const MAX_RECOVERY_ACTIONS = 16;
const MAX_RECOVERY_LABEL = 80;
const MAX_RECOVERY_TEXT = 2_000;
const MAX_RECOVERY_KEYS = 8;
const RECOVERY_KEY_RE = /^[a-z0-9][a-z0-9+_-]{0,31}$/;
const RECOVERY_ROLES = new Set(['button', 'input', 'link', 'menu', 'tab', 'other']);
const DIGEST_RE = /^[0-9a-f]{64}$/;
const STAGE_ID_RE = /^[a-z][a-z0-9._-]{0,63}$/;
const CHECKPOINT_ID_RE = /^checkpoint:[1-9]\d*$/;
const NODE_ID_RE = /^ev:[1-9]\d*$/;
const REASON_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const STAGE_KINDS = new Set<WorkflowStageKind>(['prepare', 'operate', 'verify', 'finalize', 'custom']);
const STAGE_STATUSES = new Set<WorkflowStageStatus>(['pending', 'ready', 'active', 'blocked', 'verified', 'failed', 'skipped', 'stale']);
const EVIDENCE_STATUSES = new Set<WorkflowEvidenceStatus>(['bound', 'partial', 'missing', 'stale', 'conflicted', 'invalidated', 'superseded', 'expired']);
const EVIDENCE_KINDS = new Set<EvidenceKind>(['observation', 'element', 'text', 'action', 'outcome', 'fact', 'prediction', 'prediction-outcome', 'final-state', 'recovery', 'input-hold-recovery', 'task-state']);
const GRAPH_STATUSES = new Set<EvidenceStatus>(['active', 'stale', 'invalidated', 'superseded', 'conflicted']);
const DIAGNOSTIC_CODES = new Set<WorkflowStageDiagnosticCode>([
  'invalid-plan', 'duplicate-stage-id', 'unknown-dependency', 'self-dependency', 'dependency-cycle', 'invalid-terminal-stage',
  'dependency-not-verified', 'entry-criteria-unmet', 'exit-criteria-unmet', 'checkpoint-pending', 'checkpoint-failed',
  'checkpoint-missing', 'evidence-missing', 'evidence-partial', 'evidence-stale', 'evidence-conflicted', 'evidence-invalidated',
  'evidence-superseded', 'evidence-expired', 'stage-omitted', 'required-stage-skipped', 'orphan-evidence',
  'error-propagation', 'plan-drift', 'unverified-terminal', 'invalid-transition',
]);

function textDigest(value: string): string {
  return digest(value);
}

function uniqueStrings(value: unknown, max: number, pattern: RegExp): value is string[] {
  return Array.isArray(value) && value.length <= max && value.every(item =>
    typeof item === 'string' && pattern.test(item)) && new Set(value).size === value.length;
}

function uniqueIndexes(value: unknown, max: number): value is number[] {
  return Array.isArray(value) && value.length <= max && value.every(item =>
    typeof item === 'number' && Number.isSafeInteger(item) && item >= 0) && new Set(value).size === value.length;
}

function uniqueKinds(value: unknown): value is EvidenceKind[] {
  return Array.isArray(value) && value.length <= MAX_EVIDENCE_KINDS && value.every(item =>
    typeof item === 'string' && EVIDENCE_KINDS.has(item as EvidenceKind)) && new Set(value).size === value.length;
}

export const WORKFLOW_STAGE_RECOVERY_LIMITS = Object.freeze({
  maxActions: MAX_RECOVERY_ACTIONS,
  maxLabel: MAX_RECOVERY_LABEL,
  maxText: MAX_RECOVERY_TEXT,
  maxKeys: MAX_RECOVERY_KEYS,
  keyPattern: RECOVERY_KEY_RE,
});

function validRecoveryAction(value: unknown): value is WorkflowStageRecoveryAction {
  if (!isRecord(value) || typeof value.kind !== 'string') return false;
  const allowed = value.kind === 'click'
    ? ['kind', 'label', 'role', 'criterionIndex']
    : value.kind === 'type'
      ? ['kind', 'label', 'text', 'role', 'criterionIndex']
      : value.kind === 'hotkey' ? ['kind', 'keys', 'criterionIndex'] : [];
  const required = value.kind === 'click' ? ['kind', 'label']
    : value.kind === 'type' ? ['kind', 'label', 'text']
      : value.kind === 'hotkey' ? ['kind', 'keys'] : [];
  return required.every(key => key in value) && Object.keys(value).every(key => allowed.includes(key));
}

function validateRecoveryAction(value: unknown): value is WorkflowStageRecoveryAction {
  if (!validRecoveryAction(value)) return false;
  const action = value as Record<string, unknown>;
  if (action.criterionIndex !== undefined && !safeCount(action.criterionIndex)) return false;
  if (action.kind === 'hotkey') {
    return Array.isArray(action.keys) && action.keys.length > 0 && action.keys.length <= MAX_RECOVERY_KEYS
      && action.keys.every(key => typeof key === 'string' && RECOVERY_KEY_RE.test(key))
      && new Set(action.keys).size === action.keys.length;
  }
  if (typeof action.label !== 'string' || action.label.trim() === '' || action.label.length > MAX_RECOVERY_LABEL) return false;
  if (action.role !== undefined && (typeof action.role !== 'string' || !RECOVERY_ROLES.has(action.role))) return false;
  if (action.kind === 'type') return typeof action.text === 'string' && action.text.length > 0 && action.text.length <= MAX_RECOVERY_TEXT;
  return true;
}

function validateStageDefinition(value: unknown): value is WorkflowStageDefinition {
  const requiredKeys = [
    'id', 'kind', 'title', 'required', 'dependsOn', 'entryCriteria', 'exitCriteria',
    'requiredCheckpointIds', 'evidenceNodeIds', 'requiredEvidenceKinds',
  ];
  if (!isRecord(value) || !requiredKeys.every(key => key in value)
      || Object.keys(value).some(key => !requiredKeys.includes(key) && key !== 'recoveryActions')) return false;
  return typeof value.id === 'string' && STAGE_ID_RE.test(value.id) &&
    typeof value.kind === 'string' && STAGE_KINDS.has(value.kind as WorkflowStageKind) &&
    typeof value.title === 'string' && value.title.length <= MAX_TITLE &&
    typeof value.required === 'boolean' &&
    uniqueStrings(value.dependsOn, MAX_DEPENDENCIES, STAGE_ID_RE) &&
    uniqueIndexes(value.entryCriteria, MAX_CRITERIA) &&
    uniqueIndexes(value.exitCriteria, MAX_CRITERIA) &&
    uniqueStrings(value.requiredCheckpointIds, MAX_CHECKPOINTS, CHECKPOINT_ID_RE) &&
    uniqueStrings(value.evidenceNodeIds, MAX_EXPLICIT_EVIDENCE, NODE_ID_RE) &&
    uniqueKinds(value.requiredEvidenceKinds) &&
    (value.recoveryActions === undefined || (Array.isArray(value.recoveryActions)
      && value.recoveryActions.length <= MAX_RECOVERY_ACTIONS
      && value.recoveryActions.every(validateRecoveryAction)));
}

function hasDependencyCycle(stages: WorkflowStageDefinition[]): boolean {
  const byId = new Map(stages.map(stage => [stage.id, stage]));
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const visit = (id: string): boolean => {
    if (visiting.has(id)) return true;
    if (visited.has(id)) return false;
    const stage = byId.get(id);
    if (!stage) return false;
    visiting.add(id);
    for (const dependency of stage.dependsOn) if (visit(dependency)) return true;
    visiting.delete(id);
    visited.add(id);
    return false;
  };
  return stages.some(stage => visit(stage.id));
}

export function validateWorkflowStagePlan(value: unknown): value is WorkflowStagePlan {
  if (!isRecord(value) || !exactKeys(value, ['version', 'stages', 'terminalStageIds']) ||
      value.version !== 1 || !Array.isArray(value.stages) || value.stages.length < 1 ||
      value.stages.length > DEFAULT_LIMITS.maxStages || !value.stages.every(validateStageDefinition)) return false;
  const ids = value.stages.map(stage => stage.id);
  if (new Set(ids).size !== ids.length) return false;
  const idSet = new Set(ids);
  for (const stage of value.stages) {
    if (stage.dependsOn.some(dependency => !idSet.has(dependency))) return false;
  }
  if (hasDependencyCycle(value.stages)) return false;
  return uniqueStrings(value.terminalStageIds, DEFAULT_LIMITS.maxStages, STAGE_ID_RE) &&
    value.terminalStageIds.length > 0 && value.terminalStageIds.every(id => idSet.has(id));
}

function validTaskState(value: unknown): value is TaskStateSnapshot {
  if (!isRecord(value)) return false;
  const arrays = [value.criteria, value.constraints, value.checkpoints, value.facts, value.recentActions, value.recentEvents];
  if (arrays.some(item => !Array.isArray(item) || item.length > 4_096)) return false;
  const ledger = new TaskStateLedger({
    now: () => 0,
    maxCriteria: Math.max(1, (value.criteria as unknown[]).length),
    maxConstraints: Math.max(1, (value.constraints as unknown[]).length),
    maxCheckpoints: Math.max(1, (value.checkpoints as unknown[]).length),
    maxFacts: Math.max(1, (value.facts as unknown[]).length),
    maxActions: Math.max(1, (value.recentActions as unknown[]).length),
    maxEvents: Math.max(1, (value.recentEvents as unknown[]).length),
  });
  if (!ledger.importSnapshot(value).ok) return false;
  const task = value as unknown as TaskStateSnapshot;
  return ['planning', 'acting', 'verifying', 'blocked', 'achieved', 'failed', 'aborted'].includes(task.phase) &&
    (task.finalStatus === null || ['pass', 'fail', 'unavailable', 'error'].includes(task.finalStatus));
}

function validAudit(value: unknown): value is EvidenceGraphAuditSummary {
  if (!isRecord(value) || value.version !== 1 || typeof value.digest !== 'string' || !DIGEST_RE.test(value.digest) ||
      value.statusScope !== 'snapshot-status-not-historical' || value.secretSafe !== true || !isRecord(value.counts) ||
      !Array.isArray(value.diagnostics) || value.diagnostics.length > 256 ||
      !Array.isArray(value.recentEvents) || !Array.isArray(value.chains)) return false;
  return Object.values(value.counts).every(count => safeCount(count));
}

function validNarrative(value: unknown): value is BehaviorNarrative {
  try {
    return verifyBehaviorNarrative(value);
  } catch { return false; }
}

interface ValidatedInput {
  plan: WorkflowStagePlan;
  taskState: TaskStateSnapshot;
  evidenceGraph: WorkflowStageFoldInput['evidenceGraph'];
  evidenceAudit: EvidenceGraphAuditSummary | null;
  behaviorNarrative: BehaviorNarrative | null;
  asOf: number;
}

function validateInput(input: WorkflowStageFoldInput, now: number): ValidatedInput | null {
  if (!input || typeof input !== 'object' || !validateWorkflowStagePlan(input.plan) ||
      !validTaskState(input.taskState) || !validateEvidenceGraphSnapshot(input.evidenceGraph)) return null;
  if (input.evidenceAudit != null && !validAudit(input.evidenceAudit)) return null;
  if (input.behaviorNarrative != null && !validNarrative(input.behaviorNarrative)) return null;
  for (const stage of input.plan.stages) {
    if (stage.entryCriteria.some(index => index >= input.taskState.criteria.length) ||
        stage.exitCriteria.some(index => index >= input.taskState.criteria.length) ||
        (stage.recoveryActions ?? []).some(action => action.criterionIndex !== undefined
          && action.criterionIndex >= input.taskState.criteria.length)) return null;
  }
  // An idle task can outlive its evidence. Its last mutation is not the observation clock.
  const asOf = input.asOf === undefined ? now : input.asOf;
  if (!Number.isFinite(asOf) || asOf < 0) return null;
  return {
    plan: input.plan,
    taskState: input.taskState,
    evidenceGraph: input.evidenceGraph,
    evidenceAudit: input.evidenceAudit ?? null,
    behaviorNarrative: input.behaviorNarrative ?? null,
    asOf,
  };
}

class DiagnosticCollector {
  private readonly rows: WorkflowStageDiagnostic[] = [];
  private readonly seen = new Set<string>();
  private readonly limit: number;
  private omitted = 0;
  constructor(limit: number) { this.limit = limit; }
  add(value: WorkflowStageDiagnostic): void {
    if (!DIAGNOSTIC_CODES.has(value.code)) return;
    const key = JSON.stringify(value);
    if (this.seen.has(key)) return;
    this.seen.add(key);
    if (this.rows.length >= this.limit) {
      this.rows.shift();
      this.omitted++;
    }
    this.rows.push(value);
  }
  result(): { diagnostics: WorkflowStageDiagnostic[]; omitted: number } {
    return { diagnostics: this.rows.map(row => ({ ...row })), omitted: this.omitted };
  }
}

interface StageResolutionContext extends StageEvidenceContext {
  index: number;
  previous: WorkflowStageSnapshotStage | null;
  dependencyStages: WorkflowStageSnapshotStage[];
  stageIndexById: Map<string, number>;
  planDrift: boolean;
  diagnostics: DiagnosticCollector;
}

function stageDigest(stage: Omit<WorkflowStageSnapshotStage, 'digest'>): string {
  return digest(stage);
}

function stageFingerprint(stage: Omit<WorkflowStageSnapshotStage, 'digest'>): string {
  return digest({
    status: stage.status,
    enteredAt: stage.enteredAt,
    verifiedAt: stage.verifiedAt,
    evidenceRefs: stage.evidenceRefs,
    evidenceOmitted: stage.evidenceOmitted,
    evidenceStatus: stage.evidenceStatus,
  });
}

function allowedTransition(previous: WorkflowStageStatus, next: WorkflowStageStatus): boolean {
  if (previous === next) return true;
  const allowed: Record<WorkflowStageStatus, WorkflowStageStatus[]> = {
    pending: ['ready', 'active', 'blocked', 'failed', 'skipped', 'stale', 'verified'],
    ready: ['active', 'blocked', 'failed', 'skipped', 'stale', 'verified'],
    active: ['verified', 'failed', 'blocked', 'stale'],
    blocked: ['ready', 'active', 'failed', 'stale', 'verified'],
    verified: ['failed', 'stale'],
    failed: ['stale'],
    skipped: ['stale'],
    stale: ['pending', 'ready', 'active', 'blocked', 'failed', 'verified', 'skipped'],
  };
  return allowed[previous].includes(next);
}

function resolveStage(context: StageResolutionContext): WorkflowStageSnapshotStage {
  const { stage, index, evidenceIndex, asOf, previous, transition, dependencyStages, planDrift, diagnostics } = context;
  const evidence = resolveStageEvidence(context);
  const checkpointRows = stage.requiredCheckpointIds.map(id => evidenceIndex.checkpoints.get(id) ?? null);
  const missingCheckpoints = checkpointRows.filter(row => row === null).length;
  const pendingCheckpoints = checkpointRows.filter(row => row?.status === 'pending').length;
  const failedCheckpoints = checkpointRows.filter(row => row?.status === 'fail' || row?.status === 'error').length;
  const violated = (i: number) => evidenceIndex.criteria.get(i)?.status === 'violated';
  const met = (i: number) => evidenceIndex.criteria.get(i)?.status === 'met';
  const entryViolated = stage.entryCriteria.some(violated);
  const entryMet = stage.entryCriteria.every(met);
  const exitViolated = stage.exitCriteria.some(violated);
  const exitMet = stage.exitCriteria.every(met);
  const dependenciesVerified = dependencyStages.every(row => row.status === 'verified');
  const dependencyFailed = dependencyStages.some(row => row.status === 'failed');
  const requiredSkip = stage.required && transition?.status === 'skipped';
  const failedTransition = transition?.status === 'failed' && evidence.refs.length > 0;
  const skippedTransition = !stage.required && transition?.status === 'skipped' &&
    typeof transition.reasonCode === 'string' && REASON_RE.test(transition.reasonCode) &&
    !exitViolated && failedCheckpoints === 0 && !dependencyFailed;
  let status: WorkflowStageStatus = 'pending';
  if (planDrift) status = 'stale';
  else if (exitViolated || failedCheckpoints > 0 || dependencyFailed || failedTransition) status = 'failed';
  else if (skippedTransition) status = 'skipped';
  else if (!requiredSkip && dependenciesVerified && entryMet && exitMet && missingCheckpoints === 0 &&
      pendingCheckpoints === 0 && failedCheckpoints === 0 && evidence.status === 'bound' &&
      evidence.missingKinds.length === 0) status = 'verified';
  else if (!dependenciesVerified || entryViolated || requiredSkip || missingCheckpoints > 0 ||
      (evidence.status !== 'bound' && (transition !== null || exitMet))) status = 'blocked';
  else if (transition?.status === 'active' && evidence.refs.length > 0 && dependenciesVerified && entryMet) status = 'active';
  else if (dependenciesVerified && entryMet) status = 'ready';
  if (missingCheckpoints > 0) diagnostics.add({ code: 'checkpoint-missing', stageIndex: index });
  if (pendingCheckpoints > 0) diagnostics.add({ code: 'checkpoint-pending', stageIndex: index });
  if (failedCheckpoints > 0) diagnostics.add({ code: 'checkpoint-failed', stageIndex: index });
  if (!entryMet) diagnostics.add({ code: 'entry-criteria-unmet', stageIndex: index });
  if (!exitMet) diagnostics.add({ code: 'exit-criteria-unmet', stageIndex: index });
  if (evidence.status !== 'bound') diagnostics.add({ code: `evidence-${evidence.status}` as WorkflowStageDiagnosticCode, stageIndex: index });
  for (const dependency of dependencyStages) {
    if (dependency.status !== 'verified') diagnostics.add({ code: 'dependency-not-verified', stageIndex: index, dependencyIndex: dependency.index });
    if (dependency.status === 'failed' || dependency.status === 'blocked' || dependency.status === 'stale') {
      diagnostics.add({ code: 'error-propagation', stageIndex: index, dependencyIndex: dependency.index });
    }
  }
  if (requiredSkip) diagnostics.add({ code: 'required-stage-skipped', stageIndex: index });
  if (transition?.status === 'failed' && evidence.refs.length === 0) diagnostics.add({ code: 'evidence-missing', stageIndex: index });
  // Verification is a property of the current fold, never a sticky host assertion.
  // Revoke before resolving children so they cannot inherit yesterday's proof.
  if (previous?.status === 'verified' && status !== 'verified' && status !== 'failed') status = 'stale';
  if (previous && !allowedTransition(previous.status, status)) {
    diagnostics.add({ code: 'invalid-transition', stageIndex: index });
    status = previous.status;
  }
  const firstSeenAt = previous?.firstSeenAt ?? asOf;
  const enteredAt = previous?.enteredAt ??
    ((status === 'active' || status === 'verified' || status === 'failed' || status === 'blocked') ? asOf : null);
  const verifiedAt = status === 'verified' ? previous?.verifiedAt ?? asOf : null;
  const baseWithoutDigest: Omit<WorkflowStageSnapshotStage, 'digest'> = {
    index,
    idDigest: textDigest(stage.id),
    kind: stage.kind,
    required: stage.required,
    titleLength: stage.title.length,
    titleDigest: textDigest(stage.title),
    dependsOn: stage.dependsOn.map(id => context.stageIndexById.get(id) ?? -1).filter(value => value >= 0).sort((a, b) => a - b),
    entryCriteria: [...stage.entryCriteria].sort((a, b) => a - b),
    exitCriteria: [...stage.exitCriteria].sort((a, b) => a - b),
    requiredCheckpointDigests: stage.requiredCheckpointIds.map(textDigest),
    requiredEvidenceKinds: [...stage.requiredEvidenceKinds].sort(compareText),
    status,
    firstSeenAt,
    enteredAt,
    verifiedAt,
    updatedAt: asOf,
    evidenceRefs: evidence.refs,
    evidenceOmitted: evidence.omitted,
    evidenceStatus: evidence.status,
    version: 1,
    supersedes: null,
  };
  const priorFingerprint = previous ? stageFingerprint(previous) : null;
  const nextFingerprint = stageFingerprint(baseWithoutDigest);
  if (previous && priorFingerprint === nextFingerprint) {
    baseWithoutDigest.version = previous.version;
    baseWithoutDigest.supersedes = previous.supersedes;
    baseWithoutDigest.firstSeenAt = previous.firstSeenAt;
  } else if (previous) {
    baseWithoutDigest.version = previous.version + 1;
    baseWithoutDigest.supersedes = previous.digest;
    baseWithoutDigest.firstSeenAt = previous.firstSeenAt;
  }
  return { ...baseWithoutDigest, digest: stageDigest(baseWithoutDigest) };
}

function topologicalStageOrder(plan: WorkflowStagePlan): number[] {
  const indexById = new Map(plan.stages.map((stage, index) => [stage.id, index]));
  const indegree = plan.stages.map(stage => stage.dependsOn.length);
  const dependents = plan.stages.map(() => [] as number[]);
  for (const [index, stage] of plan.stages.entries()) {
    for (const dependency of stage.dependsOn) dependents[indexById.get(dependency)!]!.push(index);
  }
  const ready = indegree.map((value, index) => value === 0 ? index : -1).filter(index => index >= 0);
  const order: number[] = [];
  while (ready.length > 0) {
    ready.sort((a, b) => a - b);
    const index = ready.shift()!;
    order.push(index);
    for (const dependent of dependents[index] ?? []) {
      indegree[dependent]!--;
      if (indegree[dependent] === 0) ready.push(dependent);
    }
  }
  return order;
}

function snapshotDigest(snapshot: Omit<WorkflowStageSnapshot, 'digest'>): string {
  return digest(snapshot);
}

function copySnapshot(snapshot: WorkflowStageSnapshot): WorkflowStageSnapshot {
  return structuredClone(snapshot);
}

function nullableDigest(value: string | null): string | null {
  return value === null ? null : textDigest(value);
}

export class WorkflowStageLedger implements WorkflowStageLedgerPort {
  private readonly limits: Required<WorkflowStageLimits>;
  private readonly now: () => number;
  private current: WorkflowStageSnapshot | null = null;
  private readonly transitions = new Map<string, WorkflowStageTransition>();
  private transitionCount = 0;
  private folds = 0;
  private inherited = 0;
  private revised = 0;
  private omittedDiagnostics = 0;

  constructor(options: { now?: () => number; limits?: WorkflowStageLimits } = {}) {
    this.now = typeof options.now === 'function' ? options.now : Date.now;
    this.limits = {
      maxStages: boundedLimit(options.limits?.maxStages, DEFAULT_LIMITS.maxStages, MAX_LIMITS.maxStages),
      maxEvidenceRefs: boundedLimit(options.limits?.maxEvidenceRefs, DEFAULT_LIMITS.maxEvidenceRefs, MAX_LIMITS.maxEvidenceRefs),
      maxDiagnostics: boundedLimit(options.limits?.maxDiagnostics, DEFAULT_LIMITS.maxDiagnostics, MAX_LIMITS.maxDiagnostics),
    };
  }

  recordTransition(transition: WorkflowStageTransition): boolean {
    try {
      if (!isRecord(transition) || !Object.keys(transition).every(key =>
        ['stageId', 'status', 'evidenceRefs', 'reasonCode', 'at'].includes(key)) ||
        typeof transition.stageId !== 'string' || !STAGE_ID_RE.test(transition.stageId) ||
        !['active', 'verified', 'failed', 'skipped'].includes(String(transition.status))) return false;
      if (transition.evidenceRefs !== undefined && !uniqueStrings(transition.evidenceRefs, MAX_EXPLICIT_EVIDENCE, NODE_ID_RE)) return false;
      if (transition.reasonCode !== undefined && (typeof transition.reasonCode !== 'string' || !REASON_RE.test(transition.reasonCode))) return false;
      if (transition.status === 'skipped' && transition.reasonCode === undefined) return false;
      if (transition.at !== undefined && (typeof transition.at !== 'number' || !Number.isFinite(transition.at) || transition.at < 0)) return false;
      const next: WorkflowStageTransition = {
        stageId: transition.stageId,
        status: transition.status,
        ...(transition.evidenceRefs !== undefined ? { evidenceRefs: [...transition.evidenceRefs] } : {}),
        ...(transition.reasonCode !== undefined ? { reasonCode: transition.reasonCode } : {}),
        ...(transition.at !== undefined ? { at: transition.at } : {}),
      };
      if (!this.transitions.has(transition.stageId) && this.transitions.size >= this.limits.maxStages) {
        const oldest = this.transitions.keys().next().value as string | undefined;
        if (oldest !== undefined) this.transitions.delete(oldest);
      }
      this.transitions.set(transition.stageId, next);
      this.transitionCount++;
      return true;
    } catch { return false; }
  }

  fold(input: WorkflowStageFoldInput): WorkflowStageSnapshot | null {
    try {
      const valid = validateInput(input, input?.asOf ?? this.now());
      if (!valid || valid.plan.stages.length > this.limits.maxStages) return null;
      const task = valid.taskState;
      const planDigest = digest(valid.plan);
      const sessionDigest = textDigest(task.sessionId);
      const surface = typeof task.surface === 'string' && task.surface.trim() !== '' ? task.surface.trim().slice(0, 256) : null;
      const surfaceDigest = nullableDigest(surface);
      const goalDigest = textDigest(task.goal);
      const bindingChanged = this.current !== null &&
        (this.current.sessionDigest !== sessionDigest || this.current.surfaceDigest !== surfaceDigest);
      const planDrift = this.current !== null &&
        (this.current.planDigest !== planDigest || this.current.goalDigest !== goalDigest || bindingChanged ||
         task.revision < this.current.taskRevision || valid.asOf < this.current.foldedAt);
      if (planDrift) {
        this.transitions.clear();
        this.transitionCount = 0;
        this.folds = 0;
        this.inherited = 0;
        this.revised = 0;
        this.omittedDiagnostics = 0;
      }
      const evidenceIndex = buildEvidenceIndex(valid.evidenceGraph, task);
      const stageIndexById = new Map(valid.plan.stages.map((stage, index) => [stage.id, index]));
      const previousById = new Map((!planDrift ? this.current?.stages ?? [] : []).map(stage => [stage.index, stage]));
      const diagnostics = new DiagnosticCollector(this.limits.maxDiagnostics);
      const resolved: WorkflowStageSnapshotStage[] = [];
      let inheritedNow = 0;
      let revisedNow = 0;
      for (const index of topologicalStageOrder(valid.plan)) {
        const stage = valid.plan.stages[index]!;
        const dependencyStages = stage.dependsOn.map(id => resolved[stageIndexById.get(id)!]!).filter(Boolean);
        const previous = previousById.get(index) ?? null;
        const transition = this.transitions.get(stage.id) ?? null;
        const next = resolveStage({
          stage, index, task, evidenceIndex, asOf: valid.asOf,
          maxEvidenceRefs: this.limits.maxEvidenceRefs, previous, transition,
          dependencyStages, stageIndexById, planDrift, diagnostics,
        });
        if (previous && next.version === previous.version) inheritedNow++;
        else if (previous) revisedNow++;
        resolved[index] = next;
      }
      const terminal = ['achieved', 'failed', 'aborted', 'blocked'].includes(task.phase) || task.finalStatus !== null;
      if (terminal) {
        for (const stage of resolved) {
          if (stage.required && stage.status !== 'verified') diagnostics.add({ code: 'stage-omitted', stageIndex: stage.index });
        }
        for (const terminalId of valid.plan.terminalStageIds) {
          const stage = resolved[stageIndexById.get(terminalId)!]!;
          if (stage.status !== 'verified') diagnostics.add({ code: 'unverified-terminal', stageIndex: stage.index });
        }
      }
      const referenced = new Set(resolved.flatMap(stage => stage.evidenceRefs.map(ref => ref.nodeId)));
      for (const node of valid.evidenceGraph.nodes) {
        if (!node.subject.startsWith('workflow-stage:')) continue;
        const match = /^workflow-stage:([0-9a-f]{64}):([0-9]+):/.exec(node.subject);
        const stageIndex = match ? Number(match[2]) : -1;
        if (!match || match[1] !== planDigest || stageIndex < 0 || stageIndex >= resolved.length || !referenced.has(node.id)) {
          diagnostics.add({ code: 'orphan-evidence', stageIndex: stageIndex >= 0 ? stageIndex : undefined, nodeId: node.id, digest: digest(node) });
        }
      }
      if (planDrift) diagnostics.add({ code: 'plan-drift' });
      const diagnosticResult = diagnostics.result();
      const count = (status: WorkflowStageStatus): number => resolved.filter(stage => stage.status === status).length;
      const terminalReady = resolved.every(stage => !stage.required || stage.status === 'verified') &&
        valid.plan.terminalStageIds.every(id => resolved[stageIndexById.get(id)!]!.status === 'verified');
      const summary: WorkflowStageSummary = {
        phase: task.phase,
        stepIndex: task.stepIndex,
        taskRevision: task.revision,
        total: resolved.length,
        required: resolved.filter(stage => stage.required).length,
        verified: count('verified'),
        active: count('active'),
        blocked: count('blocked'),
        failed: count('failed'),
        skipped: count('skipped'),
        stale: count('stale'),
        staleStageIndexes: resolved.filter(stage => stage.status === 'stale').map(stage => stage.index),
        readyStageIndexes: resolved.filter(stage => stage.status === 'ready').map(stage => stage.index),
        activeStageIndexes: resolved.filter(stage => stage.status === 'active').map(stage => stage.index),
        unmetRequiredStageIndexes: resolved.filter(stage => stage.required && stage.status !== 'verified').map(stage => stage.index),
        terminalReady,
        planDrift,
      };
      this.folds++;
      this.inherited += inheritedNow;
      this.revised += revisedNow;
      this.omittedDiagnostics += diagnosticResult.omitted;
      const stats: WorkflowStageStats = {
        total: resolved.length,
        required: summary.required,
        verified: summary.verified,
        active: summary.active,
        blocked: summary.blocked,
        failed: summary.failed,
        skipped: summary.skipped,
        stale: summary.stale,
        diagnostics: diagnosticResult.diagnostics.length,
        omittedDiagnostics: this.omittedDiagnostics,
        transitions: this.transitionCount,
        folds: this.folds,
        inherited: this.inherited,
        revised: this.revised,
      };
      const snapshot: WorkflowStageSnapshot = {
        version: 1,
        secretSafe: true,
        authority: 'observation-and-planning-only',
        planDigest,
        sessionDigest,
        surfaceDigest,
        goalDigest,
        goalLength: task.goal.length,
        taskRevision: task.revision,
        evidenceAuditDigest: valid.evidenceAudit?.digest ?? null,
        behaviorNarrativeDigest: valid.behaviorNarrative?.digest ?? null,
        foldedAt: valid.asOf,
        stages: resolved,
        summary,
        diagnostics: diagnosticResult.diagnostics,
        stats,
        digest: '',
      };
      const { digest: _digest, ...base } = snapshot;
      snapshot.digest = snapshotDigest(base);
      this.current = snapshot;
      return copySnapshot(snapshot);
    } catch { return null; }
  }

  snapshot(): WorkflowStageSnapshot | null {
    return this.current === null ? null : copySnapshot(this.current);
  }

  reset(): void {
    this.current = null;
    this.transitions.clear();
    this.transitionCount = 0;
    this.folds = 0;
    this.inherited = 0;
    this.revised = 0;
    this.omittedDiagnostics = 0;
  }
}

function validEvidenceRef(value: unknown): value is WorkflowStageEvidenceRef {
  return isRecord(value) && hasEvidenceRefFields(value) &&
    typeof value.nodeId === 'string' && NODE_ID_RE.test(value.nodeId) &&
    typeof value.nodeDigest === 'string' && DIGEST_RE.test(value.nodeDigest) &&
    EVIDENCE_KINDS.has(value.kind as EvidenceKind) && GRAPH_STATUSES.has(value.status as EvidenceStatus) &&
    (value.relation === null || ['supports', 'contradicts', 'invalidates', 'supersedes'].includes(String(value.relation))) &&
    typeof value.at === 'number' && Number.isFinite(value.at) && typeof value.expiredAsOf === 'boolean';
}

function validStage(value: unknown): value is WorkflowStageSnapshotStage {
  if (!isRecord(value) || !exactKeys(value, [
    'index', 'idDigest', 'kind', 'required', 'titleLength', 'titleDigest', 'dependsOn',
    'entryCriteria', 'exitCriteria', 'requiredCheckpointDigests', 'requiredEvidenceKinds',
    'status', 'firstSeenAt', 'enteredAt', 'verifiedAt', 'updatedAt', 'evidenceRefs',
    'evidenceOmitted', 'evidenceStatus', 'version', 'supersedes', 'digest',
  ])) return false;
  if (!safeCount(value.index) || typeof value.idDigest !== 'string' || !DIGEST_RE.test(value.idDigest) ||
      !STAGE_KINDS.has(value.kind as WorkflowStageKind) || typeof value.required !== 'boolean' ||
      !safeCount(value.titleLength) || typeof value.titleDigest !== 'string' || !DIGEST_RE.test(value.titleDigest) ||
      !Array.isArray(value.dependsOn) || value.dependsOn.length > MAX_DEPENDENCIES || !value.dependsOn.every(safeCount) ||
      new Set(value.dependsOn).size !== value.dependsOn.length || value.dependsOn.some(index => index === value.index) ||
      !Array.isArray(value.entryCriteria) || value.entryCriteria.length > MAX_CRITERIA || !value.entryCriteria.every(safeCount) ||
      !Array.isArray(value.exitCriteria) || value.exitCriteria.length > MAX_CRITERIA || !value.exitCriteria.every(safeCount) ||
      !Array.isArray(value.requiredCheckpointDigests) || value.requiredCheckpointDigests.length > MAX_CHECKPOINTS ||
      !value.requiredCheckpointDigests.every(item => typeof item === 'string' && DIGEST_RE.test(item)) ||
      !Array.isArray(value.requiredEvidenceKinds) || value.requiredEvidenceKinds.length > MAX_EVIDENCE_KINDS ||
      !value.requiredEvidenceKinds.every(item => EVIDENCE_KINDS.has(item as EvidenceKind)) ||
      !STAGE_STATUSES.has(value.status as WorkflowStageStatus) ||
      typeof value.firstSeenAt !== 'number' || !Number.isFinite(value.firstSeenAt) ||
      !(value.enteredAt === null || (typeof value.enteredAt === 'number' && Number.isFinite(value.enteredAt))) ||
      !(value.verifiedAt === null || (typeof value.verifiedAt === 'number' && Number.isFinite(value.verifiedAt))) ||
      typeof value.updatedAt !== 'number' || !Number.isFinite(value.updatedAt) ||
      !Array.isArray(value.evidenceRefs) || value.evidenceRefs.length > MAX_LIMITS.maxEvidenceRefs || !value.evidenceRefs.every(validEvidenceRef) ||
      !safeCount(value.evidenceOmitted) || !EVIDENCE_STATUSES.has(value.evidenceStatus as WorkflowEvidenceStatus) ||
      !safeCount(value.version) || value.version < 1 ||
      !(value.supersedes === null || (typeof value.supersedes === 'string' && DIGEST_RE.test(value.supersedes))) ||
      typeof value.digest !== 'string' || !DIGEST_RE.test(value.digest)) return false;
  const { digest: _digest, ...base } = value;
  return stageDigest(base as Omit<WorkflowStageSnapshotStage, 'digest'>) === value.digest;
}

function validDiagnostic(value: unknown): value is WorkflowStageDiagnostic {
  if (!isRecord(value) || !Object.keys(value).every(key =>
    ['code', 'stageIndex', 'dependencyIndex', 'nodeId', 'digest'].includes(key)) ||
    !DIAGNOSTIC_CODES.has(value.code as WorkflowStageDiagnosticCode)) return false;
  if (value.stageIndex !== undefined && !safeCount(value.stageIndex)) return false;
  if (value.dependencyIndex !== undefined && !safeCount(value.dependencyIndex)) return false;
  if (value.nodeId !== undefined && (typeof value.nodeId !== 'string' || !NODE_ID_RE.test(value.nodeId))) return false;
  if (value.digest !== undefined && (typeof value.digest !== 'string' || !DIGEST_RE.test(value.digest))) return false;
  return true;
}

function validSummary(value: unknown): value is WorkflowStageSummary {
  return isRecord(value) && exactKeys(value, [
    'phase', 'stepIndex', 'taskRevision', 'total', 'required', 'verified', 'active',
    'blocked', 'failed', 'skipped', 'stale', 'staleStageIndexes', 'readyStageIndexes', 'activeStageIndexes',
    'unmetRequiredStageIndexes', 'terminalReady', 'planDrift',
  ]) && ['planning', 'acting', 'verifying', 'blocked', 'achieved', 'failed', 'aborted'].includes(String(value.phase)) &&
    safeCount(value.stepIndex) && safeCount(value.taskRevision) && safeCount(value.total) &&
    safeCount(value.required) && safeCount(value.verified) && safeCount(value.active) &&
    safeCount(value.blocked) && safeCount(value.failed) && safeCount(value.skipped) && safeCount(value.stale) &&
    Array.isArray(value.staleStageIndexes) && value.staleStageIndexes.every(safeCount) &&
    Array.isArray(value.readyStageIndexes) && value.readyStageIndexes.every(safeCount) &&
    Array.isArray(value.activeStageIndexes) && value.activeStageIndexes.every(safeCount) &&
    Array.isArray(value.unmetRequiredStageIndexes) && value.unmetRequiredStageIndexes.every(safeCount) &&
    typeof value.terminalReady === 'boolean' && typeof value.planDrift === 'boolean';
}

function validStats(value: unknown): value is WorkflowStageStats {
  return isRecord(value) && exactKeys(value, [
    'total', 'required', 'verified', 'active', 'blocked', 'failed', 'skipped', 'stale',
    'diagnostics', 'omittedDiagnostics', 'transitions', 'folds', 'inherited', 'revised',
  ]) && Object.values(value).every(safeCount);
}

export function verifyWorkflowStageSnapshot(value: unknown): value is WorkflowStageSnapshot {
  try {
    if (!isRecord(value) || !exactKeys(value, [
      'version', 'secretSafe', 'authority', 'planDigest', 'sessionDigest', 'surfaceDigest',
      'goalDigest', 'goalLength', 'taskRevision', 'evidenceAuditDigest', 'behaviorNarrativeDigest',
      'foldedAt', 'stages', 'summary', 'diagnostics', 'stats', 'digest',
    ]) || value.version !== 1 || value.secretSafe !== true || value.authority !== 'observation-and-planning-only' ||
        typeof value.planDigest !== 'string' || !DIGEST_RE.test(value.planDigest) ||
        typeof value.sessionDigest !== 'string' || !DIGEST_RE.test(value.sessionDigest) ||
        !(value.surfaceDigest === null || (typeof value.surfaceDigest === 'string' && DIGEST_RE.test(value.surfaceDigest))) ||
        typeof value.goalDigest !== 'string' || !DIGEST_RE.test(value.goalDigest) || !safeCount(value.goalLength) ||
        !safeCount(value.taskRevision) ||
        !(value.evidenceAuditDigest === null || (typeof value.evidenceAuditDigest === 'string' && DIGEST_RE.test(value.evidenceAuditDigest))) ||
        !(value.behaviorNarrativeDigest === null || (typeof value.behaviorNarrativeDigest === 'string' && DIGEST_RE.test(value.behaviorNarrativeDigest))) ||
        typeof value.foldedAt !== 'number' || !Number.isFinite(value.foldedAt) ||
        !Array.isArray(value.stages) || value.stages.length > MAX_LIMITS.maxStages || !value.stages.every(validStage) ||
        !validSummary(value.summary) || !Array.isArray(value.diagnostics) ||
        value.diagnostics.length > MAX_LIMITS.maxDiagnostics || !value.diagnostics.every(validDiagnostic) ||
        !validStats(value.stats) || typeof value.digest !== 'string' || !DIGEST_RE.test(value.digest)) return false;
    const stages = value.stages as WorkflowStageSnapshotStage[];
    const summary = value.summary as WorkflowStageSummary;
    const stats = value.stats as WorkflowStageStats;
    const diagnostics = value.diagnostics as WorkflowStageDiagnostic[];
    for (const [index, stage] of stages.entries()) {
      if (stage.index !== index || stage.dependsOn.some(dependency => dependency >= stages.length) ||
          stage.updatedAt !== value.foldedAt || stage.firstSeenAt > stage.updatedAt ||
          (stage.status === 'verified') !== (stage.verifiedAt !== null)) return false;
      if (stage.status === 'verified' && (summary.planDrift || stage.verifiedAt! > stage.updatedAt ||
          stage.dependsOn.some(i => stages[i]!.status !== 'verified') ||
          stage.evidenceStatus !== 'bound' || stage.evidenceOmitted !== 0 || !stage.evidenceRefs.length ||
          stage.evidenceRefs.some(ref => ref.status !== 'active' || ref.expiredAsOf || ref.at > stage.updatedAt) ||
          stage.requiredEvidenceKinds.some(kind => !stage.evidenceRefs.some(ref => ref.kind === kind)))) return false;
    }
    const count = (status: WorkflowStageStatus): number => stages.filter(stage => stage.status === status).length;
    if (summary.total !== stages.length ||
        summary.required !== stages.filter(stage => stage.required).length ||
        summary.verified !== count('verified') || summary.active !== count('active') ||
        summary.blocked !== count('blocked') || summary.failed !== count('failed') ||
        summary.skipped !== count('skipped') || summary.stale !== count('stale') ||
        JSON.stringify(summary.staleStageIndexes) !== JSON.stringify(stages.filter(stage => stage.status === 'stale').map(stage => stage.index)) ||
        JSON.stringify(summary.readyStageIndexes) !== JSON.stringify(stages.filter(stage => stage.status === 'ready').map(stage => stage.index)) ||
        JSON.stringify(summary.activeStageIndexes) !== JSON.stringify(stages.filter(stage => stage.status === 'active').map(stage => stage.index)) ||
        JSON.stringify(summary.unmetRequiredStageIndexes) !== JSON.stringify(stages.filter(stage => stage.required && stage.status !== 'verified').map(stage => stage.index)) ||
        (summary.terminalReady && (summary.planDrift || !summary.verified || summary.unmetRequiredStageIndexes.length > 0)) ||
        summary.taskRevision !== value.taskRevision ||
        stats.total !== stages.length || stats.required !== summary.required ||
        stats.verified !== summary.verified || stats.active !== summary.active ||
        stats.blocked !== summary.blocked || stats.failed !== summary.failed ||
        stats.skipped !== summary.skipped || stats.stale !== summary.stale ||
        stats.diagnostics !== diagnostics.length) return false;
    const { digest: _digest, ...base } = value;
    return snapshotDigest(base as Omit<WorkflowStageSnapshot, 'digest'>) === value.digest;
  } catch { return false; }
}
