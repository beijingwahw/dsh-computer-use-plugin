# Computer Use 点击决策、执行与复查

2026 年 12 月 19 日。与[上次发布构建](runtime-consolidation-2026-12-19.md)配对。实验包和逐条数据均保留在[复验目录](../bench/evidence/actionability-2026-12-19/reproduction.md)。本轮只涉及本机工作区，未部署。

## 哪些证据能支持一个动作

[ClickWise](https://arxiv.org/abs/2612.11116) 把目标是否可操作分解到可到达性、启用状态和目标存在性，并单独研究恢复。[ConClick](https://arxiv.org/abs/2610.13268) 分析了高相似度干扰控件及其训练方法。本项目借鉴这两个评测问题，在本地策略中检验完整对象、歧义、遮挡和禁用状态。没有训练模型，也没有复现论文中模型或训练方案的性能。

这里的失败分为三类。对可操作截图，点击目标外和没有给出落点分别计数。对缺失、禁用或被挡的任务，只要提出了点击就计为错误。没有提出点击可能意味着请求复查、交上游判断、终止，甚至尝试其他种类的动作。这个比例不能解释成任务完成率或恢复率。

## 源码分工

| 责任 | 文件 | 边界 |
| --- | --- | --- |
| 指令与判据 | [clickTarget](../src/autonomy/clickTarget.ts)、[clickDescription](../src/autonomy/clickDescription.ts)、[criteriaEval](../src/autonomy/criteriaEval.ts) | 解析原始指令、角色、文件与界面选项，派生步骤不得换目标。界面选择需要点击回执。保留已有文件路径与大写双字段命令的宿主路由。 |
| 条件与排除 | [clickGuard](../src/autonomy/clickGuard.ts) | 先检查条件和否定，未能证明条件成立时停止。 |
| 相对和顺序位置 | [clickPosition](../src/autonomy/clickPosition.ts)、[orderedControl](../src/autonomy/orderedControl.ts) | 多词锚点按整个短语计算。序数按几何位置排列，同名禁用项占位但不可点。跨行列、重叠、数量不足时停止。 |
| 文本和目标 | [ocrCaption](../src/autonomy/ocrCaption.ts)、[ocrSubject](../src/autonomy/ocrSubject.ts)、[namedTarget](../src/autonomy/namedTarget.ts) | 只合并同排连续词。点击选择有观测的词框，保存数字和扩展名，限制重复扫描和最大短语长度。列标题和导航需要布局佐证。 |
| 遮挡与融合 | [menuOcclusion](../src/autonomy/menuOcclusion.ts)、[uiaPerception](../src/autonomy/uiaPerception.ts) | 用对话框布局否决后台菜单。无名控件仅借用无歧义的完整词组。禁用文字仍可读，不能充当别的控件名。 |
| 动作和复查 | [disabledControls](../src/autonomy/disabledControls.ts)、[runtime.perceive](../src/autonomy/runtime.perceive.ts)、[runtime](../src/autonomy/runtime.ts)、[workflowStageRecoveryPolicy](../src/autonomy/workflowStageRecoveryPolicy.ts) | 对快照保存禁区，检查屏幕取整、点击重试、宏和拖拽起点。复查保留当前帧禁区，新快照不继承过期证据。 |
| 策略 | [policyEngine](../src/autonomy/policyEngine.ts)、[policyEngineUtil](../src/autonomy/policyEngineUtil.ts) | 精确匹配按原分值记账。确定性路径失败时，若只有一个相关低置信词框，预算允许则请求局部复查。明确点击缺证据直接停止。 |

选择性复查使用历史中相同判据的 inspect 记录去重，受剩余动作、时间和连续无增益预算限制。没有永久去重记录，若调用方清空或截断历史，复查可能再次发生。禁区依赖当前观测到的 UIA 信息，屏幕无新观测时的异步变化仍可能漏掉。菜单遮挡为启发式判定。已知限制还包括图标缺少文字、OCR 错读、跨行字幕、复杂从句和结构化控件的自由目标词项排序。

## 固定回放结果

固定回放所使用的历史紧凑包摘要为 `58829046bb0a536a8322164172984fa0ee9c68f88d96f54e6c406a60596fbc4a`，压缩包 SHA-256 为 `5e1b659b6359b9c2253be612021027bb5bb82efa5178614ab947feb68b3920be`。模块包的导出检查报告在 [exports.json](../bench/evidence/actionability-2026-12-19/exports.json)，历史回放包和模块包分别在 [compact](../bench/evidence/actionability-2026-12-19/compact/dsh-computer-use-plugin-1.0.0.tgz) 和 [modular](../bench/evidence/actionability-2026-12-19/modular/dsh-computer-use-plugin-1.0.0.tgz)。当前源码构建包见下方 [final manifest](../bench/evidence/actionability-2026-12-19/final/manifest.json)。

固定回放共有 1,706 条单步决策。最终包与模块包逐条相同。OSWorld-G 与 ScreenSpot-Pro 的 642 条回放从 33 命中、207 误点降为 41 命中、6 误点。这里的 6 次误点仍是离线 OCR 和固定策略结果，不等同真实桌面成功率。

ClickWise 分组如下。

| 分组 | 规模 | 之前命中 / 点错 / 未点击 | 最终命中 / 点错 / 未点击 |
| --- | ---: | ---: | ---: |
| 已有 48 条 | 48 | 2 / 9 / 9 | 2 / 0 / 10 |
| 新开发集 | 256 | 0 / 64 / 48 | 9 / 1 / 55 |
| 独立复现 | 384 | 5 / 75 / 63 | 7 / 5 / 89 |
| 第三批成对目标 | 184 | 1 / 50 / 35 | 0 / 5 / 46 |

第三批中，46 个可操作截图有 33 个在目标框内存在可信 OCR 词框，16 个同时与指令共享长度至少 3 的词项。这个诊断说明没有词证或缺少语义重合时，策略保持停止是预期行为。5 个不可操作误点来自遮挡组，其中 2 个在禁用组。完整逐条数据在 [results.json](../bench/evidence/actionability-2026-12-19/results.json)，感知诊断在 [perception.json](../bench/evidence/actionability-2026-12-19/perception.json)。

中英文合成集不是自然桌面测试。第一批 64 条从 16/1/23/5/19 变为 19/1/20/4/20，第二批 64 条从 13/5/24/4/18 变为 24/0/18/0/22，第三批 64 条从 18/5/17/6/18 变为 18/3/19/5/19。顺序、角色、条件和相似干扰项均固定。它们用于回归，不用于宣称世界级准确率。

## 验证边界和已知缺口

[verify_package.py](../scripts/verify_package.py)、紧凑包冒烟、类型检查、定向回归和全量门禁均通过。全量门禁记录为 9,100 项，其中 9,091 通过、9 项跳过，覆盖率 80.2%。跳过项是既有计时或环境专用测试，不能解读为通过。

## 当前源码门禁

本轮新增的定向回归共 81 项并全部通过。自然语言 `Select` 和 `Choose` 在列表、菜单、选择器、播放列表及字体选择器中进入界面点击路由，路径、扩展名和上传语义仍进入宿主文件选择路由。多词 OCR 标签按完整短语绑定，减少只点击单词片段的误点。

恢复动作现在保存派发时的快照时间。后置结果必须来自严格更新的快照，同一旧快照、缺失时间戳和时间倒退都会停止恢复链，并返回 `workflow-recovery-observation-stale`。

最新紧凑包已通过内部包校验和紧凑运行时冒烟。模块数为 129，紧凑包文件数为 176，源码包文件数为 605。归档及摘要见 [final manifest](../bench/evidence/actionability-2026-12-19/final/manifest.json)。源码构建摘要为 `9731c93e6611e20a1c1fd4b26887953f43610dbac69a2cfe4d470d559ca254a0`，紧凑包归档 SHA-256 为 `f1090a9ddd056761383500522202d3003dbeafa0dd1d702cdbeafb53faa6cc35`。

本轮没有连接真实桌面，没有发送键鼠事件，没有使用模型推理，没有上传截图，没有部署包。结果只证明离线感知输入和策略回放的一致性。当前方案仍需要真实应用上的 UIA、窗口切换、拖放、弹窗恢复和异步禁用状态验证。OCR 词框缺失、图标无文字、复杂跨句指令和新的遮挡布局会继续触发停止或升级。菜单遮挡使用几何启发式，禁用证据只在当前快照有效。

计时实验的第一次运行误用了旧中间包和旧参考摘要，配对脚本因此拒绝。该失败没有进入最终行为报告，也没有被当成性能结论。模块启动数据应以新的独立输出为准，见 [startup-current.json](../bench/evidence/actionability-2026-12-19/startup-current.json)。旧摘要 [startup.json](../bench/evidence/actionability-2026-12-19/startup.json) 只用于历史比较。

