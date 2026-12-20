# 把页面上的值填对，也要核对它从哪里来

2026 年 12 月 14 日　构建 `274e365aa796`　[离线演示](browser-transfer-demo.html) · [评测汇总](../bench/evidence/browser-transfer-2026-12-14/summary.json) · [构建与文件校验](../bench/evidence/browser-transfer-2026-12-14/validation.json)

如果网页显示的目的地已经错了，逐字复制、检查输入框、看到“已保存”这三步都可能成功。即使提交后立刻查到错误，自动保存也可能早已发生。这个版本给宿主增加了一个选择，在写入前就把网页来源、独立记录和目标字段核对一遍。仍可只用网页模式，但它无法判定来源的业务真实性。

## 两分钟试用

1. 打开[本地实验页](browser-transfer-demo.html)，使用独立、可信的浏览器配置。按[接入步骤](browser-goal-2026-12-14.md)设置本机调试端点 `autonomyBrowserEndpoint`、页面 ID `autonomyBrowserTargetId` 和完整页面地址 `autonomyBrowserPageUrl`。本地演示不需要状态文件。
2. 由宿主开启 `autonomyEnabled`、`autonomyBrowserText`、`autonomyBrowserTransfer`。两个表单开关默认关闭，工具请求不能自行开启。按宿主策略逐步授权，表单至少需要 `sensitive` 权限。可选 `autonomyBrowserNativeInput` 只改变最后一次按钮操作。
3. 预览下面的 `autonomous_run` 请求。预览会读取选中的来源，但不触发输入。检查 `state_anchor` 中的 `source=matching`、`field_count=2`、`change_indices=[0,1]`、`required_steps=3` 和 `text_input=dom_transfer`。

```json
{
  "browser_goal": "preview",
  "goal": "按标签将表格中的值填入表单，然后点击「保存」按钮，然后确认状态「已保存」"
}
```

4. 确认页面、权限和步数后把 `browser_goal` 改为 `execute`。执行时会重新读取，预览不锁定值。表格先列城市，表单先填团队。核对两者的对应关系和保存次数。选择“更换来源”后复用同一句指令，值应换成星河组与成都。
5. 选择“已有正确值”时只改城市。“已有冲突值”时应在输入前停止。“中途改动来源”时保留已填的团队，停止填写城市和保存。页面不会自动运行插件，手动输入也可触发这些演示效果。[六次运行记录](../bench/evidence/browser-transfer-2026-12-14/demo.jsonl)包含预览。

### 可用指令

| 用途 | 指令 |
|---|---|
| 只取一个键，目标名可不同 | `将表格中「城市」的值填入「目的地」，然后点击「保存」按钮` |
| 明确执行顺序 | `Copy table "Port" to "Port" and copy table "Route" to "Route" and press "Save", then verify status "Saved".` |
| 将所有文本框按标签匹配 | `Fill each labeled field from the table and press "Save"` |
| 取文本区内容 | `将文本区「摘要」的内容填入「备注」，然后点击「保存」按钮` |
| 取有明确次序的无名文本区 | `Copy the text from the 2nd text area and paste it into the textbox and press Submit.` |

优先使用显式键和目标。按标签匹配会授权页面范围内**所有**符合条件的普通输入框，字段顺序和数量由页面给出，执行时可能与预览不同。只有在可信的固定页面上才适合这个模式。想锁定字段集、对应关系和原值时，请同时配置下方的第 3 版状态计划。

## 让独立记录参与决策

假设业务端从可信存储导出同一笔记录的完整 JSON 投影。初始内容可以是

```json
{
  "original": {"Port": "LakeTown", "Route": "GardenLine"},
  "draft": {"Port": "", "Route": ""},
  "saved": false,
  "audit": "unchanged"
}
```

把下列计划写入仅宿主可控制的独立文件，将 `autonomyBrowserStatePath` 指向**计划文件**的绝对路径。示例的页面地址、目标和记录路径需要匹配宿主实际配置。只读状态文件由业务端发布。不要把页面自己声称的成功状态或从它抄来的数据当作独立来源。

```json
{
  "version": 3,
  "goal": "Copy table \"Port\" to \"Port\" and copy table \"Route\" to \"Route\" and press \"Save\", then verify status \"Saved\".",
  "pageUrl": "https://example.invalid/dispatch",
  "stateFile": "C:\\demo\\record.json",
  "timing": "edit",
  "copies": [
    {"key": "Port", "field": "Port", "from": "/original/Port", "to": "/draft/Port"},
    {"key": "Route", "field": "Route", "from": "/original/Route", "to": "/draft/Route"}
  ],
  "commit": [{"pointer": "/saved", "before": false, "after": true}]
}
```

