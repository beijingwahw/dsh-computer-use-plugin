"""ΑΩ-R37 离线单测：UIA L1 深度遍历核心（剪枝/预算/矩形过滤）+ role 映射 + 方言。

遍历核心 ``_walk_ui_tree`` 是纯函数（children 迭代器/字段描述器注入）——
本文件以可编程假树离线覆盖：深度/宽度/预算三护栏、零面积与全然屏外剪枝、
IsOffscreen 子树跳过、describe/children 失败韧性、quartz 诚实降级信封、
L1 输出方言（source/role/name≤20/state/score 缺席）。零 COM、零网络。

ΝΩ-50 增补：Linux AT-SPI（pyatspi）适配器离线单测 —— 假 pyatspi 模块
（sys.modules 注入）锁死 children/describe 装配 + 同律护栏（深度/预算/
宽度/矩形剪枝/STATE_SHOWING 子树跳过）+ role 名映射与 Windows 同词表。
真机 Linux 集成路径未验证（Windows 开发机无 AT-SPI 总线）—— 诚实注记，
不伪造覆盖（见 AtspiAdapterTests docstring）。
"""
import asyncio
import sys
import threading
import types
import unittest
from dataclasses import dataclass, field
from pathlib import Path
from unittest import mock

import numpy as np  # noqa: E402 —— ΝΩ-35 等值用例的确定性随机元素工厂

# ΑΩ-R32 先例：discover 以本目录为 top-level，注入 python_service/（dsh_physical 所在目录）
_SVC_ROOT = str(Path(__file__).resolve().parents[1])
if _SVC_ROOT not in sys.path:
    sys.path.insert(0, _SVC_ROOT)

from dsh_physical import ui_tree  # noqa: E402
from dsh_physical.ui_tree import (  # noqa: E402
    L1TreeBackend,
    _ATSPI_ROLE_NAME_ROLES,
    _UIA_CONTROL_TYPE_ROLES,
    _UIA_MAX_CHILDREN,
    _UIA_MAX_DEPTH,
    _UIA_MAX_ELEMENTS,
    _TREE_MAX_CHILDREN,
    _TREE_MAX_DEPTH,
    _TREE_MAX_ELEMENTS,
    _atspi_role_from_name,
    _atspi_snapshot,
    _quartz_snapshot,
    _rect_is_degenerate,
    _ui_element_from_raw,
    _uia_comtypes_selected,
    _uia_legacy_selected,
    _uia_role,
    _uia_role_from_name,
    _walk_ui_tree,
)


# ─── ΑΩ-R37: 可编程假树（注入纯遍历核心）───


@dataclass
class _FakeNode:
    """假 UIA 节点：rect/角色/可见性/失败模式全部可编程。"""

    name: str = "n"
    rect: dict | None = field(default_factory=lambda: {"x": 10, "y": 10, "width": 100, "height": 50})
    role: str = "button"
    state: str = "enabled"
    offscreen: bool | None = None  # None = describe 不携带该键（属性读不到）
    children: list = field(default_factory=list)
    describe_fails: bool = False  # describe → None（字段读取失败）
    children_raise: bool = False  # children_of → 抛（元素已消亡）


def _children_of(node: _FakeNode):
    if node.children_raise:
        raise RuntimeError("element vanished mid-iteration")
    return node.children


def _describe(node: _FakeNode) -> dict | None:
    if node.describe_fails:
        return None
    raw = {"name": node.name, "role": node.role, "state": node.state, "rect": dict(node.rect)}
    if node.offscreen is not None:
        raw["offscreen"] = node.offscreen
    return raw


def _chain(length: int, **kwargs) -> _FakeNode:
    """长度 length 的单叉链（root 为第 0 层）—— 钉死深度护栏。"""
    node = _FakeNode(name=f"d{length - 1}", **kwargs)
    for i in range(length - 2, -1, -1):
        node = _FakeNode(name=f"d{i}", children=[node])
    return node


SCREEN = (1920, 1080)


class WalkCoreTests(unittest.TestCase):
    """护栏三件套 + 剪枝规则（纯函数，零 COM）。"""

    def test_deep_traversal_preorder(self):
        # 三层树全量收集，先序 DFS：root → 第一子 → 其子 → 次子
        root = _FakeNode(name="root", children=[
            _FakeNode(name="a", children=[_FakeNode(name="a1")]),
            _FakeNode(name="b"),
        ])
        els, stats = _walk_ui_tree(root, _children_of, _describe)
        self.assertEqual([e["name"] for e in els], ["root", "a", "a1", "b"])
        self.assertEqual(stats["visited"], 4)
        self.assertEqual(stats["max_depth_seen"], 2)
        self.assertFalse(stats["budget_hit"])

    def test_depth_cap_prunes_beyond_limit(self):
        # 8 层链、上限 3：只收第 0..3 层，max_depth_seen 封顶于 3
        root = _chain(8)
        els, stats = _walk_ui_tree(root, _children_of, _describe, max_depth=3)
        self.assertEqual([e["name"] for e in els], ["d0", "d1", "d2", "d3"])
        self.assertEqual(stats["max_depth_seen"], 3)
        self.assertGreaterEqual(stats["depth_pruned"], 1)  # 第 3 层节点的子层被拒展开

    def test_children_cap_truncates_per_level(self):
        # 70 子、上限 64：保序截前 64 个，宽度剪枝计数 = 6
        root = _FakeNode(name="root", children=[
            _FakeNode(name=f"k{i}") for i in range(70)
        ])
        els, stats = _walk_ui_tree(root, _children_of, _describe, max_children=64)
        names = [e["name"] for e in els]
        self.assertEqual(names, ["root"] + [f"k{i}" for i in range(64)])
        self.assertEqual(stats["width_pruned"], 6)

    def test_element_budget_stops_traversal(self):
        # 100 个合法兄弟、预算 10：恰收 10 个即停，budget_hit 置位
        root = _FakeNode(name="root", children=[
            _FakeNode(name=f"k{i}") for i in range(100)
        ])
        els, stats = _walk_ui_tree(root, _children_of, _describe, max_elements=10)
        self.assertEqual(len(els), 10)
        self.assertTrue(stats["budget_hit"])
        self.assertLess(stats["visited"], 101)  # 真的提前停了，不是走完再截

    def test_zero_area_rect_pruned_but_subtree_kept(self):
        # 零/负面积父：元素剪除、子树照走（父 rect 占位符畸形 ≠ 子不可见）
        root = _FakeNode(
            name="bad-parent",
            rect={"x": 5, "y": 5, "width": 0, "height": 50},
            children=[_FakeNode(name="good-child")],
        )
        els, stats = _walk_ui_tree(root, _children_of, _describe)
        self.assertEqual([e["name"] for e in els], ["good-child"])
        self.assertEqual(stats["degenerate_rect"], 1)

    def test_fully_offscreen_rect_pruned_partial_overlap_kept(self):
        # 全然屏外剪、部分越界留（负 x 阴影边 / 右缘半出 —— normalize 钳制方言）
        kept_partial_right = _FakeNode(name="pr", rect={"x": 1800, "y": 0, "width": 300, "height": 50})
        kept_negative_x = _FakeNode(name="nx", rect={"x": -100, "y": 0, "width": 200, "height": 50})
        out_right = _FakeNode(name="or", rect={"x": 2000, "y": 0, "width": 100, "height": 50})
        out_left = _FakeNode(name="ol", rect={"x": -5000, "y": 0, "width": 100, "height": 50})
        out_below = _FakeNode(name="ob", rect={"x": 0, "y": 5000, "width": 100, "height": 50})
        root = _FakeNode(name="root", children=[kept_partial_right, kept_negative_x, out_right, out_left, out_below])
        els, stats = _walk_ui_tree(root, _children_of, _describe, screen_px=SCREEN)
        self.assertEqual([e["name"] for e in els], ["root", "pr", "nx"])
        self.assertEqual(stats["degenerate_rect"], 3)

    def test_offscreen_flag_skips_whole_subtree(self):
        # IsOffscreen=True：元素 + 整个子树跳过（屏外容器不消耗预算）
        hidden = _FakeNode(
            name="hidden", offscreen=True,
            children=[_FakeNode(name="hidden-child", children=[_FakeNode(name="hidden-grand")])],
        )
        root = _FakeNode(name="root", children=[hidden, _FakeNode(name="visible")])
        els, stats = _walk_ui_tree(root, _children_of, _describe)
        self.assertEqual([e["name"] for e in els], ["root", "visible"])
        self.assertEqual(stats["offscreen_skipped"], 1)
        self.assertEqual(stats["visited"], 3)  # hidden 的后代一次都没被访问

    def test_offscreen_popup_marker_keeps_visible_descendants(self):
        # WinUI Popup 容器在本机报 IsOffscreen=True，但其子控件真实可见；
        # 容器本身仍剪掉，仅显式标记的 popup 子树继续下钻。
        popup_raw = {
            "name": "弹出窗口", "role": "window", "state": "enabled",
            "rect": {"x": 0, "y": 0, "width": 0, "height": 0},
            "offscreen": True, "_traverse_offscreen_subtree": True,
        }
        child_raw = {
            "name": "查找", "role": "edit", "state": "enabled",
            "rect": {"x": 10, "y": 10, "width": 100, "height": 20},
            "offscreen": False,
        }
        root = _FakeNode(name="root", children=[_FakeNode(name="popup"), _FakeNode(name="child")])
        raws = {"root": {"name": "root", "role": "window", "state": "enabled",
                         "rect": {"x": 0, "y": 0, "width": 200, "height": 200}},
                "popup": popup_raw, "child": child_raw}
        els, stats = _walk_ui_tree(root, _children_of, lambda node: raws[node.name])
        self.assertEqual([e["name"] for e in els], ["root", "查找"])
        self.assertEqual(stats["offscreen_skipped"], 1)
        self.assertEqual(stats["visited"], 3)
        self.assertNotIn("_traverse_offscreen_subtree", els[0])
        self.assertNotIn("_traverse_offscreen_subtree", els[1])

    def test_describe_failure_resilient_children_still_walked(self):
        # describe → None：元素放弃，子树照走
        root = _FakeNode(name="dead", describe_fails=True, children=[_FakeNode(name="alive")])
        els, stats = _walk_ui_tree(root, _children_of, _describe)
        self.assertEqual([e["name"] for e in els], ["alive"])
        self.assertEqual(stats["visited"], 2)

    def test_children_iterator_raising_treated_as_leaf(self):
        # 子枚举抛异常（元素消亡）→ 按无子处理，绝不上抛
        root = _FakeNode(name="root", children_raise=True, children=[_FakeNode(name="ghost")])
        els, stats = _walk_ui_tree(root, _children_of, _describe)
        self.assertEqual([e["name"] for e in els], ["root"])
        self.assertEqual(stats["visited"], 1)

    def test_screen_px_absent_only_area_rule(self):
        # screen_px 缺席：仅面积判定（x=99999 不算屏外 —— 保守路径）
        far = _FakeNode(name="far", rect={"x": 99999, "y": 99999, "width": 10, "height": 10})
        els, _ = _walk_ui_tree(far, _children_of, _describe, screen_px=None)
        self.assertEqual(len(els), 1)


class RectDegenerateTests(unittest.TestCase):
    """``_rect_is_degenerate`` 判定表（真值表直测）。"""

    def test_known_values(self):
        ok = {"x": 0, "y": 0, "width": 1, "height": 1}
        self.assertFalse(_rect_is_degenerate(ok, SCREEN))
        self.assertFalse(_rect_is_degenerate(ok, None))
        for bad_rect in (
            {"x": 0, "y": 0, "width": 0, "height": 5},     # 零宽
            {"x": 0, "y": 0, "width": 5, "height": 0},     # 零高
            {"x": 0, "y": 0, "width": -3, "height": 5},    # 负宽
            {"x": 1920, "y": 0, "width": 5, "height": 5},  # 右缘全出（x≥sw）
            {"x": 0, "y": 1080, "width": 5, "height": 5},  # 下缘全出（y≥sh）
            {"x": -10, "y": 0, "width": 5, "height": 5},   # 左缘全出（x+w≤0）
            {"x": 0, "y": -10, "width": 5, "height": 5},   # 上缘全出（y+h≤0）
            {"x": 0, "y": 0},                              # 键缺失 → 畸形
            None,                                          # 缺席
            "not-a-rect",                                  # 类型畸形
        ):
            self.assertTrue(_rect_is_degenerate(bad_rect, SCREEN), bad_rect)

    def test_partial_overlap_is_not_degenerate(self):
        # 部分越界（交非空）不算退化 —— 与 normalize 钳制方言配套
        self.assertFalse(_rect_is_degenerate({"x": 1900, "y": 0, "width": 100, "height": 5}, SCREEN))
        self.assertFalse(_rect_is_degenerate({"x": -50, "y": -50, "width": 100, "height": 100}, SCREEN))


class RoleMapTests(unittest.TestCase):
    """ΑΩ-R37 role 映射：id/名 → 既有词表（小写控件名），缺失归 'unknown'。"""

    def test_known_ids_map_to_vocab(self):
        self.assertEqual(_uia_role(50000), "button")
        self.assertEqual(_uia_role(50004), "edit")
        self.assertEqual(_uia_role(50005), "hyperlink")
        self.assertEqual(_uia_role(50009), "menu")
        self.assertEqual(_uia_role(50020), "text")
        self.assertEqual(_uia_role(50032), "window")
        self.assertEqual(_uia_role(50033), "pane")

    def test_unknown_and_missing_ids(self):
        self.assertEqual(_uia_role(99999), "unknown")
        self.assertEqual(_uia_role(None), "unknown")

    def test_map_is_complete_and_wellformed(self):
        # 41 个 UIA_*ControlTypeId 全覆盖（本机 typelib 核验数）；值全为非空小写
        self.assertEqual(len(_UIA_CONTROL_TYPE_ROLES), 41)
        for role in _UIA_CONTROL_TYPE_ROLES.values():
            self.assertRegex(role, r"^[a-z]+$")
        # 文件既有词表命中（UIElement 注 / L2 / L3 prompt 的核心词）
        self.assertIn("button", _UIA_CONTROL_TYPE_ROLES.values())
        self.assertIn("text", _UIA_CONTROL_TYPE_ROLES.values())
        self.assertIn("menu", _UIA_CONTROL_TYPE_ROLES.values())

    def test_role_from_name_strips_wrapper_suffix(self):
        # 遗留 uiautomation 库的 'ButtonControl' 形态 → 同词表
        self.assertEqual(_uia_role_from_name("ButtonControl"), "button")
        self.assertEqual(_uia_role_from_name("EditControl"), "edit")
        self.assertEqual(_uia_role_from_name("DataItemControl"), "dataitem")
        self.assertEqual(_uia_role_from_name(""), "unknown")
        self.assertEqual(_uia_role_from_name(None), "unknown")


