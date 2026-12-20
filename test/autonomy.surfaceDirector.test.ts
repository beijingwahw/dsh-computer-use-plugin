import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import type { Config } from '../src/config.ts';
import * as physicalBackend from '../src/physicalBackend.ts';
import { normalizeRuntimeProfile } from '../src/physicalExecution/runtimeProfile.ts';
import { system } from '../src/system.ts';
import {
  buildAutonomyStack,
  createExecute,
  runAutonomousLoop,
  GoalStateMachine,
  RuntimeSurfaceDirector,
  type RuntimeDeps,
} from '../src/autonomy/index.ts';

const HASH = 'a'.repeat(64);

function config(overrides: Record<string, unknown> = {}): Config {
  return {
    autonomyEnabled: true,
    autonomySurfaceDirector: true,
    autonomySurface: 'host:1',
    autonomyEvidenceGraph: true,
    autonomyVlmWhenUncertain: false,
    ...overrides,
  } as Config;
}

function health(overrides: Record<string, unknown> = {}): any {
  return {
    status: 'ok',
    version: '0.10.0',
    platform: 'win32',
    screen: { width: 1000, height: 500 },
    capabilities: ['click', 'type'],
    switch_window_method: 'native',
    ui_funnel: { l1_tree: 'available', l2_ocr: 'available', l3_vlm: 'disabled' },
    screenshot_transport: 'shm',
    execution_features: { surface_routing: true, expected_window_identity: true },
    surfaces: {
      host: ['host:0', 'host:1'],
      android: ['android:emu-5554'],
      android_probed: true,
    },
    controllers: ['screen', 'input', 'android'],
    pixel_domain: { pixel_domain: 'physical' },
    auth: { pid_attestation: true, capability_token: true },
    ...overrides,
  };
}

function installBackend(source: any): () => number {
  let calls = 0;
  physicalBackend._setAdapterForTests({
    health: async () => {
      calls++;
      return { ok: true, value: source };
    },
  } as never, source);
  return () => calls;
}

function fakeDeps(captures: unknown[][], overrides: Partial<RuntimeDeps> = {}): RuntimeDeps {
  return {
    capture: async (...args: unknown[]) => {
      captures.push(args);
      return Buffer.from([1]);
    },
    imageSize: async () => ({ width: 1000, height: 500 }),
    dhashOf: async () => HASH,
    readWords: async () => [],
    groundVlm: async () => [],
    now: () => 1_000,
    sleep: async () => {},
    pilotId: 'pilot-surface',
    ...overrides,
  };
}

function clickAction(surface?: string): any {
  return {
    kind: 'click',
    target: {
      label: 'OK',
      center: { x: 500, y: 250 },
      bbox: { x0: 450, y0: 220, x1: 550, y1: 280 },
    },
    payload: surface === undefined ? {} : { surface },
  };
}

const savedSystem: Record<string, unknown> = {};
function patchSystem(values: Record<string, unknown>): void {
  const host = system as unknown as Record<string, unknown>;
  for (const [key, value] of Object.entries(values)) {
    if (!(key in savedSystem)) savedSystem[key] = host[key];
    host[key] = value;
  }
}

afterEach(() => {
  const host = system as unknown as Record<string, unknown>;
  for (const [key, value] of Object.entries(savedSystem)) host[key] = value;
  for (const key of Object.keys(savedSystem)) delete savedSystem[key];
  physicalBackend._reset_forTests();
});

test('Surface Director default off adds no director, health probe, or capture argument', async () => {
  const healthCalls = installBackend(health());
  const captures: unknown[][] = [];
  const deps = fakeDeps(captures);
  const stack = buildAutonomyStack(config({ autonomySurfaceDirector: false, autonomyEvidenceGraph: false }), deps);
  assert.equal(deps.surfaceDirector, undefined);
  assert.equal(deps.dragSurface, undefined);
  await stack.perceive();
  assert.deepEqual(captures, [[]]);
  assert.equal(healthCalls(), 0);
});

