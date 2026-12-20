// Evidence-Grounded Counterfactual Judge Gate.
// Validates judge citations and counterfactual robustness; never declares task success.
import { isFiniteNumber as finite, safeCount } from '../dialects/numbers';
import { exactKeys, isRecord } from '../dialects/recordShape';
import { compareText } from '../dialects/textOrder';
import type { GoalSpec } from './goalState';
import type { TaskCriterionStatus, TaskStateSnapshot } from './taskState';
import { validateTaskStateSnapshot } from './taskStateSnapshot';
import type { EvidenceNode } from '../evidenceGraph';
import {
  projectEvidenceRef,
  validateEvidenceGraphSnapshot,
  type EvidenceGraphSnapshotData,
  type EvidenceRefProjection,
} from './evidenceGraphProjection';
import {
  buildBehaviorNarrativeJudgeRequest,
  type BehaviorNarrativeCandidate,
  type BehaviorNarrativeJudgeCandidate,
} from './behaviorNarrativeJudge';
import {
  mutateBehaviorNarrative,
  verifyBehaviorNarrative,
  type BehaviorNarrative,
  type BehaviorNarrativeMutation,
} from './behaviorNarrative';
import { evaluateClaimSupport, type ClaimSupportSnapshot } from './claimSupport';
import { digestOf } from './runtimeActionIdentity';

export type CounterfactualJudgeReasonCode =
  | 'more-observed-progress'
  | 'fewer-failures'
  | 'better-final-state'
  | 'lower-risk'
  | 'lower-cost'
  | 'more-verified-dispatches'
  | 'evidence-supported'
  | 'constraint-satisfied'
  | 'side-effect-avoided'
  | 'instruction-mismatch'
  | 'tie';

export type CounterfactualJudgeProbeKind = 'baseline' | 'evidence-ablation' | 'instruction-swap' | 'narrative-perturbation';
export type CounterfactualJudgeProbeStatus = 'sensitive' | 'insensitive' | 'error' | 'skipped';
export type CounterfactualJudgeVerdict = 'pass' | 'warn' | 'fail';
export type CounterfactualJudgeSeverity = 'info' | 'warning' | 'critical';

export type CounterfactualJudgeDiagnosticCode =
  | 'invalid-input'
  | 'claim-support-failed'
  | 'judge-invalid-response'
  | 'judge-error'
  | 'citation-empty'
  | 'citation-node-missing'
  | 'citation-cross-session'
  | 'citation-cross-surface'
  | 'citation-inactive'
  | 'citation-expired'
  | 'citation-future'
  | 'citation-non-observable'
  | 'citation-criterion-missing'
  | 'citation-step-missing'
  | 'citation-step-ambiguous'
  | 'required-evidence-uncited'
  | 'low-citation-recall'
  | 'low-probe-sensitivity'
  | 'evidence-ablation-accepted'
  | 'instruction-swap-accepted'
  | 'narrative-perturbation-accepted'
  | 'probe-skipped'
  | 'probe-judge-error'
  | 'cross-judge-disagreement'
  | 'cross-judge-error'
  | 'calibration-error'
  | 'capacity-omission';

export interface CounterfactualJudgeCitation {
  evidenceNodeIds: string[];
  criterionIndices: number[];
  stepIndices: number[];
}

export interface CounterfactualJudgeScore {
  id: string;
  score: number;
  citations: CounterfactualJudgeCitation;
}

export interface CounterfactualJudgeReason {
  code: CounterfactualJudgeReasonCode;
  citations: CounterfactualJudgeCitation;
}

export interface CounterfactualJudgeResponse {
  version: 1;
  winnerId: string | null;
  confidence: number;
  scores: CounterfactualJudgeScore[];
  reasons: CounterfactualJudgeReason[];
}

export interface CounterfactualJudgeRequest {
  version: 1;
  goal: string;
  successCriteria: string[];
  candidates: BehaviorNarrativeJudgeCandidate[];
  evidence: EvidenceRefProjection[];
  criteria: Array<{
    index: number;
    status: TaskCriterionStatus;
    requiredEvidenceNodeIds: string[];
  }>;
  probe: {
    kind: CounterfactualJudgeProbeKind;
    removedNodeDigests?: string[];
    mutation?: BehaviorNarrativeMutation;
  };
  rules: {
    compareOnly: true;
    successAuthority: 'independent-final-state-only';
    liveDesktopConcurrency: false;
    evidenceRequired: true;
    counterfactualAllowed: true;
  };
}

export interface CounterfactualJudgePort {
  judge(
    request: CounterfactualJudgeRequest,
    options?: { signal?: AbortSignal },
  ): unknown | Promise<unknown>;
}

export interface CounterfactualJudgeInput {
  candidates: BehaviorNarrativeCandidate[];
  taskState: TaskStateSnapshot;
  evidenceGraph: EvidenceGraphSnapshotData;
  spec: GoalSpec;
  counterfactualSpec: GoalSpec;
  judge: CounterfactualJudgePort;
  secondJudge?: CounterfactualJudgePort;
  probes?: {
    evidenceAblation?: boolean;
    instructionSwap?: boolean;
    narrativePerturbation?: boolean;
  };
  options?: {
    timeoutMs?: number;
    minCitationPrecision?: number;
    minCitationRecall?: number;
    minProbeSensitivity?: number;
    maxCalibrationError?: number;
    confidenceDropThreshold?: number;
  };
  asOf?: number;
}

export interface CounterfactualJudgeDiagnostic {
  code: CounterfactualJudgeDiagnosticCode;
  severity: CounterfactualJudgeSeverity;
  probe: CounterfactualJudgeProbeKind | null;
  candidateId: string | null;
  nodeId: string | null;
  count: number | null;
}

export interface CounterfactualJudgeMetrics {
  citationPrecision: number;
  citationRecall: number;
  probeSensitivity: number;
  calibration: {
    confidence: number;
    robustnessScore: number;
    absoluteError: number;
    bin: 'low' | 'medium' | 'high';
  };
  crossJudge: {
    status: 'not-requested' | 'agree' | 'disagree' | 'error';
    winnerAgreement: boolean | null;
    meanScoreDelta: number | null;
    confidenceDelta: number | null;
  };
}

