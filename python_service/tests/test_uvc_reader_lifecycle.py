"""Cv2FrameSource 后台读线程生命周期回归（零真实 UVC/cv2）。"""
import sys
import threading
import time
import types
import unittest
from pathlib import Path
from unittest import mock

_SVC_ROOT = str(Path(__file__).resolve().parents[1])
if _SVC_ROOT not in sys.path:
    sys.path.insert(0, _SVC_ROOT)

from dsh_physical import uvc  # noqa: E402
from dsh_physical.errors import ErrorKind, PhysicalError  # noqa: E402


class _BlockingCap:
    def __init__(self):
        self.entered = threading.Event()
        self.release_read = threading.Event()
        self.calls = 0
        self.release_count = 0

    def isOpened(self):
        return True

    def set(self, *_args):
        return None

    def read(self):
        self.calls += 1
        self.entered.set()
        self.release_read.wait()
        return False, None

    def release(self):
        self.release_count += 1
        self.release_read.set()


def _cv2_module(cap_factory):
    module = types.ModuleType("cv2")
    module.CAP_DSHOW = 1
    module.CAP_PROP_FRAME_WIDTH = 3
    module.CAP_PROP_FRAME_HEIGHT = 4
    module.CAP_PROP_FPS = 5
    module.VideoCapture = cap_factory
    return module


def _wait_for(predicate, timeout_s=1.0):
    deadline = time.monotonic() + timeout_s
    while time.monotonic() < deadline:
        if predicate():
            return True
        time.sleep(0.005)
    return predicate()


class UvcReaderLifecycleTests(unittest.TestCase):
    def test_stop_timeout_retains_reader_and_blocks_restart_until_real_exit(self):
        cap = _BlockingCap()
        constructions = []
        module = _cv2_module(lambda *_a, **_k: constructions.append(cap) or cap)
        with mock.patch.dict(sys.modules, {"cv2": module}):
            source = uvc.Cv2FrameSource(0, read_timeout_s=0.05)
            source.open()
            try:
                with self.assertRaises(PhysicalError):
                    source.read()
                self.assertTrue(cap.entered.wait(1.0))
                old_thread = source._reader_thread
                self.assertIsNotNone(old_thread)
                with mock.patch.object(old_thread, "join", return_value=None):
                    source._stop_reader()
                self.assertIs(source._reader_thread, old_thread)
                self.assertIs(source._reader_cap, cap)
                self.assertTrue(source.describe()["reader_alive"])

                with self.assertRaises(PhysicalError) as caught:
                    source._ensure_reader()
                self.assertIs(caught.exception.kind, ErrorKind.BUSY)
                with self.assertRaises(PhysicalError) as caught:
                    source.open()
                self.assertIs(caught.exception.kind, ErrorKind.BUSY)
                self.assertEqual(len(constructions), 1)
                self.assertEqual(cap.calls, 1)

                cap.release_read.set()
                old_thread.join(1.0)
                self.assertFalse(old_thread.is_alive())
                self.assertTrue(_wait_for(lambda: source._reader_thread is None))
                self.assertIsNone(source._reader_cap)
                self.assertEqual(cap.calls, 1, "旧 reader 的 stop event 不得被清除后复活")
            finally:
                cap.release_read.set()
                source.close()
                if source._reader_thread is not None:
                    source._reader_thread.join(1.0)

    def test_concurrent_ensure_reader_creates_only_one_reader(self):
        source = uvc.Cv2FrameSource(0)
        source._cap = object()
        created = []
        start_entered = threading.Event()
        release_start = threading.Event()
        second_attempted = threading.Event()
        errors = []

        class FakeThread:
            def __init__(self, *_args, **_kwargs):
                self.alive = False
                created.append(self)

            def start(self):
                start_entered.set()
                release_start.wait(1.0)
                self.alive = True

            def is_alive(self):
                return self.alive

            def join(self, timeout=None):
                return None

        def ensure():
            try:
                source._ensure_reader()
            except BaseException as exc:  # pragma: no cover - asserted below
                errors.append(exc)

        def ensure_second():
            second_attempted.set()
            ensure()

        first = threading.Thread(target=ensure)
        second = threading.Thread(target=ensure_second)
        with mock.patch.object(uvc.threading, "Thread", FakeThread):
            first.start()
            try:
                self.assertTrue(start_entered.wait(1.0))
                second.start()
                self.assertTrue(second_attempted.wait(1.0))
                time.sleep(0.05)
                self.assertEqual(len(created), 1, "并发 ensure 不得创建第二个读线程")
                release_start.set()
                first.join(1.0)
                second.join(1.0)
                self.assertEqual(errors, [])
                self.assertEqual(len(created), 1)
            finally:
                release_start.set()
                first.join(1.0)
                if second.ident is not None:
                    second.join(1.0)
                for thread in created:
                    thread.alive = False
                source._reader_thread = None
                source._reader_cap = None
                source._reader_stop.set()

    def test_reader_thread_start_failure_rolls_back_state(self):
        source = uvc.Cv2FrameSource(0)
        source._cap = object()

        class BrokenThread:
            def __init__(self, *_args, **_kwargs):
                pass

            def start(self):
                raise RuntimeError("thread start failed")

            def is_alive(self):
                return False

            def join(self, timeout=None):
                return None

        with mock.patch.object(uvc.threading, "Thread", BrokenThread):
            with self.assertRaisesRegex(RuntimeError, "thread start failed"):
                source._ensure_reader()
        self.assertIsNone(source._reader_thread)
        self.assertIsNone(source._reader_cap)


if __name__ == "__main__":
    unittest.main()
