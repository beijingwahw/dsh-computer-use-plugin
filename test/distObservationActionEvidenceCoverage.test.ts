import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { EvidenceGraph } = require('../dist/evidenceGraph.js');
const { ObservationActionLedger } = require('../dist/autonomy/observationAction.js');
const { ObservationActionEvidenceProjector } = require('../dist/autonomy/observationActionEvidence.js');

function action(kind: string) {
  return {
    kind,
    target: { label: 'PRIVATE TARGET', bbox: { x0: 1, y0: 2, x1: 3, y1: 4 }, center: { x: 2, y: 3 } },
    rationale: 'private',
    expectedEffect: 'private',
    utility: 0.5,
    riskTier: 'benign',
  };
}

test('dist observation action evidence: projects idempotent secret-safe action/outcome causality', () => {
  const graph = new EvidenceGraph({ now: () => 100 });
  for (const [at, frameId] of [[1, 'a'], [10, 'b']] as const) {
    graph.addNode({
      kind: 'observation', subject: 'snapshot:s:host:0', claim: `dhash:${frameId}`,
      value: { dhash: frameId }, source: 'perception', sessionId: 's', surface: 'host:0',
      frameId, scope: `frame:${frameId}`, at,
    });
  }
  const ledger = new ObservationActionLedger();
  ledger.record({ action: action('click'), outcome: 'progress', snapshotDhash: 'a', at: 0 });
  ledger.record({ action: action('scroll'), outcome: 'progress', snapshotDhash: 'b', at: 10, physicalDispatches: 1 });
  const projector = new ObservationActionEvidenceProjector(graph, { now: () => 100 });
  projector.project(ledger.snapshot(), { sessionId: 's', surface: 'host:0', at: 10 });
  const summary = projector.summary();
  assert.equal(summary.projectedRecords, 1);
  assert.equal(summary.actionNodes, 1);
  assert.equal(summary.outcomeNodes, 1);
  assert.equal(summary.edges, 3);
  assert.doesNotMatch(JSON.stringify(graph.snapshot()), /PRIVATE TARGET/);
  const before = graph.snapshot();
  projector.project(ledger.snapshot(), { sessionId: 's', surface: 'host:0', at: 10 });
  assert.deepEqual(graph.snapshot(), before);
});

test('dist observation action evidence: malformed snapshot and reset fail soft', () => {
  const graph = new EvidenceGraph({ now: () => 100 });
  const projector = new ObservationActionEvidenceProjector(graph, { now: () => 100 });
  projector.project(null);
  assert.equal(projector.summary().projectedRecords, 0);
  projector.reset();
  assert.equal(projector.summary().digest, new ObservationActionEvidenceProjector(graph, { now: () => 100 }).summary().digest);
});
