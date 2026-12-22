import { afterEach, beforeEach, test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Config } from '../src/config.ts';
import { system } from '../src/system.ts';
import { journal, readDurableActionLifecycleWal } from '../src/journal.ts';
import {
  buildAutonomyStack,
  createExecute,
  type RuntimeDeps,
  type RuntimePolicyAction,
} from '../src/autonomy/index.ts';
import { composeSnapshot, type WorldSnapshot } from '../src/autonomy/worldSnapshot.ts';
import { normalizeRuntimeProfile } from '../src/physicalExecution/runtimeProfile.ts';
import type { SurfaceDirectorPort } from '../src/autonomy/surfaceDirector.ts';
import { skillLibrary } from '../src/skillLibrary.ts';
import { CausalSpine } from '../src/kernel/causalSpine.ts';

const HASH_A = 'aaaaaaaaaaaaaaaa';
const HASH_B = 'bbbbbbbbbbbbbbbb';

function snapshot(dhash = HASH_A): WorldSnapshot {
  return composeSnapshot({
    width: 512,
    height: 384,
    dhash,
    now: 1_000,
  });
}

function config(overrides: Partial<Config> = {}): Config {
  return {
    autonomyEnabled: true,
    autonomyW1Exec: false,
    autonomyW1FrameGate: false,
    actionSpineLifecycle: false,
    actionSpineLifecycleAudit: false,
    ...overrides,
  } as Config;
}

type RuntimeTestDeps = RuntimeDeps & {
  spec: { goal: string; successCriteria: string[] } | (() => { goal: string; successCriteria: string[] });
  width: number;
  height: number;
};

function runtimeDeps(overrides: Partial<RuntimeTestDeps> = {}): RuntimeTestDeps {
  return {
    capture: async () => Buffer.from([1]),
    imageSize: async () => ({ width: 512, height: 384 }),
    dhashOf: async () => HASH_B,
    readWords: async () => [],
    now: () => 1_000,
    sleep: async () => {},
    lastSnapshotRef: { current: snapshot() },
    spec: { goal: 'g', successCriteria: [] },
    width: 512,
    height: 384,
    ...overrides,
  };
}

function clickAction(): RuntimePolicyAction {
  return {
    kind: 'click',
    target: { label: 'target', center: { x: 256, y: 192 }, bbox: { x0: 200, y0: 160, x1: 312, y1: 224 } },
    payload: {},
    rationale: 'test',
    expectedEffect: 'test',
    utility: 0.5,
    riskTier: 'benign',
  };
}

function typeAction(text = 'hello world'): RuntimePolicyAction {
  return { ...clickAction(), kind: 'type', target: undefined, payload: { text } };
}

function scrollAction(): RuntimePolicyAction {
  return { ...clickAction(), kind: 'scroll', target: undefined, payload: { direction: 'down', amount: 3 } };
}

function hotkeyAction(): RuntimePolicyAction {
  return { ...clickAction(), kind: 'hotkey', target: undefined, payload: { keys: ['f5'] } };
}

function dragAction(): RuntimePolicyAction {
  return { ...clickAction(), kind: 'drag', payload: { end: { x: 300, y: 200 } } };
}

function auditRows(): Array<Record<string, any>> {
  return journal.list(false).filter(entry => entry.tool === 'ACTION_LIFECYCLE');
}

function mockScreenSize(t: TestContext): void {
  t.mock.method(system, 'getScreenSize', async () => ({ width: 512, height: 384 }));
}

beforeEach(() => {
  journal.reset();
  journal.configure(true, '', 1000);
  skillLibrary.reset();
});

afterEach(() => {
  journal.reset();
  journal.configure(true, '', 1000);
  skillLibrary.reset();
});

test('autonomy lifecycle config wiring is opt-in and explicit injection wins', () => {
  const off = runtimeDeps();
  buildAutonomyStack(config(), off);
  assert.equal(off.actionSpineLifecycle, undefined);
  assert.equal(off.actionSpineLifecycleAudit, undefined);

  const on = runtimeDeps();
  buildAutonomyStack(config({ actionSpineLifecycle: true, actionSpineLifecycleAudit: true }), on);
  assert.equal(on.actionSpineLifecycle, true);
  assert.equal(on.actionSpineLifecycleAudit, true);

  const explicit = runtimeDeps({ actionSpineLifecycle: false, actionSpineLifecycleAudit: false });
  buildAutonomyStack(config({ actionSpineLifecycle: true, actionSpineLifecycleAudit: true }), explicit);
  assert.equal(explicit.actionSpineLifecycle, false);
  assert.equal(explicit.actionSpineLifecycleAudit, false);
});

