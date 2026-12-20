"""Read or close one uniquely named temporary Notepad tab through Windows UIA.

Usage:
  PYTHONPATH=python_service python_service/.venv/Scripts/python.exe \
    bench/notepad-uia-observer.py read win32:123456
  PYTHONPATH=python_service python_service/.venv/Scripts/python.exe \
    bench/notepad-uia-observer.py close-tab win32:123456 unique-file-name.txt

The read mode returns the document TextPattern value for probe evidence. The
close-tab mode verifies the foreground HWND before sending Ctrl+W. Input-gate
probes additionally require the exact owner PID, selected tab and document
contents. Dialog dismissal is confined to that window or its owned dialog.
The clean-probe-tabs mode is dry-run by default and only removes TabState files
whose embedded path is an explicit dsh-notepad-*, dsh-report-cli-hybrid-*,
or dsh-report-workflow-*
temporary probe path, plus pathless buffers whose exact SHA-256 is explicitly
supplied by the host. User tabs and unknown pathless buffers remain.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import sys
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT / "python_service") not in sys.path:
    sys.path.insert(0, str(ROOT / "python_service"))

from dsh_physical.dpi import ensure_process_dpi_awareness  # noqa: E402

_WINDOW_ID_RE = re.compile(r"^win32:([1-9][0-9]{0,9})$")
_PROBE_NAME = re.compile(r"notepad-[NE]-(?:allow|deny)-[1-9][0-9]*-[1-9][0-9]*(?:-[a-f0-9]{8,64})?\.txt")
_UNTITLED = r"(?:无标题|未命名|Untitled)"
_UNMODIFIED = r"(?:\. (?:未修改。|Not modified\.))?"
_MODIFICATION = r"(?:\. (?:未修改。|已修改。|Not modified\.|Modified\.))?"
_BASELINES = frozenset({"NOTEPAD-BASELINE", "NOTEPAD-BASELINE\n", "NOTEPAD-BASELINE\r", "NOTEPAD-BASELINE\r\n"})
_DOCUMENT_CONTROL_TYPE = 50030
_TAB_ITEM_CONTROL_TYPE = 50019
_BUTTON_CONTROL_TYPE = 50000
_MAX_ELEMENTS = 800


def parse_window_id(value: str) -> int:
    match = _WINDOW_ID_RE.fullmatch(value)
    if match is None:
        raise ValueError("window id must be canonical win32:<positive decimal>")
    hwnd = int(match.group(1))
    if hwnd > 0xFFFFFFFF:
        raise ValueError("window id exceeds Win32 HWND range")
    return hwnd


def _tab_state_path(data: bytes) -> str | None:
    if len(data) < 5 or not data.startswith(b"NP\x00\x01"):
        return None
    length = data[4]
    if length <= 0:
        return None
    # Notepad builds may prefix the UTF-16LE path with a one-byte format
    # marker. Older TabState files store the path immediately after length.
    offset = 6 if len(data) >= 6 and data[5] == 1 else 5
    if offset + length * 2 > len(data):
        return None
    try:
        return data[offset:offset + length * 2].decode("utf-16le")
    except UnicodeDecodeError:
        return None


def _tab_state_buffer_sha256(data: bytes) -> str | None:
    if len(data) < 5 or not data.startswith(b"NP\x00\x00\x01"):
        return None
    return hashlib.sha256(data).hexdigest()


def clean_probe_tabs(apply: bool, probe_buffer_sha256: list[str] | tuple[str, ...] = ()) -> dict:
    local = Path(os.environ.get("LOCALAPPDATA", str(Path.home() / "AppData" / "Local")))
    root = local / "Packages" / "Microsoft.WindowsNotepad_8wekyb3d8bbwe" / "LocalState" / "TabState"
    temp_root = Path(tempfile.gettempdir()).resolve()
    allowed_buffer_hashes = {value.strip().lower() for value in probe_buffer_sha256 if value.strip()}
    candidates: list[Path] = []
    probe_paths: list[Path] = []
    probe_buffers: list[Path] = []
    user_tabs: list[dict] = []
    user_buffers: list[dict] = []
    auxiliary_preserved: list[str] = []
    if root.exists():
        for state in sorted(root.glob("*.bin")):
            try:
                data = state.read_bytes()
            except OSError:
                auxiliary_preserved.append(state.name)
                continue
            path = _tab_state_path(data)
            if path is not None:
                try:
                    resolved = Path(path).resolve()
                except OSError:
                    auxiliary_preserved.append(state.name)
                    continue
                is_probe = temp_root in resolved.parents and any(
                    part.startswith(("dsh-notepad-", "dsh-report-cli-hybrid-", "dsh-report-workflow-")) for part in resolved.parts
                )
                if is_probe:
                    candidates.append(state)
                    probe_paths.append(state)
                else:
                    user_tabs.append({"file": state.name, "path": path})
                continue
            buffer_sha256 = _tab_state_buffer_sha256(data)
            if buffer_sha256 is None:
                auxiliary_preserved.append(state.name)
            elif buffer_sha256 in allowed_buffer_hashes:
                candidates.append(state)
                probe_buffers.append(state)
            else:
                user_buffers.append({"file": state.name, "sha256": buffer_sha256})
    deleted: list[str] = []
    if apply:
        for state in candidates:
            family = [state, state.with_name(state.stem + ".0.bin"), state.with_name(state.stem + ".1.bin")]
            for item in family:
                try:
                    item.unlink()
                    deleted.append(item.name)
                except FileNotFoundError:
                    pass
    if apply:
        auxiliary_preserved = [name for name in auxiliary_preserved if (root / name).exists()]
    remaining_probe = []
    remaining_probe_buffers = []
    if apply and root.exists():
        for state in sorted(root.glob("*.bin")):
            try:
                data = state.read_bytes()
            except OSError:
                continue
            path = _tab_state_path(data)
            if path is not None:
                try:
                    resolved = Path(path).resolve()
                except OSError:
                    continue
                if temp_root in resolved.parents and any(part.startswith(("dsh-notepad-", "dsh-report-cli-hybrid-", "dsh-report-workflow-")) for part in resolved.parts):
                    remaining_probe.append(state.name)
                continue
            buffer_sha256 = _tab_state_buffer_sha256(data)
            if buffer_sha256 is not None and buffer_sha256 in allowed_buffer_hashes:
                remaining_probe_buffers.append(state.name)
    return {
        "status": "ok",
        "applied": apply,
        "tab_state_dir": str(root),
        "probe_state_files": [item.name for item in probe_paths],
        "probe_buffer_files": [item.name for item in probe_buffers],
        "deleted_files": deleted,
        "remaining_probe_state_files": remaining_probe,
        "remaining_probe_buffer_files": remaining_probe_buffers,
        "user_tabs": user_tabs,
        "user_buffers": user_buffers,
        "auxiliary_preserved_files": auxiliary_preserved,
    }


def _controls(uia, root, control_type: int) -> list:
    from comtypes.gen.UIAutomationClient import TreeScope_Descendants, UIA_ControlTypePropertyId

    condition = uia.CreatePropertyCondition(UIA_ControlTypePropertyId, control_type)
    found = root.FindAll(TreeScope_Descendants, condition)
    if found is None or found.Length > _MAX_ELEMENTS:
        raise ValueError("incomplete UIA inventory")
    return [found.GetElement(index) for index in range(found.Length)]


def _find_document(uia, hwnd: int):
    root = uia.ElementFromHandle(hwnd)
    if root is None:
        return None
    documents = _controls(uia, root, _DOCUMENT_CONTROL_TYPE)
    return documents[0] if documents else None


def read_document(window_id: str) -> dict:
    import comtypes
    import comtypes.client
    from comtypes.gen.UIAutomationClient import CUIAutomation, IUIAutomation

    ensure_process_dpi_awareness()
    comtypes.CoInitializeEx()
    try:
        comtypes.client.GetModule("UIAutomationCore.dll")
        uia = comtypes.client.CreateObject(CUIAutomation, interface=IUIAutomation)
        return _read_document_bound(uia, window_id)
    finally:
        comtypes.CoUninitialize()


def _read_document_bound(uia, window_id: str, document=None) -> dict:
    """Read one live document through an already initialized UIA session.

    The HWND, owner PID and document element are resolved for every request.
    The session is reused only to remove COM startup cost. No document or text
    is cached between requests.
    """
    from comtypes.gen.UIAutomationClient import (
        IUIAutomationTextPattern,
        IUIAutomationValuePattern,
        UIA_TextPatternId,
        UIA_ValuePatternId,
    )
    if document is None:
        document = _find_document(uia, parse_window_id(window_id))
    if document is None:
        return {"status": "error", "window_id": window_id, "error": "document not found"}
    text = None
    source = None
    try:
        pattern = document.GetCurrentPattern(UIA_TextPatternId).QueryInterface(IUIAutomationTextPattern)
        text = pattern.DocumentRange.GetText(-1)
        source = "text-pattern"
    except Exception:
        try:
            pattern = document.GetCurrentPattern(UIA_ValuePatternId).QueryInterface(IUIAutomationValuePattern)
            text = pattern.CurrentValue
            source = "value-pattern"
        except Exception as error:
            return {"status": "error", "window_id": window_id,
                    "document_name": document.CurrentName,
                    "error": f"text/value pattern unavailable: {error}"}
    return {"status": "ok", "window_id": window_id,
            "document_name": document.CurrentName, "text": text,
            "text_length": len(text) if isinstance(text, str) else None,
            "source": source}


def _title_matches(title: str, file_name: str | None) -> bool:
    name = _UNTITLED if file_name is None else r"\*?" + re.escape(file_name)
    return re.fullmatch(name + r"(?: - (?:记事本|Notepad))?", title, re.IGNORECASE) is not None


def _selected(tab) -> bool:
    from comtypes.gen.UIAutomationClient import UIA_SelectionItemIsSelectedPropertyId
    # An unsupported property must not become the default False.
    value = tab.GetCachedPropertyValueEx(UIA_SelectionItemIsSelectedPropertyId, True)
    if type(value) not in (bool, int) or value not in (0, 1, -1):
        raise ValueError("unknown selection")
    return bool(value)


def _document_snapshot(uia, root):
    """One provider traversal for tab identity, selection and document handles.

    The cache belongs to these elements only. No result survives a request or
    crosses the text read. TextPattern always reads from a live element.
    """
    from comtypes.gen.UIAutomationClient import (
        TreeScope_Descendants, TreeScope_Element, UIA_ControlTypePropertyId, UIA_NamePropertyId,
        UIA_ProcessIdPropertyId, UIA_SelectionItemIsSelectedPropertyId,
    )
    condition = uia.CreateOrCondition(
        uia.CreatePropertyCondition(UIA_ControlTypePropertyId, _TAB_ITEM_CONTROL_TYPE),
        uia.CreatePropertyCondition(UIA_ControlTypePropertyId, _DOCUMENT_CONTROL_TYPE))
    cache = uia.CreateCacheRequest()
    cache.TreeScope = TreeScope_Element
    for key in (UIA_ControlTypePropertyId, UIA_ProcessIdPropertyId, UIA_NamePropertyId,
                UIA_SelectionItemIsSelectedPropertyId):
        cache.AddProperty(key)
    found = root.FindAllBuildCache(TreeScope_Descendants, condition, cache)
    if found is None or not 2 <= found.Length <= 3:
        raise ValueError("ambiguous Notepad inventory")
    tabs, docs = [], []
    for index in range(found.Length):
        item = found.GetElement(index)
        if item.CachedControlType == _TAB_ITEM_CONTROL_TYPE:
            tabs.append(item)
        elif item.CachedControlType == _DOCUMENT_CONTROL_TYPE:
            docs.append(item)
        else:
            raise ValueError("unknown control")
    return tabs, docs


def _check_tabs(tabs, pid: int, file_name: str | None, allow_blank: bool) -> None:
    """The permitted extra tab was independently observed empty on this same host."""
    if not (len(tabs) == 1 or (file_name and allow_blank and len(tabs) == 2)):
        raise ValueError("unexpected tab count")
    selected = 0
    for tab in tabs:
        if tab.CachedProcessId != pid:
            raise ValueError("tab owner changed")
        active = _selected(tab)
        selected += int(active)
        pattern = re.escape(file_name) + _MODIFICATION if active and file_name else _UNTITLED + _UNMODIFIED
        if not re.fullmatch(pattern, tab.CachedName or "", re.IGNORECASE):
            raise ValueError("unexpected tab identity")
    if selected != 1:
        raise ValueError("ambiguous selection")


def _read_probe_document(uia, window_id: str, pid: int, file_name: str | None, allow_blank: bool = False) -> dict:
    hwnd = parse_window_id(window_id)
    if _window_pid(hwnd) != pid or not _title_matches(_window_title(hwnd), file_name):
        raise ValueError("window identity changed")
    root = uia.ElementFromHandle(hwnd)
    if root.CurrentProcessId != pid or root.CurrentClassName != "Notepad":
        raise ValueError("unexpected window owner")
    tabs, docs = _document_snapshot(uia, root)
    _check_tabs(tabs, pid, file_name, allow_blank)
    if len(docs) != 1 or docs[0].CachedProcessId != pid:
        raise ValueError("ambiguous document")
    result = _read_document_bound(uia, window_id, docs[0])
    if result.get("status") != "ok" or not isinstance(result.get("text"), str):
        raise ValueError("document text unavailable")
    current, after = _document_snapshot(uia, root)
    if (len(current) != len(tabs) or len(after) != 1 or after[0].CachedProcessId != pid
            or not uia.CompareElements(docs[0], after[0])):
        raise ValueError("tab inventory changed during observation")
    _check_tabs(current, pid, file_name, allow_blank)
    if _window_pid(hwnd) != pid or not _title_matches(_window_title(hwnd), file_name):
        raise ValueError("window identity changed during observation")
    if file_name is None:
        if result["text"] != "":
            raise ValueError("window is no longer empty")
        return {"status": "ok", "window_id": window_id, "pid": pid, "blank": True, "tab_count": 1}
    return {**result, "pid": pid, "file_name": file_name, "selected": True,
            "tab_count": len(tabs), "blank_tabs": len(tabs) - 1}


def _window_title(hwnd: int) -> str:
    import ctypes
    from ctypes import wintypes

    user32 = ctypes.WinDLL("user32", use_last_error=True)
    get_title = user32.GetWindowTextW
    get_title.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
    get_title.restype = ctypes.c_int
    buffer = ctypes.create_unicode_buffer(1024)
    get_title(hwnd, buffer, len(buffer))
    return buffer.value


def _foreground_hwnd() -> int:
    import ctypes
    from ctypes import wintypes

    user32 = ctypes.WinDLL("user32", use_last_error=True)
    get_foreground = user32.GetForegroundWindow
    get_foreground.restype = wintypes.HWND
    return int(get_foreground() or 0)


def _window_pid(hwnd: int) -> int | None:
    import ctypes
    from ctypes import wintypes

    user32 = ctypes.WinDLL("user32", use_last_error=True)
    get_window_thread_process_id = user32.GetWindowThreadProcessId
    get_window_thread_process_id.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)]
    get_window_thread_process_id.restype = wintypes.DWORD
    pid = wintypes.DWORD()
    get_window_thread_process_id(hwnd, ctypes.byref(pid))
    return int(pid.value) if pid.value > 0 else None


def _window_owner(hwnd: int) -> str | None:
    import ctypes
    from ctypes import wintypes

    user32 = ctypes.WinDLL("user32", use_last_error=True)
    get_window = user32.GetWindow
    get_window.argtypes = [wintypes.HWND, wintypes.UINT]
    get_window.restype = wintypes.HWND
    owner = int(get_window(hwnd, 4) or 0)  # GW_OWNER
    if owner <= 0 or owner > 0xFFFFFFFF:
        return None
    return f"win32:{owner}"


def _window_modal(hwnd: int) -> bool | None:
    try:
        import uiautomation as auto

        control = auto.ControlFromHandle(hwnd)
        pattern = control.GetWindowPattern() if control is not None else None
        return bool(pattern.IsModal) if pattern is not None else None
    except Exception:
        return None


def read_window_identity(window_id: str) -> dict:
    """Read exact Win32/UIA identity for independent dialog evidence."""
    hwnd = parse_window_id(window_id)
    ensure_process_dpi_awareness()
    return {
        "status": "ok",
        "window_id": window_id,
        "title": _window_title(hwnd),
        "pid": _window_pid(hwnd),
        "owner_window_id": _window_owner(hwnd),
        "is_modal": _window_modal(hwnd),
        "foreground": _foreground_hwnd() == hwnd,
    }


def _send_ctrl_w() -> None:
    import ctypes

    user32 = ctypes.WinDLL("user32", use_last_error=True)
    keybd_event = user32.keybd_event
    keybd_event.argtypes = [ctypes.c_ubyte, ctypes.c_ubyte, ctypes.c_ulong, ctypes.c_void_p]
    keybd_event.restype = None
    vk_control = 0x11
    vk_w = 0x57
    keyeventf_keyup = 0x0002
    keybd_event(vk_control, 0, 0, None)
    keybd_event(vk_w, 0, 0, None)
    keybd_event(vk_w, 0, keyeventf_keyup, None)
    keybd_event(vk_control, 0, keyeventf_keyup, None)


def _click_dont_save(uia, pid: int, hwnd: int, title: str) -> bool:
    # Windows 11 uses an embedded dialog. A separate dialog must be directly
    # owned by our HWND. A sibling Notepad window can have exactly the same PID.
    foreground = _foreground_hwnd()

    def still_bound() -> bool:
        return (foreground != 0 and _foreground_hwnd() == foreground
                and _window_pid(hwnd) == pid and _window_title(hwnd) == title
                and _window_pid(foreground) == pid
                and (foreground == hwnd or _window_owner(foreground) == f"win32:{hwnd}"))

    if not still_bound():
        return False
    from comtypes.gen.UIAutomationClient import IUIAutomationInvokePattern, UIA_InvokePatternId

    try:
        root = uia.ElementFromHandle(foreground)
        if root.CurrentProcessId != pid:
            return False
        matches = [button for button in _controls(uia, root, _BUTTON_CONTROL_TYPE)
                   if button.CurrentProcessId == pid and button.CurrentIsEnabled and not button.CurrentIsOffscreen
                   and (button.CurrentName or "").strip().casefold() in {"don't save", "don’t save", "不保存"}]
        if len(matches) != 1:
            return False
        pattern = matches[0].GetCurrentPattern(UIA_InvokePatternId).QueryInterface(IUIAutomationInvokePattern)
    except Exception:
        # The dialog may still be initializing or the window may already be gone.
        return False
    if not still_bound():
        return False
    # Never retry an invocation with an uncertain outcome.
    pattern.Invoke()
    return True


def _probe_text_allowed(file_name: str, text: str, marker_sha256: str) -> bool:
    if not _PROBE_NAME.fullmatch(file_name):
        return False
    if text in _BASELINES:
        return True
    return (file_name.startswith("notepad-N-allow-")
            and hashlib.sha256(text.encode("utf-8")).hexdigest() == marker_sha256)


def close_tab(window_id: str, title_fragment: str, expected_pid: int | None = None,
              marker_sha256: str | None = None, allow_blank: bool = False) -> dict:
    import comtypes
    import comtypes.client
    from comtypes.gen.UIAutomationClient import CUIAutomation, IUIAutomation

    hwnd = parse_window_id(window_id)
    if title_fragment.strip() == "":
        raise ValueError("title fragment must be non-empty")
    bound = bool(_PROBE_NAME.fullmatch(title_fragment))
    if bound:
        if (type(expected_pid) is not int or not 0 < expected_pid <= 0xffffffff
                or not re.fullmatch(r"[0-9a-f]{64}", marker_sha256 or "")):
            raise ValueError("probe closure requires the owner PID and expected digest")
    elif expected_pid is not None or marker_sha256 is not None or allow_blank:
        raise ValueError("invalid probe file name")
    ensure_process_dpi_awareness()
    comtypes.CoInitializeEx()
    try:
        comtypes.client.GetModule("UIAutomationCore.dll")
        uia = comtypes.client.CreateObject(CUIAutomation, interface=IUIAutomation)
        pid = _window_pid(hwnd)
        before = _window_title(hwnd)
        if not bound and _PROBE_NAME.search(before):
            raise ValueError("probe closure requires an exact binding")
        if (not pid or _foreground_hwnd() != hwnd or title_fragment.lower() not in before.lower()
                or (bound and pid != expected_pid)):
            return {
                "status": "error",
                "window_id": window_id,
                "foreground_verified": False,
                "closed": False,
                "error": "exact foreground HWND/title does not match the unique temporary file name",
            }
        may_discard = not bound
        if bound:
            document = _read_probe_document(uia, window_id, pid, title_fragment, allow_blank)
            if not _probe_text_allowed(title_fragment, document["text"], marker_sha256):
                raise ValueError("probe document contents changed")
            # The unchanged fixture never needs a save dialog. If it acquires
            # one after validation, preserve it for inspection.
            may_discard = document["text"] not in _BASELINES
        if _window_pid(hwnd) != pid or _window_title(hwnd) != before or _foreground_hwnd() != hwnd:
            raise ValueError("window changed before close")
        _send_ctrl_w()
        deadline = time.monotonic() + 3.0
        dont_save_clicked = False
        while time.monotonic() < deadline:
            after = _window_title(hwnd)
            if title_fragment.lower() not in after.lower() and (
                    not bound or _window_pid(hwnd) is None
                    or (_window_pid(hwnd) == pid and _title_matches(after, None))):
                return {
                    "status": "ok",
                    "window_id": window_id,
                    "foreground_verified": True,
                    "close_sent": True,
                    "dont_save_clicked": dont_save_clicked,
                    "closed": True,
                    "title_before": before,
                    "title_after": after,
                }
            if may_discard and not dont_save_clicked:
                dont_save_clicked = _click_dont_save(uia, pid, hwnd, before)
            time.sleep(0.02)
        return {
            "status": "error",
            "window_id": window_id,
            "foreground_verified": True,
            "close_sent": True,
            "dont_save_clicked": dont_save_clicked,
            "closed": False,
            "error": "temporary Notepad tab did not close within deadline",
        }
    finally:
        comtypes.CoUninitialize()


def close_empty_window(window_id: str, expected_pid: int) -> dict:
    """Only for a recorded, probe-created window after its temporary tab closed."""
    import ctypes
    from ctypes import wintypes
    import comtypes
    import comtypes.client
    from comtypes.gen.UIAutomationClient import CUIAutomation, IUIAutomation

    hwnd = parse_window_id(window_id)
    if _window_pid(hwnd) != expected_pid or expected_pid <= 0:
        raise ValueError("window owner changed")
    ensure_process_dpi_awareness()
    post = ctypes.WinDLL("user32", use_last_error=True).PostMessageW
    post.argtypes = [wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM]
    post.restype = wintypes.BOOL
    comtypes.CoInitializeEx()
    try:
        comtypes.client.GetModule("UIAutomationCore.dll")
        uia = comtypes.client.CreateObject(CUIAutomation, interface=IUIAutomation)
        _read_probe_document(uia, window_id, expected_pid, None)
        if not post(hwnd, 0x0010, 0, 0):  # WM_CLOSE, never answer a save prompt.
            raise ValueError("could not request close")
    finally:
        comtypes.CoUninitialize()
    deadline = time.monotonic() + 3
    while time.monotonic() < deadline:
        if _window_pid(hwnd) != expected_pid:
            return {"status": "ok", "closed": True}
        time.sleep(0.02)
    raise ValueError("blank window did not close")


def process_bindings(wmi, image: str, base: Path, target: str | None, pid: int | None = None) -> dict:
    """Query live ownership via WMI without returning other applications' arguments."""
    query = {
        "edge": "SELECT ProcessId, ParentProcessId, CommandLine FROM Win32_Process WHERE Name='msedge.exe'",
        "notepad": "SELECT ProcessId, ParentProcessId, CommandLine FROM Win32_Process WHERE Name='notepad.exe'",
    }[image]
    result = []
    if pid is not None:
        if type(pid) is not int or not 0 < pid <= 0xffffffff:
            raise ValueError("invalid process identity")
        processes = [wmi.Get(f'Win32_Process.Handle="{pid}"')]
    else:
        processes = wmi.ExecQuery(query)
    for process in processes:
        properties = process.Properties_
        if pid is not None and (int(properties.Item("ProcessId").Value) != pid
                                or str(properties.Item("Name").Value).lower() != {"edge": "msedge.exe", "notepad": "notepad.exe"}[image]):
            raise ValueError("process identity changed")
        line = str(properties.Item("CommandLine").Value or "")
        if image == "edge" and str(base / "edge-profile").casefold() not in line.casefold():
            continue
        target_match = False
        if target:
            arg = re.escape(target)
            target_match = bool(re.search(rf'(?<!\S)(?:"{arg}"|{arg})(?!\S)', line, re.IGNORECASE))
        result.append({
            "pid": int(properties.Item("ProcessId").Value),
            "parentPid": int(properties.Item("ParentProcessId").Value),
            "started": str(properties.Item("CreationDate").Value or "") if pid is not None else None,
            "session": bool(re.search(r'(?<!\S)"?/SESSION:[^\s"]+', line, re.IGNORECASE)),
            "probe": str(base).casefold() in line.casefold(),
            "target": target_match,
        })
    return {"status": "ok", "rows": result}


