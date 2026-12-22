"""鼠标键盘 pyautogui 封装 —— D-5 物理躯体。

设计哲学：
  - 归一化坐标 [0,1] 是契约层（对齐 D-7 SandboxAction.args）；
    本模块负责 [0,1] → 像素坐标的换算。
  - 串行队列：所有物理动作经 ``serialize`` 排队，多心智并发触碰同一副手时自动排队
    （对齐 D-1 物理躯体公理，对齐 nut-js fork 的 ``ioMutex`` 哲学）。
  - dry_run：仅记录不执行（CI/测试场景）。
  - 异常诚实：失败 ``raise PhysicalError``，由 ``safe_call`` 转失败响应。

依赖说明：
  ``pyautogui`` 在 Linux 无 X server 时会 ``raise`` —— 此处捕获并转 ``host-error``。
  生产环境建议 macOS（最有原生支持）或带 Xvfb 的 Linux 容器。
"""
from __future__ import annotations

import array
import asyncio
import os
import platform
import secrets
import sys
import threading
import time
from collections import deque
from collections.abc import Awaitable, Callable
from typing import Literal

from .config import ActionConfig
from .errors import ErrorKind, PhysicalError
from .dispatch_budget import DispatchExpired, begin_dispatch, check_dispatch, current_budget
from .executors import INPUT_POOL, run_in_bounded
from .focus_rect import capture_focused_value, verify_focused_value
from .native_fields import EditAnchor
from .frame_control import DispatchGuard
from . import dpi as _dpi  # ΠΑΝ-81/82: DPI 像素域契约（见 dpi.py）

# pyautogui 懒加载：服务能在无 pyautogui / 无 X 环境下启动；
# 仅在真正执行物理动作时才 import，并捕获 ImportError 转为 PhysicalError。
_pyautogui = None  # type: ignore[var-annotated]

# UIA 文本在物理键入后可能仍在异步落盘；显式验证时只对暂态不一致有界重试。
_VALUE_VERIFY_TIMEOUT_MS = 2_000
_VALUE_VERIFY_POLL_MS = 50
# 单次只读 UIA 读取的硬上限；慢 COM 调用可被放弃，绝不拖住物理 IO 锁。
_UIA_READ_TIMEOUT_MS = 2_000


def _get_pyautogui():
    """懒加载 pyautogui，并完成模块级配置（FAILSAFE / LOG_SCREEN_SIZE）。

    失败 ``raise PhysicalError``，由 ``safe_call`` 转为失败响应。
    """
    global _pyautogui
    if _pyautogui is not None:
        return _pyautogui
    # ΠΑΝ-82: 先锁进程 DPI 感知，再允许 pyautogui 入场 —— pyautogui 的
    # _pyautogui_win.py 在 import 时调用 SetProcessDPIAware()（进程级副作用，
    # 与 uiautomation 同病）。我们的 per-monitor-v2 档位先立，OS「只能升不能
    # 降」即封死其翻转 ⇒ pyautogui.size() 恒物理像素，不再随导入时序漂移。
    _dpi.ensure_process_dpi_awareness()
    try:
        import pyautogui as _pa  # noqa: PLC0415
    except Exception as e:  # noqa: BLE001
        raise PhysicalError(
            ErrorKind.INTERNAL_ERROR,
            f"pyautogui import failed (no display / not installed?): {e}",
        ) from e
    # pyautogui 安全铁律：FAILSAFE=True 时鼠标到角落中止。本服务是 agent 之手，
    # 必须保留 FAILSAFE 以防失控（用户随时把鼠标甩到角落即可中止 agent）。
    _pa.FAILSAFE = True
    # 隐藏 pyautogui 默认的 print 噪音
    _pa.LOG_SCREEN_SIZE = False
    _pyautogui = _pa
    return _pa

# ─── 业务语义 → pyautogui 按钮枚举翻译表（防腐层核心）───

MouseButton = Literal["left", "right", "middle"]
_BUTTON_MAP: dict[str, str] = {
    "left": "left",
    "right": "right",
    "middle": "middle",
}

# 键位白名单（对齐 D-5 system.ts keyMap，避免 import 跨语言）
# R2-2: 文档级镜像收口 —— TS 侧白名单（pressHotkey.HOTKEY_WHITELIST_KEYS /
# system._getKey fallbackMap）已补全字母表与导航键（根因：缺 s 致 ctrl+s 被
# 协议层拒，R1-8 冒烟遗留①）；_KEY_MAP 本就含全字母表+导航，此处仅同步声明。
Key = Literal[
    "ctrl", "cmd", "alt", "shift",
    "enter", "tab", "space", "backspace", "delete", "esc",
    "home", "end", "pageup", "pagedown",
    "up", "down", "left", "right",
    "f1", "f2", "f3", "f4", "f5", "f6", "f7", "f8", "f9", "f10", "f11", "f12",
    "a", "b", "c", "d", "e", "f", "g", "h", "i", "j", "k", "l", "m",
    "n", "o", "p", "q", "r", "s", "t", "u", "v", "w", "x", "y", "z",
    "0", "1", "2", "3", "4", "5", "6", "7", "8", "9",
]

# ``keyMap`` 与 D-5 system.ts 严格一致 —— 任何扩展必须双向同步
_POINTER_MODIFIER_ALIASES = {
    "ctrl": "ctrl", "control": "ctrl",
    "alt": "alt", "option": "alt",
    "shift": "shift",
    "cmd": "cmd", "command": "cmd", "meta": "cmd",
    "super": "cmd", "win": "cmd", "windows": "cmd",
}
_POINTER_MODIFIER_ORDER = ("ctrl", "alt", "shift", "cmd")


def normalize_pointer_modifiers(value: object) -> list[str] | None:
    """Normalize held pointer modifiers, rejecting malformed model input."""
    if value is None:
        return None
    if not isinstance(value, list):
        raise ValueError("modifiers must be an array of modifier names")
    if len(value) > 4:
        raise ValueError("modifiers accepts at most 4 entries")
    selected: set[str] = set()
    for item in value:
        if not isinstance(item, str):
            raise ValueError("modifiers entries must be strings")
        modifier = _POINTER_MODIFIER_ALIASES.get(item.strip().lower())
        if modifier is None:
            raise ValueError(f"unknown pointer modifier: {item!r}")
        selected.add(modifier)
    return [name for name in _POINTER_MODIFIER_ORDER if name in selected]


def _mapped_pointer_modifiers(modifiers: list[str] | None) -> list[str]:
    normalized = normalize_pointer_modifiers(modifiers)
    return [_KEY_MAP[name] for name in (normalized or [])]


def _pointer_modifiers_or_error(modifiers: list[str] | None) -> list[str] | None:
    try:
        return normalize_pointer_modifiers(modifiers)
    except ValueError as error:
        raise PhysicalError(ErrorKind.INVALID_ARGS, f"modifiers invalid: {error}") from error


def _expected_window_id_or_error(value: object) -> str | None:
    if value is None:
        return None
    digits = value[6:] if isinstance(value, str) else ""
    if (
        not isinstance(value, str)
        or len(value) > 32
        or not value.startswith("win32:")
        or not digits.isascii()
        or not digits.isdecimal()
        or not digits.strip("0")
    ):
        raise PhysicalError(
            ErrorKind.INVALID_ARGS,
            "expected_window_id must be win32:<positive decimal>",
            delivery="not_sent",
        )
    return value


def _foreground_window_id(*, delivery: Literal["not_sent"] | None = "not_sent") -> str:
    import ctypes
    from ctypes import wintypes

    user32 = ctypes.WinDLL("user32", use_last_error=True)
    user32.GetForegroundWindow.argtypes = []
    user32.GetForegroundWindow.restype = wintypes.HWND
    hwnd = int(user32.GetForegroundWindow() or 0)
    if hwnd <= 0:
        raise PhysicalError(
            ErrorKind.INVALID_STATE,
            "expected foreground window is unavailable",
            delivery=delivery,
        )
    return f"win32:{hwnd}"


def _assert_expected_window_id(expected_window_id: str | None, *, delivery: Literal["not_sent"] | None = "not_sent") -> None:
    expected = _expected_window_id_or_error(expected_window_id)
    if expected is None:
        return
    if sys.platform != "win32":
        raise PhysicalError(
            ErrorKind.INVALID_ARGS,
            "expected_window_id is only supported for Windows host input",
            delivery=delivery,
        )
    actual = _foreground_window_id(delivery=delivery)
    if actual != expected:
        raise PhysicalError(
            ErrorKind.INVALID_STATE,
            f"foreground window {actual} does not match expected {expected}",
            delivery=delivery,
        )


def _guarded_click_native(pa, x: int, y: int, button: str, expected_window_id: str | None,
                          guard: DispatchGuard | None = None,
                          cancelled: threading.Event | None = None) -> None:
    _assert_expected_window_id(expected_window_id)
    if guard is not None:
        reason = guard.check(x, y, cancelled) if cancelled is not None else "unavailable"
        # Only the cancelling awaiter sets this event. It holds io_lock
        # until we return and will re-raise the original cancellation.
        if cancelled is not None and cancelled.is_set():
            return
        if reason:
            raise PhysicalError(ErrorKind.INVALID_STATE, f"screenshot target check failed ({reason})",
                                delivery="not_sent")
    begin_dispatch()
    pa.click(x, y, button=button, _pause=False)


def _guarded_mouse_down_native(
    pa, x: int, y: int, button: str, expected_window_id: str | None,
    *, delivery: Literal["not_sent"] | None = "not_sent", pressed: threading.Event,
) -> None:
    _assert_expected_window_id(expected_window_id, delivery=delivery)
    begin_dispatch()
    try:
        pa.mouseDown(x, y, button=button, _pause=False)
    except BaseException:
        try:
            _release_mouse_button_unchecked(pa, x, y, button)
        except BaseException:
            pass
        raise
    # Cancellation may arrive while the native call is completing. Its
    # awaiter drains the worker before reading this flag and releasing.
    pressed.set()


def _modified_click_native(
    pa, x: int, y: int, button: str, click_count: int, modifiers: list[str],
    held_keys: tuple[str, ...] = (), expected_window_id: str | None = None,
) -> None:
    _assert_expected_window_id(expected_window_id)
    held: list[str] = []
    pressed = False
    failure: BaseException | None = None
    persistent = set(held_keys)
    try:
        for key in modifiers:
            if key in persistent:
                continue
            begin_dispatch()
            held.append(key)
            pa.keyDown(key)
        for _ in range(click_count):
            _assert_expected_window_id(expected_window_id, delivery=None)
            begin_dispatch()
            pressed = True
            pa.mouseDown(x, y, button=button, _pause=False)
            pa.mouseUp(x, y, button=button, _pause=False)
            pressed = False
        failure = None
    except BaseException as error:
        failure = error
        raise
    finally:
        cleanup_errors: list[BaseException] = []
        if pressed:
            try:
                pa.mouseUp(x, y, button=button, _pause=False)
            except BaseException as error:
                cleanup_errors.append(error)
        for key in reversed(held):
            try:
                pa.keyUp(key)
            except BaseException as error:
                cleanup_errors.append(error)
        if cleanup_errors:
            if isinstance(failure, asyncio.CancelledError):
                if failure.__cause__ is None:
                    failure.__cause__ = cleanup_errors[0]
                raise failure
            if any(isinstance(error, asyncio.CancelledError) for error in cleanup_errors):
                raise cleanup_errors[0] from failure
            details = "; ".join(f"{type(error).__name__}: {error}" for error in cleanup_errors)
            raise PhysicalError(
                ErrorKind.INTERNAL_ERROR,
                f"modified click cleanup failed ({details})",
            ) from (failure or cleanup_errors[0])