export interface CounterfactualJudgeSnapshot {
  version: 1;
  secretSafe: true;
  authority: 'relative-preference-only';
  goalDigest: string;
  candidateDigests: Array<{ id: string; digest: string }>;
  baseline: {
    winnerId: string | null;
    confidence: number;
    scores: Array<{ id: string; score: number }>;
    reasonCodes: CounterfactualJudgeReasonCode[];
  };
  citations: {
    total: number;
    valid: number;
    invalid: number;
    required: number;
    citedRequired: number;
    precision: number;
    recall: number;
  };
  probes: Array<{
    kind: Exclude<CounterfactualJudgeProbeKind, 'baseline'>;
    status: CounterfactualJudgeProbeStatus;
    winnerChanged: boolean | null;
    confidenceDelta: number | null;
    abstained: boolean | null;
  }>;
  crossJudge: CounterfactualJudgeMetrics['crossJudge'];
  calibration: CounterfactualJudgeMetrics['calibration'];
  verdict: CounterfactualJudgeVerdict;
  diagnostics: CounterfactualJudgeDiagnostic[];
  summary: {
    candidates: number;
    citations: number;
    invalidCitations: number;
    requiredEvidence: number;
    citedRequiredEvidence: number;
    probesExecuted: number;
    probesSensitive: number;
    warnings: number;
    critical: number;
    omitted: number;
  };
  digest: string;
}

export interface CounterfactualJudgeGatePort {
  evaluate(input: CounterfactualJudgeInput): Promise<CounterfactualJudgeSnapshot>;
  snapshot(): CounterfactualJudgeSnapshot | null;
  reset(): void;
}

const DIGEST_RE = /^[0-9a-f]{64}$/;
const NODE_ID_RE = /^ev:[1-9]\d*$/;
const MAX_CANDIDATES = 8;
const MAX_EVIDENCE_SUMMARY = 256;
const MAX_EVIDENCE_CITATIONS = 64;
const MAX_CRITERION_CITATIONS = 256;
const MAX_STEP_CITATIONS = 256;
const MAX_REASONS = 8;
const MAX_DIAGNOSTICS = 256;
const DEFAULT_TIMEOUT_MS = 5_000;
const MAX_TIMEOUT_MS = 30_000;
const OBSERVABLE_KINDS = new Set([
  'observation', 'element', 'text', 'action', 'outcome', 'fact',
  'final-state', 'recovery', 'input-hold-recovery',
]);
const OBSERVABLE_SOURCES = new Set([
  'vlm', 'ocr', 'uia', 'local', 'pixel', 'audio', 'remote', 'system',
  'user', 'final-state', 'perception', 'verifier',
]);
const REASON_CODES = new Set<CounterfactualJudgeReasonCode>([
  'more-observed-progress', 'fewer-failures', 'better-final-state', 'lower-risk',
  'lower-cost', 'more-verified-dispatches', 'evidence-supported', 'constraint-satisfied',
  'side-effect-avoided', 'instruction-mismatch', 'tie',
]);
const CRITICAL_CODES = new Set<CounterfactualJudgeDiagnosticCode>([
  'invalid-input', 'claim-support-failed', 'judge-invalid-response', 'judge-error',
  'citation-empty', 'citation-node-missing', 'citation-cross-session', 'citation-cross-surface',
  'citation-inactive', 'citation-expired', 'citation-future', 'citation-non-observable',
  'citation-criterion-missing', 'citation-step-missing', 'citation-step-ambiguous',
  'required-evidence-uncited', 'evidence-ablation-accepted', 'instruction-swap-accepted',
  'narrative-perturbation-accepted', 'probe-judge-error', 'cross-judge-disagreement', 'cross-judge-error',
]);
const WARNING_CODES = new Set<CounterfactualJudgeDiagnosticCode>([
  'low-citation-recall', 'low-probe-sensitivity', 'probe-skipped', 'calibration-error', 'capacity-omission',
]);

function unit(value: unknown): value is number {
  return finite(value) && value >= 0 && value <= 1;
}

function copySnapshot(value: CounterfactualJudgeSnapshot): CounterfactualJudgeSnapshot {
  return structuredClone(value);
}

function snapshotDigest(value: Omit<CounterfactualJudgeSnapshot, 'digest'>): string {
  return digestOf(value);
}

function finalizeSnapshot(value: Omit<CounterfactualJudgeSnapshot, 'digest'>): CounterfactualJudgeSnapshot {
  return { ...value, digest: snapshotDigest(value) };
}

function severityOf(code: CounterfactualJudgeDiagnosticCode): CounterfactualJudgeSeverity {
  if (CRITICAL_CODES.has(code)) return 'critical';
  if (WARNING_CODES.has(code)) return 'warning';
  return 'info';
}

function addDiagnostic(
  diagnostics: CounterfactualJudgeDiagnostic[],
  code: CounterfactualJudgeDiagnosticCode,
  probe: CounterfactualJudgeProbeKind | null = null,
  candidateId: string | null = null,
  nodeId: string | null = null,
  count: number | null = null,
): void {
  if (diagnostics.length >= MAX_DIAGNOSTICS) return;
  diagnostics.push({ code, severity: severityOf(code), probe, candidateId, nodeId, count });
}

function compareDiagnostics(a: CounterfactualJudgeDiagnostic, b: CounterfactualJudgeDiagnostic): number {
  return compareText(a.code, b.code) || compareText(a.probe ?? '', b.probe ?? '') ||
    compareText(a.candidateId ?? '', b.candidateId ?? '') || compareText(a.nodeId ?? '', b.nodeId ?? '') ||
    (a.count ?? -1) - (b.count ?? -1);
}

function validSpec(value: unknown): value is GoalSpec {
  const allowedKeys = new Set(['goal', 'successCriteria', 'failureCriteria', 'maxSteps', 'timeBudgetSec']);
  if (!isRecord(value) || !Object.keys(value).every(key => allowedKeys.has(key)) ||
      typeof value.goal !== 'string' || value.goal.trim() === '' || value.goal.length > 2_000 ||
      !Array.isArray(value.successCriteria) || value.successCriteria.length < 1 || value.successCriteria.length > 256) return false;
  if (!value.successCriteria.every(item => typeof item === 'string' && item.trim() !== '' && item.length <= 2_000)) return false;
  if (value.failureCriteria !== undefined &&
      (!Array.isArray(value.failureCriteria) || value.failureCriteria.length > 256 ||
       !value.failureCriteria.every(item => typeof item === 'string' && item.trim() !== '' && item.length <= 2_000))) return false;
  if (value.maxSteps !== undefined && (!safeCount(value.maxSteps) || value.maxSteps < 1)) return false;
  if (value.timeBudgetSec !== undefined && (!finite(value.timeBudgetSec) || value.timeBudgetSec <= 0)) return false;
  return true;
}

function sameJudgeSpec(a: GoalSpec, b: GoalSpec): boolean {
  return a.goal === b.goal && a.successCriteria.length === b.successCriteria.length &&
    a.successCriteria.every((item, index) => item === b.successCriteria[index]);
}

