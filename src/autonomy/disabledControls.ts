import type { LocalElement } from '../vlm/arbitration';
import type { Bbox } from '../vlm/codec';
import { normalizedToPixel, type PointerScreenSize } from '../pointerCoordinates';
import type { WorldSnapshot } from './worldSnapshot';

// Keep the negative evidence private to this observation. It must neither retain
// control names/tokens nor leak into the model cache, logs, or another frame.
type Obstacles = readonly Bbox[];
const observed = new WeakMap<WorldSnapshot, Obstacles>();

export function disabledGeometry(
  controls: readonly LocalElement[] | undefined, width: number, height: number,
): Obstacles {
  if (!Array.isArray(controls)) return [];
  return controls.flatMap(control => {
    const b = control?.bbox;
    if (!b || (control.source !== undefined && control.source !== 'uia') ||
        ![b.x0, b.y0, b.x1, b.y1].every(Number.isFinite) ||
        b.x0 < 0 || b.y0 < 0 || b.x1 > width || b.y1 > height || b.x1 <= b.x0 || b.y1 <= b.y0) return [];
    return [{ x0: b.x0, y0: b.y0, x1: b.x1, y1: b.y1 }];
  });
}

function contains(boxes: Obstacles, x: number, y: number): boolean {
  return boxes.some(b => b.x0 <= x && x < b.x1 && b.y0 <= y && y < b.y1);
}

/** A disabled word remains readable but cannot lend its caption to another control. */
export function disabledCaption(boxes: Obstacles, bbox: Bbox | undefined): boolean {
  return !!bbox && contains(boxes, (bbox.x0 + bbox.x1) / 2, (bbox.y0 + bbox.y1) / 2);
}

export function applyDisabledGeometry(snapshot: WorldSnapshot, boxes: Obstacles): void {
  if (!boxes.length) return;
  observed.set(snapshot, boxes);
  let vetoed = false;
  for (const element of snapshot.elements) {
    if (element.interactive !== false && contains(boxes, element.center.x, element.center.y)) {
      element.interactive = false;
      vetoed = true;
    }
  }
  if (vetoed && !snapshot.notes?.includes('uia-disabled-landing')) snapshot.notes?.push('uia-disabled-landing');
}

/** An inspect result enriches the same frame. A fresh perception always starts afresh. */
export function inheritDisabledGeometry(previous: WorldSnapshot, enriched: WorldSnapshot): void {
  const boxes = observed.get(previous);
  if (boxes) applyDisabledGeometry(enriched, boxes);
}

/** Test both the requested location and the physical pixel after screen scaling.
 * The latter may cross a boundary even when the original centre was clear. */
export function disabledLanding(
  snapshot: WorldSnapshot | null | undefined, nx: number, ny: number, screen: PointerScreenSize,
): boolean {
  if (!snapshot) return false;
  const boxes = observed.get(snapshot);
  if (!boxes) return false;
  const { width, height } = snapshot;
  if (contains(boxes, nx * width, ny * height)) return true;
  const pixel = normalizedToPixel(nx, ny, screen);
  return contains(boxes, pixel.x * width / screen.width, pixel.y * height / screen.height);
}
