import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { CausalSpine, verifyCausalSpineSnapshot } from '../src/kernel/causalSpine.ts';
import { CausalSpineStore } from '../src/kernel/causalSpinePersistence.ts';
import { canonicalDigest } from '../src/contentDigest.ts';
import { runActionLifecycle, runActionLifecycleDeferred } from '../src/actionLifecycle.ts';

test('causal spine builds a secret-safe, verifiable Observe-to-Terminal chain', () => {
  const spine = new CausalSpine({ runId: 'pilot-secret-correlation', now: () => 42 });
  assert.equal(spine.observe('accepted', { screenshot: 'raw-image-secret', token: 'raw-token-secret' }, 'fresh-frame').accepted, true);
  assert.equal(spine.decide('accepted', { payload: 'raw-payload-secret' }, 'policy-accepted').accepted, true);
  assert.equal(spine.act('completed', { windowTitle: 'private-window' }, 'physical-dispatch').accepted, true);
  assert.equal(spine.verify('completed', { response: 'private-response' }, 'effect-confirmed').accepted, true);
  assert.equal(spine.learn('completed', { lesson: 'private-lesson' }, 'lesson-recorded').accepted, true);
  assert.equal(spine.terminal('completed', { raw: 'private-terminal-state' }, 'run-complete').accepted, true);

  const snapshot = spine.snapshot();
  assert.equal(snapshot.stage, 'terminal');
  assert.equal(snapshot.status, 'completed');
  assert.equal(snapshot.events.every(event => event.at === 42), true);
  assert.equal(verifyCausalSpineSnapshot(snapshot).ok, true);
  assert.equal(spine.validate().ok, true);
  assert.equal(JSON.stringify(snapshot).includes('raw-token-secret'), false);
  assert.equal(JSON.stringify(snapshot).includes('private-window'), false);
});

test('causal spine rejects illegal transitions without advancing the trusted chain', () => {
  const spine = new CausalSpine({ runId: 'transition-test' });
  const rejected = spine.act('started', { should: 'not-enter-act-from-idle' }, 'bad-order');
  assert.equal(rejected.accepted, false);
  assert.equal(spine.snapshot().seq, 0);
  assert.deepEqual(spine.snapshot().invariants, ['illegal:idle->act']);
  assert.equal(spine.observe().accepted, true);
  assert.equal(spine.act().accepted, false);
  assert.equal(spine.snapshot().seq, 1);
  assert.equal(spine.validate().ok, true);
});

test('causal spine rejects runtime-invalid event shapes without mutating the chain', () => {
  const spine = new CausalSpine({ runId: 'runtime-shape-test' });
  const rejected = spine.record({
    stage: 'observe',
    status: 'started',
    ...({ stage: 'observe', status: 'forged' } as any),
  });
  assert.equal(rejected.accepted, false);
  assert.equal(rejected.reason, 'invalid-event-shape');
  assert.equal(spine.snapshot().seq, 0);
  assert.equal(spine.validate().ok, true);
});

test('causal spine remains bounded and restores only verified snapshots', () => {
  const spine = new CausalSpine({ runId: 'bounded-test', maxEvents: 2 });
  spine.observe();
  spine.decide();
  spine.act();
  const snapshot = spine.snapshot();
  assert.deepEqual(snapshot.events.map(event => event.seq), [2, 3]);
  assert.equal(verifyCausalSpineSnapshot(snapshot).ok, true);
  const restored = CausalSpine.restore(snapshot);
  assert.equal(restored.ok, true);
  assert.deepEqual(restored.spine?.snapshot(), snapshot);

  const tampered = { ...snapshot, headDigest: snapshot.anchorDigest };
  assert.equal(verifyCausalSpineSnapshot(tampered).ok, false);
  assert.equal(CausalSpine.restore(tampered).ok, false);
});

