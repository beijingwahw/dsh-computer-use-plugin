# Failure-to-Curriculum Proposal Design

## Goal

Turn failed, secret-safe autonomy trajectories into deterministic curriculum **proposals** for later isolated environment construction and training. The API is inspired by UI-TARS-2's data flywheel, Agent S3's behavior narratives, and Agent S4's held-out selection discipline.

It never builds an environment, trains a model, executes an action, changes a route, or declares a task successful.

## Public API

```ts
interface FailureCurriculumSource {
  narrative: BehaviorNarrative;
  audit?: EvidenceGraphAuditSummary;
  trust?: TrajectoryTrustReport;
}

interface FailureCurriculumRequest {
  sources: readonly FailureCurriculumSource[];
  seed: string;
  maxTasks?: number;
  validationRatio?: number;
  minPriority?: number;
}

interface FailureCurriculumTask {
  id: string;
  archetype:
    | 'grounding-recovery'
    | 'state-tracking'
    | 'verification-recovery'
    | 'hybrid-routing'
    | 'long-horizon-replanning';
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

interface FailureCurriculumProposal {
  version: 1;
  seedDigest: string;
  tasks: FailureCurriculumTask[];
  split: { train: number; validation: number };
  audit: {
    sourceCount: number;
    generatedCount: number;
    selectedCount: number;
    truncated: boolean;
    archetypes: Record<FailureCurriculumTask['archetype'], number>;
  };
  digest: string;
}
```

`proposeFailureCurriculum(request)` returns a proposal or `null`.

## Source validation and secret safety

- 1–32 sources; every narrative must pass `verifyBehaviorNarrative`.
- Optional audit/trust reports must have valid version and SHA-256 digest shape.
- Source digests must be unique; duplicate narratives are rejected.
- Raw goal text, summary text, target labels, typed text, payloads, notes, screenshots, raw evidence, session IDs, surfaces, and paths never enter the proposal.
- Only closed enums, action kinds, outcome/effect counts, diagnostic codes, violation codes, digests, and numeric features are used.

## Archetype rules

A source may propose multiple archetypes:

- `grounding-recovery`: `dispatch-unverified`, `reported-progress-unverified`, `no-change`, or repeated click/drag failure.
- `state-tracking`: long trajectory, truncation, cross-session/surface evidence, future-evidence omission, or task-state trust violations.
- `verification-recovery`: final-state fail/error/unavailable, unresolved conflict, causal cycle, expired-active evidence, or final-state/evidence trust violations.
- `hybrid-routing`: at least three distinct physical action families.
- `long-horizon-replanning`: at least 20 steps, at least five failure signals, or repeated regression/error.

Titles and checkpoint labels are fixed closed strings. They are curriculum intentions, not claims that a concrete verifier or environment already exists.

## Deterministic split and aggregation

- Each source is assigned to `train` or `validation` by SHA-256 of `seedDigest + sourceDigest`.
- Default validation ratio is 25%, bounded to 5–50%.
- A source never appears in both splits.
- Candidates are merged only within the same split and archetype.
- Merged tasks union bounded focus sets, retain all source digests, and use maximum difficulty and priority.
- Task IDs are deterministic from seed digest, split, archetype, and sorted source digests.

## Scoring

Priority starts from an archetype base and increases with:

- critical trust violations;
- critical evidence diagnostics;
- final-state fail/error;
- regression/error signals;
- trajectory length;
- truncation.

Priority is clamped to `[0,1]`. Difficulty is `1..5` from action-family diversity, log-scaled trajectory length, critical diagnostics, and truncation. `minPriority` defaults to `0` and is bounded to `[0,1]`.

## Bounds and output

- Default 16 tasks, hard maximum 64.
- Focus sets are capped at 8 action kinds, 16 failure signals, 16 evidence diagnostics, and 16 trust violations.
- Tasks are sorted by split, descending priority, descending difficulty, then ID.
- The audit reports generated vs selected counts and truncation.
- The proposal digest covers all task and audit fields.

## Evidence boundary

Focused tests prove deterministic generation, source-level split isolation, secret safety, bounds, malformed-input rejection, and published-dist imports. They do not prove that generated curricula improve task success. Real environment construction, training, paired A/B, and benchmark-integrity review remain separate future work.
