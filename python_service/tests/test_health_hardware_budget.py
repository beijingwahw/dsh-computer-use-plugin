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
from dsh_physical.config import AuthConfig, DeviceReadConfig, load_config_from_env  # noqa: E402
from dsh_physical.errors import ErrorKind, PhysicalError  # noqa: E402
from dsh_physical.executors import DEVICE_POOL  # noqa: E402


class HealthHardwareBudgetConfigTests(unittest.TestCase):
    def _load(self, **env):
        clean = {k: v for k, v in os.environ.items() if not k.startswith("DSH_PHYSICAL_")}
        clean.update(env)
        with patch.dict(os.environ, clean, clear=True):
            return load_config_from_env().device_reads

    def test_default_and_env_budget(self):
        self.assertEqual(self._load().hardware_timeout_s, 2.0)
        self.assertEqual(
            self._load(DSH_PHYSICAL_HARDWARE_TIMEOUT_S="0.75").hardware_timeout_s,
            0.75,
        )

    def test_invalid_budgets_are_rejected_not_clamped(self):
        for value in ("0", "-1", "nan", "inf", "not-a-number"):
            with self.subTest(value=value), self.assertRaises(ValueError):
                self._load(DSH_PHYSICAL_HARDWARE_TIMEOUT_S=value)


class HealthHardwareBudgetTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.saved = dict(routes._controllers)
        routes._controllers.clear()
        self.config = SimpleNamespace(
            auth=AuthConfig(enable_pid_attestation=False),
            funnel=SimpleNamespace(
                l1_backend="uia", l2_backend="ocr", l3_backend="vlm",
                arbitration_enabled=False,
            ),
            screenshot=SimpleNamespace(transport="png"),
            device_reads=SimpleNamespace(hardware_timeout_s=0.03),
        )
        self.screen = SimpleNamespace(get_screen_size=AsyncMock(return_value={"width": 1, "height": 1}))
        self.window = SimpleNamespace(method=lambda: "fake")
        routes._controllers.update({
            "config": self.config,
            "input": object(),
            "screen": self.screen,
            "window": self.window,
        })

    def tearDown(self):
        routes._controllers.clear()
        routes._controllers.update(self.saved)

    async def _health(self):
        with patch.object(routes, "list_displays", AsyncMock(return_value=[])), \
                patch.object(routes, "_pixel_domain_face", return_value={}):
            return await routes.health()

    async def test_hardware_probe_runs_off_event_loop_and_keeps_payload(self):
        threads = []

        def uvc_info():
            threads.append(threading.get_ident())
            return {"backend": "fake-uvc", "frames_read": 3}

        def hid_info():
            threads.append(threading.get_ident())
            return {"backend": "fake-hid", "frames_sent": 4}

        routes._controllers["uvc"] = SimpleNamespace(device_info=uvc_info)
        routes._controllers["hid"] = SimpleNamespace(device_info=hid_info)
        response = await self._health()
        self.assertEqual(response["status"], "success")
        self.assertEqual(response["data"]["hardware"]["uvc"], {
            "initialized": True, "backend": "fake-uvc", "frames_read": 3,
        })
        self.assertEqual(response["data"]["hardware"]["hid"], {
            "initialized": True, "backend": "fake-hid", "frames_sent": 4,
        })
        self.assertIn("audio", response["data"]["hardware"])
        self.assertEqual(len(threads), 2)
        self.assertTrue(all(thread != threading.get_ident() for thread in threads))

    async def test_health_faces_are_collected_concurrently(self):
        order = []

        async def screen_size():
            order.append("screen-start")
            await asyncio.sleep(0.02)
            order.append("screen-end")
            return {"width": 1, "height": 1}

        async def surfaces():
            order.append("surfaces-start")
            await asyncio.sleep(0.02)
            order.append("surfaces-end")
            return {"host": [], "android": [], "android_probed": False}

        async def hardware():
            order.append("hardware-start")
            await asyncio.sleep(0.02)
            order.append("hardware-end")
            return {"uvc": {}, "hid": {}, "audio": {}}

        self.screen.get_screen_size = screen_size
        with patch.object(routes, "_surfaces_report", surfaces), \
                patch.object(routes, "_hardware_faces_bounded", hardware), \
                patch.object(routes, "_pixel_domain_face", return_value={}):
            response = await routes.health()
        self.assertEqual(response["status"], "success")
        self.assertLess(order.index("screen-end"), order.index("surfaces-end"))
        self.assertEqual(
            {name for name in order if name.endswith("-start")},
            {"screen-start", "surfaces-start", "hardware-start"},
        )
        self.assertEqual(order[:3], ["screen-start", "surfaces-start", "hardware-start"])

    async def test_blocked_hardware_probe_times_out_without_blocking_health(self):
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

        routes._controllers["uvc"] = SimpleNamespace(device_info=blocked)
        routes._controllers["hid"] = SimpleNamespace(device_info=lambda: {"backend": "fake-hid"})
        try:
            started = time.monotonic()
            response = await self._health()
            self.assertLess(time.monotonic() - started, 0.25)
            self.assertEqual(response["status"], "success")
            hardware = response["data"]["hardware"]
            self.assertEqual(hardware["uvc"], {
                "initialized": True, "error": "hardware probe timed out",
            })
            self.assertEqual(hardware["hid"], {
                "initialized": True, "error": "hardware probe timed out",
            })
            self.assertIn("audio", hardware)
            self.assertEqual(calls, [1])
        finally:
            release.set()
        self.assertTrue(await asyncio.to_thread(finished.wait, 1))

    async def test_busy_hardware_probe_returns_fixed_degraded_faces(self):
        routes._controllers["uvc"] = SimpleNamespace(device_info=Mock())
        routes._controllers["hid"] = SimpleNamespace(device_info=Mock())
        error = PhysicalError(ErrorKind.BUSY, "executor pool queue full")
        with patch.object(routes, "run_in_bounded", AsyncMock(side_effect=error)):
            response = await self._health()
        self.assertEqual(response["status"], "success")
        self.assertEqual(response["data"]["hardware"]["uvc"], {
            "initialized": True, "error": "hardware probe busy",
        })
        self.assertEqual(response["data"]["hardware"]["hid"], {
            "initialized": True, "error": "hardware probe busy",
        })

    async def test_unexpected_hardware_probe_error_returns_fixed_degraded_faces(self):
        routes._controllers["uvc"] = SimpleNamespace(device_info=Mock())
        routes._controllers["hid"] = SimpleNamespace(device_info=Mock())
        with patch.object(routes, "run_in_bounded", AsyncMock(side_effect=RuntimeError("boom"))):
            response = await self._health()
        self.assertEqual(response["status"], "success")
        self.assertEqual(response["data"]["hardware"]["uvc"], {
            "initialized": True, "error": "hardware probe failed",
        })
        self.assertEqual(response["data"]["hardware"]["hid"], {
            "initialized": True, "error": "hardware probe failed",
        })

    async def test_hardware_probe_cancellation_propagates(self):
        routes._controllers["uvc"] = SimpleNamespace(device_info=Mock())
        routes._controllers["hid"] = SimpleNamespace(device_info=Mock())
        with patch.object(routes, "run_in_bounded", AsyncMock(side_effect=asyncio.CancelledError)):
            with self.assertRaises(asyncio.CancelledError):
                await self._health()

    async def test_missing_controllers_keep_existing_absent_faces(self):
        response = await self._health()
        hardware = response["data"]["hardware"]
        self.assertFalse(hardware["uvc"]["initialized"])
        self.assertFalse(hardware["hid"]["initialized"])
        self.assertIn("audio", hardware)
