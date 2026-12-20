"""Probe window-command cleanup when a descendant inherits output handles."""
import asyncio
import json
import os
import signal
import sys
import tempfile
import threading
import time
from pathlib import Path

_REPO = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(_REPO / "python_service"))

from dsh_physical.window import _run_window_command, _run_window_read  # noqa: E402


def _descendant_command(tmp: Path):
    parent_pid_file = tmp / "parent.pid"
    child_pid_file = tmp / "child.pid"
    code = (
        "import os,pathlib,subprocess,sys,time; "
        f"pathlib.Path({str(parent_pid_file)!r}).write_text(str(os.getpid())); "
        "child=subprocess.Popen([sys.executable,'-c','import time; time.sleep(30)']); "
        f"pathlib.Path({str(child_pid_file)!r}).write_text(str(child.pid)); "
        "time.sleep(30)"
    )
    return [sys.executable, "-c", code], parent_pid_file, child_pid_file


def _kill_pid(pid):
    if pid is None:
        return
    try:
        os.kill(pid, signal.SIGTERM)
    except OSError:
        pass


def _probe(helper, timeout_s: float):
    with tempfile.TemporaryDirectory(prefix="dsh-window-reap-") as raw_tmp:
        tmp = Path(raw_tmp)
        argv, parent_pid_file, child_pid_file = _descendant_command(tmp)
        result = {}
        error = {}

        def run():
            try:
                result["value"] = asyncio.run(helper(*argv, timeout_s=timeout_s))
            except BaseException as exc:  # pragma: no cover - diagnostic probe
                error["type"] = type(exc).__name__

        thread = threading.Thread(target=run, name=f"window-{helper.__name__}-probe", daemon=True)
        started = time.monotonic()
        thread.start()
        thread.join(1.0)
        hung_after_one_second = thread.is_alive()
        parent_pid = int(parent_pid_file.read_text()) if parent_pid_file.exists() else None
        child_pid = int(child_pid_file.read_text()) if child_pid_file.exists() else None
        _kill_pid(child_pid)
        _kill_pid(parent_pid)
        thread.join(2.0)
        return {
            "helper": helper.__name__,
            "hung_after_one_second": hung_after_one_second,
            "finished_after_descendant_cleanup": not thread.is_alive(),
            "elapsed_seconds": round(time.monotonic() - started, 3),
            "parent_pid_observed": parent_pid is not None,
            "child_pid_observed": child_pid is not None,
            "result": (
                [result["value"][0], len(result["value"][1]), len(result["value"][2])]
                if "value" in result else None
            ),
            "error": error,
        }


def main():
    report = {
        "command": _probe(_run_window_command, 0.2),
        "read": _probe(_run_window_read, 0.2),
    }
    print(json.dumps(report, ensure_ascii=False))


if __name__ == "__main__":
    main()
