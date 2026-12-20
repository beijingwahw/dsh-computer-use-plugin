# Durable Input Hold Lifecycle Design

## 定位

`hold_key` / `hold_mouse` 不是原子动作：它们制造一个跨调用、跨步骤、直到显式释放或 TTL 到期才消失的物理租约。当前直接工具、自主环与 replay 都缺少“租约生命周期”记录：

- 直接 `inputHoldTools.ts` 只有 Action Gate 与 `toolOk/toolErr`，没有 Action Lifecycle、durable WAL 或恢复关联；
- 自主环 `runtime.ts::handleInputHold` 只在内存 `ownedHoldIds` 跟踪，进程崩溃后无法知道哪个键/鼠标键仍被按住；
- replay 虽把 hold 步包进普通 Action Lifecycle，但获取后立即 settlement，语义上把“仍按住的租约”误记为已闭合；崩溃在 acquire 与 release 之间时，恢复查询看到的是 settled，而不是未释放危险状态；
- Python 服务端有 128 条内存 audit 与 TTL 兜底，但 Node 崩溃不会重启服务，物理键/按钮最多可能继续保持 120 秒。

这是剩余物理动作覆盖中最高杠杆的正确性与安全缺口：其他未覆盖动作（move_mouse、switch_*、open_url、shape_environment）大多是一次性状态变化，input hold 则具有持续副作用、有限容量、显式终局和崩溃后的不确定物理状态。

## 目标

新增默认关闭的 **Durable Input Hold Lifecycle**，把每次 hold 获取、释放、批量释放、TTL 到期与释放失败变成可关联、可恢复、秘密安全的持久事实；不改变现有 TTL、Action Gate、服务端租约或默认输出。

## 非目标

- 不自动重放、自动获取、自动释放或补偿任何 hold。
- 不把 TTL 到期当作“已证实释放”；只有服务端明确回执或独立观察才能确认终局。
- 不持久化 raw hold_id、原始按键序列、鼠标轨迹、typed text、URL、OCR、路径或异常全文。
- 不改变现有 Python 服务端租约语义、容量 8、TTL 1..120000ms 与 shutdown cleanup。
- 不在功能关闭时增加 WAL 行、journal marker、工具输出字段或额外服务调用。

## 现状审计

| 面 | 已有能力 | 缺口 |
| --- | --- | --- |
| 直接 hold 工具 | 参数/TTL/Action Gate、服务端 lease、TTL、内存 audit | 无 lifecycle/durable WAL；崩溃后 Node 不知道 active lease |
| 自主环 | `ownedHoldIds`、run-end release、TTL 兜底 | 仅进程内状态；无持久 acquire/release 关联 |
| replay / skill / sandbox | hold 步可重放、失败清理、普通 lifecycle | 获取即 settled；未释放租约不会留 interrupted recovery |
| 服务端 | 物理 down/up、TTL expiry、128 条 audit、shutdown release | audit 非持久；Node 崩溃后只能靠 TTL |
| recovery query | action lifecycle 中断分类 | 不认识 hold lease 的获取/释放/过期状态 |

## 架构决策

### 1. 独立 hold 事件，不污染普通 Action Lifecycle

新增封闭 WAL 事件族 `INPUT_HOLD_EVENT`，复用现有 journal WAL 哈希链、genesis HMAC、轮转与 strict WAL 能力：

```ts
type InputHoldEventType =
  | 'acquire-intent'
  | 'acquired'
  | 'release-intent'
  | 'released'
  | 'release-failed'
  | 'expiry-observed'
  | 'release-all-intent'
  | 'release-all-completed';

interface DurableInputHoldEvent {
  v: 1;
  holdLifecycleId: string;       // IHL-<32 hex>
  event: InputHoldEventType;
  at: number;
  kind: 'key' | 'mouse';
  targetDigest: string;          // SHA-256(target).slice(0,16)
  holdRef?: string;              // SHA-256(hold_id).slice(0,16)
  ttlMs?: number;
  expiresAt?: number;
  reasonCode?: string;
  surface: 'host:0';             // input holds are host-only
}
```

约束：

- `hold_id` 永不落盘；`holdRef` 只用于关联服务端 audit/active holds 的摘要匹配。
- `targetDigest` 只保存键名/鼠标键摘要，不保存原始 target。
- `acquire-intent` 必须在物理 down 前同步写入；失败则拒绝获取。
- `acquired` 必须携带 `holdRef`、TTL 与到期时间；写入失败时不得重试获取，返回“物理状态不确定 + TTL 兜底 + 人工/服务端核对”。
- `release-intent` 在物理 up 前写入；`released` 只在服务端明确 `released:true` 或 `already_released` 后写入。
- `release-failed` 保留未闭合状态，绝不伪装成功。
- `release-all-completed` 只记录数量与 reason code，不记录 raw hold ids。

