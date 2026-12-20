import { isCanonicalNativeWindowId, type UIElement, type ListWindowsResult, type UiTreeResult } from '../physicalExecution/contracts';
import type { Bbox } from '../vlm/codec';
import type { LocalElement } from '../vlm/arbitration';
import type { RuntimeWord } from './runtime.types';
import { captionKey, readRun } from './ocrCaption';
import { disabledCaption } from './disabledControls';
import type { SnapshotElement } from './worldSnapshot';

export interface UiaPerceptionResult {
  /** Raw L1 labels are obstacles and anchors only, never policy actions. */
  fieldLayout?: import('./fieldRelations').FieldLayout;
  elements: LocalElement[];
  /** Disabled controls are obstacles only. Never expose them as click candidates. */
  disabledControls?: LocalElement[];
  windowRect: Bbox | null;
}

export type UiaPerceptionPayload = UiaPerceptionResult | LocalElement[] | null;

export function normalizeUiaPerceptionPayload(
  payload: UiaPerceptionPayload | undefined,
): UiaPerceptionResult | null {
  if (payload === null || payload === undefined) return null;
  if (Array.isArray(payload)) return { elements: payload, windowRect: null };
  if (Array.isArray(payload.elements)) {
    return {
      elements: payload.elements,
      ...(payload.fieldLayout ? { fieldLayout: payload.fieldLayout } : {}),
      ...(payload.disabledControls ? { disabledControls: payload.disabledControls } : {}),
      windowRect: validBbox(payload.windowRect) ? payload.windowRect : null,
    };
  }
  return null;
}

const UIA_INTERACTIVE_ROLES: Readonly<Record<string, string>> = {
  edit: 'input',
  document: 'input',
  button: 'button',
  hyperlink: 'link',
  combobox: 'select',
  checkbox: 'checkbox',
  radiobutton: 'radio',
  tabitem: 'tab',
  menuitem: 'menu',
  listitem: 'listitem',
  treeitem: 'treeitem',
};

const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const clamp01 = (value: number): number => Math.max(0, Math.min(1, value));
const pixel = (value: number): number => Math.round(value * 1_000_000) / 1_000_000;

function validBbox(bbox: Bbox | null | undefined): bbox is Bbox {
  return !!bbox && finite(bbox.x0) && finite(bbox.y0) && finite(bbox.x1) && finite(bbox.y1)
    && bbox.x1 > bbox.x0 && bbox.y1 > bbox.y0;
}

function normalizedRectToBbox(
  rect: UIElement['rect'] | null | undefined,
  width: number,
  height: number,
): Bbox | null {
  if (!rect || !finite(rect.x) || !finite(rect.y) || !finite(rect.width) || !finite(rect.height)) return null;
  if (rect.width <= 0 || rect.height <= 0) return null;
  const bbox: Bbox = {
    x0: pixel(clamp01(rect.x) * width),
    y0: pixel(clamp01(rect.y) * height),
    x1: pixel(clamp01(rect.x + rect.width) * width),
    y1: pixel(clamp01(rect.y + rect.height) * height),
  };
  return validBbox(bbox) ? bbox : null;
}

function intersectionArea(a: Bbox, b: Bbox): number {
  const width = Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0));
  const height = Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0));
  return width * height;
}

const MAX_UIA_OCR_AREA_RATIO = 16;

function covers(uiaBbox: Bbox, ocrBbox: Bbox): boolean {
  const uiaArea = Math.max(0, uiaBbox.x1 - uiaBbox.x0) * Math.max(0, uiaBbox.y1 - uiaBbox.y0);
  const ocrArea = Math.max(0, ocrBbox.x1 - ocrBbox.x0) * Math.max(0, ocrBbox.y1 - ocrBbox.y0);
  return ocrArea > 0 && intersectionArea(uiaBbox, ocrBbox) / ocrArea >= 0.6
    && uiaArea <= ocrArea * MAX_UIA_OCR_AREA_RATIO;
}

