"""Temporary native Win32 three-stage wizard for long-horizon autonomy A/B.

The fixture owns standard STATIC/EDIT/BUTTON controls, persists independent
Win32 state, and writes a host-verifiable result file only when SAVE REPORT is
activated. It never scripts agent input or reads benchmark ground truth.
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
user32.GetWindowTextLengthW.argtypes = [wintypes.HWND]
user32.GetWindowTextLengthW.restype = ctypes.c_int
user32.GetWindowTextW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
user32.GetWindowTextW.restype = ctypes.c_int
user32.SetFocus.argtypes = [wintypes.HWND]
user32.SetFocus.restype = wintypes.HWND
user32.HideCaret.argtypes = [wintypes.HWND]
user32.HideCaret.restype = wintypes.BOOL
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
SW_HIDE = 0
STAGE_LABEL_ID = 5001
NAME_LABEL_ID = 5002
NAME_EDIT_ID = 5003
AMOUNT_LABEL_ID = 5004
AMOUNT_EDIT_ID = 5005
SUMMARY_ID = 5006
NEXT_ID = 5007
BACK_ID = 5008
SAVE_ID = 5009

state = {
    "command_seq": 0,
    "stage": 1,
    "name": "",
    "amount": "",
    "saved": False,
    "events": [],
    "last_command_error": None,
    "window_rect": None,
}
handles = {}


def persist():
    tmp = STATE.with_suffix(".tmp")
    tmp.write_text(json.dumps(state), encoding="utf-8")
    os.replace(tmp, STATE)


def window_text(hwnd):
    length = user32.GetWindowTextLengthW(hwnd)
    buffer = ctypes.create_unicode_buffer(length + 1)
    user32.GetWindowTextW(hwnd, buffer, len(buffer))
    return buffer.value


def window_rect(hwnd):
    rect = RECT()
    if not user32.GetWindowRect(hwnd, ctypes.byref(rect)):
        raise RuntimeError(f"GetWindowRect failed: {ctypes.get_last_error()}")
    return {"x": rect.left, "y": rect.top, "width": rect.right - rect.left, "height": rect.bottom - rect.top}


def refresh_geometry(hwnd):
    state["window_rect"] = window_rect(hwnd)
    state["control_rects"] = {name: window_rect(handle) for name, handle in handles.items()}


def update_ui():
    stage = state["stage"]
    user32.SetWindowTextW(handles["stage_label"], [
        "STAGE 1: ENTER NAME",
        "STAGE 2: ENTER AMOUNT",
        "STAGE 3: REVIEW AND SAVE",
    ][stage - 1])
    user32.ShowWindow(handles["name_label"], SW_SHOW if stage == 1 else SW_HIDE)
    user32.ShowWindow(handles["name_edit"], SW_SHOW if stage == 1 else SW_HIDE)
    user32.ShowWindow(handles["amount_label"], SW_SHOW if stage == 2 else SW_HIDE)
    user32.ShowWindow(handles["amount_edit"], SW_SHOW if stage == 2 else SW_HIDE)
    user32.ShowWindow(handles["summary"], SW_SHOW if stage == 3 else SW_HIDE)
    user32.SetWindowTextW(handles["next"], "NEXT NAME" if stage == 1 else "NEXT AMOUNT")
    user32.ShowWindow(handles["next"], SW_SHOW if stage < 3 else SW_HIDE)
    user32.ShowWindow(handles["back"], SW_SHOW if stage > 1 else SW_HIDE)
    user32.ShowWindow(handles["save"], SW_SHOW if stage == 3 else SW_HIDE)
    user32.SetWindowTextW(handles["summary"], f"NAME={state['name']}\nAMOUNT={state['amount']}")
    if stage == 1:
        user32.SetFocus(handles["name_edit"])
        user32.HideCaret(handles["name_edit"])
    elif stage == 2:
        user32.SetFocus(handles["amount_edit"])
        user32.HideCaret(handles["amount_edit"])
    else:
        user32.SetFocus(handles["save"])
    user32.UpdateWindow(handles["stage_label"])


def save_result():
    payload = {"name": state["name"], "amount": state["amount"], "saved": True}
    tmp = RESULT.with_suffix(".tmp")
    tmp.write_bytes((json.dumps(payload, ensure_ascii=False, indent=2) + "\n").encode("utf-8"))
    os.replace(tmp, RESULT)
    state["saved"] = True
    state["events"].append("save")
    persist()


def reset_fixture():
    if RESULT.exists():
        RESULT.unlink()
    state["stage"] = 1
    state["name"] = ""
    state["amount"] = ""
    state["saved"] = False
    state["events"] = []
    state["last_command_error"] = None
    user32.SetWindowTextW(handles["name_edit"], "")
    user32.SetWindowTextW(handles["amount_edit"], "")
    update_ui()
    persist()


def apply_command(hwnd, command):
    name = command.get("command")
    if name == "reset":
        reset_fixture()
    elif name == "snapshot":
        refresh_geometry(hwnd)
        persist()
    else:
        raise ValueError(f"unknown command: {name}")
    state["command_seq"] = int(command.get("seq", state["command_seq"] + 1))
    refresh_geometry(hwnd)
    persist()


def wndproc(hwnd, message, wparam, lparam):
    if message == WM_COMMAND:
        control_id = wparam & 0xFFFF
        notification = (wparam >> 16) & 0xFFFF
        if control_id == NAME_EDIT_ID and notification == EN_CHANGE and state["stage"] == 1:
            state["name"] = window_text(handles["name_edit"])
            state["events"].append("name:key")
            persist()
            user32.HideCaret(handles["name_edit"])
        elif control_id == AMOUNT_EDIT_ID and notification == EN_CHANGE and state["stage"] == 2:
            state["amount"] = window_text(handles["amount_edit"])
            state["events"].append("amount:key")
            persist()
            user32.HideCaret(handles["amount_edit"])
        elif control_id == NEXT_ID and notification == BN_CLICKED:
            if state["stage"] == 1:
                state["name"] = window_text(handles["name_edit"])
                state["stage"] = 2
                state["events"].append("next:name")
            elif state["stage"] == 2:
                state["amount"] = window_text(handles["amount_edit"])
                state["stage"] = 3
                state["events"].append("next:amount")
            update_ui()
            persist()
        elif control_id == BACK_ID and notification == BN_CLICKED:
            state["stage"] = max(1, state["stage"] - 1)
            state["events"].append("back")
            update_ui()
            persist()
        elif control_id == SAVE_ID and notification == BN_CLICKED and state["stage"] == 3:
            save_result()
            update_ui()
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
class_name = f"NativeLongHorizonWizardClass-{os.getpid()}"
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

title = "Native Long Horizon Wizard"
hwnd = user32.CreateWindowExW(
    0, class_name, title, WS_OVERLAPPEDWINDOW | WS_VISIBLE,
    80, 80, 760, 560, None, None, instance, None,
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


handles["stage_label"] = control("STATIC", "", 40, 30, 680, 40, STAGE_LABEL_ID)
handles["name_label"] = control("STATIC", "NAME", 40, 100, 680, 32, NAME_LABEL_ID)
handles["name_edit"] = control("EDIT", "", 40, 140, 680, 46, NAME_EDIT_ID, WS_TABSTOP | ES_AUTOHSCROLL)
handles["amount_label"] = control("STATIC", "AMOUNT", 40, 210, 680, 32, AMOUNT_LABEL_ID)
handles["amount_edit"] = control("EDIT", "", 40, 250, 680, 46, AMOUNT_EDIT_ID, WS_TABSTOP | ES_AUTOHSCROLL)
handles["summary"] = control("STATIC", "", 40, 330, 680, 80, SUMMARY_ID)
handles["next"] = control("BUTTON", "NEXT STEP", 40, 440, 200, 56, NEXT_ID, WS_TABSTOP | BS_PUSHBUTTON)
handles["back"] = control("BUTTON", "BACK", 270, 440, 200, 56, BACK_ID, WS_TABSTOP | BS_PUSHBUTTON)
handles["save"] = control("BUTTON", "SAVE REPORT", 500, 440, 220, 56, SAVE_ID, WS_TABSTOP | BS_PUSHBUTTON)

user32.ShowWindow(hwnd, SW_SHOW)
user32.UpdateWindow(hwnd)
user32.SetForegroundWindow(hwnd)
update_ui()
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
            state["last_command_error"] = str(error)
            persist()
            try:
                COMMAND.unlink()
            except OSError:
                pass
            time.sleep(0.01)
    msg = MSG()
    while user32.PeekMessageW(ctypes.byref(msg), None, 0, 0, PM_REMOVE):
        user32.TranslateMessage(ctypes.byref(msg))
        user32.DispatchMessageW(ctypes.byref(msg))
    time.sleep(0.01)

user32.DestroyWindow(hwnd)
