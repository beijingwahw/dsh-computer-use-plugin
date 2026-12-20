// Isolated Behavior Narrative Judge: compare secret-safe narratives only.
// Relative preference is not task success, authorization, or computer use.
import { canonicalDigest as digest } from '../contentDigest';
import { isUnit as unit } from '../dialects/numbers';
import { isRecord } from '../dialects/recordShape';
import { compareText as compareCodePoints } from '../dialects/textOrder';
import {
  verifyBehaviorNarrative,
  type BehaviorNarrative,
  type BehaviorNarrativeCheckpoint,
  type BehaviorNarrativeFailure,
  type BehaviorNarrativeStep,
} from './behaviorNarrative';

export interface BehaviorNarrativeCandidate {
  id: string;
  narrative: BehaviorNarrative;
}

export interface BehaviorNarrativeJudgeCandidate {
  id: string;
  digest: string;
  phase: string;
  steps: number;
  durationMs: number;
  retainedSteps: number;
  truncated: boolean;
  stepsOmitted: number;
  actions: BehaviorNarrativeStep[];
  actionsOmitted: number;
  failures: BehaviorNarrativeFailure[];
  actionCounts: BehaviorNarrative['actionCounts'];
  finalState: {
    status: BehaviorNarrative['finalState']['status'];
    checkpoints: BehaviorNarrativeCheckpoint[];
    partialScore: BehaviorNarrative['finalState']['partialScore'];
  };
}

export interface BehaviorNarrativeJudgeRequest {
  version: 1;
  goal: string;
  candidates: BehaviorNarrativeJudgeCandidate[];
  rules: {
    compareOnly: true;
    successAuthority: 'independent-final-state-only';
    liveDesktopConcurrency: false;
  };
}

export interface BehaviorNarrativeJudgePort {
  judge(
    request: BehaviorNarrativeJudgeRequest,
    options?: { signal?: AbortSignal },
  ): unknown | Promise<unknown>;
}

export interface BehaviorNarrativeJudgment {
  version: 1;
  goal: string;
  winnerId: string;
  confidence: number;
  scores: Array<{ id: string; score: number }>;
  reasonCodes: string[];
  concerns: string[];
  candidateDigests: Array<{ id: string; digest: string }>;
  successDeclared: false;
  authority: 'relative-preference-only';
  digest: string;
}

export interface BehaviorNarrativeJudgeOptions {
  timeoutMs?: number;
}

const MIN_CANDIDATES = 2;
const MAX_CANDIDATES = 8;
const MAX_ACTIONS = 64;
const MAX_FAILURES = 32;
const MAX_CHECKPOINTS = 64;
const MAX_ACTION_COUNTS = 64;
const MAX_REASON_CODES = 8;
const DEFAULT_TIMEOUT_MS = 5_000;
const MAX_TIMEOUT_MS = 30_000;
const CONTROL_RE = /[\u0000-\u001f\u007f]/;
const REASON_CODES = new Set([
  'more-observed-progress', 'fewer-failures', 'better-final-state', 'lower-risk',
  'lower-cost', 'more-verified-dispatches', 'tie',
]);
const CONCERNS = [
  'dispatch-unverified', 'final-state-error', 'final-state-fail', 'has-error',
  'has-regression', 'no-final-state', 'reported-progress-no-frame-change',
  'reported-progress-unverified', 'truncated-trajectory',
] as const;

function cleanId(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const id = value.normalize('NFKC').trim();
  return id !== '' && id.length <= 64 && !CONTROL_RE.test(id) ? id : null;
}

function boundedTimeout(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return DEFAULT_TIMEOUT_MS;
  return Math.min(MAX_TIMEOUT_MS, Math.max(1, Math.floor(value)));
}

