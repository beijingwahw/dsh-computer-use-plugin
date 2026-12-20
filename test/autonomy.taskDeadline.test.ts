import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate as turn } from 'node:timers/promises';
import { IoTimeoutError, checkInputTime, serialize, serializeCleanup } from '../src/ioMutex.ts';
import {
  TaskDeadline, observationSignal, dispatchQueuedInput, taskExpired, taskTimeRemaining,
} from '../src/taskDeadline.ts';
import { runAutonomousLoop, type AutonomyDeps, type StepRecord } from '../src/autonomy/autoPilot.ts';
import { GoalStateMachine } from '../src/autonomy/goalState.ts';
import { composeSnapshot } from '../src/autonomy/worldSnapshot.ts';
import { createPerceive } from '../src/autonomy/runtime.perceive.ts';
import { readSemanticBatch } from '../src/autonomy/semanticJson.ts';
import { fetchWithRetry } from '../src/vlm/providers/types.ts';

function gate() {
  let release!: () => void;
  const done = new Promise<void>(resolve => { release = resolve; });
  return { done, release };
}
const action: StepRecord['action'] = {
  kind: 'click', riskTier: 'benign', utility: 1, rationale: 'Select region', expectedEffect: 'South',
  target: { label: 'Region', center: { x: 50, y: 30 }, bbox: { x0: 20, y0: 20, x1: 80, y1: 40 } },
};
function fixture() {
  let elapsed = 0;
  const effects: string[] = [];
  const now = () => 10_000 + elapsed;
  const deps: AutonomyDeps = {
    goal: new GoalStateMachine({
      goal: 'Select South', successCriteria: ['South'], timeBudgetSec: 1, maxSteps: 3,
    }, now),
    now, sleep: async () => {},
    perceive: async () => composeSnapshot({
      width: 800, height: 600, dhash: 'aaaaaaaaaaaa0000', ocrText: 'Region', now: now(),
    }),
    policy: { decide: async () => ({ action, candidates: [action], uncertain: false, degraded: false }) },
    execute: async () => { effects.push('send'); return { outcome: 'progress' }; },
    criteriaRecheck: async () => 'South',
    releaseInputHolds: async () => { effects.push('cleanup'); },
  };
  return { deps, effects, advance: (ms: number) => { elapsed += ms; } };
}

test('one budget across observations, including an answer at the exact cutoff', async () => {
  const f = fixture();
  const original = f.deps.policy;
  f.deps.beforePerceive = async () => { f.advance(450); };
  f.deps.policy = { decide: async ctx => {
    assert.ok(taskTimeRemaining() <= 550);
    f.advance(550);
    return original.decide(ctx);
  } };
  const result = await runAutonomousLoop(f.deps);
  assert.equal(result.phase, 'aborted');
  assert.equal(result.deadlineStage, 'policy');
  assert.deepEqual(f.effects, ['cleanup']);
});

test('normal path still commits once and has no deadline marker', async () => {
  const f = fixture();
  const result = await runAutonomousLoop(f.deps);
  assert.equal(result.phase, 'achieved');
  assert.ok(!('deadlineStage' in result));
  assert.deepEqual(f.effects, ['send', 'cleanup']);
});

for (const unknown of [false, true]) {
  test('a slow write is joined, never replayed or promoted, unknown=' + unknown, async () => {
    const f = fixture();
    f.deps.execute = async () => {
      assert.equal(observationSignal(), undefined);
      f.effects.push('send');
      f.advance(1100);
      await turn();
      assert.ok(taskExpired());
      f.effects.push('returned');
      return unknown ? { outcome: 'error', browserFormCommit: 'unknown' } : { outcome: 'progress' };
    };
    const result = await runAutonomousLoop(f.deps);
    assert.equal(result.phase, unknown ? 'blocked' : 'aborted');
    if (unknown) assert.equal(result.browserFormCommit, 'unknown');
    assert.equal(result.trajectory.length, 1);
    assert.deepEqual(f.effects, ['send', 'returned', 'cleanup']);
  });
}

test('queued input rechecks time even if it was admissible when enqueued', async () => {
  const held = gate();
  const first = serialize(() => held.done);
  let elapsed = 0;
  const task = new TaskDeadline(1000, () => elapsed);
  let sent = false;
  const queued = task.dispatch(() => serialize(() => dispatchQueuedInput(async () => { sent = true; })));
  elapsed = 1000;
  held.release();
  await first;
  await assert.rejects(queued, /expired/);
  assert.equal(sent, false);
  await serialize(async () => { assert.ok(!taskExpired()); });
});

test('a cleanup obligation has no authority to inject expired ordinary input', async () => {
  let time = 0;
  let ran = false;
  await new TaskDeadline(2000, () => time).dispatch(async () => {
    time = 2001;
    await serializeCleanup(async () => {
      ran = true;
      assert.throws(checkInputTime, IoTimeoutError);
      await assert.rejects(serialize(async () => assert.fail('expired child'), 0), IoTimeoutError);
    });
  });
  assert.equal(ran, true);
});

test('siblings stay serialized after a nested timeout, even after the parent caller returns', async () => {
  const entered = gate(), resume = gate(), events: string[] = [];
  let first!: Promise<void>, second!: Promise<void>;
  const outer = serialize(async () => {
    first = serialize(async () => {
      events.push('first');
      entered.release();
      await resume.done;
      events.push('settled');
    }, 40);
    second = serialize(async () => { events.push('sibling'); }, 0);
    await entered.done;
    await assert.rejects(first, IoTimeoutError);
  }, 0);
  const outside = serialize(async () => { events.push('outside'); }, 0);
  try {
    await outer;
    await turn();
    assert.deepEqual(events, ['first']);
  } finally {
    resume.release();
    await Promise.all([second, outside]);
  }
  assert.deepEqual(events, ['first', 'settled', 'sibling', 'outside']);
});

