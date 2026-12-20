// Frontier Interface Repository: bounded, immutable, versioned interface metadata.
// Registration and rollback are explicit; no automatic evolution is performed.
import { isUnit as finiteUnit } from '../dialects/numbers';
import { compareText as compareCodePoints } from '../dialects/textOrder';
import { createHash } from 'node:crypto';
import { CAPABILITY_KINDS, type CapabilityKind } from './capabilityKinds';
import type { CapabilityDescriptor } from './capabilityRouter';

export interface InterfaceDefinitionInput {
  id: string;
  version: number;
  kind: CapabilityKind;
  supportedKinds: string[];
  cost: number;
  reliability: number;
  sideEffect: boolean;
  verifiable: boolean;
  reason: string;
  provenance: string[];
}

export interface InterfaceDefinition extends InterfaceDefinitionInput {
  digest: string;
}

export interface InterfaceRepositorySnapshot {
  revision: number;
  interfaces: number;
  versions: number;
  active: InterfaceDefinition[];
}

export interface InterfaceRepositoryPort {
  register(definition: InterfaceDefinitionInput): InterfaceDefinition | null;
  activate(id: string, version: number): InterfaceDefinition | null;
  rollback(id: string, version: number): InterfaceDefinition | null;
  resolve(id: string): InterfaceDefinition | null;
  history(id: string): InterfaceDefinition[];
  list(): InterfaceDefinition[];
  snapshot(): InterfaceRepositorySnapshot;
  lastError(): string | null;
}

interface VersionChain {
  versions: InterfaceDefinition[];
  activeVersion: number;
}

const MAX_INTERFACES = 128;
const MAX_VERSIONS_PER_INTERFACE = 32;
const MAX_TOTAL_VERSIONS = 4_096;
const MAX_SUPPORTED_KINDS = 32;
const MAX_PROVENANCE = 16;
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const KIND_SET = new Set<CapabilityKind>(CAPABILITY_KINDS);
const CONTROL_RE = /[\u0000-\u001f\u007f]/;

function cleanStringList(value: unknown, maxItems: number, maxChars: number): string[] | null {
  if (!Array.isArray(value) || value.length > maxItems) return null;
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string') return null;
    const text = item.normalize('NFKC').replace(/\s+/g, ' ').trim();
    if (text === '' || text.length > maxChars || CONTROL_RE.test(text)) return null;
    out.push(text);
  }
  return [...new Set(out)].sort(compareCodePoints);
}

function cloneDefinition(definition: InterfaceDefinition): InterfaceDefinition {
  return {
    ...definition,
    supportedKinds: [...definition.supportedKinds],
    provenance: [...definition.provenance],
  };
}

function canonicalDefinition(definition: InterfaceDefinitionInput): string {
  return JSON.stringify({
    id: definition.id,
    version: definition.version,
    kind: definition.kind,
    supportedKinds: definition.supportedKinds,
    cost: definition.cost,
    reliability: definition.reliability,
    sideEffect: definition.sideEffect,
    verifiable: definition.verifiable,
    reason: definition.reason,
    provenance: definition.provenance,
  });
}

export function normalizeInterfaceDefinitionInput(raw: InterfaceDefinitionInput): InterfaceDefinitionInput | null {
  if (!raw || typeof raw !== 'object') return null;
  const id = typeof raw.id === 'string' ? raw.id.trim() : '';
  if (!ID_RE.test(id)) return null;
  if (!Number.isSafeInteger(raw.version) || raw.version < 1) return null;
  if (!KIND_SET.has(raw.kind)) return null;
  const supportedKinds = cleanStringList(raw.supportedKinds, MAX_SUPPORTED_KINDS, 64);
  const provenance = cleanStringList(raw.provenance, MAX_PROVENANCE, 128);
  if (supportedKinds === null || provenance === null) return null;
  if (!finiteUnit(raw.cost) || !finiteUnit(raw.reliability)) return null;
  if (typeof raw.sideEffect !== 'boolean' || typeof raw.verifiable !== 'boolean') return null;
  const reason = typeof raw.reason === 'string' ? raw.reason.normalize('NFKC').trim() : '';
  if (reason.length > 512 || CONTROL_RE.test(reason)) return null;
  return {
    id,
    version: raw.version,
    kind: raw.kind,
    supportedKinds,
    cost: raw.cost,
    reliability: raw.reliability,
    sideEffect: raw.sideEffect,
    verifiable: raw.verifiable,
    reason,
    provenance,
  };
}

export function digestInterfaceDefinitionInput(definition: InterfaceDefinitionInput): string {
  return createHash('sha256').update(canonicalDefinition(definition), 'utf8').digest('hex');
}

