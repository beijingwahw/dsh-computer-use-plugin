# CLI Hybrid Execution Design

## 1. Research signal

Recent computer-use work increasingly treats the desktop as a **shared-state hybrid environment**, not a GUI-only or shell-only surface:

- **CUA-Universe** ([arXiv:2609.05374](https://arxiv.org/abs/2609.05374)) organizes real applications as paired GUI and application-specific CLI environments, then synthesizes tasks that require both modalities. Its central lesson is that CLI can compress redundant GUI work, but only when both channels act on the same reproducible application state.
- **HybridCUA** ([project](https://zjureal.com/HybridCUA/), [code](https://github.com/ZJU-REAL/HybridCUA)) reports that naively adding shell access can reduce success, while trained GUI/CLI orchestration improves both success and step efficiency. Tool availability alone is not a routing policy.
- **LongHorizonUI** ([project](https://kane2kang.github.io/LongHorizonUI/)) separates enhanced perception, reflective decisions and compensating execution. This supports keeping CLI dispatch inside the existing freshness, lifecycle, verification and final-state gates rather than creating an unobserved side channel.
- **StateAct / Hybrid Computer Use / openJiuwen** already motivate program-state read-back, channel-switch freshness and explicit post-action checks. CLI is the next missing hosted execution channel in this repository.

The current project has GUI, browser/file choices, MCP stdio, Action Spine, independent observers and final-state evaluation, but its capability descriptor explicitly reports:

```text
terminal: available=false, supportedKinds=[]
reason=no trusted terminal execution port is configured
```

This is the highest-value next gap: a **default-off, host-trusted CLI execution port** that lets a policy use a narrow command-line tool without giving the model arbitrary shell authority.

## 2. Non-negotiable boundaries

1. **No model-authored executable, argv, cwd, environment, shell, redirection or pipeline.**
2. The host registers immutable CLI tools. A tool binds an exact executable, fixed argv prefix, optional cwd, typed argument schema, risk, side-effect, verifiability, allowed surfaces and approval scope.
3. The model/policy may provide only bounded typed arguments for a registered `toolId`. The gateway constructs the final argv; `shell:false` is mandatory.
4. Shell interpreters (`cmd`, `powershell`, `pwsh`, `sh`, `bash`, `zsh`, `fish`, etc.) are rejected by the transport. A host may register a concrete executable such as `node` or `python` with fixed script arguments.
5. Environment is empty by default. No inherited credentials, network discovery, automatic package installation or server startup.
6. No retry, restart, queueing or replay after an uncertain dispatch. Timeout/abort/process error after launch remains `unknown` until an independent observer resolves it.
7. Raw stdout/stderr, command lines, cwd, typed arguments and environment never enter public evidence. Only digests, byte counts, exit status, revision and closed reason codes are retained.
8. Executor output is never task success. `finalStateObserver` remains the completion authority; a separate task-evidence port may supply criterion evidence only after an independent verified receipt.
9. All existing constitution, approval, freshness, surface, Decision State, Commit Contract, VEP, EODA, Action Spine, compensation, verifier and final-state gates remain in force.
10. Production composition roots never auto-create a CLI transport, observer, tool registry or credentials. `autonomyCliExecution` defaults to `false`.

## 3. Proposed modules

### 3.1 `cliInvocation.ts` — deterministic authorization and receipt ledger

New types:

- `CliRiskTier`, `CliDecisionStatus`, `CliInvocationStatus`, `CliReceiptSource`, `CliReceiptStatus`, `CliReasonCode`.
- `CliActionIdentity` with `kind`, `targetDigest`, `payloadDigest`, `surface`, `sessionDigest`.
- `CliArgumentSchema` and `CliToolInput` / `CliTool`.
- `CliPolicyInput` with exact tool/surface/session/lifecycle/risk allowlists, approval rules, argument/response limits, capacity and receipt freshness.
- `CliInvocationRequest`, `CliInvocationDecision`, `CliBoundaryResult`, `CliDispatchInput`, `CliReceiptInput`, `CliReceipt`.
- Bounded secret-safe snapshot and `verifyCliInvocationSnapshot`.

Tool digest binds all host-owned launch and policy metadata. Invocation identity is deterministic over tool digest, action digest, argument digest, host observation digest and lifecycle digest. Same-observation replay is denied; a changed host observation creates a new decision identity.

Argument validation is closed and bounded: plain objects only, finite numbers, no cycles, sparse arrays, nonfinite values, sensitive keys or oversized strings/collections. Schema validation enforces required fields, types, integer/range/length/enum bounds before argv construction.

### 3.2 `cliInvocationAdapter.ts` — transport + independent observer composition

Ports:

```ts
interface CliTransportPort {
  invoke(request: CliTransportRequest): Promise<CliTransportResult>;
}

interface CliIndependentObserverPort {
  observe(request: CliObserverRequest): Promise<CliReceiptInput | null>;
}
```

The adapter authorizes, checks transport/observer availability, marks the dispatch boundary exactly once, invokes the transport with bounded timeout/abort, then asks the independent observer for a fresh receipt. Observer absence, timeout, throw, malformed receipt, identity mismatch or executor self-report cannot produce `verified`.

Outcome authority is fixed to `action-receipt-only` and `successDeclared:false`.

### 3.3 `cliStdioTransport.ts` — concrete no-shell child process transport

The transport accepts only a resolved host launch request and uses an explicitly injected spawn port. It fixes:

```ts
{ shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], env: {} }
```

It enforces exact executable/argv allowlists, rejects shell interpreters and malformed argv, bounds stdout/stderr bytes, records only digests and counts, and distinguishes:

- `returned`: process exited normally with code 0;
- `failed`: process exited normally with nonzero code or was rejected before launch;
- `unknown`: timeout/abort/error after a launch attempt, malformed transport result or uncertain process state.

A failed process is not automatically restarted. A later explicit call may start a new process only when the previous process is conclusively terminal.

### 3.4 `cliExecution.ts` — autonomy gateway and task evidence

`CliExecutionGateway` adapts the ledger to runtime action identities, exposes `describe/resolve/invoke/snapshot`, and registers trusted tools. Runtime requests contain only:

```ts
{ toolId, arguments?, surface? }
```

The runtime derives session digest, lifecycle digest and observation digest. The gateway constructs the internal `cli.invoke` action identity and forwards host-owned approval/evidence metadata.

A `CliTaskEvidencePort` mirrors the MCP task-evidence boundary: it is read-only, runs only after a verified independent receipt, is timeout bounded, and cannot declare task success.

## 4. Runtime integration

Add `cli_invoke` to `AutonomyActionKind` and all closed action registries: Decision State, EODA, VEP destructive kinds, Commit Contracts, Continuation Carriers, Trajectory Trust, Failure Curriculum and resume action kinds.

`RuntimeDeps` gains:

- `cliExecution?: CliExecutionPort`
- `cliTaskEvidence?: CliTaskEvidencePort`
- `cliTaskEvidenceTimeoutMs?: number` (default 1000ms)

`ExecOutcome` and `StepRecord` gain secret-safe `cliEvidence`.

`handleCliInvoke` mirrors the MCP handler:

1. strict payload keys and plain-object arguments;
2. trusted `port.resolve({ toolId })`;
3. fixed active surface and requested-surface equality;
4. pre-dispatch freshness check;
5. host-derived session/lifecycle/observation digests;
6. `dispatchWithLifecycle({ actionKey: 'autonomy:cli-invoke', tool: 'cli', requireBoundary: true, allowNoBoundary: value => value.dispatched === false })`;
7. `onDispatch` marks the Action Spine boundary exactly once before transport;
8. honest status mapping:
   - `verified → progress`
   - `failed → error`
   - `unverified → no_effect`
   - `denied/escalated → no_effect`
   - other/error → `error`
9. `physicalDispatches` is 1 only when the trusted outcome says a process was dispatched;
10. verified task evidence is retained through visual/OCR recheck, while final-state failure still clears it and blocks completion.

`autoPilot` enriches CLI risk from trusted tool metadata before constitution evaluation. The same enriched action is used for decision, trajectory, constitution and execution. The terminal capability descriptor becomes available only when a trusted CLI port is configured and ready.

## 5. Configuration and composition

Add:

```ts
autonomyCliExecution: boolean; // default false
```

`buildAutonomyStack` and `runPilotLoop` strip `cliExecution` and `cliTaskEvidence` unless the config is exactly `true`. Public exports expose the new modules, but no production transport, observer, registry, command or credential is constructed automatically.

## 6. Model-driven hybrid policy

Extend `HybridPolicyChoiceKind` with `cli_invoke`. A CLI choice carries only host metadata analogous to MCP:

```ts
cli: { toolId, digest?, allowedSurfaces?, approvalScopeDigest? }
```

The model still outputs exactly `choiceId/arguments/rationale/expectedEffect/confidence`. It never sees or authors executable, fixed argv, cwd, environment or shell syntax. `actionFromOutput` emits `{ kind:'cli_invoke', payload:{ toolId, arguments } }`.

The prompt projection may expose the tool label, argument schema, risk, cost/reliability and verification description, but never launch details. Unknown choice, invalid arguments, unsafe output, missing client/catalog and low confidence continue to escalate fail-closed.

## 7. Evaluation plan

### 7.1 Shared-state fixture

Extend the Windows shared-state family with a concrete CLI fixture executable. GUI, MCP and CLI all mutate one locked atomic state file containing count, revision, last source, ordered events and visible label. The native window polls external revision and exposes `COUNT n`; final truth requires shared state and visible UIA to agree.

### 7.2 Deterministic paired A/B

Run real Windows local child processes with two arms:

- `legacy`: direct CLI transport, no policy ledger;
- `contracted`: CLI adapter + exact tool registry/policy + independent state-file observer.

Scenarios:

- allowed increment;
- tool not allowed;
- approval required;
- surface mismatch;
- session mismatch;
- lifecycle mismatch;
- tool error;
- timeout;
- malformed response/observer;
- secret-bearing output.

Three runs per scenario. Required assertions:

- policy/approval/binding blocks dispatch zero times;
- allowed calls dispatch exactly once and independently verify;
- tool errors remain failed;
- timeout/malformed/observer failure remain unknown or unverified;
- invocation identities are unique;
- no raw stdout/stderr or secret markers enter evidence;
- all child processes exit and temp directories are removed;
- `networkRequests=0`, `requestCount=0`;
- ordered zero-network replay matches.

### 7.3 Later model-driven GUI/CLI evaluation

Only after deterministic mechanism evidence passes, run real GLM with the same six-case search/validation/test split used by the MCP hybrid campaign. Compare `gui-model` and `gui-cli-model` under identical model, initial state and budgets. Measure success, CLI selection rate, argument accuracy, steps, requests/tokens/latency, denials, unknown dispatch, secret safety, final-state agreement and cleanup.

Cost or safety regression forces `promotionReady=false`. A PASS remains controlled local evidence only.

## 8. Implemented release

The first release is now implemented:

- `src/autonomy/cliInvocation.ts`: bounded host-trusted tool registration, typed argument schemas, deterministic invocation identity, dispatch/receipt ledger and secret-safe snapshot verification.
- `src/autonomy/cliInvocationAdapter.ts`: explicit transport/observer composition, one dispatch boundary, bounded timeout/abort, no retry, and fail-closed settlement.
- `src/autonomy/cliStdioTransport.ts`: one-shot no-shell child process transport with exact launch allowlists, empty environment, bounded digest-only stdout/stderr and unknown-dispatch preservation.
- `src/autonomy/cliExecution.ts`: `CliExecutionGateway`, `CliTaskEvidencePort` and honest runtime outcome mapping.
- `src/autonomy/runtime.ts`: `cli_invoke` handler with strict payloads, host-derived surface/session/lifecycle/observation identity, freshness and Action Spine integration.
- `src/autonomy/autoPilot.ts`: trusted CLI risk enrichment, terminal capability descriptor, physical-action classification and independent criterion-evidence retention.
- `src/autonomy/hybridPolicy.ts`: host-authored `cli_invoke` choices; the model still cannot author launch details or authority.
- `src/config.ts`: `autonomyCliExecution` defaults to `false`; composition roots strip CLI ports unless explicitly enabled.

Source-focused tests pass **49/49**, dist-focused tests **4/4**. The release does not auto-enable CLI execution.

## 9. Authoritative local-process evidence

The real Windows campaign in `bench/evidence/cli-stdio-paired-ab/` completed **60 rows** (10 scenarios × 2 arms × 3 runs) with **PASS**:

- legacy **30/30**, contracted **30/30** expected outcomes;
- policy/approval/surface/session/lifecycle blocks **15/15 zero dispatch**;
- independent verified **6/6**;
- tool errors **3/3 failed**;
- timeout and malformed-observer cases **6/6 unknown/unverified**;
- zero retry/restart, zero network, zero model requests;
- secret-safe and cleanup **60/60**.

Evidence digest: `a4c51a470cea189ff562772f37724c8dab9e707b6f4adeeb37e404308f1895d3`.
Replay digest: `033d05796408bdf3ec22d8033e7e50a0bbaee6426b5e9a72cc35a1c54fd5bc27`.

A separate real Windows test proves the native GUI and CLI child mutate the same locked state and visible `COUNT n` label converges after `increment-by → zero`.

## 10. Model-driven GUI/CLI Windows evaluation design

### 10.1 Goal and arms

After the deterministic CLI mechanism campaign, the next question is whether a model can **choose when CLI is beneficial** rather than merely execute a host-selected command. The evaluation reuses the six-case, three-candidate, search/validation/test governance from the MCP Windows campaign:

- `gui-model`: physical GUI choices only.
- `gui-cli-model`: the same physical GUI choices plus host-registered CLI choices.
- Candidates: `neutral`, `cost-aware`, `verification-aware`.
- Cases: `count-to-2`, `count-to-3`, `zero-then-count-to-2`, `count-to-4`, `zero-then-count-to-3`, `count-to-5`.
- Search: first two cases; validation: next two; sealed test: final two.
- Three runs per case/arm/candidate; 72 selection rows and 12 held-out test rows when a candidate passes.

Both arms use the same real GLM model, prompt version, initial shared state, step/time/request budgets, physical backend and final-state oracle. The only difference is the presence of CLI choices and the explicitly enabled CLI execution port.

### 10.2 Shared state and fixtures

The native Win32 `COUNT/+1/ZERO` window and the local CLI child continue to share one locked atomic state file. GUI clicks use the production physical path. CLI calls use `CliStdioTransport` → `CliInvocationAdapter` → `CliExecutionGateway` with an independent state-file observer.

The CLI fixture records `lastSource='cli'`, `lastTool`, ordered events and the exact `lastAmount` for increment calls. The independent observer checks that the latest event and source match the requested tool, that increment amounts match the host-validated argument, and that the state revision advanced. Task evidence is emitted only after a verified receipt; final completion still requires shared count/revision/events and visible UIA `COUNT n` to agree.

### 10.3 Host-owned catalog and launch binding

The model sees only choice IDs, labels, argument schemas, risk, cost/reliability and verification descriptions. It never sees executable paths, argv, cwd, environment or shell syntax.

The host registers two CLI tools:

- `cli.increment_by`: fixed executable/script/state path plus bounded `amount` 1..5.
- `cli.zero`: fixed executable/script/state path and empty arguments.

Because the transport uses exact launch allowlists, the probe registers all five valid increment argv variants and the zero argv variant. The adapter constructs final argv only after schema validation; no model-authored command line reaches the transport.

### 10.4 Independent evidence and safety gates

Each row records:

- model request identity, prompt/catalog digests, reply digest, token/latency accounting and cache hits;
- GUI and CLI action outcomes, physical/process dispatch counts, CLI status/reason codes/observation digest/invocation ID;
- CLI argument accuracy computed from real verified dispatches and shared-state transitions;
- initial/final shared state, visible label, UIA geometry checks and independent final-state status;
- cleanup, secret safety, network requests and residual windows/processes.

Policy denial, escalation, unknown dispatch, request failure, secret leakage, cleanup failure, final-state mismatch, argument inaccuracy or cost regression forces `promotionReady=false`. A candidate may open the sealed test only after selection passes.

### 10.5 Replay and authority

Model replies are stored as digest-only metadata plus the bounded structured value needed for deterministic replay. Offline and ordered replay must reproduce the same selection/test verdict with zero model requests and zero network access.

The result remains `authority='real-windows-gui-cli-shared-state-only'`. It does not prove external server interoperability, Desktop Host model E2E, cross-platform behavior, broad generalization, comparative best, SOTA or top-level goal completion. Production CLI and model policy remain explicit opt-in.

### 10.6 Authoritative v1 result

The real Windows campaign in `bench/evidence/cli-hybrid-windows-shared-state-ab-v1/` completed **84 rows** with **PASS**: 72 search/validation rows plus 12 held-out test rows. All three candidates passed selection; `cost-aware` was selected and opened the sealed test.

Selected-candidate search/validation results were GUI **12/12** versus GUI+CLI **12/12**, with average steps **3 → 1.25**, requests **4 → 2.25**, tokens **4,705.67 → 2,653.08**, and latency **7,354.75ms → 4,362.42ms**. Held-out test results were GUI **3/6** versus GUI+CLI **6/6**; CLI selection rate and argument accuracy were both **1.0**. Denied, escalated, unknown-dispatch and request-failure counts were zero in every arm and candidate. Secret safety and cleanup passed **84/84** rows.

The campaign made **200** canonical requests with **222,870 prompt / 17,650 completion tokens** and `remoteFetchAttempts=[]`. Evidence/replay digest is `c517d10a068f18a1a93c5912ddcd5b08ae41738cfc22528dc5fcff38eebce373`; selection digest is `8900a429fca06f10edf2c371fd30d5b020424eb95e1f567dc9ac389cefa15f8c`; test digest is `f72791ac5581a8077a9ca800c8e82c3434fe699021c67ef51122029720a304a6`. Offline and ordered zero-network replay preserve PASS with `modelRequestCount=0` and `replayMatches=true`.

This remains controlled local evidence only. It does not prove external server interoperability, Desktop Host model E2E, cross-platform behavior, broad generalization, comparative best, SOTA or top-level goal completion. Production CLI and model policy remain explicit opt-in.

## 11. Explicit non-goals

This design does not provide arbitrary shell access, remote command execution, credential discovery, package management, network access, automatic command synthesis, cross-platform proof, external MCP interoperability, broad real-world generalization, comparative-best/SOTA evidence or top-level goal completion. It creates the missing **trusted CLI channel** so those questions can be evaluated safely later.
