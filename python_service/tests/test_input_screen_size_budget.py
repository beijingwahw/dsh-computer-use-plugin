import asyncio
import sys
import threading
import time
import types
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock, patch

_SVC_ROOT = str(Path(__file__).resolve().parents[1])
if _SVC_ROOT not in sys.path:
    sys.path.insert(0, _SVC_ROOT)

from dsh_physical import input as input_mod, routes  # noqa: E402
from dsh_physical.config import ActionConfig, AppConfig  # noqa: E402
from dsh_physical.errors import ErrorKind, PhysicalError, safe_call  # noqa: E402
from dsh_physical.input import InputController  # noqa: E402


class InputScreenSizeBudgetTests(unittest.IsolatedAsyncioTestCase):
    @staticmethod
    def _controller(timeout_s=0.03):
        return InputController(ActionConfig(input_read_timeout_s=timeout_s, pause_after_action_ms=0))

    @staticmethod
    def _blocked_size():
        entered, release, finished = threading.Event(), threading.Event(), threading.Event()
        calls = []
        loader_threads = []
        size_threads = []

        def loader():
            loader_threads.append(threading.get_ident())
            return SimpleNamespace(size=size)

        def size():
            calls.append(1)
            size_threads.append(threading.get_ident())
            entered.set()
            try:
                if not release.wait(1):
                    raise RuntimeError("test barrier timed out")
                return SimpleNamespace(width=1920, height=1080)
            finally:
                finished.set()

        return entered, release, finished, calls, loader_threads, size_threads, loader

    async def test_size_timeout_is_prompt_and_not_replayed(self):
        entered, release, finished, calls, loader_threads, size_threads, loader = self._blocked_size()
        ctrl = self._controller()
        with patch.object(input_mod, "_get_pyautogui", side_effect=loader), \
                patch.object(input_mod._dpi, "domain_epoch", return_value=("per-monitor-v2", 96)):
            try:
                started = time.monotonic()
                with self.assertRaises(asyncio.TimeoutError):
                    await ctrl.get_screen_size()
                self.assertLess(time.monotonic() - started, 0.25)
                self.assertEqual(calls, [1])
                self.assertNotEqual(loader_threads[0], threading.get_ident())
                self.assertNotEqual(size_threads[0], threading.get_ident())
            finally:
                release.set()
        self.assertTrue(await asyncio.to_thread(finished.wait, 1))

    async def test_cache_hit_never_loads_backend_or_submits_work(self):
        ctrl = self._controller()
        ctrl._screen_size = (1920, 1080)
        ctrl._screen_size_at = time.monotonic()
        ctrl._screen_size_epoch = ("per-monitor-v2", 96)
        with patch.object(input_mod, "_get_pyautogui", side_effect=AssertionError("cache hit must not load")), \
                patch.object(input_mod._dpi, "domain_epoch", return_value=("per-monitor-v2", 96)), \
                patch.object(input_mod, "run_in_bounded", AsyncMock(side_effect=AssertionError("cache hit must not submit")), create=True):
            self.assertEqual(await ctrl.get_screen_size(), (1920, 1080))

    async def test_timeout_with_same_epoch_cache_fails_closed(self):
        entered, release, finished, calls, _loader_threads, _size_threads, loader = self._blocked_size()
        ctrl = self._controller()
        ctrl._screen_size = (1280, 720)
        ctrl._screen_size_at = time.monotonic() - (ctrl.SCREEN_SIZE_TTL_S + 1)
        ctrl._screen_size_epoch = ("per-monitor-v2", 96)
        with patch.object(input_mod, "_get_pyautogui", side_effect=loader), \
                patch.object(input_mod._dpi, "domain_epoch", return_value=("per-monitor-v2", 96)):
            try:
                with self.assertRaises(asyncio.TimeoutError):
                    await ctrl.get_screen_size()
                self.assertEqual(calls, [1])
            finally:
                release.set()
        self.assertTrue(await asyncio.to_thread(finished.wait, 1))

    async def test_busy_with_same_epoch_cache_fails_closed(self):
        ctrl = self._controller()
        ctrl._screen_size = (1280, 720)
        ctrl._screen_size_at = time.monotonic() - (ctrl.SCREEN_SIZE_TTL_S + 1)
        ctrl._screen_size_epoch = ("per-monitor-v2", 96)
        error = PhysicalError(ErrorKind.BUSY, "executor pool queue full")
        with patch.object(input_mod._dpi, "domain_epoch", return_value=("per-monitor-v2", 96)), \
                patch.object(input_mod, "run_in_bounded", AsyncMock(side_effect=error), create=True):
            with self.assertRaises(PhysicalError) as caught:
                await ctrl.get_screen_size()
        self.assertIs(caught.exception.kind, ErrorKind.BUSY)

    async def test_same_epoch_native_unavailability_keeps_legacy_cache_fallback(self):
        ctrl = self._controller()
        ctrl._screen_size = (1280, 720)
        ctrl._screen_size_at = time.monotonic() - (ctrl.SCREEN_SIZE_TTL_S + 1)
        ctrl._screen_size_epoch = ("per-monitor-v2", 96)
        error = PhysicalError(ErrorKind.SCREEN_CAPTURE_FAILED, "display unavailable")
        with patch.object(input_mod._dpi, "domain_epoch", return_value=("per-monitor-v2", 96)), \
                patch.object(input_mod, "run_in_bounded", AsyncMock(side_effect=error), create=True):
            self.assertEqual(await ctrl.get_screen_size(), (1280, 720))

    async def test_dpi_epoch_flip_never_returns_old_domain_cache(self):
        ctrl = self._controller()
        ctrl._screen_size = (1280, 720)
        ctrl._screen_size_at = time.monotonic() - (ctrl.SCREEN_SIZE_TTL_S + 1)
        ctrl._screen_size_epoch = ("unaware", 96)
        error = PhysicalError(ErrorKind.SCREEN_CAPTURE_FAILED, "display unavailable")
        with patch.object(input_mod._dpi, "domain_epoch", return_value=("per-monitor-v2", 96)), \
                patch.object(input_mod, "run_in_bounded", AsyncMock(side_effect=error), create=True):
            with self.assertRaises(PhysicalError) as caught:
                await ctrl.get_screen_size()
        self.assertIs(caught.exception.kind, ErrorKind.SCREEN_CAPTURE_FAILED)

    async def test_cancellation_propagates_without_replay(self):
        entered, release, finished, calls, _loader_threads, _size_threads, loader = self._blocked_size()
        ctrl = self._controller(timeout_s=1)
        with patch.object(input_mod, "_get_pyautogui", side_effect=loader), \
                patch.object(input_mod._dpi, "domain_epoch", return_value=("per-monitor-v2", 96)):
            task = asyncio.create_task(ctrl.get_screen_size())
            try:
                self.assertTrue(await asyncio.to_thread(entered.wait, 1))
                task.cancel()
                with self.assertRaises(asyncio.CancelledError):
                    await task
                self.assertEqual(calls, [1])
            finally:
                release.set()
        self.assertTrue(await asyncio.to_thread(finished.wait, 1))

    async def test_safe_call_maps_size_timeout_to_action_timeout(self):
        entered, release, finished, calls, _loader_threads, _size_threads, loader = self._blocked_size()
        ctrl = self._controller()
        with patch.object(input_mod, "_get_pyautogui", side_effect=loader), \
                patch.object(input_mod._dpi, "domain_epoch", return_value=("per-monitor-v2", 96)):
            try:
                response = await safe_call(ctrl.get_screen_size)()
                self.assertEqual(response["status"], "failure")
                self.assertEqual(response["error"]["kind"], "action_timeout")
                self.assertEqual(calls, [1])
            finally:
                release.set()
        self.assertTrue(await asyncio.to_thread(finished.wait, 1))

    async def test_hit_test_route_maps_size_timeout_and_never_calls_uia(self):
        entered, release, finished, calls, _loader_threads, _size_threads, loader = self._blocked_size()
        ctrl = self._controller()
        saved = dict(routes._controllers)
        routes._controllers.clear()
        routes._controllers.update({
            "config": AppConfig(),
            "input": ctrl,
        })
        try:
            with patch.object(input_mod, "_get_pyautogui", side_effect=loader), \
                    patch.object(input_mod._dpi, "domain_epoch", return_value=("per-monitor-v2", 96)), \
                    patch.object(routes, "run_in_if_idle_bounded", AsyncMock(side_effect=AssertionError("UIA must not run"))) as uia:
                response = await routes.hit_test(routes.HitTestRequest(x=0.5, y=0.5))
                self.assertEqual(response["status"], "failure")
                self.assertEqual(response["error"]["kind"], "action_timeout")
                self.assertEqual(calls, [1])
                uia.assert_not_called()
        finally:
            release.set()
            routes._controllers.clear()
            routes._controllers.update(saved)
        self.assertTrue(await asyncio.to_thread(finished.wait, 1))

    async def test_click_timeout_never_dispatches_physical_input(self):
        entered, release, finished, calls, _loader_threads, _size_threads, loader = self._blocked_size()
        ctrl = self._controller()
        fake = SimpleNamespace(click=Mock(side_effect=AssertionError("click must not dispatch")))
        with patch.object(input_mod, "_get_pyautogui", side_effect=[loader(), fake]), \
                patch.object(input_mod._dpi, "domain_epoch", return_value=("per-monitor-v2", 96)), \
                patch.object(input_mod, "_io_lock", asyncio.Lock()):
            try:
                with self.assertRaises(asyncio.TimeoutError):
                    await ctrl.click(0.5, 0.5)
                self.assertEqual(calls, [1])
                fake.click.assert_not_called()
            finally:
                release.set()
        self.assertTrue(await asyncio.to_thread(finished.wait, 1))