function normalizeCandidates(candidates: readonly BehaviorNarrativeCandidate[]): BehaviorNarrativeCandidate[] | null {
  if (!Array.isArray(candidates) || candidates.length < MIN_CANDIDATES || candidates.length > MAX_CANDIDATES) return null;
  const out: BehaviorNarrativeCandidate[] = [];
  const ids = new Set<string>();
  let goal: string | null = null;
  for (const candidate of candidates) {
    if (!isRecord(candidate)) return null;
    const id = cleanId(candidate.id);
    if (id === null || ids.has(id) || !verifyBehaviorNarrative(candidate.narrative)) return null;
    if (goal === null) goal = candidate.narrative.goal;
    else if (goal !== candidate.narrative.goal) return null;
    ids.add(id);
    out.push({ id, narrative: candidate.narrative });
  }
  return out.sort((a, b) => compareCodePoints(a.id, b.id));
}

function requestCandidate(candidate: BehaviorNarrativeCandidate): BehaviorNarrativeJudgeCandidate {
  const narrative = candidate.narrative;
  const actions = narrative.actions.slice(-MAX_ACTIONS).map(step => ({
    index: step.index,
    kind: step.kind,
    target: step.target,
    outcome: step.outcome,
    effect: step.effect,
    riskTier: step.riskTier,
    physicalDispatches: step.physicalDispatches,
    frameChanged: step.frameChanged,
    at: step.at,
  }));
  const failures = narrative.failures.slice(-MAX_FAILURES).map(failure => ({
    index: failure.index,
    kind: failure.kind,
    target: failure.target,
    outcome: failure.outcome,
    effect: failure.effect,
    at: failure.at,
  }));
  return {
    id: candidate.id,
    digest: narrative.digest,
    phase: narrative.phase,
    steps: narrative.steps,
    durationMs: narrative.durationMs,
    retainedSteps: narrative.retainedSteps,
    truncated: narrative.truncated,
    stepsOmitted: narrative.stepsOmitted,
    actions,
    actionsOmitted: Math.max(0, narrative.actions.length - actions.length),
    failures,
    actionCounts: narrative.actionCounts.slice(0, MAX_ACTION_COUNTS).map(row => ({
      kind: row.kind,
      outcome: row.outcome,
      count: row.count,
    })),
    finalState: {
      status: narrative.finalState.status,
      checkpoints: narrative.finalState.checkpoints.slice(0, MAX_CHECKPOINTS).map(checkpoint => ({
        index: checkpoint.index,
        kind: checkpoint.kind,
        status: checkpoint.status,
        evidenceLength: checkpoint.evidenceLength,
      })),
      partialScore: narrative.finalState.partialScore === null ? null : {
        passed: narrative.finalState.partialScore.passed,
        total: narrative.finalState.partialScore.total,
        score: narrative.finalState.partialScore.score,
      },
    },
  };
}

export function buildBehaviorNarrativeJudgeRequest(
  candidates: readonly BehaviorNarrativeCandidate[],
): BehaviorNarrativeJudgeRequest | null {
  const normalized = normalizeCandidates(candidates);
  if (normalized === null) return null;
  return {
    version: 1,
    goal: normalized[0]!.narrative.goal,
    candidates: normalized.map(requestCandidate),
    rules: {
      compareOnly: true,
      successAuthority: 'independent-final-state-only',
      liveDesktopConcurrency: false,
    },
  };
}

function deriveConcerns(candidates: readonly BehaviorNarrativeCandidate[]): string[] {
  const found = new Set<string>();
  for (const candidate of candidates) {
    const narrative = candidate.narrative;
    if (narrative.truncated) found.add('truncated-trajectory');
    if (narrative.finalState.status === null) found.add('no-final-state');
    else if (narrative.finalState.status === 'fail') found.add('final-state-fail');
    else if (narrative.finalState.status === 'error') found.add('final-state-error');
    for (const step of [...narrative.actions, ...narrative.failures]) {
      if (step.effect === 'error') found.add('has-error');
      else if (step.effect === 'regression') found.add('has-regression');
      else if (step.effect === 'dispatch-unverified') found.add('dispatch-unverified');
      else if (step.effect === 'reported-progress-no-frame-change') found.add('reported-progress-no-frame-change');
      else if (step.effect === 'reported-progress-unverified') found.add('reported-progress-unverified');
    }
  }
  return CONCERNS.filter(concern => found.has(concern));
}

