"""Raw Input hook 线程生命周期回归（零真实 Win32 窗口）。"""
import sys
import threading
import unittest
from contextlib import contextmanager
from pathlib import Path
from unittest import mock

_SVC_ROOT = str(Path(__file__).resolve().parents[1])
if _SVC_ROOT not in sys.path:
    sys.path.insert(0, _SVC_ROOT)

from dsh_physical import rawinput  # noqa: E402
from dsh_physical.config import RawInputConfig  # noqa: E402


class _FakeThread:
    def __init__(self, *_args, **_kwargs):
        self.alive = False
        self.join_calls = []

    def start(self):
        self.alive = True

    def is_alive(self):
        return self.alive

    def join(self, timeout=None):
        self.join_calls.append(timeout)


class _BrokenThread(_FakeThread):
    def start(self):
        raise RuntimeError("thread start failed")


@contextmanager
def _lifecycle(*, state="stopped", thread=None, tid=0, ready=None):
    status = {
        "state": state,
        "reason": None,
        "enabled": True,
        "started_at": None,
    }
    with (
        mock.patch.dict(rawinput._STATUS, status, clear=True),
        mock.patch.object(rawinput, "_thread", thread),
        mock.patch.object(rawinput, "_tid", tid),
        mock.patch.object(rawinput, "_ready", ready or threading.Event()),
        mock.patch.object(rawinput, "_mirror", None),
        mock.patch.object(rawinput, "_atexit_armed", False),
        mock.patch.object(rawinput.sys, "platform", "win32"),
    ):
        yield


class RawInputLifecycleTests(unittest.TestCase):
    def test_shutdown_timeout_retains_stopping_thread_and_blocks_restart(self):
        old = _FakeThread()
        old.alive = True
        with _lifecycle(state="running", thread=old, tid=123):
            rawinput.shutdown()
            desc = rawinput.describe()
            self.assertEqual(desc["state"], "stopping")
            self.assertTrue(desc["thread_alive"])
            self.assertIs(rawinput._thread, old)
            self.assertEqual(old.join_calls, [1.0])

            factory = mock.Mock(return_value=_FakeThread())
            with mock.patch.object(rawinput.threading, "Thread", factory):
                out = rawinput.ensure_started(RawInputConfig(enabled=True))
            factory.assert_not_called()
            self.assertEqual(out["state"], "stopping")
            self.assertIs(rawinput._thread, old)

    def test_real_thread_exit_allows_fresh_restart(self):
        old = _FakeThread()
        old.alive = True
        with _lifecycle(state="running", thread=old, tid=123):
            rawinput.shutdown()
            old.alive = False
            rawinput._finish_thread(old)
            self.assertIsNone(rawinput._thread)
            self.assertEqual(rawinput._tid, 0)
            self.assertEqual(rawinput.describe()["state"], "stopped")

            new = _FakeThread()
            factory = mock.Mock(return_value=new)
            with mock.patch.object(rawinput.threading, "Thread", factory):
                out = rawinput.ensure_started(RawInputConfig(enabled=True))
            factory.assert_called_once()
            self.assertIs(rawinput._thread, new)
            self.assertEqual(out["state"], "starting")

    def test_thread_start_failure_rolls_back_state(self):
        with _lifecycle(state="stopped", thread=None):
            factory = mock.Mock(return_value=_BrokenThread())
            with mock.patch.object(rawinput.threading, "Thread", factory):
                out = rawinput.ensure_started(RawInputConfig(enabled=True))
            self.assertEqual(out["state"], "unavailable")
            self.assertIn("thread start failed", out["reason"])
            self.assertIsNone(rawinput._thread)
            self.assertEqual(rawinput._tid, 0)
            self.assertTrue(rawinput._ready.is_set())

    def test_stale_thread_identity_cannot_mutate_new_lifecycle(self):
        old = _FakeThread()
        new = _FakeThread()
        new.alive = True
        ready = threading.Event()
        with _lifecycle(state="running", thread=new, tid=456, ready=ready):
            rawinput._set_state("stopped", None, owner=old)
            rawinput._finish_thread(old)
            self.assertEqual(rawinput.describe()["state"], "running")
            self.assertIs(rawinput._thread, new)
            self.assertEqual(rawinput._tid, 456)
            self.assertFalse(ready.is_set())


if __name__ == "__main__":
    unittest.main()
