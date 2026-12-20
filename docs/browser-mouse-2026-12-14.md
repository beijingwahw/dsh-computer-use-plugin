# 一次点击究竟能证明什么

2026-12-14 · 构建 `6d045852849a` · [离线演示](browser-mouse-demo.html) · [汇总](../bench/evidence/browser-mouse-2026-12-14/summary.json) · [软件包与校验记录](../bench/evidence/browser-mouse-2026-12-14/validation.json)

考虑保存草稿、复核、提交三个操作。第一步把草稿写给了其他账户，最后一步又把所有字段覆盖成正确值。页面能显示成功，数据库和导出文件的末态也都能正确。如果复核必须发生在正确的草稿上，任务仍然失败。

这版允许可信宿主事先描述每一步可以改变什么。执行器会在允许下一次输入前，从页面之外读取记录，检查指定字段和未授权改动的其余字段。下文的 16 个本地场景中，仅增加最终结果对照，仍会接受 10 条具有错误中间状态的路径和 1 条计划被更换的路径。

## 研究依据与本项目的取舍

| 研究 | 采用的思路 | 在这里怎样验证 |
| --- | --- | --- |
| [OSWorld，NeurIPS 2024 数据集与基准赛道](https://proceedings.neurips.cc/paper_files/paper/2024/hash/5d413e48f84dc61244b6be550f1cd8f5-Abstract-Datasets_and_Benchmarks_Track.html) | 从执行环境判断任务是否完成 | 使用浏览器任务自己的奖励，独立重开 SQLite，核对每次请求前的状态 |
| [Tactile](https://arxiv.org/abs/2607.14443) 与 [ClickWise](https://arxiv.org/abs/2612.11116) | 区分目标定位、可操作性和实际送达 | 交叉检查无障碍树、命中区域和事件，插入遮罩、禁用与节点替换 |
| [One Step, Four Clocks](https://arxiv.org/abs/2611.31522) | 判断目标在什么时候失效 | 分开处理按下、松开和回执，在中间重新检查页面与宿主状态 |
| [A Task-State Representation](https://arxiv.org/abs/2607.00502) | 分离持久进度与暂时观察 | 用预先声明的状态变化和已验证的步骤记录进度 |
| [Interactive Reward Agent](https://arxiv.org/abs/2607.25904) 与 [VeriCUA](https://arxiv.org/abs/2610.40578) | 为不同成功条件采集互补证据 | 页面、数据库与导出文件分别核验。所需证据缺失时停止 |

表中 6 篇 arXiv 论文按预印本引用。这里采用了其中的研究问题和评估思路。实现使用受限指令与确定性检查，没有训练模型，也没有复现这些论文的完整系统或测评成绩。

## 什么时候能判定完成

设宿主读取的初始 JSON 对象为 `S₀`。它只覆盖宿主选定的业务字段。把允许的第 i 步编辑记为 `Δᵢ`，首次输入前从头计算 `Sᵢ = Δᵢ(Sᵢ₋₁)`。任一步的前提不成立、存在重叠编辑、状态循环或步数不符，整条计划都不进入执行。

在启用浏览器鼠标输入和第 2 版计划时，以下条件都必须满足。

| 条件 | 证据 |
| --- | --- |
| Aᵢ | 宿主绑定、当前授权、预算、文档、控件、落点和前态有效。按下后再检查一次 |
| Pᵢ | 本次按下和松开得到确认。隔离环境收到完整有序的鼠标事件，匹配原按钮、指针与位置 |
| Vᵢ | 每个配置的数据源都连续读到预期的完整对象 Sᵢ，至少 3 次且跨越至少 150 毫秒 |
| Bᵢ | 非末步的下一枚按钮仍匹配原绑定，或按明确的等待子句出现 |
| T | 指令要求的状态文本已稳定出现，宿主附加的最终检查也已通过。省略的条件不产生相应证明 |

对 n 步任务，验收至少要求 `(∧ᵢ₌₁…ₙ (Aᵢ ∧ Pᵢ ∧ Vᵢ)) ∧ (∧ᵢ₌₁…ₙ₋₁ Bᵢ) ∧ T`。只有通过前一个检查点，才会为下一步生成可执行动作。失败后的只读核对不能把丢失的点击回执补成成功。

**为什么最终读取不够用。** 设两个运行从同一记录开始，以同一记录结束，并产生相同的页面提示。若其中一条运行在复核前有错误账户，任何只接受初态、末态和提示作为输入的规则，对二者都会给出相同判断。增加复核前的账户读数可以区分这对运行。这个结论要求错误在读取时仍然可见。两次采样之间发生又恢复的错误、宿主遗漏的字段以及其他进程碰巧写出同一个结果，仍然无法区分。系统没有提供因果证明、数据库事务隔离或自动撤销。

## 试用与接入

打开[鼠标事件观察台](browser-mouse-demo.html)，依次操作三个按钮，观察事件顺序、坐标和耗时。点击重置后可按页面提示测试脚本点击。页面仅使用内存，没有网络写入，也没有连接业务记录。

按[网页接入说明](browser-goal-2026-12-14.md)将可信的本机隔离 Chromium 页面、完整 URL 和目标 ID 固定到宿主。开启 `autonomyEnabled`、`autonomyBrowserSequence` 和 `autonomyBrowserNativeInput`。鼠标模式默认关闭，开启后自动包含[落点检查](browser-reach-2026-12-14.md)。指令不能自行开启这些宿主选项。先向 `autonomous_run` 发送只读预览。

```json
{
  "goal": "点击「保存草稿」按钮，然后点击「复核」按钮，然后点击「完成」按钮，然后确认状态「已完成」",
  "browser_goal": "preview"
}
```

预览中的 `state_anchor.input_mode` 应为 `native`。在授权和执行预算允许时，将 `browser_goal` 改为 `execute`，执行会重新绑定。没有业务计划时只验证输入和所要求的页面结果，此时 `downstream_verified` 为假。直接单按钮也可使用鼠标输入。链接、带面板定位的任务和选项表单保留原有方式。鼠标模式要求同一顶层页面中符合检查的原生按钮，拒绝表单提交按钮。

### 添加可信的业务计划

以下示例适用于实际写入业务记录的宿主。网址和路径为示例。离线演示不更新文件，试用页面时留空 `autonomyBrowserStatePath`。实际接入时将该配置指向本地计划文件，计划的 `stateFile` 再指向单独的只读导出。初始记录为 `{"id":"doc-17","stage":"new","revision":0,"audit":"keep"}`。

```json
{
  "version": 2,
  "pageUrl": "https://app.example.invalid/edit",
  "goal": "点击「保存草稿」按钮，然后点击「复核」按钮，然后点击「完成」按钮，然后确认状态「已完成」",
  "stateFile": "C:/trusted/export.json",
  "steps": [
    [
      {"pointer":"/id","before":"doc-17","after":"doc-17"},
      {"pointer":"/stage","before":"new","after":"draft"},
      {"pointer":"/revision","before":0,"after":1}
    ],
    [
      {"pointer":"/stage","before":"draft","after":"reviewed"},
      {"pointer":"/revision","before":1,"after":2}
    ],
    [
      {"pointer":"/stage","before":"reviewed","after":"done"},
      {"pointer":"/revision","before":2,"after":3}
    ]
  ]
}
```

- 计划逐字绑定完整目标和 URL。每个步骤对应一枚按钮，共 2 至 8 步。每步最多 64 个编辑，全程最多 128 个。编辑指向 JSON 标量，数值限安全整数。省略 `before` 表示新增，省略 `after` 表示删除。数组只能替换已有位置。未列出的字段必须保持不变。
- 中间的 `[]` 明确要求保持原状态。末步必须有变化。需要恢复旧字段值时，用递增版本号区分不同快照。对象和计划各限 256 KiB。单步或只要求末步改变数据的场景可继续用[第 1 版](browser-state-2026-12-14.md)。
- 宿主也可注入 `browserStateSource`，其中 `plan` 是省略 `stateFile` 的 JSON 字符串，`read(signal)` 返回一次可信一致读取的 JSON 字符串。双源同时配置时两份计划须一致，两个来源都须确认。示例可参考[测试宿主](../bench/browserGoal.mjs)。页面、模型和工具参数不能提供读取函数。
- 每个状态检查通常每 80 毫秒采样，总窗口上限约 2 秒，单轮读取上限 800 毫秒，受任务总预算约束。已经观察到某一来源到达目标后，该来源恢复基线即拒绝。其他字段冲突也会拒绝。
- 第 2 版发生写入后，若正式数据文件在检查和读取之间被同设备上另一普通文件替换，且已打开的文件保持稳定，在尚未有任何来源匹配新值时，可以丢弃不完整读数并额外读一次。每步最多一次，重新核对计划，仍需完整的三次稳定采样。计划文件、预检、保留原值步骤、原地改写、已确认结果和输入动作没有这个例外。

## 故障时如何解释回执

[执行器](../src/autonomy/browserMouse.ts)调用 Chromium 的 [Input.dispatchMouseEvent](https://github.com/ChromeDevTools/devtools-protocol/blob/master/pdl/domains/Input.pdl)，发送一对鼠标按下和松开。没有移动操作系统指针，也没有模拟悬停。页面端在隔离环境中检查 `pointerdown → mousedown → pointerup → mouseup → click`，要求事件受浏览器信任，目标属于原按钮，坐标一致，指针和按键状态匹配。`isTrusted` 无法证明人类操作或业务成功。

[目标绑定](../src/autonomy/browserTarget.ts)在按下前和松开前检查文档、无障碍节点、命中区域、直接注册的相关事件处理器及宿主前置条件。为了缩短等待，无障碍树和 6 个独立命中查询同时发出，等所有查询结束后核对结果。任意一个查询失败都阻止继续正常输入。每次读取都会耗时，状态仍可能在检查后再次变化。

读取 `state_anchor.browser_click`。单按钮的鼠标回执位于 `mouse`，序列中位于 `sequence.entries[i].mouse`。检查 `press`、`release`、`release_acknowledged`、`trusted_click` 和 `stage`。按下可能已送达而正常松开尚未发出时，只尝试一次视口外的清理松开。正常松开已发出且回执丢失时不重发。事件检查窗口为 1.5 秒，观察器主动清理并设置 3 秒到期计时器。

先注册的页面监听器可能已经收到按下事件。页面也可能捕获指针，即使在外部松开也可能产生点击。清理失败后请先检查实际输入及记录状态。页面跳转、连接中断和先前步骤产生的副作用都不能自动恢复。

[业务回执](../src/autonomy/browserState.ts)在 `state_transition` 中给出来源、检查到的步骤下标、变化字段计数和中间 `checkpoints`。下标从 0 开始，`changed_fields` 跨步骤累加。发生补读时另有 `publication_rereads`。这些字段不包含记录内容。末步要同时检查任务结果、`status_verified`（指令有要求时）与 `downstream_verified`（配置业务状态时）。`matched` 可以与页面核验失败同时出现。

## 对照结果

### 逐步核验能排除哪些错误

[64 条原始记录](../bench/evidence/browser-mouse-2026-12-14/transactions.jsonl)使用相同的初始页面、目标和业务数据。每种配置都运行 16 个场景，每种故障仅出现一次。页面只响应受浏览器信任的点击。业务服务收到草稿、复核和保存请求后更新 SQLite 和单独的 JSON 导出。评测端在每次请求处理前独立记录两处内容，在定时器结束后重新打开数据库并重读导出。完整条件还要求原计划保持有效、页面出现正确提示。评分使用这些观测值，故障名称只用来断言干预确实发生以及检查预期。

| 配置 | 判为成功 | 成功中未满足完整业务条件 | 发出最终保存请求 |
| --- | ---: | ---: | ---: |
| 脚本点击与第 2 版计划 | 0 | 0 | 0 |
| 鼠标输入，仅核对页面 | 15 | 13 | 16 |
| 从上一行离线筛出两处末态也正确的记录 | 13 | 11 | 与上一行相同 |
| 鼠标输入与第 1 版计划 | 0 | 0 | 0 |
| 鼠标输入与第 2 版计划 | 2 | 0 | 5 |

- 页面模式的 15 个结果只说明指令中的页面条件成立。它们都没有标注 `downstream_verified`。离线筛选使用同一批记录，没有增加第五次运行。第 1 版要求中间状态保持基线，因此也会拒绝正常草稿。
- 第 2 版确认了正常和延迟写入。11 个中间异常在保存前终止，涉及错误账户、提前到达末态、附带变更、部分写入、漏写、回退、单侧写入及计划失效。剩余 3 个异常已发出保存请求，分别是未落库、末步回滚、缺失提示。最后一种的业务数据已写入，重做会有风险。
- “未确认”只说明证据不足。短暂状态若发生在采样间隔内，回滚也可能被记录为“未变化”。运行中有 1 个提前到达末态的用例触发了补读，补读后仍识别出冲突。
- [25 个输入对照](../bench/evidence/browser-mouse-2026-12-14/controls.jsonl)包含预览、授权拒绝、模拟执行、遮罩、指针捕获、脚本事件、节点或处理器替换等。所有预期断言通过，5 个成功执行、1 个只读预览、1 个需授权、18 个停止。13 个场景触发清理松开。单元测试另行模拟回执丢失和连接异常。

### 公开页面与时序

所有分数来自本地 MiniWoB++ 1.1.0 原始任务。每组对照检查指令和初始任务区域截图的 SHA-256。只统计任务结束且原始奖励等于 1 的满分例。计时任务允许部分奖励，因此插件观察到全部输入也可能未得满分。

| 任务 | 数量 | [旧版脚本](../bench/evidence/browser-mouse-2026-12-14/prior.jsonl) | [首轮鼠标](../bench/evidence/browser-mouse-2026-12-14/initial.jsonl) | [最终鼠标](../bench/evidence/browser-mouse-2026-12-14/release.jsonl) |
| --- | ---: | ---: | ---: | ---: |
| 两个有序按钮 | 168 | 167 | 167 | 167 |
| 指定间隔 | 48 | 45 | 42 | 48 |
| 单按钮 | 48 | 43 | 43 | 43 |
| 合计 | 264 | 255 | 252 | 258 |

三次运行都完成了 258 组指令的输入，每次有 473 个点击。最终鼠标模式下，页面独立收到的 473 个点击全部为浏览器信任事件且坐标与回执一致，脚本模式为 0。三轮与测试套件并发程度不同，不能把计时得分差异归因于这次改动。首轮在后台负载下有 6 组计时未拿满分，最长超出目标 734.4 毫秒。最终轮最长超出 127.5 毫秒。

另选[96 组新布局](../bench/evidence/browser-mouse-2026-12-14/holdout.jsonl)，在固定的最终版本、同一进程和页面内交替两种模式的先后顺序。两种模式均完成 64/64 个有序点击和 31/32 个单按钮任务。鼠标模式产生 159 个可核对的受信任点击，整项任务耗时中位数为 367.5 毫秒，脚本为 351.5 毫秒。此处只更换种子，任务家族相同。

[未完成的页面](../bench/evidence/browser-mouse-2026-12-14/stops.json)在评分结束后只读重开。旧样本的 5 个单按钮页面和新样本的 1 个页面都有两个同名候选。另一个页面的两个按钮宽高均为 40 像素，位置只差 6 和 7 像素，达不到备用落点要求。以上 7 项都保留为失败，均未发出点击。

[最终构建的计时对照](../bench/evidence/browser-mouse-2026-12-14/timing.jsonl)在其他浏览器批次结束后单独运行，开始阶段仍有后台仓库测试。每个种子在同一构建上跑两次，按奇偶交替先后次序。脚本与鼠标均为 48/48 满分。相对要求的间隔，脚本超时量中位数为 27.5 毫秒，鼠标为 33.1 毫秒。先对每一对取差，再计算中位数，鼠标多用 8.2 毫秒。[首轮同构建对照](../bench/evidence/browser-mouse-2026-12-14/initial-timing.jsonl)两种模式也均为 48/48，配对差中位数为 9.8 毫秒。两批运行环境负载不完全相同，不能据此认定优化收益具有统计显著性。

### 实验中的中断和修复

[首轮业务实验](../bench/evidence/browser-mouse-2026-12-14/concurrent-transactions.jsonl)的“最终未写入”场景提前终止，未触发末步故障。加强干预检查后，第二轮在[第 50 条](../bench/evidence/browser-mouse-2026-12-14/initial-tx2-failure.json)正常延迟发布时中断，已完成的[前 49 条](../bench/evidence/browser-mouse-2026-12-14/initial-tx2-partial.jsonl)单列。这些回执只显示读取不可用，无法事后断定当时的底层异常。通过[定向测试](../test/autonomy.browserMouse.test.ts)重现了文件检查和打开之间发生替换的情形，增加了有界补读。最终构建重新运行全部 64 条，逐项验证请求次数。

新增布局的首次评分把“单按钮”错误地按数据分组名称识别，首个新单按钮触发顺序断言。[前 64 对记录](../bench/evidence/browser-mouse-2026-12-14/holdout-partial.jsonl)保留。改按任务名称选择预期标签后，用同一构建重跑全部 96 对。没有合并局部最优结果。


### 有限状态模型检查

为检查计划编译器，取一个初值为 0 的字段。每步可以要求保持原值，或声明写入 0、1、2 中的一个。枚举长度 2 到 8 的全部 87,376 个计划，独立规则只允许显式保持、未曾访问过的新值和末步真实变化。70 个合法计划均获接受，剩下的 87,306 个均被拒绝。在合法计划的每一步再测试三个可能的值以及无关字段被更改的情形，2,436 次比较结果符合预期。此检查仅覆盖上述有限模型。

<details>
<summary>在项目根目录使用 Node.js 模块模式复现</summary>

```js
import {projectSteps} from './dist/autonomy/stateDelta.js'
import assert from 'node:assert/strict'
const snapshot=(n,extra=false)=>JSON.stringify({n,keep:'item',extra})
const values=[0,1,2]
let tested=0, legal=0, checks=0
for (let size=2;size<=8;size++){
 for (let code=0;code<4**size;code++){
  let num=code, current=0, valid=true
  const visited=new Set([current]), steps=[], states=[current]
  for (let i=0;i<size;i++){
   const v=num%4;num=Math.floor(num/4)
   if (v===3){
    valid&&=i<size-1;steps.push([])
   } else {
    valid&&=!visited.has(v)
    steps.push([{pointer:'/n',before:current,after:v}])
    current=v;visited.add(v)
   }
   states.push(current)
  }
  let plan=null
  try{plan=projectSteps(snapshot(0),steps,size)}catch{}
  assert.equal(!!plan,valid)
  tested++
  if (!valid)continue
  legal++
  for (let i=0;i<size;i++){
   for (const n of values){
    assert.equal(plan[i].compare(snapshot(n)),n===states[i]?'baseline':n===states[i+1]?'expected':'conflict')
    assert.equal(plan[i].compare(snapshot(n,true)),'conflict')
    checks+=2
   }
  }
 }
}
console.log(JSON.stringify({tested,legal,checks}))
```

</details>

## 如何复测

在已安装项目依赖、Python Playwright 和 Microsoft Edge 的环境中运行。选择本机 MiniWoB++ 的 `html/miniwob` 目录，设置环境变量 `MINIWOB_HTML`。输出文件必须尚不存在。实际测量使用打包后解压得到的 `package/dist`，下面以工作区构建为例。

```powershell
npm run build
python bench/browserMouse.py --dist dist --controls --out controls.jsonl
python bench/browserMouse.py --dist dist --transactions --out transactions.jsonl
python bench/browserMouse.py --dist dist --public --native --root $env:MINIWOB_HTML --out release.jsonl
python bench/browserMouse.py --dist dist --timing --root $env:MINIWOB_HTML --out timing.jsonl
python bench/browserMouse.py --dist dist --holdout --root $env:MINIWOB_HTML --out holdout.jsonl
```

[实验脚本](../bench/browserMouse.py)在临时浏览器配置中运行，仅加载本地文件与回环测试服务。将 `--public` 与开启落点核验的脚本模式配对时，省略 `--native`。如需比对历史版本，请在各自独立的解包副本中，从 `package` 目录分别应用[旧版补丁](../bench/evidence/browser-mouse-2026-12-14/release-to-57b60fee73dd.patch)或[首轮补丁](../bench/evidence/browser-mouse-2026-12-14/release-to-ed55a8f9d6d7.patch)。两个补丁都以本次最终软件包为起点。实验始终使用本次的测试宿主，另存了[宿主历史差异](../bench/evidence/browser-mouse-2026-12-14/old-host.patch)。

本次实验没有调用模型、操纵用户桌面或接触真实业务。它覆盖三类浏览器按钮任务和一组受控工作流，不能据此推断开放网站、跨应用桌面任务、通用智能体或公开排行榜表现。
