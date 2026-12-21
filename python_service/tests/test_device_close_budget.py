import asyncio
import os
import sys
import tempfile
import threading
import time
import unittest
from dataclasses import replace
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock, patch

_SVC_ROOT = str(Path(__file__).resolve().parents[1])
if _SVC_ROOT not in sys.path:
    sys.path.insert(0, _SVC_ROOT)

from dsh_physical import hid as hid_mod, server, uvc as uvc_mod  # noqa: E402
from dsh_physical.config import AppConfig, ServerConfig  # noqa: E402
from dsh_physical.errors import ErrorKind, PhysicalError  # noqa: E402
from dsh_physical.hid import HidConfig, HidController  # noqa: E402
from dsh_physical.uvc import UvcConfig, UvcController, load_uvc_config_from_env  # noqa: E402


class DeviceCloseBudgetConfigTests(unittest.TestCase):
    def _load_uvc(self, **env):
        clean = {k: v for k, v in os.environ.items() if not k.startswith("DSH_PHYSICAL_")}
        clean.update(env)
        with patch.dict(os.environ, clean, clear=True):
            return load_uvc_config_from_env()

    def _load_hid(self, **env):
        clean = {k: v for k, v in os.environ.items() if not k.startswith("DSH_PHYSICAL_")}
        clean.update(env)
        with patch.dict(os.environ, clean, clear=True):
            return hid_mod.load_hid_config_from_env()

    def test_defaults_and_env_overrides(self):
        self.assertEqual(self._load_uvc().close_timeout_s, 2.0)
        self.assertEqual(self._load_hid().close_timeout_s, 2.0)
        self.assertEqual(
            self._load_uvc(DSH_PHYSICAL_UVC_CLOSE_TIMEOUT_S="0.75").close_timeout_s,
            0.75,
        )
        self.assertEqual(
            self._load_hid(DSH_PHYSICAL_HID_CLOSE_TIMEOUT_S="0.5").close_timeout_s,
            0.5,
        )

    def test_invalid_budgets_are_rejected_not_clamped(self):
        for loader, name in (
            (self._load_uvc, "DSH_PHYSICAL_UVC_CLOSE_TIMEOUT_S"),
            (self._load_hid, "DSH_PHYSICAL_HID_CLOSE_TIMEOUT_S"),
        ):
            for value in ("0", "-1", "nan", "inf", "not-a-number"):
                with self.subTest(name=name, value=value), self.assertRaises(ValueError):
                    loader(**{name: value})


class _UvcSource:
    def __init__(self, close=None):
        self.close_calls = 0
        self._close = close

    def close(self):
        self.close_calls += 1
        if self._close is not None:
            self._close()

    def describe(self):
        return {"backend": "fake"}


class _HidTransport:
    def __init__(self, close=None):
        self.close_calls = 0
        self._close = close

    def close(self):
        self.close_calls += 1
        if self._close is not None:
            self._close()

    def describe(self):
        return {"backend": "fake"}


