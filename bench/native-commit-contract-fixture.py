"""Temporary native Win32 fixture for transactional commit-contract A/B.

The fixture owns one standard SAVE REPORT button, persists independent state,
and writes an exact result file only after a real button click. Host commands
can reset, snapshot, set readiness, or bump the state revision; they never
script agent input or read benchmark ground truth.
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
RESULT = pathlib.Path(sys.argv[5])

kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
user32 = ctypes.WinDLL("user32", use_last_error=True)
gdi32 = ctypes.WinDLL("gdi32", use_last_error=True)
LRESULT = ctypes.c_ssize_t
WNDPROC = ctypes.WINFUNCTYPE(LRESULT, wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM)


class WNDCLASSW(ctypes.Structure):
    _fields_ = [
        ("style", wintypes.UINT), ("lpfnWndProc", WNDPROC),
        ("cbClsExtra", ctypes.c_int), ("cbWndExtra", ctypes.c_int),
        ("hInstance", wintypes.HINSTANCE), ("hIcon", wintypes.HICON),
        ("hCursor", _HCURSOR), ("hbrBackground", _HBRUSH),
        ("lpszMenuName", wintypes.LPCWSTR), ("lpszClassName", wintypes.LPCWSTR),
    ]


class MSG(ctypes.Structure):
    _fields_ = [
        ("hwnd", wintypes.HWND), ("message", wintypes.UINT),
        ("wParam", wintypes.WPARAM), ("lParam", wintypes.LPARAM),
        ("time", wintypes.DWORD), ("pt", wintypes.POINT),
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
user32.SetWindowTextW.argtypes = [wintypes.HWND, wintypes.LPCWSTR]
user32.SetWindowTextW.restype = wintypes.BOOL
user32.SetFocus.argtypes = [wintypes.HWND]
user32.SetFocus.restype = wintypes.HWND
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
WS_TABSTOP = 0x00010000
BS_PUSHBUTTON = 0x00000000
SS_LEFT = 0x00000000
WM_COMMAND = 0x0111
WM_DESTROY = 0x0002
WM_CLOSE = 0x0010
WM_SETFONT = 0x0030
BN_CLICKED = 0
PM_REMOVE = 0x0001
SW_SHOW = 5
LABEL_ID = 6001
SAVE_ID = 6002

state = {
    "revision": 0,
    "ready": True,
    "saved": False,
    "contract_marker": False,
    "events": [],
    "window_rect": None,
    "control_rects": {},
}
handles = {}


def persist():
    state["revision"] += 1
    tmp = STATE.with_suffix(".tmp")
    tmp.write_text(json.dumps(state), encoding="utf-8")
    os.replace(tmp, STATE)


def window_rect(hwnd):
    rect = RECT()
    if not user32.GetWindowRect(hwnd, ctypes.byref(rect)):
        raise RuntimeError(f"GetWindowRect failed: {ctypes.get_last_error()}")
    return {"x": rect.left, "y": rect.top, "width": rect.right - rect.left, "height": rect.bottom - rect.top}


def refresh_geometry(hwnd):
    state["window_rect"] = window_rect(hwnd)
    state["control_rects"] = {name: window_rect(handle) for name, handle in handles.items()}


def save_result():
    payload = {"name": "BETA", "amount": "100", "saved": True}
    tmp = RESULT.with_suffix(".tmp")
    tmp.write_bytes((json.dumps(payload, ensure_ascii=False, indent=2) + "\n").encode("utf-8"))
    os.replace(tmp, RESULT)
    state["saved"] = True
    state["events"].append("save")
    persist()


def reset_fixture():
    if RESULT.exists():
        RESULT.unlink()
    state["ready"] = True
    state["saved"] = False
    state["contract_marker"] = False
    state["events"] = []
    persist()


def apply_command(hwnd, command):
    name = command.get("command")
    if name == "reset":
        reset_fixture()
    elif name == "snapshot":
        refresh_geometry(hwnd)
        persist()
    elif name == "set-ready":
        state["ready"] = command.get("ready") is True
        persist()
    elif name == "bump-revision":
        persist()
    else:
        raise ValueError(f"unknown command: {name}")
    refresh_geometry(hwnd)


def wndproc(hwnd, message, wparam, lparam):
    if message == WM_COMMAND:
        control_id = wparam & 0xFFFF
        notification = (wparam >> 16) & 0xFFFF
        if control_id == SAVE_ID and notification == BN_CLICKED and not state["saved"]:
            save_result()
    elif message == WM_CLOSE:
        user32.DestroyWindow(hwnd)
        return 0
    elif message == WM_DESTROY:
        user32.PostQuitMessage(0)
        return 0
    return user32.DefWindowProcW(hwnd, message, wparam, lparam)


try:
    ctypes.windll.shcore.SetProcessDpiAwareness(2)
except Exception:
    user32.SetProcessDPIAware()

instance = kernel32.GetModuleHandleW(None)
class_name = f"NativeCommitContractClass-{os.getpid()}"
wndclass = WNDCLASSW()
wndclass.style = 0
wndclass.lpfnWndProc = WNDPROC(wndproc)
wndclass.hInstance = instance
wndclass.hCursor = user32.LoadCursorW(None, wintypes.LPCWSTR(32512))
wndclass.hbrBackground = ctypes.c_void_p(6)
wndclass.lpszClassName = class_name
if not user32.RegisterClassW(ctypes.byref(wndclass)):
    raise RuntimeError(f"RegisterClassW failed: {ctypes.get_last_error()}")

font = gdi32.CreateFontW(-26, 0, 0, 0, 700, 0, 0, 0, 1, 0, 0, 5, 0, "Segoe UI")
if not font:
    raise RuntimeError("CreateFontW failed")

title = f"Native Commit Contract {os.getpid()}"
hwnd = user32.CreateWindowExW(
    0, class_name, title, WS_OVERLAPPEDWINDOW | WS_VISIBLE,
    120, 120, 720, 420, None, None, instance, None,
)
if not hwnd:
    raise RuntimeError(f"CreateWindowExW failed: {ctypes.get_last_error()}")


def control(class_name_, text, x, y, width, height, ident, style=0):
    handle = user32.CreateWindowExW(
        0, class_name_, text, WS_CHILD | WS_VISIBLE | style,
        x, y, width, height, hwnd, ident, instance, None,
    )
    if not handle:
        raise RuntimeError(f"CreateWindowExW({class_name_}) failed: {ctypes.get_last_error()}")
    user32.SendMessageW(handle, WM_SETFONT, font, 1)
    return handle


handles["label"] = control("STATIC", "TRANSACTIONAL COMMIT CONTRACT", 40, 50, 640, 48, LABEL_ID, SS_LEFT)
handles["save"] = control("BUTTON", "SAVE REPORT", 220, 170, 280, 84, SAVE_ID, WS_TABSTOP | BS_PUSHBUTTON)

user32.ShowWindow(hwnd, SW_SHOW)
user32.UpdateWindow(hwnd)
user32.SetForegroundWindow(hwnd)
user32.SetFocus(handles["save"])
refresh_geometry(hwnd)
persist()
META.write_text(json.dumps({
    "pid": os.getpid(),
    "target_id": f"win32:{int(hwnd)}",
    "title": title,
    "controls": {name: int(value) for name, value in handles.items()},
}), encoding="utf-8")

deadline = time.time() + 600
while time.time() < deadline and not STOP.exists():
    if COMMAND.exists():
        try:
            command = json.loads(COMMAND.read_text(encoding="utf-8"))
            apply_command(hwnd, command)
            COMMAND.unlink()
        except Exception as error:
            state["events"].append(f"command-error:{error}")
            persist()
            try:
                COMMAND.unlink()
            except OSError:
                pass
            time.sleep(0.01)
    msg = MSG()
    while user32.PeekMessageW(ctypes.byref(msg), None, 0, 0, PM_REMOVE):
        user32.TranslateMessage(msg)
        user32.DispatchMessageW(msg)
    time.sleep(0.01)

user32.DestroyWindow(hwnd)