class ElementDialectTests(unittest.TestCase):
    """L1 输出方言不变：source/role/name≤20/state/score 缺席。"""

    def test_from_raw_to_dict_dialect(self):
        el = _ui_element_from_raw({
            "name": "x" * 30,  # 超长 name —— to_dict 按 D-3 先例截 20
            "role": "button",
            "state": "disabled",
            "rect": {"x": 10, "y": 10, "width": 100, "height": 50},
        })
        self.assertIsNone(el.score)  # L1 无分数 —— 真值缺席
        d = el.to_dict()
        self.assertEqual(set(d), {"source", "role", "name", "state", "rect"})  # score 键缺席
        self.assertEqual(d["source"], "L1-tree")
        self.assertEqual(d["name"], "x" * 20)
        self.assertEqual(d["role"], "button")
        self.assertEqual(d["state"], "disabled")

    def test_from_raw_selected_tab_identity_survives_serialization(self):
        selected = _ui_element_from_raw({
            "name": "Inbox", "role": "tabitem", "state": "enabled", "selected": True,
            "rect": {"x": 10, "y": 10, "width": 100, "height": 50},
        })
        inactive = _ui_element_from_raw({
            "name": "Archive", "role": "tabitem", "state": "enabled", "selected": False,
            "rect": {"x": 110, "y": 10, "width": 100, "height": 50},
        })
        self.assertIs(selected.selected, True)
        self.assertIs(inactive.selected, False)
        self.assertIs(selected.to_dict()["selected"], True)
        self.assertIs(inactive.to_dict()["selected"], False)
        self.assertNotIn("selected", _ui_element_from_raw({"role": "button"}).to_dict())

    def test_checkbox_binary_toggle_only_handles_both_windows_providers(self):
        patterns = types.ModuleType("comtypes.gen.UIAutomationClient")
        patterns.UIA_TogglePatternId = 10015
        patterns.IUIAutomationTogglePattern = object()
        for value, state in [(0, "unchecked"), (1, "checked"), (2, "enabled"),
                             (None, "enabled"), (True, "enabled"), ("1", "enabled")]:
            typed = types.SimpleNamespace(CurrentToggleState=value)
            interface = mock.Mock()
            interface.QueryInterface.return_value = typed
            com = mock.Mock()
            com.GetCurrentPattern.return_value = interface
            with mock.patch.dict(sys.modules, {"comtypes.gen.UIAutomationClient": patterns}):
                self.assertEqual(ui_tree._uia_checkbox_state(com, legacy=False), state)
            com.GetCurrentPattern.assert_called_once_with(10015)
            interface.QueryInterface.assert_called_once_with(patterns.IUIAutomationTogglePattern)
            legacy = mock.Mock()
            legacy.GetTogglePattern.return_value.ToggleState = value
            self.assertEqual(ui_tree._uia_checkbox_state(legacy, legacy=True), state)
            legacy.GetTogglePattern.return_value.Toggle.assert_not_called()
        self.assertEqual(ui_tree._uia_checkbox_state(object(), legacy=True), "enabled")

    def test_legacy_checkbox_snapshot_keeps_disabled_and_mixed_separate(self):
        def control(label, enabled, value):
            c = types.SimpleNamespace(Name=label, ControlTypeName="CheckBoxControl", IsEnabled=enabled,
                                      IsOffscreen=False, GetChildren=lambda: [],
                                      BoundingRectangle=types.SimpleNamespace(left=12, top=10, width=30, height=20))
            c.GetTogglePattern = mock.Mock(return_value=types.SimpleNamespace(ToggleState=value))
            return c
        boxes = [control("A", True, 0), control("B", True, 1), control("C", True, 2), control("D", False, 1)]
        boxes[0].BoundingRectangle.width = lambda: 30
        boxes[1].BoundingRectangle.height = lambda: 20
        boxes[2].BoundingRectangle.width = lambda: 30
        boxes[2].BoundingRectangle.height = lambda: 20
        root = control("Window", True, 1)
        root.ControlTypeName = "WindowControl"
        root.GetChildren = lambda: boxes
        fake = types.ModuleType("uiautomation")
        fake.ControlFromHandle = lambda hwnd: root
        with mock.patch.dict(sys.modules, {"uiautomation": fake}):
            raw, _ = ui_tree._uia_uiautomation_snapshot(SCREEN, window_hwnd=4242)
        self.assertTrue(all(node["rect"]["width"] == 30 and node["rect"]["height"] == 20 for node in raw))
        states = {node["name"]: _ui_element_from_raw(node).to_dict()["state"] for node in raw}
        self.assertEqual(states, {"Window": "enabled", "A": "unchecked", "B": "checked",
                                  "C": "enabled", "D": "disabled"})
        boxes[-1].GetTogglePattern.assert_not_called()
        root.GetTogglePattern.assert_not_called()

    def test_uia_selection_item_patterns_preserve_true_false_and_unknown(self):
        class Pattern:
            def __init__(self, selected):
                self.Current = types.SimpleNamespace(IsSelected=selected)

        class ComNode:
            def __init__(self, selected):
                self.pattern = Pattern(selected)
            def GetCurrentPattern(self, pattern_id):
                assert pattern_id == 10024
                return self.pattern

        class LegacyNode:
            def __init__(self, selected):
                self.pattern = types.SimpleNamespace(IsSelected=selected)
            def GetSelectionItemPattern(self):
                return self.pattern

        class TypedSelectionPattern:
            def __init__(self, selected):
                self.CurrentIsSelected = selected

        class UnknownPattern:
            def __init__(self, selected):
                self.typed_pattern = TypedSelectionPattern(selected)
            def QueryInterface(self, interface):
                return self.typed_pattern

        class UnknownComNode:
            def __init__(self, selected):
                self.pattern = UnknownPattern(selected)
            def GetCurrentPattern(self, pattern_id):
                assert pattern_id == 10024
                return self.pattern

        self.assertIs(_uia_comtypes_selected(ComNode(True), 10024), True)
        self.assertIs(_uia_comtypes_selected(ComNode(False), 10024), False)
        self.assertIs(_uia_comtypes_selected(UnknownComNode(True), 10024), True)
        self.assertIs(_uia_comtypes_selected(UnknownComNode(False), 10024), False)
        self.assertIs(_uia_legacy_selected(LegacyNode(True)), True)
        self.assertIs(_uia_legacy_selected(LegacyNode(False)), False)
        self.assertIsNone(_uia_comtypes_selected(object(), 10024))
        self.assertIsNone(_uia_legacy_selected(object()))
        for raw, expected in ((None, None), ("false", None), (2, None), (0.0, None), (1, True), (-1, True), (0, False)):
            self.assertIs(_uia_comtypes_selected(ComNode(raw), 10024), expected)
            self.assertIs(_uia_comtypes_selected(UnknownComNode(raw), 10024), expected)
            self.assertIs(_uia_legacy_selected(LegacyNode(raw)), expected)

    def test_from_raw_defensive_defaults(self):
        # 字段缺席 → unknown/""（诚实方言，不抛）
        el = _ui_element_from_raw({})
        self.assertEqual(el.role, "unknown")
        self.assertEqual(el.name, "")
        self.assertIsNone(el.state)
        self.assertEqual(el.source, "L1-tree")


# ─── D-G107: 假 Quartz AX 树（零 macOS / 零权限 / 零网络）───


_MISSING = object()


class _FakeAxValue:
    def __init__(self, description):
        self._description = description

    def description(self):
        return self._description


class _FakeAxNode:
    def __init__(self, role="AXWindow", title="", children=(), attrs=None):
        self.attrs = {
            "AXRole": role,
            "AXTitle": title,
            "AXEnabled": True,
            "AXPosition": _FakeAxValue("{x = 10; y = 20}"),
            "AXSize": _FakeAxValue("{width = 100; height = 50}"),
            "AXChildren": list(children),
        }
        if attrs:
            self.attrs.update(attrs)
        self.children = list(children)


def _ax_tab(name, selected=_MISSING, **attrs):
    if selected is not _MISSING:
        attrs["AXSelected"] = selected
    return _FakeAxNode("AXTab", name, attrs=attrs)


def _fake_quartz_module(window, *, trusted=True, focused_app=True):
    app = _FakeAxNode("AXApplication", "Browser")
    system = _FakeAxNode("AXSystemWide", attrs={
        "AXFocusedApplication": app if focused_app else None,
    })
    if focused_app:
        app.attrs["AXFocusedWindow"] = window
    mod = types.ModuleType("ApplicationServices")
    mod.kAXErrorSuccess = 0
    mod.AXIsProcessTrusted = lambda: trusted
    mod.AXUIElementCreateSystemWide = lambda: system
    mod.AXUIElementSetMessagingTimeout = lambda _element, _timeout: 0

    def copy_value(element, attribute, _out):
        if attribute not in element.attrs:
            return -25205, None
        value = element.attrs[attribute]
        if isinstance(value, Exception):
            raise value
        return 0, value

    mod.AXUIElementCopyAttributeValue = copy_value
    return mod


def _fake_quartz_display(point_width=1440, point_height=900, scale=2):
    mod = types.ModuleType("Quartz")
    mod.CGMainDisplayID = lambda: 1
    mod.CGDisplayBounds = lambda _display: types.SimpleNamespace(
        origin=types.SimpleNamespace(x=0, y=0),
        size=types.SimpleNamespace(width=point_width, height=point_height),
    )
    mod.CGDisplayPixelsWide = lambda _display: int(point_width * scale)
    mod.CGDisplayPixelsHigh = lambda _display: int(point_height * scale)
    return mod


def _tab_window(*tabs, group_role="AXTabGroup", unrelated=None):
    group = _FakeAxNode(group_role, "Tabs", tabs)
    toolbar_children = [group, unrelated] if unrelated is not None else [group]
    toolbar = _FakeAxNode("AXToolbar", "Toolbar", toolbar_children)
    return _FakeAxNode("AXWindow", "Window", [toolbar])