_KEY_MAP: dict[str, str] = {
    "ctrl": "ctrl",       # pyautogui 接受 'ctrl' 简写
    # PyAutoGUI 的 Darwin 后端只认识 'command'；未知 'cmd' 会被静默忽略。
    "cmd": "command" if sys.platform == "darwin" else "win",
    # Windows 键的完整别名族（win+r 运行框 / win+d 显示桌面 / win+e 资源管理器
    # 是 GUI 自动化的高频入口 —— 缺失时 Agent 只能绕道 shell 启动应用）
    "win": "command" if sys.platform == "darwin" else "win",
    "meta": "command" if sys.platform == "darwin" else "win",
    "super": "command" if sys.platform == "darwin" else "win",
    "alt": "alt",
    "shift": "shift",
    "enter": "enter",
    "return": "enter",
    "tab": "tab",
    "space": "space",
    "backspace": "backspace",
    "delete": "delete",
    "del": "delete",
    "esc": "esc",
    "escape": "esc",
    # 导航与编辑键（滚动/选择/对话框导航的键盘模态）
    "home": "home", "end": "end",
    "pageup": "pageup", "pagedown": "pagedown",
    "up": "up", "down": "down", "left": "left", "right": "right",
    "arrowup": "up", "arrowdown": "down", "arrowleft": "left", "arrowright": "right",
    "printscreen": "printscreen", "prtsc": "printscreen",
    "f1": "f1", "f2": "f2", "f3": "f3", "f4": "f4", "f5": "f5",
    "f6": "f6", "f7": "f7", "f8": "f8", "f9": "f9", "f10": "f10",
    "f11": "f11", "f12": "f12",
    # 编辑快捷键常用字母（全字母表补齐 —— ctrl+s / ctrl+o / ctrl+n 等组合的完整覆盖）
    **{chr(c): chr(c) for c in range(ord("a"), ord("z") + 1)},
    **{str(d): str(d) for d in range(0, 10)},
}

# ─── Windows IME-proof typing（X 纪元真机战果）───
# pyautogui.typewrite 发虚拟键码 —— 经活动输入法（中文 IME）时被劫持：
# 'alpha.local' → 'alpha。local'、'ada' → '阿达'（拼音候选上屏）。物理躯体
# 的打字必须与键盘布局/输入法状态正交：SendInput + KEYEVENTF_UNICODE 按
# UTF-16 码元直注 WM_CHAR，绕过 IME 组合管线 —— 这是 Windows 上唯一与
# 输入法无关的确定性文本注入路径。非 Windows 平台保持 typewrite。
if sys.platform == "win32":
    import ctypes
    from ctypes import wintypes

    _PUL = ctypes.POINTER(ctypes.c_ulong)

    class _KEYBDINPUT(ctypes.Structure):
        _fields_ = [
            ("wVk", wintypes.WORD), ("wScan", wintypes.WORD),
            ("dwFlags", wintypes.DWORD), ("time", wintypes.DWORD),
            ("dwExtraInfo", _PUL),
        ]

    class _MOUSEINPUT(ctypes.Structure):
        _fields_ = [
            ("dx", wintypes.LONG), ("dy", wintypes.LONG),
            ("mouseData", wintypes.DWORD), ("dwFlags", wintypes.DWORD),
            ("time", wintypes.DWORD), ("dwExtraInfo", _PUL),
        ]

    class _HARDWAREINPUT(ctypes.Structure):
        _fields_ = [("uMsg", wintypes.DWORD), ("wParamL", wintypes.WORD), ("wParamH", wintypes.WORD)]

    class _INPUTUNION(ctypes.Union):
        _fields_ = [("mi", _MOUSEINPUT), ("ki", _KEYBDINPUT), ("hi", _HARDWAREINPUT)]

    class _INPUT(ctypes.Structure):
        # 完整 union 布局（SendInput 校验 cbSize —— 只写 ki 会给短结构）
        _fields_ = [("type", wintypes.DWORD), ("u", _INPUTUNION)]

    _INPUT_KEYBOARD = 1
    _KEYEVENTF_UNICODE = 0x0004
    _KEYEVENTF_KEYUP = 0x0002
    _VK_RETURN = 0x0D

    def _left_button_down() -> bool:
        return bool(int(ctypes.windll.user32.GetAsyncKeyState(0x01)) & 0x8000)

    def _release_left_button() -> None:
        event = _INPUT(type=0)
        event.u.mi = _MOUSEINPUT(
            dx=0, dy=0, mouseData=0, dwFlags=0x0004, time=0, dwExtraInfo=None,
        )
        sent = int(ctypes.windll.user32.SendInput(
            1, ctypes.byref(event), ctypes.sizeof(_INPUT),
        ))
        if sent != 1:
            raise PhysicalError(
                ErrorKind.INTERNAL_ERROR,
                f"SendInput(left-button release) incomplete: {sent}/1 events",
            )

    # R5-2（D5 修复）：换行注入计划 —— ("enter", 0) = 真回车键事件；
    # ("uni", scan) = KEYEVENTF_UNICODE 直注码元。
    def _newline_plan(text: str) -> list[tuple[str, int]]:
        """R5-2（D5 根因修复）：多行文本的换行语义归一。

        批1 seed-report 实战（R4-2 §2.1/§4 D5）：KEYEVENTF_UNICODE 以
        wScan=0x000A 注入 '\\n' 时，系统合成 VK_PACKET → WM_CHAR 0x0A ——
        而 Windows 编辑控件（记事本/EDIT/RichEdit 家族）只认 '\\r'(0x0D)
        为换行，0x0A 被静默丢弃 ⇒ 多行文本塌缩成单行（两轮全废、9 浪费步，
        模型被迫自行诊断改「逐行+enter」绕行）。

        修法：\\r\\n / \\r / \\n 三种形态归一为**真 VK_RETURN down/up 键事件**
        （WM_KEYDOWN(VK_RETURN) + TranslateMessage → WM_CHAR '\\r' —— 与用户
        手按 Enter 字节等价），其余码元仍走 UNICODE 直注。非 BMP 字符拆
        代理对（两码元各自成事件，SendInput 语义），保持旧路径逐字节不变。
        """
        plan: list[tuple[str, int]] = []
        i, n = 0, len(text)
        while i < n:
            ch = text[i]
            if ch == "\r":
                plan.append(("enter", 0))
                if i + 1 < n and text[i + 1] == "\n":
                    i += 1  # CRLF 记一次回车
            elif ch == "\n":
                plan.append(("enter", 0))
            else:
                cp = ord(ch)
                if cp > 0xFFFF:
                    # 代理对：高/低半区各自一个 VK_PACKET 事件
                    cp -= 0x10000
                    plan.append(("uni", 0xD800 + (cp >> 10)))
                    plan.append(("uni", 0xDC00 + (cp & 0x3FF)))
                else:
                    plan.append(("uni", cp))
            i += 1
        return plan

    def _type_unicode(text: str, _sender=None) -> int:
        """UTF-16 码元逐个直注（ surrogate pair 各自成事件 —— SendInput 语义）。

        R5-2（D5）：换行不再走 UNICODE 直注（0x0A 会被编辑控件吞掉），
        改发真 VK_RETURN 键事件 —— 见 ``_newline_plan`` 战果注记。
        ``_sender``：注入函数的可注入缝（测试拦截 SendInput 系统调用边界，
        全路径单测不占 GUI）；缺省 = ctypes.windll.user32.SendInput。
        """
        send = _sender if _sender is not None else ctypes.windll.user32.SendInput
        inputs = []
        for kind, scan in _newline_plan(text):
            if kind == "enter":
                for flag in (0, _KEYEVENTF_KEYUP):
                    inp = _INPUT(type=_INPUT_KEYBOARD)
                    inp.u.ki = _KEYBDINPUT(
                        wVk=_VK_RETURN, wScan=0,
                        dwFlags=flag, time=0, dwExtraInfo=None,
                    )
                    inputs.append(inp)
            else:
                for flag in (0, _KEYEVENTF_KEYUP):
                    inp = _INPUT(type=_INPUT_KEYBOARD)
                    inp.u.ki = _KEYBDINPUT(
                        wVk=0, wScan=scan,
                        dwFlags=_KEYEVENTF_UNICODE | flag, time=0, dwExtraInfo=None,
                    )
                    inputs.append(inp)
        if not inputs:
            return 0
        arr = (_INPUT * len(inputs))(*inputs)
        return int(send(len(inputs), arr, ctypes.sizeof(_INPUT)))

# Cross-platform contract surface.  Linux tests intentionally exercise the
# Windows dispatch matrix by patching ``dsh_input.sys`` at runtime.  Keep the
# helper names importable on every host so that those tests observe the same
# state machine without importing Win32 DLLs.
if "_left_button_down" not in globals():
    def _left_button_down() -> bool:
        return False

if "_release_left_button" not in globals():
    def _release_left_button() -> None:
        return None

if "_newline_plan" not in globals():
    def _newline_plan(text: str) -> list[tuple[str, int]]:
        plan: list[tuple[str, int]] = []
        i, n = 0, len(text)
        while i < n:
            ch = text[i]
            if ch == "\r":
                plan.append(("enter", 0))
                if i + 1 < n and text[i + 1] == "\n":
                    i += 1
            elif ch == "\n":
                plan.append(("enter", 0))
            else:
                cp = ord(ch)
                if cp > 0xFFFF:
                    cp -= 0x10000
                    plan.extend((("uni", 0xD800 + (cp >> 10)), ("uni", 0xDC00 + (cp & 0x3FF))))
                else:
                    plan.append(("uni", cp))
            i += 1
        return plan

if "_type_unicode" not in globals():
    def _type_unicode(text: str, _sender=None) -> int:
        raise PhysicalError(
            ErrorKind.UNSUPPORTED,
            "Unicode SendInput is only available on Windows",
        )


# ─── 串行队列：所有物理动作经此排队（ioMutex 同源）───

_io_lock: asyncio.Lock | None = None


def _get_lock() -> asyncio.Lock:
    global _io_lock
    if _io_lock is None:
        _io_lock = asyncio.Lock()
    return _io_lock


def io_lock() -> asyncio.Lock:
    """物理 IO 全局锁的公共取用面（Φ-3 髓鞘化：原子编排持锁一次贯穿
    前帧→动作→判稳→证据帧；与各动词公共门面同一把锁 —— 互斥语义不变）。"""
    return _get_lock()


