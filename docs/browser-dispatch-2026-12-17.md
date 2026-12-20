# 引用尚未返回就崩溃，如何复查提交

2026-12-17 · [复现实验](../bench/evidence/dispatch-2026-12-17/reproduction.md) · [统计结果](../bench/evidence/dispatch-2026-12-17/results.json) · [核验代码](../src/autonomy/browserSettlement.ts) · [SQLite 适配器](../src/autonomy/browserSettlementSqlite.ts)

**新进程只核对原操作，不继承写入权。** 在本地表单实验中，两版在发出保存请求后都经历了 12 次进程退出。其中各有 6 次最终提交成功。在没有原返回值的情况下，新版确认了 6 次，旧版没有可供查询的引用。四次重新发起请求的实验中，新版没有再次向应用发出请求。两次在首次输入前就崩溃的实验中，新版也阻止了第二次执行，任务仍未完成。

## 何时适用

此功能由宿主显式配置。它适用于应用能预留独立操作编号、读到原始记录和提交日志、并能提供当前业务投影的表单。普通网页不满足这些前提。先前的[手势实验](browser-gesture-submit-2026-12-17.md)表明，同一份失联回执可能对应已经生效和未生效两种结果。这里通过独立应用数据减少歧义。

使用原有[版本 4 字段计划](saved-fields-2026-12-16.md)及[提交日志协议](browser-settlement-2026-12-16.md)。目标必须明确要求核对提交凭据。原有的权限、窗口、字段及页地址检查继续生效。若已有外部最终裁决器，不允许这条恢复路径跳过它。没有配置新存储时，原有凭引用复查接口保持不变。

### 宿主接入

以下示例基于 Node 24 和插件的公开 tools 入口。传入的是宿主已打开的独立本地数据库。密钥由宿主安全保存，对同一租户的所有参与进程一致，长度为随机 32 字节。业务库仍然只读。代码里的 config、plan、readRecord、readJournal 和密钥由现有宿主提供。

```ts
import { DatabaseSync } from 'node:sqlite'
import { buildAllTools } from 'dsh-computer-use-plugin/tools'

const db = new DatabaseSync(hostEvidencePath)
db.exec('PRAGMA synchronous=FULL')
db.exec('PRAGMA busy_timeout=350')
const tools = buildAllTools(config, {
  browserStateSource: {
    plan,
    read: readRecord,
    settlement: {
      key: tenantSettlementKey,
      read: readJournal,
      dispatchDb: db,
    },
  },
})
// 生命周期由宿主管理，所有在途操作结束后调用 db.close()
```

