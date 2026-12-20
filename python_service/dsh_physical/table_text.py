"""Evidence from ruled tables with repeated, outlined controls.

This is a read-only refinement of a single visible view. No application-specific
names, slot numbers, inferred clicks or target movement.
"""

from __future__ import annotations

import io
import sys
from dataclasses import dataclass
from itertools import pairwise

import numpy as np
from PIL import Image, ImageFilter, ImageOps

from .errors import PhysicalError
from .frame_text import (
    Box,
    Candidate,
    Target,
    _box,
    _inset,
    _read_boxes,
    _rectangles,
    _reliable,
    normalize,
)


@dataclass(frozen=True)
class Row:
    top: int
    bottom: int
    controls: tuple[Box, ...]


def _rows(panel: Image.Image) -> list[Row]:
    """Find separators from the image, without relying on a fixed row pitch."""
    if panel.width < 160 or panel.height < 64 or panel.width * panel.height > 2_000_000:
        return []
    lum = np.asarray(panel.convert("L"), dtype=np.int16)
    line = (
        (abs(lum[1:-1] - lum[:-2]) >= 9)
        & (abs(lum[1:-1] - lum[2:]) >= 9)
        & (abs(lum[:-2] - lum[2:]) <= 4)
    )
    rules = (np.flatnonzero(line.mean(axis=1) >= 0.65) + 1).tolist()
    if not 4 <= len(rules) <= 64:
        return []
    borders = _rectangles(panel)
    rows = []
    for top, bottom in pairwise(rules):
        height = bottom - top
        if not 20 <= height <= 72:
            continue
        buttons = tuple(
            b
            for b in borders
            if top < b[1]
            and b[3] < bottom
            and 0.33 * height <= b[3] - b[1] <= 0.96 * height
            and 1.2 <= (b[2] - b[0]) / (b[3] - b[1]) <= 10
            and abs((b[1] + b[3]) - (top + bottom)) <= 0.36 * height
        )
        if buttons:
            rows.append(Row(top, bottom, buttons))
    return rows if 3 <= len(rows) <= 48 else []


def _native(panel: Image.Image, languages: list[str]):
    """An optional second local reader, using only already installed language packs."""
    if sys.platform != "win32" or max(panel.size) > 2000:
        return None
    try:
        from .windows_ocr import WindowsOCR

        reader = WindowsOCR(languages)
        size = (panel.width * 2, panel.height * 2)
        words, _ = reader(np.array(panel.resize(size, Image.Resampling.LANCZOS)))
        return [
            ((round(l / 2), round(t / 2), round(r / 2), round(b / 2)), normalize(text), overlap)
            for ((l, t), (r, b)), text, overlap in words
        ]
    except (
        PhysicalError,
        ImportError,
        OSError,
        RuntimeError,
        TypeError,
        ValueError,
        OverflowError,
    ):
        return None


def _same(a: Box, b: Box) -> bool:
    w = max(0, min(a[2], b[2]) - max(a[0], b[0]))
    h = max(0, min(a[3], b[3]) - max(a[1], b[1]))
    return w * h >= 0.60 * max((a[2] - a[0]) * (a[3] - a[1]), (b[2] - b[0]) * (b[3] - b[1]))


def _same_label(a: Box, b: Box) -> bool:
    # Readers can disagree on vertical whitespace around the same glyphs.
    # Only reconcile identical strings with closely aligned horizontal edges.
    return _same(a, b) or (
        max(abs(a[0] - b[0]), abs(a[2] - b[2])) <= 4
        and abs((a[1] + a[3]) - (b[1] + b[3])) <= 6
        and min(a[3], b[3]) - max(a[1], b[1]) >= 0.9 * min(a[3] - a[1], b[3] - b[1])
    )


def _covers_point(box: Box, point: tuple[int, int]) -> bool:
    return box[0] <= point[0] < box[2] and box[1] <= point[1] < box[3]


def _han(text: str) -> bool:
    return bool(text) and all("\u3400" <= c <= "\u9fff" for c in text)


