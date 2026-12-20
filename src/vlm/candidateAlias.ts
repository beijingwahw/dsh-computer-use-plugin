// Explicit candidate-label alias resolution. No fuzzy matching or raw-label rewriting.
import { isRecord } from '../dialects/recordShape';
import { createHash } from 'node:crypto';
import { canonicalJson } from '../dialects/canonical';

export interface CandidateAliasGroup {
  canonical: string;
  aliases: string[];
}

export interface CandidateAliasReport {
  groupCount: number;
  aliasCount: number;
  resolvedCandidateCount: number;
  ambiguousCandidateCount: number;
  applied: boolean;
  digest: string;
}

export interface CandidateAliasResolution {
  report: CandidateAliasReport;
  allowedKeys: Set<string>;
  resolve(label: unknown): string | null;
  matches(label: unknown): boolean;
}

const MAX_GROUPS = 64;
const MAX_ALIASES_PER_GROUP = 16;
const MAX_LABEL = 256;

export function normalizeCandidateLabel(value: unknown): string {
  return typeof value === 'string'
    ? value.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim().slice(0, MAX_LABEL)
    : '';
}

function digestGroups(groups: readonly CandidateAliasGroup[]): string {
  return createHash('sha256').update(canonicalJson(groups), 'utf8').digest('hex');
}

function emptyReport(digest = digestGroups([])): CandidateAliasReport {
  return {
    groupCount: 0,
    aliasCount: 0,
    resolvedCandidateCount: 0,
    ambiguousCandidateCount: 0,
    applied: false,
    digest,
  };
}

function normalizeGroups(input: unknown): CandidateAliasGroup[] | null {
  if (!Array.isArray(input) || input.length > MAX_GROUPS) return null;
  const groups: CandidateAliasGroup[] = [];
  for (const row of input) {
    if (!isRecord(row) || typeof row.canonical !== 'string' || !Array.isArray(row.aliases) || row.aliases.length > MAX_ALIASES_PER_GROUP) return null;
    const canonical = normalizeCandidateLabel(row.canonical);
    if (canonical === '') return null;
    const aliases: string[] = [];
    const seen = new Set<string>();
    for (const value of row.aliases) {
      if (typeof value !== 'string') return null;
      const alias = normalizeCandidateLabel(value);
      if (alias === '' || seen.has(alias)) continue;
      seen.add(alias);
      aliases.push(alias);
    }
    groups.push({ canonical, aliases });
  }
  return groups;
}

export function resolveCandidateAliases(
  candidateLabels: readonly string[],
  aliasGroups: unknown,
): CandidateAliasResolution {
  const groups = normalizeGroups(aliasGroups);
  if (groups === null) {
    const report = emptyReport();
    const keys = new Set(candidateLabels.map(normalizeCandidateLabel).filter(Boolean));
    return { report, allowedKeys: keys, resolve: label => normalizeCandidateLabel(label) || null, matches: label => keys.has(normalizeCandidateLabel(label)) };
  }
  const byKey = new Map<string, Set<string>>();
  let aliasCount = 0;
  for (const group of groups) {
    const keys = [group.canonical, ...group.aliases];
    for (const key of keys) {
      const set = byKey.get(key) ?? new Set<string>();
      set.add(group.canonical);
      byKey.set(key, set);
    }
    aliasCount += group.aliases.length;
  }
  const conflict = [...byKey.values()].some(set => set.size > 1);
  const digest = digestGroups(groups);
  if (conflict) {
    const report = { ...emptyReport(digest), groupCount: groups.length, aliasCount };
    const keys = new Set(candidateLabels.map(normalizeCandidateLabel).filter(Boolean));
    return { report, allowedKeys: keys, resolve: label => normalizeCandidateLabel(label) || null, matches: label => keys.has(normalizeCandidateLabel(label)) };
  }
  const canonicalByKey = new Map<string, string>();
  for (const [key, set] of byKey) canonicalByKey.set(key, [...set][0]!);
  const allowedKeys = new Set<string>();
  let resolvedCandidateCount = 0;
  let ambiguousCandidateCount = 0;
  for (const label of candidateLabels) {
    const key = normalizeCandidateLabel(label);
    if (key === '') continue;
    const matches = byKey.get(key);
    if (matches && matches.size > 1) ambiguousCandidateCount++;
    else if (matches && matches.size === 1) {
      allowedKeys.add([...matches][0]!);
      resolvedCandidateCount++;
    } else allowedKeys.add(key);
  }
  const applied = ambiguousCandidateCount === 0;
  const report: CandidateAliasReport = {
    groupCount: groups.length,
    aliasCount,
    resolvedCandidateCount,
    ambiguousCandidateCount,
    applied,
    digest,
  };
  const resolve = (label: unknown): string | null => {
    const key = normalizeCandidateLabel(label);
    if (key === '') return null;
    return canonicalByKey.get(key) ?? key;
  };
  const exactKeys = new Set(candidateLabels.map(normalizeCandidateLabel).filter(Boolean));
  return {
    report,
    allowedKeys: applied ? allowedKeys : exactKeys,
    resolve,
    matches: label => {
      const key = resolve(label);
      return key !== null && (applied ? allowedKeys.has(key) : exactKeys.has(normalizeCandidateLabel(label)));
    },
  };
}

export function parseCandidateAliasGroupsJson(text: unknown):
  | { ok: true; groups: CandidateAliasGroup[] }
  | { ok: false; error: 'empty' | 'invalid-json' | 'invalid-shape' } {
  if (typeof text !== 'string' || text.trim() === '') return { ok: true, groups: [] };
  try {
    const raw = JSON.parse(text) as unknown;
    const groups = normalizeGroups(raw);
    return groups === null ? { ok: false, error: 'invalid-shape' } : { ok: true, groups };
  } catch {
    return { ok: false, error: 'invalid-json' };
  }
}
