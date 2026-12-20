"""Short-lived, local evidence tying a text point to a Windows control.

Only immutable identifiers cross workers. No COM interfaces, control names or
window handles are published by the text route. Never use a match as consent.
"""

from __future__ import annotations

import time
from collections.abc import Callable
from concurrent.futures import wait
from dataclasses import dataclass
from threading import Event
from typing import Literal

from .control_identity import _ROLES, control_token
from .dpi import ensure_process_dpi_awareness
from .frame_text import normalize
from .hit_test import _INTERACTIVE, _MAX_ANCESTOR_DEPTH


@dataclass(frozen=True)
class Receiver:
    window: int
    process: int
    child: int


@dataclass(frozen=True)
class Control:
    receiver: Receiver
    identity: str


@dataclass(frozen=True)
class DispatchGuard:
    """Consumed frame, still revocable while the input worker is queued or reading."""

    control: Control
    deadline: float
    current: Callable[[], bool]

    def check(self, x: int, y: int, cancelled: Event) -> str | None:
        # Called from INPUT_POOL. The UIA worker is read-only, never owns
        # io_lock and cannot emit even if COM returns after the deadline.
        from .executors import UIA_POOL, get

        window = self.control.receiver.window
        if cancelled.is_set() or not self.current() or time.monotonic() >= self.deadline:
            return "expired"
        try:
            worker = get(UIA_POOL).submit_if_idle(observe, window, x, y)
            try:
                while not worker.done():
                    remaining = self.deadline - time.monotonic()
                    if cancelled.is_set() or remaining <= 0:
                        return "unavailable"
                    wait((worker,), timeout=min(remaining, 0.025))
                if worker.result() != self.control:
                    return "control"
            finally:
                worker.cancel()
            if receiver(window, x, y) != self.control.receiver:
                return "control"
        except Exception:  # noqa: BLE001 - arbitrary provider errors must veto input.
            return "unavailable"
        if not self.current() or time.monotonic() >= self.deadline or cancelled.is_set():
            return "expired"
        return None


def _user32():
    import ctypes
    from ctypes import wintypes as w

    api = ctypes.WinDLL("user32", use_last_error=True)
    for name, args, result in (
        ("GetForegroundWindow", [], w.HWND),
        ("IsWindowVisible", [w.HWND], w.BOOL),
        ("GetWindow", [w.HWND, w.UINT], w.HWND),
        ("GetWindowRect", [w.HWND, ctypes.POINTER(w.RECT)], w.BOOL),
        ("WindowFromPoint", [w.POINT], w.HWND),
        ("GetAncestor", [w.HWND, w.UINT], w.HWND),
        ("GetWindowThreadProcessId", [w.HWND, ctypes.POINTER(w.DWORD)], w.DWORD),
        ("IsWindowEnabled", [w.HWND], w.BOOL),
        ("ScreenToClient", [w.HWND, ctypes.POINTER(w.POINT)], w.BOOL),
        ("ChildWindowFromPointEx", [w.HWND, w.POINT, w.UINT], w.HWND),
    ):
        f = getattr(api, name)
        f.argtypes = args
        f.restype = result
    return api


@dataclass(frozen=True)
class WindowNode:
    handle: int
    parent: int
    bounds: tuple[int, int, int, int]
    enabled: bool

    def contains(self, x: int, y: int) -> bool:
        l, t, r, b = self.bounds
        return l <= x < r and t <= y < b


@dataclass(frozen=True)
class Layout:
    process: int
    nodes: tuple[WindowNode, ...]

    def at(self, x: int, y: int) -> tuple[WindowNode, ...]:
        return tuple(n for n in self.nodes if n.contains(x, y))


def layout(window: int) -> Layout | None:
    """Bounded foreground HWND inventory, in sibling Z order. No text or COM calls."""
    import ctypes
    from ctypes import wintypes as w

    try:
        ensure_process_dpi_awareness()
        u = _user32()
        if u.GetForegroundWindow() != window or not u.IsWindowVisible(window):
            return None
        pid = w.DWORD()
        if not u.GetWindowThreadProcessId(window, ctypes.byref(pid)) or not pid.value:
            return None
        nodes = []
        seen = set()
        pending = [(window, 0, 0)]
        while pending:
            hwnd, parent, depth = pending.pop()
            if len(seen) >= 512 or depth > 24 or hwnd in seen:
                return None
            seen.add(hwnd)
            if parent:
                if u.GetAncestor(hwnd, 1) != parent:
                    return None
                sibling = u.GetWindow(hwnd, 2)  # GW_HWNDNEXT
                if sibling:
                    pending.append((sibling, parent, depth))
            if not u.IsWindowVisible(hwnd):
                continue
            rect = w.RECT()
            if not u.GetWindowRect(hwnd, ctypes.byref(rect)):
                return None
            bounds = (rect.left, rect.top, rect.right, rect.bottom)
            nodes.append(WindowNode(hwnd, parent, bounds, bool(u.IsWindowEnabled(hwnd))))
            child = u.GetWindow(hwnd, 5)  # GW_CHILD
            if child:
                pending.append((child, hwnd, depth + 1))
        if nodes and u.GetForegroundWindow() == window:
            return Layout(pid.value, tuple(nodes))
    except (OSError, AttributeError, ValueError, OverflowError):
        pass
    return None


