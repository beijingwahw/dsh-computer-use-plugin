import { createHash } from 'node:crypto';
import { normalizeTaskSemanticUpdate, type TaskSemanticUpdate } from './semanticUpdates';

export const SEMANTIC_UPDATE_ARBITRATION_LIMITS = Object.freeze({
  maxBatch: 256,
  maxCriteria: 256,
  maxAmendmentsPerUpdate: 256,
  maxInvalidationsPerUpdate: 256,
  maxOperations: 1_024,
  maxReportedConflicts: 16,
});

export type SemanticUpdateArbitrationBlockCode =
  | 'invalid-input'
  | 'invalid-update'
  | 'batch-limit-exceeded'
  | 'criteria-limit-exceeded'
  | 'amendment-limit-exceeded'
  | 'invalidation-limit-exceeded'
  | 'operation-limit-exceeded'
  | 'duplicate-id-conflict'
  | 'seen-id-conflict'
  | 'seen-id-unverified'
  | 'invalid-index'
  | 'stale-base'
  | 'conflicting-base'
  | 'dependency-order';

export interface SemanticUpdateArbitrationConflict {
  code: SemanticUpdateArbitrationBlockCode;
  index: number | null;
  updateDigest: string;
}

export interface SemanticUpdateArbitrationSummary {
  status: 'pass' | 'block';
  reasonCodes: SemanticUpdateArbitrationBlockCode[];
  batchDigest: string;
  criteriaDigest: string;
  resultCriteriaDigest: string | null;
  counts: {
    received: number;
    normalized: number;
    accepted: number;
    acknowledged: number;
    duplicateUpdates: number;
    goalMismatchedUpdates: number;
    seenUpdates: number;
    amendments: number;
    invalidations: number;
  };
  conflicts: SemanticUpdateArbitrationConflict[];
  omittedConflicts: number;
}

export interface SemanticUpdateArbitrationPlan {
  ok: boolean;
  apply: TaskSemanticUpdate[];
  acknowledge: TaskSemanticUpdate[];
  summary: SemanticUpdateArbitrationSummary;
}

export interface SemanticUpdateArbitrationInput {
  goal: string;
  successCriteria: readonly string[];
  updates: readonly unknown[];
  seenIds?: ReadonlySet<string>;
  seenUpdates?: readonly TaskSemanticUpdate[];
  seenDigests?: ReadonlyMap<string, string>;
}

const sha256 = (value: string): string => createHash('sha256').update(value, 'utf8').digest('hex');

function canonicalUpdate(update: TaskSemanticUpdate): string {
  return JSON.stringify({
    id: update.id,
    source: update.source,
    receivedAt: update.receivedAt,
    goal: update.goal,
    text: update.text,
    amendments: (update.amendments ?? []).map(item => ({ index: item.index, from: item.from, to: item.to })),
    invalidate: update.invalidate ?? [],
  });
}

export function digestSemanticUpdate(update: TaskSemanticUpdate): string {
  return sha256(canonicalUpdate(update));
}

function rawDigest(value: unknown): string {
  try {
    const encoded = typeof value === 'string' ? value : JSON.stringify(value);
    return sha256(typeof encoded === 'string' ? encoded : String(value));
  } catch { return sha256(String(value)); }
}

function uniqueCodes(codes: SemanticUpdateArbitrationBlockCode[]): SemanticUpdateArbitrationBlockCode[] {
  return [...new Set(codes)];
}

/**
 * Deterministically preflight a drained semantic-update batch. The host order is
 * authoritative: dependency chains must be delivered in order, and conflicting
 * same-base amendments block the whole batch before any goal, task-state,
 * persistence or acknowledgement mutation occurs.
 */
