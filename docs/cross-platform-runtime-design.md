# Frontier Cross-Platform Runtime

## 定位

Cross-Platform Runtime 把物理执行层对 Windows、Linux、macOS 与 Android surface 的能力事实收敛为一个确定性运行时画像（runtime profile），并在派发前按画像裁决目标身份、surface 语义与平台限制。它是现有 health / capability / router 之上的规范化脊梁，不是第二套执行器，也不根据 Node 的 `process.platform` 猜测远端 Python 服务能力。

首版保持 **opt-in**：`physicalRuntimeProfile=false` 时，既有 health、feature gate、router、请求字节与错误形状不变。开启后，畸形 health 或不受支持的目标语义在发请求前失败关闭。

## 审计结论

- `HealthInfo` 已声明 host platform、screen、capabilities、switch-window method、UI funnel、screenshot transport、execution features 与 auth；Python `/v1/health` 还返回 `surfaces`、`controllers` 与 `pixel_domain`，Node 类型尚未镜像这些 additive 字段。
- surface 方言只有 `host:<index>` 与 `android:<serial>`；原生窗口身份只有 `win32:<id>`、`x11:<id>`、`macos:<id>`。
- `switch_window_method` 是 health 声明事实；`native | hotkey_only | unavailable` 不能被操作系统名称替代。
- `expected_window_id` 的输入守卫目前只支持 Windows host 输入；`x11:` / `macos:` 可用于精确切窗，不代表 pointer/hotkey/text 输入守卫已经跨平台。
- Android 不支持 pointer modifiers、expected geometry、expected window identity、UIA value verification 或 hover-without-press；显式 surface UI tree 目前是 Windows host + tree source。
- `capabilities` 是能力位图，不是控制器存在性清单；`ALL_CAPS` 不得被解释为“所有平台语义可用”。
- 根 `physicalBackend` 与 D-7 `D7PhysicalHostPort` 都可 lazy 创建 adapter；运行时画像必须在 adapter 内收敛，不能绕过 lazy lifecycle 或提前 spawn Python。

## 类型契约

```ts
type RuntimePlatform = 'win32' | 'linux' | 'darwin';
type NativeWindowFamily = 'win32' | 'x11' | 'macos';

interface RuntimeProfile {
  platform: RuntimePlatform;
  windowFamily: NativeWindowFamily;
  screen: { width: number; height: number } | null;
  capabilities: Capability[];
  features: Partial<Record<PhysicalExecutionFeature, true>>;
  switchWindowMethod: 'native' | 'hotkey_only' | 'unavailable';
  screenshotTransport: 'shm' | 'mmap-file' | 'base64';
  uiFunnel: {
    l1Tree: boolean;
    l2Ocr: boolean;
    l3Vlm: string;
    l3Arbitration: boolean;
  };
  surfaces: {
    host: number[];
    android: string[];
    androidProbed: boolean;
    inventoryKnown: boolean;
  };
  pixelDomain: 'physical' | 'logical' | 'unknown';
  auth: {
    pidAttestation: boolean;
    capabilityToken: boolean;
    attestationMode: string | null;
  };
  valid: boolean;
  issues: RuntimeProfileIssue[];
}
```

画像只保留枚举、有限数字、规范 ID 与 sanitized 状态；不保留 health 中的自由文本、proof、密钥或设备秘密。所有数组有界，`snapshot()` 返回防御性拷贝。

## 规范化律