class DeviceCloseBudgetTests(unittest.IsolatedAsyncioTestCase):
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

    async def test_uvc_close_timeout_keeps_state_until_late_close_settles(self):
        entered, release, finished, calls, blocked = self._blocker()
        src = _UvcSource(close=blocked)
        ctrl = UvcController(UvcConfig(close_timeout_s=0.03), source=src)
        ctrl._opened_at = time.monotonic()
        try:
            started = time.monotonic()
            with self.assertRaises(asyncio.TimeoutError):
                await ctrl.close()
            self.assertLess(time.monotonic() - started, 0.25)
            self.assertEqual(calls, [1])
            self.assertIsNotNone(ctrl._opened_at)
        finally:
            release.set()
        self.assertTrue(await asyncio.to_thread(finished.wait, 1))
        for _ in range(50):
            if ctrl._opened_at is None:
                break
            await asyncio.sleep(0.01)
        self.assertIsNone(ctrl._opened_at)

    async def test_uvc_close_cancellation_keeps_state_until_late_close_settles(self):
        entered, release, finished, calls, blocked = self._blocker()
        src = _UvcSource(close=blocked)
        ctrl = UvcController(UvcConfig(close_timeout_s=1), source=src)
        ctrl._opened_at = time.monotonic()
        task = asyncio.create_task(ctrl.close())
        try:
            self.assertTrue(await asyncio.to_thread(entered.wait, 1))
            task.cancel()
            with self.assertRaises(asyncio.CancelledError):
                await task
            self.assertEqual(calls, [1])
            self.assertIsNotNone(ctrl._opened_at)
        finally:
            release.set()
        self.assertTrue(await asyncio.to_thread(finished.wait, 1))
        for _ in range(50):
            if ctrl._opened_at is None:
                break
            await asyncio.sleep(0.01)
        self.assertIsNone(ctrl._opened_at)

    async def test_uvc_close_busy_preserves_open_state(self):
        src = _UvcSource()
        ctrl = UvcController(UvcConfig(close_timeout_s=0.03), source=src)
        ctrl._opened_at = time.monotonic()
        error = PhysicalError(ErrorKind.BUSY, "executor pool queue full")
        with patch.object(uvc_mod, "run_in_bounded", AsyncMock(side_effect=error)):
            with self.assertRaises(PhysicalError) as caught:
                await ctrl.close()
        self.assertIs(caught.exception.kind, ErrorKind.BUSY)
        self.assertEqual(src.close_calls, 0)
        self.assertIsNotNone(ctrl._opened_at)

    async def test_uvc_close_normal_response_is_unchanged(self):
        src = _UvcSource()
        # This assertion covers the normal response shape.  A wider budget
        # prevents hosted Windows executor scheduling from turning it into a
        # timeout before the worker starts.
        ctrl = UvcController(UvcConfig(close_timeout_s=0.15), source=src)
        ctrl._opened_at = time.monotonic()
        self.assertEqual(await ctrl.close(), {"closed": True})
        self.assertEqual(src.close_calls, 1)
        self.assertIsNone(ctrl._opened_at)

    async def test_hid_close_timeout_holds_lock_until_late_close_settles(self):
        entered, release, finished, calls, blocked = self._blocker()
        transport = _HidTransport(close=blocked)
        ctrl = HidController(HidConfig(close_timeout_s=0.03), transport=transport)
        lock = ctrl._get_lock()
        try:
            started = time.monotonic()
            with self.assertRaises(asyncio.TimeoutError):
                await ctrl.close()
            self.assertLess(time.monotonic() - started, 0.25)
            self.assertEqual(calls, [1])
            self.assertTrue(lock.locked())
        finally:
            release.set()
        self.assertTrue(await asyncio.to_thread(finished.wait, 1))
        for _ in range(50):
            if not lock.locked():
                break
            await asyncio.sleep(0.01)
        self.assertFalse(lock.locked())

    async def test_hid_close_cancellation_holds_lock_until_late_close_settles(self):
        entered, release, finished, calls, blocked = self._blocker()
        transport = _HidTransport(close=blocked)
        ctrl = HidController(HidConfig(close_timeout_s=1), transport=transport)
        lock = ctrl._get_lock()
        task = asyncio.create_task(ctrl.close())
        try:
            self.assertTrue(await asyncio.to_thread(entered.wait, 1))
            task.cancel()
            with self.assertRaises(asyncio.CancelledError):
                await task
            self.assertEqual(calls, [1])
            self.assertTrue(lock.locked())
        finally:
            release.set()
        self.assertTrue(await asyncio.to_thread(finished.wait, 1))
        for _ in range(50):
            if not lock.locked():
                break
            await asyncio.sleep(0.01)
        self.assertFalse(lock.locked())

    async def test_hid_close_lock_contention_is_bounded_and_does_not_close(self):
        transport = _HidTransport()
        ctrl = HidController(HidConfig(close_timeout_s=0.03), transport=transport)
        lock = ctrl._get_lock()
        await lock.acquire()
        try:
            started = time.monotonic()
            with self.assertRaises(asyncio.TimeoutError):
                await ctrl.close()
            self.assertLess(time.monotonic() - started, 0.25)
            self.assertEqual(transport.close_calls, 0)
            self.assertTrue(lock.locked())
        finally:
            lock.release()

    async def test_hid_close_busy_releases_lock_without_native_close(self):
        transport = _HidTransport()
        ctrl = HidController(HidConfig(close_timeout_s=0.03), transport=transport)
        lock = ctrl._get_lock()
        error = PhysicalError(ErrorKind.BUSY, "executor pool queue full")
        with patch.object(hid_mod, "run_in_bounded", AsyncMock(side_effect=error)):
            with self.assertRaises(PhysicalError) as caught:
                await ctrl.close()
        self.assertIs(caught.exception.kind, ErrorKind.BUSY)
        self.assertEqual(transport.close_calls, 0)
        self.assertFalse(lock.locked())

    async def test_hid_close_native_error_releases_lock(self):
        transport = _HidTransport(close=Mock(side_effect=OSError("close failed")))
        ctrl = HidController(HidConfig(close_timeout_s=0.03), transport=transport)
        lock = ctrl._get_lock()
        with self.assertRaises(OSError):
            await ctrl.close()
        self.assertEqual(transport.close_calls, 1)
        self.assertFalse(lock.locked())

    async def test_hid_close_normal_response_is_unchanged(self):
        transport = _HidTransport()
        # This assertion covers the normal response shape.  A wider budget
        # prevents hosted Windows executor scheduling from turning it into a
        # timeout before the worker starts.
        ctrl = HidController(HidConfig(close_timeout_s=0.15), transport=transport)
        lock = ctrl._get_lock()
        result = await ctrl.close()
        self.assertEqual(result, {"closed": True, "transport": {"backend": "fake"}})
        self.assertEqual(transport.close_calls, 1)
        self.assertFalse(lock.locked())

    async def test_lifespan_continues_shutdown_after_device_close_timeouts(self):
        events = []
        input_ctrl = SimpleNamespace(release_all_holds=AsyncMock())
        android = SimpleNamespace(
            close=lambda: events.append(("android",)),
            grab_frame=lambda *_args, **_kwargs: None,
        )
        uvc = SimpleNamespace(close=AsyncMock(side_effect=asyncio.TimeoutError))
        hid = SimpleNamespace(close=AsyncMock(side_effect=asyncio.TimeoutError))
        config = replace(AppConfig(), server=replace(AppConfig().server, transport="tcp"))
        with tempfile.TemporaryDirectory() as tmp, patch.multiple(
            server,
            ensure_key=lambda _path: b"k" * 32,
            InputController=lambda _actions: input_ctrl,
            AndroidController=lambda _config: android,
            ScreenCapture=lambda *_a, **_kw: SimpleNamespace(),
            UIFunnel=lambda _config: SimpleNamespace(),
            WindowManager=lambda _config, **_kwargs: SimpleNamespace(),
            UvcController=lambda _config: uvc,
            HidController=lambda _config: hid,
        ), patch.object(
            server.executors_module, "startup", side_effect=lambda _config: {},
        ), patch.object(
            server.executors_module, "shutdown_all",
            side_effect=lambda *_a, **_kw: events.append(("executors",)),
        ), patch.object(server.shm_module, "cleanup_all"):
            app = server.create_app(config)
            async with app.router.lifespan_context(app):
                pass
        self.assertIn(("executors",), events)
