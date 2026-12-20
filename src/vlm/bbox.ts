// src/vlm/bbox.ts
// ΠΑΝ-127（D-F5 清偿）：bbox 几何基元下沉零出边叶 —— vlmOcr.ts 回借桶
// grounding.ts 的 clampBbox（value 边）与 grounding.ts 动态回引 vlmOcr 的
// readTextViaVlm 复核（ΠΑΝ-86 执法器把已解析动态 import 保守计 value 边）构成
// 感知主环 grounding↔vlmOcr value 二环。按「纯函数下沉零出边基座」方言拆环：
// clampBbox（含私有卫兵 finiteOr0）入住本叶（实现逐字保留）；桶与卫星皆改
// import 本叶；桶面 re-export 保导入面零破坏（test/vlm.grounding Ω-4f 数值
// 断言照旧）。行为零变化 —— 纯结构搬家。
import type { Bbox } from './codec';

/** 数值卫兵：非有限数 ⇒ 0（clampBbox 的私有卫兵，随件同迁） */
const finiteOr0 = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

/**
 * 纯函数：把 bbox 夹回 [0,width]×[0,height] 图内，并保证 x1>x0、y1>y0。
 * 倒置坐标（VLM 偶发 x0>x1）先交换；压扁/贴边的零面积盒扩为 1px；
 * 最终 floor(x0)/ceil(x1) 整数化 —— 整数盒**包含**原浮点盒且不出图。
 */
export function clampBbox(bbox: Bbox, width: number, height: number): Bbox {
  const w = Number.isFinite(width) && width >= 1 ? Math.floor(width) : 1;
  const h = Number.isFinite(height) && height >= 1 ? Math.floor(height) : 1;
  const src = (bbox && typeof bbox === 'object' ? bbox : {}) as Partial<Bbox>;
  let x0 = Math.min(Math.max(finiteOr0(src.x0), 0), w);
  let y0 = Math.min(Math.max(finiteOr0(src.y0), 0), h);
  let x1 = Math.min(Math.max(finiteOr0(src.x1), 0), w);
  let y1 = Math.min(Math.max(finiteOr0(src.y1), 0), h);
  if (x1 < x0) { const t = x0; x0 = x1; x1 = t; } // 倒置交换
  if (y1 < y0) { const t = y0; y0 = y1; y1 = t; }
  let rx0 = Math.floor(x0), ry0 = Math.floor(y0);
  let rx1 = Math.ceil(x1), ry1 = Math.ceil(y1);
  if (rx1 <= rx0) { rx0 = Math.min(rx0, w - 1); rx1 = rx0 + 1; } // 零面积 → 1px
  if (ry1 <= ry0) { ry0 = Math.min(ry0, h - 1); ry1 = ry0 + 1; }
  return { x0: rx0, y0: ry0, x1: rx1, y1: ry1 };
}

/** Pure union of valid non-degenerate boxes; malformed input fails closed to null. */
export function unionBox(boxes: readonly Bbox[]): Bbox | null {
  if (boxes.length === 0) return null;
  let x0 = Number.POSITIVE_INFINITY;
  let y0 = Number.POSITIVE_INFINITY;
  let x1 = Number.NEGATIVE_INFINITY;
  let y1 = Number.NEGATIVE_INFINITY;
  for (const box of boxes) {
    if (!validRoiBox(box)) return null;
    x0 = Math.min(x0, box.x0);
    y0 = Math.min(y0, box.y0);
    x1 = Math.max(x1, box.x1);
    y1 = Math.max(y1, box.y1);
  }
  return { x0, y0, x1, y1 };
}

export function bboxArea(box: Bbox): number {
  return Math.max(0, box.x1 - box.x0) * Math.max(0, box.y1 - box.y0);
}

export function intersectionArea(a: Bbox, b: Bbox): number {
  const width = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
  const height = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
  return Math.max(0, width) * Math.max(0, height);
}

export function iouBbox(a: Bbox, b: Bbox): number {
  if (!a || !b) return 0;
  const intersection = intersectionArea(a, b);
  if (!intersection) return 0;
  const union = bboxArea(a) + bboxArea(b) - intersection;
  return union > 0 ? intersection / union : 0;
}

/** Largest fraction covered by a single prior crop. The planner owns the novelty penalty. */
export function maxRoiCoverage(box: Bbox, history: readonly { roi: Bbox }[]): number {
  const size = bboxArea(box);
  if (!(size > 0)) return 0;
  let covered = 0;
  for (const entry of history) {
    if (validRoiBox(entry?.roi)) covered = Math.max(covered, intersectionArea(box, entry.roi) / size);
  }
  return covered;
}

export function validRoiBox(box: Bbox | null | undefined): box is Bbox {
  return !!box && [box.x0, box.y0, box.x1, box.y1].every(value => typeof value === 'number' && Number.isFinite(value))
    && box.x1 > box.x0 && box.y1 > box.y0;
}

export function clampRoiBox(box: Bbox | null | undefined, width: number, height: number): Bbox | null {
  if (!validRoiBox(box) || !Number.isFinite(width) || !Number.isFinite(height) || width < 1 || height < 1) return null;
  const x0 = Math.max(0, Math.min(width - 1, Math.floor(box.x0)));
  const y0 = Math.max(0, Math.min(height - 1, Math.floor(box.y0)));
  const x1 = Math.max(x0 + 1, Math.min(width, Math.ceil(box.x1)));
  const y1 = Math.max(y0 + 1, Math.min(height, Math.ceil(box.y1)));
  return { x0, y0, x1, y1 };
}

/** Shared active-ROI expansion semantics, including edge recentering and minimum size. */
export function expandRoiBox(box: Bbox, expand: number, width: number, height: number, minSize: number): Bbox | null {
  const expanded = expandRoi(box, expand, width, height);
  if (!expanded) return null;
  const cx = (expanded.x0 + expanded.x1) / 2;
  const cy = (expanded.y0 + expanded.y1) / 2;
  const halfW = Math.max(minSize / 2, (expanded.x1 - expanded.x0) / 2);
  const halfH = Math.max(minSize / 2, (expanded.y1 - expanded.y0) / 2);
  return clampRoiBox({ x0: cx - halfW, y0: cy - halfH, x1: cx + halfW, y1: cy + halfH }, width, height);
}

/** Shared legacy active-perception expansion: one clamp, no recentering or minimum size. */
export function expandRoi(box: Bbox, expand: number, width: number, height: number): Bbox | null {
  if (!validRoiBox(box)) return null;
  const mx = (box.x1 - box.x0) * expand / 2;
  const my = (box.y1 - box.y0) * expand / 2;
  return clampRoiBox({ x0: box.x0 - mx, y0: box.y0 - my, x1: box.x1 + mx, y1: box.y1 + my }, width, height);
}