class QuartzAdapterTests(unittest.TestCase):
    """Quartz AX 适配器：真实字段映射、上下文标签、护栏与诚实降级。"""

    def _snapshot(self, window, **kwargs):
        return _quartz_snapshot(_fake_quartz_module(window), **kwargs)

    def test_tab_selected_true_false_unknown_survive(self):
        window = _tab_window(
            _ax_tab("Alpha", True),
            _ax_tab("Beta", False),
            _ax_tab("Gamma"),
        )
        raws, stats = self._snapshot(window)
        tabs = [r for r in raws if r["role"] == "tabitem"]
        self.assertEqual([r["name"] for r in tabs], ["Alpha", "Beta", "Gamma"])
        self.assertEqual([r.get("selected", "absent") for r in tabs], [True, False, "absent"])
        self.assertFalse(stats["tablist_incomplete"])
        self.assertEqual(tabs[0]["rect"], {"x": 10, "y": 20, "width": 100, "height": 50})

    def test_radio_button_is_tabitem_only_inside_tab_group(self):
        radio_tabs = [
            _FakeAxNode("AXRadioButton", "One", attrs={"AXSelected": True}),
            _FakeAxNode("AXRadioButton", "Two", attrs={"AXSelected": False}),
        ]
        nested = _FakeAxNode("AXGroup", "Nested", radio_tabs)
        unrelated = _FakeAxNode("AXRadioButton", "Ordinary", attrs={"AXSelected": True})
        window = _tab_window(nested, unrelated=unrelated)
        raws, stats = self._snapshot(window)
        roles = {r["name"]: r["role"] for r in raws}
        self.assertEqual(roles["One"], "tabitem")
        self.assertEqual(roles["Two"], "tabitem")
        self.assertEqual(roles["Ordinary"], "radiobutton")
        self.assertFalse(stats["tablist_incomplete"])

    def test_selected_accepts_only_boolean_or_zero_one(self):
        window = _tab_window(
            _ax_tab("Bool", True),
            _ax_tab("One", 1),
            _ax_tab("Zero", 0),
            _ax_tab("String", "1"),
            _ax_tab("Other", 2),
            _ax_tab("Null", None),
        )
        raws, _ = self._snapshot(window)
        tabs = {r["name"]: r for r in raws if r["role"] == "tabitem"}
        self.assertIs(tabs["Bool"]["selected"], True)
        self.assertIs(tabs["One"]["selected"], True)
        self.assertIs(tabs["Zero"]["selected"], False)
        for name in ("String", "Other", "Null"):
            self.assertNotIn("selected", tabs[name])

    def test_role_name_state_and_value_fallbacks(self):
        text = _FakeAxNode("AXTextField", attrs={
            "AXTitle": None,
            "AXDescription": "Search",
            "AXValue": "query",
            "AXEnabled": False,
        })
        window = _FakeAxNode("AXWindow", "Window", [text])
        raws, _ = self._snapshot(window)
        item = next(r for r in raws if r["name"] == "Search")
        self.assertEqual(item["role"], "edit")
        self.assertEqual(item["state"], "disabled")

    def test_malformed_geometry_marks_tablist_incomplete_without_fabrication(self):
        bad = _ax_tab("Bad", True, AXPosition=_FakeAxValue("not-a-point"))
        raws, stats = self._snapshot(_tab_window(bad))
        self.assertFalse(any(r["role"] == "tabitem" for r in raws))
        self.assertTrue(stats["tablist_incomplete"])

    def test_depth_truncation_inside_tab_group_is_incomplete(self):
        tabs = [_ax_tab(f"Tab{i}", i == 0) for i in range(4)]
        window = _tab_window(*tabs)
        raws, stats = self._snapshot(window, max_depth=2)
        self.assertTrue(stats["tablist_incomplete"])
        self.assertLess(len([r for r in raws if r["role"] == "tabitem"]), 4)

    def test_width_truncation_inside_tab_group_is_incomplete(self):
        tabs = [_ax_tab(f"Tab{i}", i == 0) for i in range(70)]
        raws, stats = self._snapshot(_tab_window(*tabs), max_children=64)
        self.assertTrue(stats["tablist_incomplete"])
        self.assertEqual(len([r for r in raws if r["role"] == "tabitem"]), 64)

    def test_element_budget_inside_tab_group_is_incomplete(self):
        tabs = [_ax_tab(f"Tab{i}", i == 0) for i in range(10)]
        raws, stats = self._snapshot(_tab_window(*tabs), max_elements=4)
        self.assertTrue(stats["budget_hit"])
        self.assertTrue(stats["tablist_incomplete"])
        self.assertEqual(len([r for r in raws if r["role"] == "tabitem"]), 1)

    def test_element_budget_on_tab_group_itself_is_incomplete(self):
        tabs = [_ax_tab(f"Tab{i}", i == 0) for i in range(4)]
        raws, stats = self._snapshot(_tab_window(*tabs), max_elements=3)
        self.assertTrue(stats["budget_hit"])
        self.assertFalse(any(r["role"] == "tabitem" for r in raws))
        self.assertTrue(stats["tablist_incomplete"])

    def test_budget_before_pending_tab_group_cannot_certify_partial_list(self):
        tabs = [_ax_tab(f"Tab{i}", i == 0) for i in range(3)]
        toolbar = _FakeAxNode("AXToolbar", "Toolbar", [
            _FakeAxNode("AXTabGroup", "Tabs", tabs),
        ])
        window = _FakeAxNode("AXWindow", "Window", [
            _ax_tab("Visible", True),
            _FakeAxNode("AXGroup", "Filler"),
            toolbar,
        ])
        raws, stats = self._snapshot(window, max_elements=2)
        self.assertEqual([r["name"] for r in raws if r["role"] == "tabitem"], ["Visible"])
        self.assertTrue(stats["budget_hit"])
        self.assertTrue(stats["tablist_incomplete"])

    def test_unreadable_sibling_role_cannot_hide_additional_tabs(self):
        hidden = _FakeAxNode("AXTabGroup", "Hidden", [
            _FakeAxNode("AXRadioButton", "Hidden tab", attrs={"AXSelected": False}),
        ], attrs={"AXRole": None})
        window = _tab_window(
            _ax_tab("Visible", True),
            unrelated=hidden,
        )
        raws, stats = self._snapshot(window)
        self.assertEqual([r["name"] for r in raws if r["role"] == "tabitem"], ["Visible"])
        self.assertTrue(stats["tablist_incomplete"])

    def test_tab_group_role_disappearing_before_enumeration_is_incomplete(self):
        tab = _FakeAxNode("AXRadioButton", "Radio tab", attrs={"AXSelected": True})
        group = _FakeAxNode("AXTabGroup", "Tabs", [tab])
        window = _FakeAxNode("AXWindow", "Window", [group])
        mod = _fake_quartz_module(window)
        original = mod.AXUIElementCopyAttributeValue
        role_reads = 0

        def copy_value(element, attribute, out):
            nonlocal role_reads
            if element is group and attribute == "AXRole":
                role_reads += 1
                if role_reads > 1:
                    return -25205, None
                return 0, "AXTabGroup"
            return original(element, attribute, out)

        mod.AXUIElementCopyAttributeValue = copy_value
        raws, stats = _quartz_snapshot(mod)
        self.assertEqual([r["name"] for r in raws if r["role"] == "tabitem"], ["Radio tab"])
        self.assertTrue(stats["tablist_incomplete"])

    def test_empty_title_does_not_shadow_usable_tab_name(self):
        tab = _ax_tab("ignored", True, AXTitle="", AXDescription="Fallback")
        raws, _ = self._snapshot(_tab_window(tab))
        self.assertEqual([r["name"] for r in raws if r["role"] == "tabitem"], ["Fallback"])

    def test_unreadable_role_inside_tab_group_is_incomplete(self):
        broken = _FakeAxNode("AXTab", "Broken", attrs={"AXRole": None, "AXSelected": True})
        raws, stats = self._snapshot(_tab_window(broken))
        self.assertFalse(any(r["role"] == "tabitem" for r in raws))
        self.assertTrue(stats["tablist_incomplete"])

    def test_missing_focused_window_raises(self):
        mod = _fake_quartz_module(_FakeAxNode("AXWindow"))
        mod.AXUIElementCopyAttributeValue = lambda element, attribute, out: (
            (0, None) if attribute == "AXFocusedWindow" else (0, element.attrs[attribute])
        )
        with self.assertRaisesRegex(RuntimeError, "focused window"):
            _quartz_snapshot(mod)

    def test_extract_quartz_empty_tree_is_honest_fault(self):
        window = _FakeAxNode("AXWindow", attrs={
            "AXPosition": _FakeAxValue("broken"),
            "AXChildren": [],
        })
        with mock.patch.dict(sys.modules, {
            "ApplicationServices": _fake_quartz_module(window),
            "Quartz": _fake_quartz_display(1920, 1080, scale=1),
        }):
            els, fault = asyncio.run(L1TreeBackend("quartz")._extract_quartz(None, SCREEN))
        self.assertEqual(els, [])
        self.assertIn("quartz-l1-empty", fault)

    def test_extract_quartz_uses_shared_bounded_accessibility_pool(self):
        from dsh_physical.executors import A11Y_POOL

        seen = []

        async def run_bounded(name, fn, *args, timeout_s, **kwargs):
            seen.append((name, timeout_s))
            return fn(*args, **kwargs)

        with mock.patch.dict(sys.modules, {
            "ApplicationServices": _fake_quartz_module(_FakeAxNode()),
            "Quartz": _fake_quartz_display(1920, 1080, scale=1),
        }), \
                mock.patch.object(ui_tree, "run_in_if_idle_bounded", new=mock.AsyncMock(
                    side_effect=run_bounded,
                )) as run:
            asyncio.run(L1TreeBackend("quartz")._extract_quartz(None, SCREEN))
        run.assert_awaited_once()
        self.assertEqual(seen[0][0], A11Y_POOL)
        self.assertEqual(seen[0][1], ui_tree._QUARTZ_TIMEOUT_S)

    def test_extract_quartz_outer_timeout_is_honest_fault(self):
        with mock.patch.dict(sys.modules, {
            "ApplicationServices": _fake_quartz_module(_FakeAxNode()),
            "Quartz": _fake_quartz_display(1920, 1080, scale=1),
        }), \
                mock.patch.object(ui_tree, "run_in_if_idle_bounded", new=mock.AsyncMock(
                    side_effect=asyncio.TimeoutError,
                )):
            els, fault = asyncio.run(L1TreeBackend("quartz")._extract_quartz(None, SCREEN))
        self.assertEqual(els, [])
        self.assertIn("timed out", fault)

    def test_extract_quartz_propagates_cancellation(self):
        started = asyncio.Event()

        async def blocked_snapshot(*_args, timeout_s, **_kwargs):
            started.set()
            await asyncio.Event().wait()

        async def cancel_extract():
            with mock.patch.dict(sys.modules, {
                "ApplicationServices": _fake_quartz_module(_FakeAxNode()),
                "Quartz": _fake_quartz_display(1920, 1080, scale=1),
            }), \
                    mock.patch.object(ui_tree, "run_in_if_idle_bounded", side_effect=blocked_snapshot):
                task = asyncio.create_task(L1TreeBackend("quartz")._extract_quartz(None, SCREEN))
                await started.wait()
                task.cancel()
                with self.assertRaises(asyncio.CancelledError):
                    await task

        asyncio.run(cancel_extract())

    def test_vanished_tab_group_marks_identity_incomplete(self):
        tab = _ax_tab("Alpha", True)
        group = _FakeAxNode("AXTabGroup", "Tabs", [tab], attrs={"AXChildren": RuntimeError("gone")})
        window = _FakeAxNode("AXWindow", "Window", [group])
        raws, stats = self._snapshot(window)
        self.assertFalse(any(r["role"] == "tabitem" for r in raws))
        self.assertTrue(stats["tablist_incomplete"])

    def test_container_child_enumeration_failure_is_incomplete(self):
        hidden = _FakeAxNode("AXGroup", "Hidden", attrs={
            "AXChildren": RuntimeError("unreadable"),
        })
        raws, stats = self._snapshot(_tab_window(_ax_tab("Visible", True), unrelated=hidden))
        self.assertEqual([r["name"] for r in raws if r["role"] == "tabitem"], ["Visible"])
        self.assertTrue(stats["tablist_incomplete"])

    def test_ax_messaging_timeout_matches_traversal_budget(self):
        mod = _fake_quartz_module(_tab_window(_ax_tab("Alpha", True)))
        mod.AXUIElementSetMessagingTimeout = mock.Mock(return_value=0)
        _quartz_snapshot(mod, max_ms=125)
        self.assertGreaterEqual(mod.AXUIElementSetMessagingTimeout.call_count, 4)
        self.assertTrue(all(
            call.args[1] == 0.125
            for call in mod.AXUIElementSetMessagingTimeout.call_args_list
        ))

    def test_rejected_ax_messaging_timeout_aborts_before_tree_read(self):
        mod = _fake_quartz_module(_tab_window(_ax_tab("Alpha", True)))
        mod.AXUIElementSetMessagingTimeout = mock.Mock(return_value=-25202)
        mod.AXUIElementCopyAttributeValue = mock.Mock(side_effect=AssertionError("must not read"))
        with self.assertRaisesRegex(RuntimeError, "messaging timeout rejected"):
            _quartz_snapshot(mod)

    def test_deadline_aborts_snapshot(self):
        window = _tab_window(_ax_tab("Alpha", True))
        ticks = iter([0.0, 0.0, 1.0])
        with self.assertRaisesRegex(TimeoutError, "deadline"):
            self._snapshot(window, max_ms=0.25, clock=lambda: next(ticks))

    def test_permission_denied_raises_before_tree_access(self):
        mod = _fake_quartz_module(_tab_window(_ax_tab("Alpha", True)), trusted=False)
        mod.AXUIElementCreateSystemWide = mock.Mock(side_effect=AssertionError("must not read AX tree"))
        with self.assertRaisesRegex(PermissionError, "permission"):
            _quartz_snapshot(mod)

    def test_missing_focused_application_raises(self):
        mod = _fake_quartz_module(_FakeAxNode("AXWindow"), focused_app=False)
        with self.assertRaisesRegex(RuntimeError, "focused application"):
            _quartz_snapshot(mod)

    def test_extract_quartz_assembles_normalizes_and_filters(self):
        window = _tab_window(
            _ax_tab("Left", True, AXPosition=_FakeAxValue("{x = 0; y = 0}")),
            _ax_tab("Right", False, AXPosition=_FakeAxValue("{x = 1800; y = 0}")),
        )
        with mock.patch.dict(sys.modules, {
            "ApplicationServices": _fake_quartz_module(window),
            "Quartz": _fake_quartz_display(1920, 1080, scale=1),
        }):
            els, fault = asyncio.run(
                L1TreeBackend("quartz").extract(
                    {"x": 0.0, "y": 0.0, "width": 0.5, "height": 1.0}, SCREEN,
                )
            )
        self.assertIsNone(fault)
        tabs = [e for e in els if e.role == "tabitem"]
        self.assertEqual([e.name for e in tabs], ["Left"])
        self.assertIs(tabs[0].selected, True)
        self.assertAlmostEqual(tabs[0].rect["width"], 100 / 1920)

    def test_extract_quartz_converts_ax_points_to_retina_pixels(self):
        window = _tab_window(
            _ax_tab("Retina", True, AXPosition=_FakeAxValue("{x = 180; y = 90}"),
                    AXSize=_FakeAxValue("{width = 100; height = 50}")),
        )
        with mock.patch.dict(sys.modules, {
            "ApplicationServices": _fake_quartz_module(window),
            "Quartz": _fake_quartz_display(),
        }):
            els, fault = asyncio.run(
                L1TreeBackend("quartz").extract(None, (2880, 1800))
            )
        self.assertIsNone(fault)
        tab = next(e for e in els if e.role == "tabitem")
        self.assertAlmostEqual(tab.rect["x"], 360 / 2880)
        self.assertAlmostEqual(tab.rect["y"], 180 / 1800)
        self.assertAlmostEqual(tab.rect["width"], 200 / 2880)
        self.assertAlmostEqual(tab.rect["height"], 100 / 1800)

    def test_extract_quartz_standard_display_keeps_one_to_one_pixels(self):
        window = _tab_window(_ax_tab("Standard", True))
        with mock.patch.dict(sys.modules, {
            "ApplicationServices": _fake_quartz_module(window),
            "Quartz": _fake_quartz_display(1920, 1080, scale=1),
        }):
            els, fault = asyncio.run(
                L1TreeBackend("quartz").extract(None, (1920, 1080))
            )
        self.assertIsNone(fault)
        tab = next(e for e in els if e.role == "tabitem")
        self.assertEqual(tab.rect, {"x": 10 / 1920, "y": 20 / 1080,
                                    "width": 100 / 1920, "height": 50 / 1080})

    def test_extract_quartz_rejects_stale_screen_pixel_size(self):
        window = _tab_window(_ax_tab("Retina", True))
        with mock.patch.dict(sys.modules, {
            "ApplicationServices": _fake_quartz_module(window),
            "Quartz": _fake_quartz_display(),
        }):
            els, fault = asyncio.run(
                L1TreeBackend("quartz").extract(None, (1920, 1080))
            )
        self.assertEqual(els, [])
        self.assertIn("screen pixel size", fault)

    def test_extract_quartz_rejects_focus_on_nonprimary_display(self):
        window = _tab_window(_ax_tab("Secondary", True))
        window.attrs["AXPosition"] = _FakeAxValue("{x = 2000; y = 0}")
        with mock.patch.dict(sys.modules, {
            "ApplicationServices": _fake_quartz_module(window),
            "Quartz": _fake_quartz_display(),
        }):
            els, fault = asyncio.run(
                L1TreeBackend("quartz").extract(None, (2880, 1800))
            )
        self.assertEqual(els, [])
        self.assertIn("primary display", fault)

    def test_extract_quartz_missing_coordinate_framework_is_honest_fault(self):
        window = _tab_window(_ax_tab("Retina", True))
        with mock.patch.dict(sys.modules, {
            "ApplicationServices": _fake_quartz_module(window),
            "Quartz": None,
        }):
            els, fault = asyncio.run(
                L1TreeBackend("quartz").extract(None, (2880, 1800))
            )
        self.assertEqual(els, [])
        self.assertIn("Quartz", fault)

    def test_extract_quartz_permission_and_incomplete_are_honest_faults(self):
        with mock.patch.dict(sys.modules, {
            "ApplicationServices": _fake_quartz_module(_tab_window(_ax_tab("A", True)), trusted=False),
            "Quartz": _fake_quartz_display(1920, 1080, scale=1),
        }):
            els, fault = asyncio.run(L1TreeBackend("quartz")._extract_quartz(None, SCREEN))
        self.assertEqual(els, [])
        self.assertIn("permission denied", fault)

        window = _tab_window(_ax_tab("Bad", True, AXSize=_FakeAxValue("broken")))
        with mock.patch.dict(sys.modules, {
            "ApplicationServices": _fake_quartz_module(window),
            "Quartz": _fake_quartz_display(1920, 1080, scale=1),
        }):
            els, fault = asyncio.run(L1TreeBackend("quartz")._extract_quartz(None, SCREEN))
        self.assertEqual(els, [])
        self.assertIn("tab list incomplete", fault)

    def test_extract_quartz_import_failure_is_honest(self):
        with mock.patch.dict(sys.modules, {
            "ApplicationServices": None,
            "Quartz": _fake_quartz_display(1920, 1080, scale=1),
        }):
            els, fault = asyncio.run(L1TreeBackend("quartz")._extract_quartz(None, SCREEN))
        self.assertEqual(els, [])
        self.assertIn("quartz import failed", fault)


