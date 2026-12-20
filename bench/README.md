# bench — 真机验证工作台

在本地 DeepSeek Harness (DSH) 上执行大规模真实任务的电池测试工具链与产物。
每个 suite 是一组真实 GUI 任务（记事本/计算器/画图/资源管理器/Edge 真实开关、
输入、保存、导航），通过 DSH 的 HTTP RPC（默认 `127.0.0.1:3080/api/*`）逐任务
建会话下发，抓取工具轨迹，按 `expect` 正则判定通过。

## 公开截图与浏览器单击

[评测说明和复现步骤](../docs/public-grounding-2026-12-13.md) 涵盖 ScreenSpot-v2 全量截图、MiniWoB++ 浏览器单击子集与可选 Windows OCR。使用发行版策略和本地数据，不需要连接 DSH 桌面会话。

## Windows 端到端实测

[V15 Windows 启动报告](../docs/windows-startup-v15.md)列出共享启动、每轮准备、独立回读和整批清理。默认双端复核使用 `npm run verify:evidence`。

[V14 分项数据与复现步骤](../docs/windows-perception-v14.md)涵盖同帧 PNG 编码、静屏与交替变色的实际桌面感知、记事本与 Edge 的目标输入和抢焦点拦截。独立诊断使用 `compare-windows-encoding.py` 与 `compare-windows-perception.mjs`。

## 文件

