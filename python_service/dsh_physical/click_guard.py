"""Local, read-only checks on native screenshot pixels before a click.

The coordinate never changes. A match away from the dispatch point is
evidence to stop, never permission to click the match.
"""
from __future__ import annotations

import numpy as np
from PIL import Image


def _same_panel(a: Image.Image, b: Image.Image, y: int, change: np.ndarray) -> np.ndarray:
    """Clip the context vote at a fixed, screen-wide toolbar divider."""
    height = a.height
    bottom = y >= height // 2
    depth = height - 1 - y if bottom else y
    if depth > 64 or height < 120 or not 320 <= a.width <= 8192:
        return change
    length = min(height, depth + 37)
    rect = (0, height - length, a.width, height) if bottom else (0, 0, a.width, length)

    def strip(im):
        pixels = np.asarray(im.crop(rect).convert("L"), dtype=np.int16)
        return pixels[::-1] if bottom else pixels

    first, second = strip(a), strip(b)
    # A newly drawn overlay may have a line at the same height. Require the
    # same pixels on both sides of the border as well as the edge itself.
    unchanged = first == second
    stable = (unchanged[1:] & unchanged[:-1] & (np.abs(np.diff(first, axis=0)) >= 8)).mean(axis=1) >= .9
    indices = np.flatnonzero(stable[depth + 14:])
    if len(indices) == 0:
        return change
    # A clipped band has min(depth, 36) rows before the click.
    limit = min(depth, 36) + 14 + int(indices[0]) + 1
    return (change[::-1] if bottom else change)[:limit]


def _caption_changed(a: np.ndarray, b: np.ndarray, x: int, y: int, change: np.ndarray) -> bool:
    """Trace the text run through the click, including suffixes outside its core."""
    if y < 10 or y + 10 >= len(a):
        return False
    band = np.s_[y-10:y+11, max(0, x-96):x+97]
    mask = change[band]
    if mask.sum() < 12:
        return False
    center = min(96, x)
    # Trace in both frames so a shortening is symmetric with an extension.
    for pixels in (a[band], b[band]):
        # Most of the strip just above and below the letters must agree on
        # the background. Borders and other controls must not bridge words.
        rim = pixels[[0, -1]].astype(np.int16)
        bg = rim[0, center]
        flat = (np.abs(rim - bg) <= 16).all(axis=(0, 2))
        ink = np.max(np.abs(pixels - bg), axis=2) > 40
        cols = np.flatnonzero(ink.any(axis=0) & flat)
        if not cols.size:
            continue
        for run in np.split(cols, np.flatnonzero(np.diff(cols) > 9) + 1):
            if run[0] > center+4 or run[-1] < center-4 or not flat[run[0]:run[-1]+1].all():
                continue
            edited = ink[:, run] & mask[:, run]
            if edited.sum() >= 12 and edited.any(axis=0).sum() >= 4 and edited.any(axis=1).sum() >= 5:
                return True
    return False


def _row_heading(a: np.ndarray, b: np.ndarray, x: int, y: int) -> tuple[slice, slice] | None:
    """Bound the row/card using long, aligned dividers bracketing the click."""
    import cv2
    top, end = max(0, y-160), min(len(a), y+161)
    # Start with one column. Scan a full line only where there is a strong edge.
    segment = a[top:end, x].astype(np.int16)
    edges = np.flatnonzero(np.abs(np.diff(segment)) >= 8) + top
    upper, lower = None, None
    for idx in sorted(edges, key=lambda i: abs(i-y)):
        if (idx < y and upper) or (idx >= y and lower):
            continue
        wall = cv2.absdiff(a[idx:idx+1], a[idx+1:idx+2])[0] >= 8
        gaps = np.flatnonzero(~wall)
        i = gaps.searchsorted(x)
        left_edge = int(gaps[i-1])+1 if i else 0
        right_edge = int(gaps[i]) if i < len(gaps) else a.shape[1]
        if right_edge - left_edge < 160:
            continue
        if idx < y:
            upper = int(idx)+1, left_edge, right_edge
        else:
            lower = int(idx)+1, left_edge, right_edge
        if upper and lower:
            break
    if not upper or not lower:
        return None
    start, left, right = upper
    stop, lo, hi = lower
    if max(abs(left-lo), abs(right-hi)) > 10 or not 20 <= stop-start <= 160:
        return None
    # Compare the leading text in the first line(s), avoiding the dividers.
    region = np.s_[start+2:min(stop-2, start+40), left:min(left+220, right)]
    header = a[region]
    if header.std() < 15 or cv2.norm(header, b[region], cv2.NORM_INF) < 33:
        return None
    if cv2.matchTemplate(b[region], header, cv2.TM_CCOEFF_NORMED)[0, 0] >= .78:
        return None
    return region


