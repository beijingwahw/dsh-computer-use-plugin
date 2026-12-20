import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SpeculativeExecutionLedger, speculativeSnapshotDigest } from '../src/autonomy/speculativeExecution.ts';
import { createHash } from 'node:crypto';
import type { GoalSpec } from '../src/autonomy/goalState.ts';
import type { PolicyAction } from '../src/autonomy/policyEngine.ts';
import type { WorldSnapshot } from '../src/autonomy/worldSnapshot.ts';
import { GoalStateMachine } from '../src/autonomy/goalState.ts';
import { runAutonomousLoop, type AutonomyDeps } from '../src/autonomy/autoPilot.ts';
import { makeValidatedReplayTrace, ValidatedReplayPlanner } from '../src/autonomy/validatedReplay.ts';

const spec: GoalSpec = { goal: 'save', successCriteria: ['text:done'] };
const snapshot: WorldSnapshot = {
  takenAt: 100,
  width: 800,
  height: 600,
  dhash: 'aaaaaaaaaaaa0000',
  elements: [],
  textDigest: 'frame-a',
  popups: [],
  focusedRegion: null,
  sceneLabel: '',
  degraded: [],
};
const action: PolicyAction = {
  kind: 'click',
  rationale: 'activate safe control',
  expectedEffect: 'progress',
  utility: 0.8,
  riskTier: 'benign',
};

function loopDeps(ledger: SpeculativeExecutionLedger): AutonomyDeps {
  return {
    goal: new GoalStateMachine({ ...spec, maxSteps: 2 }, () => 100),
    now: () => 100, sleep: async () => {}, perceive: async () => snapshot,
    preDispatchFrameHash: async () => snapshot.dhash,
    policy: { decide: async () => ({ action, candidates: [action], uncertain: false, degraded: false }) },
    speculativeExecution: ledger, execute: async () => ({ outcome: 'progress' }),
  };
}

test('speculative execution commits only a bound isolated result once', async () => {
  const calls: string[] = [];
  const ledger = new SpeculativeExecutionLedger({
    begin: input => ({ id: 'branch-a', ready: Promise.resolve({ outcome: 'progress', physicalDispatches: 0 }) }),
    commit: input => { calls.push(`commit:${input.branchId}`); return { outcome: 'progress', physicalDispatches: 1 }; },
    discard: (id, reason) => calls.push(`discard:${id}:${reason}`),
  }, { liveCommitBoundary: true });
  const preparation = ledger.prepare({ action, snapshot, spec, now: 100 });
  assert.ok(preparation);
  const result = await ledger.commit({ preparation: preparation!, action, snapshot, spec, now: 120 });
  assert.equal(result?.outcome, 'progress');
  assert.deepEqual(calls, ['commit:branch-a']);
  assert.equal(await ledger.commit({ preparation: preparation!, action, snapshot, spec, now: 121 }), null);
  assert.equal(ledger.snapshot().committed, 1);
});

test('a stale token cannot consume an identically named replacement or reveal the target label', async () => {
  let published = 0;
  const ledger = new SpeculativeExecutionLedger({
    begin: () => ({ id: 'same', ready: Promise.resolve({ outcome: 'progress' }) }),
    commit: () => { published++; return { outcome: 'progress' }; },
  }, { liveCommitBoundary: true });
  const input = { snapshot, spec, now: 10, action: {
    ...action, target: { label: 'private-label', center: { x: 4, y: 6 }, bbox: { x0: 1, y0: 2, x1: 7, y1: 10 } },
  } };
  const old = ledger.prepare(input)!;
  const current = ledger.prepare(input)!;
  assert.notEqual(current.token, old.token);
  assert.doesNotMatch(JSON.stringify(current), /private-label/);
  assert.equal(await ledger.commit({ ...input, preparation: old }), null);
  assert.equal(ledger.snapshot().armed, true);
  assert.equal((await ledger.commit({ ...input, preparation: current }))?.outcome, 'progress');
  for (const changed of [
    { ...input.action, riskTier: 'destructive' as const },
    { ...input.action, target: { ...input.action.target, center: { x: 5, y: 6 } } },
    { ...input.action, payload: { keys: ['enter'] } },
  ]) {
    const preparation = ledger.prepare(input)!;
    assert.equal((await ledger.commit({ ...input, preparation, action: changed }))?.dispatchFreshness, 'stale');
  }
  assert.equal(published, 1);
});

