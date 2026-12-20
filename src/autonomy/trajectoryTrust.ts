// Cross-source trajectory trust gate: deterministic consistency checks only.
// It never replaces constitution, approval, freshness, surface, lifecycle, or
// independent final-state authority.
import { canonicalDigest as digest } from '../contentDigest';
import { compareText as compareCodePoints } from '../dialects/textOrder';
import type { GoalPhase, GoalSpec } from './goalState';
import type { PilotResult, StepRecord } from './autoPilot';
import type { TaskStateSnapshot } from './taskState';
import {
  verifyBehaviorNarrative,
  type BehaviorNarrative,
} from './behaviorNarrative';
import type { EvidenceGraphAuditSummary } from '../evidenceGraphAudit';
import type { FinalStateObservation } from './runtime.deps';

export type TrajectoryTrustViolationCode =
  | 'final-state-pass-required'
  | 'task-state-missing'
  | 'task-state-revision-zero'
  | 'task-state-phase-mismatch'
  | 'task-state-criteria-mismatch'
  | 'task-state-unmet-criteria'
  | 'task-state-final-mismatch'
  | 'task-state-checkpoint-failure'
  | 'behavior-narrative-missing'
  | 'behavior-narrative-invalid'
  | 'behavior-narrative-phase-mismatch'
  | 'behavior-narrative-steps-mismatch'
  | 'behavior-narrative-final-mismatch'
  | 'progress-without-physical-dispatch'
  | 'progress-dispatch-unknown'
  | 'behavior-dispatch-unverified'
  | 'behavior-progress-no-frame-change'
  | 'evidence-audit-missing'
  | 'evidence-audit-invalid'
  | 'evidence-graph-empty'
  | 'evidence-audit-critical'
  | 'evidence-unresolved-conflict'
  | 'evidence-causal-cycle'
  | 'evidence-expired-active'
  | 'evidence-cross-session-causal'
  | 'evidence-cross-surface-causal'
  | 'evidence-future-omitted'
  | 'trust-gate-error';

export type TrajectoryTrustSource =
  | 'final-state'
  | 'task-state'
  | 'behavior-narrative'
  | 'evidence-graph'
  | 'trajectory'
  | 'gate';

export interface TrajectoryTrustViolation {
  code: TrajectoryTrustViolationCode;
  severity: 'critical' | 'warning' | 'info';
  source: TrajectoryTrustSource;
  refs: string[];
}

export interface TrajectoryTrustReport {
  version: 1;
  inputPhase: GoalPhase;
  finalPhase: GoalPhase;
  ok: boolean;
  violations: TrajectoryTrustViolation[];
  counts: { critical: number; warning: number; info: number };
  sources: {
    taskStateRevision: number | null;
    behaviorDigest: string | null;
    evidenceAuditDigest: string | null;
    finalStateStatus: FinalStateObservation['status'] | null;
  };
  digest: string;
}

export interface TrajectoryTrustInput {
  result: PilotResult;
  spec: GoalSpec;
  finalState?: FinalStateObservation;
  behaviorNarrative?: BehaviorNarrative | null;
}

const PHYSICAL_KINDS = new Set([
  'click', 'type', 'scroll', 'hotkey', 'drag', 'macro', 'recall_skill', 'switch_window', 'mcp_invoke', 'cli_invoke',
  'hold_key', 'hold_mouse', 'release_hold', 'release_all_holds',
]);
const MAX_VIOLATIONS = 256;
const DIGEST_RE = /^[0-9a-f]{64}$/;

function violation(
  code: TrajectoryTrustViolationCode,
  severity: TrajectoryTrustViolation['severity'],
  source: TrajectoryTrustSource,
  refs: readonly string[] = [],
): TrajectoryTrustViolation {
  return { code, severity, source, refs: [...new Set(refs)].sort(compareCodePoints) };
}

function compareViolations(a: TrajectoryTrustViolation, b: TrajectoryTrustViolation): number {
  return compareCodePoints(a.code, b.code) ||
    compareCodePoints(a.source, b.source) ||
    compareCodePoints(a.refs.join('\u0000'), b.refs.join('\u0000'));
}

