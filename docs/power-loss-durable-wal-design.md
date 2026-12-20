# Power-Loss Durable WAL and Single-Writer Recovery Design

## 定位

Durable Action Lifecycle Journal 已把 intent、boundary 与 settlement 写入同步 `appendFileSync` WAL，并可从保留代重建中断生命周期。但当前保证仍止于“交付 OS”：WAL 文件没有 `fsync`，genesis/key 创建与轮转 rename/unlink 没有目录同步，进程重启后 `walTip/walSeq` 不从磁盘续接，且没有跨进程单写者约束。两个插件进程共享同一 `journalPath` 时可能交错追加、重复序号并断链；轮转中崩溃可能留下缺代或半轮转状态。

本设计选择下一项执行完整性升级：**可选的文件级/目录级持久 WAL + 跨进程单写者租约 + 启动接管/轮转救砖**。它保持现有 `appendPreDispatch` 与 durable lifecycle 默认路径不变，只为显式开启的 strict 模式增加持久性与并发保证。`actionSpineLifecycleDurableFsync=false`、`actionSpineLifecycleDurableSingleWriter=false` 缺省关闭。

## 审计结论

| 面 | 现状 | 严格模式缺口 |
| --- | --- | --- |
| WAL 追加 | `appendFileSync` 同步写页缓存 | 进程崩溃可恢复；断电/主机崩溃可能丢行 |
| genesis/key | `writeFileSync(..., wx)` + 权限收紧 | 文件内容与目录项未 fsync，断电后 key 可能缺席而 WAL 仍在 |
| 轮转 | `unlink .2 → rename .1→.2 → rename current→.1` | 无事务意图文件；任一步崩溃留下不确定代序 |
| 重启续链 | `walTip=GENESIS`、`walSeq=0` | 同路径重启后新行 seq 非单调、prev_wal 断链 |
| 多进程 | 无锁 | 双写可交错行尾、重复 seq、破坏哈希链 |
| 尾行 | reader 隔离坏行 | 写端不修复无换行半行，继续追加会污染后续行 |
| 平台持久性 | 未区分 | Windows 目录 fsync 能力与 POSIX 不同，不能统一宣称 power-loss safe |
| 崩溃测试 | 纯进程内故障注入 | 缺真实子进程 SIGKILL、重启续链、并发抢锁与轮转中断夹具 |

结论：最高杠杆不是再增加事件类型，而是让已有 WAL 在**断电语义、并发写入与重启接管**上成为可信事实源。否则严格审计仍建立在“磁盘恰好完整”的隐含假设上。

## 非目标

- 不把 `appendFileSync` 或单次 `fsync` 夸大为所有平台上的断电保证。
- 不自动重放中断动作、不自动审批、不自动结算、不自动补偿。
- 不修改旧 `AUDIT_PRE` schema、旧 WAL 读取结果或默认 journal 行为。
- 不引入网络锁、分布式锁或新的原生依赖；首版采用同机文件系统租约。
- 不在 strict 模式下静默降级为无锁或无 fsync；能力不足必须显式回执。
- 不把主 JSONL 组提交升级为逐行持久；strict 只覆盖 WAL 及其元数据。

## 架构决策

### 1. 显式持久等级，而非一个含糊的 durable 开关

在 `actionSpineLifecycleDurable=true` 之上新增三个独立开关：

- `actionSpineLifecycleDurableFsync=false`：strict 写路径使用显式 `open/write/fsync/close`，genesis/key 创建后 fsync 文件；POSIX 对创建/rename/unlink 后 fsync 父目录。
- `actionSpineLifecycleDurableSingleWriter=false`：strict 写路径在首次追加前获取同机单写者租约，启动时接管 WAL 链尖与序号，释放随 journal reset/unload 执行。
- `actionSpineLifecycleDurableStaleRecovery=false`：仅当 owner PID 已死亡且租约超龄时，允许以 owner token 原子隔离旧锁；默认仍对残留锁 fail-closed。

组合语义：

| fsync | single-writer | 保证 |
| --- | --- | --- |
| false | false | 现有 OS-delivery 语义，完全兼容 |
| true | false | 文件级持久；仍要求调用方保证同路径单写者 |
| false | true | 跨进程互斥与重启续链；不承诺断电持久 |
| true | true | strict：文件持久 + POSIX 目录持久 + 单写者 + 启动救砖 |

Windows 目录 fsync 若无法通过 Node fs 实现，strict 返回 `directory-fsync-unsupported`，保留文件 fsync 与锁，但能力报告不得声称完整 power-loss safe。部署方可显式接受该降级；默认关闭时零行为变化。2026-12-04 本机实测：Node `v24.21.0` / `win32` 可以 `openSync(directory, 'r')` 并关闭句柄，普通文件 `writeSync + fsyncSync` 成功，但对目录句柄调用 `fsyncSync` 返回 `EPERM: operation not permitted, fsync`。因此当前 Windows 能力边界固定为 `file-fsync`，不重试、不伪报 `directory-fsync`。