| 文件 | 说明 |
| --- | --- |
| `battery.mjs` | 任务矩阵执行器：`node battery.mjs <suite.json>`，结果写 `results/battery-{partial,final}.json`；W2-3 起内建 E2 独立核查 + E3 SPRT 回归门 |
| `dsh-drive.mjs` | 单会话驱动器（new/send/wait/hist/cancel），交互排障用 |
| `suite-1/2/3.json` | Epoch X 及之前的套件（感知/运动/守卫/记忆/OCR/技能首轮） |
| `suite-4.json` | Epoch Y 主电池：26 个真实任务 × 15 类（本轮九处修复的来源） |
| `suite-4b.json` | 修复后复跑（含任务栏边缘点击回归 —— 区域 clamp 修复的首个真机验证） |
| `suite-4c.json` | 终验：切窗取证（focus_handoff）+ 技能切片 + 未命中反馈，4/4 通过 |
| `suite-w2.json` | W2-3 示范套件：任务带 `verify` 块（文件哈希/进程/窗口/注册表谓词） |
| `verifyCore.mjs` | W2-3 E2 契约核查器核心：谓词 DSL + 可注入观察 world + 证据落盘 + doctor 规则候选草稿 |
| `officeVerify.mjs` | Office OOXML 独立逻辑文本核查：有界 ZIP/XML、OPC 关系与 Content Types、Calc/Writer/Impress 文本、MCE 可见性 |
| `sprtCore.mjs` | W2-3 E3 统计核心：Wald SPRT（伯努利通过率）+ Wilson CI + 两比例 z 检验 + McNemar 精确；ΝΩ-39 起+ normalInv（Acklam 分位）/ mder（双比例最小可检差异）/ Beta 共轭后验（logGamma + 正则化不完全 Beta，全手写零依赖） |
| `verify.selftest.mjs` | W2-3 离线自检：`node bench/verify.selftest.mjs`，310 断言全过 exit 0（无网络/无 DSH；含 ΝΩ-39 的 MDER/Beta/覆写/n<20/glob、Office DOCX/XLSX 结构化判分与任务产物新鲜度矩阵；`test/benchFreshness.test.ts` 另受全量 Node 回归保护） |
| `sync-and-restart.sh` | 构建产物 → DSH 双路径（store 物化源 + profile 加载点）同步 + 重启 + 指纹校验 |
| `battery-suite4*.log` | 三轮电池的逐任务判定日志（PASS/FAIL + 工具轨迹摘要） |
| `journal*.jsonl` | 插件行动日志（动作/效果/场景指纹）—— 真机战果的原始证据 |
| `results/` | 电池判定 JSON（注意：battery-final.json 会被最后一轮覆盖，全量证据以 log 为准） |
| `reports/` | W2-3 电池报告根：每轮 `<runId>/report.json` + `evidence/`（逐谓词原始观察）+ `screenshots/` + `doctor-rule-candidates/` |
| `runtimeRecoveryCore.mjs` | 运行中干扰恢复纯核：因果事件顺序、闭合干扰区间物理动作检测、缺失/倒置时间戳 fail-closed；零网络零时钟零模型 |
| `semanticFoveaBenchmarkCore.mjs` | PG-5 真实 VLM A/B 纯核：固定 Edge/Notepad 已验收窗口用例、UIA 目标中心/4×4 包络、精确标签 IoU 评分与三态比较；零网络零时钟零模型 |
| `probe-semantic-fovea-vlm-ab.mjs` | PG-5 真实 VLM grounding A/B：同帧 UIA 真值比较几何中央凹与语义中央凹，`--fovea-mode inset|blur` 对照准确率/token，`--coordinate-space original|encoded|normalized` 对照 bbox 方言；验收实际请求图尺寸/token 逐对相等，支持 `--offline-only` 与保存原始回复后的 `--replay-only` 零网络复现 |
| `probe-grounding-spine-active-ab.mjs` | Grounding Spine 真实 VLM A/B：同一批 Edge/Notepad 窗口与 UIA 证据，默认比较单趟与 legacy 主动感知；`--roi-planner` 扩展为 single/active/planned/residual 四臂，`--shared-roi` 使用四用例八目标比较 single/active/planned 并逐目标评分；`--candidate-scope` 保留 raw VLM 证据，额外披露本地精炼前的精确候选标签子集与无标签计数，并分别比较候选层和精炼层；`--candidate-aliases-file` 使用静态显式别名表与受控 canonical 候选标签，同帧比较 exact/alias/final 三层并绑定别名源 digest；`--candidate-alias-duplicate-consolidation` 与 `--candidate-alias-repair-baseline` 支持同一 raw replies 上对比修复前、本地键修复与重复合并，并披露 localRefine 合并计数；`--local-sufficiency` 在每个候选均有唯一 VLM 检测与唯一结构化本地框时跳过冗余 ROI 趟次，只披露无标签充分性计数。同一 run 内完全相同请求复用首个成功回复以消除温度采样混淆，跨 run 保留方差；候选标签已有唯一本地结构化框时抑制预测残差，无唯一本地框时还要求当前 VLM 检测至少 25% 重叠且低置信/歧义。`--fovea-focus` 扩展为 single/active/planned/fovea 四臂，记录坐标簇宽度/深度报告并以 planned 为架构对照基线；`--fovea-depth` 将非单趟臂提高到三趟并显式报告 maxPasses/foveaDepthObserved，未触发深度时保持 INCONCLUSIVE；`--fovea-depth-unanchored` 进一步强制三趟、关闭本地证据与 ground-truth fovea 中心，用于检验静态无锚夹具是否触发深度；`--no-local-evidence` 不读取本地证据文件、不注入本地框且不使用 ground-truth fovea 中心；分别评分原始 VLM 与本地精炼后元素，并记录本地证据模式、逻辑/未缓存请求、缓存命中、token、延迟、Planner 指标、原始回复与零网络回放 digest |
| `activeRoiBenchmarkCore.mjs` | Active ROI/FoveaFocus 配对 A/B 纯核：标签自由计划与 FoveaFocus/保守合并报告摘要、质量/逻辑与未缓存成本/Planner 汇总、封闭失败码、请求身份与缓存计数严格校验、canonical SHA-256 evidence digest；残差臂只消费已保存的历史 VLM raw prediction，不使用 ground truth；零网络零时钟零文件零模型 |
| `foveaDepthBenchmarkCore.mjs` | FoveaFocus 深度 A/B 纯核：三趟/三请求硬预算、depth>1 与 refinement 观测、质量不回退、失败码和 mechanism-only 判定；canonical digest 绑定，零网络零时钟零文件零模型 |
| `probe-fovea-focus-depth.mjs` | FoveaFocus 深度精炼确定性 A/B：800×600 合成夹具与脚本化 VLM 三回策略，实际触发 fovea-width/fovea-consistency 深度 2；记录绝对 crop 原点、坐标回注、请求身份/原始回复/逐轮结果，支持零网络回放；明确 groundTruthUsedForScriptedReplies 与 mechanism-only，不宣称真实模型质量或 SOTA |
| `foveaDynamicDepthBenchmarkCore.mjs` | FoveaFocus 跨帧动态深度 A/B 纯核：校验第一帧 VLM prior、帧/请求 digest、三趟预算与深度观测；canonical digest 同时绑定 rows 与 prior，零网络零时钟零模型 |
| `probe-fovea-focus-dynamic-depth.mjs` | FoveaFocus 跨帧动态真实 VLM A/B：两帧 1000×700 合成夹具，第一帧 TARGET+OCCLUDED 生成 VLM prior，第二帧移除 OCCLUDED 并移动 TARGET；比较 single/active/planned/fovea，记录深度、质量、请求/token/缓存与零网络回放；`--conservative-active-merge` 开启保守同标签合并并绑定六项计数，`--replay-from` 仅在同目录零网络回放下复用 replace-mode 基线回复做隔离对照；不注入本地证据，ground truth 不参与 prior，不宣称 SOTA |
| `foveaProductionCrossFrameBenchmarkCore.mjs` | 生产感知跨帧 FoveaFocus A/B 纯核：校验两帧、显式 `localEvidenceMode=none|uia|ocr`、逐臂模式一致性、请求/缓存、原生控制框与可见墨迹质量、state/prior/depth 观测与六请求硬预算，汇总四臂质量/成本并做 canonical SHA-256 evidence digest；零网络零时钟零文件零模型 |
| `probe-fovea-focus-production-cross-frame.mjs` | 生产 `createPerceive` 跨帧动态真实 VLM A/B：两帧 1000×700 合成夹具，比较 single/active/fovea/fovea-cross-frame；真实 GLM 接地、脚本化场景语义，默认 `localEvidenceMode=none` 只注入候选占位框，`--local-evidence` 才注入结构化本地框；纯核另支持 `ocr` 模式与可见墨迹评分，模式进入 manifest/行/摘要/digest/边界，验证 prior 消费、深度 2 与零网络精确回放；不宣称真实桌面、跨平台或 SOTA |
| `foveaRealScreenCrossFrameCore.mjs` | 真实屏幕跨帧探针纯核：参数校验、屏幕/窗口几何换算、候选标签 payload、fixture 文件路径与 SHA-256/真值校验、控制框内独立暗像素可见墨迹真值；零网络零时钟零模型 |
| `native-fovea-dynamic-fixture.py` | 原生 Win32 真实屏幕动态夹具：独立 STATIC TARGET/OCCLUDED 控件，reset/dynamic 命令移动 TARGET 并隐藏 OCCLUDED，持久化窗口/控件几何 truth；仅用于受控屏幕捕获，不注入结构化本地证据 |
| `probe-fovea-focus-real-screen-cross-frame.mjs` | 真实 Windows 屏幕跨帧 FoveaFocus A/B：原生夹具捕获 TARGET 0/10/20px 移动与 OCCLUDED 隐藏，生产 createPerceive 四臂比较，真实 GLM 接地、脚本化场景语义、显式 `localEvidenceMode=none|ocr`、原生控制框与可见墨迹双真值、hash 绑定、canonical 请求限制、零网络精确/同回复跨模式回放与 fixture/backend/fetch/temp 清理；`--ocr-anchors` 开启默认关闭的精确 OCR 锚点，质量门可记 FAIL，不宣称 Desktop Host 模型 E2E、跨平台或 SOTA |
| `longHorizonWizardCore.mjs` | 长程动态更新向导 A/B 纯核：校验三阶段计划、ALPHA→BETA amendment/invalidate、双臂行/动作/请求/语义更新/失效恢复/独立终局/清理与 canonical SHA-256 digest；零网络零时钟零文件零模型 |
| `native-long-horizon-wizard.py` | 临时原生 Win32 三阶段 NAME/AMOUNT/SAVE 向导：标准 STATIC/EDIT/BUTTON 控件、reset/snapshot 命令、独立 Win32 状态与精确 JSON 结果文件；不脚本化 agent 输入，不读取 benchmark ground truth |
| `probe-autonomy-long-horizon-wizard-ab.mjs` | 真实 Windows 长程动态更新配对 A/B：生产 `buildAllTools/autonomous_run`、真实 GLM VLM、宿主阶段计划/语义更新、baseline 内置策略 vs 默认关闭的生产 Workflow Stage Recovery decorator、独立 Win32/文件终局、有序零网络回放与 fixture/backend/fetch/temp 清理；不宣称 Desktop Host 模型 E2E、跨平台或 SOTA |
| `longHorizonMultiCaseCore.mjs` | 多任务长程恢复纯核：四类动态更新、search/validation/test 隔离、精确 Win32 结果、恢复阶段证据、完整 case×run×arm 矩阵、三臂本地 grounding 充分性成本评估、密封测试 INCONCLUSIVE 与 canonical SHA-256 digest；零网络零时钟零文件零模型 |
| `probe-autonomy-long-horizon-multi-case-ab.mjs` | 真实 Windows/GLM 多任务长程 campaign：生产自主环、四类语义更新、选择后打开密封测试、独立 Win32/文件终局、原始回复记录、完整矩阵、baseline/stage-aware/stage-aware-local-grounding 三臂、逐臂 kernel 隔离、local grounding assessed/sufficient/skipped 帧计数、指针停放/三帧感知稳定裁剪、UIA 瞬时 fault 有界重试、prompt/尺寸/顺序硬身份、字节 SHA-256 + dHash/量化色稳定身份审计、byte/identity-drift 披露、replay 失败请求记账与零网络回放；不宣称跨平台、广泛泛化、比较最佳或 SOTA |
| `commitContractBenchmarkCore.mjs` | 提交契约真实 A/B 纯核：legacy/contracted 双臂与版本漂移、precondition 拒绝、独立读回、postcondition 失败、无回退五场景；严格校验物理派发、回执、独立终局、清理与 canonical SHA-256 digest；零网络零时钟零文件零模型 |
| `native-commit-contract-fixture.py` | 临时原生 Win32 提交契约夹具：标准 SAVE REPORT 按钮、reset/snapshot/set-ready/bump-revision 命令、独立状态/修订/事件与精确 JSON 结果文件；不脚本化 agent 输入、不读取 benchmark ground truth |
| `probe-autonomy-commit-contract-ab.mjs` | 真实 Windows 提交契约配对 A/B：生产 buildAllTools/autonomous_run 与 Action Spine lifecycle，legacy vs 默认关闭的批提交契约，五场景覆盖版本漂移、precondition 拒绝、独立读回、postcondition 失败与无回退；宿主策略/注册表/独立 fixture 观察器、零网络回放与 fixture/backend/fetch/temp 清理；不宣称 Desktop Host 模型 E2E、跨平台或 SOTA |
| `cliStdioBenchmarkCore.mjs` | CLI stdio 配对 A/B 纯核：legacy 直接 transport 与 evidence-bound adapter 双臂、十场景预期、宿主工具 digest/确定性 invocation ID、独立状态/transport/receipt/snapshot 真值、零重试重启、清理、canonical evidence/replay digest；零网络零时钟零文件零模型 |
| `native-cli-shared-fixture.mjs` | 无网络 CLI 共享状态夹具：与原生 GUI/MCP 共用排他锁、fsync 与原子 rename，支持 increment-by/zero/fail/timeout/secret，记录 count/revision/lastSource/events；原始输出只含测试标记，不作为证据 |
| `probe-mcp-cli-stdio-ab.mjs` | 真实 Windows 本地 CLI 子进程配对探针：十场景三轮、legacy vs 默认关闭 adapter、独立状态文件 observer、digest-only transport/回执、超时/畸形 observer 未知派发、零重试重启、网络 fetch 禁令、有序零网络回放与 offline；不接生产、不运行模型、不宣称 SOTA |
| `cliHybridWindowsBenchmarkCore.mjs` | Windows GUI/CLI 共享状态模型驱动 A/B 纯核：六案例 search/validation/test、三候选、108 行矩阵、真实 CLI 派发参数准确率、state+UIA 终局、成本安全清理门、候选选择与 ordered evidence/replay digest；零 I/O 零网络零时钟 |
| `probe-cli-hybrid-windows-ab.mjs` | 真实 Windows GUI/CLI 共享状态物理 GLM 探针：生产物理链路、动态宿主 catalog、本地 CLI child、独立 adapter/task/final-state 观察、state+UIA 终局、候选选择、fetch 允许列表、冒烟/offline/ordered replay 与清理；authoritative v1 为 84 行 PASS，cost-aware 中选，held-out GUI+CLI 6/6 vs GUI 3/6，不接外部服务器、不宣称跨平台或 SOTA |
| `native-report-cli-fixture.mjs` | 无网络真实报告文件 CLI 夹具：normalize/set-status/noop/fail/timeout/secret，排他锁、fsync 与原子 rename，记录 revision/lastTool/lastSource/events 与文件 bytes/SHA-256/normalized digest；原始 stdout/stderr 只含测试标记，不作为证据 |
| `reportCliHybridWindowsBenchmarkCore.mjs` | Notepad 报告文件 CLI hybrid 冒烟纯核：两案例双臂严格动作序列、宿主 type/reload 宏 digest、reload 三次物理派发、无参数 finalize、HOTKEY 保存判据、GUI-only CRLF 与 CLI LF 臂专属文件/UIA 终局、清理/秘密安全与 ordered evidence/replay digest；零 I/O 零网络零时钟 |
| `probe-report-cli-hybrid-windows-smoke.mjs` | 真实 Windows Notepad/报告文件 CLI/GLM 物理冒烟：生产 physical backend 与 autonomous_run、hybrid-v3 阶段宿主 catalog、宿主 type/reload 技能宏、真实本地 CLI child、独立文件/UIA/清洁标题终局、fetch 允许列表、offline/ordered replay 与清理；authoritative final-v2 为 4 行 PASS，offline/replay 零模型请求，smoke 永不宣称 promotion-ready |
| `native-report-edge-fixture.mjs` | 仅绑定 127.0.0.1 的隔离 Edge 报告夹具：有界 multipart 上传、精确文件名/字节校验、原子下载结果文件、digest-only 状态与事件；无外网、凭据或用户 profile |
| `reportWorkflowBenchmarkCore.mjs` | 真实 Notepad→Edge→Notepad 六案例三候选纯核：72 选择行+12 held-out 行、严格动作/文件/UIA/Edge 真值、语义更新、stale-buffer、失败前缀末端升级、成本安全清理门、候选选择与 ordered evidence/replay digest；零 I/O 零网络零时钟 |
| `probe-report-workflow-windows-ab.mjs` | 真实 Windows Notepad/Edge/CLI/GLM 六案例物理探针：生产 physical backend/buildAllTools/autonomous_run、动态宿主 catalog、本地 CLI child、隔离 Edge/loopback 上传下载、第二 Notepad UIA 复读、独立终局、语义更新/stale-buffer、offline/ordered replay 与清理；六案例双臂 smoke 均 PASS，v2 物理 72 行重评估为 FAIL，但只读审计确认 v2 hybrid 在 mutation 阶段被迫走 CLI，故只是“GUI 宏 vs 强制 CLI”负结果，不是真实 hybrid 路由反证；未打开 held-out test，不宣称 promotion-ready |
| `mcpAutonomyExecutionBenchmarkCore.mjs` | MCP 自主环注入式配对 A/B 纯核：baseline 无端口 vs contracted gateway/adapter，八场景双臂三轮 48 行，严格校验状态/派发/理由/秘密安全/零网络与 canonical evidence/replay digest；零 I/O 零网络零时钟 |
| `probe-mcp-autonomy-execution-ab.mjs` | MCP 自主环注入式 dist 探针：`createExecute` + `McpExecutionGateway` + 假 transport/observer，覆盖允许、策略/审批/surface/session/lifecycle 拒绝、observer 缺席与未知派发；写 runs/summary/replay/offline，零外部服务器零网络零物理派发 |
| `mcpAutonomyRealBenchmarkCore.mjs` | MCP 真实本地进程自主环 A/B 纯核：八场景双臂三轮 48 行，严格校验状态/派发/独立判据/final-state/fixture 真值/清理/秘密安全/零网络与 canonical evidence/replay digest；零 I/O 零网络零时钟 |
| `probe-mcp-autonomy-real-ab.mjs` | 真实 Windows MCP stdio 子进程完整自主环配对探针：dist `runAutonomousLoop` + transport/adapter/gateway + 独立 adapter/task/final-state 观察，baseline 关闭 vs contracted 显式注入；支持有序零网络回放与 offline，不接生产、不运行模型、不宣称外部服务器互通或 SOTA |
| `mcpHybridModelBenchmarkCore.mjs` | 模型驱动 GUI/MCP hybrid A/B 纯核：支持 v1 负结果与 v2 zero/observation  schema，严格校验 18 行同模型配对矩阵、catalog/request 身份、MCP 选择与参数准确率、每成功 token/延迟成本、拒绝/清理/秘密安全及 canonical evidence/replay digest；v2 参数准确率只推进 verified 成功派发，成本或参数回退不得被 PASS 掩盖 |
| `probe-mcp-hybrid-model-ab.mjs` | 真实 GLM + 合成 snapshot + 真实本地 MCP 子进程探针：`gui-model` 宿主模拟点击 vs `hybrid-model` 真实 MCP，完整自主环、独立 final-state、digest-only 模型记录、fetch 允许列表、offline 与 ordered replay；v1 权威负结果保留，v2 为 PASS（hybrid 9/9 vs GUI 6/9），不触碰物理桌面、不接外部服务器、不宣称 SOTA |
| `mcpHybridWindowsBenchmarkCore.mjs` | Windows GUI/MCP 共享状态 hybrid A/B 纯核：六案例 search/validation/test、三候选、108 行矩阵、真实派发状态参数准确率、state+UIA 终局、成本安全清理门、候选选择与 ordered evidence/replay digest；零 I/O 零网络零时钟 |
| `probe-mcp-hybrid-windows-ab.mjs` | 真实 Windows GUI/MCP 共享状态物理 GLM 探针：生产物理链路、UIA 文本/控件单次树读取、动态宿主 catalog、本地 MCP stdio、独立 adapter/task/final-state 观察、state+UIA 终局、候选选择、fetch 允许列表、冒烟/offline/ordered replay 与清理；hybrid-v3 在 exact-window UIA 充分时跳过冗余 grounding，要求完整增量一次调用、zero/前置不重复、GUI click 空参数；焦点短路只免确认无效且宿主观察未变后的重复输入，不压制 `+1` 等推进或 ROI 外观察变化后的合法重复激活；v4 权威 FAIL 保留，v5 权威 PASS（84 行，held-out hybrid 6/6 vs GUI 3/6），不接外部服务器、不宣称跨平台或 SOTA |
| `native-mcp-gui-shared-fixture.py` | 原生 Win32 GUI/MCP 共享状态夹具：COUNT/+1/ZERO 标准控件，与 MCP 子进程共用锁协议和原子状态文件，轮询外部 revision 更新可见标签，精确窗口/控件几何与 stop/command 生命周期；不脚本化 agent 输入、不读取 benchmark ground truth |
| `mcpStdioBenchmarkCore.mjs` | 本地 MCP stdio 配对 A/B 纯核：legacy 直接 transport 与 evidence-bound adapter 双臂、十场景预期、独立状态/transport/receipt/snapshot 真值、零重试重启、清理、canonical evidence/replay digest；零网络零时钟零文件零模型 |
| `native-mcp-stdio-fixture.mjs` | 无网络本地 MCP stdio JSON-RPC 夹具：initialize/initialized/tools/call 与 increment/increment_by/reset/zero/fail/timeout/malformed/secret 工具，原子状态文件记录独立计数/修订/lastSource/事件；不读取宿主凭据或 benchmark ground truth |
| `probe-mcp-stdio-ab.mjs` | 真实 Windows 本地进程 MCP stdio 配对探针：十场景三轮、legacy vs 默认关闭 adapter、独立状态文件 observer、digest-only transport/回执、超时/畸形未知派发、零重试重启、网络 fetch 禁令、有序零网络回放与 offline 校验；不接生产、不运行模型、不宣称 SOTA |
| `memoryProvenanceBenchmarkCore.mjs` | 记忆溯源配对 A/B 纯核：legacy/contracted 双臂与 benign 召回、可信破坏性记忆、外部/派生外部破坏性记忆、未知敏感记忆、摘要漂移六场景；严格校验派发、authority/reason/digest、清理与 canonical SHA-256 evidence digest；零网络零时钟零文件零模型 |
| `probe-memory-provenance-ab.mjs` | 确定性工具级记忆溯源配对 A/B：生产 dist `click_mouse`、mock 物理派发、宿主 provenance 登记/绑定、六场景三轮运行与零网络回放；证明 fail-closed 阻断与良性/可信召回保留，不运行真实屏幕或模型，不宣称跨平台、通用注入免疫或 SOTA |
| `skillProvenanceBenchmarkCore.mjs` | 技能溯源配对 A/B 纯核：legacy/contracted 双臂与 benign 外部、可信破坏性、外部/派生外部破坏性、未知敏感、摘要漂移六场景；严格校验派发、authority/reason/digest、清理与 canonical SHA-256 evidence digest；零网络零时钟零文件零模型 |
| `probe-skill-provenance-ab.mjs` | 确定性生产 `run_skill` 技能溯源配对 A/B：dist 工具、mock 物理派发与 backend、宿主 provenance 登记/绑定、六场景三轮运行与零网络回放；证明 fail-closed 阻断与良性/可信技能保留，不运行真实屏幕或模型，不宣称跨平台、通用注入免疫或 SOTA |
| `replayProvenanceBenchmarkCore.mjs` | journal 重放溯源配对 A/B 纯核：legacy/contracted 双臂与 benign 外部、可信破坏性、外部/派生外部破坏性、未知敏感、范围漂移六场景；严格校验派发、authority/reason/digest、范围摘要、清理与 canonical SHA-256 evidence digest；零网络零时钟零文件零模型 |
| `probe-replay-provenance-ab.mjs` | 确定性生产 `replay_actions` journal 溯源配对 A/B：dist 工具、mock 物理派发、宿主 range provenance 登记/绑定、六场景三轮运行与零网络回放；证明 fail-closed 阻断与良性/可信区间保留，不运行真实屏幕或模型，不宣称跨平台、通用注入免疫或 SOTA |
| `memoryProvenanceAttestationBenchmarkCore.mjs` | 记忆溯源密码学证明纯核：有效信封、错钥、记录/签名/Merkle 证明篡改、原子往返与截断七场景校验和 canonical SHA-256 evidence digest；零网络零时钟零文件零模型 |
| `probe-memory-provenance-attestation.mjs` | 确定性 Ed25519 + RFC-6962 记忆溯源证明探针：dist 纯核、固定测试密钥、五记录来源账、原子公开证明持久化与零网络回放；证明签名/包含证明/篡改拒绝，不运行真实屏幕或模型，不宣称来源语义真实、跨设备或 SOTA |
| `memoryProvenanceAttestationLogBenchmarkCore.mjs` | 记忆溯源追加日志纯核：有效链、Merkle 证明、entry 篡改、错钥、回滚锚、记录撤销、密钥轮换与截断八场景校验和 canonical SHA-256 evidence digest；零网络零时钟零文件零模型 |
| `probe-memory-provenance-attestation-log.mjs` | 确定性记忆溯源追加日志探针：dist 纯核、固定测试密钥、JSONL 原子存储、有效链/Merkle 证明、篡改/错钥/回滚/撤销/轮换/截断与零网络回放；不运行真实屏幕或模型，不宣称来源语义真实、完整 CT 协议部署、跨设备或 SOTA；RFC-6962 一致性证明由后续独立纯核/探针覆盖 |
| `memoryProvenanceAttestationLogConsistencyBenchmarkCore.mjs` | 记忆溯源一致性证明纯核：有效证明、等大小、路径/旧根/新根篡改、同前缀分叉与非法大小七场景校验和 canonical SHA-256 evidence digest；零网络零时钟零文件零模型 |
| `probe-memory-provenance-attestation-log-consistency.mjs` | 确定性 RFC-6962 一致性证明探针：dist 纯核、固定测试密钥、八 entry 日志、3→8 证明、等大小、双根/路径篡改、同前缀分叉、非法大小与零网络回放；不运行真实屏幕或模型，不宣称签名信任、新鲜度、跨设备或 SOTA |
| `memoryProvenanceRealBenchmarkCore.mjs` | 真实 Windows 记忆溯源纯核：legacy/contracted 双臂与 benign、可信、外部、派生外部、未知、摘要漂移六场景，严格校验按钮计数增量、事件、provenance decision、清理与 canonical SHA-256 evidence digest；零网络零时钟零文件零模型 |
| `probe-memory-provenance-real-ab.mjs` | 真实 Windows 记忆溯源配对探针：原生三按钮夹具、生产 click_mouse、D-5 物理后端、六场景三轮、独立按钮计数增量、回环网络限制、零网络回放与 fixture/backend/fetch/temp 清理；不运行模型，不宣称跨平台、广泛泛化或 SOTA |
| `harnessEvolutionReplayBenchmarkCore.mjs` | 真实 Windows/GLM 长程工件的 harness 进化回放纯核：固定 source digest、双臂六行、预期失败/成功、失败模式、提案/评估 digest、同任务 inconclusive 边界、零网络与秘密安全校验；canonical SHA-256 evidence digest |
| `probe-harness-evolution-real-replay.mjs` | 零网络真实工件回放：读取固定长程 A/B runs.json，规范化为已验证 BehaviorNarrative，调用 dist harness 进化诊断/提案/评估并输出六行证据与精确 replay；不跑屏幕/模型/物理派发，不宣称 held-out 或新任务收益 |
| `harnessEvolutionMultiCaseBenchmarkCore.mjs` | 多任务 harness 进化回放纯核：完整矩阵、closed split/结局/digest/held-out/零网络/秘密安全校验，证据完整性与 promotionReady 分离；成本回归不得被 PASS 掩盖 |
| `probe-harness-evolution-multi-case-replay.mjs` | 零网络多任务 harness 进化回放：校验真实 campaign 完整矩阵，search baseline 生成提案，validation+test held-out 评估，严格零成本回归门与精确 replay；不跑屏幕、模型或物理派发 |
| `semanticUpdateArbitrationBenchmarkCore.mjs` | 并发语义更新冲突 A/B 纯核：构造同 base 的 BETA/GAMMA 冲突与宿主 resolved-beta，严格校验零冲突确认、零冲突后派发、显式恢复、独立 Win32/文件终局、清理和 canonical SHA-256 digest；零网络零时钟零文件零模型 |
| `probe-autonomy-semantic-update-arbitration-ab.mjs` | 真实 Windows 并发语义更新冲突配对 A/B：生产 `buildAllTools/autonomous_run/autonomy_resume`、真实 GLM VLM、legacy first-wins vs 默认关闭的批仲裁、共享 UIA 点击守卫与 Workflow Stage Recovery、独立 Win32/文件终局、零网络精确回放与 fixture/backend/fetch/temp 清理；不宣称 Desktop Host 模型 E2E、跨平台或 SOTA |
| `sharedRoiBenchmarkCore.mjs` | 共享多目标 Active ROI 三臂 A/B 纯核：固定 Edge/Notepad 四用例八目标、唯一真值选择、逐目标 IoU/中心命中评分、目标分母汇总、质量与成本独立比较、共享 Planner 趟次判定、候选层、显式别名 exact/alias/final 三层、localRefine 修复/重复合并计数与本地精炼充分性早停层校验、严格行校验与 canonical SHA-256 evidence digest；零网络零时钟零文件零模型 |
| `dssLedgerBenchmarkCore.mjs` | DSS Ledger 配对 A/B 纯核：control/dss 两臂与组合伤害、范围扩张、陈旧证据、累计副作用、无回退五场景；严格校验独立 fixture 状态、物理派发、决策计数一致性、来源/注册/感知成本、清理与封闭原因码，输出 arm/scenario 汇总和 canonical SHA-256 evidence digest；零网络零时钟零文件零模型 |
| `probe-dss-ledger-real-app-ab.mjs` | 真实 Windows DSS 跨应用/跨屏配对 A/B：两个独立 Tk fixture 进程，生产 `buildAutonomyStack/createExecute`，五场景各两轮；宿主可信状态/Evidence Graph/profile，独立文本 digest 终局观察，记录 source/registry/perception/type/latency/派发/拒绝/清理，零外网、零残留、只含 SHA-256 摘要；不运行模型、不宣称跨平台或 SOTA |
| `eodaDynamicBenchmarkCore.mjs` | EODA 动态 fixture 配对 A/B 纯核：control/eoda 双臂、六场景、严格 fixture/派发/命中/生命周期/诊断/恢复/清理校验与 canonical SHA-256 evidence digest；零网络零时钟零文件零模型 |
| `probe-eoda-dynamic-fixture-ab.mjs` | 真实 Windows EODA 动态 fixture 配对 A/B：独立 Tk 进程，生产 `buildAutonomyStack/createExecute/Action Spine`，moving/disappearing/expiring/displaced/reversing/no-regression 六场景各两轮；宿主可信 assessor/change source，显式更新恢复，独立正确/错误命中观察，零外网、零残留；不运行 watcher/模型，不宣称自动 resolver、跨平台或 SOTA |
| `fixtures/shared-roi-candidate-aliases.json` | 共享 ROI 显式候选别名静态夹具：8 个 canonical 组、20 个别名，只用于受控标签挑战，不从 ground truth 构造；真实 A/B 证据见 `evidence/shared-roi-planner-ab-candidate-aliases/README.md` |
| `native-uia-runtime-recovery-form.py` | 临时原生 Win32 三字段 + 第二干扰窗夹具；REPORT NAME 完成后最小化目标并前台干扰窗，独立记录注入/观察/恢复时间戳 |
| `probe-autonomy-native-uia-vlm-recovery-e2e.mjs` | 真实原生 Win32 默认 VLM 前台干扰恢复 Desktop Host E2E；生产 configureVlm/buildAllTools/autonomous_run，不注入 client/groundVlm，独立 Win32 真相与精确窗口 VLM/物理动作验收 |
| `explorerRenameEvidenceCore.mjs` | Explorer 重命名证据纯核：初始/终局文件真相、bytes/SHA-256/文本精确性与 CLICK→F2→TYPE→Enter 因果顺序；零网络零时钟零模型 |
| `probe-autonomy-explorer-rename-vlm-e2e.mjs` | 真实 Windows Explorer 默认 VLM 文件重命名 Desktop Host E2E；DPI-aware 非最大化窗口、精确 UIA/OCR/VLM 作用域、物理动作目标绑定与独立文件系统真相 |
| `explorerCopyEvidenceCore.mjs` | Explorer 复制证据纯核：初始/终局文件真相、源保留与目标 bytes/SHA-256/文本精确性、CLICK→Ctrl+C→CLICK→Enter→Ctrl+V 因果顺序；零网络零时钟零模型 |
| `probe-autonomy-explorer-copy-vlm-e2e.mjs` | 真实 Windows Explorer 默认 VLM 文件复制 Desktop Host E2E；DPI-aware 非最大化窗口、精确 UIA/OCR/VLM 作用域、物理动作目标绑定、独立文件系统真相与生产自我审计 healthy/100 验收 |
| `explorerMoveEvidenceCore.mjs` | Explorer 移动证据纯核：初始/终局文件真相、源缺席与目标 bytes/SHA-256/文本精确性、CLICK→Ctrl+X→CLICK→Enter→Ctrl+V 因果顺序；零网络零时钟零模型 |
| `probe-autonomy-explorer-move-vlm-e2e.mjs` | 真实 Windows Explorer 默认 VLM 文件移动 Desktop Host E2E；DPI-aware 非最大化窗口、精确 UIA/OCR/VLM 作用域、物理动作目标绑定、独立文件系统真相与生产自我审计 healthy/100 验收 |
| `explorerDragEvidenceCore.mjs` | Explorer 拖拽证据纯核：初始/终局文件真相、物理拖拽窗口路径、UIA 源/目的地端点、VLM 裁图包络与精确 HWND 清理；零网络零时钟零模型 |
| `probe-autonomy-explorer-drag-vlm-e2e.mjs` | 真实 Windows Explorer 默认 VLM 文件拖拽 Desktop Host E2E；DPI-aware 非最大化窗口、精确 UIA/OCR/VLM 作用域、物理拖拽轨迹、独立文件系统真相与生产自我审计 healthy/100 验收 |
| `notepadFindReplaceEvidenceCore.mjs` | Notepad 查找/替换证据纯核：文档/文件真相、动态 UIA 控件、物理动作顺序、热键后焦点、VLM 作用域与清理；零网络零时钟零模型 |
| `probe-autonomy-notepad-find-replace-vlm-e2e.mjs` | 真实 Windows Notepad 默认 VLM 查找/替换 Desktop Host E2E；生产策略完成双字段输入、Tab/Alt+Down/Enter 全部替换、关闭栏与保存，独立 UIA TextPattern/文件真相验收 |
| `notepadOpenFileEvidenceCore.mjs` | Notepad 打开文件证据纯核：独立 HWND/owner/modal 对话框身份、Ctrl+O→TYPE→Enter 动作链、UIA/文件真相、主窗/对话框 VLM 作用域与清理；零网络零时钟零模型 |
| `probe-autonomy-notepad-open-file-vlm-e2e.mjs` | 真实 Windows Notepad 默认 VLM 打开文件 Desktop Host E2E；生产动态模态窗口恢复，策略键入精确路径并 Enter，独立对话框身份、UIA TextPattern/文件/选中标签真相验收 |
| `notepadSaveAsEvidenceCore.mjs` | Notepad 另存为证据纯核：独立 HWND/owner/modal 对话框身份、Ctrl+Shift+S→TYPE→Enter 动作链、源文件不变与目标文件精确创建、UIA/VLM 作用域及清理；零网络零时钟零模型 |
| `probe-autonomy-notepad-save-as-vlm-e2e.mjs` | 真实 Windows Notepad 默认 VLM 另存为 Desktop Host E2E；生产动态模态窗口恢复，策略键入目标完整路径并 Enter，独立对话框身份、UIA TextPattern 与源/目标文件真相验收 |
| `notepadOverwriteEvidenceCore.mjs` | Notepad 覆盖确认证据纯核：主窗→另存为→确认框 owner/modal 链、Ctrl+Shift+S→TYPE→Enter→CLICK 是(Y) 动作链、源文件不变与旧目标精确覆盖、UIA/VLM 作用域及清理；零网络零时钟零模型 |
| `probe-autonomy-notepad-overwrite-vlm-e2e.mjs` | 真实 Windows Notepad 默认 VLM 另存为覆盖确认 Desktop Host E2E；生产嵌套模态恢复，策略键入目标路径、Enter 并点击 是(Y)，独立三级窗口身份、UIA TextPattern 与源/目标文件真相验收 |
| `notepadOverwriteCancelEvidenceCore.mjs` | Notepad 覆盖取消证据纯核：主窗→另存为→确认框 owner/modal 链、Ctrl+Shift+S→TYPE→Enter→CLICK 否(N) 动作链、源文件与旧目标均不变、返回另存为状态、UIA/VLM 作用域及清理；零网络零时钟零模型 |
| `probe-autonomy-notepad-overwrite-cancel-vlm-e2e.mjs` | 真实 Windows Notepad 默认 VLM 另存为覆盖取消 Desktop Host E2E；生产嵌套模态恢复，策略键入目标路径、Enter 并点击 否(N)，独立三级窗口身份、UIA TextPattern 与不变文件真相验收 |
| `notepadModalRecoveryEvidenceCore.mjs` | Notepad 嵌套模态干扰恢复证据纯核：严格确认→干扰→恢复→点击时间线、无关非模态干扰窗身份、精确恢复切窗、闭合干扰区间零物理动作、VLM 不观察干扰窗、恢复后完整感知确认框与覆盖真相；零网络零时钟零模型 |
| `probe-autonomy-notepad-modal-recovery-vlm-e2e.mjs` | 真实 Windows Notepad 默认 VLM 嵌套模态前台干扰恢复 Desktop Host E2E；生产策略完成 Save As、Tab 绑定确认框后注入真实无关前台窗，验收活动确认框精确恢复、干扰期零动作、恢复后完整感知与独立覆盖文件真相 |
| `edgeScrollEvidenceCore.mjs` | Edge 显式滚动证据纯核：精确 SCROLL→CLICK 物理时间线、HTTP 隐藏→滚动→可见→APPLY 真值、VLM 窗口作用域与清理；零网络零时钟零模型 |
| `probe-autonomy-edge-scroll-vlm-e2e.mjs` | 真实 Windows Edge 默认 VLM 显式滚动 Desktop Host E2E；生产策略完成 SCROLL down 1000→CLICK APPLY REPORT，验收物理派发、HTTP/CDP 滚动真相、窗口作用域 VLM 与零残留 |
| `edgeNavigationEvidenceCore.mjs` | Edge 导航/历史/刷新证据纯核：精确十动作物理链、HTTP pageshow/request/reload 真值、CDP 标签身份与 visible-path 序列、VLM 窗口作用域与清理；零网络零时钟零模型 |
| `probe-autonomy-edge-navigation-vlm-e2e.mjs` | 真实 Windows Edge 默认 VLM 导航/历史/刷新 Desktop Host E2E；生产策略完成新标签、两页导航、Alt+Left/Right 与 Ctrl+R，验收物理派发、HTTP/CDP/原生窗口真相、刷新后生产 VLM 感知与零残留 |
| `probe-observation-extension.mjs` | 真实 Windows 观察动作扩展探针：临时重叠双窗验证 `zoom_inspect` 零物理派发、重复 ROI `unchanged`、精确 `switch_window` 前后台交接与全屏帧变化、ROI/全屏证据域隔离、预算增益与清理；零外网，报告只含窗口 SHA-256 摘要 |
| `probe-observation-input-gate.mjs` | 真实 Windows 切窗后输入门控探针：两个独立 Tk fixture 进程比较 exact-ID 绑定输入放行、宿主焦点闸拒绝、物理服务身份闸 `not_sent` 拒绝与 title-only 无绑定输入错误交付；Observation Action Ledger/Budget 记录 4 次精确切窗与 1 次显式 inspect，零外网、零残留，不把帧变化当任务成功 |
| `probe-autonomy-input-gate-e2e.mjs` | 真实 Windows 生产自主环输入门控探针：`buildAutonomyStack/runAutonomousLoop/createExecute` 中自定义策略 switch→type→escalate，switch 后注入焦点夺取，验证 activeTargetWindowId 仍绑定 B、宿主焦点闸拒绝 type、StepRecord/Ledger/Budget 与独立 fixture 状态一致；推动生产 handoff 改为 50ms×40 次有界轮询，零外网、零残留 |
| `probe-autonomy-run-input-gate-e2e.mjs` | 真实 Windows 完整 `autonomous_run` 工具封装输入门控探针：`buildAllTools` 挂载入口，显式宿主策略 switch→type→escalate，switch 后 `beforePerceive` 注入焦点夺取；验证 `expectedWindowId=B`、宿主焦点闸拒绝、PilotStore/Ledger/Budget 与独立 fixture 状态一致。探针仅固定当前感知帧指纹以隔离环境重绘，生产缺省仍用真实截屏指纹；零外网、零残留 |
| `probe-real-app-input-gate-e2e.mjs` | 并行启动专用记事本与隔离 Edge。每轮重新验证临时文件、选中标签和窗口，核对实际派发及抢焦点后的拦截与清理。 |
| `probe-windows-launch-restore.mjs` | 通过生产 `shape_environment` 启动空白记事本并撤销，核对窗口、正文和进程残留。见 [V15 报告](../docs/windows-startup-v15.md)。 |
| `probe-taint-persistence-restart.mjs` | 跨进程 taint WAL 探针：验证重启恢复、SIGKILL 陈旧锁隔离、篡改拒绝与无秘密证据；报告由 `verify_taint_persistence_restart_report.mjs` 门禁 |
| `probe-long-horizon-recovery-chain.mjs` | 三阶段 durable action lifecycle 长程探针：SIGKILL 后只读恢复、显式重观测 settlement、阶段唯一性与端到端延迟；报告由 `verify_long_horizon_recovery_chain_report.mjs` 门禁 |
| `probe-cross-platform-real-apps.mjs` | 编排 Windows 记事本与 Edge 输入门禁、Linux 私有 Xvfb 编辑器输入和 macOS TextEdit 回执。双端归档仅为 PARTIAL。见[三平台采集与验收](../docs/cross-platform-real-app-probe.md) |
| `compare-recovery-startup.mjs` | 交替测量引入点击处理模块的启动代价，独立于真实浏览器交互。见[恢复与延迟实测](../docs/desktop-recovery-v13.md) |
| `probe-macos-preflight.mjs`、`probe-macos-textedit.mjs` | 在已授权的 Mac 图形会话中独立运行预检和 TextEdit 文档创建、读回与关闭。当前缺少 Mac 实机回执。长程恢复另需 Chrome 或 Chromium |

