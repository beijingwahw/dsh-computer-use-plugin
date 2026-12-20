# 给无名输入框定位，并核实写入结果

2026 年 12 月 13 日 · 构建 `ac6bcb2cd9c1`

有些 Windows 应用把“城市”显示成静态文字，旁边输入框的辅助功能名称却为空。此前，有多个这类输入框时，单靠输入框名称无法区分它们。现在可以先查看候选位置，再明确指定标签和方向。只处理可见的右侧或下方输入框。

## 如何使用

沿用[文本表单配置](native-text-2026-12-13.md)。宿主开启 `autonomyEnabled`、`autonomyNativeControl`、`autonomyUiaPerception`、`autonomyW1Exec` 和默认关闭的 `autonomyNativeText`。需要同一版本插件与物理服务，服务必须支持 `guarded_edit_anchor`。从 `list_windows` 取得主屏前台窗口的 ID 并替换下面的示例值。调用 `autonomous_run` 时不传入 `sourceWindowId` 和 `success_criteria`。

```json
{
  "windowId": "win32:12345",
  "native_goal": "preview",
  "goal": "在「城市」中输入「杭州」"
}
```

当控件没有名字，且唯一可见标签与输入框的布局足够明确时，预览中的 `steps` 会带有 `position` 和 `inferred: true`。预览不发送输入。若现场确实为右侧布局，执行时可用以下指令。也可直接发出明确的方向指令。

```json
{
  "windowId": "win32:12345",
  "native_goal": "execute",
  "goal": "在「城市」右侧的输入框中输入「杭州」，在「团队」下方的输入框中输入「北方工程部」"
}
```

英文支持 `Fill the field right of "City" with "Oslo" and fill the field below "Team" with "North"`。输入框本来已有准确名称时，继续使用 `Fill "City" with "Oslo"`。空间指令专用于无名 Edit。仅当窗口中只有一个输入框时，原有不指定标签的单框语法仍可使用。字段上限为 8，使用引号包住标签与原文。一般表单的敏感词、字面值限制、末尾按钮审批与失败后检查已写字段的要求继续适用。

## 为什么需要把定位和写入分开