/** Extract the first valid root window rectangle from a scoped UIA tree. */
export function uiaWindowRectFromTree(
  elements: readonly UIElement[] | null | undefined,
  width: number,
  height: number,
): Bbox | null {
  if (!Array.isArray(elements) || !finite(width) || !finite(height) || width <= 0 || height <= 0) return null;
  for (const element of elements) {
    if (!element || element.role !== 'window') continue;
    const bbox = normalizedRectToBbox(element.rect, width, height);
    if (bbox) return bbox;
  }
  return null;
}

/** A private dialog can be exposed as Pane. Accept only the root of the
 * scoped response and require exact, independent HWND bounds for that case. */
export async function fieldWindowRect(
  tree: UiTreeResult, width: number, height: number, id: string,
  inventory: () => Promise<ListWindowsResult>,
): Promise<Bbox | null> {
  const root = tree.elements[0];
  if (tree.fault || tree.funnel_depth !== 'L1' || tree.l3_invoked !== false ||
      !isCanonicalNativeWindowId(id) || !id.startsWith('win32:') || !root ||
      root.state !== 'enabled' || tree.elements.some(e => e.source !== 'L1-tree')) return null;
  if (root.role === 'window') return uiaWindowRectFromTree([root], width, height);
  if (root.role !== 'pane') return null;
  const b = uiaWindowRectFromTree([{ ...root, role: 'window' }], width, height);
  if (!b || root.rect.x < 0 || root.rect.y < 0 || root.rect.x + root.rect.width > 1 + 1e-9 ||
      root.rect.y + root.rect.height > 1 + 1e-9) return null;
  try {
    const windows = (await inventory()).windows.filter(w => w.window_id === id);
    const r = windows[0]?.rect;
    if (windows.length === 1 && windows[0].surface === 'host:0' && r && b.x0 === r.x &&
        b.y0 === r.y && b.x1 === r.x + r.width && b.y1 === r.y + r.height) return b;
  } catch { /* Unavailable inventory cannot authorize a Pane. */ }
  return null;
}

/** Keep OCR words whose centers are inside the exact UIA window rectangle. */
export function scopeOcrWordsToUiaWindow(
  words: readonly RuntimeWord[] | null | undefined,
  windowRect: Bbox | null | undefined,
): { words: RuntimeWord[]; filtered: number } {
  const list: RuntimeWord[] = Array.isArray(words) ? [...words] : [];
  if (!validBbox(windowRect)) return { words: list, filtered: 0 };
  const scoped = list.filter(word => {
    const bbox = word?.bbox;
    if (!validBbox(bbox)) return false;
    const cx = (bbox.x0 + bbox.x1) / 2;
    const cy = (bbox.y0 + bbox.y1) / 2;
    return cx >= windowRect.x0 && cx <= windowRect.x1
      && cy >= windowRect.y0 && cy <= windowRect.y1;
  });
  return { words: scoped, filtered: list.length - scoped.length };
}

/** Retain raw Edit and Text geometry separately. Documents, OCR donors and
 * contextual captions do not become editable targets through role coercion. */
export function fieldLayoutFromTree(
  elements: readonly UIElement[], width: number, height: number,
): UiaPerceptionResult['fieldLayout'] {
  if (!Array.isArray(elements) || elements.length > 4096 || width <= 0 || height <= 0) return undefined;
  const result: NonNullable<UiaPerceptionResult['fieldLayout']> = { labels: [], edits: [] };
  for (const e of elements) {
    if (!e || e.source !== 'L1-tree') return undefined;
    if (e.role !== 'text' && e.role !== 'edit') continue;
    const bbox = normalizedRectToBbox(e.rect, width, height);
    if (!bbox || typeof e.name !== 'string') return undefined;
    const target = e.role === 'text' ? result.labels : result.edits;
    target.push({ name: e.name, bbox, enabled: e.state === 'enabled' });
  }
  return result;
}

