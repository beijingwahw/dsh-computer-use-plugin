// Evidence-Bound Claim Support Gate: deterministic claim-level evidence audit.
// Observation/planning only; never creates evidence, executes actions, or declares success.
import { isFiniteNumber as finite, safeCount } from '../dialects/numbers';
import { exactKeys, isRecord } from '../dialects/recordShape';
import { compareText } from '../dialects/textOrder';
import { hasEvidenceRefFields } from '../evidenceFields';
import type { GoalSpec } from './goalState';
import type { TaskCriterionStatus, TaskStateSnapshot } from './taskState';
import { validateTaskStateSnapshot } from './taskStateSnapshot';
import type { EvidenceNode, EvidenceStatus } from '../evidenceGraph';
import {
  projectEvidenceRef,
  validateEvidenceGraphSnapshot,
  type EvidenceGraphSnapshotData,
  type EvidenceRefProjection,
} from './evidenceGraphProjection';
import { digestOf } from './runtimeActionIdentity';

export type ClaimSupportVerdict = 'pass' | 'warn' | 'fail';
export type ClaimSupportSeverity = 'info' | 'warning' | 'critical';

export type ClaimSupportReasonCode =
  | 'invalid-input'
  | 'criterion-spec-mismatch'
  | 'criterion-node-missing'
  | 'criterion-node-mismatch'
  | 'criterion-node-inactive'
  | 'criterion-node-expired'
  | 'criterion-node-future'
  | 'support-missing'
  | 'support-inactive'
  | 'support-expired'
  | 'support-future'
  | 'support-cross-session'
  | 'support-cross-surface'
  | 'support-non-observable'
  | 'evidence-ref-missing'
  | 'evidence-ref-invalid'
  | 'unresolved-contradiction'
  | 'resolved-contradiction'
  | 'criterion-not-met'
  | 'capacity-omission';

export interface ClaimSupportInput {
  taskState: TaskStateSnapshot;
  evidenceGraph: EvidenceGraphSnapshotData;
  spec: GoalSpec;
  asOf?: number;
}

export interface ClaimSupportCriterion {
  index: number;
  taskStatus: TaskCriterionStatus;
  criterionNodeId: string | null;
  criterionNodeDigest: string | null;
  criterionNodeStatus: EvidenceStatus | null;
  supportRefs: EvidenceRefProjection[];
  contradictionRefs: EvidenceRefProjection[];
  explicitRefs: number;
  nonNodeRefs: number;
  reasonCodes: ClaimSupportReasonCode[];
}

export interface ClaimSupportDiagnostic {
  code: ClaimSupportReasonCode;
  severity: ClaimSupportSeverity;
  criterionIndex: number | null;
  nodeId: string | null;
  count: number | null;
}

export interface ClaimSupportSummary {
  criteria: number;
  met: number;
  supported: number;
  unsupported: number;
  contradicted: number;
  supportRefs: number;
  contradictionRefs: number;
  nonNodeRefs: number;
  warnings: number;
  critical: number;
  omitted: number;
}

export interface ClaimSupportSnapshot {
  version: 1;
  secretSafe: true;
  authority: 'evidence-support-only';
  sessionDigest: string;
  surfaceDigest: string | null;
  goalDigest: string;
  taskRevision: number;
  evaluatedAt: number;
  verdict: ClaimSupportVerdict;
  criteria: ClaimSupportCriterion[];
  diagnostics: ClaimSupportDiagnostic[];
  summary: ClaimSupportSummary;
  digest: string;
}

export interface ClaimSupportGatePort {
  evaluate(input: ClaimSupportInput): ClaimSupportSnapshot;
  snapshot(): ClaimSupportSnapshot | null;
  reset(): void;
}