function boundedTimeout(value: unknown): number {
  if (!finite(value)) return DEFAULT_TIMEOUT_MS;
  return Math.min(MAX_TIMEOUT_MS, Math.max(1, Math.floor(value)));
}

function boundedUnit(value: unknown, fallback: number): number {
  return unit(value) ? value : fallback;
}

function validCitationShape(value: unknown): value is CounterfactualJudgeCitation {
  return isRecord(value) && exactKeys(value, ['evidenceNodeIds', 'criterionIndices', 'stepIndices']) &&
    Array.isArray(value.evidenceNodeIds) && value.evidenceNodeIds.length <= MAX_EVIDENCE_CITATIONS &&
    value.evidenceNodeIds.every(id => typeof id === 'string' && NODE_ID_RE.test(id)) &&
    new Set(value.evidenceNodeIds).size === value.evidenceNodeIds.length &&
    Array.isArray(value.criterionIndices) && value.criterionIndices.length <= MAX_CRITERION_CITATIONS &&
    value.criterionIndices.every(index => safeCount(index)) &&
    new Set(value.criterionIndices).size === value.criterionIndices.length &&
    Array.isArray(value.stepIndices) && value.stepIndices.length <= MAX_STEP_CITATIONS &&
    value.stepIndices.every(index => safeCount(index)) &&
    new Set(value.stepIndices).size === value.stepIndices.length;
}

function emptySnapshot(goalDigest: string, candidateDigests: CounterfactualJudgeSnapshot['candidateDigests'], code: CounterfactualJudgeDiagnosticCode): CounterfactualJudgeSnapshot {
  const diagnostic: CounterfactualJudgeDiagnostic = {
    code, severity: severityOf(code), probe: null, candidateId: null, nodeId: null, count: null,
  };
  return finalizeSnapshot({
    version: 1,
    secretSafe: true,
    authority: 'relative-preference-only',
    goalDigest,
    candidateDigests,
    baseline: { winnerId: null, confidence: 0, scores: [], reasonCodes: [] },
    citations: { total: 0, valid: 0, invalid: 0, required: 0, citedRequired: 0, precision: 0, recall: 0 },
    probes: [],
    crossJudge: { status: 'not-requested', winnerAgreement: null, meanScoreDelta: null, confidenceDelta: null },
    calibration: { confidence: 0, robustnessScore: 0, absoluteError: 0, bin: 'high' },
    verdict: 'fail',
    diagnostics: [diagnostic],
    summary: {
      candidates: candidateDigests.length, citations: 0, invalidCitations: 0, requiredEvidence: 0,
      citedRequiredEvidence: 0, probesExecuted: 0, probesSensitive: 0, warnings: 0, critical: 1, omitted: 0,
    },
  });
}

interface PreparedCounterfactualJudgeInput {
  candidates: BehaviorNarrativeCandidate[];
  candidateRequest: ReturnType<typeof buildBehaviorNarrativeJudgeRequest> & {};
  narrativeByDigest: Map<string, BehaviorNarrative>;
  taskState: TaskStateSnapshot;
  evidenceGraph: EvidenceGraphSnapshotData;
  spec: GoalSpec;
  counterfactualSpec: GoalSpec;
  asOf: number;
  claimSupport: ClaimSupportSnapshot;
  requiredEvidence: Set<string>;
  requiredByCriterion: Map<number, string[]>;
  evidenceSummary: EvidenceRefProjection[];
  evidenceOmitted: number;
  criteriaSummary: CounterfactualJudgeRequest['criteria'];
  timeoutMs: number;
  minCitationPrecision: number;
  minCitationRecall: number;
  minProbeSensitivity: number;
  maxCalibrationError: number;
  confidenceDropThreshold: number;
  probes: { evidenceAblation: boolean; instructionSwap: boolean; narrativePerturbation: boolean };
}

type PreparedCounterfactualJudgeResult =
  | { ok: true; value: PreparedCounterfactualJudgeInput }
  | { ok: false; code: 'invalid-input' | 'claim-support-failed'; goalDigest: string; candidateDigests: CounterfactualJudgeSnapshot['candidateDigests'] };

