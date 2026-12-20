# 中断后的表单怎样安全地继续

2026-12-17 · [复现与原始记录](../bench/evidence/replacement-2026-12-17/reproduction.md) · [结果](../bench/evidence/replacement-2026-12-17/results.json) · [工程检查](../bench/evidence/replacement-2026-12-17/validation.json) · [上一版中断查询](browser-dispatch-2026-12-17.md)

如果进程刚填好城市，应用已自动保存，进程随即退出，下一次执行应该跳过城市，填写团队和年份。难处在于，原进程也可能已经发出一个还在排队的提交。**只有应用能永久拒绝原操作的迟到写入，并在同一事务中预留唯一后继，才可以启用这里的继续执行。** 对普通网页、后台队列不受控或只能看见成功提示的应用，保留只读核对和人工处理路径。

本次新增 `browser_goal: "replace_commit"`。它会发送输入，必须重新获得执行授权。原有 `recover_commit` 继续只读核验业务记录。两者之间没有自动重试。依赖见[字段计划](saved-fields-2026-12-16.md)、[应用日志](browser-settlement-2026-12-16.md)和[持久登记](browser-dispatch-2026-12-17.md)。

## 研究问题和结论范围

[Bu 等，ICML 2026](https://proceedings.mlr.press/v306/bu26b.html)用可执行场景衡量 GUI 智能体从自身错误中恢复的能力。这里选取其中一个更窄的工程问题，单独检验进程退出后的业务效果、页面输入和再次操作的资格。没有运行该论文的基准。

[Suneja 等的会话恢复预印本](https://arxiv.org/abs/2612.00477)在模型调用边界注入崩溃，并保留送达平台的工具结果。本文处理的中断更早，工具可能完全没有返回。[Xu 的故障注入预印本](https://arxiv.org/abs/2611.23353)分别测量重复副作用和恢复成功，采用独立于运行时账本的目标侧判据。这里同样把业务提交、收到了多少次请求、谁获得执行权分开计数。

[Li 的 LIMBO 预印本](https://arxiv.org/abs/2609.29095)讨论了请求在途时间无界时，仅靠读回无法保证恰好一次。可以把这个困难落实到一张表单上。设两个世界的屏幕、会话、证据表及应用日志在时刻 t 完全相同。世界甲的旧请求从未发出，世界乙的旧请求将在 t 之后才写入。任何仅依赖这些观察的策略在 t 的决定都一样。直接另发一笔独立写入会让乙有重复风险，永久放弃会让甲无法完成。把观察窗口从一秒延长到一分钟仍能构造同样的两个世界。

本项目给出一种有条件的实现。应用改变旧请求此后可以做什么，宿主只允许一个执行者使用后继。两处约束承担不同责任。

## 两个事务与一个可检验的不变量

用 o 表示原操作，n 表示后继，R 表示应用在自己的写事务中作废 o 并为 n 预留记录的时刻。令 E(x) 为操作 x 的最终业务提交次数。这里的指标只计最终提交，自动保存、页面事件、HTTP 请求和冲正另计。

1. **应用事务**必须串行化 R 与最终写入。若 o 已结算，拒绝 R。已受理但未结算的任务需要先在同一受控流程中取消，保证任何延迟工作进程都不能再结算。应用对每个编号去重，且所有入口都检查原始请求所属编号。不能在送达时把旧请求重新解释为当前编号。
2. **宿主事务**在首次编辑前核对旧登记的标记和不可变引用，作废旧标记并插入唯一新行。同一旧行只能成功交接一次。内置 [SQLite 适配器](../src/autonomy/browserSettlementSqlite.ts)使用 [BEGIN IMMEDIATE](https://www.sqlite.org/lang_transaction.html) 取得写事务，遇到忙、条件不符或插入冲突就停止。先更新后插入的两步必须共同提交或共同回滚。
3. **字段一致性**由[完整记录投影](../src/autonomy/stateDelta.ts)检查。设原计划合法的提交前快照为 S₀ … Sₖ。把新记录的预留编号从 n 暂译回 o 后，完整记录和作废证明中的检查点必须同时等于某一个 Sᵢ。只有声明的多选集合忽略顺序。记录身份、修订号、其他字段、值和嵌套结构仍受约束。取消路径还要求最后一个提交前快照和精确的待提交候选。由当前记录及页面重新计算剩余步骤。

在上述应用契约下，若 o 先提交，R 被拒绝，因此 E(n)=0。若 R 先发生，o 的后续结算都被拒绝，因此 E(o)=0。结合单编号去重，可得 **E(o)+E(n) ≤ 1**。这条推导依赖目标应用的真实提交语义。宿主的唯一登记只能约束遵守协议的执行者。它不能阻止传输层重复交付或另一套客户端写入。

两个事务之间没有跨库原子提交。R 成功后、宿主登记前中断，应用必须能重读同一后继和原证明。宿主提交后丢失回复，原执行权已经消耗，应使用后继计划做只读查询。后继若始终没有提交，仍可能零次完成。没有无条件的进展保证。

## 宿主接入

使用相同的租户密钥、独立证据库、目标端点、标签页标识、页面地址、任务原文、字段声明和权威来源。宿主必须掌管业务事务，终止或隔离旧执行者，丢弃旧页面草稿，在同一绑定目标上加载后继的业务快照。页面应使用不可变的会话标识或等效机制，确保旧请求和队列任务不会取得新编号。浏览器输入发出后再核验存在时间间隔，业务事务必须自行拒绝失效请求。

| 原操作情况 | 允许的动作 |
| --- | --- |
| 仅有登记或日志为空 | 可以执行 recover_commit。空日志不授予写权限 |
| 已受理 | 等待结算，或由应用明确取消并阻断迟到写入 |
| 已观察到结算、已确认或冲正 | 保留历史，拒绝以此操作为前驱继续提交 |
| 有不可撤回的作废记录，唯一后继已预留，应用和证据库都满足下列协议 | 宿主重新授权，预览后可调用 replace_commit |
| 身份变化、超时、证明变化、历史不一致或证据丢失 | 停止输入，核查业务系统 |

### 宿主提供的声明

前驱需有签发不超过 15 分钟的 bd4 或 bd5 持久登记。时钟、密钥和数据库要稳定。过期不释放执行权。新计划仍为版本 4，见[核验代码](../src/autonomy/browserSettlement.ts)。以下代码只展示应用完成事务并取得授权之后的宿主接线。oldRaw 与 oldSourceRaw 是原始字符串，保留空格和字段顺序。示例采用无文件绑定。readRecord 和 readJournal 返回 JSON 字符串。

```ts
import { buildAllTools } from 'dsh-computer-use-plugin/tools'

const oldPlan = JSON.parse(oldRaw)
const successorPlan = {
  ...oldPlan,
  replaces: oldPlan.commit.operation,
  revision: { ...oldPlan.revision, value: reservedRecord.revision },
  commit: { ...oldPlan.commit, operation: reservedSuccessor },
}

const tools = buildAllTools(config, {
  browserStateSource: {
    plan: JSON.stringify(successorPlan),
    read: readRecord,
    settlement: {
      key: tenantSettlementKey,
      dispatchDb: evidenceConnection,
      predecessor: { plan: oldRaw },
      read: readJournal,
    },
  },
})
```

若原配置使用状态文件，保留原计划路径与 stateFile，按原协议同步发布新版计划和业务快照。predecessor.plan 包含原文件全文，predecessor.sourcePlan 提供当时去掉 stateFile 的原宿主声明。新宿主声明也去掉 stateFile。若原来有 authority，它也必须独立读到相同的证明。自定义证据库需要实现 [dispatch.replace](../src/autonomy/browserSettlement.ts)，与 lookup、claim、exists 和 compareAndSet 共享持久事务域。密钥、编号、绑定、路径和证据均由宿主提供。

当 readJournal 收到前驱编号时，返回以下两种对象之一的 JSON。名称 initial、checkpoint 和 candidate 代表完整业务记录。无受理历史时只允许旧登记仍处于 claimed。发生过受理时只接受 claimed、pending 或 cancelled 的旧标记。

```ts
const neverAccepted = {
  operation: oldId, successor: newId, events: ['retired'], initial, checkpoint,
}
const cancelled = {
  operation: oldId, successor: newId,
  events: ['accepted', 'cancelled', 'retired'], initial, checkpoint, candidate,
}
```

新编号继续使用原来的应用日志接口。以下为工具参数，goal 要与最初的任务逐字一致。预览使用同样绑定，只验证，不消耗新登记。执行沿用原权限等级、步数、时间限制和 dryRun 限制。宿主负责决定授权，并仅在授权后提供绑定。工具的模式字符串本身不能证明用户同意。

```ts
const preview = { goal: oldPlan.goal, browser_goal: 'preview' }
const execute = { goal: oldPlan.goal, browser_goal: 'replace_commit' }
const query = { goal: oldPlan.goal, browser_goal: 'recover_commit' }
```

带前驱的执行不能借普通 execute 或外部裁决器绕开流程。每步输入前复核作废证明与证据行，首次登记之后再次核验。predecessor_verified 表示前驱核验通过，dispatch_claimed 表示本次调用取得登记。两项都不能单独证明提交。查询返回的 input_verified 为 false，仅报告业务核对结论。

## 本地证据

在 Windows 和 Edge 159 上，旧包 c354195b092d 生成中断记录，新包 d7766b554da4 接手。每种场景测试 DOM 和 CDP 鼠标两种保存按钮路径。字段编辑均经 DOM。应用、账户和会话数据为本地合成数据。

| [24 次浏览器实验](../bench/evidence/replacement-2026-12-17/trial.jsonl) | 结果 |
| --- | --- |
| 首次输入前中断、自动保存中断、已受理后取消、三种延时、双进程竞争 | 14/14 后继各提交一次，完整记录匹配，随后只读确认 |
| 旧请求已提交 | 2/2 应用拒绝作废，未启动后继 |
| 空事件、错误后继、错误历史、无关字段漂移 | 8/8 在后继输入前拒绝 |
| 复查与重复调用 | 46 次只读查询，22 次再次执行均拒绝。没有重复结算或错误确认 |

合法接手中，6 个迟到包都被应用拒绝，2 次双进程竞争各只有一方输入，2 次已有城市自动保存的任务都从四步缩减为三步。没有对任意网站、其他浏览器或真实外部服务的外推依据。

[持久化测试](../bench/evidence/replacement-2026-12-17/cuts.jsonl)在四种 SQLite 日志模式分别注入三个进程退出点。提交前的 8 次重新打开仅见旧行，提交后的 4 次均见已作废旧行与后继行。没有模拟断电。[有限枚举](../bench/evidence/replacement-2026-12-17/model.json)使用打包代码和内存适配器遍历 1,008 种组合，其中 940 种在绑定阶段拒绝。其余 68 种中，32 种在交接后发生异常且没有放行输入。该枚举只覆盖脚本列出的取值。

### 为什么旧工作进程必须在最终写入时检查

[独立应用模拟](../bench/evidence/replacement-2026-12-17/contracts.py.txt)列出四个有序事件。R 尝试作废并预留，C 决定是否发送后继，D 和 E 为同一个后继请求的两次交付。原请求经历 A 入队检查和 B 实际提交。把 A、B 按先后顺序插入四个事件有 15 种方法，再加上原请求从未发出的 1 种情况。模拟按独立业务写入计数。

| 应用处理方式 | 未完成 | 单次提交 | 重复提交 |
| --- | ---: | ---: | ---: |
| 只查询，不发后继 | 1 | 15 | 0 |
| 仅按各自编号去重 | 0 | 2 | 14 |
| 只在原工作入队时验证编号，并按编号去重 | 0 | 12 | 4 |
| 最终写入检查编号，但后继交付不去重 | 0 | 1 | 15 |
| 最终写入在事务内检查编号，且同编号去重 | 0 | 16 | 0 |

例如顺序 A → R → B → C → D → E 中，A 看到有效编号，R 随后成功。如果 B 只相信 A 的旧结论，B 和 D 会各生效一次。这里刻意构造重复交付，所有调度各计一次。表中的比例不能解释为线上发生率。模拟不调用浏览器或插件。[独立检查器](../bench/evidence/replacement-2026-12-17/check.py.txt)用事件相对位置重新推算每个结果，并检测了 32 个被篡改的存档样例。
