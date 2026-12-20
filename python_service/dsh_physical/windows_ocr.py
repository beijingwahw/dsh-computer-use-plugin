"""Optional Windows.Media.Ocr adapter for the bounded L2 worker."""
from __future__ import annotations

import asyncio
import math
import re
import sys
import unicodedata
from collections import defaultdict
from contextlib import closing

from .errors import ErrorKind, PhysicalError


def _chroma(image, x, y, width, height):
    # Compare channel ranges, not brightness. A blue link embedded in dark
    # text can have exactly the same leading and trailing gaps as normal prose.
    if image is None:
        return (0, 0, 0)
    bounds = (max(0, math.floor(x)), max(0, math.floor(y)),
              min(image.width, math.ceil(x + width)), min(image.height, math.ceil(y + height)))
    if bounds[0] >= bounds[2] or bounds[1] >= bounds[3]:
        return (0, 0, 0)
    ranges = [hi - lo for lo, hi in image.crop(bounds).getextrema()]
    return tuple(v - min(ranges) for v in ranges)


def _phrases(lines, image=None):
    """Keep nearby words together without spanning toolbar gaps or clipping a label's box."""
    for line in lines:
        text = ""
        previous = (0, 0, 0)
        for word in line.words:
            rect, piece = word.bounding_rect, word.text.strip()
            x, y, w, h = rect.x, rect.y, rect.width, rect.height
            if not piece or w <= 0 or h <= 0 or not all(map(math.isfinite, (x, y, w, h))):
                continue
            space = "" if re.match(r"[\u3400-\u9fff]", piece) else " "
            chroma = _chroma(image, x, y, w, h)
            changed = any(abs(a - b) >= 80 for a, b in zip(previous, chroma))
            previous = chroma
            if text and (changed or x < left or x - right > min(h, bottom - top) * 0.65
                         or min(bottom, y + h) <= max(top, y)
                         or len(text + space + piece) > 20):
                yield [[left, top], [right, bottom]], text, None
                text = ""
            if not text:
                text, left, top, right, bottom = piece, x, y, x + w, y + h
            else:
                text += space + piece
                top, right, bottom = min(top, y), max(right, x + w), max(bottom, y + h)
        if text:
            yield [[left, top], [right, bottom]], text, None


def _agreement(first, second, sx, sy):
    """Measure localization repeatability. Only identical text at the same place can agree."""
    def key(text):
        return unicodedata.normalize("NFKC", text).casefold().strip()

    by_label = defaultdict(list)
    for ((l, t), (r, b)), label, _ in second:
        by_label[key(label)].append((l / sx, t / sy, r / sx, b / sy))
    for box, label, _ in first:
        (x0, y0), (x1, y1) = box
        best = 0.0
        for l, t, r, b in by_label.get(key(label), ()):
            area = max(0, min(x1, r) - max(x0, l)) * max(0, min(y1, b) - max(y0, t))
            union = (x1 - x0) * (y1 - y0) + (r - l) * (b - t) - area
            if union > 0:
                best = max(best, area / union)
        # Tree readers may still see uncorroborated text. Image-based action
        # grounding consumes only measured evidence, never a guessed probability.
        yield box, label, min(1.0, best) if best >= 0.5 else None


class WindowsOCR:
    """Construct native objects and await recognition on the same worker thread."""

    def __init__(self, languages: list[str]):
        if sys.platform == "win32":
            # Loading the packaged ONNX runtime after native OCR can crash in
            # _pybind_state when the independent redaction path first runs.
            # Pin import order per process, before invoking any WinRT OCR APIs.
            try:
                import onnxruntime  # noqa: F401
            except (ImportError, OSError) as exc:
                raise PhysicalError(ErrorKind.OCR_UNAVAILABLE, "ONNX runtime preload failed") from exc
        try:
            from winrt.windows.globalization import Language
            from winrt.windows.media.ocr import OcrEngine
        except ImportError as exc:
            raise PhysicalError(
                ErrorKind.OCR_UNAVAILABLE, "Windows OCR requires the windows-ocr optional dependencies",
            ) from exc
        aliases = {"eng": "en", "ch": "zh-Hans", "chi_sim": "zh-Hans", "chi_tra": "zh-Hant"}
        for value in languages:
            tag = aliases.get(value.lower(), value)
            if Language.is_well_formed(tag) and OcrEngine.is_language_supported(Language(tag)):
                self.language = tag
                return
        raise PhysicalError(ErrorKind.OCR_UNAVAILABLE, "No requested Windows OCR language pack installed")

    def __call__(self, pixels):
        return asyncio.run(self._recognize(pixels)), None

    async def _recognize(self, pixels):
        from PIL import Image
        from winrt.windows.globalization import Language
        from winrt.windows.media.ocr import OcrEngine

        height, width = pixels.shape[:2]
        if max(width, height) > OcrEngine.max_image_dimension:
            raise PhysicalError(ErrorKind.OCR_UNAVAILABLE, "Frame exceeds Windows OCR image limit")
        engine = OcrEngine.try_create_from_language(Language(self.language))
        if engine is None:
            raise PhysicalError(ErrorKind.OCR_UNAVAILABLE, "Windows OCR language no longer available")
        image = Image.fromarray(pixels)
        first = await self._view(engine, image)
        if not first:
            return []
        scale = 1.5 if max(width, height) <= 2048 else 0.8
        size = (max(1, round(width * scale)), max(1, round(height * scale)))
        if size == image.size:
            return first
        second = await self._view(engine, image.resize(size, Image.Resampling.LANCZOS))
        return list(_agreement(first, second, size[0] / width, size[1] / height))

    @staticmethod
    async def _view(engine, image):
        from winrt.windows.graphics.imaging import BitmapPixelFormat, SoftwareBitmap
        from winrt.windows.storage.streams import DataWriter

        with closing(DataWriter()) as writer:
            writer.write_bytes(image.convert("L").tobytes())
            with closing(SoftwareBitmap.create_copy_from_buffer(
                writer.detach_buffer(), BitmapPixelFormat.GRAY8, *image.size,
            )) as bitmap:
                result = await engine.recognize_async(bitmap)
                return list(_phrases(result.lines, image))
