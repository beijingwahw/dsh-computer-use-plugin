"""Offline primary-screen click tests. No physical input or live desktop reads."""
import asyncio
import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock, patch

import numpy as np
from PIL import Image, ImageDraw
from pydantic import ValidationError

from dsh_physical import atomic, input as inp, routes
from dsh_physical.config import ActionConfig, ScreenshotConfig
from dsh_physical.errors import PhysicalError
from dsh_physical.screen import ScreenCapture, click_change


SIZE = (420, 300)
GEOMETRY = dict(width=420, height=300)
POINT = (210, 150)


def fixture():
    image = Image.new("RGB", SIZE, "#f5f6f9")
    draw = ImageDraw.Draw(image)
    draw.rectangle((174, 138, 246, 162), fill="#3062dc")
    draw.text((190, 141), "Confirm", fill="white")
    return image


class PixelCheck(unittest.TestCase):
    def test_edges_movement_modal_and_distant_motion(self):
        a = fixture()
        b = a.copy()
        b.putpixel((0, 0), (0, 0, 0))
        self.assertIsNone(click_change(a, b, *POINT))
        self.assertEqual(click_change(a, b, 0, 0), "target")
        self.assertEqual(click_change(a, b, 420, 0), "geometry")
        self.assertEqual(click_change(a, b.resize((210, 150)), *POINT), "geometry")
        b.putpixel((419, 299), (0, 0, 0))
        self.assertEqual(click_change(a, b, 419, 299), "target")
        b.paste(a, (0, 62))
        self.assertEqual(click_change(a, b, *POINT), "target")
        self.assertEqual(click_change(a, Image.new("RGB", SIZE), *POINT), "target")

    def test_nearby_copy_and_replaced_row_without_center_change(self):
        a = fixture()
        b = a.copy()
        b.paste(a.crop((174, 138, 247, 163)), (174, 228))
        self.assertEqual(click_change(a, b, *POINT), "duplicate")
        self.assertIsNone(click_change(b, b.copy(), *POINT))
        c = b.copy()
        c.putpixel((323, 200), (0, 0, 0))
        self.assertIsNone(click_change(b, c, *POINT))
        ImageDraw.Draw(c).rectangle((125, 118, 198, 126), fill="black")
        self.assertEqual(click_change(b, c, *POINT), "context")

    def test_distant_copy_hidden_by_an_identical_neighborhood(self):
        a = Image.new('RGB', (1080, 720), 'white')
        a.paste(fixture(), (0, 0))
        b = a.copy()
        b.paste(a.crop((174, 138, 247, 163)), (174, 520))
        self.assertEqual(click_change(a, b, *POINT), 'duplicate')
        self.assertIsNone(click_change(b, a, *POINT))
        # An unrelated card in a different row and column can share this icon.
        b = a.copy()
        b.paste(a.crop((174, 138, 247, 163)), (674, 520))
        self.assertIsNone(click_change(a, b, *POINT))

    def test_repeated_buttons_need_a_moved_label(self):
        a, b = swapped_cards()
        self.assertEqual(click_change(a, b, *POINT), 'identity')
        self.assertEqual(click_change(b, a, *POINT), 'identity')
        c = a.copy()
        c.paste('white', (114, 58, 210, 82))
        self.assertIsNone(click_change(a, c, *POINT))
        c.paste(a.crop((114, 58, 210, 82)), (114, 58))
        c.paste(a.crop((114, 58, 210, 82)), (294, 58))
        self.assertIsNone(click_change(a, c, *POINT))

    def test_change_beyond_a_stable_toolbar_divider(self):
        for flip in (False, True):
            def make(divider, content):
                a = Image.new('RGB', (640, 360), 'white')
                draw = ImageDraw.Draw(a)
                draw.line((0, 45, 639, 45), fill=divider)
                draw.text((300, 16), 'Search', fill='black')
                draw.rectangle((200, 49, 440, 58), fill=content)
                return a.transpose(Image.Transpose.FLIP_TOP_BOTTOM) if flip else a
            y = 337 if flip else 22
            first = make('gray', 'white')
            second = make('gray', 'black')
            self.assertIsNone(click_change(first, second, 320, y))
            self.assertEqual(click_change(first, make('white', 'black'), 320, y), 'context')
            self.assertEqual(click_change(first, make('black', 'black'), 320, y), 'context')
            second.putpixel((320, y), (250, 5, 0))
            self.assertEqual(click_change(first, second, 320, y), 'target')

    def test_center_on_whitespace_between_label_and_arrow(self):
        a = Image.new('RGB', SIZE, 'white')
        ImageDraw.Draw(a).rectangle((168, 143, 181, 156), fill='black')
        self.assertEqual(click_change(a, Image.new('RGB', SIZE, 'white'), *POINT), 'identity')

    def test_connected_caption_extension_and_shortening(self):
        for fg, bg in [('white', 'black'), ('black', 'white')]:
            a = Image.new('RGB', SIZE, bg)
            draw = ImageDraw.Draw(a)
            draw.text((180, 144), 'Attach notes', fill=fg)
            start = int(draw.textbbox((180, 144), 'Attach notes')[2])
            self.assertGreater(start - POINT[0], 20)
            b = a.copy()
            ImageDraw.Draw(b).text((start + 3, 144), '(12)', fill=fg)
            for first, second in ((a, b), (b, a)):
                self.assertEqual(click_change(first, second, *POINT), 'identity')
            c = a.copy()
            ImageDraw.Draw(c).text((start + 19, 144), '(12)', fill=fg)
            self.assertIsNone(click_change(a, c, *POINT))
            # A vertical divider breaks the run even for a compact layout.
            for frame in (a, b):
                ImageDraw.Draw(frame).line((start+1, 134, start+1, 166), fill=fg)
            self.assertIsNone(click_change(a, b, *POINT))

    @staticmethod
    def rows(labels, missing=(), dividers=True):
        im = Image.new("RGB", (900, 440), "white")
        pen = ImageDraw.Draw(im)
        for i, label in enumerate(labels):
            y = 96 + 60*i
            if dividers:
                pen.line((52, y-42, 808, y-42), fill="gray")
                pen.line((52, y+18, 808, y+18), fill="gray")
            pen.text((67, y-31), label, fill="black")
            if i not in missing:
                pen.text((734, y-6), "Edit", fill="black")
        return im

    def test_row_replacement_even_when_original_control_vanishes(self):
        a = self.rows(["Wednesday", "Thursday", "Friday"])
        for missing in ((), (2,)):
            b = self.rows(["Wednesday", "Friday", "Thursday"], missing)
            # The same action is still under the pointer. Its owner changed.
            self.assertEqual(click_change(a, b, 744, 156), "identity")
            self.assertIsNone(click_change(a, b, 744, 96))
        c = self.rows(["Wednesday", "Thursday", "Friday"], (2,))
        self.assertIsNone(click_change(a, c, 744, 156))

    def test_wide_rows_can_change_outside_the_icon_search(self):
        def make(title, other):
            img = Image.new("RGB", (1920, 480), "white")
            pen = ImageDraw.Draw(img)
            for i, label in enumerate((title, other)):
                y = 104 + i * 80
                pen.line((100, y-40, 1800, y-40), fill="gray")
                pen.line((100, y+40, 1800, y+40), fill="gray")
                pen.text((118, y-24), label, fill="black")
                pen.text((1650, y-6), "View", fill="black")
            return img
        a = make("Project Alpha", "Orchids")
        b = make("Orchids", "Project Alpha")
        self.assertEqual(click_change(a, b, 1660, 104), "identity")
        self.assertIsNone(click_change(a, make("Project Alpha", "Tulips"), 1660, 104))

    def test_title_change_without_correspondence(self):
        a = self.rows(["Wednesday", "Thursday", "Friday"])
        b = self.rows(["Wednesday", "Sunday", "Friday"])
        self.assertIsNone(click_change(a, b, 744, 156))
        # A separate panel across a whitespace gutter has no shared row bounds.
        a = self.rows(["Wednesday", "Thursday", "Friday"], dividers=False)
        b = self.rows(["Wednesday", "Friday", "Thursday"], dividers=False)
        self.assertIsNone(click_change(a, b, 744, 156))

    def test_tiny_frames_edges_and_solid_regions(self):
        for size in ((1, 1), (33, 17), (35, 18), (90, 23), (1200, 720)):
            a = Image.new('RGB', size, 'white')
            b = a.copy()
            point = size[0]//2, size[1]//2
            self.assertIsNone(click_change(a, b, *point))
            b.putpixel((0, 0), (0, 0, 0))
            self.assertEqual(click_change(a, b, *point), 'target' if size == (1, 1) else None)