async def _run_in_executor(
    func, *args, _cancel_event: threading.Event | None = None,
    _release: bool = False, _preparation: bool = False, **kwargs,
):
    from . import executors as _executors

    loop = asyncio.get_running_loop()
    pool = _executors.get(_executors.INPUT_POOL)
    # pool.submit does not inherit ContextVars. Pass only the dispatch
    # budget, clear it after the call and never gate a required release.
    budget = None if _release else current_budget.get()

    def call():
        if budget is None:
            return func(*args, **kwargs)
        token = current_budget.set(budget)
        try:
            if _preparation:
                budget.check()
            else:
                budget.begin()
            return func(*args, **kwargs)
        finally:
            current_budget.reset(token)

    worker = pool.submit(call)
    pending = asyncio.wrap_future(worker, loop=loop)
    # A fail-safe can follow partial input; never move the pointer or replay it.
    try:
        return await asyncio.shield(pending)
    except asyncio.CancelledError as cancelled:
        if _cancel_event is not None:
            _cancel_event.set()
        worker.cancel()
        # Keep io_lock held until running native work ends, even on repeated cancellation.
        while not pending.done():
            try:
                await asyncio.shield(pending)
            except asyncio.CancelledError:
                continue
            except BaseException:
                break
        try:
            pending.result()
        except asyncio.CancelledError as error:
            if not pending.cancelled() and error is not cancelled:
                raise cancelled from error
        except BaseException as error:
            raise cancelled from error
        raise


class _UiaReadTimeout(Exception):
    """只读 UIA 读取超过硬上限；调用方必须诚实降级而非继续等待。"""


class _UiaReadBusy(Exception):
    """UIA 独立池无空闲 worker；验证通道立即降级，绝不排在慢 COM 后。"""


async def _run_uia_read(func, *args, timeout_s: float, **kwargs):
    """UIA 独立池中的有界只读调用；忙即降级，绝不排在慢 COM 后。

    与物理输入 ``_run_in_executor`` 不同：这里没有世界写入，超时/取消时无需
    等待卡死 worker 才能释放 ``io_lock``。通用只读助手负责取消排队任务、放弃
    运行中任务并消费迟到结果；本层只把忙/超时映射为固定隐私安全原因。
    """
    from . import executors as _executors

    try:
        return await _executors.run_in_if_idle_bounded(
            _executors.UIA_POOL, func, *args, timeout_s=timeout_s, **kwargs,
        )
    except PhysicalError as error:
        if error.kind is ErrorKind.BUSY:
            raise _UiaReadBusy from None
        raise
    except asyncio.TimeoutError:
        raise _UiaReadTimeout from None


async def _verify_focused_value_with_retry(
    expected: str,
    before,
    *,
    clear_first: bool,
) -> dict:
    """对 UIA 异步落盘的暂态不一致有界重试，永不回显控件文本。"""
    loop = asyncio.get_running_loop()
    deadline = loop.time() + max(0, _VALUE_VERIFY_TIMEOUT_MS / 1000)
    last: dict | None = None
    first = True
    while True:
        remaining = deadline - loop.time()
        if not first and remaining <= 0:
            return last or {"available": False, "reason": "value_verification_timeout"}
        # 首次读取始终允许一次；零重试预算的旧测试/调用形状仍得到真实首读结果。
        read_timeout = remaining if remaining > 0 else _UIA_READ_TIMEOUT_MS / 1000
        try:
            last = await _run_uia_read(
                verify_focused_value,
                expected,
                before,
                clear_first=clear_first,
                timeout_s=read_timeout,
            )
        except _UiaReadTimeout:
            return last or {"available": False, "reason": "value_verification_timeout"}
        except _UiaReadBusy:
            return last or {"available": False, "reason": "value_verification_busy"}
        first = False
        if last.get("matched") is True or last.get("available") is not True:
            return last
        remaining = deadline - loop.time()
        if remaining <= 0:
            return last
        await asyncio.sleep(min(_VALUE_VERIFY_POLL_MS / 1000, remaining))


def _mac_fail_safe_check(pa, screen_px: tuple[int, int], domain: dict | None = None) -> None:
    if not pa.FAILSAFE:
        return
    if domain is None:
        domain = _dpi.mac_display_domain(screen_px)
    x, y = _dpi.mac_cursor_point(screen_px, domain)
    point_w, point_h = domain["point_size"]
    corners = {
        (0, 0),
        (0, int(point_h) - 1),
        (int(point_w) - 1, 0),
        (int(point_w) - 1, int(point_h) - 1),
    }
    if (int(round(x)), int(round(y))) in corners:
        raise pa.FailSafeException(
            f"macOS fail-safe triggered from cursor at point corner ({x}, {y})"
        )


def _require_keyboard_key(pa, key: str) -> None:
    if pa.platformModule.keyboardMapping.get(key) is None:
        raise PhysicalError(
            ErrorKind.UNKNOWN_KEY,
            f"key {key!r} is not supported by the {sys.platform} keyboard backend",
        )


def _win32_scan_code(vk: int) -> int:
    import ctypes

    scan = int(ctypes.windll.user32.MapVirtualKeyW(vk, 0))
    if scan == 0:
        raise PhysicalError(
            ErrorKind.UNKNOWN_KEY,
            f"Win32 key {vk:#x} has no scan code",
        )
    return scan


def _win32_keybd_event(vk: int, scan: int, flags: int) -> None:
    import ctypes

    ctypes.windll.user32.keybd_event(vk, scan, flags, 0)


def _press_hotkey_native(
    pa, keys: list[str], screen_px: tuple[int, int] | None = None,
    held_keys: tuple[str, ...] = (),
    *, expected_window_id: str | None = None, delivery_started: bool = False,
) -> None:
    backend = pa.platformModule
    for key in keys:
        _require_keyboard_key(pa, key)

    persistent = set(held_keys)
    use_win32_navigation = (
        sys.platform == "win32" and len(keys) == 2 and keys[0] == "alt" and keys[1] in ("left", "right")
    )
    navigation_vk = {"left": 0x25, "right": 0x27}.get(keys[1]) if use_win32_navigation else None
    alt_scan = _win32_scan_code(0xA4) if use_win32_navigation else 0
    navigation_scan = _win32_scan_code(navigation_vk) if navigation_vk is not None else 0

    def key_down(key: str) -> None:
        if not use_win32_navigation:
            backend._keyDown(key)
        elif key == "alt":
            _win32_keybd_event(0xA4, alt_scan, 0)
        else:
            _win32_keybd_event(navigation_vk, navigation_scan, 0x1)

    def key_up(key: str) -> None:
        if not use_win32_navigation:
            backend._keyUp(key)
        elif key == "alt":
            _win32_keybd_event(0xA4, alt_scan, 0x2)
        else:
            _win32_keybd_event(navigation_vk, navigation_scan, 0x3)

    pressed: list[str] = []
    pending: str | None = None
    try:
        for key in keys:
            if key in persistent:
                continue
            if expected_window_id is not None:
                _assert_expected_window_id(
                    expected_window_id,
                    delivery=None if delivery_started or pressed else "not_sent",
                )
            if sys.platform == "darwin":
                _mac_fail_safe_check(pa, screen_px)
            else:
                pa.failSafeCheck()
            begin_dispatch()
            pending = key
            key_down(key)
            if use_win32_navigation:
                time.sleep(0.05)
            pressed.append(key)
            pending = None
        for key in reversed(pressed):
            if sys.platform == "darwin":
                _mac_fail_safe_check(pa, screen_px)
            else:
                pa.failSafeCheck()
            key_up(key)
            pressed.pop()
    except BaseException as error:
        cleanup = list(reversed(pressed))
        if pending is not None:
            cleanup.insert(0, pending)
        release_errors = []
        for key in cleanup:
            try:
                key_up(key)
            except BaseException as release_error:  # noqa: BLE001
                release_errors.append(f"{type(release_error).__name__}: {release_error}")
        if release_errors:
            raise PhysicalError(
                ErrorKind.INTERNAL_ERROR,
                f"key sequence failed: {type(error).__name__}: {error}; "
                f"cleanup failed: {'; '.join(release_errors)}",
            ) from error
        raise


_SHIFTED_TEXT_KEYS = {
    "~": "`", "!": "1", "@": "2", "#": "3", "$": "4", "%": "5",
    "^": "6", "&": "7", "*": "8", "(": "9", ")": "0", "_": "-",
    "+": "=", "{": "[", "}": "]", "|": "\\", ":": ";", '"': "'",
    "<": ",", ">": ".", "?": "/",
}


def _text_key_plan(text: str) -> list[list[str]]:
    plan: list[list[str]] = []
    index = 0
    while index < len(text):
        char = text[index]
        if char == "\r" and index + 1 < len(text) and text[index + 1] == "\n":
            plan.append(["enter"])
            index += 2
            continue
        if char in ("\r", "\n"):
            plan.append(["enter"])
        elif char == "\t":
            plan.append(["tab"])
        elif "A" <= char <= "Z":
            plan.append(["shift", char.lower()])
        elif char in _SHIFTED_TEXT_KEYS:
            plan.append(["shift", _SHIFTED_TEXT_KEYS[char]])
        else:
            plan.append([char])
        index += 1
    return plan


def _validate_text_scalar(char: str) -> None:
    code = ord(char)
    if code == 0 or 0x80 <= code <= 0x9F or 0xD800 <= code <= 0xDFFF:
        raise PhysicalError(
            ErrorKind.INVALID_ARGS,
            f"text contains unsupported control or surrogate U+{code:04X}",
        )


def _mac_unicode_units(char: str) -> tuple[int, ...]:
    _validate_text_scalar(char)
    encoded = char.encode("utf-16-le")
    return tuple(
        int.from_bytes(encoded[offset:offset + 2], "little")
        for offset in range(0, len(encoded), 2)
    )


def _mac_text_plan(text: str) -> list[tuple[str, list[str] | tuple[int, ...]]]:
    plan: list[tuple[str, list[str] | tuple[int, ...]]] = []
    index = 0
    while index < len(text):
        char = text[index]
        if char == "\r" and index + 1 < len(text) and text[index + 1] == "\n":
            plan.append(("keys", ["enter"]))
            index += 2
            continue
        if ord(char) == 0:
            _mac_unicode_units(char)
        if ord(char) < 128:
            plan.append(("keys", _text_key_plan(char)[0]))
        else:
            plan.append(("unicode", _mac_unicode_units(char)))
        index += 1
    return plan


_MAC_MODIFIER_FLAG_NAMES = {
    "shift": "kCGEventFlagMaskShift",
    "ctrl": "kCGEventFlagMaskControl",
    "alt": "kCGEventFlagMaskAlternate",
    "command": "kCGEventFlagMaskCommand",
}


