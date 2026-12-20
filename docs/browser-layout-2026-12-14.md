# 界面改版后，如何确认每一笔输入仍在正确位置

2026 年 12 月 14 日　构建 `bb604ec15a62`　[离线演示](browser-layout-demo.html) · [实验汇总](../bench/evidence/browser-layout-2026-12-14/summary.json) · [构建与校验值](../bench/evidence/browser-layout-2026-12-14/validation.json)

图书检索页把年份移到第一行，又把标签从左侧移到下方。用户仍然先说地区，再说类别，最后说年份。执行器必须找到每个字段独一无二的对应关系，按指令顺序编辑，并在页面变化后知道该继续还是停下。

## 直接试用

在隔离的 Chromium 环境打开[湖畔书库](browser-layout-demo.html)。这是本地页面，匹配一条内置记录。试试 1200、1000、820、560 像素宽度，分别对应左、上、右、下四个方向。刷新可以清空输入。查询参数 `?mode=conflict` 产生重名，`?mode=drift` 在首项输入后更换另一项标签。演示页不会自行调用插件。

按[接入说明](browser-goal-2026-12-14.md)把隔离浏览器的本地调试端点、目标页 ID 和完整 URL 绑定到 `autonomyBrowserEndpoint`、`autonomyBrowserTargetId` 和 `autonomyBrowserPageUrl`。宿主需启用 `autonomyEnabled`、`autonomyBrowserForms` 和 `autonomyBrowserText`。保留已有审批机制。浏览器原生点击另需 `autonomyBrowserNativeInput`，字段写入仍用 DOM 事件。配置见[配置表](config-schema.md)。

先向 `autonomous_run` 发预览。预览不产生输入，不给下一次执行授权。将相同请求的 `browser_goal` 改为 `execute` 才会重新绑定并执行。

```json
{"browser_goal":"preview","goal":"按行填写，在「地区」中输入「西湖」，在「类别」中输入「游记」，在「年份」中输入「1954」，然后核对"}
```

草稿会只读核对，编辑仍可能触发网页自动保存。需要点击并验证界面回执时，请明确指定。

```json
{"browser_goal":"execute","goal":"按行填写，在「地区」中输入「西湖」，在「类别」中输入「游记」，在「年份」中输入「1954」，然后点击「查询」按钮，然后确认状态「已找到」"}
```

英文可用 `By row, fill "City" with "Spring" and fill "Team" with "Blue", then review`。直接指令限 2 至 8 个具名文本框，省略结尾时只核对。按行语法不会推断同义词或自行选择另一按钮。旧语法仍走原有路径。

### 在固定业务页上授权别名

宿主可将如下对象序列化成 JSON 字符串，作为 `autonomyBrowserSearchTemplate`。这是公开基准实际使用的完整扩展配置。只在绑定的可信页面上配置。下面的词表来自已知任务，部署到其他页面时应按实际业务审核。

```json
{
  "title": "Movie Search",
  "pattern": "Search for {Genre} movies directed by {Director} from year {Year}.",
  "button": "Submit",
  "rows": {
    "aliases": {"Genre":["Movie Genre"],"Director":["Director Name"],"Year":["Released Date"]},
    "buttons": ["Search","Go!"],
    "untitled": true
  }
}
```

- 空配置关闭业务句式。省略 `rows` 时仍只接受原有标题和表头表格。若文档含表格，不尝试用行模式绕过表格校验。
- `rows` 三项必须同时声明，空词表用 `{}` 或 `[]`。整个配置字符串最多 1024 个 UTF-16 代码单元，每个字段最多三个别名，额外按钮最多三个。字段名、别名和按钮统一做 NFKC 和小写化冲突检查，实际匹配使用空白整理后的精确文本，标签允许一个末尾冒号。检索主按钮限 Search、Find、Submit、查询、搜索、查找、提交。备用按钮还可用 Go 和 Go!。单个字段名或别名最长 19 个字符，沿用敏感字段检查。本版还将“付款”和“支付”统一列为敏感操作。
- `untitled` 允许行组省略紧邻的标题。出现组内标题时仍须匹配。外部页面标题不提供授权。草稿和直接指令只接受组内无标题的行。实际按钮和字段名须送入策略检查，页面没有修改词表的通道。

## 底层实现

本版将一个表单视作两组有限对象。左侧为用户指令中有顺序的字段，右侧为屏幕中可见的输入行。只有字段词表包含标签、结构支持对应关系、实际排版一致且浏览器独立证据匹配时，两者之间才有一条边。

