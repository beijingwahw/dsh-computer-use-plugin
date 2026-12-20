# 指定面板里的表单操作与进度核验

2026-12-14 · 构建 `71d0e8c00742` · [本地演示](browser-scoped-forms-demo.html) · [对照结果](../bench/evidence/browser-scoped-forms-2026-12-14/summary.json) · [迁移试验](../bench/evidence/browser-scoped-forms-2026-12-14/transfer-summary.json) · [构建核验](../bench/evidence/browser-scoped-forms-2026-12-14/validation.json)

**最直接的变化**　现在可以告诉插件在哪个标签页或折叠区修改选项。它先进入指定区域，等表单出现，再根据已勾选的内容计算还需要哪些点击。每次改动之后，浏览器都会重新核对整组选项。只要有一项不符合预期，就停止后续操作。

## 在本地试用

打开[离线页面](browser-scoped-forms-demo.html)。页面里有两个“保存”按钮。默认显示“常规”，另一个表单会在切换到“通知”约 450 毫秒后加载。页面可以手动操作，记录实际事件，不会联网，也不会写入业务数据。插件的任务结果以工具回执为准。

按[浏览器接入说明](browser-goal-2026-12-14.md)启用 `autonomyEnabled`，绑定可信本地 Chromium 的 `autonomyBrowserEndpoint`、`autonomyBrowserTargetId` 与完整的 `autonomyBrowserPageUrl`。表单和面板功能均默认关闭。宿主需要同时启用 `autonomyBrowserExplore` 和 `autonomyBrowserChoices`。只对受信任的页面启用。不要在目标文本中提供配置、调试端口或权限。

先向 `autonomous_run` 发出只读预览请求。

```json
{
  "goal": "在「通知」标签页中勾选「摘要」，取消勾选「广告」，选择单选项「每周」，然后点击「保存」按钮，然后确认状态「已保存」",
  "browser_goal": "preview"
}
```

- **通知尚未打开**　预览不会切换标签页。它返回 `target_visible: false`、`form_pending: true` 和 `minimum_clicks: 2`。这里的两次只是打开和点击末尾按钮的下限，尚未读取隐藏表单。
- **通知已打开且加载完成**　初始状态下，“摘要”已勾选，“广告”已勾选，频率是“每天”。预览返回 `change_indices: [1, 2]` 和 `required_clicks: 3`。序号从零开始，末尾按钮也算一步。若选项已全部满足，只需点一次保存。
- **执行**　将 `browser_goal` 改为 `"execute"`。执行时重新观察，每次点击分别接受策略和权限检查。初始页面共需 4 次点击，依次为“通知”、“广告”、“每周”、“保存”。“安全提醒”始终保持开启。若只给 3 步，打开面板后就会停止，未改动任何字段。

折叠区可以使用“在「通知」折叠区中”开头。下面是同一任务的英文写法，适用于相应的英文页面。

```json
{
  "goal": "In the section \"Notifications\", check \"Digest\", uncheck \"Ads\", select radio \"Weekly\", then click button \"Save\", then verify status \"Saved\".",
  "browser_goal": "preview"
}
```

[表单语法](browser-choices-2026-12-14.md)支持至多 16 个具名选项。可以省略末尾的状态要求。表单修改必须给出明确的面板名称或直接使用原有的整页表单指令。“切换标签页，找到并……”仍只用于寻找单个点击目标。页面文字必须精确匹配，不能把任意自然语言当成可靠的操作计划。

## 如何判断是否真的完成

| 回执字段 | 可确认的事实 |
| --- | --- |
| `browser_click.navigation` | 打开哪个面板，是否观察到点击并确认面板已显示 |
| `browser_click.form.edits` | 哪些选项已点击，以及点击后的完整状态是否通过核对 |
| `browser_click.form.verified_at_button` | 调用末尾按钮时，选择状态是否满足计划 |
| `browser_click.event` | 末尾按钮的事件。中间字段的点击不会改变此项 |
| `browser_click.status_verified` | 指令要求的页面状态是否新出现并稳定。具名面板表单要求该提示在同一活动面板内 |
| `browser_click.downstream_verified` | 配置了[独立状态源](browser-state-2026-12-14.md)且整个任务通过时，是否观察到约定的持久化变化 |

确认导航后仍不能继续时，`panel_stop` 区分三种情况。`target_not_seen` 表示观察期内未见完整匹配，也可能是仍在加载。`unconfirmed` 表示无法确认候选，如重复名称或节点替换。`insufficient_steps` 表示预算不足以覆盖剩下的改动和按钮。首次观察就失败或后续操作中断时，可能没有这个字段。

