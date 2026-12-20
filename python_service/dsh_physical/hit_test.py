"""UIA 点查询（Z-1 第三通道：判别力天花板）。

``ControlFromPoint(x, y)`` 单点问 Windows UI Automation：这个坐标上
「官方登记」的控件是什么。不用悬停、不用等重绘、无时序抖动——
OS 的结构层直接给答案。

域知识（分类集）：
  - 交互集：Button/Hyperlink/MenuItem/ListItem/TreeItem/TabItem/CheckBox/
    RadioButton/ComboBox/Spinner/Slider/Thumb/SplitButton —— 点击是其
    第一可供性
  - 文本集：Text/Edit/Document —— 是「内容」而非「入口」
  - 其余（Pane/Custom/Group/Window/...）→ unknown，交回悬停双通道

祖先链律：按钮标签常是 Button 的子 Text（Chromium 尤甚）——最深元素
是 Text 不代表不可点，沿祖先上行至多 4 层找交互控件；找到即判 control
并记录 matched_depth。

门控：``DSH_PHYSICAL_L1_BACKEND=disabled`` ⇒ 本通道缺席（纯视觉意识形态
不受侵犯）；缺席时 TS 端降回光标+重绘双通道，不伤害。

异常诚实：库缺席/COM 失败/无显示 → ``available=False`` + 真实原因，
永不抛错。

ΠΑΝ-81/82 坐标域契约：``px/py`` 是**物理像素**（进程 per-monitor(-v2)
感知契约，见 ``dpi.py``）；``uiautomation`` 的 import 会调用
``SetProcessDPIAware()`` 翻转进程感知 —— 本模块在导入它**之前**先锁
定我们的感知档位（OS「只能升不能降」封死其翻转），坐标域不再随
「哪个端点先被调用」漂移。
"""
from __future__ import annotations

from typing import Any

from .control_identity import matched_token

from .dpi import ensure_process_dpi_awareness  # ΠΑΝ-82: 第三方导入前的感知锁

# ControlTypeName 带 'Control' 后缀（'ButtonControl'）—— 归一后匹配
_INTERACTIVE: set[str] = {
    "Button", "Hyperlink", "MenuItem", "ListItem", "TreeItem", "TabItem",
    "CheckBox", "RadioButton", "ComboBox", "Spinner", "Slider", "Thumb",
    "SplitButton",
}
_TEXTUAL: set[str] = {"Text", "Edit", "Document"}

_MAX_ANCESTOR_DEPTH = 4


def _norm_type(control: Any) -> str:
    """'ButtonControl' → 'Button'；异常容错为空串。"""
    try:
        t = str(control.ControlTypeName)
    except Exception:  # noqa: BLE001 —— COM 对象半死状态
        return ""
    return t[: -len("Control")] if t.endswith("Control") else t


def _safe_name(control: Any) -> str:
    try:
        return (control.Name or "")[:40]
    except Exception:  # noqa: BLE001
        return ""


def _enabled_state(control: Any) -> dict[str, bool]:
    """Read only the matched control. Missing COM evidence stays unknown."""
    try:
        enabled = control.IsEnabled
    except Exception:  # noqa: BLE001 - stale UIA element or unsupported property
        return {}
    if type(enabled) in (bool, int) and enabled in (0, 1):
        return {"enabled": bool(enabled)}
    return {}


def hit_test(px: int, py: int) -> dict:
    """像素坐标点的 UIA 结构查询（同步、纯读取、零副作用）。

    返回 ``{available, control_type, name, chain, classification}``；
    classification ∈ control|text|unknown|unavailable。
    ``px/py`` 为物理像素（ΠΑΝ-81 契约 —— 与点击换算/截图/枚举同域）。
    """
    # ΠΑΝ-82: uiautomation 的 import 即 ``SetProcessDPIAware()``（进程级）——
    # 必须发生在我们的感知档位锁定之后，否则进程坐标域随本端点首次调用翻转。
    ensure_process_dpi_awareness()
    try:
        import uiautomation as ua  # noqa: PLC0415 —— 懒加载：库缺席时服务仍可启动
    except Exception as e:  # noqa: BLE001
        return {
            "available": False,
            "reason": f"uiautomation unavailable: {e}",
            "classification": "unavailable",
        }

    try:
        deepest = ua.ControlFromPoint(px, py)
    except Exception as e:  # noqa: BLE001 —— COM 失败 = 通道缺席，非服务错误
        return {
            "available": False,
            "reason": f"ControlFromPoint failed: {type(e).__name__}: {e}",
            "classification": "unavailable",
        }

    if deepest is None:
        # 坐标处无登记控件（全屏游戏/canvas/部分 Electron）—— 诚实缺席
        return {
            "available": True,
            "control_type": None,
            "classification": "unknown",
        }

    ctype = _norm_type(deepest)
    chain: list[dict] = []

    # 祖先链律：Text in Button ⇒ 可点。上行至多 _MAX_ANCESTOR_DEPTH 层。
    matched = deepest if ctype in _INTERACTIVE else None
    cur = deepest
    for depth in range(1, _MAX_ANCESTOR_DEPTH + 1):
        try:
            cur = cur.GetParentControl()
        except Exception:  # noqa: BLE001
            break
        if cur is None:
            break
        ptype = _norm_type(cur)
        if matched is None and ptype in _INTERACTIVE:
            matched = cur
        chain.append({"type": ptype, "name": _safe_name(cur), "depth": depth})

    classification = "unknown"
    matched_depth = None
    if ctype in _INTERACTIVE:
        classification, matched_depth = "control", 0
    else:
        ancestor_interactive = next(
            (a for a in chain if a["type"] in _INTERACTIVE), None,
        )
        if ancestor_interactive is not None:
            classification = "control"
            matched_depth = ancestor_interactive["depth"]
        elif ctype in _TEXTUAL:
            classification = "text"

    return {
        "available": True,
        "control_type": ctype,
        "name": _safe_name(deepest),
        "matched_depth": matched_depth,
        **(matched_token(matched, _norm_type(matched).lower()) if matched is not None else {}),
        **_enabled_state(matched if matched is not None else deepest),
        "chain": chain,
        "classification": classification,
    }


def hit_test_batch(points: list[tuple[int, int]]) -> list[dict]:
    """Ω 纪元（Ω-5）：批量 UIA 点查询。

    Z-1 探针的第一遍对每个未决点逐次 ``POST /v1/hit_test`` —— find_text
    命中 4 点即 4 次 HTTP 往返 + 4 次端到端开销。批量化：一次请求携带
    全部点，服务端在**同一个线程池执行块**内顺序查询（COM 单线程亲和：
    UIA 调用本就串行，批量不引入并发，只消灭网络往返）。

    单点失败不弃整个批次（该点诚实 unavailable，其余点照常判决）——
    与探针侧"单点失败不弃批次"同律。每个结果附 ``pixel`` 回执。
    """
    return [
        {**hit_test(px, py), "pixel": {"x": px, "y": py}}
        for px, py in points
    ]
