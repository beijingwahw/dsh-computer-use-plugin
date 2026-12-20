"""ΝΩ-27 优雅关停 drain 语义单测（离线：零 uvicorn/零网络）。

``POST /v1/shutdown`` 收到即：
  1. 置 draining 标志 —— drain_should_reject 对新请求（自身除外）判决拒绝；
  2. 后台排空：等在飞（drain_enter/leave 计数）完成，上限 3s，到点强制；
  3. 触发退出钩子 hook(force) —— 钩子缺席（测试形态）⇒ 仅排空不退出。

Windows 上 SIGTERM 即硬杀，Node 端 3s 优雅窗形同虚设 —— 本端点是其躯体。

ΠΑΝ-93 追加：执行器池的关停纪律（deadline + abandon —— 卡 adb 15s 的
worker 不拖住进程退出）与背压纪律（队列上界 ⇒ busy 信封 + 深度指标）。
"""
import asyncio
import sys
import threading
import time
import unittest
from pathlib import Path

_SVC_ROOT = str(Path(__file__).resolve().parents[1])
if _SVC_ROOT not in sys.path:
    sys.path.insert(0, _SVC_ROOT)

from dsh_physical import executors, routes  # noqa: E402
from dsh_physical.config import ExecutorConfig  # noqa: E402
from dsh_physical.errors import ErrorKind, PhysicalError  # noqa: E402


