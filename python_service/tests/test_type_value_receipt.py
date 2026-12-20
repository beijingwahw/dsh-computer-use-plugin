"""type_text 的 UIA value_match 回执接线（全离线，零物理注入）。"""
from __future__ import annotations

import asyncio
import sys
import threading
import time
import types
import unittest
from unittest.mock import AsyncMock, Mock, call, patch

from dsh_physical import atomic as dsh_atomic
from dsh_physical import input as dsh_input
from dsh_physical.config import ActionConfig
from dsh_physical.focus_rect import FocusValueSnapshot


class _Input:
    def __init__(self) -> None:
        self.calls: list[str] = []

    def failSafeCheck(self) -> None:
        self.calls.append("failSafeCheck")

    def size(self):
        return (1000, 1000)


class TypeValueReceiptTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self) -> None:
        self.patches = ExitStack()
        self.addCleanup(self.patches.close)
        self.patches.enter_context(patch.object(dsh_input, "_io_lock", asyncio.Lock()))
        self.fake = _Input()
        self.patches.enter_context(patch.object(dsh_input, "_get_pyautogui", return_value=self.fake))
        self.patches.enter_context(patch.object(dsh_input, "sys", types.SimpleNamespace(platform="win32")))
        self.patches.enter_context(patch.object(dsh_input, "_newline_plan", return_value=[("uni", 0)], create=True))
        self.sender = self.patches.enter_context(patch.object(dsh_input, "_type_unicode", return_value=2, create=True))
        self.ctrl = dsh_input.InputController(ActionConfig(pause_after_action_ms=0))

    async def test_default_path_keeps_legacy_receipt_and_never_probes(self) -> None:
        capture = Mock(side_effect=AssertionError("UIA probe must stay off"))
        verify = Mock(side_effect=AssertionError("UIA verify must stay off"))
        with patch.object(dsh_input, "capture_focused_value", capture), \
             patch.object(dsh_input, "verify_focused_value", verify):
            result = await self.ctrl.type_text("x")
        self.assertEqual(result, {"typed_chars": 1})
        capture.assert_not_called()
        verify.assert_not_called()

    async def test_verify_value_attaches_boolean_receipt(self) -> None:
        before = FocusValueSnapshot(available=True, value="old", runtime_id=(1, 2, 3), control_type="EditControl")
        capture = Mock(return_value=before)
        verify = Mock(return_value={"available": True, "matched": True, "reason": "matched", "control_type": "EditControl"})
        with patch.object(dsh_input, "capture_focused_value", capture), \
             patch.object(dsh_input, "verify_focused_value", verify):
            result = await self.ctrl.type_text("x", verify_value=True)
        self.assertEqual(result["typed_chars"], 1)
        self.assertEqual(result["value_match"]["matched"], True)
        capture.assert_called_once_with()
        verify.assert_called_once_with("x", before, clear_first=False)

    async def test_verify_value_retries_transient_mismatch_until_match(self) -> None:
        before = FocusValueSnapshot(available=True, value="old", runtime_id=(1, 2, 3), control_type="EditControl")
        mismatch = {"available": True, "matched": False, "reason": "value_mismatch", "control_type": "EditControl"}
        matched = {"available": True, "matched": True, "reason": "matched", "control_type": "EditControl"}
        with patch.object(dsh_input, "capture_focused_value", return_value=before), \
             patch.object(dsh_input, "verify_focused_value", side_effect=[mismatch, mismatch, matched]) as verify, \
             patch.object(dsh_input, "_VALUE_VERIFY_TIMEOUT_MS", 1_000), \
             patch.object(dsh_input, "_VALUE_VERIFY_POLL_MS", 0):
            result = await self.ctrl.type_text("x", verify_value=True)
        self.assertEqual(result["value_match"], matched)
        self.assertEqual(verify.call_args_list, [call("x", before, clear_first=False)] * 3)
        self.sender.assert_called_once_with("x")

    async def test_verify_value_timeout_returns_last_real_mismatch(self) -> None:
        before = FocusValueSnapshot(available=True, value="old", runtime_id=(1, 2, 3), control_type="EditControl")
        mismatch = {"available": True, "matched": False, "reason": "value_mismatch", "control_type": "EditControl"}
        with patch.object(dsh_input, "capture_focused_value", return_value=before), \
             patch.object(dsh_input, "verify_focused_value", return_value=mismatch) as verify, \
             patch.object(dsh_input, "_VALUE_VERIFY_TIMEOUT_MS", 0), \
             patch.object(dsh_input, "_VALUE_VERIFY_POLL_MS", 0):
            result = await self.ctrl.type_text("x", verify_value=True)
        self.assertEqual(result["value_match"], mismatch)
        verify.assert_called_once_with("x", before, clear_first=False)
        self.sender.assert_called_once_with("x")

    async def test_slow_verify_read_is_bounded_and_never_replays_input(self) -> None:
        before = FocusValueSnapshot(available=True, value="old", runtime_id=(1, 2, 3), control_type="EditControl")
        mismatch = {"available": True, "matched": False, "reason": "value_mismatch", "control_type": "EditControl"}
        entered, release, finished = threading.Event(), threading.Event(), threading.Event()

        def slow_verify(*_args, **_kwargs):
            entered.set()
            try:
                if not release.wait(2):
                    raise RuntimeError("test barrier timed out")
                return mismatch
            finally:
                finished.set()

        with patch.object(dsh_input, "capture_focused_value", return_value=before), \
             patch.object(dsh_input, "verify_focused_value", side_effect=slow_verify), \
             patch.object(dsh_input, "_VALUE_VERIFY_TIMEOUT_MS", 30), \
             patch.object(dsh_input, "_VALUE_VERIFY_POLL_MS", 0):
            started = time.monotonic()
            try:
                result = await self.ctrl.type_text("x", verify_value=True)
            finally:
                release.set()
                self.assertTrue(await asyncio.to_thread(finished.wait, 1))
            elapsed = time.monotonic() - started
        self.assertLess(elapsed, 0.5, "one slow UIA read must not extend the verification budget indefinitely")
        self.assertEqual(result["value_match"], {"available": False, "reason": "value_verification_timeout"})
        self.assertFalse(dsh_input._get_lock().locked(), "timed-out read-only UIA work must not retain the physical IO lock")
        self.sender.assert_called_once_with("x")

    async def test_cancellation_during_verify_never_replays_input(self) -> None:
        before = FocusValueSnapshot(available=True, value="old", runtime_id=(1, 2, 3), control_type="EditControl")
        entered, release, finished = threading.Event(), threading.Event(), threading.Event()

        def slow_verify(*_args, **_kwargs):
            entered.set()
            try:
                if not release.wait(2):
                    raise RuntimeError("test barrier timed out")
                return {"available": True, "matched": True, "reason": "matched"}
            finally:
                finished.set()

        with patch.object(dsh_input, "capture_focused_value", return_value=before), \
             patch.object(dsh_input, "verify_focused_value", side_effect=slow_verify), \
             patch.object(dsh_input, "_VALUE_VERIFY_TIMEOUT_MS", 1_000), \
             patch.object(dsh_input, "_VALUE_VERIFY_POLL_MS", 0):
            operation = asyncio.create_task(self.ctrl.type_text("x", verify_value=True))
            try:
                self.assertTrue(await asyncio.to_thread(entered.wait, 1))
                operation.cancel("caller cancelled during read-only verification")
                done, _pending = await asyncio.wait({operation}, timeout=0.2)
                self.assertIn(operation, done, "read-only verification cancellation must not drain a stuck UIA worker")
                with self.assertRaises(asyncio.CancelledError):
                    await operation
                self.assertFalse(dsh_input._get_lock().locked(), "cancelled read-only UIA work must release the physical IO lock")
            finally:
                release.set()
                await asyncio.gather(operation, return_exceptions=True)
                self.assertTrue(await asyncio.to_thread(finished.wait, 1))
        self.sender.assert_called_once_with("x")

    async def test_slow_before_snapshot_is_bounded_and_still_types_once(self) -> None:
        before = FocusValueSnapshot(available=True, value="old", runtime_id=(1, 2, 3), control_type="EditControl")
        entered, release, finished = threading.Event(), threading.Event(), threading.Event()

        def slow_capture():
            entered.set()
            try:
                if not release.wait(2):
                    raise RuntimeError("test barrier timed out")
                return before
            finally:
                finished.set()

        verify = Mock(return_value={"available": True, "matched": True, "reason": "matched"})
        with patch.object(dsh_input, "capture_focused_value", side_effect=slow_capture), \
             patch.object(dsh_input, "verify_focused_value", verify), \
             patch.object(dsh_input, "_UIA_READ_TIMEOUT_MS", 30), \
             patch.object(dsh_input, "_VALUE_VERIFY_POLL_MS", 0):
            started = time.monotonic()
            try:
                result = await self.ctrl.type_text("x", verify_value=True)
            finally:
                release.set()
                self.assertTrue(await asyncio.to_thread(finished.wait, 1))
            elapsed = time.monotonic() - started
        self.assertLess(elapsed, 0.5, "slow pre-input UIA snapshot must not block physical typing indefinitely")
        self.assertEqual(result["value_match"], {"available": False, "reason": "before_value_timeout"})
        verify.assert_not_called()
        self.sender.assert_called_once_with("x")

    async def test_busy_uia_pool_degrades_without_queuing_or_replaying_input(self) -> None:
        from concurrent.futures import Future
        from dsh_physical import executors
        from dsh_physical.errors import ErrorKind, PhysicalError

        before = FocusValueSnapshot(available=True, value="old", runtime_id=(1, 2, 3), control_type="EditControl")
        first = Future()
        first.set_result(before)
        pool = types.SimpleNamespace(submit_if_idle=Mock(side_effect=[
            first,
            PhysicalError(ErrorKind.BUSY, "SENTINEL-SECRET busy"),
        ]))
        original_get = executors.get

        def get_pool(name):
            return pool if name == executors.UIA_POOL else original_get(name)

        with patch.object(executors, "get", side_effect=get_pool) as get_mock, \
             patch.object(dsh_input, "capture_focused_value", return_value=before), \
             patch.object(dsh_input, "verify_focused_value") as verify:
            result = await self.ctrl.type_text("x", verify_value=True)
        uia_calls = [item for item in get_mock.call_args_list if item.args[0] == executors.UIA_POOL]
        self.assertEqual(uia_calls, [call(executors.UIA_POOL), call(executors.UIA_POOL)])
        self.assertEqual(result["value_match"], {"available": False, "reason": "value_verification_busy"})
        self.assertNotIn("SENTINEL-SECRET", repr(result))
        verify.assert_not_called()
        self.sender.assert_called_once_with("x")

    async def test_busy_uia_pool_before_snapshot_still_types_once(self) -> None:
        from dsh_physical import executors
        from dsh_physical.errors import ErrorKind, PhysicalError

        pool = types.SimpleNamespace(submit_if_idle=Mock(side_effect=PhysicalError(
            ErrorKind.BUSY, "SENTINEL-SECRET busy",
        )))
        capture = Mock(side_effect=AssertionError("busy submission must not execute the probe"))
        verify = Mock(side_effect=AssertionError("busy submission must not execute verification"))
        original_get = executors.get

        def get_pool(name):
            return pool if name == executors.UIA_POOL else original_get(name)

        with patch.object(executors, "get", side_effect=get_pool) as get_mock, \
             patch.object(dsh_input, "capture_focused_value", capture), \
             patch.object(dsh_input, "verify_focused_value", verify):
            result = await self.ctrl.type_text("x", verify_value=True)
        uia_calls = [item for item in get_mock.call_args_list if item.args[0] == executors.UIA_POOL]
        self.assertEqual(uia_calls, [call(executors.UIA_POOL)])
        self.assertEqual(result["value_match"], {"available": False, "reason": "before_value_busy"})
        self.assertNotIn("SENTINEL-SECRET", repr(result))
        capture.assert_not_called()
        verify.assert_not_called()
        self.sender.assert_called_once_with("x")

    async def test_queued_uia_read_cancellation_never_executes_probe(self) -> None:
        from concurrent.futures import Future
        from dsh_physical import executors

        queued = Future()
        action = Mock()
        pool = types.SimpleNamespace(submit_if_idle=Mock(return_value=queued))
        with patch.object(executors, "get", return_value=pool) as get_pool:
            operation = asyncio.create_task(dsh_input._run_uia_read(action, timeout_s=1))
            await asyncio.sleep(0)
            operation.cancel()
            with self.assertRaises(asyncio.CancelledError):
                await operation
        get_pool.assert_called_once_with(executors.UIA_POOL)
        pool.submit_if_idle.assert_called_once()
        self.assertTrue(queued.cancelled())
        action.assert_not_called()

    async def test_abandoned_uia_read_late_exception_is_consumed(self) -> None:
        from concurrent.futures import Future
        from dsh_physical import executors

        worker = Future()
        worker.set_running_or_notify_cancel()
        pool = types.SimpleNamespace(submit_if_idle=Mock(return_value=worker))
        loop = asyncio.get_running_loop()
        contexts: list[dict] = []
        previous_handler = loop.get_exception_handler()
        loop.set_exception_handler(lambda _loop, context: contexts.append(context))
        try:
            with patch.object(executors, "get", return_value=pool):
                with self.assertRaises(dsh_input._UiaReadTimeout):
                    await dsh_input._run_uia_read(lambda: None, timeout_s=0.01)
                worker.set_exception(RuntimeError("SENTINEL-SECRET"))
                await asyncio.sleep(0)
                await asyncio.sleep(0)
        finally:
            loop.set_exception_handler(previous_handler)
        self.assertEqual(contexts, [])
        self.assertNotIn("SENTINEL-SECRET", repr(contexts))

    async def test_verify_value_does_not_retry_unavailable(self) -> None:
        before = FocusValueSnapshot(available=True, value="old", runtime_id=(1, 2, 3), control_type="EditControl")
        unavailable = {"available": False, "reason": "focused_control_changed"}
        with patch.object(dsh_input, "capture_focused_value", return_value=before), \
             patch.object(dsh_input, "verify_focused_value", return_value=unavailable) as verify, \
             patch.object(dsh_input, "_VALUE_VERIFY_TIMEOUT_MS", 1_000), \
             patch.object(dsh_input, "_VALUE_VERIFY_POLL_MS", 0):
            result = await self.ctrl.type_text("x", verify_value=True)
        self.assertEqual(result["value_match"], unavailable)
        verify.assert_called_once_with("x", before, clear_first=False)

    async def test_verify_value_exception_is_fail_open_and_private(self) -> None:
        before = FocusValueSnapshot(available=True, value="old", runtime_id=(1, 2, 3), control_type="EditControl")
        with patch.object(dsh_input, "capture_focused_value", return_value=before), \
             patch.object(dsh_input, "verify_focused_value", side_effect=RuntimeError("SENTINEL-SECRET")) as verify:
            result = await self.ctrl.type_text("x", verify_value=True)
        self.assertEqual(result["value_match"], {"available": False, "reason": "value_verification_failed"})
        self.assertNotIn("SENTINEL-SECRET", repr(result))
        verify.assert_called_once_with("x", before, clear_first=False)
        self.sender.assert_called_once_with("x")

    async def test_retry_helper_forwards_clear_first_on_every_attempt(self) -> None:
        before = FocusValueSnapshot(available=True, value="old", runtime_id=(1, 2, 3), control_type="EditControl")
        mismatch = {"available": True, "matched": False, "reason": "value_mismatch"}
        matched = {"available": True, "matched": True, "reason": "matched"}
        with patch.object(dsh_input, "verify_focused_value", side_effect=[mismatch, matched]) as verify, \
             patch.object(dsh_input, "_VALUE_VERIFY_TIMEOUT_MS", 1_000), \
             patch.object(dsh_input, "_VALUE_VERIFY_POLL_MS", 0):
            result = await dsh_input._verify_focused_value_with_retry("x", before, clear_first=True)
        self.assertEqual(result, matched)
        self.assertEqual(verify.call_args_list, [call("x", before, clear_first=True)] * 2)

    async def test_verify_probe_failure_is_fail_open(self) -> None:
        with patch.object(dsh_input, "capture_focused_value", side_effect=RuntimeError("SENTINEL-SECRET")):
            result = await self.ctrl.type_text("x", verify_value=True)
        self.assertEqual(result["value_match"], {"available": False, "reason": "before_value_unavailable"})
        self.assertNotIn("SENTINEL-SECRET", repr(result))
        self.sender.assert_called_once_with("x")

    async def test_dry_run_never_probes_or_attaches_value_match(self) -> None:
        capture = Mock(side_effect=AssertionError("dry-run must not probe"))
        with patch.object(dsh_input, "capture_focused_value", capture):
            result = await self.ctrl.type_text("x", dry_run=True, verify_value=True)
        self.assertEqual(result, {"typed_chars": 1})
        capture.assert_not_called()
        self.sender.assert_not_called()

    async def test_atomic_verify_value_reaches_shared_core_receipt(self) -> None:
        screen = types.SimpleNamespace(
            capture=AsyncMock(return_value=(None, {})),
            wait_stable=AsyncMock(return_value={"stable": True}),
        )
        receipt = {"typed_chars": 1, "value_match": {"available": True, "matched": True}}
        ctrl = types.SimpleNamespace(type_core=AsyncMock(return_value=receipt))
        result = await dsh_atomic.run_atomic_action(
            screen, ctrl, "type_text", {"text": "x", "verify_value": True},
        )
        ctrl.type_core.assert_awaited_once_with("x", False, False, True)
        self.assertEqual(result["receipt"], receipt)

    async def test_atomic_post_dispatch_settle_timeout_preserves_receipt(self) -> None:
        screen = types.SimpleNamespace(
            capture=AsyncMock(return_value=(None, {})),
            wait_stable=AsyncMock(side_effect=asyncio.TimeoutError),
        )
        receipt = {"typed_chars": 1, "value_match": {"available": True, "matched": True}}
        ctrl = types.SimpleNamespace(type_core=AsyncMock(return_value=receipt))
        result = await dsh_atomic.run_atomic_action(
            screen, ctrl, "type_text", {"text": "x", "verify_value": True},
        )
        ctrl.type_core.assert_awaited_once_with("x", False, False, True)
        self.assertEqual(result["receipt"], receipt)
        self.assertFalse(result["after"]["stable"])
        self.assertEqual(result["after"]["note"], "settle-timeout-after-dispatch")


from contextlib import ExitStack  # noqa: E402


if __name__ == "__main__":
    unittest.main()
