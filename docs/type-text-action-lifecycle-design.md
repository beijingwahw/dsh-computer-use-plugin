# type_text Action Lifecycle Migration Design

## 定位

`click_element` 已接入 Full Action Spine Lifecycle。本设计定义 `type_text` 的下一通道迁移：保留敏感输入闸、焦点守卫、surface 方言、原子/旧路验证、选区消费、UIA/OCR 语义核验、已证事实与输出锚点，同时把物理写边界、验证异常与生命周期审计收敛到同一 runner。

第一版已实现并保持 opt-in：`actionSpineLifecycle=false` 时旧路径逐字节不变；开启后 legacy/surface 与原子髓鞘路径均接入显式物理边界回调，原子端点不支持时不会误记已派发。

## 现状与约束

- 敏感输入/超长闸在生命周期前执行，拒绝形状必须保持 `[Error]` 或 `ACTION_REQUIRED` 旧方言。
- `typeFocusGuard` 只在 host surface 生效，Android 不继承 Windows 窗口身份。
- 焦点锚阶梯：UIA 焦点矩形 > click-tracked > window-center pseudo > mouse position；显式 surface 不借用主机焦点锚。
- 原子 `actWithEvidence('type_text')` 把 before、物理键入、判稳、after 与 UIA value receipt 一次往返完成；旧路先 `captureBefore`，再 `system.typeText`，再 `settleAndVerify`。
- `system.typeText` 的 dispatchGuard 是最终焦点/窗口守卫；物理写点在其返回后。
- `actWithEvidence` 已增加可选 `onDispatchBoundary`，在 type_text 所有预检与 expected-window 校验通过后、`backend.atomicAction` 前恰好调用一次。
- 验证后还有选区一次性消费、quantum/limbic/actionDynamics 记账、OCR snippet 脱敏、verifiedFacts 写入与 toolOk 锚点；这些必须保持在生命周期结算后或验证回调内，不能丢失。

## 目标生命周期

### prepare

- 消费可逆性分道注记（`enforceEscrow:false` 保持不变，不引入审批令牌面）。
- 解析焦点锚与 surface；显式 surface 禁止 UIA/鼠标/窗口中心伪锚。
- 读取选区验证状态，但只在真实派发后消费。
- 生成 actionKey 与 prior/foresight；原子路径的 before 由原子端点返回，旧路 before 在 dispatch 前、边界标记前采集。

### dispatch

- 原子路径调用 `actWithEvidence`，新增可选 `onDispatchBoundary`：所有预检与 expected-window 校验通过后、`backend.atomicAction` 前恰好调用一次。
- 原子端点返回 null（能力/预算不支持）时，视为零派发，回退旧路并重新采集 before；不得保留 boundary。
- 旧路在最终 `system.typeText` dispatchGuard 返回后调用 `markDispatched()`，再执行物理键入。
- Android 不传 expectedWindowId、不请求 UIA value verification。

### verify

- 原子 effect 或旧路 `settleAndVerify` 产生像素证据。
- UIA value match 与 OCR semanticConfirm 合并为 `semanticLanded`；语义命中可推翻像素 noop。
- verify 抛错收敛 `{verified:null, available:false}`，不抛出、不悬账。
- type_text 非危险动作 settlement 为 `not-applicable`，但 lifecycle 仍记录 verify/settle/finish 相位。

### finish 后处理

- 仅在 boundaryCrossed 后消费选区。
- 保留 quantum、limbic、actionDynamics、failureMemory、verifiedFacts 与旧 toolOk 锚点。
- 失败仍返回旧 `{status:'FAILED', error, next_step}` 形状；lifecycle 不新增顶层字段。

## 审计与秘密

- trace 只记录 actionKey、surface、windowId、phase/verdict/reason code。
- 不记录 typed text、OCR snippet、UIA value、token 或密钥。
- `typed_content` 与 OCR snippet 继续走既有风险词脱敏器。

## 验收

- 默认关：现有 type_text 全部测试逐字节通过。
- 开启后 legacy/surface/atomic 三路径均只派发一次，边界标记准确。
- 原子端点不支持 → fallback 前零边界、零重复键入。
- verify 异常不抛出、不跳过选区/记账的诚实降级。
- Android 不借用主机 UIA/窗口身份/value verification。
- 敏感输入、超长、焦点守卫、选区消费、脱敏、verifiedFacts 与输出键序不回归。
- 完整 Node/Python、typecheck、build、smoke、遍历、wiring、cycle、genesis、diff 闸通过。

## 边界

第一版不把 type_text 变成审批动作，不自动铸造 escrow，不改变敏感输入法。原子路径需要 `actWithEvidence` 增加显式边界回调；该回调只服务生命周期审计，不改变原子请求字节或验证语义。
