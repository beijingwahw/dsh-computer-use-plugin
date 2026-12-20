# 选中同一段文字，怎样确认拖对了位置

2026 年 12 月 15 日 · [亲手试一次](browser-highlight-demo.html) · [切换三种执行结果](browser-highlight-results.html) · [复现实验](../bench/evidence/browser-highlight-2026-12-15/reproduction.md) · [校验清单](../bench/evidence/browser-highlight-2026-12-15/validation.json)

在 12 个字号下，页面均有两段相同内容。指令总是要求第二段的 “green fish”。松开鼠标后，测试页分别保留选区、改选第一段的相同文字、清空选区。原样保留时 12 次都提交正确，另外 24 次全部停止。若只检查选中的字符串，移到第一段的 12 次都会通过那项检查。

![真实运行后，第二段选中蓝色的海，偏移为25至29](../bench/evidence/browser-highlight-2026-12-15/demo-1130.png)

## 使用

在可信、独立的 Chromium 测试页面上，固定 `autonomyBrowserEndpoint`、`autonomyBrowserTargetId` 和完整的 `autonomyBrowserPageUrl`。开启 `autonomyEnabled`、`autonomyBrowserSequence` 和默认关闭的 `autonomyBrowserHighlight`。自动执行仍须有 sensitive 授权。先用 `autonomous_run` 预览，再按实际需求执行。

```json
{"browser_goal":"preview","goal":"选中第2段中的「蓝色的海」，点击「提交」。"}
```

仅选中占一步，明确要求点击独立按钮时需两步。将 `browser_goal` 改成 `execute` 即可执行。预览不保留可复用的授权。每次执行重新绑定。支持的例子包括 `Highlight the second paragraph.`、`Highlight "ish" within "fish".`、`Highlight the first sentence in paragraph 2.` 和 `选中第1至第2段。`。已有表单语法优先，无法唯一解析时会拒绝。

只有截图、没有浏览器连接时，可以用 `find_text` 的只读模式。保持 `enableOcr` 开启，设置合适的 `ocrLang` 并准备 Tesseract 语言包。普通关键词查询沿用原路径。

```json
{"selection":true,"keyword":"Highlight the first paragraph."}
```

命中结果位于 `state_anchor.selection.start` 和 `end`，坐标按完整画面归一化，`verified=false`。多个匹配可能返回第一处。此分支不悬停、不点击、不发送输入、不给出 OCR 原文。看到建议后仍需独立验证。对模糊指令、样式、专名和多栏版面尤其要谨慎。只读模式没有控制浏览器的权限。

## 研究怎样影响了实现

