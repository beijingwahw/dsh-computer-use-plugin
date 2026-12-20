import asyncio
import sys
import time
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock

_SVC_ROOT = str(Path(__file__).resolve().parents[1])
if _SVC_ROOT not in sys.path:
    sys.path.insert(0, _SVC_ROOT)

from dsh_physical import routes  # noqa: E402
from dsh_physical.dispatch_budget import current_budget  # noqa: E402


class _Request:
    def __init__(self, disconnect=None):
        self.disconnect = disconnect

    async def receive(self):
        if self.disconnect is None:
            await asyncio.Event().wait()
        await self.disconnect.wait()
        return {"type": "http.disconnect"}


class AtomicDeadlineDrainTests(unittest.IsolatedAsyncioTestCase):
    async def test_parallel_ingress_budgets_are_scoped_to_the_operation(self):
        parent = current_budget.get()
        seen = []
        ready = asyncio.Event()

        async def operation():
            own = current_budget.get()
            seen.append(own)
            if len(seen) == 2:
                ready.set()
            await ready.wait()
            self.assertIs(own, current_budget.get())
            self.assertIsNotNone(own)
            return own.deadline

        deadlines = [time.monotonic() + 5, time.monotonic() + 10]
        calls = []
        for deadline in deadlines:
            request = _Request()
            request.scope = {"dsh.dispatch_deadline": deadline}
            calls.append(routes._with_atomic_deadline(request, operation(), 15_000))
        self.assertEqual(await asyncio.gather(*calls), deadlines)
        self.assertIsNot(seen[0], seen[1])
        self.assertIs(current_budget.get(), parent)

    async def test_expired_ingress_budget_never_starts_an_operation(self):
        request = _Request()
        request.scope = {"dsh.dispatch_deadline": 0}
        operation = AsyncMock()
        with self.assertRaises(routes.PhysicalError) as error:
            await routes._with_atomic_deadline(request, operation(), 15_000)
        self.assertEqual(error.exception.kind, routes.ErrorKind.ACTION_TIMEOUT)
        self.assertEqual(error.exception.delivery, "not_sent")
        operation.assert_not_awaited()

    async def test_timeout_returns_before_native_drain_and_keeps_lock_until_settlement(self):
        entered = asyncio.Event()
        cancelled = asyncio.Event()
        release = asyncio.Event()
        drained = asyncio.Event()
        lock = asyncio.Lock()

        async def operation():
            async with lock:
                entered.set()
                try:
                    await asyncio.Event().wait()
                except asyncio.CancelledError:
                    cancelled.set()
                    await release.wait()
                    drained.set()
                    return {"late": True}

        call = asyncio.create_task(routes._with_atomic_deadline(_Request(), operation(), 20, "test action"))
        try:
            await asyncio.wait_for(entered.wait(), 0.2)
            done, _pending = await asyncio.wait({call}, timeout=0.2)
            self.assertIn(call, done, "deadline must not wait for native drain")
            with self.assertRaises(asyncio.TimeoutError):
                await call
            self.assertTrue(cancelled.is_set())
            self.assertTrue(lock.locked())
            self.assertFalse(drained.is_set())
        finally:
            release.set()
            await asyncio.gather(call, return_exceptions=True)
        await asyncio.wait_for(drained.wait(), 0.2)
        self.assertFalse(lock.locked())

    async def test_disconnect_returns_before_native_drain(self):
        entered = asyncio.Event()
        cancelled = asyncio.Event()
        release = asyncio.Event()
        drained = asyncio.Event()
        disconnect = asyncio.Event()

        async def operation():
            entered.set()
            try:
                await asyncio.Event().wait()
            except asyncio.CancelledError:
                cancelled.set()
                await release.wait()
                drained.set()
                return {"late": True}

        call = asyncio.create_task(routes._with_atomic_deadline(
            _Request(disconnect), operation(), 1_000, "test action",
        ))
        try:
            await asyncio.wait_for(entered.wait(), 0.2)
            disconnect.set()
            done, _pending = await asyncio.wait({call}, timeout=0.2)
            self.assertIn(call, done, "disconnect must not wait for native drain")
            with self.assertRaises(asyncio.TimeoutError):
                await call
            self.assertTrue(cancelled.is_set())
            self.assertFalse(drained.is_set())
        finally:
            release.set()
            await asyncio.gather(call, return_exceptions=True)
        await asyncio.wait_for(drained.wait(), 0.2)

    async def test_outer_cancellation_returns_before_native_drain(self):
        entered = asyncio.Event()
        cancelled = asyncio.Event()
        release = asyncio.Event()
        drained = asyncio.Event()

        async def operation():
            entered.set()
            try:
                await asyncio.Event().wait()
            except asyncio.CancelledError:
                cancelled.set()
                await release.wait()
                drained.set()
                return {"late": True}

        call = asyncio.create_task(routes._with_atomic_deadline(
            _Request(), operation(), 1_000, "test action",
        ))
        try:
            await asyncio.wait_for(entered.wait(), 0.2)
            call.cancel()
            done, _pending = await asyncio.wait({call}, timeout=0.2)
            self.assertIn(call, done, "outer cancellation must not wait for native drain")
            with self.assertRaises(asyncio.CancelledError):
                await call
            self.assertTrue(cancelled.is_set())
            self.assertFalse(drained.is_set())
        finally:
            release.set()
            await asyncio.gather(call, return_exceptions=True)
        await asyncio.wait_for(drained.wait(), 0.2)

    async def test_late_native_exception_is_consumed(self):
        loop = asyncio.get_running_loop()
        seen = []
        previous = loop.get_exception_handler()

        def handler(_loop, context):
            seen.append(context)

        loop.set_exception_handler(handler)
        entered = asyncio.Event()
        release = asyncio.Event()
        finished = asyncio.Event()

        async def operation():
            entered.set()
            try:
                await asyncio.Event().wait()
            except asyncio.CancelledError:
                await release.wait()
                finished.set()
                raise RuntimeError("late native failure")

        call = asyncio.create_task(routes._with_atomic_deadline(
            _Request(), operation(), 20, "test action",
        ))
        try:
            await asyncio.wait_for(entered.wait(), 0.2)
            done, _pending = await asyncio.wait({call}, timeout=0.2)
            self.assertIn(call, done)
            with self.assertRaises(asyncio.TimeoutError):
                await call
            release.set()
            await asyncio.wait_for(finished.wait(), 0.2)
            for _ in range(20):
                await asyncio.sleep(0)
            self.assertEqual(seen, [])
        finally:
            release.set()
            await asyncio.gather(call, return_exceptions=True)
            loop.set_exception_handler(previous)

    async def test_normal_completion_returns_result_and_cancels_disconnect_watcher(self):
        request = _Request()
        request.receive = AsyncMock(side_effect=asyncio.CancelledError)

        async def operation():
            return {"ok": True}

        result = await routes._with_atomic_deadline(request, operation(), 1_000, "test action")
        self.assertEqual(result, {"ok": True})