def _strong_pair(text: str, scores: tuple[float, float], recognize) -> bool:
    """Some CTC readers count an extra zero in their confidence denominator.

    Probe the actual decoder with two synthetic tokens and known probabilities.
    Never change published OCR scores or relax gates for an unknown decoder.
    """
    if not all(0.60 <= v <= 1 for v in scores):
        return False
    if max(scores) >= 0.70:
        return True
    if not (len(text) == 2 and _han(text) and 0.63 <= max(scores) <= 2 / 3 + 0.00001):
        return False
    decoder = getattr(getattr(recognize, "postprocess_op", None), "decode", None)
    if not callable(decoder):
        return False
    try:
        result = decoder(
            np.array([[1, 2, 0], [1, 0, 0]]),
            np.array([[1.0, 0.5, 0], [0.8, 0, 0]]),
            is_remove_duplicate=True,
        )
        return (
            len(result) == 2
            and len(result[0][0]) == 2
            and len(result[1][0]) == 1
            and abs(float(result[0][1]) - 0.50) < 1e-6
            and abs(float(result[1][1]) - 0.40) < 1e-6
        )
    except (TypeError, ValueError, AttributeError, IndexError, KeyError, RuntimeError):
        return False


def _han_views(panel: Image.Image, control: Box) -> list[np.ndarray]:
    """Exclude blank button margins while retaining every visible stroke."""
    inner = _inset(control, 1)
    if not (0 <= inner[0] < inner[2] <= panel.width and 0 <= inner[1] < inner[3] <= panel.height):
        return []
    patch = panel.crop(inner).convert("L")
    pixels = np.asarray(patch, dtype=np.int16)
    bg = np.median(pixels)
    ink = Image.fromarray((abs(pixels - bg) > 45).astype(np.uint8)).getbbox()
    if not ink:
        return []
    x, y, r, b = ink
    if not (
        x >= 4
        and r + 4 <= patch.width
        and y >= 2
        and b + 2 <= patch.height
        and 6 <= b - y <= 36
        and 1.25 <= (r - x) / (b - y) <= 6
    ):
        return []
    if bg < 128:
        patch = ImageOps.invert(patch)
    region = ImageOps.expand(ImageOps.autocontrast(patch).crop(ink), border=(4, 2), fill=255)
    return [
        np.asarray(region.resize((region.width * n, region.height * n), method).convert("RGB"))
        for n, method in ((2, Image.Resampling.LANCZOS), (3, Image.Resampling.BICUBIC))
    ]


def _title(panel: Image.Image, owner: Box, row: Row, title: str, recognize) -> bool:
    """Verify the exact short label in two normalized local views."""
    x, y, r, b = owner
    if not (1 <= x < r < panel.width and row.top < y < b < row.bottom):
        return False
    if not (6 <= b - y <= 36 and 0.5 <= (r - x) / (b - y) <= 12):
        return False
    patch = panel.crop(_inset(owner, -1)).convert("L")
    if np.median(np.asarray(patch)) < 128:
        patch = ImageOps.invert(patch)
    patch = ImageOps.autocontrast(patch)
    ink = patch.point(lambda v: 255 if v < 165 else 0).getbbox()
    if not ink or ink[2] - ink[0] < 5 or ink[3] - ink[1] < 5:
        return False
    # Restore contrast before interpolation. Smooth jagged strokes in small
    # fonts. Never substitute one character for another.
    images = []
    for dy in (1, 2):
        if _han(title):
            # Preserve square glyph geometry and thin strokes.
            region = ImageOps.expand(patch.crop(ink), border=dy, fill=255)
            square = region.resize((region.width * 3, region.height * 3), Image.Resampling.BICUBIC)
            images.append(np.asarray(square.convert("RGB")))
            continue
        region = ImageOps.expand(patch.crop(ink), border=(2, dy), fill=255)
        enlarged = region.resize((region.width * 3, region.height * 4), Image.Resampling.BICUBIC)
        images.append(np.array(enlarged.filter(ImageFilter.GaussianBlur(1.5)).convert("RGB")))
    reads, _ = recognize(images)
    if len(reads) != 2 or not all(
        normalize(t) == title and 0.60 <= float(s) <= 1 for t, s in reads
    ):
        return False
    if _strong_pair(title, (float(reads[0][1]), float(reads[1][1])), recognize):
        return True
    # Both views agree but neither is strong. Require an additional
    # independent crop at native scale. Never arbitrate a disagreement.
    raw = _read_boxes(panel, [_inset(owner, -1)], recognize, grayscale=True)
    return len(raw) == 1 and raw[0][0] == title and 0.75 <= raw[0][1] <= 1


