"""Probe Android runner cleanup when a descendant inherits output handles."""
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

from dsh_physical.android import default_runner  # noqa: E402


def main():
    with tempfile.TemporaryDirectory() as tmp:
        parent_pid_file = Path(tmp) / "parent.pid"
        child_pid_file = Path(tmp) / "child.pid"
        parent_code = (
            "import os,pathlib,subprocess,sys,time; "
            f"pathlib.Path({str(parent_pid_file)!r}).write_text(str(os.getpid())); "
            "child=subprocess.Popen([sys.executable,'-c','import time; time.sleep(30)']); "
            f"pathlib.Path({str(child_pid_file)!r}).write_text(str(child.pid)); "
            "time.sleep(30)"
        )
        result = {}
        error = {}

        def run():
            try:
                result["value"] = default_runner([sys.executable, "-c", parent_code], 0.2)
            except BaseException as exc:  # pragma: no cover - diagnostic probe
                error["type"] = type(exc).__name__

        thread = threading.Thread(target=run, name="android-runner-probe", daemon=True)
        started = time.monotonic()
        thread.start()
        thread.join(1.0)
        hung_after_one_second = thread.is_alive()
        parent_pid = int(parent_pid_file.read_text()) if parent_pid_file.exists() else None
        child_pid = int(child_pid_file.read_text()) if child_pid_file.exists() else None
        for pid in (child_pid, parent_pid):
            if pid is not None:
                try:
                    os.kill(pid, signal.SIGTERM)
                except OSError:
                    pass
        thread.join(2.0)
        report = {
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
        print(json.dumps(report, ensure_ascii=False))


if __name__ == "__main__":
    main()
