"""Native title-directed window management; cycling cannot substitute for a target."""
from __future__ import annotations

import asyncio
import os
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time
from functools import cache
from typing import Callable, Literal

from .config import ActionConfig, WindowConfig
from .errors import ErrorKind, PhysicalError
from .dispatch_budget import begin_dispatch, check_dispatch
from .executors import INPUT_POOL, get as get_pool, run_in_bounded  # ΑΩ-R25:切窗/焦点读走输入专属池
from .input import io_lock, _run_in_executor

WindowMethod = Literal["native", "hotkey_only", "unavailable"]

# Y6：常见应用的窗口标题本地化别名（小写）。英文关键词在中文 Windows 上
# 匹配不到本地化标题（"Calculator" vs "计算器"）—— 切窗先试原词，再试别名。
WINDOW_TITLE_ALIASES: dict[str, list[str]] = {
    "notepad": ["记事本"],
    "calculator": ["计算器"],
    "calc": ["计算器"],
    "paint": ["画图", "绘图"],
    "mspaint": ["画图", "绘图"],
    "explorer": ["资源管理器", "文件资源管理器"],
    "file explorer": ["资源管理器", "文件资源管理器"],
    "edge": ["microsoft edge"],
    "msedge": ["microsoft edge"],
    "chrome": ["google chrome"],
    "firefox": ["mozilla firefox"],
    "word": ["microsoft word"],
    "excel": ["microsoft excel"],
    "记事本": ["notepad"],
    "计算器": ["calculator"],
    "画图": ["paint"],
    "资源管理器": ["explorer", "file explorer"],
}


def escape_applescript(text: str) -> str:
    """AppleScript 字符串字面量转义（J 纪元：从内联修复提为可测纯函数）。

    铁律：**先转义反斜杠、再转义引号** —— 顺序不可反（先引号会引入新反斜杠，
    再转义反斜杠时被二次翻倍）。旧实现的注入面即源于此 + 占位符 no-op。
    """
    return text.replace("\\", "\\\\").replace('"', '\\"')


@cache
def _inventory_api_win32():
    import ctypes
    from ctypes import wintypes
    user32 = ctypes.WinDLL("user32", use_last_error=True)
    user32.GetWindowThreadProcessId.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)]
    user32.GetWindowThreadProcessId.restype = wintypes.DWORD
    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel32.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
    kernel32.OpenProcess.restype = wintypes.HANDLE
    kernel32.QueryFullProcessImageNameW.argtypes = [
        wintypes.HANDLE, wintypes.DWORD, wintypes.LPWSTR, ctypes.POINTER(wintypes.DWORD),
    ]
    kernel32.QueryFullProcessImageNameW.restype = wintypes.BOOL
    kernel32.GetProcessTimes.argtypes = [wintypes.HANDLE] + [ctypes.POINTER(wintypes.FILETIME)] * 4
    kernel32.GetProcessTimes.restype = wintypes.BOOL
    kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
    kernel32.CloseHandle.restype = wintypes.BOOL
    return user32, kernel32


def _window_pid_win32(hwnd: object) -> int | None:
    """Best-effort Win32 HWND → PID read; identity absence never blocks inventory."""
    if sys.platform != "win32" or not isinstance(hwnd, int) or isinstance(hwnd, bool) or hwnd <= 0:
        return None
    try:
        import ctypes
        from ctypes import wintypes

        user32, _ = _inventory_api_win32()
        pid = wintypes.DWORD()
        user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
        return int(pid.value) if pid.value > 0 else None
    except Exception:
        return None


def _window_geometry_win32(hwnd: object, surfaces: dict[int, str] | None = None) -> dict | None:
    """Best-effort HWND → physical rect + host surface; absence never blocks inventory."""
    if sys.platform != "win32" or not isinstance(hwnd, int) or isinstance(hwnd, bool) or hwnd <= 0:
        return None
    try:
        from .screen import window_geometry_win32

        return window_geometry_win32(hwnd, surfaces)
    except Exception:
        return None


def _window_owner_win32(hwnd: object) -> str | None:
    """Best-effort Win32 HWND → owner HWND read; absence never invents identity."""
    if sys.platform != "win32" or not isinstance(hwnd, int) or isinstance(hwnd, bool) or hwnd <= 0:
        return None
    try:
        import ctypes
        from ctypes import wintypes

        user32 = ctypes.WinDLL("user32", use_last_error=True)
        user32.GetWindow.argtypes = [wintypes.HWND, wintypes.UINT]
        user32.GetWindow.restype = wintypes.HWND
        owner = int(user32.GetWindow(hwnd, 4) or 0)  # GW_OWNER
        if owner <= 0 or owner > 0xFFFFFFFF:
            return None
        return f"win32:{owner}"
    except Exception:
        return None


def _window_modal_win32(hwnd: object) -> bool | None:
    """Best-effort UIA WindowPattern.IsModal read for the exact foreground HWND."""
    if sys.platform != "win32" or not isinstance(hwnd, int) or isinstance(hwnd, bool) or hwnd <= 0:
        return None
    try:
        import comtypes
        import comtypes.client

        try:
            comtypes.CoInitializeEx()  # pool threads are long-lived; tolerate S_FALSE
        except Exception:
            pass
        comtypes.client.GetModule("UIAutomationCore.dll")
        from comtypes.gen.UIAutomationClient import (
            CUIAutomation,
            IUIAutomation,
            IUIAutomationWindowPattern,
            UIA_WindowPatternId,
        )

        uia = comtypes.client.CreateObject(CUIAutomation, interface=IUIAutomation)
        element = uia.ElementFromHandle(hwnd)
        if element is None:
            return None
        pattern = element.GetCurrentPattern(UIA_WindowPatternId)
        if pattern is None:
            return None
        return bool(pattern.QueryInterface(IUIAutomationWindowPattern).CurrentIsModal)
    except Exception:
        return None


@cache
def _parent_query_win32():
    """Optional OS binding. A parent lookup failure never creates a match."""
    import ctypes
    from ctypes import wintypes

    class BasicInfo(ctypes.Structure):
        _fields_ = [("exit", wintypes.LONG), ("peb", ctypes.c_void_p),
                    ("affinity", ctypes.c_size_t), ("priority", wintypes.LONG),
                    ("pid", ctypes.c_size_t), ("parent", ctypes.c_size_t)]

    query = ctypes.WinDLL("ntdll").NtQueryInformationProcess
    query.argtypes = [wintypes.HANDLE, wintypes.ULONG, ctypes.POINTER(BasicInfo),
                      wintypes.ULONG, ctypes.POINTER(wintypes.ULONG)]
    query.restype = wintypes.LONG
    return query, BasicInfo


def _parent_from_handle(handle, pid: int) -> int | None:
    import ctypes
    from ctypes import wintypes

    try:
        query, basic = _parent_query_win32()
        info, length = basic(), wintypes.ULONG()
        size = ctypes.sizeof(info)
        if (query(handle, 0, ctypes.byref(info), size, ctypes.byref(length)) == 0
                and length.value == size and info.pid == pid and 0 < info.parent <= 0xffffffff and info.parent != pid):
            return int(info.parent)
    except (AttributeError, OSError, ValueError, ctypes.ArgumentError):
        pass
    return None


_ProcessInfo = tuple[str | None, str | None, int | None, int | None]


def _process_identity_win32(pid: object) -> _ProcessInfo:
    """Bind executable, creation FILETIME and ancestry to one process handle."""
    unknown = (None, None, None, None)
    if sys.platform != "win32" or type(pid) is not int or not 0 < pid <= 0xffffffff:
        return unknown
    import ctypes
    from ctypes import wintypes

    handle = None
    try:
        _, kernel32 = _inventory_api_win32()
        handle = kernel32.OpenProcess(0x1000, False, pid)
        if not handle:
            return unknown
        path = None
        for capacity in (512, 32768):
            size = wintypes.DWORD(capacity)
            buffer = ctypes.create_unicode_buffer(capacity)
            if kernel32.QueryFullProcessImageNameW(handle, 0, buffer, ctypes.byref(size)):
                path = buffer.value.strip() or None
                break
            if ctypes.get_last_error() != 122:  # ERROR_INSUFFICIENT_BUFFER
                break
        creation, exited, kernel, user = (wintypes.FILETIME() for _ in range(4))
        created_at = None
        if kernel32.GetProcessTimes(handle, ctypes.byref(creation), ctypes.byref(exited),
                                    ctypes.byref(kernel), ctypes.byref(user)):
            if exited.dwHighDateTime or exited.dwLowDateTime:
                return unknown
            created_at = (int(creation.dwHighDateTime) << 32) | int(creation.dwLowDateTime)
        parent = _parent_from_handle(handle, pid) if created_at else None
        return os.path.basename(path) if path else None, path, created_at or None, parent
    except Exception:
        return unknown
    finally:
        if handle:
            kernel32.CloseHandle(handle)