class BackendEnvelopeTests(unittest.TestCase):
    """信封行为（离线：disabled / screen_size 缺席 / quartz 诚实降级 / UIA 适配器装配）。"""

    def test_disabled_backend_envelope(self):
        els, fault = asyncio.run(L1TreeBackend("disabled").extract(None, (1920, 1080)))
        self.assertEqual(els, [])
        self.assertEqual(fault, "L1 backend disabled")

    def test_screen_size_absent_honest_fault(self):
        # 像素坐标无法归一化 → 诚实 fault（在平台分派之前短路，零 COM）
        els, fault = asyncio.run(L1TreeBackend("uiautomation").extract(None, None))
        self.assertEqual(els, [])
        self.assertIn("screen size unavailable", fault)

    def test_extract_normalizes_and_filters_region(self):
        # 集成：monkeypatch comtypes 快照 → extract 归一化 + region 中心过滤（J 纪元路径未动）
        def fake_snapshot(screen_px):
            raws = [
                {"name": "left", "role": "button", "state": "enabled",
                 "rect": {"x": 0, "y": 0, "width": 100, "height": 100}},      # 中心 (0.026,0.046)
                {"name": "right", "role": "edit", "state": "enabled",
                 "rect": {"x": 1800, "y": 0, "width": 100, "height": 100}},   # 中心 (~0.96,0.046)
            ]
            return raws, {"visited": 2, "max_depth_seen": 0, "depth_pruned": 0,
                          "width_pruned": 0, "degenerate_rect": 0,
                          "offscreen_skipped": 0, "budget_hit": False}

        with mock.patch.object(ui_tree, "_uia_comtypes_snapshot", side_effect=fake_snapshot):
            els, fault = asyncio.run(
                L1TreeBackend("uiautomation").extract(
                    {"x": 0.0, "y": 0.0, "width": 0.5, "height": 1.0}, SCREEN,
                )
            )
        self.assertIsNone(fault)
        self.assertEqual([e.name for e in els], ["left"])  # 右半屏元素被 region 过滤
        r = els[0].rect
        self.assertTrue(all(0.0 <= r[k] <= 1.0 for k in ("x", "y", "width", "height")))  # 已归一化
        self.assertAlmostEqual(r["width"], 100 / 1920)

    def test_uiautomation_library_fallback_adapter(self):
        # comtypes 缺席 → 遗留 uiautomation 库适配器接管（假模块注入，零真 COM）
        class _FakeRect:
            left, top, width, height = 96, 54, 200, 100

        class _FakeCtrl:
            def __init__(self, name, type_name, children=()):
                self.Name, self.ControlTypeName = name, type_name
                self.IsEnabled, self.BoundingRectangle, self.IsOffscreen = True, _FakeRect(), False
                self._children = list(children)

            def GetChildren(self):
                return self._children

        fake_mod = types.ModuleType("uiautomation")
        fake_mod.GetRootControl = lambda: _FakeCtrl("root", "PaneControl", [
            _FakeCtrl("btn", "ButtonControl"),
            _FakeCtrl("edit", "EditControl", [_FakeCtrl("inner-text", "TextControl")]),
        ])
        with mock.patch.dict(sys.modules, {"uiautomation": fake_mod}), \
                mock.patch.object(ui_tree, "_uia_comtypes_snapshot", side_effect=ImportError("no comtypes")):
            els, fault = asyncio.run(
                L1TreeBackend("uiautomation")._extract_uiautomation(None, SCREEN)
            )
        self.assertIsNone(fault)
        # 深度收集（旧骨架只见顶层 2 个 —— 现在含 3 层的 inner-text）+ role 同词表
        self.assertEqual([e.name for e in els], ["root", "btn", "edit", "inner-text"])
        self.assertEqual([e.role for e in els], ["pane", "button", "edit", "text"])
        self.assertTrue(all(e.state == "enabled" for e in els))

    def test_both_uia_backends_missing_honest_fault(self):
        # comtypes 与 uiautomation 都缺席 → 诚实 import fault（不抛）
        with mock.patch.object(ui_tree, "_uia_comtypes_snapshot", side_effect=ImportError("no comtypes")), \
                mock.patch.dict(sys.modules, {"uiautomation": None}):
            els, fault = asyncio.run(
                L1TreeBackend("uiautomation")._extract_uiautomation(None, SCREEN)
            )
        self.assertEqual(els, [])
        self.assertIn("import failed", fault)

    def test_deep_without_surface_prefers_comtypes_dfs(self):
        raw = {
            "name": "Text Editor", "role": "document", "state": "enabled",
            "rect": {"x": 100, "y": 100, "width": 400, "height": 200},
        }
        with mock.patch.object(ui_tree, "_uia_comtypes_snapshot", return_value=([raw], {})) as snapshot, \
                mock.patch.object(L1TreeBackend, "_extract_uiautomation_bfs",
                                  return_value=([], "legacy-bfs-called")) as bfs:
            els, fault = asyncio.run(L1TreeBackend("uiautomation").extract(
                None, SCREEN, deep=True,
            ))
        self.assertIsNone(fault)
        self.assertEqual([e.name for e in els], ["Text Editor"])
        snapshot.assert_called_once_with(SCREEN)
        bfs.assert_not_called()

    def test_window_scope_reaches_comtypes_snapshot(self):
        raw = {
            "name": "Scoped Editor", "role": "document", "state": "enabled",
            "rect": {"x": 100, "y": 100, "width": 400, "height": 200},
        }
        with mock.patch.object(ui_tree, "_uia_comtypes_snapshot", return_value=([raw], {})) as snapshot:
            els, fault = asyncio.run(L1TreeBackend("uiautomation").extract(
                None, SCREEN, deep=True, window_id="win32:4242",
            ))
        self.assertIsNone(fault)
        self.assertEqual([e.name for e in els], ["Scoped Editor"])
        snapshot.assert_called_once_with(SCREEN, window_hwnd=4242)

    def test_invalid_window_scope_fails_before_uia_read(self):
        for window_id in ("win32:0", "win32:4294967296", "x11:4242", "win32:abc"):
            with self.subTest(window_id=window_id), \
                    mock.patch.object(ui_tree, "_uia_comtypes_snapshot") as snapshot:
                els, fault = asyncio.run(L1TreeBackend("uiautomation").extract(
                    None, SCREEN, deep=True, window_id=window_id,
                ))
                self.assertEqual(els, [])
                self.assertIn("window", fault.lower())
                snapshot.assert_not_called()

    def test_window_scope_rejects_non_uia_backend(self):
        with mock.patch.object(ui_tree, "_quartz_snapshot") as snapshot:
            els, fault = asyncio.run(L1TreeBackend("quartz").extract(
                None, SCREEN, window_id="win32:4242",
            ))
        self.assertEqual(els, [])
        self.assertIn("window", fault.lower())
        snapshot.assert_not_called()

    def test_comtypes_window_scope_uses_element_from_handle(self):
        handles = []

        class Rect:
            left, top, right, bottom = 10, 20, 210, 120

        class Element:
            CurrentBoundingRectangle = Rect()
            CurrentControlType = 50030
            CurrentName = "Scoped Window"
            CurrentIsEnabled = True
            CurrentIsOffscreen = False

            def FindAll(self, _scope, _condition):
                return types.SimpleNamespace(Length=0)

        root = Element()

        class Uia:
            def ElementFromHandle(self, hwnd):
                handles.append(hwnd)
                return root

            def GetRootElement(self):
                raise AssertionError("desktop root must not be read for scoped tree")

            def CreateTrueCondition(self):
                return object()

        fake_comtypes = types.ModuleType("comtypes")
        fake_comtypes.CoInitializeEx = lambda: None
        fake_client = types.ModuleType("comtypes.client")
        fake_client.GetModule = lambda _name: None
        fake_client.CreateObject = lambda *_args, **_kwargs: Uia()
        fake_comtypes.client = fake_client
        fake_gen = types.ModuleType("comtypes.gen")
        fake_uia = types.ModuleType("comtypes.gen.UIAutomationClient")
        fake_uia.CUIAutomation = object()
        fake_uia.IUIAutomation = object()
        fake_uia.TreeScope_Children = 1
        fake_uia.UIA_SelectionItemPatternId = 2
        with mock.patch.dict(sys.modules, {
            "comtypes": fake_comtypes,
            "comtypes.client": fake_client,
            "comtypes.gen": fake_gen,
            "comtypes.gen.UIAutomationClient": fake_uia,
        }):
            raws, _stats = ui_tree._uia_comtypes_snapshot(SCREEN, window_hwnd=4242)
        self.assertEqual(handles, [4242])
        self.assertEqual([raw["name"] for raw in raws], ["Scoped Window"])

    def test_comtypes_offscreen_popup_keeps_visible_child(self):
        class Rect:
            def __init__(self, left, top, right, bottom):
                self.left, self.top, self.right, self.bottom = left, top, right, bottom

        class Element:
            def __init__(self, name, control_type, class_name, offscreen, rect):
                self.CurrentName = name
                self.CurrentControlType = control_type
                self.CurrentClassName = class_name
                self.CurrentIsEnabled = True
                self.CurrentIsOffscreen = offscreen
                self.CurrentBoundingRectangle = rect
                self.children = []

            def FindAll(self, _scope, _condition):
                return types.SimpleNamespace(
                    Length=len(self.children),
                    GetElement=lambda i: self.children[i],
                )

        root = Element("Scope", 50032, "Notepad", False, Rect(0, 0, 300, 200))
        popup = Element("弹出窗口", 50032, "Popup", True, Rect(0, 0, 0, 0))
        edit = Element("查找", 50004, "TextBox", False, Rect(10, 10, 110, 30))
        popup.children = [edit]
        root.children = [popup]

        class Uia:
            def ElementFromHandle(self, _hwnd):
                return root
            def GetRootElement(self):
                raise AssertionError("desktop root must not be read for scoped tree")
            def CreateTrueCondition(self):
                return object()

        fake_comtypes = types.ModuleType("comtypes")
        fake_comtypes.CoInitializeEx = lambda: None
        fake_client = types.ModuleType("comtypes.client")
        fake_client.GetModule = lambda _name: None
        fake_client.CreateObject = lambda *_args, **_kwargs: Uia()
        fake_comtypes.client = fake_client
        fake_gen = types.ModuleType("comtypes.gen")
        fake_uia = types.ModuleType("comtypes.gen.UIAutomationClient")
        fake_uia.CUIAutomation = object()
        fake_uia.IUIAutomation = object()
        fake_uia.TreeScope_Children = 1
        fake_uia.UIA_SelectionItemPatternId = 2
        with mock.patch.dict(sys.modules, {
            "comtypes": fake_comtypes,
            "comtypes.client": fake_client,
            "comtypes.gen": fake_gen,
            "comtypes.gen.UIAutomationClient": fake_uia,
        }):
            raws, stats = ui_tree._uia_comtypes_snapshot(SCREEN, window_hwnd=4242)
        self.assertEqual([raw["name"] for raw in raws], ["Scope", "查找"])
        self.assertEqual(stats["offscreen_skipped"], 1)
        self.assertEqual(stats["visited"], 3)
        self.assertTrue(all("_traverse_offscreen_subtree" not in raw for raw in raws))

    def test_comtypes_listitem_treeitem_selected_survives(self):
        class Rect:
            left, top, right, bottom = 10, 20, 210, 120

        class Element:
            CurrentBoundingRectangle = Rect()
            CurrentIsEnabled = True
            CurrentIsOffscreen = False

            def __init__(self, name, control_type, selected):
                self.CurrentName = name
                self.CurrentControlType = control_type
                self.selected = selected
                self.children = []

            def FindAll(self, _scope, _condition):
                return types.SimpleNamespace(Length=len(self.children), GetElement=lambda i: self.children[i])

            def GetCurrentPattern(self, pattern_id):
                assert pattern_id == 2
                return types.SimpleNamespace(Current=types.SimpleNamespace(IsSelected=self.selected))

        root = Element("Scope", 50038, False)
        file_item = Element("A-proof", 50007, True)
        folder_item = Element("Z-DEST", 50024, False)
        root.children = [file_item, folder_item]

        class Uia:
            def ElementFromHandle(self, _hwnd):
                return root
            def GetRootElement(self):
                raise AssertionError("desktop root must not be read for scoped tree")
            def CreateTrueCondition(self):
                return object()

        fake_comtypes = types.ModuleType("comtypes")
        fake_comtypes.CoInitializeEx = lambda: None
        fake_client = types.ModuleType("comtypes.client")
        fake_client.GetModule = lambda _name: None
        fake_client.CreateObject = lambda *_args, **_kwargs: Uia()
        fake_comtypes.client = fake_client
        fake_gen = types.ModuleType("comtypes.gen")
        fake_uia = types.ModuleType("comtypes.gen.UIAutomationClient")
        fake_uia.CUIAutomation = object()
        fake_uia.IUIAutomation = object()
        fake_uia.TreeScope_Children = 1
        fake_uia.UIA_SelectionItemPatternId = 2
        with mock.patch.dict(sys.modules, {
            "comtypes": fake_comtypes,
            "comtypes.client": fake_client,
            "comtypes.gen": fake_gen,
            "comtypes.gen.UIAutomationClient": fake_uia,
        }):
            raws, _stats = ui_tree._uia_comtypes_snapshot(SCREEN, window_hwnd=4242)
        self.assertEqual([(raw["name"], raw.get("selected")) for raw in raws],
                         [("Scope", None), ("A-proof", True), ("Z-DEST", False)])

    def test_legacy_uia_window_scope_uses_control_from_handle(self):
        handles = []

        class Rect:
            left, top, width, height = 10, 20, 200, 100

        class Control:
            Name = "Scoped Legacy"
            ControlTypeName = "EditControl"
            IsEnabled = True
            BoundingRectangle = Rect()
            IsOffscreen = False

            def GetChildren(self):
                return []

        root = Control()
        fake = types.ModuleType("uiautomation")
        fake.ControlFromHandle = lambda hwnd: handles.append(hwnd) or root
        fake.GetRootControl = lambda: (_ for _ in ()).throw(AssertionError("desktop root read"))
        with mock.patch.dict(sys.modules, {"uiautomation": fake}):
            raws, _stats = ui_tree._uia_uiautomation_snapshot(SCREEN, window_hwnd=4242)
        self.assertEqual(handles, [4242])
        self.assertEqual([raw["name"] for raw in raws], ["Scoped Legacy"])