test('a lost, late or malformed live receipt quarantines the ledger and cannot trigger fallback', async () => {
  for (const mode of ['timeout', 'throw', 'invalid', 'undefined', 'error', 'post-write-error'] as const) {
    let fallback = 0;
    let commits = 0;
    let resolveLate: (() => void) | undefined;
    const ledger = new SpeculativeExecutionLedger({
      begin: () => ({ id: mode, ready: Promise.resolve({ outcome: 'progress' }) }),
      commit() {
        commits++;
        if (mode === 'throw') throw new Error('private-message');
        if (mode === 'timeout') return new Promise(resolve => { resolveLate = () => resolve({ outcome: 'progress' }); });
        if (mode === 'undefined') return undefined as never;
        if (mode === 'error') return { outcome: 'error' };
        if (mode === 'post-write-error') return { outcome: 'error', physicalDispatches: 1 };
        return { outcome: 'progress', dispatchFreshness: 'stale', physicalDispatches: 1 };
      },
    }, { liveCommitBoundary: true, maxCommitMs: 5 });
    const run = () => runAutonomousLoop({
      ...loopDeps(ledger), execute: async () => { fallback++; return { outcome: 'progress' }; },
    });
    const result = await run();
    assert.equal(result.phase, 'blocked');
    assert.equal(result.speculativeCommit, 'unknown');
    assert.equal(result.steps, 1);
    assert.equal(result.trajectory[0].physicalDispatches, undefined);
    assert.doesNotMatch(JSON.stringify(result), /private-message/);
    resolveLate?.();
    assert.equal((await run()).phase, 'blocked');
    assert.equal(ledger.publicationState, 'unknown');
    assert.equal(commits, 1);
    assert.equal(fallback, 0);
  }
});

test('a custom port returning a live error cannot authorize a retry', async () => {
  let writes = 0;
  const ledger = new SpeculativeExecutionLedger({
    begin: () => ({ id: 'branch', ready: Promise.resolve({ outcome: 'progress' }) }),
    commit: () => null,
  }, { liveCommitBoundary: true });
  const deps = loopDeps(ledger);
  deps.speculativeExecution = {
    liveCommitBoundary: true,
    prepare: input => ledger.prepare(input),
    commit: () => { writes++; return { outcome: 'error', physicalDispatches: 1 }; },
    discard: () => ledger.discard(),
    snapshot: () => ledger.snapshot(),
  };
  deps.execute = async () => { writes++; return { outcome: 'progress' }; };
  const result = await runAutonomousLoop(deps);
  assert.equal(writes, 1);
  assert.equal(result.phase, 'blocked');
  assert.equal(result.speculativeCommit, 'unknown');
});

test('ordinary dispatch rechecks a shared ledger after authorization or fallback freshness waits', async () => {
  for (const route of ['authorization', 'fallback'] as const) {
    for (const peer of ['busy', 'unknown'] as const) {
      let writes = 0, ordinary = 0, acks = 0;
      let paused = false, rejected = false;
      let resume!: () => void, pausedAtGate!: () => void;
      const gate = new Promise<void>(resolve => { resume = resolve; });
      const reached = new Promise<void>(resolve => { pausedAtGate = resolve; });
      const pause = async () => { paused = true; pausedAtGate(); await gate; };
      const ledger = new SpeculativeExecutionLedger({
        begin: () => !paused && route === 'authorization' ? null :
          { id: paused ? 'peer' : 'original', ready: Promise.resolve({ outcome: 'progress' }) },
        commit({ branchId }) {
          if (branchId === 'original') { rejected = true; return null; }
          writes++;
          throw new Error('lost receipt');
        },
      }, { liveCommitBoundary: true, maxReadyMs: 30_000 });
      const deps = loopDeps(ledger);
      deps.tutorialSteps = {
        authorize: async () => {
          if (route === 'authorization' && !paused) await pause();
          return { status: 'allow', stepId: '1', source: 'test', instruction: 'test' };
        },
        acknowledge: () => { acks++; return true; },
      };
      deps.preDispatchFrameHash = async () => {
        if (route === 'fallback' && rejected && !paused) await pause();
        return snapshot.dhash;
      };
      deps.execute = async () => { ordinary++; return { outcome: 'progress' }; };
      const slow = runAutonomousLoop(deps);
      await Promise.race([reached, slow.then(() => { throw new Error('missed gate'); })]);
      const input = { action, snapshot, spec, now: 100 };
      const preparation = ledger.prepare(input);
      assert.ok(preparation);
      if (peer === 'unknown') await ledger.commit({ ...input, preparation });
      resume();
      const result = await slow;
      assert.equal(ordinary, 0);
      assert.equal(writes, Number(peer === 'unknown'));
      assert.equal(result.phase, 'blocked');
      assert.equal(acks, 1);
      assert.equal(result.speculativeCommit, peer === 'unknown' ? 'unknown' : undefined);
      assert.equal(ledger.publicationState, peer);
      ledger.discard();
    }
  }
});

