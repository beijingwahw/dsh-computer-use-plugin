# Input-Hold Final-State Check

## 动机

自主环的 Final-State Observer 已支持文件、目录、Office、环境变量、进程、窗口与注册表检查，但不能声明“物理输入租约必须为空”。当前运行收尾释放发生在 `runAutonomousLoop` 的 `finally`，而终局观察在 `driveLoop` 内更早执行；因此任务可能在 key/mouse 仍被按住时报告 achieved，清理失败只由 TTL 兜底。

新增 opt-in 检查 kind `inputHoldsEmpty`，让宿主在终局配置中显式要求 host 物理 active holds 为空。默认配置与旧观察路径不变。

## 非目标

- 不自动释放、重试获取或补偿输入租约。
- 不修改 hold WAL、锁、owner token、active holds 或 audit。
- 不把 TTL 到期或空截图当作物理释放证明。
- 不记录 raw hold id、key/mouse target、异常全文、URL、OCR 或路径。
- 不新增配置开关；仅当 `finalStateChecksPath` 使用新 kind 时启用。
- 不把 host input-hold 语义外推到 Android surface。

## 检查契约

```ts
type InputHoldStateCheck = { kind: 'inputHoldsEmpty'; surface?: 'host:0' };
```

- `surface` 缺省为 `host:0`；只接受 canonical `host:0`。
- 请求 surface 非空时必须为 `host:0`，否则检查 error，避免 Android/未知 surface 冒充 host 物理状态。
- 调用注入的 `getInputHolds()`；缺席、抛错或非数组均 error。
- 数组为空 ⇒ pass；任意 active hold ⇒ fail，证据只含数量，不含 raw id/target。
- 不支持 `holdMs`、正则、内容匹配或其他字段；未知字段使配置 error。

## 依赖注入

- `FinalStateSystemDeps` 增加可选 `getInputHolds?: () => Promise<ActiveInputHold[]>`。
- `finalStateObserver` 纯核只消费结构端口，不 import `system`。
- `autonomous_run`、`autonomy_resume` 与 `buildAutonomyStack` 在工具/组合根层解析端口：显式 `systemDeps` 优先，其次 `deps.inputHolds.getInputHolds`，最后生产 `system.getInputHolds`。
- 未配置 `inputHoldsEmpty` 时零新增物理读取，旧输出形状不变。

## 可证伪验收

- 旧代码下 `inputHoldsEmpty` 作为未知 kind 返回 error；新测试先在旧代码失败。
- 空 active holds ⇒ pass；非空 ⇒ fail 且证据不含 raw hold id/target。
- 读取抛错、非数组、Android/未知 surface ⇒ error，不授权完成。
- `autonomous_run` 与 `autonomy_resume` 的生产工具链都消费同一检查。
- 默认无该检查时既有终局观察与输出逐字节不变。

## 边界

本版只补宿主可声明的物理输入状态终局检查，不自动清理、不修改 WAL、不证明真实跨平台 GUI hold E2E、广泛任务成功率提升或同业最优，最高目标仍未达成。

## 实施结果与验证（2026-12-04）

首版已落地：

- 新增 `src/autonomy/inputHoldFinalState.ts`：严格解析 `inputHoldsEmpty`，只接受 `host:0` 绑定；空 active holds pass，非空 fail 且证据仅含数量，读取抛错、非数组、Android 或未知请求 surface 均 error。
- `finalStateObserver` 将新检查接入 `not/allOf/anyOf` 同一三态求值链；`FinalStateSystemDeps` 增加可选 `getInputHolds`，autonomy 纯核不 import `system`。
- `autonomous_run`、`autonomy_resume` 与 `buildAutonomyStack` 按显式 `systemDeps`、`deps.inputHolds.getInputHolds`、生产 `system.getInputHolds` 顺序解析端口；未配置新检查时零新增物理读取。
- 新增纯核与生产工具集成执法，覆盖空/非空、读取异常、畸形状态、Android、省略 surface、raw id/target/异常脱敏，以及 run/resume/stack 接线。

最终执法：

- 聚焦 input-hold 检查：**6/6**；扩展 final-state 套件：**58/58**。
- 完整 Node：默认并发全量两次分别出现既有 `epochO` 性能预算与 `replayInputHold` 共享状态波动；两册隔离复跑均通过。随后以 `--test-concurrency=1` 跑完整套件：**6874 tests / 6865 pass / 0 fail / 9 skipped**（484087.107ms）。
- 完整 Python：**1295 tests OK（2 skipped）**（29.721s）。
- typecheck：PASS。
- build：**409 files / 7287 KiB**，contentDigest **`7eebfd8d68b0`**。
- 源码 smoke：**407 modules**；dist smoke：**408 modules + 409 hashes**，全部一致。
- 遍历 **1198/1198**；wiring **768/768**；cycle **0 value-only cycles**（15 个 type-only SCC）；discard **30/30**；genesis **虚报/实跑异常 0 条**；`git diff --check` 通过。

本版只证明宿主可声明 host 物理输入租约为空的终局检查，不自动清理、不修改 WAL、不把空 active holds 写成 durable released，不证明真实跨平台 GUI hold E2E、广泛任务成功率提升或同业最优，最高目标仍未达成。
