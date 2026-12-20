# 浏览器提交超时后，怎样确认实际结果

> 本文记录首版协议和原始实验。后续构建 `00636fc35b9d` 还支持在完整一致的采样后发生读超时，或已观察到提交但稳定时间不足时发出只读引用。具体条件及限制见[中断恢复协议](settlement-recovery-2026-12-16.md)。

2026-12-16　构建 `e99096061a49`。适用于通过 `autonomous_run` 执行、由宿主预留操作编号的表单。对账读取原始记录、当前投影和应用日志。不会打开页面、准备点击、调用鼠标键盘、执行模型推理或回放存档。宿主可以在另一个插件进程里提供相同绑定。

## 调用约定

1. 在[第 4 版字段计划](saved-fields-2026-12-16.md)中声明 `commit`，显式使用“然后核对提交凭据”或 `, then verify committed fields`。宿主须提供 `browserStateSource` 及下文的日志读取接口。原来的页面、输入、授权及数据源约束保持不变。
2. 执行前和每次输入前，检查该操作的日志仍为空。若已受理，哪怕界面和记录都恢复到初始状态也不能用该编号再次执行。这个检查和进程内互斥不能替代应用端的原子条件写入和跨进程去重。
3. 若原始结果含 `state_anchor.settlement_ref`，将它作为只读引用保存。未完成操作仍返回 `FAILED`。必须检查 `state_anchor.browser_click.state_transition.status` 和引用是否存在。已确认的操作也可以取得引用，以便核对后续冲正。**不得因超时自动重试提交。**
4. 在原宿主权限范围内，向同一个工具传入原目标和引用。只需以下参数，另可提供 `time_budget_sec`。示例中的引用是占位符。

```json
{
  "goal": "在「团队」中多选「蓝区」、「红区」，然后点击「保存」按钮，然后确认状态「已保存」，然后核对提交凭据。",
  "browser_goal": "reconcile",
  "settlement_ref": "<从原回执中取得的引用>"
}
```

查询结果位于 `state_anchor.browser_settlement`。成功仅表示这次只读检查通过，原始执行结果和审计记录保持原样。工具不会自动定时查询。

| 结果 | 含义 |
| --- | --- |
| `confirmed` | 日志已结算，当前记录、所有原始来源、操作编号、版本及字段在观察窗口内一致。仅此结果返回 `SUCCESS` 和 `commit_verified: true` |
| `pending` | 观察到受理和候选值，未观察到终态。保留原引用，可稍后只读复查 |
| `cancelled` | 尚未结算即撤销，记录已恢复至提交前 |
| `reversed` | 已结算后冲正，记录已恢复至提交前 |
| `conflict` | 字段、编号、记录、版本、历史或来源间的证据存在冲突 |
| `unavailable` | 读取出错、耗时过长、格式错误或未达到所需的连续一致时间 |
| `expired`、`invalid` | 引用超出有效时间、签名不符或绑定发生变化。无法建立绑定时工具也可能直接返回失败且没有对账结果 |

引用只会在浏览器观察到点击并验证所要求的页面结果、提交阶段已到达、所有原来源和日志一致处于处理中或已通过终态核验时发出。若还要求另一个 `finalStateObserver` 或配置了独立的最终检查，插件不发放引用，也不接受该查询。原始执行仍执行全部必要检查。无法确定是否点击、缺少状态证据、验证冲突、授权否决及预览均不发放凭据。

## 宿主接入

宿主私有的 `browserStateSource` 增加可选的 `settlement`。宿主保留密钥、原计划、操作号和读取权限，模型只能拿到引用。下例中的 `readProjection` 和 `readSnapshot` 由宿主应用实现，完整的 SQLite 只读事务示例见[测试适配器](../bench/evidence/reconcile-2026-12-16/host.mjs.txt)。

```ts
const browserStateSource = {
  plan: originalPlanJson,
  read: readProjection,
  settlement: {
    key: privateKeyBuffer,
    async read(operation: string, signal: AbortSignal) {
      signal.throwIfAborted()
      const snapshot = await readSnapshot(operation, signal)
      signal.throwIfAborted()
      return JSON.stringify(snapshot)
    }
  }
}
```

- `key` 是由宿主安全生成和保留的 32 字节随机 Buffer。按用户和权限域隔离，拒绝未授权读取。跨进程查询需要相同密钥、原始计划字节、原目标、页面绑定、原始数据源与投影路径。授权变更时撤销对应密钥或访问权。引用是带 HMAC 的临时只读凭据，应避免公开和记录。当前使用 15 分钟有效期，依赖宿主时钟，轮换密钥会使旧引用失效。
- 日志读取必须在同一个只读快照中拿到操作的完整历史、提交候选、初始记录和当前记录。宿主独立核对操作归属。只在确认该编号由当前会话预留且未使用时返回 `{"operation":"demo_operation_000017","events":[]}`。若应用不确定，请抛出错误。任何空白或异常都不能解释为未使用。
- 首次受理后返回严格的五个键。下例与[上一版接入示例](saved-fields-2026-12-16.md)配套。初始记录指第一次编辑前的完整投影，`candidate` 是提交后的全部预期值和 `pending` 阶段。读取器应从实际提交历史中还原候选，禁止根据目标臆造。即使结算结束也须保留原始候选。