### 2. Hold 状态机与恢复分类

新增纯核 `src/inputHoldLifecycle.ts`，有界状态机：

```text
idle → acquiring → held → releasing → released
              ↘ release-failed ↗
held → expiry-unverified
acquiring → acquire-unknown
releasing → release-unknown
```

恢复分类与建议：

| 分类 | 含义 | 建议 |
| --- | --- | --- |
| `acquire-unknown` | intent 已落盘，未确认 acquired | 查询 `input_holds` / `input_hold_audit`，禁止盲目重试 |
| `held` | acquired 后无终局且未到 TTL | 显式 release 或等待 TTL；不得自动重放 |
| `expiry-unverified` | 已过 expiresAt 但无 release/expiry 回执 | 查询服务端 active holds；不得宣称已释放 |
| `release-unknown` | release-intent 后无终局 | 查询服务端状态；必要时人工处理 |
| `release-failed` | 服务端明确释放失败 | 人工/重试释放，不能报告成功 |
| `released` | 明确终局 | 关闭 |
| `orphan` / `duplicate` / `incomplete` | 完整性异常 | fail-closed，人工复核 |

恢复查询只读，不获取锁、不修改 WAL、不调用物理 API。

### 3. 工具与自主环接线

新增 `actionSpineInputHoldLifecycle=false`，只有 `actionSpineLifecycle=true` 且 `actionSpineLifecycleDurable=true` 时有效：

- `hold_key` / `hold_mouse`：gate 通过后写 acquire-intent，物理获取后写 acquired；输出追加可选 `state_anchor.input_hold`。
- `release_hold` / `release_all_holds`：写 release-intent 与明确终局；输出追加可选摘要。
- `input_holds` / `input_hold_audit`：保持只读，可返回 hold lifecycle 关联摘要，但不修改状态。
- 自主环 `handleInputHold` 使用同一 lifecycle；run-end cleanup 写 release 终局，崩溃则由 recovery query 披露。
- replay / skill / sandbox：hold acquire 不再立即普通 settlement；由宏级 hold 状态机跟踪，失败清理或显式 release 才闭合。普通 Action Lifecycle 对 hold 步只记录调用边界，不替代租约终局。

### 4. 秘密安全输出

可选锚点只包含：

```json
{
  "input_hold": {
    "lifecycle_id": "IHL-...",
    "hold_ref": "0123456789abcdef",
    "kind": "key",
    "state": "held",
    "ttl_ms": 30000,
    "expires_at": 1700000030000,
    "disposition": "release-required"
  }
}
```

禁止出现 raw hold_id、target、keys、typed text、URL、OCR、路径、owner token 或异常全文。

### 5. 默认关与兼容

- 默认关：直接工具、自主环、replay、sandbox 全部走旧路径，零新增 WAL/输出/服务调用。
- 旧 WAL 无 `INPUT_HOLD_EVENT`：读取器忽略，不影响 action lifecycle 恢复。
- 服务端 audit/active holds 仍可独立使用；新 lifecycle 只是额外关联层。
- 功能开启但 durable 不可用：在物理 down/up 前 fail-closed。

## 失败与边界

| 情况 | 行为 |
| --- | --- |
| acquire-intent 写失败 | 零物理 down |
| acquired 写失败 | 不重试；报告不确定，保留 TTL 兜底 |
| release-intent 写失败 | 零物理 up，租约保持到原 TTL |
| release 回执失败/异常 | 记 release-failed/unknown，不报告成功 |
| TTL 到期无回执 | expiry-unverified，不宣称释放 |
| Node 崩溃 | 重启 recovery query 列出 held/unknown，建议服务端核对 |
| 服务端重启 | 旧 lease 可能已消失，但 Node 无明确回执时仍不自动判定 released |
| WAL 损坏/截断/驱逐 | fail-closed，不把不完整历史当安全 |
| Evidence Graph 故障 | 不影响 hold lifecycle 主链 |

## 可证伪验收标准

### 直接工具

- 默认关时 hold/release 输出逐字节旧形状，WAL 零新增行。
- acquire 顺序严格为 `acquire-intent → physical down → acquired`。
- acquire-intent 失败时服务端 holdKey/holdMouse 零调用。
- acquired 写失败时不重复调用 hold，输出含不确定状态与 TTL。
- release 顺序严格为 `release-intent → physical up → released`。
- release-intent 失败时服务端 release 零调用。
- release 失败/异常不返回成功，恢复分类为 release-failed/unknown。
- raw hold_id、target、异常全文不出现在 WAL、journal marker 或工具输出。

