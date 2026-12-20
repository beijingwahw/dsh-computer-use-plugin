# Cross-Platform Evidence and Window-to-Surface Design

## 定位

本设计把“跨平台”从离线画像与 mock 集成推进到可证伪的真机证据，并补上 Runtime Surface Director 缺失的最后一块身份拼图：**原生窗口到底属于哪一块 host surface**。

第一版已实现 Windows 的窗口几何/显示器映射与真实 Notepad 探针；Linux/macOS/Android 在没有真实 GUI 环境时保持诚实缺席，不用合成屏或 mock 冒充真机 E2E。

## 已确认的证据矩阵

跨平台 runner 已新增到 `.github/workflows/real-app-platforms.yml`。它把 Linux 的 Xvfb/xdotool/真实编辑器路径和 macOS hosted 图形路径接入同一报告协议，并在三个宿主都真实通过后由 `merge_cross_platform_real_apps_reports.mjs` 生成 `multi` 合并证据。当前已在 Windows 和 Linux 私有 X11 会话执行，详情见[跨平台应用验证](cross-platform-real-app-probe.md)。

Windows 真实探针已连续 3/3 pass：唯一临时 Notepad 窗口经生产 `list_windows`/`active_window` 得到 `win32:<HWND>`、`614×480` 矩形与 `host:0`，`/displays` 为 `2560×1600` physical，生产同 surface 捕获输出 `2560×1600` PNG。该结果只证明本机单显示器 Windows GUI 链路。

| 平台 | 当前可用证据 | 不能声称 |
| --- | --- | --- |
| Windows | 本机真实 GUI；单显示器 `2560×1600`、`pixel_domain=physical`；既有真实 Explorer 点击/复制/移动/拖拽/重命名闭环 | 多显示器窗口映射、广泛任务泛化、同业最优 |
| Linux | Debian 12 容器中 Gedit 双窗输入、拒绝、保存回读和 Chromium 长程恢复已通过 | Wayland、实体多屏、通用 Linux 输入驱动 |
| macOS | TextEdit 脚本和回执检查已实现，原生运行待验证 | 真实 macOS GUI、AX 几何或输入 E2E |
| Android | adb 不在 PATH、无就绪设备；已有注入桩与 skip 通道 | 真 adb/scrcpy、真触控、真设备帧/输入 E2E |

现有 `scripts/realverify/` 有 9 个探针，覆盖 UVC、HID、Android、音频、VLM、Linux 内核面、comtypes、SoM 与标定数据；没有 Windows 窗口→surface 探针，也没有 macOS GUI 探针。现有 CI Linux E2E 使用 `DSH_PHYSICAL_TEST_SCREEN=1`，因此是服务协议真跑，不是真实 GUI。

## 窗口身份现状

- `/windows` 返回 `window_id/title/process_*`，没有窗口矩形或 surface。
- `/active_window` 返回 `window_id/title/process_*`，Windows 另有 owner/modal，没有 surface。
- `/displays` 在 Windows 使用 `EnumDisplayMonitors`，顺序即 `host:<i>` 的索引来源；非 Windows 诚实降级单主屏。
- `Runtime Surface Director` 目前只能自动选 `host:0` 或单 host；多 host + `targetWindowId` 时拒绝猜测。
- 窗口矩形是物理像素、全虚拟桌面坐标；surface-local 截图/点击使用该 surface 矩形内的归一化坐标。二者必须显式转换，不能混用。

## 目标契约

### 1. 窗口几何与 surface 的加法字段

`WindowInfo` 与 `ActiveWindowResult` 增加可选字段：

```ts
rect?: { x: number; y: number; width: number; height: number };
surface?: string; // canonical host:<i>
```

约束：

- 只有真实 Win32 读取成功才出现；失败/非 Windows 时键缺席，不伪造。
- `rect` 是 `GetWindowRect` 的物理像素虚拟桌面矩形。
- `surface` 由 `MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST)` 得到 HMONITOR，再映射到 `/displays` 的同一枚举顺序。
- 映射必须使用与 `/displays` 相同的详细枚举函数；不得按矩形相交猜显示器，因为跨屏/包围/负坐标窗口会歧义。
- 窗口几何/surface 是可变观察值，不进入现有窗口身份 fingerprint；身份仍由 window id、标题与进程事实组成。
- 每个窗口 best-effort；单窗口读取失败不拖垮整个 inventory。

### 2. Windows 单一枚举事实源

在 `screen.py`：

- 新增 `_enum_monitors_win32_detailed()`：返回 `{hmonitor, name, x, y, width, height, primary}`，顺序与公开 `/displays` 完全一致。
- `_enum_monitors_win32()` 继续返回原公开形状，内部委托 detailed 并剥离 `hmonitor`。
- 新增 `window_geometry_win32(hwnd)`：校验 HWND，读取 `GetWindowRect` 与 `MonitorFromWindow`，在 detailed 清单中按 handle 精确匹配，返回 `{rect, surface}`；任何缺席返回 `None`。
- 所有调用继续走既有有界线程池/DPI 感知契约。

### 3. Node/Runtime Surface Director 消费

