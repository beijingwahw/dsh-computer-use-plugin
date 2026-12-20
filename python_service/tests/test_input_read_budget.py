import asyncio
import os
import sys
import threading
import time
import types
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, Mock, patch

_SVC_ROOT = str(Path(__file__).resolve().parents[1])
if _SVC_ROOT not in sys.path:
    sys.path.insert(0, _SVC_ROOT)

from dsh_physical import routes, window as window_mod  # noqa: E402
from dsh_physical.config import ActionConfig, WindowConfig, load_config_from_env  # noqa: E402
from dsh_physical.errors import ErrorKind, PhysicalError  # noqa: E402
from dsh_physical.window import WindowManager  # noqa: E402


class InputReadBudgetConfigTests(unittest.TestCase):
    def _load(self, **env):
        clean = {k: v for k, v in os.environ.items() if not k.startswith("DSH_PHYSICAL_")}
        clean.update(env)
        with patch.dict(os.environ, clean, clear=True):
            return load_config_from_env().actions

    def test_default_and_env_budget(self):
        self.assertEqual(self._load().input_read_timeout_s, 2.0)
        self.assertEqual(
            self._load(DSH_PHYSICAL_INPUT_READ_TIMEOUT_S="0.75").input_read_timeout_s,
            0.75,
        )

    def test_invalid_budgets_are_rejected_not_clamped(self):
        for value in ("0", "-1", "nan", "inf", "not-a-number"):
            with self.subTest(value=value), self.assertRaises(ValueError):
                self._load(DSH_PHYSICAL_INPUT_READ_TIMEOUT_S=value)


