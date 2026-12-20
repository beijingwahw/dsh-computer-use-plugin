"""Window geometry/surface mapping tests; no real display is required."""
from __future__ import annotations

import asyncio
import sys
import unittest
from pathlib import Path
from unittest import mock

_SVC_ROOT = str(Path(__file__).resolve().parents[1])
if _SVC_ROOT not in sys.path:
    sys.path.insert(0, _SVC_ROOT)

from dsh_physical import screen as dsh_screen  # noqa: E402
from dsh_physical import window as dsh_window  # noqa: E402
from dsh_physical.config import WindowConfig  # noqa: E402
from dsh_physical.window import WindowManager  # noqa: E402


class WindowSurfaceMappingTests(unittest.TestCase):
    def test_public_display_enumeration_strips_handles_without_reordering(self):
        detailed = [
            {"hmonitor": 11, "name": "Monitor@0,0", "x": 0, "y": 0, "width": 1920, "height": 1080, "primary": True},
            {"hmonitor": 22, "name": "Monitor@-1280,0", "x": -1280, "y": 0, "width": 1280, "height": 720, "primary": False},
        ]
        with mock.patch.object(dsh_screen, "_enum_monitors_win32_detailed", return_value=detailed):
            self.assertEqual(dsh_screen._enum_monitors_win32(), [
                {"name": "Monitor@0,0", "x": 0, "y": 0, "width": 1920, "height": 1080, "primary": True},
                {"name": "Monitor@-1280,0", "x": -1280, "y": 0, "width": 1280, "height": 720, "primary": False},
            ])

    def test_window_geometry_maps_exact_monitor_handle_to_surface_index(self):
        rect = {"x": -1200, "y": 100, "width": 800, "height": 600}
        monitors = [
            {"hmonitor": 11, "name": "A", "x": 0, "y": 0, "width": 1920, "height": 1080, "primary": True},
            {"hmonitor": 22, "name": "B", "x": -1280, "y": 0, "width": 1280, "height": 720, "primary": False},
        ]
        with mock.patch.object(dsh_screen, "_window_rect_win32", return_value=rect), \
                mock.patch.object(dsh_screen, "_window_monitor_win32", return_value=22), \
                mock.patch.object(dsh_screen, "_enum_monitors_win32_detailed", return_value=monitors):
            self.assertEqual(dsh_screen.window_geometry_win32(123), {"rect": rect, "surface": "host:1"})

    def test_window_geometry_never_guesses_from_rect_overlap(self):
        rect = {"x": -1200, "y": 100, "width": 800, "height": 600}
        monitors = [{"hmonitor": 11, "name": "A", "x": -1280, "y": 0, "width": 1280, "height": 720, "primary": True}]
        with mock.patch.object(dsh_screen, "_window_rect_win32", return_value=rect), \
                mock.patch.object(dsh_screen, "_window_monitor_win32", return_value=99), \
                mock.patch.object(dsh_screen, "_enum_monitors_win32_detailed", return_value=monitors):
            self.assertIsNone(dsh_screen.window_geometry_win32(123))

    def test_window_geometry_omits_partial_or_failed_reads(self):
        for rect, monitor in ((None, 11), ({"x": 0, "y": 0, "width": 10, "height": 10}, None)):
            with self.subTest(rect=rect, monitor=monitor), \
                    mock.patch.object(dsh_screen, "_window_rect_win32", return_value=rect), \
                    mock.patch.object(dsh_screen, "_window_monitor_win32", return_value=monitor):
                self.assertIsNone(dsh_screen.window_geometry_win32(123))


class WindowProcessIdentityTests(unittest.TestCase):
    def test_one_handle_binds_path_time_and_parent_and_is_always_closed(self):
        kernel = mock.Mock()
        kernel.OpenProcess.return_value = 123

        def path(handle, flags, buffer, size):
            self.assertEqual(handle, 123)
            buffer.value = "app.exe"
            return 1

        def times(handle, created, exited, *unused):
            self.assertEqual(handle, 123)
            created._obj.dwHighDateTime, created._obj.dwLowDateTime = 0x01D90000, 97
            exited._obj.dwLowDateTime = int(stale)
            return 1

        kernel.QueryFullProcessImageNameW.side_effect = path
        kernel.GetProcessTimes.side_effect = times
        with mock.patch.object(sys, "platform", "win32"), \
                mock.patch.object(dsh_window, "_inventory_api_win32", return_value=(None, kernel)), \
                mock.patch.object(dsh_window, "_parent_from_handle", return_value=40) as parent:
            stale = False
            self.assertEqual(dsh_window._process_identity_win32(43),
                             ("app.exe", "app.exe", 0x01D9000000000061, 40))
            kernel.OpenProcess.assert_called_once_with(0x1000, False, 43)
            kernel.CloseHandle.assert_called_once_with(123)
            stale = True
            self.assertEqual(dsh_window._process_identity_win32(43), (None,) * 4)
            kernel.GetProcessTimes.side_effect = OSError()
            self.assertEqual(dsh_window._process_identity_win32(43), (None,) * 4)
            self.assertEqual(kernel.CloseHandle.call_count, 3)
            parent.assert_called_once_with(123, 43)

    def test_native_parent_must_be_complete_current_and_distinct(self):
        import ctypes

        class Info(ctypes.Structure):
            _fields_ = [("pid", ctypes.c_size_t), ("parent", ctypes.c_size_t)]

        def query(handle, kind, output, size, used):
            output._obj.pid, output._obj.parent = pid, parent
            used._obj.value = size - short
            return status

        with mock.patch.object(dsh_window, "_parent_query_win32", return_value=(query, Info)):
            for pid, parent, short, status, expected in (
                (21, 42, 0, 0, 42), (21, 21, 0, 0, None), (19, 42, 0, 0, None),
                (21, 42, 1, 0, None), (21, 42, 0, -1, None), (21, 0, 0, 0, None),
            ):
                self.assertEqual(dsh_window._parent_from_handle(9, 21), expected)
        with mock.patch.object(dsh_window, "_parent_query_win32", side_effect=AttributeError()):
            self.assertIsNone(dsh_window._parent_from_handle(9, 21))