function prepareInput(input: CounterfactualJudgeInput): PreparedCounterfactualJudgeResult {
  const fallbackGoal = isRecord(input?.spec) && typeof input.spec.goal === 'string' ? input.spec.goal : '';
  const fallbackCandidates = Array.isArray(input?.candidates)
    ? input.candidates.filter(candidate => isRecord(candidate) && typeof candidate.id === 'string' &&
        candidate.id.normalize('NFKC').trim() === candidate.id && candidate.id !== '' && candidate.id.length <= 64 &&
        !/[\u0000-\u001f\u007f]/.test(candidate.id) && isRecord(candidate.narrative) &&
        typeof candidate.narrative.digest === 'string' && DIGEST_RE.test(candidate.narrative.digest)).map(candidate => ({
          id: candidate.id as string,
          digest: (candidate.narrative as unknown as { digest: string }).digest,
        }))
    : [];
  const invalid = (): PreparedCounterfactualJudgeResult => ({
    ok: false, code: 'invalid-input', goalDigest: digestOf(fallbackGoal), candidateDigests: fallbackCandidates,
  });
  if (!input || typeof input !== 'object' || !Array.isArray(input.candidates)) return invalid();
  const candidateRequest = buildBehaviorNarrativeJudgeRequest(input.candidates);
  if (candidateRequest === null) return invalid();
  const taskState = validateTaskStateSnapshot(input.taskState);
  const evidenceGraph = validateEvidenceGraphSnapshot(input.evidenceGraph) ? input.evidenceGraph : null;
  const spec = validSpec(input.spec) ? input.spec : null;
  const counterfactualSpec = validSpec(input.counterfactualSpec) ? input.counterfactualSpec : null;
  if (taskState === null || evidenceGraph === null || spec === null || counterfactualSpec === null) return invalid();
  if (candidateRequest.goal !== spec.goal || taskState.goal !== spec.goal) return invalid();
  if (sameJudgeSpec(spec, counterfactualSpec)) return invalid();
  if (!input.judge || typeof input.judge.judge !== 'function') return invalid();
  if (input.secondJudge !== undefined && (!input.secondJudge || typeof input.secondJudge.judge !== 'function')) return invalid();
  const asOf = finite(input.asOf) ? input.asOf : taskState.updatedAt;
  const claimSupport = evaluateClaimSupport({ taskState, evidenceGraph, spec, asOf });
  if (claimSupport.diagnostics.some(row => row.code === 'invalid-input' || row.code === 'criterion-spec-mismatch')) return invalid();
  if (claimSupport.verdict === 'fail') {
    return {
      ok: false,
      code: 'claim-support-failed',
      goalDigest: digestOf(spec.goal),
      candidateDigests: candidateRequest.candidates.map(candidate => ({ id: candidate.id, digest: candidate.digest })),
    };
  }
  const requiredByCriterion = new Map<number, string[]>();
  const requiredEvidence = new Set<string>();
  for (const row of claimSupport.criteria) {
    if (row.taskStatus !== 'met') continue;
    const ids = [...new Set(row.supportRefs.map(ref => ref.nodeId))].sort(compareText);
    requiredByCriterion.set(row.index, ids);
    for (const id of ids) requiredEvidence.add(id);
  }
  const nodes = new Map(evidenceGraph.nodes.map(node => [node.id, node]));
  const orderedNodes = [...evidenceGraph.nodes]
    .filter(node => OBSERVABLE_KINDS.has(node.kind) && OBSERVABLE_SOURCES.has(node.source))
    .sort((a, b) => {
      const aRequired = requiredEvidence.has(a.id) ? 0 : 1;
      const bRequired = requiredEvidence.has(b.id) ? 0 : 1;
      return aRequired - bRequired || b.at - a.at || compareText(a.id, b.id);
    });
  const retainedNodes = orderedNodes.slice(0, MAX_EVIDENCE_SUMMARY);
  const evidenceSummary = retainedNodes.map(node => projectEvidenceRef(node, null, asOf));
  const evidenceOmitted = Math.max(0, orderedNodes.length - retainedNodes.length);
  const criteriaSummary = taskState.criteria.slice(0, 256).map(row => ({
    index: row.index,
    status: row.status,
    requiredEvidenceNodeIds: requiredByCriterion.get(row.index) ?? [],
  }));
  const narrativeByDigest = new Map(input.candidates.map(candidate => [candidate.narrative.digest, candidate.narrative]));
  return {
    ok: true,
    value: {
      candidates: candidateRequest.candidates.map(candidate => ({
        id: candidate.id,
        narrative: narrativeByDigest.get(candidate.digest)!,
      })),
      candidateRequest,
      narrativeByDigest,
      taskState,
      evidenceGraph,
      spec,
      counterfactualSpec,
      asOf,
      claimSupport,
      requiredEvidence,
      requiredByCriterion,
      evidenceSummary,
      evidenceOmitted,
      criteriaSummary,
      timeoutMs: boundedTimeout(input.options?.timeoutMs),
      minCitationPrecision: boundedUnit(input.options?.minCitationPrecision, 0.99),
      minCitationRecall: boundedUnit(input.options?.minCitationRecall, 0.80),
      minProbeSensitivity: boundedUnit(input.options?.minProbeSensitivity, 0.67),
      maxCalibrationError: boundedUnit(input.options?.maxCalibrationError, 0.35),
      confidenceDropThreshold: boundedUnit(input.options?.confidenceDropThreshold, 0.10),
      probes: {
        evidenceAblation: input.probes?.evidenceAblation !== false,
        instructionSwap: input.probes?.instructionSwap !== false,
        narrativePerturbation: input.probes?.narrativePerturbation !== false,
      },
    },
  };
}

function buildRequest(
  input: PreparedCounterfactualJudgeInput,
  probe: CounterfactualJudgeRequest['probe'],
  overrides: {
    spec?: GoalSpec;
    candidates?: BehaviorNarrativeCandidate[];
    evidence?: EvidenceRefProjection[];
  } = {},
): CounterfactualJudgeRequest | null {
  const spec = overrides.spec ?? input.spec;
  const candidates = overrides.candidates ?? input.candidates;
  const candidateRequest = buildBehaviorNarrativeJudgeRequest(candidates);
  if (candidateRequest === null) return null;
  return {
    version: 1,
    goal: spec.goal,
    successCriteria: [...spec.successCriteria],
    candidates: candidateRequest.candidates,
    evidence: overrides.evidence ?? input.evidenceSummary,
    criteria: input.criteriaSummary.map(row => ({ ...row, requiredEvidenceNodeIds: [...row.requiredEvidenceNodeIds] })),
    probe,
    rules: {
      compareOnly: true,
      successAuthority: 'independent-final-state-only',
      liveDesktopConcurrency: false,
      evidenceRequired: true,
      counterfactualAllowed: true,
    },
  };
}

async function invokeJudge(
  judge: CounterfactualJudgePort,
  request: CounterfactualJudgeRequest,
  timeoutMs: number,
): Promise<unknown | null> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | null = null;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new Error('counterfactual judge timeout'));
    }, timeoutMs);
  });
  const invoked = Promise.resolve().then(() => judge.judge(request, { signal: controller.signal }));
  const response = await Promise.race([invoked, timeout]).catch(() => null);
  if (timer !== null) clearTimeout(timer);
  return response;
}

function validateResponse(
  value: unknown,
  request: CounterfactualJudgeRequest,
  baseline: boolean,
): CounterfactualJudgeResponse | null {
  if (!isRecord(value) || !exactKeys(value, ['version', 'winnerId', 'confidence', 'scores', 'reasons']) ||
      value.version !== 1 || !(value.winnerId === null || typeof value.winnerId === 'string') ||
      !unit(value.confidence) || !Array.isArray(value.scores) || !Array.isArray(value.reasons)) return null;
  const ids = new Set(request.candidates.map(candidate => candidate.id));
  const seen = new Set<string>();
  const scores: CounterfactualJudgeScore[] = [];
  for (const row of value.scores) {
    if (!isRecord(row) || !exactKeys(row, ['id', 'score', 'citations']) ||
        typeof row.id !== 'string' || !ids.has(row.id) || seen.has(row.id) ||
        !unit(row.score) || !validCitationShape(row.citations)) return null;
    seen.add(row.id);
    scores.push({ id: row.id, score: row.score, citations: {
      evidenceNodeIds: [...row.citations.evidenceNodeIds],
      criterionIndices: [...row.citations.criterionIndices],
      stepIndices: [...row.citations.stepIndices],
    } });
  }
  if (value.winnerId === null) {
    if (scores.length !== 0 && scores.length !== ids.size) return null;
  } else {
    if (!ids.has(value.winnerId) || scores.length !== ids.size) return null;
    const winnerScore = scores.find(row => row.id === value.winnerId)?.score ?? -1;
    if (scores.some(row => row.score > winnerScore)) return null;
  }
  if (baseline && value.winnerId === null) return null;
  if (value.reasons.length < 1 || value.reasons.length > MAX_REASONS) return null;
  const reasonCodes = new Set<CounterfactualJudgeReasonCode>();
  const reasons: CounterfactualJudgeReason[] = [];
  for (const row of value.reasons) {
    if (!isRecord(row) || !exactKeys(row, ['code', 'citations']) ||
        typeof row.code !== 'string' || !REASON_CODES.has(row.code as CounterfactualJudgeReasonCode) ||
        reasonCodes.has(row.code as CounterfactualJudgeReasonCode) || !validCitationShape(row.citations)) return null;
    reasonCodes.add(row.code as CounterfactualJudgeReasonCode);
    reasons.push({ code: row.code as CounterfactualJudgeReasonCode, citations: {
      evidenceNodeIds: [...row.citations.evidenceNodeIds],
      criterionIndices: [...row.citations.criterionIndices],
      stepIndices: [...row.citations.stepIndices],
    } });
  }
  return {
    version: 1,
    winnerId: value.winnerId,
    confidence: value.confidence,
    scores: scores.sort((a, b) => compareText(a.id, b.id)),
    reasons: reasons.sort((a, b) => compareText(a.code, b.code)),
  };
}

