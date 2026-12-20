"""Repeatable Notepad overwrite-confirmation OCR probe.

Creates only a temporary text file, opens Save As against that same path, and
inspects the authentic overwrite dialog.  The persisted screenshot is cropped
to the dialog so unrelated screen contents are not retained.  OCR diagnostics
outside the dialog are reduced to counts.
"""
from __future__ import annotations

import asyncio
import io
import json
import math
import subprocess
import sys
import tempfile
import time
import unicodedata
from pathlib import Path

from dsh_physical.config import ActionConfig
from dsh_physical.dpi import ensure_process_dpi_awareness
from dsh_physical.input import InputController


ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "bench" / "evidence" / "live-confirm-button-ocr"
PROBE_TEXT = "CONFIRM-BUTTON-OCR-PROBE"


def safe_call(func, default=None):
    try:
        return func()
    except Exception:
        return default


def normalize(text: str | None) -> str:
    return unicodedata.normalize("NFKC", text or "").casefold().replace(" ", "")


def notepad_processes() -> list[int]:
    command = [
        "powershell", "-NoProfile", "-Command",
        "Get-CimInstance Win32_Process -Filter \"Name='notepad.exe'\" "
        "| Select-Object ProcessId | ConvertTo-Json -Compress",
    ]
    completed = subprocess.run(
        command, capture_output=True, text=True, encoding="utf-8",
        errors="replace", check=False,
    )
    if completed.returncode != 0 or not completed.stdout.strip():
        return []
    try:
        data = json.loads(completed.stdout.lstrip("\ufeff"))
    except json.JSONDecodeError:
        return []
    if isinstance(data, dict):
        data = [data]
    pids: list[int] = []
    for item in data:
        try:
            pids.append(int(item["ProcessId"]))
        except (KeyError, TypeError, ValueError):
            continue
    return pids


def terminate_pids(pids: set[int]) -> None:
    for pid in pids:
        subprocess.run(
            ["taskkill", "/PID", str(pid), "/F", "/T"],
            capture_output=True, check=False,
        )


def descendants(control):
    queue = list(safe_call(lambda: control.GetChildren(), []) or [])
    while queue:
        current = queue.pop(0)
        yield current
        queue.extend(safe_call(lambda current=current: current.GetChildren(), []) or [])


def find_document(window, ua):
    focused = safe_call(lambda: ua.GetFocusedControl())
    if focused is not None and safe_call(lambda: focused.ControlTypeName) == "DocumentControl":
        return focused
    for control in descendants(window):
        if safe_call(lambda control=control: control.ControlTypeName) == "DocumentControl":
            return control
    return None


def focus_document(window, ua) -> None:
    deadline = time.time() + 8
    while time.time() < deadline:
        safe_call(lambda: window.SetFocus())
        document = find_document(window, ua)
        if document is not None:
            safe_call(lambda: document.SetFocus())
            time.sleep(0.2)
            focused = safe_call(lambda: ua.GetFocusedControl())
            if safe_call(lambda: focused.ControlTypeName) == "DocumentControl":
                return
        time.sleep(0.2)
    raise RuntimeError("Notepad DocumentControl did not acquire focus")


def find_notepad_window(ua, pids: set[int], before_pids: set[int]):
    deadline = time.time() + 10
    last_candidates: list[dict] = []
    while time.time() < deadline:
        pids.update(set(notepad_processes()) - before_pids)
        roots = safe_call(lambda: list(ua.GetRootControl().GetChildren()), []) or []
        candidates = [
            control for control in roots
            if safe_call(lambda control=control: getattr(control, "ProcessId", None)) in pids
        ]
        for pid in sorted(pids):
            direct = safe_call(lambda pid=pid: ua.WindowControl(searchDepth=1, ProcessId=pid))
            if direct is not None and safe_call(lambda: direct.Exists, False):
                candidates.append(direct)
        unique = {}
        for control in candidates:
            unique[safe_call(lambda control=control: control.GetRuntimeId())] = control
        candidates = list(unique.values())
        candidates.sort(
            key=lambda control: 0 if safe_call(lambda control=control: control.ClassName) == "Notepad" else 1
        )
        last_candidates = [
            {
                "pid": safe_call(lambda control=control: getattr(control, "ProcessId", None)),
                "class": safe_call(lambda control=control: control.ClassName),
                "control_type": safe_call(lambda control=control: control.ControlTypeName),
                "has_document": find_document(control, ua) is not None,
            }
            for control in candidates
        ]
        for candidate in candidates:
            if not safe_call(lambda candidate=candidate: candidate.Exists, False):
                continue
            safe_call(lambda candidate=candidate: candidate.SetFocus())
            if find_document(candidate, ua) is not None:
                return candidate
        time.sleep(0.2)
    raise RuntimeError(f"temporary Notepad window not found: {json.dumps(last_candidates)}")


