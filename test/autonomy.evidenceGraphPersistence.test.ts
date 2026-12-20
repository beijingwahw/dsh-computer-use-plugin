import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { autonomyConfig as config } from './lib/autonomyConfig.ts';
import { EvidenceGraph } from '../src/evidenceGraph.ts';
import { EvidenceGraphStore, type EvidenceGraphStorePort } from '../src/evidenceGraphPersistence.ts';
import {
  buildAutonomyStack,
  runAutonomousLoop,
  type RuntimeDeps,
} from '../src/autonomy/index.ts';
import { saveLoopDeps as loopDeps } from './lib/autonomyLoop.ts';

async function withTempDir(run: (dir: string) => void | Promise<void>): Promise<void> {
  const dir = mkdtempSync(path.join(tmpdir(), 'autonomy-graph-store-'));
  try { await run(dir); } finally { rmSync(dir, { recursive: true, force: true }); }
}

test('autonomy evidence graph persistence: default off, opt-in load, and explicit injection', async () => {
  await withTempDir(dir => {
    const file = path.join(dir, 'graph.json');
    const source = new EvidenceGraph({ now: () => 100 });
    source.addNode({ kind: 'fact', subject: 'criterion:saved', claim: 'saved=true', source: 'verifier', sessionId: 'p1', surface: 'host:0', at: 100 });
    new EvidenceGraphStore(source, file, { now: () => 100 }).save();

    const offDeps: RuntimeDeps = { now: () => 100, sleep: async () => {} };
    const off = buildAutonomyStack(config({ autonomyEvidenceGraphPersistence: false }), offDeps);
    assert.equal(off.evidenceGraphStore, undefined);

    const onDeps: RuntimeDeps = { now: () => 100, sleep: async () => {} };
    const on = buildAutonomyStack(config({
      autonomyEvidenceGraph: true,
      autonomyEvidenceGraphPersistence: true,
      autonomyEvidenceGraphPath: file,
    }), onDeps);
    assert.ok(on.evidenceGraphStore instanceof EvidenceGraphStore);
    assert.equal(onDeps.evidenceGraphStore, on.evidenceGraphStore);
    assert.equal(on.evidenceGraph?.query({ sessionId: 'p1', kinds: ['fact'] }).length, 1);

    const injected: EvidenceGraphStorePort = { load: () => ({ ok: true, loaded: false }), save: () => ({ ok: true }) };
    const explicitDeps: RuntimeDeps = { now: () => 100, sleep: async () => {}, evidenceGraphStore: injected };
    const explicit = buildAutonomyStack(config({
      autonomyEvidenceGraph: true,
      autonomyEvidenceGraphPersistence: true,
      autonomyEvidenceGraphPath: file,
    }), explicitDeps);
    assert.equal(explicit.evidenceGraphStore, injected);
  });
});

test('autonomy evidence graph persistence: run end saves observations and causal edges', async () => {
  await withTempDir(async dir => {
    const file = path.join(dir, 'graph.json');
    const graph = new EvidenceGraph({ now: () => 1_000 });
    const store = new EvidenceGraphStore(graph, file, { now: () => 1_000 });
    const observation = graph.addNode({
      kind: 'observation', subject: 'snapshot:p1:host:0', claim: 'frame-a', source: 'perception',
      sessionId: 'p1', surface: 'host:0', at: 900,
    })!;
    const action = graph.addNode({
      kind: 'action', subject: 'action:p1:host:0', claim: 'click:Save', source: 'model',
      sessionId: 'p1', surface: 'host:0', at: 950,
    })!;
    graph.addEdge({ from: action.id, to: observation.id, relation: 'used', at: 950 });
    const result = await runAutonomousLoop(loopDeps({ evidenceGraph: graph, evidenceGraphStore: store }));
    assert.equal(result.phase, 'aborted');
    const restored = new EvidenceGraph({ now: () => 1_000 });
    assert.deepEqual(new EvidenceGraphStore(restored, file, { now: () => 1_000 }).load(), { ok: true, loaded: true });
    assert.ok(restored.query({ kinds: ['observation'] }).length >= 1);
    assert.ok(restored.query({ kinds: ['action'] }).length >= 1);
    assert.ok(restored.snapshot().edges.some(edge => edge.relation === 'used'));
  });
});

test('autonomy evidence graph persistence: save failures never block the autonomous run', async () => {
  const throwing: EvidenceGraphStorePort = {
    load: () => ({ ok: true, loaded: false }),
    save: () => { throw new Error('disk offline'); },
  };
  const result = await runAutonomousLoop(loopDeps({ evidenceGraphStore: throwing }));
  assert.equal(result.phase, 'aborted');
  assert.equal(result.steps, 1);
});
