# 浏览器能否真正点中指定按钮

2026-12-14 · 构建 `57b60fee73dd` · [本地实验](browser-reach-demo.html) · [对照数据](../bench/evidence/browser-reach-2026-12-14/summary.json) · [发布与测试记录](../bench/evidence/browser-reach-2026-12-14/validation.json)

按钮中心可能被另一个按钮挡住，但边缘仍然能点击。也有相反的情况，遮罩挡住了页面，鼠标事件却能穿过它。这个选项同时检查两种情况。只有在遮挡来自同一指令中明确指定、已绑定的同级按钮时，插件才尝试换一个落点。

## 在本地复现

打开[按钮命中实验](browser-reach-demo.html)。默认情况下黄色的“核对”挡住蓝色“预览”的中心。页面上可以切换普通遮罩、可穿透遮罩和遮挡比例，点击事件只在当前页面记录。手动操作后先点“重置实验”。

按[浏览器接入说明](browser-goal-2026-12-14.md)在可信的本机隔离浏览器中固定调试服务、目标页 ID 和完整页面 URL。宿主需要开启 `autonomyEnabled` 和 **`autonomyBrowserReachCheck`**。连续点击还需要开启 [`autonomyBrowserSequence`](browser-sequence-2026-12-14.md)。两项按钮功能默认均关闭，无法通过任务参数自行开启。请先向 `autonomous_run` 发送预览请求。

```json
{
  "goal": "点击「预览」按钮，然后点击「核对」按钮，然后确认状态「已核对」",
  "browser_goal": "preview"
}
```

预览只读。第一步的 `state_anchor.point` 使用视口 CSS 像素，`x` 和 `y` 为建议落点，`width` 和 `height` 为视口宽高。出现 `peer` 时，其值是遮挡按钮在指令中的下标，从 0 开始。默认演示中第一个按钮的 `peer` 应为 1。坐标仅适用于当次页面布局，不能跨页面复用。

如需执行，将同一请求的 `browser_goal` 改为 `execute`。执行会重新绑定并按原有策略逐步授权。每步的落点记录在 `state_anchor.browser_click.sequence.entries[].point`，单按钮的落点记录在 `state_anchor.browser_click.point`。请结合 `event`、`status_verified` 和 `downstream_verified` 解读。落点记录单独不能证明点击已送达或业务已完成。

## 检查流程

