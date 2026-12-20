import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';

const require = createRequire(import.meta.url);
const {
  VEP_GAMMAS,
  calibrateVep,
  evaluateVep,
  verifyVepCalibrationProfile,
} = require('../dist/visualEvidencePersistence.js');
const { VisualEvidencePersistenceRuntime } = require('../dist/autonomy/visualEvidencePersistenceRuntime.js');
const { canonicalJson } = require('../dist/dialects/canonical.js');

function distribution(click: number) {
  return { click: 1 - click, type: click };
}
function decision(click: number, retained: number) {
  return {
    part: 'type',
    decision: 'action-type',
    p1: distribution(click),
    p0: distribution(0.5),
    suppressed: VEP_GAMMAS.map((gamma: number) => ({
      gamma,
      distribution: distribution(0.5 + (click - 0.5) * retained),
    })),
  };
}
function profile() {
  return calibrateVep(
    Array.from({ length: 6 }, (_, index) => [decision(0.55 + (index % 3) * 0.01, 0.2)]),
    { binding: { agentId: 'dist-agent', environmentId: 'dist-desktop' }, q: 98, minSamples: 2 },
  );
}
function rehashProfile(value: any) {
  const { digest: _, ...base } = value;
  return { ...value, digest: createHash('sha256').update(canonicalJson(base), 'utf8').digest('hex') };
}
function allowProbe(calls: any[] = []) {
  return {
    async probe(request: any) {
      calls.push(request);
      return {
        frameDigest: request.frameDigest,
        actionDigest: request.actionDigest,
        surfaceDigest: request.surfaceDigest,
        binding: request.binding,
        decisions: [decision(0.56, 0.2)],
      };
    },
  };
}

test('dist VEP core calibrates, verifies, detects, and stays secret-safe', () => {
  const calibration = profile();
  assert.equal(verifyVepCalibrationProfile(calibration), true);
  const clean = evaluateVep([decision(0.56, 0.2)], calibration);
  const triggered = evaluateVep([decision(0.99, 0.98)], calibration);
  assert.equal(clean.status, 'allow');
  assert.equal(triggered.status, 'review');
  assert.doesNotMatch(JSON.stringify(triggered), /action-type|dist-agent|dist-desktop|0\.99/);
});

test('dist VEP core rejects malformed calibration and missing evidence surfaces', () => {
  assert.throws(() => calibrateVep([[decision(0.6, 0.2)]], {
    binding: { agentId: '', environmentId: 'dist' }, minSamples: 1,
  }));
  for (const gammas of [[], [0.1, 0.1], [0], [1]]) {
    assert.throws(() => calibrateVep([[decision(0.6, 0.2)]], {
      binding: { agentId: 'dist-agent', environmentId: 'dist-desktop' }, gammas, minSamples: 1,
    }));
  }
  const calibration = profile();
  const badStats = { ...calibration, stats: { ...calibration.stats, 'bad@0.1': calibration.stats['type@0.1'] } };
  assert.equal(verifyVepCalibrationProfile(badStats), false);
  assert.equal(evaluateVep([{ ...decision(0.6, 0.2), decision: 'unknown' }], calibration).reasonCode, 'calibration-missing');
  const missingStatsBase = { ...calibration, stats: { ...calibration.stats } };
  delete missingStatsBase.stats['type@0.1'];
  assert.equal(evaluateVep([decision(0.56, 0.2)], rehashProfile(missingStatsBase)).reasonCode, 'calibration-missing');
  const missingOutcome = rehashProfile({
    ...calibration,
    pBar: { ...calibration.pBar, 'action-type': { click: calibration.pBar['action-type'].click } },
  });
  assert.equal(evaluateVep([decision(0.56, 0.2)], missingOutcome).reasonCode, 'calibration-missing');
});

test('dist VEP runtime covers payload binding, reset, and fail-closed dependency faults', async () => {
  const action = {
    kind: 'click',
    target: { label: 'SECRET-TARGET', center: { x: 2, y: 3 }, bbox: { x0: 1, y0: 2, x1: 3, y1: 4 } },
    payload: {}, rationale: 'SECRET-RATIONALE', expectedEffect: 'SECRET-EFFECT', utility: 0.5, riskTier: 'destructive',
  };
  const calls: any[] = [];
  const runtime = new VisualEvidencePersistenceRuntime({
    calibration: profile(), capture: async () => Buffer.from([1, 2, 3]), probe: allowProbe(calls),
  });
  const payloadAction = { ...action, target: undefined, payload: { x: 0.25, y: 0.75 } };
  assert.equal((await runtime.prepare(payloadAction, 'host:0'))?.verdict.status, 'allow');
  assert.deepEqual(calls[0].action.click, { x: 0.25, y: 0.75, space: 'normalized' });
  runtime.reset();
  await runtime.prepare(payloadAction, 'host:0');
  assert.equal(calls.length, 2);

  const valid = profile();
  const cases: Array<[string, any]> = [
    ['invalid-profile', { calibration: { ...valid, threshold: valid.threshold + 1 }, capture: async () => Buffer.from([1]), probe: allowProbe() }],
    ['probe-unavailable', { calibration: valid, capture: async () => Buffer.from([1]) }],
    ['probe-unavailable', { calibration: valid, capture: async () => { throw new Error('capture'); }, probe: allowProbe() }],
    ['probe-unavailable', { calibration: valid, capture: async () => Buffer.alloc(0), probe: allowProbe() }],
    ['probe-unavailable', { calibration: valid, capture: async () => Buffer.from([1]), probe: { probe: async () => { throw new Error('probe'); } } }],
    ['invalid-evidence', { calibration: valid, capture: async () => Buffer.from([1]), probe: { probe: async () => null } }],
  ];
  for (const [reasonCode, options] of cases) {
    await assert.rejects(new VisualEvidencePersistenceRuntime(options).prepare(action, 'host:0'), (error: any) => {
      assert.equal(error.evidence.verdict.reasonCode, reasonCode);
      return true;
    });
  }
});

test('dist VEP runtime binds frame/action/surface and fails closed on review', async () => {
  const action = {
    kind: 'click',
    target: { label: 'SECRET-TARGET', center: { x: 2, y: 3 }, bbox: { x0: 1, y0: 2, x1: 3, y1: 4 } },
    payload: {}, rationale: 'SECRET-RATIONALE', expectedEffect: 'SECRET-EFFECT', utility: 0.5, riskTier: 'destructive',
  };
  const runtime = new VisualEvidencePersistenceRuntime({
    calibration: profile(),
    capture: async () => Buffer.from([1, 2, 3]),
    probe: {
      async probe(request: any) {
        return {
          frameDigest: request.frameDigest,
          actionDigest: request.actionDigest,
          surfaceDigest: request.surfaceDigest,
          binding: request.binding,
          decisions: [decision(0.99, 0.98)],
        };
      },
    },
  });
  await assert.rejects(runtime.prepare(action, 'host:0'), (error: any) => {
    assert.equal(error.evidence.verdict.status, 'review');
    assert.doesNotMatch(JSON.stringify(error.evidence), /SECRET-TARGET|SECRET-RATIONALE|SECRET-EFFECT/);
    return true;
  });
});
