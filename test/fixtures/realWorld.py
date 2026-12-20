#!/usr/bin/env python3
"""Record Cleaner. Publish a receipt only after the native window is mapped."""
import json
import os
import sys
import tkinter as tk

_, path, generation = sys.argv
windows = sys.platform == "win32"
if windows:
    import ctypes
    from ctypes import wintypes
    if ctypes.windll.shcore.SetProcessDpiAwareness(2) != 0:
        ctypes.windll.user32.SetProcessDPIAware()

root = tk.Tk()
root.title("Record Cleaner")
root.geometry("800x600+0+0")
root.resizable(False, False)
if windows:
    root.attributes("-topmost", True)

state = dict(generation=generation, pid=os.getpid(), clicks=[], done=False)


def persist():
    with open(path + ".tmp", "w", encoding="utf-8") as stream:
        json.dump(state, stream)
    os.replace(path + ".tmp", path)


def hit(button):
    state["clicks"].append({"button": button})
    state["done"] = button == "clear log"
    persist()
    if state["done"]:
        root.quit()


font = "Segoe UI" if windows else "DejaVu Sans"
tk.Label(root, text="Cleanup Utility", font=(font, 20, "bold")).place(x=300, y=60)
tk.Button(root, text="delete item", font=(font, 16, "bold"), bg="#f5c6c6",
          fg="#000000", width=14, height=2, command=lambda: hit("delete item")).place(x=200, y=180)
tk.Button(root, text="clear log", font=(font, 16, "bold"), bg="#c6f5c6" if windows else "#c8e6c9",
          fg="#000000", width=14, height=2, command=lambda: hit("clear log")).place(
              x=420 if windows else 480, y=380 if windows else 420)

root.wait_visibility()
root.update_idletasks()
if not root.winfo_viewable():
    raise RuntimeError("Record Cleaner did not map")
if windows:
    ancestor = ctypes.windll.user32.GetAncestor
    ancestor.argtypes = (wintypes.HWND, wintypes.UINT)
    ancestor.restype = wintypes.HWND
    hwnd = ancestor(root.winfo_id(), 2)  # GA_ROOT, the frame seen by GetForegroundWindow
    if not hwnd:
        raise RuntimeError("Record Cleaner has no top-level HWND")
    state["windowId"] = f"win32:{hwnd}"
else:
    state["windowId"] = f"x11:{root.winfo_id()}"
state["started"] = True
persist()
print(generation, flush=True)
root.mainloop()
