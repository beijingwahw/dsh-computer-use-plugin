import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { EvidenceGraph } from '../src/evidenceGraph.ts';
import { EvidenceGraphStore } from '../src/evidenceGraphPersistence.ts';

function node(overrides: Record<string, unknown> = {}) {
  return {
    kind: 'fact', subject: 'criterion:saved', claim: 'saved=true', value: { saved: true },
    confidence: null, source: 'verifier', sourceRef: 'test', sessionId: 's1', surface: 'host:0',
    frameId: null, scope: 'fact:host:0', at: 100, expiresAt: null, status: 'active', ...overrides,
  } as const;
}

function withTempDir(run: (dir: string) => void): void {
  const dir = mkdtempSync(path.join(tmpdir(), 'evidence-graph-store-'));
  try { run(dir); } finally { rmSync(dir, { recursive: true, force: true }); }
}

test('evidence graph persistence: atomic store round-trips nodes, edges, ids, and counters', () => {
  withTempDir(dir => {
    const file = path.join(dir, 'graph.json');
    const graph = new EvidenceGraph({ now: () => 100 });
    const first = graph.addNode(node())!;
    const second = graph.addNode(node({ subject: 'observation:frame', claim: 'frame-a', kind: 'observation', source: 'perception', at: 110 }))!;
    graph.addEdge({ from: second.id, to: first.id, relation: 'supports', at: 110 });
    const store = new EvidenceGraphStore(graph, file, { now: () => 120 });
    assert.deepEqual(store.save(), { ok: true });
    const raw = JSON.parse(readFileSync(file, 'utf8'));
    assert.equal(raw.version, 1);
    assert.match(raw.digest, /^[0-9a-f]{64}$/);

    const restored = new EvidenceGraph({ now: () => 120 });
    assert.deepEqual(new EvidenceGraphStore(restored, file, { now: () => 120 }).load(), { ok: true, loaded: true });
    assert.deepEqual(restored.snapshot(), graph.snapshot());
    const added = restored.addNode(node({ subject: 'new', claim: 'new', at: 130 }))!;
    assert.equal(added.id, 'ev:3');
  });
});

test('evidence graph persistence: digest mismatch and malformed files fail closed without partial hydration', () => {
  withTempDir(dir => {
    const file = path.join(dir, 'graph.json');
    const graph = new EvidenceGraph({ now: () => 100 });
    graph.addNode(node());
    new EvidenceGraphStore(graph, file, { now: () => 100 }).save();
    const raw = JSON.parse(readFileSync(file, 'utf8'));
    raw.graph.nodes[0].claim = 'tampered';
    writeFileSync(file, JSON.stringify(raw), 'utf8');
    const restored = new EvidenceGraph({ now: () => 100 });
    assert.deepEqual(new EvidenceGraphStore(restored, file, { now: () => 100 }).load(), { ok: false, loaded: false, error: 'digest-mismatch' });
    assert.equal(restored.stats().nodes, 0);
    writeFileSync(file, '{broken', 'utf8');
    assert.deepEqual(new EvidenceGraphStore(restored, file, { now: () => 100 }).load(), { ok: false, loaded: false, error: 'invalid-json' });
  });
});

test('evidence graph persistence: snapshot validation rejects bad ids, enums, capacities, and dangling edges atomically', () => {
  const graph = new EvidenceGraph({ now: () => 100 });
  const existing = graph.addNode(node({ subject: 'existing' }))!;
  const existing2 = graph.addNode(node({ subject: 'existing-2', at: 101 }))!;
  const validNode = { ...node(), id: 'ev:1' };
  const validEdge = { id: 'ed:1', from: 'ev:1', to: 'ev:1', relation: 'supports', at: 100, confidence: null, reason: '', resolved: false };
  assert.equal(graph.importSnapshot({ nodes: [validNode], edges: [] }).ok, true);
  assert.equal(graph.getNode('ev:1')?.subject, 'criterion:saved');
  assert.equal(graph.importSnapshot({ nodes: [validNode, validNode], edges: [] }).ok, false);
  assert.equal(graph.importSnapshot({ nodes: [{ ...validNode, kind: 'unknown' }], edges: [] }).ok, false);
  assert.equal(graph.importSnapshot({ nodes: [validNode], edges: [validEdge] }).ok, false);
  assert.equal(graph.importSnapshot({ nodes: [validNode], edges: [{ ...validEdge, to: 'ev:99' }] }).ok, false);
  assert.equal(graph.getNode('ev:1')?.subject, 'criterion:saved');
  assert.equal(graph.getNode(existing2.id), null);
});

