"""Android default_runner 杀进程后有界收尾回归（零真设备）。"""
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
from unittest.mock import Mock, patch

_SVC_ROOT = str(Path(__file__).resolve().parents[1])
if _SVC_ROOT not in sys.path:
    sys.path.insert(0, _SVC_ROOT)

from dsh_physical import android as android_mod  # noqa: E402


class _FakeProcess:
    def __init__(self, *, wait_times_out=False):
        self.returncode = None
        self.stdout = Mock()
        self.stderr = Mock()
        self.kill_calls = 0
        self.wait_timeouts = []
        self.wait_times_out = wait_times_out

    def __enter__(self):
        return self

    def __exit__(self, *_exc):
        self.stdout.close()
        self.stderr.close()
        self.wait()

    def communicate(self, timeout=None):
        raise AssertionError("default_runner must not use communicate for cancellation cleanup")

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


class AndroidRunnerBudgetTests(unittest.IsolatedAsyncioTestCase):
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

    async def _wait_for_pid_file(self, path, timeout_s=1.0):
        deadline = time.monotonic() + timeout_s
        while time.monotonic() < deadline:
            if path.exists():
                return int(path.read_text())
            await asyncio.sleep(0.005)
        self.assertTrue(path.exists(), f"child pid file not created: {path}")
        return int(path.read_text())

    async def _assert_descendant_runner_returns_bounded(self, *, cancel):
        with tempfile.TemporaryDirectory() as tmp:
            argv, parent_pid_file, child_pid_file = self._descendant_command(tmp)
            cancel_event = threading.Event() if cancel else None
            result = {}
            errors = {}

            def run():
                token = (
                    android_mod._action_cancel.set(cancel_event)
                    if cancel_event is not None else None
                )
                try:
                    result["value"] = android_mod.default_runner(argv, 5.0 if cancel else 2.0)
                except BaseException as exc:  # pragma: no cover - asserted below
                    errors["error"] = exc
                finally:
                    if token is not None:
                        android_mod._action_cancel.reset(token)

            thread = threading.Thread(target=run, name="android-runner-budget", daemon=True)
            thread.start()
            parent_pid = None
            child_pid = None
            try:
                child_pid = await self._wait_for_pid_file(child_pid_file)
                parent_pid = int(parent_pid_file.read_text())
                if cancel_event is not None:
                    cancel_event.set()
                await asyncio.to_thread(thread.join, 0.75 if cancel else 2.5)
                self.assertFalse(thread.is_alive(), "runner must not wait for descendant-held pipes")
                self.assertNotIn("error", errors)
                rc, out, err = result["value"]
                self.assertEqual(rc, 124)
                self.assertEqual(out, b"")
                self.assertEqual(err, b"cancelled" if cancel else b"timeout")
            finally:
                self._kill_pid(child_pid)
                self._kill_pid(parent_pid)
                await asyncio.to_thread(thread.join, 2.0)
            self.assertFalse(thread.is_alive())

    async def test_timeout_with_descendant_holding_pipes_returns_bounded(self):
        await self._assert_descendant_runner_returns_bounded(cancel=False)

    async def test_cancellation_with_descendant_holding_pipes_returns_bounded(self):
        await self._assert_descendant_runner_returns_bounded(cancel=True)

    async def test_timeout_cleanup_kills_reaps_and_closes_capture_files(self):
        proc = _FakeProcess()
        out_stream = Mock()
        err_stream = Mock()
        out_stream.read.return_value = b""
        err_stream.read.return_value = b""
        with patch.object(android_mod.subprocess, "Popen", return_value=proc), \
             patch.object(android_mod.tempfile, "TemporaryFile", side_effect=[out_stream, err_stream]):
            result = android_mod.default_runner(["fake-adb"], 0.01)
        self.assertEqual(result, (124, b"", b"timeout"))
        self.assertEqual(proc.kill_calls, 1)
        self.assertTrue(proc.wait_timeouts)
        self.assertTrue(all(value is not None and value <= 0.5 for value in proc.wait_timeouts))
        out_stream.close.assert_called()
        err_stream.close.assert_called()

    async def test_cleanup_returns_even_if_native_reap_times_out(self):
        proc = _FakeProcess(wait_times_out=True)
        out_stream = Mock()
        err_stream = Mock()
        out_stream.read.return_value = b""
        err_stream.read.return_value = b""
        with patch.object(android_mod.subprocess, "Popen", return_value=proc), \
             patch.object(android_mod.tempfile, "TemporaryFile", side_effect=[out_stream, err_stream]):
            result = android_mod.default_runner(["fake-adb"], 0.01)
        self.assertEqual(result, (124, b"", b"timeout"))
        self.assertEqual(proc.kill_calls, 1)
        self.assertTrue(proc.wait_timeouts)
        out_stream.close.assert_called()
        err_stream.close.assert_called()

    async def test_normal_output_and_exit_code_are_unchanged(self):
        rc, out, err = await asyncio.to_thread(
            android_mod.default_runner,
            [sys.executable, "-c", "import sys; print('out'); print('err', file=sys.stderr)"],
            1.0,
        )
        self.assertEqual(rc, 0)
        self.assertIn(b"out", out)
        self.assertIn(b"err", err)
