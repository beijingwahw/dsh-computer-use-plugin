import asyncio
import io
import importlib.util
import subprocess
import os
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace as Obj
from unittest.mock import patch

from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from dsh_physical.config import load_config_from_env  # noqa: E402
from dsh_physical.ui_tree import L2OCRBackend  # noqa: E402
from dsh_physical.windows_ocr import _agreement, _phrases  # noqa: E402


def word(text, x, y=0, width=10):
    return Obj(text=text, bounding_rect=Obj(x=x, y=y, width=width, height=12))


class WindowsOcrTests(unittest.TestCase):
    def test_adjacent_phrase_and_controls(self):
        line = Obj(words=[word("Save", 0), word("as", 14), word(" ", 30),
                          word("关", 50), word("闭", 61), word("bad", float("nan")),
                          word("Cancel", 80, 18)])
        self.assertEqual(list(_phrases([line])), [
            ([[0, 0], [24, 12]], "Save as", None),
            ([[50, 0], [71, 12]], "关闭", None),
            ([[80, 18], [90, 30]], "Cancel", None),
        ])

    def test_inline_color_boundary_splits_a_link_but_not_grayscale_prose(self):
        im = Image.new("RGB", (40, 12), "white")
        for x, color in [(0, "black"), (12, "blue"), (24, "black")]:
            im.paste(color, (x, 1, x + 8, 10))
        line = Obj(words=[word("see", 0), word("docs", 12), word("now", 24)])
        self.assertEqual([p[1] for p in _phrases([line], im)], ["see", "docs", "now"])
        gray = im.convert("L").convert("RGB")
        self.assertEqual([p[1] for p in _phrases([line], gray)], ["see docs now"])

    def test_agreement_requires_matching_label_and_geometry(self):
        first = [([[0, 0], [20, 10]], "Open", None), ([[60, 0], [80, 10]], "Open", None)]
        second = [([[0, 0], [36, 30]], "ＯＰＥＮ", None), ([[120, 0], [160, 30]], "Other", None)]
        result = list(_agreement(first, second, 2, 3))
        self.assertAlmostEqual(result[0][2], 0.9)
        self.assertIsNone(result[1][2])
        self.assertEqual(list(_agreement(first, [], 2, 2)), first)

    def test_opt_in_and_unavailable_dependencies(self):
        with patch.dict(os.environ, {"DSH_PHYSICAL_L2_BACKEND": "windows-ocr"}):
            self.assertEqual(load_config_from_env().funnel.l2_backend, "windows-ocr")
        with patch.dict(sys.modules, {"winrt.windows.media.ocr": None, "onnxruntime": Obj()}):
            rows, fault = asyncio.run(L2OCRBackend("windows-ocr", ["en"]).extract(b"frame"))
            self.assertEqual(rows, [])
            self.assertIn("windows-ocr", fault)

    def test_native_receipt_reuses_crop_mapping_without_inventing_a_score(self):
        stream = io.BytesIO()
        Image.new("RGB", (200, 100), "white").save(stream, format="PNG")
        backend = L2OCRBackend("windows-ocr", ["en"])
        boxes = [([[40, 20], [80, 60]], "OK", 0.82), ([[100, 20], [140, 60]], "Cancel", None)]
        backend._engine = lambda pixels: (boxes, None)
        elements, fault = asyncio.run(backend.extract(
            stream.getvalue(), {"x": 0.25, "y": 0.5, "width": 0.5, "height": 0.5}, (400, 200),
        ))
        self.assertIsNone(fault)
        one, two = (el.to_dict() for el in elements)
        self.assertEqual(one["rect"], {"x": 0.3, "y": 0.55, "width": 0.05, "height": 0.1})
        self.assertEqual(one["score"], 0.82)
        self.assertEqual(one["score_kind"], "cross-scale-iou")
        self.assertNotIn("score", two)
        self.assertNotIn("score_kind", two)

    @unittest.skipUnless(sys.platform == "win32", "requires the Windows native OCR runtime")
    def test_native_then_redaction_runtime_in_fresh_process(self):
        if importlib.util.find_spec("winrt") is None:
            self.skipTest("optional Windows OCR dependencies missing")
        # An import-order crash terminates the interpreter, so isolate the probe.
        probe = """
import asyncio, io, sys
from PIL import Image
from dsh_physical.ui_tree import L2OCRBackend
from dsh_physical.screen import _get_redact_ocr

async def check():
    stream = io.BytesIO()
    Image.new("RGB", (200, 100), "white").save(stream, format="PNG")
    engine = L2OCRBackend("windows-ocr", ["en", "ch"])
    _, fault = await engine.extract(stream.getvalue())
    if fault and ("language pack" in fault or "optional dependencies" in fault):
        sys.exit(77)
    if fault:
        raise RuntimeError(fault)
    if not callable(_get_redact_ocr()):
        raise RuntimeError("missing redaction engine")
    _, fault = await engine.extract(stream.getvalue())
    if fault:
        raise RuntimeError(fault)

asyncio.run(check())
"""
        result = subprocess.run([sys.executable, "-X", "faulthandler", "-c", probe],
                                cwd=Path(__file__).resolve().parents[1], capture_output=True, timeout=60)
        if result.returncode == 77:
            self.skipTest("no suitable Windows OCR language or optional dependencies")
        self.assertEqual(result.returncode, 0, result.stderr[:1500])

    def test_no_requested_language_is_a_fault(self):
        class Language:
            is_well_formed = staticmethod(lambda _: True)

            def __init__(self, tag):
                self.tag = tag

        mock_engine = Obj(is_language_supported=lambda _: False)
        mocks = {"winrt.windows.globalization": Obj(Language=Language),
                 "winrt.windows.media.ocr": Obj(OcrEngine=mock_engine),
                 "onnxruntime": Obj()}
        with patch.dict(sys.modules, mocks):
            rows, fault = asyncio.run(L2OCRBackend("windows-ocr", ["eng"]).extract(b"frame"))
        self.assertEqual(rows, [])
        self.assertIn("language pack", fault)
