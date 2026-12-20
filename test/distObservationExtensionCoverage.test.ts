import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runDistProbe } from './lib/distProbe.ts';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { ObservationActionLedger } = require('../dist/autonomy/observationAction.js');
const { ObservationActionBudget } = require('../dist/autonomy/observationBudget.js');
const { canonicalJson } = require('../dist/dialects/canonical.js');

test('dist observation extension: ledger keeps ROI and window evidence secret-safe', () => {
  const ledger = new ObservationActionLedger();
  ledger.record({
    action: { kind: 'zoom_inspect', payload: { x: 0.5, y: 0.5 } },
    outcome: 'no_effect', snapshotDhash: null, at: 1, physicalDispatches: 0,
    observationEvidence: { domain: 'roi', observationDigest: 'a'.repeat(64) },
  });
  ledger.record({
    action: { kind: 'switch_window', payload: { windowId: 'win32:2' } },
    outcome: 'progress', snapshotDhash: 'b', at: 2, physicalDispatches: 1,
    observationEvidence: { domain: 'full-screen', beforeWindowDigest: '1'.repeat(64), afterWindowDigest: '2'.repeat(64), handoff: 'verified' },
  });
  const snapshot = ledger.snapshot();
  assert.equal(snapshot.version, 2);
  assert.deepEqual(snapshot.byKind, { scroll: 0, inspect: 0, ask_vlm: 0, zoom_inspect: 1, switch_window: 1 });
  assert.deepEqual(snapshot.observations, ['a'.repeat(64)]);
  assert.equal(snapshot.records[0].evidenceGain, 'new-frame');
  assert.equal(snapshot.records[1].physicalDispatches, 1);
  assert.doesNotMatch(JSON.stringify(snapshot), /win32:2|PRIVATE/);
});

test('dist observation extension: budget treats new ROI as gain and duplicate ROI as no-gain', () => {
  const budget = new ObservationActionBudget({ maxNoGain: 1 });
  const record = (at: number, digest: string) => budget.record({
    action: { kind: 'zoom_inspect' }, outcome: 'no_effect', snapshotDhash: null, at, physicalDispatches: 0,
    observationEvidence: { domain: 'roi', observationDigest: digest },
  });
  record(1, 'a'.repeat(64));
  assert.equal(budget.snapshot().consecutiveNoGain, 0);
  record(2, 'a'.repeat(64));
  assert.equal(budget.snapshot().consecutiveNoGain, 1);
  assert.equal(budget.check({ kind: 'zoom_inspect' }, 3).reason, 'no-gain-limit');
});

test('dist observation extension: ledger migrates v1 and rejects malformed evidence atomically', () => {
  const source = new ObservationActionLedger();
  source.record({
    action: { kind: 'scroll', payload: { direction: 'down' } },
    outcome: 'progress', snapshotDhash: 'a', at: 10, physicalDispatches: 1,
  });
  const v2 = source.snapshot();
  const { observationBaseline: _baseline, observations: _observations, digest: _digest, ...rest } = v2;
  const v1Base = { ...rest, version: 1, byKind: { scroll: 1, inspect: 0, ask_vlm: 0 } };
  const v1 = { ...v1Base, digest: createHash('sha256').update(canonicalJson(v1Base), 'utf8').digest('hex') };
  const restored = new ObservationActionLedger();
  assert.deepEqual(restored.importSnapshot(v1), { ok: true });
  assert.equal(restored.snapshot().version, 2);
  assert.deepEqual(restored.snapshot().byKind, { scroll: 1, inspect: 0, ask_vlm: 0, zoom_inspect: 0, switch_window: 0 });
  assert.deepEqual(restored.importSnapshot({ ...v1, digest: '0'.repeat(64) }), { ok: false, reason: 'invalid-snapshot' });

  const zoomSource = new ObservationActionLedger();
  zoomSource.record({
    action: { kind: 'zoom_inspect', payload: { x: 0.5, y: 0.5 } },
    outcome: 'no_effect', snapshotDhash: null, at: 1, physicalDispatches: 0,
    observationEvidence: { domain: 'roi', observationDigest: 'a'.repeat(64) },
  });
  const zoomSnapshot = zoomSource.snapshot();
  const target = new ObservationActionLedger();
  target.record({ action: { kind: 'scroll' }, outcome: 'progress', snapshotDhash: 'z', at: 1, physicalDispatches: 1 });
  const before = target.snapshot();
  const bad = {
    ...zoomSnapshot,
    records: [{ ...zoomSnapshot.records[0], observationEvidence: { domain: 'full-screen', observationDigest: 'a'.repeat(64) } }],
  };
  assert.deepEqual(target.importSnapshot(bad), { ok: false, reason: 'invalid-snapshot' });
  assert.deepEqual(target.snapshot(), before);
});

