"""FastAPI app 工厂 + 中间件 + UDS 监听。

启动流程：
  1. ``load_config_from_env()`` 加载配置（加载层 throw 合法）
  2. ``ensure_key()`` 生成或加载 HMAC 密钥（加载层 throw 合法）
  3. 注入控制器到 routes
  4. ``init_uds_file()`` 初始化 UDS 文件（加载层 throw 合法）
  5. ``create_app()`` 创建 FastAPI 实例，挂载中间件
  6. ``uvicorn.run()`` 启动（uds 或 tcp）

中间件栈（执行顺序从外到内 —— Starlette 语义：**后注册者在最外层**）：
  1. ``unhandled_exception_middleware``：兜底（最后注册 = 最外层，
     连 auth/logging 自身的异常也能转 200+failure —— J 纪元修正：
     旧注册序把它放在最内层，中间件自己的异常会漏成真 500）
  2. ``request_logging_middleware``：请求/响应日志（telemetry 喂料）。
     ΠΑΝ-26: 从最内层挪到 unhandled 之内第二层 —— 旧执行序
     （unhandled → drain → auth → logging）使 auth 的 401 与 drain 的
     503 不经过 logging ⇒ 暴力探测/nonce 重放拒绝在 JSON-lines 日志
     零痕迹（C2-5 M-2）。新序下**每个**到达请求（含 401/503 拒绝）都
     落一行请求日志 —— 审计留痕。
  3. ``auth_middleware``：三层纵深认证（UDS+PID+Cap Token）
  4. 路由（含 safe_call 的业务信封）
"""
from __future__ import annotations

import asyncio
import concurrent.futures
import hmac
import json
import os
import re
import sys
import threading
import time
import traceback
from contextlib import asynccontextmanager
from typing import AsyncIterator, Callable

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse

from . import audio as audio_module, rawinput as rawinput_module, routes, shm as shm_module
from .auth import (
    ALL_CAPS, ENDPOINT_CAPABILITY, attest_pid, attest_pid_supported,
    attestation_mode, check_and_consume_nonce, chmod_uds_file, dispatch_fence_required,
    ensure_key,
    init_uds_file, parse_token,
)
from .config import AppConfig, load_config_from_env
from .errors import ErrorKind, failure, success, unhandled_exception_middleware
from . import executors as executors_module  # ΑΩ-R25 专属执行器生命周期
from .hid import HidController, load_hid_config_from_env
from .input import InputController
from .screen import ScreenCapture
from .ui_tree import UIFunnel
from .uvc import UvcController, load_uvc_config_from_env
from .window import WindowManager
from .android import AndroidController


# ─── 全局单例（被 create_app / shutdown 共享）───

_app_state: dict = {}
_shutdown_threads: set[threading.Thread] = set()
_shutdown_threads_lock = threading.Lock()
_shutdown_tasks: set[asyncio.Task] = set()

# ─── ΝΩ-36：JSON-lines 结构化日志（手写 ~25 行，零三方依赖）───
# 字段名对齐 OTel 语义约定的短名形态（http.method/http.route/http.status ≡
# http.request.method / http.route / http.response.status_code 族）—— 采集端
# 无需 OTel SDK 即可按约定消费。输出面 = stderr 单行（与启动期 print 同一
# 通道，uvicorn 的 stderr 捕获面不变）。

_SERVICE_NAME = "dsh-physical"


def request_log_record(
    method: str, route: str, status: int, duration_ms: int, request_id: str,
) -> dict:
    """ΝΩ-36：HTTP 请求日志的字段组（纯函数 —— 单测锚点）。

    ``request.id`` = X-Request-Id 回显（token 认证下为强制头；缺头/免认证
    面诚实空串）。``ts`` = RFC3339 UTC 毫秒。
    """
    now = time.time()
    return {
        "ts": f"{time.strftime('%Y-%m-%dT%H:%M:%S', time.gmtime(now))}"
              f".{int(now * 1000) % 1000:03d}Z",
        "service": _SERVICE_NAME,
        "http.method": method,
        "http.route": route,
        "http.status": int(status),
        "duration_ms": int(duration_ms),
        "request.id": request_id,
    }


