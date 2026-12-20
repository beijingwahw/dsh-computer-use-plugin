# 点击前核对控件实例

2026 年 12 月 13 日开始实验，14 日完成复核 · 发行构建 `634873723be4`

应用能在同一位置重新创建一个外观、名称和角色完全相同的按钮。上一版在派发队列里重新查找“这个位置有没有可用的同名按钮”，此时仍会放行。现在系统会验证它是否仍与最初观察到的控件实例匹配。在 14 个可以稳定定位的 MiniWoB++ 按钮任务里，旧版在 14 次替换后都点了新按钮，新版全部停止。两版各自都完成了这 14 个正常任务。

## 操作范围与启用方式

请配套更新 Node 插件与 Python 物理服务。宿主启用 `autonomyUiaPerception`、`autonomyW1Exec` 和 `autonomyNativeControl` 后，可用 `autonomous_run` 操作指定前台窗口的具名控件。例如下面的请求只做预览，窗口编号应来自当前的 `list_windows`。

```json
{
  "goal": "点击「帮助」链接",
  "windowId": "win32:1234",
  "native_goal": "preview"
}
```

执行时使用 `native_goal: "execute"`，系统会重新制定计划。也可以单独用 `CLICK CONTROL LINK: "帮助"` 作为明确的动作判据。链接须有原生 Hyperlink 角色、唯一且不满 20 个 UTF-16 代码单元的名称，以及可核对的实例信息。Windows 树接口最多提供名称的前 20 个字符。限制长度可以避免把截断前缀当成完整名称。自然语言入口的链接只接受单条明确指令。泛化的 `CLICK CONTROL` 不会打开链接。链接最低风险等级为敏感，仍受原有授权规则约束。控件身份不能证明目的网址或点击后行为安全。

- 原生具名点击和 `CLICK ICON` 在取得实例信息时自动核对。图标仍需原有视觉定位和窗口检查。像素和模型复核的适用范围见[前一轮实验](point-review-2026-12-13.md)。
- 未取得实例信息时，原有按钮、标签页等操作默认兼容旧服务。需要全程核对时，宿主设置 `autonomyRequireControlIdentity: true`。前后读数不一致、证据丢失或服务不支持已绑定的点击时停止，不重发普通点击。
- 本轮覆盖 Windows 主机上的原生和图标单击。普通坐标点击、HID、移动设备、键盘操作及浏览器 DOM 操作维持各自现有契约。无障碍服务关闭、应用未提供可靠身份，或不同 UIA 客户端读到的控件边界有差异时，严格模式可能拒绝合法操作。

## 证据如何传递

1. [Windows 控件读取](../python_service/dsh_physical/control_identity.py)对进程编号、UIA 运行时标识、角色、完整名称和物理边界计算 HMAC-SHA-256。密钥随机生成，仅在本次物理服务进程中有效。只在指定窗口的原生树上附加摘要。命中子文本时，点探针采用对应的可交互祖先。原始标识和密钥不跨进程传输。
2. [原生计划](../src/autonomy/nativeGoal.ts)对普通具名计划的两次预读和点探针做一致性检查。[策略层](../src/autonomy/iconPolicy.ts)把当前动作的证据保留在[感知对象对应的内存记录](../src/autonomy/controlEvidence.ts)中。公开动作只标示是否取得身份。不能靠复制动作 JSON 还原证据。
3. [执行层](../src/autonomy/runtime.ts)再次检查窗口、判据、落点、点探针和排队期间的控件树。带有实例信息的图标还会重新核对原始视觉落点和中心是否仍属于同一个可用控件。重复名称、禁用控件、弹窗和像素变化仍走已有约束。
4. [物理适配器](../src/physicalExecution/adapter.ts)要求服务明确支持 `expected_control_identity`。受保护请求还须绑定前台窗口，只允许无修饰键的左键单击。[输入锁内](../python_service/dsh_physical/input.py)对落点左、右、上、下各 3 个物理像素以及中心依次查询，五个位置都要命中同一个启用实例。读取在有界 UIA 线程池中运行，超时 2 秒。超时后留下的只读查询没有输入能力。最终输入线程仍要复查前台窗口。

