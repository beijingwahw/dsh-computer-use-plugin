import { getSharp } from '../_legacyDeps';
import type { Bbox } from '../vlm/codec';
import type { GroundedElement } from '../vlm/grounding';

export interface VlmWindowCrop {
  buffer: Buffer;
  width: number;
  height: number;
  offsetX: number;
  offsetY: number;
}

/** Convert a frame-pixel window rectangle into a clamped integer crop envelope. */
export function vlmWindowCropRect(
  rect: Bbox | null | undefined,
  width: number,
  height: number,
): Bbox | null {
  if (!rect || ![rect.x0, rect.y0, rect.x1, rect.y1].every(Number.isFinite)
      || !Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1
      || rect.x1 <= rect.x0 || rect.y1 <= rect.y0) {
    return null;
  }
  const x0 = Math.max(0, Math.floor(rect.x0));
  const y0 = Math.max(0, Math.floor(rect.y0));
  const x1 = Math.min(width, Math.ceil(rect.x1));
  const y1 = Math.min(height, Math.ceil(rect.y1));
  if (x1 <= x0 || y1 <= y0) return null;
  return { x0, y0, x1, y1 };
}

/** Crop only the exact UIA window; any decode/crop failure returns null. */
export async function cropBufferForVlmWindow(
  buffer: Buffer,
  rect: Bbox | null | undefined,
  width: number,
  height: number,
): Promise<VlmWindowCrop | null> {
  const crop = vlmWindowCropRect(rect, width, height);
  if (!crop) return null;
  try {
    const sharp = await getSharp();
    const cropped = await sharp(buffer)
      .extract({ left: crop.x0, top: crop.y0, width: crop.x1 - crop.x0, height: crop.y1 - crop.y0 })
      .png()
      .toBuffer();
    return {
      buffer: cropped,
      width: crop.x1 - crop.x0,
      height: crop.y1 - crop.y0,
      offsetX: crop.x0,
      offsetY: crop.y0,
    };
  } catch {
    return null;
  }
}

/** Restore window-crop VLM coordinates to the original perception frame. */
export function mapVlmElementsFromWindow(
  elements: readonly GroundedElement[],
  crop: VlmWindowCrop,
): GroundedElement[] {
  return elements.map(element => ({
    ...element,
    bbox: {
      x0: element.bbox.x0 + crop.offsetX,
      y0: element.bbox.y0 + crop.offsetY,
      x1: element.bbox.x1 + crop.offsetX,
      y1: element.bbox.y1 + crop.offsetY,
    },
    center: {
      x: element.center.x + crop.offsetX,
      y: element.center.y + crop.offsetY,
    },
  }));
}
