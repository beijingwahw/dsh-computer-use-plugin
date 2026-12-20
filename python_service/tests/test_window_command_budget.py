import asyncio
import os
import sys
import time
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

_SVC_ROOT = str(Path(__file__).resolve().parents[1])
if _SVC_ROOT not in sys.path:
    sys.path.insert(0, _SVC_ROOT)

from dsh_physical import routes, window as window_mod  # noqa: E402
from dsh_physical.config import ActionConfig, WindowConfig, load_config_from_env  # noqa: E402
from dsh_physical.window import WindowManager, _run_window_command  # noqa: E402


class _Process:
    def __init__(self):
        self.returncode = None
        self.entered = asyncio.Event()
        self.release = asyncio.Event()
        self.kill_calls = 0
        self.wait_calls = 0
        self.communicate_calls = 0

    async def communicate(self):
        self.communicate_calls += 1
        self.entered.set()
        await self.release.wait()
        return b"", b""

    def kill(self):
        self.kill_calls += 1
        self.release.set()

    async def wait(self):
        self.wait_calls += 1
        return 0


class WindowCommandBudgetConfigTests(unittest.TestCase):
    def _load(self, **env):
        clean = {k: v for k, v in os.environ.items() if not k.startswith("DSH_PHYSICAL_")}
        clean.update(env)
        with mock.patch.dict(os.environ, clean, clear=True):
            return load_config_from_env().window

    def test_default_and_env_budget(self):
        self.assertEqual(self._load().command_timeout_s, 10.0)
        self.assertEqual(
            self._load(DSH_PHYSICAL_WINDOW_COMMAND_TIMEOUT_S="0.75").command_timeout_s,
            0.75,
        )

    def test_invalid_budgets_are_rejected_not_clamped(self):
        for value in ("0", "-1", "nan", "inf", "not-a-number"):
            with self.subTest(value=value), self.assertRaises(ValueError):
                self._load(DSH_PHYSICAL_WINDOW_COMMAND_TIMEOUT_S=value)


class WindowCommandBudgetTests(unittest.IsolatedAsyncioTestCase):
    async def test_timeout_kills_child_and_drains_before_returning(self):
        proc = _Process()
        with mock.patch.object(
            window_mod.asyncio, "create_subprocess_exec", new=mock.AsyncMock(return_value=proc),
        ):
            started = time.monotonic()
            with self.assertRaises(asyncio.TimeoutError):
                await _run_window_command("fake", timeout_s=0.03)
            self.assertLess(time.monotonic() - started, 0.25)
        self.assertEqual(proc.kill_calls, 1)
        self.assertEqual(proc.wait_calls, 1)

    async def test_cancellation_kills_child_and_drains_before_returning(self):
        proc = _Process()
        with mock.patch.object(
            window_mod.asyncio, "create_subprocess_exec", new=mock.AsyncMock(return_value=proc),
        ):
            task = asyncio.create_task(_run_window_command("fake", timeout_s=1))
            await asyncio.wait_for(proc.entered.wait(), 0.2)
            task.cancel("caller stopped")
            with self.assertRaises(asyncio.CancelledError) as caught:
                await task
        self.assertEqual(str(caught.exception), "caller stopped")
        self.assertEqual(proc.kill_calls, 1)
        self.assertEqual(proc.wait_calls, 1)

    async def test_spawn_timeout_cancels_unstarted_child(self):
        entered = asyncio.Event()
        cancelled = asyncio.Event()

        async def blocked_spawn(*_args, **_kwargs):
            entered.set()
            try:
                await asyncio.Event().wait()
            except asyncio.CancelledError:
                cancelled.set()
                raise

        with mock.patch.object(
            window_mod.asyncio, "create_subprocess_exec", new=mock.AsyncMock(side_effect=blocked_spawn),
        ):
            with self.assertRaises(asyncio.TimeoutError):
                await _run_window_command("fake", timeout_s=0.03)
        self.assertTrue(entered.is_set())
        self.assertTrue(cancelled.is_set())

    async def test_late_spawn_after_timeout_is_killed_before_communicate(self):
        proc = _Process()
        entered = asyncio.Event()
        release = asyncio.Event()

        async def late_spawn(*_args, **_kwargs):
            entered.set()
            try:
                await release.wait()
            except asyncio.CancelledError:
                await release.wait()
            return proc

        with mock.patch.object(
            window_mod.asyncio, "create_subprocess_exec", new=mock.AsyncMock(side_effect=late_spawn),
        ):
            task = asyncio.create_task(_run_window_command("fake", timeout_s=0.03))
            await asyncio.wait_for(entered.wait(), 0.2)
            await asyncio.sleep(0.05)
            release.set()
            with self.assertRaises(asyncio.TimeoutError):
                await task
        self.assertEqual(proc.kill_calls, 1)
        self.assertEqual(proc.communicate_calls, 0)
        self.assertEqual(proc.wait_calls, 1)

    async def test_normal_command_receipt_is_unchanged(self):
        proc = _Process()
        proc.returncode = 0
        proc.release.set()

        async def communicate():
            proc.communicate_calls += 1
            return b"selected|App|Target\n", b""

        proc.communicate = communicate
        with mock.patch.object(
            window_mod.asyncio, "create_subprocess_exec", new=mock.AsyncMock(return_value=proc),
        ):
            result = await _run_window_command("fake", timeout_s=1)
        self.assertEqual(result, (0, b"selected|App|Target\n", b""))
        self.assertEqual(proc.kill_calls, 0)
        self.assertEqual(proc.wait_calls, 1)

    async def test_real_python_child_is_killed_on_timeout(self):
        started = time.monotonic()
        with self.assertRaises(asyncio.TimeoutError):
            await _run_window_command(
                sys.executable, "-c", "import time; time.sleep(30)", timeout_s=0.05,
            )
        self.assertLess(time.monotonic() - started, 1.0)

    async def test_switch_route_maps_command_timeout_to_action_timeout(self):
        proc = _Process()
        mgr = WindowManager(WindowConfig(backend="osascript", command_timeout_s=0.03))
        config = SimpleNamespace(actions=ActionConfig(step_timeout_ms=1_000, pause_after_action_ms=0))
        saved = dict(routes._controllers)
        routes._controllers.clear()
        routes._controllers.update({"config": config, "window": mgr})

        class Request:
            async def receive(self):
                await asyncio.Event().wait()

        try:
            with mock.patch.object(window_mod.shutil, "which", return_value="fake-osascript"), \
                    mock.patch.object(
                        window_mod.asyncio, "create_subprocess_exec",
                        new=mock.AsyncMock(return_value=proc),
                    ):
                response = await routes.switch_window(routes.SwitchWindowRequest(keyword="Target"), Request())
            self.assertEqual(response["status"], "failure")
            self.assertEqual(response["error"]["kind"], "action_timeout")
            self.assertEqual(proc.kill_calls, 1)
            self.assertEqual(proc.wait_calls, 1)
        finally:
            routes._controllers.clear()
            routes._controllers.update(saved)
