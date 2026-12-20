"""Φ 纪元（Φ-3 运动通路髓鞘化）→ Σ 纪元（Σ 统合纪元）：动作-证据原子编排。

旧拓扑的一次带验证点击 = 三次跨进程往返（before 指纹 → 动作 → 判稳），
before 帧要跨越 HTTP 到 Node 再回来，动作请求才进服务 —— 配对窗口是
两个 RTT（几十 ms），期间任何屏幕变化都会污染"动作前"基线。

新拓扑：脑只发一条 ``/v1/action`` 指令，脊髓在**同一把 io_lock 内**完成
前帧捕获 → 物理动作 → 判稳自旋（Ψ-1 例程）→ 证据帧捕获。三次往返坍缩
为一次；before 帧与动作在同一临界区内背靠背配对 —— **因果纯度**：同服务
的任何其他请求（截图/探针/另一动作）都无法插入两者之间，before 帧可证
为"动作前状态"。

Σ 纪元清偿 Φ 的诚实留白 —— 动词白名单从三个扩到全部五个：
  click / scroll / hotkey（Φ-3，纯 before→after 形状）；
  type_text（Σ-1）：中段证据语义 = 焦点区域指纹（文字上屏在焦点区是巨变，
    全屏 dHash 天生迟钝）—— ``want_region_hash`` 锚在焦点点上即可承载；
  drag_mouse（Σ-2）：中段证据语义 = Y-4 输运三元组，需要**两个** after
    区域指纹（终点区 + 起点区）—— ``want_region_hash2`` 第二区域通道
    （能力版本 0.8.0）一次往返携带完整三元组，旧拓扑动作后的两次独立
    捕获往返（atEnd/atStart）一并吞并：drag 的 5 次往返坍缩为 1 次。
"""
from __future__ import annotations

import asyncio
import json
import math

from pydantic import ValidationError

from .errors import ErrorKind, PhysicalError
from .dispatch_budget import check_dispatch
from .input import InputController, io_lock
from .screen import ScreenCapture, list_displays

#: 可原子化的动词 → (锁内核心方法名, 参数校验器)
_ATOMIC_VERBS: dict[str, str] = {
    "click_mouse": "click_core",
    "scroll_page": "scroll_core",
    "press_hotkey": "press_hotkey_core",
    "type_text": "type_core",
    "drag_mouse": "drag_core",
}


def _settle_region_from_params(verb: str, params: dict) -> dict | None:
    """动词 → 判稳采样域（缺省 None = 全屏轮询，逐位旧行为）。

    click 锚点击点；drag 锚终点（落点后的世界回击在那里发生）；
    其余动词（type/scroll/hotkey）无明确点语义 ⇒ 全屏（诚实不猜焦点）。
    """
    try:
        if verb == "click_mouse" and params.get("x") is not None:
            return settle_region_for_point(float(params["x"]), float(params["y"]))
        if verb == "drag_mouse":
            # drag 的终点是 ``params["end"]`` 的 {x,y} dict（``_verb_args`` 校验
            # 保证 —— 平面 endX/endY 形在域外直接被拒）。旧实现读不存在的
            # endX/endY ⇒ 恒 None ⇒ drag 的区域化判稳是死代码（恒全屏轮询）。
            end = params.get("end") or {}
            if end:
                return settle_region_for_point(float(end["x"]), float(end["y"]))
    except (KeyError, TypeError, ValueError):
        return None
    return None


def settle_region_for_point(x: float, y: float, r: float = 0.25) -> dict:
    """0.9.0（执-1）：动作点 → 判稳采样域（归一化，双侧夹取）。

    纯函数：click/drag 终点的邻域窗 —— settle 轮询只看「我动作的地方」，
    远端动画（广告/时钟）不再拖长收敛；半径缺省 0.25（半屏窗）。
    """
    r = min(max(r, 0.02), 0.5)
    x0 = max(0.0, min(1.0, x - r))
    y0 = max(0.0, min(1.0, y - r))
    x1 = max(0.0, min(1.0, x + r))
    y1 = max(0.0, min(1.0, y + r))
    return {"x": x0, "y": y0, "width": x1 - x0, "height": y1 - y0}