1. [表单解析](../src/autonomy/browserForm.ts)和[标签约束](../src/autonomy/browserLayout.ts)保证任意两个字段的词表不相交。每行因此最多匹配一个字段。再检查行数相同、每行匹配一次、没有重复。满足这三个条件即可得到唯一双射，无需凭距离打分。名称不明确时停在输入前。
2. [隔离页面代码](../src/autonomy/browserLayoutWorld.ts)检查共享父容器、单个纯文本标签和输入框、标签关联、方向、间距与行框。支持有限层级的单子节点包装。按 DOM 顺序与实际外接矩形共同判断方向。原生表单只支持本地处理的 `button type="button"`，拒绝隐式提交、外部控件、显式 action 或 target。自定义按钮仅限检索模板、无原生表单归属且有可核验的处理器。
3. 隔离环境仅返回索引、有限标点和布尔标记。宿主按原词表还原并冻结绑定。[驱动](../src/autonomy/browserTarget.ts)独立核验标签文本节点的可访问性树、相关输入框和按钮、实际命中点、文档与节点身份、直接处理器。不能以界面文字扩充宿主权限。
4. [逐步核对](../src/autonomy/browserFormWorld.ts)为每个编辑前缀计算唯一可接受的字段向量。已满足的项跳过，冲突值不覆盖。检查结构变化和整组回读，在下一项和最终动作前检查其余目标。既有输入、网络写入和服务器副作用不会自动撤销。
5. [运行时](../src/autonomy/runtime.ts)在派发前发现两个有效画面指纹不同且尚无物理派发时，让[表单会话](../src/autonomy/browserGoal.ts)作废本次未执行的决策。每步最多一次。下一轮重新观察、检查权限和证据，旧决策标记不再有效。目标、文档和原绑定保持不变。证据缺失、第二次变化、状态过期或已经尝试执行均不获得第二次派发。计数写入 `form.discarded_offers`。这项机制适用于混合表单与检索表单。

草稿查看 `state_anchor.browser_form.form`，点击查看 `state_anchor.browser_click.form`。行模式下的 `row_binding` 记录方向、实际采用的别名数量、是否带组标题和授权点击的按钮。输入值不写入这份摘要。截图、网页、浏览器协议和宿主记录仍可能含原文。只有配置了独立状态源并验证成功后，才能依赖 `downstream_verified`。参见[逐步状态验证](browser-form-2026-12-14.md)。

## 参考研究和具体选择

