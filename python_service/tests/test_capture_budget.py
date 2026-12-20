import asyncio
import os
import sys
import tempfile
import threading
import time
import types
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, patch

from PIL import Image

_SVC_ROOT = str(Path(__file__).resolve().parents[1])
if _SVC_ROOT not in sys.path:
    sys.path.insert(0, _SVC_ROOT)

from dsh_physical import routes, shm, screen  # noqa: E402
from dsh_physical.config import ScreenshotConfig, load_config_from_env  # noqa: E402
from dsh_physical.errors import ErrorKind, PhysicalError  # noqa: E402
from dsh_physical.screen import ScreenCapture  # noqa: E402


class CaptureBudgetConfigTests(unittest.TestCase):
    def _load(self, **env):
        clean = {k: v for k, v in os.environ.items() if not k.startswith("DSH_PHYSICAL_")}
        clean.update(env)
        with patch.dict(os.environ, clean, clear=True):
            return load_config_from_env().screenshot

    def test_default_and_env_budget(self):
        self.assertEqual(self._load().capture_timeout_s, 10.0)
        self.assertEqual(self._load(DSH_PHYSICAL_CAPTURE_TIMEOUT_S="0.75").capture_timeout_s, 0.75)

    def test_invalid_budgets_are_rejected_not_clamped(self):
        for value in ("0", "-1", "nan", "inf", "not-a-number"):
            with self.subTest(value=value), self.assertRaises(ValueError):
                self._load(DSH_PHYSICAL_CAPTURE_TIMEOUT_S=value)