test('publication rechecks after readiness even when the ordinary executor owns its own freshness gate', async () => {
  for (const condition of ['stale', 'revision', 'fallback-stale', 'fallback-valid', 'reservation-failed']) {
    let commits = 0, fallback = 0, reads = 0, acknowledgements = 0;
    const ledger = new SpeculativeExecutionLedger({
      begin: () => ({ id: condition, ready: Promise.resolve({ outcome: 'progress' }) }),
      commit() { commits++; return null; },
    }, { liveCommitBoundary: true });
    const deps = loopDeps(ledger);
    deps.goal = new GoalStateMachine({ ...spec, maxSteps: 1 }, () => 100);
    deps.execute = Object.assign(async () => { fallback++; return { outcome: 'progress' as const }; },
      { dispatchFreshnessBoundary: true });
    deps.tutorialSteps = {
      authorize: () => ({ status: 'allow', stepId: '1', source: 'test', instruction: 'test' }),
      acknowledge: () => { acknowledgements++; return true; },
    };
    deps.reserveSpeculativePublication = () => condition !== 'reservation-failed';
    deps.preDispatchFrameHash = async () => {
      reads++;
      if (condition === 'revision') deps.goal.amendCriterion(0, 'text:replacement-' + reads);
      return condition === 'stale' || (condition === 'fallback-stale' && commits > 0) ? null : snapshot.dhash;
    };
    const result = await runAutonomousLoop(deps);
    assert.equal(fallback, condition === 'fallback-valid' ? 1 : 0, condition);
    assert.equal(commits, condition === 'fallback-valid' || condition === 'fallback-stale' ? 1 : 0, condition);
    assert.ok(acknowledgements >= 1);
    assert.equal(ledger.snapshot().armed, false);
    assert.equal(result.steps, 1);
    assert.equal(result.speculativeCommit, undefined);
    if (condition === 'reservation-failed') assert.equal(result.phase, 'blocked');
  }
});

test('a missing head, optional planner veto or invalid trace cannot bypass validation on an unchanged screen', async () => {
  const key = '2'.repeat(64);
  const id = 'guard';
  const trace = makeValidatedReplayTrace({
    version: 1, branchDigest: createHash('sha256').update(id).digest('hex'),
    baseRevisionDigest: speculativeSnapshotDigest(snapshot),
    steps: [{ index: 0, kind: 'tool', actionDigest: key, modelReplyDigest: null,
      reads: [{ keyDigest: key, stateDigest: key }], writes: [] }],
  });
  for (const mode of ['unbound', 'bad-trace', 'wrong-id', 'missing', 'throw', 'veto', 'forged-plan']) {
    let discards = 0, commits = 0;
    const ledger = new SpeculativeExecutionLedger({
      atomicReplayBoundary: mode === 'unbound' ? undefined : true,
      begin: () => ({
        id: mode === 'wrong-id' ? 'other' : id,
        trace: mode === 'bad-trace' ? { ...trace, digest: key } : trace,
        ready: mode === 'bad-trace' ? Promise.reject(new Error('isolated failure')) : Promise.resolve({ outcome: 'progress' }),
      }),
      commit: () => { commits++; return { outcome: 'progress' }; },
      discard: () => { discards++; },
    }, {
      liveCommitBoundary: true, validatedReplay: { plan(request) {
        if (mode === 'veto') throw new Error('reject');
        return { ...new ValidatedReplayPlanner().plan(request), plan: [] };
      } },
    });
    const preparation = ledger.prepare({ action, snapshot, spec });
    if (['unbound', 'bad-trace', 'wrong-id'].includes(mode)) assert.equal(preparation, null);
    else {
      assert.ok(preparation);
      const rejected = await ledger.commit({ action, snapshot, spec, preparation, readReplayHead() {
        if (mode === 'throw') throw new Error('head unavailable');
        return mode === 'missing' ? null : { revisionDigest: key, observations: [{ keyDigest: key, stateDigest: key }] };
      } });
      assert.equal(rejected?.dispatchFreshness, 'stale');
      assert.equal(ledger.snapshot().replayConflicts, 1);
    }
    assert.equal(commits, 0);
    assert.equal(discards, 1);
  }
});

