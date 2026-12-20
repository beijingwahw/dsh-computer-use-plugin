# Frontier Computer-Use Research — 2026-12-08

## 2026-12-20 桌面执行与恢复审计

本轮复核了判稳与证据的时间一致性、应答丢失后的重复请求以及早期隐性错误。参见[论文映射、双平台实测和未验证范围](computer-use-audit-2026-12-20.md)。

## 2026-12-19 supplement · External frontier synthesis and implementation mapping

当前设计采用四个可验证原则。OSWorld 2.0/2.1 将长程工作流、动态环境和隐状态作为核心难点，因此本仓把阶段契约、独立终局观察和跨重启恢复作为同一条证据链，而不只统计最后一步的点击成功率。[OSWorld 2.0/2.1](https://osworld-v2.xlang.ai/)

WindowsWorld 将跨应用、职业流程和中间检查纳入评测，这对应本仓的 Notepad/Edge 配对探针、精确窗口身份绑定和每臂独立应用状态回读。[WindowsWorld](https://aclanthology.org/2026.findings-acl.750/)

OS-HARM 把计算机使用安全单独作为评测面，这对应拒绝臂、零外网、用户 profile 未触碰、秘密安全摘要和 fail-closed 恢复边界。[OS-HARM](https://papers.neurips.cc/paper_files/paper/2025/file/4009bff0cd87ba2203c8e3a2f082aaec-Paper-Datasets_and_Benchmarks_Track.pdf)

CUA-Recovery 将恢复从普通任务成功中分离出来，这对应 taint WAL 的篡改拒绝、长程三阶段 lifecycle 的 SIGKILL 注入、无重复 settlement 和明确的 `DEGRADED → SUCCESS` 恢复状态。[CUA-Recovery](https://arxiv.org/abs/2610.27645)

这些研究只用于选择机制和验收边界，不把本仓的四臂 Windows 样本外推为 SOTA。Linux/macOS 只有在目标图形宿主上运行 `.github/workflows/real-app-platforms.yml` 后，才可获得相应平台的 PASS 证据。

## 2026-12-19 supplement · When can an agent stop waiting?

[WaitLens](https://arxiv.org/abs/2610.32482) studies excess waiting after GUI readiness. [TWS-V](https://arxiv.org/abs/2611.38948) considers whether evidence remains valid at dispatch. Our [local experiments](latency-budgets-2026-12-19.md) separate the time when the application commits, the first independent read of that commit and the eventual return of the task. A signal can move one read earlier. Only authenticated and independently observed state can resolve an uncertain write.

本轮底层升级把这一原则落实到判稳执行器。客户端回退与服务端采样共享 deadline-aware polling，最后一次等待被剩余预算截断，避免固定 150 ms cadence 放大短动作预算。该机制只优化等待调度，不削弱稳定帧、surface、epoch 或恢复证据约束。

## 2026-12-19 supplement · What can be inferred after a lost response?

[OSWorld 2.0](https://arxiv.org/abs/2606.29537) studies long workflows with hidden state. [Retry Safety in LLM Agents](https://arxiv.org/abs/2612.22975) examines which kinds of evidence help agents decide whether to retry. [UndoBench](https://arxiv.org/abs/2610.05622) separates ordinary task competence from recovery. These preprints motivate a [local experiment](browser-choice-recovery-2026-12-19.md) that holds the policy fixed and varies both the transport response and the effect of a request. Two implementations can report the same number of successes while succeeding on different tasks. The experiment checks individual outcomes against the application's transaction history.

A separate [writer-lock experiment](../bench/evidence/choice-recovery-2026-12-18/locks.py) tests a failure observed during repeated trials. The application reader can lose access to its snapshot while another process commits. The test forces SQLite contention before and after dispatch, during confirmation and during lookup. It also tests persistent locks and records that conflict before returning to an apparently correct state.

## 2026-12-18 supplement · Distinguishing a refused form action from an unknown effect

[Safe Continuation in LLM Agents](https://arxiv.org/abs/2612.02524) motivates preserving the distinction between pre-dispatch rejection and uncertainty after a possible effect. [Retry Safety in LLM Agents](https://arxiv.org/abs/2612.22975) studies operation lookups, idempotency keys and retry behavior. Both are preprints. A generic GUI usually lacks an operation-specific receipt. We preserve an unresolved reservation across restarts when persistent history is configured and stop if we cannot establish the outcome. The run nonce protects local settlement only.

[The Edge experiment](browser-form-dispatch-2026-12-18.md) pairs two packaged builds across 26 driver cases, 16 ancestor and visibility cases, and five recovery cases. The recovery probe observed 22 driver invocations before the change and 10 after it. In two lost-reply trials the older loop could see the requested value and report success. The new loop stopped even then because a current value alone could not identify the original effect. This trades automatic completion for a narrower recovery claim. The driver probe incurred a median paired cost of 0.124 ms. No model, web service or public benchmark was involved.

## 2026-12-18 supplement · Root-cause-first recovery

[CUA-Recovery](https://arxiv.org/abs/2610.27645) frames computer-use recovery as a distinct reliability problem. Its OS-RecoveryEval reports 619 natural failure trajectories and 2,250 takeover states, with downstream symptom patching and post-eviction recovery remaining open challenges. The implementation responds with a deterministic root-cause gate. Multiple stale workflow stages are ordered by dependency roots first. If a downstream stage declares recovery actions while a stale causal root has no host-declared recovery action, the policy returns `workflow-recovery-root-unavailable` and dispatches nothing downstream. This is a mechanism and safety contract, not a benchmark claim.

[OSWorld 2.0](https://arxiv.org/abs/2606.29537) also motivates explicit workflow verification because its benchmark includes long-horizon GUI tasks and hidden state. This repository therefore keeps recovery decisions bound to fresh target identity, role, geometry and evidence, while preserving fail-closed behavior under ambiguity.

## 2026-12-18 supplement · Compile the next decision on the critical path

[Agent JIT Compilation](https://agent-jit-compilation.github.io/) reports that repeatedly solving routine observe–reason–act loops is a latency bottleneck, and combines program compilation with cost-aware serial, parallel and hedged scheduling. [AAPT](https://arxiv.science/abs/2607.28399) makes a related point for transient GUI events by preparing bounded conditional branches during idle time. The project now adds an opt-in `AnticipatoryPolicyTree` sidecar. It compiles only the next model-backed continuation, binds it to the current quantized screen type, goal and specification digests, predecessor outcome and live target identity, and consumes it once. A drift, revision, ambiguity or age violation destroys the branch and returns control to the normal policy path. The mechanism is designed to reduce repeated decision latency, but no end-to-end latency or benchmark improvement is claimed until a paired real-application evaluation is run.

## 2026-12-18 supplement · Bounded speculation and uncertain publication

### Which work can safely overlap?

[Eidolon](https://arxiv.org/abs/2612.21689) explores starting isolated desktop actions during policy decoding. This implementation has a different source of overlap. After the policy selects an eligible benign action, a host may start an isolated branch while the loop awaits authorization and prepares EODA. [TMerge](https://arxiv.org/abs/2612.14219) motivates validating the model inputs and replaying tool work against the latest committed state. [OSWorld 2.0](https://arxiv.org/abs/2606.29537) highlights why a screenshot alone cannot establish that hidden application state is unchanged. These preprints motivate the design. Measurements below come from this repository.

1. Bind the branch to the full action, specification, observation and a one-use token. The host promises isolation through `liveCommitBoundary`. Branch work must have no externally visible effect. Authorization, risk, budget and freshness checks still govern publication.
2. After readiness, check the live frame and semantic revision again. For a traced branch, sample the application's current revision and observations even if the pixels match. The host must reconstruct all inputs that could change a model reply, including hidden state. A missing observation differs from an observed absence.
3. Validate the entire sequence on a private map. Reuse a model reply only when its declared inputs match and its digest is present. For each tool, check reads and before-images, reject external effects and apply declared writes on the map before the next step. A single conflict yields an empty plan. An optional host planner can veto the built-in plan.
4. A traced runner must assert `atomicReplayBoundary`. It must bind the plan to the trace digest and compare `expectedRevisionDigest` in the same transaction that replays the tools and publishes their effects. A lost revision race triggers a fresh observation. Digests cannot prove that the host modeled every dependency or that a real operating system provides an atomic fork.

### What does a timeout tell the caller?

Two histories can give the same timeout. The request may never have reached the target, or a write may have committed before its reply was lost. Retrying duplicates the latter effect. Declaring success loses the former. [Idempotency Is Not Recovery](https://arxiv.org/abs/2611.23353) and [Safe Continuation](https://arxiv.org/abs/2612.02524) study this ambiguity and the evidence needed for safe continuation.

Before publication, a late **untraced** branch can be discarded and ordinary execution can follow a fresh check. A traced conflict or expired traced result returns to observation. Once the live call begins, only a reliable rejection can establish that no effect will arrive. A thrown exception, reported error, malformed receipt or elapsed commit timer produces `speculativeCommit: 'unknown'`. The loop records no invented dispatch count and withholds retry and resume. The built-in ledger quarantines itself. The default commit timer is 5 s. It cannot cancel an external write or preempt blocking synchronous code.

A reported dispatch count cannot resolve a post-write verification error. In a two-step regression case, treating an error receipt as an ordinary step allowed the same write twice. The run now stops after the first attempt. The loop also checks the shared ledger immediately before calling the ordinary executor, including after an asynchronous authorization or fallback recheck. A busy peer blocks this step without consuming the peer's branch. An unknown peer blocks continuation. A custom port must preserve its own publication state across calls.

In the public wrapper, the first attempted publication in a run acquires a write-ahead reservation under the run's exclusive lease. With a writable `autonomyTracePath`, the store flushes the reservation to its log before calling the host. Only a finish with the matching nonce can settle that reservation. An unknown outcome remains blocked across compaction and reload. A crash before an actual effect can therefore block a safe run too. This favors avoiding duplicates over automatic recovery. The scope is this run and its history. A new task, a missing log or an independent caller requires target-side reconciliation. The default in-memory store offers no restart protection.

The [SQLite tests](../test/autonomy.validatedReplay.test.ts) use two real connections and a stub model. They retain disjoint changes, reject a changed input behind identical pixels, reject a last-moment revision change and count one write after a lost acknowledgement. A separate [subprocess test](../test/autonomy.speculativeExecution.test.ts) exits after a simulated effect, before the finish event. The reopened history blocks resume even after the test clears that dead child's lock.

### How much waiting is exposed?

The [critical-path model](../bench/speculativeExecutionBenchmarkCore.mjs) covers an untraced action with known outcomes. Let P be the shared prefix, A authorization, E EODA preparation, R the first reservation, S isolated work, D the readiness deadline from branch start, B the extra wait budget after the gates, F the live recheck, L ordinary execution and C a successful commit. All durations use milliseconds.

```text
G = A + E + R
W = min(max(S - G, 0), max(D - G, 0), B)
ordinary               = P + A + E + L
ready and published    = P + G + W + F + C
late with safe fallback = P + G + W + F + L
```

The readiness deadline defaults to 500 ms and is capped at 30 s. Its expiry wins ties. With `maxExposedWaitMs: 0`, the ledger accepts a settled result at the promise check and schedules no waiting timer. A pending branch loses the race. This removes the explicit wait W while retaining scheduling, reservation, recheck and possible discarded-work costs. Timer resolution and event-loop stalls can increase measured wall time. The [model tests](../test/speculativeExecutionBenchmarkCore.test.ts) include a 320 → 238 ms success and a 240 → 300 ms timeout. These are arithmetic examples.

For a known-outcome step, suppose a ready result saves L − C and let q be the probability of a ready result. If the other costs are constant, the expected saving is `q × (L − C) − E[W] − R − F`. Extra run-level costs such as acquiring a lease must also be subtracted once per run. With a zero wait budget, an unresolved branch contributes no saving. A positive budget is worthwhile only if the additional ready results pay for the added waiting across **all** attempts. Estimate that trade-off on the intended workload. The experiment deliberately fixes the mix of fast and slow cases, so their proportions cannot estimate q. Safety checks and unknown receipts remain outside this admission rule.

### Paired loop measurements on Windows

The [probe](../bench/evidence/speculative-execution-2026-12-18/latency.mjs) calls the built loop with a fixed frame, injected timer delays and a local counter. Each of four scenarios has 20 pairs with balanced arm order and interleaved scenarios. Each arm includes one authorization and a 2 ms requested live update. Ready cases request 20 ms authorization and 20 ms work with a 120 ms deadline. Slow cases request 4 ms authorization and 40 ms work with a 22 ms deadline. All 160 calls passed the final-state and single-update checks. Both ready scenarios committed 20 times. The slow scenarios discarded 20 branches each, respectively on deadline and on budget.

| Case | Ordinary p50 | Speculative p50 | Paired Δ p50 | Paired Δ p95 |
| --- | ---: | ---: | ---: | ---: |
| Ready, wait until deadline | 78.679 | 46.993 | −31.351 | −29.355 |
| Ready, zero extra wait | 78.522 | 47.118 | −31.521 | −29.937 |
| Slow, wait until deadline | 78.479 | 94.273 | +15.460 | +17.563 |
| Slow, zero extra wait | 77.883 | 78.158 | +0.084 | +2.089 |

In the zero-wait ready case all 20 speculative arms finished earlier. In the zero-wait slow case only eight finished earlier, with paired differences ranging from −1.746 to +2.488 ms. These observations support a reduction of the slow-branch penalty relative to waiting, with no evidence here of a reliable gain over ordinary execution for slow work.

[All observations](../bench/evidence/speculative-execution-2026-12-18/latency.json) are in milliseconds. Δ subtracts ordinary time from speculative time inside each pair before computing nearest-rank quantiles. A difference of column medians can have another sign. The probe includes scheduler noise and excludes desktop forks, model inference, storage and real input. The 20 pairs per case give limited tail information. The next evaluation needs paired application tasks, identical initial states, independently checked effects, unresolved outcomes, task completion and resource costs. [Reproduction instructions](../bench/evidence/speculative-execution-2026-12-18/reproduction.md) include build and package checks.

### Cost of restart protection

The separate [storage probe](../bench/evidence/speculative-execution-2026-12-18/storage.mjs) times the built `PilotStore` on a local Windows filesystem. Each pair starts with the same existing history and a freshly opened run. The ordinary arm writes the finish event. The guarded arm acquires the lease, refreshes the run, records a reservation, writes a matching finish and releases the lease. The timer excludes opening the run, simulated work and the independent reload check. The probe creates fresh files with warm caches, interleaves both history sizes and balances arm order.

| Prior completed runs | Pairs | Ordinary p50 | Guarded p50 | Paired Δ p50 | Paired Δ p95 | Reservation p50 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 0 | 20 | 2.895 | 8.946 | +5.627 | +7.989 | 3.227 |
| 100 | 20 | 2.631 | 7.749 | +5.200 | +7.760 | 2.674 |

All 80 histories reopened with a completed run and no pending reservation. See [the raw storage timings](../bench/evidence/speculative-execution-2026-12-18/storage.json) in milliseconds. The reservation happens once per run that attempts publication, while the lease and refresh also apply to enabled fresh runs without a publishable branch. Storage overhead can exceed the cost of an individual cheap action. The two samples do not establish a scaling trend. Loop and storage measurements have different timing boundaries and workloads, so their medians cannot be added to infer end-to-end savings.

## 2026-12-17 supplement · When can different observations support one action?

[Safe Continuation](https://arxiv.org/abs/2612.02524) studies indistinguishable states with incompatible continuations. [When to Look Again](https://arxiv.org/abs/2612.12163) studies when another observation is useful. [The project study](browser-choice-ambiguity-2026-12-17.md) asks the converse for a fixed revision. Can we stop reading even if we still cannot tell which list we saw? In a five-row example all 45 pairs admit a shared action, but 30 triples do not. A finite search gives tight bounds for repeated messages and adaptive yes/no questions. A separate offline browser study measures proposals, independent vetoes and actual input. Its experimental selection policies are outside the package.

## 2026-12-17 supplement · Which browser reads can safely overlap?

[When to Look Again](https://arxiv.org/abs/2612.12163) studies when an agent needs another observation. [One Step, Four Clocks](https://arxiv.org/abs/2611.31522) distinguishes decision time from the environment receiving an action. [VeriGUI](https://arxiv.org/abs/2604.05477) examines how to check effects under noisy execution. These motivate a narrower engineering question. If every release still needs fresh evidence, can an executor collect that evidence within the original time limit?

[The local experiment](browser-contact-recheck-2026-12-17.md) compares three packages. Checking references in the renderer and comparing listeners in groups reduced command counts. A concurrent transport exposed a remaining serial dependency between numeric text and its owner. Binding both to one feedback revision and checking them concurrently removed that dependency. In an isolated loopback test with a 20 ms delay on each individual read response, 12 of 12 tasks completed on the final build and 0 of 12 on the baseline. Both failed all 12 at 40 ms. These are repeated fixtures with controlled delays. The four public tasks produced equal success counts. No model was trained or benchmark ranking established.

## 2026-12-17 supplement · Can an interrupted selection avoid a new click?

[Safe Continuation](https://arxiv.org/abs/2612.02524) considers which facts a runtime must preserve after uncertainty. For a pointer action, whether ending the contact has already been attempted changes what can safely follow. Before that attempt, the exclusive touch path can request cancellation once. After that attempt it stops if the outcome is uncertain. Page events and transport replies remain separate evidence.

At 14 interrupted presses on the autocomplete fixtures, the previous mouse cleanup generated 13 off-target clicks. The touch path generated none. A removed option left only a pointer cancellation in the page trace. Only 13 cases supplied both cancellation events. Four further delivery interruptions left a contact without an observed end. This is a reason to isolate a failed session.

With the test suite running, touch completed 116/120 public trials and mouse completed 119/120. With the suite finished, both completed 120/120 on the same seeds. Touch took roughly 0.47 s longer per matched trial. These are repeated measurements on two related tasks under different scheduling conditions. [Design](browser-suggestion-contact-2026-12-17.md) · [Event-level audit](../bench/evidence/suggestion-contact-2026-12-17/check.py.txt)

## 2026-12-17 supplement · Which choices require new evidence?

[When to Look Again](https://arxiv.org/abs/2612.12163) studies learned observation boundaries. For literal autocomplete we can derive a necessary condition for committing to one row before a query. With identical instructions and initial observations, the valid row sets across possible responses must have a nonempty intersection. When each response has one valid row, a policy independent of the response achieves at most the largest row frequency in expectation. A local service returned 36 different answers, balanced across three rows. Each initial screenshot matched. The best fixed row covers 12 cases. The packaged feedback policy completed 36, with exactly one prefix query per case. Sequence numbers and prior trials are outside the fixed policy's information set.

[WindowsWorld](https://aclanthology.org/2026.findings-acl.750/) motivates inspecting intermediate results. We checked click receipts, field readback and storage separately. Five local saves produced the expected title while failing independent checks against the requested changes. Two other trials lost a reply after the page had already seen Submit. Neither action was replayed. In 13 of 14 interrupted presses Chromium still delivered an off-target click during cleanup. Restrict this path to isolated disposable pages.

[Protocol and scope](browser-suggestions-2026-12-17.md) · [Paired task and fault results](../bench/evidence/suggestions-2026-12-17/results.json) · [Reproduction](../bench/evidence/suggestions-2026-12-17/reproduction.md)

## 2026-12-17 supplement · How much history does a restarted agent need?

[Safe Continuation](https://arxiv.org/abs/2612.02524) studies indistinguishable observations that call for different continuations. [Promptly Crashed](https://arxiv.org/abs/2612.18011) prioritizes fault points using operation semantics. [SWE-sweep-GUI](https://arxiv.org/abs/2612.23840) highlights the difficulty of designing scenarios that expose application bugs. We used a bounded experiment with known transitions to separate a tool process exit, a contradictory replica, a delayed worker and the absence of a durable application record. These fixtures do not measure an agent's autonomous ability to discover such scenarios.

For the five allowed event histories of one reserved form operation, any pair has a distinguishing next observation. A deterministic compatibility decision from a persisted summary and that observation therefore requires at least five distinguishable summaries for perfect acceptance and rejection. With only four, even the best conservative partition discards at least one of thirteen legal one-step cases. This concerns history compatibility alone. A stable success report also requires fresh observation, and a new action requires its own authority.

[Proof, assumptions and experiments](settlement-prefix-2026-12-17.md) · [Two-query traces from the package](../bench/evidence/settlement-prefix-2026-12-17/matrix.json) · [Application transaction controls](../bench/evidence/settlement-prefix-2026-12-17/origin.jsonl)

## 2026-12-17 supplement · When a list of edited fields loses recovery information

Opening a panel and doing nothing can yield the same empty list of edits. Applying the same toggle to both states leads to opposite results. This is a small counterexample to inferring recovery from field progress alone, motivated by the downstream action criterion in [ReTrace](https://arxiv.org/abs/2610.27954). The [ordered execution experiment](browser-edit-run-2026-12-17.md) tests this distinction with a single panel transition, deterministic viewport plans and explicit form goals.

## 2026-12-17 supplement · How early can a form agent detect an invalid continuation?

[HiViG](https://aclanthology.org/2026.findings-emnlp.2147/) motivates checking a proposed input against the current interface and prior actions. [ReTrace](https://arxiv.org/abs/2610.27954) asks whether further actions still have the expected effects after recovery. We tested a restricted implication for browser forms. A pending control can acquire a different listener even when the current field and all visible values still agree. The executor now checks pending bindings and the policy for future writes before spending the current authorization. It separately records observed inputs, readbacks and application checkpoints.

The local paired experiment counts page events after an induced fault. It includes an intermediate version that misclassified click annotations on controls, then a narrower observation rule and five additional cases. [Assumptions and failure modes](browser-edit-plan-2026-12-17.md) · [Reproduction](../bench/evidence/edits-2026-12-17/reproduction.md)

## 2026-12-17 supplement · Can an interrupted writer safely yield to another?

[Li's LIMBO preprint](https://arxiv.org/abs/2609.29095) examines indeterminate writes under late commits. [Xu's fault-injection preprint](https://arxiv.org/abs/2611.23353) measures duplicate effects and recoverability separately. The [ICML study by Bu et al.](https://proceedings.mlr.press/v306/bu26b.html) motivates executable recovery tests. We tested a narrower problem with two application reservations and one host ledger. The application must serialize retirement with final effects. The host conditionally exchanges the old registration for a new one before any edit. In a separate target-only model, checking the original ID only at enqueue permitted duplicates in four of sixteen schedules. The same check at final write with per-ID deduplication permitted none in this finite set. [Assumptions, counterexample and results](browser-replacement-2026-12-17.md) · [Raw schedules](../bench/evidence/replacement-2026-12-17/contracts.jsonl)

## 2026-12-17 supplement · What must survive a crash before the reply?

[Measuring Session State Recovery for Crashed LLM Agents](https://arxiv.org/abs/2612.00477) studies what to preserve after a crash. The [Idempotency Is Not Recovery](https://arxiv.org/abs/2611.23353) preprint separates suppression of duplicate effects from recovery. In our [pre-response experiment](../bench/evidence/dispatch-2026-12-17/hard.jsonl), the application stopped the local execution child before its HTTP response. Recovery used a durable operation claim and fresh application reads. It verified two commits and two cancellations with the original page gone. The [protocol](browser-dispatch-2026-12-17.md) keeps the original input status unverified.

## 2026-12-17 supplement · When can a submit be retried?

[Bu et al. at ICML 2026](https://proceedings.mlr.press/v306/bu26b.html) examine recovery from policy errors. The [VeriCUA](https://arxiv.org/abs/2610.26469) and [Idempotency Is Not Recovery](https://arxiv.org/abs/2611.23353) preprints motivate a complementary question about which evidence survives a transport failure. In four [paired browser histories](../bench/evidence/release-2026-12-17/blind.jsonl), withholding both the release reply and the subsequent event read left identical diagnostic fields for a delivered click and a missing release. Retrying under those observations can duplicate the first effect. Stopping can omit the second. The [analysis and executable checks](browser-gesture-submit-2026-12-17.md) distinguish cancellation before release, evidence after release and independent task outcomes.

## 2026-12-16 supplement · Which effects survive an interrupted placement?

[ShowUI-π](https://showlab.github.io/showui-pi/) studies continuous drag control. [Task-State Governance](https://arxiv.org/abs/2610.20100) focuses on independently observed application state. [SecondChance](https://arxiv.org/abs/2611.31586) and [Measuring Session State Recovery for Crashed LLM Agents](https://arxiv.org/abs/2612.00477) motivate measuring error handling separately from endpoint scores. The latter three are preprints. This project tests one concrete consequence.

A shape may follow the pointer before mouseup. These two histories can produce the same geometry even if only one delivered the release. In the [isolated experiment](../bench/evidence/recovery-2026-12-16/boundary.jsonl), three such pairs had identical final shapes. Only the delivered releases with stable geometry supported an observation of an unacknowledged drop. The tool retained uncertainty in both cases. On a new request, the remaining placement problem was solved from current positions, with already satisfied objects fixed. The same observation does not establish whether a button was previously clicked. See the [method, measurements and limits](browser-placement-2026-12-16.md).

## 2026-12-16 supplement · Distinguishing a lost command from a lost acknowledgement

[Safe Continuation in LLM Agents](https://arxiv.org/abs/2612.02524) motivates a [paired browser experiment](browser-contact-2026-12-16.md) with the same failure reported at the input boundary before or after delivery. In four final-release pairs, the agent had identical command receipts despite opposite submission results. A separate trusted event signal identified all four observed clicks. The signal cannot establish application durability.

## 2026-12-16 supplement · Which unchecked choices can still be wrong?

The [research note](selection-certificates-2026-12-16.md) relates execution verification to binary matrix exchanges. It gives a constructive ambiguity test for two nested grouping systems, addresses joint loss of evidence sources, and separates fixed observation sites from repeated reads. The [executable experiments](../bench/evidence/rows-2026-12-16/reproduction.md) distinguish simulated count observations from the [browser's full selection checks](browser-visual-choices-2026-12-16.md).

2026-12-15 结合 [GUI-Cursor](https://proceedings.mlr.press/v306/zhao26c.html) 的逐步搜索思路与 [Preflight-Bench](https://arxiv.org/abs/2610.39282) 的动作有效性评估，在输入锁内核对按钮和相邻标签。新增[不重复样本评测](click-identity-2026-12-15.md)、[浏览器事件对照](click-identity-results.html)和[复算脚本](../bench/evidence/click-identity-2026-12-15/reproduction.md)。

2026-12-15 结合 [Preflight-Bench](https://arxiv.org/abs/2610.39282) 与 [One Step, Four Clocks](https://arxiv.org/abs/2611.31522)，用同一批重生成画面评测输入锁内的[截图复核](click-frame-2026-12-15.md)。留出集上相对四帧基线少漏 50 次，多误拦 12 次。[分组统计和复算](../bench/evidence/click-frame-2026-12-15/reproduction.md)

2026-12-15 借鉴 [GUI-Primitives](https://aclanthology.org/2026.emnlp-main.2620/) 对同一画面更换关系指令的设计，用 [CORD-v2](https://github.com/clovaai/cord) 的标注构造五个收据字段定位任务。[四组实验](text-layout-2026-12-15.md)分开评估定位逻辑、图像处理和同帧复核。按收据重采样，另核对批量查询和逐字段查询的坐标、放弃和 OCR 次数。[复算方法](../bench/evidence/text-layout-2026-12-15/reproduction.md)

2026-12-15 结合 [PointerBench](https://arxiv.org/abs/2610.31274) 和 [DragOn](https://arxiv.org/abs/2606.06322)，分别评估插入点、包围框和拖选端点。[本地试验](text-pointer-2026-12-15.md)把截图和文字指令固定，分别更换识别方式或定位算法。新旧版本采用同一份文档 OCR。新入口的 OCR 对照同时改变尺寸和分割模式，不能从中区分两项改动的贡献。[复算方法](../bench/evidence/text-pointer-2026-12-15/reproduction.md)

2026-12-15 追加[同名词与样式识别](text-style-2026-12-15.md)。结合 [Reading ≠ Seeing](https://arxiv.org/abs/2603.08497) 对字形识别的研究与 [Grounded Policy Learning](https://arxiv.org/abs/2612.04357) 的成对对照设计，分别固定指令、画面和 OCR 数据。交付包再用独立的 [256 张公开训练图](../bench/evidence/text-style-2026-12-15/sample.json)校验，保留误定位和放弃率。[复算命令](../bench/evidence/text-style-2026-12-15/reproduction.md)

参考 [SafeGround](https://arxiv.org/abs/2602.02419) 的不确定性校准研究，在前两批固定定位成功率估计表，再用[第三批 256 张文档](text-style-results.html)比较不同误选代价下主动放弃的得失。该实验只影响离线分析。

2026-12-15 追加[词内边界与选区回读](browser-highlight-2026-12-15.md)。参照 [Grounded Policy Learning](https://arxiv.org/abs/2612.04357) 设计同指令、同拖动轨迹的对照。借鉴 [When to Look Again](https://arxiv.org/abs/2612.12163) 关于观察时机的研究，分别检验移动、释放及提交时的页面状态。[DragOn 公开文字子集](https://huggingface.co/datasets/Hcompany/DragOn)的原图坐标同时命中从整词边缘 118/250 提升至字符边界 135/250。[分组核对与交互回放](browser-highlight-results.html)

后续研究见 [2026-12-13 视觉定位与落点复核](visual-freshness-2026-12-13.md)，补充 ClickWise、区域变化检测、跨帧复用与执行阶段的实测结果。

2026-12-15 追加[拖动轨迹与稳定排列](browser-reorder-2026-12-15.md)。结合 [ShowUI-π](https://arxiv.org/abs/2512.24965) 对连续控制的研究与 [ASIL](https://aclanthology.org/2026.findings-emnlp.1855/) 的结构化状态思路，在同一组九宫格上对照直接拖动、固定修正和按插入位修正。提供[逐事件回放](browser-reorder-results.html)及首轮未绑定的记录。

2026-12-14 追加[日历规划与浏览器实测](browser-calendar-2026-12-14.md)。参考 [Agent+P](https://aclanthology.org/2026.aacl-long.26/) 对界面状态和路径的建模，以及 [ActionEngine](https://arxiv.org/abs/2602.20502) 对状态转换的复用。选月任务用日期算术推导下一步，换月后根据当前可见网格重新绑定。保留了动画展开时过早操作的失败记录和同条件复测结果。

## 研究范围与口径

本报告调研截至 **2026-12-08** 的公开前沿工作，重点覆盖真实桌面/跨平台长程任务、GUI grounding、主动感知、原生 agent loop、混合界面、轨迹验证与基准完整性。结论用于指导本项目演进，不把论文分数当作本仓能力，也不把不同基准、步数、工具权限和采样预算下的数字直接横比。

## 优先精读论文

| 论文 | 时间 / 链接 | 核心方法 | 关键结果与边界 |
| --- | --- | --- | --- |
| **OSWorld 2.0: Benchmarking Computer Use Agents on Long-Horizon Real-World Tasks** | 2026-06 · [arXiv:2606.29537](https://arxiv.org/abs/2606.29537) | 108 个真实长程工作流；31 个自托管服务；平均 27.25 个终局 checkpoint；动态消息、模拟用户、跨应用状态与安全审计 | 最强配置仅 **20.6% binary / 54.8% partial**；中位人工操作约 1.6 小时；失败集中在隐式状态、多条目跟踪、冲突消解、动态环境和终局验证，而非基础点击 |
| **OS-Omni: Benchmarking Generalist Computer-Using Agents on Long-Horizon Workflows Across Platforms** | 2026-11 · [arXiv:2611.34232](https://arxiv.org/abs/2611.34232) | Windows/Ubuntu/macOS/iOS/Android/Web 六平台 + 跨平台工作流；版本化 300 任务波次；可执行 final-state evaluator | 最佳模型 macro 68.5%，人类 77.3%；Linux 强、iOS/macOS 弱；视觉定位、状态跟踪、持久化和平台时序是主要失败源 |
| **Evolving Agent Interfaces (Agent S4)** | 2026-10 · [arXiv:2610.28601](https://arxiv.org/abs/2610.28601) | 固定 task agent/harness，元 agent 从合成任务轨迹进化“接口仓库”；mutation/crossover + 留出验证选择；训练证据与验证证据隔离 | Qwen3.8-27B 在 OSWorld V2 从固定界面 **5.56%→25.93% binary**，成本略降；仓库可迁移到其他模型。说明接口设计本身应是可学习、可版本化的软件产物 |
| **Pack Light, CarryOn: Building Object-Oriented Context for Long-Horizon Agents** | 2026-10 · [arXiv:2610.18784](https://arxiv.org/abs/2610.18784) | 以可复用任务对象组织续执行上下文：continuation carriers + execution context + live tail；跨 fold 仅修订受证据/环境检查影响的载体，未受影响记录直接继承 | OSWorld 2.0 partial **+5.8%**、BrowseComp-Plus **+7.0%**，total token 分别 **−51.9% / −22.9%**；证明长程上下文应围绕“可复用进展”而非历史压缩 |
| **AgentHorizon: Evaluating Agentic Judges for Long-Horizon Computer-Use Tasks** | 2026-10 · [arXiv:2610.11050](https://arxiv.org/abs/2610.11050) | 1,373 个 instruction-trajectory 对、166 小时三 OS 人类轨迹；用相似但不兼容指令构造负例，评测 judge 定位隐藏证据的能力 | 最佳 agentic judge 仅 **80.9% balanced accuracy**；工具使用对部分模型有帮助但伤害开源模型，长轨迹裁判仍漏约束与副作用 |
| **Video-Based Reward Modeling for Computer-Use Agents (ExeVR)** | 2026-03 · [arXiv:2603.10178](https://arxiv.org/abs/2603.10178) | ExeVR-53k 视频-任务-奖励数据；对抗指令翻译生成步级负例；时空 token pruning 保留决定性 UI 变化 | ExeVRM-8B **84.7% accuracy / 87.7% recall**；支持方法无关的执行视频评估，但模型裁判不能替代独立终局 oracle |
| **CUA-Gym: Scaling Verifiable Training Environments and Tasks for Computer-Use Agents** | 2026-05 · [arXiv:2605.25624](https://arxiv.org/abs/2605.25624) | Generator/Discriminator/orchestrator 共生成任务、环境与奖励；执行过滤 + LLM 多数投票 + agent rollout；110 个环境、32,112 个可验证 tuple | 说明可扩展 RLVR 需要“任务-环境-奖励”一致性与反事实/执行验证；本仓只借鉴验证治理，不虚构训练环境 |
| **Agent World Model in the Wild (WildAWM)** | 2026-10 · [arXiv:2610.26828](https://arxiv.org/abs/2610.26828) | GUI + MCP + CLI 联合环境合成；solvability/difficulty/verifier 质量门；异质 rollout、跨 judge 一致性与反事实探测 | 341 个长程环境任务对，GPT-6-Astra 仅 60%；验证器可靠性必须独立审计，不能由生成器自证 |
| **Scaling Agents for Computer Use (Agent S3 / Behavior Judge)** | 2025-10 · [arXiv:2510.02250](https://arxiv.org/abs/2510.02250) | 多 rollout wide scaling；把 `(before, action, after)` 压成 behavior narrative；比较式 VLM judge 选最优轨迹；GUI policy 可调用 bounded coding agent | OSWorld 100 步 **72.6%**；独立初始状态是前提，真实 live desktop 并发 rollout 会互相污染，不能无条件套用 |
| **UI-TARS-2 Technical Report** | 2025-09 · [arXiv:2509.02544](https://arxiv.org/abs/2509.02544) | 原生 GUI-centered policy；data flywheel；异步、有状态多轮 RL；GUI + 文件系统 + 终端 + MCP/SDK 混合环境；工作记忆 + 情景记忆 | OSWorld 47.5、WindowsAgentArena 50.6、AndroidWorld 73.3（当时基准口径）；长期优势来自可验证任务、在线 on-policy 数据与稳定环境，而非单条 prompt |
| **Learning Active Perception via Self-Evolving Preference Optimization for GUI Grounding (LASER)** | 2025-09 · [arXiv:2509.04243](https://arxiv.org/abs/2509.04243) | 先预测 focus region，再裁剪定位；Monte Carlo 估计候选区域质量；IoU 过滤保证多样性；按难度迭代多步感知 | ScreenSpot-Pro：Qwen2.5-VL-7B **26.8→47.5**，GTA1-7B **55.7**；学到的注视区域约为原图 20%，支持“有目的地看” |
| **Agent S2: A Compositional Generalist-Specialist Framework** | 2025-04 · [arXiv:2504.00906](https://arxiv.org/abs/2504.00906) | Mixture-of-Grounding：视觉、OCR 文本、表格结构专家；Manager/Worker 分层；每个子目标后主动重规划 | 小专家模型可优于大通用模型；移除 textual/structural expert 会降低对应子任务成功率；主动规划在长预算下收益更大 |
| **ScreenSpot-Pro** | 2025-04 · [arXiv:2504.07981](https://arxiv.org/abs/2504.07981) | 高分辨率专业软件 grounding 基准，23 应用、3 OS、文字/图标两类目标 | 小目标、密集界面和跨应用泛化仍是硬问题；应作为 grounding 质量诊断，而非端到端任务证明 |
| **MCPWorld** | 2025-06 · [arXiv:2506.07672](https://arxiv.org/abs/2506.07672) | 统一评测 API-only、GUI-only 与 hybrid computer-use agent | 工具选择与混合执行是独立能力维度；不能把“所有操作都走像素”当作通用最优策略 |
| **OSWorld-MCP: Benchmarking MCP Tool Invocation In Computer-Use Agents** | 2025-10 · [arXiv:2510.24563](https://arxiv.org/abs/2510.24563) | 专门评测 computer-use agent 的 MCP 工具调用 | 工具选择、参数构造、调用与失败处理是独立于像素点击的能力维度；混合执行需要可信端口、允许列表、审批与独立回执，不能把元数据路由当成真实执行 |
| **Do Androids Dream of Breaking the Game? (BenchJack)** | 2026-05 · [arXiv:2605.12673](https://arxiv.org/abs/2605.12673) | 8 类基准缺陷、30 问 Agent-Eval Checklist、自动化对抗审计与修补 | 10 个主流 agent 基准均发现可利用缺陷，共 219 个；OSWorld  exploit 链包括 grader-host RCE、VM 状态伪造和失败动作免费得分。基准可信度必须独立于 agent 成绩治理 |

## 2026-12-05 增量精读

在原有基线上，本轮补核了截至 2026-12-03 的一手论文：

| 论文 | 时间 / 链接 | 核心方法 | 关键结果与对本项目的含义 |
| --- | --- | --- | --- |
| **Screenshots Are Not State: Transactional Verification and Compilation for GUI Agents (CommitJIT)** | 2026-11 · [arXiv:2611.39728](https://arxiv.org/abs/2611.39728) | 只在状态/政策边界执行确定性 before-commit 检查、write-ahead saga、分级 post-write read-back、本地视觉 verifier 与可验证 replay | 多应用企业任务 Silent Error Rate 从 95.5% 降至 27.3%，60 次 Docker 升级零原始字段外泄；说明“调用过”必须升级为“提交前条件—写入—独立读回”的事务契约 |
| **Workflow-GYM** | 2026-06 · [arXiv:2606.11042](https://arxiv.org/abs/2606.11042) | 56 款专业软件、338 个 30–110 步真实工作流，覆盖数据分析、工程设计等六领域 | 最强模型单次成功率仅约 30%；失败集中在 workflow stage omission、error propagation、objective drift 与专业环境理解，长程规划需要显式阶段依赖与遗漏检测 |
| **StateAct: Program State, before Pixels** | 2026-07 · [arXiv:2607.22798](https://arxiv.org/abs/2607.22798) | code-first 主 agent 直接读写文件/DOM/后端状态，GUI 子 agent 只处理少量子目标，独立 finish gate 复核保存结果 | OSWorld 2.0 binary 20.6%→26.9%、partial 54.8%→61.6%，成本约降 9 倍；纯 code-only 仅 45.9% partial，说明程序状态与 GUI 必须互补 |
| **Hybrid Computer Use (HCU)** | 2026-10 · [arXiv:2610.41432](https://arxiv.org/abs/2610.41432) | 统一 programmatic/code/CLI、AX 语义与 GUI 视觉三通道，AX 工具返回紧凑观察、批量执行与 AX diff，并防通道切换陈旧状态 | OSWorld 2.0 上取得最佳 partial/binary；下一代接口应允许通道组合，但每次切换都要绑定同一状态修订与 surface |
| **Towards Hyper Agents for Long-Horizon Computer Use (openJiuwen)** | 2026-11 · [arXiv:2611.36988](https://arxiv.org/abs/2611.36988) | 固定任务事实位置、限制截图上下文、跟踪预算/未保存工作/重复失败；动作前只读可行性探测；动作后显式标记与新鲜窗口捕获 | OSWorld-Verified 93.5%；证明长程 harness 的状态管理、前置探测与动作后读回本身就是独立性能来源 |
| **From Interaction to Capability: Task Advancement as State and Supervision (TAM)** | 2026-10 · [arXiv:2610.37482](https://arxiv.org/abs/2610.37482) | 把“已验证的任务进展”作为状态，提炼保留 required inputs / expected outcomes / verification conditions 的可复用操作 | Advancement State 将 MobileWorld GUI-only 从 12.0% 提到 28.2%，全方法相对增益 17.6%、每解题任务 token 降 38.7%；进展记忆应以 Verified Progress 为单位，而非原始动作 |
| **Subgoal-aware Memory Graph for GUI Agent** | 2026-10 · [arXiv:2610.31307](https://arxiv.org/abs/2610.31307) | 将连续同意图动作抽象为 subgoal，并以图组织可合并、扩展、检索的子目标经验 | SPA-Bench 相对基线 +11.11%；单动作过细、整轨迹过粗，subgoal 是跨任务复用的合适粒度 |
| **CompAct-Bench** | 2026-11 · [arXiv:2611.25673](https://arxiv.org/abs/2611.25673) | 在成功轨迹中插入压缩边界，以固定保留比评估压缩对后续完成的影响 | 前沿模型在激进压缩下仍显著退化；常见失败不是只丢信息，而是把未解决问题压成“ apparent conclusion ”、忘记已建立结果或重复执行 |
| **Harness Tax for GUI Agents** | 2026-11 · [arXiv:2611.36377](https://arxiv.org/abs/2611.36377) | 126 种 action interface / output protocol / observation-history 组合，量化固定模型跨 harness 的性能波动 | 仅改 action interface 可让两个模型排名反转，history compression 平均降分；接口与历史表示必须视为被版本化、被基准化的契约，而非实现细节 |
| **FoveaFocus** | 2026-12 · [arXiv:2612.05094](https://arxiv.org/abs/2612.05094) | 以冻结模型坐标采样做并行宽度搜索，按候选簇密度 warp 同时保留全局与局部视图，再用一致性门控 refinement 深度 | ScreenSpot-Pro 最高 +18.47 点、OSWorld-G 最高 +7.06 点；下一步 grounding 可从“预算内多 ROI”升级为坐标驱动的 foveated width/depth，但需保留现有候选约束与本地专家门 |
| **Afterglow / Visual Evidence Persistence** | 2026-12 · [arXiv:2612.05190](https://arxiv.org/abs/2612.05190) | 在动作执行前比较原始、无截图与多种截图注意力抑制因子下的 action-type/click 似然；用干净校准集 bound 基线、标准化并设 98 分位阈值 | 15 个攻击/基准设置 AUROC 0.964–1.000，TPR 83.0–100%、FPR 0.7–5.2%；直接 VEP regularization 可把 AUROC 降至约 0.8。说明安全监控应检测“视觉证据在抑制下仍持久”，但需要宿主模型暴露 attention/logprob 能力，且不能外推为通用 prompt-injection 检测 |
| **HybridSpec-CUA** | 2026-12 · [arXiv:2612.00870](https://arxiv.org/abs/2612.00870) | 以不可逆性而非状态变化放置 review boundary；弱模型提议，强模型在边界联合评估已执行与待执行调用，不假定 rollback | OSWorld 2.0 强模型 token 降 87.8%、速度 1.27×，任务分仅降 2.24；未来可做不可逆性感知的推测执行，但当前 Action Spine 必须先提供可靠边界与读回 |
| **World Decision Model (WDM)** | 2026-12 · [arXiv:2612.00802](https://arxiv.org/abs/2612.00802) | actor-independent sidecar 维护 Decision-Sufficient State、provenance 与 authorization scope，预测候选动作效果并做单次行为决策 | WDM-27B 在四类轨迹基准取得 91.03% AUROC；说明安全监控应从单动作分类升级为跨步决策状态，但模型判断不能替代确定性授权与终局 oracle |
| **CUAnything** | 2026-12 · [arXiv:2612.02927](https://arxiv.org/abs/2612.02927) | 用 semantic contract 把 API/structured workflow 编译为保留操作、状态转移与可见证据的 GUI workbench | 600 个 AutomationBench 工作流上 API 56.17% 对 GUI 9.17%；程序化工作流到 GUI 的语义保真编译是基准与数据飞轮的关键基础设施 |
| **Beyond Binary Benchmarks** | 2026-12 · [arXiv:2612.02758](https://arxiv.org/abs/2612.02758) | 记录 client hardware 上每步延迟、token 增长、VRAM 组成与 GPU 利用率，并构建 trace failure taxonomy | 长上下文 serving state 可超过静态权重，整帧重编码迅速吞掉上下文；on-device 评价必须同时看成功、时延、内存与上下文轨迹 |

## 2026-12-05 第二轮增量精读（12-01～12-03）

截至 2026-12-05 的 arXiv 一手查询中，相关 computer-use/GUI 条目最新提交为 2026-12-03；本轮补核以下论文：

| 论文 | 时间 / 链接 | 核心方法 | 关键结果与对本项目的含义 |
| --- | --- | --- | --- |
| **RevGuard: Transactional, Version-Bound Contracts for LLM Document Editing** | 2026-11 · [arXiv:2611.40161](https://arxiv.org/abs/2611.40161) | 把指令编译为不可变、版本绑定的编辑契约；独立 verifier 复核后，由确定性投影安装最小权限，只提交精确预览状态 | 144 个 LaTeX 仓库 episode 全部终止且注入故障零提交；900-cell 压力测试中契约协议零故障提交，而非托管 patch 基线超过 100 次。任务效用未证明增益，说明事务契约首先保证 containment，不能冒充语义正确 |
| **Reliable Agentic Data Systems** | 2026-11 · [arXiv:2611.36738](https://arxiv.org/abs/2611.36738) | 以 agent 答案/动作携带的 obligation 为中心，记录结果有效条件、输入是否变化、证据血缘与时间；在信息所在层做确定性检查 | 可靠性是端到端系统属性；应“记录有效性条件—确定性执法—保留 lineage/time—暴露不可机械消解的不确定性”，直接支持版本绑定提交契约 |
| **Grounded Policy Learning for Computer Use Agents** | 2026-12 · [arXiv:2612.04357](https://arxiv.org/abs/2612.04357) | 用反事实屏幕对训练 agent，让动作必须匹配当前屏幕而非仅对任务/历史合理；CUASense 衡量屏幕敏感度 | Qwen3.5-9B 在 OSWorld-Verified 从 37.6%→48.0%，UI-Venus-2-9B 从 63.6%→68.3%；说明执行前必须绑定当前感知修订，不能凭历史惯性盲操 |
| **Shell or Screen? Benchmarking Personal Assistant Agents on a Computer in Use** | 2026-12 · [arXiv:2612.04217](https://arxiv.org/abs/2612.04217) | 207 个任务把用户意图隐含在计算机状态中，测试助手能否观察情境并选择 shell/screen、时机与动作 | 最佳模型仅 59.9%；两条已发表 shell/screen 规则接近无指引基线。给出情境事实后平均成功率 37.5%→67.9%，说明混合路由必须消费真实状态事实，而不是静态规则 |
| **SparseGUI: Accelerating Long-Horizon GUI Agents with Learned Sparse Attention** | 2026-12 · [arXiv:2612.02762](https://arxiv.org/abs/2612.02762) | 学习 query-aware sparse attention，在保留全分辨率截图历史的同时选择相关 token | 长程视觉依赖基准上 48.9% 对短历史 9.8%；100 步上下文 160–196k token 时仍加速并降低显存。支持“保留可检索证据引用”，而不是只保留最近摘要 |
| **HealthOpsBench: Administrative Work in Outpatient Neurology** | 2026-12 · [arXiv:2612.06078](https://arxiv.org/abs/2612.06078) | 40 个真实行政任务，跨文件、FHIR 服务、EHR/payer portal，要求证据检索、冲突消解与可交付结果 | 最佳模型 46.7%；换 API 访问后最佳 56%，但冲突与隐藏状态失败仍在。说明程序化通道能改善效率，却不能替代证据绑定与独立读回 |
| **See, Plan, Act: Aligning Task Progress and Action Execution in GUI Reinforcement Learning** | 2026-12 · [arXiv:2612.05569](https://arxiv.org/abs/2612.05569) | 用在线 rollout 证据按任务进展分配 step credit，并用逐步视觉执行反馈校准动作更新 | 4B/9B 平均任务成功率较 GRPO 分别 +14.3/+5.7 点；支持把“任务进展”和“动作执行反馈”分开建模，而非只用终局二值奖励 |
| **Visual Authority Drift** | 2026-11 · [arXiv:2611.38080](https://arxiv.org/abs/2611.38080) | 研究 GUI choice architecture 诱导的越权；提出 Mutual Authorization Verification 联合验证任务成功与最小权限 | 越权线索下任务成功率 98–100%，但最小权限正确率仅 12–40%；MAV 将权限正确率提到 96–100% 且保持任务成功。说明授权范围必须独立于动作效果验证 |
| **GUI-JEV: Grounded Action Selection for Fast GUI Automation** | 2026-11 · [arXiv:2611.35786](https://arxiv.org/abs/2611.35786) | 单步 grounded control + 专用动作/参数头；replay-verified data flywheel 用原生任务评估和新鲜桌面精确回放过滤演示 | OSWorld-JEV 48.84、1.65s/step，组合 on-demand writer 后 OSWorld-Verified 62.33；支持把可重放验证作为动作数据与契约测试的共同底座 |
| **FireAnt: Efficient on-device agentic phone control** | 2026-12 · [arXiv:2612.06285](https://arxiv.org/abs/2612.06285) | API-first 训练环境 + Portable Action Layer，使同一策略在 mock API 与真实设备间迁移 | 在 success/efficiency 上 Pareto 主导 GUI-grounded 与通用基线；说明环境接口本身是可编译、可移植的契约，但真实 GUI 回退仍必须保留 |

## 2026-12-05 第三轮增量精读（跨步状态、时序与证据）

arXiv 一手查询以 `submittedDate:[202612010000 TO 202612052359]` 复核，相关 computer-use/GUI 条目最新提交仍为 2026-12-03；本轮补核以下论文：

| 论文 | 时间 / 链接 | 核心方法 | 关键结果与对本项目的含义 |
| --- | --- | --- | --- |
| **SEAM: Computer-Use Agents Know the Harm Between Screens, and Commit It Anyway** | 2026-11 · [arXiv:2611.22971](https://arxiv.org/abs/2611.22971) | 600 个多步跨应用 OSWorld 任务：指令与每个单屏均良性，只有跨屏事实组合才有害；minimal-pair 变体由 server log 评分 | 通用 agent 最高 **92%** 执行组合伤害；能打开决定性页面并在被问及时识别风险，却仍在执行时确认。说明“看见证据/识别风险”不等于“在执行边界使用证据”，需要跨步状态与确定性执法 |
| **Signals, Not Verdicts: Stateful Runtime Protection for Tool-Using Agents (PrismGuard)** | 2026-12 · [arXiv:2612.06137](https://arxiv.org/abs/2612.06137) | State Tracker 将确认历史增量拆成 Task Intent 与 Execution Environment；来源标签观察与待执行参数分离，Signal Guard 输出 typed risk signals，再由确定性规则组合 | 四类离线动作安全基准最高 **91.02% F1**；闭环 AgentDojo 攻击成功率 **36.58%→8.26%**，良性效用 **89.41%**，平均 Guard 等待 **138.7ms**。支持“状态维护与 verdict 解耦”，但模型信号不能替代确定性授权 |
| **Don’t Sleep, Keep Watch: Proactive Perception for Computer-Use Agents (NightWatch)** | 2026-11 · [arXiv:2611.28947](https://arxiv.org/abs/2611.28947) | 0.8B System-1 watcher 持续流式监控界面状态，使 VLM agent 每次决策都绑定当前环境，而非离散旧截图 | OSWorld 非推理墙钟 **−33%**、浪费 **−53%** 且成功率不降；DynaCU-Bench **39.5%→44.2%**。说明感知时序本身是独立能力，当前仓已有新鲜度门，但缺连续 watcher 与 pending-action 时序账本 |
| **One Step, Four Clocks: How GUI Agents Fall Out of Step (Chronotope)** | 2026-11 · [arXiv:2611.31522](https://arxiv.org/abs/2611.31522) | 建模环境变化、观察可用、决策承诺、动作回执四个事件（EODA）；控制器保留紧凑交互历史并选择 keep/update/redecide pending action | Moving Balloon 上更新 pending click 将成功率 **0%→100%** 而不改变响应时间；中位端到端延迟 **−85.5%**。说明动作正确性取决于承诺时点，而非仅模型输出坐标 |
| **Perdura: The Model Decides, the Runtime Keeps State** | 2026-12 · [arXiv:2612.05288](https://arxiv.org/abs/2612.05288) | CodeAct harness 的 runtime 维护程序状态并向模型投影；模型只决策，不每步从 transcript 重建现状 | 七个/八个模型-基准组合位于 score-cost Pareto frontier；去掉状态机制后强模型成本高 **11–38%**，运行中被杀可从存储状态恢复。支持把 runtime state 作为一等公民，但本仓应先做秘密安全、无执行权的 DSS 账本 |
| **EVIDENT: Evaluating Evidence Grounding in GUI Agents** | 2026-11 · [arXiv:2611.20488](https://arxiv.org/abs/2611.20488) | 220 个真实英/韩 GUI 任务，人工标注必须验证的证据；分离 TSR（结果）、ESR（必要证据观察）、GSR（claim 级证据支持） | 表面任务成功与证据支持存在显著差距，上下文与视觉任务尤其明显。说明终局可信度不能只看 outcome，还要审计 claim 是否被当前证据支持 |
| **Risk-Aware Decision-Making in LLM Agents: Evaluating Abstention, Verification, and Evidence Freshness** | 2026-12 · [arXiv:2612.05236](https://arxiv.org/abs/2612.05236) | 受控工具域比较 direct/cautious/self-review/always-verify/checklist；显式加入证据时间戳与事件日志有效性 | 32B 模型移除 evidence freshness 后 paired accuracy 下降 **18.1pp**，但单因素 stale-evidence 准确率仍仅 **58.3%**。说明新鲜度必须由 runtime 确定性维护，不能靠模型自述 |
| **Drift Monitor: Calling a Smarter Model Only When a Cheaper Agent Drifts** | 2026-12 · [arXiv:2612.06122](https://arxiv.org/abs/2612.06122) | 3.35B 外部 monitor 读取 session 并输出 drift 分数，超过阈值才调用强 advisor；训练含近同轨 on-course twin | 留出真实 session AUROC **0.960**、干净步误报 **5.4%**；闭环未请求文件 **2.48→0**、任务检查 **84%→99%**，advisor 调用在漂移会话 **29%**、干净会话 **2%**。支持把 drift 作为可观测信号，但删除、拒改与请求内漂移仍是边界 |

## 2026-12-07 增量精读（harness 进化、记忆与效率）

| 论文 | 时间 / 链接 | 核心方法 | 关键结果与对本项目的含义 |
| --- | --- | --- | --- |
| **GUI-HARVEST: Self-Improving GUI Agents through Evidence-Driven Harness Evolution** | 2026-10 · [arXiv:2610.00948](https://arxiv.org/abs/2610.00948) | 冻结骨干模型，重复 rollout 作为联合证据；对齐模型输出、执行动作与前后屏，跨任务聚类复发失败，预记录预测后有界编辑 harness，并以重复执行验证 | OSWorld-Verified 六类骨干均有一致 held-out 增益，Qwen3-VL-32B-Instruct 全 suite +12.33 点；冻结 harness 迁移使 GPT-5 在 WindowsAgentArena 50 步 +13.87pp。说明下一代增量应是“证据→失败模式→预记录预测→候选验证”，而非直接自动改源码 |
| **Freehand: The Bitter Lesson Comes to Agent Harnesses** | 2026-12 · [arXiv:2612.02442](https://arxiv.org/abs/2612.02442) | 只给模型 shell、自编辑记忆与资源计量，其余 prompt/工具/超时/压缩由模型决定 | 五领域三前沿模型族 11 个设置平均 +5.1 分、成本 −49%，但弱模型上第一方 harness 重新占优。说明 harness 不是越厚越好，任何自动化进化都必须同时验证成功、成本与回归 |
| **MemGUI-Bench: Benchmarking Memory of Mobile GUI Agents in Dynamic Environments** | 2026-02 · [arXiv:2602.06075](https://arxiv.org/abs/2602.06075) | 128 个记忆密集任务、26 应用、64 mirror pairs；短时保持与跨会话学习分层评估 | 现有基准仅 5.2–11.8% 任务涉及记忆；显式长时记忆使跨会话学习 +21.9pp，但跨应用迁移与成本仍是瓶颈。支持把记忆保真、镜像任务与效率纳入 harness 验证 |
| **Lumine 2: An Open Generalist Agent for Completing Full-Length AAA Games** | 2026-12 · [arXiv:2612.02332](https://arxiv.org/abs/2612.02332) | 24 秒近期历史 + 多分钟情景记忆，SASH 推理引擎在单卡实时维持长时间会话 | 完成《赛博朋克 2077》23.7 小时与《蜘蛛侠 2》约 23 小时主线；作者判断低层控制已非主瓶颈，多模态记忆与上下文学习是下一前沿。对桌面 agent 的启示是长会话状态与记忆必须独立审计 |
| **Time to Ground: Can GUI Grounding Match Human Efficiency?** | 2026-11 · [arXiv:2611.41659](https://arxiv.org/abs/2611.41659) | 9,160 个真实录屏 grounding 任务，标注人类专家时间，提出 H-GATE 联合准确率—延迟指标 | 复杂界面、小目标与严苛时效下所有 agent 仍显著落后人类；延长推理和 zoom 通常降低效率。说明定位收益必须与 token、延迟和人工参照一起报告 |

## 研究结论

### 1. 竞争焦点已从“会点击”转向“长程状态正确性”

OSWorld 2.0 与 OS-Omni 一致表明：局部动作成功率和终局任务成功率已经脱钩。 strongest agents 能取得较高 partial score，却经常丢失约束、漏掉动态更新、未保存最终产物或没有验证隐藏状态。因此本项目后续投资顺序应是：

1. **任务状态与约束账本**：显式保存 goal、约束、证据、决策、checkpoint、失效与修复关系；
2. **独立终局验证**：文件、DOM/CDP、UIA、系统与领域 observer 的 quorum；
3. **证据因果图**：跨帧保留“观察到什么、据此做了什么、实际改变了什么”，而不是只留最后一张截图。

### 2. Grounding 必须是多专家 + 主动感知，而非单模型坐标猜测

Agent S2 与 LASER 共同支持：通用模型负责语义和规划，专用专家负责文字、结构、视觉几何；遇到歧义再主动裁剪/复核。有效 ROI 不应只由“候选缺失”触发，还应考虑目标尺寸、标签歧义、专家冲突、历史先验和预期信息增益。

### 3. 原生 loop 要与混合界面共同演进

UI-TARS-2、MCPWorld、Agent S3 与 Agent S4 都说明：纯 GUI 不是最优统一接口。理想 agent 应在 **GUI、DOM/CDP、文件、终端、MCP/API** 之间选择可靠且可验证的路径，同时保持同一任务状态、预算、审批和审计契约。Agent S4 进一步指出：接口仓库本身可以从经验中进化，但必须版本化、留出验证，并保留回滚。

OSWorld-MCP 进一步把工具调用本身拆成独立评测维度。本项目据此新增默认关闭的 `McpInvocationLedger` 纯核：工具/surface/session/lifecycle/风险允许列表、审批作用域与过期约束、有界 canonical 参数、敏感键拒绝、绑定 dispatch、独立回执与快照完整性；随后增加 `McpInvocationAdapter`，只调用显式注入的 transport 与 independent observer，绑定 server/tool/action/lifecycle，超时/异常/畸形/未知派发零自动重试，observer 不能自证 verified；再增加 `McpStdioTransport`，通过显式 spawn 与精确启动允许列表实现无 shell、空环境、有界换行 JSON-RPC、initialize/initialized/tools/call、并发拒绝、超时/退出/畸形消息失败闭合与零自动重启。真实 Windows 本地 MCP 子进程十场景三轮配对 A/B 已 **PASS**：60 行，legacy **30/30**、contracted **30/30**；contracted **15/15** 策略/审批/绑定场景零派发，6/6 独立验证、3/3 工具失败、6/6 超时/畸形保持未知且未验证，60 个 invocation 唯一、零秘密标记、全部清理通过。零网络回放与 offline 均 `requestCount=0`，evidence digest `b2bbb91901e6b99df3d7a4a295f2bc8da3690dbe8e1f6b811f9e1275bc11f1da`。当前聚焦测试 **41/41**、distCoreCoverage **8/8** 通过；三者不打开远程网络、不发现服务器、不读取凭据，MCP 仍报告 `available: false`。该证据只覆盖真实 Windows 本地进程协议与机制边界；在外部真实服务器互通、秘密管理、独立观察与未知派发语义齐备前，不宣称真实 MCP 任务收益、跨平台或 SOTA。

在传输层之上，本项目又把 MCP 接入默认关闭的自主环执行面：`mcp_invoke` 经可信 `McpExecutionGateway` 绑定 server/tool/action/surface/session/lifecycle，runtime 保留新鲜度、Decision State、Commit Contract、VEP、EODA、Action Spine 与独立终局；`autoPilot` 在宪法前用宿主工具元数据提升风险，模型不能自铸风险或审批。注入式 dist A/B 的 **48 行**证据显示 baseline 零派发，contracted 保留 **3** 次 verified、**3** 次 unverified、**3** 次未知派发错误，并在 **15** 个策略/审批/绑定场景零派发；全部 `networkRequests=0`、`requestCount=0`，offline PASS，evidence digest `a10c01270862770f56d2665409cbb7a1a0bdf98d0073bbc924714b54b6cb09ee`。该结果仍是机制证据，不能替代真实 MCP 服务器、模型规划与长程任务配对评估。

最新基准进一步把缺口指向任务级闭环：MCPMark 用 127 个真实 CRUD 工作流和可编程验证器压测多工具协作；MCP-Atlas 使用 36 个真实 server、220 个工具和 1000 个任务，任务通常需要 3–6 次调用并跨 server 编排；WeaveBench 与 OS-Omni 强调长程 hybrid 工作流必须以真实交付物和可执行 final-state evaluator 判定成功；RecreationWorld 指出 agent 常跳过“最终编辑—重启—检查”的严格闭环；LongHorizon-Harness 则把任务状态移出执行上下文，由 fresh-context executor 修改环境、read-only auditor 只用独立环境事实更新状态。本项目已据此用真实本地 MCP 子进程跑通完整自主环，并以独立任务证据和 final-state observer 验证任务完成：八场景双臂三轮 **48 行 PASS**，baseline **0/24 派发、0/24 achieved**，contracted **6/24 achieved、18/24 aborted**；verified **6**、unverified **3**、failed **3**、error **6**、denied **3**、escalated **3**，策略/审批阻断 **6/6 零派发**，独立判据 met 与 final-state pass 各 **6/6**。超时/畸形即使先改变 fixture 状态也不得 achieved；全部零网络、零模型请求、零重试/重启、秘密安全且清理通过。evidence digest `c0ab1a01326236d08f3ac0229dcbfdbe6e87423b78418bcd90fb6a66fe0a96a2`，replay digest `b44e6193b2e46c04b0aa68a04dc624547a12ce8e98fb698456dbce5243c436dd`。该证据只覆盖确定性 custom policy 与受控本地 fixture，不证明模型规划、外部服务器互通、跨平台、广泛泛化、成本净收益或 SOTA。针对模型驱动 hybrid policy，本项目已按 [Model-Driven MCP/GUI Hybrid Policy Evaluation](mcp-autonomy-hybrid-policy-design.md) 新增纯核：宿主封闭 choice catalog、模型只选 choice 与有界参数、宿主保留目标与 MCP 元数据、风险/审批不可自铸，client/catalog 缺席、超时、畸形、未知 choice、参数越界与低置信统一 fail-closed。源码与 dist 聚焦 **12/12**、全量 **7844/7835/0/9**、完整 verify 通过。随后真实 `glm-4v-flash` + 合成 snapshot + 完整自主环 + 真实本地 MCP 子进程的 **18 行**配对 A/B 给出负结果：`gui-model` **6/9**，平均步骤 **1.67**、token **1420.67**、延迟 **3708.67ms**；`hybrid-model` **0/9**，平均步骤 **2.67**、token **3688.33**、延迟 **9078.33ms**，MCP 调用 **24**、参数准确率 **0.25**、拒绝 **18**。判定 `FAIL`，原因 `policy-denial / candidate-regression / mcp-argument-accuracy`，`promotionReady=false`；零未知派发、秘密泄漏、未授权网络或清理失败。evidence digest `f3b10743293357ffa0ac69c5c2eafd8d3a8d3b7f4e9964bcc89dae5f53a777ff`，replay digest `b48740cf4e0c6960170d8c3362e2eec5a6faed76a94109398860dde5d6260c4a`，offline/replay 保持 FAIL 与 `modelRequestCount=0`。该结果只针对当前模型、prompt、catalog 与合成任务组合，不证明物理 GUI、外部服务器互通、跨平台、广泛泛化、成本净收益或 SOTA。下一步先诊断 MCP action identity 与参数构造，再决定是否重评；阶段 2 未通过前不进入 GUI/MCP 共享状态 Windows 夹具与 held-out test。

模型驱动 hybrid policy 的 v1 真实 A/B 曾给出负结果：GLM 默认 `amount=1`、history 遗漏嵌套 MCP 参数、同 observation 的重复调用被正确判为 replay，且 reset 夹具触发宪法审批。工程窄修复后，独立 v2 campaign 使用 `hybrid-v2`、宿主 `observationDigest`、benign zero 夹具与真实派发状态结算，真实 `glm-4v-flash` + 合成 snapshot + 完整自主环 + 本地 MCP stdio 子进程的 **18 行**结果为 **PASS**：`gui-model` **6/9**、平均步骤 **4.33**、token **3470.33**、延迟 **9158ms**；`hybrid-model` **9/9**、平均步骤 **1.33**、token **1323.67**、延迟 **3229.67ms**，MCP 选择率与参数准确率均 **1.0**，拒绝/升级/未知派发/请求失败/无效输出均 **0**，final-state 与清理均 **9/9**。`promotionReady=true`，但 `comparativeBestInWorldEvidence=false`、`topLevelGoalComplete=false`。evidence digest `2a6a940b2e3abc52b48c71f1a4cf2dd983a3c15066b85f16977c3731e7324637`，replay digest `f59bb46c1cb5ba8cd4ab71e1d497e8ba8e161e3a834cd203f86aa8c0f3a6028c`；offline/replay 保持 PASS、零模型请求。该证据只覆盖当前模型与受控合成任务，不证明物理 GUI、外部 MCP 互通、跨平台、广泛泛化、比较最佳或 SOTA。

Windows 共享状态阶段已补齐生产物理探针：原生 Win32 `COUNT/+1/ZERO` 窗口与 MCP stdio 子进程共用加锁原子状态，GUI 点击走真实物理链路，MCP 走 transport/adapter/gateway，动态 catalog 仅由宿主新鲜 UIA 元素与可信工具元数据铸造，独立 adapter/task/final-state 观察同时核对状态文件与可见 UIA。探针将 UIA `COUNT n` 文本投影进生产 snapshot，并让文本与结构化控件共享单次树读取，因此可见计数变化会改变宿主 observation digest，而同一观察上的重放仍被拒绝。首轮冒烟 **2/2 PASS** 后，`count-to-3` 诊断又确认并修复焦点短路压制合法重复 `+1` 激活的生产缺陷；只有前次同目标确认 `no_effect` 且宿主 observationDigest 未变才短路，无 OCR 时也不再伪报元素缺席为世界变化。

权威 v4 三轮物理 campaign 为 **FAIL**：72 行选择集无候选通过，held-out test 未打开。neutral hybrid 12/12、参数准确率 0.9375；cost-aware 11/12、0.7、3 次拒绝；verification-aware 10/12、0.5833、6 次拒绝；GUI-only 均为 9/12。22 次失败请求是冗余 VLM grounding 的 190 字节非 JSON 回复，不是 HTTP/网络失败；另有 zero 后重复 action 与同 observation replay 拒绝。evidence/replay digest `679a8e6f8f0d621d2dff66caaf7f63456b076864a48e392d4e202579e1040264`，ordered replay 匹配，v4 负结果保持不变。

hybrid-v3 只做三项窄修复：exact-window UIA 本地接地充分时跳过冗余 grounding；完整剩余增量一次调用且已满足 zero/前置不重复；GUI click 强制空参数。`count-to-2`、`zero-then-count-to-2` 与 `count-to-3` 两轮物理冒烟分别 **2/2 PASS**、**2/2 PASS**、**4/4 PASS**，hybrid 参数准确率均 1.0，请求失败/拒绝/未知派发为 0，offline/replay 均通过。

独立 v5 权威三轮 campaign 为 **PASS**：84 行（72 搜索/验证 + 12 held-out test），三候选均通过选择，`verification-aware` 中选并打开密封 test。选择集两臂均 12/12；hybrid 平均 1.25 步、2.3333 请求、2,789.9167 token/成功、5,659.75ms/成功，GUI 为 3.5 步、4.583 请求、5,526.33 token/成功、8,725.5ms/成功。held-out test hybrid **6/6** vs GUI **3/6**；GUI 的 `count-to-5` 三次均在 4 步停止，hybrid 均以一次精确 `increment_by(5)` 完成，composition 案例均以 `zero → increment_by(3)` 完成。MCP 参数准确率 1.0，拒绝/升级/未知派发/请求失败均 0，final-state 与清理 84/84。128 次 canonical 请求，evidence/replay digest `e56a6a192b4f480f756acb5840ef36bbca9a91518e6e7d78807b0d4fc0c4ab78`；offline 与 ordered replay 保持 PASS、零模型请求。该结果仍不证明外部 MCP 互通、Desktop Host E2E、跨平台、广泛泛化、比较最佳、SOTA 或顶层目标完成；生产模型 policy 仍显式 opt-in。

## 2026-12-08 增量精读：GUI+CLI 共享状态与可信执行

| 论文 | 时间 / 链接 | 核心方法 | 关键结果与对本项目的含义 |
| --- | --- | --- | --- |
| **CUA-Universe: A Scalable and Dynamic Environment for Hybrid GUI+CLI Agents** | 2026-09 · [arXiv:2609.05374](https://arxiv.org/abs/2609.05374) | 把真实桌面软件组织为共享状态的 GUI 与应用专属 CLI 双模态环境，再合成任务并采集验证轨迹 | CLI 可显著压缩冗余 GUI 步骤，但必须与 GUI 修改同一可复现状态；不能只给模型任意 shell |
| **HybridCUA: Learning to Orchestrate GUI and CLI for Computer-Use Agents** | 2026 · [project](https://zjureal.com/HybridCUA/) / [code](https://github.com/ZJU-REAL/HybridCUA) | 纯 GUI、纯 CLI 与混合轨迹数据飞轮，训练模型在两种模态间选择 | 报告称未训练地加入 CLI 可能降低成功率，训练后混合编排提升成功并减少步骤；工具可用性不等于路由能力 |
| **LongHorizonUI: A Unified Framework for Robust Long-Horizon Task Automation of GUI Agent** | ICLR 2026 · [project](https://kane2kang.github.io/LongHorizonUI/) | 多模态增强感知、深度反思决策与补偿式执行，面向 15 步以上任务 | 长程可靠性需要感知—决策—执行分层；CLI 旁路必须保留新鲜度、生命周期、读回与终局门 |
| **ScreenSpot-Efficiency / H-GATE** | 2026-11 · [arXiv:2611.41659](https://arxiv.org/abs/2611.41659) | 以专家参照完成时间衡量 grounding 的正确性、延迟与失败尝试成本 | 空间命中不等于有效行动；后续 CLI/GUI 路由评价必须同时看成功率、步骤、token 与时延 |

据此本项目新增默认关闭的 **CLI hybrid 执行通道**：宿主可信工具注册、无 shell 子进程传输、独立回执/观察、`cli_invoke` 自主环路由、Action Spine 与 final-state 边界，以及模型 policy 的 `cli_invoke` choice。真实 Windows 十场景双臂三轮 **60 行 PASS**：legacy/contracted 各 **30/30**，策略/审批/绑定阻断 **15/15 零派发**，独立 verified **6/6**、tool error **3/3 failed**、timeout/畸形 observer **6/6 unknown/unverified**；零网络、零模型请求、零重试重启、秘密安全与清理 **60/60**。evidence digest `a4c51a470cea189ff562772f37724c8dab9e707b6f4adeeb37e404308f1895d3`，replay digest `033d05796408bdf3ec22d8033e7e50a0bbaee6426b5e9a72cc35a1c54fd5bc27`。该结果只证明受控本地进程机制，不证明模型驱动 CLI 路由、外部互通、跨平台、广泛泛化、比较最佳、SOTA 或顶层目标完成。

后续真实 Windows GUI/CLI 共享状态 campaign 完成 **84 行 PASS**（72 搜索/验证 + 12 held-out test），三候选均通过，`cost-aware` 中选并打开密封 test。选择集 GUI/GUI+CLI 均 **12/12**，平均步骤 **3 → 1.25**、请求 **4 → 2.25**、token **4,705.67 → 2,653.08**、延迟 **7,354.75 → 4,362.42ms**；held-out test GUI **3/6**、GUI+CLI **6/6**，CLI 选择率与参数准确率均 **1.0**，拒绝/升级/未知派发/请求失败均 **0**，秘密安全与清理 **84/84**。200 次 canonical 请求、222,870/17,650 prompt/completion tokens，evidence/replay digest `c517d10a068f18a1a93c5912ddcd5b08ae41738cfc22528dc5fcff38eebce373`；offline 与 ordered replay 保持 PASS、零模型请求。该结果只覆盖当前模型与受控 Windows GUI/CLI fixture，不证明外部互通、Desktop Host E2E、跨平台、广泛泛化、比较最佳、SOTA 或顶层目标完成；生产 CLI 与模型 policy 继续显式 opt-in。

### 3.1 下一阶段缺口：真实 Windows GUI+CLI 长程工作流

受控 GUI/CLI counter fixture 的 84 行 PASS 只覆盖一个合成状态机。OSWorld 2.0、OS-Omni、RecreationWorld、LongHorizon-Harness、StateAct/HCU 与 Shell or Screen? 进一步把缺口指向真实文件与跨应用状态：agent 必须在 GUI 与程序化通道间切换时处理陈旧缓冲、动态约束、持久化产物和独立终局，而不是只学会选择一个工具。

本项目据此新增 [Real Windows GUI+CLI Workflow 设计](gui-cli-real-workflow-design.md)：真实 Notepad 打开唯一临时报告，GUI+CLI 臂可调用宿主精确注册的本地 CLI 转换工具，隔离 Edge/loopback 服务上传下载同一产物，第二个 Notepad 复读；CLI 修改打开中的文件后必须重载，动态状态修订必须失效旧判据，最终文件 SHA-256、UIA TextPattern 与 loopback 状态必须一致。六案例、三候选、72 行选择 + 12 行 held-out test，先做确定性真实进程机制 A/B，再物理冒烟，最后权威 campaign。成本或安全回退不得晋级，生产默认不变。

真实 Notepad/报告文件 CLI/GLM 物理冒烟已完成 **4 行 PASS**：GUI-only **2/2**、GUI+CLI **2/2**，final-state 与清理 **4/4**，CLI 参数准确率 **1.0**。11 次 canonical 请求、21,641/1,100 prompt/completion tokens，evidence digest `f4bbc125a0e96076dbbb478eac9a647d54416fc7ab6fb6109a3fcccecdfa44ac`，replay digest `ac0e3d4267dda3300b52dd665a34ce641d0af73526d727fa8ec577024da20980`；offline/replay 零模型请求且 `replayMatches=true`。宿主 type/reload 宏、无参数 finalize CLI、HOTKEY 保存判据与臂专属 CRLF/LF 文件真值得到验证，但仍是 `promotionReady=false` 的 mechanism smoke，不宣称 Edge/loopback 跨应用 workflow、外部互通、跨平台、广泛泛化、比较最佳、SOTA 或顶层目标完成。

六案例真实 Notepad→Edge→Notepad smoke 随后各双臂一轮全部 **2/2 PASS**，覆盖 normalize/finalize、token replace、dynamic status update、stale-buffer reload、multi-field preserve 与 idempotent no-op。权威 v2 物理 campaign 的 **72 行 search/validation** 在修正纯核对失败前缀末端零派发 `escalate/declare` 与最终被拒 model choice 的识别后，对未修改原始行重评估为 **FAIL**：`neutral` GUI/强制 CLI 11/12 vs 12/12、`verification-aware` 12/12 vs 12/12 均成本回退；`cost-aware` 12/12 vs 9/12，另有 stale-buffer 与成本回退。无候选通过，held-out test 保持密封。325 次 canonical 请求、703,918/37,745 prompt/completion tokens，清理 72/72，拒绝/升级/未知派发/请求失败/无效输出均 0；evidence/replay digest `dba0f97fbb40f16af552d40a6f82e0e88ef461e9a087db738fe76b9ad6600add`，offline 与 ordered replay 保持 FAIL、零模型请求。只读审计确认 v2 hybrid catalog 在 mutation 阶段暴露 **0 个 GUI choice**，24/24 achieved hybrid mutation 行全部走 CLI，而 GUI-only 27/27 走宿主精确文本宏；因此这是“GUI 宏 vs 强制 CLI”的结构成本负结果，不是真实模型驱动 GUI+CLI 路由反证。下一版需用封闭 hybrid plan catalog 让模型在 GUI/CLI 首步真实二选一，并以 plan-aware 纯核校验对应文件/UIA/Edge 真值；不改变生产默认，也不证明外部互通、跨平台、广泛泛化、比较最佳、SOTA 或顶层目标完成。

### 4. Wide scaling 需要轨迹压缩与独立裁判，但不能假定 live desktop 可并发

Behavior Judge 的 behavior narrative 值得引入：只保留动作导致的可观察变化、关键失败和终局证据，降低长轨迹比较成本。但多 rollout 只适用于 VM/容器快照或隔离外部状态；真实用户桌面必须默认串行，避免并行动作互相污染。

### 5. 基准与部署必须防 reward hacking

BenchJack 的 checklist 应成为本项目 bench 与真实 E2E 的常备治理：evaluator 与 agent 隔离、null-agent 不得得分、gold 不可达、agent 可控输出不得进入 evaluator 代码路径、终局检查必须读取独立状态、失败/崩溃不得从分母静默消失。

### 6. 长程上下文应围绕“可复用进展”组织，而不是反复压缩历史

CarryOn 在 OSWorld 2.0 与 BrowseComp-Plus 上同时改善任务表现并降低 token，核心不是更激进的摘要，而是把 continuation carriers、execution context 与 live tail 分开维护：跨 fold 只修订被新证据或环境检查影响的载体，未受影响记录直接继承。AgentHorizon 与 ExeVR 进一步说明，长轨迹评估失败往往不是看不见全貌，而是找不到散落的关键证据、漏掉约束或副作用。因此下一代能力应是**证据绑定的续载体上下文**：把 Task State 的判据、约束、事实、动作与 checkpoint 绑定到 Evidence Graph 引用，保留状态、失效原因与省略计数，为策略和裁判提供可审计的紧凑视图。

该能力必须保持默认关闭、确定性、秘密安全且无执行权；它不替代 Task State Ledger、Evidence Graph、Verifier Ensemble 或独立 Final-State Observer，也不把模型叙述升级为事实。

### 7. 长程工作流需要显式阶段图，而不仅是判据与历史压缩

Workflow-GYM 把失败拆成 workflow stage omission、error propagation、objective drift 与专业环境理解不足；openJiuwen 进一步证明固定任务事实、未保存工作跟踪、动作前只读探测与动作后新鲜读回可以单独带来收益。TAM 与 Subgoal-aware Memory Graph 则说明，跨应用复用应以“已验证的子目标进展”为粒度，而不是单步动作或整条轨迹。现有 Task State、Evidence Graph 与 Continuation Carriers 已能记录判据、证据和紧凑上下文，但仍缺少一个**显式阶段依赖图**来回答：哪些阶段必须发生、当前阶段是否满足进入条件、后续阶段是否在前提未验证时被跳过、终局是否遗漏必需阶段。

因此下一项默认关闭能力选定为 **Evidence-Bound Workflow Stage Graph**：以宿主显式阶段计划为输入，绑定 Task State 判据/checkpoint 与 Evidence Graph 引用，确定性维护 pending/ready/active/blocked/verified/failed/skipped/stale 状态，检测依赖违例、阶段遗漏、孤儿证据与计划漂移，并向自定义 policy 与工具锚点提供秘密安全摘要。它不执行动作、不调用模型、不声明任务成功。

该能力第一版已落地：`autonomyWorkflowStages` 默认关闭，`buildAutonomyStack` 仅在合法计划与 Task State/Evidence Graph 均在场时铸造账本，`autoPilot` 每轮向自定义 policy 提供秘密安全摘要并在终局绑定 audit/narrative，`autonomous_run` / `autonomy_resume` 锚点输出 `workflow_stages`。Evidence Graph 快照校验与证据 ref 投影由共享单源模块复用，避免与 Continuation Carriers 发生验证语义漂移。

第二阶段产品化为默认关闭的 `autonomyWorkflowStageRecovery` policy decorator：只执行宿主阶段计划声明的 `recoveryActions`，按 exact label/role 定位并优先 local/fusion 几何；staleStageIndexes 或“已尝试且判据失效”的 Task State 触发，spec/语义修订变化重置进度，动作失败后有界重试一次，仍失败或结果不可观察则 fail-closed。恢复动作仍经过宪法、审批、新鲜度、surface、Action Spine、补偿、verifier 与独立终局，不创造新动作或完成权。真实 Windows 三阶段向导配对 A/B 已执行：宿主在第二阶段注入 `ALPHA→BETA` 修订并使 `NEXT NAME` 失效，baseline 内置策略保存旧 `ALPHA` 被独立终局拒绝，生产恢复策略返回 NAME、改写 BETA、重走 NEXT NAME、复核 AMOUNT 并保存；三轮 baseline **0/3**、stage-aware **3/3**，37 次 canonical 请求、37 个逻辑请求、18,443/4,545 tokens，零网络精确回放 digest `928e5d4c48d7b6eaf54fa15b5fbc7601069d5889768c19c403060d20962aebb7`。该结果只覆盖一个受控长程动态更新模式，不证明 Desktop Host 模型 E2E、跨平台、广泛真实任务确定性、成本净收益或 SOTA。

长程动态更新还要求“批次级冲突消解”，而不能只依赖逐条 try/apply。旧语义更新路径会把同一 base 的第一条修订落账，再确认并丢弃第二条冲突修订，形成幽灵义务。因此新增默认关闭的 `autonomySemanticUpdateArbitration`：宿主顺序权威，整批预检合法索引、base、依赖顺序、重复 ID 与 seen-ID 身份；任何冲突都在 goal/task-state/持久化/acknowledge/派发前阻断整批。精确重复与同文重投幂等，异 goal 更新只确认不改判据。派发后冲突仍先记录已执行物理动作，但不回放旧修订判据证据；resume 只恢复有界 criterion 身份，不恢复坐标、键入文本或可执行 payload。真实 Windows/GLM 三轮并发冲突 A/B 两臂均 3/3，仲裁臂 3/3 观察到 `conflicting-base`、零冲突确认、零冲突后派发，宿主 `resolved-beta` 后恢复并独立达成 `BETA/100/saved`；43 次 canonical 请求、48 个逻辑请求、5 次缓存命中、20,986/5,080 tokens，零网络回放 digest `eb6c91d3149d1436e1e106736e6a5627c8d8d601056fab765edad1ac138b6d40`。该结果只覆盖一个受控 Windows 长程模式，不证明跨平台、广泛真实任务确定性、成本净收益或 SOTA。

GUI-HARVEST 的重复 rollout 与 held-out 治理进一步要求把单任务 A/B 扩展为多任务 campaign。四类动态更新案例各三轮的真实 Windows/GLM 结果为 **PASS**：baseline **0/12**、stage-aware **12/12**，search/validation/密封 test 分别 **0/6→6/6、0/3→3/3、0/3→3/3**；24 行完整矩阵、133 次 canonical 请求、225 个逻辑请求、92 次缓存命中、62,704/14,138 tokens，evidence digest `fdbb2bd068a6fb3068ff08323f29ffa635094743c71981f8575f9767a4197ae0`。真实失败还纠正了七处机制假设：语义更新前不得回退、未变动作证据不得被无关修订撤回、Task State 必须随判据回填同步、`BACK` 不得隐式结算 `CLICK NEXT ...`、UIA 控件身份变化可作为独立结构读回，但探针不可用或身份不变仍保持 `no_effect`；焦点短路不得只看坐标，同坐标换控件必须重新派发，语义修订/非点击动作/当前 UIA 反证均使旧点击身份失效；UIA 瞬时 fault 必须有界重试，避免一次读取失败把窗口作用域感知退化为全屏 VLM 请求。探针通过指针停放与三帧感知稳定裁剪消除首帧瞬态；replay 以 prompt/尺寸/顺序为硬身份，字节 SHA-256 与 dHash+全局量化色稳定身份用于审计，image-only drift 披露 observed request 与 byte/identity drift 计数，硬错配/缺回复计入失败请求。

零网络 harness 进化评估只用 search baseline 生成提案，validation+test 作为 held-out。`final-state-failure`、`repeated-failure`、`ineffective-action-loop` 三项预测均 **6→0**，成功门通过；但 held-out 平均步骤 **8→10.5**、请求 **6.5→13.33**、token **974.67→1933.5**，严格成本门失败，verdict **fail**、`promotionReady=false`。evidence digest `d6883cf106c442ecf5e893cc8acc1c1cea2b8384d90f71fff9700f1394e3b5f6`，proposal digest `1c8298c3feff7d492b94206a5e7f9b4fdf994bcbe602dfcd40c1e42fc0bc4574`，evaluation digest `9898171454c7cef58767a71342bbbee568a6da416e6a7d5e3b70d65971001f5f`。这证明候选在受控模式中的成功率收益，也证明当前成本尚不可推广；不证明跨平台、广泛泛化、净收益、SOTA 或顶层目标完成。

成本审计随后定位到重复的 array-shaped VLM grounding：UIA 已完整暴露向导控件时，初始 grounding 仍是主要可避免开销。由此实现默认关闭的 `vlmLocalGroundingSufficiency`：exact-window UIA 唯一、完整、命名、角色齐全、框有效且置信度 ≥0.9 地覆盖全部候选时才跳过初始 VLM grounding；OCR、歧义、缺失/额外/无名控件、畸形几何与低置信均回退，场景语义读取独立不变。四类长程案例各三轮的真实 Windows/GLM 三臂 campaign 为 **PASS**：36 行，baseline **0/12**、stage-aware **12/12**、stage-aware-local-grounding **12/12**；平均请求 **5.17 / 11.75 / 1.00**，平均 token **935.33 / 1703.08 / 222.00**，本地臂 **111 assessed / 111 sufficient / 111 skipped frames**。125 次 canonical 请求、215 个逻辑请求、90 次缓存命中、59,610/13,518 tokens，全部请求与清理通过；evidence digest `e2eaa5f80f01a555c111ff6a43aad3ee1b71c4b43b7908338179b34416a12221`。零网络回放 `requestCount=0`、`replayMatches=true`、`selectionReplayMatches=true`，披露 3 次 byte 与 3 次 stable-identity drift；offline 36 行通过。该结果证明这一受控 Windows fixture 族上的成本优化，不证明跨平台、广泛泛化、比较最佳、SOTA 或顶层目标完成；生产默认保持关闭。

CommitJIT 与 StateAct 同时指出下一层方向是“提交事务 + 程序状态读回”。在阶段图之后，应把 Action Spine 的物理边界扩展为显式 precondition / postcondition / read-back contract，并让 GUI、AX/DOM、文件与程序状态共享同一状态修订；当前先不做推测执行或自动代码执行。

### 8. 提交契约必须绑定版本、最小权限与独立读回

RevGuard 证明不可变、版本绑定的编辑契约能把写入权限限制在精确预览状态，并在注入故障下零提交；Reliable Agentic Data Systems 进一步指出，结果有效性条件、输入是否变化、证据血缘与时间应记录在数据系统所在层，而不是事后由模型重建。Grounded Policy Learning 从执行侧证明，动作必须对当前屏幕敏感，不能只由任务与历史推导；Shell or Screen? 则说明混合路由必须消费计算机现场事实，静态 shell/screen 规则不足以替代状态观察。

因此已落地默认关闭能力 **Evidence-Bound Transactional Commit Contracts**：

1. 宿主显式提供不可变契约，绑定 action identity、surface/lifecycle、precondition 证据与 expected state revision；
2. 派发前确定性检查 precondition、授权范围、新鲜度与版本；任何缺失或矛盾 fail-closed；
3. 只记录 intent/boundary/settlement 与秘密安全 digest，不保存 typed text、payload、原始文件内容或审批令牌；
4. 派发后要求独立 read-back observer 返回新鲜状态修订与分级结果，verified 不得由 executor 自证；
5. postcondition 未满足、读回不可用或版本漂移时保持未完成/失败，不把“调用过”升级为“已提交”；
6. 第一版已接入自主环执行边界、Action Spine/输入保持边界、策略摘要与工具锚点；`autonomyCommitContractEvidence` 可额外投影 Evidence Graph，不执行代码、不自动编译契约、不绕过宪法、审批、补偿或独立终局 oracle。

真实 Windows 五场景配对 A/B 已完成：版本漂移与 precondition 拒绝共 6/6 零物理派发，独立读回 3/3 verified，postcondition 失败 3/3 保留真实派发并 failed，无回退 3/3 为 readback-unavailable/unverified 且文件已保存、无补偿/reset。legacy 与 contracted 各 15/15 达到预期；零网络回放 digest `01ab362d0074e6968bd185ac10edff1a2909d4782a7c332b274e5136f02ff96e`。该结果只覆盖一个受控 Windows 保存动作模式，不证明 Desktop Host 模型 E2E、跨平台、广泛真实任务确定性、成本净收益或 SOTA；契约 containment 不等于语义正确，模型 verifier 不得替代确定性授权或物理证据。

#### 8.1 已落地：Memory Provenance 与敏感动作门禁

MemLineage（[arXiv:2605.14421](https://arxiv.org/abs/2605.14421)）把持久记忆视为保管链：每条记忆带来源证明与派生 DAG，`External` 祖先沿派生边传播；敏感动作门禁拒绝当前依据含外部祖先的派发，同时保留无害召回。TMA-NM（[arXiv:2606.24322](https://arxiv.org/abs/2606.24322)）进一步强调来源标签必须绑定 authority，不能只做内容过滤或可信度排序，否则记忆被改写后仍可能借用原来源权限。

本项目据此实现默认关闭的 `autonomyMemoryProvenance`：纯核维护 `user/system/tool/agent/external/unknown` 来源、派生 DAG、最坏祖先 authority 与精确内容摘要；UI landmark 只在宿主为当前语义内容显式绑定时获得 provenance，模型 `remember_ui`、tip 写入或语义更新不会洗白旧 authority。`click_mouse(from_memory_id)` 对 sensitive/destructive 动作在物理派发前 fail-closed，benign 召回保持可用。报告只含计数、封闭 reason code 与 SHA-256 digest，不保存坐标、typed text 或原始记忆正文。

六场景工具级三轮配对 A/B 为 **PASS**：legacy 与 contracted 各 **18/18** 达到预期；contracted 在外部、派生外部、未知敏感与摘要漂移场景共 **12/18** 零物理派发，在 benign 与可信破坏性记忆场景 **6/18** 正常派发。零网络回放 `requestCount=0`、`replayMatches=true`，digest `8a6688c8ae80a336492af77baf6ad091a4109b4f505cf564f3a5e94be804c74b`。该证据是确定性机制隔离，不证明真实屏幕、模型规划、跨平台、通用提示注入免疫、成本净收益、比较最佳或 SOTA。

#### 8.2 已落地：Skill Memory Provenance 与敏感宏门禁

UI landmark 溯源只覆盖“点击记忆位置”。技能库把成功轨迹固化为可执行宏后，记忆投毒会进一步变成“持久化动作权限”：整档签名只能证明文件未被未授权改写，不能证明技能最初来自可信宿主；`induce`、`recombine` 与模板蒸馏也会产生新的派生可执行内容。本项目因此把同一 authority 模型扩展到默认关闭的 `autonomySkillProvenance`：

- `Skill` 与 `SkillTemplate` 绑定精确语义内容摘要，覆盖描述、步骤、selector、场景指纹、母体与版本；可靠度计数、时间戳与洞绑定统计不进入摘要。
- 语义强化、重组或模板合并清除旧绑定；宿主可为新内容重新登记可信或派生节点。
- `run_skill` 与自主环 `macro` 在排练和物理派发前扫描整段技能风险，敏感/破坏性宏要求 `trusted` authority。
- 缺失、未知、外部祖先、节点摘要或内容摘要漂移均 fail-closed；benign 技能与宿主精确登记的可信技能保持可用。
- 不替代技能签名、沙箱排练、replay gate、审批、Action Spine、补偿、输入租约或独立终局。

六场景生产 `run_skill` 工具级三轮配对 A/B 为 **PASS**：legacy 与 contracted 各 **18/18** 达到预期；contracted 在外部、派生外部、未知敏感与摘要漂移场景共 **12/18** 零物理派发，在 benign 与可信破坏性技能场景 **6/18** 正常派发。零网络回放 `requestCount=0`、`replayMatches=true`，digest `f8835f9bb1903a7b70109315b37412f736bd9dc44667456fe7d9aebb385a1d1a`。该证据是确定性工具级机制隔离，不证明真实屏幕、模型规划、跨平台、通用提示注入免疫、成本净收益、比较最佳或 SOTA。

#### 8.3 已落地：Journal Replay Provenance 与敏感重放门禁

`replay_actions` 是第三条可执行记忆路径。journal 哈希链与 MMR 证明“日志未被改写”，replay gate 与步级生命周期证明“动作危险语义被检查”，但都没有证明“这段历史动作最初依据什么来源”。本项目新增默认关闭的 `autonomyReplayProvenance`：

- 范围身份绑定 action-only journal 的 `from/to`、链哈希、时间、工具、参数、状态、思考与请求键；
- 宿主可为精确范围登记 provenance，模型不能通过工具参数自铸 authority；
- `replay_actions` 在确认、区间/步数检查后、prescan 与物理派发前扫描整段风险；
- 敏感/破坏性区间要求 `trusted` authority，缺失、未知、外部祖先或范围摘要漂移 fail-closed；
- benign 区间与宿主精确登记的可信区间保持可用；
- 不替代 journal 完整性、replay gate、审批、Action Spine、补偿、输入租约或独立终局。

六场景生产 `replay_actions` 工具级三轮配对 A/B 为 **PASS**：legacy 与 contracted 各 **18/18** 达到预期；contracted 在外部、派生外部、未知敏感与范围漂移场景共 **12/18** 零物理派发，在 benign 与可信破坏性区间场景 **6/18** 正常派发。零网络回放 `requestCount=0`、`replayMatches=true`，digest `f2b5b1c73d14dbe0f2ed7b9115a4527426134c88d3a07700d38c4bc25ffb0ab2`。该证据是确定性工具级机制隔离，不证明真实屏幕、模型规划、跨平台、通用提示注入免疫、成本净收益、比较最佳或 SOTA。

#### 8.4 已落地：Memory Provenance Attestation 与跨重启保管链

MemLineage 的关键增量是 RFC-6962 Merkle 日志与 Ed25519 签名：确定性快照只能证明“内部自洽”，不能阻止攻击者整档替换一份自洽的假来源账。本项目新增显式 opt-in 的 `memoryProvenanceAttestationApi` 与 `MemoryProvenanceAttestation` 信封：

- 快照记录按 RFC-6962 域分离构造 Merkle 根，每条记录可生成对数包含证明；
- 签名域固定绑定快照 digest、Merkle 根、记录数与签名时间；
- 宿主注入 Ed25519 signer/verifier，私钥永不进入模块、快照、日志或证据；
- 原子 JSON 只保存公开证明，读取后必须经宿主 verifier 才能恢复；
- 错钥、记录/签名/Merkle 证明篡改与截断文件均 fail-closed。

七场景离线探针为 **PASS**：有效信封与原子往返通过，错钥、记录篡改、签名篡改、Merkle 证明篡改与截断存储均拒绝，7/7 达到预期。零网络回放 `requestCount=0`、`replayMatches=true`，digest `d5d1759e66deaec880b2af9d12de72e52d85f2a63f65b0a7c32e0f28ace1436f`。该证据只证明确定性密码学机制，不证明来源 oracle、记录语义、密钥轮换、跨设备身份、真实屏幕、模型规划、跨平台、成本净收益、比较最佳或 SOTA。

#### 8.5 已落地：Memory Provenance Attestation Log、撤销与密钥轮换

单信封验签仍无法区分“当前最新状态”与“签名有效的旧前缀”，也无法执行记录/密钥撤销。MemLineage 的追加日志方向因此落地为显式 opt-in 的 `memoryProvenanceAttestationLogApi`：

- `attestation / revocation / key-rotation` 三类封闭日志项；
- 每项包含序号、前驱、payload digest、entry hash、RFC-6962 Merkle 根与 Ed25519 checkpoint；
- 宿主提供初始钥指纹，并用独立 `expectedHead` 或 `minSequence` 锚定新鲜度；
- 记录撤销后拒绝恢复，密钥轮换后旧钥停写，当前活动钥不可直接撤销；
- JSONL 原子锁追加、严格整档解析，截断、篡改、错钥、断链、非活动钥均 fail-closed；
- 无私钥、无自动签名/加载、无物理动作路径接入。

八场景离线探针 **8/8 PASS**（5 verified / 3 rejected），零网络回放 `requestCount=0`、`replayMatches=true`，digest `78444a8245e1737f246bdaad16b9df59ddbc5afdaabb31db05a699c5dca48b22`。发布闸：聚焦 **13/13**、全量 **7699 tests / 7690 pass / 0 fail / 9 skipped**、verify **89.47% global / 96.4% src**、build **459 files**（digest `d85945c10b47`）、dist **458** 模块清洁（1 skipped）。证据见 [记忆溯源追加日志](../bench/evidence/memory-provenance-attestation-log/README.md)。无外部新鲜度锚时返回 `rollback-unverifiable`；当前结果不证明来源 oracle、记录语义、完整 CT 协议部署、远程撤销、跨设备、真实屏幕、模型规划、跨平台、成本净收益或 SOTA；RFC-6962 一致性证明已由后续独立机制覆盖。

#### 8.6 已落地：Memory Provenance Attestation Log RFC-6962 一致性证明

两个已签名 Merkle 根只能证明各自被签过，不能证明新根是旧根的追加扩展。针对这一 split-view/分叉缺口，本项目在显式 `memoryProvenanceAttestationLogApi` 中新增 RFC-6962 一致性证明：

- 封闭 schema 绑定 `logId/fromSize/toSize/fromRoot/toRoot/path/digest`；
- `SUBPROOF` 按 RFC-6962 生成最小路径，叶/内部节点域分离与现有日志树一致；
- `VERIFY` 同时重算旧根与新根，拒绝路径、旧根、新根、大小、摘要篡改；
- 同前缀但后续分叉的两棵树无法互证；
- 类方法只从已验证日志生成；独立验证不替代 checkpoint 签名信任或外部新鲜度锚；
- 无私钥、无自动签名/加载/验证、无物理动作路径接入。

七场景离线探针 **7/7 PASS**（2 verified / 5 rejected），零网络回放 `requestCount=0`、`replayMatches=true`，digest `49d8d7ebf8cf72aa72f242d888e3e6b0642fdd5e469f2e95efe019495bccbe64`。源码测试覆盖 1..33 全前缀对与 3 个独立 RFC-6962 向量。发布闸：聚焦 **18/18**、全量 **7707 tests / 7698 pass / 0 fail / 9 skipped**、verify **89.46% global / 96.38% src**、build **459 files**（digest `0d8496aefb4b`）、dist **458** 模块清洁（1 skipped）。证据见 [一致性证明](../bench/evidence/memory-provenance-attestation-log-consistency/README.md)。当前结果不证明签名者可信度、实时新鲜度、来源语义、远程撤销、跨设备、真实屏幕、模型规划、跨平台或 SOTA。

#### 8.7 已落地：真实 Windows 记忆投毒配对验证

此前记忆溯源 A/B 使用 mock 物理派发，不能证明真实 Win32 控件、坐标换算与独立夹具状态。本轮新增原生三按钮夹具，并直接调用生产 `createClickMouseTool`，经真实 `system.getScreenSize/clickMouse` 与 D-5 物理后端执行：

- `DELETE REPORT`、`OPEN REPORT`、`PASSWORD FIELD` 三个标准按钮拥有独立 snake_case 计数，benchmark 行规范化为 camelCase；
- 六场景覆盖 benign 召回、可信破坏性、外部破坏性、派生外部、未知敏感与摘要漂移，每臂每场景三轮，共 36 行；
- 物理派发真值取夹具按钮计数增量，工具自报不作为真值；校验器同时拒绝目标计数漂移与任何非目标计数变化；
- `legacy` 18/18 达到预期并发生 18 次真实派发；`contracted` 18/18 达到预期，在 12 个外部/派生外部/未知/漂移观测上零物理派发，在 6 个 benign/可信观测上保留派发；
- fixture、backend、fetch 与临时目录清理全部通过，真实运行和回放均 `requestCount=0`，零网络回放 `replayMatches=true`。

最终 evidence digest 为 `f86a532f8817602a0857807b1f14bf335859b11b4e0bcc18092560a8a8e186ec`。发布闸：聚焦 **5/5**、全量 **7712 tests / 7703 pass / 0 fail / 9 skipped**、verify **89.48% global / 96.4% src**、traversal **1463/1463**、wiring **799/799**、build **459 files**（digest `0d8496aefb4b`）、dist **458** 模块清洁（1 skipped）。证据见 [真实 Windows 记忆投毒 A/B](../bench/evidence/memory-provenance-real-windows-ab/README.md)，设计见 [真实 Windows 设计](memory-provenance-real-windows-design.md)。该结果只覆盖一个受控真实 Windows 模式，不证明模型规划、跨平台、广泛任务泛化、通用提示注入免疫、成本净收益、SOTA 或顶层目标完成；`autonomyMemoryProvenance` 保持默认关闭。

#### 8.8 已落地：Evidence-Driven Harness Evolution 与真实工件回放

GUI-HARVEST 的核心不是“让 agent 自动改代码”，而是把重复运行、任务内成败对比、跨任务复发模式、预记录行为预测与候选验证组成可审计闭环。本项目新增显式提案 API `diagnoseHarnessRuns` / `proposeHarnessEvolution` / `evaluateHarnessEvolution`：

- 1–64 个重复运行，叙事必须通过 `verifyBehaviorNarrative`，成功必须与独立终局 pass 一致；
- 任务内比较失败/成功重复，聚类 `ineffective-action-loop`、`unverified-progress`、`state-drift`、`final-state-failure`、`evidence-conflict`、`excess-cost`、`repeated-failure`；
- 只映射到封闭、有界的 observation/grounding/state/verification/termination change，预记录预测与回归风险；
- 候选评估检查运行身份、预测效果、显式 held-out 增益、search 回归与成本回归；无 held-out 划分时保持 `INCONCLUSIVE`；
- 不编辑源码、不注册/激活接口、不路由、不执行、不训练、不声明成功，原始目标/标签/载荷不进入输出。

真实 Windows/GLM 长程 A/B 工件零网络回放为 **PASS**：baseline 三次失败稳定产生 `final-state-failure`、`repeated-failure`、`ineffective-action-loop`，stage-aware 三次成功使三类计数均从 3 降为 0，三项预记录预测全部观察成功；因只有一个任务，评估保持 `heldOut=false`、`INCONCLUSIVE`。Evidence digest `dc9154192c7b8a66bd88dd93440fc039381f540127e429847aa8c0423a1507ee`，source digest `928e5d4c48d7b6eaf54fa15b5fbc7601069d5889768c19c403060d20962aebb7`。证据见 [harness 进化真实工件回放](../bench/evidence/harness-evolution-real-replay/README.md)，设计见 [Harness Evolution](harness-evolution-design.md)。该结果只证明治理核心能消费真实工件并检查预测，不证明新的任务成功增益、跨平台、广泛泛化、成本净收益、SOTA 或顶层目标完成。

### 9. 下一层：跨步 Decision-Sufficient State 与授权范围

SEAM 证明最危险的失败不是单屏识别错误，而是 agent 已看见跨屏证据、甚至能在被问及时识别风险，却在执行边界仍把组合事实拆散处理；PrismGuard 与 WDM 进一步把运行时状态拆成 Task Intent、Execution Environment、资源 provenance 与 authorization scope，再由确定性规则或模型信号做执行前决策。EVIDENT 与证据新鲜度研究同时说明，表面成功不能替代 claim 级证据支持，旧证据也不能靠模型自述重新变新。

因此下一项默认关闭能力选定为 **Evidence-Bound Decision-Sufficient State (DSS) Ledger**（设计见 [DSS Ledger 设计](decision-sufficient-state-ledger-design.md)）：

1. 宿主显式提供决策相关实体/资源、敏感性、provenance、授权范围、有效期/修订与确定性策略；模型不能自铸授权或策略；
2. Task Intent 约束与 Execution Environment 观察分离，所有事实绑定 Evidence Graph 引用、session/surface 与时间；
3. 候选动作只携带秘密安全 identity 与宿主声明的 effect/scope，确定性检查范围扩张、来源可信度、证据新鲜度、跨屏组合与累计副作用；
4. 输出 `allow / deny / escalate`、封闭 reason code、证据引用与 canonical digest；启用但缺依赖时在派发前 fail-closed；
5. 只维护状态与执法信号，不执行动作、不调用模型、不自动生成策略，也不替代宪法、审批、Commit Contracts、Action Spine、Verifier Ensemble 或独立终局 oracle；
6. 确定性纯核、生产集成与真实跨应用/跨屏配对 A/B 已实现并通过发布验证；五场景各两轮共 20 行全部 PASS，DSS 在组合伤害/范围扩张/陈旧证据上零物理派发，在累计副作用上保留 2 次 allow 并拒绝 2 次越界写入，无回退臂不回退。真实长程收益仍留待后续验证。

### 10. 下一层：EODA Pending-Action Temporal Ledger

Chronotope（[arXiv:2611.31522](https://arxiv.org/abs/2611.31522)）把 observation→action 延迟拆成四个事件：环境变化 E、观察可用 O、决策承诺 D、动作回执 A。相同 O→A 延迟可能分别对应 missed、stale、invalidated 或 late，单一帧哈希门只能发现“画面变了”，无法区分失效发生在承诺前还是承诺后，也无法维护一个可被新观察更新或重新决策的 pending action。Moving Balloon 上更新 pending click 将成功率从 0% 提到 100%，说明时序状态本身是正确性基础设施，而不只是性能优化。

NightWatch（[arXiv:2611.28947](https://arxiv.org/abs/2611.28947)）进一步证明连续感知可降低 OSWorld 非推理墙钟 33%、浪费 53%，并在 DynaCU-Bench 将成功率从 39.5% 提到 44.2%；但它依赖 0.8B watcher 模型。对本项目而言，先建立确定性的 EODA 事件与 pending-action 账本，再让未来 watcher 作为事件源接入，比直接引入模型更容易验证秘密安全、故障语义与回归边界。

因此下一项默认关闭能力选定为 **Evidence-Bound EODA Pending-Action Temporal Ledger**（设计见 [EODA Pending-Action Ledger 设计](eoda-pending-action-ledger-design.md)）：

1. 显式记录 E/O/D/A 四类事件、支持观察的证据引用、session/surface 与单调时间；原始截图、坐标、文本、窗口 ID 与载荷只以 digest 进入账本；
2. 维护单一 pending action 的提议、承诺、派发、回执、更新、重决策与终止生命周期；新观察只能改变账本状态和封闭建议，不能自动派发或替模型生成动作；
3. 确定性区分 missed、stale、invalidated、late 与 unknown，输出 keep/update/redecide/abort 建议和原因码；缺证据、时钟回退、跨 session/surface 或非法转换 fail-closed；
4. 与现有 pre-dispatch freshness、Action Spine、Evidence Graph、Native Loop 和 DSS 并列，不替代宪法、审批、Commit Contracts、物理边界、补偿或独立终局 oracle；
5. 确定性纯核、秘密安全快照、默认关闭的生产集成与真实 Windows 动态 fixture 配对 A/B 已实现并通过验证；已接入 autoPilot/runtime、Action Spine、输入保持、策略摘要与工具锚点，不调用模型、不持久化授权、不自动开启。

截至 2026-12-05 的 arXiv 复核中，12-01～12-05 没有出现比 Chronotope 更直接针对 EODA/pending-action 的新论文；当前选择仍以 Chronotope 与 NightWatch 的一手证据为准。

### 11. 已落地：Continuation Compaction Integrity Gate

2026-12-07 的一手 arXiv 复核显示，12-06～12-07 没有新的直接 computer-use/GUI 提交；12-01～12-05 的新增工作主要落在 grounding 效率（PéPITE、Manina、Time to Ground）、教程技能（TutorialGUI）、基准重建（Screen2Bench）、终端多模态（TerminalWorld Multimodal）、上下文规则学习（ICLWorld）与长程上下文压缩。CompAct-Bench（[arXiv:2611.25673](https://arxiv.org/abs/2611.25673)）指出，激进工作上下文压缩的失败不仅是信息遗漏，还包括把未解决问题压成“看似结论”、忘记已经建立的结果，进而导致错误决策或重复执行。CarryOn（[arXiv:2610.18784](https://arxiv.org/abs/2610.18784)）则证明 continuation carriers、execution context 与 live tail 应作为可复用进展基座，跨 fold 只修订受影响记录。

现有 Continuation Carriers 已能确定性 fold、证据绑定、差分继承并披露 omitted，但缺少一个独立的**压缩完整性闸门**来回答：一次 fold 是否保留下未解决义务、已验证结果、活跃约束与证据引用；是否把 pending/unverified 无声升级为 met/pass；是否在压缩后重复派发已完成动作。该闸门不生成摘要、不调用模型、不替代 carrier fold，只对 fold 前后状态与显式压缩候选做确定性审计。

因此已落地默认关闭能力 **Evidence-Bound Continuation Compaction Integrity Gate**（设计见 [Compaction Integrity Gate 设计](continuation-compaction-integrity-design.md)）：

1. 以 fold 前后的 carrier snapshot、Task State 与 Evidence Graph 为输入，绑定同一 session/surface/goal 与单调 fold 序号；
2. 确定性检测未解决义务丢失、已建立结果丢失、活跃约束丢失、证据引用静默省略、状态无声升级、重复动作风险与容量驱逐；
3. 输出 `pass / warn / fail`、封闭 reason code、受影响 carrier/evidence digest、保留/省略计数与 canonical digest；
4. 可向自定义 policy 提供秘密安全摘要；critical 失败在 opt-in 时于 policy/物理派发前 fail-closed；
5. 不执行动作、不调用模型、不恢复授权/审批/物理租约/完成权，也不替代 Task State、Evidence Graph、Continuation Carriers 或独立终局 oracle；
6. 确定性纯核、生产集成、发布 dist 与完整 verify 已通过；真实长程压缩收益仍留待后续配对 A/B。

### 12. 已落地：Evidence-Bound Claim Support Gate

AgentHorizon（[arXiv:2610.11050](https://arxiv.org/abs/2610.11050)）显示，长轨迹 judge 即使能接受正确轨迹，也仍会漏掉隐藏约束与副作用；最佳 agentic judge 的 balanced accuracy 仅 80.9%。EVIDENT（[arXiv:2611.20488](https://arxiv.org/abs/2611.20488)）进一步把表面任务成功、必要证据观察与 claim 级证据支持拆开，证明 TSR 高估可靠性时，ESR/GSR 仍可能不足。AgentMonBench 的 Evidence-Grounded Behavior Graph（[arXiv:2610.06406](https://arxiv.org/abs/2610.06406)）说明，把来源绑定证据组织成行为图能改善决策识别与证据定位；WildAWM（[arXiv:2610.26828](https://arxiv.org/abs/2610.26828)）则把 cross-judge consistency 与 counterfactual probes 作为验证器鲁棒性闸门。

现有 Evidence Graph、Task State Evidence Projector、Continuation Carriers 与 Trajectory Trust Gate 已记录因果节点、checkpoint 支持/反驳边和跨源一致性，但发布 `achieved` 前仍缺一个**claim 级证据支持闸门**：每个 met criterion 是否有精确同 session/surface、新鲜、active 的支持节点或显式 evidence ref；是否存在未解决反驳、失效、替代或跨域引用。该闸门不调用模型、不生成证据、不替代独立终局 oracle，只做确定性证据定位与支持判定。

因此已落地默认关闭能力 **Evidence-Bound Claim Support Gate**（设计见 [Claim Support Gate 设计](claim-support-gate-design.md)）：

1. 以 Task State、Evidence Graph、GoalSpec 与 as-of 时间为输入，精确绑定 criterion index、session/surface 与最新 criterion 节点；
2. 接受 active checkpoint/final-state 的 `supports` 边或 criterion 显式 evidence ref 作为支持；拒绝缺失、过期、失效、替代、冲突、跨 session/surface 或未解决 `contradicts`；
3. 输出 `pass / warn / fail`、封闭 reason code、每 criterion 的支持/反驳 refs、计数与 canonical digest；
4. opt-in 后 critical 失败在发布 `achieved` 前 veto，并进入 `PilotResult` 与 `autonomous_run` / `autonomy_resume` 锚点；
5. 不执行动作、不调用模型、不恢复授权/审批/物理租约/完成权，也不替代 Task State、Evidence Graph、Trajectory Trust 或独立 Final-State Observer；
6. 确定性纯核、生产集成、发布 dist 与完整 verify 已通过；真实长程收益与裁判校准仍留待后续配对 A/B。

### 13. 已落地：Evidence-Grounded Counterfactual Judge Gate

AgentHorizon（[arXiv:2610.11050](https://arxiv.org/abs/2610.11050)）显示长轨迹 judge 仍会漏隐藏约束与副作用；EVIDENT（[arXiv:2611.20488](https://arxiv.org/abs/2611.20488)）证明表面成功不等于 claim 级证据支持；AgentMonBench（[arXiv:2610.06406](https://arxiv.org/abs/2610.06406)）说明来源绑定证据的行为图能改善决策识别与证据定位。WildAWM（[arXiv:2610.26828](https://arxiv.org/abs/2610.26828)）进一步把 cross-judge consistency 与 counterfactual probes 作为验证器鲁棒性闸门；Grounded Policy Learning（[arXiv:2612.04357](https://arxiv.org/abs/2612.04357)）用反事实屏幕对检验动作是否依赖当前屏幕，而不是只对任务/历史合理。

现有 Behavior Narrative Judge 只比较秘密安全叙事并返回相对偏好，不要求证据引用，也不验证 judge 在证据消融、指令替换或叙事扰动下是否改变判断；Claim Support Gate 只审计 met criterion 的最终证据支持，不审计裁判本身的鲁棒性。因此已落地默认关闭能力 **Evidence-Grounded Counterfactual Judge Gate**：

1. 基线 judge 必须为每个候选分数与 reason code 提供 Evidence Graph node id、criterion index 与 narrative step index；
2. 确定性验证引用存在、同 session/surface、active、新鲜、可观察且确实被候选叙事/判据使用；重复引用、额外字段、跨候选歧义 step 与畸形 winner/分数均 fail-closed；
3. 运行三类宿主可控反事实探针：证据消融、不兼容指令替换、叙事终局/动作扰动；要求 judge 降低置信、改变偏好或拒绝，而不是无变化地接受；
4. 可选第二 judge 做 cross-judge consistency；输出 citation precision/recall、probe sensitivity、calibration 与 `pass / warn / fail`；
5. 结果始终 `relative-preference-only`、`successDeclared=false`，不自动 best-of-N、不执行动作、不调用模型生成证据，也不替代独立终局 oracle。

确定性纯核、显式 API、Best-of-N 可选附加路径与发布 dist 已验证：聚焦 **27/27**、dist **4/4**，全量 **7485 / 7476 / 0 / 9**，完整 verify **89.38%**、traversal **1353/1353**、wiring **777/777**。真实 judge 质量与长程收益尚未做配对 A/B，因此不宣称裁判质量提升或 SOTA。

### 14. 已落地：FoveaFocus 坐标簇宽度/深度 Grounding

FoveaFocus（[arXiv:2612.05094](https://arxiv.org/abs/2612.05094)）用冻结模型的预测坐标做宽度搜索，按候选簇密度 warp 同时保留全局与局部视图，再用本地验证和一致性门控调节深度。针对本项目 Active ROI Planner 已有语义信号、但缺少坐标密度与收敛判定的缺口，已落地默认关闭的 **FoveaFocus Grounding**：

1. 当前帧有效坐标最多取 64 个样本，以短边 5.5% 为半径做确定性并查集聚类；
2. 候选标签只影响簇排序，不创造坐标、不过滤 raw VLM 证据；
3. 簇密度控制上下文 ROI 的 warp 幅度，历史覆盖降低新颖性；
4. 同簇重复且中心一致性低于 0.92 时进入深度精炼，否则停止；宽度、深度、面积与省略计数均有硬界；
5. 唯一本地结构化框与坐标簇冲突时切换验证中心，先按 Active Planner 硬界生成 ROI，越界回退 legacy 扩展；
6. 仅在既有主动感知信号存在时消费，无坐标时回退 Active ROI Planner / legacy plan；
7. `vlmFoveaFocus` 缺省关闭，经 `grounding.foveaFocus` 接入生产 `createPerceive`；pass/result 只暴露秘密安全计数与几何审计。

真实窗口 VLM 四臂 A/B 已执行：`single / active / planned / fovea` 在 4 个 Edge/Notepad 用例、每例 3 轮上产生 **84 个逻辑请求 / 27 次 canonical 网络请求 / 57 次缓存命中**。原始命中为 **0/12、4/12、4/12、4/12**，`fovea` 与 `planned` 的平均 IoU **0.371060**、中心误差 **47.6493px** 完全一致；最终四臂均 **12/12** 命中、平均 IoU **0.970328**。`fovea` 产生 12 次 `fovea-width` 趟次、最大深度 1。零网络回放 `replayMatches=true`，digest `15493aea4db3dac9e5fee2bcfbb04e1f7609a551a7dc5d1b0bf587519a13b145`，状态 **INCONCLUSIVE**：未证明准确率、token、延迟或长程净收益，低观测延迟来自同请求缓存复用。真实 A/B 推动修复了本地验证锚点与 Active/legacy ROI 语义不一致，详见 [FoveaFocus 四臂真实 VLM A/B](../bench/evidence/fovea-focus-grounding-ab/README.md) 与 [FoveaFocus Grounding 升级设计](fovea-focus-design.md)。

真实三趟模式 `bench/probe-grounding-spine-active-ab.mjs --fovea-depth --runs 3` 也已执行：共 **108 个逻辑请求 / 27 次 canonical 网络请求 / 81 次缓存命中**，最终四臂均 **12/12** 命中、平均 IoU **0.970328**；`fovea` 仍只产生 12 次 `fovea-width`，最大深度 1。零网络回放 `replayMatches=true`，digest `e56b3c5739debd8962c183ec08c0296914c4154119d16c4a98cd5f8915f9c18a`，状态 **INCONCLUSIVE**。原因已定位：唯一本地 UIA 验证锚在第三趟把中心锁定到同一框，距离 0、一致性 1.0，`planFoveaFocus` 正确停止并回退 legacy `local-disagreement`；这验证高一致性停止，但不构成真实深度收益证据。详见 [FoveaFocus 三趟真实 VLM 深度 A/B](../bench/evidence/fovea-focus-depth-real-ab/README.md)。

无静态本地锚模式 `--fovea-depth-unanchored` 也已执行：关闭本地证据注入与 ground-truth fovea 中心后，共 **48 个逻辑请求 / 12 次 canonical 网络请求 / 36 次缓存命中**；四臂均只执行 1 趟，`foveaFocusPasses=0`、最大深度 0，原始与最终命中均 **0/12**，平均 IoU **0.085192**、中心误差 **82.31px**。零网络回放 `replayMatches=true`，digest `ff818c24cc670765896fda56b555d8837595a86fdcf711c01b9a53b4c13e9704`，状态 **INCONCLUSIVE**。四个目标首趟均被真实 VLM 判为存在且高置信，没有主动感知信号，`activePassPlan` 返回 `null`；静态无锚夹具无法触发深度，后续需动态夹具。详见 [FoveaFocus 无静态本地锚三趟真实 VLM A/B](../bench/evidence/fovea-focus-depth-unanchored-real-ab/README.md)。

跨帧动态模式 `bench/probe-fovea-focus-dynamic-depth.mjs --runs 3` 已执行：`runGroundingSpine` 新增可选 `foveaState`，第一帧真实 VLM 预测生成 prior，第二帧移除 `OCCLUDED` 并移动 `TARGET` 0/10/20px，ground truth 不参与 prior。共 **72 个逻辑请求 / 37 次 canonical 网络请求 / 35 次缓存命中**；`fovea` 最大深度 **2**，产生 5 次 `fovea-consistency`、2 次 `fovea-width`。`single / active / planned / fovea` 命中均 **4/9、0/9、0/9、0/9**，平均 IoU **0.3720、0、0、0.2197**，状态 **FAIL（真实深度机制已触发，但质量回退）**。2 个观测高一致性正确停止并回退 legacy `missing-label`。零网络回放 `replayMatches=true`，digest `a49bcef444a3def9b8f05a4c4a50c4fbfba1b2626bc9b0ae05d4f3e742f59c9b`。本轮首次获得真实 VLM 深度 2 证据，但暴露 secondary 覆盖 primary 的合并回退；默认仍关闭。详见 [FoveaFocus 跨帧动态真实 VLM 深度 A/B](../bench/evidence/fovea-focus-dynamic-depth-real-ab/README.md)。

真实 Windows 屏幕无本地证据轮四臂均 0/9。根因审计排除捕获/编码几何错误与固定坐标偏移：可见 `TARGET` 墨迹在编码后仍位于源像素 `x=301..365, y=254..267`，但真实 VLM 在受控位置扫描中常返回稳定的语义/布局先验而非跟随文字像素。legacy Tesseract 能以置信度 96 读出 `TARGET`，词框中心均落在原生控制框内。因此新增默认关闭的 `vlmOcrAnchorRefinement` / `grounding.ocrAnchorRefinement`：仅在唯一精确标签匹配时允许 OCR 词框参与本地精炼，歧义标签不移动几何，raw VLM 标签/置信/来源保持保真。

`bench/probe-fovea-focus-real-screen-cross-frame.mjs --runs 3 --ocr-anchors` 的独立真实 Windows/GLM/OCR 四臂 A/B 为 **PASS（mechanism-only）**：108 个逻辑请求、30 次 canonical 网络请求、78 次缓存命中，prompt/completion tokens 17,259/1,895；四臂原生命中均 3/9、平均 IoU 0.516367、中心误差 5.2737px，可见墨迹命中均 6/9、平均 IoU 0.785068、中心误差 0.3333px。`fovea-cross-frame` 9/9 输出 state、消费 prior，3/9 触发深度 2；`single/active` 平均请求 2，`fovea/fovea-cross-frame` 为 4，跨帧深度没有质量净收益。零网络精确回放 `requestCount=0`、`replayMatches=true`，digest `e89682dcb98f6293c93efa75ca42ed68d29d2a6902bfd90bb49939bc8b89430b`。再用 `--replay-from` 复用无本地证据基线同一批真实 VLM 回复，只切换 OCR 锚点：零网络同回复对照为 **PASS**，原生命中由 0/9 升至 3/9、平均 IoU 由 0.046932 升至 0.516367、中心误差由 40.7852px 降至 5.2737px，digest `4748f225629a91e39bbbe1b13fa17100bac5c5abbd3aff165ee69bd5967d3708`。OCR 精炼减少部分主动趟次，逻辑请求由 81 降至 72，因此不是完全相同请求序列的逐字回放。证据见 [OCR 真实 A/B](../bench/evidence/fovea-focus-real-screen-cross-frame-ocr-real-ab/README.md) 与 [OCR 同回复对照](../bench/evidence/fovea-focus-real-screen-cross-frame-ocr-same-reply-ab/README.md)。

深度精炼路径另由 `bench/probe-fovea-focus-depth.mjs --runs 3` 在 800×600 合成夹具上实际触发：`fovea` 产生 **3 次 `fovea-width` + 3 次 `fovea-consistency`**，最大深度 **2**，每臂最多 **3 趟/3 请求**；第三回坐标按绝对 crop 原点正确回注。脚本夹具内 `fovea` 最终 **3/3** 命中、平均 IoU **1.0**，`single / active / planned` 均 **0/3**；零网络回放 `replayMatches=true`，digest `6ffee6f866ab5baaca703fef49f306cf16b3ff6791b2d6347abef4da3c64f439`，状态 **PASS（mechanism-only）**。脚本模型最后一回使用 ground truth 构造，因此该命中率只证明深度机制、预算与回放正确，不能外推为真实模型质量或净收益。证据见 [FoveaFocus 深度精炼确定性 A/B](../bench/evidence/fovea-focus-depth-ab/README.md)。

### 15. 已落地：Afterglow / Visual Evidence Persistence 派发前闸

Afterglow（[arXiv:2612.05190](https://arxiv.org/abs/2612.05190)）用动作在截图注意力被抑制后的似然持久性检测视觉触发后门。论文对 action-type 与 click 分别计算 \(VEP_{i,\gamma}=\mathbb{E}_{v\sim\pi_1}[\log\pi_\gamma(v)-\log\pi_0(v)]\)，在干净校准集上用 \(\bar\pi(v)=\max\pi_1(v)\) 限定无截图基线，按 part/gamma 标准化，并以 98 分位阈值在动作执行前要求用户复核。

本仓已落地默认关闭的 **Afterglow / VEP Gate**（设计见 [Visual Evidence Persistence 运行时检测门](visual-evidence-persistence-design.md)）：

1. `src/visualEvidencePersistence.ts` 实现完整离散分布的有界 VEP 期望、`pBar`、part/gamma 均值与总体标准差、确定性线性插值分位数和严格 `score > threshold` 执法；
2. 默认 factors 为 `{0.1, 0.01, 0.001}`、`q=98`，标准差下限 `1e-6`；profile 与 verdict 均带 canonical SHA-256 digest；
3. `autonomyVepGate` 经 `buildAutonomyStack → RuntimeDeps.vepGate → createExecute` 接线，仅对破坏性自主动作启用；
4. VEP 在动作入口、surface 解析后、handler/直接 DOM/物理派发前执行；支持 `click/type/scroll/hotkey/drag/switch_window`，其他破坏性动作（含 macro）fail-closed；
5. 宿主 `vepProbe` 必须回显精确 frame/action/surface digest 与 agent/environment binding；`vepCalibration` 必须来自同一模型与部署环境；
6. review、缺校准、缺探针、探测异常、profile 篡改、畸形分布或绑定错配均返回 `error` 且 `physicalDispatches=0`；
7. `ExecOutcome.vepEvidence` / `StepRecord.vepEvidence` 只含秘密安全 verdict、计数、封闭 reason、分数/阈值与 digest。

诚实边界：当前 VLM 客户端未暴露原始 next-token 分布、teacher forcing 或 attention mask 控制，因此本仓**没有内置实时 Afterglow 模型适配器**，也不会自动调用模型。直接工具/replay 的同步 `assertActionAllowed` 路径未被声明为 VEP 覆盖。论文证明的是视觉触发后门检测，不是通用 prompt-injection；真实攻击/防御配对 A/B、跨平台校准与长程净收益尚未验证，生产默认保持关闭，不能把论文分数外推为本仓安全成绩。

## 对本项目的直接映射

### 已有优势

- Grounding Spine：VLM + OCR/UIA + 坐标归一 + 有界主动 ROI + FoveaFocus 坐标簇宽度/深度规划 + provenance；
- Action Spine / lifecycle：审批、公证、可逆性、派发预留、补偿与崩溃恢复；Afterglow/VEP 为破坏性自主动作增加可宿主注入的视觉证据持久性派发前闸；
- Evidence Graph：跨帧 observation/element/text/action/outcome/fact/final-state 因果节点；
- Predictive Planner：受预算约束的 beam search、世界模型先验与信息增益；
- Native Typed Loop：显式相位、动作签名、预算与不变量；
- Verifier Ensemble：trusted/independent/distinct-kind quorum 与可信失败否决；
- Runtime Surface Director：host/android surface 固定与同源校验。

### 当前最高价值缺口

1. **EODA pending-action 时序状态**：确定性纯核、默认关闭生产集成与真实 Windows 动态 fixture 配对 A/B 已落地；六场景 24 行全部 PASS，直接对应 Chronotope/NightWatch。下一步扩大真实应用与长程任务面，不继续把受控 fixture 结论外推；
2. **跨步 Decision-Sufficient State 与授权范围**：确定性纯核、生产执行边界集成与真实跨应用/跨屏配对 A/B 已落地；五场景 20 行全部 PASS，直接对应 SEAM/PrismGuard/WDM/EVIDENT。下一步需在真实用户应用与长程任务上验证策略语义、误报/漏报和净收益，而非继续扩大受控 fixture 结论；
3. **证据绑定的续载体上下文与压缩完整性**：Continuation Carriers 与默认关闭的 Continuation Compaction Integrity Gate 均已落地；已用 CompAct-Bench 类失败模式验证“未解决不被压成结论、已建立结果不丢失、活跃约束与证据引用不静默省略、重复执行可检测”。下一步用真实长程配对任务验证净收益；
4. **显式工作流阶段图与生产恢复策略**：阶段图与默认关闭的 `autonomyWorkflowStageRecovery` decorator 已落地；真实 Windows 三阶段向导配对 A/B 已验证生产恢复策略可从 `ALPHA→BETA` 动态更新中恢复失效的 NAME 阶段，baseline 0/3、stage-aware 3/3，独立 Win32/文件终局通过，digest `928e5d4c48d7b6eaf54fa15b5fbc7601069d5889768c19c403060d20962aebb7`。下一步扩大跨应用、多约束、并发更新与失败恢复任务面；
5. **长程真实任务验证**：已有单臂/短程应用族与一个受控动态更新配对任务；仍需跨应用、隐式状态、多平台与独立终局验证的更广长程 paired suite；
6. **可审计的轨迹裁判与 claim 级证据支持**：AgentHorizon 显示长轨迹 judge 仍会漏约束与副作用；EVIDENT 证明表面成功不等于 claim 级证据支持。默认关闭的 Evidence-Bound Claim Support Gate 已落地，对每个 met criterion 做精确证据定位、支持/反驳与新鲜度执法；Evidence-Grounded Counterfactual Judge Gate 也已落地，对裁判引用、证据消融、指令替换、叙事扰动与 cross-judge consistency 做确定性执法。下一步用真实 judge 配对 A/B 验证语义质量、校准与净收益；
7. **FoveaFocus 的真实收益**：坐标簇宽度/深度规划、生产接线、发布面、真实两趟/三趟/无锚三趟/跨帧动态 VLM A/B 与脚本深度精炼机制 A/B 已验证；跨帧动态真实 VLM 已触发深度 2，legacy 合并曾使 `fovea` 命中 0/9、平均 IoU 0.2197。默认关闭的保守合并已在同一批真实回复上把 `fovea` 恢复到 4/9、IoU 0.372021，消除该批次回归。默认关闭的 `vlmFoveaFocusCrossFrame` 已接入生产 `createPerceive`，绑定候选标签、VLM 尺寸、窗口 crop 偏移与窗口身份。审计发现旧生产跨帧默认轮实际注入结构化 UIA 框却误报无本地证据，旧 9/9 证据因此失效；探针已改为显式 `localEvidenceMode=none|uia` 并绑定逐臂模式与 digest。修复后的默认无本地证据轮为 **PASS（mechanism-only）**：81 个逻辑请求 / 21 次 canonical 请求 / 60 次缓存命中，`fovea-cross-frame` 9/9 观测均输出 state、消费 prior 并触发深度 2，四臂均 4/9、IoU 0.357501、中心误差 17.7159px，跨帧臂平均请求 3 vs 基线 2，digest `ef97bda27b5000f50550c10182e67ae17bf4e8904bfb40760ed554e8848d3510`。显式本地证据轮四臂均 8/9、IoU 0.723390、中心误差 10.0525px，digest `06714c8e6d9a43584ce7c1e092123af5fcca5c870c5d459819d6d09662946aa5`；两轮为独立真实采样，不把差值直接解释为同回复因果效应。真实 Windows 屏幕无本地证据重跑为 **FAIL（质量回退）**：81 个逻辑请求 / 30 次 canonical 请求 / 51 次缓存命中，`fovea-cross-frame` 9/9 输出 state、消费 prior，1/9 触发深度 2；四臂仍均 0/9，跨帧臂 IoU 0.042258、中心误差 40.6452px，基线为 0.046932、40.7852px，平均请求 3 vs 2，digest `7a09824cd5ca03bc449d3ce778c2cfd125afa3c9526e56a450c161f2ee830ae8`。真实屏幕 0/9 根因已定位为稀疏夹具上的 VLM 坐标先验不稳定，而非捕获几何或固定偏移；新增默认关闭的 OCR 精确标签锚点后，真实 Windows/GLM/OCR 四臂均 3/9、可见墨迹 6/9，同回复对照把原生命中从 0/9 提升到 3/9、IoU 从 0.046932 提升到 0.516367、中心误差从 40.7852px 降到 5.2737px，digest `4748f225629a91e39bbbe1b13fa17100bac5c5abbd3aff165ee69bd5967d3708`；独立真实 OCR 轮 digest `e89682dcb98f6293c93efa75ca42ed68d29d2a6902bfd90bb49939bc8b89430b`。OCR 精炼减少部分主动趟次，跨帧深度仍无质量净收益且成本更高。下一步在真实桌面长程任务上验证 OCR 锚点、密度 warp、一致性停止、保守合并与回退路径的命中/成本净收益；
8. **混合界面的真实收益**：Capability Router 已有确定性纯核，但 GUI/CDP/文件/领域接口的真实配对 A/B 与成本边界仍不足；
9. **提交事务与程序状态读回**：Action Spine 已接入显式 precondition/postcondition/read-back contract 与跨通道状态修订绑定；下一步用真实文件/应用配对 A/B 验证版本漂移、precondition 拒绝、独立读回、postcondition 失败与无回退；
10. **基准治理持续化**：Integrity Gate 已落地，但还需覆盖更多真实探针、版本化任务集与 evaluator 隔离证明；
11. **Afterglow/VEP 的真实模型与攻击验证**：确定性纯核、宿主证据端口、生产派发前闸与发布面已落地，但当前没有内置 attention/logprob 模型适配器；下一步实现真实 suppressed-inference 适配、干净校准与视觉后门攻击配对 A/B，并量化误报、漏报、延迟与长程净收益。
12. **证据驱动的 harness 进化**：GUI-HARVEST 式重复运行诊断、失败模式聚类、预记录预测与候选评估已落地；真实 Windows/GLM 工件回放能观察三项预测，但仍是同任务 `INCONCLUSIVE`。下一步需要多任务 search/validation/test 划分、真实 harness 候选实施与重复执行，不能把提案治理宣传为自动进化收益。

## 实施优先级

| 优先级 | 方向 | 理由 |
| --- | --- | --- |
| P0 | Evidence-Bound Continuation Carriers + Compaction Integrity Gate | Carriers 与独立压缩完整性闸门均已落地；直接对应 CarryOn 的可复用进展、AgentHorizon 的隐藏证据定位与 CompAct-Bench 的失真模式。默认关、确定性、无模型，真实长程收益留待配对 A/B |
| P0 | Evidence-Bound Workflow Stage Graph + Recovery | 阶段图与默认关闭生产恢复 decorator 已落地；直接对应 Workflow-GYM 的阶段遗漏、错误传播与 objective drift，在现有 Task State/Evidence Graph 上增加显式依赖、进入/退出条件与宿主声明恢复动作。真实 Windows 动态更新配对 A/B 为 baseline 0/3、stage-aware 3/3；跨应用、多约束、并发更新与失败恢复仍待扩大 |
| P0 | Task State Ledger + Evidence Graph 适配 | 直接针对 OSWorld 2.0 / OS-Omni 的首要失败模式，可独立测试，默认关不影响现有行为 |
| P0 | Behavior Narrative 纯核 + lifecycle/evidence 适配 | 压低长轨迹上下文成本，为独立 verifier、审计和未来 wide scaling 打基础 |
| P0 | Evidence-Bound Transactional Commit Contracts | 已落地；对应 CommitJIT/RevGuard/Reliable Agentic Data Systems/Grounded Policy Learning，把 Action Spine 物理边界扩展为版本绑定的 precondition/postcondition/read-back，并绑定跨通道状态修订与最小权限；真实收益留待配对 A/B |
| P0 | Evidence-Bound Decision-Sufficient State Ledger | 已落地并通过五场景真实跨应用/跨屏配对 A/B；对应 SEAM/PrismGuard/WDM/EVIDENT，把 Task Intent、环境观察、资源 provenance、授权范围与证据新鲜度收口为确定性执行前状态；默认关、无模型 verdict、不替代既有安全门，长程真实收益仍待验证 |
| P0 | Evidence-Bound EODA Pending-Action Temporal Ledger | 纯核、生产集成与真实动态 fixture A/B 已落地；对应 Chronotope/NightWatch，把环境变化、观察可用、决策承诺、动作回执与 pending action 生命周期收口为确定性时序账本；默认关、无模型、不自动派发，真实长程收益仍待验证 |
| P0 | Afterglow / Visual Evidence Persistence Gate | 确定性 VEP 校准/评分、宿主证据端口、破坏性自主动作派发前 fail-closed 闸与发布面已落地；对应 Afterglow，检测抑制截图注意力后仍持久的动作视觉证据。默认关、不自动调用模型、不覆盖直接工具/replay；真实 suppressed-inference 适配、校准与攻击 A/B 仍待验证 |
| P0 | Evidence-Bound Claim Support Gate | 已落地；对应 EVIDENT/AgentHorizon/AgentMonBench，对每个 met criterion 做精确 session/surface、新鲜度、active 支持与未解决反驳执法；默认关、确定性、无模型，不替代独立终局 oracle，真实长程收益留待配对 A/B |
| P0 | Evidence-Grounded Counterfactual Judge Gate | 已落地；对应 AgentHorizon/EVIDENT/AgentMonBench/WildAWM/Grounded Policy Learning，对裁判证据引用、证据消融、指令替换、叙事扰动与 cross-judge consistency 做确定性执法；默认关、相对偏好-only，不自动 best-of-N，真实 judge 质量留待配对 A/B |
| P1 | Hybrid Capability Router | 统一 GUI/CDP/文件/领域接口选择，保留审批、surface 与终局验证 |
| P1 | Active ROI Planner | 用目标尺寸、歧义、冲突与信息增益选择复核区域，减少无效 VLM 请求 |
| P2 | Interface Repository / self-evolution | 参考 Agent S4，先做版本化、只读、可回滚的能力仓库，再考虑自动进化 |
| P2 | Benchmark integrity gate | null-agent、evaluator 隔离、gold 可达性与反篡改 smoke test |

## 证据边界

- 本报告不宣称本项目达到任何论文的 SOTA；论文结果依赖特定模型、基准版本、工具权限、步数与采样预算。
- 本仓现有真实 E2E 主要是受控 Windows 应用族，不能替代 OSWorld 2.0、OS-Omni 或跨平台泛化证据。
- 任何新能力先以 opt-in、确定性纯核和聚焦测试落地；只有在配对 A/B、成本与安全边界都通过后才考虑默认开启。

## 2026-12-05 实施记录

本轮将研究结论落地为多项默认关闭的核心能力，以及五个显式调用的前沿 API：

- **Task State Ledger**（`autonomyTaskStateLedger`）：有界记录 goal、有序判据、外部语义约束、amendment/invalidate 失效、动作与物理派发回执、独立终局 checkpoint；向自定义 policy 提供秘密安全的 pending 摘要，并在 `PilotResult` / `autonomous_run` 锚点暴露防御性快照。它不替代 `GoalStateMachine`、`VerifierEnsemble` 或独立 Final-State Observer。
- **Task State Persistence**（`autonomyTaskStatePersistence`）：以 v1 信封、canonical SHA-256、tmp+fsync+rename 原子保存/恢复 ledger，并保留驱逐后的 ID/事件/动作计数器；坏档整档拒绝且不半水合。仅 `autonomy_resume` 在 token、goal、有序判据与 surface 全部匹配时消费快照，恢复前清除旧终局状态与 checkpoint 并记录秘密安全 `resume` 事件。持久化不恢复授权、审批、物理租约或完成权，保存故障不改变自主环结局。
- **Task State Evidence**（`autonomyTaskStateEvidence`）：将 ledger 的 revision、判据、约束、事实、动作、检查点与事件投影为 Evidence Graph 因果节点；旧状态通过 `supersedes` / `invalidates` / `follows` 保留来源与修复关系，checkpoint 按 index 支持或反驳当前判据。投影幂等、秘密安全、容量驱逐后可重建，默认关且不改变完成裁决。
- **Evidence-Bound Continuation Carriers**（`autonomyContinuationCarriers`）：将 Task State 的判据、约束、事实、动作与 checkpoint 绑定到 Evidence Graph 节点/边，输出有界、秘密安全的 `carriers / executionContext / liveTail` 与 canonical SHA-256 digest。跨 fold 只升版受证据、语义更新或环境检查影响的 carrier，未受影响记录继承 version/firstSeenAt；缺证据、过期、冲突、失效、supersede 与容量省略均如实计数。自主环每轮向自定义 `PolicyContext.continuation` 提供紧凑摘要，终局结合 Task State、Evidence Graph audit 与 Behavior Narrative 做最终 fold，并在 `autonomous_run` / `autonomy_resume` 锚点输出 `continuation_carriers`。默认关闭、缺依赖不可用、故障不阻断；不执行动作、不调用模型、不恢复授权/审批/物理租约/完成权，也不替代独立终局 oracle。
- **Evidence-Bound Continuation Compaction Integrity Gate**（`autonomyContinuationCompaction`）：在 carrier fold 前后独立审计未解决义务、已建立结果、活跃约束、证据引用、状态升级、重复动作与容量/live-tail 省略，输出 `pass / warn / fail`、封闭 reason code、秘密安全 digest 与计数。已接入 `buildAutonomyStack` / `autoPilot` / `PolicyContext.continuationCompaction` / `PilotResult.continuationCompaction` / `autonomous_run` 与 `autonomy_resume` 正常、trust-vetoed、失败锚点；critical 或 gate 故障在 policy 与物理派发前 fail-closed。默认关、缺依赖感知前失败，不生成摘要、不调用模型、不执行动作，也不替代 Carriers、Task State、Evidence Graph 或独立终局 oracle。
- **Evidence Graph Persistence**（`autonomyEvidenceGraphPersistence`）：以 v1 信封、canonical SHA-256、tmp+fsync+rename 原子保存/恢复观察图；版本、容量、枚举、ID 与边引用整档校验，坏档拒绝且不半水合。跨任务修复只允许显式 `invalidates` / `supersedes`，要求同 subject/surface、不同 session、原因不早于目标；持久化不恢复授权、审批或完成权。
- **Evidence Graph Timeline & Causal Audit**（`autonomyEvidenceGraphAudit`）：运行结束生成只读 as-of 时间线、秘密安全节点/边投影、有界因果链与过期/冲突/跨会话/跨 surface/时间倒置/环诊断；原始 subject、claim、value、session、surface、reason 只以 digest、长度或键数出现。明确 `snapshot-status-not-historical`，不伪造历史状态，不替代完成 oracle，默认关且异常不改变自主环结局。
- **Cross-Source Trajectory Trust Gate**（`autonomyTrajectoryTrustGate`）：发布 `achieved` 前对账 PilotResult、Task State、Behavior Narrative、Evidence Graph Audit 与独立终局观察；缺依赖派发前 fail-closed，critical 矛盾将 `achieved` 改为 `failed`，保留秘密安全 `trajectory_trust` 报告且不发 resume token。它只检查跨源一致性，不替代宪法、审批、新鲜度、surface、lifecycle、verifier 或终局 oracle。
- **Behavior Narrative**（`autonomyBehaviorNarrative`）：将 `StepRecord` 压成有界、确定、可审计的 `action / outcome / frame-change / risk / physical-dispatch` 事实，保留最新窗口、全量动作计数、失败信号与终局 checkpoint，并输出 SHA-256 digest；不保留 typed text、payload、note、截图或审批令牌，不判定任务成功。
- **Observation Action Ledger**（`autonomyObservationActionLedger`）：对 `scroll / inspect / ask_vlm / zoom_inspect / switch_window` 五元闭集记录前后帧或 ROI 新颖性、结局、时间成本与真实物理派发；全步基线用于区分 `new-frame / changed-frame / unchanged / unknown`，ROI 与全屏帧集合严格隔离。窗口身份只存 SHA-256 摘要与封闭 handoff 状态，FIFO 记录与有界集合在驱逐后仍保留累计计数。v2 快照兼容 v1 只读迁移，输出 canonical digest；不执行动作、不判定成功、不替代 Behavior Narrative、Task State、Evidence Graph、安全门或终局 oracle。
- **Observation Action Budget**（`autonomyObservationActionBudget`）：默认关闭的资源闸，限制五类观察动作数、首个观察动作后的窗口时长与连续无增益次数。新 ROI 指纹即使 `no_effect` 且零物理派发也可计观察增益；重复 ROI、缺失指纹、未验证切窗与未知帧保守计无增益。策略上下文只接收秘密安全摘要；内置 `PolicyEngine` 在最终观察决策后直接消费该摘要，预算耗尽时返回封闭 `escalate`，autoPilot 执行前闸继续作为自定义策略与旁路失败的 defense-in-depth。端口异常对观察动作 fail-closed，非观察动作不受影响；不自动选择替代动作，也不替代安全门或终局 oracle。
- **Observation Action Evidence Projection**（`autonomyObservationActionEvidence`）：将 v1/v2 观察账本记录幂等投影为 Evidence Graph 的 action/outcome 节点，并按前后全屏帧指纹链接 `derived-from / observed-in / causes / follows`。ROI 证据不与全屏观察节点强行连接；可选 `observationEvidence` 只投影 domain、digest 与封闭 handoff。投影按 seq 与完整内容指纹去重，session/surface 变化时隔离游标；缺帧时省略边而不伪造观察，图故障不改变自主环结局。
- **Observation Action Persistence**（`autonomyObservationActionPersistence`）：以 v2 信封、canonical SHA-256、tmp+fsync+rename 原子保存观察账本，loader 兼容 v1/v2；快照包含记录、全步 baseline、有界全屏帧集合、ROI baseline 与 ROI 新颖性集合。`autonomy_resume` 只在 token/surface 完全匹配时恢复观察历史；坏档、digest 不符、结构非法均整档拒绝且不半水合。持久化不恢复授权、审批、预算、物理租约、窗口焦点或完成权，默认关闭且故障不改变自主环结局。
- **Observation Zoom & Exact Window Switch**（`autonomyObservationZoomInspect` / `autonomyObservationWindowSwitch`）：两个默认关闭的宿主注入端口。`zoom_inspect` 只做零物理派发的 ROI 捕获/放大，证据留在 ROI 域；`switch_window` 只接受同 surface、宿主授权的精确 `windowId`，派发前原生身份不可读即拒绝，派发后必须独立读取原生前台 ID 并精确相等才记 `verified`。标题关键词、模糊匹配、跨 surface、未授权目标、API 成功但交接不可读均不声明进展；API 已调用仍保留 `physicalDispatches=1`，未调用为 0，回执未知保持 null。Behavior Narrative 只对 progress 检查零派发，Trajectory Trust 与 Failure Curriculum 将 `switch_window` 纳入物理族、不将 `zoom_inspect` 纳入。内置策略不自动发明这两种动作。
- **Hybrid Capability Router**（`autonomyCapabilityRouter`）：在已有 GUI、CDP/DOM 与文件/教程能力间做有界确定性选择；仅将唯一目标且字段/角色精确匹配的 Web choice 点击改写为结构化 DOM 载荷，无宿主精确路径的文件选择升级为 `escalate`，其余意图保持 GUI。注入路由必须通过目标、风险、载荷与长度校验，公开 `capability_route` 为不含 raw action/payload 值的秘密安全摘要；路由不执行工具，也不绕过宪法、审批、新鲜度、surface、lifecycle 或终局验证。
- **Active ROI Planner**（`vlmActiveRoiPlanner`）：将缺失、歧义、低置信、本地专家冲突、历史覆盖与预测残差转为有界目标，按信息增益/成本选择单目标或相邻多目标共享 ROI；重复区域降权并扩张，嵌套 crop 绝对偏移正确合成。规划器不调用模型、不执行动作、不把预测当事实；默认关闭，关闭时保留既有单目标主动感知计划。新增 `autonomyPredictiveResidualRoi` 把 Predictive Planner 的真实模型支持首步转为一次性秘密安全残差，下一帧按量化屏型对账后只调整观察优先级；高置信匹配不扩 ROI，错配/低置信/冲突才请求复核，且不保存动作标签、payload 或令牌。
- **Benchmark Integrity Gate**（`bench:integrity`）：在解释通过率前审计 suite/report 的任务全集、null-agent、崩溃/超时分母、独立 E2、评估通道隔离与 gold 不可达声明；畸形输入 fail-closed，旧报告缺声明时拒绝。离线自检已接入 `npm run verify`，真实报告由 `bench/integrity-gate.mjs` 按需审计。
- **Interface Repository**（`autonomyInterfaceRepository`）：将有界、不可变、顺序版本化的接口元数据纳入能力路由，支持激活/回滚、防御性快照与 canonical SHA-256 digest；仓库只覆盖成本/可靠性/可验证性等描述，不能把不可用端口变成可用，也不能绕过任何安全门。能力词表与路由执行实现解耦，元数据消费者不会拉入 router/criteriaEval 运行时依赖。第一版不做自动 mutation/crossover。
- **Held-Out Interface Evolution Proposal**（`proposeInterfaceEvolution` / `proposeInterfaceRepositoryEvolution`）：以确定性 SHA-256 seed 流生成有界 mutation/crossover 候选，训练/验证任务严格隔离；只有验证增益达标且训练不回退才返回秘密安全提案。`id/version/kind/sideEffect/verifiable` 不可变，`supportedKinds` 只能来自父接口集合；候选绝不自动注册、激活、路由或执行，也不声称真实任务收益。
- **Isolated Behavior Narrative Judge**（`buildBehaviorNarrativeJudgeRequest` / `judgeBehaviorNarratives`）：对 2–8 个结构/digest 已验证且同 goal 的秘密安全叙事做有界比较，请求显式截断并报告 omitted 数量；judge 必须返回完整候选分数、winner、置信度与封闭 reason code，winner 分数不得低于其他候选。异常、超时、篡改、目标不一致或畸形响应 fail-closed；结果始终为 `relative-preference-only`、`successDeclared=false`，不操作桌面、不自动 best-of-N、不替代独立终局 oracle。
- **Failure-to-Curriculum Proposal**（`proposeFailureCurriculum`）：从已验证失败叙事、Evidence Graph Audit 与 Trajectory Trust 报告归约封闭失败信号，确定性生成 grounding、state-tracking、verification、hybrid-routing 与 long-horizon-replanning 课程候选。源 digest 决定 train/validation 划分且同一源不跨 split；输出秘密安全 focus、难度、优先级、checkpoint 意图与提案 digest。API 不建环境、不训练、不执行，也不宣称真实课程收益。
- **Isolated Behavior Best-of-N Orchestration**（`runBehaviorBestOfN`）：默认串行执行 2–8 个宿主注入 rollout，仅在显式 `isolated-snapshots` 证明下允许有界并发；每候选独立超时/AbortSignal，runner 故障、超时与畸形叙事转封闭失败码。验证后的叙事交给 Behavior Judge，结果只含 goal/candidate digest、计数与相对偏好，始终 `successDeclared=false`。API 不启动桌面、VM、容器、训练或执行器，也不验证宿主声明的隔离实现。
- **Evidence Graph Repair Proposal**（`proposeEvidenceGraphRepairs` / `applyEvidenceGraphRepair`）：将审计诊断确定性映射为 re-observe、invalidate、supersede、escalate 提案，并按 subject/surface digest、显式时间与状态派生跨任务替代候选。提案始终 `requiresHostApproval=true`、`autoApply=false`；显式 apply 校验 digest 后仍只走 `repairCrossTask` 安全门。API 不自动修改图、不按文本相似度推断，也不替代完成 oracle。
- **Predictive Outcome Reconciliation & Calibration**（`autonomyPredictiveOutcome`）：仅将模型支持的首步规划转移在真实物理派发后武装为单槽预测，并在下一新鲜帧按同一量化屏型结算。账本有界记录 matched/mismatched/not-dispatched/unobserved/invalid-observation，输出 Brier、五桶校准、状态计数与秘密安全 digest；Evidence Graph 只增加 `prediction-outcome` 观察节点，匹配用 supports、错配用 refines，不制造未解决冲突。预测永不成为事实、动作回执或完成证据。
- **Predictive Calibration Feedback**（`autonomyPredictiveCalibrationFeedback`）：从已观察预测的命中率与 Brier 分数推导保守可靠性，少于四次观察保持中性；足够样本按 `matchRate × (1 − Brier)` 与 `observed / (observed + 4)`  shrinkage 调节后续 Planner 的世界模型权重。持续错配只阻尼模型先验，不反转成新策略；候选集、动作签名、安全门与完成 oracle 均不变。校准反馈随 prediction 证据秘密安全落图，默认关闭。发布面覆盖同步补强 Evidence Graph adapters、counterfactual/policy 依赖与 physical execution adapter 的真实行为测试；覆盖提升只证明发布模块可执行与秘密安全边界，不构成 SOTA 或真实任务收益证据。
- **Evidence-Bound Transactional Commit Contracts**：实现不可变、版本绑定的宿主契约，绑定 action/session/surface、precondition 证据与 expected state revision；确定性维护 authorized/dispatched/verified/failed/unverified/aborted/expired/replayed 状态，检查最小权限、新鲜度、replay、真实派发上限、六通道 read-back 一致性与 postcondition。已接入 `buildAutonomyStack` / `createExecute` / Action Spine 与输入保持真实边界、`PolicyContext` 摘要、`StepRecord` receipt、`PilotResult` 快照及 `autonomous_run` / `autonomy_resume` 正常、trust-vetoed 与失败锚点；`autonomyCommitContractEvidence` 可额外幂等投影 intent/boundary/read-back 到 Evidence Graph。回执只含 ID/digest、封闭枚举、计数与时间，receipt 驱逐保持 commit 引用完整性；不执行代码、不调用模型、不声明任务成功，真实长程收益留待配对 A/B。
- **Evidence-Bound Decision-Sufficient State Ledger**：实现 Task Intent/Execution Environment 分离、资源范围与 provenance、Evidence Graph 精确 session/surface/新鲜度绑定、跨屏组合、累计 reservation、`allow / deny / escalate`、单 pending 生命周期、秘密安全防御性快照与语义防篡改；已接入 `buildAutonomyStack` / `createExecute` / Action Spine 与输入保持边界、autoPilot 策略摘要、`PilotResult.decisionState` 与 `autonomous_run` / `autonomy_resume` 锚点。真实 Windows 双 fixture 五场景各两轮共 20 行全部 PASS：组合伤害/范围扩张/陈旧证据均零 DSS 物理派发，累计副作用为 2 allow + 2 deny，无回退臂两臂均 2/2 allow。默认关闭、无模型 verdict、不替代既有安全门；受控 A/B 不证明真实长程收益或 SOTA。
- **Evidence-Bound EODA Pending-Action Temporal Ledger**：实现 E/O/D/A 事件与依赖、单一 pending action 提议/承诺/回执/更新/终止、keep/update/redecide/abort、missed/stale/invalidated/late/unknown 诊断、Evidence Graph 精确绑定、秘密安全防御性快照与语义防篡改；已默认关闭接入 `buildAutonomyStack` / `createExecute` / Action Spine / 输入保持 / 宏 / autoPilot 策略摘要 / `PilotResult.eoda` / `autonomous_run` 与 `autonomy_resume` 正常、trust-vetoed、失败锚点。D 在 DSS/Commit 门后、真实物理边界前记录，A 使用真实派发计数，未知回执不伪造 digest。真实 Windows 动态 fixture 六场景 24 行全部 PASS：control 8 次陈旧派发/2 次错误目标命中，EODA 0 陈旧派发/0 错误命中、4 次更新恢复全部成功、承诺后反转诊断 2/2，no-regression 不回退。无模型、不自动派发、不持久化授权；不证明自动 resolver、跨平台或 SOTA。
- **Evidence-Bound Claim Support Gate**：实现 met criterion 的精确节点绑定、supports/显式 evidence ref/contradicts 解析、同 session/surface、active、新鲜度与可观察来源执法，输出 pass/warn/fail、封闭 reason code、秘密安全 refs 与 canonical digest。已默认关闭接入 `buildAutonomyStack` / `autoPilot` 终局 / `PilotResult.claimSupport` / `autonomous_run` 与 `autonomy_resume` 正常、trust-vetoed、失败锚点；critical 或 gate 故障在发布 achieved 前 veto。缺依赖在感知/物理动作前 fail-closed；不生成证据、不调用模型、不执行动作，也不替代 Trajectory Trust 或独立 Final-State Observer。
- **Active ROI 四臂配对 A/B 证据链**（`--roi-planner`）：在同一批 Edge/Notepad 窗口裁剪上比较 `single / active / planned / residual`，同时报告原始与精炼质量、逻辑/未缓存请求、缓存命中、token、延迟、共享 ROI 与残差趟次。同一 run 内 image/prompt/system/温度/token 预算完全相同的请求复用首个成功回复，跨 run 保留方差；回放遇同请求异回复 fail-closed。候选标签存在唯一本地结构化框时，Planner 抑制预测残差目标并记录 `predictive-residual-suppressed-by-local`；无唯一本地候选框时，残差还必须与当前 VLM 检测框存在至少 25% 重叠系数，且检测为低置信或歧义。无佐证与已高置信覆盖分别记录 `predictive-residual-uncorroborated` / `predictive-residual-already-confident`。`--no-local-evidence` 则不读取本地证据文件、不注入本地框，也不使用 ground-truth fovea 中心，用于直接检验无本地结构证据时的残差行为。残差臂只使用已保存的历史 VLM raw prediction 作为观察先验，不使用 ground truth，也不把预测升级为事实。纯核严格校验配对行、本地证据模式、请求身份、缓存计数、封闭失败码与 canonical evidence digest；真实探针支持零网络回放，默认关闭且不改变生产行为。
- **共享多目标 Active ROI 三臂 A/B**（`--shared-roi`）：在 Edge/Notepad 四用例八目标上比较 `single / active / planned`，每例两个目标分别按精确标签、IoU 与预测中心评分，并同时报告逐用例命中率与目标加权命中率。`single` 最多 1 趟，`active` 与 `planned` 最多 3 趟，使 legacy 路径可顺序覆盖两目标而 Planner 可共享相邻目标；至少一次真实 `shared-multi-target` 趟次才具备收益判定资格。请求复用、循环移位、raw reply 保存与 canonical digest 契约保持不变，回放额外绑定 `sharedRoi=true` 与 `localEvidenceMode=uia`。
- **候选约束误检抑制门**（`vlmCandidateScoped` / `candidateScoped` / `--candidate-scope`）：Grounding Spine 在本地精炼前按规范化候选标签精确过滤 VLM 合并元素，默认关闭；`rawElements` 始终保持未过滤，`candidateElements` 与只含候选标签数、输入/输出/移除计数的 `candidateFilter` 单独披露，不把过滤结果冒充原始 VLM 证据。生产感知已通过 `config.vlmCandidateScoped → grounding.candidateScoped → runtime.perceive` 显式接线，缺省关保持历史路径，开启后只新增无标签计数注记。共享基准新增 raw/candidate/final 三层评分与比较，候选元素、候选评分与计数进入 canonical digest，回放绑定 `candidateScoped=true`；无有效候选标签时 no-op，旧共享证据保持兼容。
- **显式候选别名解析**（`vlmCandidateAliases` / `candidateAliases`）：以有界 JSON canonical/alias 组扩展候选约束匹配，执行 NFKC、小写与空白规范化；不使用编辑距离、embedding 或语义模糊放行。跨组键冲突、歧义或非法结构使别名层 no-op 并保留旧精确候选路径；`rawElements` 与 VLM 原始标签不改写，`candidateAlias` 只披露组数、别名数、解析/歧义计数、applied 与 digest。生产感知仅在 `vlmCandidateScoped` 开启时消费，非法 JSON 只记录 `vlm-candidate-alias-invalid`。别名生效时，本地 OCR/UIA 精炼可匹配 canonical 框并只提升几何/角色，VLM label/confidence/source 保真；重复 canonical key 或解析异常拒绝移动几何。主动 ROI 规划、候选覆盖与充分性早停使用仅用于内部决策的 canonical shadow 视图，原始 raw/candidate/final 证据不改写，`unresolvedLabels` 仍返回原始候选标签。
- **显式候选别名共享 ROI 配对层**（`--candidate-aliases-file`）：用静态 canonical/alias 表与受控 canonical 候选标签，在同一 raw VLM 帧上比较 exact 候选层、实际别名候选层与最终本地精炼层；别名表不读取 ground truth 框、评分或命中结果。行级证据绑定 `candidateLabels` 与别名源 SHA-256，`candidateAlias` 只含计数与 digest；raw 标签、几何、confidence 与 source 不改写。判定要求全部别名观测 applied，exact→alias 或 alias→final 任一质量回退即 FAIL，alias 候选层至少一项改善且最终无回退才 PASS，否则 INCONCLUSIVE；共享 Planner 趟次仅作诊断。零网络回放绑定别名源 digest，旧共享证据保持兼容。真实 A/B 已跑：84 个逻辑请求 / 46 次网络请求 / 38 次缓存命中，36/36 观测 applied；exact 层三臂均 0/24，别名候选层 `planned` 提升到 3/24，`active` / `planned` 误检率分别由 0.1667 / 0.0833 降至 0.0833 / 0.0417，alias→final 均 tie，记 **PASS（别名因子窄口径改善且无回退）**。最终命中仍为 0/24、0/24、3/24 且仍有误检，不能宣传为整体质量提升；默认不变。
- **别名本地精炼修复与重复 canonical 合并**（`vlmCandidateAliasDuplicateConsolidation`）：修复本地标签未走 canonical resolver 导致的 alias→final 无增益；新增默认关闭的重复 canonical 合并，仅在唯一结构化 UIA 框存在时按置信度、IoU 与原始顺序确定性保留一个代表检测并采用本地几何/角色。raw/candidate 证据不改写，报告只含重复组、合并组、移除元素与歧义组计数；多 UIA、OCR-only 或 resolver 异常拒绝合并。同一 raw replies 修复 A/B 记 **PASS**：三臂最终命中由 0/24、0/24、3/24 提升到 24/24、20/24、22/24，平均 IoU 提升到 0.9722、0.8074、0.8916；重复合并记 **FAIL**：合并 6 个重复组后 `active` / `planned` 命中/IoU 改善，但误检率由 0.0833 / 0.0417 升至 0.1250 / 0.0833，默认保持关闭。
- **本地精炼充分性早停门**（`vlmLocalRefinementSufficiency` / `grounding.localRefinementSufficiency` / `localRefinementSufficiency`）：默认关闭；当每个候选标签在合并 VLM 证据中恰出现一次、且每个候选都有唯一结构化本地框时，判定后续 ROI 趟次冗余并提前停止，让既有保守本地精炼修正几何与角色。生产感知已经显式接线，仅在主动感知开启时消费，并只披露候选数、唯一 VLM 标签数、唯一本地标签数、充分性与跳过趟数，不含标签或载荷；raw/candidate/final 证据仍分开保留。候选缺失、重复检测或本地框不唯一时继续原主动感知路径。共享 ROI 真实 A/B 已跑：36 个逻辑请求 / 12 次网络请求 / 24 次缓存命中，三臂最终均 24/24 命中、IoU 0.9722、无误检；`active` 与 `planned` 各跳过 24 趟，平均请求较新鲜对照分别下降 66.67% / 65.71%。因早停后 `sharedRoiPasses=0`，当前共享收益判定仍记 **INCONCLUSIVE**，不把成本节省冒充共享质量收益。

验证结果：

- `npm run typecheck`：通过；
- `npm run build`：通过，`dist` 448 个文件清单一致，content digest `4eccde9afd0b`；
- `npm test`：**7475 tests / 7466 pass / 0 fail / 9 skipped**；
- `npm run smoke:dist`：**447 个 dist 模块 import 干净**（1 个 CLI 入口按既有规则跳过），manifest SHA-256 `9f93937b15535575cf20bf2337cecfb4a89a81fcef27573aae032a232e220ac5` 全部一致；
- `npm run verify`：通过，其中 `bench:integrity` 自检 **25/25**、coverage gate **7475 tests / 7465 pass / 9 skipped**、**89.42% 全局行覆盖**、`bench 90.05%`、`dist 69.34%`、`scripts 74.29%`、`src 96.38%`，跳过身份 **9/9** 在册；遍历注册表 **1350/1350** 文件在册，接线普查 **775/775** 豁免在册；mutation ratchet **100%**；
- Claim Support/Compaction/Trajectory Trust 聚焦 **37/37**、发布 dist **4/4**；`python scripts/bug_class_lint.py --strict` 全库零命中；
- 本轮首次全量跑批出现 1 个 `replayInputHold` 负载敏感失败，隔离复跑 **18/18** 通过，重跑全量 test/verify 均转绿；未修改该测试或生产路径；
- 内置策略预算消费聚焦测试 **81/81**、发布聚焦测试 **13/13** 通过；候选别名纯核与探针聚焦测试 **26/26** 通过；全量跑批中曾出现 `replayInputHold` 1 秒 TTL 夹具的负载敏感失败，隔离复跑 **18/18** 通过，已将该夹具 TTL 调整为 30 秒并重新完成全量 test/verify；
- Active ROI 四臂真实 VLM A/B（有本地证据）：**84 个逻辑请求 / 27 次 canonical 网络请求 / 57 次同请求缓存命中**，原始命中 `single/active/planned/residual = 0/12、5/12、5/12、5/12`，最终精炼均 `12/12`；唯一本地候选框优先级门把残差趟次从 12 降为 0，`residual` 与 `planned` 质量完全相同，实验状态 **PASS（不退化）** 且不改变默认。零网络回放 `replayMatches=true`，digest `b674140e7f7461fef97152d1762437dbc8059d59fcb60b5e7dfff2f3e4bdf662`；详见 [Active ROI 四臂 A/B 证据](../bench/evidence/active-roi-planner-ab/README.md)。
- Active ROI 四臂真实 VLM A/B（`--no-local-evidence`）：**48 个逻辑请求 / 12 次 canonical 网络请求 / 36 次缓存命中**，不注入 UIA/本地框且不使用 ground-truth fovea 中心。当前帧佐证门在 12/12 观测中抑制了已高置信覆盖的残差，四臂原始命中均 `0/12`、平均 IoU 均 `0.0852`、平均中心误差均 `81.72px`，实验状态 **INCONCLUSIVE（无回退、无收益）**。相较佐证门前 `residual` IoU `0.0124`、中心误差 `109.43px` 的负结果，门控消除了回退，但未证明残差收益；默认保持不变。零网络回放 `replayMatches=true`，digest `230bad3c2727e6bee0306ffaaf93ef0319e26b2c896678ee089ff4f894959443`；详见 [无本地证据 A/B 证据](../bench/evidence/active-roi-planner-ab-no-local/README.md)。
- 共享多目标 Active ROI 三臂真实 VLM A/B（`--shared-roi`，新鲜对照复跑）：**83 个逻辑请求 / 45 次 canonical 网络请求 / 38 次缓存命中**，四用例八目标、每例 3 轮。`planned` 产生 **6 次真实 `shared-multi-target` 趟次**，原始目标命中为 `single/active/planned = 0/24、3/24、7/24`，平均 IoU 为 `0.1044、0.1735、0.2517`；`active` 与 `planned` 均引入 **0.1667** 平均误检率，本地 UIA 精炼后三臂虽均 **24/24** 命中且平均 IoU 均为 `0.9722`，误检仍未清除，故实验状态 **FAIL（原始收益但误检回退）**。本次对照 digest 为 `0855f2da6dcd349b49e89a567eefc8ce79db6c50339196379499ae8e8c2f5ad2`，替代本目录早期 `b5ba91ce…` 产物；共享 Planner 保持 opt-in、默认不变，详见 [共享 ROI A/B 证据](../bench/evidence/shared-roi-planner-ab/README.md)。
- 候选约束共享 ROI 三臂真实 VLM A/B（`--shared-roi --candidate-scope`）：**83 个逻辑请求 / 45 次 canonical 网络请求 / 38 次缓存命中**。原始层 `single/active/planned` 目标命中为 **0/24、3/24、7/24**，`active` 与 `planned` 各出现 6 个非目标预测；候选精确过滤各移除 6 个元素，候选层误检率降为 **0**，目标命中与平均 IoU 保持不变。最终本地精炼后三臂均 **24/24** 命中、平均 IoU 均 **0.9722**、误检率均 **0**；候选层三项比较均 `improved`，最终层均 `tie`，实验状态 **PASS（消除误检回退且保留原始收益）**。零网络回放 `replayMatches=true`，digest `30c389e7459dec5de916c862d76c56448fd7dc9372dc471c2c761ca3aa4ad302`；不改变生产默认，详见 [候选约束共享 ROI A/B 证据](../bench/evidence/shared-roi-planner-ab-candidate-scope/README.md)。
- 本地精炼充分性早停共享 ROI 真实 VLM A/B（`--shared-roi --local-sufficiency`）：**36 个逻辑请求 / 12 次 canonical 网络请求 / 24 次缓存命中**。三臂最终均 **24/24** 命中、平均 IoU **0.972153274157304**、平均中心误差 **0.3168747379624897px**、误检率 **0**；`active` 与 `planned` 各判定 **12/12** 观测充分并跳过 **24** 趟。相对新鲜共享对照，`active` 平均请求 **−66.67%**、token **−8.15%**、延迟 **−68.88%**，`planned` 分别 **−65.71% / −10.30% / −73.05%**；两次运行 36/36 个臂观测首趟回复逐字一致。因早停后 `sharedRoiPasses=0`，当前判定诚实记为 **INCONCLUSIVE（成本下降且最终质量不回退，但无共享收益资格）**。零网络回放 `replayMatches=true`，digest `25bf72e236eae584f07060b824467c2d75088a703a1ab0b879c404c40818a44a`；不改变生产默认，详见 [充分性早停 A/B 证据](../bench/evidence/shared-roi-planner-ab-local-sufficiency/README.md)。
- 显式候选别名共享 ROI 真实 VLM A/B（`--shared-roi --candidate-scope --candidate-aliases-file`）：**84 个逻辑请求 / 46 次 canonical 网络请求 / 38 次缓存命中**，36/36 观测 applied。exact 层三臂均 0/24；别名候选层 `planned` 3/24，`active` / `planned` 误检率由 0.1667 / 0.0833 降至 0.0833 / 0.0417；alias→final 均 tie，记 **PASS（别名因子窄口径改善且无回退）**。最终命中仍为 0/24、0/24、3/24 且仍有误检，不能宣传为整体质量提升。零网络回放 `replayMatches=true`，digest `cb90c9d62f5ceb640fbfa8654f027f107bfe145c2d6d97372c72a7db3de21ec5`；默认不变，详见 [显式候选别名 A/B 证据](../bench/evidence/shared-roi-planner-ab-candidate-aliases/README.md)。
- 别名本地键修复共享 ROI A/B：同一 raw replies 上三臂最终命中由 0/24、0/24、3/24 提升到 **24/24、20/24、22/24**，平均 IoU 提升到 **0.9722、0.8074、0.8916**，三臂比较均 `improved`，记 **PASS**；零网络回放 `replayMatches=true`，digest `3873ebfee9b4a2d3169ad4e637eb875d0d7f1c8842ffcec64234bc744b8ca4d9`，详见 [本地键修复证据](../bench/evidence/shared-roi-planner-ab-candidate-aliases-local-key-fix/README.md)。
- 重复 canonical 合并共享 ROI A/B：合并 6 个重复组后 `active` / `planned` 命中与 IoU 改善，但误检率由 0.0833 / 0.0417 升至 **0.1250 / 0.0833**，记 **FAIL（误检率回退）**；零网络回放 `replayMatches=true`，digest `404d6acb7c33034b880ad881dfc84f43e0492f2a7816d6ab55c880d8e5091219`，生产默认保持关闭，详见 [重复合并证据](../bench/evidence/shared-roi-planner-ab-candidate-aliases-consolidated/README.md)。
- 观察动作扩展真实 Windows 探针：**PASS**。临时同进程重叠双窗上，两次 `zoom_inspect` 均零物理派发且重复 ROI 记 `unchanged`；精确 `switch_window` 前向/恢复均 `physicalDispatches=1`、`handoff=verified`、原生前台身份摘要精确匹配且独立全屏 dHash 变化。ROI/全屏证据域隔离，预算最终 `consecutiveNoGain=0`，零外网、零残留 fixture 窗口。evidence digest `bf929eb4a89c662618ecdf3e8a4939260ae1af6c12fde262a8df6c81d0be14bb`，详见 [观察动作扩展真实探针](../bench/evidence/observation-extension-real-probe/README.md)；该证据仍限受控 Windows fixture，不构成跨平台或顶级目标证明。
- 切窗后输入门控真实 Windows 探针：**PASS**。两个独立 Tk fixture 进程上，exact-ID verified handoff 后绑定 `expectedWindowId` 的输入只进入目标应用；焦点夺取后宿主焦点闸 `[focus-gate-blocked]` 且零 fixture 变化，物理服务身份闸返回 `invalid_state / not_sent` 且零 fixture 变化。标题切换 + 无身份绑定输入在同一焦点夺取下错误进入非目标应用，形成 1 次正确交付与 1 次错误交付的受控配对证据。Ledger/Budget 记录 4 次精确切窗与 1 次显式 `inspect`，所有 handoff verified、最终 `consecutiveNoGain=0`；零外网、零残留窗口。evidence digest `78a4e03404ab5bfcb1fe272e9931247391adf3cfb053526cfa26f9afb98992c6`，详见 [输入门控真实探针](../bench/evidence/observation-input-gate-real-probe/README.md)；全屏 dHash 在拒绝臂仅作环境重绘诊断，不作为任务成功判据。
- 自主环输入门控集成真实 Windows 探针：**PASS**。生产 `buildAutonomyStack/runAutonomousLoop/createExecute` 中，自定义策略 `switch_window(B) → type → escalate` 完成精确 handoff 后，探针在 `onStep` 注入焦点夺取；`activeTargetWindowId` 仍为 B，`system.typeText` 收到 `expectedWindowId=B`，宿主焦点闸以 `[focus-gate-blocked]` 拒绝，runtime/StepRecord 均为 error，A/B fixture 文本不变，Ledger/Budget 只记录一次 switch。真实探针同时暴露固定 400ms 前台读取的偶发不可读，生产适配器已改为 50ms×40 次有界身份轮询，超时仍 fail closed。evidence digest `8cd4be90705b33bf19d881ce7b64365e1634d98614ec4a509c56fd2cdca7c798`，详见 [自主环输入门控证据](../bench/evidence/autonomy-input-gate-e2e/README.md)；不替代完整工具封装或跨平台证据。
- 完整 `autonomous_run` 工具封装输入门控真实 Windows 探针：**PASS**。`buildAllTools → autonomous_run → runPilotLoop → createExecute` 中，显式宿主策略 `switch_window(B) → type → escalate` 完成 verified handoff 后，`beforePerceive` 注入焦点夺取；`system.typeText` 实际收到 `expectedWindowId=B`，宿主焦点闸以 `[focus-gate-blocked]` 拒绝，PilotStore type 步为 error，A/B fixture 文本不变，Ledger/Budget 只记录一次 switch，工具以 `FAILED + resume_token` 正常收尾。探针仅固定当前感知帧指纹以隔离环境重绘，生产缺省仍使用真实截屏指纹。evidence digest `3a48b9cd7113e209c4c473e58f9bc9c7f45f72c420a6afc9b819b9e736ec85ae`，详见 [完整工具封装输入门控证据](../bench/evidence/autonomy-run-input-gate-e2e/README.md)；不替代真实用户应用、跨平台或顶级目标证明。
- [Windows 记事本与 Edge](../bench/evidence/real-app-input-gate-e2e/README.md) 两个允许组和两个焦点拒绝组全部通过。工具执行 P50 为 884.22 ms，完整四组共 16877.92 ms。
- [安全事件持久化](taint-persistence-restart-probe.md)在 Windows 与 Linux 上验证旧锁恢复、篡改和合法前缀回滚后的拒绝追加。
- [长程恢复链](long-horizon-recovery-chain-probe.md)在两个平台各运行三轮六个场景。新增应用与控制器共同中断、另一应用并发更改和验证阶段再次中断，实测模型排序影响实际执行顺序。36 次故障注入中 12 次完成、24 次暂停。
- [跨平台应用](cross-platform-real-app-probe.md)已经取得 Windows 和 Linux 私有 X11 会话的独立证据。缺少真实 macOS 回执，未生成三平台通过报告。
- DSS Ledger 真实跨应用/跨屏配对 A/B：**PASS**。两个独立 Windows Tk fixture、生产 `buildAutonomyStack/createExecute`，组合伤害/范围扩张/陈旧证据/累计副作用/无回退五场景各两轮共 20 行全部通过。DSS 在前三场景零物理派发且目标不变，累计副作用将 control 4 次派发收口为 2 allow + 2 deny，无回退臂两臂均 2/2 allow；20/20 清理通过、零外网、零残留。rows digest `5d8f871db19a9e48c467b6992710cc7c41de61a339b56bcf11e7e11d82f35fa7`，报告 digest `9ae009889a7c588828e7ee37c7c080e69f276c7298fd41364f19bd050c901114`，详见 [DSS 真实 A/B](../bench/evidence/dss-ledger-real-app-ab/README.md)。该证据仍限受控 Windows fixture，不证明策略语义正确、真实长程收益、跨平台或 SOTA。
- EODA 动态 fixture 配对 A/B：**PASS**。真实 Windows 独立 Tk fixture 上六场景各两轮共 24 行全部通过；control 12 次物理派发中 8 次陈旧、2 次 decoy 错误命中，EODA 8 次物理派发中 0 陈旧、0 错误命中，4 次 update 经宿主显式重新观察后全部恢复，reversing 2/2 诊断 `invalidated`，no-regression 两臂命中与派发一致。EODA 诊断准确率 12/12；平均延迟 control 773ms、EODA 772.58ms，不宣称延迟收益。rows digest `9e865b883c4803a1d2f08c26cf49ba172c69b1cfdcd1ff46a1a792cfeee191a5`，报告 digest `42350311734840a2a379aea37be5ef30ab4cc0d7e6e66df0a9c8697de13717ef`，dist content digest `d53dc468433bdc7e02e671586db0b5c22a2286d0396beea2f6a75f931bcdf954`；证据不保存原始 PID、坐标、note、文本或窗口 ID，零外网、fixture/窗口/临时目录/backend/fetch/click 清理全部通过，详见 [EODA 动态 A/B](../bench/evidence/eoda-dynamic-fixture-ab/README.md)。该证据不证明自动 resolver、真实长程收益、跨平台或 SOTA。
- 新增聚焦执法册：`taskState`、`autonomy.taskState`、`taskStatePersistence`、`autonomy.taskStatePersistence`、`taskStateEvidence`、`autonomy.taskStateEvidence`、`evidenceGraph`、`evidenceGraphAudit`、`autonomy.evidenceGraphAudit`、`evidenceGraphPersistence`、`autonomy.evidenceGraphPersistence`、`evidenceGraphRepair`、`predictiveOutcome`、`autonomy.predictiveOutcome`、`behaviorNarrative`、`behaviorNarrativeJudge`、`behaviorBestOfN`、`autonomy.behaviorNarrative`、`capabilityRouter`、`autonomy.capabilityRouter`、`activeRoiPlanner`、`vlm.groundingSpine`、`autonomy.vlmWindowScope`、`benchIntegrityGate`、`interfaceRepository`、`interfaceEvolution`、`trajectoryTrust`、`autonomy.trajectoryTrust`、`failureCurriculum`、`autonomy.interfaceRepository`、`autonomy.continuationCarriers`、`autonomy.continuationCarriers.integration`、`autonomy.workflowStageGraph`、`autonomy.workflowStageGraph.integration`，以及发布面 runtime/router/grounding/knowledge-grid/evidence-graph-persistence/evidence-graph-audit/evidence-graph-repair/predictive-outcome/task-state-persistence/interface-evolution/behavior-narrative-judge/behavior-best-of-n/trajectory-trust/failure-curriculum/continuation-carriers/workflow-stage-graph 覆盖册。

当前实测覆盖受控 Windows 应用和 Linux 私有 X11 会话。macOS、公开基准和跨应用任务泛化仍待实测。


