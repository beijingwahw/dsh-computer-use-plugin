# Input-Hold Recovery Evidence Graph Projection

## 动机

Durable input-hold recovery gate 已经在 `expiry-unverified` 的新鲜同 host surface 物理核对通过后允许自主环继续派发，但 Evidence Graph 只记录普通感知、动作、终局与 Action Lifecycle recovery，没有记录“租约历史未闭合、但本次物理 active holds 已为空”的恢复事实。

这导致审计无法从证据图追溯输入租约恢复审查，也无法区分普通无租约运行与经历过 `expiry-unverified` 物理复核的运行。本设计把该事实作为默认关、只读、fail-soft 的 Evidence Graph 投影接入，不改变 gate、WAL 或派发行为。

## 非目标

- 不自动 release、release-all、重试获取或补偿输入租约。
- 不修改 hold WAL、锁、owner token、active holds 或 audit。
- 不把 TTL 到期、空截图或图节点当作物理释放证明。
- 不记录 raw hold id、key/mouse target、异常全文、URL、OCR 或路径。
- 不新增配置开关；仅在既有 Evidence Graph 注入存在时投影。
- 不把投影节点当作任务成功 oracle。

## 证据契约

新增 `EvidenceKind='input-hold-recovery'` 与纯适配器 `recordInputHoldRecoveryEvidence(graph, recovery, context)`：

- 只接受 `InputHoldRecovery.classification='expiry-unverified'`，因为只有该分类会进入新鲜物理复核并允许继续派发。
- 严格要求 `IHL-<32 hex>` lifecycle id、16 位 `targetDigest`、可选 16 位 `holdRef`、合法 TTL/expiry/reason code、`host:0` surface 与有序时间。
- context 必须提供 `observationNodeId`；观察必须是同 session、同 `host:0` surface 的 `observation`，且 `observation.at >= recovery.lastAt`。否则返回 null，不创建无物理复核背书的节点。
- 节点只保存封闭字段：lifecycle id、classification、recommendedAction、kind、targetDigest、holdRef、TTL/expiry/reason code、firstAt/lastAt 与 `physicalReview='empty-active-holds'`。
- `sourceRef` 为 `durable-wal:<lifecycleId>`，不包含 raw lease 或 target。
- 仅在新鲜观察存在时添加 `input-hold-recovery → observation follows` 因果边。

## 自主环接线

`autoPilot.reviewInputHoldRecoveryPerception` 在 `reviewAutonomyInputHoldRecovery` 返回 ok 后、清空 pending 前：

1. 读取当前 session 与 canonical host surface 的最新 observation 节点。
2. 对每个 pending `expiry-unverified` 记录投影。
3. 图查询、节点写入或边写入异常全部吞掉，不改变 gate 结果、策略或派发。
4. Android surface 不产生 host 租约投影；未知 surface 仍按既有 gate fail-closed。

## 可证伪验收

- 旧代码下新 adapter 导出与 EvidenceKind 不存在，测试在导入/类型层失败。
- 新实现下，新鲜同 surface 空 active-holds 复核产生一个 `input-hold-recovery` 节点与 `follows` 边。
- 旧帧、错 session、错 surface、released、畸形 id/digest/reason 不产生节点或因果边。
- raw hold id、target 与异常文本不进入图快照。
- Evidence Graph 故障不阻断自主环派发。
- 默认无图时零新增节点、零输出变化。

## 边界

本版只补输入租约恢复审查的证据可追溯性，不修改 WAL、不自动释放、不把空 active holds 写成 `released`，不证明真实跨平台 GUI hold E2E、广泛任务成功率提升或同业最优，最高目标仍未达成。

## 实施结果与验证（2026-12-04）

首版已落地：

- `EvidenceGraph` 新增 `input-hold-recovery` kind。
- `recordInputHoldRecoveryEvidence` 只接受 `expiry-unverified`、canonical `host:0`、封闭合法元数据与新鲜同 session 观察；节点只保存 digest/ref/TTL/reason 等封闭字段，并添加 `follows` 因果边。
- `autoPilot` 在新鲜空 active-holds 复核通过后、清空 pending 前投影；图查询/写入/边异常全部 fail-soft，不改变 gate、策略或派发。
- 新增纯核与自主环集成执法，覆盖新鲜/旧帧、错 session/surface、released、畸形 id/digest/ref/reason、raw 秘密隔离与图故障。

最终执法：

- 聚焦 graph/adapter/autonomy：**31/31**。
- 完整 Node：**6868 tests / 6859 pass / 0 fail / 9 skipped**（121585.0054ms）。
- 完整 Python：首轮一个既有 HID 计时用例波动失败，隔离复跑 **1/1** 通过，随后顺序全量 **1295 tests OK（2 skipped）**（31.299s）。
- typecheck：PASS。
- build：**408 files / 7284 KiB**，contentDigest **`2f77d8448765`**。
- 源码 smoke：**406 modules**；dist smoke：**407 modules + 408 hashes**，全部一致。
- 遍历 **1196/1196**；wiring **768/768**；cycle **0 value-only cycles**（15 个 type-only SCC）；discard **30/30**；genesis **虚报/实跑异常 0 条**；`git diff --check` 通过。

本版只证明输入租约恢复审查可追溯地与新鲜物理观察建立证据因果，不修改 WAL、不自动释放、不把空 active holds 写成 `released`，不证明真实跨平台 GUI hold E2E、广泛任务成功率提升或同业最优，最高目标仍未达成。