| 研究依据 | 在项目里检验的问题 | 实现与证据 |
| --- | --- | --- |
| [Beyond Clicking](https://arxiv.org/abs/2601.06031) 与 [DragOn，ICML 2026 SCALE 工作坊](https://arxiv.org/abs/2606.06322) | 拖动要定位两个可用的文字边界。选中单词内部一部分时，单词框够用吗？ | 同一批 OCR 数据上比较词中心、整词边缘和字符边界。 |
| [VeriGUI，ACL 2026](https://aclanthology.org/2026.acl-long.1335/) 与 [ConflictGuard，EMNLP 2026](https://aclanthology.org/2026.emnlp-main.1028/) | 输入送达后如何确认选择生效？指令与页面冲突时能否停住？ | 浏览器回读原节点、偏移和完整选中文本，遇到冲突或回执不确定时停止。 |
| [Grounded Policy Learning，12 月 2 日预印本](https://arxiv.org/abs/2612.04357) | 指令和操作历史一致时，页面状态的改变能否改变下一步？ | 12 组反事实对照，每组保留、错位、清空三种干预。[逐次记录](../bench/evidence/browser-highlight-2026-12-15/counterfactual.jsonl) |
| [When to Look Again，12 月 7 日预印本](https://arxiv.org/abs/2612.12163) | 什么时候必须重新观察，哪些低层事件能合成一次操作？ | 将按下、移动、释放封装为一次受约束拖动，移动后与释放后均读取浏览器反馈。后续点击需要重新决策。 |

上述论文提供问题和实验思路。本轮是确定性控制与核验实现，未训练论文模型，未复现其官方成绩，也未度量模型调用成本变化。

## 一条指令，两种证据

[范围解析器](../src/autonomy/textSpan.ts)输出文档块和半开区间 `[起点, 终点)`。位置以 UTF-16 码元计数。浏览器以字素为单位校验能否定位，支持段落、标题、句子、字面短语、词内选区和连续段落。段落按文档顺序计算。浏览器对重复的未限定目标拒绝执行。截图路径允许较宽的描述与匹配规则。

1. [页面观察器](../src/autonomy/browserHighlightWorld.ts)保留原元素、文本节点、文本与布局。用只读 Range 测量首尾字素，通过 [caretPositionFromPoint](https://developer.mozilla.org/en-US/docs/Web/API/Document/caretPositionFromPoint) 检查候选整数像素是否反解到预期节点与偏移。
2. [执行器](../src/autonomy/browserHighlightDriver.ts)复核可访问性树中的 StaticText、两种命中测试、直接监听器和文档身份。目标只有在当前会话中有效。浏览器收到原生鼠标事件，控制器不写入 DOM 选区，也不借助剪贴板。
3. 鼠标移动后、松手后和后续点击时，回读 [Selection 的 Range](https://developer.mozilla.org/en-US/docs/Web/API/Selection/getRangeAt)。同时检查两端的节点和偏移，以及折叠空白后的完整字符串。只读页面脚本在点击捕获阶段核验，无法保证页面随后不会异步改写内容。
4. [会话层](../src/autonomy/browserGoal.ts)绑定原始指令、策略判断、步骤预算与一次性凭据。给用户的回执包含选区类型、各步事件与释放确认，不携带被选原文。若请求包括按钮，顶层 event 指向最后一步。拖动是否尝试过要看 highlight.entries。清理释放只尝试一次，无法撤销已发生的事件。
5. [截图路径](../src/autonomy/opticalSpan.ts)从一帧的 OCR 行高和行距估计段落，保留单词与字符到文本偏移的映射。词内端点需要识别出的字符框。缺失时不按词长猜测位置。两条路径只共享语义范围，执行器不会接收 OCR 的坐标作为点击授权。

## 发布包实测

新版 `2ebd02921fba`，上一版 `a00cc22f3794`。原始任务来自 MiniWoB++ 1.1.0。两组都用未改写的页面指令和同一测试工具。浏览器执行采用本地 CDP，模型调用与系统输入通道被禁用。严格成功同时要求任务结束、原始奖励等于 1、插件报告成功。专项另核对画面摘要、选区和可信事件。全目录包含注册别名，三个种子不能用来估计全世界网页的成功率。

| 条件 | 对照 | 新版 | 解释 |
| --- | ---: | ---: | --- |
| [两项文字选择，各 24 个种子](../bench/evidence/browser-highlight-2026-12-15/public.json) | 0/48 | 48/48 | 对照包没有相应绑定，新版在松手和提交时都读到预期段落 |
| [同包，仅切换开关](../bench/evidence/browser-highlight-2026-12-15/ablation.json) | 0/24 | 24/24 | 另一组种子。关闭时未发送事件 |
| [128 个注册任务，各 3 个种子](../bench/evidence/browser-highlight-2026-12-15/catalog.json) | 161/384 | 167/384 | 41.93% 至 43.49%，增加 1.56 个百分点，其他任务无得失 |
| 三个种子全部通过 | 52/128 | 54/128 | 增量只来自两项文字选择 |

全目录还有 198 次未绑定，涉及 66 个注册任务、15 次仅回执成功、2 次仅奖励满分、2 次没有观察到事件。尤其是几何任务只验证了交互过程时，不能据此断言答题正确。专项新版工具往返耗时中位数 158 毫秒，最大值 297 毫秒，计时不含页面加载。旧版立即拒绝，不能当作同能力的延迟基线。

- [排版](../bench/evidence/browser-highlight-2026-12-15/typography.jsonl)和[第二浏览器](../bench/evidence/browser-highlight-2026-12-15/chromium.jsonl)分别通过 72/72。三种宽度、三种字体声明、两种字号、四类指令。两者共享 Chromium 内核。中文字体可能由系统回退。
- [34 个控制用例](../bench/evidence/browser-highlight-2026-12-15/controls.jsonl)验证预览、权限、预算、已有选区、同名歧义、遮挡、节点替换等。另有[六个传输用例](../bench/evidence/browser-highlight-2026-12-15/faults.jsonl)，包括正常链路与五次逐事件丢回执。最后一次释放丢回执时页面已保存，插件仍报告不确定，未重发。
- [10 个独立 SQLite 用例](../bench/evidence/browser-highlight-2026-12-15/state.jsonl)中，错误值、未写入、额外修改和过期快照均显示 Saved，但未获得核验成功。只有启用可信状态绑定且投影一致时，才可声明对应的业务结果已确认。
- 开发时发现过一次成功判据冲突。初版选择判据被当成文件选择，页面满分但插件报失败。修正为独立的网页高亮判据，正式结果来自修正后的包。

## 截图定位

[公开数据卡](https://huggingface.co/datasets/Hcompany/DragOn)把公开验证集和私有测试集分开。本轮仅用公开 text_highlight 的 250 张图，10 类各 25 张。原图先经英文 OCR，再用原始指令生成建议。两个点都落在各自标注框内才记一次成功，无方向限制。未给坐标的样本留在分母。开发时查看过公开指令、部分样本与标注，按图像 ID 的 SHA-256 首字节小于 64 选出 64 张调试。其余样本单列，不能视为独立盲测。

| 同一语义范围的定位方法 | 开发 64 张 | 其余 186 张 | 全部 250 张 |
| --- | ---: | ---: | ---: |
| 两个词中心 | 0 | 0 | 0 |
| 整词左右边缘 | 45 | 73 | 118 |
| 字符边界 | 51 | 84 | 135 |

[原图逐项坐标](../bench/evidence/browser-highlight-2026-12-15/dragon.jsonl)与[分组统计](../bench/evidence/browser-highlight-2026-12-15/dragon.json)显示，原始指令可解析 187 条，给出坐标 156 条，同时命中 135 条。94 条没有给出端点，21 条有误。相对整词边缘，新增 17 条，未损失命中。其中 16 条来自词内字符，另 1 条来自专名。词中心是诊断用的弱基线，不能代表旧版或已发表模型。样式文字只命中 5/25，现有路径没有独立的字体样式识别。开发集 51/64 与其余样本 84/186 的差距提示语法和版面仍有过拟合风险。

**实用入口复测**　把同一批公开图片接到解包后的 `find_text`，使用测试截图适配器重放正式的 PNG 和宽度限制，未截取实际桌面。250 条指令中，187 条各取一帧，其余在识别前返回。工具提供了 158 组坐标，双端命中 **135/250**，其中开发集以外为 86/186。相较原图，2 条从未命中变为命中，2 条从命中变为未命中。57 张超过 1600 像素宽，缩放并转码后命中 36 张，原图命中 34 张。编解码与尺寸都发生了变化，不能单独归因于缩放。[工具输出坐标](../bench/evidence/browser-highlight-2026-12-15/entry.jsonl) · [分组核验](../bench/evidence/browser-highlight-2026-12-15/entry.json)

## 边界

仅对可信隔离页面启用。有焦点的顶层视口、无滚动、水平从左向右、普通文本节点与有限的行内标签。当前最多 16 个文本块、32 个文本叶节点、32 个相关元素，跨段要求同级相邻。控件混排、复杂空白、双向文排版、PDF 画布、编辑器、虚拟滚动和跨框架内容可能拒绝。独立的可点击按钮必须唯一，提交仍有业务风险。直接处理器和命中检查无法排除页面祖先的所有委托事件，也无法阻止页面自身的异步行为。

这些结果覆盖两个网页任务、合成控制和一个公开截图子集。要比较通用桌面智能体，还需跨应用持久结果、权限边界、未见任务和独立复测。

## 交付核验

本地发布包 SHA-256 为 `f3eb9bf512913d12b3e2c1566ebb5e135e72015a73acbebd768b3f1bd83fb260`。校验器核对全部 582 个包文件，539 个运行模块导入成功，按项目规则不导入命令行入口。上版可从[反向补丁](../bench/evidence/browser-highlight-2026-12-15/release-to-a00cc22f3794.patch)在临时副本中还原。

类型检查与 237 个定向测试通过。全量 `npm run verify` 退出码为 0，统计 8490 项，8480 通过、9 跳过、1 项计时测试 O-#10 在插桩下按既有规则豁免，单独运行通过。源码行覆盖率 96.45%。浏览器与截图复算器检出 23 项故意破坏。开发期间仅使用隔离浏览器和公开图片，没有更新用户正在运行的插件或默认授予敏感权限。
