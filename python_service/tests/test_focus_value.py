"""UIA 焦点值布尔核验：全离线、零 GUI、零真实键注入。

隐私铁律：控件值只存在于进程内私有快照；repr/匹配结果/异常原因均不得出现
敏感哨兵。测试用假 uiautomation 模块驱动 ValuePattern/TextPattern，不触碰真实桌面。
"""
from __future__ import annotations

import json
import sys
import types
import unittest
from unittest.mock import patch

from dsh_physical import focus_rect


_SECRET = "SENTINEL-SECRET-9f27"


class _Pattern:
    def __init__(self, control: "_Control") -> None:
        self.control = control

    @property
    def Value(self):
        if self.control.value_error is not None:
            raise self.control.value_error
        return self.control.value


class _TextRange:
    def __init__(self, control: "_Control") -> None:
        self.control = control

    def GetText(self, maxLength: int = -1):
        if self.control.text_error is not None:
            raise self.control.text_error
        if maxLength < 0:
            return self.control.text_value
        return self.control.text_value[:maxLength]


class _TextPattern:
    def __init__(self, control: "_Control") -> None:
        self.control = control

    @property
    def DocumentRange(self) -> _TextRange:
        return _TextRange(self.control)


class _Control:
    def __init__(self, value: str, runtime_id: tuple[int, ...] = (7, 8, 9)) -> None:
        self.value = value
        self.runtime_id = runtime_id
        self.password = False
        self.value_error: Exception | None = None
        self.pattern_error: Exception | None = None
        self.pattern_calls = 0
        self.has_pattern = True
        self.text_value = ""
        self.text_error: Exception | None = None
        self.text_pattern_error: Exception | None = None
        self.text_pattern_calls = 0
        self.has_text_pattern = False

    @property
    def IsPassword(self) -> bool:
        return self.password

    def GetRuntimeId(self):
        return list(self.runtime_id)

    def GetPattern(self, pattern_id: int):
        if pattern_id == 10002:
            self.pattern_calls += 1
            if self.pattern_error is not None:
                raise self.pattern_error
            return _Pattern(self) if self.has_pattern else None
        if pattern_id == 10014:
            self.text_pattern_calls += 1
            if self.text_pattern_error is not None:
                raise self.text_pattern_error
            return _TextPattern(self) if self.has_text_pattern else None
        raise AssertionError(f"unexpected pattern id: {pattern_id}")


class _Uia:
    def __init__(self, control: _Control | None) -> None:
        self.control = control
        self.PatternId = types.SimpleNamespace(ValuePattern=10002, TextPattern=10014)

    def GetFocusedControl(self):
        return self.control


