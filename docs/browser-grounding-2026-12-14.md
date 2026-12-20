# 从记录填写网页草稿

2026-12-14 · 版本 `75e69a50c403` · [离线中文示例](browser-record-demo.html) · [逐次结果与汇总](../bench/evidence/browser-grounding-2026-12-14/summary.json) · [复现](../bench/evidence/browser-grounding-2026-12-14/reproduction.md)

给定一条记录和一个已绑定的网页，插件先判断整条记录能否找到唯一一组输入框，确认每个目标可操作，再依次填写、检查，最后停在草稿。无需预先登记网站词表。这个版本解决的是**当前视口内、带标签的网页表单局部填写**。没有训练新视觉模型，也没有执行文档抽取、跨页导航或提交。

## 直接试用

1. 由宿主把调试端点、目标标签页 ID 和精确 URL 绑定到可信页面。开启 `autonomyEnabled`、`autonomyBrowserText`、`autonomyBrowserForms`。原有风险等级、步数限制与审批继续生效。每个需写入的字段占一步，末尾核对再占一步。
2. 在浏览器打开离线示例。先结束手工编辑，确保所有目标和分组标题可见。给 `autonomous_run` 传入下列参数。预览只读，返回待变更序号、所需步数和匹配方式的计数。核实后将 `browser_goal` 改为 `execute`。执行时重新绑定。

```json
{"browser_goal":"preview","goal":"从记录填写草稿，{\"开票信息 > 城市\":\"宁波\",\"收货信息 > 城市\":\"杭州\",\"备注\":\"春季样本\"}"}
```

3. 核对开票城市为宁波、收货城市为杭州。两者在页面里的顺序和输入记录相反。只指定 `从记录填写草稿，{"城市":"宁波"}` 时存在两个解，应在输入前停止。

| 键的写法 | 如何限制候选 |
| --- | --- |
| `firstName`、`first_name` | 匹配可见的 First Name。规范化 Unicode、大小写、驼峰词界及空格、下划线、连字符，允许标签末尾有冒号或必填星号。 |
| `Shipping Address > City` | 用最近的原生 fieldset 和可见 legend 区分同名字段。 |
| `* Name` 或 `First *` | 用户显式允许多余的前缀词或后缀词。例如只有 First Name 和 Last Name 的页面上，单独的 `* Name` 会拒绝。再指定 `firstName` 后，前者只能匹配 Last Name。 |
| `@first_name` | 精确匹配唯一的 name，无 name 时用 id。可见标签与标识需满足去空格后相等，或一侧的词均在另一侧且至少有一个长度不小于 3 的共同词。分组内还需提供组名。此规则只能提供词面印证，无法推断业务同义词。 |

英文示例为 `Draft from {"* Name":"Lin","firstName":"Pine"}`。只接受 1 到 8 个字符串字段，整个目标最多 640 个 UTF-16 代码单元，每个值最多 128 个。目标为同一原生 form 下的文本、邮箱、电话、URL 输入框及 textarea。网址只接受受限的 HTTPS 字面量并限定在 URL 框。复选框、单选框和下拉框可作为未请求的邻居保留。需操作选项或提交时仍使用[原来的显式表单指令](browser-form-2026-12-14.md)。

**只在可信页面使用非敏感样本。** 插件会触发网页事件，页面可以立即自动保存，甚至通过自己的脚本造成其他副作用。中断无法撤销已发生的修改。敏感词防护不覆盖所有语言、别名或数据内容。宿主日志和上游输入仍可能包含原始指令。插件把真实标签和值短暂送进策略检查，公开动作和回执不回显这些值。仅凭 `reviewed` 能确认当时的页面草稿，确认持久化需另配宿主状态源。

## 如何判定可以写入