test('dist observation extension: budget fails closed on unreadable actions and resets', () => {
  const budget = new ObservationActionBudget({ maxActions: 1 });
  const unreadable = { get kind() { throw new Error('unreadable'); } };
  const denied = budget.check(unreadable as unknown as { kind: string }, 1);
  assert.equal(denied.allowed, false);
  assert.equal(denied.reason, 'budget-error');
  assert.equal(budget.snapshot().denied, 1);
  budget.record(null);
  budget.reset();
  assert.equal(budget.snapshot().digest, new ObservationActionBudget({ maxActions: 1 }).snapshot().digest);
});

test('dist observation extension: ledger bounds frames and rejects malformed snapshots fail-closed', () => {
  const bounded = new ObservationActionLedger({ maxFrames: 1 });
  bounded.record({ action: { kind: 'scroll' }, outcome: 'progress', snapshotDhash: 'a', at: 1, physicalDispatches: 1 });
  bounded.record({ action: { kind: 'scroll' }, outcome: 'progress', snapshotDhash: 'b', at: 2, physicalDispatches: 1 });
  bounded.record({ action: { kind: 'scroll' }, outcome: 'progress', snapshotDhash: 'a', at: 3, physicalDispatches: 1 });
  assert.deepEqual(bounded.snapshot().frames, ['a']);
  assert.equal(bounded.record({
    action: { kind: 'scroll', get payload() { throw new Error('unreadable payload'); } },
    outcome: 'progress', snapshotDhash: 'c', at: 4,
  }), false);

  const source = new ObservationActionLedger();
  source.record({ action: { kind: 'scroll' }, outcome: 'progress', snapshotDhash: 'a', at: 1, physicalDispatches: 1 });
  source.record({ action: { kind: 'scroll' }, outcome: 'progress', snapshotDhash: 'b', at: 2, physicalDispatches: 1 });
  const valid = source.snapshot();
  const target = new ObservationActionLedger();
  const before = target.snapshot();
  const invalid = [
    null,
    { ...valid, total: 3 },
    { ...valid, records: [] },
    { ...valid, byKind: { ...valid.byKind, scroll: 0 } },
    { ...valid, totalCostMs: -1 },
    { ...valid, totalCostMs: 0 },
    { ...valid, baseline: { at: null, dhash: 'b' } },
    { ...valid, frames: [''] },
    { get version() { throw new Error('unreadable snapshot'); } },
  ];
  for (const snapshot of invalid) {
    assert.deepEqual(target.importSnapshot(snapshot), { ok: false, reason: 'invalid-snapshot' });
    assert.deepEqual(target.snapshot(), before);
  }

  const zoom = new ObservationActionLedger();
  zoom.record({
    action: { kind: 'zoom_inspect' }, outcome: 'no_effect', snapshotDhash: null, at: 1, physicalDispatches: 0,
    observationEvidence: { domain: 'roi', observationDigest: 'a'.repeat(64) },
  });
  const zoomSnapshot = zoom.snapshot();
  for (const observations of [['bad'], ['a'.repeat(64), 'a'.repeat(64)]]) {
    assert.deepEqual(target.importSnapshot({ ...zoomSnapshot, observations }), { ok: false, reason: 'invalid-snapshot' });
  }
  assert.deepEqual(target.importSnapshot({ ...zoomSnapshot, observationBaseline: 'b'.repeat(64) }), { ok: false, reason: 'invalid-snapshot' });
});

test('dist observation extension: budget evicts old ROI digests and survives unreadable records', () => {
  const budget = new ObservationActionBudget({ maxNoGain: 16 });
  const digest = (index: number) => index.toString(16).padStart(64, '0');
  for (let index = 0; index < 513; index++) {
    budget.record({
      action: { kind: 'zoom_inspect' }, outcome: 'no_effect', snapshotDhash: null, at: index + 1, physicalDispatches: 0,
      observationEvidence: { domain: 'roi', observationDigest: digest(index) },
    });
  }
  budget.record({
    action: { kind: 'zoom_inspect' }, outcome: 'no_effect', snapshotDhash: null, at: 514, physicalDispatches: 0,
    observationEvidence: { domain: 'roi', observationDigest: digest(512) },
  });
  assert.equal(budget.snapshot().consecutiveNoGain, 1);
  budget.record({
    action: { kind: 'zoom_inspect' }, outcome: 'no_effect', snapshotDhash: null, at: 515, physicalDispatches: 0,
    observationEvidence: { domain: 'roi', observationDigest: digest(0) },
  });
  assert.equal(budget.snapshot().consecutiveNoGain, 0);
  budget.record({
    action: { get kind() { throw new Error('unreadable kind'); } },
    outcome: 'progress', snapshotDhash: null, at: 516,
  });
  assert.equal(budget.snapshot().usedActions, 515);
});