[EACL 2026 的 FormGym](https://aclanthology.org/2026.eacl-long.175/) 将字段定位列为填表失败的重要原因，作者也单独评估了定位工具。本实现使用 Windows 原生控件的边界和身份，它没有复现论文中的 FieldFinder，也没有运行完整的 FormGym。

1. 只读取指定前台窗口的 L1 树。将静态 Text 和 Edit 单独投影，保留禁用、已命名的控件参与竞争。OCR 文字和 Document 不提供空间配对凭据。根节点是 Pane 时，还要在系统窗口清单中找到唯一匹配的主屏窗口，要求物理边界与根节点完全一致。
2. [双向配对](../src/autonomy/fieldRelations.ts)按文字高度归一化边缘间距、重叠与对齐误差。三套权重分别从标签找输入框、从输入框找标签。六次选择必须一致，并和次选拉开距离。先比较所有方向，最后才检查指令中的方向。指定方向不会让一个次选自动晋级。无方向的预览还会拒绝疑似上下颠倒或跨列的下方布局。
3. [会话](../src/autonomy/nativeText.ts)在首次观察、聚焦和写入时核对窗口、标签、全表状态与命中位置。[物理服务](../python_service/dsh_physical/native_fields.py)将窗口、两个控件的运行时身份、边界、名称、方向与请求文本绑定在同一校验码中。输入锁内复核当前焦点、标签和空值。成功需要写入回执和两次全表复核。已有相同值只核对，发现冲突直接停止，先前的更改可能保留。
4. [When to Look Again](https://arxiv.org/abs/2612.12163) 是 2026 年 12 月 7 日的预印本，研究何时需要重新观察。这里采用手工确定的检查点，没有训练观察策略。同一次检查可以比较多个字段，聚焦和写入之间保留独立复核。UIA 检查与操作系统接收输入之间仍有竞态，无法保证原子性。

## 七语表单关系实验

[LayoutXLM](https://arxiv.org/abs/2104.08836) 引入了包含七种语言人工标注表单的 XFUND。本次按[官方 v1.0](https://github.com/doc-analysis/XFUND/releases/tag/v1.0) 划分，使用 1,043 页训练数据分析规则，固定发行包后再运行 350 页验证数据。推理只看标注为问题、答案的两组矩形。文本、语言、标识、连线都不会传给算法。整页逆序重新运行，映射还原后一致。

**只在恰有一个答案的问题上计算以下比例。** 每个方法的覆盖率是给出候选的问题数除以单答案问题总数。候选精度是答对数除以给出候选的问题数。

| 数据 | 单答案问题 | 给出候选 | 正确 | 误配 | 覆盖率 | 候选精度 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| [训练集](../bench/evidence/field-layout-2026-12-13/xfund-train.json) | 16,170 | 9,520 | 9,502 | 18 | 58.87% | 99.81% |
| [验证集](../bench/evidence/field-layout-2026-12-13/xfund-val.json) | 5,585 | 3,264 | 3,254 | 10 | 58.44% | 99.69% |
| 验证集去掉无方向预览对下方布局的额外限制 | 5,585 | 3,527 | 3,489 | 38 | 63.15% | 98.92% |

在同一批 3,264 个已选问题上，中心最近法答对 1,320 个，按同行右侧或同列下方最近边缘选择答对 2,887 个。若把弃答计为失败，在全部 5,585 个单答案问题上，三者分别答对 2,484、4,376 和 3,254 个。**要求更高的候选精度会少答很多题。** 右侧正确 2,962/2,969，下方正确 292/295。各语言结果如下。

| 语言 | 单答案问题 | 给出候选 | 正确 | 覆盖率 |
| --- | ---: | ---: | ---: | ---: |
| 德语 | 591 | 295 | 294 | 49.92% |
| 西班牙语 | 635 | 330 | 326 | 51.97% |
| 法语 | 883 | 530 | 530 | 60.02% |
| 意大利语 | 1,097 | 606 | 605 | 55.24% |
| 日语 | 441 | 297 | 296 | 67.35% |
| 葡萄牙语 | 1,011 | 526 | 525 | 52.03% |
| 中文 | 927 | 680 | 678 | 73.35% |

验证集还包含 559 个无答案问题和 1,140 个多答案问题，算法分别给出 45 和 385 个候选。这两组都未计入单答案分数。只要标签缺失、版面复杂或字段不完整，靠位置关联就有误导风险。

[事后压力测试](../bench/evidence/field-layout-2026-12-13/xfund-stress.json)逐一删掉原本正确匹配的答案矩形。3,254 次中，无方向算法有 3 次改选其他框，限定原方向后这组样本没有改选。另一次把所有边界取整到 4 像素网格，原本正确的候选有 3,186 个保持，68 个放弃。全量重新选择了 3,279 个单答案候选，其中 11 个错误。该实验使用给定的矩形与角色，不测 OCR、点击、键入、语言理解或可访问性树提取，不能当成 XFUND 官方分数或桌面成功率。

## 实际执行和失败轨迹

[EMNLP 2026 的 GUI-360°](https://aclanthology.org/2026.emnlp-main.684/) 同时保留成功与失败操作。这里也保留了拒绝、部分完成、预览与成功的逐条结果，分别检查有没有写错、遗漏、重复以及错误报告成功。

[浏览器实验](../bench/fieldLayoutPilot.py)在离线 Edge 中创建两个没有名称的输入框，改变页面顺序、控件先后、位置和指令语言。适配器把 Chromium 辅助功能树和命中信息交给发行包，浏览器实际接收点击与文本，独立记录 input 事件、两个终值和先后顺序。使用种子 7100 至 7111，每种布局各 6 条中文和 6 条英文。新旧包逐对核对指令与初始截图摘要，并交替运行顺序。

| 已打包版本 | 右侧 | 下方 | 混合 | 合计 |
| --- | ---: | ---: | ---: | ---: |
| `a086a7a25010` | 0/12 | 0/12 | 0/12 | 0/36 |
| `ac6bcb2cd9c1` | 12/12 | 12/12 | 12/12 | 36/36 |

旧版没有这类指令语法，全部在输入前停止。新版 36 次正常执行均按顺序写入两项。中位耗时 1,271 毫秒，测量期间全量测试也在运行。这里验证的是新增能力，样本共用页面模板，不能外推成通用浏览器性能提升。

- 12 次无方向预览都给出位置，没有点击或写入。相同指令在执行模式下全部拒绝。
- 标签重名、被遮挡或方向指错共 36 次，均在点击前停止。
- 聚焦时标签改名或被同名节点替换共 24 次，均只发生一次聚焦点击。
- 首次填写后两个标签交换共 12 次。已正确写入第一项，第二项保持空白，工具返回失败。
- [评分器](../bench/fieldLayoutScore.py)对整个 168 条记录的试验安排、成对摘要、字段状态、写入次序和报告进行核对。[20 份被改动的记录](../bench/evidence/field-layout-2026-12-13/negative-checks.json)均被拒绝。记录中的泄漏检测只查找四个测试字面值，不能代替完整隐私审计。

另用新发行包[重跑前一版的 496 条用例](../bench/evidence/field-layout-2026-12-13/regression.jsonl)。204 组开关对照中，开启后的 180 个 MiniWoB++ 任务与 24 个合成双语任务全部完成，80 个停止用例及 8 个预览符合预期。去掉耗时字段后，所有记录与上一版逐项一致。

[Windows 夹具](../bench/nativeTextWindows.py)另建未切换为前台的私有桌面。在真实对话框中先创建 Edit 再创建 Static，使编辑框确实没有 UIA 名称。窗口根节点实际为 Pane。使用真实控件命中结果、运行时身份、系统边界和 ValuePattern，Node 适配器通过进程内 ASGI 调用同版 Python 的检查与写入端点。

- 五次带标签的请求中，仅一次写入。不同文字、在途失焦、在途改名和重复写入均被拒绝。
- 完整工具入口在同一窗口依次预览、执行和重跑。写入次数为 0、1、0，只有一次私有聚焦。三轮共读取 31 次 L1 树、31 次窗口边界和 20 次字段状态，仍有性能开销。
- 健康信息、全局前台与屏幕尺寸由夹具提供。画面使用中性图像。焦点和点查找只访问私有线程，聚焦与写入使用 SetFocus 和 WM_SETTEXT。全局键鼠、真实输入法、网络服务部署、多屏和跨应用长任务均未验证。

## 复现与审计

[实验协议及文件哈希](../bench/evidence/field-layout-2026-12-13/protocol.json) · [浏览器记录](../bench/evidence/field-layout-2026-12-13/episodes.jsonl) · [评分](../bench/evidence/field-layout-2026-12-13/results.json) · [Windows 记录](../bench/evidence/field-layout-2026-12-13/windows.json) · [回归](../bench/evidence/field-layout-2026-12-13/regression.json) · [工程验证](../bench/evidence/field-layout-2026-12-13/validation.json)

在项目根目录运行。复核已有记录只需 Python 标准库。

```powershell
python bench/fieldLayoutScore.py bench/evidence/field-layout-2026-12-13/episodes.jsonl
```

重跑关系实验时，从 [XFUND 发布页](https://github.com/doc-analysis/XFUND/releases/tag/v1.0) 获取七种语言的 `*.train.json` 和 `*.val.json`，置于 `$annotations`。数据许可见[原项目说明](https://github.com/doc-analysis/XFUND#license)，本仓库只保留汇总统计与摘要。下方的 `$current` 和 `$previous` 指向项目下独立解压的两个版本的 `package` 目录。

```powershell
node bench/fieldRelations.mjs $annotations "$current/dist" train
node bench/fieldRelations.mjs $annotations "$current/dist" val --stress
```

浏览器测试需要项目依赖、Playwright 与 Edge，Windows 测试另需 Python 服务和 UIA 依赖。在 PowerShell 7 运行以下命令。重跑上一版文本回归另见[原实验步骤](native-text-2026-12-13.md#复现)。

```powershell
python bench/fieldLayoutPilot.py "$previous/dist" "$current/dist" --start 7100 --count 12 > field-episodes.jsonl
python bench/fieldLayoutScore.py field-episodes.jsonl
$env:PYTHONPATH = "$current/python_service;$env:PYTHONPATH"
python bench/nativeTextWindows.py $current --layout
```

如果只保留了新包，可以在独立临时目录解开一份副本，在该副本的 `package` 目录运行 `git -c core.autocrlf=false apply --whitespace=nowarn <补丁绝对路径>`。[发行包反向补丁](../bench/evidence/field-layout-2026-12-13/release-to-a086a7a25010.patch)已对旧包 523 个文件逐字节校验。配对测试使用相同的新版夹具。[夹具反向补丁](../bench/evidence/field-layout-2026-12-13/fixtures-to-a086a7a25010.patch)供在单独副本中审计上次实验的两个改动文件。
