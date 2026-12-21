import asyncio
import sys
import threading
import time
import types
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, Mock, patch

from PIL import Image

_SVC_ROOT = str(Path(__file__).resolve().parents[1])
if _SVC_ROOT not in sys.path:
    sys.path.insert(0, _SVC_ROOT)

from dsh_physical import routes, screen  # noqa: E402
from dsh_physical.config import ActionConfig, ScreenshotConfig  # noqa: E402
from dsh_physical import atomic as dsh_atomic  # noqa: E402
from dsh_physical import input as dsh_input  # noqa: E402
from dsh_physical.input import InputController  # noqa: E402
from dsh_physical.errors import ErrorKind, PhysicalError  # noqa: E402
from dsh_physical.screen import ScreenCapture  # noqa: E402


class WaitBudgetRequestTests(unittest.TestCase):
    def test_default_request_budgets(self):
        self.assertEqual(routes.WaitStableRequest().timeout_ms, 15_000)
        self.assertEqual(routes.WaitChangeRequest().timeout_ms, 5_000)
        self.assertEqual(routes.WaitChangeRequest().request_timeout_ms, 15_000)

    def test_invalid_request_budgets_are_rejected(self):
        from pydantic import ValidationError

        for model, field in (
            (routes.WaitStableRequest, "timeout_ms"),
            (routes.WaitChangeRequest, "request_timeout_ms"),
        ):
            for value in (0, -1, 1.5, "100", True):
                with self.subTest(model=model.__name__, field=field, value=value), \
                        self.assertRaises(ValidationError):
                    model(**{field: value})


class WaitCaptureBudgetTests(unittest.IsolatedAsyncioTestCase):
    async def test_wait_stable_adaptive_poll_reaches_second_capture_before_ceiling(self):
        ctrl = ScreenCapture(ScreenshotConfig(capture_timeout_s=0.5, transport="base64"))
        calls = []

        def capture(*_args, **_kwargs):
            calls.append(time.monotonic())
            return Image.new("RGB", (8, 8), (18, 52, 86))

        ctrl._capture_image = capture
        started = time.monotonic()
        result = await ctrl.wait_stable(poll_ms=150, max_wait_ms=500)
        elapsed = time.monotonic() - started
        self.assertTrue(result["stable"])
        self.assertEqual(len(calls), 2)
        self.assertLess(elapsed, 0.1)

    async def test_wait_stable_first_capture_timeout_is_prompt_and_not_replayed(self):
        entered, release, finished = threading.Event(), threading.Event(), threading.Event()
        calls = []

        def blocked(*_args, **_kwargs):
            calls.append(1)
            entered.set()
            try:
                if not release.wait(1):
                    raise RuntimeError("test barrier timed out")
                return Image.new("RGB", (8, 8))
            finally:
                finished.set()

        ctrl = ScreenCapture(ScreenshotConfig(capture_timeout_s=0.03, transport="base64"))
        ctrl._capture_image = blocked
        try:
            started = time.monotonic()
            with self.assertRaises(asyncio.TimeoutError):
                await ctrl.wait_stable(poll_ms=20, max_wait_ms=1000)
            self.assertLess(time.monotonic() - started, 0.25)
            self.assertEqual(calls, [1])
        finally:
            release.set()
        self.assertTrue(await asyncio.to_thread(finished.wait, 1))

    async def test_wait_stable_poll_capture_uses_remaining_budget(self):
        entered, release, finished = threading.Event(), threading.Event(), threading.Event()
        calls = []

        def capture(*_args, **_kwargs):
            calls.append(1)
            if len(calls) == 1:
                return Image.new("RGB", (8, 8), (18, 52, 86))
            entered.set()
            try:
                if not release.wait(1):
                    raise RuntimeError("test barrier timed out")
                return Image.new("RGB", (8, 8), (18, 52, 86))
            finally:
                finished.set()

        ctrl = ScreenCapture(ScreenshotConfig(capture_timeout_s=1, transport="base64"))
        ctrl._capture_image = capture
        try:
            started = time.monotonic()
            with self.assertRaises(asyncio.TimeoutError):
                await ctrl.wait_stable(poll_ms=20, max_wait_ms=80)
            elapsed = time.monotonic() - started
            self.assertGreaterEqual(elapsed, 0.05)
            self.assertLess(elapsed, 0.3)
            self.assertEqual(calls, [1, 1])
        finally:
            release.set()
        self.assertTrue(await asyncio.to_thread(finished.wait, 1))

    async def test_wait_change_capture_timeout_is_prompt_and_not_replayed(self):
        entered, release, finished = threading.Event(), threading.Event(), threading.Event()
        calls = []

        def blocked(*_args, **_kwargs):
            calls.append(1)
            entered.set()
            try:
                if not release.wait(1):
                    raise RuntimeError("test barrier timed out")
                return Image.new("RGB", (8, 8))
            finally:
                finished.set()

        ctrl = ScreenCapture(ScreenshotConfig(capture_timeout_s=0.03, transport="base64"))
        ctrl._capture_image = blocked
        try:
            with self.assertRaises(asyncio.TimeoutError):
                await ctrl.wait_change(reference_dhash="0000000000000000", timeout_ms=1000, poll_ms=20)
            self.assertEqual(calls, [1])
        finally:
            release.set()
        self.assertTrue(await asyncio.to_thread(finished.wait, 1))

    async def test_wait_change_late_capture_timeout_returns_last_quiet_frame(self):
        entered, release, finished = threading.Event(), threading.Event(), threading.Event()
        calls = []
        frame = Image.new("RGB", (8, 8), (18, 52, 86))

        def capture(*_args, **_kwargs):
            calls.append(1)
            if len(calls) == 1:
                return frame
            entered.set()
            try:
                if not release.wait(1):
                    raise RuntimeError("test barrier timed out")
                return frame
            finally:
                finished.set()

        ctrl = ScreenCapture(ScreenshotConfig(capture_timeout_s=0.03, transport="base64"))
        ctrl._capture_image = capture
        try:
            result = await ctrl.wait_change(
                reference_dhash="0000000000000000", timeout_ms=1000, poll_ms=20,
            )
            self.assertFalse(result["changed"])
            self.assertEqual(calls, [1, 1])
            self.assertTrue(await asyncio.to_thread(entered.wait, 1))
        finally:
            release.set()
        self.assertTrue(await asyncio.to_thread(finished.wait, 1))

    async def test_busy_backpressure_propagates_for_both_waits(self):
        ctrl = ScreenCapture(ScreenshotConfig(capture_timeout_s=0.03, transport="base64"))
        error = PhysicalError(ErrorKind.BUSY, "executor pool queue full")
        with patch.object(screen, "run_in_bounded", AsyncMock(side_effect=error)):
            with self.assertRaises(PhysicalError) as stable:
                await ctrl.wait_stable(poll_ms=20, max_wait_ms=100)
            with self.assertRaises(PhysicalError) as changed:
                await ctrl.wait_change(reference_dhash="0000000000000000", timeout_ms=100, poll_ms=20)
        self.assertIs(stable.exception.kind, ErrorKind.BUSY)
        self.assertIs(changed.exception.kind, ErrorKind.BUSY)

    async def test_cancellation_propagates_without_replay(self):
        entered, release, finished = threading.Event(), threading.Event(), threading.Event()
        calls = []

        def blocked(*_args, **_kwargs):
            calls.append(1)
            entered.set()
            try:
                if not release.wait(1):
                    raise RuntimeError("test barrier timed out")
                return Image.new("RGB", (8, 8))
            finally:
                finished.set()

        ctrl = ScreenCapture(ScreenshotConfig(capture_timeout_s=1, transport="base64"))
        ctrl._capture_image = blocked
        task = asyncio.create_task(ctrl.wait_stable(poll_ms=20, max_wait_ms=1000))
        try:
            self.assertTrue(await asyncio.to_thread(entered.wait, 1))
            task.cancel()
            with self.assertRaises(asyncio.CancelledError):
                await task
            self.assertEqual(calls, [1])
        finally:
            release.set()
        self.assertTrue(await asyncio.to_thread(finished.wait, 1))

    async def test_routes_map_total_budget_to_action_timeout(self):
        async def blocked_wait(**_kwargs):
            await asyncio.sleep(1)
            return {}

        screen_ctrl = types.SimpleNamespace(wait_stable=blocked_wait, wait_change=blocked_wait)
        saved = dict(routes._controllers)
        routes._controllers.clear()
        routes._controllers["screen"] = screen_ctrl
        try:
            stable = await routes.wait_stable(routes.WaitStableRequest(timeout_ms=30))
            changed = await routes.wait_change(routes.WaitChangeRequest(request_timeout_ms=30))
        finally:
            routes._controllers.clear()
            routes._controllers.update(saved)
        self.assertEqual(stable["status"], "failure")
        self.assertEqual(stable["error"]["kind"], "action_timeout")
        self.assertEqual(changed["status"], "failure")
        self.assertEqual(changed["error"]["kind"], "action_timeout")


