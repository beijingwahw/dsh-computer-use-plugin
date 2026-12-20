"""No global UIA, cursor, keyboard or real screen access."""

import asyncio
import sys
import threading
import unittest
from contextlib import nullcontext
from types import SimpleNamespace as NS
from unittest.mock import AsyncMock, Mock, patch

from PIL import Image
from pydantic import ValidationError

from dsh_physical import atomic, routes, screen
from dsh_physical import frame_control as fc
from dsh_physical import input as inp
from dsh_physical.config import ActionConfig, AppConfig, ScreenshotConfig
from dsh_physical.errors import PhysicalError
from dsh_physical.ui_tree import UIElement

SIZE = (600, 400)
WIN = "win32:41"
RECT = (230, 150, 370, 250)
ROOT = fc.WindowNode(41, 0, (0, 0, *SIZE), True)
BUTTON = fc.WindowNode(52, 41, RECT, True)
LAYOUT = fc.Layout(24, (ROOT, BUTTON))
ROUTE = fc.Receiver(41, 24, 52)
MATCH = fc.Control(ROUTE, "a" * 64)


def node(kind="Button", name="Open", enabled=True, parent=None, hwnd=52, ident=(4, 5)):
    return NS(
        ControlTypeName=kind + "Control",
        Name=name,
        IsEnabled=enabled,
        IsOffscreen=False,
        BoundingRectangle=NS(left=230, top=150, right=370, bottom=250),
        NativeWindowHandle=hwnd,
        GetRuntimeId=lambda: ident,
        GetParentControl=lambda: parent,
        ProcessId=24,
    )


class WindowsEvidence(unittest.TestCase):
    def setUp(self):
        self.root = node("Window", hwnd=41)
        self.button = node(parent=self.root)
        self.leaf = node("Text", parent=self.button)
        self.hit = Mock(return_value=self.leaf)
        self.ua = NS(UIAutomationInitializerInThread=nullcontext, ControlFromPoint=self.hit)
        for p in (
            patch.dict(sys.modules, uiautomation=self.ua),
            patch.object(fc, "ensure_process_dpi_awareness"),
            patch.object(fc, "receiver", return_value=ROUTE),
        ):
            p.start()
            self.addCleanup(p.stop)

    def test_all_interior_points_share_identity_and_complete_name(self):
        r = fc.observe(41, 300, 200, "open")
        self.assertIsInstance(r, fc.Control)
        self.assertNotIn("Open", repr(r))
        self.assertEqual(
            [a.args for a in self.hit.call_args_list],
            [(300, 200), (297, 200), (303, 200), (300, 197), (300, 203), (300, 200)],
        )
        self.assertEqual(r, fc.observe(41, 300, 200))
        self.button.Name = "Open extension"
        self.assertEqual(fc.observe(41, 300, 200, "Open"), "conflict")
        self.assertNotEqual(fc.observe(41, 300, 200), r)

    def test_no_crossing_disabled_or_wrong_control(self):
        for bad in (
            node(enabled=False, parent=self.button),
            node(parent=None),
            node(kind="Hyperlink", parent=self.root, ident=()),
            node(parent=self.root, name="Oреn"),
        ):
            self.hit.return_value = bad
            self.assertEqual(fc.observe(41, 300, 200, "Open"), "conflict")
        self.hit.return_value = self.leaf
        self.button.IsOffscreen = True
        self.assertEqual(fc.observe(41, 300, 200), "conflict")
        self.button.IsOffscreen = False
        self.assertEqual(fc.observe(41, 380, 200), "conflict")

    def test_unsupported_or_missing_is_distinct_from_conflicting(self):
        for leaf in (
            None,
            node("Text"),
            node("Document"),
            node("Edit", parent=self.button),
            node(name=""),
        ):
            self.hit.return_value = leaf
            self.assertIsNone(fc.observe(41, 300, 200))
        for alternate in (None, node("Text"), node(parent=self.root, ident=(5, 6))):
            self.hit.side_effect = [self.leaf] * 5 + [alternate]
            self.assertEqual(fc.observe(41, 300, 200), "conflict")
        self.hit.side_effect = None
        self.hit.return_value = self.leaf
        with patch.object(fc, "receiver", side_effect=[ROUTE, None]):
            self.assertEqual(fc.observe(41, 300, 200), "conflict")

    def test_selection_or_toggle_must_be_stable_and_known(self):
        for kind in ("RadioButton", "CheckBox", "TabItem"):
            control = node(kind, parent=self.root)
            state = NS(ToggleState=0, IsSelected=False)
            control.GetTogglePattern = Mock(return_value=state)
            control.GetSelectionItemPattern = Mock(return_value=state)
            self.hit.return_value = control
            before = fc.observe(41, 300, 200, "open")
            self.assertIsInstance(before, fc.Control)
            state.ToggleState = 1
            state.IsSelected = True
            after = fc.observe(41, 300, 200, "open")
            self.assertIsInstance(after, fc.Control)
            self.assertNotEqual(before, after)
            state.ToggleState = 2
            state.IsSelected = None
            self.assertEqual(fc.observe(41, 300, 200, "open"), "conflict")

    def test_frame_intersection_excludes_unrelated_windows(self):
        other = fc.WindowNode(80, 41, (0, 0, 300, 200), True)
        side = fc.Layout(24, (ROOT, other, BUTTON))
        with patch.object(fc, "layout", return_value=side):
            self.assertTrue(fc.Exposure(LAYOUT, side).matches(41, 300, 200))
            self.assertFalse(fc.Exposure(LAYOUT, side).matches(41, 299, 199))
            self.assertFalse(fc.Exposure(side, side).matches(42, 300, 200))
            for different in [
                None,
                fc.Layout(25, side.nodes),
                fc.Layout(24, (ROOT,)),
                fc.Layout(24, (ROOT, fc.WindowNode(52, 41, RECT, False))),
                fc.Layout(24, (ROOT, fc.WindowNode(77, 41, RECT, True))),
            ]:
                self.assertFalse(fc.Exposure(side, different).matches(41, 300, 200))
                self.assertFalse(fc.Exposure(different, side).matches(41, 300, 200))


