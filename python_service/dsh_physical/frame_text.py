"""Read-only OCR matching and local pixel constraints for one captured view."""
from __future__ import annotations

from dataclasses import dataclass
import math
import unicodedata
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from .frame_control import Control

from PIL import Image, ImageChops

Box = tuple[int, int, int, int]


@dataclass(frozen=True)
class Target:
    """Native coordinates, retained in the frame ring. Never use a match to redirect a click."""
    view: Box
    label: Box
    owner: Box | None
    card: Box | None = None
    columns: tuple[Box, ...] = ()
    control: Control | None = None

    @property
    def point(self) -> tuple[int, int]:
        x0, y0, x1, y1 = self.label
        return (x0 + x1) // 2, (y0 + y1) // 2

    def unchanged(self, before: Image.Image, after: Image.Image) -> bool:
        # Include the boundary of the recognized text, even when the center is blank.
        for box in (self.owner, self.label):
            if box is None:
                continue
            left, top, right, bottom = box
            margin = min(10, max(2, (bottom - top) // 3))
            area = (max(self.view[0], left-margin), max(self.view[1], top-2),
                    min(self.view[2], right+margin), min(self.view[3], bottom+2))
            delta = ImageChops.difference(before.crop(area).convert("RGB"), after.crop(area).convert("RGB"))
            if any(high > 16 for _, high in delta.getextrema()):
                return False
        for strip in self.columns:
            diff = ImageChops.difference(before.crop(strip).convert("RGB"), after.crop(strip).convert("RGB"))
            if any(high > 16 for _, high in diff.getextrema()):
                return False
        if self.columns and self.owner and not self.card:
            # Only re-scan the bounded table view if other pixels changed.
            # A duplicate can appear outside the original column.
            from .row_pixels import repeated_label

            left, top, _, _ = self.view
            x, y, r, b = self.owner
            current = after.crop(self.view).convert("RGB")
            if (ImageChops.difference(before.crop(self.view).convert("RGB"), current).getbbox()
                    and repeated_label(current, (x-left, y-top, r-left, b-top))):
                return False
        if self.card:
            x,y,r,b = self.card
            # Along with the distant title, check that the enclosing border
            # survives. A changing value inside can remain irrelevant.
            for edge in [(x,y,r,y+3),(x,b-3,r,b),(x,y,x+3,b),(r-3,y,r,b)]:
                delta = ImageChops.difference(before.crop(edge).convert("RGB"), after.crop(edge).convert("RGB"))
                if any(high > 16 for _, high in delta.getextrema()):
                    return False
        return True


def normalize(value: str) -> str:
    # Compare the whole label. Do not merge numbers, punctuation, or confusable identifiers.
    return " ".join(unicodedata.normalize("NFC", value).lower().split())


def _box(element, view: Box) -> Box | None:
    rect = element.rect
    x, y, w, h = (rect.get(k) for k in ("x", "y", "width", "height"))
    if not all(type(v) in (int, float) and math.isfinite(v) for v in (x, y, w, h)):
        return None
    if min(x, y) < 0 or min(w, h) <= 0 or max(x+w, y+h) > 1.0000001:
        return None
    left, top, right, bottom = view
    width, height = right-left, bottom-top
    box = (left+round(x*width), top+round(y*height), left+round((x+w)*width), top+round((y+h)*height))
    if box[2]-box[0] < 3 or box[3]-box[1] < 3:
        return None
    return box


def _reliable(element, minimum=.80) -> bool:
    score = element.score
    return type(score) in (int, float) and minimum <= score <= 1 and element.source == "L2-ocr"


@dataclass(frozen=True)
class Recheck:
    word: str
    box: Box
    first_score: float

    def crop(self, view: Box) -> Box:
        x0, y0, x1, y1 = self.box
        pad = y1-y0
        return (max(view[0], x0-2*pad), max(view[1], y0-pad),
                min(view[2], x1+2*pad), min(view[3], y1+pad))

    def agrees(self, elements, crop: Box) -> bool:
        # A different crop/scale must read the same whole label in the same place.
        # Correlated OCR errors are still possible. These scores are not probabilities.
        # A zoomed view can also include text from adjacent rows. Only boxes
        # intersecting the original are evidence for or against this reading.
        a = self.box
        matches = []
        for el in elements:
            if normalize(el.name) != self.word:
                continue
            b = _box(el, crop)
            if not b:
                return False
            if min(a[2], b[2]) > max(a[0], b[0]) and min(a[3], b[3]) > max(a[1], b[1]):
                matches.append(el)
        if len(matches) != 1 or not _reliable(matches[0], .60):
            return False
        rect = _box(matches[0], crop)
        if not rect:
            return False
        b = rect
        area_a = (a[2]-a[0]) * (a[3]-a[1])
        area_b = (b[2]-b[0]) * (b[3]-b[1])
        overlap = max(0, min(a[2], b[2])-max(a[0], b[0])) * max(0, min(a[3], b[3])-max(a[1], b[1]))
        # A tight geometric repeat may corroborate one stronger reading.
        # Require at least one score >= .70 and never accept a weak pair.
        if max(self.first_score, matches[0].score) < .70:
            return False
        required = .60 if min(self.first_score, matches[0].score) >= .70 else .80
        return overlap >= required * (area_a + area_b - overlap)


@dataclass(frozen=True)
class Candidate:
    target: Target
    checks: tuple[Recheck, ...]


def locate(elements, view: Box, keyword: str, row_label: str | None) -> Candidate | str:
    """Choose only a unique, well supported pair. Include weak matches in ambiguity checks."""
    word = normalize(keyword)
    row = normalize(row_label) if row_label is not None else None
    if not word or row is not None and (not row or row == word):
        return "invalid_query"
    labels = [(normalize(el.name), el) for el in elements]
    matches = [el for name, el in labels if name == word]
    checks = []
    owner = None
    if row is not None:
        owners = [el for name, el in labels if name == row]
        if not owners:
            return "owner_missing"
        if len(owners) != 1:
            return "owner_ambiguous"
        owner = _box(owners[0], view)
        if not owner or not _reliable(owners[0], .60):
            return "uncertain"
        if not _reliable(owners[0]):
            checks.append(Recheck(row, owner, owners[0].score))
    candidates = []
    for el in matches:
        rect = _box(el, view)
        if not rect:
            return "uncertain"
        if owner is not None:
            height = max(owner[3]-owner[1], rect[3]-rect[1])
            distance = abs((owner[1]+owner[3]) - (rect[1]+rect[3])) / 2
            if distance > min(54, 1.35 * height):
                continue
            if max(owner[0], rect[0]) < min(owner[2], rect[2]):
                return "uncertain"
        candidates.append((el, rect))
    if not candidates:
        return "target_missing"
    if len(candidates) != 1:
        return "target_ambiguous"
    el, rect = candidates[0]
    if not _reliable(el, .60):
        return "uncertain"
    if owner is not None:
        # Missing buttons in dense tables must not borrow the next row's button.
        # A peer in the same label column at least as close makes the pair unsafe.
        mid = rect[1]+rect[3]
        for _, peer in labels:
            if peer is owners[0]:
                continue
            other = _box(peer, view)
            if other and min(abs(other[0]-owner[0]), abs(other[2]-owner[2])) <= (owner[3]-owner[1]) and (
                abs(other[1]+other[3]-mid) <= abs(owner[1]+owner[3]-mid)
            ):
                return "uncertain"
    if not _reliable(el):
        checks.append(Recheck(word, rect, el.score))
    return Candidate(Target(view, rect, owner), tuple(checks))


def _read_boxes(image: Image.Image, boxes: list[Box], recognize, *, grayscale=False, verbatim=False):
    """Batch only bounded text lines. Detector output alone never supplies a new point."""
    import numpy as np
    if not boxes or not callable(recognize):
        return []
    if any(not (0 <= x0 < x1 <= image.width and 0 <= y0 < y1 <= image.height)
           or (x1-x0)*(y1-y0) > 320_000 or not .5 <= (x1-x0)/(y1-y0) <= 18 for x0,y0,x1,y1 in boxes):
        return []
    def pixels(box):
        piece = image.crop(box)
        if grayscale:
            piece = piece.convert("L")
        return np.array(piece.convert("RGB"))

    labels, _ = recognize([pixels(box) for box in boxes])
    if len(labels) != len(boxes):
        return []
    return [(text if verbatim else normalize(text), float(score)) for text, score in labels]


def corroborate(data: bytes, candidate: Candidate, recognize) -> bool:
    """A fast path for a second reading. Keep the locator's geometry immutable."""
    import io
    view = candidate.target.view
    boxes = []
    for check in candidate.checks:
        x, y, r, b = check.box
        expanded = max(view[0], x-2), max(view[1], y-2), min(view[2], r+2), min(view[3], b+2)
        if expanded == check.box:
            return False
        boxes.extend([check.box, expanded])
    with Image.open(io.BytesIO(data)) as image:
        words = _read_boxes(image, boxes, recognize)
    return len(words) == len(boxes) and all(
        text == candidate.checks[i//2].word and .70 <= score <= 1
        for i, (text,score) in enumerate(words)
    )


def _rectangles(image):
    """Closed, high-fill contours. Work only inside the visible view."""
    import cv2
    import numpy as np
    edges = cv2.Canny(np.asarray(image.convert("L")), 20, 50)
    contours, _ = cv2.findContours(edges, cv2.RETR_LIST, cv2.CHAIN_APPROX_SIMPLE)
    if len(contours) > 20000:
        return []
    rects = set()
    for contour in contours:
        x, y, w, h = cv2.boundingRect(contour)
        if (w >= 24 and h >= 14 and cv2.contourArea(contour) >= .82*w*h
                and min(x,y) > 0 and x+w < image.width and y+h < image.height):
            rects.add((x,y,x+w,y+h))
            if len(rects) > 256:
                return []
    # Canny finds the inside and outside of a stroked border. Collapse
    # only nested outlines whose four edges all differ by at most 3px.
    return sorted(r for r in rects if not any(
        _contains(r, inner) and max(abs(i-j) for i,j in zip(r,inner)) <= 3
        for inner in rects
    ))


def _contains(outer: Box, inner: Box) -> bool:
    return outer[0] < inner[0] and outer[1] < inner[1] and inner[2] < outer[2] and inner[3] < outer[3]


def _inset(box: Box, n: int) -> Box:
    return box[0]+n, box[1]+n, box[2]-n, box[3]-n


def in_card(data: bytes, view: Box, elements, keyword: str, heading: str, recognize) -> Candidate | str:
    """Read a unique card heading, then corroborate enclosed controls at two insets."""
    import io
    word, title = normalize(keyword), normalize(heading)
    if not word or not title or word == title:
        return "invalid_query"
    owners = [e for e in elements if normalize(e.name) == title]
    if len(owners) != 1:
        return "owner_ambiguous" if owners else "owner_missing"
    owner = _box(owners[0], view)
    if not owner or not _reliable(owners[0], .60) or not callable(recognize):
        return "uncertain"
    x, y, right, bottom = view
    if (right-x)*(bottom-y) > 5_000_000:
        return "uncertain"
    with Image.open(io.BytesIO(data)) as image:
        rects = [(a+x,b+y,c+x,d+y) for a,b,c,d in _rectangles(image.crop(view))]
        cards = [r for r in rects if _contains(r,owner) and r[2]-r[0] >= 100 and r[3]-r[1] >= 65
                 and owner[3]-r[1] <= .48*(r[3]-r[1])]
        if not cards:
            return "uncertain"
        frame = min(cards,key=lambda r:(r[2]-r[0])*(r[3]-r[1]))
        # Reject overlapping interpretations of the title at different scales.
        if any(not _contains(r,frame) and max(abs(i-j) for i,j in zip(r,frame)) > 3 for r in cards):
            return "uncertain"
        buttons = [r for r in rects if _contains(frame,r) and r[1] >= owner[3]
                   and 1.25 <= (r[2]-r[0])/(r[3]-r[1]) <= 12 and r[3]-r[1] <= .45*(frame[3]-frame[1])]
        if not buttons:
            return "target_missing"
        if len(buttons) > 8:
            return "uncertain"
        boxes = [owner] + [_inset(b,k) for b in buttons for k in (1,2)]
        # Use luminance for small, saturated button captions. Both crops
        # must agree without mapping visually similar letters or digits.
        reads = _read_boxes(image, boxes, recognize, grayscale=True)
        if len(reads) != len(boxes) or reads[0][0] != title or not .60 <= reads[0][1] <= 1:
            return "uncertain"
        if owners[0].score < .70 or reads[0][1] < .70:
            # Vary context independently. Batched OCR pads to a shared width.
            # Two margins must give consistent exact readings.
            # Never extend the comparison into a neighboring card or beyond the view.
            larger = _inset(owner,-3)
            if not _contains(frame, larger):
                return "uncertain"
            best = reads[0][1]
            for area in (_inset(owner,-1), larger):
                more = _read_boxes(image, [area], recognize, grayscale=True)
                if not more or more[0][0] != title or not .70 <= more[0][1] <= 1:
                    return "uncertain"
                best = max(best, more[0][1])
            if best < .75:
                return "uncertain"
            owner = larger
    matches = []
    for index, box in enumerate(buttons):
        a, b = reads[1+2*index:3+2*index]
        if a[0] != b[0] or not a[0] or not (.60 <= a[1] <= 1 and .60 <= b[1] <= 1):
            return "uncertain"
        if word == a[0]:
            if max(a[1], b[1]) < .70:
                return "uncertain"
            matches.append(box)
    if len(matches) != 1:
        return "target_ambiguous" if matches else "target_missing"
    button = matches[0]
    # OCR can see unboxed duplicates. An exact competing label inside the
    # same card must also veto the result.
    for el in elements:
        if normalize(el.name) != word:
            continue
        other = _box(el, view)
        if not other:
            return "uncertain"
        if _contains(frame,other) and not _contains(_inset(button,-3),other):
            return "target_ambiguous"
    return Candidate(Target(view, button, owner, frame), ())
