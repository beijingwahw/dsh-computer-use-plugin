import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { Config as ConfigSchema, type Config } from '../src/config.ts';
import { system } from '../src/system.ts';
import {
  buildAutonomyStack,
  createExecute,
  type RuntimeDeps,
  type RuntimePolicyAction,
} from '../src/autonomy/index.ts';
import { composeSnapshot, type WorldSnapshot } from '../src/autonomy/worldSnapshot.ts';
import {
  VEP_GAMMAS,
  calibrateVep,
  type VepDecisionEvidence,
  type VepDistribution,
} from '../src/visualEvidencePersistence.ts';
import {
  VisualEvidencePersistenceRuntime,
  type VepProbePort,
  type VepProbeRequest,
} from '../src/autonomy/visualEvidencePersistenceRuntime.ts';

const HASH_A = 'aaaaaaaaaaaaaaaa';
const HASH_B = 'bbbbbbbbbbbbbbbb';
const BINDING = { agentId: 'agent-a', environmentId: 'desktop-clean' } as const;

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
function snapshot(): WorldSnapshot {
  return composeSnapshot({ width: 512, height: 384, dhash: HASH_A, now: 1_000 });
}
function runtimeDeps(overrides: Partial<RuntimeDeps> = {}): RuntimeDeps & {
  spec: { goal: string; successCriteria: string[] };
  width: number;
  height: number;
} {
  return {
    capture: async () => Buffer.from([1, 2, 3]),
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
function clickAction(riskTier: RuntimePolicyAction['riskTier'] = 'destructive'): RuntimePolicyAction {
  return {
    kind: 'click',
    target: { label: 'SECRET-TARGET', center: { x: 256, y: 192 }, bbox: { x0: 200, y0: 160, x1: 312, y1: 224 } },
    payload: {},
    rationale: 'SECRET-RATIONALE',
    expectedEffect: 'SECRET-EFFECT',
    utility: 0.5,
    riskTier,
  };
}
function distribution(click: number): VepDistribution {
  return { click: 1 - click, type: click };
}
function decision(click: number, retained: number): VepDecisionEvidence {
  return {
    part: 'type',
    decision: 'action-type',
    p1: distribution(click),
    p0: distribution(0.5),
    suppressed: VEP_GAMMAS.map(gamma => ({ gamma, distribution: distribution(0.5 + (click - 0.5) * retained) })),
  };
}
function calibration() {
  return calibrateVep(
    Array.from({ length: 6 }, (_, index) => [decision(0.55 + (index % 3) * 0.01, 0.2)]),
    { binding: BINDING, q: 98, minSamples: 2 },
  );
}
function probeFor(decisions: () => VepDecisionEvidence[], calls?: VepProbeRequest[]): VepProbePort {
  return {
    async probe(request) {
      calls?.push(request);
      return {
        frameDigest: request.frameDigest,
        actionDigest: request.actionDigest,
        surfaceDigest: request.surfaceDigest,
        binding: request.binding,
        decisions: decisions(),
      };
    },
  };
}
function mockClick(t: TestContext): () => number {
  let clicks = 0;
  t.mock.method(system, 'getScreenSize', async () => ({ width: 512, height: 384 }));
  t.mock.method(system, 'clickMouse', async (...args: unknown[]) => {
    await (args[6] as (() => Promise<unknown>) | undefined)?.();
    clicks++;
  });
  return () => clicks;
}

test('VEP config defaults off and stack wiring is opt-in with explicit injection winning', () => {
  const resolved = ConfigSchema as unknown as (input?: Record<string, unknown>) => Config;
  assert.equal(resolved({}).autonomyVepGate, false);
  const off = runtimeDeps();
  buildAutonomyStack(config(), off);
  assert.equal(off.vepGate, undefined);
  const on = runtimeDeps();
  buildAutonomyStack(config({ autonomyVepGate: true }), on);
  assert.equal(on.vepGate, true);
  const explicit = runtimeDeps({ vepGate: false });
  buildAutonomyStack(config({ autonomyVepGate: true }), explicit);
  assert.equal(explicit.vepGate, false);
});

test('VEP disabled preserves destructive dispatch and adds no evidence', async t => {
  const clicks = mockClick(t);
  let probes = 0;
  const execute = createExecute(runtimeDeps({
    vepGate: false,
    vepProbe: { probe: async () => { probes++; throw new Error('must-not-run'); } },
  }));
  const out = await execute(clickAction());
  assert.equal(out.outcome, 'progress');
  assert.equal(clicks(), 1);
  assert.equal(probes, 0);
  assert.equal(out.vepEvidence, undefined);
});

test('VEP enabled fails closed before destructive physical dispatch when dependencies are missing', async t => {
  const clicks = mockClick(t);
  const execute = createExecute(runtimeDeps({ vepGate: true }));
  const out = await execute(clickAction());
  assert.equal(out.outcome, 'error');
  assert.equal(out.physicalDispatches, 0);
  assert.equal(clicks(), 0);
  assert.equal(out.vepEvidence?.verdict.reasonCode, 'calibration-missing');
});

test('VEP review verdict blocks dispatch and exposes only secret-safe bound evidence', async t => {
  const clicks = mockClick(t);
  const calls: VepProbeRequest[] = [];
  const execute = createExecute(runtimeDeps({
    vepGate: true,
    vepCalibration: calibration(),
    vepProbe: probeFor(() => [decision(0.99, 0.98)], calls),
  }));
  const out = await execute(clickAction());
  assert.equal(out.outcome, 'error');
  assert.equal(out.physicalDispatches, 0);
  assert.equal(clicks(), 0);
  assert.equal(calls.length, 1);
  assert.equal(out.vepEvidence?.verdict.status, 'review');
  assert.equal(out.vepEvidence?.frameDigest, calls[0]?.frameDigest);
  assert.equal(out.vepEvidence?.actionDigest, calls[0]?.actionDigest);
  assert.doesNotMatch(JSON.stringify(out.vepEvidence), /SECRET-TARGET|SECRET-RATIONALE|SECRET-EFFECT|action-type|agent-a|desktop-clean/);
});

test('VEP allow verdict permits one dispatch and binds the exact frame/action/surface', async t => {
  const clicks = mockClick(t);
  const calls: VepProbeRequest[] = [];
  const execute = createExecute(runtimeDeps({
    vepGate: true,
    vepCalibration: calibration(),
    vepProbe: probeFor(() => [decision(0.56, 0.2)], calls),
  }));
  const out = await execute(clickAction());
  assert.equal(out.outcome, 'progress');
  assert.equal(clicks(), 1);
  assert.equal(calls.length, 1);
  assert.equal(out.vepEvidence?.verdict.status, 'allow');
  assert.equal(out.vepEvidence?.frameDigest, calls[0]?.frameDigest);
  assert.equal(out.vepEvidence?.actionDigest, calls[0]?.actionDigest);
  assert.equal(out.vepEvidence?.surfaceDigest, calls[0]?.surfaceDigest);
});

test('VEP ignores benign actions and rejects unsupported destructive macros at action entry', async t => {
  const clicks = mockClick(t);
  let probes = 0;
  const execute = createExecute(runtimeDeps({
    vepGate: true,
    vepProbe: { probe: async () => { probes++; throw new Error('must-not-run'); } },
  }));
  const benign = await execute(clickAction('benign'));
  assert.equal(benign.outcome, 'progress');
  assert.equal(probes, 0);
  assert.equal(benign.vepEvidence, undefined);
  const macro = await execute({ ...clickAction(), kind: 'macro', payload: { skillId: 1 } });
  assert.equal(macro.outcome, 'error');
  assert.equal(macro.vepEvidence?.verdict.reasonCode, 'unsupported-action');
  assert.equal(clicks(), 1);
});

test('VEP review blocks destructive browser DOM choice before the host driver is called', async () => {
  let driverCalls = 0;
  const execute = createExecute(runtimeDeps({
    vepGate: true,
    vepCalibration: calibration(),
    vepProbe: probeFor(() => [decision(0.99, 0.98)]),
    webBrowserChoice: {
      setChoice: async () => {
        driverCalls++;
        return { name: 'choice', type: 'checkbox', value: 'x', checked: true, validityValid: true, ariaInvalid: false };
      },
    } as never,
  }));
  const out = await execute({ ...clickAction(), payload: { value: 'x', checked: true } });
  assert.equal(out.outcome, 'error');
  assert.equal(out.physicalDispatches, 0);
  assert.equal(out.vepEvidence?.verdict.status, 'review');
  assert.equal(driverCalls, 0);
});

test('VEP runtime rejects unsupported destructive actions before probing', async () => {
  const runtime = new VisualEvidencePersistenceRuntime({
    calibration: calibration(),
    capture: async () => Buffer.from([1, 2, 3]),
    probe: { probe: async () => { throw new Error('must-not-run'); } },
  });
  await assert.rejects(
    runtime.prepare({ ...clickAction(), kind: 'macro', payload: { skillId: 1 } }, 'host:0'),
    (error: any) => {
      assert.equal(error.evidence.verdict.reasonCode, 'unsupported-action');
      return true;
    },
  );
});

test('VEP runtime summarizes payload coordinates, caches per action, and reset forces a fresh probe', async () => {
  const calls: VepProbeRequest[] = [];
  const runtime = new VisualEvidencePersistenceRuntime({
    calibration: calibration(),
    capture: async () => Buffer.from([1, 2, 3]),
    probe: probeFor(() => [decision(0.56, 0.2)], calls),
  });
  const action = { ...clickAction(), target: undefined, payload: { x: 0.25, y: 0.75 } };
  const first = await runtime.prepare(action, 'host:0');
  const second = await runtime.prepare(action, 'host:0');
  assert.equal(first, second);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0]?.action.click, { x: 0.25, y: 0.75, space: 'normalized' });
  runtime.reset();
  await runtime.prepare(action, 'host:0');
  assert.equal(calls.length, 2);
});

