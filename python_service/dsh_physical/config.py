"""配置加载 —— 环境变量 + 显式参数的双源合并。

铁律对齐：
  - 加载层（``configure``/``__init__``）throw 合法（异常诚实第一条）
  - 运行层绝不抛错（异常诚实第二条）
  - 魔法数字一律不落代码常量（config-driven 铁律，对齐 D-6 PipelineConfig 哲学）
  - ΠΑΝ-94 统一方言：数值域违反一律 **raise 拒绝**，全文件不再有静默 clamp
    （旧实现「注释宣称拒绝 / 代码实际 clamp / 注释宣称拒绝 / 代码实际放行」
    三种失真并存 —— 配置面不许撒谎：clamp 会把用户的 typo 静默变成另一个
    能用的值，拒绝才可诊断）。例外：scrcpyStream/uvc 的自治 env 加载器
    维持其自声明（且自测钉死）的 clamp 方言，不在本文件辖内。
"""
from __future__ import annotations

import math
import os
import sys
from dataclasses import dataclass, field
from pathlib import Path
from typing import Literal


@dataclass(frozen=True)
class ServerConfig:
    """服务监听配置 —— UDS 优先，TCP 降级。"""

    transport: Literal["uds", "tcp"] = "uds"
    uds_path: str = "/var/run/dsh-physical.sock"
    tcp_host: str = "127.0.0.1"
    tcp_port: int = 8421
    # 绑定 0.0.0.0 = 安全自杀（铁律：绝不开放外部网络）
    allow_external: bool = False
    # lifespan 关停总预算；Node 宽限窗需同时覆盖 HTTP drain 与本预算。
    shutdown_timeout_s: float = 3.0


@dataclass(frozen=True)
class AuthConfig:
    """三层纵深认证配置。

    - ``enable_pid_attestation``：Linux 可做 /proc 白名单校验，Win/Mac 无此层
      （J 纪元修正：dataclass 缺省与 env 加载缺省对齐为 ``platform=='linux'``，
      旧实现两处不一致）
    - ``token_ttl_seconds``：Cap Token 生命周期（60s 缺省）
    - ``key_path``：HMAC 密钥落盘路径，权限 0600
    """

    enable_pid_attestation: bool = sys.platform == "linux"
    token_ttl_seconds: int = 60
    key_path: str = str(Path.home() / ".dsh" / "physical.key")
    allow_no_token_endpoints: frozenset[str] = frozenset({"/v1/health"})
    # Service-level dispatch fencing is enabled by default. Set the migration
    # switch to false only for a deliberately legacy direct host.
    dispatch_fencing: bool = True


@dataclass(frozen=True)
class ScreenshotConfig:
    """截图传输：shm 优先 → mmap 文件 → base64 兜底。"""

    transport: Literal["shm", "mmap-file", "base64"] = "shm"
    shm_prefix: str = "dsh-shot-"
    mmap_dir: str = str(Path.home() / ".dsh" / "shots")
    jpeg_quality: int = 85  # 0-100，仅 jpeg 生效
    # ΑΩ-R26：mmap-file 磁盘配额（MB）。仅约束 mmap-file 传输（POSIX shm 无磁盘
    # 占用）；0 = 关闭配额。注册新 handle 时检查 + 定期盘点，超过则兜底回收。
    mmap_quota_mb: int = 512
    # ΝΩ-51：捕获后端 —— gdi（缺省，兼容铁律：默认路径行为零变化）| dxgi
    # （Desktop Duplication，ctypes 零新依赖；缺席/失败由 screen.py 诚实降级
    # gdi 并 note 申报）。dxgi_acquire_timeout_ms：AcquireNextFrame 首参，
    # 0 = 不等待（静屏复用上一帧 —— 对截图语义即当前屏幕），首抓自带兜底
    # 重试（见 dxgi_capture.py grab）。
    backend: Literal["gdi", "dxgi"] = "gdi"
    dxgi_acquire_timeout_ms: int = 0
    # 缓存帧只读计算（hash/stats/rowmeans/diff）的硬等待预算。
    frame_timeout_s: float = 2.0
    # 截图捕获全管线（抓帧→指纹→合成→编码→存储）共享硬等待预算。
    capture_timeout_s: float = 10.0
    # 显示器枚举与屏幕尺寸读取的硬等待预算。
    display_timeout_s: float = 2.0
    # DXGI 会话关闭的硬等待预算；关停请求先建立屏障，再有界等待 native grab 锁。
    close_timeout_s: float = 2.0


