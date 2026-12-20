export interface SemanticCriterionAmendment {
  index: number;
  from: string;
  to: string;
}

export interface TaskSemanticUpdate {
  id: string;
  source: string;
  receivedAt: number;
  goal: string;
  text: string;
  amendments?: SemanticCriterionAmendment[];
  invalidate?: number[];
}

export interface SemanticUpdatePort {
  /** Opt in only when a cancelled pull leaves unacknowledged items available. */
  readonly replayableDrain?: true;
  drain(pilotId?: string): unknown[] | Promise<unknown[]>;
  acknowledge?(update: TaskSemanticUpdate, pilotId?: string): void | Promise<void>;
}

const text = (value: unknown, max: number): string | null =>
  typeof value === 'string' && value.trim() !== '' && value.length <= max ? value.trim() : null;

const exactText = (value: unknown, max: number): string | null =>
  typeof value === 'string' && value.trim() !== '' && value.length <= max ? value : null;

export function normalizeTaskSemanticUpdate(value: unknown): TaskSemanticUpdate | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  const id = text(raw.id, 128);
  const source = text(raw.source, 80);
  const goal = exactText(raw.goal, 2000);
  const body = text(raw.text, 4000);
  if (id === null || source === null || goal === null || body === null) return null;
  if (typeof raw.receivedAt !== 'number' || !Number.isSafeInteger(raw.receivedAt) || raw.receivedAt < 0) return null;
  if (raw.amendments !== undefined && !Array.isArray(raw.amendments)) return null;
  if (raw.invalidate !== undefined && !Array.isArray(raw.invalidate)) return null;
  const amendments: SemanticCriterionAmendment[] = [];
  const indices = new Set<number>();
  for (const item of (raw.amendments ?? []) as unknown[]) {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) return null;
    const a = item as Record<string, unknown>;
    const from = exactText(a.from, 2000);
    const to = text(a.to, 2000);
    if (!Number.isInteger(a.index) || (a.index as number) < 0 || from === null || to === null) return null;
    const index = a.index as number;
    if (indices.has(index)) return null;
    indices.add(index);
    amendments.push({ index, from, to });
  }
  const invalidate: number[] = [];
  for (const index of (raw.invalidate ?? []) as unknown[]) {
    if (!Number.isInteger(index) || (index as number) < 0 || indices.has(index as number)) return null;
    indices.add(index as number);
    invalidate.push(index as number);
  }
  if (amendments.length === 0 && invalidate.length === 0) return null;
  return {
    id, source, goal, text: body, receivedAt: raw.receivedAt,
    ...(amendments.length > 0 ? { amendments } : {}),
    ...(invalidate.length > 0 ? { invalidate } : {}),
  };
}
