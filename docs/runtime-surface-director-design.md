# Runtime Surface Director Design

## 定位

Runtime Surface Director 是自主环的 **surface 选择与同源校验层**。它把 Cross-Platform Runtime 的 `/v1/health` 画像变为一个确定性的、运行期固定的 `host:<i>` 或 `android:<serial>` 目标，并保证感知、几何、物理派发、新鲜度取证、世界探针、证据与终局复核消费同一 surface。

本设计是 opt-in 第一版：`autonomySurfaceDirector=false` 缺省关闭。关闭时不铸造 director、不增加 health 请求、不改变 capture/execute 调用形状，也不把已有窗口身份改写成 surface 身份。

## 已确认的现状

- 手工工具层已经支持显式 `surface`：`clickMouseSurface`、`dragMouseSurface`、`typeText`、`scroll`、`pressHotkey` 与 `CaptureOptions.surface` 均已存在。
- `captureCleanPng(region?)` 尚未暴露 surface；`captureProcessed({ surface })` 已能把 `host:<i>` / `android:<serial>` 透传到 `/take_screenshot`。
- 自主环 `createPerceive` / `createExecute` 的 capture 仍是零参数主机路径；click/type/scroll/hotkey/drag 仍走全局 `system` 调用。
- `preDispatchFrameHash`、`safeSample`、`dispatchFreshnessFailure` 与默认 UIA 探针都是主机/全屏语义。
- `targetWindowId` / `activeTargetWindowId` 是原生窗口身份，不是 display/surface 身份；二者不能静默互相替代。
- `RuntimeProfile` 已规范化平台、窗口族、surface 清单、Android controller、pixel domain、UI funnel 和执行特性，但自主环尚未消费它。

## 目标与不变量

1. **单一固定 surface**：一个 autonomy stack/run 只选择一个 surface。感知后不得静默切到另一 surface 执行旧坐标。
2. **health 是事实源**：只根据显式 profile 声明选择；不读宿主 `process.platform`，不按版本字符串猜测能力。
3. **显式优先**：宿主配置的 `autonomySurface` 或可信注入的 director 决定目标；策略动作不能自行切换 surface。
4. **Android 必须显式**：自动选择只选 host。Android 只有宿主显式指定 `android:<serial>` 才允许，且要求 controller、inventory 与 serial 均被 health 证明。
5. **窗口与 surface 分离**：`targetWindowId` 只参与 Windows 宿主焦点/窗口族校验；Android 与窗口身份互斥。多 host surface 且只有窗口身份时，不猜测窗口所在显示器。
6. **同源取证**：capture、surface size、click/drag/type/scroll/hotkey、meta-only sample、新鲜度指纹、证据 subject 与终局复核请求必须带同一 surface。
7. **Fail closed**：profile 坏、surface 未声明、controller 缺席、inventory 未知、surface 中途消失或动作携带不同 surface 时，拒绝派发并返回诚实 error/no_effect。
8. **安全门不绕过**：director 只做目标选择与身份校验，不替代 Action Spine、审批、宪法、黑名单、新鲜度、输入保持或 verifier。
9. **Default parity**：关闭时全部新分支缺席，旧调用逐字节保持。

## 选择策略

### 输入

- `configuredSurface?: string`：宿主配置的可信目标。
- `requestedSurface?: unknown`：动作载荷中的 surface，只用于“必须与已固定 surface 一致”的校验，不能触发中途切换。
- `windowId?: string | null`：原生目标窗口身份。
- `profile: RuntimeProfile | null`：当前 health 规范化画像。

### 确定性顺序

1. profile 缺席或 `valid=false` → `profile-unavailable` / `invalid-profile`。
2. `features.surface_routing !== true` → `surface-routing-unavailable`。
3. 若 `configuredSurface` 非空，解析并严格校验它；这是唯一可自动固定 Android 的路径。
4. 否则若 `requestedSurface` 非空，只允许它等于即将选择/已固定的 surface；不把它当自动选择源。
5. 否则自动选择 host：
   - `host:0` 已声明 → `host:0`；
   - 否则恰好一个 host → 该 host；
   - 否则 `surface-selection-required`。
6. 从未自动选择 Android。

### 严格校验

- host：`inventoryKnown=true` 且 index 必须在 `profile.surfaces.host` 中。
- android：`androidController='present'`、`inventoryKnown=true`、`androidProbed=true` 且 serial 必须在 `profile.surfaces.android` 中。
- `windowId` 与 android surface → `window-surface-conflict`。
- `windowId` 必须是 canonical native ID，且前缀匹配 `profile.windowFamily`。
- 多 host surface 且只给 `windowId`、未给显式 surface → `surface-selection-required`，因为窗口身份无法证明所在显示器。

## 组件

### 纯核 `src/autonomy/surfaceDirector.ts`

