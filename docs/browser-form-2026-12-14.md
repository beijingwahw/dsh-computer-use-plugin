# 网页表单的执行边界与独立验收

2026 年 12 月 14 日　构建 `59f44d4a2961`　[离线演示](browser-form-demo.html) · [实验汇总](../bench/evidence/browser-form-2026-12-14/summary.json) · [构建与校验值](../bench/evidence/browser-form-2026-12-14/validation.json)

用户要求勾选、填字，页面却要点提交才计分。插件应该在哪里停下？本版把结束动作写进计划。草稿以只读核对结束。保存需要指令明确指定按钮。使用业务搜索句式时，宿主必须提前配置允许的语句、表名和按钮。这三类任务分别计分。

## 试用

在隔离的 Chromium 环境打开[简报偏好](browser-form-demo.html)。页面没有联网、持久化或启动插件的权限。可以手动测试四种初始状态，也可以按[接入说明](browser-goal-2026-12-14.md)启用 `autonomyEnabled`，将本机调试端点、目标页 ID 和完整 URL 分别绑定到 `autonomyBrowserEndpoint`、`autonomyBrowserTargetId`、`autonomyBrowserPageUrl`。只在已授权的可信页面使用非敏感内容。

新入口默认关闭。开启 `autonomyBrowserForms` 和 `autonomyBrowserText`。涉及单选或复选时再开启 `autonomyBrowserChoices`。按宿主已有的敏感操作审批策略执行。请求中的同名参数不能打开这些开关。`dryRun` 会禁止执行。完整配置见[配置表](config-schema.md)。

向 `autonomous_run` 传入预览请求。

```json
{"browser_goal":"preview","goal":"选择单选项「上午」，勾选「摘要」，在「城市」中输入「杭州」，然后核对"}
```

在空白示例上，`finish` 为 `review`，`button_input` 为 `none`，`change_indices` 为 `[0,1,2]`，`required_steps` 为 4。序号按指令从零开始。换成“部分已填”后只改第二项，再核对一次。预览不授权后续输入。确认需要执行时，把同一请求的 `browser_goal` 改成 `execute`。执行重新读取页面。

需要保存时，使用带按钮名称和状态条件的指令。可先用相同文本预览。

```json
{"browser_goal":"execute","goal":"选择单选项「上午」，勾选「摘要」，在「城市」中输入「杭州」，然后点击「保存」按钮，然后确认状态「已保存」"}
```

核对草稿看 `state_anchor.browser_form.form.reviewed`。保存看 `state_anchor.browser_click` 下的 `form.verified_at_button` 和请求了状态时的 `status_verified`。按钮事件和页面回执都不能单独证明数据已写入数据库。只有配置了独立状态来源并验证成功，才有 `downstream_verified=true`。

**核对前的编辑可能触发自动保存。** “已有冲突”在第一步前拒绝。“中途变化”会在选择上午时被页面脚本写入宁波，插件停止，保留已发生的变化。遇到中断，先查页面和业务记录。插件不会盲目重试、撤销请求或提供可重放的表单令牌。

## 执行规则

[解析器](../src/autonomy/browserForm.ts)把指令编译成至多八个有序字段和一个结束动作。[页面检查](../src/autonomy/browserFormWorld.ts)在隔离环境中保存基线，逐步生成允许出现的字段状态。[浏览器驱动](../src/autonomy/browserTarget.ts)独立核对可访问性树、命中点、标签、直接事件处理器和节点身份。[执行策略](../src/autonomy/browserGoal.ts)在首步前检查后续待写字段和按钮权限，实际操作仍逐步审批。真实字段内容只在策略检查中临时使用，新流程的动作历史用字段类型和序号表示目标。页面、浏览器协议、宿主配置、截图或外部日志仍可能包含原文。