test('autonomy lifecycle default off and audit off add no journal marker', async t => {
  mockScreenSize(t);
  t.mock.method(system, 'clickMouse', async (...args: unknown[]) => { await (args[6] as (() => Promise<unknown>) | undefined)?.(); });
  const execute = createExecute(runtimeDeps({ actionSpineLifecycleAudit: true }));
  const out = await execute(clickAction());
  assert.equal(out.outcome, 'progress');
  assert.equal(auditRows().length, 0);

  const executeNoAudit = createExecute(runtimeDeps({ actionSpineLifecycle: true, actionSpineLifecycleAudit: false }));
  const outNoAudit = await executeNoAudit(clickAction());
  assert.equal(outNoAudit.outcome, 'progress');
  assert.equal(auditRows().length, 0);
});

test('autonomy click writes one boundary-crossed lifecycle marker', async t => {
  mockScreenSize(t);
  let clicks = 0;
  t.mock.method(system, 'clickMouse', async (...args: unknown[]) => {
    await (args[6] as (() => Promise<unknown>) | undefined)?.();
    clicks++;
  });
  const execute = createExecute(runtimeDeps({ actionSpineLifecycle: true, actionSpineLifecycleAudit: true }));
  const out = await execute(clickAction());
  assert.equal(out.outcome, 'progress');
  assert.equal(out.physicalDispatches, 1);
  assert.equal(clicks, 1);
  const rows = auditRows();
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.args.actionKey, 'autonomy:click');
  assert.equal(rows[0]?.args.boundaryCrossed, true);
  assert.equal(rows[0]?.args.settlement, 'not-applicable');
  assert.equal(rows[0]?.args.trace.some((event: any) => event.reason === 'autonomy-progress'), true);
});

test('autonomy runtime projects a verified causal spine alongside the ordinary outcome', async t => {
  mockScreenSize(t);
  t.mock.method(system, 'clickMouse', async (...args: unknown[]) => {
    await (args[6] as (() => Promise<unknown>) | undefined)?.();
  });
  const spine = new CausalSpine({ runId: 'runtime-secret-correlation' });
  const execute = createExecute(runtimeDeps({ actionSpineLifecycle: true, causalSpine: spine }));
  const out = await execute(clickAction());
  assert.equal(out.outcome, 'progress');
  assert.ok(out.causalEvidence);
  assert.equal(out.causalEvidence?.stage, 'terminal');
  assert.equal(spine.validate().ok, true);
  assert.equal(JSON.stringify(out.causalEvidence).includes('runtime-secret-correlation'), false);
});