test('causal spine verification fails closed for malformed nested shapes', () => {
  const spine = new CausalSpine({ runId: 'malformed-nested-shapes' });
  spine.observe();
  const snapshot = spine.snapshot();

  assert.doesNotThrow(() => verifyCausalSpineSnapshot({ ...snapshot, events: [null] } as any));
  assert.equal(verifyCausalSpineSnapshot({ ...snapshot, events: [null] } as any).ok, false);
  assert.equal(verifyCausalSpineSnapshot({ ...snapshot, limits: null } as any).ok, false);
  assert.equal(verifyCausalSpineSnapshot({
    ...snapshot,
    events: [{ ...snapshot.events[0], reasonCode: 7 }],
  } as any).ok, false);
  const hostile = new Proxy({}, { get() { throw new Error('hostile getter'); } });
  assert.equal(verifyCausalSpineSnapshot(hostile).ok, false);
});

test('causal spine rejects rehashed snapshots and events with extra fields', () => {
  const spine = new CausalSpine({ runId: 'closed-schema-test' });
  spine.observe();
  const original = spine.snapshot();
  const eventWithExtra = { ...original.events[0], forged: 'secret' } as any;
  const { eventDigest: _eventDigest, ...eventBody } = eventWithExtra;
  eventWithExtra.eventDigest = canonicalDigest(eventBody);
  const forgedSnapshot = {
    ...original,
    events: [eventWithExtra],
    headDigest: eventWithExtra.eventDigest,
    forgedSnapshotField: 'secret',
  } as any;
  const { snapshotDigest: _snapshotDigest, ...snapshotBody } = forgedSnapshot;
  forgedSnapshot.snapshotDigest = canonicalDigest(snapshotBody);
  assert.equal(verifyCausalSpineSnapshot(forgedSnapshot).ok, false);

  const forgedLimits = { ...original, limits: { ...original.limits, forged: 1 } } as any;
  const { snapshotDigest: _limitsDigest, ...limitsBody } = forgedLimits;
  forgedLimits.snapshotDigest = canonicalDigest(limitsBody);
  assert.equal(verifyCausalSpineSnapshot(forgedLimits).ok, false);
});

test('every retained transition must be reachable even with freshly recomputed digests', () => {
  const prefixes = {
    idle: [], observe: ['observe'], decide: ['decide'], act: ['decide', 'act'],
    verify: ['decide', 'verify'], learn: ['decide', 'verify', 'learn'], recover: ['recover'], terminal: ['terminal'],
  } as const;
  const targets = ['observe', 'decide', 'act', 'verify', 'learn', 'recover', 'terminal'] as const;
  let checked = 0;
  for (const prefix of Object.values(prefixes)) {
    for (const stage of targets) {
      const spine = new CausalSpine({ runId: 'matrix', now: () => 15 });
      for (const step of prefix) assert.ok(spine.record({ stage: step, status: 'completed' }).accepted);
      const { snapshotDigest, ...before } = spine.snapshot();
      const event = { version: 1, seq: before.seq + 1, runId: before.runId, stage, status: 'completed',
        at: 15, parentDigest: before.headDigest, evidenceDigest: canonicalDigest('test') };
      const headDigest = canonicalDigest(event);
      const body = { ...before, headDigest, seq: event.seq, stage, status: event.status,
        events: [...before.events, { ...event, eventDigest: headDigest }] };
      const candidate = { ...body, snapshotDigest: canonicalDigest(body) };
      const accepted = spine.record({ stage, status: 'completed', evidence: 'test' }).accepted;
      assert.equal(verifyCausalSpineSnapshot(candidate).ok, accepted, before.stage + ' -> ' + stage);
      checked++;
    }
  }
  assert.equal(checked, 56);
});