def log_json(record: dict) -> None:
    """ΝΩ-36：单行 JSON 写 stderr。防御式绝不抛（日志失败不得击穿请求）。"""
    try:
        sys.stderr.write(json.dumps(record, separators=(",", ":"), default=str) + "\n")
        sys.stderr.flush()
    except Exception:  # noqa: BLE001 —— 日志面铁律：绝不抛
        pass


def _consume_shutdown_future(future: asyncio.Future) -> None:
    if future.cancelled():
        return
    try:
        future.exception()
    except BaseException:
        pass


def _consume_shutdown_task(task: asyncio.Task) -> None:
    _shutdown_tasks.discard(task)
    if task.cancelled():
        return
    try:
        task.exception()
    except BaseException:
        pass


async def _run_sync_shutdown(func: Callable[[], object], timeout_s: float) -> bool:
    """Run blocking cleanup in a daemon thread without extending shutdown."""
    loop = asyncio.get_running_loop()
    completed: concurrent.futures.Future = concurrent.futures.Future()

    def run() -> None:
        try:
            completed.set_result(func())
        except BaseException as exc:
            completed.set_exception(exc)
        finally:
            with _shutdown_threads_lock:
                _shutdown_threads.discard(threading.current_thread())

    thread = threading.Thread(target=run, name="dsh-shutdown-cleanup", daemon=True)
    with _shutdown_threads_lock:
        _shutdown_threads.add(thread)
    try:
        thread.start()
    except BaseException:
        with _shutdown_threads_lock:
            _shutdown_threads.discard(thread)
        return False
    pending = asyncio.wrap_future(completed, loop=loop)
    try:
        await asyncio.sleep(0)
        done, _pending = await asyncio.wait({pending}, timeout=max(0.0, timeout_s))
    except asyncio.CancelledError:
        pending.add_done_callback(_consume_shutdown_future)
        raise
    if pending in done:
        try:
            pending.result()
        except BaseException:
            pass
        return True
    pending.add_done_callback(_consume_shutdown_future)
    return False


async def _wait_shutdown_tasks(tasks: list[asyncio.Task], deadline: float) -> None:
    for task in tasks:
        _shutdown_tasks.add(task)
        task.add_done_callback(_consume_shutdown_task)
    if not tasks:
        return
    try:
        _done, pending = await asyncio.wait(
            set(tasks), timeout=max(0.0, deadline - time.monotonic()),
        )
    except asyncio.CancelledError:
        for task in tasks:
            if not task.done():
                task.cancel()
        raise
    for task in pending:
        task.cancel()


