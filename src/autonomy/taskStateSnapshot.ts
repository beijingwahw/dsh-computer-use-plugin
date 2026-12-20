// Shared strict Task State snapshot validation for deterministic autonomy sidecars.
import { isRecord } from '../dialects/recordShape';
import { canonicalJson } from '../dialects/canonical';
import { TaskStateLedger, type TaskStateSnapshot } from './taskState';

/** Validate by canonical round-trip; rejects extra fields and normalization drift. */
export function validateTaskStateSnapshot(value: unknown): TaskStateSnapshot | null {
  if (!isRecord(value)) return null;
  const length = (key: string): number => {
    const rows = value[key];
    return Array.isArray(rows) ? Math.max(1, Math.min(65_536, rows.length)) : 1;
  };
  const validator = new TaskStateLedger({
    now: () => 0,
    maxCriteria: length('criteria'),
    maxConstraints: length('constraints'),
    maxCheckpoints: length('checkpoints'),
    maxFacts: length('facts'),
    maxActions: length('recentActions'),
    maxEvents: length('recentEvents'),
  });
  if (!validator.importSnapshot(value).ok) return null;
  const normalized = validator.snapshot();
  try {
    return canonicalJson(normalized) === canonicalJson(value) ? normalized : null;
  } catch {
    return null;
  }
}
