"""Read-only, scoped Edit witnesses. Never serialize a UIA value or runtime ID."""
from __future__ import annotations

import hmac
import secrets
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

from .dpi import ensure_process_dpi_awareness

_KEY = secrets.token_bytes(32)


class EditAnchor(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    label: str = Field(min_length=1, max_length=19)
    side: Literal["right", "below"]
    box: tuple[int, int, int, int] = Field(strict=False)


class EditTarget(BaseModel):
    anchor: EditAnchor | None = None
    model_config = ConfigDict(extra="forbid", strict=True)
    label: str = Field(max_length=19)
    expected: str = Field(min_length=1, max_length=128, repr=False)
    # Primary screen physical pixels, half-open.
    box: tuple[int, int, int, int] = Field(strict=False)


def _belongs(control, window_id: str) -> bool:
    for _ in range(32):
        if control is None:
            break
        if f"win32:{control.NativeWindowHandle}" == window_id:
            return True
        control = control.GetParentControl()
    return False


def _anchor_identity(ua, anchor: EditAnchor, window_id: str, edit_box: tuple[int, ...]):
    left, top, right, bottom = anchor.box
    if not (0 <= left < right <= 1_000_000 and 0 <= top < bottom <= 1_000_000):
        return None
    label = ua.ControlFromPoint((left + right) // 2, (top + bottom) // 2)
    if (label is None or label.ControlTypeName != "TextControl" or label.Name != anchor.label
            or label.IsEnabled is not True or label.IsOffscreen is not False or not _belongs(label, window_id)):
        return None
    runtime = tuple(int(x) for x in label.GetRuntimeId())
    rect = label.BoundingRectangle
    box = rect.left, rect.top, rect.right, rect.bottom
    if not runtime or any(abs(a - b) > 1 for a, b in zip(box, anchor.box)):
        return None
    x0, y0, x1, y1 = edit_box
    if anchor.side == "right":
        if rect.right > x0 or min(y1, rect.bottom) <= max(y0, rect.top):
            return None
    elif rect.bottom > y0 or min(x1, rect.right) <= max(x0, rect.left):
        return None
    return label.ProcessId, runtime, box, anchor.label, anchor.side


def _witness(ua, control, window_id: str, expected: str, anchor: EditAnchor | None = None) -> tuple[str, str, str, tuple[int, ...], tuple[int, ...]] | None:
    if (control is None or control.ControlTypeName != "EditControl"
            or control.IsPassword is not False or control.IsEnabled is not True
            or control.IsOffscreen is not False or not _belongs(control, window_id)):
        return None
    pattern = control.GetPattern(ua.PatternId.ValuePattern)
    if pattern is None or pattern.IsReadOnly is not False:
        return None
    runtime = tuple(int(x) for x in control.GetRuntimeId())
    r = control.BoundingRectangle
    box = (r.left, r.top, r.right, r.bottom)
    label = control.Name
    if not runtime or not isinstance(label, str) or len(label) > 19:
        return None
    identity = (window_id, control.ProcessId, runtime, box, label, expected)
    if anchor is not None:
        reference = _anchor_identity(ua, anchor, window_id, box)
        if label != "" or reference is None:
            return None
        identity += (reference,)
    token = hmac.digest(_KEY, repr(identity).encode("utf-8"), "sha256").hex()
    value = pattern.Value
    if not isinstance(value, str):
        return None
    return token, value, label, runtime, box


def inspect_fields(window_id: str, fields: list[EditTarget], width: int, height: int) -> dict:
    """Compare the entire form in a bounded UIA worker. One missing proof rejects the set."""
    unavailable = {"available": False}
    try:
        ensure_process_dpi_awareness()
        import uiautomation as ua

        rows = []
        seen = set()
        for target in fields:
            l, t, r, b = target.box
            if not (0 <= l < r <= width and 0 <= t < b <= height):
                return unavailable
            ctl = ua.ControlFromPoint((l + r) // 2, (t + b) // 2)
            if target.anchor is not None and (target.anchor.box[2] > width or target.anchor.box[3] > height):
                return unavailable
            info = _witness(ua, ctl, window_id, target.expected, target.anchor)
            if info is None:
                return unavailable
            token, value, label, runtime, box = info
            if (label != target.label or runtime in seen
                    or any(abs(a - z) > 1 for a, z in zip(box, target.box))):
                return unavailable
            seen.add(runtime)
            state = "empty" if value == "" else "matched" if value == target.expected else "other"
            rows.append({"token": token, "state": state, "focused": ctl.HasKeyboardFocus is True})
        return {"available": True, "fields": rows}
    except Exception:  # stale COM object or missing provider
        return unavailable


def empty_focused_edit(window_id: str, expected_token: str, expected: str, anchor: EditAnchor | None = None):
    """Acquire the exact, writable, still empty field inside the keyboard lock."""
    from .focus_rect import FocusValueSnapshot

    try:
        ensure_process_dpi_awareness()
        import uiautomation as ua

        control = ua.GetFocusedControl()
        info = _witness(ua, control, window_id, expected, anchor)
        if info is None or info[1] != "" or not hmac.compare_digest(info[0], expected_token):
            return None
        if control.HasKeyboardFocus is not True:
            return None
        return FocusValueSnapshot(available=True, value="", runtime_id=info[3],
                                  control_type="EditControl", source="value-pattern")
    except Exception:
        return None