const DIGEST_RE = /^[0-9a-f]{64}$/;
const NODE_ID_RE = /^ev:[1-9]\d*$/;
const MAX_CRITERIA = 256;
const MAX_REFS_PER_CRITERION = 64;
const MAX_DIAGNOSTICS = 256;
const OBSERVABLE_KINDS = new Set([
  'observation', 'element', 'text', 'action', 'outcome', 'fact',
  'final-state', 'recovery', 'input-hold-recovery',
]);
const OBSERVABLE_SOURCES = new Set([
  'vlm', 'ocr', 'uia', 'local', 'pixel', 'audio', 'remote', 'system',
  'user', 'final-state', 'perception', 'verifier',
]);
const CRITICAL_CODES = new Set<ClaimSupportReasonCode>([
  'invalid-input',
  'criterion-spec-mismatch',
  'criterion-node-missing',
  'criterion-node-mismatch',
  'criterion-node-inactive',
  'criterion-node-expired',
  'criterion-node-future',
  'support-missing',
  'evidence-ref-missing',
  'unresolved-contradiction',
]);
const WARNING_CODES = new Set<ClaimSupportReasonCode>([
  'support-inactive',
  'support-expired',
  'support-future',
  'support-cross-session',
  'support-cross-surface',
  'support-non-observable',
  'evidence-ref-invalid',
  'capacity-omission',
]);
const INFO_CODES = new Set<ClaimSupportReasonCode>([
  'resolved-contradiction',
  'criterion-not-met',
]);

function nullableDigest(value: unknown): value is string | null {
  return value === null || (typeof value === 'string' && DIGEST_RE.test(value));
}

function normalizeSession(value: string): string {
  return value.trim().slice(0, 128) || '_anon';
}

function normalizeSurface(value: string | null): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value.trim().slice(0, 256) : null;
}

function surfaceKey(value: string | null): string {
  return value ?? 'main';
}

function copySnapshot(value: ClaimSupportSnapshot): ClaimSupportSnapshot {
  return structuredClone(value);
}

function snapshotDigest(value: Omit<ClaimSupportSnapshot, 'digest'>): string {
  return digestOf(value);
}

function finalizeSnapshot(value: Omit<ClaimSupportSnapshot, 'digest'>): ClaimSupportSnapshot {
  return { ...value, digest: snapshotDigest(value) };
}

function validSpec(value: unknown): value is GoalSpec {
  if (!isRecord(value) || typeof value.goal !== 'string' || value.goal.trim() === '' || value.goal.length > 2_000 ||
      !Array.isArray(value.successCriteria) || value.successCriteria.length < 1 || value.successCriteria.length > MAX_CRITERIA) return false;
  return value.successCriteria.every(item => typeof item === 'string' && item.trim() !== '' && item.length <= 2_000);
}

function validInputShape(value: unknown): value is Record<string, unknown> {
  if (!isRecord(value)) return false;
  const allowed = new Set(['taskState', 'evidenceGraph', 'spec', 'asOf']);
  const keys = Object.keys(value);
  return keys.every(key => allowed.has(key)) && keys.includes('taskState') && keys.includes('evidenceGraph') &&
    keys.includes('spec') && (value.asOf === undefined || finite(value.asOf));
}

function severityOf(code: ClaimSupportReasonCode): ClaimSupportSeverity {
  if (CRITICAL_CODES.has(code)) return 'critical';
  if (WARNING_CODES.has(code)) return 'warning';
  if (INFO_CODES.has(code)) return 'info';
  return 'critical';
}

function addDiagnostic(
  diagnostics: ClaimSupportDiagnostic[],
  code: ClaimSupportReasonCode,
  criterionIndex: number | null = null,
  nodeId: string | null = null,
  count: number | null = null,
): void {
  if (diagnostics.length >= MAX_DIAGNOSTICS) return;
  diagnostics.push({ code, severity: severityOf(code), criterionIndex, nodeId, count });
}

function compareDiagnostics(a: ClaimSupportDiagnostic, b: ClaimSupportDiagnostic): number {
  return compareText(a.code, b.code) || (a.criterionIndex ?? -1) - (b.criterionIndex ?? -1) ||
    compareText(a.nodeId ?? '', b.nodeId ?? '') || (a.count ?? -1) - (b.count ?? -1);
}

function compareRefs(a: EvidenceRefProjection, b: EvidenceRefProjection): number {
  return compareText(a.nodeId, b.nodeId) || compareText(a.relation ?? '', b.relation ?? '') || a.at - b.at;
}