test('dist observation extension: runtime zoom and exact switch preserve dispatch semantics', () => {
  const runtimeUrl = new URL('../dist/autonomy/runtime.js', import.meta.url).href;
  runDistProbe(`
    import assert from 'node:assert/strict';
    const { createExecute } = await import(${JSON.stringify(runtimeUrl)});
    const HASH_A = 'a'.repeat(16);
    const HASH_B = 'b'.repeat(16);
    const snapshot = (dhash = HASH_A) => ({ takenAt: 1000, width: 512, height: 384, dhash, elements: [], textDigest: '', popups: [], focusedRegion: null, sceneLabel: '', degraded: [] });
    const runtimeDeps = (overrides = {}) => ({
      capture: async () => Buffer.from([1]),
      imageSize: async () => ({ width: 512, height: 384 }),
      dhashOf: async (buffer) => buffer[0] === 2 ? HASH_B : HASH_A,
      readWords: async () => [],
      now: () => 1000,
      sleep: async () => {},
      lastSnapshotRef: { current: snapshot() },
      spec: { goal: 'g', successCriteria: [] },
      width: 512,
      height: 384,
      ...overrides,
    });
    const zoom = { kind: 'zoom_inspect', payload: { x: 0.5, y: 0.5 }, rationale: 'observe', expectedEffect: 'roi', utility: 0.4, riskTier: 'benign' };
    const switchWindow = { kind: 'switch_window', payload: { windowId: 'win32:2' }, rationale: 'switch', expectedEffect: 'foreground', utility: 0.4, riskTier: 'sensitive' };
    const zoomExecute = createExecute(runtimeDeps({
      zoomInspect: { inspect: async () => ({ ok: true, observationDigest: 'c'.repeat(64), frameId: 1, surface: null }) },
    }));
    const zoomOut = await zoomExecute(zoom);
    assert.equal(zoomOut.outcome, 'no_effect');
    assert.equal(zoomOut.physicalDispatches, 0);
    assert.equal(zoomOut.observationEvidence.domain, 'roi');
    const switchExecute = createExecute(runtimeDeps({
      capture: async () => Buffer.from([2]),
      switchWindow: { switchById: async () => ({ dispatched: true, handoff: 'verified', beforeWindowDigest: '1'.repeat(64), afterWindowDigest: '2'.repeat(64), surface: null }) },
    }));
    const switchOut = await switchExecute(switchWindow);
    assert.equal(switchOut.outcome, 'progress');
    assert.equal(switchOut.physicalDispatches, 1);
    assert.equal(switchOut.observationEvidence.handoff, 'verified');
  `);
});

test('dist observation extension: stack ports are default-off and opt-in', () => {
  const stackUrl = new URL('../dist/autonomy/index.js', import.meta.url).href;
  const configUrl = new URL('../dist/config.js', import.meta.url).href;
  runDistProbe(`
    import assert from 'node:assert/strict';
    const { buildAutonomyStack } = await import(${JSON.stringify(stackUrl)});
    const { Config } = await import(${JSON.stringify(configUrl)});
    const offDeps = {};
    buildAutonomyStack(Config({
      autonomyW1Exec: false, autonomyW1FrameGate: false,
      enableProphecy: false, enableSelfModel: false, enableEpistemicGate: false,
    }), offDeps);
    assert.equal(offDeps.zoomInspect, undefined);
    assert.equal(offDeps.switchWindow, undefined);
    const onDeps = {};
    buildAutonomyStack(Config({
      autonomyW1Exec: false, autonomyW1FrameGate: false,
      enableProphecy: false, enableSelfModel: false, enableEpistemicGate: false,
      autonomyObservationZoomInspect: true, autonomyObservationWindowSwitch: true,
    }), onDeps);
    assert.equal(typeof onDeps.zoomInspect?.inspect, 'function');
    assert.equal(typeof onDeps.switchWindow?.switchById, 'function');
  `);
});
