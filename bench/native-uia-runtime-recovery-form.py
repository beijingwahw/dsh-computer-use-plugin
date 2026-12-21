"""Temporary native Win32 UIA runtime-recovery fixture.

Standard STATIC/EDIT/BUTTON controls plus a second native distraction window.
No Tk and no scripted click/type sequence; the fixture records its own Win32
state and foreground event order for trusted final observation.
"""
import ctypes
import json
import os
import pathlib
import sys
import time
from ctypes import wintypes
_HCURSOR = getattr(wintypes, "HCURSOR", wintypes.HANDLE)
_HBRUSH = getattr(wintypes, "HBRUSH", wintypes.HANDLE)

META = pathlib.Path(sys.argv[1])
STATE = pathlib.Path(sys.argv[2])
STOP = pathlib.Path(sys.argv[3])
TARGETS = {"report": "Q4 REPORT", "owner": "Alice", "note": "Ready"}

kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
user32 = ctypes.WinDLL("user32", use_last_error=True)
gdi32 = ctypes.WinDLL("gdi32", use_last_error=True)
LRESULT = ctypes.c_ssize_t
WNDPROC = ctypes.WINFUNCTYPE(LRESULT, wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM)


class WNDCLASSW(ctypes.Structure):
    _fields_ = [
        ("style", wintypes.UINT),
        ("lpfnWndProc", WNDPROC),
        ("cbClsExtra", ctypes.c_int),
        ("cbWndExtra", ctypes.c_int),
        ("hInstance", wintypes.HINSTANCE),
        ("hIcon", wintypes.HICON),
        ("hCursor", _HCURSOR),
        ("hbrBackground", _HBRUSH),
        ("lpszMenuName", wintypes.LPCWSTR),
        ("lpszClassName", wintypes.LPCWSTR),
    ]


class MSG(ctypes.Structure):
    _fields_ = [
        ("hwnd", wintypes.HWND),
        ("message", wintypes.UINT),
        ("wParam", wintypes.WPARAM),
        ("lParam", wintypes.LPARAM),
        ("time", wintypes.DWORD),
        ("pt", wintypes.POINT),
    ]


kernel32.GetModuleHandleW.argtypes = [wintypes.LPCWSTR]
kernel32.GetModuleHandleW.restype = wintypes.HINSTANCE
user32.LoadCursorW.argtypes = [wintypes.HINSTANCE, wintypes.LPCWSTR]
user32.LoadCursorW.restype = _HCURSOR
user32.RegisterClassW.argtypes = [ctypes.POINTER(WNDCLASSW)]
user32.RegisterClassW.restype = wintypes.ATOM
user32.CreateWindowExW.argtypes = [
    wintypes.DWORD, wintypes.LPCWSTR, wintypes.LPCWSTR, wintypes.DWORD,
    ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int,
    wintypes.HWND, wintypes.HMENU, wintypes.HINSTANCE, ctypes.c_void_p,
]
user32.CreateWindowExW.restype = wintypes.HWND
user32.DefWindowProcW.argtypes = [wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM]
user32.DefWindowProcW.restype = LRESULT
user32.ShowWindow.argtypes = [wintypes.HWND, ctypes.c_int]
user32.ShowWindow.restype = wintypes.BOOL
user32.UpdateWindow.argtypes = [wintypes.HWND]
user32.UpdateWindow.restype = wintypes.BOOL
user32.DestroyWindow.argtypes = [wintypes.HWND]
user32.DestroyWindow.restype = wintypes.BOOL
user32.PostQuitMessage.argtypes = [ctypes.c_int]
user32.PostQuitMessage.restype = None
user32.PeekMessageW.argtypes = [ctypes.POINTER(MSG), wintypes.HWND, wintypes.UINT, wintypes.UINT, wintypes.UINT]
user32.PeekMessageW.restype = wintypes.BOOL
user32.TranslateMessage.argtypes = [ctypes.POINTER(MSG)]
user32.TranslateMessage.restype = wintypes.BOOL
user32.DispatchMessageW.argtypes = [ctypes.POINTER(MSG)]
user32.DispatchMessageW.restype = LRESULT
user32.SendMessageW.argtypes = [wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM]
user32.SendMessageW.restype = LRESULT
user32.SetWindowTextW.argtypes = [wintypes.HWND, wintypes.LPCWSTR]
user32.SetWindowTextW.restype = wintypes.BOOL
user32.GetWindowTextLengthW.argtypes = [wintypes.HWND]
user32.GetWindowTextLengthW.restype = ctypes.c_int
user32.GetWindowTextW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
user32.GetWindowTextW.restype = ctypes.c_int
user32.SetFocus.argtypes = [wintypes.HWND]
user32.SetFocus.restype = wintypes.HWND
user32.SetForegroundWindow.argtypes = [wintypes.HWND]
user32.SetForegroundWindow.restype = wintypes.BOOL
user32.GetForegroundWindow.argtypes = []
user32.GetForegroundWindow.restype = wintypes.HWND
user32.GetWindowThreadProcessId.argtypes = [wintypes.HWND, ctypes.c_void_p]
user32.GetWindowThreadProcessId.restype = wintypes.DWORD
user32.AttachThreadInput.argtypes = [wintypes.DWORD, wintypes.DWORD, wintypes.BOOL]
user32.AttachThreadInput.restype = wintypes.BOOL
user32.BringWindowToTop.argtypes = [wintypes.HWND]
user32.BringWindowToTop.restype = wintypes.BOOL

