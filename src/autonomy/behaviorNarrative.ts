// Frontier Behavior Narrative: compact, deterministic, secret-safe trajectory view.
// Inspired by Agent S3's Behavior Judge, this module does not judge success. It
// preserves action/outcome/frame-change facts for auditors, custom policies and
// future isolated best-of-N selection without copying raw screenshots or text.
import { finiteOr as finite, positiveLimit as boundedInt, safeCount } from '../dialects/numbers';
import { isRecord } from '../dialects/recordShape';
import { createHash } from 'node:crypto';
import type { PilotResult, StepRecord } from './autoPilot';
import type { FinalStateObservation } from './runtime.deps';

export type BehaviorEffect =
  | 'observed-change'
  | 'reported-progress-no-frame-change'
  | 'reported-progress-unverified'
  | 'no-change'
  | 'regression'
  | 'error'
  | 'dispatch-unverified';

export interface BehaviorNarrativeStep {
  index: number;
  kind: string;
  target: string;
  outcome: string;
  effect: BehaviorEffect;
  riskTier: string;
  physicalDispatches: number | null;
  frameChanged: boolean | null;
  at: number;
}

export interface BehaviorNarrativeFailure {
  index: number;
  kind: string;
  target: string;
  outcome: string;
  effect: BehaviorEffect;
  at: number;
}

export interface BehaviorNarrativeCheckpoint {
  index: number;
  kind: string;
  status: string;
  evidenceLength: number;
}

export interface BehaviorNarrative {
  version: 1;
  goal: string;
  phase: string;
  steps: number;
  durationMs: number;
  summary: string;
  retainedSteps: number;
  truncated: boolean;
  stepsOmitted: number;
  actions: BehaviorNarrativeStep[];
  failures: BehaviorNarrativeFailure[];
  actionCounts: Array<{ kind: string; outcome: string; count: number }>;
  finalState: {
    status: FinalStateObservation['status'] | null;
    checkpoints: BehaviorNarrativeCheckpoint[];
    partialScore: NonNullable<FinalStateObservation['partialScore']> | null;
  };
  digest: string;
}

export interface BehaviorNarrativeOptions {
  maxSteps?: number;
  maxFailures?: number;
  finalState?: FinalStateObservation | null;
  goal?: string;
}

export type BehaviorNarrativeMutation = 'final-state-pass-to-fail' | 'progress-to-no-effect';

const DEFAULT_MAX_STEPS = 128;
const DEFAULT_MAX_FAILURES = 32;
const MAX_STEPS = 512;
const MAX_FAILURES = 128;
const EFFECTS = new Set<BehaviorEffect>([
  'observed-change', 'reported-progress-no-frame-change', 'reported-progress-unverified',
  'no-change', 'regression', 'error', 'dispatch-unverified',
]);
const FINAL_STATUSES = new Set<FinalStateObservation['status']>(['pass', 'fail', 'unavailable', 'error']);

