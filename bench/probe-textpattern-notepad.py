"""本地验证 UIA 双模式仲裁：临时 Notepad 文档，零保存、零文本回显。

运行：
  PYTHONPATH=python_service python_service/.venv/Scripts/python.exe bench/probe-textpattern-notepad.py

探针只披露 available/source/control_type/匹配布尔/长度；绝不输出控件值。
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
from dsh_physical.focus_rect import capture_focused_value
from dsh_physical.input import InputController


ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "bench" / "evidence" / "live-textpattern-notepad"
PROBE_TEXT = "TEXTPATTERN-LIVE-PROBE"


def safe_call(func, default=None):
    try:
        return func()
    except Exception:
        return default


def notepad_processes() -> list[tuple[int, int]]:
    command = [
        "powershell",
        "-NoProfile",
        "-Command",
        "Get-CimInstance Win32_Process -Filter \"Name='notepad.exe'\" "
        "| Select-Object ProcessId,ParentProcessId | ConvertTo-Json -Compress",
    ]
    completed = subprocess.run(
        command,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        check=False,
    )
    if completed.returncode != 0 or not completed.stdout.strip():
        return []
    try:
        data = json.loads(completed.stdout.lstrip("\ufeff"))
    except json.JSONDecodeError:
        return []
    if isinstance(data, dict):
        data = [data]
    processes: list[tuple[int, int]] = []
    for item in data:
        try:
            processes.append((int(item["ProcessId"]), int(item["ParentProcessId"])))
        except (KeyError, TypeError, ValueError):
            continue
    return processes


def terminate_notepad_pids(pids: set[int]) -> None:
    for pid in pids:
        subprocess.run(
            ["taskkill", "/PID", str(pid), "/F", "/T"],
            capture_output=True,
            check=False,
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


def sanitized_snapshot(snapshot) -> dict:
    return {
        "available": bool(snapshot.available),
        "source": snapshot.source,
        "control_type": snapshot.control_type,
        "reason": snapshot.reason,
        "value_length": len(snapshot.value) if isinstance(snapshot.value, str) else None,
        "text_available": isinstance(snapshot.text_value, str),
        "text_length": len(snapshot.text_value) if isinstance(snapshot.text_value, str) else None,
    }


def find_document_control(window, ua):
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


def click_dont_save(pid: int, ua) -> bool:
    roots = [c for c in ua.GetRootControl().GetChildren() if getattr(c, "ProcessId", None) == pid]
    for root in roots:
        queue = list(root.GetChildren())
        while queue:
            control = queue.pop(0)
            try:
                name = (control.Name or "").strip().lower()
                if control.ControlTypeName == "ButtonControl" and name in {"don't save", "不保存"}:
                    control.Click()
                    return True
                queue.extend(control.GetChildren())
            except Exception:
                continue
    return False


def close_notepad(proc: subprocess.Popen, window, ua) -> dict:
    result = {"graceful_close_requested": False, "dont_save_clicked": False, "terminated": False}
    pid = int(getattr(window, "ProcessId", None) or proc.pid)
    try:
        window.GetWindowPattern().Close()
        result["graceful_close_requested"] = True
    except Exception:
        pass
    time.sleep(1.0)
    result["dont_save_clicked"] = click_dont_save(pid, ua)
    try:
        proc.wait(timeout=2)
    except subprocess.TimeoutExpired:
        pass
    killed = subprocess.run(
        ["taskkill", "/PID", str(pid), "/F", "/T"],
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        check=False,
    )
    if killed.returncode == 0:
        result["terminated"] = True
    if proc.poll() is None:
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait(timeout=5)
    return result


def main() -> int:
    if sys.platform != "win32":
        print(json.dumps({"status": "SKIPPED", "reason": "win32 required"}))
        return 0

    ensure_process_dpi_awareness()
    import uiautomation as ua

    OUT.mkdir(parents=True, exist_ok=True)
    report: dict = {"status": "FAILED", "text_length": len(PROBE_TEXT)}
    proc = None
    window = None
    temp_path: Path | None = None
    temp_dir: Path | None = None
    before_pids = {pid for pid, _parent in notepad_processes()}
    spawned_pids: set[int] = set()
    try:
        temp_dir = Path(tempfile.mkdtemp(prefix="dsh-textpattern-"))
        temp_path = temp_dir / "probe.txt"
        temp_path.write_text("before", encoding="utf-8")
        proc = subprocess.Popen(["notepad.exe", str(temp_path)])
        deadline = time.time() + 10
        while time.time() < deadline and proc.poll() is None:
            spawned_pids = {pid for pid, _parent in notepad_processes() if pid not in before_pids}
            for pid in sorted(spawned_pids):
                candidate = safe_call(lambda pid=pid: ua.WindowControl(searchDepth=1, ProcessId=pid))
                if candidate is None or not safe_call(lambda: candidate.Exists, False):
                    continue
                safe_call(lambda: candidate.SetFocus())
                time.sleep(0.2)
                if find_document_control(candidate, ua) is not None:
                    window = candidate
                    break
            if window is not None:
                break
            time.sleep(0.2)
        if window is None:
            raise RuntimeError("temporary Notepad window not found")

        document = None
        focused = None
        focus_deadline = time.time() + 8
        while time.time() < focus_deadline:
            safe_call(lambda: window.SetFocus())
            time.sleep(0.2)
            document = find_document_control(window, ua)
            if document is not None:
                safe_call(lambda: document.SetFocus())
                time.sleep(0.2)
                focused = safe_call(lambda: ua.GetFocusedControl())
                focused_type = safe_call(lambda: getattr(focused, "ControlTypeName", None))
                has_value = bool(safe_call(lambda: focused and focused.GetPattern(ua.PatternId.ValuePattern)))
                has_text = bool(safe_call(lambda: focused and focused.GetPattern(ua.PatternId.TextPattern)))
                if focused_type == "DocumentControl" and has_value and has_text:
                    break
            time.sleep(0.2)
        if document is None or focused is None:
            raise RuntimeError("Notepad DocumentControl not focused")
        if safe_call(lambda: getattr(focused, "ControlTypeName", None)) != "DocumentControl":
            raise RuntimeError("Notepad DocumentControl did not acquire keyboard focus")
        report["focus"] = {
            "document_has_keyboard_focus": bool(safe_call(lambda: document.HasKeyboardFocus, False)),
            "focused_control_type": type(focused).__name__ if focused else None,
            "focused_control_type_name": safe_call(lambda: getattr(focused, "ControlTypeName", None)),
            "document_value_pattern": bool(safe_call(lambda: document.GetPattern(ua.PatternId.ValuePattern))),
            "document_text_pattern": bool(safe_call(lambda: document.GetPattern(ua.PatternId.TextPattern))),
            "focused_value_pattern": bool(safe_call(lambda: focused and focused.GetPattern(ua.PatternId.ValuePattern))),
            "focused_text_pattern": bool(safe_call(lambda: focused and focused.GetPattern(ua.PatternId.TextPattern))),
        }

        before = capture_focused_value()
        report["before"] = sanitized_snapshot(before)
        ctrl = InputController(ActionConfig(pause_after_action_ms=200))
        receipt = asyncio.run(ctrl.type_text(PROBE_TEXT, clear_first=True, verify_value=True))
        report["receipt"] = {
            "typed_chars": receipt.get("typed_chars"),
            "value_match": receipt.get("value_match"),
        }
        focused_after = safe_call(lambda: ua.GetFocusedControl())
        value_pattern = safe_call(lambda: focused_after.GetPattern(ua.PatternId.ValuePattern)) if focused_after else None
        text_pattern = safe_call(lambda: focused_after.GetPattern(ua.PatternId.TextPattern)) if focused_after else None
        value_text = safe_call(lambda: value_pattern.Value) if value_pattern is not None else None
        document_text = (
            safe_call(lambda: text_pattern.DocumentRange.GetText(1_000_001))
            if text_pattern is not None else None
        )
        report["pattern_facts"] = {
            "value_length": len(value_text) if isinstance(value_text, str) else None,
            "text_length": len(document_text) if isinstance(document_text, str) else None,
            "value_matches": value_text == PROBE_TEXT,
            "text_matches": document_text == PROBE_TEXT,
            "value_contains": isinstance(value_text, str) and PROBE_TEXT in value_text,
            "text_contains": isinstance(document_text, str) and PROBE_TEXT in document_text,
            "value_edges": matched_edges(value_text, PROBE_TEXT),
            "text_edges": matched_edges(document_text, PROBE_TEXT),
        }
        value_match = receipt.get("value_match", {})
        report["status"] = (
            "PASS"
            if value_match.get("matched") is True
            and value_match.get("source") == "text-pattern"
            and isinstance(before.text_value, str)
            else "FAIL"
        )
        if value_match.get("matched") is True and value_match.get("source") != "text-pattern":
            report["reason"] = "expected TextPattern arbitration"
        elif value_match.get("matched") is True and not isinstance(before.text_value, str):
            report["reason"] = "TextPattern was not captured before typing"
    finally:
        if proc is not None:
            window_exists = False
            if window is not None:
                try:
                    window_exists = bool(window.Exists)
                except Exception:
                    window_exists = False
            if window_exists:
                report["cleanup"] = close_notepad(proc, window, ua)
            elif proc.poll() is None:
                proc.terminate()
                report["cleanup"] = {"terminated": True}
            terminate_notepad_pids(spawned_pids)
        if temp_path is not None:
            temp_path.unlink(missing_ok=True)
        if temp_dir is not None:
            temp_dir.rmdir()
        (OUT / "probe.json").write_text(json.dumps(report, indent=2), encoding="utf-8")
        print(json.dumps(report, indent=2))
    return 0 if report["status"] == "PASS" else 1


if __name__ == "__main__":
    raise SystemExit(main())