def _require_mac_unicode_backend(pa, held_keys: tuple[str, ...] = ()):
    quartz = getattr(getattr(pa, "platformModule", None), "Quartz", None)
    required = ("CGEventCreateKeyboardEvent", "CGEventKeyboardSetUnicodeString", "CGEventPost")
    if quartz is None or any(not callable(getattr(quartz, name, None)) for name in required) \
            or not hasattr(quartz, "kCGHIDEventTap"):
        raise PhysicalError(
            ErrorKind.INTERNAL_ERROR,
            "macOS Quartz Unicode keyboard events are unavailable",
        )
    if held_keys:
        for key in held_keys:
            if key not in _MAC_MODIFIER_FLAG_NAMES \
                    or not hasattr(quartz, _MAC_MODIFIER_FLAG_NAMES[key]):
                raise PhysicalError(
                    ErrorKind.INTERNAL_ERROR,
                    "macOS Quartz Unicode modifier flags are unavailable",
                )
        if not callable(getattr(quartz, "CGEventSetFlags", None)):
            raise PhysicalError(
                ErrorKind.INTERNAL_ERROR,
                "macOS Quartz Unicode modifier flags are unavailable",
            )
    return quartz


def _mac_unicode_flags(quartz, held_keys: tuple[str, ...]) -> int:
    return sum(
        int(getattr(quartz, _MAC_MODIFIER_FLAG_NAMES[key]))
        for key in set(held_keys)
    )


def _prepare_mac_text_plan(
    pa, text: str, held_keys: tuple[str, ...] = (),
) -> list[tuple[str, list[str] | tuple[int, ...]]]:
    plan = _mac_text_plan(text)
    if any(kind == "unicode" for kind, _payload in plan):
        _require_mac_unicode_backend(pa, held_keys)
    for kind, payload in plan:
        if kind == "keys":
            for key in payload:
                _require_keyboard_key(pa, key)
    return plan


def _validate_text_keys(pa, text: str, held_keys: tuple[str, ...] = ()) -> None:
    if sys.platform == "darwin":
        _prepare_mac_text_plan(pa, text, held_keys)
        return
    for keys in _text_key_plan(text):
        for key in keys:
            _require_keyboard_key(pa, key)


def _post_mac_unicode_event(
    quartz, units: tuple[int, ...], down: bool, flags: int = 0,
) -> None:
    event = quartz.CGEventCreateKeyboardEvent(None, 0, down)
    if event is None:
        raise OSError("CGEventCreateKeyboardEvent returned no Unicode keyboard event")
    # PyObjC requires array('h') for UniChar*; signed values preserve surrogate bit patterns.
    unichars = array.array("h", (unit if unit < 0x8000 else unit - 0x10000 for unit in units))
    quartz.CGEventKeyboardSetUnicodeString(event, len(unichars), unichars)
    if flags:
        quartz.CGEventSetFlags(event, flags)
    quartz.CGEventPost(quartz.kCGHIDEventTap, event)


def _press_mac_unicode_native(
    pa, units: tuple[int, ...], screen_px: tuple[int, int] | None = None,
    held_keys: tuple[str, ...] = (),
) -> None:
    quartz = _require_mac_unicode_backend(pa, held_keys)
    flags = _mac_unicode_flags(quartz, held_keys) if held_keys else 0
    release_pending = False
    try:
        _mac_fail_safe_check(pa, screen_px)
        begin_dispatch()
        release_pending = True
        _post_mac_unicode_event(quartz, units, True, flags)
        _mac_fail_safe_check(pa, screen_px)
        _post_mac_unicode_event(quartz, units, False, flags)
        release_pending = False
    except BaseException as error:
        if release_pending:
            try:
                _post_mac_unicode_event(quartz, units, False, flags)
            except BaseException as release_error:  # noqa: BLE001
                raise PhysicalError(
                    ErrorKind.INTERNAL_ERROR,
                    f"Unicode key sequence failed: {type(error).__name__}: {error}; "
                    f"cleanup failed: {type(release_error).__name__}: {release_error}",
                ) from error
        raise


def _type_text_native(
    pa, text: str, screen_px: tuple[int, int] | None = None,
    held_keys: tuple[str, ...] = (),
) -> None:
    if sys.platform == "darwin":
        for kind, payload in _prepare_mac_text_plan(pa, text, held_keys):
            if kind == "keys":
                _press_hotkey_native(pa, payload, screen_px, held_keys)
            else:
                _press_mac_unicode_native(pa, payload, screen_px, held_keys)
        return
    _validate_text_keys(pa, text)
    for keys in _text_key_plan(text):
        _press_hotkey_native(pa, keys, screen_px, held_keys)


