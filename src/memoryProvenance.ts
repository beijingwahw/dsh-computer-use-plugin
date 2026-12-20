// Deterministic memory provenance and sensitive-action authority.
// Default-off consumer: click_mouse only when autonomyMemoryProvenance is enabled.
import { canonicalDigest as digest } from './contentDigest';
import { exactKeys, isRecord, validDigest } from './dialects/recordShape';
import { canonicalJson } from './dialects/canonical';

export const MEMORY_PROVENANCE_LIMITS = Object.freeze({
  maxRecords: 4_096,
  maxParents: 16,
  maxEvidenceRefs: 16,
  maxIdLength: 128,
  maxEvidenceRefLength: 256,
});

export type MemoryOrigin = 'user' | 'system' | 'tool' | 'agent' | 'external' | 'unknown';
export type MemoryAuthority = 'trusted' | 'unknown' | 'external';
export type MemoryRiskTier = 'benign' | 'sensitive' | 'destructive';
export type MemoryProvenanceReasonCode =
  | 'invalid-record'
  | 'duplicate-record'
  | 'record-not-found'
  | 'parent-not-found'
  | 'capacity-exceeded'
  | 'invalid-memory-use'
  | 'provenance-missing'
  | 'memory-not-found'
  | 'node-digest-mismatch'
  | 'memory-content-mismatch'
  | 'external-ancestry'
  | 'unknown-provenance'
  | 'allowed'
  | 'benign-recall'
  | 'no-memory-use';

export interface MemoryProvenanceInput {
  version: 1;
  id: string;
  origin: MemoryOrigin;
  parents: string[];
  contentDigest: string;
  createdAt: number;
  evidenceRefs: string[];
}

export interface MemoryProvenanceRecord extends MemoryProvenanceInput {
  authority: MemoryAuthority;
  digest: string;
}

export interface MemoryProvenanceBinding {
  nodeId: string;
  nodeDigest: string;
  contentDigest: string;
}

export interface MemoryAuthorityDecision {
  allowed: boolean;
  reasonCode: MemoryProvenanceReasonCode;
  authority: MemoryAuthority;
  checkedUses: number;
  digest: string;
}

export interface MemoryProvenanceSummary {
  records: number;
  trusted: number;
  unknown: number;
  external: number;
  derivations: number;
  registrations: number;
  rejections: number;
  authorizations: number;
  allowed: number;
  blocked: number;
  lastReasonCode: MemoryProvenanceReasonCode | null;
  digest: string;
}

export interface MemoryProvenanceSnapshot {
  version: 1;
  secretSafe: true;
  records: MemoryProvenanceRecord[];
  summary: MemoryProvenanceSummary;
  digest: string;
}

export interface MemoryProvenanceRegisterResult {
  ok: boolean;
  reasonCode?: MemoryProvenanceReasonCode;
  record?: MemoryProvenanceRecord;
}

const ORIGINS = new Set<MemoryOrigin>(['user', 'system', 'tool', 'agent', 'external', 'unknown']);
const RISK_TIERS = new Set<MemoryRiskTier>(['benign', 'sensitive', 'destructive']);
const AUTHORITY_RANK: Record<MemoryAuthority, number> = { trusted: 0, unknown: 1, external: 2 };
const REASON_CODES = new Set<MemoryProvenanceReasonCode>([
  'invalid-record', 'duplicate-record', 'record-not-found', 'parent-not-found',
  'capacity-exceeded', 'invalid-memory-use', 'provenance-missing', 'memory-not-found',
  'node-digest-mismatch', 'memory-content-mismatch', 'external-ancestry',
  'unknown-provenance', 'allowed', 'benign-recall', 'no-memory-use',
]);
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

function validId(value: unknown): value is string {
  return typeof value === 'string' && value.length <= MEMORY_PROVENANCE_LIMITS.maxIdLength && ID_RE.test(value);
}

function validEvidenceRefs(value: unknown): value is string[] {
  return Array.isArray(value) && value.length <= MEMORY_PROVENANCE_LIMITS.maxEvidenceRefs &&
    value.every(item => typeof item === 'string' && item.length > 0 &&
      item.length <= MEMORY_PROVENANCE_LIMITS.maxEvidenceRefLength &&
      item === item.trim() && !/[\u0000-\u001f\u007f]/.test(item)) &&
    new Set(value).size === value.length;
}

