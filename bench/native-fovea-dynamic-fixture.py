"""Temporary native Win32 fixture for real-screen FoveaFocus cross-frame A/B.

The fixture owns two STATIC labels, TARGET and OCCLUDED. A command file can
move TARGET and hide OCCLUDED. It persists independent Win32 geometry truth for
scoring; the probe never injects these boxes as structured local evidence.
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
COMMAND = pathlib.Path(sys.argv[3])
STOP = pathlib.Path(sys.argv[4])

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
user32.LoadCursorW.restype = wintypes.HANDLE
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
user32.SetWindowPos.argtypes = [wintypes.HWND, wintypes.HWND, ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int, wintypes.UINT]
user32.SetWindowPos.restype = wintypes.BOOL
user32.SetForegroundWindow.argtypes = [wintypes.HWND]
user32.SetForegroundWindow.restype = wintypes.BOOL

gdi32.CreateFontW.argtypes = [
    ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int, wintypes.DWORD,
    wintypes.DWORD, wintypes.DWORD, wintypes.DWORD, wintypes.DWORD,
    wintypes.DWORD, wintypes.DWORD, wintypes.DWORD, wintypes.DWORD, wintypes.LPCWSTR,
]
gdi32.CreateFontW.restype = wintypes.HANDLE


class RECT(ctypes.Structure):
    _fields_ = [("left", ctypes.c_long), ("top", ctypes.c_long), ("right", ctypes.c_long), ("bottom", ctypes.c_long)]


user32.GetWindowRect.argtypes = [wintypes.HWND, ctypes.POINTER(RECT)]
user32.GetWindowRect.restype = wintypes.BOOL

WS_OVERLAPPEDWINDOW = 0x00CF0000
WS_CHILD = 0x40000000
WS_VISIBLE = 0x10000000
SS_LEFT = 0x00000000
WM_SETFONT = 0x0030
WM_CLOSE = 0x0010
WM_DESTROY = 0x0002
PM_REMOVE = 0x0001
SW_SHOW = 5
SW_HIDE = 0
TARGET_ID = 3001
OCCLUDED_ID = 3002
INITIAL_TARGET_X = 470
TARGET_Y = 350
TARGET_WIDTH = 120
TARGET_HEIGHT = 40
OCCLUDED_X = 690

state = {
    "command_seq": 0,
    "delta": 0,
    "target_visible": True,
    "occluded_visible": True,
    "window_rect": None,
    "target_rect": None,
    "occluded_rect": None,
}


def persist():
    tmp = STATE.with_suffix(".tmp")
    tmp.write_text(json.dumps(state), encoding="utf-8")
    os.replace(tmp, STATE)


def window_rect(hwnd):
    rect = RECT()
    if not user32.GetWindowRect(hwnd, ctypes.byref(rect)):
        raise RuntimeError(f"GetWindowRect failed: {ctypes.get_last_error()}")
    return {"x": rect.left, "y": rect.top, "width": rect.right - rect.left, "height": rect.bottom - rect.top}


def refresh_geometry(hwnd, target, occluded):
    state["window_rect"] = window_rect(hwnd)
    state["target_rect"] = window_rect(target)
    state["occluded_rect"] = window_rect(occluded)


def apply_command(hwnd, target, occluded, command):
    name = command.get("command")
    if name == "reset":
        user32.SetWindowPos(target, None, INITIAL_TARGET_X, TARGET_Y, TARGET_WIDTH, TARGET_HEIGHT, 0x0014)
        user32.ShowWindow(occluded, SW_SHOW)
        state["delta"] = 0
        state["target_visible"] = True
        state["occluded_visible"] = True
    elif name == "dynamic":
        delta = command.get("delta")
        if not isinstance(delta, int) or isinstance(delta, bool) or delta not in (0, 10, 20):
            raise ValueError("delta must be 0, 10 or 20")
        user32.SetWindowPos(target, None, INITIAL_TARGET_X + delta, TARGET_Y, TARGET_WIDTH, TARGET_HEIGHT, 0x0014)
        user32.ShowWindow(occluded, SW_HIDE)
        state["delta"] = delta
        state["target_visible"] = True
        state["occluded_visible"] = False
    else:
        raise ValueError(f"unknown command: {name}")
    state["command_seq"] = int(command.get("seq", state["command_seq"] + 1))
    refresh_geometry(hwnd, target, occluded)
    persist()


def wndproc(hwnd, message, wparam, lparam):
    if message == WM_CLOSE:
        user32.DestroyWindow(hwnd)
        return 0
    if message == WM_DESTROY:
        user32.PostQuitMessage(0)
        return 0
    return user32.DefWindowProcW(hwnd, message, wparam, lparam)


try:
    ctypes.windll.shcore.SetProcessDpiAwareness(2)
except Exception:
    user32.SetProcessDPIAware()

instance = kernel32.GetModuleHandleW(None)
class_name = f"NativeFoveaDynamicClass-{os.getpid()}"
wndclass = WNDCLASSW()
wndclass.style = 0
wndclass.lpfnWndProc = WNDPROC(wndproc)
wndclass.hInstance = instance
wndclass.hCursor = user32.LoadCursorW(None, wintypes.LPCWSTR(32512))
wndclass.hbrBackground = ctypes.c_void_p(6)
wndclass.lpszClassName = class_name
if not user32.RegisterClassW(ctypes.byref(wndclass)):
    raise RuntimeError(f"RegisterClassW failed: {ctypes.get_last_error()}")

font = gdi32.CreateFontW(-28, 0, 0, 0, 700, 0, 0, 0, 1, 0, 0, 5, 0, "Segoe UI")
if not font:
    raise RuntimeError("CreateFontW failed")

title = f"Native Fovea Dynamic {os.getpid()}"
hwnd = user32.CreateWindowExW(
    0, class_name, title, WS_OVERLAPPEDWINDOW | WS_VISIBLE,
    60, 60, 1000, 700, None, None, instance, None,
)
if not hwnd:
    raise RuntimeError(f"CreateWindowExW failed: {ctypes.get_last_error()}")


def control(class_name_, text, x, y, width, height, ident):
    handle = user32.CreateWindowExW(
        0, class_name_, text, WS_CHILD | WS_VISIBLE,
        x, y, width, height, hwnd, ident, instance, None,
    )
    if not handle:
        raise RuntimeError(f"CreateWindowExW({class_name_}) failed: {ctypes.get_last_error()}")
    user32.SendMessageW(handle, WM_SETFONT, font, 1)
    return handle


target = control("STATIC", "TARGET", INITIAL_TARGET_X, TARGET_Y, TARGET_WIDTH, TARGET_HEIGHT, TARGET_ID)
occluded = control("STATIC", "OCCLUDED", OCCLUDED_X, TARGET_Y, TARGET_WIDTH, TARGET_HEIGHT, OCCLUDED_ID)
user32.ShowWindow(hwnd, SW_SHOW)
user32.UpdateWindow(hwnd)
user32.SetForegroundWindow(hwnd)
refresh_geometry(hwnd, target, occluded)
persist()
META.write_text(json.dumps({
    "pid": os.getpid(),
    "target_id": f"win32:{int(hwnd)}",
    "title": title,
    "target_control": int(target),
    "occluded_control": int(occluded),
}), encoding="utf-8")

deadline = time.time() + 300
while time.time() < deadline and not STOP.exists():
    if COMMAND.exists():
        try:
            command = json.loads(COMMAND.read_text(encoding="utf-8"))
            apply_command(hwnd, target, occluded, command)
            COMMAND.unlink()
        except Exception:
            time.sleep(0.01)
    msg = MSG()
    while user32.PeekMessageW(ctypes.byref(msg), None, 0, 0, PM_REMOVE):
        user32.TranslateMessage(ctypes.byref(msg))
        user32.DispatchMessageW(ctypes.byref(msg))
    time.sleep(0.01)

user32.DestroyWindow(hwnd)