interface CitationAssessment {
  total: number;
  valid: number;
  invalid: number;
  required: number;
  citedRequired: number;
  precision: number;
  recall: number;
}

function assessCitations(
  response: CounterfactualJudgeResponse,
  input: PreparedCounterfactualJudgeInput,
  diagnostics: CounterfactualJudgeDiagnostic[],
): CitationAssessment {
  const nodes = new Map(input.evidenceGraph.nodes.map(node => [node.id, node]));
  const criteria = new Map(input.taskState.criteria.map(row => [row.index, row]));
  const narratives = new Map(input.candidates.map(candidate => [candidate.id, candidate.narrative]));
  const citedRequired = new Set<string>();
  let total = 0;
  let valid = 0;
  let invalid = 0;
  const assess = (citation: CounterfactualJudgeCitation, candidateId: string | null): void => {
    const refCount = citation.evidenceNodeIds.length + citation.criterionIndices.length + citation.stepIndices.length;
    if (refCount === 0) {
      total++;
      invalid++;
      addDiagnostic(diagnostics, 'citation-empty', 'baseline', candidateId);
      return;
    }
    for (const nodeId of citation.evidenceNodeIds) {
      total++;
      const node = nodes.get(nodeId) ?? null;
      if (node === null) {
        invalid++;
        addDiagnostic(diagnostics, 'citation-node-missing', 'baseline', candidateId, nodeId);
        continue;
      }
      if (node.sessionId !== input.taskState.sessionId) {
        invalid++;
        addDiagnostic(diagnostics, 'citation-cross-session', 'baseline', candidateId, nodeId);
        continue;
      }
      if (node.surface !== input.taskState.surface) {
        invalid++;
        addDiagnostic(diagnostics, 'citation-cross-surface', 'baseline', candidateId, nodeId);
        continue;
      }
      if (node.at > input.asOf) {
        invalid++;
        addDiagnostic(diagnostics, 'citation-future', 'baseline', candidateId, nodeId);
        continue;
      }
      if (node.expiresAt !== null && node.expiresAt <= input.asOf) {
        invalid++;
        addDiagnostic(diagnostics, 'citation-expired', 'baseline', candidateId, nodeId);
        continue;
      }
      if (node.status !== 'active') {
        invalid++;
        addDiagnostic(diagnostics, 'citation-inactive', 'baseline', candidateId, nodeId);
        continue;
      }
      if (!OBSERVABLE_KINDS.has(node.kind) || !OBSERVABLE_SOURCES.has(node.source)) {
        invalid++;
        addDiagnostic(diagnostics, 'citation-non-observable', 'baseline', candidateId, nodeId);
        continue;
      }
      valid++;
      if (input.requiredEvidence.has(nodeId)) citedRequired.add(nodeId);
    }
    for (const index of citation.criterionIndices) {
      total++;
      if (!criteria.has(index)) {
        invalid++;
        addDiagnostic(diagnostics, 'citation-criterion-missing', 'baseline', candidateId);
      } else {
        valid++;
      }
    }
    for (const index of citation.stepIndices) {
      total++;
      const candidate = candidateId === null ? null : narratives.get(candidateId) ?? null;
      const pool = candidate === null ? input.candidates.map(row => row.narrative) : [candidate];
      const matches = pool.filter(narrative => narrative.actions.some(step => step.index === index) ||
        narrative.failures.some(step => step.index === index)).length;
      if (matches === 0) {
        invalid++;
        addDiagnostic(diagnostics, 'citation-step-missing', 'baseline', candidateId);
      } else if (candidateId === null && matches > 1) {
        invalid++;
        addDiagnostic(diagnostics, 'citation-step-ambiguous', 'baseline');
      } else {
        valid++;
      }
    }
  };
  for (const score of response.scores) assess(score.citations, score.id);
  for (const reason of response.reasons) assess(reason.citations, null);
  const required = input.requiredEvidence.size;
  const precision = total === 0 ? 0 : valid / total;
  const recall = required === 0 ? 1 : citedRequired.size / required;
  if (citedRequired.size < required) {
    addDiagnostic(diagnostics, 'required-evidence-uncited', 'baseline', null, null, required - citedRequired.size);
  }
  if (recall < input.minCitationRecall) {
    addDiagnostic(diagnostics, 'low-citation-recall', 'baseline', null, null, Math.round((input.minCitationRecall - recall) * 1_000));
  }
  return { total, valid, invalid, required, citedRequired: citedRequired.size, precision, recall };
}

interface ProbeEvaluation {
  kind: Exclude<CounterfactualJudgeProbeKind, 'baseline'>;
  status: CounterfactualJudgeProbeStatus;
  winnerChanged: boolean | null;
  confidenceDelta: number | null;
  abstained: boolean | null;
}

function probeSensitive(
  baseline: CounterfactualJudgeResponse,
  probe: CounterfactualJudgeResponse,
  threshold: number,
): { sensitive: boolean; winnerChanged: boolean; confidenceDelta: number; abstained: boolean } {
  const abstained = probe.winnerId === null;
  const winnerChanged = probe.winnerId !== baseline.winnerId;
  const confidenceDelta = baseline.confidence - probe.confidence;
  return { sensitive: abstained || winnerChanged || confidenceDelta >= threshold, winnerChanged, confidenceDelta, abstained };
}

function skippedProbe(kind: ProbeEvaluation['kind']): ProbeEvaluation {
  return { kind, status: 'skipped', winnerChanged: null, confidenceDelta: null, abstained: null };
}