export function digestMemoryProvenanceContent(value: unknown): string {
  return digest(value);
}

function ownAuthority(origin: MemoryOrigin): MemoryAuthority {
  if (origin === 'user' || origin === 'system') return 'trusted';
  if (origin === 'external') return 'external';
  return 'unknown';
}

function worstAuthority(values: readonly MemoryAuthority[]): MemoryAuthority {
  let out: MemoryAuthority = 'trusted';
  for (const value of values) {
    if (AUTHORITY_RANK[value] > AUTHORITY_RANK[out]) out = value;
  }
  return out;
}

function validInputFields(value: unknown): value is MemoryProvenanceInput {
  if (!isRecord(value)) return false;
  return value.version === 1 && validId(value.id) && typeof value.origin === 'string' &&
    ORIGINS.has(value.origin as MemoryOrigin) && Array.isArray(value.parents) &&
    value.parents.length <= MEMORY_PROVENANCE_LIMITS.maxParents &&
    value.parents.every(validId) && new Set(value.parents).size === value.parents.length &&
    validDigest(value.contentDigest) && Number.isSafeInteger(value.createdAt) &&
    (value.createdAt as number) >= 0 && validEvidenceRefs(value.evidenceRefs);
}

function validInput(value: unknown): value is MemoryProvenanceInput {
  return isRecord(value) && exactKeys(value, ['version', 'id', 'origin', 'parents', 'contentDigest', 'createdAt', 'evidenceRefs']) &&
    validInputFields(value);
}

export function isMemoryProvenanceBinding(value: unknown): value is MemoryProvenanceBinding {
  return isRecord(value) && exactKeys(value, ['nodeId', 'nodeDigest', 'contentDigest']) &&
    validId(value.nodeId) && validDigest(value.nodeDigest) && validDigest(value.contentDigest);
}

function validStoredRecord(value: unknown): value is MemoryProvenanceRecord {
  if (!validInputFields(value) || !isRecord(value) ||
      !exactKeys(value, ['version', 'id', 'origin', 'parents', 'contentDigest', 'createdAt', 'evidenceRefs', 'authority', 'digest'])) {
    return false;
  }
  return (value.authority === 'trusted' || value.authority === 'unknown' || value.authority === 'external') &&
    validDigest(value.digest);
}

function validSummary(value: unknown): value is MemoryProvenanceSummary {
  if (!isRecord(value) || !exactKeys(value, [
    'records', 'trusted', 'unknown', 'external', 'derivations', 'registrations',
    'rejections', 'authorizations', 'allowed', 'blocked', 'lastReasonCode', 'digest',
  ])) return false;
  const counts = ['records', 'trusted', 'unknown', 'external', 'derivations', 'registrations',
    'rejections', 'authorizations', 'allowed', 'blocked'] as const;
  return counts.every(key => Number.isSafeInteger(value[key]) && (value[key] as number) >= 0) &&
    (value.lastReasonCode === null || (typeof value.lastReasonCode === 'string' &&
      REASON_CODES.has(value.lastReasonCode as MemoryProvenanceReasonCode))) &&
    validDigest(value.digest);
}

export class MemoryProvenanceLedger {
  private readonly records = new Map<string, MemoryProvenanceRecord>();
  private readonly maxRecords: number;
  private registrations = 0;
  private rejections = 0;
  private authorizations = 0;
  private allowed = 0;
  private blocked = 0;
  private lastReasonCode: MemoryProvenanceReasonCode | null = null;

  constructor(options: { maxRecords?: number } = {}) {
    this.maxRecords = typeof options.maxRecords === 'number' && Number.isFinite(options.maxRecords)
      ? Math.min(MEMORY_PROVENANCE_LIMITS.maxRecords, Math.max(1, Math.floor(options.maxRecords)))
      : MEMORY_PROVENANCE_LIMITS.maxRecords;
  }

