# Task State → Evidence Graph 因果投影设计

## 定位

将 `TaskStateLedger` 的有界长程状态投影为 `EvidenceGraph` 的因果节点与边，使目标规格、语义修订、失效、动作、检查点与修复关系可跨帧、跨任务查询。投影是默认关闭的观察 sidecar，不替代 `GoalStateMachine`、独立 Final-State Observer、验证器或任何安全门。

## 研究依据

OSWorld 2.0 与 OS-Omni 的主要失败模式是隐式状态丢失、动态更新后旧证据复用、终局检查点不一致。Agent S4 强调接口/状态工件必须版本化、可回滚、可留出验证。本增量把任务状态从“结果快照”升级为“有因果来源的状态图”。

## 投影契约

- 新配置 `autonomyTaskStateEvidence` 缺省 `false`；仅在 `autonomyTaskStateLedger` 与 `autonomyEvidenceGraph` 同时开启时构造投影器。
- `TaskStateEvidenceProjector` 持有 per-stack 投影游标与节点引用；`reset()` 在每次自主 run 开始时清空游标，不删除图中历史。
- 根节点使用 `task-state` kind，subject 为 `task-state:<session>:<surface>`；每次 revision 产生新节点，旧根 `supersedes`。
- 判据、约束、事实、动作、检查点与事件使用稳定 subject 和版本化 scope；内容/状态变化产生新节点，旧节点按 `supersedes`、`invalidates` 或 `follows` 关联。
- 动作只投影 `kind / targetLabel / outcome / riskTier / physicalDispatches / at`，绝不投影 payload、typed text、路径或令牌。
- 根节点只保存目标长度、phase、step、revision、时间、统计与终局状态；判据/约束文本沿现有 Task State 秘密安全边界裁剪。
- 检查点按 index 链接当前判据节点：pass → `supports`，fail → `contradicts`，error/pending 不伪造支持关系。
- 语义更新事件与失效节点形成 `invalidates` 因果边；恢复/重新激活状态通过 `derived-from` 或 `follows` 保留修复关系。
- 图中节点被容量驱逐后，投影器下次检测到引用失效并重建，不伪造旧边。

## 自主环接线

- `buildAutonomyStack` 构造或保留显式注入的 projector，并与 ledger/graph 同源共享。
- `runAutonomousLoop` 在 ledger begin 前 reset projector；在 sync、semantic update、step、final-state 后投影最新快照。
- 投影异常全部吞掉，绝不改变动作、审批、新鲜度、surface、lifecycle、验证或完成判定。

## 安全与证据边界

- 投影不读取物理状态、不调用模型、不执行工具。
- 预测、任务状态与观察事实保持不同 kind/source；任务状态不能升级为独立终局证据。
- 第一版只证明确定性因果投影、失效/修复链接与跨 session 查询能力，不宣称 OSWorld/OS-Omni 实战提升。
- 跨任务自动失效与持久化回放留在后续增量；当前共享图注入已支持跨任务因果查询。