class AtomicSettleOwnershipTests(unittest.IsolatedAsyncioTestCase):
    async def test_direct_action_keeps_compatibility_pause(self):
        ctrl = InputController(ActionConfig(pause_after_action_ms=17))
        with patch.object(dsh_input.asyncio, "sleep", new_callable=AsyncMock) as sleep:
            await ctrl._post_action_pause()
        sleep.assert_awaited_once_with(0.017)

    async def test_atomic_action_does_not_pay_direct_pause_twice(self):
        """The atomic route owns post-dispatch settling and elides fixed input sleep."""
        screen_ctrl = types.SimpleNamespace(
            capture=AsyncMock(return_value=(None, {})),
            wait_stable=AsyncMock(return_value={"stable": True, "dhash": None}),
        )
        ctrl = InputController(ActionConfig(pause_after_action_ms=125))
        ctrl._screen_size = (1000, 1000)
        ctrl.get_screen_size = AsyncMock(return_value=(1000, 1000))
        fake = types.SimpleNamespace(click=Mock())
        with patch.object(dsh_input, "_io_lock", asyncio.Lock()), \
             patch.object(dsh_input, "_get_pyautogui", return_value=fake), \
             patch.object(dsh_input.asyncio, "sleep", new_callable=AsyncMock) as sleep:
            await dsh_atomic.run_atomic_action(
                screen_ctrl, ctrl, "click_mouse", {"x": 0.5, "y": 0.5},
            )
        sleep.assert_not_awaited()
        fake.click.assert_called_once_with(500, 500, button="left", _pause=False)
        screen_ctrl.wait_stable.assert_awaited_once()


if __name__ == "__main__":
    unittest.main()
