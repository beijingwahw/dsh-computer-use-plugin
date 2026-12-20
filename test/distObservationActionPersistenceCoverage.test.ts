import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const { ObservationActionLedger } = require('../dist/autonomy/observationAction.js');
const { ObservationActionStore } = require('../dist/autonomy/observationActionPersistence.js');

function action(kind: string) {
  return {
    kind,
    target: { label: 'PRIVATE', bbox: { x0: 1, y0: 2, x1: 3, y1: 4 }, center: { x: 2, y: 3 } },
    rationale: 'private',
    expectedEffect: 'private',
    utility: 0.5,
    riskTier: 'benign',
  };
}

test('dist observation action persistence: atomic save/load restores bound observation history only', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dist-observation-store-'));
  try {
    const path = join(dir, 'ledger.json');
    const source = new ObservationActionLedger();
    source.record({ action: action('click'), outcome: 'progress', snapshotDhash: 'a', at: 0 });
    source.record({ action: action('scroll'), outcome: 'progress', snapshotDhash: 'b', at: 10, physicalDispatches: 1 });
    const store = new ObservationActionStore(source, path, { now: () => 100 });
    assert.deepEqual(store.save({ sessionId: 'token', surface: 'host:0' }), { ok: true });
    const restored = new ObservationActionLedger();
    const loader = new ObservationActionStore(restored, path, { now: () => 100 });
    assert.deepEqual(loader.load({ sessionId: 'other', surface: 'host:0' }), { ok: false, loaded: false, error: 'identity-mismatch' });
    assert.deepEqual(loader.load({ sessionId: 'token', surface: 'host:0' }), { ok: true, loaded: true });
    assert.deepEqual(restored.snapshot(), source.snapshot());
    assert.equal(JSON.stringify(restored.snapshot()).includes('PRIVATE'), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('dist observation action persistence: invalid snapshot fails soft and reset stays empty', () => {
  const ledger = new ObservationActionLedger();
  assert.deepEqual(ledger.importSnapshot({ version: 1, secretSafe: true }), { ok: false, reason: 'invalid-snapshot' });
  ledger.reset();
  assert.equal(ledger.snapshot().total, 0);
  assert.deepEqual(ledger.snapshot().baseline, { at: null, dhash: null });
  assert.deepEqual(ledger.snapshot().frames, []);
});