  register(value: unknown): MemoryProvenanceRegisterResult {
    if (!validInput(value)) return this.reject('invalid-record');
    const existing = this.records.get(value.id);
    if (existing !== undefined) {
      if (existing.digest === digest(value)) return { ok: true, record: existing };
      return this.reject('duplicate-record');
    }
    if (this.records.size >= this.maxRecords) return this.reject('capacity-exceeded');
    const parents: MemoryProvenanceRecord[] = [];
    for (const parentId of value.parents) {
      const parent = this.records.get(parentId);
      if (parent === undefined) return this.reject('parent-not-found');
      parents.push(parent);
    }
    const authority = worstAuthority([ownAuthority(value.origin), ...parents.map(parent => parent.authority)]);
    const record: MemoryProvenanceRecord = { ...value, parents: [...value.parents], evidenceRefs: [...value.evidenceRefs], authority, digest: digest(value) };
    this.records.set(record.id, record);
    this.registrations++;
    return { ok: true, record };
  }

  get(id: string): MemoryProvenanceRecord | null {
    return this.records.get(id) ?? null;
  }

  authorityOf(id: string): MemoryAuthority | null {
    return this.records.get(id)?.authority ?? null;
  }

  authorize(value: unknown): MemoryAuthorityDecision {
    const input = isRecord(value) ? value : {};
    const riskTier = typeof input.riskTier === 'string' ? input.riskTier as MemoryRiskTier : 'destructive';
    const memoryReferenced = input.memoryReferenced === true;
    const usesMalformed = Object.hasOwn(input, 'uses') && !Array.isArray(input.uses);
    const rawUses = Array.isArray(input.uses) ? input.uses : [];
    const validUses = rawUses.every(isMemoryProvenanceBinding);
    let allowed = false;
    let reasonCode: MemoryProvenanceReasonCode;
    let authority: MemoryAuthority = 'trusted';
    let checkedUses = 0;

    if (!RISK_TIERS.has(riskTier)) {
      reasonCode = 'invalid-memory-use';
      authority = 'unknown';
    } else if (riskTier === 'benign') {
      allowed = true;
      reasonCode = memoryReferenced || rawUses.length > 0 ? 'benign-recall' : 'no-memory-use';
      authority = validUses ? worstAuthority(rawUses.map(use => this.records.get(use.nodeId)?.authority ?? 'unknown')) : 'unknown';
      checkedUses = rawUses.length;
    } else if (!memoryReferenced && rawUses.length === 0) {
      allowed = true;
      reasonCode = 'no-memory-use';
    } else if (usesMalformed || !validUses || rawUses.length > MEMORY_PROVENANCE_LIMITS.maxParents) {
      reasonCode = 'invalid-memory-use';
      authority = 'unknown';
    } else if (rawUses.length === 0) {
      reasonCode = 'provenance-missing';
      authority = 'unknown';
    } else {
      const authorities: MemoryAuthority[] = [];
      let mismatch = false;
      let missing = false;
      let nodeMismatch = false;
      for (const use of rawUses as MemoryProvenanceBinding[]) {
        checkedUses++;
        const record = this.records.get(use.nodeId);
        if (record === undefined) { missing = true; continue; }
        authorities.push(record.authority);
        if (record.digest !== use.nodeDigest) nodeMismatch = true;
        if (record.contentDigest !== use.contentDigest) mismatch = true;
      }
      authority = worstAuthority(authorities);
      if (missing) reasonCode = 'memory-not-found';
      else if (nodeMismatch) reasonCode = 'node-digest-mismatch';
      else if (mismatch) reasonCode = 'memory-content-mismatch';
      else if (authority === 'external') reasonCode = 'external-ancestry';
      else if (authority === 'unknown') reasonCode = 'unknown-provenance';
      else { allowed = true; reasonCode = 'allowed'; }
    }

    this.authorizations++;
    if (allowed) this.allowed++;
    else this.blocked++;
    this.lastReasonCode = reasonCode;
    return {
      allowed,
      reasonCode,
      authority,
      checkedUses,
      digest: digest({ riskTier, memoryReferenced, uses: rawUses, allowed, reasonCode, authority }),
    };
  }

  summary(): MemoryProvenanceSummary {
    let trusted = 0;
    let unknown = 0;
    let external = 0;
    let derivations = 0;
    for (const record of this.records.values()) {
      if (record.authority === 'trusted') trusted++;
      else if (record.authority === 'unknown') unknown++;
      else external++;
      if (record.parents.length > 0) derivations++;
    }
    const summary = {
      records: this.records.size, trusted, unknown, external, derivations,
      registrations: this.registrations, rejections: this.rejections,
      authorizations: this.authorizations, allowed: this.allowed, blocked: this.blocked,
      lastReasonCode: this.lastReasonCode,
    };
    return { ...summary, digest: digest(summary) };
  }