test('evidence graph persistence: malformed envelopes and IO failures fail closed', () => {
  withTempDir(dir => {
    const file = path.join(dir, 'graph.json');
    const graph = new EvidenceGraph({ now: () => 100 });
    graph.addNode(node());
    new EvidenceGraphStore(graph, file, { now: () => 100 }).save();
    const valid = JSON.parse(readFileSync(file, 'utf8'));
    const variants: Array<[unknown, string]> = [
      [{ ...valid, version: 2 }, 'unsupported-version'],
      [{ ...valid, savedAt: 'bad' }, 'invalid-saved-at'],
      [{ ...valid, graph: { nodes: null, edges: [] } }, 'invalid-graph'],
      [{ ...valid, digest: 'bad' }, 'invalid-digest'],
    ];
    for (const [envelope, error] of variants) {
      writeFileSync(file, JSON.stringify(envelope), 'utf8');
      const restored = new EvidenceGraph({ now: () => 100 });
      assert.deepEqual(new EvidenceGraphStore(restored, file, { now: () => 100 }).load(), { ok: false, loaded: false, error });
      assert.equal(restored.stats().nodes, 0);
    }
    const readFailure = {
      existsSync: () => true,
      readFileSync: () => { throw new Error('read failed'); },
    } as any;
    assert.deepEqual(new EvidenceGraphStore(graph, file, { fs: readFailure }).load(), { ok: false, loaded: false, error: 'read-failed' });
    const brokenGraph = { snapshot: () => { throw new Error('snapshot failed'); } } as any;
    assert.deepEqual(new EvidenceGraphStore(brokenGraph, file).save(), { ok: false, error: 'serialize-failed' });
    assert.deepEqual(new EvidenceGraphStore(graph, '').load(), { ok: false, loaded: false, error: 'not-configured' });
  });
});

test('evidence graph persistence: defensive catches do not throw or partially mutate', () => {
  const graph = new EvidenceGraph({ now: () => 100 });
  const badSnapshot = { get nodes() { throw new Error('bad nodes'); }, edges: [] } as any;
  assert.equal(graph.importSnapshot(badSnapshot).ok, false);
  const badRepair = { get relation() { throw new Error('bad relation'); } } as any;
  assert.equal(graph.repairCrossTask(badRepair), null);
});

test('evidence graph persistence: explicit cross-task repair requires same subject/surface and newer cause', () => {
  const graph = new EvidenceGraph({ now: () => 100 });
  const old = graph.addNode(node({ sessionId: 's1', at: 100 }))!;
  const newer = graph.addNode(node({ sessionId: 's2', claim: 'saved=false', at: 200 }))!;
  const edge = graph.repairCrossTask({ fromId: newer.id, toId: old.id, relation: 'invalidates', reason: 'new task evidence' });
  assert.ok(edge);
  assert.equal(graph.getNode(old.id)?.status, 'invalidated');
  assert.equal(graph.repairCrossTask({ fromId: old.id, toId: newer.id, relation: 'supersedes' }), null);
  assert.equal(graph.repairCrossTask({ fromId: newer.id, toId: old.id, relation: 'supports' as never }), null);
  const sameSession = graph.addNode(node({ sessionId: 's2', at: 300 }))!;
  assert.equal(graph.repairCrossTask({ fromId: sameSession.id, toId: newer.id, relation: 'supersedes' }), null);
  const wrongSubject = graph.addNode(node({ sessionId: 's3', subject: 'other', at: 400 }))!;
  assert.equal(graph.repairCrossTask({ fromId: wrongSubject.id, toId: old.id, relation: 'supersedes' }), null);
});
