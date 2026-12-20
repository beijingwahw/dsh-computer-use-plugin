# python_service/dsh_physical/pii.py
"""0.9.x（安-3 · M3）：截图 PII 脱敏 —— available-but-invisible。

学术对照：Anonymization-Enhanced Privacy for GUI Agents（arXiv 2026-02：
布局保真、内容匿名后再上行）与 OpenAI Privacy Filter（2026-04，开源本地
模型）的**规则档 v1**：对 OCR 词元做 PII 模式判定（长数字串/邮箱/电话/
身份证形），命中区域的像素做块化（pixelate）—— 布局几何不动、语义内容
不可读。模型档（本地 PII 检测模型）是后续批次；本档零依赖零模型成本。

诚实边界：规则档的召回有界（手写笔记/非文本 PII 不在此档面内）；默认关
（``DSH_PHYSICAL_REDACT_PII=1`` 开）—— 电池验收「脱敏档开时成功率损失
≤3pp」待真机跑批后在案。
"""
from __future__ import annotations

import re
from dataclasses import dataclass

# ── PII 模式（纯数据 —— 值即边界，新增一行零算法改动）──

_PII_PATTERNS: tuple[re.Pattern[str], ...] = (
    re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}"),   # 邮箱
    re.compile(r"(?<!\d)1[3-9]\d{9}(?!\d)"),                          # 大陆手机号
    re.compile(r"(?<!\d)\d{16,19}(?!\d)"),                            # 银行卡（16-19 位）
    re.compile(r"(?<!\d)\d{6}(19|20)\d{2}(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])\d{3}[\dXx](?!\d)"),  # 身份证 18
    re.compile(r"(?<!\d)\d{15}(?!\d)"),                               # 身份证 15 / 长账号
)


@dataclass(frozen=True)
class PiiRegion:
    """归一化坐标域（与 UIElement.rect 同方言）"""
    x: float
    y: float
    width: float
    height: float
    kind: str


def is_pii_text(text: str) -> str | None:
    """词元文本命中 PII 模式 ⇒ 返回模式名（纯函数）；未命中 ⇒ None。"""
    if not text:
        return None
    if "@" in text and _PII_PATTERNS[0].search(text):
        return "email"
    if _PII_PATTERNS[1].search(text):
        return "phone"
    if _PII_PATTERNS[2].search(text):
        return "card"
    if _PII_PATTERNS[3].search(text) or _PII_PATTERNS[4].search(text):
        return "id"
    return None


def find_pii_regions(words: list[tuple[str, tuple[float, float, float, float]]]) -> list[PiiRegion]:
    """词元流 → PII 区域清单（纯函数）。

    ``words`` = [(text, (x, y, w, h))]，坐标为**当前图像**的归一化域
    （调用方保证与待脱敏图像同域 —— screen.py 在投递分辨率上取词）。
    """
    out: list[PiiRegion] = []
    for text, (x, y, w, h) in words:
        kind = is_pii_text(text.strip())
        if kind:
            out.append(PiiRegion(x=x, y=y, width=w, height=h, kind=kind))
    return out


def redact_regions(img, regions: list[PiiRegion], blocks: int = 8):
    """块化脱敏（in-place 修改传入 PIL 图像，布局保真 —— 只模糊命中区域）。

    blocks = 每轴的块数（8 ⇒ 8×8 马赛克 —— 不可读但占位形状保留）。
    """
    if not regions:
        return img
    w, h = img.size
    bw = max(1, w // blocks)
    bh = max(1, h // blocks)
    for r in regions:
        x0 = max(0, int(r.x * w))
        y0 = max(0, int(r.y * h))
        x1 = min(w, int((r.x + r.width) * w))
        y1 = min(h, int((r.y + r.height) * h))
        if x1 <= x0 or y1 <= y0:
            continue
        crop = img.crop((x0, y0, x1, y1))
        cw, ch = crop.size
        small = crop.resize((max(1, cw // bw), max(1, ch // bh)))
        crop_resized = small.resize((cw, ch))
        img.paste(crop_resized, (x0, y0))
    return img