class BoundFrame(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.screen = screen.ScreenCapture(ScreenshotConfig(transport="base64"))
        self.ctrl = inp.InputController(ActionConfig(pause_after_action_ms=0))
        self.ctrl._screen_size = SIZE
        self.ctrl.get_screen_size = AsyncMock(return_value=SIZE)
        self.screen.wait_stable = AsyncMock(return_value={"stable": True})
        self.image = Image.new("RGB", SIZE, "white")
        self.screen._capture_image = Mock(return_value=self.image)
        self.mouse = Mock()
        self.entry = UIElement(
            source="L2-ocr",
            role="text",
            name="Open",
            score=0.98,
            rect={"x": 0.45, "y": 0.475, "width": 0.1, "height": 0.05},
        )
        funnel = NS(l2=NS(extract=AsyncMock(return_value=([self.entry], None))))
        self.observe = Mock(return_value=MATCH)
        self.last = Mock(return_value=ROUTE)
        for p in [
            patch.dict(
                routes._controllers,
                screen=self.screen,
                input=self.ctrl,
                funnel=funnel,
                config=AppConfig(),
            ),
            patch.object(routes, "_control_backend_enabled", return_value=True),
            patch.object(fc, "layout", return_value=LAYOUT),
            patch.object(fc, "observe", self.observe),
            patch.object(fc, "receiver", self.last),
            patch.object(inp, "_assert_expected_window_id"),
            patch.object(inp, "_io_lock", asyncio.Lock()),
            patch.object(inp, "sys", NS(platform="win32")),
            patch.object(inp, "_get_pyautogui", return_value=self.mouse),
            patch.object(
                atomic,
                "list_displays",
                AsyncMock(
                    return_value=[
                        {
                            "name": "main",
                            "x": 0,
                            "y": 0,
                            "width": 600,
                            "height": 400,
                            "primary": True,
                        }
                    ]
                ),
            ),
        ]:
            p.start()
            self.addCleanup(p.stop)
        await self.snap()

    async def snap(self, window=41):
        _, info = await self.screen.capture(
            keep_frame=True, keep_evidence=True, capture_window=window
        )
        self.token = info["click_frame"]
        self.fid = info["frame_id"]
        self.assertNotIn("exposure", str(info))

    async def lookup(self, strict=True, window=WIN):
        r = await routes.frame_text(
            routes.FrameTextRequest(
                click_frame=self.token,
                keyword="Open",
                expected_window_id=window,
                require_control=strict,
            )
        )
        self.assertEqual(r["status"], "success", r)
        self.assertNotIn("Open", str(r))
        self.assertNotIn(MATCH.identity, str(r))
        return r["data"]

    async def dispatch(self, key, atomic_path=False, window=WIN):
        params = {"x": 0.5, "y": 0.5, "expected_click_frame": key, "expected_window_id": window}
        geo = {"width": 600, "height": 400}
        if atomic_path:
            return await atomic.run_atomic_action(
                self.screen, self.ctrl, "click_mouse", params, expected_geometry=geo
            )
        return await routes._click_mouse(routes.ClickRequest(**params, expected_geometry=geo))

    async def denied(self, key, atomic_path=False, window=WIN):
        with self.assertRaises(PhysicalError) as raised:
            await self.dispatch(key, atomic_path, window)
        self.assertEqual(raised.exception.delivery, "not_sent")
        self.mouse.click.assert_not_called()
        self.assertNotIn(key, self.screen._text_targets)

    async def test_strict_and_disabled_or_unavailable(self):
        self.observe.return_value = None
        result = await self.lookup()
        self.assertEqual(result["status"], "control_unavailable")
        self.assertNotIn("point", result)
        self.assertNotIn("control_check", await self.lookup(False))
        for failure in ("conflict", RuntimeError("provider")):
            self.observe.side_effect = [failure]
            self.assertEqual((await self.lookup(False))["status"], "control_conflict")
        self.observe.reset_mock(side_effect=True)
        with patch.object(routes, "_control_backend_enabled", return_value=False):
            self.assertEqual((await self.lookup())["status"], "control_unavailable")
            self.assertEqual((await self.lookup(False))["status"], "located")
        self.assertEqual((await self.lookup(window=None))["status"], "control_conflict")
        self.observe.assert_not_called()
        with self.assertRaises(ValidationError):
            routes.FrameTextRequest(click_frame=self.token, keyword="Open", require_control=1)

    async def test_exposure_is_scoped_and_evicted(self):
        fid = self.fid
        self.assertEqual((await self.lookup(window="win32:42"))["status"], "control_conflict")
        self.screen.MAX_CACHED_FRAMES = 1
        await self.snap(None)
        self.assertIsNone(self.screen.frame_exposure(fid))
        self.assertEqual((await self.lookup())["status"], "control_conflict")
        self.observe.assert_not_called()

    async def test_change_while_capturing_or_cached_dxgi_is_not_current(self):
        with patch.object(fc, "layout", side_effect=[LAYOUT, fc.Layout(24, (ROOT,))]):
            await self.snap()
        self.assertEqual((await self.lookup())["status"], "control_conflict")

        def cached(_region, _display, meta):
            meta["fresh"] = False
            return self.image

        self.screen._capture_image.side_effect = cached
        await self.snap()
        self.assertEqual((await self.lookup())["status"], "control_conflict")

    async def test_identical_pixels_do_not_allow_changed_or_unavailable_control(self):
        for atomic_path in (False, True):
            for bad in (None, "conflict", fc.Control(ROUTE, "c" * 64), TimeoutError("uia")):
                self.observe.side_effect = [MATCH, bad]
                result = await self.lookup()
                self.assertEqual(result["control_check"], "bound")
                await self.denied(result["target_frame"], atomic_path)
        self.last.assert_not_called()

    async def test_control_changes_inside_final_screen_capture(self):
        self.observe.side_effect = [MATCH, MATCH, fc.Control(ROUTE, "b" * 64)]
        await self.denied((await self.lookup())["target_frame"])
        self.assertEqual(self.observe.call_count, 3)
        self.last.assert_not_called()

    async def test_final_window_check_and_original_pixel_check_both_apply(self):
        for window in ("win32:42", None):
            await self.denied((await self.lookup())["target_frame"], window=window)
        self.last.return_value = fc.Receiver(41, 24, 66)
        await self.denied((await self.lookup())["target_frame"])
        self.last.return_value = ROUTE
        key = (await self.lookup())["target_frame"]
        self.image.paste("black", (260, 180, 340, 220))
        await self.denied(key)

    async def test_no_click_on_late_read_or_supersession(self):
        for stop in ("timeout", "cancel", "replace"):
            self.observe.side_effect = None
            key = (await self.lookup())["target_frame"]
            entered, release, done = threading.Event(), threading.Event(), threading.Event()

            def delayed(*args, entered=entered, release=release, done=done):
                entered.set()
                release.wait(3)
                done.set()
                return MATCH

            self.observe.side_effect = delayed
            with patch.object(screen, "UIA_READ_TIMEOUT_S", 0.06 if stop == "timeout" else 2):
                work = asyncio.create_task(self.dispatch(key))
                try:
                    self.assertTrue(await asyncio.to_thread(entered.wait, 1))
                    if stop == "replace":
                        self.screen.text_view(self.token)
                        release.set()
                    if stop == "cancel":
                        work.cancel()
                    with self.assertRaises(
                        asyncio.CancelledError if stop == "cancel" else PhysicalError
                    ):
                        await work
                    self.assertNotIn(key, self.screen._text_targets)
                finally:
                    release.set()
                    self.assertTrue(await asyncio.to_thread(done.wait, 1))
                    await asyncio.sleep(0.02)
            self.mouse.click.assert_not_called()

    async def test_dispatch_worker_rechecks_after_foreground_and_rejects_drift(self):
        for atomic_path in (False, True):
            with patch.object(inp, "_assert_expected_window_id") as foreground:
                self.observe.side_effect = None
                key = (await self.lookup())["target_frame"]

                def change(*_args, **_kw):
                    self.observe.return_value = fc.Control(ROUTE, "d" * 64)

                foreground.side_effect = change
                try:
                    await self.denied(key, atomic_path)
                    foreground.assert_called()
                finally:
                    self.observe.return_value = MATCH
        self.last.assert_not_called()

    async def test_dispatch_worker_abandons_cancelled_expired_or_replaced_read(self):
        for stop in ("cancel", "timeout", "replace", "evict"):
            self.observe.side_effect = None
            key = (await self.lookup())["target_frame"]
            entered, release, done = threading.Event(), threading.Event(), threading.Event()

            def delayed(*args, entered=entered, release=release, done=done):
                entered.set()
                release.wait(3)
                done.set()
                return MATCH

            calls = iter((lambda *_: MATCH, delayed))
            self.observe.side_effect = lambda *args, calls=calls: next(calls)(*args)
            with patch.object(screen, "UIA_READ_TIMEOUT_S", 0.2 if stop == "timeout" else 2):
                work = asyncio.create_task(self.dispatch(key))
                try:
                    self.assertTrue(await asyncio.to_thread(entered.wait, 1))
                    self.assertNotIn(key, self.screen._text_targets)
                    if stop == "replace":
                        self.screen.text_view(self.token)
                        release.set()
                    if stop == "evict":
                        self.screen.MAX_CACHED_FRAMES = 1
                        await self.snap(None)
                        release.set()
                    if stop == "cancel":
                        work.cancel()
                    with self.assertRaises(
                        asyncio.CancelledError if stop == "cancel" else PhysicalError
                    ):
                        await asyncio.wait_for(work, 1)
                    if stop in ("timeout", "cancel"):
                        self.assertFalse(done.is_set())
                finally:
                    release.set()
                    self.assertTrue(await asyncio.to_thread(done.wait, 1))
                    await asyncio.sleep(0.02)
            self.mouse.click.assert_not_called()

    async def test_bound_control_success_both_routes_consumed_once(self):
        for atomic_path in (False, True):
            key = (await self.lookup(strict=atomic_path))["target_frame"]
            await self.dispatch(key, atomic_path)
            self.mouse.click.assert_called_once_with(300, 200, button="left", _pause=False)
            self.mouse.reset_mock()
            await self.denied(key, atomic_path)
        self.assertEqual(self.last.call_count, 2)
