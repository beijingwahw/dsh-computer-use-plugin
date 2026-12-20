"""Bounded column recognition, pixel vetoes, and route/guard integration."""

import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock, patch

import numpy as np
from PIL import Image, ImageDraw, ImageOps

from dsh_physical import routes, row_pixels
from dsh_physical import table_text as tt
from dsh_physical.config import ScreenshotConfig
from dsh_physical.frame_text import Candidate
from dsh_physical.screen import ScreenCapture


def fixture():
    panel = Image.new("RGB", (340, 140), "white")
    draw = ImageDraw.Draw(panel)
    for y in (10, 50, 90, 130):
        draw.line((1, y, 338, y), fill="gray")
    for i, top in enumerate((10, 50, 90)):
        draw.rectangle((20, top + 14, 26 + i, top + 24), fill="black")
        draw.rectangle((31, top + 14 + i, 53, top + 24), fill="black")
        draw.rectangle((134, top + 12, 154, top + 26), fill="black")
        for x in (180, 258):
            draw.rectangle((x, top + 8, x + 64, top + 31), outline="black")
    return panel


def reader(
    tokens=("ash", "birch", "cedar"),
    labels=("birch", "birch"),
    controls=("open", "open", "edit", "edit"),
):
    return Mock(
        side_effect=[([(t, 0.85) for t in group], None) for group in (tokens, labels, controls)]
    )