- `system.getForegroundWindowIdentity()` 透传可选 `surface`。
- `RuntimeDeps.surfaceHint?: () => string | null | Promise<string | null>` 提供宿主可信的当前窗口 surface 提示。
- `SurfaceSelectionRequest` 增加 `surfaceHint?: unknown`；选择顺序变为：
  1. 显式配置 surface；
  2. 已固定 surface；
  3. 已声明且合法的 host surface hint；
  4. `host:0`；
  5. 单 host。
- Android 仍只能由显式配置授权；hint 不接受 Android。
- hint 畸形、未声明或与 profile 冲突时 fail-closed，不回退主屏。
- `buildAutonomyStack` 仅在 `targetWindowId` 非空时注入 `surfaceHint`，读取真实前台身份；无 targetWindowId 时不增加窗口读取。

## 真实 Windows 探针

新增 `scripts/realverify/probe-dg-window-surface.py`，作为已闭 D-G59 窗口 inventory 的残余真机证据，不改变未闭债集合：

1. 非 Windows 或 `--force-absent` → `absent`。
2. 在唯一临时目录创建临时文本文件，启动一个新的 Notepad 进程。
3. 轮询生产 `WindowManager.list_windows()`，按精确 PID 找到新窗口，避免命中用户已有 Notepad。
4. 激活该精确窗口，调用生产 `active_window()`，要求 `window_id/rect/surface` 全部在场。
5. 调用生产 `list_displays()`，验证：
   - `surface` 是 canonical `host:<i>`；
   - index 在 displays 清单内；
   - 窗口中心落在该显示器矩形内；
   - 窗口矩形与显示器矩形有正面积交集；
   - `pixel_domain=physical`。
6. 用生产 `ScreenCapture.capture(surface=...)` 抓取该 surface，验证输出尺寸等于显示器物理尺寸，并落证据 PNG。
7. 清理只关闭本次精确 HWND/进程与临时目录，绝不杀死其他 `notepad.exe`。
8. 输出 `REALVERIFY` 单行 JSON：pass/fail/absent/degraded。

判定：

- `pass`：窗口身份、矩形、surface、显示器包含关系与同 surface 捕获全部成立。
- `degraded`：窗口映射成立但捕获降级/证据未满。
- `fail`：生产路径返回矛盾几何、错 surface 或错尺寸。
- `absent`：平台/GUI/Notepad 前置缺席。

## 平台扩展边界

### Linux

- 常规 CI 仍只证明服务协议与合成截图。手动 `real-app-platforms` workflow 才会启动隔离 Xvfb 并运行真实应用输入门禁。
- 真 X11 证据需要 Xvfb 或实体 X11 + `xdotool`/wmctrl；Wayland 需要独立 portal/pipeWire 输入通道。
- 当前可复验的是 Gedit 私有 X11 会话，详见[实测结果](computer-use-audit-2026-12-20.md)。

### macOS

- 手动工作流使用 `macos-15`，TextEdit 需要登录桌面与自动化权限。
- 窗口几何应来自 AX API，surface 来自 `NSScreen` 与 display ID 的显式映射；不得按标题或进程猜。
- 已实现原生脚本，尚无实际 Mac 回执。

### Android

- 需要 adb 就绪设备与 scrcpy；触控/输入必须显式同意，默认只读。
- 设备 serial 是 surface 身份，不与 host display 混用。
- 无设备时保持 `absent`，不把注入桩当 E2E。

## 验收标准

- Windows 详细枚举与公开 `/displays` 顺序一致，单测覆盖负坐标/跨屏/handle 不匹配。
- `list_windows` / `active_window` 只在真实读取成功时输出 `rect/surface`。
- Runtime Surface Director 可用可信窗口 hint 在多 host 画像中选择正确 surface；hint 冲突 fail-closed。
- 真实 Notepad 探针连续 3 次 pass，证据包含窗口 ID、矩形、surface、display 几何、捕获尺寸与 PNG 摘要。
- Linux/macOS/Android 矩阵如实标记证据等级，不把 synthetic/mock 写成 real GUI E2E。
- 完整 Node/Python 单测、typecheck、build、smoke、遍历、wiring、cycle、genesis 与 diff 闸通过。

## 不做的事

- 不根据窗口标题、进程名或矩形相交猜测显示器。
- 不把非 Windows 单主屏降级当成多屏事实。
- 不修改窗口身份 fingerprint 的既有语义。
- 不默认开启新探活或新 director 行为。
- 不宣称本设计完成“世界上最好的 computer use”；它只关闭一个可验证的跨平台身份缺口。

## 完整链路合并门禁

`merge_cross_platform_real_apps_reports.mjs` 的正式 CI 入口要求每个宿主同时提供真实应用输入报告、taint WAL 跨重启报告和长程恢复报告。任一宿主缺少恢复证据、状态不是 PASS 或 digest 无效，合并都会拒绝。只有三宿主的输入门禁与两类恢复链全部通过，才生成 `multi` 完整链路报告。

本轮保留 Windows 和 Linux 的独立报告。macOS 实机验证与同批三宿主工作流尚未完成。