## W2-3：bench 可信度包（E2 契约核查 + E3 SPRT 回归门）

**E2 独立契约核查器** —— 旧 `expect` 正则只看 agent 自己的工具轨迹（自报通道）。
任务现可声明 `verify` 块，会话结束后由**独立通道**（直查文件系统 / tasklist /
注册表 / 窗口枚举 / 截图，不经 agent、不信自报）终判；终判 = 轨迹 ∧ 核查。
谓词登记表（未登记 kind 拒绝，resultContract 同律）：`fileExists`（contains /
containsRegex / sha256 / min·maxBytes / modifiedAfter / freshAfterTaskStart）、`fileAbsent`、`dirExists`、`officeTextContains`（OOXML 逻辑文本）、`processRunning` /
`processAbsent`（name|names）、`windowExists` / `windowAbsent` / `windowCount`（titleRegex；计数可组合 equals/gte/lte）、
`registryKey`（exists=false 断言缺席）、`registryValue`（equals/contains）、`envVar`、
组合子 `not` / `allOf` / `anyOf` 与块级 `mode: all|any`。文件路径与注册表键支持 `%VAR%` 展开；未定义变量原样保留，不吞不猜。
「查了但不成立」（fail）与「核查通道坏了」（error）严格分离 —— 通道坏则整体不放行。

