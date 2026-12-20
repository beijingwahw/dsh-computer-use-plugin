"""HidController 关停屏障与复活竞态回归（零真设备）。"""
import asyncio
import sys
import threading
import time
import unittest
from pathlib import Path

_SVC_ROOT = str(Path(__file__).resolve().parents[1])
if _SVC_ROOT not in sys.path:
    sys.path.insert(0, _SVC_ROOT)

from dsh_physical.errors import ErrorKind, PhysicalError  # noqa: E402
from dsh_physical.dispatch_budget import current_budget, DispatchBudget  # noqa: E402
from dsh_physical.hid import HidConfig, HidController, ch9329_frame  # noqa: E402


class _Transport:
    def __init__(self, *, chunks=(), write_hook=None, read_hook=None, close_hook=None):
        self.chunks = list(chunks)
        self.open_calls = 0
        self.writes = []
        self.read_calls = 0
        self.close_calls = 0
        self.write_hook = write_hook
        self.read_hook = read_hook
        self.close_hook = close_hook

    def open(self):
        self.open_calls += 1

    def write(self, data):
        self.writes.append(bytes(data))
        if self.write_hook is not None:
            self.write_hook(len(self.writes), bytes(data))
        return len(data)

    def flush(self):
        return None

    def read(self, size):
        self.read_calls += 1
        if self.read_hook is not None:
            return self.read_hook(size, self.read_calls)
        return self.chunks.pop(0) if self.chunks else b""

    def close(self):
        self.close_calls += 1
        if self.close_hook is not None:
            self.close_hook()

    def describe(self):
        return {"backend": "fake"}