/** Convert normalized Windows UIA rectangles into the autonomy pixel-bbox dialect. */
export function uiaElementsFromTree(
  elements: readonly UIElement[] | null | undefined,
  width: number,
  height: number,
  disabledOnly = false,
): LocalElement[] {
  if (!Array.isArray(elements) || !finite(width) || !finite(height) || width <= 0 || height <= 0) return [];
  const out: LocalElement[] = [];
  for (const element of elements) {
    if (!element || (element.state === 'disabled') !== disabledOnly) continue;
    const role = UIA_INTERACTIVE_ROLES[element.role];
    if (!role) continue;
    const bbox = normalizedRectToBbox(element.rect, width, height);
    if (!bbox) continue;
    out.push({
      label: typeof element.name === 'string' ? element.name.trim() : '',
      role,
      bbox,
      ...(element.source === 'L1-tree' && element.control_token !== undefined
        ? { controlToken: element.control_token } : {}),
      ...(role === 'tab' && element.source === 'L1-tree' && typeof element.selected === 'boolean'
        ? { selected: element.selected } : {}),
      ...(role === 'radio' && element.source === 'L1-tree' && typeof element.selected === 'boolean'
        ? { checked: element.selected } : {}),
      ...(role === 'checkbox' && element.source === 'L1-tree' &&
          (element.state === 'checked' || element.state === 'unchecked')
        ? { checked: element.state === 'checked' } : {}),
      confidence: 0.98,
      source: 'uia',
    });
  }
  return out;
}

/** Never turn one high-confidence word in a longer caption into a target. */
function coveredCaption(words: LocalElement[], role?: string): string {
  if (!words.length || words.length > 8 || words.some(w =>
    typeof w.label !== 'string' || !w.label.trim() ||
    (w.role && w.role !== 'unknown' && w.role !== 'text' && w.role !== role))) return '';
  if (words.length === 1) return words[0].label;
  const ordered: SnapshotElement[] = words.sort((a, b) => a.bbox.x0 - b.bbox.x0)
    .map(({ label, confidence, bbox }) => ({
      label: label.trim(), confidence, bbox, source: 'local', role: 'unknown', interactive: null,
      center: { x: (bbox.x0 + bbox.x1) / 2, y: (bbox.y0 + bbox.y1) / 2 },
    }));
  const parts = ordered.map(word => captionKey(word.label));
  return readRun(ordered, 0, parts) ? ordered.map(word => word.label).join(' ') : '';
}

/** A covered caption belongs to at most one control. An overlap between
 * controls makes the donor ambiguous, regardless of enumeration order. */
export function mergeUiaAndOcrElements(
  uiaElements: readonly LocalElement[] | null | undefined,
  ocrElements: readonly LocalElement[] | null | undefined,
  obstacles: readonly Bbox[] = [],
): LocalElement[] {
  const uiaList = Array.isArray(uiaElements)
    ? uiaElements.filter(e => e && validBbox(e.bbox)).map(e => ({ ...e, source: 'uia' as const }))
    : [];
  const ocrList = Array.isArray(ocrElements)
    ? ocrElements.filter(e => e && validBbox(e.bbox)).map(e => ({ ...e, source: 'ocr' as const }))
    : [];
  const owners = new Map<LocalElement, LocalElement>();
  const disabled = new Set(obstacles.length ? ocrList.filter(word => disabledCaption(obstacles, word.bbox)) : []);
  const ambiguous = new Set<LocalElement>();
  const donors = new Map<LocalElement, LocalElement[]>();
  for (const uia of uiaList) {
    const words: LocalElement[] = [];
    for (const word of ocrList) {
      if (!covers(uia.bbox, word.bbox)) continue;
      if (disabled.has(word)) {
        ambiguous.add(uia);
        continue;
      }
      const prior = owners.get(word);
      if (prior) ambiguous.add(prior);
      if (prior !== undefined) ambiguous.add(uia);
      owners.set(word, uia);
      words.push(word);
    }
    donors.set(uia, words);
  }
  const merged: LocalElement[] = [];
  for (const uia of uiaList) {
    let label = typeof uia.label === 'string' ? uia.label : '';
    if (!label.trim() && !ambiguous.has(uia)) label = coveredCaption(donors.get(uia)!, uia.role);
    merged.push({ ...uia, label, role: uia.role ?? 'unknown' });
  }
  for (const word of ocrList) if (!owners.has(word)) merged.push(word);
  return merged;
}