class ShutdownDrainTests(unittest.TestCase):
    """drain 语义：标志/判决/计数/排空/端点幂等。"""

    def setUp(self) -> None:
        routes.reset_shutdown_state()

    def tearDown(self) -> None:
        routes.reset_shutdown_state()

    def test_default_drain_cap_is_3s(self):
        self.assertEqual(routes.SHUTDOWN_DRAIN_MAX_WAIT_S, 3.0, "排空上限 = 3s（与 Node 端优雅窗对齐）")

    def test_not_draining_rejects_nothing(self):
        self.assertFalse(routes.is_draining())
        for path in ("/v1/click_mouse", "/v1/health", "/v1/shutdown"):
            self.assertFalse(routes.drain_should_reject(path), f"未 draining：{path} 一律放行")

    def test_draining_rejects_all_but_shutdown(self):
        routes._drain_state["draining"] = True
        for path in ("/v1/click_mouse", "/v1/health", "/v1/get_ui_tree", "/v1/shm/x"):
            self.assertTrue(routes.drain_should_reject(path), f"draining：{path} 拒绝（503 信封）")
        # /v1/shutdown 自身放行（幂等）—— 含尾斜杠方言
        self.assertFalse(routes.drain_should_reject("/v1/shutdown"))
        self.assertFalse(routes.drain_should_reject("/v1/shutdown/"))

    def test_in_flight_counting(self):
        self.assertEqual(routes._drain_state["in_flight"], 0)
        routes.drain_enter()
        routes.drain_enter()
        self.assertEqual(routes._drain_state["in_flight"], 2)
        routes.drain_leave()
        self.assertEqual(routes._drain_state["in_flight"], 1)
        routes.drain_leave()
        self.assertEqual(routes._drain_state["in_flight"], 0)
        routes.drain_leave()  # 过量 leave 不出负（防御）
        self.assertEqual(routes._drain_state["in_flight"], 0)

    def test_drain_and_exit_no_in_flight_hook_graceful(self):
        calls: list[bool] = []

        async def scenario() -> None:
            routes.register_shutdown_hook(lambda force: calls.append(force))
            forced, drained = await routes.drain_and_exit(max_wait_s=0.1)
            self.assertFalse(forced, "无在飞 ⇒ 非强制")
            self.assertTrue(drained, "排空完成")
            self.assertEqual(calls, [False], "钩子以 force=False 调用（优雅 should_exit）")

        asyncio.run(scenario())

    def test_drain_and_exit_waits_for_in_flight(self):
        calls: list[bool] = []

        async def scenario() -> None:
            routes.register_shutdown_hook(lambda force: calls.append(force))
            routes.drain_enter()
            task = asyncio.get_running_loop().create_task(routes.drain_and_exit(max_wait_s=1.0))
            await asyncio.sleep(0.05)
            self.assertEqual(calls, [], "在飞未归零 ⇒ 钩子未触发（排空中）")
            self.assertFalse(task.done())
            routes.drain_leave()  # 在飞完成
            forced, drained = await task
            self.assertFalse(forced)
            self.assertTrue(drained)
            self.assertEqual(calls, [False])

        asyncio.run(scenario())

    def test_drain_and_exit_forces_after_cap(self):
        calls: list[bool] = []

        async def scenario() -> None:
            routes.register_shutdown_hook(lambda force: calls.append(force))
            routes.drain_enter()  # 卡死的在飞：永不归零
            started = time.monotonic()
            forced, drained = await routes.drain_and_exit(max_wait_s=0.2)
            elapsed = time.monotonic() - started
            self.assertTrue(forced, "到点仍在飞 ⇒ 强制")
            self.assertFalse(drained)
            self.assertGreaterEqual(elapsed, 0.15, "确曾等待（上限内）")
            self.assertLess(elapsed, 2.0, "不超过（太多于）排空上限")
            self.assertEqual(calls, [True], "钩子以 force=True 调用（force_exit）")

        asyncio.run(scenario())

    def test_drain_and_exit_hook_throw_swallowed(self):
        # 钩子契约是同步 hook(force)（server.py 注入的翻转器即同步）——
        # 同步抛错必须被吞（关停路径不得被钩子拖死）
        def bad_hook(force: bool) -> None:
            raise RuntimeError("hook exploded")

        async def scenario() -> None:
            routes.register_shutdown_hook(bad_hook)
            forced, _ = await routes.drain_and_exit(max_wait_s=0.05)  # 不得抛

        asyncio.run(scenario())  # 未抛即过

    def test_shutdown_endpoint_first_call_drains_and_schedules(self):
        async def scenario() -> None:
            self.assertFalse(routes.is_draining())
            resp = await routes.shutdown()  # safe_call 包装 ⇒ 完整成功信封
            self.assertEqual(resp["status"], "success")
            self.assertTrue(resp["data"]["draining"])
            self.assertFalse(resp["data"]["already_draining"])
            self.assertTrue(routes.is_draining(), "收到即置 draining（新请求将被拒）")
            # 幂等：二次调用成功信封 + already_draining（draining 期本端点放行）
            resp2 = await routes.shutdown()
            self.assertEqual(resp2["status"], "success")
            self.assertTrue(resp2["data"]["already_draining"])
            # 后台排空任务已排程（无在飞 ⇒ 快速完成，不挂测试进程）
            await asyncio.sleep(0.1)

        asyncio.run(scenario())

    def test_shutdown_endpoint_rejects_via_drain_verdict_immediately(self):
        # 端点置位后，同进程其他端点的中间件判决立即可见（顺序保证）
        async def scenario() -> None:
            await routes.shutdown()
            self.assertTrue(routes.drain_should_reject("/v1/click_mouse"))
            self.assertFalse(routes.drain_should_reject("/v1/shutdown"))

        asyncio.run(scenario())


