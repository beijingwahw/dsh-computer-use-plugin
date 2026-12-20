import asyncio
import os
import sys
import threading
import time
import types
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

_SVC_ROOT = str(Path(__file__).resolve().parents[1])
if _SVC_ROOT not in sys.path:
    sys.path.insert(0, _SVC_ROOT)

from dsh_physical import routes  # noqa: E402
from dsh_physical.config import ScreenshotConfig, load_config_from_env  # noqa: E402
from dsh_physical.errors import ErrorKind, PhysicalError  # noqa: E402


class FrameBudgetConfigTests(unittest.TestCase):
    def _load(self, **env):
        clean = {k: v for k, v in os.environ.items() if not k.startswith("DSH_PHYSICAL_")}
        clean.update(env)
        with patch.dict(os.environ, clean, clear=True):
            return load_config_from_env().screenshot

    def test_default_and_env_budget(self):
        self.assertEqual(self._load().frame_timeout_s, 2.0)
        self.assertEqual(self._load(DSH_PHYSICAL_FRAME_TIMEOUT_S="0.75").frame_timeout_s, 0.75)

    def test_invalid_budgets_are_rejected_not_clamped(self):
        for value in ("0", "-1", "nan", "inf", "not-a-number"):
            with self.subTest(value=value), self.assertRaises(ValueError):
                self._load(DSH_PHYSICAL_FRAME_TIMEOUT_S=value)


class FrameRouteBudgetTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.saved = dict(routes._controllers)
        routes._controllers.clear()
        self.config = types.SimpleNamespace(screenshot=SimpleNamespace(frame_timeout_s=0.03))
        routes._controllers["config"] = self.config

    def tearDown(self):
        routes._controllers.clear()
        routes._controllers.update(self.saved)

    @staticmethod
    def _requests():
        return {
            "frame_region_hash": routes.FrameRegionHashRequest(frame_id=1, region={"x": 0.5, "y": 0.5, "r": 0.1}),
            "frame_stats": routes.FrameStatsRequest(frame_id=1, regions=[]),
            "frame_rowmeans": routes.FrameRowmeansRequest(frame_id=1, grid=16),
            "frame_diff": routes.FrameDiffRequest(frame_a=1, frame_b=2, block=24, annotate=False),
        }

    async def test_all_frame_reads_timeout_without_replay(self):
        for name, request in self._requests().items():
            with self.subTest(endpoint=name):
                entered, release, finished = threading.Event(), threading.Event(), threading.Event()
                calls = []

                def blocked(*_args, **_kwargs):
                    calls.append(1)
                    entered.set()
                    try:
                        if not release.wait(1):
                            raise RuntimeError("test barrier timed out")
                        return None
                    finally:
                        finished.set()

                screen = types.SimpleNamespace(
                    frame_region_hash=blocked,
                    frame_stats=blocked,
                    frame_rowmeans=blocked,
                    frame_diff=blocked,
                )
                routes._controllers["screen"] = screen
                try:
                    started = time.monotonic()
                    response = await getattr(routes, name)(request)
                    elapsed = time.monotonic() - started
                    self.assertEqual(response["status"], "failure")
                    self.assertEqual(response["error"]["kind"], "action_timeout")
                    self.assertLess(elapsed, 0.25)
                    self.assertEqual(calls, [1])
                finally:
                    release.set()
                self.assertTrue(await asyncio.to_thread(finished.wait, 1))

    async def test_busy_backpressure_is_preserved_for_all_reads(self):
        error = PhysicalError(ErrorKind.BUSY, "executor pool queue full")
        routes._controllers["screen"] = types.SimpleNamespace(
            frame_region_hash=lambda *_args: None,
            frame_stats=lambda *_args: None,
            frame_rowmeans=lambda *_args: None,
            frame_diff=lambda *_args: None,
        )
        with patch.object(routes, "run_in_bounded", AsyncMock(side_effect=error)):
            for name, request in self._requests().items():
                with self.subTest(endpoint=name):
                    response = await getattr(routes, name)(request)
                    self.assertEqual(response["status"], "failure")
                    self.assertEqual(response["error"]["kind"], "busy")

    async def test_cancellation_propagates_without_replay(self):
        entered, release, finished = threading.Event(), threading.Event(), threading.Event()
        calls = []

        def blocked(*_args, **_kwargs):
            calls.append(1)
            entered.set()
            try:
                if not release.wait(1):
                    raise RuntimeError("test barrier timed out")
                return []
            finally:
                finished.set()

        routes._controllers["screen"] = types.SimpleNamespace(frame_stats=blocked)
        task = asyncio.create_task(routes.frame_stats(routes.FrameStatsRequest(frame_id=1, regions=[])))
        try:
            self.assertTrue(await asyncio.to_thread(entered.wait, 1))
            task.cancel()
            with self.assertRaises(asyncio.CancelledError):
                await task
            self.assertEqual(calls, [1])
        finally:
            release.set()
        self.assertTrue(await asyncio.to_thread(finished.wait, 1))

    async def test_normal_response_shapes_are_unchanged(self):
        screen = types.SimpleNamespace(
            frame_region_hash=lambda *_args: "abcdef0123456789",
            frame_stats=lambda *_args: [{"mean": 12.5}],
            frame_rowmeans=lambda *_args: [1, 2, 3],
            frame_diff=lambda *_args: {"changed": True, "annotated_jpeg": None},
        )
        routes._controllers["screen"] = screen
        expected = {
            "frame_region_hash": {"frame_id": 1, "region_dhash": "abcdef0123456789"},
            "frame_stats": {"frame_id": 1, "stats": [{"mean": 12.5}]},
            "frame_rowmeans": {"frame_id": 1, "rows": [1, 2, 3]},
            "frame_diff": {"changed": True},
        }
        for name, request in self._requests().items():
            with self.subTest(endpoint=name):
                response = await getattr(routes, name)(request)
                self.assertEqual(response["status"], "success")
                self.assertEqual(response["data"], expected[name])


if __name__ == "__main__":
    unittest.main()