### 2. 同目录原子锁目录 + owner token

严格写锁使用 `<journal>.wal.write.lock/` 目录：

- `mkdirSync(lockDir)` 原子获取；失败 `EEXIST` 即 busy，不轮询抢占活锁。
- 锁内 `owner.json` 保存 `{v, owner, pid, createdAt, bootId}`，`owner` 为 128-bit 随机数。
- 写 owner 时 `wx + writeAll + fsync + close`，随后尽力 fsync 锁目录。
- 正常释放只在 owner token 完全匹配时删除 owner 并 `rmdir`；不按 PID 或时间强制删除活锁。
- 残留锁默认 fail-closed。只有显式 `staleLockRecovery=true` 才进入救砖程序。

救砖程序：

1. 读取 owner；PID 不存在且锁年龄超过阈值才视为 stale。PID 复用或状态不明一律 fail-closed。
2. 以 token 命名把锁目录原子 rename 到 `<lockDir>.stale.<token>`，绝不直接 unlink 原锁路径。
3. rename 后复查被搬迁 token；若与预期不同，说明发生竞争，保留现场并 fail-closed。
4. 重新 `mkdir` 获取锁；若他进程先获取则本进程 busy。
5. stale 目录只增不删，交运维取证；不自动清理可能含证据的目录。

该协议接受极窄的“检查后锁被替换”竞争，但通过 rename + token 复查保证**永不 unlink 他进程的新锁**，安全侧优先。

### 3. 启动接管：重建 tip、seq、boot 与主链交叉锚

strict 且 single-writer 开启时，首次追加前执行 `adoptDurableWal()`：

1. 获取写锁。
2. 按 `.2 → .1 → current` 读取保留代，逐行验证自哈希、代内链连续性、seq 单调与 genesis HMAC。
3. 跨代检查新代 genesis/首行的 `prev_wal` 是否接续上一保留代末尖；缺代导致无法证明时标记 `incomplete-history`，不伪造完整史。
4. 以最后有效行重建 `walTip`；以所有保留代最大有效 audit seq 重建 `walSeq`；以最大 genesis boot 重建 boot。
5. 若 checkpoint 已恢复主链，要求最后 WAL 行的 `main_tip_before/hash` 与当前主链状态可对账；无法对账则 strict 拒写，避免把新主链接到错误链尖。
6. 仅允许救砖**无换行的畸形尾行**：把尾字节复制到 `<wal>.salvage.<token>` 并 fsync，再 truncate 到最后换行、fsync 文件与目录。完整坏行、链断、HMAC 不符不自动修复。

启动接管是写路径前置条件；恢复报告仍可只读运行，但 strict append 必须在接管成功后才能继续。

### 4. 轮转意图文件与幂等救砖

strict 轮转使用 `<wal>.rotate-intent.json`：

```json
{
  "v": 1,
  "token": "<128-bit hex>",
  "createdAt": 0,
  "base": "<wal path>",
  "fromBoot": 1,
  "toBoot": 2,
  "currentHash": "<sha256>",
  "prevHash": "<sha256|null>",
  "oldestHash": "<sha256|null>",
  "currentTip": "<wal hash>"
}
```

写入顺序：

1. 写 intent 临时文件，`fsync`，原子 rename 到正式 intent，再 fsync 目录。
2. 幂等执行退役：若 `.2` 存在则删除；若 `.1` 存在则 rename 到 `.2`；若 current 存在则 rename 到 `.1`。
3. fsync 目录，使代序持久。
4. 创建新 current genesis，`prev_wal` 指向退役代末尖，boot 递增；fsync 文件与目录。
5. 删除 intent，fsync 目录。

启动发现 intent 时，不靠“目标缺席”猜测步骤，而是按 intent 中的 current/prev/oldest 内容哈希与 currentTip 判定阶段：current 仍等于旧哈希则继续退役；current 缺席且 `.1` 等于旧 current 哈希则仅补 genesis；current 已是 boot=toBoot 且 prev_wal=currentTip 的新 genesis 则只清理 intent。该算法避免重启后重复删除已完成轮转的 `.2`。任何完整坏行或链断仍 fail-closed，不靠 intent 覆盖证据。

intent 永远不包含 raw args、token、surface 业务内容或异常全文，只含路径、boot 与随机 token。

### 5. 严格追加协议

每条 strict WAL 行：

