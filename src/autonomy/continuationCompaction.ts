// Evidence-Bound Continuation Compaction Integrity Gate.
// Deterministic, secret-safe audit of carrier folds; never executes actions or declares success.
import { isFiniteNumber as finite, safeCount } from '../dialects/numbers';
import { exactKeys, isRecord } from '../dialects/recordShape';
import { compareText } from '../dialects/textOrder';
import {
  validateEvidenceGraphSnapshot,
  type EvidenceGraphSnapshotData,
} from './evidenceGraphProjection';
import {
  verifyContinuationCarrierSnapshot,
  type ContinuationCarrier,
  type ContinuationCarrierKind,
  type ContinuationCarrierSnapshot,
} from './continuationCarriers';
import type {
  TaskStateCheckpoint,
  TaskStateConstraint,
  TaskStateCriterion,
  TaskStateSnapshot,
} from './taskState';
import { validateTaskStateSnapshot } from './taskStateSnapshot';
import { digestOf } from './runtimeActionIdentity';

export type ContinuationCompactionVerdict = 'pass' | 'warn' | 'fail';
export type ContinuationCompactionSeverity = 'warning' | 'critical';

export type ContinuationCompactionReasonCode =
  | 'invalid-input'
  | 'identity-mismatch'
  | 'revision-regression'
  | 'fold-sequence-mismatch'
  | 'clock-rollback'
  | 'unresolved-carrier-missing'
  | 'established-carrier-missing'
  | 'active-constraint-missing'
  | 'evidence-binding-lost'
  | 'evidence-ref-silently-dropped'
  | 'status-upgrade-without-evidence'
  | 'status-regression'
  | 'evidence-omission-increased'
  | 'capacity-omission'
  | 'live-tail-truncated'
  | 'duplicate-action-risk';

export interface ContinuationCompactionInput {
  before: ContinuationCarrierSnapshot | null;
  after: ContinuationCarrierSnapshot;
  taskState: TaskStateSnapshot;
  evidenceGraph: EvidenceGraphSnapshotData;
  asOf?: number;
}

export interface ContinuationCompactionDiagnostic {
  code: ContinuationCompactionReasonCode;
  severity: ContinuationCompactionSeverity;
  carrierId: string | null;
  carrierKind: ContinuationCarrierKind | null;
  beforeDigest: string | null;
  afterDigest: string | null;
  evidenceNodeId: string | null;
  count: number | null;
}

export interface ContinuationCompactionSummary {
  checks: number;
  warnings: number;
  critical: number;
  retainedCarriers: number;
  missingCarriers: number;
  upgradedStatuses: number;
  droppedEvidenceRefs: number;
  duplicateActionRisks: number;
  capacityEvictions: number;
}

export interface ContinuationCompactionSnapshot {
  version: 1;
  secretSafe: true;
  authority: 'observation-and-planning-only';
  sessionDigest: string;
  surfaceDigest: string | null;
  goalDigest: string;
  taskRevision: number;
  foldBefore: number | null;
  foldAfter: number;
  auditedAt: number;
  baseline: boolean;
  verdict: ContinuationCompactionVerdict;
  diagnostics: ContinuationCompactionDiagnostic[];
  summary: ContinuationCompactionSummary;
  digest: string;
}

export interface ContinuationCompactionGatePort {
  audit(input: ContinuationCompactionInput): ContinuationCompactionSnapshot;
  snapshot(): ContinuationCompactionSnapshot | null;
  reset(): void;
}