test('Surface Director config construction selects a declared host for perception and dispatch', async () => {
  const healthCalls = installBackend(health());
  const captures: unknown[][] = [];
  const deps = fakeDeps(captures);
  const stack = buildAutonomyStack(config(), deps);
  assert.ok(deps.surfaceDirector instanceof RuntimeSurfaceDirector);
  await stack.perceive();
  assert.deepEqual(captures, [['host:1']]);
  assert.equal(healthCalls(), 1);

  const sizes: string[] = [];
  const clicks: unknown[][] = [];
  patchSystem({
    getSurfaceSize: async (surface: string) => { sizes.push(surface); return { width: 1000, height: 500 }; },
    clickMouseSurface: async (...args: unknown[]) => { clicks.push(args); },
    getScreenSize: async () => { throw new Error('host screen size must not be used'); },
  });
  const execute = createExecute({ ...deps, spec: { goal: 'g', successCriteria: [] } });
  await execute(clickAction());
  assert.ok(sizes.length >= 1);
  assert.ok(sizes.every(surface => surface === 'host:1'));
  assert.equal(clicks.length, 1);
  assert.equal(clicks[0]?.[3], 'host:1');
  assert.ok(captures.every(args => args[0] === 'host:1'));
});

test('Surface Director derives a multi-host target from the trusted foreground window surface', async () => {
  installBackend(health());
  const captures: unknown[][] = [];
  const deps = fakeDeps(captures, { targetWindowId: 'win32:42' });
  patchSystem({
    getForegroundWindowIdentity: async () => ({ title: 'Target', windowId: 'win32:42', surface: 'host:1' }),
  });
  const stack = buildAutonomyStack(config({ autonomySurface: '' }), deps);
  assert.equal(typeof deps.surfaceHint, 'function');
  await stack.perceive();
  assert.deepEqual(captures, [['host:1']]);
});

test('Surface Director does not attach a window hint when disabled', () => {
  const deps = fakeDeps([], { targetWindowId: 'win32:42' });
  buildAutonomyStack(config({ autonomySurfaceDirector: false, autonomyEvidenceGraph: false }), deps);
  assert.equal(deps.surfaceHint, undefined);
});

test('Surface Director explicit injection wins over configured Android target', async () => {
  const healthCalls = installBackend(health());
  const director = new RuntimeSurfaceDirector({
    profileSource: () => normalizeRuntimeProfile(health()),
    configuredSurface: 'host:1',
  });
  const captures: unknown[][] = [];
  const deps = fakeDeps(captures, { surfaceDirector: director });
  buildAutonomyStack(config({ autonomySurface: 'android:emu-5554' }), deps);
  assert.equal(deps.surfaceDirector, director);
  await deps.surfaceDirector!.resolve();
  assert.equal(director.current(), 'host:1');
  assert.equal(healthCalls(), 0);
});

test('Surface Director keeps capture, freshness probe, dispatch, and evidence on one host', async () => {
  installBackend(health());
  const captures: unknown[][] = [];
  const samples: Array<string | undefined> = [];
  const deps = fakeDeps(captures, {
    probe: {
      sampleFrame: async opts => {
        samples.push(opts?.surface);
        return { dhash: HASH, regionDhash: HASH, frameId: 1, width: 1000, height: 500 };
      },
    },
  });
  const stack = buildAutonomyStack(config(), deps);
  await stack.perceive();
  patchSystem({
    getSurfaceSize: async () => ({ width: 1000, height: 500 }),
    clickMouseSurface: async () => {},
    getScreenSize: async () => { throw new Error('host screen size must not be used'); },
  });
  const execute = createExecute({ ...deps, spec: { goal: 'g', successCriteria: [] } });
  await execute(clickAction());
  assert.ok(captures.length >= 2);
  assert.ok(captures.every(args => args[0] === 'host:1'));
  assert.ok(samples.length > 0);
  assert.ok(samples.every(surface => surface === 'host:1'));
  const graph = deps.evidenceGraph!;
  const nodes = graph.query({ sessionId: 'pilot-surface', surface: 'host:1' });
  assert.ok(nodes.some(node => node.kind === 'observation'));
  assert.ok(nodes.some(node => node.kind === 'action' || node.kind === 'outcome'));
});

