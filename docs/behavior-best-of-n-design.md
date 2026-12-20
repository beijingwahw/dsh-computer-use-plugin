# Isolated Behavior Best-of-N Orchestration Design

## Goal

Provide the safe orchestration shell for Agent S3-style wide scaling: run multiple bounded rollouts, compress them into secret-safe behavior narratives, and ask an injected judge for a relative preference.

The default is **serial live execution**. Parallel rollout is rejected unless the host explicitly declares isolated snapshots. The API never starts a desktop, browser, VM, container, training job, or action executor itself.

## Public API

```ts
interface BehaviorRolloutRequest {
  candidateId: string;
  goal: string;
  successCriteria: string[];
  isolationSnapshotId?: string;
  signal?: AbortSignal;
}

interface BehaviorRolloutOutput {
  result: PilotResult;
  finalState?: FinalStateObservation;
}

interface BehaviorRolloutPort {
  run(request: BehaviorRolloutRequest):
    | BehaviorRolloutOutput
    | Promise<BehaviorRolloutOutput>;
}

interface BehaviorBestOfNRequest {
  goal: string;
  successCriteria: string[];
  rollouts: number;
  concurrency?: number;
  isolation?: {
    mode: 'isolated-snapshots';
    namespace: string;
    allowConcurrent: boolean;
  };
  runner: BehaviorRolloutPort;
  judge: BehaviorNarrativeJudgePort;
  timeoutMs?: number;
}

interface BehaviorBestOfNJudgment {
  winnerId: string;
  confidence: number;
  scores: Array<{ id: string; score: number }>;
  reasonCodes: string[];
  concerns: string[];
  candidateDigests: Array<{ id: string; digest: string }>;
  digest: string;
}

interface BehaviorBestOfNResult {
  version: 1;
  goalDigest: string;
  candidateCount: number;
  completedCount: number;
  failedCount: number;
  concurrency: number;
  isolation: 'serial-live' | 'isolated-snapshots';
  candidates: Array<{
    id: string;
    digest: string;
    phase: string;
    steps: number;
    durationMs: number;
  }>;
  failures: Array<{
    id: string;
    code: 'timeout' | 'runner-error' | 'invalid-result' | 'narrative-invalid';
  }>;
  judgment: BehaviorBestOfNJudgment | null;
  successDeclared: false;
  authority: 'relative-preference-only';
  digest: string;
}
```

`runBehaviorBestOfN(request)` returns a result or `null` for invalid configuration.

## Isolation rules

- `rollouts` is 2–8; `concurrency` defaults to 1 and is bounded to 1–8.
- `concurrency > 1` requires:
  - `isolation.mode === 'isolated-snapshots'`;
  - `isolation.allowConcurrent === true`;
  - a non-empty, control-free namespace of at most 128 characters.
- Each candidate receives a deterministic `isolationSnapshotId` of `namespace:candidateId`.
- The API validates the declaration, not the VM/container implementation. Hosts remain responsible for actual isolation.
- Without an isolation declaration, execution is serial and labelled `serial-live`.

## Execution bounds

- Default per-candidate timeout is 30 seconds, bounded to 1–120 seconds.
- The runner receives an `AbortSignal`; a non-cooperative runner is abandoned at the deadline.
- Worker-pool concurrency never exceeds the validated bound.
- Candidate output slots are deterministic regardless of completion order.
- Runner exceptions, timeouts, malformed results, and invalid narratives become secret-safe failure records.

## Judgment

- Successful candidates are converted with `buildBehaviorNarrative` and must pass `verifyBehaviorNarrative`.
- Fewer than two valid candidates produces `judgment: null`.
- The injected judge receives only candidate IDs and verified secret-safe narratives.
- The public judgment omits raw goal text and mirrors the judge's relative preference fields.
- The result always contains `successDeclared: false` and `authority: 'relative-preference-only'`.

## Secret safety

The result contains only:

- goal SHA-256 digest;
- candidate IDs and narrative digests;
- phase, step count, and duration;
- closed failure codes;
- judge scores, reason codes, concerns, and candidate digests.

Raw trajectories, action payloads, typed text, notes, screenshots, final-state evidence, session IDs, surfaces, paths, and approval tokens never enter the result.

## Evidence boundary

Focused tests prove serial defaults, isolation gating, bounded concurrency, timeout/failure handling, deterministic output, secret safety, and published-dist imports. They do not prove rollout quality, judge quality, VM isolation, or task success. Real paired A/B remains required before any production auto-selection policy.