function uniqueRefs(refs: EvidenceRefProjection[]): EvidenceRefProjection[] {
  const map = new Map<string, EvidenceRefProjection>();
  for (const ref of refs) map.set(`${ref.nodeId}\u0000${ref.relation ?? ''}`, ref);
  return [...map.values()].sort(compareRefs);
}

function invalidSnapshot(input: unknown, requestedAsOf?: number): ClaimSupportSnapshot {
  const record = isRecord(input) ? input : {};
  const task = isRecord(record.taskState) ? record.taskState : {};
  const session = typeof task.sessionId === 'string' ? normalizeSession(task.sessionId) : '_invalid';
  const surface = typeof task.surface === 'string' ? normalizeSurface(task.surface) : null;
  const goal = typeof task.goal === 'string' ? task.goal : '';
  const diagnostic: ClaimSupportDiagnostic = {
    code: 'invalid-input', severity: 'critical', criterionIndex: null, nodeId: null, count: null,
  };
  return finalizeSnapshot({
    version: 1,
    secretSafe: true,
    authority: 'evidence-support-only',
    sessionDigest: digestOf(session),
    surfaceDigest: surface === null ? null : digestOf(surface),
    goalDigest: digestOf(goal),
    taskRevision: safeCount(task.revision) ? task.revision : 0,
    evaluatedAt: finite(requestedAsOf) ? requestedAsOf : finite(task.updatedAt) ? task.updatedAt : 0,
    verdict: 'fail',
    criteria: [],
    diagnostics: [diagnostic],
    summary: {
      criteria: 0, met: 0, supported: 0, unsupported: 0, contradicted: 0,
      supportRefs: 0, contradictionRefs: 0, nonNodeRefs: 0, warnings: 0, critical: 1, omitted: 0,
    },
  });
}

interface CandidateAssessment {
  ok: boolean;
  reason: ClaimSupportReasonCode | null;
}

function assessCandidate(
  node: EvidenceNode,
  criterionNode: EvidenceNode,
  sessionId: string,
  surface: string | null,
  asOf: number,
): CandidateAssessment {
  if (node.sessionId !== sessionId) return { ok: false, reason: 'support-cross-session' };
  if (node.surface !== surface) return { ok: false, reason: 'support-cross-surface' };
  if (node.at > asOf) return { ok: false, reason: 'support-future' };
  if (node.expiresAt !== null && node.expiresAt <= asOf) return { ok: false, reason: 'support-expired' };
  if (node.status !== 'active') return { ok: false, reason: 'support-inactive' };
  if (node.id === criterionNode.id || node.sourceRef === criterionNode.id ||
      !OBSERVABLE_KINDS.has(node.kind) || !OBSERVABLE_SOURCES.has(node.source)) {
    return { ok: false, reason: 'support-non-observable' };
  }
  return { ok: true, reason: null };
}

function latestCriterionNode(
  nodes: readonly EvidenceNode[],
  subject: string,
  sessionId: string,
  surface: string | null,
): EvidenceNode | null {
  let latest: EvidenceNode | null = null;
  for (const node of nodes) {
    if (node.kind !== 'fact' || node.subject !== subject || node.sessionId !== sessionId || node.surface !== surface) continue;
    if (latest === null || node.at > latest.at || (node.at === latest.at && compareText(node.id, latest.id) > 0)) latest = node;
  }
  return latest;
}

function criterionNodeMatches(node: EvidenceNode, index: number, status: TaskCriterionStatus, text: string): boolean {
  const value = node.value;
  return isRecord(value) && value.index === index && value.status === status && value.text === text;
}