class HidLifecycleTests(unittest.IsolatedAsyncioTestCase):
    @staticmethod
    def _actions(ctrl, dry):
        return [
            ("click", lambda: ctrl.click(0.5, 0.5, dry_run=dry)),
            ("move", lambda: ctrl.move(0.5, 0.5, dry_run=dry)),
            ("drag", lambda: ctrl.drag(
                {"x": 0.2, "y": 0.2}, {"x": 0.8, "y": 0.8}, dry_run=dry,
            )),
            ("scroll", lambda: ctrl.scroll("down", 2, dry_run=dry)),
            ("hotkey", lambda: ctrl.press_hotkey(["ctrl", "a"], dry_run=dry)),
            ("type-text", lambda: ctrl.type_text("x", dry_run=dry)),
        ]

    async def test_all_hid_verbs_refuse_expired_work_before_device_open(self):
        transport = _Transport()
        ctrl = HidController(HidConfig(key_interval_ms=0), transport)
        token = current_budget.set(DispatchBudget(0))
        try:
            for name, action in self._actions(ctrl, False):
                with self.subTest(action=name), self.assertRaises(PhysicalError) as caught:
                    await action()
                self.assertEqual(caught.exception.kind, ErrorKind.ACTION_TIMEOUT)
                self.assertEqual(caught.exception.delivery, "not_sent")
        finally:
            current_budget.reset(token)
        self.assertEqual(transport.open_calls, 0)
        self.assertEqual(transport.writes, [])

    async def test_expiry_during_device_open_sends_no_frame_or_release(self):
        budget = DispatchBudget(float("inf"))
        transport = _Transport()
        transport.open = lambda: setattr(budget, "deadline", 0)
        ctrl = HidController(HidConfig(key_interval_ms=0), transport)
        token = current_budget.set(budget)
        try:
            with self.assertRaises(PhysicalError) as caught:
                await ctrl.click(.25, .75)
        finally:
            current_budget.reset(token)
        self.assertEqual(caught.exception.delivery, "not_sent")
        self.assertEqual(transport.writes, [])
        self.assertFalse(ctrl._get_lock().locked())

    async def test_partial_double_click_releases_once_but_never_sends_the_second_down(self):
        budget = DispatchBudget(float("inf"))
        transport = _Transport(write_hook=lambda *_: setattr(budget, "deadline", 0))
        ctrl = HidController(HidConfig(key_interval_ms=0), transport)
        token = current_budget.set(budget)
        try:
            with self.assertRaises(PhysicalError) as caught:
                await ctrl.click(.25, .75, click_count=2)
        finally:
            current_budget.reset(token)
        self.assertEqual(caught.exception.kind, ErrorKind.ACTION_TIMEOUT)
        self.assertIsNone(caught.exception.delivery)
        self.assertEqual([frame[5] for frame in transport.writes], [1, 0])
        self.assertFalse(ctrl._get_lock().locked())

    async def _assert_invalid_state(self, awaitable):
        task = asyncio.ensure_future(awaitable)
        try:
            with self.assertRaises(PhysicalError) as caught:
                await asyncio.wait_for(task, 0.25)
        finally:
            if not task.done():
                task.cancel()
            await asyncio.gather(task, return_exceptions=True)
        if caught.exception.kind is not ErrorKind.INVALID_STATE:
            raise AssertionError(f"expected INVALID_STATE, got {caught.exception.kind}")
        return caught.exception

    async def test_all_actions_and_dry_runs_after_close_are_rejected_without_io(self):
        for dry in (False, True):
            with self.subTest(dry_run=dry):
                transport = _Transport()
                ctrl = HidController(HidConfig(key_interval_ms=0), transport=transport)
                self.assertEqual(
                    await ctrl.close(),
                    {"closed": True, "transport": {"backend": "fake"}},
                )
                transport.open_calls = 0
                transport.writes.clear()
                transport.read_calls = 0

                for label, action in self._actions(ctrl, dry):
                    with self.subTest(action=label):
                        await self._assert_invalid_state(action())
                await self._assert_invalid_state(ctrl.read_ack())

                self.assertEqual(transport.open_calls, 0)
                self.assertEqual(transport.writes, [])
                self.assertEqual(transport.read_calls, 0)

    async def test_normal_actions_receipts_and_diagnostics_are_unchanged(self):
        frame = ch9329_frame(0x80, b"\x00")
        transport = _Transport(chunks=[frame])
        ctrl = HidController(HidConfig(key_interval_ms=0), transport=transport)

        for label, action in self._actions(ctrl, False):
            with self.subTest(action=label):
                result = await action()
                self.assertGreater(result["frames_sent"], 0)
        self.assertEqual((await ctrl.read_ack())["ack"]["status"], [0])
        self.assertEqual(ctrl.transport_info(), {"backend": "fake"})
        self.assertEqual(ctrl.device_info()["frames_sent"], len(transport.writes))
        self.assertEqual(
            await ctrl.close(),
            {"closed": True, "transport": {"backend": "fake"}},
        )
        self.assertEqual(ctrl.transport_info(), {"backend": "fake"})
        self.assertEqual(ctrl.device_info()["frames_sent"], len(transport.writes))

    async def test_same_lock_waiter_rechecks_close_before_dispatch(self):
        for label in ("move", "read-ack"):
            with self.subTest(action=label):
                transport = _Transport(chunks=[ch9329_frame(0x80, b"\x00")])
                ctrl = HidController(HidConfig(ack_timeout_s=1), transport=transport)
                lock = ctrl._get_lock()
                await lock.acquire()
                released = False
                action = ctrl.move(0.5, 0.5) if label == "move" else ctrl.read_ack()
                waiter = asyncio.create_task(action)
                closer = None
                try:
                    await asyncio.sleep(0)
                    self.assertFalse(waiter.done())
                    closer = asyncio.create_task(ctrl.close())
                    await asyncio.sleep(0)
                    lock.release()
                    released = True
                    await self._assert_invalid_state(waiter)
                    self.assertEqual((await closer)["closed"], True)
                    self.assertEqual(transport.open_calls, 0)
                    self.assertEqual(transport.writes, [])
                    self.assertEqual(transport.read_calls, 0)
                finally:
                    if not released and lock.locked():
                        lock.release()
                    await asyncio.gather(waiter, closer, return_exceptions=True)

    async def test_close_lock_contention_timeout_sets_shutdown_barrier(self):
        transport = _Transport()
        ctrl = HidController(HidConfig(close_timeout_s=0.03), transport=transport)
        lock = ctrl._get_lock()
        await lock.acquire()
        try:
            with self.assertRaises(asyncio.TimeoutError):
                await ctrl.close()
            self.assertEqual(transport.close_calls, 0)
            self.assertTrue(lock.locked())
            await self._assert_invalid_state(ctrl.move(0.5, 0.5))
            await self._assert_invalid_state(ctrl.read_ack())
            self.assertEqual(transport.open_calls, 0)
            self.assertEqual(transport.writes, [])
            self.assertEqual(transport.read_calls, 0)
        finally:
            lock.release()

    @staticmethod
    def _close_blocker():
        entered = threading.Event()
        release = threading.Event()
        finished = threading.Event()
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

    async def test_close_timeout_sets_barrier_and_holds_lock_until_native_settles(self):
        entered, release, finished, calls, blocked = self._close_blocker()
        transport = _Transport(close_hook=blocked)
        ctrl = HidController(HidConfig(close_timeout_s=0.03), transport=transport)
        lock = ctrl._get_lock()
        try:
            with self.assertRaises(asyncio.TimeoutError):
                await ctrl.close()
            self.assertTrue(entered.is_set())
            self.assertEqual(calls, [1])
            self.assertTrue(lock.locked())
            await self._assert_invalid_state(ctrl.move(0.5, 0.5))
            await self._assert_invalid_state(ctrl.read_ack())
            self.assertEqual(transport.open_calls, 0)
            self.assertEqual(transport.writes, [])
            self.assertEqual(transport.read_calls, 0)
        finally:
            release.set()
        self.assertTrue(await asyncio.to_thread(finished.wait, 1))
        for _ in range(50):
            if not lock.locked():
                break
            await asyncio.sleep(0.01)
        self.assertFalse(lock.locked())

    async def test_close_cancellation_sets_barrier_and_holds_lock_until_native_settles(self):
        entered, release, finished, calls, blocked = self._close_blocker()
        transport = _Transport(close_hook=blocked)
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
            await self._assert_invalid_state(ctrl.click(0.5, 0.5, dry_run=True))
            await self._assert_invalid_state(ctrl.read_ack())
            self.assertEqual(transport.open_calls, 0)
            self.assertEqual(transport.writes, [])
            self.assertEqual(transport.read_calls, 0)
        finally:
            release.set()
        self.assertTrue(await asyncio.to_thread(finished.wait, 1))
        for _ in range(50):
            if not lock.locked():
                break
            await asyncio.sleep(0.01)
        self.assertFalse(lock.locked())

    async def test_close_between_double_click_frames_stops_next_action_frame(self):
        first_write = threading.Event()

        def write_hook(count, _data):
            if count == 1:
                first_write.set()

        transport = _Transport(write_hook=write_hook)
        ctrl = HidController(HidConfig(key_interval_ms=50), transport=transport)
        action = asyncio.create_task(ctrl.click(0.5, 0.5, click_count=2))
        closer = None
        try:
            self.assertTrue(await asyncio.to_thread(first_write.wait, 1))
            closer = asyncio.create_task(ctrl.close())
            await asyncio.sleep(0)
            await self._assert_invalid_state(action)
            self.assertEqual((await closer)["closed"], True)
            self.assertEqual(len(transport.writes), 2, "only the first click and its release may be sent")
        finally:
            if not action.done():
                action.cancel()
            if closer is not None and not closer.done():
                closer.cancel()
            await asyncio.gather(action, closer, return_exceptions=True)

    async def test_close_during_fragmented_ack_stops_next_native_read(self):
        frame = ch9329_frame(0x80, b"\x00")
        entered = threading.Event()
        release = threading.Event()

        def read_hook(_size, calls):
            if calls == 1:
                entered.set()
                if not release.wait(1):
                    raise RuntimeError("test barrier timed out")
                return frame[:3]
            return frame[3:]

        transport = _Transport(read_hook=read_hook)
        ctrl = HidController(HidConfig(ack_timeout_s=1), transport=transport)
        action = asyncio.create_task(ctrl.read_ack())
        closer = None
        try:
            self.assertTrue(await asyncio.to_thread(entered.wait, 1))
            closer = asyncio.create_task(ctrl.close())
            await asyncio.sleep(0)
            release.set()
            await self._assert_invalid_state(action)
            self.assertEqual((await closer)["closed"], True)
            self.assertEqual(transport.read_calls, 1)
        finally:
            release.set()
            if not action.done():
                action.cancel()
            if closer is not None and not closer.done():
                closer.cancel()
            await asyncio.gather(action, closer, return_exceptions=True)