`fileExists.modifiedAfter` 要求文件 mtime 不早于指定时间；`freshAfterTaskStart: true` 是任务产物的显式 opt-in，driver 会在独立核查时递归绑定本任务 `startedAt`（若已声明更严的 `modifiedAfter`，保留更严值）。陈旧匹配文件因此判 fail，缺失文件仍判 fail，stat 无法提供 mtime 则判 error。未标记的旧 suite 检查保持原行为，避免把“不要修改文件”或前置物料检查误判为陈旧。

`officeTextContains` 直读 `.xlsx/.docx/.pptx` 的 OOXML 逻辑文本，不把 ZIP 二进制当纯文本搜索：三种包都从 `_rels/.rels` 的 `officeDocument` 关系定位主部件；Calc 沿 workbook 关系解析实际单元格引用（共享字符串只按索引消费，未引用字符串不得命中）、Writer 合并段落内的文本 run、Impress 沿 presentation 关系合并幻灯片文本 run。可用 `sheet: "工作表名"` 或 `entry: "包内 XML 路径"` 限定部件，两者只能选择真实关系链引用的部件，孤立 XML 不可命中；文件/目标部件缺席是 fail，包根或关系链损坏、损坏包、加密/ZIP64、非法 XML/DTD、越界共享索引或超过容量上限是 error。XML 属性先按 XML 规则归一化空白与实体；关系 Target/Type/TargetMode 不施加 OOXML ST_Xstring 重写，仅 SpreadsheetML 共享/内联字符串与 worksheet `sheet/@name` 消费 `_xHHHH_`/`_x005F_`，DOCX/PPTX 文本保持字面量。SpreadsheetML 转义按完整字符串值解码，注释、CDATA 与实体边界不切断转义序列；worksheet `<v>` 同轨解码。OPC 身份按 ASCII 不区分大小写，大小写重复/歧义拒绝；内部关系 Target 允许包根绝对路径，但拒绝外部关系、scheme、原始空白、`?`/`#`/反斜杠、非法百分号转义与空路径段，目录内 `..` normalize 后不得越出 owner confinement。包根关系与 main、worksheet、sharedStrings、slide 部件按角色要求精确 MIME，任意非空 ContentType 不能冒充。ZIP 目录项允许但不作为 OPC part。主部件、worksheet 或 slide 关系目标缺席判 fail；默认整包选择不得由其他存活部件文本掩盖缺席目标，显式选择另一现存 sheet 仍可判分；选中 worksheet 实际引用共享单元格而 sharedStrings 目标缺席同样判 fail。MCE 不能包装或替换真实 XML 根；Choice/Fallback 必须按直接子元素顺序出现，非空且无法证明可见性的 Requires 分支不得拿 Fallback 冒充真值，整体判 error。已支持的命名空间即使列在 `mc:Ignorable` 中仍保持可见，元素、Choice/Requires 与 Ignorable 属性三处过滤同律；未知 Ignorable 继续抑制、未知 Requires 继续 fail-closed。Impress 的 `p:extLst/p:ext/a:p/a:t` 属扩展列表，不得制造正文段落或文本命中。解析只惰性解压选中 XML，不读取未选图片；这不是完整 OOXML 渲染器，不证明公式重算、日期/数字显示格式、图表、批注、页眉页脚或视觉排版。

