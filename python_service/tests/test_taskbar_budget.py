import asyncio
import sys
import threading
import time
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

_SVC_ROOT = str(Path(__file__).resolve().parents[1])
if _SVC_ROOT not in sys.path:
    sys.path.insert(0, _SVC_ROOT)

from dsh_physical import routes  # noqa: E402
from dsh_physical.errors import ErrorKind, PhysicalError  # noqa: E402
from dsh_physical.executors import SCREEN_POOL  # noqa: E402


class TaskbarBudgetTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.saved = dict(routes._controllers)
        routes._controllers.clear()
        self.config = SimpleNamespace(
            screenshot=SimpleNamespace(display_timeout_s=0.03),
        )
        self.screen = SimpleNamespace(capture=AsyncMock(return_value=(None, {})))
        routes._controllers.update({"config": self.config, "screen": self.screen})

    def tearDown(self):
        routes._controllers.clear()
        routes._controllers.update(self.saved)

    async def test_probe_runs_off_event_loop_and_uses_display_budget(self):
        probe_threads = []
        note = {"auto_hide": True, "visible": False}

        def probe():
            probe_threads.append(threading.get_ident())
            return note

        real_bounded = routes.run_in_bounded
        with patch.object(routes, "hidden_taskbar_note", side_effect=probe) as hidden, \
                patch.object(routes, "run_in_bounded", new=AsyncMock(wraps=real_bounded)) as bounded:
            response = await routes.take_screenshot(routes.ScreenshotRequest())
        self.assertEqual(response["status"], "success")
        self.assertEqual(response["data"]["taskbar"], note)
        self.assertNotEqual(probe_threads[0], threading.get_ident())
        bounded.assert_awaited_once_with(SCREEN_POOL, hidden, timeout_s=0.03)
        self.screen.capture.assert_awaited_once()

    async def test_blocked_probe_times_out_and_screenshot_continues(self):
        entered, release, finished = threading.Event(), threading.Event(), threading.Event()
        calls = []

        def blocked():
            calls.append(1)
            entered.set()
            try:
                if not release.wait(1):
                    raise RuntimeError("test barrier timed out")
            finally:
                finished.set()

        with patch.object(routes, "hidden_taskbar_note", side_effect=blocked):
            try:
                started = time.monotonic()
                response = await routes.take_screenshot(routes.ScreenshotRequest())
                elapsed = time.monotonic() - started
                self.assertLess(elapsed, 0.25)
                self.assertEqual(response["status"], "success")
                self.assertNotIn("taskbar", response["data"])
                self.assertEqual(calls, [1])
                self.screen.capture.assert_awaited_once()
            finally:
                release.set()
        self.assertTrue(await asyncio.to_thread(finished.wait, 1))

    async def test_busy_probe_fails_open_and_screenshot_continues(self):
        error = PhysicalError(ErrorKind.BUSY, "executor pool queue full")
        with patch.object(routes, "run_in_bounded", AsyncMock(side_effect=error)):
            response = await routes.take_screenshot(routes.ScreenshotRequest())
        self.assertEqual(response["status"], "success")
        self.assertNotIn("taskbar", response["data"])
        self.screen.capture.assert_awaited_once()

    async def test_unexpected_probe_error_fails_open_and_screenshot_continues(self):
        with patch.object(routes, "run_in_bounded", AsyncMock(side_effect=RuntimeError("probe failed"))):
            response = await routes.take_screenshot(routes.ScreenshotRequest())
        self.assertEqual(response["status"], "success")
        self.assertNotIn("taskbar", response["data"])
        self.screen.capture.assert_awaited_once()

    async def test_cancellation_propagates_and_screenshot_does_not_start(self):
        with patch.object(routes, "run_in_bounded", AsyncMock(side_effect=asyncio.CancelledError)):
            with self.assertRaises(asyncio.CancelledError):
                await routes.take_screenshot(routes.ScreenshotRequest())
        self.screen.capture.assert_not_awaited()

    async def test_normal_note_and_absence_keep_response_shape(self):
        note = {"auto_hide": True, "visible": False}
        with patch.object(routes, "hidden_taskbar_note", return_value=note):
            response = await routes.take_screenshot(routes.ScreenshotRequest())
        self.assertEqual(response["data"]["taskbar"], note)

        self.screen.capture.reset_mock()
        with patch.object(routes, "hidden_taskbar_note", return_value=None):
            response = await routes.take_screenshot(routes.ScreenshotRequest())
        self.assertNotIn("taskbar", response["data"])
        self.screen.capture.assert_awaited_once()

    async def test_parameterized_capture_skips_taskbar_probe(self):
        for request in (
            routes.ScreenshotRequest(display=0),
            routes.ScreenshotRequest(surface="host:0"),
        ):
            with self.subTest(display=request.display, surface=request.surface):
                self.screen.capture.reset_mock()
                with patch.object(routes, "hidden_taskbar_note") as hidden, \
                        patch.object(routes, "run_in_bounded", AsyncMock()) as bounded:
                    response = await routes.take_screenshot(request)
                self.assertEqual(response["status"], "success")
                self.assertNotIn("taskbar", response["data"])
                hidden.assert_not_called()
                bounded.assert_not_called()
                self.screen.capture.assert_awaited_once()
