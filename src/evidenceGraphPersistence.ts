// Frontier Evidence Graph persistence: versioned, digest-checked, atomic snapshots.
// Restores observations and causal edges only; never restores authority or approval.
import { canonicalDigest as digestOf } from './contentDigest';
import { canonicalJson } from './dialects/canonical';
import {
  defaultDurableWalFs,
  durableWalWriteFileAtomic,
  type DurableWalFs,
} from './durableWal';
import { tightenFilePerms } from './filePerms';
import type { EvidenceGraph } from './evidenceGraph';

const EVIDENCE_GRAPH_SNAPSHOT_VERSION = 1;

export type EvidenceGraphData = ReturnType<EvidenceGraph['snapshot']>;

export interface EvidenceGraphStorePort {
  load(): { ok: boolean; loaded: boolean; error?: string };
  save(): { ok: boolean; error?: string };
}

export interface EvidenceGraphSnapshotEnvelope {
  version: typeof EVIDENCE_GRAPH_SNAPSHOT_VERSION;
  savedAt: number;
  graph: EvidenceGraphData;
  digest: string;
}

function serializeEvidenceGraphSnapshot(graph: EvidenceGraph, savedAt: number): string {
  const data = graph.snapshot();
  const envelope: EvidenceGraphSnapshotEnvelope = {
    version: EVIDENCE_GRAPH_SNAPSHOT_VERSION,
    savedAt,
    graph: data,
    digest: digestOf(data),
  };
  return canonicalJson(envelope);
}

function parseEvidenceGraphSnapshot(text: string):
  | { ok: true; graph: EvidenceGraphData }
  | { ok: false; error: string } {
  try {
    const raw = JSON.parse(text) as Partial<EvidenceGraphSnapshotEnvelope> | null;
    if (!raw || typeof raw !== 'object' || raw.version !== EVIDENCE_GRAPH_SNAPSHOT_VERSION) {
      return { ok: false, error: 'unsupported-version' };
    }
    if (typeof raw.savedAt !== 'number' || !Number.isFinite(raw.savedAt)) {
      return { ok: false, error: 'invalid-saved-at' };
    }
    if (!raw.graph || typeof raw.graph !== 'object' || !Array.isArray(raw.graph.nodes) || !Array.isArray(raw.graph.edges)) {
      return { ok: false, error: 'invalid-graph' };
    }
    if (typeof raw.digest !== 'string' || !/^[0-9a-f]{64}$/.test(raw.digest)) {
      return { ok: false, error: 'invalid-digest' };
    }
    if (digestOf(raw.graph) !== raw.digest) return { ok: false, error: 'digest-mismatch' };
    return { ok: true, graph: raw.graph };
  } catch {
    return { ok: false, error: 'invalid-json' };
  }
}

export class EvidenceGraphStore implements EvidenceGraphStorePort {
  private readonly graph: EvidenceGraph;
  private readonly filePath: string;
  private readonly now: () => number;
  private readonly fs: DurableWalFs;
  private readonly platform: NodeJS.Platform;

  constructor(graph: EvidenceGraph, filePath: string, options: {
    now?: () => number;
    fs?: DurableWalFs;
    platform?: NodeJS.Platform;
  } = {}) {
    this.graph = graph;
    this.filePath = typeof filePath === 'string' ? filePath.trim() : '';
    this.now = typeof options.now === 'function' ? options.now : Date.now;
    this.fs = options.fs ?? defaultDurableWalFs();
    this.platform = options.platform ?? process.platform;
  }

  load(): { ok: boolean; loaded: boolean; error?: string } {
    if (this.filePath === '') return { ok: false, loaded: false, error: 'not-configured' };
    try {
      if (!this.fs.existsSync(this.filePath)) return { ok: true, loaded: false };
      const text = this.fs.readFileSync(this.filePath, 'utf8');
      const parsed = parseEvidenceGraphSnapshot(text);
      if (!parsed.ok) return { ok: false, loaded: false, error: parsed.error };
      const restored = this.graph.importSnapshot(parsed.graph, { now: this.now });
      return restored.ok
        ? { ok: true, loaded: true }
        : { ok: false, loaded: false, error: restored.reason ?? 'invalid-snapshot' };
    } catch {
      return { ok: false, loaded: false, error: 'read-failed' };
    }
  }

  save(): { ok: boolean; error?: string } {
    if (this.filePath === '') return { ok: false, error: 'not-configured' };
    try {
      const text = serializeEvidenceGraphSnapshot(this.graph, this.now());
      const written = durableWalWriteFileAtomic({
        filePath: this.filePath,
        content: text,
        fs: this.fs,
        platform: this.platform,
      });
      if (!written.ok) return { ok: false, error: written.error ?? 'atomic-write-failed' };
      tightenFilePerms(this.filePath);
      return { ok: true };
    } catch {
      return { ok: false, error: 'serialize-failed' };
    }
  }
}
