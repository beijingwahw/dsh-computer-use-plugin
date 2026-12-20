// Deterministic provenance binding for exact journal action ranges.
import { journal, type JournalEntry } from './journal';
import { registerAutonomic } from './autonomic';
import {
  digestMemoryProvenanceContent,
  isMemoryProvenanceBinding,
  memoryProvenanceLedger,
  type MemoryAuthorityDecision,
  type MemoryProvenanceBinding,
} from './memoryProvenance';
import {
  highestSkillRiskTier,
  type SkillProvenanceConfig,
} from './skillProvenance';

export const REPLAY_PROVENANCE_LIMITS = Object.freeze({ maxBindings: 256 });

export type ReplayProvenanceBindReasonCode =
  | 'invalid-range'
  | 'invalid-binding'
  | 'range-digest-mismatch'
  | 'duplicate-binding'
  | 'capacity-exceeded'
  | 'bound';

export interface ReplayProvenanceBindResult {
  ok: boolean;
  reasonCode: ReplayProvenanceBindReasonCode;
  rangeDigest: string | null;
}

export interface ReplayProvenanceAuthorization {
  ok: boolean;
  from: number;
  to: number;
  rangeDigest: string;
  decision: MemoryAuthorityDecision;
}

const bindingsByDigest = new Map<string, MemoryProvenanceBinding>();
const bindingsByRange = new Map<string, { rangeDigest: string; binding: MemoryProvenanceBinding }>();

function rangeKey(from: number, to: number): string {
  return `${from}:${to}`;
}

function validIndex(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}

function rangeEntries(from: number, to: number, entries: readonly JournalEntry[]): JournalEntry[] {
  return entries.slice(from, to + 1);
}

export function journalRangeDigest(from: number, to: number, entries: readonly JournalEntry[] = journal.list()): string {
  if (!validIndex(from) || !validIndex(to) || to < from || to >= entries.length) {
    throw new Error('invalid journal action range');
  }
  const domain = rangeEntries(from, to, entries).map(entry => ({
    hash: entry.hash,
    ts: entry.ts,
    tool: entry.tool,
    args: entry.args,
    status: entry.status,
    effect_detected: entry.effect_detected,
    observe: entry.observe,
    thought: entry.thought,
    reqKey: entry.reqKey,
    scale: entry.scale,
    intent: entry.intent,
    phashCorroborates: entry.phashCorroborates,
    unverifiable: entry.unverifiable,
  }));
  return digestMemoryProvenanceContent({ from, to, entries: domain });
}

export function bindJournalRangeProvenance(
  from: number,
  to: number,
  provenance: MemoryProvenanceBinding,
  entries: readonly JournalEntry[] = journal.list(),
): ReplayProvenanceBindResult {
  let rangeDigest: string | null = null;
  try {
    rangeDigest = journalRangeDigest(from, to, entries);
  } catch {
    return { ok: false, reasonCode: 'invalid-range', rangeDigest: null };
  }
  if (!isMemoryProvenanceBinding(provenance)) {
    return { ok: false, reasonCode: 'invalid-binding', rangeDigest };
  }
  if (provenance.contentDigest !== rangeDigest) {
    return { ok: false, reasonCode: 'range-digest-mismatch', rangeDigest };
  }
  const key = rangeKey(from, to);
  const existing = bindingsByDigest.get(rangeDigest);
  if (existing !== undefined) {
    return existing.nodeId === provenance.nodeId && existing.nodeDigest === provenance.nodeDigest
      ? { ok: true, reasonCode: 'bound', rangeDigest }
      : { ok: false, reasonCode: 'duplicate-binding', rangeDigest };
  }
  const previous = bindingsByRange.get(key);
  if (previous !== undefined && previous.rangeDigest !== rangeDigest) {
    bindingsByDigest.delete(previous.rangeDigest);
  }
  if (bindingsByRange.size >= REPLAY_PROVENANCE_LIMITS.maxBindings) {
    return { ok: false, reasonCode: 'capacity-exceeded', rangeDigest };
  }
  const bound = { ...provenance };
  bindingsByDigest.set(rangeDigest, bound);
  bindingsByRange.set(key, { rangeDigest, binding: bound });
  return { ok: true, reasonCode: 'bound', rangeDigest };
}

export function authorizeJournalReplayProvenance(input: {
  from: number;
  to: number;
  entries?: readonly JournalEntry[];
  config: SkillProvenanceConfig;
}): ReplayProvenanceAuthorization {
  const entries = input.entries ?? journal.list();
  let rangeDigest = '';
  try {
    rangeDigest = journalRangeDigest(input.from, input.to, entries);
  } catch {
    const decision = memoryProvenanceLedger.authorize({
      riskTier: 'destructive',
      memoryReferenced: true,
      uses: [],
    });
    return { ok: false, from: input.from, to: input.to, rangeDigest, decision };
  }
  let binding = bindingsByDigest.get(rangeDigest);
  if (binding === undefined) {
    const previous = bindingsByRange.get(rangeKey(input.from, input.to));
    if (previous !== undefined && previous.rangeDigest !== rangeDigest) {
      binding = { ...previous.binding, contentDigest: rangeDigest };
    }
  }
  const steps = rangeEntries(input.from, input.to, entries).map(entry => ({ tool: entry.tool, args: entry.args ?? {} }));
  const riskTier = highestSkillRiskTier(steps, input.config);
  const decision = memoryProvenanceLedger.authorize({
    riskTier,
    memoryReferenced: true,
    uses: binding === undefined ? [] : [binding],
  });
  return { ok: decision.allowed, from: input.from, to: input.to, rangeDigest, decision };
}

export function replayProvenanceSummary(): { bindings: number; digest: string } {
  const rows = [...bindingsByRange.entries()].sort(([a], [b]) => a.localeCompare(b));
  return {
    bindings: rows.length,
    digest: digestMemoryProvenanceContent(rows),
  };
}

export function resetReplayProvenance(): void {
  bindingsByDigest.clear();
  bindingsByRange.clear();
}

export const resetReplayProvenanceForTests = resetReplayProvenance;

registerAutonomic({
  id: 'replay-provenance',
  order: 65,
  reset: resetReplayProvenance,
  note: '清除 journal 区间来源绑定',
});