@dataclass(frozen=True)
class Exposure:
    before: Layout | None
    after: Layout | None

    def matches(self, window: int, x: int, y: int) -> bool:
        a, b = self.before, self.after
        if not a or not b or not a.nodes or a.nodes[0].handle != window:
            return False
        relevant = a.at(x, y)
        if not relevant or relevant[0] != a.nodes[0] or not relevant[0].enabled:
            return False
        now = layout(window)
        return (
            now is not None
            and a.process == b.process == now.process
            and relevant == b.at(x, y) == now.at(x, y)
        )


def receiver(window: int, x: int, y: int) -> Receiver | None:
    """WindowFromPoint skips disabled children. Walk the hit path including them."""
    import ctypes
    from ctypes import wintypes as w

    try:
        u = _user32()
        hit = u.WindowFromPoint(w.POINT(x, y))
        if not hit or u.GetAncestor(hit, 2) != window or u.GetForegroundWindow() != window:
            return None
        pid = w.DWORD()
        if not u.GetWindowThreadProcessId(window, ctypes.byref(pid)) or not pid.value:
            return None
        current = window
        for _ in range(24):
            if not u.IsWindowEnabled(current):
                return None
            point = w.POINT(x, y)
            if not u.ScreenToClient(current, ctypes.byref(point)):
                return None
            # CWP_SKIPINVISIBLE | CWP_SKIPTRANSPARENT. Include disabled children.
            child = u.ChildWindowFromPointEx(current, point, 5)
            if not child:
                return None
            if child == current:
                if current != hit or u.GetForegroundWindow() != window:
                    return None
                return Receiver(window, pid.value, current)
            current = child
    except (OSError, AttributeError, ValueError, OverflowError):
        return None
    return None


class _Conflict(Exception):
    pass


def _read(ua, x: int, y: int, window: int, keyword: str | None) -> str | None:
    """Follow a text leaf to the nearest interactive ancestor, never past it."""
    element = ua.ControlFromPoint(x, y)
    for _ in range(_MAX_ANCESTOR_DEPTH + 1):
        if element is None:
            return None
        role = element.ControlTypeName.removesuffix("Control")
        if role in _INTERACTIVE:
            if element.IsEnabled is not True or element.IsOffscreen is not False:
                raise _Conflict
            if role.lower() not in _ROLES:
                return None
            name = element.Name
            if not isinstance(name, str) or not name.strip():
                return None
            if keyword is not None and normalize(name) != normalize(keyword):
                raise _Conflict
            rect = element.BoundingRectangle
            if not (rect.left <= x < rect.right and rect.top <= y < rect.bottom):
                raise _Conflict
            token = control_token(
                element,
                role.lower(),
                name,
                {
                    "x": rect.left,
                    "y": rect.top,
                    "width": rect.right - rect.left,
                    "height": rect.bottom - rect.top,
                },
                legacy=True,
            )
            if not token:
                raise _Conflict
            # A replaced selection or toggle can invert the intended action
            # while the provider keeps its runtime id, name and rectangle.
            if role in ("CheckBox", "RadioButton", "TabItem"):
                from .ui_tree import _uia_checkbox_state, _uia_legacy_selected

                if role == "CheckBox":
                    state = _uia_checkbox_state(element, legacy=True)
                    if state not in ("checked", "unchecked"):
                        raise _Conflict
                else:
                    selected = _uia_legacy_selected(element)
                    if selected is None:
                        raise _Conflict
                    state = "selected" if selected else "unselected"
                token += ":" + state
            for _ in range(32):
                if element is None:
                    break
                if element.NativeWindowHandle == window:
                    return token
                element = element.GetParentControl()
            raise _Conflict
        if role in {"Window", "Edit", "Document"}:
            return None
        element = element.GetParentControl()
    return None


def observe(
    window: int, x: int, y: int, keyword: str | None = None
) -> Control | Literal["conflict"] | None:
    """None denotes no supported UIA match. A conflict must veto visual fallback."""
    ensure_process_dpi_awareness()
    route = receiver(window, x, y)
    if route is None:
        return "conflict"
    try:
        import uiautomation as ua
    except (ImportError, OSError):
        return None
    try:
        with ua.UIAutomationInitializerInThread():
            identity = _read(ua, x, y, window, keyword)
            if identity is None:
                return None
            # A stable interior belongs to one enabled control. Finish at the exact pixel.
            for dx, dy in ((-3, 0), (3, 0), (0, -3), (0, 3), (0, 0)):
                if _read(ua, x + dx, y + dy, window, None) != identity:
                    return "conflict"
        if receiver(window, x, y) != route:
            return "conflict"
        return Control(route, identity)
    except _Conflict:
        return "conflict"
