# 浏览器表单怎样证明每一步都写对了

2026-12-14 · 构建 `76cb210a30da` · [离线演示](browser-text-demo.html) · [评测汇总](../bench/evidence/browser-text-2026-12-14/summary.json) · [校验记录](../bench/evidence/browser-text-2026-12-14/validation.json)

如果只检查“已保存”，页面可能把城市写到了备注。即使最终数据库正确，自动保存的第一版也可能把错误城市交给了下一个处理环节。本次改动把字段身份、字段值、页面事件和业务记录分开检查。每填写一项，执行器都要重新确认下一步仍然可以执行。

## 先试一次

1. 在可信的隔离 Chromium 页面打开[活动登记](browser-text-demo.html)。页面只在内存中记数，刷新即可清空。它没有业务后端，试用时不接入业务状态计划。
2. 按[浏览器接入说明](browser-goal-2026-12-14.md)为宿主设置 `autonomyBrowserEndpoint`、`autonomyBrowserTargetId`、`autonomyBrowserPageUrl`，或注入等价的驱动。使用仅限本机的调试端口，锁定页面 ID 和完整 URL。启用 `autonomyEnabled` 和默认关闭的 `autonomyBrowserText`。可选的 `autonomyBrowserNativeInput` 只改变最后的按钮操作，文本输入始终通过 DOM。
3. 先给 `autonomous_run` 发送下列只读请求。检查 `state_anchor.fields`、`change_indices`、`required_steps`、`text_input` 和 `button_input`。空表应编辑索引 0、1，共需 3 步。若手工预填正确的城市，只需编辑索引 1 并点击一次。若城市已有不同的值，即使其他字段为空，也不执行。

```json
{
  "goal": "在「城市」中输入「杭州」，在「团队」中输入「蓝队」，然后点击「保存」按钮，然后确认状态「已保存」",
  "browser_goal": "preview"
}
```

4. 确认当前页面、目标、数据和操作权限后，把 `browser_goal` 改为 `execute`。执行时重新绑定。宿主对每一步分别判断，风险等级至少为 `sensitive`，默认的 `benign` 权限不足时可能返回 `ACTION_REQUIRED`。每次编辑前还会检查最终按钮的策略。预览不能替代授权。执行预算须容纳所有实际编辑和最后一次点击。
5. 查看 `state_anchor.browser_click.form` 中的 `requested`、`required`、`preserved`、`edits`、`verified_at_button`。确认结果时同时看 `status_verified`。只有与独立业务证据一起通过时，才会设置 `downstream_verified: true`。发生冲突后先复核页面和实际记录。执行器不自动补写、重放或撤销，文本任务没有可恢复令牌。

英文例子为 `Fill "City" with "Oslo" and fill "Team" with "Blue" and press "Save", then verify status "Saved".`。可以省略末尾的状态子句，此时没有页面结果证明。指令只从调用者提供的目标解析，页面文字不产生新指令。

## 机制与边界

设初始可见文本字段向量为 **V₀**，第 i 次实际写入的目标下标为 k，调用者要求的值为 x。先确定唯一的字段映射，再依指令顺序构造 **Vᵢ**。其中 **Vᵢ[k] = x**，其余项保持 **Vᵢ₋₁** 的值。原值等于 x 时跳过该字段，原值非空且不等于 x 时整项任务拒绝执行。