def _heading_shifted(a: np.ndarray, b: np.ndarray, region: tuple[slice, slice], dx: int, dy: int) -> bool:
    """A changed title must match at the displacement of another repeated control."""
    import cv2
    rows, cols = region
    top, bottom = rows.start + dy, rows.stop + dy
    left, right = cols.start + dx, cols.stop + dx
    height, width = a.shape
    if top < 0 or left < 0 or bottom > height or right > width:
        return False
    there = np.s_[max(0, top-2):bottom+2, max(0, left-2):right+2]
    # A disappearing control may no longer be present beside its moved
    # title. Conversely, the incoming title can be from a different row.
    for source, dest in ((a, b), (b, a)):
        text = source[region]
        if text.std() < 15:
            continue
        if (cv2.matchTemplate(dest[there], text, cv2.TM_CCOEFF_NORMED).max() >= .90 and
                cv2.matchTemplate(source[there], text, cv2.TM_CCOEFF_NORMED).max() < .78):
            return True
    return False


def _copies(image: np.ndarray, tile: np.ndarray):
    """Propose distinct peaks at half size, then refine at native resolution."""
    import cv2

    def half(img):
        return cv2.resize(img, None, fx=.5, fy=.5, interpolation=cv2.INTER_AREA)

    method = cv2.TM_CCOEFF_NORMED
    coarse = cv2.matchTemplate(half(image), half(tile), method)
    peaks = (coarse >= .55) & (coarse == cv2.dilate(coarse, np.ones((5, 5), np.uint8)))
    iy, ix = np.nonzero(peaks)
    h, w = tile.shape[0] // 2, tile.shape[1] // 2
    for i in np.argsort(-coarse[iy, ix], kind="stable")[:48]:
        sx, sy = 2 * int(ix[i]), 2 * int(iy[i])
        x0, y0 = max(0, sx-2), max(0, sy-2)
        area = np.s_[y0:sy+2*h+4, x0:sx+2*w+4]
        _, score, _, (px, py) = cv2.minMaxLoc(cv2.matchTemplate(image[area], tile, method))
        if score >= .92:
            yield x0 + px + w, y0 + py + h, score, area


def _changed_identity(before: Image.Image, after: Image.Image, x: int, y: int) -> str | None:
    """Find a displaced copy, or the same control paired with a displaced label."""
    # A row title can be far to the left of its action. Preserve the wider
    # strip for divider and title checks only. Keep the 48-peak icon search
    # on the original crop so distant duplicates cannot crowd out local ones.
    left, top = max(0, x - 2048), max(0, y - 512)
    rect = (left, top, min(before.width, x + 705), min(before.height, y + 513))
    first, second = (np.asarray(im.crop(rect).convert("L")) for im in (before, after))
    if np.array_equal(first, second):
        return None
    start = max(0, x - left - 704)
    u, v = x - left - start, y - top
    a, b = first[:, start:], second[:, start:]
    heading = _row_heading(first, second, x - left, v)
    if start and heading is None and np.array_equal(a, b):
        return None
    height, width = a.shape
    # Expand horizontally when a flat button interior obscures its text.
    for w, h in ((16, 8), (44, 10)):
        if min(u - w, v - h, width - 1 - u - w, height - 1 - v - h) < 0:
            return None
        tile = a[v-h:v+h+1, u-w:u+w+1]
        if tile.std() >= 10:
            break
    else:
        return None
    import cv2
    method = cv2.TM_CCOEFF_NORMED
    if w > 16 and cv2.matchTemplate(b[v-h:v+h+1, u-w:u+w+1], tile, method)[0, 0] < .70:
        return "identity"

    for px, py, score, area in _copies(b, tile):
        dx, dy = px - u, py - v
        if abs(dx) <= 8 and abs(dy) <= 6:
            continue
        old = cv2.matchTemplate(a[area], tile, method).max()
        if old < .70 and score >= .93:
            if min(abs(dx), abs(dy)) <= 3 and max(abs(dx), abs(dy)) >= 18:
                return "duplicate"
            # Diagonal candidates need support from the surrounding panel.
            x1, x2 = max(u-124, 0, -dx), min(u+124, width, width-dx)
            y1, y2 = max(v-40, 0, -dy), min(v+40, height, height-dy)
            p = a[y1:y2, x1:x2]
            q = b[y1+dy:y2+dy, x1+dx:x2+dx]
            if (p.size >= 7500 and cv2.matchTemplate(q, p, method)[0, 0] > .90 and
                    cv2.matchTemplate(b[y1:y2, x1:x2], p, method)[0, 0] < .97):
                return "duplicate"
        if old >= .90 and _label_moved(a, b, u, v, dx, dy):
            return "identity"
    # The original control may have vanished. Independently examine the
    # planned layout so its candidate offsets cannot displace fresh peaks.
    if heading:
        for px, py, _, _ in _copies(a, tile):
            dx, dy = px - u, py - v
            if max(abs(dx), abs(dy)) >= 18 and _heading_shifted(first, second, heading, dx, dy):
                return "identity"
    return None