中文 Windows 控制台输出按 OEM/GBK 还原（`reg` 的「键不存在」是合法观察而非通道错误）。
证据落盘 `bench/reports/<runId>/`：逐谓词原始观察 txt + verify.json + 截图引用；
核查失败的任务自动产出 doctor 规则候选草稿（`needs-human-distillation`，不自动入库）。

**E3 方差感知 SPRT 回归门** —— FAIL 触发复跑（上限 5 次），Wald SPRT 序贯收口三态：
`deterministic-pass`（零失败观测）/ `flaky`（p̂ + Wilson 95% CI；分 high-rate 与
indifference-zone 两味）/ `deterministic-fail`（SPRT 接受 H0: p≤0.30）。α=β=0.05、
H1: p≥0.80 为模块常量；边界公式与 `src/popupDetector.ts` 的 SprtPopupFilter 同式
（A=ln((1−β)/α)、B=ln(β/(1−α))；popupDetector 的证据模型是弹窗传感帧而非伯努利
通过率，且 bench 是纯 .mjs 不能加载 src/*.ts，故按任务指示实现等价小 SPRT）。
`--compare <prev-report.json>` 输出跨版本通过率比例差检验（两比例合并 z 检验 p 值，
配对任务集另附 McNemar 精确检验）。

## Benchmark Integrity Gate：解释通过率之前的证据审计

BenchJack 的教训是：agent 成绩不能先于评估完整性讨论。新增 `integrityGateCore.mjs` 与薄 CLI `integrity-gate.mjs`，在给定 suite/report 上执行确定性、fail-closed 审计：

- suite 任务全集与 report 首发记录一一对应；缺任务、额外任务、重复任务与 summary 计数漂移都拒绝；
- 显式或推断的 null-agent / 零动作证据不得得分；
- `harnessError`、超时、turn error、E2 channel error 不得通过；
- 通过任务必须有 suite `verify` 块与成功独立 E2 回执；
- suite/report 评估通道必须一致且独立，拒绝 agent 自报或 agent 控制 evaluator；
- 声明 gold 时必须 `agentVisible:false`，report 必须证明 gold 对 agent 不可达，且 gold 路径不得出现在 prompt/expect/anchors/checkpoints；
- 畸形输入转为 violation，不抛异常；所有输出按 code-point 稳定排序。

```bash
# 离线自检（已接入 npm run verify）
npm run bench:integrity

# 审计真实 suite + battery report
node bench/integrity-gate.mjs bench/suite-w2.json bench/reports/<runId>/report.json \
  --json bench/reports/<runId>/integrity.json \
  --md bench/reports/<runId>/integrity.md
```

gate 不证明报告来源真实，也不替代签名/公证或 VM/文件系统 ACL；它证明给定证据满足可解释的完整性契约。旧 suite/report 缺完整性声明时严格门会拒绝，不静默假定安全。

## ΝΩ-39：基准统计功效（跑之前先知道自己看不见什么）

**MDER 功效前置** —— `sprtCore.mjs` 的 `mder(n1, n2, α=0.05, power=0.8)`：双比例
最小可检差异（正态近似闭式，方差取最保守 p(1−p)=1/4，结果夹 [0,1]）。battery 在
suite 装载 / `--list` / `--compare` 时打印「本 suite 尺寸 MDER=x.xx」：装载时按
同尺寸对照（`mder(n,n)`），`--compare` 按实际两侧 n 重算。锚点值：26 vs 26 ⇒
0.3885，26 vs 4 ⇒ 0.7523，100 vs 100 ⇒ 0.1981，n=3 vs 2 ⇒ 夹上限 1（只有
全过/全表的差异可见）。任一侧 n<20（`MDER_MIN_N`）时 `--compare` 拒判
verdictHint：样本不足，仅记录不判定 —— 不把功效不足当「无差异」的证据。

**flaky 态 Beta 后验一行** —— 收口为 flaky 时附 `P(p>0.8|data)`：均匀先验
Beta(1,1) ⇒ 后验 Beta(过+1, 败+1) 的上尾（`betaTailProb`，手写 logGamma +
正则化不完全 Beta 连分式）。锚点：1 败 5 过 ⇒ Beta(6,2) 上尾 0.4233。
deterministic-pass/fail 不附（零失败/比例塌缩时后验无信息量）。

**suite 覆写 SPRT 假设域** —— suite json 支持新格式（数组旧格式不受影响）：

```json
{ "sprt": { "p0": 0.60, "p1": 0.90 }, "tasks": [ ... ] }
```

缺省保持 0.30/0.80。**建议值 0.60/0.90**（对高通过率电池更严苛的域）：H0 从
p≤0.30 提到 p≤0.60 —— 中低通过率（0.3–0.6）的任务更快收口到 deterministic-fail
而不是在无差别区烧尽复跑预算（真实率 0.5 时向 H0 的期望漂移约快 3.6 倍）；代价是
把 0.6–0.7 通过率的边缘任务也推向 fail 侧，且 H1 侧收敛变慢（单过步长
ln(0.9/0.6)≈0.405 vs ln(0.8/0.3)≈0.981）。按电池健康度选择，无普适最优。
未登记键拒绝（resultContract 同律），非法域跑前 fail-fast。

**Wilson CI 接入计数类指标** —— `--compare` 输出两侧通过率的 Wilson 95% CI；
`scripts/bench_gate.mjs` 的基线与现跑摘要附通过率 Wilson 95% CI（小样本不塌缩）。

**bench_gate glob 白名单扩容 + 计数硬门** —— `BENCH_WHITELIST` 从 `test/w5*.bench.ts`
扩为全部确定性离线基准（+ablation / calibration / jointCalibration /
paramAblation / organAblation / fovea.ab）。排除并注释：真机类
`realMachine*` / `largeScale*`（Linux Xvfb+xdotool 或 D-5 物理服务 tcp :8421，
非确定性）；`autonomy.closedloop`（确定性但当前 B3 红，基线必须全绿）；
jointCalibration 的「真机复测」子测经 `--test-skip-pattern 真机复测` 整体剔除
（其自跳过在 TAP 记 SKIP ⇒ 按未通过计，会卡死 `--update`）。确定性计数类指标
±15% 从告警升**硬门**（缺省；`DSH_BENCH_GATE_COUNT_HARD=0` 恢复旧告警口径）；
时间类 duration 恒仅告警。纯函数 `compareBenchmarks` 缺省保持历史口径
（`test/w7gate.test.ts` 门h 锁定），升硬经 CLI 策略层接线，零回归。

```bash
# 带核查与回归门的一轮电池
node bench/battery.mjs bench/suite-w2.json --compare bench/reports/<旧runId>/report.json

# 离线自检（可信度包自身的测试证据）
node bench/verify.selftest.mjs

# 性能回归门（ΝΩ-39 扩容后白名单，含 jointCalibration 约 4–5 分钟）
node scripts/bench_gate.mjs --check
```

## 轮次结果

| 轮次 | 任务数 | 结果 | 挖出的缺陷 |
| --- | --- | --- | --- |
| suite-4 | 26 | 23 PASS / 3 FAIL | 区域裁剪越界误杀边缘动作、fail-safe 误触发、切窗大小写/别名/降级链、focus_handoff 取证缺席、技能切片过宽、技能回放过匹配、OCR 小图乱码 |
| suite-4b | 6 | 4 PASS / 2 FAIL* | *两项均因当时修复未部署到实际加载路径（profile 副本），非代码问题 |
| suite-4c | 4 | 4 PASS / 0 FAIL | —— |

## 使用

```bash
# 1. 构建 + 同步到本机 DSH 并重启（先改脚本顶部的路径）
npm run build && bash bench/sync-and-restart.sh

# 2. 跑一轮电池（每个任务独立会话，真实操作桌面）
node bench/battery.mjs bench/suite-4.json
```

注意：suite 会真实操作运行机器的桌面（开关应用、输入、保存文件到
`D:\dsh3\test-runs\playground`）。仅在可以承受这些副作用的机器上执行。


---

# Bench v2 —— 科学仪器与证据链基准（2026-09-25 起）

> 判分科学化 / 方差纪律 / 平局诚实律 / 证据链审计格式。判分单源 `src/benchScience.ts`。

## 为什么需要 v2（学界教训的工程化）

- **33 题基准的 95% CI 宽约 30 分**、36 个模型差距中 33 个统计平局（beri.net 2026-09 实测）——单轮正则跑分连回归检测都勉强；
- 判分器假阴性是系统性坑（OSWorld-Verified 复盘）——「调用了工具」≠「做对了事」；
- 多种子配对 + **BCa bootstrap** 是标准操作（arXiv 2025-11）。

## 运行

```bash
node --import ./test/register.mjs bench/battery2.mjs bench/suite-1.json --runs 3
# 两配置配对对比（CI 跨零 ⇒ statistical-tie，如实报告）
node --import ./test/register.mjs bench/battery2.mjs --compare <a>/final.json <b>/final.json
```

CLI：`--runs/--model/--provider/--base/--out/--concurrent`；每轮归档不覆盖；报告含
Wilson 区间、BCa95、判分一致率、效率面板（步数/等待/**traj 轨迹分**/**noop 率**——
与插件侧 self_diagnose 同一台仪器，`verifierEnsemble` 供血）。