class CaptureBudgetTests(unittest.IsolatedAsyncioTestCase):
    async def test_capture_timeout_is_prompt_and_never_replays(self):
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
                await ctrl.capture(meta_only=True)
            elapsed = time.monotonic() - started
            self.assertLess(elapsed, 0.25)
            self.assertEqual(calls, [1])
        finally:
            release.set()
        self.assertTrue(await asyncio.to_thread(finished.wait, 1))

    async def test_capture_png_bytes_timeout_is_prompt_and_never_replays(self):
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
                await ctrl.capture_png_bytes()
            self.assertEqual(calls, [1])
        finally:
            release.set()
        self.assertTrue(await asyncio.to_thread(finished.wait, 1))

    async def test_busy_backpressure_propagates(self):
        ctrl = ScreenCapture(ScreenshotConfig(capture_timeout_s=0.03, transport="base64"))
        error = PhysicalError(ErrorKind.BUSY, "executor pool queue full")
        with patch.object(screen, "run_in_bounded", AsyncMock(side_effect=error)):
            with self.assertRaises(PhysicalError) as caught:
                await ctrl.capture(meta_only=True)
        self.assertIs(caught.exception.kind, ErrorKind.BUSY)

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
        task = asyncio.create_task(ctrl.capture(meta_only=True))
        try:
            self.assertTrue(await asyncio.to_thread(entered.wait, 1))
            task.cancel()
            with self.assertRaises(asyncio.CancelledError):
                await task
            self.assertEqual(calls, [1])
        finally:
            release.set()
        self.assertTrue(await asyncio.to_thread(finished.wait, 1))

    async def test_late_handle_is_released_after_store_timeout(self):
        shm.cleanup_all()
        with tempfile.TemporaryDirectory() as directory:
            cfg = ScreenshotConfig(
                transport="mmap-file", mmap_dir=directory, capture_timeout_s=0.2,
            )
            ctrl = ScreenCapture(cfg)
            ctrl._capture_image = lambda *_args, **_kwargs: Image.new("RGB", (8, 8), (18, 52, 86))
            entered, release, finished = threading.Event(), threading.Event(), threading.Event()
            handles = []
            real_make_handle = screen.make_handle

            def blocked_make_handle(*args, **kwargs):
                handle = real_make_handle(*args, **kwargs)
                handles.append(handle)
                entered.set()
                try:
                    if not release.wait(1):
                        raise RuntimeError("test barrier timed out")
                    return handle
                finally:
                    finished.set()

            try:
                with patch.object(screen, "make_handle", side_effect=blocked_make_handle):
                    with self.assertRaises(asyncio.TimeoutError):
                        await ctrl.capture(format="png")
                    self.assertTrue(entered.is_set())
                    self.assertEqual(len(handles), 1)
                    self.assertIn(handles[0].name, shm._active_handles)
                    release.set()
                    self.assertTrue(await asyncio.to_thread(finished.wait, 1))
                    for _ in range(50):
                        if handles[0].name not in shm._active_handles:
                            break
                        await asyncio.sleep(0.01)
                    self.assertNotIn(handles[0].name, shm._active_handles)
                    self.assertFalse(os.path.exists(handles[0].name))
            finally:
                release.set()
                shm.cleanup_all()

    async def test_successful_capture_handle_lives_until_explicit_release(self):
        shm.cleanup_all()
        with tempfile.TemporaryDirectory() as directory:
            cfg = ScreenshotConfig(
                transport="mmap-file", mmap_dir=directory, capture_timeout_s=1,
            )
            ctrl = ScreenCapture(cfg)
            ctrl._capture_image = lambda *_args, **_kwargs: Image.new("RGB", (8, 8), (18, 52, 86))
            try:
                handle, _extras = await ctrl.capture(format="png")
                self.assertIsNotNone(handle)
                self.assertIn(handle.name, shm._active_handles)
                self.assertTrue(os.path.exists(handle.name))
                shm.release_by_name(handle.name)
                self.assertNotIn(handle.name, shm._active_handles)
                self.assertFalse(os.path.exists(handle.name))
            finally:
                shm.cleanup_all()

    async def test_get_ui_tree_propagates_capture_timeout(self):
        entered, release, finished = threading.Event(), threading.Event(), threading.Event()

        def blocked(*_args, **_kwargs):
            entered.set()
            try:
                if not release.wait(1):
                    raise RuntimeError("test barrier timed out")
                return Image.new("RGB", (8, 8))
            finally:
                finished.set()

        ctrl = ScreenCapture(ScreenshotConfig(capture_timeout_s=0.03, transport="base64"))
        ctrl._capture_image = blocked
        funnel = types.SimpleNamespace(extract=AsyncMock(side_effect=AssertionError("funnel must not run")))
        saved = dict(routes._controllers)
        routes._controllers.clear()
        routes._controllers.update({"screen": ctrl, "funnel": funnel})
        try:
            response = await routes.get_ui_tree(routes.UiTreeRequest(source="ocr", funnel_ceiling="L2"))
            self.assertEqual(response["status"], "failure")
            self.assertEqual(response["error"]["kind"], "action_timeout")
            funnel.extract.assert_not_called()
        finally:
            release.set()
            routes._controllers.clear()
            routes._controllers.update(saved)
        self.assertTrue(await asyncio.to_thread(finished.wait, 1))

    async def test_take_screenshot_route_maps_capture_timeout_to_action_timeout(self):
        entered, release, finished = threading.Event(), threading.Event(), threading.Event()

        def blocked(*_args, **_kwargs):
            entered.set()
            try:
                if not release.wait(1):
                    raise RuntimeError("test barrier timed out")
                return Image.new("RGB", (8, 8))
            finally:
                finished.set()

        ctrl = ScreenCapture(ScreenshotConfig(capture_timeout_s=0.03, transport="base64"))
        ctrl._capture_image = blocked
        config = types.SimpleNamespace(screenshot=types.SimpleNamespace(capture_timeout_s=0.03))
        saved = dict(routes._controllers)
        routes._controllers.clear()
        routes._controllers.update({"screen": ctrl, "config": config})
        try:
            with patch.object(routes, "hidden_taskbar_note", return_value=None):
                response = await routes.take_screenshot(routes.ScreenshotRequest(meta_only=True))
            self.assertEqual(response["status"], "failure")
            self.assertEqual(response["error"]["kind"], "action_timeout")
        finally:
            release.set()
            routes._controllers.clear()
            routes._controllers.update(saved)
        self.assertTrue(await asyncio.to_thread(finished.wait, 1))


if __name__ == "__main__":
    unittest.main()
