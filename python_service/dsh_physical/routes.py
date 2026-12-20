"""所有 HTTP 路由 —— FastAPI APIRouter 汇总。

每个端点都包 ``safe_call``：异常诚实铁律的代码化（永不抛 500）。
端点 → capability 映射由 ``auth.ENDPOINT_CAPABILITY`` 定义，中间件统一校验。
"""
from __future__ import annotations

import asyncio
import base64
import binascii
import contextvars
import hashlib
import io
import hmac
import platform
import secrets
import sys
import threading
import time
from typing import Any, Awaitable, Callable, Literal

from fastapi import APIRouter, Request
from pydantic import BaseModel, ConfigDict, Field, ValidationError, field_validator, model_validator

from . import shm as shm_module
from .android import AndroidController, _action_cancel, parse_surface_id
from .audio import audio_events_payload
from .auth import ALL_CAPS, attestation_mode, attest_pid_supported
from .config import ActionConfig, AppConfig, DeviceReadConfig, FunnelConfig, ScreenshotConfig
from .errors import ErrorKind, PhysicalError, safe_call, success
from .dispatch_budget import DispatchBudget, current_budget
from . import executors as executors_module  # ΝΩ-36：/v1/stats 的池态诊断面
from .executors import (  # ΑΩ-R25 专属执行器:端点层残留的裸 executor 全部归池
    DEVICE_POOL, INPUT_POOL, SCREEN_POOL, TREE_POOL, UIA_POOL,
    UIA_READ_TIMEOUT_S, get as get_pool, remaining_seconds, run_in_bounded, run_in_if_idle_bounded,
)
from .hid import HidController
from .input import InputController, normalize_pointer_modifiers
from .native_fields import EditAnchor, EditTarget, inspect_fields
from . import rawinput as rawinput_module  # ΝΩ-53：事件驱动输入镜像（默认关闭）
from .screen import ScreenCapture, list_displays
from .taskbar import hidden_taskbar_note  # R32：/take_screenshot 病态地真捎带
from .ui_tree import UIFunnel, parse_win32_window_id
from .uvc import UvcController
from .window import WindowManager

router = APIRouter(prefix="/v1")


# ─── Pydantic 请求模型（强类型契约的代码化）───


class ExpectedScreenGeometry(BaseModel):
    """D-G181：客户端新鲜主屏尺寸与全显示器布局指纹。"""

    width: int = Field(gt=0, strict=True)
    height: int = Field(gt=0, strict=True)
    display_key: str | None = Field(default=None, alias="displayKey", max_length=16_384)

    model_config = ConfigDict(populate_by_name=True)


class PointerActionRequest(BaseModel):
    modifiers: list[str] | None = None
    expected_geometry: ExpectedScreenGeometry | None = None

    @field_validator("modifiers", mode="before")
    @classmethod
    def validate_modifiers(cls, value: object) -> list[str]:
        if value is None:
            raise ValueError("modifiers must be an array of modifier names")
        return normalize_pointer_modifiers(value)


def _validate_expected_window_id(value: object) -> str | None:
    from .input import _expected_window_id_or_error

    try:
        return _expected_window_id_or_error(value)
    except PhysicalError as error:
        raise ValueError(error.detail) from error


class ClickRequest(PointerActionRequest):
    expected_click_frame: str | None = Field(default=None, min_length=32, max_length=32, pattern=r"^[0-9a-f]{32}$")
    expected_control_token: str | None = Field(default=None, pattern=r"^[a-f0-9]{64}$")
    x: float = Field(ge=0.0, le=1.0)
    y: float = Field(ge=0.0, le=1.0)
    button: Literal["left", "right", "middle"] = "left"
    click_count: int = Field(default=1, ge=1, le=2, strict=True)
    dry_run: bool = False
    expected_window_id: str | None = Field(default=None, max_length=32)

    @field_validator("expected_window_id", mode="before")
    @classmethod
    def validate_expected_window_id(cls, value: object) -> str | None:
        return _validate_expected_window_id(value)
    # W4-5 移动 Surface：'host:<i>' = 第 i 主机显示器（Σ-5 display 的泛化）、
    # 'android:<serial>' = adb 设备。None = 主机现状（兼容铁律）。
    # 畸形 id 由 parse_surface_id 判 INVALID_ARGS（单一事实源，模型不重复校验）。
    surface: str | None = Field(default=None, max_length=256)


class TypeRequest(BaseModel):
    text: str = Field(min_length=0, max_length=10_000)
    clear_first: bool = False
    dry_run: bool = False
    surface: str | None = Field(default=None, max_length=256)  # W4-5
    expected_window_id: str | None = Field(default=None, max_length=32)
    # 可选 UIA ValuePattern 前后布尔核验；默认关闭 ⇒ 旧请求/回执逐字节兼容。
    verify_value: bool = False

    @field_validator("expected_window_id", mode="before")
    @classmethod
    def validate_expected_window_id(cls, value: object) -> str | None:
        return _validate_expected_window_id(value)


class ScrollRequest(BaseModel):
    direction: Literal["up", "down", "left", "right"]
    amount: int = Field(default=3, ge=1, le=1000)
    dry_run: bool = False
    surface: str | None = Field(default=None, max_length=256)  # W4-5


class HotkeyRequest(BaseModel):
    keys: list[str] = Field(min_length=1, max_length=5)
    dry_run: bool = False
    surface: str | None = Field(default=None, max_length=256)  # W4-5
    expected_effective_keys: list[str] | None = Field(default=None, min_length=1, max_length=13)
    expected_window_id: str | None = Field(default=None, max_length=32)

    @field_validator("expected_window_id", mode="before")
    @classmethod
    def validate_expected_window_id(cls, value: object) -> str | None:
        return _validate_expected_window_id(value)

    @model_validator(mode="after")
    def validate_effective_hotkey_snapshot(self) -> "HotkeyRequest":
        if self.expected_effective_keys is not None:
            if any(not key for key in self.expected_effective_keys):
                raise ValueError("expected_effective_keys must contain non-empty key names")
            if self.surface is not None and not self.surface.startswith("host:"):
                raise ValueError("expected_effective_keys is only valid for host hotkeys")
        return self


class HoldKeyRequest(BaseModel):
    key: str = Field(min_length=1, max_length=64)
    ttl_ms: int = Field(default=30_000, ge=1, le=120_000, strict=True)
    dry_run: bool = False
    surface: str | None = Field(default=None, max_length=256)


class HoldMouseRequest(BaseModel):
    button: str = Field(default="left", min_length=1, max_length=16)
    ttl_ms: int = Field(default=30_000, ge=1, le=120_000, strict=True)
    dry_run: bool = False
    surface: str | None = Field(default=None, max_length=256)


class ReleaseHoldRequest(BaseModel):
    hold_id: str = Field(min_length=1, max_length=128)


class ReleaseAllHoldsRequest(BaseModel):
    reason: str = Field(default="explicit", min_length=1, max_length=64)


class DragPoint(BaseModel):
    x: float = Field(ge=0.0, le=1.0, allow_inf_nan=False)
    y: float = Field(ge=0.0, le=1.0, allow_inf_nan=False)


class DragRequest(PointerActionRequest):
    start: DragPoint
    end: DragPoint
    dry_run: bool = False
    surface: str | None = Field(default=None, max_length=256)  # W4-5
    expected_window_id: str | None = Field(default=None, max_length=32)

    @field_validator("expected_window_id", mode="before")
    @classmethod
    def validate_expected_window_id(cls, value: object) -> str | None:
        return _validate_expected_window_id(value)


class MoveRequest(BaseModel):
    """鼠标移动（无点击）—— Z-1 交互性探针的悬停躯体。"""

    x: float = Field(ge=0.0, le=1.0)
    y: float = Field(ge=0.0, le=1.0)
    duration_ms: float = Field(default=0.0, ge=0.0, le=2000.0)
    dry_run: bool = False
    surface: str | None = Field(default=None, max_length=256)  # W4-5（android 无悬停概念 → 诚实拒绝）


class HitTestRequest(BaseModel):
    """UIA 点查询（归一化坐标）—— Z-1 第三通道：结构层单点判决。"""

    x: float = Field(ge=0.0, le=1.0)
    y: float = Field(ge=0.0, le=1.0)


class HitTestBatchPoint(BaseModel):
    x: float = Field(ge=0.0, le=1.0)
    y: float = Field(ge=0.0, le=1.0)


class HitTestBatchRequest(BaseModel):
    """Ω 纪元（Ω-5）：批量 UIA 点查询 —— 一次往返判决全部残余点。

    上限 32 点：探针侧 probeMaxTargets ≤ 8，32 是防御性余量（防模型侧
    误传超长清单撑爆单请求的 COM 串行执行时间）。
    """

    points: list[HitTestBatchPoint] = Field(min_length=1, max_length=32)


class RegionSpec(BaseModel):
    x: float = Field(ge=0.0, le=1.0)
    y: float = Field(ge=0.0, le=1.0)
    width: float = Field(gt=0.0, le=1.0)
    height: float = Field(gt=0.0, le=1.0)


class ScreenshotRequest(BaseModel):
    exact_frame_ref: str | None = Field(default=None, strict=True, pattern=r"^(?:[0-9a-f]{64})?$")
    capture_window_id: str | None = Field(default=None, strict=True, pattern=r"^win32:[1-9][0-9]{0,9}$")
    format: Literal["png", "jpeg"] = "png"
    quality: int | None = Field(default=None, ge=0, le=100)
    # J 纪元统一：截图 region 与 UiTree 的 RegionSpec 同一强类型校验
    # （旧实现截图侧是裸 dict，靠 screen._crop_region 手工校验 —— 同概念双轨）
    region: RegionSpec | None = None
    # ── D-1 工具层接线扩展（无原生图像依赖的 Node 端）──
    overlay: dict | None = None          # SoM 叠加层（draw_overlay 契约，全屏归一化坐标）
    max_width: int | None = Field(default=None, ge=64, le=8192)
    upscale: float | None = Field(default=None, ge=1.0, le=8.0)
    want_hashes: bool = False            # 返回干净帧 dhash/phash
    want_region_hash: dict | None = None  # {x, y, r}（全屏归一化）→ 区域 dhash
    gate: dict | None = None             # {dhash_ref, distance} 变化门控
    keep_frame: bool = False             # 干净帧入环（frame_stats/frame_diff 用）
    keep_evidence: bool = False          # 同帧保留全分辨率 PNG（remember_ui 原帧区域指纹）
    meta_only: bool = False              # 只取指纹/帧缓存，不编码不传图（轮询用）
    want_salience: bool = False          # 块级梯度熵图（Y-1 中央凹 / Y-2 金字塔）
    # Σ-5 多屏感知：显示器索引（/v1/displays 清单序，0 起）。None = 主屏 = 现状
    # （兼容铁律）。选定后 region/overlay 归一化基准 = 所选显示器矩形；
    # 非 Windows 平台请求 ⇒ 服务端诚实降级主屏并在响应附 note。
    display: int | None = None
    # W4-5 移动 Surface：display 的字符串泛化 —— 'host:<i>' ≡ display=i、
    # 'android:<serial>' 路由到 scrcpy/adb 帧源。与 display 并存时 surface 获胜；
    # region/overlay 归一化基准 = 所选 surface 的矩形（契约不破）。
    surface: str | None = Field(default=None, max_length=256)


class FrameRegionHashRequest(BaseModel):
    frame_id: int = Field(ge=1)
    region: dict


class FrameStatsRequest(BaseModel):
    frame_id: int
    regions: list[dict] = Field(default_factory=list)


class FrameRowmeansRequest(BaseModel):
    frame_id: int
    grid: int = Field(default=16, ge=4, le=256)


class FrameDiffRequest(BaseModel):
    frame_a: int
    frame_b: int
    block: int = Field(default=24, ge=8, le=128)
    annotate: bool = False


class WaitStableRequest(BaseModel):
    """Ψ 纪元（Ψ-1 脊髓反射下沉）：settle 轮询下沉到服务端。

    一次往返 = 稳定等待 + 最终证据帧（dhash/phash/region_dhash/frame_id）。
    ``tolerance`` 由 Node 侧噪声底标定器（E5）计算后随请求传入 —— 标定主权
    留在脑端，脊髓只执行节律；``stable_distance`` 随响应回传以续喂数据流。
    """

    poll_ms: int = Field(default=150, ge=20, le=2000)
    max_wait_ms: int = Field(default=1200, ge=50, le=20000)
    tolerance: int = Field(default=1, ge=0, le=8)
    want_region_hash: dict | None = None   # {x, y, r}（全屏归一化）→ 稳定帧区域 dhash
    keep_frame: bool = False               # 稳定帧入环（frame_stats/frame_diff 引用锚）
    timeout_ms: int = Field(default=15_000, ge=1, strict=True)