class ExecutorPoolDisciplineTests(unittest.TestCase):
    """ΠΑΝ-93：队列上界 busy 拒绝 + 深度指标 + deadline/abandon 关停纪律。"""

    def setUp(self):
        executors.shutdown_all()
        executors.configure(ExecutorConfig(
            input_workers=1, screen_workers=1, device_workers=1, tree_workers=1,
            uia_workers=1, input_queue=2, screen_queue=2, device_queue=2,
            tree_queue=2, uia_queue=1,
        ))

    def tearDown(self):
        # 还原缺省配置并清池：小容量/小队列不泄漏给后续测试（隔离铁律）
        for f in getattr(self, "_cleanup_futures", []):
            f.cancel()
        executors.shutdown_all()
        executors.configure(ExecutorConfig())
        executors.shutdown_all()

    def _wait_in_flight(self, pool, target=1, budget=2.0) -> None:
        dl = time.monotonic() + budget
        while pool.in_flight < target and time.monotonic() < dl:
            time.sleep(0.01)

    def test_a11y_alias_shares_uia_pool_and_keeps_five_pool_face(self):
        """Quartz/AT-SPI 与 Windows UIA 共用一个隔离 worker，不新增诊断池键。"""
        self.assertEqual(executors.A11Y_POOL, executors.UIA_POOL)
        self.assertEqual(executors.A11Y_READ_TIMEOUT_S, executors.UIA_READ_TIMEOUT_S)
        self.assertIs(executors.get(executors.A11Y_POOL), executors.get(executors.UIA_POOL))
        started = executors.startup()
        self.assertEqual(set(started), {
            executors.INPUT_POOL, executors.SCREEN_POOL, executors.DEVICE_POOL,
            executors.TREE_POOL, executors.UIA_POOL,
        })
        self.assertNotIn("a11y", executors.describe()["sizes"])

    def test_queue_full_rejects_as_busy_envelope(self):
        """队满 ⇒ PhysicalError(BUSY)（safe_call ⇒ 200 + 结构化 busy 信封）。"""
        pool = executors.get(executors.INPUT_POOL)  # 1 worker / queue 2
        self._cleanup_futures = [pool.submit(time.sleep, 0.8)]
        self._wait_in_flight(pool)
        # 恰好两条排队项填满队列（首条已被 worker 取走在飞）
        self._cleanup_futures += [pool.submit(time.sleep, 0.8) for _ in range(2)]

        async def probe():
            await executors.run_in(executors.INPUT_POOL, time.sleep, 0.01)

        with self.assertRaises(PhysicalError) as ctx:
            asyncio.run(probe())
        self.assertIs(ctx.exception.kind, ErrorKind.BUSY)
        self.assertIn("queue full", ctx.exception.detail)

    def test_slow_uia_worker_is_isolated_from_tree_and_recovers(self):
        """慢 UIA 占满独立 worker 时：第二次 UIA 读立即 BUSY，OCR/tree 仍完成；释放后恢复。"""
        uia_pool = executors.get(executors.UIA_POOL)
        tree_pool = executors.get(executors.TREE_POOL)
        entered, release = threading.Event(), threading.Event()

        def blocked_uia_read():
            entered.set()
            if not release.wait(2):
                raise RuntimeError("test barrier timed out")
            return "uia-ok"

        stuck = uia_pool.submit(blocked_uia_read)
        self._cleanup_futures = [stuck]
        try:
            self.assertTrue(entered.wait(1), "UIA worker must enter the blocked read")
            started = time.monotonic()
            with self.assertRaises(PhysicalError) as ctx:
                uia_pool.submit_if_idle(lambda: "never-run")
            self.assertIs(ctx.exception.kind, ErrorKind.BUSY)
            self.assertLess(time.monotonic() - started, 0.25, "busy UIA read must fail fast")

            async def tree_probe():
                t0 = time.monotonic()
                value = await executors.run_in(executors.TREE_POOL, lambda: "tree-ok")
                return value, time.monotonic() - t0

            value, elapsed = asyncio.run(tree_probe())
            self.assertEqual(value, "tree-ok")
            self.assertLess(elapsed, 0.25, "slow UIA must not starve OCR/VLM tree workers")
        finally:
            release.set()
        self.assertEqual(stuck.result(timeout=1), "uia-ok")
        recovered = uia_pool.submit_if_idle(lambda: "recovered")
        self.assertEqual(recovered.result(timeout=1), "recovered")
        self.assertEqual(uia_pool.queue_depth, 0)
        self.assertGreaterEqual(uia_pool.rejected_total, 1)

    def test_bounded_uia_read_times_out_without_starving_tree_and_recovers(self):
        """慢 UIA 请求按硬预算返回 TimeoutError；OCR/tree 仍完成，释放后 UIA 池恢复。"""
        uia_pool = executors.get(executors.UIA_POOL)
        entered, release, finished = threading.Event(), threading.Event(), threading.Event()

        def blocked_uia_read():
            entered.set()
            try:
                if not release.wait(2):
                    raise RuntimeError("test barrier timed out")
                return "uia-ok"
            finally:
                finished.set()

        async def probe():
            started = time.monotonic()
            with self.assertRaises(asyncio.TimeoutError):
                await executors.run_in_if_idle_bounded(
                    executors.UIA_POOL, blocked_uia_read, timeout_s=0.03,
                )
            elapsed = time.monotonic() - started
            tree_value = await executors.run_in(executors.TREE_POOL, lambda: "tree-ok")
            return elapsed, tree_value

        try:
            elapsed, tree_value = asyncio.run(probe())
            self.assertLess(elapsed, 0.25, "bounded UIA read must honor its hard timeout")
            self.assertEqual(tree_value, "tree-ok", "slow UIA must not starve OCR/VLM tree workers")
        finally:
            release.set()
        self.assertTrue(finished.wait(1))

        async def recovered_probe():
            return await executors.run_in_if_idle_bounded(
                executors.UIA_POOL, lambda: "recovered", timeout_s=0.5,
            )

        self.assertEqual(asyncio.run(recovered_probe()), "recovered")
        self.assertEqual(uia_pool.queue_depth, 0)

    def test_bounded_uia_read_cancellation_consumes_late_exception(self):
        """取消只读 UIA 请求后立即返回；迟到异常被消费且不泄露到事件循环。"""
        uia_pool = executors.get(executors.UIA_POOL)
        entered, release, finished = threading.Event(), threading.Event(), threading.Event()

        def blocked_uia_read():
            entered.set()
            try:
                if not release.wait(2):
                    raise RuntimeError("test barrier timed out")
                raise RuntimeError("SENTINEL-SECRET late UIA failure")
            finally:
                finished.set()

        async def scenario():
            loop = asyncio.get_running_loop()
            contexts = []
            previous_handler = loop.get_exception_handler()
            loop.set_exception_handler(lambda _loop, context: contexts.append(context))
            operation = asyncio.create_task(executors.run_in_if_idle_bounded(
                executors.UIA_POOL, blocked_uia_read, timeout_s=1.0,
            ))
            try:
                self.assertTrue(await asyncio.to_thread(entered.wait, 1))
                operation.cancel("caller cancelled bounded UIA read")
                with self.assertRaises(asyncio.CancelledError):
                    await operation
                release.set()
                self.assertTrue(await asyncio.to_thread(finished.wait, 1))
                await asyncio.sleep(0)
                await asyncio.sleep(0)
                self.assertEqual(contexts, [])
                self.assertNotIn("SENTINEL-SECRET", repr(contexts))
            finally:
                release.set()
                loop.set_exception_handler(previous_handler)
                await asyncio.gather(operation, return_exceptions=True)

        try:
            asyncio.run(scenario())
        finally:
            release.set()
        self.assertTrue(finished.wait(1))

    def test_bounded_tree_read_cancels_queued_work_on_timeout(self):
        """有界排队读超时后，尚未启动的任务必须被取消且绝不补跑。"""
        pool = executors.get(executors.TREE_POOL)
        entered, release = threading.Event(), threading.Event()
        calls = []

        def blocked_read():
            entered.set()
            if not release.wait(2):
                raise RuntimeError("test barrier timed out")
            return "blocked-ok"

        stuck = pool.submit(blocked_read)
        self._cleanup_futures = [stuck]
        self.assertTrue(entered.wait(1))

        async def probe():
            with self.assertRaises(asyncio.TimeoutError):
                await executors.run_in_bounded(
                    executors.TREE_POOL, lambda: calls.append("must-not-run"), timeout_s=0.03,
                )

        try:
            asyncio.run(probe())
        finally:
            release.set()
        self.assertEqual(stuck.result(timeout=1), "blocked-ok")
        self.assertEqual(calls, [])
        self.assertEqual(asyncio.run(executors.run_in_bounded(
            executors.TREE_POOL, lambda: "recovered", timeout_s=0.5,
        )), "recovered")

    def test_bounded_tree_read_running_timeout_consumes_late_exception(self):
        """运行中的只读推理超时后立即返回；迟到秘密异常被消费，池可恢复。"""
        entered, release, finished = threading.Event(), threading.Event(), threading.Event()

        def blocked_read():
            entered.set()
            try:
                if not release.wait(2):
                    raise RuntimeError("test barrier timed out")
                raise RuntimeError("SENTINEL-SECRET late OCR failure")
            finally:
                finished.set()

        async def scenario():
            loop = asyncio.get_running_loop()
            contexts = []
            previous = loop.get_exception_handler()
            loop.set_exception_handler(lambda _loop, context: contexts.append(context))
            try:
                started = time.monotonic()
                with self.assertRaises(asyncio.TimeoutError):
                    await executors.run_in_bounded(
                        executors.TREE_POOL, blocked_read, timeout_s=0.03,
                    )
                self.assertLess(time.monotonic() - started, 0.25)
                release.set()
                self.assertTrue(await asyncio.to_thread(finished.wait, 1))
                await asyncio.sleep(0)
                await asyncio.sleep(0)
                self.assertEqual(contexts, [])
                self.assertNotIn("SENTINEL-SECRET", repr(contexts))
                self.assertEqual(await executors.run_in_bounded(
                    executors.TREE_POOL, lambda: "recovered", timeout_s=0.5,
                ), "recovered")
            finally:
                release.set()
                loop.set_exception_handler(previous)

        asyncio.run(scenario())

    def test_bounded_tree_read_queue_full_is_busy(self):
        """有界助手保留池队列上界；队满仍以 PhysicalError(BUSY) 拒绝。"""
        pool = executors.get(executors.TREE_POOL)
        entered, release = threading.Event(), threading.Event()

        def blocked_read():
            entered.set()
            if not release.wait(2):
                raise RuntimeError("test barrier timed out")

        stuck = pool.submit(blocked_read)
        self._cleanup_futures = [stuck]
        self.assertTrue(entered.wait(1))
        self._cleanup_futures += [pool.submit(lambda: None), pool.submit(lambda: None)]

        async def probe():
            await executors.run_in_bounded(
                executors.TREE_POOL, lambda: "never-run", timeout_s=0.5,
            )

        try:
            with self.assertRaises(PhysicalError) as ctx:
                asyncio.run(probe())
            self.assertIs(ctx.exception.kind, ErrorKind.BUSY)
        finally:
            release.set()

    def test_bounded_tree_read_abandon_callbacks_follow_real_settlement(self):
        """超时即通知放弃，迟到回调只在原生只读任务真正结束后触发。"""
        entered, release, finished = threading.Event(), threading.Event(), threading.Event()
        events = []

        def blocked_read():
            entered.set()
            try:
                if not release.wait(2):
                    raise RuntimeError("test barrier timed out")
            finally:
                finished.set()

        async def scenario():
            with self.assertRaises(asyncio.TimeoutError):
                await executors.run_in_bounded(
                    executors.TREE_POOL, blocked_read, timeout_s=0.03,
                    on_abandon=lambda: events.append("abandoned"),
                    on_settled=lambda: events.append("settled"),
                )
            self.assertEqual(events, ["abandoned"])
            release.set()
            self.assertTrue(await asyncio.to_thread(finished.wait, 1))
            for _ in range(3):
                await asyncio.sleep(0)
            self.assertEqual(events, ["abandoned", "settled"])

        try:
            asyncio.run(scenario())
        finally:
            release.set()

    def test_bounded_tree_read_late_result_callback_receives_value(self):
        """放弃后的迟到结果回调只结算一次，且发生在 settled 之前。"""
        entered, release, finished = threading.Event(), threading.Event(), threading.Event()
        events = []

        def blocked_read():
            entered.set()
            try:
                if not release.wait(2):
                    raise RuntimeError("test barrier timed out")
                return "late-value"
            finally:
                finished.set()

        async def scenario():
            with self.assertRaises(asyncio.TimeoutError):
                await executors.run_in_bounded(
                    executors.TREE_POOL, blocked_read, timeout_s=0.03,
                    on_abandon=lambda: events.append("abandoned"),
                    on_late_result=lambda value: events.append(("late", value)),
                    on_settled=lambda: events.append("settled"),
                )
            self.assertEqual(events, ["abandoned"])
            release.set()
            self.assertTrue(await asyncio.to_thread(finished.wait, 1))
            for _ in range(3):
                await asyncio.sleep(0)
            self.assertEqual(events, ["abandoned", ("late", "late-value"), "settled"])

        try:
            asyncio.run(scenario())
        finally:
            release.set()

    def test_depth_metrics_visible_in_describe(self):
        """背压可观测：queue_depth/queue_limit/in_flight/rejected_total 在场。"""
        pool = executors.get(executors.DEVICE_POOL)
        self._cleanup_futures = [pool.submit(time.sleep, 0.6)]
        self._wait_in_flight(pool)
        self._cleanup_futures.append(pool.submit(time.sleep, 0.6))
        face = executors.describe()["pools"]["device"]
        self.assertEqual(face["queue_limit"], 2)
        self.assertEqual(face["max_workers"], 1)
        self.assertGreaterEqual(face["queue_depth"], 1)
        self.assertGreaterEqual(face["in_flight"], 1)
        self.assertIn("rejected_total", face)

    def test_shutdown_deadline_abandons_stuck_worker(self):
        """卡 3s 的 worker：关停在期限内返回、放弃汇合并如实申报。"""
        pool = executors.get(executors.SCREEN_POOL)
        stuck = pool.submit(time.sleep, 3.0)  # 模拟卡在 adb/长编码的 worker
        self._cleanup_futures = [stuck]
        self._wait_in_flight(pool)
        t0 = time.monotonic()
        shut = executors.shutdown_all(join_timeout_s=0.05)
        elapsed = time.monotonic() - t0
        self.assertLess(elapsed, 1.0, "关停有界（deadline 语义，不被卡死 worker 拖住）")
        self.assertGreaterEqual(shut["screen"]["abandoned_workers"], 1,
                                "放弃汇合的 worker 如实申报（诚实 abandon）")
        rebuilt = executors.get(executors.SCREEN_POOL)
        self.assertIsNot(rebuilt, pool, "关停后 get() 按需重建（迟到请求降级）")

    def test_workers_are_daemon_interpreter_exit_not_joined(self):
        """worker 是 daemon 且不经 concurrent.futures 退出注册表 —— 解释器
        退出不汇合（卡 adb 15s 的 worker 不拖住进程下线的结构保证）。"""
        pool = executors.get(executors.TREE_POOL)
        self.assertTrue(all(w.daemon for w in pool._workers))
        import concurrent.futures.thread as cft

        registered = [t for t, _q in getattr(cft, "_threads_queues", {}).items()
                      if t in pool._workers]
        self.assertEqual(registered, [], "不在 concurrent.futures 全局 join 注册表")

    def test_queued_futures_cancelled_on_shutdown(self):
        """cancel_futures：排队未启动的任务直接取消（await 侧 CancelledError）。"""
        pool = executors.get(executors.INPUT_POOL)
        self._cleanup_futures = [pool.submit(time.sleep, 0.05)]
        self._wait_in_flight(pool)
        queued = pool.submit(lambda: "never-run")
        executors.shutdown_all(join_timeout_s=0.0)
        self.assertTrue(queued.cancelled() or queued.done(),
                        "排队任务被取消/未执行（关停语义，不是丢帧）")


if __name__ == "__main__":
    unittest.main()
