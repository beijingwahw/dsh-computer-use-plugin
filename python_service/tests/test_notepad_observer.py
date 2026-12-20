from __future__ import annotations

import hashlib
import importlib.util
import os
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

ROOT = Path(__file__).resolve().parents[2]
OBSERVER = ROOT / "bench" / "notepad-uia-observer.py"
SPEC = importlib.util.spec_from_file_location("notepad_uia_observer", OBSERVER)
assert SPEC is not None and SPEC.loader is not None
observer = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(observer)

PROBE_BUFFER = bytes.fromhex(
    "4e500000010909010000030101020b5100340020005200450050004f0052005400"
    "0d000d0001aaf847cd"
)
USER_BUFFER = b"NP\x00\x00\x01user-buffer"
PROBE_HASH = hashlib.sha256(PROBE_BUFFER).hexdigest()


def path_state(path: str) -> bytes:
    encoded = path.encode("utf-16le")
    return b"NP\x00\x01" + bytes([len(encoded) // 2]) + encoded


class NotepadProbeTabStateTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temp = tempfile.TemporaryDirectory(prefix="dsh-notepad-observer-test-")
        self.local = Path(self.temp.name)
        self.root = (
            self.local
            / "Packages"
            / "Microsoft.WindowsNotepad_8wekyb3d8bbwe"
            / "LocalState"
            / "TabState"
        )
        self.root.mkdir(parents=True)

    def tearDown(self) -> None:
        self.temp.cleanup()

    def write(self, name: str, data: bytes) -> Path:
        path = self.root / name
        path.write_bytes(data)
        return path

    def clean(self, apply: bool, hashes=()):
        with patch.dict(os.environ, {"LOCALAPPDATA": str(self.local)}):
            return observer.clean_probe_tabs(apply, hashes)

    def test_path_state_parser_and_exact_buffer_classifier(self) -> None:
        path = str(self.local / "dsh-notepad-probe" / "source.txt")
        self.assertEqual(observer._tab_state_path(path_state(path)), path)
        encoded = path.encode("utf-16le")
        marked = b"NP\x00\x01" + bytes([len(encoded) // 2, 1]) + encoded
        self.assertEqual(observer._tab_state_path(marked), path)
        self.assertEqual(observer._tab_state_buffer_sha256(PROBE_BUFFER), PROBE_HASH)
        self.assertIsNone(observer._tab_state_buffer_sha256(USER_BUFFER[:4]))

    def test_dry_run_reports_probe_path_hash_buffer_and_user_state_without_deleting(self) -> None:
        probe_path = self.write("probe-path.bin", path_state(str(self.local / "dsh-notepad-probe" / "source.txt")))
        probe_buffer = self.write("probe-buffer.bin", PROBE_BUFFER)
        user_path = self.write("user-path.bin", path_state(str(Path.home() / "dsh-observer-user.txt")))
        user_buffer = self.write("user-buffer.bin", USER_BUFFER)
        auxiliary = self.write("probe-buffer.0.bin", b"aux")

        result = self.clean(False, [PROBE_HASH])

        self.assertEqual(result["status"], "ok")
        self.assertEqual(result["probe_state_files"], [probe_path.name])
        self.assertEqual(result["probe_buffer_files"], [probe_buffer.name])
        self.assertEqual([item["file"] for item in result["user_tabs"]], [user_path.name])
        self.assertEqual([item["file"] for item in result["user_buffers"]], [user_buffer.name])
        self.assertIn(auxiliary.name, result["auxiliary_preserved_files"])
        self.assertTrue(all(path.exists() for path in [probe_path, probe_buffer, user_path, user_buffer, auxiliary]))

    def test_apply_deletes_only_probe_path_and_explicit_hash_buffer_families(self) -> None:
        probe_path = self.write("probe-path.bin", path_state(str(self.local / "dsh-notepad-probe" / "source.txt")))
        probe_path_0 = self.write("probe-path.0.bin", b"aux")
        probe_buffer = self.write("probe-buffer.bin", PROBE_BUFFER)
        probe_buffer_1 = self.write("probe-buffer.1.bin", b"aux")
        user_path = self.write("user-path.bin", path_state(str(Path.home() / "dsh-observer-user.txt")))
        user_buffer = self.write("user-buffer.bin", USER_BUFFER)
        user_auxiliary = self.write("user-buffer.0.bin", b"user aux")

        result = self.clean(True, [PROBE_HASH])

        self.assertFalse(probe_path.exists())
        self.assertFalse(probe_path_0.exists())
        self.assertFalse(probe_buffer.exists())
        self.assertFalse(probe_buffer_1.exists())
        self.assertTrue(user_path.exists())
        self.assertTrue(user_buffer.exists())
        self.assertTrue(user_auxiliary.exists())
        self.assertIn(user_auxiliary.name, result["auxiliary_preserved_files"])
        self.assertNotIn(probe_path_0.name, result["auxiliary_preserved_files"])
        self.assertNotIn(probe_buffer_1.name, result["auxiliary_preserved_files"])
        self.assertEqual(result["remaining_probe_state_files"], [])
        self.assertEqual(result["remaining_probe_buffer_files"], [])
        self.assertEqual([item["file"] for item in result["user_tabs"]], [user_path.name])
        self.assertEqual([item["file"] for item in result["user_buffers"]], [user_buffer.name])

    def test_report_cli_probe_path_is_removed_without_touching_user_tabs(self) -> None:
        probe_path = self.write("report-probe-path.bin", path_state(str(self.local / "dsh-report-cli-hybrid-gui-model" / "report.txt")))
        user_path = self.write("user-path.bin", path_state(str(Path.home() / "dsh-observer-user.txt")))

        result = self.clean(True)

        self.assertFalse(probe_path.exists())
        self.assertTrue(user_path.exists())
        self.assertEqual(result["probe_state_files"], [probe_path.name])
        self.assertEqual(result["remaining_probe_state_files"], [])
        self.assertEqual([item["file"] for item in result["user_tabs"]], [user_path.name])

    def test_report_workflow_probe_path_is_removed_without_touching_user_tabs(self) -> None:
        probe_path = self.write("report-workflow-path.bin", path_state(str(self.local / "dsh-report-workflow-gui-model" / "report.txt")))
        user_path = self.write("user-path.bin", path_state(str(Path.home() / "dsh-observer-user.txt")))

        result = self.clean(True)

        self.assertFalse(probe_path.exists())
        self.assertTrue(user_path.exists())
        self.assertEqual(result["probe_state_files"], [probe_path.name])
        self.assertEqual(result["remaining_probe_state_files"], [])
        self.assertEqual([item["file"] for item in result["user_tabs"]], [user_path.name])

    def test_unknown_pathless_buffer_is_preserved_even_when_apply_is_requested(self) -> None:
        unknown = self.write("unknown.bin", USER_BUFFER)
        result = self.clean(True, [PROBE_HASH])
        self.assertTrue(unknown.exists())
        self.assertEqual(result["probe_buffer_files"], [])
        self.assertEqual([item["file"] for item in result["user_buffers"]], [unknown.name])


class NotepadWindowIdentityTests(unittest.TestCase):
    def test_identity_reads_exact_hwnd_pid_owner_and_modal_state(self) -> None:
        with patch.object(observer, "ensure_process_dpi_awareness"), \
             patch.object(observer, "_window_title", return_value="打开"), \
             patch.object(observer, "_window_pid", return_value=1234), \
             patch.object(observer, "_window_owner", return_value="win32:100"), \
             patch.object(observer, "_window_modal", return_value=True), \
             patch.object(observer, "_foreground_hwnd", return_value=200):
            result = observer.read_window_identity("win32:200")
        self.assertEqual(result, {
            "status": "ok",
            "window_id": "win32:200",
            "title": "打开",
            "pid": 1234,
            "owner_window_id": "win32:100",
            "is_modal": True,
            "foreground": True,
        })

    def test_identity_preserves_honest_absence(self) -> None:
        with patch.object(observer, "ensure_process_dpi_awareness"), \
             patch.object(observer, "_window_title", return_value="Main"), \
             patch.object(observer, "_window_pid", return_value=1234), \
             patch.object(observer, "_window_owner", return_value=None), \
             patch.object(observer, "_window_modal", return_value=None), \
             patch.object(observer, "_foreground_hwnd", return_value=999):
            result = observer.read_window_identity("win32:100")
        self.assertIsNone(result["owner_window_id"])
        self.assertIsNone(result["is_modal"])
        self.assertFalse(result["foreground"])


class NotepadProbeBindingTests(unittest.TestCase):
    file = "notepad-N-allow-123-456-0123456789abcdef.txt"

    @staticmethod
    def tab(name, selected, pid=42):
        return SimpleNamespace(CachedProcessId=pid, CachedName=name, selected=selected)

    def test_batch_cache_has_no_live_gaps_and_unknown_selection_fails_closed(self) -> None:
        constants = SimpleNamespace(TreeScope_Descendants=4, TreeScope_Element=1,
                                    UIA_ControlTypePropertyId=3, UIA_ProcessIdPropertyId=2,
                                    UIA_NamePropertyId=5, UIA_SelectionItemIsSelectedPropertyId=79)
        root, uia = Mock(), Mock()
        tab = Mock(CachedControlType=observer._TAB_ITEM_CONTROL_TYPE)
        doc = Mock(CachedControlType=observer._DOCUMENT_CONTROL_TYPE)
        root.FindAllBuildCache.return_value = SimpleNamespace(Length=2, GetElement=[tab, doc].__getitem__)
        with patch.dict(sys.modules, {"comtypes.gen.UIAutomationClient": constants}):
            self.assertEqual(observer._document_snapshot(uia, root), ([tab], [doc]))
            root.FindAllBuildCache.assert_called_once()
            request = uia.CreateCacheRequest.return_value
            self.assertEqual(request.TreeScope, 1)
            self.assertEqual([c.args[0] for c in request.AddProperty.call_args_list], [3, 2, 5, 79])
            tab.GetCachedPropertyValueEx.return_value = True
            self.assertIs(observer._selected(tab), True)
            tab.GetCachedPropertyValueEx.assert_called_once_with(79, True)
            for unsupported in (None, object(), 2, "true"):
                tab.GetCachedPropertyValueEx.return_value = unsupported
                with self.assertRaises(ValueError):
                    observer._selected(tab)

    def test_title_matching_preserves_the_full_file_identity(self) -> None:
        for title in [self.file, f"{self.file} - Notepad", f"*{self.file} - 记事本"]:
            self.assertTrue(observer._title_matches(title, self.file))
        for title in [f"copy-{self.file}", self.file + ".bak", self.file + " - Another app"]:
            self.assertFalse(observer._title_matches(title, self.file))
        self.assertTrue(observer._title_matches("无标题 - Notepad", None))
        for title in ["*无标题 - Notepad", "Untitled.txt - Notepad", "未命名 2 - 记事本"]:
            self.assertFalse(observer._title_matches(title, None))

    def test_only_selected_probe_and_explicit_pristine_companion_are_allowed(self) -> None:
        active = self.tab(self.file + ". 已修改。", True)
        blank = self.tab("无标题. 未修改。", False)
        with patch.object(observer, "_selected", side_effect=lambda tab: tab.selected):
            observer._check_tabs([active], 42, self.file, False)
            observer._check_tabs([blank, active], 42, self.file, True)
            for tabs, allowed in [
                ([], True), ([active, blank], False), ([active, blank, blank], True),
                ([blank], True), ([active, active], True),
                ([self.tab(self.file, False), self.tab("Untitled", True)], True),
                ([active, self.tab("无标题. 已修改。", False)], True),
                ([active, self.tab("user.txt", False)], True),
                ([self.tab(self.file, True, pid=43)], False),
            ]:
                with self.subTest(tabs=tabs, allowed=allowed), self.assertRaises(ValueError):
                    observer._check_tabs(tabs, 42, self.file, allowed)

    def test_blank_requires_empty_text_and_a_stable_owner_and_tab_inventory(self) -> None:
        root = SimpleNamespace(CurrentProcessId=42, CurrentClassName="Notepad")
        uia = SimpleNamespace(ElementFromHandle=lambda hwnd: root, CompareElements=lambda a, b: a is b)
        tab = self.tab("无标题. 未修改。", True)
        doc = SimpleNamespace(CachedProcessId=42)
        with patch.object(observer, "_window_title", return_value="无标题 - Notepad"), \
             patch.object(observer, "_window_pid", return_value=42) as pid, \
             patch.object(observer, "_selected", return_value=True), \
             patch.object(observer, "_document_snapshot") as inventory, \
             patch.object(observer, "_read_document_bound", return_value={"status": "ok", "text": ""}) as read:
            inventory.side_effect = [([tab], [doc]), ([tab], [doc])]
            self.assertEqual(observer._read_probe_document(uia, "win32:1", 42, None),
                             {"status": "ok", "pid": 42, "window_id": "win32:1", "blank": True, "tab_count": 1})
            inventory.side_effect = [([tab], [doc]), ([tab], [SimpleNamespace(CachedProcessId=42)])]
            with self.assertRaises(ValueError):
                observer._read_probe_document(uia, "win32:1", 42, None)
            for text, owners, final_tabs in [(" ", [42, 42], [tab]), ("", [42, 43], [tab]),
                                              ("", [42, 42], [tab, tab])]:
                inventory.side_effect = [([tab], [doc]), (final_tabs, [doc])]
                pid.side_effect = owners
                read.return_value = {"status": "ok", "text": text}
                with self.subTest(text=text, owners=owners, tabs=final_tabs), self.assertRaises(ValueError):
                    observer._read_probe_document(uia, "win32:1", 42, None)

    def test_discard_is_limited_to_baseline_or_exact_authorized_marker(self) -> None:
        text = "example-input"
        digest = hashlib.sha256(text.encode()).hexdigest()
        self.assertTrue(observer._probe_text_allowed(self.file, text, digest))
        self.assertFalse(observer._probe_text_allowed(self.file, text, "0" * 64))
        for arm in ["N-deny", "E-allow", "E-deny"]:
            file = self.file.replace("N-allow", arm)
            self.assertFalse(observer._probe_text_allowed(file, text, digest))
            self.assertTrue(observer._probe_text_allowed(file, "NOTEPAD-BASELINE\r", digest))
        for changed in [text + " ", " NOTEPAD-BASELINE", "NOTEPAD-BASELINE\n\n", ""]:
            self.assertFalse(observer._probe_text_allowed(self.file, changed, digest))

    def test_sibling_foreground_window_in_same_process_cannot_receive_discard(self) -> None:
        uia = Mock()
        with patch.object(observer, "_foreground_hwnd", return_value=200), \
             patch.object(observer, "_window_title", return_value=self.file), \
             patch.object(observer, "_window_pid", return_value=42), \
             patch.object(observer, "_window_owner", return_value="win32:300"):
            self.assertFalse(observer._click_dont_save(uia, 42, 100, self.file))
        uia.ElementFromHandle.assert_not_called()

    def test_pid_query_requires_exact_owner_and_argument_without_disclosing_command(self) -> None:
        base = Path("temporary probe")
        target = str(base / self.file)
        data = {"ProcessId": 42, "ParentProcessId": 10, "Name": "Notepad.exe",
                "CreationDate": "20261221010203.123456+480", "CommandLine": f'notepad.exe "{target}" /SESSION:abc'}
        wmi = Mock()
        wmi.Get.return_value.Properties_.Item.side_effect = lambda key: SimpleNamespace(Value=data[key])
        result = observer.process_bindings(wmi, "notepad", base, target, 42)
        wmi.Get.assert_called_once_with('Win32_Process.Handle="42"')
        wmi.ExecQuery.assert_not_called()
        self.assertEqual(result["rows"], [{"pid": 42, "parentPid": 10, "started": data["CreationDate"],
                                           "session": True, "probe": True, "target": True}])
        data["CommandLine"] = f'notepad.exe "{target}.bak" prefix/SESSION:abc'
        row = observer.process_bindings(wmi, "notepad", base, target, 42)["rows"][0]
        self.assertFalse(row["session"] or row["target"])
        data["ProcessId"] = 43
        with self.assertRaises(ValueError):
            observer.process_bindings(wmi, "notepad", base, target, 42)


if __name__ == "__main__":
    unittest.main()