test('a detached descendant inherits the original deadline while waiting for a new turn', async () => {
  const later = gate(), started = gate(), resume = gate();
  let expired!: Promise<void>;
  await serialize(async () => {
    expired = later.done.then(() => serialize(async () => assert.fail('late input'), 0));
  }, 60);
  const other = serialize(async () => { started.release(); await resume.done; }, 0);
  await started.done;
  later.release();
  try {
    await assert.rejects(expired, (error: unknown) =>
      error instanceof IoTimeoutError && error.phase === 'queued' && error.budget === 'io');
  } finally {
    resume.release();
    await other;
  }
});

test('an explicit child deadline survives synchronous timer starvation', async () => {
  let sent = false, cancelled = 0;
  const pause = () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 30);
  await serialize(async () => {
    const child = serialize(async () => {
      pause();
      assert.throws(checkInputTime, IoTimeoutError);
      await assert.rejects(serialize(async () => { sent = true; }, 0), IoTimeoutError);
    }, 10, () => { cancelled++; });
    await assert.rejects(child, IoTimeoutError);
  }, 0);
  assert.equal(sent, false);
  assert.equal(cancelled, 1);
  await assert.rejects(serialize(async () => { pause(); return 'late'; }, 10), IoTimeoutError);
});

test('a failing asynchronous cancellation hook does not poison a healthy follower', async () => {
  const held = gate();
  const first = serialize(() => held.done, 0);
  let calls = 0, cancels = 0;
  const queued = serialize(async () => { calls++; }, 25, async () => {
    cancels++;
    throw new Error('abandoned consumer');
  });
  try { await assert.rejects(queued, IoTimeoutError); }
  finally { held.release(); await first; }
  await serialize(async () => {}, 0);
  assert.deepEqual([calls, cancels], [0, 1]);
});

test('a started focus change is joined even when the surrounding observation expires', async () => {
  const effect = gate();
  const aborted = gate();
  const d = new TaskDeadline(35);
  let returned = false;
  const read = d.observe('focus', async () => {
    observationSignal()!.addEventListener('abort', aborted.release);
    await serialize(() => dispatchQueuedInput(() => effect.done));
  }).finally(() => { returned = true; });
  await aborted.done;
  await turn();
  assert.equal(returned, false);
  effect.release();
  await assert.rejects(read, /deadline/);
});

test('deadline follows the weaker parent budget and stays out of unrelated calls', async () => {
  let time = 0;
  const parent = new TaskDeadline(1000, () => time);
  const child = parent.dispatch(() => new TaskDeadline(5000));
  time = 1000;
  let called = false;
  await assert.rejects(child.observe('child', () => { called = true; }), /deadline/);
  assert.equal(called, false);
  assert.equal(taskTimeRemaining(), Infinity);
  assert.equal(observationSignal(), undefined);
});

test('a cancelled model request cannot start a retry after the caller has left', async () => {
  let count = 0;
  let requestSignal: AbortSignal | null | undefined;
  const d = new TaskDeadline(45);
  let response!: ReturnType<typeof fetchWithRetry>;
  await assert.rejects(d.observe('model', () => {
    response = fetchWithRetry({
      doFetch: async (_url, init) => {
        ++count;
        requestSignal = init?.signal;
        return new Promise<Response>(() => {});
      },
      url: 'https://unused.invalid', init: {}, maxRetries: 3, timeoutMs: 5000,
    });
    return response;
  }), /deadline/);
  assert.equal(requestSignal?.aborted, true);
  assert.equal((await response).failureKind, 'aborted');
  assert.equal(count, 1);
});

test('late OCR cannot replace a newer frame after an observation timeout', async () => {
  const late = gate();
  const ref = { current: null };
  const perceive = createPerceive({
    capture: async () => Buffer.from('fake frame'),
    imageSize: async () => ({ width: 400, height: 240 }),
    dhashOf: async () => 'd'.repeat(16),
    readWords: async () => { await late.done; return []; },
    lastSnapshotRef: ref,
  });
  let pending!: ReturnType<typeof perceive>;
  await assert.rejects(new TaskDeadline(35).observe('ocr', () => (pending = perceive())), /deadline/);
  late.release();
  await assert.rejects(pending, /deadline/);
  assert.equal(ref.current, null);
});

test('replayable inbox pull expires without acknowledging late data', async () => {
  const f = fixture();
  f.deps.semanticUpdates = {
    replayableDrain: true,
    drain: async () => {
      assert.ok(observationSignal());
      f.advance(1001);
      return [{}];
    },
    acknowledge: () => { f.effects.push('ack'); },
  };
  const result = await runAutonomousLoop(f.deps);
  assert.equal(result.deadlineStage, 'semantic-pull');
  assert.notEqual(result.phase, 'achieved');
  assert.deepEqual(f.effects, ['cleanup']);
});

for (const protocol of ['IMAP', 'HTTP'] as const) {
  test(protocol + ' uses the remaining read budget and cancels ignored transport', async () => {
    let received: AbortSignal | undefined;
    const d = new TaskDeadline(50);
    const read = d.observe('inbox', () => readSemanticBatch(protocol, 5000, async (signal, until) => {
      received = signal;
      assert.ok(until - performance.now() <= 51);
      return new Promise<never>(() => {});
    }));
    await assert.rejects(read, /deadline|timeout/);
    assert.equal(received?.aborted, true);
  });
}