1. [检查页面](../src/autonomy/browserTarget.ts)。同一顶层文档必须有焦点，目标名称、角色和可用性必须匹配，拒绝模态框和同名歧义。开启本选项后，直接按钮目标及按钮序列要求原生 `<button>`。链接、面板和表单继续沿用原检查方式。单个按钮目标没有已知同伴，因此不会尝试绕开中心遮挡。
2. [选择区域](../src/autonomy/browserReach.ts)。以取整后的中心为起点，对周围 7 × 7 个 CSS 整数点做 DOM 命中测试。中心区域遇到的遮挡必须能归因于同一个已请求的按钮。两个按钮之间不能存在第三层会接收指针的元素。按遮挡矩形分出上下左右候选，优先选择短边较宽、离中心较近的区域。候选短边至少要有 8 个整数位置，候选中心周围 49 个采样点须全部命中原按钮或其子节点。
3. [绑定同级按钮](../src/autonomy/browserSequence.ts)。遮挡者必须是本条指令中另一枚实际绑定的按钮。拒绝多层相互遮挡、节点替换和位置变化。若先点击了上层按钮，后面仍需它来解释遮挡，就会再次检查它。
4. 核对 Chromium 的[无障碍树](https://github.com/ChromeDevTools/devtools-protocol/blob/master/pdl/domains/Accessibility.pdl)中原节点的角色、名称和可用性。再用 [DOM.getNodeForLocation](https://github.com/ChromeDevTools/devtools-protocol/blob/master/pdl/domains/DOM.pdl)检查落点，并在忽略 `pointer-events: none` 限制的模式下检查落点和四角，寻找正常命中测试可能跳过的图层。只接受同一文档中的原节点或它的后代。
5. 提交前重读宿主前置条件，复核当前目标及处理器。最后在同一个页面脚本任务里重算 DOM 命中、比对原始身份和几何并调用 `HTMLElement.click()`。插件继续使用脚本触发的点击。下面的独立鼠标重放只在离线评测中使用。

### 适用边界

- 某些样本只能看到按钮边缘，名称依据 DOM 文字和浏览器计算出的无障碍名称确认。即使字形被遮挡也可能通过。只在可信页面使用。要求人能目视完整文字的场景应保留人工复核。
- 49 个 DOM 样本和 5 个额外的穿透图层样本不能证明所有像素均可见。无障碍树、浏览器命中测试与最终脚本调用之间存在时间差。瞬时图层、委托事件、画布内容和服务器副作用不在完全可验证的范围内。
- 坐标在本次检查的页面上可命中，并不保证鼠标悬停、按下、抬起时页面不变。要求真实用户事件的网站可能忽略脚本点击。没有额外的物理输入回退。前面步骤发生的修改可能保留。

## 研究依据

[ClickWise，2026 年 12 月预印本](https://arxiv.org/abs/2612.11116)将目标是否存在、是否可达、是否可用拆开评估。本次把重叠恢复与拒绝不当操作一并测量。[Seg2Click，2026 年 10 月预印本](https://arxiv.org/abs/2610.16234)研究如何从可执行区域选取点击位置。本项目利用浏览器几何和逐点命中实现区域选择，并用另一条浏览器输入路径独立验证。未训练论文模型，也未在这两篇论文的数据集上复现分数。

## 配对结果

公开任务采用 MiniWoB++ 1.1.0 测试模式的原页面和指令。对比[旧包默认路径](../bench/evidence/browser-reach-2026-12-14/prior.jsonl)与[新包开启复核](../bench/evidence/browser-reach-2026-12-14/release.jsonl)。逐题校验任务区起始截图和指令的哈希。点击顺序从页面捕获，满分由原任务的结束状态和原始奖励 1 判定。

| 样本 | 旧版满分 | 新版满分 | 新版成功后重放满分 |
| --- | ---: | ---: | ---: |
| 用于复查上一轮失败的 64 题 | 57/64 | 64/64 | 64/64 |
| 新增的顺序和定时任务 | 141/152 | 150/152 | 150/150 |
| 新增的单按钮任务 | 43/48 | 43/48 | 43/43 |
| 合计 | 241/264 | 257/264 | 257/257 |

- 对于**新增的 200 题**，满分率从 92% 提升至 96.5%。其中 10 题从未完成变为满分，1 题从满分变为未完成。旧的 64 题参与了问题诊断，不应当作新的泛化证据。
- 完整 264 题中，共 19 题采用了偏离中心的落点，包含全部 17 题新增成功。新版所有成功题目都重新载入原任务，再用 Playwright 鼠标按回执坐标和任务要求的间隔点击。471 次输入的事件坐标与回执一致，页面观察到受信任的浏览器事件，257 题全部重获满分。重放只包含插件已成功的题目，使用隔离的无头 Edge，没有测试桌面物理鼠标。
- 新版 7 个失败样本都没有产生点击。[单独复测](../bench/evidence/browser-reach-2026-12-14/diagnosis.jsonl)显示，5 题存在同名按钮，种子 42031 的露出窄边只有 6 和 7 个 CSS 像素。这 6 题两版都停止。种子 42126 的两个按钮相距较远，旧版完成，新版首次执行失败，之后独立重载 10 次全部完成。首次失败的原因尚未定位，统计中仍计为失败。
- 时间成本依任务而异。两版都成功的普通顺序任务中，主机端中位耗时从 342 增至 421 毫秒。定时任务从 2200.5 变为 2197.5 毫秒，单按钮从 153 变为 114 毫秒。测试与仓库检查并行，负载随时间波动，这些耗时不能单独归因于复核步骤。三个模板的结果也不能推断跨应用表现或全球排名。

### 控制实验

[30 个干预场景](../bench/evidence/browser-reach-2026-12-14/controls.jsonl)覆盖了未声明的遮挡物、不同父节点、节点替换、无障碍名称变化、等待期间出现的遮罩、反向操作、动态出现和权限不足等情况。包括 5 次成功执行、1 次只读预览、23 次预期失败、1 次需要权限。逐题断言了事件数量及顺序。部分中途停止的样本已发生第一步点击。

[81 组演示页测试](../bench/evidence/browser-reach-2026-12-14/matrix.jsonl)覆盖 3 种视口和设备像素比组合、3 类遮挡来源及 9 档遮挡比例。在同一页面分别关闭和开启复核做只读预览，随后开启复核执行。开启后有 39 组成功、42 组停止，和预先设置的预期一致。12 组同级按钮重叠由拒绝变为可执行，18 组遮住落点的穿透遮罩由放行变为拒绝。每个成功布局都分别重放落点中心及四角，共 195 次双按钮重放，390 次鼠标点击均按顺序命中。预览结果不能代替关闭复核时的执行结果。

## 复现

使用 Node.js 24.21.0、Python 3.14.8、Playwright 1.66.0、Edge 159.0.4402.55 和 MiniWoB++ 1.1.0。设置 `$old`、`$new` 为旧包和新包解压后的 `package/dist` 路径，`$html` 指向 MiniWoB++ 的 `html/miniwob` 目录，`$out` 为新建空目录。在仓库根目录运行。

```powershell
python bench/browserReach.py --dist $old --root $html --out "$out/prior.jsonl"
python bench/browserReach.py --dist $new --root $html --reach --out "$out/release.jsonl"
python bench/browserReach.py --dist $new --controls --out "$out/controls.jsonl"
python bench/browserReach.py --dist $new --sweep --out "$out/matrix.jsonl"
python bench/browserReach.py --dist $new --root $html --diagnose "$out/prior.jsonl" "$out/release.jsonl" --out "$out/diagnosis.jsonl"
```

两个版本共用[测试桥](../bench/browserGoal.mjs)和[评测脚本](../bench/browserReach.py)。原样本使用种子 41200–41239 和 41260–41283，新样本使用 42000–42127、42140–42163 和 42190–42237。复测脚本会根据本机结果选择差异样本，时序和个别拒绝情况可能与本次不同。

在本版解包目录的独立副本中，以 `package` 为根应用[旧包恢复补丁](../bench/evidence/browser-reach-2026-12-14/release-to-fc2e15260637.patch)，已核对旧版全部 538 个文件的字节。另存的[旧测试桥补丁](../bench/evidence/browser-reach-2026-12-14/old-host.patch)仅用于恢复以往实验，以仓库副本为根应用。