export function arbitrateSemanticUpdateBatch(input: SemanticUpdateArbitrationInput): SemanticUpdateArbitrationPlan {
  const goal = typeof input?.goal === 'string' ? input.goal : '';
  const criteria = Array.isArray(input?.successCriteria) ? [...input.successCriteria] : [];
  const updates = Array.isArray(input?.updates) ? [...input.updates] : [];
  const seenIds = input?.seenIds ?? new Set<string>();
  const seenUpdates = Array.isArray(input?.seenUpdates) ? input.seenUpdates : [];
  const seenDigests = new Map<string, string>(input?.seenDigests ?? []);
  for (const update of seenUpdates) {
    const normalized = normalizeTaskSemanticUpdate(update);
    if (normalized !== null && !seenDigests.has(normalized.id)) {
      seenDigests.set(normalized.id, digestSemanticUpdate(normalized));
    }
  }

  const criteriaDigest = sha256(JSON.stringify({ goal, successCriteria: criteria }));
  const batchDigest = sha256(JSON.stringify(updates.map(value => {
    const normalized = normalizeTaskSemanticUpdate(value);
    return normalized === null ? { invalid: rawDigest(value) } : { update: canonicalUpdate(normalized) };
  })));
  const codes: SemanticUpdateArbitrationBlockCode[] = [];
  const conflicts: SemanticUpdateArbitrationConflict[] = [];
  let omittedConflicts = 0;
  const conflict = (code: SemanticUpdateArbitrationBlockCode, index: number | null, updateDigest: string): void => {
    codes.push(code);
    if (conflicts.length < SEMANTIC_UPDATE_ARBITRATION_LIMITS.maxReportedConflicts) conflicts.push({ code, index, updateDigest });
    else omittedConflicts++;
  };

  if (goal === '' || criteria.length === 0 || criteria.some(value => typeof value !== 'string' || value.trim() === '')) {
    conflict('invalid-input', null, criteriaDigest);
  }
  if (criteria.length > SEMANTIC_UPDATE_ARBITRATION_LIMITS.maxCriteria) {
    conflict('criteria-limit-exceeded', null, criteriaDigest);
  }
  if (updates.length > SEMANTIC_UPDATE_ARBITRATION_LIMITS.maxBatch) {
    conflict('batch-limit-exceeded', null, batchDigest);
  }

  const normalized: Array<{ update: TaskSemanticUpdate; digest: string; index: number }> = [];
  for (let index = 0; index < updates.length; index++) {
    const update = normalizeTaskSemanticUpdate(updates[index]);
    if (update === null) {
      conflict('invalid-update', index, rawDigest(updates[index]));
      continue;
    }
    const digest = digestSemanticUpdate(update);
    if ((update.amendments?.length ?? 0) > SEMANTIC_UPDATE_ARBITRATION_LIMITS.maxAmendmentsPerUpdate) {
      conflict('amendment-limit-exceeded', index, digest);
    }
    if ((update.invalidate?.length ?? 0) > SEMANTIC_UPDATE_ARBITRATION_LIMITS.maxInvalidationsPerUpdate) {
      conflict('invalidation-limit-exceeded', index, digest);
    }
    normalized.push({ update, digest, index });
  }

  let operations = 0;
  for (const entry of normalized) operations += (entry.update.amendments?.length ?? 0) + (entry.update.invalidate?.length ?? 0);
  if (operations > SEMANTIC_UPDATE_ARBITRATION_LIMITS.maxOperations) {
    conflict('operation-limit-exceeded', null, batchDigest);
  }

  const byId = new Map<string, { update: TaskSemanticUpdate; digest: string; index: number }>();
  const ordered: TaskSemanticUpdate[] = [];
  let duplicateUpdates = 0;
  for (const entry of normalized) {
    const { update, digest, index } = entry;
    const existing = byId.get(update.id);
    if (existing !== undefined) {
      if (existing.digest !== digest) conflict('duplicate-id-conflict', index, digest);
      else duplicateUpdates++;
      continue;
    }
    byId.set(update.id, entry);
    ordered.push(update);
  }

  const acknowledge: TaskSemanticUpdate[] = [];
  const relevant: TaskSemanticUpdate[] = [];
  let goalMismatchedUpdates = 0;
  let seenUpdateCount = 0;
  for (const update of ordered) {
    const digest = digestSemanticUpdate(update);
    if (seenIds.has(update.id)) {
      const known = seenDigests.get(update.id);
      if (known === undefined) conflict('seen-id-unverified', null, digest);
      else if (known !== digest) conflict('seen-id-conflict', null, digest);
      else {
        seenUpdateCount++;
        acknowledge.push(update);
      }
      continue;
    }
    if (update.goal !== goal) {
      goalMismatchedUpdates++;
      acknowledge.push(update);
      continue;
    }
    relevant.push(update);
  }

  const nextCriteria = [...criteria];
  const amendmentHistory = new Map<number, Array<{ from: string; to: string; updateDigest: string }>>();
  let amendments = 0;
  let invalidations = 0;
  for (const update of relevant) {
    const digest = digestSemanticUpdate(update);
    for (const amendment of update.amendments ?? []) {
      amendments++;
      if (!Number.isInteger(amendment.index) || amendment.index < 0 || amendment.index >= nextCriteria.length) {
        conflict('invalid-index', amendment.index, digest);
        continue;
      }
      if (amendment.from !== nextCriteria[amendment.index]) {
        const previous = amendmentHistory.get(amendment.index) ?? [];
        let code: SemanticUpdateArbitrationBlockCode = 'stale-base';
        if (previous.some(item => item.from === amendment.from && item.to !== amendment.to)) code = 'conflicting-base';
        else if (relevant.some(candidate => (candidate.amendments ?? []).some(item =>
          item.index === amendment.index && item.from === nextCriteria[amendment.index] && item.to === amendment.from))) {
          code = 'dependency-order';
        }
        conflict(code, amendment.index, digest);
        continue;
      }
      nextCriteria[amendment.index] = amendment.to;
      const history = amendmentHistory.get(amendment.index) ?? [];
      history.push({ from: amendment.from, to: amendment.to, updateDigest: digest });
      amendmentHistory.set(amendment.index, history);
    }
    for (const index of update.invalidate ?? []) {
      invalidations++;
      if (!Number.isInteger(index) || index < 0 || index >= nextCriteria.length) conflict('invalid-index', index, digest);
    }
  }

  const ok = codes.length === 0;
  const reasonCodes = uniqueCodes(codes);
  const summary: SemanticUpdateArbitrationSummary = {
    status: ok ? 'pass' : 'block',
    reasonCodes,
    batchDigest,
    criteriaDigest,
    resultCriteriaDigest: ok ? sha256(JSON.stringify(nextCriteria)) : null,
    counts: {
      received: updates.length,
      normalized: normalized.length,
      accepted: ok ? relevant.length : 0,
      acknowledged: ok ? acknowledge.length : 0,
      duplicateUpdates,
      goalMismatchedUpdates,
      seenUpdates: seenUpdateCount,
      amendments,
      invalidations,
    },
    conflicts,
    omittedConflicts,
  };
  return {
    ok,
    apply: ok ? relevant : [],
    acknowledge: ok ? acknowledge : [],
    summary,
  };
}
