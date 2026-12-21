// src/sandbox/mint.ts
// Γ 纪元（沙-2 铸世界 · Γ-3 梦境搜索的前置）：从真机状态铸造沙箱控件世界。
//
// 学术对照：MobileDreamer（arXiv:2602.16855）证明结构化草图胜过像素世界
// 模型 —— 我们的形态更硬：真机证据（地标记忆 + 交互性判决 + OCR 词元）
// 铸成 VirtualScreen 的确定性控件集，零幻觉零渲染成本。WebDreamer 用 LLM
// 幻觉模拟世界；我们的梦用**已验证的世界碎片**拼成。
//
// 诚实边界（铸币厂的成色法）：
//   · 只有**被世界盖过章**的证据可入铸 —— uiMemory 地标（点击验证过）与
//     probeMemory 判决（UIA/悬停实验过）；纯 OCR 词元只用于精修几何
//    （rect 细化），不独立成控件（文字不是控件 —— Z-2 的世界观在铸造律里）；
//   · 每枚控件携带来源标签（origin: landmark / landmark+ocr），沙箱排练
//     证据按来源分账（真实证据的一票大于梦境的一票 —— Λ 纪元的立法在此
//     预埋）；
//   · 铸不出语义：网页内容/应用状态不在铸造面（沙箱只裁决交互结构 ——
//     点哪、输哪、顺序；语义后果诚实 abstain）。
//
// 纯函数岛纪律：mintVirtualScene 无 IO 无时钟，确定性（排序 = 信任降序 +
// 描述字典序 —— 测试可断言）。

import { clampUnit as clamp01 } from '../dialects/numbers';
import type { VirtualWidget } from './types';

// ─── 真机证据源（组合根从记忆器官回收；测试注入合成数据）───

export interface MintLandmark {
  description: string;
  normalized: { x: number; y: number };
  successCount: number;
  failCount: number;
}

export interface MintProbeVerdict {
  point: { x: number; y: number };
  verdict: 'control' | 'text';
  /** 控件类型（UIA 命中时的 control_type；缺席 ⇒ 通用 button/text） */
  controlType?: string;
}

export interface MintOcrWord {
  text: string;
  bbox: { x0: number; y0: number; x1: number; y1: number };
}

export interface RealitySource {
  landmarks: readonly MintLandmark[];
  probeVerdicts?: readonly MintProbeVerdict[];
  ocrWords?: readonly MintOcrWord[];
}

export interface MintedWidget extends VirtualWidget {
  /** 来源分账：landmark（纯记忆）| landmark+ocr（几何经 OCR 精修） */
  origin: 'landmark' | 'landmark+ocr';
}

export interface MintResult {
  widgets: MintedWidget[];
  minted: number;
  skipped: Array<{ description: string; reason: string }>;
}

/** 判决召回半径（归一化坐标）：地标点与探针判决的配对容差 */
const PROBE_MATCH_RADIUS = 0.03;
/** 无 OCR 精修时的默认控件半宽/半高（紧凑标签形态） */
const DEFAULT_HALF_W = 0.02;
const DEFAULT_HALF_H = 0.008;

/**
 * C11：rect 双端夹紧 —— 旧实现只夹近端（x0/y0），宽度仍用原始跨度，
 * x+w 可越界 1，asVirtualWidget 对越界 rect 静默拒收（铸了即丢）。
 * 远端同夹 + 0.01 保底最小宽高（零尺寸控件必被拒收）；越界时整体左收，
 * 保证 x+width ≤ 1（w ≤ 1 恒成立 ⇒ 左收后 x ≥ 0）。
 */
function clampedRect(x0: number, y0: number, x1: number, y1: number): VirtualWidget['rect'] {
  let x = clamp01(x0);
  let w = Math.max(0.01, clamp01(x1) - x);
  if (x + w > 1) x = Math.max(0, 1 - w);
  let y = clamp01(y0);
  let h = Math.max(0.01, clamp01(y1) - y);
  if (y + h > 1) y = Math.max(0, 1 - h);
  return { x, y, width: w, height: h };
}

/** 地标点是否落在 OCR 词框内（词元即地标的几何精修候选） */
function wordContainsPoint(w: MintOcrWord, p: { x: number; y: number }): boolean {
  return p.x >= w.bbox.x0 && p.x <= w.bbox.x1 && p.y >= w.bbox.y0 && p.y <= w.bbox.y1;
}

