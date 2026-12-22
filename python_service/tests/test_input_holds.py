"""Bounded cross-action input holds must be explicit, leased, and recoverable."""
import asyncio
import sys
import time
import unittest
from contextlib import ExitStack
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

_SVC_ROOT = str(Path(__file__).resolve().parents[1])
if _SVC_ROOT not in sys.path:
    sys.path.insert(0, _SVC_ROOT)

from dsh_physical import input as dsh_input
from dsh_physical.config import ActionConfig
from dsh_physical.errors import ErrorKind, PhysicalError


class FakeInput:
    def __init__(self, *, fail=()):
        self.calls = []
        self.fail = set(fail)
        self.keyboardMapping = {key: key for key in (
            "ctrl", "win", "command", "alt", "shift", "f4", "backspace", *"abcdefghijklmnopqrstuvwxyz",
        )}
        self.platformModule = self

    def _call(self, name, *args):
        self.calls.append((name, args))
        if name in self.fail:
            raise RuntimeError(f"{name} failed")

    def size(self):
        return SimpleNamespace(width=1000, height=1000)

    def keyDown(self, key):
        self._call("keyDown", key)

    def keyUp(self, key):
        self._call("keyUp", key)

    def _keyDown(self, key):
        self._call("keyDown", key)

    def _keyUp(self, key):
        self._call("keyUp", key)

    def mouseDown(self, *args, **kwargs):
        self._call("mouseDown", kwargs.get("button", "left"))

    def mouseUp(self, *args, **kwargs):
        self._call("mouseUp", kwargs.get("button", "left"))

    def moveTo(self, *args, **kwargs):
        self._call("moveTo")

    def click(self, *args, **kwargs):
        self._call("click", kwargs.get("button", "left"))

    def failSafeCheck(self):
        self._call("failSafeCheck")