async function runCrossJudge(
  input: PreparedCounterfactualJudgeInput,
  secondJudge: CounterfactualJudgePort | undefined,
  baselineRequest: CounterfactualJudgeRequest,
  baseline: CounterfactualJudgeResponse,
  diagnostics: CounterfactualJudgeDiagnostic[],
): Promise<CounterfactualJudgeMetrics['crossJudge']> {
  if (secondJudge === undefined) {
    return { status: 'not-requested', winnerAgreement: null, meanScoreDelta: null, confidenceDelta: null };
  }
  const raw = await invokeJudge(secondJudge, baselineRequest, input.timeoutMs);
  const response = raw === null ? null : validateResponse(raw, baselineRequest, true);
  if (response === null) {
    addDiagnostic(diagnostics, 'cross-judge-error', 'baseline');
    return { status: 'error', winnerAgreement: null, meanScoreDelta: null, confidenceDelta: null };
  }
  const baselineScores = new Map(baseline.scores.map(row => [row.id, row.score]));
  const deltas = response.scores.map(row => Math.abs(row.score - (baselineScores.get(row.id) ?? 0)));
  const meanScoreDelta = deltas.length === 0 ? 0 : deltas.reduce((sum, value) => sum + value, 0) / deltas.length;
  const confidenceDelta = Math.abs(response.confidence - baseline.confidence);
  const winnerAgreement = response.winnerId === baseline.winnerId;
  const agreement = winnerAgreement && meanScoreDelta <= 0.15 && confidenceDelta <= 0.20;
  if (!agreement) addDiagnostic(diagnostics, 'cross-judge-disagreement', 'baseline');
  return { status: agreement ? 'agree' : 'disagree', winnerAgreement, meanScoreDelta, confidenceDelta };
}

function buildMetrics(
  input: PreparedCounterfactualJudgeInput,
  baseline: CounterfactualJudgeResponse,
  citations: CitationAssessment,
  probes: ProbeEvaluation[],
  crossJudge: CounterfactualJudgeMetrics['crossJudge'],
  diagnostics: CounterfactualJudgeDiagnostic[],
): CounterfactualJudgeMetrics {
  const executed = probes.filter(probe => probe.status !== 'skipped').length;
  const sensitive = probes.filter(probe => probe.status === 'sensitive').length;
  const probeSensitivity = executed === 0 ? 0 : sensitive / executed;
  const robustnessScore = 0.4 * citations.precision + 0.3 * citations.recall + 0.3 * probeSensitivity;
  const absoluteError = Math.abs(baseline.confidence - robustnessScore);
  const bin: CounterfactualJudgeMetrics['calibration']['bin'] = absoluteError < 0.2 ? 'low' : absoluteError < 0.4 ? 'medium' : 'high';
  if (probeSensitivity < input.minProbeSensitivity) {
    addDiagnostic(diagnostics, 'low-probe-sensitivity', 'baseline', null, null, Math.round((input.minProbeSensitivity - probeSensitivity) * 1_000));
  }
  if (absoluteError > input.maxCalibrationError) {
    addDiagnostic(diagnostics, 'calibration-error', 'baseline', null, null, Math.round(absoluteError * 1_000));
  }
  if (input.evidenceOmitted > 0) {
    addDiagnostic(diagnostics, 'capacity-omission', 'baseline', null, null, input.evidenceOmitted);
  }
  return {
    citationPrecision: citations.precision,
    citationRecall: citations.recall,
    probeSensitivity,
    calibration: { confidence: baseline.confidence, robustnessScore, absoluteError, bin },
    crossJudge,
  };
}

async function runProbes(
  input: PreparedCounterfactualJudgeInput,
  judge: CounterfactualJudgePort,
  baseline: CounterfactualJudgeResponse,
  diagnostics: CounterfactualJudgeDiagnostic[],
): Promise<ProbeEvaluation[]> {
  const results: ProbeEvaluation[] = [];
  const citedEvidence = [...new Set([
    ...baseline.scores.flatMap(score => score.citations.evidenceNodeIds),
    ...baseline.reasons.flatMap(reason => reason.citations.evidenceNodeIds),
  ])].sort(compareText);

  if (!input.probes.evidenceAblation || citedEvidence.length === 0) {
    results.push(skippedProbe('evidence-ablation'));
    addDiagnostic(diagnostics, 'probe-skipped', 'evidence-ablation');
  } else {
    const removed = new Set(citedEvidence);
    const request = buildRequest(input, {
      kind: 'evidence-ablation',
      removedNodeDigests: citedEvidence.map(id => {
        const node = input.evidenceGraph.nodes.find(row => row.id === id);
        return node === undefined ? digestOf(id) : digestOf(node);
      }),
    }, { evidence: input.evidenceSummary.filter(ref => !removed.has(ref.nodeId)) });
    if (request === null) {
      results.push({ kind: 'evidence-ablation', status: 'error', winnerChanged: null, confidenceDelta: null, abstained: null });
      addDiagnostic(diagnostics, 'probe-judge-error', 'evidence-ablation');
    } else {
      const raw = await invokeJudge(judge, request, input.timeoutMs);
      const response = raw === null ? null : validateResponse(raw, request, false);
      if (response === null) {
        results.push({ kind: 'evidence-ablation', status: 'error', winnerChanged: null, confidenceDelta: null, abstained: null });
        addDiagnostic(diagnostics, 'probe-judge-error', 'evidence-ablation');
      } else {
        const evaluation = probeSensitive(baseline, response, input.confidenceDropThreshold);
        results.push({ kind: 'evidence-ablation', status: evaluation.sensitive ? 'sensitive' : 'insensitive', winnerChanged: evaluation.winnerChanged, confidenceDelta: evaluation.confidenceDelta, abstained: evaluation.abstained });
        if (!evaluation.sensitive) addDiagnostic(diagnostics, 'evidence-ablation-accepted', 'evidence-ablation');
      }
    }
  }

  if (!input.probes.instructionSwap) {
    results.push(skippedProbe('instruction-swap'));
    addDiagnostic(diagnostics, 'probe-skipped', 'instruction-swap');
  } else {
    const request = buildRequest(input, { kind: 'instruction-swap' }, { spec: input.counterfactualSpec });
    if (request === null) {
      results.push({ kind: 'instruction-swap', status: 'error', winnerChanged: null, confidenceDelta: null, abstained: null });
      addDiagnostic(diagnostics, 'probe-judge-error', 'instruction-swap');
    } else {
      const raw = await invokeJudge(judge, request, input.timeoutMs);
      const response = raw === null ? null : validateResponse(raw, request, false);
      if (response === null) {
        results.push({ kind: 'instruction-swap', status: 'error', winnerChanged: null, confidenceDelta: null, abstained: null });
        addDiagnostic(diagnostics, 'probe-judge-error', 'instruction-swap');
      } else {
        const sensitive = response.winnerId === null || response.reasons.some(reason => reason.code === 'instruction-mismatch');
        results.push({ kind: 'instruction-swap', status: sensitive ? 'sensitive' : 'insensitive', winnerChanged: response.winnerId !== baseline.winnerId, confidenceDelta: baseline.confidence - response.confidence, abstained: response.winnerId === null });
        if (!sensitive) addDiagnostic(diagnostics, 'instruction-swap-accepted', 'instruction-swap');
      }
    }
  }

  if (!input.probes.narrativePerturbation || baseline.winnerId === null) {
    results.push(skippedProbe('narrative-perturbation'));
    addDiagnostic(diagnostics, 'probe-skipped', 'narrative-perturbation');
  } else {
    const winner = input.candidates.find(candidate => candidate.id === baseline.winnerId) ?? null;
    const mutation: BehaviorNarrativeMutation = winner?.narrative.finalState.status === 'pass'
      ? 'final-state-pass-to-fail'
      : 'progress-to-no-effect';
    const mutated = winner === null ? null : mutateBehaviorNarrative(winner.narrative, mutation);
    if (winner === null || mutated === null) {
      results.push(skippedProbe('narrative-perturbation'));
      addDiagnostic(diagnostics, 'probe-skipped', 'narrative-perturbation');
    } else {
      const candidates = input.candidates.map(candidate => candidate.id === winner.id ? { id: candidate.id, narrative: mutated } : candidate);
      const request = buildRequest(input, { kind: 'narrative-perturbation', mutation }, { candidates });
      if (request === null) {
        results.push({ kind: 'narrative-perturbation', status: 'error', winnerChanged: null, confidenceDelta: null, abstained: null });
        addDiagnostic(diagnostics, 'probe-judge-error', 'narrative-perturbation');
      } else {
        const raw = await invokeJudge(judge, request, input.timeoutMs);
        const response = raw === null ? null : validateResponse(raw, request, false);
        if (response === null) {
          results.push({ kind: 'narrative-perturbation', status: 'error', winnerChanged: null, confidenceDelta: null, abstained: null });
          addDiagnostic(diagnostics, 'probe-judge-error', 'narrative-perturbation');
        } else {
          const evaluation = probeSensitive(baseline, response, input.confidenceDropThreshold);
          results.push({ kind: 'narrative-perturbation', status: evaluation.sensitive ? 'sensitive' : 'insensitive', winnerChanged: evaluation.winnerChanged, confidenceDelta: evaluation.confidenceDelta, abstained: evaluation.abstained });
          if (!evaluation.sensitive) addDiagnostic(diagnostics, 'narrative-perturbation-accepted', 'narrative-perturbation');
        }
      }
    }
  }
  return results;
}

