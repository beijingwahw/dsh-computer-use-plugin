"""R31（D-G80 伪锚阶梯治本）：UIA 焦点元素包围盒 —— 真焦点控件的物理像素矩形。

病灶（r25 step40 实录）：保存对话框自动聚焦文件名框 —— 无点击记账、无
switch_window 记账，锚定阶梯（click-tracked > window-center-pseudo）空手 ⇒
Node 侧兜底落到鼠标位 ⇒ 验证区与真光标无关（type_text 回执 WARNING
``verified region was centered on the CURRENT MOUSE POSITION``）⇒ 合规模型
陷入复核循环烧尽任务时钟（30min 超时败因链的一环）。

治本：``GetFocusedControl()`` 的 ``BoundingRectangle`` 即光标所在控件的屏幕
包围盒（物理像素，ΠΑΝ-81 契约 —— 与截图/点击换算同域）。本模块输出**物理
像素矩形**；归一化（÷ 屏幕尺寸 → 全屏 [0,1]，J 纪元坐标方言）由 routes 层
经 :func:`normalize_rect` 归口（ui_tree L1 同律：坐标方言单点归口）。

纪律（hit_test 同律）：
  · ΠΑΝ-82：``uiautomation`` 的 import 即 ``SetProcessDPIAware()``（进程级）
    —— 必须在 ``ensure_process_dpi_awareness()`` 之后懒加载，库缺席时服务
    仍可启动；
  · 库缺席 / COM 失败 / 无焦点控件 / 退化矩形一律 ``available=False`` +
    ``reason``（诚实缺席，绝不抛）；
  · **不携带控件 name**（PII 纪律：焦点框 name 可能含已输入文本/路径 ——
    只出几何与 control_type）。
"""
from __future__ import annotations

from dataclasses import dataclass, field

from .dpi import ensure_process_dpi_awareness


_MAX_FOCUSED_TEXT_CHARS = 1_000_000


@dataclass(frozen=True)
class FocusValueSnapshot:
    """私有焦点值快照；``value`` 与 ``runtime_id`` 永不进入 repr/响应。"""

    available: bool
    value: str | None = field(default=None, repr=False)
    runtime_id: tuple[int, ...] | None = field(default=None, repr=False)
    control_type: str | None = None
    reason: str | None = None
    source: str | None = None
    text_value: str | None = field(default=None, repr=False)


def _unavailable_value(reason: str) -> FocusValueSnapshot:
    return FocusValueSnapshot(available=False, reason=reason)


def capture_focused_value() -> FocusValueSnapshot:
    """一次读取当前焦点控件的 ValuePattern 与 TextPattern 私有快照。

    两种模式都保存，供输入后按真实变化仲裁；任一模式可用即可形成快照。
    密码控件在读取任一模式前即拒绝；TextPattern 最多读取 100 万字符，超限
    诚实降级。快照值不进入 repr，回执绝不携带控件文本或异常原文。
    """
    try:
        ensure_process_dpi_awareness()
    except Exception:  # noqa: BLE001
        return _unavailable_value("dpi_unavailable")
    try:
        import uiautomation as ua  # noqa: PLC0415 —— ΠΑΝ-82 懒加载
    except Exception:  # noqa: BLE001
        return _unavailable_value("uiautomation_unavailable")

    try:
        ctl = ua.GetFocusedControl()
    except Exception:  # noqa: BLE001
        return _unavailable_value("focused_control_unavailable")
    if ctl is None:
        return _unavailable_value("no_focused_control")

    try:
        if bool(ctl.IsPassword):
            return _unavailable_value("password_control")
    except Exception:  # noqa: BLE001
        return _unavailable_value("password_state_unavailable")

    try:
        runtime_id = tuple(int(item) for item in ctl.GetRuntimeId())
    except Exception:  # noqa: BLE001
        return _unavailable_value("control_identity_unavailable")
    if not runtime_id:
        return _unavailable_value("control_identity_unavailable")

    value: str | None = None
    text_value: str | None = None
    value_reason: str | None = None
    text_reason: str | None = None
    value_pattern_exception = False
    text_pattern_exception = False

    try:
        pattern = ctl.GetPattern(ua.PatternId.ValuePattern)
    except Exception:  # noqa: BLE001
        value_reason = "value_pattern_unavailable"
        value_pattern_exception = True
    else:
        if pattern is None:
            value_reason = "value_pattern_unavailable"
        else:
            try:
                candidate = pattern.Value
            except Exception:  # noqa: BLE001
                value_reason = "value_read_failed"
            else:
                if isinstance(candidate, str):
                    value = candidate
                else:
                    value_reason = "value_type_invalid"

    try:
        text_pattern = ctl.GetPattern(ua.PatternId.TextPattern)
    except Exception:  # noqa: BLE001
        text_reason = "text_pattern_unavailable"
        text_pattern_exception = True
    else:
        if text_pattern is None:
            text_reason = "text_pattern_unavailable"
        else:
            try:
                candidate = text_pattern.DocumentRange.GetText(_MAX_FOCUSED_TEXT_CHARS + 1)
            except Exception:  # noqa: BLE001
                text_reason = "text_read_failed"
            else:
                if not isinstance(candidate, str):
                    text_reason = "text_type_invalid"
                elif len(candidate) > _MAX_FOCUSED_TEXT_CHARS:
                    text_reason = "text_too_large"
                else:
                    text_value = candidate

    if value is None and text_value is None:
        if value_reason in {"value_read_failed", "value_type_invalid"}:
            reason = value_reason
        elif text_reason in {"text_read_failed", "text_type_invalid", "text_too_large"}:
            reason = text_reason
        elif value_pattern_exception:
            reason = "value_pattern_unavailable"
        elif text_pattern_exception:
            reason = "text_pattern_unavailable"
        else:
            reason = "value_pattern_unavailable"
        return _unavailable_value(reason)

    return FocusValueSnapshot(
        available=True,
        value=value if value is not None else text_value,
        runtime_id=runtime_id,
        control_type=getattr(ctl, "ControlTypeName", None) or type(ctl).__name__,
        source="value-pattern" if value is not None else "text-pattern",
        text_value=text_value,
    )


