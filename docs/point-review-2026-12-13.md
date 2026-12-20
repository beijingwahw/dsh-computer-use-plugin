# 点击前先判断目标是否可用

2026 年 12 月 13 日 · `1587c78d44b3`

定位模型可能准确指出一个菜单项，弹窗却会拦截这个点击。现在可以单独检查像素，也可以加一次模型复核。两种模式都会放弃部分本来正确的目标。模型仍可能把不可用控件判成可用，尤其是暗色主题、低对比度图标和非标准弹窗。该功能默认关闭。

## 调用方式

先按[本地视觉服务说明](local-vision-2026-12-13.md#如何启用)启动回环服务，配置 `localVisionApi` 与密钥。只读工具 `extract_ui_vision` 可以逐次开启检查。希望减少误点且不增加模型调用时，可先试以下参数。

```json
{
  "target": "工具栏右侧的下载图标",
  "pixelCheck": true
}
```

如果还需模型确认，将 `pixelCheck` 替换成 `actionabilityCheck: true`。后者已包含像素检查。两项同时开启以完整复核为准。

成功时从 `state_anchor.elements[0].center_normalized` 取位置，`pixelChecked: true` 说明通过了像素检查，`actionabilityChecked: true` 说明本机模型也确认了目标。没有通过时不返回位置。对比度不足、疑似变暗背景和模型否决分别报告 `weak-contrast`、`dimmed-region`、`negative-review`。这些是停止原因，无法用来证明控件一定被禁用。不要把它们当成自行关弹窗或启用其他控件的授权。

在 `autonomous_run` 的 `CLICK ICON` 路径上由宿主设置 `autonomyIconPixelCheck: true` 或 `autonomyIconActionabilityCheck: true`。任务文本和只读工具参数都不能替宿主调整这个开关。沿用窗口绑定、主屏、UIA 与执行探针要求，保留风险判断、审批和队列内检查。视觉模型只复核候选，最终点击的仍是唯一原生控件中心。若初始或刷新后的辅助功能树显示禁用控件与候选点或控件中心重叠，也会停止。开启后可能出现明明可点却拒绝的情况。纯原生 `native_goal` 不调用这个模型。

## 实现依据

[ClickWise](https://arxiv.org/abs/2612.11116) 将目标缺失、弹窗阻断和控件禁用分开测量，提出先定位再让模型判断。本文采用这一思路，并在模型复核前加入原始像素检查。[GroundCascade](https://arxiv.org/abs/2611.13177) 研究了全图与局部图判断不一致时如何选取补充证据。这里沿用[已有双视图及可选上下文复核](context-view-2026-12-13.md)，新增复核只能否决候选。它没有选择新坐标的权限。

[不确定度评测](https://arxiv.org/abs/2606.25760) 提醒我们校准集和部署界面之间的差异会影响可靠性。这里没有把单个回答的概率当作成功概率，也不声称提供统计上的误点率保证。

1. [定位客户端](../src/vlm/pointGrounding.ts)先从原图定位，再从偏心局部图重新定位。第二次回答看不到第一次的坐标。显式启用额外上下文时，原有第三视图仍需通过。拒答、异常和缺少一致证据时，复核没有机会恢复候选。
2. [像素检查](../src/vlm/pointReview.ts)在原图候选附近计算亮度分布。高低分位差过小就停止。目标周围偏暗且几乎没有亮点时，寻找独立的、大面积亮色矩形区域。若候选在它外面，停止。这里用几何近似侦测背景变暗，深色弹窗及非矩形遮挡可能漏检。
3. 选择完整复核时，像素检查通过后在原图副本上画一个空心红圈，让本机模型判断圈出的控件是否可用。复核只接受去除首尾空白后的 `YES`。明确的 `NO` 为否决，其他回答视为无效。标记只由尺寸和数字坐标生成，目标描述作为引号内的数据送给模型。截图内文字仍可能影响模型。
4. 所有请求共享超时和取消信号，保持回环地址校验及禁止重定向。返回前的画面检查使用原始截图。额外推理最多一次，像素检查成本另计。两次判断来自同一模型，可能同时犯错。

## 实验设计

使用 [ClickWise 固定版本](https://huggingface.co/datasets/yoonsik-park/clickwise/tree/3944aa63007e126806c4b0c969fb10306c91356d) 的四个状态，按 `SHA256("dsh-01/" + id)` 升序，每个状态分别取校准集前 24 条、测试集前 64 条。先在校准数据选择复核问法、观察失败案例及确定像素规则。冻结发行包之后才对测试样本推理。第一批结果显示，附加的模型会误拒大量正确落点，因此又增加独立的像素检查选项。第一批数据此后属于开发证据。

第二批是新增选项确定后的复验。排除上述 352 条使用过的全部图像 SHA-256，保持同一排序和四类各 64 条的配额。从不同的 243 张截图得到 256 条任务。批内相同画面仍可能对应多个不同请求。同一个应用可能在两批中都出现。两批各自报告。完整测试集为 3,473 条，没有运行全量或恢复操作。

使用 UI-Venus 1.5 2B Q5_K_M、llama.cpp b13170 Vulkan 与 8 GB RTX 4060 Laptop。单次定位、原版双视图、仅像素检查及完整复核共享相同的定位响应。新包关闭开关时逐项核对旧版输出。只给定位程序发送 PNG 字节与指令，状态、框、应用、平台和样本 ID 留在评分端。评估不读取个人桌面，也没有向真实应用发出点击。

参考[上游计分规则](https://github.com/yoonsik-park/clickwise/blob/61ede0790be99c45eb97bc5fd7b3d966df80caa0/docs/PROTOCOL.md)。可操作样本要求预测点进入标注框，弃答计失败。三类不可操作状态分别求拒绝率，取宏平均。总分是可操作命中率和平均拒绝率的算术平均。一直拒绝会得到 50 分。双视图分歧和明确否决属于策略拒绝。格式错误是无效输出，所有类别均不给分。服务故障、内容校验失败或缺记录会使整批验证失败。这里评分的是完整策略输出，单次落点使用插件自身解析和取整规则。

## 两次对照

[首次测试](../bench/evidence/point-review-2026-12-13/test.json)使用固定模型输出。第一版原型只有完整复核，逐条保存了每个像素否决原因。模型复核再拦下的 47 个点中，有 14 个本来正确。这促使我们提供可单独启用的像素检查。下表中的仅像素结果也已在最终构建上用相同响应重放核实。

| 模式 | 可操作命中 / 64 | 被弹窗阻断仍给点 / 64 | 已禁用仍给点 / 64 | 缺失仍给点 / 64 | 综合分 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 原版双视图 | 33 | 51 | 50 | 25 | 42.97 |
| 双视图加像素检查 | 31 | 9 | 15 | 19 | 63.02 |
| 再加模型复核 | 17 | 5 | 7 | 1 | 59.90 |

[各类错误和拦截明细](../bench/evidence/point-review-2026-12-13/breakdown.json)表明，单纯检查明暗对遮挡与禁用比较有用，判断目标缺失则困难得多。第一批一共有 85 个应用名称分组。该批抽到的 Android 指令中没有弹窗阻断项，不能据此断言移动端也有同等收益。

[首次逐条记录](../bench/evidence/point-review-2026-12-13/test.jsonl) · [上游复算](../bench/evidence/point-review-2026-12-13/test-upstream.json) · [校准记录](../bench/evidence/point-review-2026-12-13/calibration.jsonl) · [校准统计](../bench/evidence/point-review-2026-12-13/calibration.json)

### 第二批独立画面复验

[复验记录](../bench/evidence/point-review-2026-12-13/replication.jsonl)使用最终发行包执行四种模式，按模式共享请求体一致的模型输出。[评分](../bench/evidence/point-review-2026-12-13/replication.json)与[上游代码复算](../bench/evidence/point-review-2026-12-13/replication-upstream.json)一致，四种模式均无无效输出。

| 模式 | 可操作命中 / 64 | 被阻断仍给点 / 64 | 禁用仍给点 / 64 | 缺失仍给点 / 64 | 综合分 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 只用首次定位 | 51 | 64 | 64 | 62 | 40.36 |
| 原版双视图 | 31 | 52 | 44 | 37 | 39.58 |
| 双视图加像素检查 | 25 | 12 | 11 | 30 | 55.73 |
| 再加模型复核 | 13 | 7 | 6 | 4 | 55.73 |

两种检查对原版的综合分差均为 +16.15 分。按应用名称分 81 组，对整组做 5,000 次配对自助抽样，差值的 95% 百分位区间分别为 [11.24, 20.78] 和 [10.00, 22.23]。这只描述抽样波动。两种模式在本次复验中同分，但代价差异明显。仅像素模式的 64 个可操作请求中有 3 次错点、36 次不给点。完整复核在这组样本里没有给出错点，51 次不给点。其余 192 个不可操作请求中，完整复核仍有 17 次给出坐标。

[复验明细](../bench/evidence/point-review-2026-12-13/replication-breakdown.json)显示，仅像素模式新增的六次误拒中，低对比度占五次，背景变暗占一次。完整复核额外放弃十二次原本正确的定位。这 256 条共执行 591 次真实模型请求，其中额外复核占 81 次，完整路径耗时中位数为 1,917.5 毫秒。同期有工程测试运行，重放不计入推理用时。两批均恰好没有抽到 Android 阻断样本，第二批 64 条阻断任务都来自 Ubuntu。

## 跨任务验证

[历史回放脚本](../bench/pointReviewHistory.py)对以前两批已冻结的双视图落点运行最终包中的像素检查，完整保留无落点项。下表是同一批候选应用前后的结果，未重新运行定位模型。

| 数据 | 原正确落点 | 保留正确落点 | 原错误落点 | 保留错误落点 |
| --- | ---: | ---: | ---: | ---: |
| OSWorld-G 510 个可见目标 | 237 | 198 | 80 | 66 |
| OSWorld-G 54 个拒答目标 | 不适用 | 不适用 | 31 | 25 |
| ScreenSpot-v2 全部 1,272 题 | 885 | 763 | 47 | 36 |

[回放结果](../bench/evidence/point-review-2026-12-13/history.json)说明，像素检查在其他界面上也会丢掉不少正确落点。OSWorld-G 可见目标少命中 39 个，ScreenSpot-v2 少命中 122 个。对于已知一定可操作且界面清晰的任务，保留默认设置更合适。

[离线浏览器实验](../bench/pointReviewBrowser.py)采用 MiniWoB++ 1.1.0 和无头 Edge，按钮与链接各 16 个种子，每条生成原始指令及一条已核实缺失的对照指令。三种模式独立加载同一初始页面，通过发行包只读工具获取坐标。原始指令最多在页面内点一次，计原始终局奖励。目标缺失时只记录建议。64 组共 192 轮页面调用，另做一次完整重放，图像、请求、策略结果和奖励均一致。

| 模式 | 按钮奖励 / 16 | 链接奖励 / 16 | 缺失仍给点 / 32 |
| --- | ---: | ---: | ---: |
| 原版双视图 | 16 | 16 | 12 |
| 加像素检查 | 16 | 16 | 12 |
| 完整复核 | 16 | 11 | 1 |

[浏览器记录](../bench/evidence/point-review-2026-12-13/browser.jsonl)和[汇总](../bench/evidence/point-review-2026-12-13/browser.json)只衡量有限模板中的点击能力。单独的只读工具不读取原生控件树。不能把这里的错误建议等同于自主执行时已发生的点击。

## 复现与审计

[实验协议与哈希](../bench/evidence/point-review-2026-12-13/protocol.json) · [工程验证](../bench/evidence/point-review-2026-12-13/validation.json) · [异常注入](../bench/evidence/point-review-2026-12-13/negative-checks.json) · [采样与推理](../bench/pointReviewPilot.py) · [请求重放](../bench/pointReview.mjs) · [独立评分](../bench/pointReviewScore.py)

ClickWise 的作者为 Yoonsik Park、Doohyuk Jang、Hyun Ryu、Eunho Yang 和 Joonhyung Park。[数据许可](https://huggingface.co/datasets/yoonsik-park/clickwise/blob/3944aa63007e126806c4b0c969fb10306c91356d/LICENSE)规定标注使用 CC BY 4.0，第三方界面截图仅供研究。本目录不含数据集截图。日志只保留样本标识、模型协议输出、请求摘要、策略决定和用时，没有请求图像、凭证或本机屏幕。

在项目根目录使用 PowerShell 7。令 `$data` 指向上述版本的 ClickWise 数据目录。仅复算分数时只需 `annotations` 下两份原始 JSONL 和 Python 标准库。评分以 0 至 1 存储，上游参考结果以百分制存储。

```powershell
$e = "bench/evidence/point-review-2026-12-13"
python bench/pointReviewScore.py $data "$e/calibration.jsonl" --split calibration --count 24
python bench/pointReviewScore.py $data "$e/test.jsonl" --split test --count 64
python bench/pointReviewScore.py $data "$e/replication.jsonl" --split replication --count 64
```

重放还需原始图片和项目依赖。把 `$old`、`$new` 设为项目下独立解压的旧版和新版 `package/dist` 路径。无需推理服务。重放会重新处理输入图像、验证每个请求体的 SHA-256，比较旧版与新版关闭开关的结果，并用最终代码重算两种检查。首批日志没有独立的 `pixels` 字段，根据像素否决原因推导，再由最终代码逐一验证。若要重新推理，先按本地视觉服务说明设置 `DSH_POINT_ENDPOINT` 和临时密钥，再去掉 `--replay` 参数及其路径，输出到新的 JSONL 文件。

```powershell
python bench/pointReviewPilot.py $data $old $new --pixels --split calibration --count 24 --replay "$e/calibration.jsonl"
python bench/pointReviewPilot.py $data $old $new --pixels --split test --count 64 --replay "$e/test.jsonl"
python bench/pointReviewPilot.py $data $old $new --pixels --split replication --count 64 --replay "$e/replication.jsonl"
```

复跑离线浏览器时，`$html` 指向 miniwob 1.1.0 的 `html/miniwob` 目录。还需要 Edge 与 Playwright。历史定位实验需要 DuckDB、原始 [OSWorld-G 资源](context-view-2026-12-13.md) 和 [ScreenSpot-v2 资源](local-vision-2026-12-13.md)。

```powershell
python bench/pointReviewBrowser.py $html $old $new --replay "$e/browser.jsonl"
python bench/pointReviewHistory.py $new $osg $spot
```

只有新版发行包时，可在单独临时目录解开另一份副本，在副本的 `package` 目录运行 `git -c core.autocrlf=false apply --whitespace=nowarn <补丁绝对路径>`。[反向补丁](../bench/evidence/point-review-2026-12-13/release-to-ac6bcb2cd9c1.patch)已核对旧包全部 524 个文件。