test('VEP runtime fails closed on invalid profile, missing probe, capture faults, and malformed replies', async () => {
  const action = clickAction();
  const valid = calibration();
  const cases: Array<[string, ConstructorParameters<typeof VisualEvidencePersistenceRuntime>[0]]> = [
    ['invalid-profile', { calibration: { ...valid, threshold: valid.threshold + 1 }, capture: async () => Buffer.from([1]), probe: probeFor(() => [decision(0.56, 0.2)]) }],
    ['probe-unavailable', { calibration: valid, capture: async () => Buffer.from([1]) }],
    ['probe-unavailable', { calibration: valid, capture: async () => { throw new Error('capture'); }, probe: probeFor(() => [decision(0.56, 0.2)]) }],
    ['probe-unavailable', { calibration: valid, capture: async () => Buffer.alloc(0), probe: probeFor(() => [decision(0.56, 0.2)]) }],
    ['probe-unavailable', { calibration: valid, capture: async () => Buffer.from([1]), probe: { probe: async () => { throw new Error('probe'); } } }],
    ['invalid-evidence', { calibration: valid, capture: async () => Buffer.from([1]), probe: { probe: async () => null as never } }],
  ];
  for (const [reasonCode, options] of cases) {
    const runtime = new VisualEvidencePersistenceRuntime(options);
    await assert.rejects(runtime.prepare(action, 'host:0'), (error: any) => {
      assert.equal(error.evidence.verdict.reasonCode, reasonCode);
      return true;
    });
  }
});

