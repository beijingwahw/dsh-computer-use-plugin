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

from dsh_physical import hid as hid_mod  # noqa: E402
from dsh_physical.errors import ErrorKind, PhysicalError  # noqa: E402
from dsh_physical.hid import HidConfig, HidController, ch9329_frame, load_hid_config_from_env  # noqa: E402


class HidAckBudgetConfigTests(unittest.TestCase):
    def _load(self, **env):
        clean = {k: v for k, v in os.environ.items() if not k.startswith("DSH_PHYSICAL_")}
        clean.update(env)
        with patch.dict(os.environ, clean, clear=True):
            return load_hid_config_from_env()

    def test_default_and_env_budget(self):
        self.assertEqual(self._load().ack_timeout_s, 2.0)
        self.assertEqual(
            self._load(DSH_PHYSICAL_HID_ACK_TIMEOUT_S="0.75").ack_timeout_s,
            0.75,
        )

    def test_invalid_budgets_are_rejected_not_clamped(self):
        for value in ("0", "-1", "nan", "inf", "not-a-number"):
            with self.subTest(value=value), self.assertRaises(ValueError):
                self._load(DSH_PHYSICAL_HID_ACK_TIMEOUT_S=value)


class _Transport:
    def __init__(self, chunks=(), read=None):
        self.chunks = list(chunks)
        self.read_calls = 0
        self._read = read

    def read(self, size):
        self.read_calls += 1
        if self._read is not None:
            return self._read(size, self.read_calls)
        return self.chunks.pop(0) if self.chunks else b""

    def open(self):
        return None

    def write(self, data):
        return None

    def flush(self):
        return None

    def close(self):
        return None

    def describe(self):
        return {"backend": "fake"}