export function evaluateClaimSupport(input: unknown): ClaimSupportSnapshot {
  const requestedAsOf = isRecord(input) && finite(input.asOf) ? input.asOf : undefined;
  if (!validInputShape(input)) return invalidSnapshot(input, requestedAsOf);
  const task = validateTaskStateSnapshot(input.taskState);
  const graph = validateEvidenceGraphSnapshot(input.evidenceGraph) ? input.evidenceGraph : null;
  const spec = validSpec(input.spec) ? input.spec : null;
  if (task === null || graph === null || spec === null) return invalidSnapshot(input, requestedAsOf);
  const asOf = requestedAsOf ?? task.updatedAt;
  const sessionId = normalizeSession(task.sessionId);
  const surface = normalizeSurface(task.surface);
  const sessionDigest = digestOf(sessionId);
  const surfaceDigest = surface === null ? null : digestOf(surface);
  const goalDigest = digestOf(task.goal);
  const diagnostics: ClaimSupportDiagnostic[] = [];
  const criteria: ClaimSupportCriterion[] = [];
  const nodes = new Map(graph.nodes.map(node => [node.id, node]));
  const incoming = new Map<string, typeof graph.edges>();
  for (const edge of graph.edges) {
    const rows = incoming.get(edge.to) ?? [];
    rows.push(edge);
    incoming.set(edge.to, rows);
  }
  let omitted = 0;
  let met = 0;
  let supported = 0;
  let contradicted = 0;
  let supportRefCount = 0;
  let contradictionRefCount = 0;
  let nonNodeRefCount = 0;

  const specMismatch = spec.goal !== task.goal || spec.successCriteria.length !== task.criteria.length ||
    spec.successCriteria.some((text, index) => task.criteria[index]?.index !== index || task.criteria[index]?.text !== text);
  if (specMismatch) {
    addDiagnostic(diagnostics, 'criterion-spec-mismatch');
    return finalizeSnapshot({
      version: 1, secretSafe: true, authority: 'evidence-support-only',
      sessionDigest, surfaceDigest, goalDigest, taskRevision: task.revision, evaluatedAt: asOf,
      verdict: 'fail', criteria: [], diagnostics,
      summary: {
        criteria: task.criteria.length, met: task.criteria.filter(row => row.status === 'met').length,
        supported: 0, unsupported: task.criteria.filter(row => row.status === 'met').length,
        contradicted: 0, supportRefs: 0, contradictionRefs: 0, nonNodeRefs: 0,
        warnings: 0, critical: 1, omitted: 0,
      },
    });
  }

  for (const criterion of task.criteria.slice(0, MAX_CRITERIA)) {
    if (task.criteria.length > MAX_CRITERIA) omitted++;
    const reasonCodes = new Set<ClaimSupportReasonCode>();
    const subject = `task-criterion:${sessionId}:${surfaceKey(surface)}:${criterion.index}`;
    const criterionNode = latestCriterionNode(graph.nodes, subject, sessionId, surface);
    const supportRefs: EvidenceRefProjection[] = [];
    const contradictionRefs: EvidenceRefProjection[] = [];
    let explicitRefs = 0;
    let nonNodeRefs = 0;
    let unresolvedContradiction = false;

    if (criterionNode === null) {
      reasonCodes.add('criterion-node-missing');
      addDiagnostic(diagnostics, 'criterion-node-missing', criterion.index);
    } else {
      if (!criterionNodeMatches(criterionNode, criterion.index, criterion.status, criterion.text)) {
        reasonCodes.add('criterion-node-mismatch');
        addDiagnostic(diagnostics, 'criterion-node-mismatch', criterion.index, criterionNode.id);
      }
      if (criterionNode.status !== 'active') {
        reasonCodes.add('criterion-node-inactive');
        addDiagnostic(diagnostics, 'criterion-node-inactive', criterion.index, criterionNode.id);
      }
      if (criterionNode.expiresAt !== null && criterionNode.expiresAt <= asOf) {
        reasonCodes.add('criterion-node-expired');
        addDiagnostic(diagnostics, 'criterion-node-expired', criterion.index, criterionNode.id);
      }
      if (criterionNode.at > asOf) {
        reasonCodes.add('criterion-node-future');
        addDiagnostic(diagnostics, 'criterion-node-future', criterion.index, criterionNode.id);
      }

      for (const edge of incoming.get(criterionNode.id) ?? []) {
        if (edge.relation !== 'supports' && edge.relation !== 'contradicts') continue;
        const node = nodes.get(edge.from) ?? null;
        if (node === null) continue;
        if (edge.at > asOf) {
          reasonCodes.add('support-future');
          addDiagnostic(diagnostics, 'support-future', criterion.index, node.id);
          continue;
        }
        const assessment = assessCandidate(node, criterionNode, sessionId, surface, asOf);
        if (!assessment.ok) {
          const code = assessment.reason ?? 'support-non-observable';
          reasonCodes.add(code);
          addDiagnostic(diagnostics, code, criterion.index, node.id);
          continue;
        }
        if (edge.relation === 'supports') supportRefs.push(projectEvidenceRef(node, 'supports', asOf));
        else if (edge.resolved) {
          contradictionRefs.push(projectEvidenceRef(node, 'contradicts', asOf));
          reasonCodes.add('resolved-contradiction');
          addDiagnostic(diagnostics, 'resolved-contradiction', criterion.index, node.id);
        } else {
          contradictionRefs.push(projectEvidenceRef(node, 'contradicts', asOf));
          unresolvedContradiction = true;
          reasonCodes.add('unresolved-contradiction');
          addDiagnostic(diagnostics, 'unresolved-contradiction', criterion.index, node.id);
        }
      }

      for (const rawRef of criterion.evidenceRefs) {
        explicitRefs++;
        if (typeof rawRef !== 'string' || !NODE_ID_RE.test(rawRef)) {
          nonNodeRefs++;
          nonNodeRefCount++;
          reasonCodes.add('evidence-ref-invalid');
          addDiagnostic(diagnostics, 'evidence-ref-invalid', criterion.index, null, 1);
          continue;
        }
        const node = nodes.get(rawRef) ?? null;
        if (node === null) {
          reasonCodes.add('evidence-ref-missing');
          addDiagnostic(diagnostics, 'evidence-ref-missing', criterion.index, rawRef);
          continue;
        }
        const assessment = assessCandidate(node, criterionNode, sessionId, surface, asOf);
        if (!assessment.ok) {
          const code = assessment.reason === 'support-cross-session' || assessment.reason === 'support-cross-surface' ||
            assessment.reason === 'support-future' || assessment.reason === 'support-expired' || assessment.reason === 'support-inactive' ||
            assessment.reason === 'support-non-observable' ? assessment.reason : 'evidence-ref-invalid';
          reasonCodes.add(code);
          addDiagnostic(diagnostics, code, criterion.index, node.id);
          continue;
        }
        supportRefs.push(projectEvidenceRef(node, null, asOf));
      }
    }

    const retainedSupport = uniqueRefs(supportRefs).slice(0, MAX_REFS_PER_CRITERION);
    const retainedContradictions = uniqueRefs(contradictionRefs).slice(0, MAX_REFS_PER_CRITERION);
    omitted += Math.max(0, uniqueRefs(supportRefs).length - retainedSupport.length);
    omitted += Math.max(0, uniqueRefs(contradictionRefs).length - retainedContradictions.length);
    supportRefCount += retainedSupport.length;
    contradictionRefCount += retainedContradictions.length;
    if (criterion.status === 'met') {
      met++;
      if (retainedSupport.length === 0) {
        reasonCodes.add('support-missing');
        addDiagnostic(diagnostics, 'support-missing', criterion.index);
      } else if (!unresolvedContradiction) supported++;
      if (unresolvedContradiction) contradicted++;
    } else {
      reasonCodes.add('criterion-not-met');
      addDiagnostic(diagnostics, 'criterion-not-met', criterion.index);
    }
    criteria.push({
      index: criterion.index,
      taskStatus: criterion.status,
      criterionNodeId: criterionNode?.id ?? null,
      criterionNodeDigest: criterionNode === null ? null : projectEvidenceRef(criterionNode, null, asOf).nodeDigest,
      criterionNodeStatus: criterionNode?.status ?? null,
      supportRefs: retainedSupport,
      contradictionRefs: retainedContradictions,
      explicitRefs,
      nonNodeRefs,
      reasonCodes: [...reasonCodes].sort(compareText),
    });
  }

  if (omitted > 0) addDiagnostic(diagnostics, 'capacity-omission', null, null, omitted);
  diagnostics.sort(compareDiagnostics);
  const warnings = diagnostics.filter(row => row.severity === 'warning').length;
  const critical = diagnostics.filter(row => row.severity === 'critical').length;
  const unsupported = met - supported;
  return finalizeSnapshot({
    version: 1,
    secretSafe: true,
    authority: 'evidence-support-only',
    sessionDigest,
    surfaceDigest,
    goalDigest,
    taskRevision: task.revision,
    evaluatedAt: asOf,
    verdict: critical > 0 ? 'fail' : warnings > 0 ? 'warn' : 'pass',
    criteria,
    diagnostics,
    summary: {
      criteria: criteria.length,
      met,
      supported,
      unsupported,
      contradicted,
      supportRefs: supportRefCount,
      contradictionRefs: contradictionRefCount,
      nonNodeRefs: nonNodeRefCount,
      warnings,
      critical,
      omitted,
    },
  });
}

