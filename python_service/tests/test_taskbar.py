# -*- coding: utf-8 -*-
"""R32（任务栏自动隐藏方差收口）：taskbar.classify_taskbar 纯分类器执法册。

CI 面（.github/workflows/ci.yml python_service/tests）—— 只测纯数学分类器
（零 win32 依赖，跨平台确定）；live Win32 契约（taskbar_state 双臂）由
test/r32.taskbarVariance.test.ts P2 经 spawnSync 真解释器执法（本机 venv wired）。

visible 律（taskbar.py 同注）：在屏高度 ≥ TASKBAR_VISIBLE_MIN_PX(4px)。
 - 唤出态：任务栏占底部 ≥40px ⇒ 可见
 - 隐藏态：全离屏（top ≥ screen_h）⇒ 不可见
 - peek 态：Windows 隐藏残余 1-2px ⇒ 不可见（4px 阈与两类真实态各隔一个量级）
"""
import unittest
from types import SimpleNamespace
from unittest.mock import patch

import dsh_physical.taskbar as taskbar_module
from dsh_physical.taskbar import TASKBAR_VISIBLE_MIN_PX, classify_taskbar

# 1600px 主屏（r31b 实录机）；唤出任务栏高 52px。
REVEALED = (0, 1548, 2560, 1600)   # top=1548 ⇒ 在屏 52px
HIDDEN = (0, 1600, 2560, 1660)     # top=1600 ⇒ 在屏 0px（隐藏常态）
PEEK = (0, 1598, 2560, 1658)       # top=1598 ⇒ 在屏 2px（< 4px 阈）


class ClassifyTaskbarTests(unittest.TestCase):
    def test_threshold_value(self):
        """阈律在册：4px（peek < 阈 ≤ 任何真实唤出）。"""
        self.assertEqual(TASKBAR_VISIBLE_MIN_PX, 4)

    def test_revealed_is_visible(self):
        r = classify_taskbar(True, REVEALED, 2560, 1600)
        self.assertIs(r["auto_hide"], True)
        self.assertIs(r["visible"], True)

    def test_hidden_full_offscreen_is_not_visible(self):
        r = classify_taskbar(True, HIDDEN, 2560, 1600)
        self.assertIs(r["visible"], False)

    def test_hidden_peek_below_threshold_is_not_visible(self):
        r = classify_taskbar(True, PEEK, 2560, 1600)
        self.assertIs(r["visible"], False)

    def test_none_rect_is_not_visible(self):
        """窗口缺席（explorer 不在）⇒ 不在屏 —— 屏上确无任务栏的诚实答。"""
        r = classify_taskbar(True, None, 2560, 1600)
        self.assertIs(r["auto_hide"], True)
        self.assertIs(r["visible"], False)

    def test_always_on_taskbar(self):
        """未启用 auto-hide ⇒ auto_hide=False（常置任务栏非病态，TS 侧零披露）。"""
        r = classify_taskbar(False, REVEALED, 2560, 1600)
        self.assertIs(r["auto_hide"], False)
        self.assertIs(r["visible"], True)

    def test_autohide_flag_passes_through_when_hidden(self):
        """旗直传：隐藏但未启用 auto-hide（用户手动移出？）⇒ 两事实各自如实。"""
        r = classify_taskbar(False, HIDDEN, 2560, 1600)
        self.assertIs(r["auto_hide"], False)
        self.assertIs(r["visible"], False)

    def test_key_set_exactly_two_booleans(self):
        """键集律：恰 {auto_hide, visible}（PII 律零窗口文本）。"""
        for rect in (REVEALED, HIDDEN, PEEK, None):
            r = classify_taskbar(True, rect, 2560, 1600)
            self.assertEqual(set(r.keys()), {"auto_hide", "visible"})

    def test_threshold_boundary(self):
        """边界：恰 4px 在屏 ⇒ 可见；3px ⇒ 不可见（阈即判据，非 >）。"""
        at4 = classify_taskbar(True, (0, 1600 - 4, 2560, 1600), 2560, 1600)
        at3 = classify_taskbar(True, (0, 1600 - 3, 2560, 1600), 2560, 1600)
        self.assertIs(at4["visible"], True)
        self.assertIs(at3["visible"], False)

    def test_zero_width_rect_not_visible(self):
        """退化零宽矩形 ⇒ 不可见（高度纵使达标，无横向存在）。"""
        r = classify_taskbar(True, (100, 1548, 100, 1600), 2560, 1600)
        self.assertIs(r["visible"], False)

    def test_taskbar_state_locks_dpi_before_geometry_queries(self):
        """独立调用也先锁 DPI，再读窗口矩形/屏幕尺寸（跨平台假件）。"""
        calls = []

        def dpi():
            calls.append("dpi")
            return "per-monitor-v2"

        class FakeUser32:
            def FindWindowW(self, _class, _name):
                calls.append(("find", _class, _name))
                return 1

            def GetWindowRect(self, _hwnd, rect):
                calls.append("rect")
                rect.left, rect.top, rect.right, rect.bottom = 0, 1548, 2560, 1600
                return 1

            def GetSystemMetrics(self, index):
                calls.append(f"metrics{index}")
                return 2560 if index == 0 else 1600

        class FakeShell32:
            def SHAppBarMessage(self, _message, _data):
                calls.append("shell")
                return 1

        fake_windll = SimpleNamespace(user32=FakeUser32(), shell32=FakeShell32())
        with (
            patch.object(taskbar_module, "ensure_process_dpi_awareness", side_effect=dpi),
            patch.object(taskbar_module.ctypes, "windll", fake_windll, create=True),
            patch.object(taskbar_module.ctypes, "byref", side_effect=lambda value: value),
        ):
            result = taskbar_module.taskbar_state()

        self.assertEqual(result, {"available": True, "auto_hide": True, "visible": True})
        self.assertEqual(calls[0], "dpi", "DPI 感知必须早于任何 Win32 几何查询")
        find_call = ("find", "Shell_TrayWnd", None)
        self.assertIn(find_call, calls, "FindWindowW 第一个参数必须是窗口类名")
        self.assertGreater(calls.index(find_call), calls.index("dpi"), "窗口查询必须晚于 DPI 锁定")
        self.assertIn("metrics0", calls)
        self.assertIn("metrics1", calls)


if __name__ == "__main__":
    unittest.main()
