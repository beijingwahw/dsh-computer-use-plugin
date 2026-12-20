"""scrcpy 流生命周期竞态回归（零真设备、零真 adb）。"""
import threading
import time
import unittest
from pathlib import Path
import sys
from unittest import mock

_SVC_ROOT = str(Path(__file__).resolve().parents[1])
if _SVC_ROOT not in sys.path:
    sys.path.insert(0, _SVC_ROOT)

from dsh_physical.scrcpyStream import ScrcpyStream, StreamConfig, StreamHub  # noqa: E402


class _Source:
    def __init__(self, *, eof: threading.Event | None = None, control=None):
        self._eof = eof or threading.Event()
        self._control = control
        self._control_taken = False
        self.close_count = 0

    def read(self, _n: int) -> bytes:
        self._eof.wait()
        return b""

    def close(self) -> None:
        self.close_count += 1
        self._eof.set()

    def take_control_socket(self):
        if self._control_taken:
            return None
        self._control_taken = True
        return self._control


class _Decoder:
    def __init__(self):
        self.close_count = 0

    def feed(self, _data: bytes):
        return []

    def close(self) -> None:
        self.close_count += 1


class _ControlSock:
    def __init__(self):
        self.close_count = 0

    def settimeout(self, _timeout) -> None:
        pass

    def sendall(self, _data: bytes) -> None:
        pass

    def close(self) -> None:
        self.close_count += 1


def _wait_state(stream: ScrcpyStream, expected: str, timeout_s: float = 1.0) -> bool:
    deadline = time.monotonic() + timeout_s
    while time.monotonic() < deadline:
        if stream.state == expected:
            return True
        time.sleep(0.005)
    return stream.state == expected


class ScrcpyLifecycleTests(unittest.TestCase):
    def test_stop_during_start_closes_late_resources_and_never_starts_reader(self):
        entered = threading.Event()
        release = threading.Event()
        source = _Source()
        decoder = _Decoder()

        class BlockingSpawner:
            def __call__(self, _serial):
                entered.set()
                release.wait()
                return source

        stream = ScrcpyStream(
            "emu", StreamConfig(enabled=True), BlockingSpawner(), lambda: decoder,
        )
        errors = []

        def start():
            try:
                stream.start()
            except BaseException as exc:  # pragma: no cover - asserted below
                errors.append(exc)

        thread = threading.Thread(target=start, daemon=True)
        thread.start()
        try:
            self.assertTrue(entered.wait(1.0))
            stream.stop()
            self.assertEqual(stream.state, "stopped")
            release.set()
            thread.join(1.0)
            self.assertFalse(thread.is_alive())
            self.assertEqual(errors, [])
            self.assertEqual(source.close_count, 1)
            self.assertEqual(decoder.close_count, 1)
            self.assertIsNone(stream._reader)
            self.assertEqual(stream.state, "stopped")
        finally:
            release.set()
            stream.stop()
            thread.join(1.0)

    def test_decoder_factory_failure_closes_already_created_source(self):
        source = _Source()

        class Spawner:
            def __call__(self, _serial):
                return source

        def broken_decoder():
            raise RuntimeError("decoder init failed")

        stream = ScrcpyStream("emu", StreamConfig(enabled=True), Spawner(), broken_decoder)
        with self.assertRaisesRegex(RuntimeError, "decoder init failed"):
            stream.start()
        self.assertEqual(source.close_count, 1)
        self.assertEqual(stream.state, "idle")
        self.assertIsNone(stream._reader)

    def test_reader_thread_start_failure_closes_resources_and_resets_idle(self):
        source = _Source()
        decoder = _Decoder()

        class Spawner:
            def __call__(self, _serial):
                return source

        class BrokenThread:
            def __init__(self, *_args, **_kwargs):
                pass

            def start(self):
                raise RuntimeError("thread start failed")

        stream = ScrcpyStream("emu", StreamConfig(enabled=True), Spawner(), lambda: decoder)
        with mock.patch("dsh_physical.scrcpyStream.threading.Thread", BrokenThread):
            with self.assertRaisesRegex(RuntimeError, "thread start failed"):
                stream.start()
        self.assertEqual(source.close_count, 1)
        self.assertEqual(decoder.close_count, 1)
        self.assertEqual(stream.state, "idle")
        self.assertIsNone(stream._reader)
        self.assertIsNone(stream._source)
        self.assertIsNone(stream._decoder)

    def test_reader_eof_closes_source_decoder_and_control_socket(self):
        eof = threading.Event()
        control = _ControlSock()
        source = _Source(eof=eof, control=control)
        decoder = _Decoder()

        class Spawner:
            def __call__(self, _serial):
                return source

        stream = ScrcpyStream("emu", StreamConfig(enabled=True), Spawner(), lambda: decoder)
        try:
            stream.start()
            self.assertTrue(_wait_state(stream, "running"))
            writer = stream.control_writer()
            self.assertIsNotNone(writer)
            eof.set()
            self.assertTrue(_wait_state(stream, "stopped"))
            stream.stop()
            self.assertEqual(source.close_count, 1)
            self.assertEqual(decoder.close_count, 1)
            self.assertEqual(control.close_count, 1)
        finally:
            eof.set()
            stream.stop()

    def test_hub_close_during_acquire_does_not_register_or_restart_watchdog(self):
        entered = threading.Event()
        release = threading.Event()
        source = _Source()

        class BlockingSpawner:
            def __call__(self, _serial):
                entered.set()
                release.wait()
                return source

        hub = StreamHub(
            StreamConfig(enabled=True, watchdog_tick_s=0.02),
            BlockingSpawner(), _Decoder, decoder_name="fake",
        )
        results = []
        errors = []

        def acquire():
            try:
                results.append(hub._acquire("emu"))
            except BaseException as exc:  # pragma: no cover - asserted below
                errors.append(exc)

        thread = threading.Thread(target=acquire, daemon=True)
        thread.start()
        try:
            self.assertTrue(entered.wait(1.0))
            hub.close()
            release.set()
            thread.join(1.0)
            self.assertFalse(thread.is_alive())
            self.assertEqual(errors, [])
            self.assertEqual(results, [None])
            self.assertEqual(source.close_count, 1)
            self.assertEqual(hub.stats(), {})
            self.assertTrue(hub._watchdog is None or not hub._watchdog.is_alive())
        finally:
            release.set()
            hub.close()
            source.close()
            thread.join(1.0)


if __name__ == "__main__":
    unittest.main()
