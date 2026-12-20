"""Short-lived UIA equality evidence. Never use a token to authorize an action."""
from __future__ import annotations

import hashlib
import hmac
import json
import secrets

_KEY = secrets.token_bytes(32)
_ROLES = frozenset(("button", "tabitem", "checkbox", "radiobutton", "hyperlink"))


def control_token(control, role: str, name: str, rect: dict, *, legacy: bool) -> str | None:
    """Both COM implementations expose the same runtime ID and physical bounds."""
    if role not in _ROLES or not isinstance(name, str) or not name.strip() or len(name) > 4096:
        return None
    try:
        pid = control.ProcessId if legacy else control.CurrentProcessId
        runtime = tuple(control.GetRuntimeId())
        bounds = tuple(rect[k] for k in ("x", "y", "width", "height"))
        if (type(pid) is not int or pid <= 0 or not 1 <= len(runtime) <= 128
                or any(type(v) is not int for v in (*runtime, *bounds))
                or min(bounds[2:]) <= 0):
            return None
        data = json.dumps([pid, runtime, role, name, bounds], separators=(",", ":")).encode("ascii")
        return hmac.new(_KEY, data, hashlib.sha256).hexdigest()
    except Exception:  # An inaccessible or stale element cannot prove identity.
        return None


def matched_token(control, role: str) -> dict[str, str]:
    """Use the actionable ancestor, even when the actual leaf is static text."""
    if role not in _ROLES:
        return {}
    try:
        if control.IsOffscreen is not False:
            return {}
        rect = control.BoundingRectangle
        token = control_token(control, role, control.Name, {
            "x": rect.left, "y": rect.top,
            "width": rect.right - rect.left, "height": rect.bottom - rect.top,
        }, legacy=True)
        return {"control_token": token} if token else {}
    except Exception:
        return {}


def verify_click_area(x: int, y: int, expected: str) -> bool:
    """Called only on the bounded UIA read pool. Finish on the exact input pixel."""
    from .hit_test import hit_test

    for dx, dy in ((-3, 0), (3, 0), (0, -3), (0, 3), (0, 0)):
        hit = hit_test(x + dx, y + dy)
        if (hit.get("available") is not True or hit.get("classification") != "control"
                or hit.get("enabled") is not True or hit.get("control_token") != expected):
            return False
    return True
