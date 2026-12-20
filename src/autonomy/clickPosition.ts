import type { SnapshotElement } from './worldSnapshot';
import { usable } from './ocrCaption';

export type Axis = 'left' | 'right' | 'above' | 'below';
export type Corner = { x: 'left' | 'right'; y: 'above' | 'below' };
export type Relation = Axis | 'row' | 'column';
export type Position = Axis | Corner;

const axes = new Map<string, Relation>([
  ['left of', 'left'], ['right of', 'right'], ['above', 'above'], ['below', 'below'],
  ['左侧', 'left'], ['右侧', 'right'], ['上方', 'above'], ['下方', 'below'],
  ['左边', 'left'], ['右边', 'right'], ['上面', 'above'], ['下面', 'below'],
  ['next to', 'row'], ['beside','row'], ['on the same row as','row'], ['in the same row as','row'],
  ['in the row for','row'], ['in the row labeled','row'], ['in the row labelled','row'],
  ['这一行', 'row'], ['所在行', 'row'], ['所在行里','row'], ['同一行','row'], ['旁边','row'],
  ['in the same column as','column'], ['同一列','column'], ['所在列','column'],
]);
const directions: Record<string, Axis> = {
  left: 'left', right: 'right', top: 'above', bottom: 'below', 左: 'left', 右: 'right', 上: 'above', 下: 'below',
};

export function relationAxis(text: string) {
  const key = text.replace(/^to the /, '').replace(/^的|的$/g, '');
  return axes.get(key.replace(/^(左侧|右侧)(?:的)?同一行$/, '$1'));
}

export function direction(text: string): { axis: Position; length: number } | undefined {
  const corner = /^(?:(top|bottom)[ -](left|right)(?: corner)?(?: |$)|(左|右)(上|下)角的?)/.exec(text);
  if (corner) {
    const x = /^(?:left|左)$/.test(corner[2] || corner[3]) ? 'left' : 'right';
    const y = /^(?:top|上)$/.test(corner[1] || corner[4]) ? 'above' : 'below';
    return { axis: { x, y }, length: corner[0].length };
  }
  const match = /^(?:(left|right|top|bottom)(?:most)?(?: |$)|(?:最)?(左|右|上|下)(?:侧|边|方|面)的?)/.exec(text);
  if (match) return { axis: directions[match[1] || match[2]], length: match[0].length };
}

export function aligned(target: SnapshotElement, anchor: SnapshotElement, axis: Relation): boolean {
  const a = anchor.bbox, b = target.bbox;
  const horizontal = axis === 'left' || axis === 'right' || axis === 'row';
  const overlap = horizontal
    ? Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0)
    : Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
  const span = horizontal ? Math.min(a.y1 - a.y0, b.y1 - b.y0) : Math.min(a.x1 - a.x0, b.x1 - b.x0);
  if (overlap < span / 2) return false;
  if (axis === 'row') return b.x1 <= a.x0 || a.x1 <= b.x0;
  if (axis === 'column') return b.y1 <= a.y0 || a.y1 <= b.y0;
  if (axis === 'left') return b.x1 <= a.x0;
  if (axis === 'right') return a.x1 <= b.x0;
  return axis === 'above' ? b.y1 <= a.y0 : a.y1 <= b.y0;
}

// Relative extrema require an aligned peer. An absolute corner must also
// satisfy both screen axes, so two diagonal candidates cannot fill a gap.
export function extreme<T extends { element: SnapshotElement }>(items: T[], side: Position): T | undefined {
  if (typeof side !== 'string') {
    const signX = side.x === 'left' ? 1 : -1;
    const signY = side.y === 'above' ? 1 : -1;
    const rank = (m: T) => signX * m.element.center.x + signY * m.element.center.y;
    const first = items.reduce((a,b) => rank(a) < rank(b) ? a : b);
    const box = first.element.bbox;
    return items.every(m => {
      const peer = m.element.bbox;
      return m === first || aligned(first.element,m.element,side.x) || aligned(first.element,m.element,side.y)
        || ((signX > 0 ? box.x1 <= peer.x0 : peer.x1 <= box.x0)
          && (signY > 0 ? box.y1 <= peer.y0 : peer.y1 <= box.y0));
    }) ? first : undefined;
  }
  const horizontal = side === 'left' || side === 'right';
  const sign = side === 'left' || side === 'above' ? 1 : -1;
  const value = (m: T) => sign * (horizontal ? m.element.center.x : m.element.center.y);
  const first = items.reduce((a,b) => value(a) < value(b) ? a : b);
  return items.every(m => m === first || aligned(first.element,m.element,side)) ? first : undefined;
}

export function inCorner(el: SnapshotElement, corner: Corner, width?: number, height?: number): boolean {
  if (!usable(el) || !width || !height) return false;
  return (corner.x === 'left' ? el.bbox.x1 <= width / 2 : el.bbox.x0 >= width / 2)
    && (corner.y === 'above' ? el.bbox.y1 <= height / 2 : el.bbox.y0 >= height / 2);
}
