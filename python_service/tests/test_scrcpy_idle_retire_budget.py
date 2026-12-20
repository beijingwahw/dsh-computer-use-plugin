"""scrcpy idle/retire cleanup-budget regressions (zero real devices)."""
import asyncio
import sys
import threading
import time
import unittest
from pathlib import Path

_SVC_ROOT = str(Path(__file__).resolve().parents[1])
if _SVC_ROOT not in sys.path:
    sys.path.insert(0, _SVC_ROOT)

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


class ScrcpyIdleRetireBudgetTests(unittest.IsolatedAsyncioTestCase):
    @staticmethod
    def _hub(sources, *, idle_timeout_s=0.02, tick_s=0.005):
        return StreamHub(
            StreamConfig(
                enabled=True,
                idle_timeout_s=idle_timeout_s,
                watchdog_tick_s=tick_s,
                start_cooldown_s=0.2,
            ),
            _Spawner(sources), _Decoder, decoder_name="fake",
        )

    async def test_watchdog_blocked_source_does_not_starve_other_devices(self):
        blocked = _Source(block_close=True)
        healthy = _Source()
        hub = self._hub({"emu1": blocked, "emu2": healthy})
        first = hub._acquire("emu1")
        second = hub._acquire("emu2")
        self.assertIsNotNone(first)
        self.assertIsNotNone(second)
        first._last_access = 0.0
        second._last_access = 0.0
        try:
            self.assertTrue(await asyncio.to_thread(blocked.close_entered.wait, 1))
            self.assertTrue(
                await asyncio.to_thread(healthy.close_entered.wait, 0.5),
                "one blocked idle cleanup must not starve the next device",
            )
            watchdog = hub._watchdog
            self.assertIsNotNone(watchdog)
            self.assertTrue(watchdog.is_alive())
        finally:
            blocked.release_close.set()
            hub.close(timeout_s=0.5)
        self.assertTrue(hub.close(timeout_s=0.2))

    async def test_retire_returns_bounded_while_source_close_blocks(self):
        source = _Source(block_close=True)
        hub = self._hub({"emu1": source})
        stream = hub._acquire("emu1")
        self.assertIsNotNone(stream)
        results = []
        errors = []

        def retire():
            try:
                hub._retire("emu1", stream, "forced")
            except BaseException as exc:  # pragma: no cover - asserted below
                errors.append(exc)

        thread = threading.Thread(target=retire, daemon=True)
        started = time.monotonic()
        thread.start()
        try:
            self.assertTrue(await asyncio.to_thread(source.close_entered.wait, 1))
            await asyncio.to_thread(thread.join, 0.2)
            self.assertFalse(thread.is_alive(), "retire must not wait for blocked source.close")
            self.assertLess(time.monotonic() - started, 0.3)
            self.assertEqual(results, [])
            self.assertEqual(errors, [])
            self.assertEqual(hub.stats(), {})
            self.assertIn("emu1", hub._cooldown)
        finally:
            source.release_close.set()
            await asyncio.to_thread(thread.join, 1)
        self.assertTrue(hub.close(timeout_s=0.2))

    async def test_normal_idle_cleanup_removes_stream_and_allows_lazy_restart(self):
        first = _Source()
        second = _Source()
        sources = {"emu1": first}
        hub = self._hub(sources)
        stream = hub._acquire("emu1")
        self.assertIsNotNone(stream)
        stream._last_access = 0.0
        try:
            self.assertTrue(await asyncio.to_thread(first.close_entered.wait, 1))
            deadline = time.monotonic() + 1.0
            while time.monotonic() < deadline and hub.stats():
                await asyncio.sleep(0.005)
            self.assertEqual(hub.stats(), {})
            sources["emu1"] = second
            restarted = hub._acquire("emu1")
            self.assertIsNotNone(restarted)
            self.assertIsNot(restarted, stream)
            self.assertEqual(restarted.state, "running")
        finally:
            hub.close(timeout_s=0.5)
        self.assertEqual(first.close_calls, 1)
        self.assertEqual(second.close_calls, 1)

    async def test_normal_retire_cleanup_and_cooldown_are_unchanged(self):
        source = _Source()
        hub = self._hub({"emu1": source})
        stream = hub._acquire("emu1")
        self.assertIsNotNone(stream)
        hub._retire("emu1", stream, "forced")
        self.assertTrue(await asyncio.to_thread(source.close_entered.wait, 1))
        self.assertEqual(hub.stats(), {})
        self.assertIn("emu1", hub._cooldown)
        self.assertIsNone(hub._acquire("emu1"), "retire cooldown must still block immediate respawn")
        hub.close(timeout_s=0.2)
        self.assertEqual(source.close_calls, 1)

    async def test_close_joins_idle_cleanup_worker_after_timeout(self):
        source = _Source(block_close=True)
        hub = self._hub({"emu1": source})
        stream = hub._acquire("emu1")
        self.assertIsNotNone(stream)
        stream._last_access = 0.0
        self.assertTrue(await asyncio.to_thread(source.close_entered.wait, 1))
        self.assertFalse(hub.close(timeout_s=0.03))
        source.release_close.set()
        self.assertTrue(await asyncio.to_thread(source.eof.wait, 1))
        self.assertTrue(hub.close(timeout_s=0.2))
        self.assertEqual(source.close_calls, 1)
