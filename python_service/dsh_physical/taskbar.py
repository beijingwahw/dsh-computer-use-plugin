# -*- coding: utf-8 -*-
"""任务栏地真（R32 · 任务栏自动隐藏方差收口）。

病灶（r31b hist.jsonl seq26-116 实录）：任务栏 auto-hide 状态对模型完全不可
感知 —— 模型用 zoom 探测四个屏幕边缘来推断「任务栏在所有边都自动隐藏」，
再对 y 值试错（0.995→0.997→0.9995→0.9998）寻找屏幕底行热区，烧 12+ 步。

治本：Win32 地真两问 —— ①任务栏是否 auto-hide（SHAppBarMessage ABM_GETSTATE
的 ABS_AUTOHIDE 旗）；②它当前是否在屏（Shell_TrayWnd 窗口矩形的在屏高度）。
两答经既有 /take_screenshot 响应捎给 TS 侧（零新端点 —— ΠΑΝ-25 能力面零增量），
TS 仅在病态（auto-hide 且不在屏）时向模型披露揭示律。

PII 纪律：只出 auto_hide/visible 两布尔 —— 零窗口文本（任务栏窗口标题可含
用户名/已固定应用清单，同 focus_rect.py 不出控件名之律）。

先锁 ΠΑΝ-81 DPI 感知，再做纯 ctypes 查询（µs 级、无 COM、无 UIA 懒加载）——
与 uiautomation 无关。非 Windows 平台 / explorer 不在 / 查询失败 ⇒ available=False
诚实降级（fail-open：TS 侧键缺席，旧机器零回归）。
"""
from __future__ import annotations

import ctypes
from ctypes import wintypes

from .dpi import ensure_process_dpi_awareness

# 在屏可见阈：任务栏与屏幕底边之间的「reveal 动画尽头」判据。唤出态任务栏占
# 底部 ≥40px；隐藏态 Windows 最多留 1-2px peek（动画残余/边缘提示）。4px 阈
# 居两者之间一个数量级安全的带上（peek 判隐藏、任何真实唤出判可见）。
TASKBAR_VISIBLE_MIN_PX = 4

# win32 常量（不引 win32api 依赖 —— 纯 ctypes 自持）
_ABS_AUTOHIDE = 0x0000001  # SHAppBarMessage(ABM_GETSTATE) 返回旗：任务栏自动隐藏
_ABM_GETSTATE = 0x0004
_SHELL_TRAY_WND = "Shell_TrayWnd"


class _APPBARDATA(ctypes.Structure):
    """shellapi.h APPBARDATA —— wintypes 无此成员（本机实测自证），自铸镜像。
    ABM_GETSTATE 忽略除 cbSize 外全部成员（MSDN）。"""

    _fields_ = [
        ("cbSize", wintypes.UINT),
        ("hWnd", wintypes.HWND),
        ("uCallbackMessage", wintypes.UINT),
        ("uEdge", wintypes.UINT),
        ("rc", wintypes.RECT),
        ("lParam", wintypes.LPARAM),
    ]


def classify_taskbar(
    auto_hide: bool,
    rect: tuple[int, int, int, int] | None,
    screen_w: int,
    screen_h: int,
) -> dict:
    """纯分类器（可测数学，无系统调用）。

    ``rect`` 为 Shell_TrayWnd 物理像素窗口矩形 ``(left, top, right, bottom)``；
    ``None`` = 窗口缺席（explorer 不在等）⇒ 不在屏。

    visible 律：在屏高度（矩形与屏幕带交集的高度）≥ :data:`TASKBAR_VISIBLE_MIN_PX`
    —— 全离屏（隐藏常态 top≥screen_h）与 1-2px peek 都判不可见，任何真实唤出
    （≥40px）判可见。
    """
    if rect is None:
        return {"auto_hide": auto_hide, "visible": False}
    left, top, right, bottom = rect
    on_screen_h = min(bottom, screen_h) - top
    visible = on_screen_h >= TASKBAR_VISIBLE_MIN_PX and (right - left) > 0
    return {"auto_hide": auto_hide, "visible": bool(visible)}


def taskbar_state() -> dict:
    """Win32 地真查询（快路径，可同步调用）。

    返回 ``{"available": True, "auto_hide": bool, "visible": bool}``；
    任何缺席/失败 ⇒ ``{"available": False, "reason": str}``（点名病因）。
    键集律：available 时**恰**三键（PII 律 —— 零窗口文本；R32-P2 执法）。
    """
    if not hasattr(ctypes, "windll"):  # 非 Windows（CI/Linux）—— 诚实降级
        return {"available": False, "reason": "win32-only: SHAppBarMessage/Shell_TrayWnd need Windows"}
    # ΠΑΝ-81：GetSystemMetrics 与 GetWindowRect 必须同域。独立探针进程默认
    # DPI-unaware（125% 屏实测 1707×1067 逻辑尺寸），会把物理任务栏矩形误判为
    # 全离屏；服务主进程已由 screen.py 锁感知，这里为独立调用补同一保护。
    ensure_process_dpi_awareness()
    try:
        user32 = ctypes.windll.user32

        # ① auto-hide 旗：SHAppBarMessage(ABM_GETSTATE) —— 除 cbSize 外成员被忽略。
        #    注意导出方：SHAppBarMessage 在 **shell32**（user32 无此导出 —— 本机
        #    实测 AttributeError('function not found') 即此错；诚实降级臂自证）。
        abd = _APPBARDATA(cbSize=ctypes.sizeof(_APPBARDATA))
        state = ctypes.windll.shell32.SHAppBarMessage(_ABM_GETSTATE, ctypes.byref(abd))
        auto_hide = bool(int(state) & _ABS_AUTOHIDE)

        # ② 在屏判定：任务栏窗口矩形的在屏高度
        hwnd = user32.FindWindowW(_SHELL_TRAY_WND, None)
        if not hwnd:
            # 任务栏窗口缺席：auto-hide 旗或残留，但屏上确无任务栏 —— 只报在屏否
            return {"available": True, "auto_hide": auto_hide, "visible": False}
        rect = wintypes.RECT()
        if not user32.GetWindowRect(hwnd, ctypes.byref(rect)):
            return {
                "available": False,
                "reason": f"GetWindowRect failed for {_SHELL_TRAY_WND}: win32 error {ctypes.GetLastError()}",
            }
        screen_w = user32.GetSystemMetrics(0)
        screen_h = user32.GetSystemMetrics(1)
        cls = classify_taskbar(
            auto_hide, (rect.left, rect.top, rect.right, rect.bottom), screen_w, screen_h
        )
        return {"available": True, **cls}
    except Exception as exc:  # noqa: BLE001 —— 诚实降级律（查询面任何异常不炸通道）
        return {"available": False, "reason": f"taskbar probe failed: {exc!r}"}


def hidden_taskbar_note() -> dict | None:
    """/take_screenshot 响应折入件：病态（auto-hide 且不在屏）才成笔记。

    可见 / 未启用 auto-hide / 通道缺席 ⇒ ``None``（响应零新键 —— 兼容铁律：
    非病态机器字节不变；token 经济：模型在图里看得见任务栏时一个字节都不花）。
    """
    st = taskbar_state()
    if not st.get("available"):
        return None
    if st["auto_hide"] and not st["visible"]:
        return {"auto_hide": True, "visible": False}
    return None