_OCR_MAX_BYTES = 16 * 1024 * 1024
_OCR_MAX_PIXELS = 32_000_000
_OCR_MAX_SIDE = 8192
_OCR_MAX_BASE64 = 4 * ((_OCR_MAX_BYTES + 2) // 3)
_OCR_MAX_BODY_BYTES = _OCR_MAX_BASE64 + 1024
_OCR_BODY_TIMEOUT_S = 10
_ocr_admission = threading.BoundedSemaphore(2)


class _OcrAdmissionLease:
    """OCR 容量所有权：调用方放弃后仍持有到原生只读任务真正结束。"""

    def __init__(self, semaphore: threading.BoundedSemaphore) -> None:
        self._semaphore = semaphore
        self._lock = threading.Lock()
        self._released = False
        self._deferred = False

    def abandon(self) -> None:
        with self._lock:
            self._deferred = True

    def settled(self) -> None:
        self.release()

    def release(self) -> None:
        with self._lock:
            if self._released:
                return
            self._released = True
        self._semaphore.release()

    def finish(self) -> None:
        with self._lock:
            if self._released or self._deferred:
                return
            self._released = True
        self._semaphore.release()


def _ocr_timeout_s() -> float:
    config = _controllers.get("config")
    return float(getattr(
        getattr(config, "funnel", None), "ocr_timeout_s", FunnelConfig().ocr_timeout_s,
    ))


def _frame_timeout_s() -> float:
    config = _controllers.get("config")
    return float(getattr(
        getattr(config, "screenshot", None), "frame_timeout_s", ScreenshotConfig().frame_timeout_s,
    ))


def _hardware_timeout_s() -> float:
    config = _controllers.get("config")
    return float(getattr(
        getattr(config, "device_reads", None), "hardware_timeout_s", DeviceReadConfig().hardware_timeout_s,
    ))


def _display_timeout_s() -> float:
    config = _controllers.get("config")
    return float(getattr(
        getattr(config, "screenshot", None), "display_timeout_s", ScreenshotConfig().display_timeout_s,
    ))


async def _hidden_taskbar_note_bounded() -> dict | None:
    """任务栏地真是截图辅助证据：探测超时/忙/异常只省略注记，取消仍传播。"""
    try:
        return await run_in_bounded(
            SCREEN_POOL, hidden_taskbar_note, timeout_s=_display_timeout_s(),
        )
    except asyncio.TimeoutError:
        return None
    except Exception:
        return None


class OcrImageRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    image_base64: str = Field(strict=True, min_length=1, max_length=_OCR_MAX_BASE64)


def _decode_ocr_image(body: bytearray) -> tuple[bytes, int, int, str]:
    from PIL import Image

    try:
        req = OcrImageRequest.model_validate_json(body)
        data = base64.b64decode(req.image_base64, validate=True)
        if not data or len(data) > _OCR_MAX_BYTES:
            raise ValueError("image byte budget exceeded")
        with Image.open(io.BytesIO(data)) as image:
            width, height = image.size
            scale = 2 if min(width, height) < 640 else 1
            if (image.format not in ("PNG", "JPEG") or getattr(image, "is_animated", False)
                    or width < 1 or height < 1
                    or max(width, height) * scale > _OCR_MAX_SIDE
                    or width * height * scale * scale > _OCR_MAX_PIXELS):
                raise ValueError("unsupported image dimensions or format")
            image.verify()
        with Image.open(io.BytesIO(data)) as image:
            image.load()
        return data, width, height, hashlib.sha256(data).hexdigest()
    except (ValidationError, ValueError, binascii.Error, OSError, SyntaxError, Image.DecompressionBombError):
        raise PhysicalError(ErrorKind.INVALID_ARGS, "invalid or oversized OCR image") from None


class UiTreeRequest(BaseModel):
    source: Literal["auto", "tree", "ocr", "vlm"] = "auto"
    surface: str | None = Field(default=None, max_length=256)
    region: RegionSpec | None = None
    funnel_ceiling: Literal["L1", "L2", "L3"] = "L3"
    # 0.9.0（执-2）：L1 预算深树（uiautomation 后端；缺省 False = 顶层骨架旧行为）
    deep_l1: bool = False
    # 精确 Windows UIA 根节点；仅 source=tree 且 win32 平台可用。
    window_id: str | None = Field(default=None, max_length=32)
    # 整请求硬预算：Node adapter 下发其实际 HTTP timeout；旧客户端缺席时为 15s。
    timeout_ms: int = Field(default=15_000, ge=1, strict=True)


class SwitchWindowRequest(BaseModel):
    keyword: str = Field(min_length=1, max_length=200)


class SwitchWindowIdRequest(BaseModel):
    window_id: str = Field(min_length=1, max_length=32)


# ─── W5-1（W4-6 落盘）：L2 零 API 设备面（UVC 采集卡 / HID 棒）请求模型 ───
# 字段方言对齐 ScreenshotRequest / ClickRequest 等既有模板（归一化 [0,1]
# 契约、dry_run 调用级覆盖、gate 变化门控）—— 硬件缺席 ⇒ 控制器层诚实
# unsupported 信封，模型层不重复校验。


class UvcCaptureRequest(BaseModel):
    """UVC 采集卡取帧请求（W5-1：对齐 ScreenshotRequest 的可用字段子集）。"""
    format: Literal["png", "jpeg"] = "png"
    quality: int | None = Field(default=None, ge=0, le=100)
    region: RegionSpec | None = None
    gate: dict | None = None             # {dhash_ref, distance}（screen.py 同语义）
    want_hashes: bool = False
    max_width: int | None = Field(default=None, ge=64, le=8192)


class HidClickRequest(PointerActionRequest):
    x: float = Field(ge=0.0, le=1.0)
    y: float = Field(ge=0.0, le=1.0)
    button: Literal["left", "right", "middle"] = "left"
    click_count: int = Field(default=1, ge=1, le=2, strict=True)
    dry_run: bool = False
    expected_window_id: str | None = Field(default=None, max_length=32)

    @field_validator("expected_window_id", mode="before")
    @classmethod
    def validate_expected_window_id(cls, value: object) -> str | None:
        return _validate_expected_window_id(value)


class HidMoveRequest(BaseModel):
    """HID 绝对移动请求（W5-1）。

    无 ``duration_ms``：HID 绝对鼠标是单帧瞬移（无平滑移动概念）——
    参数缺席即诚实（伪装支持 = 谎报）。
    """
    x: float = Field(ge=0.0, le=1.0)
    y: float = Field(ge=0.0, le=1.0)
    dry_run: bool = False


class HidDragRequest(PointerActionRequest):
    start: DragPoint
    end: DragPoint
    dry_run: bool = False
    expected_window_id: str | None = Field(default=None, max_length=32)

    @field_validator("expected_window_id", mode="before")
    @classmethod
    def validate_expected_window_id(cls, value: object) -> str | None:
        return _validate_expected_window_id(value)


class HidScrollRequest(BaseModel):
    direction: Literal["up", "down", "left", "right"]
    amount: int = Field(ge=1, le=1000)
    dry_run: bool = False


class HidHotkeyRequest(BaseModel):
    keys: list[str] = Field(min_length=1, max_length=5)
    dry_run: bool = False
    expected_window_id: str | None = Field(default=None, max_length=32)

    @field_validator("expected_window_id", mode="before")
    @classmethod
    def validate_expected_window_id(cls, value: object) -> str | None:
        return _validate_expected_window_id(value)


class HidTypeRequest(BaseModel):
    text: str = Field(min_length=0, max_length=10_000)
    clear_first: bool = False
    dry_run: bool = False
    # auto: 纯 ASCII 短文本逐键；长文/非 ASCII 改走 Ctrl+V 粘贴（调用方备剪贴板）
    mode: Literal["auto", "keys", "paste"] = "auto"
    expected_window_id: str | None = Field(default=None, max_length=32)

    @field_validator("expected_window_id", mode="before")
    @classmethod
    def validate_expected_window_id(cls, value: object) -> str | None:
        return _validate_expected_window_id(value)


# ─── 控制器容器（启动期注入）───

_controllers: dict[str, Any] = {}
_dispatch_fence_epoch = secrets.token_urlsafe(32)


def set_dispatch_fence_epoch(epoch: str | None = None) -> str:
    """Replace the service epoch when a new app/service instance starts."""
    global _dispatch_fence_epoch
    _dispatch_fence_epoch = epoch or secrets.token_urlsafe(32)
    return _dispatch_fence_epoch


def set_controllers(
    input_ctrl: InputController,
    screen_ctrl: ScreenCapture,
    funnel_ctrl: UIFunnel,
    window_ctrl: WindowManager,
    config: AppConfig,
    android_ctrl: AndroidController | None = None,
    uvc: UvcController | None = None,
    hid: HidController | None = None,
) -> None:
    """启动期由 server 注入控制器实例。

    W4-5：``android_ctrl`` 注入移动 Surface 控制器（缺席 = 移动面不可用，
    相关端点诚实降级/拒绝 —— 兼容旧装配路径）。
    W5-1（W4-6 落盘）：``uvc``/``hid`` 注入 L2 零 API 设备面控制器
    （UVC 采集卡 / HID 棒；缺席 = 相关端点诚实拒绝，不影响既有端点）。
    """
    _controllers.clear()
    _controllers.update({
        "input": input_ctrl,
        "screen": screen_ctrl,
        "funnel": funnel_ctrl,
        "window": window_ctrl,
        "config": config,
    })
    if android_ctrl is not None:
        _controllers["android"] = android_ctrl
    if uvc is not None:
        _controllers["uvc"] = uvc
    if hid is not None:
        _controllers["hid"] = hid
    # ΝΩ-53：Raw Input 镜像按配置启动（enabled=False ⇒ no-op 零回归）。
    # best-effort：装配失败不击穿 set_controllers —— 事实留在 rawinput 状态机
    # （describe），调用侧诚实回退轮询。
    try:
        rawinput_module.ensure_started(config.raw_input)
    except Exception as e:  # noqa: BLE001 —— 装配期也不许抛（诚实降级进状态机）
        print(f"[warn] raw-input mirror start failed: {type(e).__name__}: {e}", file=sys.stderr)


def _get(name: str) -> Any:
    if name not in _controllers:
        raise PhysicalError(
            ErrorKind.INTERNAL_ERROR,
            f"controller {name!r} not initialized",
        )
    return _controllers[name]


# ─── W4-5 移动 Surface：surface id 路由（host 显示器 / android 设备）───


def _android_ctrl() -> AndroidController:
    """android 控制器（缺席 = 移动面未装配 ⇒ 诚实拒绝，不静默走主机）。"""
    ctrl = _controllers.get("android")
    if ctrl is None:
        raise PhysicalError(
            ErrorKind.INVALID_ARGS,
            "android surface requested but android controller not initialized "
            "(mobile surface unavailable in this deployment)",
        )
    return ctrl


async def _run_android(fn: Any, /, *args: Any) -> Any:
    """android 同步控制器方法 → device 专属池，并传播调用方取消。"""
    cancel = threading.Event()
    context = contextvars.copy_context()
    context.run(_action_cancel.set, cancel)
    pending = asyncio.get_running_loop().run_in_executor(
        get_pool(DEVICE_POOL), context.run, fn, *args,
    )
    try:
        return await pending
    except asyncio.CancelledError:
        cancel.set()
        raise


# ─── W5-1（W4-6 落盘）：L2 零 API 设备面控制器取用（缺席 = 诚实拒绝）───


def _uvc_ctrl() -> UvcController:
    """uvc 控制器（缺席 = 采集面未装配 ⇒ 诚实失败，不静默降级主机截屏）。"""
    ctrl = _controllers.get("uvc")
    if ctrl is None:
        raise PhysicalError(
            ErrorKind.SCREEN_CAPTURE_FAILED,
            "uvc capture requested but uvc controller not initialized "
            "(capture-card surface unavailable in this deployment)",
        )
    return ctrl


def _hid_ctrl() -> HidController:
    """hid 控制器（缺席 = HID 面未装配 ⇒ 诚实拒绝，不静默改走主机 pyautogui）。"""
    ctrl = _controllers.get("hid")
    if ctrl is None:
        raise PhysicalError(
            ErrorKind.INVALID_ARGS,
            "hid endpoint called but hid controller not initialized "
            "(hid stick unavailable in this deployment)",
        )
    return ctrl


# ─── W5-1（W4-8 落盘）：声学通道缓存态（health 读，/v1/audio_events 写）───
# health 高频探活不得触发 WASAPI 建链 —— 只读此缓存；探测事实由端点首调落账。
_audio_state: dict = {"probed": False, "available": None, "backend": None}


async def _host_remap(display_idx: int | None, x: float, y: float) -> tuple[float, float, str | None]:
    """``host:<i>`` 选定后，归一化坐标换算到 InputController 的主屏基准。

    InputController 以主屏尺寸归一化（pyautogui 坐标 = 全屏虚拟坐标系，
    主屏原点即虚拟原点）⇒ 目标显示器矩形上的 (x,y) 先映射虚拟像素、再除以
    主屏宽高。非 Windows / 越界索引 ⇒ 与 Σ-5 同律：诚实降级主屏 + note
    （Windows 越界 ⇒ INVALID_ARGS —— 枚举是事实源）。
    """
    if display_idx is None:
        return x, y, None
    if platform.system() != "Windows":
        return x, y, (
            f"surface host:{display_idx} ignored: cross-screen input is Windows-only; "
            "degraded to primary"
        )
    screen_ctrl: ScreenCapture = _get("screen")
    displays = await list_displays(screen_ctrl)
    if display_idx < 0 or display_idx >= len(displays):
        raise PhysicalError(
            ErrorKind.INVALID_ARGS,
            f"invalid surface host:{display_idx}: {len(displays)} display(s) enumerated "
            f"(valid indices: 0..{len(displays) - 1})",
        )
    d = displays[display_idx]
    primary = next((p for p in displays if p.get("primary")), displays[0])
    nx = (d["x"] + x * d["width"]) / max(1, primary["width"])
    ny = (d["y"] + y * d["height"]) / max(1, primary["height"])
    return nx, ny, None


def _with_surface(result: dict, surface: str | None, note: str | None) -> dict:
    """动作回执附加 surface 回显与降级 note（仅 surface 请求在场时 —— 兼容铁律）。"""
    if surface is None:
        return result
    out = {**result, "surface": surface}
    if note:
        out["note"] = note
    return out


async def _surfaces_report() -> dict:
    """W4-5：surface 清单（health 的能力申报 —— 永不抛，异常诚实第一条）。

    host：显示器枚举（与 /displays、display 索引同一事实源）；android：控制器
    的清单**缓存**（未探测过 = 尚无事实，如实申报 unknown —— health 高频探活
    不能每次都跑 adb 子进程；现场探测走 /v1/devices）。
    """
    report: dict = {"host": [], "android": [], "android_probed": False}
    try:
        screen_ctrl: ScreenCapture = _get("screen")
        displays = await list_displays(screen_ctrl)
        report["host"] = [f"host:{i}" for i in range(len(displays))]
    except Exception:  # noqa: BLE001 —— health 绝不抛
        report["host"] = []
    android = _controllers.get("android")
    if android is not None:
        try:
            # 纯缓存 dict 拷贝：health 高频探活不得排在可能卡死的 device worker 后。
            cached = android.cached_inventory()
            if cached is not None:
                report["android"] = [d["surface_id"] for d in cached.get("devices", [])]
                report["android_probed"] = True
                if cached.get("degraded"):
                    report["android_degraded_reason"] = cached.get("reason")
        except Exception:  # noqa: BLE001
            pass
    return report


def _hardware_faces() -> dict:
    """W5-1：uvc/hid/audio 硬件面能力申报（health 永不抛、不阻塞铁律）。

    只读缓存态：uvc/hid 的 ``device_info()`` 为纯读取（backend 未解析 =
    如实报 unresolved，不触发设备打开）；audio 读 ``_audio_state`` 缓存
    （未探测过 = 如实报未探测，不在探活路径上建 WASAPI 链）。
    """
    faces: dict = {}
    uvc = _controllers.get("uvc")
    if uvc is None:
        faces["uvc"] = {"initialized": False,
                        "reason": "uvc controller not assembled (capture-card surface unavailable)"}
    else:
        try:
            faces["uvc"] = {"initialized": True, **uvc.device_info()}
        except Exception:  # noqa: BLE001 —— health 绝不抛
            faces["uvc"] = {"initialized": True, "error": "hardware probe failed"}
    hid = _controllers.get("hid")
    if hid is None:
        faces["hid"] = {"initialized": False,
                        "reason": "hid controller not assembled (hid stick unavailable)"}
    else:
        try:
            faces["hid"] = {"initialized": True, **hid.device_info()}
        except Exception:  # noqa: BLE001 —— health 绝不抛
            faces["hid"] = {"initialized": True, "error": "hardware probe failed"}
    faces["audio"] = dict(_audio_state)
    return faces


def _hardware_faces_fallback(reason: str) -> dict:
    """有界硬件探测失败时保留诊断面键集，不泄露异常文本。"""
    faces: dict = {}
    uvc = _controllers.get("uvc")
    hid = _controllers.get("hid")
    faces["uvc"] = (
        {"initialized": True, "error": reason}
        if uvc is not None else
        {"initialized": False, "reason": "uvc controller not assembled (capture-card surface unavailable)"}
    )
    faces["hid"] = (
        {"initialized": True, "error": reason}
        if hid is not None else
        {"initialized": False, "reason": "hid controller not assembled (hid stick unavailable)"}
    )
    faces["audio"] = dict(_audio_state)
    return faces


async def _hardware_faces_bounded() -> dict:
    """health 硬件面只读硬预算；超时/忙/异常固定降级，取消仍传播。"""
    try:
        return await run_in_bounded(
            DEVICE_POOL, _hardware_faces, timeout_s=_hardware_timeout_s(),
        )
    except asyncio.TimeoutError:
        return _hardware_faces_fallback("hardware probe timed out")
    except PhysicalError as e:
        reason = "hardware probe busy" if e.kind is ErrorKind.BUSY else "hardware probe failed"
        return _hardware_faces_fallback(reason)
    except Exception:
        return _hardware_faces_fallback("hardware probe failed")


async def _health_screen_face(screen_ctrl: ScreenCapture) -> dict:
    """读取健康面中的屏幕尺寸。

    这个读取与 surface 和 hardware 两个健康面互不依赖。单独封装后，
    /health 可以并行收集三者，同时保持原有的诚实降级语义。
    """
    try:
        return await screen_ctrl.get_screen_size()
    except asyncio.TimeoutError:
        return {"error": "get_screen_size timed out"}
    except PhysicalError as e:
        return {"error": e.detail}
    except Exception:
        return {"error": "get_screen_size failed"}


# ─── ΤΕΛ-6（D-G28②）：DPI 像素域契约的 /health 申报（ΠΑΝ-81 诊断面接线）───
# pixel_domain_report() 已由 dpi.py 导出（screen.py 再导出 canonical 面），本处
# 是 DEBTS D-G28② 登记的 /health 接线义务的兑现。纪律：
#   · 30s TTL 缓存（surfaces 清单缓存同先例 —— /health 是高频探活端点，ctypes
#     探测链虽纯进程内零 IO，也不逐探活重跑；域漂移由 InputController 的
#     domain_epoch 缓存键独立执法，此处申报面允许 30s 滞后）；
#   · 绝不抛（health 铁律）：dpi 面故障 ⇒ 诚实 absent（{absent, reason}），
#     绝不谎报已统一、也绝不击穿探活。


_pixel_domain_cache: dict[str, Any] = {}
_PIXEL_DOMAIN_TTL_S = 30.0


def _pixel_domain_face() -> Any:
    """DPI 像素域申报（30s TTL 缓存；任何异常 ⇒ 诚实 absent，绝不抛）。"""
    now = time.monotonic()
    cached_at = _pixel_domain_cache.get("at")
    if isinstance(cached_at, (int, float)) and now - float(cached_at) < _PIXEL_DOMAIN_TTL_S:
        return _pixel_domain_cache.get("report")
    try:
        from .dpi import pixel_domain_report  # canonical 路径（screen.py 仅再导出）

        report: Any = pixel_domain_report()
    except Exception as e:  # noqa: BLE001 —— health 绝不抛
        report = {"absent": True, "reason": f"{type(e).__name__}: {e}"}
    _pixel_domain_cache.clear()
    _pixel_domain_cache["at"] = now
    _pixel_domain_cache["report"] = report
    return report


# ─── /v1/health：探活（无需 Cap Token，由 auth.allow_no_token_endpoints 放行）───


def execution_features(config: AppConfig) -> dict[str, bool]:
    """One manifest for discovery and the final pre-dispatch check."""
    return {
        "double_click": True,
        "pointer_modifiers": True,
        "expected_geometry": True,
        "expected_window_identity": True,
        "expected_control_identity": sys.platform == "win32" and config.funnel.l1_backend != "disabled",
        "region_hash_v2": True,
        "frame_evidence_hash": True,
        "click_frame_check": True,
        "frame_text": config.funnel.l2_backend != "disabled",
        "surface_routing": True,
        "display_selection": True,
        "atomic_dry_run": True,
        "atomic_deadline": True,
        "input_holds": True,
        "effective_hotkey_snapshot": True,
        "ui_tree_source": True,
        "ui_tree_surface": True,
        "uia_value_verification": True,
        "guarded_edit": sys.platform == "win32" and config.funnel.l1_backend != "disabled",
        "guarded_edit_anchor": sys.platform == "win32" and config.funnel.l1_backend != "disabled",
    }


@router.get("/health")
async def health(nonce: str | None = None) -> dict:
    """健康检查 —— 返回服务能力声明。

    无需认证（``allow_no_token_endpoints``）；用于 Node 端启动期探活。

    纪元 Σ：nonce 质询应答式身份证明 —— ``nonce`` query 参数在场且非空时，
    用共享密钥对其做 HMAC-SHA256 回签（``data['proof']``）。Node 端验签即证
    应答者持有本回合密钥 —— 占坑者无密钥即现形（根治 Windows Python 启动器
    re-exec 形态下「spawn pid ≠ 上报 pid」被误判 port_squatted 的盲区）。
    回签不泄密钥（HMAC 单向），/health 仍免鉴权（nonce 本身就是挑战）。
    老版 Node 端不发 nonce ⇒ 无 proof 字段，走既有 pid 判定（向后兼容）。
    """
    import os
    import sys
    import platform

    input_ctrl: InputController = _get("input")
    screen_ctrl: ScreenCapture = _get("screen")
    window_ctrl: WindowManager = _get("window")
    config: AppConfig = _get("config")

    # J 纪元修正：screen 字段必须与 TS 契约 HealthInfo.screen 对齐
    # （``{width,height}`` 或 ``{error}``）。三张只读健康面彼此独立，
    # 并行收集可避免屏幕读取、显示器枚举和硬件缓存探测形成串行冷启动链。
    screen_info, surfaces_report, hardware_faces = await asyncio.gather(
        _health_screen_face(screen_ctrl),
        _surfaces_report(),
        _hardware_faces_bounded(),
    )

    data = {
        "status": "ok",
        # 纪元 Δ：进程身份证明 —— Node 端探活从「2xx 即收」升级为包体校验，
        # 用本 pid 判定应答者确为 spawn 的子进程（端口占坑者给不出吻合 pid）。
        # 老版本 Node 端忽略此字段，向后兼容。Σ 纪元：启动器 re-exec 形态下
        # 此 pid 会漂移 —— 由上方 nonce 回签兜底（密钥持有即自己人）。
        "pid": os.getpid(),
        # Ω 纪元（Ω-0）：版本号语义文档化 —— 此处是**能力版本闸门**（收养方
        # adoptExisting 按它裁决旧服务是否可收养），非包版本（pyproject 0.1.0）
        # 亦非插件版本（package.json 1.0.0）。0.5.0：/v1/hit_test_batch 入伍；
        # 0.6.0（Ψ-1）：/v1/wait_stable 入伍（settle 轮询下沉）；
        # 0.7.0（Φ-3）：/v1/action 入伍（动作-证据原子化，3 往返坍缩为 1）；
        # 0.8.0（Σ-1/Σ-2）：type_text/drag_mouse 入原子白名单 +
        # want_region_hash2 双区域通道（Y-4 输运三元组单往返完备）。
        # 0.9.0（M2 批次四）：判稳增量采样（settle_region 裁剪域轮询 +
        # 证据帧全屏域）/ L1 预算深树（deep_l1）/ L3 remote-openai 泛化
        #（多 provider + 失败预算）。
        # 0.10.0：跨动作输入保持租约（OSWorld KEY/MOUSE DOWN/UP 语义）。
        # 融合注记：远程线设备面（executors/hid/uvc/android/audio）为 additive
        # 能力，不改既有契约；本地能力版本高于远程 0.4.0。
        "version": "0.10.0",
        "platform": sys.platform,
        "python": platform.python_version(),
        "screen": screen_info,
        # W4-5 移动 Surface：能力申报 —— host 显示器 + android 设备统一入列
        # 虚拟显示器（surface id 方言）。android 部分读缓存（health 高频探活
        # 不得每次都跑 adb 子进程 —— 30s 清单缓存 / /v1devices 现场探测）。
        "surfaces": surfaces_report,
        # W5-1（W4-6/W4-8 落盘）：L2 零 API 设备面 + 声学通道的能力申报 ——
        # 读缓存态（backend/frames/已探测事实），不触发任何设备打开或建链。
        "hardware": hardware_faces,
        # ΤΕΛ-6（D-G28②）：DPI 像素域契约申报（additive 新键，30s TTL 缓存，
        # 故障诚实 absent —— Node 端/运维可观测「物理像素契约是否成立」，
        # 此前只能读源码自证）。
        "pixel_domain": _pixel_domain_face(),
        # J 纪元修正：capabilities 语义撞名 —— 旧实现返回控制器名列表，
        # 与 auth.ALL_CAPS 的能力位图语义冲突，误导 Node 端 CapabilityCache。
        # 现在 capabilities = 能力位图；控制器清单另立 controllers 字段。
        "capabilities": list(ALL_CAPS),
        "controllers": list(_controllers.keys()),
        "switch_window_method": window_ctrl.method(),
        "ui_funnel": {
            "l1_tree": "available" if config.funnel.l1_backend != "disabled" else "unavailable",
            "l2_ocr": "available" if config.funnel.l2_backend != "disabled" else "unavailable",
            "l3_vlm": config.funnel.l3_backend,
            "l3_arbitration_enabled": config.funnel.arbitration_enabled,
        },
        "screenshot_transport": config.screenshot.transport,
        # 显式执行契约：旧服务即使沿用 0.9.0 版本号，也不会谎报这些新增语义。
        "execution_features": execution_features(config),
        "dispatch_feature_check": config.auth.dispatch_fencing,
        # A random process epoch is deliberately separate from Cap Token. It
        # fences stale clients after service restart without granting action
        # capability to anyone who can read the unauthenticated health probe.
        "dispatch_fencing": config.auth.dispatch_fencing,
        "dispatch_fence_epoch": _dispatch_fence_epoch if config.auth.dispatch_fencing else None,
        "auth": {
            # ΠΑΝ-128: 平台判定改走 attest_pid_supported()（linux/win32 —— F1-7
            # ΠΑΝ-27 起 Windows 也具备真实内核信号，旧 ``sys.platform == "linux"``
            # 把武装态误报为关）。attestation_mode 为 additive 新键：诚实形态
            # 申报（proc_*/win_* = 真实信号；loopback_hmac_only = 降级）。
            "pid_attestation": config.auth.enable_pid_attestation and attest_pid_supported(),
            "attestation_mode": attestation_mode() if config.auth.enable_pid_attestation else "disabled",
            "capability_token": True,
        },
    }

    # 纪元 Σ：质询应答 —— 密钥缺席 / 任何异常 ⇒ 无 proof（Node 端退回 pid
    # 判定）；health 绝不抛（异常诚实第二条）。
    if nonce:
        try:
            from .server import _app_state  # 运行期延迟导入：server 顶层导入 routes，模块级互导成环
            key = _app_state.get("key")
            if isinstance(key, (bytes, bytearray)):
                data["proof"] = hmac.new(bytes(key), nonce.encode("utf-8"), hashlib.sha256).hexdigest()
        except Exception:  # noqa: BLE001
            pass

    return success(data)


# ─── 动作端点（safe_call 包裹）───


async def _assert_pointer_geometry(expected: ExpectedScreenGeometry | None) -> None:
    if expected is None:
        return
    from .atomic import _assert_expected_geometry

    await _assert_expected_geometry(_get("screen"), expected.model_dump(by_alias=True))


def _pointer_geometry_options(req: ClickRequest | DragRequest) -> dict:
    if req.expected_geometry is None:
        return {}
    return {"before_dispatch": lambda: _assert_pointer_geometry(req.expected_geometry)}


def _expected_window_options(expected_window_id: str | None) -> dict:
    return {} if expected_window_id is None else {"expected_window_id": expected_window_id}


@router.post("/click_mouse")
@safe_call
async def click_mouse(req: ClickRequest, request: Request = None) -> dict:
    return await _legacy_action(request, lambda: _click_mouse(req))


async def _click_mouse(req: ClickRequest) -> dict:
    modifier_options = {"modifiers": req.modifiers} if req.modifiers else {}
    geometry_options = _pointer_geometry_options(req)
    window_options = _expected_window_options(req.expected_window_id)
    if req.expected_click_frame is not None:
        if req.surface is not None or req.expected_geometry is None:
            raise PhysicalError(ErrorKind.INVALID_ARGS, "click frame requires primary screen geometry", delivery="not_sent")
        screen = _get("screen")
        ordinary = req.button == "left" and req.click_count == 1 and not req.modifiers
        geometry_options["check_frame"] = lambda x, y, size: screen.check_click_frame(
            req.expected_click_frame, x, y, size, ordinary=ordinary,
        )
    if req.expected_control_token is not None:
        if req.expected_window_id is None or _get("config").funnel.l1_backend == "disabled":
            raise PhysicalError(ErrorKind.INVALID_ARGS, "control guard requires a window and UIA", delivery="not_sent")
        window_options = {**window_options, "expected_control_token": req.expected_control_token}
    # W4-5：surface 路由 —— android → adb input tap/长按；host:<i> → 坐标
    # 换算到目标显示器后走主机 pyautogui；None → 主机现状（字节兼容）。
    if req.surface is not None:
        kind, key = parse_surface_id(req.surface)
        if kind == "android":
            if req.expected_geometry is not None:
                raise PhysicalError(
                    ErrorKind.INVALID_ARGS,
                    "expected_geometry is only valid for host pointer actions",
                )
            if req.modifiers:
                raise PhysicalError(
                    ErrorKind.INVALID_ARGS,
                    "modified pointer actions are unsupported on Android surfaces",
                )
            if req.expected_window_id is not None:
                raise PhysicalError(
                    ErrorKind.INVALID_ARGS,
                    "expected_window_id is only valid for Windows host clicks",
                    delivery="not_sent",
                )
            android = _android_ctrl()
            return await _run_android(
                android.tap, str(key), req.x, req.y, req.button, req.click_count, req.dry_run,
            )
        x, y, note = await _host_remap(int(key), req.x, req.y)  # type: ignore[arg-type]
        ctrl: InputController = _get("input")
        return _with_surface(
            await ctrl.click(
                x, y, req.button, req.click_count,
                dry_run=req.dry_run, **modifier_options, **geometry_options, **window_options,
            ), req.surface, note,
        )
    ctrl = _get("input")
    return await ctrl.click(
        req.x, req.y, req.button, req.click_count,
        dry_run=req.dry_run, **modifier_options, **geometry_options, **window_options,
    )


class InspectFieldsRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    expected_window_id: str = Field(max_length=32)
    fields: list[EditTarget] = Field(min_length=1, max_length=8)


class TypeFieldRequest(TypeRequest):
    model_config = ConfigDict(extra="forbid", strict=True)
    expected_window_id: str = Field(max_length=32)
    expected_field: str = Field(pattern=r"^[0-9a-f]{64}$")
    expected_anchor: EditAnchor | None = None
    text: str = Field(min_length=1, max_length=128, repr=False)


@router.post("/inspect_fields")
@safe_call
async def inspect_edit_fields(req: InspectFieldsRequest) -> dict:
    from .input import _assert_expected_window_id

    if sys.platform != "win32" or _get("config").funnel.l1_backend == "disabled":
        return {"available": False}
    width, height = await _get("input").get_screen_size()

    def read():
        _assert_expected_window_id(req.expected_window_id)
        result = inspect_fields(req.expected_window_id, req.fields, width, height)
        _assert_expected_window_id(req.expected_window_id)
        return result

    return await run_in_if_idle_bounded(UIA_POOL, read, timeout_s=UIA_READ_TIMEOUT_S)


@router.post("/type_field")
@safe_call
async def type_field(req: TypeFieldRequest, request: Request = None) -> dict:
    if (sys.platform != "win32" or _get("config").funnel.l1_backend == "disabled"
            or req.surface not in (None, "host:0") or req.clear_first or not req.verify_value):
        raise PhysicalError(ErrorKind.INVALID_ARGS, "invalid field input", delivery="not_sent")
    return await _legacy_action(request, lambda: _get("input").type_text(
        req.text, False, dry_run=req.dry_run, expected_window_id=req.expected_window_id,
        verify_value=True, expected_field=req.expected_field,
        **({"expected_anchor": req.expected_anchor} if req.expected_anchor is not None else {}),
    ))


@router.post("/type_text")
@safe_call
async def type_text(req: TypeRequest, request: Request = None) -> dict:
    return await _legacy_action(request, lambda: _type_text(req))


async def _type_text(req: TypeRequest) -> dict:
    window_options = _expected_window_options(req.expected_window_id)
    if req.surface is not None:
        kind, key = parse_surface_id(req.surface)
        if kind == "android":
            if req.expected_window_id is not None:
                raise PhysicalError(
                    ErrorKind.INVALID_ARGS,
                    "expected_window_id is only valid for Windows host text input",
                    delivery="not_sent",
                )
            if req.verify_value:
                raise PhysicalError(
                    ErrorKind.INVALID_ARGS,
                    "UIA focus value verification is only supported on host text input",
                    delivery="not_sent",
                )
            android = _android_ctrl()
            return await _run_android(
                android.type_text, str(key), req.text, req.clear_first, req.dry_run,
            )
        x, y, note = await _host_remap(int(key), 0.5, 0.5)  # type: ignore[arg-type]
        del x, y  # 打字与坐标无关；host:<i> 只需校验索引合法并如实降级申报
        ctrl: InputController = _get("input")
        verify_options = {"verify_value": True} if req.verify_value else {}
        return _with_surface(
            await ctrl.type_text(
                req.text, req.clear_first, dry_run=req.dry_run,
                **verify_options, **window_options,
            ),
            req.surface, note,
        )
    ctrl = _get("input")
    verify_options = {"verify_value": True} if req.verify_value else {}
    return await ctrl.type_text(
        req.text, req.clear_first, dry_run=req.dry_run,
        **verify_options, **window_options,
    )


@router.post("/scroll_page")
@safe_call
async def scroll_page(req: ScrollRequest, request: Request = None) -> dict:
    return await _legacy_action(request, lambda: _scroll_page(req))


async def _scroll_page(req: ScrollRequest) -> dict:
    if req.surface is not None:
        kind, key = parse_surface_id(req.surface)
        if kind == "android":
            android = _android_ctrl()
            return await _run_android(
                android.scroll, str(key), req.direction, req.amount, req.dry_run,
            )
        _x, _y, note = await _host_remap(int(key), 0.5, 0.5)  # type: ignore[arg-type]
        ctrl: InputController = _get("input")
        return _with_surface(
            await ctrl.scroll(req.direction, req.amount, dry_run=req.dry_run),
            req.surface, note,
        )
    ctrl = _get("input")
    return await ctrl.scroll(req.direction, req.amount, dry_run=req.dry_run)


@router.post("/press_hotkey")
@safe_call
async def press_hotkey(req: HotkeyRequest, request: Request = None) -> dict:
    return await _legacy_action(request, lambda: _press_hotkey(req))


async def _press_hotkey(req: HotkeyRequest) -> dict:
    window_options = _expected_window_options(req.expected_window_id)
    if req.surface is not None:
        kind, key = parse_surface_id(req.surface)
        if kind == "android":
            if req.expected_window_id is not None:
                raise PhysicalError(
                    ErrorKind.INVALID_ARGS,
                    "expected_window_id is only valid for Windows host hotkeys",
                    delivery="not_sent",
                )
            android = _android_ctrl()
            return await _run_android(android.key, str(key), req.keys, req.dry_run)
        _x, _y, note = await _host_remap(int(key), 0.5, 0.5)  # type: ignore[arg-type]
        ctrl: InputController = _get("input")
        return _with_surface(
            await ctrl.press_hotkey(
                req.keys, dry_run=req.dry_run,
                expected_effective_keys=req.expected_effective_keys, **window_options,
            ), req.surface, note,
        )
    ctrl = _get("input")
    return await ctrl.press_hotkey(
        req.keys, dry_run=req.dry_run,
        expected_effective_keys=req.expected_effective_keys, **window_options,
    )


@router.post("/hold_key")
@safe_call
async def hold_key(req: HoldKeyRequest, request: Request = None) -> dict:
    if req.surface is not None:
        raise PhysicalError(
            ErrorKind.INVALID_ARGS,
            "input holds are host-only; per-surface cross-action holds are unsupported",
            delivery="not_sent",
        )
    ctrl: InputController = _get("input")
    return await _legacy_action(
        request, lambda: ctrl.hold_key(req.key, req.ttl_ms, dry_run=req.dry_run),
    )


@router.post("/hold_mouse")
@safe_call
async def hold_mouse(req: HoldMouseRequest, request: Request = None) -> dict:
    if req.surface is not None:
        raise PhysicalError(
            ErrorKind.INVALID_ARGS,
            "input holds are host-only; per-surface cross-action holds are unsupported",
            delivery="not_sent",
        )
    ctrl: InputController = _get("input")
    return await _legacy_action(
        request, lambda: ctrl.hold_mouse(req.button, req.ttl_ms, dry_run=req.dry_run),
    )


@router.post("/release_hold")
@safe_call
async def release_hold(req: ReleaseHoldRequest, request: Request = None) -> dict:
    ctrl: InputController = _get("input")
    return await _legacy_action(request, lambda: ctrl.release_hold(req.hold_id))


@router.post("/release_all_holds")
@safe_call
async def release_all_holds(req: ReleaseAllHoldsRequest, request: Request = None) -> dict:
    ctrl: InputController = _get("input")
    result = await _legacy_action(request, lambda: ctrl.release_all_holds(req.reason))
    return {**result, "hold_ids": sorted(result["hold_ids"])}


@router.get("/input_holds")
@safe_call
async def input_holds(request: Request = None) -> dict:
    ctrl: InputController = _get("input")
    return await _legacy_action(request, lambda: ctrl.active_holds())


@router.get("/input_hold_audit")
@safe_call
async def input_hold_audit(request: Request = None) -> dict:
    ctrl: InputController = _get("input")
    return await _legacy_action(request, lambda: ctrl.hold_audit())


@router.post("/drag_mouse")
@safe_call
async def drag_mouse(req: DragRequest, request: Request = None) -> dict:
    return await _legacy_action(request, lambda: _drag_mouse(req))


async def _drag_mouse(req: DragRequest) -> dict:
    modifier_options = {"modifiers": req.modifiers} if req.modifiers else {}
    geometry_options = _pointer_geometry_options(req)
    window_options = _expected_window_options(req.expected_window_id)
    if req.surface is not None:
        kind, key = parse_surface_id(req.surface)
        if kind == "android":
            if req.expected_geometry is not None:
                raise PhysicalError(
                    ErrorKind.INVALID_ARGS,
                    "expected_geometry is only valid for host pointer actions",
                )
            if req.modifiers:
                raise PhysicalError(
                    ErrorKind.INVALID_ARGS,
                    "modified pointer actions are unsupported on Android surfaces",
                )
            if req.expected_window_id is not None:
                raise PhysicalError(
                    ErrorKind.INVALID_ARGS,
                    "expected_window_id is only valid for Windows host drags",
                    delivery="not_sent",
                )
            android = _android_ctrl()
            return await _run_android(
                android.drag, str(key), req.start.model_dump(), req.end.model_dump(), None, req.dry_run
            )
        ctrl: InputController = _get("input")
        sx, sy, note = await _host_remap(int(key), req.start.x, req.start.y)
        ex, ey, _n = await _host_remap(int(key), req.end.x, req.end.y)
        return _with_surface(
            await ctrl.drag(
                {"x": sx, "y": sy}, {"x": ex, "y": ey},
                dry_run=req.dry_run, **modifier_options, **geometry_options, **window_options,
            ),
            req.surface, note,
        )
    ctrl = _get("input")
    return await ctrl.drag(
        req.start.model_dump(), req.end.model_dump(),
        dry_run=req.dry_run, **modifier_options, **geometry_options, **window_options,
    )


@router.post("/move_mouse")
@safe_call
async def move_mouse(req: MoveRequest, request: Request = None) -> dict:
    return await _legacy_action(request, lambda: _move_mouse(req))


async def _move_mouse(req: MoveRequest) -> dict:
    """移动鼠标到归一化坐标（不点击）。

    Z-1 世界行动引擎：探针悬停 → 读光标形态 → 观察悬停重绘 → 复位。
    独立成端点（而非复用 click）是因为探针需要「移动但绝不按下」的
    零破坏语义 —— 复用 click 路径总有一天会带上按钮参数穿进来。

    W4-5：android surface ⇒ 诚实拒绝（触屏无「悬停不按下」概念 ——
    input swipe/motionevent 都会留下按压痕迹，伪装悬停 = 谎报）。
    """
    if req.surface is not None:
        kind, _key = parse_surface_id(req.surface)
        if kind == "android":
            raise PhysicalError(
                ErrorKind.INVALID_ARGS,
                "move_mouse unsupported on android surface: touch input has no "
                "hover-without-press semantics (honest refusal, no emulation)",
            )
        x, y, note = await _host_remap(int(_key), req.x, req.y)  # type: ignore[arg-type]
        ctrl: InputController = _get("input")
        return _with_surface(
            await ctrl.move(x, y, duration_ms=req.duration_ms, dry_run=req.dry_run),
            req.surface, note,
        )
    ctrl = _get("input")
    return await ctrl.move(req.x, req.y, duration_ms=req.duration_ms, dry_run=req.dry_run)


@router.post("/take_screenshot")
@safe_call
async def take_screenshot(req: ScreenshotRequest) -> dict:
    """截屏 → 写入 shm → 返回 ShmHandle 元数据。

    零字节图像传输（shm 模式）；base64 模式才内联数据。
    gate 命中（屏幕未变）时无 handle，响应携带 ``unchanged=true``。
    """
    screen_ctrl: ScreenCapture = _get("screen")
    region_dict = req.region.model_dump() if req.region else None
    # R32（任务栏自动隐藏方差收口）：主屏缺省捕获捎带任务栏地真笔记 —— 仅病态
    #（auto-hide 且当前不在屏）才附键；display/surface 参数化捕获（坐标系非主屏）
    # 与一切非病态/通道缺席 ⇒ 零新键（兼容铁律 + token 经济，taskbar.py 同注）。
    tb_note = (
        await _hidden_taskbar_note_bounded()
        if req.display is None and req.surface is None
        else None
    )
    capture_scope = {}
    if req.exact_frame_ref is not None and req.capture_window_id is None:
        capture_scope["exact_frame_ref"] = req.exact_frame_ref
    if (req.capture_window_id and req.display is None and req.surface is None
            and _control_backend_enabled()):
        capture_scope["capture_window"] = parse_win32_window_id(req.capture_window_id)
    handle, extras = await screen_ctrl.capture(
        req.format, req.quality, region_dict, **capture_scope,
        overlay=req.overlay, max_width=req.max_width, upscale=req.upscale,
        want_hashes=req.want_hashes, want_region_hash=req.want_region_hash,
        gate=req.gate, keep_frame=req.keep_frame, keep_evidence=req.keep_evidence,
        meta_only=req.meta_only,
        want_salience=req.want_salience,
        display=req.display,
        surface=req.surface,
    )
    if handle is None:
        # captured_at 单位与 ShmHandle 对齐（unix 毫秒 —— 旧实现误用秒级 time.time()，
        # 同字段在 gate/meta_only 路径与 handle 路径间单位漂移）
        return success({**extras, "transport": "none", "name": "", "size": 0,
                        "shape": [0, 0, 0], "dtype": "", "stride": 0,
                        "format": "", "width": 0, "height": 0,
                        "captured_at": int(time.time() * 1000), "image_base64": "",
                        **({"taskbar": tb_note} if tb_note else {})})
    return {
        "transport": handle.transport,
        "name": handle.name,
        "size": handle.size,
        "shape": list(handle.shape),
        "dtype": handle.dtype,
        "stride": handle.stride,
        "format": handle.format,
        "width": handle.width,
        "height": handle.height,
        "captured_at": handle.captured_at,
        # 仅 base64 模式才有 base64_data；shm/mmap-file 模式为空字符串
        "image_base64": handle.base64_data if handle.transport == "base64" else "",
        **({"taskbar": tb_note} if tb_note else {}),
        **extras,
    }


@router.post("/wait_stable")
@safe_call
async def wait_stable(req: WaitStableRequest) -> dict:
    """Ψ 纪元（Ψ-1）：settle 轮询下沉 —— 脊髓就地等待屏幕稳定。

    无图像字节返回（纯指纹信封）：稳定帧的 dhash/phash/region_dhash/frame_id
    即验证栈所需的一切。旧 Node 端轮询的 N+1 次跨进程往返坍缩为本端点 1 次。
    """
    screen_ctrl: ScreenCapture = _get("screen")
    try:
        async with asyncio.timeout(req.timeout_ms / 1000.0):
            return success(await screen_ctrl.wait_stable(
                poll_ms=req.poll_ms, max_wait_ms=req.max_wait_ms,
                tolerance=req.tolerance,
                want_region_hash=req.want_region_hash, keep_frame=req.keep_frame,
            ))
    except TimeoutError:
        raise PhysicalError(
            ErrorKind.ACTION_TIMEOUT, "wait stable exceeded total timeout budget",
        ) from None


class WaitChangeRequest(BaseModel):
    """感-4：事件源请求 —— 参考指纹缺席 = 首帧握手"""
    reference_dhash: str | None = None
    min_distance: int = 4
    timeout_ms: int = 5000
    poll_ms: int = 250
    request_timeout_ms: int = Field(default=15_000, ge=1, strict=True)


class AtomicActionRequest(BaseModel):
    """Φ 纪元（Φ-3）→ Σ 纪元（Σ 统合）：动作-证据原子请求 —— 脑端一条指令，
    脊髓同锁完成 前帧→动作→判稳→证据帧。动词白名单与参数域见
    atomic._verb_args（Σ 后五动词全编）。"""

    verb: Literal["click_mouse", "scroll_page", "press_hotkey", "type_text", "drag_mouse"]
    params: dict[str, Any] = Field(default_factory=dict)
    poll_ms: int = Field(default=150, ge=10, le=2000)
    max_wait_ms: int = Field(default=1200, ge=10, le=10_000)
    timeout_ms: int = Field(default=15_000, ge=1)
    tolerance: int = Field(default=1, ge=0, le=8)
    want_region_hash: dict | None = None
    # Σ-2：第二区域（拖拽终点）—— Y-4 输运三元组的协议载体（0.8.0）
    want_region_hash2: dict | None = None
    keep_frame: bool = True
    expected_geometry: ExpectedScreenGeometry | None = None
    expected_effective_keys: list[str] | None = Field(default=None, min_length=1, max_length=13)

    @model_validator(mode="after")
    def validate_effective_hotkey_snapshot(self) -> "AtomicActionRequest":
        if self.expected_effective_keys is not None:
            if self.verb != "press_hotkey":
                raise ValueError("expected_effective_keys is only valid for press_hotkey")
            if any(not key for key in self.expected_effective_keys):
                raise ValueError("expected_effective_keys must contain non-empty key names")
        return self


@router.post("/wait_change")
@safe_call
async def wait_change(req: WaitChangeRequest) -> dict:
    """感-4（0.9.x）：事件源 —— 阻塞等待屏幕偏离参考指纹（推语义）。

    与 wait_stable 对偶：那个等「世界安静」，这个等「世界开口」。
    观察者（Node 侧 ScreenWatcher）循环调用即可获得 <=poll_ms 的变化
    通知，空闲成本恒定（meta-only，无编码无传输）。
    """
    screen_ctrl: ScreenCapture = _get("screen")
    try:
        async with asyncio.timeout(req.request_timeout_ms / 1000.0):
            return success(await screen_ctrl.wait_change(
                reference_dhash=req.reference_dhash,
                min_distance=req.min_distance,
                timeout_ms=req.timeout_ms,
                poll_ms=req.poll_ms,
            ))
    except TimeoutError:
        raise PhysicalError(
            ErrorKind.ACTION_TIMEOUT, "wait change exceeded total timeout budget",
        ) from None


async def _wait_client_disconnect(request: Request) -> None:
    while True:
        message = await request.receive()
        if message["type"] == "http.disconnect":
            return


async def _legacy_action(request: Request | None, operation: Callable[[], Awaitable[dict]]) -> dict:
    if request is None:
        return await operation()
    config = _controllers.get("config")
    timeout_ms = config.actions.step_timeout_ms if config is not None else ActionConfig().step_timeout_ms
    return await _with_atomic_deadline(
        request, operation(), timeout_ms, "legacy action",
    )


_deadline_tasks: set[asyncio.Task] = set()


def _consume_deadline_task(task: asyncio.Task) -> None:
    """后台 drain 的迟到结果/异常必须取走，且不能反向击穿请求路径。"""
    _deadline_tasks.discard(task)
    if task.cancelled():
        return
    try:
        task.exception()
    except BaseException:
        pass


def _cancel_and_detach(task: asyncio.Task) -> None:
    """取消任务但不等待 drain；物理锁由动作自身持有到原生写真正结算。"""
    if not task.done():
        task.cancel()
    _deadline_tasks.add(task)
    task.add_done_callback(_consume_deadline_task)


async def _with_atomic_deadline(
    request: Request,
    operation: Awaitable[dict],
    timeout_ms: int,
    operation_name: str = "atomic action",
) -> dict:
    remaining = timeout_ms / 1000.0
    scope = getattr(request, "scope", None)
    deadline = scope.get("dsh.dispatch_deadline") if isinstance(scope, dict) else None
    if deadline is not None:
        now = time.monotonic()
        deadline = min(deadline, now + remaining)
        remaining = deadline - now
        if remaining <= 0:
            # All route callers pass a not-yet-started coroutine.
            if asyncio.iscoroutine(operation):
                operation.close()
            raise PhysicalError(ErrorKind.ACTION_TIMEOUT, "dispatch budget expired before start", delivery="not_sent")
    # create_task inherits this request's context. Neither the disconnect
    # watcher nor the caller (including subsequent cleanup) owns the budget.
    if deadline is None:
        task = asyncio.create_task(operation)
    else:
        token = current_budget.set(DispatchBudget(deadline))
        try:
            task = asyncio.create_task(operation)
        finally:
            current_budget.reset(token)
    disconnect = asyncio.create_task(_wait_client_disconnect(request))
    try:
        done, _ = await asyncio.wait(
            (task, disconnect),
            timeout=remaining,
            return_when=asyncio.FIRST_COMPLETED,
        )
        if task in done:
            return await task
        if disconnect in done:
            await disconnect
            raise asyncio.TimeoutError(f"{operation_name} client disconnected")
        raise asyncio.TimeoutError(f"{operation_name} exceeded total timeout budget")
    finally:
        # 物理写取消会 drain 正在运行的原生调用；这里只传递取消并让出一轮，
        # 绝不 gather 等待 drain，否则 hard deadline 仍可被卡死。后台任务由
        # _deadline_tasks 强引用，done callback 消费迟到异常。
        _cancel_and_detach(task)
        _cancel_and_detach(disconnect)
        await asyncio.sleep(0)


@router.post("/action")
@safe_call
async def action(req: AtomicActionRequest, request: Request) -> dict:
    """Φ 纪元（Φ-3 运动通路髓鞘化）→ Σ 纪元（Σ 统合）：一次往返的动作-证据原子。

    因果纯度：before 帧与物理动作在同一把 io_lock 临界区内背靠背配对 ——
    同服务的任何其他请求都无法插入两者之间。详见 ``atomic.py`` 模块注记。
    """
    from .atomic import _verb_args, run_atomic_action

    # 参数域先于控制器查找:非法 atomic 请求(含显式 surface/Android verify_value)
    # 必须在任何截屏、主机 UIA 或物理核心之前 fail-closed。
    _verb_args(req.verb, req.params)
    if req.verb == "click_mouse" and req.params.get("expected_control_token") is not None:
        if not req.params.get("expected_window_id") or _get("config").funnel.l1_backend == "disabled":
            raise PhysicalError(ErrorKind.INVALID_ARGS, "control guard requires a window and UIA", delivery="not_sent")
    screen_ctrl: ScreenCapture = _get("screen")
    input_ctrl: InputController = _get("input")
    return success(await _with_atomic_deadline(
        request,
        run_atomic_action(
            screen_ctrl, input_ctrl,
            verb=req.verb, params=req.params,
            poll_ms=req.poll_ms, max_wait_ms=req.max_wait_ms, tolerance=req.tolerance,
            want_region_hash=req.want_region_hash,
            want_region_hash2=req.want_region_hash2,
            keep_frame=req.keep_frame,
            expected_geometry=(
                req.expected_geometry.model_dump(by_alias=True, exclude_none=True)
                if req.expected_geometry is not None else None
            ),
            expected_effective_keys=req.expected_effective_keys,
        ),
        req.timeout_ms,
    ))


async def _read_ocr_body(req: Request) -> bytearray:
    body = bytearray()
    async for chunk in req.stream():
        if len(body) + len(chunk) > _OCR_MAX_BODY_BYTES:
            raise PhysicalError(ErrorKind.INVALID_ARGS, "OCR request body too large")
        body.extend(chunk)
    return body


async def _ocr_image_result(req: Request, lease: _OcrAdmissionLease) -> dict:
    body = await asyncio.wait_for(_read_ocr_body(req), _OCR_BODY_TIMEOUT_S)
    loop = asyncio.get_running_loop()
    deadline = loop.time() + _ocr_timeout_s()

    data, width, height, digest = await run_in_bounded(
        TREE_POOL, _decode_ocr_image, body, timeout_s=remaining_seconds(loop, deadline),
        on_abandon=lease.abandon, on_settled=lease.settled,
    )
    del body
    funnel_ctrl: UIFunnel = _get("funnel")
    elements, fault = await funnel_ctrl.l2.extract(
        data, timeout_s=remaining_seconds(loop, deadline),
        on_abandon=lease.abandon, on_settled=lease.settled,
    )
    if fault == "ocr timed out":
        raise asyncio.TimeoutError
    if fault is not None:
        raise PhysicalError(ErrorKind.OCR_UNAVAILABLE, "image OCR unavailable")
    return {"image_sha256": digest, "width": width, "height": height,
            "elements": [element.to_dict() for element in elements]}


class FrameTextRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    click_frame: str = Field(strict=True, pattern=r"^[0-9a-f]{32}$", max_length=32)
    keyword: str = Field(strict=True, min_length=1, max_length=120)
    row_label: str | None = Field(default=None, strict=True, min_length=1, max_length=120)
    card_label: str | None = Field(default=None, strict=True, min_length=1, max_length=120)
    expected_window_id: str | None = Field(default=None, strict=True, pattern=r"^win32:[1-9][0-9]{0,9}$")
    require_control: bool = Field(default=False, strict=True)

    @model_validator(mode="after")
    def exclusive_labels(self):
        if self.row_label is not None and self.card_label is not None:
            raise ValueError("choose one label")
        return self


def _visible_text_image(data: bytes, view: tuple[int, int, int, int]) -> bytes:
    from PIL import Image

    x0, y0, x1, y1 = view
    w, h = x1-x0, y1-y0
    scale = 2 if min(w, h) < 640 else 1
    if (min(x0, y0) < 0 or min(w, h) < 1 or max(w, h)*scale > _OCR_MAX_SIDE
            or w*h*scale*scale > _OCR_MAX_PIXELS):
        raise PhysicalError(ErrorKind.INVALID_ARGS, "unsupported view size")
    with Image.open(io.BytesIO(data)) as image:
        if image.width*image.height > _OCR_MAX_PIXELS or x1 > image.width or y1 > image.height:
            raise PhysicalError(ErrorKind.INVALID_ARGS, "unsupported frame size")
        if image.size != (w, h):
            out = io.BytesIO()
            image.crop(view).save(out, format="PNG")
            data = out.getvalue()
    if len(data) > _OCR_MAX_BYTES:
        raise PhysicalError(ErrorKind.INVALID_ARGS, "oversized OCR image")
    return data


def _control_backend_enabled() -> bool:
    funnel = getattr(_controllers.get("config"), "funnel", None)
    return sys.platform == "win32" and getattr(funnel, "l1_backend", None) in ("auto", "uiautomation")


async def _frame_control(req: FrameTextRequest, target, remaining, exposure):
    """A window comes from the earlier screenshot. A control is bound at lookup time."""
    from .frame_control import observe

    if not _control_backend_enabled():
        return None
    if req.expected_window_id is None and exposure is None:
        return None
    if not req.expected_window_id or exposure is None:
        return "conflict"
    hwnd = parse_win32_window_id(req.expected_window_id)
    try:
        def probe():
            if not exposure.matches(hwnd, *target.point):
                return "conflict"
            return observe(hwnd, *target.point, req.keyword)
        return await run_in_if_idle_bounded(
            UIA_POOL, probe,
            timeout_s=min(UIA_READ_TIMEOUT_S, remaining()),
        )
    except Exception:
        # Never downgrade a failed probe to an unguarded coordinate.
        return "conflict"


async def _frame_text_result(req: FrameTextRequest, lease: _OcrAdmissionLease) -> dict:
    from .frame_text import Candidate, corroborate, in_card, locate

    screen: ScreenCapture = _get("screen")
    fid, data, view, revision = screen.text_view(req.click_frame)
    loop = asyncio.get_running_loop()
    deadline = loop.time() + _ocr_timeout_s()

    def remaining() -> float:
        budget = deadline - loop.time()
        if budget <= 0:
            raise asyncio.TimeoutError
        return budget

    async def read(crop, image=None):
        if image is None:
            image = await inspect(_visible_text_image, data, crop)
        elements, fault = await _get("funnel").l2.extract(
            image, timeout_s=remaining(), on_abandon=lease.abandon, on_settled=lease.settled,
            full_labels=True,
        )
        if fault == "ocr timed out":
            raise asyncio.TimeoutError
        if fault is not None:
            raise PhysicalError(ErrorKind.OCR_UNAVAILABLE, "frame OCR unavailable")
        return elements

    response = dict(frame_id=fid, view=list(view))
    backend = _get("funnel").l2

    async def inspect(fn, *args):
        return await run_in_bounded(
            TREE_POOL, fn, *args, timeout_s=remaining(),
            on_abandon=lease.abandon, on_settled=lease.settled,
        )

    result = table = image = None
    if req.row_label is not None and getattr(backend, "backend", None) == "rapidocr":
        from .table_text import by_column, prepare, table_candidate

        image = await inspect(_visible_text_image, data, view)
        table = await inspect(prepare, image, view, req.keyword, req.row_label,
                              getattr(backend, "languages", []))
        if table is not None:
            await inspect(backend._ensure_engine)
            recognize = getattr(backend._engine, "text_recognizer", None)
            result = await inspect(by_column, table, view, req.keyword, req.row_label, recognize)

    if result is None:
        elements = await read(view, image)
        recognize = getattr(getattr(backend, "_engine", None), "text_recognizer", None)
        if req.card_label is not None:
            result = await inspect(in_card, data, view, elements, req.keyword, req.card_label, recognize)
        else:
            result = locate(elements, view, req.keyword, req.row_label)
            if table is not None and (isinstance(result, Candidate) or result in {
                    "owner_missing", "target_missing", "uncertain"}):
                refinement = await inspect(table_candidate, table, view, elements, req.keyword,
                                           req.row_label, recognize, result)
                if refinement is not None:
                    result = refinement
    if isinstance(result, Candidate) and result.checks:
        if not callable(recognize) or not await inspect(corroborate, data, result, recognize):
            for check in result.checks:
                crop = check.crop(view)
                if crop == view or not check.agrees(await read(crop), crop):
                    result = "uncertain"
                    break
    remaining()
    target = result.target if isinstance(result, Candidate) else None
    if target is not None:
        from dataclasses import replace
        from .frame_control import Control

        match = await _frame_control(req, target, remaining, screen.frame_exposure(fid))
        remaining()
        if isinstance(match, Control):
            target = replace(target, control=match)
            response["control_check"] = "bound"
        elif match is not None or req.require_control:
            result = "control_conflict" if match is not None else "control_unavailable"
            target = None
    key = screen.publish_text_target(req.click_frame, fid, revision, target)
    if target is None:
        return dict(response, status=result)
    # Return no OCR strings. This key expires on a new lookup, eviction, use or restart.
    return dict(response, status="located", point=list(target.point), target_frame=key)


@router.post("/frame_text")
@safe_call
async def frame_text(req: FrameTextRequest) -> dict:
    return await _admit_ocr(lambda lease: _frame_text_result(req, lease))


@router.post("/ocr_image")
@safe_call
async def ocr_image(req: Request) -> dict:
    return await _admit_ocr(lambda lease: _ocr_image_result(req, lease))


async def _admit_ocr(run: Callable[[_OcrAdmissionLease], Awaitable[dict]]) -> dict:
    if not _ocr_admission.acquire(blocking=False):
        raise PhysicalError(ErrorKind.BUSY, "image OCR capacity reached")
    lease = _OcrAdmissionLease(_ocr_admission)
    job = asyncio.create_task(run(lease))
    try:
        return await asyncio.shield(job)
    except asyncio.CancelledError:
        # Cancellation must not free capacity while native decoding or OCR still owns memory.
        while not job.done():
            try:
                await asyncio.shield(job)
            except asyncio.CancelledError:
                continue
            except Exception:
                break
        if not job.cancelled():
            job.exception()
        raise
    finally:
        lease.finish()


async def _get_ui_tree_impl(req: UiTreeRequest) -> dict:
    """UI 树读取 —— 反双盲仲裁漏斗。

    若需要 L2/L3，先经 ``ScreenCapture.capture_png_bytes`` 截屏（J 纪元修正：
    旧实现内联独立截屏代码 —— 不享受测试合成图降级，异常还被 ``pass`` 静默
    吞掉，fault 只会谎报下游 "no image bytes for OCR"）。

    ΠΑΝ-96（routes 侧可达部分）：``source`` 字段此前**收而不用**（声明
    tree/ocr/vlm 语义却恒走 ceiling 缺省 —— 契约谎言）。现在 source 作为
    ceiling 的**收紧**语义生效：tree→L1、ocr→L2、vlm→L3，与显式
    ``funnel_ceiling`` 取**较浅者**（min 语义：两者都只能收紧视野，不能
    互相放大 —— 客户端钉死 source="ocr" 的纯文本屏不再落到 L3 付费）。
    ``source="auto"``（缺省）+ ``funnel_ceiling="L3"``（缺省）⇒ L3 —— 旧
    客户端零回归。冲突计数的数学放宽（L2-only 不恒计冲突）与 arbitrate
    消费 l1/l2 证据的改造在 ui_tree.py（A 半辖域）—— 对接点见修复报告
    F3-2：``_align_elements`` 的 conflicts 计数与 ``L3VLMBackend.arbitrate``
    的 prompt 构造。
    """
    import sys

    funnel_ctrl: UIFunnel = _get("funnel")
    screen_ctrl: ScreenCapture = _get("screen")

    if req.window_id is not None:
        if platform.system() != "Windows":
            raise PhysicalError(
                ErrorKind.INVALID_STATE,
                "window-scoped UI tree is Windows-only",
            )
        if req.source != "tree":
            raise PhysicalError(
                ErrorKind.INVALID_STATE,
                "window-scoped UI tree currently requires source=tree",
            )
        parse_win32_window_id(req.window_id)

    region_dict = req.region.model_dump() if req.region else None
    display_rect: tuple[int, int, int, int] | None = None
    surface: str | None = None
    if req.surface is not None:
        kind, key = parse_surface_id(req.surface)
        if kind != "host" or platform.system() != "Windows":
            raise PhysicalError(
                ErrorKind.INVALID_STATE,
                "explicit surface UI tree identity is unsupported for this target; "
                "cross-screen structural identity is Windows-only and Android has no tree source",
            )
        if req.source != "tree":
            raise PhysicalError(
                ErrorKind.INVALID_STATE,
                "explicit surface UI tree currently requires source=tree",
            )
        displays = await list_displays(screen_ctrl)
        index = int(key)
        if index >= len(displays):
            raise PhysicalError(
                ErrorKind.INVALID_ARGS,
                f"invalid surface host:{index}: {len(displays)} display(s) enumerated",
            )
        display = displays[index]
        display_rect = (
            int(display["x"]), int(display["y"]),
            int(display["width"]), int(display["height"]),
        )
        if display_rect[2] <= 0 or display_rect[3] <= 0:
            raise PhysicalError(ErrorKind.INVALID_STATE, "surface display has invalid geometry")
        surface = f"host:{index}"

    # ΠΑΝ-96：source → ceiling 收紧（min 语义，见 docstring）；auto = L3 不收紧
    _SRC_CEILING = {"tree": 0, "ocr": 1, "vlm": 2, "auto": 2}
    _CEILING_NAMES = ("L1", "L2", "L3")
    ceiling = _CEILING_NAMES[
        min(_SRC_CEILING[req.source], _CEILING_NAMES.index(req.funnel_ceiling))
    ]

    # 若需要 L2/L3，先截屏（走 ScreenCapture 统一路径，含测试降级）
    screenshot_bytes: bytes | None = None
    if ceiling in ("L2", "L3"):
        try:
            screenshot_bytes, _, _ = await screen_ctrl.capture_png_bytes(region_dict)
        except asyncio.TimeoutError:
            raise
        except PhysicalError as e:
            # 截屏失败：L1 仍可尝试，L2/L3 降级 —— 但必须留下真实原因
            print(f"[warn] get_ui_tree screenshot failed: {e.detail}", file=sys.stderr)
        except Exception as e:  # noqa: BLE001
            print(f"[warn] get_ui_tree screenshot failed: {e}", file=sys.stderr)

    # 无 surface 保持主屏分母；显式 surface 使用同一枚举事实源的目标屏尺寸。
    screen_size: tuple[int, int] | None = None
    try:
        if display_rect is not None:
            screen_size = display_rect[2], display_rect[3]
        else:
            size_dict = await screen_ctrl.get_screen_size()
            screen_size = (int(size_dict["width"]), int(size_dict["height"]))
    except (PhysicalError, KeyError, TypeError, ValueError):
        screen_size = None

    result = await funnel_ctrl.extract(
        screenshot_bytes=screenshot_bytes,
        region=region_dict,
        funnel_ceiling=ceiling,
        screen_size=screen_size,
        deep_l1=req.deep_l1,
        display_rect=display_rect,
        **({"window_id": req.window_id} if req.window_id is not None else {}),
    )
    payload = result.to_dict()
    return {**payload, "surface": surface} if surface is not None else payload


@router.post("/get_ui_tree")
@safe_call
async def get_ui_tree(req: UiTreeRequest) -> dict:
    try:
        async with asyncio.timeout(req.timeout_ms / 1000.0):
            return await _get_ui_tree_impl(req)
    except TimeoutError:
        raise PhysicalError(
            ErrorKind.ACTION_TIMEOUT, "ui tree exceeded total timeout budget",
        ) from None


@router.post("/switch_window")
@safe_call
async def switch_window(req: SwitchWindowRequest, request: Request = None) -> dict:
    """按标题关键词切窗。"""
    window_ctrl: WindowManager = _get("window")
    return await _legacy_action(request, lambda: window_ctrl.switch_by_title(req.keyword))


@router.post("/switch_window_by_id")
@safe_call
async def switch_window_by_id(req: SwitchWindowIdRequest, request: Request = None) -> dict:
    """按稳定 window_id 精确切窗；ID 失效时零回退。"""
    window_ctrl: WindowManager = _get("window")
    return await _legacy_action(request, lambda: window_ctrl.switch_by_id(req.window_id))


@router.get("/windows")
@safe_call
async def list_windows() -> dict:
    """只读枚举可见 Windows 窗口及稳定身份；绝不激活或恢复窗口。"""
    window_ctrl: WindowManager = _get("window")
    return await window_ctrl.list_windows()


@router.get("/active_window")
@safe_call
async def active_window() -> dict:
    """读前台窗口标题（只读零副作用）—— R2-3 type_text 前置焦点校验的数据源。

    backend 缺席 ⇒ WINDOW_UNAVAILABLE failure 信封（Node 侧按通道缺席降级，
    绝不伪造标题）。
    """
    window_ctrl: WindowManager = _get("window")
    return await window_ctrl.active_window()


@router.get("/focus_rect")
@safe_call
async def focus_rect() -> dict:
    """R31（D-G80 治本）：UIA 焦点元素包围盒（归一化 [0,1] —— J 纪元坐标方言）。

    ``GetFocusedControl`` 的 ``BoundingRectangle`` 即光标所在控件（保存对话框
    自动聚焦文件名框等「无点击记账」场景的真锚）。库缺席/COM 失败/无焦点 ⇒
    ``{available: False, reason}`` 诚实缺席（Node 侧落鼠标兜底旧路，零回归）。
    只读零副作用；不携带控件 name（PII 纪律，见 focus_rect.py 模块头）。
    """
    from .focus_rect import focused_element_rect, normalize_rect

    # UIA 只读 COM 走独立有界池；忙/超时由 safe_call 返回结构化失败，Node 侧诚实降级。
    shot = await run_in_if_idle_bounded(
        UIA_POOL, focused_element_rect, timeout_s=UIA_READ_TIMEOUT_S,
    )
    if not shot.get("available"):
        return {"available": False, "reason": shot.get("reason")}
    input_ctrl: InputController = _get("input")
    w, h = await input_ctrl.get_screen_size()
    return {
        "available": True,
        "rect": normalize_rect(shot["rect"], w, h),
        "control_type": shot.get("control_type"),
    }


# ─── 感知辅助端点（D-1 工具层接线：无原生依赖的 Node 端所需）───


@router.get("/cursor")
@safe_call
async def cursor() -> dict:
    """当前鼠标位置（全屏像素）—— SoM 准星与多屏感知的数据源。

    ΝΩ-53：Raw Input 镜像优先（零 Win32 调用、零 executor 往返 —— 事件驱动
    替代轮询）；镜像陈旧度 > ``stale_after_s``（缺省 2s）或不可用 ⇒ 回退
    pyautogui 轮询并诚实注记。默认关闭（``DSH_PHYSICAL_RAW_INPUT=1`` 开启）
    ⇒ 响应与旧版逐字段一致（零回归铁律）。
    """
    cfg: AppConfig = _get("config")
    shot = rawinput_module.read_position(cfg.raw_input.stale_after_s)  # 纯 dict 读
    if shot.get("ok"):
        # 镜像快路径：零 Win32 调用、零 executor 往返、零 pyautogui import
        return {
            "x": float(shot["x"]), "y": float(shot["y"]),
            "source": "raw-input-mirror",
            "age_ms": int(float(shot["age_s"]) * 1000),
        }
    out_extra: dict = {}
    if cfg.raw_input.enabled:
        # 开了但没成/陈旧：回退轮询必须留痕（诚实注记 —— 不静默装作没开过）
        out_extra["source"] = "win32-poll"
        out_extra["note"] = f"raw-input mirror not serving ({shot.get('reason')}); fell back to Win32 poll"
    def _poll_position():
        import pyautogui  # 仅回退路径需要（镜像路径不付 ~90ms 首导入税）
        return pyautogui.position()

    # ΑΩ-R25：pyautogui 读取 ⇒ input 池（快通道，不排在 adb/编码队尾）；
    # R31：导入与轮询共享硬等待预算，超时/取消不重放只读探测。
    pos = await run_in_bounded(
        INPUT_POOL, _poll_position, timeout_s=cfg.actions.input_read_timeout_s,
    )
    if cfg.raw_input.enabled:
        # ΠΑΝ-90：回退即回灌 —— 轮询读到的 ground-truth 播种回镜像（漂移
        # 账/滑动窗口归零）。SetCursorPos 类程序性移动与弹道学近似漂移都
        # 靠这个闭环收口：镜像最多错「一个漂移预算」的量，随即自愈。
        rawinput_module.reseed(float(pos.x), float(pos.y))
    return {"x": float(pos.x), "y": float(pos.y), **out_extra}


@router.get("/cursor_kind")
@safe_call
async def cursor_kind() -> dict:
    """当前全局光标形态（hand/ibeam/arrow/...）—— 交互性探针的 OS 判决通道。

    操作系统对「指针下是什么」的原生判断：手型 = 可点击热区，
    I 型 = 可选择文本。纯视觉架构中唯一无需 a11y 树的交互性 ground truth。

    ΝΩ-53：镜像开启时响应附加 ``position``（(x,y) 优先读 Raw Input 镜像
    零调用；句柄比对仍需 GetCursorInfo —— Raw Input 不给句柄，此为结构
    差异注记）。默认关闭 ⇒ 响应形状不变。
    """
    cfg: AppConfig = _get("config")

    def _read_kind():
        from .cursor import cursor_kind as read_cursor_kind
        return read_cursor_kind()

    # ΑΩ-R25：Win32 快读（GetCursorInfo）⇒ input 池 —— 悬停探针要低延迟；
    # R31：模块导入与原生读取共享硬等待预算。
    return await run_in_bounded(
        INPUT_POOL, _read_kind, timeout_s=cfg.actions.input_read_timeout_s,
    )


@router.get("/input_events")
@safe_call
async def input_events() -> dict:
    """ΝΩ-53：最近输入事件环（只读）—— 「人手 vs agent 注入」审计面。

    镜像开启时返回最近 ``event_window_s``（缺省 1s）内的事件（环容量
    ``ring_capacity`` 缺省 128；鼠标位移/按钮位图 + 键盘 vk—— 不含文本，
    审计所需的最小证据流）。镜像关闭/不可用 ⇒ ``available=False`` + 真实
    原因（诚实降级，不谎报空事件）。鉴权：``ENDPOINT_CAPABILITY`` 映射
    ``observe`` 位（ΠΑΝ-25 —— 键盘 vk 审计流敏感度独立于截图位；旧注释
    「不在映射 ⇒ 不要求特定位图」已随 ΠΑΝ-25 失效）。
    """
    cfg: AppConfig = _get("config")
    desc = rawinput_module.describe()
    events = rawinput_module.recent_events(cfg.raw_input.event_window_s) \
        if desc.get("state") == "running" else []
    return {
        "available": desc.get("state") == "running",
        "state": desc.get("state"),
        "reason": desc.get("reason"),
        "enabled": cfg.raw_input.enabled,
        "window_s": cfg.raw_input.event_window_s,
        "events": events,
        "counts": rawinput_module.stats(),
    }


@router.post("/hit_test")
@safe_call
async def hit_test(req: HitTestRequest) -> dict:
    """UIA 单点结构查询 —— Z-1 第三通道（判别力天花板）。

    ``ControlFromPoint``：坐标处官方登记的控件类型（Button/Text/Edit...），
    含祖先链（按钮里的 Text 标签沿祖先找到 Button）。零物理副作用——
    不动鼠标、不截图。门控：``DSH_PHYSICAL_L1_BACKEND=disabled`` 时缺席。
    """
    from .hit_test import hit_test as run_hit_test

    config: AppConfig = _get("config")
    if config.funnel.l1_backend == "disabled":
        return {
            "available": False,
            "reason": "l1_backend disabled (pure-vision ideology; opt-in via DSH_PHYSICAL_L1_BACKEND)",
            "classification": "unavailable",
        }

    input_ctrl: InputController = _get("input")
    w, h = await input_ctrl.get_screen_size()
    px = min(int(round(req.x * w)), w - 1)
    py = min(int(round(req.y * h)), h - 1)

    # UIA 只读 COM 独立有界：慢调用不占 OCR/VLM worker，忙/超时即结构化背压。
    result = await run_in_if_idle_bounded(
        UIA_POOL, run_hit_test, px, py, timeout_s=UIA_READ_TIMEOUT_S,
    )
    return {**result, "pixel": {"x": px, "y": py}}


@router.post("/hit_test_batch")
@safe_call
async def hit_test_batch(req: HitTestBatchRequest) -> dict:
    """Ω 纪元（Ω-5）：批量 UIA 结构查询 —— Z-1 第一遍的往返合并。

    与 /hit_test 同门控（``DSH_PHYSICAL_L1_BACKEND=disabled`` ⇒ 整批
    unavailable）、同坐标域（归一化入、像素回执随行）。单点失败不弃批次。
    """
    from .hit_test import hit_test_batch as run_hit_test_batch

    config: AppConfig = _get("config")
    if config.funnel.l1_backend == "disabled":
        return {"results": [
            {
                "available": False,
                "reason": "l1_backend disabled (pure-vision ideology; opt-in via DSH_PHYSICAL_L1_BACKEND)",
                "classification": "unavailable",
            }
            for _ in req.points
        ]}

    input_ctrl: InputController = _get("input")
    w, h = await input_ctrl.get_screen_size()
    pixels = [
        (min(int(round(p.x * w)), w - 1), min(int(round(p.y * h)), h - 1))
        for p in req.points
    ]

    results = await run_in_if_idle_bounded(
        UIA_POOL, run_hit_test_batch, pixels, timeout_s=UIA_READ_TIMEOUT_S,
    )
    return {"results": results}


@router.get("/displays")
@safe_call
async def displays() -> dict:
    """显示器清单（全屏虚拟坐标系）—— 多屏感知与边界守卫的数据源。

    枚举逻辑在 ``screen.list_displays``（Σ-5 抽取的共享函数 ——
    take_screenshot 的 ``display`` 索引裁剪出自同一枚举 ⇒ 索引语义一致）。
    Windows：Win32 EnumDisplayMonitors；其余平台诚实降级为主屏单条。
    """
    screen_ctrl: ScreenCapture = _get("screen")
    result = await list_displays(screen_ctrl)
    return {"displays": result}


@router.get("/devices")
@safe_call
async def devices() -> dict:
    """W4-5：adb 设备清单（移动 Surface 枚举）—— ``{devices, degraded}``。

    每台设备：``{serial, state, surface_id, resolution?}``。真机/adb 缺席 ⇒
    空清单 + ``degraded=True`` + 真实原因（诚实降级铁律 —— 不静默、不谎报）。
    控制器为同步（adb 子进程阻塞）⇒ executor 内执行。
    """
    android = _controllers.get("android")
    if android is None:
        return {
            "devices": [],
            "degraded": True,
            "reason": "android controller not initialized (mobile surface unavailable)",
        }
    # ΑΩ-R25：adb devices 子进程（15s 超时量级）⇒ device 池；
    # R31：调用方硬预算包含排队与运行等待，超时/取消不重放只读枚举。
    config: AppConfig = _get("config")
    return await run_in_bounded(
        DEVICE_POOL, android.list_devices,
        timeout_s=config.device_reads.device_inventory_timeout_s,
    )


# ─── W5-1（W4-6 落盘）：L2 零 API 设备面端点（UVC 眼睛 / HID 手）───
# 硬件缺席安全律：控制器构造零硬件副作用（懒解析帧源/懒开串口）；端点调用
# 在无硬件/无依赖时由控制器抛 PhysicalError 信封（safe_call ⇒ 200+failure），
# 绝不带崩服务。safe_call 方言与 input 端点模板逐字对齐。


@router.post("/uvc/capture")
@safe_call
async def uvc_capture(req: UvcCaptureRequest) -> dict:
    """UVC 采集卡取帧 —— 校准 → dhash 门控 → PNG/JPEG 编码（base64 内联）。

    cv2 缺席 / 无采集卡 ⇒ 诚实 ``screen_capture_failed`` 信封（附 remediation），
    绝不静默降级主机截屏（帧源语义不同 —— 坐标基准污染）。
    """
    import base64

    ctrl = _uvc_ctrl()
    data, extras = await ctrl.capture(
        req.format, req.quality,
        req.region.model_dump() if req.region else None,
        gate=req.gate, want_hashes=req.want_hashes, max_width=req.max_width,
    )
    out = dict(extras)
    out["format"] = req.format
    out["transport"] = "base64" if data is not None else "none"
    out["image_base64"] = base64.b64encode(data).decode("ascii") if data is not None else ""
    return out


@router.post("/hid/click")
@safe_call
async def hid_click(req: HidClickRequest, request: Request = None) -> dict:
    """HID 棒点击（绝对鼠标两帧）—— 零 API 设备面的「手」。"""
    modifier_options = {"modifiers": req.modifiers} if req.modifiers else {}
    identity_options = (
        {"expected_window_id": req.expected_window_id}
        if req.expected_window_id is not None
        else {}
    )
    ctrl = _hid_ctrl()
    return await _legacy_action(request, lambda: ctrl.click(
        req.x, req.y, req.button, req.click_count,
        dry_run=req.dry_run, **modifier_options, **identity_options,
    ))


@router.post("/hid/move")
@safe_call
async def hid_move(req: HidMoveRequest, request: Request = None) -> dict:
    """HID 棒绝对移动（单帧，无点击）—— 悬停/巡视的零 API 化。"""
    ctrl = _hid_ctrl()
    return await _legacy_action(request, lambda: ctrl.move(req.x, req.y, dry_run=req.dry_run))


@router.post("/hid/drag")
@safe_call
async def hid_drag(req: HidDragRequest, request: Request = None) -> dict:
    """HID 棒拖拽（移动→按下→移动→释放四帧）。"""
    modifier_options = {"modifiers": req.modifiers} if req.modifiers else {}
    identity_options = _expected_window_options(req.expected_window_id)
    ctrl = _hid_ctrl()
    return await _legacy_action(request, lambda: ctrl.drag(
        req.start.model_dump(), req.end.model_dump(),
        dry_run=req.dry_run, **modifier_options, **identity_options,
    ))


@router.post("/hid/scroll")
@safe_call
async def hid_scroll(req: HidScrollRequest, request: Request = None) -> dict:
    """HID 棒滚轮（垂直走绝对帧 wheel 字节，水平走相对帧）。"""
    ctrl = _hid_ctrl()
    return await _legacy_action(
        request, lambda: ctrl.scroll(req.direction, req.amount, dry_run=req.dry_run),
    )


@router.post("/hid/hotkey")
@safe_call
async def hid_hotkey(req: HidHotkeyRequest, request: Request = None) -> dict:
    """HID 棒组合键（1-5 键对称按下/释放）。"""
    identity_options = _expected_window_options(req.expected_window_id)
    ctrl = _hid_ctrl()
    return await _legacy_action(
        request, lambda: ctrl.press_hotkey(req.keys, dry_run=req.dry_run, **identity_options),
    )


@router.post("/hid/type_text")
@safe_call
async def hid_type_text(req: HidTypeRequest, request: Request = None) -> dict:
    """HID 棒文本注入（auto: ASCII 逐键 / 长文非 ASCII 走 Ctrl+V 粘贴）。"""
    identity_options = _expected_window_options(req.expected_window_id)
    ctrl = _hid_ctrl()
    return await _legacy_action(request, lambda: ctrl.type_text(
        req.text, clear_first=req.clear_first, dry_run=req.dry_run, mode=req.mode,
        **identity_options,
    ))


@router.post("/frame_region_hash")
@safe_call
async def frame_region_hash(req: FrameRegionHashRequest) -> dict:
    """从原截图保留的干净全分辨率帧铸造区域 dhash，不依赖当前屏幕。"""
    screen_ctrl: ScreenCapture = _get("screen")
    digest = await run_in_bounded(
        SCREEN_POOL, screen_ctrl.frame_region_hash, req.frame_id, req.region,
        timeout_s=_frame_timeout_s(),
    )
    return {"frame_id": req.frame_id, "region_dhash": digest}


@router.post("/frame_stats")
@safe_call
async def frame_stats(req: FrameStatsRequest) -> dict:
    """缓存帧区域统计（intent.ts 物理规则 / popupDetector 几何传感的躯体）。"""
    screen_ctrl: ScreenCapture = _get("screen")
    # ΑΩ-R25：numpy 统计是 CPU 图像工作 ⇒ screen 池
    stats = await run_in_bounded(
        SCREEN_POOL, screen_ctrl.frame_stats, req.frame_id, req.regions,
        timeout_s=_frame_timeout_s(),
    )
    return {"frame_id": req.frame_id, "stats": stats}


@router.post("/frame_rowmeans")
@safe_call
async def frame_rowmeans(req: FrameRowmeansRequest) -> dict:
    """缓存帧行亮度序列（内容平移检测 —— scroll 物理规则的躯体）。"""
    screen_ctrl: ScreenCapture = _get("screen")
    rows = await run_in_bounded(
        SCREEN_POOL, screen_ctrl.frame_rowmeans, req.frame_id, req.grid,
        timeout_s=_frame_timeout_s(),
    )
    return {"frame_id": req.frame_id, "rows": rows}


@router.post("/frame_diff")
@safe_call
async def frame_diff(req: FrameDiffRequest) -> dict:
    """两缓存帧差分 → 变化区域清单 + 可选红框标注 JPEG（diff_view 的躯体）。"""
    import base64

    screen_ctrl: ScreenCapture = _get("screen")
    result = await run_in_bounded(
        SCREEN_POOL, screen_ctrl.frame_diff,
        req.frame_a, req.frame_b, req.block, req.annotate,
        timeout_s=_frame_timeout_s(),
    )
    annotated = result.pop("annotated_jpeg")
    if annotated is not None:
        result["annotated_image_base64"] = base64.b64encode(annotated).decode("ascii")
    return result


@router.get("/audio_events")
@safe_call
async def audio_events() -> dict:
    """W5-1（W4-8 落盘）：系统音频非语义事件 —— L4 声学证据通道。

    ``audio_events_payload`` 防御式绝不抛（通道不可用 ⇒ ``available=False``
    + 真实 reason，``event=None`` 诚实缺席）；建链/读环是阻塞 COM 调用
    ⇒ executor 内执行，不进事件循环。首调事实落 ``_audio_state`` 缓存
    （health 能力申报读缓存，不在探活路径上建链）。
    """
    config: AppConfig = _get("config")
    # ΑΩ-R25：WASAPI 建链/读环是阻塞 COM 设备 I/O ⇒ device 池；
    # R31：建链/读环共享调用方硬预算，超时由 safe_call 映射 action_timeout。
    payload = await run_in_bounded(
        DEVICE_POOL, audio_events_payload,
        timeout_s=config.device_reads.audio_timeout_s,
    )
    _audio_state.update({
        "probed": True,
        "available": payload.get("available"),
        "backend": payload.get("backend"),
        "probed_at": int(time.time() * 1000),
    })
    return payload


# ─── ΝΩ-36：/v1/stats 诊断端点（只读聚合，永不抛）───


def _collect_stats() -> dict:
    """ΝΩ-36：诊断面聚合（纯读；任何一面缺席/抛错 ⇒ 诚实 absent，绝不击穿）。

    聚合五面：
      - ``executors``：五池容量/在役态（executors.describe）；
      - ``shm``：mmap 治理账面（shm.get_stats，ΑΩ-R26 既有）；
      - ``streams``：scrcpy 常驻流枢纽（StreamHub.stats —— 未建枢纽 ⇒ absent，
        不触发惰性构造：诊断读不得引发 scrcpy 探测/解码器解析副作用）；
      - ``audio``：声学通道缓存态（``_audio_state``，health 同源）；
      - ``frame_ring``：帧环水位（ScreenCapture 帧环公有快照 frame_ids + 容量）。
    另附 drain 状态（ΝΩ-27 的在飞计数 —— 关停排空的现场可观测面）。
    """
    stats: dict = {"ts": int(time.time() * 1000)}

    def _face(name: str, reader: Any) -> None:
        try:
            stats[name] = reader()
        except Exception as e:  # noqa: BLE001 —— 诊断端点绝不抛（safe_call 外的第二道）
            stats[name] = {"absent": True, "reason": f"{type(e).__name__}: {e}"}

    _face("executors", executors_module.describe)
    _face("shm", shm_module.get_stats)
    _face("drain", lambda: {
        "draining": bool(_drain_state["draining"]),
        "in_flight": int(_drain_state["in_flight"]),
    })

    android = _controllers.get("android")
    if android is None:
        stats["streams"] = {"absent": True,
                            "reason": "android controller not assembled"}
    else:
        _face("streams", android.stream_stats)

    stats["audio"] = dict(_audio_state)

    screen = _controllers.get("screen")
    if screen is None:
        stats["frame_ring"] = {"absent": True,
                               "reason": "screen controller not initialized"}
    else:
        def _ring_watermark() -> dict:
            ids = screen.frame_ids()
            return {
                "frames": len(ids),
                "capacity": ScreenCapture.MAX_CACHED_FRAMES,
                "latest_frame_id": ids[-1] if ids else None,
            }
        _face("frame_ring", _ring_watermark)
    return stats


@router.get("/stats")
@safe_call
async def stats() -> dict:
    """ΝΩ-36：诊断端点 —— 池/shm/常驻流/声学/帧环水位的只读聚合。

    鉴权：``ENDPOINT_CAPABILITY`` 映射 ``observe`` 位（ΠΑΝ-25 —— stats 暴露
    池/shm/流内部拓扑，归只读观测族；X-Cap-Token + X-Request-Id nonce 强制
    校验照走。旧注释「不在映射 ⇒ 不要求特定位图」已随 ΠΑΝ-25 失效）。
    缺数据的面诚实 ``{"absent": true}``。
    """
    return _collect_stats()


# ─── /v1/shm/{name}：共享内存显式释放（DELETE 方法）───


@router.delete("/shm/{name:path}")
@safe_call
async def release_shm(name: str) -> dict:
    """显式释放 shm 对象（Node 端读完后调用）。

    ``:path`` 转换器（G9 修复）：POSIX mmap-file 模式的 name 是**完整路径**
    （含 '/'）—— Starlette 默认 ``{name}`` 是 ``[^/]+``，含斜杠的名字恒 404，
    显式释放永远失败。``{name:path}`` 匹配斜杠（shm.release_by_name 按
    name 字典键精确查找 —— 全路径名原生支持）；Node 端 encodeURIComponent
    的 %2F 会被 uvicorn 解码后原样到达本端点。
    返回 ``{ released: bool }`` —— false 表示对象已过期或不存在（无害）。
    """
    released = shm_module.release_by_name(name)
    return {"released": released, "name": name}


# J 纪元移除 ``POST /v1/mint_token`` 端点 —— 它是自举死锁 + 安全洞的组合：
#   1. 该端点存在的意义是"给没有 token 的客户端铸 token"，却被 auth 中间件
#      挡住（白名单只有 /v1/health）—— 永远不可达的死代码；
#   2. 若加入白名单，则任何本地进程都能免密钥铸全能力 token，Layer 3 的
#      capability 模型形同虚设。
# 信任根在密钥文件（0600）—— Node 端读密钥自铸（capToken.ts 与 auth.py
# 字节级镜像），无需服务端铸造入口。


# ─── ΝΩ-27：优雅关停（drain 语义）───
# Windows 上 SIGTERM 即硬杀（TerminateProcess），Node 端 serviceManager 的
# 3s 优雅窗形同虚设。管理面改走 HTTP：``POST /v1/shutdown`` 收到即
#   1. 置 draining 标志 —— server.py 的 drain 中间件对新请求（/v1/shutdown
#      自身除外）回 503+failure 信封（先于 auth 执行、logging 之内 —— F1-7
#      中间件层级重排后 logging 移到 drain 之外，503 与 401 同样留痕；
#      旧注「先于 auth/logging」的 logging 半句已过时）；
#   2. 等在飞请求完成（上限 SHUTDOWN_DRAIN_MAX_WAIT_S=3s —— 卡死的在飞
#      动作不拖住下线，到点强制走退出）；
#   3. 触发退出钩子 —— server.run() 注入的 uvicorn.Server 翻转器
#      （should_exit / 超时 force_exit），lifespan finally 链（shm 清理、
#      UVC/HID/执行器池收口）随之执行后进程自退。
# 鉴权（ΠΑΝ-25 管理面入位图）：/v1/shutdown 不在 allow_no_token_endpoints ⇒
# 走既有管理面 = X-Cap-Token + X-Request-Id nonce 强制校验；ENDPOINT_CAPABILITY
# 映射 ``admin`` 位（关停权独立成位，与一切读写动作位隔离 —— 单能力 token
# 不可关停；旧注「不在映射 ⇒ 密钥持有者即可关停」已随 ΠΑΝ-25 失效）。

SHUTDOWN_DRAIN_MAX_WAIT_S = 3.0
SHUTDOWN_POLL_INTERVAL_S = 0.02

# drain 状态（模块级单例 —— server.py 的 drain 中间件与本端点共享；
# ``_audio_state`` 同款模块 dict 方言）。in_flight 由 drain 中间件 enter/leave。
_drain_state: dict = {"draining": False, "in_flight": 0}

# 退出钩子：``hook(force: bool) -> None`` —— server.run() 注入（翻转
# uvicorn.Server.should_exit / force_exit）；缺席（测试/裸 app）⇒ 退化为
# 仅排空（不真正退出 —— 单测可观察 drain 语义而不杀测试进程）。
_shutdown_hook: Any = None


def register_shutdown_hook(hook: Any) -> None:
    """注入退出钩子（server.run() 装配期调用）。hook(force) 永不期待抛错。"""
    global _shutdown_hook
    _shutdown_hook = hook


def reset_shutdown_state() -> None:
    """归零 drain 状态/钩子（测试隔离用；生产单次进程本就用不上）。"""
    global _shutdown_hook
    _drain_state["draining"] = False
    _drain_state["in_flight"] = 0
    _shutdown_hook = None


def is_draining() -> bool:
    """draining 标志读口 —— server.py drain 中间件的拒绝判据。"""
    return bool(_drain_state["draining"])


def drain_should_reject(path: str) -> bool:
    """drain 中间件的纯函数判决（测试面）：draining 且非 /v1/shutdown ⇒ 拒。

    /v1/shutdown 自身放行 —— 幂等（二次调用回 ``already_draining``，
    Node 端重试/竞态双 dispose 不至于拿到 503 反而误判失败）。
    """
    return is_draining() and not path.rstrip("/").endswith("/shutdown")


def drain_enter() -> None:
    """在飞计数 +1（server.py drain 中间件 call_next 前）。"""
    _drain_state["in_flight"] += 1


def drain_leave() -> None:
    """在飞计数 -1（中间件 finally —— 异常路径同样归还）。"""
    _drain_state["in_flight"] = max(0, _drain_state["in_flight"] - 1)


async def drain_and_exit(max_wait_s: float = SHUTDOWN_DRAIN_MAX_WAIT_S) -> tuple[bool, bool]:
    """等在飞完成（上限 max_wait_s）后触发退出钩子。返回 ``(forced, drained)``：
    ``forced`` = 到点仍在飞（钩子以 force=True 调用）；``drained`` = 触发钩子时
    在飞是否已归零。钩子缺席 ⇒ 仅排空（返回值仍如实）。永不抛错。
    """
    deadline = time.monotonic() + max_wait_s
    while _drain_state["in_flight"] > 0 and time.monotonic() < deadline:
        await asyncio.sleep(SHUTDOWN_POLL_INTERVAL_S)
    forced = _drain_state["in_flight"] > 0
    hook = _shutdown_hook
    if hook is not None:
        try:
            hook(forced)
        except Exception:  # noqa: BLE001 —— 关停路径不得被钩子拖死
            pass
    return forced, not forced


@router.post("/shutdown")
@safe_call
async def shutdown() -> dict:
    """ΝΩ-27：优雅关停入口（drain 语义，见上方模块段注）。

    幂等：已在 draining ⇒ 成功信封 + ``already_draining=True``（不重复
    排空任务）。首调立即应答（drain 排空在后台任务）—— 调用方不必等服务
    自退，Node 端 serviceManager 收到 ack 即开始等 ``exit``。
    """
    if _drain_state["draining"]:
        return {"draining": True, "already_draining": True}
    _drain_state["draining"] = True
    # 后台排空 + 退出（create_task 需事件循环 —— ASGI 端点内必有；
    # 单测经 asyncio.run 驱动同样成立）
    asyncio.get_running_loop().create_task(drain_and_exit())
    return {"draining": True, "already_draining": False}