interface ValidJudgeResponse {
  winnerId: string;
  confidence: number;
  scores: Array<{ id: string; score: number }>;
  reasonCodes: string[];
}

function validateJudgeResponse(value: unknown, candidates: readonly BehaviorNarrativeCandidate[]): ValidJudgeResponse | null {
  if (!isRecord(value) || value.version !== 1 || typeof value.winnerId !== 'string' || !unit(value.confidence) ||
      !Array.isArray(value.scores) || value.scores.length !== candidates.length ||
      !Array.isArray(value.reasonCodes) || value.reasonCodes.length < 1 || value.reasonCodes.length > MAX_REASON_CODES) return null;
  const ids = new Set(candidates.map(candidate => candidate.id));
  const seen = new Set<string>();
  const scores: Array<{ id: string; score: number }> = [];
  for (const row of value.scores) {
    if (!isRecord(row) || typeof row.id !== 'string' || !ids.has(row.id) || seen.has(row.id) || !unit(row.score)) return null;
    seen.add(row.id);
    scores.push({ id: row.id, score: row.score });
  }
  if (!ids.has(value.winnerId)) return null;
  const winnerScore = scores.find(row => row.id === value.winnerId)?.score ?? -1;
  if (scores.some(row => row.score > winnerScore)) return null;
  const reasons = new Set<string>();
  for (const code of value.reasonCodes) {
    if (typeof code !== 'string' || !REASON_CODES.has(code) || reasons.has(code)) return null;
    reasons.add(code);
  }
  return {
    winnerId: value.winnerId,
    confidence: value.confidence,
    scores: scores.sort((a, b) => compareCodePoints(a.id, b.id)),
    reasonCodes: [...reasons].sort(compareCodePoints),
  };
}

function judgmentDigest(value: Omit<BehaviorNarrativeJudgment, 'digest'>): string {
  return digest(value);
}

/** Compare isolated narratives; returns relative preference only, never success. */
export async function judgeBehaviorNarratives(
  candidates: readonly BehaviorNarrativeCandidate[],
  judge: BehaviorNarrativeJudgePort,
  options: BehaviorNarrativeJudgeOptions = {},
): Promise<BehaviorNarrativeJudgment | null> {
  try {
    if (!judge || typeof judge.judge !== 'function') return null;
    const normalized = normalizeCandidates(candidates);
    if (normalized === null) return null;
    const request = buildBehaviorNarrativeJudgeRequest(normalized);
    if (request === null) return null;
    const controller = new AbortController();
    const timeoutMs = boundedTimeout(options.timeoutMs);
    let timer: ReturnType<typeof setTimeout> | null = null;
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new Error('behavior narrative judge timeout'));
      }, timeoutMs);
    });
    const invoked = Promise.resolve().then(() => judge.judge(request, { signal: controller.signal }));
    const response = await Promise.race([invoked, timeout]).catch(() => null);
    if (timer !== null) clearTimeout(timer);
    if (response === null) return null;
    const valid = validateJudgeResponse(response, normalized);
    if (valid === null) return null;
    const judgment: Omit<BehaviorNarrativeJudgment, 'digest'> = {
      version: 1,
      goal: request.goal,
      winnerId: valid.winnerId,
      confidence: valid.confidence,
      scores: valid.scores,
      reasonCodes: valid.reasonCodes,
      concerns: deriveConcerns(normalized),
      candidateDigests: normalized.map(candidate => ({ id: candidate.id, digest: candidate.narrative.digest })),
      successDeclared: false,
      authority: 'relative-preference-only',
    };
    return { ...judgment, digest: judgmentDigest(judgment) };
  } catch {
    return null;
  }
}