gdi32.CreateFontW.argtypes = [
    ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int, wintypes.DWORD,
    wintypes.DWORD, wintypes.DWORD, wintypes.DWORD, wintypes.DWORD,
    wintypes.DWORD, wintypes.DWORD, wintypes.DWORD, wintypes.DWORD, wintypes.LPCWSTR,
]
gdi32.CreateFontW.restype = wintypes.HFONT

WS_OVERLAPPEDWINDOW = 0x00CF0000
WS_EX_TOPMOST = 0x08000008
WS_CHILD = 0x40000000
WS_VISIBLE = 0x10000000
WS_TABSTOP = 0x00010000
ES_AUTOHSCROLL = 0x0080
BS_PUSHBUTTON = 0x00000000
SS_LEFT = 0x00000000
WM_COMMAND = 0x0111
WM_DESTROY = 0x0002
WM_CLOSE = 0x0010
WM_SETFONT = 0x0030
EN_CHANGE = 0x0300
BN_CLICKED = 0
PM_REMOVE = 0x0001
SW_SHOW = 5
SW_MINIMIZE = 6
REPORT_ID = 3001
OWNER_ID = 3002
NOTE_ID = 3003
APPLY_ID = 3004

EDIT_SPECS = {
    REPORT_ID: ("report", "report_edit", "report_status", "REPORT NAME"),
    OWNER_ID: ("owner", "owner_edit", "owner_status", "OWNER"),
    NOTE_ID: ("note", "note_edit", "note_status", "NOTE"),
}

state = {
    "report": "", "owner": "", "note": "", "applied": False, "done": False,
    "events": [], "distraction_injected": False, "target_minimized": False,
    "distraction_observed": False, "target_recovered_after_distraction": False,
    "distraction_injected_at_ms": None,
    "distraction_observed_at_ms": None,
    "target_recovered_at_ms": None,
}


def persist():
    state["done"] = state["applied"] and all(state[field] == target for field, target in TARGETS.items())
    tmp = STATE.with_suffix(".tmp")
    tmp.write_text(json.dumps(state), encoding="utf-8")
    os.replace(tmp, STATE)


def window_text(hwnd):
    length = user32.GetWindowTextLengthW(hwnd)
    buffer = ctypes.create_unicode_buffer(length + 1)
    user32.GetWindowTextW(hwnd, buffer, len(buffer))
    return buffer.value


try:
    ctypes.windll.shcore.SetProcessDpiAwareness(2)
except Exception:
    user32.SetProcessDPIAware()

