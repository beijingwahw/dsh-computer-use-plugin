"""Offline window tests using fake native APIs, subprocesses, and bare ASGI."""
import sys
import threading
import unittest
from concurrent.futures import Future
from contextlib import ExitStack
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

# Import ASGI types before sys.modules patches can split their enum identities.
import httpx
from fastapi import FastAPI
from fastapi.testclient import TestClient

# ΑΩ-R32 同律：discover 以本目录为 top-level，注入 python_service/
_SVC_ROOT = str(Path(__file__).resolve().parents[1])
if _SVC_ROOT not in sys.path:
    sys.path.insert(0, _SVC_ROOT)

import asyncio  # noqa: E402

from dsh_physical import executors, input as dsh_input, routes, window as dsh_window  # noqa: E402
from dsh_physical.config import ActionConfig, WindowConfig  # noqa: E402
from dsh_physical.errors import ErrorKind, PhysicalError, safe_call  # noqa: E402
from dsh_physical.window import WindowManager  # noqa: E402


class _FakeWin:
    """pygetwindow.getActiveWindow 的替身。"""

    def __init__(self, title: str | None, hwnd: int | None = None) -> None:
        self.title = title
        if hwnd is not None:
            self._hWnd = hwnd


def _length_prefixed(records: list[tuple[str, ...]]) -> bytes:
    return "".join(f"{len(field)}:{field}" for record in records for field in record).encode()


class ActiveWindowTests(unittest.TestCase):
    """active_window：平台分治 + 诚实缺席（title=None / WINDOW_UNAVAILABLE）。"""

    def test_win32_backend_resolution_auto(self):
        # auto 在 win32 解析为 pygetwindow（Linux CI 上解析为 wmctrl —— 断言非空）
        mgr = WindowManager(WindowConfig(backend="auto"))
        self.assertIn(mgr._backend, {"pygetwindow", "wmctrl", "osascript", "hotkey-only"})

    def test_active_window_returns_title(self):
        mgr = WindowManager(WindowConfig(backend="pygetwindow"))
        with mock.patch.object(
            WindowManager, "_active_identity_win32", return_value={"title": "DeepSeek Harness"}
        ):
            out = asyncio.run(mgr.active_window())
        self.assertEqual(out, {"method": "native", "title": "DeepSeek Harness"})

    def test_win32_active_window_preserves_hwnd_identity(self):
        mgr = WindowManager(WindowConfig(backend="pygetwindow"))
        fake = type("M", (), {"getActiveWindow": staticmethod(lambda: _FakeWin("Untitled - Notepad", 12345))})
        with mock.patch.dict(sys.modules, {"pygetwindow": fake}):
            out = asyncio.run(mgr.active_window())
        self.assertEqual(out, {
            "method": "native", "title": "Untitled - Notepad", "window_id": "win32:12345",
        })

    def test_win32_active_window_does_not_invent_missing_hwnd(self):
        mgr = WindowManager(WindowConfig(backend="pygetwindow"))
        fake = type("M", (), {"getActiveWindow": staticmethod(lambda: _FakeWin("Untitled - Notepad"))})
        with mock.patch.dict(sys.modules, {"pygetwindow": fake}):
            out = asyncio.run(mgr.active_window())
        self.assertEqual(out, {"method": "native", "title": "Untitled - Notepad"})

    def test_win32_active_window_preserves_hwnd_with_blank_title(self):
        mgr = WindowManager(WindowConfig(backend="pygetwindow"))
        fake = type("M", (), {"getActiveWindow": staticmethod(lambda: _FakeWin("   ", 12345))})
        with mock.patch.dict(sys.modules, {"pygetwindow": fake}):
            out = asyncio.run(mgr.active_window())
        self.assertEqual(out, {
            "method": "native", "title": None, "window_id": "win32:12345",
        })

    def test_win32_active_window_reports_owner_and_modal_identity(self):
        mgr = WindowManager(WindowConfig(backend="pygetwindow"))
        fake = type("M", (), {"getActiveWindow": staticmethod(lambda: _FakeWin("打开", 12345))})
        with mock.patch.dict(sys.modules, {"pygetwindow": fake}), \
             mock.patch.object(dsh_window, "_window_owner_win32", return_value="win32:100"), \
             mock.patch.object(dsh_window, "_window_modal_win32", return_value=True):
            out = asyncio.run(mgr.active_window())
        self.assertEqual(out, {
            "method": "native", "title": "打开", "window_id": "win32:12345",
            "owner_window_id": "win32:100", "is_modal": True,
        })

    def test_win32_active_window_omits_unreadable_owner_and_modal_identity(self):
        mgr = WindowManager(WindowConfig(backend="pygetwindow"))
        fake = type("M", (), {"getActiveWindow": staticmethod(lambda: _FakeWin("Untitled - Notepad", 12345))})
        with mock.patch.dict(sys.modules, {"pygetwindow": fake}), \
             mock.patch.object(dsh_window, "_window_owner_win32", return_value=None), \
             mock.patch.object(dsh_window, "_window_modal_win32", return_value=None):
            out = asyncio.run(mgr.active_window())
        self.assertEqual(out, {
            "method": "native", "title": "Untitled - Notepad", "window_id": "win32:12345",
        })

    def test_win32_active_window_preserves_explicit_non_modal_state(self):
        mgr = WindowManager(WindowConfig(backend="pygetwindow"))
        fake = type("M", (), {"getActiveWindow": staticmethod(lambda: _FakeWin("Owned", 12345))})
        with mock.patch.dict(sys.modules, {"pygetwindow": fake}), \
             mock.patch.object(dsh_window, "_window_owner_win32", return_value="win32:100"), \
             mock.patch.object(dsh_window, "_window_modal_win32", return_value=False):
            out = asyncio.run(mgr.active_window())
        self.assertEqual(out, {
            "method": "native", "title": "Owned", "window_id": "win32:12345",
            "owner_window_id": "win32:100", "is_modal": False,
        })

    def test_darwin_active_window_reports_frontmost_window_process_and_stable_id(self):
        receipt = _length_prefixed([(
            "101", "Target - Editor", "111", "Editor", "/Applications/Editor.app",
        )]) + b"\n"
        proc = mock.Mock(returncode=0)
        proc.communicate = mock.AsyncMock(return_value=(receipt, b""))
        mgr = WindowManager(WindowConfig(backend="osascript"))
        with mock.patch("dsh_physical.window.shutil.which", return_value="fake-osascript"), \
             mock.patch("dsh_physical.window.asyncio.create_subprocess_exec", new=mock.AsyncMock(return_value=proc)) as spawn:
            out = asyncio.run(mgr.active_window())
        self.assertEqual(out, {
            "method": "native", "title": "Target - Editor", "window_id": "macos:101",
            "process_name": "Editor", "process_path": "/Applications/Editor.app",
        })
        script = spawn.await_args.args[2]
        self.assertIn("AXFrontmost", script)
        self.assertIn("windows of frontProcess", script)
        self.assertIn("id of item 1 of frontWindows", script)

    def test_darwin_active_window_without_windows_is_unavailable(self):
        proc = mock.Mock(returncode=0)
        proc.communicate = mock.AsyncMock(return_value=(b"\n", b""))
        mgr = WindowManager(WindowConfig(backend="osascript"))
        with mock.patch("dsh_physical.window.shutil.which", return_value="fake-osascript"), \
             mock.patch("dsh_physical.window.asyncio.create_subprocess_exec", new=mock.AsyncMock(return_value=proc)):
            out = asyncio.run(mgr.active_window())
        self.assertEqual(out, {"method": "native", "title": None, "process_name": None})

    def test_darwin_active_window_malformed_receipt_is_not_a_title(self):
        proc = mock.Mock(returncode=0)
        proc.communicate = mock.AsyncMock(return_value=(b"Editor-only\n", b""))
        mgr = WindowManager(WindowConfig(backend="osascript"))
        with mock.patch("dsh_physical.window.shutil.which", return_value="fake-osascript"), \
             mock.patch("dsh_physical.window.asyncio.create_subprocess_exec", new=mock.AsyncMock(return_value=proc)), \
             self.assertRaises(PhysicalError) as raised:
            asyncio.run(mgr.active_window())
        self.assertEqual(raised.exception.kind, ErrorKind.INVALID_STATE)

    def test_active_window_none_title_when_no_foreground(self):
        # 无前台窗口可读 ⇒ title=None（诚实缺席，不猜）
        mgr = WindowManager(WindowConfig(backend="pygetwindow"))
        with mock.patch.object(WindowManager, "_active_identity_win32", return_value={"title": None}):
            out = asyncio.run(mgr.active_window())
        self.assertEqual(out, {"method": "native", "title": None})

    def test_active_window_blank_title_becomes_none(self):
        # 空白标题（桌面焦点等）归一为 None —— _active_title_win32 自身的纪律；
        # 直接驱动真实现（sys.modules 替身注入假 pygetwindow，import 取到替身）
        mgr = WindowManager(WindowConfig(backend="pygetwindow"))
        fake_blank = type("M", (), {"getActiveWindow": staticmethod(lambda: _FakeWin("   "))})
        with mock.patch.dict(sys.modules, {"pygetwindow": fake_blank}):
            self.assertIsNone(mgr._active_title_win32())
        fake_none = type("M", (), {"getActiveWindow": staticmethod(lambda: None)})
        with mock.patch.dict(sys.modules, {"pygetwindow": fake_none}):
            self.assertIsNone(mgr._active_title_win32())
        fake_real = type("M", (), {"getActiveWindow": staticmethod(lambda: _FakeWin("记事本 - Notepad"))})
        with mock.patch.dict(sys.modules, {"pygetwindow": fake_real}):
            self.assertEqual(mgr._active_title_win32(), "记事本 - Notepad")

    def test_hotkey_only_backend_honest_unavailable(self):
        # hotkey-only 读不了焦点 ⇒ WINDOW_UNAVAILABLE（Node 侧按通道缺席降级）
        mgr = WindowManager(WindowConfig(backend="hotkey-only"))
        with self.assertRaises(PhysicalError) as ctx:
            asyncio.run(mgr.active_window())
        self.assertEqual(ctx.exception.kind, ErrorKind.WINDOW_UNAVAILABLE)

    def test_disabled_backend_honest_unavailable(self):
        mgr = WindowManager(WindowConfig(backend="disabled"))
        with self.assertRaises(PhysicalError) as ctx:
            asyncio.run(mgr.active_window())
        self.assertEqual(ctx.exception.kind, ErrorKind.WINDOW_UNAVAILABLE)

    def test_fallback_latch_treated_as_unavailable(self):
        # ΝΩ-9 latch 期内原生缺席 ⇒ 同 hotkey-only 的诚实不可用（不发半截能力）
        mgr = WindowManager(WindowConfig(backend="pygetwindow"))
        mgr._latch_fallback()
        with self.assertRaises(PhysicalError) as ctx:
            asyncio.run(mgr.active_window())
        self.assertEqual(ctx.exception.kind, ErrorKind.WINDOW_UNAVAILABLE)


