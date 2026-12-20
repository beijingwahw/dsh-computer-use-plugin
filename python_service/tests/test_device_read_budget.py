import asyncio
import os
import sys
import threading
import time
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock, patch

_SVC_ROOT = str(Path(__file__).resolve().parents[1])
if _SVC_ROOT not in sys.path:
    sys.path.insert(0, _SVC_ROOT)

from dsh_physical import routes  # noqa: E402
from dsh_physical.config import AppConfig, DeviceReadConfig, load_config_from_env  # noqa: E402
from dsh_physical.errors import ErrorKind, PhysicalError  # noqa: E402


class DeviceReadBudgetConfigTests(unittest.TestCase):
    def _load(self, **env):
        clean = {k: v for k, v in os.environ.items() if not k.startswith("DSH_PHYSICAL_")}
        clean.update(env)
        with patch.dict(os.environ, clean, clear=True):
            return load_config_from_env().device_reads

    def test_defaults_and_env_overrides(self):
        cfg = self._load()
        self.assertEqual(cfg.device_inventory_timeout_s, 15.0)
        self.assertEqual(cfg.audio_timeout_s, 5.0)
        cfg = self._load(
            DSH_PHYSICAL_DEVICE_INVENTORY_TIMEOUT_S="0.75",
            DSH_PHYSICAL_AUDIO_TIMEOUT_S="0.5",
        )
        self.assertEqual(cfg.device_inventory_timeout_s, 0.75)
        self.assertEqual(cfg.audio_timeout_s, 0.5)

    def test_invalid_budgets_are_rejected_not_clamped(self):
        for name in ("DSH_PHYSICAL_DEVICE_INVENTORY_TIMEOUT_S", "DSH_PHYSICAL_AUDIO_TIMEOUT_S"):
            for value in ("0", "-1", "nan", "inf", "not-a-number"):
                with self.subTest(name=name, value=value), self.assertRaises(ValueError):
                    self._load(**{name: value})


class DeviceReadRouteBudgetTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.saved = dict(routes._controllers)
        routes._controllers.clear()
        self.config = AppConfig(device_reads=DeviceReadConfig(
            device_inventory_timeout_s=0.03,
            audio_timeout_s=0.03,
        ))
        routes._controllers["config"] = self.config

    def tearDown(self):
        routes._controllers.clear()
        routes._controllers.update(self.saved)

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

    async def test_devices_timeout_maps_to_action_timeout_without_replay(self):
        entered, release, finished, calls, blocked = self._blocker()
        android = SimpleNamespace(list_devices=blocked)
        routes._controllers["android"] = android
        try:
            started = time.monotonic()
            response = await routes.devices()
            self.assertLess(time.monotonic() - started, 0.25)
            self.assertEqual(response["status"], "failure")
            self.assertEqual(response["error"]["kind"], "action_timeout")
            self.assertEqual(calls, [1])
        finally:
            release.set()
        self.assertTrue(await asyncio.to_thread(finished.wait, 1))

    async def test_audio_timeout_maps_to_action_timeout_without_replay(self):
        entered, release, finished, calls, blocked = self._blocker()
        with patch.object(routes, "audio_events_payload", side_effect=blocked):
            try:
                started = time.monotonic()
                response = await routes.audio_events()
                self.assertLess(time.monotonic() - started, 0.25)
                self.assertEqual(response["status"], "failure")
                self.assertEqual(response["error"]["kind"], "action_timeout")
                self.assertEqual(calls, [1])
            finally:
                release.set()
        self.assertTrue(await asyncio.to_thread(finished.wait, 1))

    async def test_devices_busy_backpressure_is_preserved(self):
        routes._controllers["android"] = SimpleNamespace(list_devices=Mock())
        error = PhysicalError(ErrorKind.BUSY, "executor pool queue full")
        with patch.object(routes, "run_in_bounded", AsyncMock(side_effect=error)):
            response = await routes.devices()
        self.assertEqual(response["status"], "failure")
        self.assertEqual(response["error"]["kind"], "busy")

    async def test_audio_busy_backpressure_is_preserved(self):
        error = PhysicalError(ErrorKind.BUSY, "executor pool queue full")
        with patch.object(routes, "run_in_bounded", AsyncMock(side_effect=error)):
            response = await routes.audio_events()
        self.assertEqual(response["status"], "failure")
        self.assertEqual(response["error"]["kind"], "busy")

    async def test_devices_cancellation_propagates_without_replay(self):
        entered, release, finished, calls, blocked = self._blocker()
        routes._controllers["android"] = SimpleNamespace(list_devices=blocked)
        task = asyncio.create_task(routes.devices())
        try:
            self.assertTrue(await asyncio.to_thread(entered.wait, 1))
            task.cancel()
            with self.assertRaises(asyncio.CancelledError):
                await task
            self.assertEqual(calls, [1])
        finally:
            release.set()
        self.assertTrue(await asyncio.to_thread(finished.wait, 1))

    async def test_audio_cancellation_propagates_without_replay(self):
        entered, release, finished, calls, blocked = self._blocker()
        with patch.object(routes, "audio_events_payload", side_effect=blocked):
            task = asyncio.create_task(routes.audio_events())
            try:
                self.assertTrue(await asyncio.to_thread(entered.wait, 1))
                task.cancel()
                with self.assertRaises(asyncio.CancelledError):
                    await task
                self.assertEqual(calls, [1])
            finally:
                release.set()
        self.assertTrue(await asyncio.to_thread(finished.wait, 1))

    async def test_devices_normal_response_is_unchanged(self):
        payload = {"devices": [{"serial": "device-1", "state": "device"}], "degraded": False}
        routes._controllers["android"] = SimpleNamespace(list_devices=Mock(return_value=payload))
        response = await routes.devices()
        self.assertEqual(response["status"], "success")
        self.assertEqual(response["data"], payload)

    async def test_audio_normal_response_and_cache_update_are_unchanged(self):
        payload = {"available": True, "backend": "fake", "event": None}
        routes._audio_state.update({"probed": False, "available": None, "backend": None})
        with patch.object(routes, "audio_events_payload", return_value=payload):
            response = await routes.audio_events()
        self.assertEqual(response["status"], "success")
        self.assertEqual(response["data"], payload)
        self.assertTrue(routes._audio_state["probed"])
        self.assertTrue(routes._audio_state["available"])
        self.assertEqual(routes._audio_state["backend"], "fake")

    async def test_health_cached_inventory_never_enters_device_pool(self):
        cached = {
            "devices": [{"surface_id": "android:device-1"}],
            "degraded": True,
            "reason": "cached degradation",
        }
        android = SimpleNamespace(cached_inventory=Mock(return_value=cached))
        routes._controllers["android"] = android
        with patch.object(routes, "list_displays", AsyncMock(return_value=[])), \
                patch.object(routes, "get_pool", side_effect=AssertionError("health cache must not submit device work")):
            report = await routes._surfaces_report()
        self.assertEqual(report["android"], ["android:device-1"])
        self.assertTrue(report["android_probed"])
        self.assertEqual(report["android_degraded_reason"], "cached degradation")
        android.cached_inventory.assert_called_once_with()
