import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { ObservationActionLedger } = require('../dist/autonomy/observationAction.js');

function action(kind: 'scroll' | 'inspect' | 'ask_vlm' | 'click') {
  return {
    kind,
    target: { label: 'PRIVATE LABEL', bbox: { x0: 1, y0: 2, x1: 3, y1: 4 }, center: { x: 2, y: 3 } },
    rationale: 'private rationale',
    expectedEffect: 'private effect',
    utility: 0.5,
    riskTier: 'benign',
  };
}

test('dist observation ledger: records bounded secret-safe observation causality', () => {
  const ledger = new ObservationActionLedger({ maxRecords: 2 });
  ledger.record({ action: action('click'), outcome: 'progress', snapshotDhash: 'a', at: 10 });
  ledger.record({ action: action('scroll'), outcome: 'progress', snapshotDhash: 'b', at: 20, physicalDispatches: 1 });
  ledger.record({ action: action('inspect'), outcome: 'no_effect', snapshotDhash: 'b', at: 25, physicalDispatches: 0 });
  ledger.record({ action: action('ask_vlm'), outcome: 'progress', snapshotDhash: 'c', at: 40 });
  const snapshot = ledger.snapshot();
  assert.equal(snapshot.total, 3);
  assert.equal(snapshot.retained, 2);
  assert.equal(snapshot.evicted, 1);
  assert.deepEqual(snapshot.byKind, { scroll: 1, inspect: 1, ask_vlm: 1, zoom_inspect: 0, switch_window: 0 });
  assert.deepEqual(snapshot.byEvidenceGain, { 'new-frame': 2, 'changed-frame': 0, unchanged: 1, unknown: 0 });
  assert.equal(snapshot.totalCostMs, 30);
  assert.equal(snapshot.totalPhysicalDispatches, 1);
  assert.equal(snapshot.unknownPhysicalDispatches, 1);
  assert.doesNotMatch(JSON.stringify(snapshot), /PRIVATE LABEL|private rationale|private effect/);
  assert.equal(snapshot.digest, ledger.snapshot().digest);
});

test('dist observation ledger: reset and malformed input fail soft', () => {
  const ledger = new ObservationActionLedger();
  assert.equal(ledger.record(null), false);
  assert.equal(ledger.record({ action: action('scroll'), outcome: 'progress', snapshotDhash: 'a', at: Number.NaN }), false);
  ledger.record({ action: action('scroll'), outcome: 'progress', snapshotDhash: 'a', at: 1, physicalDispatches: 0 });
  assert.equal(ledger.snapshot().total, 1);
  ledger.reset();
  assert.equal(ledger.snapshot().total, 0);
  assert.equal(ledger.snapshot().records.length, 0);
});