const DIGEST_RE = /^[0-9a-f]{64}$/;
const NODE_ID_RE = /^ev:[1-9]\d*$/;
const MAX_DIAGNOSTICS = 4_096;
const CRITICAL_CODES = new Set<ContinuationCompactionReasonCode>([
  'invalid-input',
  'identity-mismatch',
  'revision-regression',
  'fold-sequence-mismatch',
  'clock-rollback',
  'unresolved-carrier-missing',
  'established-carrier-missing',
  'active-constraint-missing',
  'evidence-binding-lost',
  'evidence-ref-silently-dropped',
  'status-upgrade-without-evidence',
]);
const WARNING_CODES = new Set<ContinuationCompactionReasonCode>([
  'status-regression',
  'evidence-omission-increased',
  'capacity-omission',
  'live-tail-truncated',
  'duplicate-action-risk',
]);
const CARRIER_KINDS = new Set<ContinuationCarrierKind>(['criterion', 'constraint', 'fact', 'action', 'checkpoint']);
const EXPLAINED_EVIDENCE_STATUSES = new Set(['stale', 'invalidated', 'superseded', 'expired', 'conflicted']);

function nullableDigest(value: unknown): value is string | null {
  return value === null || (typeof value === 'string' && DIGEST_RE.test(value));
}

function normalizeSession(value: string): string {
  return value.trim().slice(0, 128) || '_anon';
}

function normalizeSurface(value: string | null): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value.trim().slice(0, 256) : null;
}

function copySnapshot(value: ContinuationCompactionSnapshot): ContinuationCompactionSnapshot {
  return structuredClone(value);
}

function compareDiagnostics(a: ContinuationCompactionDiagnostic, b: ContinuationCompactionDiagnostic): number {
  return compareText(a.code, b.code) || compareText(a.carrierId ?? '', b.carrierId ?? '') ||
    compareText(a.evidenceNodeId ?? '', b.evidenceNodeId ?? '') ||
    (a.count ?? -1) - (b.count ?? -1) || compareText(a.beforeDigest ?? '', b.beforeDigest ?? '') ||
    compareText(a.afterDigest ?? '', b.afterDigest ?? '');
}

function snapshotDigest(value: Omit<ContinuationCompactionSnapshot, 'digest'>): string {
  return digestOf(value);
}

function finalizeSnapshot(value: Omit<ContinuationCompactionSnapshot, 'digest'>): ContinuationCompactionSnapshot {
  return { ...value, digest: snapshotDigest(value) };
}

function validInputShape(value: unknown): value is Record<string, unknown> {
  if (!isRecord(value)) return false;
  const keys = Object.keys(value);
  const allowed = new Set(['before', 'after', 'taskState', 'evidenceGraph', 'asOf']);
  return keys.every(key => allowed.has(key)) && keys.includes('before') && keys.includes('after') &&
    keys.includes('taskState') && keys.includes('evidenceGraph') &&
    (value.asOf === undefined || finite(value.asOf));
}

function invalidSnapshot(input: unknown, requestedAsOf?: number): ContinuationCompactionSnapshot {
  const record = isRecord(input) ? input : {};
  const task = isRecord(record.taskState) ? record.taskState : {};
  const after = isRecord(record.after) ? record.after : {};
  const stats = isRecord(after.stats) ? after.stats : {};
  const session = typeof task.sessionId === 'string' ? normalizeSession(task.sessionId) : '_invalid';
  const surface = typeof task.surface === 'string' ? normalizeSurface(task.surface) : null;
  const goal = typeof task.goal === 'string' ? task.goal : '';
  const auditedAt = finite(requestedAsOf) ? requestedAsOf : finite(after.foldedAt) ? after.foldedAt : 0;
  const diagnostic: ContinuationCompactionDiagnostic = {
    code: 'invalid-input', severity: 'critical', carrierId: null, carrierKind: null,
    beforeDigest: null, afterDigest: null, evidenceNodeId: null, count: null,
  };
  return finalizeSnapshot({
    version: 1,
    secretSafe: true,
    authority: 'observation-and-planning-only',
    sessionDigest: digestOf(session),
    surfaceDigest: surface === null ? null : digestOf(surface),
    goalDigest: digestOf(goal),
    taskRevision: safeCount(task.revision) ? task.revision : 0,
    foldBefore: null,
    foldAfter: safeCount(stats.folds) ? stats.folds : 0,
    auditedAt,
    baseline: true,
    verdict: 'fail',
    diagnostics: [diagnostic],
    summary: {
      checks: 0, warnings: 0, critical: 1, retainedCarriers: 0, missingCarriers: 0,
      upgradedStatuses: 0, droppedEvidenceRefs: 0, duplicateActionRisks: 0, capacityEvictions: 0,
    },
  });
}