test('Surface Director routes Android capture/type without host UIA or value verification', async () => {
  installBackend(health());
  const captures: unknown[][] = [];
  const typeCalls: unknown[][] = [];
  let hostStructureCalls = 0;
  const deps = fakeDeps(captures, {
    probe: {
      sampleFrame: async () => ({ dhash: HASH, regionDhash: HASH, frameId: 2, width: 1080, height: 2400 }),
      hitTestPoint: async () => { hostStructureCalls++; return null; },
      cursorKind: async () => { hostStructureCalls++; return null; },
    },
  });
  const stack = buildAutonomyStack(config({ autonomySurface: 'android:emu-5554' }), deps);
  await stack.perceive();
  patchSystem({
    getSurfaceSize: async () => ({ width: 1080, height: 2400 }),
    typeText: async (...args: unknown[]) => { typeCalls.push(args); return { typed_chars: 5 }; },
    uiaValueVerificationAvailable: () => true,
    getScreenSize: async () => { throw new Error('host screen size must not be used'); },
  });
  const execute = createExecute({ ...deps, spec: { goal: 'g', successCriteria: [] } });
  await execute({ kind: 'type', payload: { text: 'hello' } } as any);
  assert.equal(typeCalls.length, 1);
  assert.equal(typeCalls[0]?.[2], 'android:emu-5554');
  assert.equal(typeCalls[0]?.[5], false);
  assert.equal(hostStructureCalls, 0);
  assert.ok(captures.every(args => args[0] === 'android:emu-5554'));
});

test('Surface Director rejects cross-surface actions before any physical dispatch', async () => {
  installBackend(health());
  const captures: unknown[][] = [];
  const deps = fakeDeps(captures, {
    surfaceDirector: new RuntimeSurfaceDirector({
      profileSource: () => normalizeRuntimeProfile(health()),
      configuredSurface: 'host:1',
    }),
  });
  buildAutonomyStack(config({ autonomySurface: 'host:1' }), deps);
  let sizeCalls = 0;
  let clickCalls = 0;
  patchSystem({
    getSurfaceSize: async () => { sizeCalls++; return { width: 1000, height: 500 }; },
    clickMouseSurface: async () => { clickCalls++; },
  });
  const execute = createExecute({ ...deps, spec: { goal: 'g', successCriteria: [] } });
  const result = await execute(clickAction('host:0'));
  assert.equal(result.outcome, 'error');
  assert.match(result.note ?? '', /surface-mismatch/);
  assert.equal(sizeCalls, 0);
  assert.equal(clickCalls, 0);
});

test('Surface Director passes the fixed surface to independent final-state observation', async () => {
  const requests: Array<{ surface?: string | null }> = [];
  const goal = new GoalStateMachine({ goal: 'g', successCriteria: ['done'], maxSteps: 1 }, () => 1_000);
  const result = await runAutonomousLoop({
    goal,
    perceive: async () => ({
      takenAt: 1_000,
      width: 1000,
      height: 500,
      dhash: HASH,
      elements: [],
      textDigest: 'done',
      popups: [],
      focusedRegion: null,
      sceneLabel: '',
      degraded: [],
    }),
    policy: {
      decide: async () => ({
        action: {
          kind: 'click',
          target: { label: 'OK', center: { x: 500, y: 250 }, bbox: { x0: 450, y0: 220, x1: 550, y1: 280 } },
          rationale: 'finish',
          expectedEffect: 'done',
          utility: 1,
          riskTier: 'benign',
        },
        uncertain: false,
        degraded: false,
      }),
    },
    execute: async () => ({ outcome: 'progress', criteriaEvidence: [{ index: 0, status: 'met' }] }),
    finalStateObserver: async request => {
      requests.push(request);
      return { status: 'pass' };
    },
    evidenceSurface: () => 'host:1',
    sleep: async () => {},
    now: () => 1_000,
  }, { maxSteps: 1 });
  assert.equal(result.phase, 'achieved');
  assert.equal(requests.length, 1);
  assert.equal(requests[0]?.surface, 'host:1');
});

test('Surface Director fails closed when the pinned surface disappears after perception', async () => {
  let current = health();
  const captures: unknown[][] = [];
  const deps = fakeDeps(captures, {
    surfaceDirector: new RuntimeSurfaceDirector({ profileSource: () => normalizeRuntimeProfile(current) }),
  });
  const stack = buildAutonomyStack(config({ autonomySurface: '' }), deps);
  await stack.perceive();
  current = health({ surfaces: { host: ['host:1'], android: [], android_probed: true } });
  let clickCalls = 0;
  patchSystem({
    getSurfaceSize: async () => ({ width: 1000, height: 500 }),
    clickMouseSurface: async () => { clickCalls++; },
  });
  const execute = createExecute({ ...deps, spec: { goal: 'g', successCriteria: [] } });
  const result = await execute(clickAction());
  assert.equal(result.outcome, 'error');
  assert.match(result.note ?? '', /surface-not-declared/);
  assert.equal(clickCalls, 0);
});
