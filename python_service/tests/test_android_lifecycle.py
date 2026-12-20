"""AndroidController 关停屏障与抓帧目录生命周期回归（零真设备）。"""
import sys
import threading
import time
import unittest
from pathlib import Path
from unittest import mock

_SVC_ROOT = str(Path(__file__).resolve().parents[1])
if _SVC_ROOT not in sys.path:
    sys.path.insert(0, _SVC_ROOT)

from PIL import Image  # noqa: E402

from dsh_physical.android import AndroidController  # noqa: E402
from dsh_physical.config import AndroidConfig  # noqa: E402
from dsh_physical.errors import ErrorKind, PhysicalError  # noqa: E402
from dsh_physical.scrcpyStream import StreamConfig  # noqa: E402


def _wait_for(predicate, timeout_s=1.0):
    deadline = time.monotonic() + timeout_s
    while time.monotonic() < deadline:
        if predicate():
            return True
        time.sleep(0.005)
    return predicate()


class AndroidLifecycleTests(unittest.TestCase):
    def test_input_actions_after_close_are_rejected_without_probe_or_dispatch(self):
        ctrl = AndroidController(AndroidConfig(), runner=mock.Mock(return_value=(1, b"", b"must not run")))
        ctrl._to_px = mock.Mock(return_value=(540, 960, 1080, 1920))
        ctrl.resolution_or_raise = mock.Mock(return_value=(1080, 1920))
        ctrl._shell = mock.Mock()
        ctrl._adb = mock.Mock(return_value=(0, b"", b""))
        for name in ("_control_tap", "_control_drag", "_control_key", "_control_scroll"):
            setattr(ctrl, name, mock.Mock(return_value=False))
        ctrl.close()

        actions = [
            ("tap", lambda: ctrl.tap("emu1", 0.5, 0.5)),
            ("tap-dry-run", lambda: ctrl.tap("emu1", 0.5, 0.5, dry_run=True)),
            ("drag", lambda: ctrl.drag("emu1", {"x": 0.2, "y": 0.2}, {"x": 0.8, "y": 0.8})),
            ("drag-dry-run", lambda: ctrl.drag(
                "emu1", {"x": 0.2, "y": 0.2}, {"x": 0.8, "y": 0.8}, dry_run=True,
            )),
            ("type-text", lambda: ctrl.type_text("emu1", "x", clear_first=True)),
            ("type-text-dry-run", lambda: ctrl.type_text("emu1", "x", dry_run=True)),
            ("key", lambda: ctrl.key("emu1", ["enter"])),
            ("key-dry-run", lambda: ctrl.key("emu1", ["enter"], dry_run=True)),
            ("scroll", lambda: ctrl.scroll("emu1", "down", 2)),
            ("scroll-dry-run", lambda: ctrl.scroll("emu1", "down", 2, dry_run=True)),
        ]
        for label, action in actions:
            with self.subTest(label=label):
                with self.assertRaises(PhysicalError) as caught:
                    action()
                self.assertIs(caught.exception.kind, ErrorKind.INVALID_STATE)

        for probe in (
            ctrl._to_px, ctrl.resolution_or_raise, ctrl._shell, ctrl._adb,
            ctrl._control_tap, ctrl._control_drag, ctrl._control_key, ctrl._control_scroll,
        ):
            probe.assert_not_called()

    def test_same_serial_action_waiter_rechecks_close_before_dispatch(self):
        ctrl = AndroidController(AndroidConfig(), runner=mock.Mock(return_value=(1, b"", b"must not run")))
        ctrl._to_px = mock.Mock(return_value=(540, 960, 1080, 1920))
        ctrl._control_tap = mock.Mock(return_value=False)
        first_entered = threading.Event()
        release_first = threading.Event()
        waiter_entered = threading.Event()
        calls = []
        results = {}
        errors = {}

        def shell(serial, verb, *args):
            calls.append(verb)
            if verb == "tap":
                first_entered.set()
                release_first.wait(1.0)

        ctrl._shell = mock.Mock(side_effect=shell)
        original_lock = ctrl._action_serial_lock

        class ObservedLock:
            def __init__(self, lock):
                self.lock = lock

            def __enter__(self):
                waiter_entered.set()
                return self.lock.__enter__()

            def __exit__(self, *exc):
                return self.lock.__exit__(*exc)

        def observed_lock(serial):
            lock = original_lock(serial)
            if threading.current_thread().name == "android-action-waiter":
                return ObservedLock(lock)
            return lock

        def run(label, action):
            try:
                results[label] = action()
            except BaseException as exc:  # pragma: no cover - asserted below
                errors[label] = exc

        first = threading.Thread(
            target=run, args=("first", lambda: ctrl.tap("emu1", 0.5, 0.5)),
            name="android-first-action", daemon=True,
        )
        second = threading.Thread(
            target=run, args=("second", lambda: ctrl.type_text("emu1", "x")),
            name="android-action-waiter", daemon=True,
        )
        with mock.patch.object(ctrl, "_action_serial_lock", side_effect=observed_lock):
            first.start()
            try:
                self.assertTrue(first_entered.wait(1.0))
                second.start()
                self.assertTrue(waiter_entered.wait(1.0))
                ctrl.close()
                release_first.set()
                first.join(1.0)
                second.join(1.0)
                self.assertFalse(first.is_alive())
                self.assertFalse(second.is_alive())
                self.assertEqual(results["first"]["click_count"], 1)
                self.assertIsInstance(errors.get("second"), PhysicalError)
                self.assertIs(errors["second"].kind, ErrorKind.INVALID_STATE)
                self.assertEqual(calls, ["tap"], "关停后同 serial 等待者不得派发 text")
            finally:
                release_first.set()
                first.join(1.0)
                second.join(1.0)
                ctrl.close()

    def test_close_between_double_click_dispatches_prevents_second_tap(self):
        ctrl = AndroidController(AndroidConfig(), runner=mock.Mock(return_value=(1, b"", b"must not run")))
        ctrl._to_px = mock.Mock(return_value=(540, 960, 1080, 1920))
        ctrl._control_tap = mock.Mock(return_value=False)
        calls = []

        def shell(serial, verb, *args):
            calls.append(verb)
            ctrl.close()

        ctrl._shell = mock.Mock(side_effect=shell)
        with self.assertRaises(PhysicalError) as caught:
            ctrl.tap("emu1", 0.5, 0.5, click_count=2)
        self.assertIs(caught.exception.kind, ErrorKind.INVALID_STATE)
        self.assertEqual(calls, ["tap"])

    def test_close_between_clear_first_and_text_prevents_text_dispatch(self):
        ctrl = AndroidController(AndroidConfig(), runner=mock.Mock(return_value=(1, b"", b"must not run")))
        ctrl._shell = mock.Mock()

        def adb(*args, **kwargs):
            ctrl.close()
            return 0, b"", b""

        ctrl._adb = mock.Mock(side_effect=adb)
        with self.assertRaises(PhysicalError) as caught:
            ctrl.type_text("emu1", "x", clear_first=True)
        self.assertIs(caught.exception.kind, ErrorKind.INVALID_STATE)
        ctrl._shell.assert_not_called()

    def test_device_management_after_close_is_rejected_without_adb_or_cache_write(self):
        for config in (AndroidConfig(), AndroidConfig(enabled=False)):
            with self.subTest(enabled=config.enabled):
                runner = mock.Mock(return_value=(0, b"", b""))
                ctrl = AndroidController(config, runner=runner)
                ctrl.close()
                actions = [
                    ("list-devices", ctrl.list_devices),
                    ("connect", lambda: ctrl.connect("192.0.2.1:5555")),
                    ("disconnect", lambda: ctrl.disconnect("192.0.2.1:5555")),
                    ("resolution", lambda: ctrl.resolution_or_raise("emu1")),
                ]
                for label, action in actions:
                    with self.subTest(label=label):
                        with self.assertRaises(PhysicalError) as caught:
                            action()
                        self.assertIs(caught.exception.kind, ErrorKind.INVALID_STATE)
                runner.assert_not_called()
                self.assertIsNone(ctrl._inventory_cache)
                self.assertEqual(ctrl._resolution_cache, {})
                self.assertIsNone(ctrl.cached_inventory())
                self.assertTrue(ctrl.stream_stats()["absent"])

    def test_list_devices_close_during_initial_adb_prevents_resolution_and_cache_write(self):
        entered = threading.Event()
        release = threading.Event()
        calls = []
        results = []
        errors = []

        def runner(argv, timeout_s=15.0, cwd=None):
            calls.append(list(argv[1:]))
            if argv[1:] == ["devices"]:
                entered.set()
                release.wait(1.0)
                return 0, b"List of devices attached\nemu1 device\n", b""
            if argv[1:] == ["-s", "emu1", "shell", "wm", "size"]:
                return 0, b"Physical size: 1080x1920\n", b""
            return 1, b"", b"unexpected command"

        ctrl = AndroidController(AndroidConfig(), runner=runner)

        def list_devices():
            try:
                results.append(ctrl.list_devices())
            except BaseException as exc:  # pragma: no cover - asserted below
                errors.append(exc)

        worker = threading.Thread(target=list_devices, daemon=True)
        worker.start()
        try:
            self.assertTrue(entered.wait(1.0))
            ctrl.close()
            release.set()
            worker.join(1.0)
            self.assertFalse(worker.is_alive())
            self.assertEqual(results, [])
            self.assertIsInstance(errors[0], PhysicalError)
            self.assertIs(errors[0].kind, ErrorKind.INVALID_STATE)
            self.assertEqual(calls, [["devices"]], "关停后不得继续 wm size 探测")
            self.assertIsNone(ctrl._inventory_cache)
            self.assertEqual(ctrl._resolution_cache, {})
        finally:
            release.set()
            worker.join(1.0)
            ctrl.close()

    def test_resolution_close_during_adb_prevents_cache_write(self):
        entered = threading.Event()
        release = threading.Event()
        results = []
        errors = []

        def runner(argv, timeout_s=15.0, cwd=None):
            entered.set()
            release.wait(1.0)
            return 0, b"Physical size: 1080x1920\n", b""

        ctrl = AndroidController(AndroidConfig(), runner=runner)

        def resolve():
            try:
                results.append(ctrl.resolution_or_raise("emu1"))
            except BaseException as exc:  # pragma: no cover - asserted below
                errors.append(exc)

        worker = threading.Thread(target=resolve, daemon=True)
        worker.start()
        try:
            self.assertTrue(entered.wait(1.0))
            ctrl.close()
            release.set()
            worker.join(1.0)
            self.assertFalse(worker.is_alive())
            self.assertEqual(results, [])
            self.assertIsInstance(errors[0], PhysicalError)
            self.assertIs(errors[0].kind, ErrorKind.INVALID_STATE)
            self.assertEqual(ctrl._resolution_cache, {})
        finally:
            release.set()
            worker.join(1.0)
            ctrl.close()

    def test_grab_after_close_is_rejected_without_probe_or_directory(self):
        runner = mock.Mock(return_value=(1, b"", b"must not run"))
        ctrl = AndroidController(AndroidConfig(), runner=runner)
        ctrl.close()
        with self.assertRaises(PhysicalError) as caught:
            ctrl.grab_frame("emu1")
        self.assertIs(caught.exception.kind, ErrorKind.INVALID_STATE)
        runner.assert_not_called()
        self.assertIsNone(ctrl._stream_hub)
        self.assertEqual(ctrl._grab_dirs, {})

    def test_close_during_hub_probe_does_not_install_late_hub(self):
        ctrl = AndroidController(
            AndroidConfig(),
            runner=mock.Mock(return_value=(1, b"", b"must not run")),
            stream_cfg=StreamConfig(enabled=True),
            stream_decoder_factory=lambda: object(),
        )
        entered = threading.Event()
        release = threading.Event()
        results = []
        errors = []

        def probe():
            entered.set()
            release.wait()
            return True, "2.7.1"

        def acquire():
            try:
                results.append(ctrl._hub())
            except BaseException as exc:  # pragma: no cover - asserted below
                errors.append(exc)

        with mock.patch.object(ctrl, "_scrcpy_available", side_effect=probe):
            thread = threading.Thread(target=acquire, daemon=True)
            thread.start()
            try:
                self.assertTrue(entered.wait(1.0))
                ctrl.close()
                release.set()
                thread.join(1.0)
                self.assertFalse(thread.is_alive())
                self.assertEqual(errors, [])
                self.assertEqual(results, [None])
                self.assertIsNone(ctrl._stream_hub)
            finally:
                release.set()
                ctrl.close()
                thread.join(1.0)

    def test_close_during_active_grab_defers_directory_removal_until_finish(self):
        entered = threading.Event()
        release = threading.Event()
        cwds = []
        results = []
        errors = []

        def runner(argv, timeout_s=15.0, cwd=None):
            if "--screenshot" in argv:
                cwds.append(cwd)
                entered.set()
                release.wait()
                Image.new("RGB", (32, 48), (11, 22, 33)).save(
                    Path(cwd) / "screenshot_0001.png", format="PNG",
                )
                return 0, b"", b""
            return 1, b"", b"unexpected command"

        ctrl = AndroidController(AndroidConfig(), runner=runner)
        ctrl._scrcpy_probe = (True, "2.7.1")

        def grab():
            try:
                results.append(ctrl.grab_frame("emu1"))
            except BaseException as exc:  # pragma: no cover - asserted below
                errors.append(exc)

        thread = threading.Thread(target=grab, daemon=True)
        thread.start()
        try:
            self.assertTrue(entered.wait(1.0))
            ctrl.close()
            self.assertEqual(ctrl._grab_dirs, {})
            self.assertTrue(Path(cwds[0]).exists(), "活跃抓帧目录不得被 close 提前删除")
            release.set()
            thread.join(1.0)
            self.assertFalse(thread.is_alive())
            self.assertEqual(errors, [])
            self.assertEqual(results[0][0].size, (32, 48))
            self.assertFalse(Path(cwds[0]).exists(), "活跃抓帧结束后须回收 retired 目录")
        finally:
            release.set()
            ctrl.close()
            thread.join(1.0)

    def test_same_serial_waiter_cannot_create_directory_after_close(self):
        entered = threading.Event()
        release = threading.Event()
        waiter_called = threading.Event()
        cwds = []
        results = {"first": None, "second": None}
        errors = []

        def runner(argv, timeout_s=15.0, cwd=None):
            if "--screenshot" in argv:
                cwds.append(cwd)
                if len(cwds) == 1:
                    entered.set()
                    release.wait()
                Image.new("RGB", (32, 48), (11, 22, 33)).save(
                    Path(cwd) / "screenshot_0001.png", format="PNG",
                )
                return 0, b"", b""
            return 1, b"", b"unexpected command"

        ctrl = AndroidController(AndroidConfig(), runner=runner)
        ctrl._scrcpy_probe = (True, "2.7.1")
        original_lock = ctrl._grab_serial_lock

        def observed_lock(serial):
            lock = original_lock(serial)
            if threading.current_thread().name == "android-waiter":
                waiter_called.set()
            return lock

        def grab(key):
            try:
                results[key] = ctrl.grab_frame("emu1")
            except BaseException as exc:  # pragma: no cover - asserted below
                results[key] = exc
                errors.append(exc)

        first = threading.Thread(target=grab, args=("first",), daemon=True)
        second = threading.Thread(
            target=grab, args=("second",), name="android-waiter", daemon=True,
        )
        with mock.patch.object(ctrl, "_grab_serial_lock", side_effect=observed_lock):
            first.start()
            try:
                self.assertTrue(entered.wait(1.0))
                second.start()
                self.assertTrue(waiter_called.wait(1.0))
                time.sleep(0.05)
                ctrl.close()
                release.set()
                first.join(1.0)
                second.join(1.0)
                self.assertFalse(first.is_alive())
                self.assertFalse(second.is_alive())
                self.assertEqual(results["first"][0].size, (32, 48))
                self.assertIsInstance(results["second"], PhysicalError)
                self.assertIs(results["second"].kind, ErrorKind.INVALID_STATE)
                self.assertEqual(len(cwds), 1, "关停后同 serial 等待者不得创建第二个工作目录")
                self.assertFalse(Path(cwds[0]).exists())
            finally:
                release.set()
                ctrl.close()
                first.join(1.0)
                if second.ident is not None:
                    second.join(1.0)


if __name__ == "__main__":
    unittest.main()