class TestInputHolds(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.stack = ExitStack()
        self.addCleanup(self.stack.close)
        self.stack.enter_context(patch.object(dsh_input, "_io_lock", asyncio.Lock()))
        self.fake = FakeInput()
        self.stack.enter_context(patch.object(dsh_input, "_get_pyautogui", return_value=self.fake))
        # Windows Unicode dispatch bypasses pyautogui. Keep the modifier
        # exercise local even if this test runs on an interactive desktop.
        self.unicode = self.stack.enter_context(patch.object(
            dsh_input, "_type_unicode", create=True, side_effect=lambda text: len(text.encode("utf-16-le"))
        ))
        self.stack.enter_context(patch.object(dsh_input, "sys", SimpleNamespace(platform="linux")))
        self.real_monotonic = time.monotonic
        self.now = 100.0
        # ``dsh_input.time`` normally points at the process-wide ``time``
        # module. Patching its monotonic attribute directly also changes the
        # clock used by asyncio's event loop, which can freeze sleeps on
        # Windows. Give the controller a small clock facade so its synthetic
        # lease time stays isolated from the runner clock.
        self.clock = SimpleNamespace(monotonic=lambda: self.now, sleep=time.sleep)
        self.stack.enter_context(patch.object(dsh_input, "time", self.clock))
        self.ctrl = dsh_input.InputController(ActionConfig(pause_after_action_ms=0))

    async def asyncTearDown(self):
        await self.ctrl.release_all_holds("test_cleanup")

    async def test_key_hold_survives_wait_until_leased_release(self):
        down = await self.ctrl.hold_key("ALT", ttl_ms=30_000)
        self.now += 5.0
        self.assertEqual(await self.ctrl.active_holds(), [{
            "hold_id": down["hold_id"], "kind": "key", "target": "alt",
            "ttl_ms": 30_000, "remaining_ms": 25_000,
        }])
        self.assertEqual(self.fake.calls, [("keyDown", ("alt",))])
        released = await self.ctrl.release_hold(down["hold_id"])
        self.assertTrue(released["released"])
        self.assertEqual(released["reason"], "explicit")
        self.assertEqual(self.fake.calls[-1], ("keyUp", ("alt",)))
        self.assertEqual(await self.ctrl.active_holds(), [])
        await self.ctrl.release_hold(down["hold_id"])
        self.assertEqual(len(self.fake.calls), 2, "a consumed lease must not release twice")

    async def test_mouse_hold_survives_move_until_leased_release(self):
        down = await self.ctrl.hold_mouse("right", ttl_ms=30_000)
        await self.ctrl.move(0.4, 0.6)
        self.assertNotIn(("mouseUp", ("right",)), self.fake.calls)
        await self.ctrl.release_hold(down["hold_id"])
        self.assertEqual(self.fake.calls[-1], ("mouseUp", ("right",)))

    async def test_invalid_hold_arguments_dispatch_nothing(self):
        cases = (
            (self.ctrl.hold_key, ("not-a-key",), ErrorKind.UNKNOWN_KEY),
            (self.ctrl.hold_key, ("alt", 0), ErrorKind.INVALID_ARGS),
            (self.ctrl.hold_key, ("alt", 120_001), ErrorKind.INVALID_ARGS),
            (self.ctrl.hold_key, ("alt", True), ErrorKind.INVALID_ARGS),
            (self.ctrl.hold_key, ("alt", 1000.5), ErrorKind.INVALID_ARGS),
            (self.ctrl.hold_mouse, ("middle", 0), ErrorKind.INVALID_ARGS),
            (self.ctrl.hold_mouse, ("left", 120_001), ErrorKind.INVALID_ARGS),
        )
        for method, args, expected_kind in cases:
            with self.subTest(method=method.__name__, args=args):
                with self.assertRaises(PhysicalError) as caught:
                    await method(*args)
                self.assertEqual(caught.exception.kind, expected_kind)
        self.assertEqual(self.fake.calls, [])
        self.assertEqual(await self.ctrl.active_holds(), [])

    async def test_unknown_or_mismatched_lease_dispatches_nothing(self):
        down = await self.ctrl.hold_key("shift")
        before = list(self.fake.calls)
        for hold_id in (None, "", "hold_not_real", down["hold_id"] + "0"):
            with self.subTest(hold_id=hold_id):
                with self.assertRaises(PhysicalError) as caught:
                    await self.ctrl.release_hold(hold_id)
                self.assertEqual(caught.exception.kind, ErrorKind.INVALID_ARGS)
        self.assertEqual(self.fake.calls, before)
        self.assertEqual(len(await self.ctrl.active_holds()), 1)

    async def test_duplicate_physical_target_and_capacity_are_rejected_before_dispatch(self):
        first = await self.ctrl.hold_key("alt")
        before = list(self.fake.calls)
        with self.assertRaises(PhysicalError):
            await self.ctrl.hold_key("ALT")
        self.assertEqual(self.fake.calls, before)
        for index in range(7):
            await self.ctrl.hold_key(chr(ord("a") + index))
        before = list(self.fake.calls)
        with self.assertRaises(PhysicalError):
            await self.ctrl.hold_mouse("left")
        self.assertEqual(self.fake.calls, before)
        self.assertEqual(len(await self.ctrl.active_holds()), 8)
        await self.ctrl.release_hold(first["hold_id"])

    async def test_expiry_releases_and_consumes_lease(self):
        down = await self.ctrl.hold_key("ctrl", ttl_ms=1000)
        self.now += 1.0
        self.assertEqual(await self.ctrl.active_holds(), [])
        self.assertEqual(self.fake.calls[-1], ("keyUp", ("ctrl",)))
        before = list(self.fake.calls)
        self.assertFalse((await self.ctrl.release_hold(down["hold_id"]))["released"])
        self.assertEqual(self.fake.calls, before)

    async def test_expiry_releases_without_a_followup_action(self):
        with patch.object(dsh_input.time, "monotonic", side_effect=self.real_monotonic):
            await self.ctrl.hold_key("alt", ttl_ms=10)
            await asyncio.sleep(0.05)
            self.assertEqual(await self.ctrl.active_holds(), [])
        self.assertEqual(self.fake.calls[-1], ("keyUp", ("alt",)))

    async def test_release_all_cleans_every_hold_and_is_idempotent(self):
        key = await self.ctrl.hold_key("shift")
        mouse = await self.ctrl.hold_mouse("middle")
        result = await self.ctrl.release_all_holds()
        self.assertEqual(result["released"], 2)
        self.assertEqual(result["hold_ids"], {key["hold_id"], mouse["hold_id"]})
        self.assertEqual(await self.ctrl.active_holds(), [])
        self.assertEqual((await self.ctrl.release_all_holds())["released"], 0)

    async def test_release_all_reason_matches_public_64_character_bound(self):
        down = await self.ctrl.hold_key("alt")
        before = list(self.fake.calls)
        with self.assertRaises(PhysicalError) as caught:
            await self.ctrl.release_all_holds("x" * 65)
        self.assertEqual(caught.exception.kind, ErrorKind.INVALID_ARGS)
        self.assertEqual(self.fake.calls, before)
        self.assertEqual([row["hold_id"] for row in await self.ctrl.active_holds()], [down["hold_id"]])
        result = await self.ctrl.release_all_holds("x" * 64)
        self.assertEqual(result["released"], 1)
        self.assertEqual(result["reason"], "x" * 64)
        self.assertEqual(self.fake.calls[-1], ("keyUp", ("alt",)))

    async def test_failed_down_or_release_is_not_reported_as_held_or_released(self):
        self.fake.fail.add("keyDown")
        with self.assertRaises(PhysicalError):
            await self.ctrl.hold_key("alt")
        self.assertEqual(await self.ctrl.active_holds(), [])
        self.fake.fail.clear()
        down = await self.ctrl.hold_key("alt")
        self.fake.fail.add("keyUp")
        with self.assertRaises(PhysicalError):
            await self.ctrl.release_hold(down["hold_id"])
        active = await self.ctrl.active_holds()
        self.assertEqual(len(active), 1)
        self.assertEqual(active[0]["remaining_ms"], 30_000)
        self.fake.fail.clear()
        self.assertTrue((await self.ctrl.release_hold(down["hold_id"]))["released"])

    async def test_held_modifier_is_visible_to_dispatch_guard_before_hotkey(self):
        await self.ctrl.hold_key("alt")
        observed = []

        async def guard(keys):
            observed.append(list(keys))

        await self.ctrl.press_hotkey(["f4"], before_dispatch=guard)
        self.assertEqual(observed, [["alt", "f4"]])
        self.assertIn(("keyDown", ("f4",)), self.fake.calls)
        self.assertNotIn(("keyUp", ("alt",)), self.fake.calls)

    async def test_rejected_effective_hotkey_never_dispatches(self):
        await self.ctrl.hold_key("alt")

        async def guard(keys):
            raise PhysicalError(ErrorKind.UNAUTHORIZED, "alt+f4 denied")

        before = list(self.fake.calls)
        with self.assertRaises(PhysicalError):
            await self.ctrl.press_hotkey(["f4"], before_dispatch=guard)
        self.assertEqual(self.fake.calls, before)
        self.assertEqual(len(await self.ctrl.active_holds()), 1)

    async def test_click_does_not_release_a_held_left_button(self):
        await self.ctrl.hold_mouse("left")
        before = list(self.fake.calls)
        with self.assertRaises(PhysicalError) as caught:
            await self.ctrl.click(0.5, 0.5, "left")
        self.assertEqual(caught.exception.kind, ErrorKind.INVALID_STATE)
        self.assertEqual(self.fake.calls, before)
        self.assertEqual(len(await self.ctrl.active_holds()), 1)

    async def test_clear_first_modifier_matrix_is_platform_specific(self):
        cases = (
            ("linux", "alt"),
            ("linux", "shift"),
            ("linux", "cmd"),
            ("win32", "alt"),
            ("win32", "shift"),
            ("win32", "cmd"),
            ("darwin", "ctrl"),
            ("darwin", "alt"),
            ("darwin", "shift"),
        )
        for platform, modifier in cases:
            with self.subTest(platform=platform, modifier=modifier):
                with patch.object(dsh_input, "sys", SimpleNamespace(platform=platform)):
                    down = await self.ctrl.hold_key(modifier)
                    before = list(self.fake.calls)
                    try:
                        with self.assertRaises(PhysicalError) as caught:
                            await self.ctrl.type_text("replacement", clear_first=True)
                        self.assertEqual(caught.exception.kind, ErrorKind.INVALID_STATE)
                        self.assertEqual(caught.exception.delivery, "not_sent")
                        self.assertEqual(self.fake.calls, before)
                        self.assertEqual([row["hold_id"] for row in await self.ctrl.active_holds()], [down["hold_id"]])
                    finally:
                        await self.ctrl.release_hold(down["hold_id"])

    async def test_clear_first_platform_modifier_matrix_preserves_hold(self):
        for platform, modifier in (("linux", "ctrl"), ("win32", "ctrl")):
            with self.subTest(platform=platform, modifier=modifier):
                with patch.object(dsh_input, "sys", SimpleNamespace(platform=platform)):
                    down = await self.ctrl.hold_key(modifier)
                    self.fake.calls.clear()
                    try:
                        result = await self.ctrl.type_text("replacement", clear_first=True)
                        self.assertEqual(result["typed_chars"], 11)
                        if platform == "win32":
                            self.unicode.assert_called_once_with("replacement")
                        else:
                            self.unicode.assert_not_called()
                        self.assertNotIn(("keyDown", (modifier,)), self.fake.calls)
                        self.assertNotIn(("keyUp", (modifier,)), self.fake.calls)
                        self.assertIn(("keyDown", ("backspace",)), self.fake.calls)
                        self.assertEqual([row["hold_id"] for row in await self.ctrl.active_holds()], [down["hold_id"]])
                    finally:
                        await self.ctrl.release_hold(down["hold_id"])

    async def test_modified_click_preserves_a_held_modifier(self):
        await self.ctrl.hold_key("ctrl")
        await self.ctrl.click(0.5, 0.5, "left", modifiers=["ctrl"])
        self.assertNotIn(("keyUp", ("ctrl",)), self.fake.calls)
        self.assertEqual(self.fake.calls.count(("keyDown", ("ctrl",))), 1)
        self.assertIn(("mouseDown", ("left",)), self.fake.calls)
        self.assertIn(("mouseUp", ("left",)), self.fake.calls)

    async def test_clear_first_type_preserves_a_held_modifier(self):
        await self.ctrl.hold_key("ctrl")
        await self.ctrl.type_text("replacement", clear_first=True)
        self.assertNotIn(("keyUp", ("ctrl",)), self.fake.calls)
        self.assertEqual(self.fake.calls.count(("keyDown", ("ctrl",))), 1)

    async def test_expiry_retries_after_a_transient_release_failure(self):
        async def dispatch(func, *args, _release=False, **kwargs):
            # Keep this expiry-state test independent from hosted runner
            # executor contention.  Executor cancellation and queue behavior
            # have dedicated coverage elsewhere in the service tests.
            return func(*args, **kwargs)

        with patch.object(dsh_input.time, "monotonic", side_effect=self.real_monotonic), \
                patch.object(dsh_input, "_run_in_executor", side_effect=dispatch):
            # Give the hosted Windows event loop enough room to schedule the
            # expiry task before asserting its first release attempt.
            await self.ctrl.hold_key("alt", ttl_ms=100)
            self.fake.fail.add("keyUp")
            # Wait for the first failed release instead of assuming a fixed
            # event-loop turn. Hosted Windows runners can delay the expiry
            # task under the full service inventory.
            for _ in range(500):
                if ("keyUp", ("alt",)) in self.fake.calls:
                    break
                await asyncio.sleep(0.01)
            self.assertIn(("keyUp", ("alt",)), self.fake.calls)
            self.fake.fail.clear()
            for _ in range(500):
                if not self.ctrl._holds and not self.ctrl._hold_expiry_tasks:
                    break
                await asyncio.sleep(0.02)
            self.assertEqual(self.ctrl._holds, {})
            self.assertEqual(self.ctrl._hold_expiry_tasks, {})

    async def test_release_all_continues_past_an_expired_lease_failure(self):
        expired = await self.ctrl.hold_key("alt", ttl_ms=1000)
        healthy = await self.ctrl.hold_key("shift")
        self.now += 1.0
        original_release = self.ctrl._release_hold_locked

        async def release_except_expired(hold, reason):
            if hold.hold_id == expired["hold_id"]:
                raise PhysicalError(ErrorKind.INTERNAL_ERROR, "transient release failure")
            return await original_release(hold, reason)

        with patch.object(self.ctrl, "_release_hold_locked", side_effect=release_except_expired):
            with self.assertRaises(PhysicalError):
                await self.ctrl.release_all_holds("cleanup")
            self.assertEqual(list(self.ctrl._holds), [expired["hold_id"]])
        self.assertIn(("keyUp", ("shift",)), self.fake.calls)
        self.assertEqual(healthy["target"], "shift")

    async def test_text_rejects_a_held_non_modifier_before_dispatch(self):
        await self.ctrl.hold_key("a")
        before = list(self.fake.calls)
        with self.assertRaises(PhysicalError) as caught:
            await self.ctrl.type_text("a")
        self.assertEqual(caught.exception.kind, ErrorKind.INVALID_STATE)
        self.assertEqual(self.fake.calls, before)

    async def test_clear_first_rejects_a_held_backspace_before_dispatch(self):
        await self.ctrl.hold_key("backspace")
        before = list(self.fake.calls)
        with self.assertRaises(PhysicalError) as caught:
            await self.ctrl.type_text("replacement", clear_first=True)
        self.assertEqual(caught.exception.kind, ErrorKind.INVALID_STATE)
        self.assertEqual(self.fake.calls, before)

    async def test_drag_preserves_a_held_modifier_on_both_platform_paths(self):
        for platform in ("linux", "win32"):
            with self.subTest(platform=platform):
                await self.ctrl.release_all_holds("platform_probe")
                self.fake.calls.clear()
                await self.ctrl.hold_key("ctrl")
                with patch.object(dsh_input, "sys", SimpleNamespace(platform=platform)), \
                     patch.object(dsh_input, "_left_button_down", return_value=False, create=True), \
                     patch.object(dsh_input, "_release_left_button", create=True):
                    await self.ctrl.drag(
                        {"x": 0.2, "y": 0.2}, {"x": 0.8, "y": 0.8},
                        modifiers=["ctrl"],
                    )
                self.assertNotIn(("keyUp", ("ctrl",)), self.fake.calls)
                self.assertEqual(self.fake.calls.count(("keyDown", ("ctrl",))), 1)
                self.assertIn(("mouseDown", ("left",)), self.fake.calls)

    async def test_drag_rejects_a_held_left_button_before_dispatch(self):
        await self.ctrl.hold_mouse("left")
        before = list(self.fake.calls)
        with self.assertRaises(PhysicalError) as caught:
            await self.ctrl.drag({"x": 0.2, "y": 0.2}, {"x": 0.8, "y": 0.8})
        self.assertEqual(caught.exception.kind, ErrorKind.INVALID_STATE)
        self.assertEqual(self.fake.calls, before)

    async def test_ordinary_hotkey_rejects_late_held_modifier_before_dispatch(self):
        await self.ctrl.hold_key("alt")
        before = list(self.fake.calls)
        with self.assertRaises(PhysicalError) as caught:
            await self.ctrl.press_hotkey(["f4"], expected_effective_keys=["f4"])
        self.assertEqual(caught.exception.kind, ErrorKind.INVALID_STATE)
        self.assertEqual(caught.exception.delivery, "not_sent")
        self.assertEqual(self.fake.calls, before)

    async def test_ordinary_hotkey_snapshot_normalizes_key_aliases(self):
        result = await self.ctrl.press_hotkey(
            ["return"], dry_run=True, expected_effective_keys=["enter"],
        )
        self.assertEqual(result["pressed"], ["enter"])
        self.assertEqual(self.fake.calls, [])

    async def test_snapshot_rejects_unknown_keys_and_deduplicates_aliases(self):
        before = list(self.fake.calls)
        with self.assertRaises(PhysicalError) as caught:
            await self.ctrl.press_hotkey(["return"], expected_effective_keys=["not-a-key"])
        self.assertEqual(caught.exception.kind, ErrorKind.INVALID_STATE)
        self.assertEqual(caught.exception.delivery, "not_sent")
        self.assertEqual(self.fake.calls, before)
        result = await self.ctrl.press_hotkey(
            ["return"], dry_run=True, expected_effective_keys=["ENTER", "return"],
        )
        self.assertEqual(result["pressed"], ["enter"])
        self.assertEqual(self.fake.calls, before)

    async def test_atomic_hotkey_rechecks_effective_keys_after_frame_capture(self):
        from dsh_physical.atomic import run_atomic_action

        async def capture_with_late_hold(**_kwargs):
            await self.ctrl._dispatch_hold_down_locked(
                "key", "ctrl", "ctrl", "ctrl", 30_000, False,
            )
            return None, {}

        screen = SimpleNamespace(
            capture=capture_with_late_hold,
            wait_stable=unittest.mock.AsyncMock(return_value={"stable": True}),
        )
        with self.assertRaises(PhysicalError) as caught:
            await run_atomic_action(
                screen, self.ctrl, "press_hotkey", {"keys": ["v"]},
                expected_effective_keys=["v"],
            )
        self.assertEqual(caught.exception.kind, ErrorKind.INVALID_STATE)
        self.assertEqual(caught.exception.delivery, "not_sent")
        self.assertNotIn(("keyDown", ("v",)), self.fake.calls)
        screen.wait_stable.assert_not_awaited()

    async def test_atomic_hotkey_accepts_the_same_effective_key_set(self):
        from dsh_physical.atomic import run_atomic_action

        await self.ctrl.hold_key("ctrl")
        screen = SimpleNamespace(
            capture=unittest.mock.AsyncMock(return_value=(None, {})),
            wait_stable=unittest.mock.AsyncMock(return_value={"stable": True}),
        )
        result = await run_atomic_action(
            screen, self.ctrl, "press_hotkey", {"keys": ["v"]},
            expected_effective_keys=["v", "ctrl"],
        )
        self.assertEqual(result["receipt"]["pressed"], ["ctrl", "v"])
        self.assertNotIn(("keyUp", ("ctrl",)), self.fake.calls)

    async def test_dry_run_never_dispatches_or_creates_physical_hold_state(self):
        down = await self.ctrl.hold_key("alt", dry_run=True)
        self.assertIsNone(down["hold_id"])
        self.assertFalse(down["held"])
        self.assertTrue(down["dry_run"])
        self.assertEqual(self.fake.calls, [])
        self.assertEqual(await self.ctrl.active_holds(), [])

    async def test_audit_is_bounded_ordered_and_contains_lifecycle(self):
        down = await self.ctrl.hold_key("alt")
        await self.ctrl.release_hold(down["hold_id"])
        events = await self.ctrl.hold_audit()
        self.assertEqual([row["event"] for row in events], ["hold_acquired", "hold_released"])
        self.assertEqual([row["audit_seq"] for row in events], [1, 2])
        self.assertTrue(all(row["hold_id"] == down["hold_id"] for row in events))
        for index in range(130):
            await self.ctrl.hold_mouse("left", dry_run=True)
        events = await self.ctrl.hold_audit()
        self.assertEqual(len(events), 128)
        self.assertEqual(events[-1]["audit_seq"], 132)


if __name__ == "__main__":
    unittest.main()
