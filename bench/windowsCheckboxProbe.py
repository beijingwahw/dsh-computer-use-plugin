"""Non-activating Windows checkbox and radio fixture. Only reads a window this process creates."""
from ctypes import WinDLL, c_int, c_ssize_t, c_void_p, byref, wintypes as w
import json
from pathlib import Path
import sys
from threading import Event, Thread
import time

sys.path.insert(0, str(Path.cwd() / "python_service"))
from dsh_physical import ui_tree

user = WinDLL("user32", use_last_error=True)
user.CreateWindowExW.argtypes = [w.DWORD, w.LPCWSTR, w.LPCWSTR, w.DWORD, c_int, c_int, c_int, c_int,
                                 w.HWND, w.HMENU, w.HINSTANCE, c_void_p]
user.CreateWindowExW.restype = w.HWND
user.SendMessageW.argtypes = [w.HWND, w.UINT, w.WPARAM, w.LPARAM]
user.SendMessageW.restype = c_ssize_t
user.DestroyWindow.argtypes = [w.HWND]
user.ShowWindow.argtypes = [w.HWND, c_int]
user.UpdateWindow.argtypes = [w.HWND]
user.GetForegroundWindow.restype = w.HWND
user.PeekMessageW.argtypes = [c_void_p, w.HWND, w.UINT, w.UINT, w.UINT]
user.DispatchMessageW.argtypes = [c_void_p]
user.DispatchMessageW.restype = c_ssize_t
user.SetProcessDPIAware()
screen = (user.GetSystemMetrics(0), user.GetSystemMetrics(1))
stop = Event()
ready = Event()
fixture = {}


def create():
    # WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW, SW_SHOWNOACTIVATE. No hooks or mouse input.
    hwnd = user.CreateWindowExW(0x08000080, "#32770", "DSH checkbox test", 0x80c80000,
                                50, 50, 280, 315, None, None, None, None)
    if not hwnd:
        return
    try:
        choices = [("Off", 0), ("On", 1), ("Mixed", 2), ("Disabled", 1), ("First", 0), ("Second", 1)]
        for i, (name, value) in enumerate(choices):
            style = (0x50010009 if i >= 4 else 0x50010006) | (0x08000000 if i == 3 else 0)
            if i == 4:
                style |= 0x00020000  # WS_GROUP
            child = user.CreateWindowExW(0, "BUTTON", name, style, 16, 10 + 38*i, 210, 30,
                                         hwnd, 100+i, None, None)
            if not child:
                raise RuntimeError("Checkbox creation failed")
            user.SendMessageW(child, 0x00F1, value, 0)  # BM_SETCHECK on this fixture's own child
            if user.SendMessageW(child, 0x00F0, 0, 0) != value:
                raise RuntimeError("BM_GETCHECK did not confirm fixture state")
        user.ShowWindow(hwnd, 4)
        user.UpdateWindow(hwnd)
        fixture["hwnd"] = hwnd
        ready.set()
        msg = w.MSG()
        deadline = time.monotonic() + 25
        while not stop.is_set() and time.monotonic() < deadline:
            while user.PeekMessageW(byref(msg), hwnd, 0, 0, 1):
                user.TranslateMessage(byref(msg))
                user.DispatchMessageW(byref(msg))
            stop.wait(.005)
    finally:
        user.DestroyWindow(hwnd)


def main():
    worker = Thread(target=create, daemon=True)
    worker.start()
    records = {}
    try:
        if not ready.wait(6):
            raise RuntimeError("Missing isolated window")
        hwnd = fixture["hwnd"]
        for name, read in [("comtypes", ui_tree._uia_comtypes_snapshot),
                           ("uiautomation", ui_tree._uia_uiautomation_snapshot)]:
            if user.GetForegroundWindow() == hwnd:
                raise RuntimeError("Test window unexpectedly activated")
            data, _ = read(screen, window_hwnd=hwnd)
            states = {r["name"]: ui_tree._ui_element_from_raw(r).to_dict()["state"]
                      for r in data if r.get("role") == "checkbox"}
            radios = {r["name"]: ui_tree._ui_element_from_raw(r).to_dict().get("selected")
                      for r in data if r.get("role") == "radiobutton"}
            records[name] = {"states": states, "radios": radios, "window": any(r["role"] == "window" for r in data)}
    finally:
        stop.set()
        worker.join(timeout=3)
    print(json.dumps(records))
    if worker.is_alive() or not all(v["window"] and v["states"] == {
        "Off": "unchecked", "On": "checked", "Mixed": "enabled", "Disabled": "disabled"
    } and v["radios"] == {"First": False, "Second": True} for v in records.values()):
        raise RuntimeError("Provider did not expose expected native selection states")


if __name__ == "__main__":
    main()
