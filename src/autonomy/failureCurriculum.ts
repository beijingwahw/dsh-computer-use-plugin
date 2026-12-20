// Failure-to-curriculum proposals: deterministic, secret-safe, and proposal-only.
// Inspired by UI-TARS-2's data flywheel and Agent S3/S4 trajectory/held-out discipline.
import { canonicalDigest as digest } from '../contentDigest';
import { clampUnit, isUnit as unit, positiveLimit as boundedInt } from '../dialects/numbers';
import { compareText as compareCodePoints } from '../dialects/textOrder';
import { createHash } from 'node:crypto';
import {
  verifyBehaviorNarrative,
  type BehaviorNarrative,
  type BehaviorEffect,
} from './behaviorNarrative';
import type { EvidenceGraphAuditDiagnosticCode, EvidenceGraphAuditSummary } from '../evidenceGraphAudit';
import type { TrajectoryTrustReport, TrajectoryTrustViolationCode } from './trajectoryTrust';

export type FailureCurriculumArchetype =
  | 'grounding-recovery'
  | 'state-tracking'
  | 'verification-recovery'
  | 'hybrid-routing'
  | 'long-horizon-replanning';

export interface FailureCurriculumSource {
  narrative: BehaviorNarrative;
  audit?: EvidenceGraphAuditSummary;
  trust?: TrajectoryTrustReport;
}

export interface FailureCurriculumRequest {
  sources: readonly FailureCurriculumSource[];
  seed: string;
  maxTasks?: number;
  validationRatio?: number;
  minPriority?: number;
}

export interface FailureCurriculumTask {
  id: string;
  archetype: FailureCurriculumArchetype;
  title: string;
  difficulty: 1 | 2 | 3 | 4 | 5;
  priority: number;
  split: 'train' | 'validation';
  focus: {
    actionKinds: string[];
    failureSignals: string[];
    evidenceDiagnostics: string[];
    trustViolations: string[];
  };
  checkpoints: string[];
  sourceDigests: string[];
  reasonCodes: string[];
}

export interface FailureCurriculumProposal {
  version: 1;
  seedDigest: string;
  tasks: FailureCurriculumTask[];
  split: { train: number; validation: number };
  audit: {
    sourceCount: number;
    generatedCount: number;
    selectedCount: number;
    truncated: boolean;
    archetypes: Record<FailureCurriculumArchetype, number>;
  };
  digest: string;
}

interface NormalizedSource {
  narrative: BehaviorNarrative;
  audit?: EvidenceGraphAuditSummary;
  trust?: TrajectoryTrustReport;
  split: 'train' | 'validation';
  actionKinds: string[];
  failureSignals: string[];
  evidenceDiagnostics: EvidenceGraphAuditDiagnosticCode[];
  trustViolations: TrajectoryTrustViolationCode[];
  criticalEvidence: boolean;
  criticalTrust: boolean;
}

interface CandidateSeed {
  archetype: FailureCurriculumArchetype;
  priority: number;
  difficulty: 1 | 2 | 3 | 4 | 5;
  reasonCodes: string[];
}