```json
{
  "operation": "demo_operation_000017",
  "events": ["accepted", "settled"],
  "initial": {
    "id": "item-17",
    "revision": 7,
    "settings": {"teams": [], "digest": false},
    "receipt": {"operation": "demo_operation_000017", "phase": "reserved"}
  },
  "candidate": {
    "id": "item-17",
    "revision": 8,
    "settings": {"teams": ["蓝区", "红区"], "digest": false},
    "receipt": {"operation": "demo_operation_000017", "phase": "pending"}
  },
  "current": {
    "id": "item-17",
    "revision": 8,
    "settings": {"teams": ["红区", "蓝区"], "digest": false},
    "receipt": {"operation": "demo_operation_000017", "phase": "committed"}
  }
}
```

| 完整历史 | 当前投影 |
| --- | --- |
| `["accepted"]` | 候选记录 |
| `["accepted","settled"]` | 候选记录的阶段改为 `committed` |
| `["accepted","cancelled"]` | 按钮点击前的记录，保留先前自动保存的字段和版本 |
| `["accepted","settled","reversed"]` | 与上行相同，但日志必须明确记录冲正 |

宿主不能省略影响结果的事件。协议只识别上述四种规范序列，不接受空洞、重复、跨操作拼接和额外阶段。若业务在冲正时生成新版本、存在多次冲正或有其他合法并发修改，当前严格比较可能返回冲突，需要宿主另行核对。观察终态至少需要三次一致读取，跨度使用原 `settleMs`，默认 500 毫秒。单次查询总预算最多约 2 秒加该跨度，受宿主时间上限约束。只读回调应遵守 `AbortSignal`。每次复查都会重新读取原始证据。若日志与投影共同被错误发布，插件无法独立证明应用陈述的真实性。

## 实验设计与结果

实验思路来自 [AGIBenchmark](https://arxiv.org/abs/2611.40700) 对相同模糊回执和不同实际结果的配对，以及 [Interactive Reward Agent](https://arxiv.org/abs/2607.25904) 提出的执行后主动检查环境状态。这里用确定性协议读取宿主证据，没有训练这两篇论文中的模型，也没有把本地分数算作公开评测成绩。

### 两个独立 Node 进程如何处理同一个任务

使用相同目标、新旧两个本地包、DOM 与原生两种按钮和 5 个后台结果，共 10 对执行。两个构建的原始收据都是 4 次立即成功和 6 次待定。新版支持用另一个进程查询。测试在没有用户数据的回环应用上运行，数据库和文件来自同一个服务。旧包无内置对账入口，实验没有为它加载另写的 Python 对账脚本。

| 最终情况 | 次数 | 原始收据 | 新版显式查询后的状态 |
| --- | ---: | --- | --- |
| 快速结算 | 2 | 通过 | 已确认 |
| 超时后结算 | 2 | 待定 | 已确认，额外耗时 1,151 / 1,052 毫秒 |
| 超时后撤销 | 2 | 待定 | 已撤销，额外耗时 1,124 / 1,049 毫秒 |
| 任务未送达 | 2 | 待定 | 仍待定，额外耗时 2,481 / 2,463 毫秒 |
| 结算后又冲正 | 2 | 通过 | 先确认，在冲正后重新查询，返回已冲正 |

每次执行仅有一笔保存请求。查询期间没有浏览器访问和系统输入。重复读取 2 次保持原结果。错误密钥、引用变更、目标变化、错误调用模式各 2 次均未读取业务记录。2 次同值异主的干预被判冲突。4 次尝试用已撤销或已冲正的编号重新执行，都在访问浏览器之前停止。后两项验证使用人为注入的测试请求。

### 相同内容的两个写入者

每例在临时 Git 裸仓库中创建内容树和父版本相同、操作编号不同的两个提交。两个 Git 进程以同一旧版本为条件竞争更新同一引用。实验应用根据胜出的提交和退出码发布结果，复核器还检查父提交和文件内容。Git 竞争发生在浏览器点击已被受理之后、调用对账之前。插件通过应用的只读投影和日志判断，不直接访问 Git。

| 独立运行 | 内容完全相同 | 本次操作胜出并确认 | 另一操作胜出并报冲突 |
| --- | ---: | ---: | ---: |
| 第一轮 | 6 | 3 | 3 |
| 第二轮 | 6 | 3 | 3 |

两轮共 12 例，全部与实际胜出者一致。无启动时差的 4 例中，两种写入者各赢 2 次。此前与全量覆盖率检查同时运行的一轮，在完成 2 例后第三例没有拿到预期凭据，原因未确定。[部分数据](../bench/evidence/reconcile-2026-12-16/partial.jsonl)单独保留，未计入上表。两次完整复测都没有并行运行全量覆盖率检查。样本小，未证明高负载稳定性。仓库、应用数据和故障均为临时合成，未测试外部生产服务，也没有证明真实第三方网站能提供等价日志。

[验证代码](../src/autonomy/browserSettlement.ts) · [状态读取](../src/autonomy/browserState.ts) · [工具入口](../src/tools/autonomousRun.ts) · [测试](../test/autonomy.browserSettlement.test.ts) · [复现说明](../bench/evidence/reconcile-2026-12-16/reproduction.md) · [数据汇总](../bench/evidence/reconcile-2026-12-16/results.json)