### 自主环与 replay

- 自主环 hold 获取/释放写同一 IHL id；run-end cleanup 写明确终局。
- replay acquire 后不写普通 settled；release/失败清理后才闭合 hold lifecycle。
- 宏中断时已获取未释放的 hold 出现在 recovery query，不出现“已 settled”假象。
- sandbox host replay 的 hold 步骤与直接工具共享同一事件契约。

### 恢复与安全

- 真实子进程写 acquire-intent/acquired 后 SIGKILL；重启查询返回 `held` 或 `expiry-unverified`。
- 查询前后 WAL、锁目录、服务端 active holds 与 audit 字节不变。
- `input_holds` 的 holdRef 可与 WAL 关联，但原始 id 不进入持久层。
- WAL 损坏、截断、orphan、duplicate、incomplete 全部 fail-closed。
- 完整 Node/Python、typecheck、build、smoke、traversal、wiring、cycle、discard、genesis、diff 全绿。

## 实施顺序

1. 新增 hold 事件 schema、纯状态机与恢复分类测试。
2. 接入 journal WAL 与只读 recovery query。
3. 迁移直接 hold 工具与自主环 handleInputHold。
4. 调整 replay/skill/sandbox 的宏级 hold 跟踪，消除 acquire 即 settled。
5. 增加真实子进程 crash/restart 测试与全量治理验证。

## 暂缓项

- 自动释放崩溃后的 hold 需要独立安全策略；本设计只披露与建议。
- 跨主机 hold 迁移超出本机 WAL 范围。
- 真实 Linux/macOS/Android GUI hold E2E 仍需对应设备与 runner。

## 实施结果与验证（2026-12-04）

首版已落地，默认关保持旧路径：

- `src/inputHoldLifecycle.ts`：封闭事件 schema、秘密安全关联、纯有界恢复状态机；`release-all` 校验 intent/completed 身份与数量，orphan 或数量不足不伪造终局。
- `src/inputHoldRecovery.ts`：只读、有界、可按分类过滤的恢复查询，不获取锁、不改 WAL、不调用物理 API。
- `src/inputHoldDurability.ts`：直接工具与自主环共享 acquire/release/release-all 编排，intent 失败零物理调用，acquired/release 终局失败不盲目重试。
- `src/replayInputHold.ts`：replay/skill/sandbox 宏级租约 tracker；acquire 不立即普通 settlement，显式 release 或 halt cleanup 才闭合。recorded-id 别名以宏起点 active holds 为保护基线，sandbox 对象执行器每次宏调用重置 tracker。
- `src/tools/observabilityTools.ts`：`execution_recovery` 只在 `actionSpineInputHoldLifecycle=true` 时读取并输出 input-hold 恢复段；默认关保持旧形状。
- 直接工具、自主环、replay、run_skill、sandbox 对象/函数执行器均只透传真实 receipt；raw hold id、target、keys、URL、OCR、路径与异常全文不进入 WAL 或 durable anchor。

聚焦执法：

- replay/sandbox durable input-hold：**18/18**。
- 真实子进程 SIGKILL/restart：**1/1**；查询返回 `held` / `release-required`，WAL、stale lock/owner、active-holds 与 audit 夹具字节不变，物理读取零调用。
- 扩展 input-hold/replay/sandbox/compensation 回归：**109/109**。
- 完整 Node：**6828 tests / 6819 pass / 0 fail / 9 skipped**（129271.2455ms）。
- 完整 Python：**1295 tests OK（2 skipped）**。
- typecheck：PASS。
- build：**406 files / 7267 KiB**，contentDigest **`f292e1d59b3f`**。
- 源码 smoke：**404 modules**；dist smoke：**405 modules + 406 hashes**，全部一致。
- 遍历 **1189/1189**；wiring **768/768**；cycle **0 value-only cycles**（15 个 type-only SCC）；discard **30/30**；genesis **虚报/实跑异常 0 条**；`git diff --check` 通过。

边界：本版证明进程崩溃后的租约事实关联、隔离与只读恢复，不模拟真实断电；Windows 目录 fsync 仍诚实降级为 file-fsync。没有真实 Linux/macOS/Android GUI runner 或设备，因此不宣称跨平台真实 hold E2E、广泛任务成功率提升或同业最优。