def foreground_window(ua):
    control = safe_call(lambda: ua.GetForegroundControl())
    seen = set()
    while control is not None:
        runtime_id = safe_call(lambda: control.GetRuntimeId())
        if runtime_id in seen:
            break
        seen.add(runtime_id)
        if safe_call(lambda: control.ControlTypeName) == "WindowControl":
            return control
        control = safe_call(lambda: control.GetParent())
    return None


def find_dialog(ua, yes_no: bool):
    roots = safe_call(lambda: list(ua.GetRootControl().GetChildren()), []) or []
    foreground = foreground_window(ua)
    if foreground is not None:
        roots = [foreground, *roots]
    seen_roots = set()
    for root in roots:
        runtime_id = safe_call(lambda: root.GetRuntimeId())
        if runtime_id in seen_roots:
            continue
        seen_roots.add(runtime_id)
        controls = [root, *descendants(root)]
        buttons = [
            control for control in controls
            if safe_call(lambda control=control: control.ControlTypeName) == "ButtonControl"
        ]
        names = {normalize(safe_call(lambda control=control: control.Name)) for control in buttons}
        has_yes = bool(names & {"是(y)", "是", "yes(y)", "yes"})
        has_no = bool(names & {"否(n)", "否", "no(n)", "no"})
        has_save = any(name.startswith(("保存", "save")) for name in names if name)
        has_cancel = any(name.startswith(("取消", "cancel")) for name in names if name)
        if (yes_no and has_yes and has_no) or (not yes_no and has_save and has_cancel):
            return root, buttons
    return None, []


def wait_for_dialog(ua, yes_no: bool, timeout: float = 10):
    deadline = time.time() + timeout
    while time.time() < deadline:
        dialog, buttons = find_dialog(ua, yes_no)
        if dialog is not None:
            return dialog, buttons
        time.sleep(0.1)
    raise RuntimeError("overwrite confirmation dialog not found" if yes_no else "Save As dialog not found")


def rect_facts(control, screen_size: tuple[int, int]) -> dict:
    rect = safe_call(lambda: control.BoundingRectangle)
    if rect is None:
        return {}
    width, height = screen_size
    left, top, right, bottom = (int(rect.left), int(rect.top), int(rect.right), int(rect.bottom))
    return {
        "pixel": {"x": left, "y": top, "width": max(0, right - left), "height": max(0, bottom - top)},
        "normalized": {
            "x": left / width, "y": top / height,
            "width": max(0, right - left) / width, "height": max(0, bottom - top) / height,
        },
    }


def png_bytes(image) -> bytes:
    buffer = io.BytesIO()
    image.save(buffer, format="PNG")
    return buffer.getvalue()


def element_facts(element) -> dict:
    return {
        "text": element.name,
        "score": element.score,
        "rect": element.rect,
    }


def ocr_dialog_words(backend, image, dialog_rect: dict, uia_buttons: list[dict]) -> dict:
    width, height = image.size
    raw = png_bytes(image)
    elements, fault = asyncio.run(backend.extract(raw, None, image.size))
    dx, dy = dialog_rect["x"], dialog_rect["y"]
    dw, dh = dialog_rect["width"], dialog_rect["height"]
    dialog_elements = [
        element for element in elements
        if dx <= element.rect["x"] + element.rect["width"] / 2 <= dx + dw
        and dy <= element.rect["y"] + element.rect["height"] / 2 <= dy + dh
    ]
    return {
        "full_word_count": len(elements),
        "full_fault": fault,
        "dialog_words": [element_facts(element) for element in dialog_elements],
        "uia_buttons": uia_buttons,
    }


def ocr_crop_words(backend, crop, crop_rect: dict, screen_size: tuple[int, int]) -> dict:
    region = {
        "x": crop_rect["x"] / screen_size[0],
        "y": crop_rect["y"] / screen_size[1],
        "width": crop_rect["width"] / screen_size[0],
        "height": crop_rect["height"] / screen_size[1],
    }
    elements, fault = asyncio.run(backend.extract(png_bytes(crop), region, screen_size))
    return {
        "word_count": len(elements),
        "fault": fault,
        "words": [element_facts(element) for element in elements],
    }


