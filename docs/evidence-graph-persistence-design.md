# Evidence Graph 持久化与跨任务修复设计

## 定位

为 `EvidenceGraph` 增加默认关闭的版本化快照存取与显式跨任务修复关系。持久化只恢复观察证据和因果边，不恢复授权、审批、物理租约或完成权；跨任务修复只允许宿主显式调用，绝不按文本相似度自动污染其他任务。

## 研究依据

OSWorld 2.0 / OS-Omni 的长程失败模式要求跨帧、跨会话保留状态失效与修复关系；Agent S4 强调接口/状态工件必须版本化、可回滚、可验证。本增量把已有内存 Evidence Graph 升级为可原子持久化、可校验恢复、可显式跨任务修复的证据基座。

## 快照契约

- 信封版本 `1`：`{ version, savedAt, graph: { nodes, edges, stats }, digest }`。
- `digest` 为 canonical JSON 的 SHA-256；用于损坏检测，不冒充来源认证或 HMAC。
- 保存复用 `durableWalWriteFileAtomic`：临时文件、`fsync`、原子 rename、目录 fsync 能力诚实回报；写入权限尽力收紧。
- 加载校验版本、摘要、节点/边容量、封闭枚举、ID 唯一性、有界字符串/数值、边端点存在、自环禁止、时间与 TTL 一致性。
- 任一结构性错误整档拒绝，绝不半水合；坏档不覆盖，后续保存可显式替换。
- 恢复保留节点/边 ID 与插入顺序，重置计数器；容量仍由 `EvidenceGraph` 构造函数上限约束。

## 跨任务修复契约

`repairCrossTask` 为显式只读图上的写操作，约束：

- 两端节点必须存在且 subject、surface 完全一致；
- session 必须不同，防止同任务普通更新被误标为跨任务修复；
- 原因节点时间不得早于目标节点；
- 关系只允许 `invalidates` 或 `supersedes`；
- 目标必须为 active/conflicted/stale；已终局节点不重复改写；
- 写边同步把目标置为 `invalidated` 或 `superseded`，理由有界且不得包含原始秘密；
- 不提供“自动寻找相似任务并失效”的 API。

## 自主环接线

- 新配置 `autonomyEvidenceGraphPersistence` 缺省 `false`，`autonomyEvidenceGraphPath` 缺省空；仅在 `autonomyEvidenceGraph` 开启且路径非空时构造 store。
- `buildAutonomyStack` 构造或保留显式注入的 store，并在栈构造时加载快照。
- `runAutonomousLoop` 在 run 结束保存快照；保存失败只记录 sidecar 状态，绝不改变动作、审批、新鲜度、surface、lifecycle、验证或完成判定。
- 显式注入的 graph/store 优先于配置构造。

## 安全与证据边界

- 快照只包含 Evidence Graph 已净化节点/边；不新增 payload、typed text、路径、令牌或截图。
- 路径由宿主配置，文件权限尽力收紧；digest 防损坏，不防能写文件的攻击者。
- 持久化与跨任务修复都不替代独立 Final-State Observer、Verifier Ensemble 或任何安全门。
- 第一版只证明确定性往返、坏档拒绝与显式修复因果；不宣称 OSWorld/OS-Omni 实战收益。
