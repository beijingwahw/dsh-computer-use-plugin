"""Native Win32 GUI/MCP shared-state fixture.

The window and the local MCP child mutate one locked atomic JSON state file.
The fixture never scripts agent input and never reads benchmark ground truth.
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


class RECT(ctypes.Structure):
    _fields_ = [("left", ctypes.c_long), ("top", ctypes.c_long), ("right", ctypes.c_long), ("bottom", ctypes.c_long)]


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
user32.GetWindowRect.argtypes = [wintypes.HWND, ctypes.POINTER(RECT)]
user32.GetWindowRect.restype = wintypes.BOOL

gdi32.CreateFontW.argtypes = [
    ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int, wintypes.DWORD,
    wintypes.DWORD, wintypes.DWORD, wintypes.DWORD, wintypes.DWORD,
    wintypes.DWORD, wintypes.DWORD, wintypes.DWORD, wintypes.DWORD, wintypes.LPCWSTR,
]
gdi32.CreateFontW.restype = wintypes.HANDLE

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
COUNT_ID = 7001
PLUS_ID = 7002
ZERO_ID = 7003

LOCK = STATE.with_suffix(STATE.suffix + ".lock")
temp_sequence = 0
handles = {}
last_visible_revision = None


def default_state():
    return {
        "version": 1, "count": 0, "revision": 0, "lastTool": None,
        "lastSource": None, "events": [], "windowRect": None,
        "controlRects": {}, "lastCommandError": None, "visibleLabel": "COUNT 0",
    }


def read_state(*, initialize=False):
    # A concurrent atomic replace can briefly deny even an open for reading
    # on Windows. Never mistake a sharing violation for a new counter.
    deadline = time.monotonic() + 0.25
    while True:
        try:
            data = STATE.read_text(encoding="utf-8")
            break
        except FileNotFoundError:
            if initialize:
                return default_state()
            raise
        except PermissionError:
            if time.monotonic() >= deadline:
                raise
            time.sleep(0.01)
    state = json.loads(data)
    base = default_state()
    base.update(state)
    return base


def acquire_lock():
    deadline = time.time() + 10
    while time.time() < deadline:
        try:
            fd = os.open(LOCK, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
            with os.fdopen(fd, "w", encoding="utf-8") as stream:
                json.dump({"pid": os.getpid(), "createdAt": time.time()}, stream)
            return
        except FileExistsError:
            try:
                if time.time() - LOCK.stat().st_mtime > 10:
                    LOCK.unlink()
                    continue
            except FileNotFoundError:
                pass
            time.sleep(0.01)
    raise TimeoutError("shared GUI/MCP state lock timeout")


def release_lock():
    try:
        LOCK.unlink()
    except FileNotFoundError:
        pass


def write_state_atomic(state):
    global temp_sequence
    temp_sequence += 1
    temp = STATE.with_name(f"{STATE.name}.{os.getpid()}.{time.time_ns()}.{temp_sequence}.tmp")
    with open(temp, "w", encoding="utf-8") as stream:
        json.dump(state, stream, ensure_ascii=False, indent=2)
        stream.write("\n")
        stream.flush()
        os.fsync(stream.fileno())
    deadline = time.time() + 2
    while True:
        try:
            os.replace(temp, STATE)
            return
        except PermissionError:
            if time.time() >= deadline:
                raise
            time.sleep(0.01)


def mutate_gui(tool):
    acquire_lock()
    try:
        state = read_state()
        if tool == "gui.zero":
            state["count"] = 0
        else:
            state["count"] += 1
        state["revision"] += 1
        state["lastTool"] = tool
        state["lastSource"] = "gui"
        state["events"].append(tool)
        write_state_atomic(state)
        return state
    finally:
        release_lock()


def update_geometry(hwnd, *, initialize=False):
    acquire_lock()
    try:
        state = read_state(initialize=initialize)
        state["windowRect"] = window_rect(hwnd)
        state["controlRects"] = {name: window_rect(handle) for name, handle in handles.items()}
        write_state_atomic(state)
    finally:
        release_lock()


def window_rect(hwnd):
    rect = RECT()
    if not user32.GetWindowRect(hwnd, ctypes.byref(rect)):
        raise RuntimeError(f"GetWindowRect failed: {ctypes.get_last_error()}")
    return {"x": rect.left, "y": rect.top, "width": rect.right - rect.left, "height": rect.bottom - rect.top}


def update_label():
    global last_visible_revision
    acquire_lock()
    try:
        state = read_state()
        label = f"COUNT {state['count']}"
        if state.get("visibleLabel") != label:
            state["visibleLabel"] = label
            write_state_atomic(state)
        user32.SetWindowTextW(handles["count"], label)
        last_visible_revision = state["revision"]
    finally:
        release_lock()


def apply_command(hwnd, command):
    name = command.get("command")
    if name == "snapshot":
        update_geometry(hwnd)
    elif name == "set-count":
        count = command.get("count")
        if not isinstance(count, int) or isinstance(count, bool) or count < 0 or count > 100:
            raise ValueError("count must be an integer in 0..100")
        acquire_lock()
        try:
            state = read_state()
            state["count"] = count
            state["revision"] += 1
            state["lastTool"] = "host.set-count"
            state["lastSource"] = None
            state["events"].append("host.set-count")
            write_state_atomic(state)
        finally:
            release_lock()
        update_label()
    else:
        raise ValueError(f"unknown command: {name}")


def wndproc(hwnd, message, wparam, lparam):
    if message == WM_COMMAND:
        control_id = wparam & 0xFFFF
        notification = (wparam >> 16) & 0xFFFF
        if control_id == PLUS_ID and notification == BN_CLICKED:
            mutate_gui("gui.increment")
            update_label()
        elif control_id == ZERO_ID and notification == BN_CLICKED:
            mutate_gui("gui.zero")
            update_label()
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
class_name = f"NativeMcpGuiSharedClass-{os.getpid()}"
wndclass = WNDCLASSW()
wndclass.style = 0
wndclass.lpfnWndProc = WNDPROC(wndproc)
wndclass.hInstance = instance
wndclass.hCursor = user32.LoadCursorW(None, wintypes.LPCWSTR(32512))
wndclass.hbrBackground = ctypes.c_void_p(6)
wndclass.lpszClassName = class_name
if not user32.RegisterClassW(ctypes.byref(wndclass)):
    raise RuntimeError(f"RegisterClassW failed: {ctypes.get_last_error()}")

font = gdi32.CreateFontW(-30, 0, 0, 0, 700, 0, 0, 0, 1, 0, 0, 5, 0, "Segoe UI")
if not font:
    raise RuntimeError("CreateFontW failed")

title = f"Native MCP GUI Shared {os.getpid()}"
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


handles["count"] = control("STATIC", "COUNT 0", 40, 50, 640, 72, COUNT_ID, SS_LEFT)
handles["plus"] = control("BUTTON", "+1", 80, 190, 220, 96, PLUS_ID, WS_TABSTOP | BS_PUSHBUTTON)
handles["zero"] = control("BUTTON", "ZERO", 420, 190, 220, 96, ZERO_ID, WS_TABSTOP | BS_PUSHBUTTON)

user32.ShowWindow(hwnd, SW_SHOW)
user32.UpdateWindow(hwnd)
user32.SetForegroundWindow(hwnd)
user32.SetFocus(handles["plus"])
update_geometry(hwnd, initialize=True)
update_label()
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
            acquire_lock()
            try:
                state = read_state()
                state["lastCommandError"] = str(error)[:300]
                write_state_atomic(state)
            finally:
                release_lock()
            try:
                COMMAND.unlink()
            except OSError:
                pass
            time.sleep(0.01)
    state = read_state()
    if state["revision"] != last_visible_revision:
        update_label()
    msg = MSG()
    while user32.PeekMessageW(ctypes.byref(msg), None, 0, 0, PM_REMOVE):
        user32.TranslateMessage(msg)
        user32.DispatchMessageW(msg)
    time.sleep(0.02)

user32.DestroyWindow(hwnd)