function addDiagnostic(
  diagnostics: ContinuationCompactionDiagnostic[],
  code: ContinuationCompactionReasonCode,
  carrier: ContinuationCarrier | null = null,
  evidenceNodeId: string | null = null,
  count: number | null = null,
  beforeDigest: string | null = carrier?.digest ?? null,
  afterDigest: string | null = carrier?.digest ?? null,
): void {
  if (diagnostics.length >= MAX_DIAGNOSTICS) return;
  diagnostics.push({
    code,
    severity: CRITICAL_CODES.has(code) ? 'critical' : 'warning',
    carrierId: carrier?.id ?? null,
    carrierKind: carrier?.kind ?? null,
    beforeDigest,
    afterDigest,
    evidenceNodeId,
    count,
  });
}

function isUnresolved(carrier: ContinuationCarrier): boolean {
  return (carrier.kind === 'criterion' && (carrier.status === 'unverified' || carrier.status === 'violated')) ||
    (carrier.kind === 'checkpoint' && (carrier.status === 'pending' || carrier.status === 'error'));
}

function isEstablished(carrier: ContinuationCarrier): boolean {
  return (carrier.kind === 'criterion' && carrier.status === 'met') ||
    (carrier.kind === 'checkpoint' && carrier.status === 'pass') ||
    (carrier.kind === 'fact' && carrier.status === 'active');
}

function hasFreshSupport(carrier: ContinuationCarrier): boolean {
  return carrier.evidenceRefs.some(ref => ref.status === 'active' && !ref.expiredAsOf &&
    ref.relation !== 'contradicts' && ref.relation !== 'invalidates' && ref.relation !== 'supersedes');
}

function taskCriterionMap(task: TaskStateSnapshot): Map<number, TaskStateCriterion> {
  return new Map(task.criteria.map(row => [row.index, row]));
}

function taskCheckpointMap(task: TaskStateSnapshot): Map<string, TaskStateCheckpoint> {
  return new Map(task.checkpoints.map(row => [row.id, row]));
}

function taskConstraintMap(task: TaskStateSnapshot): Map<string, TaskStateConstraint> {
  return new Map(task.constraints.map(row => [row.id, row]));
}