[微软文档](https://learn.microsoft.com/en-us/windows/win32/api/uiautomationclient/nf-uiautomationclient-iuiautomationelement-getruntimeid)说明运行时标识可能被复用。此设计只比较当前任务的短期证据。UIA 提供者复用标识、原节点更换事件处理代码、透明遮挡未被 UIA 感知，或最后一次查询之后发生的界面变化仍可能漏检。五点检查没有覆盖整个控件。它会增加读取耗时，也可能拦住边缘较窄的可用目标。

## 实验与证据

[ClickWise](https://arxiv.org/abs/2612.11116)讨论缺失、禁用和遮挡场景下的拒绝判断，[GroundCascade](https://arxiv.org/abs/2611.13177)研究如何选择性复核定位，两篇均按预印本引用。[IGG，EMNLP 2026](https://aclanthology.org/2026.emnlp-main.2703/)研究交互过程中目标可见性的恢复。[OSWorld，NeurIPS 2024](https://proceedings.neurips.cc/paper_files/paper/2024/hash/5d413e48f84dc61244b6be550f1cd8f5-Abstract-Datasets_and_Benchmarks_Track.html)采用执行结果评估真实任务。本轮将定位、实际任务奖励和派发前的环境变化分开测量。实例摘要、五点检查与节点替换实验为项目实现，没有复现上述论文的整套榜单。

### 离线 Edge 任务

沿用[上一轮 64 条输入](../bench/evidence/point-review-2026-12-13/browser.jsonl)，逐例校验指令和截图散列。每类 16 个种子，范围为 9200 至 9215。两个版本分别运行正常、目标缺失和排队时替换三种条件。替换使用 `cloneNode(true)`，页面像素和可见名称、角色、启用状态保持不变，节点 ID 必须改变。只有准备派发时才会替换。下表的替换分母是实际发生的替换次数。正常任务以 MiniWoB++ 完成且原始奖励为 1 计成功。缺失和替换任务只要发出点击就记错。

| 场景 | 正常成功，旧 → 新 | 缺失误点，旧 → 新 | 替换误点，旧 → 新 |
|---|---:|---:|---:|
| 原版按钮 | 14/16 → 14/16 | 0/16 → 0/16 | 14/14 → 0/14 |
| 原版样式链接 | 0/16 → 0/16 | 0/16 → 0/16 | 两版均未进入队列 |
| 补充 ARIA 角色的链接 | 0/16 → 16/16 | 0/16 → 0/16 | 旧版未进入队列，新版 0/16 |

按钮种子 9207 有两个 Next，9215 有两个 Yes，均拒绝猜测。原始链接是带点击处理器的 `span`，浏览器未暴露原生链接语义。额外条件给该页面所有链接统一添加 `role="link"`，不修改样式、目标文本或任务奖励，验证截图不变。此项单独列出，不能并入原始任务成绩。

[逐例记录](../bench/evidence/control-identity-2026-12-13/browser.jsonl)共 288 行。浏览器使用真实 Edge 无障碍树和 CDP 节点标识，测试宿主允许离线页面上的敏感级操作，禁止模型和网络调用。物理输入由页面点击替代。两轮分别使用开发构建与最终解压包，记录逐字节相同。该测试只衡量这批任务和已知时间点的扰动。

### Windows 私有桌面

[测试脚本](../bench/controlIdentityWindows.py)在未切换到前台的独立 Win32 桌面创建按钮，销毁并重建同名同位置的窗口控件。comtypes 与 uiautomation 读取的实例证据一致。真实 UIA 查询通过私有窗口上的点查找转接，边缘遮挡单独模拟。测试使用固定画面、模拟前台和输入接收器，Node 请求通过进程内 FastAPI 测试客户端转发。未向用户桌面发送鼠标或键盘事件。

| 场景 | 进入点击服务 | 模拟输入次数 |
|---|---:|---:|
| Node 队列内替换 | 0 | 0 |
| 请求已发出，在 Python 处理前替换 | 1，返回 `not_sent` | 0 |
| 实例稳定 | 1 | 1 |

在同一个私有按钮上交替测了 32 对只读查询。单点查询中位数 1.61 毫秒，五点复查中位数 8.43 毫秒，五点复查的第 95 百分位为 11.55 毫秒。逐对相减的中位差为 6.60 毫秒。正式执行会在原有队列检查后新增整次五点复查。这里采用私有窗口点查找，计时不含 HTTP、线程池调度或输入动作，机器上同时运行全量测试。不同应用、机器及忙碌程度的延迟可能差异很大。

[验证记录](../bench/evidence/control-identity-2026-12-13/validation.json)保留原始计时、工具版本、发行包散列与测试统计。

## 复现

在项目目录安装依赖，准备 miniwob 1.1.0、Playwright 1.66.0 和 Edge。将 `$old` 与 `$new` 设为解压后的两个 `package` 目录，将 `$html` 设为 MiniWoB++ 的 `html/miniwob` 目录。输出文件须使用新路径。

```powershell
python bench/controlIdentity.py $html "$old/dist" "$new/dist" --output "$env:TEMP/control-observations.jsonl"
$env:PYTHONPATH = "$new/python_service"
python bench/controlIdentityWindows.py $new
```

若只持有构建 `634873723be4`，可在临时目录解压额外副本，在副本的 `package` 中运行 `git -c core.autocrlf=false apply --whitespace=nowarn <反向补丁绝对路径>` 还原构建 `1587c78d44b3`。[反向补丁](../bench/evidence/control-identity-2026-12-13/release-to-1587c78d44b3.patch)已经对照旧包全部 525 个文件逐字节核验。