[匹配器](../src/autonomy/browserRecord.ts)把请求键和候选标签分别放在二分图两侧。先用增广路径寻找覆盖所有请求的单射。若不存在则停止。依次禁止已选的每条边，重新求解。任何另一个完整解都至少缺少原解中的一条边，因此每一次重新求解都失败时，原解唯一。最多 8 个请求和 96 个标签。最坏复杂度为 O(k²E)，k 是请求数，E 是候选边数。隐藏、禁用或已有值的同名竞争者也参与判歧义。唯一性只在已枚举的原生标签及声明的匹配关系中成立。

[隔离环境](../src/autonomy/browserRecordWorld.ts)固定原始节点、分组、标签关联、位置、表单归属与其他控件的值。通常要求显式关联或包裹关系。对于生成器把 for 写成 name 且缺少 id 的情况，限于唯一同名字段、无其他关联、无占位符、容器只有这两个相邻元素、可访问名称为空的情形。A12 用到了该分支。该分支比原生关联弱，回执用 `adjacent` 标识。

[浏览器驱动](../src/autonomy/browserTarget.ts)通过 CDP 独立核对标签文本、可访问名称与绘制命中，检查会穿透鼠标的遮盖层。CDP 绘制命中使用页面坐标，DOM 点击定位、策略坐标与鼠标派发保留视口坐标。滚动偏移来自同一份几何证据。预填正确的字段仍需验证。标签需单行、可见，目标必须同时完整位于顶层视口，不自动滚屏。控件文本、身份或几何变化时停止。

[执行器](../src/autonomy/browserGoal.ts)在首次输入前检查所有待写值和实际标签的权限，然后逐步重新检查。[表单状态机](../src/autonomy/browserFormWorld.ts)要求每步满足 beforeinput、input、change 的事件顺序，并检查完整的前缀状态。预填不同值时拒绝覆盖。若转移焦点可能提交用户尚未结束的原生编辑，也会停止。终步只核对，不点击。该路径使用 DOM 写入和合成表单事件，依赖受信任键盘事件的应用可能不接受。

## 研究依据与本次实现的区别