def _normalize_value_newlines(value: str) -> str:
    return value.replace("\r\n", "\n").replace("\r", "\n")


def _changed_middle(before: str, after: str) -> str:
    """返回前后值差异中新增/替换的片段（线性扫描，不泄露原值）。"""
    prefix = 0
    limit = min(len(before), len(after))
    while prefix < limit and before[prefix] == after[prefix]:
        prefix += 1
    suffix = 0
    before_rest = len(before) - prefix
    after_rest = len(after) - prefix
    while (
        suffix < before_rest
        and suffix < after_rest
        and before[len(before) - 1 - suffix] == after[len(after) - 1 - suffix]
    ):
        suffix += 1
    return after[prefix:len(after) - suffix if suffix else len(after)]


def _inserts_expected(before: str, after: str, expected: str) -> bool:
    """判断 after 是否由 before 原样插入 expected 得到（处理重复字符歧义）。"""
    if not expected or len(after) != len(before) + len(expected):
        return False
    start = 0
    for _ in range(64):
        index = after.find(expected, start)
        if index < 0:
            return False
        if after[:index] + after[index + len(expected):] == before:
            return True
        start = index + 1
    return False


def _pattern_values(snapshot: FocusValueSnapshot) -> dict[str, str]:
    """抽取快照中可比较的 Pattern 值；仅进程内使用，绝不序列化。"""
    values: dict[str, str] = {}
    if snapshot.source == "value-pattern" or (snapshot.source is None and snapshot.value is not None):
        if snapshot.value is not None:
            values["value-pattern"] = snapshot.value
    if snapshot.text_value is not None:
        values["text-pattern"] = snapshot.text_value
    elif snapshot.source == "text-pattern" and snapshot.value is not None:
        values["text-pattern"] = snapshot.value
    return values


def _match_pattern_value(
    expected: str,
    before_value: str,
    after_value: str,
    *,
    clear_first: bool,
) -> tuple[bool, str]:
    before_value = _normalize_value_newlines(before_value)
    after_value = _normalize_value_newlines(after_value)
    expected_value = _normalize_value_newlines(expected)

    if clear_first:
        matched = after_value == expected_value
        return matched, "matched" if matched else "value_mismatch"
    if not expected_value:
        return False, "empty_input"
    if after_value == before_value:
        return False, "value_unchanged"
    if expected_value not in after_value:
        return False, "value_mismatch"
    matched = (
        _inserts_expected(before_value, after_value, expected_value)
        or expected_value in _changed_middle(before_value, after_value)
    )
    return matched, "matched" if matched else "value_mismatch"


def _preferred_pattern_source(control_type: str | None, sources: set[str]) -> str:
    if "text-pattern" in sources and control_type and "Document" in control_type:
        return "text-pattern"
    if "value-pattern" in sources:
        return "value-pattern"
    return sorted(sources)[0]