class WindowInputReadBudgetTests(unittest.IsolatedAsyncioTestCase):
    async def test_win32_active_window_timeout_is_prompt_and_not_replayed(self):
        entered, release, finished = threading.Event(), threading.Event(), threading.Event()
        calls = []

        def blocked():
            calls.append(1)
            entered.set()
            try:
                if not release.wait(1):
                    raise RuntimeError("test barrier timed out")
                return {"title": "Late - Editor"}
            finally:
                finished.set()

        mgr = WindowManager(WindowConfig(backend="pygetwindow"), input_read_timeout_s=0.03)
        with patch.object(WindowManager, "_active_identity_win32", side_effect=blocked):
            try:
                started = time.monotonic()
                with self.assertRaises(asyncio.TimeoutError):
                    await mgr.active_window()
                self.assertLess(time.monotonic() - started, 0.25)
                self.assertEqual(calls, [1])
            finally:
                release.set()
        self.assertTrue(await asyncio.to_thread(finished.wait, 1))

    async def test_win32_active_window_busy_backpressure_propagates(self):
        mgr = WindowManager(WindowConfig(backend="pygetwindow"), input_read_timeout_s=0.03)
        error = PhysicalError(ErrorKind.BUSY, "executor pool queue full")
        with patch.object(window_mod, "run_in_bounded", AsyncMock(side_effect=error)):
            with self.assertRaises(PhysicalError) as caught:
                await mgr.active_window()
        self.assertIs(caught.exception.kind, ErrorKind.BUSY)

    async def test_win32_active_window_cancellation_propagates_without_replay(self):
        entered, release, finished = threading.Event(), threading.Event(), threading.Event()
        calls = []

        def blocked():
            calls.append(1)
            entered.set()
            try:
                if not release.wait(1):
                    raise RuntimeError("test barrier timed out")
                return {"title": "Late - Editor"}
            finally:
                finished.set()

        mgr = WindowManager(WindowConfig(backend="pygetwindow"), input_read_timeout_s=1)
        with patch.object(WindowManager, "_active_identity_win32", side_effect=blocked):
            task = asyncio.create_task(mgr.active_window())
            try:
                self.assertTrue(await asyncio.to_thread(entered.wait, 1))
                task.cancel()
                with self.assertRaises(asyncio.CancelledError):
                    await task
                self.assertEqual(calls, [1])
            finally:
                release.set()
        self.assertTrue(await asyncio.to_thread(finished.wait, 1))

    @staticmethod
    def _blocked_process():
        entered = asyncio.Event()
        proc = Mock(returncode=None)
        proc.kill = Mock()
        proc.wait = AsyncMock(return_value=0)

        async def communicate():
            entered.set()
            await asyncio.Event().wait()

        proc.communicate = AsyncMock(side_effect=communicate)
        return proc, entered

    async def test_subprocess_read_timeout_kills_child_for_native_backends(self):
        for backend in ("osascript", "wmctrl"):
            with self.subTest(backend=backend):
                proc, entered = self._blocked_process()
                mgr = WindowManager(WindowConfig(backend=backend), input_read_timeout_s=0.03)
                with patch.object(window_mod.shutil, "which", return_value="fake-native"), \
                        patch.object(
                            window_mod.asyncio, "create_subprocess_exec",
                            new=AsyncMock(return_value=proc),
                        ) as spawn:
                    started = time.monotonic()
                    with self.assertRaises(asyncio.TimeoutError):
                        await mgr.active_window()
                    self.assertLess(time.monotonic() - started, 0.3)
                    self.assertTrue(entered.is_set())
                    self.assertEqual(spawn.await_count, 1)
                    proc.kill.assert_called_once_with()
                    proc.wait.assert_awaited()

    async def test_subprocess_kill_oserror_does_not_mask_timeout(self):
        proc, entered = self._blocked_process()
        proc.kill = Mock(side_effect=OSError("process already gone"))
        mgr = WindowManager(WindowConfig(backend="osascript"), input_read_timeout_s=0.03)
        with patch.object(window_mod.shutil, "which", return_value="fake-native"), \
                patch.object(
                    window_mod.asyncio, "create_subprocess_exec",
                    new=AsyncMock(return_value=proc),
                ):
            with self.assertRaises(asyncio.TimeoutError):
                await mgr.active_window()
            self.assertTrue(entered.is_set())
            proc.kill.assert_called_once_with()
            proc.wait.assert_awaited()

    async def test_wmctrl_active_window_normal_response_is_unchanged(self):
        def read_proc(stdout: bytes):
            proc = Mock(returncode=0)
            proc.communicate = AsyncMock(return_value=(stdout, b""))
            return proc

        procs = [
            read_proc(b"101\n"),
            read_proc(b"Target - Editor\n"),
            read_proc(b"111\n"),
        ]
        mgr = WindowManager(WindowConfig(backend="wmctrl"), input_read_timeout_s=0.03)
        with patch.object(window_mod.shutil, "which", return_value="fake-xdotool"), \
                patch.object(window_mod, "_linux_process_identity", return_value=("app", "/usr/bin/app")), \
                patch.object(
                    window_mod.asyncio, "create_subprocess_exec",
                    new=AsyncMock(side_effect=procs),
                ) as spawn:
            out = await mgr.active_window()
        self.assertEqual(out, {
            "method": "native", "title": "Target - Editor", "window_id": "x11:101",
            "process_name": "app", "process_path": "/usr/bin/app",
        })
        self.assertEqual(spawn.await_count, 3)
        for proc in procs:
            proc.kill.assert_not_called()

    async def test_subprocess_read_cancellation_kills_child_without_replay(self):
        proc, entered = self._blocked_process()
        mgr = WindowManager(WindowConfig(backend="osascript"), input_read_timeout_s=1)
        with patch.object(window_mod.shutil, "which", return_value="fake-native"), \
                patch.object(
                    window_mod.asyncio, "create_subprocess_exec",
                    new=AsyncMock(return_value=proc),
                ) as spawn:
            task = asyncio.create_task(mgr.active_window())
            try:
                await asyncio.wait_for(entered.wait(), 1)
                task.cancel()
                with self.assertRaises(asyncio.CancelledError):
                    await task
                self.assertEqual(spawn.await_count, 1)
                proc.kill.assert_called_once_with()
                proc.wait.assert_awaited()
            finally:
                if not task.done():
                    task.cancel()

    async def test_late_spawn_after_timeout_is_killed_before_communicate(self):
        proc, _entered = self._blocked_process()
        release = asyncio.Event()
        spawn_entered = asyncio.Event()
        spawn_finished = asyncio.Event()

        async def slow_spawn(*_args, **_kwargs):
            spawn_entered.set()
            try:
                await release.wait()
            except asyncio.CancelledError:
                # Simulate a platform spawn implementation that finishes after cancellation.
                await release.wait()
            spawn_finished.set()
            return proc

        mgr = WindowManager(WindowConfig(backend="osascript"), input_read_timeout_s=0.03)
        with patch.object(window_mod.shutil, "which", return_value="fake-native"), \
                patch.object(
                    window_mod.asyncio, "create_subprocess_exec",
                    new=AsyncMock(side_effect=slow_spawn),
                ) as spawn:
            with self.assertRaises(asyncio.TimeoutError):
                await mgr.active_window()
            self.assertTrue(spawn_entered.is_set())
            self.assertEqual(spawn.await_count, 1)
            release.set()
            await asyncio.wait_for(spawn_finished.wait(), 1)
            for _ in range(50):
                if proc.kill.called:
                    break
                await asyncio.sleep(0.01)
            proc.kill.assert_called_once_with()
            proc.communicate.assert_not_awaited()


class InputReadRouteBudgetTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.saved = dict(routes._controllers)
        routes._controllers.clear()
        self.config = types.SimpleNamespace(
            raw_input=types.SimpleNamespace(enabled=False, stale_after_s=2.0),
            actions=types.SimpleNamespace(input_read_timeout_s=0.03),
        )
        routes._controllers["config"] = self.config

    def tearDown(self):
        routes._controllers.clear()
        routes._controllers.update(self.saved)

    @staticmethod
    def _blocked_calls():
        entered, release, finished = threading.Event(), threading.Event(), threading.Event()
        calls = []

        def blocked():
            calls.append(1)
            entered.set()
            try:
                if not release.wait(1):
                    raise RuntimeError("test barrier timed out")
                return types.SimpleNamespace(x=12, y=34)
            finally:
                finished.set()

        return entered, release, finished, calls, blocked

    async def test_cursor_poll_timeout_maps_to_action_timeout_without_replay(self):
        entered, release, finished, calls, blocked = self._blocked_calls()
        pyautogui = types.ModuleType("pyautogui")
        pyautogui.position = blocked
        with patch.dict(sys.modules, {"pyautogui": pyautogui}), \
                patch.object(routes.rawinput_module, "read_position", return_value={"ok": False}):
            try:
                started = time.monotonic()
                response = await routes.cursor()
                self.assertLess(time.monotonic() - started, 0.25)
                self.assertEqual(response["status"], "failure")
                self.assertEqual(response["error"]["kind"], "action_timeout")
                self.assertEqual(calls, [1])
            finally:
                release.set()
        self.assertTrue(await asyncio.to_thread(finished.wait, 1))

    async def test_cursor_kind_timeout_maps_to_action_timeout_without_replay(self):
        entered, release, finished, calls, blocked = self._blocked_calls()
        with patch("dsh_physical.cursor.cursor_kind", side_effect=blocked):
            try:
                started = time.monotonic()
                response = await routes.cursor_kind()
                self.assertLess(time.monotonic() - started, 0.25)
                self.assertEqual(response["status"], "failure")
                self.assertEqual(response["error"]["kind"], "action_timeout")
                self.assertEqual(calls, [1])
            finally:
                release.set()
        self.assertTrue(await asyncio.to_thread(finished.wait, 1))

    async def test_cursor_busy_backpressure_is_preserved(self):
        pyautogui = types.ModuleType("pyautogui")
        pyautogui.position = Mock(side_effect=AssertionError("poll must not run"))
        error = PhysicalError(ErrorKind.BUSY, "executor pool queue full")
        with patch.dict(sys.modules, {"pyautogui": pyautogui}), \
                patch.object(routes.rawinput_module, "read_position", return_value={"ok": False}), \
                patch.object(routes, "run_in_bounded", AsyncMock(side_effect=error)):
            response = await routes.cursor()
        self.assertEqual(response["status"], "failure")
        self.assertEqual(response["error"]["kind"], "busy")

    async def test_cursor_kind_busy_backpressure_is_preserved(self):
        error = PhysicalError(ErrorKind.BUSY, "executor pool queue full")
        with patch.object(routes, "run_in_bounded", AsyncMock(side_effect=error)):
            response = await routes.cursor_kind()
        self.assertEqual(response["status"], "failure")
        self.assertEqual(response["error"]["kind"], "busy")

    async def test_raw_input_mirror_fast_path_never_enters_bounded_pool(self):
        routes._controllers["config"] = types.SimpleNamespace(
            raw_input=types.SimpleNamespace(enabled=True, stale_after_s=2.0),
        )
        with patch.object(
            routes.rawinput_module, "read_position",
            return_value={"ok": True, "x": 10, "y": 20, "age_s": 0.01},
        ), patch.object(
            routes, "run_in_bounded",
            AsyncMock(side_effect=AssertionError("mirror fast path must not submit work")),
        ) as bounded:
            response = await routes.cursor()
        self.assertEqual(response["status"], "success")
        self.assertEqual(response["data"], {
            "x": 10.0, "y": 20.0, "source": "raw-input-mirror", "age_ms": 10,
        })
        bounded.assert_not_called()

    async def test_active_window_route_maps_timeout_to_action_timeout(self):
        entered, release, finished = threading.Event(), threading.Event(), threading.Event()
        calls = []

        def blocked():
            calls.append(1)
            entered.set()
            try:
                if not release.wait(1):
                    raise RuntimeError("test barrier timed out")
                return {"title": "Late - Editor"}
            finally:
                finished.set()

        mgr = WindowManager(WindowConfig(backend="pygetwindow"), input_read_timeout_s=0.03)
        routes._controllers["window"] = mgr
        with patch.object(WindowManager, "_active_identity_win32", side_effect=blocked):
            try:
                started = time.monotonic()
                response = await routes.active_window()
                self.assertLess(time.monotonic() - started, 0.25)
                self.assertEqual(response["status"], "failure")
                self.assertEqual(response["error"]["kind"], "action_timeout")
                self.assertEqual(calls, [1])
            finally:
                release.set()
        self.assertTrue(await asyncio.to_thread(finished.wait, 1))

    async def test_cursor_cancellation_propagates_without_replay(self):
        entered, release, finished, calls, blocked = self._blocked_calls()
        pyautogui = types.ModuleType("pyautogui")
        pyautogui.position = blocked
        with patch.dict(sys.modules, {"pyautogui": pyautogui}), \
                patch.object(routes.rawinput_module, "read_position", return_value={"ok": False}):
            task = asyncio.create_task(routes.cursor())
            try:
                self.assertTrue(await asyncio.to_thread(entered.wait, 1))
                task.cancel()
                with self.assertRaises(asyncio.CancelledError):
                    await task
                self.assertEqual(calls, [1])
            finally:
                release.set()
        self.assertTrue(await asyncio.to_thread(finished.wait, 1))

    async def test_cursor_normal_response_shape_is_unchanged(self):
        pyautogui = types.ModuleType("pyautogui")
        pyautogui.position = Mock(return_value=types.SimpleNamespace(x=12, y=34))
        with patch.dict(sys.modules, {"pyautogui": pyautogui}), \
                patch.object(routes.rawinput_module, "read_position", return_value={"ok": False}):
            response = await routes.cursor()
        self.assertEqual(response["status"], "success")
        self.assertEqual(response["data"], {"x": 12.0, "y": 34.0})

    async def test_cursor_kind_normal_response_is_unchanged(self):
        with patch("dsh_physical.cursor.cursor_kind", return_value={"kind": "hand"}):
            response = await routes.cursor_kind()
        self.assertEqual(response["status"], "success")
        self.assertEqual(response["data"], {"kind": "hand"})