宿主也可通过 [BrowserStateSource](../src/autonomy/browserState.ts) 提供 `plan` 字符串和只读的 `read(signal)`。此时计划省略 `stateFile`。文件和回调同时启用时，两个计划除文件路径外必须相同，两路记录都要通过核对。两个副本若共享同一个错误源，结果仍可能一起出错。

- `copies` 与动作顺序一一对应。显式映射按指令顺序，按标签匹配采用表单顺序。无名来源或目标的相应名字为空字符串。路径使用 JSON Pointer。允许重复读取同一标量，禁止写入路径重复、读写重叠、祖先覆盖及原型键。
- 输入前，来源必须与宿主原始字符串完全相同。网页和业务记录的目标要同时为空或同时等于目标值。已经一致的字段占用原有索引但跳过写入，任何冲突都会阻止开始。
- `edit` 表示每次填写立即保存。例中应先只更改 `draft.Port`，随后更改 `draft.Route`，最后才允许 `saved` 变化。`submit` 表示输入期间业务状态必须保持原状，按下按钮时才允许统一变更。两种模式均核对整份投影，包括无关字段。计划中 `commit` 至少需要一项，最后一步必须产生可观测变化。
- 每步派发前再次取样，样本年龄上限为 500 毫秒。动作后最多等 2 秒，首次确认至少需要 3 次一致读数并跨越至少 150 毫秒。允许短暂发布延迟，拒绝冲突或已确认副本的回退。观测与写入之间仍存在时间窗口。不同进程和其他操作者不受本插件的进程内占用约束。
- 回执的 `state_anchor.browser_click.form` 给出编辑序号与复核结果。`state_transition.source_matched` 仅表示初始来源通过独立比对。最终应同时核对任务结果、`state_transition.status` 和 `downstream_verified`。未接入独立读回时后者为假。已发出的输入、页面事件和 HTTP 请求不会自动撤销。缺少确认时先查真实记录，再决定下一步。

## 本次改动的依据

