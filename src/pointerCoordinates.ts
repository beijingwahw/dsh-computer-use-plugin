/** 归一化坐标 → 实际屏幕像素的单一换算律。
 *
 * 镜像 Python InputController._normalize_to_pixel：
 *   max(0, min(round(value * extent), extent - 1))
 * 因而 x/y=1.0 映射到最后一行/列，而不是屏幕外的 width/height。
 */
export interface PointerScreenSize {
  width: number;
  height: number;
}

export function normalizedToPixel(
  x: number,
  y: number,
  size: PointerScreenSize,
): { x: number; y: number } {
  return {
    x: Math.max(0, Math.min(Math.round(x * size.width), size.width - 1)),
    y: Math.max(0, Math.min(Math.round(y * size.height), size.height - 1)),
  };
}
