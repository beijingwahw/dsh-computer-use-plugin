import { captionKey, usable, word } from './ocrCaption';
import type { SnapshotElement } from './worldSnapshot';

const exits = /^(?:cancel|close|取消|关闭)$/;
const actions = /^(?:ok|apply|help|save|export|insert|reset|确定|应用|帮助|保存|导出|插入|重置)$/;
const fieldLabel = /^\p{L}[\p{L}\d -]*:$/u;
const lineHeight = (e: SnapshotElement) => e.bbox.y1 - e.bbox.y0;

// A group of controls needs substantially more separation than a phrase.
function separateOnRow(a: SnapshotElement, b: SnapshotElement, gap: number): boolean {
  const h = Math.min(lineHeight(a), lineHeight(b));
  return Math.abs(a.center.y - b.center.y) <= h / 2 &&
    Math.max(a.bbox.x0 - b.bbox.x1, b.bbox.x0 - a.bbox.x1) >= gap * h;
}

function inFrame(e: SnapshotElement, w: number, h: number): boolean {
  return word(e) && typeof e.label === 'string' && e.confidence >= 0.6 && e.confidence <= 1 &&
    usable(e) && e.bbox.x1 <= w && e.bbox.y1 <= h;
}

/** An OCR menu bar remains readable behind a modal. Veto the background
 * target only, never use these hints to activate a dialog or infer success. */
export function menuOccluded(
  elements: SnapshotElement[], menu: SnapshotElement, width: number, height: number,
): boolean {
  if (!Number.isFinite(width) || !Number.isFinite(height) || !inFrame(menu, width, height) ||
      menu.bbox.y0 > lineHeight(menu) * 6 || menu.center.y > height * 0.16) return false;

  const cancel: SnapshotElement[] = [], peers: SnapshotElement[] = [];
  const marks: SnapshotElement[] = [], fields: SnapshotElement[] = [];
  for (const e of elements) {
    if (!inFrame(e, width, height) || e.bbox.y0 < menu.bbox.y1 + lineHeight(menu)) continue;
    const x = e.center.x / width, y = e.center.y / height;
    if (x < 0.1 || x > 0.9 || y < 0.15 || y > 0.92) continue;
    const label = captionKey(e.label);
    // Bound follow-up scans on pages containing repeated forms or tables.
    if (y < 0.5 && x > 0.3 && e.confidence >= 0.8 && /^(?:x|×|✕)$/.test(label)) {
      if (marks.length < 8) marks.push(e);
    } else if (y > 0.4) {
      if (exits.test(label) && cancel.length < 16) cancel.push(e);
      else if (actions.test(label) && peers.length < 16) peers.push(e);
      else if (fieldLabel.test(label) && fields.length < 16) fields.push(e);
    }
  }
  if (cancel.some(a => peers.some(b => separateOnRow(a, b, 1.5)))) return true;
  if (!cancel.length && fields.length < 2) return false;

  // Some dialogs lose the primary button to OCR. Require an interior
  // title with a detached close mark above the remaining controls.
  for (const mark of marks) {
    const right = mark.center.x;
    const title = elements.some(e => inFrame(e, width, height) && e.confidence >= 0.8 &&
      e.center.x < right && right - e.center.x < width * 0.3 &&
      separateOnRow(e, mark, 4) && /\p{L}{2}/u.test(e.label));
    if (!title) continue;
    const below = (e: SnapshotElement) => e.center.y > mark.center.y + height * 0.1 &&
      e.center.x < right && right - e.center.x < width * 0.45;
    if (cancel.some(e => below(e) && right - e.center.x < width * 0.15)) return true;
    const row = fields.filter(below);
    if (row.some(a => row.some(b => separateOnRow(a, b, 5)))) return true;
  }
  return false;
}
