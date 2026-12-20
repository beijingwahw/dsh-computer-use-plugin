"""AudioMonitor 后台读线程生命周期回归（零真实音频设备）。"""
import sys
import threading
import time
import unittest
from pathlib import Path
from unittest import mock

_SVC_ROOT = str(Path(__file__).resolve().parents[1])
if _SVC_ROOT not in sys.path:
    sys.path.insert(0, _SVC_ROOT)

from dsh_physical import audio  # noqa: E402


class _BlockingRunner:
    sample_rate = 8_000

    def __init__(self):
        self.entered = threading.Event()
        self.release = threading.Event()
        self._lock = threading.Lock()
        self.calls: list[int] = []

    def describe(self):
        return {"available": True, "backend": "fake"}

    def read(self):
        with self._lock:
            self.calls.append(threading.get_ident())
            first = len(self.calls) == 1
        if first:
            self.entered.set()
            self.release.wait()
        return []


class _IdleRunner:
    sample_rate = 8_000

    def __init__(self):
        self._lock = threading.Lock()
        self.calls = 0

    def describe(self):
        return {"available": True, "backend": "fake"}

    def read(self):
        with self._lock:
            self.calls += 1
        return []

    def call_count(self):
        with self._lock:
            return self.calls


class AudioMonitorLifecycleTests(unittest.TestCase):
    def test_stop_timeout_retains_thread_and_blocks_restart_until_real_exit(self):
        runner = _BlockingRunner()
        monitor = audio.AudioMonitor(runner)
        self.assertTrue(monitor.start())
        self.assertTrue(runner.entered.wait(1.0))
        old_thread = monitor._thread
        self.assertIsNotNone(old_thread)
        try:
            # 模拟 join 到点但原生 read 仍阻塞；不真实等待 1 秒。
            with mock.patch.object(old_thread, "join", return_value=None):
                monitor.stop()
            self.assertIs(monitor._thread, old_thread)
            self.assertTrue(old_thread.is_alive())
            self.assertFalse(monitor.start(), "旧读线程仍存活时不得重启或清其 stop event")
            self.assertEqual(len(runner.calls), 1)

            runner.release.set()
            old_thread.join(1.0)
            self.assertFalse(old_thread.is_alive())
            deadline = time.monotonic() + 1.0
            while monitor._thread is not None and time.monotonic() < deadline:
                time.sleep(0.005)
            self.assertIsNone(monitor._thread)

            self.assertTrue(monitor.start())
            deadline = time.monotonic() + 1.0
            while len(runner.calls) < 2 and time.monotonic() < deadline:
                time.sleep(0.005)
            self.assertEqual(len(runner.calls), 2)
            self.assertIsNot(monitor._thread, old_thread)
        finally:
            runner.release.set()
            monitor.stop()
            for thread in (old_thread, monitor._thread):
                if thread is not None and thread is not threading.current_thread():
                    thread.join(1.0)

    def test_concurrent_start_creates_only_one_reader(self):
        runner = _BlockingRunner()
        monitor = audio.AudioMonitor(runner)
        created = []
        start_entered = threading.Event()
        release_start = threading.Event()
        second_attempted = threading.Event()
        results = []

        class FakeThread:
            def __init__(self, *_args, **_kwargs):
                self._alive = False
                created.append(self)

            def start(self):
                start_entered.set()
                release_start.wait(1.0)
                self._alive = True

            def is_alive(self):
                return self._alive

            def join(self, timeout=None):
                return None

        def start_monitor():
            results.append(monitor.start())

        def start_second():
            second_attempted.set()
            start_monitor()

        first = threading.Thread(target=start_monitor)
        second = threading.Thread(target=start_second)
        with mock.patch.object(audio.threading, "Thread", FakeThread):
            first.start()
            try:
                self.assertTrue(start_entered.wait(1.0))
                second.start()
                self.assertTrue(second_attempted.wait(1.0))
                time.sleep(0.05)
                self.assertEqual(len(created), 1, "并发 start 不得创建第二个读线程")
                release_start.set()
                first.join(1.0)
                second.join(1.0)
                self.assertEqual(results, [True, True])
                self.assertEqual(len(created), 1)
            finally:
                release_start.set()
                first.join(1.0)
                if second.ident is not None:
                    second.join(1.0)
                for thread in created:
                    thread._alive = False
                monitor.stop()

    def test_stop_during_initial_probe_prevents_late_thread_start(self):
        runner = _BlockingRunner()
        monitor = audio.AudioMonitor(runner)
        results = []

        def warm():
            results.append(monitor.ensure_started())

        worker = threading.Thread(target=warm)
        worker.start()
        try:
            self.assertTrue(runner.entered.wait(1.0))
            monitor.stop()  # 尚无后台线程：必须使在途暖机失效
            runner.release.set()
            worker.join(1.0)
            self.assertFalse(worker.is_alive())
            self.assertEqual(results[0]["available"], True)
            self.assertIsNone(monitor._thread, "stop 后不得由在途 ensure_started 迟起读线程")
        finally:
            runner.release.set()
            worker.join(1.0)
            monitor.stop()
            thread = monitor._thread
            if thread is not None and thread is not threading.current_thread():
                thread.join(1.0)

    def test_stop_during_warmup_sleep_prevents_further_drains(self):
        runner = _IdleRunner()
        monitor = audio.AudioMonitor(runner)
        sleep_entered = threading.Event()
        release_sleep = threading.Event()
        results = []

        def blocked_sleep(_seconds):
            if not sleep_entered.is_set():
                sleep_entered.set()
                release_sleep.wait(1.0)

        def warm():
            results.append(monitor.ensure_started())

        worker = threading.Thread(target=warm)
        with mock.patch.object(audio.time, "sleep", blocked_sleep):
            worker.start()
            try:
                self.assertTrue(sleep_entered.wait(1.0))
                monitor.stop()
                calls_after_stop = runner.call_count()
                release_sleep.set()
                worker.join(1.0)
                self.assertFalse(worker.is_alive())
                self.assertEqual(results[0]["available"], True)
                self.assertEqual(
                    runner.call_count(), calls_after_stop,
                    "暖机在 stop 返回后不得继续 drain_once",
                )
                self.assertIsNone(monitor._thread)
            finally:
                release_sleep.set()
                worker.join(1.0)
                monitor.stop()
                thread = monitor._thread
                if thread is not None and thread is not threading.current_thread():
                    thread.join(1.0)

    def test_normal_ensure_started_warms_and_starts_one_reader(self):
        runner = _IdleRunner()
        monitor = audio.AudioMonitor(runner)

        desc = monitor.ensure_started()

        self.assertEqual(desc["available"], True)
        self.assertGreaterEqual(runner.call_count(), 2)
        self.assertIsNotNone(monitor._thread)
        self.assertTrue(monitor._thread.is_alive())
        monitor.stop()
        self.assertIsNone(monitor._thread)

    def test_ensure_started_after_stop_does_not_probe_or_restart(self):
        runner = _IdleRunner()
        monitor = audio.AudioMonitor(runner)
        monitor.stop()
        calls_after_stop = runner.call_count()

        desc = monitor.ensure_started()

        self.assertEqual(desc["available"], True)
        self.assertEqual(runner.call_count(), calls_after_stop, "关停后暖机不得再触碰原生 runner")
        self.assertIsNone(monitor._thread, "端点暖机不得复活已关停采集")
        self.assertTrue(monitor.start(), "显式 start 仍保留重启能力")
        self.assertIsNotNone(monitor._thread)
        calls_after_restart = runner.call_count()
        self.assertEqual(monitor.ensure_started()["available"], True)
        self.assertGreater(runner.call_count(), calls_after_restart, "显式重启后恢复自动暖机")
        monitor.stop()

    def test_mock_warmup_respects_stop_and_explicit_restart(self):
        runner = audio.MockRunner([[0.1], [0.2]], sample_rate=8_000)
        monitor = audio.AudioMonitor(runner)
        monitor.stop()

        desc = monitor.ensure_started()

        self.assertEqual(desc["backend"], "mock")
        self.assertEqual(len(monitor._ring), 0)
        self.assertEqual(len(runner._script), 2, "stop 后 mock 暖机不得消耗脚本")
        self.assertTrue(monitor.start())
        self.assertEqual(monitor.ensure_started()["backend"], "mock")
        self.assertEqual(len(monitor._ring), 2)
        self.assertEqual(len(runner._script), 0)

    def test_thread_start_failure_resets_monitor_state(self):
        runner = _BlockingRunner()
        monitor = audio.AudioMonitor(runner)

        class BrokenThread:
            def __init__(self, *_args, **_kwargs):
                pass

            def start(self):
                raise RuntimeError("thread start failed")

            def is_alive(self):
                return False

            def join(self, timeout=None):
                return None

        with mock.patch.object(audio.threading, "Thread", BrokenThread):
            with self.assertRaisesRegex(RuntimeError, "thread start failed"):
                monitor.start()
        self.assertIsNone(monitor._thread)
        self.assertTrue(monitor.start())
        self.assertTrue(runner.entered.wait(1.0))
        monitor.stop()
        runner.release.set()
        thread = monitor._thread
        if thread is not None:
            thread.join(1.0)


if __name__ == "__main__":
    unittest.main()