class SwitchWindowDeliveryTests(unittest.TestCase):
    def test_windows_partial_activation_is_not_a_hotkey_directive(self):
        for failed_step in ("restore", "activate"):
            with self.subTest(failed_step=failed_step):
                win = mock.Mock(title="Target", isMinimized=True)
                getattr(win, failed_step).side_effect = RuntimeError("failed after native effect")
                gw = mock.Mock(getAllWindows=mock.Mock(return_value=[win]))
                mgr = WindowManager(WindowConfig(backend="pygetwindow"))
                with mock.patch.dict(sys.modules, {"pygetwindow": gw}):
                    out = asyncio.run(safe_call(mgr.switch_by_title)("Target"))
                self.assertEqual(out["status"], "failure")
                self.assertEqual(out["error"]["kind"], "internal_error")
                self.assertNotIn("delivery", out["error"])
                self.assertFalse(mgr._fallback_active())
                self.assertEqual(win.restore.call_count, 1)
                self.assertEqual(win.activate.call_count, int(failed_step == "activate"))

    def test_failed_native_subprocess_never_requests_another_activation(self):
        for backend, returncode in (("osascript", 1), ("wmctrl", 2)):
            with self.subTest(backend=backend):
                mgr = WindowManager(WindowConfig(backend=backend))
                proc = mock.Mock(returncode=returncode)
                proc.communicate = mock.AsyncMock(return_value=(b"", b"failed after activation"))
                proc.wait = mock.AsyncMock(return_value=returncode)
                search = mock.Mock(returncode=0)
                search.communicate = mock.AsyncMock(return_value=(b"257\n", b""))
                search.wait = mock.AsyncMock(return_value=0)
                name = mock.Mock(returncode=0)
                name.communicate = mock.AsyncMock(return_value=(b"Target\n", b""))
                name.wait = mock.AsyncMock(return_value=0)
                procs = [search, name, proc] if backend == "wmctrl" else [proc]
                with mock.patch("dsh_physical.window.shutil.which", return_value="fake-native"), \
                     mock.patch("dsh_physical.window.asyncio.create_subprocess_exec", side_effect=procs) as spawn:
                    out = asyncio.run(safe_call(mgr.switch_by_title)("Target"))
                self.assertEqual(out["status"], "failure")
                self.assertEqual(out["error"]["kind"], "window_unavailable")
                self.assertNotIn("delivery", out["error"])
                self.assertFalse(mgr._fallback_active())
                self.assertEqual(spawn.call_count, len(procs))

    def test_failed_xdotool_activation_is_not_success(self):
        search = mock.Mock(returncode=0)
        search.communicate = mock.AsyncMock(return_value=(b"123\n", b""))
        search.wait = mock.AsyncMock(return_value=0)
        name = mock.Mock(returncode=0)
        name.communicate = mock.AsyncMock(return_value=(b"Target\n", b""))
        name.wait = mock.AsyncMock(return_value=0)
        activation = mock.Mock(returncode=1)
        activation.communicate = mock.AsyncMock(return_value=(b"", b"activation rejected"))
        activation.wait = mock.AsyncMock(return_value=1)
        mgr = WindowManager(WindowConfig(backend="wmctrl"))
        with mock.patch("dsh_physical.window.shutil.which", side_effect=lambda name: None if name == "wmctrl" else "fake-xdotool"), \
             mock.patch("dsh_physical.window.asyncio.create_subprocess_exec", side_effect=[search, name, activation]) as spawn:
            out = asyncio.run(safe_call(mgr.switch_by_title)("Target"))
        self.assertEqual(out["status"], "failure")
        self.assertEqual(out["error"]["kind"], "window_unavailable")
        self.assertNotIn("delivery", out["error"])
        self.assertFalse(mgr._fallback_active())
        self.assertEqual(spawn.call_count, 3)

    def test_missing_native_stack_rejects_named_switch_and_preserves_ttl_retry(self):
        for backend in ("pygetwindow", "osascript", "wmctrl"):
            with self.subTest(backend=backend):
                mgr = WindowManager(WindowConfig(backend=backend))
                with mock.patch.dict(sys.modules, {"pygetwindow": None}), \
                     mock.patch("dsh_physical.window.shutil.which", return_value=None), \
                     mock.patch("dsh_physical.window.asyncio.create_subprocess_exec") as spawn, \
                     mock.patch("dsh_physical.window.time.monotonic", return_value=100):
                    for _ in range(2):
                        out = asyncio.run(safe_call(mgr.switch_by_title)("Target"))
                        self.assertEqual(out["status"], "failure")
                        self.assertEqual(out["error"]["kind"], "window_unavailable")
                        self.assertEqual(out["error"].get("delivery"), "not_sent")
                        self.assertNotIn("next_step", out)
                        self.assertTrue(mgr._fallback_active())
                        self.assertEqual(mgr.method(), "hotkey_only")
                    spawn.assert_not_called()
                native_method = {"pygetwindow": "_switch_windows", "osascript": "_switch_darwin", "wmctrl": "_switch_linux_wmctrl"}[backend]
                with mock.patch("dsh_physical.window.time.monotonic", return_value=161), \
                     mock.patch.object(mgr, native_method, new=mock.AsyncMock(return_value={
                         "method": "native", "matched": "Target", "keyword": "Target",
                     })) as native:
                    self.assertFalse(mgr._fallback_active())
                    self.assertEqual(asyncio.run(mgr.switch_by_title("Target"))["matched"], "Target")
                    native.assert_awaited_once_with("Target")

    def test_hotkey_backend_rejects_named_request_without_directive(self):
        mgr = WindowManager(WindowConfig(backend="hotkey-only"))
        out = asyncio.run(safe_call(mgr.switch_by_title)("Target"))
        self.assertEqual(out["status"], "failure")
        self.assertEqual(out["error"]["kind"], "window_unavailable")
        self.assertEqual(out["error"].get("delivery"), "not_sent")
        self.assertNotIn("next_step", out)

    def test_blank_or_nonstring_title_cannot_select_an_arbitrary_window(self):
        mgr = WindowManager(WindowConfig(backend="pygetwindow"))
        with mock.patch.object(mgr, "_switch_windows", new=mock.AsyncMock()) as native:
            for keyword in ("", " \t\n", None, 0, []):
                with self.subTest(keyword=keyword):
                    out = asyncio.run(safe_call(mgr.switch_by_title)(keyword))
                    self.assertEqual(out["status"], "failure")
                    self.assertEqual(out["error"]["kind"], "invalid_args")
                    self.assertEqual(out["error"].get("delivery"), "not_sent")
            native.assert_not_awaited()

    def test_http_route_rejects_named_fallback_without_input(self):
        mgr = WindowManager(WindowConfig(backend="hotkey-only"))
        input_ctrl = mock.Mock()
        app = FastAPI()
        app.include_router(routes.router)
        with mock.patch.dict(routes._controllers, {"window": mgr, "input": input_ctrl}, clear=True), \
             TestClient(app) as client:
            response = client.post("/v1/switch_window", json={"keyword": "Target"})
            self.assertEqual(response.status_code, 200)
            out = response.json()
            self.assertEqual(out["status"], "failure")
            self.assertEqual(out["error"]["kind"], "window_unavailable")
            self.assertEqual(out["error"].get("delivery"), "not_sent")
            blank = client.post("/v1/switch_window", json={"keyword": "   "}).json()
            self.assertEqual(blank["error"]["kind"], "invalid_args")
            self.assertEqual(input_ctrl.mock_calls, [])

    def test_native_success_remains_a_single_activation(self):
        mgr = WindowManager(WindowConfig(backend="pygetwindow"))
        win = mock.Mock(title="Target", isMinimized=False)
        gw = mock.Mock(getAllWindows=mock.Mock(return_value=[win]))
        with mock.patch.dict(sys.modules, {"pygetwindow": gw}):
            out = asyncio.run(mgr.switch_by_title("target"))
        self.assertEqual(out, {"method": "native", "matched": "Target", "keyword": "target"})
        win.restore.assert_not_called()
        win.activate.assert_called_once_with()
        self.assertFalse(mgr._fallback_active())

    def test_disabled_backend_reports_explicit_non_delivery(self):
        mgr = WindowManager(WindowConfig(backend="disabled"))
        out = asyncio.run(safe_call(mgr.switch_by_title)("Target"))
        self.assertEqual(out["status"], "failure")
        self.assertEqual(out["error"]["kind"], "window_unavailable")
        self.assertEqual(out["error"].get("delivery"), "not_sent")
        self.assertFalse(mgr._fallback_active())

    def test_no_match_keeps_native_capability(self):
        mgr = WindowManager(WindowConfig(backend="pygetwindow"))
        gw = mock.Mock(getAllWindows=mock.Mock(return_value=[]))
        with mock.patch.dict(sys.modules, {"pygetwindow": gw}):
            out = asyncio.run(safe_call(mgr.switch_by_title)("Target"))
        self.assertEqual(out["status"], "failure")
        self.assertEqual(out["error"]["kind"], "element_not_found")
        self.assertFalse(mgr._fallback_active())


class SwitchWindowSelectionTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.patches = ExitStack()
        self.addCleanup(self.patches.close)
        self.patches.enter_context(mock.patch.object(dsh_input, "_io_lock", asyncio.Lock()))
        self.patches.enter_context(mock.patch.object(dsh_window.shutil, "which", return_value="fake-native"))
        self.spawn = self.patches.enter_context(mock.patch.object(
            dsh_window.asyncio, "create_subprocess_exec",
            new=mock.AsyncMock(side_effect=AssertionError("real subprocess forbidden")),
        ))

    def process(self, stdout=b"", stderr=b"", code=0):
        proc = mock.Mock(returncode=code)
        proc.communicate = mock.AsyncMock(return_value=(stdout, stderr))
        proc.wait = mock.AsyncMock(return_value=code)
        return proc

    def xdotool_only(self):
        self.patches.enter_context(mock.patch.object(
            dsh_window.shutil, "which", side_effect=lambda name: None if name == "wmctrl" else "fake-native",
        ))

    async def test_windows_ambiguous_titles_and_aliases_never_mutate(self):
        for titles, keyword in ((["Target", "Target"], "Target"),
                                (["Target one", "Target two"], "target"),
                                (["Notes - Notepad", "草稿 - 记事本"], "notepad"),
                                (["Notes - Notepad", "草稿 - 记事本"], "记事本")):
            with self.subTest(titles=titles, keyword=keyword):
                wins = [mock.Mock(title=title, isMinimized=True) for title in titles]
                mgr = WindowManager(WindowConfig(backend="pygetwindow"))
                with mock.patch.dict(sys.modules, {"pygetwindow": mock.Mock(getAllWindows=mock.Mock(return_value=wins))}):
                    out = await safe_call(mgr.switch_by_title)(keyword)
                self.assertEqual(out["status"], "failure")
                self.assertEqual(out["error"]["kind"], "invalid_state")
                self.assertEqual(out["error"].get("delivery"), "not_sent")
                self.assertIn("ambiguous", out["error"]["detail"])
                self.assertFalse(mgr._fallback_active())
                for win in wins:
                    win.restore.assert_not_called()
                    win.activate.assert_not_called()

    async def test_windows_one_window_matching_keyword_and_alias_is_not_ambiguous(self):
        win = mock.Mock(title="Notepad - 记事本", isMinimized=True)
        other = mock.Mock(title="Unrelated", isMinimized=False)
        with mock.patch.dict(sys.modules, {"pygetwindow": mock.Mock(getAllWindows=mock.Mock(return_value=[other, win]))}):
            out = await WindowManager(WindowConfig(backend="pygetwindow")).switch_by_title("notepad")
        self.assertEqual(out["matched"], "Notepad - 记事本")
        win.restore.assert_called_once_with()
        win.activate.assert_called_once_with()
        other.activate.assert_not_called()

    async def test_windows_switch_receipt_uses_selected_hwnd_without_second_query(self):
        win = mock.Mock(title="Target", isMinimized=False, _hWnd=12345)
        gw = mock.Mock(getAllWindows=mock.Mock(return_value=[win]))
        mgr = WindowManager(WindowConfig(backend="pygetwindow"))
        with mock.patch.object(dsh_window.sys, "platform", "win32"), \
             mock.patch.dict(sys.modules, {"pygetwindow": gw}):
            out = await mgr.switch_by_title("target")
        self.assertEqual(out, {
            "method": "native", "matched": "Target", "keyword": "target",
            "window_id": "win32:12345",
        })
        gw.getAllWindows.assert_called_once_with()
        gw.getActiveWindow.assert_not_called()
        win.activate.assert_called_once_with()

    async def test_windows_switch_receipt_omits_missing_or_invalid_hwnd(self):
        for hwnd in (None, 0, -1, True, "12345"):
            with self.subTest(hwnd=hwnd):
                win = mock.Mock(title="Target", isMinimized=False)
                if hwnd is not None:
                    win._hWnd = hwnd
                gw = mock.Mock(getAllWindows=mock.Mock(return_value=[win]))
                with mock.patch.object(dsh_window.sys, "platform", "win32"), \
                     mock.patch.dict(sys.modules, {"pygetwindow": gw}):
                    out = await WindowManager(WindowConfig(backend="pygetwindow")).switch_by_title("Target")
                self.assertNotIn("window_id", out)
                gw.getAllWindows.assert_called_once_with()

    async def test_non_windows_switch_never_fabricates_hwnd_identity(self):
        win = mock.Mock(title="Target", isMinimized=False, _hWnd=12345)
        gw = mock.Mock(getAllWindows=mock.Mock(return_value=[win]))
        with mock.patch.object(dsh_window.sys, "platform", "linux"), \
             mock.patch.dict(sys.modules, {"pygetwindow": gw}):
            out = await WindowManager(WindowConfig(backend="pygetwindow")).switch_by_title("Target")
        self.assertEqual(out, {"method": "native", "matched": "Target", "keyword": "Target"})
        gw.getAllWindows.assert_called_once_with()
        gw.getActiveWindow.assert_not_called()

    async def test_windows_title_changed_during_selection_is_not_activated(self):
        win = mock.Mock(isMinimized=True)
        type(win).title = mock.PropertyMock(side_effect=["Target", "Other", "Other"])
        with mock.patch.dict(sys.modules, {"pygetwindow": mock.Mock(getAllWindows=mock.Mock(return_value=[win]))}):
            out = await safe_call(WindowManager(WindowConfig(backend="pygetwindow")).switch_by_title)("Target")
        self.assertEqual(out["status"], "failure")
        self.assertEqual(out["error"]["kind"], "invalid_state")
        self.assertEqual(out["error"].get("delivery"), "not_sent")
        win.restore.assert_not_called()
        win.activate.assert_not_called()

    async def test_wmctrl_does_not_derive_titles_or_ids_from_text_columns(self):
        for machine, title, expected in (("host Target", "Other", None),
                                         ("host\tTarget", "Other", None),
                                         ("host", "Other\n0x202 0 host Target", "257")):
            with self.subTest(machine=machine, title=title):
                self.spawn.reset_mock()
                mutations = []

                async def spawn(*args, **kwargs):
                    if args == ("wmctrl", "-l"):
                        return self.process(f"0x101 0 {machine} {title}\n".encode())
                    if args == ("xdotool", "search", "--name", "Target"):
                        return self.process(b"257\n" if "Target" in title else b"")
                    if args == ("xdotool", "getwindowname", "257"):
                        return self.process((title + "\n").encode())
                    if args[:3] == ("wmctrl", "-i", "-a"):
                        mutations.append(args[3])
                        return self.process()
                    raise AssertionError("unexpected native command")

                self.spawn.side_effect = spawn
                out = await safe_call(WindowManager(WindowConfig(backend="wmctrl")).switch_by_title)("Target")
                if expected is None:
                    self.assertEqual(out["status"], "failure")
                    self.assertEqual(out["error"]["kind"], "element_not_found")
                    self.assertEqual(out["error"].get("delivery"), "not_sent")
                    self.assertEqual(mutations, [])
                else:
                    self.assertEqual(out["status"], "success")
                    self.assertEqual(out["data"]["matched"], title)
                    self.assertEqual(mutations, [expected])
                self.assertNotIn(("wmctrl", "-l"), [call.args for call in self.spawn.await_args_list])

    async def test_wmctrl_only_installation_refuses_without_native_commands(self):
        with mock.patch.object(dsh_window.shutil, "which", side_effect=lambda name: "fake-wmctrl" if name == "wmctrl" else None), \
             mock.patch.dict(dsh_window.os.environ, {"DISPLAY": ":99"}):
            mgr = WindowManager(WindowConfig(backend="wmctrl"))
            self.assertEqual(mgr.method(), "hotkey_only")
            out = await safe_call(mgr.switch_by_title)("Target")
        self.assertEqual(out["status"], "failure")
        self.assertEqual(out["error"]["kind"], "window_unavailable")
        self.assertEqual(out["error"].get("delivery"), "not_sent")
        self.spawn.assert_not_awaited()

    async def test_x11_zero_padded_ids_use_canonical_decimal_arguments(self):
        for use_wmctrl in (False, True):
            for padded in (b"010\n", b"008\n", b"0000000010\n"):
                with self.subTest(wmctrl=use_wmctrl, padded=padded):
                    self.spawn.reset_mock()
                    self.spawn.side_effect = [self.process(padded), self.process(b"Target\n"), self.process()]
                    with mock.patch.object(dsh_window.shutil, "which", side_effect=lambda name: None if name == "wmctrl" and not use_wmctrl else "fake-native"):
                        out = await WindowManager(WindowConfig(backend="wmctrl")).switch_by_title("Target")
                    canonical = str(int(padded, 10))
                    activation = ("wmctrl", "-i", "-a", canonical) if use_wmctrl else ("xdotool", "windowactivate", canonical)
                    self.assertEqual(out["matched"], "Target")
                    self.assertEqual([call.args for call in self.spawn.await_args_list], [
                        ("xdotool", "search", "--name", "Target"),
                        ("xdotool", "getwindowname", canonical), activation,
                    ])

    async def test_darwin_malformed_selection_receipts_have_unknown_delivery(self):
        for receipt in (b"selected|App", b"selected|App|", b"selected||Target", b"selected| |Target", b"selected|App|  ", b"\xff"):
            with self.subTest(receipt=receipt):
                self.spawn.reset_mock()
                self.spawn.side_effect = [self.process(receipt)]
                out = await safe_call(WindowManager(WindowConfig(backend="osascript")).switch_by_title)("Target")
                self.assertEqual(out["status"], "failure")
                self.assertEqual(out["error"]["kind"], "invalid_state")
                self.assertNotIn("delivery", out["error"])
                self.assertEqual(self.spawn.await_count, 1)

    async def test_darwin_title_delimiters_are_preserved_in_receipt(self):
        self.spawn.side_effect = [self.process(b"selected|App|Target|draft\n")]
        out = await WindowManager(WindowConfig(backend="osascript")).switch_by_title("Target")
        self.assertEqual(out["matched"], "App|Target|draft")
        self.assertEqual(self.spawn.await_count, 1)

    async def test_wmctrl_selects_unique_literal_title_then_activates_native_id(self):
        self.spawn.side_effect = [self.process(b"514\n"), self.process(b"Target [draft] - Editor\n"), self.process()]
        out = await WindowManager(WindowConfig(backend="wmctrl")).switch_by_title("target [draft]")
        self.assertEqual(out["matched"], "Target [draft] - Editor")
        self.assertEqual([call.args for call in self.spawn.await_args_list], [
            ("xdotool", "search", "--name", r"target\ \[draft\]"),
            ("xdotool", "getwindowname", "514"), ("wmctrl", "-i", "-a", "514"),
        ])

    async def test_wmctrl_ambiguous_missing_or_malformed_ids_never_activate(self):
        cases = ((b"257\n514\n", "invalid_state"), (b"", "element_not_found"),
                 (b"257\ngarbage\n", "invalid_state"), (b"--help\n", "invalid_state"),
                 (b"0\n", "invalid_state"), (b"4294967296\n", "invalid_state"),
                 (b"257\n257\n", "invalid_state"), (b"\xff", "invalid_state"))
        for listing, kind in cases:
            with self.subTest(listing=listing):
                self.spawn.reset_mock()
                self.spawn.side_effect = [self.process(listing)]
                mgr = WindowManager(WindowConfig(backend="wmctrl"))
                out = await safe_call(mgr.switch_by_title)("Target")
                self.assertEqual(out["status"], "failure")
                self.assertEqual(out["error"]["kind"], kind)
                self.assertEqual(out["error"].get("delivery"), "not_sent")
                self.assertFalse(mgr._fallback_active())
                self.assertEqual([call.args for call in self.spawn.await_args_list], [("xdotool", "search", "--name", "Target")])

    async def test_wmctrl_search_failure_cannot_fall_through_to_activation(self):
        self.spawn.side_effect = [self.process(b"257\n", b"enumeration failed", 2)]
        out = await safe_call(WindowManager(WindowConfig(backend="wmctrl")).switch_by_title)("Target")
        self.assertEqual(out["status"], "failure")
        self.assertEqual(out["error"]["kind"], "window_unavailable")
        self.assertEqual(out["error"].get("delivery"), "not_sent")
        self.assertEqual([call.args for call in self.spawn.await_args_list], [("xdotool", "search", "--name", "Target")])

    async def test_wmctrl_failed_id_activation_has_unknown_delivery(self):
        self.spawn.side_effect = [self.process(b"257\n"), self.process(b"Target\n"), self.process(stderr=b"failed after activation", code=2)]
        mgr = WindowManager(WindowConfig(backend="wmctrl"))
        out = await safe_call(mgr.switch_by_title)("Target")
        self.assertEqual(out["status"], "failure")
        self.assertEqual(out["error"]["kind"], "window_unavailable")
        self.assertNotIn("delivery", out["error"])
        self.assertFalse(mgr._fallback_active())
        self.assertEqual([call.args for call in self.spawn.await_args_list], [
            ("xdotool", "search", "--name", "Target"), ("xdotool", "getwindowname", "257"),
            ("wmctrl", "-i", "-a", "257"),
        ])

    async def test_xdotool_multiple_missing_or_invalid_ids_never_activate(self):
        self.xdotool_only()
        for listing, kind in ((b"101\n202\n", "invalid_state"), (b"", "element_not_found"),
                              (b"101\n101\n", "invalid_state"), (b"--sync\n", "invalid_state"),
                              (b"0\n", "invalid_state"), (b"4294967296\n", "invalid_state"),
                              (b"101\ngarbage\n", "invalid_state"), (b"\xff", "invalid_state")):
            with self.subTest(listing=listing):
                self.spawn.reset_mock()
                self.spawn.side_effect = [self.process(listing)]
                mgr = WindowManager(WindowConfig(backend="wmctrl"))
                out = await safe_call(mgr.switch_by_title)("Target")
                self.assertEqual(out["status"], "failure")
                self.assertEqual(out["error"]["kind"], kind)
                self.assertEqual(out["error"].get("delivery"), "not_sent")
                self.assertFalse(mgr._fallback_active())
                self.assertEqual(self.spawn.await_count, 1)

    async def test_xdotool_search_literal_and_verified_title_receipt(self):
        self.xdotool_only()
        self.spawn.side_effect = [self.process(b"101\n"), self.process(b"Target [draft] - Editor\n"), self.process()]
        out = await WindowManager(WindowConfig(backend="wmctrl")).switch_by_title("Target [draft]")
        self.assertEqual(out["matched"], "Target [draft] - Editor")
        calls = [call.args for call in self.spawn.await_args_list]
        self.assertEqual(calls, [("xdotool", "search", "--name", r"Target\ \[draft\]"),
                                 ("xdotool", "getwindowname", "101"),
                                 ("xdotool", "windowactivate", "101")])

    async def test_xdotool_changed_or_unreadable_title_never_activates(self):
        self.xdotool_only()
        for title, code in ((b"Other\n", 0), (b"", 0), (b"Target", 1), (b"\xff", 0)):
            with self.subTest(title=title, code=code):
                self.spawn.reset_mock()
                self.spawn.side_effect = [self.process(b"101\n"), self.process(title, code=code)]
                out = await safe_call(WindowManager(WindowConfig(backend="wmctrl")).switch_by_title)("Target")
                self.assertEqual(out["status"], "failure")
                self.assertEqual(out["error"].get("delivery"), "not_sent")
                self.assertEqual(self.spawn.await_count, 2)

    async def test_xdotool_search_failure_with_partial_ids_never_activates(self):
        self.xdotool_only()
        self.spawn.side_effect = [self.process(b"101\n", b"search failed", 2)]
        out = await safe_call(WindowManager(WindowConfig(backend="wmctrl")).switch_by_title)("Target")
        self.assertEqual(out["status"], "failure")
        self.assertEqual(out["error"].get("delivery"), "not_sent")
        self.assertEqual(self.spawn.await_count, 1)

    async def test_darwin_explicit_pre_mutation_rejections_and_unknown_receipt(self):
        for receipt, kind, not_sent in ((b"no-match\n", "element_not_found", True),
                                         (b"ambiguous\n", "invalid_state", True),
                                         (b"unexpected\n", "invalid_state", False)):
            with self.subTest(receipt=receipt):
                self.spawn.reset_mock()
                self.spawn.side_effect = [self.process(receipt)]
                mgr = WindowManager(WindowConfig(backend="osascript"))
                out = await safe_call(mgr.switch_by_title)("Target")
                self.assertEqual(out["status"], "failure")
                self.assertEqual(out["error"]["kind"], kind)
                self.assertEqual(out["error"].get("delivery"), "not_sent" if not_sent else None)
                self.assertFalse(mgr._fallback_active())
                self.assertEqual(self.spawn.await_count, 1)

    async def test_darwin_script_counts_all_matches_before_any_mutation(self):
        self.spawn.side_effect = [self.process(b"selected|App|Target\n")]
        out = await WindowManager(WindowConfig(backend="osascript")).switch_by_title('Target"\\')
        self.assertEqual(out["matched"], "App|Target")
        script = self.spawn.await_args.args[2]
        ambiguity = script.index('if (count of matchingWindows) > 1 then return "ambiguous"')
        self.assertLess(script.index('end repeat'), ambiguity)
        self.assertLess(ambiguity, script.index('set frontmost of targetProcess to true'))
        self.assertLess(ambiguity, script.index('perform action "AXRaise" of targetWindow'))
        self.assertIn(r'contains "Target\"\\"', script)

    async def test_http_ambiguous_title_refuses_without_physical_input(self):
        wins = [mock.Mock(title="Target", isMinimized=True) for _ in range(2)]
        ctrl = mock.Mock()
        app = FastAPI()
        app.include_router(routes.router)
        mgr = WindowManager(WindowConfig(backend="pygetwindow"))
        with mock.patch.dict(sys.modules, {"pygetwindow": mock.Mock(getAllWindows=mock.Mock(return_value=wins))}), \
             mock.patch.dict(routes._controllers, {"window": mgr, "input": ctrl}, clear=True):
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
                out = (await client.post("/v1/switch_window", json={"keyword": "Target"})).json()
        self.assertEqual(out["status"], "failure")
        self.assertEqual(out["error"]["kind"], "invalid_state")
        self.assertEqual(out["error"].get("delivery"), "not_sent")
        self.assertEqual(ctrl.mock_calls, [])
        for win in wins:
            win.restore.assert_not_called()
            win.activate.assert_not_called()


class SwitchWindowConcurrencyTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        from dsh_physical.atomic import run_atomic_action

        self.atomic = run_atomic_action
        self.patches = ExitStack()
        self.addCleanup(self.patches.close)
        self.lock = asyncio.Lock()
        self.patches.enter_context(mock.patch.object(dsh_input, "_io_lock", self.lock))
        self.win = mock.Mock(title="Target", isMinimized=False)
        self.gw = mock.Mock(getAllWindows=mock.Mock(return_value=[self.win]))
        self.patches.enter_context(mock.patch.dict(sys.modules, {"pygetwindow": self.gw}))
        self.patches.enter_context(mock.patch.object(
            dsh_window.asyncio, "create_subprocess_exec",
            new=mock.AsyncMock(side_effect=AssertionError("real subprocess forbidden")),
        ))
        self.pa = mock.Mock()
        self.patches.enter_context(mock.patch.object(dsh_input, "_get_pyautogui", return_value=self.pa))
        self.ctrl = dsh_input.InputController(ActionConfig(pause_after_action_ms=0))
        self.ctrl._screen_size = (1000, 1000)
        self.ctrl.get_screen_size = mock.AsyncMock(return_value=(1000, 1000))
        self.screen = SimpleNamespace(
            capture=mock.AsyncMock(return_value=(None, {})),
            wait_stable=mock.AsyncMock(return_value={}),
        )
        self.mgr = WindowManager(WindowConfig(backend="pygetwindow"))

    async def schedule(self):
        for _ in range(5):
            await asyncio.sleep(0)

    def following(self, kind):
        self.ctrl.get_screen_size.reset_mock()
        self.screen.capture.reset_mock()
        if kind == "click":
            return asyncio.create_task(self.ctrl.click(0.4, 0.6)), self.ctrl.get_screen_size
        if kind == "atomic":
            return asyncio.create_task(self.atomic(
                self.screen, self.ctrl, "click_mouse", {"x": 0.4, "y": 0.6},
            )), self.screen.capture
        other = WindowManager(WindowConfig(backend="pygetwindow"))
        other._switch_windows = mock.AsyncMock(return_value={"method": "native", "matched": "Other"})
        return asyncio.create_task(other.switch_by_title("Other")), other._switch_windows

    async def test_cancel_while_waiting_for_io_lock_never_dispatches(self):
        for backend, method in (("pygetwindow", "_switch_windows"),
                                ("osascript", "_switch_darwin"),
                                ("wmctrl", "_switch_linux_wmctrl")):
            with self.subTest(backend=backend):
                mgr = WindowManager(WindowConfig(backend=backend))
                with mock.patch.object(mgr, method, new=mock.AsyncMock()) as native:
                    async with self.lock:
                        operation = asyncio.create_task(mgr.switch_by_title("Target"))
                        await self.schedule()
                        operation.cancel()
                        result = await asyncio.gather(operation, return_exceptions=True)
                        native.assert_not_awaited()
                        self.assertIsInstance(result[0], asyncio.CancelledError)
                    native.assert_not_awaited()

    async def test_running_windows_switch_excludes_input_and_other_switches(self):
        for cancel in (False, True):
            for kind in ("click", "atomic", "window"):
                with self.subTest(cancel=cancel, following=kind):
                    entered, proceed = threading.Event(), threading.Event()

                    def activate():
                        entered.set()
                        if not proceed.wait(5):
                            raise RuntimeError("test barrier timed out")

                    self.win.activate.side_effect = activate
                    operation = asyncio.create_task(self.mgr.switch_by_title("Target"))
                    following = None
                    try:
                        self.assertTrue(await asyncio.to_thread(entered.wait, 2))
                        if cancel:
                            operation.cancel("first cancellation")
                            await self.schedule()
                            operation.cancel("second cancellation")
                            await self.schedule()
                        following, marker = self.following(kind)
                        await self.schedule()
                        self.assertFalse(operation.done())
                        self.assertTrue(self.lock.locked())
                        marker.assert_not_awaited()
                        self.assertFalse(following.done())
                    finally:
                        proceed.set()
                        results = await asyncio.gather(
                            operation, *([following] if following else []), return_exceptions=True,
                        )
                    self.assertIsInstance(results[0], asyncio.CancelledError if cancel else dict)
                    self.assertIsInstance(results[1], dict)
                    self.assertFalse(self.lock.locked())

    async def test_atomic_capture_and_settlement_both_exclude_window_switch(self):
        for phase in ("capture", "wait_stable"):
            with self.subTest(phase=phase):
                entered, proceed = asyncio.Event(), asyncio.Event()

                async def hold(**kwargs):
                    entered.set()
                    await proceed.wait()
                    return (None, {}) if phase == "capture" else {}

                with mock.patch.object(self.screen, phase, new=mock.AsyncMock(side_effect=hold)), \
                     mock.patch.object(self.mgr, "_switch_windows", new=mock.AsyncMock(return_value={})) as native:
                    action = asyncio.create_task(self.atomic(
                        self.screen, self.ctrl, "click_mouse", {"x": 0.4, "y": 0.6},
                    ))
                    switch = None
                    try:
                        await asyncio.wait_for(entered.wait(), 2)
                        switch = asyncio.create_task(self.mgr.switch_by_title("Target"))
                        await self.schedule()
                        native.assert_not_awaited()
                        self.assertFalse(switch.done())
                    finally:
                        proceed.set()
                        results = await asyncio.gather(action, *([switch] if switch else []), return_exceptions=True)
                    self.assertTrue(all(isinstance(result, dict) for result in results))
                    native.assert_awaited_once_with("Target")

    async def test_queued_windows_worker_is_cancelled_without_dispatch(self):
        worker = Future()
        pool = SimpleNamespace(submit=mock.Mock(return_value=worker))
        with mock.patch.object(executors, "get", return_value=pool), \
             mock.patch.object(dsh_window, "get_pool", return_value=pool):
            operation = asyncio.create_task(self.mgr.switch_by_title("Target"))
            await self.schedule()
            pool.submit.assert_called_once()
            operation.cancel()
            results = await asyncio.gather(operation, return_exceptions=True)
        self.assertIsInstance(results[0], asyncio.CancelledError)
        self.assertTrue(worker.cancelled())
        self.gw.getAllWindows.assert_not_called()
        self.win.activate.assert_not_called()
        self.assertFalse(self.lock.locked())

    async def test_cancel_during_enumeration_or_restore_stops_later_activation(self):
        for phase in ("enumerate", "restore"):
            with self.subTest(phase=phase):
                entered, proceed = threading.Event(), threading.Event()
                self.win.reset_mock()
                self.gw.reset_mock()
                self.win.isMinimized = True

                def hold():
                    entered.set()
                    if not proceed.wait(5):
                        raise RuntimeError("test barrier timed out")
                    return [self.win] if phase == "enumerate" else None

                self.gw.getAllWindows.side_effect = hold if phase == "enumerate" else None
                self.win.restore.side_effect = hold if phase == "restore" else None
                operation = asyncio.create_task(self.mgr.switch_by_title("Target"))
                try:
                    self.assertTrue(await asyncio.to_thread(entered.wait, 2))
                    operation.cancel()
                    await self.schedule()
                    self.assertFalse(operation.done())
                    self.assertTrue(self.lock.locked())
                finally:
                    proceed.set()
                    results = await asyncio.gather(operation, return_exceptions=True)
                self.assertIsInstance(results[0], asyncio.CancelledError)
                self.win.activate.assert_not_called()
                self.assertEqual(self.win.restore.call_count, int(phase == "restore"))

    async def test_cancelled_windows_switch_retains_native_failure(self):
        entered, proceed = threading.Event(), threading.Event()
        error = RuntimeError("native failure after cancellation")

        def activate():
            entered.set()
            if not proceed.wait(5):
                raise RuntimeError("test barrier timed out")
            raise error

        self.win.activate.side_effect = activate
        operation = asyncio.create_task(self.mgr.switch_by_title("Target"))
        try:
            self.assertTrue(await asyncio.to_thread(entered.wait, 2))
            operation.cancel("caller stopped")
            await self.schedule()
            self.assertFalse(operation.done())
        finally:
            proceed.set()
            with self.assertRaises(asyncio.CancelledError) as raised:
                await operation
        self.assertEqual(str(raised.exception), "caller stopped")
        self.assertIs(raised.exception.__cause__, error)
        self.assertFalse(self.mgr._fallback_active())
        self.assertFalse(self.lock.locked())

    async def test_subprocess_cancellation_drains_spawn_communication_and_exit(self):
        for backend, selected in (("osascript", 1), ("wmctrl", 1), ("wmctrl", 2), ("wmctrl", 3),
                                  ("xdotool", 1), ("xdotool", 2), ("xdotool", 3)):
            for phase in ("spawn", "communicate", "wait"):
                with self.subTest(backend=backend, command=selected, phase=phase):
                    entered, proceed = asyncio.Event(), asyncio.Event()
                    procs = []
                    handed_off = []

                    async def spawn(*args, **kwargs):
                        index = len(procs) + 1
                        proc = mock.Mock(returncode=None)
                        procs.append(proc)

                        async def barrier(at):
                            if index == selected and at == phase:
                                entered.set()
                                await proceed.wait()

                        async def communicate():
                            await barrier("communicate")
                            if args[0] == "osascript":
                                return b"selected|App|Target\n", b""
                            if args[:2] == ("xdotool", "search"):
                                return b"123\n", b""
                            if args[:2] == ("xdotool", "getwindowname"):
                                return b"Target\n", b""
                            if args in (("wmctrl", "-i", "-a", "123"), ("xdotool", "windowactivate", "123")):
                                return b"", b""
                            raise AssertionError("unexpected native command")

                        async def wait():
                            await barrier("wait")
                            proc.returncode = 0
                            return 0

                        proc.communicate = mock.AsyncMock(side_effect=communicate)
                        proc.wait = mock.AsyncMock(side_effect=wait)
                        await barrier("spawn")
                        handed_off.append(proc)
                        return proc

                    mgr = WindowManager(WindowConfig(backend="wmctrl" if backend == "xdotool" else backend))
                    with mock.patch.object(dsh_window.shutil, "which", side_effect=lambda name: None if backend == "xdotool" and name == "wmctrl" else "fake-native"), \
                         mock.patch.object(dsh_window.asyncio, "create_subprocess_exec", new=mock.AsyncMock(side_effect=spawn)) as launch:
                        operation = asyncio.create_task(mgr.switch_by_title("Target"))
                        following = None
                        try:
                            await asyncio.wait_for(entered.wait(), 2)
                            operation.cancel("first cancellation")
                            await self.schedule()
                            operation.cancel("second cancellation")
                            await self.schedule()
                            if phase == "spawn":
                                self.assertTrue(operation.done(), "unstarted spawn must cancel promptly")
                                self.assertFalse(self.lock.locked(), "cancelled unstarted spawn must release io_lock before the next action")
                            following, marker = self.following("click")
                            await self.schedule()
                            if phase == "spawn":
                                marker.assert_awaited_once()
                            else:
                                self.assertFalse(operation.done())
                                self.assertTrue(self.lock.locked())
                                marker.assert_not_awaited()
                        finally:
                            proceed.set()
                            results = await asyncio.gather(operation, *([following] if following else []), return_exceptions=True)
                        self.assertIsInstance(results[0], asyncio.CancelledError)
                        self.assertIsInstance(results[1], dict)
                        self.assertEqual(launch.await_count, selected)
                        for proc in handed_off:
                            proc.wait.assert_awaited_once()
                        if phase != "spawn":
                            procs[selected - 1].kill.assert_called_once_with()
                        self.assertFalse(self.lock.locked())

    async def test_communication_error_keeps_lock_until_child_exit(self):
        for cancel in (False, True):
            with self.subTest(cancel=cancel):
                entered, proceed = asyncio.Event(), asyncio.Event()
                error = OSError("fake pipe failure")

                async def wait():
                    entered.set()
                    await proceed.wait()
                    return 0

                proc = mock.Mock(returncode=0)
                proc.communicate = mock.AsyncMock(side_effect=error)
                proc.wait = mock.AsyncMock(side_effect=wait)
                mgr = WindowManager(WindowConfig(backend="osascript"))
                with mock.patch.object(dsh_window.shutil, "which", return_value="fake-native"), \
                     mock.patch.object(dsh_window.asyncio, "create_subprocess_exec", new=mock.AsyncMock(return_value=proc)):
                    operation = asyncio.create_task(mgr.switch_by_title("Target"))
                    following = None
                    try:
                        await asyncio.wait_for(entered.wait(), 2)
                        if cancel:
                            operation.cancel("caller stopped")
                            await self.schedule()
                        following, marker = self.following("atomic")
                        await self.schedule()
                        self.assertFalse(operation.done())
                        marker.assert_not_awaited()
                    finally:
                        proceed.set()
                        if cancel:
                            with self.assertRaises(asyncio.CancelledError) as raised:
                                await operation
                            self.assertIs(raised.exception.__cause__, error)
                        else:
                            with self.assertRaises(OSError) as raised:
                                await operation
                            self.assertIs(raised.exception, error)
                        if following:
                            await following
                self.assertFalse(self.lock.locked())

    async def test_cancelled_http_switch_blocks_later_direct_and_atomic_requests(self):
        app = FastAPI()
        app.include_router(routes.router)
        for path, body, marker in (
            ("/v1/click_mouse", {"x": 0.4, "y": 0.6}, self.ctrl.get_screen_size),
            ("/v1/action", {"verb": "click_mouse", "params": {"x": 0.4, "y": 0.6}}, self.screen.capture),
        ):
            with self.subTest(path=path):
                entered, proceed = threading.Event(), threading.Event()
                marker.reset_mock()
                self.win.activate.reset_mock()

                def activate():
                    entered.set()
                    if not proceed.wait(5):
                        raise RuntimeError("test barrier timed out")

                self.win.activate.side_effect = activate
                with mock.patch.dict(routes._controllers, {"window": self.mgr, "input": self.ctrl, "screen": self.screen}, clear=True):
                    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
                        operation = asyncio.create_task(client.post("/v1/switch_window", json={"keyword": "Target"}))
                        following = None
                        try:
                            self.assertTrue(await asyncio.to_thread(entered.wait, 2))
                            operation.cancel()
                            await self.schedule()
                            operation.cancel()
                            following = asyncio.create_task(client.post(path, json=body))
                            await self.schedule()
                            self.assertTrue(operation.done(), "HTTP caller must return without waiting for native drain")
                            self.assertTrue(self.lock.locked(), "background switch must keep io_lock until native activation settles")
                            self.assertFalse(following.done(), "later action must still wait for the background switch lock")
                            marker.assert_not_awaited()
                        finally:
                            proceed.set()
                            results = await asyncio.gather(operation, *([following] if following else []), return_exceptions=True)
                        self.assertIsInstance(results[0], asyncio.CancelledError)
                        self.assertEqual(results[1].status_code, 200)
                        self.assertEqual(results[1].json()["status"], "success")
                        marker.assert_awaited_once()
                        self.win.activate.assert_called_once_with()
                self.assertFalse(self.lock.locked())

    async def test_subprocess_success_preserves_receipts_without_extra_activation(self):
        for backend, matched, count in (("osascript", "App|Target", 1), ("wmctrl", "Target", 3), ("xdotool", "Target", 3)):
            with self.subTest(backend=backend):
                proc = mock.Mock(returncode=0)
                outputs = {"osascript": [b"selected|App|Target"],
                           "wmctrl": [b"123\n", b"Target\n", b""],
                           "xdotool": [b"123\n", b"Target\n", b""]}[backend]
                proc.communicate = mock.AsyncMock(side_effect=[(out, b"") for out in outputs])
                proc.wait = mock.AsyncMock(return_value=0)
                mgr = WindowManager(WindowConfig(backend="wmctrl" if backend == "xdotool" else backend))
                with mock.patch.object(dsh_window.shutil, "which", side_effect=lambda name: None if backend == "xdotool" and name == "wmctrl" else "fake-native"), \
                     mock.patch.object(dsh_window.asyncio, "create_subprocess_exec", new=mock.AsyncMock(return_value=proc)) as spawn:
                    result = await mgr.switch_by_title("Target")
                self.assertEqual(result, {"method": "native", "matched": matched, "keyword": "Target"})
                self.assertEqual(spawn.await_count, count)
                self.assertEqual(proc.wait.await_count, count)
                self.assertFalse(self.lock.locked())


