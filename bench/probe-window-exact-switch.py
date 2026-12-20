#!/usr/bin/env python3
"""Real local same-process, same-title exact-HWND switching probe."""
from __future__ import annotations

import asyncio
import ctypes
import json
import os
import sys
import time
import tkinter as tk
from ctypes import wintypes
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SERVICE_ROOT = ROOT / "python_service"
if str(SERVICE_ROOT) not in sys.path:
    sys.path.insert(0, str(SERVICE_ROOT))

from dsh_physical.config import WindowConfig  # noqa: E402
from dsh_physical.window import WindowManager  # noqa: E402

OUT = ROOT / "bench" / "evidence" / "window-exact-switch" / "probe.json"


def top_level_hwnd(window) -> int:
    user32 = ctypes.WinDLL("user32", use_last_error=True)
    user32.GetAncestor.argtypes = [wintypes.HWND, wintypes.UINT]
    user32.GetAncestor.restype = wintypes.HWND
    child = window.winfo_id()
    return int(user32.GetAncestor(child, 2) or child)  # GA_ROOT


async def pump_tk(root: tk.Tk, operation):
    task = asyncio.create_task(operation)
    while not task.done():
        root.update()
        await asyncio.sleep(0.01)
    return await task


async def run_probe(root: tk.Tk, second: tk.Toplevel, first_id: str, second_id: str) -> dict:
    manager = WindowManager(WindowConfig(backend="pygetwindow"))
    inventory = await manager.list_windows()
    by_id = {item["window_id"]: item for item in inventory["windows"]}
    first = by_id.get(first_id)
    selected = by_id.get(second_id)
    if first is None or selected is None:
        raise AssertionError("probe windows were not both enumerated")

    first_switch = await manager.switch_by_id(first_id)
    await asyncio.sleep(0.15)
    first_active = await manager.active_window()
    second_switch = await manager.switch_by_id(second_id)
    await asyncio.sleep(0.15)
    second_active = await manager.active_window()
    return {
        "inventory_found_both": True,
        "same_process": first.get("process_id") == os.getpid() and selected.get("process_id") == os.getpid(),
        "same_title": first.get("title") == selected.get("title"),
        "first_switch_window_id": first_switch.get("window_id"),
        "first_active_window_id": first_active.get("window_id"),
        "second_switch_window_id": second_switch.get("window_id"),
        "second_active_window_id": second_active.get("window_id"),
        "second_matched_title": second_switch.get("matched"),
    }


def main() -> int:
    started = time.perf_counter()
    root = tk.Tk()
    second = tk.Toplevel(root)
    title = f"D-G59 Exact ID Probe {os.getpid()}"
    root.title(title)
    second.title(title)
    root.geometry("360x180+80+80")
    second.geometry("360x180+520+80")
    tk.Label(root, text="first window").pack(pady=40)
    tk.Label(second, text="second window").pack(pady=40)
    root.update()
    first_id = f"win32:{top_level_hwnd(root)}"
    second_id = f"win32:{top_level_hwnd(second)}"
    error = None
    result = {}
    try:
        root.lift()
        root.focus_force()
        root.update()
        result = asyncio.run(pump_tk(root, run_probe(root, second, first_id, second_id)))
    except Exception as caught:
        error = f"{type(caught).__name__}: {caught}"
    finally:
        try:
            root.destroy()
        except Exception:
            pass

    passed = (
        error is None
        and result.get("inventory_found_both") is True
        and result.get("same_process") is True
        and result.get("same_title") is True
        and result.get("first_switch_window_id") == first_id
        and result.get("first_active_window_id") == first_id
        and result.get("second_switch_window_id") == second_id
        and result.get("second_active_window_id") == second_id
    )
    report = {
        "status": "PASS" if passed else "FAIL",
        "scope": "real local same-process same-title Windows exact-HWND switching",
        "elapsed_ms": round((time.perf_counter() - started) * 1000),
        "probe_pid": os.getpid(),
        "first_window_id": first_id,
        "second_window_id": second_id,
        "error": error,
        **result,
        "boundary": {
            "temporary_probe_windows_only": True,
            "user_windows_targeted": False,
            "windows_destroyed": True,
            "fresh_desktop_host_end_to_end_run": False,
            "cross_platform": False,
        },
    }
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(report, ensure_ascii=False))
    return 0 if passed else 1


if __name__ == "__main__":
    raise SystemExit(main())
