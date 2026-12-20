"""UvcController open/capture/close 并发状态机回归（零真实设备）。"""
import asyncio
import sys
import threading
import time
import unittest
from pathlib import Path
from unittest import mock

_SVC_ROOT = str(Path(__file__).resolve().parents[1])
if _SVC_ROOT not in sys.path:
    sys.path.insert(0, _SVC_ROOT)

from PIL import Image  # noqa: E402

from dsh_physical.errors import ErrorKind, PhysicalError  # noqa: E402
from dsh_physical.uvc import UvcConfig, UvcController  # noqa: E402


class _Source:
    def __init__(self, *, blocked_open=None, blocked_read=None, blocked_close=None,
                 open_error=None, read_error=None):
        self.blocked_open = blocked_open
        self.blocked_read = blocked_read
        self.blocked_close = blocked_close
        self.open_error = open_error
        self.read_error = read_error
        self.open_calls = 0
        self.read_calls = 0
        self.close_calls = 0

    def open(self):
        self.open_calls += 1
        if self.blocked_open is not None:
            self.blocked_open()
        if self.open_error is not None:
            raise self.open_error

    def read(self):
        self.read_calls += 1
        if self.blocked_read is not None:
            self.blocked_read()
        if self.read_error is not None:
            raise self.read_error
        return Image.new("RGB", (8, 8), (18, 52, 86))

    def close(self):
        self.close_calls += 1
        if self.blocked_close is not None:
            self.blocked_close()

    def describe(self):
        return {"backend": "fake"}


def _blocker():
    entered = threading.Event()
    release = threading.Event()
    finished = threading.Event()

    def blocked():
        entered.set()
        try:
            if not release.wait(2):
                raise RuntimeError("test barrier timed out")
        finally:
            finished.set()

    return entered, release, finished, blocked


def _wait_for(predicate, timeout_s=1.0):
    deadline = time.monotonic() + timeout_s
    while time.monotonic() < deadline:
        if predicate():
            return True
        time.sleep(0.005)
    return predicate()


