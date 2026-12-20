# Observation Input-Gate Probe：切窗后输入放行/拒绝与跨应用配对证据

## 1. 定位

本设计在已 PASS 的 [观察动作扩展真实探针](../bench/evidence/observation-extension-real-probe/README.md) 之上，补上“焦点交接之后，输入是否真的进入正确窗口”的真实 Windows 证据。它回答三个问题：

1. 精确 `switch_window` 的 verified handoff 是否能让后续绑定 `expectedWindowId` 的输入放行到目标应用；
2. 验证后焦点被夺走时，宿主焦点闸与物理服务身份闸是否分别在零物理派发下拒绝输入；
3. 对照的标题切换 + 无身份绑定输入是否会把字符送入错误应用，从而证明精确身份绑定的安全价值。

本探针是项目内正确性与安全性证据，不是 OSWorld 2.0、OS-Omni、跨平台或“世界最好 computer use”的证明；帧变化、API 回执和 fixture 文本变化都不单独等同于真实任务成功。

## 2. 研究映射

- **OSWorld 2.0 / OS-Omni**：长程失败常来自隐式状态与跨应用状态正确性；切窗成功不等于后续输入正确。
- **UI-TARS-2 / MCPWorld**：GUI 与结构化接口必须共享同一状态、预算与审计契约；输入目标身份是混合执行面的关键状态。
- **BenchJack**：成绩需要独立观察者；本探针以独立 fixture 进程的 Entry 状态作为输入落点事实，不以 agent 自述或帧变化判定。
- **Agent S4**：接口行为应可版本化、可审计；本探针把 exact-ID 与 title-only 两种接口策略做成受控配对证据。

## 3. 安全边界

- 只创建并操作两个临时 Python/Tk fixture 进程；不枚举后选择用户窗口，不操作真实用户数据。
- 两个 fixture 使用不同标题、相同重叠几何和不同背景，以便原生前台切换产生可测全屏差异。
- 所有窗口 ID 只在探针内存中使用；证据只写 SHA-256 摘要、封闭结局与计数。
- 物理服务使用临时密钥、临时 mmap 目录与 loopback-only fetch 守卫；禁止非 loopback 请求。
- 实验串行执行；焦点竞争通过确定性的第二次精确切窗注入，不使用并发线程竞争桌面。
- 结束时写入 stop 文件、等待 fixture 退出、核对残留窗口为 0，并删除临时目录。

## 4. Fixture 契约

每个 fixture 是独立进程，包含：

- 一个 Tk `Entry`，启动时聚焦；
- 唯一标题与原生 `win32:<hwnd>` 身份；
- 周期性原子写入的 `state.json`：`pid / windowId / text / updatedAt`；
- 独立 `stop` 文件与主循环；
- 不使用 topmost，不模拟用户快捷键，不读取其他进程内容。

探针读取 fixture 的 `state.json` 作为独立落点观察。标题和窗口 ID 不进入最终证据摘要。

## 5. 实验臂

### 5.1 Arm E：exact-ID + bound input（放行）

1. 先精确切到 A 作为可复现基线，该 setup 切窗同样进入账本与预算；
2. 通过生产 `system.switchWindowById(B)` 切到 B；
3. 独立读取原生前台身份，要求精确等于 B；
4. 调用生产 `system.typeText(marker, true, undefined, undefined, B)`；
5. 轮询 B 的 fixture 状态，要求 marker 进入 B，A 保持不变。

### 5.2 Arm D1：exact-ID + host focus gate（拒绝）

1. 复用 Arm E 已验证的 B 前台交接；
2. 精确切到 A，注入确定性焦点夺取；
3. 调用 `system.typeText(marker, false, undefined, undefined, B)`；
4. 要求抛出 `[focus-gate-blocked]`，A/B fixture 文本均不变；全屏 dHash 变化仅作环境重绘诊断，不参与放行判定。

### 5.3 Arm D2：exact-ID + physical service identity gate（拒绝）

1. 前台保持 A；
2. 直接调用生产 `backend.typeTextResult(marker, false, false, undefined, undefined, B)`；
3. 要求返回结构化失败，`kind=invalid_state` 且 `delivery=not_sent`；
4. A/B fixture 文本均不变。

### 5.4 Arm C：title-only + unbound input（对照）

1. 通过生产 `system.switchWindowByTitle(B标题)` 切到 B，并独立验证前台身份；
2. 记录一次 `inspect` 观察，将账本与预算的全屏基线同步到标题对照臂的实际帧；
3. 再精确切到 A，注入同一焦点夺取；
4. 调用无 `expectedWindowId` 的 `system.typeText(marker, true)`；
5. 记录 marker 是否错误进入 A。该臂只操作临时 fixture，用于量化身份绑定价值。

## 6. Observation Action Ledger 与预算

只有精确 ID 的 `switch_window` 进入 Observation Action Ledger；标题对照臂不冒充合法 exact-ID 观察动作。

- setup 精确切到 A，建立可复现基线；Arm E 切到 B；Arm D1 与 Arm C 各精确切到 A 注入焦点夺取，共 4 条 `switch_window`。
- 每次精确切窗后捕获新鲜全屏 dHash，记录 `physicalDispatches / handoff / outcome / observationEvidence`。
- 标题对照臂切换后记录一次 `inspect`，只同步观察基线，不把标题切换伪装成 exact-ID `switch_window`。
- 预算记录同一动作；已验证且全屏变化的切窗应计增益。
- 输入尝试不是观察动作，不写入五元观察闭集。
- 拒绝输入前后 fixture 状态必须不变；全屏 dHash 只记录为 `frameChangedDiagnostic`，环境重绘不覆盖宿主/物理门的真实拒绝证据。
- 账本只把已观察到的帧变化归因到精确切窗或显式 `inspect`，不把被拒绝的输入记为观察动作。
- 放行输入以 fixture 文本为准；全屏 dHash 只作辅助诊断，不用于宣称任务成功。

## 7. 证据结构

最终 `probe.json` 包含：

- `status / scope / platform / nodeVersion`；
- fixture PID、窗口摘要、进程数与独立性检查；
- 四个臂的封闭结果、错误码、前后台身份摘要、全屏 dHash 与 fixture 文本摘要；
- `correctTargetDeliveries / wrongTargetDeliveries / blockedAttempts / serviceNotSent`；
- Observation Action Ledger 与 Budget 防御性快照；
- `remoteFetchAttempts / cleanup / boundary`；
- dist manifest SHA-256、dist content digest 与 canonical evidence digest。

原始 marker、窗口 ID、标题、fixture 路径与键入内容不得进入证据文件。

## 8. 验收判据

- Arm E：exact handoff verified，marker 只进入 B；
- Arm D1：宿主焦点闸拒绝，零 fixture 变化；
- Arm D2：物理服务拒绝且 `delivery=not_sent`，零 fixture 变化；
- Arm C：同一焦点夺取下，无身份绑定输入错误进入 A；
- Ledger：精确切窗记录完整，ROI/全屏域不混淆，预算增益与记录一致；
- 清理：fixture 全部退出，残留窗口 0，非 loopback 请求 0；
- 证据：dist 绑定、canonical digest、秘密安全扫描全部通过。

任何一项不满足即 FAIL，不以“帧变了”或“API 调用成功”覆盖失败。

## 9. 复现

```bash
node bench/probe-observation-input-gate.mjs
```

输出：`bench/evidence/observation-input-gate-real-probe/probe.json`。
