import { sameControlToken } from './controlEvidence';
import type { HitTestProbeOutcome } from '../physicalExecution/execProbe';
import type { Bbox } from '../vlm/codec';
import type { UiaPerceptionResult } from './uiaPerception';

type Point = { x: number; y: number };
type Landing = Point & { radius: number };

/** Require the independent point probe to agree with both the role and the exact name. */
export function matchesNativeHit(hit: HitTestProbeOutcome | null | undefined, role: unknown, label: unknown): boolean {
  return hit?.available === true && hit.enabled === true && hit.classification === 'control' &&
    ((role === 'button' && hit.controlType === 'Button') ||
      (role === 'link' && hit.controlType === 'Hyperlink') ||
      (role === 'radio' && hit.controlType === 'RadioButton') ||
      (role === 'checkbox' && hit.controlType === 'CheckBox') ||
      (role === 'tab' && hit.controlType === 'TabItem')) &&
    typeof hit.name === 'string' && !!hit.name.trim() && hit.name.trim() === label;
}

function valid(b: Bbox | null | undefined): b is Bbox {
  return !!b && [b.x0, b.x1, b.y0, b.y1].every(Number.isFinite) && b.x0 < b.x1 && b.y0 < b.y1;
}

function sameRect(a: Bbox | null | undefined, b: Bbox): boolean {
  return valid(a) && valid(b) && a.x0 === b.x0 && a.y0 === b.y0 && a.x1 === b.x1 && a.y1 === b.y1;
}

/** Largest odd square of complete pixel cells inside the target and outside
 * every other interactive rectangle. Coordinates are half open. No z-order
 * inference. Ties prefer proximity to the target center, then top and left. */
function freeLanding(target: Bbox, obstacles: readonly Bbox[]): Landing | null {
  if (!valid(target) || target.x0 < 0 || target.y0 < 0 || target.x1 > 65536 || target.y1 > 65536) return null;
  const left = Math.ceil(target.x0), top = Math.ceil(target.y0);
  const right = Math.floor(target.x1), bottom = Math.floor(target.y1);
  const ox = (target.x0 + target.x1) / 2, oy = (target.y0 + target.y1) / 2;
  const blocked: Bbox[] = [];
  for (const b of obstacles) {
    if (!valid(b)) return null;
    if (b.x0 >= right || b.y0 >= bottom || b.x1 <= left || b.y1 <= top) continue;
    if (blocked.length >= 96) return null;
    blocked.push({ x0: Math.floor(b.x0), x1: Math.ceil(b.x1), y0: Math.floor(b.y0), y1: Math.ceil(b.y1) });
  }
  blocked.sort((a, b) => a.y0 - b.y0);
  const nearest = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi - 1, Math.ceil(v - 0.5)));
  function feasible(r: number): Landing | null {
    const xMin = left + r, xMax = right - r, yMin = top + r, yMax = bottom - r;
    // Within each vertical slab the blocked Y intervals are constant. Only
    // their X boundaries and the projection of the preferred X can win.
    const xs = new Set([nearest(ox, xMin, xMax)]);
    for (const b of blocked) {
      xs.add(b.x0 - r - 1);
      xs.add(b.x1 + r);
    }
    let best: Landing | null = null, distance = Infinity;
    for (const x of xs) {
      if (x < xMin || x >= xMax) continue;
      let start = yMin;
      const gap = (end: number) => {
        if (end <= start) return;
        const y = nearest(oy, start, end);
        const d = (x - ox) ** 2 + (y - oy) ** 2;
        if (!best || d < distance || (d === distance && (y < best.y || (y === best.y && x < best.x)))) {
          distance = d;
          best = { x, y, radius: r };
        }
      };
      for (const b of blocked) {
        if (x < b.x0 - r || x >= b.x1 + r) continue;
        gap(Math.min(yMax, b.y0 - r));
        start = Math.max(start, b.y1 + r);
        if (start >= yMax) break;
      }
      gap(yMax);
    }
    return best;
  }
  let lo = 4, hi = Math.floor((Math.min(right - left, bottom - top) - 1) / 2);
  let best: Landing | null = null;
  while (lo <= hi) {
    const mid = Math.floor((lo + hi) / 2), candidate = feasible(mid);
    if (candidate) { best = candidate; lo = mid + 1; }
    else hi = mid - 1;
  }
  return best;
}

export function nativeLanding(tree: UiaPerceptionResult | null, name: string, width: number, height: number, requestedRole?: string | null) {
  const win = tree?.windowRect;
  if (!tree || !valid(win) || win.x0 < 0 || win.y0 < 0 || win.x1 > width || win.y1 > height ||
      !name || name.length > 40 || tree.elements.length > 4096) return null;
  const disabled = tree.disabledControls ?? [];
  if (disabled.length > 4096) return null;
  const matches = tree.elements.filter(e => e.label === name);
  if (matches.length !== 1 || disabled.some(e => e.label === name)) return null;
  const control = matches[0], b = control.bbox;
  // A generic name never opens a link. Navigation needs an explicit type,
  // a full untruncated name and an instance we can recheck at dispatch.
  const supported = control.role === 'link'
    ? requestedRole === 'link' && name.length < 20 && sameControlToken(control.controlToken, control.controlToken, true)
    : ['button', 'tab', 'checkbox', 'radio'].includes(control.role ?? '');
  if (control.source !== 'uia' || !supported ||
      !Number.isFinite(control.confidence) || control.confidence < 0.8 || !valid(b) ||
      b.x0 < win.x0 || b.y0 < win.y0 || b.x1 > win.x1 || b.y1 > win.y1) return null;
  const obstacles = tree.elements.filter(e => e !== control).concat(disabled).map(e => e.bbox);
  const landing = freeLanding(b, obstacles);
  return landing && { control, win, ...landing };
}

export function sameNativeLanding(
  fresh: ReturnType<typeof nativeLanding>, win: Bbox, bbox: Bbox, role: unknown, point: Point, radius: unknown,
): boolean {
  return !!fresh && sameRect(fresh.win, win) && sameRect(fresh.control.bbox, bbox) &&
    fresh.control.role === role && fresh.x === point.x && fresh.y === point.y && fresh.radius === radius;
}
