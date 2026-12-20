import type { SnapshotElement } from './worldSnapshot';
import { unionBox } from '../vlm/bbox';
import { aligned, extreme, type Corner, type Position, type Relation } from './clickPosition';
import { captionKey as key, usable, word, readRun, menuCaption } from './ocrCaption';

export interface TargetMatch {
  index: number;
  element: SnapshotElement;
  statusEvidence?: SnapshotElement;
  corner?: Corner;
  menuBar?: boolean;
}

export type Single = TargetMatch | { reason: 'ambiguous-target' | 'unresolved-target' };
export type Resolution = Single | { alternatives: TargetMatch[] };

// The widest word is a safe landing but cannot stand for an entire anchor.
// Preserve all its bounds so both the relation and frame check see the same text.
function anchorRun(elements: SnapshotElement[], start: number, parts: string[]): SnapshotElement | null {
  const boxes: SnapshotElement['bbox'][] = [];
  const run = readRun(elements, start, parts, el => boxes.push(el.bbox));
  if (!run) return null;
  const bbox = unionBox(boxes);
  if (!bbox) return null;
  // Pairwise alignment can drift down a staircase. Require a shared baseline.
  const top = Math.max(...boxes.map(b => b.y0)), bottom = Math.min(...boxes.map(b => b.y1));
  if (bottom - top < Math.min(...boxes.map(b => b.y1 - b.y0)) / 2) return null;
  const center = { x: (bbox.x0 + bbox.x1) / 2, y: (bbox.y0 + bbox.y1) / 2 };
  return { ...run.element, bbox, center };
}

export function relative(elements: SnapshotElement[], label: string, name: string, axis: Relation, role?: string): Single {
  const parts = label.split(' ');
  let anchor: SnapshotElement | null = null;
  let runs = 0;
  for (const [index, el] of elements.entries()) {
    if (typeof el?.label !== 'string') continue;
    const text = key(el.label);
    if (text === label) {
      if (anchor) return ambiguous;
      if (!usable(el) || (word(el) && !readRun(elements, index, [label]))) return missing;
      anchor = el;
    } else if (word(el) && text === parts[0]) {
      if (parts.length > 8 || ++runs > 16) return ambiguous;
      const run = anchorRun(elements, index, parts);
      if (!run) continue;
      if (anchor) return ambiguous;
      anchor = run;
    }
  }
  if (!anchor) return missing;
  return named(elements, name, { role, literal: true, relation: { anchor, axis } });
}

export const missing = { reason: 'unresolved-target' } as const;
export const ambiguous = { reason: 'ambiguous-target' } as const;
export const roles = new Map([
  ['button', 'button'], ['按钮', 'button'], ['link', 'link'], ['链接', 'link'],
  ['tab', 'tab'], ['选项卡', 'tab'], ['标签页', 'tab'], ['menu item', 'menu'], ['菜单项', 'menu'], ['menu', 'menu'], ['菜单', 'menu'],
  ['radio button', 'radio'], ['单选按钮', 'radio'], ['input', 'input'], ['input field', 'input'], ['输入框', 'input'],
  ['menu entry', 'menu'], ['text field', 'input'], ['text box', 'input'], ['文本框', 'input'],
  ['icon', 'icon'], ['图标', 'icon'], ['checkbox', 'checkbox'], ['复选框', 'checkbox'],
]);

function roleMatches(el: SnapshotElement, role?: string): boolean {
  if (el.interactive === false) return false;
  if (!role) return true;
  if (role === 'icon') return el.interactive === true && /^(?:button|link|menu|tab|icon)$/.test(el.role);
  return el.role === role;
}

function choose(matches: TargetMatch[], side?: Position): Single {
  if (!matches.length || matches.some(m => !usable(m.element))) return missing;
  if (!side) return matches.length === 1 ? matches[0] : ambiguous;
  if (matches.length < 2 && typeof side === 'string') return missing;
  const first = extreme(matches, side);
  if (!first) return ambiguous;
  return typeof side === 'string' ? first : { ...first, corner: side };
}

// A shortcut is metadata only on a structured menu item with a separate field.
// Keep the original label and geometry in the action and in any ambiguity check.
const shortcut = /^(?:f(?:[1-9]|1\d|2[0-4])|(?:(?:ctrl|control|alt|shift|cmd|meta|win)\+){1,4}(?:[a-z0-9+-]|left|right|up|down|enter|del|delete|backspace|tab|space|home|end|f(?:[1-9]|1\d|2[0-4])))$/i;

export function menuName(el: SnapshotElement): string | undefined {
  if (el.role !== 'menu') return;
  const fields = el.label.trim().split(/\t+| {2,}/);
  if (fields.length === 2 && (shortcut.test(fields[1].trim()) ||
      /^(?:page (?:up|down)|home|end|pgup|pgdn|del(?:ete)?|insert|esc|enter|backspace)$/i.test(fields[1].trim()))) {
    return key(fields[0]);
  }
}

type TargetFilters = {
  role?: string;
  side?: Position;
  literal?: boolean;
  relation?: { anchor: SnapshotElement; axis: Relation };
  requireInteractive?: boolean;
};

export function named(elements: SnapshotElement[], name: string, filters: TargetFilters = {}): Single {
  const { role, side, literal, relation, requireInteractive } = filters;
  if (!name) return missing;
  const parts = name.split(' ');
  const compact = name.replaceAll(' ', '');
  const matches: TargetMatch[] = [];
  let runs = 0;
  for (let i = 0; i < elements.length; i++) {
    const el = elements[i];
    if (typeof el.label !== 'string' || (requireInteractive && el.interactive !== true)) continue;
    const allowed = roleMatches(el, role);
    // A disabled extreme still occupies its position. Filtering it first
    // would silently move "leftmost" to its neighbour.
    if (!allowed && side && !requireInteractive && el.interactive === false && (!role || el.role === role)
        && (key(el.label) === name || menuName(el) === name)) return missing;
    if (!allowed && role !== 'menu') continue;
    const label = key(el.label);
    if (!allowed && !(label === name && menuCaption(elements, el))) continue;
    if (word(el)) {
      if (label === parts[0] && parts.length <= 8) {
        if (++runs > 16) return ambiguous;
        const run = readRun(elements, i, parts);
        if (run) matches.push(parts.length === 1 ? { index: i, element: el } : run);
        continue;
      }
      if (label === name || (!literal && compact.length >= 3 && label.replaceAll(' ', '') === compact)) {
        if (++runs > 16) return ambiguous;
        if (readRun(elements, i, [label])) matches.push({ index: i, element: el });
      }
      continue;
    }
    if (label === name || (el.interactive === true && menuName(el) === name)
        || (!literal && compact.length >= 3 && el.source === 'local'
        && label.replaceAll(' ', '') === compact)) matches.push({ index: i, element: el });
  }
  for (const match of matches) {
    if (word(match.element) && (role === 'menu' || menuCaption(elements,match.element))) match.menuBar = true;
  }
  if (relation) {
    const match = choose(matches.filter(m => usable(m.element) && aligned(m.element, relation.anchor, relation.axis)));
    return 'reason' in match ? match : { ...match, statusEvidence: relation.anchor };
  }
  return choose(matches, side);
}