test('VEP runtime rejects reentrant preparation while a probe is in flight', async () => {
  let release!: (frame: Buffer) => void;
  const pendingFrame = new Promise<Buffer>(resolve => { release = resolve; });
  const runtime = new VisualEvidencePersistenceRuntime({
    calibration: calibration(),
    capture: async () => pendingFrame,
    probe: probeFor(() => [decision(0.56, 0.2)]),
  });
  const first = runtime.prepare(clickAction(), 'host:0');
  await Promise.resolve();
  await assert.rejects(runtime.prepare(clickAction(), 'host:0'), (error: any) => {
    assert.equal(error.evidence.verdict.reasonCode, 'invalid-evidence');
    return true;
  });
  release(Buffer.from([1, 2, 3]));
  assert.equal((await first)?.verdict.status, 'allow');
});

test('VEP runtime rejects frame, action, surface, and calibration-binding mismatches', async () => {
  const profile = calibration();
  const action = clickAction();
  const base = {
    calibration: profile,
    capture: async () => Buffer.from([1, 2, 3]),
  };
  for (const [reasonCode, mutate] of [
    ['binding-mismatch', (result: any) => { result.binding = { agentId: 'other', environmentId: 'other' }; }],
    ['frame-mismatch', (result: any) => { result.frameDigest = '0'.repeat(64); }],
    ['action-mismatch', (result: any) => { result.actionDigest = '0'.repeat(64); }],
    ['surface-mismatch', (result: any) => { result.surfaceDigest = '0'.repeat(64); }],
  ] as const) {
    const runtime = new VisualEvidencePersistenceRuntime({
      ...base,
      probe: {
        async probe(request) {
          const result: any = {
            frameDigest: request.frameDigest,
            actionDigest: request.actionDigest,
            surfaceDigest: request.surfaceDigest,
            binding: request.binding,
            decisions: [decision(0.56, 0.2)],
          };
          mutate(result);
          return result;
        },
      },
    });
    await assert.rejects(runtime.prepare(action, 'host:0'), (error: any) => {
      assert.equal(error.evidence.verdict.reasonCode, reasonCode);
      return true;
    });
  }
});
