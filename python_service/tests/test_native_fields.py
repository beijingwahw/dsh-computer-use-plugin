"""Offline UIA guard and injection boundary regression tests. All OS input is mocked."""
from __future__ import annotations

import asyncio
from contextlib import ExitStack
import json
import sys
from types import SimpleNamespace as NS
import unittest
from unittest.mock import AsyncMock, Mock, patch

from pydantic import ValidationError
from dsh_physical import input as inp, routes
from dsh_physical.config import ActionConfig
from dsh_physical.native_fields import EditAnchor, EditTarget, empty_focused_edit, inspect_fields


class FieldTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.stack = ExitStack()
        self.addCleanup(self.stack.close)
        self.pattern = NS(Value="", IsReadOnly=False)
        self.control = NS(ControlTypeName="EditControl", IsPassword=False, IsEnabled=True, IsOffscreen=False,
                          HasKeyboardFocus=True, NativeWindowHandle=456, GetRuntimeId=lambda: (1, 2, 3),
                          ProcessId=789, Name="City", GetParentControl=lambda: NS(NativeWindowHandle=123),
                          BoundingRectangle=NS(left=20, top=30, right=120, bottom=54),
                          GetPattern=Mock(return_value=self.pattern))
        self.ua = NS(ControlFromPoint=Mock(return_value=self.control), GetFocusedControl=lambda: self.control,
                     PatternId=NS(ValuePattern=42))
        self.stack.enter_context(patch.dict(sys.modules, uiautomation=self.ua))
        self.stack.enter_context(patch("dsh_physical.native_fields.ensure_process_dpi_awareness"))
        self.target = EditTarget(label="City", expected="Oslo", box=(20, 30, 120, 54))
        self.window = "win32:123"

    def read(self):
        return inspect_fields(self.window, [self.target], 320, 200)

    def test_comparison_and_identity_are_scoped_and_content_free(self):
        token = self.read()["fields"][0]["token"]
        self.ua.ControlFromPoint.assert_called_once_with(70, 42)
        self.assertIsNotNone(empty_focused_edit(self.window, token, "Oslo"))
        self.assertIsNone(empty_focused_edit(self.window, token, "Lima"))
        self.assertIsNone(empty_focused_edit("win32:124", token, "Oslo"))
        for value, state in [("Oslo", "matched"), ("Oslo ", "other"), ("user data", "other")]:
            self.pattern.Value = value
            result = self.read()
            self.assertEqual(result, {"available": True, "fields": [
                {"state": state, "token": token, "focused": True}]})
            self.assertNotIn(value, json.dumps(result))
            self.assertIsNone(empty_focused_edit(self.window, token, "Oslo"))
        self.assertNotIn("Oslo", repr(self.target))

    def test_missing_identity_password_and_readonly_are_closed(self):
        for name, value in [("IsPassword", True), ("IsPassword", None), ("IsEnabled", False),
                            ("IsOffscreen", True), ("ControlTypeName", "DocumentControl")]:
            with self.subTest(name=name, value=value), patch.object(self.control, name, value):
                self.assertEqual(self.read(), {"available": False})
        self.control.GetPattern.assert_not_called()
        for name, value in [("GetRuntimeId", lambda: ()), ("Name", "Different"),
                            ("GetParentControl", lambda: None), ("GetPattern", lambda _: None)]:
            with self.subTest(name=name), patch.object(self.control, name, value):
                self.assertEqual(self.read(), {"available": False})
        self.assertFalse(inspect_fields(self.window, [self.target]*2, 320, 200)["available"])
        self.assertFalse(inspect_fields(self.window, [self.target], 119, 200)["available"])
        self.pattern.IsReadOnly = True
        self.assertFalse(self.read()["available"])

    def test_anchor_is_bound_to_the_exact_visible_label_in_the_same_window(self):
        self.control.Name = ""
        label = NS(ControlTypeName="TextControl", Name="City:", IsEnabled=True, IsOffscreen=False,
                   NativeWindowHandle=455, GetRuntimeId=lambda: (1, 2, 5), ProcessId=789,
                   GetParentControl=lambda: NS(NativeWindowHandle=123),
                   BoundingRectangle=NS(left=1, top=30, right=18, bottom=54))
        anchor = EditAnchor(label="City:", box=(1, 30, 18, 54), side="right")
        self.target = EditTarget(label="", expected="Oslo", box=(20, 30, 120, 54), anchor=anchor)
        self.ua.ControlFromPoint.side_effect = lambda x, y: label if x < 20 else self.control
        token = self.read()["fields"][0]["token"]
        self.assertIsNotNone(empty_focused_edit(self.window, token, "Oslo", anchor))
        self.assertIsNone(empty_focused_edit(self.window, token, "Oslo"))
        for obj, attr, value in [(label, "ControlTypeName", "ButtonControl"), (label, "Name", "Town"),
                                 (label, "IsEnabled", False), (label, "IsOffscreen", True),
                                 (label, "GetParentControl", lambda: None), (anchor, "side", "below"),
                                 (label.BoundingRectangle, "left", 8), (self.control, "Name", "City")]:
            with patch.object(obj, attr, value):
                self.assertFalse(self.read()["available"], attr)
                self.assertIsNone(empty_focused_edit(self.window, token, "Oslo", anchor))
        for attr, value in [("GetRuntimeId", lambda: (1, 2, 9)), ("ProcessId", 1000)]:
            with patch.object(label, attr, value):
                self.assertNotEqual(self.read()["fields"][0]["token"], token)
                self.assertIsNone(empty_focused_edit(self.window, token, "Oslo", anchor))
        label.BoundingRectangle = NS(left=20, top=10, right=50, bottom=28)
        self.target.anchor = EditAnchor(label=label.Name, box=(20, 10, 50, 28), side="below")
        self.ua.ControlFromPoint.side_effect = lambda x, y: label if y < 30 else self.control
        below = self.read()["fields"][0]["token"]
        self.assertIsNotNone(empty_focused_edit(self.window, below, "Oslo", self.target.anchor))
        self.assertNotEqual(below, token)

    def test_invalid_requests(self):
        for patch_args in [{"expected_field": ""}, {"expected_window_id": "x11:123"},
                           {"text": ""}, {"text": "a"*129}, {"extra": "no"}]:
            args = dict(expected_field="a"*64, expected_window_id=self.window, text="Oslo", verify_value=True)
            with self.assertRaises(ValidationError):
                routes.TypeFieldRequest(**{**args, **patch_args})
        with self.assertRaises(ValidationError):
            routes.InspectFieldsRequest(expected_window_id=self.window, fields=[self.target]*9)

    async def test_dispatch_rechecks_after_lock_and_never_clears(self):
        ctrl = inp.InputController(ActionConfig(pause_after_action_ms=0))
        token = self.read()["fields"][0]["token"]
        args = dict(expected_window_id=self.window, verify_value=True, expected_field=token)
        self.stack.enter_context(patch.object(inp, "_io_lock", asyncio.Lock()))
        self.stack.enter_context(patch.object(inp, "sys", NS(platform="win32")))
        self.stack.enter_context(patch.object(inp, "_get_pyautogui", return_value=Mock()))
        self.stack.enter_context(patch.object(inp, "_foreground_window_id", return_value=self.window))
        self.stack.enter_context(patch.object(inp, "_newline_plan", return_value=list("Oslo"), create=True))
        send = self.stack.enter_context(patch.object(inp, "_type_unicode", return_value=8, create=True))
        verify = self.stack.enter_context(patch.object(inp, "_verify_focused_value_with_retry",
                                                      new=AsyncMock(return_value={"available": True, "matched": True})))
        for text, kwargs in [("Oslo", {"clear_first": True}), ("Oslo", {"verify_value": False}),
                             ("Other", {}), ("Oslo\n", {}), ("Oslo", {"expected_window_id": None})]:
            with self.assertRaises(inp.PhysicalError) as error:
                await ctrl.type_text(text, **{**args, **kwargs})
            self.assertEqual(error.exception.delivery, "not_sent")
        for obj, name, value in [(self.pattern, "Value", "preserve"), (self.pattern, "IsReadOnly", True),
                                  (self.control, "HasKeyboardFocus", False), (self.control, "ProcessId", 88),
                                  (self.control, "GetRuntimeId", lambda: (1, 2, 4)),
                                  (self.control.BoundingRectangle, "right", 121)]:
            with patch.object(obj, name, value), self.assertRaises(inp.PhysicalError) as error:
                await ctrl.type_text("Oslo", **args)
            self.assertEqual(error.exception.delivery, "not_sent")
        with patch.object(inp, "_run_uia_read", side_effect=inp._UiaReadTimeout), self.assertRaises(inp.PhysicalError):
            await ctrl.type_text("Oslo", **args)
        send.assert_not_called()
        verify.assert_not_called()
        result = await ctrl.type_text("Oslo", **args)
        send.assert_called_once_with("Oslo")
        self.assertTrue(result["value_match"]["matched"])
        self.assertEqual(verify.call_args.args[1].runtime_id, (1, 2, 3))

    async def test_route_has_no_legacy_or_secondary_surface_fallback(self):
        config = NS(funnel=NS(l1_backend="uia"))
        mock = NS(type_text=AsyncMock(return_value={"typed_chars": 4}),
                  get_screen_size=AsyncMock(return_value=(320, 200)))
        with patch.dict(routes._controllers, input=mock, config=config), patch.object(routes, "sys", NS(platform="win32")), \
                patch.object(inp, "sys", NS(platform="win32")), \
                patch.object(inp, "_foreground_window_id", return_value=self.window):
            req = routes.InspectFieldsRequest(expected_window_id=self.window, fields=[self.target])
            result = await routes.inspect_edit_fields(req)
            token = result["data"]["fields"][0]["token"]
            opts = dict(expected_window_id=self.window, text="Oslo", expected_field=token, verify_value=True)
            for change in [{"clear_first": True}, {"verify_value": False}, {"surface": "host:1"},
                           {"surface": "android:phone"}]:
                reply = await routes.type_field(routes.TypeFieldRequest(**{**opts, **change}))
                self.assertEqual(reply["status"], "failure")
            config.funnel.l1_backend = "disabled"
            self.assertFalse((await routes.inspect_edit_fields(req))["data"]["available"])
            self.assertEqual((await routes.type_field(routes.TypeFieldRequest(**opts)))["status"], "failure")
            mock.type_text.assert_not_called()
            config.funnel.l1_backend = "uia"
            self.assertEqual((await routes.type_field(routes.TypeFieldRequest(**opts)))["status"], "success")
            mock.type_text.assert_awaited_once_with("Oslo", False, dry_run=False,
                                                   expected_window_id=self.window, verify_value=True, expected_field=token)