test('only a matching finish can settle a live reservation, including after compaction', async t => {
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { PilotStore } = await import('../src/autonomy/pilotStore.ts');
  const dir = mkdtempSync(join(tmpdir(), 'dsh-pending-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'trace');
  const store = new PilotStore(file, { maxRuns: 2 });
  const token = store.begin(spec, 1);
  const reservation = store.reservePublication(token);
  assert.ok(reservation);
  assert.equal(store.reservePublication(token), null);
  assert.equal(store.finish(token, 'aborted', 'stale', 2, undefined, undefined, '0'.repeat(64)), false);
  assert.equal(store.finish(token, 'aborted', 'unrelated', 3), true);
  assert.equal(store.finish(store.begin(spec, 4), 'achieved', 'completed', 5), true);
  assert.ok(store.begin(spec, 6));
  assert.equal(store.dump().compactions, 1);
  const reloaded = new PilotStore(file);
  assert.equal(reloaded.load(token)?.pendingPublication, reservation);
  assert.equal(reloaded.finish(token, 'aborted', 'settled', 7, undefined, undefined, reservation), true);
  const restored = new PilotStore(file).load(token);
  assert.ok(restored);
  assert.equal(restored.pendingPublication, undefined);
  assert.equal(restored.speculativeCommit, undefined);
});

test('speculative execution serializes publication and rejects a fresh branch while commit is in flight', async () => {
  let releaseCommit: ((value: { outcome: 'progress' }) => void) | undefined;
  let commitEnteredResolve: (() => void) | undefined;
  const commitEntered = new Promise<void>(resolve => { commitEnteredResolve = resolve; });
  const ledger = new SpeculativeExecutionLedger({
    begin: input => ({ id: 'branch-serial', ready: Promise.resolve({ outcome: 'progress' as const }) }),
    commit: async () => {
      commitEnteredResolve?.();
      return new Promise(resolve => { releaseCommit = resolve; });
    },
  }, { liveCommitBoundary: true });
  const preparation = ledger.prepare({ action, snapshot, spec, now: 100 });
  assert.ok(preparation);
  const commitPromise = ledger.commit({ preparation: preparation!, action, snapshot, spec, now: 101 });
  await commitEntered;
  assert.equal(ledger.prepare({ action, snapshot, spec, now: 102 }), null);
  releaseCommit?.({ outcome: 'progress' });
  assert.equal((await commitPromise)?.outcome, 'progress');
  assert.equal(ledger.snapshot().committed, 1);
});

test('speculative execution fails closed on frame or spec drift and dangerous actions', async () => {
  let commits = 0;
  const ledger = new SpeculativeExecutionLedger({
    begin: () => ({ id: 'branch-b', ready: Promise.resolve({ outcome: 'progress' }) }),
    commit: () => { commits += 1; return { outcome: 'progress' }; },
  }, { liveCommitBoundary: true });
  assert.equal(ledger.prepare({ action: { ...action, riskTier: 'destructive' }, snapshot, spec, now: 100 }), null);
  const preparation = ledger.prepare({ action, snapshot, spec, now: 100 });
  assert.ok(preparation);
  const drifted = { ...snapshot, textDigest: 'frame-b' };
  assert.equal((await ledger.commit({ preparation: preparation!, action, snapshot: drifted, spec, now: 120 }))?.dispatchFreshness, 'stale');
  assert.equal(commits, 0);
  assert.equal(ledger.snapshot().misses, 1);
  assert.equal(ledger.prepare({ action: { ...action, kind: 'mcp_invoke' }, snapshot, spec, now: 100 }), null);
});

test('speculative execution bounds branch wait and discards the timed-out branch', async () => {
  const discards: string[] = [];
  const ledger = new SpeculativeExecutionLedger({
    begin: () => ({ id: 'branch-timeout', ready: new Promise(() => {}) }),
    commit: () => ({ outcome: 'progress' }),
    discard: (_id, reason) => discards.push(reason ?? ''),
  }, { liveCommitBoundary: true, maxReadyMs: 5 });
  const preparation = ledger.prepare({ action, snapshot, spec, now: 100 });
  assert.ok(preparation);
  assert.equal(await ledger.commit({ preparation: preparation!, action, snapshot, spec, now: 101 }), null);
  assert.deepEqual(discards, ['shadow-timeout']);
  assert.equal(ledger.snapshot().timeouts, 1);
  assert.equal(ledger.snapshot().misses, 1);
});

test('zero exposed wait accepts settled work and discards pending work without waiting for a timer', async () => {
  const events: string[] = [];
  let release!: (value: { outcome: 'progress' }) => void;
  const pending = new Promise<{ outcome: 'progress' }>(resolve => { release = resolve; });
  let ready = false;
  const ledger = new SpeculativeExecutionLedger({
    begin: () => ({ id: 'hidden', ready: ready ? Promise.resolve({ outcome: 'progress' as const }) : pending }),
    commit: () => { events.push('published'); return { outcome: 'progress' }; },
    discard: (_id, reason) => events.push(reason ?? ''),
  }, { liveCommitBoundary: true, now: () => 0, maxExposedWaitMs: 0 });
  const attempt = async () => {
    const preparation = ledger.prepare({ action, spec, snapshot })!;
    return ledger.commit({ preparation, action, spec, snapshot });
  };
  const timer = setTimeout(() => events.push('timer'), 0);
  try {
    assert.equal(await attempt(), null);
    release({ outcome: 'progress' });
    ready = true;
    assert.equal((await attempt())?.outcome, 'progress');
    assert.deepEqual(events, ['shadow-wait-budget', 'published']);
    assert.equal(ledger.snapshot().waitBudgetMisses, 1);
    assert.equal(ledger.snapshot().timeouts, 0);
  } finally { clearTimeout(timer); }
});

test('cancellation while waiting and an expired host clock both prevent late publication', async () => {
  let count = 0;
  for (const mode of ['cancel', 'budget', 'age'] as const) {
    let clock = 0;
    const ledger = new SpeculativeExecutionLedger({
      begin: () => ({ id: 'clock', ready: Promise.resolve({ outcome: 'progress' }) }),
      commit: () => { count++; return { outcome: 'progress' }; },
    }, { liveCommitBoundary: true, now: () => clock, maxExposedWaitMs: 10 });
    const preparation = ledger.prepare({ action, spec, snapshot })!;
    const receipt = ledger.commit({ preparation, action, spec, snapshot,
      beforePublish: async () => { if (mode === 'age') clock = 30_000; return true; } });
    if (mode === 'cancel') ledger.discard();
    if (mode === 'budget') clock = 10;
    assert.equal((await receipt)?.outcome ?? null, mode === 'budget' ? null : 'no_effect');
    assert.equal(ledger.snapshot().discarded, 1);
  }
  assert.equal(count, 0);
});

test('speculative execution distinguishes a completed null branch from a timeout', async () => {
  const discards: string[] = [];
  const ledger = new SpeculativeExecutionLedger({
    begin: () => ({ id: 'branch-null', ready: Promise.resolve(null) }),
    commit: () => ({ outcome: 'progress' }),
    discard: (_id, reason) => discards.push(reason ?? ''),
  }, { liveCommitBoundary: true, maxReadyMs: 50 });
  const preparation = ledger.prepare({ action, snapshot, spec, now: 100 });
  assert.ok(preparation);
  assert.equal(await ledger.commit({ preparation: preparation!, action, snapshot, spec, now: 101 }), null);
  assert.deepEqual(discards, ['shadow-failed']);
  assert.equal(ledger.snapshot().timeouts, 0);
  assert.equal(ledger.snapshot().misses, 1);
});

test('speculative execution clamps an unsafe ready deadline to the host contract', async () => {
  const ledger = new SpeculativeExecutionLedger({
    begin: () => ({ id: 'branch-clamped', ready: new Promise(() => {}) }),
    commit: () => ({ outcome: 'progress' }),
  }, { liveCommitBoundary: true, maxReadyMs: 0 });
  const preparation = ledger.prepare({ action, snapshot, spec, now: 100 });
  assert.ok(preparation);
  const started = Date.now();
  assert.equal(await ledger.commit({ preparation: preparation!, action, snapshot, spec, now: 101 }), null);
  assert.ok(Date.now() - started < 1000);
  assert.equal(ledger.snapshot().timeouts, 1);
});

test('speculative execution uses the host clock for deterministic deadline expiry', async () => {
  let clock = 1000;
  const discards: string[] = [];
  const ledger = new SpeculativeExecutionLedger({
    begin: () => ({ id: 'branch-clock', ready: Promise.resolve({ outcome: 'progress' }) }),
    commit: () => ({ outcome: 'progress' }),
    discard: (_id, reason) => discards.push(reason ?? ''),
  }, { liveCommitBoundary: true, maxReadyMs: 500, now: () => clock });
  const preparation = ledger.prepare({ action, snapshot, spec, now: 100 });
  assert.ok(preparation);
  clock = 1500;
  assert.equal(await ledger.commit({ preparation: preparation!, action, snapshot, spec, now: 101 }), null);
  assert.deepEqual(discards, ['shadow-timeout']);
  assert.equal(ledger.snapshot().timeouts, 1);
});

test('speculative preparation is secret-safe and starts only with a known screen type', () => {
  const ledger = new SpeculativeExecutionLedger({
    begin: () => ({ id: 'branch-c', ready: Promise.resolve({ outcome: 'progress' }) }),
    commit: () => ({ outcome: 'progress' }),
  }, { liveCommitBoundary: true });
  const preparation = ledger.prepare({ action, snapshot, spec, now: 100 });
  assert.ok(preparation);
  assert.equal(preparation?.secretSafe, true);
  assert.equal(Object.hasOwn(preparation!, 'branchId'), false);
  assert.equal(ledger.prepare({ action, snapshot: { ...snapshot, dhash: '' }, spec, now: 100 }), null);
});

test('autonomous loop starts shadow work before host authorization and commits through the live boundary', async () => {
  const events: string[] = [];
  const runner = {
    begin: () => {
      events.push('begin');
      return { id: 'branch-loop', ready: Promise.resolve({ outcome: 'progress' as const, physicalDispatches: 1 }) };
    },
    commit: () => {
      events.push('shadow-commit');
      return { outcome: 'progress' as const, physicalDispatches: 1 };
    },
    discard: (_id: string, reason?: string) => events.push(`discard:${reason ?? ''}`),
  };
  const speculativeExecution = new SpeculativeExecutionLedger(runner, { liveCommitBoundary: true });
  const goal = new GoalStateMachine({ goal: spec.goal, successCriteria: [...spec.successCriteria], maxSteps: 1 }, () => 100);
  let executeCalls = 0;
  const deps: AutonomyDeps = {
    goal,
    now: () => 100,
    sleep: async () => {},
    perceive: async () => snapshot,
    policy: { decide: async () => ({ action, candidates: [action], uncertain: false, degraded: false }) },
    tutorialSteps: {
      authorize: async () => { events.push('authorize'); return { status: 'allow', stepId: 's1', source: 'test', instruction: 'allow' }; },
      acknowledge: async () => { events.push('ack'); return true; },
    },
    preDispatchFrameHash: async () => snapshot.dhash,
    speculativeExecution,
    execute: async () => { executeCalls += 1; return { outcome: 'error' as const }; },
  };
  await runAutonomousLoop(deps);
  assert.equal(executeCalls, 0);
  assert.deepEqual(events.slice(0, 3), ['begin', 'authorize', 'shadow-commit']);
  assert.equal(speculativeExecution.snapshot().committed, 1);
});

test('speculative execution requires an explicit live commit boundary', async () => {
  let executeCalls = 0;
  let beginCalls = 0;
  const speculativeExecution = new SpeculativeExecutionLedger({
    begin: () => { beginCalls += 1; return { id: 'branch-unasserted', ready: Promise.resolve({ outcome: 'progress' as const }) }; },
    commit: () => ({ outcome: 'progress' as const }),
  });
  const goal = new GoalStateMachine({ goal: spec.goal, successCriteria: [...spec.successCriteria], maxSteps: 1 }, () => 100);
  const deps: AutonomyDeps = {
    goal,
    now: () => 100,
    sleep: async () => {},
    perceive: async () => snapshot,
    policy: { decide: async () => ({ action, candidates: [action], uncertain: false, degraded: false }) },
    speculativeExecution,
    execute: async () => { executeCalls += 1; return { outcome: 'progress' as const }; },
  };
  await runAutonomousLoop(deps);
  assert.equal(beginCalls, 0);
  assert.equal(executeCalls, 1);
  assert.equal(speculativeExecution.liveCommitBoundary, undefined);
});

test('speculative execution validates a digest-only replay plan before committing after frame drift', async () => {
  const key = 'a'.repeat(64);
  const state = 'b'.repeat(64);
  const after = 'c'.repeat(64);
  const trace = makeValidatedReplayTrace({
    version: 1,
    branchDigest: createHash('sha256').update('branch-replay').digest('hex'),
    baseRevisionDigest: speculativeSnapshotDigest(snapshot),
    steps: [{
      index: 0,
      kind: 'tool',
      actionDigest: '1'.repeat(64),
      modelReplyDigest: null,
      reads: [{ keyDigest: key, stateDigest: state }],
      writes: [{ keyDigest: key, beforeStateDigest: state, afterStateDigest: after, replayable: true, externalEffect: false }],
    }],
  });
  const received: string[] = [];
  const ledger = new SpeculativeExecutionLedger({
    atomicReplayBoundary: true,
    begin: () => ({ id: 'branch-replay', trace, ready: Promise.resolve({ outcome: 'progress' as const }) }),
    commit: input => { received.push(input.replayPlan?.[0]?.kind ?? 'missing'); return { outcome: 'progress' as const }; },
    discard: (_id, reason) => received.push(reason ?? ''),
  }, { liveCommitBoundary: true, validatedReplay: new ValidatedReplayPlanner() });
  const preparation = ledger.prepare({ action, snapshot, spec, now: 100 });
  assert.ok(preparation);
  const drifted = { ...snapshot, textDigest: 'frame-drift' };
  const result = await ledger.commit({
    preparation: preparation!, action, snapshot: drifted, spec, now: 101,
    replayHead: { revisionDigest: 'f'.repeat(64), observations: [{ keyDigest: key, stateDigest: state }] },
  });
  assert.equal(result?.outcome, 'progress');
  assert.deepEqual(received, ['tool-replay']);
  assert.equal(ledger.snapshot().replayed, 1);
});

test('speculative execution rejects a trace bound to a different fork base', () => {
  const wrongTrace = makeValidatedReplayTrace({
    version: 1,
    branchDigest: createHash('sha256').update('wrong-base').digest('hex'),
    baseRevisionDigest: 'e'.repeat(64),
    steps: [{
      index: 0, kind: 'tool', actionDigest: '1'.repeat(64), modelReplyDigest: null,
      reads: [{ keyDigest: 'a'.repeat(64), stateDigest: 'b'.repeat(64) }], writes: [],
    }],
  });
  const ledger = new SpeculativeExecutionLedger({
    atomicReplayBoundary: true,
    begin: () => ({ id: 'wrong-base', trace: wrongTrace, ready: Promise.resolve({ outcome: 'progress' as const }) }),
    commit: () => ({ outcome: 'progress' as const }),
  }, { liveCommitBoundary: true });
  assert.equal(ledger.prepare({ action, snapshot, spec, now: 100 }), null);
});

test('uncertain speculative publication remains non-resumable after finish, reload and compaction', async t => {
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { PilotStore } = await import('../src/autonomy/pilotStore.ts');
  const { runPilotLoop, pilotStoreFor } = await import('../src/tools/autonomousRun.ts');
  const { createAutonomyResumeTool } = await import('../src/tools/autonomyResume.ts');
  const { system } = await import('../src/system.ts');
  const dir = mkdtempSync(join(tmpdir(), 'dsh-speculative-resume-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const trace = join(dir, 'pilot.jsonl');
  const config = {
    autonomyEnabled: true, autonomySpeculativeExecution: true, autonomyTracePath: trace,
    autonomyMaxSteps: 3, autonomyTimeBudgetSec: 30, autonomyAllowTiers: 'benign',
    autonomyForbiddenKeywords: '', autonomyVlmWhenUncertain: false, autonomyW1Exec: false,
    autonomyW1FrameGate: false, enableSelfModel: false, enableProphecy: false, enableEpistemicGate: false,
  } as import('../src/config.ts').Config;
  const store = new PilotStore(trace, { maxRuns: 2 });
  const older = store.begin(spec, 1);
  assert.equal(store.finish(older, 'achieved', 'old', 2), true);
  const task = { ...spec, maxSteps: 3 };
  const token = store.begin(task, 100);
  // The public resume tool will have a stale in-memory view until it refreshes the trace.
  assert.equal(pilotStoreFor(config).load(token)?.status, 'running');
  const control = { label: 'Open', bbox: { x0: 20, y0: 20, x1: 60, y1: 40 }, center: { x: 40, y: 30 } };
  const click = { ...action, target: control };
  const fallback = t.mock.method(system, 'clickMouse', async () => {});
  t.mock.method(system, 'getScreenSize', async () => ({ width: 800, height: 600 }));
  let publications = 0;
  let decisions = 0;
  const deps = {
    now: () => 110, sleep: async () => {},
    capture: async () => Buffer.from([1]), imageSize: async () => ({ width: 800, height: 600 }),
    dhashOf: async () => snapshot.dhash, preDispatchFrameHash: async () => snapshot.dhash,
    readWords: async () => [{ ...control, confidence: 1 }], groundVlm: async () => [],
    policy: { decide: async () => {
      decisions++;
      return { action: click, candidates: [click], uncertain: false, degraded: false };
    } },
    speculativeExecution: new SpeculativeExecutionLedger({
      begin: () => ({ id: 'receipt-loss', ready: Promise.resolve({ outcome: 'progress' }) }),
      commit: async () => { publications++; throw new Error('private transport details'); },
    }, { liveCommitBoundary: true }),
  };
  const out = JSON.parse(await runPilotLoop({
    toolName: 'autonomous_run', config, deps, spec: task, store, token,
    goalMachine: new GoalStateMachine(task, deps.now),
  }));
  assert.equal(out.status, 'FAILED', JSON.stringify(out));
  assert.equal(out.state_anchor.speculative_commit, 'unknown', JSON.stringify(out));
  assert.equal(out.state_anchor.steps, 1);
  assert.doesNotMatch(JSON.stringify(out), /resume_token|AUTO-|private transport details/);
  assert.equal(store.load(token)?.speculativeCommit, 'unknown');
  assert.equal(new PilotStore(trace).load(token)?.speculativeCommit, 'unknown');
  assert.equal(store.finish(token, 'aborted', 'generic termination', 120), true);
  assert.ok(store.begin(spec, 150));
  assert.equal(store.dump().compactions, 1);
  const reloaded = new PilotStore(trace);
  assert.equal(reloaded.load(token)?.speculativeCommit, 'unknown');
  const direct = JSON.parse(await runPilotLoop({
    toolName: 'autonomy_resume', config, deps, spec: task, store: reloaded, token,
    goalMachine: new GoalStateMachine(task, deps.now),
  }));
  assert.equal(direct.state_anchor.speculative_commit, 'unknown');
  assert.equal(direct.state_anchor.resume_token, undefined);
  const refused = JSON.parse(String(await createAutonomyResumeTool(config, deps).execute({ token })));
  assert.equal(refused.status, 'FAILED');
  assert.equal(refused.state_anchor.speculative_commit, 'unknown');
  assert.equal(refused.state_anchor.resume_token, undefined);
  assert.equal(decisions, 1);
  assert.equal(publications, 1);
  assert.equal(fallback.mock.callCount(), 0);
});

test('a stale writer cannot clear the persisted unknown receipt with a later ordinary finish', async t => {
  const { mkdtempSync, rmSync, appendFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { PilotStore } = await import('../src/autonomy/pilotStore.ts');
  const dir = mkdtempSync(join(tmpdir(), 'dsh-late-finish-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const trace = join(dir, 'pilot.jsonl');
  const store = new PilotStore(trace);
  const token = store.begin(spec, 100);
  const stale = new PilotStore(trace);
  assert.equal(store.finish(token, 'blocked', 'lost reply', 110, undefined, 'unknown'), true);
  assert.equal(stale.finish(token, 'aborted', 'late reply', 120), true);
  assert.equal(stale.refreshRecord(token), true);
  assert.equal(stale.load(token)?.speculativeCommit, 'unknown');
  const control = store.begin(spec, 130);
  assert.equal(store.finish(control, 'aborted', 'no live attempt', 140), true);
  assert.equal(new PilotStore(trace).load(control)?.speculativeCommit, undefined);
  appendFileSync(trace, JSON.stringify({
    type: 'finish', token: control, phase: 'aborted', status: 'aborted', speculativeCommit: false,
  }) + '\n');
  assert.match(new PilotStore(trace).load(control)?.corruption ?? '', /speculative commit marker/);
});

test('a process exit after a live effect leaves a durable publication fence before finish', async t => {
  const { spawnSync } = await import('node:child_process');
  const { existsSync, mkdtempSync, readFileSync, rmSync, unlinkSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { PilotStore } = await import('../src/autonomy/pilotStore.ts');
  const { createAutonomyResumeTool } = await import('../src/tools/autonomyResume.ts');
  const { system } = await import('../src/system.ts');
  const dir = mkdtempSync(join(tmpdir(), 'dsh-crashed-publication-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const trace = join(dir, 'pilot.jsonl');
  const effects = join(dir, 'effects.log');
  const config = {
    autonomyEnabled: true, autonomySpeculativeExecution: true, autonomyTracePath: trace,
    autonomyMaxSteps: 3, autonomyTimeBudgetSec: 30, autonomyAllowTiers: 'benign',
    autonomyForbiddenKeywords: '', autonomyVlmWhenUncertain: false, autonomyW1Exec: false,
    autonomyW1FrameGate: false, enableSelfModel: false, enableProphecy: false, enableEpistemicGate: false,
  } as import('../src/config.ts').Config;
  const task = { ...spec, maxSteps: 3 };
  const token = new PilotStore(trace).begin(task, 100);
  assert.ok(token);
  const target = { label: 'Open', bbox: { x0: 20, y0: 20, x1: 60, y1: 40 }, center: { x: 40, y: 30 } };
  const click = { ...action, target };
  const source = (file: string) => JSON.stringify(new URL('../src/' + file, import.meta.url).href);
  const child = spawnSync(process.execPath, [
    '--import', new URL('./register.mjs', import.meta.url).href, '--input-type=module', '--eval', `
      import { appendFileSync } from 'node:fs';
      import { PilotStore } from ${source('autonomy/pilotStore.ts')};
      import { GoalStateMachine } from ${source('autonomy/goalState.ts')};
      import { SpeculativeExecutionLedger } from ${source('autonomy/speculativeExecution.ts')};
      import { runPilotLoop } from ${source('tools/autonomousRun.ts')};
      import { system } from ${source('system.ts')};
      const { config, task, token, click, effects, hash } = JSON.parse(process.argv[1]);
      const store = new PilotStore(config.autonomyTracePath);
      system.getScreenSize = async () => ({ width: 800, height: 600 });
      system.clickMouse = async () => { appendFileSync(effects, 'ordinary click'); };
      const deps = {
        now: () => 110, sleep: async () => {},
        capture: async () => Buffer.from([1]), imageSize: system.getScreenSize,
        dhashOf: async () => hash, preDispatchFrameHash: async () => hash,
        readWords: async () => [{ ...click.target, confidence: 1 }], groundVlm: async () => [],
        policy: { decide: async () => ({ action: click, candidates: [click], uncertain: false, degraded: false }) },
        speculativeExecution: new SpeculativeExecutionLedger({
          begin: () => ({ id: 'crash', ready: Promise.resolve({ outcome: 'progress' }) }),
          commit: () => {
            appendFileSync(effects, 'published');
            process.exit(73);
          },
        }, { liveCommitBoundary: true }),
      };
      const result = await runPilotLoop({
        toolName: 'autonomous_run', config, deps, spec: task, store, token,
        goalMachine: new GoalStateMachine(task, deps.now),
      });
      throw new Error('Expected exit inside commit, got ' + result);
    `, JSON.stringify({ config, task, token, click, effects, hash: snapshot.dhash }),
  ], { cwd: dir, windowsHide: true, timeout: 30_000, encoding: 'utf8', env: { ...process.env, DSH_FORCE_LEGACY_SYSTEM: '1' } });
  assert.ifError(child.error);
  assert.equal(child.status, 73, child.stderr);
  assert.equal(readFileSync(effects, 'utf8'), 'published');
  const log = readFileSync(trace, 'utf8');
  const rows = log.trim().split('\n').map(line => JSON.parse(line));
  assert.equal(rows.filter(row => row.type === 'finish').length, 0);
  const pending = new PilotStore(trace).load(token);
  assert.equal(pending?.corruption, undefined);
  assert.match(pending?.pendingPublication ?? '', /^[a-f0-9]{64}$/);
  assert.deepEqual(rows.filter(row => row.type === 'publication').map(row => row.nonce), [pending?.pendingPublication]);

  // The child has exited. Remove only its own lock so a busy lease cannot explain the refusal.
  const lock = trace + '.' + createHash('sha256').update(token).digest('hex') + '.resume.lock';
  if (existsSync(lock)) {
    assert.equal(JSON.parse(readFileSync(lock, 'utf8')).pid, child.pid);
    unlinkSync(lock);
  }
  const ordinary = t.mock.method(system, 'clickMouse', async () => {});
  let captures = 0;
  let decisions = 0;
  const resumed = JSON.parse(String(await createAutonomyResumeTool(config, {
    capture: async () => { captures++; return Buffer.from([1]); },
    imageSize: async () => ({ width: 800, height: 600 }), dhashOf: async () => snapshot.dhash,
    readWords: async () => [], groundVlm: async () => [],
    policy: { decide: async () => {
      decisions++;
      return { action: click, candidates: [click], uncertain: false, degraded: false };
    } },
  }).execute({ token })));
  assert.equal(resumed.status, 'FAILED');
  assert.equal(resumed.state_anchor.speculative_commit, 'unknown', JSON.stringify(resumed));
  assert.equal(resumed.state_anchor.resume_token, undefined);
  assert.equal(captures, 0);
  assert.equal(decisions, 0);
  assert.equal(ordinary.mock.callCount(), 0);
  assert.equal(readFileSync(effects, 'utf8'), 'published');
  assert.equal(readFileSync(trace, 'utf8'), log);
});