def _foreground_hwnd_win32() -> int | None:
    if sys.platform != "win32":
        return None
    try:
        import ctypes
        from ctypes import wintypes

        user32 = ctypes.WinDLL("user32", use_last_error=True)
        user32.GetForegroundWindow.restype = wintypes.HWND
        return int(user32.GetForegroundWindow())
    except Exception:
        return None


def _wait_for_foreground_hwnd(hwnd: object, timeout_s: float = 0.75, interval_s: float = 0.025) -> bool:
    if not isinstance(hwnd, int) or isinstance(hwnd, bool) or hwnd <= 0:
        return False
    deadline = time.monotonic() + max(0.0, timeout_s)
    while True:
        if _foreground_hwnd_win32() == hwnd:
            return True
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            return False
        time.sleep(min(max(0.0, interval_s), remaining))


def _set_foreground_window_win32(hwnd: object) -> bool | None:
    """Short-lived foreground-lock fallback; always detach in finally."""
    if sys.platform != "win32" or not isinstance(hwnd, int) or isinstance(hwnd, bool) or hwnd <= 0:
        return None
    user32 = None
    attached_threads: list[int] = []
    current_thread = 0
    try:
        import ctypes
        from ctypes import wintypes

        user32 = ctypes.WinDLL("user32", use_last_error=True)
        kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
        user32.GetForegroundWindow.restype = wintypes.HWND
        user32.GetWindowThreadProcessId.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)]
        user32.GetWindowThreadProcessId.restype = wintypes.DWORD
        user32.AttachThreadInput.argtypes = [wintypes.DWORD, wintypes.DWORD, wintypes.BOOL]
        user32.AttachThreadInput.restype = wintypes.BOOL
        user32.SetForegroundWindow.argtypes = [wintypes.HWND]
        user32.SetForegroundWindow.restype = wintypes.BOOL
        kernel32.GetCurrentThreadId.restype = wintypes.DWORD

        current_thread = int(kernel32.GetCurrentThreadId())
        foreground = user32.GetForegroundWindow()
        thread_ids: list[int] = []
        for window in (foreground, hwnd):
            if not window:
                continue
            pid = wintypes.DWORD()
            thread_id = int(user32.GetWindowThreadProcessId(window, ctypes.byref(pid)))
            if thread_id and thread_id != current_thread and thread_id not in thread_ids:
                thread_ids.append(thread_id)
        for thread_id in thread_ids:
            if user32.AttachThreadInput(current_thread, thread_id, True):
                attached_threads.append(thread_id)
        activated = bool(user32.SetForegroundWindow(hwnd))
        return activated or int(user32.GetForegroundWindow()) == hwnd
    except Exception:
        return None  # Unknown delivery is not an explicit native refusal.
    finally:
        if user32 is not None:
            for thread_id in reversed(attached_threads):
                try:
                    user32.AttachThreadInput(current_thread, thread_id, False)
                except Exception:
                    pass


def _foreground_barrier_win32(hwnd: int) -> None:
    """Bounded WM_NULL ordering barrier. Only foreground readback proves activation."""
    if sys.platform != "win32":
        return
    try:
        import ctypes
        from ctypes import wintypes

        send = ctypes.WinDLL("user32", use_last_error=True).SendMessageTimeoutW
        send.argtypes = [wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM,
                         wintypes.UINT, wintypes.UINT, ctypes.POINTER(ctypes.c_size_t)]
        send.restype = ctypes.c_ssize_t
        # WM_NULL, SMTO_ABORTIFHUNG | SMTO_ERRORONEXIT. Never broadcast.
        send(hwnd, 0, 0, 0, 0x0002 | 0x0020, 100, None)
    except (AttributeError, OSError):
        pass


def _focus_origin_win32() -> tuple[int, int, int, int] | None:
    """A foreground owner and an input tick. Equality is a veto check, never an authorization."""
    if sys.platform != "win32":
        return None
    try:
        import ctypes
        from ctypes import wintypes

        class LastInput(ctypes.Structure):
            _fields_ = [("cbSize", wintypes.UINT), ("dwTime", wintypes.DWORD)]

        user32 = ctypes.WinDLL("user32", use_last_error=True)
        user32.GetLastInputInfo.argtypes = [ctypes.POINTER(LastInput)]
        user32.GetLastInputInfo.restype = wintypes.BOOL
        info = LastInput(ctypes.sizeof(LastInput), 0)
        if not user32.GetLastInputInfo(ctypes.byref(info)):
            return None
        hwnd = _foreground_hwnd_win32()
        pid = _window_pid_win32(hwnd) if hwnd else None
        started = _process_identity_win32(pid)[2] if pid else None
        if not hwnd or not pid or not started or _foreground_hwnd_win32() != hwnd:
            return None
        return hwnd, pid, started, info.dwTime
    except (AttributeError, OSError):
        return None


def _focus_change_win32(origin: tuple[int, int, int, int]) -> str | None:
    current = _focus_origin_win32()
    if current is None:
        return "foreground-origin-changed-unavailable"
    if current[0] != origin[0]:
        return "foreground-origin-changed-window"
    if current[1:3] != origin[1:3]:
        return "foreground-origin-changed-owner"
    if current[3] != origin[3]:
        return "foreground-origin-changed-input"
    return None


def _activate_window_win32(window, before_retry: Callable[[], None], *, exact: bool = False,
                           bound_owner: bool = False) -> str:
    """Confirm exact-id activation even when a native API reports success."""
    hwnd = getattr(window, "_hWnd", None)
    origin = _focus_origin_win32() if exact and bound_owner else None
    check_dispatch()
    try:
        window.activate()
    except Exception as original:
        # SetForegroundWindow may report failure while activation is in flight.
        # Sample a short handoff first. Never spend the old 350 ms grace period
        # on a stable rejection or repeat a write under an expired dispatch.
        if _wait_for_foreground_hwnd(hwnd, 0.032, 0.004):
            return "delayed"
        try:
            before_retry()
        except asyncio.CancelledError:
            # The outer executor owns the caller's cancellation. Its cause
            # must remain the native failure, with no further physical write.
            raise original from None
        if _foreground_hwnd_win32() == hwnd:
            return "delayed"
        if exact:
            check_dispatch()
            _foreground_barrier_win32(hwnd)
            before_retry()
            if _foreground_hwnd_win32() == hwnd:
                return "delayed"
        changed = _focus_change_win32(origin) if origin and origin[0] != hwnd else None
        if changed:
            if _foreground_hwnd_win32() == hwnd:
                return "delayed"
            raise PhysicalError(ErrorKind.WINDOW_UNAVAILABLE, changed) from original
        begin_dispatch()
        accepted = _set_foreground_window_win32(hwnd)
        # A false return can still race the target thread processing activation.
        if exact:
            _foreground_barrier_win32(hwnd)
        if _wait_for_foreground_hwnd(hwnd, 0.75 if exact else (0.7 if accepted else 0.2), 0.008):
            return "fallback" if accepted else "late-fallback"
        # Only an explicit refusal permits one fresh request. Require the
        # original foreground lifetime, input tick and target binding again.
        # Unknown or changed origins, accepted requests and late arrivals
        # never authorize another write. No key or title-based fallback.
        if accepted is False and origin and origin[0] != hwnd:
            before_retry()
            if _foreground_hwnd_win32() == hwnd:
                return "late-fallback"
            changed = _focus_change_win32(origin)
            if changed:
                raise PhysicalError(ErrorKind.WINDOW_UNAVAILABLE, changed) from original
            before_retry()
            begin_dispatch()
            _set_foreground_window_win32(hwnd)
            _foreground_barrier_win32(hwnd)
            if _wait_for_foreground_hwnd(hwnd, 0.25, 0.008):
                return "reacquired"
            raise PhysicalError(ErrorKind.WINDOW_UNAVAILABLE, "foreground-reacquire-unconfirmed") from original
        if exact:
            raise PhysicalError(ErrorKind.WINDOW_UNAVAILABLE,
                                "foreground-request-refused" if accepted is False else "foreground-fallback-unconfirmed") from original
        raise original
    if not exact or _foreground_hwnd_win32() == hwnd:
        return "direct"
    before_retry()
    check_dispatch()
    _foreground_barrier_win32(hwnd)
    if _wait_for_foreground_hwnd(hwnd, 0.75, 0.008):
        return "delayed"
    raise PhysicalError(ErrorKind.WINDOW_UNAVAILABLE, "foreground-handoff-unconfirmed")