def _inside(row: Row, box: Box) -> bool:
    return row.top < box[1] < box[3] < row.bottom


def _repeated(control: Box, rows: list[Row]) -> bool:
    return (
        sum(
            any(abs(r[0] - control[0]) <= 3 and abs(r[2] - control[2]) <= 3 for r in row.controls)
            for row in rows
        )
        >= 3
    )


def _translate(box: Box, dx: int, dy: int) -> Box:
    return box[0] + dx, box[1] + dy, box[2] + dx, box[3] + dy


def resolve(
    panel: Image.Image,
    view: Box,
    elements,
    word: str,
    title: str,
    recognize,
    rows: list[Row],
    native,
    initial,
) -> Candidate | str | None:
    """None means no structural evidence. A named refusal vetoes the old candidate."""
    local = (0, 0, *panel.size)
    labels = [(normalize(e.name), _box(e, local), e) for e in elements]
    owners = [(b, e) for t, b, e in labels if t == title]
    corroborated = [(b, s) for b, t, s in native or [] if t == title]
    if len(owners) > 1 or len(corroborated) > 1:
        return "owner_ambiguous"
    if owners and not owners[0][0]:
        return "uncertain"
    if owners and corroborated and not _same_label(owners[0][0], corroborated[0][0]):
        return "owner_ambiguous"
    trusted = bool(
        corroborated and corroborated[0][1] is not None and 0.80 <= corroborated[0][1] <= 1
    )
    if not trusted and not (owners and _reliable(owners[0][1], 0.60)):
        return None
    owner = corroborated[0][0] if trusted else owners[0][0]
    return _verify_row(panel, view, word, title, recognize, rows, native, labels, initial, owner)


