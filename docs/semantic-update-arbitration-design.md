# 语义更新批仲裁闸

## 研究动机

OSWorld 2.0 与 Workflow-GYM 把动态更新、冲突消解、objective drift 与错误传播列为长程失败源；Reliable Agentic Data Systems 进一步要求记录义务的有效条件、输入变化、证据血缘与时间。对 computer-use 自主环而言，外部语义更新不是可以逐条“试应用”的普通事件：同一批更新可能基于同一旧判据提出互斥修订，也可能依赖另一条尚未应用的更新。

旧路径按宿主数组顺序逐条处理：第一条更新先落账，第二条更新因 base 已变化而失败，却仍被确认并静默丢弃。这会产生“确认过但从未生效”的幽灵义务，并让循环在冲突状态下继续派发。

## 契约

`autonomySemanticUpdateArbitration` 默认关闭。开启后需要存在语义更新端口；显式注入 `semanticUpdateArbitration: false` 始终优先于配置。

每次 drain 得到非空批次后，`arbitrateSemanticUpdateBatch` 在以下任何 mutation 之前做整批确定性预检：

- Goal State 判据应用；
- Task State / Evidence Graph 投影；
- Pilot Store 或宿主持久化；
- acknowledge 收据；
- 后续 policy 或物理派发。

宿主顺序是权威顺序，系统不排序、不挑选赢家。批次中任何冲突都使 `apply=[]`、`acknowledge=[]`，自主环进入 `blocked` 并停止派发。

## 纯核规则

`src/autonomy/semanticUpdateArbitration.ts` 只做规范化、校验与计划，不执行动作、不调用模型、不访问时钟或文件。

- 精确重复 ID 仅在完整 canonical 更新 digest 相同时幂等；
- 同 ID 改稿、内容不同，报 `duplicate-id-conflict`；
- seen ID 必须能由保存的更新或 digest 账证明身份；同文重投只确认不重应用，改稿或身份不明 fail-closed；
- goal 不匹配的更新只确认，不修改判据；
- 非法索引、陈旧 base、同 base 冲突、依赖倒序都拒绝整批；
- 报告只包含计数、封闭 reason code 与 SHA-256 digest，不包含 goal、criterion、source、text 或载荷。

硬上限：批次 256、判据 256、每更新 amendments/invalidations 各 256、总操作 1,024、报告冲突 16。超限整批拒绝并披露 omitted 计数。

## 运行时与续跑

`autoPilot` 在感知前、决策前、派发前与执行后等既有语义更新 drain 点复用同一仲裁器。通过后按计划顺序应用、持久化并确认；冲突时只设置 blocker 与秘密安全摘要。

如果冲突发生在物理动作执行后，已经发生的动作必须先写入轨迹，包括 physical dispatch、观察/提交/决策/VEP 证据；但旧修订的判据证据不得回放。否则续跑会同时丢失“动作已发生”的事实，并错误继承旧判据证明。

Pilot Store 只保存有界 criterion 身份（非空且最多 2,000 字符）。`autonomy_resume` 仅恢复 `{ payload: { criterion } }`，不恢复坐标、typed text 或可执行 payload。授权、审批、物理租约和完成权仍不随续跑恢复。

`autonomous_run` 与 `autonomy_resume` 的正常、trust-vetoed 和失败锚点按开启条件输出 `semantic_update_arbitration`。

## 真实配对证据

`bench/probe-autonomy-semantic-update-arbitration-ab.mjs` 在原生 Win32 三阶段向导上注入两条同 base 更新：

- `ALPHA → BETA`；
- `ALPHA → GAMMA`。

legacy 臂保留 first-wins 顺序路径并确认两条更新；arbitrated 臂必须以 `conflicting-base` 阻断、零冲突确认、零冲突后派发。宿主随后注入 `resolved-beta`，续跑必须恢复并独立达到 `BETA / 100 / saved`。

三轮真实 Windows/GLM 结果两臂均 3/3；仲裁臂 3/3 阻断、3/3 零冲突后派发、3/3 显式恢复成功。43 次 canonical 请求、48 个逻辑请求、5 次缓存命中，20,986/5,080 tokens；零网络回放 `requestCount=0`、`replayMatches=true`，digest `eb6c91d3149d1436e1e106736e6a5627c8d8d601056fab765edad1ac138b6d40`。

## 边界

该证据覆盖一个受控 Windows 长程冲突模式，不证明 Desktop Host 模型 E2E、跨平台、广泛真实任务确定性、成本净收益、比较最佳或顶层目标完成。仲裁器不替代宪法、审批、新鲜度、surface、Action Spine、补偿、verifier 或独立 Final-State Observer；生产默认保持关闭。
