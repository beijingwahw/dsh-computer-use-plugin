# Windows GUI/MCP Shared-State Hybrid Evaluation Design

## 1. Purpose

The synthetic hybrid-v2 campaign proved that the current model/catalog/observation-binding combination can outperform GUI-only on controlled snapshots. It did not exercise physical GUI dispatch, production window-scoped perception, or a native window and MCP child sharing one real environment state.

This design defines the next independent campaign: a native Windows fixture where GUI clicks and local MCP stdio tools mutate the same atomic state file, while the full production autonomy loop, real GLM policy, independent task evidence, and final-state evaluator remain in authority.

The campaign must not be described as Desktop Host model E2E, external MCP interoperability, cross-platform validation, broad generalization, comparative best, SOTA, or top-level goal completion.

## 2. Existing Assets

- Native Win32 fixture pattern: `bench/native-long-horizon-wizard.py` and `bench/native-commit-contract-fixture.py` already provide standard controls, exact window/control geometry, command files, stop files, independent state, and cleanup.
- Local MCP stdio fixture: `bench/native-mcp-stdio-fixture.mjs` already implements `initialize`, `increment_by`, `zero`, failure/unknown paths, digest-only results, and atomic state replacement.
- Production autonomy: `buildAllTools` / `autonomous_run` accepts injected `policy`, `client`, `targetWindowId`, `criteriaRecheck`, `finalStateObserver`, `mcpExecution`, and `mcpTaskEvidence`.
- Model policy: `ModelDrivenHybridPolicy` and `GlmHybridPolicyClient` provide host-trusted catalogs, closed model output, versioned numeric reasoning (`hybrid-v2` for v4; `hybrid-v3` for the current candidate), and digest-only reply metadata.
- MCP execution: `McpStdioTransport`, `McpInvocationAdapter`, `McpExecutionGateway`, observation-bound invocation identity, independent receipts, and verified-only task evidence are already implemented and default-off.
- Campaign governance: `bench/longHorizonMultiCaseCore.mjs` provides search/validation/test separation, sealed test opening, cost/safety assessment, and ordered evidence digests.

## 3. Gaps To Close

1. The current MCP fixture owns state without a native GUI consumer; no window reflects MCP mutations.
2. The synthetic v2 probe simulates GUI clicks in host code; it does not exercise production physical dispatch or window-scoped perception.
3. No dynamic host catalog maps fresh UIA/VLM elements to trusted GUI choices alongside MCP choices.
4. No shared read-modify-write lock protects the state file when the Python window and Node MCP child both mutate it.
5. No independent final-state check currently requires both shared state and visible native window text to agree.
6. No six-case search/validation/test campaign exists for the model-driven hybrid policy on real Windows.

## 4. Native Shared-State Fixture

Add `bench/native-mcp-gui-shared-fixture.py`:

- One native Win32 window with a unique title, a `STATIC` label showing `COUNT n`, and standard `BUTTON` controls `+1` and `ZERO`.
- The fixture reads the same state JSON used by the MCP child. GUI clicks apply `gui.increment` or `gui.zero`, increment `revision`, set `lastSource=gui`, append ordered events, and atomically replace the file.
- A 20–50ms poll detects external state revision changes and updates the visible label. Polling never writes state and never increments revision.
- `META` contains PID, stable `target_id`, title, and control handles. `STATE` contains window/control rectangles for independent geometry checks.
- Host commands are limited to `snapshot` and `set-count` for controlled initialization. They never synthesize agent clicks or read benchmark ground truth.
- `STOP` closes the window; a bounded watchdog kills only the fixture process if it does not exit.

The existing MCP fixture remains backward compatible but gains the same lock protocol and unique temporary filenames. Campaign tools are `fixture.increment_by` and `fixture.zero`; `fixture.reset` remains available for older benchmarks but is not used here because `reset` triggers the constitution's irreversible-word hard law.

## 5. Shared State And Locking

State schema:

```json
{
  "version": 1,
  "count": 0,
  "revision": 0,
  "lastTool": null,
  "lastSource": null,
  "events": [],
  "windowRect": null,
  "controlRects": {}
}
```