| 论文 | 在这里检验的假设 |
|---|---|
| [TimeWarp，NeurIPS 2026 Evaluations and Datasets](https://arxiv.org/abs/2603.04949) | 同一业务目标换界面后仍应可验证。固定目标和授权，对五种布局分别计分。 |
| [InfiniteWeb，ACL 2026](https://aclanthology.org/2026.acl-long.1313/) | 合成环境要有可验证的功能。小型本地应用同时记录输入历史、HTTP 消息、SQLite 与 JSON 导出。 |
| [Do GUI Grounders Truly Understand UI Elements?，Findings of EACL 2026](https://aclanthology.org/2026.findings-eacl.144/) 和 [Trace2Ground，REALM 2026](https://aclanthology.org/2026.realm-1.100/) | 描述方式和结构关系都会影响定位。把授权别名与结构匹配拆开检验，保留同名、遮挡、错关联反例。 |
| [BreakingWeb，预印本](https://arxiv.org/abs/2609.35814) | 保持任务不变，逐项干预和独立验收。对画面校验结果做单因素干预，比较恢复行为与误派发。 |
| [HIVIG，Findings of EMNLP 2026](https://aclanthology.org/2026.findings-emnlp.2147/) | 当前截图需要与此前动作一起解释。这里用已核验的状态前缀和动作回执保存历史，没有引入学习型评估模型。 |

这些研究指导了工程设计和实验。此次未训练大模型，也未复现论文的整套基准或与原论文排行榜作横向比较。

## 公开任务上的配对实验

[评测器](../bench/browserLayout.py)在隔离 Edge 中运行 MiniWoB++ 1.1.0 原始 `multi-layouts`。每个种子轮换三组顺序，各自重新打开文档，检查初始空值、完整指令、字段顺序、布局和首帧摘要。执行器只收到固定页面、原始目标、配置和授权。评测器在执行结束后才读取布局及奖励。成功要求插件报告成功、逐项输入位置和值正确、完整向量在唯一一次浏览器可信点击时仍正确、回执符合实际布局且原始奖励为 1。文本由脚本产生 DOM 事件，可信点击只描述末次按钮事件。

| 样本 | 上版 `59f44d4a2961` | 本版沿用旧配置 | 本版启用行组和完整词表 |
|---|---:|---:|---:|
| [上一轮暴露的 100 个样本](../bench/evidence/browser-layout-2026-12-14/boundary.jsonl)，61593–61692 | 23/100 | 23/100 | 100/100 |
| [中间版选出的 64 个样本](../bench/evidence/browser-layout-2026-12-14/fresh.jsonl)，63187–63250 | 14/64 | 14/64 | 64/64 |
| [最终构建后新增的 48 个样本](../bench/evidence/browser-layout-2026-12-14/holdout.jsonl)，67138–67185 | 12/48 | 12/48 | 48/48 |

第二组起点按 `63000 + int("6e1b",16) % 2000` 固定，在修复之后沿用。最后一组起点按最终构建摘要后四位计算，`66000 + int("5a62",16) % 2000`。它只保留了新种子，布局类型、业务句式和词表均已知。没有切换到新网站，也没有采用零样例配置。上轮[历史首跑](../bench/evidence/browser-form-2026-12-14/layouts.jsonl)为 22/100，含一次输入中止。本次同场基线重测为 23/100，保留两次原始记录。

### 为什么需要显式词表

[消融实验](../bench/evidence/browser-layout-2026-12-14/ablation.jsonl)固定前 32 个种子。各列均允许无标题行。原有表格路径始终可用。

| 布局 | 样本数 | 只加行结构 | 行结构与字段别名 | 行结构与按钮别名 | 两类别名齐全 |
|---|---:|---:|---:|---:|---:|
| 1，左侧标签 | 11 | 11 | 11 | 11 | 11 |
| 2，上置标签，一处别名 | 4 | 0 | 0 | 0 | 4 |
| 3，原有带标题表格 | 7 | 7 | 7 | 7 | 7 |
| 4，上置标签，三处别名 | 8 | 0 | 0 | 0 | 8 |
| 5，下置标签 | 2 | 0 | 0 | 2 | 2 |
| 合计 | 32 | 18 | 18 | 20 | 32 |

行结构本身覆盖了 11 个原先无法执行的页面。两个需要字段别名的布局也都更换了按钮。只提供字段别名仍会停在执行前。这解释了为什么完整配置的成绩不能外推到任意新页面。

## 失败记录与修复验证

- [中间版](../bench/evidence/browser-layout-2026-12-14/intermediate/boundary.jsonl) `2ac38a396e1b` 首次完成 99/100。61668 在两次编辑后停止，没有提交。独立重放 12/12 成功。最终版在这个种子的不同步骤各丢弃一次未派发的决策，累计两次，产生三次正确输入和一次提交。它是该组唯一触发重新观察的样本。原失败没有足够信号唯一确定原因。
- [中间版持久化](../bench/evidence/browser-layout-2026-12-14/intermediate/storage.jsonl)有一次预填草稿已写入却没有确认。固定该用例重复 24 次，12 次完成，6 次在输入前状态过期，5 次已写入但核对未发出，1 次状态不可用。额外插桩运行中，[三次派发前的画面拒绝](../bench/evidence/browser-layout-2026-12-14/intermediate/diagnosis.txt)暴露出已作废的决策仍占用表单步骤。最终版[重复 24 次](../bench/evidence/browser-layout-2026-12-14/replay.jsonl)全部完成。两轮负载不同，状态过期保护依然有效。
- [48 项受控对照](../bench/evidence/browser-layout-2026-12-14/probe.jsonl)在浏览器真实采样后修改校验函数返回值，覆盖草稿与点击两条路径、三个编辑位置和最后一步。中间版遇一次变化完成 0/8，最终版完成 8/8，输入没有重复。缺失证据和连续变化两类各 8 项，两版均停止，未多写或多提交。这是对决策失效机制的独立测试，无法代表所有网页实际动画。
- [96 个中英文组合](../bench/evidence/browser-layout-2026-12-14/contrast.jsonl)覆盖 6 种顺序、4 个方向和 4 类绑定，全部完成。[94 个控制](../bench/evidence/browser-layout-2026-12-14/controls.jsonl)与[24 个演示用例](../bench/evidence/browser-layout-2026-12-14/demo.jsonl)均符合预期。控制中有 15 次执行部分输入后停止，1 次已点击而状态缺失。停止不能撤回先前已生效的操作。
- [26 个存储实验](../bench/evidence/browser-layout-2026-12-14/storage.jsonl)均符合预期。8 个正例完成。18 个反例正确拒绝或未确认，其中两项已调用保存接口。一项缺实际写入，另一项缺界面回执。
- 旧路径重测覆盖 [57 个混合表单控制](../bench/evidence/browser-layout-2026-12-14/legacy.jsonl)、[90 个表格对照](../bench/evidence/browser-layout-2026-12-14/tables.jsonl)、[26 个数据库用例](../bench/evidence/browser-layout-2026-12-14/drafts.jsonl)和[48 个原始任务条件](../bench/evidence/browser-layout-2026-12-14/prior.jsonl)。中间版表格用例 `9-button` 曾在一次编辑后停止。开发期的[三次组合测试中止](../bench/evidence/browser-layout-2026-12-14/preliminary/mix1.jsonl)和[两个状态句式用例](../bench/evidence/browser-layout-2026-12-14/preliminary/ctrl1.jsonl)也另存，后者已修正测试输入的句末标点。所有开发期与重放成绩独立保留。

## 校验与复现

三个基线对照组的 212 个种子使用 212 条不同指令。每个种子的三组首帧摘要相同，未发现错误提交或虚报成功。新旧两版使用相同的测试宿主。测试范围限单个可信、可见、从左向右的顶层页面。跨框架、任意站点、复杂前端组件、纯截图定位、桌面跨应用和长程规划均未据此验证。不能由这些成绩判断通用 Computer Use 排名。

- TypeScript 检查、构建及 172 项相关用例通过。中间版首次全量运行有一个 WAL 子进程恢复测试超时，已清理该用例遗留的测试进程并复测。最终版 `npm run verify` 退出码 0。覆盖率套件共 8427 项，8417 通过，9 跳过，计时用例 O-#10 在插桩下未达预算，按仓库既有规则豁免，单独执行通过。源码行覆盖率 96.6%，全局 82.04%。遍历检查涵盖 1729 个文件。
- 包内 550 个文件已与解包和工作区文件逐一比对。508 个构建文件哈希一致，507 个模块导入通过，跳过 CLI 入口。包 SHA-256 为 `dd10d4cd71b6be2f6436b1aab9ab57315f13d8985731a7378398689c46c1b4d9`。
- Windows，Node 24.21.0，Python 3.14.8，Playwright 1.66.0，Edge 159.0.4402.55。将 `$root` 指向 MiniWoB++ 1.1.0 的 `html/miniwob` 目录。每次使用新的输出目录并保持 Python 断言开启。脚本只访问本地测试页和回环服务。下列命令在仓库根目录执行。

```powershell
$dist = "tmp/verified-bb604ec15a62/package/dist"
$initial = "tmp/verified-2ac38a396e1b/package/dist"
$old = "tmp/verified-59f44d4a2961/package/dist"
$out = (New-Item -ItemType Directory -Path "tmp/layout-replay").FullName
python bench/browserLayout.py --dist $dist --public --previous $old --root $root --start 61593 --count 100 --out "$out/boundary.jsonl"
python bench/browserLayout.py --dist $dist --public --previous $old --root $root --start 63187 --count 64 --out "$out/fresh.jsonl"
python bench/browserLayout.py --dist $dist --public --previous $old --root $root --start 67138 --count 48 --out "$out/holdout.jsonl"
python bench/browserLayout.py --dist $dist --public --ablate --previous $old --root $root --start 61593 --count 32 --out "$out/ablation.jsonl"
foreach ($mode in @('contrast','demo','controls','storage')) {
  python bench/browserLayout.py --dist $dist "--$mode" --out "$out/$mode.jsonl"
}
python bench/browserForm.py --dist $dist --controls --out "$out/legacy.jsonl"
python bench/browserForm.py --dist $dist --contrast --out "$out/tables.jsonl"
python bench/browserForm.py --dist $dist --persistence --out "$out/drafts.jsonl"
python bench/browserForm.py --dist $dist --public --previous tmp/verified-274e365aa796/package/dist --root $root --start 47000 --count 16 --out "$out/prior.jsonl"
npm run typecheck
npm run build
npm run smoke:dist
node --test --test-name-pattern="O-#10" --import ./test/register.mjs test/epochO.test.ts
$env:DSH_TEST_CONCURRENCY = "6"
npm run verify
```

单独运行[画面干预与重复诊断](../bench/evidence/browser-layout-2026-12-14/reproduction.md)。普通测试不加载诊断钩子。若要重新生成中间版或上版，在当前版本的两份独立解包副本的 `package` 目录中分别用 `git -c core.autocrlf=false apply --whitespace=nowarn` 应用[中间版补丁](../bench/evidence/browser-layout-2026-12-14/release-to-2ac38a396e1b.patch)或[上版补丁](../bench/evidence/browser-layout-2026-12-14/release-to-59f44d4a2961.patch)。已分别比对 550 和 548 个复原文件。[旧宿主差异](../bench/evidence/browser-layout-2026-12-14/old-host.patch)只用于还原历史记录。更早的 `274e365aa796` 见[上一轮复现说明](browser-form-2026-12-14.md)。
