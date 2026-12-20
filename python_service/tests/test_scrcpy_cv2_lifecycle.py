"""Cv2FifoDecoder FIFO 握手线程生命周期回归（零真实 cv2/设备）。"""
import io
import os
import shutil
import sys
import tempfile
import threading
import time
import types
import unittest
from pathlib import Path
from unittest import mock

_SVC_ROOT = str(Path(__file__).resolve().parents[1])
if _SVC_ROOT not in sys.path:
    sys.path.insert(0, _SVC_ROOT)

from dsh_physical import scrcpyStream  # noqa: E402


class _Cap:
    def __init__(self):
        self.release_count = 0

    def isOpened(self):
        return True

    def read(self):
        return False, None

    def release(self):
        self.release_count += 1


class _Writer(io.BytesIO):
    def __init__(self):
        super().__init__()
        self.close_count = 0

    def close(self):
        self.close_count += 1
        super().close()


def _cv2_module(video_capture):
    module = types.ModuleType("cv2")
    module.VideoCapture = video_capture
    module.COLOR_BGR2RGB = 0
    module.cvtColor = lambda arr, _code: arr
    return module


def _wait_for(predicate, timeout_s=1.0):
    deadline = time.monotonic() + timeout_s
    while time.monotonic() < deadline:
        if predicate():
            return True
        time.sleep(0.005)
    return predicate()


class Cv2FifoLifecycleTests(unittest.TestCase):
    def _patches(self, cv2_module, writer_open):
        return (
            mock.patch.dict(sys.modules, {"cv2": cv2_module}),
            mock.patch.object(scrcpyStream.os, "mkfifo", create=True),
            mock.patch.object(scrcpyStream, "open", side_effect=writer_open, create=True),
            mock.patch.object(scrcpyStream.Cv2FifoDecoder, "_OPEN_JOIN_TIMEOUT_S", 0.05, create=True),
        )

    def test_close_during_blocked_capture_closes_late_cap_and_removes_dir(self):
        entered = threading.Event()
        release = threading.Event()
        cap = _Cap()
        cap_threads = []
        writer = _Writer()

        def video_capture(_path):
            cap_threads.append(threading.current_thread())
            entered.set()
            release.wait()
            return cap

        patches = self._patches(_cv2_module(video_capture), lambda *_a, **_k: writer)
        with patches[0], patches[1], patches[2], patches[3]:
            decoder = scrcpyStream.Cv2FifoDecoder()
            directory = decoder._dir
            try:
                self.assertTrue(entered.wait(1.0))
                started = time.monotonic()
                decoder.close()
                self.assertLess(time.monotonic() - started, 0.5)
                self.assertFalse(os.path.exists(directory))
                release.set()
                cap_threads[0].join(1.0)
                self.assertFalse(cap_threads[0].is_alive())
                self.assertEqual(cap.release_count, 1)
                self.assertIsNone(decoder._cap)
            finally:
                release.set()
                decoder.close()
                for thread in cap_threads:
                    thread.join(1.0)

    def test_close_during_blocked_writer_closes_late_writer_and_removes_dir(self):
        entered = threading.Event()
        release = threading.Event()
        cap = _Cap()
        writer = _Writer()
        writer_threads = []

        def writer_open(*_args, **_kwargs):
            writer_threads.append(threading.current_thread())
            entered.set()
            release.wait()
            return writer

        patches = self._patches(_cv2_module(lambda _path: cap), writer_open)
        with patches[0], patches[1], patches[2], patches[3]:
            decoder = scrcpyStream.Cv2FifoDecoder()
            directory = decoder._dir
            try:
                self.assertTrue(entered.wait(1.0))
                decoder.close()
                self.assertFalse(os.path.exists(directory))
                release.set()
                writer_threads[0].join(1.0)
                self.assertFalse(writer_threads[0].is_alive())
                self.assertEqual(writer.close_count, 1)
                self.assertIsNone(decoder._wfh)
            finally:
                release.set()
                decoder.close()
                for thread in writer_threads:
                    thread.join(1.0)

    def test_thread_start_failure_cleans_started_thread_and_temp_dir(self):
        root = tempfile.mkdtemp(prefix="dsh-cv2-lifecycle-test-")
        directory = os.path.join(root, "fifo")
        os.mkdir(directory)

        class FakeThread:
            def __init__(self, *_args, **_kwargs):
                self.alive = False
                self.join_calls = []

            def start(self):
                self.alive = True

            def is_alive(self):
                return self.alive

            def join(self, timeout=None):
                self.join_calls.append(timeout)
                self.alive = False

        class BrokenThread(FakeThread):
            def start(self):
                raise RuntimeError("thread start failed")

        first = FakeThread()
        broken = BrokenThread()
        thread_factory = mock.Mock(side_effect=[first, broken])
        patches = self._patches(_cv2_module(lambda _path: _Cap()), lambda *_a, **_k: _Writer())
        try:
            with patches[0], patches[1], patches[2], patches[3], \
                    mock.patch.object(scrcpyStream.tempfile, "mkdtemp", return_value=directory), \
                    mock.patch.object(scrcpyStream.threading, "Thread", thread_factory):
                with self.assertRaisesRegex(RuntimeError, "thread start failed"):
                    scrcpyStream.Cv2FifoDecoder()
            self.assertFalse(os.path.exists(directory))
            self.assertTrue(first.join_calls)
            self.assertFalse(first.alive)
        finally:
            shutil.rmtree(root, ignore_errors=True)

    def test_normal_close_releases_attached_resources_once(self):
        cap = _Cap()
        writer = _Writer()
        patches = self._patches(_cv2_module(lambda _path: cap), lambda *_a, **_k: writer)
        with patches[0], patches[1], patches[2], patches[3]:
            decoder = scrcpyStream.Cv2FifoDecoder()
            directory = decoder._dir
            try:
                self.assertTrue(_wait_for(lambda: decoder._cap is cap and decoder._wfh is writer))
                decoder.close()
                decoder.close()
                self.assertEqual(cap.release_count, 1)
                self.assertEqual(writer.close_count, 1)
                self.assertFalse(os.path.exists(directory))
            finally:
                decoder.close()


if __name__ == "__main__":
    unittest.main()