class PixelColumn(unittest.TestCase):
    def setUp(self):
        self.bands = [(10, 50), (50, 90), (90, 130)]
        self.panel = fixture()
        self.rows = tt._rows(self.panel)
        self.assertEqual(len(self.rows), 3)

    def lookup(self, rec):
        return tt.by_column(
            tt.Table(self.panel, self.rows, None), (40, 50, 380, 190), "Open", "Birch", rec
        )

    def test_whole_button_can_confirm_only_consistent_inner_views(self):
        for final, expected in [
            (("Open", 0.72), Candidate),
            (("Open", 0.69), "uncertain"),
            (("other", 0.92), "uncertain"),
        ]:
            rec = Mock(
                side_effect=[
                    ([("ash", 0.8), ("birch", 0.8), ("cedar", 0.8)], None),
                    ([("birch", 0.8)] * 2, None),
                    ([("open", 0.68), ("open", 0.66), ("edit", 0.8), ("edit", 0.8)], None),
                    ([final], None),
                ]
            )
            res = self.lookup(rec)
            if expected is Candidate:
                self.assertIsInstance(res, Candidate)
            else:
                self.assertEqual(res, expected)
            self.assertEqual(rec.call_count, 4)
        rec = reader(controls=("open", "other", "edit", "edit"))
        self.assertEqual(self.lookup(rec), "uncertain")
        self.assertEqual(rec.call_count, 3)

    def test_han_column_respects_second_reader_even_if_it_misses_a_row(self):
        for box, text, expected in [
            ((20, 64, 54, 75), "公司", "uncertain"),
            ((20, 104, 54, 115), "草稿", "owner_ambiguous"),
            ((180, 59, 244, 81), "编辑", "uncertain"),
            ((180, 59, 244, 81), "open", Candidate),
        ]:
            table = tt.Table(self.panel, self.rows, [(box, text, 0.92)])
            rec = reader(tokens=("ash", "草稿", "cedar"), labels=("草稿", "草稿"))
            result = tt.by_column(table, (40, 50, 380, 190), "open", "草稿", rec)
            if expected is Candidate:
                self.assertIsInstance(result, Candidate)
            else:
                self.assertEqual(result, expected)

    def test_aligned_light_dark_and_insets(self):
        for panel in (self.panel, ImageOps.invert(self.panel)):
            fields, right = row_pixels.identifier_column(panel, self.bands)
            self.assertEqual(fields[1], (20, 64, 54, 75))
            self.assertTrue(54 < right < 134)
        rec = reader()
        result = self.lookup(rec)
        self.assertIsInstance(result, Candidate)
        self.assertEqual(result.target.point, (252, 120))
        self.assertEqual([len(c.args[0]) for c in rec.call_args_list], [3, 2, 4])
        self.assertEqual(result.target.columns[0], (56, 60, 171, 181))

    def test_clipping_missing_row_and_word_gap_need_full_read(self):
        self.assertIsNone(row_pixels.identifier_column(self.panel, [(10, 50), (50, 90), (91, 130)]))
        for rect in ((0, 56, 138, 80), (20, 51, 21, 64), (79, 64, 120, 72)):
            with self.subTest(rect=rect):
                panel = self.panel.copy()
                ImageDraw.Draw(panel).rectangle(rect, fill="white" if rect[0] == 0 else "black")
                self.assertIsNone(row_pixels.identifier_column(panel, self.bands))

    def test_right_aligned_neighbour_retains_full_gutter_and_rejects_ragged_cells(self):
        draw = ImageDraw.Draw(self.panel)
        draw.rectangle((134, 62, 143, 76), fill="white")
        fields, end = row_pixels.identifier_column(self.panel, self.bands)
        self.assertEqual(end, 131)
        self.assertEqual(fields[1], (20, 64, 54, 75))
        draw.rectangle((162, 62, 168, 76), fill="black")
        self.assertIsNone(row_pixels.identifier_column(self.panel, self.bands))

    def test_bad_counts_never_license_a_point(self):
        for tokens in [(), ("oak",), ("ash", "birch", ""), ("ash", "birch west", "cedar")]:
            self.assertIsNone(self.lookup(reader(tokens)))
        self.assertEqual(self.lookup(reader(("birch", "ash", "birch"))), "owner_ambiguous")
        self.assertEqual(self.lookup(reader(labels=("birch", "bircn"))), "uncertain")
        self.assertEqual(self.lookup(reader(controls=("open",) * 4)), "target_ambiguous")
        self.assertEqual(self.lookup(reader(controls=("edit",) * 4)), "target_missing")

    def test_weak_peer_rechecked_without_suppressing_another_match(self):
        for text, expected in (("birch", "owner_ambiguous"), ("elm", None), ("oak", Candidate)):
            rec = Mock(
                side_effect=[
                    ([("oak", 0.46), ("birch", 0.8), ("fir", 0.9)], None),
                    ([(text, 0.7)], None),
                    ([("birch", 0.76)] * 2, None),
                    ([("open", 0.88)] * 2 + [("edit", 0.9)] * 2, None),
                ]
            )
            answer = self.lookup(rec)
            if expected is Candidate:
                self.assertIsInstance(answer, expected)
            else:
                self.assertEqual(answer, expected)

    def test_marginal_agreement_needs_strong_original_pixels(self):
        for text, score, accepted in (
            ("birch", 0.78, True),
            ("birch", 0.69, False),
            ("beech", 0.93, False),
        ):
            rec = Mock(side_effect=[([("birch", 0.66)] * 2, None), ([(text, score)], None)])
            self.assertEqual(
                tt._title(self.panel, (20, 64, 54, 75), self.rows[1], "birch", rec), accepted
            )

    def test_visual_repeat_outside_table_and_inverted(self):
        for invert in (False, True):
            after = self.panel.copy()
            tile = after.crop((20, 64, 54, 75))
            after.paste(ImageOps.invert(tile) if invert else tile, (185, 0))
            self.assertTrue(row_pixels.repeated_label(after, (20, 64, 54, 75)))
        self.assertFalse(row_pixels.repeated_label(self.panel, (20, 64, 54, 75)))
        self.assertTrue(row_pixels.repeated_label(self.panel, (55, 64, 62, 75)))

    def test_late_duplicate_and_extended_label_in_guarded_region(self):
        result = self.lookup(reader())
        before = Image.new("RGB", (440, 220), "white")
        before.paste(self.panel, (40, 50))
        after = before.copy()
        after.paste(before.crop(result.target.owner), (225, 50))
        self.assertFalse(result.target.unchanged(before, after))
        after = before.copy()
        after.putpixel((152, 120), (10, 10, 10))
        self.assertFalse(result.target.unchanged(before, after))
        unrelated = before.copy()
        unrelated.putpixel((180, 120), (50, 50, 50))
        self.assertTrue(result.target.unchanged(before, unrelated))

    def test_glyph_veto_cannot_grant_or_change_a_point(self):
        rec = reader(("ash", "BIRCH", "oak"))
        with patch.object(row_pixels, "shape_conflict", return_value=True):
            self.assertEqual(self.lookup(rec), "uncertain")
        self.assertEqual(rec.call_count, 1)
        with patch.object(row_pixels, "_alphabet", return_value=None):
            self.assertFalse(row_pixels.shape_conflict(self.panel, (20, 64, 54, 75), "AB"))

    def test_shape_compares_separated_strokes(self):
        letter = Image.new("L", (58, 26), 0)
        draw = ImageDraw.Draw(letter)
        for offset in (3, 30):
            draw.line((offset, 3, offset + 9, 22, offset + 18, 3), fill=255, width=3)
        correct = row_pixels._signature(letter.crop((0, 0, 25, 26)))
        refs = np.zeros((36, 24, 16), dtype=np.float32)
        refs[ord("V") - ord("A")] = correct
        with patch.object(row_pixels, "_alphabet", return_value=refs):
            self.assertFalse(row_pixels.shape_conflict(letter, (1, 1, 55, 25), "VV"))
            self.assertTrue(row_pixels.shape_conflict(letter, (1, 1, 55, 25), "YV"))
            self.assertFalse(row_pixels.shape_conflict(letter, (1, 1, 55, 25), "YYV"))