@dataclass(frozen=True)
class ActionConfig:
    """物理动作参数。"""

    step_timeout_ms: int = 10_000         # 单步墙钟上限（对齐 D-7 attemptTimeoutMs）
    mouse_move_duration_ms: int = 300     # pyautogui 平滑移动时长
    pause_after_action_ms: int = 50       # 动作后 settle 时间
    # 焦点/光标等主机输入只读探针的硬等待预算（含排队与运行）。
    input_read_timeout_s: float = 2.0


@dataclass(frozen=True)
class FunnelConfig:
    """UI 树读取漏斗配置（L1+L2+L3 反双盲仲裁）。"""

    arbitration_enabled: bool = True   # L1/L2 一致时不调 L3
    l1_backend: Literal["auto", "quartz", "uiautomation", "xlib", "disabled"] = "auto"
    l2_backend: Literal["rapidocr", "windows-ocr", "disabled"] = "rapidocr"
    l3_backend: Literal["local-llama", "remote-doubao", "remote-openai", "stub", "disabled"] = "stub"
    l3_model_path: str = ""             # 本地 VLM 模型路径
    l3_remote_endpoint: str = ""         # 远程 VLM endpoint
    l3_remote_api_key_env: str = "DSH_VLM_API_KEY"  # 密钥从环境变量读
    l3_model: str = ""                  # 0.9.0（感-1）：remote-openai 的 model id
    l3_max_attempts: int = 2            # 0.9.0（感-1）：失败预算（解析/HTTP 各算一次）
    ocr_languages: list[str] = field(default_factory=lambda: ["en", "ch"])
    # 感知只读调用硬预算：覆盖排队与运行等待；超时后原生只读线程可能迟到结束，
    # 调用方诚实降级且绝不重放。非法域在加载层拒绝，不静默钳位。
    ocr_timeout_s: float = 10.0
    local_vlm_timeout_s: float = 60.0
    alignment_timeout_s: float = 2.0
    remote_vlm_timeout_s: float = 12.0


@dataclass(frozen=True)
class WindowConfig:
    """窗口管理三栈：原生 → hotkey → unavailable。"""

    backend: Literal["auto", "osascript", "pygetwindow", "wmctrl", "hotkey-only", "disabled"] = "auto"
    # R31:原生切窗子进程共享硬等待预算；超时/取消杀进程并 drain，绝不重放。
    command_timeout_s: float = 10.0


@dataclass(frozen=True)
class AndroidConfig:
    """W4-5 L1 移动 Surface —— scrcpy/ADB 设备入列虚拟显示器。

    真机缺席的诚实降级全部由本配置驱动：``enabled=False`` 时控制器不
    发任何子进程调用，``/v1/devices`` 返回空清单 + ``degraded`` 标记。
    帧源降级链：scrcpy（≥ ``scrcpy_min_version``，``--screenshot`` 经设备
    编码器取帧，带宽受 ``scrcpy_max_frame_size`` 约束）→ 缺席/失败降级
    ``adb exec-out screencap`` 单帧。
    """

    enabled: bool = True
    adb_path: str = "adb"
    scrcpy_path: str = "scrcpy"
    command_timeout_ms: int = 15_000        # 单条 adb/scrcpy 子进程墙钟上限
    scrcpy_min_version: str = "2.0.0"       # --screenshot 自 v2.0 起可用
    scrcpy_max_frame_size: int = 1280       # scrcpy --max-size（带宽门控的第一道）
    long_press_threshold_ms: int = 600      # 按 ≥ 此时长 = 长按（Android 惯例）
    long_press_min_px: int = 8              # 位移低于此像素视为原地（长按候选）
    swipe_duration_ms: int = 300            # drag/swipe 缺省时长
    scroll_px_per_tick: int = 120           # host 滚轮 1 tick 的设备像素换算
    clear_first_backspaces: int = 64        # clear_first 的退格近似（设备无 Ctrl+A）
    resolution_cache_s: float = 30.0        # wm size 结果缓存 TTL
    # StreamHub/AndroidController 关停总预算；超时后迟到清理继续，不拖住 lifespan。
    close_timeout_s: float = 3.0