1. `platform` 必须属于 `win32 | linux | darwin`；Windows→`win32`、Linux→`x11`、macOS→`macos` 窗口族。
2. `capabilities` 仅接受 `ALL_CAPS` 已知位，去重并排序；未知位记录 issue，不授权新语义。
3. `execution_features` 只有显式 `true` 才进入 features；缺席、false 或非布尔值均视为未声明。
4. `screen` 仅接受有限正数；坏值变为 `null`，不阻断与服务能力无关的只读或基础动作。
5. `surfaces.host` 仅接受规范 `host:<non-negative integer>`；`surfaces.android` 仅接受非空 serial。清单未知与“已探测但为空”必须区分。
6. `pixel_domain` 只映射 `physical | logical | unknown`；不推断 DPI 转换，也不把 normalized 坐标误当像素。
7. 关键字段畸形使 `valid=false`；opt-in 派发面拒绝动作，但 health 本身仍可返回原始 Result。
8. 同一 health 输入产生同一画像与 issue 顺序；更新是替换而非累积。

## 派发裁决

核心提供纯函数 `evaluateRuntimeEndpoint(profile, path, body)`，在 adapter 的通用 POST 派发前执行：

- 显式 surface 必须是规范 ID；`surface_routing` 必须为 true。
- host surface 索引在已知非空清单中必须存在；Android 在 `controllers` 明确缺席时拒绝，已探测清单中必须存在，未探测时允许服务端作最终设备裁决。
- `expected_window_id` 必须是 `win32:`、Windows host、且 `expected_window_identity=true`。
- 精确 `window_id` 切窗必须与画像窗口族一致，且 switch-window method 为 `native`。
- UI tree 的 `window_id` 仅 Windows；显式 surface tree 仅 Windows host 且 `source=tree`；Android 无 tree source。
- Android pointer 拒绝 modifiers / expected geometry / expected window identity；Android text 拒绝 UIA value verification；Android 拒绝 hover。
- `/action` 原子端点按 `verb + params` 复用同一裁决，顶层 expected geometry / window identity 也纳入。
- 未知端点保持旧行为；首版不把画像扩展成未经 health 声明的能力猜测。

## 接入策略

1. 新增纯核 `src/physicalExecution/runtimeProfile.ts`：规范化、有界 machine、endpoint 裁决、防御性快照。
2. `PhysicalExecutionConfig.runtimeProfile?: boolean` 缺省 false；adapter 在成功 health 后更新画像，通用 POST 在 opt-in 时 lazy ensure profile 并裁决。
3. `PhysicalExecutionAdapter` 增加可选 `runtimeProfile?()` 观察面；旧 fake adapter 无需实现。
4. 根配置增加 `physicalRuntimeProfile=false`，由 `physicalBackend` 的部署配置面传入 lazy adapter；D-7 调用方可经 `physicalService.adapter.runtimeProfile=true` 显式开启。
5. 不改变 `host:<i>`、`android:<serial>`、`win32:`、`x11:`、`macos:` 方言，不改变默认请求字节。
6. 后续可把画像注入 autonomy surface selection；首版安全边界统一落在 adapter，因而 router、physicalBackend 与 D-7 真身同时受益。

## 核心不变量

- **Default parity**：开关关时零画像写入、零额外 health、零派发裁决。
- **Health is truth**：能力来自服务声明，不来自宿主 OS 或版本号猜测。
- **Fail closed**：opt-in 时坏画像、身份跨族、Android 不支持语义均在请求前拒绝。
- **Bounded**：surface 清单、issue、字符串与快照有上限；FIFO/去重确定性。
- **Defensive**：外部无法篡改内部画像；reset 清空状态。
- **No secret retention**：不存 health proof、token、密钥、serial 以外的自由文本或异常原文。
- **Lazy lifecycle**：构造 adapter 不 spawn Python；首次动作才按需探活。

## 验收

- 核心测试覆盖 Windows/Linux/macOS/Android 画像、未知 capability、畸形 feature/screen/surface、窗口族、Android 禁令、原子端点、有界性与防御性拷贝。
- 集成测试覆盖默认关 parity、opt-in lazy health、派发前拒绝、health 更新/reset、D-7 adapter 配置透传。
- 全量门禁：typecheck、build、source/dist smoke、traversal、wiring、cycle、genesis、完整 Node 套件与 `git diff --check`。