def _verb_args(verb: str, params: dict) -> tuple:
    """动词参数复用公共端点模型，保证归一化、默认值与拒绝规则同源。"""
    if not isinstance(params, dict):
        raise PhysicalError(ErrorKind.INVALID_ARGS, "params must be an object")
    if "expected_click_frame" in params and (verb != "click_mouse" or params["expected_click_frame"] is None):
        raise PhysicalError(ErrorKind.INVALID_ARGS, "invalid click frame binding", delivery="not_sent")
    if "expected_window_id" in params and verb not in {
        "click_mouse", "type_text", "drag_mouse", "press_hotkey",
    }:
        raise PhysicalError(
            ErrorKind.INVALID_ARGS,
            "expected_window_id is only valid for click_mouse, type_text, drag_mouse and press_hotkey",
        )
    if verb not in _ATOMIC_VERBS:
        raise PhysicalError(ErrorKind.INVALID_ARGS, f"verb not atomizable: {verb!r} (allowed: {', '.join(_ATOMIC_VERBS)})")

    from .routes import ClickRequest, DragRequest, HotkeyRequest, ScrollRequest, TypeRequest

    models = {
        "click_mouse": ClickRequest,
        "scroll_page": ScrollRequest,
        "press_hotkey": HotkeyRequest,
        "type_text": TypeRequest,
        "drag_mouse": DragRequest,
    }
    try:
        args = models[verb].model_validate(params).model_dump()
    except ValidationError as error:
        details = "; ".join(
            f"{'.'.join(str(part) for part in item['loc']) or '<root>'}: {item['msg']}"
            for item in error.errors(include_url=False)
        )
        raise PhysicalError(ErrorKind.INVALID_ARGS, f"{verb} params invalid: {details}") from error

    if args["surface"] is not None:
        raise PhysicalError(
            ErrorKind.INVALID_ARGS,
            f"{verb} atomic channel does not route surface={args['surface']!r}; "
            "use the verb endpoint",
            delivery="not_sent",
        )

    if verb == "click_mouse":
        result = (args["x"], args["y"], args["button"], args["click_count"])
    elif verb == "scroll_page":
        result = (args["direction"], args["amount"])
    elif verb == "press_hotkey":
        result = (args["keys"],)
    elif verb == "type_text":
        result = (args["text"], args["clear_first"])
    else:
        result = (args["start"], args["end"])
    if args.get("modifiers"):
        return (*result, args["dry_run"], args["modifiers"])
    if verb == "type_text" and "verify_value" in params:
        return (*result, args["dry_run"], args["verify_value"])
    if "dry_run" in params:
        return (*result, args["dry_run"])
    return result


def _geometry_number(record: dict, field: str, *, positive: bool = False) -> int | float:
    value = record.get(field)
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        raise ValueError(f"{field} must be a finite number")
    number = int(value) if float(value).is_integer() else float(value)
    if positive and number <= 0:
        raise ValueError(f"{field} must be positive")
    return number


def _geometry_rejected(detail: str) -> PhysicalError:
    return PhysicalError(
        ErrorKind.INVALID_STATE,
        f"expected screen geometry rejected before dispatch: {detail}",
        delivery="not_sent",
    )