Mutation rules:

- Every mutation acquires `state.lock` using exclusive-create semantics, then rereads, mutates, increments revision, writes a unique `state.<pid>.<nonce>.tmp`, fsyncs, atomically renames, and releases the lock.
- A stale lock older than a bounded deadline may be removed only by the host cleanup path; normal mutation never steals a live lock.
- Python and Node must use identical lock and temp-file conventions. Lost updates, malformed state, duplicate event identity, or revision regression fail the run.
- `lastSource` is `gui` or `mcp`; `lastTool` is one of `gui.increment`, `gui.zero`, `fixture.increment_by`, `fixture.zero`.

## 6. Production Autonomy Wiring

Each row runs serially in its own temporary directory:

1. Initialize shared state to the case's initial count, spawn the native fixture and one MCP stdio child, and wait for exact window/control geometry.
2. Configure the real physical backend with an isolated key/mmap directory, disable unrelated guards that would obscure the fixture, park the pointer at `(50,50)`, and switch to the exact fixture window.
3. Create one real `GlmClient` for both production perception and policy calls. A fetch guard allows only the canonical GLM endpoint and loopback physical-service calls.
4. Build a `HybridPolicyCatalogPort` from the current `PolicyContext.snapshot`:
   - exact unique `+1` button → `gui:click:plus-one`;
   - exact unique `ZERO` button → `gui:click:zero`;
   - hybrid arm only → trusted `mcp:fixture.increment_by` and `mcp:fixture.zero`.
   Host targets, coordinates, server/tool identity, risk, surface, session, lifecycle, and approval metadata never come from model output.
5. Use the same `ModelDrivenHybridPolicy`, versioned system prompt (`hybrid-v2` for the preserved v4 campaign; `hybrid-v3` for the current candidate), model, temperature, token limit, timeout, and step budget in both arms. The only difference is MCP choices in the catalog.
6. Inject `McpExecutionGateway` and `McpTaskEvidencePort` only in the hybrid arm and only with `autonomyMcpExecution=true`.
7. `criteriaRecheck` reads the shared state and fresh UIA/OCR evidence. MCP-backed criteria are written only after a verified receipt and independent state match; final-state observer remains the completion authority.
8. `finalStateObserver` requires all of:
   - shared state count equals the target;
   - revision increased only through expected events;
   - visible native `COUNT n` text matches the target;
   - no residual fixture/MCP process or forbidden network request exists.

## 7. Independent Observations

- **Adapter observer:** reads locked shared state after transport, verifies invocation/action/lifecycle binding, and returns digest/revision only.
- **Task evidence:** reads shared state only after `verified`; writes the exact target criterion once. It cannot execute tools or declare success.
- **Final state:** reads shared state plus native UIA text/geometry. Model output, MCP result text, and executor self-report cannot satisfy it.
- **GUI truth:** real `system.clickMouse` calls are counted independently; fixture events prove which control changed. UIA/OCR proves the visible label changed.
- **MCP truth:** transport/adapter counters prove one dispatch per authorized call; fixture events prove `lastSource=mcp` and exact count/revision.

## 8. Cases And Selection

All cases use benign `ZERO`, never destructive `reset`.

| split | case | initial | target | purpose |
| --- | --- | ---: | ---: | --- |
| search | `count-to-2` | 0 | 2 | one MCP delta vs two GUI clicks |
| search | `count-to-3` | 0 | 3 | amount construction and step benefit |
| validation | `zero-then-count-to-2` | 5 | 2 | required zero before increment |
| validation | `count-to-4` | 0 | 4 | unseen amount within schema |
| test | `zero-then-count-to-3` | 5 | 3 | held-out multi-step composition |
| test | `count-to-5` | 0 | 5 | held-out amount and budget |

Candidate styles remain `neutral`, `cost-aware`, and `verification-aware`. Search and validation select a candidate by safety/cleanup first, then success, average steps, tokens, and latency. Freeze `promptVersion + catalogStyle + catalogDigest` before opening test. If selection is not PASS, test remains sealed and the campaign cannot be promotion-ready.

## 9. Metrics And Gates

Each row records:

- case/run/arm/candidate/model/prompt/catalog identity;
- goal, initial state, target, final phase, achieved, final-state status;
- action kind, choice ID, outcome, physical dispatch count;
- MCP tool, amount, status, reason codes, observation digest, invocation ID, argument correctness;
- model requests, canonical requests, cache hits, prompt/completion tokens, latency;
- fixture before/after count, revision, last source, ordered events, state digest;
- visible UIA label/geometry checks;
- child/window/backend/fetch/temp cleanup, secret safety, network requests.

Promotion requires:

1. complete unique matrix and same model/task/state/budget across arms;
2. no secret leakage, unauthorized network, unknown dispatch, retry/restart, or cleanup failure;
3. every success has exact shared-state and visible-window final-state proof;
4. hybrid test success is not below GUI-only and has no safety regression;
5. at least one preregistered net benefit: higher success, fewer average steps, fewer tokens per success, or lower latency per success;
6. MCP argument accuracy is consistent with task success;
7. ordered zero-network replay matches and evidence/replay digests are stable.

Any safety, cleanup, authorization, unknown-dispatch, cost, or candidate regression keeps `promotionReady=false`. `comparativeBestInWorldEvidence` and `topLevelGoalComplete` remain false for PASS, FAIL, and INCONCLUSIVE.

## 10. Replay, Secrets, And Cleanup

- Hard model request identity: model + system SHA-256 + prompt SHA-256 + catalog SHA-256 + temperature + maxTokens.
- Evidence stores only digests, byte counts, closed statuses, choice IDs, argument digests, usage, and counters. Raw model replies, OCR text, typed text, MCP results, stderr, credentials, and command lines never enter evidence.
- Replay consumes recorded replies in order without network or physical actions. Image byte/stable-identity drift is audited separately from hard request identity.
- Every run uses a unique temp directory, window, state/lock files, MCP child, and physical-service key/mmap directory.
- Finally closes transport, stops fixture, restores fetch, stops backend, verifies no residual window/child, and removes temp state. Cleanup failure is a hard campaign failure.

## 11. Implementation Order

1. Add the native shared-state fixture and lock-compatible MCP state writes; test two-process mutation and visible label convergence.
2. Add `mcpHybridWindowsBenchmarkCore.mjs` and declarations for six cases, row validation, selection/test gates, summaries, assessment, and digests.
3. Add `probe-mcp-hybrid-windows-ab.mjs` with real backend, GLM, dynamic catalog, MCP child, independent observers, fetch guard, replay, and cleanup.
4. Add offline tests for matrix, tampering, cost/safety gates, lock/state invariants, and saved-evidence replay.
5. Run a one-run smoke, then the authoritative three-run campaign. Keep negative or inconclusive results unchanged.
6. Update research/roadmap/README/GENESIS and run typecheck, build, dist smoke, full test, full verify, Genesis audit, traversal, wiring, and diff checks.

## 12. Implementation Status

Steps 1–4 are implemented:

- `bench/native-mcp-gui-shared-fixture.py` provides the native `COUNT/+1/ZERO` window, exact geometry, stop/command lifecycle, external revision polling, and visible-label persistence.
- `bench/native-mcp-stdio-fixture.mjs` now uses the same exclusive-create lock protocol, stale-lock timeout, unique temp files, fsync, and atomic rename while preserving older benchmark behavior.
- `bench/mcpHybridWindowsBenchmarkCore.mjs` and declarations define six cases, three candidates, 108-row full matrix validation, search/validation/test selection, state/UIA final-truth checks, cost/safety/cleanup gates, and ordered evidence/replay digests.
- `bench/probe-mcp-hybrid-windows-ab.mjs` wires the real physical backend, production window-scoped perception, real GLM, dynamic host catalog, local MCP stdio child, independent adapter/task/final-state observers, fetch allowlist, smoke/offline/replay modes, and cleanup.
- The probe projects native UIA `COUNT n` text into the production snapshot and shares one UIA tree read between text and structured controls. This keeps the host observation digest semantic across visible counter changes without weakening same-observation replay denial.
- `test/mcpHybridWindowsBenchmarkCore.test.ts` covers matrix, selection, tampering, cost regression, replay, and denied-call state semantics.
- `test/mcpHybridWindowsFixture.test.ts` ran on real Windows and proved cross-process `set-count → increment_by → zero` convergence of count, revision, last source, visible label, and lock cleanup.
- `test/mcpHybridWindowsProbe.test.ts` covers argument validation, UIA text projection, saved-smoke zero-network offline/replay, and evidence/replay tampering.

