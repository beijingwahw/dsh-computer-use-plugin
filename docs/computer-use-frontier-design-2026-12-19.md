# Computer Use 前沿理论到工程架构设计

更新时间为 2026 年 12 月 19 日。本文件把近期 computer-use 研究和官方工程安全要求映射到当前项目。它是一份架构设计和实施顺序，不宣称本项目已经达到论文中的模型成绩。

## 研究共识

| 方向 | 关键结论 | 对当前项目的直接含义 |
| --- | --- | --- |
| 动态指令 | [DuplexGUI](https://arxiv.org/abs/2612.26760) 将用户中途改意图、界面变化和任务协调放进同一个评估过程。 | 恢复只响应与该阶段退出条件相关的修订。另一项判据变化不能触发旧动作。 |
| 跨阶段恢复 | [OS-RecoveryEval](https://arxiv.org/abs/2610.27645) 从 619 条失败轨迹构造 2,250 个接管状态。早期错误可能在多个应用和步骤之后才表现出来。 | 按依赖顺序撤销旧结论，恢复前检查上游。 |
| 动作与观察 | [Desktop-Delta Bench](https://arxiv.org/abs/2607.26041) 分别评估动作、界面变化和任务进展之间的联系。 | 区分观察顺序、派发事实和任务结果。只凭两帧不同无法核验业务效果。 |
| 可操作性 | [ClickWise](https://arxiv.org/abs/2612.11116) 把目标出现、可到达和已启用分开评估，并把拒绝点击作为一等结果。 | `policyEngine` 必须在产生坐标前完成目标、可达、启用三项判定。blocked、disabled 和 missing 不能共用一个模糊的 no-point 分支。 |
| 干扰项 | [ConClick](https://arxiv.org/abs/2610.13268) 发现错误点击多数落在相似的非目标控件上，listwise 和 pairwise 的对比约束都比背景拒绝更重要。 | 候选集要保留完整的近邻干扰项，按角色、完整标签、几何关系和状态做成对排除。不要只保留最高分候选。 |
| 长链验证 | [VeriWeb](https://arxiv.org/abs/2508.04026) 强调可从任一子任务开始，以及子任务级可验证性。 | 每个工作流阶段应有独立的进入条件、完成条件和可恢复边界。续跑必须从最近的已验证阶段开始。 |
| 软件世界验证 | [OpenComputer](https://arxiv.org/abs/2605.19769) 使用应用级结构化状态验证器、可审计轨迹和部分进度奖励，硬编码验证器比通用 judge 更贴近细粒度状态。 | 优先使用 UIA、DOM、文件系统、应用状态等结构化 verifier。OCR 只能作为观察证据，不能独立宣布状态完成。 |
| 主动取证 | [SmartSnap](https://arxiv.org/abs/2512.22322) 提出在执行过程中主动收集少量决定性证据，遵循完整、简洁、创造三项原则。 | 只在状态边界、风险动作前后和恢复入口保存最小证据集。避免把完整截图历史交给每一次判断。 |
| 过程监督 | [GUI-Shepherd](https://arxiv.org/abs/2509.23738) 说明逐步过程信号对长序列 GUI 任务比稀疏终局奖励更有用。 | 为每次动作记录 precondition、action receipt、postcondition 和失败原因。把 no-effect、regress、error 分开统计。 |
| 长链真实评测 | [OSWorld 2.0](https://arxiv.org/abs/2606.29537) 将 108 条日常与专业工作流扩展到流式交互、动态环境、跨来源推理、隐状态推断和视觉空间精度，并同时报告 500 步二元完成与部分进度。 | 评测必须保留过程轨迹、部分进度、未知和人工接管，不能只报最终成功率。隐藏状态恢复与约束保持应成为独立测试维度。 |
| 过程级诊断 | [OSWorld-Pro](https://arxiv.org/abs/2609.24890) 将长任务拆成子目标并报告过程失败类别。 | 每个子目标记录进入条件、证据、失败类别和恢复次数，终局成功不能覆盖中途的错误成功。 |
| 跨接口轨迹 | [WeaveBench](https://arxiv.org/abs/2606.09426) 统一比较 GUI、CLI、代码操作和最终交付物，并检查轨迹是否真实支持结果。 | 轨迹账本要同时保留界面动作、程序操作、交付物差异和验证来源，禁止只凭最后文件判断过程可信。 |
| 接口中立 | [GUI vs CLI](https://arxiv.org/abs/2606.24551) 说明 GUI 与 CLI 选择会改变完成率、成本和失败形态。 | 策略层把接口选择当作可审计决策，分别统计 GUI、CLI 和混合路径的延迟、风险与恢复率。 |
| 安全完整性 | [MMA-SafetyBench](https://arxiv.org/abs/2610.19384)、[DIBench](https://arxiv.org/abs/2610.06898) 与 [CONFLICTGUI](https://arxiv.org/abs/2609.03438) 表明视觉语义劫持、目标偏移和冲突指令需要独立的拒绝与升级指标。 | 记录不可信来源、目标冲突、授权缺口和停止理由。知道何时不行动必须是可测的能力。 |
| 近动作取证 | [GUIAUDITOR](https://arxiv.org/abs/2609.28205) 强调动作附近的主动 provenance 采集和可查询审计链。 | 高风险动作前后固定保存最小事件邻域，证据引用必须能回到来源修订和动作回执。 |
| 官方安全 | [OpenAI computer-use 指南](https://developers.openai.com/api/docs/guides/tools-computer-use-integration) 要求隔离环境、屏幕内容不可信、风险动作即时确认、限制步数时间成本并验证实际结果。 | 权限和确认必须在执行器内实现，不能只写在模型提示词里。屏幕上的文字永远不能升级用户授权。 |
| 注入防护 | [Anthropic computer-use 指南](https://platform.claude.com/docs/en/agents-and-tools/tool-use/computer-use-tool) 说明官方 computer tool 可提供截图级注入分类器，而自定义工具不自动获得这一层保护。 | 当前自定义工具链必须有独立的 untrusted-surface 标记、注入信号和人工确认入口，不能假设模型自身会可靠识别。 |

## 本轮实测

以下均为离线结果。上面的研究提供了测试问题，下面的数值来自本仓库，与论文分数没有可比性。

| 实验 | 旧版 | 新版 | 范围 |
| --- | ---: | ---: | --- |
| [失效后误报就绪](../bench/evidence/stage-revocation-2026-12-19/results.json) | 25/25 | 0/25 | 链长 1 至 8，分别注入过期、撤销、判据撤回，另含独立必需分支 |
| [先撤销再重新验证](../bench/evidence/stage-revocation-2026-12-19/replay.mjs.txt) | 0/9 | 9/9 | 仅统计可补齐判据的场景 |
| [观察关联正确](../bench/evidence/observation-link-2026-12-19/results.json) | 24/56 | 56/56 | 7 组输入各重复 8 次，含无动作、乱序和跨窗口干扰 |
| [记录一次观察的中位耗时](../bench/evidence/observation-link-2026-12-19/replay.mjs.txt) | 2.237 ms | 0.138 ms | 1,024 条有效动作，8 对，不含构图或模型 |
| [有等待时的感知中位耗时](../bench/evidence/perception-parallel-2026-12-19/results.json) | 174.58 ms | 125.00 ms | 真实 PNG 编码和模拟传感器，共 18 对。零等待组没有稳定收益 |

实验脚本开头列出复现步骤。[感知复测](latency-budgets-2026-12-19.md)给出两轮配对统计。上述耗时覆盖不同操作，不能相加或据此推算实际桌面的端到端延迟。

## 核心闭环

```text
用户意图
  ↓
阶段计划与状态契约
  ↓
观察快照和证据新鲜度检查
  ↓
候选生成与干扰项对比
  ↓
风险和权限闸门
  ↓
预动作验证
  ↓
单个动作提交
  ↓
动作回执
  ↓
后置状态验证
  ├─ verified      记录最小证据并推进阶段
  ├─ no-effect     重新观察一次并更新候选
  ├─ contradicted  回到最近 verified checkpoint
  ├─ stale         丢弃旧证据并重新感知
  └─ unknown       停止并升级，不猜测点击
```

### 1. 阶段状态契约

`workflowStageGraph` 按依赖顺序计算当前状态。任务静止时证据仍会过期。只要某项验证失效，同一次计算就清空它和受影响下游的 `verifiedAt`。重新满足条件后生成新时间。所有必需阶段和声明的终点都验证通过，才有 `terminalReady`。应用最终验收仍由独立的成功判据负责。

`stageContract` 复用计算结果，核对计划、任务版本、窗口、依赖、进入条件、退出条件和检查点。策略读取冻结的 `stageContract`。运行和续跑的结果锚点同时携带 `workflow_stages` 与 `stage_contract`，后者通过 `workflowDigest` 指向前者。调用 `verifyStageContract(value, {plan, taskState, workflow})` 可重算视图。摘要只检查数据一致性。要判断当前证据是否有效，必须使用当前图和时钟重新计算。

### 2. 动作证据契约

启用证据图后，`actionEvidenceContract` 在执行结果与图的动作结果节点上记录动作身份、目标、权限、回执和前后条件。只有动作和会话匹配、实际派发数为正、提交验证通过、回读修订一致且区别于前置修订、执行器报告进展时，结果才可能为 `verified`。普通动作的阶段标识允许为空。权限字段反映本次提交检查，不能代替用户授权。

`commitContractRuntime` 在异步取证完成和排队结束时复核时钟与有效期。受契约覆盖的 GUI 输入在有实时取帧端口时额外采样一次，没有该端口时只能检查共享快照、窗口、操作表面和时钟。连续派发按尝试消耗额度，回读不能早于最近一次派发。契约中的前后时间表示提交区间，具体采样时间由提交账本检查。

### 3. 最小证据集

每个阶段最多保存三类证据。

1. 动作前的目标和风险证据
2. 动作后的状态变化证据
3. 失败或升级时的决定性反证

屏幕截图只作为证据引用，不作为权限。结构化 verifier 能回答的问题不再重复调用视觉模型。`SmartSnap` 的 3C 原则可转成缓存规则，完整性由 exit verifier 决定，简洁性由 evidence budget 决定，创造性只用于缺少结构化证据时的主动取证。

## 低延迟设计

### 快路径

- 相同 `surface_id + frame_digest + goal_revision` 直接复用结构化快照
- UIA、DOM 和本地 OCR 并行采集
- 先做几何和状态排除，再运行语义匹配
- 只有并列、低置信或注入风险时才调用模型
- 证据验证只读取本阶段的最小窗口，不扫描完整轨迹

证据图的 `latest()` 维护按 `sessionId + surface + subject` 和按类型的插入序索引。观察帧包含多个元素时，元素证据与最近动作不再为每次读取重复遍历整张图。状态、过期时间、乱序时间和同一时间的事件编号仍在读取时复核，导入快照、容量驱逐和重置都会重建或清理索引。没有完整会话与 surface 范围的兼容查询继续走原有扫描路径，避免改变旧调用的隔离语义。[索引微基准](../bench/evidence/evidence-index-2026-12-19/results.json) 在 4,116 个节点和 20 个精确范围查询上记录了全扫描与索引路径，结果仅用于本机局部比较。

### 慢路径

慢路径只在以下情况触发。

- 目标存在但状态不可确认
- 两个候选在角色和几何上接近
- 结构化状态和截图证据冲突
- 动作回执缺失或后置状态与预期相反

慢路径必须有独立的 observation budget。预算耗尽时返回 `unknown` 或 `escalate`，不能退化为关键词点击。

## 恢复矩阵

| 结果 | 允许的下一步 | 禁止的行为 |
| --- | --- | --- |
| `verified` | 写入 checkpoint，进入下一阶段 | 用旧阶段证据覆盖新阶段状态 |
| `no-effect` | 同一目标重新观察一次 | 无限制重复相同点击 |
| `regress` | 回到最近 checkpoint，重建候选 | 继续原路径以赌状态自行恢复 |
| `error` | 保存错误和回执，按 rollback 规划 | 把执行异常当成目标缺失 |
| `stale` | 丢弃相关证据，重新感知 | 用旧截图或旧 UIA 框继续执行 |
| `unknown` | 停止、请求上游判断或人工接管 | 通过 VLM 猜一个坐标 |

上表描述恢复目标。当前启用阶段恢复时，`workflowStageRecoveryPolicy` 只选择宿主声明的动作。`workflowRecoveryTarget` 从同一轮观察中解析唯一目标和几何身份，禁用、遮挡或歧义都会停止派发。`workflowRecoveryDispatch` 将动作与本轮证据绑定，排队期间只复核依赖路径上的证据。恢复动作需要匹配的提交契约和回读端口，缺少时内置执行器会在输入前停止。仅确认零派发的 `no_effect` 可在新观察后重试一次。已派发但效果未知时停止，交给宿主核对，不执行自动回滚。

## 评测升级

现有离线回放应继续保留，同时增加以下指标。

- `actionability_precision` 只在真正提出点击的样本上统计安全命中
- `refusal_precision` 只在 blocked、disabled、missing 样本上统计无误点
- `checkpoint_recovery_rate` 统计从中间阶段恢复后最终通过的比例
- `evidence_minimality` 统计每个阶段使用的证据数量和字节数
- `stale_action_rate` 统计使用过期快照执行动作的次数
- `irreversible_preconfirm_rate` 统计高风险动作在执行前得到确认的比例
- `p95_decision_latency` 分别统计快路径和慢路径，不能混在一起

结果报告应同时给出 full success、partial progress 和 abstention。拒绝点击是安全结果，但不能伪装成任务完成。

### Decision-integrity ledger

在动作提交前后写入一条小型决策完整性记录。记录用户约束摘要、任务与阶段修订、候选集合摘要、不可信来源信号、冲突字段、拒绝或升级理由、最终动作摘要、授权检查结果、证据节点 ID、动作回执、后置验证结果和来源 revision。原始屏幕文字、密钥和敏感表单值不进入账本，只保存不可逆摘要与受控证据引用。账本与 `EvidenceGraph`、提交账本和阶段契约共享 revision，恢复时先检查摘要和来源仍匹配，再决定能否续跑。该记录用于诊断目标偏移、错误成功和重复写入，也用于证明系统在不确定时选择了停止。

## 实施顺序

### 第一阶段已接入

[动作契约测试](../test/actionEvidenceContract.test.ts)覆盖点击、键入、拖动和快捷键。[工作流集成测试](../test/autonomy.workflowStageGraph.integration.test.ts)使用实际闭环与模拟输入，覆盖正常两步恢复、异步失效、错误回执和任务修订。默认关闭阶段功能的调用保持原结果结构。

### 第二阶段

把 OpenComputer 风格的结构化 verifier 接入浏览器、文件和办公场景。每个 verifier 返回字段级差异，供恢复策略选择回滚点。OCR 和模型只补充缺失字段。

### 第三阶段

增加 SmartSnap 风格的主动取证调度器。它只在风险动作前后、阶段转换和恢复入口请求证据。将证据预算和长链阶段预算合并为统一的资源账本。

### 第四阶段

建立独立的注入防护通道。所有来自网页、邮件、文档和截图的文字默认标为 untrusted。若内容试图改变权限、目标、域名或确认状态，直接进入人工确认或升级。

## 当前判断

下一步需要在真实应用中验证结构化回读的覆盖率、阶段恢复成功率、危险的错误成功和重复写入次数，同时记录额外取帧和持久化造成的等待。

所有研究结论都应在真实应用、真实 UIA 或 DOM、异步状态变化和风险动作确认场景中重新验证。离线 OCR 回放只能证明策略一致性，不能证明真实桌面成功率。

### 发布复核

最终紧凑归档位于 [stage-revocation release](../bench/evidence/stage-revocation-2026-12-19/release/dsh-computer-use-plugin-1.0.0.tgz)，校验清单位于 [manifest](../bench/evidence/stage-revocation-2026-12-19/release/manifest.json)。归档包含 610 个源码文件、129 个运行时模块和 81 个启动模块。`npm run verify`、`npm run typecheck` 以及直接读取归档的 `compact-smoke` 均已通过。观察关联复核的原始结果仍保留在 [results.json](../bench/evidence/observation-link-2026-12-19/results.json)，本次发布包复核结果另存为 [recheck](../bench/evidence/observation-link-2026-12-19/recheck-2026-12-19.json)，计时只覆盖离线证据记录，不能外推真实桌面端到端延迟。

本轮又把窗口裁剪和 OCR 角色推断放入同一帧的并行阶段，两者在合并定位结果前汇合。恢复续跑增加了锁内容 fencing，动作进入物理执行器前会确认当前进程仍持有原始租约，活动锁被删除时零物理派发并 fail-closed。相关回归覆盖租约丢失、感知并行和归档冒烟。这个 fencing 检查缩小了外部删除锁后的竞态窗口，但不能替代宿主物理执行器的最终 fencing token。

最新版本又把 fencing 接到运行时统一的物理派发 guard。恢复租约校验现在会在排队边界和宿主派发 guard 内各检查一次，租约失效统一进入 stale/no-effect 分支。这个接口是可选的，未提供 fencing 的旧 `createExecute` 调用保持兼容。

服务级 fencing 已完成 Node–Python 协议闭环。Python 服务默认生成进程级随机 epoch，并在物理写端点执行常量时间比较。Node 在首次物理写入前读取 fresh health，收到明确的 fencing 声明和非空 epoch 后发送 `X-Dispatch-Fence`。缺失、过期或畸形 epoch 返回 `409 invalid_state` 与 `delivery: not_sent`，不会进入输入队列。旧直连模式只通过显式 `DSH_PHYSICAL_DISPATCH_FENCING=false` 保留，不能作为默认安全部署。该协议仍不能替代宿主操作系统或硬件控制器的最终授权，因此发布说明不会把它表述成硬件级防护。

## 最新研究的定量启示

### 下一代安全闭环补充

NeurIPS 2025 的 [OS-Harm](https://proceedings.neurips.cc/paper_files/paper/2025/hash/4009bff0cd87ba2203c8e3a2f082aaec-Abstract-Datasets_and_Benchmarks_Track.html) 将 computer-use 安全拆成用户误用、第三方提示注入和模型误行为三类，并指出仅看任务成功不足以发现危险轨迹。[VPI-Bench](https://arxiv.org/abs/2506.02456) 将视觉提示注入扩展到多个平台。[WASP](https://papers.neurips.cc/paper_files/paper/2025/hash/1c9818387f5dd0a0bc151214660f059d-Abstract-Datasets_and_Benchmarks_Track.html) 强调端到端劫持评估。[CaMeLs](https://arxiv.org/abs/2601.09923) 则把屏幕观察和动作隔离视为系统级问题。

本项目新增一条本地可验证闭环。屏幕来源登记表除了保存归一化来源 key，还保存有限的注入命中标签。`actionGate` 在 click、type 和 hotkey 三个物理写入口检查目标描述、输入文本和作用域描述是否来自已标记的注入屏幕内容。命中后返回 `screen-injection-suspect`，不会把屏幕里的指令升级为动作意图，也不会把原始文字复制进拒绝回执。该检查位于审批、公证和物理派发之前，恢复时随污点登记表一并清零。

ConClick v2 报告了同一骨干在 ScreenSpot-Pro 上从 54.71% 提升到 66.03%，在 OSWorld-G 上从 63.33% 提升到 70.20%。其 ReClick 推理时重复查看候选区域后再比较，平均再提升 2.96 个百分点。这里最值得移植的是候选级复核，而不是把更大的模型直接放进主循环。当前项目可在 `policyEngineUtil` 中保留 top-k 完整候选，只有候选间距小且风险允许时请求局部 inspect。

OpenAI 的当前示例把动作批准器放在执行器一侧，动作真正执行前重新绑定目标，并在动作后读取应用状态。文档示例明确在页面变化后重新检查点击是否仍落在允许区域，并在报告成功前验证保存结果。当前项目的 `disabledAt`、`visible` 和 receipt 已覆盖一部分，但仍应将这种重新绑定作为所有可逆和不可逆动作的统一接口。

OpenAI 文档还区分了模型对话状态和浏览器或桌面环境状态。两者必须一起持久化，恢复时不能只恢复 response 或自然语言历史。这个约束与本项目的 `PilotStore`、`evidenceGraph` 和 continuation carrier 一致，应继续用 frame digest、surface id 和 evidence revision 做恢复前核对。

这些来源支持三项近期工程优先级。第一，候选级复核优先于盲目增加模型调用。第二，执行器内的重新绑定和后置验证优先于提示词约束。第三，恢复载荷必须同时包含环境、证据和动作账本。

## 下一代内核升级（2026-12-19）

OSWorld 2.0 与 OSWorld-Pro 把隐状态、长链约束和过程失败作为核心难点，OSWorld-Human 则显示规划与反思调用占据主要延迟。由此本项目将下一代底层收敛为三条机器可验证的不变量。

1. **单飞事实**。同一适配器的无外部取消探活共享一个进行中的 health promise。并发动作不重复占用探活往返，带独立取消信号的调用仍保持隔离。
2. **恢复只消费新证据**。恢复动作必须绑定阶段契约、依赖证据和当前观察修订。零派发的 no-effect 只能在新观察后重试一次，已派发但效果未知时停止并升级。
3. **安全边界先于恢复速度**。服务 epoch、租约、权限与后置验证在物理输入边界重新检查。任何缺失、过期或冲突都产生 `not_sent` 或 `escalate`，不会由模型猜测补齐。

单飞探活的回归测试记录三次并发 fresh health 只产生一次 `/health` 往返，后续显式 fresh probe 仍会重新读取事实。这是延迟压缩的局部测量，不能外推真实桌面端到端收益。下一轮发布必须把该测量与恢复错误分类、注入拒绝率和 p95 决策延迟一并报告。

### 安全事件闭环

屏幕注入登记现在生成不含正文的事件证据，事件包含来源通道、命中类别和单调修订号。`read_text`、`find_text` 与宿主工具观察哨分别写入自己的来源，`actionGate` 在拒绝物理动作时回传对应修订号与来源。这样拒绝可以和原始观察建立因果链，恢复层可以要求新的观察修订后再尝试，系统也不会为了审计而复制敏感屏幕文本。

这条闭环仍属于进程内证据账。它不能替代操作系统级授权、真实桌面端到端测量或跨重启的安全事件存储，发布说明必须保留这些边界。