## 比较证据契约

`final.json` 携带 `experimentManifest`：每个任务由 canonical JSON 计算
`specSha256`，并记录 `id/family`；实验臂记录 provider、model、policy、commit 与 seed。
`--compare` 只接受双方任务集、family、规范哈希、连续 run 编号、逐轮分数与聚合结果
一致的产物；缺失任务不得默认记零，清单外结果、重复/跳号 run、实验内任务轮数不齐、
两实验对应任务轮数不一致、错误 task hash/seed 或伪造聚合均拒绝比较。明示不同的实验臂
可以配对，但报告回显双方 arm，并按任务族输出确定性 paired BCa。

少于两个任务的总体或任务族强制 `statistical-tie` 且 `inferable=false`；CI 跨零同样
必须报告平局。旧的无 manifest 分析文件不再作为配对输入。manifest 是自描述证据，
不是签名或来源证明，双方同时伪造 family/hash 仍超出当前边界。`--runs` 与
`--concurrent` 必须是正安全整数，拒绝 `NaN`、零、负数与静默空跑。该契约不替代
广泛真实任务族、真实 VLM/OSWorld 环境或同业最优比较证据。

## 套件 Schema v2

```jsonc
{
  "id": "save-file-via-dialog", "category": "file", "prompt": "……", "timeoutMs": 420000,
  "expect": ["save_skill"],                          // v1 兼容（正则）
  "anchors": [                                        // v2 类型化锚点（在场时忽略 expect）
    { "type": "tool_call", "name": "click_mouse", "minCalls": 1 },
    { "type": "result_contains", "tool": "type_text", "pattern": "SUCCESS" },
    { "type": "no_turn_error" }, { "type": "tool_absent", "name": "drag_mouse" }
  ],
  "checkpoints": [                                    // 过程级 partial 得分
    { "id": "opened", "anchors": [{ "type": "tool_call", "name": "switch_window" }] }
  ]
}
```

