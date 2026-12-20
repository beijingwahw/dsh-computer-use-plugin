# Evidence-Driven Harness Evolution Design

## Goal

Implement a deterministic, bounded, **proposal-only** harness evolution capability inspired by GUI-HARVEST. It consumes repeated, secret-safe GUI run evidence, identifies outcome-relevant failure patterns, maps them to closed harness-change intents, and validates predicted behavioral effects against candidate runs.

It never edits source, registers or activates an interface, changes a route, executes an action, calls a model, or declares task success.

Research basis:

- GUI-HARVEST, [arXiv:2610.00948](https://arxiv.org/abs/2610.00948): repeated rollouts, within-task comparison, cross-task failure clustering, pre-recorded predictions, and repeated validation around a frozen backbone.
- Freehand, [arXiv:2612.02442](https://arxiv.org/abs/2612.02442): harness decisions can dominate frontier-model behavior; changes must be evaluated rather than assumed beneficial.
- MemGUI-Bench, [arXiv:2602.06075](https://arxiv.org/abs/2602.06075): memory fidelity and cross-session learning require explicit evaluation.
- Lumine 2, [arXiv:2612.02332](https://arxiv.org/abs/2612.02332): long-session memory, not low-level control alone, is a recurring bottleneck.
- ScreenSpot-Efficiency, [arXiv:2611.41659](https://arxiv.org/abs/2611.41659): accuracy gains must be weighed against human-referenced latency and visual-token cost.

This repository adopts the governance pattern, not the papers' measured gains. No SOTA or automatic-evolution claim is made.

## Public API

```ts
interface HarnessRunEvidence {
  taskId: string;
  runId: string;
  harnessId: string;
  success: boolean;
  narrative: BehaviorNarrative;
  audit?: EvidenceGraphAuditSummary;
  trust?: TrajectoryTrustReport;
  cost: { steps: number; requests: number; tokens: number; durationMs: number };
}

interface HarnessFailurePattern {
  id: string;
  code:
    | 'ineffective-action-loop'
    | 'unverified-progress'
    | 'state-drift'
    | 'final-state-failure'
    | 'evidence-conflict'
    | 'excess-cost'
    | 'repeated-failure';
  actionKind: string | null;
  effect: BehaviorEffect | null;
  taskDigests: string[];
  runDigests: string[];
  targetDigests: string[];
  failedRuns: number;
  successfulRuns: number;
  confidence: number;
  reasonCodes: string[];
  digest: string;
}

interface HarnessChange {
  id: string;
  kind:
    | 'observation-policy'
    | 'grounding-recovery'
    | 'state-reconciliation'
    | 'verification-recovery'
    | 'termination-policy';
  operation:
    | 'bound-observation-budget'
    | 'bound-recovery-retry'
    | 'reconcile-before-dispatch'
    | 'require-effect-readback'
    | 'block-success-on-final-failure'
    | 'resolve-evidence-conflict'
    | 'stop-on-repeated-failure';
  parameters: Record<string, number | boolean>;
  predictedEffects: string[];
  regressionRisks: string[];
  sourcePatternIds: string[];
  digest: string;
}

interface HarnessEvolutionProposal {
  version: 1;
  seedDigest: string;
  baselineHarnessDigest: string;
  patterns: HarnessFailurePattern[];
  changes: HarnessChange[];
  audit: {
    runCount: number;
    taskCount: number;
    patternCount: number;
    changeCount: number;
    truncated: boolean;
    reasonCodes: string[];
  };
  digest: string;
}
```

`diagnoseHarnessRuns(runs, options)` returns validated patterns or `null`.

`proposeHarnessEvolution({ runs, seed, maxChanges, minPatternConfidence })` returns a proposal or `null`.

`evaluateHarnessEvolution({ baselineRuns, candidateRuns, proposal, validationTaskIds, minValidationGain, maxSearchRegression, maxCostRegression })` returns a secret-safe evaluation or `null`.

## Evidence validation

- 1–64 runs; task/run/harness identities are bounded normalized strings.
- A `(taskId, runId, harnessId)` tuple is unique.
- Every narrative must pass `verifyBehaviorNarrative`.
- Optional audit/trust reports require valid version and SHA-256 digest shape.
- `success` must equal `narrative.finalState.status === 'pass'`; unobserved or failed final state cannot be laundered into success.
- Cost counters are finite non-negative numbers; steps must match the narrative step count.
- Repeated runs of one task under one harness are treated as a joint evidence unit.
- Raw goals, summaries, target labels, typed text, payloads, notes, screenshots, paths, session IDs, and surfaces never enter output. Target identity is represented only by SHA-256 digest.

## Within-task diagnosis

For each task, the core compares failed and successful repeats when both exist:

- `ineffective-action-loop`: the same action kind and target digest repeats with `no-change`, `regression`, `error`, `dispatch-unverified`, or `reported-progress-no-frame-change`.
- `unverified-progress`: progress is reported without verified dispatch or frame change.
- `state-drift`: task-state trust violations or cross-session/surface/expired evidence diagnostics.
- `final-state-failure`: final state is fail/error/unavailable.
- `evidence-conflict`: unresolved conflict, causal cycle, or evidence trust violations.
- `excess-cost`: failed repeats exceed successful repeat cost by the configured ratio.
- `repeated-failure`: at least two failure signals occur in one run.

A mixed-outcome pattern is outcome-relevant only when failed-run presence is at least 50% and successful-run presence is at most 25%. All-failed tasks may still produce common patterns, but with lower confidence. Patterns cluster across tasks by code, action kind, and effect; target digests remain bounded evidence only.

## Change mapping

Mappings are closed and deterministic:

| Pattern | Change kind | Operation | Fixed bound |
| --- | --- | --- | --- |
| `ineffective-action-loop` | `grounding-recovery` | `bound-recovery-retry` | one retry, fresh observation required |
| `unverified-progress` | `verification-recovery` | `require-effect-readback` | independent readback required |
| `state-drift` | `state-reconciliation` | `reconcile-before-dispatch` | state revision match required |
| `final-state-failure` | `verification-recovery` | `block-success-on-final-failure` | independent final state required |
| `evidence-conflict` | `verification-recovery` | `resolve-evidence-conflict` | fail closed |
| `excess-cost` | `observation-policy` | `bound-observation-budget` | at most one extra observation |
| `repeated-failure` | `termination-policy` | `stop-on-repeated-failure` | stop after two consecutive failures |

Each change records predicted effects and regression risks before evaluation. Changes are proposals only; the host must implement and review any real harness edit separately.

## Evaluation

Baseline and candidate runs must cover the same task IDs with matching repeat counts. Candidate harness identity must differ from baseline. Search and validation task sets are explicit, disjoint, nonempty, and cover all tasks.

The evaluator checks:

- candidate search success does not regress beyond `maxSearchRegression`;
- candidate validation success improves by at least `minValidationGain`;
- candidate search/validation cost does not regress beyond `maxCostRegression`;
- every predicted behavioral effect is observed in candidate validation runs;
- candidate evidence remains structurally valid and secret-safe.

Without an explicit held-out validation split, prediction checks may run, but the verdict is `INCONCLUSIVE`; same-task replay is never reported as held-out generalization.

## Bounds and determinism

- Default 8 changes, hard maximum 32.
- Default minimum pattern confidence 0.55, bounded to `[0,1]`.
- Task/run/harness IDs, pattern sets, change sets, and reason codes are bounded.
- SHA-256 provides deterministic IDs and digests; no clock, locale ordering, network, model, or randomness is used.
- Proposal and evaluation digests cover all semantic fields.

## Real-artifact replay

The existing real Windows/GLM long-horizon A/B artifact is pinned by source digest `928e5d4c48d7b6eaf54fa15b5fbc7601069d5889768c19c403060d20962aebb7`. A zero-network adapter normalizes its recorded actions, outcomes, final state, requests, and tokens into verified narratives; unavailable duration is explicitly normalized to zero.

The baseline repeats produce `final-state-failure`, `repeated-failure`, and `ineffective-action-loop` at confidence 0.6. The proposal emits three closed changes, and all three pre-recorded predictions are observed in the stage-aware repeats as pattern counts 3→0. Because the artifact contains one task, evaluation remains `heldOut=false` and `INCONCLUSIVE`.

Evidence digest: `dc9154192c7b8a66bd88dd93440fc039381f540127e429847aa8c0423a1507ee`. See `bench/evidence/harness-evolution-real-replay/README.md`.

## Multi-case held-out replay

The multi-case Windows/GLM campaign adds a zero-network adapter at `bench/probe-harness-evolution-multi-case-replay.mjs`. It validates the complete source matrix, normalizes recorded production outcomes into verified `BehaviorNarrative` values, and keeps unavailable duration and physical-dispatch counts explicitly normalized to zero/null.

The proposal is generated from search baseline repeats only. Validation and sealed test tasks are supplied as the held-out set; test evidence never influences proposal generation or selection. The evaluator uses `maxCostRegression=0`, so increased steps, requests, or tokens block promotion even when success and prediction gates pass.

The replay evidence core separates `status=PASS` (complete, secret-safe, zero-network evidence with observed held-out predictions) from `promotionReady`. A cost-regression evaluation can therefore have valid evidence while `promotionReady=false`. This distinction prevents a governance PASS from being misread as net benefit or top-level goal completion.

The completed three-repeat campaign has source digest `fdbb2bd068a6fb3068ff08323f29ffa635094743c71981f8575f9767a4197ae0`. Search baseline repeats produce `final-state-failure`, `repeated-failure`, and `ineffective-action-loop`; the proposal digest is `1c8298c3feff7d492b94206a5e7f9b4fdf994bcbe602dfcd40c1e42fc0bc4574`. On held-out validation+test tasks, all three predictions are observed as counts `6→0`, search and validation success gates pass, but the strict cost gate fails. The evaluation digest is `9898171454c7cef58767a71342bbbee568a6da416e6a7d5e3b70d65971001f5f`, verdict `fail`, reason codes `cost-regression` and `held-out-validation`, with `promotionReady=false`. Replay evidence digest: `d6883cf106c442ecf5e893cc8acc1c1cea2b8384d90f71fff9700f1394e3b5f6`. See `bench/evidence/harness-evolution-multi-case-replay/README.md`.

A later three-arm campaign tested a separate default-off local grounding sufficiency gate rather than changing the harness-evolution proposal. It preserved 12/12 stage-aware success while reducing average requests from 11.75 to 1.00 and average tokens from 1703.08 to 222.00 on the same four-case fixture family. Evidence digest: `e2eaa5f80f01a555c111ff6a43aad3ee1b71c4b43b7908338179b34416a12221`. This mechanism-level cost result does not retroactively change the pinned two-arm harness-evaluation verdict, does not auto-promote the gate, and does not establish broad generalization or top-level goal completion. See `bench/evidence/autonomy-long-horizon-multi-case-local-grounding-ab/README.md`.

## Safety and evidence boundary

- No config flag is flipped and no production loop calls this API.
- No automatic source edit, registration, activation, routing, execution, training, or success declaration.
- The module does not replace approval, constitution, freshness, surface, Action Spine, compensation, provenance, verifier ensembles, or independent final-state authority.
- Focused tests prove deterministic diagnosis, secret safety, bounds, prediction checking, and fail-closed behavior. A real-evidence replay may prove that the governance core can consume existing Windows/GLM A/B artifacts; it does not prove new task-success gains, cross-platform behavior, broad generalization, or top-level goal completion.
