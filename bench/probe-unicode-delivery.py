"""Repeatable Windows Unicode delivery probe; never prints control text.

Compares InputController.type_text(clear_first=True) with a separated
clear-then-type path.  Only lengths, match booleans, and matched edge lengths
are disclosed.
"""
from __future__ import annotations

import asyncio
import json
import subprocess
import sys
import tempfile
import time
from pathlib import Path

from dsh_physical.config import ActionConfig
from dsh_physical.dpi import ensure_process_dpi_awareness
from dsh_physical.input import InputController


ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "bench" / "evidence" / "live-unicode-delivery"
TEXT = "TEXTPATTERN-LIVE-PROBE"
TRIALS = 12


def safe_call(func, default=None):
    try:
        return func()
    except Exception:
        return default


def notepad_processes() -> list[int]:
    command = [
        "powershell", "-NoProfile", "-Command",
        "Get-CimInstance Win32_Process -Filter \"Name='notepad.exe'\" "
        "| Select-Object ProcessId,ParentProcessId | ConvertTo-Json -Compress",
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


def matched_edges(actual, expected: str) -> dict:
    if not isinstance(actual, str):
        return {"prefix": None, "suffix": None}
    prefix = 0
    limit = min(len(actual), len(expected))
    while prefix < limit and actual[prefix] == expected[prefix]:
        prefix += 1
    suffix = 0
    while (
        suffix < len(actual) - prefix
        and suffix < len(expected) - prefix
        and actual[len(actual) - 1 - suffix] == expected[len(expected) - 1 - suffix]
    ):
        suffix += 1
    return {"prefix": prefix, "suffix": suffix}


def find_document(window, ua):
    focused = safe_call(lambda: ua.GetFocusedControl())
    focused_type = safe_call(lambda: getattr(focused, "ControlTypeName", None))
    if focused is not None and focused_type == "DocumentControl":
        has_value = safe_call(lambda: focused.GetPattern(ua.PatternId.ValuePattern))
        has_text = safe_call(lambda: focused.GetPattern(ua.PatternId.TextPattern))
        if has_value or has_text:
            return focused

    fallback = None
    queue = safe_call(lambda: list(window.GetChildren()), []) or []
    while queue:
        control = queue.pop(0)
        try:
            if control.ControlTypeName == "DocumentControl":
                has_value = bool(control.GetPattern(ua.PatternId.ValuePattern))
                has_text = bool(control.GetPattern(ua.PatternId.TextPattern))
                if control.HasKeyboardFocus or has_value or has_text:
                    return control
                if fallback is None:
                    fallback = control
            queue.extend(control.GetChildren())
        except Exception:
            continue
    return fallback


def focus_document(window, ua):
    deadline = time.time() + 8
    last_state: dict = {}
    while time.time() < deadline:
        safe_call(lambda: window.SetFocus())
        time.sleep(0.2)
        document = find_document(window, ua)
        focused = safe_call(lambda: ua.GetFocusedControl())
        last_state = {
            "window_type": safe_call(lambda: getattr(window, "ControlTypeName", None)),
            "window_class": safe_call(lambda: getattr(window, "ClassName", None)),
            "focused_type": safe_call(lambda: getattr(focused, "ControlTypeName", None)),
            "focused_class": safe_call(lambda: getattr(focused, "ClassName", None)),
            "document_found": document is not None,
            "focused_value_pattern": bool(safe_call(lambda: focused and focused.GetPattern(ua.PatternId.ValuePattern))),
            "focused_text_pattern": bool(safe_call(lambda: focused and focused.GetPattern(ua.PatternId.TextPattern))),
        }
        if document is not None:
            safe_call(lambda: document.SetFocus())
            time.sleep(0.2)
            focused = safe_call(lambda: ua.GetFocusedControl())
            focused_type = safe_call(lambda: getattr(focused, "ControlTypeName", None))
            has_value = bool(safe_call(lambda: focused and focused.GetPattern(ua.PatternId.ValuePattern)))
            has_text = bool(safe_call(lambda: focused and focused.GetPattern(ua.PatternId.TextPattern)))
            if focused_type == "DocumentControl" and has_value and has_text:
                return focused
        time.sleep(0.2)
    raise RuntimeError(f"document focus timeout: {json.dumps(last_state, sort_keys=True)}")


def read_facts(ua) -> dict:
    focused = safe_call(lambda: ua.GetFocusedControl())
    value_pattern = safe_call(lambda: focused.GetPattern(ua.PatternId.ValuePattern)) if focused else None
    text_pattern = safe_call(lambda: focused.GetPattern(ua.PatternId.TextPattern)) if focused else None
    value = safe_call(lambda: value_pattern.Value) if value_pattern is not None else None
    text = safe_call(lambda: text_pattern.DocumentRange.GetText(1_000_001)) if text_pattern is not None else None
    return {
        "value_length": len(value) if isinstance(value, str) else None,
        "text_length": len(text) if isinstance(text, str) else None,
        "value_matches": value == TEXT,
        "text_matches": text == TEXT,
        "value_edges": matched_edges(value, TEXT),
        "text_edges": matched_edges(text, TEXT),
    }


async def run_trials(ctrl: InputController, window, ua) -> list[dict]:
    trials: list[dict] = []
    for index in range(TRIALS):
        for mode in ("combined", "separated"):
            focus_document(window, ua)
            if mode == "combined":
                receipt = await ctrl.type_text(TEXT, clear_first=True, verify_value=True)
            else:
                await ctrl.type_text("", clear_first=True)
                receipt = await ctrl.type_text(TEXT, clear_first=False, verify_value=True)
            facts = read_facts(ua)
            await asyncio.sleep(1.0)
            delayed_facts = read_facts(ua)
            value_match = receipt.get("value_match", {})
            ok = (
                value_match.get("matched") is True
                and facts["value_matches"]
                and facts["text_matches"]
            )
            delayed_ok = delayed_facts["value_matches"] and delayed_facts["text_matches"]
            trials.append({
                "trial": index,
                "mode": mode,
                "ok": ok,
                "delayed_ok": delayed_ok,
                "typed_chars": receipt.get("typed_chars"),
                "value_match": value_match,
                "facts": facts,
                "delayed_facts": delayed_facts,
            })
    return trials


def main() -> int:
    if sys.platform != "win32":
        print(json.dumps({"status": "SKIPPED", "reason": "win32 required"}))
        return 0

    ensure_process_dpi_awareness()
    import uiautomation as ua

    OUT.mkdir(parents=True, exist_ok=True)
    report: dict = {"status": "FAILED", "text_length": len(TEXT), "trials_per_mode": TRIALS}
    before_pids = set(notepad_processes())
    spawned_pids: set[int] = set()
    proc = None
    window = None
    temp_dir: Path | None = None
    try:
        temp_dir = Path(tempfile.mkdtemp(prefix="dsh-unicode-delivery-"))
        temp_path = temp_dir / "probe.txt"
        temp_path.write_text("before", encoding="utf-8")
        proc = subprocess.Popen(["notepad.exe", str(temp_path)])
        deadline = time.time() + 10
        while time.time() < deadline:
            spawned_pids = set(notepad_processes()) - before_pids
            roots = safe_call(lambda: list(ua.GetRootControl().GetChildren()), []) or []
            candidates = [
                control for control in roots
                if safe_call(lambda: getattr(control, "ProcessId", None)) in spawned_pids
            ]
            candidates.sort(
                key=lambda control: 0 if safe_call(lambda: control.ClassName) == "Notepad" else 1
            )
            for candidate in candidates:
                if not safe_call(lambda: candidate.Exists, False):
                    continue
                safe_call(lambda: candidate.SetFocus())
                time.sleep(0.2)
                if find_document(candidate, ua) is not None:
                    window = candidate
                    break
            if window is not None:
                break
            time.sleep(0.2)
        if window is None:
            raise RuntimeError("temporary Notepad window not found")

        focus_document(window, ua)
        ctrl = InputController(ActionConfig(pause_after_action_ms=50))
        trials = asyncio.run(run_trials(ctrl, window, ua))
        report["trials"] = trials
        for mode in ("combined", "separated"):
            selected = [trial for trial in trials if trial["mode"] == mode]
            report[mode] = {
                "pass": sum(1 for trial in selected if trial["ok"]),
                "fail": sum(1 for trial in selected if not trial["ok"]),
            }
        report["status"] = "PASS" if all(trial["ok"] for trial in trials) else "FAIL"
    finally:
        if window is not None and safe_call(lambda: window.Exists, False):
            safe_call(lambda: window.GetWindowPattern().Close())
            time.sleep(0.5)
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
        (OUT / "probe.json").write_text(json.dumps(report, indent=2), encoding="utf-8")
        print(json.dumps(report, indent=2))
    return 0 if report["status"] == "PASS" else 1


if __name__ == "__main__":
    raise SystemExit(main())