function finiteNonNegative(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function boundedText(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.length <= max;
}

function validStep(value: unknown): value is BehaviorNarrativeStep {
  return isRecord(value) && safeCount(value.index) && boundedText(value.kind, 64) &&
    boundedText(value.target, 256) && boundedText(value.outcome, 32) && EFFECTS.has(value.effect as BehaviorEffect) &&
    boundedText(value.riskTier, 32) && (value.physicalDispatches === null || safeCount(value.physicalDispatches)) &&
    (value.frameChanged === null || typeof value.frameChanged === 'boolean') && finiteNonNegative(value.at);
}

function validFailure(value: unknown): value is BehaviorNarrativeFailure {
  return isRecord(value) && safeCount(value.index) && boundedText(value.kind, 64) &&
    boundedText(value.target, 256) && boundedText(value.outcome, 32) && EFFECTS.has(value.effect as BehaviorEffect) &&
    finiteNonNegative(value.at);
}

function validCheckpoint(value: unknown): value is BehaviorNarrativeCheckpoint {
  return isRecord(value) && safeCount(value.index) && boundedText(value.kind, 128) &&
    boundedText(value.status, 32) && safeCount(value.evidenceLength);
}

function validPartialScore(value: unknown): value is NonNullable<BehaviorNarrative['finalState']['partialScore']> {
  return isRecord(value) && safeCount(value.passed) && safeCount(value.total) && value.passed <= value.total &&
    typeof value.score === 'number' && Number.isFinite(value.score) && value.score >= 0 && value.score <= 1;
}

function clip(value: unknown, max = 256): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function effectOf(step: StepRecord, previousDhash: string | null): { effect: BehaviorEffect; frameChanged: boolean | null } {
  const current = clip(step.snapshotDhash, 128) || null;
  const frameChanged = previousDhash !== null && current !== null ? previousDhash !== current : null;
  const dispatches = typeof step.physicalDispatches === 'number' && Number.isFinite(step.physicalDispatches)
    ? step.physicalDispatches
    : null;
  if (step.outcome === 'error') return { effect: 'error', frameChanged };
  if (step.outcome === 'regress') return { effect: 'regression', frameChanged };
  if (step.outcome === 'progress' && dispatches !== null && dispatches <= 0) return { effect: 'dispatch-unverified', frameChanged };
  if (step.outcome === 'no_effect') return { effect: 'no-change', frameChanged };
  if (frameChanged === true) return { effect: 'observed-change', frameChanged };
  if (frameChanged === false) return { effect: 'reported-progress-no-frame-change', frameChanged };
  return { effect: 'reported-progress-unverified', frameChanged };
}

function narrativeStep(step: StepRecord, previousDhash: string | null): BehaviorNarrativeStep {
  const { effect, frameChanged } = effectOf(step, previousDhash);
  return {
    index: Math.max(0, Math.floor(finite(step.stepIndex))),
    kind: clip(step.action?.kind, 64) || 'unknown',
    target: clip(step.action?.target?.label, 256),
    outcome: clip(step.outcome, 32) || 'unknown',
    effect,
    riskTier: clip(step.effectiveRiskTier ?? step.action?.riskTier, 32) || 'unknown',
    physicalDispatches: typeof step.physicalDispatches === 'number' && Number.isFinite(step.physicalDispatches)
      ? Math.max(0, Math.floor(step.physicalDispatches))
      : null,
    frameChanged,
    at: finite(step.at),
  };
}

function canonicalDigest(value: Omit<BehaviorNarrative, 'digest'>): string {
  const canonical = {
    version: value.version,
    goal: value.goal,
    phase: value.phase,
    steps: value.steps,
    durationMs: value.durationMs,
    summary: value.summary,
    retainedSteps: value.retainedSteps,
    truncated: value.truncated,
    stepsOmitted: value.stepsOmitted,
    actions: value.actions,
    failures: value.failures,
    actionCounts: value.actionCounts,
    finalState: value.finalState,
  };
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

export function buildBehaviorNarrative(
  result: PilotResult,
  options: BehaviorNarrativeOptions = {},
): BehaviorNarrative | null {
  if (!result || typeof result !== 'object' || !Array.isArray(result.trajectory)) return null;
  const maxSteps = boundedInt(options.maxSteps, DEFAULT_MAX_STEPS, MAX_STEPS);
  const maxFailures = boundedInt(options.maxFailures, DEFAULT_MAX_FAILURES, MAX_FAILURES);
  const trajectory = result.trajectory.filter((step): step is StepRecord =>
    Boolean(step && typeof step === 'object' && step.action && typeof step.action === 'object'));
  const all = trajectory.map((step, index) => narrativeStep(step, index > 0 ? clip(trajectory[index - 1]?.snapshotDhash, 128) || null : null));
  const retained = all.slice(-maxSteps);
  const failures = all.filter(step => step.outcome !== 'progress' || step.effect === 'dispatch-unverified' ||
    step.effect === 'reported-progress-no-frame-change').slice(-maxFailures).map(step => ({
    index: step.index,
    kind: step.kind,
    target: step.target,
    outcome: step.outcome,
    effect: step.effect,
    at: step.at,
  }));
  const counts = new Map<string, number>();
  for (const step of all) {
    const key = `${step.kind}\u0000${step.outcome}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const actionCounts = [...counts.entries()]
    .map(([key, count]) => {
      const [kind = 'unknown', outcome = 'unknown'] = key.split('\u0000');
      return { kind, outcome, count };
    })
    .sort((a, b) => b.count - a.count || a.kind.localeCompare(b.kind) || a.outcome.localeCompare(b.outcome));
  const finalState = options.finalState && typeof options.finalState === 'object' ? options.finalState : null;
  const checkpoints = finalState && Array.isArray(finalState.checkpoints)
    ? finalState.checkpoints.filter(check => check && Number.isInteger(check.index)).slice(0, 256).map(check => ({
        index: check.index,
        kind: clip(check.kind, 128) || 'unknown',
        status: clip(check.status, 32) || 'unknown',
        evidenceLength: typeof check.evidence === 'string' ? check.evidence.length : 0,
      }))
    : [];
  const partialScore = finalState?.partialScore && typeof finalState.partialScore === 'object'
    ? { ...finalState.partialScore }
    : null;
  const omitted = Math.max(0, all.length - retained.length);
  const summary = [
    `${clip(result.phase, 32) || 'unknown'} run`,
    `${all.length} step(s)`,
    `${retained.length} retained`,
    `${failures.length} failure/no-effect signal(s)`,
    finalState?.status ? `final-state=${finalState.status}` : 'final-state=unobserved',
  ].join('; ');
  const narrative: Omit<BehaviorNarrative, 'digest'> = {
    version: 1,
    goal: clip(options.goal, 2000),
    phase: clip(result.phase, 32) || 'unknown',
    steps: all.length,
    durationMs: Math.max(0, finite(result.durationMs)),
    summary,
    retainedSteps: retained.length,
    truncated: omitted > 0,
    stepsOmitted: omitted,
    actions: retained,
    failures,
    actionCounts,
    finalState: {
      status: finalState?.status ?? null,
      checkpoints,
      partialScore,
    },
  };
  return { ...narrative, digest: canonicalDigest(narrative) };
}

/** Create a deterministic counterfactual narrative and reseal its digest. */
export function mutateBehaviorNarrative(
  value: BehaviorNarrative,
  mutation: BehaviorNarrativeMutation,
): BehaviorNarrative | null {
  if (!verifyBehaviorNarrative(value)) return null;
  const next = structuredClone(value);
  if (mutation === 'final-state-pass-to-fail') {
    if (next.finalState.status !== 'pass') return null;
    next.finalState.status = 'fail';
    if (next.phase === 'achieved') next.phase = 'failed';
    for (const checkpoint of next.finalState.checkpoints) {
      if (checkpoint.status === 'pass') checkpoint.status = 'fail';
    }
    next.summary = next.summary.replace(/final-state=pass/g, 'final-state=fail');
  } else if (mutation === 'progress-to-no-effect') {
    const step = next.actions.find(row => row.outcome === 'progress');
    if (step === undefined) return null;
    const oldKind = step.kind;
    step.outcome = 'no_effect';
    step.effect = 'no-change';
    step.frameChanged = false;
    const failure = next.failures.find(row => row.index === step.index);
    if (failure !== undefined) {
      failure.outcome = 'no_effect';
      failure.effect = 'no-change';
    }
    const counts = new Map(next.actionCounts.map(row => [`${row.kind}\u0000${row.outcome}`, row.count]));
    const oldKey = `${oldKind}\u0000progress`;
    counts.set(oldKey, Math.max(0, (counts.get(oldKey) ?? 1) - 1));
    const newKey = `${oldKind}\u0000no_effect`;
    counts.set(newKey, (counts.get(newKey) ?? 0) + 1);
    next.actionCounts = [...counts.entries()]
      .filter(([, count]) => count > 0)
      .map(([key, count]) => {
        const [kind = 'unknown', outcome = 'unknown'] = key.split('\u0000');
        return { kind, outcome, count };
      })
      .sort((a, b) => b.count - a.count || a.kind.localeCompare(b.kind) || a.outcome.localeCompare(b.outcome));
  } else {
    return null;
  }
  const { digest: _digest, ...base } = next;
  next.digest = canonicalDigest(base);
  return verifyBehaviorNarrative(next) ? next : null;
}

/** Validate structure and digest before a narrative crosses a judge or audit boundary. */
export function verifyBehaviorNarrative(value: unknown): value is BehaviorNarrative {
  try {
    if (!isRecord(value) || value.version !== 1 || !boundedText(value.goal, 2_000) ||
        !boundedText(value.phase, 32) || !safeCount(value.steps) || !finiteNonNegative(value.durationMs) ||
        !boundedText(value.summary, 2_000) || !safeCount(value.retainedSteps) || typeof value.truncated !== 'boolean' ||
        !safeCount(value.stepsOmitted) || !Array.isArray(value.actions) || value.actions.length > MAX_STEPS ||
        !Array.isArray(value.failures) || value.failures.length > MAX_FAILURES ||
        !Array.isArray(value.actionCounts) || value.actionCounts.length > 1_024 ||
        !isRecord(value.finalState)) return false;
    if (value.retainedSteps !== value.actions.length || value.steps !== value.retainedSteps + value.stepsOmitted ||
        value.truncated !== (value.stepsOmitted > 0)) return false;
    if (!value.actions.every(validStep) || !value.failures.every(validFailure)) return false;
    let countTotal = 0;
    for (const row of value.actionCounts) {
      if (!isRecord(row) || !boundedText(row.kind, 64) || !boundedText(row.outcome, 32) ||
          !positiveSafeCount(row.count)) return false;
      countTotal += row.count;
    }
    if (countTotal !== value.steps) return false;
    const finalState = value.finalState;
    if (!(finalState.status === null || FINAL_STATUSES.has(finalState.status as FinalStateObservation['status'])) ||
        !Array.isArray(finalState.checkpoints) || finalState.checkpoints.length > 256 ||
        !finalState.checkpoints.every(validCheckpoint) ||
        !(finalState.partialScore === null || validPartialScore(finalState.partialScore))) return false;
    if (typeof value.digest !== 'string' || !/^[0-9a-f]{64}$/.test(value.digest)) return false;
    const narrative: Omit<BehaviorNarrative, 'digest'> = {
      version: 1,
      goal: value.goal,
      phase: value.phase,
      steps: value.steps,
      durationMs: value.durationMs,
      summary: value.summary,
      retainedSteps: value.retainedSteps,
      truncated: value.truncated,
      stepsOmitted: value.stepsOmitted,
      actions: value.actions,
      failures: value.failures,
      actionCounts: value.actionCounts as BehaviorNarrative['actionCounts'],
      finalState: finalState as unknown as BehaviorNarrative['finalState'],
    };
    return value.digest === canonicalDigest(narrative);
  } catch {
    return false;
  }
}

function positiveSafeCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
}