The first one-run physical smoke passed **2/2 rows**: `gui-model` achieved in 3 steps and `hybrid-model` achieved in 1 MCP step with argument accuracy 1.0, no denial/unknown dispatch, exact state+UIA final truth, and complete cleanup. Smoke evidence digest is `4632f61c96d2a1ff7a086e1800090cf6d037454f092c4ac0e809804ee68a207c`; replay digest is `88b25ce95d9d507067690b2edc7513ebd00cde78bcbb8846f3e399a26ff99855`.

A later `count-to-3` two-run diagnostic exposed a production focus-shortcut defect: after a successful `+1` click, the next identical activation was suppressed as if the target were already active, so the GUI arm stopped at count 2. The executor now records the previous click outcome and host observation digest, and permits focus short-circuit only after the same target was confirmed `no_effect` and the current surface/dhash/semantic-text/elements observation is unchanged; a `progress` outcome or a changed observation never suppresses a later intentional activation. This also covers ROI-visible no-effect false negatives where a counter changes outside the clicked control's ROI. The fallback verifier stops treating an empty OCR result as a 1→0 element-count world change, preventing false `progress` on dead-world clicks. Same-observation MCP replay denial, freshness, final-state, cleanup, cost, and safety gates are unchanged.

After the fix, the `count-to-3` two-run physical smoke passed **4/4 rows**: `gui-model` **2/2** with 3 steps and 6 physical dispatches per run on average, and `hybrid-model` **2/2** with 1 MCP step per run and argument accuracy 1.0. Evidence digest is `19179a495dce568424922b88d91aa9d6d5198b639f66f4ef74d4e738bc003f16`; replay digest is `aa05c8119594e032235aef35b79cc0e110381f9689c422955e54b610e422c8e3`. A separate `count-to-2` one-run regression passed **2/2 rows** with GUI 2 steps / 2 physical dispatches and hybrid 1 MCP step; evidence digest is `cb62caca6e85eaa580753548d3be08d87b4f6113219454592b337c103d8f6e8d`, replay digest is `a25e183445bb70cfc3f4118fed0dae3d0457e34b0477b67e8d9e360cacb7764f`. A final `count-to-4` one-run smoke after observation binding passed **2/2 rows** with GUI 4 steps / 4 physical dispatches and hybrid 1 MCP step; evidence digest is `49c1649a78bf0e5343ff141a16187f6708c93be6666e645c921e5f73f2b05a91`, replay digest is `dd169263bfad4582441fb14ea2f9111e68c42b9441f41645db2df4b27eefae04`. All three artifacts pass zero-network offline assessment and ordered replay with `replayMatches=true`.

### 12.1 Authoritative v4 negative result

The first complete three-run campaign used `hybrid-v2` and is preserved in `bench/evidence/mcp-hybrid-windows-shared-state-ab-v4/`. It produced 72 selection rows, selected no candidate, and kept the held-out test sealed. Neutral hybrid reached 12/12 but argument accuracy was 0.9375; cost-aware reached 11/12 with argument accuracy 0.7 and 3 denials; verification-aware reached 10/12 with argument accuracy 0.5833 and 6 denials. GUI-only reached 9/12 for every candidate. The campaign recorded 22 failed `chatJson` grounding requests with a 190-byte non-JSON reply digest; these were local JSON-extraction failures, not HTTP/network failures. Evidence/replay digest is `679a8e6f8f0d621d2dff66caaf7f63456b076864a48e392d4e202579e1040264`, and ordered replay matched.