设初始向量为 S₀，跳过已匹配字段后，剩下的写入顺序为 i₁ 到 iₖ。每步只允许 Sⱼ 相比 Sⱼ₋₁ 在 iⱼ 处发生指定变化。校验范围是同一顶层页面受支持的整组输入控件，含未要求改动的项。每次编辑后检查值、事件顺序和后续控件，最后核对 Sₖ 或执行已授权的按钮。每次绑定只对当前指令和动作有效。不能从回执或坐标重建绑定。

- 支持普通文本框、复选框和单选项。至多 32 个输入控件，需同属一个表单或全部无表单所有者。命名模式依赖明确关联的标签或可访问名称。已填不同文本、同组已有其他单选、同名歧义、禁用、敏感字段等会停止。勾选和取消勾选必须符合指令。纯文本草稿需显式写“然后核对”或 `then review`。现有纯文本提交、来源复制和纯选项流程继续使用原入口。
- 序号按类型从 1 开始。仅用于最多 16 个同类型、同父节点、无标签、无占位符且 DOM 顺序与单行或单列布局一致的控件。示例为 `选择第2个单选项，在第1个文本框中输入「123」，然后核对`。混合指令省略末尾按钮时默认核对。
- 文本使用 DOM 原生属性设置器和脚本输入事件。选择使用控件点击方法。开启 `autonomyBrowserNativeInput` 可让最终按钮走 Chromium 鼠标路径。它不会把文本编辑变成物理键盘输入。页面可以拒绝脚本事件，也可能在输入或按下鼠标时产生副作用。
- 只支持明确的受限句式、已绑定页面和可见控件。遮挡检查是有限采样，无法证明所有像素始终可见。若外部脚本静默改值后在采样前恢复，可能无法观察。短时核对不能保证未来不再变化。没有跨页面、任意嵌套控件或并发事务保证。

### 宿主声明的业务搜索

`autonomyBrowserSearchTemplate` 默认是空字符串。需要时由宿主把下列对象序列化为 JSON 字符串，限定在对应的可信搜索页面。

```json
{"title":"Library","pattern":"Find {Topic} books by {Writer} from {Year}.","button":"Find"}
```

`Find geology books by Anne Smith from 2007.` 会按字段名匹配三行，顺序可变。只接受受限的搜索前缀、字面分隔符、非敏感字段与有限按钮名。分隔符歧义、重复字段以及不符合词项限制的输入会被拒绝。不能把这一语法当作通用的意图识别器。页面需有唯一的带标题双列表格，每行包含一个行标题和一个输入框，表格后紧邻按钮。自定义按钮还需精确文本、可点击光标、单一直接点击处理器和独立的文本节点检查。模板意味着宿主预先允许匹配的查询触发指定搜索操作，应仅用于允许执行的查询。

### 可选的独立状态校验

新流程配置了外部状态来源时，仅接收[第 2 版逐步计划](../src/autonomy/browserState.ts)。每个请求字段对应一个槽，最后另有一个结束槽。跳过的字段必须有空槽。草稿最后一槽必须为空。保存最后一槽必须有实际变化。空槽仍要与完整预期记录比对。现有其他入口继续按原有版本处理。

以下是[本机服务测试](../bench/browserForm.py)中草稿的计划形式。实际使用时将页面地址与独立记录改成自己的可信测试实例。文件模式还需在声明中加入指向状态 JSON 的 `stateFile`，并用 `autonomyBrowserStatePath` 指向声明。计划可能包含原始值，应限制读取范围。

```json
{
  "version": 2,
  "pageUrl": "http://127.0.0.1:8080/preferences",
  "goal": "Select radio \"Morning\" and check \"Digest\" and fill \"City\" with \"LakeTown\"",
  "steps": [
    [{"pointer":"/draft/morning","before":false,"after":true}],
    [{"pointer":"/draft/digest","before":false,"after":true}],
    [{"pointer":"/draft/city","before":"","after":"LakeTown"}],
    []
  ]
}
```

## 研究依据