def observe_processes(root: str) -> int:
    """Share a WMI connection, never a query result. No window operations on this channel."""
    import comtypes.client

    base = Path(root).resolve(strict=True)
    if (base.parent != Path(tempfile.gettempdir()).resolve()
            or not base.name.startswith("dsh-notepad-real-input-")):
        raise ValueError("invalid probe directory")
    wmi = comtypes.client.CoGetObject("winmgmts:", dynamic=True)
    for seq, line in enumerate(sys.stdin.buffer, 1):
        request = json.loads(line.decode("utf-8"))
        target = request.get("target")
        if request["seq"] != seq or (target and Path(target).parent != base):
            raise ValueError("invalid process request")
        result = process_bindings(wmi, request["image"], base, target, request.get("pid"))
        print(json.dumps({**result, "seq": seq}), flush=True)
    return 0


def observe_documents(root: str) -> int:
    """Share one UIA COM session while revalidating every document request."""
    import comtypes
    import comtypes.client
    from comtypes.gen.UIAutomationClient import CUIAutomation, IUIAutomation

    base = Path(root).resolve(strict=True)
    if (base.parent != Path(tempfile.gettempdir()).resolve()
            or not base.name.startswith("dsh-notepad-real-input-")):
        raise ValueError("invalid probe directory")
    ensure_process_dpi_awareness()
    comtypes.CoInitializeEx()
    try:
        comtypes.client.GetModule("UIAutomationCore.dll")
        uia = comtypes.client.CreateObject(CUIAutomation, interface=IUIAutomation)
        for seq, line in enumerate(sys.stdin.buffer, 1):
            request = json.loads(line.decode("utf-8"))
            if request.get("seq") != seq:
                raise ValueError("invalid document sequence")
            window_id = str(request.get("windowId", ""))
            pid = request.get("pid")
            file_name = request.get("fileName")
            blank = request.get("blank", False)
            allow_blank = request.get("allowBlank", False)
            if (type(pid) is not int or not 0 < pid <= 0xffffffff
                    or type(blank) is not bool or type(allow_blank) is not bool
                    or (blank and (file_name is not None or allow_blank))):
                raise ValueError("invalid document request")
            if not blank and (not isinstance(file_name, str) or not _PROBE_NAME.fullmatch(file_name)
                              or (base / file_name).resolve().parent != base
                              or not (base / file_name).is_file()):
                raise ValueError("invalid probe file")
            parse_window_id(window_id)
            try:
                result = _read_probe_document(uia, window_id, pid, file_name, allow_blank)
            except Exception:
                # A visible HWND can predate its UIA controls. Never return
                # partial text or reuse a prior binding while the UI settles.
                result = {"status": "unavailable"}
            print(json.dumps({**result, "seq": seq}), flush=True)
    finally:
        comtypes.CoUninitialize()
    return 0


