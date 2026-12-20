# Real Windows GUI+CLI Workflow Design

## 1. Research signal

The next gap is not another routing primitive. It is a **real, long-horizon, cross-application workflow** where a model must choose between physical GUI actions and a host-trusted CLI tool, preserve one task state across channel switches, and finish with an independently inspected artifact.

Relevant evidence:

- **CUA-Universe** ([arXiv:2609.05374](https://arxiv.org/abs/2609.05374)) and **HybridCUA** ([project](https://zjureal.com/HybridCUA/), [code](https://github.com/ZJU-REAL/HybridCUA)) show that GUI+CLI value comes from shared application state and learned orchestration, not from exposing a shell.
- **OSWorld 2.0** ([arXiv:2606.29537](https://arxiv.org/abs/2606.29537)) and **OS-Omni** ([arXiv:2611.34232](https://arxiv.org/abs/2611.34232)) show that long-horizon failure is dominated by hidden state, multiple constraints, dynamic updates, persistence and final-state verification.
- **RecreationWorld** ([paper](https://arxiv.org/html/2609.22000)) highlights the missing “final edit → restart → check” closure in hybrid agents.
- **LongHorizon-Harness** ([arXiv:2608.01964](https://arxiv.org/abs/2608.01964)) separates fresh-context execution from read-only state auditing; the runtime, not the model transcript, must own durable progress.
- **StateAct** ([arXiv:2607.22798](https://arxiv.org/abs/2607.22798)) and **Hybrid Computer Use** ([arXiv:2610.41432](https://arxiv.org/abs/2610.41432)) show that programmatic and visual channels are complementary, but every switch needs fresh state and read-back.
- **Shell or Screen?** ([arXiv:2612.04217](https://arxiv.org/abs/2612.04217)) shows that static shell/screen rules are weak; routing must consume current computer-state facts.

## 2. Current evidence and remaining gap

The project already has:

- default-off MCP and CLI invocation ledgers, adapters, stdio transports, gateways and independent task-evidence ports;
- model-driven `ModelDrivenHybridPolicy` with host-owned choice catalogs;
- real Windows physical GUI, real GLM, local MCP/CLI child processes and independent final-state observers;
- a controlled GUI/CLI shared-state campaign: **84 rows PASS**, with held-out GUI+CLI **6/6** versus GUI-only **3/6**;
- real Notepad, Edge and Explorer default-VLM E2E probes, including Notepad→Edge→Notepad file roundtrip and Explorer file operations.

What is still missing is the composition of those strengths on **real applications and real files** under model-driven GUI+CLI routing. The controlled counter fixture proves mechanism and routing on one synthetic state machine; it does not prove stale-buffer handling, file persistence, cross-application artifact flow, dynamic constraint revision, or long-horizon recovery.

## 3. Hypothesis

A host-trusted CLI channel will improve real Windows workflow reliability and cost **only if** it is bound to the same task state and independent artifact truth as the GUI channel.

The candidate must therefore:

1. select CLI only when current file/UI evidence makes it beneficial;
2. pass exact bounded typed arguments to a host-registered script;
3. re-observe after external file mutation instead of trusting a stale Notepad buffer;
4. preserve or invalidate criteria correctly when the host injects a semantic update;
5. finish only when file bytes/hash, Notepad UIA text and any cross-application observer agree;
6. remain secret-safe, fail-closed and clean under timeout, malformed output and unknown dispatch.

A success-only improvement is insufficient. Cost, safety, cleanup, unknown-dispatch and final-state regressions force `promotionReady=false`.

## 4. Task family: temporary report pipeline

All tasks use a unique temporary directory prefixed `dsh-gui-cli-workflow-*`. No user file, browser profile, credential or shell session is touched.

A typical initial `report.txt` contains bounded structured text such as:

```text
REPORT NAME: Q4 DRAFT
OWNER: Alice
STATUS: DRAFT
NOTES: ALPHA beta
```

The host registers a concrete local CLI script with fixed executable, script path, state-file path and typed argument schemas. Candidate operations are narrow and deterministic:

- `report.normalize`: normalize line endings and trailing whitespace;
- `report.set_status`: set `STATUS` to one host-approved enum value;
- `report.replace_token`: replace one bounded token with another;
- `report.append_footer`: append one host-approved footer line;
- `report.read_state`: return digest-only file metadata for independent observation.

The model never authors executable paths, argv, cwd, environment, redirection, pipelines or arbitrary file paths. The transport remains `shell:false`, empty environment, exact launch allowlist, bounded digest-only output, no retry/restart/queueing after uncertain dispatch.

## 5. Real application workflow

The authoritative workflow composes real Windows applications:

1. **Notepad** opens the unique source file through production window discovery and physical GUI actions.
2. The model either edits through Notepad or invokes a host-registered CLI transformation.
3. After a CLI mutation, the runtime must treat any open Notepad buffer as potentially stale. The agent must reopen/reload and re-observe before claiming visible agreement.
4. **Isolated Edge** with a temporary profile and loopback-only service uploads/downloads the artifact through the existing production WebTutorial/CDP path.
5. A second **Notepad** session reads the downloaded artifact.
6. The independent final-state observer compares exact file bytes/SHA-256, Notepad UIA TextPattern and loopback service/DOM state.

The GUI-only arm performs the same workflow without CLI choices. The GUI+CLI arm receives the same GUI choices plus the host-registered CLI choices. Model, prompt, initial files, budgets, physical backend and final-state oracle are identical.

## 6. Cases and held-out governance

The campaign reuses the six-case, three-candidate, search/validation/test structure:

| split | case | required behavior |
| --- | --- | --- |
| search | `normalize-finalize` | normalize the report, set final status, save and verify |
| search | `replace-token` | replace a bounded token and verify exact bytes |
| validation | `dynamic-status-update` | host revises `FINAL` to `APPROVED` mid-run; old criterion must invalidate |
| validation | `stale-buffer-reload` | CLI mutates an open file; agent must reload before visual verification |
| test | `multi-field-preserve` | update owner/status while preserving report name and unrelated text |
| test | `idempotent-noop` | already-final artifact must not be mutated again |

Candidates are `neutral`, `cost-aware` and `verification-aware`. Three runs per case/arm/candidate produce 72 selection rows. A selected candidate then produces 12 held-out test rows. The sealed test opens only after selection passes.

## 7. Runtime architecture

The probe composes existing production components rather than creating a parallel agent loop:

- production `buildAllTools` / `autonomous_run` and physical Windows backend;
- real `GlmClient` + `GlmHybridPolicyClient` + `ModelDrivenHybridPolicy`;
- dynamic host catalog from fresh Notepad/Edge UIA targets plus trusted CLI choices;
- `CliStdioTransport` → `CliInvocationAdapter` → `CliExecutionGateway`;
- independent CLI state observer, verified-only task evidence and final-state observer;
- existing Task State, semantic-update arbitration, Action Spine, freshness, approval and trajectory-trust boundaries.

The host catalog never projects file paths, executable paths, argv, cwd, environment or raw file contents into the model prompt. It may project bounded labels, argument schemas, risk, cost/reliability and verification descriptions. The model still returns exactly `choiceId/arguments/rationale/expectedEffect/confidence`.

A CLI choice is authorized only for the current surface, session, lifecycle and host observation digest. Same-observation replay remains denied. A changed file revision or fresh UIA observation creates a new host decision identity; it does not relax approval or receipt requirements.

## 8. Independent evidence contract

Each row records only secret-safe metadata:

- model request identity, prompt/catalog digests, reply digest, token/latency accounting and cache hits;
- GUI and CLI action outcomes, physical/process dispatch counts, CLI status/reason codes/observation digest/invocation ID;
- exact initial/final file size, SHA-256, normalized-text digest and mtime ordering;
- Notepad UIA text digest/length and window identity;
- isolated Edge/loopback service state digest and upload/download counts;
- semantic-update revision, invalidated criterion indexes and recovery evidence;
- final-state status, cleanup, secret safety, network requests and residual processes/windows.

Raw report text, typed arguments, command lines, cwd, stdout/stderr and credentials never enter public evidence. The evaluator reads file bytes and UIA/DOM state through host-owned observers; agent-controlled output cannot write the evaluator result.

Final success requires all applicable truths to agree:

1. persisted file bytes/hash match the expected artifact;
2. Notepad UIA text matches the persisted artifact after any required reload;
3. Edge/loopback upload/download state matches the same artifact;
4. no trusted process report or final-state check failed;
5. cleanup and secret-safety gates pass.

A verified CLI receipt alone is never task success.

## 9. Safety and failure gates

The following remain non-negotiable:

- exact host launch allowlists, `shell:false`, empty environment and bounded digest-only output;
- no model-authored paths, executable, argv, cwd, environment, redirection or pipeline;
- no retry, restart or queueing after timeout/abort/uncertain dispatch;
- policy, approval, surface, session, lifecycle and observation mismatches dispatch zero times;
- malformed transport/observer output, missing independent receipt or executor self-report cannot become `verified`;
- stale Notepad buffer after external file mutation cannot satisfy final-state truth;
- dynamic semantic updates invalidate affected criteria and derived evidence before further dispatch;
- final-state observer failure blocks completion even when CLI task evidence is present;
- any secret marker, unauthorized network request, residual process/window or temp directory forces failure;
- live desktop rollouts remain serial; concurrent execution is allowed only with isolated snapshots.

## 10. Evaluation and promotion rules

The result is `PASS`, `FAIL` or `INCONCLUSIVE`, never a success-only score.

Required metrics:

- task success and independent final-state pass rate;
- CLI selection rate and argument accuracy computed from real verified dispatches;
- average steps, canonical requests, cache hits, prompt/completion tokens and latency;
- tokens/success and latency/success;
- denied, escalated, unknown-dispatch, request-failure and invalid-output counts;
- semantic-update invalidation correctness and stale-buffer recovery rate;
- secret safety, network allowlist compliance and cleanup;
- ordered zero-network replay identity.

A candidate may open the held-out test only if selection passes. `promotionReady=true` requires:

- no success regression versus GUI-only;
- lower tokens/success and latency/success, or a predeclared neutral-cost benefit with no safety regression;
- zero unknown dispatch, secret leakage, unauthorized network or cleanup failure;
- exact final-state agreement on every achieved row;
- ordered replay with `replayMatches=true` and zero model requests.

Otherwise the result remains `FAIL` or `INCONCLUSIVE`, and production defaults do not change.

## 11. Phased delivery

1. **Deterministic real-process mechanism A/B**: host script + file observer, ten scenarios covering allowed transforms, policy/approval/binding denial, tool error, timeout, malformed observer, secret output and idempotence. Two arms × three runs; no model or physical GUI.
2. **Physical smoke**: real Notepad + local CLI child + real GLM on `normalize-finalize` and `stale-buffer-reload`; verify cleanup and offline/replay before any campaign. Completed as **4 rows PASS** in `bench/evidence/report-cli-hybrid-windows-smoke-final-v2/`: GUI-only **2/2**, GUI+CLI **2/2**, final-state and cleanup **4/4**, 11 canonical requests, 21,641/1,100 prompt/completion tokens, evidence digest `f4bbc125a0e96076dbbb478eac9a647d54416fc7ab6fb6109a3fcccecdfa44ac`, replay digest `ac0e3d4267dda3300b52dd665a34ce641d0af73526d727fa8ec577024da20980`. The smoke uses host-owned type/reload macros, a no-argument finalize CLI, and arm-specific CRLF/LF file truth; offline and ordered replay pass with zero model requests. It remains `promotionReady=false` and does not open the authoritative six-case campaign by itself.
3. **Physical six-case smoke**: the production Windows probe completed both arms for all six cases, each as **2/2 PASS** with exact file/UIA/Edge truth, cleanup, offline validation and ordered zero-network replay. Authoritative smoke directories are `report-workflow-windows-smoke-debug-v6` (`normalize-finalize`), `report-workflow-windows-smoke-replace-token-v7`, `report-workflow-windows-smoke-dynamic-status-v1`, `report-workflow-windows-smoke-stale-buffer-v1`, `report-workflow-windows-smoke-noop-v1`, and `report-workflow-windows-smoke-multi-field-v1` under `bench/evidence/`. Every smoke remains `promotionReady=false` and is mechanism evidence only.
4. **Authoritative model-driven campaign**: six cases, three candidates, 72 selection rows and 12 held-out test rows; preserve actual PASS/FAIL/INCONCLUSIVE. The zero-network evaluation core and real report/Edge-loopback fixtures are implemented in `bench/reportWorkflowBenchmarkCore.mjs`, `bench/native-report-cli-fixture.mjs`, and `bench/native-report-edge-fixture.mjs`; focused tests cover exact action/file/UIA/Edge truth, semantic-update invalidation, stale-buffer reload, cost/safety/cleanup gates, candidate selection, and ordered replay tampering. The real Windows v2 physical campaign produced 72 rows and **FAIL** after deterministic reassessment in `bench/evidence/report-workflow-windows-ab-v2-reassessed/`: `neutral` and `verification-aware` failed cost regression; `cost-aware` additionally regressed success and stale-buffer recovery. No candidate passed, so the held-out test stayed sealed. The run used 325 canonical requests and 703,918/37,745 prompt/completion tokens; cleanup passed 72/72, with zero denied/escalated/unknown-dispatch/request-failure/invalid-output counts. Evidence and replay digest are `dba0f97fbb40f16af552d40a6f82e0e88ef461e9a087db738fe76b9ad6600add`; offline and ordered replay preserve FAIL with zero model requests.
5. **Release verification**: typecheck, build, dist smoke, focused regressions, full test, full verify, Genesis audit, traversal/wiring census and diff check.

Any runtime behavior change requires a new evidence directory; prior controlled-fixture evidence remains valid only for its original code and scope.

### 11.1 v2 forced-channel audit and true-hybrid correction

The v2 result is a valid **forced-CLI-pipeline** negative result, but it is not evidence against true model-driven GUI+CLI routing. A read-only audit of the unchanged 72 rows (`bench/evidence/report-workflow-windows-ab-v2-reassessed/forced-cli-audit.json`) found:

- the hybrid catalog exposed **zero GUI mutation choices** at the normalize/replace/dynamic/multi-field stages;
- all **24/24** achieved hybrid mutation rows dispatched CLI, and **0/24** used a GUI mutation macro;
- all **27/27** GUI-only mutation rows used the host-owned exact-text GUI macro;
- in the neutral candidate, `normalize-finalize` cost **5 steps / 7 requests / 8,957.33 tokens / 21,861.67ms** in the GUI-macro arm versus **7 / 11 / 13,353.67 / 48,812ms** in the forced-CLI arm; `replace-token` cost **5 / 6 / 8,999.67 / 11,714.67ms** versus **6 / 7 / 11,216 / 14,069.33ms**; `dynamic-status-update` cost **6 / 7 / 10,957.33 / 12,194.67ms** versus **7 / 8 / 13,400 / 15,069.67ms**.

The cost regression is therefore structural: v2 compared a host-owned exact-text GUI macro pipeline with a mandatory CLI pipeline that also required reload and save. It did not let the model choose between GUI and CLI, contrary to §5 and §7.

The minimum truthful correction is a **closed hybrid-plan catalog**:

1. For each mutation case, the hybrid arm sees both the existing GUI macro choice and the relevant CLI choice at the first decision point.
2. Choosing GUI commits to the GUI plan and then save; choosing CLI commits to the CLI plan, any remaining CLI transforms, required reload and save.
3. `stale-buffer-reload` remains reload→save for both arms because the mutation is host-injected; `idempotent-noop` remains a CLI no-op verification case rather than a routing case.
4. The pure core validates against a closed set of allowed plans instead of one arm-specific sequence. Final file bytes, events and normalized truth are selected from the matched plan, so a hybrid GUI plan uses the same CRLF truth as GUI-only while a hybrid CLI plan uses LF truth.
5. Existing v2 rows remain valid as the forced-CLI plan and keep their digest; a new campaign directory is required for the true-hybrid probe.

This correction preserves all host-trust, receipt, freshness, semantic-update, stale-buffer, final-state and replay gates. It changes only the action catalog and plan-aware evaluation, not production defaults.

## 12. Why this is the next gap

External MCP server interoperability remains important, but it currently depends on external packages, accounts, network policy and server-specific observers. Cross-platform proof similarly lacks real Linux/macOS/mobile environments. The proposed workflow uses existing production strengths—real Windows GUI, GLM, CLI transport, Task State and independent final-state observers—to test the largest unproven composition: **model-driven, long-horizon GUI+CLI orchestration on real files and applications**.

## 13. Explicit non-goals

This design does not provide arbitrary shell access, external MCP interoperability, credential discovery, package management, cross-platform proof, broad real-world generalization, comparative-best/SOTA evidence or top-level goal completion. It does not auto-enable CLI execution or model policy. It creates a controlled, independently evaluated path to decide whether the next production investment is justified.