test('root, FIFO length and invariant vocabulary survive rehashing and invalid numeric options', () => {
  const spine = new CausalSpine({ runId: 'limits', maxEvents: NaN, maxInvariants: NaN, now: () => 1e25 });
  const { snapshotDigest, ...empty } = spine.snapshot();
  const anchorDigest = '0'.repeat(64);
  const invalid = { ...empty, anchorDigest, headDigest: anchorDigest };
  assert.equal(verifyCausalSpineSnapshot({ ...invalid, snapshotDigest: canonicalDigest(invalid) }).error, 'anchor-invalid');
  for (let i = 0; i < 300; i++) {
    spine.observe();
    spine.act();
  }
  assert.ok(spine.validate().ok);
  const snap = spine.snapshot();
  assert.equal(snap.events.length, 256);
  assert.equal(snap.invariants.length, 64);
  const { snapshotDigest: _, ...body } = snap;
  const short = { ...body, events: body.events.slice(1), anchorDigest: body.events[0].eventDigest };
  assert.equal(verifyCausalSpineSnapshot({ ...short, snapshotDigest: canonicalDigest(short) }).error, 'snapshot-limits-invalid');
  const leaked = { ...body, invariants: ['raw secret'] };
  assert.equal(verifyCausalSpineSnapshot({ ...leaked, snapshotDigest: canonicalDigest(leaked) }).error, 'invariant-code-invalid');
});

test('restore snapshots accessor values once and rejects non-cloneable objects', () => {
  const snapshot = new CausalSpine({ runId: 'accessors' }).snapshot();
  let reads = 0;
  const unstable = { ...snapshot, get runId() { return ++reads === 1 ? snapshot.runId : 'unverified'; } };
  assert.deepEqual(CausalSpine.restore(unstable).spine?.snapshot(), snapshot);
  assert.equal(reads, 1);
  assert.equal(CausalSpine.restore(new Proxy(snapshot, {})).ok, false);
});