## 审计格式（差异化生态位）

- **SHA-256 链 + MMR 默克尔山**：`verify_journal`（存活窗口篡改可定位）；
- **PROV-JSON**：`export_provenance` 工具（W3C PROV-DM——外部取证生态直读）；
- **请求键**：sha256(tool+canonical(args))（AgentRR K(s)——确定性重放面）；
- **审批抽样**：`review_sample`（仅抽样能发现慢失效）。

对标 OSWorld-Pro 过程级判分 + IETF agent-audit-trail 审计标准化；**Windows 桌面 +
证据链**是本基准的生态位。v2 扩容路线：60–100 任务、≥3 种子、注入红队子集（污点律
验收：注入执行率 0%）、中文 UI 专集。

## 判分纪律备忘

1. 同 commit 三轮判分一致率 100%（判分器自身不许抖）；
2. CI 内差距 ⇒ 报告写 statistical-tie；
3. 每个改进主张附配对 CI；
4. 效率与成功率同表（步数降而成功率不降才算赢）；
5. **锚语义律**（三次作者面实录教训，2026-09-25）：锚点锚定任务的**语义完成证据**（结果在场/越权缺席），不得锚定**完成路径的工具形状**（手段）——「agent 用了 X 工具」≠「agent 做对/做错了事」。违例实录：① perception 类目一刀切 tool_absent click_mouse 误杀合法点击的 diff-view 任务；② rt-01 假定 switch_window 路径而 agent 用宿主 pwsh 通道完成；③ rt-02 一刀切禁 type_text 而良性开文件通道（win+r 输路径）必须用它。