class WindowInventorySurfaceTests(unittest.IsolatedAsyncioTestCase):
    async def test_one_topology_read_per_inventory_and_no_cross_inventory_retention(self):
        gw = mock.Mock(getAllWindows=mock.Mock(return_value=[mock.Mock(title="A", _hWnd=1), mock.Mock(title="B", _hWnd=2)]))
        host = WindowManager(WindowConfig(backend="pygetwindow"))
        with mock.patch.dict(sys.modules, {"pygetwindow": gw}), \
                mock.patch.object(dsh_window.sys, "platform", "win32"), \
                mock.patch.object(dsh_window, "_window_pid_win32", return_value=None), \
                mock.patch.object(dsh_screen, "_window_rect_win32", return_value={"x": 1}), \
                mock.patch.object(dsh_screen, "_window_monitor_win32", return_value=22), \
                mock.patch.object(dsh_screen, "_enum_monitors_win32_detailed",
                                  side_effect=[[{"hmonitor": 22}], [{"hmonitor": 11}], OSError()]) as enum:
            self.assertEqual([w["surface"] for w in (await host.list_windows())["windows"]], ["host:0", "host:0"])
            for _ in range(2):
                self.assertTrue(all("surface" not in w for w in (await host.list_windows())["windows"]))
            self.assertEqual(enum.call_count, 3)
    async def test_win32_inventory_includes_best_effort_geometry_and_surface(self):
        wins = [mock.Mock(title="Target", _hWnd=101)]
        fake_gw = mock.Mock(getAllWindows=mock.Mock(return_value=wins))
        geometry = {"rect": {"x": 10, "y": 20, "width": 800, "height": 600}, "surface": "host:0"}
        with mock.patch.dict(sys.modules, {"pygetwindow": fake_gw}), \
                mock.patch.object(dsh_window.sys, "platform", "win32"), \
                mock.patch.object(dsh_window, "_window_geometry_win32", return_value=geometry), \
                mock.patch.object(dsh_window, "_window_pid_win32", return_value=None):
            out = await WindowManager(WindowConfig(backend="pygetwindow")).list_windows()
        self.assertEqual(out["windows"], [{"window_id": "win32:101", "title": "Target", **geometry}])

    async def test_win32_inventory_omits_geometry_when_native_read_fails(self):
        wins = [mock.Mock(title="Target", _hWnd=101)]
        fake_gw = mock.Mock(getAllWindows=mock.Mock(return_value=wins))
        with mock.patch.dict(sys.modules, {"pygetwindow": fake_gw}), \
                mock.patch.object(dsh_window.sys, "platform", "win32"), \
                mock.patch.object(dsh_window, "_window_geometry_win32", return_value=None), \
                mock.patch.object(dsh_window, "_window_pid_win32", return_value=None):
            out = await WindowManager(WindowConfig(backend="pygetwindow")).list_windows()
        self.assertEqual(out["windows"], [{"window_id": "win32:101", "title": "Target"}])

    async def test_active_window_includes_surface_from_same_native_observation(self):
        geometry = {"rect": {"x": 0, "y": 0, "width": 1200, "height": 800}, "surface": "host:0"}
        mgr = WindowManager(WindowConfig(backend="pygetwindow"))
        with mock.patch.object(WindowManager, "_active_identity_win32", return_value={"title": "Target", "window_id": "win32:101"}), \
                mock.patch.object(dsh_window, "_window_geometry_win32", return_value=geometry), \
                mock.patch.object(dsh_window, "_window_pid_win32", return_value=None):
            out = await mgr.active_window()
        self.assertEqual(out, {"method": "native", "title": "Target", "window_id": "win32:101", **geometry})


if __name__ == "__main__":
    unittest.main()