@dataclass(frozen=True)
class ExecutorConfig:
    """ΑΩ-R25 专属执行器隔离 —— 按控制器分池的有界 worker 池容量与队列上界。

    取值论证（完整版见 executors.py 模块头注）：
      - ``input_workers=2``：物理动作被 ``_io_lock`` 串行化，第 2 worker 只为
        探针/尺寸读取不排在长 typewrite 后；更多 = 乱序注入风险。
      - ``screen_workers=4``：PIL 编码/显著度是 CPU-bound（单次 100-500ms），
        4 覆盖同场竞争又不超订典型 4-8 核宿主。
      - ``device_workers=6``：adb（15s 超时）/串口/cv2 首帧等长阻塞 I/O，
        阻塞线程不占 CPU —— 容忍多路同时挂起互不排队。
      - ``tree_workers=2``：OCR/VLM 重 CPU+内存，>2 并发互相拖慢（引擎内锁
        串行化），2 即饱和。
       - ``uia_workers=1``：Windows UIA 只读 COM 可能卡死；单 worker 独立隔离，
         ``submit_if_idle`` 忙即拒绝，绝不排到 OCR/VLM 的 tree 池后。

    ΠΑΝ-93 队列上界（``*_queue``）：worker 有界而队列无界时，队头阻塞只是
    搬家（无限排队后逐一超时，客户端看到超时信封而非背压）。上界取「正常
    峰值排队深度的宽裕倍数」—— 正常流量深度 ~0，队满只在该池被拖死时发生，
    届时拒绝为结构化 busy 信封（背压可见）。env 域校验 ≥1（ΠΑΝ-94 拒绝方言）。
    """

    input_workers: int = 2
    screen_workers: int = 4
    device_workers: int = 6
    tree_workers: int = 2
    uia_workers: int = 1
    input_queue: int = 128
    screen_queue: int = 64
    device_queue: int = 128
    tree_queue: int = 64
    uia_queue: int = 1


@dataclass(frozen=True)
class RawInputConfig:
    """ΝΩ-53：Raw Input 事件驱动输入镜像（默认关闭 —— 零回归铁律）。

    - ``enabled``：``DSH_PHYSICAL_RAW_INPUT=1`` 显式开启。关闭时
      rawinput 模块对 cursor/routes 完全透明（回退既有 Win32 轮询路径）。
    - ``stale_after_s``：镜像陈旧度门 —— ``updated_at`` 距今超过即判陈旧，
      调用方回退 Win32 调用并诚实注记（SetCursorPos 类程序性移动不产生
      Raw Input 事件，陈旧门是诚实设计的一部分）。必须 > 0（负门会让镜像
      永判陈旧 —— ΠΑΝ-94：拒绝而非放行）。
    - ``ring_capacity``：输入事件环容量（/v1/input_events 审计面）。
    - ``event_window_s``：/v1/input_events 只读回看窗口（最近 N 秒）。
    - ``drift_budget_px``：ΠΑΝ-90 指针弹道学近似带来的累计漂移预算（像素，
      自上次 ground-truth 播种起算的累计移动距离上界）。超过 ⇒ 镜像判
      不可信（ok=False + drift 原因），调用方回退 Win32 轮询并把轮询结果
      回灌镜像（reseed）—— 有界误差的闭环。0 = 关闭该门（只余时间陈旧门）。
    """

    enabled: bool = False
    stale_after_s: float = 2.0
    ring_capacity: int = 128
    event_window_s: float = 1.0
    drift_budget_px: int = 2000


