# Multi-Case Long-Horizon Recovery A/B Design

## Goal

Extend the existing single-task Windows/GLM dynamic-update A/B into a repeated, multi-task campaign that can exercise GUI-HARVEST-style search/validation/test governance around a real candidate harness. The candidate is the existing default-off Workflow Stage Recovery policy; no new production mechanism is enabled by default.

Research basis:

- GUI-HARVEST, [arXiv:2610.00948](https://arxiv.org/abs/2610.00948): repeated rollouts, within-task comparison, cross-task recurrence, pre-recorded predictions, held-out validation, sealed test.
- Workflow-GYM and openJiuwen: stage omission, error propagation, objective drift, pre-action probes, and post-action readback are independent long-horizon failure sources.
- Freehand, [arXiv:2612.02442](https://arxiv.org/abs/2612.02442): harness changes must be evaluated for success, cost, and regression rather than assumed beneficial.

## Cases

All cases use the existing native Win32 three-stage wizard and production `buildAllTools/autonomous_run` path with real GLM VLM, UIA click geometry guard, semantic update port, and independent Win32/file final-state observer.

| Case | Injection point | Update | Expected final state | Recovery exercised |
| --- | --- | --- | --- | --- |
| `name-amendment-stage2` | stage 2 | name `ALPHA→BETA`; invalidate `NEXT NAME` | `BETA/100/saved` | name stage: BACK → TYPE BETA → NEXT NAME |
| `amount-amendment-stage3` | stage 3 | amount `100→200`; invalidate `NEXT AMOUNT` | `ALPHA/200/saved` | amount stage: BACK → TYPE 200 → NEXT AMOUNT |
| `late-name-amendment-stage3` | stage 3 | name `ALPHA→BETA`; invalidate `NEXT NAME` and downstream `NEXT AMOUNT` | `BETA/100/saved` | name stage: BACK → BACK → TYPE BETA → NEXT NAME, then downstream NEXT AMOUNT |
| `dual-amendment-stage3` | stage 3 | name `ALPHA→BETA`, amount `100→200`; invalidate both next actions | `BETA/200/saved` | sequential name then amount recovery |

The baseline arm uses the built-in policy. The stage-aware arm enables `autonomyWorkflowStages` and `autonomyWorkflowStageRecovery` with a case-specific host plan. The cost arm keeps the same stage recovery behavior and additionally enables the default-off `vlmLocalGroundingSufficiency` gate. All arms share the same UIA geometry guard and independent final-state authority.

## Campaign shape

- Default 3 repeats per case per arm.
- Original recovery campaign: four cases × two arms = 24 rows, 12 observations per arm.
- Cost campaign: four cases × three arms = 36 rows, 12 observations per arm.
- Search cases: `name-amendment-stage2`, `amount-amendment-stage3`.
- Validation case: `late-name-amendment-stage3`.
- Test case: `dual-amendment-stage3`, sealed until search/validation assessment is complete.
- Every row records actions, requests/tokens, update observation, recovered stages, exact fixture truth, final state, cleanup, and optional local-grounding assessed/sufficient/skipped frame counts.

## Pure core

A new pure core provides:

- closed case/arm definitions and case-specific stage plans;
- semantic update and exact result construction;
- strict row validation, including case-specific exact final-state truth;
- per-arm and per-case summaries;
- campaign assessment requiring candidate success, update observation, recovery evidence, clean teardown, and no candidate regression;
- a separate cost assessment requiring both stage-aware arms to pass, observed local-grounding skips, zero request failures, and strictly lower average requests and tokens;
- canonical SHA-256 evidence digest.

The core has no network, clock, filesystem, screen, or model dependency. Final validation can require the complete `case × run × arm` matrix. An unopened sealed test split is `INCONCLUSIVE` with `not-evaluated`, never a tested failure.

## Probe

A new real-Windows probe reuses the existing fixture and production wiring pattern. It runs each case/arm/repeat, records raw VLM replies for exact zero-network replay, and writes separate search/validation/test evidence plus a campaign summary. The test case is not consumed by proposal generation or validation assessment.

The cost arm registers `grounding.localGroundingSufficiency` explicitly for each run and restores the previous value in `finally`, so the opt-in cannot leak into baseline or stage-aware observations. Snapshot notes are counted across the whole run as assessed/sufficient/skipped frames; only count-only notes are retained. The third arm must observe at least one actual skip in every successful row, otherwise the cost assessment fails closed.

## Harness-evolution handoff

The resulting rows are normalized into `HarnessRunEvidence` and passed to the existing proposal-only harness-evolution core:

1. Diagnose baseline search repeats.
2. Generate a proposal from search cases only.
3. Evaluate the real stage-aware candidate on search and validation cases.
4. Require prediction checks, validation gain, no search regression, and an explicit cost-regression bound.
5. Open the sealed test case only after the candidate is selected, then report test outcome separately.

Same-task or leaked test evidence cannot produce a held-out `PASS`. The proposal is generated from search baseline repeats only; validation and sealed test tasks are passed as the held-out set. The evaluator uses a strict zero cost-regression bound, so a success gain with higher steps/requests/tokens remains blocked from promotion even when predictions are observed. The campaign does not edit source, register/activate interfaces, route actions, train models, or declare top-level goal completion.

## Production corrections exposed by the real campaign

The multi-case run replaced several unsafe assumptions with narrower evidence rules:

- workflow recovery fallback runs only after a semantic update exists, so ordinary unverified criteria cannot trigger backward recovery before the host changes the task;
- `refreshSpec` preserves current-run explicit action evidence only when the criterion text is unchanged and the goal still records it as met;
- task-state sidecar sync occurs after criterion review, before the next policy decision;
- recovery actions receive a criterion only when the host explicitly declares `criterionIndex`; navigation actions such as `BACK` cannot implicitly satisfy `CLICK NEXT ...`;
- a `no_effect` click can be upgraded to `progress` only when the pre-dispatch UIA hit exactly matched the target control and a post-dispatch hit at the same point shows a different control identity/visibility. Probe failure, imprecise hit, or unchanged identity remains `no_effect`;
- focus-based click suppression requires the same normalized target label, unchanged goal semantics, and a current UIA identity that does not contradict the target. A reused coordinate with a new control label (for example `NEXT NAME` → `NEXT AMOUNT`) must dispatch again; macro, drag, type-focus, and other non-click actions invalidate the previous click identity;
- the probe parks the pointer outside the fixture and waits for three perceptually stable window crops before starting autonomy, preventing first-run paint/hover transients from breaking replay;
- a transient UIA tree fault is retried at most twice before the production adapter degrades, preventing one failed read from turning exact-window perception into a full-screen VLM request;
- replay uses prompt, dimensions, and ordered request position as hard identity. Byte SHA-256 remains evidence, while a 16×16 dHash plus quantized global RGB provides a stable image identity for auditing; image-only drift discloses `imageByteDrift`, `imageIdentityDrift`, and the observed request instead of rewriting byte evidence;
- hard replay mismatches and missing replies are recorded as failed logical requests instead of disappearing into perception fallback, so `allRequestsOk=false` and replay evidence cannot be laundered into a governance PASS.

## Completed three-arm cost campaign

The real Windows/GLM cost campaign used `glm-4v-flash`, four cases, three repeats, and three arms for **36 rows**. Baseline scored **0/12**, stage-aware **12/12**, and stage-aware plus local grounding **12/12**. Average steps were **7.50 / 9.25 / 9.25**; average requests were **5.17 / 11.75 / 1.00**; average tokens were **935.33 / 1703.08 / 222.00**. The local-grounding arm observed **111 assessed, 111 sufficient, and 111 skipped frames**.

The campaign used **125 canonical requests**, **215 logical requests**, **90 cache hits**, and **59,610 prompt / 13,518 completion tokens**. All requests succeeded, no blocked or non-allowlisted network attempts occurred, and cleanup passed for every row. Evidence digest: `e2eaa5f80f01a555c111ff6a43aad3ee1b71c4b43b7908338179b34416a12221`; selection digest: `0a1d2ae12307f8261632b49c6d1684ecf72f0cc33e2b04076c7c523e1cdffea2`.

Zero-network replay passed with `requestCount=0`, `replayMatches=true`, and `selectionReplayMatches=true`. It disclosed three image-byte and three stable-image-identity drifts while hard request identity and the evidence digest remained matched. Offline validation passed all 36 rows with zero requests. See `bench/evidence/autonomy-long-horizon-multi-case-local-grounding-ab/README.md`.

## Evidence boundary

The campaign can prove that a real candidate harness recovers multiple controlled long-horizon update patterns, respects split isolation, and reduces requests/tokens on this fixture family. It does not prove broad desktop generalization, cross-platform behavior, net benefit outside these cases, SOTA, or top-level goal completion. Production defaults remain off.