- **操作前**核对顶层文档、节点、所属表单、标签、字段约束、可见区域、无障碍角色和落点。计划涉及的控件在第一次写入前就须可用。后续每次写入都会再查当前控件和终点按钮，包括直接事件处理器。
- **操作中**仅聚焦原节点，派发可取消的 [beforeinput](https://developer.mozilla.org/en-US/docs/Web/API/Element/beforeinput_event)。取消、转移焦点或替换节点均可中止编辑。通过检查后调用原节点类型的值设置器，派发 `input`、`change`。这些事件的 `isTrusted` 为假。需要真实键盘事件、输入法或框架专用协议的站点可能无法响应。
- **操作后**检查整个向量、焦点、控件身份和位置，至少跨 100 毫秒重复确认。编辑阶段观察到提前点击或提交会停止后续动作。观察器不会取消网页或用户的事件。若配置了业务步骤，还要在下一次操作前通过该步的独立检查。
- **终点**要求同一按钮仍可用。默认调用 DOM 点击，可选用[浏览器鼠标输入](browser-mouse-2026-12-14.md)。若要求页面状态，唯一且可见的 `role="status"` 要在最后点击后稳定匹配。按钮事件只能证明页面收到输入。定时器、无事件的脚本提交、两次采样之间的写入与回滚、其他系统的副作用都可能看不到。

[解析器](../src/autonomy/browserText.ts)支持 1 至 8 个字段，目标上限 640 个 UTF-16 代码单元，字段名上限 19，值上限 128。只接受有限的单行字面量。单一无名输入框可用 `Enter "Oslo" into the text field and press Submit.`。同页最多 32 个候选字段，须为可见且可编辑的普通文本框或文本区域。可用关联标签或一致的无障碍名称。终点要求原生按钮，位于表单内时应使用 `type="button"`。混合控件、隐藏字段、歧义标签、不可见区域、尚未填好的非目标必填项等情况会被拒绝。详见[页面检查](../src/autonomy/browserTextWorld.ts)和[绑定与回执](../src/autonomy/browserTarget.ts)。

**仅使用非敏感数据。** 禁止把密码、验证码、支付资料或其他秘密交给此功能。字段筛查无法识别所有别名。策略检查、原始请求、浏览器调试通信、页面脚本、截图以及宿主计划都可能接触明文。执行轨迹用 `[bound browser form]` 代替原目标，回执只记索引和核验结果等信息。测试检查了指定样本文本，没有验证所有日志、截图、标签与输入值重合等泄露途径。

## 自动保存的可信检查点

宿主可以使用[状态计划](browser-state-2026-12-14.md)和[逐步核验](browser-mouse-2026-12-14.md)。仅在最终点击时写入的页面可使用第 1 版。每次输入都会写业务草稿的页面应使用第 2 版。将下例保存为受信的独立 JSON 计划，令 `autonomyBrowserStatePath` 指向计划的绝对路径。示例网址、字段和数据文件应替换成真实应用对应的内容。页面和模型均不提供计划。

```json
{
  "version": 2,
  "goal": "在「城市」中输入「杭州」，在「团队」中输入「蓝队」，然后点击「保存」按钮，然后确认状态「已保存」",
  "pageUrl": "https://app.example.invalid/registration/7",
  "stateFile": "C:/registration/record-7.json",
  "steps": [
    [{"pointer":"/city","before":"","after":"杭州"}],
    [{"pointer":"/team","before":"","after":"蓝队"}],
    [{"pointer":"/saved","before":false,"after":true}]
  ]
}
```

初始记录可为 `{"id":7,"city":"","team":"","saved":false,"notes":"保留原座位"}`。每次观察都比较完整记录，因而 `id`、`notes` 也必须不变。宿主还可注入 `browserStateSource` 从数据库只读查询。若两者同时配置，计划必须匹配，两个来源都需通过。

- 按**指令顺序**列出每个字段和终点按钮，一共 2 至 9 步。若城市已是杭州，记录也正确，第一步写 `[]`，其余两步保持不变。绑定时省去这一项，回执 `state_transition.step_indices` 为 `[1,2]`。需要写业务数据的步骤不能仅因网页看起来正确而省掉。
- 实际编辑对应的 `[]` 表示这一步应保持业务记录原样。最后一步必须声明有效变化。配置有状态变化时，各来源要稳定读到预期状态，通常至少 3 次、跨 150 毫秒。计划与当前记录不兼容或出现预期之外的变化时停止。
- **可区分性的限制**　两个执行即使初态、终态和页面提示完全一样，也可能发送过不同的草稿。只读取这三项的判定方法无法区分它们。逐步检查能识别采样时仍存在的差异。若服务端在被观察前已修正错误，或另一个进程写入相同值，仍无法由这组观察证明因果关系。独立的请求体检查只存在于下述测试服务内。插件本身不截获网络流量。

## 研究依据

| 研究 | 对实现或评测的影响 |
| --- | --- |
| [Web Agents Should Use Typed Actions，ICML 2026 立场论文](https://arxiv.org/abs/2602.17245) | 把编辑和激活按钮作为不同操作，为它们分别定义前提和结果。 |
| [WebArena-Pro，论文页标明已被 NeurIPS 2026 E&D 接收](https://arxiv.org/abs/2611.17955) | 对每个评测样本重新初始化页面，并比对前后两个版本收到的任务和首帧。 |
| [WebRelay，2026 年 12 月预印本](https://arxiv.org/abs/2612.02298) | 在执行之前写出可检验的步骤，对同终态、不同过程的情况单独计分。 |
| [FormFactory 项目](https://formfactory-ai.github.io/) | 改变布局和字段顺序，从页面提交快照或本地服务收到的数据独立评分。 |

这里复用了研究问题和实验设计思路。实现采用确定性指令解析和浏览器检查，未训练模型，也没有运行这些论文的完整基准。

## 实测结果

使用已解压的发布包，Windows 上的无头 Microsoft Edge 159.0.4402.55。本地评测驱动阻止未预期的模型调用与系统端口。所有任务均为隔离样本，测试没有操作日常浏览器配置或线上业务。

### 公开任务与覆盖范围

| 未修改的 MiniWoB++ 1.1.0 任务 | 种子范围 | 旧版浏览器路径 | 新版浏览器路径 |
| --- | --- | ---: | ---: |
| enter-text | 45000–45063 | 0/64 | 64/64 |
| enter-text-2 | 45100–45163 | 0/64 | 64/64 |
| enter-text-dynamic | 45200–45263 | 0/64 | 64/64 |

[旧版记录](../bench/evidence/browser-text-2026-12-14/previous.jsonl)与[新版记录](../bench/evidence/browser-text-2026-12-14/release.jsonl)按任务和种子配对，192 对指令及初始任务区域截图散列相同，包含 146 条不同指令和 191 张不同首帧。旧版 `6d045852849a` 的 `browser_goal` 未支持文本任务，没有输入或点击。对照没有测量其 Windows 原生输入或其他代理路径。新版每例均记录到合成的三种文本事件和一次浏览器可信点击，页面任务结束且原始奖励为 1。这些页面未配置业务证据。

[范围检查](../bench/evidence/browser-text-2026-12-14/boundary.jsonl)另选 9 类任务，每类用 47000–47015 共 16 个种子。上述三类完成 48/48。日期、时间、混合表单 `form-sequence-2`、电影查询 `multi-orderings`、指定焦点 `focus-text-2`、文本转写 `text-transform` 合计 0/96，审计未见输入或点击。按此选样共 **48/144**。这组题有意覆盖当前解析器的边界，无法据此估计整套 MiniWoB++、跨应用或真实站点的成功率。

### 布局、焦点与提前提交

- [中文布局](../bench/evidence/browser-text-2026-12-14/grid.jsonl)使用 1 至 8 项目标，3 种预填模式，3 种布局，包括行列逆序、显式关联标签、包裹式标签和文本区域。预览检查待改索引，执行后检查事件顺序和提交时读取的全部字段。完整一次为 72/72，324 项请求实际输入 168 次，保留 156 项，每页只点击一次。其中 48 次为浏览器鼠标输入，24 次为 DOM 点击。
- [首次布局测试](../bench/evidence/browser-text-2026-12-14/layouts.jsonl)在前 19 例通过后，[第 20 例](../bench/evidence/browser-text-2026-12-14/interruption.json)中止。种子 46030，布局 1。回执只有首字段已验证，下一步为 `not_sent`，原因未确定。此后扩充计时及中止记录，同一构建完成上述整轮测试，[该例另跑十次](../bench/evidence/browser-text-2026-12-14/repeat.json)均通过。首次中止单列保留。
- [焦点对照](../bench/evidence/browser-text-2026-12-14/redirect.jsonl)中，聚焦后直接调用 Chromium [Input.insertText](https://chromedevtools.github.io/devtools-protocol/tot/Input/#method-insertText) 的 6 次协议应答均成功，但同步转移焦点、微任务转移焦点、节点替换这 3 例写入了备注。绑定节点的路径有 0/6 写入备注，普通流程 1 次成功，5 次干预均中止。该对照只比较两种机制，未评测带额外防护的系统键盘输入。
- [47 例干预](../bench/evidence/browser-text-2026-12-14/controls.jsonl)均符合预期，包括 9 次成功执行、1 次成功预览、1 次需授权、36 次拒绝或中止。14 个未成功案例已有输入事件。2 个页面自行提前点击保存的案例未再追加插件点击。另有 1 例按钮已被点击但没有预期状态。还检查了[原鼠标行为 25 例](../bench/evidence/browser-text-2026-12-14/regression.jsonl)、[按钮业务状态 6 例](../bench/evidence/browser-text-2026-12-14/state.jsonl)和[演示页 3 种预填情况](../bench/evidence/browser-text-2026-12-14/demo.json)。

### 自动保存的配对实验

[测试服务](../bench/browserText.py)在本机接收页面实际发出的城市、团队字段，将字段写到 SQLite 与导出文件。测试代码另外记录每个请求到达前的两份状态、请求体是否正确、计划是否有效、页面提示和最终记录。终点和所有必需的中间证据都符合要求才判为有充分证据。两组拥有相同的 17 个初始页面和指令。[逐例记录](../bench/evidence/browser-text-2026-12-14/auto.jsonl)

| 验收方式 | 报告成功 | 其中具有全部证据 | 其中证据不足 | 实际触发最终保存 |
| --- | ---: | ---: | ---: | ---: |
| 页面与字段回读 | 16 | 4 | 12 | 17 |
| 同时逐步核对数据库和导出文件 | 4 | 4 | 0 | 6 |

正常、延迟保存、已有一个正确值、已有全部正确值都成功。仅检查页面时，12 个证据不足的成功案例中有 11 个的最终数据也正确。其中包含无效计划和中间数据错误，不能全部解读成数据损坏。例如 `bad-payload` 让页面把第一份城市值传错，后续写入能覆盖错误。逐步核验只允许这次请求发生，阻止下一字段和最终保存。另有两例在最终保存请求发出后才发现证据不足，分别为最终数据未更新和网页成功状态缺失。

## 复现

需要已安装项目依赖的 Node.js、Python Playwright、Microsoft Edge 和 MiniWoB++ 1.1.0。将 `MINIWOB_HTML` 设为 `html/miniwob` 目录。使用新的输出路径，以下命令以工作区构建为例。

```powershell
npm run build
python bench/browserText.py --dist dist --public --root $env:MINIWOB_HTML --out release.jsonl
python bench/browserText.py --dist dist --boundary --root $env:MINIWOB_HTML --out boundary.jsonl
python bench/browserText.py --dist dist --controls --out controls.jsonl
python bench/browserText.py --dist dist --layouts --out grid.jsonl
python bench/browserText.py --dist dist --redirect --out redirect.jsonl
python bench/browserText.py --dist dist --autosave --out auto.jsonl
node --test --import ./test/register.mjs test/autonomy.browserText.test.ts
```

复核旧版时，在新包的独立解压副本 `package` 目录中应用[版本回退补丁](../bench/evidence/browser-text-2026-12-14/release-to-6d045852849a.patch)，在单独的评测目录副本根部应用[旧测试宿主补丁](../bench/evidence/browser-text-2026-12-14/old-host.patch)，再将 `--dist` 指向旧包的 `dist` 运行 `--public`。补丁用 `git apply` 应用，保留原始换行。核验时已逐字节比较旧包的全部 540 个文件。所有评测均应使用隔离页面，避免在日常浏览器上开启调试端口。
