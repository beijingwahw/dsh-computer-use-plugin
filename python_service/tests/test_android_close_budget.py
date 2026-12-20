"""Android/StreamHub bounded shutdown regressions (zero real devices)."""
import asyncio
import os
import sys
import threading
import time
import unittest
from pathlib import Path
from unittest.mock import patch

_SVC_ROOT = str(Path(__file__).resolve().parents[1])
if _SVC_ROOT not in sys.path:
    sys.path.insert(0, _SVC_ROOT)

from dsh_physical.android import AndroidController  # noqa: E402
from dsh_physical.config import AndroidConfig, load_config_from_env  # noqa: E402
from dsh_physical.scrcpyStream import StreamConfig, StreamHub  # noqa: E402


class _Source:
    def __init__(self, *, block_close=False):
        self.eof = threading.Event()
        self.close_entered = threading.Event()
        self.release_close = threading.Event()
        self.close_calls = 0
        self.block_close = block_close

    def read(self, _n):
        self.eof.wait()
        return b""

    def close(self):
        self.close_calls += 1
        self.close_entered.set()
        if self.block_close and not self.release_close.wait(1):
            raise RuntimeError("test close barrier timed out")
        self.eof.set()

    def take_control_socket(self):
        return None


class _Decoder:
    def __init__(self):
        self.close_calls = 0

    def feed(self, _data):
        return []

    def close(self):
        self.close_calls += 1


class _Spawner:
    def __init__(self, sources):
        self.sources = sources

    def __call__(self, serial):
        return self.sources[serial]


class AndroidCloseBudgetTests(unittest.IsolatedAsyncioTestCase):
    @staticmethod
    def _hub(sources):
        return StreamHub(
            StreamConfig(enabled=True, watchdog_tick_s=10.0),
            _Spawner(sources), _Decoder, decoder_name="fake",
        )

    async def test_stream_hub_close_is_bounded_when_source_close_blocks(self):
        source = _Source(block_close=True)
        hub = self._hub({"emu1": source})
        self.assertIsNotNone(hub._acquire("emu1"))
        result = []
        errors = []

        def close():
            try:
                result.append(hub.close(timeout_s=0.03))
            except BaseException as exc:  # pragma: no cover - asserted below
                errors.append(exc)

        thread = threading.Thread(target=close, daemon=True)
        thread.start()
        try:
            self.assertTrue(await asyncio.to_thread(source.close_entered.wait, 1))
            await asyncio.to_thread(thread.join, 0.2)
            self.assertFalse(thread.is_alive(), "StreamHub.close must not wait for blocked source.close")
            self.assertEqual(result, [False])
            self.assertEqual(errors, [])
            self.assertTrue(hub._closed)
            self.assertEqual(hub.stats(), {})
        finally:
            source.release_close.set()
            await asyncio.to_thread(thread.join, 1)
        self.assertTrue(await asyncio.to_thread(source.eof.wait, 1))
        self.assertTrue(hub.close(timeout_s=0.2))

    async def test_stream_hub_close_uses_one_shared_budget_across_devices(self):
        sources = {serial: _Source(block_close=True) for serial in ("emu1", "emu2")}
        hub = self._hub(sources)
        for serial in sources:
            self.assertIsNotNone(hub._acquire(serial))
        result = []
        errors = []

        def close():
            try:
                result.append(hub.close(timeout_s=0.05))
            except BaseException as exc:  # pragma: no cover - asserted below
                errors.append(exc)

        thread = threading.Thread(target=close, daemon=True)
        thread.start()
        try:
            for source in sources.values():
                self.assertTrue(await asyncio.to_thread(source.close_entered.wait, 1))
            await asyncio.to_thread(thread.join, 0.25)
            self.assertFalse(thread.is_alive(), "multi-device close must share one total budget")
            self.assertEqual(result, [False])
            self.assertEqual(errors, [])
        finally:
            for source in sources.values():
                source.release_close.set()
            await asyncio.to_thread(thread.join, 1)
        self.assertTrue(hub.close(timeout_s=0.2))

    async def test_stream_hub_normal_close_is_unchanged(self):
        source = _Source()
        hub = self._hub({"emu1": source})
        self.assertIsNotNone(hub._acquire("emu1"))
        self.assertTrue(hub.close(timeout_s=0.2))
        self.assertEqual(source.close_calls, 1)
        self.assertTrue(source.eof.is_set())
        self.assertEqual(hub.stats(), {})

    async def test_android_controller_close_uses_configured_total_budget(self):
        source = _Source(block_close=True)
        hub = self._hub({"emu1": source})
        self.assertIsNotNone(hub._acquire("emu1"))
        ctrl = AndroidController(AndroidConfig(close_timeout_s=0.03), stream_cfg=StreamConfig(enabled=True))
        ctrl._stream_hub = hub
        ctrl._resolution_cache["emu1"] = (1080, 1920, time.monotonic())
        ctrl._inventory_cache = {"devices": []}
        errors = []
        started = time.monotonic()

        def close():
            try:
                ctrl.close()
            except BaseException as exc:  # pragma: no cover - asserted below
                errors.append(exc)

        thread = threading.Thread(target=close, daemon=True)
        thread.start()
        try:
            self.assertTrue(await asyncio.to_thread(source.close_entered.wait, 1))
            await asyncio.to_thread(thread.join, 0.2)
            elapsed = time.monotonic() - started
            self.assertFalse(thread.is_alive(), "AndroidController.close must inherit StreamHub budget")
            self.assertLess(elapsed, 0.25)
            self.assertEqual(errors, [])
            self.assertTrue(ctrl._closed.is_set())
            self.assertIsNone(ctrl._stream_hub)
            self.assertEqual(ctrl._resolution_cache, {})
            self.assertIsNone(ctrl._inventory_cache)
        finally:
            source.release_close.set()
            await asyncio.to_thread(thread.join, 1)
        self.assertTrue(await asyncio.to_thread(source.eof.wait, 1))


class AndroidCloseConfigTests(unittest.TestCase):
    def _load(self, **env):
        clean = {k: v for k, v in os.environ.items() if not k.startswith("DSH_PHYSICAL_")}
        clean.update(env)
        with patch.dict(os.environ, clean, clear=True):
            return load_config_from_env().android

    def test_default_and_env_budget(self):
        self.assertEqual(self._load().close_timeout_s, 3.0)
        self.assertEqual(
            self._load(DSH_PHYSICAL_ANDROID_CLOSE_TIMEOUT_S="0.75").close_timeout_s,
            0.75,
        )

    def test_invalid_budgets_are_rejected_not_clamped(self):
        for value in ("0", "-1", "nan", "inf", "not-a-number"):
            with self.subTest(value=value), self.assertRaises(ValueError):
                self._load(DSH_PHYSICAL_ANDROID_CLOSE_TIMEOUT_S=value)