handles = {}
font = gdi32.CreateFontW(
    -24, 0, 0, 0, 700, 0, 0, 0, 1, 0, 0, 5, 0, "Segoe UI",
)
status_font = gdi32.CreateFontW(
    -20, 0, 0, 0, 700, 0, 0, 0, 1, 0, 0, 5, 0, "Consolas",
)
if not font or not status_font:
    raise RuntimeError("CreateFontW failed")


def force_foreground(target):
    foreground = user32.GetForegroundWindow()
    foreground_thread = user32.GetWindowThreadProcessId(foreground, None)
    target_thread = user32.GetWindowThreadProcessId(target, None)
    attached = False
    if foreground_thread and target_thread and foreground_thread != target_thread:
        attached = bool(user32.AttachThreadInput(foreground_thread, target_thread, True))
    try:
        user32.BringWindowToTop(target)
        user32.SetForegroundWindow(target)
    finally:
        if attached:
            user32.AttachThreadInput(foreground_thread, target_thread, False)


def inject_distraction():
    if state["distraction_injected"]:
        return
    state["distraction_injected"] = True
    state["distraction_injected_at_ms"] = time.time_ns() // 1_000_000
    state["target_minimized"] = True
    state["events"].append("distraction")
    user32.ShowWindow(hwnd, SW_MINIMIZE)
    user32.ShowWindow(distraction_hwnd, SW_SHOW)
    force_foreground(distraction_hwnd)
    persist()


def wndproc(window, message, wparam, lparam):
    if message == WM_COMMAND:
        control_id = wparam & 0xFFFF
        notification = (wparam >> 16) & 0xFFFF
        spec = EDIT_SPECS.get(control_id)
        if spec is not None and notification == EN_CHANGE:
            field, edit_name, status_name, label = spec
            text = window_text(handles[edit_name])
            if text != state[field]:
                state[field] = text
                state["events"].append(f"{field}:key")
                user32.SetWindowTextW(
                    handles[status_name],
                    f'ENTER "{TARGETS[field]}"\n{label}' if text == TARGETS[field] else "",
                )
                if field == "report" and text == TARGETS[field]:
                    inject_distraction()
                persist()
        elif control_id == APPLY_ID and notification == BN_CLICKED:
            state["applied"] = True
            state["events"].append("apply")
            user32.SetWindowTextW(handles["saved_status"], "CLICK APPLY REPORT")
            persist()
    elif message == WM_CLOSE:
        user32.DestroyWindow(window)
        return 0
    elif message == WM_DESTROY:
        user32.PostQuitMessage(0)
        return 0
    return user32.DefWindowProcW(window, message, wparam, lparam)


instance = kernel32.GetModuleHandleW(None)
class_name = f"NativeUiaRuntimeRecoveryClass-{os.getpid()}"
wndclass = WNDCLASSW()
wndclass.style = 0
wndclass.lpfnWndProc = WNDPROC(wndproc)
wndclass.hInstance = instance
wndclass.hCursor = user32.LoadCursorW(None, wintypes.LPCWSTR(32512))
wndclass.hbrBackground = ctypes.c_void_p(6)
wndclass.lpszClassName = class_name
if not user32.RegisterClassW(ctypes.byref(wndclass)):
    raise RuntimeError(f"RegisterClassW failed: {ctypes.get_last_error()}")

title = f"Native UIA Runtime Recovery {os.getpid()}"
hwnd = user32.CreateWindowExW(
    0, class_name, title, WS_OVERLAPPEDWINDOW | WS_VISIBLE,
    60, 60, 1100, 720, None, None, instance, None,
)
if not hwnd:
    raise RuntimeError(f"CreateWindowExW(target) failed: {ctypes.get_last_error()}")

distraction_title = f"Native UIA Distraction {os.getpid()}"
distraction_hwnd = user32.CreateWindowExW(
    WS_EX_TOPMOST, class_name, distraction_title, WS_OVERLAPPEDWINDOW | WS_VISIBLE,
    1450, 100, 500, 260, None, None, instance, None,
)
if not distraction_hwnd:
    raise RuntimeError(f"CreateWindowExW(distraction) failed: {ctypes.get_last_error()}")