function isPhysicalStep(step: StepRecord): boolean {
  return PHYSICAL_KINDS.has(step.action?.kind);
}

function taskStateChecks(
  violations: TrajectoryTrustViolation[],
  result: PilotResult,
  spec: GoalSpec,
  finalState: FinalStateObservation | undefined,
): TaskStateSnapshot | null {
  const state = result.taskState;
  if (state === undefined) {
    violations.push(violation('task-state-missing', 'critical', 'task-state'));
    return null;
  }
  if (state.revision === 0) violations.push(violation('task-state-revision-zero', 'critical', 'task-state'));
  if (state.phase !== result.phase) violations.push(violation('task-state-phase-mismatch', 'critical', 'task-state', [state.phase, result.phase]));
  const expected = spec.successCriteria;
  if (state.criteria.length !== expected.length || state.criteria.some((row, index) => row.index !== index || row.text !== expected[index])) {
    violations.push(violation('task-state-criteria-mismatch', 'critical', 'task-state', state.criteria.map(row => String(row.index))));
  }
  if (result.phase === 'achieved' && state.criteria.some(row => row.status !== 'met')) {
    violations.push(violation('task-state-unmet-criteria', 'critical', 'task-state', state.criteria.filter(row => row.status !== 'met').map(row => String(row.index))));
  }
  if (finalState?.status === 'pass' && state.finalStatus !== 'pass') {
    violations.push(violation('task-state-final-mismatch', 'critical', 'task-state'));
  }
  if (finalState?.status === 'pass') {
    const failed = state.checkpoints.filter(row => row.status === 'fail' || row.status === 'error');
    if (failed.length > 0) violations.push(violation('task-state-checkpoint-failure', 'critical', 'task-state', failed.map(row => row.id)));
  }
  return state;
}

function behaviorChecks(
  violations: TrajectoryTrustViolation[],
  result: PilotResult,
  finalState: FinalStateObservation | undefined,
  narrative: BehaviorNarrative | null | undefined,
): BehaviorNarrative | null {
  if (narrative == null) {
    violations.push(violation('behavior-narrative-missing', 'critical', 'behavior-narrative'));
    return null;
  }
  if (!verifyBehaviorNarrative(narrative)) {
    violations.push(violation('behavior-narrative-invalid', 'critical', 'behavior-narrative'));
    return null;
  }
  if (narrative.phase !== result.phase) violations.push(violation('behavior-narrative-phase-mismatch', 'critical', 'behavior-narrative'));
  if (narrative.steps !== result.steps || result.steps !== result.trajectory.length) {
    violations.push(violation('behavior-narrative-steps-mismatch', 'critical', 'behavior-narrative'));
  }
  if (narrative.finalState.status !== (finalState?.status ?? null)) {
    violations.push(violation('behavior-narrative-final-mismatch', 'critical', 'behavior-narrative'));
  }
  for (const step of narrative.actions) {
    if (step.outcome !== 'progress') continue;
    if (step.effect === 'dispatch-unverified') violations.push(violation('behavior-dispatch-unverified', 'critical', 'behavior-narrative', [String(step.index)]));
    else if (step.effect === 'reported-progress-no-frame-change') violations.push(violation('behavior-progress-no-frame-change', 'warning', 'behavior-narrative', [String(step.index)]));
  }
  return narrative;
}

function trajectoryChecks(violations: TrajectoryTrustViolation[], result: PilotResult): void {
  for (const step of result.trajectory) {
    if (step.outcome !== 'progress' || !isPhysicalStep(step)) continue;
    if (step.physicalDispatches === 0) {
      violations.push(violation('progress-without-physical-dispatch', 'critical', 'trajectory', [String(step.stepIndex)]));
    } else if (step.physicalDispatches == null) {
      violations.push(violation('progress-dispatch-unknown', 'warning', 'trajectory', [String(step.stepIndex)]));
    }
  }
}

