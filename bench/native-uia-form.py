"""Temporary native Win32 UIA fixture for autonomous_run probes.

Standard STATIC/EDIT/BUTTON controls only; no Tk, no scripted input sequence.
The fixture records its own Win32 control state for trusted final observation.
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
TARGET_TEXT = "Q4 REPORT"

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

gdi32.CreateFontW.argtypes = [
    ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int, wintypes.DWORD,
    wintypes.DWORD, wintypes.DWORD, wintypes.DWORD, wintypes.DWORD,
    wintypes.DWORD, wintypes.DWORD, wintypes.DWORD, wintypes.DWORD, wintypes.LPCWSTR,
]
gdi32.CreateFontW.restype = wintypes.HFONT

WS_OVERLAPPEDWINDOW = 0x00CF0000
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
EDIT_ID = 1001
APPLY_ID = 1002

state = {"report": "", "applied": False, "done": False, "events": []}


def persist():
    state["done"] = state["applied"] and state["report"] == TARGET_TEXT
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


def wndproc(hwnd, message, wparam, lparam):
    if message == WM_COMMAND:
        control_id = wparam & 0xFFFF
        notification = (wparam >> 16) & 0xFFFF
        if control_id == EDIT_ID and notification == EN_CHANGE:
            text = window_text(handles["edit"])
            if text != state["report"]:
                state["report"] = text
                state["events"].append("report:key")
                user32.SetWindowTextW(
                    handles["typed_status"],
                    'ENTER "Q4 REPORT"\nREPORT NAME' if text == TARGET_TEXT else "",
                )
                persist()
        elif control_id == APPLY_ID and notification == BN_CLICKED:
            state["applied"] = True
            state["events"].append("apply")
            user32.SetWindowTextW(handles["saved_status"], "CLICK APPLY REPORT")
            persist()
    elif message == WM_CLOSE:
        user32.DestroyWindow(hwnd)
        return 0
    elif message == WM_DESTROY:
        user32.PostQuitMessage(0)
        return 0
    return user32.DefWindowProcW(hwnd, message, wparam, lparam)


instance = kernel32.GetModuleHandleW(None)
class_name = f"NativeUiaFormClass-{os.getpid()}"
wndclass = WNDCLASSW()
wndclass.style = 0
wndclass.lpfnWndProc = WNDPROC(wndproc)
wndclass.hInstance = instance
wndclass.hCursor = user32.LoadCursorW(None, wintypes.LPCWSTR(32512))
wndclass.hbrBackground = ctypes.c_void_p(6)
wndclass.lpszClassName = class_name
if not user32.RegisterClassW(ctypes.byref(wndclass)):
    raise RuntimeError(f"RegisterClassW failed: {ctypes.get_last_error()}")

title = f"Native UIA Autonomy {os.getpid()}"
hwnd = user32.CreateWindowExW(
    0, class_name, title, WS_OVERLAPPEDWINDOW | WS_VISIBLE,
    60, 60, 1000, 520, None, None, instance, None,
)
if not hwnd:
    raise RuntimeError(f"CreateWindowExW failed: {ctypes.get_last_error()}")


def control(class_name_, text, x, y, width, height, ident, style=0, font_handle=None):
    h = user32.CreateWindowExW(
        0, class_name_, text, WS_CHILD | WS_VISIBLE | style,
        x, y, width, height, hwnd, ident, instance, None,
    )
    if not h:
        raise RuntimeError(f"CreateWindowExW({class_name_}) failed: {ctypes.get_last_error()}")
    if font_handle:
        user32.SendMessageW(h, WM_SETFONT, font_handle, 1)
    return h


handles["label"] = control("STATIC", "REPORT NAME", 50, 55, 560, 34, 1003, SS_LEFT, font)
handles["edit"] = control("EDIT", "", 50, 105, 560, 52, EDIT_ID, WS_TABSTOP | ES_AUTOHSCROLL, font)
handles["typed_status"] = control("STATIC", "", 50, 185, 560, 60, 1004, SS_LEFT, status_font)
handles["apply"] = control("BUTTON", "APPLY REPORT", 50, 265, 320, 82, APPLY_ID, WS_TABSTOP | BS_PUSHBUTTON, font)
handles["saved_status"] = control("STATIC", "", 50, 405, 560, 44, 1005, SS_LEFT, status_font)

user32.ShowWindow(hwnd, SW_SHOW)
user32.UpdateWindow(hwnd)
user32.SetFocus(handles["apply"])
user32.SetForegroundWindow(hwnd)
persist()
META.write_text(json.dumps({
    "pid": os.getpid(),
    "target_id": f"win32:{int(hwnd)}",
    "title": title,
    "controls": {name: int(value) for name, value in handles.items()},
}), encoding="utf-8")

deadline = time.time() + 180
while time.time() < deadline and not STOP.exists():
    msg = MSG()
    while user32.PeekMessageW(ctypes.byref(msg), None, 0, 0, PM_REMOVE):
        user32.TranslateMessage(ctypes.byref(msg))
        user32.DispatchMessageW(ctypes.byref(msg))
    time.sleep(0.01)

user32.DestroyWindow(hwnd)
