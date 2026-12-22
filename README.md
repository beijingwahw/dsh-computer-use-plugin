<div align="center">
  <img src="docs/assets/readme/hero.webp" alt="DSH Computer Use Plugin hero" width="100%" />
</div>

<div align="center">

# DSH Computer Use Plugin

### 让模型看懂桌面，也让每一步都有证据

面向 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 的视觉优先桌面自动化插件。它把屏幕感知、目标定位、物理输入、效果核验和恢复记录收进同一条闭环，让复杂任务在真实桌面上更可观察、更可控、更容易复盘。

[![MIT](https://img.shields.io/badge/license-MIT-0b1220?style=flat-square&labelColor=66e3ff&color=0b1220)](LICENSE)
[![Node.js 20+](https://img.shields.io/badge/node.js-20%2B-0b1220?style=flat-square&labelColor=66e3ff&color=0b1220)](package.json)
[![DSH plugin](https://img.shields.io/badge/DeepSeek%20Harness-plugin-0b1220?style=flat-square&labelColor=ff9a8b&color=0b1220)](dsh.plugin.json)
[![Vision first](https://img.shields.io/badge/grounding-vision--first-0b1220?style=flat-square&labelColor=9e8cff&color=0b1220)](docs/realverify.md)

[快速开始](#快速开始) · [能力地图](#能力地图) · [工作流](#工作流) · [架构](#架构) · [安全边界](#安全边界) · [English](#english)

</div>

---

## 这是什么

桌面自动化最难的地方不是“把鼠标移过去”，而是持续回答四个问题。

- 眼前的目标究竟是哪一个
- 这一次输入是否真的发到了正确窗口
- 页面变化是否代表动作生效
- 中断、超时或回执丢失后，下一步能否安全继续

DSH Computer Use Plugin 用一条可审计的感知闭环处理这些问题。

> **Observe → Decide → Act → Verify**
>
> 先看清楚，再做决定。每次派发都绑定新鲜证据，结果不确定时停在边界上。

<div align="center">
  <img src="docs/assets/readme/flow.webp" alt="Observe, decide, act, verify workflow" width="720" />
</div>

<p align="center"><sub>一条简洁的动作路径，背后是 SoM 定位、状态锚点、效果核验和安全闸门。</sub></p>

## 能力地图

| 层 | 解决的问题 | 关键能力 |
| --- | --- | --- |
| **感知** | 从真实桌面找到正确目标 | 截屏、多屏感知、SoM 标记、OCR、可选 UIA / 本地视觉模型 |
| **规划** | 把长任务变成可执行步骤 | `start_complex_task`、Planner–Actor、状态锚点、fail-fast |
| **执行** | 在正确的窗口发出物理输入 | 点击、输入、滚动、拖拽、热键、标签页与窗口切换 |
| **核验** | 判断动作是否真的改变了界面 | 前后帧差异、区域判稳、交互性探针、独立终局检查 |
| **恢复** | 面对中断与回执丢失时保持克制 | checkpoint、`autonomy_resume`、提交对账、恢复证据 |
| **治理** | 控制风险并留下可追溯记录 | 边界守卫、审批闸、敏感输入保护、Journal、Provenance |

### 一次动作的真实形态

```text
截图 → 目标定位 → 新鲜度检查 → 物理派发 → 等待稳定 → 复拍 → 效果判决 → 写入日志
```

每个工具返回结构化状态锚点，宿主可以据此继续推理、暂停任务，或把记录交给人工复核。

## 工作流

<div align="center">
  <img src="docs/assets/readme/surfaces.webp" alt="Three desktop surfaces operated by one automation layer" width="900" />
</div>

<p align="center"><sub>同一套感知与核验能力可以覆盖设置页、浏览器表单、文本编辑器和文件管理器。</sub></p>

### 从一句目标到一条证据链

1. **观察**　`take_screenshot` 捕获当前桌面，SoM 网格和元素框帮助模型把语言目标落到画面。
2. **定位**　可按视觉、OCR、UIA 或混合路径收敛候选。目标有歧义时保留证据并停止猜测。
3. **执行**　`click_mouse`、`type_text`、`press_hotkey`、`drag_mouse` 等工具把动作送入物理服务。
4. **核验**　动作结束后复拍并检查屏幕变化、区域指纹、窗口身份和业务判据。
5. **沉淀**　成功轨迹可以进入 UI 记忆、技能库、Journal 和 checkpoint，供后续恢复与审计使用。

### 可选的自主环

`autonomous_run` 将“识别 → 判断 → 宪法 → 执行 → 验证 → 进化”收进一次调用。它默认关闭，只有宿主显式设置 `autonomyEnabled: true` 才会挂载。不可逆动作仍受审批与风险闸门约束。

## 中断与恢复

恢复不是把旧坐标再点一遍，而是先确认原动作究竟走到了哪一步。插件会保留运行档案、判据身份和独立回读结果，只有在新鲜证据重新收敛后才继续。

<div align="center">
  <img src="docs/assets/readme/recovery.webp" alt="Safe recovery after an interrupted desktop action" width="620" />
</div>

<p align="center"><sub>暂停、复核、重新锚定，再决定是否继续。未知回执不会被包装成成功。</sub></p>
## 真实桌面证据

下面的素材来自仓库内的真实 Windows 运行记录，用来展示插件关注的对象不是抽象坐标，而是窗口、控件、文本和动作结果。

<table>
  <tr>
    <td width="33%" valign="top">
      <img src="docs/assets/readme/evidence-settings.webp" alt="Windows 设置页截图" />
      <p><strong>窗口与上下文</strong><br />在复杂桌面里确认当前窗口、焦点和可见区域。</p>
    </td>
    <td width="33%" valign="top">
      <img src="docs/assets/readme/evidence-form.webp" alt="浏览器表单截图" />
      <p><strong>表单与连续动作</strong><br />输入、切换、提交都需要新鲜证据和逐步核验。</p>
    </td>
    <td width="33%" valign="top">
      <img src="docs/assets/readme/evidence-editor.webp" alt="文本编辑器截图" />
      <p><strong>文本编辑与回读</strong><br />写入以后还要检查实际内容，而不是假设按键已经生效。</p>
    </td>
  </tr>
</table>

更多真实运行记录见 [`bench/evidence`](bench/evidence)、[`test/reports`](test/reports) 和 [`docs/realverify.md`](docs/realverify.md)。

## 工具面

插件把常用桌面动作和工程化控制面放在同一套接口里。

| 类别 | 入口 |
| --- | --- |
| 观察 | `take_screenshot` · `find_text` · `read_text` · `extract_ui_vision` · `diff_view` |
| 输入 | `click_mouse` · `type_text` · `scroll_page` · `drag_mouse` · `press_hotkey` |
| 桌面 | `list_windows` · `switch_window` · `switch_tab` · `open_url` · `dismiss_popup` |
| 任务 | `start_complex_task` · `autonomous_run` · `autonomy_resume` |
| 记忆 | `remember_ui` · `recall_ui` · `save_skill` · `match_skill` · `run_skill` |
| 治理 | `request_approval` · `grant_approval` · `save_checkpoint` · `verify_journal` · `export_provenance` |

完整参数和挂载条件请看 [`src/config.ts`](src/config.ts) 与 [`docs/config-schema.md`](docs/config-schema.md)。

## 快速开始

### 环境

- Node.js `>=20 <25`，开发时推荐 Node 22
- Python `>=3.10`
- `pnpm` 或 `npm`
- 默认物理路径依赖 `python_service/`

### 安装并启动

桌面版优先使用随应用提供的插件管理器。启动 DeepSeek Harness Desktop 一次后完全退出，打开侧栏的
**Plugins** 页面，选择本仓库 `releases/` 中的 `.tgz` 文件，点击 **Enable now**，再重新打开桌面版。
这个入口会把插件写入 Desktop 自己的 profile。

也可以使用 Desktop 随附的 CLI。把 `<DeepSeek Harness>` 替换成实际安装目录，Windows 使用 `dsh.cmd`，
macOS 或 Linux 使用 `dsh`。不要用 npm 全局安装的 `dsh` 修改 Desktop profile。

```bash
# Desktop Windows
<DeepSeek Harness>\resources\runtime\cli\bin\dsh.cmd plugin --profile desktop add .\releases\dsh-computer-use-plugin-1.0.1.tgz

# Desktop macOS / Linux
<DeepSeek Harness>/resources/runtime/cli/bin/dsh plugin --profile desktop add ./releases/dsh-computer-use-plugin-1.0.1.tgz

# Web 或开发 profile
dsh plugin --profile web add ./releases/dsh-computer-use-plugin-1.0.1.tgz

# 启动 DSH
pnpm dsh web
```

### 从源码运行

```bash
git clone https://github.com/beijingwahw/dsh-computer-use-plugin
cd dsh-computer-use-plugin
pnpm install
pip install -e python_service
npm run build
npm test
```

构建产物已随仓库分发，`package.json` 的入口指向 `dist/index.js`。修改 TypeScript 后请重新执行 `npm run build`。

### 最小配置

插件内置 [`cordis.patch.yml`](cordis.patch.yml) 作为配置示例。下面的配置保持自主环关闭，同时打开动作核验和本地 OCR。

```yaml
- insert:
    - id: dsh-computer-use-plugin
      name: dsh-computer-use-plugin
      config:
        verifyActions: true
        enableOcr: true
        autonomyEnabled: false
```

需要开启自主环时，请由宿主明确写入 `autonomyEnabled: true`，并根据部署环境配置审批、风险和 checkpoint 路径。

### 一个自主任务

```json
{
  "goal": "在设置中打开蓝牙",
  "success_criteria": ["蓝牙开关显示为开"],
  "max_steps": 8,
  "time_budget_sec": 90
}
```

建议始终提供可观察的 `success_criteria`。没有独立可验证的终局时，任务应该停在待复核状态。

## 架构

```mermaid
flowchart LR
    A[屏幕捕获] --> B[SoM / OCR / UIA]
    B --> C[Planner]
    C --> D[Actor]
    D --> E[物理服务]
    E --> F[稳定等待与复拍]
    F --> G[效果核验]
    G --> C
    G --> H[Journal / UI memory / Skills]
    H --> I[Checkpoint / Provenance]
```

入口文件是 [`src/index.ts`](src/index.ts)。主要职责如下。

- **Context Manager**　维护滑动窗口，让模型看到最新图像和有序文字摘要。
- **Visual Overlay**　用 `sharp` 合成网格、准星、元素框和自适应标签。
- **Orchestrator**　把 Planner 与 Actor 接起来，用状态锚点驱动下一步。
- **Physical backend**　统一截图、键鼠和 UI 树访问，维护输入锁与焦点身份。
- **Guards**　对坐标、弹窗、敏感动作、审批和失败次数做短路拦截。

### 自主执行中的因果脊柱与分支推演

跨观察、决策、物理派发、效果核验与恢复的证据现在可以通过
[`CausalSpine`](src/kernel/causalSpine.ts) 汇聚成一条有界摘要链。每个事件只保存
阶段、状态、时间和 SHA-256 摘要，原始截图、凭据、窗口名、动作载荷与模型回答不会
写入链中。事件采用前序摘要链接，快照在恢复前会进行全链校验，超过上限的旧事件会
被安全截断并保留锚点。

宿主启用 `autonomous_run` 后，每次运行或恢复都会自动创建一段新的因果记录。
执行前从同一观察与决策前缀推演生效、无变化、失败、被拦截四种路径。
执行后将四条路径与实际回执对照，下一轮策略可通过 `PolicyContext.causalFeedback`
读取前一步的预期、观测、首次分歧和派发次数。过期或不确定的结果不回传给策略。
可验证的运行摘要随 `state_anchor.causal_run` 返回。推演没有键鼠、审批或重试权限。
对于同一判据下、在当前画面能够唯一定位的普通低风险点击，工具还会对最多四个候选
推演最长三步的条件路径。每次只执行首步。若已派发但没有进展，则重新感知并重排剩余候选。
派发结果不明时，重复点击会改为一次区域检查，证据仍不足就停止该路径。
可在 `state_anchor.causal_run.choices` 查看比较数量、改选、检查和恢复进展。
详见[多步决策与 Windows 长程压力实验](docs/causal-choice-stress.md)及[早期主链路实测](docs/autonomy-causal-live.md)。

独立使用 `ActionLifecycle` 或底层 runtime 时仍可按需注入 `causalSpine`。
前者投影物理边界和结算事实，后者为观察性动作提供高层回执。

同一摘要链还可以贯穿宏重放闸门、沙箱物理执行器、Evidence Graph 投影与恢复结算。
这些接线只接受经过校验的快照，并且默认不改变既有回执形状。
需要跨重启保存时可以显式使用 `CausalSpineStore`。它只写入摘要安全快照，使用原子
文件替换，并在恢复时重新验证 envelope、链和快照摘要。它不会恢复审批、租约或权限。
需要比较候选方案时，可以用 `CausalSpineForkLedger` 从同一前缀推演。
`adopt` 仅返回只读提案，不能用于恢复结算。实际动作仍由宿主独立执行。
`compare` 给出首个分歧位置，或分别报告过程和证据是否一致。缺少完整记录时保留不确定性。
参见[研究依据、对照实验和使用边界](docs/causal-spine.md)。

## 安全边界

- 默认不挂载 `autonomous_run`，自主行为由宿主显式开启。
- 结果不确定时保留真实状态，不把“已发送”改写成“已成功”。
- 过期截图、窗口身份变化、目标歧义和弹窗遮挡都可以让动作 fail-closed。
- 凭据、验证码和敏感输入由用户提供，Agent 不代替用户猜测或读取。
- 已派发但回执未知的动作不会自动重放。恢复流程先对账，再决定是否继续。
- Windows 当前有真实应用验证记录。Linux 已覆盖部分真实应用路径，macOS 原生运行仍待验证。

## 文档地图

| 想了解什么 | 从这里开始 |
| --- | --- |
| 配置字段与默认值 | [`docs/config-schema.md`](docs/config-schema.md) |
| 真实应用验证 | [`docs/realverify.md`](docs/realverify.md) |
| 计算机使用审计 | [`docs/computer-use-audit-2026-12-20.md`](docs/computer-use-audit-2026-12-20.md) |
| 运行时收敛与打包 | [`docs/runtime-consolidation-2026-12-19.md`](docs/runtime-consolidation-2026-12-19.md) |
| 队列、时限与 OCR | [`docs/queue-deadlines-2026-12-19.md`](docs/queue-deadlines-2026-12-19.md) |
| 联邦与经验同步 | [`scripts/README-federation.md`](scripts/README-federation.md) |
| 历史里程碑与完整实验索引 | [`README-legacy.md`](README-legacy.md) |

## English

**DSH Computer Use Plugin** is a vision-first desktop automation plugin for DeepSeek Harness. It combines screen capture, SoM-assisted grounding, Planner–Actor orchestration, physical input, effect verification, recovery records, UI memory, skills, and layered safety guards.

- **Observe** with screenshots, SoM overlays, OCR, and optional UIA or local vision providers.
- **Act** through click, type, scroll, drag, hotkey, tab, and window tools.
- **Verify** every meaningful step with fresh evidence and structured state anchors.
- **Recover** with checkpoints, resume tokens, settlement checks, and provenance.
- **Govern** sensitive or irreversible work with approvals, risk gates, audit logs, and fail-closed behavior.

```bash
dsh plugin --profile web add ./releases/dsh-computer-use-plugin-1.0.1.tgz
pnpm dsh web
```

Autonomous execution stays opt-in through `autonomyEnabled: true`. See the Chinese sections above for the full setup and scope notes.

## License

[MIT](LICENSE)

<div align="center">
  <sub>Built for observable, recoverable, evidence-first computer use.</sub>
</div>