**失败后先检查当前状态。** 已执行的改动可能保留。观察到点击并不保证服务器保存成功。页面也可能已经保存，但没有显示要求的提示。不要自动重试提交。

## 设计依据与实现

| 研究 | 本项目采用的做法 |
| --- | --- |
| [WebDART，ACL Findings 2026](https://aclanthology.org/2026.findings-acl.568/) 根据新发现的页面信息重新规划 | [目标解析与分步执行](../src/autonomy/browserGoal.ts)将面板导航和选项修改分别计数。进入面板后才确定操作清单与剩余预算 |
| [When to Look Again，2026-12-07 预印本](https://arxiv.org/abs/2612.12163) 研究何时需要新观察 | 预先绑定完整计划中的节点和直接事件处理器。每一步仍要求新观察和新决策，避免旧信息延续到下一次点击 |
| [WaitLens，预印本](https://arxiv.org/abs/2610.32482) 研究 GUI 等待时机 | [观察器](../src/autonomy/browserTarget.ts)区分暂未加载、目标稳定与可见冲突。使用 DOM 和几何信息。整条路径不训练或调用等待模型 |
| [VLAA-GUI，预印本](https://arxiv.org/abs/2604.21375) 分开处理成功验证和循环识别 | [主循环](../src/autonomy/autoPilot.ts)接收浏览器核实的表单进度，避免把不同选项造成的小幅图像变化当作循环。普通视觉循环检测仍工作 |

本次是以上思路的工程实现。论文使用的模型、训练数据和整套基准并未在此复现。

1. [面板身份](../src/autonomy/browserPanels.ts)限定为同一文档中一个可验证的 ARIA 分组，最多 8 个标题。记录标题、目标区域、可见性和选中关系。只在目标面板显示后读取表单文字和选中状态。
2. 指定面板内的单击和表单可以等待内容。约每 55 毫秒重新观察，等待上限为驱动超时和 2.5 秒中的较小值，仍受会话与任务总时限约束。打开后的确认与查找共用这段时间。候选通常至少稳定 100 毫秒，曾经缺失或在决策前平移的目标至少 250 毫秒。尺寸、滚动位置、窗口或身份变化会阻止继续。表单绑定后所有选项的位置都必须保持一致。
3. [表单核对](../src/autonomy/browserChoiceWorld.ts)要求可见的原生控件、明确的标签和一致的表单归属。检查面板外潜在同组单选按钮和共享表单归属的控件，只使用结构信息。操作前后验证完整选中状态、标签、节点和几何位置。属于表单的末尾按钮必须为 `type="button"`。不支持跨框架、自动滚动、原生跳页提交或任意自定义控件。
4. **整屏重复与重复操作分开判定。** 当前会话必须匹配目标，步骤编号必须对应刚完成的选项，点击事件必须已观察到，完整状态和下一步绑定也必须核实。只有从计划开头连续完成的选项数严格增加时，才重新开始记录本轮视觉历史。重复回执、单纯增加步骤编号、导航、未确认的点击或末尾按钮都不算新进度。目标判定、人工审批、无效果检测与总预算保持原样。

## 本地对照

在同一台机器的独立 Edge 配置中比较 `ba09435017fd` 和 `71d0e8c00742`。[96 对任务](../bench/browserScopedForms.py)逐对检查初始截图哈希与指令。测试页面向本机 HTTP 服务提交请求，插件通过只读 SQLite 连接核验状态。独立评分器另开连接读取记录，核对事件、提交内容、账号、其他设置、版本和提示。执行器未收到期望点击序列、加载时序或测试编号。

| 任务 | 旧版完成 | 新版完成 | 新版工具调用中位数 |
| --- | ---: | ---: | ---: |
| 立即显示按钮 | 8/8 | 8/8 | 709.5 ms |
| 延迟显示按钮 | 0/8 | 8/8 | 1,256.5 ms |
| 分批渲染 | 0/8 | 8/8 | 1,430.5 ms |
| 带忙碌标记 | 4/8 | 8/8 | 1,249.5 ms |
| 具名面板中的多选与单选 | 0/64 | 64/64 | 1,586 ms |

前四行是两版均能解析的指令，合计从 12/32 到 32/32。最后一行是新增语法，旧版无法解析。64 个表单覆盖中英文、标签页与折叠区、16 种初始组合，每个组合跨 4 种渲染时序。新版 64 个表单共点击 192 次，提交 64 次。[原始记录](../bench/evidence/browser-scoped-forms-2026-12-14/current.jsonl)保留耗时与收据。

**代价**　立即可用且两版都成功的 8 个按钮任务，调用中位数由 592 增至 709.5 毫秒。其他组旧版包含快速失败，不能用它们估算成功执行的提速。两版分批运行，部分测试与其他本地进程重叠，计时仅用于识别开销。

[26 个控制场景](../bench/evidence/browser-scoped-forms-2026-12-14/controls.jsonl)包含 2 次成功预览、1 次正常保存、1 次要求授权和 22 次失败。共 5 个场景发出 POST。除正常保存外，有 2 次数据库正确更新但页面提示不符，1 次未写入，1 次错误更改账号，均未报告成功。外部关联单选按钮、重复控件、预算不足、目标缺失和执行中节点替换均未提交。[演示页的 9 次实测](../bench/evidence/browser-scoped-forms-2026-12-14/demo.json)单独记录。

## 原始网页与改编任务

[迁移脚本](../bench/browserScopedTransfer.py)对 MiniWoB++ 1.1.0 的 `click-option`、`click-checkboxes`、`click-checkboxes-transfer`、`click-checkboxes-large` 逐题运行三个版本。对每题重载页面，重置测试种子，轮换执行顺序。改编前的任务区截图哈希和原始指令逐题一致。

- 原始组保留页面及原指令，只记录点击。改编组给指令加上明确的面板名。原有控件被暂存，打开目标标签页或折叠区 450 毫秒后再挂载。同名提交按钮在另一个表单内。任务生成器、原始控件、事件处理器、计时器和评分函数保持不变。
- 完成要求包括原任务结束且得分为 1、事件顺序与目标完全一致、原控件仍在、旁边表单未被误改。插件得不到目标列表。任务没有连接持久化验证源，`downstream_verified` 保持为假。
- 这些样本只覆盖上述四类模板，改编组属于本地干预测试。它们不能证明全套 MiniWoB++、OSWorld 或真实跨应用任务的通过率，也不能用于宣称世界排名。

| 样本 | 原始页面 | 改编标签页 | 改编折叠区 |
| --- | ---: | ---: | ---: |
| [修复前候选包](../bench/evidence/browser-scoped-forms-2026-12-14/candidate-c6dc9c67765a/transfer-summary.json)，10600–10607 | 32/32 | 31/32 | 32/32 |
| [修复后相同样本](../bench/evidence/browser-scoped-forms-2026-12-14/transfer-summary.json)，10600–10607 | 32/32 | 32/32 | 32/32 |
| [修复后新增样本](../bench/evidence/browser-scoped-forms-2026-12-14/new-summary.json)，11650–11657 | 32/32 | 32/32 | 32/32 |

**提前停止的复现**　候选包 `c6dc9c67765a` 在 10604 的长表单标签页上核实了 8 个不同选项，加上首次切换共完成 9 步。[诊断](../bench/evidence/browser-scoped-forms-2026-12-14/candidate-c6dc9c67765a/stop.json)显示整屏图像指纹触发三态循环判断。[修复前](../bench/evidence/browser-scoped-forms-2026-12-14/candidate-c6dc9c67765a/repeat.jsonl)和[修复后](../bench/evidence/browser-scoped-forms-2026-12-14/repeat.jsonl)各在 4 个新浏览器环境中复测相同三组。该标签页由 0/4 到 4/4，每次完整执行包括一次导航、12 次勾选及一次提交。原始与折叠区版本两轮各 4/4。这些重复运行不计入上表。[主循环单测](../test/autonomy.oscillation.test.ts)还确认，8 次有证据的改动后若画面在两个状态间往返且不再产生新进度，6 帧就能重新触发循环检测。

**回归与保留的失败**　[旧用例对照](../bench/evidence/browser-scoped-forms-2026-12-14/regressions.json)逐行比较任务、事件、结果和回执，排除计时、构建号、单独统计的图像哈希及新增的 `panel_stop`。共 318 条记录，事件和结果一致。原始的 96 个面板查找任务中，任务本身给了 96 次满分，按实际目标点击仅完成 86 个。其余 10 个均为 `click-tab-2-medium`。本地任务脚本在选出目标文本后清空第二个标签页，目标随之消失时，点页签也会得分。插件在这 10 次均返回 `target_not_seen`，没有宣称点到目标链接。另 36 个刻意缺少目标的任务中，错误目标点击和成功声明均为零。

查找任务中有 4 个首帧哈希差异，稳定后的 96 个画面一致。36 个缺失目标用例的旧档未记录首帧，该字段无法比较，稳定后有 1 个画面哈希不同（`click-tab-2-hard`，9852）。这组仅按任务、动作与结果比较。

首个候选包在旧的 80 个表单上曾有 1 次提前停止（种子 10016）。随后[同一候选包的 3 次复跑](../bench/evidence/browser-scoped-forms-2026-12-14/candidate-c6dc9c67765a/diag-10016.jsonl)均成功，无法确认首次失败的原因。正式包全量重跑为 80/80。早期测试程序有两个问题，跨面板单选夹具在初始化时改变了保护项，测试桥在只点按钮时漏传了独立验证结果。修正后重新执行，早期[7 条试跑记录](../bench/evidence/browser-scoped-forms-2026-12-14/pilot-controls.jsonl)单独保留。所有统计均按构建与用例分开。

## 复核方法

测试环境为 Windows、Node 24、Python 3.14、Edge 159 与 Playwright 1.66。环境与文件哈希见[核验记录](../bench/evidence/browser-scoped-forms-2026-12-14/validation.json)。在仓库根目录运行，Python 需能导入 Playwright 和 MiniWoB++。无需真实账号、模型或系统输入。只复算归档时可运行下面三条命令，输出文件必须尚不存在。不要禁用 Python 断言。

```powershell
$log = "bench/evidence/browser-scoped-forms-2026-12-14"
python bench/browserScopedForms.py $log --mode audit --output "$env:TEMP/scope-summary.json"
python bench/browserScopedTransfer.py "$log/transfer.jsonl" --audit --output "$env:TEMP/scope-transfer.json"
python bench/browserScopedTransfer.py "$log/new.jsonl" --audit --start 11650 --output "$env:TEMP/scope-new.json"
```

重新运行时，`$old` 和 `$new` 指向两个解包目录中的 `package/dist`，`$html` 指向 MiniWoB++ 的 `html/miniwob` 目录，`$out` 是新的空目录。本次比较两版均用最终的测试桥。

```powershell
python bench/browserScopedForms.py $old --mode paired --output "$out/previous.jsonl"
python bench/browserScopedForms.py $new --mode paired --output "$out/current.jsonl"
python bench/browserScopedForms.py $new --mode controls --output "$out/controls.jsonl"
python bench/browserScopedForms.py $out --mode audit --output "$out/summary.json"
python bench/browserScopedTransfer.py $html $new --output "$out/transfer.jsonl"
python bench/browserScopedTransfer.py $html $new --start 11650 --output "$out/new.jsonl"
python bench/browserChoices.py $html $new --mode paired --output "$out/prior-choices.jsonl"
python bench/browserChoiceControls.py $new --mode mixed --output "$out/prior-mixed.jsonl"
foreach ($mode in @("controls","faults","depth","search")) {
    python bench/browserPanels.py $html $new --mode $mode --output "$out/prior-$mode.jsonl"
}
python bench/browserPanels.py $html $new --mode missing --start 9850 --count 6 --output "$out/prior-missing.jsonl"
```

归档提供从本次发布包恢复[旧版](../bench/evidence/browser-scoped-forms-2026-12-14/release-to-ba09435017fd.patch)和[候选版](../bench/evidence/browser-scoped-forms-2026-12-14/release-to-c6dc9c67765a.patch)的补丁，均在独立的解包副本内用 `git -c core.autocrlf=false apply` 验证过，每个版本的 534 个文件与原包逐字节一致。补丁根目录为副本中的 `package`。仅为复现旧实验另存了[旧测试桥差异](../bench/evidence/browser-scoped-forms-2026-12-14/host-to-ba09435017fd.patch)，其根目录是仓库副本。

已核对 52 项专项测试、3 份命令行审计输出和[17 种故意损坏的记录](../bench/evidence/browser-scoped-forms-2026-12-14/audit-checks.json)。类型检查、构建、发布包导入检查和 `npm run verify` 均通过。Windows 下使用 `DSH_TEST_CONCURRENCY=6`。全量共 8,316 项，8,306 项通过，9 项跳过。计时测试 O-#10 按项目的覆盖率插桩豁免规则在无插桩环境单独复跑通过。全局行覆盖率 82.27%，`src` 为 96.50%。这些数值衡量工程测试范围，不能推导真实任务成功率。