def create_app(config: AppConfig | None = None) -> FastAPI:
    """FastAPI app 工厂。

    加载层方法：失败 ``raise`` —— 拒绝带病上线（异常诚实第一条）。
    """
    if config is None:
        config = load_config_from_env()

    # 加载 HMAC 密钥（启动期一次性）
    key = ensure_key(config.auth.key_path)

    # 初始化控制器
    input_ctrl = InputController(config.actions)
    # W4-5 移动 Surface：android 控制器（adb/scrcpy 子进程全经可注入 runner）
    # 先造 —— ScreenCapture 的 android 帧源由它提供（同一实例 ⇒ /v1/devices
    # 的清单与截图的帧源出自同一控制器，serial 语义一致）。
    android_ctrl = AndroidController(config.android)
    screen_ctrl = ScreenCapture(config.screenshot, surface_source=android_ctrl.grab_frame)
    funnel_ctrl = UIFunnel(config.funnel)
    window_ctrl = WindowManager(
        config.window, input_read_timeout_s=config.actions.input_read_timeout_s,
    )

    # W5-1（W4-6 落盘）：L2 零 API 设备面控制器 —— UVC 采集卡（眼睛）+
    # HID 棒（手）。构造零硬件副作用（帧源懒解析 / 串口懒打开），env 配置
    # 装载走加载层方言（非法值 raise 拒绝带病上线；硬件/依赖缺席不影响启动
    # —— 缺席事实由端点调用时诚实信封化，mock 源可经 env 显式选择）。
    uvc_ctrl = UvcController(load_uvc_config_from_env())
    hid_ctrl = HidController(load_hid_config_from_env())

    # 注入到 routes 模块
    routes.set_controllers(
        input_ctrl, screen_ctrl, funnel_ctrl, window_ctrl, config,
        android_ctrl, uvc=uvc_ctrl, hid=hid_ctrl,
    )
    # Every service instance gets a fresh epoch. A client holding an epoch from
    # a previous process is rejected at the physical boundary after restart.
    routes.set_dispatch_fence_epoch()

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        # 启动：UDS 文件初始化
        if config.server.transport == "uds":
            init_uds_file(config.server.uds_path)
            # Layer 1 收口：uvicorn 在 lifespan startup 之后才 bind UDS socket，
            # chmod 必须等文件出现再执行。旧实现（run() 里的 on_event 版本）
            # 双重失效：FastAPI 传入 lifespan= 参数后不再派发 on_event 处理器
            # （chmod 从未执行，socket 权限停留 umask 缺省）；且其固定 sleep(0.1)
            # 早于 bind（对不存在的文件 chmod → ENOENT）。
            async def _chmod_when_bound() -> None:
                for _ in range(200):  # ≤10s
                    if os.path.exists(config.server.uds_path):
                        chmod_uds_file(config.server.uds_path)
                        return
                    await asyncio.sleep(0.05)
                print(
                    f"[warn] UDS {config.server.uds_path} not bound within 10s; "
                    "chmod 0600 skipped (Layer 2+3 still armed)",
                    file=sys.stderr,
                )

            _app_state["chmod_task"] = asyncio.create_task(_chmod_when_bound())
        # ΑΩ-R25 专属执行器隔离：启动期按 config 建五池（input/screen/device/
        # tree/uia，容量论证见 executors.py 头注）。eager 建池使容量错误（env 配置
        # 非法值在 load 层已被拒）在启动日志现形，而非首请求时才暴露。
        pool_sizes = executors_module.startup(config.executors)
        print(
            "[dsh-physical] dedicated executor pools started (ΑΩ-R25): "
            f"{pool_sizes}",
            file=sys.stderr,
        )
        _app_state.update({
            "config": config,
            "key": key,
            "input": input_ctrl,
            "screen": screen_ctrl,
            "funnel": funnel_ctrl,
            "window": window_ctrl,
            "android": android_ctrl,  # W4-5 移动 Surface
            "uvc": uvc_ctrl,          # W5-1（W4-6）：UVC 采集卡面
            "hid": hid_ctrl,          # W5-1（W4-6）：HID 棒面
        })
        try:
            yield
        finally:
            loop = asyncio.get_running_loop()
            shutdown_deadline = loop.time() + max(0.0, config.server.shutdown_timeout_s)
            finalize_reserve = min(0.5, max(0.0, config.server.shutdown_timeout_s * 0.25))
            controller_deadline = shutdown_deadline - finalize_reserve
            task = _app_state.get("chmod_task")
            if task is not None and not task.done():
                task.cancel()

            async def await_cleanup(factory: Callable[[], object]) -> None:
                try:
                    await factory()
                except Exception as error:  # noqa: BLE001 —— 关闭路径不得掩盖其他清理
                    if factory.__name__ == "release_all_holds":
                        print(
                            f"[error] input hold cleanup failed during shutdown: "
                            f"{type(error).__name__}: {error}",
                            file=sys.stderr,
                        )

            def sync_cleanup(func: Callable[[], object]) -> asyncio.Task:
                return asyncio.create_task(_run_sync_shutdown(func, max(0.0, controller_deadline - loop.time())))

            cleanup_tasks = [
                asyncio.create_task(await_cleanup(lambda: input_ctrl.release_all_holds("shutdown"))),
                sync_cleanup(android_ctrl.close),
                asyncio.create_task(await_cleanup(lambda: uvc_ctrl.close())),
                asyncio.create_task(await_cleanup(lambda: hid_ctrl.close())),
                sync_cleanup(lambda: audio_module.get_shared_monitor().stop()),
                sync_cleanup(rawinput_module.shutdown),
                asyncio.create_task(await_cleanup(lambda: screen_ctrl.close())),
            ]
            await _wait_shutdown_tasks(cleanup_tasks, controller_deadline)

            # 控制器清理后必须收口执行器与 shm；保留最终余量，避免控制器超时
            # 把进程退出所需的最低清理一起饿死。executor 内部共享同一 deadline。
            remaining = max(0.0, shutdown_deadline - loop.time())
            executor_budget = remaining * 0.8
            await _run_sync_shutdown(
                lambda: executors_module.shutdown_all(join_timeout_s=executor_budget),
                executor_budget,
            )
            remaining = max(0.0, shutdown_deadline - loop.time())
            await _run_sync_shutdown(shm_module.cleanup_all, remaining)
            _app_state.clear()

    app = FastAPI(
        title="D-5 Physical Execution Microservice",
        version="0.1.0",
        lifespan=lifespan,
        # 关闭 OpenAPI 文档（生产环境减少攻击面）
        openapi_url=None if config.server.allow_external else "/openapi.json",
        docs_url=None if config.server.allow_external else "/docs",
    )

    # ─── 中间件注册（Starlette：后注册者最外层）───
    # 注册序 = auth → drain → logging → unhandled ⇒ 执行序（外→内）=
    # unhandled → logging → drain → auth。
    # ΠΑΝ-26: logging 从最内层挪到 drain 之外 —— 401（auth）/503（drain）
    # 同样落一行 JSON-lines 请求日志（C2-5 M-2：旧序下暴力探测零痕迹）。
    # unhandled 仍居最外层（J 纪元保证不回退：连 logging 自身的异常也兜）。

    @app.exception_handler(RequestValidationError)
    async def request_validation_exception_handler(
        request: Request, exc: RequestValidationError,
    ) -> JSONResponse:
        details = []
        for error in exc.errors():
            location = ".".join(str(part) for part in error.get("loc", ()))
            error_type = str(error.get("type", "request_validation_failed"))
            # 自定义 validator 的 msg 可能嵌入输入值，只使用稳定的错误类型。
            details.append(f"{location}: {error_type}" if location else error_type)
        return JSONResponse(
            status_code=422,
            content=failure(
                ErrorKind.INVALID_ARGS,
                "; ".join(details) or "request validation failed",
                delivery="not_sent",
            ),
        )

    # ─── 中间件：认证（三层纵深）───
    # W6-R-A3 错误码修正：认证失败是传输/安全层判决（非业务层），返回
    # HTTP 401（信封 JSON 结构不变 —— ``{status:'failure', error:{...}}``）。
    # 业务失败仍走 HTTP 200 + failure 信封（errors.py 的既有契约，不动）。
    @app.middleware("http")
    async def auth_middleware(request: Request, call_next):
        # 免认证面 = allow_no_token_endpoints **显式配置**（缺省仅 /v1/health）。
        # ΠΑΝ-26: /docs*、/openapi.json、/favicon.ico 不再硬编码免认证
        # （C2-5 M-1：旧实现在非 allow_external 模式下默认放行完整 OpenAPI
        # schema —— 本机任何进程可免 token 枚举攻击面）。docs 家族现在走
        # 完整三层校验，能力位归 observe（见 _match_capability）。
        path = request.url.path
        physical = dispatch_fence_required(path, request.method)
        received_at = time.monotonic() if physical else None
        if not physical and path in config.auth.allow_no_token_endpoints:
            return await call_next(request)

        # Layer 1: 传输绑定（TCP 只听 127.0.0.1 / UDS 0600，见 config + run()）
        # Layer 3 先行：Capability Token（Layer 2 的比较对象来自令牌 ——
        # 令牌未解析前无从比较；P 纪元修正：M 纪元把 Layer 2 块放在 parse_token
        # 之前 ⇒ UDS+Linux+peercred 路径落地即 UnboundLocalError 崩溃 ——
        # BC-2 虫型（闭包/先读后赋），M-4 源级执法从未运行故未现形）。
        token = request.headers.get("X-Cap-Token", "")
        if not token:
            return JSONResponse(
                status_code=401,
                content=failure(
                    ErrorKind.UNAUTHORIZED,
                    "missing X-Cap-Token header",
                    latency_ms=0,
                ),
            )

        auth_result = parse_token(key, token)
        if not auth_result.ok:
            return JSONResponse(
                status_code=401,
                content=failure(
                    ErrorKind.UNAUTHORIZED,
                    f"token invalid: {auth_result.reason}",
                    latency_ms=0,
                ),
            )

        # Layer 2: PID Attestation —— M 纪元兑现：UDS+Linux 下 peercred 协议把
        # 对端 PID 注入 scope；在场 ⇒ token.pid 必须逐位相等（auth.py 头注承诺的
        # 校验落地）。scope 无 peer_pid（TCP/非 Linux）⇒ 既有 /proc 白名单路径。
        scope_pid = request.scope.get("peer_pid")
        if scope_pid is not None and auth_result.pid != scope_pid:
            return JSONResponse(
                status_code=401,
                content=failure(
                    ErrorKind.UNAUTHORIZED,
                    f"token pid {auth_result.pid} != SO_PEERCRED peer pid {scope_pid}",
                    latency_ms=0,
                ),
            )

        # Nonce 防重放（exp 直接取自 parse_token —— J 纪元修正：旧实现手工
        # 二次 base64 解码 payload，双解析浪费且易漂移）。
        # W6-R-A3 重放修复：token 认证一旦启用，X-Request-Id（单次性 nonce）
        # 即为**强制头** —— 旧实现只在头在场时才校验，缺头请求在 60s TTL 内
        # 可无限重放（防重放层形同虚设）。缺头 = 拒绝（401），无静默豁免。
        nonce = request.headers.get("X-Request-Id", "")
        if not nonce:
            return JSONResponse(
                status_code=401,
                content=failure(
                    ErrorKind.UNAUTHORIZED,
                    "missing X-Request-Id header (single-use nonce required; "
                    "requests are one-shot, replays are rejected)",
                    latency_ms=0,
                ),
            )
        if not check_and_consume_nonce(nonce, auth_result.exp):
            return JSONResponse(
                status_code=401,
                content=failure(
                    ErrorKind.UNAUTHORIZED,
                    "nonce already consumed (replay attack?)",
                    latency_ms=0,
                ),
            )

        # 端点能力校验
        # ΠΑΝ-25: fail-closed —— 旧实现对无映射端点返回 None ⇒ 跳过能力校验
        # 直接放行（C2-5 H-3：shutdown/stats/input_events/devices 等管理面与
        # 一切未知路径整体游离于能力位图外，单能力 token 亦可关停服务）。
        # 现管理端点已入 ENDPOINT_CAPABILITY（shutdown→admin、观测族→observe），
        # 无映射路径默认 403 拒绝（结构化信封）。kind 沿用 unauthorized ——
        # errors.py 的 ErrorKind 闭集归他人文件管，不私加 FORBIDDEN 位。
        capability = _match_capability(path, request.method)
        if capability is None:
            return JSONResponse(
                status_code=403,
                content=failure(
                    ErrorKind.UNAUTHORIZED,
                    f"endpoint {path!r} ({request.method}) has no capability mapping; "
                    "fail-closed default deny (ΠΑΝ-25)",
                    latency_ms=0,
                ),
            )
        if capability not in auth_result.caps:
            return JSONResponse(
                status_code=401,
                content=failure(
                    ErrorKind.UNAUTHORIZED,
                    f"token lacks capability: {capability!r} (has: {list(auth_result.caps)})",
                    latency_ms=0,
                ),
            )

        # Service-level fencing closes the gap between a runtime lease check
        # and the Python input queue. The token is an epoch, not an authority
        # grant. Cap Token and nonce checks above remain mandatory.
        if physical:
            epochs = request.headers.getlist("X-Dispatch-Fence")
            declarations = request.headers.getlist("X-Required-Features")
            budgets = request.headers.getlist("X-Dispatch-Budget-Ms")
            reason = None
            if config.auth.dispatch_fencing or epochs or declarations:
                if (not config.auth.dispatch_fencing or len(epochs) != 1
                        or not re.fullmatch(r"[A-Za-z0-9_-]{1,128}", epochs[0])
                        or not hmac.compare_digest(epochs[0], routes._dispatch_fence_epoch)):
                    reason = "dispatch fencing epoch missing or stale"
                elif declarations:
                    names = ([part.strip(" \t") for part in declarations[0].split(",")]
                             if len(declarations) == 1 and len(declarations[0]) <= 512 else [])
                    features = routes.execution_features(config)
                    if (not names or len(names) != len(set(names))
                            or any(features.get(name) is not True for name in names)):
                        reason = "required execution features missing or invalid"
            if budgets and not reason:
                if len(budgets) != 1 or not re.fullmatch(r"[1-9][0-9]{0,9}", budgets[0]):
                    reason = "invalid dispatch budget"
                else:
                    # Start the service-side countdown at ingress. Never compare
                    # wall clocks or subtract monotonic values across processes.
                    request.scope["dsh.dispatch_deadline"] = received_at + int(budgets[0]) / 1000
            if reason:
                return JSONResponse(
                    status_code=409,
                    content=failure(
                        ErrorKind.INVALID_STATE,
                        f"{reason}; physical input not sent",
                        latency_ms=0,
                        delivery="not_sent",
                    ),
                )

        # PID Attestation（Linux /proc；ΠΑΝ-27: Windows 可得内核信号同门）
        # 旧硬条件 ``sys.platform == "linux"`` 使 Windows 即便显式
        # DSH_PHYSICAL_PID_ATTESTATION=true 也恒跳过（C2-4 M-4：主平台
        # 三层纵深退化为「同用户全信」）。现按平台支持度判决
        # （attest_pid_supported：linux/win32）；attest_pid 内部按平台取真实
        # 信号（存在性/可执行路径/创建时间），信号不可得则诚实降级为
        # 「仅回环+HMAC」（拒绝信封携带 attestation_mode 标注）。
        if (
            config.auth.enable_pid_attestation
            and attest_pid_supported()
            and auth_result.pid
            and not attest_pid(auth_result.pid)
        ):
            return JSONResponse(
                status_code=401,
                content=failure(
                    ErrorKind.UNAUTHORIZED,
                    f"pid {auth_result.pid} failed attestation "
                    f"(mode={attestation_mode()})",
                    latency_ms=0,
                ),
            )

        return await call_next(request)

    # ─── 中间件：drain 拒新（ΝΩ-27 优雅关停）───
    # 注册序在 auth 之后 ⇒ 执行序比 auth 更外（unhandled → logging → drain
    # → auth）：draining 期的新请求在鉴权之前即被 503+failure 信封拒绝
    # （不消耗 nonce、不占在飞）。ΠΑΝ-26: logging 已在 drain 之外 ⇒ 503
    # 同样落请求日志（draining 期扰动可审计）。/v1/shutdown 自身放行
    # （幂等）。在飞计数（enter/leave）供 drain_and_exit 排空等待。
    @app.middleware("http")
    async def drain_middleware(request: Request, call_next):
        if routes.drain_should_reject(request.url.path):
            return JSONResponse(
                status_code=503,
                content=failure(
                    ErrorKind.INTERNAL_ERROR,
                    "service draining for shutdown: new requests rejected; "
                    "in-flight completes within "
                    f"{routes.SHUTDOWN_DRAIN_MAX_WAIT_S:.0f}s",
                    latency_ms=0,
                ),
            )
        routes.drain_enter()
        try:
            return await call_next(request)
        finally:
            routes.drain_leave()

    # ─── 中间件：请求日志（telemetry 喂料；ΠΑΝ-26: drain 之外 —— 401/503
    # 同样留痕）───
    @app.middleware("http")
    async def logging_middleware(request: Request, call_next):
        started = time.perf_counter()
        response = await call_next(request)
        elapsed_ms = int((time.perf_counter() - started) * 1000)
        # ΝΩ-36：print → JSON-lines 结构化日志（ts/service/http.method/
        # http.route/http.status/duration_ms/request.id 回显）。
        # ΠΑΝ-26: auth 的 401 / drain 的 503 也走这里 —— 暴力探测（token
        # 枚举、nonce 重放）对审计可见，事后可查。
        log_json(request_log_record(
            request.method, request.url.path, response.status_code, elapsed_ms,
            request.headers.get("X-Request-Id", ""),
        ))
        return response

    # ─── 中间件：兜底（最后注册 = 最外层；连 auth/logging 的异常也兜住）───
    @app.middleware("http")
    async def _unhandled(request: Request, call_next):
        return await unhandled_exception_middleware(request, call_next)

    # ─── 路由挂载 ──
    app.include_router(routes.router)

    return app