test('autonomy durable lifecycle writes correlated intent, boundary and settlement WAL events', async t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-autonomy-durable-'));
  const wal = path.join(dir, 'journal.jsonl.wal');
  journal.configure(true, path.join(dir, 'journal.jsonl'), 1000);
  try {
    mockScreenSize(t);
    let clicks = 0;
    t.mock.method(system, 'clickMouse', async (...args: unknown[]) => {
      await (args[6] as (() => Promise<unknown>) | undefined)?.();
      clicks++;
    });
    const execute = createExecute(runtimeDeps({ actionSpineLifecycle: true, actionSpineLifecycleDurable: true }));
    const out = await execute(clickAction());
    assert.equal(out.outcome, 'progress');
    assert.equal(clicks, 1);
    const events = readDurableActionLifecycleWal(wal).rows.map(row => row.event);
    assert.deepEqual(events.map(event => event.stage), ['intent', 'boundary', 'settlement']);
    assert.equal(new Set(events.map(event => event.lifecycleId)).size, 1);
    assert.equal(events[0]?.actionKey, 'autonomy:click');
    assert.equal(events[2]?.settlement, 'not-applicable');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('autonomy final-guard rejection aborts before physical dispatch', async t => {
  mockScreenSize(t);
  let spec = { goal: 'g', successCriteria: ['old'] };
  let clicks = 0;
  t.mock.method(system, 'clickMouse', async (...args: unknown[]) => {
    spec = { goal: 'g', successCriteria: ['new'] };
    await (args[6] as (() => Promise<unknown>) | undefined)?.();
    clicks++;
  });
  const execute = createExecute(runtimeDeps({
    actionSpineLifecycle: true,
    actionSpineLifecycleAudit: true,
    spec: () => spec,
  }));
  const out = await execute(clickAction());
  assert.equal(out.outcome, 'no_effect');
  assert.equal(out.dispatchFreshness, 'stale');
  assert.equal(out.physicalDispatches, undefined);
  assert.equal(clicks, 0);
  const rows = auditRows();
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.args.boundaryCrossed, false);
  assert.equal(rows[0]?.args.trace.some((event: any) => event.phase === 'aborted'), true);
  assert.equal(rows[0]?.args.trace.some((event: any) => event.reason === 'dispatch-failed'), true);
});

test('autonomy fencing is checked again inside the physical dispatch guard', async t => {
  mockScreenSize(t);
  let held = true;
  let clicks = 0;
  t.mock.method(system, 'clickMouse', async (...args: unknown[]) => {
    // Simulate an external lease cleanup after the outer preflight but before
    // the host executor crosses its final input boundary.
    held = false;
    await (args[6] as (() => Promise<unknown>) | undefined)?.();
    clicks++;
  });
  const execute = createExecute(runtimeDeps({
    physicalDispatchFence: () => held || 'test fencing lost',
  }));
  const out = await execute(clickAction());
  assert.equal(out.outcome, 'no_effect');
  assert.equal(out.dispatchFreshness, 'stale');
  assert.equal(out.physicalDispatches, undefined);
  assert.equal(clicks, 0);
});

test('autonomy missing boundary fails closed instead of reporting a physical dispatch', async t => {
  mockScreenSize(t);
  t.mock.method(system, 'clickMouse', async () => {});
  const execute = createExecute(runtimeDeps({ actionSpineLifecycle: true, actionSpineLifecycleAudit: true }));
  const out = await execute(clickAction());
  assert.equal(out.outcome, 'error');
  assert.equal(out.physicalDispatches, undefined);
  const rows = auditRows();
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.args.boundaryCrossed, false);
  assert.equal(rows[0]?.args.trace.some((event: any) => event.reason === 'autonomy-boundary-missing'), true);
});

test('autonomy no-effect finalization records the world verdict exactly once', async t => {
  mockScreenSize(t);
  t.mock.method(system, 'clickMouse', async (...args: unknown[]) => { await (args[6] as (() => Promise<unknown>) | undefined)?.(); });
  const execute = createExecute(runtimeDeps({
    actionSpineLifecycle: true,
    actionSpineLifecycleAudit: true,
    dhashOf: async () => HASH_A,
  }));
  const out = await execute(clickAction());
  assert.equal(out.outcome, 'no_effect');
  assert.equal(out.physicalDispatches, 1);
  const rows = auditRows();
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.args.trace.some((event: any) => event.reason === 'autonomy-no-effect'), true);
  assert.equal(rows[0]?.args.trace.filter((event: any) => event.kind === 'finish').length, 1);
});

test('autonomy type lifecycle marker excludes typed text', async t => {
  mockScreenSize(t);
  let typed = 0;
  t.mock.method(system, 'typeText', async (...args: unknown[]) => {
    await (args[3] as (() => Promise<unknown>) | undefined)?.();
    typed++;
    return { typed_chars: 11 };
  });
  const execute = createExecute(runtimeDeps({ actionSpineLifecycle: true, actionSpineLifecycleAudit: true }));
  const out = await execute(typeAction());
  assert.equal(out.outcome, 'progress', JSON.stringify(out));
  assert.equal(out.physicalDispatches, 1, JSON.stringify(out));
  assert.equal(typed, 1);
  const rows = auditRows();
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.args.actionKey, 'autonomy:type');
  assert.equal(rows[0]?.args.boundaryCrossed, true);
  assert.equal(JSON.stringify(rows).includes('hello world'), false);
});