test('causal spine store atomically persists and restores only verified snapshots', () => {
  const dir = mkdtempSync(join(tmpdir(), 'causal-spine-'));
  try {
    const filePath = join(dir, 'causal.json');
    const store = new CausalSpineStore(filePath, { now: () => 1234 });
    assert.deepEqual(store.load(), { ok: true, loaded: false });

    const spine = new CausalSpine({ runId: 'persistent-private-correlation', now: () => 7 });
    spine.observe('accepted', { secret: 'must-not-persist' }, 'persist-observe');
    spine.decide('accepted', { privatePayload: 'must-not-persist' }, 'persist-decide');
    assert.deepEqual(store.save(spine), { ok: true });

    const envelope = JSON.parse(readFileSync(filePath, 'utf8')) as any;
    assert.equal(envelope.savedAt, 1234);
    assert.equal(envelope.snapshot.stage, 'decide');
    assert.equal(JSON.stringify(envelope).includes('must-not-persist'), false);
    const restored = store.load();
    assert.equal(restored.ok, true);
    assert.equal(restored.loaded, true);
    assert.deepEqual(restored.spine?.snapshot(), spine.snapshot());

    const foreignStore = new CausalSpineStore(filePath, { expectedRunId: 'another-run' });
    assert.deepEqual(foreignStore.load(), { ok: false, loaded: false, error: 'run-id-mismatch' });
    assert.deepEqual(foreignStore.save(spine), { ok: false, error: 'run-id-mismatch' });
    assert.equal(foreignStore.save(new CausalSpine({ runId: 'another-run' })).error, 'run-id-mismatch');
    assert.equal(new CausalSpineStore(filePath, { expectedRunIdIsDigest: true }).load().error, 'invalid-run-id-binding');
    assert.deepEqual(store.load().spine?.snapshot(), spine.snapshot());

    writeFileSync(filePath, JSON.stringify({ ...envelope, savedAt: 9999 }), 'utf8');
    assert.equal(store.load().error, 'digest-mismatch');
    writeFileSync(filePath, JSON.stringify({ ...envelope, extra: 'x' }), 'utf8');
    assert.equal(store.load().error, 'invalid-envelope');
    writeFileSync(filePath, JSON.stringify({ ...envelope, version: 1 }), 'utf8');
    assert.equal(store.load().error, 'unsupported-version');

    envelope.digest = '0'.repeat(64);
    writeFileSync(filePath, JSON.stringify(envelope), 'utf8');
    assert.deepEqual(store.load(), { ok: false, loaded: false, error: 'digest-mismatch' });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('action lifecycle can project a digest-only causal snapshot without changing its default trace', async () => {
  const spine = new CausalSpine({ runId: 'lifecycle-secret-token' });
  const out = await runActionLifecycle({
    token: 'raw-token-secret',
    dangerous: false,
    actionKey: 'private-action-key',
    dryRun: false,
    verifyActions: true,
    allowUnverifiedDangerous: false,
    causalSpine: spine,
    dispatch: async boundary => { boundary.markDispatched(); return 'done'; },
    verify: async () => ({ verified: true, available: true }),
  });
  assert.equal(out.phase, 'finished');
  assert.ok(out.causal);
  assert.equal(out.causal?.stage, 'terminal');
  assert.equal(out.causal?.events.some(event => event.stage === 'act'), true);
  assert.equal(out.causal ? verifyCausalSpineSnapshot(out.causal).ok : false, true);
  assert.equal(JSON.stringify(out.causal).includes('raw-token-secret'), false);
  assert.equal(JSON.stringify(out.causal).includes('private-action-key'), false);
});

test('immediate and deferred terminal projections agree on evidence, independent of bookkeeping finish', async () => {
  for (const [verified, available, dryRun, expected] of [
    [true, true, false, 'completed'], [false, true, false, 'rejected'],
    [null, false, false, 'unknown'], [true, false, false, 'unknown'], [true, true, true, 'unknown'],
  ] as const) {
    const options = {
      token: 'test', dangerous: false, actionKey: 'probe', dryRun,
      verifyActions: true, allowUnverifiedDangerous: false,
      dispatch: async (boundary: { markDispatched(): void }) => { boundary.markDispatched(); return 'ok'; },
      causalSpine: new CausalSpine({ runId: 'result' }),
    };
    const immediate = await runActionLifecycle({ ...options, verify: async () => ({ verified, available }) });
    assert.equal(immediate.phase, 'finished');
    assert.equal(immediate.causal?.status, expected);
    const pending = await runActionLifecycleDeferred(options);
    assert.notEqual(pending.causal?.stage, 'terminal');
    const settled = pending.finalize({ worldVerified: verified, available });
    assert.equal(settled.phase, 'finished');
    assert.equal(settled.causal?.status, expected);
    assert.deepEqual(pending.finalize({ worldVerified: false, available: true }).causal, settled.causal);
  }
});

test('failed or aborted dispatch cannot become a successful finish in either lifecycle', async () => {
  for (const crossed of [false, true]) {
    const options = {
      token: 'test', dangerous: false, actionKey: 'probe', dryRun: false,
      verifyActions: true, allowUnverifiedDangerous: false,
      dispatch: async (boundary: { markDispatched(): void }) => {
        if (crossed) boundary.markDispatched();
        throw new Error('dispatch error');
      },
      causalSpine: new CausalSpine({ runId: 'dispatch' }),
    };
    const expected = crossed ? 'failed' : 'aborted';
    const immediate = await runActionLifecycle(options);
    assert.equal(immediate.phase, 'finished');
    assert.equal(immediate.causal?.status, expected);
    const pending = await runActionLifecycleDeferred(options);
    assert.equal(pending.phase, 'finished');
    assert.equal(pending.causal?.status, expected);
    assert.equal(pending.finalize({ worldVerified: true, available: true }).causal?.status, expected);
  }
});

test('unavailable causal telemetry never retries or changes a completed physical operation', async () => {
  const spine = new CausalSpine({ runId: 'unavailable-sidecar' });
  spine.snapshot = () => { throw new Error('telemetry failed'); };
  let calls = 0;
  const out = await runActionLifecycle({
    token: 'test', dangerous: false, actionKey: 'probe', dryRun: false,
    verifyActions: true, allowUnverifiedDangerous: false, causalSpine: spine,
    dispatch: async boundary => { calls++; boundary.markDispatched(); return 'done'; },
    verify: async () => ({ verified: true, available: true }),
  });
  assert.equal(calls, 1);
  assert.equal(out.ok, true);
  assert.equal(out.value, 'done');
  assert.equal('causal' in out, false);
});

