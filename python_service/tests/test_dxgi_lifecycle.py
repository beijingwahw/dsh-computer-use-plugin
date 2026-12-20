"""DXGI grabber shutdown barrier and bounded-close regressions."""
import asyncio
import os
import sys
import threading
import time
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, Mock, patch

_SVC_ROOT = str(Path(__file__).resolve().parents[1])
if _SVC_ROOT not in sys.path:
    sys.path.insert(0, _SVC_ROOT)

from PIL import Image  # noqa: E402

from dsh_physical import dxgi_capture as dc  # noqa: E402
from dsh_physical import screen as screen_mod  # noqa: E402
from dsh_physical.config import ScreenshotConfig, load_config_from_env  # noqa: E402
from dsh_physical.errors import ErrorKind, PhysicalError  # noqa: E402


class _Session:
    def __init__(self, grab=None):
        self.width = 32
        self.height = 24
        self.close_calls = 0
        self._grab = grab

    def grab(self, timeout_ms):
        if self._grab is not None:
            return self._grab(timeout_ms)
        return Image.new("RGB", (self.width, self.height)), {"backend": "fake"}

    def close(self):
        self.close_calls += 1


class DxgiLifecycleTests(unittest.IsolatedAsyncioTestCase):
    @staticmethod
    def _assert_invalid_state(call):
        with unittest.TestCase().assertRaises(PhysicalError) as caught:
            call()
        if caught.exception.kind is not ErrorKind.INVALID_STATE:
            raise AssertionError(f"expected INVALID_STATE, got {caught.exception.kind}")

    async def test_grab_after_close_is_rejected_without_session_create(self):
        grabber = dc.DxgiDuplicationGrabber()
        with patch.object(dc._DxgiSession, "create") as create:
            self.assertTrue(grabber.close(timeout_s=0.01))
            self._assert_invalid_state(grabber.grab)
            create.assert_not_called()
        self.assertFalse(grabber.stats()["alive"])

    async def test_close_during_native_grab_is_bounded_and_late_session_closes(self):
        entered = threading.Event()
        release = threading.Event()
        image = Image.new("RGB", (8, 8))
        result = {}
        errors = {}

        def native_grab(_timeout_ms):
            entered.set()
            if not release.wait(1):
                raise RuntimeError("test barrier timed out")
            return image, {"backend": "fake"}

        session = _Session(native_grab)
        grabber = dc.DxgiDuplicationGrabber()
        close_result = []

        def run_grab():
            try:
                result["value"] = grabber.grab()
            except BaseException as exc:  # pragma: no cover - asserted below
                errors["error"] = exc

        def run_close():
            close_result.append(grabber.close(timeout_s=0.03))

        with patch.object(dc._DxgiSession, "create", return_value=session):
            grabbing = threading.Thread(target=run_grab, daemon=True)
            closing = threading.Thread(target=run_close, daemon=True)
            grabbing.start()
            self.assertTrue(await asyncio.to_thread(entered.wait, 1))
            started = time.monotonic()
            closing.start()
            closing.join(0.2)
            blocked = closing.is_alive()
            elapsed = time.monotonic() - started
            release.set()
            await asyncio.to_thread(grabbing.join, 1)
            await asyncio.to_thread(closing.join, 1)
        self.assertFalse(blocked, "close must not wait indefinitely for native grab")
        self.assertLess(elapsed, 0.25)
        self.assertEqual(close_result, [False])
        self.assertNotIn("error", errors)
        self.assertIs(result["value"][0], image)
        self.assertEqual(session.close_calls, 1)
        self.assertFalse(grabber.stats()["alive"])

    async def test_same_lock_waiter_rechecks_close_before_session_create(self):
        grabber = dc.DxgiDuplicationGrabber()
        lock = grabber._lock
        lock.acquire()
        errors = []
        close_result = []

        def run_grab():
            try:
                grabber.grab()
            except BaseException as exc:  # pragma: no cover - asserted below
                errors.append(exc)

        def run_close():
            close_result.append(grabber.close(timeout_s=0.03))

        with patch.object(dc._DxgiSession, "create") as create:
            grabbing = threading.Thread(target=run_grab, daemon=True)
            closing = threading.Thread(target=run_close, daemon=True)
            grabbing.start()
            await asyncio.sleep(0)
            closing.start()
            closing.join(0.2)
            blocked = closing.is_alive()
            lock.release()
            await asyncio.to_thread(grabbing.join, 1)
            await asyncio.to_thread(closing.join, 1)
        self.assertFalse(blocked)
        self.assertEqual(close_result, [False])
        self.assertEqual(len(errors), 1)
        self.assertIsInstance(errors[0], PhysicalError)
        self.assertIs(errors[0].kind, ErrorKind.INVALID_STATE)
        create.assert_not_called()

    async def test_access_lost_after_close_request_does_not_recreate_session(self):
        entered = threading.Event()
        release = threading.Event()
        errors = []

        def native_grab(_timeout_ms):
            entered.set()
            if not release.wait(1):
                raise RuntimeError("test barrier timed out")
            raise dc._AccessLost("simulated")

        session = _Session(native_grab)
        grabber = dc.DxgiDuplicationGrabber()
        close_result = []

        def run_grab():
            try:
                grabber.grab()
            except BaseException as exc:  # pragma: no cover - asserted below
                errors.append(exc)

        def run_close():
            close_result.append(grabber.close(timeout_s=0.03))

        with patch.object(dc._DxgiSession, "create", return_value=session) as create:
            grabbing = threading.Thread(target=run_grab, daemon=True)
            closing = threading.Thread(target=run_close, daemon=True)
            grabbing.start()
            self.assertTrue(await asyncio.to_thread(entered.wait, 1))
            closing.start()
            closing.join(0.2)
            release.set()
            await asyncio.to_thread(grabbing.join, 1)
            await asyncio.to_thread(closing.join, 1)
        self.assertEqual(create.call_count, 1)
        self.assertEqual(close_result, [False])
        self.assertEqual(len(errors), 1)
        self.assertIsInstance(errors[0], PhysicalError)
        self.assertIs(errors[0].kind, ErrorKind.INVALID_STATE)
        self.assertEqual(session.close_calls, 1)
        self.assertFalse(grabber.stats()["alive"])

    async def test_normal_grab_and_close_are_unchanged(self):
        session = _Session()
        grabber = dc.DxgiDuplicationGrabber()
        with patch.object(dc._DxgiSession, "create", return_value=session) as create:
            image, meta = grabber.grab()
            self.assertEqual(image.size, (32, 24))
            self.assertEqual(meta, {"backend": "fake"})
            self.assertTrue(grabber.stats()["alive"])
            self.assertTrue(grabber.close(timeout_s=0.01))
            self.assertTrue(grabber.close(timeout_s=0.01))
        self.assertEqual(create.call_count, 1)
        self.assertEqual(session.close_calls, 1)
        self.assertFalse(grabber.stats()["alive"])

    async def test_screen_capture_close_requests_barrier_before_pool_submission(self):
        grabber = Mock()
        grabber.close.return_value = True
        ctrl = screen_mod.ScreenCapture(ScreenshotConfig(close_timeout_s=0.05))
        ctrl._dxgi_used = True

        async def bounded(*_args, **_kwargs):
            grabber.request_close.assert_called_once_with()
            _args[1]()
            return True

        with patch.object(dc, "get_grabber", return_value=grabber), \
             patch.object(screen_mod, "run_in_if_idle_bounded", side_effect=bounded):
            self.assertEqual(await ctrl.close(), {"closed": True})
        grabber.close.assert_called_once_with(timeout_s=0.05)

    async def test_screen_capture_close_busy_returns_closed_false(self):
        grabber = Mock()
        ctrl = screen_mod.ScreenCapture(ScreenshotConfig(close_timeout_s=0.05))
        ctrl._dxgi_used = True
        error = PhysicalError(ErrorKind.BUSY, "executor pool busy")
        with patch.object(dc, "get_grabber", return_value=grabber), \
             patch.object(screen_mod, "run_in_if_idle_bounded", AsyncMock(side_effect=error)):
            self.assertEqual(await ctrl.close(), {"closed": False})
        grabber.request_close.assert_called_once_with()
        grabber.close.assert_not_called()


class DxgiCloseConfigTests(unittest.TestCase):
    def _load(self, **env):
        clean = {k: v for k, v in os.environ.items() if not k.startswith("DSH_PHYSICAL_")}
        clean.update(env)
        with patch.dict(os.environ, clean, clear=True):
            return load_config_from_env().screenshot

    def test_default_and_env_budget(self):
        self.assertEqual(self._load().close_timeout_s, 2.0)
        self.assertEqual(
            self._load(DSH_PHYSICAL_SCREEN_CLOSE_TIMEOUT_S="0.75").close_timeout_s,
            0.75,
        )

    def test_invalid_budgets_are_rejected_not_clamped(self):
        for value in ("0", "-1", "nan", "inf", "not-a-number"):
            with self.subTest(value=value), self.assertRaises(ValueError):
                self._load(DSH_PHYSICAL_SCREEN_CLOSE_TIMEOUT_S=value)