数据库连接必须独占使用，不得置于外层事务中。适配器会检查同步和日志模式。若使用其他存储，可实现 [SettlementWitness.dispatch](../src/autonomy/browserSettlement.ts) 并传入 witness，两个配置只能选择其一。claim 必须原子插入同一行，lookup 必须读回不可变的签名引用及最新标记，compareAndSet 只更新合法前驱的标记。四个接口必须共享同一事务域。可用导出的 createSqliteDispatchWitness(db) 显式构造适配器。接口依据见 [Node SQLite](https://nodejs.org/api/sqlite.html)、[SQLite UPSERT](https://sqlite.org/lang_upsert.html) 与 [同步策略](https://www.sqlite.org/pragma.html#pragma_synchronous)。

工具参数不接收数据库路径、密钥、操作编号或参考快照。如果原请求已得到 settlement_ref，仍可用原来的 reconcile 模式。进程退出且无引用时，在相同宿主配置和原目标下运行以下查询。

```json
{
  "goal": "在「团队」中多选「蓝区」、「红区」，然后点击「保存」按钮，然后确认状态「已保存」，然后核对提交凭据。",
  "browser_goal": "recover_commit"
}
```

唯一可附加的参数是 time_budget_sec。工具返回的 state_anchor.browser_settlement 中，dispatch_recovery 表示按宿主登记查询，input_verified 恒为 false。SUCCESS 只回答这次复查是否确认了原应用提交，不能补写原任务成功、浏览器事件、界面状态或人工授权。read_only 指浏览器与业务数据，独立证据表仍可能推进阶段。

| status | 当前可以判断的事实 | 后续处理 |
| --- | --- | --- |
| unobserved | 有登记，日志尚无受理事件 | 可能还在传输或根本没有发出，稍后只读复查 |
| pending | 日志及投影均显示已受理 | 等待应用给出最终状态 |
| confirmed | 目标操作已提交且投影稳定匹配 | 本次查询成功，保留原请求状态 |
| cancelled 或 reversed | 应用明确取消或结算后冲正，记录与相应状态一致 | 保留历史，检查业务后续安排 |
| conflict、invalid、expired、unavailable | 历史矛盾、签名或绑定无效、过期或读取不可用 | 停止自动处理，核对原始业务日志 |

## 何时获得输入权

1. 执行时校验宿主预留编号、原始记录、目标、字段、修订号、应用日志和页面绑定。预览不登记。
2. 第一次即将编辑或点击时，使用密钥和操作编号派生独立行键。把初始记录的摘要、宿主配置作用域和时间绑定到签名引用，和 claimed 标记一起用一条条件插入持久化。只有确知插入成功且从存储读回同一引用、同一标记的发起者可以继续。写入异常、超时、冲突或返回不明都会停止。
3. 输入前再核对登记、业务日志和当前记录。每次编辑复用同一登记，覆盖自动保存。原生点击在按下后再次校验。执行权只保存在原进程当前请求内。数据库中的行只阻止第二个请求写入，不会授权新进程接管。
4. 新进程只凭原始绑定打开宿主读通道。它先核验签名、目标作用域、15 分钟时限和持久化标记，再验证初始记录、候选记录、当前记录以及完整事件前缀。稳定终态需要至少三次同意，持续达到计划的 settleMs，记录阶段后再抽样。启用第二权威源时还必须取得一致答复。任何阶段都不从页面提示推断业务提交。
5. 恢复查询的时限从登记开始计算，过期不会删除行或重新授权。没有业务事实可以证明未执行时，不能仅靠超时、页重载、进程退出或界面回到初始值自动重放。

### 可证明的范围

令 K 为宿主密钥和操作编号派生的主键。若进程共享同一个不会丢行、回滚或被绕过的存储，且条件插入对 K 是原子的，任意两个进程都必须先成功插入同一 K 才能各自开始输入。第一条成功插入后 K 已存在，第二条无法满足插入条件，故最多一个请求获得写入权。该性质与进程何时退出无关。对账只推进证据标记，不删除 K。[既有历史检查](settlement-history-2026-12-16.md)继续约束同一操作可接受的事件前缀。

这个结论只约束接入此协议的执行者。页面回调重入、网络重投、其他客户端、服务端重复消费都可能造成多个业务效果。目标端仍应按操作标识去重。密钥变更、数据库回档或删除、宿主改用其他存储、旧版进程同时运行，都会破坏证明前提。应在无未决操作时迁移，保留旧表和原密钥供未决操作复查。不要在刷新页面后给同一未决意图直接生成新编号。目标端若能给出可核实的永久拒绝或撤销，宿主才有充分信息决定下一步。

### 研究依据

[Bu 等的 ICML 2026 论文](https://proceedings.mlr.press/v306/bu26b.html)研究策略自身错误后的恢复。[Measuring Session State Recovery for Crashed LLM Agents](https://arxiv.org/abs/2612.00477)考察崩溃后要恢复的会话信息。[Where Does Exactly-Once Live?](https://arxiv.org/abs/2609.29095)与 [Idempotency Is Not Recovery](https://arxiv.org/abs/2611.23353)讨论目标端契约、工具框架和应用结果核验。后三项按预印本引用。本项目研究的是在应用日志可读且进程退出的条件下，怎样分别保证登记排他和结果可核实。以下数据来自本地实现，未复现论文榜单。

## 实验与边界

| 实验 | 8f058bbe382f | c354195b092d |
| --- | ---: | ---: |
| 保存请求发出后退出，最终提交的样本获确认 | 0/6 | 6/6 |
| 上述退出实验中错误确认 | 0/12 | 0/12 |
| 应用日志为空时，四次重新执行产生的额外保存请求 | 4 | 0 |
| 正常执行成功 | 2/2 | 2/2 |
| HTTP 回应前强制终止后，确认已提交 | 0/2 | 2/2 |
| HTTP 回应前强制终止后，识别后来取消 | 0/2 | 2/2 |

额外保存请求按服务器收到的 POST 计数。测试服务拒绝第二次受理，两版均未造成重复业务结算。旧版的 reconcile 要求原始引用，在返回前进程丢失的条件下会拒绝查询。单独做了两轮新版并发竞争，两进程均在插入前到达，合计两次保存。两例在登记后且输入前退出，最终零输入、零保存，恢复状态为 unobserved。另有两例预览无登记。硬终止组在应用处理请求时强制终止执行子进程，浏览器收到回应后切至空白页，另起进程核对。

[有限枚举](../bench/evidence/dispatch-2026-12-17/model.json)在两种权威源配置下分别排列五种日志状态的四步序列，对 1,250 条序列做了 5,000 次复查。结果均与独立事件前缀判据一致。这不能穷尽任意并发交错、断电或存储损坏。真实浏览器实验使用一个回环测试应用、两种按钮输入方式和独立的 SQLite 结果记录。不能据此推断跨应用泛化能力、生产故障率或综合排名。