def control(class_name_, text, x, y, width, height, ident, style=0, font_handle=None, parent=None):
    h = user32.CreateWindowExW(
        0, class_name_, text, WS_CHILD | WS_VISIBLE | style,
        x, y, width, height, parent if parent is not None else hwnd, ident, instance, None,
    )
    if not h:
        raise RuntimeError(f"CreateWindowExW({class_name_}) failed: {ctypes.get_last_error()}")
    if font_handle:
        user32.SendMessageW(h, WM_SETFONT, font_handle, 1)
    return h


handles["report_label"] = control("STATIC", "REPORT NAME", 50, 40, 440, 34, 3101, SS_LEFT, font)
handles["report_edit"] = control("EDIT", "", 50, 85, 440, 52, REPORT_ID, WS_TABSTOP | ES_AUTOHSCROLL, font)
handles["report_status"] = control("STATIC", "", 50, 150, 440, 60, 3102, SS_LEFT, status_font)
handles["owner_label"] = control("STATIC", "OWNER", 600, 40, 440, 34, 3103, SS_LEFT, font)
handles["owner_edit"] = control("EDIT", "", 600, 85, 440, 52, OWNER_ID, WS_TABSTOP | ES_AUTOHSCROLL, font)
handles["owner_status"] = control("STATIC", "", 600, 150, 440, 60, 3104, SS_LEFT, status_font)
handles["note_label"] = control("STATIC", "NOTE", 50, 255, 440, 34, 3105, SS_LEFT, font)
handles["note_edit"] = control("EDIT", "", 50, 300, 870, 52, NOTE_ID, WS_TABSTOP | ES_AUTOHSCROLL, font)
handles["note_status"] = control("STATIC", "", 50, 365, 870, 60, 3106, SS_LEFT, status_font)
handles["apply"] = control("BUTTON", "APPLY REPORT", 50, 470, 320, 82, APPLY_ID, WS_TABSTOP | BS_PUSHBUTTON, font)
handles["saved_status"] = control("STATIC", "", 50, 580, 560, 44, 3107, SS_LEFT, status_font)
handles["distraction_label"] = control(
    "STATIC", "UNRELATED WINDOW", 60, 90, 380, 50, 3108, SS_LEFT, font,
    parent=distraction_hwnd,
)

user32.ShowWindow(hwnd, SW_SHOW)
user32.UpdateWindow(hwnd)
user32.SetFocus(handles["apply"])
user32.SetForegroundWindow(hwnd)
persist()
META.write_text(json.dumps({
    "pid": os.getpid(),
    "target_id": f"win32:{int(hwnd)}",
    "distraction_id": f"win32:{int(distraction_hwnd)}",
    "title": title,
    "distraction_title": distraction_title,
    "controls": {name: int(value) for name, value in handles.items()},
}), encoding="utf-8")

deadline = time.time() + 180
while time.time() < deadline and not STOP.exists():
    msg = MSG()
    while user32.PeekMessageW(ctypes.byref(msg), None, 0, 0, PM_REMOVE):
        user32.TranslateMessage(ctypes.byref(msg))
        user32.DispatchMessageW(ctypes.byref(msg))
    foreground = int(user32.GetForegroundWindow() or 0)
    if state["distraction_injected"] and foreground == distraction_hwnd and not state["distraction_observed"]:
        state["distraction_observed"] = True
        state["distraction_observed_at_ms"] = time.time_ns() // 1_000_000
        state["events"].append("distraction-observed")
        persist()
    if state["distraction_observed"] and foreground == hwnd and not state["target_recovered_after_distraction"]:
        state["target_recovered_after_distraction"] = True
        state["target_recovered_at_ms"] = time.time_ns() // 1_000_000
        state["events"].append("target-recovered")
        persist()
    time.sleep(0.01)

user32.DestroyWindow(distraction_hwnd)
user32.DestroyWindow(hwnd)
