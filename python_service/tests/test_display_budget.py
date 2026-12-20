import asyncio
import os
import sys
import threading
import time
import types
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

_SVC_ROOT = str(Path(__file__).resolve().parents[1])
if _SVC_ROOT not in sys.path:
    sys.path.insert(0, _SVC_ROOT)

from dsh_physical import routes, screen as screen_mod  # noqa: E402
from dsh_physical.config import AppConfig, ScreenshotConfig, load_config_from_env  # noqa: E402
from dsh_physical.errors import ErrorKind, PhysicalError  # noqa: E402
from dsh_physical.screen import ScreenCapture, list_displays  # noqa: E402


class DisplayBudgetConfigTests(unittest.TestCase):
    def _load(self, **env):
        clean = {k: v for k, v in os.environ.items() if not k.startswith("DSH_PHYSICAL_")}
        clean.update(env)
        with patch.dict(os.environ, clean, clear=True):
            return load_config_from_env().screenshot

    def test_default_and_env_budget(self):
        self.assertEqual(self._load().display_timeout_s, 2.0)
        self.assertEqual(self._load(DSH_PHYSICAL_DISPLAY_TIMEOUT_S="0.75").display_timeout_s, 0.75)

    def test_invalid_budgets_are_rejected_not_clamped(self):
        for value in ("0", "-1", "nan", "inf", "not-a-number"):
            with self.subTest(value=value), self.assertRaises(ValueError):
                self._load(DSH_PHYSICAL_DISPLAY_TIMEOUT_S=value)