def verify_focused_value(
    expected: str,
    before: FocusValueSnapshot,
    *,
    clear_first: bool = False,
) -> dict:
    """输入后在 ValuePattern/TextPattern 间自适应仲裁，只返回布尔与固定原因。

    任一共同来源在本次变化区间命中即采信；全部未命中时优先实际变化的来源，
    再按控件类型偏好裁决。快照值与异常原文永不进入回执。
    """
    if not before.available:
        return {"available": False, "reason": before.reason or "before_value_unavailable"}

    after = capture_focused_value()
    if not after.available:
        return {"available": False, "reason": after.reason or "after_value_unavailable"}
    if before.runtime_id != after.runtime_id or before.control_type != after.control_type:
        return {"available": False, "reason": "focused_control_changed"}

    if not clear_first and not _normalize_value_newlines(expected):
        return {"available": False, "reason": "empty_input"}

    before_values = _pattern_values(before)
    after_values = _pattern_values(after)
    common_sources = set(before_values) & set(after_values)
    if not common_sources:
        return {"available": False, "reason": "no_common_pattern"}

    matches = {
        source: _match_pattern_value(
            expected,
            before_values[source],
            after_values[source],
            clear_first=clear_first,
        )
        for source in common_sources
    }
    matched_sources = {source for source, (matched, _reason) in matches.items() if matched}
    if matched_sources:
        source = _preferred_pattern_source(after.control_type, matched_sources)
        matched, reason = matches[source]
    else:
        changed_sources = {
            source for source in common_sources
            if _normalize_value_newlines(before_values[source])
            != _normalize_value_newlines(after_values[source])
        }
        source = _preferred_pattern_source(
            after.control_type,
            changed_sources or common_sources,
        )
        matched, reason = matches[source]

    return {
        "available": True,
        "matched": matched,
        "reason": reason,
        "control_type": after.control_type,
        "source": source,
    }


def focused_element_rect() -> dict:
    """UIA 焦点元素包围盒（同步、纯读取、零副作用）。

    返回 ``{available: True, rect: {left, top, width, height}, control_type}``
    （物理像素整数）或 ``{available: False, reason}``。
    """
    # ΠΑΝ-82：感知档位先锁，第三方 import 后行（顺序不可反）。
    ensure_process_dpi_awareness()
    try:
        import uiautomation as ua  # noqa: PLC0415 —— 懒加载：库缺席时服务仍可启动
    except Exception as e:  # noqa: BLE001
        return {"available": False, "reason": f"uiautomation unavailable: {e}"}

    try:
        ctl = ua.GetFocusedControl()
    except Exception as e:  # noqa: BLE001 —— COM 失败 = 通道缺席，非服务错误
        return {"available": False, "reason": f"GetFocusedControl failed: {type(e).__name__}: {e}"}

    if ctl is None:
        return {"available": False, "reason": "no focused control (headless session or none)"}

    try:
        r = ctl.BoundingRectangle
        left, top = int(r.left), int(r.top)
        width, height = int(r.right) - left, int(r.bottom) - top
    except Exception as e:  # noqa: BLE001
        return {"available": False, "reason": f"BoundingRectangle failed: {type(e).__name__}: {e}"}

    if width <= 0 or height <= 0:
        return {"available": False, "reason": f"degenerate focused rect {width}x{height} (offscreen/collapsed)"}

    return {
        "available": True,
        "rect": {"left": left, "top": top, "width": width, "height": height},
        "control_type": type(ctl).__name__,
    }


def normalize_rect(rect: dict, screen_w: int, screen_h: int) -> dict:
    """物理像素矩形 → 全屏归一化 [0,1]（J 纪元坐标方言；钳域，纯函数）。

    ``screen_w/screen_h`` 为物理像素（与 rect 同域）；越界（多屏负坐标/
    超出主屏）钳到 [0,1] —— 归一化是验证区锚的输入，宁可钳域绝不出负。
    """
    def _clamp01(v: float) -> float:
        return 0.0 if v < 0.0 else (1.0 if v > 1.0 else v)

    x = _clamp01(rect["left"] / screen_w)
    y = _clamp01(rect["top"] / screen_h)
    # 右下角先钳再差 —— 保证 x+width ≤ 1（左上已钳时不产生翻转）
    right = _clamp01((rect["left"] + rect["width"]) / screen_w)
    bottom = _clamp01((rect["top"] + rect["height"]) / screen_h)
    return {"x": x, "y": y, "width": max(0.0, right - x), "height": max(0.0, bottom - y)}