test('autonomy scroll and hotkey lifecycles mark their final guards', async t => {
  mockScreenSize(t);
  let scrolls = 0;
  let hotkeys = 0;
  t.mock.method(system, 'scroll', async (...args: unknown[]) => {
    await (args[3] as (() => Promise<unknown>) | undefined)?.();
    scrolls++;
  });
  t.mock.method(system, 'pressHotkey', async (...args: unknown[]) => {
    await (args[2] as ((keys: readonly string[]) => Promise<void>) | undefined)?.(args[0] as string[]);
    hotkeys++;
  });
  const execute = createExecute(runtimeDeps({ actionSpineLifecycle: true, actionSpineLifecycleAudit: true }));
  const scrollOut = await execute(scrollAction());
  const hotkeyOut = await execute(hotkeyAction());
  assert.equal(scrollOut.outcome, 'progress', JSON.stringify(scrollOut));
  assert.equal(hotkeyOut.outcome, 'progress', JSON.stringify(hotkeyOut));
  assert.equal(scrolls, 1);
  assert.equal(hotkeys, 1);
  const rows = auditRows();
  assert.deepEqual(rows.map(row => row.args.actionKey), ['autonomy:scroll:down:3', 'autonomy:hotkey']);
  assert.ok(rows.every(row => row.args.boundaryCrossed === true));
  assert.equal(JSON.stringify(rows).includes('"f5"'), false);
  assert.equal(rows.some(row => Object.hasOwn(row.args, 'keys')), false);
});

test('autonomy scroll keeps the queued-semantic guard with lifecycle off and orders it before the boundary', async t => {
  mockScreenSize(t);
  let spec = { goal: 'g', successCriteria: ['old'] };
  let guards = 0;
  let scrolls = 0;
  t.mock.method(system, 'scroll', async (...args: unknown[]) => {
    const guard = args[3] as (() => void | Promise<void>) | undefined;
    assert.equal(typeof guard, 'function');
    guards++;
    spec = { goal: 'g', successCriteria: ['new'] };
    try {
      await guard?.();
    } finally {
      spec = { goal: 'g', successCriteria: ['old'] };
    }
    scrolls++;
  });

  const off = createExecute(runtimeDeps({ spec: () => spec }));
  const offOut = await off(scrollAction());
  assert.equal(offOut.outcome, 'no_effect');
  assert.equal(offOut.dispatchFreshness, 'stale');
  assert.equal(scrolls, 0);
  assert.equal(guards, 1);
  assert.equal(auditRows().length, 0);

  const on = createExecute(runtimeDeps({
    actionSpineLifecycle: true,
    actionSpineLifecycleAudit: true,
    spec: () => spec,
  }));
  const onOut = await on(scrollAction());
  assert.equal(onOut.outcome, 'no_effect');
  assert.equal(onOut.dispatchFreshness, 'stale');
  assert.equal(scrolls, 0);
  assert.equal(guards, 2);
  const rows = auditRows();
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.args.boundaryCrossed, false);
  assert.equal(rows[0]?.args.trace.some((event: any) => event.phase === 'aborted'), true);
  assert.equal(rows[0]?.args.trace.some((event: any) => event.reason === 'dispatch-failed'), true);
});

test('autonomy drag lifecycle wraps the injected physical port', async t => {
  mockScreenSize(t);
  let drags = 0;
  const execute = createExecute(runtimeDeps({
    actionSpineLifecycle: true,
    actionSpineLifecycleAudit: true,
    drag: async (_sx, _sy, _ex, _ey, _size, guard) => {
      await guard?.();
      drags++;
      return { ok: true };
    },
  }));
  const out = await execute(dragAction());
  assert.equal(out.outcome, 'progress');
  assert.equal(drags, 1);
  const rows = auditRows();
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.args.actionKey, 'autonomy:drag');
  assert.equal(rows[0]?.args.boundaryCrossed, true);
});

test('autonomy handler error after dispatch finalizes the pending lifecycle as autonomy-error', async t => {
  mockScreenSize(t);
  t.mock.method(system, 'clickMouse', async (...args: unknown[]) => {
    await (args[6] as (() => Promise<unknown>) | undefined)?.();
  });
  const execute = createExecute(runtimeDeps({
    actionSpineLifecycle: true,
    actionSpineLifecycleAudit: true,
    focus: {
      predicted: () => ({ x: -1, y: -1, extrapolated: false }),
      set: () => { throw new Error('focus bookkeeping exploded'); },
    },
  }));
  const out = await execute(clickAction());
  assert.equal(out.outcome, 'error');
  const rows = auditRows();
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.args.boundaryCrossed, true);
  assert.equal(rows[0]?.args.trace.some((event: any) => event.reason === 'autonomy-error'), true);
  assert.equal(rows[0]?.args.trace.filter((event: any) => event.kind === 'finish').length, 1);
});