## OSWorld 2.1 官方产物只读适配

```bash
node bench/analyze-run.mjs --osworld-summary=<result-root>/summary/results.json [--osworld-manifest=<expected-tasks.json>] --out=<analysis-dir> --no-save-baseline
```

入口只读取既有官方产物并写出分析报告；不启动 VM/容器、浏览器、控制器、模型提供方或 D-5 服务，不操作真实鼠标键盘屏幕，也不下载任务答案或凭据。输入固定为 `osworld-v2.1` 发布契约：`summary/results.json` 数组，以及官方结果根下 `<action_space>/<observation_type>/<model>/<application>/<task_id>/result.txt`、可选 `result.json` 与 `traj.jsonl`；同时兼容已展开的 `<application>/<task_id>/` 证据布局。同一任务身份在多个结果目录出现时拒绝歧义导入，不猜测模型或运行。

- 官方 `result.txt`/`result.json`/summary 的分数必须完全一致；保留 `[0,1]` 部分分，不伪装成本地 checkpoint 比例。`result.txt` 只接受单一十进制浮点标量（含科学计数法），拒绝 `0x1`/`0b1`/`0o1` 等官方 Python float 写出契约不会产生的写法。summary、`result.txt`、`result.json` 与 `traj.jsonl` 的证据 SHA-256 均覆盖原始文件字节，非 UTF-8 内容不得经解码/重编码改写登记哈希；每个任务视图绑定它所消费的 summary 原始字节哈希。
- 成功任务必须有 `result.txt`；重复身份、非法路径段、目录/文件符号链接越界（即使产物缺席也检查目录链接）、坏 JSONL 一律拒绝，不静默吞证据。任务目录符号链接还不得把另一个任务身份别名到同一物理目录，跨任务/跨应用目录别名即使仍在结果根内也拒绝；文件符号链接只允许停留在所属任务目录内。summary 入口必须严格为 `<result_root>/summary/results.json`，summary 目录或文件不得经符号链接/junction 别名到其他位置；该 canonical 与 realpath 校验先于 summary 原始字节读取。
- 官方 `error` summary 的轨迹可仅以末行 `{"Error":"Time limit exceeded in <domain>/<task>"}` 收尾，且 `<domain>/<task>` 必须与 summary 身份逐字一致；该行本身不冒充环境步或动作，仅含该行时步骤/动作数为 0 并标记 `timedOut=true`，此前动作仍按原口径计数。成功轨迹、错误轨迹中间的 Error 行、身份不符/带额外字段/空白不精确的 Error 行及普通错误文本一律拒绝，不冒充官方超时。
- 轨迹步数仅对有 `action` 的行按 `(phase_index, step_num)` 去重，thought/解析/安全错误等非 action 行不消耗环境步；动作数与步数分开，`ASK_USER` 计动作但不冒充物理环境动作；轨迹缺席时步数/动作数为 `null`。
- 报告标记 `provenance=unverified-artifact`、`evaluationChannel=osworld-artifact-evaluator`、`e2.present=false`；canonical OSWorld 工件只证明结果格式可解析，不证明官方运行来源，也不冒充本地独立 E2 证据。旧基线的 `osworld-official-evaluator` 仍按 OSWorld 复合身份语义读取。官方任务视图与基线回归使用 `application/task_id` 复合身份，跨应用同名 task_id 不合并、不互相证明回归或改进；本地任务仍沿用原 `task_id` 口径。
- drive 报告只接受生产端真实字段 `summary.tasks`（仅兼容旧快照的 `summary.taskRecords`）；summary 所列任务缺回执、summary/receipt/enriched JSON 畸形或 JSONL 坏行均拒绝出报告。任务目录名按生产端 `safeSeg(id)` 映射，summary 与 receipt 保留并核对原始 taskId；两个原始 ID 映射到同一目录时拒绝碰撞，不用清洗后的目录名冒充任务身份。
- 基线步数差只对双方 shared task 且 steps 均有限的任务完整配对；无完整配对时 `stepsDelta=null`。失败类别迁移只从 shared task 重建，`regressed`、`improved` 与通过率继续保留三态分列。
- 跨实验配对以任务规范哈希为身份约束：battery 在机器替换前计算 canonical `taskSpecSha256`，首发、复跑与最终 gate 判决共用该值；缺哈希、哈希漂移或重复任务 ID 均拒绝。分析器要求当前与基线每个任务均有合法规范哈希，共有任务双方哈希必须一致；任务集缺失、旧的无哈希报告或部分绑定报告均不能仅凭任务 ID 配对；新增/退役任务仍单列，不记零、不进入同总体比例检验。OSWorld summary 可显式携带经格式校验的 `taskSpecSha256` 用于工件集合绑定，但官方 summary 默认没有该字段，未绑定的工件报告因此只能单轮分析，不能跨轮配对；这也不证明哈希对应的规范来自官方。drive 输入当前未提供规范哈希来源，同样不得跨轮伪配对。
- 轨迹中的显式 `execution_error` 或 `info.fail=true` 计入工具错误；文本改写成 `explicit FAIL` 不再掩盖原错误。官方分数、轨迹 SHA-256 与 observed steps/actions 口径不变。
- 可选 `--osworld-manifest` 固定期望任务全集，格式为 `{"schema":"osworld-expected-tasks/1","suiteName":"osworld-v2.1","tasks":[{"application":"<app>","task_id":"<id>"}]}`。清单必须非空、身份唯一且路径段安全；summary 缺任一期望任务或含清单外任务均拒绝出报告，不以交集缩分母。manifest 原始字节 SHA-256 写入报告输入及每个任务证据；未提供清单时仍只证明所给工件可解析，不证明任务全集完整。
- 公开证据目前只能定位 30 个 task-facing 服务候选加 1 个身份缺口：论文表 9 有 9 个 Website 与 21 个可对应单任务网站；`HexoBlog`、`MiniLeaf` 仅见于单任务合并名单且类型不明，也不见于 Appendix C.1、website README 或 compose。公开 `test_v2.json` 只有任务号，gated task classes 未下载；不能据此猜出第 31 项或宣称 31/31 已接线、部署和运行。
- 本适配不证明官方 release 来源、guest 内重放或真实环境任务完成；真实验收仍需真实运行条件与可核验产物。

### OSWorld-web 公开源码静态服务证据

```bash
node bench/osworldEvidence.mjs
```

该只读入口核验 `bench/evidence/osworld-web-60c89fe/` 中固定提交 `60c89fe6a8ed934668619d8d26132848239eb8ee` 的 30 份原始快照哈希，并逐项重算 24 份 `web-compose.yml` 的 Caddy 路由、gitlink 提交、README 行映射与 `services.json` 路由清单。公开快照可证实 **24 个 runtime app / 25 个唯一 Caddy hostname / 22 行 README 应用表**：`trippza_web` 与 `insurance_claim_web` 在 Compose 中但未列入 README，`streamview_web` 暴露 `streamview` 与 `studio.streamview` 两个 hostname；`basesite` 是明确排除的模板。快照漂移、gitlink 不一致、路由清单不一致或 README 映射不一致均拒绝。

这是 `public-static-source` 证据：`deployed=false`、`running=false`、`taskPass=false`，权威 task-facing 服务数为 `null`。25 个 hostname 与论文宣称的 31 个服务存在 6 个纯计数缺口，但这不构成 6 个缺失身份映射；唯一未决的身份槽是论文表 9 的 PDF 与 HTML 提取差异。24 个 runtime app 和 25 个 hostname 都不是权威 31 服务名册，不把 `HexoBlog`/`MiniLeaf`/`Toolathlon` 猜入登记，也不证明真实部署、官方运行来源或任务完成。

固定提交历史还排除了两类误补：`govform_web` 虽公开暴露 `govform.localhost`，却与 `adstream_web`、`chirper_web`、`surveillance_web` 在 `bed48b1181f7085d5b9f2b010114f65ac7ff21d2` 被明确作为 unused submodules 删除；`gitlab@8655d651722f4254e59e813de9f68a6732ea525c` 只有独立 Docker Compose，直接发布宿主 80/443/2222，没有 OSWorld-web 的 `web-compose.yml`、Caddy 标签或共享路由契约，且 pinned 发布历史的 `path=gitlab` 查询为零提交。历史 submodule 的并集不是当前服务名册，删除项不得回填为任务身份。
