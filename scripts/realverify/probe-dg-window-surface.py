"""ΤΕΛ-9a residual probe · D-G59: real Windows window → surface → capture E2E.

Opens one uniquely named temporary Notepad window, resolves its exact HWND,
rect and host surface through production WindowManager/list_displays, captures
that same surface through production ScreenCapture, and closes only the exact
probe HWND. No other Notepad process is killed.
"""
from __future__ import annotations

import asyncio
import base64
import hashlib
import io
import os
import shutil
import subprocess
import sys
import tempfile
import time
import uuid
from pathlib import Path

from probe_common import HERE, ensure_dsh_physical_on_path, force_absent, run_probe

PROBE = "scripts/realverify/probe-dg-window-surface.py"
EVIDENCE_PNG = HERE / "evidence-dg-window-surface.png"


def _absent(reason: str, evidence: dict | None = None):
    return "absent", f"设备缺席——{reason}", evidence or {}


def _close_exact_hwnd(hwnd: int) -> None:
    try:
        import ctypes
        from ctypes import wintypes

        user32 = ctypes.WinDLL("user32", use_last_error=True)
        user32.PostMessageW.argtypes = [wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM]
        user32.PostMessageW.restype = wintypes.BOOL
        user32.PostMessageW(hwnd, 0x0010, 0, 0)  # WM_CLOSE
    except Exception:
        pass


def _find_probe_window(windows: list[dict], token: str) -> dict | None:
    matches = [item for item in windows if token.lower() in (item.get("title") or "").lower()]
    return matches[0] if len(matches) == 1 else None


async def _run() -> tuple[str, str, dict]:
    ensure_dsh_physical_on_path()
    from dsh_physical.config import ScreenshotConfig, WindowConfig
    from dsh_physical.dpi import pixel_domain_report
    from dsh_physical.screen import ScreenCapture, list_displays
    from dsh_physical.window import WindowManager

    notepad = shutil.which("notepad.exe") or shutil.which("notepad")
    if not notepad:
        return _absent("Notepad 可执行缺席")

    token = f"DSHSurface{uuid.uuid4().hex[:12]}"
    evidence: dict = {"token": token, "notepad": notepad}
    proc: subprocess.Popen | None = None
    hwnd: int | None = None
    with tempfile.TemporaryDirectory(prefix="dsh-window-surface-") as tmp:
        note = Path(tmp) / f"{token}.txt"
        note.write_text("Runtime Surface Director real Windows probe\n", encoding="utf-8")
        try:
            proc = subprocess.Popen([notepad, str(note)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            mgr = WindowManager(WindowConfig(backend="pygetwindow"))
            deadline = time.monotonic() + 12
            target: dict | None = None
            while time.monotonic() < deadline:
                inventory = await mgr.list_windows()
                target = _find_probe_window(inventory.get("windows", []), token)
                if target is not None:
                    break
                if proc.poll() is not None:
                    break
                await asyncio.sleep(0.1)
            if target is None:
                return _absent("Notepad  launched but no unique probe window appeared", evidence)

            window_id = target["window_id"]
            hwnd = int(window_id.removeprefix("win32:"))
            evidence["window_id"] = window_id
            evidence["inventory_rect"] = target.get("rect")
            evidence["inventory_surface"] = target.get("surface")
            await mgr.switch_by_id(window_id)
            active = await mgr.active_window()
            if active.get("window_id") != window_id:
                return "fail", "active window identity differs from the exact probe window", evidence
            rect = active.get("rect")
            surface = active.get("surface")
            if not isinstance(rect, dict) or not isinstance(surface, str):
                return "fail", "production active_window omitted rect/surface on Windows", evidence
            evidence["active_rect"] = rect
            evidence["surface"] = surface

            displays = await list_displays(None)
            if not surface.startswith("host:"):
                return "fail", "probe surface is not canonical host:<i>", evidence
            index = int(surface.removeprefix("host:"))
            if index < 0 or index >= len(displays):
                return "fail", "probe surface index is outside /displays", evidence
            display = displays[index]
            evidence["display"] = display
            cx = rect["x"] + rect["width"] / 2
            cy = rect["y"] + rect["height"] / 2
            if not (display["x"] <= cx <= display["x"] + display["width"]
                    and display["y"] <= cy <= display["y"] + display["height"]):
                return "fail", "window center is outside the declared surface display", evidence
            overlap_w = max(0, min(rect["x"] + rect["width"], display["x"] + display["width"])
                            - max(rect["x"], display["x"]))
            overlap_h = max(0, min(rect["y"] + rect["height"], display["y"] + display["height"])
                            - max(rect["y"], display["y"]))
            if overlap_w <= 0 or overlap_h <= 0:
                return "fail", "window and surface display have no positive-area intersection", evidence
            evidence["intersection"] = {"width": overlap_w, "height": overlap_h}
            evidence["pixel_domain"] = pixel_domain_report().get("pixel_domain")
            if evidence["pixel_domain"] != "physical":
                return "fail", "Windows probe did not achieve physical pixel domain", evidence

            screen = ScreenCapture(ScreenshotConfig(transport="base64"))
            handle, extras = await screen.capture(format="png", surface=surface)
            if handle is None or not handle.base64_data:
                return "fail", "same-surface production capture returned no PNG bytes", evidence
            png = base64.b64decode(handle.base64_data)
            from PIL import Image

            with Image.open(io.BytesIO(png)) as image:
                size = list(image.size)
            if size != [display["width"], display["height"]]:
                return "fail", f"capture size {size} differs from display {display['width']}×{display['height']}", evidence
            EVIDENCE_PNG.write_bytes(png)
            evidence["capture"] = {
                "size": size,
                "sha256": hashlib.sha256(png).hexdigest(),
                "evidence_png": EVIDENCE_PNG.name,
                "surface_echo": extras.get("surface"),
                "note": extras.get("note"),
            }
            if extras.get("surface") not in (None, surface):
                return "fail", "capture surface echo differs from requested surface", evidence
            return "pass", "真实 Windows 窗口→surface→同源截图的完整链路成立", evidence
        finally:
            if hwnd is not None:
                _close_exact_hwnd(hwnd)
            if proc is not None and proc.poll() is None:
                try:
                    proc.terminate()
                    proc.wait(timeout=3)
                except Exception:
                    try:
                        proc.kill()
                    except Exception:
                        pass


def main():
    if force_absent():
        return _absent("force-absent（离线测试强制缺席路径）", {"forced": True})
    if sys.platform != "win32":
        return _absent(f"非 Windows 平台（{sys.platform}）——本探针只证明 Win32 窗口/显示器映射")
    return asyncio.run(_run())


if __name__ == "__main__":
    sys.exit(run_probe("D-G59", PROBE, main))
