"""Input emergency stops must not move the pointer, relax safety, or replay actions."""
import array
import asyncio
import importlib.util
import json
import sys
import tempfile
import threading
import unittest
from contextlib import ExitStack
from pathlib import Path
from types import ModuleType, SimpleNamespace
from unittest.mock import AsyncMock, Mock, call, patch

_SVC_ROOT = str(Path(__file__).resolve().parents[1])
if _SVC_ROOT not in sys.path:
    sys.path.insert(0, _SVC_ROOT)

from dsh_physical import android as dsh_android
from dsh_physical import atomic as dsh_atomic
from dsh_physical import input as dsh_input
from dsh_physical import routes as dsh_routes
from dsh_physical import screen as dsh_screen
from dsh_physical.executors import BoundedWorkerPool
from dsh_physical.dispatch_budget import current_budget, DispatchBudget
from fastapi import FastAPI
from pydantic import ValidationError

from dsh_physical.atomic import _verb_args, run_atomic_action
from dsh_physical.config import ActionConfig, AndroidConfig, AuthConfig
from dsh_physical.errors import ErrorKind, PhysicalError, safe_call
from dsh_physical.routes import (
    AtomicActionRequest,
    ClickRequest,
    DragRequest,
    HotkeyRequest,
    ScrollRequest,
    TypeRequest,
    action as atomic_action_route,
    click_mouse as click_mouse_route,
    drag_mouse as drag_mouse_route,
    press_hotkey as press_hotkey_route,
)


class FailSafeException(Exception):
    pass


class FakeInput:
    def __init__(self, failure, occurrence=1):
        self.failure = failure
        self.occurrence = occurrence
        self.calls = []
        self.safety_changes = []
        self._failsafe = True
        self.keyboardMapping = {
            key: index for index, key in enumerate(
                ("ctrl", "win", "command", "alt", "shift", "s", "a", "backspace",
                 *"abcdefghijklmnopqrstuvwxyz0123456789"), 1,
            )
        }
        self.platformModule = self

    @property
    def FAILSAFE(self):
        return self._failsafe

    @FAILSAFE.setter
    def FAILSAFE(self, value):
        self.safety_changes.append(value)
        self._failsafe = value

    def size(self):
        return (1000, 1000)

    def _call(self, name):
        self.calls.append(name)
        if name == self.failure and self.calls.count(name) == self.occurrence:
            raise FailSafeException("emergency stop")

    def click(self, *args, **kwargs):
        self._call("click")

    def _keyDown(self, key):
        self._call("keyDown")

    def _keyUp(self, key):
        self._call("keyUp")

    def keyDown(self, key):
        self._call("keyDown")

    def keyUp(self, key):
        self._call("keyUp")

    def press(self, *args, **kwargs):
        self._call("press")

    def scroll(self, *args, **kwargs):
        self._call("scroll")

    def hscroll(self, *args, **kwargs):
        self._call("hscroll")

    def moveTo(self, *args, **kwargs):
        self._call("moveTo")

    def mouseDown(self, *args, **kwargs):
        self._call("mouseDown")

    def mouseUp(self, *args, **kwargs):
        self._call("mouseUp")

    def typewrite(self, *args, **kwargs):
        self._call("typewrite")

    def failSafeCheck(self):
        self._call("failSafeCheck")


class FakeHidTransport:
    def __init__(self, *, fail_writes=(), fail_flushes=(), block_write=None):
        self.written = []
        self.write_attempts = 0
        self.flush_attempts = 0
        self.fail_writes = set(fail_writes)
        self.fail_flushes = set(fail_flushes)
        self.block_write = block_write
        self.write_entered = threading.Event()
        self.write_proceed = threading.Event()
        self._open = False
        self._lock = threading.Lock()

    def open(self):
        self._open = True

    def write(self, data):
        with self._lock:
            self.write_attempts += 1
            attempt = self.write_attempts
            self.written.append(bytes(data))
        if attempt == self.block_write:
            self.write_entered.set()
            if not self.write_proceed.wait(3):
                raise RuntimeError("test write barrier timed out")
        if attempt in self.fail_writes:
            raise OSError(f"write {attempt} failed")

    def read(self, size):
        return b""

    def flush(self):
        with self._lock:
            self.flush_attempts += 1
            attempt = self.flush_attempts
        if attempt in self.fail_flushes:
            raise OSError(f"flush {attempt} failed")

    def close(self):
        self._open = False

    def describe(self):
        return {"backend": "fake", "open": self._open}


