# 精确名称点击与重叠控件复验

2026 年 12 月 13 日。在 [MiniWoB++](https://miniwob.farama.org/) 的同一项两步任务中，原来的图标路径完成 69/80 个布局，新路径完成 80/80 个。两条路径都使用窗口和控件信息。新路径要求调用者给出准确的控件名称。它解决了按钮中心被遮住时如何点击的问题，仍需另行评估自由规划、无标签图标和跨应用桌面操作。

## 如何使用

在宿主中开启以下配置。新增的 `autonomyNativeControl` 默认关闭。保留已有审批设置。任务文字不能自行开启该能力。

```json
{
  "autonomyEnabled": true,
  "autonomyUiaPerception": true,
  "autonomyW1Exec": true,
  "autonomyNativeControl": true
}
```

用 `list_windows` 确认主屏幕当前前台窗口。以下是 `autonomous_run` 参数示例，窗口编号应替换为实际返回的值。已有宿主绑定时省略 `windowId`。工具不会根据这个参数切换窗口。

```json
{
  "goal": "点击搜索按钮",
  "windowId": "win32:12345",
  "success_criteria": ["CLICK CONTROL: \"搜索\""]
}
```

也支持 `CLICK 控件：「搜索」`。双引号或中文引号中只能有一个名称。大小写、内部空白和全半角必须与控件树提供的名称一致。协议最多接受 40 个 UTF-16 代码单元。当前 [Windows 树序列化](../python_service/dsh_physical/ui_tree.py)最多保留名称的前 20 个字符，长名称可能无法匹配。点探针必须独立确认名称与控件类型。避免使用截断前缀。

- 支持按钮、标签页和复选框。复选框的动作是点击一次，会切换当前状态。若要保证勾选或取消勾选，仍需先读取初始状态并验收结果。
- 同名、名称缺失、像素变化过大、窗口失去绑定、命中禁用控件、有效区域不足或探针不可用时停止。遇到相同的已派发判据时不自动重试。
- 该路径无需视觉模型端点。已有的 `CLICK ICON` 继续要求本机视觉服务，模型拒答不会自动改成具名点击。混合任务仍需满足各自的前提。
- 提交、删除等动作继续适用原风险与审批规则。`CLICK` 判据证明明确目标上发生了点击。验证业务结果时要另外指定结果判据。前台临时绑定不能跨恢复操作沿用。

## 论文如何影响设计

| 研究 | 对本项目的启发 | 落地与约束 |
|---|---|---|
| [GUI-Actor，NeurIPS 2025](https://proceedings.neurips.cc/paper_files/paper/2025/hash/16130af940e9dabb43c726119bd3b42e-Abstract-Conference.html) | 一个控件通常有多个合法落点，区域选择和验证可以分开。 | 以控件边界为候选区域，在整块区域内求解。没有训练论文中的动作头。 |
| [WinDeskGround，ICML 2026](https://proceedings.mlr.press/v306/zhao26f.html) | 窗口堆叠、遮挡与视觉干扰会影响定位。 | 保留前台窗口绑定，排除其他控件覆盖的部分。未知遮挡仍要通过实时探针检查。 |
| [GUI-Cursor，ICML 2026](https://proceedings.mlr.press/v306/zhao26c.html) | 空间判断可以从视觉反馈中获益。 | 使用每步重新感知和派发前画面复核。没有模拟移鼠探索。 |
| [ClickWise，2026 年 12 月预印本](https://arxiv.org/abs/2612.11116) | 可见、可达和可用需要分别检验。 | 分列名称缺失、同名、禁用、弹窗与入队后变化。缺少证据时不给出点击。 |

这里的几何求解器、队列复核和测量方法是本项目的实现。以上论文没有给出下表中的分数。本次没有运行 WinDeskGround 或 ClickWise 全量基准。

## 为什么避开中心

在种子 200，ONE 的横向范围是 144 至 224，TWO 是 116 至 196。ONE 的中心 (184, 186) 实际会命中上层的 TWO。新路径选择 (209, 186)。它周围边长 27 像素的方形完整位于 ONE 内，并且避开 TWO。第二步选择 (130, 204)。[逐布局几何记录](../bench/evidence/native-control-2026-12-13/geometry.json)保留了两个控件的原始边界、中心命中、实际落点和可用半径。

[求解器](../src/autonomy/nativeLanding.ts)把矩形视作半开区间。目标向内取整，障碍向外取整。对半径 r，缩小目标并将障碍向外扩 r 像素。在每个横向区间内，遮挡的纵向区间相同，只需检查中心投影和障碍边缘相邻的横坐标，再合并纵向遮挡区间。二分找到最大可行半径，面积相同时优先靠近中心，再按上、左破平。

选择至少 9×9 个完整像素的正方形，这是保守的工程阈值。相交障碍超过 96 个或控件列表过大时停止。该方法只对已知矩形集合给出几何保证。原生树的截断、未暴露的遮罩和动画可能影响实际点选。父容器被识别为交互控件时也可能造成保守拒绝。[随机测试](../test/autonomy.nativeLanding.test.ts)对 1,200 个含小数边界和多个遮挡的布局逐像素穷举，反转障碍顺序后也得到相同结果。

[策略](../src/autonomy/iconPolicy.ts)在首次观察与第二次读树之间重新检查窗口、名称、角色、位置和半径，复拍落点附近像素。[执行层](../src/autonomy/runtime.ts)跳过文字重心微调和邻点重试，先做一次实时命中检查，进入输入队列后第三次读取控件树、重算落点并再次命中检查。窗口、角色、名称或可用性不符即停止。禁用控件只能占用空间，不会成为候选。

## 配对结果

| 公开任务 | 种子 | 原图标路径，开启上下文复核 | 具名路径，HTML 适配 | 具名路径，Edge 无障碍树 |
|---|---|---:|---:|---:|
| 两步按钮，已知布局 | 200–239 | 35/40 | 40/40 | 40/40 |
| 两步按钮，新增布局 | 260–299 | 34/40 | 40/40 | 40/40 |
| 单按钮，名称存在 | 240–259 | 17/20 | 17/20 | 17/20 |
| 单按钮，名称缺失，统计误点 | 240–259 | 0/20 | 0/20 | 0/20 |
| 复选框，测试宿主允许提交，统计满分 | 300–329 | 未测 | 30/30 | 30/30 |
| 复选框，默认权限，统计准确选中并等待审批 | 300–309 | 未测 | 10/10 | 10/10 |

两步任务指令固定为先点 ONE 再点 TWO。共 80 种随机布局，约束只允许两次点击。原路径未完成的 11 题中有 8 题的按钮中心实际命中另一个控件。其余 3 题为种子 264、265、280，中心可用。两条路径的定位机制也不同，不能把所有改善归给几何避让。两组均没有将失败的两步任务报告为成功。

单按钮正例的两个失败页面各有一对同名按钮，分别是种子 251 的 Okay 与 253 的 okay。种子 254 的 submit 需要审批。这三题均未点击，保留在正例分母中。负例沿用相同截图，将指令换为页面中确实没有的名称。20 个反例未发生误点，样本量不足以推出真实环境的误点率为零。

长任务最少 5 个、最多 12 个随机标签，初始复选框均未勾选。测试页只在点击 Submit 后给出原始奖励。30 次完整任务共 282 次点击，单题 6–13 次，必须页面结束、原始奖励为 1、勾选集合完全正确才计满分。Edge 无障碍树路径单题中位耗时 4.269 秒，HTML 路径为 4.058 秒。计时含浏览器截图、测试进程通信和运行时等待，受机器负载影响。另取其中 10 题只允许 benign，84 次勾选后全部停在提交前，返回 `ACTION_REQUIRED`，不计作完成。临时授权仅存在于隔离测试进程。

## 评测边界与复核

[测试宿主](../bench/miniWobPilot.mjs)把公开的固定格式指令转换为按顺序执行的判据。策略得到像素、位置、名称和实时命中信息，收不到种子、答案、选中状态、页面编号或奖励。具名实验禁止网络请求，未连接视觉服务。测试替换了桌面输入端口，将鼠标事件限定在隔离 Edge 测试区域，浏览器只允许本地文件。

[浏览器适配器](../bench/miniWobPilot.py)一组读取渲染后的按钮与复选框，另一组用 Edge 的无障碍树、布局边界和按坐标查询得到的无障碍节点。后者在命中查询时使用整数 CSS 像素，页面鼠标事件仍使用原始坐标。两种适配在 160 条配对记录中的输入、落点、状态和奖励均相同。它们重复了同一批样本。实验没有运行用户桌面上的真实 Windows UIA、系统鼠标或跨应用任务。

[汇总结果](../bench/evidence/native-control-2026-12-13/results.json) · [运行版本、数据和文件哈希](../bench/evidence/native-control-2026-12-13/protocol.json) · [长任务逐题记录](../bench/evidence/native-control-2026-12-13/long-ax.jsonl) · [审批对照](../bench/evidence/native-control-2026-12-13/benign-ax.jsonl) · [离线计分器](../bench/nativeControlScore.py)

仓库根目录下可直接复算。此步只使用 Python 标准库。对照组复用[上一轮记录](../bench/evidence/context-view-2026-12-13/)中的同一批输入。

```powershell
$py = (Resolve-Path python_service/.venv/Scripts/python.exe).Path
$ev = "bench/evidence/native-control-2026-12-13"
& $py bench/nativeControlScore.py $ev
& $py -m unittest discover -s python_service/tests -p test_native_control_score.py
node --test --import ./test/register.mjs test/autonomy.nativeLanding.test.ts test/autonomy.iconPolicy.test.ts test/autonomy.uiaPerception.test.ts
```

### 重新运行浏览器任务

需要本机 Edge，测试版本为 159.0.4402.55。下面的示例使用独立依赖目录和新的输出目录。默认用本次最终发行构建。去掉 `--ax` 就会使用 HTML 适配器。与旧记录对比时，先核对截图和指令哈希。

```powershell
npm run build
npm run smoke:dist
npm run typecheck
$run = Join-Path $env:TEMP ("native-eval-" + [guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $run | Out-Null
& $py -m pip install --target "$run/deps" playwright==1.66.0
& $py -m pip install --no-deps --target "$run/deps" miniwob==1.1.0
$pages = Join-Path $run 'deps/miniwob/html/miniwob'
$env:PYTHONPATH = "$run/deps"
$env:PYTHONUTF8 = '1'
& $py bench/miniWobPilot.py $pages --native --ax --sequence --start 200 --trials 40 > "$run/seen-ax.jsonl"
& $py bench/miniWobPilot.py $pages --native --ax --sequence --start 260 --trials 40 > "$run/fresh-ax.jsonl"
& $py bench/miniWobPilot.py $pages --native --ax --start 240 --trials 20 > "$run/absent-ax.jsonl"
& $py bench/miniWobPilot.py $pages --native --ax --checkboxes --start 300 --trials 10 > "$run/benign-ax.jsonl"
& $py bench/miniWobPilot.py $pages --native --ax --checkboxes --fixture-submit --start 300 --trials 30 > "$run/long-ax.jsonl"
```

原图标对照需要先按[视觉服务指南](local-vision-2026-12-13.md#如何启用)启动本机模型并设置 `DSH_LOCAL_GROUNDING_KEY`、`DSH_POINT_ENDPOINT`。使用 `--context` 替换 `--native --ax`，保持种子与题量不变。只对两步任务和单击正负对照使用图标路径。

浏览器实验期间的三个构建都留有仅针对发行目录的还原补丁。初版具名路径使用 `9cc7cf8b9e9d`，包括新增的 40 题图标对照。此前的 40 题图标对照与单击正负例使用 `3737320cacab`。Edge 无障碍实验用 `6f6e72c0d825`，增加了对 L1 来源、异常几何和宿主绑定的处理。最终版 `7f567d35b4a7` 移除了两个内部函数的导出，并修复了运行中修订判据时误读初始目标的问题。几何求解和点击派发逻辑未变。所有补丁都已在隔离副本中应用，逐文件核对了清单。

[最终版抽查](../bench/evidence/native-control-2026-12-13/final-check.json)覆盖双按钮 200、201 和复选框 300、301 的允许提交与待审批两种条件。6 次的输入、落点、工具状态及页面结果均与上表对应的无障碍树记录一致。上表整批实验使用各栏注明的构建，抽查没有额外计入样本数。

如需指定对照构建，执行以下命令后在浏览器运行命令里增加 `--release "$copy/dist"`。仅适用于本次最终构建，不能对后续版本直接套用。

```powershell
$revision = '6f6e72c0d825'
$copy = 'node_modules/.cache/native-replay-' + [guid]::NewGuid().ToString('N')
New-Item -ItemType Directory -Path $copy | Out-Null
Copy-Item -LiteralPath dist -Destination "$copy/dist" -Recurse
Set-Content -LiteralPath "$copy/package.json" -Value '{"type":"module"}' -Encoding utf8NoBOM
git -c core.autocrlf=false apply --directory="$copy" --include="$copy/dist/*" "$ev/release-to-$revision.patch"
if ($LASTEXITCODE -ne 0) { throw '补丁不适用于当前构建' }
$manifest = Get-Content "$copy/dist/.manifest.json" -Raw | ConvertFrom-Json
if (!$manifest.contentDigest.StartsWith($revision)) { throw '版本不符' }
foreach ($file in $manifest.files) {
  if ((Get-FileHash "$copy/dist/$($file.path)").Hash -ne $file.sha256) { throw $file.path }
}
```

<details>
<summary>复算 80 个布局的几何结果</summary>

以下 Python 代码在同一个初始画面上比较按钮中心与已记录落点，仅查询命中对象，不会实际点击。任务中第一次点击不改变按钮几何。代码从命令行接收 MiniWoB++ 的页面目录并向标准输出写入重算结果。

```python
from pathlib import Path
from hashlib import sha256
from playwright.sync_api import sync_playwright
import json,sys
sys.path.insert(0,"bench")
from miniWobPilot import BrowserAX
from nativeControlScore import rows
pages=Path(sys.argv[1]).resolve()
dest=Path("bench/evidence/native-control-2026-12-13")
report=[]
with sync_playwright() as pw:
    b=pw.chromium.launch(channel="msedge",headless=True)
    c=b.new_context(viewport={"width":500,"height":320},device_scale_factor=2)
    c.route("**/*",lambda r:r.continue_() if r.request.url.startswith("file:") else r.abort())
    page=c.new_page()
    ax=BrowserAX(page)
    for r in rows(dest/"seen-ax.jsonl")+rows(dest/"fresh-ax.jsonl"):
        page.mouse.move(0,0)
        page.goto((pages/"click-button-sequence.html").as_uri())
        page.evaluate("n=>{Math.seedrandom(n);core.setDataMode('test');core.startEpisodeReal()}",r["seed"])
        page.wait_for_function("WOB_TASK_READY === true",timeout=3000)
        shot=page.screenshot(clip={"x":0,"y":50,"width":160,"height":160},animations="disabled")
        assert sha256(shot).hexdigest()==r["frame_sha256"]
        assert sha256(page.evaluate("core.getUtterance()").encode()).hexdigest()==r["instruction_sha256"]
        boxes={e["label"]:e["bbox"] for e in ax.tree()["elements"]}
        assert set(boxes)=={"ONE","TWO"}
        trial={"seed":r["seed"],"bx":boxes,"steps":[]}
        for name,point in zip(["ONE","TWO"],r["points"],strict=True):
            box=boxes[name]
            x,y=[(box[s+"0"]+box[s+"1"])/2 for s in "xy"]
            covers=lambda u,v:[k for k,a in boxes.items() if a["x0"]<=u<a["x1"] and a["y0"]<=v<a["y1"]]
            probe=lambda u,v:ax.hit(u/320,v/320).get("name")
            assert covers(*point)==[name] and probe(*point)==name
            def valid(radius):
                u,v=point
                if not (box["x0"]<=u-radius and box["y0"]<=v-radius and
                        u+radius+1<=box["x1"] and v+radius+1<=box["y1"]):return False
                return all(a["x1"]<=u-radius or a["y1"]<=v-radius or
                           a["x0"]>=u+radius+1 or a["y0"]>=v+radius+1
                           for k,a in boxes.items() if k!=name)
            radius=next(i for i in range(81) if not valid(i))-1
            assert radius>=4
            trial["steps"].append(dict(target=name,center_hits=covers(x,y),center_front=probe(x,y),
                                       landing=point,radius=radius))
        report.append(trial)
    b.close()
print(json.dumps(report,indent=2))
```

</details>
