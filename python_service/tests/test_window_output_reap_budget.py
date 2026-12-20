"""Window subprocess output-capture regressions (zero real windows)."""
import asyncio
import sys
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, patch

_SVC_ROOT = str(Path(__file__).resolve().parents[1])
if _SVC_ROOT not in sys.path:
    sys.path.insert(0, _SVC_ROOT)

from dsh_physical import window as window_mod  # noqa: E402
from dsh_physical.window import _run_window_command, _run_window_read  # noqa: E402


class _DescendantHoldingProcess:
    def __init__(self, spawn_kwargs, *, stdout=b"", stderr=b""):
        self.returncode = None
        self.entered = asyncio.Event()
        self.direct_exit = asyncio.Event()
        self.descendant_release = asyncio.Event()
        self.kill_calls = 0
        self.wait_calls = 0
        self.communicate_calls = 0
        self.pipe_held = (
            spawn_kwargs.get("stdout") is asyncio.subprocess.PIPE
            or spawn_kwargs.get("stderr") is asyncio.subprocess.PIPE
        )
        self.stdout = stdout
        self.stderr = stderr

    async def communicate(self):
        self.communicate_calls += 1
        self.entered.set()
        await self.direct_exit.wait()
        if self.pipe_held:
            await self.descendant_release.wait()
        return None, None

    def kill(self):
        self.kill_calls += 1
        self.direct_exit.set()

    async def wait(self):
        self.wait_calls += 1
        return 0


class WindowOutputCaptureTests(unittest.IsolatedAsyncioTestCase):
    async def test_command_timeout_does_not_wait_for_descendant_output_handles(self):
        proc = _DescendantHoldingProcess({})

        async def spawn(*_args, **kwargs):
            proc.pipe_held = (
                kwargs.get("stdout") is asyncio.subprocess.PIPE
                or kwargs.get("stderr") is asyncio.subprocess.PIPE
            )
            return proc

        with patch.object(window_mod.asyncio, "create_subprocess_exec", new=AsyncMock(side_effect=spawn)):
            task = asyncio.create_task(_run_window_command("fake", timeout_s=0.03))
            try:
                await asyncio.wait_for(proc.entered.wait(), 0.2)
                done, _pending = await asyncio.wait({task}, timeout=0.2)
                self.assertIn(task, done, "command drain must not wait for descendant-held pipes")
                with self.assertRaises(asyncio.TimeoutError):
                    await task
            finally:
                proc.descendant_release.set()
                if not task.done():
                    task.cancel()
                await asyncio.gather(task, return_exceptions=True)
        self.assertEqual(proc.kill_calls, 1)
        self.assertEqual(proc.wait_calls, 1)

    async def test_command_cancellation_does_not_wait_for_descendant_output_handles(self):
        proc = _DescendantHoldingProcess({})
        captured = {}

        async def spawn(*_args, **kwargs):
            captured.update(kwargs)
            proc.pipe_held = (
                kwargs.get("stdout") is asyncio.subprocess.PIPE
                or kwargs.get("stderr") is asyncio.subprocess.PIPE
            )
            return proc

        with patch.object(window_mod.asyncio, "create_subprocess_exec", new=AsyncMock(side_effect=spawn)):
            task = asyncio.create_task(_run_window_command("fake", timeout_s=1))
            try:
                await asyncio.wait_for(proc.entered.wait(), 0.2)
                task.cancel("caller stopped")
                done, _pending = await asyncio.wait({task}, timeout=0.2)
                self.assertIn(task, done, "command cancellation must not wait for descendant-held pipes")
                with self.assertRaises(asyncio.CancelledError):
                    await task
            finally:
                proc.descendant_release.set()
                if not task.done():
                    task.cancel()
                await asyncio.gather(task, return_exceptions=True)
        self.assertEqual(proc.kill_calls, 1)
        self.assertEqual(proc.wait_calls, 1)
        self.assertTrue(captured["stdout"].closed)
        self.assertTrue(captured["stderr"].closed)

    async def test_read_uses_capture_files_and_closes_them_on_timeout(self):
        proc = _DescendantHoldingProcess({})
        captured = {}

        async def spawn(*_args, **kwargs):
            captured.update(kwargs)
            proc.pipe_held = (
                kwargs.get("stdout") is asyncio.subprocess.PIPE
                or kwargs.get("stderr") is asyncio.subprocess.PIPE
            )
            return proc

        with patch.object(window_mod.asyncio, "create_subprocess_exec", new=AsyncMock(side_effect=spawn)):
            with self.assertRaises(asyncio.TimeoutError):
                await _run_window_read("fake", timeout_s=0.03)
        self.assertIsNot(captured.get("stdout"), asyncio.subprocess.PIPE)
        self.assertIsNot(captured.get("stderr"), asyncio.subprocess.PIPE)
        for _ in range(20):
            if captured["stdout"].closed and captured["stderr"].closed:
                break
            await asyncio.sleep(0)
        self.assertTrue(captured["stdout"].closed)
        self.assertTrue(captured["stderr"].closed)
        self.assertEqual(proc.kill_calls, 1)

    async def test_command_normal_output_is_read_from_capture_files(self):
        proc = _DescendantHoldingProcess({})
        captured = {}

        async def spawn(*_args, **kwargs):
            captured.update(kwargs)
            kwargs["stdout"].write(b"selected|App|Target\n")
            kwargs["stderr"].write(b"")
            proc.returncode = 0
            proc.direct_exit.set()
            return proc

        with patch.object(window_mod.asyncio, "create_subprocess_exec", new=AsyncMock(side_effect=spawn)):
            result = await _run_window_command("fake", timeout_s=1)
        self.assertEqual(result, (0, b"selected|App|Target\n", b""))
        self.assertTrue(captured["stdout"].closed)
        self.assertTrue(captured["stderr"].closed)
        self.assertEqual(proc.kill_calls, 0)

    async def test_read_normal_output_is_read_from_capture_files(self):
        proc = _DescendantHoldingProcess({})
        captured = {}

        async def spawn(*_args, **kwargs):
            captured.update(kwargs)
            kwargs["stdout"].write(b"Target - Editor\n")
            kwargs["stderr"].write(b"")
            proc.returncode = 0
            proc.direct_exit.set()
            return proc

        with patch.object(window_mod.asyncio, "create_subprocess_exec", new=AsyncMock(side_effect=spawn)):
            result = await _run_window_read("fake", timeout_s=1)
        self.assertEqual(result, (0, b"Target - Editor\n", b""))
        self.assertTrue(captured["stdout"].closed)
        self.assertTrue(captured["stderr"].closed)
        self.assertEqual(proc.kill_calls, 0)


if __name__ == "__main__":
    unittest.main()
