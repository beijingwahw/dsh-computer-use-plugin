import { normalizeWs } from '../dialects/tokenizer';
import { disabledLanding } from './disabledControls';
import type { PolicyAction } from './policyEngine';
import type { SnapshotElement, WorldSnapshot } from './worldSnapshot';
import type { WorkflowStageRecoveryAction } from './workflowStageGraph';

type Binding = { target?: PolicyAction['target']; identity: string | null };
const labelKey = (value: unknown) => normalizeWs(value).normalize('NFC');

function inside(low: number, point: number, high: number, extent?: number): boolean {
  return Number.isFinite(low) && Number.isFinite(point) && Number.isFinite(high) &&
    0 <= low && low <= point && point < high &&
    (extent === undefined || (Number.isSafeInteger(extent) && high <= extent));
}

function sameSpot(a: SnapshotElement, b: SnapshotElement): boolean {
  return a.bbox.x0 === b.bbox.x0 && a.bbox.x1 === b.bbox.x1 &&
    a.bbox.y0 === b.bbox.y0 && a.bbox.y1 === b.bbox.y1 &&
    a.center.x === b.center.x && a.center.y === b.center.y;
}

const rank = (e: SnapshotElement) => e.source === 'local' ? 2 : e.source === 'fusion' ? 1 : 0;
function preferred(a: SnapshotElement, b: SnapshotElement): boolean {
  return (rank(a) - rank(b) || Number(a.interactive === true) - Number(b.interactive === true) ||
    (a.confidence ?? 0) - (b.confidence ?? 0)) > 0;
}

/** The action and its pending identity must come from the same observation. */
export function resolveRecoveryTarget(snapshot: WorldSnapshot, recovery: WorkflowStageRecoveryAction): Binding | null {
  if (recovery.kind === 'hotkey') return { identity: null };
  if (recovery.kind === 'type' && recovery.role !== undefined && recovery.role !== 'input') return null;
  const role = recovery.kind === 'type' ? 'input' : recovery.role;
  const key = labelKey(recovery.label);
  if (!/[\p{L}\p{N}]/u.test(key) || !Array.isArray(snapshot.elements)) return null;
  const { width, height } = snapshot;
  let best: SnapshotElement | undefined;
  for (const el of snapshot.elements) {
    if (!el || (role !== undefined && el.role !== role) || labelKey(el.label) !== key) continue;
    const { bbox, center } = el;
    // Contradictory or malformed namesakes cannot be ranked away.
    if (el.interactive === false || typeof el.role !== 'string' || !el.role.trim() || !bbox || !center ||
        !inside(bbox.x0, center.x, bbox.x1, width) || !inside(bbox.y0, center.y, bbox.y1, height) ||
        (best && !sameSpot(best, el))) return null;
    if (!best || preferred(el, best)) best = el;
  }
  if (!best) return null;
  const { bbox: { x0, y0, x1, y1 }, center: { x, y }, label } = best;
  if (width !== undefined && height !== undefined && disabledLanding(snapshot, x / width, y / height, snapshot)) return null;
  return {
    target: { bbox: { x0, y0, x1, y1 }, center: { x, y }, label },
    identity: JSON.stringify([best.role, label, [x0, y0, x1, y1, x, y]]),
  };
}