def _match_capability(path: str, method: str) -> str | None:
    """根据请求路径与方法匹配所需 capability。

    ΠΑΝ-25: 返回 ``None`` = 无映射 —— 调用方（auth 中间件）**fail-closed
    默认拒绝**（403 结构化信封），不再跳过校验放行。管理端点映射见
    ``auth.ENDPOINT_CAPABILITY``（shutdown→admin；stats/input_events/
    devices→observe）。
    ΠΑΝ-26: docs 家族（/docs*、/openapi.json、/favicon.ico）不再硬编码
    免认证，归 observe 位 —— 与管理观测面同方言（非 allow_external 模式
    下 FastAPI 默认挂载这些路由）。
    """
    # 精确匹配
    if path in ENDPOINT_CAPABILITY:
        return ENDPOINT_CAPABILITY[path]
    # 模糊匹配（如 /v1/shm/{name}）
    if path.startswith("/v1/shm/") and method == "DELETE":
        return "shm_delete"
    # ΠΑΝ-26: docs 家族（其余未映射路径 ⇒ None ⇒ 中间件 403 fail-closed）
    if path.startswith("/docs") or path in ("/openapi.json", "/favicon.ico"):
        return "observe"
    return None


# ─── UDS 监听启动 ───


def _resolve_tcp_host(config: AppConfig) -> str:
    """TCP 有效 host 解析 + fail-closed 校验（G8 修复）。

    判定对象是**解析后的有效 host**（allow_external ⇒ 0.0.0.0；否则
    DSH_PHYSICAL_TCP_HOST 的值）—— 旧实现只检查 allow_external 开关，
    ``DSH_PHYSICAL_TCP_HOST=0.0.0.0`` 不带 ALLOW_EXTERNAL+ack 也能绑全网卡。
    铁律：非回环地址必须有 allow_external **且** 显式危险 ack，否则拒启。
    """
    host = "0.0.0.0" if config.server.allow_external else config.server.tcp_host
    if host in ("127.0.0.1", "localhost", "::1"):
        return host
    ack = os.environ.get("DSH_PHYSICAL_I_KNOW_THIS_IS_DANGEROUS", "").strip().lower() in {
        "1", "true", "yes", "on",
    }
    if config.server.allow_external and ack:
        print(
            f"[WARN] DSH_PHYSICAL_ALLOW_EXTERNAL=true: binding to {host} (all interfaces)!",
            file=sys.stderr,
        )
        return host
    raise ValueError(
        f"refusing to start on non-loopback host {host!r} without explicit acknowledgement "
        "(fail-closed): use DSH_PHYSICAL_TCP_HOST=127.0.0.1 (or 'localhost' / '::1'), "
        "or set both DSH_PHYSICAL_ALLOW_EXTERNAL=true AND "
        "DSH_PHYSICAL_I_KNOW_THIS_IS_DANGEROUS=true to acknowledge the danger"
    )