class TestInputEmergencyStop(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.patches = ExitStack()
        self.addCleanup(self.patches.close)
        self.patches.enter_context(patch.object(dsh_input, "_io_lock", asyncio.Lock()))
        self.ctrl = dsh_input.InputController(ActionConfig(pause_after_action_ms=0))
        self.ctrl._screen_size = (1000, 1000)
        self.ctrl.get_screen_size = AsyncMock(return_value=(1000, 1000))

    async def check_failure(self, verb, params, failure, expected, *, atomic=False, occurrence=1):
        fake = FakeInput(failure, occurrence)
        screen = SimpleNamespace(
            capture=AsyncMock(return_value=(None, {})),
            wait_stable=AsyncMock(return_value={}),
        )

        async def invoke():
            if atomic:
                return await run_atomic_action(screen, self.ctrl, verb, params)
            methods = {
                "click_mouse": self.ctrl.click,
                "type_text": self.ctrl.type_text,
                "scroll_page": self.ctrl.scroll,
                "press_hotkey": self.ctrl.press_hotkey,
                "drag_mouse": self.ctrl.drag,
                "move_mouse": self.ctrl.move,
            }
            return await methods[verb](**params)

        with patch.object(dsh_input, "_get_pyautogui", return_value=fake), \
             patch.object(dsh_input, "sys", SimpleNamespace(platform="linux")):
            response = await safe_call(invoke)()
        self.assertEqual(fake.safety_changes, [], "the emergency stop must never be disabled")
        self.assertEqual(fake.calls, expected, "no recovery movement, replay, or later sub-action")
        self.assertEqual(response["status"], "failure")
        self.assertEqual(response["error"]["kind"], "internal_error")
        self.assertIn("FailSafeException", response["error"]["detail"])
        self.assertNotIn("delivery", response["error"], "partial input is not proven undelivered")
        self.assertTrue(fake.FAILSAFE)
        self.assertEqual(screen.capture.await_count, int(atomic))
        screen.wait_stable.assert_not_awaited()

    async def test_direct_and_atomic_first_dispatch_stop(self):
        cases = [
            ("click_mouse", {"x": 0.4, "y": 0.6}, "click"),
            ("type_text", {"text": "test", "clear_first": True}, "keyDown"),
            ("type_text", {"text": "test"}, "keyDown"),
            ("press_hotkey", {"keys": ["ctrl", "s"]}, "keyDown"),
            ("scroll_page", {"direction": "up", "amount": 3}, "scroll"),
            ("scroll_page", {"direction": "down", "amount": 3}, "scroll"),
            ("scroll_page", {"direction": "left", "amount": 3}, "hscroll"),
            ("scroll_page", {"direction": "right", "amount": 3}, "hscroll"),
            ("drag_mouse", {"start": {"x": 0.4, "y": 0.6}, "end": {"x": 0.5, "y": 0.5}}, "moveTo"),
        ]
        for atomic in (False, True):
            for verb, params, failure in cases:
                with self.subTest(atomic=atomic, verb=verb, params=params):
                    expected = (
                        ["failSafeCheck", "keyDown", "keyUp"]
                        if failure == "keyDown" else [failure]
                    )
                    await self.check_failure(verb, params, failure, expected, atomic=atomic)

    async def test_partial_clear_is_not_repeated(self):
        for atomic in (False, True):
            with self.subTest(atomic=atomic):
                await self.check_failure(
                    "type_text", {"text": "test", "clear_first": True}, "keyDown",
                    [
                        "failSafeCheck", "keyDown", "failSafeCheck", "keyDown",
                        "failSafeCheck", "keyUp", "failSafeCheck", "keyUp",
                        "failSafeCheck", "keyDown", "keyUp",
                    ], atomic=atomic, occurrence=3,
                )

    async def test_partial_drag_is_not_repeated(self):
        params = {"start": {"x": 0.4, "y": 0.6}, "end": {"x": 0.5, "y": 0.5}}
        for atomic in (False, True):
            for failure, occurrence, expected in [
                ("mouseDown", 1, ["moveTo", "mouseDown"]),
                ("moveTo", 2, ["moveTo", "mouseDown", "moveTo"]),
                ("mouseUp", 1, ["moveTo", "mouseDown", "moveTo", "mouseUp"]),
            ]:
                with self.subTest(atomic=atomic, failure=failure):
                    await self.check_failure(
                        "drag_mouse", params, failure, expected,
                        atomic=atomic, occurrence=occurrence,
                    )

    async def test_hover_stop_does_not_move_elsewhere(self):
        await self.check_failure("move_mouse", {"x": 0.4, "y": 0.6}, "moveTo", ["moveTo"])

    async def test_executor_propagates_original_error_once(self):
        for error in (
            FailSafeException("stop"), RuntimeError("partial failure"), TimeoutError("timeout"),
            asyncio.CancelledError("worker stopped"),
        ):
            with self.subTest(error=type(error).__name__):
                action = Mock(side_effect=error)
                fake = FakeInput(None)
                with patch.object(dsh_input, "_get_pyautogui", return_value=fake):
                    with self.assertRaises(type(error)) as raised:
                        await dsh_input._run_in_executor(action, "argument", named="value")
                # R31 期实测立法（Python 3.11 stdlib 律）：asyncio.futures._convert_future_exc
                # 在 concurrent→asyncio 边界对**内建** TimeoutError 逐参重建新实例
                #（`return exceptions.TimeoutError(*exc.args)`，asyncio/futures.py:322）——
                # 同一性（is）在该一类上被 stdlib 通道结构性不可保；CancelledError 实测
                # 保持同一（cancelled 状态复制路径不重建）。故：可保者保 is，stdllib
                # 重建者保 type+args（传播「恰一次、不复制、不吞」的原始语义不变）。
                if type(error) is TimeoutError:
                    self.assertIs(type(raised.exception), TimeoutError)
                    self.assertEqual(raised.exception.args, error.args)
                else:
                    self.assertIs(raised.exception, error)
                self.assertIsNone(raised.exception.__cause__)
                action.assert_called_once_with("argument", named="value")
                self.assertEqual(fake.calls, [])
                self.assertEqual(fake.safety_changes, [])

    async def test_executor_success_is_not_affected(self):
        action = Mock(return_value=17)
        result = await dsh_input._run_in_executor(action, "argument", named="value")
        self.assertEqual(result, 17)
        action.assert_called_once_with("argument", named="value")

    async def test_executor_cancels_queued_input_without_dispatch(self):
        import threading
        from concurrent.futures import Future
        from dsh_physical import executors

        queued = Future()
        action = Mock()
        cancelled = threading.Event()
        pool = SimpleNamespace(submit=Mock(return_value=queued))
        with patch.object(executors, "get", return_value=pool):
            operation = asyncio.create_task(dsh_input._run_in_executor(
                action, "argument", _cancel_event=cancelled,
            ))
            await asyncio.sleep(0)
            pool.submit.assert_called_once()
            operation.cancel()
            with self.assertRaises(asyncio.CancelledError):
                await operation
        self.assertTrue(queued.cancelled())
        self.assertFalse(queued.set_running_or_notify_cancel())
        self.assertTrue(cancelled.is_set())
        action.assert_not_called()

    async def test_executor_cancellation_preserves_worker_failure(self):
        import threading

        entered, proceed = threading.Event(), threading.Event()
        error = RuntimeError("worker failed after cancellation")

        def action():
            entered.set()
            if not proceed.wait(3):
                raise RuntimeError("test barrier timed out")
            raise error

        operation = asyncio.create_task(dsh_input._run_in_executor(action))
        try:
            self.assertTrue(await asyncio.to_thread(entered.wait, 2))
            operation.cancel("first cancellation")
            await asyncio.sleep(0)
            operation.cancel("second cancellation")
            await asyncio.sleep(0)
            self.assertFalse(operation.done())
        finally:
            proceed.set()
            with self.assertRaises(asyncio.CancelledError) as raised:
                await operation
        self.assertIs(raised.exception.__cause__, error)
        self.assertEqual(str(raised.exception), "first cancellation")

    async def test_caller_and_worker_cancellation_keep_both_causes(self):
        from concurrent.futures import Future
        from dsh_physical import executors

        worker = Future()
        worker.set_running_or_notify_cancel()
        pool = SimpleNamespace(submit=Mock(return_value=worker))
        action = Mock()
        cleanup_error = OSError("cleanup failed")
        worker_error = asyncio.CancelledError("worker stopped")
        worker_error.__cause__ = cleanup_error
        with patch.object(executors, "get", return_value=pool):
            operation = asyncio.create_task(dsh_input._run_in_executor(action))
            await asyncio.sleep(0)
            try:
                operation.cancel("caller stopped")
                await asyncio.sleep(0)
                self.assertFalse(operation.done())
            finally:
                worker.set_exception(worker_error)
                with self.assertRaises(asyncio.CancelledError) as raised:
                    await operation
        self.assertEqual(str(raised.exception), "caller stopped")
        self.assertIs(raised.exception.__cause__, worker_error)
        self.assertIs(worker_error.__cause__, cleanup_error)
        action.assert_not_called()

    async def test_unicode_checks_emergency_stop_before_send(self):
        for atomic in (False, True):
            with self.subTest(atomic=atomic):
                fake = FakeInput("failSafeCheck")
                sender = Mock(return_value=8)
                screen = SimpleNamespace(
                    capture=AsyncMock(return_value=(None, {})),
                    wait_stable=AsyncMock(return_value={}),
                )

                async def invoke():
                    if atomic:
                        return await run_atomic_action(screen, self.ctrl, "type_text", {"text": "test"})
                    return await self.ctrl.type_text("test")

                with patch.object(dsh_input, "_get_pyautogui", return_value=fake), \
                     patch.object(dsh_input, "sys", SimpleNamespace(platform="win32")), \
                     patch.object(dsh_input, "_newline_plan", return_value=[("uni", 0)] * 4, create=True), \
                     patch.object(dsh_input, "_type_unicode", sender, create=True):
                    response = await safe_call(invoke)()
                self.assertEqual(response["status"], "failure")
                sender.assert_not_called()
                self.assertEqual(fake.calls, ["failSafeCheck"])
                self.assertEqual(fake.safety_changes, [])
                self.assertNotIn("delivery", response["error"])
                screen.wait_stable.assert_not_awaited()

    async def test_unicode_success_checks_on_input_worker(self):
        import threading

        fake = FakeInput(None)
        order = []
        caller = threading.get_ident()
        fake.failSafeCheck = lambda: order.append(("check", threading.get_ident()))

        def send(text):
            order.append(("send", threading.get_ident()))
            return 8

        with patch.object(dsh_input, "_get_pyautogui", return_value=fake), \
             patch.object(dsh_input, "sys", SimpleNamespace(platform="win32")), \
             patch.object(dsh_input, "_newline_plan", return_value=[("uni", 0)] * 4, create=True), \
             patch.object(dsh_input, "_type_unicode", side_effect=send, create=True) as sender:
            self.assertEqual(await self.ctrl.type_text("test"), {"typed_chars": 4})
        sender.assert_called_once_with("test")
        self.assertEqual([event for event, _ in order], ["check", "send"])
        self.assertEqual(order[0][1], order[1][1])
        self.assertNotEqual(order[0][1], caller)


class TestAtomicRequestContract(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.patches = ExitStack()
        self.addCleanup(self.patches.close)
        self.patches.enter_context(patch.object(dsh_input, "_io_lock", asyncio.Lock()))
        self.ctrl = dsh_input.InputController(ActionConfig(pause_after_action_ms=0))
        self.ctrl._screen_size = (1000, 1000)
        self.ctrl.get_screen_size = AsyncMock(return_value=(1000, 1000))

    def assertTypedEqual(self, actual, expected):
        self.assertIs(type(actual), type(expected))
        if isinstance(expected, dict):
            self.assertEqual(actual.keys(), expected.keys())
            for key in expected:
                self.assertTypedEqual(actual[key], expected[key])
        elif isinstance(expected, (list, tuple)):
            self.assertEqual(len(actual), len(expected))
            for actual_item, expected_item in zip(actual, expected):
                self.assertTypedEqual(actual_item, expected_item)
        else:
            self.assertEqual(actual, expected)

    async def test_double_click_is_two_complete_presses_inside_one_atomic_action(self):
        fake = FakeInput(None)
        screen = SimpleNamespace(
            capture=AsyncMock(return_value=(None, {})),
            wait_stable=AsyncMock(return_value={}),
        )
        with patch.object(dsh_input, "_get_pyautogui", return_value=fake), \
             patch.object(dsh_input, "sys", SimpleNamespace(platform="linux")):
            result = await run_atomic_action(
                screen, self.ctrl, "click_mouse", {"x": 0.4, "y": 0.6, "click_count": 2},
            )
        self.assertEqual(result["receipt"]["click_count"], 2)
        self.assertEqual(fake.calls, ["mouseDown", "mouseUp", "mouseDown", "mouseUp"])
        self.assertEqual(fake.safety_changes, [])

    async def test_double_click_release_failure_cleans_up_without_second_click(self):
        for failure in ("mouseDown", "mouseUp"):
            with self.subTest(failure=failure):
                fake = FakeInput(failure)
                with patch.object(dsh_input, "_get_pyautogui", return_value=fake), \
                     patch.object(dsh_input, "sys", SimpleNamespace(platform="linux")):
                    with self.assertRaises(FailSafeException):
                        await self.ctrl.click(0.4, 0.6, click_count=2)
                expected = ["mouseDown", "mouseUp"] if failure == "mouseDown" else ["mouseDown", "mouseUp", "mouseUp"]
                self.assertEqual(fake.calls, expected)

    async def test_double_click_cleanup_failure_preserves_original_error(self):
        fake = FakeInput("mouseUp")
        original = fake.mouseUp

        def fail_both(*args, **kwargs):
            original(*args, **kwargs)
            raise RuntimeError("release transport lost")

        fake.mouseUp = fail_both
        with patch.object(dsh_input, "_get_pyautogui", return_value=fake), \
             patch.object(dsh_input, "sys", SimpleNamespace(platform="linux")):
            with self.assertRaises(PhysicalError) as caught:
                await self.ctrl.click(0.4, 0.6, click_count=2)
        self.assertEqual(caught.exception.kind, ErrorKind.INTERNAL_ERROR)
        self.assertIn("FailSafeException: emergency stop", caught.exception.detail)
        self.assertIn("RuntimeError: release transport lost", caught.exception.detail)
        self.assertIsInstance(caught.exception.__cause__, FailSafeException)
        self.assertEqual(fake.calls, ["mouseDown", "mouseUp", "mouseUp"])

    async def test_double_click_cancelled_release_cleanup_preserves_original_cancellation(self):
        original = asyncio.CancelledError("first click cancelled")
        cleanup = asyncio.CancelledError("release cleanup cancelled")
        executor = AsyncMock(side_effect=[None, original, cleanup])
        with patch.object(dsh_input, "_get_pyautogui", return_value=FakeInput(None)), \
             patch.object(dsh_input, "sys", SimpleNamespace(platform="linux")), \
             patch.object(dsh_input, "_run_in_executor", executor):
            with self.assertRaises(asyncio.CancelledError) as caught:
                await self.ctrl.click(0.4, 0.6, click_count=2)
        self.assertIs(caught.exception, original)
        self.assertEqual(str(caught.exception), "first click cancelled")
        self.assertIs(caught.exception.__cause__, cleanup)
        self.assertEqual(executor.await_count, 3)

    async def test_double_click_dry_run_has_no_physical_input(self):
        fake = FakeInput(None)
        with patch.object(dsh_input, "_get_pyautogui", return_value=fake), \
             patch.object(dsh_input, "sys", SimpleNamespace(platform="linux")):
            result = await self.ctrl.click(0.4, 0.6, click_count=2, dry_run=True)
        self.assertEqual(result["click_count"], 2)
        self.assertEqual(fake.calls, [])

    async def test_modified_click_and_drag_hold_then_release_modifiers(self):
        fake = FakeInput(None)
        with patch.object(dsh_input, "_get_pyautogui", return_value=fake), \
             patch.object(dsh_input, "sys", SimpleNamespace(platform="linux")):
            await self.ctrl.click(0.4, 0.6, modifiers=["control", "shift"])
            self.assertEqual(fake.calls, ["keyDown", "keyDown", "mouseDown", "mouseUp", "keyUp", "keyUp"])
            fake.calls.clear()
            await self.ctrl.drag(
                {"x": 0.4, "y": 0.6}, {"x": 0.5, "y": 0.5},
                modifiers=["command", "option"],
            )
        self.assertEqual(fake.calls, [
            "keyDown", "keyDown", "moveTo", "mouseDown", "moveTo", "mouseUp", "keyUp", "keyUp",
        ])

    async def test_modified_pointer_failure_releases_without_replay(self):
        fake = FakeInput("mouseDown")
        with patch.object(dsh_input, "_get_pyautogui", return_value=fake), \
             patch.object(dsh_input, "sys", SimpleNamespace(platform="linux")):
            with self.assertRaises(FailSafeException):
                await self.ctrl.click(0.4, 0.6, modifiers=["ctrl", "shift"])
        self.assertEqual(fake.calls, [
            "keyDown", "keyDown", "mouseDown", "mouseUp", "keyUp", "keyUp",
        ])

    async def test_modified_windows_drag_cancellation_releases_modifiers_and_keeps_cause(self):
        fake = FakeInput(None)
        original = asyncio.CancelledError("caller cancelled during press")
        cleanup = OSError("release failed")

        def cancel_press(*args, **kwargs):
            fake._call("mouseDown")
            raise original

        fake.mouseDown = cancel_press
        with patch.object(dsh_input, "_get_pyautogui", return_value=fake), \
             patch.object(dsh_input, "sys", SimpleNamespace(platform="win32")), \
             patch.object(dsh_input, "_left_button_down", return_value=False), \
             patch.object(dsh_input, "_release_left_button", side_effect=cleanup) as release:
            with self.assertRaises(asyncio.CancelledError) as caught:
                await self.ctrl.drag(
                    {"x": 0.4, "y": 0.6}, {"x": 0.5, "y": 0.5},
                    modifiers=["ctrl", "shift"],
                )
        self.assertIs(caught.exception, original)
        self.assertIs(caught.exception.__cause__, cleanup)
        release.assert_called_once_with()
        self.assertEqual(fake.calls, [
            "moveTo", "failSafeCheck", "keyDown", "keyDown", "mouseDown", "keyUp", "keyUp",
        ])

    async def test_modified_windows_drag_keydown_failure_does_not_release_user_mouse(self):
        fake = FakeInput("keyDown", occurrence=2)
        with patch.object(dsh_input, "_get_pyautogui", return_value=fake), \
             patch.object(dsh_input, "sys", SimpleNamespace(platform="win32")), \
             patch.object(dsh_input, "_left_button_down", return_value=False), \
             patch.object(dsh_input, "_release_left_button") as release:
            with self.assertRaises(FailSafeException):
                await self.ctrl.drag(
                    {"x": 0.4, "y": 0.6}, {"x": 0.5, "y": 0.5},
                    modifiers=["ctrl", "shift"],
                )
        release.assert_not_called()
        self.assertEqual(fake.calls, [
            "moveTo", "failSafeCheck", "keyDown", "keyDown", "keyUp", "keyUp",
        ])

    async def test_modified_keydown_partial_delivery_releases_the_attempted_key(self):
        for verb in ("click", "drag"):
            with self.subTest(verb=verb):
                fake = FakeInput("keyDown", occurrence=2)
                with patch.object(dsh_input, "_get_pyautogui", return_value=fake), \
                     patch.object(dsh_input, "sys", SimpleNamespace(platform="linux")):
                    with self.assertRaises(FailSafeException):
                        if verb == "click":
                            await self.ctrl.click(0.4, 0.6, modifiers=["ctrl", "shift"])
                        else:
                            await self.ctrl.drag(
                                {"x": 0.4, "y": 0.6}, {"x": 0.5, "y": 0.5},
                                modifiers=["ctrl", "shift"],
                            )
                self.assertEqual(fake.calls, ["keyDown", "keyDown", "keyUp", "keyUp"])

    async def test_modified_pointer_dry_run_has_no_physical_input(self):
        fake = FakeInput(None)
        with patch.object(dsh_input, "_get_pyautogui", return_value=fake), \
             patch.object(dsh_input, "sys", SimpleNamespace(platform="linux")):
            await self.ctrl.click(0.4, 0.6, modifiers=["ctrl"], dry_run=True)
            await self.ctrl.drag(
                {"x": 0.4, "y": 0.6}, {"x": 0.5, "y": 0.5},
                modifiers=["shift"], dry_run=True,
            )
        self.assertEqual(fake.calls, [])

    async def test_pointer_modifier_models_reject_malformed_values(self):
        for model, params in (
            (ClickRequest, {"x": 0.4, "y": 0.6}),
            (DragRequest, {"start": {"x": 0.4, "y": 0.6}, "end": {"x": 0.5, "y": 0.5}}),
        ):
            for modifiers in ("shift", None, [1], ["unknown"], ["ctrl", "alt", "shift", "cmd", "ctrl"]):
                with self.subTest(model=model.__name__, modifiers=modifiers):
                    with self.assertRaises(ValidationError):
                        model(**params, modifiers=modifiers)
        self.assertEqual(
            ClickRequest(x=0.4, y=0.6, modifiers=["control", "shift"]).modifiers,
            ["ctrl", "shift"],
        )

    async def test_invalid_click_count_is_rejected_before_dispatch(self):
        fake = FakeInput(None)
        screen = SimpleNamespace(capture=AsyncMock(), wait_stable=AsyncMock())
        for value in (0, 3, -1, 1.5, "2", True, None):
            with self.subTest(value=value):
                with self.assertRaises(ValidationError):
                    ClickRequest(x=0.4, y=0.6, click_count=value)
                with self.assertRaises(PhysicalError) as caught:
                    _verb_args("click_mouse", {"x": 0.4, "y": 0.6, "click_count": value})
                self.assertEqual(caught.exception.kind, ErrorKind.INVALID_ARGS)
        with patch.object(dsh_input, "_get_pyautogui", return_value=fake):
            with self.assertRaises(PhysicalError):
                await self.ctrl.click(0.4, 0.6, click_count=3)
        self.assertEqual(fake.calls, [])
        screen.capture.assert_not_awaited()

    async def test_pointer_routes_forward_explicit_modifiers_and_preserve_omission(self):
        from dsh_physical import routes

        ctrl = SimpleNamespace(
            click=AsyncMock(return_value={"ok": True}),
            drag=AsyncMock(return_value={"ok": True}),
        )
        with patch.object(routes, "_get", return_value=ctrl):
            await routes.click_mouse(routes.ClickRequest(
                x=0.4, y=0.6, modifiers=["control", "SHIFT"],
            ))
            await routes.drag_mouse(routes.DragRequest(
                start={"x": 0.4, "y": 0.6}, end={"x": 0.5, "y": 0.5}, modifiers=[],
            ))
            await routes.click_mouse(routes.ClickRequest(x=0.4, y=0.6, modifiers=[]))
            await routes.click_mouse(routes.ClickRequest(x=0.4, y=0.6))
            await routes.drag_mouse(routes.DragRequest(
                start={"x": 0.4, "y": 0.6}, end={"x": 0.5, "y": 0.5},
            ))
        ctrl.click.assert_has_awaits([
            call(0.4, 0.6, "left", 1, dry_run=False, modifiers=["ctrl", "shift"]),
            call(0.4, 0.6, "left", 1, dry_run=False),
            call(0.4, 0.6, "left", 1, dry_run=False),
        ])
        ctrl.drag.assert_has_awaits([
            call({"x": 0.4, "y": 0.6}, {"x": 0.5, "y": 0.5}, dry_run=False),
            call({"x": 0.4, "y": 0.6}, {"x": 0.5, "y": 0.5}, dry_run=False),
        ])

        hid = SimpleNamespace(
            click=AsyncMock(return_value={"frames_sent": 0}),
            drag=AsyncMock(return_value={"frames_sent": 0}),
        )
        with patch.object(routes, "_hid_ctrl", return_value=hid):
            await routes.hid_click(routes.HidClickRequest(
                x=0.4, y=0.6, modifiers=["command", "option"],
            ))
            await routes.hid_click(routes.HidClickRequest(x=0.4, y=0.6, modifiers=[]))
            await routes.hid_click(routes.HidClickRequest(x=0.4, y=0.6))
            await routes.hid_drag(routes.HidDragRequest(
                start={"x": 0.4, "y": 0.6}, end={"x": 0.5, "y": 0.5}, modifiers=["shift"],
            ))
            await routes.hid_drag(routes.HidDragRequest(
                start={"x": 0.4, "y": 0.6}, end={"x": 0.5, "y": 0.5}, modifiers=[],
            ))
            await routes.hid_drag(routes.HidDragRequest(
                start={"x": 0.4, "y": 0.6}, end={"x": 0.5, "y": 0.5},
            ))
        hid.click.assert_has_awaits([
            call(0.4, 0.6, "left", 1, dry_run=False, modifiers=["alt", "cmd"]),
            call(0.4, 0.6, "left", 1, dry_run=False),
            call(0.4, 0.6, "left", 1, dry_run=False),
        ])
        hid.drag.assert_has_awaits([
            call({"x": 0.4, "y": 0.6}, {"x": 0.5, "y": 0.5}, dry_run=False, modifiers=["shift"]),
            call({"x": 0.4, "y": 0.6}, {"x": 0.5, "y": 0.5}, dry_run=False),
            call({"x": 0.4, "y": 0.6}, {"x": 0.5, "y": 0.5}, dry_run=False),
        ])

    async def test_android_modified_pointer_rejects_before_adb_lookup(self):
        from dsh_physical import routes

        requests = (
            routes.ClickRequest(x=0.4, y=0.6, surface="android:emulator-5554", modifiers=["shift"]),
            routes.DragRequest(
                start={"x": 0.4, "y": 0.6}, end={"x": 0.5, "y": 0.5},
                surface="android:emulator-5554", modifiers=["ctrl"],
            ),
        )
        with patch.object(routes, "_android_ctrl") as android:
            for req in requests:
                with self.subTest(model=type(req).__name__):
                    result = await (routes.click_mouse(req) if isinstance(req, routes.ClickRequest)
                                    else routes.drag_mouse(req))
                    self.assertEqual(result["status"], "failure")
                    self.assertEqual(result["error"]["kind"], "invalid_args")
                    self.assertIn("Android", result["error"]["detail"])
        android.assert_not_called()

    def test_public_model_normalization_matches_atomic_arguments(self):
        cases = [
            (ClickRequest, "click_mouse",
             {"x": "0.25", "y": True, "button": "right", "dry_run": True},
             (0.25, 1.0, "right", 1, True)),
            (ScrollRequest, "scroll_page",
             {"direction": "up", "amount": 3.0, "dry_run": True},
             ("up", 3, True)),
            (ScrollRequest, "scroll_page",
             {"direction": "down", "amount": "4"},
             ("down", 4)),
            (ScrollRequest, "scroll_page",
             {"direction": "left"},
             ("left", 3)),
            (ClickRequest, "click_mouse",
             {"x": 0.5, "y": 0.5, "dry_run": False},
             (0.5, 0.5, "left", 1, False)),
            (HotkeyRequest, "press_hotkey",
             {"keys": ["ctrl", "s"], "dry_run": True},
             (["ctrl", "s"], True)),
            (TypeRequest, "type_text",
             {"text": "hello", "clear_first": 1, "dry_run": True},
             ("hello", True, True)),
            (DragRequest, "drag_mouse",
             {"start": {"x": True, "y": "0.2"},
              "end": {"x": "0.8", "y": 0}, "dry_run": True},
             ({"x": 1.0, "y": 0.2}, {"x": 0.8, "y": 0.0}, True)),
            (ClickRequest, "click_mouse",
             {"x": 0.4, "y": 0.6, "modifiers": ["control", "SHIFT"]},
             (0.4, 0.6, "left", 1, False, ["ctrl", "shift"])),
            (ClickRequest, "click_mouse",
             {"x": 0.4, "y": 0.6, "dry_run": True, "modifiers": ["option", "command"]},
             (0.4, 0.6, "left", 1, True, ["alt", "cmd"])),
            (DragRequest, "drag_mouse",
             {"start": {"x": 0.2, "y": 0.3}, "end": {"x": 0.8, "y": 0.9}, "modifiers": []},
             ({"x": 0.2, "y": 0.3}, {"x": 0.8, "y": 0.9})),
            (DragRequest, "drag_mouse",
             {"start": {"x": 0.2, "y": 0.3}, "end": {"x": 0.8, "y": 0.9},
              "dry_run": False, "modifiers": []},
             ({"x": 0.2, "y": 0.3}, {"x": 0.8, "y": 0.9}, False)),
            (ClickRequest, "click_mouse",
             {"x": 0.4, "y": 0.6, "modifiers": []},
             (0.4, 0.6, "left", 1)),
            (ClickRequest, "click_mouse",
             {"x": 0.4, "y": 0.6, "dry_run": False, "modifiers": []},
             (0.4, 0.6, "left", 1, False)),
        ]
        for model, verb, params, expected in cases:
            with self.subTest(verb=verb, params=params):
                model.model_validate(params)
                self.assertTypedEqual(_verb_args(verb, params), expected)

    def test_invalid_params_are_rejected_before_dispatch(self):
        cases = [
            (ClickRequest, "click_mouse", {"x": -0.01, "y": 0.5}),
            (ClickRequest, "click_mouse", {"x": float("nan"), "y": 0.5}),
            (ClickRequest, "click_mouse", {"x": 0.5, "y": 0.5, "button": "back"}),
            (ScrollRequest, "scroll_page", {"direction": "up", "amount": 0}),
            (ScrollRequest, "scroll_page", {"direction": "up", "amount": 1001}),
            (ScrollRequest, "scroll_page", {"direction": "up", "amount": 3.5}),
            (ScrollRequest, "scroll_page", {"direction": "diagonal", "amount": 3}),
            (HotkeyRequest, "press_hotkey", {"keys": []}),
            (HotkeyRequest, "press_hotkey", {"keys": ["a"] * 6}),
            (TypeRequest, "type_text", {"text": "x" * 10_001}),
            (DragRequest, "drag_mouse",
             {"start": {"x": 1.01, "y": 0.2}, "end": {"x": 0.8, "y": 0.2}}),
            (ClickRequest, "click_mouse", {"x": 0.4, "y": 0.6, "modifiers": ["unknown"]}),
            (DragRequest, "drag_mouse",
             {"start": {"x": 0.2, "y": 0.3}, "end": {"x": 0.8, "y": 0.9}, "modifiers": "shift"}),
            (DragRequest, "drag_mouse",
             {"start": {"x": float("inf"), "y": 0.2}, "end": {"x": 0.8, "y": 0.2}}),
        ]
        for model, verb, params in cases:
            with self.subTest(verb=verb, params=params):
                with self.assertRaises(ValidationError):
                    model.model_validate(params)
                with self.assertRaises(PhysicalError) as caught:
                    _verb_args(verb, params)
                self.assertEqual(caught.exception.kind, ErrorKind.INVALID_ARGS)

    def test_atomic_rejects_unrouted_surface_instead_of_using_host(self):
        cases = [
            (ClickRequest, "click_mouse", {"x": 0.2, "y": 0.3}),
            (ScrollRequest, "scroll_page", {"direction": "up"}),
            (HotkeyRequest, "press_hotkey", {"keys": ["ctrl", "s"]}),
            (TypeRequest, "type_text", {"text": "preview"}),
            (DragRequest, "drag_mouse",
             {"start": {"x": 0.2, "y": 0.3}, "end": {"x": 0.8, "y": 0.9}}),
        ]
        for model, verb, params in cases:
            with self.subTest(verb=verb):
                params = {**params, "surface": "android:emulator-5554"}
                model.model_validate(params)
                with self.assertRaises(PhysicalError) as caught:
                    _verb_args(verb, params)
                self.assertEqual(caught.exception.kind, ErrorKind.INVALID_ARGS)
                self.assertIn("surface", str(caught.exception))

    async def test_omitted_dry_run_preserves_controller_inheritance(self):
        screen = SimpleNamespace(
            capture=AsyncMock(return_value=(None, {})),
            wait_stable=AsyncMock(return_value={}),
        )
        ctrl = SimpleNamespace(
            _dry_run=True,
            click_core=AsyncMock(return_value={"pixel": {"x": 200, "y": 300}}),
        )
        await run_atomic_action(
            screen, ctrl, "click_mouse", {"x": 0.2, "y": 0.3},
        )
        ctrl.click_core.assert_awaited_once_with(0.2, 0.3, "left", 1)

    async def test_dry_run_reaches_each_atomic_core(self):
        screen = SimpleNamespace(
            capture=AsyncMock(return_value=(None, {})),
            wait_stable=AsyncMock(return_value={}),
        )
        ctrl = SimpleNamespace(**{
            name: AsyncMock(return_value={"dry_run": True})
            for name in (
                "click_core", "scroll_core", "press_hotkey_core",
                "type_core", "drag_core",
            )
        })
        cases = [
            ("click_mouse", "click_core", {"x": 0.2, "y": 0.3}),
            ("scroll_page", "scroll_core", {"direction": "up", "amount": 3.0}),
            ("press_hotkey", "press_hotkey_core", {"keys": ["ctrl", "s"]}),
            ("type_text", "type_core", {"text": "preview"}),
            ("drag_mouse", "drag_core", {"start": {"x": 0.2, "y": 0.3},
                                          "end": {"x": 0.8, "y": 0.9}}),
        ]
        for verb, core_name, params in cases:
            with self.subTest(verb=verb):
                params = {**params, "dry_run": True}
                result = await run_atomic_action(screen, ctrl, verb, params)
                core = getattr(ctrl, core_name)
                self.assertIs(core.await_args.args[-1], True)
                self.assertEqual(result["receipt"], {"dry_run": True})

    async def test_invalid_atomic_params_never_capture_or_dispatch(self):
        screen = SimpleNamespace(
            capture=AsyncMock(return_value=(None, {})),
            wait_stable=AsyncMock(return_value={}),
        )
        ctrl = SimpleNamespace()
        for verb, params in (
            ("scroll_page", {"direction": "up", "amount": 0}),
            ("drag_mouse", {"start": {"x": 2, "y": 0}, "end": {"x": 0, "y": 0}}),
            ("click_mouse", {"x": 0.2, "y": 0.3, "surface": "android:emulator-5554"}),
        ):
            with self.subTest(verb=verb):
                with self.assertRaises(PhysicalError) as caught:
                    await run_atomic_action(screen, ctrl, verb, params)
                self.assertEqual(caught.exception.kind, ErrorKind.INVALID_ARGS)
        screen.capture.assert_not_awaited()
        screen.wait_stable.assert_not_awaited()


class TestExpectedWindowIdentity(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.patches = ExitStack()
        self.addCleanup(self.patches.close)
        self.lock = asyncio.Lock()
        self.patches.enter_context(patch.object(dsh_input, "_io_lock", self.lock))
        self.patches.enter_context(patch.object(dsh_input.sys, "platform", "win32"))
        self.fake = FakeInput(None)
        self.patches.enter_context(patch.object(dsh_input, "_get_pyautogui", return_value=self.fake))
        self.actual = ["win32:100"]
        self.probe = self.patches.enter_context(patch.object(
            dsh_input, "_foreground_window_id", side_effect=lambda **kwargs: self.actual[0],
        ))
        self.ctrl = dsh_input.InputController(ActionConfig(pause_after_action_ms=0))
        self.ctrl._screen_size = (1000, 1000)
        self.ctrl._screen_size_at = dsh_input.time.monotonic()
        self.ctrl._screen_size_epoch = dsh_input._dpi.domain_epoch()

    def test_request_model_accepts_only_positive_ascii_decimal_hwnd(self):
        self.assertEqual(ClickRequest(x=0.2, y=0.3, expected_window_id="win32:100").expected_window_id, "win32:100")
        for value in (100, True, "", "win32:", "win32:0", "win32:-1", "win32:+1",
                      "win32:1.0", "win32: 1", "win32:١", "hwnd:100", "win32:1\n"):
            with self.subTest(value=value):
                with self.assertRaises(ValidationError):
                    ClickRequest(x=0.2, y=0.3, expected_window_id=value)
                with self.assertRaises(PhysicalError) as caught:
                    dsh_input._expected_window_id_or_error(value)
                self.assertEqual(caught.exception.kind, ErrorKind.INVALID_ARGS)

    async def test_control_identity_requires_single_window_bound_left_click(self):
        for value in (False, 3, "", "g" * 64, "a" * 63, "a" * 65, "A" * 64):
            with self.assertRaises(ValidationError):
                ClickRequest(x=.2, y=.3, expected_control_token=value)
        for args in ({"expected_window_id": None}, {"click_count": 2}, {"button": "right"},
                     {"modifiers": ["shift"]}, {"expected_control_token": "bad"}):
            options = {"expected_window_id": "win32:100", "expected_control_token": "a" * 64, **args}
            with self.assertRaises(PhysicalError) as caught:
                await self.ctrl.click(.2, .3, **options)
            self.assertEqual(caught.exception.delivery, "not_sent")
        self.assertEqual(self.fake.calls, [])

    async def test_control_identity_rechecks_neighborhood_and_center_inside_lock(self):
        token = "a" * 64
        hit = dict(available=True, classification="control", enabled=True, control_token=token)
        expected = [(197, 300), (203, 300), (200, 297), (200, 303), (200, 300)]
        async def read(fn, *args, **kw):
            self.assertTrue(self.lock.locked())
            return fn(*args)
        with patch.object(dsh_input, "_run_uia_read", side_effect=read):
            for i, bad in enumerate([{}, dict(enabled=False), dict(control_token="b" * 64),
                                     dict(classification="unknown"), dict(available=False)]):
                samples = [hit] * 5
                samples[i] = {**hit, **bad} if bad else {}
                with patch("dsh_physical.hit_test.hit_test", side_effect=samples) as probe:
                    with self.assertRaises(PhysicalError) as caught:
                        await self.ctrl.click(.2, .3, expected_window_id="win32:100", expected_control_token=token)
                    self.assertEqual(caught.exception.delivery, "not_sent")
                    self.assertEqual(probe.call_count, i + 1)
                    self.assertEqual(self.fake.calls, [])
            with patch("dsh_physical.hit_test.hit_test", return_value=hit) as probe:
                await self.ctrl.click(.2, .3, expected_window_id="win32:100", expected_control_token=token)
                self.assertEqual([c.args for c in probe.call_args_list], expected)
                self.assertEqual(self.fake.calls, ["click"])

    async def test_control_identity_read_failure_and_final_window_change_send_nothing(self):
        token = "b" * 64
        for side in (dsh_input._UiaReadTimeout(), dsh_input._UiaReadBusy(), RuntimeError(), [True]):
            self.actual[0] = "win32:200"
            with patch.object(dsh_input, "_run_uia_read", side_effect=side):
                with self.assertRaises(PhysicalError) as caught:
                    await self.ctrl.click(.2, .3, expected_window_id="win32:100", expected_control_token=token)
                self.assertEqual(caught.exception.delivery, "not_sent")
                self.assertNotIn(token, str(caught.exception))
        self.assertEqual(self.fake.calls, [])

    async def test_expiry_during_final_identity_read_does_not_leak_into_next_call(self):
        budget = DispatchBudget(float("inf"))

        def expire(**kwargs):
            budget.deadline = 0
            return "win32:100"

        self.probe.side_effect = expire
        token = current_budget.set(budget)
        try:
            with self.assertRaises(PhysicalError) as caught:
                await self.ctrl.click(.2, .3, expected_window_id="win32:100")
        finally:
            current_budget.reset(token)
        self.assertEqual(caught.exception.kind, ErrorKind.ACTION_TIMEOUT)
        self.assertEqual(caught.exception.delivery, "not_sent")
        self.assertEqual(self.fake.calls, [])
        await self.ctrl.click(.2, .3, expected_window_id="win32:100")
        self.assertEqual(self.fake.calls, ["click"])

    async def test_expiry_after_button_down_allows_release_but_stops_double_click(self):
        budget = DispatchBudget(float("inf"))
        down = self.fake.mouseDown

        def expire(*args, **kwargs):
            down(*args, **kwargs)
            budget.deadline = 0

        self.fake.mouseDown = expire
        token = current_budget.set(budget)
        try:
            with self.assertRaises(PhysicalError) as caught:
                await self.ctrl.click(.2, .3, click_count=2, expected_window_id="win32:100")
        finally:
            current_budget.reset(token)
        self.assertEqual(caught.exception.kind, ErrorKind.ACTION_TIMEOUT)
        self.assertIsNone(caught.exception.delivery)
        self.assertEqual(self.fake.calls, ["mouseDown", "mouseUp"])

    async def test_matching_identity_checks_immediately_before_one_click(self):
        await self.ctrl.click(0.2, 0.3, expected_window_id="win32:100")
        self.assertEqual(self.fake.calls, ["click"])
        self.probe.assert_called_once_with(delivery="not_sent")

    async def test_mismatched_identity_rejects_with_zero_physical_calls(self):
        self.actual[0] = "win32:200"
        with self.assertRaises(PhysicalError) as caught:
            await self.ctrl.click(0.2, 0.3, expected_window_id="win32:100")
        self.assertEqual(caught.exception.kind, ErrorKind.INVALID_STATE)
        self.assertEqual(caught.exception.delivery, "not_sent")
        self.assertEqual(self.fake.calls, [])

    async def test_unavailable_foreground_rejects_with_zero_physical_calls(self):
        self.probe.side_effect = PhysicalError(
            ErrorKind.INVALID_STATE, "expected foreground window is unavailable", delivery="not_sent",
        )
        with self.assertRaises(PhysicalError) as caught:
            await self.ctrl.click(0.2, 0.3, expected_window_id="win32:100")
        self.assertEqual(caught.exception.delivery, "not_sent")
        self.assertEqual(self.fake.calls, [])

    async def test_dry_run_validates_identity_without_probing_or_dispatching(self):
        result = await self.ctrl.click(0.2, 0.3, dry_run=True, expected_window_id="win32:100")
        self.assertEqual(result["click_count"], 1)
        self.probe.assert_not_called()
        self.assertEqual(self.fake.calls, [])
        with self.assertRaises(PhysicalError):
            await self.ctrl.click(0.2, 0.3, dry_run=True, expected_window_id="win32:0")
        self.probe.assert_not_called()
        self.assertEqual(self.fake.calls, [])

    async def test_non_windows_identity_rejects_before_physical_calls(self):
        with patch.object(dsh_input.sys, "platform", "linux"):
            with self.assertRaises(PhysicalError) as caught:
                await self.ctrl.click(0.2, 0.3, expected_window_id="win32:100")
        self.assertEqual(caught.exception.kind, ErrorKind.INVALID_ARGS)
        self.assertEqual(caught.exception.delivery, "not_sent")
        self.probe.assert_not_called()
        self.assertEqual(self.fake.calls, [])

    async def test_modifier_click_checks_before_keys_and_each_press(self):
        await self.ctrl.click(
            0.2, 0.3, click_count=2, modifiers=["ctrl"], expected_window_id="win32:100",
        )
        self.assertEqual(self.fake.calls, [
            "keyDown", "mouseDown", "mouseUp", "mouseDown", "mouseUp", "keyUp",
        ])
        self.assertEqual(self.probe.call_count, 3)

    async def test_modifier_identity_mismatch_sends_no_keys_or_pointer(self):
        self.actual[0] = "win32:200"
        with self.assertRaises(PhysicalError) as caught:
            await self.ctrl.click(0.2, 0.3, modifiers=["ctrl"], expected_window_id="win32:100")
        self.assertEqual(caught.exception.delivery, "not_sent")
        self.assertEqual(self.fake.calls, [])

    async def test_cancellation_after_guarded_down_still_releases_exactly_once(self):
        entered = asyncio.Event()
        finish = threading.Event()
        loop = asyncio.get_running_loop()
        original = self.fake.mouseDown

        def delayed_down(*args, **kwargs):
            original(*args, **kwargs)
            loop.call_soon_threadsafe(entered.set)
            finish.wait(timeout=3)

        self.fake.mouseDown = delayed_down
        click = asyncio.create_task(self.ctrl.click(.2, .3, click_count=2, expected_window_id="win32:100"))
        try:
            await asyncio.wait_for(entered.wait(), timeout=2)
            click.cancel()
        finally:
            finish.set()
        with self.assertRaises(asyncio.CancelledError):
            await click
        self.assertEqual(self.fake.calls, ["mouseDown", "mouseUp"])
        self.assertFalse(self.lock.locked())

    async def test_double_click_initial_mismatch_sends_no_down_or_release(self):
        self.actual[0] = "win32:200"
        with self.assertRaises(PhysicalError) as caught:
            await self.ctrl.click(0.2, 0.3, click_count=2, expected_window_id="win32:100")
        self.assertEqual(caught.exception.delivery, "not_sent")
        self.assertEqual(self.fake.calls, [])

    async def test_double_click_late_mismatch_does_not_claim_not_sent(self):
        original_up = self.fake.mouseUp

        def steal_focus(*args, **kwargs):
            original_up(*args, **kwargs)
            self.actual[0] = "win32:200"

        self.fake.mouseUp = steal_focus
        with self.assertRaises(PhysicalError) as caught:
            await self.ctrl.click(0.2, 0.3, click_count=2, expected_window_id="win32:100")
        self.assertEqual(caught.exception.kind, ErrorKind.INVALID_STATE)
        self.assertIsNone(caught.exception.delivery)
        self.assertEqual(self.fake.calls, ["mouseDown", "mouseUp"])

    async def test_double_click_down_failure_releases_the_actual_button(self):
        releases = []
        self.fake._mouseUp = lambda x, y, button: releases.append(button)
        self.fake.failure = "mouseDown"
        for button in ("right", "middle"):
            with self.subTest(button=button):
                self.fake.calls.clear()
                releases.clear()
                with self.assertRaises(FailSafeException):
                    await self.ctrl.click(
                        0.2, 0.3, button=button, click_count=2,
                        expected_window_id="win32:100",
                    )
                self.assertEqual(self.fake.calls, ["mouseDown"])
                self.assertEqual(releases, [button])

    async def test_modifier_double_click_late_mismatch_releases_modifier(self):
        original_up = self.fake.mouseUp

        def steal_focus(*args, **kwargs):
            original_up(*args, **kwargs)
            self.actual[0] = "win32:200"

        self.fake.mouseUp = steal_focus
        with self.assertRaises(PhysicalError) as caught:
            await self.ctrl.click(
                0.2, 0.3, click_count=2, modifiers=["ctrl"], expected_window_id="win32:100",
            )
        self.assertIsNone(caught.exception.delivery)
        self.assertEqual(self.fake.calls, ["keyDown", "mouseDown", "mouseUp", "keyUp"])

    async def test_click_route_forwards_identity_and_android_rejects_before_lookup(self):
        ctrl = SimpleNamespace(click=AsyncMock(return_value={"ok": True}))
        with patch.object(dsh_routes, "_get", return_value=ctrl):
            response = await click_mouse_route(ClickRequest(
                x=0.2, y=0.3, expected_window_id="win32:100",
            ))
            self.assertEqual(response["status"], "success")
            ctrl.click.assert_awaited_once_with(
                0.2, 0.3, "left", 1, dry_run=False, expected_window_id="win32:100",
            )
            ctrl.click.reset_mock()
            with patch.object(dsh_routes, "_android_ctrl") as android_lookup:
                response = await click_mouse_route(ClickRequest(
                    x=0.2, y=0.3, surface="android:test-device", expected_window_id="win32:100",
                ))
            self.assertEqual(response["status"], "failure")
            self.assertEqual(response["error"]["kind"], ErrorKind.INVALID_ARGS.value)
            self.assertEqual(response["error"]["delivery"], "not_sent")
            android_lookup.assert_not_called()
            ctrl.click.assert_not_awaited()

    async def test_atomic_click_drag_and_hotkey_forward_identity_but_scroll_rejects_it(self):
        cases = (
            (
                "click_mouse", "click_core",
                {"x": 0.2, "y": 0.3, "expected_window_id": "win32:100"},
                call(0.2, 0.3, "left", 1, expected_window_id="win32:100"),
            ),
            (
                "press_hotkey", "press_hotkey_core",
                {"keys": ["ctrl", "s"], "expected_window_id": "win32:100"},
                call(["ctrl", "s"], expected_window_id="win32:100"),
            ),
            (
                "drag_mouse", "drag_core",
                {
                    "start": {"x": 0.2, "y": 0.3}, "end": {"x": 0.8, "y": 0.9},
                    "expected_window_id": "win32:100",
                },
                call(
                    {"x": 0.2, "y": 0.3}, {"x": 0.8, "y": 0.9},
                    expected_window_id="win32:100",
                ),
            ),
        )
        for verb, core_name, params, expected in cases:
            with self.subTest(verb=verb):
                screen = SimpleNamespace(
                    capture=AsyncMock(return_value=(None, {})),
                    wait_stable=AsyncMock(return_value={"stable": True}),
                )
                ctrl = SimpleNamespace(**{core_name: AsyncMock(return_value={"ok": True})})
                await run_atomic_action(screen, ctrl, verb, params)
                getattr(ctrl, core_name).assert_awaited_once_with(*expected.args, **expected.kwargs)

        screen = SimpleNamespace(
            capture=AsyncMock(return_value=(None, {})),
            wait_stable=AsyncMock(return_value={"stable": True}),
        )
        ctrl = SimpleNamespace(
            click_core=AsyncMock(),
            drag_core=AsyncMock(),
            press_hotkey_core=AsyncMock(),
            scroll_core=AsyncMock(),
        )
        with self.assertRaises(PhysicalError) as caught:
            await run_atomic_action(
                screen, ctrl, "scroll_page",
                {"direction": "up", "amount": 3, "expected_window_id": "win32:100"},
            )
        self.assertEqual(caught.exception.kind, ErrorKind.INVALID_ARGS)
        screen.capture.assert_not_awaited()
        screen.wait_stable.assert_not_awaited()
        for core in (ctrl.click_core, ctrl.drag_core, ctrl.press_hotkey_core, ctrl.scroll_core):
            core.assert_not_awaited()


class TestTypeTextExpectedWindowIdentity(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.patches = ExitStack()
        self.addCleanup(self.patches.close)
        self.lock = asyncio.Lock()
        self.patches.enter_context(patch.object(dsh_input, "_io_lock", self.lock))
        self.patches.enter_context(patch.object(dsh_input.sys, "platform", "win32"))
        self.fake = FakeInput(None)
        self.backend = self.patches.enter_context(patch.object(
            dsh_input, "_get_pyautogui", return_value=self.fake,
        ))
        self.actual = ["win32:100"]
        self.probe = self.patches.enter_context(patch.object(
            dsh_input, "_foreground_window_id", side_effect=lambda **kwargs: self.actual[0],
        ))
        self.ctrl = dsh_input.InputController(ActionConfig(pause_after_action_ms=0))

    def test_request_model_validates_optional_bounded_identity(self):
        self.assertIsNone(TypeRequest(text="x").expected_window_id)
        self.assertEqual(
            TypeRequest(text="x", expected_window_id="win32:" + "1" * 26).expected_window_id,
            "win32:" + "1" * 26,
        )
        invalid = (
            100, True, "", "win32:", "win32:0", "win32:-1", "win32:+1",
            "win32:1.0", "win32: 1", "win32:١", "hwnd:100", "win32:1\n",
            "win32:" + "1" * 27,
        )
        for value in invalid:
            with self.subTest(value=value):
                with self.assertRaises(ValidationError):
                    TypeRequest(text="x", expected_window_id=value)

    async def test_route_forwards_host_identities_and_preserves_legacy_omission(self):
        ctrl = SimpleNamespace(type_text=AsyncMock(return_value={"typed_chars": 1}))
        remap = AsyncMock(return_value=(0.5, 0.5, None))
        with patch.object(dsh_routes, "_get", return_value=ctrl), \
             patch.object(dsh_routes, "_host_remap", remap):
            await dsh_routes.type_text(TypeRequest(
                text="x", expected_window_id="win32:100",
            ))
            await dsh_routes.type_text(TypeRequest(
                text="x", surface="host:0", expected_window_id="win32:100",
            ))
            await dsh_routes.type_text(TypeRequest(text="x"))
        ctrl.type_text.assert_has_awaits([
            call("x", False, dry_run=False, expected_window_id="win32:100"),
            call("x", False, dry_run=False, expected_window_id="win32:100"),
            call("x", False, dry_run=False),
        ])
        remap.assert_awaited_once_with(0, 0.5, 0.5)

    async def test_android_uia_value_verification_rejects_before_any_android_or_host_call(self):
        android = SimpleNamespace(type_text=AsyncMock())
        with patch.object(dsh_routes, "_android_ctrl", return_value=android) as android_lookup, \
             patch.object(dsh_routes, "_get") as host_lookup:
            response = await dsh_routes.type_text(TypeRequest(
                text="x", surface="android:test-device", verify_value=True,
            ))
        self.assertEqual(response["status"], "failure")
        self.assertEqual(response["error"]["kind"], ErrorKind.INVALID_ARGS.value)
        self.assertEqual(response["error"]["delivery"], "not_sent")
        android_lookup.assert_not_called()
        android.type_text.assert_not_awaited()
        host_lookup.assert_not_called()

    async def test_android_host_identity_rejects_before_any_android_or_host_call(self):
        android = SimpleNamespace(type_text=AsyncMock())
        with patch.object(dsh_routes, "_android_ctrl", return_value=android) as android_lookup, \
             patch.object(dsh_routes, "_get") as host_lookup:
            response = await dsh_routes.type_text(TypeRequest(
                text="x", surface="android:test-device", expected_window_id="win32:100",
            ))
        self.assertEqual(response["status"], "failure")
        self.assertEqual(response["error"]["kind"], ErrorKind.INVALID_ARGS.value)
        self.assertEqual(response["error"]["delivery"], "not_sent")
        android_lookup.assert_not_called()
        android.type_text.assert_not_awaited()
        host_lookup.assert_not_called()

    async def test_atomic_android_uia_value_verification_rejects_before_controller_lookup(self):
        screen = SimpleNamespace(
            capture=AsyncMock(return_value=(None, {})),
            wait_stable=AsyncMock(return_value={"stable": True}),
        )
        ctrl = SimpleNamespace(type_core=AsyncMock(return_value={"typed_chars": 1}))

        async def immediate_deadline(_request, operation, _timeout):
            return await operation

        with patch.object(dsh_routes, "_get", side_effect=lambda name: screen if name == "screen" else ctrl) as host_lookup, \
             patch.object(dsh_routes, "_with_atomic_deadline", new=immediate_deadline):
            response = await atomic_action_route(
                AtomicActionRequest(
                    verb="type_text",
                    params={"text": "x", "surface": "android:test-device", "verify_value": True},
                ),
                FakeAtomicRequest(),
            )
        self.assertEqual(response["status"], "failure")
        self.assertEqual(response["error"]["kind"], ErrorKind.INVALID_ARGS.value)
        self.assertEqual(response["error"]["delivery"], "not_sent")
        host_lookup.assert_not_called()
        screen.capture.assert_not_awaited()
        screen.wait_stable.assert_not_awaited()
        ctrl.type_core.assert_not_awaited()

    async def test_initial_mismatch_rejects_before_backend_or_physical_calls(self):
        self.actual[0] = "win32:200"
        for clear_first in (False, True):
            with self.subTest(clear_first=clear_first):
                with self.assertRaises(PhysicalError) as caught:
                    await self.ctrl.type_text(
                        "x", clear_first=clear_first, expected_window_id="win32:100",
                    )
                self.assertEqual(caught.exception.kind, ErrorKind.INVALID_STATE)
                self.assertEqual(caught.exception.delivery, "not_sent")
                self.assertEqual(self.fake.calls, [])
        self.backend.assert_not_called()
        self.assertEqual(self.probe.call_count, 2)

    async def test_unicode_guard_runs_on_input_worker_under_lock_immediately_before_send(self):
        events = []
        caller = threading.get_ident()

        def probe(**kwargs):
            self.assertTrue(self.lock.locked())
            events.append(("guard", threading.get_ident(), kwargs["delivery"]))
            return self.actual[0]

        def send(text):
            self.assertTrue(self.lock.locked())
            events.append(("send", threading.get_ident(), None))
            return 8

        self.probe.side_effect = probe
        with patch.object(dsh_input, "_type_unicode", side_effect=send) as sender:
            result = await self.ctrl.type_text("test", expected_window_id="win32:100")
        self.assertEqual(result, {"typed_chars": 4})
        sender.assert_called_once_with("test")
        self.assertEqual([event for event, _, _ in events], ["guard", "guard", "send"])
        self.assertEqual([delivery for _, _, delivery in events], ["not_sent", "not_sent", None])
        self.assertNotEqual(events[0][1], caller)
        self.assertEqual(events[1][1], events[2][1])
        self.assertNotEqual(events[1][1], caller)
        self.assertEqual(self.fake.calls, ["failSafeCheck"])

    async def test_clear_first_rechecks_identity_before_ctrl_a_keydown(self):
        self.probe.side_effect = ["win32:100", "win32:200"]
        with patch.object(dsh_input, "_type_unicode") as sender:
            with self.assertRaises(PhysicalError) as caught:
                await self.ctrl.type_text(
                    "x", clear_first=True, expected_window_id="win32:100",
                )
        self.assertEqual(caught.exception.kind, ErrorKind.INVALID_STATE)
        self.assertEqual(caught.exception.delivery, "not_sent")
        self.assertEqual(self.fake.calls, [])
        sender.assert_not_called()

    async def test_late_mismatch_after_clear_is_partial_delivery_and_never_replayed(self):
        original_up = self.fake._keyUp

        def steal_focus(key):
            original_up(key)
            if key == "backspace":
                self.actual[0] = "win32:200"

        self.fake._keyUp = steal_focus
        with patch.object(dsh_input, "_type_unicode") as sender:
            with self.assertRaises(PhysicalError) as caught:
                await self.ctrl.type_text(
                    "x", clear_first=True, expected_window_id="win32:100",
                )
        self.assertEqual(caught.exception.kind, ErrorKind.INVALID_STATE)
        self.assertIsNone(caught.exception.delivery)
        sender.assert_not_called()
        self.assertEqual(self.fake.calls.count("keyDown"), 3)
        self.assertEqual(self.fake.calls.count("keyUp"), 3)
        self.assertEqual(self.fake.calls[-1], "failSafeCheck")
        self.assertEqual(self.probe.call_args.kwargs["delivery"], None)

    async def test_dry_run_validates_syntax_without_probe_or_backend(self):
        with patch.object(
            dsh_input, "_get_pyautogui", side_effect=AssertionError("backend loaded"),
        ):
            result = await self.ctrl.type_text(
                "x", clear_first=True, dry_run=True, expected_window_id="win32:100",
            )
            self.assertEqual(result, {"typed_chars": 1})
            with self.assertRaises(PhysicalError) as caught:
                await self.ctrl.type_text(
                    "x", clear_first=True, dry_run=True, expected_window_id="win32:0",
                )
        self.assertEqual(caught.exception.kind, ErrorKind.INVALID_ARGS)
        self.assertEqual(caught.exception.delivery, "not_sent")
        self.probe.assert_not_called()
        self.assertEqual(self.fake.calls, [])

    async def test_non_windows_live_identity_rejects_before_probe_or_backend(self):
        with patch.object(dsh_input.sys, "platform", "linux"):
            with self.assertRaises(PhysicalError) as caught:
                await self.ctrl.type_text("x", expected_window_id="win32:100")
        self.assertEqual(caught.exception.kind, ErrorKind.INVALID_ARGS)
        self.assertEqual(caught.exception.delivery, "not_sent")
        self.probe.assert_not_called()
        self.backend.assert_not_called()
        self.assertEqual(self.fake.calls, [])

    async def test_legacy_omission_does_not_probe_identity(self):
        with patch.object(dsh_input, "_type_unicode", return_value=2) as sender:
            await self.ctrl.type_text("x")
        self.probe.assert_not_called()
        sender.assert_called_once_with("x")

    async def test_atomic_type_text_forwards_identity_to_locked_core(self):
        screen = SimpleNamespace(
            capture=AsyncMock(return_value=(None, {})),
            wait_stable=AsyncMock(return_value={}),
        )
        ctrl = SimpleNamespace(type_core=AsyncMock(return_value={"typed_chars": 1}))
        await run_atomic_action(
            screen, ctrl, "type_text",
            {"text": "x", "expected_window_id": "win32:100"},
        )
        ctrl.type_core.assert_awaited_once_with(
            "x", False, expected_window_id="win32:100",
        )


class TestAtomicExpectedGeometry(unittest.IsolatedAsyncioTestCase):
    DISPLAYS = [
        {"name": "Primary", "x": 0, "y": 0, "width": 1920, "height": 1080, "primary": True},
        {"name": "Side", "x": 1920, "y": -120, "width": 1280, "height": 1024, "primary": False},
    ]
    CASES = (
        ("click_mouse", "click_core", {"x": 0.2, "y": 0.3}),
        ("drag_mouse", "drag_core", {"start": {"x": 0.2, "y": 0.3}, "end": {"x": 0.8, "y": 0.9}}),
    )

    @classmethod
    def expected_geometry(cls, displays=None, **overrides):
        displays = cls.DISPLAYS if displays is None else displays
        rows = [
            [d["name"], d["x"], d["y"], d["width"], d["height"], d.get("primary") is True]
            for d in displays
        ]
        geometry = {
            "width": 1920,
            "height": 1080,
            "displayKey": json.dumps(rows, separators=(",", ":"), ensure_ascii=False),
        }
        geometry.update(overrides)
        return geometry

    @staticmethod
    def screen():
        return SimpleNamespace(
            capture=AsyncMock(return_value=(None, {})),
            wait_stable=AsyncMock(return_value={"stable": True}),
        )

    def controller(self):
        return SimpleNamespace(
            click_core=AsyncMock(return_value={"ok": True}),
            drag_core=AsyncMock(return_value={"ok": True}),
        )

    async def assert_geometry_rejected(self, inventory, expected=None):
        for verb, core_name, params in self.CASES:
            with self.subTest(verb=verb, inventory=inventory):
                screen = self.screen()
                ctrl = self.controller()
                inventory_read = (
                    AsyncMock(side_effect=inventory)
                    if isinstance(inventory, Exception)
                    else AsyncMock(return_value=inventory)
                )
                with patch.object(dsh_atomic, "list_displays", inventory_read):
                    with self.assertRaises(PhysicalError) as caught:
                        await run_atomic_action(
                            screen, ctrl, verb, params,
                            expected_geometry=expected or self.expected_geometry(),
                        )
                self.assertEqual(caught.exception.kind, ErrorKind.INVALID_STATE)
                self.assertEqual(caught.exception.delivery, "not_sent")
                inventory_read.assert_awaited_once()
                screen.capture.assert_not_awaited()
                screen.wait_stable.assert_not_awaited()
                getattr(ctrl, core_name).assert_not_awaited()

    async def test_windows_empty_enumeration_never_fabricates_primary_display(self):
        screen = SimpleNamespace(get_screen_size=AsyncMock(return_value={"width": 1920, "height": 1080}))
        for enumeration in ([], OSError("EnumDisplayMonitors failed")):
            with self.subTest(enumeration=enumeration):
                enum_read = (
                    Mock(side_effect=enumeration)
                    if isinstance(enumeration, Exception)
                    else Mock(return_value=enumeration)
                )
                with patch.object(dsh_screen.platform, "system", return_value="Windows"), \
                     patch.object(dsh_screen, "_enum_monitors_win32", enum_read):
                    with self.assertRaises(PhysicalError) as caught:
                        await dsh_screen.list_displays(screen)
                self.assertEqual(caught.exception.kind, ErrorKind.INVALID_STATE)
                enum_read.assert_called_once_with()
        screen.get_screen_size.assert_not_awaited()

    async def test_windows_empty_enumeration_rejects_synthetic_geometry_before_capture_and_core(self):
        synthetic = [{
            "name": "Primary", "x": 0, "y": 0,
            "width": 1920, "height": 1080, "primary": True,
        }]
        for verb, core_name, params in self.CASES:
            with self.subTest(verb=verb):
                screen = self.screen()
                screen.get_screen_size = AsyncMock(return_value={"width": 1920, "height": 1080})
                ctrl = self.controller()
                with patch.object(dsh_screen.platform, "system", return_value="Windows"), \
                     patch.object(dsh_screen, "_enum_monitors_win32", return_value=[]):
                    with self.assertRaises(PhysicalError) as caught:
                        await run_atomic_action(
                            screen, ctrl, verb, params,
                            expected_geometry=self.expected_geometry(synthetic),
                        )
                self.assertEqual(caught.exception.kind, ErrorKind.INVALID_STATE)
                self.assertEqual(caught.exception.delivery, "not_sent")
                screen.capture.assert_not_awaited()
                screen.wait_stable.assert_not_awaited()
                ctrl.click_core.assert_not_awaited()
                ctrl.drag_core.assert_not_awaited()

    async def test_matching_fresh_geometry_dispatches_click_and_drag(self):
        for verb, core_name, params in self.CASES:
            with self.subTest(verb=verb):
                screen = self.screen()
                ctrl = self.controller()
                with patch.object(dsh_atomic, "list_displays", AsyncMock(return_value=self.DISPLAYS)) as inventory:
                    result = await run_atomic_action(
                        screen, ctrl, verb, params, expected_geometry=self.expected_geometry(),
                    )
                self.assertEqual(result["verb"], verb)
                self.assertEqual(inventory.await_count, 2)
                screen.capture.assert_awaited_once()
                getattr(ctrl, core_name).assert_awaited_once()
                screen.wait_stable.assert_awaited_once()

    async def test_layout_change_during_before_capture_rejects_before_core(self):
        for verb, core_name, params in self.CASES:
            with self.subTest(verb=verb):
                screen = self.screen()
                ctrl = self.controller()
                changed = [dict(d) for d in self.DISPLAYS]
                changed[1]["x"] = 1921
                with patch.object(
                    dsh_atomic, "list_displays",
                    AsyncMock(side_effect=[self.DISPLAYS, changed]),
                ) as inventory:
                    with self.assertRaises(PhysicalError) as caught:
                        await run_atomic_action(
                            screen, ctrl, verb, params,
                            expected_geometry=self.expected_geometry(),
                        )
                self.assertEqual(caught.exception.kind, ErrorKind.INVALID_STATE)
                self.assertEqual(caught.exception.delivery, "not_sent")
                self.assertEqual(inventory.await_count, 2)
                screen.capture.assert_awaited_once()
                getattr(ctrl, core_name).assert_not_awaited()
                screen.wait_stable.assert_not_awaited()

    async def test_dimension_or_full_inventory_mismatch_rejects_before_capture_and_core(self):
        mismatches = [
            self.expected_geometry(width=1280),
            self.expected_geometry(height=720),
            self.expected_geometry(displayKey=self.expected_geometry()["displayKey"] + " "),
        ]
        for field, value in (
            ("name", "Renamed"), ("x", -1), ("y", 0),
            ("width", 1279), ("height", 1023), ("primary", True),
        ):
            displays = [dict(d) for d in self.DISPLAYS]
            displays[1][field] = value
            mismatches.append(self.expected_geometry(displays))
        for expected in mismatches:
            await self.assert_geometry_rejected(self.DISPLAYS, expected)

    async def test_unreadable_or_malformed_inventory_fails_closed(self):
        malformed = [
            [],
            None,
            {},
            [{"name": "Primary", "x": 0, "y": 0, "width": 1920}],
            [{"name": "Primary", "x": 0, "y": 0, "width": 0, "height": 1080, "primary": True}],
            [{"name": "Primary", "x": float("nan"), "y": 0, "width": 1920, "height": 1080, "primary": True}],
            [{"name": "Primary", "x": 0, "y": 0, "width": True, "height": 1080, "primary": True}],
        ]
        for inventory in malformed:
            await self.assert_geometry_rejected(inventory)
        await self.assert_geometry_rejected(OSError("monitor enumeration unavailable"))

    async def test_inventory_is_read_after_lock_acquired_and_layout_change_rejects(self):
        lock = asyncio.Lock()
        await lock.acquire()
        screen = self.screen()
        ctrl = self.controller()
        changed = [dict(d) for d in self.DISPLAYS]
        changed[1]["x"] = 1921

        async def fresh_inventory(_screen):
            self.assertTrue(lock.locked(), "inventory must be read inside the atomic io_lock")
            return changed

        try:
            with patch.object(dsh_input, "_io_lock", lock), \
                 patch.object(dsh_atomic, "list_displays", AsyncMock(side_effect=fresh_inventory)) as inventory:
                operation = asyncio.create_task(run_atomic_action(
                    screen, ctrl, "click_mouse", {"x": 0.2, "y": 0.3},
                    expected_geometry=self.expected_geometry(),
                ))
                await asyncio.sleep(0)
                inventory.assert_not_awaited()
                lock.release()
                with self.assertRaises(PhysicalError) as caught:
                    await asyncio.wait_for(operation, 0.5)
        finally:
            if lock.locked():
                lock.release()
        self.assertEqual(caught.exception.kind, ErrorKind.INVALID_STATE)
        self.assertEqual(caught.exception.delivery, "not_sent")
        inventory.assert_awaited_once()
        screen.capture.assert_not_awaited()
        ctrl.click_core.assert_not_awaited()
        ctrl.drag_core.assert_not_awaited()

    async def test_omitted_geometry_preserves_old_callers_without_inventory_read(self):
        for verb, core_name, params in self.CASES:
            with self.subTest(verb=verb):
                screen = self.screen()
                ctrl = self.controller()
                with patch.object(dsh_atomic, "list_displays", AsyncMock(side_effect=AssertionError("unexpected read"))):
                    await run_atomic_action(screen, ctrl, verb, params)
                getattr(ctrl, core_name).assert_awaited_once()

    async def test_route_forwards_optional_expected_geometry(self):
        geometry = self.expected_geometry()
        request = FakeAtomicRequest()
        screen = self.screen()
        ctrl = self.controller()
        async def immediate_deadline(_request, operation, _timeout):
            return await operation

        with patch.object(dsh_routes, "_get", side_effect=lambda name: screen if name == "screen" else ctrl), \
             patch.object(dsh_routes, "_with_atomic_deadline", new=immediate_deadline), \
             patch.object(dsh_atomic, "run_atomic_action", AsyncMock(return_value={"ok": True})) as run:
            response = await atomic_action_route(
                AtomicActionRequest(
                    verb="click_mouse", params={"x": 0.2, "y": 0.3}, expected_geometry=geometry,
                ),
                request,
            )
            await atomic_action_route(
                AtomicActionRequest(verb="click_mouse", params={"x": 0.2, "y": 0.3}), request,
            )
        self.assertEqual(response["status"], "success")
        self.assertEqual(run.await_args_list[0].kwargs["expected_geometry"], geometry)
        self.assertIsNone(run.await_args_list[1].kwargs["expected_geometry"])

    async def test_route_forwards_optional_effective_hotkey_snapshot(self):
        request = FakeAtomicRequest()
        screen = self.screen()
        ctrl = self.controller()
        async def immediate_deadline(_request, operation, _timeout):
            return await operation

        with patch.object(dsh_routes, "_get", side_effect=lambda name: screen if name == "screen" else ctrl), \
             patch.object(dsh_routes, "_with_atomic_deadline", new=immediate_deadline), \
             patch.object(dsh_atomic, "run_atomic_action", AsyncMock(return_value={"ok": True})) as run:
            await atomic_action_route(AtomicActionRequest(
                verb="press_hotkey", params={"keys": ["v"]},
                expected_effective_keys=["ctrl", "v"],
            ), request)
            await atomic_action_route(AtomicActionRequest(
                verb="press_hotkey", params={"keys": ["v"]},
            ), request)
        self.assertEqual(run.await_args_list[0].kwargs["expected_effective_keys"], ["ctrl", "v"])
        self.assertIsNone(run.await_args_list[1].kwargs["expected_effective_keys"])

    def test_request_rejects_malformed_or_misapplied_effective_hotkey_snapshot(self):
        invalid = (
            {"verb": "click_mouse", "expected_effective_keys": ["v"]},
            {"verb": "press_hotkey", "expected_effective_keys": []},
            {"verb": "press_hotkey", "expected_effective_keys": [""]},
            {"verb": "press_hotkey", "expected_effective_keys": ["ctrl", 7]},
            {"verb": "press_hotkey", "expected_effective_keys": [str(i) for i in range(14)]},
        )
        for request in invalid:
            with self.subTest(request=request):
                with self.assertRaises(ValidationError):
                    AtomicActionRequest(**request)

    def test_request_rejects_malformed_expected_geometry(self):
        for geometry in (
            {"width": 0, "height": 1080},
            {"width": 1920, "height": -1},
            {"width": float("nan"), "height": 1080},
            {"width": 1920, "height": 1080, "displayKey": 7},
        ):
            with self.subTest(geometry=geometry):
                with self.assertRaises(ValidationError):
                    AtomicActionRequest(verb="click_mouse", expected_geometry=geometry)


class TestOrdinaryHotkeySnapshot(unittest.IsolatedAsyncioTestCase):
    async def test_route_forwards_optional_effective_hotkey_snapshot(self):
        ctrl = SimpleNamespace(press_hotkey=AsyncMock(return_value={"pressed": ["v"]}))
        with patch.object(dsh_routes, "_get", return_value=ctrl), \
             patch.object(dsh_routes, "_host_remap", AsyncMock(return_value=(0, 0, "note"))), \
             patch.object(dsh_routes, "_with_surface", side_effect=lambda value, _surface, _note: value):
            await press_hotkey_route(HotkeyRequest(
                keys=["v"], expected_effective_keys=["ctrl", "v"],
            ))
            await press_hotkey_route(HotkeyRequest(
                keys=["v"], surface="host:1", expected_effective_keys=["ctrl", "v"],
            ))
            await press_hotkey_route(HotkeyRequest(keys=["v"]))
        self.assertEqual(ctrl.press_hotkey.await_args_list[0].kwargs["expected_effective_keys"], ["ctrl", "v"])
        self.assertEqual(ctrl.press_hotkey.await_args_list[1].kwargs["expected_effective_keys"], ["ctrl", "v"])
        self.assertIsNone(ctrl.press_hotkey.await_args_list[2].kwargs["expected_effective_keys"])

    def test_request_rejects_malformed_or_misapplied_snapshot(self):
        invalid = (
            {"keys": ["v"], "expected_effective_keys": []},
            {"keys": ["v"], "expected_effective_keys": [""]},
            {"keys": ["v"], "expected_effective_keys": ["ctrl", 7]},
            {"keys": ["v"], "expected_effective_keys": [str(i) for i in range(14)]},
            {"keys": ["v"], "surface": "android:device", "expected_effective_keys": ["v"]},
        )
        for request in invalid:
            with self.subTest(request=request):
                with self.assertRaises(ValidationError):
                    HotkeyRequest(**request)


class TestPointerExpectedGeometry(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.patches = ExitStack()
        self.addCleanup(self.patches.close)
        self.lock = asyncio.Lock()
        self.patches.enter_context(patch.object(dsh_input, "_io_lock", self.lock))
        self.ctrl = dsh_input.InputController(ActionConfig(pause_after_action_ms=0))
        self.ctrl.click_core = AsyncMock(return_value={"ok": True})
        self.ctrl.drag_core = AsyncMock(return_value={"ok": True})
        self.screen = SimpleNamespace()

    def requests(self, with_geometry=True):
        geometry = TestAtomicExpectedGeometry.expected_geometry() if with_geometry else None
        return (
            (click_mouse_route, ClickRequest(
                x=0.2, y=0.3, dry_run=True, expected_geometry=geometry,
            ), self.ctrl.click_core),
            (drag_mouse_route, DragRequest(
                start={"x": 0.2, "y": 0.3}, end={"x": 0.8, "y": 0.9},
                dry_run=True, expected_geometry=geometry,
            ), self.ctrl.drag_core),
        )

    async def test_changed_layout_rejects_ordinary_pointer_routes_before_core(self):
        changed = [dict(d) for d in TestAtomicExpectedGeometry.DISPLAYS]
        changed[1]["x"] = 1921
        for route, request, core in self.requests():
            with self.subTest(route=route.__name__):
                core.reset_mock()
                with patch.object(dsh_routes, "_get", side_effect=lambda name: self.screen if name == "screen" else self.ctrl), \
                     patch.object(dsh_atomic, "list_displays", AsyncMock(return_value=changed)) as inventory:
                    response = await route(request)
                self.assertEqual(response["status"], "failure")
                self.assertEqual(response["error"]["kind"], ErrorKind.INVALID_STATE.value)
                self.assertEqual(response["error"]["delivery"], "not_sent")
                inventory.assert_awaited_once_with(self.screen)
                core.assert_not_awaited()

    async def test_matching_layout_reaches_ordinary_pointer_core(self):
        for route, request, core in self.requests():
            with self.subTest(route=route.__name__):
                core.reset_mock()
                with patch.object(dsh_routes, "_get", side_effect=lambda name: self.screen if name == "screen" else self.ctrl), \
                     patch.object(dsh_atomic, "list_displays", AsyncMock(return_value=TestAtomicExpectedGeometry.DISPLAYS)) as inventory:
                    response = await route(request)
                self.assertEqual(response["status"], "success")
                inventory.assert_awaited_once_with(self.screen)
                core.assert_awaited_once()

    async def test_omitted_geometry_preserves_legacy_dispatch_without_inventory(self):
        for route, request, core in self.requests(with_geometry=False):
            with self.subTest(route=route.__name__):
                core.reset_mock()
                with patch.object(dsh_routes, "_get", side_effect=lambda name: self.screen if name == "screen" else self.ctrl), \
                     patch.object(dsh_atomic, "list_displays", AsyncMock()) as inventory:
                    response = await route(request)
                self.assertEqual(response["status"], "success")
                inventory.assert_not_awaited()
                core.assert_awaited_once()

    def test_malformed_geometry_is_rejected_by_both_request_models(self):
        for geometry in (
            {"width": 0, "height": 1080},
            {"width": 1920, "height": -1},
            {"width": float("nan"), "height": 1080},
            {"width": 1920, "height": 1080, "displayKey": 7},
        ):
            with self.subTest(geometry=geometry):
                with self.assertRaises(ValidationError):
                    ClickRequest(x=0.2, y=0.3, expected_geometry=geometry)
                with self.assertRaises(ValidationError):
                    DragRequest(
                        start={"x": 0.2, "y": 0.3}, end={"x": 0.8, "y": 0.9},
                        expected_geometry=geometry,
                    )

    async def test_android_rejects_host_geometry_before_device_dispatch(self):
        geometry = TestAtomicExpectedGeometry.expected_geometry()
        requests = (
            (click_mouse_route, ClickRequest(
                x=0.2, y=0.3, surface="android:test-device", expected_geometry=geometry,
            )),
            (drag_mouse_route, DragRequest(
                start={"x": 0.2, "y": 0.3}, end={"x": 0.8, "y": 0.9},
                surface="android:test-device", expected_geometry=geometry,
            )),
        )
        for route, request in requests:
            with self.subTest(route=route.__name__):
                with patch.object(dsh_routes, "_android_ctrl") as android:
                    response = await route(request)
                self.assertEqual(response["status"], "failure")
                self.assertEqual(response["error"]["kind"], ErrorKind.INVALID_ARGS.value)
                android.assert_not_called()

    async def test_input_geometry_callback_runs_after_lock_acquisition(self):
        for verb in ("click", "drag"):
            with self.subTest(verb=verb):
                await self.lock.acquire()
                callbacks = 0

                async def before_dispatch():
                    nonlocal callbacks
                    self.assertTrue(self.lock.locked())
                    callbacks += 1

                args = (0.2, 0.3) if verb == "click" else ({"x": 0.2, "y": 0.3}, {"x": 0.8, "y": 0.9})
                core = self.ctrl.click_core if verb == "click" else self.ctrl.drag_core
                core.reset_mock()
                operation = asyncio.create_task(getattr(self.ctrl, verb)(
                    *args, dry_run=True, before_dispatch=before_dispatch,
                ))
                try:
                    await asyncio.sleep(0)
                    self.assertEqual(callbacks, 0)
                    core.assert_not_awaited()
                finally:
                    self.lock.release()
                await operation
                self.assertEqual(callbacks, 1)
                core.assert_awaited_once()


class FakeAtomicRequest:
    def __init__(self):
        self.disconnected = asyncio.Event()
        self.receive_cancelled = False

    async def receive(self):
        try:
            await self.disconnected.wait()
            return {"type": "http.disconnect"}
        finally:
            self.receive_cancelled = True


class TestLegacyActionDeadline(unittest.IsolatedAsyncioTestCase):
    async def start_action(self, route, body, method, *, timeout_ms=10_000):
        entered = asyncio.Event()
        cancelled = asyncio.Event()
        proceed = asyncio.Event()
        state = SimpleNamespace(writes=0, status=None, body=b"")

        async def native_write(*_args, **_kwargs):
            entered.set()
            try:
                await proceed.wait()
            except asyncio.CancelledError:
                cancelled.set()
                raise
            state.writes += 1
            return {"delivered": True}

        ctrl = SimpleNamespace(**{method: native_write})
        config = SimpleNamespace(actions=ActionConfig(pause_after_action_ms=0, step_timeout_ms=timeout_ms))
        app = FastAPI()
        app.include_router(dsh_routes.router)
        request = FakeAtomicRequest()
        payload = json.dumps(body).encode()
        scope = {
            "type": "http", "asgi": {"version": "3.0"}, "http_version": "1.1",
            "method": "POST", "scheme": "http", "path": f"/v1/{route}",
            "raw_path": f"/v1/{route}".encode(), "query_string": b"",
            "headers": [(b"content-type", b"application/json")],
            "client": ("127.0.0.1", 1234), "server": ("test", 80), "root_path": "",
        }
        sent_request = False

        async def receive():
            nonlocal sent_request
            if not sent_request:
                sent_request = True
                return {"type": "http.request", "body": payload, "more_body": False}
            await request.disconnected.wait()
            return {"type": "http.disconnect"}

        async def send(message):
            if message["type"] == "http.response.start":
                state.status = message["status"]
            elif message["type"] == "http.response.body":
                state.body += message.get("body", b"")

        with patch.dict(dsh_routes._controllers, {"input": ctrl, "config": config}, clear=True):
            operation = asyncio.create_task(app(scope, receive, send))
            await asyncio.wait_for(entered.wait(), 0.2)
        return operation, request, proceed, cancelled, state

    async def test_disconnect_cancels_every_legacy_write_before_delivery(self):
        cases = [
            ("click_mouse", {"x": 0.2, "y": 0.3}, "click"),
            ("type_text", {"text": "hello"}, "type_text"),
            ("scroll_page", {"direction": "down"}, "scroll"),
            ("press_hotkey", {"keys": ["ctrl", "a"]}, "press_hotkey"),
            ("drag_mouse", {"start": {"x": 0.2, "y": 0.3}, "end": {"x": 0.8, "y": 0.9}}, "drag"),
            ("move_mouse", {"x": 0.2, "y": 0.3}, "move"),
        ]
        for route, body, method in cases:
            with self.subTest(route=route):
                operation, request, proceed, cancelled, state = await self.start_action(route, body, method)
                request.disconnected.set()
                try:
                    await asyncio.wait_for(cancelled.wait(), 0.2)
                    cancelled_before_release = True
                except asyncio.TimeoutError:
                    cancelled_before_release = False
                proceed.set()
                try:
                    await asyncio.wait_for(operation, 0.5)
                finally:
                    if not operation.done():
                        operation.cancel()
                    await asyncio.gather(operation, return_exceptions=True)
                self.assertTrue(cancelled_before_release, "断连必须取消排队中的服务端动作")
                self.assertEqual(state.writes, 0, "迟到的原生写入不得发生")
                response = json.loads(state.body)
                self.assertEqual(response["status"], "failure")
                self.assertEqual(response["error"]["kind"], ErrorKind.ACTION_TIMEOUT.value)

    async def test_connected_legacy_writes_deliver_once(self):
        cases = [
            ("click_mouse", {"x": 0.2, "y": 0.3}, "click"),
            ("type_text", {"text": "hello"}, "type_text"),
            ("scroll_page", {"direction": "down"}, "scroll"),
            ("press_hotkey", {"keys": ["ctrl", "a"]}, "press_hotkey"),
            ("drag_mouse", {
                "start": {"x": 0.2, "y": 0.3}, "end": {"x": 0.8, "y": 0.9},
            }, "drag"),
            ("move_mouse", {"x": 0.2, "y": 0.3}, "move"),
        ]
        for route, body, method in cases:
            with self.subTest(route=route):
                operation, _request, proceed, cancelled, state = await self.start_action(
                    route, body, method,
                )
                proceed.set()
                await asyncio.wait_for(operation, 0.5)
                self.assertFalse(cancelled.is_set())
                self.assertEqual(state.writes, 1)
                response = json.loads(state.body)
                self.assertEqual(response["status"], "success")

    async def test_total_budget_cancels_legacy_click_before_delivery(self):
        operation, _request, proceed, cancelled, state = await self.start_action(
            "click_mouse", {"x": 0.2, "y": 0.3}, "click", timeout_ms=20,
        )
        try:
            await asyncio.wait_for(operation, 0.5)
        finally:
            proceed.set()
            if not operation.done():
                operation.cancel()
            await asyncio.gather(operation, return_exceptions=True)
        self.assertTrue(cancelled.is_set())
        self.assertEqual(state.writes, 0)
        response = json.loads(state.body)
        self.assertEqual(response["status"], "failure")
        self.assertEqual(response["error"]["kind"], ErrorKind.ACTION_TIMEOUT.value)

    async def start_android_action(self, route, body, pool, *, timeout_ms=10_000, wait_event=None):
        state = SimpleNamespace(status=None, body=b"")
        app = FastAPI()
        app.include_router(dsh_routes.router)
        request = FakeAtomicRequest()
        payload = json.dumps(body).encode()
        scope = {
            "type": "http", "asgi": {"version": "3.0"}, "http_version": "1.1",
            "method": "POST", "scheme": "http", "path": f"/v1/{route}",
            "raw_path": f"/v1/{route}".encode(), "query_string": b"",
            "headers": [(b"content-type", b"application/json")],
            "client": ("127.0.0.1", 1234), "server": ("test", 80), "root_path": "",
        }
        sent_request = False

        async def receive():
            nonlocal sent_request
            if not sent_request:
                sent_request = True
                return {"type": "http.request", "body": payload, "more_body": False}
            await request.disconnected.wait()
            return {"type": "http.disconnect"}

        async def send(message):
            if message["type"] == "http.response.start":
                state.status = message["status"]
            elif message["type"] == "http.response.body":
                state.body += message.get("body", b"")

        config = SimpleNamespace(actions=ActionConfig(pause_after_action_ms=0, step_timeout_ms=timeout_ms))
        with patch.dict(dsh_routes._controllers, {"config": config}, clear=False), \
             patch.object(dsh_routes, "get_pool", return_value=pool):
            operation = asyncio.create_task(app(scope, receive, send))
            if wait_event is not None:
                await asyncio.wait_for(asyncio.to_thread(wait_event.wait, 0.5), 0.6)
        return operation, request, state

    async def test_disconnect_cancels_queued_android_writes_before_controller_entry(self):
        cases = [
            ("click_mouse", {"x": 0.2, "y": 0.3}, "tap"),
            ("type_text", {"text": "hello"}, "type_text"),
            ("scroll_page", {"direction": "down"}, "scroll"),
            ("press_hotkey", {"keys": ["enter"]}, "key"),
            ("drag_mouse", {
                "start": {"x": 0.2, "y": 0.3}, "end": {"x": 0.8, "y": 0.9},
            }, "drag"),
        ]
        for route, body, method in cases:
            with self.subTest(route=route):
                pool = BoundedWorkerPool(1, 4, "test-android-queued")
                blocker_started = threading.Event()
                release_blocker = threading.Event()
                queued = threading.Event()
                writes = []

                def block_worker():
                    blocker_started.set()
                    release_blocker.wait(2)

                blocker = pool.submit(block_worker)
                original_submit = pool.submit

                def submit_and_signal(fn, /, *args, **kwargs):
                    future = original_submit(fn, *args, **kwargs)
                    queued.set()
                    return future

                ctrl = SimpleNamespace(**{method: lambda *_args, **_kwargs: writes.append(method)})
                try:
                    for _ in range(200):
                        if blocker_started.is_set():
                            break
                        await asyncio.sleep(0.001)
                    self.assertTrue(blocker_started.is_set())
                    with patch.object(pool, "submit", side_effect=submit_and_signal), \
                         patch.dict(dsh_routes._controllers, {"android": ctrl}, clear=False):
                        operation, request, state = await self.start_android_action(
                            route, {**body, "surface": "android:test-device"}, pool,
                            wait_event=queued,
                        )
                        self.assertEqual(pool.queue_depth, 1, state.body)
                        request.disconnected.set()
                        await asyncio.wait_for(operation, 0.5)
                    self.assertEqual(writes, [], "排队期断连后 Android 控制器不得进入")
                    response = json.loads(state.body)
                    self.assertEqual(response["status"], "failure")
                    self.assertEqual(response["error"]["kind"], ErrorKind.ACTION_TIMEOUT.value)
                finally:
                    release_blocker.set()
                    await asyncio.gather(asyncio.wrap_future(blocker), return_exceptions=True)
                    pool.shutdown(cancel_futures=True, join_timeout_s=0.5)

    async def test_default_runner_cancellation_terminates_local_child(self):
        with tempfile.TemporaryDirectory() as tmp:
            marker = Path(tmp) / "started"
            code = (
                "import pathlib,sys,time; "
                f"pathlib.Path({str(marker)!r}).write_text('started'); "
                "time.sleep(30)"
            )
            cancel = threading.Event()
            token = dsh_android._action_cancel.set(cancel)
            try:
                operation = asyncio.create_task(asyncio.to_thread(
                    dsh_android.default_runner, [sys.executable, "-c", code], 10.0,
                ))
                for _ in range(200):
                    if marker.exists():
                        break
                    await asyncio.sleep(0.005)
                self.assertTrue(marker.exists(), "local child must start before cancellation")
                cancel.set()
                rc, _out, err = await asyncio.wait_for(operation, 1.0)
                self.assertEqual(rc, 124)
                self.assertEqual(err, b"cancelled")
            finally:
                dsh_android._action_cancel.reset(token)

    async def test_default_runner_precancelled_action_never_spawns(self):
        with tempfile.TemporaryDirectory() as tmp:
            marker = Path(tmp) / "must-not-exist"
            code = (
                "import pathlib; "
                f"pathlib.Path({str(marker)!r}).write_text('spawned')"
            )
            cancel = threading.Event()
            cancel.set()
            token = dsh_android._action_cancel.set(cancel)
            try:
                rc, _out, err = await asyncio.to_thread(
                    dsh_android.default_runner, [sys.executable, "-c", code], 10.0,
                )
                self.assertEqual((rc, err), (124, b"cancelled"))
                self.assertFalse(marker.exists())
            finally:
                dsh_android._action_cancel.reset(token)

    async def test_in_flight_android_runner_receives_http_cancellation(self):
        pool = BoundedWorkerPool(1, 4, "test-android-cancel-signal")
        runner_started = threading.Event()
        runner_finished = threading.Event()
        observed = []

        def blocking_runner(argv, timeout_s, cwd):
            cancel = dsh_android._action_cancel.get()
            observed.append(cancel)
            runner_started.set()
            if cancel is not None:
                cancel.wait(1)
            runner_finished.set()
            return 124, b"", b"cancelled"

        android_cfg = AndroidConfig(command_timeout_ms=15_000)
        ctrl = dsh_android.AndroidController(android_cfg, runner=blocking_runner)
        try:
            with patch.dict(dsh_routes._controllers, {"android": ctrl}, clear=False):
                operation, _request, state = await self.start_android_action(
                    "type_text", {"text": "hello", "surface": "android:test-device"}, pool,
                    timeout_ms=20, wait_event=runner_started,
                )
                await asyncio.wait_for(operation, 0.5)
            await asyncio.wait_for(asyncio.to_thread(runner_finished.wait, 0.5), 0.6)
            self.assertEqual(len(observed), 1)
            self.assertIsNotNone(observed[0], "route must propagate cancellation into the worker context")
            self.assertTrue(observed[0].is_set())
            response = json.loads(state.body)
            self.assertEqual(response["status"], "failure")
            self.assertEqual(response["error"]["kind"], ErrorKind.ACTION_TIMEOUT.value)
        finally:
            ctrl.close()
            pool.shutdown(cancel_futures=True, join_timeout_s=0.5)


class TestAtomicDeadline(unittest.IsolatedAsyncioTestCase):
    async def test_total_budget_cancels_capture_before_physical_core(self):
        capture_started = asyncio.Event()

        async def capture(**_kwargs):
            capture_started.set()
            await asyncio.Event().wait()

        screen = SimpleNamespace(capture=capture, wait_stable=AsyncMock())
        ctrl = SimpleNamespace(click_core=AsyncMock())
        request = FakeAtomicRequest()
        with patch.object(dsh_routes, "_get", side_effect=lambda name: screen if name == "screen" else ctrl):
            operation = asyncio.create_task(atomic_action_route(
                AtomicActionRequest(
                    verb="click_mouse", params={"x": 0.2, "y": 0.3}, timeout_ms=10,
                ),
                request,
            ))
            await asyncio.wait_for(capture_started.wait(), 0.2)
            try:
                result = await asyncio.wait_for(operation, 0.5)
            finally:
                if not operation.done():
                    operation.cancel()
                await asyncio.gather(operation, return_exceptions=True)
        self.assertEqual(result["status"], "failure")
        self.assertEqual(result["error"]["kind"], ErrorKind.ACTION_TIMEOUT.value)
        ctrl.click_core.assert_not_awaited()
        screen.wait_stable.assert_not_awaited()

    async def test_client_disconnect_cancels_capture_before_physical_core(self):
        capture_started = asyncio.Event()

        async def capture(**_kwargs):
            capture_started.set()
            await asyncio.Event().wait()

        screen = SimpleNamespace(capture=capture, wait_stable=AsyncMock())
        ctrl = SimpleNamespace(click_core=AsyncMock())
        request = FakeAtomicRequest()
        with patch.object(dsh_routes, "_get", side_effect=lambda name: screen if name == "screen" else ctrl):
            operation = asyncio.create_task(atomic_action_route(
                AtomicActionRequest(verb="click_mouse", params={"x": 0.2, "y": 0.3}),
                request,
            ))
            await asyncio.wait_for(capture_started.wait(), 0.2)
            request.disconnected.set()
            try:
                result = await asyncio.wait_for(operation, 0.5)
            finally:
                if not operation.done():
                    operation.cancel()
                await asyncio.gather(operation, return_exceptions=True)
        self.assertEqual(result["status"], "failure")
        self.assertEqual(result["error"]["kind"], ErrorKind.ACTION_TIMEOUT.value)
        ctrl.click_core.assert_not_awaited()
        screen.wait_stable.assert_not_awaited()

    async def test_client_disconnect_during_core_skips_settle(self):
        core_started = asyncio.Event()
        core_cancelled = asyncio.Event()

        async def click_core(*_args):
            core_started.set()
            try:
                await asyncio.Event().wait()
            finally:
                core_cancelled.set()

        screen = SimpleNamespace(
            capture=AsyncMock(return_value=(None, {})),
            wait_stable=AsyncMock(),
        )
        ctrl = SimpleNamespace(click_core=click_core)
        request = FakeAtomicRequest()
        with patch.object(dsh_routes, "_get", side_effect=lambda name: screen if name == "screen" else ctrl):
            operation = asyncio.create_task(atomic_action_route(
                AtomicActionRequest(verb="click_mouse", params={"x": 0.2, "y": 0.3}),
                request,
            ))
            await asyncio.wait_for(core_started.wait(), 0.2)
            request.disconnected.set()
            try:
                result = await asyncio.wait_for(operation, 0.5)
            finally:
                if not operation.done():
                    operation.cancel()
                await asyncio.gather(operation, return_exceptions=True)
        self.assertEqual(result["status"], "failure")
        self.assertEqual(result["error"]["kind"], ErrorKind.ACTION_TIMEOUT.value)
        self.assertTrue(core_cancelled.is_set())
        screen.wait_stable.assert_not_awaited()
        self.assertNotIn("delivery", result["error"])

    async def test_total_budget_includes_io_lock_queue(self):
        lock = asyncio.Lock()
        await lock.acquire()
        screen = SimpleNamespace(capture=AsyncMock(return_value=(None, {})), wait_stable=AsyncMock())
        ctrl = SimpleNamespace(click_core=AsyncMock())
        try:
            with patch.object(dsh_input, "_io_lock", lock), \
                 patch.object(dsh_routes, "_get", side_effect=lambda name: screen if name == "screen" else ctrl):
                result = await atomic_action_route(
                    AtomicActionRequest(
                        verb="click_mouse", params={"x": 0.2, "y": 0.3}, timeout_ms=10,
                    ),
                    FakeAtomicRequest(),
                )
        finally:
            lock.release()
        self.assertEqual(result["status"], "failure")
        self.assertEqual(result["error"]["kind"], ErrorKind.ACTION_TIMEOUT.value)
        screen.capture.assert_not_awaited()
        ctrl.click_core.assert_not_awaited()

    async def test_total_budget_during_core_skips_settle(self):
        core_started = asyncio.Event()
        core_cancelled = asyncio.Event()

        async def click_core(*_args):
            core_started.set()
            try:
                await asyncio.Event().wait()
            finally:
                core_cancelled.set()

        screen = SimpleNamespace(
            capture=AsyncMock(return_value=(None, {})),
            wait_stable=AsyncMock(),
        )
        ctrl = SimpleNamespace(click_core=click_core)
        with patch.object(dsh_routes, "_get", side_effect=lambda name: screen if name == "screen" else ctrl):
            operation = asyncio.create_task(atomic_action_route(
                AtomicActionRequest(
                    verb="click_mouse", params={"x": 0.2, "y": 0.3}, timeout_ms=10,
                ),
                FakeAtomicRequest(),
            ))
            await asyncio.wait_for(core_started.wait(), 0.2)
            result = await asyncio.wait_for(operation, 0.5)
        self.assertEqual(result["status"], "failure")
        self.assertEqual(result["error"]["kind"], ErrorKind.ACTION_TIMEOUT.value)
        self.assertTrue(core_cancelled.is_set())
        screen.wait_stable.assert_not_awaited()
        self.assertNotIn("delivery", result["error"])

    async def test_success_cancels_disconnect_watcher(self):
        screen = SimpleNamespace(
            capture=AsyncMock(return_value=(None, {})),
            wait_stable=AsyncMock(return_value={"stable": True}),
        )
        ctrl = SimpleNamespace(click_core=AsyncMock(return_value={"pixel": {"x": 200, "y": 300}}))
        request = FakeAtomicRequest()
        with patch.object(dsh_routes, "_get", side_effect=lambda name: screen if name == "screen" else ctrl):
            result = await atomic_action_route(
                AtomicActionRequest(verb="click_mouse", params={"x": 0.2, "y": 0.3}),
                request,
            )
        self.assertEqual(result["status"], "success")
        self.assertTrue(request.receive_cancelled)
        ctrl.click_core.assert_awaited_once()
        screen.wait_stable.assert_awaited_once()


class TestDragDryRunValidation(unittest.IsolatedAsyncioTestCase):
    def _controller(self, screen_size=(1000, 1000)):
        ctrl = dsh_input.InputController(ActionConfig(pause_after_action_ms=0))
        ctrl._screen_size = screen_size
        ctrl.get_screen_size = AsyncMock(return_value=screen_size)
        return ctrl

    async def test_dry_run_rejects_out_of_bounds_like_live_without_backend_calls(self):
        cases = (
            {"start": {"x": -0.01, "y": 0.2}, "end": {"x": 0.8, "y": 0.9}},
            {"start": {"x": 0.2, "y": 0.2}, "end": {"x": 0.8, "y": 1.01}},
            {"start": {"x": float("nan"), "y": 0.2}, "end": {"x": 0.8, "y": 0.9}},
            {"start": {"x": 0.2, "y": 0.2}, "end": {"x": float("inf"), "y": 0.9}},
            {"start": {"x": 0.2, "y": float("-inf")}, "end": {"x": 0.8, "y": 0.9}},
        )
        for params in cases:
            for dry_run in (True, False):
                with self.subTest(params=params, dry_run=dry_run):
                    ctrl = self._controller()
                    with patch.object(dsh_input, "_get_pyautogui", side_effect=AssertionError("backend loaded")):
                        with self.assertRaises(PhysicalError) as raised:
                            await ctrl.drag(**params, dry_run=dry_run)
                    self.assertEqual(raised.exception.kind.value, "out_of_bounds")

    async def test_dry_run_rejects_missing_axes_before_screen_query(self):
        ctrl = self._controller()
        for params in (
            {"start": {"x": 0.2}, "end": {"x": 0.8, "y": 0.9}},
            {"start": {"x": 0.2, "y": 0.2}, "end": {"y": 0.9}},
        ):
            with self.subTest(params=params):
                with self.assertRaises(PhysicalError) as raised:
                    await ctrl.drag(**params, dry_run=True)
                self.assertEqual(raised.exception.kind.value, "invalid_args")
        ctrl.get_screen_size.assert_not_awaited()

    def test_http_drag_request_enforces_normalized_start_and_end(self):
        from pydantic import ValidationError
        from dsh_physical.routes import DragRequest

        valid = {"start": {"x": 0.2, "y": 0.3}, "end": {"x": 0.8, "y": 0.9}}
        self.assertEqual(DragRequest(**valid, dry_run=True).start.model_dump(), valid["start"])
        invalid = (
            {"start": {"x": -0.01, "y": 0.3}, "end": valid["end"]},
            {"start": valid["start"], "end": {"x": 0.8, "y": 1.01}},
            {"start": {"x": float("nan"), "y": 0.3}, "end": valid["end"]},
            {"start": {"x": float("inf"), "y": 0.3}, "end": valid["end"]},
            {"start": {"x": 0.2, "y": float("-inf")}, "end": valid["end"]},
            {"start": {"x": 0.2}, "end": valid["end"]},
            {"start": valid["start"], "end": {"y": 0.9}},
        )
        for value in invalid:
            with self.subTest(value=value):
                with self.assertRaises(ValidationError):
                    DragRequest(**value, dry_run=True)

    async def test_http_route_passes_validated_points_as_dicts(self):
        from dsh_physical import routes

        ctrl = SimpleNamespace(drag=AsyncMock(return_value={"ok": True}))
        req = routes.DragRequest(
            start={"x": 0.2, "y": 0.3}, end={"x": 0.8, "y": 0.9}, dry_run=True,
        )
        with patch.object(routes, "_get", return_value=ctrl):
            await routes.drag_mouse(req)
        ctrl.drag.assert_awaited_once_with(
            {"x": 0.2, "y": 0.3}, {"x": 0.8, "y": 0.9}, dry_run=True,
        )

    async def test_http_route_remaps_host_surface_with_validated_points(self):
        from dsh_physical import routes

        ctrl = SimpleNamespace(drag=AsyncMock(return_value={"ok": True}))
        remap = AsyncMock(side_effect=[(200.0, 300.0, "scaled"), (800.0, 900.0, None)])
        req = routes.DragRequest(
            start={"x": 0.2, "y": 0.3}, end={"x": 0.8, "y": 0.9},
            dry_run=True, surface="host:0",
        )
        with patch.object(routes, "_get", return_value=ctrl), patch.object(
            routes, "_host_remap", remap,
        ):
            await routes.drag_mouse(req)
        self.assertEqual(
            remap.await_args_list,
            [call(0, 0.2, 0.3), call(0, 0.8, 0.9)],
        )
        ctrl.drag.assert_awaited_once_with(
            {"x": 200.0, "y": 300.0}, {"x": 800.0, "y": 900.0}, dry_run=True,
        )

    async def test_valid_dry_run_without_display_keeps_honest_pixel_fallback(self):
        ctrl = self._controller()
        ctrl.get_screen_size.side_effect = PhysicalError(
            dsh_input.ErrorKind.SCREEN_CAPTURE_FAILED, "display unavailable",
        )
        result = await ctrl.drag(
            {"x": 0.2, "y": 0.3}, {"x": 0.8, "y": 0.9}, dry_run=True,
        )
        self.assertIsNone(result["start_pixel"])
        self.assertIsNone(result["end_pixel"])
        self.assertEqual(result["start"], {"x": 0.2, "y": 0.3})
        self.assertEqual(result["end"], {"x": 0.8, "y": 0.9})

    async def test_valid_dry_run_reports_real_pixels_without_native_input(self):
        ctrl = self._controller((2000, 1000))
        with patch.object(dsh_input, "_get_pyautogui", side_effect=AssertionError("backend loaded")):
            result = await ctrl.drag(
                {"x": 0.2, "y": 0.3}, {"x": 0.8, "y": 0.9}, dry_run=True,
            )
        self.assertEqual(result["start_pixel"], {"x": 400, "y": 300})
        self.assertEqual(result["end_pixel"], {"x": 1600, "y": 900})


class TestHidDragValidation(unittest.IsolatedAsyncioTestCase):
    def test_http_hid_drag_request_enforces_normalized_start_and_end(self):
        from pydantic import ValidationError
        from dsh_physical.routes import HidDragRequest

        valid = {"start": {"x": 0.2, "y": 0.3}, "end": {"x": 0.8, "y": 0.9}}
        self.assertEqual(HidDragRequest(**valid, dry_run=True).start.model_dump(), valid["start"])
        invalid = (
            {"start": {"x": -0.01, "y": 0.3}, "end": valid["end"]},
            {"start": valid["start"], "end": {"x": 0.8, "y": 1.01}},
            {"start": {"x": float("nan"), "y": 0.3}, "end": valid["end"]},
            {"start": {"x": float("inf"), "y": 0.3}, "end": valid["end"]},
            {"start": {"x": 0.2, "y": float("-inf")}, "end": valid["end"]},
            {"start": {"x": 0.2}, "end": valid["end"]},
            {"start": valid["start"], "end": {"y": 0.9}},
        )
        for value in invalid:
            with self.subTest(value=value):
                with self.assertRaises(ValidationError):
                    HidDragRequest(**value, dry_run=True)

    async def test_http_hid_route_passes_validated_points_as_dicts(self):
        from dsh_physical import routes

        ctrl = SimpleNamespace(drag=AsyncMock(return_value={"frames_sent": 0}))
        req = routes.HidDragRequest(
            start={"x": 0.2, "y": 0.3}, end={"x": 0.8, "y": 0.9}, dry_run=True,
        )
        with patch.object(routes, "_hid_ctrl", return_value=ctrl):
            await routes.hid_drag(req)
        ctrl.drag.assert_awaited_once_with(
            {"x": 0.2, "y": 0.3}, {"x": 0.8, "y": 0.9}, dry_run=True,
        )

    async def test_hid_controller_rejects_invalid_coordinates_before_send(self):
        from dsh_physical.hid import HidController

        cases = (
            {"start": {"x": -0.01, "y": 0.2}, "end": {"x": 0.8, "y": 0.9}},
            {"start": {"x": 0.2, "y": 0.2}, "end": {"x": 0.8, "y": float("inf")}},
        )
        for params in cases:
            for dry_run in (True, False):
                with self.subTest(params=params, dry_run=dry_run):
                    ctrl = HidController(transport=Mock())
                    ctrl._send = AsyncMock()
                    with self.assertRaises(PhysicalError) as raised:
                        await ctrl.drag(**params, dry_run=dry_run)
                    self.assertEqual(raised.exception.kind.value, "out_of_bounds")
                    ctrl._send.assert_not_awaited()


class TestHidExpectedWindowIdentity(unittest.IsolatedAsyncioTestCase):
    def _controller(self, transport):
        from dsh_physical.hid import HidConfig, HidController

        return HidController(HidConfig(key_interval_ms=0), transport=transport)

    async def asyncSetUp(self):
        self.patches = ExitStack()
        self.addCleanup(self.patches.close)
        self.patches.enter_context(patch.object(dsh_input.sys, "platform", "win32"))
        self.actual = ["win32:100"]
        self.probe = self.patches.enter_context(patch.object(
            dsh_input, "_foreground_window_id",
            side_effect=lambda **kwargs: self.actual[0],
        ))

    def test_request_model_accepts_only_positive_ascii_decimal_hwnd(self):
        from dsh_physical.routes import HidClickRequest

        self.assertEqual(
            HidClickRequest(x=0.2, y=0.3, expected_window_id="win32:100").expected_window_id,
            "win32:100",
        )
        for value in (100, True, "", "win32:", "win32:0", "win32:-1", "win32:+1",
                      "win32:1.0", "win32: 1", "win32:١", "hwnd:100", "win32:1\n"):
            with self.subTest(value=value):
                with self.assertRaises(ValidationError):
                    HidClickRequest(x=0.2, y=0.3, expected_window_id=value)

    async def test_route_forwards_identity_and_preserves_legacy_omission(self):
        from dsh_physical import routes

        ctrl = SimpleNamespace(click=AsyncMock(return_value={"frames_sent": 2}))
        with patch.object(routes, "_hid_ctrl", return_value=ctrl):
            await routes.hid_click(routes.HidClickRequest(
                x=0.2, y=0.3, expected_window_id="win32:100",
            ))
            await routes.hid_click(routes.HidClickRequest(x=0.2, y=0.3))
        ctrl.click.assert_has_awaits([
            call(0.2, 0.3, "left", 1, dry_run=False, expected_window_id="win32:100"),
            call(0.2, 0.3, "left", 1, dry_run=False),
        ])

    async def test_identity_mismatch_never_opens_or_writes_hid_transport(self):
        self.actual[0] = "win32:200"
        for modifiers in (None, ["ctrl"]):
            with self.subTest(modifiers=modifiers):
                transport = FakeHidTransport()
                ctrl = self._controller(transport)
                with self.assertRaises(PhysicalError) as caught:
                    await ctrl.click(
                        0.2, 0.3, modifiers=modifiers, expected_window_id="win32:100",
                    )
                self.assertEqual(caught.exception.kind, ErrorKind.INVALID_STATE)
                self.assertEqual(caught.exception.delivery, "not_sent")
                self.assertEqual(transport.written, [])
                self.assertFalse(transport._open)

    async def test_matching_identity_guards_modifiers_and_each_pointer_press(self):
        from dsh_physical.hid import MOD_LCTRL, abs_mouse_frame, kb_frame, kb_release_frame

        transport = FakeHidTransport()
        result = await self._controller(transport).click(
            0.25, 0.75, click_count=2, modifiers=["ctrl"], expected_window_id="win32:100",
        )
        down = abs_mouse_frame(1, 8191, 24575)
        release = abs_mouse_frame(0, 8191, 24575)
        self.assertEqual(transport.written, [
            kb_frame(MOD_LCTRL, []), down, release, down, release, kb_release_frame(),
        ])
        self.assertEqual(result["frames_sent"], 6)
        self.assertEqual(self.probe.call_count, 4)
        self.assertEqual(
            [item.kwargs["delivery"] for item in self.probe.call_args_list],
            ["not_sent", "not_sent", None, None],
        )

    async def test_late_double_click_mismatch_does_not_resend_or_claim_not_sent(self):
        from dsh_physical.hid import abs_mouse_frame

        self.probe.side_effect = ["win32:100", "win32:100", "win32:200"]
        transport = FakeHidTransport()
        with self.assertRaises(PhysicalError) as caught:
            await self._controller(transport).click(
                0.25, 0.75, click_count=2, expected_window_id="win32:100",
            )
        self.assertIsNone(caught.exception.delivery)
        self.assertEqual(transport.written, [
            abs_mouse_frame(1, 8191, 24575), abs_mouse_frame(0, 8191, 24575),
        ])

    async def test_late_modifier_click_mismatch_releases_only_the_held_modifier(self):
        from dsh_physical.hid import MOD_LCTRL, abs_mouse_frame, kb_frame, kb_release_frame

        self.probe.side_effect = ["win32:100", "win32:100", "win32:100", "win32:200"]
        transport = FakeHidTransport()
        with self.assertRaises(PhysicalError) as caught:
            await self._controller(transport).click(
                0.25, 0.75, click_count=2, modifiers=["ctrl"], expected_window_id="win32:100",
            )
        self.assertIsNone(caught.exception.delivery)
        self.assertEqual(transport.written, [
            kb_frame(MOD_LCTRL, []),
            abs_mouse_frame(1, 8191, 24575), abs_mouse_frame(0, 8191, 24575),
            kb_release_frame(),
        ])

    async def test_dry_run_validates_identity_without_probe_or_transport(self):
        transport = FakeHidTransport()
        result = await self._controller(transport).click(
            0.2, 0.3, dry_run=True, expected_window_id="win32:100",
        )
        self.assertEqual(result["frames_sent"], 0)
        self.probe.assert_not_called()
        self.assertEqual(transport.written, [])
        self.assertFalse(transport._open)
        with self.assertRaises(PhysicalError):
            await self._controller(transport).click(
                0.2, 0.3, dry_run=True, expected_window_id="win32:0",
            )
        self.probe.assert_not_called()

    async def test_oversized_identity_rejects_as_invalid_args_without_transport(self):
        transport = FakeHidTransport()
        with self.assertRaises(PhysicalError) as caught:
            await self._controller(transport).click(
                0.2, 0.3, dry_run=True, expected_window_id="win32:" + "1" * 5000,
            )
        self.assertEqual(caught.exception.kind, ErrorKind.INVALID_ARGS)
        self.assertEqual(caught.exception.delivery, "not_sent")
        self.probe.assert_not_called()
        self.assertEqual(transport.written, [])
        self.assertFalse(transport._open)

    async def test_non_windows_identity_rejects_before_transport_open(self):
        transport = FakeHidTransport()
        with patch.object(dsh_input.sys, "platform", "linux"):
            with self.assertRaises(PhysicalError) as caught:
                await self._controller(transport).click(
                    0.2, 0.3, expected_window_id="win32:100",
                )
        self.assertEqual(caught.exception.kind, ErrorKind.INVALID_ARGS)
        self.assertEqual(caught.exception.delivery, "not_sent")
        self.probe.assert_not_called()
        self.assertEqual(transport.written, [])
        self.assertFalse(transport._open)


class TestHidTypeTextExpectedWindowIdentity(unittest.IsolatedAsyncioTestCase):
    def _controller(self, transport):
        from dsh_physical.hid import HidConfig, HidController

        return HidController(HidConfig(key_interval_ms=0), transport=transport)

    async def asyncSetUp(self):
        self.patches = ExitStack()
        self.addCleanup(self.patches.close)
        self.patches.enter_context(patch.object(dsh_input.sys, "platform", "win32"))
        self.actual = ["win32:100"]
        self.probe = self.patches.enter_context(patch.object(
            dsh_input, "_foreground_window_id",
            side_effect=lambda **kwargs: self.actual[0],
        ))

    def test_request_model_validates_optional_bounded_identity(self):
        self.assertIsNone(dsh_routes.HidTypeRequest(text="x").expected_window_id)
        self.assertEqual(
            dsh_routes.HidTypeRequest(
                text="x", expected_window_id="win32:" + "1" * 26,
            ).expected_window_id,
            "win32:" + "1" * 26,
        )
        for value in (
            100, True, "", "win32:", "win32:0", "win32:-1", "win32:+1",
            "win32:1.0", "win32: 1", "win32:١", "hwnd:100", "win32:1\n",
            "win32:" + "1" * 27,
        ):
            with self.subTest(value=value):
                with self.assertRaises(ValidationError):
                    dsh_routes.HidTypeRequest(text="x", expected_window_id=value)

    async def test_route_forwards_identity_and_preserves_legacy_omission(self):
        ctrl = SimpleNamespace(type_text=AsyncMock(return_value={"frames_sent": 0}))
        with patch.object(dsh_routes, "_hid_ctrl", return_value=ctrl):
            await dsh_routes.hid_type_text(dsh_routes.HidTypeRequest(
                text="x", expected_window_id="win32:100",
            ))
            await dsh_routes.hid_type_text(dsh_routes.HidTypeRequest(text="x"))
        ctrl.type_text.assert_has_awaits([
            call(
                "x", clear_first=False, dry_run=False, mode="auto",
                expected_window_id="win32:100",
            ),
            call("x", clear_first=False, dry_run=False, mode="auto"),
        ])

    async def test_initial_mismatch_never_opens_or_writes_transport(self):
        self.actual[0] = "win32:200"
        cases = (
            ("abc", False, "keys"),
            ("a", True, "keys"),
            ("中", False, "paste"),
        )
        for text, clear_first, mode in cases:
            with self.subTest(text=text, clear_first=clear_first, mode=mode):
                transport = FakeHidTransport()
                with self.assertRaises(PhysicalError) as caught:
                    await self._controller(transport).type_text(
                        text, clear_first=clear_first, mode=mode,
                        expected_window_id="win32:100",
                    )
                self.assertEqual(caught.exception.kind, ErrorKind.INVALID_STATE)
                self.assertEqual(caught.exception.delivery, "not_sent")
                self.assertEqual(transport.written, [])
                self.assertFalse(transport._open)

    async def test_real_send_guards_each_non_release_frame_on_writer_before_open(self):
        from dsh_physical.hid import MOD_LCTRL, USAGE, kb_frame, kb_release_frame, text_frames

        transport = FakeHidTransport()
        ctrl = self._controller(transport)
        events = []
        caller = threading.get_ident()
        original_open = transport.open
        original_write = transport.write

        def probe(**kwargs):
            if events:
                self.assertTrue(ctrl._get_lock().locked())
            events.append(("guard", threading.get_ident(), kwargs["delivery"]))
            return self.actual[0]

        def open_device():
            events.append(("open", threading.get_ident(), None))
            original_open()

        def write(frame):
            events.append(("write", threading.get_ident(), frame))
            original_write(frame)

        self.probe.side_effect = probe
        transport.open = open_device
        transport.write = write
        result = await ctrl.type_text("a", clear_first=True, expected_window_id="win32:100")
        release = kb_release_frame()
        expected_frames = [
            kb_frame(MOD_LCTRL, [USAGE["a"]]), release,
            kb_frame(0, [USAGE["backspace"]]), release,
            *text_frames("a"),
        ]
        self.assertEqual(transport.written, expected_frames)
        self.assertEqual(result["frames_sent"], len(expected_frames))
        self.assertEqual(
            [event for event, _, _ in events],
            ["guard", "open", "guard", "write", "write", "guard", "write",
             "write", "guard", "write", "write"],
        )
        guards = [item for item in events if item[0] == "guard"]
        self.assertEqual(
            [delivery for _, _, delivery in guards],
            ["not_sent", "not_sent", None, None],
        )
        self.assertEqual(guards[0][1], caller)
        io_threads = {thread for event, thread, _ in events if event != "guard"}
        self.assertTrue(io_threads)
        self.assertTrue(all(thread != caller for thread in io_threads))
        for index, (event, thread, _) in enumerate(events):
            if event == "guard" and index > 0:
                self.assertEqual(events[index + 1][0], "write")
                self.assertEqual(events[index + 1][1], thread)
        self.assertTrue(all(thread != caller for _, thread, _ in guards[1:]))

    async def test_clear_first_writer_guard_mismatch_sends_no_clear_frame(self):
        self.probe.side_effect = ["win32:100", "win32:200"]
        transport = FakeHidTransport()
        with self.assertRaises(PhysicalError) as caught:
            await self._controller(transport).type_text(
                "a", clear_first=True, expected_window_id="win32:100",
            )
        self.assertEqual(caught.exception.kind, ErrorKind.INVALID_STATE)
        self.assertEqual(caught.exception.delivery, "not_sent")
        self.assertTrue(transport._open)
        self.assertEqual(transport.written, [])

    async def test_late_mismatch_after_clear_is_partial_delivery_without_replay(self):
        from dsh_physical.hid import MOD_LCTRL, USAGE, kb_frame, kb_release_frame

        self.probe.side_effect = [
            "win32:100", "win32:100", "win32:100", "win32:200",
        ]
        transport = FakeHidTransport()
        ctrl = self._controller(transport)
        with self.assertRaises(PhysicalError) as caught:
            await ctrl.type_text("x", clear_first=True, expected_window_id="win32:100")
        release = kb_release_frame()
        self.assertEqual(caught.exception.kind, ErrorKind.INVALID_STATE)
        self.assertIsNone(caught.exception.delivery)
        self.assertEqual(transport.written, [
            kb_frame(MOD_LCTRL, [USAGE["a"]]), release,
            kb_frame(0, [USAGE["backspace"]]), release,
        ])
        self.assertEqual(transport.write_attempts, 4)
        self.assertEqual(ctrl._frames_sent, 4)

    async def test_guarded_release_failure_cleans_up_without_another_identity_probe(self):
        from dsh_physical.hid import kb_release_frame, text_frames

        transport = FakeHidTransport(fail_writes=(2,))
        ctrl = self._controller(transport)
        with self.assertRaises(OSError):
            await ctrl.type_text("ab", expected_window_id="win32:100")
        release = kb_release_frame()
        self.assertEqual(transport.written, [
            text_frames("a")[0], release, release,
        ])
        self.assertEqual(self.probe.call_count, 2)
        self.assertEqual(ctrl._frames_sent, 2)

    async def test_dry_run_validates_syntax_without_probe_open_or_write(self):
        transport = FakeHidTransport()
        result = await self._controller(transport).type_text(
            "abc", clear_first=True, dry_run=True, expected_window_id="win32:100",
        )
        self.assertEqual(result["frames_sent"], 0)
        self.probe.assert_not_called()
        self.assertEqual(transport.written, [])
        self.assertFalse(transport._open)
        with self.assertRaises(PhysicalError) as caught:
            await self._controller(transport).type_text(
                "abc", dry_run=True, expected_window_id="win32:0",
            )
        self.assertEqual(caught.exception.kind, ErrorKind.INVALID_ARGS)
        self.assertEqual(caught.exception.delivery, "not_sent")
        self.probe.assert_not_called()
        self.assertFalse(transport._open)

    async def test_non_windows_live_identity_rejects_before_probe_or_open(self):
        transport = FakeHidTransport()
        with patch.object(dsh_input.sys, "platform", "linux"):
            with self.assertRaises(PhysicalError) as caught:
                await self._controller(transport).type_text(
                    "x", expected_window_id="win32:100",
                )
        self.assertEqual(caught.exception.kind, ErrorKind.INVALID_ARGS)
        self.assertEqual(caught.exception.delivery, "not_sent")
        self.probe.assert_not_called()
        self.assertEqual(transport.written, [])
        self.assertFalse(transport._open)


class TestHidPartialDeliverySafety(unittest.IsolatedAsyncioTestCase):
    def _controller(self, transport):
        from dsh_physical.hid import HidConfig, HidController

        return HidController(HidConfig(key_interval_ms=0), transport=transport)

    async def test_modified_hid_pointer_frames_hold_and_release_without_replay(self):
        from dsh_physical.hid import MOD_LCTRL, MOD_LSHIFT, abs_mouse_frame, kb_frame, kb_release_frame

        transport = FakeHidTransport()
        ctrl = self._controller(transport)
        await ctrl.click(0.25, 0.75, modifiers=["control", "shift"])
        down = abs_mouse_frame(1, 8191, 24575)
        release = abs_mouse_frame(0, 8191, 24575)
        self.assertEqual(transport.written, [
            kb_frame(MOD_LCTRL | MOD_LSHIFT, []), down, release, kb_release_frame(),
        ])

        transport = FakeHidTransport(fail_writes=(2,))
        ctrl = self._controller(transport)
        with self.assertRaises(OSError):
            await ctrl.click(0.25, 0.75, modifiers=["ctrl", "shift"])
        self.assertEqual(transport.written, [
            kb_frame(MOD_LCTRL | MOD_LSHIFT, []), down, release, kb_release_frame(),
        ])

    async def test_modified_hid_drag_releases_last_position_and_modifiers_without_replay(self):
        from dsh_physical.hid import (
            BTN_LEFT, MOD_LCTRL, MOD_LSHIFT, abs_mouse_frame, kb_frame, kb_release_frame,
        )

        start = abs_mouse_frame(0, 1000, 2000)
        down = abs_mouse_frame(BTN_LEFT, 1000, 2000)
        moved = abs_mouse_frame(BTN_LEFT, 8000, 9000)
        release_start = abs_mouse_frame(0, 1000, 2000)
        release_end = abs_mouse_frame(0, 8000, 9000)
        held = kb_frame(MOD_LCTRL | MOD_LSHIFT, [])
        released = kb_release_frame()
        prefix = [held, start, down, moved]
        expected = {
            1: [held, released],
            2: [held, start, released],
            3: [held, start, down, release_start, released],
            4: prefix + [release_end, released],
            5: prefix + [release_end, release_end, released],
            6: prefix + [release_end, released, released],
        }
        for failed_write, frames in expected.items():
            with self.subTest(failed_write=failed_write):
                transport = FakeHidTransport(fail_writes=(failed_write,))
                ctrl = self._controller(transport)
                with self.assertRaises(OSError):
                    await ctrl.drag(
                        {"x": 1000 / 32767, "y": 2000 / 32767},
                        {"x": 8000 / 32767, "y": 9000 / 32767},
                        modifiers=["control", "shift"],
                    )
                self.assertEqual(transport.written, frames)

        transport = FakeHidTransport()
        result = await self._controller(transport).drag(
            {"x": 1000 / 32767, "y": 2000 / 32767},
            {"x": 8000 / 32767, "y": 9000 / 32767},
            modifiers=["ctrl", "shift"], dry_run=True,
        )
        self.assertEqual(result["frames_sent"], 0)
        self.assertEqual(transport.written, [])
        self.assertFalse(transport._open)

    async def test_click_write_or_flush_failure_releases_without_replay(self):
        from dsh_physical.hid import abs_mouse_frame

        for failure in ({"fail_writes": (1,)}, {"fail_flushes": (1,)}):
            with self.subTest(failure=failure):
                transport = FakeHidTransport(**failure)
                ctrl = self._controller(transport)
                with self.assertRaises(OSError):
                    await ctrl.click(0.25, 0.75)
                self.assertEqual(
                    transport.written,
                    [abs_mouse_frame(1, 8191, 24575), abs_mouse_frame(0, 8191, 24575)],
                )
                self.assertEqual(ctrl._frames_sent, 1)

    async def test_drag_releases_at_last_attempted_position_and_never_replays(self):
        from dsh_physical.hid import BTN_LEFT, abs_mouse_frame

        start = abs_mouse_frame(0, 1000, 2000)
        down = abs_mouse_frame(BTN_LEFT, 1000, 2000)
        moved = abs_mouse_frame(BTN_LEFT, 8000, 9000)
        release_start = abs_mouse_frame(0, 1000, 2000)
        release_end = abs_mouse_frame(0, 8000, 9000)
        cases = (
            (1, [start]),
            (2, [start, down, release_start]),
            (3, [start, down, moved, release_end]),
            (4, [start, down, moved, release_end, release_end]),
        )
        for failed_write, expected in cases:
            with self.subTest(failed_write=failed_write):
                transport = FakeHidTransport(fail_writes=(failed_write,))
                ctrl = self._controller(transport)
                with self.assertRaises(OSError):
                    await ctrl.drag({"x": 1000 / 32767, "y": 2000 / 32767},
                                    {"x": 8000 / 32767, "y": 9000 / 32767})
                self.assertEqual(transport.written, expected)

    async def test_hotkey_text_and_clear_failures_release_and_stop_later_input(self):
        from dsh_physical.hid import (
            MOD_LCTRL, USAGE, kb_frame, kb_release_frame, text_frames,
        )

        release = kb_release_frame()
        transport = FakeHidTransport(fail_writes=(1,))
        with self.assertRaises(OSError):
            await self._controller(transport).press_hotkey(["ctrl", "s"])
        self.assertEqual(transport.written, [kb_frame(MOD_LCTRL, [USAGE["s"]]), release])

        transport = FakeHidTransport(fail_writes=(2,))
        with self.assertRaises(OSError):
            await self._controller(transport).press_hotkey(["ctrl", "s"])
        self.assertEqual(
            transport.written,
            [kb_frame(MOD_LCTRL, [USAGE["s"]]), release, release],
        )

        transport = FakeHidTransport(fail_writes=(3,))
        with self.assertRaises(OSError):
            await self._controller(transport).type_text("abc")
        self.assertEqual(transport.written, text_frames("a") + [text_frames("b")[0], release])

        transport = FakeHidTransport(fail_writes=(3,))
        with self.assertRaises(OSError):
            await self._controller(transport).type_text("a", clear_first=True)
        self.assertEqual(
            transport.written,
            [kb_frame(MOD_LCTRL, [USAGE["a"]]), release,
             kb_frame(0, [USAGE["backspace"]]), release],
        )

        from dsh_physical.hid import paste_frames
        transport = FakeHidTransport(fail_writes=(1,))
        with self.assertRaises(OSError):
            await self._controller(transport).type_text("中", mode="paste")
        self.assertEqual(transport.written, [paste_frames("win")[0], release])

    async def test_cleanup_failure_merges_original_error_and_is_not_not_sent(self):
        from dsh_physical.hid import HidController

        transport = FakeHidTransport(fail_writes=(1, 2))
        ctrl = self._controller(transport)
        with self.assertRaises(PhysicalError) as raised:
            await ctrl.click(0.5, 0.5)
        self.assertEqual(raised.exception.kind.value, "internal_error")
        self.assertIn("write 1 failed", raised.exception.detail)
        self.assertIn("write 2 failed", raised.exception.detail)
        self.assertIsNone(raised.exception.delivery)

        transport = FakeHidTransport(fail_writes=(1,))
        response = await safe_call(self._controller(transport).click)(0.5, 0.5)
        self.assertEqual(response["status"], "failure")
        self.assertNotIn("delivery", response["error"])

    async def test_cancellation_waits_for_inflight_write_then_releases_under_lock(self):
        from dsh_physical.hid import abs_mouse_frame

        transport = FakeHidTransport(block_write=1)
        ctrl = self._controller(transport)
        operation = asyncio.create_task(ctrl.click(0.25, 0.75))
        try:
            self.assertTrue(await asyncio.to_thread(transport.write_entered.wait, 2))
            operation.cancel("caller stopped")
            await asyncio.sleep(0)
            operation.cancel("second cancellation")
            await asyncio.sleep(0)
            self.assertFalse(operation.done())
            self.assertEqual(transport.written, [abs_mouse_frame(1, 8191, 24575)])
        finally:
            transport.write_proceed.set()
            with self.assertRaises(asyncio.CancelledError):
                await operation
        self.assertEqual(
            transport.written,
            [abs_mouse_frame(1, 8191, 24575), abs_mouse_frame(0, 8191, 24575)],
        )

    async def test_pyserial_short_release_is_cleaned_up_without_replaying_press(self):
        from dsh_physical.hid import PySerialTransport, abs_mouse_frame

        class ShortReleaseDevice:
            def __init__(self):
                self.attempts = 0

            def write(self, data):
                self.attempts += 1
                return len(data) - 1 if self.attempts == 2 else len(data)

            def flush(self):
                return None

            def close(self):
                return None

        dev = ShortReleaseDevice()
        transport = PySerialTransport(port="COM3")
        transport._ser = dev
        ctrl = self._controller(transport)
        with patch.object(transport, "open", side_effect=lambda: setattr(transport, "_ser", dev)):
            with self.assertRaisesRegex(OSError, "serial short write"):
                await ctrl.click(0.25, 0.75)
        self.assertEqual(dev.attempts, 3)
        self.assertEqual(transport.self_heals, 0)
        self.assertEqual(ctrl._frames_sent, 2)

    async def test_move_and_scroll_failures_do_not_invent_a_release(self):
        from dsh_physical.hid import abs_mouse_frame, wheel_frames

        transport = FakeHidTransport(fail_writes=(1,))
        with self.assertRaises(OSError):
            await self._controller(transport).move(0.25, 0.75)
        self.assertEqual(transport.written, [abs_mouse_frame(0, 8191, 24575)])

        transport = FakeHidTransport(fail_writes=(1,))
        with self.assertRaises(OSError):
            await self._controller(transport).scroll("up", 3)
        self.assertEqual(transport.written, wheel_frames("up", 3))

    async def test_queued_write_cancellation_dispatches_no_press_or_release(self):
        from concurrent.futures import Future
        from dsh_physical import hid as dsh_hid

        transport = FakeHidTransport()
        ctrl = self._controller(transport)
        queued = Future()
        submissions = []

        def submit(func, *args, **kwargs):
            if not submissions:
                submissions.append((func, args, kwargs))
                result = Future()
                result.set_result(func(*args, **kwargs))
                return result
            submissions.append((func, args, kwargs))
            return queued

        with patch.object(dsh_hid, "get_pool", return_value=SimpleNamespace(submit=submit)):
            operation = asyncio.create_task(ctrl.click(0.25, 0.75))
            for _ in range(100):
                if len(submissions) == 2:
                    break
                await asyncio.sleep(0)
            self.assertEqual(len(submissions), 2)
            operation.cancel()
            with self.assertRaises(asyncio.CancelledError):
                await operation
        self.assertTrue(queued.cancelled())
        self.assertEqual(transport.written, [])

    async def test_queued_release_cancellation_still_cleans_completed_press(self):
        from concurrent.futures import Future
        from dsh_physical import hid as dsh_hid
        from dsh_physical.hid import abs_mouse_frame

        transport = FakeHidTransport()
        ctrl = self._controller(transport)
        queued = Future()
        cleanup = Future()
        cleanup_calls = []
        submissions = []

        def submit(func, *args, **kwargs):
            submissions.append((func, args, kwargs))
            if len(submissions) <= 2:
                result = Future()
                result.set_result(func(*args, **kwargs))
                return result
            if len(submissions) == 3:
                return queued
            cleanup_calls.append(func)
            return cleanup

        with patch.object(dsh_hid, "get_pool", return_value=SimpleNamespace(submit=submit)):
            operation = asyncio.create_task(ctrl.click(0.25, 0.75))
            for _ in range(100):
                if len(submissions) == 3:
                    break
                await asyncio.sleep(0)
            self.assertEqual(len(submissions), 3)
            operation.cancel()
            for _ in range(100):
                if cleanup_calls:
                    break
                await asyncio.sleep(0)
            self.assertEqual(len(cleanup_calls), 1)
            cleanup_calls[0]()
            cleanup.set_result(None)
            with self.assertRaises(asyncio.CancelledError):
                await operation
        self.assertTrue(queued.cancelled())
        self.assertEqual(
            transport.written,
            [abs_mouse_frame(1, 8191, 24575), abs_mouse_frame(0, 8191, 24575)],
        )

    async def test_repeated_cancellation_cannot_cancel_queued_release_cleanup(self):
        from concurrent.futures import Future
        from dsh_physical import hid as dsh_hid
        from dsh_physical.hid import abs_mouse_frame

        transport = FakeHidTransport(fail_writes=(1,))
        ctrl = self._controller(transport)
        queued_cleanup = Future()
        cleanup_calls = []
        submissions = []

        def submit(func, *args, **kwargs):
            submissions.append((func, args, kwargs))
            if len(submissions) == 1:
                result = Future()
                result.set_result(func(*args, **kwargs))
                return result
            if len(submissions) == 2:
                result = Future()
                try:
                    result.set_result(func(*args, **kwargs))
                except BaseException as error:
                    result.set_exception(error)
                return result
            cleanup_calls.append(func)
            return queued_cleanup

        with patch.object(dsh_hid, "get_pool", return_value=SimpleNamespace(submit=submit)):
            operation = asyncio.create_task(ctrl.click(0.25, 0.75))
            for _ in range(100):
                if cleanup_calls:
                    break
                await asyncio.sleep(0)
            self.assertEqual(len(cleanup_calls), 1)
            operation.cancel("first cancellation")
            await asyncio.sleep(0)
            operation.cancel("second cancellation")
            await asyncio.sleep(0)
            self.assertFalse(operation.done())
            self.assertFalse(queued_cleanup.cancelled())
            cleanup_calls[0]()
            queued_cleanup.set_result(None)
            with self.assertRaises(asyncio.CancelledError) as raised:
                await operation
            self.assertIsInstance(raised.exception.__cause__, OSError)
        self.assertEqual(
            transport.written,
            [abs_mouse_frame(1, 8191, 24575), abs_mouse_frame(0, 8191, 24575)],
        )

    async def test_cancellation_during_settle_releases_without_waiting_for_interval(self):
        from dsh_physical.hid import HidConfig, HidController, abs_mouse_frame

        transport = FakeHidTransport()
        ctrl = HidController(HidConfig(key_interval_ms=10_000), transport=transport)
        operation = asyncio.create_task(ctrl.click(0.25, 0.75))
        for _ in range(100):
            if transport.written:
                break
            await asyncio.sleep(0)
        self.assertEqual(transport.written, [abs_mouse_frame(1, 8191, 24575)])
        operation.cancel()
        with self.assertRaises(asyncio.CancelledError):
            await asyncio.wait_for(operation, 1)
        self.assertEqual(
            transport.written,
            [abs_mouse_frame(1, 8191, 24575), abs_mouse_frame(0, 8191, 24575)],
        )

    async def test_closed_controller_refuses_an_unstarted_click(self):
        from dsh_physical.errors import PhysicalError

        transport = FakeHidTransport()
        ctrl = self._controller(transport)
        await ctrl.close()
        with self.assertRaises(PhysicalError):
            await ctrl.click(0.25, 0.75)
        self.assertEqual(transport.written, [])

    async def test_close_waits_for_inflight_write_before_closing_transport(self):
        transport = FakeHidTransport(block_write=1)
        ctrl = self._controller(transport)
        operation = asyncio.create_task(ctrl.click(0.25, 0.75))
        # Closing before the worker starts is a distinct, rejected operation.
        # Establish an in-flight write before testing lock ordering.
        self.assertTrue(await asyncio.to_thread(transport.write_entered.wait, 2))
        closing = asyncio.create_task(ctrl.close())
        try:
            await asyncio.sleep(0.05)
            self.assertFalse(closing.done())
            self.assertTrue(transport.describe()["open"])
        finally:
            transport.write_proceed.set()
            await operation
            result = await closing
        self.assertFalse(result["transport"]["open"])
        self.assertEqual(len(transport.written), 2)

    async def test_double_click_sends_four_frames_and_invalid_count_sends_none(self):
        from dsh_physical.hid import abs_mouse_frame

        transport = FakeHidTransport()
        ctrl = self._controller(transport)
        down = abs_mouse_frame(1, 8191, 24575)
        release = abs_mouse_frame(0, 8191, 24575)
        result = await ctrl.click(0.25, 0.75, click_count=2)
        self.assertEqual(result["click_count"], 2)
        self.assertEqual(result["frames_sent"], 4)
        self.assertEqual(transport.written, [down, release, down, release])

        transport.written.clear()
        result = await ctrl.click(0.25, 0.75, click_count=2, dry_run=True)
        self.assertEqual(result["click_count"], 2)
        self.assertEqual(result["frames_sent"], 0)
        self.assertEqual(transport.written, [])

        for value in (0, 3, -1, 1.5, "2", True, None):
            with self.subTest(value=value):
                with self.assertRaises(PhysicalError) as raised:
                    await ctrl.click(0.25, 0.75, click_count=value)
                self.assertEqual(raised.exception.kind.value, "invalid_args")
        self.assertEqual(transport.written, [])

    async def test_double_click_partial_failure_releases_and_never_starts_second_click(self):
        from dsh_physical.hid import abs_mouse_frame

        transport = FakeHidTransport(fail_writes=(3,))
        ctrl = self._controller(transport)
        down = abs_mouse_frame(1, 8191, 24575)
        release = abs_mouse_frame(0, 8191, 24575)
        with self.assertRaises(OSError):
            await ctrl.click(0.25, 0.75, click_count=2)
        self.assertEqual(transport.written, [down, release, down, release])
        self.assertEqual(transport.write_attempts, 4)
        self.assertEqual(ctrl._frames_sent, 3)

    async def test_success_and_dry_run_keep_exact_frame_sequences(self):
        from dsh_physical.hid import abs_mouse_frame

        transport = FakeHidTransport()
        ctrl = self._controller(transport)
        result = await ctrl.click(0.25, 0.75)
        self.assertEqual(result["frames_sent"], 2)
        self.assertEqual(
            transport.written,
            [abs_mouse_frame(1, 8191, 24575), abs_mouse_frame(0, 8191, 24575)],
        )
        transport.written.clear()
        result = await ctrl.click(0.25, 0.75, dry_run=True)
        self.assertEqual(result["frames_sent"], 0)
        self.assertEqual(transport.written, [])


class TestWindowsDragSafety(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.patches = ExitStack()
        self.addCleanup(self.patches.close)
        self.patches.enter_context(patch.object(dsh_input, "_io_lock", asyncio.Lock()))
        self.patches.enter_context(patch.object(dsh_input, "sys", SimpleNamespace(platform="win32")))
        self.fake = FakeInput(None)
        self.patches.enter_context(patch.object(dsh_input, "_get_pyautogui", return_value=self.fake))
        self.release = self.patches.enter_context(patch.object(
            dsh_input, "_release_left_button", side_effect=lambda: self.fake._call("release"), create=True,
        ))
        self.held = self.patches.enter_context(patch.object(dsh_input, "_left_button_down", return_value=False, create=True))
        self.ctrl = dsh_input.InputController(ActionConfig(pause_after_action_ms=0))
        self.ctrl._screen_size = (1000, 1000)
        self.ctrl.get_screen_size = AsyncMock(return_value=(1000, 1000))
        self.screen = SimpleNamespace(
            capture=AsyncMock(return_value=(None, {})),
            wait_stable=AsyncMock(return_value={}),
        )
        self.params = {"start": {"x": 0.4, "y": 0.6}, "end": {"x": 0.5, "y": 0.5}}

    async def invoke(self, atomic=False):
        if atomic:
            return await run_atomic_action(self.screen, self.ctrl, "drag_mouse", self.params)
        return await self.ctrl.drag(**self.params)

    def reset_calls(self):
        self.fake.calls.clear()
        self.release.reset_mock()
        self.screen.capture.reset_mock()
        self.screen.wait_stable.reset_mock()

    async def test_success_uses_one_release_without_pointer_repositioning(self):
        for atomic in (False, True):
            with self.subTest(atomic=atomic):
                self.reset_calls()
                response = await safe_call(self.invoke)(atomic)
                self.assertEqual(response["status"], "success")
                self.assertEqual(self.fake.calls, ["moveTo", "failSafeCheck", "mouseDown", "moveTo", "release"])
                self.release.assert_called_once_with()
                self.assertEqual(self.fake.safety_changes, [])

    async def test_failures_after_press_attempt_release_once(self):
        for atomic in (False, True):
            for failure, occurrence, prefix in [
                ("mouseDown", 1, ["moveTo", "failSafeCheck", "mouseDown"]),
                ("moveTo", 2, ["moveTo", "failSafeCheck", "mouseDown", "moveTo"]),
            ]:
                with self.subTest(atomic=atomic, failure=failure):
                    self.reset_calls()
                    self.fake.failure, self.fake.occurrence = failure, occurrence
                    response = await safe_call(self.invoke)(atomic)
                    self.assertEqual(response["status"], "failure")
                    self.assertIn("FailSafeException", response["error"]["detail"])
                    self.assertNotIn("delivery", response["error"])
                    self.assertEqual(self.fake.calls, prefix + ["release"])
                    self.assertEqual(self.fake.safety_changes, [])
                    self.release.assert_called_once_with()
                    self.screen.wait_stable.assert_not_awaited()

    async def test_failure_before_press_does_not_release_unowned_button(self):
        for atomic in (False, True):
            for failure, expected in [
                ("moveTo", ["moveTo"]),
                ("failSafeCheck", ["moveTo", "failSafeCheck"]),
            ]:
                with self.subTest(atomic=atomic, failure=failure):
                    self.reset_calls()
                    self.fake.failure = failure
                    response = await safe_call(self.invoke)(atomic)
                    self.assertEqual(response["status"], "failure")
                    self.assertEqual(self.fake.calls, expected)
                    self.release.assert_not_called()

    async def test_existing_button_hold_is_not_taken_over(self):
        for atomic in (False, True):
            for states, expected in [
                ([True], []),
                ([False, True], ["moveTo", "failSafeCheck"]),
            ]:
                with self.subTest(atomic=atomic, states=states):
                    self.reset_calls()
                    self.held.side_effect = iter(states)
                    response = await safe_call(self.invoke)(atomic)
                    self.assertEqual(response["status"], "failure")
                    self.assertEqual(response["error"]["kind"], "invalid_state")
                    self.assertEqual(self.fake.calls, expected)
                    self.release.assert_not_called()

    async def test_button_state_probe_failure_does_not_press_or_release(self):
        for states, expected in [
            ([RuntimeError("state unavailable")], []),
            ([False, RuntimeError("state unavailable")], ["moveTo", "failSafeCheck"]),
        ]:
            with self.subTest(expected=expected):
                self.reset_calls()
                self.held.side_effect = iter(states)
                response = await safe_call(self.invoke)()
                self.assertEqual(response["status"], "failure")
                self.assertEqual(self.fake.calls, expected)
                self.release.assert_not_called()

    async def test_release_failure_is_not_retried_or_reported_as_success(self):
        for atomic in (False, True):
            with self.subTest(atomic=atomic):
                self.reset_calls()
                self.release.side_effect = OSError("release failed")
                response = await safe_call(self.invoke)(atomic)
                self.assertEqual(response["status"], "failure")
                self.release.assert_called_once_with()
                self.assertNotIn("mouseUp", self.fake.calls)
                self.assertNotIn("delivery", response["error"])
                self.screen.wait_stable.assert_not_awaited()

    async def test_primary_and_cleanup_failures_are_both_reported(self):
        self.fake.failure, self.fake.occurrence = "moveTo", 2
        self.release.side_effect = OSError("release failed")
        response = await safe_call(self.invoke)()
        self.assertEqual(response["status"], "failure")
        self.assertIn("FailSafeException", response["error"]["detail"])
        self.assertIn("OSError", response["error"]["detail"])
        self.assertNotIn("delivery", response["error"])
        self.release.assert_called_once_with()
        self.assertEqual(self.fake.safety_changes, [])

    async def test_dry_run_never_queries_or_releases_buttons(self):
        await self.ctrl.drag(**self.params, dry_run=True)
        self.held.assert_not_called()
        self.release.assert_not_called()
        self.assertEqual(self.fake.calls, [])

    async def test_cancellation_during_press_preserves_release_failure(self):
        import threading

        for atomic in (False, True):
            for release_fails in (False, True):
                with self.subTest(atomic=atomic, release_fails=release_fails):
                    self.reset_calls()
                    entered, proceed = threading.Event(), threading.Event()
                    cleanup_error = OSError("release failed") if release_fails else None
                    self.release.side_effect = cleanup_error or (lambda: self.fake._call("release"))

                    def press(*args, **kwargs):
                        self.fake._call("mouseDown")
                        entered.set()
                        if not proceed.wait(3):
                            raise RuntimeError("test barrier timed out")

                    self.fake.mouseDown = press
                    operation = asyncio.create_task(self.invoke(atomic))
                    try:
                        self.assertTrue(await asyncio.to_thread(entered.wait, 2))
                        operation.cancel()
                        await asyncio.sleep(0)
                        operation.cancel()
                        await asyncio.sleep(0)
                        self.assertFalse(operation.done())
                    finally:
                        proceed.set()
                        with self.assertRaises(asyncio.CancelledError) as raised:
                            await operation
                    self.assertIs(raised.exception.__cause__, cleanup_error)
                    self.release.assert_called_once_with()
                    self.assertEqual(self.fake.calls.count("mouseDown"), 1)
                    self.assertEqual(self.fake.calls.count("moveTo"), 1)
                    self.assertNotIn("mouseUp", self.fake.calls)
                    self.assertEqual(self.fake.safety_changes, [])
                    self.screen.wait_stable.assert_not_awaited()

    async def test_cancellation_during_cleanup_keeps_lock_until_release_finishes(self):
        import threading

        for atomic in (False, True):
            for release_fails in (False, True):
                with self.subTest(atomic=atomic, release_fails=release_fails):
                    self.reset_calls()
                    entered, proceed = threading.Event(), threading.Event()
                    cleanup_error = OSError("release failed") if release_fails else None
                    cancellations = []

                    def release():
                        self.fake._call("release")
                        entered.set()
                        if not proceed.wait(3):
                            raise RuntimeError("test barrier timed out")
                        if cleanup_error is not None:
                            raise cleanup_error

                    async def invoke():
                        try:
                            return await self.invoke(atomic)
                        except asyncio.CancelledError as error:
                            cancellations.append(error)
                            raise

                    self.release.side_effect = release
                    operation = asyncio.create_task(invoke())
                    following = None
                    try:
                        self.assertTrue(await asyncio.to_thread(entered.wait, 2))
                        operation.cancel()
                        await asyncio.sleep(0)
                        operation.cancel()
                        await asyncio.sleep(0)
                        following = asyncio.create_task(self.ctrl.click(0.3, 0.3))
                        await asyncio.sleep(0)
                        self.assertFalse(operation.done())
                        self.assertNotIn("click", self.fake.calls)
                    finally:
                        proceed.set()
                        await asyncio.gather(
                            operation, *([following] if following else []), return_exceptions=True,
                        )
                    self.assertTrue(operation.cancelled())
                    self.assertEqual(len(cancellations), 1)
                    self.assertIs(cancellations[0].__cause__, cleanup_error)
                    self.release.assert_called_once_with()
                    self.assertEqual(self.fake.calls.count("mouseDown"), 1)
                    self.assertEqual(self.fake.calls.count("moveTo"), 2)
                    self.assertLess(self.fake.calls.index("release"), self.fake.calls.index("click"))
                    self.assertNotIn("mouseUp", self.fake.calls)
                    self.assertEqual(self.fake.safety_changes, [])
                    self.screen.wait_stable.assert_not_awaited()

    async def test_cancellation_drains_worker_before_next_action(self):
        import threading

        for atomic in (False, True):
            for phase in (1, 2):
                with self.subTest(atomic=atomic, phase=phase):
                    self.reset_calls()
                    entered, proceed, finished = threading.Event(), threading.Event(), threading.Event()

                    def move(*args, **kwargs):
                        self.fake._call("moveTo")
                        if self.fake.calls.count("moveTo") == phase:
                            entered.set()
                            if not proceed.wait(3):
                                raise RuntimeError("test barrier timed out")
                            finished.set()

                    self.fake.moveTo = move
                    operation = asyncio.create_task(self.invoke(atomic))
                    following = None
                    try:
                        self.assertTrue(await asyncio.to_thread(entered.wait, 2))
                        operation.cancel()
                        await asyncio.sleep(0)
                        operation.cancel()
                        await asyncio.sleep(0)
                        following = asyncio.create_task(self.ctrl.click(0.3, 0.3))
                        await asyncio.sleep(0)
                        self.assertFalse(operation.done(), "cancellation cannot release the IO lock before the worker ends")
                        self.assertNotIn("click", self.fake.calls)
                    finally:
                        proceed.set()
                        await asyncio.gather(operation, *([following] if following else []), return_exceptions=True)
                    self.assertTrue(finished.is_set())
                    self.assertTrue(operation.cancelled())
                    self.assertEqual(self.release.call_count, int(phase == 2))
                    self.assertEqual(self.fake.calls.count("mouseDown"), int(phase == 2))
                    self.assertEqual(self.fake.calls.count("moveTo"), phase)
                    self.assertNotIn("mouseUp", self.fake.calls)
                    if phase == 2:
                        self.assertLess(self.fake.calls.index("release"), self.fake.calls.index("click"))
                    self.screen.wait_stable.assert_not_awaited()


@unittest.skipUnless(sys.platform == "win32", "Win32 event layout")
class TestNativeReleaseOnly(unittest.TestCase):
    def test_release_is_one_left_up_without_motion_or_down_flags(self):
        sender = Mock(return_value=1)
        with patch.object(dsh_input.ctypes.windll.user32, "SendInput", sender):
            dsh_input._release_left_button()
        sender.assert_called_once()
        count, pointer, size = sender.call_args.args
        event = pointer._obj
        self.assertEqual(count, 1)
        self.assertEqual(size, dsh_input.ctypes.sizeof(dsh_input._INPUT))
        self.assertEqual(event.type, 0)
        self.assertEqual(event.u.mi.dwFlags, 0x0004)
        self.assertEqual((event.u.mi.dx, event.u.mi.dy, event.u.mi.mouseData), (0, 0, 0))

    def test_failed_native_release_is_not_replayed(self):
        from dsh_physical.errors import PhysicalError

        sender = Mock(return_value=0)
        with patch.object(dsh_input.ctypes.windll.user32, "SendInput", sender):
            with self.assertRaises(PhysicalError) as raised:
                dsh_input._release_left_button()
        sender.assert_called_once()
        self.assertIsNone(raised.exception.delivery)

    def test_button_state_uses_current_high_bit_not_prior_press_bit(self):
        for state, expected in [(0, False), (1, False), (0x8000, True), (-32767, True)]:
            with self.subTest(state=state):
                with patch.object(dsh_input.ctypes.windll.user32, "GetAsyncKeyState", return_value=state) as probe:
                    self.assertEqual(dsh_input._left_button_down(), expected)
                probe.assert_called_once_with(0x01)


class TestMacRetinaInputDomain(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.ctrl = dsh_input.InputController(ActionConfig(pause_after_action_ms=0))
        self.ctrl._screen_size = (2000, 1000)
        self.ctrl.get_screen_size = AsyncMock(return_value=(2000, 1000))
        self.fake = Mock()
        self.fake.size.return_value = (2000, 1000)
        self.fake.MINIMUM_DURATION = 0.1
        self.fake.MINIMUM_SLEEP = 0.05
        self.fake.position.return_value = (100, 1700)
        self.fake.FAILSAFE = True
        self.fake.FailSafeException = FailSafeException
        self.interpolated_starts = []

        def consume_position_only_for_duration(_x, _y, duration=0.0, **_kwargs):
            if duration > self.fake.MINIMUM_DURATION:
                self.interpolated_starts.append(self.fake.position())

        self.fake.moveTo.side_effect = consume_position_only_for_duration

    async def _run_darwin(self, action, *, cursor=(100, 800), domain=None):
        if domain is None:
            domain = {"point_size": (1000.0, 500.0), "pixel_size": (2000, 1000)}
        with patch.object(dsh_input, "_get_pyautogui", return_value=self.fake), \
             patch.object(dsh_input, "sys", SimpleNamespace(platform="darwin")), \
             patch.object(dsh_input._dpi, "mac_pixel_to_point",
                          side_effect=lambda x, y, _size: (x // 2, y // 2)) as convert, \
             patch.object(dsh_input._dpi, "mac_display_domain", return_value=domain), \
             patch.object(dsh_input._dpi, "mac_cursor_point", create=True) as cursor_reader, \
             patch.object(dsh_input.time, "sleep"):
            if isinstance(cursor, list):
                cursor_reader.side_effect = cursor
            else:
                cursor_reader.return_value = cursor
            result = await action()
        return result, convert

    async def test_click_receipt_is_pixels_but_pyautogui_receives_points(self):
        result, convert = await self._run_darwin(lambda: self.ctrl.click(0.4, 0.6))
        self.assertEqual(result["pixel"], {"x": 800, "y": 600})
        self.fake.click.assert_called_once_with(400, 300, button="left", _pause=False)
        convert.assert_called_once_with(800, 600, (2000, 1000))

    async def test_move_receipt_is_pixels_but_pyautogui_receives_points(self):
        result, convert = await self._run_darwin(lambda: self.ctrl.move(0.4, 0.6))
        self.assertEqual(result["pixel"], {"x": 800, "y": 600})
        self.fake.moveTo.assert_called_once_with(400, 300, duration=0.0, _pause=False)
        convert.assert_called_once_with(800, 600, (2000, 1000))

    async def test_nonzero_move_interpolates_from_cursor_in_point_domain(self):
        result, convert = await self._run_darwin(
            lambda: self.ctrl.move(0.4, 0.6, duration_ms=200)
        )
        self.assertEqual(result["pixel"], {"x": 800, "y": 600})
        self.assertEqual(self.fake.moveTo.call_args_list, [
            call(175, 675, duration=0.0, _pause=False),
            call(250, 550, duration=0.0, _pause=False),
            call(325, 425, duration=0.0, _pause=False),
            call(400, 300, duration=0.0, _pause=False),
        ])
        self.assertEqual(self.interpolated_starts, [])
        convert.assert_called_once_with(800, 600, (2000, 1000))

    async def test_interpolated_move_stops_at_first_failsafe(self):
        self.fake.moveTo.side_effect = [None, FailSafeException("emergency stop"), None]
        with self.assertRaisesRegex(FailSafeException, "emergency stop"):
            await self._run_darwin(lambda: self.ctrl.move(0.4, 0.6, duration_ms=200))
        self.assertEqual(self.fake.moveTo.call_count, 2)
        self.assertTrue(self.fake.FAILSAFE)

    async def test_retina_fail_safe_corners_block_pointer_input(self):
        domain = {"point_size": (1000.0, 500.0), "pixel_size": (2000, 1000)}
        for corner in ((0, 0), (0, 499), (999, 0), (999, 499)):
            with self.subTest(corner=corner):
                self.fake.reset_mock()
                with self.assertRaisesRegex(FailSafeException, "fail-safe"):
                    await self._run_darwin(lambda: self.ctrl.click(0.4, 0.6), cursor=corner, domain=domain)
                self.fake.click.assert_not_called()

    async def test_retina_fail_safe_rechecks_during_interpolation(self):
        domain = {"point_size": (1000.0, 500.0), "pixel_size": (2000, 1000)}
        with patch.object(dsh_input, "_get_pyautogui", return_value=self.fake), \
             patch.object(dsh_input, "sys", SimpleNamespace(platform="darwin")), \
             patch.object(dsh_input._dpi, "mac_pixel_to_point", return_value=(400, 300)), \
             patch.object(dsh_input._dpi, "mac_display_domain", return_value=domain), \
             patch.object(dsh_input._dpi, "mac_cursor_point", side_effect=[(100, 200), (0, 0)]), \
             patch.object(dsh_input.time, "sleep"):
            with self.assertRaisesRegex(FailSafeException, "fail-safe"):
                await self.ctrl.move(0.4, 0.6, duration_ms=200)
        self.fake.moveTo.assert_not_called()

    async def test_retina_fail_safe_guards_keyboard_and_scroll(self):
        domain = {"point_size": (1000.0, 500.0), "pixel_size": (2000, 1000)}
        actions = (
            ("hotkey", lambda: self.ctrl.press_hotkey_core(["cmd", "c"])),
            ("type", lambda: self.ctrl.type_core("x")),
            ("scroll", lambda: self.ctrl.scroll_core("up", 1)),
        )
        for name, action in actions:
            with self.subTest(action=name):
                self.fake.reset_mock()
                with self.assertRaisesRegex(FailSafeException, "fail-safe"):
                    await self._run_darwin(action, cursor=(0, 0), domain=domain)
                self.fake.platformModule._keyDown.assert_not_called()
                self.fake.platformModule._keyUp.assert_not_called()
                self.fake.platformModule.Quartz.CGEventPost.assert_not_called()
                self.fake.typewrite.assert_not_called()
                self.fake.scroll.assert_not_called()

    async def test_disabled_fail_safe_does_not_read_cursor_or_domain(self):
        self.fake.FAILSAFE = False
        with patch.object(dsh_input, "_get_pyautogui", return_value=self.fake), \
             patch.object(dsh_input, "sys", SimpleNamespace(platform="darwin")), \
             patch.object(dsh_input._dpi, "mac_pixel_to_point", return_value=(400, 300)), \
             patch.object(dsh_input._dpi, "mac_display_domain", side_effect=AssertionError("unexpected domain read")), \
             patch.object(dsh_input._dpi, "mac_cursor_point", side_effect=AssertionError("unexpected cursor read")):
            await self.ctrl.click(0.4, 0.6)
        self.fake.click.assert_called_once_with(400, 300, button="left", _pause=False)

    async def test_cursor_read_failure_prevents_interpolated_input(self):
        with patch.object(dsh_input, "_get_pyautogui", return_value=self.fake), \
             patch.object(dsh_input, "sys", SimpleNamespace(platform="darwin")), \
             patch.object(dsh_input._dpi, "mac_pixel_to_point", return_value=(400, 300)), \
             patch.object(dsh_input._dpi, "mac_display_domain", return_value={
                 "point_size": (1000.0, 500.0), "pixel_size": (2000, 1000),
             }), \
             patch.object(dsh_input._dpi, "mac_cursor_point", side_effect=ValueError("stale display")):
            with self.assertRaisesRegex(ValueError, "stale display"):
                await self.ctrl.move(0.4, 0.6, duration_ms=200)
        self.fake.moveTo.assert_not_called()

    async def test_move_at_pyautogui_minimum_duration_stays_instant(self):
        await self._run_darwin(lambda: self.ctrl.move(0.4, 0.6, duration_ms=100))
        self.fake.moveTo.assert_called_once_with(400, 300, duration=0.0, _pause=False)

    async def test_dry_run_keeps_pixels_without_conversion_or_input(self):
        result, convert = await self._run_darwin(lambda: self.ctrl.click(0.4, 0.6, dry_run=True))
        self.assertEqual(result["pixel"], {"x": 800, "y": 600})
        convert.assert_not_called()
        self.fake.click.assert_not_called()

    async def test_conversion_failure_prevents_native_input(self):
        with patch.object(dsh_input, "_get_pyautogui", return_value=self.fake), \
             patch.object(dsh_input, "sys", SimpleNamespace(platform="darwin")), \
             patch.object(dsh_input._dpi, "mac_pixel_to_point", side_effect=ValueError("stale display")):
            with self.assertRaisesRegex(ValueError, "stale display"):
                await self.ctrl.click(0.4, 0.6)
        self.fake.click.assert_not_called()

    async def test_drag_converts_both_endpoints_and_keeps_pixel_receipt(self):
        result, convert = await self._run_darwin(
            lambda: self.ctrl.drag({"x": 0.4, "y": 0.6}, {"x": 0.8, "y": 0.2})
        )
        self.assertEqual(result["start_pixel"], {"x": 800, "y": 600})
        self.assertEqual(result["end_pixel"], {"x": 1600, "y": 200})
        self.fake.mouseDown.assert_called_once_with(400, 300, button="left")
        down_index = next(i for i, item in enumerate(self.fake.method_calls) if item[0] == "mouseDown")
        self.assertEqual(self.fake.method_calls[down_index - 1], call.moveTo(400, 300, duration=0.0, _pause=False))
        self.assertEqual(self.fake.moveTo.call_args_list, [
            call(250, 550, duration=0.0, _pause=False),
            call(400, 300, duration=0.0, _pause=False),
        ])
        self.assertEqual(self.fake.dragTo.call_args_list, [
            call(240, 660, duration=0.0, _pause=False, mouseDownUp=False),
            call(380, 520, duration=0.0, _pause=False, mouseDownUp=False),
            call(520, 380, duration=0.0, _pause=False, mouseDownUp=False),
            call(660, 240, duration=0.0, _pause=False, mouseDownUp=False),
            call(800, 100, duration=0.0, _pause=False, mouseDownUp=False),
        ])
        self.assertTrue(all(item.kwargs["duration"] == 0.0 for item in self.fake.dragTo.call_args_list))
        self.assertEqual(self.fake.method_calls[0][0], "moveTo")
        self.assertEqual(self.fake.method_calls[down_index + 1][0], "dragTo")
        self.assertEqual(self.fake.method_calls[-1][0], "mouseUp")
        self.fake.mouseUp.assert_called_once_with(800, 100, button="left")
        self.assertEqual(convert.call_count, 2)

    async def test_zero_duration_drag_still_uses_drag_event(self):
        self.ctrl = dsh_input.InputController(ActionConfig(
            pause_after_action_ms=0, mouse_move_duration_ms=0,
        ))
        self.ctrl._screen_size = (2000, 1000)
        self.ctrl.get_screen_size = AsyncMock(return_value=(2000, 1000))
        await self._run_darwin(
            lambda: self.ctrl.drag({"x": 0.4, "y": 0.6}, {"x": 0.8, "y": 0.2})
        )
        self.fake.moveTo.assert_called_once_with(400, 300, duration=0.0, _pause=False)
        self.fake.dragTo.assert_called_once_with(
            800, 100, duration=0.0, _pause=False, mouseDownUp=False,
        )
        self.fake.mouseDown.assert_called_once_with(400, 300, button="left")
        self.fake.mouseUp.assert_called_once_with(800, 100, button="left")

    async def test_drag_rechecks_fail_safe_before_press(self):
        self.ctrl = dsh_input.InputController(ActionConfig(
            pause_after_action_ms=0, mouse_move_duration_ms=0,
        ))
        self.ctrl._screen_size = (2000, 1000)
        self.ctrl.get_screen_size = AsyncMock(return_value=(2000, 1000))
        with self.assertRaisesRegex(FailSafeException, "fail-safe"):
            await self._run_darwin(
                lambda: self.ctrl.drag({"x": 0.4, "y": 0.6}, {"x": 0.8, "y": 0.2}),
                cursor=[(100, 800), (0, 0)],
            )
        self.fake.moveTo.assert_called_once_with(400, 300, duration=0.0, _pause=False)
        self.fake.mouseDown.assert_not_called()
        self.fake.dragTo.assert_not_called()
        self.fake.mouseUp.assert_not_called()

    async def test_drag_failsafe_stops_further_drag_events(self):
        self.fake.dragTo.side_effect = [None, FailSafeException("emergency stop")]
        with self.assertRaisesRegex(FailSafeException, "emergency stop"):
            await self._run_darwin(
                lambda: self.ctrl.drag({"x": 0.4, "y": 0.6}, {"x": 0.8, "y": 0.2})
            )
        self.assertEqual(self.fake.dragTo.call_count, 2)
        self.fake.mouseUp.assert_not_called()
        self.fake.platformModule._mouseUp.assert_called_once_with(240, 660, "left")
        self.assertTrue(self.fake.FAILSAFE)

    async def test_drag_cleanup_handles_partial_mouse_down(self):
        self.fake.mouseDown.side_effect = RuntimeError("press arrived before failure")
        with self.assertRaisesRegex(RuntimeError, "press arrived"):
            await self._run_darwin(
                lambda: self.ctrl.drag({"x": 0.4, "y": 0.6}, {"x": 0.8, "y": 0.2})
            )
        self.fake.mouseUp.assert_not_called()
        self.fake.platformModule._mouseUp.assert_called_once_with(400, 300, "left")

    async def test_drag_cleanup_does_not_release_before_press_attempt(self):
        self.fake.moveTo.side_effect = RuntimeError("pre-move failed")
        with self.assertRaisesRegex(RuntimeError, "pre-move failed"):
            await self._run_darwin(
                lambda: self.ctrl.drag({"x": 0.4, "y": 0.6}, {"x": 0.8, "y": 0.2})
            )
        self.fake.mouseDown.assert_not_called()
        self.fake.mouseUp.assert_not_called()
        self.fake.platformModule._mouseUp.assert_not_called()

    async def test_drag_cleanup_reports_original_and_release_failures(self):
        from dsh_physical.errors import PhysicalError

        self.fake.dragTo.side_effect = FailSafeException("emergency stop")
        self.fake.platformModule._mouseUp.side_effect = OSError("release failed")
        with self.assertRaises(PhysicalError) as raised:
            await self._run_darwin(
                lambda: self.ctrl.drag({"x": 0.4, "y": 0.6}, {"x": 0.8, "y": 0.2})
            )
        message = str(raised.exception)
        self.assertIn("FailSafeException: emergency stop", message)
        self.assertIn("OSError: release failed", message)
        self.assertIsNone(raised.exception.delivery)


def _installed_mac_backend():
    try:
        package_spec = importlib.util.find_spec("pyautogui")
    except ModuleNotFoundError:
        raise unittest.SkipTest("pyautogui is not installed")
    if package_spec is None or package_spec.origin is None:
        raise unittest.SkipTest("pyautogui is not installed")
    source = Path(package_spec.origin).with_name("_pyautogui_osx.py")
    if not source.is_file():
        raise unittest.SkipTest("installed PyAutoGUI has no macOS backend")

    events = []
    quartz = ModuleType("Quartz")
    quartz.kCGHIDEventTap = 0
    quartz.kCGEventMouseMoved = 1
    quartz.kCGEventLeftMouseDown = 2
    quartz.kCGEventLeftMouseDragged = 3
    quartz.kCGEventLeftMouseUp = 4
    quartz.kCGMouseButtonLeft = 1
    quartz.kCGScrollEventUnitLine = 0
    quartz.CGEventCreateScrollWheelEvent = (
        lambda _source, _unit, wheel_count, *movements: (wheel_count, movements)
    )
    quartz.CGEventCreateKeyboardEvent = lambda _source, code, down: (code, down)
    quartz.CGEventCreateMouseEvent = lambda _source, event, position, button: (event, position, button)
    quartz.CGEventPost = lambda _tap, event: events.append(event)
    appkit = ModuleType("AppKit")
    pa = ModuleType("pyautogui")
    pa.KEY_NAMES = ["command", "cmd", "win", "c", "ctrl", "shift"]
    pa.LEFT, pa.MIDDLE, pa.RIGHT = "left", "middle", "right"
    pa.isShiftCharacter = lambda key: key.isupper()
    pa.DARWIN_CATCH_UP_TIME = 0
    pa.MINIMUM_DURATION = 0.1
    pa.MINIMUM_SLEEP = 0.05
    pa.position = Mock(return_value=(100, 800))
    pa.size = lambda: (2000, 1000)
    pa.failSafeCheck = lambda: None
    pa.FAILSAFE = False

    spec = importlib.util.spec_from_file_location("_dsh_test_pyautogui_osx", source)
    assert spec is not None and spec.loader is not None
    backend = importlib.util.module_from_spec(spec)
    with patch.dict(sys.modules, {"Quartz": quartz, "AppKit": appkit, "pyautogui": pa}), \
         patch.object(sys, "platform", "darwin"):
        spec.loader.exec_module(backend)

    def hotkey(*keys):
        for key in keys:
            backend._keyDown(key)
        for key in reversed(keys):
            backend._keyUp(key)

    def press(keys, presses=1, interval=0.0, _pause=True):
        if isinstance(keys, str):
            keys = [keys]
        for _ in range(presses):
            for key in keys:
                pa.failSafeCheck()
                backend._keyDown(key)
                backend._keyUp(key)

    def typewrite(message, interval=0.0, _pause=True):
        for char in message:
            press(char, _pause=False)
            pa.failSafeCheck()

    def move_to(x, y, duration=0.0, _pause=False):
        backend._moveTo(x, y)

    def drag_to(x, y, duration=0.0, _pause=False, button="left", mouseDownUp=True):
        assert mouseDownUp is False
        backend._dragTo(x, y, button)

    def mouse_down(x=None, y=None, button="left", _pause=False):
        backend._mouseDown(x, y, button)

    def mouse_up(x=None, y=None, button="left", _pause=False):
        backend._mouseUp(x, y, button)

    def hscroll(clicks, x=None, y=None, _pause=False):
        if x is None:
            x, y = pa.position()
        backend._hscroll(clicks, x, y)

    def scroll(clicks, x=None, y=None, _pause=False):
        if x is None:
            x, y = pa.position()
        backend._scroll(clicks, x, y)

    pa.hotkey = Mock(wraps=hotkey)
    pa.press = Mock(wraps=press)
    pa.typewrite = Mock(wraps=typewrite)
    pa.hscroll = Mock(wraps=hscroll)
    pa.scroll = Mock(wraps=scroll)
    pa.moveTo = move_to
    pa.dragTo = drag_to
    pa.mouseDown = mouse_down
    pa.mouseUp = mouse_up
    pa.platformModule = backend
    pa.LEFT = "left"
    return pa, events


def _unicode_capable_mac_backend():
    pa, events = _installed_mac_backend()
    quartz = pa.platformModule.Quartz

    def create_keyboard_event(_source, code, down):
        return {"code": code, "down": down, "flags": 0, "unicode": None}

    def set_unicode(event, length, units):
        if not isinstance(units, array.array) or units.typecode != "h":
            raise ValueError("Expecting a signed-short UniChar array, got another representation")
        if units.itemsize != 2 or len(units) != length:
            raise ValueError("UniChar array length does not match stringLength")
        event["unicode"] = (length, tuple(unit & 0xFFFF for unit in units))

    quartz.CGEventCreateKeyboardEvent = create_keyboard_event
    quartz.CGEventKeyboardSetUnicodeString = Mock(side_effect=set_unicode)
    quartz.CGEventSetFlags = Mock(side_effect=lambda event, flags: event.update(flags=flags))
    quartz.kCGEventFlagMaskShift = 1 << 17
    quartz.kCGEventFlagMaskControl = 1 << 18
    quartz.kCGEventFlagMaskAlternate = 1 << 19
    quartz.kCGEventFlagMaskCommand = 1 << 20
    quartz.CGEventPost = Mock(side_effect=lambda _tap, event: events.append(event))
    pa.keyDown = Mock(wraps=pa.platformModule._keyDown)
    pa.keyUp = Mock(wraps=pa.platformModule._keyUp)
    return pa, events, quartz


def _mac_keyboard_event(down, units=None, code=0, flags=0):
    return {"code": code, "down": down, "flags": flags, "unicode": units}


def _darwin_input_module():
    spec = importlib.util.spec_from_file_location(
        "dsh_physical._input_darwin_test", dsh_input.__file__,
    )
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    with patch.object(sys, "platform", "darwin"):
        spec.loader.exec_module(module)
    return module


class TestLinuxDragCleanup(unittest.IsolatedAsyncioTestCase):
    async def test_held_move_failure_releases_at_last_successful_position(self):
        ctrl = dsh_input.InputController(ActionConfig(
            pause_after_action_ms=0, mouse_move_duration_ms=0,
        ))
        ctrl._screen_size = (2000, 1000)
        ctrl.get_screen_size = AsyncMock(return_value=(2000, 1000))
        fake = Mock()
        fake.moveTo.side_effect = [None, RuntimeError("held move failed")]
        with patch.object(dsh_input, "_get_pyautogui", return_value=fake), \
             patch.object(dsh_input, "sys", SimpleNamespace(platform="linux")):
            with self.assertRaisesRegex(RuntimeError, "held move failed"):
                await ctrl.drag({"x": 0.4, "y": 0.6}, {"x": 0.8, "y": 0.2})
        fake.mouseDown.assert_called_once_with(800, 600, button="left")
        fake.mouseUp.assert_not_called()
        fake.platformModule._mouseUp.assert_called_once_with(800, 600, "left")


class TestMacNativeDrag(unittest.IsolatedAsyncioTestCase):
    async def test_held_movement_emits_left_drag_events(self):
        pa, events = _installed_mac_backend()
        module = _darwin_input_module()
        ctrl = module.InputController(ActionConfig(pause_after_action_ms=0))
        ctrl._screen_size = (2000, 1000)
        ctrl.get_screen_size = AsyncMock(return_value=(2000, 1000))
        with patch.object(module, "_get_pyautogui", return_value=pa), \
             patch.object(module, "sys", SimpleNamespace(platform="darwin")), \
             patch.object(module._dpi, "mac_pixel_to_point",
                          side_effect=lambda x, y, _size: (x // 2, y // 2)), \
             patch.object(module._dpi, "mac_display_domain", return_value={
                 "point_size": (1000.0, 500.0), "pixel_size": (2000, 1000),
             }), \
             patch.object(module._dpi, "mac_cursor_point", return_value=(100, 800), create=True), \
             patch.object(module.time, "sleep"):
            result = await ctrl.drag({"x": 0.4, "y": 0.6}, {"x": 0.8, "y": 0.2})
        self.assertEqual(result["start_pixel"], {"x": 800, "y": 600})
        self.assertEqual(result["end_pixel"], {"x": 1600, "y": 200})
        self.assertEqual(events, [
            (1, (250, 550), 0),
            (1, (400, 300), 0),
            (2, (400, 300), 1),
            (3, (240, 660), 1),
            (3, (380, 520), 1),
            (3, (520, 380), 1),
            (3, (660, 240), 1),
            (3, (800, 100), 1),
            (4, (800, 100), 1),
        ])

    async def test_native_cleanup_releases_even_when_public_mouse_up_is_blocked(self):
        pa, events = _installed_mac_backend()
        module = _darwin_input_module()
        ctrl = module.InputController(ActionConfig(pause_after_action_ms=0))
        ctrl._screen_size = (2000, 1000)
        ctrl.get_screen_size = AsyncMock(return_value=(2000, 1000))
        pa.mouseUp = Mock(side_effect=FailSafeException("public release blocked"))
        with patch.object(module, "_get_pyautogui", return_value=pa), \
             patch.object(module, "sys", SimpleNamespace(platform="darwin")), \
             patch.object(module._dpi, "mac_pixel_to_point",
                          side_effect=lambda x, y, _size: (x // 2, y // 2)), \
             patch.object(module._dpi, "mac_display_domain", return_value={
                 "point_size": (1000.0, 500.0), "pixel_size": (2000, 1000),
             }), \
             patch.object(module._dpi, "mac_cursor_point", return_value=(100, 800)), \
             patch.object(module.time, "sleep"):
            with self.assertRaisesRegex(FailSafeException, "public release blocked"):
                await ctrl.drag({"x": 0.4, "y": 0.6}, {"x": 0.8, "y": 0.2})
        pa.mouseUp.assert_called_once_with(800, 100, button="left")
        self.assertEqual(events[-1], (4, (800, 100), 1))
        self.assertEqual(sum(event[0] == 4 for event in events), 1)


class TestMacVerticalScroll(unittest.IsolatedAsyncioTestCase):
    async def test_native_vertical_scroll_preserves_direction_without_mouse_move(self):
        for direction, amount, expected in (
            ("up", 1, [(1, (1,))]),
            ("down", 1, [(1, (-1,))]),
            ("up", 11, [(1, (10,)), (1, (1,))]),
            ("down", 11, [(1, (-10,)), (1, (-1,))]),
            ("down", 10, [(1, (-10,))]),
        ):
            with self.subTest(direction=direction, amount=amount):
                pa, events = _installed_mac_backend()
                module = _darwin_input_module()
                ctrl = module.InputController(ActionConfig(pause_after_action_ms=0))
                ctrl.get_screen_size = AsyncMock(return_value=(2000, 1000))
                with patch.object(module, "_get_pyautogui", return_value=pa), \
                     patch.object(module, "sys", SimpleNamespace(platform="darwin")):
                    await ctrl.scroll_core(direction, amount)
                self.assertEqual(events, expected)
                pa.position.assert_not_called()
                pa.scroll.assert_not_called()

    async def test_native_post_failure_stops_without_retry(self):
        pa, _events = _installed_mac_backend()
        quartz = pa.platformModule.Quartz
        quartz.CGEventCreateScrollWheelEvent = Mock(
            wraps=quartz.CGEventCreateScrollWheelEvent,
        )
        quartz.CGEventPost = Mock(side_effect=OSError("scroll post failed"))
        module = _darwin_input_module()
        ctrl = module.InputController(ActionConfig(pause_after_action_ms=0))
        ctrl.get_screen_size = AsyncMock(return_value=(2000, 1000))
        with patch.object(module, "_get_pyautogui", return_value=pa), \
             patch.object(module, "sys", SimpleNamespace(platform="darwin")):
            with self.assertRaisesRegex(OSError, "scroll post failed"):
                await ctrl.scroll_core("down", 11)
        self.assertEqual(quartz.CGEventPost.call_count, 1)
        self.assertEqual(quartz.CGEventCreateScrollWheelEvent.call_count, 1)

    async def test_non_mac_vertical_scroll_keeps_public_api_contract(self):
        fake = Mock()
        ctrl = dsh_input.InputController(ActionConfig(pause_after_action_ms=0))
        with patch.object(dsh_input, "_get_pyautogui", return_value=fake), \
             patch.object(dsh_input, "sys", SimpleNamespace(platform="linux")):
            await ctrl.scroll_core("down", 3)
        fake.scroll.assert_called_once_with(-3)
        fake.platformModule._scroll.assert_not_called()

    async def test_dry_run_emits_no_scroll_events(self):
        pa, events = _installed_mac_backend()
        module = _darwin_input_module()
        ctrl = module.InputController(ActionConfig(pause_after_action_ms=0))
        with patch.object(module, "_get_pyautogui", return_value=pa), \
             patch.object(module, "sys", SimpleNamespace(platform="darwin")):
            result = await ctrl.scroll_core("down", 11, dry_run=True)
        self.assertEqual(result, {"scrolled": 11})
        self.assertEqual(events, [])

    async def test_fail_safe_blocks_vertical_scroll_before_any_event(self):
        pa, events = _installed_mac_backend()
        pa.FAILSAFE = True
        pa.FailSafeException = FailSafeException
        module = _darwin_input_module()
        ctrl = module.InputController(ActionConfig(pause_after_action_ms=0))
        ctrl.get_screen_size = AsyncMock(return_value=(2000, 1000))
        with patch.object(module, "_get_pyautogui", return_value=pa), \
             patch.object(module, "sys", SimpleNamespace(platform="darwin")), \
             patch.object(module._dpi, "mac_display_domain", return_value={
                 "point_size": (1000.0, 500.0), "pixel_size": (2000, 1000),
             }), \
             patch.object(module._dpi, "mac_cursor_point", return_value=(0, 0), create=True):
            with self.assertRaisesRegex(FailSafeException, "fail-safe"):
                await ctrl.scroll_core("down", 11)
        self.assertEqual(events, [])
        self.assertTrue(pa.FAILSAFE)


class TestMacHorizontalScroll(unittest.IsolatedAsyncioTestCase):
    async def test_native_left_scroll_uses_signed_remainder_without_mouse_move(self):
        pa, events = _installed_mac_backend()
        module = _darwin_input_module()
        ctrl = module.InputController(ActionConfig(pause_after_action_ms=0))
        ctrl.get_screen_size = AsyncMock(return_value=(2000, 1000))
        with patch.object(module, "_get_pyautogui", return_value=pa), \
             patch.object(module, "sys", SimpleNamespace(platform="darwin")):
            result = await ctrl.scroll_core("left", 1)
        self.assertEqual(result, {"scrolled": 1})
        self.assertEqual(events, [(2, (0, -1))])
        pa.position.assert_not_called()

    async def test_native_scroll_chunks_full_lines_and_signed_remainder(self):
        for direction, amount, expected in (
            ("left", 11, [(2, (0, -10)), (2, (0, -1))]),
            ("right", 11, [(2, (0, 10)), (2, (0, 1))]),
            ("left", 10, [(2, (0, -10))]),
        ):
            with self.subTest(direction=direction, amount=amount):
                pa, events = _installed_mac_backend()
                module = _darwin_input_module()
                ctrl = module.InputController(ActionConfig(pause_after_action_ms=0))
                ctrl.get_screen_size = AsyncMock(return_value=(2000, 1000))
                with patch.object(module, "_get_pyautogui", return_value=pa), \
                     patch.object(module, "sys", SimpleNamespace(platform="darwin")):
                    await ctrl.scroll_core(direction, amount)
                self.assertEqual(events, expected)

    async def test_native_post_failure_stops_without_retry(self):
        pa, _events = _installed_mac_backend()
        quartz = pa.platformModule.Quartz
        quartz.CGEventCreateScrollWheelEvent = Mock(
            wraps=quartz.CGEventCreateScrollWheelEvent,
        )
        quartz.CGEventPost = Mock(side_effect=[None, OSError("scroll post failed")])
        pa.hscroll = Mock(wraps=pa.hscroll)
        module = _darwin_input_module()
        ctrl = module.InputController(ActionConfig(pause_after_action_ms=0))
        ctrl.get_screen_size = AsyncMock(return_value=(2000, 1000))
        with patch.object(module, "_get_pyautogui", return_value=pa), \
             patch.object(module, "sys", SimpleNamespace(platform="darwin")):
            with self.assertRaisesRegex(OSError, "scroll post failed"):
                await ctrl.scroll_core("left", 11)
        self.assertEqual(quartz.CGEventPost.call_count, 2)
        self.assertEqual(quartz.CGEventCreateScrollWheelEvent.call_count, 2)
        pa.hscroll.assert_not_called()

    async def test_non_mac_horizontal_scroll_keeps_public_api_contract(self):
        fake = Mock()
        ctrl = dsh_input.InputController(ActionConfig(pause_after_action_ms=0))
        with patch.object(dsh_input, "_get_pyautogui", return_value=fake), \
             patch.object(dsh_input, "sys", SimpleNamespace(platform="linux")):
            await ctrl.scroll_core("left", 3)
        fake.hscroll.assert_called_once_with(-3)
        fake.platformModule._hscroll.assert_not_called()

    async def test_dry_run_emits_no_scroll_events(self):
        pa, events = _installed_mac_backend()
        module = _darwin_input_module()
        ctrl = module.InputController(ActionConfig(pause_after_action_ms=0))
        with patch.object(module, "_get_pyautogui", return_value=pa), \
             patch.object(module, "sys", SimpleNamespace(platform="darwin")):
            result = await ctrl.scroll_core("left", 11, dry_run=True)
        self.assertEqual(result, {"scrolled": 11})
        self.assertEqual(events, [])

    async def test_fail_safe_blocks_horizontal_scroll_before_any_event(self):
        pa, events = _installed_mac_backend()
        pa.FAILSAFE = True
        pa.FailSafeException = FailSafeException
        pa.failSafeCheck = Mock(side_effect=FailSafeException("stop"))
        module = _darwin_input_module()
        ctrl = module.InputController(ActionConfig(pause_after_action_ms=0))
        ctrl.get_screen_size = AsyncMock(return_value=(2000, 1000))
        with patch.object(module, "_get_pyautogui", return_value=pa), \
             patch.object(module, "sys", SimpleNamespace(platform="darwin")), \
             patch.object(module._dpi, "mac_display_domain", return_value={
                 "point_size": (1000.0, 500.0), "pixel_size": (2000, 1000),
             }), \
             patch.object(module._dpi, "mac_cursor_point", return_value=(0, 0), create=True):
            with self.assertRaisesRegex(FailSafeException, "fail-safe"):
                await ctrl.scroll_core("left", 11)
        self.assertEqual(events, [])
        self.assertTrue(pa.FAILSAFE)


class TestHotkeyReleaseAndSupport(unittest.IsolatedAsyncioTestCase):
    def _controller(self, module):
        ctrl = module.InputController(ActionConfig(pause_after_action_ms=0))
        ctrl.get_screen_size = AsyncMock(return_value=(2000, 1000))
        return ctrl

    async def _run_darwin(self, module, ctrl, pa, action, *, cursors=None):
        domain = {"point_size": (1000.0, 500.0), "pixel_size": (2000, 1000)}
        with patch.object(module, "_get_pyautogui", return_value=pa), \
             patch.object(module, "sys", SimpleNamespace(platform="darwin")), \
             patch.object(module._dpi, "mac_display_domain", return_value=domain), \
             patch.object(module._dpi, "mac_cursor_point", create=True,
                          side_effect=cursors, return_value=(500, 250)):
            return await action()

    async def test_partial_key_down_releases_current_and_modifier(self):
        pa, events = _installed_mac_backend()
        backend = pa.platformModule
        original_down = backend._keyDown

        def fail_after_current_down(key):
            original_down(key)
            if key == "c":
                raise OSError("key down failed after native event")

        backend._keyDown = fail_after_current_down
        module = _darwin_input_module()
        ctrl = self._controller(module)
        with self.assertRaisesRegex(OSError, "key down failed after native event"):
            await self._run_darwin(module, ctrl, pa, lambda: ctrl.press_hotkey_core(["cmd", "c"]))
        self.assertEqual(events, [
            (0x37, True), (0x08, True), (0x08, False), (0x37, False),
        ])

    async def test_release_failure_still_releases_remaining_keys(self):
        pa, events = _installed_mac_backend()
        backend = pa.platformModule
        original_up = backend._keyUp
        failed = False

        def fail_first_c_up(key):
            nonlocal failed
            if key == "c" and not failed:
                failed = True
                raise OSError("key up failed")
            original_up(key)

        backend._keyUp = fail_first_c_up
        module = _darwin_input_module()
        ctrl = self._controller(module)
        with self.assertRaisesRegex(OSError, "key up failed"):
            await self._run_darwin(module, ctrl, pa, lambda: ctrl.press_hotkey_core(["cmd", "c"]))
        self.assertEqual(events, [
            (0x37, True), (0x08, True), (0x08, False), (0x37, False),
        ])

    async def test_cleanup_failure_reports_original_and_partial_delivery(self):
        pa, events = _installed_mac_backend()
        backend = pa.platformModule
        original_down = backend._keyDown

        def fail_after_current_down(key):
            original_down(key)
            if key == "c":
                raise OSError("key down failed")

        backend._keyDown = fail_after_current_down

        def fail_modifier_up(key):
            if key == "command":
                raise OSError("modifier release failed")
            original_up(key)

        original_up = backend._keyUp
        backend._keyUp = fail_modifier_up
        module = _darwin_input_module()
        ctrl = self._controller(module)
        with self.assertRaises(PhysicalError) as raised:
            await self._run_darwin(module, ctrl, pa, lambda: ctrl.press_hotkey_core(["cmd", "c"]))
        message = str(raised.exception)
        self.assertIn("OSError: key down failed", message)
        self.assertIn("OSError: modifier release failed", message)
        self.assertEqual(raised.exception.kind.value, "internal_error")
        self.assertIsNone(raised.exception.delivery)
        self.assertEqual(events, [(0x37, True), (0x08, True), (0x08, False)])

    async def test_fail_safe_between_key_downs_releases_modifier(self):
        pa, events = _installed_mac_backend()
        pa.FAILSAFE = True
        pa.FailSafeException = FailSafeException
        module = _darwin_input_module()
        ctrl = self._controller(module)
        with self.assertRaisesRegex(FailSafeException, "fail-safe"):
            await self._run_darwin(
                module, ctrl, pa, lambda: ctrl.press_hotkey_core(["cmd", "c"]),
                cursors=[(500, 250), (0, 0)],
            )
        self.assertEqual(events, [(0x37, True), (0x37, False)])

    async def test_backend_without_key_mapping_is_rejected_before_dispatch(self):
        pa, events = _installed_mac_backend()
        module = _darwin_input_module()
        ctrl = self._controller(module)
        with self.assertRaises(PhysicalError) as raised:
            await self._run_darwin(module, ctrl, pa, lambda: ctrl.press_hotkey_core(["printscreen"]))
        self.assertEqual(raised.exception.kind.value, "unknown_key")
        self.assertEqual(events, [])

    async def test_clear_first_chord_uses_same_release_path(self):
        pa, events = _installed_mac_backend()
        backend = pa.platformModule
        original_down = backend._keyDown

        def fail_after_a_down(key):
            original_down(key)
            if key == "a":
                raise OSError("select-all failed after native event")

        backend._keyDown = fail_after_a_down
        module = _darwin_input_module()
        ctrl = self._controller(module)
        with self.assertRaisesRegex(OSError, "select-all failed after native event"):
            await self._run_darwin(module, ctrl, pa, lambda: ctrl.type_core("x", clear_first=True))
        self.assertEqual(events, [
            (0x37, True), (0x00, True), (0x00, False), (0x37, False),
        ])

    async def test_dry_run_never_loads_or_calls_backend(self):
        module = _darwin_input_module()
        ctrl = self._controller(module)
        with patch.object(module, "_get_pyautogui", side_effect=AssertionError("backend loaded")):
            result = await ctrl.press_hotkey_core(["cmd", "c"], dry_run=True)
        self.assertEqual(result["pressed"], ["command", "c"])

    async def test_windows_alt_navigation_uses_scan_codes(self):
        for key, scan in (("left", 0x4B), ("right", 0x4D)):
            with self.subTest(key=key):
                fake = FakeInput(None)
                fake.keyboardMapping.update({"alt": 0x12, key: 0x25 if key == "left" else 0x27})
                events = []
                ctrl = self._controller(dsh_input)
                with patch.object(dsh_input, "sys", SimpleNamespace(platform="win32")), \
                     patch.object(dsh_input, "_get_pyautogui", return_value=fake), \
                     patch.object(dsh_input, "_win32_scan_code", side_effect=lambda vk: {0xA4: 0x38, 0x25: 0x4B, 0x27: 0x4D}[vk], create=True), \
                     patch.object(dsh_input, "_win32_keybd_event", side_effect=lambda *args: events.append(args), create=True), \
                     patch.object(dsh_input.time, "sleep") as sleep:
                    result = await ctrl.press_hotkey_core(["alt", key])
                self.assertEqual(result["pressed"], ["alt", key])
                self.assertEqual(sleep.call_args_list, [call(0.05), call(0.05)])
                self.assertEqual(events, [
                    (0xA4, 0x38, 0),
                    (0x25 if key == "left" else 0x27, scan, 0x1),
                    (0x25 if key == "left" else 0x27, scan, 0x3),
                    (0xA4, 0x38, 0x2),
                ])
                self.assertEqual(fake.calls, ["failSafeCheck"] * 4)
                self.assertEqual(fake.safety_changes, [])

    async def test_windows_alt_navigation_keeps_fail_safe(self):
        fake = FakeInput("failSafeCheck", occurrence=2)
        fake.keyboardMapping.update({"alt": 0x12, "left": 0x25})
        events = []
        ctrl = self._controller(dsh_input)
        with patch.object(dsh_input, "sys", SimpleNamespace(platform="win32")), \
             patch.object(dsh_input, "_get_pyautogui", return_value=fake), \
             patch.object(dsh_input, "_win32_scan_code", side_effect=lambda vk: {0xA4: 0x38, 0x25: 0x4B}[vk], create=True), \
             patch.object(dsh_input, "_win32_keybd_event", side_effect=lambda *args: events.append(args), create=True):
            with self.assertRaisesRegex(FailSafeException, "emergency stop"):
                await ctrl.press_hotkey_core(["alt", "left"])
        self.assertEqual(events, [(0xA4, 0x38, 0), (0xA4, 0x38, 0x2)])
        self.assertTrue(fake.FAILSAFE)
        self.assertEqual(fake.safety_changes, [])

class TestTextInputReleaseAndSupport(unittest.IsolatedAsyncioTestCase):
    def _controller(self, module):
        ctrl = module.InputController(ActionConfig(pause_after_action_ms=0))
        ctrl.get_screen_size = AsyncMock(return_value=(2000, 1000))
        return ctrl

    async def _run_darwin(self, module, ctrl, pa, action, *, cursors=None):
        domain = {"point_size": (1000.0, 500.0), "pixel_size": (2000, 1000)}
        with patch.object(module, "_get_pyautogui", return_value=pa), \
             patch.object(module, "sys", SimpleNamespace(platform="darwin")), \
             patch.object(module._dpi, "mac_display_domain", return_value=domain), \
             patch.object(module._dpi, "mac_cursor_point", create=True,
                          side_effect=cursors, return_value=(500, 250)):
            return await action()

    async def test_plain_text_dispatches_release_only_native_events(self):
        pa, events = _installed_mac_backend()
        module = _darwin_input_module()
        ctrl = self._controller(module)
        result = await self._run_darwin(module, ctrl, pa, lambda: ctrl.type_core("ab"))
        self.assertEqual(result, {"typed_chars": 2})
        self.assertEqual(events, [
            (0x00, True), (0x00, False), (0x0B, True), (0x0B, False),
        ])
        pa.typewrite.assert_not_called()

    async def test_uppercase_and_shifted_symbol_use_explicit_shift_chord(self):
        pa, events = _installed_mac_backend()
        module = _darwin_input_module()
        ctrl = self._controller(module)
        result = await self._run_darwin(module, ctrl, pa, lambda: ctrl.type_core("A!"))
        self.assertEqual(result, {"typed_chars": 2})
        self.assertEqual(events, [
            (0x38, True), (0x00, True), (0x00, False), (0x38, False),
            (0x38, True), (0x12, True), (0x12, False), (0x38, False),
        ])
        pa.typewrite.assert_not_called()

    async def test_mixed_newlines_collapse_to_enter_and_tab_uses_tab_key(self):
        pa, events = _installed_mac_backend()
        module = _darwin_input_module()
        ctrl = self._controller(module)
        text = "a\r\nb\nc\rd\t"
        result = await self._run_darwin(module, ctrl, pa, lambda: ctrl.type_core(text))
        self.assertEqual(result, {"typed_chars": len(text)})
        self.assertEqual(events, [
            (0x00, True), (0x00, False),
            (0x24, True), (0x24, False),
            (0x0B, True), (0x0B, False),
            (0x24, True), (0x24, False),
            (0x08, True), (0x08, False),
            (0x24, True), (0x24, False),
            (0x02, True), (0x02, False),
            (0x30, True), (0x30, False),
        ])

    def test_newline_and_tab_plan_use_explicit_named_keys(self):
        module = _darwin_input_module()
        self.assertEqual(
            module._text_key_plan("\r\n\t"),
            [["enter"], ["tab"]],
        )

    async def test_uppercase_down_failure_releases_character_and_shift(self):
        pa, events = _installed_mac_backend()
        backend = pa.platformModule
        original_down = backend._keyDown

        def fail_after_a_down(key):
            original_down(key)
            if key == "a":
                raise OSError("uppercase base down failed after native event")

        backend._keyDown = fail_after_a_down
        module = _darwin_input_module()
        ctrl = self._controller(module)
        with self.assertRaisesRegex(OSError, "uppercase base down failed after native event"):
            await self._run_darwin(module, ctrl, pa, lambda: ctrl.type_core("A"))
        self.assertEqual(events, [
            (0x38, True), (0x00, True), (0x00, False), (0x38, False),
        ])

    async def test_fail_safe_between_shift_and_base_releases_shift(self):
        pa, events = _installed_mac_backend()
        pa.FAILSAFE = True
        pa.FailSafeException = FailSafeException
        module = _darwin_input_module()
        ctrl = self._controller(module)
        with self.assertRaisesRegex(FailSafeException, "fail-safe"):
            await self._run_darwin(
                module, ctrl, pa, lambda: ctrl.type_core("A"),
                cursors=[(500, 250), (0, 0)],
            )
        self.assertEqual(events, [(0x38, True), (0x38, False)])

    def test_shifted_ascii_plan_uses_shift_and_unshifted_base(self):
        module = _darwin_input_module()
        pairs = (
            ("~", "`"), ("!", "1"), ("@", "2"), ("#", "3"), ("$", "4"),
            ("%", "5"), ("^", "6"), ("&", "7"), ("*", "8"), ("(", "9"),
            (")", "0"), ("_", "-"), ("+", "="), ("{", "["), ("}", "]"),
            ("|", "\\"), (":", ";"), ('"', "'"), ("<", ","), (">", "."),
            ("?", "/"),
        )
        self.assertEqual(
            module._text_key_plan("".join(shifted for shifted, _base in pairs)),
            [["shift", base] for _shifted, base in pairs],
        )

    def test_all_printable_ascii_plan_is_supported_by_installed_backend(self):
        pa, _events = _installed_mac_backend()
        module = _darwin_input_module()
        text = "".join(chr(code) for code in range(32, 127))
        for keys in module._text_key_plan(text):
            for key in keys:
                module._require_keyboard_key(pa, key)

    async def test_partial_character_down_releases_current_character(self):
        pa, events = _installed_mac_backend()
        backend = pa.platformModule
        original_down = backend._keyDown

        def fail_after_b_down(key):
            original_down(key)
            if key == "b":
                raise OSError("character down failed after native event")

        backend._keyDown = fail_after_b_down
        module = _darwin_input_module()
        ctrl = self._controller(module)
        with self.assertRaisesRegex(OSError, "character down failed after native event"):
            await self._run_darwin(module, ctrl, pa, lambda: ctrl.type_core("ab"))
        self.assertEqual(events, [
            (0x00, True), (0x00, False), (0x0B, True), (0x0B, False),
        ])
        pa.typewrite.assert_not_called()

    async def test_character_up_failure_retries_release_only(self):
        pa, events = _installed_mac_backend()
        backend = pa.platformModule
        original_up = backend._keyUp
        failed = False

        def fail_first_b_up(key):
            nonlocal failed
            if key == "b" and not failed:
                failed = True
                raise OSError("character up failed")
            original_up(key)

        backend._keyUp = fail_first_b_up
        module = _darwin_input_module()
        ctrl = self._controller(module)
        with self.assertRaisesRegex(OSError, "character up failed"):
            await self._run_darwin(module, ctrl, pa, lambda: ctrl.type_core("ab"))
        self.assertEqual(events, [
            (0x00, True), (0x00, False), (0x0B, True), (0x0B, False),
        ])

    async def test_clear_backspace_failure_releases_backspace_before_text(self):
        pa, events = _installed_mac_backend()
        backend = pa.platformModule
        original_down = backend._keyDown

        def fail_after_backspace_down(key):
            original_down(key)
            if key == "backspace":
                raise OSError("backspace down failed after native event")

        backend._keyDown = fail_after_backspace_down
        module = _darwin_input_module()
        ctrl = self._controller(module)
        with self.assertRaisesRegex(OSError, "backspace down failed after native event"):
            await self._run_darwin(
                module, ctrl, pa, lambda: ctrl.type_core("x", clear_first=True),
            )
        self.assertEqual(events, [
            (0x37, True), (0x00, True), (0x00, False), (0x37, False),
            (0x33, True), (0x33, False),
        ])
        pa.press.assert_not_called()

    async def test_clear_first_with_held_modifier_rejects_before_clear_dispatch(self):
        pa, events, _quartz = _unicode_capable_mac_backend()
        module = _darwin_input_module()
        ctrl = self._controller(module)

        async def action():
            await ctrl.hold_key("shift")
            try:
                return await ctrl.type_core("x", clear_first=True)
            finally:
                await ctrl.release_all_holds()

        with self.assertRaisesRegex(PhysicalError, "clear_first.*held modifier"):
            await self._run_darwin(module, ctrl, pa, action)
        self.assertEqual(events, [
            _mac_keyboard_event(True, code=0x38),
            _mac_keyboard_event(False, code=0x38),
        ])
        pa.press.assert_not_called()

    def test_pyobjc_unicode_bridge_rejects_integer_sequence(self):
        _pa, events, quartz = _unicode_capable_mac_backend()
        module = _darwin_input_module()
        with self.assertRaisesRegex(ValueError, "signed-short UniChar array"):
            quartz.CGEventKeyboardSetUnicodeString({}, 2, (0xD83D, 0xDE00))
        self.assertEqual(events, [])
        module._post_mac_unicode_event(quartz, (0xD83D, 0xDE00), True)
        payload = quartz.CGEventKeyboardSetUnicodeString.call_args.args[2]
        self.assertIsInstance(payload, array.array)
        self.assertEqual(payload.typecode, "h")
        self.assertEqual(payload.tolist(), [-10179, -8704])
        unsigned = array.array("H")
        unsigned.frombytes(payload.tobytes())
        self.assertEqual(unsigned.tolist(), [0xD83D, 0xDE00])

    def test_unicode_scalar_boundaries_round_trip_through_unichar_buffer(self):
        _pa, _events, quartz = _unicode_capable_mac_backend()
        module = _darwin_input_module()
        for char in ("\u07ff", "\u0800", "\ud7ff", "\ue000", "\uffff", "\U00010000", "\U0010ffff"):
            with self.subTest(char=repr(char)):
                encoded = char.encode("utf-16-be")
                expected = tuple(
                    int.from_bytes(encoded[offset:offset + 2], "big")
                    for offset in range(0, len(encoded), 2)
                )
                self.assertEqual(module._mac_unicode_units(char), expected)
                module._post_mac_unicode_event(quartz, expected, True)
                payload = quartz.CGEventKeyboardSetUnicodeString.call_args.args[2]
                unsigned = array.array("H")
                unsigned.frombytes(payload.tobytes())
                self.assertEqual(tuple(unsigned), expected)

    async def test_unicode_character_is_injected_without_key_mapping(self):
        pa, events, quartz = _unicode_capable_mac_backend()
        module = _darwin_input_module()
        ctrl = self._controller(module)
        result = await self._run_darwin(module, ctrl, pa, lambda: ctrl.type_core("a中"))
        self.assertEqual(result, {"typed_chars": 2})
        self.assertEqual(events, [
            {"code": 0, "down": True, "flags": 0, "unicode": None},
            {"code": 0, "down": False, "flags": 0, "unicode": None},
            {"code": 0, "down": True, "flags": 0, "unicode": (1, (0x4E2D,))},
            {"code": 0, "down": False, "flags": 0, "unicode": (1, (0x4E2D,))},
        ])
        self.assertEqual(quartz.CGEventKeyboardSetUnicodeString.call_count, 2)
        pa.typewrite.assert_not_called()

    async def test_missing_shift_mapping_rejects_uppercase_before_clear(self):
        pa, events = _installed_mac_backend()
        pa.platformModule.keyboardMapping["shift"] = None
        module = _darwin_input_module()
        ctrl = self._controller(module)
        with self.assertRaises(PhysicalError) as raised:
            await self._run_darwin(
                module, ctrl, pa, lambda: ctrl.type_core("A", clear_first=True),
            )
        self.assertEqual(raised.exception.kind.value, "unknown_key")
        self.assertEqual(events, [])

    async def test_unicode_text_preflight_allows_clear_then_injection(self):
        pa, events, _quartz = _unicode_capable_mac_backend()
        module = _darwin_input_module()
        ctrl = self._controller(module)
        result = await self._run_darwin(
            module, ctrl, pa, lambda: ctrl.type_core("A中", clear_first=True),
        )
        self.assertEqual(result, {"typed_chars": 2})
        self.assertEqual(events, [
            {"code": 0x37, "down": True, "flags": 0, "unicode": None},
            {"code": 0, "down": True, "flags": 0, "unicode": None},
            {"code": 0, "down": False, "flags": 0, "unicode": None},
            {"code": 0x37, "down": False, "flags": 0, "unicode": None},
            {"code": 0x33, "down": True, "flags": 0, "unicode": None},
            {"code": 0x33, "down": False, "flags": 0, "unicode": None},
            {"code": 0x38, "down": True, "flags": 0, "unicode": None},
            {"code": 0, "down": True, "flags": 0, "unicode": None},
            {"code": 0, "down": False, "flags": 0, "unicode": None},
            {"code": 0x38, "down": False, "flags": 0, "unicode": None},
            {"code": 0, "down": True, "flags": 0, "unicode": (1, (0x4E2D,))},
            {"code": 0, "down": False, "flags": 0, "unicode": (1, (0x4E2D,))},
        ])

    async def test_fail_safe_is_checked_between_characters(self):
        pa, events = _installed_mac_backend()
        pa.FAILSAFE = True
        pa.FailSafeException = FailSafeException
        module = _darwin_input_module()
        ctrl = self._controller(module)
        with self.assertRaisesRegex(FailSafeException, "fail-safe"):
            await self._run_darwin(
                module, ctrl, pa, lambda: ctrl.type_core("ab"),
                cursors=[(500, 250), (500, 250), (0, 0)],
            )
        self.assertEqual(events, [(0x00, True), (0x00, False)])
        pa.typewrite.assert_not_called()

    async def test_unicode_ascii_newline_uppercase_order_is_preserved(self):
        pa, events, _quartz = _unicode_capable_mac_backend()
        module = _darwin_input_module()
        ctrl = self._controller(module)
        result = await self._run_darwin(module, ctrl, pa, lambda: ctrl.type_core("中z\nA"))
        self.assertEqual(result, {"typed_chars": 4})
        self.assertEqual(events, [
            _mac_keyboard_event(True, (1, (0x4E2D,))),
            _mac_keyboard_event(False, (1, (0x4E2D,))),
            _mac_keyboard_event(True, code=6),
            _mac_keyboard_event(False, code=6),
            _mac_keyboard_event(True, code=0x24),
            _mac_keyboard_event(False, code=0x24),
            _mac_keyboard_event(True, code=0x38),
            _mac_keyboard_event(True),
            _mac_keyboard_event(False),
            _mac_keyboard_event(False, code=0x38),
        ])

    async def test_astral_character_uses_one_utf16_surrogate_pair_event(self):
        pa, events, quartz = _unicode_capable_mac_backend()
        module = _darwin_input_module()
        ctrl = self._controller(module)
        result = await self._run_darwin(module, ctrl, pa, lambda: ctrl.type_core("😀"))
        units = (2, (0xD83D, 0xDE00))
        self.assertEqual(result, {"typed_chars": 1})
        self.assertEqual(events, [
            _mac_keyboard_event(True, units),
            _mac_keyboard_event(False, units),
        ])
        self.assertEqual(quartz.CGEventKeyboardSetUnicodeString.call_count, 2)

    def test_unicode_events_preserve_held_modifier_flags(self):
        pa, events, quartz = _unicode_capable_mac_backend()
        module = _darwin_input_module()
        module._press_mac_unicode_native(
            pa, (0x4E2D,), held_keys=("command", "shift"),
        )
        flags = quartz.kCGEventFlagMaskCommand | quartz.kCGEventFlagMaskShift
        self.assertEqual(events, [
            _mac_keyboard_event(True, (1, (0x4E2D,)), flags=flags),
            _mac_keyboard_event(False, (1, (0x4E2D,)), flags=flags),
        ])
        self.assertEqual(quartz.CGEventSetFlags.call_count, 2)

    async def test_controller_hold_state_reaches_unicode_events(self):
        pa, events, quartz = _unicode_capable_mac_backend()
        module = _darwin_input_module()
        ctrl = self._controller(module)

        async def action():
            await ctrl.hold_key("cmd")
            await ctrl.hold_key("shift")
            try:
                return await ctrl.type_core("中")
            finally:
                await ctrl.release_all_holds()

        result = await self._run_darwin(module, ctrl, pa, action)
        self.assertEqual(result, {"typed_chars": 1})
        flags = quartz.kCGEventFlagMaskCommand | quartz.kCGEventFlagMaskShift
        self.assertEqual([event for event in events if event["unicode"] is not None], [
            _mac_keyboard_event(True, (1, (0x4E2D,)), flags=flags),
            _mac_keyboard_event(False, (1, (0x4E2D,)), flags=flags),
        ])

    async def test_missing_unicode_flag_api_rejects_before_clear(self):
        pa, events, quartz = _unicode_capable_mac_backend()
        del quartz.CGEventSetFlags
        module = _darwin_input_module()
        ctrl = self._controller(module)

        async def action():
            await ctrl.hold_key("cmd")
            try:
                return await ctrl.type_core("中", clear_first=True)
            finally:
                await ctrl.release_all_holds()

        with self.assertRaisesRegex(PhysicalError, "modifier flags are unavailable"):
            await self._run_darwin(module, ctrl, pa, action)
        self.assertEqual(len(events), 2)
        self.assertTrue(all(event["unicode"] is None for event in events))
        self.assertFalse(any(event["code"] == 0x33 for event in events))

    async def test_unicode_down_failure_releases_without_replaying_down(self):
        pa, events, quartz = _unicode_capable_mac_backend()
        failed = False

        def post(_tap, event):
            nonlocal failed
            events.append(event)
            if event["down"] and event["unicode"] is not None and not failed:
                failed = True
                raise OSError("unicode down failed after native event")

        quartz.CGEventPost.side_effect = post
        module = _darwin_input_module()
        ctrl = self._controller(module)
        with self.assertRaisesRegex(OSError, "unicode down failed after native event"):
            await self._run_darwin(module, ctrl, pa, lambda: ctrl.type_core("中"))
        units = (1, (0x4E2D,))
        self.assertEqual(events, [
            _mac_keyboard_event(True, units),
            _mac_keyboard_event(False, units),
        ])

    async def test_unicode_up_failure_retries_release_only(self):
        pa, events, quartz = _unicode_capable_mac_backend()
        failed = False

        def post(_tap, event):
            nonlocal failed
            events.append(event)
            if not event["down"] and event["unicode"] is not None and not failed:
                failed = True
                raise OSError("unicode up failed after native attempt")

        quartz.CGEventPost.side_effect = post
        module = _darwin_input_module()
        ctrl = self._controller(module)
        with self.assertRaisesRegex(OSError, "unicode up failed after native attempt"):
            await self._run_darwin(module, ctrl, pa, lambda: ctrl.type_core("中"))
        units = (1, (0x4E2D,))
        self.assertEqual(events, [
            _mac_keyboard_event(True, units),
            _mac_keyboard_event(False, units),
            _mac_keyboard_event(False, units),
        ])

    async def test_unicode_cleanup_failure_merges_original_error(self):
        pa, events, quartz = _unicode_capable_mac_backend()

        def post(_tap, event):
            events.append(event)
            raise OSError("down failed" if event["down"] else "release failed")

        quartz.CGEventPost.side_effect = post
        module = _darwin_input_module()
        ctrl = self._controller(module)
        with self.assertRaises(PhysicalError) as raised:
            await self._run_darwin(module, ctrl, pa, lambda: ctrl.type_core("中"))
        self.assertEqual(raised.exception.kind.value, "internal_error")
        self.assertIsNone(raised.exception.delivery)
        self.assertIn("down failed", str(raised.exception))
        self.assertIn("release failed", str(raised.exception))
        self.assertEqual([event["down"] for event in events], [True, False])

    async def test_fail_safe_before_unicode_up_still_releases(self):
        pa, events, _quartz = _unicode_capable_mac_backend()
        pa.FAILSAFE = True
        pa.FailSafeException = FailSafeException
        module = _darwin_input_module()
        ctrl = self._controller(module)
        with self.assertRaisesRegex(FailSafeException, "fail-safe"):
            await self._run_darwin(
                module, ctrl, pa, lambda: ctrl.type_core("中"),
                cursors=[(500, 250), (0, 0)],
            )
        units = (1, (0x4E2D,))
        self.assertEqual(events, [
            _mac_keyboard_event(True, units),
            _mac_keyboard_event(False, units),
        ])

    async def test_fail_safe_before_unicode_down_sends_nothing(self):
        pa, events, _quartz = _unicode_capable_mac_backend()
        pa.FAILSAFE = True
        pa.FailSafeException = FailSafeException
        module = _darwin_input_module()
        ctrl = self._controller(module)
        with self.assertRaisesRegex(FailSafeException, "fail-safe"):
            await self._run_darwin(
                module, ctrl, pa, lambda: ctrl.type_core("中"),
                cursors=[(0, 0)],
            )
        self.assertEqual(events, [])

    async def test_missing_quartz_unicode_api_rejects_before_clear(self):
        pa, events, quartz = _unicode_capable_mac_backend()
        del quartz.CGEventKeyboardSetUnicodeString
        module = _darwin_input_module()
        ctrl = self._controller(module)
        with self.assertRaises(PhysicalError) as raised:
            await self._run_darwin(
                module, ctrl, pa, lambda: ctrl.type_core("中", clear_first=True),
            )
        self.assertEqual(raised.exception.kind.value, "internal_error")
        self.assertEqual(events, [])

    async def test_missing_quartz_module_rejects_before_clear(self):
        pa, events, _quartz = _unicode_capable_mac_backend()
        del pa.platformModule.Quartz
        module = _darwin_input_module()
        ctrl = self._controller(module)
        with self.assertRaises(PhysicalError) as raised:
            await self._run_darwin(
                module, ctrl, pa, lambda: ctrl.type_core("中", clear_first=True),
            )
        self.assertEqual(raised.exception.kind.value, "internal_error")
        self.assertEqual(events, [])

    async def test_invalid_unicode_is_rejected_before_clear(self):
        for text in ("\x00中", "a\u0080", "中\ud800"):
            with self.subTest(text=repr(text)):
                pa, events, _quartz = _unicode_capable_mac_backend()
                module = _darwin_input_module()
                ctrl = self._controller(module)
                with self.assertRaises(PhysicalError) as raised:
                    await self._run_darwin(
                        module, ctrl, pa,
                        lambda text=text: ctrl.type_core(text, clear_first=True),
                    )
                self.assertEqual(raised.exception.kind.value, "invalid_args")
                self.assertEqual(events, [])

    def test_all_c1_controls_and_surrogates_are_rejected(self):
        module = _darwin_input_module()
        invalid = [*range(0x80, 0xA0), *range(0xD800, 0xE000)]
        for code in invalid:
            with self.subTest(code=f"U+{code:04X}"):
                with self.assertRaises(PhysicalError) as raised:
                    module._mac_unicode_units(chr(code))
                self.assertEqual(raised.exception.kind.value, "invalid_args")

    async def test_unsupported_ascii_after_unicode_is_preflighted_before_clear(self):
        pa, events, _quartz = _unicode_capable_mac_backend()
        pa.platformModule.keyboardMapping["z"] = None
        module = _darwin_input_module()
        ctrl = self._controller(module)
        with self.assertRaises(PhysicalError) as raised:
            await self._run_darwin(
                module, ctrl, pa, lambda: ctrl.type_core("中z", clear_first=True),
            )
        self.assertEqual(raised.exception.kind.value, "unknown_key")
        self.assertEqual(events, [])

    async def test_dry_run_rejects_representative_invalid_unicode_without_backend(self):
        for platform_name in ("win32", "darwin", "linux"):
            for text in ("\x00中", "a\u0080", "中\udfff"):
                with self.subTest(platform=platform_name, text=repr(text)):
                    ctrl = dsh_input.InputController(ActionConfig(pause_after_action_ms=0))
                    with patch.object(dsh_input, "sys", SimpleNamespace(platform=platform_name)), \
                         patch.object(dsh_input, "_get_pyautogui",
                                      side_effect=AssertionError("backend loaded")):
                        with self.assertRaises(PhysicalError) as raised:
                            await ctrl.type_core(text, clear_first=True, dry_run=True)
                    self.assertEqual(raised.exception.kind, ErrorKind.INVALID_ARGS)

    async def test_invalid_unicode_domain_precedes_dry_run_backend_and_clear(self):
        invalid = [0, *range(0x80, 0xA0), *range(0xD800, 0xE000)]
        for platform_name in ("win32", "darwin", "linux"):
            for code in invalid:
                with self.subTest(platform=platform_name, code=f"U+{code:04X}"):
                    ctrl = dsh_input.InputController(ActionConfig(pause_after_action_ms=0))
                    with patch.object(dsh_input, "sys", SimpleNamespace(platform=platform_name)), \
                         patch.object(dsh_input, "_get_pyautogui",
                                      side_effect=AssertionError("backend loaded")):
                        with self.assertRaises(PhysicalError) as raised:
                            await ctrl.type_core(f"a{chr(code)}中", clear_first=True, dry_run=True)
                    self.assertEqual(raised.exception.kind, ErrorKind.INVALID_ARGS)
                    self.assertIn(f"U+{code:04X}", str(raised.exception))

    async def test_invalid_unicode_domain_precedes_live_backend_on_every_platform(self):
        for platform_name in ("win32", "darwin", "linux"):
            for text in ("\x00中", "a\u0080", "中\udfff"):
                with self.subTest(platform=platform_name, text=repr(text)):
                    fake = FakeInput(None)
                    ctrl = dsh_input.InputController(ActionConfig(pause_after_action_ms=0))
                    ctrl.get_screen_size = AsyncMock(return_value=(2000, 1000))
                    with patch.object(dsh_input, "sys", SimpleNamespace(platform=platform_name)), \
                         patch.object(dsh_input, "_get_pyautogui", return_value=fake) as loader:
                        with self.assertRaises(PhysicalError) as raised:
                            await ctrl.type_core(text, clear_first=True)
                    self.assertEqual(raised.exception.kind, ErrorKind.INVALID_ARGS)
                    loader.assert_not_called()
                    self.assertEqual(fake.calls, [])

    async def test_valid_unicode_domain_dry_run_stays_backend_free(self):
        text = "\b\t\n\r\x7f\u07ff\ud7ff\ue000\uffff\U00010000\U0010ffff中"
        for platform_name in ("win32", "darwin", "linux"):
            with self.subTest(platform=platform_name):
                ctrl = dsh_input.InputController(ActionConfig(pause_after_action_ms=0))
                with patch.object(dsh_input, "sys", SimpleNamespace(platform=platform_name)), \
                     patch.object(dsh_input, "_get_pyautogui",
                                  side_effect=AssertionError("backend loaded")):
                    result = await ctrl.type_core(text, clear_first=True, dry_run=True)
                self.assertEqual(result, {"typed_chars": len(text)})

    async def test_dry_run_never_loads_backend(self):
        module = _darwin_input_module()
        ctrl = self._controller(module)
        with patch.object(module, "_get_pyautogui", side_effect=AssertionError("backend loaded")):
            result = await ctrl.type_core("a中", clear_first=True, dry_run=True)
        self.assertEqual(result, {"typed_chars": 2})


class TestMacCommandHotkey(unittest.IsolatedAsyncioTestCase):
    async def test_meta_aliases_dispatch_pyautogui_command(self):
        module = _darwin_input_module()
        ctrl = module.InputController(ActionConfig(pause_after_action_ms=0))
        for alias in ("cmd", "win", "meta", "super", "CMD"):
            with self.subTest(alias=alias):
                fake = Mock()
                fake.FAILSAFE = False
                with patch.object(module, "_get_pyautogui", return_value=fake):
                    result = await ctrl.press_hotkey_core([alias, "c"])
                self.assertEqual(fake.platformModule._keyDown.call_args_list, [call("command"), call("c")])
                self.assertEqual(fake.platformModule._keyUp.call_args_list, [call("c"), call("command")])
                fake.hotkey.assert_not_called()
                self.assertEqual(result["pressed"], ["command", "c"])

    async def test_native_backend_emits_command_and_c_events(self):
        pa, events = _installed_mac_backend()
        module = _darwin_input_module()
        ctrl = module.InputController(ActionConfig(pause_after_action_ms=0))
        with patch.object(module, "_get_pyautogui", return_value=pa):
            result = await ctrl.press_hotkey_core(["cmd", "c"])
        self.assertEqual(result["pressed"], ["command", "c"])
        self.assertEqual(events, [
            (0x37, True),
            (0x08, True),
            (0x08, False),
            (0x37, False),
        ])

    async def test_dry_run_reports_command_without_native_input(self):
        fake = Mock()
        module = _darwin_input_module()
        ctrl = module.InputController(ActionConfig(pause_after_action_ms=0))
        with patch.object(module, "_get_pyautogui", return_value=fake):
            result = await ctrl.press_hotkey_core(["cmd", "c"], dry_run=True)
        self.assertEqual(result["pressed"], ["command", "c"])
        fake.hotkey.assert_not_called()

    async def test_non_macos_meta_mapping_is_unchanged(self):
        ctrl = dsh_input.InputController(ActionConfig(pause_after_action_ms=0))
        result = await ctrl.press_hotkey_core(["cmd", "c"], dry_run=True)
        expected = "command" if sys.platform == "darwin" else "win"
        self.assertEqual(result["pressed"], [expected, "c"])

    async def test_darwin_non_meta_keys_are_unchanged(self):
        fake = Mock()
        module = _darwin_input_module()
        ctrl = module.InputController(ActionConfig(pause_after_action_ms=0))
        with patch.object(module, "_get_pyautogui", return_value=fake):
            result = await ctrl.press_hotkey_core(["ctrl", "shift", "c"])
        self.assertEqual(
            fake.platformModule._keyDown.call_args_list,
            [call("ctrl"), call("shift"), call("c")],
        )
        self.assertEqual(
            fake.platformModule._keyUp.call_args_list,
            [call("c"), call("shift"), call("ctrl")],
        )
        fake.hotkey.assert_not_called()
        self.assertEqual(result["pressed"], ["ctrl", "shift", "c"])


class TestNativeHotkeyDragExpectedWindowIdentity(unittest.IsolatedAsyncioTestCase):
    START = {"x": 0.2, "y": 0.3}
    END = {"x": 0.8, "y": 0.9}

    async def asyncSetUp(self):
        self.patches = ExitStack()
        self.addCleanup(self.patches.close)
        self.lock = asyncio.Lock()
        self.patches.enter_context(patch.object(dsh_input, "_io_lock", self.lock))
        self.patches.enter_context(
            patch.object(dsh_input, "sys", SimpleNamespace(platform="win32"))
        )
        self.fake = FakeInput(None)
        self.backend = self.patches.enter_context(
            patch.object(dsh_input, "_get_pyautogui", return_value=self.fake)
        )
        self.actual = ["win32:100"]
        self.probe = self.patches.enter_context(patch.object(
            dsh_input, "_foreground_window_id",
            side_effect=lambda **kwargs: self.actual[0],
        ))
        self.held = self.patches.enter_context(
            patch.object(dsh_input, "_left_button_down", return_value=False, create=True)
        )
        self.release = self.patches.enter_context(patch.object(
            dsh_input, "_release_left_button",
            side_effect=lambda: self.fake._call("release"), create=True,
        ))
        self.ctrl = dsh_input.InputController(ActionConfig(pause_after_action_ms=0))
        self.ctrl._screen_size = (1000, 1000)
        self.ctrl.get_screen_size = AsyncMock(return_value=(1000, 1000))

    async def test_hotkey_initial_mismatch_has_zero_backend_calls(self):
        self.actual[0] = "win32:200"

        def probe(**kwargs):
            self.assertTrue(self.lock.locked())
            return self.actual[0]

        self.probe.side_effect = probe
        with self.assertRaises(PhysicalError) as caught:
            await self.ctrl.press_hotkey(
                ["ctrl", "s"], expected_window_id="win32:100",
            )
        self.assertEqual(caught.exception.kind, ErrorKind.INVALID_STATE)
        self.assertEqual(caught.exception.delivery, "not_sent")
        self.assertEqual(self.fake.calls, [])
        self.probe.assert_called_once_with(delivery="not_sent")

    async def test_hotkey_rechecks_identity_inside_lock_after_before_dispatch(self):
        before_ran = False

        async def before_dispatch(_keys):
            nonlocal before_ran
            self.assertTrue(self.lock.locked())
            before_ran = True
            self.actual[0] = "win32:200"

        original_probe = self.probe.side_effect

        def probe(**kwargs):
            self.assertTrue(self.lock.locked())
            self.assertTrue(before_ran, "identity must be checked after the approval callback")
            return original_probe(**kwargs)

        self.probe.side_effect = probe
        with self.assertRaises(PhysicalError) as caught:
            await self.ctrl.press_hotkey(
                ["ctrl", "s"], before_dispatch=before_dispatch,
                expected_window_id="win32:100",
            )
        self.assertEqual(caught.exception.kind, ErrorKind.INVALID_STATE)
        self.assertEqual(caught.exception.delivery, "not_sent")
        self.assertEqual(self.fake.calls, [])
        self.probe.assert_called_once_with(delivery="not_sent")

    async def test_hotkey_matching_identity_guards_each_key_down_before_injection(self):
        events = []
        caller = threading.get_ident()
        original_probe = self.probe.side_effect
        original_down = self.fake._keyDown
        original_up = self.fake._keyUp

        def probe(**kwargs):
            self.assertTrue(self.lock.locked())
            events.append(("guard", threading.get_ident(), kwargs["delivery"]))
            return original_probe(**kwargs)

        def key_down(key):
            events.append(("down", threading.get_ident(), key))
            original_down(key)

        def key_up(key):
            events.append(("up", threading.get_ident(), key))
            original_up(key)

        self.probe.side_effect = probe
        self.fake._keyDown = key_down
        self.fake._keyUp = key_up
        result = await self.ctrl.press_hotkey(
            ["ctrl", "shift", "s"], expected_window_id="win32:100",
        )
        self.assertEqual(result["pressed"], ["ctrl", "shift", "s"])
        self.assertEqual(self.fake.calls, [
            "failSafeCheck", "keyDown", "failSafeCheck", "keyDown",
            "failSafeCheck", "keyDown", "failSafeCheck", "keyUp",
            "failSafeCheck", "keyUp", "failSafeCheck", "keyUp",
        ])
        guards = [event for event in events if event[0] == "guard"]
        downs = [event for event in events if event[0] == "down"]
        self.assertGreaterEqual(len(guards), len(downs))
        self.assertIn(guards[0][2], ("not_sent", None))
        self.assertIsNone(guards[-1][2])
        self.assertTrue(all(thread != caller for _, thread, _ in downs))
        for index, event in enumerate(events):
            if event[0] == "down":
                self.assertEqual(events[index - 1][0], "guard")
                self.assertEqual(events[index - 1][1], event[1])
        self.assertEqual([event[2] for event in events if event[0] == "down"],
                         ["ctrl", "shift", "s"])
        self.assertEqual([event[2] for event in events if event[0] == "up"],
                         ["s", "shift", "ctrl"])

    async def test_hotkey_late_mismatch_releases_only_pressed_modifier_without_replay(self):
        original_down = self.fake._keyDown
        original_up = self.fake._keyUp
        down_keys = []
        up_keys = []

        def key_down(key):
            original_down(key)
            down_keys.append(key)
            if key == "ctrl":
                self.actual[0] = "win32:200"

        def key_up(key):
            original_up(key)
            up_keys.append(key)

        self.fake._keyDown = key_down
        self.fake._keyUp = key_up
        with self.assertRaises(PhysicalError) as caught:
            await self.ctrl.press_hotkey(
                ["ctrl", "shift", "s"], expected_window_id="win32:100",
            )
        self.assertEqual(caught.exception.kind, ErrorKind.INVALID_STATE)
        self.assertIsNone(caught.exception.delivery)
        self.assertEqual(down_keys, ["ctrl"])
        self.assertEqual(up_keys, ["ctrl"])
        self.assertEqual(self.fake.calls.count("keyDown"), 1)
        self.assertEqual(self.fake.calls.count("keyUp"), 1)
        self.assertNotIn("press", self.fake.calls)
        self.assertNotIn("hotkey", self.fake.calls)
        self.assertIsNone(self.probe.call_args.kwargs["delivery"])

    async def test_hotkey_dry_run_validates_identity_without_probe_or_backend(self):
        self.backend.side_effect = AssertionError("backend loaded")
        result = await self.ctrl.press_hotkey(
            ["ctrl", "s"], dry_run=True, expected_window_id="win32:100",
        )
        self.assertEqual(result["pressed"], ["ctrl", "s"])
        self.probe.assert_not_called()
        self.backend.assert_not_called()
        self.assertEqual(self.fake.calls, [])
        with self.assertRaises(PhysicalError) as caught:
            await self.ctrl.press_hotkey(
                ["ctrl", "s"], dry_run=True, expected_window_id="win32:0",
            )
        self.assertEqual(caught.exception.kind, ErrorKind.INVALID_ARGS)
        self.assertEqual(caught.exception.delivery, "not_sent")
        self.probe.assert_not_called()
        self.backend.assert_not_called()

    async def test_drag_initial_mismatch_has_zero_movement_or_press(self):
        self.actual[0] = "win32:200"
        with self.assertRaises(PhysicalError) as caught:
            await self.ctrl.drag(
                self.START, self.END, expected_window_id="win32:100",
            )
        self.assertEqual(caught.exception.kind, ErrorKind.INVALID_STATE)
        self.assertEqual(caught.exception.delivery, "not_sent")
        self.assertEqual(self.fake.calls, [])
        self.release.assert_not_called()
        self.probe.assert_called_once_with(delivery="not_sent")

    async def test_drag_rechecks_identity_after_modifier_press_immediately_before_mouse_down(self):
        original_down = self.fake.keyDown
        original_up = self.fake.keyUp
        down_keys = []
        up_keys = []

        def key_down(key):
            original_down(key)
            down_keys.append(key)
            self.actual[0] = "win32:200"

        def key_up(key):
            original_up(key)
            up_keys.append(key)

        self.fake.keyDown = key_down
        self.fake.keyUp = key_up
        with self.assertRaises(PhysicalError) as caught:
            await self.ctrl.drag(
                self.START, self.END, modifiers=["ctrl"],
                expected_window_id="win32:100",
            )
        self.assertEqual(caught.exception.kind, ErrorKind.INVALID_STATE)
        self.assertIsNone(caught.exception.delivery, "the start movement is already partial delivery")
        self.assertEqual(down_keys, ["ctrl"])
        self.assertEqual(up_keys, ["ctrl"])
        self.assertNotIn("mouseDown", self.fake.calls)
        self.assertEqual(self.fake.calls.count("moveTo"), 1)
        self.release.assert_not_called()
        self.assertEqual(self.held.call_count, 2)
        self.assertIsNone(self.probe.call_args.kwargs["delivery"])

    async def test_drag_matching_identity_keeps_existing_windows_sequence(self):
        await self.ctrl.drag(
            self.START, self.END, expected_window_id="win32:100",
        )
        self.assertEqual(self.fake.calls, [
            "moveTo", "failSafeCheck", "mouseDown", "moveTo", "release",
        ])
        self.held.assert_has_calls([call(), call()])
        self.release.assert_called_once_with()
        self.assertGreaterEqual(self.probe.call_count, 2)

    async def test_drag_late_mismatch_after_mouse_down_cleans_up_without_held_move_or_replay(self):
        original_down = self.fake.mouseDown

        def mouse_down(*args, **kwargs):
            original_down(*args, **kwargs)
            self.actual[0] = "win32:200"

        self.fake.mouseDown = mouse_down
        with self.assertRaises(PhysicalError) as caught:
            await self.ctrl.drag(
                self.START, self.END, modifiers=["ctrl"],
                expected_window_id="win32:100",
            )
        self.assertEqual(caught.exception.kind, ErrorKind.INVALID_STATE)
        self.assertIsNone(caught.exception.delivery)
        self.assertEqual(self.fake.calls, [
            "moveTo", "failSafeCheck", "keyDown", "mouseDown", "release", "keyUp",
        ])
        self.assertEqual(self.fake.calls.count("mouseDown"), 1)
        self.assertEqual(self.fake.calls.count("moveTo"), 1)
        self.assertNotIn("mouseUp", self.fake.calls)
        self.release.assert_called_once_with()
        self.assertIsNone(self.probe.call_args.kwargs["delivery"])

    async def test_drag_identity_preserves_existing_left_button_hold_rejection(self):
        self.held.return_value = True
        with self.assertRaises(PhysicalError) as caught:
            await self.ctrl.drag(
                self.START, self.END, expected_window_id="win32:100",
            )
        self.assertEqual(caught.exception.kind, ErrorKind.INVALID_STATE)
        self.assertEqual(self.fake.calls, [])
        self.held.assert_called_once_with()
        self.release.assert_not_called()

    async def test_drag_identity_preserves_exception_cleanup_after_press_attempt(self):
        self.fake.failure = "mouseDown"
        with self.assertRaises(FailSafeException):
            await self.ctrl.drag(
                self.START, self.END, expected_window_id="win32:100",
            )
        self.assertEqual(self.fake.calls, [
            "moveTo", "failSafeCheck", "mouseDown", "release",
        ])
        self.release.assert_called_once_with()
        self.assertNotIn("mouseUp", self.fake.calls)

    async def test_drag_dry_run_validates_identity_without_probe_button_or_backend(self):
        self.backend.side_effect = AssertionError("backend loaded")
        await self.ctrl.drag(
            self.START, self.END, dry_run=True, expected_window_id="win32:100",
        )
        self.probe.assert_not_called()
        self.backend.assert_not_called()
        self.held.assert_not_called()
        self.release.assert_not_called()
        self.assertEqual(self.fake.calls, [])
        with self.assertRaises(PhysicalError) as caught:
            await self.ctrl.drag(
                self.START, self.END, dry_run=True, expected_window_id="win32:0",
            )
        self.assertEqual(caught.exception.kind, ErrorKind.INVALID_ARGS)
        self.assertEqual(caught.exception.delivery, "not_sent")
        self.probe.assert_not_called()
        self.backend.assert_not_called()


class TestHidHotkeyDragExpectedWindowIdentity(unittest.IsolatedAsyncioTestCase):
    START = {"x": 1000 / 32767, "y": 2000 / 32767}
    END = {"x": 8000 / 32767, "y": 9000 / 32767}

    def _controller(self, transport):
        from dsh_physical.hid import HidConfig, HidController

        return HidController(HidConfig(key_interval_ms=0), transport=transport)

    async def asyncSetUp(self):
        self.patches = ExitStack()
        self.addCleanup(self.patches.close)
        self.patches.enter_context(patch.object(dsh_input.sys, "platform", "win32"))
        self.actual = ["win32:100"]
        self.probe = self.patches.enter_context(patch.object(
            dsh_input, "_foreground_window_id",
            side_effect=lambda **kwargs: self.actual[0],
        ))

    def _cases(self):
        return (
            ("press_hotkey", (["ctrl", "s"],), {}),
            ("drag", (self.START, self.END), {}),
            ("drag", (self.START, self.END), {"modifiers": ["ctrl"]}),
        )

    async def test_initial_mismatch_never_opens_or_attempts_a_write(self):
        self.actual[0] = "win32:200"
        for method, args, kwargs in self._cases():
            with self.subTest(method=method, kwargs=kwargs):
                transport = FakeHidTransport()
                ctrl = self._controller(transport)
                with self.assertRaises(PhysicalError) as caught:
                    await getattr(ctrl, method)(
                        *args, **kwargs, expected_window_id="win32:100",
                    )
                self.assertEqual(caught.exception.kind, ErrorKind.INVALID_STATE)
                self.assertEqual(caught.exception.delivery, "not_sent")
                self.assertEqual(transport.written, [])
                self.assertEqual(transport.write_attempts, 0)
                self.assertEqual(transport.flush_attempts, 0)
                self.assertFalse(transport._open)

    async def test_hotkey_writer_guard_mismatch_after_open_attempts_no_write(self):
        threads = []
        ctrl = None

        def probe(**kwargs):
            if ctrl is not None and threads:
                self.assertTrue(ctrl._get_lock().locked())
            threads.append(threading.get_ident())
            return "win32:100" if len(threads) == 1 else "win32:200"

        self.probe.side_effect = probe
        transport = FakeHidTransport()
        ctrl = self._controller(transport)
        caller = threading.get_ident()
        with self.assertRaises(PhysicalError) as caught:
            await ctrl.press_hotkey(["ctrl", "s"], expected_window_id="win32:100")
        self.assertEqual(caught.exception.kind, ErrorKind.INVALID_STATE)
        self.assertEqual(caught.exception.delivery, "not_sent")
        self.assertTrue(transport._open)
        self.assertEqual(transport.written, [])
        self.assertEqual(transport.write_attempts, 0)
        self.assertEqual(threads[0], caller)
        self.assertNotEqual(threads[1], caller)

    async def test_hotkey_success_guards_action_on_writer_and_release_is_unguarded(self):
        from dsh_physical.hid import hotkey_frames

        transport = FakeHidTransport()
        ctrl = self._controller(transport)
        events = []
        caller = threading.get_ident()
        original_open = transport.open
        original_write = transport.write
        original_probe = self.probe.side_effect

        def probe(**kwargs):
            if events:
                self.assertTrue(ctrl._get_lock().locked())
            events.append(("guard", threading.get_ident(), kwargs["delivery"]))
            return original_probe(**kwargs)

        def open_device():
            events.append(("open", threading.get_ident(), None))
            original_open()

        def write(frame):
            events.append(("write", threading.get_ident(), frame))
            original_write(frame)

        self.probe.side_effect = probe
        transport.open = open_device
        transport.write = write
        result = await ctrl.press_hotkey(["ctrl", "s"], expected_window_id="win32:100")
        frames = hotkey_frames(["ctrl", "s"])
        self.assertEqual(transport.written, frames)
        self.assertEqual(result["frames_sent"], 2)
        self.assertEqual([event[0] for event in events],
                         ["guard", "open", "guard", "write", "write"])
        guards = [event for event in events if event[0] == "guard"]
        self.assertEqual([event[2] for event in guards], ["not_sent", "not_sent"])
        self.assertEqual(guards[0][1], caller)
        for index, event in enumerate(events):
            if event[0] == "guard" and index > 0:
                self.assertEqual(events[index + 1][0], "write")
                self.assertEqual(events[index + 1][1], event[1])
        self.assertTrue(all(thread != caller for event, thread, _ in events if event != "guard"))

    async def test_hotkey_partial_action_write_failure_releases_without_replay_or_not_sent(self):
        transport = FakeHidTransport(fail_writes=(1,))
        ctrl = self._controller(transport)
        response = await safe_call(lambda: ctrl.press_hotkey(
            ["ctrl", "s"], expected_window_id="win32:100",
        ))()
        self.assertEqual(response["status"], "failure")
        self.assertEqual(response["error"]["kind"], "internal_error")
        self.assertNotIn("delivery", response["error"])
        self.assertEqual(transport.write_attempts, 2)
        self.assertEqual(ctrl._frames_sent, 1)
        self.assertEqual(len(transport.written), 2)
        self.assertEqual(self.probe.call_count, 2, "release must not probe identity again")

    async def test_drag_success_guards_every_action_frame_on_writer(self):
        from dsh_physical.hid import (
            BTN_LEFT, MOD_LCTRL, abs_mouse_frame, kb_frame, kb_release_frame,
        )

        transport = FakeHidTransport()
        ctrl = self._controller(transport)
        events = []
        caller = threading.get_ident()
        original_open = transport.open
        original_write = transport.write
        original_probe = self.probe.side_effect

        def probe(**kwargs):
            if events:
                self.assertTrue(ctrl._get_lock().locked())
            events.append(("guard", threading.get_ident(), kwargs["delivery"]))
            return original_probe(**kwargs)

        def open_device():
            events.append(("open", threading.get_ident(), None))
            original_open()

        def write(frame):
            events.append(("write", threading.get_ident(), frame))
            original_write(frame)

        self.probe.side_effect = probe
        transport.open = open_device
        transport.write = write
        result = await ctrl.drag(
            self.START, self.END, modifiers=["ctrl"], expected_window_id="win32:100",
        )
        held = kb_frame(MOD_LCTRL, [])
        start = abs_mouse_frame(0, 1000, 2000)
        down = abs_mouse_frame(BTN_LEFT, 1000, 2000)
        moved = abs_mouse_frame(BTN_LEFT, 8000, 9000)
        release_end = abs_mouse_frame(0, 8000, 9000)
        released = kb_release_frame()
        self.assertEqual(transport.written, [held, start, down, moved, release_end, released])
        self.assertEqual(result["frames_sent"], 6)
        self.assertEqual([event[0] for event in events], [
            "guard", "open", "guard", "write", "guard", "write",
            "guard", "write", "guard", "write", "write", "write",
        ])
        guards = [event for event in events if event[0] == "guard"]
        self.assertEqual([event[2] for event in guards],
                         ["not_sent", "not_sent", None, None, None])
        self.assertEqual(guards[0][1], caller)
        self.assertTrue(all(thread != caller for _, thread, _ in guards[1:]))
        for index, event in enumerate(events):
            if event[0] == "guard" and index > 0:
                self.assertEqual(events[index + 1][0], "write")
                self.assertEqual(events[index + 1][1], event[1])
        self.assertTrue(all(thread != caller for event, thread, _ in events if event != "guard"))

    async def test_drag_late_mismatch_releases_only_without_replay_or_false_not_sent(self):
        from dsh_physical.hid import (
            BTN_LEFT, MOD_LCTRL, abs_mouse_frame, kb_frame, kb_release_frame,
        )

        self.probe.side_effect = [
            "win32:100", "win32:100", "win32:100", "win32:100", "win32:200",
        ]
        transport = FakeHidTransport()
        ctrl = self._controller(transport)
        with self.assertRaises(PhysicalError) as caught:
            await ctrl.drag(
                self.START, self.END, modifiers=["ctrl"],
                expected_window_id="win32:100",
            )
        self.assertEqual(caught.exception.kind, ErrorKind.INVALID_STATE)
        self.assertIsNone(caught.exception.delivery)
        self.assertEqual(transport.written, [
            kb_frame(MOD_LCTRL, []),
            abs_mouse_frame(0, 1000, 2000),
            abs_mouse_frame(BTN_LEFT, 1000, 2000),
            abs_mouse_frame(0, 1000, 2000),
            kb_release_frame(),
        ])
        self.assertEqual(transport.write_attempts, 5)
        self.assertEqual(ctrl._frames_sent, 5)
        self.assertIsNone(self.probe.call_args.kwargs["delivery"])

    async def test_dry_run_validates_syntax_without_probe_open_or_write(self):
        for method, args, kwargs in self._cases():
            with self.subTest(method=method, kwargs=kwargs):
                transport = FakeHidTransport()
                ctrl = self._controller(transport)
                result = await getattr(ctrl, method)(
                    *args, **kwargs, dry_run=True, expected_window_id="win32:100",
                )
                self.assertEqual(result["frames_sent"], 0)
                self.probe.assert_not_called()
                self.assertEqual(transport.written, [])
                self.assertEqual(transport.write_attempts, 0)
                self.assertEqual(transport.flush_attempts, 0)
                self.assertFalse(transport._open)
                with self.assertRaises(PhysicalError) as caught:
                    await getattr(ctrl, method)(
                        *args, **kwargs, dry_run=True, expected_window_id="win32:0",
                    )
                self.assertEqual(caught.exception.kind, ErrorKind.INVALID_ARGS)
                self.assertEqual(caught.exception.delivery, "not_sent")
                self.probe.assert_not_called()
                self.assertEqual(transport.write_attempts, 0)
                self.assertFalse(transport._open)

    async def test_non_windows_live_identity_rejects_before_probe_open_or_write(self):
        with patch.object(dsh_input.sys, "platform", "linux"):
            for method, args, kwargs in self._cases():
                with self.subTest(method=method, kwargs=kwargs):
                    transport = FakeHidTransport()
                    with self.assertRaises(PhysicalError) as caught:
                        await getattr(self._controller(transport), method)(
                            *args, **kwargs, expected_window_id="win32:100",
                        )
                    self.assertEqual(caught.exception.kind, ErrorKind.INVALID_ARGS)
                    self.assertEqual(caught.exception.delivery, "not_sent")
                    self.probe.assert_not_called()
                    self.assertEqual(transport.written, [])
                    self.assertEqual(transport.write_attempts, 0)
                    self.assertFalse(transport._open)


class TestHotkeyDragRouteExpectedWindowIdentity(unittest.IsolatedAsyncioTestCase):
    def _request_cases(self):
        return (
            ("press_hotkey", HotkeyRequest, {"keys": ["ctrl", "s"]}, press_hotkey_route),
            ("drag_mouse", DragRequest, {
                "start": {"x": 0.2, "y": 0.3}, "end": {"x": 0.8, "y": 0.9},
            }, drag_mouse_route),
        )

    def test_request_models_accept_legal_bounded_and_omitted_identity(self):
        for name, model, params, _route in self._request_cases():
            with self.subTest(verb=name):
                self.assertIsNone(model(**params).expected_window_id)
                identity = "win32:" + "1" * 26
                self.assertEqual(model(**params, expected_window_id=identity).expected_window_id,
                                 identity)

    def test_request_models_reject_malformed_oversized_and_non_string_identity(self):
        invalid = (
            100, True, "", "win32:", "win32:0", "win32:-1", "win32:+1",
            "win32:1.0", "win32: 1", "win32:١", "hwnd:100", "win32:1\n",
            "win32:" + "1" * 27,
        )
        for name, model, params, _route in self._request_cases():
            for value in invalid:
                with self.subTest(verb=name, value=value):
                    with self.assertRaises(ValidationError):
                        model(**params, expected_window_id=value)

    async def test_routes_forward_identity_and_preserve_legacy_omission(self):
        start = {"x": 0.2, "y": 0.3}
        end = {"x": 0.8, "y": 0.9}
        ctrl = SimpleNamespace(
            press_hotkey=AsyncMock(return_value={"pressed": ["ctrl", "s"]}),
            drag=AsyncMock(return_value={"moved": True}),
        )

        async def remap(_display_idx, x, y):
            return x, y, None

        with patch.object(dsh_routes, "_get", return_value=ctrl), \
             patch.object(dsh_routes, "_host_remap", new=AsyncMock(side_effect=remap)):
            for surface in (None, "host:0"):
                await press_hotkey_route(HotkeyRequest(
                    keys=["ctrl", "s"], surface=surface, expected_window_id="win32:100",
                ))
                await drag_mouse_route(DragRequest(
                    start=start, end=end, surface=surface,
                    expected_window_id="win32:100",
                ))
            await press_hotkey_route(HotkeyRequest(keys=["ctrl", "s"]))
            await drag_mouse_route(DragRequest(start=start, end=end))

        hotkey_with_identity = call(
            ["ctrl", "s"], dry_run=False, expected_effective_keys=None,
            expected_window_id="win32:100",
        )
        drag_with_identity = call(
            start, end, dry_run=False, expected_window_id="win32:100",
        )
        self.assertEqual(ctrl.press_hotkey.await_args_list, [
            hotkey_with_identity, hotkey_with_identity,
            call(["ctrl", "s"], dry_run=False, expected_effective_keys=None),
        ])
        self.assertEqual(ctrl.drag.await_args_list, [
            drag_with_identity, drag_with_identity, call(start, end, dry_run=False),
        ])

    async def test_android_host_identity_rejects_before_controller_lookup(self):
        android = SimpleNamespace(key=Mock(), drag=Mock())
        run_android = AsyncMock(return_value={"ok": True})
        with patch.object(dsh_routes, "_android_ctrl", return_value=android) as lookup, \
             patch.object(dsh_routes, "_run_android", new=run_android), \
             patch.object(dsh_routes, "_get") as host_lookup:
            for name, model, params, route in self._request_cases():
                with self.subTest(verb=name):
                    response = await route(model(
                        **params, surface="android:test-device",
                        expected_window_id="win32:100",
                    ))
                    self.assertEqual(response["status"], "failure")
                    self.assertEqual(response["error"]["kind"], "invalid_args")
                    self.assertEqual(response["error"]["delivery"], "not_sent")
        lookup.assert_not_called()
        host_lookup.assert_not_called()
        run_android.assert_not_awaited()
        android.key.assert_not_called()
        android.drag.assert_not_called()

    def _hid_request_cases(self):
        return (
            ("hid/hotkey", dsh_routes.HidHotkeyRequest, {"keys": ["ctrl", "s"]}, dsh_routes.hid_hotkey),
            ("hid/drag", dsh_routes.HidDragRequest, {
                "start": {"x": 0.2, "y": 0.3}, "end": {"x": 0.8, "y": 0.9},
            }, dsh_routes.hid_drag),
        )

    def test_hid_request_models_accept_legal_bounded_and_omitted_identity(self):
        for name, model, params, _route in self._hid_request_cases():
            with self.subTest(verb=name):
                self.assertIsNone(model(**params).expected_window_id)
                identity = "win32:" + "1" * 26
                self.assertEqual(model(**params, expected_window_id=identity).expected_window_id,
                                 identity)

    def test_hid_request_models_reject_malformed_oversized_and_non_string_identity(self):
        invalid = (
            100, True, "", "win32:", "win32:0", "win32:-1", "win32:+1",
            "win32:1.0", "win32: 1", "win32:١", "hwnd:100", "win32:1\n",
            "win32:" + "1" * 27,
        )
        for name, model, params, _route in self._hid_request_cases():
            for value in invalid:
                with self.subTest(verb=name, value=value):
                    with self.assertRaises(ValidationError):
                        model(**params, expected_window_id=value)

    async def test_hid_routes_forward_identity_and_preserve_legacy_omission(self):
        start = {"x": 0.2, "y": 0.3}
        end = {"x": 0.8, "y": 0.9}
        ctrl = SimpleNamespace(
            press_hotkey=AsyncMock(return_value={"pressed": ["ctrl", "s"]}),
            drag=AsyncMock(return_value={"frames_sent": 4}),
        )
        with patch.object(dsh_routes, "_hid_ctrl", return_value=ctrl):
            for _name, model, params, route in self._hid_request_cases():
                await route(model(**params, expected_window_id="win32:100"))
                await route(model(**params))
        self.assertEqual(ctrl.press_hotkey.await_args_list, [
            call(["ctrl", "s"], dry_run=False, expected_window_id="win32:100"),
            call(["ctrl", "s"], dry_run=False),
        ])
        self.assertEqual(ctrl.drag.await_args_list, [
            call(start, end, dry_run=False, expected_window_id="win32:100"),
            call(start, end, dry_run=False),
        ])

    async def test_health_preserves_expected_window_identity_capability(self):
        controllers = {
            "input": SimpleNamespace(),
            "screen": SimpleNamespace(get_screen_size=AsyncMock(
                return_value={"width": 1920, "height": 1080},
            )),
            "window": SimpleNamespace(method=Mock(return_value="uia")),
            "config": SimpleNamespace(
                funnel=SimpleNamespace(
                    l1_backend="uia", l2_backend="ocr", l3_backend="remote-openai",
                    arbitration_enabled=True,
                ),
                screenshot=SimpleNamespace(transport="png"),
                auth=AuthConfig(enable_pid_attestation=False, dispatch_fencing=False),
            ),
        }
        with patch.object(dsh_routes, "_controllers", controllers), \
             patch.object(dsh_routes, "_surfaces_report", new=AsyncMock(return_value=[])), \
             patch.object(dsh_routes, "_hardware_faces", return_value={}), \
             patch.object(dsh_routes, "_pixel_domain_face", return_value={}):
            response = await dsh_routes.health()
        self.assertEqual(response["status"], "success")
        self.assertIs(
            response["data"]["execution_features"]["expected_window_identity"], True,
        )
        self.assertFalse(response["data"]["dispatch_fencing"])
        self.assertIsNone(response["data"]["dispatch_fence_epoch"])


if __name__ == "__main__":
    unittest.main()
