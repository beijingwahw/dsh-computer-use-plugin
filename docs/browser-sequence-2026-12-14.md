# 在同一网页按顺序点击并核验结果

2026-12-14 · 构建 `fc2e15260637` · [离线演示](browser-sequence-demo.html) · [评测汇总](../bench/evidence/browser-sequence-2026-12-14/summary.json) · [复核记录](../bench/evidence/browser-sequence-2026-12-14/validation.json)

现在可以指定 2 到 8 个不同的网页按钮，要求等待一段时间或等下一个按钮出现。每次操作前都会检查当前权限和页面。已经发生的操作可能无法撤销，遇到不确定的结果请先查阅每步回执，避免重试造成重复提交。

## 试用

[演示页](browser-sequence-demo.html)在本地模拟核对订单，不联网、不保存数据。手动点击也能看到每次事件的间隔。要让插件操作它，按[浏览器接入说明](browser-goal-2026-12-14.md)由宿主启用 `autonomyEnabled` 和默认关闭的 `autonomyBrowserSequence`。在可信隔离浏览器中固定 `autonomyBrowserEndpoint`、`autonomyBrowserTargetId` 和包含查询参数及片段的完整 `autonomyBrowserPageUrl`。这些设置和权限由宿主提供，指令不能替宿主开启。

先向 `autonomous_run` 请求只读预览。

```json
{
  "goal": "点击「生成预览」按钮，等到「核对结果」按钮出现后点击它，等到「完成」按钮出现后点击它，然后确认状态「已完成」",
  "browser_goal": "preview"
}
```

检查 `state_anchor`。这个例子应返回 `required_clicks = 3`、`pending_indices = [1, 2]` 和 `requested_wait_ms = 0`。序号从 0 开始。预览只验证当前可见的目标以及要求后续出现的按钮当前缺席。宿主允许执行时，将同一请求中的 `browser_goal` 改为 `execute`。每次执行都会重新绑定，预览不保留授权。整条指令沿用最高风险级别，每一步至少需要敏感操作权限。步数或明确要求的等待时间已超出预算时直接拒绝。等待页面、检查状态也会消耗时间，执行中仍可能超时。

| 意图 | 可接受的指令 |
| --- | --- |
| 两个按钮都已显示 | `Click button ONE, then click button TWO.` |
| 从前一次网页事件起等待 | `点击「开始」按钮，等待 2 秒，然后点击「结束」按钮` |
| 出现后点击 | `Click button "Preview", then wait for button "Review" to appear and click it.` |
| 混合等待和状态要求 | `Click button "Preview", then wait for button "Review" to appear and click it, wait 1 second, then click button "Save", then verify status "Saved".` |

使用可见名称，保留大小写。含空格或标点的英文按钮名使用双引号。单个名称最多 80 个字符，规范化和转为小写后不得重复。每次定时等待 1 至 5 整秒，合计不超过 12 秒，不能在同一步混用定时和等待出现。仅接受明确语法，无法自行推断未指定的中间操作。步骤仅支持同一顶层文档中的原生 `<button>`，排除表单关联、命令和弹出层触发按钮。已有的[面板表单指令](browser-scoped-forms-2026-12-14.md)仍单独使用。

## 原理和边界

