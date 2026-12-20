"""scrcpy adb capture-process reap-budget regressions (zero real devices)."""
import asyncio
import os
import signal
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

_SVC_ROOT = str(Path(__file__).resolve().parents[1])
if _SVC_ROOT not in sys.path:
    sys.path.insert(0, _SVC_ROOT)

from dsh_physical import scrcpyStream as scrcpy  # noqa: E402


class _FakeProcess:
    def __init__(self, *, wait_times_out=False):
        self.returncode = None
        self.kill_calls = 0
        self.wait_timeouts = []
        self.wait_times_out = wait_times_out

    def poll(self):
        return self.returncode

    def kill(self):
        self.kill_calls += 1
        self.returncode = -9

    def wait(self, timeout=None):
        self.wait_timeouts.append(timeout)
        if self.returncode is None or self.wait_times_out:
            raise subprocess.TimeoutExpired("fake-adb", timeout)
        return self.returncode


class ScrcpyProcessBudgetTests(unittest.IsolatedAsyncioTestCase):
    @staticmethod
    def _descendant_command(tmp):
        parent_pid_file = Path(tmp) / "parent.pid"
        child_pid_file = Path(tmp) / "child.pid"
        code = (
            "import os,pathlib,subprocess,sys,time; "
            f"pathlib.Path({str(parent_pid_file)!r}).write_text(str(os.getpid())); "
            "child=subprocess.Popen([sys.executable,'-c','import time; time.sleep(30)']); "
            f"pathlib.Path({str(child_pid_file)!r}).write_text(str(child.pid)); "
            "time.sleep(30)"
        )
        return [sys.executable, "-c", code], parent_pid_file, child_pid_file

    @staticmethod
    def _kill_pid(pid):
        if pid is None:
            return
        try:
            os.kill(pid, signal.SIGTERM)
        except OSError:
            pass

    async def test_capture_runner_timeout_with_descendant_returns_bounded(self):
        with tempfile.TemporaryDirectory() as tmp:
            argv, parent_pid_file, child_pid_file = self._descendant_command(tmp)
            errors = []

            def run():
                try:
                    scrcpy._run_capture(argv, 2.0)
                except BaseException as exc:  # pragma: no cover - asserted below
                    errors.append(exc)

            thread = threading.Thread(target=run, name="scrcpy-capture-budget", daemon=True)
            thread.start()
            parent_pid = None
            child_pid = None
            try:
                deadline = time.monotonic() + 1.0
                while time.monotonic() < deadline and not child_pid_file.exists():
                    await asyncio.sleep(0.005)
                self.assertTrue(child_pid_file.exists(), "descendant must start before timeout")
                parent_pid = int(parent_pid_file.read_text())
                child_pid = int(child_pid_file.read_text())
                await asyncio.to_thread(thread.join, 2.5)
                self.assertFalse(thread.is_alive(), "capture runner must not wait for descendant-held files")
                self.assertEqual(len(errors), 1)
                self.assertIsInstance(errors[0], subprocess.TimeoutExpired)
            finally:
                self._kill_pid(child_pid)
                self._kill_pid(parent_pid)
                await asyncio.to_thread(thread.join, 2.0)
            self.assertFalse(thread.is_alive())

    async def test_capture_runner_normal_output_and_exit_code_are_unchanged(self):
        result = await asyncio.to_thread(
            scrcpy._run_capture,
            [sys.executable, "-c", "import sys; print('out'); print('err', file=sys.stderr)"],
            1.0,
        )
        self.assertIsInstance(result, subprocess.CompletedProcess)
        self.assertEqual(result.returncode, 0)
        self.assertIn(b"out", result.stdout)
        self.assertIn(b"err", result.stderr)

    async def test_capture_runner_cleanup_kills_reaps_and_closes_files(self):
        proc = _FakeProcess()
        out_stream = Mock()
        err_stream = Mock()
        out_stream.read.return_value = b""
        err_stream.read.return_value = b""
        with patch.object(scrcpy.subprocess, "Popen", return_value=proc), \
             patch.object(scrcpy.tempfile, "TemporaryFile", side_effect=[out_stream, err_stream]):
            with self.assertRaises(subprocess.TimeoutExpired):
                scrcpy._run_capture(["fake-adb"], 0.01)
        self.assertEqual(proc.kill_calls, 1)
        self.assertTrue(proc.wait_timeouts)
        self.assertTrue(all(value is not None and value <= 0.5 for value in proc.wait_timeouts))
        out_stream.close.assert_called()
        err_stream.close.assert_called()

    async def test_capture_runner_returns_even_if_native_reap_times_out(self):
        proc = _FakeProcess(wait_times_out=True)
        out_stream = Mock()
        err_stream = Mock()
        out_stream.read.return_value = b""
        err_stream.read.return_value = b""
        with patch.object(scrcpy.subprocess, "Popen", return_value=proc), \
             patch.object(scrcpy.tempfile, "TemporaryFile", side_effect=[out_stream, err_stream]):
            with self.assertRaises(subprocess.TimeoutExpired):
                scrcpy._run_capture(["fake-adb"], 0.01)
        self.assertEqual(proc.kill_calls, 1)
        self.assertTrue(proc.wait_timeouts)
        out_stream.close.assert_called()
        err_stream.close.assert_called()

    async def test_adb_tunnel_close_uses_capture_runner(self):
        proc = _FakeProcess()
        proc.returncode = 0
        sock = Mock()
        control = Mock()
        source = scrcpy.AdbTunnelByteSource(sock, proc, "adb", 27183, control_sock=control)
        completed = subprocess.CompletedProcess(["adb"], 0, b"", b"")
        with patch.object(scrcpy, "_run_capture", return_value=completed) as run:
            source.close()
        run.assert_called_once_with(["adb", "forward", "--remove", "tcp:27183"], 3)
        self.assertEqual(proc.kill_calls, 0)
        sock.close.assert_called_once()
        control.close.assert_called_once()