export class ClaimSupportGate implements ClaimSupportGatePort {
  private current: ClaimSupportSnapshot | null = null;

  evaluate(input: ClaimSupportInput): ClaimSupportSnapshot {
    const snapshot = evaluateClaimSupport(input);
    this.current = snapshot;
    return copySnapshot(snapshot);
  }

  snapshot(): ClaimSupportSnapshot | null {
    return this.current === null ? null : copySnapshot(this.current);
  }

  reset(): void {
    this.current = null;
  }
}

function validRef(value: unknown): value is EvidenceRefProjection {
  return isRecord(value) && hasEvidenceRefFields(value) &&
    typeof value.nodeId === 'string' && NODE_ID_RE.test(value.nodeId) &&
    typeof value.nodeDigest === 'string' && DIGEST_RE.test(value.nodeDigest) &&
    typeof value.kind === 'string' && typeof value.status === 'string' &&
    (value.relation === null || typeof value.relation === 'string') && finite(value.at) && typeof value.expiredAsOf === 'boolean';
}

function validCriterion(value: unknown): value is ClaimSupportCriterion {
  return isRecord(value) && exactKeys(value, [
    'index', 'taskStatus', 'criterionNodeId', 'criterionNodeDigest', 'criterionNodeStatus',
    'supportRefs', 'contradictionRefs', 'explicitRefs', 'nonNodeRefs', 'reasonCodes',
  ]) && safeCount(value.index) && ['unverified', 'met', 'violated'].includes(String(value.taskStatus)) &&
    (value.criterionNodeId === null || (typeof value.criterionNodeId === 'string' && NODE_ID_RE.test(value.criterionNodeId))) &&
    nullableDigest(value.criterionNodeDigest) &&
    (value.criterionNodeStatus === null || ['active', 'stale', 'invalidated', 'superseded', 'conflicted'].includes(String(value.criterionNodeStatus))) &&
    Array.isArray(value.supportRefs) && value.supportRefs.length <= MAX_REFS_PER_CRITERION && value.supportRefs.every(validRef) &&
    Array.isArray(value.contradictionRefs) && value.contradictionRefs.length <= MAX_REFS_PER_CRITERION && value.contradictionRefs.every(validRef) &&
    safeCount(value.explicitRefs) && safeCount(value.nonNodeRefs) && Array.isArray(value.reasonCodes) &&
    value.reasonCodes.length <= 32 && value.reasonCodes.every(code => typeof code === 'string' &&
      (CRITICAL_CODES.has(code as ClaimSupportReasonCode) || WARNING_CODES.has(code as ClaimSupportReasonCode) || INFO_CODES.has(code as ClaimSupportReasonCode)));
}