def main() -> int:
    parser = argparse.ArgumentParser()
    subparsers = parser.add_subparsers(dest="command", required=True)
    bindings = subparsers.add_parser("process-bindings")
    bindings.add_argument("root")
    documents = subparsers.add_parser("document-bindings")
    documents.add_argument("root")
    read_parser = subparsers.add_parser("read")
    read_parser.add_argument("window_id")
    identity_parser = subparsers.add_parser("identity")
    identity_parser.add_argument("window_id")
    close_parser = subparsers.add_parser("close-tab")
    close_parser.add_argument("window_id")
    close_parser.add_argument("title_fragment")
    close_parser.add_argument("--pid", type=int)
    close_parser.add_argument("--marker-sha256")
    close_parser.add_argument("--allow-blank", action="store_true")
    blank = subparsers.add_parser("close-empty-window")
    blank.add_argument("window_id")
    blank.add_argument("expected_pid", type=int)
    blanks = subparsers.add_parser("close-empty-windows")
    blanks.add_argument("targets")
    clean_parser = subparsers.add_parser("clean-probe-tabs")
    clean_parser.add_argument("--apply", action="store_true")
    clean_parser.add_argument("--probe-buffer-sha256", action="append", default=[])
    args = parser.parse_args()
    try:
        if args.command == "process-bindings":
            return observe_processes(args.root)
        elif args.command == "document-bindings":
            return observe_documents(args.root)
        elif args.command == "read":
            result = read_document(args.window_id)
        elif args.command == "identity":
            result = read_window_identity(args.window_id)
        elif args.command == "close-empty-window":
            result = close_empty_window(args.window_id, args.expected_pid)
        elif args.command == "close-empty-windows":
            targets = json.loads(args.targets)
            if not isinstance(targets, list) or not 1 <= len(targets) <= 10:
                raise ValueError("unexpected blank window count")
            for window_id, pid in targets:
                if type(pid) is not int or pid <= 0 or not close_empty_window(window_id, pid).get("closed"):
                    raise ValueError("unverified window closure")
            result = {"status": "ok", "closed": len(targets)}
        elif args.command == "close-tab":
            result = close_tab(args.window_id, args.title_fragment, args.pid, args.marker_sha256, args.allow_blank)
        else:
            result = clean_probe_tabs(args.apply, args.probe_buffer_sha256)
    except Exception as error:
        result = {"status": "error", "error": str(error)}
    print(json.dumps(result, ensure_ascii=False))
    return 0 if result.get("status") == "ok" else 1


if __name__ == "__main__":
    raise SystemExit(main())