def _verify_row(
    panel, view, word, title, recognize, rows, native, labels, initial, owner, extent=None
):
    matches = [row for row in rows if _inside(row, owner)]
    if len(matches) != 1:
        return None
    row = matches[0]
    if not (1 <= len(row.controls) <= 6 and all(_repeated(c, rows) for c in row.controls)):
        return None
    if any(not (c[2] <= owner[0] or owner[2] <= c[0]) for c in row.controls):
        return None
    center = ((owner[0] + owner[2]) // 2, (owner[1] + owner[3]) // 2)
    if any(
        t != title and score is not None and score >= 0.80 and _covers_point(box, center)
        for box, t, score in native or []
    ):
        return "uncertain"
    # A native match cannot promote a part of a longer phrase, or
    # override a strong conflicting word from the full panel.
    for t, box, e in labels:
        if (
            box
            and _covers_point(box, center)
            and t != title
            and (not _same(box, owner) or _reliable(e))
        ):
            return "uncertain"
    if not (0 <= owner[0] < owner[2] <= panel.width):
        return "uncertain"
    from .row_pixels import repeated_label

    if repeated_label(panel, owner):
        return "owner_ambiguous"
    if not _title(panel, owner, row, title, recognize):
        return "uncertain"
    if _han(word):
        images = [img for b in row.controls for img in _han_views(panel, b)]
        if len(images) != 2 * len(row.controls):
            return "uncertain"
        labels_read, _ = recognize(images)
        reads = [(normalize(t), float(score)) for t, score in labels_read]
    else:
        boxes = [_inset(b, k) for b in row.controls for k in (1, 2)]
        reads = _read_boxes(panel, boxes, recognize, grayscale=True)
    if len(reads) != 2 * len(row.controls):
        return "uncertain"
    hits = []
    for i, control in enumerate(row.controls):
        (s, a), (t, b) = reads[i * 2 : i * 2 + 2]
        if not s or s != t or not (0.60 <= a <= 1 and 0.60 <= b <= 1):
            return "uncertain"
        if s == word:
            if not _strong_pair(word, (a, b), recognize):
                # Two consistent inner crops may lose context on blurred
                # edges. Never arbitrate spelling conflicts or lower the gate.
                if extent is None or _han(word):
                    return "uncertain"
                whole = _read_boxes(panel, [control], recognize, grayscale=True)
                if len(whole) != 1 or whole[0][0] != word or not 0.70 <= whole[0][1] <= 1:
                    return "uncertain"
            hits.append(control)
    if len(hits) != 1:
        return "target_ambiguous" if hits else "target_missing"
    hit = hits[0]
    # Reject a second reader's stable, competing button or contradictory name.
    for box, text, score in native or []:
        if score is None or score < 0.80 or not _inside(row, box):
            continue
        inside = _covers_point(hit, ((box[0] + box[2]) // 2, (box[1] + box[3]) // 2))
        if inside and text != word:
            return "uncertain"
        if not inside and text == word:
            return "target_ambiguous"
    # The panel-level read can veto ambiguous or competing action labels.
    for t, b, e in labels:
        if (
            b
            and _reliable(e)
            and _covers_point(hit, ((b[0] + b[2]) // 2, (b[1] + b[3]) // 2))
            and t != word
        ):
            return "uncertain"
        if t != word:
            continue
        if not b:
            return "uncertain"
        if row.top < (b[1] + b[3]) / 2 < row.bottom and not (
            hit[0] <= (b[0] + b[2]) / 2 < hit[2] and hit[1] <= (b[1] + b[3]) / 2 < hit[3]
        ):
            return "target_ambiguous"
    dx, dy = view[:2]
    if isinstance(initial, Candidate) and not _covers_point(
        _translate(hit, dx, dy), initial.target.point
    ):
        return "uncertain"
    # A second copy can appear elsewhere in the same column, even in
    # a row without a visible button. Recheck sibling actions as well.
    left, right = extent or (max(0, owner[0] - 4), min(panel.width, owner[2] + 4))
    column = (
        dx + left,
        dy + rows[0].top,
        dx + right,
        dy + rows[-1].bottom + 1,
    )
    guards = (column, *(_translate(c, dx, dy) for c in row.controls if c != hit))
    return Candidate(
        Target(view, _translate(hit, dx, dy), _translate(owner, dx, dy), columns=guards), ()
    )


@dataclass(frozen=True)
class Table:
    panel: Image.Image
    rows: list[Row]
    native: list[tuple[Box, str, float | None]] | None
    outlines: bool = False


def prepare(image: bytes, view: Box, keyword: str, row_label: str, languages) -> Table | None:
    """Called only after the route has validated and cropped the visible PNG."""
    title, word = normalize(row_label), normalize(keyword)
    if not (word and title and title != word and len(title) <= 20 and len(word) <= 20):
        return None
    if (view[2] - view[0]) * (view[3] - view[1]) > 2_000_000:
        return None
    with Image.open(io.BytesIO(image)) as source:
        panel = source.convert("RGB")
    rows = _rows(panel)
    outlines = not rows
    if outlines:
        from .row_pixels import outline_bands

        rows = [Row(*band) for band in outline_bands(panel)]
    if not rows or not any(_repeated(c, rows) for r in rows for c in r.controls):
        return None
    return Table(panel, rows, _native(panel, languages), outlines)


def _by_pixels(table: Table, view: Box, keyword: str, row_label: str, recognize):
    """Survey the entire leading column before focusing on one row.

    A missing field cannot justify selecting a different row. Missing
    geometry or a query outside the leading column needs full-panel OCR.
    """
    from .row_pixels import identifier_column, shape_conflict

    title, word = normalize(row_label), normalize(keyword)
    column = identifier_column(
        table.panel, [(r.top, r.bottom) for r in table.rows], contrast=52 if table.outlines else 36
    )
    if column is None:
        return None
    fields, end = column
    if any(end > min(c[0] for c in r.controls) for r in table.rows):
        return None
    boxes = [(l - 3, t - 2, r + 3, b + 2) for l, t, r, b in fields]
    reads = _read_boxes(table.panel, boxes, recognize, grayscale=True, verbatim=True)
    if len(reads) != len(fields):
        return None
    hits = [(i, raw, score) for i, (raw, score) in enumerate(reads) if normalize(raw) == title]
    if len(hits) > 1:
        return "owner_ambiguous"
    if not hits or any(not normalize(text) or not 0.40 <= s <= 1 for text, s in reads):
        return None
    # Re-read weak peers at a different inset. Any discrepancy sends
    # the whole column back to the full recognizer.
    weak = [j for j, (_, s) in enumerate(reads) if s < 0.50]
    if len(weak) > 4:
        return None
    if weak:
        repeated = _read_boxes(
            table.panel, [_inset(fields[j], -1) for j in weak], recognize, grayscale=True
        )
        if len(repeated) != len(weak):
            return None
        for j, (text, confidence) in zip(weak, repeated, strict=True):
            if text == title and j != hits[0][0]:
                return "owner_ambiguous"
            if text != normalize(reads[j][0]) or not 0.50 <= confidence <= 1:
                return None
    i, raw, score = hits[0]
    if score < 0.60:
        return None
    owner = fields[i]
    # Windows can split a Han title into tokens or omit it. A complete
    # leading column may supply the box, but never overrule discrepancies.
    for box, text, agreement in table.native or []:
        if text == title:
            if not _same_label(box, owner):
                return "owner_ambiguous"
        elif agreement is not None and agreement >= 0.80 and _same(box, owner):
            return "uncertain"
    if shape_conflict(table.panel, owner, raw.strip()):
        return "uncertain"
    return _verify_row(
        table.panel,
        view,
        word,
        title,
        recognize,
        table.rows,
        table.native,
        [],
        None,
        owner,
        (min(b[0] for b in fields) - 4, end),
    )


def by_column(table: Table, view: Box, keyword: str, row_label: str, recognize):
    """Avoid recognizing unrelated cells only with a complete, aligned identifier column.

    When available, the system reader surveys the full panel and the line
    reader must independently agree on the unique target. Otherwise use
    the leading column plus local verification. Missing geometry sends
    the query through the usual full-panel route.
    """
    title, word = normalize(row_label), normalize(keyword)
    native = table.native
    if not callable(recognize):
        return None
    if not native:
        return _by_pixels(table, view, keyword, row_label, recognize)
    names = [(b, s) for b, t, s in native if t == title]
    if len(names) > 1:
        return "owner_ambiguous"
    if _han(title):
        pixels = _by_pixels(table, view, keyword, row_label, recognize)
        if pixels is not None:
            return pixels
    if not names:
        return None
    owner, score = names[0]
    if score is None or not 0.80 <= score <= 1:
        return None
    column = []
    for row in table.rows:
        aligned = [b for b, _, _ in native if _inside(row, b) and abs(b[0] - owner[0]) <= 4]
        if len(aligned) != 1:
            return None
        box = aligned[0]
        if not (6 <= box[3] - box[1] <= 36 and 5 <= box[2] - box[0] <= 320):
            return None
        # A narrow gap can separate words in a single longer title.
        if any(
            _inside(row, b)
            and b != box
            and b[0] < box[2] + box[3] - box[1]
            and b[2] > box[0] - (box[3] - box[1])
            for b, _, _ in native
        ):
            return None
        column.append(box)
    if owner not in column:
        return None
    reads = _read_boxes(table.panel, [_inset(box, -2) for box in column], recognize, grayscale=True)
    if len(reads) != len(column):
        return None
    for box, (text, confidence) in zip(column, reads, strict=True):
        if text == title and box != owner:
            return "owner_ambiguous"
        if box == owner and text != title and 0.80 <= confidence <= 1:
            return "uncertain"
        if (
            not text
            or not 0.5 <= confidence <= 1
            or (box == owner and (text != title or confidence < 0.60))
        ):
            return None
    return resolve(table.panel, view, [], word, title, recognize, table.rows, native, None)


def table_candidate(
    table: Table, view: Box, elements, keyword: str, row_label: str, recognize, initial
):
    if not callable(recognize):
        return None
    return resolve(
        table.panel,
        view,
        elements,
        normalize(keyword),
        normalize(row_label),
        recognize,
        table.rows,
        table.native,
        initial,
    )