# ─── ΝΩ-50: 假 AT-SPI 树（pyatspi Accessible 方言 —— Linux 适配器离线覆盖）───

# 假 StateSet 的两个状态位（真 pyatspi 的 STATE_ENABLED/STATE_SHOWING 是模块级常量）
_ST_ENABLED, _ST_SHOWING, _ST_SELECTED = 1, 2, 4
_ST_OK = (_ST_ENABLED, _ST_SHOWING)


class _FakeStateSet:
    def __init__(self, *states: int):
        self._states = set(states)

    def contains(self, state: int) -> bool:
        return state in self._states


class _FakeAtspiRect:
    """AT-SPI Extents 方言：属性访问 x/y/width/height。"""

    def __init__(self, rect: dict):
        self.x, self.y = rect["x"], rect["y"]
        self.width, self.height = rect["width"], rect["height"]


class _FakeAtspiComponent:
    """Component 接口桩：getExtents(coords) —— 供 queryComponent 路径。"""

    def __init__(self, rect: dict):
        self._rect = _FakeAtspiRect(rect)

    def getExtents(self, _coords: int) -> _FakeAtspiRect:
        return self._rect


class _FakeAtspiNode:
    """假 pyatspi Accessible：name/role/extents/states/children/失败模式全可编程。

    覆盖的字段面与真 AT-SPI Accessible 一致：name（属性）、getRoleName()、
    childCount/getChildAtIndex、getExtents()（旧顶层枚举直连方言）、
    queryComponent()（Component 接口）、getStates()（StateSet.contains）。
    ``states=None`` → getStates() 抛（状态读不到的保守路径）；
    ``component_rect`` 缺席 → queryComponent() 抛 NotImplementedError。
    """

    def __init__(self, name="", role_name="panel",
                 rect: dict | None = None, children=(), states: tuple | None = None,
                 component_rect: dict | None = None,
                 extents_raise: bool = False, child_raise: bool = False):
        self.name = name
        self._role_name = role_name
        self._rect = dict(rect or {"x": 10, "y": 10, "width": 100, "height": 50})
        self._children = list(children)
        self._states = _FakeStateSet(*states) if states is not None else None
        self._component = _FakeAtspiComponent(component_rect) if component_rect else None
        self._extents_raise = extents_raise
        self._child_raise = child_raise

    def getRoleName(self) -> str:
        return self._role_name

    @property
    def childCount(self) -> int:
        if self._child_raise:
            raise RuntimeError("accessible vanished")
        return len(self._children)

    def getChildAtIndex(self, i: int):
        if self._child_raise:
            raise RuntimeError("accessible vanished")
        return self._children[i]

    def getExtents(self) -> _FakeAtspiRect:
        if self._extents_raise:
            raise RuntimeError("dead object")
        return _FakeAtspiRect(self._rect)

    def queryComponent(self):
        if self._component is None:
            raise NotImplementedError("no component interface")
        return self._component

    def getStates(self) -> _FakeStateSet:
        if self._states is None:
            raise RuntimeError("states unavailable")
        return self._states


def _fake_pyatspi_module(desktop: _FakeAtspiNode) -> types.ModuleType:
    """假 pyatspi 模块：Registry.getDesktop + 状态/坐标常量（sys.modules 注入用）。"""
    mod = types.ModuleType("pyatspi")
    mod.STATE_ENABLED = _ST_ENABLED
    mod.STATE_SHOWING = _ST_SHOWING
    mod.STATE_SELECTED = _ST_SELECTED
    mod.DESKTOP_COORDS = 0

    class _Registry:
        @staticmethod
        def getDesktop(_i: int) -> _FakeAtspiNode:
            return desktop

    mod.Registry = _Registry
    return mod


def _atspi_walk(desktop: _FakeAtspiNode, screen_px=SCREEN):
    """假 pyatspi 注入后跑真适配器 ``_atspi_snapshot``（零 D-Bus）。"""
    with mock.patch.dict(sys.modules, {"pyatspi": _fake_pyatspi_module(desktop)}):
        return _atspi_snapshot(screen_px)


def _atspi_chain(length: int, **kwargs) -> _FakeAtspiNode:
    """长度 length 的单叉链（desktop 为第 0 层）—— 钉死深度护栏。"""
    node = _FakeAtspiNode(name=f"d{length - 1}", **kwargs)
    for i in range(length - 2, -1, -1):
        node = _FakeAtspiNode(name=f"d{i}", children=[node])
    return node


class AtspiAdapterTests(unittest.TestCase):
    """ΝΩ-50: Linux AT-SPI 适配器 —— 与 Windows UIA 同律的护栏/剪枝/role 方言。

    集成路径诚实注记：真机 Linux（AT-SPI 总线 + python3-pyatspi）路径未
    验证 —— 本机是 Windows 开发机（无 AT-SPI 守护/总线）。本类以假
    pyatspi 模块离线锁死适配器装配与纯遍历核心的对接；真机冒烟（含
    queryComponent/getStates 的真实方言差异）待 Linux 硬件在场补验。
    """

    def test_guardrail_constants_single_source(self):
        # 三件套单源：数值 = R37 Windows 落地值；_UIA_* 旧名是同一对象别名
        self.assertEqual((_TREE_MAX_DEPTH, _TREE_MAX_CHILDREN, _TREE_MAX_ELEMENTS), (12, 64, 800))
        self.assertIs(_UIA_MAX_DEPTH, _TREE_MAX_DEPTH)
        self.assertIs(_UIA_MAX_CHILDREN, _TREE_MAX_CHILDREN)
        self.assertIs(_UIA_MAX_ELEMENTS, _TREE_MAX_ELEMENTS)
        # 词表交集对齐（Windows/Linux 同律 role 方言的核心成员）
        shared = set(_ATSPI_ROLE_NAME_ROLES.values()) & set(_UIA_CONTROL_TYPE_ROLES.values())
        for role in ("button", "checkbox", "combobox", "edit", "menu", "menubar",
                     "menuitem", "text", "list", "listitem", "progressbar", "slider",
                     "spinner", "statusbar", "tab", "tabitem", "toolbar", "tooltip",
                     "tree", "table", "image", "hyperlink", "window", "pane", "group",
                     "separator", "document", "calendar", "radiobutton", "scrollbar"):
            self.assertIn(role, shared, role)

    def test_deep_dfs_collects_below_toplevel(self):
        # 旧骨架只见 desktop 顶层；深度 DFS 下钻 3 层（Linux L1 召回对齐 Windows）
        desktop = _FakeAtspiNode(name="desktop", role_name="desktop frame", children=[
            _FakeAtspiNode(name="app", role_name="frame", children=[
                _FakeAtspiNode(name="dlg", role_name="dialog", children=[
                    _FakeAtspiNode(name="btn", role_name="push button"),
                ]),
            ]),
        ])
        els, stats = _atspi_walk(desktop)
        self.assertEqual([e["name"] for e in els], ["desktop", "app", "dlg", "btn"])
        # 'desktop frame' 未映射 → 小写原名（开集旧方言）；frame/dialog → window 同词表
        self.assertEqual([e["role"] for e in els], ["desktop frame", "window", "window", "button"])
        self.assertEqual(stats["max_depth_seen"], 3)
        self.assertFalse(stats["budget_hit"])

    def test_depth_cap_uses_windows_constants(self):
        # 20 层链、护栏 12：恰收 d0..d12（与 WalkCoreTests.test_depth_cap 同律，
        # 但走真适配器默认常量 —— 不降参注入）
        desktop = _atspi_chain(20)
        els, stats = _atspi_walk(desktop)
        self.assertEqual([e["name"] for e in els], [f"d{i}" for i in range(_TREE_MAX_DEPTH + 1)])
        self.assertEqual(stats["max_depth_seen"], _TREE_MAX_DEPTH)
        self.assertGreaterEqual(stats["depth_pruned"], 1)

    def test_budget_cap_hard_stops(self):
        # 64 叉 × 2 层（1+64+4096=4161 潜在节点，每层恰 64 不触发宽度截断）
        # —— 预算 800 先于树的规模起作用：恰收 800 即停（budget_hit 置位）
        desktop = _FakeAtspiNode(name="d", children=[
            _FakeAtspiNode(name=f"k{i}", children=[
                _FakeAtspiNode(name=f"k{i}_{j}") for j in range(64)
            ]) for i in range(64)
        ])
        els, stats = _atspi_walk(desktop)
        self.assertEqual(len(els), _TREE_MAX_ELEMENTS)
        self.assertTrue(stats["budget_hit"])
        self.assertLess(stats["visited"], 1 + 64 + 64 * 64)  # 真的提前停了，不是走完再截
        self.assertEqual(els[0]["name"], "d")
        self.assertEqual(els[1]["name"], "k0")
        self.assertEqual(els[2]["name"], "k0_0")  # 先序 DFS：k0 的子先于 k1

    def test_children_cap_truncates_per_level(self):
        # 70 子、每层 64：保序截前 64（与 Windows 同律同常量）
        desktop = _FakeAtspiNode(name="d", children=[
            _FakeAtspiNode(name=f"k{i}") for i in range(70)
        ])
        els, stats = _atspi_walk(desktop)
        self.assertEqual(
            [e["name"] for e in els], ["d"] + [f"k{i}" for i in range(_TREE_MAX_CHILDREN)],
        )
        self.assertEqual(stats["width_pruned"], 70 - _TREE_MAX_CHILDREN)

    def test_showing_absent_prunes_subtree_states_unreadable_keeps(self):
        # STATE_SHOWING 缺席（AT-SPI 版 IsOffscreen）→ 元素+子树剪；
        # getStates() 抛（读不到）→ 保守保留（无 offscreen 键 —— 与 UIA 同策）
        hidden = _FakeAtspiNode(name="hidden", states=(_ST_ENABLED,),
                                children=[_FakeAtspiNode(name="hidden-child")])
        blind = _FakeAtspiNode(name="blind")  # states=None → getStates 抛
        desktop = _FakeAtspiNode(name="d", children=[hidden, blind])
        els, stats = _atspi_walk(desktop)
        self.assertEqual([e["name"] for e in els], ["d", "blind"])
        self.assertEqual(stats["offscreen_skipped"], 1)
        self.assertEqual(stats["visited"], 3)  # hidden 后代一次都没被访问

    def test_state_dialect_enabled_disabled(self):
        # STATE_ENABLED → 'enabled'/'disabled'；states 读不到 → 键缺席（None）
        desktop = _FakeAtspiNode(name="d", children=[
            _FakeAtspiNode(name="on", role_name="push button", states=_ST_OK),
            _FakeAtspiNode(name="off", role_name="push button", states=(_ST_SHOWING,)),
        ])
        els, _ = _atspi_walk(desktop)
        self.assertEqual([e.get("state") for e in els], [None, "enabled", "disabled"])

    def test_selected_tab_identity_survives_atspi_adapter(self):
        desktop = _FakeAtspiNode(name="tabs", role_name="page tab list", children=[
            _FakeAtspiNode(name="Inbox", role_name="page tab", states=_ST_OK + (_ST_SELECTED,)),
            _FakeAtspiNode(name="Archive", role_name="page tab", states=_ST_OK),
        ])
        els, _ = _atspi_walk(desktop)
        tabs = [e for e in els if e["role"] == "tabitem"]
        self.assertEqual([e.get("selected") for e in tabs], [True, False])
        self.assertNotIn("selected", els[0])

    def test_degenerate_and_fully_offscreen_rect_pruned(self):
        # 零宽父：元素剪、子树照走；全然屏外（x≥sw）：剪 —— 与 Windows 同律
        bad_parent = _FakeAtspiNode(
            name="bp", rect={"x": 0, "y": 0, "width": 0, "height": 10},
            children=[_FakeAtspiNode(name="child")],
        )
        out = _FakeAtspiNode(name="out", rect={"x": 5000, "y": 0, "width": 50, "height": 50})
        desktop = _FakeAtspiNode(name="d", children=[bad_parent, out])
        els, stats = _atspi_walk(desktop, screen_px=SCREEN)
        self.assertEqual([e["name"] for e in els], ["d", "child"])
        self.assertEqual(stats["degenerate_rect"], 2)

    def test_component_interface_face_preferred(self):
        # queryComponent().getExtents(coords) 优先；缺席时才回落旧 getExtents()
        comp = _FakeAtspiNode(
            name="c", component_rect={"x": 1, "y": 2, "width": 3, "height": 4},
            rect={"x": 9, "y": 9, "width": 9, "height": 9},
        )
        els, _ = _atspi_walk(comp)
        self.assertEqual(els[0]["rect"], {"x": 1, "y": 2, "width": 3, "height": 4})
        legacy = _FakeAtspiNode(name="l")  # 无 Component 接口 → 旧直连方言
        els2, _ = _atspi_walk(legacy)
        self.assertEqual(els2[0]["rect"], {"x": 10, "y": 10, "width": 100, "height": 50})

    def test_extents_failure_drops_element_keeps_children(self):
        # 双 extents 路径全失败 → describe None：元素放弃、子树照走
        dead = _FakeAtspiNode(name="dead", extents_raise=True,
                              children=[_FakeAtspiNode(name="alive")])
        desktop = _FakeAtspiNode(name="d", children=[dead])
        els, _ = _atspi_walk(desktop)
        self.assertEqual([e["name"] for e in els], ["d", "alive"])

    def test_child_enumeration_failure_treated_as_leaf(self):
        # childCount/getChildAtIndex 抛（元素消亡）→ 按无子处理，绝不上抛
        ghost = _FakeAtspiNode(name="ghost", child_raise=True,
                               children=[_FakeAtspiNode(name="never")])
        desktop = _FakeAtspiNode(name="d", children=[ghost])
        els, _ = _atspi_walk(desktop)
        self.assertEqual([e["name"] for e in els], ["d", "ghost"])

    def test_role_mapping_table(self):
        # 名称键 → Windows 同词表；未映射 → 小写原名（开集）；空/None → unknown
        self.assertEqual(_atspi_role_from_name("push button"), "button")
        self.assertEqual(_atspi_role_from_name("toggle button"), "button")
        self.assertEqual(_atspi_role_from_name("check box"), "checkbox")
        self.assertEqual(_atspi_role_from_name("combo box"), "combobox")
        self.assertEqual(_atspi_role_from_name("entry"), "edit")
        self.assertEqual(_atspi_role_from_name("page tab list"), "tab")
        self.assertEqual(_atspi_role_from_name("page tab"), "tabitem")
        self.assertEqual(_atspi_role_from_name("radio button"), "radiobutton")
        self.assertEqual(_atspi_role_from_name("menu item"), "menuitem")
        self.assertEqual(_atspi_role_from_name("spin button"), "spinner")
        self.assertEqual(_atspi_role_from_name("Dial"), "dial")  # 未映射 → 旧小写方言
        self.assertEqual(_atspi_role_from_name(None), "unknown")
        self.assertEqual(_atspi_role_from_name(""), "unknown")
        for role in _ATSPI_ROLE_NAME_ROLES.values():
            self.assertRegex(role, r"^[a-z]+$")  # 映射值全部落入闭词表形态

    def test_pyatspi_missing_honest_fault(self):
        # pyatspi 缺席 → 诚实 import fault（零回归：旧顶层枚举同款信封）
        with mock.patch.dict(sys.modules, {"pyatspi": None}):
            els, fault = asyncio.run(L1TreeBackend("xlib")._extract_xlib(None, SCREEN))
        self.assertEqual(els, [])
        self.assertIn("pyatspi import failed", fault)
        self.assertIn("python3-pyatspi", fault)

    def test_extract_xlib_full_path_dialect_and_pool(self):
        # 端到端（假 pyatspi + 共享有界无障碍池）：像素 rect → UIElement 方言；extract 再归一化
        from dsh_physical.executors import A11Y_POOL, A11Y_READ_TIMEOUT_S

        seen = []

        async def run_bounded(name, fn, *args, timeout_s, **kwargs):
            seen.append((name, timeout_s))
            return fn(*args, **kwargs)

        desktop = _FakeAtspiNode(name="d", children=[
            _FakeAtspiNode(name="btn", role_name="push button", states=_ST_OK),
        ])
        with mock.patch.dict(sys.modules, {"pyatspi": _fake_pyatspi_module(desktop)}), \
                mock.patch.object(ui_tree, "run_in_if_idle_bounded", new=mock.AsyncMock(
                    side_effect=run_bounded,
                )) as run:
            els, fault = asyncio.run(L1TreeBackend("xlib")._extract_xlib(None, SCREEN))
            self.assertIsNone(fault)
            self.assertEqual([e.name for e in els], ["d", "btn"])
            self.assertEqual([e.role for e in els], ["pane", "button"])  # panel→pane 同词表
            self.assertEqual([e.state for e in els], [None, "enabled"])
            # L1TreeBackend.extract 全路径：归一化 + region 过滤（J 纪元方言）
            els2, fault2 = asyncio.run(L1TreeBackend("xlib").extract(None, SCREEN))
        self.assertIsNone(fault2)
        self.assertEqual(seen, [(A11Y_POOL, A11Y_READ_TIMEOUT_S)] * 2)
        self.assertEqual(run.await_count, 2)
        r = els2[-1].rect
        self.assertTrue(all(0.0 <= r[k] <= 1.0 for k in ("x", "y", "width", "height")))
        self.assertAlmostEqual(r["width"], 100 / 1920)

    def test_extract_xlib_timeout_is_honest_fault(self):
        with mock.patch.object(ui_tree, "run_in_if_idle_bounded", new=mock.AsyncMock(
            side_effect=asyncio.TimeoutError,
        )):
            els, fault = asyncio.run(L1TreeBackend("xlib")._extract_xlib(None, SCREEN))
        self.assertEqual(els, [])
        self.assertIn("timed out", fault)

    def test_auto_backend_resolves_linux_to_xlib(self):
        # auto 分派方言零回归：linux → xlib（历史名，实装 AT-SPI）
        with mock.patch.object(ui_tree.sys, "platform", "linux"):
            self.assertEqual(L1TreeBackend("auto")._impl, "xlib")