class FocusValueTests(unittest.TestCase):
    def setUp(self) -> None:
        self.control = _Control("")
        self.uia = _Uia(self.control)
        self.modules = patch.dict(sys.modules, {"uiautomation": self.uia})
        self.modules.start()
        self.dpi = patch.object(focus_rect, "ensure_process_dpi_awareness", lambda: None)
        self.dpi.start()
        self.addCleanup(self.modules.stop)
        self.addCleanup(self.dpi.stop)

    def _capture(self, value: str, *, runtime_id: tuple[int, ...] = (7, 8, 9)):
        self.control.value = value
        self.control.runtime_id = runtime_id
        return focus_rect.capture_focused_value()

    def test_append_match_never_echoes_value(self) -> None:
        before = self._capture("prefix:")
        result = focus_rect.verify_focused_value(_SECRET, before)
        self.control.value = f"prefix:{_SECRET}"
        result = focus_rect.verify_focused_value(_SECRET, before)
        self.assertEqual(result["available"], True)
        self.assertEqual(result["matched"], True)
        self.assertEqual(result["source"], "value-pattern")
        self.assertNotIn(_SECRET, json.dumps(result))
        self.assertNotIn(_SECRET, repr(before))

    def test_mismatch_and_unchanged_are_honest(self) -> None:
        before = self._capture("old")
        self.control.value = "other"
        mismatch = focus_rect.verify_focused_value(_SECRET, before)
        self.assertEqual(mismatch["matched"], False)
        self.assertEqual(mismatch["reason"], "value_mismatch")

        before = self._capture(_SECRET)
        unchanged = focus_rect.verify_focused_value(_SECRET, before)
        self.assertEqual(unchanged["matched"], False)
        self.assertEqual(unchanged["reason"], "value_unchanged")

    def test_preexisting_expected_text_is_not_a_false_positive(self) -> None:
        before = self._capture(f"{_SECRET} | old")
        self.control.value = f"{_SECRET} | new"
        result = focus_rect.verify_focused_value(_SECRET, before)
        self.assertEqual(result["matched"], False)
        self.assertEqual(result["reason"], "value_mismatch")

    def test_repeated_character_insertion_matches(self) -> None:
        before = self._capture("abc")
        self.control.value = "ababc"
        result = focus_rect.verify_focused_value("ab", before)
        self.assertEqual(result["matched"], True)

    def test_clear_first_uses_exact_newline_normalized_value(self) -> None:
        before = self._capture("old")
        self.control.value = "a\r\nb"
        matched = focus_rect.verify_focused_value("a\nb", before, clear_first=True)
        self.assertEqual(matched["matched"], True)
        self.control.value = "a\r\nc"
        mismatch = focus_rect.verify_focused_value("a\nb", before, clear_first=True)
        self.assertEqual(mismatch["matched"], False)

    def test_focus_change_is_unavailable(self) -> None:
        before = self._capture("old")
        self.control.value = f"new{_SECRET}"
        self.control.runtime_id = (7, 8, 10)
        result = focus_rect.verify_focused_value(_SECRET, before)
        self.assertEqual(result, {"available": False, "reason": "focused_control_changed"})

    def test_control_type_change_is_unavailable(self) -> None:
        self.control.ControlTypeName = "EditControl"
        before = self._capture("old")
        self.control.ControlTypeName = "DocumentControl"
        self.control.value = _SECRET
        result = focus_rect.verify_focused_value(_SECRET, before)
        self.assertEqual(result, {"available": False, "reason": "focused_control_changed"})

    def test_password_control_never_reads_value_or_text_pattern(self) -> None:
        self.control.value = _SECRET
        self.control.password = True
        self.control.has_pattern = False
        self.control.has_text_pattern = True
        result = focus_rect.capture_focused_value()
        self.assertEqual(result.available, False)
        self.assertEqual(result.reason, "password_control")
        self.assertEqual(self.control.pattern_calls, 0)
        self.assertEqual(self.control.text_pattern_calls, 0)
        self.assertNotIn(_SECRET, repr(result))

    def test_unavailable_pattern_and_exceptions_use_fixed_reasons(self) -> None:
        self.control.has_pattern = False
        self.assertEqual(focus_rect.capture_focused_value().reason, "value_pattern_unavailable")

        self.control.has_pattern = True
        self.control.pattern_error = RuntimeError(_SECRET)
        result = focus_rect.capture_focused_value()
        self.assertEqual(result.reason, "value_pattern_unavailable")
        self.assertNotIn(_SECRET, repr(result))

        self.control.pattern_error = None
        self.control.value_error = RuntimeError(_SECRET)
        result = focus_rect.capture_focused_value()
        self.assertEqual(result.reason, "value_read_failed")
        self.assertNotIn(_SECRET, repr(result))

    def test_both_patterns_are_captured_while_value_pattern_remains_primary(self) -> None:
        self.control.has_text_pattern = True
        self.control.text_value = "text-pattern-value"
        snapshot = self._capture("value-pattern-value")
        self.assertEqual(snapshot.source, "value-pattern")
        self.assertEqual(snapshot.text_value, "text-pattern-value")
        self.assertEqual(self.control.text_pattern_calls, 1)

    def test_document_control_uses_text_pattern_when_value_pattern_is_stale(self) -> None:
        self.control.ControlTypeName = "DocumentControl"
        self.control.has_text_pattern = True
        self.control.value = "before"
        self.control.text_value = "before"
        before = focus_rect.capture_focused_value()
        self.control.text_value = _SECRET
        result = focus_rect.verify_focused_value(_SECRET, before, clear_first=True)
        self.assertEqual(result["matched"], True)
        self.assertEqual(result["source"], "text-pattern")
        self.assertNotIn(_SECRET, json.dumps(result))

    def test_edit_control_uses_value_pattern_when_text_pattern_is_stale(self) -> None:
        self.control.ControlTypeName = "EditControl"
        self.control.has_text_pattern = True
        self.control.value = "prefix:"
        self.control.text_value = "prefix:"
        before = focus_rect.capture_focused_value()
        self.control.value = f"prefix:{_SECRET}"
        result = focus_rect.verify_focused_value(_SECRET, before)
        self.assertEqual(result["matched"], True)
        self.assertEqual(result["source"], "value-pattern")

    def test_both_mismatch_prefers_the_pattern_that_actually_changed(self) -> None:
        self.control.ControlTypeName = "DocumentControl"
        self.control.has_text_pattern = True
        self.control.value = "old"
        self.control.text_value = "old"
        before = focus_rect.capture_focused_value()
        self.control.text_value = "other"
        result = focus_rect.verify_focused_value(_SECRET, before)
        self.assertEqual(result["matched"], False)
        self.assertEqual(result["source"], "text-pattern")
        self.assertEqual(result["reason"], "value_mismatch")

    def test_document_control_prefers_text_pattern_when_both_match(self) -> None:
        self.control.ControlTypeName = "DocumentControl"
        self.control.has_text_pattern = True
        self.control.value = "old"
        self.control.text_value = "old"
        before = focus_rect.capture_focused_value()
        self.control.value = _SECRET
        self.control.text_value = _SECRET
        result = focus_rect.verify_focused_value(_SECRET, before, clear_first=True)
        self.assertEqual(result["matched"], True)
        self.assertEqual(result["source"], "text-pattern")

    def test_edit_control_prefers_value_pattern_when_both_match(self) -> None:
        self.control.ControlTypeName = "EditControl"
        self.control.has_text_pattern = True
        self.control.value = "old"
        self.control.text_value = "old"
        before = focus_rect.capture_focused_value()
        self.control.value = _SECRET
        self.control.text_value = _SECRET
        result = focus_rect.verify_focused_value(_SECRET, before, clear_first=True)
        self.assertEqual(result["matched"], True)
        self.assertEqual(result["source"], "value-pattern")

    def test_source_switch_uses_common_text_pattern(self) -> None:
        self.control.ControlTypeName = "DocumentControl"
        self.control.has_text_pattern = True
        self.control.value = "old"
        self.control.text_value = "old"
        before = focus_rect.capture_focused_value()
        self.control.has_pattern = False
        self.control.text_value = _SECRET
        result = focus_rect.verify_focused_value(_SECRET, before, clear_first=True)
        self.assertEqual(result["matched"], True)
        self.assertEqual(result["source"], "text-pattern")

    def test_no_common_pattern_is_honestly_unavailable(self) -> None:
        before = self._capture("old")
        self.control.has_pattern = False
        self.control.has_text_pattern = True
        self.control.text_value = _SECRET
        result = focus_rect.verify_focused_value(_SECRET, before, clear_first=True)
        self.assertEqual(result, {"available": False, "reason": "no_common_pattern"})

    def test_dual_pattern_snapshot_and_result_never_echo_secret(self) -> None:
        self.control.has_text_pattern = True
        self.control.value = _SECRET
        self.control.text_value = _SECRET
        before = focus_rect.capture_focused_value()
        result = focus_rect.verify_focused_value(_SECRET, before, clear_first=True)
        self.assertEqual(result["matched"], True)
        self.assertNotIn(_SECRET, repr(before))
        self.assertNotIn(_SECRET, json.dumps(result))

    def test_large_text_pattern_does_not_disable_valid_value_pattern(self) -> None:
        self.control.has_text_pattern = True
        self.control.text_value = "x" * (focus_rect._MAX_FOCUSED_TEXT_CHARS + 1)
        snapshot = self._capture("value")
        self.assertEqual(snapshot.available, True)
        self.assertEqual(snapshot.source, "value-pattern")
        self.assertIsNone(snapshot.text_value)

    def test_value_read_failure_still_uses_text_pattern(self) -> None:
        self.control.has_text_pattern = True
        self.control.value_error = RuntimeError(_SECRET)
        self.control.text_value = "text"
        snapshot = focus_rect.capture_focused_value()
        self.assertEqual(snapshot.available, True)
        self.assertEqual(snapshot.source, "text-pattern")
        self.assertEqual(snapshot.text_value, "text")

    def test_text_read_failure_still_uses_value_pattern(self) -> None:
        self.control.has_text_pattern = True
        self.control.text_error = RuntimeError(_SECRET)
        snapshot = self._capture("value")
        self.assertEqual(snapshot.available, True)
        self.assertEqual(snapshot.source, "value-pattern")
        self.assertIsNone(snapshot.text_value)

    def test_text_pattern_fallback_matches_append_without_echoing_text(self) -> None:
        self.control.has_pattern = False
        self.control.has_text_pattern = True
        self.control.text_value = "prefix:"
        before = focus_rect.capture_focused_value()
        self.assertEqual(before.source, "text-pattern")
        self.control.text_value = f"prefix:{_SECRET}"
        result = focus_rect.verify_focused_value(_SECRET, before)
        self.assertEqual(result["matched"], True)
        self.assertEqual(result["source"], "text-pattern")
        self.assertNotIn(_SECRET, json.dumps(result))
        self.assertNotIn(_SECRET, repr(before))

    def test_text_pattern_absence_keeps_legacy_unavailable_reason(self) -> None:
        self.control.has_pattern = False
        self.control.has_text_pattern = False
        self.assertEqual(focus_rect.capture_focused_value().reason, "value_pattern_unavailable")

    def test_text_pattern_errors_are_fixed_and_never_echo_secrets(self) -> None:
        self.control.has_pattern = False
        self.control.has_text_pattern = True
        self.control.text_pattern_error = RuntimeError(_SECRET)
        result = focus_rect.capture_focused_value()
        self.assertEqual(result.reason, "text_pattern_unavailable")
        self.assertNotIn(_SECRET, repr(result))

        self.control.text_pattern_error = None
        self.control.text_error = RuntimeError(_SECRET)
        result = focus_rect.capture_focused_value()
        self.assertEqual(result.reason, "text_read_failed")
        self.assertNotIn(_SECRET, repr(result))

    def test_text_pattern_large_document_is_honestly_unavailable(self) -> None:
        self.control.has_pattern = False
        self.control.has_text_pattern = True
        self.control.text_value = "x" * (focus_rect._MAX_FOCUSED_TEXT_CHARS + 1)
        result = focus_rect.capture_focused_value()
        self.assertEqual(result.reason, "text_too_large")

    def test_text_pattern_clear_first_normalizes_newlines(self) -> None:
        self.control.has_pattern = False
        self.control.has_text_pattern = True
        self.control.text_value = "old"
        before = focus_rect.capture_focused_value()
        self.control.text_value = "a\r\nb"
        result = focus_rect.verify_focused_value("a\nb", before, clear_first=True)
        self.assertEqual(result["matched"], True)

    def test_large_text_pattern_insertion_matches_without_full_sequence_diff(self) -> None:
        self.control.has_pattern = False
        self.control.has_text_pattern = True
        self.control.text_value = "a" * 200_000
        before = focus_rect.capture_focused_value()
        self.control.text_value += _SECRET
        result = focus_rect.verify_focused_value(_SECRET, before)
        self.assertEqual(result["matched"], True)

    def test_missing_library_and_focus_are_unavailable(self) -> None:
        with patch.dict(sys.modules, {"uiautomation": None}):
            self.assertEqual(focus_rect.capture_focused_value().reason, "uiautomation_unavailable")
        self.uia.control = None
        self.assertEqual(focus_rect.capture_focused_value().reason, "no_focused_control")

    def test_empty_append_input_is_not_claimed_as_verified(self) -> None:
        before = self._capture("old")
        self.control.value = "new"
        result = focus_rect.verify_focused_value("", before)
        self.assertEqual(result, {"available": False, "reason": "empty_input"})


if __name__ == "__main__":
    unittest.main()
