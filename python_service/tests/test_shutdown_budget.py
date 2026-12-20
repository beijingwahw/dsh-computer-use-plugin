"""Service-wide shutdown budget regressions (zero real devices)."""
import asyncio
import os
import sys
import tempfile
import threading
import time
import unittest
from dataclasses import replace
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

_SVC_ROOT = str(Path(__file__).resolve().parents[1])
if _SVC_ROOT not in sys.path:
    sys.path.insert(0, _SVC_ROOT)

from dsh_physical import executors, server  # noqa: E402
from dsh_physical.config import AppConfig, load_config_from_env  # noqa: E402


class ShutdownBudgetConfigTests(unittest.TestCase):
    def _load(self, **env):
        clean = {k: v for k, v in os.environ.items() if not k.startswith("DSH_PHYSICAL_")}
        clean.update(env)
        with patch.dict(os.environ, clean, clear=True):
            return load_config_from_env().server

    def test_default_and_env_budget(self):
        self.assertEqual(self._load().shutdown_timeout_s, 3.0)
        self.assertEqual(
            self._load(DSH_PHYSICAL_SHUTDOWN_TIMEOUT_S="0.75").shutdown_timeout_s,
            0.75,
        )

    def test_invalid_budgets_are_rejected_not_clamped(self):
        for value in ("0", "-1", "nan", "inf", "not-a-number"):
            with self.subTest(value=value), self.assertRaises(ValueError):
                self._load(DSH_PHYSICAL_SHUTDOWN_TIMEOUT_S=value)


class ServiceShutdownBudgetTests(unittest.IsolatedAsyncioTestCase):
    async def test_lifespan_uses_one_total_budget_and_finalizes_after_controller_timeout(self):
        release = threading.Event()
        events = []
        lock = threading.Lock()

        def record(name):
            with lock:
                events.append(name)

        def blocked_sync(name):
            record(name)
            release.wait(0.5)

        async def blocked_async(name):
            record(name)
            await asyncio.sleep(0.3)

        input_ctrl = SimpleNamespace(
            release_all_holds=lambda reason: blocked_async("input"),
        )
        android = SimpleNamespace(
            close=lambda: blocked_sync("android"),
            grab_frame=lambda *_args, **_kwargs: None,
        )
        uvc = SimpleNamespace(close=lambda: blocked_async("uvc"))
        hid = SimpleNamespace(close=lambda: blocked_async("hid"))
        screen = SimpleNamespace(close=lambda: blocked_async("screen"))
        audio = SimpleNamespace(stop=lambda: blocked_sync("audio"))
        config = replace(
            AppConfig(),
            server=replace(AppConfig().server, transport="tcp", shutdown_timeout_s=0.08),
        )

        with tempfile.TemporaryDirectory() as tmp, patch.multiple(
            server,
            ensure_key=lambda _path: b"k" * 32,
            InputController=lambda _actions: input_ctrl,
            AndroidController=lambda _config: android,
            ScreenCapture=lambda *_a, **_kw: screen,
            UIFunnel=lambda _config: SimpleNamespace(),
            WindowManager=lambda _config, **_kwargs: SimpleNamespace(),
            UvcController=lambda _config: uvc,
            HidController=lambda _config: hid,
        ), patch.object(
            server.executors_module, "startup", side_effect=lambda _config: {},
        ), patch.object(
            server.executors_module, "shutdown_all",
            side_effect=lambda *_a, **_kw: record("executors"),
        ), patch.object(
            server.rawinput_module, "shutdown", side_effect=lambda: blocked_sync("rawinput"),
        ), patch.object(
            server.audio_module, "get_shared_monitor", return_value=audio, create=True,
        ), patch.object(
            server.shm_module, "cleanup_all", side_effect=lambda: record("shm"),
        ):
            app = server.create_app(config)

            async def run_lifespan():
                async with app.router.lifespan_context(app):
                    pass

            task = asyncio.create_task(run_lifespan())
            try:
                deadline = time.monotonic() + 0.2
                while time.monotonic() < deadline:
                    with lock:
                        started = set(events)
                    if {"input", "android", "uvc", "hid", "screen", "audio", "rawinput"} <= started:
                        break
                    await asyncio.sleep(0.005)
                with lock:
                    started = set(events)
                self.assertTrue(
                    {"input", "android", "uvc", "hid", "screen", "audio", "rawinput"} <= started,
                    "all controller cleanup paths must start concurrently",
                )
                started_at = time.monotonic()
                await asyncio.wait_for(task, 0.25)
                elapsed = time.monotonic() - started_at
                self.assertLess(elapsed, 0.2, "lifespan must honor one total shutdown budget")
                with lock:
                    final_events = list(events)
                self.assertIn("executors", final_events)
                self.assertIn("shm", final_events)
                self.assertLess(final_events.index("executors"), final_events.index("shm"))
            finally:
                release.set()
                if not task.done():
                    task.cancel()
                await asyncio.gather(task, return_exceptions=True)

    async def test_sync_shutdown_cancel_during_initial_yield_consumes_late_exception(self):
        loop = asyncio.get_running_loop()
        entered_sleep = asyncio.Event()
        release_sleep = asyncio.Event()
        release_native = threading.Event()
        exception_contexts = []
        previous_handler = loop.get_exception_handler()
        loop.set_exception_handler(lambda _loop, context: exception_contexts.append(context))

        async def blocked_sleep(_delay):
            entered_sleep.set()
            await release_sleep.wait()

        def late_failure():
            release_native.wait(1)
            raise RuntimeError("late shutdown failure must not leak")

        try:
            with patch.object(server.asyncio, "sleep", blocked_sleep):
                task = asyncio.create_task(server._run_sync_shutdown(late_failure, 1.0))
                await entered_sleep.wait()
                task.cancel()
                with self.assertRaises(asyncio.CancelledError):
                    await task
            release_sleep.set()
            release_native.set()
            await asyncio.sleep(0.05)
            self.assertEqual(exception_contexts, [], "late shutdown exception must be consumed")
        finally:
            release_sleep.set()
            release_native.set()
            loop.set_exception_handler(previous_handler)


class ExecutorShutdownBudgetTests(unittest.TestCase):
    def test_shutdown_all_shares_one_deadline_across_pools(self):
        class SlowPool:
            def __init__(self):
                self.calls = []

            def shutdown(self, wait=True, *, cancel_futures=False, join_timeout_s=0.0):
                self.calls.append(join_timeout_s)
                time.sleep(max(0.0, join_timeout_s))
                return {"max_workers": 1, "abandoned_workers": 0}

        saved = dict(executors._pools)
        pools = {name: SlowPool() for name in executors._ALL_POOLS}
        executors._pools.clear()
        executors._pools.update(pools)
        try:
            started = time.monotonic()
            executors.shutdown_all(join_timeout_s=0.05)
            elapsed = time.monotonic() - started
        finally:
            executors._pools.clear()
            executors._pools.update(saved)
        self.assertLess(elapsed, 0.15, "five pools must share one shutdown deadline")
        for pool in pools.values():
            self.assertEqual(len(pool.calls), 1)