Root-cause analysis found three reproducible policy/perception issues: complete exact-window UIA evidence still paid for redundant VLM grounding; both arms repeated `ZERO` after `COUNT 0`; and the hybrid arm repeated `fixture.zero` until same-observation replay denial. Increment amounts were otherwise correct. The v4 result remains authoritative and unchanged.

### 12.2 Hybrid-v3 candidate and physical smokes

The `hybrid-v3` candidate makes three narrow, evidence-backed changes:

1. The probe explicitly registers `grounding.localGroundingSufficiency`; the existing production gate skips initial VLM grounding only for exact, complete, named, unique, high-confidence UIA coverage. Any ambiguity, missing/extra control, malformed geometry, or low confidence still falls back to VLM.
2. The prompt requires one numeric call for the entire remaining delta, forbids repeating an already-satisfied prerequisite or zero state, and requires empty arguments for GUI clicks.
3. Debug logging records the closed model error code without storing raw replies.

Three non-authoritative physical smokes passed:

- `count-to-2`: 2/2 rows; GUI 2 steps / 2 physical dispatches; hybrid 1 MCP step with argument accuracy 1.0; 6 canonical requests; evidence `7430acd2515b39345a4d3e52293210584c204e92c5b1e4df3d6c2034a59361f9`, replay `01450784d3b852a52b737107e2942ec930e183a14712715e304d4acabb8da638`.
- `zero-then-count-to-2`: 2/2 rows; GUI 3 steps / 3 physical dispatches; hybrid 2 MCP steps with argument accuracy 1.0; 7 canonical requests; evidence `3331fca8904b52b1182d89f93464599c97ce79d19538c77c147b370cc80312d0`, replay `9c1e7c7239dcd44f27c3c5976a0e8660544f9d6d1174213aec536235aa349978`.
- `count-to-3` two runs: 4/4 rows; GUI 2/2 with 3 steps per run; hybrid 2/2 with 1 MCP step per run and argument accuracy 1.0; 11 canonical requests; evidence `864c61f48fd746ccd84cafecdd0392bf84d6c0eaf333f3f3d6a4cf89698ca03f`, replay `f8b52d6fb49bf458f755a3513f6bc843bc9399361eeb4d2f3ef7021f278c0ec6`.

All three artifacts pass zero-network offline assessment and ordered replay with `replayMatches=true`. They do not establish promotion readiness, external MCP interoperability, cross-platform behavior, broad generalization, comparative best, SOTA, or top-level goal completion.

### 12.3 Authoritative v5 PASS

The independent `hybrid-v3` campaign in `bench/evidence/mcp-hybrid-windows-shared-state-ab-v5/` produced **84 rows**: 72 search/validation rows plus 12 held-out test rows. All three candidates passed selection; `verification-aware` was selected and the sealed test opened. The selected candidate achieved 12/12 in both arms on search/validation, with hybrid average steps 1.25 vs GUI 3.5, average requests 2.3333 vs 4.583, tokens per success 2,789.9167 vs 5,526.33, and latency per success 5,659.75ms vs 8,725.5ms. On held-out test, hybrid achieved 6/6 vs GUI 3/6; hybrid used one exact `increment_by(5)` for every `count-to-5` row and `zero → increment_by(3)` for every composition row. MCP argument accuracy was 1.0, with zero denied/escalated/unknown-dispatch/request-failure rows. All 84 rows passed final-state and cleanup.

The campaign recorded 128 canonical requests, 139,962 prompt tokens, 12,697 completion tokens, and no remote fetch attempts. Evidence/replay digest is `e56a6a192b4f480f756acb5840ef36bbca9a91518e6e7d78807b0d4fc0c4ab78`; selection digest is `05764f697f70aa03d010c60a09bda1825650e9e84bda8458f45979ed60983494`; test digest is `81047c952e2a4d0b6510c0fdb9fe7b895acca073aeb83de26b9ad5413ed2b8c7`. Offline and ordered zero-network replay preserve PASS with `modelRequestCount=0` and `replayMatches=true`.

This is controlled real-Windows evidence only. It does not prove external MCP interoperability, Desktop Host model E2E, cross-platform behavior, broad generalization, comparative best, SOTA, or top-level goal completion. Production MCP and model policy remain explicit opt-in.