const MAX_SOURCES = 32;
const DEFAULT_MAX_TASKS = 16;
const MAX_TASKS = 64;
const MAX_ACTION_KINDS = 8;
const MAX_FOCUS_SIGNALS = 16;
const DIGEST_RE = /^[0-9a-f]{64}$/;
const ACTION_KIND_RE = /^[a-z][a-z0-9_-]{0,63}$/i;
const CONTROL_RE = /[\u0000-\u001f\u007f]/;
const PHYSICAL_KINDS = new Set([
  'click', 'type', 'scroll', 'hotkey', 'drag', 'macro', 'recall_skill', 'switch_window', 'mcp_invoke', 'cli_invoke',
  'hold_key', 'hold_mouse', 'release_hold', 'release_all_holds',
]);
const FAILURE_EFFECTS = new Set<BehaviorEffect>([
  'dispatch-unverified', 'reported-progress-unverified', 'reported-progress-no-frame-change',
  'no-change', 'regression', 'error',
]);
const EVIDENCE_CODES = new Set<EvidenceGraphAuditDiagnosticCode>([
  'edge-before-endpoint', 'expired-active', 'unresolved-conflict', 'cross-session-causal',
  'cross-surface-causal', 'causal-cycle', 'future-evidence-omitted', 'audit-truncated',
]);
const TRUST_CODES = new Set<TrajectoryTrustViolationCode>([
  'final-state-pass-required', 'task-state-missing', 'task-state-revision-zero',
  'task-state-phase-mismatch', 'task-state-criteria-mismatch', 'task-state-unmet-criteria',
  'task-state-final-mismatch', 'task-state-checkpoint-failure', 'behavior-narrative-missing',
  'behavior-narrative-invalid', 'behavior-narrative-phase-mismatch', 'behavior-narrative-steps-mismatch',
  'behavior-narrative-final-mismatch', 'progress-without-physical-dispatch', 'progress-dispatch-unknown',
  'behavior-dispatch-unverified', 'behavior-progress-no-frame-change', 'evidence-audit-missing',
  'evidence-audit-invalid', 'evidence-graph-empty', 'evidence-audit-critical',
  'evidence-unresolved-conflict', 'evidence-causal-cycle', 'evidence-expired-active',
  'evidence-cross-session-causal', 'evidence-cross-surface-causal', 'evidence-future-omitted',
  'trust-gate-error',
]);
const ARCHETYPES: readonly FailureCurriculumArchetype[] = [
  'grounding-recovery', 'state-tracking', 'verification-recovery',
  'hybrid-routing', 'long-horizon-replanning',
];
const TITLES: Record<FailureCurriculumArchetype, string> = {
  'grounding-recovery': 'Recover grounding after unverified or ineffective actions',
  'state-tracking': 'Preserve long-horizon state across frames and sessions',
  'verification-recovery': 'Resolve conflicting or failing final-state evidence',
  'hybrid-routing': 'Choose among mixed physical action families safely',
  'long-horizon-replanning': 'Replan after repeated long-horizon failure signals',
};
const CHECKPOINTS: Record<FailureCurriculumArchetype, string[]> = {
  'grounding-recovery': ['target-regrounded', 'effect-observed', 'no-blind-retry'],
  'state-tracking': ['state-reconciled', 'constraints-retained', 'history-bounded'],
  'verification-recovery': ['conflict-resolved', 'independent-final-state', 'failure-not-hidden'],
  'hybrid-routing': ['capability-available', 'fallback-explicit', 'safety-gates-preserved'],
  'long-horizon-replanning': ['failure-classified', 'plan-revised', 'budget-respected'],
};
const BASE_PRIORITY: Record<FailureCurriculumArchetype, number> = {
  'grounding-recovery': 0.72,
  'state-tracking': 0.76,
  'verification-recovery': 0.84,
  'hybrid-routing': 0.68,
  'long-horizon-replanning': 0.78,
};

function cleanSeed(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const seed = value.normalize('NFKC').trim();
  return seed !== '' && seed.length <= 256 && !CONTROL_RE.test(seed) ? seed : null;
}

function cleanActionKinds(narrative: BehaviorNarrative): string[] {
  const counts = new Map<string, number>();
  for (const row of narrative.actionCounts) {
    if (!ACTION_KIND_RE.test(row.kind)) continue;
    counts.set(row.kind, (counts.get(row.kind) ?? 0) + row.count);
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || compareCodePoints(a[0], b[0]))
    .slice(0, MAX_ACTION_KINDS)
    .map(([kind]) => kind);
}

function cleanFailureSignals(narrative: BehaviorNarrative): string[] {
  const found = new Set<string>();
  for (const row of [...narrative.actions, ...narrative.failures]) {
    if (FAILURE_EFFECTS.has(row.effect)) found.add(row.effect);
    if (row.outcome === 'regress') found.add('regression');
    if (row.outcome === 'error') found.add('error');
  }
  return [...found].sort(compareCodePoints).slice(0, MAX_FOCUS_SIGNALS);
}

function cleanEvidenceCodes(source: FailureCurriculumSource): EvidenceGraphAuditDiagnosticCode[] {
  if (source.audit === undefined) return [];
  return [...new Set(source.audit.diagnostics
    .map(item => item.code)
    .filter((code): code is EvidenceGraphAuditDiagnosticCode => EVIDENCE_CODES.has(code)))]
    .sort(compareCodePoints)
    .slice(0, MAX_FOCUS_SIGNALS);
}

function cleanTrustCodes(source: FailureCurriculumSource): TrajectoryTrustViolationCode[] {
  if (source.trust === undefined) return [];
  return [...new Set(source.trust.violations
    .map(item => item.code)
    .filter((code): code is TrajectoryTrustViolationCode => TRUST_CODES.has(code)))]
    .sort(compareCodePoints)
    .slice(0, MAX_FOCUS_SIGNALS);
}

function splitFor(seedDigest: string, sourceDigest: string, validationRatio: number): 'train' | 'validation' {
  const value = createHash('sha256').update(seedDigest).update('\u0000').update(sourceDigest).digest().readUInt32BE(0);
  return value / 0x1_0000_0000 < validationRatio ? 'validation' : 'train';
}