def ocr_tiled_dialog_words(backend, image, dialog_rect: dict) -> dict:
    width, height = image.size
    grid = 3
    overlap = 0.08
    dx, dy = dialog_rect["x"], dialog_rect["y"]
    dw, dh = dialog_rect["width"], dialog_rect["height"]
    tiles = []
    dialog_words = []
    for row in range(grid):
        for col in range(grid):
            x0 = max(0, col / grid - (overlap if col > 0 else 0))
            y0 = max(0, row / grid - (overlap if row > 0 else 0))
            x1 = min(1, (col + 1) / grid + (overlap if col + 1 < grid else 0))
            y1 = min(1, (row + 1) / grid + (overlap if row + 1 < grid else 0))
            left, top = math.floor(x0 * width), math.floor(y0 * height)
            tile_width = max(1, min(width - left, math.ceil(x1 * width) - left))
            tile_height = max(1, min(height - top, math.ceil(y1 * height) - top))
            tile = image.crop((left, top, left + tile_width, top + tile_height))
            region = {
                "x": left / width, "y": top / height,
                "width": tile_width / width, "height": tile_height / height,
            }
            elements, fault = asyncio.run(backend.extract(png_bytes(tile), region, image.size))
            selected = [
                element for element in elements
                if dx <= element.rect["x"] + element.rect["width"] / 2 <= dx + dw
                and dy <= element.rect["y"] + element.rect["height"] / 2 <= dy + dh
            ]
            dialog_words.extend(element_facts(element) for element in selected)
            tiles.append({
                "row": row,
                "col": col,
                "pixel": {"x": left, "y": top, "width": tile_width, "height": tile_height},
                "word_count": len(elements),
                "fault": fault,
                "dialog_words": [element_facts(element) for element in selected],
            })
    return {"tiles": tiles, "dialog_words": dialog_words}


def ocr_l1_window_rois(backend, image, l1_elements, dialog_rect: dict) -> dict:
    width, height = image.size
    candidates = []
    for element in l1_elements:
        if element.role not in {"window", "dialog"}:
            continue
        rect = element.rect
        area = rect["width"] * rect["height"]
        if 0.0005 <= area <= 0.5:
            candidates.append({"rect": rect, "area": area})
    unique = {}
    for candidate in candidates:
        rect = candidate["rect"]
        key = (rect["x"], rect["y"], rect["width"], rect["height"])
        unique[key] = candidate
    candidates = sorted(unique.values(), key=lambda candidate: candidate["area"])[:3]
    dx, dy = dialog_rect["x"], dialog_rect["y"]
    dw, dh = dialog_rect["width"], dialog_rect["height"]
    roi_facts = []
    dialog_words = []
    for candidate in candidates:
        rect = candidate["rect"]
        left = max(0, math.floor(rect["x"] * width) - 32)
        top = max(0, math.floor(rect["y"] * height) - 32)
        right = min(width, math.ceil((rect["x"] + rect["width"]) * width) + 32)
        bottom = min(height, math.ceil((rect["y"] + rect["height"]) * height) + 32)
        tile_width = max(1, min(width - left, right - left))
        tile_height = max(1, min(height - top, bottom - top))
        tile = image.crop((left, top, left + tile_width, top + tile_height))
        region = {
            "x": left / width, "y": top / height,
            "width": tile_width / width, "height": tile_height / height,
        }
        elements, fault = asyncio.run(backend.extract(png_bytes(tile), region, image.size))
        selected = [
            element for element in elements
            if dx <= element.rect["x"] + element.rect["width"] / 2 <= dx + dw
            and dy <= element.rect["y"] + element.rect["height"] / 2 <= dy + dh
        ]
        facts = [element_facts(element) for element in selected]
        dialog_words.extend(facts)
        roi_facts.append({
            "rect": rect,
            "area": candidate["area"],
            "pixel": {"x": left, "y": top, "width": tile_width, "height": tile_height},
            "word_count": len(elements),
            "fault": fault,
            "dialog_words": facts,
        })
    return {"candidates": roi_facts, "dialog_words": dialog_words}


def normalized_words_present(words: list[dict], keyword: str) -> bool:
    needle = normalize(keyword)
    return any(needle in normalize(word.get("text")) for word in words)


