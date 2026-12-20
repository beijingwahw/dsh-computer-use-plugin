// Deterministic memory provenance and sensitive-action authority.
// Default-off consumer: click_mouse only when autonomyMemoryProvenance is enabled.
import { canonicalDigest as digest } from './contentDigest.js';
import { exactKeys, isRecord, validDigest } from './dialects/recordShape.js';
import { canonicalJson } from './dialects/canonical.js';
export const MEMORY_PROVENANCE_LIMITS = Object.freeze({
    maxRecords: 4096,
    maxParents: 16,
    maxEvidenceRefs: 16,
    maxIdLength: 128,
    maxEvidenceRefLength: 256,
});
const ORIGINS = new Set(['user', 'system', 'tool', 'agent', 'external', 'unknown']);
const RISK_TIERS = new Set(['benign', 'sensitive', 'destructive']);
const AUTHORITY_RANK = { trusted: 0, unknown: 1, external: 2 };
const REASON_CODES = new Set([
    'invalid-record', 'duplicate-record', 'record-not-found', 'parent-not-found',
    'capacity-exceeded', 'invalid-memory-use', 'provenance-missing', 'memory-not-found',
    'node-digest-mismatch', 'memory-content-mismatch', 'external-ancestry',
    'unknown-provenance', 'allowed', 'benign-recall', 'no-memory-use',
]);
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
function validId(value) {
    return typeof value === 'string' && value.length <= MEMORY_PROVENANCE_LIMITS.maxIdLength && ID_RE.test(value);
}
function validEvidenceRefs(value) {
    return Array.isArray(value) && value.length <= MEMORY_PROVENANCE_LIMITS.maxEvidenceRefs &&
        value.every(item => typeof item === 'string' && item.length > 0 &&
            item.length <= MEMORY_PROVENANCE_LIMITS.maxEvidenceRefLength &&
            item === item.trim() && !/[\u0000-\u001f\u007f]/.test(item)) &&
        new Set(value).size === value.length;
}
export function digestMemoryProvenanceContent(value) {
    return digest(value);
}
function ownAuthority(origin) {
    if (origin === 'user' || origin === 'system')
        return 'trusted';
    if (origin === 'external')
        return 'external';
    return 'unknown';
}
function worstAuthority(values) {
    let out = 'trusted';
    for (const value of values) {
        if (AUTHORITY_RANK[value] > AUTHORITY_RANK[out])
            out = value;
    }
    return out;
}
function validInputFields(value) {
    if (!isRecord(value))
        return false;
    return value.version === 1 && validId(value.id) && typeof value.origin === 'string' &&
        ORIGINS.has(value.origin) && Array.isArray(value.parents) &&
        value.parents.length <= MEMORY_PROVENANCE_LIMITS.maxParents &&
        value.parents.every(validId) && new Set(value.parents).size === value.parents.length &&
        validDigest(value.contentDigest) && Number.isSafeInteger(value.createdAt) &&
        value.createdAt >= 0 && validEvidenceRefs(value.evidenceRefs);
}
function validInput(value) {
    return isRecord(value) && exactKeys(value, ['version', 'id', 'origin', 'parents', 'contentDigest', 'createdAt', 'evidenceRefs']) &&
        validInputFields(value);
}
export function isMemoryProvenanceBinding(value) {
    return isRecord(value) && exactKeys(value, ['nodeId', 'nodeDigest', 'contentDigest']) &&
        validId(value.nodeId) && validDigest(value.nodeDigest) && validDigest(value.contentDigest);
}
function validStoredRecord(value) {
    if (!validInputFields(value) || !isRecord(value) ||
        !exactKeys(value, ['version', 'id', 'origin', 'parents', 'contentDigest', 'createdAt', 'evidenceRefs', 'authority', 'digest'])) {
        return false;
    }
    return (value.authority === 'trusted' || value.authority === 'unknown' || value.authority === 'external') &&
        validDigest(value.digest);
}
function validSummary(value) {
    if (!isRecord(value) || !exactKeys(value, [
        'records', 'trusted', 'unknown', 'external', 'derivations', 'registrations',
        'rejections', 'authorizations', 'allowed', 'blocked', 'lastReasonCode', 'digest',
    ]))
        return false;
    const counts = ['records', 'trusted', 'unknown', 'external', 'derivations', 'registrations',
        'rejections', 'authorizations', 'allowed', 'blocked'];
    return counts.every(key => Number.isSafeInteger(value[key]) && value[key] >= 0) &&
        (value.lastReasonCode === null || (typeof value.lastReasonCode === 'string' &&
            REASON_CODES.has(value.lastReasonCode))) &&
        validDigest(value.digest);
}
export class MemoryProvenanceLedger {
    records = new Map();
    maxRecords;
    registrations = 0;
    rejections = 0;
    authorizations = 0;
    allowed = 0;
    blocked = 0;
    lastReasonCode = null;
    constructor(options = {}) {
        this.maxRecords = typeof options.maxRecords === 'number' && Number.isFinite(options.maxRecords)
            ? Math.min(MEMORY_PROVENANCE_LIMITS.maxRecords, Math.max(1, Math.floor(options.maxRecords)))
            : MEMORY_PROVENANCE_LIMITS.maxRecords;
    }
    register(value) {
        if (!validInput(value))
            return this.reject('invalid-record');
        const existing = this.records.get(value.id);
        if (existing !== undefined) {
            if (existing.digest === digest(value))
                return { ok: true, record: existing };
            return this.reject('duplicate-record');
        }
        if (this.records.size >= this.maxRecords)
            return this.reject('capacity-exceeded');
        const parents = [];
        for (const parentId of value.parents) {
            const parent = this.records.get(parentId);
            if (parent === undefined)
                return this.reject('parent-not-found');
            parents.push(parent);
        }
        const authority = worstAuthority([ownAuthority(value.origin), ...parents.map(parent => parent.authority)]);
        const record = { ...value, parents: [...value.parents], evidenceRefs: [...value.evidenceRefs], authority, digest: digest(value) };
        this.records.set(record.id, record);
        this.registrations++;
        return { ok: true, record };
    }
    get(id) {
        return this.records.get(id) ?? null;
    }
    authorityOf(id) {
        return this.records.get(id)?.authority ?? null;
    }
    authorize(value) {
        const input = isRecord(value) ? value : {};
        const riskTier = typeof input.riskTier === 'string' ? input.riskTier : 'destructive';
        const memoryReferenced = input.memoryReferenced === true;
        const usesMalformed = Object.hasOwn(input, 'uses') && !Array.isArray(input.uses);
        const rawUses = Array.isArray(input.uses) ? input.uses : [];
        const validUses = rawUses.every(isMemoryProvenanceBinding);
        let allowed = false;
        let reasonCode;
        let authority = 'trusted';
        let checkedUses = 0;
        if (!RISK_TIERS.has(riskTier)) {
            reasonCode = 'invalid-memory-use';
            authority = 'unknown';
        }
        else if (riskTier === 'benign') {
            allowed = true;
            reasonCode = memoryReferenced || rawUses.length > 0 ? 'benign-recall' : 'no-memory-use';
            authority = validUses ? worstAuthority(rawUses.map(use => this.records.get(use.nodeId)?.authority ?? 'unknown')) : 'unknown';
            checkedUses = rawUses.length;
        }
        else if (!memoryReferenced && rawUses.length === 0) {
            allowed = true;
            reasonCode = 'no-memory-use';
        }
        else if (usesMalformed || !validUses || rawUses.length > MEMORY_PROVENANCE_LIMITS.maxParents) {
            reasonCode = 'invalid-memory-use';
            authority = 'unknown';
        }
        else if (rawUses.length === 0) {
            reasonCode = 'provenance-missing';
            authority = 'unknown';
        }
        else {
            const authorities = [];
            let mismatch = false;
            let missing = false;
            let nodeMismatch = false;
            for (const use of rawUses) {
                checkedUses++;
                const record = this.records.get(use.nodeId);
                if (record === undefined) {
                    missing = true;
                    continue;
                }
                authorities.push(record.authority);
                if (record.digest !== use.nodeDigest)
                    nodeMismatch = true;
                if (record.contentDigest !== use.contentDigest)
                    mismatch = true;
            }
            authority = worstAuthority(authorities);
            if (missing)
                reasonCode = 'memory-not-found';
            else if (nodeMismatch)
                reasonCode = 'node-digest-mismatch';
            else if (mismatch)
                reasonCode = 'memory-content-mismatch';
            else if (authority === 'external')
                reasonCode = 'external-ancestry';
            else if (authority === 'unknown')
                reasonCode = 'unknown-provenance';
            else {
                allowed = true;
                reasonCode = 'allowed';
            }
        }
        this.authorizations++;
        if (allowed)
            this.allowed++;
        else
            this.blocked++;
        this.lastReasonCode = reasonCode;
        return {
            allowed,
            reasonCode,
            authority,
            checkedUses,
            digest: digest({ riskTier, memoryReferenced, uses: rawUses, allowed, reasonCode, authority }),
        };
    }
    summary() {
        let trusted = 0;
        let unknown = 0;
        let external = 0;
        let derivations = 0;
        for (const record of this.records.values()) {
            if (record.authority === 'trusted')
                trusted++;
            else if (record.authority === 'unknown')
                unknown++;
            else
                external++;
            if (record.parents.length > 0)
                derivations++;
        }
        const summary = {
            records: this.records.size, trusted, unknown, external, derivations,
            registrations: this.registrations, rejections: this.rejections,
            authorizations: this.authorizations, allowed: this.allowed, blocked: this.blocked,
            lastReasonCode: this.lastReasonCode,
        };
        return { ...summary, digest: digest(summary) };
    }
    snapshot() {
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
    restore(snapshot) {
        if (!isRecord(snapshot) || snapshot.version !== 1 || snapshot.secretSafe !== true ||
            !Array.isArray(snapshot.records) || snapshot.records.length > this.maxRecords ||
            !validSummary(snapshot.summary) || !validDigest(snapshot.digest))
            return false;
        const restored = new Map();
        for (const raw of snapshot.records) {
            if (!validStoredRecord(raw))
                return false;
            if (raw.digest !== digest({
                version: raw.version, id: raw.id, origin: raw.origin, parents: raw.parents,
                contentDigest: raw.contentDigest, createdAt: raw.createdAt, evidenceRefs: raw.evidenceRefs,
            }))
                return false;
            if (restored.has(raw.id))
                return false;
            restored.set(raw.id, { ...raw, parents: [...raw.parents], evidenceRefs: [...raw.evidenceRefs] });
        }
        for (const record of restored.values()) {
            const parents = record.parents.map(id => restored.get(id));
            if (parents.some(parent => parent === undefined))
                return false;
            const expected = worstAuthority([ownAuthority(record.origin), ...parents.map(parent => parent.authority)]);
            if (record.authority !== expected)
                return false;
        }
        const storedSummary = snapshot.summary;
        const summary = this.summaryFrom(restored, storedSummary.registrations, storedSummary.rejections, storedSummary.authorizations, storedSummary.allowed, storedSummary.blocked, storedSummary.lastReasonCode);
        if (canonicalJson(summary) !== canonicalJson(storedSummary))
            return false;
        const sortedRecords = [...restored.values()].sort((a, b) => a.id.localeCompare(b.id));
        if (digest({ version: 1, records: sortedRecords, summary }) !== snapshot.digest)
            return false;
        this.records.clear();
        for (const [id, record] of restored)
            this.records.set(id, record);
        this.registrations = storedSummary.registrations;
        this.rejections = storedSummary.rejections;
        this.authorizations = storedSummary.authorizations;
        this.allowed = storedSummary.allowed;
        this.blocked = storedSummary.blocked;
        this.lastReasonCode = storedSummary.lastReasonCode;
        return true;
    }
    reset() {
        this.records.clear();
        this.registrations = 0;
        this.rejections = 0;
        this.authorizations = 0;
        this.allowed = 0;
        this.blocked = 0;
        this.lastReasonCode = null;
    }
    reject(reasonCode) {
        this.rejections++;
        this.lastReasonCode = reasonCode;
        return { ok: false, reasonCode };
    }
    summaryFrom(records, registrations, rejections, authorizations, allowed, blocked, lastReasonCode) {
        let trusted = 0;
        let unknown = 0;
        let external = 0;
        let derivations = 0;
        for (const record of records.values()) {
            if (record.authority === 'trusted')
                trusted++;
            else if (record.authority === 'unknown')
                unknown++;
            else
                external++;
            if (record.parents.length > 0)
                derivations++;
        }
        const summary = { records: records.size, trusted, unknown, external, derivations, registrations, rejections, authorizations, allowed, blocked, lastReasonCode };
        return { ...summary, digest: digest(summary) };
    }
}
export function verifyMemoryProvenanceSnapshot(snapshot) {
    const ledger = new MemoryProvenanceLedger({ maxRecords: MEMORY_PROVENANCE_LIMITS.maxRecords });
    return ledger.restore(snapshot);
}
export const memoryProvenanceLedger = new MemoryProvenanceLedger();
export function resetMemoryProvenance() {
    memoryProvenanceLedger.reset();
}
export const resetMemoryProvenanceForTests = resetMemoryProvenance;