# ─── ΝΩ-35：仲裁对齐桶剪枝等值用例（旧 O(L1×L2) 直积扫为内联参照）───


def _rand_elements(n: int, seed: int, spread: float = 0.05) -> list:
    rng = np.random.RandomState(seed)
    els = []
    for i in range(n):
        x, y = float(rng.rand() * 0.95), float(rng.rand() * 0.95)
        w, h = float(0.004 + rng.rand() * spread), float(0.004 + rng.rand() * spread)
        els.append(ui_tree.UIElement(
            source="L1-tree", role="text", name=f"e{i}",
            rect={"x": x, "y": y, "width": w, "height": h},
        ))
    return els


def _ref_align_brute(l1: list, l2: list, iou_threshold: float = 0.3) -> tuple[list, int]:
    """旧实现（全积扫）—— 等值参照。"""
    aligned = []
    used_l2 = [False] * len(l2)
    conflicts = 0
    for e1 in l1:
        best_iou = 0.0
        best_j = -1
        for j, e2 in enumerate(l2):
            if used_l2[j]:
                continue
            iou = ui_tree._iou(e1.rect, e2.rect)
            if iou > best_iou:
                best_iou = iou
                best_j = j
        if best_iou >= iou_threshold and best_j >= 0:
            e2 = l2[best_j]
            used_l2[best_j] = True
            aligned.append(ui_tree.UIElement(
                source="L1-tree", role=e1.role,
                name=e2.name if e2.name else e1.name,
                state=e1.state, selected=e1.selected, score=e2.score, rect=e1.rect,
            ))
        else:
            aligned.append(e1)
            conflicts += 1
    for j, e2 in enumerate(l2):
        if not used_l2[j]:
            aligned.append(e2)
            conflicts += 1
    return aligned, conflicts


def _fingerprint(els: list) -> list:
    return [(e.source, e.role, e.name, e.state, tuple(sorted(e.rect.items()))) for e in els]


class AlignElementsTests(unittest.TestCase):
    """ΝΩ-35：_align_elements 桶剪枝（>4096 对触发）与直积扫逐元素等值。"""

    def test_merge_dialect_and_conflict_count(self):
        # 同位 L1/L2 → 合并（L1 role/state + L2 name、rect 用 L1）；错位 → 各留 + 2 冲突
        a = ui_tree.UIElement(source="L1-tree", role="button", name="",
                              rect={"x": 0.1, "y": 0.1, "width": 0.2, "height": 0.1})
        b = ui_tree.UIElement(source="L2-ocr", role="text", name="OK", score=0.9,
                              rect={"x": 0.1, "y": 0.1, "width": 0.2, "height": 0.1})
        aligned, conflicts = ui_tree._align_elements([a], [b])
        self.assertEqual(conflicts, 0)
        self.assertEqual(aligned[0].name, "OK")
        self.assertEqual(aligned[0].role, "button")
        self.assertEqual(aligned[0].rect, a.rect)
        far = ui_tree.UIElement(source="L2-ocr", role="text", name="X",
                                rect={"x": 0.7, "y": 0.7, "width": 0.05, "height": 0.05})
        aligned2, conflicts2 = ui_tree._align_elements([a], [far])
        self.assertEqual(conflicts2, 2)  # L1 独有 + L2 独有各计 1
        self.assertEqual([e.source for e in aligned2], ["L1-tree", "L2-ocr"])

    def test_merge_preserves_selected_and_ocr_score(self):
        rect = {"x": 0.1, "y": 0.1, "width": 0.2, "height": 0.1}
        selected = ui_tree.UIElement(
            source="L1-tree", role="tabitem", name="Alpha", state="enabled",
            selected=True, rect=dict(rect),
        )
        ocr = ui_tree.UIElement(
            source="L2-ocr", role="text", name="Alpha", score=0.82, rect=dict(rect),
        )
        aligned, conflicts = ui_tree._align_elements([selected], [ocr])
        self.assertEqual(conflicts, 0)
        self.assertIs(aligned[0].selected, True)
        self.assertEqual(aligned[0].score, 0.82)
        self.assertEqual(aligned[0].to_dict()["selected"], True)
        self.assertEqual(aligned[0].to_dict()["score"], 0.82)

        unknown = ui_tree.UIElement(source="L1-tree", role="tabitem", name="Beta", rect=dict(rect))
        no_score = ui_tree.UIElement(source="L2-ocr", role="text", name="Beta", rect=dict(rect))
        merged, _ = ui_tree._align_elements([unknown], [no_score])
        self.assertNotIn("selected", merged[0].to_dict())
        self.assertNotIn("score", merged[0].to_dict())

    def test_greedy_first_max_tie_break(self):
        # 两个等 IoU 候选 → 首达最大语义（保留更早的 j；严格 > 才更新）
        e1 = ui_tree.UIElement(source="L1-tree", role="text", name="",
                               rect={"x": 0.0, "y": 0.0, "width": 0.2, "height": 0.2})
        j0 = ui_tree.UIElement(source="L2-ocr", role="text", name="first",
                               rect={"x": 0.0, "y": 0.0, "width": 0.2, "height": 0.2})
        j1 = ui_tree.UIElement(source="L2-ocr", role="text", name="second",
                               rect={"x": 0.0, "y": 0.0, "width": 0.2, "height": 0.2})
        aligned, conflicts = ui_tree._align_elements([e1], [j0, j1])
        self.assertEqual(aligned[0].name, "first")  # IoU 并列 → 不更新（严格 >）
        self.assertEqual(conflicts, 1)  # 剩余 L2 独有

    def test_bucket_path_random_equivalence(self):
        # 70×75=5250 对 > 4096 → 桶剪枝路径；与直积扫参照逐元素等值
        for seed in (1, 2, 3):
            l1 = _rand_elements(70, seed)
            l2 = _rand_elements(75, seed + 100)
            new_a, new_c = ui_tree._align_elements(l1, l2)
            ref_a, ref_c = _ref_align_brute(l1, l2)
            self.assertEqual(new_c, ref_c, f"seed={seed}")
            self.assertEqual(_fingerprint(new_a), _fingerprint(ref_a), f"seed={seed}")

    def test_bucket_path_touching_grid_boundaries(self):
        # 恰在 1/16 网格线上相触/对齐的框（区间相触 IoU=0 的剪枝边界工况）
        grid_els = [
            ui_tree.UIElement(source="L1-tree", role="text", name=f"g{i}",
                              rect={"x": i * 0.0625, "y": 0.0, "width": 0.0625, "height": 1.0})
            for i in range(16)
        ]
        l2 = _rand_elements(75, 10)
        new_a, new_c = ui_tree._align_elements(grid_els, l2)  # 16×75=1200 ≤ 4096 直积
        ref_a, ref_c = _ref_align_brute(grid_els, l2)
        self.assertEqual((new_c, _fingerprint(new_a)), (ref_c, _fingerprint(ref_a)))
        # 强制桶路径：同一工况扩到 41×100=4100 对
        wide = grid_els + _rand_elements(25, 11)
        big_l2 = l2 + _rand_elements(25, 12)
        new_a, new_c = ui_tree._align_elements(wide, big_l2)
        ref_a, ref_c = _ref_align_brute(wide, big_l2)
        self.assertEqual(new_c, ref_c)
        self.assertEqual(_fingerprint(new_a), _fingerprint(ref_a))

    def test_bucket_path_fullscreen_frames_and_big_spread(self):
        # 全屏巨型框（跨全部 256 桶 → 候选退化为全积）+ 大面积重叠散布
        for seed, spread in ((6, 0.05), (7, 0.4)):
            rng = np.random.RandomState(seed)
            l1, l2 = _rand_elements(70, seed, spread=spread), _rand_elements(75, seed + 50, spread=spread)
            # 注入全屏框（5% 概率工况的确定性版本）
            l1.append(ui_tree.UIElement(source="L1-tree", role="window", name="full",
                                        rect={"x": 0.0, "y": 0.0, "width": 1.0, "height": 1.0}))
            l2.append(ui_tree.UIElement(source="L2-ocr", role="text", name="FULL",
                                        rect={"x": 0.0, "y": 0.0, "width": 1.0, "height": 1.0}))
            new_a, new_c = ui_tree._align_elements(l1, l2)
            ref_a, ref_c = _ref_align_brute(l1, l2)
            self.assertEqual(new_c, ref_c, f"seed={seed}")
            self.assertEqual(_fingerprint(new_a), _fingerprint(ref_a), f"seed={seed}")
            # 全屏框应与 FULL 匹配合并（IoU=1）
            self.assertIn(("L1-tree", "window", "FULL"), [(s, r, n) for s, r, n, _, _ in _fingerprint(new_a)])

    def test_zero_width_rect_no_match_no_crash(self):
        # 零宽/零高 rect：IoU≡0 → 不匹配、不抛（剪枝空区间工况）
        z = ui_tree.UIElement(source="L1-tree", role="text", name="z",
                              rect={"x": 0.5, "y": 0.5, "width": 0.0, "height": 0.2})
        o = ui_tree.UIElement(source="L2-ocr", role="text", name="o",
                              rect={"x": 0.5, "y": 0.5, "width": 0.2, "height": 0.2})
        aligned, conflicts = ui_tree._align_elements([z], [o])
        self.assertEqual(conflicts, 2)
        self.assertEqual([e.name for e in aligned], ["z", "o"])


class HitTestActionabilityTests(unittest.TestCase):
    def test_uses_the_first_interactive_ancestor_and_preserves_unknown(self):
        from dsh_physical import hit_test

        button = types.SimpleNamespace(
            ControlTypeName="ButtonControl", IsEnabled=False, Name="Apply",
            GetParentControl=lambda: None,
        )
        leaf = types.SimpleNamespace(
            ControlTypeName="TextControl", IsEnabled=True, Name="Apply",
            GetParentControl=lambda: button,
        )
        fake = types.SimpleNamespace(ControlFromPoint=lambda x, y: leaf)
        with mock.patch.dict(sys.modules, {"uiautomation": fake}), \
                mock.patch.object(hit_test, "ensure_process_dpi_awareness"):
            hit = hit_test.hit_test(12, 23)
            self.assertEqual(hit["matched_depth"], 1)
            self.assertIs(hit["enabled"], False)
            del button.IsEnabled
            self.assertNotIn("enabled", hit_test.hit_test(12, 23))
            button.IsEnabled = "False"
            self.assertNotIn("enabled", hit_test.hit_test(12, 23))
            leaf.ControlTypeName = "ButtonControl"
            self.assertIs(hit_test.hit_test(12, 23)["enabled"], True)