function validDiagnostic(value: unknown): value is ClaimSupportDiagnostic {
  if (!isRecord(value) || !exactKeys(value, ['code', 'severity', 'criterionIndex', 'nodeId', 'count'])) return false;
  const code = value.code as ClaimSupportReasonCode;
  if (!CRITICAL_CODES.has(code) && !WARNING_CODES.has(code) && !INFO_CODES.has(code)) return false;
  return value.severity === severityOf(code) &&
    (value.criterionIndex === null || safeCount(value.criterionIndex)) &&
    (value.nodeId === null || (typeof value.nodeId === 'string' && NODE_ID_RE.test(value.nodeId))) &&
    (value.count === null || safeCount(value.count));
}

function validSummary(value: unknown): value is ClaimSupportSummary {
  return isRecord(value) && exactKeys(value, [
    'criteria', 'met', 'supported', 'unsupported', 'contradicted', 'supportRefs',
    'contradictionRefs', 'nonNodeRefs', 'warnings', 'critical', 'omitted',
  ]) && safeCount(value.criteria) && safeCount(value.met) && safeCount(value.supported) &&
    safeCount(value.unsupported) && safeCount(value.contradicted) && safeCount(value.supportRefs) &&
    safeCount(value.contradictionRefs) && safeCount(value.nonNodeRefs) && safeCount(value.warnings) &&
    safeCount(value.critical) && safeCount(value.omitted) && value.supported + value.unsupported === value.met;
}