  snapshot(): MemoryProvenanceSnapshot {
    const records = [...this.records.values()].sort((a, b) => a.id.localeCompare(b.id));
    const summary = this.summary();
    return {
      version: 1,
      secretSafe: true,
      records,
      summary,
      digest: digest({ version: 1, records, summary }),
    };
  }

  restore(snapshot: unknown): boolean {
    if (!isRecord(snapshot) || snapshot.version !== 1 || snapshot.secretSafe !== true ||
        !Array.isArray(snapshot.records) || snapshot.records.length > this.maxRecords ||
        !validSummary(snapshot.summary) || !validDigest(snapshot.digest)) return false;
    const restored = new Map<string, MemoryProvenanceRecord>();
    for (const raw of snapshot.records) {
      if (!validStoredRecord(raw)) return false;
      if (raw.digest !== digest({
        version: raw.version, id: raw.id, origin: raw.origin, parents: raw.parents,
        contentDigest: raw.contentDigest, createdAt: raw.createdAt, evidenceRefs: raw.evidenceRefs,
      })) return false;
      if (restored.has(raw.id)) return false;
      restored.set(raw.id, { ...raw, parents: [...raw.parents], evidenceRefs: [...raw.evidenceRefs] });
    }
    for (const record of restored.values()) {
      const parents = record.parents.map(id => restored.get(id));
      if (parents.some(parent => parent === undefined)) return false;
      const expected = worstAuthority([ownAuthority(record.origin), ...parents.map(parent => parent!.authority)]);
      if (record.authority !== expected) return false;
    }
    const storedSummary = snapshot.summary;
    const summary = this.summaryFrom(
      restored, storedSummary.registrations, storedSummary.rejections,
      storedSummary.authorizations, storedSummary.allowed, storedSummary.blocked,
      storedSummary.lastReasonCode,
    );
    if (canonicalJson(summary) !== canonicalJson(storedSummary)) return false;
    const sortedRecords = [...restored.values()].sort((a, b) => a.id.localeCompare(b.id));
    if (digest({ version: 1, records: sortedRecords, summary }) !== snapshot.digest) return false;
    this.records.clear();
    for (const [id, record] of restored) this.records.set(id, record);
    this.registrations = storedSummary.registrations;
    this.rejections = storedSummary.rejections;
    this.authorizations = storedSummary.authorizations;
    this.allowed = storedSummary.allowed;
    this.blocked = storedSummary.blocked;
    this.lastReasonCode = storedSummary.lastReasonCode;
    return true;
  }

  reset(): void {
    this.records.clear();
    this.registrations = 0;
    this.rejections = 0;
    this.authorizations = 0;
    this.allowed = 0;
    this.blocked = 0;
    this.lastReasonCode = null;
  }

  private reject(reasonCode: MemoryProvenanceReasonCode): MemoryProvenanceRegisterResult {
    this.rejections++;
    this.lastReasonCode = reasonCode;
    return { ok: false, reasonCode };
  }

  private summaryFrom(
    records: ReadonlyMap<string, MemoryProvenanceRecord>,
    registrations: number,
    rejections: number,
    authorizations: number,
    allowed: number,
    blocked: number,
    lastReasonCode: MemoryProvenanceReasonCode | null,
  ): MemoryProvenanceSummary {
    let trusted = 0;
    let unknown = 0;
    let external = 0;
    let derivations = 0;
    for (const record of records.values()) {
      if (record.authority === 'trusted') trusted++;
      else if (record.authority === 'unknown') unknown++;
      else external++;
      if (record.parents.length > 0) derivations++;
    }
    const summary = { records: records.size, trusted, unknown, external, derivations, registrations, rejections, authorizations, allowed, blocked, lastReasonCode };
    return { ...summary, digest: digest(summary) };
  }
}

export function verifyMemoryProvenanceSnapshot(snapshot: unknown): boolean {
  const ledger = new MemoryProvenanceLedger({ maxRecords: MEMORY_PROVENANCE_LIMITS.maxRecords });
  return ledger.restore(snapshot);
}

export const memoryProvenanceLedger = new MemoryProvenanceLedger();

export function resetMemoryProvenance(): void {
  memoryProvenanceLedger.reset();
}

export const resetMemoryProvenanceForTests = resetMemoryProvenance;