| 研究 | 采用的思路及适用范围 |
| --- | --- |
| [FormGym，EACL 2026 长文](https://aclanthology.org/2026.eacl-long.175/) 和 [FormFactory](https://arxiv.org/abs/2506.01520) | 将字段定位单独测量，保留格式、密度和长表单差异。这里取合成输入的局部任务，没有调用论文的完整评分流程。 |
| [GUI-Actor，NeurIPS 2025](https://proceedings.neurips.cc/paper_files/paper/2025/hash/16130af940e9dabb43c726119bd3b42e-Abstract-Conference.html) | 候选定位和验证分开。本项目使用确定性图匹配及浏览器检查，没有加载该论文的视觉网络。 |
| [ClickWise，2026-12-08 修订](https://arxiv.org/abs/2612.11116) 与 [Grounded Policy Learning，2026-12-02](https://arxiv.org/abs/2612.04357) | 两篇预印本分别关注可操作性与状态敏感性。用固定指令、变化界面的成对用例检查能否拒绝。没有训练策略、关闭弹窗或运行原榜单。 |
| [openJiuwen，2026-11-27 预印本](https://arxiv.org/abs/2611.36988) 和 [WebPageBench，2026-09-28 预印本](https://arxiv.org/abs/2609.35026) | 先查再做，动作后独立验收。评测端另记事件、字段向量和本地存储，避免只相信执行器自报。 |
| [OSWorld 2.0](https://arxiv.org/abs/2606.29537) 与 [How Benchmarks Mis-Score Computer-Use Agents](https://arxiv.org/abs/2607.28367) | 长链任务还涉及隐状态、临时信息与评测偏差。下文分开报告完成、拒绝、异常及复跑，不外推到桌面通用能力。 |

## 公开输入与结果

[评测脚本](../bench/browserRecord.py)在独立 Edge 中离线回放 [FormFactory 仓库](https://github.com/formfactory-ai/formfactory/tree/b7ef0d669d77d2afd41ff4d51ab31becbdeff30b)中全部 25 个编号模板。再用 [Bootstrap](https://getbootstrap.com/docs/5.3/examples/checkout/)、[Selenium](https://www.selenium.dev/selenium/web/web-form.html)、W3C 的[分组](https://www.w3.org/WAI/tutorials/forms/grouping/)与[标签](https://www.w3.org/WAI/tutorials/forms/labels/)示例以及 MDN [基础版](https://mdn.github.io/learning-area/html/forms/your-first-HTML-form/first-form.html)和[样式版](https://mdn.github.io/learning-area/html/forms/your-first-HTML-form/first-form-styled.html)测试迁移。共 6 个外部页面，来自 4 个项目。W3C 两页由测试端先滚到示例位置。未向真实网站提交任何内容。

每个编号模板固定前两个文本类 input 和第一个 textarea，缺少 textarea 时只取两个。值为编号样本、示例邮箱、电话或网址。外部页面按事先指定的控件和标签取样。网页源码和 CSS 取自已记录的快照，脚本在本地拼装模板与配置，只放行已缓存的资源。外部示例关闭站点脚本。页面是离线近似，未测试外部服务业务逻辑。

| 输入条件 | 1366 × 1000，25 个模板 | 1366 × 1500，同一批模板 | 外部 6 页，1366 × 1000 |
| --- | ---: | ---: | ---: |
| 上一版 `bb604ec15a62`，原逐项填写后核对指令 | 0 | 0 | 0 |
| 新版，直接提供标签 | 22 | 24 | 6 |
| 新版，把标签转换为小写下划线键 | 22 | 24 | 6 |
| 新版，按规则把首词替换为通配符 | 14 | 14 | 5 |
| 新版，原始 name 或 id 当作普通键 | 5 | 5 | 1 |
| 新版，显式 `@name` 或缺失 name 时的 `@id` | 18 | 18 | 2 |

**结果取决于输入给了多少信息。** 前三种新版输入使用页面标签构造请求，反映给定词面时的定位能力。标识符两行使用 DOM 内部键，测试端已选定所需字段，无需代理推断用户意图。这一组更能显示跨词表的局限。在 25 个模板中，显式标识比普通键增加 13 个完成任务，没有丢失原来通过的 5 个。外部示例仅有 2/6。上一版使用其支持的最接近语法，无法表达部分字段、分组或较长标签，零完成包含语法和策略拒绝，不能归因于匹配算法一项。

每个条件使用新文档，轮换运行顺序。成功要求插件复核通过、每次输入的目标索引和完整值向量与独立预期一致、未请求字段不变且无点击、提交或重置事件。336 次正式公开回放中未观察到虚报成功、额外改动或提交，未完成项均在输入前停止。相同页面与视口的 6 组初始状态摘要全部一致。截图逐字节相同的页面组分别为 22/25、7/25、6/6。不同的截图哈希仍保留，无法证明全部像素相同。

- [标准视口开发组](../bench/evidence/browser-grounding-2026-12-14/dev.jsonl)与[保留组](../bench/evidence/browser-grounding-2026-12-14/reserved.jsonl)分别完成 18/20 和 4/5 个规范化键任务，共 61 次输入。[外部示例](../bench/evidence/browser-grounding-2026-12-14/sites.jsonl)共 13 次输入。
- 首次构建 `024eccc5f42d` 对[首次保留组](../bench/evidence/browser-grounding-2026-12-14/first/reserved.jsonl)完成 3/5。G13 的 businessName 合并大小写后意外包含敏感缩写。改为先保留词界并专测 SSN、userSSN、SSNNumber。修正之后的 4/5 属于已知样本复测。H12 请求 Customer Account Number，保留拒绝。
- [坐标记录](../bench/evidence/browser-grounding-2026-12-14/boxes.json)显示 B12、B13 的文本框底边为 1316 和 1033 CSS 像素。[加高开发组](../bench/evidence/browser-grounding-2026-12-14/tall.jsonl)和[加高保留组](../bench/evidence/browser-grounding-2026-12-14/tallhold.jsonl)在固定请求下合计完成 24/25。加高视口是诊断条件，插件没有自行滚动。
- [125 次同指令对照](../bench/evidence/browser-grounding-2026-12-14/pairs.jsonl)使用较高视口和相同初始表单状态。25 个原页复现 24 个完成和 1 个受限拒绝。分别禁用最后一个目标、添加指针可穿透的遮挡、打开模态框或插入隐藏重名标签，四组各 25 次均未产生输入事件。排除原本就拒绝的 H12，剩余 96 对都从完成切换为拒绝。

## 可靠性与残余风险

- [86 个控制用例](../bench/evidence/browser-grounding-2026-12-14/controls.jsonl)符合预期。15 个完成、1 次只读预览、56 次零事件拒绝、14 次干扰中止。后者包括取消 beforeinput、标签修改后还原、邻居值变化及最后一步发生冲突。网页脚本引起的变化不会自动回滚。[中文演示](../bench/evidence/browser-grounding-2026-12-14/demo.jsonl)在 320、375、768 和 1120 像素宽各测 5 种状态，20 项符合预期。
- [13 个新增自动保存用例](../bench/evidence/browser-grounding-2026-12-14/storage.jsonl)使用回环 HTTP、真实 SQLite 和独立 JSON 文件。正常、预填、全部已填及延迟发布四项完成。另九项按预期停止，覆盖越步、修改其他记录、缺少写入、双源不一致、终态偏移、计划冲突等。开发时同步拦截 POST 使回调等待自身，改为仅在这个本地应用中由浏览器直接访问回环服务，再执行全部 13 项。
- [既有布局控制](../bench/evidence/browser-grounding-2026-12-14/legacy.jsonl) 94/94 符合预期。[MiniWoB++ 固定 16 个种子](../bench/evidence/browser-grounding-2026-12-14/layout.jsonl)中，前后两版严格模式各完成 3/16，原有扩展配置完成 16/16。
- [旧混合表单并行回归](../bench/evidence/browser-grounding-2026-12-14/drafts.jsonl) 25/26 符合预期。review-normal 在两次自动保存后读到 `unavailable`，已写入两个字段，未发送第三次输入，也没有声称成功。最终包在同一机器上[单独复跑一次](../bench/evidence/browser-grounding-2026-12-14/solo1.jsonl)及[第二次](../bench/evidence/browser-grounding-2026-12-14/solo2.jsonl)，各 26/26 符合预期。没有放宽状态确认时限。并发负载下的偶发中止仍需关注，现有日志不能确定根因。

## 构建与证据

[测试代码](../test/autonomy.browserRecord.test.ts)把宿主与内嵌求解器和独立枚举的 4096 个小图逐一对照，另测策略拒绝及坐标错位。172 项相关测试、类型检查、构建、509 个模块的导入检查和 510 个文件摘要检查通过。源码改动与首轮全仓检查重叠时，两次接线扫描输出不一致。源码固定后重新执行 `npm run verify` 退出码为 0。8433 项测试中 8423 通过、9 跳过、1 个 O-#10 计时用例按项目规则在插桩下豁免，单独运行通过。源码行覆盖 96.62%，全局 82.02%。

发布包 `dsh-computer-use-plugin-1.0.0-75e69a50c403.tgz` 共 552 个文件。SHA-256 为 `8f062c94082f66a88b806ee2c364e7d044c78ac4c9f612d9f2473336f8248f84`。使用[校验清单](../bench/evidence/browser-grounding-2026-12-14/validation.json)核对摘要。源码仓库包含[公开输入清单](../bench/evidence/browser-grounding-2026-12-14/inputs.json)、演示、复现步骤和原始结果，第三方页面未打入软件包。