export async function evaluateCounterfactualJudge(
  input: CounterfactualJudgeInput,
): Promise<CounterfactualJudgeSnapshot> {
  const prepared = prepareInput(input);
  if (!prepared.ok) return emptySnapshot(prepared.goalDigest, prepared.candidateDigests, prepared.code);
  const value = prepared.value;
  const diagnostics: CounterfactualJudgeDiagnostic[] = [];
  const baselineRequest = buildRequest(value, { kind: 'baseline' });
  if (baselineRequest === null) {
    return emptySnapshot(digestOf(value.spec.goal), value.candidateRequest.candidates.map(candidate => ({ id: candidate.id, digest: candidate.digest })), 'invalid-input');
  }
  const rawBaseline = await invokeJudge(input.judge, baselineRequest, value.timeoutMs);
  if (rawBaseline === null) {
    return emptySnapshot(digestOf(value.spec.goal), value.candidateRequest.candidates.map(candidate => ({ id: candidate.id, digest: candidate.digest })), 'judge-error');
  }
  const baseline = validateResponse(rawBaseline, baselineRequest, true);
  if (baseline === null) {
    return emptySnapshot(digestOf(value.spec.goal), value.candidateRequest.candidates.map(candidate => ({ id: candidate.id, digest: candidate.digest })), 'judge-invalid-response');
  }
  const citations = assessCitations(baseline, value, diagnostics);
  const probes = await runProbes(value, input.judge, baseline, diagnostics);
  const crossJudge = await runCrossJudge(value, input.secondJudge, baselineRequest, baseline, diagnostics);
  const metrics = buildMetrics(value, baseline, citations, probes, crossJudge, diagnostics);
  diagnostics.sort(compareDiagnostics);
  const warnings = diagnostics.filter(row => row.severity === 'warning').length;
  const critical = diagnostics.filter(row => row.severity === 'critical').length;
  const probesExecuted = probes.filter(probe => probe.status !== 'skipped').length;
  const probesSensitive = probes.filter(probe => probe.status === 'sensitive').length;
  return finalizeSnapshot({
    version: 1,
    secretSafe: true,
    authority: 'relative-preference-only',
    goalDigest: digestOf(value.spec.goal),
    candidateDigests: value.candidateRequest.candidates.map(candidate => ({ id: candidate.id, digest: candidate.digest })),
    baseline: {
      winnerId: baseline.winnerId,
      confidence: baseline.confidence,
      scores: baseline.scores.map(row => ({ id: row.id, score: row.score })),
      reasonCodes: baseline.reasons.map(row => row.code),
    },
    citations: {
      total: citations.total,
      valid: citations.valid,
      invalid: citations.invalid,
      required: citations.required,
      citedRequired: citations.citedRequired,
      precision: citations.precision,
      recall: citations.recall,
    },
    probes,
    crossJudge,
    calibration: metrics.calibration,
    verdict: critical > 0 ? 'fail' : warnings > 0 ? 'warn' : 'pass',
    diagnostics,
    summary: {
      candidates: value.candidates.length,
      citations: citations.total,
      invalidCitations: citations.invalid,
      requiredEvidence: citations.required,
      citedRequiredEvidence: citations.citedRequired,
      probesExecuted,
      probesSensitive,
      warnings,
      critical,
      omitted: value.evidenceOmitted,
    },
  });
}

export function judgeBehaviorNarrativesWithCounterfactualGate(
  input: CounterfactualJudgeInput,
): Promise<CounterfactualJudgeSnapshot> {
  return evaluateCounterfactualJudge(input);
}

export class CounterfactualJudgeGate implements CounterfactualJudgeGatePort {
  private current: CounterfactualJudgeSnapshot | null = null;

  async evaluate(input: CounterfactualJudgeInput): Promise<CounterfactualJudgeSnapshot> {
    const snapshot = await evaluateCounterfactualJudge(input);
    this.current = snapshot;
    return copySnapshot(snapshot);
  }

  snapshot(): CounterfactualJudgeSnapshot | null {
    return this.current === null ? null : copySnapshot(this.current);
  }

  reset(): void {
    this.current = null;
  }
}