class HitTestBatchPoolDisciplineTests(unittest.TestCase):
    @staticmethod
    def _run_if_idle_bounded(name, fn, *args, timeout_s, **kwargs):
        return fn(*args, **kwargs)

    def test_batch_uia_query_uses_uia_pool_and_preserves_pixel_domain(self):
        from types import SimpleNamespace

        from dsh_physical import hit_test, routes
        from dsh_physical.executors import UIA_POOL, UIA_READ_TIMEOUT_S

        input_ctrl = mock.Mock()
        input_ctrl.get_screen_size = mock.AsyncMock(return_value=(1280, 720))
        deps = {
            "config": SimpleNamespace(funnel=SimpleNamespace(l1_backend="uiautomation")),
            "input": input_ctrl,
        }

        def query(pixels):
            return [
                {"available": True, "classification": "control", "pixel": {"x": x, "y": y}}
                for x, y in pixels
            ]

        with mock.patch.object(routes, "_get", side_effect=deps.__getitem__), \
                mock.patch.object(routes, "run_in_if_idle_bounded", new=mock.AsyncMock(
                    side_effect=self._run_if_idle_bounded,
                )) as run, \
                mock.patch.object(hit_test, "hit_test_batch", side_effect=query) as batch:
            response = asyncio.run(routes.hit_test_batch(routes.HitTestBatchRequest(
                points=[{"x": 0.5, "y": 0.25}, {"x": 1.0, "y": 1.0}],
            )))
        self.assertEqual(response["status"], "success", response)
        run.assert_awaited_once_with(
            UIA_POOL, batch, [(640, 180), (1279, 719)], timeout_s=UIA_READ_TIMEOUT_S,
        )
        batch.assert_called_once_with([(640, 180), (1279, 719)])
        self.assertEqual([r["pixel"] for r in response["data"]["results"]],
                         [{"x": 640, "y": 180}, {"x": 1279, "y": 719}])

    def test_single_uia_query_uses_uia_pool(self):
        from types import SimpleNamespace

        from dsh_physical import hit_test, routes
        from dsh_physical.executors import UIA_POOL, UIA_READ_TIMEOUT_S

        input_ctrl = mock.Mock()
        input_ctrl.get_screen_size = mock.AsyncMock(return_value=(1280, 720))
        deps = {
            "config": SimpleNamespace(funnel=SimpleNamespace(l1_backend="uiautomation")),
            "input": input_ctrl,
        }
        result = {"available": True, "classification": "control"}
        with mock.patch.object(routes, "_get", side_effect=deps.__getitem__), \
                mock.patch.object(routes, "run_in_if_idle_bounded", new=mock.AsyncMock(
                    side_effect=self._run_if_idle_bounded,
                )) as run, \
                mock.patch.object(hit_test, "hit_test", return_value=result) as query:
            response = asyncio.run(routes.hit_test(routes.HitTestRequest(x=0.5, y=0.25)))
        self.assertEqual(response["status"], "success", response)
        run.assert_awaited_once_with(
            UIA_POOL, query, 640, 180, timeout_s=UIA_READ_TIMEOUT_S,
        )
        query.assert_called_once_with(640, 180)
        self.assertEqual(response["data"]["pixel"], {"x": 640, "y": 180})

    def test_focus_rect_uses_uia_pool(self):
        from types import SimpleNamespace

        from dsh_physical import focus_rect, routes
        from dsh_physical.executors import UIA_POOL, UIA_READ_TIMEOUT_S

        input_ctrl = mock.Mock()
        input_ctrl.get_screen_size = mock.AsyncMock(return_value=(1280, 720))
        deps = {"input": input_ctrl}
        shot = {
            "available": True,
            "rect": {"left": 100, "top": 50, "width": 200, "height": 40},
            "control_type": "EditControl",
        }
        with mock.patch.object(routes, "_get", side_effect=deps.__getitem__), \
                mock.patch.object(routes, "run_in_if_idle_bounded", new=mock.AsyncMock(
                    side_effect=self._run_if_idle_bounded,
                )) as run, \
                mock.patch.object(focus_rect, "focused_element_rect", return_value=shot) as probe:
            response = asyncio.run(routes.focus_rect())
        self.assertEqual(response["status"], "success", response)
        run.assert_awaited_once_with(
            UIA_POOL, probe, timeout_s=UIA_READ_TIMEOUT_S,
        )
        probe.assert_called_once_with()
        self.assertEqual(response["data"]["control_type"], "EditControl")
        self.assertAlmostEqual(response["data"]["rect"]["x"], 100 / 1280)

    def test_uia_routes_timeout_return_action_timeout_envelope(self):
        from types import SimpleNamespace

        from dsh_physical import routes

        input_ctrl = mock.Mock()
        input_ctrl.get_screen_size = mock.AsyncMock(return_value=(1280, 720))
        deps = {
            "config": SimpleNamespace(funnel=SimpleNamespace(l1_backend="uiautomation")),
            "input": input_ctrl,
        }
        with mock.patch.object(routes, "_get", side_effect=deps.__getitem__), \
                mock.patch.object(routes, "run_in_if_idle_bounded", new=mock.AsyncMock(
                    side_effect=asyncio.TimeoutError,
                )):
            responses = [
                asyncio.run(routes.focus_rect()),
                asyncio.run(routes.hit_test(routes.HitTestRequest(x=0.5, y=0.25))),
                asyncio.run(routes.hit_test_batch(routes.HitTestBatchRequest(
                    points=[{"x": 0.5, "y": 0.25}],
                ))),
            ]
        for response in responses:
            self.assertEqual(response["status"], "failure", response)
            self.assertEqual(response["error"]["kind"], "action_timeout", response)

    def test_disabled_l1_batch_does_not_enter_any_executor(self):
        from types import SimpleNamespace

        from dsh_physical import hit_test, routes

        deps = {"config": SimpleNamespace(funnel=SimpleNamespace(l1_backend="disabled"))}
        with mock.patch.object(routes, "_get", side_effect=deps.__getitem__), \
                mock.patch.object(routes, "run_in_if_idle_bounded", new=mock.AsyncMock()) as run, \
                mock.patch.object(hit_test, "hit_test_batch") as batch:
            response = asyncio.run(routes.hit_test_batch(routes.HitTestBatchRequest(
                points=[{"x": 0.0, "y": 0.0}, {"x": 1.0, "y": 1.0}],
            )))
        self.assertEqual(response["status"], "success")
        self.assertEqual(len(response["data"]["results"]), 2)
        self.assertTrue(all(r["available"] is False and r["classification"] == "unavailable"
                            for r in response["data"]["results"]))
        run.assert_not_awaited()
        batch.assert_not_called()


class UiaTreePoolDisciplineTests(unittest.TestCase):
    def test_dfs_and_bfs_use_bounded_uia_pool(self):
        from dsh_physical.executors import UIA_POOL, UIA_TREE_READ_TIMEOUT_S

        seen = []

        async def run_if_idle_bounded(name, fn, *args, timeout_s, **kwargs):
            seen.append((name, timeout_s))
            return fn(*args, **kwargs)

        fake_ua = types.ModuleType("uiautomation")
        fake_ua.GetRootControl = lambda: types.SimpleNamespace(GetChildren=lambda: [])
        with mock.patch.object(ui_tree, "_uia_comtypes_snapshot", return_value=([], {})), \
                mock.patch.object(ui_tree, "run_in_if_idle_bounded", new=mock.AsyncMock(
                    side_effect=run_if_idle_bounded,
                )) as run, \
                mock.patch.dict(sys.modules, {"uiautomation": fake_ua}):
            asyncio.run(L1TreeBackend("uiautomation")._extract_uiautomation(None, SCREEN))
            asyncio.run(L1TreeBackend("uiautomation")._extract_uiautomation_bfs(None, False))
        self.assertEqual(seen, [(UIA_POOL, UIA_TREE_READ_TIMEOUT_S)] * 2)
        self.assertEqual(run.await_count, 2)

    def test_dfs_and_bfs_timeout_are_honest_faults(self):
        with mock.patch.object(ui_tree, "run_in_if_idle_bounded", new=mock.AsyncMock(
            side_effect=asyncio.TimeoutError,
        )):
            dfs_elements, dfs_fault = asyncio.run(
                L1TreeBackend("uiautomation")._extract_uiautomation(None, SCREEN)
            )
            bfs_elements, bfs_fault = asyncio.run(
                L1TreeBackend("uiautomation")._extract_uiautomation_bfs(None, False)
            )
        self.assertEqual(dfs_elements, [])
        self.assertEqual(bfs_elements, [])
        self.assertIn("timed out", dfs_fault)
        self.assertIn("timed out", bfs_fault)


class FunnelArbitrationPoolTests(unittest.TestCase):
    """ΝΩ-35：_align_elements 经 TREE_POOL 入池后的漏斗端到端（mock L1/L2）。"""

    def test_aligned_consensus_shortcircuits_l3(self):
        from unittest.mock import AsyncMock

        from dsh_physical.config import FunnelConfig

        funnel = ui_tree.UIFunnel(FunnelConfig(
            l1_backend="disabled", l2_backend="disabled", l3_backend="stub",
        ))
        rect = {"x": 0.1, "y": 0.1, "width": 0.2, "height": 0.1}
        el1 = ui_tree.UIElement(source="L1-tree", role="button", name="", rect=dict(rect))
        el2 = ui_tree.UIElement(source="L2-ocr", role="text", name="OK", score=0.9, rect=dict(rect))
        funnel.l1.extract = AsyncMock(return_value=([el1], None))
        funnel.l2.extract = AsyncMock(return_value=([el2], None))

        res = asyncio.run(funnel.extract(b"png-bytes", None, "L3", SCREEN))
        # L1+L2 一致（冲突 0/2 < 20%）→ L3 不调用，深度 L2
        self.assertFalse(res.l3_invoked)
        self.assertEqual(res.funnel_depth, "L2")
        self.assertEqual(len(res.elements), 1)
        self.assertEqual(res.elements[0].name, "OK")


class FunnelAlignmentBudgetTests(unittest.IsolatedAsyncioTestCase):
    @staticmethod
    def _funnel():
        from dsh_physical.config import FunnelConfig

        return ui_tree.UIFunnel(FunnelConfig(
            l1_backend="disabled", l2_backend="disabled", l3_backend="stub",
            alignment_timeout_s=0.03,
        ))

    @staticmethod
    def _elements():
        rect = {"x": 0.1, "y": 0.1, "width": 0.2, "height": 0.1}
        return (
            ui_tree.UIElement(source="L1-tree", role="button", name="", rect=dict(rect)),
            ui_tree.UIElement(source="L2-ocr", role="text", name="OK", score=0.9, rect=dict(rect)),
        )

    async def test_alignment_timeout_returns_unaligned_evidence_without_l3(self):
        from unittest.mock import AsyncMock

        el1, el2 = self._elements()
        funnel = self._funnel()
        funnel.l1.extract = AsyncMock(return_value=([el1], None))
        funnel.l2.extract = AsyncMock(return_value=([el2], None))
        entered, release, finished = threading.Event(), threading.Event(), threading.Event()
        calls = []

        def blocked_align(*_args, **_kwargs):
            calls.append(1)
            entered.set()
            try:
                if not release.wait(1):
                    raise RuntimeError("test barrier timed out")
                return [], 0
            finally:
                finished.set()

        with mock.patch.object(ui_tree, "_align_elements", side_effect=blocked_align):
            try:
                result = await funnel.extract(b"png-bytes", None, "L3", SCREEN)
                self.assertEqual(result.elements, [el1, el2])
                self.assertEqual(result.fault, {"source": "L2", "detail": "element alignment timed out"})
                self.assertEqual(result.funnel_depth, "L2")
                self.assertFalse(result.l3_invoked)
                self.assertEqual(calls, [1])
            finally:
                release.set()
        self.assertTrue(await asyncio.to_thread(finished.wait, 1))

    async def test_alignment_busy_backpressure_propagates(self):
        from unittest.mock import AsyncMock

        from dsh_physical.errors import ErrorKind, PhysicalError

        el1, el2 = self._elements()
        funnel = self._funnel()
        funnel.l1.extract = AsyncMock(return_value=([el1], None))
        funnel.l2.extract = AsyncMock(return_value=([el2], None))
        error = PhysicalError(ErrorKind.BUSY, "executor pool queue full")
        with mock.patch.object(ui_tree, "run_in_bounded", AsyncMock(side_effect=error)):
            with self.assertRaises(PhysicalError) as caught:
                await funnel.extract(b"png-bytes", None, "L3", SCREEN)
        self.assertIs(caught.exception.kind, ErrorKind.BUSY)

    async def test_alignment_cancellation_propagates_without_replay(self):
        from unittest.mock import AsyncMock

        el1, el2 = self._elements()
        funnel = self._funnel()
        funnel.l1.extract = AsyncMock(return_value=([el1], None))
        funnel.l2.extract = AsyncMock(return_value=([el2], None))
        run = AsyncMock(side_effect=asyncio.CancelledError)
        with mock.patch.object(ui_tree, "run_in_bounded", run):
            with self.assertRaises(asyncio.CancelledError):
                await funnel.extract(b"png-bytes", None, "L3", SCREEN)
        run.assert_awaited_once()