export function auditContinuationCompaction(input: unknown): ContinuationCompactionSnapshot {
  const requestedAsOf = isRecord(input) && finite(input.asOf) ? input.asOf : undefined;
  if (!validInputShape(input)) return invalidSnapshot(input, requestedAsOf);
  const after = input.after;
  const before = input.before;
  const task = validateTaskStateSnapshot(input.taskState);
  if (!verifyContinuationCarrierSnapshot(after) || (before !== null && !verifyContinuationCarrierSnapshot(before)) ||
      task === null || !validateEvidenceGraphSnapshot(input.evidenceGraph)) {
    return invalidSnapshot(input, requestedAsOf);
  }
  const asOf = requestedAsOf ?? after.foldedAt;
  const session = normalizeSession(task.sessionId);
  const surface = normalizeSurface(task.surface);
  const sessionDigest = digestOf(session);
  const surfaceDigest = surface === null ? null : digestOf(surface);
  const goalDigest = digestOf(task.goal);
  const diagnostics: ContinuationCompactionDiagnostic[] = [];
  let checks = 0;

  checks++;
  if (after.sessionDigest !== sessionDigest || after.surfaceDigest !== surfaceDigest || after.goalDigest !== goalDigest ||
      after.taskRevision !== task.revision || (before !== null &&
        (before.sessionDigest !== sessionDigest || before.surfaceDigest !== surfaceDigest || before.goalDigest !== goalDigest))) {
    addDiagnostic(diagnostics, 'identity-mismatch');
  }
  if (before !== null && after.taskRevision < before.taskRevision) {
    checks++;
    addDiagnostic(diagnostics, 'revision-regression');
  }
  if (before !== null && after.stats.folds !== before.stats.folds + 1) {
    checks++;
    addDiagnostic(diagnostics, 'fold-sequence-mismatch');
  }
  if ((before !== null && after.foldedAt < before.foldedAt) || asOf < after.foldedAt) {
    checks++;
    addDiagnostic(diagnostics, 'clock-rollback');
  }
  if (diagnostics.some(row => row.severity === 'critical')) {
    diagnostics.sort(compareDiagnostics);
    return finalizeSnapshot({
      version: 1, secretSafe: true, authority: 'observation-and-planning-only',
      sessionDigest, surfaceDigest, goalDigest, taskRevision: task.revision,
      foldBefore: before?.stats.folds ?? null, foldAfter: after.stats.folds, auditedAt: asOf,
      baseline: before === null, verdict: 'fail', diagnostics,
      summary: {
        checks, warnings: 0, critical: diagnostics.length, retainedCarriers: 0, missingCarriers: 0,
        upgradedStatuses: 0, droppedEvidenceRefs: 0, duplicateActionRisks: 0, capacityEvictions: 0,
      },
    });
  }
  if (before === null) {
    return finalizeSnapshot({
      version: 1, secretSafe: true, authority: 'observation-and-planning-only',
      sessionDigest, surfaceDigest, goalDigest, taskRevision: task.revision,
      foldBefore: null, foldAfter: after.stats.folds, auditedAt: asOf,
      baseline: true, verdict: 'pass', diagnostics: [],
      summary: {
        checks, warnings: 0, critical: 0, retainedCarriers: 0, missingCarriers: 0,
        upgradedStatuses: 0, droppedEvidenceRefs: 0, duplicateActionRisks: 0, capacityEvictions: 0,
      },
    });
  }

  const afterMap = new Map(after.carriers.map(carrier => [carrier.id, carrier]));
  const criteria = taskCriterionMap(task);
  const checkpoints = taskCheckpointMap(task);
  const constraints = taskConstraintMap(task);
  const missing = new Set<string>();
  let retainedCarriers = 0;
  let upgradedStatuses = 0;
  let droppedEvidenceRefs = 0;

  for (const prior of before.carriers) {
    if (prior.lifecycle !== 'active') continue;
    checks++;
    const current = afterMap.get(prior.id) ?? null;
    if (current !== null && current.lifecycle === 'active') retainedCarriers++;
    const absent = current === null || current.lifecycle !== 'active';
    if (absent) {
      if (isUnresolved(prior)) {
        addDiagnostic(diagnostics, 'unresolved-carrier-missing', prior, null, null, prior.digest, null);
        missing.add(prior.id);
      } else if (isEstablished(prior)) {
        addDiagnostic(diagnostics, 'established-carrier-missing', prior, null, null, prior.digest, null);
        missing.add(prior.id);
      }
    }
    if (prior.kind === 'constraint' && prior.status === 'active') {
      const taskConstraint = constraints.get(prior.id);
      if (taskConstraint?.status === 'active' &&
          (current === null || current.lifecycle !== 'active' || current.status !== 'active')) {
        addDiagnostic(diagnostics, 'active-constraint-missing', prior, null, null, prior.digest, current?.digest ?? null);
        missing.add(prior.id);
      }
    }
    if (current === null) continue;

    checks++;
    if (prior.evidenceStatus === 'bound' && current.evidenceStatus === 'missing' &&
        current.invalidatedBy.length === 0 &&
        !current.evidenceRefs.some(ref => ref.relation === 'supersedes' || ref.relation === 'invalidates')) {
      addDiagnostic(diagnostics, 'evidence-binding-lost', prior, null, null, prior.digest, current.digest);
    }
    const beforeRefs = new Set(prior.evidenceRefs.map(ref => ref.nodeId));
    const afterRefs = new Set(current.evidenceRefs.map(ref => ref.nodeId));
    const dropped = [...beforeRefs].filter(nodeId => !afterRefs.has(nodeId));
    droppedEvidenceRefs += dropped.length;
    if (dropped.length > 0 && current.evidenceOmitted <= prior.evidenceOmitted &&
        !EXPLAINED_EVIDENCE_STATUSES.has(current.evidenceStatus)) {
      addDiagnostic(diagnostics, 'evidence-ref-silently-dropped', prior, dropped[0] ?? null, dropped.length, prior.digest, current.digest);
    }
    if (current.evidenceOmitted > prior.evidenceOmitted) {
      addDiagnostic(diagnostics, 'evidence-omission-increased', prior, null,
        current.evidenceOmitted - prior.evidenceOmitted, prior.digest, current.digest);
    }

    checks++;
    if (prior.kind === 'criterion' && prior.status === 'unverified' && current.status === 'met') {
      upgradedStatuses++;
      const index = Number(prior.id.slice('criterion:'.length));
      if (criteria.get(index)?.status !== 'met' || !hasFreshSupport(current)) {
        addDiagnostic(diagnostics, 'status-upgrade-without-evidence', prior, null, null, prior.digest, current.digest);
      }
    } else if (prior.kind === 'checkpoint' && prior.status === 'pending' && current.status === 'pass') {
      upgradedStatuses++;
      if (checkpoints.get(prior.id)?.status !== 'pass' || !hasFreshSupport(current)) {
        addDiagnostic(diagnostics, 'status-upgrade-without-evidence', prior, null, null, prior.digest, current.digest);
      }
    }
    if ((prior.kind === 'criterion' && prior.status === 'met' &&
         (current.status === 'unverified' || current.status === 'violated')) ||
        (prior.kind === 'checkpoint' && prior.status === 'pass' &&
         (current.status === 'pending' || current.status === 'error'))) {
      addDiagnostic(diagnostics, 'status-regression', prior, null, null, prior.digest, current.digest);
    }
  }

  const actionGroups = new Map<string, { count: number; digest: string | null }>();
  for (const action of after.liveTail.actions) {
    const key = `${action.kind}\u0000${action.targetDigest}`;
    const group = actionGroups.get(key) ?? { count: 0, digest: null };
    group.count++;
    actionGroups.set(key, group);
  }
  let duplicateActionRisks = 0;
  for (const group of actionGroups.values()) {
    checks++;
    if (group.count > 1) {
      duplicateActionRisks++;
      addDiagnostic(diagnostics, 'duplicate-action-risk', null, null, group.count, null, group.digest);
    }
  }

  checks++;
  const capacityEvictions = Math.max(0, after.stats.evictedCarriers - before.stats.evictedCarriers);
  const omittedDelta = Math.max(0, after.stats.omitted - before.stats.omitted);
  const liveTailDelta = Math.max(0, after.liveTail.omitted - before.liveTail.omitted);
  if (capacityEvictions + omittedDelta + liveTailDelta > 0) {
    addDiagnostic(diagnostics, 'capacity-omission', null, null, capacityEvictions + omittedDelta + liveTailDelta);
  }
  if (!before.liveTail.truncated && after.liveTail.truncated) {
    checks++;
    addDiagnostic(diagnostics, 'live-tail-truncated', null, null, after.liveTail.omitted);
  }

  diagnostics.sort(compareDiagnostics);
  const warnings = diagnostics.filter(row => row.severity === 'warning').length;
  const critical = diagnostics.filter(row => row.severity === 'critical').length;
  return finalizeSnapshot({
    version: 1, secretSafe: true, authority: 'observation-and-planning-only',
    sessionDigest, surfaceDigest, goalDigest, taskRevision: task.revision,
    foldBefore: before.stats.folds, foldAfter: after.stats.folds, auditedAt: asOf,
    baseline: false,
    verdict: critical > 0 ? 'fail' : warnings > 0 ? 'warn' : 'pass',
    diagnostics,
    summary: {
      checks, warnings, critical, retainedCarriers, missingCarriers: missing.size,
      upgradedStatuses, droppedEvidenceRefs, duplicateActionRisks, capacityEvictions,
    },
  });
}