def _parse_length_prefixed(text: str, fields_per_record: int) -> list[tuple[str, ...]]:
    """Parse concatenated ``<length>:<value>`` fields without delimiter ambiguity."""
    if fields_per_record <= 0:
        raise ValueError("fields_per_record must be positive")
    if text == "":
        return []
    records: list[tuple[str, ...]] = []
    position = 0
    while position < len(text):
        record: list[str] = []
        for _ in range(fields_per_record):
            colon = text.find(":", position)
            if colon < 0:
                raise ValueError("missing length separator")
            raw_length = text[position:colon]
            if re.fullmatch(r"[0-9]{1,10}", raw_length) is None:
                raise ValueError("invalid field length")
            length = int(raw_length)
            start = colon + 1
            end = start + length
            if end > len(text):
                raise ValueError("truncated field")
            record.append(text[start:end])
            position = end
        records.append(tuple(record))
    return records


def _decode_osascript_receipt(stdout: bytes) -> str:
    try:
        text = stdout.decode()
    except UnicodeDecodeError as e:
        raise PhysicalError(ErrorKind.INVALID_STATE, "invalid osascript receipt encoding") from e
    # osascript appends one newline; field content itself may legitimately end in one.
    return text[:-1] if text.endswith("\n") else text


_OSASCRIPT_ENCODE_HANDLER = """on encodeField(value)
    set value to value as string
    return (length of value) & ":" & value
end encodeField
"""


def _linux_process_identity(pid: object) -> tuple[str | None, str | None]:
    """Best-effort Linux PID identity from procfs; never blocks inventory."""
    if sys.platform != "linux" or not isinstance(pid, int) or isinstance(pid, bool) or pid <= 0:
        return None, None
    path = None
    name = None
    try:
        path = os.readlink(f"/proc/{pid}/exe").strip()
    except OSError:
        pass
    if path:
        name = os.path.basename(path)
    if not name:
        try:
            with open(f"/proc/{pid}/comm", encoding="utf-8") as handle:
                name = handle.read().strip() or None
        except OSError:
            pass
    return name, path


def _read_window_capture(stream) -> bytes:
    stream.seek(0)
    return stream.read() or b""


def _close_window_capture(stream) -> None:
    try:
        stream.close()
    except BaseException:
        pass


async def _run_window_command(*args: str, timeout_s: float) -> tuple[int, bytes, bytes]:
    """原生切窗命令共享总预算；超时/取消杀进程并 drain 到退出，绝不重放。"""
    loop = asyncio.get_running_loop()
    deadline = loop.time() + max(0.0, timeout_s)
    proc = None
    abandoned = False
    out_stream = tempfile.TemporaryFile()
    try:
        err_stream = tempfile.TemporaryFile()
    except BaseException:
        out_stream.close()
        raise

    try:
        async def run():
            nonlocal proc
            check_dispatch()
            proc = await asyncio.create_subprocess_exec(
                *args, stdout=out_stream, stderr=err_stream,
            )
            if abandoned:
                # 底层 spawn 吞掉取消后迟到返回时，仍须先杀进程再退出。
                try:
                    proc.kill()
                except OSError:
                    pass
                await proc.wait()
                raise asyncio.CancelledError
            try:
                stdout, stderr = await proc.communicate()
            finally:
                await proc.wait()
            return (
                proc.returncode,
                stdout if stdout is not None else _read_window_capture(out_stream),
                stderr if stderr is not None else _read_window_capture(err_stream),
            )

        pending = asyncio.create_task(run())

        async def abandon() -> None:
            nonlocal abandoned
            abandoned = True
            if proc is not None:
                if proc.returncode is None:
                    try:
                        proc.kill()
                    except OSError:
                        pass
            elif not pending.done():
                pending.cancel()
            # io_lock 必须保留到子进程真正退出；重复取消不能绕过 drain。
            while not pending.done():
                try:
                    await asyncio.shield(pending)
                except asyncio.CancelledError:
                    continue
                except BaseException:
                    break

        try:
            done, _pending = await asyncio.wait(
                {pending}, timeout=max(0.0, deadline - loop.time()),
            )
        except asyncio.CancelledError as cancelled:
            await abandon()
            try:
                pending.result()
            except asyncio.CancelledError as error:
                if not pending.cancelled() and error is not cancelled:
                    raise cancelled from error
            except BaseException as error:
                raise cancelled from error
            raise
        if pending not in done:
            await abandon()
            try:
                pending.result()
            except BaseException:
                pass
            raise asyncio.TimeoutError
        return pending.result()
    finally:
        _close_window_capture(out_stream)
        _close_window_capture(err_stream)


_WINDOW_READ_REAP_TIMEOUT_S = 0.2


def _consume_window_read_task(task: asyncio.Task) -> None:
    if task.cancelled():
        return
    try:
        task.exception()
    except BaseException:
        pass


def _close_window_capture_task(task: asyncio.Task, out_stream, err_stream) -> None:
    _consume_window_read_task(task)
    _close_window_capture(out_stream)
    _close_window_capture(err_stream)


async def _abandon_window_read(proc, task: asyncio.Task) -> None:
    """终止只读子进程并有界收口；绝不重放命令。"""
    if proc is not None and proc.returncode is None:
        try:
            proc.kill()
        except OSError:
            pass
    if not task.done():
        task.cancel()
    task.add_done_callback(_consume_window_read_task)
    if proc is not None:
        try:
            await asyncio.wait_for(proc.wait(), timeout=_WINDOW_READ_REAP_TIMEOUT_S)
        except BaseException:
            pass


async def _run_window_read(*args: str, timeout_s: float) -> tuple[int, bytes, bytes]:
    """只读窗口命令的共享总预算：spawn + communicate + 超时 killing。"""
    loop = asyncio.get_running_loop()
    deadline = loop.time() + max(0.0, timeout_s)
    proc = None
    abandoned = False
    out_stream = tempfile.TemporaryFile()
    try:
        err_stream = tempfile.TemporaryFile()
    except BaseException:
        out_stream.close()
        raise

    try:
        async def run():
            nonlocal proc
            proc = await asyncio.create_subprocess_exec(
                *args, stdout=out_stream, stderr=err_stream,
            )
            if abandoned:
                try:
                    proc.kill()
                except OSError:
                    pass
                try:
                    await asyncio.wait_for(proc.wait(), timeout=_WINDOW_READ_REAP_TIMEOUT_S)
                except BaseException:
                    pass
                raise asyncio.CancelledError
            stdout, stderr = await proc.communicate()
            return (
                proc.returncode,
                stdout if stdout is not None else _read_window_capture(out_stream),
                stderr if stderr is not None else _read_window_capture(err_stream),
            )

        task = asyncio.create_task(run())
        try:
            done, _pending = await asyncio.wait(
                {task}, timeout=max(0.0, deadline - loop.time()),
            )
        except asyncio.CancelledError:
            abandoned = True
            await _abandon_window_read(proc, task)
            raise
        if task not in done:
            abandoned = True
            await _abandon_window_read(proc, task)
            raise asyncio.TimeoutError
        try:
            return task.result()
        except BaseException:
            if proc is not None and proc.returncode is None:
                await _abandon_window_read(proc, task)
            raise
    finally:
        if task.done():
            _close_window_capture(out_stream)
            _close_window_capture(err_stream)
        else:
            task.add_done_callback(
                lambda settled: _close_window_capture_task(settled, out_stream, err_stream),
            )