class PixelRequest(unittest.IsolatedAsyncioTestCase):
    async def test_no_native_provider_needs_no_full_recognition_or_external_text(self):
        screen = ScreenCapture(ScreenshotConfig(transport="base64"))
        screen._capture_image = Mock(return_value=fixture())
        _, info = await screen.capture(keep_evidence=True, keep_frame=True)
        backend = SimpleNamespace(
            backend="rapidocr",
            languages=[],
            _ensure_engine=Mock(),
            _engine=SimpleNamespace(text_recognizer=reader()),
            extract=AsyncMock(side_effect=AssertionError),
        )
        req = routes.FrameTextRequest(
            click_frame=info["click_frame"], keyword="open", row_label="birch"
        )
        with (
            patch.dict(routes._controllers, screen=screen, funnel=SimpleNamespace(l2=backend)),
            patch.object(tt, "_native", return_value=None),
        ):
            result = await routes.frame_text(req)
            self.assertEqual(result["data"]["point"], [212, 70])
            self.assertNotIn("birch", str(result))
            key = result["data"]["target_frame"]
            backend._engine.text_recognizer = reader(("birch", "birch", "fir"))
            refused = await routes.frame_text(req)
            self.assertEqual(refused["data"]["status"], "owner_ambiguous")
            self.assertNotIn(key, screen._text_targets)
            backend.extract.assert_not_awaited()


class BorderedRowsAndShortLabels(unittest.TestCase):
    def test_soft_edges_must_be_closed_on_every_row(self):
        panel = Image.new("L", (360, 260), 240)
        draw = ImageDraw.Draw(panel)
        for y in range(24, 225, 28):
            for x in (195, 277):
                draw.rectangle((x, y, x + 60, y + 20), outline=201)
        for im in (panel, ImageOps.invert(panel)):
            rows = row_pixels.outline_bands(im)
            self.assertEqual(len(rows), 8)
            self.assertEqual(rows[0], (20, 48, ((196, 25, 255, 44), (278, 25, 337, 44))))
            for rect in ((195, 81, 195, 99), (277, 100, 337, 100)):
                broken = im.copy()
                ImageDraw.Draw(broken).rectangle(rect, fill=im.getpixel((0, 0)))
                self.assertEqual(row_pixels.outline_bands(broken), [])

    def test_short_label_needs_two_agreeing_views_and_known_score_behavior(self):
        decoder = Mock(return_value=[("xy", 0.50), ("x", 0.4)])
        reader = SimpleNamespace(postprocess_op=SimpleNamespace(decode=decoder))
        self.assertTrue(tt._strong_pair("打开", (0.62, 0.66), reader))
        for word, scores in [
            ("打开", (0.59, 0.66)),
            ("打开", (0.62, 0.62)),
            ("打开", (0.63, 0.68)),
            ("打开", (0.65, np.nan)),
            ("打开它", (0.64, 0.65)),
            ("go", (0.65, 0.65)),
        ]:
            self.assertFalse(tt._strong_pair(word, scores, reader))
        decoder.assert_called_once()
        self.assertTrue(tt._strong_pair("go", (0.60, 0.70), None))
        self.assertFalse(tt._strong_pair("打开", (0.64, 0.65), None))

    def test_new_or_malformed_decoders_preserve_normal_gate(self):
        for reply in (
            [("xy", 0.75), ("x", 0.80)],
            [],
            None,
            [("x", 0.50), ("x", 0.40)],
            ValueError("bad token"),
        ):
            decoder = Mock(side_effect=[reply])
            recognize = SimpleNamespace(postprocess_op=SimpleNamespace(decode=decoder))
            self.assertFalse(tt._strong_pair("查看", (0.65, 0.66), recognize))

    def test_tight_crops_exclude_margins_and_refuse_clipping(self):
        panel = Image.new("RGB", (120, 60), "white")
        control = (12, 10, 110, 42)
        rect = (42, 19, 70, 32)
        draw = ImageDraw.Draw(panel)
        self.assertEqual(tt._han_views(panel, control), [])
        draw.rectangle(rect, fill="black")
        for im in (panel, ImageOps.invert(panel)):
            a, b = tt._han_views(im, control)
            self.assertEqual(a.shape, (36, 74, 3))
            self.assertEqual(b.shape, (54, 111, 3))
        draw.rectangle((14, 19, 40, 32), fill="black")
        self.assertEqual(tt._han_views(panel, control), [])