export type LocalGroundingSufficiencyReason =
  | 'sufficient'
  | 'invalid-frame'
  | 'no-candidates'
  | 'candidate-overflow'
  | 'duplicate-candidate'
  | 'no-local-evidence'
  | 'local-overflow'
  | 'unnamed-local'
  | 'extra-local'
  | 'missing-candidate'
  | 'ambiguous-local'
  | 'missing-role'
  | 'invalid-box'
  | 'out-of-bounds'
  | 'low-confidence';

export interface LocalGroundingSufficiencyReport {
  candidateLabelCount: number;
  uniqueLocalLabelCount: number;
  coveredLocalLabelCount: number;
  sufficient: boolean;
  reasonCodes: LocalGroundingSufficiencyReason[];
}

/**
 * Decide whether exact-window UIA evidence is complete enough to omit the
 * initial VLM grounding pass. OCR never satisfies this gate; ambiguity,
 * unnamed controls, extra controls, malformed geometry, and low confidence
 * all fail closed to the existing VLM path.
 */
export function assessLocalGroundingSufficiency(input: {
  candidateLabels: readonly string[];
  localElements: readonly LocalElement[];
  width: number;
  height: number;
}): LocalGroundingSufficiencyReport {
  const reasons = new Set<LocalGroundingSufficiencyReason>();
  const frameValid = finite(input.width) && finite(input.height) && input.width > 0 && input.height > 0;
  if (!frameValid) reasons.add('invalid-frame');

  const fold = (value: unknown): string => typeof value === 'string'
    ? value.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim()
    : '';
  const candidateKeys = new Set<string>();
  const rawCandidates = Array.isArray(input.candidateLabels) ? input.candidateLabels : [];
  if (rawCandidates.length > 32) reasons.add('candidate-overflow');
  for (const raw of rawCandidates.slice(0, 32)) {
    const key = fold(raw);
    if (key === '') continue;
    if (candidateKeys.has(key)) reasons.add('duplicate-candidate');
    candidateKeys.add(key);
  }
  if (candidateKeys.size === 0) reasons.add('no-candidates');

  const rawLocal = Array.isArray(input.localElements) ? input.localElements : [];
  if (rawLocal.length > 128) reasons.add('local-overflow');
  const uiaElements = rawLocal.slice(0, 128).filter(element => element?.source === 'uia');
  if (uiaElements.length === 0) reasons.add('no-local-evidence');

  const counts = new Map<string, number>();
  let coveredLocalLabelCount = 0;
  for (const element of uiaElements) {
    const key = fold(element.label);
    if (key === '') {
      reasons.add('unnamed-local');
    } else if (!candidateKeys.has(key)) {
      reasons.add('extra-local');
    } else {
      coveredLocalLabelCount++;
    }
    counts.set(key, (counts.get(key) ?? 0) + 1);
    if (typeof element.role !== 'string' || element.role.trim() === '') reasons.add('missing-role');
    if (!validBbox(element.bbox)) {
      reasons.add('invalid-box');
    } else if (frameValid && (
      element.bbox.x0 < 0 || element.bbox.y0 < 0
      || element.bbox.x1 > input.width || element.bbox.y1 > input.height
    )) {
      reasons.add('out-of-bounds');
    }
    if (!finite(element.confidence) || element.confidence < 0.9) reasons.add('low-confidence');
  }
  for (const count of counts.values()) if (count > 1) reasons.add('ambiguous-local');
  for (const key of candidateKeys) if ((counts.get(key) ?? 0) === 0) reasons.add('missing-candidate');

  const uniqueLocalLabelCount = [...candidateKeys].filter(key => counts.get(key) === 1).length;
  const sufficient = reasons.size === 0;
  if (sufficient) reasons.add('sufficient');
  return {
    candidateLabelCount: candidateKeys.size,
    uniqueLocalLabelCount,
    coveredLocalLabelCount,
    sufficient,
    reasonCodes: [...reasons].sort(),
  };
}