async def _assert_expected_geometry(screen: ScreenCapture, expected: dict | None) -> None:
    """锁内复核新鲜显示器清单；不可读/不一致一律零物理核心调用。"""
    if expected is None:
        return
    try:
        inventory = await list_displays(screen)
    except Exception as error:  # noqa: BLE001 —— 枚举失败必须 fail-closed
        raise _geometry_rejected(
            f"display inventory unreadable ({type(error).__name__}: {error})"
        ) from error

    try:
        if not isinstance(expected, dict):
            raise ValueError("expected geometry must be an object")
        expected_width = _geometry_number(expected, "width", positive=True)
        expected_height = _geometry_number(expected, "height", positive=True)
        expected_key = expected.get("displayKey")
        if expected_key is not None and not isinstance(expected_key, str):
            raise ValueError("displayKey must be a string")
        if not isinstance(inventory, (list, tuple)) or not inventory:
            raise ValueError("display inventory is empty or malformed")

        displays = []
        for item in inventory:
            if not isinstance(item, dict):
                raise ValueError("display record must be an object")
            name = item.get("name")
            if not isinstance(name, str) or not name:
                raise ValueError("display name is missing")
            primary = item.get("primary", False)
            if not isinstance(primary, bool):
                raise ValueError("display primary marker must be boolean")
            displays.append({
                "name": name,
                "x": _geometry_number(item, "x"),
                "y": _geometry_number(item, "y"),
                "width": _geometry_number(item, "width", positive=True),
                "height": _geometry_number(item, "height", positive=True),
                "primary": primary,
            })

        primaries = [display for display in displays if display["primary"]]
        if len(primaries) > 1:
            raise ValueError("display inventory has multiple primary displays")
        primary = primaries[0] if primaries else displays[0]
        if primary["width"] != expected_width or primary["height"] != expected_height:
            raise ValueError(
                f"primary size {primary['width']}x{primary['height']} does not match "
                f"expected {expected_width}x{expected_height}"
            )
        if expected_key is not None:
            rows = [
                [d["name"], d["x"], d["y"], d["width"], d["height"], d["primary"]]
                for d in displays
            ]
            actual_key = json.dumps(rows, separators=(",", ":"), ensure_ascii=False)
            if actual_key != expected_key:
                raise ValueError("full display inventory fingerprint changed")
    except (KeyError, TypeError, ValueError) as error:
        raise _geometry_rejected(str(error)) from error