function normalizeSource(
  source: FailureCurriculumSource,
  seedDigest: string,
  validationRatio: number,
): NormalizedSource | null {
  if (!source || typeof source !== 'object' || !verifyBehaviorNarrative(source.narrative)) return null;
  if (source.audit !== undefined && (source.audit.version !== 1 || !DIGEST_RE.test(source.audit.digest))) return null;
  if (source.trust !== undefined && (source.trust.version !== 1 || !DIGEST_RE.test(source.trust.digest))) return null;
  const evidenceDiagnostics = cleanEvidenceCodes(source);
  const trustViolations = cleanTrustCodes(source);
  return {
    narrative: source.narrative,
    ...(source.audit !== undefined ? { audit: source.audit } : {}),
    ...(source.trust !== undefined ? { trust: source.trust } : {}),
    split: splitFor(seedDigest, source.narrative.digest, validationRatio),
    actionKinds: cleanActionKinds(source.narrative),
    failureSignals: cleanFailureSignals(source.narrative),
    evidenceDiagnostics,
    trustViolations,
    criticalEvidence: source.audit?.diagnostics.some(item => item.severity === 'critical') ?? false,
    criticalTrust: source.trust?.violations.some(item => item.severity === 'critical') ?? false,
  };
}

function hasAny(values: readonly string[], expected: readonly string[]): boolean {
  return expected.some(value => values.includes(value));
}

function candidatesFor(source: NormalizedSource): CandidateSeed[] {
  const narrative = source.narrative;
  const signals = source.failureSignals;
  const evidence = source.evidenceDiagnostics;
  const trust = source.trustViolations;
  const out: CandidateSeed[] = [];
  const physicalFamilies = source.actionKinds.filter(kind => PHYSICAL_KINDS.has(kind));
  const clickDragFailures = [...narrative.actions, ...narrative.failures]
    .filter(row => (row.kind === 'click' || row.kind === 'drag') && row.effect !== 'observed-change').length;
  const repeatedRegression = signals.filter(signal => signal === 'regression' || signal === 'error').length;
  const critical = source.criticalEvidence || source.criticalTrust;
  const finalFailure = narrative.finalState.status === 'fail' || narrative.finalState.status === 'error' || narrative.finalState.status === 'unavailable';
  const difficultyBase = 1 +
    Math.min(2, Math.floor(Math.log2(narrative.steps + 1))) +
    Math.min(1, Math.max(0, physicalFamilies.length - 1)) +
    (critical ? 1 : 0) +
    (narrative.truncated ? 1 : 0);
  const difficulty = Math.min(5, difficultyBase) as 1 | 2 | 3 | 4 | 5;
  const priority = clampUnit(BASE_PRIORITY['long-horizon-replanning'] +
    (source.criticalTrust ? 0.15 : 0) +
    (source.criticalEvidence ? 0.15 : 0) +
    (finalFailure ? 0.1 : 0) +
    Math.min(0.12, repeatedRegression * 0.03) +
    Math.min(0.1, narrative.steps / 200) +
    (narrative.truncated ? 0.05 : 0));
  const add = (archetype: FailureCurriculumArchetype, reasons: string[]): void => {
    out.push({
      archetype,
      difficulty,
      priority: clampUnit(BASE_PRIORITY[archetype] + (priority - BASE_PRIORITY['long-horizon-replanning'])),
      reasonCodes: [...new Set(reasons)].sort(compareCodePoints),
    });
  };

  if (hasAny(signals, ['dispatch-unverified', 'reported-progress-unverified', 'no-change']) || clickDragFailures >= 2) {
    add('grounding-recovery', ['unverified-grounding', 'ineffective-action']);
  }
  if (narrative.steps >= 12 || narrative.truncated ||
      hasAny(evidence, ['cross-session-causal', 'cross-surface-causal', 'future-evidence-omitted']) ||
      trust.some(code => code.startsWith('task-state-'))) {
    add('state-tracking', ['long-trajectory', 'state-consistency-risk']);
  }
  if (finalFailure || hasAny(evidence, ['unresolved-conflict', 'causal-cycle', 'expired-active', 'edge-before-endpoint']) ||
      trust.some(code => code.startsWith('final-state-') || code.startsWith('evidence-'))) {
    add('verification-recovery', ['final-state-risk', 'evidence-consistency-risk']);
  }
  if (physicalFamilies.length >= 3) add('hybrid-routing', ['mixed-action-families']);
  if (narrative.steps >= 20 || signals.length >= 5 || repeatedRegression >= 2) {
    add('long-horizon-replanning', ['long-trajectory', 'repeated-failure']);
  }
  return out;
}