def swapped_cards():
    a = fixture()
    a.paste(a.crop((174, 138, 247, 163)), (354, 138))
    draw = ImageDraw.Draw(a)
    draw.text((122, 62), "APRIL 2026", fill="black")
    draw.text((330, 62), "May", fill="black")
    b = a.copy()
    b.paste(a.crop((114, 58, 210, 82)), (294, 58))
    b.paste(a.crop((294, 58, 390, 82)), (114, 58))
    return a, b


class FrameBoundClicks(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.screen = ScreenCapture(ScreenshotConfig(transport="base64"))
        self.frames = Mock(return_value=fixture())
        self.screen._capture_image = self.frames
        self.ctrl = inp.InputController(ActionConfig(pause_after_action_ms=0))
        self.ctrl._screen_size = SIZE
        self.ctrl.get_screen_size = AsyncMock(return_value=SIZE)
        self.mouse = Mock()
        inventory = [dict(name="primary", x=0, y=0, primary=True, **GEOMETRY)]
        for p in [patch.dict(routes._controllers, screen=self.screen, input=self.ctrl),
                  patch.object(atomic, "list_displays", AsyncMock(return_value=inventory)),
                  patch.object(inp, "_io_lock", asyncio.Lock()),
                  patch.object(inp, "_get_pyautogui", return_value=self.mouse),
                  patch.object(inp, "_assert_expected_window_id")]:
            p.start()
            self.addCleanup(p.stop)

    async def capture(self, **kw):
        _, info = await self.screen.capture(keep_evidence=True, keep_frame=True, **kw)
        return info

    async def click(self, token, **kw):
        return await routes._click_mouse(routes.ClickRequest(
            x=.5, y=.5, expected_geometry=GEOMETRY, expected_click_frame=token, **kw))

    async def denied(self, call, reason):
        with self.assertRaisesRegex(PhysicalError, reason) as caught:
            await call
        self.assertEqual(caught.exception.delivery, "not_sent")
        self.assertEqual(self.mouse.mock_calls, [])

    async def test_overlay_crop_and_gate_share_original_pixels(self):
        info = await self.capture(format="jpeg", region=dict(x=.25, y=.25, width=.5, height=.5),
                                  upscale=3, overlay={"grid_divisions": 8}, want_hashes=True)
        self.assertEqual(info["coordinate_map"]["x"], .25)
        self.assertRegex(info["click_frame"], r"^[0-9a-f]{32}$")
        self.assertNotIn("click_frame", await self.capture(meta_only=True))
        self.assertNotIn("click_frame", await self.capture(gate={"dhash_ref": info["dhash"], "distance": 1}))
        self.assertNotIn("click_frame", await self.capture(display=0))
        self.frames.side_effect = lambda *_: self.locked_frame()
        receipt = await self.click(info["click_frame"])
        self.assertEqual(receipt["pixel"], dict(x=210, y=150))
        self.mouse.click.assert_called_once()

    def locked_frame(self):
        self.assertTrue(inp.io_lock().locked())
        return fixture()

    async def test_swapped_identity_fails_before_either_input_path(self):
        a, b = swapped_cards()
        self.frames.return_value = a
        token = (await self.capture())["click_frame"]
        self.frames.return_value = b
        await self.denied(self.click(token), "identity")
        await self.denied(atomic.run_atomic_action(
            self.screen, self.ctrl, "click_mouse", dict(x=.5, y=.5, expected_click_frame=token),
            expected_geometry=GEOMETRY), "identity")
        self.assertEqual(self.mouse.mock_calls, [])

    async def test_shift_before_click_modifiers_and_double_click(self):
        token = (await self.capture())["click_frame"]
        self.frames.return_value = Image.new("RGB", SIZE, "red")
        for args in [{}, {"click_count": 2}, {"modifiers": ["shift"]}, {"button": "right"}]:
            await self.denied(self.click(token, **args), "target")
        self.frames.return_value = Image.new("RGB", (400, 300))
        await self.denied(self.click(token), "geometry")
        self.frames.side_effect = RuntimeError("unavailable desktop")
        await self.denied(self.click(token), "unavailable")

    async def test_eviction_restart_and_eviction_during_capture(self):
        first = await self.capture()
        token = first["click_frame"]
        other = ScreenCapture(self.screen.cfg)
        other._capture_image = self.frames
        _, second = await other.capture(keep_frame=True, keep_evidence=True)
        self.assertEqual(first["frame_id"], second["frame_id"])
        self.assertNotEqual(token, second["click_frame"])
        await self.denied(other.check_click_frame(token, *POINT, SIZE), "expired")
        def evict(*_):
            for _ in range(8):
                self.screen._push_frame(np.zeros((1, 1, 3)), SIZE)
            return fixture()
        self.frames.side_effect = evict
        await self.denied(self.click(token), "expired")
        self.assertNotIn(token, self.screen._click_frames)
        self.frames.reset_mock()
        await self.denied(self.click(token), "expired")
        self.frames.assert_not_called()

    async def test_atomic_checks_after_baseline_and_never_clicks_on_stale(self):
        token = (await self.capture())["click_frame"]
        self.screen.wait_stable = AsyncMock(return_value={"stable": True})
        params = dict(x=.5, y=.5, expected_click_frame=token)
        async def run():
            return await atomic.run_atomic_action(self.screen, self.ctrl, "click_mouse", params, expected_geometry=GEOMETRY)
        self.frames.side_effect = [fixture(), Image.new("RGB", SIZE)]
        await self.denied(run(), "target")
        self.screen.wait_stable.assert_not_awaited()
        self.frames.side_effect = [fixture(), fixture()]
        await run()
        self.screen.wait_stable.assert_awaited_once()
        self.mouse.click.assert_called_once()

    async def test_legacy_and_atomic_reject_cross_domain_and_missing_geometry(self):
        token = (await self.capture())["click_frame"]
        await self.denied(self.click(token, surface="host:0"), "primary")
        with self.assertRaises(ValidationError):
            routes.ClickRequest(x=.5, y=.5, expected_click_frame="invalid")
        await self.denied(atomic.run_atomic_action(self.screen, self.ctrl, "click_mouse",
                                                  dict(x=.5, y=.5, expected_click_frame=token)), "geometry")
        with self.assertRaises(PhysicalError):
            atomic._verb_args("scroll_page", {"expected_click_frame": token})
        with self.assertRaises(PhysicalError):
            atomic._verb_args("click_mouse", {"x": .2, "y": .4, "expected_click_frame": None})

    async def test_timeout_cancellation_and_cached_capture(self):
        token = (await self.capture())["click_frame"]
        import dsh_physical.screen as sm
        with patch.object(sm, "run_in_bounded", AsyncMock(side_effect=asyncio.TimeoutError)):
            await self.denied(self.click(token), "unavailable")
        with patch.object(sm, "run_in_bounded", AsyncMock(side_effect=asyncio.CancelledError)):
            with self.assertRaises(asyncio.CancelledError):
                await self.click(token)
        def cached(_region, _display, meta):
            meta["fresh"] = False
            return fixture()
        self.frames.side_effect = cached
        with patch.dict("sys.modules", pyautogui=SimpleNamespace(screenshot=lambda: Image.new("RGB", SIZE))):
            await self.denied(self.click(token), "target")