/** Merge versioned metadata into runtime descriptors while preserving real port availability. */
export function mergeInterfaceRepositoryDescriptors(
  base: readonly CapabilityDescriptor[],
  definitions: readonly InterfaceDefinition[],
): CapabilityDescriptor[] {
  const byKind = new Map(base.map(descriptor => [descriptor.kind, { ...descriptor, supportedKinds: [...descriptor.supportedKinds] }]));
  if (!Array.isArray(definitions)) return [...byKind.values()];
  for (const definition of definitions) {
    if (!definition || !KIND_SET.has(definition.kind)) continue;
    const current = byKind.get(definition.kind);
    if (!current) continue;
    const supportedKinds = cleanStringList(definition.supportedKinds, MAX_SUPPORTED_KINDS, 64);
    const provenance = cleanStringList(definition.provenance, MAX_PROVENANCE, 128);
    if (supportedKinds === null || provenance === null || !finiteUnit(definition.cost) || !finiteUnit(definition.reliability)) continue;
    if (typeof definition.sideEffect !== 'boolean' || typeof definition.verifiable !== 'boolean') continue;
    const reason = typeof definition.reason === 'string' ? definition.reason.normalize('NFKC').trim() : '';
    if (reason.length > 512 || CONTROL_RE.test(reason)) continue;
    byKind.set(definition.kind, {
      ...current,
      supportedKinds,
      cost: definition.cost,
      reliability: definition.reliability,
      sideEffect: definition.sideEffect,
      verifiable: definition.verifiable,
      reason: reason === '' ? current.reason : `${reason}; ${current.reason}`,
    });
  }
  return [...byKind.values()];
}

function immutableDefinition(definition: InterfaceDefinition): InterfaceDefinition {
  Object.freeze(definition.supportedKinds);
  Object.freeze(definition.provenance);
  return Object.freeze(definition);
}

export class InterfaceRepository implements InterfaceRepositoryPort {
  private readonly chains = new Map<string, VersionChain>();
  private revision = 0;
  private totalVersions = 0;
  private error: string | null = null;

  register(raw: InterfaceDefinitionInput): InterfaceDefinition | null {
    this.error = null;
    try {
      const normalized = normalizeInterfaceDefinitionInput(raw);
      if (!normalized) {
        this.error = 'interface definition is malformed or outside repository bounds';
        return null;
      }
      const digest = digestInterfaceDefinitionInput(normalized);
      const existing = this.chains.get(normalized.id);
      if (existing) {
        const latest = existing.versions[existing.versions.length - 1]!;
        if (normalized.version === latest.version) {
          if (latest.digest === digest) return cloneDefinition(latest);
          this.error = `interface version conflict for ${normalized.id}`;
          return null;
        }
        if (normalized.version !== latest.version + 1) {
          this.error = `interface version must be sequential for ${normalized.id}`;
          return null;
        }
        if (existing.versions.length >= MAX_VERSIONS_PER_INTERFACE || this.totalVersions >= MAX_TOTAL_VERSIONS) {
          this.error = 'interface repository version capacity reached';
          return null;
        }
      } else {
        if (normalized.version !== 1) {
          this.error = 'new interface versions must start at 1';
          return null;
        }
        if (this.chains.size >= MAX_INTERFACES || this.totalVersions >= MAX_TOTAL_VERSIONS) {
          this.error = 'interface repository capacity reached';
          return null;
        }
      }
      const definition = immutableDefinition({ ...normalized, digest });
      if (existing) {
        existing.versions.push(definition);
        existing.activeVersion = definition.version;
      } else {
        this.chains.set(definition.id, { versions: [definition], activeVersion: definition.version });
      }
      this.totalVersions++;
      this.revision++;
      return cloneDefinition(definition);
    } catch {
      this.error = 'interface registration failed';
      return null;
    }
  }

  activate(id: string, version: number): InterfaceDefinition | null {
    this.error = null;
    try {
      const chain = typeof id === 'string' ? this.chains.get(id.trim()) : undefined;
      const definition = chain?.versions.find(item => item.version === version) ?? null;
      if (!chain || !definition) {
        this.error = 'interface version was not found';
        return null;
      }
      if (chain.activeVersion !== definition.version) {
        chain.activeVersion = definition.version;
        this.revision++;
      }
      return cloneDefinition(definition);
    } catch {
      this.error = 'interface activation failed';
      return null;
    }
  }

  rollback(id: string, version: number): InterfaceDefinition | null {
    return this.activate(id, version);
  }

  resolve(id: string): InterfaceDefinition | null {
    try {
      const chain = typeof id === 'string' ? this.chains.get(id.trim()) : undefined;
      const definition = chain?.versions.find(item => item.version === chain.activeVersion) ?? null;
      return definition ? cloneDefinition(definition) : null;
    } catch {
      return null;
    }
  }

  history(id: string): InterfaceDefinition[] {
    try {
      const chain = typeof id === 'string' ? this.chains.get(id.trim()) : undefined;
      return chain ? chain.versions.map(cloneDefinition) : [];
    } catch {
      return [];
    }
  }

  list(): InterfaceDefinition[] {
    try {
      return [...this.chains.keys()].sort(compareCodePoints).map(id => this.resolve(id)!).filter(Boolean);
    } catch {
      return [];
    }
  }

  snapshot(): InterfaceRepositorySnapshot {
    return {
      revision: this.revision,
      interfaces: this.chains.size,
      versions: this.totalVersions,
      active: this.list(),
    };
  }

  lastError(): string | null {
    return this.error;
  }
}