class WindowManager:
    """Title-directed native switching serialized with physical input."""

    _WINDOW_IDENTITY_CACHE_MAX = 256
    """Identity observations are bounded; a new inventory replaces the prior snapshot."""

    _FALLBACK_TTL_SECONDS = 60.0
    """ΝΩ-9：降级 latch 的 TTL —— 瞬时异常（shell 重启 / COM 忙 / 枚举抖动）
    旧实现一次失败即永久放弃原生路径（会话级能力损失）。TTL 到点自动清
    latch 重试原生；再失败再计时降级 —— 永不把瞬时故障升格为永久降级。"""

    def __init__(
        self, config: WindowConfig, *, input_read_timeout_s: float | None = None,
    ) -> None:
        self.config = config
        self._backend = self._resolve_backend(config.backend)
        self._hotkey_fallback = False  # 原生失败时自动切到 hotkey-only 模式
        self._fallback_until = 0.0     # ΝΩ-9：latch 生效截止（time.monotonic 基准）
        self._input_read_timeout_s = (
            ActionConfig().input_read_timeout_s
            if input_read_timeout_s is None else input_read_timeout_s
        )
        self._window_identity_cache: dict[str, dict] = {}

    def _fallback_active(self) -> bool:
        """降级 latch 是否生效（ΝΩ-9：TTL 过期 ⇒ 视同未 latch，原生路径复活）。"""
        return self._hotkey_fallback and time.monotonic() < self._fallback_until

    def _latch_fallback(self) -> None:
        """置降级 latch 并起 TTL 计时（ΝΩ-9）。"""
        self._hotkey_fallback = True
        self._fallback_until = time.monotonic() + self._FALLBACK_TTL_SECONDS

    def _resolve_backend(self, backend: str) -> str:
        if backend == "disabled":
            return "disabled"
        if backend == "hotkey-only":
            return "hotkey-only"
        if backend == "auto":
            return {
                "darwin": "osascript",
                "win32": "pygetwindow",
                "linux": "wmctrl",
            }.get(sys.platform, "hotkey-only")
        return backend

    @staticmethod
    def _identity_fingerprint(item: dict, *, process_created_at: int | None = None) -> dict:
        fingerprint = {
            key: item.get(key)
            for key in ("title", "process_id", "process_name", "process_path")
        }
        if process_created_at is not None:
            fingerprint["process_created_at"] = process_created_at
        return fingerprint

    def _replace_window_identity_cache(self, observations: list[tuple[str, dict]]) -> None:
        self._window_identity_cache = dict(observations[-self._WINDOW_IDENTITY_CACHE_MAX:])

    def _remember_window_observation(
        self, window_id: str, item: dict, *, process_created_at: int | None = None,
    ) -> None:
        self._window_identity_cache[window_id] = self._identity_fingerprint(
            item, process_created_at=process_created_at,
        )
        while len(self._window_identity_cache) > self._WINDOW_IDENTITY_CACHE_MAX:
            self._window_identity_cache.pop(next(iter(self._window_identity_cache)))

    def _require_observed_window(self, window_id: str) -> dict:
        observed = self._window_identity_cache.get(window_id)
        if observed is None:
            raise PhysicalError(
                ErrorKind.INVALID_STATE,
                "window identity has not been observed by list_windows",
                delivery="not_sent",
            )
        return observed

    def _assert_observed_window(
        self, window_id: str, item: dict, *, process_created_at: int | None = None,
    ) -> None:
        expected = self._require_observed_window(window_id)
        current = self._identity_fingerprint(item, process_created_at=process_created_at)
        if current != expected:
            raise PhysicalError(
                ErrorKind.INVALID_STATE,
                "window identity changed since list_windows",
                delivery="not_sent",
            )

    def method(self) -> WindowMethod:
        """当前窗口管理方式（health 端点回执的一部分）。

        能力诚实铁律：``native`` 声明前置探测 —— 原生工具链缺席时如实报
        ``hotkey_only``，绝不虚报能力（health 是 Node 端 CapabilityCache 的
        同步源，虚报会让上层路由走进必败分支）。
        """
        if self._backend == "disabled":
            return "unavailable"
        if self._backend == "hotkey-only" or self._fallback_active():  # ΝΩ-9：TTL 化
            return "hotkey_only"
        if not self._native_available():
            return "hotkey_only"
        return "native"

    def _native_available(self) -> bool:
        """原生栈可用性探测（按 backend 分治，只影响能力声明不影响运行时降级）。"""
        if self._backend == "osascript":
            return shutil.which("osascript") is not None
        if self._backend == "pygetwindow":
            try:
                import pygetwindow  # noqa: F401
                return True
            except ImportError:
                return False
        if self._backend == "wmctrl":
            # X11 工具链：二进制在场 + DISPLAY 在场（无 X 会话原生必败 ——
            # xvfb-headless CI 下 DISPLAY=:99 在场，如实报 native）
            has_tool = shutil.which("xdotool") is not None
            return has_tool and bool(os.environ.get("DISPLAY"))
        return True

    async def switch_by_title(self, keyword: str) -> dict:
        """按标题关键词切到目标窗口。

        返回 ``{ method, matched, keyword }`` 用于审计。
        """
        if not isinstance(keyword, str) or not keyword.strip():
            raise PhysicalError(ErrorKind.INVALID_ARGS, "window keyword must be non-empty", delivery="not_sent")
        if self._backend == "disabled":
            raise PhysicalError(
                ErrorKind.WINDOW_UNAVAILABLE,
                "window backend disabled (set DSH_PHYSICAL_WINDOW_BACKEND!=disabled)",
                delivery="not_sent",
            )

        async with io_lock():
            # Native absence is cached, but cannot authorize cycling to an unrelated window.
            if not self._fallback_active() and self._backend != "hotkey-only":
                try:
                    if self._backend == "osascript":
                        return await self._switch_darwin(keyword)
                    elif self._backend == "pygetwindow":
                        return await self._switch_windows(keyword)
                    elif self._backend == "wmctrl":
                        return await self._switch_linux_wmctrl(keyword)
                except PhysicalError as e:
                    # Native failures can follow partial activation; only proven absence permits fallback.
                    if e.kind != ErrorKind.WINDOW_UNAVAILABLE or e.delivery != "not_sent":
                        raise
                    self._latch_fallback()
                    raise

            raise PhysicalError(
                ErrorKind.WINDOW_UNAVAILABLE,
                "native title-directed switching unavailable; no window was switched",
                delivery="not_sent",
            )

    async def list_windows(self) -> dict:
        """List visible native windows with stable identity and best-effort process path.

        This is a read-only snapshot: it never restores or activates a window. Blank
        titles remain ``None`` so shell windows keep their identity without inventing text.
        """
        if self._fallback_active():
            raise PhysicalError(ErrorKind.WINDOW_UNAVAILABLE, "window inventory is unavailable while native fallback is latched")
        if self._backend == "pygetwindow" and sys.platform == "win32":
            return await self._list_windows_win32()
        if self._backend == "wmctrl" and sys.platform == "linux":
            return await self._list_windows_linux()
        if self._backend == "osascript" and sys.platform == "darwin":
            return await self._list_windows_darwin()
        raise PhysicalError(
            ErrorKind.WINDOW_UNAVAILABLE,
            "window inventory is unavailable for this platform/backend",
        )

    async def _list_windows_win32(self) -> dict:
        try:
            import pygetwindow as gw  # type: ignore[import-not-found]
        except ImportError as e:
            raise PhysicalError(
                ErrorKind.WINDOW_UNAVAILABLE,
                f"pygetwindow not installed: {e}",
            ) from e

        def _do_list() -> dict:
            from .screen import monitor_surfaces_win32
            surfaces = monitor_surfaces_win32()
            process_cache: dict[int, _ProcessInfo] = {}
            windows: list[dict] = []
            observations: list[tuple[str, dict]] = []
            for window in gw.getAllWindows():
                hwnd = getattr(window, "_hWnd", None)
                if not isinstance(hwnd, int) or isinstance(hwnd, bool) or hwnd <= 0:
                    continue
                raw_title = getattr(window, "title", None)
                title = raw_title.strip() if isinstance(raw_title, str) and raw_title.strip() else None
                item: dict = {"window_id": f"win32:{hwnd}", "title": title}
                geometry = _window_geometry_win32(hwnd, surfaces)
                if geometry is not None:
                    item.update(geometry)
                pid = _window_pid_win32(hwnd)
                created_at = None
                if pid is not None:
                    item["process_id"] = pid
                    if pid not in process_cache:
                        process_cache[pid] = _process_identity_win32(pid)
                    process_name, process_path, created_at, parent = process_cache[pid]
                    if created_at:
                        # JavaScript numbers cannot represent FILETIME exactly.
                        item["process_started"] = str(created_at)
                        if parent:
                            item["parent_process_id"] = parent
                    if process_name:
                        item["process_name"] = process_name
                    if process_path:
                        item["process_path"] = process_path
                windows.append(item)
                observations.append((
                    item["window_id"],
                    self._identity_fingerprint(item, process_created_at=created_at),
                ))
            self._replace_window_identity_cache(observations)
            return {"method": "native", "windows": windows}

        return await run_in_bounded(
            INPUT_POOL, _do_list, timeout_s=self._input_read_timeout_s,
        )

    async def _list_windows_linux(self) -> dict:
        if not shutil.which("xdotool"):
            raise PhysicalError(ErrorKind.WINDOW_UNAVAILABLE, "xdotool is required for X11 window inventory")
        timeout_s = self._input_read_timeout_s
        try:
            async with asyncio.timeout(timeout_s):
                returncode, stdout, stderr = await _run_window_read(
                    "xdotool", "search", "--onlyvisible", "--name", "", timeout_s=timeout_s,
                )
                if returncode == 1 and not stdout.strip():
                    self._replace_window_identity_cache([])
                    return {"method": "native", "windows": []}
                if returncode != 0:
                    raise PhysicalError(ErrorKind.WINDOW_UNAVAILABLE, f"xdotool inventory failed: {stderr.decode(errors='replace').strip()}")
                try:
                    raw_ids = stdout.decode().split()
                except UnicodeDecodeError as e:
                    raise PhysicalError(ErrorKind.INVALID_STATE, "invalid xdotool inventory encoding") from e
                if not raw_ids:
                    self._replace_window_identity_cache([])
                    return {"method": "native", "windows": []}
                if any(re.fullmatch(r"[0-9]{1,10}", value) is None or not 0 < int(value) <= 0xFFFFFFFF for value in raw_ids):
                    raise PhysicalError(ErrorKind.INVALID_STATE, "invalid xdotool window id in inventory")
                ids = [str(int(value, 10)) for value in raw_ids]
                if len(ids) != len(set(ids)):
                    raise PhysicalError(ErrorKind.INVALID_STATE, "duplicate xdotool window id in inventory")

                process_cache: dict[int, tuple[str | None, str | None]] = {}
                windows: list[dict] = []
                observations: list[tuple[str, dict]] = []
                for window_id in ids:
                    title_code, title_out, _ = await _run_window_read(
                        "xdotool", "getwindowname", window_id, timeout_s=timeout_s,
                    )
                    if title_code != 0:
                        continue  # window vanished between search and read
                    try:
                        title = title_out.decode().strip() or None
                    except UnicodeDecodeError as e:
                        raise PhysicalError(ErrorKind.INVALID_STATE, "invalid X11 window title encoding") from e
                    item: dict = {"window_id": f"x11:{window_id}", "title": title}
                    pid_code, pid_out, _ = await _run_window_read(
                        "xdotool", "getwindowpid", window_id, timeout_s=timeout_s,
                    )
                    if pid_code == 0:
                        try:
                            pid = int(pid_out.decode().strip())
                        except (UnicodeDecodeError, ValueError):
                            pid = 0
                        if pid > 0:
                            item["process_id"] = pid
                            if pid not in process_cache:
                                process_cache[pid] = _linux_process_identity(pid)
                            process_name, process_path = process_cache[pid]
                            if process_name:
                                item["process_name"] = process_name
                            if process_path:
                                item["process_path"] = process_path
                    windows.append(item)
                    observations.append((
                        item["window_id"],
                        self._identity_fingerprint(item),
                    ))
                self._replace_window_identity_cache(observations)
                return {"method": "native", "windows": windows}
        except TimeoutError as e:
            raise PhysicalError(ErrorKind.ACTION_TIMEOUT, "X11 window inventory exceeded total timeout budget") from e

    async def _list_windows_darwin(self) -> dict:
        if not shutil.which("osascript"):
            raise PhysicalError(ErrorKind.WINDOW_UNAVAILABLE, "osascript is required for macOS window inventory")
        script = _OSASCRIPT_ENCODE_HANDLER + '''
        tell application "System Events"
            set output to ""
            repeat with proc in (every process whose background only is false)
                repeat with w in windows of proc
                    try
                        set windowId to (id of w) as string
                        set titleText to name of w as string
                        set pidText to (id of proc) as string
                        set processName to name of proc as string
                        try
                            set processPath to POSIX path of (file of proc)
                        on error
                            set processPath to ""
                        end try
                        set output to output & encodeField(windowId) & encodeField(titleText) & encodeField(pidText) & encodeField(processName) & encodeField(processPath)
                    on error
                        -- unreadable window/process: skip without inventing identity
                    end try
                end repeat
            end repeat
            return output
        end tell
        '''
        returncode, stdout, stderr = await _run_window_read(
            "osascript", "-e", script, timeout_s=self._input_read_timeout_s,
        )
        if returncode != 0:
            raise PhysicalError(ErrorKind.WINDOW_UNAVAILABLE, f"osascript inventory failed: {stderr.decode(errors='replace').strip()}")
        receipt = _decode_osascript_receipt(stdout)
        try:
            records = _parse_length_prefixed(receipt, 5)
        except ValueError as e:
            raise PhysicalError(ErrorKind.INVALID_STATE, "malformed osascript window inventory") from e
        windows: list[dict] = []
        observations: list[tuple[str, dict]] = []
        seen: set[str] = set()
        for raw_id, raw_title, raw_pid, raw_name, raw_path in records:
            if re.fullmatch(r"[1-9][0-9]{0,9}", raw_id) is None or int(raw_id) > 0xFFFFFFFF:
                raise PhysicalError(ErrorKind.INVALID_STATE, "invalid macOS window id in inventory")
            window_id = str(int(raw_id, 10))
            if window_id in seen:
                raise PhysicalError(ErrorKind.INVALID_STATE, "duplicate macOS window id in inventory")
            seen.add(window_id)
            title = raw_title.strip() or None
            item: dict = {"window_id": f"macos:{window_id}", "title": title}
            if raw_pid:
                if re.fullmatch(r"[1-9][0-9]{0,9}", raw_pid) is None:
                    raise PhysicalError(ErrorKind.INVALID_STATE, "invalid macOS process id in inventory")
                item["process_id"] = int(raw_pid, 10)
            process_name = raw_name.strip()
            process_path = raw_path.strip()
            if process_name:
                item["process_name"] = process_name
            if process_path:
                item["process_path"] = process_path
            windows.append(item)
            observations.append((
                item["window_id"],
                self._identity_fingerprint(item),
            ))
        self._replace_window_identity_cache(observations)
        return {"method": "native", "windows": windows}

    async def switch_by_id(self, window_id: str) -> dict:
        """Activate exactly one currently visible native window; never fall back to title matching."""
        if not isinstance(window_id, str):
            raise PhysicalError(ErrorKind.INVALID_ARGS, "window_id must be a canonical native window identity", delivery="not_sent")
        if re.fullmatch(r"win32:[1-9][0-9]{0,9}", window_id):
            if int(window_id.removeprefix("win32:")) > 0xFFFFFFFF:
                raise PhysicalError(ErrorKind.INVALID_ARGS, "win32 window id is out of range", delivery="not_sent")
            if self._backend != "pygetwindow" or self._fallback_active() or sys.platform != "win32":
                raise PhysicalError(ErrorKind.WINDOW_UNAVAILABLE, "win32 exact switching requires the native Windows pygetwindow backend", delivery="not_sent")
            return await self._switch_by_id_win32(window_id)
        if re.fullmatch(r"x11:[1-9][0-9]{0,9}", window_id):
            if int(window_id.removeprefix("x11:")) > 0xFFFFFFFF:
                raise PhysicalError(ErrorKind.INVALID_ARGS, "x11 window id is out of range", delivery="not_sent")
            if self._backend != "wmctrl" or self._fallback_active() or sys.platform != "linux":
                raise PhysicalError(ErrorKind.WINDOW_UNAVAILABLE, "x11 exact switching requires the native Linux wmctrl/xdotool backend", delivery="not_sent")
            return await self._switch_by_id_linux(window_id)
        if re.fullmatch(r"macos:[1-9][0-9]{0,9}", window_id):
            if int(window_id.removeprefix("macos:")) > 0xFFFFFFFF:
                raise PhysicalError(ErrorKind.INVALID_ARGS, "macos window id is out of range", delivery="not_sent")
            if self._backend != "osascript" or self._fallback_active() or sys.platform != "darwin":
                raise PhysicalError(ErrorKind.WINDOW_UNAVAILABLE, "macos exact switching requires the native osascript backend", delivery="not_sent")
            return await self._switch_by_id_darwin(window_id)
        raise PhysicalError(ErrorKind.INVALID_ARGS, "window_id must be a canonical win32:<HWND>, x11:<WINDOW>, or macos:<WINDOW> identity", delivery="not_sent")

    async def _switch_by_id_win32(self, window_id: str) -> dict:
        self._require_observed_window(window_id)
        try:
            import pygetwindow as gw  # type: ignore[import-not-found]
        except ImportError as e:
            raise PhysicalError(
                ErrorKind.WINDOW_UNAVAILABLE,
                f"pygetwindow not installed: {e}",
                delivery="not_sent",
            ) from e

        hwnd = int(window_id.removeprefix("win32:"))
        cancelled = threading.Event()

        def check_cancelled() -> None:
            if cancelled.is_set():
                raise asyncio.CancelledError("window switch cancelled")

        def _do_switch() -> tuple[str | None, str]:
            check_cancelled()
            matches = [window for window in gw.getAllWindows() if getattr(window, "_hWnd", None) == hwnd]
            check_cancelled()
            if not matches:
                raise PhysicalError(
                    ErrorKind.ELEMENT_NOT_FOUND,
                    f"window identity {window_id!r} is no longer visible",
                    delivery="not_sent",
                )
            if len(matches) != 1:
                raise PhysicalError(ErrorKind.INVALID_STATE, "window identity is ambiguous", delivery="not_sent")
            window = matches[0]
            selected_title = window.title
            title = selected_title.strip() if isinstance(selected_title, str) and selected_title.strip() else None
            if window.title != selected_title:
                raise PhysicalError(ErrorKind.INVALID_STATE, "window title changed during selection", delivery="not_sent")
            current: dict = {"window_id": window_id, "title": title}
            pid = _window_pid_win32(hwnd)
            created_at = None
            if pid is not None:
                current["process_id"] = pid
                process_name, process_path, created_at, _ = _process_identity_win32(pid)
                if process_name:
                    current["process_name"] = process_name
                if process_path:
                    current["process_path"] = process_path
            self._assert_observed_window(window_id, current, process_created_at=created_at)
            check_cancelled()
            minimized = window.isMinimized
            if minimized:
                begin_dispatch()
                window.restore()

            def before_retry() -> None:
                check_cancelled()
                if getattr(window, "_hWnd", None) != hwnd or window.title != selected_title:
                    raise PhysicalError(ErrorKind.INVALID_STATE, "window changed during activation")
                if pid is not None:
                    if _window_pid_win32(hwnd) != pid or _process_identity_win32(pid)[2] != created_at:
                        raise PhysicalError(ErrorKind.INVALID_STATE, "window owner changed during activation")
                check_cancelled()

            check_cancelled()
            begin_dispatch()
            activation = _activate_window_win32(window, before_retry, exact=True,
                                                 bound_owner=bool(pid and created_at))
            # An HWND can be recycled while waiting for another process's queue.
            before_retry()
            check_dispatch()
            if _foreground_hwnd_win32() != hwnd:
                raise PhysicalError(ErrorKind.WINDOW_UNAVAILABLE, "foreground-changed-after-handoff")
            return title, activation

        async with io_lock():
            title, activation = await _run_in_executor(_do_switch, _cancel_event=cancelled, _preparation=True)
        return {"method": "native", "matched": title, "keyword": window_id, "window_id": window_id,
                "activation": activation}

    async def _switch_by_id_linux(self, window_id: str) -> dict:
        self._require_observed_window(window_id)
        if not shutil.which("xdotool"):
            raise PhysicalError(ErrorKind.WINDOW_UNAVAILABLE, "xdotool is required for exact X11 window switching", delivery="not_sent")
        native_id = window_id.removeprefix("x11:")
        async with io_lock():
            returncode, stdout, _ = await _run_window_command(
                "xdotool", "getwindowname", native_id, timeout_s=self.config.command_timeout_s,
            )
            if returncode != 0:
                raise PhysicalError(ErrorKind.ELEMENT_NOT_FOUND, f"window identity {window_id!r} is no longer visible", delivery="not_sent")
            try:
                title = stdout.decode().strip() or None
            except UnicodeDecodeError as e:
                raise PhysicalError(ErrorKind.INVALID_STATE, "invalid X11 window title encoding", delivery="not_sent") from e
            current: dict = {"window_id": window_id, "title": title}
            pid_code, pid_out, _ = await _run_window_command(
                "xdotool", "getwindowpid", native_id, timeout_s=self.config.command_timeout_s,
            )
            if pid_code == 0:
                try:
                    pid = int(pid_out.decode().strip())
                except (UnicodeDecodeError, ValueError):
                    pid = 0
                if pid > 0:
                    current["process_id"] = pid
                    process_name, process_path = _linux_process_identity(pid)
                    if process_name:
                        current["process_name"] = process_name
                    if process_path:
                        current["process_path"] = process_path
            self._assert_observed_window(window_id, current)
            if shutil.which("wmctrl"):
                activation = ("wmctrl", "-i", "-a", native_id)
            else:
                activation = ("xdotool", "windowactivate", native_id)
            returncode, _, stderr = await _run_window_command(
                *activation, timeout_s=self.config.command_timeout_s,
            )
            if returncode != 0:
                raise PhysicalError(ErrorKind.WINDOW_UNAVAILABLE, f"X11 exact activation failed: {stderr.decode(errors='replace').strip()}")
        return {"method": "native", "matched": title, "keyword": window_id, "window_id": window_id}

    async def _switch_by_id_darwin(self, window_id: str) -> dict:
        expected = self._require_observed_window(window_id)
        if not shutil.which("osascript"):
            raise PhysicalError(ErrorKind.WINDOW_UNAVAILABLE, "osascript is required for exact macOS window switching", delivery="not_sent")
        target_id = int(window_id.removeprefix("macos:"))
        expected_title = escape_applescript(expected.get("title") or "")
        expected_pid = escape_applescript(str(expected.get("process_id") or ""))
        expected_name = escape_applescript(expected.get("process_name") or "")
        expected_path = escape_applescript(expected.get("process_path") or "")
        script = _OSASCRIPT_ENCODE_HANDLER + f'''
        tell application "System Events"
            set targetId to {target_id}
            set matchingWindows to {{}}
            set matchingProcesses to {{}}
            repeat with proc in (every process whose background only is false)
                repeat with w in windows of proc
                    try
                        if ((id of w) as integer) is targetId then
                            set end of matchingWindows to contents of w
                            set end of matchingProcesses to contents of proc
                        end if
                    end try
                end repeat
            end repeat
            if (count of matchingWindows) is 0 then return "no-match"
            if (count of matchingWindows) > 1 then return "ambiguous"
            set targetWindow to item 1 of matchingWindows
            set targetProcess to item 1 of matchingProcesses
            set windowId to (id of targetWindow) as string
            try
                set titleText to name of targetWindow as string
            on error
                set titleText to ""
            end try
            set pidText to (id of targetProcess) as string
            try
                set processName to name of targetProcess as string
            on error
                set processName to ""
            end try
            try
                set processPath to POSIX path of (file of targetProcess)
            on error
                set processPath to ""
            end try
            if titleText is not "{expected_title}" then return "identity-mismatch"
            if pidText is not "{expected_pid}" then return "identity-mismatch"
            if processName is not "{expected_name}" then return "identity-mismatch"
            if processPath is not "{expected_path}" then return "identity-mismatch"
            try
                set value of attribute "AXMinimized" of targetWindow to false
            end try
            set frontmost of targetProcess to true
            perform action "AXRaise" of targetWindow
            return encodeField("selected") & encodeField(windowId) & encodeField(titleText) & encodeField(pidText) & encodeField(processName) & encodeField(processPath)
        end tell
        '''
        async with io_lock():
            returncode, stdout, stderr = await _run_window_command(
                "osascript", "-e", script, timeout_s=self.config.command_timeout_s,
            )
            if returncode != 0:
                raise PhysicalError(ErrorKind.WINDOW_UNAVAILABLE, f"osascript exact activation failed: {stderr.decode(errors='replace').strip()}")
        receipt = _decode_osascript_receipt(stdout)
        if receipt == "no-match":
            raise PhysicalError(ErrorKind.ELEMENT_NOT_FOUND, f"window identity {window_id!r} is no longer visible", delivery="not_sent")
        if receipt == "ambiguous":
            raise PhysicalError(ErrorKind.INVALID_STATE, "window identity is ambiguous", delivery="not_sent")
        if receipt == "identity-mismatch":
            raise PhysicalError(ErrorKind.INVALID_STATE, "window identity changed since list_windows", delivery="not_sent")
        try:
            records = _parse_length_prefixed(receipt, 6)
        except ValueError as e:
            raise PhysicalError(ErrorKind.INVALID_STATE, "malformed osascript exact-switch receipt") from e
        if len(records) != 1:
            raise PhysicalError(ErrorKind.INVALID_STATE, "malformed osascript exact-switch receipt")
        status, raw_id, raw_title, _raw_pid, _raw_name, _raw_path = records[0]
        if status != "selected" or raw_id != str(target_id):
            raise PhysicalError(ErrorKind.INVALID_STATE, "osascript exact-switch identity mismatch")
        return {"method": "native", "matched": raw_title.strip() or None, "keyword": window_id, "window_id": window_id}

    async def _switch_darwin(self, keyword: str) -> dict:
        """macOS：osascript System Events。"""
        if not shutil.which("osascript"):
            raise PhysicalError(ErrorKind.WINDOW_UNAVAILABLE, "osascript not found", delivery="not_sent")

        # J 纪元修正 AppleScript 注入防护（旧实现两处错误）：
        #   1. f-string 先插值原始 keyword，再 replace('"{keyword}"', ...) —— 占位符
        #      已不存在，replace 恒 no-op，原始 keyword（可含引号/括号）直接注入脚本；
        #   2. 转义顺序反了 —— 先替换引号再替换反斜杠，会把第一步引入的反斜杠再翻倍。
        # 正确做法：先转义反斜杠、再转义引号（escape_applescript 纯函数，可测），
        # 然后把转义后的值直接插进脚本。
        safe_keyword = escape_applescript(keyword)
        script = f'''
        tell application "System Events"
            set matchingWindows to {{}}
            set matchingProcesses to {{}}
            repeat with proc in (every process whose background only is false)
                repeat with w in windows of proc
                    if name of w contains "{safe_keyword}" then
                        set end of matchingWindows to contents of w
                        set end of matchingProcesses to contents of proc
                    end if
                end repeat
            end repeat
            if (count of matchingWindows) is 0 then return "no-match"
            if (count of matchingWindows) > 1 then return "ambiguous"
            set targetWindow to item 1 of matchingWindows
            set targetProcess to item 1 of matchingProcesses
            set frontmost of targetProcess to true
            perform action "AXRaise" of targetWindow
            return "selected|" & name of targetProcess & "|" & name of targetWindow
        end tell
        '''

        returncode, stdout, stderr = await _run_window_command(
            "osascript", "-e", script, timeout_s=self.config.command_timeout_s,
        )
        if returncode != 0:
            raise PhysicalError(
                ErrorKind.WINDOW_UNAVAILABLE,
                f"osascript failed: {stderr.decode().strip()}",
            )

        try:
            result = stdout.decode().strip()
        except UnicodeDecodeError as e:
            raise PhysicalError(ErrorKind.INVALID_STATE, "invalid osascript selection receipt") from e
        if result == "no-match":
            raise PhysicalError(
                ErrorKind.ELEMENT_NOT_FOUND,
                f"no window with title containing {keyword!r}",
                delivery="not_sent",
            )
        if result == "ambiguous":
            raise PhysicalError(
                ErrorKind.INVALID_STATE,
                "ambiguous window title; use a keyword identifying exactly one window",
                delivery="not_sent",
            )
        fields = result.split("|", 2)
        if len(fields) != 3 or fields[0] != "selected" or not all(field.strip() for field in fields[1:]):
            raise PhysicalError(ErrorKind.INVALID_STATE, "invalid osascript selection receipt")

        return {"method": "native", "matched": result.removeprefix("selected|"), "keyword": keyword}

    async def _switch_windows(self, keyword: str) -> dict:
        """Match titles and localized aliases without choosing among ambiguous windows."""
        try:
            import pygetwindow as gw  # type: ignore[import-not-found]
        except ImportError as e:
            raise PhysicalError(
                ErrorKind.WINDOW_UNAVAILABLE,
                f"pygetwindow not installed: {e}",
                delivery="not_sent",
            ) from e

        cancelled = threading.Event()

        def check_cancelled() -> None:
            if cancelled.is_set():
                raise asyncio.CancelledError("window switch cancelled")

        def _do_switch() -> tuple[str, str | None]:
            check_cancelled()
            candidates = [keyword.strip().lower()] + [
                alias for alias in WINDOW_TITLE_ALIASES.get(keyword.strip().lower(), [])
            ]
            windows = [(w, w.title) for w in gw.getAllWindows()]
            matches = [(w, title) for w, title in windows if any(c in title.lower() for c in candidates)]
            check_cancelled()
            if not matches:
                raise PhysicalError(
                    ErrorKind.ELEMENT_NOT_FOUND,
                    f"no window with title containing {keyword!r}",
                    delivery="not_sent",
                )
            if len(matches) != 1:
                raise PhysicalError(
                    ErrorKind.INVALID_STATE,
                    "ambiguous window title or alias; use a keyword identifying exactly one window",
                    delivery="not_sent",
                )
            w, selected_title = matches[0]
            minimized = w.isMinimized
            if w.title != selected_title:
                raise PhysicalError(ErrorKind.INVALID_STATE, "window title changed during selection", delivery="not_sent")
            check_cancelled()
            if minimized:
                begin_dispatch()
                w.restore()

            def before_retry() -> None:
                check_cancelled()
                if w.title != selected_title:
                    raise PhysicalError(ErrorKind.INVALID_STATE, "window title changed during activation")
                check_cancelled()

            check_cancelled()
            begin_dispatch()
            _activate_window_win32(w, before_retry)
            raw_hwnd = getattr(w, "_hWnd", None) if sys.platform == "win32" else None
            window_id = (
                f"win32:{raw_hwnd}"
                if isinstance(raw_hwnd, int) and not isinstance(raw_hwnd, bool) and raw_hwnd > 0
                else None
            )
            return w.title, window_id

        title, window_id = await _run_in_executor(_do_switch, _cancel_event=cancelled, _preparation=True)
        receipt = {"method": "native", "matched": title, "keyword": keyword}
        if window_id is not None:
            receipt["window_id"] = window_id
        return receipt

    async def _switch_linux_wmctrl(self, keyword: str) -> dict:
        if not shutil.which("wmctrl"):
            return await self._switch_linux_xdotool(keyword)

        # wmctrl -l does not escape hostnames or titles, so its rows cannot identify targets.
        window_id, title = await self._select_linux_xdotool(keyword)
        returncode, _, stderr = await _run_window_command(
            "wmctrl", "-i", "-a", window_id, timeout_s=self.config.command_timeout_s,
        )
        if returncode != 0:
            raise PhysicalError(ErrorKind.WINDOW_UNAVAILABLE, f"wmctrl activation failed: {stderr.decode().strip()}")

        return {"method": "native", "matched": title, "keyword": keyword}

    async def _select_linux_xdotool(self, keyword: str) -> tuple[str, str]:
        if not shutil.which("xdotool"):
            raise PhysicalError(
                ErrorKind.WINDOW_UNAVAILABLE,
                "xdotool is required for title-directed X11 window selection",
                delivery="not_sent",
            )

        returncode, stdout, _ = await _run_window_command(
            "xdotool", "search", "--name", re.escape(keyword.strip()),
            timeout_s=self.config.command_timeout_s,
        )
        if returncode != 0:
            kind = ErrorKind.ELEMENT_NOT_FOUND if returncode == 1 and not stdout.strip() else ErrorKind.WINDOW_UNAVAILABLE
            raise PhysicalError(kind, "xdotool window search failed", delivery="not_sent")
        try:
            ids = stdout.decode().split()
        except UnicodeDecodeError as e:
            raise PhysicalError(ErrorKind.INVALID_STATE, "invalid xdotool enumeration", delivery="not_sent") from e
        if not ids:
            raise PhysicalError(ErrorKind.ELEMENT_NOT_FOUND, f"no window with title containing {keyword!r}", delivery="not_sent")
        if any(re.fullmatch(r"[0-9]{1,10}", wid) is None or not 0 < int(wid) <= 0xFFFFFFFF for wid in ids):
            raise PhysicalError(ErrorKind.INVALID_STATE, "invalid xdotool window id", delivery="not_sent")
        if len(ids) != 1:
            raise PhysicalError(ErrorKind.INVALID_STATE, "ambiguous window title; use a more specific keyword", delivery="not_sent")
        window_id = str(int(ids[0], 10))
        returncode, stdout, _ = await _run_window_command(
            "xdotool", "getwindowname", window_id, timeout_s=self.config.command_timeout_s,
        )
        if returncode != 0:
            raise PhysicalError(ErrorKind.INVALID_STATE, "selected window title unavailable", delivery="not_sent")
        try:
            title = stdout.decode().strip()
        except UnicodeDecodeError as e:
            raise PhysicalError(ErrorKind.INVALID_STATE, "invalid selected window title", delivery="not_sent") from e
        if keyword.strip().lower() not in title.lower():
            raise PhysicalError(ErrorKind.INVALID_STATE, "selected window title no longer matches", delivery="not_sent")
        return window_id, title

    async def _switch_linux_xdotool(self, keyword: str) -> dict:
        window_id, title = await self._select_linux_xdotool(keyword)
        returncode, _, stderr2 = await _run_window_command(
            "xdotool", "windowactivate", window_id, timeout_s=self.config.command_timeout_s,
        )
        if returncode != 0:
            raise PhysicalError(
                ErrorKind.WINDOW_UNAVAILABLE,
                f"xdotool windowactivate failed: {stderr2.decode().strip()}",
            )

        return {"method": "native", "matched": title, "keyword": keyword}

    # ─── R2-3（焦点保卫）：前台窗口只读探测 ───

    def _active_identity_win32(self) -> dict:
        """Windows：同次读取前台 HWND 与标题，避免两次查询间切窗错配。"""
        import pygetwindow as gw  # type: ignore[import-not-found]

        w = gw.getActiveWindow()
        if w is None:
            return {"title": None}
        raw_title = getattr(w, "title", None)
        title = raw_title.strip() if isinstance(raw_title, str) and raw_title.strip() else None
        hwnd = getattr(w, "_hWnd", None)
        window_id = f"win32:{hwnd}" if isinstance(hwnd, int) and not isinstance(hwnd, bool) and hwnd > 0 else None
        # Shell_TrayWnd 等系统壳窗口有稳定 HWND 但标题为空；标题缺席不得抹掉身份。
        owner_window_id = _window_owner_win32(hwnd) if window_id else None
        is_modal = _window_modal_win32(hwnd) if window_id else None
        return {
            "title": title,
            **({"window_id": window_id} if window_id else {}),
            **({"owner_window_id": owner_window_id} if owner_window_id else {}),
            **({"is_modal": is_modal} if isinstance(is_modal, bool) else {}),
        }

    def _active_title_win32(self) -> str | None:
        """Windows：前台标题只读查询；无前台窗口/枚举拒绝 ⇒ None。"""
        return self._active_identity_win32()["title"]

    async def active_window(self) -> dict:
        """读前台窗口身份（只读、零副作用 —— R2-3 type_text 前置焦点校验的数据源）。

        返回 ``{ method: 'native', title: str | None, process_name?: str | None,
        window_id?: str }``；Windows 同次返回 ``win32:<HWND>``，macOS 返回前台进程名
        与 AXFrontmost 窗口名。无稳定标识时不伪造身份。
        backend 缺席（hotkey-only / disabled / 原生栈不可用）⇒ raise PhysicalError
        （WINDOW_UNAVAILABLE）—— 调用方（Node 侧）按通道缺席诚实降级。
        """
        if self._backend == "disabled":
            raise PhysicalError(
                ErrorKind.WINDOW_UNAVAILABLE,
                "window backend disabled (set DSH_PHYSICAL_WINDOW_BACKEND!=disabled)",
            )
        if self._backend == "hotkey-only" or self._fallback_active():
            # ΝΩ-9 latch 期内原生缺席 ⇒ 如实报不可用（hotkey 无法「读」焦点）
            raise PhysicalError(
                ErrorKind.WINDOW_UNAVAILABLE,
                "active-window read requires a native backend (hotkey-only cannot read focus)",
            )
        if self._backend == "pygetwindow":
            # ΑΩ-R25 同律：Win32 枚举是快主机 GUI 动作 ⇒ input 池；
            # R31：包含排队与运行等待的硬预算，超时/取消不重放只读枚举。
            identity = await run_in_bounded(
                INPUT_POOL, self._active_identity_win32,
                timeout_s=self._input_read_timeout_s,
            )
            observed_id = identity.get("window_id")
            if isinstance(observed_id, str) and observed_id.startswith("win32:"):
                item: dict = {"window_id": observed_id, "title": identity.get("title")}
                geometry = _window_geometry_win32(int(observed_id.removeprefix("win32:")))
                if geometry is not None:
                    item.update(geometry)
                    identity.update(geometry)
                pid = _window_pid_win32(int(observed_id.removeprefix("win32:")))
                created_at = None
                if pid is not None:
                    item["process_id"] = pid
                    process_name, process_path, created_at, _ = _process_identity_win32(pid)
                    if process_name:
                        item["process_name"] = process_name
                    if process_path:
                        item["process_path"] = process_path
                self._remember_window_observation(observed_id, item, process_created_at=created_at)
            return {"method": "native", **identity}
        if self._backend == "osascript":
            if not shutil.which("osascript"):
                raise PhysicalError(ErrorKind.WINDOW_UNAVAILABLE, "osascript not found")
            script = _OSASCRIPT_ENCODE_HANDLER + '''
            tell application "System Events"
                set frontProcess to first application process whose frontmost is true
                set frontWindows to (windows of frontProcess whose value of attribute "AXFrontmost" is true)
                if (count of frontWindows) is 0 then return ""
                set windowId to (id of item 1 of frontWindows) as string
                set titleText to name of item 1 of frontWindows
                set pidText to (id of frontProcess) as string
                set processName to name of frontProcess
                try
                    set processPath to POSIX path of (file of frontProcess)
                on error
                    set processPath to ""
                end try
                return encodeField(windowId) & encodeField(titleText) & encodeField(pidText) & encodeField(processName) & encodeField(processPath)
            end tell
            '''
            returncode, stdout, stderr = await _run_window_read(
                "osascript", "-e", script, timeout_s=self._input_read_timeout_s,
            )
            if returncode != 0:
                raise PhysicalError(
                    ErrorKind.WINDOW_UNAVAILABLE,
                    f"osascript failed: {stderr.decode(errors='replace').strip()}",
                )
            receipt = _decode_osascript_receipt(stdout)
            if not receipt:
                return {"method": "native", "title": None, "process_name": None}
            try:
                records = _parse_length_prefixed(receipt, 5)
            except ValueError as e:
                raise PhysicalError(ErrorKind.INVALID_STATE, "malformed osascript foreground receipt") from e
            if len(records) != 1:
                raise PhysicalError(ErrorKind.INVALID_STATE, "malformed osascript foreground receipt")
            raw_id, raw_title, raw_pid, raw_name, raw_path = records[0]
            if re.fullmatch(r"[1-9][0-9]{0,9}", raw_id) is None or int(raw_id) > 0xFFFFFFFF:
                raise PhysicalError(ErrorKind.INVALID_STATE, "invalid macOS foreground window id")
            identity: dict = {
                "method": "native",
                "title": raw_title.strip() or None,
                "window_id": f"macos:{int(raw_id, 10)}",
            }
            process_name = raw_name.strip()
            process_path = raw_path.strip()
            if process_name:
                identity["process_name"] = process_name
            if process_path:
                identity["process_path"] = process_path
            observed: dict = {"window_id": identity["window_id"], "title": identity["title"]}
            if raw_pid:
                if re.fullmatch(r"[1-9][0-9]{0,9}", raw_pid) is None:
                    raise PhysicalError(ErrorKind.INVALID_STATE, "invalid macOS foreground process id")
                observed["process_id"] = int(raw_pid, 10)
            if process_name:
                observed["process_name"] = process_name
            if process_path:
                observed["process_path"] = process_path
            self._remember_window_observation(identity["window_id"], observed)
            return identity
        if self._backend == "wmctrl":
            if not shutil.which("xdotool"):
                raise PhysicalError(
                    ErrorKind.WINDOW_UNAVAILABLE,
                    "neither wmctrl nor xdotool found (active-window read needs xdotool)",
                )
            returncode, stdout, _ = await _run_window_read(
                "xdotool", "getactivewindow", timeout_s=self._input_read_timeout_s,
            )
            if returncode != 0 or not stdout.strip():
                return {"method": "native", "title": None}
            try:
                raw_id = stdout.decode().strip()
            except UnicodeDecodeError as e:
                raise PhysicalError(ErrorKind.INVALID_STATE, "invalid X11 active-window identity") from e
            if re.fullmatch(r"[0-9]{1,10}", raw_id) is None or not 0 < int(raw_id) <= 0xFFFFFFFF:
                raise PhysicalError(ErrorKind.INVALID_STATE, "invalid X11 active-window identity")
            window_id = str(int(raw_id, 10))
            title_code, title_out, _ = await _run_window_read(
                "xdotool", "getwindowname", window_id, timeout_s=self._input_read_timeout_s,
            )
            try:
                title = title_out.decode().strip() or None if title_code == 0 else None
            except UnicodeDecodeError as e:
                raise PhysicalError(ErrorKind.INVALID_STATE, "invalid X11 active-window title") from e
            identity: dict = {"method": "native", "title": title, "window_id": f"x11:{window_id}"}
            observed: dict = {"window_id": identity["window_id"], "title": title}
            pid_code, pid_out, _ = await _run_window_read(
                "xdotool", "getwindowpid", window_id, timeout_s=self._input_read_timeout_s,
            )
            if pid_code == 0:
                try:
                    pid = int(pid_out.decode().strip())
                except (UnicodeDecodeError, ValueError):
                    pid = 0
                if pid > 0:
                    observed["process_id"] = pid
                    process_name, process_path = _linux_process_identity(pid)
                    if process_name:
                        identity["process_name"] = process_name
                        observed["process_name"] = process_name
                    if process_path:
                        identity["process_path"] = process_path
                        observed["process_path"] = process_path
            self._remember_window_observation(identity["window_id"], observed)
            return identity
        raise PhysicalError(
            ErrorKind.WINDOW_UNAVAILABLE,
            f"unknown window backend {self._backend!r}",
        )
