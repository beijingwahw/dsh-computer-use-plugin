# Cross-Source Trajectory Trust Gate Design

## Goal

Add a deterministic, default-off consistency gate over the independent sources already produced by the autonomy stack:

- `GoalStateMachine` / `PilotResult` outcome;
- `TaskStateLedger` snapshot;
- `BehaviorNarrative`;
- `EvidenceGraphAudit` summary;
- host-provided independent `FinalStateObservation`.

The gate answers whether these sources agree before an `achieved` result is published. It does not replace the constitution, approval, freshness, surface, lifecycle, verifier ensemble, or final-state observer.

Research motivation: OSWorld 2.0 and OS-Omni show that local action success can diverge from long-horizon correctness; BenchJack shows that evaluator and agent-controlled evidence can diverge; Agent S3 shows that compressed trajectories are useful only when their facts remain trustworthy.

## Configuration and dependencies

New config `autonomyTrajectoryTrustGate=false`.

When enabled, `runPilotLoop` rejects configuration before any action unless all are present:

- `autonomyTaskStateLedger=true`;
- `autonomyEvidenceGraph=true`;
- `autonomyEvidenceGraphAudit=true`;
- a resolved independent `finalStateObserver` function.

`autonomyBehaviorNarrative` does not need to be enabled: the gate builds a temporary secret-safe narrative for verification even when the narrative is not exposed in the anchor.

## Input

```ts
interface TrajectoryTrustInput {
  result: PilotResult;
  spec: GoalSpec;
  finalState?: FinalStateObservation;
  behaviorNarrative?: BehaviorNarrative | null;
}
```

The gate reads only existing secret-safe snapshots plus the raw trajectory long enough to inspect action kind, outcome, and physical-dispatch count. It never copies raw action payloads, typed text, notes, screenshots, or final-state evidence into its report.

## Checks

Critical violations block an `achieved` publication:

- `final-state-pass-required`: achieved without independent final-state `pass`.
- `task-state-missing` / `task-state-revision-zero`.
- `task-state-phase-mismatch`.
- `task-state-criteria-mismatch`: ordered criterion text/count differs from the current spec.
- `task-state-unmet-criteria`: achieved while any criterion is not `met`.
- `task-state-final-mismatch`: independent pass but ledger final status is not pass.
- `task-state-checkpoint-failure`: independent pass but ledger contains fail/error checkpoints.
- `behavior-narrative-missing` / `behavior-narrative-invalid`.
- `behavior-narrative-phase-mismatch` / `behavior-narrative-steps-mismatch`.
- `behavior-narrative-final-mismatch`.
- `progress-without-physical-dispatch`: physical action reports progress with zero dispatches.
- `behavior-dispatch-unverified`: narrative records `dispatch-unverified` for a progress step.
- `evidence-audit-missing` / `evidence-graph-empty`.
- `evidence-audit-critical`: audit contains a critical diagnostic.
- `evidence-unresolved-conflict`.

Warning/info violations are reported but do not block alone:

- `progress-dispatch-unknown`;
- `behavior-progress-no-frame-change`;
- `evidence-expired-active`;
- `evidence-cross-session-causal`;
- `evidence-cross-surface-causal`;
- `evidence-future-omitted`;
- `evidence-causal-cycle` is critical because it indicates an invalid causal model.

## Output

```ts
interface TrajectoryTrustViolation {
  code: TrajectoryTrustViolationCode;
  severity: 'critical' | 'warning' | 'info';
  source: 'final-state' | 'task-state' | 'behavior-narrative' | 'evidence-graph' | 'trajectory';
  refs: string[];
}

interface TrajectoryTrustReport {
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
```

The report contains only closed codes, source labels, IDs, counts, digests, revision, and status enums. Violation order is deterministic.

## Autonomy integration

`runPilotLoop` evaluates the gate after `runAutonomousLoop` returns and before `PilotStore.finish`, evolution ingestion, and anchor construction.

- If the input phase is not `achieved`, the phase is unchanged; the report is still attached when enabled.
- If the input phase is `achieved` and the report has a critical violation, the published phase becomes `failed` and the summary is prefixed with a fixed trust-gate reason.
- The vetoed run never emits a success anchor or resume token.
- The report is exposed as `trajectory_trust` in successful, failed, and action-required anchors.
- No new `PilotEscalateReason` member is introduced; trust failure is a failed outcome, not a human-approval escalation.

## Failure boundary

- Missing dependencies fail closed before dispatch.
- Gate exceptions are converted to a critical `trust-gate-error` report; they never escape or accidentally allow achievement.
- Default-off behavior and historical anchor shape remain unchanged.
- The gate proves cross-source consistency only. It cannot prove that the independent observer is honest, that the VM is isolated, or that the task is truly complete.