function mergeCandidate(
  current: FailureCurriculumTask | undefined,
  candidate: CandidateSeed,
  source: NormalizedSource,
  seedDigest: string,
): FailureCurriculumTask {
  if (current === undefined) {
    const sourceDigests = [source.narrative.digest];
    const id = `curriculum:${digest([seedDigest, source.split, candidate.archetype, sourceDigests]).slice(0, 20)}`;
    return {
      id,
      archetype: candidate.archetype,
      title: TITLES[candidate.archetype],
      difficulty: candidate.difficulty,
      priority: candidate.priority,
      split: source.split,
      focus: {
        actionKinds: [...source.actionKinds],
        failureSignals: [...source.failureSignals],
        evidenceDiagnostics: [...source.evidenceDiagnostics],
        trustViolations: [...source.trustViolations],
      },
      checkpoints: [...CHECKPOINTS[candidate.archetype]],
      sourceDigests,
      reasonCodes: [...candidate.reasonCodes],
    };
  }
  current.difficulty = Math.max(current.difficulty, candidate.difficulty) as FailureCurriculumTask['difficulty'];
  current.priority = Math.max(current.priority, candidate.priority);
  current.focus.actionKinds = [...new Set([...current.focus.actionKinds, ...source.actionKinds])].sort(compareCodePoints).slice(0, MAX_ACTION_KINDS);
  current.focus.failureSignals = [...new Set([...current.focus.failureSignals, ...source.failureSignals])].sort(compareCodePoints).slice(0, MAX_FOCUS_SIGNALS);
  current.focus.evidenceDiagnostics = [...new Set([...current.focus.evidenceDiagnostics, ...source.evidenceDiagnostics])].sort(compareCodePoints).slice(0, MAX_FOCUS_SIGNALS);
  current.focus.trustViolations = [...new Set([...current.focus.trustViolations, ...source.trustViolations])].sort(compareCodePoints).slice(0, MAX_FOCUS_SIGNALS);
  current.sourceDigests = [...new Set([...current.sourceDigests, source.narrative.digest])].sort(compareCodePoints);
  current.reasonCodes = [...new Set([...current.reasonCodes, ...candidate.reasonCodes])].sort(compareCodePoints);
  current.id = `curriculum:${digest([seedDigest, current.split, current.archetype, current.sourceDigests]).slice(0, 20)}`;
  return current;
}

function proposalDigest(proposal: Omit<FailureCurriculumProposal, 'digest'>): string {
  return digest(proposal);
}

/** Generate held-out curriculum proposals without building environments or executing tasks. */
export function proposeFailureCurriculum(request: FailureCurriculumRequest): FailureCurriculumProposal | null {
  try {
    if (!request || typeof request !== 'object' || !Array.isArray(request.sources) ||
        request.sources.length < 1 || request.sources.length > MAX_SOURCES) return null;
    const seed = cleanSeed(request.seed);
    if (seed === null) return null;
    const seedDigest = digest(seed);
    const maxTasks = boundedInt(request.maxTasks, DEFAULT_MAX_TASKS, MAX_TASKS);
    const validationRatio = request.validationRatio === undefined ? 0.25 : request.validationRatio;
    const minPriority = request.minPriority === undefined ? 0 : request.minPriority;
    if (!unit(validationRatio) || validationRatio < 0.05 || validationRatio > 0.5 || !unit(minPriority)) return null;

    const sources: NormalizedSource[] = [];
    const seen = new Set<string>();
    for (const raw of request.sources) {
      const source = normalizeSource(raw, seedDigest, validationRatio);
      if (source === null || seen.has(source.narrative.digest)) return null;
      seen.add(source.narrative.digest);
      sources.push(source);
    }

    const merged = new Map<string, FailureCurriculumTask>();
    let generatedCount = 0;
    for (const source of sources) {
      for (const candidate of candidatesFor(source)) {
        generatedCount++;
        const key = `${source.split}\u0000${candidate.archetype}`;
        merged.set(key, mergeCandidate(merged.get(key), candidate, source, seedDigest));
      }
    }
    const selected = [...merged.values()]
      .filter(task => task.priority >= minPriority)
      .sort((a, b) => (a.split === b.split ? 0 : a.split === 'train' ? -1 : 1) ||
        b.priority - a.priority || b.difficulty - a.difficulty || compareCodePoints(a.id, b.id));
    const tasks = selected.slice(0, maxTasks);
    const archetypes = Object.fromEntries(ARCHETYPES.map(archetype => [archetype, 0])) as Record<FailureCurriculumArchetype, number>;
    for (const task of tasks) archetypes[task.archetype]++;
    const proposal: Omit<FailureCurriculumProposal, 'digest'> = {
      version: 1,
      seedDigest,
      tasks,
      split: {
        train: tasks.filter(task => task.split === 'train').length,
        validation: tasks.filter(task => task.split === 'validation').length,
      },
      audit: {
        sourceCount: sources.length,
        generatedCount,
        selectedCount: tasks.length,
        truncated: tasks.length < selected.length,
        archetypes,
      },
    };
    return { ...proposal, digest: proposalDigest(proposal) };
  } catch {
    return null;
  }
}