export function verifyClaimSupportSnapshot(value: unknown): value is ClaimSupportSnapshot {
  try {
    if (!isRecord(value) || Object.keys(value).length !== 13 || value.version !== 1 || value.secretSafe !== true ||
        value.authority !== 'evidence-support-only' || typeof value.sessionDigest !== 'string' || !DIGEST_RE.test(value.sessionDigest) ||
        !nullableDigest(value.surfaceDigest) || typeof value.goalDigest !== 'string' || !DIGEST_RE.test(value.goalDigest) ||
        !safeCount(value.taskRevision) || !finite(value.evaluatedAt) || !['pass', 'warn', 'fail'].includes(String(value.verdict)) ||
        !Array.isArray(value.criteria) || value.criteria.length > MAX_CRITERIA || !value.criteria.every(validCriterion) ||
        !Array.isArray(value.diagnostics) || value.diagnostics.length > MAX_DIAGNOSTICS || !value.diagnostics.every(validDiagnostic) ||
        !validSummary(value.summary) || typeof value.digest !== 'string' || !DIGEST_RE.test(value.digest)) return false;
    const indices = new Set<number>();
    let supportRefs = 0;
    let contradictionRefs = 0;
    let nonNodeRefs = 0;
    let met = 0;
    let supported = 0;
    let contradicted = 0;
    let previousIndex = -1;
    for (const criterion of value.criteria) {
      if (indices.has(criterion.index) || criterion.index <= previousIndex) return false;
      indices.add(criterion.index);
      previousIndex = criterion.index;
      supportRefs += criterion.supportRefs.length;
      contradictionRefs += criterion.contradictionRefs.length;
      nonNodeRefs += criterion.nonNodeRefs;
      if (criterion.taskStatus === 'met') {
        met++;
        if (criterion.supportRefs.length > 0 && !criterion.reasonCodes.includes('unresolved-contradiction')) supported++;
      }
      if (criterion.reasonCodes.includes('unresolved-contradiction')) contradicted++;
    }
    const warnings = value.diagnostics.filter(row => row.severity === 'warning').length;
    const critical = value.diagnostics.filter(row => row.severity === 'critical').length;
    if (value.summary.criteria !== value.criteria.length || value.summary.met !== met ||
        value.summary.supported !== supported || value.summary.unsupported !== met - supported ||
        value.summary.contradicted !== contradicted || value.summary.supportRefs !== supportRefs ||
        value.summary.contradictionRefs !== contradictionRefs || value.summary.nonNodeRefs !== nonNodeRefs ||
        value.summary.warnings !== warnings || value.summary.critical !== critical ||
        value.verdict !== (critical > 0 ? 'fail' : warnings > 0 ? 'warn' : 'pass')) return false;
    const { digest: _digest, ...base } = value;
    return snapshotDigest(base as Omit<ClaimSupportSnapshot, 'digest'>) === value.digest;
  } catch {
    return false;
  }
}