function evidenceChecks(violations: TrajectoryTrustViolation[], result: PilotResult): EvidenceGraphAuditSummary | null {
  const audit = result.evidenceGraphAudit;
  if (audit === undefined) {
    violations.push(violation('evidence-audit-missing', 'critical', 'evidence-graph'));
    return null;
  }
  if (audit.version !== 1 || !DIGEST_RE.test(audit.digest)) {
    violations.push(violation('evidence-audit-invalid', 'critical', 'evidence-graph'));
    return null;
  }
  if (result.steps > 0 && audit.counts.nodes === 0) violations.push(violation('evidence-graph-empty', 'critical', 'evidence-graph'));
  for (const item of audit.diagnostics) {
    const refs = item.refs;
    if (item.severity === 'critical') violations.push(violation('evidence-audit-critical', 'critical', 'evidence-graph', refs));
    if (item.code === 'unresolved-conflict') violations.push(violation('evidence-unresolved-conflict', 'critical', 'evidence-graph', refs));
    else if (item.code === 'causal-cycle') violations.push(violation('evidence-causal-cycle', 'critical', 'evidence-graph', refs));
    else if (item.code === 'expired-active') violations.push(violation('evidence-expired-active', 'warning', 'evidence-graph', refs));
    else if (item.code === 'cross-session-causal') violations.push(violation('evidence-cross-session-causal', 'warning', 'evidence-graph', refs));
    else if (item.code === 'cross-surface-causal') violations.push(violation('evidence-cross-surface-causal', 'warning', 'evidence-graph', refs));
    else if (item.code === 'future-evidence-omitted') violations.push(violation('evidence-future-omitted', 'info', 'evidence-graph', refs));
  }
  return audit;
}

function reportDigest(report: Omit<TrajectoryTrustReport, 'digest'>): string {
  return digest(report);
}

function errorReport(inputPhase: GoalPhase): TrajectoryTrustReport {
  const violations = [violation('trust-gate-error', 'critical', 'gate')];
  const report: Omit<TrajectoryTrustReport, 'digest'> = {
    version: 1,
    inputPhase,
    finalPhase: inputPhase === 'achieved' ? 'failed' : inputPhase,
    ok: false,
    violations,
    counts: { critical: 1, warning: 0, info: 0 },
    sources: { taskStateRevision: null, behaviorDigest: null, evidenceAuditDigest: null, finalStateStatus: null },
  };
  return { ...report, digest: reportDigest(report) };
}

/** Evaluate cross-source consistency; critical violations veto achieved. */
export function evaluateTrajectoryTrust(input: TrajectoryTrustInput): TrajectoryTrustReport {
  const inputPhase = input?.result?.phase ?? 'failed';
  try {
    const violations: TrajectoryTrustViolation[] = [];
    if (inputPhase === 'achieved' && input.finalState?.status !== 'pass') {
      violations.push(violation('final-state-pass-required', 'critical', 'final-state'));
    }
    const state = taskStateChecks(violations, input.result, input.spec, input.finalState);
    const narrative = behaviorChecks(violations, input.result, input.finalState, input.behaviorNarrative);
    trajectoryChecks(violations, input.result);
    const audit = evidenceChecks(violations, input.result);
    violations.sort(compareViolations);
    const bounded = violations.slice(0, MAX_VIOLATIONS);
    const counts = { critical: 0, warning: 0, info: 0 };
    for (const item of bounded) counts[item.severity]++;
    const ok = counts.critical === 0;
    const report: Omit<TrajectoryTrustReport, 'digest'> = {
      version: 1,
      inputPhase,
      finalPhase: inputPhase === 'achieved' && !ok ? 'failed' : inputPhase,
      ok,
      violations: bounded,
      counts,
      sources: {
        taskStateRevision: state?.revision ?? null,
        behaviorDigest: narrative?.digest ?? null,
        evidenceAuditDigest: audit?.digest ?? null,
        finalStateStatus: input.finalState?.status ?? null,
      },
    };
    return { ...report, digest: reportDigest(report) };
  } catch {
    return errorReport(inputPhase);
  }
}