@dataclass(frozen=True)
class DeviceReadConfig:
    """设备面只读请求硬等待预算。"""

    device_inventory_timeout_s: float = 15.0
    audio_timeout_s: float = 5.0
    hardware_timeout_s: float = 2.0


@dataclass(frozen=True)
class AppConfig:
    """应用配置根。所有字段的唯一事实源。"""

    server: ServerConfig = field(default_factory=ServerConfig)
    auth: AuthConfig = field(default_factory=AuthConfig)
    screenshot: ScreenshotConfig = field(default_factory=ScreenshotConfig)
    actions: ActionConfig = field(default_factory=ActionConfig)
    funnel: FunnelConfig = field(default_factory=FunnelConfig)
    window: WindowConfig = field(default_factory=WindowConfig)
    android: AndroidConfig = field(default_factory=AndroidConfig)
    # ΑΩ-R25：专属执行器容量（缺省见 ExecutorConfig —— 惰性建池的兜底同值）
    executors: ExecutorConfig = field(default_factory=ExecutorConfig)
    # ΝΩ-53：Raw Input 输入镜像（默认关闭 —— enabled=False 时全链路零变化）
    raw_input: RawInputConfig = field(default_factory=RawInputConfig)
    # R31：设备面只读请求预算（/devices 与 /audio_events）。
    device_reads: DeviceReadConfig = field(default_factory=DeviceReadConfig)


def _env(name: str, default: str) -> str:
    return os.environ.get(name, default)


def _env_bool(name: str, default: bool) -> bool:
    raw = os.environ.get(name)
    if raw is None:
        return default
    return raw.strip().lower() in {"1", "true", "yes", "on"}


def _env_int(name: str, default: int) -> int:
    raw = os.environ.get(name)
    if raw is None:
        return default
    try:
        return int(raw)
    except ValueError as e:
        raise ValueError(f"env {name} must be int, got {raw!r}") from e


def _env_int_in(name: str, default: int, lo: int, hi: int | None = None) -> int:
    """ΠΑΝ-94：int + 域校验（越界 raise 拒绝 —— 静默 clamp 是配置面撒谎）。"""
    v = _env_int(name, default)
    if v < lo or (hi is not None and v > hi):
        bound = f"[{lo}, {hi}]" if hi is not None else f">= {lo}"
        raise ValueError(f"env {name} out of domain {bound}: {v} (rejected, not clamped)")
    return v


def _env_float_in(name: str, default: float, lo: float, hi: float | None = None) -> float:
    """ΠΑΝ-94：float + 域校验（同上拒绝方言）。"""
    raw = os.environ.get(name)
    if raw is None:
        v = default
    else:
        try:
            v = float(raw)
        except ValueError as e:
            raise ValueError(f"env {name} must be float, got {raw!r}") from e
    if not math.isfinite(v) or v < lo or (hi is not None and v > hi):
        bound = f"[{lo}, {hi}]" if hi is not None else f">= {lo}"
        raise ValueError(f"env {name} out of domain {bound}: {v} (rejected, not clamped)")
    return v


def _is_loopback_host(host: str) -> bool:
    """host 是否回环（localhost / ::1 / 127.0.0.0/8）。"""
    h = host.strip().strip("[]").lower()
    return h == "localhost" or h == "::1" or h.startswith("127.")