test('autonomy post-boundary dispatch exception records one failed lifecycle', async t => {
  mockScreenSize(t);
  t.mock.method(system, 'clickMouse', async (...args: unknown[]) => {
    await (args[6] as (() => Promise<unknown>) | undefined)?.();
    throw new Error('transport lost after dispatch');
  });
  const execute = createExecute(runtimeDeps({ actionSpineLifecycle: true, actionSpineLifecycleAudit: true }));
  const out = await execute(clickAction());
  assert.equal(out.outcome, 'error');
  assert.equal(out.physicalDispatches, undefined);
  const rows = auditRows();
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.args.boundaryCrossed, true);
  assert.equal(rows[0]?.args.trace.some((event: any) => event.phase === 'failed'), true);
  assert.equal(rows[0]?.args.trace.some((event: any) => event.reason === 'dispatch-failed'), true);
});

test('autonomy macro writes one lifecycle marker per physical step', async t => {
  mockScreenSize(t);
  skillLibrary.configure(true, '', 50);
  const skill = skillLibrary.induce('autonomy lifecycle macro', [
    { tool: 'click_mouse', args: { x: 0.5, y: 0.5, target_description: 'target' } },
    { tool: 'type_text', args: { text: 'hello' } },
  ]);
  assert.ok(skill);
  skillLibrary.recordOutcome(skill.id, true);
  let clicks = 0;
  let typed = 0;
  t.mock.method(system, 'clickMouse', async (...args: unknown[]) => {
    await (args[6] as (() => Promise<unknown>) | undefined)?.();
    clicks++;
  });
  t.mock.method(system, 'typeText', async (...args: unknown[]) => {
    await (args[3] as (() => Promise<unknown>) | undefined)?.();
    typed++;
    return { typed_chars: 5 };
  });
  const execute = createExecute(runtimeDeps({
    actionSpineLifecycle: true,
    actionSpineLifecycleAudit: true,
    lastSnapshotRef: {
      current: composeSnapshot({
        width: 512,
        height: 384,
        dhash: HASH_A,
        localElements: [{ label: 'target', bbox: { x0: 200, y0: 160, x1: 312, y1: 224 }, confidence: 0.9 }],
        ocrText: 'target',
        now: 1_000,
      }),
    },
  }));
  const out = await execute({
    kind: 'macro',
    payload: { skillId: skill.id },
    rationale: 'test',
    expectedEffect: 'test',
    utility: 0.5,
    riskTier: 'benign',
  });
  assert.equal(out.outcome, 'progress');
  assert.equal(clicks, 1);
  assert.equal(typed, 1);
  const rows = auditRows();
  assert.deepEqual(rows.map(row => row.args.actionKey), ['macro:click_mouse', 'macro:type_text']);
  assert.ok(rows.every(row => row.args.boundaryCrossed === true));
  assert.ok(rows.every(row => row.args.trace.some((event: any) => event.reason === 'autonomy-progress')));
});

test('autonomy lifecycle marker carries the fixed surface', async t => {
  const profile = normalizeRuntimeProfile({
    status: 'ok',
    version: '0.10.0',
    platform: 'win32',
    screen: { width: 512, height: 384 },
    capabilities: ['click', 'type'],
    switch_window_method: 'native',
    ui_funnel: { l1_tree: 'available', l2_ocr: 'available', l3_vlm: 'disabled' },
    screenshot_transport: 'shm',
    execution_features: { surface_routing: true, expected_window_identity: true },
    surfaces: { host: ['host:0', 'host:1'], android: [], android_probed: true },
    controllers: ['screen', 'input'],
    pixel_domain: { pixel_domain: 'physical' },
    auth: { pid_attestation: true, capability_token: true },
  });
  const director: SurfaceDirectorPort = {
    resolve: () => ({ ok: true, surface: 'host:1', reason: 'configured', profile }),
    current: () => 'host:1',
    snapshot: () => profile,
    reset: () => {},
  };
  t.mock.method(system, 'getSurfaceSize', async () => ({ width: 512, height: 384 }));
  t.mock.method(system, 'clickMouseSurface', async (...args: unknown[]) => {
    await (args[6] as (() => Promise<unknown>) | undefined)?.();
  });
  const execute = createExecute(runtimeDeps({
    actionSpineLifecycle: true,
    actionSpineLifecycleAudit: true,
    surfaceDirector: director,
  }));
  const out = await execute(clickAction());
  assert.equal(out.outcome, 'progress');
  const rows = auditRows();
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.args.surface, 'host:1');
  assert.equal(rows[0]?.args.boundaryCrossed, true);
});
