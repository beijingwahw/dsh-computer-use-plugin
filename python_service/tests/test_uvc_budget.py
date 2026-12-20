import asyncio
import os
import sys
import threading
import time
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock, patch

from PIL import Image

_SVC_ROOT = str(Path(__file__).resolve().parents[1])
if _SVC_ROOT not in sys.path:
    sys.path.insert(0, _SVC_ROOT)

from dsh_physical import routes, uvc as uvc_mod  # noqa: E402
from dsh_physical.errors import ErrorKind, PhysicalError  # noqa: E402
from dsh_physical.uvc import UvcConfig, UvcController, load_uvc_config_from_env  # noqa: E402


class UvcBudgetConfigTests(unittest.TestCase):
    def _load(self, **env):
        clean = {k: v for k, v in os.environ.items() if not k.startswith("DSH_PHYSICAL_")}
        clean.update(env)
        with patch.dict(os.environ, clean, clear=True):
            return load_uvc_config_from_env()

    def test_default_and_env_budget(self):
        self.assertEqual(self._load().capture_timeout_s, 10.0)
        self.assertEqual(
            self._load(DSH_PHYSICAL_UVC_CAPTURE_TIMEOUT_S="0.75").capture_timeout_s,
            0.75,
        )

    def test_invalid_budgets_are_rejected_not_clamped(self):
        for value in ("0", "-1", "nan", "inf", "not-a-number"):
            with self.subTest(value=value), self.assertRaises(ValueError):
                self._load(DSH_PHYSICAL_UVC_CAPTURE_TIMEOUT_S=value)


class _Source:
    def __init__(self, *, blocked_open=None, blocked_read=None):
        self.blocked_open = blocked_open
        self.blocked_read = blocked_read
        self.open_calls = 0
        self.read_calls = 0
        self.close_calls = 0

    def open(self):
        self.open_calls += 1
        if self.blocked_open is not None:
            self.blocked_open()

    def read(self):
        self.read_calls += 1
        if self.blocked_read is not None:
            self.blocked_read()
        return Image.new("RGB", (8, 8), (18, 52, 86))

    def close(self):
        self.close_calls += 1

    def describe(self):
        return {"backend": "fake"}