1. [解析与保留目标](../src/autonomy/browserSequence.ts)会在第一步之前查找所有要求当前可见的按钮。只要其中一个缺失、名称有歧义、不可用或中心五点无法命中，整条指令就不会开始。已保留的后续按钮需保持原节点、属性和位置。显式要求等它出现的按钮必须在轮到它之前缺席。轮到后先采样，等待稳定，不能复用先前操作过的按钮节点。
2. [页面绑定](../src/autonomy/browserTarget.ts)保留同一个隔离环境。每次提交前重新核对文档、可见性、几何、命中和当前目标的直接点击处理器。要求等待时，从网页实际收到上一次事件起使用单调时钟计算剩余时间。等待结束后再检查宿主状态和目标。下一个按钮和最终状态默认各有至多约 2 秒的观察窗口，受总预算和连接时限约束。轮询可能漏过两次采样之间的瞬时变化。
3. [逐步决策](../src/autonomy/browserGoal.ts)为每个动作核对原任务和序号。只有观察到前一步事件并绑定下一目标之后，才会把画面不变的步骤视作新进展。同一进程内同一调试服务和目标页只允许一条执行任务。无法确认派发结果时停止，不自动补点。
4. `state_anchor.browser_click.sequence.entries` 逐步给出 `index`、`event`、`next_bound`，从第二次事件起给出 `interval_ms`。末步没有后续目标，所以 `next_bound` 为假。外层 `event` 指终点按钮。收到中间事件但无法绑定下一步时，终点仍为 `not_sent`。若要求确认状态，必须在最后一次点击后观察到新出现且稳定匹配的可见 `role="status"`，对应 `status_verified`。
5. 点击使用脚本触发的 DOM 事件，`isTrusted` 为假。要求真实鼠标输入的网站可能忽略它。对直接处理器的检查无法覆盖委托处理器和服务端逻辑。页面切换、目标漂移或关闭会阻止后续动作，已经执行的按钮仍可引发页面导航或其他副作用。

**需要核实写入时**，按[独立状态核验实现](../src/autonomy/browserState.ts)配置宿主提供的 `autonomyBrowserStatePath` 或只读 `browserStateSource`。两者并用时必须一致。把任务、页面、业务记录身份以及允许变化的字段绑定到计划。该模式要求中间步骤保持受检记录的初始值，只允许最终操作产生预期修改。每次操作前要重读，最终独立核验通过后 `downstream_verified` 才可能为真。核验只覆盖配置里的字段和观察窗口，不能保证之后永远不回滚。

## 论文与实现选择