1. 序列化为 canonical JSON，计算 `wal_hash`。
2. `openSync(walPath, 'a')`。
3. `writeSync` 循环写满，短写即失败；记录 append 前 offset。
4. `fsyncSync(fd)`，失败时截回 append 前 offset 并再次 fsync；回滚失败写 `<wal>.corruption` 标记并 fail-closed。
5. `closeSync`；若文件本次新建，fsync 父目录。
6. 成功后才前滚内存 `walTip/walSeq/chainTip` 与主 JSONL 取证队列。

intent/boundary/settlement 的 lifecycle 失败语义不变：strict 写失败仍分别在 prepare 前、物理边界前、结算记录处按既有规则处理。strict 不得把“已写页缓存”报告为“已持久化”。

### 6. genesis 与 HMAC key 持久化

- key 创建改为 `openSync(keyPath, 'wx', 0o600) + writeAll + fsync + close`，随后 POSIX fsync 父目录并尽力收紧权限。
- key 已存在但短档/不可读：strict 不覆盖、不重铸，返回 `genesis-key-invalid`；旧兼容模式保持原有诚实降级。
- genesis 行写入后 fsync 文件；新建 current 后 fsync 目录。
- HMAC 不符、boot 回退或 key 缺席在 strict 接管时都是完整性事件，不静默续写。

## 恢复报告与能力回执

新增 `DurableWalCapability`：

```ts
{
  level: 'os-delivery' | 'file-fsync' | 'directory-fsync';
  singleWriter: boolean;
  platform: 'win32' | 'linux' | 'darwin' | 'other';
  directoryFsync: 'supported' | 'unsupported' | 'failed';
  lock: 'acquired' | 'busy' | 'stale-recovered' | 'not-configured';
  adopted: boolean;
  walTip: string | null;
  walSeq: number | null;
  boot: number | null;
  incompleteHistory: boolean;
}
```

启动日志只输出计数与能力，不输出 owner token、key、路径中的敏感片段或 WAL 载荷。`recoverDurableActionLifecycleJournal()` 保持只读；strict 接管是独立的写前动作，恢复报告不得触发 truncate、rename 或锁抢占。

## 失败矩阵

| 故障 | 默认/兼容模式 | strict 模式 |
| --- | --- | --- |
| 文件 write/fsync 失败 | 现有返回/降级 | 回滚 offset；失败则拒派并留 corruption 标记 |
| 目录 fsync 不支持 | 不涉及 | 能力回执 unsupported；不宣称完整断电持久 |
| 锁 busy | 无锁旧行为 | fail-closed，零 WAL 追加 |
| stale 锁 | 无锁旧行为 | 默认拒写；显式救砖 token 复查后接管 |
| 重启后续写 | 当前可能断链 | 接管 tip/seq/boot 后续链 |
| 无换行半行 | reader 隔离 | 锁内 salvage 副本 + truncate + fsync |
| 完整坏行/链断 | reader 隔离 | strict 拒写，交人工 |
| 轮转中崩溃 | 可能缺代 | intent 幂等续做，缺代诚实标记 |
| key 丢失/短档 | genesis 无 mac 降级 | strict 拒写，绝不覆盖既有 WAL |
| 双进程同时写 | 可能交错 | 原子锁目录保证单写者 |

## 可证伪验收标准

### 持久化调用顺序

- 注入 fake fs 断言 strict append 恒为 `open → writeAll → fsync → close`，失败时 `truncate(offset) → fsync`。
- genesis/key 新建断言文件 fsync 与父目录 fsync 调用顺序；Windows unsupported 分支返回明确能力，不伪报 supported。
- 旧默认模式断言零新增 fsync、零锁目录、零 intent 文件，WAL 行字节与旧路径一致。

### 单写者与真实子进程

- 两个真实子进程同时 strict 启动同一 WAL，恰一个获得锁，另一个零追加并返回 busy。
- 子进程写 intent/boundary 后父进程 `SIGKILL`；重启进程显式 stale recovery 后接管锁，续写 settlement，最终 WAL hash/seq 链全绿。
- 正常 release 只删除匹配 owner 的锁；篡改 owner token 后旧进程 release 不得删除新锁。
- PID 存活但锁陈旧、PID 状态不明、owner 损坏均 fail-closed，不自动抢占。

### 启动接管与轮转

- 夹具覆盖正常重启、半行尾、完整坏行、链断、缺 `.1`、轮转 intent 未清理、key 短档、HMAC 不符。
- 正常重启后 `walSeq` 严格大于旧最大值，`walTip` 等于旧末尖，cross-anchor 与 checkpoint 对账成功。
- 半行尾只 salvage 到边车并 truncate；完整坏行不被 truncate。
- 轮转 intent 在每一步后中断，重启均能确定性续做且不重复 genesis、不重复 boot。
- 跨代缺 prefix 报告 `incomplete-history`，不声称完整恢复。