- `selectRuntimeSurface(profile, options)`：无副作用、确定性选择。
- `RuntimeSurfaceDirector`：持有 profile supplier、configured surface、已固定 surface 与防御式快照。
- `SurfaceDirectorPort`：
  - `resolve(request?) => Promise<SurfaceDecision> | SurfaceDecision`
  - `current() => string | null`
  - `snapshot() => RuntimeProfile | null`
  - `reset() => void`
- `SurfaceDecision` 成功时返回 canonical surface 与选择原因；失败时返回稳定 issue code。
- director 首次 `resolve` 才读取 profile；构造期零探活。后续 resolve 用新 profile 重验已固定 surface；surface 消失即 fail closed。
- 所有快照防御式复制；不持有 token/key/proof/自由文本。

### Backend profile 端口

在 `src/physicalBackend.ts` 增加：

- `ensureRuntimeProfile()`：director resolve 时按需确保后端并取 fresh health，更新 `state.health` 并返回规范化 profile；构造期不调用。

默认关闭时自主环不调用这两个端口。

### 配置

- `autonomySurfaceDirector: boolean = false`
- `autonomySurface: string = ''`

`autonomySurface` 只在 director 开启时消费；非法值不阻止插件启动，但首次 director resolve 诚实失败。

### RuntimeDeps 增量

- `surfaceDirector?: SurfaceDirectorPort`
- `capture?: (surface?: string) => Promise<Buffer>`：旧零参数函数仍兼容。
- `dragSurface?: (start, end, surface, modifiers?, dispatchGuard?) => Promise<{ ok: boolean; error?: string }>`
- `RuntimeHotkeyDispatcher` 增加可选第三参数 `surface`；旧实现忽略额外参数。
- `ExecWorldProbe.sampleFrame` 增加可选 `surface`；桥接层透传到 `takeScreenshot`。
- `FinalStateObservationRequest` 增加可选 `surface`；旧 observer 忽略额外字段。

## 自主环接线

### 感知

`createPerceive` 在 capture 前 resolve director：

- 无 director → `capture()`，旧路径不变。
- 有 director → `capture(surface)`，后续 OCR/UIA/VLM 都消费这张同 surface 帧。
- Android 或非 `host:0` 时禁用主机全局 UIA/focus/hitTest 旁路，避免把全屏结构证据混入 surface-local 坐标。

### 执行

`createExecute` 维护本动作的 `activeSurface`：

- `captureCurrent()`、`actionSize()`、click/type/scroll/hotkey/drag helper 统一 resolve/复用同一 surface。
- click 使用 `system.clickMouseSurface(nx, ny, ..., surface)`；drag 使用 surface-local normalized 端口。
- type/scroll/hotkey 把 surface 传到既有系统通道。
- `safeSample({ surface })`、`dispatchFreshnessFailure(surfaceSize)` 与默认 `preDispatchFrameHash` 都消费同一 surface。
- 动作载荷若带不同 surface → 派发前拒绝，不能把旧快照坐标送到新 surface。
- Android 关闭 UIA value verification、hover/hitTest/cursor 与 F2 UIA 焦点复核；无显式目标的历史 type 仍可写入当前 Android 焦点，但不得宣称 UIA 值核验。

### 证据与终局

- director 在场时 `evidenceSurface` 优先返回固定 surface；缺席时保留旧窗口身份语义。
- observation/action/final-state 证据使用同一 surface subject。
- 终局 observer 请求带 `surface`；第一版不要求旧 observer 使用它，但新增 observer 可据此做同 surface 独立观察。

## 失败语义

- 感知 resolve 失败 → 感知异常，闭环记录 error。
- 执行 resolve 失败 → 在物理派发前返回 error，`physicalDispatches=0`。
- 已固定 surface 在新 profile 中消失 → fail closed，不回退主屏。
- 动作 surface 与固定 surface 不一致 → 拒绝该动作。
- director/profile 端口抛错 → 诚实 error，不猜测、不回退。
- 关闭 director 时以上逻辑全部缺席。

## 测试计划

### 纯核

- host 自动选择 `host:0`、单 host、显式 host/android。
- 坏 profile、缺 feature、未声明 surface、Android controller/inventory 缺席。
- 窗口族校验、多 host + 窗口身份不猜测、Android/窗口冲突。
- surface 固定、中途消失、请求不同 surface、防御式快照。

### 集成

- 默认关：无 director、无额外 health、capture 零参数、原对象无新增键。
- 显式注入优先；配置目标进入 director。
- host 与 Android capture/execute/freshness/probe/evidence 同 surface。
- Android 不调用主机 UIA/hover/value verification。
- 跨 surface 动作拒绝且零物理派发。
- 既有 Action Spine、tools.surfaceActions、runtime-profile、autonomy 套件不回归。

### 验证边界

第一版只证明离线纯核、mock adapter 与既有 Windows 执行链集成。它不证明真实 Linux/macOS/Android GUI E2E，也不证明广泛任务成功率提升。