class FunnelAlignmentRouteTests(unittest.IsolatedAsyncioTestCase):
    async def test_route_serializes_fixed_alignment_timeout_fault(self):
        from unittest.mock import AsyncMock

        from dsh_physical import routes
        from dsh_physical.config import FunnelConfig

        el1, el2 = FunnelAlignmentBudgetTests._elements()
        funnel = ui_tree.UIFunnel(FunnelConfig(
            l1_backend="disabled", l2_backend="disabled", l3_backend="stub",
            alignment_timeout_s=0.03,
        ))
        funnel.l1.extract = AsyncMock(return_value=([el1], None))
        funnel.l2.extract = AsyncMock(return_value=([el2], None))
        screen = types.SimpleNamespace(
            capture_png_bytes=AsyncMock(return_value=(b"png-bytes", 1920, 1080)),
            get_screen_size=AsyncMock(return_value={"width": 1920, "height": 1080}),
        )
        entered, release, finished = threading.Event(), threading.Event(), threading.Event()

        def blocked_align(*_args, **_kwargs):
            entered.set()
            try:
                if not release.wait(1):
                    raise RuntimeError("test barrier timed out")
                return [], 0
            finally:
                finished.set()

        saved = dict(routes._controllers)
        routes._controllers.clear()
        routes._controllers.update({"funnel": funnel, "screen": screen})
        try:
            with mock.patch.object(ui_tree, "_align_elements", side_effect=blocked_align):
                try:
                    response = await routes.get_ui_tree(routes.UiTreeRequest(
                        source="ocr", funnel_ceiling="L2",
                    ))
                    self.assertEqual(response["status"], "success")
                    self.assertEqual(response["data"]["fault"], {
                        "source": "L2", "detail": "element alignment timed out",
                    })
                    self.assertEqual([e["source"] for e in response["data"]["elements"]], ["L1-tree", "L2-ocr"])
                    self.assertFalse(response["data"]["l3_invoked"])
                finally:
                    release.set()
            self.assertTrue(await asyncio.to_thread(finished.wait, 1))
        finally:
            routes._controllers.clear()
            routes._controllers.update(saved)


class SurfaceTreeBackendTests(unittest.TestCase):
    def test_walk_clips_partial_rect_to_explicit_surface_intersection(self):
        raw = {"name": "straddling", "role": "tabitem", "selected": True,
               "rect": {"x": 1900, "y": -10, "width": 100, "height": 50}}

        elements, _ = ui_tree._walk_ui_tree(
            object(), lambda _node: [], lambda _node: raw,
            screen_px=(1280, 720), screen_origin=(1920, 0),
        )

        self.assertEqual(elements[0]["rect"],
                         {"x": 1920, "y": 0, "width": 80, "height": 40})

    def test_partial_rect_is_clipped_before_normalization_and_region_filter(self):
        raw = {"name": "straddling", "role": "tabitem", "selected": True,
               "rect": {"x": 1900, "y": 100, "width": 100, "height": 30}}
        with mock.patch.object(ui_tree, "_uia_comtypes_snapshot", return_value=([raw], {})):
            elements, fault = asyncio.run(L1TreeBackend("uiautomation").extract(
                None, (1280, 720), display_rect=(1920, 0, 1280, 720),
            ))
            excluded, exclusion_fault = asyncio.run(L1TreeBackend("uiautomation").extract(
                {"x": 0.035, "y": 0.0, "width": 0.005, "height": 1.0},
                (1280, 720), display_rect=(1920, 0, 1280, 720),
            ))

        self.assertIsNone(fault)
        self.assertIsNone(exclusion_fault)
        self.assertEqual(len(elements), 1)
        self.assertAlmostEqual(elements[0].rect["x"], 0.0)
        self.assertAlmostEqual(elements[0].rect["width"], 80 / 1280)
        self.assertAlmostEqual(elements[0].rect["x"] + elements[0].rect["width"] / 2,
                               40 / 1280)
        self.assertEqual(excluded, [])

    def test_funnel_forwards_surface_geometry_to_l1(self):
        from unittest.mock import AsyncMock

        from dsh_physical.config import FunnelConfig

        funnel = ui_tree.UIFunnel(FunnelConfig(
            l1_backend="disabled", l2_backend="disabled", l3_backend="stub",
        ))
        element = ui_tree.UIElement(
            source="L1-tree", role="tabitem", name="secondary", selected=True,
            rect={"x": 0.1, "y": 0.1, "width": 0.2, "height": 0.1},
        )
        funnel.l1.extract = AsyncMock(return_value=([element], None))
        region = {"x": 0.0, "y": 0.0, "width": 0.5, "height": 0.5}
        result = asyncio.run(funnel.extract(
            None, region, "L1", (1280, 720), deep_l1=True,
            display_rect=(1920, 0, 1280, 720),
        ))
        funnel.l1.extract.assert_awaited_once_with(
            region, (1280, 720), True, display_rect=(1920, 0, 1280, 720),
        )
        self.assertEqual(result.elements, [element])
        self.assertEqual(result.funnel_depth, "L1")

    def test_secondary_rect_is_filtered_and_rebased_before_normalization(self):
        seen = {}

        def snapshot(screen_px, screen_origin=(0, 0)):
            seen["screen"] = screen_px
            seen["origin"] = screen_origin
            return [
                {"name": "primary", "role": "tabitem", "selected": True,
                 "rect": {"x": 100, "y": 100, "width": 100, "height": 30}},
                {"name": "secondary", "role": "tabitem", "selected": True,
                 "rect": {"x": 2020, "y": 120, "width": 200, "height": 40}},
                {"name": "left-neighbor", "role": "tabitem", "selected": False,
                 "rect": {"x": 1800, "y": 100, "width": 100, "height": 30}},
            ], {}

        with mock.patch.object(ui_tree, "_uia_comtypes_snapshot", side_effect=snapshot):
            els, fault = asyncio.run(L1TreeBackend("uiautomation").extract(
                None, (1280, 720), display_rect=(1920, 0, 1280, 720),
            ))
        self.assertIsNone(fault)
        self.assertEqual(seen, {"screen": (1280, 720), "origin": (1920, 0)})
        self.assertEqual([e.name for e in els], ["secondary"])
        self.assertAlmostEqual(els[0].rect["x"], 100 / 1280)
        self.assertAlmostEqual(els[0].rect["y"], 120 / 720)
        self.assertAlmostEqual(els[0].rect["width"], 200 / 1280)

    def test_surface_tree_rejects_unsupported_backend_without_snapshot(self):
        with mock.patch.object(ui_tree, "_atspi_snapshot") as snapshot:
            els, fault = asyncio.run(L1TreeBackend("xlib").extract(
                None, (1280, 720), display_rect=(1920, 0, 1280, 720),
            ))
        self.assertEqual(els, [])
        self.assertIn("surface UI tree unsupported", fault)
        snapshot.assert_not_called()

    def test_surface_deep_tree_stays_on_dfs_snapshot_channel(self):
        with mock.patch.object(ui_tree, "_uia_comtypes_snapshot", return_value=([], {})) as snapshot, \
                mock.patch.object(L1TreeBackend, "_extract_uiautomation_bfs") as bfs:
            asyncio.run(L1TreeBackend("uiautomation").extract(
                None, (1280, 720), deep=True, display_rect=(1920, 0, 1280, 720),
            ))
        snapshot.assert_called_once()
        bfs.assert_not_called()


# ─── ΠΑΝ-82：uiautomation 导入的 DPI 感知锁定次序执法 ───


class DpiGuardOrderTests(unittest.TestCase):
    """ΠΑΝ-82：``uiautomation`` 的 import 会 ``SetProcessDPIAware()`` 翻转
    进程 DPI 感知（坐标域随「哪个端点先被调用」漂移的根因）—— 本组执法
    「先锁感知、后导入」的次序（dpi.py 契约；感知立定后 OS 只能升不能降，
    其内部调用失败无害）。假模块注入 sys.modules 零真 COM。"""

    def test_ui_tree_snapshot_locks_awareness_before_uiautomation_import(self):
        events: list[str] = []

        fake = types.ModuleType("uiautomation")

        def fake_root():
            events.append("import-done")  # import 语句之后的第一个库调用
            raise RuntimeError("stop: ordering already recorded")

        fake.GetRootControl = fake_root
        real = ui_tree.ensure_process_dpi_awareness

        def spy():
            events.append("dpi-locked")
            return real()

        with mock.patch.dict(sys.modules, {"uiautomation": fake}), \
                mock.patch.object(ui_tree, "ensure_process_dpi_awareness",
                                  side_effect=spy), \
                mock.patch.object(ui_tree, "_uia_comtypes_snapshot",
                                  side_effect=ImportError("no comtypes")):
            try:
                ui_tree._uia_uiautomation_snapshot(SCREEN)
            except RuntimeError:
                pass
        self.assertEqual(events, ["dpi-locked", "import-done"])

    def test_hit_test_locks_awareness_before_uiautomation_import(self):
        from dsh_physical import hit_test

        events: list[str] = []

        fake = types.ModuleType("uiautomation")

        def fake_cfp(_x, _y):
            events.append("import-done")
            return None

        fake.ControlFromPoint = fake_cfp
        real = hit_test.ensure_process_dpi_awareness

        def spy():
            events.append("dpi-locked")
            return real()

        with mock.patch.dict(sys.modules, {"uiautomation": fake}), \
                mock.patch.object(hit_test, "ensure_process_dpi_awareness",
                                  side_effect=spy):
            result = hit_test.hit_test(96, 54)
        # 假库 ControlFromPoint 返回 None ⇒ 诚实 unknown（既有信封方言不变）
        self.assertTrue(result["available"])
        self.assertEqual(result["classification"], "unknown")
        self.assertEqual(events, ["dpi-locked", "import-done"])


class SurfaceTreeRouteTests(unittest.TestCase):
    def setUp(self):
        from dsh_physical import routes
        self.routes = routes
        self.saved = dict(routes._controllers)
        self.calls = []
        self.funnel = types.SimpleNamespace(extract=self.extract)
        routes._controllers.clear()
        routes._controllers.update({
            "screen": types.SimpleNamespace(get_screen_size=self.screen_size),
            "funnel": self.funnel,
        })
        self.displays = [
            {"x": 0, "y": 0, "width": 1920, "height": 1080, "primary": True},
            {"x": 1920, "y": 0, "width": 1280, "height": 720, "primary": False},
        ]

    def tearDown(self):
        self.routes._controllers.clear()
        self.routes._controllers.update(self.saved)

    async def screen_size(self):
        return {"width": 1920, "height": 1080}

    async def extract(self, **kwargs):
        self.calls.append(kwargs)
        return types.SimpleNamespace(to_dict=lambda: {"elements": [], "funnel_depth": "L1"})

    async def list_displays(self, _screen):
        return self.displays

    def request(self, **kwargs):
        return asyncio.run(self.routes.get_ui_tree(self.routes.UiTreeRequest(**kwargs)))

    def test_explicit_secondary_tree_uses_surface_geometry_and_echoes_identity(self):
        with mock.patch.object(self.routes.platform, "system", return_value="Windows"), \
                mock.patch.object(self.routes, "list_displays", side_effect=self.list_displays):
            response = self.request(source="tree", surface="host:1")
        self.assertEqual(response["status"], "success")
        self.assertEqual(response["data"]["surface"], "host:1")
        self.assertEqual(self.calls[0]["screen_size"], (1280, 720))
        self.assertEqual(self.calls[0]["display_rect"], (1920, 0, 1280, 720))
        self.assertEqual(self.calls[0]["funnel_ceiling"], "L1")

    def test_legacy_no_surface_shape_is_unchanged(self):
        response = self.request(source="tree")
        self.assertEqual(response["status"], "success")
        self.assertNotIn("surface", response["data"])
        self.assertIsNone(self.calls[0]["display_rect"])
        self.assertEqual(self.calls[0]["screen_size"], (1920, 1080))

    def test_android_surface_fails_closed_without_primary_fallback(self):
        response = self.request(source="tree", surface="android:R58M")
        self.assertEqual(response["status"], "failure")
        self.assertIn("unsupported", response["error"]["detail"])
        self.assertEqual(self.calls, [])

    def test_non_windows_host_surface_fails_closed(self):
        with mock.patch.object(self.routes.platform, "system", return_value="Linux"):
            response = self.request(source="tree", surface="host:1")
        self.assertEqual(response["status"], "failure")
        self.assertIn("Windows-only", response["error"]["detail"])
        self.assertEqual(self.calls, [])

    def test_out_of_range_surface_fails_before_tree_read(self):
        with mock.patch.object(self.routes.platform, "system", return_value="Windows"), \
                mock.patch.object(self.routes, "list_displays", side_effect=self.list_displays):
            response = self.request(source="tree", surface="host:2")
        self.assertEqual(response["status"], "failure")
        self.assertEqual(response["error"]["kind"], "invalid_args")
        self.assertEqual(self.calls, [])

    def test_malformed_surface_is_not_silently_dropped(self):
        response = self.request(source="tree", surface="host:x")
        self.assertEqual(response["status"], "failure")
        self.assertEqual(response["error"]["kind"], "invalid_args")
        self.assertEqual(self.calls, [])

    def test_surface_ocr_is_explicitly_unsupported_not_mislabeled_tree(self):
        with mock.patch.object(self.routes.platform, "system", return_value="Windows"), \
                mock.patch.object(self.routes, "list_displays", side_effect=self.list_displays):
            response = self.request(source="ocr", surface="host:1")
        self.assertEqual(response["status"], "failure")
        self.assertIn("source=tree", response["error"]["detail"])
        self.assertEqual(self.calls, [])

    def test_window_id_reaches_funnel(self):
        with mock.patch.object(self.routes.platform, "system", return_value="Windows"):
            response = self.request(source="tree", deep_l1=True, window_id="win32:4242")
        self.assertEqual(response["status"], "success")
        self.assertEqual(self.calls[0]["window_id"], "win32:4242")
        self.assertTrue(self.calls[0]["deep_l1"])

    def test_invalid_window_id_fails_before_tree_read(self):
        for window_id in ("win32:0", "win32:4294967296", "x11:4242", "win32:abc"):
            with self.subTest(window_id=window_id), \
                    mock.patch.object(self.routes.platform, "system", return_value="Windows"):
                response = self.request(source="tree", window_id=window_id)
            self.assertEqual(response["status"], "failure")
            self.assertEqual(response["error"]["kind"], "invalid_args")
            self.assertEqual(self.calls, [])

    def test_non_windows_window_scope_fails_before_tree_read(self):
        with mock.patch.object(self.routes.platform, "system", return_value="Linux"):
            response = self.request(source="tree", window_id="win32:4242")
        self.assertEqual(response["status"], "failure")
        self.assertIn("Windows", response["error"]["detail"])
        self.assertEqual(self.calls, [])

    def test_window_scope_requires_tree_source(self):
        with mock.patch.object(self.routes.platform, "system", return_value="Windows"):
            response = self.request(source="ocr", window_id="win32:4242")
        self.assertEqual(response["status"], "failure")
        self.assertIn("source=tree", response["error"]["detail"])
        self.assertEqual(self.calls, [])


if __name__ == "__main__":
    unittest.main()
