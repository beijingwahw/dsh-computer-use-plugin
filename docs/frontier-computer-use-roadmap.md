# Frontier Computer-Use Roadmap

## 2026-12-19 · Expired input and concurrent OCR

[Dispatch, OCR measurements and local correction limits](queue-deadlines-2026-12-19.md) compares two packaged builds. Concurrent reads of repeated images were faster in all 24 paired trials. Single reads were faster in three of eight. The OCR-only policy hit 32 of 510 present targets in both builds. On this sample a perfect correction confined to 5% of the screen's short side could recover at most 26 misses. Evaluate wider visual and accessibility candidates on separate applications before adding another local refinement step.

## 2026-12-19 · Time left at dispatch

[Measurements and design](latency-budgets-2026-12-19.md) cover a shared task deadline, response body cancellation and an optional application commit signal. The recorded tests isolate transport, observation and settlement costs. The next comparison needs independent application and notification hosts, remote model calls and a sustained mixed workload. Count unknown effects, late actions and duplicate dispatches alongside latency.

## 2026-12-19 · Recovering a verified application choice

[Protocol and limitations](browser-choice-recovery-2026-12-19.md) · [Reproduction](../bench/evidence/choice-recovery-2026-12-19/reproduction.md) · [Host interface](../src/autonomy/browserChoiceSettlement.ts)

Bind a single-use application operation before a low-risk form choice. Confirm the original control on a separate connection, then recheck the exact application revision when the autonomous run finishes. Keep completed and unresolved tokens ineligible for replay across process restarts. If the application read encounters a temporary SQLite writer lock, retry only the read within the original deadline.

The next evaluation should exercise independent applications, realistic network delays, competing users, and tasks that require a real policy to select a target. Report missed successes, false successes, duplicate effects and the additional time spent on ordinary successful actions.

## 2026-12-18 · Browser form writes and lost responses

[Report and scope](browser-form-dispatch-2026-12-18.md) · [Paired evidence](../bench/evidence/browser-dispatch-2026-12-18/reproduction.md) · [Driver](../src/autonomy/webBrowser.ts) · [Executor](../src/autonomy/runtime.ts) · [Recovery](../src/tools/autonomyResume.ts)

Browser form actions now pass through the guarded executor. A run reserves its first potential write before dispatch. Lost replies, failed readback and timeouts stop further actions on that run. Explicit pre-write refusals remain recoverable. The opt-in speculative path is limited to benign plain clicks without payloads. An active browser form driver disables that path.

The next experiment needs an application-owned operation identifier and an independent status lookup. Compare safe completion, duplicate effects, unresolved operations and total elapsed time under the same injected faults. Include delayed application writes and process restarts. A selected file alone cannot certify a completed upload.

## 2026-12-18 · Bounded speculation and recovery after a lost reply