- [When to Look Again，2026 年 12 月预印本](https://arxiv.org/abs/2612.12163)讨论如何选择重新观察的时机。这里把明确指令一次解析成有界步骤，保留逐步决策和即时检查。未训练论文中的模型，也未测量视觉模型推理成本的变化。
- [One Step, Four Clocks，2026 年 11 月预印本](https://arxiv.org/abs/2611.31522)区分环境变化、观察可用、决策和动作到达时间。本实现以页面收到的事件作为下一步等待的起点，另用页面侧监听器独立测量。
- [IGG，EMNLP 2026](https://aclanthology.org/2026.emnlp-main.2703/)将先使目标可见、再定位目标作为独立问题。这里仅在明确要求时等待新按钮，限制在已固定的文档内。
- [Do GUI Agents Know When Not to Act?，EMNLP 2026](https://aclanthology.org/2026.emnlp-main.1028/)研究指令与环境冲突时的停止问题。下文用同一初始画面和不同后续状态检验停止行为。

## 测试结果

### 两个公开任务

在 MiniWoB++ 1.1.0 的测试模式中用未改写的任务页面和指令，分别运行[上一版](../bench/evidence/browser-sequence-2026-12-14/prior.jsonl)和[本版](../bench/evidence/browser-sequence-2026-12-14/release.jsonl)。两次独立重跑合计仍是 64 个不同样本。四次运行的任务区初始截图和指令哈希逐题一致，两版各自的操作结果和原始得分均可重复。主机只接收指令、固定页面和执行权限。独立观察器记录页面事件及任务自身给出的分数。

| 任务 | 上版满分 | 本版满分 | 本版未点击 |
| --- | ---: | ---: | ---: |
| `click-button-sequence` | 0/40 | 36/40 | 4 |
| `button-delay` | 0/24 | 21/24 | 3 |
| 合计 | 0/64 | 57/64 | 7 |

上一版无法解析这两类连续点击指令。新版 57 次成功都获得原任务满分。另外 7 题中，第二个按钮与第一个按钮重叠，第一步的 5 个检查点至少有 1 个不命中。复跑结束后另测得这 7 题的命中点数为 0 到 4。保留原检查要求，即便边缘还有可见区域也不继续。此处没有测量物理鼠标点击性能。

21 次成功的定时任务要求间隔 1 到 3 秒。独立监听器测得复跑时额外等待的中位数为 **22.1 毫秒**，范围 11.5 至 46.9 毫秒。[首轮](../bench/evidence/browser-sequence-2026-12-14/release-first.jsonl)中位数为 23.7 毫秒。所有成功样本中，回执间隔与独立监听器测量值的差异至多 1 毫秒。两个模板和固定种子只衡量本功能，无法据此比较综合排名或真实业务任务的平均成功率。

### 页面变化、拒绝执行和独立业务核验

- [33 个本地场景](../bench/evidence/browser-sequence-2026-12-14/controls.jsonl)包括 7 次正常执行、1 次只读预览、24 次预期失败和 1 次需要权限。覆盖 8 个按钮连续点击时画面不变、等待期间替换节点、处理器变化、遮挡、提前出现、已有同名状态、超出步数以及缺失最终状态等情况。每次都核对了实际点击次数和顺序。
- [28 对随机布局](../bench/evidence/browser-sequence-2026-12-14/layouts.jsonl)在中文和英文中各 14 对。每对共享起始画面和指令，包含 2 到 8 步、近似名称和不同渲染延迟。正常页面完成 28/28，共 140 次预定点击。另一版在某次新按钮出现时额外生成同名按钮，28/28 均在该步点击之前停止，保留此前的事件。
- [17 对本地 HTTP 与 SQLite 场景](../bench/evidence/browser-sequence-2026-12-14/transactions.jsonl)全部采用相同页面和指令。预览后等待核对按钮，再等一秒点击保存。服务端模拟延迟写入、部分更新、错误记录、回滚、等待期间并发修改和过期导出等情况。评分时等待写入结束，然后另开只读连接核对 SQLite，独立读取导出文件并检查页面提示、计划和初始条件。

| 核验配置 | 保存请求数 | 页面显示成功 | 插件返回成功 | 满足完整业务条件且返回成功 |
| --- | ---: | ---: | ---: | ---: |
| 仅页面事件与状态 | 17 | 16 | 16 | 4 |
| 加上宿主数据库与文件核验 | 12 | 11 | 4 | 4 |

仅核对页面时，16 条成功回执中有 10 条记录的数据库终值与目标不一致，另有 2 条没有满足完整计划或导出要求。该配置的回执从未声称已核实后台。开启双重核验后，5 个前置条件或计划变化的场景在保存前停止，4 个满足完整条件的场景全部完成。**双重核验不能阻止所有错误写入**。其余 8 个场景已经发出保存请求，因结果不符合要求而报告失败，没有自动重发。上述受控场景不代表实际故障发生率。

## 复现

使用 Node.js 24.21.0、Python 3.14、Playwright 1.66.0、Edge 159.0.4402.55、SQLite 3.50.4 和 MiniWoB++ 1.1.0。脚本使用临时浏览器配置目录和本地回环调试服务。所有业务记录均为测试数据。执行前设置 `$html` 指向 MiniWoB++ 的 `html/miniwob` 目录，`$old` 和 `$new` 为两个包解压后的 `package/dist`，`$out` 为新建的空输出目录。

```powershell
python bench/browserSequence.py --dist $old --root $html --out "$out/prior.jsonl"
python bench/browserSequence.py --dist $new --root $html --out "$out/release.jsonl"
python bench/browserSequence.py --dist $new --controls --out "$out/controls.jsonl"
python bench/browserSequence.py --dist $new --layouts --out "$out/layouts.jsonl"
python bench/browserSequence.py --dist $new --transactions --out "$out/transactions.jsonl"
```

[评测脚本](../bench/browserSequence.py)和[测试桥](../bench/browserGoal.mjs)对两版相同。公开任务种子为 41200–41239 和 41260–41283，随机布局种子为 41400–41427。在新版解包目录的独立副本内，以 `package` 为根应用[旧版恢复补丁](../bench/evidence/browser-sequence-2026-12-14/release-to-c90d253d2b72.patch)，已逐字节验证旧版 537 个文件。另存的[测试桥差异](../bench/evidence/browser-sequence-2026-12-14/old-host.patch)仅用于恢复先前实验，在仓库副本中应用。