class HidAckBudgetTests(unittest.IsolatedAsyncioTestCase):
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

    async def test_read_timeout_is_prompt_and_holds_lock_until_late_buffer_settles(self):
        frame = ch9329_frame(0x80, b"\x00")
        entered, release, finished, calls, blocked = self._blocker()

        def read(_size, _calls):
            blocked()
            return frame

        transport = _Transport(read=read)
        ctrl = HidController(HidConfig(ack_timeout_s=0.03), transport=transport)
        lock = ctrl._get_lock()
        try:
            started = time.monotonic()
            with self.assertRaises(asyncio.TimeoutError):
                await ctrl.read_ack()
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
        self.assertEqual((await ctrl.read_ack())["ack"]["status"], [0])
        self.assertEqual(transport.read_calls, 1)

    async def test_cancellation_holds_lock_until_late_buffer_settles(self):
        frame = ch9329_frame(0x80, b"\x00")
        entered, release, finished, calls, blocked = self._blocker()

        def read(_size, _calls):
            blocked()
            return frame

        transport = _Transport(read=read)
        ctrl = HidController(HidConfig(ack_timeout_s=1), transport=transport)
        lock = ctrl._get_lock()
        task = asyncio.create_task(ctrl.read_ack())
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
        self.assertEqual((await ctrl.read_ack())["ack"]["status"], [0])
        self.assertEqual(transport.read_calls, 1)

    async def test_lock_contention_is_bounded_and_does_not_read(self):
        transport = _Transport()
        ctrl = HidController(HidConfig(ack_timeout_s=0.03), transport=transport)
        lock = ctrl._get_lock()
        await lock.acquire()
        try:
            started = time.monotonic()
            with self.assertRaises(asyncio.TimeoutError):
                await ctrl.read_ack()
            self.assertLess(time.monotonic() - started, 0.25)
            self.assertEqual(transport.read_calls, 0)
            self.assertTrue(lock.locked())
        finally:
            lock.release()

    async def test_busy_releases_lock_without_native_read(self):
        transport = _Transport()
        ctrl = HidController(HidConfig(ack_timeout_s=0.03), transport=transport)
        lock = ctrl._get_lock()
        error = PhysicalError(ErrorKind.BUSY, "executor pool queue full")
        with patch.object(hid_mod, "run_in_bounded", AsyncMock(side_effect=error)):
            with self.assertRaises(PhysicalError) as caught:
                await ctrl.read_ack()
        self.assertIs(caught.exception.kind, ErrorKind.BUSY)
        self.assertEqual(transport.read_calls, 0)
        self.assertFalse(lock.locked())

    async def test_native_read_error_releases_lock(self):
        transport = _Transport(read=Mock(side_effect=OSError("read failed")))
        ctrl = HidController(HidConfig(ack_timeout_s=0.03), transport=transport)
        lock = ctrl._get_lock()
        with self.assertRaises(OSError):
            await ctrl.read_ack()
        self.assertEqual(transport.read_calls, 1)
        self.assertFalse(lock.locked())

    async def test_total_budget_is_shared_across_fragmented_reads(self):
        frame = ch9329_frame(0x80, b"\x00")
        entered, release, finished, calls, blocked = self._blocker()

        def read(_size, call_index):
            if call_index == 1:
                time.sleep(0.02)
                return frame[:3]
            blocked()
            return frame[3:]

        transport = _Transport(read=read)
        # Leave enough scheduling headroom for hosted Windows runners after
        # the first fragmented read settles.  The assertion below still
        # verifies that the second read shares the one absolute budget.
        ctrl = HidController(HidConfig(ack_timeout_s=0.15), transport=transport)
        lock = ctrl._get_lock()
        try:
            started = time.monotonic()
            with self.assertRaises(asyncio.TimeoutError):
                await ctrl.read_ack()
            self.assertLess(time.monotonic() - started, 0.25)
            self.assertEqual(calls, [1])
            self.assertEqual(transport.read_calls, 2)
            self.assertTrue(lock.locked())
        finally:
            release.set()
        self.assertTrue(await asyncio.to_thread(finished.wait, 1))
        for _ in range(50):
            if not lock.locked():
                break
            await asyncio.sleep(0.01)
        self.assertFalse(lock.locked())
        self.assertEqual((await ctrl.read_ack())["ack"]["status"], [0])
        self.assertEqual(transport.read_calls, 2)

    async def test_lock_and_fragments_share_one_absolute_deadline(self):
        for last_tick in (101.0, 101.25):
            with self.subTest(last_tick=last_tick):
                transport = _Transport([b"\x57", b"\xab", b"\x00"])
                ctrl = HidController(HidConfig(ack_timeout_s=1), transport=transport)
                lock = ctrl._get_lock()
                loop = Mock()
                loop.time.side_effect = [100.0, 100.125, 100.25, 100.75, last_tick]
                read = AsyncMock(side_effect=lambda _pool, fn, **_kwargs: fn())

                # Patch only the controller's loop lookup, not asyncio's test runner.
                with patch.object(hid_mod, "asyncio", wraps=asyncio) as aio, \
                        patch.object(hid_mod, "run_in_bounded", read):
                    aio.get_running_loop.return_value = loop
                    aio.TimeoutError = asyncio.TimeoutError
                    with self.assertRaises(asyncio.TimeoutError):
                        await ctrl.read_ack()
                    self.assertEqual(aio.wait_for.call_args.kwargs["timeout"], 0.875)
                self.assertEqual([c.kwargs["timeout_s"] for c in read.await_args_list], [0.75, 0.25])
                self.assertEqual(transport.read_calls, 2)
                self.assertFalse(lock.locked())

    async def test_fragmented_and_coalesced_replies_are_unchanged(self):
        frame = ch9329_frame(0x80, b"\x00")
        transport = _Transport([frame[index:index + 1] for index in range(len(frame))])
        ctrl = HidController(HidConfig(ack_timeout_s=1), transport=transport)
        self.assertEqual((await ctrl.read_ack())["ack"]["status"], [0])
        self.assertEqual(transport.read_calls, len(frame))

        first = ch9329_frame(0x80, b"\x00")
        second = ch9329_frame(0x80, b"\x01")
        transport = _Transport([first + second])
        ctrl = HidController(HidConfig(ack_timeout_s=1), transport=transport)
        self.assertEqual((await ctrl.read_ack())["ack"]["status"], [0])
        self.assertEqual((await ctrl.read_ack())["ack"]["status"], [1])
        self.assertEqual(transport.read_calls, 1)

    async def test_no_reply_and_truncated_reply_are_unchanged(self):
        transport = _Transport([b""])
        ctrl = HidController(HidConfig(ack_timeout_s=1), transport=transport)
        self.assertEqual(await ctrl.read_ack(), {"ack": None, "note": "no reply bytes (timeout)"})

        frame = ch9329_frame(0x80, b"\x00")
        transport = _Transport([frame[:3], b"", frame])
        ctrl = HidController(HidConfig(ack_timeout_s=1), transport=transport)
        with self.assertRaises(PhysicalError) as caught:
            await ctrl.read_ack()
        self.assertIs(caught.exception.kind, ErrorKind.INTERNAL_ERROR)
        self.assertIn("truncated", caught.exception.detail)
        self.assertEqual((await ctrl.read_ack())["ack"]["status"], [0])