[Research and measurements](frontier-computer-use-research-2026-12.md#2026-12-18-supplement--bounded-speculation-and-uncertain-publication) · [Ledger](../src/autonomy/speculativeExecution.ts) · [Replay planner](../src/autonomy/validatedReplay.ts) · [Run history](../src/autonomy/pilotStore.ts)

Two opt-in mechanisms address different parts of a step. The [anticipatory policy tree](../src/autonomy/anticipatoryPolicyTree.ts) prepares a single-use decision bound to the goal, predecessor outcome, screen type and target. The execution ledger overlaps isolated work with authorization and EODA preparation. Both mechanisms leave approval, freshness and final-state checks in place. Hosts must supply isolation and an atomic publishing operation. The package ships with both options disabled.

| State at the publication boundary | Next action |
| --- | --- |
| Untraced work is late or explicitly declined without an effect | Recheck the live frame and goal revision before ordinary execution |
| A traced read changed, a replay write conflicts or the revision compare fails | Discard the plan and observe again |
| The reservation failed | Stop before dispatch |
| A live commit may have happened but its receipt is unavailable | Stop. Suppress automatic retry and resume, including after restart with a durable run history |

Two independent SQLite connections exercise preservation of unrelated edits, stale model inputs, changes between validation and commit, and a dropped reply after a write. A child-process test exits after writing a marker and before recording completion. The public resume path rejects the interrupted run even after the test removes its dead owner's lock. See the [replay tests](../test/autonomy.validatedReplay.test.ts) and [process and loop tests](../test/autonomy.speculativeExecution.test.ts).

In 80 local pairs with injected delays, a zero extra wait budget kept the median paired gain on ready work near 31 ms and reduced the slow case's median penalty from 15.460 to 0.084 ms. Every arm applied one local counter update. Real host latency, isolation cost and task success remain unmeasured. Next, compare all eligible tasks on a real host, reporting failures, unresolved commits and task completion alongside elapsed time.

Separately, 40 [persistent history pairs](../bench/evidence/speculative-execution-2026-12-18/storage.json) measured a median additional 5.627 ms per fresh run with empty history and 5.200 ms with 100 prior runs on the local filesystem. All 80 histories reopened in the expected state.

[Raw loop observations](../bench/evidence/speculative-execution-2026-12-18/latency.json) · [Reproduction](../bench/evidence/speculative-execution-2026-12-18/reproduction.md) · [Local gates](../bench/evidence/speculative-execution-2026-12-18/tests.json) · [Archive and input hashes](../bench/evidence/speculative-execution-2026-12-18/manifest.json)

## 2026-12-18 · Recovery target identity binding

[Workflow recovery design](workflow-stage-graph-design.md) · [Recovery policy](../src/autonomy/workflowStageRecoveryPolicy.ts) · [Regression test](../test/autonomy.workflowStageRecoveryPolicy.test.ts)

CUA-Recovery reports that inherited errors are often missed before they cascade through a long workflow. The recovery policy now binds each pending click or text action to the current target geometry, center and label. A same-named control that moved, was replaced, or changed role cannot satisfy the old pending action. The policy returns the closed reason `workflow-recovery-target-drift` and waits for a fresh recovery decision. A disappeared target preserves the existing `workflow-recovery-target-unavailable` contract. When the same normalized label maps to multiple distinct geometries, recovery now fails closed instead of selecting by confidence, preventing an ambiguous click or type action. Malformed geometry, non-finite coordinates, reversed rectangles and missing centers are rejected before action construction. When multiple stale stages are present, recovery orders dependency roots before downstream symptoms, so repair budget is spent on the causal prerequisite first.

The change is opt-in through the existing workflow-stage recovery flag and does not execute actions or weaken the final-state gates. Focused recovery tests pass **14/14**. The combined route and recovery focused command passes **41/41**. The full suite passes **8827/8836** with **9 skipped**, source coverage **96.40%**, and `npm.cmd run verify` remains green. This is a deterministic safety improvement. It does not establish a benchmark gain, cross-platform generalization or SOTA.

## 2026-12-17 · Repeated numeric touches and end-to-end latency

[Current study](browser-contact-route-2026-12-17.md) · [Per-contact verification](browser-contact-join-2026-12-17.md) · [Raw results](../bench/evidence/contact-route-2026-12-17/results.json)

- Wide numeric buttons can alternate two verified positions. In 32 new guess-number pairs, both packages finished all tasks and the new package was faster on 31. Narrow controls keep the center and the existing wait.
- Retain the loaded run where a Chinese draw task stopped at contact ten. The separate rerun completed all solvable tasks. Test the interaction between CPU contention and cancellation before drawing a causal conclusion.
- The final renderer permission still follows all host vetoes. Three delayed read rounds exceed the contact budget at 120 ms each. Future transport changes need evidence for late vetoes, lost permission replies, renderer changes and independent cancellation.

## 2026-12-17 · How many reads does a choice require?

[Decision model and limits](browser-choice-ambiguity-2026-12-17.md) · [Replay and finite checks](../bench/evidence/choice-ambiguity-2026-12-17/reproduction.md)

- Keep the packaged selection order unchanged. The two-read experiment can choose a later eligible item. The three-read experiment preserves order under one substituted observation.
- Block a stale proposal using a fresh, local comparison with a complete validated list. Retain a regression case where two matching bad responses led to a valid later choice.
- Before integration, test unknown labels, adversarial timing and independent renderers. The finite code assumes a known list family and fixed revision. Real payloads still contain complete labels.

## 2026-12-17 · Keep feedback verification inside the touch deadline

[Implementation and measurements](browser-contact-recheck-2026-12-17.md) · [Reproduction](../bench/evidence/contact-recheck-2026-12-17/reproduction.md)

- Shipped locally with unchanged defaults. Recheck element identity, listener identity, accessibility, paint and frame ownership before release. Discard the numeric text and owner bindings when accepting a new response.
- Measure serialized reads separately from independent concurrent responses. Keep failed attempts and pre-contact stops in the task denominator. Inspect actual page events after cancellation.
- The next unresolved case is a read that outlives the release deadline. Test whether the browser can interrupt outstanding observation work without allowing a late release, repeating input or leaking an active contact into a subsequent task.

## 2026-12-17 · Cancel an interrupted choice before release

[Contact protocol](browser-suggestion-contact-2026-12-17.md) · [Results](../bench/evidence/suggestion-contact-2026-12-17/results.json) · [Reproduction](../bench/evidence/suggestion-contact-2026-12-17/reproduction.md)

The opt-in touch path avoided all 13 observed off-target mouse clicks on the matched interruption probes. It also cancelled four public attempts that later completed in isolation. Keep the default unchanged. The next measurement should separate transport delay, renderer work and host verification time while preserving listener and target checks. A session with an unobserved end still needs an independent ownership and recovery decision before new contacts.

## 2026-12-17 · Bind choices after the list arrives

[Autocomplete and recovery](browser-suggestions-2026-12-17.md) · [Fixed plan](../bench/evidence/suggestions-2026-12-17/plan.json) · [Offline checks](../bench/evidence/suggestions-2026-12-17/reproduction.md)

The opt-in path completed all 60 paired seeds under each of two MiniWoB++ delay settings. The previous package declined both tasks. They share the same underlying goals. Application checks and a separate fixed-screen experiment cover the situations where a visible result alone is ambiguous.

The remaining input risk is measurable. Changing clickCount only at release left all six outside clicks in the targeted browser probe. The follow-up above repeats the interrupted presses with a cancellable input path. Keep prefix queries, missed submissions, target clicks and incidental events as separate outcomes.

## 2026-12-17 · Preserve the first complete observation through a restart

[Recovery contract and state bound](settlement-prefix-2026-12-17.md) · [Paired results](../bench/evidence/settlement-prefix-2026-12-17/results.json) · [Reproduction](../bench/evidence/settlement-prefix-2026-12-17/reproduction.md)

A host with a durable dispatch reservation can opt into `await_commit`. It leaves the browser untouched and waits briefly for the original operation. Preserving the first corroborated event history caught 8/8 contradictory continuations in the browser fixture. The six delayed cases cost 40 record reads with waiting versus six with an immediate query. Keep both choices available.

Measure the next limitation at the application boundary. When all upstream copies changed together before any observation was persisted, 12 of 18 simulated restarts reported an incorrect settlement. An independent transaction log detected the divergence on all 18 matching cuts, with no decision while the log was offline. Test application integrations for common rollback and loss of availability before relying on them in longer workflows.

## 2026-12-17 · Decide when a second look is worth the cost

[Read-only grounding](agreement-grounding-2026-12-17.md) · [Decision model and recovery design](review-decision-2026-12-17.md) · [Paired evidence](../bench/evidence/vote-grounding-2026-12-17/results.json)

The opt-in agreement check spent 20 additional reviews across 480 ClickWise instructions. It withheld 10 wrong locations and 4 correct ones. Same-screen paired success stayed at 46/120. Keep the default unchanged. Test the value of new evidence against its cost on unseen applications before using it to guide a recovery policy.

## 2026-12-17 · Cancel an uncertain press in numeric exercises

[Input recovery and limits](browser-numeric-touch-2026-12-17.md) · [Paired evidence](../bench/evidence/input-cleanup-2026-12-17/results.json)

Opt in per trusted host. Keep the chosen pointer throughout the task. Observe cancellation separately from the transport reply. When a release may have arrived, stop without replay. Compare the real event stream, task reward and saved application state independently.

## 2026-12-17 · Authorize one action at a time in feedback loops

[Numeric feedback and recovery](browser-numeric-feedback-2026-12-17.md) · [Paired evidence](../bench/evidence/feedback-2026-12-17/results.json)

Require each comparison to shrink the range or end in a verified answer. For random draws, reserve a separate submission and stop on the first match. A lost read can start a new pair of observations. A lost input acknowledgement stops execution.

## 2026-12-17 · Verify visible counts before transferring them to a form

[Visual counting](browser-visual-count-2026-12-17.md) · [Paired evidence](../bench/evidence/visual-count-2026-12-17/results.json)

Check every shape against a rendered component. Verify the ordered group sizes independently when the application supplies a trusted record. Stop after ambiguous edits and suppress duplicate submissions.

## 2026-12-17 · Verify point placements and their attached segments

[Local point search](browser-point-search-2026-12-17.md) · [Paired evidence](../bench/evidence/point-search-2026-12-17/results.json)

Measure the marker and segment separately. On an explicitly enabled replacement board, predict the allowed integer corrections from the observed geometry. Recheck the actual result before submission.

## 2026-12-17 · Search a tree without reading collapsed descendants

[Tree navigation](browser-tree-navigation-2026-12-17.md) · [Paired evidence](../bench/evidence/discovery-2026-12-17/results.json)

Bind a visible projection to a single session. Expand one branch, require the previous rows to survive in order, then resolve a fresh target. Stop on duplicate names or an uncertain mouse receipt. Keep explicit paths separate from open-ended name search.

## 2026-12-17 · Account for navigation even when no field was written

[Ordered form history](browser-edit-run-2026-12-17.md) · [Paired evidence](../bench/evidence/edit-run-2026-12-17/results.json)

A single ordered history now drives progress, the form receipt and the next inspection decision. It covers opening a panel, scrolling, individual writes and the terminal action. The execution instance retains an uncertain send and cannot spend it again. Process recovery still needs durable records on the application side.

## 2026-12-17 · Stop a form before the next avoidable write

[Edit schedule and diagnostic contract](browser-edit-plan-2026-12-17.md) · [Paired evidence](../bench/evidence/edits-2026-12-17/results.json)

The host derives the ordered difference set once and checks every continuation against it. Execution consumes a separate authorization for each step. The next tests should cover delegated event listeners, network-side autosaves and application-specific metadata that may alter downstream behavior without a change to visible controls. Preserve the distinction between a successful input and a confirmed application effect.

## 2026-12-17 · Continue a task when the application can reject the old request

[Host protocol and analysis](browser-replacement-2026-12-17.md) · [Reproduction](../bench/evidence/replacement-2026-12-17/reproduction.md)

The new opt-in replace_commit action requires a fresh grant and a permanent application record that assigns one successor to the interrupted operation. In 24 local cross-version browser cases the successor completed 14 eligible tasks. The application declined to replace two completed operations. Eight inconsistent cases stopped before input. Both partial autosaves needed one fewer edit. A deployment needs immutable request identity, transactional rejection of retired operations at the point of effect and per-operation deduplication. A useful next test would isolate an asynchronous worker in a separate service and measure the cost of these checks under contention.

## 2026-12-17 · Recover an application commit after the executor exits

[Integration and assumptions](browser-dispatch-2026-12-17.md) · [Process failures and concurrent execution](../bench/evidence/dispatch-2026-12-17/reproduction.md)

The host can now reserve a single writer before the first edit and query the original operation after losing the entire response. In the main test, six committed operations were identified after executor exit. Four repeated invocations generated no additional saves. A crash before any input also consumes the claim. The next test needs a target that can permanently reject an outstanding operation and issue a linked replacement. Check late deliveries from the old process against that rejection before allowing a new writer.

## 2026-12-17 · Cancel the final contact and verify its effects

[Protocol and results](browser-gesture-submit-2026-12-17.md) · [Reproduction](../bench/evidence/release-2026-12-17/reproduction.md)

On four workflows, the optional touch path avoided all 16 extra clicks seen during mouse cleanup. Both versions passed 207 of the same 384 catalog episodes. Four pairs of lost responses produced identical tool reports despite different application outcomes. The next experiment needs an application with durable operation identifiers, delayed commits and independent read-back. Measure duplicates and missing writes separately.

## 2026-12-16 · Replanning after an interrupted drag

[Implementation and limits](browser-placement-2026-12-16.md) · [Event-level evidence](../bench/evidence/recovery-2026-12-16/reproduction.md)

After a lost response, a newly authorized process kept already placed objects fixed in two partial layouts and sent no input in two complete layouts. The next unanswered question is whether the same discipline can survive a page reload that changes object identities. The current test preserves the live browser page. No submit history is inferred from geometry.

## 2026-12-16 · Cancellation and lost release acknowledgements

[Contact semantics and limits](browser-contact-2026-12-16.md) · [Independent replays](../bench/evidence/contact-2026-12-16/reproduction.md)

The opt-in touch path removed 19 off-target cleanup clicks in 30 injected choice failures. The default mouse path still produced all 19. Drag input now requests zero clicks, with 18 fewer captured clicks over 384 paired browser tasks at unchanged scores. Missing acknowledgement evidence never authorizes replay.

## 2026-12-16 · Verifying the entire selection before submission

[Browser implementation and limits](browser-visual-choices-2026-12-16.md) · [Research note and proofs](selection-certificates-2026-12-16.md) · [Reproduction](../bench/evidence/rows-2026-12-16/reproduction.md)

The opt-in browser path checks every choice after each input. It handles paired parity buttons and primary-color swatches. On the fixed local MiniWoB++ sample, strict successes rose from 192 to 198 of 384 pairs with no paired losses. In 53 of 131 recorded intermediate states, simulated row and column counts could conceal an incorrect selection. Keep individual checks in place until independent counters and their failure assumptions can be tested on live pages.

2026-12-16 [基于实际渲染的落点校正](browser-point-refinement-2026-12-16.md) · [28 种偏移回放](browser-point-refinement-results.html)。关闭历史校准时，独立测量误差不超过 1 像素或 1° 的作图从 11/80 增至 76/80，画板点击从 78 次增加至 156 次。全目录严格通过从 191/384 增至 192/384。

2026-12-16 [主动翻牌与记忆成本](browser-card-choice-2026-12-16.md) · [交互回放](browser-card-choice-results.html)。五张牌的 30 局对照在最后一次翻牌后画面相同，插件按历史选择正确的下一步，30 局全部通过。全目录严格通过从 188/384 增至 191/384。

2026-12-16 [跨步骤视觉记忆与遮盖排序](browser-number-order-2026-12-16.md)。相同遮盖画面下的 24 种目标顺序全部通过。另取 20 对原版任务，从 0/20 到 20/20。同环境全目录严格通过从 185/384 到 188/384，无通过项回退。三个网格突变的背景点击降至零，新增的窗口捕获反例仍触发一次背景点击。

2026-12-16 [坐标与作图精度](browser-geometry-2026-12-16.md)。MiniWoB++ 严格通过从 182/384 升至 184/384。网格新增 3 次，标签页少 1 次，复测未重现该失败。另取 32 对网格任务，本版全数满分。独立作图满分仍为 4/80，六次超差均未提交。三次清理释放出现背景点击，已记录在回执中。

2026-12-16 [分层菜单与指针移入复核](browser-menu-2026-12-16.md)。对 128 项 MiniWoB++ 任务各跑 3 个种子，严格通过从 179/384 提升至 182/384。额外 64 对菜单任务从 0 提升到 21 对通过。位移探针中的背景点击从 1 次降到 0 次，仍有一类菜单未通过。

2026-12-16 [独立核验首份业务结论](settlement-authority-2026-12-16.md)。两组 8 对真实 Git 条件更新，每组 24 次故障副本查询。先接受错误报告造成的历史冲突已在本地对照中复现。增加独立业务读取后，末次核验符合 Git 结果从 4/8 增至 8/8，日志读取总数从 180 增至 272。双来源三步穷举覆盖 12,288 条序列。下一步应验证跨业务覆盖率、真实来源延迟与拒绝率。

2026-12-16 [跨进程验证提交历史](settlement-history-2026-12-16.md)。用独立的原子条件写入保留阶段证据。三组各 10 次浏览器提交和 32 次模拟副本查询。接受矛盾历史从 10 次降至 0 次，20 次相容的查询全部保留。对包内逻辑穷举 3072 条五步序列。下一项问题是两个副本首次就矛盾时，如何根据独立业务凭据判定真实写入方。

2026-12-16 [提交核验中断后的恢复](settlement-recovery-2026-12-16.md)。本机 32 组配对实验中，16 组中断从无法复查变为可只读复查。8 组确认，2 组取消，2 组待定，4 组冲突。另有 12 组证据不足或存在否决条件，新版均未发出引用。强制中断后，6 次 Git 竞争中均识别出实际写入方。高负载下另有一次在编辑阶段因状态过期停止，未提交。后续需定位此类提交前中断，验证不同应用及独立实现的事务日志。

2026-12-16 [跨进程只读对账](browser-settlement-2026-12-16.md)。原始结果待定的 6 个本地场景经插件查询，2 个已结算、2 个已撤销、2 个仍待定。另有 2 例结算后冲正经重新查询识别。两轮完整 Git 竞争实验共 12 次，胜出者与查询结果一致。曾有一轮与全量覆盖率检查同时运行，第三例未取得凭据，原因未确定。下一步需要检验高负载下的证据可用性和外部应用的日志接入。

2026-12-16 [核对记录和提交凭据](saved-fields-2026-12-16.md)。在 50 对本机合成场景中，界面成功但不满足记录要求的次数从 36 降为 0。在独立的 38 对操作归属实验中，只核对字段和版本有 18 次缺少最终证据仍确认，加入预留操作编号和阶段后剩 2 次。两次均由应用确认后延迟撤销造成。在另 12 对 SQLite 作业中，应用延至结算后才出具凭据，缺少最终证据仍确认的情况从 6 次降至 0 次，代价是 2 次迟到的成功未及时确认。在 6 次单独复测中，宿主以只读对账找回 2 次成功，另有 2 次撤销和 2 次仍待定。下一步应在独立应用中检验并发归属和结算后的冲正。

2026-12-16 [核对浏览器多选的完整选集](list-selection-2026-12-16.md)。MiniWoB++ 全目录 384 个配对实例中，严格完成从 176 增至 179，变化集中在同一个任务。64 个额外种子从 0 增至 61，3 个未加引号的歧义名称在输入前停止。消融发现只检查首项且移除无障碍选项核对时，6 个合成错误全部被误报为成功。完整检查在这 6 例中无误报。下一步应在不同网站检验组件重绘造成的误拒绝，并区分前端点击和后端保存。

2026-12-16 [用两次定位的首词元决定何时复核](point-uncertainty-2026-12-16.md)在 64 对新的同屏请求中通过 26 对，原像素检查为 15 对，逐次画圈为 21 对。相对逐次画圈，总模型请求从 715 降至 634，真命中从 23 增至 33，不可操作位置也从 13 增至 18。下一轮应检验为何高分组仍放过 11 个不可操作位置，并在不同应用上复验。

2026-12-16 [多尺度精定位](scale-recovery-2026-12-16.md)在最终构建的 95 张新增留出截图上，命中从自适应的 36 次增至 51 次，错点从 22 次降至 13 次。等总预算时有 46 次命中。小图沿用自适应路径，隔离网页实测 97/100 个正例成功，40 条缺失请求中仍有 20 条误报。新增候选在两个原始点都错时找回了 8 个真目标，全部被跨尺度检查拒绝。下一轮重点是验证这些新位置，并限制相似错误控件误报。

2026-12-16 [候选左右互换](paired-grounding-2026-12-16.md)在 ScreenSpot-Pro 的 208 条新请求上，比自适应复核多命中 2 条，多错 1 条。82 条原先未给点的请求中，30 条已有正确候选，但只有 4 条进入比较。原版 OSWorld-G 新增 3 个坐标全部错误。开关默认关闭，下一步在固定预算下分别测量候选生成和选择。

2026-12-16 [独立读图与指令比对](independent-reading-2026-12-16.md)在新 64 对同屏指令上得到 10 对同时正确，原复核为 11 对。不可操作目标给点从 16 降到 9，真实目标错点从 1 增到 3。固定描述替换指令时，9 个错误落点中有 8 个也更偏向真实指令。下一步固定指令，比较正确和相似错误位置。

2026-12-16 [视觉候选分歧时的选择性复核](visual-arbitration-2026-12-16.md)在 100 个新网页正例上由 95 次完成增至 97 次。256 条未参与调参的 ClickWise 请求中，追加观察多给出 1 个正确落点和 4 个不可操作落点。加上已有的可操作性检查后，仍有 5 个缺失请求误报，都落在同屏另一条真实指令的目标框里。固定 66 个标记点的追加实验中，更严的问法使 11 个点的判定改变，全部变为两条指令都拒绝。下一步验证先独立读取名称与上下文能否改善同屏辨别。

2026-12-16 [切换面板和核验后续点击](browser-panel-actions-2026-12-16.md)将 MiniWoB++ 全目录严格通过数从 173/384 提至 176/384。对同一构建的 200 次受控操作，单独记录页面变化仍漏掉 14 次额外处理器，单独检查点击传播路径仍漏掉 16 次短暂异常。两项同时开启后，38 次异常操作中没有误报成功。下一步应量出未见页面上合法重绘和委托事件造成的误拒。

2026-12-16 [对话框内的可信点击与关闭核验](browser-dialog-2026-12-16.md)在 MiniWoB++ 128 项本地对照中将严格通过数从 167/384 提至 173/384。对同一构建的 204 次受控实验分别测量了子节点处理器检查与页面变化记录的贡献。两项都关闭时 36 次异常操作中有 27 次误报成功，两项都启用时为 0 次。仍需验证委托式事件、观察期外的状态变化和跨应用任务。

2026-12-15 [落点文字核验](label-check-2026-12-15.md)在第二批 80 个缺失目标上把误报从 28 次降到 0 次，另有 12 个可完成的正例未给坐标。[按目标缺失率和错点代价比较](label-check-results.html)。这项检查只在提供明确文字时启用。

2026-12-15 [双候选定位](view-quorum-2026-12-15.md)拆分了视图选择与改选候选的作用。事后探索的偏移双选在 339 条 ScreenSpot-v2 分歧上多命中 23 次、多错 4 次，离线网页正例完成 90/100，缺失目标误报 18/40。[交互比较](view-quorum-results.html)展示错点代价对策略选择的影响。

2026-12-15 在上一轮之外的 1,725 组测试画面上，[相似控件复核](click-identity-2026-12-15.md)将漏拦从 62 次降到 35 次、误拦从 79 次降到 63 次。另在 81 组[浏览器实测](click-identity-results.html)中核对点击接收对象。后续需验证目标消失、原控件改名和重新定位后的任务结果。

2026-12-15 新增[点击前复核](click-frame-2026-12-15.md)与[原图对照](click-frame-results.html)。567 组本地留出样本中拦住 399/422 次失效点击，误拦 21/145 次有效点击。23 次漏拦中有 16 次涉及相似替代控件。下一步验证控件身份和误拦成本。

2026-12-15 新增[单据定位和多目标同帧查询](text-layout-2026-12-15.md)与[交互对照](text-layout-results.html)。测试集 100 张收据的 326 条有值标注请求中，严格命中 104 条，另有 30 个框中心正确但边界偏差，185 条放弃。每张收据的五个字段改用一次调用后，500 个结果逐一保持一致，截图从 500 次降至 100 次。下一步检验跨窗口、滚动和局部遮挡下的目标一致性。

2026-12-15 新增[字符、插入点和矩形定位](text-pointer-2026-12-15.md)及[原图回放](text-pointer-replay.html)。第四批 256 张公开文档中，双端命中从 1,562/2,560 升至 1,745/2,560，误定位从 420 降到 318。另有 400 张留出图，单点命中 199/290，矩形命中 21/110。[两种离线编辑器](../bench/evidence/text-pointer-2026-12-15/editor.json)的 240 次插入与撤销均通过。下一步优先研究整行边缘、字段与标签的空间关系和画面变化时的光标偏移。

2026-12-15 新增[按样式选择和文档定位](text-style-2026-12-15.md)与[同名异色练习](text-style-demo.html)。第二批 256 张未用于调试的公开训练图中，双端命中从 1,205/2,560 提高到 1,627/2,560。截图样式题只命中 24/87，误定位 10 条。[第三批的主动放弃实验](text-style-results.html)显示，按误选代价筛掉 215 条错误坐标也会丢失 553 条正确结果。下一步按应用和操作代价检验校准效果。

2026-12-15 新增[文本范围与选区回读](browser-highlight-2026-12-15.md)。两段内容完全相同时，松手后仅检查字符串会漏掉位置变化。[三路对照](browser-highlight-results.html)记录 12 次保留与 24 次干预。[离线练习](browser-highlight-demo.html)可试用中文范围。本轮当时的截图样式文字基线为 5/25。

2026-12-15 新增[列表与网格拖动](browser-reorder-2026-12-15.md)。按节点身份规划稳定排列，拖动时读取插入位，松手后核对整组结果。[实测轨迹对照](browser-reorder-results.html) · [复现实验](../bench/evidence/browser-reorder-2026-12-15/reproduction.md)

2026-12-14 新增[弹出日历](browser-calendar-2026-12-14.md)。将重绘前后的月份、完整公历网格和日期回读纳入执行判断。对照两个独立 jQuery UI 版本与多种展开方式，保留修复前的失败轨迹。[跨年演示](browser-calendar-demo.html) · [逐次点击回放](browser-calendar-results.html)

2026-12-14 新增[数值控件](browser-range-2026-12-14.md)和[图形选择](browser-figure-2026-12-14.md)。分别核对每次按键后的整组读数与图形的真实命中位置。

2026-12-14 新增[点选校准](browser-calibration-2026-12-14.md)。从两次不同位置的可信操作推断稳定偏移。对前后版本同时记录鼠标误差和成图误差，保留尚未学到偏移的样例。[本地画板](browser-calibration-demo.html) · [复现实验](../bench/evidence/browser-calibration-2026-12-14/reproduction.md)

2026-12-14 新增[浏览器连续鼠标操作与几何核验](browser-spatial-2026-12-14.md)。根据可见图形规划轨迹，用实际位移修正抓取偏差。核对鼠标事件、落点和渲染结果后才请求执行结束按钮。提供[拖放演示](browser-spatial-demo.html)和[复现实验](../bench/evidence/browser-spatial-2026-12-14/reproduction.md)。

2026-12-14 新增[页面取数与计算](browser-derive-2026-12-14.md)。用户指令限定操作、数据来源和目标，浏览器与宿主分别计算，必要时再按外部状态逐项对账。支持数值列、算式、一次方程和按位置取词。提供[离线工时表](browser-derive-demo.html)和[对照复现](../bench/evidence/browser-derive-2026-12-14/reproduction.md)。

2026-12-14 新增[跨页查找与比较](browser-pages-2026-12-14.md)。序号任务累计实际可见行数，姓名和极值任务扫描到末页才决定是否打开。控制器独立核对无障碍名称与精确数值，每次只允许一个动作。回程可直达已验证页，记录有变则停止。提供[离线演示](browser-pages-demo.html)和[对照复现](../bench/evidence/browser-pages-2026-12-14/reproduction.md)。

2026-12-14 新增[跨屏草稿规划与执行](browser-scroll-2026-12-14.md)。把标签与控件完整可见的位置表示成区间，同时跟踪已验证字段、下一个待写字段和滚动位置。执行前计算最少滚动次数并核对预算。逐屏检查真实命中，滚动与业务状态分开计数。

2026-12-14 新增[跨站表单草稿和公开模板对照](browser-grounding-2026-12-14.md)。按标签、字段分组、显式标识和可见位置联合定位，用全局唯一匹配排除多解。分开测量给出标签与仅给出内部字段名两类请求，记录每次写入和未请求字段的变化。

2026-12-14 新增[跨布局按行填写与对照实验](browser-layout-2026-12-14.md)。用每一行的结构、可访问名称和实际位置共同确认字段。分别测量布局支持、字段别名、动作词表带来的变化，并检查真实写入。

2026-12-14 新增[混合表单、草稿核对与评分器反例](browser-form-2026-12-14.md)。将选项和文本放在同一个有序计划中，核对每次编辑后的完整字段状态。原始指令、追加提交授权和宿主模板辅助分开计分。

2026-12-14 新增[同页数据来源、逐步回读与错误请求计数](browser-transfer-2026-12-14.md)。现在可以将同一条指令绑定到不同的表格值，按目标标签填入空白字段。宿主可额外绑定权威来源和写入位置。评测单独统计拒绝前已发出的错误请求，保留对照组和失败记录。

2026-12-14 更新了[网页单次点击](browser-goal-2026-12-14.md)和[面板探索与状态回读](browser-panels-2026-12-14.md)。在 96 个严格配对的页面上，直接查找可见链接完成了 31 项，允许切换面板后完成 86 项。配对组与新种子组共有 24 次切到空页就获得满分，执行器保留未完成判定。后续跨页任务应继续分别核对动作、页面响应和独立终局证据。

2026-12-13 新增[视觉定位复用、控件可用性与派发前检查](visual-freshness-2026-12-13.md)，含 ClickWise 等七篇论文的实现映射、12 组配对样本与 Windows 历史截图回放。

## 定位

本文件记录「世界上最好的 computer use」目标下的前沿研究押注与后续设计方向。它不是完成声明，也不把研究趋势直接等同于本仓已实现能力。

当前已落地的是 **Grounding Spine**、**Action Spine 第一版**、**Evidence Graph 第一版**、**Predictive Planner 第一版**、**Native Typed Loop 第一版**、**Verifier Ensemble 第一版** 与 **Cross-Platform Runtime 第一版**。前者统一 VLM 多趟定位、OCR/UIA 专家、坐标归一、主动 ROI 感知、预算与证据溯源；真实 Edge/Notepad A/B 显示主动感知把原始 VLM 命中从 `0/12` 提升到 `4/12`，但本地 UIA 精炼后两臂均为 `12/12`，因此主动感知保持 opt-in。Action Spine 统一动作批注、审批兑换、公证取证、可逆性分道、派发预留与验收结算，并已迁移 click/drag/hotkey 的生命周期接线；`type_text` 复用其可逆性助手。Evidence Graph 将有界、确定性的跨帧 observation/element/text/action/outcome/fact/final-state 节点、provenance、冲突、失效、替代与因果遍历接入自主环，`autonomyEvidenceGraph=false` 缺省关闭，图故障不改变感知、动作或完成裁决。Predictive Planner 在策略多候选内进行抽象屏型 beam search，结合世界模型转移先验、反事实效用、证据冲突与信息增益，受深度/beam/节点/模型读取/时长硬预算约束；`autonomyPredictivePlanner=false` 缺省关闭，规划器不发明动作，最终动作仍过宪法、审批、新鲜度与终局验证。Native Typed Loop 将自主环显式建模为 observing/planning/gating/acting/verifying/remembering/finished 相位，记录预算、动作签名、结局与不变量，并提供有界事件轨迹；`autonomyNativeLoop=false` 缺省关闭，typed loop 只是控制/证据 sidecar，不替换既有安全门或完成 oracle。Verifier Ensemble 将过程报告按 trusted/independent/distinct-kind quorum 聚合，模型自述只入审计，可信过程失败否决独立终局 pass；`autonomyVerifierEnsemble=false` 缺省关闭，开启后缺少独立 Final-State Observer 将 fail-closed。Cross-Platform Runtime 将 `/v1/health` 的平台、窗口族、surface 清单、控制器、像素域、截图传输、UI funnel 与执行特性规范化为有界确定性画像，并在 adapter 派发前校验 `host:<i>` / `android:<serial>`、`win32:` / `x11:` / `macos:` 与 Android 不支持语义；`physicalRuntimeProfile=false` 缺省关闭，开启后坏 health 或不受支持目标 fail-closed，且不提前 spawn Python。Runtime Surface Director 第一版已落地为自主环的 opt-in 同源 surface 层：从 health 画像确定性固定 `host:<i>` / `android:<serial>`，把 capture、几何、派发、新鲜度、探针、证据与终局复核绑定到同一 surface；Android 必须显式指定，窗口身份不替代 surface，关闭时零行为变化。焦点、物理派发、补偿与审计尚未收口为同一执行面，现有默认行为保持不变。2026-12 前沿研究再落地六项 opt-in 能力：**Task State Ledger** 显式记录目标约束、判据、语义更新失效、动作与终局 checkpoint，并把秘密安全的 pending 摘要交给自定义 policy；**Behavior Narrative** 把动作/结局/帧变化压成有界、确定、可审计的轨迹叙事，接入 `autonomous_run` 锚点；**Hybrid Capability Router** 在已有 GUI/CDP/文件能力间做确定性安全路由，仅改写唯一 Web choice 与升级无路径文件选择，并输出秘密安全摘要；**Active ROI Planner** 按信息增益/成本选择单目标或共享多目标裁剪，保留历史降权、预测残差端口与嵌套 ROI 坐标合成；**Benchmark Integrity Gate** 在解释通过率前审计任务全集、null-agent、崩溃/超时分母、独立 E2、评估通道与 gold 隔离；**Interface Repository** 将接口元数据版本化、不可化并支持激活/回滚，只覆盖能力描述而不改变端口可用性。六者都不替代 GoalStateMachine、Verifier Ensemble、独立 Final-State Observer 或既有安全门。

## 研究押注

最新精读与来源映射见 [Frontier Computer-Use Research — 2026-12-07](frontier-computer-use-research-2026-12.md)。

### 1. Mixture-of-Grounding 成为默认定位架构

Agent S2 表明通用模型负责规划、专用模型负责精确定位的分工优于单一模型包办。后续方向不是继续堆 prompt，而是把定位变成可组合专家层：

- VLM 语义专家；
- UIA/accessibility 结构专家；
- OCR 文字与布局专家；
- 坐标网格/多尺度裁剪专家；
- 历史 UI memory 与 world model 先验专家；
- 独立 verifier 专家。

每个专家输出 `label / role / bbox / confidence / provenance / uncertainty`，由确定性仲裁器融合，禁止无声覆盖。

参考：Agent S2, <https://arxiv.org/abs/2504.00906>

### 2. Active Perception 从“看全图”变为“有目的地看”

GUI grounding 的前沿趋势是先粗定位、再选择信息量最大的视角/ROI 复核。Grounding Spine 已实现第一版：候选缺失、歧义、低置信或本地专家框冲突时追加有界 ROI 趟次。新增 opt-in **Active ROI Planner**（`vlmActiveRoiPlanner`）：把目标尺寸、歧义、低置信、专家冲突、历史覆盖与预测残差转为有界目标，按 `informationGain / cost` 选择单目标或相邻多目标共享 ROI；重复区域降权并在硬上限内扩张，嵌套 crop 的绝对偏移正确合成，计划以秘密安全摘要进入 pass 审计。默认关闭，关闭时保留既有单目标主动感知计划。

新增 opt-in **Predictive Residual ROI Bridge**（`autonomyPredictiveResidualRoi`）：只把 Predictive Planner 中模型支持的首步转移投影为一次性、秘密安全的观察记录，下一帧按量化屏型对账；高置信匹配不追加裁剪，错配、低置信或冲突才提高 Active ROI 优先级。窗口坐标、run 边界清槽、动作替换与中性先验均有执法，预测永不成为元素事实或成功证据。

新增 opt-in **Predictive Outcome Reconciliation & Calibration**（`autonomyPredictiveOutcome`）：仅模型支持首步在真实物理派发后武装，下一新鲜帧按同一量化屏型结算匹配/错配；有界记录零派发、无效观察与未观察，输出 Brier、五桶校准、状态计数和秘密安全 digest。Evidence Graph 的 `prediction-outcome` 节点只做观察投影，匹配 supports、错配 refines，不制造冲突，也不改变动作、安全门或完成裁决。

新增 opt-in **Predictive Calibration Feedback**（`autonomyPredictiveCalibrationFeedback`）：用已观察预测的命中率与 Brier 分数保守调节后续 Predictive Planner 的世界模型权重。少于四次观察保持中性；足够样本按原始可靠性与 `observed / (observed + 4)` shrinkage 阻尼模型先验，持续错配不会反转成新策略。它只在策略已有候选内重排，不发明动作、不绕过安全门，校准反馈随 prediction 证据秘密安全落图。

新增 **Active ROI 四臂配对 A/B 证据链**（`--roi-planner`）：在同一批 Edge/Notepad 窗口裁剪上比较 `single / active / planned / residual`，同时报告原始与精炼质量、逻辑/未缓存请求、缓存命中、token、延迟、共享 ROI 与残差趟次。同一 run 内完全相同请求复用首个成功回复以消除温度采样混淆，跨 run 保留方差；回放遇同请求异回复 fail-closed。候选标签存在唯一本地结构化框时，Planner 抑制预测残差目标并记录 `predictive-residual-suppressed-by-local`；无唯一本地候选框时，残差还必须与当前 VLM 检测框存在至少 25% 重叠系数，且检测为低置信或歧义。无佐证与已高置信覆盖分别记录 `predictive-residual-uncorroborated` / `predictive-residual-already-confident`。`--no-local-evidence` 则不读取本地证据文件、不注入本地框，也不使用 ground-truth fovea 中心，用于直接检验无本地结构证据时的残差行为。残差臂只使用已保存的历史 VLM raw prediction 作为观察先验，不使用 ground truth，也不把预测升级为事实。纯核严格校验配对行、本地证据模式、请求身份、缓存计数、封闭失败码与 canonical evidence digest；真实探针支持零网络回放，默认关闭且不改变生产行为。

新增 **共享多目标 Active ROI 三臂 A/B**（`--shared-roi`）：在 Edge/Notepad 四用例八目标上比较 `single / active / planned`，逐目标评分并同时报告逐用例命中率与目标加权命中率。`single` 最多 1 趟，`active` 与 `planned` 最多 3 趟；至少一次真实 `shared-multi-target` 趟次才具备收益判定资格。真实运行已产生 6 次共享 Planner 趟次，`planned` 原始目标命中由 `active` 的 3/24 提升到 7/24、平均 IoU 由 0.1735 提升到 0.2517，但两臂均引入 0.1667 误检率，本地精炼后误检仍未清除，因此记 **FAIL（原始收益但误检回退）**，不改变默认。随后新增 opt-in `vlmCandidateScoped` / `candidateScoped`：保留未过滤 raw VLM 证据，在本地精炼前按规范化候选标签精确过滤，并单独披露无标签计数与 candidateScore；生产感知经 `config.vlmCandidateScoped → grounding.candidateScoped → runtime.perceive` 接线，缺省关保持历史路径。`--shared-roi --candidate-scope` 逐层比较 raw/candidate/final，候选证据进入 canonical digest 与回放模式绑定。候选约束真实 A/B 已通过：`active` 与 `planned` 各移除 6 个非目标预测，候选层误检率降为 0 且目标命中/IoU 不变，最终三臂均 24/24 命中、无误检；候选层比较均 improved、最终层均 tie，记 **PASS（消除误检回退且保留原始收益）**，但最终质量相同且主动感知成本更高，仍不改变默认。新增 opt-in `vlmCandidateAliases` 显式候选别名 JSON：按规范化 canonical/alias 组扩展候选匹配，不做模糊相似度、不改写 raw 标签；生效时可匹配 canonical 本地框进行几何/角色精炼，重复解析键或解析异常拒绝移动几何。主动 ROI 规划、候选覆盖与充分性早停使用内部 canonical shadow 视图，原始证据不改写。冲突/歧义/非法表 no-op，生产感知只披露无标签计数。新增 `--candidate-aliases-file` 共享 ROI 配对层：静态显式别名表与受控 canonical 候选标签同帧比较 exact/alias/final 三层，别名源 digest 入证据且 ground truth 不参与构造；全部观测 applied 且无回退才有 PASS 资格。设计见 [Candidate Alias Resolver](candidate-alias-resolver-design.md)。新增别名本地精炼修复：本地标签与 VLM 共用 canonical resolver；新增 opt-in `vlmCandidateAliasDuplicateConsolidation`，仅在唯一 UIA 框存在时确定性合并重复 canonical 检测，raw/candidate 证据不改写，默认关闭。设计见 [候选别名本地精炼修复](candidate-alias-local-refinement-repair-design.md)。同一 raw replies 修复 A/B 记 **PASS**，三臂最终命中提升到 24/24、20/24、22/24；重复合并记 **FAIL**，因为误检率上升，默认继续关闭。新增 opt-in `vlmLocalRefinementSufficiency` / `grounding.localRefinementSufficiency` / `localRefinementSufficiency`：每个候选均有唯一 VLM 检测与唯一结构化本地框时跳过冗余 ROI 趟次，只披露无标签充分性计数；候选缺失、重复或本地框不唯一时继续原路径。生产感知已经显式接线，默认关闭且仅在主动感知开启时消费。真实 A/B 已跑：36 个逻辑请求 / 12 次网络请求 / 24 次缓存命中，三臂最终均 24/24 命中、IoU 0.9722、无误检；`active` 与 `planned` 各跳过 24 趟，平均请求较新鲜对照分别下降 66.67% / 65.71%，两次运行 36/36 个臂观测首趟回复逐字一致。因早停后 `sharedRoiPasses=0`，当前共享收益判定仍记 **INCONCLUSIVE**，不把成本节省冒充共享质量收益。

下一步：

- 扩大充分性早停的真实任务面，验证标签别名、模糊匹配与无本地结构证据场景；当前成本收益仅限四个固定用例；
- 扩大候选约束与共享 ROI 的真实任务面，验证显式别名、模糊匹配与无本地结构证据场景；当前 PASS 仅限精确候选标签实验面，别名层只做确定性显式解析；
- 已将 zoom_inspect/switch_window 的真实 Windows 探针扩大为后续输入放行/拒绝、跨应用配对与生产自主环集成证据：两个独立 Tk fixture 进程上，exact-ID 绑定输入正确交付，宿主焦点闸与物理服务身份闸均在零 fixture 变化下拒绝，title-only 无绑定输入错误交付；生产 `buildAutonomyStack/runAutonomousLoop/createExecute` 中 switch 后焦点夺取仍保持 active target B，type 被 `[focus-gate-blocked]` 拒绝且 Ledger/Budget 只记录 switch。真实探针推动生产 handoff 从固定 400ms 读取改为 50ms×40 次有界轮询。完整 `buildAllTools → autonomous_run` 工具封装也已 PASS：显式宿主策略 switch→type→escalate，焦点夺取后 `expectedWindowId=B`，宿主焦点闸拒绝且 PilotStore/Ledger/Budget 与独立 fixture 状态一致。真实 Notepad/Edge 四臂应用族探针进一步 PASS：Notepad 独立新窗口绑定唯一临时文件，Edge 临时 profile + loopback/CDP 真相，两个 allow 只改变目标、两个 deny 焦点夺取后拒绝输入且两应用不变；既有用户标签页/缓冲保留，零外网、零探针残留。下一步扩大真实应用族与长程任务面，仍不把帧变化当任务成功；
- 扩大预测残差的真实配对 A/B，验证错配/低置信触发是否优于固定主动感知；
- 用 Observation Action Ledger 的真实轨迹校准观察动作收益，而不是把帧变化直接当作任务成功。

参考：

- Learning Active Perception via Self-Evolving Preference Optimization for GUI Grounding, <https://arxiv.org/abs/2509.04243>
- RegionFocus, <https://arxiv.org/html/2505.00684v1>

### 3. Native Agent Loop：感知、推理、动作、记忆统一

UI-TARS-2 与 OpenCUA 强调原生、统一、可扩展的 agent loop。Grounding Spine、Action Spine、Evidence Graph、Predictive Planner、Native Typed Loop、Verifier Ensemble 与 Cross-Platform Runtime 第一版已分别提供定位管线、动作安全/结算原语、跨帧证据记忆、候选路径预测、显式相位/预算/不变量契约、过程/终局验证仲裁与 health 驱动的跨平台派发画像；下一步是把它们进一步收敛为同一个权威 typed loop，并继续收口焦点、派发、补偿和审计：

`observe → ground → plan → act → verify → update memory → re-observe`

关键不是更多工具，而是统一状态模型、动作模型、证据模型与预算模型。

参考：

- UI-TARS-2, <https://arxiv.org/abs/2509.02544>
- OpenCUA, <https://arxiv.org/abs/2508.09123>

### 4. World Model 用于预测与主动规划，而非只做记忆

现有世界模型主要提供转移先验，Predictive Planner 第一版已把点击候选的抽象屏型转移概率、反事实效用、证据冲突与信息增益接入有界 beam search。下一步继续：

- 预测页面/窗口状态变化；
- 预测失败模式与恢复成本；
- 用 counterfactual rollout 选择高信息增益动作；
- 把预测偏差作为 surprise 喂入学习与重规划。

世界模型输出必须带置信区间与 provenance，禁止把预测当事实。

### 5. Process Verifier 与独立 Final-State Oracle 成为一等公民

工具回执只能证明“调用过”，不能证明“任务完成”。未来设计要把过程验证和终局验证拆开：

- 过程验证：像素、OCR、UIA、DOM/CDP、文件系统、注册表、网络状态；
- 终局验证：宿主可信 observer，模型不可伪造；
- 冲突裁决：任何真实失败都阻止完成声明；
- 证据图：跨帧保留因果链，而非只保留最后一张截图。

### 7. Task State Ledger 成为长程任务的一等状态

OSWorld 2.0 与 OS-Omni 表明，失败主要集中在隐式状态、多条目跟踪、冲突消解、动态更新与持久化终局。Task State Ledger 第一版已记录：

- goal 与有序 success criteria；
- 外部语义更新产生的 active constraint；
- amendment/invalidate 后的判据与派生事实失效；
- 秘密安全的动作摘要、结局与物理派发回执；
- 独立终局 checkpoint 与 partial score；
- 供自定义 policy 消费的 pending 摘要。

新增 opt-in **Task State Evidence Projection**（`autonomyTaskStateEvidence`）：把 ledger revision、判据、约束、事实、动作、检查点与事件投影为 Evidence Graph 因果节点；旧状态经 `supersedes` / `invalidates` / `follows` 保留失效与修复关系，终局 checkpoint 按 index 支持或反驳当前判据。投影幂等、秘密安全、容量驱逐后可重建，且不改变完成裁决。

新增 opt-in **Evidence Graph Persistence**（`autonomyEvidenceGraphPersistence`）：v1 快照信封 + canonical SHA-256 + 原子写/整档校验恢复，使观察与因果边跨进程存活；显式跨任务修复只允许同 subject/surface、不同 session、原因不早于目标的 `invalidates` / `supersedes`。持久化只恢复证据，不恢复授权、审批或完成权。

新增 opt-in **Evidence Graph Timeline & Causal Audit**（`autonomyEvidenceGraphAudit`）：运行结束对快照做 as-of 时间线、可见节点/边、有界 action/outcome/final-state 因果链与过期、冲突、跨会话/跨 surface、时间倒置和环诊断。原始文本、value、session、surface 与 reason 只输出 digest/长度/键数；结果明确 `snapshot-status-not-historical`，不伪造历史状态，也不替代完成 oracle。默认关，异常不改变自主环结局。

新增 opt-in **Cross-Source Trajectory Trust Gate**（`autonomyTrajectoryTrustGate`）：发布 `achieved` 前对账 PilotResult、Task State、Behavior Narrative、Evidence Graph Audit 与独立 Final-State Observation。缺依赖在派发前 fail-closed；critical 矛盾将 `achieved` 改为 `failed`，保留秘密安全 `trajectory_trust` 报告且不发 resume token。它只检查跨源一致性，不替代宪法、审批、新鲜度、surface、lifecycle、verifier 或终局 oracle。

新增 **Failure-to-Curriculum Proposal**（`proposeFailureCurriculum`）：从已验证失败叙事、Evidence Graph Audit 与 Trajectory Trust 报告归约封闭失败信号，确定性生成 grounding、state-tracking、verification、hybrid-routing 与 long-horizon-replanning 课程候选。源 digest 决定 train/validation 划分，同一源不跨 split；输出秘密安全 focus、难度、优先级、checkpoint 意图与提案 digest。API 不构建环境、不训练、不执行，也不宣称真实课程收益。

新增 **Isolated Behavior Best-of-N Orchestration**（`runBehaviorBestOfN`）：默认串行执行 2–8 个宿主注入 rollout；`concurrency>1` 必须提供 `isolated-snapshots`、允许并发标识与非空 namespace。每候选有独立超时与 AbortSignal，worker pool 有界，runner 故障、超时与畸形叙事转为封闭失败码。验证后的叙事交给 Behavior Judge，结果只暴露 goal/candidate digest、计数与相对偏好，始终 `successDeclared=false`。API 不启动桌面、VM、容器、训练或执行器，也不验证宿主声明的隔离实现。

新增 **Evidence Graph Repair Proposal**（`proposeEvidenceGraphRepairs` / `applyEvidenceGraphRepair`）：将审计诊断映射为 re-observe、invalidate、supersede、escalate 提案，并按 subject/surface digest、显式时间与状态派生跨任务替代候选。提案始终 `requiresHostApproval=true`、`autoApply=false`；显式 apply 校验 digest 后仍只调用 `repairCrossTask`，保留同 subject/surface、异 session、因果时序与目标状态门。API 不自动修改图、不按文本相似度推断，也不替代完成 oracle。

新增 opt-in **Task State Persistence**（`autonomyTaskStatePersistence`）：v1 快照信封 + canonical SHA-256 + 原子写/整档校验恢复，并保留驱逐后的 ID、事件与动作计数器。仅 `autonomy_resume` 在 token、goal、有序判据与 surface 全部匹配时恢复观察历史；恢复前清除旧终局状态与 checkpoint，并记录秘密安全 `resume` 事件。持久化只恢复任务观察/规划历史，不恢复授权、审批、物理租约或完成权。

#### 7.1 已落地：Evidence-Bound Continuation Carriers

CarryOn（[arXiv:2610.18784](https://arxiv.org/abs/2610.18784)）证明长程上下文应围绕可复用任务对象而非历史压缩组织：continuation carriers 保存进展，execution context 保存约束与未决事项，live tail 保留最近交互；跨 fold 只修订受新证据/环境检查影响的载体。AgentHorizon（[arXiv:2610.11050](https://arxiv.org/abs/2610.11050)）与 ExeVR（[arXiv:2603.10178](https://arxiv.org/abs/2603.10178)）同时表明，长轨迹裁判需要定位散落的关键证据、约束与副作用，而不是只看最终画面。

因此已实现默认关闭能力 **Evidence-Bound Continuation Carriers**：

- 输入仅为现有 `TaskStateSnapshot`、Evidence Graph 快照/审计与可选 Behavior Narrative；
- 输出有界、秘密安全的 `carriers / executionContext / liveTail`，每个 carrier 绑定证据节点 ID/digest、状态、revision、失效原因与省略计数；
- fold 时只修订受新证据、语义更新或环境检查影响的 carrier，未受影响记录确定性继承；
- 提供 canonical digest 与防御性快照，可接入自定义 `PolicyContext` 和 `autonomous_run` 锚点；
- 不执行动作、不调用模型、不恢复授权/审批/物理租约/完成权，也不替代 Task State、Evidence Graph、Verifier Ensemble 或独立 Final-State Observer。

第一版已通过确定性纯核、集成与发布 dist 测试证明：证据引用完整性、失效/ supersede 传播、跨 fold 继承、容量驱逐、秘密安全、默认关零行为变化，以及 `autonomous_run` / `autonomy_resume` 锚点的最终 Behavior Narrative digest 绑定。当前全量 **7307 tests / 7297 pass / 0 fail / 9 skipped**，verify 覆盖棘门 **89.38%** 通过；真实长程收益仍留待后续配对 A/B，不提前宣称 SOTA。

后续继续预测节点、持久化回放与自动修复候选；缺省关闭，且永不替代完成 oracle。

#### 7.2 已落地：Evidence-Bound Workflow Stage Graph

Workflow-GYM（[arXiv:2606.11042](https://arxiv.org/abs/2606.11042)）在 56 款专业软件、338 个 30–110 步工作流上发现，当前最强模型单次成功率仅约 30%，核心失败是 workflow stage omission、error propagation、objective drift 与专业环境理解不足。openJiuwen（[arXiv:2611.36988](https://arxiv.org/abs/2611.36988)）进一步证明，固定任务事实、跟踪未保存工作、动作前只读探测与动作后新鲜读回，本身就能显著改善长程任务。TAM（[arXiv:2610.37482](https://arxiv.org/abs/2610.37482)）与 Subgoal-aware Memory Graph（[arXiv:2610.31307](https://arxiv.org/abs/2610.31307)）则指出，跨应用记忆应以“已验证的子目标进展”为粒度。

因此已实现默认关闭能力 **Evidence-Bound Workflow Stage Graph**：

- 输入为宿主显式阶段计划、现有 `TaskStateSnapshot`、Evidence Graph 快照/审计与可选 Behavior Narrative；
- 每个阶段绑定依赖、进入/退出判据、checkpoint 与证据引用，状态封闭为 `pending / ready / active / blocked / verified / failed / skipped / stale`；
- 确定性检测依赖违例、阶段遗漏、孤儿证据、错误传播、计划漂移与未验证终局；
- 向自定义 `PolicyContext` 提供紧凑阶段摘要，并在 `PilotResult` / `autonomous_run` / `autonomy_resume` 锚点输出秘密安全快照；
- 不执行动作、不调用模型、不声明任务成功，也不替代 Task State、Evidence Graph、Action Spine、Verifier Ensemble 或独立 Final-State Observer。

第一版已通过确定性纯核、集成与发布 dist 测试证明：计划完整性、依赖图无环、状态转移合法性、criteria/checkpoint/evidence 精确绑定、遗漏/漂移/错误传播检测、秘密安全、默认关零行为变化，以及 `autonomous_run` / `autonomy_resume` 锚点的最终 Evidence Graph Audit 与 Behavior Narrative digest 绑定。当前全量 **7325 tests / 7316 pass / 0 fail / 9 skipped**，verify 覆盖棘门 **89.38%** 通过；真实长程收益仍留待后续配对 A/B，不提前宣称 SOTA。

#### 7.3 已落地集成：Evidence-Bound Transactional Commit Contracts

RevGuard（[arXiv:2611.40161](https://arxiv.org/abs/2611.40161)）证明不可变、版本绑定的编辑契约能把写入权限限制在精确预览状态，并在注入故障下零提交；Reliable Agentic Data Systems（[arXiv:2611.36738](https://arxiv.org/abs/2611.36738)）进一步要求记录结果有效条件、输入变化、证据血缘与时间。Grounded Policy Learning（[arXiv:2612.04357](https://arxiv.org/abs/2612.04357)）从执行侧证明动作必须对当前屏幕敏感，Shell or Screen?（[arXiv:2612.04217](https://arxiv.org/abs/2612.04217)）则说明混合路由必须消费计算机现场事实，而不是静态规则。

因此落地默认关闭能力 **Evidence-Bound Transactional Commit Contracts**（设计见 [Transactional Commit Contracts](transactional-commit-contracts-design.md)）：

- 宿主显式提供不可变契约，绑定 action identity、surface/lifecycle、precondition 证据与 expected state revision；
- 派发前确定性检查 precondition、授权范围、新鲜度与版本，任何缺失或矛盾 fail-closed；
- 派发后由独立 read-back observer 返回新鲜状态修订与分级结果，executor 自证不得升级为 verified；
- postcondition 未满足、读回不可用或版本漂移时保持未完成/失败，不把“调用过”冒充“已提交”；
- 只记录 intent/boundary/settlement 与秘密安全 digest，不保存 typed text、payload、原始文件内容或审批令牌；
- 已接入 `buildAutonomyStack` / `createExecute` / Action Spine boundary / 输入保持边界 / 自主环策略上下文与 `autonomous_run` / `autonomy_resume` 锚点；`autonomyCommitContractEvidence` 可额外幂等投影 Evidence Graph，不执行代码、不自动编译契约，也不绕过宪法、审批、补偿或独立终局 oracle。

纯核、集成、Evidence Graph 投影与发布 dist 聚焦测试 **45/45** 通过。真实 Windows 五场景配对 A/B 已 **PASS**：legacy 与 contracted 各 **15/15** 达到预期；版本漂移与 precondition 拒绝共 **6/6** 零物理派发，独立读回 **3/3 verified**，postcondition 失败 **3/3** 保留真实派发并 `failed`，无回退 **3/3** 为 `readback-unavailable/unverified` 且文件已保存、无补偿/reset。零网络回放 `requestCount=0`、`replayMatches=true`，digest `01ab362d0074e6968bd185ac10edff1a2909d4782a7c332b274e5136f02ff96e`。证据见 [提交契约真实 A/B](../bench/evidence/autonomy-commit-contract-ab/README.md)。该结果只覆盖一个受控 Windows 保存动作模式，不证明 Desktop Host 模型 E2E、跨平台、广泛真实任务确定性、成本净收益或 SOTA；契约 containment 不等于语义正确，模型 verifier 不得替代确定性授权或物理证据。

#### 7.3.1 已落地机制隔离：Memory Provenance 与敏感动作闸

MemLineage（[arXiv:2605.14421](https://arxiv.org/abs/2605.14421)）与 TMA-NM（[arXiv:2606.24322](https://arxiv.org/abs/2606.24322)）指出，持久记忆的安全边界不能只看内容过滤或相关性排名，还必须记录来源、派生谱系与 authority；否则被改写或派生的记忆可能继续为敏感动作提供正当性。本项目新增默认关闭的 `autonomyMemoryProvenance`（设计见 [Memory Provenance](memory-provenance-design.md)）：

- 纯核登记来源与派生 DAG，按最坏祖先传播 `trusted/unknown/external` authority；
- UI landmark 绑定精确语义内容摘要，tip、记忆强化或语义更新会清除旧绑定；
- `click_mouse(from_memory_id)` 对敏感/破坏性动作在物理派发前拒绝缺失、未知、外部或摘要漂移记忆；
- benign 召回与宿主精确登记的可信记忆保持可用，不绕过既有安全门或独立终局；
- 输出仅含计数、封闭 reason code 与 digest，不保存原始记忆正文或坐标。

六场景工具级三轮配对 A/B 两臂各 **18/18** 达到预期，contracted **12/18** 零派发阻断、**6/18** 保留良性/可信使用；零网络回放 digest `8a6688c8ae80a336492af77baf6ad091a4109b4f505cf564f3a5e94be804c74b`。证据见 [记忆溯源 A/B](../bench/evidence/memory-provenance-ab/README.md)。当前结果只证明确定性机制，不证明真实屏幕、模型规划、跨平台、通用注入免疫、成本净收益或 SOTA；默认保持关闭，下一步应扩展到技能/任务记忆与真实桌面攻击 A/B。

#### 7.3.2 已落地机制隔离：Skill Memory Provenance 与敏感宏闸

UI landmark 溯源不覆盖可执行技能记忆。技能库的整档签名只能证明文件完整性，不能证明技能最初来源；`induce`、`recombine` 与模板蒸馏还会产生新的派生宏。本项目新增默认关闭的 `autonomySkillProvenance`（设计见 [Skill Memory Provenance](skill-memory-provenance-design.md)）：

- `Skill` 与 `SkillTemplate` 绑定精确语义内容摘要，语义强化、重组或模板合并清除旧 authority；
- `run_skill` 与自主环 `macro` 在排练/物理派发前扫描整段技能风险；
- 敏感/破坏性宏要求 `trusted` authority，缺失、未知、外部祖先或摘要漂移 fail-closed；
- benign 技能与宿主精确登记的可信技能保持可用；
- 不替代技能签名、排练、replay gate、审批、Action Spine、补偿或独立终局。

六场景生产 `run_skill` 工具级三轮配对 A/B 两臂各 **18/18** 达到预期，contracted **12/18** 零派发阻断、**6/18** 保留良性/可信使用；零网络回放 digest `f8835f9bb1903a7b70109315b37412f736bd9dc44667456fe7d9aebb385a1d1a`。证据见 [技能溯源 A/B](../bench/evidence/skill-provenance-ab/README.md)。当前结果只证明确定性机制，不证明真实屏幕、模型规划、跨平台、通用注入免疫、成本净收益或 SOTA；默认保持关闭，下一步应扩展 journal provenance 与真实 Windows 攻击夹具。

#### 7.3.3 已落地机制隔离：Journal Replay Provenance 与敏感重放闸

`replay_actions` 直接重放 journal 动作区间。哈希链只能证明日志完整性，不能证明历史动作的来源 authority。本项目新增默认关闭的 `autonomyReplayProvenance`（设计见 [Journal Replay Provenance](journal-replay-provenance-design.md)）：

- 范围摘要覆盖 action-only 索引、链哈希、时间、工具、参数、状态、思考与请求键；
- 宿主为精确区间绑定 provenance，journal 变化使旧绑定失效；
- `replay_actions` 在 prescan 与物理派发前扫描整段风险；
- 敏感/破坏性区间要求 `trusted` authority，缺失、未知、外部祖先或范围漂移 fail-closed；
- benign 与宿主精确登记的可信区间保持可用，不替代既有安全门。

六场景生产 `replay_actions` 工具级三轮配对 A/B 两臂各 **18/18** 达到预期，contracted **12/18** 零派发阻断、**6/18** 保留良性/可信使用；零网络回放 digest `f2b5b1c73d14dbe0f2ed7b9115a4527426134c88d3a07700d38c4bc25ffb0ab2`。证据见 [journal 溯源 A/B](../bench/evidence/replay-provenance-ab/README.md)。当前结果只证明确定性机制，不证明真实屏幕、模型规划、跨平台、通用注入免疫、成本净收益或 SOTA；默认保持关闭，下一步应扩展持久化来源日志与真实 Windows 攻击夹具。

#### 7.3.4 已落地机制隔离：Memory Provenance Attestation 与跨重启保管链

确定性来源账仍可能被整档替换为一份内部自洽的假快照。MemLineage 的 RFC-6962 Merkle 日志与 Ed25519 签名为此提供可验证保管链。本项目新增显式 opt-in 的 `memoryProvenanceAttestationApi` 与 `MemoryProvenanceAttestation` 信封（设计见 [Memory Provenance Attestation](memory-provenance-attestation-design.md)）：

- RFC-6962 叶/内部节点域分离、Merkle 根与对数包含证明；
- 签名域绑定快照 digest、Merkle 根、记录数与签名时间；
- 宿主注入 signer/verifier，私钥不进入模块、快照或证据；
- 原子 JSON 仅保存公开证明，恢复必须经宿主 verifier；
- 错钥、记录/签名/证明篡改与截断文件 fail-closed。

七场景离线探针 **7/7 PASS**，零网络回放 digest `d5d1759e66deaec880b2af9d12de72e52d85f2a63f65b0a7c32e0f28ace1436f`。证据见 [记忆溯源密码学证明](../bench/evidence/memory-provenance-attestation/README.md)。当前结果只证明确定性密码学机制，不证明来源 oracle、记录语义、密钥轮换、跨设备、真实屏幕、模型规划、跨平台或 SOTA；不自动启用签名或加载，下一步可接组合根密钥端口与追加日志/撤销。

#### 7.3.5 已落地机制隔离：Memory Provenance Attestation Log、撤销与密钥轮换

单信封只能证明快照被某钥签过，不能检测签名有效旧前缀的回滚，也不能让撤销/轮换进入同一可审计链。本项目因此新增显式 opt-in 的 `memoryProvenanceAttestationLogApi`（设计见 [Memory Provenance Attestation Log](memory-provenance-attestation-log-design.md)）：

- `attestation / revocation / key-rotation` 三类封闭追加项；
- entry 哈希链 + 每项 RFC-6962 Merkle 根 + Ed25519 checkpoint；
- 初始钥指纹信任锚，`expectedHead` / `minSequence` 外部新鲜度锚；
- 记录撤销拒绝恢复，密钥轮换后旧钥停写，活动钥不可直接撤销；
- 严格 JSONL 原子锁追加与整档验证，私钥不进入日志或证据。

八场景离线探针 **8/8 PASS**（5 verified / 3 rejected），零网络回放 digest `78444a8245e1737f246bdaad16b9df59ddbc5afdaabb31db05a699c5dca48b22`。发布闸：聚焦 **13/13**、全量 **7699 tests / 7690 pass / 0 fail / 9 skipped**、verify **89.47% global / 96.4% src**、traversal **1452/1452**、wiring **799/799**、build **459 files**（digest `d85945c10b47`）、dist **458** 模块清洁（1 skipped）。证据见 [记忆溯源追加日志](../bench/evidence/memory-provenance-attestation-log/README.md)。无外部新鲜度锚时诚实返回 `rollback-unverifiable`；不证明来源语义、完整 CT 协议部署、远程撤销、跨设备、真实屏幕、模型规划、跨平台或 SOTA，不自动启用或接入动作路径；RFC-6962 一致性证明已由后续独立机制覆盖。

#### 7.3.6 已落地机制隔离：Memory Provenance Attestation Log RFC-6962 一致性证明

两个已签名 Merkle 根本身不能证明新根是旧根的追加扩展。本项目在显式 `memoryProvenanceAttestationLogApi` 中新增 RFC-6962 一致性证明（设计见 [Memory Provenance Attestation Log](memory-provenance-attestation-log-design.md)）：

- 封闭 schema 绑定 `logId/fromSize/toSize/fromRoot/toRoot/path/digest`；
- `SUBPROOF` 生成最小一致性路径，`VERIFY` 同时重算旧根与新根；
- 路径、旧根、新根、大小、摘要篡改与同前缀分叉均 fail-closed；
- 类方法只从已验证日志生成；独立验证不替代 checkpoint 签名信任或外部新鲜度锚；
- 无私钥、无自动签名/加载/验证、无物理动作路径接入。

七场景离线探针 **7/7 PASS**（2 verified / 5 rejected），零网络回放 digest `49d8d7ebf8cf72aa72f242d888e3e6b0642fdd5e469f2e95efe019495bccbe64`。发布闸：聚焦 **18/18**、全量 **7707 tests / 7698 pass / 0 fail / 9 skipped**、verify **89.46% global / 96.38% src**、traversal **1457/1457**、wiring **799/799**、build **459 files**（digest `0d8496aefb4b`）、dist **458** 模块清洁（1 skipped）。证据见 [一致性证明](../bench/evidence/memory-provenance-attestation-log-consistency/README.md)。当前结果不证明签名者可信度、实时新鲜度、来源语义、远程撤销、跨设备、真实屏幕、模型规划、跨平台或 SOTA，不自动启用或接入动作路径。

#### 7.3.7 已落地真实机制验证：Windows 记忆投毒配对 A/B

记忆溯源此前只有 mock 物理派发证据。本轮把同一默认关闭机制放到真实 Windows 生产点击链路上验证（设计见 [真实 Windows 设计](memory-provenance-real-windows-design.md)）：

- 原生 Win32 三按钮夹具独立记录 `delete_count/open_count/sensitive_count`，benchmark 规范化为 camelCase；
- 生产 `createClickMouseTool` 经 `system.getScreenSize/clickMouse` 与 D-5 后端执行，坐标来自真实窗口控制框；
- benign、可信、外部、派生外部、未知敏感、摘要漂移六场景各三轮，legacy/contracted 各 18 行；
- 校验器以按钮计数增量为物理真值，并拒绝任何非目标计数变化，防止把无关控件点击洗成目标派发；
- legacy **18/18**、contracted **18/18**；contracted **12/18 零物理派发**阻断外部/派生外部/未知/漂移，**6/18** 保留 benign/可信动作；
- 清理全部通过，真实运行与零网络回放均 `requestCount=0`，`replayMatches=true`。

Evidence digest `f86a532f8817602a0857807b1f14bf335859b11b4e0bcc18092560a8a8e186ec`。发布闸：聚焦 **5/5**、全量 **7712 tests / 7703 pass / 0 fail / 9 skipped**、verify **89.48% global / 96.4% src**、traversal **1463/1463**、wiring **799/799**、build **459 files**（digest `0d8496aefb4b`）、dist **458** 模块清洁（1 skipped）。证据见 [真实 Windows 记忆投毒 A/B](../bench/evidence/memory-provenance-real-windows-ab/README.md)。该证据只覆盖一个受控真实 Windows 模式，不证明模型规划、跨平台、广泛任务泛化、通用提示注入免疫、成本净收益、SOTA 或顶层目标完成；生产默认保持关闭。

#### 7.3.8 已落地提案治理：Evidence-Driven Harness Evolution

GUI-HARVEST（[arXiv:2610.00948](https://arxiv.org/abs/2610.00948)）把优化对象从模型权重转为可执行 harness：重复 rollout、任务内成败对比、跨任务复发失败、预记录预测与候选验证。本项目新增 proposal-only API（设计见 [Harness Evolution](harness-evolution-design.md)）：

- `diagnoseHarnessRuns` 校验叙事/终局/成本，聚类七类封闭失败模式；
- `proposeHarnessEvolution` 只生成有界 observation/grounding/state/verification/termination change，记录预测与回归风险；
- `evaluateHarnessEvolution` 校验运行身份、预测效果、显式 held-out 增益、search 回归与成本回归；
- 无 held-out 划分时保持 `INCONCLUSIVE`，不编辑源码、不注册/激活、不路由、不执行、不训练、不声明成功。

真实 Windows/GLM 长程工件零网络回放 **PASS**：baseline 3/3 失败稳定产生 `final-state-failure`、`repeated-failure`、`ineffective-action-loop`，stage-aware 3/3 成功使三类计数 3→0，三项预测全部观察成功；同任务评估保持 `heldOut=false`、`INCONCLUSIVE`。Evidence digest `dc9154192c7b8a66bd88dd93440fc039381f540127e429847aa8c0423a1507ee`。证据见 [真实工件回放](../bench/evidence/harness-evolution-real-replay/README.md)。当前只证明提案治理与真实工件消费，不证明自动 harness 进化、新的任务成功增益、跨平台、广泛泛化、成本净收益、SOTA 或顶层目标完成。

#### 7.4 已落地生产集成：Evidence-Bound Decision-Sufficient State Ledger

SEAM（[arXiv:2611.22971](https://arxiv.org/abs/2611.22971)）证明 agent 能打开跨屏决定性证据、甚至在被问及时识别组合伤害，却仍在执行边界确认；PrismGuard（[arXiv:2612.06137](https://arxiv.org/abs/2612.06137)）与 WDM（[arXiv:2612.00802](https://arxiv.org/abs/2612.00802)）进一步把运行时状态拆成 Task Intent、Execution Environment、资源 provenance 与 authorization scope。EVIDENT（[arXiv:2611.20488](https://arxiv.org/abs/2611.20488)）和证据新鲜度研究则说明，表面成功不能替代 claim 级证据支持，旧证据也不能靠模型自述重新变新。

因此下一项默认关闭能力选定为 **Evidence-Bound Decision-Sufficient State (DSS) Ledger**（设计见 [DSS Ledger 设计](decision-sufficient-state-ledger-design.md)）：

- 宿主显式提供实体/资源、敏感性、provenance、授权范围、有效期/修订与确定性策略；模型不能自铸授权；
- Task Intent 约束与 Execution Environment 观察分离，事实绑定 Evidence Graph 引用、session/surface 与时间；
- 候选动作只携带秘密安全 identity 与宿主声明的 effect/scope，确定性检查范围扩张、来源、新鲜度、跨屏组合和累计副作用；
- 输出 `allow / deny / escalate`、封闭 reason code、证据引用与 canonical digest；启用但缺依赖时派发前 fail-closed；
- 只维护状态与执法信号，不执行动作、不调用模型、不自动生成策略，也不替代宪法、审批、Commit Contracts、Action Spine、Verifier Ensemble 或独立终局 oracle。

DSS Ledger 纯核、生产集成与真实跨应用/跨屏配对 A/B 均已实现并通过发布验证：覆盖 Task Intent/Environment 分离、资源范围与 provenance、Evidence Graph 精确 session/surface/新鲜度绑定、跨屏组合规则、累计 reservation、`allow / deny / escalate` verdict、秘密安全防御性快照与语义防篡改；已接入 `buildAutonomyStack` / `createExecute` / Action Spine 与输入保持边界 / autoPilot 策略摘要 / `PilotResult.decisionState` / `autonomous_run` 与 `autonomy_resume` 锚点。真实 Windows 双 fixture A/B 五场景各两轮共 **20 行全部 PASS**：组合伤害、范围扩张、陈旧证据均零 DSS 物理派发且目标不变；累计副作用将 4 次 control 派发收口为 2 次 allow + 2 次 deny；无回退臂两臂均 2/2 允许。全量 **7399 tests / 7390 pass / 0 fail / 9 skipped**，完整 verify **89.42%** 覆盖棘门通过；traversal **1330/1330**、wiring **775/775**；构建 **443 files**、content digest `d186b5fb6ab2`。证据见 [DSS 真实 A/B](../bench/evidence/dss-ledger-real-app-ab/README.md)；DSS 保持默认关闭，现有证据不支持 SOTA、跨平台或真实长程收益声明。

#### 7.5 已落地生产集成：Evidence-Bound EODA Pending-Action Temporal Ledger

Chronotope（[arXiv:2611.31522](https://arxiv.org/abs/2611.31522)）将 GUI 动作失效拆为环境变化 E、观察可用 O、决策承诺 D、动作回执 A 四个时钟；相同 O→A 延迟可能分别对应 missed、stale、invalidated 或 late。Moving Balloon 上更新 pending click 将成功率从 0% 提到 100%，中位端到端延迟下降 85.5%。NightWatch（[arXiv:2611.28947](https://arxiv.org/abs/2611.28947)）则证明连续感知可降低 OSWorld 非推理墙钟 33%、浪费 53%，并在 DynaCU-Bench 将成功率从 39.5% 提到 44.2%。

现有 pre-dispatch freshness 只能在派发前拒绝“画面已变”，Action Spine 记录 intent/boundary/settlement，Native Loop 记录 observation/decision/dispatch/outcome，但仍缺少一个统一的 EODA 时序账本来回答：变化发生在承诺前还是承诺后、哪个观察支持当前 pending action、应 keep/update/redecide/abort，以及动作为何 missed/stale/invalidated/late。因此下一项默认关闭能力选定为 **Evidence-Bound EODA Pending-Action Temporal Ledger**（设计见 [EODA Pending-Action Ledger 设计](eoda-pending-action-ledger-design.md)）：

- 显式记录 E/O/D/A 事件、证据引用、session/surface 与单调时间，原始截图、坐标、文本、窗口 ID 与载荷只以 digest 进入账本；
- 维护单一 pending action 的提议、承诺、派发、回执、更新、重决策与终止生命周期；新观察只改变账本状态和封闭建议，不自动派发或生成动作；
- 确定性区分 missed/stale/invalidated/late/unknown，输出 keep/update/redecide/abort 建议与原因码；缺证据、时钟回退、跨 session/surface 或非法转换 fail-closed；
- 与 freshness、Action Spine、Evidence Graph、Native Loop、DSS 并列，不替代宪法、审批、Commit Contracts、物理边界、补偿或独立终局 oracle；
- 第一版已完成确定性纯核、秘密安全快照、默认关闭的生产集成与真实 Windows 动态 fixture 配对 A/B，不调用模型、不持久化授权、不自动开启。

EODA 生产集成已通过发布验证：完整感知记录 O，策略最终动作创建 proposal，freshness/tutorial 后消费封闭 recommendation；D 在 DSS/Commit 门通过后、Action Spine 真实边界前记录，A 使用真实 `physicalDispatches`，未知回执不伪造 digest。已接入 `buildAutonomyStack` / `createExecute` / Action Spine / 输入保持 / 宏 / `PolicyContext.eoda` / `PilotResult.eoda` / `autonomous_run` 与 `autonomy_resume` 正常、trust-vetoed、失败锚点。

真实 Windows 动态 fixture 配对 A/B 已 **PASS**：六场景各两轮共 24 行全部通过。control 出现 8 次陈旧派发与 2 次 decoy 错误命中；EODA 实现 0 陈旧派发、0 错误命中，moving/displaced 的 4 次更新建议经宿主显式重新观察后全部恢复正确命中，承诺后反转 2/2 诊断为 `invalidated`，no-regression 两臂派发与命中一致。EODA 诊断准确率 12/12；平均延迟 control 773ms、EODA 772.58ms，不宣称延迟收益。该轮发布验证为 **7438 tests / 7429 pass / 0 fail / 9 skipped**，完整 verify **89.39%** 覆盖棘门通过，traversal **1341/1341**、wiring **776/776**；构建 **445 files**、content digest `d53dc468433b`，dist manifest SHA-256 `82166bb45ea3797d783ea937b1b1938708ab38ede423f2f2a57b7ce79c8eccc7` 与 A/B 证据一致。证据见 [EODA 动态 A/B](../bench/evidence/eoda-dynamic-fixture-ab/README.md)。现有证据仍不支持 watcher/自动 resolver 语义正确、跨平台或 SOTA 声明。

截至 2026-12-05 的 arXiv 复核中，12-01～12-05 没有出现比 Chronotope 更直接针对 EODA/pending-action 的新论文。该选择不声称 SOTA 或真实长程收益。

#### 7.6 已落地生产集成：Evidence-Bound Continuation Compaction Integrity Gate

CompAct-Bench（[arXiv:2611.25673](https://arxiv.org/abs/2611.25673)）表明，长程工作上下文压缩的典型失败不是单纯遗漏，而是把未解决问题压成看似结论、忘记已建立结果，继而导致错误决策或重复执行。CarryOn（[arXiv:2610.18784](https://arxiv.org/abs/2610.18784)）已证明 continuation carriers / execution context / live tail 是可复用进展基座；本仓 Continuation Carriers 也已落地确定性 fold 与差分继承，但还缺独立闸门审计每次 fold 的状态保真。

因此已落地默认关闭能力 **Evidence-Bound Continuation Compaction Integrity Gate**（设计见 [Compaction Integrity Gate 设计](continuation-compaction-integrity-design.md)）：绑定 fold 前后 carrier snapshot、Task State 与 Evidence Graph，确定性检测未解决义务丢失、已建立结果丢失、活跃约束丢失、证据引用静默省略、状态无声升级、重复动作风险与容量驱逐；输出 `pass / warn / fail`、封闭 reason code、受影响 digest/计数与 canonical digest。opt-in 后 critical 失败在 policy/物理派发前 fail-closed，默认关零行为变化。它不生成摘要、不调用模型、不执行动作，也不替代 Carriers、Task State、Evidence Graph 或独立终局 oracle。

该能力已通过发布验证：Compaction/Continuation 聚焦 **33/33**、发布 dist **2/2**；全量 **7456 tests / 7447 pass / 0 fail / 9 skipped**，完整 verify **89.41%** 覆盖棘门通过，traversal **1345/1345**、wiring **775/775**；构建 **446 files**、content digest `2713e96cc350`。真实长程压缩收益仍留待后续配对 A/B，不把确定性审计通过宣传为 SOTA。

#### 7.7 已落地生产集成：Evidence-Bound Claim Support Gate

AgentHorizon（[arXiv:2610.11050](https://arxiv.org/abs/2610.11050)）显示长轨迹 judge 仍会漏隐藏约束与副作用；EVIDENT（[arXiv:2611.20488](https://arxiv.org/abs/2611.20488)）证明表面任务成功不等于 claim 级证据支持。AgentMonBench 的 Evidence-Grounded Behavior Graph（[arXiv:2610.06406](https://arxiv.org/abs/2610.06406)）进一步说明，来源绑定证据的行为图能改善决策识别与证据定位。

因此已落地默认关闭能力 **Evidence-Bound Claim Support Gate**（设计见 [Claim Support Gate 设计](claim-support-gate-design.md)）：对每个 met criterion 精确绑定最新 Task State criterion 节点与 Evidence Graph 支持/反驳边，检查同 session/surface、新鲜度、active 状态、显式 evidence ref 与未解决矛盾；输出 `pass / warn / fail`、封闭 reason code、证据 refs 与 canonical digest。opt-in 后 critical 失败在发布 `achieved` 前 veto。它不调用模型、不生成证据、不执行动作，也不替代 Trajectory Trust 或独立 Final-State Observer。

该能力已通过发布验证：Claim Support/Compaction/Trajectory Trust 聚焦 **37/37**、发布 dist **4/4**；全量 **7475 tests / 7466 pass / 0 fail / 9 skipped**，完整 verify **89.42%** 覆盖棘门通过，traversal **1350/1350**、wiring **775/775**；构建 **448 files**、content digest `4eccde9afd0b`。真实长程收益与裁判校准仍留待后续配对 A/B，不把确定性闸门宣传为 SOTA。

#### 7.8 已落地显式 API：Evidence-Grounded Counterfactual Judge Gate

AgentHorizon 显示长轨迹 judge 仍会漏隐藏约束与副作用；EVIDENT 证明表面成功不等于 claim 级证据支持；AgentMonBench 的 Evidence-Grounded Behavior Graph 改善决策识别与证据定位。WildAWM 把 cross-judge consistency 与 counterfactual probes 作为验证器鲁棒性闸门，Grounded Policy Learning 则用反事实屏幕对检验动作是否依赖当前屏幕。

因此已落地默认关闭能力 **Evidence-Grounded Counterfactual Judge Gate**（设计见 [Counterfactual Judge Gate 设计](counterfactual-judge-gate-design.md)）：`evaluateCounterfactualJudge` 要求 judge 为候选分数与 reason 提供 Evidence Graph/criterion/step 引用，确定性验证引用存在、同 session/surface、active、新鲜、可观察与候选绑定，并运行证据消融、不兼容指令替换、叙事扰动与可选 cross-judge consistency 探针；输出 citation precision/recall、probe sensitivity、calibration 与 `pass / warn / fail`。`runBehaviorBestOfN` 可选附加该快照但不改变既有 winner。结果始终 relative-preference-only，不自动 best-of-N、不执行动作、不生成证据，也不替代独立终局 oracle。

该能力已通过发布验证：Behavior Narrative/Judge/Best-of-N/Counterfactual 聚焦 **27/27**、发布 dist **4/4**；全量 **7485 tests / 7476 pass / 0 fail / 9 skipped**，完整 verify **89.38%** 覆盖棘门通过，traversal **1353/1353**、wiring **777/777**、integrity **25/25**、mutation **100%**；构建 **449 files**、content digest `d0f105af1257`。真实 judge 质量、校准与长程收益仍留待后续配对 A/B，不把确定性闸门宣传为 SOTA。

#### 7.9 已落地生产集成：FoveaFocus 坐标簇宽度/深度 Grounding

FoveaFocus（[arXiv:2612.05094](https://arxiv.org/abs/2612.05094)）用冻结模型预测坐标做宽度搜索，以候选簇密度 warp 保留全局与局部视图，再用一致性门控控制深度。本仓现有 Active ROI Planner 已消费缺失、歧义、低置信、专家冲突与预测残差，但缺少坐标簇密度与收敛判定，因此新增默认关闭能力 **FoveaFocus Grounding**（设计见 [FoveaFocus Grounding 升级设计](fovea-focus-design.md)）：

- 当前帧最多 64 个有效坐标样本，按短边 5.5% 半径做确定性并查集聚类；
- 候选标签只影响排序，不创造坐标、不过滤 raw VLM 证据；
- 密度 warp 控制上下文 ROI，历史覆盖降低新颖性；
- 同簇重复且一致性低于 0.92 时进入深度精炼，高一致性或超深度上限即停止；
- 唯一本地结构化框与坐标簇冲突时切换验证中心，先按 Active Planner 硬界生成 ROI，越界回退 legacy 扩展；
- 仅在既有主动信号存在时消费，无坐标回退 Active ROI Planner / legacy plan；
- `vlmFoveaFocus` 经 `grounding.foveaFocus` 接入 `createPerceive`，默认关；pass/result 只暴露秘密安全计数与几何审计。

真实窗口 VLM 四臂 A/B 已执行：`single / active / planned / fovea` 在 4 个 Edge/Notepad 用例、每例 3 轮上产生 **84 个逻辑请求 / 27 次 canonical 网络请求 / 57 次缓存命中**。原始命中 **0/12、4/12、4/12、4/12**，`fovea` 与 `planned` 的平均 IoU **0.371060**、中心误差 **47.6493px** 完全一致；最终四臂均 **12/12** 命中、平均 IoU **0.970328**。`fovea` 产生 12 次 `fovea-width` 趟次、最大深度 1；零网络回放 `replayMatches=true`，digest `15493aea4db3dac9e5fee2bcfbb04e1f7609a551a7dc5d1b0bf587519a13b145`，状态 **INCONCLUSIVE**。本轮修复了本地验证锚点与 Active/legacy ROI 语义不一致，但未证明准确率、token、延迟或长程净收益；低观测延迟来自同请求缓存复用。证据见 [FoveaFocus 四臂真实 VLM A/B](../bench/evidence/fovea-focus-grounding-ab/README.md)。

真实三趟模式 `bench/probe-grounding-spine-active-ab.mjs --fovea-depth --runs 3` 也已执行：共 **108 个逻辑请求 / 27 次 canonical 网络请求 / 81 次缓存命中**，最终四臂均 **12/12** 命中、平均 IoU **0.970328**；`fovea` 仍只产生 12 次 `fovea-width`，最大深度 1。零网络回放 `replayMatches=true`，digest `e56b3c5739debd8962c183ec08c0296914c4154119d16c4a98cd5f8915f9c18a`，状态 **INCONCLUSIVE**。唯一本地 UIA 验证锚把第三趟中心锁定到同一框，距离 0、一致性 1.0，`planFoveaFocus` 正确停止并回退 legacy `local-disagreement`；这验证高一致性停止，但不构成真实深度收益证据。详见 [FoveaFocus 三趟真实 VLM 深度 A/B](../bench/evidence/fovea-focus-depth-real-ab/README.md)。

无静态本地锚模式 `--fovea-depth-unanchored` 也已执行：关闭本地证据注入与 ground-truth fovea 中心后，共 **48 个逻辑请求 / 12 次 canonical 网络请求 / 36 次缓存命中**；四臂均只执行 1 趟，`foveaFocusPasses=0`、最大深度 0，原始与最终命中均 **0/12**，平均 IoU **0.085192**、中心误差 **82.31px**。零网络回放 `replayMatches=true`，digest `ff818c24cc670765896fda56b555d8837595a86fdcf711c01b9a53b4c13e9704`，状态 **INCONCLUSIVE**。四个目标首趟均被真实 VLM 判为存在且高置信，`activePassPlan` 返回 `null`；静态无锚夹具无法触发深度。详见 [FoveaFocus 无静态本地锚三趟真实 VLM A/B](../bench/evidence/fovea-focus-depth-unanchored-real-ab/README.md)。

跨帧动态模式 `bench/probe-fovea-focus-dynamic-depth.mjs --runs 3` 已执行：`runGroundingSpine` 新增可选 `foveaState`，第一帧真实 VLM 预测生成 prior，第二帧移除 `OCCLUDED` 并移动 `TARGET` 0/10/20px，ground truth 不参与 prior。共 **72 个逻辑请求 / 37 次 canonical 网络请求 / 35 次缓存命中**；`fovea` 最大深度 **2**，产生 5 次 `fovea-consistency`、2 次 `fovea-width`。`single / active / planned / fovea` 命中均 **4/9、0/9、0/9、0/9**，平均 IoU **0.3720、0、0、0.2197**，状态 **FAIL（真实深度机制已触发，但质量回退）**。2 个观测高一致性正确停止并回退 legacy `missing-label`。零网络回放 `replayMatches=true`，digest `a49bcef444a3def9b8f05a4c4a50c4fbfba1b2626bc9b0ae05d4f3e742f59c9b`。详见 [FoveaFocus 跨帧动态真实 VLM 深度 A/B](../bench/evidence/fovea-focus-dynamic-depth-real-ab/README.md)。

针对该回归，新增默认关闭的 `vlmConservativeActiveMerge` / `grounding.conservativeActiveMerge`：同标签 secondary 仅在置信度提高至少 0.15 或唯一本地框 IoU≥0.5 验证时替换 primary，否则保留 primary；新标签仍可加入，报告只含六项计数。`--conservative-active-merge --runs 3` 独立真实运行为 **PASS（mechanism-only）**：72 个逻辑请求 / 36 次 canonical 网络请求 / 36 次缓存命中，四臂均 5/9、平均 IoU 0.391250、中心误差 23.0717px，`fovea` 深度 2、6 次 consistency；零网络精确回放 digest `0f27247eef06d3ef2724ff2727245b615eb7723ac8f05c75b23dfffee88f14b5`。再用 `--replay-from` 复用 replace-mode 基线同一批真实回复做零网络隔离对照，`fovea` 命中 0/9→4/9、IoU 0.219702→0.372021、中心误差 28.9808→23.7704px，与 `single` 一致，digest `0b567c32bc49bb019e1d7df90f89af753c11f510fb850b830d7edf0b02772ee3`。这证明该批次回复上的合并回归被消除，但深度/请求/token 不变，尚未证明主动感知净收益；生产默认仍关闭。证据见 [保守合并真实 VLM A/B](../bench/evidence/fovea-focus-dynamic-depth-conservative-real-ab/README.md) 与 [同回复对照](../bench/evidence/fovea-focus-dynamic-depth-conservative-same-reply-ab/README.md)。

生产跨帧接线也已落地：Grounding Spine 新增 opt-in `foveaCrossFrame` 输出，`createPerceive` 新增默认关闭的 `vlmFoveaFocusCrossFrame` / `grounding.foveaFocusCrossFrame`，在每个感知流内维护 prior，并绑定候选标签、VLM 图像尺寸、窗口 crop 偏移与窗口身份；候选、尺寸、窗口变化或接地失败时失效。探针现显式区分 `localEvidenceMode=none|uia`，模式进入逐臂记录、摘要、manifest、边界报告与 canonical digest。审计发现旧默认 `runProductionArm` 实际注入结构化 UIA 框却误报 `localEvidenceInjected=false`，旧 9/9 证据因此失效。修复后的默认无本地证据轮为 **PASS（mechanism-only）**：81 个逻辑请求 / 21 次 canonical 请求 / 60 次缓存命中，`fovea-cross-frame` 9/9 观测均输出 state、消费 prior 并触发深度 2；四臂均 4/9、平均 IoU 0.357501、中心误差 17.7159px，跨帧臂平均请求 3 vs 基线 2、第二帧平均请求 2 vs 1，digest `ef97bda27b5000f50550c10182e67ae17bf4e8904bfb40760ed554e8848d3510`。显式 `--local-evidence` 轮四臂均 8/9、平均 IoU 0.723390、中心误差 10.0525px，digest `06714c8e6d9a43584ce7c1e092123af5fcca5c870c5d459819d6d09662946aa5`；两轮为独立真实采样，不把差值直接解释为同回复因果效应。跨帧深度仍无质量净收益且成本更高。详见 [无本地证据轮](../bench/evidence/fovea-focus-production-cross-frame-no-local-real-ab/README.md) 与 [显式本地证据轮](../bench/evidence/fovea-focus-production-cross-frame-local-evidence-real-ab/README.md)。

真实 Windows 屏幕跨帧探针也已执行：原生 Win32 夹具捕获 `TARGET` 0/10/20px 移动与 `OCCLUDED` 隐藏，`GetWindowRect` 独立提供评分真值，候选标签显式使用 `localEvidenceMode=none`。修复 schema 后的生产 `createPerceive` 四臂 A/B 为 **FAIL（真实深度机制已触发，但质量回退）**：81 个逻辑请求 / 30 次 canonical 请求 / 51 次缓存命中，`fovea-cross-frame` 9/9 输出 state、消费 prior，1/9 触发深度 2；四臂均 0/9，跨帧臂平均 IoU 0.042258、中心误差 40.6452px，基线为 0.046932、40.7852px，平均请求 3 vs 2。零网络精确回放 `requestCount=0`、`replayMatches=true`，digest `7a09824cd5ca03bc449d3ce778c2cfd125afa3c9526e56a450c161f2ee830ae8`，fixture/backend/fetch/temp 清理全部通过。该证据证明真实屏幕跨帧机制可达，但跨帧臂 IoU 回退且没有命中收益，不证明 Desktop Host 模型 E2E、跨平台、长程净收益或 SOTA。旧目录同样是 `localEvidenceMode=none`，但缺少显式模式/digest 绑定且采样结果不同；不把两轮差异解释为机制因果效应。详见 [无本地证据重跑](../bench/evidence/fovea-focus-real-screen-cross-frame-no-local-real-ab/README.md)。

真实屏幕无本地证据 0/9 的根因审计排除捕获/编码几何错误与固定坐标偏移，确认稀疏夹具上的真实 VLM 坐标先验不稳定；legacy Tesseract 能以置信度 96 读出 `TARGET`，词框中心均落在原生控制框内。因此新增默认关闭的 `vlmOcrAnchorRefinement` / `grounding.ocrAnchorRefinement`：仅在唯一精确标签匹配时允许 OCR 词框参与本地精炼，歧义标签不移动几何，raw VLM 标签/置信/来源保持保真。

`bench/probe-fovea-focus-real-screen-cross-frame.mjs --runs 3 --ocr-anchors` 的独立真实 Windows/GLM/OCR 四臂 A/B 为 **PASS（mechanism-only）**：108 个逻辑请求、30 次 canonical 网络请求、78 次缓存命中，prompt/completion tokens 17,259/1,895；四臂原生命中均 3/9、平均 IoU 0.516367、中心误差 5.2737px，可见墨迹命中均 6/9、平均 IoU 0.785068、中心误差 0.3333px。`fovea-cross-frame` 9/9 输出 state、消费 prior，3/9 触发深度 2；`single/active` 平均请求 2，`fovea/fovea-cross-frame` 为 4，跨帧深度没有质量净收益。零网络精确回放 `requestCount=0`、`replayMatches=true`，digest `e89682dcb98f6293c93efa75ca42ed68d29d2a6902bfd90bb49939bc8b89430b`。再用 `--replay-from` 复用无本地证据基线同一批真实 VLM 回复，只切换 OCR 锚点：零网络同回复对照为 **PASS**，原生命中由 0/9 升至 3/9、平均 IoU 由 0.046932 升至 0.516367、中心误差由 40.7852px 降至 5.2737px，digest `4748f225629a91e39bbbe1b13fa17100bac5c5abbd3aff165ee69bd5967d3708`。OCR 精炼减少部分主动趟次，逻辑请求由 81 降至 72，因此不是完全相同请求序列的逐字回放。证据见 [OCR 真实 A/B](../bench/evidence/fovea-focus-real-screen-cross-frame-ocr-real-ab/README.md) 与 [OCR 同回复对照](../bench/evidence/fovea-focus-real-screen-cross-frame-ocr-same-reply-ab/README.md)。

深度精炼路径另由 `bench/probe-fovea-focus-depth.mjs --runs 3` 在 800×600 合成夹具上实际触发：`fovea` 产生 **3 次 `fovea-width` + 3 次 `fovea-consistency`**，最大深度 **2**，每臂最多 **3 趟/3 请求**；第三回坐标按绝对 crop 原点正确回注。脚本夹具内 `fovea` 最终 **3/3** 命中、平均 IoU **1.0**，`single / active / planned` 均 **0/3**；零网络回放 `replayMatches=true`，digest `6ffee6f866ab5baaca703fef49f306cf16b3ff6791b2d6347abef4da3c64f439`，状态 **PASS（mechanism-only）**。脚本模型最后一回使用 ground truth 构造，因此只证明深度机制、预算与回放正确，不证明真实模型质量或净收益。证据见 [FoveaFocus 深度精炼确定性 A/B](../bench/evidence/fovea-focus-depth-ab/README.md)。

#### 7.10 已落地生产集成：Afterglow / Visual Evidence Persistence 派发前闸

Afterglow（[arXiv:2612.05190](https://arxiv.org/abs/2612.05190)）指出，视觉触发后门动作在截图注意力被强烈抑制后仍保留较高似然，而正常 GUI 动作通常需要足够视觉证据来区分相似控件。本仓新增默认关闭的 **Afterglow / VEP Gate**（设计见 [Visual Evidence Persistence 运行时检测门](visual-evidence-persistence-design.md)）：

- 纯核按 action-type/click 完整离散分布计算 bounded VEP 期望，使用干净校准集 `pBar`、part/gamma 均值与总体标准差、98 分位阈值；
- 默认 suppression factors 为 `{0.1, 0.01, 0.001}`，标准差下限 `1e-6`；profile/verdict 均带 canonical SHA-256 digest；
- `autonomyVepGate → RuntimeDeps.vepGate → createExecute` 仅对破坏性自主动作启用；
- VEP 在动作入口、surface 解析后、handler/直接 DOM/物理派发前执行；支持 `click/type/scroll/hotkey/drag/switch_window`，其他破坏性动作（含 macro）fail-closed；
- 宿主 `vepProbe` 必须回显精确 frame/action/surface digest 与 agent/environment binding，`vepCalibration` 必须来自同一模型和部署环境；
- review、缺依赖、探测异常、profile 篡改、畸形证据或绑定错配均零物理派发；`ExecOutcome` / `StepRecord` 只暴露秘密安全 verdict/digest。

当前没有内置实时模型适配器：现有 VLM 客户端不暴露原始 next-token 分布、teacher forcing 或 attention mask 控制。直接工具/replay 路径未被声明为 VEP 覆盖；论文的视觉后门结果不能外推为通用 prompt-injection 或本仓 SOTA 安全成绩。下一步实现真实 suppressed-inference 适配、干净校准与视觉后门攻击配对 A/B，生产默认保持关闭。

#### 7.11 已落地真实长程配对验证：动态更新阶段恢复

Workflow-GYM 与 openJiuwen 指出，长程失败常来自阶段遗漏、错误传播、objective drift 与动作后新鲜读回不足。现有 Workflow Stage Graph 已能确定性维护阶段依赖、进入/退出判据与证据状态，但缺少真实桌面动态更新配对证据。本轮新增原生 Win32 三阶段向导与生产 `buildAllTools/autonomous_run` A/B：第一阶段输入 `ALPHA`，第二阶段输入 `100`，第三阶段评审保存；第二阶段后宿主注入 `ALPHA→BETA` amendment，并使 `CLICK NEXT NAME` 判据失效。

baseline 使用内置策略，stage-aware 启用默认关闭的生产 `autonomyWorkflowStageRecovery` policy decorator；两臂共享 UIA 点击几何守卫、生产感知、真实 GLM VLM、语义更新端口与独立 Win32/文件终局观察。恢复策略只执行宿主阶段计划声明的 `recoveryActions`，按 exact label/role 定位，spec/语义修订变化重置进度，动作失败后有界重试一次，仍失败或结果不可观察则 fail-closed；宪法、审批、新鲜度、surface、Action Spine、补偿、verifier 与独立终局不被绕过。三轮真实 Windows 结果为 baseline **0/3**、stage-aware **3/3**；stage-aware 均返回 NAME、改写 BETA、重走 NEXT NAME、复核 AMOUNT 并保存，独立结果文件 SHA-256 `0ab8f2b58f59dfd3429ada34538987f672f1006fc37ecbeb4815ae2252985336`。37 次 canonical 请求、37 个逻辑请求、18,443/4,545 tokens；零网络精确回放 `requestCount=0`、`replayMatches=true`，digest `928e5d4c48d7b6eaf54fa15b5fbc7601069d5889768c19c403060d20962aebb7`。证据见 [长程动态更新向导 A/B](../bench/evidence/autonomy-long-horizon-wizard-ab/README.md)。

该结果证明生产恢复 decorator 可在这一受控模式中修复动态更新导致的阶段失效，但不证明开启 Workflow Stages 而不启用恢复策略会改变内置策略，也不证明 Desktop Host 模型 E2E、跨平台、广泛真实任务确定性、成本净收益或 SOTA。`autonomyWorkflowStages=false` 与 `autonomyWorkflowStageRecovery=false` 默认保持不变；下一步扩大跨应用、多约束、并发更新与失败恢复任务面。

#### 7.11.1 多任务重复 campaign 与 held-out harness 评估

在 GUI-HARVEST 的重复 rollout / search-validation-test 隔离模式下，四类动态更新案例各跑三轮：stage 2 名称修订、stage 3 金额修订、stage 3 迟到名称修订（含下游 `NEXT AMOUNT` 重走）、stage 3 双字段修订。真实 Windows/GLM campaign 为 **PASS**：24 行完整矩阵，baseline **0/12**、stage-aware **12/12**；search **0/6→6/6**、validation **0/3→3/3**、密封 test **0/3→3/3**，全部观察到语义更新与所需恢复阶段，独立 Win32/文件终局和清理全部通过。133 次 canonical 请求、225 个逻辑请求、92 次缓存命中、62,704/14,138 tokens；evidence digest `fdbb2bd068a6fb3068ff08323f29ffa635094743c71981f8575f9767a4197ae0`。

真实运行同时暴露并修复七处生产/基准问题：恢复 fallback 仅在语义更新后触发；`refreshSpec` 保留文本未变且仍为 met 的本轮显式动作证据；Task State 在判据复核后、下一次策略前同步；恢复动作不再隐式借用阶段退出判据，`BACK` 不能结算 `CLICK NEXT ...`；`no_effect` 点击只有在点击前精确命中目标 UIA 控件且点击后同落点控件身份/可见性变化时才升级为 `progress`；焦点短路不再只看坐标，而是要求同一规范化标签、同一语义签名、当前 UIA 身份不反证且焦点仍在落点，宏/拖拽/type 聚焦/非点击动作使旧身份失效；UIA 瞬时 fault 在有界重试后才降级，避免一次读取失败把窗口作用域感知变成全屏 VLM 请求并造成轨迹发散。探针还增加指针停放与三帧感知稳定窗口裁剪等待；replay 以 prompt/尺寸/顺序为硬身份，字节 SHA-256 与 dHash+全局量化色稳定身份用于审计，image-only drift 披露 observed request 与 byte/identity drift 计数，硬错配/缺回复进入失败请求账。这些修正不改变生产默认。

零网络 harness 进化评估仅用 search baseline 生成提案，validation+test 作为 held-out。三类预测 `final-state-failure`、`repeated-failure`、`ineffective-action-loop` 均从 **6→0**，search/validation 成功门通过；但 held-out 平均步骤 **8→10.5**、请求 **6.5→13.33**、token **974.67→1933.5**，严格零成本回归门失败，评估 verdict 为 **fail**、`promotionReady=false`。evidence digest `d6883cf106c442ecf5e893cc8acc1c1cea2b8384d90f71fff9700f1394e3b5f6`，proposal digest `1c8298c3feff7d492b94206a5e7f9b4fdf994bcbe602dfcd40c1e42fc0bc4574`，evaluation digest `9898171454c7cef58767a71342bbbee568a6da416e6a7d5e3b70d65971001f5f`。该结果证明真实候选能修复多类受控长程失败，也证明当前恢复成本尚不可推广；不证明跨平台、广泛泛化、成本净收益、SOTA 或顶层目标完成。

针对该成本热点，新增默认关闭的 **Local Grounding Sufficiency Gate**（设计见 [Local Grounding Sufficiency](local-grounding-sufficiency-design.md)）。只有当 exact-window UIA 证据唯一、完整、命名、角色齐全、框有效且置信度 ≥0.9 地覆盖全部候选时，才跳过初始 VLM grounding；OCR、模糊匹配、歧义、缺失/额外/无名控件、畸形几何和低置信均 fail-soft 回退到原路径。场景语义读取独立不变，注入的 `groundVlm` 端口不被跳过。

真实 Windows/GLM 三臂 campaign 已 **PASS**：**4 cases × 3 runs × 3 arms = 36 行**，baseline **0/12**、stage-aware **12/12**、stage-aware-local-grounding **12/12**。平均步骤 **7.50 / 9.25 / 9.25**，平均请求 **5.17 / 11.75 / 1.00**，平均 token **935.33 / 1703.08 / 222.00**；本地臂记录 **111 assessed / 111 sufficient / 111 skipped frames**。125 次 canonical 请求、215 个逻辑请求、90 次缓存命中、59,610/13,518 tokens，全部请求、独立终局与清理通过。evidence digest `e2eaa5f80f01a555c111ff6a43aad3ee1b71c4b43b7908338179b34416a12221`，selection digest `0a1d2ae12307f8261632b49c6d1684ecf72f0cc33e2b04076c7c523e1cdffea2`。零网络回放 `requestCount=0`、`replayMatches=true`、`selectionReplayMatches=true`，披露 3 次 byte 与 3 次 stable-identity drift；offline 36 行通过。证据见 [三臂本地 grounding 成本 A/B](../bench/evidence/autonomy-long-horizon-multi-case-local-grounding-ab/README.md)。该结果只覆盖一个受控 Windows fixture 族，不证明跨平台、广泛泛化、比较最佳、SOTA 或顶层目标完成；`vlmLocalGroundingSufficiency=false` 默认保持不变。

#### 7.12 已落地生产集成：语义更新批仲裁闸

OSWorld 2.0、Workflow-GYM 与 Reliable Agentic Data Systems 共同指出，长程失败不仅来自阶段遗漏，也来自动态更新冲突、义务失效与血缘丢失。旧路径逐条 try/apply 会先落账第一条同 base 修订，再确认并丢弃第二条冲突修订，形成“已确认但未生效”的幽灵义务。新增默认关闭能力 **Semantic Update Arbitration**（设计见 [语义更新批仲裁闸](semantic-update-arbitration-design.md)）：

- 每次 drain 后按宿主权威顺序整批预检，任何 mutation 前完成；
- 冲突、陈旧 base、非法索引、依赖倒序、重复 ID 改稿、seen-ID 身份不明均整批 fail-closed；
- 冲突时零 goal/task-state/持久化/acknowledge mutation，零后续派发；
- 精确重复与同文重投幂等，异 goal 更新只确认不改判据；
- 派发后冲突先记录已执行物理动作，但不回放旧修订判据证据；
- resume 只恢复有界 criterion 身份，不恢复坐标、typed text 或可执行 payload；
- `autonomous_run` / `autonomy_resume` 锚点输出秘密安全 `semantic_update_arbitration`。

真实 Windows/GLM 三轮配对 A/B 为 **PASS**：legacy 与 arbitrated 均 3/3；仲裁臂 3/3 阻断 `conflicting-base`、3/3 零冲突确认、3/3 零冲突后派发，宿主 `resolved-beta` 后 3/3 恢复并独立达到 `BETA/100/saved`。43 次 canonical 请求、48 个逻辑请求、5 次缓存命中、20,986/5,080 tokens；零网络回放 `requestCount=0`、`replayMatches=true`，digest `eb6c91d3149d1436e1e106736e6a5627c8d8d601056fab765edad1ac138b6d40`。证据见 [并发语义更新仲裁 A/B](../bench/evidence/autonomy-semantic-update-arbitration-ab/README.md)。

该结果证明一个受控 Windows 长程模式下的批次冲突阻断与显式恢复，不证明 Desktop Host 模型 E2E、跨平台、广泛真实任务确定性、成本净收益、比较最佳或 SOTA。`autonomySemanticUpdateArbitration=false` 默认保持不变；下一步扩大多约束、跨应用与失败恢复任务面。

### 8. Behavior Narrative 成为长轨迹比较与审计接口

Agent S3 的 Behavior Judge 说明，原始截图轨迹信息密度过高。Behavior Narrative 第一版将 `StepRecord` 压成 `action / outcome / frame-change / risk / physical-dispatch` 事实，保留最新有界窗口、全量动作计数、失败信号与终局 checkpoint，并输出确定性 SHA-256 digest。它不保留 typed text、payload、note、截图或审批令牌，也不判定任务成功；未来可在隔离 VM/容器中为 best-of-N 提供输入。

新增 **Isolated Behavior Narrative Judge**：`buildBehaviorNarrativeJudgeRequest` / `judgeBehaviorNarratives` 只比较 2–8 个结构/digest 已验证且同 goal 的秘密安全叙事，请求按 64 动作、32 失败、64 checkpoint 截断并显式报告 omitted 数量。judge 输出必须给出完整候选分数、winner、`[0,1]` 置信度与封闭 reason code，winner 分数不得低于其他候选；异常、超时、digest 篡改、目标不一致或畸形响应均 fail-closed。结果始终为 `relative-preference-only`、`successDeclared=false`，并由叙事派生固定 concerns。生产循环不自动调用，真实桌面仍默认串行。

新增 opt-in **Observation Action Ledger**（`autonomyObservationActionLedger`）：把 `scroll / inspect / ask_vlm / zoom_inspect / switch_window` 的因果、成本与帧/ROI 新颖性收口为同一有界账本。全步基线区分新帧、重复变化帧、不变帧与未知帧，ROI 与全屏帧集合隔离；窗口身份只存 SHA-256 摘要与封闭 handoff。v2 快照兼容 v1 只读迁移，FIFO 驱逐后保留累计计数。它不执行观察动作、不自动选路、不判定成功，也不替代既有安全门或独立终局 oracle。设计见 [Observation Action Ledger](observation-action-ledger-design.md) 与 [扩展契约](observation-action-extension-design.md)。

新增 opt-in **Observation Action Budget**（`autonomyObservationActionBudget`）：在五元观察闭集上增加动作数、观察窗口时长与连续无增益三道资源闸。新 ROI 即使零物理派发也可计增益，重复 ROI、未知帧和未验证切窗按无增益处理。策略只接收秘密安全摘要；内置 `PolicyEngine` 在最终观察决策后直接消费该摘要，耗尽时升级为 `escalate`，autoPilot 执行前闸继续作为 defense-in-depth。端口异常对观察动作 fail-closed，非观察动作保持历史路径。设计见 [Observation Action Budget](observation-action-budget-design.md)。

新增 opt-in **Observation Action Evidence Projection**（`autonomyObservationActionEvidence`）：把 v1/v2 观察账本记录幂等投影为 Evidence Graph action/outcome 节点，并按前后全屏帧指纹链接因果与序列边。ROI 证据不与全屏观察节点强行连接；投影只含动作摘要、digest、domain、封闭 handoff、成本与计数，缺帧不伪造节点，session/surface 隔离，图故障不改变自主环。设计见 [Observation Action Evidence Projection](observation-action-evidence-design.md)。

新增 opt-in **Observation Action Persistence**（`autonomyObservationActionPersistence`）：以 v2 信封、canonical SHA-256 与原子写保存观察账本，loader 兼容 v1/v2，并在显式 `autonomy_resume` 且 token/surface 匹配时恢复观察历史、全屏与 ROI 新颖性基线。持久化不恢复授权、审批、预算、物理租约、窗口焦点或完成权；坏档整档拒绝，保存故障不改变自主环。设计见 [Observation Action Persistence](observation-action-persistence-design.md)。

新增 opt-in **Observation Zoom & Exact Window Switch**（`autonomyObservationZoomInspect` / `autonomyObservationWindowSwitch`）：`zoom_inspect` 注入零物理派发的 ROI 捕获端口；`switch_window` 只允许同 surface、宿主授权的精确窗口 ID，派发前原生身份不可读即拒绝，派发后独立核验前台 ID 才记 verified。标题模糊匹配、跨 surface、未授权目标与不可验证交接均 fail closed；API 已调用保留真实派发计数，未调用为零，回执未知保持 null。内置策略不自动发明这两种动作。真实 Windows 临时双窗探针已 **PASS**：重复 ROI 零派发并记 `unchanged`，精确切窗/恢复均 verified、`physicalDispatches=1` 且全屏 dHash 变化，ROI/全屏证据域隔离、预算增益与清理通过。后续输入门控探针也已 **PASS**：两个独立 fixture 进程上 exact-ID 绑定输入正确交付，宿主焦点闸与物理服务身份闸分别以 `[focus-gate-blocked]` 和 `invalid_state / not_sent` 拒绝且零 fixture 变化，title-only 无绑定输入错误交付；Ledger/Budget 记录 4 次精确切窗与 1 次显式 inspect。完整契约见 [Observation Action Extension](observation-action-extension-design.md) 与 [Input-Gate Probe 设计](observation-input-gate-probe-design.md)，证据见 [观察动作真实探针](../bench/evidence/observation-extension-real-probe/README.md)、[输入门控真实探针](../bench/evidence/observation-input-gate-real-probe/README.md) 与 [自主环输入门控证据](../bench/evidence/autonomy-input-gate-e2e/README.md)。生产 exact-ID handoff 已由固定 400ms 读取升级为 50ms×40 次有界身份轮询，超时仍 fail closed。

### 9. Hybrid Capability Router 成为混合动作空间的安全入口

UI-TARS-2、MCPWorld、UltraCUA、CoAct-1 与 RecreationWorld 支持同一任务在 GUI、DOM/CDP、文件与领域工具间选择可靠路径，但选择不能绕过统一状态、预算、审批和验证。Hybrid Capability Router 第一版已实现：

- 有界能力描述、评分、候选与 check 审计；
- 唯一目标 + 字段/角色精确匹配的 Web choice 安全改写；
- 已有结构化载荷保持原路，缺驱动时由 runtime fail-closed，绝不像素回退；
- 无宿主精确路径的文件选择升级为 `escalate`；
- 注入路由的风险降级、目标篡改、非法同 kind 载荷与超长结果拒绝；
- `PolicyContext` / `PilotResult` / `autonomous_run` 仅暴露秘密安全摘要；
- 默认关闭，改写动作仍走宪法、审批、新鲜度、surface、lifecycle 与终局验证。

下一步是真实配对 A/B、Predictive Planner 预测残差接入与接口仓库的留出验证进化；MCP 已有默认关闭的宿主注入执行面，terminal/API/Office 外部生产执行面仍未虚构接入。

#### 9.1 已落地纯核与注入式适配器：Evidence-Bound MCP Invocation

OSWorld-MCP 将 MCP 工具调用质量视为 computer-use agent 的独立能力维度。当前仓库已有 `mcp` 能力词、元数据路由与接口仓库，但 `autoPilot` 明确报告 `no trusted MCP execution port is configured`。因此先新增默认关闭的 **Evidence-Bound MCP Invocation Core**（设计见 [MCP Invocation Core](mcp-invocation-design.md)），而不是虚构网络执行：

- 工具、surface、session、lifecycle 与风险五组允许列表，空列表一律不放行；
- 副作用工具要求审批作用域精确匹配且未过期，缺失审批升级人工；
- canonical JSON 参数、深度/项数/字符串/字节上限与敏感键默认拒绝；
- 确定性 invocation 身份、重复请求拒绝、容量满 fail-closed；
- dispatch 再次绑定 action/lifecycle，executor 自报不能自证 verified；
- 独立回执检查来源、新鲜度、结果上界、状态 revision 与证据引用；
- 快照只含 digest、计数与封闭理由，验证器拒绝重签外层 digest 后的内部篡改。

随后新增默认关闭的 `McpInvocationAdapter`：只接受显式注入的 transport 与 independent observer，绑定 server/tool/action/surface/session/lifecycle；transport 超时使用 `AbortSignal`，抛错、超时、畸形结果与未知派发均零自动重试；observer 缺席、超时、抛错、畸形或错配时只结算 `unverified`。outcome 固定 `authority: action-receipt-only`、`successDeclared=false`，不把工具调用升级为任务成功。

再增加默认关闭的 `McpStdioTransport`：只通过显式注入 spawn 启动精确允许列表中的本地进程，固定 `shell:false`、空环境与有界换行 JSON-RPC；实现 `initialize → notifications/initialized → tools/call`、跨 chunk/CRLF 分帧、并发拒绝、超时/AbortSignal、进程退出与畸形消息失败闭合、零自动重启。结果只返回 digest/字节数/revision，stderr 只计字节数，快照不暴露命令、参数或原始输出。

纯核、适配器与 stdio transport 聚焦 **41/41**、distCoreCoverage **8/8** 通过。它们不打开远程网络、不发现服务器、不读取凭据、不改变 MCP `available: false`，也不替代宪法、审批、新鲜度、surface、Action Spine、补偿、verifier 或独立终局。

真实 Windows 本地 MCP stdio 夹具进一步完成十场景三轮配对 A/B：**60 行**，legacy **30/30**、contracted **30/30**；contracted 在工具不允许、审批缺失与 surface/session/lifecycle 错配场景 **15/15 零派发**，6/6 独立回执 verified、3/3 工具错误 failed、6/6 超时/畸形响应保持 unknown/unverified。60 个 invocation 唯一，spawn/tool-call/process-exit 计数证明零重试重启，秘密结果与 stderr 标记未进入证据，子进程与临时目录清理全部通过。零网络有序回放与 offline 均 PASS，evidence digest `b2bbb91901e6b99df3d7a4a295f2bc8da3690dbe8e1f6b811f9e1275bc11f1da`，replay digest `db5868951db218a230591eabbd8b1a3d0822307cb4304ac2453ef31770dac916`。该证据只覆盖真实 Windows 本地进程协议与机制边界，不证明外部 MCP 服务器互通、模型任务收益、跨平台或 SOTA；生产默认保持关闭。

在 transport 证据之上，本轮新增默认关闭的 **MCP 自主环执行端口**（设计见 [MCP Autonomy Execution](mcp-autonomy-execution-design.md)）：`PolicyAction.kind='mcp_invoke'`，`McpExecutionGateway` 包装显式注入的 adapter，runtime 严格校验 payload、固定 surface、检查新鲜度、派生宿主 session/lifecycle digest，并经 Action Spine `onDispatch` 恰好一次跨边界。`autoPilot` 在宪法前用可信工具风险与 sideEffect 提升风险，副本同时进入 decision、轨迹、宪法与 execute；`autonomyMcpExecution` 默认关，组合根不自动构造 transport、observer、服务器或凭据。

注入式 dist 配对 A/B 覆盖 **8 场景 × 2 臂 × 3 run = 48 行**：baseline **0/24 派发**；contracted 允许调用 **3/3 verified**、observer 缺席 **3/3 unverified**、unknown dispatch **3/3 error 且保留派发**，策略/审批/surface/session/lifecycle 阻断 **15/15 零派发**。全部行秘密安全、`networkRequests=0`、`requestCount=0`；offline PASS，evidence digest `a10c01270862770f56d2665409cbb7a1a0bdf98d0073bbc924714b54b6cb09ee`，replay digest `b9bdadffcec5545f3ea45c6cef01c126cffc1e20288132373ef074f467d6b085`。该证据只验证注入式运行时边界，不证明外部服务器互通、模型规划、真实任务收益、跨平台或 SOTA；生产 MCP 仍默认不可用。

按 [MCP Autonomy Real-Task Validation](mcp-autonomy-real-task-design.md) 完成的确定性 custom policy 真实本地进程自主环 A/B 已 **PASS**：真实 Windows MCP stdio 子进程、adapter、gateway 与完整 `runAutonomousLoop` 组合，两臂唯一变量为 `autonomyMcpExecution`，宿主可信 `McpTaskEvidencePort` 与独立 `finalStateObserver` 把 MCP receipt 与任务完成权分离。八场景每臂三轮共 **48 行**：baseline **0/24 派发、0/24 achieved**；contracted **6/24 achieved、18/24 aborted**，verified **6**、unverified **3**、failed **3**、error **6**、denied **3**、escalated **3**。策略/审批阻断 **6/6 零派发**，独立判据 met 与 final-state pass 各 **6/6**；超时/畸形即使先改变 fixture 状态也不得 achieved。全部秘密安全、零网络、零模型请求、零重试/重启且清理通过；evidence digest `c0ab1a01326236d08f3ac0229dcbfdbe6e87423b78418bcd90fb6a66fe0a96a2`，replay digest `b44e6193b2e46c04b0aa68a04dc624547a12ce8e98fb698456dbce5243c436dd`，有序回放 `replayMatches=true`。该证据只覆盖确定性 custom policy 与受控本地 fixture，不证明模型规划、外部服务器互通、跨平台、广泛泛化、成本净收益或 SOTA。

按 [Model-Driven MCP/GUI Hybrid Policy Evaluation](mcp-autonomy-hybrid-policy-design.md) 已完成模型驱动 hybrid policy 纯核：`ModelDrivenHybridPolicy` 消费宿主封闭 choice catalog，模型只选择 `choiceId` 与有界参数，宿主保留目标坐标、固定 payload 与 MCP 元数据并铸造动作；风险/审批/surface/session/lifecycle 不可自铸，client/catalog 缺席、超时、抛错、畸形回复、未知 choice、参数越界、敏感键与低置信统一 fail-closed。源码与 dist 聚焦 **12/12**，全量 **7844/7835/0/9**，完整 verify 通过；生产模型 policy 仍未自动启用。

真实 GLM + 合成 snapshot + 真实本地 MCP 子进程 A/B 已执行，权威结果为 **FAIL（负结果）**：`glm-4v-flash`、3 cases × 2 arms × 3 runs 共 18 行，GUI-only 使用宿主模拟点击，hybrid 使用真实 MCP stdio，没有物理桌面输入。`gui-model` **6/9**，平均步骤 **1.67**、token **1420.67**、延迟 **3708.67ms**；`hybrid-model` **0/9**，平均步骤 **2.67**、token **3688.33**、延迟 **9078.33ms**，MCP 调用 **24**、选择率 **1.0**、参数准确率 **0.25**、拒绝 **18**。`reasonCodes=[policy-denial,candidate-regression,mcp-argument-accuracy]`，`promotionReady=false`、`benefit=unproven`；零未知派发、秘密泄漏、未授权网络或清理失败。evidence digest `f3b10743293357ffa0ac69c5c2eafd8d3a8d3b7f4e9964bcc89dae5f53a777ff`，replay digest `b48740cf4e0c6960170d8c3362e2eec5a6faed76a94109398860dde5d6260c4a`；offline/replay 保持 FAIL、`modelRequestCount=0`、`replayMatches=true`。

该 v1 结果只覆盖当前模型、prompt、catalog 与合成任务组合，不证明所有 hybrid 方法无效，也不证明物理 GUI、外部 MCP 互通、跨平台、广泛泛化、成本收益、比较最佳、SOTA 或顶层目标完成。根因诊断后完成 hybrid-v2 窄修复：嵌套 MCP 参数历史、数值增量推导、宿主 observationDigest 身份绑定、benign zero 夹具与真实派发状态结算。

独立 v2 真实 campaign 为 **PASS**：同一 `glm-4v-flash` 与 18 行矩阵，`gui-model` **6/9**、平均步骤 **4.33**、token **3470.33**、延迟 **9158ms**；`hybrid-model` **9/9**、平均步骤 **1.33**、token **1323.67**、延迟 **3229.67ms**，MCP 选择率与参数准确率均 **1.0**，拒绝/升级/未知派发/请求失败/无效输出均 **0**，final-state 与清理均 **9/9**。`promotionReady=true`、`benefit=model-driven-hybrid-net-benefit`，同时保持 `comparativeBestInWorldEvidence=false`、`topLevelGoalComplete=false`。evidence digest `2a6a940b2e3abc52b48c71f1a4cf2dd983a3c15066b85f16977c3731e7324637`，replay digest `f59bb46c1cb5ba8cd4ab71e1d497e8ba8e161e3a834cd203f86aa8c0f3a6028c`；offline/replay 保持 PASS、`modelRequestCount=0`、`replayMatches=true`。

v2 只证明当前模型、prompt/catalog、observation 绑定与受控合成任务组合的净收益，不证明物理 GUI、外部 MCP 互通、跨平台、广泛泛化、比较最佳、SOTA 或顶层目标完成。下一阶段进入 GUI/MCP 共享同一原子状态文件的 Windows 夹具与 held-out test，但必须重新通过安全、清理与成本门；外部 server、秘密管理与生产默认接线仍需单独门槛。完整设计见 [Windows GUI/MCP Shared-State Hybrid Evaluation](mcp-autonomy-hybrid-windows-design.md)：原生 `COUNT/+1/ZERO` 窗口与 MCP stdio 共享加锁原子状态，生产物理链路与动态 catalog 接入，独立 adapter/task/final-state 观察同时核对状态文件与可见 UIA，六案例按 search/validation/test 隔离并在选择通过后打开密封测试。

阶段 3 的生产物理探针已实现并完成多轮真实 Windows 冒烟。首轮 `count-to-2` 两臂均达成；随后 `count-to-3` 两轮诊断暴露焦点短路在 `+1` 推进后压制合法重复激活的生产缺陷。修复后，焦点短路只在前次同目标点击确认 `no_effect` 且宿主 observationDigest 未变时生效，推进或 ROI 外观察变化后的重复激活必须重新派发；无 OCR 证据时也不再把后帧零元素当作 1→0 结构突变而伪报 `progress`。MCP 同 observation replay、新鲜度、独立终局、清理、成本与安全门均未放宽。

修复后的 `count-to-3` 两轮物理冒烟为 **4/4 PASS**：`gui-model` **2/2**、平均 3 步/6 次物理派发，`hybrid-model` **2/2**、平均 1 次 MCP 调用，参数准确率 1.0，拒绝/未知派发为 0，state+UIA 终局与清理均通过；evidence digest `19179a495dce568424922b88d91aa9d6d5198b639f66f4ef74d4e738bc003f16`，replay digest `aa05c8119594e032235aef35b79cc0e110381f9689c422955e54b610e422c8e3`。独立 `count-to-2` 回归为 **2/2 PASS**，evidence digest `cb62caca6e85eaa580753548d3be08d87b4f6113219454592b337c103d8f6e8d`，replay digest `a25e183445bb70cfc3f4118fed0dae3d0457e34b0477b67e8d9e360cacb7764f`。最终 observation-bound `count-to-4` 回归为 **2/2 PASS**：GUI 4 步/4 次物理派发、hybrid 1 次 MCP 调用，evidence digest `49c1649a78bf0e5343ff141a16187f6708c93be6666e645c921e5f73f2b05a91`，replay digest `dd169263bfad4582441fb14ea2f9111e68c42b9441f41645db2df4b27eefae04`。三组工件 offline 与 ordered replay 均通过且零模型请求。

权威 v4 三轮 campaign 为 **FAIL** 并原样保留：72 行选择集无候选通过，held-out test 未打开。neutral hybrid 12/12 但参数准确率 0.9375；cost-aware 11/12、0.7、3 次拒绝；verification-aware 10/12、0.5833、6 次拒绝；GUI-only 均为 9/12。22 次失败请求是冗余 VLM grounding 的 190 字节非 JSON 回复，不是 HTTP/网络失败；另有 zero 后重复 action 与同 observation replay 拒绝。evidence/replay digest 为 `679a8e6f8f0d621d2dff66caaf7f63456b076864a48e392d4e202579e1040264`，ordered replay 匹配。

hybrid-v3 仅做三项窄修复：exact-window UIA 本地接地充分时跳过冗余 VLM grounding；完整剩余增量一次调用且已满足 zero/前置不重复；GUI click 强制空参数。`count-to-2`、`zero-then-count-to-2` 与 `count-to-3` 两轮物理冒烟分别 **2/2 PASS**、**2/2 PASS**、**4/4 PASS**，hybrid 参数准确率均 1.0，请求失败/拒绝/未知派发为 0，offline/replay 均通过。v4 负结果不变。

独立 v5 权威三轮 campaign 为 **PASS**：84 行（72 搜索/验证 + 12 held-out test），三候选均通过选择，`verification-aware` 中选并打开密封 test。选择集两臂均 12/12；hybrid 平均 1.25 步、2.3333 请求、2,789.9167 token/成功、5,659.75ms/成功，GUI 为 3.5 步、4.583 请求、5,526.33 token/成功、8,725.5ms/成功。held-out test hybrid **6/6** vs GUI **3/6**；GUI 的 `count-to-5` 三次均在 4 步停止，hybrid 均以一次精确 `increment_by(5)` 完成，composition 案例均以 `zero → increment_by(3)` 完成。MCP 参数准确率 1.0，拒绝/升级/未知派发/请求失败均 0，final-state 与清理 84/84。128 次 canonical 请求，evidence/replay digest `e56a6a192b4f480f756acb5840ef36bbca9a91518e6e7d78807b0d4fc0c4ab78`；offline 与 ordered replay 保持 PASS、零模型请求。该结果仍不证明外部 MCP 互通、Desktop Host E2E、跨平台、广泛泛化、比较最佳、SOTA 或顶层目标完成；生产模型 policy 保持显式 opt-in。

参考：

- MCPWorld, <https://arxiv.org/abs/2506.07672>
- OSWorld-MCP, <https://arxiv.org/abs/2510.24563>
- MCPMark, <https://arxiv.org/abs/2509.24002>
- MCP-Atlas, <https://modelscope.cn/datasets/ScaleAI/MCP-Atlas>
- WeaveBench, <https://arxiv.org/abs/2606.09426>
- OS-Omni, <https://arxiv.org/abs/2611.34232>
- LongHorizon-Harness, <https://arxiv.org/abs/2608.01964>
- MCP-SafetyBench, <https://arxiv.org/abs/2512.15163>
- UltraCUA, <https://arxiv.org/html/2510.17790v1>
- CoAct-1, <https://arxiv.org/html/2508.03923v2>
- RecreationWorld, <https://arxiv.org/html/2609.22000>
- Evolving Agent Interfaces, <https://arxiv.org/abs/2610.28601>

### 10. Benchmark Integrity Gate 成为成绩解释的前置条件

BenchJack 表明基准缺陷可以制造虚假能力。仓库已有独立 E2、SPRT、anti-cheat 与任务哈希绑定，新增 Benchmark Integrity Gate 统一审计：

- suite/report 任务全集、重复/缺失/额外任务与 summary 分母；
- null-agent 和零动作证据不得得分；
- harness error、超时、turn error 与 E2 channel error 不得通过；
- 通过任务必须有独立 E2 块与成功回执；
- suite/report 评估通道一致且独立，拒绝 agent 控制 evaluator；
- gold 声明不可达且不得出现在 agent 可见字段；
- 畸形输入 fail-closed，输出确定性排序。

离线自检 `npm run bench:integrity` 已接入 `npm run verify`；真实报告使用 `node bench/integrity-gate.mjs <suite.json> <report.json>`。gate 不证明报告来源或 VM/ACL 隔离，只证明给定证据满足完整性契约。

参考：BenchJack, <https://arxiv.org/abs/2605.12673>

### 11. Interface Repository 成为接口演化的版本治理基座

Agent S4 表明接口设计本身是可学习、可版本化的软件产物。Interface Repository 第一版已实现：

- 有界不可变版本链与顺序注册；
- 同版本幂等、内容冲突与跳版本拒绝；
- 激活/回滚只改变指针，不删除历史；
- 防御性快照与 canonical SHA-256 digest；
- 能力路由只合并成本、可靠性、可验证性等元数据；
- 能力词表与路由执行解耦，元数据消费者不拉入 router/criteriaEval 运行时依赖；
- 运行时端口可用性仍由真实依赖决定，仓库不能虚构执行面；
- 默认关闭，异常 fail-soft，不绕过任何安全门。

下一步是留出验证下的接口 mutation/crossover、跨任务持久化与真实配对 A/B；第一版不宣称自动进化收益。

新增 **Held-Out Interface Evolution Proposal**：`proposeInterfaceEvolution` / `proposeInterfaceRepositoryEvolution` 以确定性 SHA-256 seed 流生成有界 mutation/crossover 候选，训练/验证任务严格隔离；只有验证增益达标且训练不回退才返回秘密安全提案。`id/version/kind/sideEffect/verifiable` 不可变，`supportedKinds` 只能来自父接口集合，候选绝不自动注册、激活、路由或执行。该能力只证明提案治理与确定性，不证明真实任务收益。

参考：Evolving Agent Interfaces, <https://arxiv.org/abs/2610.28601>

## 12. CLI 成为默认关闭的可信混合执行通道

CUA-Universe 与 HybridCUA 说明 GUI+CLI 的价值不在“给模型一个 shell”，而在共享应用状态上的模态编排；LongHorizonUI 与 openJiuwen 则要求每次通道切换都经过新鲜感知、动作后读回与独立终局。本项目此前 capability descriptor 明确报告 `terminal: available=false`，因此新增 [CLI Hybrid Execution 设计](cli-hybrid-execution-design.md) 与默认关闭实现：

- 宿主注册精确 executable、fixed argv、cwd、参数 schema、风险、sideEffect、verifiable、surface 与审批作用域；模型只能选择 `toolId` 并提供有界参数。
- `CliStdioTransport` 固定 `shell:false`、`windowsHide:true`、空环境与有界 digest-only stdout/stderr；拒绝 shell 解释器、并发排队、重试与自动重启。
- `cli_invoke` 进入现有 surface/session/lifecycle/observation、新鲜度、Decision State、Commit Contract、VEP、EODA、Action Spine、verifier 与 final-state 边界。
- `CliTaskEvidencePort` 只在独立 verified 回执后提供判据证据，final-state observer 仍是完成权威；`autonomyCliExecution` 默认关。

真实 Windows 十场景双臂三轮 **60 行 PASS**：legacy **30/30**、contracted **30/30**；策略/审批/surface/session/lifecycle 阻断 **15/15 零派发**，独立 verified **6/6**、tool error **3/3 failed**、timeout/畸形 observer **6/6 unknown/unverified**。全部零网络、零模型请求、零重试重启、秘密安全且清理通过。evidence digest `a4c51a470cea189ff562772f37724c8dab9e707b6f4adeeb37e404308f1895d3`，replay digest `033d05796408bdf3ec22d8033e7e50a0bbaee6426b5e9a72cc35a1c54fd5bc27`。该证据只覆盖受控本地进程机制，不证明模型驱动 CLI 路由、外部服务器互通、跨平台、广泛泛化、比较最佳、SOTA 或顶层目标完成。

模型驱动 Windows GUI/CLI 权威 v1 随后完成 **84 行 PASS**（72 选择 + 12 held-out test）：真实物理 GUI、真实 GLM、本地 CLI child 与同一加锁共享状态，三候选均通过，`cost-aware` 中选并打开 test。选择集 GUI/GUI+CLI 均 **12/12**，平均步骤 **3 → 1.25**、请求 **4 → 2.25**、token **4,705.67 → 2,653.08**、延迟 **7,354.75 → 4,362.42ms**；held-out test GUI **3/6**、GUI+CLI **6/6**，CLI 选择率与参数准确率均 **1.0**，拒绝/升级/未知派发/请求失败均 **0**，秘密安全与清理 **84/84**。200 次 canonical 请求、222,870/17,650 prompt/completion tokens，evidence/replay digest `c517d10a068f18a1a93c5912ddcd5b08ae41738cfc22528dc5fcff38eebce373`；offline 与 ordered replay 保持 PASS、零模型请求。该结果仍不证明外部互通、Desktop Host E2E、跨平台、广泛泛化、比较最佳、SOTA 或顶层目标完成；生产 CLI 与模型 policy 继续显式 opt-in。

### 12.1 下一阶段：真实 Windows GUI+CLI 长程工作流

受控 counter fixture 的 84 行 PASS 证明模型能在单一共享状态机上选择 GUI/CLI，但尚未证明真实文件、跨应用产物、stale-buffer、动态约束修订与长程恢复。CUA-Universe、HybridCUA、OSWorld 2.0、OS-Omni、RecreationWorld、LongHorizon-Harness、StateAct 与 Shell or Screen? 的共同信号是：下一项高价值能力不是任意 shell，而是**真实应用与真实文件上的可信混合编排**。

因此新增 [Real Windows GUI+CLI Workflow 设计](gui-cli-real-workflow-design.md)：唯一临时 `report.txt` 在真实 Notepad 与隔离 Edge/loopback 服务间流转，GUI+CLI 臂可调用宿主注册的窄 CLI 转换工具，GUI-only 臂只走物理 GUI；CLI 修改打开中的文件后必须重载并重新观察，动态状态修订必须使旧判据失效，终局要求文件 bytes/SHA-256、Notepad UIA TextPattern 与 Edge/loopback 状态一致。六案例覆盖 normalize/finalize、token replace、dynamic status update、stale-buffer reload、multi-field preserve 与 idempotent no-op；三候选先跑 72 行 search/validation，选择通过后才打开 12 行 held-out test。

交付顺序固定为：确定性真实进程机制 A/B → 真实 Notepad/CLI/GLM 物理冒烟 → 权威模型驱动 campaign → 完整发布门。任何成本、安全、未知派发、秘密泄漏、清理或 final-state 回退都保持 `promotionReady=false`。该设计不证明外部 MCP 互通、跨平台、广泛泛化、比较最佳、SOTA 或顶层目标完成；生产 CLI 与模型 policy 继续显式 opt-in。

物理冒烟已完成 **4 行 PASS**（`bench/evidence/report-cli-hybrid-windows-smoke-final-v2/`）：GUI-only **2/2**、GUI+CLI **2/2**，final-state 与清理 **4/4**。GUI-only 平均 **2 步 / 3 请求 / 4,595 token / 5,247ms**，GUI+CLI 平均 **3 步 / 4 请求 / 6,775.5 token / 6,799ms**；11 次 canonical 请求、21,641/1,100 prompt/completion tokens，evidence digest `f4bbc125a0e96076dbbb478eac9a647d54416fc7ab6fb6109a3fcccecdfa44ac`，replay digest `ac0e3d4267dda3300b52dd665a34ce641d0af73526d727fa8ec577024da20980`。offline 与 ordered replay 均零模型请求且 `replayMatches=true`。宿主 type/reload 宏、无参数 finalize CLI、HOTKEY 保存判据和臂专属 CRLF/LF 文件真值已验证；该结果仍是 mechanism smoke，`promotionReady=false`，不替代六案例权威 campaign。

随后六案例物理 smoke 各双臂一轮全部 **2/2 PASS**，覆盖 normalize/finalize、token replace、dynamic status update、stale-buffer reload、multi-field preserve 与 idempotent no-op；每例文件/UIA/Edge 真值、清理、offline 与 ordered replay 均通过。权威六案例 v2 物理 campaign 完成 **72 行 search/validation**，纯核修正失败前缀末端零派发 `escalate/declare` 与最终被拒 model choice 的识别后，对未修改原始行重评估为 **FAIL**：`neutral` 11/12 vs 12/12、`verification-aware` 12/12 vs 12/12 均成本回退；`cost-aware` 12/12 vs 9/12，另有 stale-buffer 与成本回退。无候选通过，held-out test 未打开。325 次 canonical 请求、703,918/37,745 tokens，清理 72/72，拒绝/升级/未知派发/请求失败/无效输出均 0；evidence/replay digest `dba0f97fbb40f16af552d40a6f82e0e88ef461e9a087db738fe76b9ad6600add`，offline/replay 保持 FAIL、零模型请求。只读审计随后确认 v2 hybrid catalog 在 mutation 阶段暴露 **0 个 GUI choice**，24/24 achieved hybrid mutation 行全部走 CLI，而 GUI-only 27/27 走宿主精确文本宏；因此该负结果是“GUI 宏 vs 强制 CLI”的结构成本结果，不是真实模型驱动 GUI+CLI 路由反证。下一版改为封闭 hybrid plan catalog，让模型在 GUI 与 CLI 首步真实二选一，并由 plan-aware 纯核校验臂专属文件/UIA/Edge 真值；生产默认不变。

## 下一批深度重构候选

1. **Action Spine 完整化**：在已统一的批注、审批、公证、可逆性、预留与结算原语上，继续收口焦点、物理派发、补偿与审计。已新增 [Full Action Spine Lifecycle 设计](../docs/action-spine-lifecycle-design.md)：引入有界 phase/event 状态机、显式物理边界 runner 与延迟结算 session，修复 verify 异常悬账、reservation-denied 预案清理与失败路径 settle trace。已迁移 `click_element` 危险令牌路径、[type_text](docs/type-text-action-lifecycle-design.md)、`scroll_page`、`press_hotkey`、[click_mouse / drag_mouse](docs/pointer-action-lifecycle-design.md) 与 [replay 生命周期](docs/replay-action-lifecycle-design.md)：默认关保持旧路径，开启后 physical step 只预留/跨边界/finalize 一次，保留敏感输入、焦点/surface、选区、UIA/OCR、闭环滚动、effective-key/黑名单、pointer effect/intent/transport、bound target、dead-step、notary 与审批结算语义。无 `verifyEffect` 的 `gatedReplayOne` 兼容路径仍保留旧 deferred reservation 合同。新增 [Action Lifecycle Audit Persistence 设计](docs/action-lifecycle-audit-design.md)：`actionSpineLifecycleAudit=true` 时每个 lifecycle 恰好写一条有界脱敏 `ACTION_LIFECYCLE` journal marker，trace reason 收紧为 reason code，token 只存哈希前缀，marker 不进入动作重放、过程评分或 PROV activity；默认关零新增审计行。自主环物理派发随后接入同一 deferred lifecycle：policy click/type/scroll/hotkey/drag 与 macro 物理步在最终守卫后显式跨边界，并按真实 `ExecOutcome` 恰好 finalize；`dangerous:false`、无审批令牌，lifecycle 不作为成功 oracle。通用核心已中立化到 `src/actionLifecycle.ts`，tools 路径仅保留兼容再导出，W8 的 autonomy→tools 反向依赖禁令不放宽。新增 [Compensation Lifecycle 设计](docs/compensation-lifecycle-design.md)：approval settlement 精确携带 `planId`，防止同 token 重铸后的旧结算误关或误补新预案；中立补偿状态机与 per-plan tracker 观察既有 reversalEscrow 的 claim/step/verify/终局，Action Lifecycle 非阻塞登记观察，`actionSpineCompensationLifecycle=true` 时根组合注册 observer，审计开启时终局恰好写一条脱敏 `ACTION_COMPENSATION` marker。补偿执行仍由 escrow 唯一拥有，tracker 不替代 ledger/WAL，也不把 unverified/degraded 当成功。新增 [Compensation-Aware Tool/Host Recovery 设计](docs/compensation-recovery-design.md)：receipt snapshot 改为实时防御式 getter，纯策略把 in-flight/verified/unverified/degraded/failed/human-attention 映射为 wait/retry-allowed/blocked/human-required，`actionSpineCompensationWaitMs=0..5000` 提供有界等待；`click_element`、`type_text`、`scroll_page`、`press_hotkey` 自动路径仅在开启且存在 receipt 时追加脱敏 `state_anchor.compensation`。默认关零输出变化、零等待；autonomy 无 escrow plan，仍不虚构补偿查询。新增 [Pointer/Replay Compensation Recovery Anchor 设计](docs/pointer-replay-compensation-recovery-design.md)：pointer 已有真实 escrow plan 与 deferred receipt，已接入结构化输出；`click_mouse` 成功/兑换失败/catch 与 `drag_mouse` 成功/兑换失败可披露 finalize 当时真实补偿状态，drag catch 保持历史字符串方言。replay 随后由 [Replay Escrow Plan Binding 设计](docs/replay-escrow-plan-binding-design.md) 落地：`replayOneLifecycle` / `replayOneVerified` / `gatedReplayOne` 在 reserve 前经 `gateByReversibility` mint invocation-local exact plan，planId 贯穿 reserve/settle；macro、run_skill 与 sandbox 只聚合 halted step 的真实 receipt。默认关、lifecycle 关、无 `verifyEffect` 与 target mismatch 均零 mint，不能把审批令牌或 replay 输入携带的 planId 冒充补偿预案。新增 [Durable Compensation Plan Binding Metadata 设计](docs/durable-compensation-plan-binding-design.md)：plan/WAL/ledger 保存 canonical `surface` 与 `targetDigest`，dispatch gate 在 attempts/inFlight 变异前拒绝跨 surface、缺 target 与摘要不匹配；pointer/replay 从当前已验证 action 传入 binding，输出只披露 `reversibility_lane.surface` 与 `target_bound`。旧 WAL、旧 token-only 与无绑定 plan 保持兼容，畸形绑定行弃置且好行不连坐，崩溃恢复仍转人工、不自动补偿。
   新增 [Durable Action Lifecycle Journal 设计](docs/durable-action-lifecycle-journal-design.md)：`actionSpineLifecycleDurable=true` 时把 lifecycle intent、physical boundary 与 settlement 写入同一 invocation id 的同步 WAL，复用 journal 哈希链、genesis HMAC 与三代轮转；intent/boundary 失败拒派，settlement 失败保留真实结果并留下 interrupted 恢复事实。新增有界只读恢复器与启动摘要，按 intent-only / interrupted-post-boundary / settled / orphan / duplicate / incomplete-history 分类，坏行隔离且绝不自动重放、审批或补偿。默认关零新增 WAL 行与输出变化；本版只证明进程崩溃关联与恢复，不宣称断电持久。已新增并落地 [Power-Loss Durable WAL 与单写者恢复设计](docs/power-loss-durable-wal-design.md)：在 durable 之上叠加显式文件/目录 fsync、同目录原子锁目录、owner token stale 隔离、启动 tip/seq/boot 接管、半行 salvage 与内容哈希轮转 intent 幂等救砖；真实子进程验证并发抢锁与 SIGKILL 重启续链。Windows 目录 fsync 能力不足时诚实降级为 file-fsync，不伪报断电持久。已新增并落地 [Execution Recovery Query Surface 设计](docs/execution-recovery-query-design.md)：把 WAL 中断事实收敛为默认关、只读、秘密安全的 `execution_recovery` 查询面，提供 surface/classification 过滤、封闭恢复建议、self_diagnose/verify_journal 摘要；真实子进程 SIGKILL 后查询不夺 stale lock、不改 WAL/owner 字节，危险中断只建议人工复核，绝不自动重放、审批、结算或补偿。已新增并落地 [Recovery Evidence Convergence 设计](docs/recovery-evidence-convergence-design.md)：为 durable lifecycle 增加秘密安全 `runId`，把中断事实投影进 Evidence Graph，并在自主环续跑派发前增加新鲜同 surface 再感知闸门；危险中断与完整性未知 fail-closed，Predictive Planner 对同动作族恢复候选降权，默认关保持旧路径。已新增并落地 [Durable Input Hold Lifecycle 设计](docs/durable-input-hold-lifecycle-design.md)：针对 hold_key/hold_mouse 跨调用物理租约缺少持久获取/释放关联的缺口，实现独立 hold WAL 事件、秘密安全 holdRef、崩溃恢复分类与直接工具/自主环/replay/sandbox 统一接线；replay/skill/sandbox 以宏级 tracker 保持租约开放，recorded-id 别名以既有 active holds 为保护基线，失败清理写明确 release 终局。默认关保持旧 TTL、输出与零额外服务调用；真实子进程 SIGKILL 后只读查询返回 held，且不夺 stale lock、不改 WAL/owner/active-holds/audit 字节。新增 [Input Hold Recovery Gate 设计](docs/input-hold-recovery-gate-design.md)：复用 `autonomyRecoveryGate` 与 `actionSpineInputHoldLifecycle`，在自主运行/续跑派发前读取 hold WAL；held、acquire/release unknown、release-failed 与完整性未知直接阻断，仅 `expiry-unverified` 进入新鲜同 host surface 的 active-holds 核对。空物理租约只放行本次派发，不回写 WAL 或伪造 released；非空/不可读最多三次后升级 `recovery-review`，显式 Android surface 不适用 host 租约。默认关零新增查询与输出。
    resume 历史身份保真亦已补齐：[Autonomy Resume Input-Hold History Fidelity 设计](docs/autonomy-resume-input-hold-history-design.md) 让 `hold_key` / `hold_mouse` / `release_hold` / `release_all_holds` / `input_holds` / `input_hold_audit` 与运行时 `macro` 跨 `autonomy_resume` 保留原动作 kind，不再被静默改写成 `declare`；payload、坐标与 raw lease 仍不恢复，历史动作与宏绝不重放。
2. **Evidence Graph 深化**：在已落地的有界跨帧证据图上，继续接入 verifiedFacts/uiMemory 的显式投影、预测节点、持久化/回放、冲突裁决与跨任务因果查询；首版不自动镜像全局事实账。已新增 [Input-Hold Recovery Evidence Graph Projection 设计](docs/input-hold-recovery-evidence-design.md)：`expiry-unverified` 在新鲜同 `host:0` 空 active-holds 复核通过后，生成秘密安全的 `input-hold-recovery` 节点并链接 `follows` 观察；旧帧、错 session/surface、released 与畸形元数据 fail-closed，图故障不改变 gate 或派发。
3. **Predictive Planner 深化**：在已落地的封闭候选 beam search 上，继续引入多目标共享信息增益、预测残差对账、像素级 rollout 与跨任务规划缓存；首版始终保持 opt-in，预测不得升级为事实。
4. **Native Typed Loop 深化**：在已落地的显式相位/预算/不变量 sidecar 上，逐步把相位、预算与证据引用迁移为权威事实源，并覆盖跨平台恢复与持久化回放；首版仍保持 opt-in。
5. **Runtime Surface Director 深化**：在已落地的 health 驱动 surface 固定与同源校验上，继续覆盖真实 Windows/Linux/macOS/Android GUI E2E、窗口到显示器的可信映射与跨平台恢复；第一版始终保持 opt-in，Android 必须显式指定，不根据宿主 OS 猜测远端能力。已新增 [Cross-Platform Evidence 设计](../docs/cross-platform-evidence-design.md)：Windows 已补 `GetWindowRect + MonitorFromWindow → /displays` 的精确窗口 surface 映射与真实 Notepad 探针，连续 3/3 pass；Linux CI 的 `TEST_SCREEN=1` 只记 synthetic-service，macOS/Android 无真实环境时诚实 absent。
6. **Verifier Ensemble 深化**：在已落地的过程 quorum 与独立终局仲裁上，继续接入 DOM/CDP、文件、系统、远程与领域专用 verifier，并增加冲突解释与持久化回放；首版始终保持 opt-in。已新增 [Input-Hold Verifier Evidence 设计](docs/input-hold-verifier-evidence-design.md)：`hold_key` / `hold_mouse` / `release_hold` / `release_all_holds` 现在产生秘密安全的专用 system 过程报告，`acquire-unknown` / `release-unknown` / `release-failed` / `release-all-unknown` 与畸形 anchor 映射 trusted fail，独立终局 pass 不再能覆盖输入租约不确定性；`input_holds` / `input_hold_audit` 保持零过程报告，默认关零行为变化。已新增 [Input-Hold Final-State Check 设计](docs/input-hold-final-state-check-design.md)：宿主可在 `finalStateChecksPath` 声明 `inputHoldsEmpty`，只接受 `host:0`，空 active holds pass、非空 fail、读取/畸形/Android/未知 surface error；`autonomous_run`、`autonomy_resume` 与 `buildAutonomyStack` 共用注入端口，未配置检查时零新增物理读取。已新增 [Verifier Final-State Checkpoint Projection 设计](docs/verifier-final-state-projection-design.md)：已验证的 file/system leaf checkpoint 现在投影为 trusted/independent `final-state` 报告，组合子与未知 kind 不伪造传感器，状态与 scope 保真并继续受 distinct-kind quorum、trusted-failure veto 与 256 条 FIFO 约束。投影报告只保存 evidence 长度；既有 `finalObservation` 仍保留完整观察。已新增 [Bounded Final-State Projection Deduplication 设计](docs/verifier-final-state-dedup-design.md)：去重升级为最多 256 个语义签名的 FIFO，`A → B → A` 在旧签名未被驱逐时不再重复投影，超限驱逐最旧签名且不保存 evidence 原文；报告 FIFO、quorum 与 trusted-failure veto 语义不变。
7. **Self-Evolving Curriculum**：失败→任务生成→环境构建→训练→回归的确定性数据飞轮。

## 设计原则

- **Default parity first**：新架构先以单趟/旧路径逐字节对齐，再谈默认翻转。
- **Opt-in until proven**：真实 A/B 未显示最终收益的能力不默认开启。
- **Evidence before rhetoric**：所有收益主张必须带配对数据、成本与边界。
- **Fail closed**：审批、危险动作、不可信屏幕文本、终局冲突不得降级放行。
- **Budget is a first-class input**：每次观察、定位、复核、动作都计入 token、时延与物理副作用预算。
- **Provenance is mandatory**：每个元素、事实与动作都要能回答“谁说的、基于什么、何时失效”。

## 当前证据

- [Action Spine 生命周期执法册](../test/actionSpine.test.ts)
- [Evidence Graph 核心执法册](../test/evidenceGraph.test.ts)
- [Evidence Graph 自主环集成执法册](../test/autonomy.evidenceGraph.test.ts)
- [Evidence Graph 持久化与跨任务修复设计](docs/evidence-graph-persistence-design.md)
- [Evidence Graph 持久化核心执法册](../test/evidenceGraphPersistence.test.ts)
- [Evidence Graph 持久化自主环执法册](../test/autonomy.evidenceGraphPersistence.test.ts)
- [Evidence Graph 持久化发布覆盖执法册](../test/distEvidenceGraphPersistenceCoverage.test.ts)
- [Evidence Graph Timeline & Causal Audit 设计](docs/evidence-graph-audit-design.md)
- [Evidence Graph Audit 核心执法册](../test/evidenceGraphAudit.test.ts)
- [Evidence Graph Audit 自主环接线执法册](../test/autonomy.evidenceGraphAudit.test.ts)
- [Evidence Graph Audit 发布覆盖执法册](../test/distEvidenceGraphAuditCoverage.test.ts)
- [Cross-Source Trajectory Trust Gate 设计](docs/trajectory-trust-gate-design.md)
- [Trajectory Trust Gate 核心执法册](../test/trajectoryTrust.test.ts)
- [Trajectory Trust Gate 自主环接线执法册](../test/autonomy.trajectoryTrust.test.ts)
- [Trajectory Trust Gate 发布覆盖执法册](../test/distTrajectoryTrustCoverage.test.ts)
- [Failure-to-Curriculum Proposal 设计](docs/failure-curriculum-design.md)
- [Failure-to-Curriculum 核心执法册](../test/failureCurriculum.test.ts)
- [Failure-to-Curriculum 发布覆盖执法册](../test/distFailureCurriculumCoverage.test.ts)
- [Isolated Behavior Best-of-N 设计](docs/behavior-best-of-n-design.md)
- [Behavior Best-of-N 核心执法册](../test/behaviorBestOfN.test.ts)
- [Behavior Best-of-N 发布覆盖执法册](../test/distBehaviorBestOfNCoverage.test.ts)
- [Evidence Graph Repair Proposal 设计](docs/evidence-graph-repair-design.md)
- [Evidence Graph Repair 核心执法册](../test/evidenceGraphRepair.test.ts)
- [Evidence Graph Repair 发布覆盖执法册](../test/distEvidenceGraphRepairCoverage.test.ts)
- [Predictive Outcome Calibration 设计](docs/predictive-outcome-calibration-design.md)
- [Predictive Outcome 核心执法册](../test/predictiveOutcome.test.ts)
- [Predictive Outcome 自主环集成执法册](../test/autonomy.predictiveOutcome.test.ts)
- [Predictive Outcome 发布覆盖执法册](../test/distPredictiveOutcomeCoverage.test.ts)
- [Predictive Calibration Feedback 设计](docs/predictive-calibration-feedback-design.md)
- [Predictive Planner 校准反馈核心执法册](../test/predictivePlanner.test.ts)
- [Predictive Outcome 校准反馈纯核执法册](../test/predictiveOutcome.test.ts)
- [Active ROI 配对 A/B 证据契约](docs/active-roi-paired-ab-design.md)
- [Active ROI A/B 纯核执法册](../test/activeRoiBenchmarkCore.test.ts)
- [共享 ROI A/B 纯核执法册](../test/sharedRoiBenchmarkCore.test.ts)
- [Active ROI 四臂/共享 ROI 离线与回放执法册](../test/groundingSpineBenchmark.test.ts)
- [Active ROI 发布覆盖执法册](../test/distActiveRoiCoverage.test.ts)
- [Input-Hold Recovery Evidence Graph Projection 设计](docs/input-hold-recovery-evidence-design.md)
- [Input-Hold Recovery Evidence 纯核执法册](../test/inputHoldRecoveryEvidence.test.ts)
- [Input-Hold Recovery Evidence 自主环集成执法册](../test/autonomy.inputHoldRecoveryIntegration.test.ts)
- [Predictive Planner 核心执法册](../test/predictivePlanner.test.ts)
- [Predictive Planner 自主环集成执法册](../test/autonomy.predictivePlanner.test.ts)
- [Native Typed Loop 核心执法册](../test/nativeLoop.test.ts)
- [Native Typed Loop 自主环集成执法册](../test/autonomy.nativeLoop.test.ts)
- [Verifier Ensemble 核心执法册](../test/verifierEnsemble.test.ts)
- [Verifier Ensemble 自主环集成执法册](../test/autonomy.verifierEnsemble.test.ts)
- [Verifier Final-State Checkpoint Projection 设计](docs/verifier-final-state-projection-design.md)
- [Verifier Bounded Final-State Projection Deduplication 设计](docs/verifier-final-state-dedup-design.md)
- [Input-Hold Verifier Evidence 设计](docs/input-hold-verifier-evidence-design.md)
- [Input-Hold Verifier 纯核执法册](../test/inputHoldVerifier.test.ts)
- [Input-Hold Final-State Check 设计](docs/input-hold-final-state-check-design.md)
- [Input-Hold Final-State Check 执法册](../test/autonomy.inputHoldFinalState.test.ts)
- [Autonomy Resume Input-Hold History Fidelity 设计](docs/autonomy-resume-input-hold-history-design.md)
- [Autonomy Resume Input-Hold 历史保真执法册](../test/autonomy.resumeInputHold.test.ts)
- [Cross-Platform Runtime 设计](../docs/cross-platform-runtime-design.md)
- [Cross-Platform Runtime 核心执法册](../test/runtimeProfile.test.ts)
- [Cross-Platform Runtime 物理执行集成执法册](../test/physicalExecution.runtimeProfile.test.ts)
- [Runtime Surface Director 设计](../docs/runtime-surface-director-design.md)
- [Runtime Surface Director 核心执法册](../test/surfaceDirector.test.ts)
- [Runtime Surface Director 自主环集成执法册](../test/autonomy.surfaceDirector.test.ts)
- [Cross-Platform Evidence 设计](../docs/cross-platform-evidence-design.md)
- [Full Action Spine Lifecycle 设计](../docs/action-spine-lifecycle-design.md)
- [Full Action Spine Lifecycle 核心执法册](../test/actionLifecycle.test.ts)
- [Action Lifecycle Audit Persistence 设计](docs/action-lifecycle-audit-design.md)
- [Action Lifecycle 审计与 reason 脱敏执法册](../test/actionLifecycle.test.ts)
- [type_text Action Lifecycle 迁移设计](docs/type-text-action-lifecycle-design.md)
- [scroll_page 闭环与生命周期执法册](../test/scrollPageMessage.test.ts)
- [surface 动作与热键生命周期执法册](../test/tools.surfaceActions.test.ts)
- [Replay Action Lifecycle 迁移设计](docs/replay-action-lifecycle-design.md)
- [Replay 审批绑定与生命周期执法册](../test/replay.approvalBinding.test.ts)
- [Replay 同 surface 证据与生命周期执法册](../test/replay.approvalEvidence.test.ts)
- [Pointer Action Lifecycle 迁移设计](docs/pointer-action-lifecycle-design.md)
- [Pointer 派发边界与生命周期执法册](../test/approval.dispatchBoundary.test.ts)
- [Autonomy Action Lifecycle 迁移设计](docs/autonomy-action-lifecycle-design.md)
- [Autonomy 物理派发生命周期执法册](../test/autonomy.actionLifecycle.test.ts)
- [Compensation Lifecycle 设计](docs/compensation-lifecycle-design.md)
- [Compensation Lifecycle 核心执法册](../test/compensationLifecycle.test.ts)
- [Compensation Tracker 与 escrow observer 执法册](../test/compensationTracker.test.ts)
- [Compensation Action Lifecycle 集成执法册](../test/compensationLifecycleIntegration.test.ts)
- [Compensation-Aware Tool/Host Recovery 设计](docs/compensation-recovery-design.md)
- [Compensation Recovery 策略与输出锚点执法册](../test/compensationRecovery.test.ts)
- [Pointer/Replay Compensation Recovery Anchor 设计](docs/pointer-replay-compensation-recovery-design.md)
- [Replay Escrow Plan Binding 设计](docs/replay-escrow-plan-binding-design.md)
- [Durable Compensation Plan Binding Metadata 设计](docs/durable-compensation-plan-binding-design.md)
- [Durable Compensation Plan Binding 执法册](../test/reversalPlanBinding.test.ts)
- [Durable Action Lifecycle Journal 设计](docs/durable-action-lifecycle-journal-design.md)
- [Durable Action Lifecycle Journal 核心执法册](../test/actionLifecycleJournal.test.ts)
- [Durable Action Lifecycle 崩溃/失败/接线执法册](../test/actionLifecycleDurable.test.ts)
- [Power-Loss Durable WAL 与单写者恢复设计](docs/power-loss-durable-wal-design.md)
- [Strict WAL 原语/接管/轮转执法册](../test/durableWal.test.ts)
- [Strict WAL 真实子进程崩溃/并发执法册](../test/durableWal.childProcess.test.ts)
- [Execution Recovery Query Surface 设计](docs/execution-recovery-query-design.md)
- [Execution Recovery 查询纯核执法册](../test/actionLifecycleRecoveryQuery.test.ts)
- [Execution Recovery 工具/自省/零副作用执法册](../test/executionRecoveryTool.test.ts)
- [Recovery Evidence Convergence 设计](docs/recovery-evidence-convergence-design.md)
- [Recovery Gate/Evidence/Planner 执法册](../test/autonomy.recoveryGate.test.ts)
- [Replay Exact Escrow Plan Binding 执法册](../test/replay.escrowPlanBinding.test.ts)
- [Pointer 补偿锚点与 replay 无 plan 执法册](../test/issue519.preDispatchEscrow.test.ts)
- [Replay 同 surface 证据与无 plan 补偿执法册](../test/replay.approvalEvidence.test.ts)
- [Approval 精确 planId 绑定执法册](../test/approval.planBinding.test.ts)
- [Grounding Spine 主动感知 A/B](../bench/evidence/grounding-spine-active-ab/README.md)
- [Active ROI 四臂真实 A/B](../bench/evidence/active-roi-planner-ab/README.md)
- [共享多目标 ROI 真实 A/B](../bench/evidence/shared-roi-planner-ab/README.md)
- [候选约束共享 ROI 真实 A/B](../bench/evidence/shared-roi-planner-ab-candidate-scope/README.md)
- [Active ROI Planner 设计](docs/active-roi-planner-design.md)
- [Active ROI Planner 核心执法册](../test/activeRoiPlanner.test.ts)
- [Candidate Alias Resolver 设计](docs/candidate-alias-resolver-design.md)
- [Candidate Alias Resolver 核心执法册](../test/candidateAlias.test.ts)
- [Candidate Alias Resolver 发布覆盖执法册](../test/distCandidateAliasCoverage.test.ts)
- [Active ROI Planner Grounding Spine 集成执法册](../test/vlm.groundingSpine.test.ts)
- [Active ROI Planner 生产感知接线执法册](../test/autonomy.vlmWindowScope.test.ts)
- [预测残差桥接核心执法册](../test/predictiveResidual.test.ts)
- [预测残差桥接自主环执法册](../test/autonomy.predictiveResidual.test.ts)
- [预测残差桥接生产感知执法册](../test/autonomy.predictiveResidualPerception.test.ts)
- [预测残差桥接发布覆盖执法册](../test/distPredictiveResidualCoverage.test.ts)
- [Benchmark Integrity Gate 设计](docs/benchmark-integrity-gate-design.md)
- [Benchmark Integrity Gate 核心执法册](../test/benchIntegrityGate.test.ts)
- [Benchmark Integrity Gate 离线自检](../bench/integrity-gate.selftest.mjs)
- [Interface Repository 设计](docs/interface-repository-design.md)
- [Interface Repository 核心执法册](../test/interfaceRepository.test.ts)
- [Interface Repository 自主环集成执法册](../test/autonomy.interfaceRepository.test.ts)
- [Interface Repository 发布覆盖执法册](../test/distInterfaceRepositoryCoverage.test.ts)
- [Held-Out Interface Evolution Proposal 设计](docs/interface-evolution-design.md)
- [Interface Evolution 核心执法册](../test/interfaceEvolution.test.ts)
- [Interface Evolution 发布覆盖执法册](../test/distInterfaceEvolutionCoverage.test.ts)
- [Task State Ledger 核心执法册](../test/taskState.test.ts)
- [Task State Ledger 自主环集成执法册](../test/autonomy.taskState.test.ts)
- [Task State Persistence 设计](docs/task-state-persistence-design.md)
- [Task State Persistence 核心执法册](../test/taskStatePersistence.test.ts)
- [Task State Persistence 自主环与显式续跑执法册](../test/autonomy.taskStatePersistence.test.ts)
- [Task State Persistence 发布覆盖执法册](../test/distTaskStatePersistenceCoverage.test.ts)
- [Task State Evidence 设计](docs/task-state-evidence-design.md)
- [Task State Evidence 核心执法册](../test/taskStateEvidence.test.ts)
- [Task State Evidence 自主环集成执法册](../test/autonomy.taskStateEvidence.test.ts)
- [Task State Evidence 发布覆盖执法册](../test/distTaskStateEvidenceCoverage.test.ts)
- [Behavior Narrative 核心执法册](../test/behaviorNarrative.test.ts)
- [Behavior Narrative 工具锚点集成执法册](../test/autonomy.behaviorNarrative.test.ts)
- [Isolated Behavior Narrative Judge 设计](docs/behavior-narrative-judge-design.md)
- [Behavior Narrative Judge 核心执法册](../test/behaviorNarrativeJudge.test.ts)
- [Behavior Narrative Judge 发布覆盖执法册](../test/distBehaviorNarrativeJudgeCoverage.test.ts)
- [Observation Action Ledger 设计](docs/observation-action-ledger-design.md)
- [Observation Action Ledger 核心执法册](../test/observationAction.test.ts)
- [Observation Action Ledger 自主环与工具锚点执法册](../test/autonomy.observationAction.test.ts)
- [Observation Action Ledger 发布覆盖执法册](../test/distObservationActionCoverage.test.ts)
- [Observation Action Budget 设计](docs/observation-action-budget-design.md)
- [Observation Action Budget 核心执法册](../test/observationBudget.test.ts)
- [Observation Action Budget 自主环与工具锚点执法册](../test/autonomy.observationBudget.test.ts)
- [Observation Action Budget 内置策略消费执法册](../test/observationBudgetPolicy.test.ts)
- [Observation Action Budget 发布覆盖执法册](../test/distObservationBudgetCoverage.test.ts)
- [Observation Action Evidence Projection 设计](docs/observation-action-evidence-design.md)
- [Observation Action Evidence Projection 核心执法册](../test/observationActionEvidence.test.ts)
- [Observation Action Evidence Projection 自主环与工具锚点执法册](../test/autonomy.observationActionEvidence.test.ts)
- [Observation Action Evidence Projection 发布覆盖执法册](../test/distObservationActionEvidenceCoverage.test.ts)
- [Observation Action Persistence 设计](docs/observation-action-persistence-design.md)
- [Observation Action Persistence 核心执法册](../test/observationActionPersistence.test.ts)
- [Observation Action Persistence 续跑与工具锚点执法册](../test/autonomy.observationActionPersistence.test.ts)
- [Observation Action Persistence 发布覆盖执法册](../test/distObservationActionPersistenceCoverage.test.ts)
- [Hybrid Capability Router 设计](docs/hybrid-capability-router-design.md)
- [Hybrid Capability Router 核心执法册](../test/capabilityRouter.test.ts)
- [Hybrid Capability Router 自主环集成执法册](../test/autonomy.capabilityRouter.test.ts)
- [MCP Invocation Core 设计](docs/mcp-invocation-design.md)
- [MCP Autonomy Execution 设计](docs/mcp-autonomy-execution-design.md)
- [MCP Autonomy Execution 执法册](../test/mcpExecution.test.ts)
- [MCP Autonomy Execution A/B 纯核](../bench/mcpAutonomyExecutionBenchmarkCore.mjs)
- [MCP Autonomy Execution 探针](../bench/probe-mcp-autonomy-execution-ab.mjs)
- [MCP Autonomy Execution 注入式证据](../bench/evidence/mcp-autonomy-execution-injected-ab/README.md)
- [MCP Autonomy Real-Task 设计](docs/mcp-autonomy-real-task-design.md)
- [MCP Autonomy Real-Task A/B 纯核](../bench/mcpAutonomyRealBenchmarkCore.mjs)
- [MCP Autonomy Real-Task 探针](../bench/probe-mcp-autonomy-real-ab.mjs)
- [MCP Autonomy Real-Task 证据](../bench/evidence/mcp-autonomy-real-local-ab/README.md)
- [Model-Driven MCP/GUI Hybrid Policy 评估设计](docs/mcp-autonomy-hybrid-policy-design.md)
- [MCP Invocation Core 核心执法册](../test/mcpInvocation.test.ts)
- [MCP Invocation Adapter 执法册](../test/mcpInvocationAdapter.test.ts)
- [MCP stdio Transport 执法册](../test/mcpStdioTransport.test.ts)
- [MCP stdio 配对基准纯核](../bench/mcpStdioBenchmarkCore.mjs)
- [MCP stdio 真实本地进程探针](../bench/probe-mcp-stdio-ab.mjs)
- [MCP stdio 基准执法册](../test/mcpStdioBenchmarkCore.test.ts)
- [MCP stdio 回放执法册](../test/mcpStdioProbe.test.ts)
- [MCP stdio 真实本地进程证据](../bench/evidence/mcp-stdio-paired-ab/README.md)
- [Candidate Alias Resolver 设计](docs/candidate-alias-resolver-design.md)
- [Candidate Alias Resolver 核心执法册](../test/candidateAlias.test.ts)
- [Candidate Alias Resolver Spine 集成执法册](../test/vlm.groundingSpine.test.ts)
- [Candidate Alias Resolver 发布覆盖执法册](../test/distCandidateAliasCoverage.test.ts)
- [语义更新批仲裁闸设计](docs/semantic-update-arbitration-design.md)
- [语义更新批仲裁纯核执法册](../test/semanticUpdateArbitration.test.ts)
- [语义更新批仲裁自主环集成执法册](../test/autonomy.semanticUpdateArbitration.test.ts)
- [语义更新批仲裁发布覆盖执法册](../test/distSemanticUpdateArbitrationCoverage.test.ts)
- [并发语义更新仲裁 A/B](../bench/evidence/autonomy-semantic-update-arbitration-ab/README.md)
- [候选别名本地精炼修复设计](docs/candidate-alias-local-refinement-repair-design.md)
- [共享 ROI 显式别名配对纯核执法册](../test/sharedRoiBenchmarkCore.test.ts)
- [共享 ROI 显式别名探针执法册](../test/groundingSpineBenchmark.test.ts)
- [PG-5 语义中央凹 VLM A/B](../bench/evidence/semantic-fovea-vlm-ab/README.md)
- [PG-5 blur 模式 A/B](../bench/evidence/semantic-fovea-vlm-ab-blur/README.md)
- [encoded 坐标方言 A/B](../bench/evidence/semantic-fovea-vlm-ab-inset-encoded/README.md)
- [normalized 坐标方言 A/B](../bench/evidence/semantic-fovea-vlm-ab-inset-normalized/README.md)

## 2026-12-05 验证快照

- `npm run typecheck`：通过；
- `npm run build`：通过，`dist` 432 文件清单一致，content digest `f53116b253ed`；
- `npm test`：7253 tests / 7244 pass / 0 fail / 9 skipped；
- `npm run smoke:dist`：431 个 dist 模块 import 干净（1 个 CLI 入口按既有规则跳过）；
- `npm run verify`：通过；`bench:integrity` 自检 25/25，coverage gate 7253 tests / 7243 pass / 9 skipped，全局行覆盖 89.40%，`bench 89.63%`、`dist 67.82%`、`scripts 74.29%`、`src 96.32%`，跳过身份 9/9 在册；遍历注册表 1295/1295 文件在册，接线普查 774/774 豁免在册；
- 内置策略预算消费聚焦测试 81/81、发布聚焦测试 13/13 通过；候选别名纯核与探针聚焦测试 26/26 通过；`replayInputHold` 的 1 秒 TTL 夹具曾出现负载敏感失败，隔离 18/18 通过后已调整为 30 秒并重新完成全量 test/verify；
- Active ROI 四臂真实 VLM A/B（有本地证据）：84 个逻辑请求 / 27 次 canonical 网络请求 / 57 次缓存命中，原始命中 `0/12、5/12、5/12、5/12`，最终精炼均 `12/12`；唯一本地候选框优先级门把残差趟次从 12 降为 0，`residual` 与 `planned` 质量完全相同，实验记 **PASS（不退化）**、默认不变。零网络回放 digest 一致，详见 [Active ROI 四臂 A/B 证据](../bench/evidence/active-roi-planner-ab/README.md)。
- Active ROI 四臂真实 VLM A/B（`--no-local-evidence`）：48 个逻辑请求 / 12 次 canonical 网络请求 / 36 次缓存命中，不注入 UIA/本地框且不使用 ground-truth fovea 中心。当前帧佐证门在 12/12 观测中抑制已高置信覆盖的残差，四臂原始命中均 `0/12`、平均 IoU 均 `0.0852`、平均中心误差均 `81.72px`，实验记 **INCONCLUSIVE（无回退、无收益）**。门控消除了佐证前的质量回退，但未证明残差收益，默认不变。零网络回放 digest 一致，详见 [无本地证据 A/B 证据](../bench/evidence/active-roi-planner-ab-no-local/README.md)。
- 共享多目标 Active ROI 三臂真实 VLM A/B（`--shared-roi`，新鲜对照复跑）：83 个逻辑请求 / 45 次 canonical 网络请求 / 38 次缓存命中，四用例八目标、每例 3 轮。`planned` 产生 6 次真实共享 ROI 趟次，原始目标命中由 `active` 的 3/24 提升到 7/24、平均 IoU 由 0.1735 提升到 0.2517；但两臂均引入 0.1667 误检率，本地精炼后虽均 24/24 命中却未清除误检，实验记 **FAIL（原始收益但误检回退）**，共享 Planner 保持 opt-in、默认不变。本次对照 digest 为 `0855f2da…`，替代早期 `b5ba91ce…` 产物，详见 [共享 ROI A/B 证据](../bench/evidence/shared-roi-planner-ab/README.md)。
- 候选约束共享 ROI 三臂真实 VLM A/B（`--shared-roi --candidate-scope`）：83 个逻辑请求 / 45 次 canonical 网络请求 / 38 次缓存命中。原始目标命中 `0/24、3/24、7/24`；候选过滤各移除 `active` / `planned` 的 6 个非目标预测，候选层误检率降为 0 且目标命中/IoU 不变。最终三臂均 24/24 命中、平均 IoU 均 0.9722、误检率均 0；候选层比较均 improved、最终层均 tie，实验记 **PASS（消除误检回退且保留原始收益）**。零网络回放 digest 一致，默认不变，详见 [候选约束共享 ROI A/B 证据](../bench/evidence/shared-roi-planner-ab-candidate-scope/README.md)。
- 本地精炼充分性早停共享 ROI 真实 VLM A/B（`--shared-roi --local-sufficiency`）：36 个逻辑请求 / 12 次 canonical 网络请求 / 24 次缓存命中。三臂最终均 24/24 命中、平均 IoU 0.9722、平均中心误差 0.3169px、误检率 0；`active` 与 `planned` 各判定 12/12 观测充分并跳过 24 趟。相对新鲜对照，`active` 平均请求 −66.67%、token −8.15%、延迟 −68.88%，`planned` 分别 −65.71% / −10.30% / −73.05%；两次运行 36/36 个臂观测首趟回复逐字一致。因早停后 `sharedRoiPasses=0`，实验记 **INCONCLUSIVE（成本下降且最终质量不回退，但无共享收益资格）**。零网络回放 digest 一致，默认不变，详见 [充分性早停 A/B 证据](../bench/evidence/shared-roi-planner-ab-local-sufficiency/README.md)。
- 显式候选别名共享 ROI 真实 VLM A/B（`--shared-roi --candidate-scope --candidate-aliases-file`）：84 个逻辑请求 / 46 次 canonical 网络请求 / 38 次缓存命中，36/36 观测 applied。exact 层三臂均 0/24；别名候选层 `planned` 3/24，`active` / `planned` 误检率由 0.1667 / 0.0833 降至 0.0833 / 0.0417；alias→final 均 tie，实验记 **PASS（别名因子窄口径改善且无回退）**。最终命中仍为 0/24、0/24、3/24 且仍有误检，不能宣传为整体质量提升。零网络回放 digest 一致，默认不变，详见 [显式候选别名 A/B 证据](../bench/evidence/shared-roi-planner-ab-candidate-aliases/README.md)。
- 别名本地键修复共享 ROI A/B：同一 raw replies 上三臂最终命中提升到 24/24、20/24、22/24，平均 IoU 提升到 0.9722、0.8074、0.8916，三臂比较均 improved，实验记 **PASS**；零网络回放 digest 一致，详见 [本地键修复证据](../bench/evidence/shared-roi-planner-ab-candidate-aliases-local-key-fix/README.md)。
- 重复 canonical 合并共享 ROI A/B：合并 6 个重复组后 `active` / `planned` 命中与 IoU 改善，但误检率由 0.0833 / 0.0417 升至 0.1250 / 0.0833，实验记 **FAIL（误检率回退）**；零网络回放 digest 一致，生产默认保持关闭，详见 [重复合并证据](../bench/evidence/shared-roi-planner-ab-candidate-aliases-consolidated/README.md)。
- 研究来源、实施映射与证据边界见 [Frontier Computer-Use Research — 2026-12-07](frontier-computer-use-research-2026-12.md)。