def run() -> None:
    """启动入口 —— 由 ``__main__.py`` 调用。

    加载层方法：失败 ``raise`` —— 拒绝带病上线。
    """
    config = load_config_from_env()
    app = create_app(config)

    import uvicorn

    # W6-R-B8（集成校验补）+ ΠΑΝ-27：Layer 2 状态启动期诚实标注 —— TS 端
    # serviceManager 已不再强制 DSH_PHYSICAL_PID_ATTESTATION=false，开关回到
    # 本端按平台决定；实际形态（武装 / 平台性降级）须在服务日志可见，而非
    # 静默缺席。ΠΑΝ-27: Windows 不再一律报降级 —— 内核信号（进程存在性/
    # 可执行路径/创建时间）武装即报 armed；单次信号不可得的诚实降级
    # （loopback+HMAC only）由 auth.attestation_mode 按最近事实申报。
    if config.auth.enable_pid_attestation and attest_pid_supported():
        print(
            f"[dsh-physical] PID attestation: armed (platform={sys.platform}, "
            f"mode={attestation_mode()}); windows = 进程存在性/可执行路径/创建"
            "时间信号（信号不可得时按请求诚实降级为 loopback+HMAC）；linux/UDS "
            "additionally captures SO_PEERCRED peer pid",
            file=sys.stderr,
        )
    else:
        print(
            f"[dsh-physical] PID attestation: degraded (platform={sys.platform}, "
            f"enable_pid_attestation={config.auth.enable_pid_attestation}) — "
            "no real PID signals on this platform; Layer 1 (transport binding) "
            "+ Layer 3 (HMAC Cap Token + nonce) carry authentication "
            "(loopback+HMAC only)",
            file=sys.stderr,
        )

    if config.server.transport == "uds":
        # M 纪元（留白兑现）：UDS + Linux ⇒ SO_PEERCRED 协议子类（peer_pid 入
        # scope；auth 刻度 token.pid 逐位相等）。非 Linux/工厂缺席 ⇒ None 原样。
        from .peercred import make_peercred_protocol
        _peercred_http = make_peercred_protocol()
        if _peercred_http is not None:
            print("[dsh-physical] SO_PEERCRED peer-pid capture armed (UDS).", file=sys.stderr)
        # UDS 模式：uvicorn 原生支持 ``--uds``。
        # socket 文件权限 0600 收口由 create_app 的 lifespan 里
        # ``_chmod_when_bound`` 任务负责（uvicorn bind 后文件才出现；
        # 注意：app 已传 ``lifespan=`` ⇒ FastAPI 不再派发 on_event 处理器，
        # 此处不能再挂 startup 钩子）。
        uv_config = uvicorn.Config(
            app,
            http=_peercred_http,  # type: ignore[arg-type]
            uds=config.server.uds_path,
            log_level="info",
            # 生产环境：单 worker（多 worker 会导致 UDS 抢占）
            workers=1,
        )
    else:
        # TCP 模式：仅绑定回环（铁律：绝不开 0.0.0.0；有效 host 校验见
        # _resolve_tcp_host —— fail-closed，拒启而非静默全网卡监听）
        host = _resolve_tcp_host(config)

        uv_config = uvicorn.Config(
            app,
            host=host,
            port=config.server.tcp_port,
            log_level="info",
            workers=1,
        )

    # ΝΩ-27：程序化装配 Server（uvicorn.run 内部即 Config+Server+run()，
    # workers=1 单进程形态下行为等价）—— /v1/shutdown 的退出钩子需要翻转
    # Server.should_exit（优雅：停收新连接、等存量）或 force_exit（排空上限
    # 已到：立即断）。翻转后 lifespan finally 链（shm 清理/UVC/HID/执行器池
    # 收口）随 uvicorn 关停执行，进程自退 —— 不再依赖平台上并不可靠的
    # SIGTERM（Windows 上即 TerminateProcess 硬杀，3s 优雅窗形同虚设）。
    server = uvicorn.Server(uv_config)

    def _request_exit(force: bool) -> None:
        if force:
            server.force_exit = True
        else:
            server.should_exit = True

    routes.register_shutdown_hook(_request_exit)
    server.run()
