"""Synthetic ruled rows. Real pixels and contours, deterministic reader output."""

import io
import unittest
from types import SimpleNamespace
from unittest.mock import Mock, patch

from PIL import Image, ImageDraw

from dsh_physical import table_text as tt
from dsh_physical.frame_text import Candidate, Target, locate


def label(name, x=20, y=54, width=48, score=0.89):
    return SimpleNamespace(
        name=name,
        rect={"x": x / 340, "y": y / 150, "width": width / 340, "height": 12 / 150},
        score=score,
        source="L2-ocr",
    )


class Tables(unittest.TestCase):
    view = (50, 30, 390, 180)

    def setUp(self):
        self.native = [((20, 54, 68, 66), "cedar", 0.93)]
        panel = self.panel = Image.new("RGB", (340, 150), "white")
        draw = ImageDraw.Draw(panel)
        for top in (6, 42, 78, 114):
            draw.line((5, top, 335, top), fill="gray")
            if top == 114:
                continue
            for x in (174, 258):
                draw.rectangle((x, top + 7, x + 64, top + 29), outline="black")
        draw.rectangle((22, 56, 33, 63), fill="black")
        draw.ellipse((44, 57, 63, 63), fill="black")
        self.rows = tt._rows(panel)
        self.assertEqual(len(self.rows), 3)
        self.assertEqual(len(self.rows[1].controls), 2)
        self.elements = [label("Cedar"), label("Open", 182, 54), label("Edit", 266, 54)]

    def result(
        self,
        els=None,
        native=None,
        title=("Cedar", "CEDAR"),
        buttons=("Open", "Open", "Edit", "Edit"),
        initial=None,
    ):
        els = self.elements if els is None else els
        if initial is None:
            initial = locate(els, self.view, "open", "cedar")
        recognize = Mock(
            side_effect=[([(v, 0.88) for v in part], None) for part in (title, buttons)]
        )
        return tt.resolve(
            self.panel, self.view, els, "open", "cedar", recognize, self.rows, native, initial
        )

    def test_bounded_region_uses_local_pixels_and_returns_native_point(self):
        data = io.BytesIO()
        self.panel.save(data, "PNG")
        rec = Mock(
            side_effect=[
                ([("Cedar", 0.7), ("cedar", 0.61)], None),
                ([("open", 0.8)] * 2 + [("edit", 0.8)] * 2, None),
            ]
        )
        with patch.object(tt, "_native", return_value=self.native):
            result = tt.table_candidate(
                tt.prepare(data.getvalue(), self.view, "Open", "Cedar", ["en"]),
                self.view,
                self.elements,
                "OPEN",
                "Cedar",
                rec,
                locate(self.elements, self.view, "Open", "Cedar"),
            )
        self.assertIsInstance(result, Candidate)
        self.assertEqual(result.target.point, (256, 90))
        self.assertEqual(len(result.target.columns), 2)
        self.assertEqual([len(c.args[0]) for c in rec.call_args_list], [2, 4])

    def image(self):
        im = Image.new("RGB", (500, 220), "white")
        im.paste(self.panel, self.view)
        return im

    def test_recheck_distant_duplicate_and_sibling_only(self):
        before = self.image()
        target = self.result().target
        self.assertTrue(target.unchanged(before, before))
        for p in ((72, 52), (330, 91), (92, 91), (245, 91)):
            with self.subTest(p=p):
                after = before.copy()
                after.putpixel(p, (200, 30, 30))
                self.assertFalse(target.unchanged(before, after))
        tick = before.copy()
        tick.putpixel((182, 90), (0, 0, 0))
        self.assertTrue(target.unchanged(before, tick))

    def test_repeatable_native_evidence_may_recover_only_with_two_reads(self):
        self.assertIsNone(self.result([]))
        self.assertIsNone(self.result([], [(self.native[0][0], "cedar", None)]))
        self.assertIsInstance(self.result([], self.native), Candidate)
        self.assertIsInstance(self.result([label("Cedar")]), Candidate)
        self.assertEqual(self.result([], self.native, title=("cedar", "ceder")), "uncertain")
        self.assertEqual(self.result(title=("cedar", "cedar town")), "uncertain")
        self.assertEqual(self.result(buttons=("Open", "open", "Edit", "Exit")), "uncertain")
        self.assertEqual(self.result(buttons=()), "uncertain")

    def test_different_rows_or_readers_never_move_a_candidate(self):
        far = [((20, 90, 68, 102), "cedar", 0.96)]
        self.assertEqual(self.result(native=far), "owner_ambiguous")
        self.assertEqual(self.result(native=far + self.native), "owner_ambiguous")
        self.assertEqual(self.result(native=[(self.native[0][0], "ceder", 0.93)]), "uncertain")
        self.assertEqual(self.result([label("ceder")], self.native), "uncertain")
        self.assertEqual(
            self.result([label("cedar west", width=83, score=0.67)], self.native), "uncertain"
        )
        self.assertEqual(
            self.result([*self.elements, label("Cedar", y=90, score=0.1)]), "owner_ambiguous"
        )
        shifted = Candidate(Target(self.view, (310, 84, 360, 96), (70, 84, 118, 96)), ())
        self.assertEqual(self.result(initial=shifted), "uncertain")

    def test_unread_identical_name_cannot_create_false_uniqueness(self):
        self.panel.paste(self.panel.crop((20, 54, 68, 66)), (22, 90))
        self.assertEqual(self.result(native=self.native), "owner_ambiguous")

    def test_unread_sibling_or_competitor_veto(self):
        self.assertEqual(self.result(buttons=("Open",) * 4), "target_ambiguous")
        self.assertEqual(self.result(buttons=("Edit",) * 4), "target_missing")
        self.assertEqual(self.result([*self.elements, label("Open", 266)]), "target_ambiguous")
        self.assertEqual(self.result([label("Cedar"), label("Exit", 182)]), "uncertain")
        self.assertEqual(self.result(native=[((192, 54, 220, 66), "edit", 0.93)]), "uncertain")
        self.assertEqual(
            self.result(native=[((269, 54, 305, 66), "open", 0.93)]), "target_ambiguous"
        )

    def test_fast_path_requires_two_complete_column_reads(self):
        native = [
            ((20, 18, 68, 30), "juniper", 0.90),
            *self.native,
            ((20, 90, 68, 102), "oak", 0.91),
        ]
        table = tt.Table(self.panel, self.rows, native)

        def run(tokens, source=table):
            rec = Mock(
                side_effect=[
                    ([(s, 0.86) for s in words], None)
                    for words in (tokens, ("Cedar", "Cedar"), ("Open", "Open", "Edit", "Edit"))
                ]
            )
            return tt.by_column(source, self.view, "open", "cedar", rec)

        self.assertIsInstance(run(["juniper", "cedar", "oak"]), Candidate)
        self.assertEqual(run(["cedar", "cedar", "oak"]), "owner_ambiguous")
        self.assertEqual(run(["juniper", "ceder", "oak"]), "uncertain")
        self.assertIsNone(run(["juniper", "cedar", ""]))
        for words in ([], native[1:], native + [((70, 54, 102, 66), "west", 0.91)]):
            self.assertIsNone(run([], tt.Table(self.panel, self.rows, words)))

    def test_non_tables_cost_no_extra_reads(self):
        blob = io.BytesIO()
        Image.new("RGB", (300, 160), "white").save(blob, "PNG")
        with patch.object(tt, "_native", side_effect=AssertionError):
            for view in ((0, 0, 300, 160), (0, 0, 4000, 3000)):
                self.assertIsNone(tt.prepare(blob.getvalue(), view, "Open", "Cedar", []))
        with (
            patch.object(tt.sys, "platform", "win32"),
            patch("dsh_physical.windows_ocr.WindowsOCR", side_effect=ImportError),
        ):
            self.assertIsNone(tt._native(self.panel, ["en"]))