def _mac_scroll(pa, clicks: int, *, horizontal: bool) -> None:
    quartz = pa.platformModule.Quartz
    magnitude = abs(clicks)
    sign = 1 if clicks > 0 else -1
    movements = [sign * 10] * (magnitude // 10)
    if magnitude % 10:
        movements.append(sign * (magnitude % 10))
    for movement in movements:
        if horizontal:
            event = quartz.CGEventCreateScrollWheelEvent(
                None, quartz.kCGScrollEventUnitLine, 2, 0, movement,
            )
        else:
            event = quartz.CGEventCreateScrollWheelEvent(
                None, quartz.kCGScrollEventUnitLine, 1, movement,
            )
        quartz.CGEventPost(quartz.kCGHIDEventTap, event)


def _release_mouse_button_unchecked(pa, x: int, y: int, button: str = "left") -> None:
    """Public mouseUp re-enters FAILSAFE, which can strand a held button."""
    pa.platformModule._mouseUp(x, y, button)


def _release_left_button_unchecked(pa, x: int, y: int) -> None:
    _release_mouse_button_unchecked(pa, x, y, "left")


def _mac_move_to(
    pa,
    x: int,
    y: int,
    duration: float,
    screen_px: tuple[int, int],
    *,
    drag: bool = False,
    on_step: Callable[[int, int], None] | None = None,
) -> None:
    """Interpolate in point space without using PyAutoGUI's broken position() origin."""
    domain = _dpi.mac_display_domain(screen_px) if duration > pa.MINIMUM_DURATION or pa.FAILSAFE else None

    def step_to(step_x: int, step_y: int) -> None:
        _mac_fail_safe_check(pa, screen_px, domain)
        begin_dispatch()
        if drag:
            pa.dragTo(step_x, step_y, duration=0.0, _pause=False, mouseDownUp=False)
        else:
            pa.moveTo(step_x, step_y, duration=0.0, _pause=False)
        if on_step is not None:
            on_step(step_x, step_y)

    if duration <= pa.MINIMUM_DURATION:
        step_to(x, y)
        return
    start_x, start_y = _dpi.mac_cursor_point(screen_px, domain)
    num_steps = max(1, int(duration / pa.MINIMUM_SLEEP))
    sleep_amount = duration / num_steps
    for step in range(1, num_steps + 1):
        time.sleep(sleep_amount)
        progress = step / num_steps
        step_to(
            int(round(start_x + (x - start_x) * progress)),
            int(round(start_y + (y - start_y) * progress)),
        )


# ─── 公开 API ───


class _InputHold:
    __slots__ = ("hold_id", "kind", "target", "physical_target", "modifier", "ttl_ms", "deadline")

    def __init__(
        self, hold_id: str, kind: Literal["key", "mouse"], target: str,
        physical_target: str, modifier: str | None, ttl_ms: int, deadline: float,
    ) -> None:
        self.hold_id = hold_id
        self.kind = kind
        self.target = target
        self.physical_target = physical_target
        self.modifier = modifier
        self.ttl_ms = ttl_ms
        self.deadline = deadline


class InputController:
    """鼠标键盘控制器。

    所有方法异步；运行层永不抛错（异常由 ``safe_call`` 转失败响应）。
    """

    # 屏幕尺寸缓存带 TTL：分辨率热插拔 / 显示器切换后坐标换算不会
    # 终身停留在旧值（J 纪元修复：旧实现首次缓存后永不失效）。
    SCREEN_SIZE_TTL_S = 30.0

    def __init__(self, config: ActionConfig) -> None:
        self.cfg = config
        self._dry_run = False
        self._screen_size: tuple[int, int] | None = None
        self._screen_size_at: float = 0.0
        # ΠΑΝ-81: 缓存键含 DPI 域指纹（domain_epoch = 感知档位 + 系统 DPI）
        self._screen_size_epoch: tuple | None = None
        self._holds: dict[str, _InputHold] = {}
        self._consumed_holds: deque[str] = deque(maxlen=128)
        self._hold_audit: deque[dict] = deque(maxlen=128)
        self._hold_audit_seq = 0
        self._hold_expiry_tasks: dict[str, asyncio.Task] = {}

    def set_dry_run(self, dry: bool) -> None:
        self._dry_run = dry

    async def _post_action_pause(self) -> None:
        """Yield only when the caller does not own the settle phase.

        Direct input endpoints retain the configured compatibility pause.  The
        atomic action endpoint performs its own deadline-bounded ``wait_stable``
        immediately after the physical write, so sleeping here would duplicate
        the same settling interval and add fixed tail latency to every action.
        The flag is scoped by ``run_atomic_action`` while it already owns the
        physical IO lock, which keeps the optimization local to that path.
        """
        if getattr(self, "_atomic_settle_owned", False):
            return
        delay_ms = max(0, int(self.cfg.pause_after_action_ms))
        if delay_ms:
            await asyncio.sleep(delay_ms / 1000)

    async def get_screen_size(self) -> tuple[int, int]:
        """获取屏幕尺寸（TTL 缓存 + DPI 域感知失效）。

        ΠΑΝ-81：读数域 = 进程 DPI 感知档位（契约下恒物理像素，见 dpi.py）。
        缓存键含域指纹 —— 第三方库中途翻转进程感知（C2-5 H-2 的 30s 窗口
        内旧逻辑读数换算新物理坐标病灶）、或显示器 DPI 档变化时，缓存立即
        失效重查，绝不用旧域读数换算新域像素。
        """
        now = time.monotonic()
        epoch = _dpi.domain_epoch()
        if (
            self._screen_size is None
            or now - self._screen_size_at > self.SCREEN_SIZE_TTL_S
            or self._screen_size_epoch != epoch  # ΠΑΝ-81: 域翻转 ⇒ 立即失效
        ):
            def _read_size():
                # 懒加载可能触发第三方 import / DPI 锁定，必须与 size() 共享同一硬预算。
                return _get_pyautogui().size()

            try:
                size = await run_in_bounded(
                    INPUT_POOL, _read_size, timeout_s=self.cfg.input_read_timeout_s,
                )
                self._screen_size = (int(size.width), int(size.height))
                self._screen_size_at = now
                self._screen_size_epoch = epoch
            except asyncio.TimeoutError:
                # 刷新超时 ≠ 原生不可用：旧尺寸可能已过期，绝不能悄悄参与物理坐标换算。
                raise
            except PhysicalError as e:
                if e.kind is ErrorKind.BUSY:
                    raise
                if os.environ.get("DSH_PHYSICAL_TEST_SCREEN") == "1":
                    self._screen_size = (128, 128)
                    self._screen_size_at = now
                    self._screen_size_epoch = epoch
                    return self._screen_size
                # 普通受控失败仅允许回退同一 DPI 域旧缓存；域翻转后旧读数必须失效。
                if self._screen_size is None or self._screen_size_epoch != epoch:
                    raise
            except Exception as e:  # noqa: BLE001
                if os.environ.get("DSH_PHYSICAL_TEST_SCREEN") == "1":
                    self._screen_size = (128, 128)
                    self._screen_size_at = now
                    self._screen_size_epoch = epoch
                    return self._screen_size
                if self._screen_size is None or self._screen_size_epoch != epoch:
                    raise PhysicalError(
                        ErrorKind.SCREEN_CAPTURE_FAILED,
                        f"cannot detect screen size: {e}",
                    ) from e
        return self._screen_size

    def _normalize_to_pixel(self, x: float, y: float) -> tuple[int, int]:
        """归一化坐标 → 像素坐标。

        ``PhysicalError(OUT_OF_BOUNDS)``：坐标越 [0,1]；
        ``PhysicalError(INTERNAL_ERROR)``：屏幕尺寸未初始化（理论不可达）。
        """
        if not (0.0 <= x <= 1.0 and 0.0 <= y <= 1.0):
            raise PhysicalError(
                ErrorKind.OUT_OF_BOUNDS,
                f"coordinates out of [0,1]: ({x}, {y})",
            )
        if self._screen_size is None:
            raise PhysicalError(
                ErrorKind.INTERNAL_ERROR,
                "screen size not initialized (call get_screen_size first)",
            )
        w, h = self._screen_size
        # -1 防止 round(1.0 * w) = w 越界
        px = min(int(round(x * w)), w - 1)
        py = min(int(round(y * h)), h - 1)
        return max(0, px), max(0, py)

    async def click(
        self, x: float, y: float, button: str = "left", click_count: int = 1,
        dry_run: bool | None = None, modifiers: list[str] | None = None,
        before_dispatch: Callable[[], Awaitable[None]] | None = None,
        expected_window_id: str | None = None,
        expected_control_token: str | None = None,
        check_frame: Callable[[int, int, tuple[int, int]], Awaitable[DispatchGuard | None]] | None = None,
    ) -> dict:
        """点击鼠标（公共门面：物理段经 io_lock 串行 —— 一台躯体）。

        返回 ``{ pixel, screen, click_count }`` 用于审计回执。
        ``click_count`` 仅允许整数 1/2；双击的两组按下/释放同锁完成。
        ``dry_run``：调用级覆盖；None = 沿用控制器标志。
        """
        async with _get_lock():
            check_dispatch()
            if before_dispatch is not None:
                await before_dispatch()
            return await self.click_core(x, y, button, click_count, dry_run, modifiers,
                                         expected_window_id=expected_window_id, expected_control_token=expected_control_token,
                                         **({"check_frame": check_frame} if check_frame is not None else {}))

    async def click_core(
        self, x: float, y: float, button: str = "left", click_count: int = 1,
        dry_run: bool | None = None, modifiers: list[str] | None = None,
        expected_window_id: str | None = None,
        expected_control_token: str | None = None,
        check_frame: Callable[[int, int, tuple[int, int]], Awaitable[DispatchGuard | None]] | None = None,
    ) -> dict:
        """锁内核心（Φ-3）：调用方已持 io_lock —— 原子编排专用通道。"""
        dry = self._dry_run if dry_run is None else dry_run
        expected_window_id = _expected_window_id_or_error(expected_window_id)
        if expected_control_token is not None and (
            not isinstance(expected_control_token, str) or len(expected_control_token) != 64
            or any(c not in "0123456789abcdef" for c in expected_control_token)
            or not expected_window_id or click_count != 1 or button != "left" or modifiers
        ):
            raise PhysicalError(ErrorKind.INVALID_ARGS, "invalid guarded control click", delivery="not_sent")
        if type(click_count) is not int or click_count not in (1, 2):
            raise PhysicalError(ErrorKind.INVALID_ARGS, "click_count must be integer 1 or 2")
        if button not in _BUTTON_MAP:
            raise PhysicalError(
                ErrorKind.UNKNOWN_BUTTON,
                f"unknown mouse button: {button!r} (allowed: left/right/middle)",
            )
        btn = _BUTTON_MAP[button]
        normalized_modifiers = _pointer_modifiers_or_error(modifiers)
        mapped_modifiers = _mapped_pointer_modifiers(normalized_modifiers)
        if expected_window_id is not None and sys.platform != "win32":
            raise PhysicalError(
                ErrorKind.INVALID_ARGS,
                "expected_window_id is only supported for Windows host input",
                delivery="not_sent",
            )
        size = await self.get_screen_size()
        px, py = self._normalize_to_pixel(x, y)

        if dry:
            return {"pixel": {"x": px, "y": py}, "screen": {"width": size[0], "height": size[1]}, "click_count": click_count}

        self._assert_pointer_button_available_locked(btn)
        pa = _get_pyautogui()
        exec_x, exec_y = px, py
        if sys.platform == "darwin":
            exec_x, exec_y = await _run_in_executor(_dpi.mac_pixel_to_point, px, py, size, _preparation=True)
            await _run_in_executor(_mac_fail_safe_check, pa, size, _preparation=True)
        # The guard runs after size and platform conversion, on the original
        # screenshot pixel, before any modifier, button or pointer input.
        if expected_control_token is not None:
            from .control_identity import verify_click_area

            # Only read on the bounded worker. A timeout must never leave
            # behind a pending input. The input worker rechecks foreground.
            try:
                confirmed = await _run_uia_read(
                    verify_click_area, exec_x, exec_y, expected_control_token,
                    timeout_s=_UIA_READ_TIMEOUT_MS / 1000,
                )
            except Exception:
                confirmed = False
            if confirmed is not True:
                raise PhysicalError(ErrorKind.INVALID_STATE, "control identity or hit area changed", delivery="not_sent")
        guard = await check_frame(px, py, size) if check_frame is not None else None
        if guard is not None:
            if (expected_window_id != f"win32:{guard.control.receiver.window}" or mapped_modifiers
                    or click_count != 1 or button != "left"):
                raise PhysicalError(ErrorKind.INVALID_STATE, "screenshot control window changed", delivery="not_sent")
            cancelled = threading.Event()
            await _run_in_executor(_guarded_click_native, pa, exec_x, exec_y, btn, expected_window_id,
                                   guard, cancelled, _cancel_event=cancelled, _preparation=True)
        elif mapped_modifiers:
            await _run_in_executor(
                _modified_click_native, pa, exec_x, exec_y, btn, click_count, mapped_modifiers,
                self._held_key_targets_locked(), expected_window_id, _preparation=True,
            )
        elif click_count == 1 and expected_window_id is not None:
            await _run_in_executor(_guarded_click_native, pa, exec_x, exec_y, btn, expected_window_id, _preparation=True)
        elif click_count == 1:
            await _run_in_executor(pa.click, exec_x, exec_y, button=btn, _pause=False)
        else:
            for attempt in range(2):
                guarded_press = threading.Event() if expected_window_id is not None else None
                try:
                    if guarded_press is not None:
                        await _run_in_executor(
                            _guarded_mouse_down_native, pa, exec_x, exec_y, btn, expected_window_id,
                            delivery="not_sent" if attempt == 0 else None,
                            pressed=guarded_press, _preparation=True,
                        )
                    else:
                        await _run_in_executor(pa.mouseDown, exec_x, exec_y, button=btn, _pause=False)
                    await _run_in_executor(pa.mouseUp, exec_x, exec_y, button=btn, _pause=False, _release=True)
                except DispatchExpired:
                    raise
                except BaseException as error:
                    if guarded_press is None or guarded_press.is_set():
                        try:
                            await _run_in_executor(pa.mouseUp, exec_x, exec_y, button=btn, _pause=False, _release=True)
                        except BaseException as cleanup_error:
                            if isinstance(error, asyncio.CancelledError):
                                if error.__cause__ is None:
                                    error.__cause__ = cleanup_error
                                raise error
                            if isinstance(cleanup_error, asyncio.CancelledError):
                                raise cleanup_error from error
                            raise PhysicalError(
                                ErrorKind.INTERNAL_ERROR,
                                f"mouse click release cleanup failed: {type(error).__name__}: {error}; "
                                f"{type(cleanup_error).__name__}: {cleanup_error}",
                            ) from error
                    raise
        await self._post_action_pause()

        return {"pixel": {"x": px, "y": py}, "screen": {"width": size[0], "height": size[1]}, "click_count": click_count}

    async def type_text(
        self, text: str, clear_first: bool = False, dry_run: bool | None = None,
        *, expected_window_id: str | None = None, verify_value: bool = False,
        expected_field: str | None = None, expected_anchor: EditAnchor | None = None,
    ) -> dict:
        """输入文本（公共门面：物理段经 io_lock 串行）。

        ``clear_first=True``：Mac=Cmd+A / Win=Ctrl+A 然后 Backspace 全选删除。
        ``dry_run``：调用级覆盖（见 ``click`` —— 并发安全）。
        ``expected_window_id``：Windows HWND 身份；锁内初始/注入前复核，dry-run 只校验语法。
        """
        async with _get_lock():
            check_dispatch()
            return await self.type_core(
                text, clear_first, dry_run,
                expected_window_id=expected_window_id, verify_value=verify_value,
                **({"expected_field": expected_field} if expected_field is not None else {}),
                **({"expected_anchor": expected_anchor} if expected_anchor is not None else {}),
            )

    async def type_core(
        self, text: str, clear_first: bool = False, dry_run: bool | None = None,
        verify_value: bool = False, *, expected_window_id: str | None = None,
        expected_field: str | None = None, expected_anchor: EditAnchor | None = None,
    ) -> dict:
        """锁内核心（Σ-1）：调用方已持 io_lock —— 原子编排专用通道。

        clear_first 的 ctrl+a/backspace 与输入本体在同一临界区内 ——
        "清空"与"输入"对一个读者而言不可分割（旧三段路里它们本就同锁，
        此处只是把这条不变式显式化为可编排的核心）。
        """
        dry = self._dry_run if dry_run is None else dry_run
        expected_window_id = _expected_window_id_or_error(expected_window_id)
        if expected_anchor is not None and not expected_field:
            raise PhysicalError(ErrorKind.INVALID_ARGS, "missing field identity", delivery="not_sent")
        if expected_field is not None and (
            not expected_window_id or not verify_value or clear_first or not text
            or len(text) > 128 or not text.isprintable() or self._held_key_targets_locked()
        ):
            raise PhysicalError(ErrorKind.INVALID_ARGS, "unsafe field input", delivery="not_sent")
        for char in text:
            _validate_text_scalar(char)
        if dry:
            return {"typed_chars": len(text)}

        # Reject a stale/non-Windows identity before loading the backend or touching keys.
        if expected_window_id is not None:
            await _run_in_executor(_assert_expected_window_id, expected_window_id, _preparation=True)
        pa = _get_pyautogui()
        self._assert_text_holds_compatible_locked(text, clear_first)
        value_before = None
        before_value_reason = "before_value_unavailable"
        if expected_field is not None:
            from .native_fields import empty_focused_edit

            try:
                value_before = await _run_uia_read(
                    empty_focused_edit, expected_window_id, expected_field, text, expected_anchor,
                    timeout_s=_UIA_READ_TIMEOUT_MS / 1000,
                )
            except Exception:
                value_before = None
            if value_before is None:
                raise PhysicalError(ErrorKind.INVALID_STATE, "field identity or state changed", delivery="not_sent")
        elif verify_value:
            try:
                value_before = await _run_uia_read(
                    capture_focused_value,
                    timeout_s=_UIA_READ_TIMEOUT_MS / 1000,
                )
            except _UiaReadTimeout:
                value_before = None
                before_value_reason = "before_value_timeout"
            except _UiaReadBusy:
                value_before = None
                before_value_reason = "before_value_busy"
            except Exception:  # noqa: BLE001 —— 验证通道 fail-open，绝不阻断物理输入
                value_before = None
        delivery_started = False
        mac_size = await self.get_screen_size() if sys.platform == "darwin" and (clear_first or text) else None
        if clear_first and text and sys.platform != "win32":
            await _run_in_executor(
                _validate_text_keys, pa, text,
                self._held_key_targets_locked(modifiers_only=True), _preparation=True,
            )
        if clear_first:
            select_all = ["command", "a"] if sys.platform == "darwin" else ["ctrl", "a"]
            await _run_in_executor(
                _press_hotkey_native, pa, select_all, mac_size,
                self._held_key_targets_locked(),
                expected_window_id=expected_window_id, delivery_started=delivery_started, _preparation=True,
            )
            delivery_started = True
            await _run_in_executor(
                _press_hotkey_native, pa, ["backspace"], mac_size,
                self._held_key_targets_locked(),
                expected_window_id=expected_window_id, delivery_started=delivery_started, _preparation=True,
            )
        if sys.platform == "win32" and text:
            # IME-proof：SendInput UNICODE 直注（见模块顶部战果注记）。
            # R5-2（D5）：换行按 _newline_plan 归一为真回车键事件 —— 事件数
            # 对账以同一计划为尺（每原子 down+up = 2 事件；\r\n 记 1 原子）。
            expected = len(_newline_plan(text)) * 2

            def _send_text() -> int:
                pa.failSafeCheck()
                _assert_expected_window_id(
                    expected_window_id,
                    delivery=None if delivery_started else "not_sent",
                )
                begin_dispatch()
                return _type_unicode(text)

            sent = await _run_in_executor(_send_text, _preparation=True)
            if sent < expected:
                raise PhysicalError(
                    ErrorKind.INTERNAL_ERROR,
                    f"SendInput(unicode) incomplete: {sent}/{expected} events",
                )
        elif text:
            await _run_in_executor(
                _type_text_native, pa, text, mac_size,
                self._held_key_targets_locked(modifiers_only=True), _preparation=True,
            )
        await self._post_action_pause()

        receipt = {"typed_chars": len(text)}
        if verify_value:
            if value_before is None:
                receipt["value_match"] = {
                    "available": False,
                    "reason": before_value_reason,
                }
            else:
                try:
                    receipt["value_match"] = await _verify_focused_value_with_retry(
                        text,
                        value_before,
                        clear_first=clear_first,
                    )
                except Exception:  # noqa: BLE001 —— 验证通道 fail-open
                    receipt["value_match"] = {
                        "available": False,
                        "reason": "value_verification_failed",
                    }
        return receipt

    async def scroll(self, direction: str, amount: int, dry_run: bool | None = None) -> dict:
        """滚动鼠标滚轮（公共门面：物理段经 io_lock 串行）。

        ``amount`` 是 pyautogui 的 clicks 单位。
        ``dry_run``：调用级覆盖（见 ``click`` —— 并发安全）。
        """
        async with _get_lock():
            check_dispatch()
            return await self.scroll_core(direction, amount, dry_run)

    async def scroll_core(self, direction: str, amount: int, dry_run: bool | None = None) -> dict:
        """锁内核心（Φ-3）：调用方已持 io_lock。"""
        if direction not in {"up", "down", "left", "right"}:
            raise PhysicalError(
                ErrorKind.INVALID_ARGS,
                f"unknown scroll direction: {direction!r}",
            )
        if amount <= 0 or amount > 1000:
            raise PhysicalError(
                ErrorKind.INVALID_ARGS,
                f"scroll amount out of range: {amount} (1-1000)",
            )

        dry = self._dry_run if dry_run is None else dry_run
        if dry:
            return {"scrolled": amount}

        pa = _get_pyautogui()
        if sys.platform == "darwin":
            size = await self.get_screen_size()
            await _run_in_executor(_mac_fail_safe_check, pa, size, _preparation=True)
        # pyautogui scroll: 正数=up, 负数=down；horizontal_scroll: 正数=right, 负数=left
        if direction == "up":
            if sys.platform == "darwin":
                await _run_in_executor(_mac_scroll, pa, amount, horizontal=False)
            else:
                await _run_in_executor(pa.scroll, amount)
        elif direction == "down":
            if sys.platform == "darwin":
                await _run_in_executor(_mac_scroll, pa, -amount, horizontal=False)
            else:
                await _run_in_executor(pa.scroll, -amount)
        elif direction == "right":
            if sys.platform == "darwin":
                await _run_in_executor(_mac_scroll, pa, amount, horizontal=True)
            else:
                await _run_in_executor(pa.hscroll, amount)
        else:  # left
            if sys.platform == "darwin":
                await _run_in_executor(_mac_scroll, pa, -amount, horizontal=True)
            else:
                await _run_in_executor(pa.hscroll, -amount)
        await self._post_action_pause()

        return {"scrolled": amount}

    _HOLD_TTL_DEFAULT_MS = 30_000
    _HOLD_TTL_MAX_MS = 120_000
    _HOLD_CAPACITY = 8

    @staticmethod
    def _hold_ttl_ms(value: object) -> int:
        if type(value) is not int or not 1 <= value <= InputController._HOLD_TTL_MAX_MS:
            raise PhysicalError(
                ErrorKind.INVALID_ARGS,
                f"ttl_ms must be an integer in [1,{InputController._HOLD_TTL_MAX_MS}]",
            )
        return value

    def _record_hold_audit_locked(self, event: str, hold: _InputHold, **extra) -> None:
        self._hold_audit_seq += 1
        self._hold_audit.append({
            "audit_seq": self._hold_audit_seq,
            "event": event,
            "hold_id": hold.hold_id,
            "kind": hold.kind,
            "target": hold.target,
            "ttl_ms": hold.ttl_ms,
            **extra,
        })

    def _held_key_targets_locked(self, *, modifiers_only: bool = False) -> tuple[str, ...]:
        return tuple(
            hold.physical_target for hold in self._holds.values()
            if hold.kind == "key" and (not modifiers_only or hold.modifier is not None)
        )

    def _assert_pointer_button_available_locked(self, button: str) -> None:
        if any(hold.kind == "mouse" and hold.physical_target == button for hold in self._holds.values()):
            raise PhysicalError(
                ErrorKind.INVALID_STATE,
                f"mouse button already held by an active lease: {button}",
            )

    def _assert_text_holds_compatible_locked(self, text: str, clear_first: bool) -> None:
        if sys.platform == "darwin":
            plans = [payload for kind, payload in _mac_text_plan(text) if kind == "keys"]
        else:
            plans = _text_key_plan(text)
        if clear_first:
            plans.append(["backspace"])
        held_modifiers = set(self._held_key_targets_locked(modifiers_only=True))
        held_keys = set(self._held_key_targets_locked())
        if clear_first:
            select_modifier = "command" if sys.platform == "darwin" else "ctrl"
            conflicting_modifiers = held_modifiers - {select_modifier}
            if conflicting_modifiers:
                raise PhysicalError(
                    ErrorKind.INVALID_STATE,
                    "clear_first cannot be combined with conflicting held modifier(s): "
                    + ", ".join(sorted(conflicting_modifiers)),
                    delivery="not_sent",
                )
        for plan in plans:
            for key in plan:
                physical = _KEY_MAP.get(key, key)
                if physical in held_keys and physical not in held_modifiers:
                    raise PhysicalError(
                        ErrorKind.INVALID_STATE,
                        f"text action conflicts with an active held key: {physical}",
                    )

    async def _dispatch_hold_down_locked(
        self, kind: Literal["key", "mouse"], target: str, physical: str,
        modifier: str | None, ttl_ms: int, dry_run: bool,
    ) -> dict:
        hold_id = f"hold_{secrets.token_hex(16)}"
        hold = _InputHold(
            hold_id, kind, target, physical, modifier, ttl_ms,
            time.monotonic() + ttl_ms / 1000,
        )
        if dry_run:
            self._record_hold_audit_locked("hold_dry_run", hold)
            return {
                "hold_id": None, "kind": kind, "target": target,
                "ttl_ms": ttl_ms, "held": False, "dry_run": True,
            }
        pa = _get_pyautogui()
        try:
            if kind == "key":
                await _run_in_executor(pa.keyDown, physical)
            else:
                await _run_in_executor(pa.mouseDown, button=physical)
        except DispatchExpired:
            # The worker never entered keyDown/mouseDown.
            raise
        except BaseException as error:
            try:
                if kind == "key":
                    await _run_in_executor(pa.keyUp, physical, _release=True)
                else:
                    await _run_in_executor(pa.mouseUp, button=physical, _release=True)
            except BaseException as cleanup_error:
                if isinstance(error, asyncio.CancelledError):
                    if error.__cause__ is None:
                        error.__cause__ = cleanup_error
                    raise
                raise PhysicalError(
                    ErrorKind.INTERNAL_ERROR,
                    f"input hold down failed: {type(error).__name__}: {error}; "
                    f"cleanup failed: {type(cleanup_error).__name__}: {cleanup_error}",
                ) from error
            if isinstance(error, asyncio.CancelledError):
                raise
            raise PhysicalError(
                ErrorKind.INTERNAL_ERROR,
                f"input hold down failed: {type(error).__name__}: {error}",
            ) from error
        self._holds[hold_id] = hold
        self._record_hold_audit_locked("hold_acquired", hold)
        self._hold_expiry_tasks[hold_id] = asyncio.create_task(
            self._expire_hold_after(hold_id, ttl_ms / 1000),
        )
        return {
            "hold_id": hold_id, "kind": kind, "target": target,
            "ttl_ms": ttl_ms, "held": True, "dry_run": False,
        }

    async def _expire_hold_after(self, hold_id: str, delay_s: float) -> None:
        retry_delay_s = max(0.05, min(1.0, delay_s))
        try:
            await asyncio.sleep(delay_s)
            while True:
                wait_for_deadline = 0.0
                async with _get_lock():
                    hold = self._holds.get(hold_id)
                    if hold is None:
                        return
                    wait_for_deadline = hold.deadline - time.monotonic()
                    if wait_for_deadline <= 0:
                        try:
                            await self._release_hold_locked(hold, "expired")
                            return
                        except PhysicalError:
                            pass
                if wait_for_deadline > 0:
                    # Timer callbacks can run a few milliseconds early on
                    # hosted Windows runners. Keep the lease alive until its
                    # actual deadline instead of silently abandoning it.
                    await asyncio.sleep(wait_for_deadline)
                    continue
                await asyncio.sleep(retry_delay_s)
                retry_delay_s = min(1.0, retry_delay_s * 2)
        except asyncio.CancelledError:
            pass
        finally:
            if self._hold_expiry_tasks.get(hold_id) is asyncio.current_task():
                self._hold_expiry_tasks.pop(hold_id, None)

    async def hold_key(
        self, key: str, ttl_ms: int = _HOLD_TTL_DEFAULT_MS,
        dry_run: bool | None = None,
    ) -> dict:
        ttl = self._hold_ttl_ms(ttl_ms)
        if not isinstance(key, str) or key.lower() not in _KEY_MAP:
            raise PhysicalError(ErrorKind.UNKNOWN_KEY, f"unknown hold key: {key!r}")
        target = key.lower()
        physical = _KEY_MAP[target]
        modifier = _POINTER_MODIFIER_ALIASES.get(target)
        dry = self._dry_run if dry_run is None else dry_run
        async with _get_lock():
            await self._expire_holds_locked()
            check_dispatch()
            if any(h.kind == "key" and h.physical_target == physical for h in self._holds.values()):
                raise PhysicalError(ErrorKind.INVALID_STATE, f"key already held: {target}")
            if len(self._holds) >= self._HOLD_CAPACITY:
                raise PhysicalError(ErrorKind.INVALID_STATE, "input hold capacity reached (8)")
            return await self._dispatch_hold_down_locked(
                "key", target, physical, modifier, ttl, dry,
            )

    async def hold_mouse(
        self, button: str = "left", ttl_ms: int = _HOLD_TTL_DEFAULT_MS,
        dry_run: bool | None = None,
    ) -> dict:
        ttl = self._hold_ttl_ms(ttl_ms)
        if not isinstance(button, str) or button not in _BUTTON_MAP:
            raise PhysicalError(ErrorKind.UNKNOWN_BUTTON, f"unknown hold mouse button: {button!r}")
        dry = self._dry_run if dry_run is None else dry_run
        async with _get_lock():
            await self._expire_holds_locked()
            check_dispatch()
            if any(h.kind == "mouse" and h.physical_target == button for h in self._holds.values()):
                raise PhysicalError(ErrorKind.INVALID_STATE, f"mouse button already held: {button}")
            if len(self._holds) >= self._HOLD_CAPACITY:
                raise PhysicalError(ErrorKind.INVALID_STATE, "input hold capacity reached (8)")
            return await self._dispatch_hold_down_locked(
                "mouse", button, button, None, ttl, dry,
            )

    async def _release_hold_locked(self, hold: _InputHold, reason: str) -> None:
        pa = _get_pyautogui()
        try:
            if hold.kind == "key":
                await _run_in_executor(pa.keyUp, hold.physical_target, _release=True)
            else:
                await _run_in_executor(pa.mouseUp, button=hold.physical_target, _release=True)
        except BaseException as error:
            self._record_hold_audit_locked(
                "hold_release_failed", hold, reason=reason,
                error=f"{type(error).__name__}: {error}",
            )
            if isinstance(error, asyncio.CancelledError):
                raise
            raise PhysicalError(
                ErrorKind.INTERNAL_ERROR,
                f"input hold release failed: {type(error).__name__}: {error}",
            ) from error
        self._holds.pop(hold.hold_id, None)
        self._consumed_holds.append(hold.hold_id)
        expiry_task = self._hold_expiry_tasks.pop(hold.hold_id, None)
        if expiry_task is not None and expiry_task is not asyncio.current_task():
            expiry_task.cancel()
        self._record_hold_audit_locked("hold_released", hold, reason=reason)

    async def _expire_holds_locked(self) -> None:
        now = time.monotonic()
        expired = [hold for hold in self._holds.values() if hold.deadline <= now]
        errors: list[BaseException] = []
        for hold in expired:
            try:
                await self._release_hold_locked(hold, "expired")
            except BaseException as error:
                errors.append(error)
        if errors:
            raise PhysicalError(
                ErrorKind.INTERNAL_ERROR,
                f"{len(errors)} expired input hold(s) could not be released",
            ) from errors[0]

    async def active_holds(self) -> list[dict]:
        async with _get_lock():
            await self._expire_holds_locked()
            now = time.monotonic()
            return [{
                "hold_id": hold.hold_id,
                "kind": hold.kind,
                "target": hold.target,
                "ttl_ms": hold.ttl_ms,
                "remaining_ms": max(0, int((hold.deadline - now) * 1000)),
            } for hold in self._holds.values()]

    async def release_hold(self, hold_id: str) -> dict:
        if not isinstance(hold_id, str) or not hold_id.startswith("hold_") or len(hold_id) > 37:
            raise PhysicalError(ErrorKind.INVALID_ARGS, "hold_id must be a leased input hold id")
        async with _get_lock():
            hold = self._holds.get(hold_id)
            if hold is None:
                if hold_id in self._consumed_holds:
                    return {"hold_id": hold_id, "released": False, "reason": "already_released"}
                raise PhysicalError(ErrorKind.INVALID_ARGS, "unknown input hold id")
            await self._expire_holds_locked()
            hold = self._holds.get(hold_id)
            if hold is None:
                return {"hold_id": hold_id, "released": False, "reason": "already_released"}
            await self._release_hold_locked(hold, "explicit")
            return {"hold_id": hold_id, "released": True, "reason": "explicit"}

    async def release_all_holds(self, reason: str = "explicit") -> dict:
        if not isinstance(reason, str) or not reason or len(reason) > 64:
            raise PhysicalError(ErrorKind.INVALID_ARGS, "release reason must be 1-64 characters")
        async with _get_lock():
            hold_ids = list(self._holds)
            errors: list[BaseException] = []
            for hold in reversed(list(self._holds.values())):
                try:
                    await self._release_hold_locked(hold, reason)
                except BaseException as error:
                    errors.append(error)
            if errors:
                raise PhysicalError(
                    ErrorKind.INTERNAL_ERROR,
                    f"{len(errors)} input hold(s) could not be released",
                ) from errors[0]
            return {"released": len(hold_ids), "hold_ids": set(hold_ids), "reason": reason}

    async def hold_audit(self) -> list[dict]:
        async with _get_lock():
            return [dict(row) for row in self._hold_audit]

    def _effective_hotkey_locked(self, mapped: list[str]) -> tuple[list[str], tuple[str, ...]]:
        held = sorted(
            (hold.physical_target for hold in self._holds.values() if hold.kind == "key"),
            key=lambda key: not any(
                hold.kind == "key" and hold.physical_target == key and hold.modifier is not None
                for hold in self._holds.values()
            ),
        )
        effective = list(held)
        for key in mapped:
            if key not in effective:
                effective.append(key)
        if len(effective) > 5:
            raise PhysicalError(
                ErrorKind.INVALID_STATE,
                "held keys plus hotkey exceed the safe chord capacity (5)",
            )
        return effective, tuple(held)

    async def press_hotkey(
        self, keys: list[str], dry_run: bool | None = None,
        before_dispatch: Callable[[list[str]], Awaitable[None]] | None = None,
        expected_effective_keys: list[str] | None = None,
        *, expected_window_id: str | None = None,
    ) -> dict:
        """组合键（公共门面：物理段经 io_lock 串行）。白名单映射 + 数量对账 + 对称按下/释放。"""
        async with _get_lock():
            check_dispatch()
            return await self.press_hotkey_core(
                keys, dry_run, before_dispatch, expected_effective_keys,
                expected_window_id=expected_window_id,
            )

    async def press_hotkey_core(
        self, keys: list[str], dry_run: bool | None = None,
        before_dispatch: Callable[[list[str]], Awaitable[None]] | None = None,
        expected_effective_keys: list[str] | None = None,
        *, expected_window_id: str | None = None,
    ) -> dict:
        """锁内核心（Φ-3）：调用方已持 io_lock。"""
        expected_window_id = _expected_window_id_or_error(expected_window_id)
        if not keys or len(keys) > 5:
            raise PhysicalError(
                ErrorKind.INVALID_ARGS,
                f"hotkey keys count out of range: {len(keys)} (1-5)",
            )

        mapped: list[str] = []
        for key in keys:
            key_lower = key.lower()
            if key_lower not in _KEY_MAP:
                raise PhysicalError(
                    ErrorKind.UNKNOWN_KEY,
                    f"unknown key: {key!r} (allowed: {', '.join(sorted(_KEY_MAP.keys()))})",
                )
            mapped.append(_KEY_MAP[key_lower])

        await self._expire_holds_locked()
        effective, held = self._effective_hotkey_locked(mapped)
        if expected_effective_keys is not None:
            expected_mapped: list[str] = []
            for key in expected_effective_keys:
                if not isinstance(key, str) or not key:
                    raise PhysicalError(
                        ErrorKind.INVALID_STATE,
                        "invalid effective hotkey snapshot",
                        delivery="not_sent",
                    )
                physical = _KEY_MAP.get(key.lower())
                if physical is None:
                    raise PhysicalError(
                        ErrorKind.INVALID_STATE,
                        "invalid effective hotkey snapshot",
                        delivery="not_sent",
                    )
                if physical not in expected_mapped:
                    expected_mapped.append(physical)
            if sorted(effective) != sorted(expected_mapped):
                raise PhysicalError(
                    ErrorKind.INVALID_STATE,
                    "effective hotkey changed after approval",
                    delivery="not_sent",
                )
        dry = self._dry_run if dry_run is None else dry_run
        if before_dispatch is not None:
            await before_dispatch(effective)
        if dry:
            return {"pressed": effective, "held": list(held)}

        pa = _get_pyautogui()
        mac_size = await self.get_screen_size() if sys.platform == "darwin" else None
        await _run_in_executor(
            _press_hotkey_native, pa, effective, mac_size, held,
            expected_window_id=expected_window_id, delivery_started=False, _preparation=True,
        )
        await self._post_action_pause()

        return {"pressed": effective, "held": list(held)}

    async def move(self, x: float, y: float, duration_ms: float = 0.0, dry_run: bool | None = None) -> dict:
        """移动鼠标（不点击）—— Z-1 交互性探针的悬停动作。

        与 ``click`` 的差异：无 ``pause_after_action_ms`` 等待 —— 探针自己
        控制悬停停留与复位时序（dwell 在调用方）。
        """
        dry = self._dry_run if dry_run is None else dry_run
        size = await self.get_screen_size()
        px, py = self._normalize_to_pixel(x, y)

        if dry:
            return {
                "pixel": {"x": px, "y": py},
                "screen": {"width": size[0], "height": size[1]},
                "dry_run": True,
            }

        async with _get_lock():
            check_dispatch()
            pa = _get_pyautogui()
            exec_x, exec_y = px, py
            if sys.platform == "darwin":
                exec_x, exec_y = await _run_in_executor(_dpi.mac_pixel_to_point, px, py, size, _preparation=True)
                await _run_in_executor(
                    _mac_move_to, pa, exec_x, exec_y, duration_ms / 1000.0, size, _preparation=True,
                )
            else:
                await _run_in_executor(
                    pa.moveTo, exec_x, exec_y,
                    duration=duration_ms / 1000.0, _pause=False,
                )

        return {"pixel": {"x": px, "y": py}}

    async def drag(
        self, start: dict, end: dict, dry_run: bool | None = None,
        modifiers: list[str] | None = None,
        before_dispatch: Callable[[], Awaitable[None]] | None = None,
        *, expected_window_id: str | None = None,
    ) -> dict:
        """Drag between normalized coordinates while holding io_lock."""
        async with _get_lock():
            check_dispatch()
            if before_dispatch is not None:
                await before_dispatch()
            return await self.drag_core(
                start, end, dry_run, modifiers, expected_window_id=expected_window_id,
            )

    async def drag_core(
        self, start: dict, end: dict, dry_run: bool | None = None,
        modifiers: list[str] | None = None,
        *, expected_window_id: str | None = None,
    ) -> dict:
        """The caller must hold io_lock through execution and release-only cleanup."""
        dry = self._dry_run if dry_run is None else dry_run
        expected_window_id = _expected_window_id_or_error(expected_window_id)
        normalized_modifiers = _pointer_modifiers_or_error(modifiers)
        mapped_modifiers = _mapped_pointer_modifiers(normalized_modifiers)
        try:
            sx, sy = float(start["x"]), float(start["y"])
            ex, ey = float(end["x"]), float(end["y"])
        except (KeyError, TypeError, ValueError) as e:
            raise PhysicalError(
                ErrorKind.INVALID_ARGS,
                f"drag start/end must be {{x,y}}: {e}",
            ) from e

        for name, x, y in (("start", sx, sy), ("end", ex, ey)):
            if not (0.0 <= x <= 1.0 and 0.0 <= y <= 1.0):
                raise PhysicalError(
                    ErrorKind.OUT_OF_BOUNDS,
                    f"drag {name} coordinates out of [0,1]: ({x}, {y})",
                )

        if dry:
            # J 纪元修复：旧实现用 int(sx*1000) 伪造像素（把 1000 当屏幕宽高）。
            # 诚实回执：有显示则给真实像素换算；无显示则只回归一化坐标并注明。
            try:
                await self.get_screen_size()
                spx0, spy0 = self._normalize_to_pixel(sx, sy)
                epx0, epy0 = self._normalize_to_pixel(ex, ey)
                pixels: dict = {
                    "start_pixel": {"x": spx0, "y": spy0},
                    "end_pixel": {"x": epx0, "y": epy0},
                }
            except PhysicalError:
                pixels = {
                    "start_pixel": None,
                    "end_pixel": None,
                    "note": "dry-run without display; only normalized coords echoed",
                }
            return {
                **pixels,
                "start": {"x": sx, "y": sy},
                "end": {"x": ex, "y": ey},
            }

        if expected_window_id is not None and sys.platform != "win32":
            raise PhysicalError(
                ErrorKind.INVALID_ARGS,
                "expected_window_id is only supported for Windows host input",
                delivery="not_sent",
            )

        self._assert_pointer_button_available_locked("left")
        size = await self.get_screen_size()
        spx, spy = self._normalize_to_pixel(sx, sy)
        epx, epy = self._normalize_to_pixel(ex, ey)

        pa = _get_pyautogui()
        duration = self.cfg.mouse_move_duration_ms / 1000
        start_x, start_y = spx, spy
        end_x, end_y = epx, epy
        if sys.platform == "darwin":
            start_x, start_y = await _run_in_executor(_dpi.mac_pixel_to_point, spx, spy, size, _preparation=True)
            end_x, end_y = await _run_in_executor(_dpi.mac_pixel_to_point, epx, epy, size, _preparation=True)

        cancelled = threading.Event()

        def _do_drag() -> None:
            if sys.platform != "win32":
                release_x, release_y = start_x, start_y
                release_pending = False
                held_modifiers: list[str] = []
                drag_failure: BaseException | None = None

                def record_position(x: int, y: int) -> None:
                    nonlocal release_x, release_y
                    release_x, release_y = x, y

                try:
                    for key in mapped_modifiers:
                        if key in self._held_key_targets_locked():
                            continue
                        begin_dispatch()
                        held_modifiers.append(key)
                        pa.keyDown(key)
                    if sys.platform == "darwin":
                        _mac_move_to(
                            pa, start_x, start_y, duration / 2, size,
                            on_step=record_position,
                        )
                    else:
                        begin_dispatch()
                        pa.moveTo(start_x, start_y, duration=duration / 2)
                        record_position(start_x, start_y)
                    if sys.platform == "darwin":
                        _mac_fail_safe_check(pa, size)
                    begin_dispatch()
                    release_pending = True
                    pa.mouseDown(start_x, start_y, button="left")
                    if sys.platform == "darwin":
                        _mac_move_to(
                            pa, end_x, end_y, duration, size, drag=True,
                            on_step=record_position,
                        )
                    else:
                        begin_dispatch()
                        pa.moveTo(end_x, end_y, duration=duration)
                        record_position(end_x, end_y)
                    pa.mouseUp(end_x, end_y, button="left")
                    release_pending = False
                except BaseException as error:
                    drag_failure = error
                    raise
                finally:
                    cleanup_errors: list[BaseException] = []
                    if release_pending:
                        try:
                            _release_left_button_unchecked(pa, release_x, release_y)
                        except BaseException as error:
                            if not mapped_modifiers:
                                raise PhysicalError(
                                    ErrorKind.INTERNAL_ERROR,
                                    f"drag failed ({type(drag_failure).__name__}: {drag_failure}); "
                                    f"left-button release failed "
                                    f"({type(error).__name__}: {error})",
                                ) from error
                            cleanup_errors.append(error)
                    for key in reversed(held_modifiers):
                        try:
                            pa.keyUp(key)
                        except BaseException as error:
                            cleanup_errors.append(error)
                    if cleanup_errors:
                        if isinstance(drag_failure, asyncio.CancelledError):
                            if drag_failure.__cause__ is None:
                                drag_failure.__cause__ = cleanup_errors[0]
                            raise drag_failure
                        if any(isinstance(error, asyncio.CancelledError) for error in cleanup_errors):
                            raise cleanup_errors[0] from drag_failure
                        details = "; ".join(
                            f"{type(error).__name__}: {error}" for error in cleanup_errors
                        )
                        failure = f"{type(drag_failure).__name__}: {drag_failure}; " if drag_failure else ""
                        raise PhysicalError(
                            ErrorKind.INTERNAL_ERROR,
                            f"drag failed ({failure}release cleanup failed: {details})",
                        ) from (drag_failure or cleanup_errors[0])
                return

            if cancelled.is_set():
                return
            if expected_window_id is not None:
                _assert_expected_window_id(expected_window_id)
            if _left_button_down():
                raise PhysicalError(
                    ErrorKind.INVALID_STATE,
                    "left mouse button is already held",
                    delivery="not_sent" if expected_window_id is not None else None,
                )
            begin_dispatch()
            delivery_started = True
            pa.moveTo(spx, spy, duration=duration / 2)
            if cancelled.is_set():
                return
            pa.failSafeCheck()
            if _left_button_down():
                raise PhysicalError(ErrorKind.INVALID_STATE, "left mouse button became held before drag")
            if cancelled.is_set():
                return

            failure: BaseException | None = None
            held_modifiers = []
            mouse_down_attempted = False
            try:
                for key in mapped_modifiers:
                    if key in self._held_key_targets_locked():
                        continue
                    if expected_window_id is not None:
                        _assert_expected_window_id(
                            expected_window_id,
                            delivery=None if delivery_started else "not_sent",
                        )
                    begin_dispatch()
                    held_modifiers.append(key)
                    pa.keyDown(key)
                if expected_window_id is not None:
                    _assert_expected_window_id(
                        expected_window_id,
                        delivery=None if delivery_started else "not_sent",
                    )
                begin_dispatch()
                mouse_down_attempted = True
                pa.mouseDown(spx, spy, button="left")
                if not cancelled.is_set():
                    if expected_window_id is not None:
                        _assert_expected_window_id(
                            expected_window_id,
                            delivery=None if delivery_started else "not_sent",
                        )
                    begin_dispatch()
                    pa.moveTo(epx, epy, duration=duration)
            except BaseException as error:
                failure = error
                raise
            finally:
                if not mapped_modifiers:
                    if mouse_down_attempted:
                        try:
                            _release_left_button()
                        except Exception as release_error:
                            if failure is not None:
                                raise PhysicalError(
                                    ErrorKind.INTERNAL_ERROR,
                                    f"drag failed ({type(failure).__name__}: {failure}); "
                                    f"left-button release failed ({type(release_error).__name__}: {release_error})",
                                ) from release_error
                            raise
                else:
                    cleanup_errors: list[BaseException] = []
                    if mouse_down_attempted:
                        try:
                            _release_left_button()
                        except BaseException as error:
                            cleanup_errors.append(error)
                    for key in reversed(held_modifiers):
                        try:
                            pa.keyUp(key)
                        except BaseException as error:
                            cleanup_errors.append(error)
                    if cleanup_errors:
                        if isinstance(failure, asyncio.CancelledError):
                            if failure.__cause__ is None:
                                failure.__cause__ = cleanup_errors[0]
                            raise failure
                        if any(isinstance(error, asyncio.CancelledError) for error in cleanup_errors):
                            raise cleanup_errors[0] from failure
                        details = "; ".join(
                            f"{type(error).__name__}: {error}" for error in cleanup_errors
                        )
                        failure_text = (
                            f"drag failed ({type(failure).__name__}: {failure}); "
                            if failure is not None else ""
                        )
                        raise PhysicalError(
                            ErrorKind.INTERNAL_ERROR,
                            f"{failure_text}release cleanup failed ({details})",
                        ) from (failure or cleanup_errors[0])

        await _run_in_executor(_do_drag, _cancel_event=cancelled, _preparation=True)
        await self._post_action_pause()

        return {
            "start_pixel": {"x": spx, "y": spy},
            "end_pixel": {"x": epx, "y": epy},
        }

    def platform_info(self) -> dict:
        """平台信息（health 端点回执的一部分）。"""
        try:
            pa = _get_pyautogui()
            pa_version = pa.__version__
        except PhysicalError:
            pa_version = "unavailable"
        return {
            "platform": sys.platform,
            "python": platform.python_version(),
            "pyautogui_version": pa_version,
        }