class UvcControllerLifecycleTests(unittest.IsolatedAsyncioTestCase):
    async def test_concurrent_open_and_capture_share_single_native_open(self):
        entered, release, _finished, blocked = _blocker()
        src = _Source(blocked_open=blocked)
        ctrl = UvcController(UvcConfig(capture_timeout_s=1, close_timeout_s=1), source=src)
        opening = asyncio.create_task(ctrl.open())
        try:
            self.assertTrue(await asyncio.to_thread(entered.wait, 1))
            capturing = asyncio.create_task(ctrl.capture())
            await asyncio.sleep(0.05)
            self.assertEqual(src.open_calls, 1)
            release.set()
            await opening
            data, _extras = await capturing
            self.assertIsNotNone(data)
            self.assertEqual((src.open_calls, src.read_calls), (1, 1))
        finally:
            release.set()
            await asyncio.gather(opening, return_exceptions=True)
            await ctrl.close()

    async def test_concurrent_captures_share_single_native_open(self):
        entered, release, _finished, blocked = _blocker()
        src = _Source(blocked_open=blocked)
        ctrl = UvcController(UvcConfig(capture_timeout_s=1, close_timeout_s=1), source=src)
        first = asyncio.create_task(ctrl.capture())
        second = asyncio.create_task(ctrl.capture())
        try:
            self.assertTrue(await asyncio.to_thread(entered.wait, 1))
            await asyncio.sleep(0.05)
            self.assertEqual(src.open_calls, 1)
            release.set()
            results = await asyncio.gather(first, second)
            self.assertTrue(all(data is not None for data, _extras in results))
            self.assertEqual((src.open_calls, src.read_calls), (1, 2))
        finally:
            release.set()
            await asyncio.gather(first, second, return_exceptions=True)
            await ctrl.close()

    async def test_close_during_open_schedules_late_native_close(self):
        entered, release, _finished, blocked = _blocker()
        src = _Source(blocked_open=blocked)
        ctrl = UvcController(UvcConfig(capture_timeout_s=1, close_timeout_s=0.05), source=src)
        opening = asyncio.create_task(ctrl.open())
        try:
            self.assertTrue(await asyncio.to_thread(entered.wait, 1))
            with self.assertRaises(asyncio.TimeoutError):
                await ctrl.close()
            self.assertEqual(src.close_calls, 0)
            release.set()
            await opening
            self.assertTrue(await asyncio.to_thread(
                lambda: _wait_for(lambda: src.close_calls == 1 and ctrl._opened_at is None, 1),
            ))
            self.assertEqual((src.open_calls, src.close_calls), (1, 1))
            self.assertIsNone(ctrl._opened_at)
        finally:
            release.set()
            await asyncio.gather(opening, return_exceptions=True)
            await ctrl.close()

    async def test_close_during_failed_open_schedules_native_close(self):
        entered, release, _finished, blocked = _blocker()
        src = _Source(blocked_open=blocked, open_error=RuntimeError("open failed"))
        ctrl = UvcController(UvcConfig(capture_timeout_s=1, close_timeout_s=0.05), source=src)
        opening = asyncio.create_task(ctrl.open())
        try:
            self.assertTrue(await asyncio.to_thread(entered.wait, 1))
            with self.assertRaises(asyncio.TimeoutError):
                await ctrl.close()
            release.set()
            with self.assertRaisesRegex(RuntimeError, "open failed"):
                await opening
            self.assertTrue(await asyncio.to_thread(
                lambda: _wait_for(lambda: src.close_calls == 1 and ctrl._opened_at is None, 1),
            ))
            self.assertEqual(await ctrl.close(), {"closed": True})
            self.assertEqual((src.open_calls, src.close_calls), (1, 1))
            self.assertIsNone(ctrl._opened_at)
        finally:
            release.set()
            await asyncio.gather(opening, return_exceptions=True)
            await ctrl.close()

    async def test_immediate_open_failure_schedules_background_close(self):
        src = _Source(open_error=RuntimeError("open failed"))
        ctrl = UvcController(UvcConfig(capture_timeout_s=1, close_timeout_s=1), source=src)
        with self.assertRaisesRegex(RuntimeError, "open failed"):
            await ctrl.open()
        self.assertTrue(await asyncio.to_thread(
            lambda: _wait_for(lambda: src.close_calls == 1 and not ctrl._close_required, 1),
        ))
        self.assertEqual((src.open_calls, src.close_calls), (1, 1))

    async def test_late_open_failure_after_timeout_schedules_close(self):
        entered, release, _finished, blocked = _blocker()

        def fail_after_release():
            blocked()
            raise RuntimeError("late open failed")

        src = _Source(blocked_open=fail_after_release)
        ctrl = UvcController(UvcConfig(capture_timeout_s=0.05, close_timeout_s=1), source=src)
        opening = asyncio.create_task(ctrl.open())
        try:
            self.assertTrue(await asyncio.to_thread(entered.wait, 1))
            with self.assertRaises(asyncio.TimeoutError):
                await opening
            release.set()
            self.assertTrue(await asyncio.to_thread(
                lambda: _wait_for(lambda: src.close_calls == 1 and ctrl._opened_at is None, 1),
            ))
            self.assertEqual((src.open_calls, src.close_calls), (1, 1))
        finally:
            release.set()
            await asyncio.gather(opening, return_exceptions=True)
            await ctrl.close()

    async def test_open_submission_busy_does_not_schedule_native_close(self):
        src = _Source()
        ctrl = UvcController(UvcConfig(capture_timeout_s=1, close_timeout_s=1), source=src)
        error = PhysicalError(ErrorKind.BUSY, "executor pool queue full")
        with mock.patch("dsh_physical.uvc.run_in_bounded", side_effect=error):
            with self.assertRaises(PhysicalError) as caught:
                await ctrl.open()
        self.assertIs(caught.exception.kind, ErrorKind.BUSY)
        self.assertEqual((src.open_calls, src.close_calls), (0, 0))
        self.assertFalse(ctrl._close_required)

    async def test_native_open_timeout_error_settles_shared_state_and_allows_retry(self):
        src = _Source(open_error=asyncio.TimeoutError("native open timeout"))
        ctrl = UvcController(UvcConfig(capture_timeout_s=1, close_timeout_s=1), source=src)
        with self.assertRaisesRegex(asyncio.TimeoutError, "native open timeout"):
            await ctrl.open()
        self.assertFalse(ctrl._open_in_progress)
        self.assertIsNone(ctrl._open_done)
        self.assertTrue(await asyncio.to_thread(
            lambda: _wait_for(
                lambda: src.close_calls == 1
                and not ctrl._close_required
                and not ctrl._close_requested
                and ctrl._close_done is None,
                1,
            ),
        ))
        src.open_error = None
        self.assertEqual(await ctrl.open(), {"opened": True, "backend": "fake"})
        self.assertEqual(src.open_calls, 2)
        await ctrl.close()

    async def test_native_close_timeout_error_preserves_state_and_allows_retry(self):
        src = _Source()
        ctrl = UvcController(UvcConfig(capture_timeout_s=1, close_timeout_s=1), source=src)
        await ctrl.open()
        original_close = src.close

        def timeout_close():
            original_close()
            raise asyncio.TimeoutError("native close timeout")

        src.close = timeout_close
        with self.assertRaisesRegex(asyncio.TimeoutError, "native close timeout"):
            await ctrl.close()
        self.assertIsNotNone(ctrl._opened_at)
        self.assertFalse(ctrl._close_requested)
        src.close = original_close
        self.assertEqual(await ctrl.close(), {"closed": True})
        self.assertEqual(src.close_calls, 2)
        self.assertIsNone(ctrl._opened_at)

    async def test_close_during_capture_waits_for_native_read_then_closes(self):
        entered, release, _finished, blocked = _blocker()
        src = _Source(blocked_read=blocked)
        ctrl = UvcController(UvcConfig(capture_timeout_s=1, close_timeout_s=0.05), source=src)
        capturing = asyncio.create_task(ctrl.capture())
        try:
            self.assertTrue(await asyncio.to_thread(entered.wait, 1))
            with self.assertRaises(asyncio.TimeoutError):
                await ctrl.close()
            self.assertEqual(src.close_calls, 0)
            release.set()
            data, _extras = await capturing
            self.assertIsNotNone(data)
            self.assertTrue(await asyncio.to_thread(
                lambda: _wait_for(lambda: src.close_calls == 1 and ctrl._opened_at is None, 1),
            ))
            self.assertEqual((src.read_calls, src.close_calls), (1, 1))
        finally:
            release.set()
            await asyncio.gather(capturing, return_exceptions=True)
            await ctrl.close()

    async def test_close_after_capture_timeout_waits_for_late_read_settlement(self):
        entered, release, _finished, blocked = _blocker()
        src = _Source(blocked_read=blocked)
        ctrl = UvcController(UvcConfig(capture_timeout_s=0.05, close_timeout_s=0.05), source=src)
        capturing = asyncio.create_task(ctrl.capture())
        try:
            self.assertTrue(await asyncio.to_thread(entered.wait, 1))
            with self.assertRaises(asyncio.TimeoutError):
                await capturing
            with self.assertRaises(asyncio.TimeoutError):
                await ctrl.close()
            self.assertEqual(src.close_calls, 0)
            release.set()
            self.assertTrue(await asyncio.to_thread(
                lambda: _wait_for(lambda: src.close_calls == 1 and ctrl._opened_at is None, 1),
            ))
            self.assertEqual((src.read_calls, src.close_calls), (1, 1))
        finally:
            release.set()
            await asyncio.gather(capturing, return_exceptions=True)
            await ctrl.close()

    async def test_close_after_capture_cancellation_waits_for_late_read_settlement(self):
        entered, release, _finished, blocked = _blocker()
        src = _Source(blocked_read=blocked)
        ctrl = UvcController(UvcConfig(capture_timeout_s=1, close_timeout_s=0.05), source=src)
        capturing = asyncio.create_task(ctrl.capture())
        try:
            self.assertTrue(await asyncio.to_thread(entered.wait, 1))
            capturing.cancel()
            with self.assertRaises(asyncio.CancelledError):
                await capturing
            with self.assertRaises(asyncio.TimeoutError):
                await ctrl.close()
            self.assertEqual(src.close_calls, 0)
            release.set()
            self.assertTrue(await asyncio.to_thread(
                lambda: _wait_for(lambda: src.close_calls == 1 and ctrl._opened_at is None, 1),
            ))
            self.assertEqual((src.read_calls, src.close_calls), (1, 1))
        finally:
            release.set()
            await asyncio.gather(capturing, return_exceptions=True)
            await ctrl.close()

    async def test_new_capture_is_rejected_after_close_requested(self):
        entered, release, _finished, blocked = _blocker()
        src = _Source(blocked_read=blocked)
        ctrl = UvcController(UvcConfig(capture_timeout_s=1, close_timeout_s=0.2), source=src)
        capturing = asyncio.create_task(ctrl.capture())
        closing = None
        try:
            self.assertTrue(await asyncio.to_thread(entered.wait, 1))
            closing = asyncio.create_task(ctrl.close())
            self.assertTrue(await asyncio.to_thread(lambda: _wait_for(lambda: ctrl._close_requested, 1)))
            with self.assertRaises(Exception) as caught:
                await ctrl.capture()
            self.assertEqual(getattr(caught.exception, "kind", None), ErrorKind.BUSY)
            self.assertEqual(src.read_calls, 1)
            release.set()
            await capturing
            self.assertEqual(await closing, {"closed": True})
            self.assertEqual(src.close_calls, 1)
        finally:
            release.set()
            tasks = [capturing] + ([closing] if closing is not None else [])
            await asyncio.gather(*tasks, return_exceptions=True)
            await ctrl.close()

    async def test_close_waits_for_all_concurrent_native_reads(self):
        entered = threading.Event()
        release = threading.Event()
        read_lock = threading.Lock()
        active = {"count": 0}

        def blocked():
            with read_lock:
                active["count"] += 1
                if active["count"] == 2:
                    entered.set()
            release.wait()

        src = _Source(blocked_read=blocked)
        ctrl = UvcController(UvcConfig(capture_timeout_s=1, close_timeout_s=0.05), source=src)
        first = asyncio.create_task(ctrl.capture())
        second = asyncio.create_task(ctrl.capture())
        try:
            self.assertTrue(await asyncio.to_thread(entered.wait, 1))
            with self.assertRaises(asyncio.TimeoutError):
                await ctrl.close()
            self.assertEqual(src.close_calls, 0)
            release.set()
            await asyncio.gather(first, second)
            self.assertTrue(await asyncio.to_thread(
                lambda: _wait_for(lambda: src.close_calls == 1 and ctrl._opened_at is None, 1),
            ))
            self.assertEqual((src.read_calls, src.close_calls), (2, 1))
        finally:
            release.set()
            await asyncio.gather(first, second, return_exceptions=True)
            await ctrl.close()

    async def test_budget_expiry_after_read_registration_does_not_leak_inflight_state(self):
        src = _Source()
        ctrl = UvcController(UvcConfig(capture_timeout_s=0.05, close_timeout_s=1), source=src)
        await ctrl.open()
        original_begin = ctrl._begin_read

        def begin_then_expire():
            future = original_begin()
            time.sleep(0.08)
            return future

        ctrl._begin_read = begin_then_expire
        with self.assertRaises(asyncio.TimeoutError):
            await ctrl.capture()
        self.assertEqual(src.read_calls, 0)
        self.assertEqual(ctrl._read_in_progress, 0)
        self.assertIsNone(ctrl._read_done)
        await ctrl.close()

    async def test_native_read_timeout_error_settles_inflight_state(self):
        src = _Source(read_error=asyncio.TimeoutError("native read timeout"))
        ctrl = UvcController(UvcConfig(capture_timeout_s=1, close_timeout_s=1), source=src)
        with self.assertRaisesRegex(asyncio.TimeoutError, "native read timeout"):
            await ctrl.capture()
        self.assertEqual(ctrl._read_in_progress, 0)
        self.assertIsNone(ctrl._read_done)
        src.read_error = None
        data, _extras = await ctrl.capture()
        self.assertIsNotNone(data)
        await ctrl.close()

    async def test_read_physical_error_schedules_background_close(self):
        src = _Source(read_error=PhysicalError(ErrorKind.SCREEN_CAPTURE_FAILED, "read failed"))
        ctrl = UvcController(UvcConfig(capture_timeout_s=1, close_timeout_s=1), source=src)
        with self.assertRaises(PhysicalError):
            await ctrl.capture()
        self.assertTrue(await asyncio.to_thread(
            lambda: _wait_for(lambda: src.close_calls == 1 and ctrl._opened_at is None, 1),
        ))
        self.assertFalse(ctrl._close_required)
        self.assertEqual((src.open_calls, src.read_calls, src.close_calls), (1, 1, 1))

    async def test_late_read_physical_error_after_capture_timeout_schedules_close(self):
        entered, release, _finished, blocked = _blocker()

        def fail_after_release():
            blocked()
            raise PhysicalError(ErrorKind.SCREEN_CAPTURE_FAILED, "late read failed")

        src = _Source(blocked_read=fail_after_release)
        ctrl = UvcController(UvcConfig(capture_timeout_s=0.05, close_timeout_s=1), source=src)
        capturing = asyncio.create_task(ctrl.capture())
        try:
            self.assertTrue(await asyncio.to_thread(entered.wait, 1))
            with self.assertRaises(asyncio.TimeoutError):
                await capturing
            self.assertEqual(src.close_calls, 0)
            release.set()
            self.assertTrue(await asyncio.to_thread(
                lambda: _wait_for(lambda: src.close_calls == 1 and ctrl._opened_at is None, 1),
            ))
            self.assertEqual((src.read_calls, src.close_calls), (1, 1))
        finally:
            release.set()
            await asyncio.gather(capturing, return_exceptions=True)
            await ctrl.close()

    async def test_close_reuses_pending_background_close_after_read_error(self):
        entered, release, _finished, blocked = _blocker()
        src = _Source(
            read_error=PhysicalError(ErrorKind.SCREEN_CAPTURE_FAILED, "read failed"),
            blocked_close=blocked,
        )
        ctrl = UvcController(UvcConfig(capture_timeout_s=1, close_timeout_s=0.05), source=src)
        with self.assertRaises(PhysicalError):
            await ctrl.capture()
        self.assertTrue(await asyncio.to_thread(entered.wait, 1))
        with self.assertRaises(asyncio.TimeoutError):
            await ctrl.close()
        self.assertEqual(src.close_calls, 1)
        release.set()
        self.assertTrue(await asyncio.to_thread(
            lambda: _wait_for(lambda: ctrl._opened_at is None and not ctrl._close_required, 1),
        ))
        self.assertEqual(await ctrl.close(), {"closed": True})
        self.assertEqual(src.close_calls, 1)

    async def test_failed_background_close_keeps_close_required_and_allows_retry(self):
        src = _Source(read_error=PhysicalError(ErrorKind.SCREEN_CAPTURE_FAILED, "read failed"))
        ctrl = UvcController(UvcConfig(capture_timeout_s=1, close_timeout_s=1), source=src)
        original_close = src.close

        def fail_close():
            original_close()
            raise RuntimeError("close failed")

        src.close = fail_close
        with self.assertRaises(PhysicalError):
            await ctrl.capture()
        self.assertTrue(await asyncio.to_thread(
            lambda: _wait_for(lambda: src.close_calls == 1 and not ctrl._close_in_progress, 1),
        ))
        self.assertTrue(ctrl._close_required)
        self.assertIsNone(ctrl._opened_at)
        src.close = original_close
        self.assertEqual(await ctrl.close(), {"closed": True})
        self.assertEqual(src.close_calls, 2)
        self.assertFalse(ctrl._close_required)

    async def test_concurrent_close_shares_single_native_close(self):
        entered, release, _finished, blocked = _blocker()
        src = _Source(blocked_close=blocked)
        ctrl = UvcController(UvcConfig(capture_timeout_s=1, close_timeout_s=1), source=src)
        ctrl._opened_at = time.monotonic()
        first = asyncio.create_task(ctrl.close())
        second = asyncio.create_task(ctrl.close())
        try:
            self.assertTrue(await asyncio.to_thread(entered.wait, 1))
            await asyncio.sleep(0.05)
            self.assertEqual(src.close_calls, 1)
            release.set()
            self.assertEqual(await asyncio.gather(first, second), [{"closed": True}, {"closed": True}])
            self.assertEqual(src.close_calls, 1)
            self.assertIsNone(ctrl._opened_at)
        finally:
            release.set()
            await asyncio.gather(first, second, return_exceptions=True)


if __name__ == "__main__":
    unittest.main()