### 安全与兼容

- intent/owner/capability/recovery 输出不含 raw token、typed text、URL、OCR、keys、confirm code 或异常全文。
- strict 模式从不自动调用 backend、approval、escrow、compensation。
- 旧 `AUDIT_PRE`、旧无锁 WAL、旧测试与默认工具输出保持兼容。
- 完整 Node/Python、typecheck、build、smoke、traversal、wiring、cycle、discard、genesis、diff 全绿。

## 实施顺序

1. 提取可注入的 WAL fs 原语与能力探测，保持旧 `appendFileSync` 路径逐字节不变。
2. 实现锁目录、owner token、stale  quarantine 与释放协议。
3. 实现启动 adopt：跨代校验、tip/seq/boot 重建、checkpoint 对账、半行 salvage。
4. 实现 rotate intent 与幂等续做，升级 genesis/key 持久化。
5. 接入 strict append 与 root arm/unload，增加两个默认关 config 字段。
6. 增加 fake-fs 顺序测试、真实子进程 SIGKILL/抢锁/轮转中断测试与全量治理。
7. 文档明确平台边界：POSIX 目录 fsync 可作为严格断电语义；Windows 若只能文件 fsync，则报告降级而非宣称 power-loss safe。

## 实施证据

- 三个开关 `actionSpineLifecycleDurableFsync=false`、`actionSpineLifecycleDurableSingleWriter=false`、`actionSpineLifecycleDurableStaleRecovery=false` 缺省关闭；只有 durable lifecycle 已开启时根组合才武装 strict WAL，默认路径仍走原 `appendFileSync`，零锁目录、零 rotate intent、零新增 fsync。
- 新增 `src/durableWal.ts`：可注入 fs、writeAll、文件 fsync、POSIX 目录 fsync、失败 append offset 回滚、原子元数据写、锁目录 owner token 释放与 stale 隔离。Windows 目录 fsync 明确返回 `unsupported`，能力等级诚实降级为 `file-fsync`。本机 Node `v24.21.0` / `win32` 探针证实目录句柄可打开，但目录 `fsyncSync` 返回 `EPERM: operation not permitted, fsync`；普通文件 fsync 成功，故保留该边界。
- `src/journal.ts` 新增 strict 采纳与写入路径：按 `.2 → .1 → current` 校验自哈希、跨代链、seq、genesis HMAC 与主链交叉锚；重建 `walTip/walSeq/boot`，只对无换行半行做 salvage+truncate，完整坏行/链断/HMAC 不符拒写。genesis/key 新建使用文件 fsync，POSIX 目录项同步。
- 轮转使用带 current/prev/oldest 内容哈希与 currentTip 的 intent；恢复按内容哈希判断阶段，避免重复删除已完成轮转的 `.2`，可补 genesis、清理 intent 并继续 seq。
- 根 `registerAllGuards` 在 durable 开启时调用 `journal.armDurableWal`，输出 capability/stale/incomplete 摘要；`journal.reset/configure` 安全释放匹配 owner 的锁。恢复报告仍只读，不自动派发、审批、结算或补偿。
- 聚焦执法：strict WAL 原语、锁、接管、轮转、子进程与旧 WAL 回归 **72/72**；完整 Node **6747 tests / 6738 pass / 0 fail / 9 skipped**（117785.007ms）；完整 Python **1295 tests OK（2 skipped）**；typecheck PASS；build **401 files / 7159 KiB**、contentDigest **`4d89cc5ee9ae`**；源码 smoke **399 modules**，dist smoke **400 modules + 401 hashes** 全部一致；配置文档 **213 字段 / 223 行**；遍历 **1174/1174**、wiring **765/765**、cycle **0 value-only cycles**、discard **30/30**、genesis **虚报/实跑异常 0 条**、`git diff --check` 通过。
- 真实子进程测试证明两个写者恰一个获得锁、SIGKILL 后 stale 锁可隔离并重启续链、轮转 intent 中断可确定性恢复。测试不模拟真实断电，只证明 fsync 调用顺序、进程崩溃与文件系统状态机；不宣称 Windows 已具备目录级断电持久。

## 暂缓项

- 真正跨主机分布式 WAL 需要共识或复制协议，超出本机单写者范围。
- Windows 原生目录 `FlushFileBuffers` 若未来通过受审原生助手提供，再升级能力报告；当前不偷偷用 shell 命令模拟。
- 主 JSONL 的全量崩溃重建与 checkpoint 对账是后续独立课题；本版只在无法对账时 fail-closed。