async def run_atomic_action(
    screen: ScreenCapture,
    ctrl: InputController,
    verb: str,
    params: dict,
    poll_ms: int = 150,
    max_wait_ms: int = 1200,
    tolerance: int = 1,
    want_region_hash: dict | None = None,
    want_region_hash2: dict | None = None,
    keep_frame: bool = True,
    expected_geometry: dict | None = None,
    expected_effective_keys: list[str] | None = None,
) -> dict:
    """一次往返的动作-证据原子：前帧 → 动作 → 判稳 → 证据帧（同锁配对）。

    返回 ``{verb, receipt, before, after}``：
      ``receipt`` —— 动词的常规回执（与各动词端点的 body 逐字段一致）；
      ``before`` —— 动作前帧指纹 ``{dhash, phash, region_dhash, region_dhash2,
        frame_id}``；
      ``after``  —— Ψ-1 ``wait_stable`` 的完整信封（stable/dhash/phash/
        region_dhash/region_dhash2/frame_id/stable_distance/polls/elapsed_ms）。

    Σ-2：``want_region_hash``（主区域 = 拖拽起点/输入焦点）与
    ``want_region_hash2``（第二区域 = 拖拽终点）同帧携带 —— before/after
    各自同时给出两区域的指纹，Y-4 输运三元组在单次响应内完备。
    """
    args = _verb_args(verb, params)
    if "expected_click_frame" in params and expected_geometry is None:
        raise PhysicalError(ErrorKind.INVALID_ARGS, "click frame requires primary screen geometry", delivery="not_sent")
    core = getattr(ctrl, _ATOMIC_VERBS[verb])

    async with io_lock():
        check_dispatch()
        # D-G181：先复核锁内新鲜几何，再取帧/调用任何物理核心。
        await _assert_expected_geometry(screen, expected_geometry)
        # ① 前帧：纯指纹捕获（不编码不传图）；keep_frame ⇒ 帧环引用锚
        #   （frameDiff 定位与物理规则消费）
        _, before = await screen.capture(
            want_hashes=True,
            want_region_hash=want_region_hash,
            want_region_hash2=want_region_hash2,
            keep_frame=keep_frame,
            meta_only=True,
        )
        # capture 自身可等待；布局若在这段 await 内变化，before 帧已不属于
        # 当前坐标域，必须在物理核心前再次 fail-closed。
        await _assert_expected_geometry(screen, expected_geometry)
        # ② 动作：锁内核心（dry_run/键位白名单/IME 语义与公共门面逐位一致）
        core_options: dict = {}
        if verb == "press_hotkey" and expected_effective_keys is not None:
            core_options["expected_effective_keys"] = expected_effective_keys
        if verb in {"click_mouse", "type_text", "drag_mouse", "press_hotkey"} and params.get("expected_window_id") is not None:
            core_options["expected_window_id"] = params["expected_window_id"]
        if verb == "click_mouse" and "expected_click_frame" in params:
            token = params["expected_click_frame"]
            ordinary = (params.get("button", "left") == "left" and params.get("click_count", 1) == 1
                        and not params.get("modifiers"))
            core_options["check_frame"] = lambda x, y, size: screen.check_click_frame(
                token, x, y, size, ordinary=ordinary,
            )
        if verb == "click_mouse" and params.get("expected_control_token") is not None:
            core_options["expected_control_token"] = params["expected_control_token"]
        # The atomic route owns the post-dispatch settle phase below.  Suppress
        # the direct-endpoint compatibility pause inside the physical core so a
        # fixed sleep is not paid twice before ``wait_stable`` begins.  Restore
        # the prior value even when the physical call fails.
        had_atomic_settle_flag = hasattr(ctrl, "_atomic_settle_owned")
        previous_atomic_settle_flag = getattr(ctrl, "_atomic_settle_owned", False)
        setattr(ctrl, "_atomic_settle_owned", True)
        try:
            check_dispatch()
            receipt = await core(*args, **core_options)
        finally:
            if had_atomic_settle_flag:
                setattr(ctrl, "_atomic_settle_owned", previous_atomic_settle_flag)
            else:
                try:
                    delattr(ctrl, "_atomic_settle_owned")
                except AttributeError:
                    pass
        # ③ 判稳 + 证据帧：Ψ-1 脊髓自旋（稳定帧即证据帧）。
        #    0.9.0（执-1）：click/drag 终点邻域 ⇒ 轮询走裁剪域（远端动画
        #    不再拖长收敛；证据帧仍全屏域 —— screen.wait_stable 内法）。
        settle_region = _settle_region_from_params(verb, params)
        settle_started = asyncio.get_running_loop().time()
        try:
            after = await screen.wait_stable(
                poll_ms=poll_ms, max_wait_ms=max_wait_ms, tolerance=tolerance,
                want_region_hash=want_region_hash, want_region_hash2=want_region_hash2,
                keep_frame=keep_frame,
                settle_region=settle_region,
            )
        except asyncio.TimeoutError:
            # The physical verb has already returned. A post-dispatch evidence timeout
            # must preserve that receipt and degrade verification, never rewrite the
            # completed write as a failed action that invites a duplicate retry.
            after = {
                "stable": False,
                "dhash": None,
                "phash": None,
                "region_dhash": None,
                "region_dhash2": None,
                "frame_id": None,
                "stable_distance": None,
                "polls": 0,
                "elapsed_ms": round((asyncio.get_running_loop().time() - settle_started) * 1000.0, 1),
                "settle_domain": "region" if settle_region is not None else "full",
                "note": "settle-timeout-after-dispatch",
            }

    return {
        "verb": verb,
        "receipt": receipt,
        "before": {
            "dhash": before.get("dhash"),
            "phash": before.get("phash"),
            "region_dhash": before.get("region_dhash"),
            "region_dhash2": before.get("region_dhash2"),
            "frame_id": before.get("frame_id"),
        },
        "after": after,
    }