| 论文 | 本项目采用的办法 |
| --- | --- |
| [WebArena-Pro](https://arxiv.org/abs/2611.17955)，论文页注明获 NeurIPS 2026 E&D 接收 | 分开报告已知页面与迁移页面，隔离浏览器环境，保存版本与输入种子。这里没有运行 WebArena-Pro 套件。 |
| [Capable but Careless](https://aclanthology.org/2026.emnlp-main.55/)，EMNLP 2026 主会 | 限制目标页面和输入来源，缩减轨迹内容，并检查测试标记是否流入回执和轨迹。这里只检查指定标记。 |
| [WebRelay](https://arxiv.org/abs/2612.02298)，2026 年 12 月预印本 | 先固定允许的步骤和结束条件，再对照执行过程。没有实现该文的跨站任务生成器。 |
| [OSWorld-Pro](https://arxiv.org/abs/2609.24890) 与 [OpenComputer](https://arxiv.org/abs/2605.19769)，预印本 | 分别保存动作、字段状态、页面回执和独立的持久化观测。 |
| [How Benchmarks Mis-Score Computer-Use Agents](https://arxiv.org/abs/2607.28367)，预印本 | 给评分器注入已知错误的结果，把评分器误判与插件错误分开记录。下述单选反例来自本地实验。 |

这些是工程设计依据。实验没有训练新模型，也没有测量任意网站或开放桌面上的综合排名。

## 实验结果

在 Windows 的独立无界面 Edge 159.0.4402.55 运行解包后的生产工具，使用 Playwright 1.66.0 和 MiniWoB++ 1.1.0 本地原始 HTML。测试宿主禁止外部模型和系统输入。网页任务的最后点击使用 Chromium 鼠标。评测器读取公开指令，在插件外计算每步预期向量、输入顺序和授权的结束动作。它不向执行器传入答案、奖励或字段位置。

### 同一页面的新旧版本对照

[新增种子](../bench/evidence/browser-form-2026-12-14/fresh.jsonl)从 60593 到 60640，起点取 60000 加构建摘要末四位十六进制数对 2000 的余数。旧包 `274e365aa796` 在每页先运行。评测器确认没有监测到操作或完成信号，输入框身份和值保持不变，焦点仍在文档且未滚动，随后运行新包。顺序固定。截图为 160 × 160 CSS 像素任务区，设备倍率 2。144 对中 133 对裁剪图哈希相同，11 对不同，未确认像素差异原因。保留全部记录。

| 条件 | 旧包成功 | 新包独立核对通过 | 最终提交 | 环境满分 | 新包耗时中位数 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 原始 `form-sequence-2`，仅按要求填好 | 0/48 | 48/48 | 0 | 0/48 | 645 ms |
| 同页同种子，追加 `and press Submit.` | 0/48 | 48/48 | 48 | 48/48 | 740 ms |
| `multi-orderings`，宿主预设搜索模板 | 0/48 | 48/48 | 48 | 48/48 | 1340 ms |

前两行共享 48 个种子，原始指令去重后为 46 条，覆盖全部九种单选与文本框位置组合。原始指令没有要求提交，所有草稿的环境状态都未结束。第二行明确修改了授权。第三行覆盖六种行排列，使用以下人工模板。各条件不可合并为通用成功率。计时包含测试宿主通信，机器同时运行其他校验。

```json
{"title":"Movie Search","pattern":"Search for {Genre} movies directed by {Director} from year {Year}.","button":"Submit"}
```

[已知边界种子](../bench/evidence/browser-form-2026-12-14/boundary.jsonl)从 47000 到 47015，每组 16 次都符合独立预期，草稿 0 次提交，另两组各 16 次。42/48 对截图哈希相同。该组用于回归，开发阶段已见。

### 评分器反例

本地版本 `form-sequence-2.html` 第 56 至 57 行读取选中单选项的数字值，只检查它是否为真。三个单选项的值都非零。[独立评分器测试](../bench/evidence/browser-form-2026-12-14/audit.jsonl)用 16 个种子分别生成五种结果，均由评测器操作，未调用插件执行。完全正确的 16 次都得满分。故意选错单选项但文本正确的 16 次也全得满分。不选单选项、填错数字、多填一个框各 16 次，均未得满分。该发现仅适用于记录的页面版本。独立验收始终要求选中正确序号。

### 保持搜索模板不变，换到五种布局

[迁移实验](../bench/evidence/browser-form-2026-12-14/layouts.jsonl)使用 `multi-layouts` 的连续 100 个种子，先执行再判定布局，不调整模板。完整通过要求三次输入的字段值和顺序、提交时的向量、浏览器可信点击、插件成功和环境满分同时成立。

| 页面布局 | 完成 | 从未操作 | 部分执行后停止 |
| --- | ---: | ---: | ---: |
| 行内说明与输入框 | 0/23 | 23 | 0 |
| 分行标题与 Search 按钮 | 0/13 | 13 | 0 |
| 带标题的双列表格 | 22/23 | 0 | 1 |
| 嵌套字段和不同列名 | 0/22 | 22 | 0 |
| 输入框后置标签 | 0/19 | 19 | 0 |
| 合计 | **22/100** | **77** | **1** |

种子 61630 在两次输入后停止，未点击提交。[另行复查](../bench/evidence/browser-form-2026-12-14/diagnose.jsonl)打开轨迹，重置页面八次均完成，原因未确定，首次失败仍计入结果。主要限制是对表格结构的依赖。下一步应先在新的站点上验证标签关联和按钮含义能否唯一确定，再扩展可执行范围。

### 对照和故障干预

- [57 项表单控制](../bench/evidence/browser-form-2026-12-14/controls.jsonl)均符合预期，含 11 项成功或预览、45 项拒绝或失败、1 项要求审批。测试覆盖权限、已填字段、顺序反转、遮挡、标签替换后恢复、处理器替换和状态缺失。一次点击后缺失状态，报告失败。
- [90 项中英文搜索](../bench/evidence/browser-form-2026-12-14/contrast.jsonl)中，48 个有效用例完成，42 个干预用例均停止且未提交。场景含图书、地区、年份、行顺序改变、原生按钮和自定义按钮。[中文演示](../bench/evidence/browser-form-2026-12-14/demo.jsonl)的八种组合中四次完成、四次按预期停止。
- [26 项持久化检查](../bench/evidence/browser-form-2026-12-14/storage.jsonl)使用回环 HTTP 服务，在每次请求时核对完整 SQLite 记录、JSON 导出和收到的负载。8 个有效用例通过，18 个故障用例未报成功。其中 12 个失败用例此前已发送自动保存请求，2 个已发出保存请求。全部 12 个草稿用例的最终保存请求数均为零。
- [另外七类任务](../bench/evidence/browser-form-2026-12-14/other.jsonl)中，六类文本、日期、时间和聚焦任务共 96 次满分。`text-transform` 的 16 次验证码样式任务均无输入，留给人工。对照[旧版记录](../bench/evidence/browser-transfer-2026-12-14/boundary.jsonl)，排除耗时和截图哈希后，112 份记录内容一致。
- 既有[复制](../bench/evidence/browser-form-2026-12-14/transfer.jsonl)、[类型化字段](../bench/evidence/browser-form-2026-12-14/forms.jsonl)、[普通文本](../bench/evidence/browser-form-2026-12-14/plain.jsonl)和[选择控件](../bench/evidence/browser-form-2026-12-14/choices.jsonl)分别有 68、40、47、47 项。排除耗时后与各自历史记录一致。
- 保留了开发期的[遮挡漏检](../bench/evidence/browser-form-2026-12-14/preliminary/alt1.jsonl)、[旧版状态计划导致先写一步](../bench/evidence/browser-form-2026-12-14/preliminary/persist1.jsonl)和[干跑预期修正前记录](../bench/evidence/browser-form-2026-12-14/preliminary/ctrl2.jsonl)。前两项已修复，干跑执行按现有约定拒绝。中间构建因两个无外部生产调用的导出未通过检查，[差异记录](../bench/evidence/browser-form-2026-12-14/intermediate/metadata.json)和中间实验单独存放。

## 复现

在仓库根目录运行，使用安装 Playwright 和 Edge 的 Python 环境。将 `$root` 指向 MiniWoB++ 1.1.0 的 `html/miniwob`。实测 Python 3.14.8 与 Node 24.21.0。输出需使用新目录，评测器拒绝覆盖。可将 `$dist` 换成 `npm run build` 后的 `dist`，先核对构建摘要。

```powershell
$dist = "tmp/verified-59f44d4a2961/package/dist"
$old = "tmp/verified-274e365aa796/package/dist"
$out = (New-Item -ItemType Directory -Path "tmp/form-replay").FullName
python bench/browserForm.py --dist $dist --public --previous $old --root $root --start 47000 --count 16 --out "$out/boundary.jsonl"
python bench/browserForm.py --dist $dist --public --previous $old --root $root --start 60593 --count 48 --out "$out/fresh.jsonl"
python bench/browserForm.py --dist $dist --audit --root $root --start 60593 --count 16 --out "$out/audit.jsonl"
python bench/browserForm.py --dist $dist --controls --out "$out/controls.jsonl"
python bench/browserForm.py --dist $dist --contrast --out "$out/contrast.jsonl"
python bench/browserForm.py --dist $dist --persistence --out "$out/storage.jsonl"
python bench/browserForm.py --dist $dist --demo --out "$out/demo.jsonl"
python -c "import sys,functools;sys.path.insert(0,'bench');import browserFields as b;b.ask=functools.partial(b.ask,transfer=True,forms=True,choices=True);b.BOUNDARY=tuple(t for t in b.BOUNDARY if t not in ('multi-orderings','form-sequence-2'));b.main()" --dist $dist --root $root --boundary --out "$out/other.jsonl"
python bench/browserTransfer.py --dist $dist --controls --out "$out/transfer.jsonl"
python bench/browserFields.py --dist $dist --forms --out "$out/forms.jsonl"
python bench/browserText.py --dist $dist --controls --out "$out/plain.jsonl"
python bench/browserChoiceControls.py $dist --mode mixed --output "$out/choices.jsonl"
npm run typecheck
npm run smoke:dist
node --test --test-name-pattern="O-#10" --import ./test/register.mjs test/epochO.test.ts
$env:DSH_TEST_CONCURRENCY = "6"
npm run verify
```

五种布局及第 61630 号样例的诊断见[复查脚本](../bench/evidence/browser-form-2026-12-14/reproduction.md)。若需复原上版，在当前包的独立解包副本的 `package` 目录中用 `git -c core.autocrlf=false apply --whitespace=nowarn` 应用[回退补丁](../bench/evidence/browser-form-2026-12-14/release-to-274e365aa796.patch)。已比对全部 546 个旧文件。新旧包对照使用同一评测宿主，[旧宿主差异](../bench/evidence/browser-form-2026-12-14/old-host.patch)仅供复原历史实验。

构建、类型检查、160 项专项测试、1,725 个文件的遍历检查通过。505 个模块导入成功，命令行入口按惯例跳过，506 个构建文件哈希一致。`npm run verify` 退出码为 0。8,421 项中直接通过 8,411 项、跳过 9 项，计时测试 O-#10 在覆盖率插桩下适用仓库已有豁免，单独运行通过。源码行覆盖率 96.58%，全局 82.03%。安装包共 548 个文件，SHA-256 为 `8eeae3f4995f331e5ee651dbc928dfaf6daf30db69f50fd714c30e3c866e51ad`。