export class ContinuationCompactionGate implements ContinuationCompactionGatePort {
  private current: ContinuationCompactionSnapshot | null = null;

  audit(input: ContinuationCompactionInput): ContinuationCompactionSnapshot {
    const snapshot = auditContinuationCompaction(input);
    this.current = snapshot;
    return copySnapshot(snapshot);
  }

  snapshot(): ContinuationCompactionSnapshot | null {
    return this.current === null ? null : copySnapshot(this.current);
  }

  reset(): void {
    this.current = null;
  }
}

function validDiagnostic(value: unknown): value is ContinuationCompactionDiagnostic {
  if (!isRecord(value) || !exactKeys(value, [
    'code', 'severity', 'carrierId', 'carrierKind', 'beforeDigest', 'afterDigest', 'evidenceNodeId', 'count',
  ]) || !CRITICAL_CODES.has(value.code as ContinuationCompactionReasonCode) &&
      !WARNING_CODES.has(value.code as ContinuationCompactionReasonCode)) return false;
  const code = value.code as ContinuationCompactionReasonCode;
  const expectedSeverity = CRITICAL_CODES.has(code) ? 'critical' : 'warning';
  return value.severity === expectedSeverity &&
    (value.carrierId === null || (typeof value.carrierId === 'string' && value.carrierId.length <= 256)) &&
    (value.carrierKind === null || CARRIER_KINDS.has(value.carrierKind as ContinuationCarrierKind)) &&
    nullableDigest(value.beforeDigest) && nullableDigest(value.afterDigest) &&
    (value.evidenceNodeId === null || (typeof value.evidenceNodeId === 'string' && NODE_ID_RE.test(value.evidenceNodeId))) &&
    (value.count === null || safeCount(value.count));
}