class UvcCaptureBudgetTests(unittest.IsolatedAsyncioTestCase):
    @staticmethod
    def _controller(source, timeout_s=0.1):
        return UvcController(UvcConfig(capture_timeout_s=timeout_s), source=source)

    @staticmethod
    def _blocker():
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

        return entered, release, finished, calls, blocked

    async def test_open_timeout_is_prompt_and_not_replayed(self):
        entered, release, finished, calls, blocked = self._blocker()
        src = _Source(blocked_open=blocked)
        ctrl = self._controller(src)
        try:
            started = time.monotonic()
            with self.assertRaises(asyncio.TimeoutError):
                await ctrl.open()
            self.assertLess(time.monotonic() - started, 0.25)
            self.assertEqual(calls, [1])
            self.assertEqual(src.open_calls, 1)
        finally:
            release.set()
        self.assertTrue(await asyncio.to_thread(finished.wait, 1))

    async def test_late_open_state_is_recorded_so_close_can_cleanup(self):
        entered, release, finished, calls, blocked = self._blocker()
        src = _Source(blocked_open=blocked)
        ctrl = self._controller(src)
        try:
            with self.assertRaises(asyncio.TimeoutError):
                await ctrl.open()
            self.assertTrue(entered.is_set())
            release.set()
            self.assertTrue(await asyncio.to_thread(finished.wait, 1))
            for _ in range(50):
                if ctrl._opened_at is not None:
                    break
                await asyncio.sleep(0.01)
            self.assertIsNotNone(ctrl._opened_at)
            await ctrl.close()
            self.assertEqual(src.close_calls, 1)
        finally:
            release.set()

    async def test_read_timeout_is_prompt_and_not_replayed(self):
        entered, release, finished, calls, blocked = self._blocker()
        src = _Source(blocked_read=blocked)
        ctrl = self._controller(src)
        try:
            started = time.monotonic()
            with self.assertRaises(asyncio.TimeoutError):
                await ctrl.capture()
            self.assertLess(time.monotonic() - started, 0.25)
            self.assertEqual(calls, [1])
            self.assertEqual((src.open_calls, src.read_calls), (1, 1))
        finally:
            release.set()
        self.assertTrue(await asyncio.to_thread(finished.wait, 1))

    async def test_compose_timeout_prevents_encode(self):
        entered, release, finished, calls, blocked = self._blocker()
        src = _Source()
        ctrl = self._controller(src)
        with patch.object(ctrl, "_crop_region", side_effect=lambda *_args, **_kwargs: blocked()), \
                patch.object(uvc_mod.Image.Image, "save", side_effect=AssertionError("encode must not run")) as save:
            try:
                with self.assertRaises(asyncio.TimeoutError):
                    await ctrl.capture(region={"x": 0.0, "y": 0.0, "width": 0.5, "height": 0.5})
                self.assertEqual(calls, [1])
                self.assertEqual(src.read_calls, 1)
                save.assert_not_called()
            finally:
                release.set()
        self.assertTrue(await asyncio.to_thread(finished.wait, 1))

    async def test_encode_timeout_is_prompt_and_not_replayed(self):
        entered, release, finished, calls, blocked = self._blocker()
        src = _Source()
        ctrl = self._controller(src)

        def blocked_save(*_args, **_kwargs):
            blocked()

        with patch.object(uvc_mod.Image.Image, "save", side_effect=blocked_save) as save:
            try:
                started = time.monotonic()
                with self.assertRaises(asyncio.TimeoutError):
                    await ctrl.capture()
                self.assertLess(time.monotonic() - started, 0.25)
                self.assertEqual(calls, [1])
                self.assertEqual(save.call_count, 1)
            finally:
                release.set()
        self.assertTrue(await asyncio.to_thread(finished.wait, 1))

    async def test_busy_backpressure_propagates_for_open_and_capture(self):
        src = _Source()
        ctrl = self._controller(src)
        error = PhysicalError(ErrorKind.BUSY, "executor pool queue full")
        with patch.object(uvc_mod, "run_in_bounded", AsyncMock(side_effect=error), create=True):
            with self.assertRaises(PhysicalError) as opened:
                await ctrl.open()
            with self.assertRaises(PhysicalError) as captured:
                await ctrl.capture()
        self.assertIs(opened.exception.kind, ErrorKind.BUSY)
        self.assertIs(captured.exception.kind, ErrorKind.BUSY)

    async def test_cancellation_propagates_without_replay(self):
        entered, release, finished, calls, blocked = self._blocker()
        src = _Source(blocked_read=blocked)
        ctrl = self._controller(src, timeout_s=1)
        task = asyncio.create_task(ctrl.capture())
        try:
            self.assertTrue(await asyncio.to_thread(entered.wait, 1))
            task.cancel()
            with self.assertRaises(asyncio.CancelledError):
                await task
            self.assertEqual(calls, [1])
            self.assertEqual((src.open_calls, src.read_calls), (1, 1))
        finally:
            release.set()
        self.assertTrue(await asyncio.to_thread(finished.wait, 1))

    async def test_route_maps_capture_timeout_to_action_timeout(self):
        entered, release, finished, calls, blocked = self._blocker()
        src = _Source(blocked_read=blocked)
        ctrl = self._controller(src)
        saved = dict(routes._controllers)
        routes._controllers["uvc"] = ctrl
        try:
            response = await routes.uvc_capture(routes.UvcCaptureRequest())
            self.assertEqual(response["status"], "failure")
            self.assertEqual(response["error"]["kind"], "action_timeout")
            self.assertEqual(calls, [1])
        finally:
            release.set()
            routes._controllers.clear()
            routes._controllers.update(saved)
        self.assertTrue(await asyncio.to_thread(finished.wait, 1))

    async def test_normal_capture_response_is_unchanged(self):
        src = _Source()
        ctrl = self._controller(src, timeout_s=1)
        data, extras = await ctrl.capture(want_hashes=True)
        self.assertEqual(data[:8], b"\x89PNG\r\n\x1a\n")
        self.assertEqual((extras["width"], extras["height"]), (8, 8))
        self.assertEqual(extras["source"], {"backend": "fake"})
        self.assertEqual(len(extras["dhash"]), 16)
        self.assertEqual((src.open_calls, src.read_calls), (1, 1))