class DisplayBudgetTests(unittest.IsolatedAsyncioTestCase):
    async def test_concurrent_display_reads_share_one_enumeration(self):
        ctrl = ScreenCapture(ScreenshotConfig(display_timeout_s=0.5))
        calls = []

        def enumerate_once():
            calls.append(1)
            time.sleep(0.02)
            return [{"name": "Primary", "x": 0, "y": 0, "width": 800, "height": 600, "primary": True}]

        with patch.object(screen_mod.platform, "system", return_value="Windows"), \
                patch.object(screen_mod, "_enum_monitors_win32", side_effect=enumerate_once):
            first, second = await asyncio.gather(list_displays(ctrl), list_displays(ctrl))
        self.assertEqual(calls, [1])
        self.assertEqual(first, second)

    async def test_display_cache_expires_after_short_lease(self):
        ctrl = ScreenCapture(ScreenshotConfig(display_timeout_s=0.5))
        calls = []

        def enumerate_once():
            calls.append(1)
            return [{"name": "Primary", "x": 0, "y": 0, "width": 800, "height": 600, "primary": True}]

        with patch.object(screen_mod.platform, "system", return_value="Windows"), \
                patch.object(screen_mod, "_enum_monitors_win32", side_effect=enumerate_once):
            await list_displays(ctrl)
            await asyncio.sleep(0.12)
            await list_displays(ctrl)
        self.assertEqual(len(calls), 2)

    async def test_windows_enumeration_timeout_is_prompt_and_not_replayed(self):
        entered, release, finished = threading.Event(), threading.Event(), threading.Event()
        calls = []

        def blocked():
            calls.append(1)
            entered.set()
            try:
                if not release.wait(1):
                    raise RuntimeError("test barrier timed out")
                return []
            finally:
                finished.set()

        ctrl = ScreenCapture(ScreenshotConfig(display_timeout_s=0.03))
        with patch.object(screen_mod.platform, "system", return_value="Windows"), \
                patch.object(screen_mod, "_enum_monitors_win32", side_effect=blocked):
            try:
                started = time.monotonic()
                with self.assertRaises(asyncio.TimeoutError):
                    await list_displays(ctrl)
                self.assertLess(time.monotonic() - started, 0.25)
                self.assertEqual(calls, [1])
            finally:
                release.set()
        self.assertTrue(await asyncio.to_thread(finished.wait, 1))

    async def test_non_windows_fallback_size_timeout_is_prompt_and_not_replayed(self):
        entered, release, finished = threading.Event(), threading.Event(), threading.Event()
        calls = []

        def blocked_size():
            calls.append(1)
            entered.set()
            try:
                if not release.wait(1):
                    raise RuntimeError("test barrier timed out")
                return SimpleNamespace(width=1920, height=1080)
            finally:
                finished.set()

        pyautogui = types.ModuleType("pyautogui")
        pyautogui.size = blocked_size
        short_config = ScreenshotConfig(display_timeout_s=0.03)
        with patch.object(screen_mod.platform, "system", return_value="Linux"), \
                patch.dict(sys.modules, {"pyautogui": pyautogui}), \
                patch.object(screen_mod, "ScreenshotConfig", return_value=short_config):
            try:
                with self.assertRaises(asyncio.TimeoutError):
                    await list_displays(None)
                self.assertEqual(calls, [1])
            finally:
                release.set()
        self.assertTrue(await asyncio.to_thread(finished.wait, 1))

    async def test_screen_size_timeout_is_not_downgraded_to_capture_failure(self):
        entered, release, finished = threading.Event(), threading.Event(), threading.Event()
        calls = []

        def blocked_size():
            calls.append(1)
            entered.set()
            try:
                if not release.wait(1):
                    raise RuntimeError("test barrier timed out")
                return SimpleNamespace(width=1920, height=1080)
            finally:
                finished.set()

        pyautogui = types.ModuleType("pyautogui")
        pyautogui.size = blocked_size
        ctrl = ScreenCapture(ScreenshotConfig(display_timeout_s=0.03))
        with patch.dict(sys.modules, {"pyautogui": pyautogui}):
            try:
                with self.assertRaises(asyncio.TimeoutError):
                    await ctrl.get_screen_size()
                self.assertEqual(calls, [1])
            finally:
                release.set()
        self.assertTrue(await asyncio.to_thread(finished.wait, 1))

    async def test_busy_backpressure_propagates_for_enumeration_and_size(self):
        ctrl = ScreenCapture(ScreenshotConfig(display_timeout_s=0.03))
        error = PhysicalError(ErrorKind.BUSY, "executor pool queue full")
        with patch.object(screen_mod, "run_in_bounded", AsyncMock(side_effect=error)):
            with patch.object(screen_mod.platform, "system", return_value="Windows"):
                with self.assertRaises(PhysicalError) as enumerated:
                    await list_displays(ctrl)
            with self.assertRaises(PhysicalError) as sized:
                await ctrl.get_screen_size()
        self.assertIs(enumerated.exception.kind, ErrorKind.BUSY)
        self.assertIs(sized.exception.kind, ErrorKind.BUSY)

    async def test_cancellation_propagates_without_replay(self):
        entered, release, finished = threading.Event(), threading.Event(), threading.Event()
        calls = []

        def blocked_size():
            calls.append(1)
            entered.set()
            try:
                if not release.wait(1):
                    raise RuntimeError("test barrier timed out")
                return SimpleNamespace(width=1920, height=1080)
            finally:
                finished.set()

        pyautogui = types.ModuleType("pyautogui")
        pyautogui.size = blocked_size
        ctrl = ScreenCapture(ScreenshotConfig(display_timeout_s=1))
        with patch.dict(sys.modules, {"pyautogui": pyautogui}):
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

    async def test_displays_route_maps_enumeration_timeout_to_action_timeout(self):
        entered, release, finished = threading.Event(), threading.Event(), threading.Event()

        def blocked():
            entered.set()
            try:
                if not release.wait(1):
                    raise RuntimeError("test barrier timed out")
                return []
            finally:
                finished.set()

        ctrl = ScreenCapture(ScreenshotConfig(display_timeout_s=0.03))
        saved = dict(routes._controllers)
        routes._controllers.clear()
        routes._controllers["screen"] = ctrl
        try:
            with patch.object(screen_mod.platform, "system", return_value="Windows"), \
                    patch.object(screen_mod, "_enum_monitors_win32", side_effect=blocked):
                try:
                    response = await routes.displays()
                    self.assertEqual(response["status"], "failure")
                    self.assertEqual(response["error"]["kind"], "action_timeout")
                finally:
                    release.set()
            self.assertTrue(await asyncio.to_thread(finished.wait, 1))
        finally:
            routes._controllers.clear()
            routes._controllers.update(saved)

    async def test_health_reports_screen_size_timeout_without_raising(self):
        screen = SimpleNamespace(get_screen_size=AsyncMock(side_effect=asyncio.TimeoutError))
        window = SimpleNamespace(method=lambda: "fake")
        saved = dict(routes._controllers)
        routes._controllers.clear()
        routes._controllers.update({
            "input": object(), "screen": screen, "window": window, "config": AppConfig(),
        })
        try:
            with patch.object(routes, "list_displays", AsyncMock(return_value=[])):
                response = await routes.health()
        finally:
            routes._controllers.clear()
            routes._controllers.update(saved)
        self.assertEqual(response["status"], "success")
        self.assertIn("error", response["data"]["screen"])
        self.assertIn("timed out", response["data"]["screen"]["error"])


if __name__ == "__main__":
    unittest.main()