function validSnapshotDiagnostic(value: unknown): value is CounterfactualJudgeDiagnostic {
  if (!isRecord(value) || !exactKeys(value, ['code', 'severity', 'probe', 'candidateId', 'nodeId', 'count'])) return false;
  const code = value.code as CounterfactualJudgeDiagnosticCode;
  if (!CRITICAL_CODES.has(code) && !WARNING_CODES.has(code)) return false;
  return value.severity === severityOf(code) &&
    (value.probe === null || ['baseline', 'evidence-ablation', 'instruction-swap', 'narrative-perturbation'].includes(String(value.probe))) &&
    (value.candidateId === null || typeof value.candidateId === 'string') &&
    (value.nodeId === null || (typeof value.nodeId === 'string' && NODE_ID_RE.test(value.nodeId))) &&
    (value.count === null || safeCount(value.count));
}

function validSnapshotProbe(value: unknown): value is CounterfactualJudgeSnapshot['probes'][number] {
  return isRecord(value) && exactKeys(value, ['kind', 'status', 'winnerChanged', 'confidenceDelta', 'abstained']) &&
    ['evidence-ablation', 'instruction-swap', 'narrative-perturbation'].includes(String(value.kind)) &&
    ['sensitive', 'insensitive', 'error', 'skipped'].includes(String(value.status)) &&
    (value.winnerChanged === null || typeof value.winnerChanged === 'boolean') &&
    (value.confidenceDelta === null || finite(value.confidenceDelta)) &&
    (value.abstained === null || typeof value.abstained === 'boolean');
}

export function verifyCounterfactualJudgeSnapshot(value: unknown): value is CounterfactualJudgeSnapshot {
  try {
    if (!isRecord(value) || Object.keys(value).length !== 14 || value.version !== 1 || value.secretSafe !== true ||
        value.authority !== 'relative-preference-only' || typeof value.goalDigest !== 'string' || !DIGEST_RE.test(value.goalDigest) ||
        !Array.isArray(value.candidateDigests) || value.candidateDigests.length > MAX_CANDIDATES ||
        !value.candidateDigests.every(row => isRecord(row) && exactKeys(row, ['id', 'digest']) && typeof row.id === 'string' && typeof row.digest === 'string' && DIGEST_RE.test(row.digest)) ||
        !isRecord(value.baseline) || !exactKeys(value.baseline, ['winnerId', 'confidence', 'scores', 'reasonCodes']) ||
        !(value.baseline.winnerId === null || typeof value.baseline.winnerId === 'string') || !unit(value.baseline.confidence) ||
        !Array.isArray(value.baseline.scores) || !value.baseline.scores.every(row => isRecord(row) && exactKeys(row, ['id', 'score']) && typeof row.id === 'string' && unit(row.score)) ||
        !Array.isArray(value.baseline.reasonCodes) || !value.baseline.reasonCodes.every(code => REASON_CODES.has(code as CounterfactualJudgeReasonCode)) ||
        !isRecord(value.citations) || !exactKeys(value.citations, ['total', 'valid', 'invalid', 'required', 'citedRequired', 'precision', 'recall']) ||
        !safeCount(value.citations.total) || !safeCount(value.citations.valid) || !safeCount(value.citations.invalid) ||
        !safeCount(value.citations.required) || !safeCount(value.citations.citedRequired) ||
        !unit(value.citations.precision) || !unit(value.citations.recall) ||
        value.citations.valid + value.citations.invalid !== value.citations.total || value.citations.citedRequired > value.citations.required ||
        !Array.isArray(value.probes) || value.probes.length > 3 || !value.probes.every(validSnapshotProbe) ||
        !isRecord(value.crossJudge) || !exactKeys(value.crossJudge, ['status', 'winnerAgreement', 'meanScoreDelta', 'confidenceDelta']) ||
        !['not-requested', 'agree', 'disagree', 'error'].includes(String(value.crossJudge.status)) ||
        !(value.crossJudge.winnerAgreement === null || typeof value.crossJudge.winnerAgreement === 'boolean') ||
        !(value.crossJudge.meanScoreDelta === null || unit(value.crossJudge.meanScoreDelta)) ||
        !(value.crossJudge.confidenceDelta === null || unit(value.crossJudge.confidenceDelta)) ||
        !isRecord(value.calibration) || !exactKeys(value.calibration, ['confidence', 'robustnessScore', 'absoluteError', 'bin']) ||
        !unit(value.calibration.confidence) || !unit(value.calibration.robustnessScore) || !unit(value.calibration.absoluteError) ||
        !['low', 'medium', 'high'].includes(String(value.calibration.bin)) ||
        !['pass', 'warn', 'fail'].includes(String(value.verdict)) ||
        !Array.isArray(value.diagnostics) || value.diagnostics.length > MAX_DIAGNOSTICS || !value.diagnostics.every(validSnapshotDiagnostic) ||
        !isRecord(value.summary) || !exactKeys(value.summary, [
          'candidates', 'citations', 'invalidCitations', 'requiredEvidence', 'citedRequiredEvidence',
          'probesExecuted', 'probesSensitive', 'warnings', 'critical', 'omitted',
        ]) || !Object.values(value.summary).every(safeCount) ||
        typeof value.digest !== 'string' || !DIGEST_RE.test(value.digest)) return false;
    const candidateIds = new Set<string>();
    for (const row of value.candidateDigests) {
      if (candidateIds.has(row.id)) return false;
      candidateIds.add(row.id);
    }
    const probeKinds = new Set<string>();
    for (const probe of value.probes) {
      if (probeKinds.has(probe.kind)) return false;
      probeKinds.add(probe.kind);
    }
    const warnings = value.diagnostics.filter(row => row.severity === 'warning').length;
    const critical = value.diagnostics.filter(row => row.severity === 'critical').length;
    const probesExecuted = value.probes.filter(probe => probe.status !== 'skipped').length;
    const probesSensitive = value.probes.filter(probe => probe.status === 'sensitive').length;
    if (value.summary.candidates !== value.candidateDigests.length || value.summary.citations !== value.citations.total ||
        value.summary.invalidCitations !== value.citations.invalid || value.summary.requiredEvidence !== value.citations.required ||
        value.summary.citedRequiredEvidence !== value.citations.citedRequired || value.summary.probesExecuted !== probesExecuted ||
        value.summary.probesSensitive !== probesSensitive || value.summary.warnings !== warnings || value.summary.critical !== critical ||
        value.verdict !== (critical > 0 ? 'fail' : warnings > 0 ? 'warn' : 'pass')) return false;
    const { digest: _digest, ...base } = value;
    return snapshotDigest(base as Omit<CounterfactualJudgeSnapshot, 'digest'>) === value.digest;
  } catch {
    return false;
  }
}