def load_config_from_env() -> AppConfig:
    """从环境变量加载配置。

    加载层方法（异常诚实第一条）：校验失败 ``raise`` —— 拒绝带病上线。
    环境变量名一律前缀 ``DSH_PHYSICAL_`` 防冲突。
    """
    # ── server ──
    transport_raw = _env("DSH_PHYSICAL_TRANSPORT", "uds").lower()
    if transport_raw not in {"uds", "tcp"}:
        raise ValueError(f"DSH_PHYSICAL_TRANSPORT must be 'uds' or 'tcp', got {transport_raw!r}")
    server = ServerConfig(
        transport=transport_raw,  # type: ignore[arg-type]
        uds_path=_env("DSH_PHYSICAL_UDS_PATH", "/var/run/dsh-physical.sock"),
        tcp_host=_env("DSH_PHYSICAL_TCP_HOST", "127.0.0.1"),
        # ΠΑΝ-94：端口域校验（0/负/65536+ 此前静默放行给 uvicorn 运行期炸）
        tcp_port=_env_int_in("DSH_PHYSICAL_TCP_PORT", 8421, 1, 65535),
        allow_external=_env_bool("DSH_PHYSICAL_ALLOW_EXTERNAL", False),
        shutdown_timeout_s=_env_float_in("DSH_PHYSICAL_SHUTDOWN_TIMEOUT_S", 3.0, 1e-6),
    )
    if server.allow_external and server.transport == "tcp":
        # 安全铁律：开发者显式开启外部绑定 = 自杀，必须显式 ack 危险
        if not _env_bool("DSH_PHYSICAL_I_KNOW_THIS_IS_DANGEROUS", False):
            raise ValueError(
                "DSH_PHYSICAL_ALLOW_EXTERNAL=true requires DSH_PHYSICAL_I_KNOW_THIS_IS_DANGEROUS=true "
                "(explicitly acknowledging you are binding to a public interface)"
            )
    if server.transport == "tcp" and not server.allow_external:
        # 安全铁律堵口：不经 allow_external 险确认，TCP host 只允许回环 ——
        # 否则 DSH_PHYSICAL_TCP_HOST=0.0.0.0 可直接绕过上面的显式 ack 开外网
        if not _is_loopback_host(server.tcp_host):
            raise ValueError(
                f"DSH_PHYSICAL_TCP_HOST={server.tcp_host!r} is not loopback; binding a non-"
                "loopback interface requires DSH_PHYSICAL_ALLOW_EXTERNAL=true + "
                "DSH_PHYSICAL_I_KNOW_THIS_IS_DANGEROUS=true"
            )

    # ── auth ──
    auth = AuthConfig(
        enable_pid_attestation=_env_bool("DSH_PHYSICAL_PID_ATTESTATION", sys.platform == "linux"),
        # ΠΑΝ-94：TTL ≥ 1s（0/负值 = token 永不过期或铸出即死，静默放行是撒谎）
        token_ttl_seconds=_env_int_in("DSH_PHYSICAL_TOKEN_TTL", 60, 1),
        key_path=_env("DSH_PHYSICAL_KEY_PATH", str(Path.home() / ".dsh" / "physical.key")),
        dispatch_fencing=_env_bool("DSH_PHYSICAL_DISPATCH_FENCING", True),
    )

    # ── screenshot ──
    shot_transport_raw = _env("DSH_PHYSICAL_SHOT_TRANSPORT", "shm" if sys.platform != "win32" else "mmap-file").lower()
    if shot_transport_raw not in {"shm", "mmap-file", "base64"}:
        raise ValueError(f"DSH_PHYSICAL_SHOT_TRANSPORT invalid: {shot_transport_raw!r}")
    # ΝΩ-51：捕获后端分流项（缺省 gdi —— 默认路径零变化）
    shot_backend_raw = _env("DSH_PHYSICAL_SHOT_BACKEND", "gdi").lower()
    if shot_backend_raw not in {"gdi", "dxgi"}:
        raise ValueError(f"DSH_PHYSICAL_SHOT_BACKEND must be 'gdi' or 'dxgi', got {shot_backend_raw!r}")
    screenshot = ScreenshotConfig(
        transport=shot_transport_raw,  # type: ignore[arg-type]
        shm_prefix=_env("DSH_PHYSICAL_SHM_PREFIX", "dsh-shot-"),
        mmap_dir=_env("DSH_PHYSICAL_MMAP_DIR", str(Path.home() / ".dsh" / "shots")),
        # ΠΑΝ-94：越界拒绝（旧实现静默 clamp —— 注释宣称的行为终于为真）
        jpeg_quality=_env_int_in("DSH_PHYSICAL_JPEG_QUALITY", 85, 0, 100),
        # ΑΩ-R26：负值在此拒绝（clamp 到 0 会静默关掉配额 —— 配置面不许撒谎）。
        # ΠΑΝ-94：旧注释就宣称拒绝而代码放行 —— 现在注释与代码终于一致（0 = 关闭配额）。
        mmap_quota_mb=_env_int_in("DSH_PHYSICAL_MMAP_QUOTA_MB", 512, 0),
        # ΝΩ-51：backend 显式开启才走 DXGI DDA；负超时拒绝（clamp 会撒谎）。
        # ΠΑΝ-94：旧代码是 max(0, ·) 恰是 clamp —— 与注释相反，改为真拒绝。
        backend=shot_backend_raw,  # type: ignore[arg-type]
        dxgi_acquire_timeout_ms=_env_int_in("DSH_PHYSICAL_DXGI_TIMEOUT_MS", 0, 0),
        frame_timeout_s=_env_float_in("DSH_PHYSICAL_FRAME_TIMEOUT_S", 2.0, 1e-6),
        capture_timeout_s=_env_float_in("DSH_PHYSICAL_CAPTURE_TIMEOUT_S", 10.0, 1e-6),
        display_timeout_s=_env_float_in("DSH_PHYSICAL_DISPLAY_TIMEOUT_S", 2.0, 1e-6),
        close_timeout_s=_env_float_in("DSH_PHYSICAL_SCREEN_CLOSE_TIMEOUT_S", 2.0, 1e-6),
    )

    # ── actions ──
    actions = ActionConfig(
        step_timeout_ms=_env_int_in("DSH_PHYSICAL_STEP_TIMEOUT_MS", 10_000, 1),
        mouse_move_duration_ms=_env_int_in("DSH_PHYSICAL_MOUSE_MOVE_MS", 300, 0),
        pause_after_action_ms=_env_int_in("DSH_PHYSICAL_PAUSE_AFTER_MS", 50, 0),
        input_read_timeout_s=_env_float_in("DSH_PHYSICAL_INPUT_READ_TIMEOUT_S", 2.0, 1e-6),
    )

    # ── funnel ──
    l3_backend_raw = _env("DSH_PHYSICAL_L3_BACKEND", "stub").lower()
    # ΠΑΛΙΓΓΕΝΕΣΙΑ 遍历 P1 清偿（带 B9）：remote-openai（0.9.0 感-1 后端）漏在
    # env 白名单 —— 设即拒，能力结构性不可达；补入与 Literal 同源
    if l3_backend_raw not in {"local-llama", "remote-doubao", "remote-openai", "stub", "disabled"}:
        raise ValueError(f"DSH_PHYSICAL_L3_BACKEND invalid: {l3_backend_raw!r}")
    l1_backend_raw = _env("DSH_PHYSICAL_L1_BACKEND", "auto").lower()
    if l1_backend_raw not in {"auto", "quartz", "uiautomation", "xlib", "disabled"}:
        raise ValueError(f"DSH_PHYSICAL_L1_BACKEND invalid: {l1_backend_raw!r}")
    l2_backend_raw = _env("DSH_PHYSICAL_L2_BACKEND", "rapidocr").lower()
    if l2_backend_raw not in {"rapidocr", "windows-ocr", "disabled"}:
        raise ValueError(f"DSH_PHYSICAL_L2_BACKEND invalid: {l2_backend_raw!r}")
    # J 纪元补全：l1/l2/ocr_languages/l3 api-key env 此前声明了配置项却无环境变量绑定
    # （永远 dataclass 默认 —— 配置面撒谎）。现在全部接入，逗号分隔解析语言表。
    ocr_langs_raw = _env("DSH_PHYSICAL_OCR_LANGUAGES", "en,ch")
    ocr_languages = [s.strip() for s in ocr_langs_raw.split(",") if s.strip()]
    funnel = FunnelConfig(
        arbitration_enabled=_env_bool("DSH_PHYSICAL_ARBITRATION", True),
        l1_backend=l1_backend_raw,  # type: ignore[arg-type]
        l2_backend=l2_backend_raw,  # type: ignore[arg-type]
        l3_backend=l3_backend_raw,  # type: ignore[arg-type]
        l3_model_path=_env("DSH_PHYSICAL_L3_MODEL_PATH", ""),
        l3_remote_endpoint=_env("DSH_PHYSICAL_L3_ENDPOINT", ""),
        l3_remote_api_key_env=_env("DSH_PHYSICAL_L3_API_KEY_ENV", "DSH_VLM_API_KEY"),
        ocr_languages=ocr_languages,
        ocr_timeout_s=_env_float_in("DSH_PHYSICAL_OCR_TIMEOUT_S", 10.0, 1e-6),
        local_vlm_timeout_s=_env_float_in("DSH_PHYSICAL_LOCAL_VLM_TIMEOUT_S", 60.0, 1e-6),
        alignment_timeout_s=_env_float_in("DSH_PHYSICAL_ALIGNMENT_TIMEOUT_S", 2.0, 1e-6),
        remote_vlm_timeout_s=_env_float_in("DSH_PHYSICAL_REMOTE_VLM_TIMEOUT_S", 12.0, 1e-6),
    )

    # ── window ──
    window_backend_raw = _env("DSH_PHYSICAL_WINDOW_BACKEND", "auto").lower()
    if window_backend_raw not in {"auto", "osascript", "pygetwindow", "wmctrl", "hotkey-only", "disabled"}:
        raise ValueError(f"DSH_PHYSICAL_WINDOW_BACKEND invalid: {window_backend_raw!r}")
    window = WindowConfig(
        backend=window_backend_raw,  # type: ignore[arg-type]
        command_timeout_s=_env_float_in("DSH_PHYSICAL_WINDOW_COMMAND_TIMEOUT_S", 10.0, 1e-6),
    )

    # ── android（W4-5 移动 Surface）──
    # （ΠΑΝ-94：float 加载并入模块级 _env_float_in，原局部 _env_float 删除）
    android = AndroidConfig(
        enabled=_env_bool("DSH_PHYSICAL_ANDROID_ENABLED", True),
        adb_path=_env("DSH_PHYSICAL_ANDROID_ADB_PATH", "adb"),
        scrcpy_path=_env("DSH_PHYSICAL_ANDROID_SCRCPY_PATH", "scrcpy"),
        # ΠΑΝ-94：以下全部旧实现为静默 clamp（max(64,·)/max(1,·)/max(0,·)）——
        # 与本文件宣称的「加载层 throw」铁律相悖，统一改拒绝（越界值通常是
        # 部署笔误，静默改值让用户在运行期才发现行为不符预期）。
        command_timeout_ms=_env_int_in("DSH_PHYSICAL_ANDROID_CMD_TIMEOUT_MS", 15_000, 1),
        scrcpy_min_version=_env("DSH_PHYSICAL_ANDROID_SCRCPY_MIN_VERSION", "2.0.0"),
        scrcpy_max_frame_size=_env_int_in("DSH_PHYSICAL_ANDROID_SCRCPY_MAX_SIZE", 1280, 64),
        long_press_threshold_ms=_env_int_in("DSH_PHYSICAL_ANDROID_LONG_PRESS_MS", 600, 0),
        long_press_min_px=_env_int_in("DSH_PHYSICAL_ANDROID_LONG_PRESS_MIN_PX", 8, 0),
        swipe_duration_ms=_env_int_in("DSH_PHYSICAL_ANDROID_SWIPE_MS", 300, 0),
        scroll_px_per_tick=_env_int_in("DSH_PHYSICAL_ANDROID_SCROLL_PX_PER_TICK", 120, 1),
        clear_first_backspaces=_env_int_in("DSH_PHYSICAL_ANDROID_CLEAR_BACKSPACES", 64, 0),
        resolution_cache_s=_env_float_in("DSH_PHYSICAL_ANDROID_RESOLUTION_TTL_S", 30.0, 0.0),
        close_timeout_s=_env_float_in("DSH_PHYSICAL_ANDROID_CLOSE_TIMEOUT_S", 3.0, 1e-6),
    )

    # ── executors（ΑΩ-R25 专属执行器隔离：五池容量 + ΠΑΝ-93 队列上界）──
    # ΠΑΝ-94：容量/队列 < 1 拒绝（旧 max(1,·) 静默 clamp）。
    executors_cfg = ExecutorConfig(
        input_workers=_env_int_in("DSH_PHYSICAL_EXEC_INPUT_WORKERS", 2, 1),
        screen_workers=_env_int_in("DSH_PHYSICAL_EXEC_SCREEN_WORKERS", 4, 1),
        device_workers=_env_int_in("DSH_PHYSICAL_EXEC_DEVICE_WORKERS", 6, 1),
        tree_workers=_env_int_in("DSH_PHYSICAL_EXEC_TREE_WORKERS", 2, 1),
        uia_workers=_env_int_in("DSH_PHYSICAL_EXEC_UIA_WORKERS", 1, 1),
        input_queue=_env_int_in("DSH_PHYSICAL_EXEC_INPUT_QUEUE", 128, 1),
        screen_queue=_env_int_in("DSH_PHYSICAL_EXEC_SCREEN_QUEUE", 64, 1),
        device_queue=_env_int_in("DSH_PHYSICAL_EXEC_DEVICE_QUEUE", 128, 1),
        tree_queue=_env_int_in("DSH_PHYSICAL_EXEC_TREE_QUEUE", 64, 1),
        uia_queue=_env_int_in("DSH_PHYSICAL_EXEC_UIA_QUEUE", 1, 1),
    )

    # ── device reads（R31：设备清单与音频事件只读硬预算）──
    device_reads_cfg = DeviceReadConfig(
        device_inventory_timeout_s=_env_float_in(
            "DSH_PHYSICAL_DEVICE_INVENTORY_TIMEOUT_S", 15.0, 1e-6,
        ),
        audio_timeout_s=_env_float_in("DSH_PHYSICAL_AUDIO_TIMEOUT_S", 5.0, 1e-6),
        hardware_timeout_s=_env_float_in("DSH_PHYSICAL_HARDWARE_TIMEOUT_S", 2.0, 1e-6),
    )

    # ── raw input（ΝΩ-53：事件驱动输入镜像，默认关闭零回归；环容量 ΠΑΝ-94 拒绝方言）──
    raw_input_cfg = RawInputConfig(
        enabled=_env_bool("DSH_PHYSICAL_RAW_INPUT", False),
        # ΠΑΝ-94：负陈旧门会让镜像永判陈旧（L-24）—— 拒绝；窗口/预算同理。
        stale_after_s=_env_float_in("DSH_PHYSICAL_RAW_INPUT_STALE_S", 2.0, 1e-6),
        ring_capacity=_env_int_in("DSH_PHYSICAL_RAW_INPUT_RING_CAPACITY", 128, 1),
        event_window_s=_env_float_in("DSH_PHYSICAL_RAW_INPUT_EVENT_WINDOW_S", 1.0, 0.0),
        drift_budget_px=_env_int_in("DSH_PHYSICAL_RAW_INPUT_DRIFT_BUDGET_PX", 2000, 0),
    )

    return AppConfig(
        server=server,
        auth=auth,
        screenshot=screenshot,
        actions=actions,
        funnel=funnel,
        window=window,
        android=android,
        executors=executors_cfg,
        raw_input=raw_input_cfg,
        device_reads=device_reads_cfg,
    )