class WindowInventoryTests(unittest.IsolatedAsyncioTestCase):
    async def test_windows_inventory_preserves_same_process_multiple_windows_and_paths(self):
        wins = [
            mock.Mock(title="Projects", isMinimized=False, _hWnd=101),
            mock.Mock(title="Projects", isMinimized=True, _hWnd=202),
            mock.Mock(title="   ", isMinimized=False, _hWnd=303),
        ]
        gw = mock.Mock(getAllWindows=mock.Mock(return_value=wins))
        mgr = WindowManager(WindowConfig(backend="pygetwindow"))
        with mock.patch.object(dsh_window.sys, "platform", "win32"), \
             mock.patch.dict(sys.modules, {"pygetwindow": gw}), \
             mock.patch.object(dsh_window, "_window_pid_win32", side_effect=[111, 111, 222]), \
             mock.patch.object(dsh_window, "_process_identity_win32", side_effect=lambda pid: {
                 111: ("explorer.exe", r"C:\Windows\explorer.exe", 133456789012345679, 12),
                 222: ("notepad.exe", r"C:\Windows\System32\notepad.exe", None, None),
             }[pid]) as process:
            out = await mgr.list_windows()
            self.assertEqual(process.call_count, 2)
        self.assertEqual(out, {
            "method": "native",
            "windows": [
                {"window_id": "win32:101", "title": "Projects", "process_id": 111,
                 "process_started": "133456789012345679", "parent_process_id": 12,
                 "process_name": "explorer.exe", "process_path": r"C:\Windows\explorer.exe"},
                {"window_id": "win32:202", "title": "Projects", "process_id": 111,
                 "process_started": "133456789012345679", "parent_process_id": 12,
                 "process_name": "explorer.exe", "process_path": r"C:\Windows\explorer.exe"},
                {"window_id": "win32:303", "title": None, "process_id": 222,
                 "process_name": "notepad.exe", "process_path": r"C:\Windows\System32\notepad.exe"},
            ],
        })
        for win in wins:
            win.restore.assert_not_called()
            win.activate.assert_not_called()

    async def test_windows_inventory_does_not_invent_unreadable_process_identity(self):
        win = mock.Mock(title="Target", isMinimized=False, _hWnd=101)
        gw = mock.Mock(getAllWindows=mock.Mock(return_value=[win]))
        with mock.patch.object(dsh_window.sys, "platform", "win32"), \
             mock.patch.dict(sys.modules, {"pygetwindow": gw}), \
             mock.patch.object(dsh_window, "_window_pid_win32", return_value=None):
            out = await WindowManager(WindowConfig(backend="pygetwindow")).list_windows()
        self.assertEqual(out, {"method": "native", "windows": [
            {"window_id": "win32:101", "title": "Target"},
        ]})

    async def test_linux_inventory_preserves_duplicate_and_blank_titles_with_process_paths(self):
        reads = [
            (0, b"101\n202\n303\n", b""),
            (0, b"Projects\n", b""), (0, b"111\n", b""),
            (0, b"Projects\n", b""), (0, b"111\n", b""),
            (0, b"\n", b""), (0, b"222\n", b""),
        ]
        mgr = WindowManager(WindowConfig(backend="wmctrl"))
        with mock.patch.object(dsh_window.sys, "platform", "linux"), \
             mock.patch.object(dsh_window.shutil, "which", return_value="fake-native"), \
             mock.patch.object(dsh_window, "_run_window_read", new=mock.AsyncMock(side_effect=reads)) as read, \
             mock.patch.object(dsh_window, "_linux_process_identity", side_effect=lambda pid: {
                 111: ("explorer", "/usr/bin/explorer"),
                 222: ("notepad", "/usr/bin/notepad"),
             }[pid]):
            out = await mgr.list_windows()
        self.assertEqual(out, {
            "method": "native",
            "windows": [
                {"window_id": "x11:101", "title": "Projects", "process_id": 111,
                 "process_name": "explorer", "process_path": "/usr/bin/explorer"},
                {"window_id": "x11:202", "title": "Projects", "process_id": 111,
                 "process_name": "explorer", "process_path": "/usr/bin/explorer"},
                {"window_id": "x11:303", "title": None, "process_id": 222,
                 "process_name": "notepad", "process_path": "/usr/bin/notepad"},
            ],
        })
        self.assertEqual([call.args for call in read.await_args_list], [
            ("xdotool", "search", "--onlyvisible", "--name", ""),
            ("xdotool", "getwindowname", "101"), ("xdotool", "getwindowpid", "101"),
            ("xdotool", "getwindowname", "202"), ("xdotool", "getwindowpid", "202"),
            ("xdotool", "getwindowname", "303"), ("xdotool", "getwindowpid", "303"),
        ])

    async def test_linux_inventory_skips_vanished_windows_and_omits_unreadable_pid(self):
        reads = [
            (0, b"101\n202\n", b""),
            (0, b"Target\n", b""), (1, b"", b"no pid"),
            (1, b"", b"window vanished"),
        ]
        with mock.patch.object(dsh_window.sys, "platform", "linux"), \
             mock.patch.object(dsh_window.shutil, "which", return_value="fake-native"), \
             mock.patch.object(dsh_window, "_run_window_read", new=mock.AsyncMock(side_effect=reads)) as read:
            out = await WindowManager(WindowConfig(backend="wmctrl")).list_windows()
        self.assertEqual(out, {"method": "native", "windows": [
            {"window_id": "x11:101", "title": "Target"},
        ]})
        self.assertEqual(read.await_count, 4)

    async def test_linux_inventory_rejects_malformed_or_duplicate_ids(self):
        for listing in (b"101\n101\n", b"101\ngarbage\n", b"0\n", b"4294967296\n"):
            with self.subTest(listing=listing):
                with mock.patch.object(dsh_window.sys, "platform", "linux"), \
                     mock.patch.object(dsh_window.shutil, "which", return_value="fake-native"), \
                     mock.patch.object(dsh_window, "_run_window_read", new=mock.AsyncMock(return_value=(0, listing, b""))) as read:
                    out = await safe_call(WindowManager(WindowConfig(backend="wmctrl")).list_windows)()
                self.assertEqual(out["status"], "failure")
                self.assertEqual(out["error"]["kind"], "invalid_state")
                self.assertEqual(read.await_count, 1)

    async def test_darwin_inventory_preserves_duplicate_blank_and_delimiter_titles(self):
        records = [
            ("101", "Projects | Draft\nOne", "111", "Editor", "/Applications/Editor.app"),
            ("202", "Projects | Draft\nOne", "111", "Editor", "/Applications/Editor.app"),
            ("303", "   ", "222", "Notes", "/Applications/Notes.app"),
        ]
        receipt = _length_prefixed(records) + b"\n"
        with mock.patch.object(dsh_window.sys, "platform", "darwin"), \
             mock.patch.object(dsh_window.shutil, "which", return_value="fake-osascript"), \
             mock.patch.object(dsh_window, "_run_window_read", new=mock.AsyncMock(return_value=(0, receipt, b""))) as read:
            out = await WindowManager(WindowConfig(backend="osascript")).list_windows()
        self.assertEqual(out, {
            "method": "native",
            "windows": [
                {"window_id": "macos:101", "title": "Projects | Draft\nOne", "process_id": 111,
                 "process_name": "Editor", "process_path": "/Applications/Editor.app"},
                {"window_id": "macos:202", "title": "Projects | Draft\nOne", "process_id": 111,
                 "process_name": "Editor", "process_path": "/Applications/Editor.app"},
                {"window_id": "macos:303", "title": None, "process_id": 222,
                 "process_name": "Notes", "process_path": "/Applications/Notes.app"},
            ],
        })
        self.assertEqual(read.await_count, 1)
        script = read.await_args.args[2]
        self.assertIn("id of w", script)
        self.assertIn("POSIX path of (file of proc)", script)

    async def test_darwin_inventory_rejects_malformed_or_duplicate_ids(self):
        for receipt in (
            b"3:1015:Title",  # truncated final field
            _length_prefixed([("101", "A", "111", "Editor", "")] * 2),
            _length_prefixed([("0", "A", "111", "Editor", "")]),
        ):
            with self.subTest(receipt=receipt):
                with mock.patch.object(dsh_window.sys, "platform", "darwin"), \
                     mock.patch.object(dsh_window.shutil, "which", return_value="fake-osascript"), \
                     mock.patch.object(dsh_window, "_run_window_read", new=mock.AsyncMock(return_value=(0, receipt, b""))):
                    out = await safe_call(WindowManager(WindowConfig(backend="osascript")).list_windows)()
                self.assertEqual(out["status"], "failure")
                self.assertEqual(out["error"]["kind"], "invalid_state")

    async def test_windows_inventory_unsupported_backend_is_honest_unavailable(self):
        for backend in ("hotkey-only", "disabled"):
            with self.subTest(backend=backend):
                out = await safe_call(WindowManager(WindowConfig(backend=backend)).list_windows)()
                self.assertEqual(out["status"], "failure")
                self.assertEqual(out["error"]["kind"], "window_unavailable")
        with mock.patch.object(dsh_window.sys, "platform", "win32"):
            out = await safe_call(WindowManager(WindowConfig(backend="osascript")).list_windows)()
        self.assertEqual(out["status"], "failure")
        self.assertEqual(out["error"]["kind"], "window_unavailable")

    async def test_http_window_inventory_route_is_read_only(self):
        mgr = mock.Mock()
        mgr.list_windows = mock.AsyncMock(return_value={"method": "native", "windows": []})
        app = FastAPI()
        app.include_router(routes.router)
        with mock.patch.dict(routes._controllers, {"window": mgr}, clear=True):
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
                response = await client.get("/v1/windows")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["status"], "success")
        mgr.list_windows.assert_awaited_once_with()
        self.assertEqual(mgr.mock_calls, [mock.call.list_windows()])