def _label_moved(a: np.ndarray, b: np.ndarray, x: int, y: int, dx: int, dy: int) -> bool:
    """Require a distinctive label to vanish here and appear beside the matching control."""
    import cv2
    height, width = a.shape
    # Sample both sides of a row, then the heading above a card.
    def correlation(a, b):
        return cv2.matchTemplate(a, b, cv2.TM_CCOEFF_NORMED)[0, 0]

    for ox, oy in ((-96, 0), (96, 0), (-192, 0), (192, 0), (-300, 0), (300, 0),
                   (-48, -80), (48, -80), (-48, -50), (48, -50), (0, -60)):
        left, top = x + ox - 48, y + oy - 12
        if (min(left, left+dx, top, top+dy) < 0 or max(left, left+dx)+96 > width
                or max(top, top+dy)+24 > height):
            continue
        here = np.s_[top:top+24, left:left+96]
        there = np.s_[top+dy:top+dy+24, left+dx:left+dx+96]
        planned = a[here]
        if cv2.norm(planned, b[here], cv2.NORM_INF) < 33 or planned.std() < 10:
            continue
        if (correlation(b[there], planned) >= .94
                and max(correlation(a[there], planned), correlation(b[here], planned)) < .70):
            return True
    return False


def click_change(planned: Image.Image, current: Image.Image, x: int, y: int) -> str | None:
    """Detect changes at the *actual* dispatch pixel. Never move the click."""
    if (planned.size != current.size or not (0 <= x < planned.width and 0 <= y < planned.height)):
        return "geometry"
    # Compare RGB before any overlay, crop scaling or lossy transport. A tight
    # core catches small labels; the wider bands catch row and list replacement.
    left, top = max(x - 180, 0), max(y - 128, 0)
    box = (left, top, min(x + 181, planned.width), min(y + 129, planned.height))
    u, v = x - left, y - top
    a = np.asarray(planned.crop(box).convert("RGB"))
    b = np.asarray(current.crop(box).convert("RGB"))
    change = np.max(np.abs(a.astype(np.int16) - b), axis=2) > 32

    def band(w, h):
        return change[max(v - h, 0):v + h + 1, max(u - w, 0):u + w + 1]

    if band(9, 7).any() or band(20, 12).sum() > 6:
        return "target"
    region = band(90, 36)
    if region.any(axis=0).sum() >= 65:
        if _same_panel(planned, current, y, region).any(axis=0).sum() >= 65:
            return "context"
    # Look for new copies of the same label nearby. A static row of identical
    # icons is not a new copy. A flat patch carries no identifying information.
    if (u >= 16 and v >= 8 and u + 16 < a.shape[1] and v + 8 < a.shape[0]
            and not np.array_equal(a, b)):
        patch = a[v - 8:v + 9, u - 16:u + 17]
        if patch.std(axis=(0, 1)).max() >= 18:
            import cv2
            scores = cv2.matchTemplate(b, patch, cv2.TM_CCOEFF_NORMED)
            scores[max(0, v - 8 - 6):v - 8 + 7, max(0, u - 16 - 8):u - 16 + 9] = -1
            if scores.max() >= .93:
                old = cv2.matchTemplate(a, patch, cv2.TM_CCOEFF_NORMED)
                if ((scores >= .93) & (old < .75)).any():
                    return "duplicate"
    if _caption_changed(a, b, u, v, change):
        return "identity"
    # The entire local patch can remain identical when a card is replaced.
    return _changed_identity(planned, current, x, y)