async def click_control(ctrl: InputController, control, screen_size: tuple[int, int]) -> None:
    facts = rect_facts(control, screen_size)
    rect = facts.get("normalized")
    if not rect or rect["width"] <= 0 or rect["height"] <= 0:
        raise RuntimeError("dialog button has no usable bounding rectangle")
    await ctrl.click(rect["x"] + rect["width"] / 2, rect["y"] + rect["height"] / 2)


def main() -> int:
    if sys.platform != "win32":
        print(json.dumps({"status": "SKIPPED", "reason": "win32 required"}))
        return 0

    ensure_process_dpi_awareness()
    import uiautomation as ua
    from PIL import ImageGrab
    from dsh_physical.ui_tree import L1TreeBackend, L2OCRBackend

    OUT.mkdir(parents=True, exist_ok=True)
    report: dict = {"status": "FAILED", "probe_text_length": len(PROBE_TEXT)}
    before_pids = set(notepad_processes())
    spawned_pids: set[int] = set()
    proc = None
    window = None
    temp_dir: Path | None = None
    try:
        temp_dir = Path(tempfile.mkdtemp(prefix="dsh-confirm-button-"))
        temp_path = temp_dir / "probe.txt"
        temp_path.write_text("before", encoding="utf-8")
        proc = subprocess.Popen(["notepad.exe", str(temp_path)])
        spawned_pids = set(notepad_processes()) - before_pids
        window = find_notepad_window(ua, spawned_pids, before_pids)
        focus_document(window, ua)

        ctrl = InputController(ActionConfig(pause_after_action_ms=100))
        asyncio.run(ctrl.type_text(PROBE_TEXT, clear_first=True))
        asyncio.run(ctrl.press_hotkey(["ctrl", "shift", "s"]))
        save_dialog, save_buttons = wait_for_dialog(ua, yes_no=False)
        size = tuple(int(value) for value in asyncio.run(ctrl.get_screen_size()))
        safe_call(lambda: save_dialog.SetFocus())
        report["save_dialog"] = {
            "name": safe_call(lambda: save_dialog.Name),
            "class": safe_call(lambda: save_dialog.ClassName),
            "buttons": [
                {
                    "name": safe_call(lambda button=button: button.Name),
                    "enabled": bool(safe_call(lambda button=button: button.IsEnabled, False)),
                    **rect_facts(button, size),
                }
                for button in save_buttons
                if normalize(safe_call(lambda button=button: button.Name)).startswith(("保存", "取消", "save", "cancel"))
            ],
        }
        save_button = next(
            (
                button for button in save_buttons
                if normalize(safe_call(lambda button=button: button.Name)).startswith(("保存", "save"))
            ),
            None,
        )
        if save_button is None:
            raise RuntimeError("Save As save button not found")
        asyncio.run(click_control(ctrl, save_button, size))

        confirm_dialog, confirm_buttons = wait_for_dialog(ua, yes_no=True)
        safe_call(lambda: confirm_dialog.SetFocus())
        time.sleep(0.3)
        image = ImageGrab.grab(all_screens=True)
        image_size = image.size
        dialog_facts = rect_facts(confirm_dialog, image_size)
        pixel = dialog_facts.get("pixel")
        if not pixel or pixel["width"] <= 0 or pixel["height"] <= 0:
            raise RuntimeError("overwrite confirmation dialog has no usable bounding rectangle")
        margin = 32
        crop_rect = {
            "x": max(0, pixel["x"] - margin),
            "y": max(0, pixel["y"] - margin),
            "width": min(image_size[0], pixel["x"] + pixel["width"] + margin) - max(0, pixel["x"] - margin),
            "height": min(image_size[1], pixel["y"] + pixel["height"] + margin) - max(0, pixel["y"] - margin),
        }
        crop = image.crop((
            crop_rect["x"], crop_rect["y"],
            crop_rect["x"] + crop_rect["width"], crop_rect["y"] + crop_rect["height"],
        ))
        crop.save(OUT / "confirm-dialog.png")

        l1_elements, l1_fault = asyncio.run(L1TreeBackend("uiautomation").extract(None, image_size))
        l1_windows = []
        for element in l1_elements:
            if element.role not in {"window", "pane", "dialog"}:
                continue
            rect = element.rect
            center_x = rect["x"] + rect["width"] / 2
            center_y = rect["y"] + rect["height"] / 2
            l1_windows.append({
                "role": element.role,
                "rect": rect,
                "area": rect["width"] * rect["height"],
                "center_in_dialog": (
                    pixel["x"] / image_size[0] <= center_x <= (pixel["x"] + pixel["width"]) / image_size[0]
                    and pixel["y"] / image_size[1] <= center_y <= (pixel["y"] + pixel["height"]) / image_size[1]
                ),
            })

        button_facts = []
        for button in confirm_buttons:
            name = safe_call(lambda button=button: button.Name)
            button_facts.append({
                "name": name,
                "enabled": bool(safe_call(lambda button=button: button.IsEnabled, False)),
                **rect_facts(button, image_size),
            })
        backend = L2OCRBackend("rapidocr", ["auto"])
        full_ocr = ocr_dialog_words(backend, image, pixel, button_facts)
        crop_ocr = ocr_crop_words(backend, crop, crop_rect, image_size)
        tiled_ocr = ocr_tiled_dialog_words(backend, image, pixel)
        roi_ocr = ocr_l1_window_rois(backend, image, l1_elements, dialog_facts["normalized"])
        targets = ["是(Y)", "覆盖"]
        dialog_control_names = [
            safe_call(lambda control=control: control.Name)
            for control in [confirm_dialog, *descendants(confirm_dialog)]
        ]
        uia_targets = {
            target: any(normalize(target) in normalize(name) for name in dialog_control_names)
            for target in targets
        }
        full_targets = {
            target: normalized_words_present(full_ocr["dialog_words"], target)
            for target in targets
        }
        crop_targets = {
            target: normalized_words_present(crop_ocr["words"], target)
            for target in targets
        }
        tiled_targets = {
            target: normalized_words_present(tiled_ocr["dialog_words"], target)
            for target in targets
        }
        roi_targets = {
            target: normalized_words_present(roi_ocr["dialog_words"], target)
            for target in targets
        }
        report.update({
            "status": "CAPTURED",
            "screen_size": {"width": image_size[0], "height": image_size[1]},
            "dialog": dialog_facts,
            "l1": {
                "fault": l1_fault,
                "element_count": len(l1_elements),
                "windows": l1_windows,
            },
            "crop": crop_ocr,
            "tiled": tiled_ocr,
            "roi": roi_ocr,
            "full_ocr_word_count": full_ocr["full_word_count"],
            "full_ocr_fault": full_ocr["full_fault"],
            "full_ocr_dialog_words": full_ocr["dialog_words"],
            "uia_targets": uia_targets,
            "full_ocr_targets": full_targets,
            "crop_ocr_targets": crop_targets,
            "tiled_ocr_targets": tiled_targets,
            "roi_ocr_targets": roi_targets,
            "literal_query_boundary": {
                "覆盖": "absent_from_visible_dialog_text" if not uia_targets["覆盖"] else "present",
            },
        })
        (OUT / "ocr-dialog-words.json").write_text(
            json.dumps(crop_ocr["words"], ensure_ascii=False, indent=2), encoding="utf-8",
        )
        visible_target = "是(Y)"
        if uia_targets[visible_target]:
            report["status"] = "PASS" if roi_targets[visible_target] else "REPRODUCED"
            if report["status"] == "REPRODUCED":
                report["reason"] = "full-screen, tiled, and L1 window ROI OCR missed the visible confirmation button"
        else:
            report["status"] = "FAILED"
            report["reason"] = "expected overwrite confirmation button was not observed via UIA"

        no_button = next(
            (
                button for button in confirm_buttons
                if normalize(safe_call(lambda button=button: button.Name)) in {"否(n)", "否", "no(n)", "no"}
            ),
            None,
        )
        if no_button is not None:
            asyncio.run(click_control(ctrl, no_button, size))
    finally:
        terminate_pids(spawned_pids)
        if proc is not None and proc.poll() is None:
            proc.terminate()
            try:
                proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait(timeout=5)
        if temp_dir is not None:
            for child in temp_dir.iterdir():
                child.unlink(missing_ok=True)
            temp_dir.rmdir()
        residual = sorted(set(notepad_processes()) & spawned_pids)
        report["cleanup"] = {
            "terminated_pids": sorted(spawned_pids),
            "residual_pids": residual,
            "temp_dir_removed": temp_dir is None or not temp_dir.exists(),
        }
        (OUT / "probe.json").write_text(json.dumps(report, indent=2, ensure_ascii=False), encoding="utf-8")
        print(json.dumps(report, indent=2, ensure_ascii=False))
    return 0 if report["status"] in {"PASS", "REPRODUCED"} else 1


if __name__ == "__main__":
    raise SystemExit(main())