| 研究 | 在本项目中如何检验 |
|---|---|
| [WebRelay](https://arxiv.org/abs/2612.02298)，2026 年 12 月预印本 | 关注中间值与过程证据。固定同一指令，只换一个来源值，然后分别打乱表格和表单，检查每个实际提交值。 |
| [Baya](https://arxiv.org/abs/2611.06039) 和 [CaMeL](https://arxiv.org/abs/2503.18813) | 先确定允许的动作，再处理页面数据。这里使用有限语法和绑定的浏览器节点。网页提供的值不再次进入指令解析器，也不能提供状态路径。没有复现论文的模型、网站 API 或安全证明。 |
| [Capable but Careless](https://aclanthology.org/2026.emnlp-main.55/)，EMNLP 2026 | 同屏相邻数据可能被意外带入。将未选中来源、已有目标值与选中值设为不同标记，分别观察结构化传输、截图次数、回执和本地轨迹。 |
| [BreakingWeb](https://arxiv.org/abs/2609.35814) 和 [WebArena-Pro](https://arxiv.org/abs/2611.17955)，后者被 NeurIPS 2026 E&D 接收 | 保持指令不变，单独改变页面、响应或存储。将请求、事件、状态及任务结束条件分开评分。本文使用本地实验，没有运行两篇论文的完整基准。 |

### 执行规则与边界

[解析与数据校验](../src/autonomy/browserTransfer.ts)先确定表格映射、按标签关联或文本区选择，再绑定一个明确按钮和可选状态。[页面隔离环境](../src/autonomy/browserTransferWorld.ts)解析实际节点。[浏览器驱动](../src/autonomy/browserTarget.ts)独立检查来源命中、目标可访问名称、按钮和处理函数。[目标会话](../src/autonomy/browserGoal.ts)核对原始授权，按动作索引保存进度。[状态投影](../src/autonomy/stateDelta.ts)由宿主提供读写路径。

用 `S` 表示解析后的来源值向量，`D₀` 表示初始表单。只有 `D₀[i]` 为空或等于 `S[i]` 才能开始。对每个需要写入的索引，执行器只允许该位置从空值变成指定来源值，其他位置必须精确保持上一步状态。每步重查原始节点、布局、标签、来源和整个表单。状态计划还要求同一份业务记录只发生该步声明的变化。整个过程不使用系统剪贴板、键盘粘贴或模型续写。

- 仅适用于绑定的同一顶层文档、可见且可命中的简单控件。最多一张 32 行的双列表格，1 至 8 个普通文本输入框，最多 16 个文本区。优先使用显式标签。无关联标签只允许严格的双子节点布局且标签紧邻左侧。无名文本区按序号选择要求 DOM 顺序与单行或单列布局一致。
- 所选字符串长度最多 128 个 UTF-16 代码单元，使用受限字符集。文本区读取整个 DOM 值，可能包括需要滚动才能看见的部分，保留允许的行尾空格。多行内容、复杂合并单元格、密码、支付、框架、跨页或任意自然语言推理不在范围内。规则不能识别所有秘密。仅使用非敏感数据。
- 表单写入使用原生值设置器与合成 DOM 事件，站点可能拒绝。监视来源子树变化和编辑事件，并在同一事件循环内取出待处理记录。可以检出文字先改后恢复、同名节点替换等情形。无事件且在两次检查间恢复的属性写入、局部遮挡、外部样式变化和读回结束之后的副作用仍有盲区。
- 已绑定的数据仅供本次执行使用。策略核对时会接触真实标签和值。没有可重放的恢复令牌。只在可信隔离环境使用，宿主、浏览器与页面脚本均可能接触可见内容。

## 同一应用上的四种核验方法

[存储原始记录](../bench/evidence/browser-transfer-2026-12-14/storage.jsonl)来自 16 个场景，各跑 4 次，使用相同的指令与场景初始画面。四组都使用这次构建的执行器，只切换状态计划。这里的第 2 版指状态计划格式。上一版插件本身无法解析新的来源指令。

实验端在页面加载前生成真值，通过回环 HTTP 接收真实请求，保存请求体和每次请求到达前的 SQLite 与 JSON 快照。判定要求请求数量、顺序、每次载荷、历史、最终两份记录和页面确认全部正确。错误请求指请求体与该步应有内容不符。服务器收到正确请求后自行写错记录，属于另一类故障。

| 核验方式 | 报告成功 | 证据完整的成功 | 证据不足的成功 | 总请求 | 含错误值的请求 | 已发保存请求 |
|---|---:|---:|---:|---:|---:|---:|
| 只看页面 | 15 | 6 | 9 | 43 | 5 | 16 |
| 第 1 版，要求末步前保持原状 | 2 | 2 | 0 | 17 | 1 | 2 |
| 第 2 版，提前写好每步正确值 | 6 | 6 | 0 | 30 | 2 | 9 |
| 第 3 版，先对来源再逐步核验 | 6 | 6 | 0 | 27 | 0 | 9 |

第 1 版会把正常自动保存识别为提前变化，6 个正常场景只完成了 2 个。第 2 版给了很强的先验条件，每次都预先从正确记录算出目标值，仍要等到首次错误自动保存后才发现不符。两条伪造来源的案例中，第 2 版发出 3 个请求，其中 2 个含错误值。第 3 版在这两条案例中连第一次聚焦都没有发生。

第 3 版也有明确的检测时限。10 个异常场景中，2 个在输入前拒绝，5 个在一次自动保存请求后停止，另 3 个已发出保存请求才发现问题，分别是保存错误、末步没有持久化、页面未确认。仅统计最终通过率会掩盖这些差别。

## 复现、对照与失败记录

实验使用 Windows 上独立的无界面 Edge 159.0.4402.55、Playwright 1.66.0、MiniWoB++ 1.1.0 原始本地 HTML。运行解包后的生产工具，测试宿主阻止系统输入和外部模型调用。评测器独立计算字段预期值，检查页面事件、点击时的实际值、任务结束标志与原始奖励。每个样例先运行旧包 `2c4daa9746ff`，在确认无监测到的操作、无完成信号，控件身份、布局、值、焦点和滚动位置保持不变之后，才在同一页面运行新包。两组使用同一评测宿主和同一组权限，开启了浏览器鼠标提交。顺序固定，测试任务的语法在开发阶段已知。

| 未修改的公开任务 | [回归组](../bench/evidence/browser-transfer-2026-12-14/public.jsonl) | [构建后新种子组](../bench/evidence/browser-transfer-2026-12-14/fresh.jsonl) |
|---|---:|---:|
| read-table | 48 / 48 | 64 / 64 |
| read-table-2 | 48 / 48 | 64 / 64 |
| copy-paste | 48 / 48 | 64 / 64 |
| copy-paste-2 | 48 / 48 | 64 / 64 |
| 上一版满分 | 0 / 192 | 0 / 256 |
| 当前版满分且提交值准确 | 192 / 192 | 256 / 256 |
| 截图裁剪区逐字节一致的配对 | 187 / 192 | 253 / 256 |

回归组每类使用种子 51300 至 51347。开发中的 `e7cb1c041f57` 首次运行这组样例，修正包裹式文本区的标签后复跑。构建后新种子从 `57000 + (0xa796 % 2000)` 起取 64 个连续整数，即 57902 至 57965。其中 `a796` 是构建摘要前 12 位的末四位。两组各有 13 种指令，回归组 240 个字段，新组 320 个字段。两组都包含重复模板，不能当作数百种不同的工作流程。按首次完整记录计分，不用重试替换结果。没有测量其他系统或跨站任务，不能据此推断全球排名。

截图只比较任务区域，采样大小为 320 × 320 设备像素。回归组的 5 对不同截图都来自 `copy-paste`。独立重载相同种子，只做截图，不调用插件，同样能得到每对哈希。每对相差 5 至 24 个像素。[坐标与控件位置](../bench/evidence/browser-transfer-2026-12-14/pixels.jsonl)保留逐例诊断。[新种子组的 3 对差异](../bench/evidence/browser-transfer-2026-12-14/fresh-pixels.jsonl)也都可在没有插件调用的情况下复现，各差 7、9、10 个像素。只计裁剪区哈希完全相同的配对，新组仍为 253 项全部满分，旧包均未完成。该组 64 次双字段查表中有 28 次目标顺序与来源相反。两组均未观察到复制、剪切或粘贴事件。

- [单变量实验](../bench/evidence/browser-transfer-2026-12-14/contrast.jsonl)固定同一句指令，使用 16 组各 5 个字段的页面。每组依次运行原值、只换一个值、打乱表格、再打乱输入框四种条件。64 次提交和 320 个编辑位置全部正确。每次单独更换一个值，只改变对应字段的结果。打乱两种顺序后，按标签对齐的结果保持不变。
- [受控页面](../bench/evidence/browser-transfer-2026-12-14/controls.jsonl)的 68 项都符合预期。11 次正常执行和 1 次只读预览成功。56 次负例里 35 次无监测事件，另外 21 次已发生事件。只有缺少状态确认的案例实际点击过最终按钮。两个场景要求宿主审批。带普通动词的来源字符串按值填写，带高风险动词的样例在输入前进入审批。
- [数据披露与回执丢失](../bench/evidence/browser-transfer-2026-12-14/disclosure.jsonl)通过测试桥接器观察真实浏览器协议。测试在 4 种来源布局中分别执行预览、正常执行、丢编辑回执、丢提交回执、缺权限、编辑前换节点。24 个案例都只在一次结构化响应中出现选中值，未选中的来源和已有邻近字段的标记均未在所查结构化通道出现。20 份轨迹和工具回复均未检出这 3 个字面标记。8 次人为丢回执均未重复写入或点击，且没有报告成功。这里用 DOM 提交，在浏览器已经处理动作后丢弃返回数据。
- **截图边界**　上面的字面标记检查排除了 JPEG 图像。预览没有截图，4 个正常执行样例各请求了 6 张可视区域截图，权限不足时也可能已采集 1 张。图像可能含相邻内容，宿主策略检查也会看到真实值。评测没有证明端到端保密。指令哈希也不适合保护低熵秘密。
- [上一版的 9 类固定任务](../bench/evidence/browser-transfer-2026-12-14/boundary.jsonl)开启新开关后仍为 96 / 144。`form-sequence-2`、`multi-orderings`、`text-transform` 各 16 项未完成，均未发生所监测事件。按任务与种子比较，144 项的状态、奖励、事件记录与上一版相同，另有 136 对裁剪区哈希一致。[普通表单 47 次](../bench/evidence/browser-transfer-2026-12-14/plain.jsonl)、[多类型表单 40 次](../bench/evidence/browser-transfer-2026-12-14/forms.jsonl)与[多类型持久化 28 次](../bench/evidence/browser-transfer-2026-12-14/typed-state.jsonl)的状态与事件记录也分别复现。

### 保留的开发失败

[早期的 63 次干预](../bench/evidence/browser-transfer-2026-12-14/preliminary/pilot-controls.jsonl)出现 3 个与预期不符的结果。一次来源先改后恢复，旧逻辑仍然提交，现已监视变化记录。另一次宿主要求审批，测试最初错误地期待成功。第三次测试样式没有真的截断文字，现已在测试里断言实际溢出。[第二轮](../bench/evidence/browser-transfer-2026-12-14/preliminary/round2-controls.jsonl)扩展到 68 项。中间包的[数据通道测试](../bench/evidence/browser-transfer-2026-12-14/intermediate/disclosure.jsonl)又发现包裹在标签内且带初始正文的文本区被拒绝，6 项未达预期。修正为提取标签时跳过文本区内部的默认内容。

中间包的[配对记录](../bench/evidence/browser-transfer-2026-12-14/intermediate/public.jsonl)有 191 对截图一致。唯一不同的种子 51330 另做了[十次复测](../bench/evidence/browser-transfer-2026-12-14/intermediate/repeat.jsonl)，十次都满分，九次截图一致。中间包与早期探索保存在各自子目录，不计入最终包成绩。

## 重跑

在仓库根目录使用已安装依赖的 Node、Python 和 Edge，设置 `MINIWOB_HTML` 为含 `read-table.html` 的目录。输出文件必须尚不存在。以下命令对应[公开与受控评测脚本](../bench/browserTransfer.py)和[宿主](../bench/browserGoal.mjs)。每项使用临时浏览器配置或本地回环测试应用，无需真实账号。

```powershell
$root = $env:MINIWOB_HTML
$dist = "tmp/verified-274e365aa796/package/dist"
$old = "tmp/verified-2c4daa9746ff/package/dist"
python bench/browserTransfer.py --dist $dist --public --previous $old --root $root --start 51300 --count 48 --out public.jsonl
python bench/browserTransfer.py --dist $dist --public --previous $old --root $root --start 57902 --count 64 --out fresh.jsonl
python bench/browserTransfer.py --dist $dist --controls --out controls.jsonl
python bench/browserTransfer.py --dist $dist --storage --out storage.jsonl
python bench/browserTransfer.py --dist $dist --contrast --out contrast.jsonl
python bench/browserTransfer.py --dist $dist --disclosure --out disclosure.jsonl
python bench/browserTransfer.py --dist $dist --demo --out demo.jsonl
python -c "import sys,functools;sys.path.insert(0,'bench');import browserFields as b;b.ask=functools.partial(b.ask,transfer=True);b.main()" --dist $dist --root $root --boundary --out boundary.jsonl
python bench/browserFields.py --dist $dist --forms --out forms.jsonl
python bench/browserFields.py --dist $dist --persistence --out typed-state.jsonl
python bench/browserText.py --dist $dist --controls --out plain.jsonl
npm run typecheck
npm run smoke:dist
$env:DSH_TEST_CONCURRENCY = "6"
npm run verify
```

若从源码执行，先运行 `npm run build`，将 `$dist` 设为 `dist`，核对 `.manifest.json` 的内容摘要。需要复原旧包时，在当前包的**独立解包副本**的 `package` 目录内用 `git -c core.autocrlf=false apply --whitespace=nowarn` 应用[版本回溯补丁](../bench/evidence/browser-transfer-2026-12-14/release-to-2c4daa9746ff.patch)。已逐字节比对旧包 544 个文件。本次配对使用同一个新宿主。[旧宿主差异](../bench/evidence/browser-transfer-2026-12-14/old-host.patch)仅用于复原[上次实验](browser-fields-2026-12-14.md)，勿应用到当前工作目录。

源码类型检查、构建、153 项浏览器及相关专项测试、1,721 个文件的遍历检查均通过。`npm run verify` 共 8,414 项，8,405 通过，9 跳过，0 失败。源码行覆盖率 96.58%，全局 82.13%。503 个模块加载通过，命令行入口按既有规则跳过。构建清单的 504 个哈希均一致。安装包共 546 个文件，SHA-256 为 `5f147c361ee0c03ca28329865c31a9b5db9f14a751b9cc5c16afedca3eceef1d`。
