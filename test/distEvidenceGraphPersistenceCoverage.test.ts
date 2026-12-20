import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { EvidenceGraph } = require('../dist/evidenceGraph.js');
const { EvidenceGraphStore } = require('../dist/evidenceGraphPersistence.js');

test('dist evidence graph persistence: snapshot round-trip and digest rejection', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'dist-graph-store-'));
  try {
    const file = path.join(dir, 'graph.json');
    const graph = new EvidenceGraph({ now: () => 100 });
    graph.addNode({ kind: 'fact', subject: 'criterion:saved', claim: 'saved=true', source: 'verifier', sessionId: 's1', surface: 'host:0', at: 100 });
    graph.addNode({ kind: 'observation', subject: 'snapshot:saved', claim: 'frame', source: 'perception', sessionId: 's1', surface: 'host:0', at: 100 });
    graph.addEdge({ from: 'ev:1', to: 'ev:2', relation: 'observed-in', at: 100 });
    assert.deepEqual(new EvidenceGraphStore(graph, file, { now: () => 100 }).save(), { ok: true });
    const restored = new EvidenceGraph({ now: () => 100 });
    assert.deepEqual(new EvidenceGraphStore(restored, file, { now: () => 100 }).load(), { ok: true, loaded: true });
    assert.equal(restored.query({ kinds: ['fact'] }).length, 1);
    assert.equal(restored.snapshot().edges.length, 1);
    const validText = require('node:fs').readFileSync(file, 'utf8');
    const valid = JSON.parse(validText);
    const variants: Array<[unknown, string]> = [
      [{ ...valid, version: 2 }, 'unsupported-version'],
      [{ ...valid, savedAt: 'bad' }, 'invalid-saved-at'],
      [{ ...valid, graph: { nodes: null, edges: [] } }, 'invalid-graph'],
      [{ ...valid, digest: 'bad' }, 'invalid-digest'],
    ];
    for (const [envelope, error] of variants) {
      require('node:fs').writeFileSync(file, JSON.stringify(envelope), 'utf8');
      const rejectedVariant = new EvidenceGraph({ now: () => 100 });
      assert.deepEqual(new EvidenceGraphStore(rejectedVariant, file, { now: () => 100 }).load(), { ok: false, loaded: false, error });
    }
    const readFailure = { existsSync: () => true, readFileSync: () => { throw new Error('read failed'); } };
    assert.deepEqual(new EvidenceGraphStore(graph, file, { fs: readFailure }).load(), { ok: false, loaded: false, error: 'read-failed' });
    require('node:fs').writeFileSync(file, '{bad json', 'utf8');
    assert.deepEqual(new EvidenceGraphStore(new EvidenceGraph({ now: () => 100 }), file).load(), { ok: false, loaded: false, error: 'invalid-json' });
    const brokenGraph = { snapshot: () => { throw new Error('snapshot failed'); } };
    assert.deepEqual(new EvidenceGraphStore(brokenGraph, file).save(), { ok: false, error: 'serialize-failed' });
    const raw = JSON.parse(validText);
    raw.graph.nodes[0].claim = 'tampered';
    require('node:fs').writeFileSync(file, JSON.stringify(raw), 'utf8');
    const rejected = new EvidenceGraph({ now: () => 100 });
    assert.deepEqual(new EvidenceGraphStore(rejected, file, { now: () => 100 }).load(), { ok: false, loaded: false, error: 'digest-mismatch' });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('dist evidence graph persistence: defensive catches and reset remain bounded', () => {
  const graph = new EvidenceGraph({ now: () => 100 });
  const badSnapshot = { get nodes() { throw new Error('bad nodes'); }, edges: [] };
  assert.equal(graph.importSnapshot(badSnapshot).ok, false);
  const badRepair = { get relation() { throw new Error('bad relation'); } };
  assert.equal(graph.repairCrossTask(badRepair), null);
  graph.reset();
  assert.equal(graph.stats().nodes, 0);
});

test('dist evidence graph: conflict, eviction, invalidation, and causal paths stay bounded', () => {
  const graph = new EvidenceGraph({ now: () => 100, maxNodes: 5, maxEdges: 3 });
  const first = graph.addNode({ kind: 'fact', subject: 'criterion:a', claim: 'a=true', source: 'verifier', sessionId: 's1', surface: 'host:0', scope: 'fact:host:0', at: 1 })!;
  const conflict = graph.addNode({ kind: 'fact', subject: 'criterion:a', claim: 'a=false', source: 'verifier', sessionId: 's1', surface: 'host:0', scope: 'fact:host:0', at: 2 })!;
  const action = graph.addNode({ kind: 'action', subject: 'action:a', claim: 'click', source: 'system', sessionId: 's1', surface: 'host:0', at: 3 })!;
  const outcome = graph.addNode({ kind: 'outcome', subject: 'outcome:a', claim: 'done', source: 'verifier', sessionId: 's1', surface: 'host:0', at: 4 })!;
  assert.equal(graph.conflicts({ sessionId: 's1', surface: 'host:0' }).length, 1);
  const contradiction = graph.snapshot().edges.find((edge: { relation: string }) => edge.relation === 'contradicts')!;
  assert.equal(graph.resolveConflict(contradiction.id, 'rejected'), true);
  graph.addEdge({ from: action.id, to: first.id, relation: 'used', at: 3 });
  graph.addEdge({ from: action.id, to: outcome.id, relation: 'causes', at: 4 });
  graph.addEdge({ from: outcome.id, to: conflict.id, relation: 'derived-from', at: 4 });
  assert.deepEqual(graph.causalChain(action.id, 'forward').map((row: { id: string }) => row.id), [outcome.id]);
  assert.deepEqual(graph.causalChain(conflict.id, 'back').map((row: { id: string }) => row.id), [outcome.id, action.id, first.id]);
  assert.deepEqual(graph.causalChain('ev:missing'), []);
  assert.equal(graph.invalidateSubject('criterion:a', { sessionId: 's1', surface: 'host:0', causeNodeId: action.id, at: 5 }), 1);
  assert.equal(graph.invalidateSubject('criterion:a', { sessionId: 'other' }), 0);
  const replacement = graph.addNode({ kind: 'fact', subject: 'criterion:b', claim: 'b=true', source: 'verifier', sessionId: 's2', surface: 'host:1', at: 6 })!;
  assert.ok(graph.supersede(first.id, replacement.id));
  assert.equal(graph.getEdge(graph.snapshot().edges.at(-1)!.id)?.relation, 'supersedes');
  graph.addNode({ kind: 'fact', subject: 'criterion:c', claim: 'c=true', source: 'verifier', sessionId: 's3', surface: 'host:2', at: 7 });
  assert.equal(graph.stats().evictedNodes, 1);
  assert.equal(graph.stats().evictedEdges, 3);
});

test('dist evidence graph persistence: cross-task repair is explicit and bounded', () => {
  const graph = new EvidenceGraph({ now: () => 100 });
  const old = graph.addNode({ kind: 'fact', subject: 'criterion:saved', claim: 'saved=true', source: 'verifier', sessionId: 's1', surface: 'host:0', at: 100 })!;
  const newer = graph.addNode({ kind: 'fact', subject: 'criterion:saved', claim: 'saved=false', source: 'verifier', sessionId: 's2', surface: 'host:0', at: 200 })!;
  assert.ok(graph.repairCrossTask({ fromId: newer.id, toId: old.id, relation: 'invalidates' }));
  assert.equal(graph.getNode(old.id)?.status, 'invalidated');
  assert.equal(graph.repairCrossTask({ fromId: old.id, toId: newer.id, relation: 'supersedes' }), null);
});