class WindowExactIdentityTests(unittest.IsolatedAsyncioTestCase):
    async def test_windows_exact_id_requires_prior_inventory_observation(self):
        win = mock.Mock(title="Target", isMinimized=False, _hWnd=101)
        gw = mock.Mock(getAllWindows=mock.Mock(return_value=[win]))
        with mock.patch.object(dsh_window.sys, "platform", "win32"), \
             mock.patch.dict(sys.modules, {"pygetwindow": gw}):
            out = await safe_call(WindowManager(WindowConfig(backend="pygetwindow")).switch_by_id)("win32:101")
        self.assertEqual(out["status"], "failure")
        self.assertEqual(out["error"]["kind"], "invalid_state")
        self.assertEqual(out["error"].get("delivery"), "not_sent")
        win.restore.assert_not_called()
        win.activate.assert_not_called()

    async def test_windows_exact_id_stable_observed_identity_activates(self):
        win = mock.Mock(title="Target", isMinimized=False, _hWnd=101)
        gw = mock.Mock(getAllWindows=mock.Mock(return_value=[win]))
        mgr = WindowManager(WindowConfig(backend="pygetwindow"))
        with mock.patch.object(dsh_window.sys, "platform", "win32"), \
             mock.patch.dict(sys.modules, {"pygetwindow": gw}), \
             mock.patch.object(dsh_window, "_window_pid_win32", return_value=111), \
             mock.patch.object(dsh_window, "_process_identity_win32", return_value=("app.exe", r"C:\App\app.exe", 123456, 41)):
            await mgr.list_windows()
            with mock.patch.object(dsh_window, "_foreground_hwnd_win32", return_value=101):
                out = await mgr.switch_by_id("win32:101")
        self.assertEqual(out["activation"], "direct")
        self.assertEqual(out["window_id"], "win32:101")
        win.activate.assert_called_once_with()

    async def test_windows_exact_id_reused_hwnd_with_changed_process_never_activates(self):
        win = mock.Mock(title="Target", isMinimized=True, _hWnd=101)
        gw = mock.Mock(getAllWindows=mock.Mock(return_value=[win]))
        mgr = WindowManager(WindowConfig(backend="pygetwindow"))
        with mock.patch.object(dsh_window.sys, "platform", "win32"), \
             mock.patch.dict(sys.modules, {"pygetwindow": gw}), \
             mock.patch.object(dsh_window, "_window_pid_win32", side_effect=[111, 222]), \
             mock.patch.object(dsh_window, "_process_identity_win32", side_effect=lambda pid: {
                 111: ("app.exe", r"C:\App\app.exe", 123456, 41),
                 222: ("other.exe", r"C:\Other\other.exe", 654321, 41),
             }[pid]):
            await mgr.list_windows()
            out = await safe_call(mgr.switch_by_id)("win32:101")
        self.assertEqual(out["status"], "failure")
        self.assertEqual(out["error"]["kind"], "invalid_state")
        self.assertEqual(out["error"].get("delivery"), "not_sent")
        win.restore.assert_not_called()
        win.activate.assert_not_called()

    async def test_windows_exact_id_process_creation_time_change_never_activates(self):
        win = mock.Mock(title="Target", isMinimized=True, _hWnd=101)
        gw = mock.Mock(getAllWindows=mock.Mock(return_value=[win]))
        mgr = WindowManager(WindowConfig(backend="pygetwindow"))
        with mock.patch.object(dsh_window.sys, "platform", "win32"), \
             mock.patch.dict(sys.modules, {"pygetwindow": gw}), \
             mock.patch.object(dsh_window, "_window_pid_win32", return_value=111), \
             mock.patch.object(dsh_window, "_process_identity_win32", side_effect=[
                 ("app.exe", r"C:\App\app.exe", born, 41) for born in (123456, 999999)]):
            await mgr.list_windows()
            out = await safe_call(mgr.switch_by_id)("win32:101")
        self.assertEqual(out["status"], "failure")
        self.assertEqual(out["error"]["kind"], "invalid_state")
        self.assertEqual(out["error"].get("delivery"), "not_sent")
        win.restore.assert_not_called()
        win.activate.assert_not_called()

    async def test_windows_exact_id_closed_after_inventory_never_activates(self):
        win = mock.Mock(title="Target", isMinimized=False, _hWnd=101)
        gw = mock.Mock(getAllWindows=mock.Mock(side_effect=[[win], []]))
        mgr = WindowManager(WindowConfig(backend="pygetwindow"))
        with mock.patch.object(dsh_window.sys, "platform", "win32"), \
             mock.patch.dict(sys.modules, {"pygetwindow": gw}), \
             mock.patch.object(dsh_window, "_window_pid_win32", return_value=111), \
             mock.patch.object(dsh_window, "_process_identity_win32", return_value=("app.exe", r"C:\App\app.exe", 123456, 41)):
            await mgr.list_windows()
            out = await safe_call(mgr.switch_by_id)("win32:101")
        self.assertEqual(out["status"], "failure")
        self.assertEqual(out["error"]["kind"], "element_not_found")
        self.assertEqual(out["error"].get("delivery"), "not_sent")
        win.restore.assert_not_called()
        win.activate.assert_not_called()

    async def test_windows_active_window_observation_authorizes_exact_switch(self):
        win = mock.Mock(title="Target", isMinimized=False, _hWnd=101)
        gw = mock.Mock(
            getActiveWindow=mock.Mock(return_value=win),
            getAllWindows=mock.Mock(return_value=[win]),
        )
        mgr = WindowManager(WindowConfig(backend="pygetwindow"))
        with mock.patch.object(dsh_window.sys, "platform", "win32"), \
             mock.patch.dict(sys.modules, {"pygetwindow": gw}), \
             mock.patch.object(dsh_window, "_window_pid_win32", return_value=111), \
             mock.patch.object(dsh_window, "_process_identity_win32", return_value=("app.exe", r"C:\App\app.exe", 123456, 41)):
            observed = await mgr.active_window()
            with mock.patch.object(dsh_window, "_foreground_hwnd_win32", return_value=101):
                out = await mgr.switch_by_id("win32:101")
        self.assertEqual(observed["window_id"], "win32:101")
        self.assertEqual(out["window_id"], "win32:101")
        win.activate.assert_called_once_with()

    async def test_windows_exact_id_selects_only_matching_hwnd(self):
        wins = [
            mock.Mock(title="Projects", isMinimized=False, _hWnd=101),
            mock.Mock(title="Projects", isMinimized=True, _hWnd=202),
        ]
        gw = mock.Mock(getAllWindows=mock.Mock(return_value=wins))
        mgr = WindowManager(WindowConfig(backend="pygetwindow"))
        with mock.patch.object(dsh_window.sys, "platform", "win32"), \
             mock.patch.dict(sys.modules, {"pygetwindow": gw}):
            await mgr.list_windows()
            with mock.patch.object(dsh_window, "_foreground_hwnd_win32", return_value=202):
                out = await mgr.switch_by_id("win32:202")
        self.assertEqual(out, {
            "method": "native", "matched": "Projects", "keyword": "win32:202", "window_id": "win32:202",
            "activation": "direct",
        })
        wins[0].restore.assert_not_called()
        wins[0].activate.assert_not_called()
        wins[1].restore.assert_called_once_with()
        wins[1].activate.assert_called_once_with()

    async def test_windows_exact_id_stale_or_invalid_never_activates(self):
        win = mock.Mock(title="Target", isMinimized=False, _hWnd=101)
        gw = mock.Mock(getAllWindows=mock.Mock(return_value=[win]))
        cases = (
            ("win32:0", "invalid_args"), ("win32:-1", "invalid_args"),
            ("win32:abc", "invalid_args"), ("101", "invalid_args"),
            ("win32:999", "invalid_state"),
        )
        for window_id, kind in cases:
            with self.subTest(window_id=window_id):
                win.reset_mock()
                gw.getAllWindows.reset_mock()
                with mock.patch.object(dsh_window.sys, "platform", "win32"), \
                     mock.patch.dict(sys.modules, {"pygetwindow": gw}):
                    out = await safe_call(WindowManager(WindowConfig(backend="pygetwindow")).switch_by_id)(window_id)
                self.assertEqual(out["status"], "failure")
                self.assertEqual(out["error"]["kind"], kind)
                self.assertEqual(out["error"].get("delivery"), "not_sent")
                win.restore.assert_not_called()
                win.activate.assert_not_called()
                if kind in ("invalid_args", "invalid_state"):
                    gw.getAllWindows.assert_not_called()

    async def test_windows_exact_id_title_change_before_activation_never_mutates(self):
        win = mock.Mock(isMinimized=True, _hWnd=101)
        type(win).title = mock.PropertyMock(side_effect=["Target", "Target", "Other"])
        gw = mock.Mock(getAllWindows=mock.Mock(return_value=[win]))
        mgr = WindowManager(WindowConfig(backend="pygetwindow"))
        with mock.patch.object(dsh_window.sys, "platform", "win32"), \
             mock.patch.dict(sys.modules, {"pygetwindow": gw}):
            await mgr.list_windows()
            out = await safe_call(mgr.switch_by_id)("win32:101")
        self.assertEqual(out["status"], "failure")
        self.assertEqual(out["error"]["kind"], "invalid_state")
        self.assertEqual(out["error"].get("delivery"), "not_sent")
        win.restore.assert_not_called()
        win.activate.assert_not_called()

    def test_activation_rechecks_after_short_handoff_and_never_redispatches_on_expiry(self):
        window = mock.Mock(_hWnd=101)
        window.activate.side_effect = RuntimeError("foreground denied")
        retry = mock.Mock()
        with mock.patch.object(dsh_window, "_wait_for_foreground_hwnd", return_value=False) as wait, \
             mock.patch.object(dsh_window, "_foreground_hwnd_win32", return_value=202), \
             mock.patch.object(dsh_window, "begin_dispatch", side_effect=TimeoutError()), \
             mock.patch.object(dsh_window, "_set_foreground_window_win32") as fallback:
            with self.assertRaises(TimeoutError):
                dsh_window._activate_window_win32(window, retry)
            retry.assert_called_once()
            self.assertLessEqual(wait.call_args.args[1], 0.05)
            fallback.assert_not_called()

    async def test_activation_fallback_rejects_pid_reuse_after_first_attempt(self):
        win = mock.Mock(title="Target", isMinimized=False, _hWnd=101)
        win.activate.side_effect = RuntimeError("foreground denied")
        gw = mock.Mock(getAllWindows=mock.Mock(return_value=[win]))
        mgr = WindowManager(WindowConfig(backend="pygetwindow"))
        with mock.patch.object(dsh_window.sys, "platform", "win32"), \
             mock.patch.object(dsh_window, "_focus_origin_win32", return_value=None), \
             mock.patch.dict(sys.modules, {"pygetwindow": gw}), \
             mock.patch.object(dsh_window, "_window_pid_win32", return_value=42), \
             mock.patch.object(dsh_window, "_process_identity_win32",
                               side_effect=[("app.exe", "app.exe", t, 1) for t in (1, 1, 2)]), \
             mock.patch.object(dsh_window, "_wait_for_foreground_hwnd", return_value=False), \
             mock.patch.object(dsh_window, "_set_foreground_window_win32") as fallback:
            await mgr.list_windows()
            out = await safe_call(mgr.switch_by_id)("win32:101")
        self.assertEqual(out["error"]["kind"], "invalid_state")
        self.assertNotIn("delivery", out["error"])
        fallback.assert_not_called()

    async def test_windows_exact_id_activation_fallback_preserves_identity(self):
        win = mock.Mock(title="Target", isMinimized=False, _hWnd=101)
        win.activate.side_effect = RuntimeError("foreground denied")
        gw = mock.Mock(getAllWindows=mock.Mock(return_value=[win]))
        mgr = WindowManager(WindowConfig(backend="pygetwindow"))
        with mock.patch.object(dsh_window.sys, "platform", "win32"), \
             mock.patch.dict(sys.modules, {"pygetwindow": gw}), \
             mock.patch.object(dsh_window, "_wait_for_foreground_hwnd", side_effect=[False, True], create=True), \
             mock.patch.object(dsh_window, "_foreground_hwnd_win32", side_effect=[999, 999, 101]), \
             mock.patch.object(dsh_window, "_foreground_barrier_win32"), \
             mock.patch.object(dsh_window, "_set_foreground_window_win32", return_value=True) as fallback:
            await mgr.list_windows()
            out = await mgr.switch_by_id("win32:101")
        self.assertEqual(out["window_id"], "win32:101")
        fallback.assert_called_once_with(101)

    async def test_windows_exact_id_activation_error_zero_with_matching_foreground_is_success(self):
        win = mock.Mock(title="Target", isMinimized=False, _hWnd=101)
        win.activate.side_effect = RuntimeError("Error code from Windows: 0 - 操作成功完成。")
        gw = mock.Mock(getAllWindows=mock.Mock(return_value=[win]))
        mgr = WindowManager(WindowConfig(backend="pygetwindow"))
        with mock.patch.object(dsh_window.sys, "platform", "win32"), \
             mock.patch.dict(sys.modules, {"pygetwindow": gw}), \
             mock.patch.object(dsh_window, "_foreground_hwnd_win32", return_value=101, create=True), \
             mock.patch.object(dsh_window, "_set_foreground_window_win32", return_value=False) as fallback:
            await mgr.list_windows()
            out = await mgr.switch_by_id("win32:101")
        self.assertEqual(out["window_id"], "win32:101")
        fallback.assert_not_called()

    async def test_windows_exact_id_activation_error_zero_waits_for_delayed_foreground(self):
        win = mock.Mock(title="Target", isMinimized=False, _hWnd=101)
        win.activate.side_effect = RuntimeError("Error code from Windows: 0 - 操作成功完成。")
        gw = mock.Mock(getAllWindows=mock.Mock(return_value=[win]))
        mgr = WindowManager(WindowConfig(backend="pygetwindow"))
        with mock.patch.object(dsh_window.sys, "platform", "win32"), \
             mock.patch.dict(sys.modules, {"pygetwindow": gw}), \
             mock.patch.object(dsh_window, "_foreground_hwnd_win32", side_effect=[999, 999, 101, 101], create=True), \
             mock.patch.object(dsh_window, "_set_foreground_window_win32", return_value=False) as fallback:
            await mgr.list_windows()
            out = await mgr.switch_by_id("win32:101")
        self.assertEqual(out["window_id"], "win32:101")
        fallback.assert_not_called()

    async def test_windows_exact_id_activation_fallback_failure_keeps_unknown_delivery(self):
        win = mock.Mock(title="Target", isMinimized=False, _hWnd=101)
        original = RuntimeError("foreground denied")
        win.activate.side_effect = original
        gw = mock.Mock(getAllWindows=mock.Mock(return_value=[win]))
        mgr = WindowManager(WindowConfig(backend="pygetwindow"))
        with mock.patch.object(dsh_window.sys, "platform", "win32"), \
             mock.patch.dict(sys.modules, {"pygetwindow": gw}), \
             mock.patch.object(dsh_window, "_wait_for_foreground_hwnd", return_value=False, create=True), \
             mock.patch.object(dsh_window, "_foreground_hwnd_win32", return_value=999), \
             mock.patch.object(dsh_window, "_foreground_barrier_win32"), \
             mock.patch.object(dsh_window, "_set_foreground_window_win32", return_value=False):
            await mgr.list_windows()
            out = await safe_call(mgr.switch_by_id)("win32:101")
        self.assertEqual(out["status"], "failure")
        self.assertEqual(out["error"]["kind"], "window_unavailable")
        self.assertIn("foreground-request-refused", out["error"]["detail"])
        self.assertNotIn("delivery", out["error"])
        win.activate.assert_called_once_with()

    def test_exact_accepted_activation_requires_foreground_and_never_replays(self):
        win = mock.Mock(_hWnd=101)
        with mock.patch.object(dsh_window, "_foreground_hwnd_win32", return_value=999), \
             mock.patch.object(dsh_window, "_foreground_barrier_win32") as barrier, \
             mock.patch.object(dsh_window, "_wait_for_foreground_hwnd", return_value=False), \
             mock.patch.object(dsh_window, "_set_foreground_window_win32") as fallback:
            with self.assertRaisesRegex(dsh_window.PhysicalError, "foreground-handoff-unconfirmed"):
                dsh_window._activate_window_win32(win, lambda: None, exact=True)
        win.activate.assert_called_once_with()
        barrier.assert_called_once_with(101)
        fallback.assert_not_called()

    def test_exact_delayed_false_return_allows_readback_beyond_old_200ms_without_replay(self):
        win = mock.Mock(_hWnd=101)
        win.activate.side_effect = RuntimeError("request refused")
        clock = [0.0]
        with mock.patch.object(dsh_window.time, "monotonic", side_effect=lambda: clock[0]), \
             mock.patch.object(dsh_window.time, "sleep", side_effect=lambda dt: clock.__setitem__(0, clock[0] + dt)), \
             mock.patch.object(dsh_window, "_foreground_hwnd_win32", side_effect=lambda: 101 if clock[0] >= .31 else 999), \
             mock.patch.object(dsh_window, "_foreground_barrier_win32"), \
             mock.patch.object(dsh_window, "_set_foreground_window_win32", return_value=False) as fallback:
            activation = dsh_window._activate_window_win32(win, lambda: None, exact=True)
        self.assertEqual(activation, "late-fallback")
        self.assertLess(clock[0], .35)
        win.activate.assert_called_once_with()
        fallback.assert_called_once_with(101)

    def test_reacquisition_is_bounded_and_requires_same_idle_origin(self):
        origin = (999, 77, 123456, 88)
        for name, last, accepted, reached, expected, calls in [
            ("refused then confirmed", origin, False, True, "reacquired", 2),
            ("twice refused", origin, False, False, "foreground-reacquire-unconfirmed", 2),
            ("new input", (999, 77, 123456, 89), False, False, "foreground-origin-changed-input", 1),
            ("new source", (888, 77, 123456, 88), False, False, "foreground-origin-changed-window", 1),
            ("pid reused", (999, 77, 123457, 88), False, False, "foreground-origin-changed-owner", 1),
            ("owner missing", None, False, False, "foreground-origin-changed-unavailable", 1),
            ("ambiguous result", origin, None, False, "foreground-fallback-unconfirmed", 1),
            ("accepted", origin, True, False, "foreground-fallback-unconfirmed", 1),
        ]:
            win = mock.Mock(_hWnd=101)
            win.activate.side_effect = RuntimeError("foreground denied")
            with self.subTest(name=name), \
                 mock.patch.object(dsh_window, "_focus_origin_win32", side_effect=[origin, origin, last]), \
                 mock.patch.object(dsh_window, "_foreground_hwnd_win32", return_value=999), \
                 mock.patch.object(dsh_window, "_foreground_barrier_win32"), \
                 mock.patch.object(dsh_window, "_wait_for_foreground_hwnd", side_effect=[False, False, reached]), \
                 mock.patch.object(dsh_window, "_set_foreground_window_win32", side_effect=[accepted, reached]) as request:
                if reached:
                    self.assertEqual(dsh_window._activate_window_win32(
                        win, lambda: None, exact=True, bound_owner=True), expected)
                else:
                    with self.assertRaisesRegex(dsh_window.PhysicalError, expected):
                        dsh_window._activate_window_win32(win, lambda: None, exact=True, bound_owner=True)
                self.assertEqual(request.call_args_list, [mock.call(101)] * calls)
                win.activate.assert_called_once_with()

    def test_initial_origin_change_prevents_even_the_first_fallback(self):
        win = mock.Mock(_hWnd=101)
        win.activate.side_effect = RuntimeError("foreground denied")
        with mock.patch.object(dsh_window, "_focus_origin_win32", side_effect=[(999, 77, 1, 88), (999, 77, 1, 89)]), \
             mock.patch.object(dsh_window, "_foreground_hwnd_win32", return_value=999), \
             mock.patch.object(dsh_window, "_foreground_barrier_win32"), \
             mock.patch.object(dsh_window, "_wait_for_foreground_hwnd", return_value=False), \
             mock.patch.object(dsh_window, "_set_foreground_window_win32") as request:
            with self.assertRaisesRegex(dsh_window.PhysicalError, "foreground-origin-changed-input"):
                dsh_window._activate_window_win32(win, lambda: None, exact=True, bound_owner=True)
            request.assert_not_called()

    async def test_exact_owner_reuse_after_accepted_activation_fails_closed(self):
        win = mock.Mock(title="Target", isMinimized=False, _hWnd=101)
        gw = mock.Mock(getAllWindows=mock.Mock(return_value=[win]))
        mgr = WindowManager(WindowConfig(backend="pygetwindow"))
        with mock.patch.object(dsh_window.sys, "platform", "win32"), \
             mock.patch.object(dsh_window, "_focus_origin_win32", return_value=None), \
             mock.patch.dict(sys.modules, {"pygetwindow": gw}), \
             mock.patch.object(dsh_window, "_window_pid_win32", return_value=42), \
             mock.patch.object(dsh_window, "_process_identity_win32",
                               side_effect=[("app.exe", "app.exe", t, 1) for t in (1, 1, 2)]), \
             mock.patch.object(dsh_window, "_foreground_hwnd_win32", return_value=101):
            await mgr.list_windows()
            out = await safe_call(mgr.switch_by_id)("win32:101")
        self.assertEqual(out["status"], "failure")
        self.assertEqual(out["error"]["kind"], "invalid_state")
        self.assertNotIn("delivery", out["error"])

    async def test_linux_exact_id_switch_uses_native_id_without_title_fallback(self):
        for use_wmctrl in (True, False):
            with self.subTest(use_wmctrl=use_wmctrl):
                inventory = [(0, b"202\n", b""), (0, b"Projects\n", b""), (0, b"111\n", b"")]
                commands = [(0, b"Projects\n", b""), (0, b"111\n", b""), (0, b"", b"")]
                mgr = WindowManager(WindowConfig(backend="wmctrl"))
                with mock.patch.object(dsh_window.sys, "platform", "linux"), \
                     mock.patch.object(dsh_window.shutil, "which", side_effect=lambda name: None if name == "wmctrl" and not use_wmctrl else "fake-native"), \
                     mock.patch.object(dsh_window, "_run_window_read", new=mock.AsyncMock(side_effect=inventory)), \
                     mock.patch.object(dsh_window, "_linux_process_identity", return_value=("app", "/usr/bin/app")), \
                     mock.patch.object(dsh_window, "_run_window_command", new=mock.AsyncMock(side_effect=commands)) as run:
                    await mgr.list_windows()
                    out = await mgr.switch_by_id("x11:202")
                self.assertEqual(out, {
                    "method": "native", "matched": "Projects", "keyword": "x11:202", "window_id": "x11:202",
                })
                activation = ("wmctrl", "-i", "-a", "202") if use_wmctrl else ("xdotool", "windowactivate", "202")
                self.assertEqual([call.args for call in run.await_args_list], [
                    ("xdotool", "getwindowname", "202"),
                    ("xdotool", "getwindowpid", "202"),
                    activation,
                ])

    async def test_linux_exact_id_stale_or_invalid_never_activates(self):
        cases = (("x11:0", "invalid_args"), ("x11:-1", "invalid_args"),
                 ("x11:abc", "invalid_args"), ("202", "invalid_args"),
                 ("x11:999", "invalid_state"))
        for window_id, kind in cases:
            with self.subTest(window_id=window_id):
                with mock.patch.object(dsh_window.sys, "platform", "linux"), \
                     mock.patch.object(dsh_window.shutil, "which", return_value="fake-native"), \
                     mock.patch.object(dsh_window, "_run_window_command", new=mock.AsyncMock(return_value=(1, b"", b"gone"))) as run:
                    out = await safe_call(WindowManager(WindowConfig(backend="wmctrl")).switch_by_id)(window_id)
                self.assertEqual(out["status"], "failure")
                self.assertEqual(out["error"]["kind"], kind)
                self.assertEqual(out["error"].get("delivery"), "not_sent")
                self.assertEqual(run.await_count, 0 if kind in ("invalid_args", "invalid_state") else 1)

    async def test_linux_observed_identity_process_change_never_activates(self):
        inventory = [(0, b"202\n", b""), (0, b"Projects\n", b""), (0, b"111\n", b"")]
        commands = [(0, b"Projects\n", b""), (0, b"222\n", b"")]
        mgr = WindowManager(WindowConfig(backend="wmctrl"))
        with mock.patch.object(dsh_window.sys, "platform", "linux"), \
             mock.patch.object(dsh_window.shutil, "which", return_value="fake-native"), \
             mock.patch.object(dsh_window, "_run_window_read", new=mock.AsyncMock(side_effect=inventory)), \
             mock.patch.object(dsh_window, "_linux_process_identity", side_effect=lambda pid: {
                 111: ("app", "/usr/bin/app"),
                 222: ("other", "/usr/bin/other"),
             }[pid]), \
             mock.patch.object(dsh_window, "_run_window_command", new=mock.AsyncMock(side_effect=commands)) as run:
            await mgr.list_windows()
            out = await safe_call(mgr.switch_by_id)("x11:202")
        self.assertEqual(out["status"], "failure")
        self.assertEqual(out["error"]["kind"], "invalid_state")
        self.assertEqual(out["error"].get("delivery"), "not_sent")
        self.assertEqual([call.args for call in run.await_args_list], [
            ("xdotool", "getwindowname", "202"),
            ("xdotool", "getwindowpid", "202"),
        ])

    async def test_linux_observed_identity_vanished_never_activates(self):
        inventory = [(0, b"999\n", b""), (0, b"Gone\n", b""), (1, b"", b"no pid")]
        mgr = WindowManager(WindowConfig(backend="wmctrl"))
        with mock.patch.object(dsh_window.sys, "platform", "linux"), \
             mock.patch.object(dsh_window.shutil, "which", return_value="fake-native"), \
             mock.patch.object(dsh_window, "_run_window_read", new=mock.AsyncMock(side_effect=inventory)), \
             mock.patch.object(dsh_window, "_run_window_command", new=mock.AsyncMock(return_value=(1, b"", b"gone"))) as run:
            await mgr.list_windows()
            out = await safe_call(mgr.switch_by_id)("x11:999")
        self.assertEqual(out["status"], "failure")
        self.assertEqual(out["error"]["kind"], "element_not_found")
        self.assertEqual(out["error"].get("delivery"), "not_sent")
        self.assertEqual(run.await_count, 1)

    async def test_linux_active_window_preserves_stable_id_and_blank_title(self):
        for title_bytes, expected_title in ((b"Projects\n", "Projects"), (b"\n", None)):
            with self.subTest(title=expected_title):
                reads = [(0, b"101\n", b""), (0, title_bytes, b""), (0, b"111\n", b"")]
                with mock.patch.object(dsh_window.sys, "platform", "linux"), \
                     mock.patch.object(dsh_window.shutil, "which", return_value="fake-native"), \
                     mock.patch.object(dsh_window, "_run_window_read", new=mock.AsyncMock(side_effect=reads)) as read, \
                     mock.patch.object(dsh_window, "_linux_process_identity", return_value=("app", "/usr/bin/app")):
                    out = await WindowManager(WindowConfig(backend="wmctrl")).active_window()
                self.assertEqual(out, {
                    "method": "native", "title": expected_title, "window_id": "x11:101",
                    "process_name": "app", "process_path": "/usr/bin/app",
                })
                self.assertEqual([call.args for call in read.await_args_list], [
                    ("xdotool", "getactivewindow"),
                    ("xdotool", "getwindowname", "101"),
                    ("xdotool", "getwindowpid", "101"),
                ])

    async def test_darwin_exact_id_switch_counts_matches_before_mutation(self):
        inventory = _length_prefixed([(
            "202", "Projects", "111", "Editor", "/Applications/Editor.app",
        )]) + b"\n"
        receipt = _length_prefixed([(
            "selected", "202", "Projects", "111", "Editor", "/Applications/Editor.app",
        )]) + b"\n"
        mgr = WindowManager(WindowConfig(backend="osascript"))
        with mock.patch.object(dsh_window.sys, "platform", "darwin"), \
             mock.patch.object(dsh_window.shutil, "which", return_value="fake-osascript"), \
             mock.patch.object(dsh_window, "_run_window_read", new=mock.AsyncMock(return_value=(0, inventory, b""))), \
             mock.patch.object(dsh_window, "_run_window_command", new=mock.AsyncMock(return_value=(0, receipt, b""))) as run:
            await mgr.list_windows()
            out = await mgr.switch_by_id("macos:202")
        self.assertEqual(out, {
            "method": "native", "matched": "Projects", "keyword": "macos:202", "window_id": "macos:202",
        })
        script = run.await_args.args[2]
        self.assertIn("set targetId to 202", script)
        self.assertLess(script.index('if (count of matchingWindows) is 0'), script.index('perform action "AXRaise"'))
        self.assertLess(script.index('if (count of matchingWindows) > 1'), script.index('perform action "AXRaise"'))
        self.assertLess(script.index('return "identity-mismatch"'), script.index('perform action "AXRaise"'))

    async def test_darwin_exact_id_stale_ambiguous_or_invalid_never_falls_back(self):
        cases = (
            ("macos:0", "invalid_args", None, b""),
            ("macos:abc", "invalid_args", None, b""),
            ("202", "invalid_args", None, b""),
            ("macos:999", "element_not_found", ("999", "Gone", "111", "Editor", "/Applications/Editor.app"), b"no-match\n"),
            ("macos:202", "invalid_state", ("202", "Projects", "111", "Editor", "/Applications/Editor.app"), b"ambiguous\n"),
            ("macos:202", "invalid_state", ("202", "Projects", "111", "Editor", "/Applications/Editor.app"), b"identity-mismatch\n"),
        )
        for window_id, kind, observed, receipt in cases:
            with self.subTest(window_id=window_id, kind=kind, receipt=receipt):
                inventory = _length_prefixed([observed]) + b"\n" if observed else b""
                mgr = WindowManager(WindowConfig(backend="osascript"))
                with mock.patch.object(dsh_window.sys, "platform", "darwin"), \
                     mock.patch.object(dsh_window.shutil, "which", return_value="fake-osascript"), \
                     mock.patch.object(dsh_window, "_run_window_read", new=mock.AsyncMock(return_value=(0, inventory, b""))), \
                     mock.patch.object(dsh_window, "_run_window_command", new=mock.AsyncMock(return_value=(0, receipt, b""))) as run:
                    if observed:
                        await mgr.list_windows()
                    out = await safe_call(mgr.switch_by_id)(window_id)
                self.assertEqual(out["status"], "failure")
                self.assertEqual(out["error"]["kind"], kind)
                self.assertEqual(out["error"].get("delivery"), "not_sent")
                self.assertEqual(run.await_count, 0 if kind == "invalid_args" else 1)

    async def test_darwin_active_window_blank_title_keeps_stable_id(self):
        receipt = _length_prefixed([("101", "   ", "111", "Editor", "")]) + b"\n"
        with mock.patch.object(dsh_window.sys, "platform", "darwin"), \
             mock.patch.object(dsh_window.shutil, "which", return_value="fake-osascript"), \
             mock.patch.object(dsh_window, "_run_window_read", new=mock.AsyncMock(return_value=(0, receipt, b""))):
            out = await WindowManager(WindowConfig(backend="osascript")).active_window()
        self.assertEqual(out, {
            "method": "native", "title": None, "window_id": "macos:101", "process_name": "Editor",
        })

    async def test_http_exact_window_switch_route_uses_id_not_title(self):
        mgr = mock.Mock()
        mgr.switch_by_id = mock.AsyncMock(return_value={
            "method": "native", "matched": "Projects", "keyword": "win32:202", "window_id": "win32:202",
        })
        app = FastAPI()
        app.include_router(routes.router)
        with mock.patch.dict(routes._controllers, {"window": mgr}, clear=True):
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
                response = await client.post("/v1/switch_window_by_id", json={"window_id": "win32:202"})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["data"]["window_id"], "win32:202")
        mgr.switch_by_id.assert_awaited_once_with("win32:202")
        mgr.switch_by_title.assert_not_called()


if __name__ == "__main__":
    unittest.main()