function rectOverlap(a: VirtualWidget['rect'], b: VirtualWidget['rect']): number {
  const x0 = Math.max(a.x, b.x), y0 = Math.max(a.y, b.y);
  const x1 = Math.min(a.x + a.width, b.x + b.width);
  const y1 = Math.min(a.y + a.height, b.y + b.height);
  if (x1 <= x0 || y1 <= y0) return 0;
  const inter = (x1 - x0) * (y1 - y0);
  const areaA = a.width * a.height, areaB = b.width * b.height;
  return inter / Math.max(1e-9, Math.min(areaA, areaB));
}

/**
 * 铸世界（纯函数）：地标（信任降序）× 探针判决（定 role）× OCR 词元
 * （精修 rect）。去重律：与已铸控件重叠率 >0.5 ⇒ 跳过（同名多址取先到）。
 * probe 缺席 ⇒ 诚实跳过该地标（无交互性判决的坐标不是控件 —— 铸币厂
 * 不铸来历不明的钱）。
 */
export function mintVirtualScene(src: RealitySource, opts: { maxWidgets?: number } = {}): MintResult {
  const cap = Math.max(1, Math.min(64, opts.maxWidgets ?? 24));
  const probes = src.probeVerdicts ?? [];
  const words = src.ocrWords ?? [];
  const skipped: MintResult['skipped'] = [];
  const widgets: MintedWidget[] = [];

  // Keep equal-trust landmarks in their supplied order.  `localeCompare` made
  // equal-score minting depend on the host ICU locale, so Linux and Windows
  // could mint different widgets from the same evidence.
  const ranked = src.landmarks.map((landmark, index) => ({ landmark, index })).sort((a, b) => {
    const trustA = (a.landmark.successCount + 1) /
      (a.landmark.successCount + a.landmark.failCount + 2);
    const trustB = (b.landmark.successCount + 1) /
      (b.landmark.successCount + b.landmark.failCount + 2);
    return trustB - trustA || a.index - b.index;
  }).map(entry => entry.landmark);

  for (const lm of ranked) {
    if (widgets.length >= cap) {
      skipped.push({ description: lm.description, reason: `capacity (${cap}) reached` });
      continue;
    }
    if (!Number.isFinite(lm.normalized.x) || !Number.isFinite(lm.normalized.y)) {
      skipped.push({ description: lm.description, reason: 'non-finite coordinates' });
      continue;
    }
    const probe = probes.find(p =>
      Math.hypot(p.point.x - lm.normalized.x, p.point.y - lm.normalized.y) <= PROBE_MATCH_RADIUS);
    if (!probe) {
      skipped.push({ description: lm.description, reason: 'no interactivity verdict (unverified coordinate is not a control)' });
      continue;
    }
    const word = words.find(w => wordContainsPoint(w, lm.normalized));
    // C11：clampedRect 双端夹紧 —— 词框/地标默认框越出 [0,1] 时收边保铸，
    // 不再被 asVirtualWidget 以 x+w > 1 静默拒收
    const rect = word
      ? clampedRect(word.bbox.x0, word.bbox.y0, word.bbox.x1, word.bbox.y1)
      : clampedRect(
        lm.normalized.x - DEFAULT_HALF_W, lm.normalized.y - DEFAULT_HALF_H,
        lm.normalized.x + DEFAULT_HALF_W, lm.normalized.y + DEFAULT_HALF_H,
      );
    const dup = widgets.some(w => rectOverlap(w.rect, rect) > 0.5);
    if (dup) {
      skipped.push({ description: lm.description, reason: 'overlaps an already-minted widget (>0.5)' });
      continue;
    }
    const isText = probe.verdict === 'text';
    widgets.push({
      role: isText ? 'text' : (probe.controlType ?? 'button'),
      name: lm.description.slice(0, 20),
      rect,
      acceptsText: !isText && (probe.controlType === 'textbox' || probe.controlType === 'edit'),
      scrollable: !isText && probe.controlType === 'document',
      popup: false,
      origin: word ? 'landmark+ocr' : 'landmark',
    });
  }
  return { widgets, minted: widgets.length, skipped };
}
