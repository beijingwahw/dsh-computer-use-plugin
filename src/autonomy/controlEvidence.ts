import type { LocalElement } from '../vlm/arbitration';
import type { UiaPerceptionResult } from './uiaPerception';
import type { WorldSnapshot } from './worldSnapshot';

type Evidence = {
  token: string;
  criterion: string;
  windowId: string;
  x: number;
  y: number;
  current(): boolean;
  accepts(tree: UiaPerceptionResult): boolean;
};

// Keep the native token and the original visual point out of action logs,
// prompts and replayable plans. Only the live perception can supply evidence.
const evidence = new WeakMap<WorldSnapshot, Evidence>();

export function boundControl(snapshot?: WorldSnapshot | null): Evidence | undefined {
  return snapshot ? evidence.get(snapshot) : undefined;
}

export function sameControlToken(a: unknown, b: unknown, required = false): boolean {
  if (a === undefined && b === undefined) return !required;
  return typeof a === 'string' && /^[0-9a-f]{64}$/.test(a) && a === b;
}

export function bindControl(
  snapshot: WorldSnapshot, criterion: string, control: LocalElement,
  fresh: LocalElement | undefined, windowId: string | undefined,
  point: { x: number; y: number }, required: boolean,
  current: Evidence['current'], accepts: Evidence['accepts'],
): boolean {
  if (!fresh || !sameControlToken(control.controlToken, fresh.controlToken, required)) return false;
  const token = control.controlToken;
  if (!token) return !evidence.has(snapshot);
  if (!windowId || !current()) return false;
  evidence.set(snapshot, { token, windowId, criterion, ...point, current, accepts });
  return true;
}