function validSummary(value: unknown): value is ContinuationCompactionSummary {
  return isRecord(value) && Object.keys(value).length === 9 &&
    ['checks', 'warnings', 'critical', 'retainedCarriers', 'missingCarriers', 'upgradedStatuses',
      'droppedEvidenceRefs', 'duplicateActionRisks', 'capacityEvictions'].every(key => safeCount(value[key]));
}

export function verifyContinuationCompactionSnapshot(value: unknown): value is ContinuationCompactionSnapshot {
  try {
    if (!isRecord(value) || Object.keys(value).length !== 15 || value.version !== 1 || value.secretSafe !== true ||
        value.authority !== 'observation-and-planning-only' || typeof value.sessionDigest !== 'string' ||
        !DIGEST_RE.test(value.sessionDigest) || !nullableDigest(value.surfaceDigest) ||
        typeof value.goalDigest !== 'string' || !DIGEST_RE.test(value.goalDigest) ||
        !safeCount(value.taskRevision) || !(value.foldBefore === null || safeCount(value.foldBefore)) ||
        !safeCount(value.foldAfter) || !finite(value.auditedAt) || typeof value.baseline !== 'boolean' ||
        value.baseline !== (value.foldBefore === null) || !['pass', 'warn', 'fail'].includes(String(value.verdict)) ||
        !Array.isArray(value.diagnostics) || value.diagnostics.length > MAX_DIAGNOSTICS ||
        !value.diagnostics.every(validDiagnostic) || !validSummary(value.summary) ||
        typeof value.digest !== 'string' || !DIGEST_RE.test(value.digest)) return false;
    const warnings = value.diagnostics.filter(row => row.severity === 'warning').length;
    const critical = value.diagnostics.filter(row => row.severity === 'critical').length;
    if (value.summary.warnings !== warnings || value.summary.critical !== critical ||
        value.verdict !== (critical > 0 ? 'fail' : warnings > 0 ? 'warn' : 'pass')) return false;
    const { digest: _digest, ...base } = value;
    return snapshotDigest(base as Omit<ContinuationCompactionSnapshot, 'digest'>) === value.digest;
  } catch {
    return false;
  }
}
