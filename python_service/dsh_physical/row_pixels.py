"""Local pixel evidence for ruled lists without a native OCR provider.

Geometry proposes complete fields only. No character substitution or search
by edit distance. The optional shape check can only veto a reading.
"""

from __future__ import annotations

from functools import lru_cache
from itertools import pairwise
from string import ascii_uppercase, digits

import numpy as np
from PIL import Image, ImageDraw, ImageFont, ImageOps

from .frame_text import Box, _inset


def _field(band, top: int, contrast: int) -> tuple[Box, int, int] | None:
    # Compare each column to its own background to ignore static vertical
    # outlines, shading and margins. Include faint strokes near the field.
    lum = band.astype(np.int16)
    ink = abs(lum - np.median(lum, axis=0)) >= contrast
    x = np.flatnonzero(ink.any(axis=0))
    if not len(x):
        return None
    split = np.flatnonzero(np.diff(x) > max(9, band.shape[0] // 3))
    if not len(split):
        return None
    cut = int(split[0])
    left, right, next_left = int(x[0]), int(x[cut]) + 1, int(x[cut + 1])
    y = np.flatnonzero(ink[:, left:right].any(axis=1))
    height = int(y[-1] - y[0] + 1)
    if not (6 <= height <= 36 and 5 <= right - left <= min(240, 12 * height)):
        return None
    # A second line, a clipped title or a narrow word gap is not a column.
    if (
        y[0] < 2
        or y[-1] >= band.shape[0] - 2
        or left < 4
        or np.any(np.diff(y) > 2)
        or next_left - right < height
    ):
        return None
    next_right = int(x[split[1]] if len(split) > 1 else x[-1]) + 1
    return (left, top + int(y[0]), right, top + int(y[-1]) + 1), next_left, next_right


def identifier_column(
    panel: Image.Image, bands: list[tuple[int, int]], *, contrast: int = 36
) -> tuple[list[Box], int] | None:
    """The next field may start at a common edge or be right-aligned."""
    if not 3 <= len(bands) <= 48 or any(a[1] != b[0] for a, b in pairwise(bands)):
        return None
    pixels = np.asarray(panel.convert("L"))
    fields = []
    starts = []
    ends = []
    for top, bottom in bands:
        found = _field(pixels[top + 1 : bottom], top + 1, contrast)
        if found is None:
            return None
        box, start, end = found
        ends.append(end)
        fields.append(box)
        starts.append(start)
    lefts = [b[0] for b in fields]
    # Allow variable width in a right-aligned neighbour only when
    # its trailing edge is tight and its leading edge varies modestly.
    drift = max(starts) - min(starts)
    right_aligned = max(ends) - min(ends) <= 4 and drift <= min(b[3] - b[1] for b in fields) * 2
    if (
        max(lefts) - min(lefts) > 4
        or (drift > 5 and not right_aligned)
        or min(starts) - max(b[2] for b in fields) < 9
    ):
        return None
    return fields, min(starts) - 3


def outline_bands(panel: Image.Image) -> list[tuple[int, int, tuple[Box, ...]]]:
    """Find synchronized closed controls when compression blurred the rules.

    No interpolated controls. Require four observed borders on every row,
    two or more aligned columns and regular spacing between each pair.
    """
    if min(panel.size) < 120 or panel.width * panel.height > 2_000_000:
        return []
    lum = np.asarray(panel.convert("L"), dtype=np.float32)
    bg = np.median(lum)
    vertical = np.median(lum, axis=0) - bg
    sign = 1 if np.max(vertical) >= -np.min(vertical) else -1

    def peaks(profile, threshold):
        return np.flatnonzero(
            (profile >= threshold)
            & (profile >= np.roll(profile, 1))
            & (profile > np.roll(profile, -1))
        ).tolist()

    edges = peaks(sign * vertical, 20)
    if not 4 <= len(edges) <= 32:
        return []
    edges = [x for x in edges if np.mean(sign * (lum[:, x] - bg) >= 20) > 0.52]
    if not 4 <= len(edges) <= 12 or len(edges) % 2:
        return []
    spans = list(zip(edges[::2], edges[1::2], strict=True))
    if not all(25 <= r - l <= 180 for l, r in spans):
        return []
    if any(b[0] - a[1] < 3 for a, b in pairwise(spans)):
        return []
    strips = [np.median(lum[:, l + 3 : r - 2], axis=1) for l, r in spans]
    score = np.min([(s - bg) * sign for s in strips], axis=0)
    peaks_y = peaks(score, 22)
    if len(peaks_y) > 192:
        return []
    levels = [
        y
        for y in peaks_y
        if all(np.mean((lum[y, l + 2 : r - 1] - bg) * sign >= 12) > 0.85 for l, r in spans)
    ]
    if not 10 <= len(levels) <= 96 or len(levels) % 2:
        return []
    pairs = list(zip(levels[::2], levels[1::2], strict=True))
    gaps = [n - b for (_, b), (n, _) in pairwise(pairs)]
    heights = [b - t for t, b in pairs]
    if (
        min(gaps) < 4
        or max(gaps) > 18
        or max(gaps) - min(gaps) > 2
        or min(heights) < 15
        or max(heights) > 54
        or max(heights) - min(heights) > 2
    ):
        return []
    rules = [
        pairs[0][0] - gaps[0] // 2,
        *[(b + n) // 2 for (_, b), (n, _) in pairwise(pairs)],
        pairs[-1][1] + gaps[-1] // 2,
    ]
    if rules[0] < 0 or rules[-1] >= panel.height:
        return []
    result = []
    for (t, b), (top, bottom) in zip(pairs, pairwise(rules), strict=True):
        if not 20 <= bottom - top <= 72:
            return []
        for l, r in spans:
            # Enforce local edges. A repeated pattern alone cannot create one.
            if not 1.2 <= (r - l) / (b - t) <= 10:
                return []
            for edge in (l, r):
                if np.median(sign * (lum[t + 2 : b - 1, edge] - bg)) < 14:
                    return []
        result.append((top, bottom, tuple((l + 1, t + 1, r, b) for l, r in spans)))
    return result


def repeated_label(panel: Image.Image, owner: Box) -> bool:
    """Find a second copy anywhere in the visible view, including unruled areas.

    Mean-centred correlation also detects the same glyphs on inverted backgrounds.
    Called only for a table frame (at most two million pixels).
    """
    import cv2

    x, y, r, b = owner
    if not (0 <= x < r <= panel.width and 0 <= y < b <= panel.height):
        return True
    lum = np.asarray(panel.convert("L"))
    patch = lum[y:b, x:r]
    if patch.std() < 5:
        return True
    scores = cv2.matchTemplate(lum, patch, cv2.TM_CCOEFF_NORMED)
    # Only exclude overlapping placements of this very patch.
    scores[max(0, y - patch.shape[0] + 1) : b, max(0, x - patch.shape[1] + 1) : r] = 0
    return bool(np.max(abs(scores)) >= 0.95)


def _signature(image: Image.Image):
    box = image.point(lambda v: 255 if v > 105 else 0).getbbox()
    cell = image.crop(box).resize((16, 24), Image.Resampling.BILINEAR)
    return np.asarray(cell, dtype=np.float32) / 255


@lru_cache(maxsize=1)
def _alphabet():
    # Only bundled Pillow glyphs are cached. No screenshot or user text.
    try:
        font = ImageFont.load_default(size=44)
        refs = []
        for char in ascii_uppercase + digits:
            cell = Image.new("L", (90, 90))
            ImageDraw.Draw(cell).text((2, 2), char, font=font, fill=255)
            refs.append(_signature(cell))
        return np.stack(refs)
    except (ImportError, OSError, TypeError):
        # Older Pillow releases have no scalable default font.
        return None


def shape_conflict(panel: Image.Image, box: Box, text: str) -> bool:
    """Check only visibly separated uppercase identifiers with clean glyphs."""
    if not text.isascii() or not text.isalnum() or not text.isupper() or not 2 <= len(text) <= 20:
        return False
    patch = panel.crop(_inset(box, -1)).convert("L")
    if np.median(np.asarray(patch)) > 128:
        patch = ImageOps.invert(patch)
    patch = ImageOps.autocontrast(patch)
    ink = np.asarray(patch) > 115
    xs = np.flatnonzero(ink.any(axis=0))
    parts = np.split(xs, np.flatnonzero(np.diff(xs) > 1) + 1)
    if len(parts) != len(text):
        return False
    refs = _alphabet()
    if refs is None:
        return False
    for run, char in zip(parts, text, strict=True):
        mark = _signature(patch.crop((int(run[0]), 0, int(run[-1]) + 1, patch.height)))
        distances = np.mean(abs(refs - mark), axis=(1, 2))
        nearest = float(distances.min())
        expected = float(distances[(ascii_uppercase + digits).index(char)])
        if nearest <= 0.22 and expected - nearest >= 0.09:
            return True
    return False
