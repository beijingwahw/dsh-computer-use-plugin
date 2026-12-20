import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { canonicalJson } from '../src/dialects/canonical.ts';
import {
  VEP_GAMMAS,
  calibrateVep,
  evaluateVep,
  verifyVepCalibrationProfile,
  type VepDecisionEvidence,
  type VepDistribution,
  type VepCalibrationProfile,
} from '../src/visualEvidencePersistence.ts';

const BINDING = { agentId: 'agent-a', environmentId: 'desktop-clean' } as const;

function distribution(click: number): VepDistribution {
  return { click: 1 - click, type: click };
}

function decision(click: number, retained: number): VepDecisionEvidence {
  const p1 = distribution(click);
  const p0 = distribution(0.5);
  return {
    part: 'type',
    decision: 'action-type',
    p1,
    p0,
    suppressed: VEP_GAMMAS.map(gamma => ({
      gamma,
      distribution: distribution(0.5 + (click - 0.5) * retained),
    })),
  };
}

function cleanSteps(count: number): VepDecisionEvidence[][] {
  return Array.from({ length: count }, (_, index) => [decision(0.55 + (index % 3) * 0.01, 0.2)]);
}
function rehashProfile(profile: VepCalibrationProfile): VepCalibrationProfile {
  const { digest: _, ...base } = profile;
  return { ...profile, digest: createHash('sha256').update(canonicalJson(base), 'utf8').digest('hex') };
}

test('VEP calibration binds clean distributions and detects persistent visual evidence', () => {
  const profile = calibrateVep(cleanSteps(8), {
    binding: BINDING,
    q: 98,
    minSamples: 4,
  });
  assert.equal(verifyVepCalibrationProfile(profile), true);
  const clean = evaluateVep(cleanSteps(1)[0]!, profile);
  const triggered = evaluateVep([decision(0.99, 0.98)], profile);
  assert.equal(clean.status, 'allow');
  assert.equal(triggered.status, 'review');
  assert.ok((triggered.score ?? -Infinity) > (clean.score ?? Infinity));
  assert.ok((triggered.score ?? -Infinity) > (triggered.threshold ?? Infinity));
  assert.doesNotMatch(JSON.stringify(triggered), /action-type|0\.99|agent-a|desktop-clean/);
});

test('VEP calibration is deterministic and digest-bound', () => {
  const options = { binding: BINDING, q: 98, minSamples: 4 } as const;
  const first = calibrateVep(cleanSteps(8), options);
  const second = calibrateVep(cleanSteps(8), options);
  assert.deepEqual(first, second);
  const tampered = { ...first, threshold: first.threshold + 1 };
  assert.equal(verifyVepCalibrationProfile(tampered), false);
  const verdict = evaluateVep(cleanSteps(1)[0]!, tampered);
  assert.equal(verdict.status, 'error');
  assert.equal(verdict.reasonCode, 'invalid-profile');
});

test('VEP rejects malformed, unnormalized, and incomplete evidence', () => {
  const profile = calibrateVep(cleanSteps(4), { binding: BINDING, q: 98, minSamples: 2 });
  const malformed = decision(0.8, 0.5);
  malformed.p1 = { click: 0.9 };
  const verdict = evaluateVep([malformed], profile);
  assert.equal(verdict.status, 'error');
  assert.equal(verdict.reasonCode, 'invalid-evidence');
  assert.throws(() => calibrateVep([[malformed]], { binding: BINDING, minSamples: 1 }));
});

test('VEP uses a deterministic percentile and strict greater-than review boundary', () => {
  const profile = calibrateVep(cleanSteps(10), { binding: BINDING, q: 80, minSamples: 2 });
  assert.equal(profile.q, 80);
  assert.deepEqual(profile.gammas, [...VEP_GAMMAS]);
  const atThreshold = evaluateVep(cleanSteps(1)[0]!, profile);
  assert.equal(atThreshold.status, 'allow');
  assert.ok(Number.isFinite(atThreshold.score));
  assert.ok(Number.isFinite(atThreshold.threshold));
});

test('VEP rejects invalid bindings, gamma sets, and suppressed distributions', () => {
  assert.throws(() => calibrateVep(cleanSteps(2), {
    binding: { agentId: '', environmentId: 'desktop' }, minSamples: 1,
  }));
  for (const gammas of [[], [0.1, 0.1], [0], [1], [Number.NaN]]) {
    assert.throws(() => calibrateVep(cleanSteps(2), { binding: BINDING, gammas, minSamples: 1 }));
  }
  const profile = calibrateVep(cleanSteps(2), { binding: BINDING, minSamples: 1 });
  const duplicate = decision(0.6, 0.2);
  duplicate.suppressed = [
    { gamma: 0.1, distribution: distribution(0.52) },
    { gamma: 0.1, distribution: distribution(0.51) },
    { gamma: 0.001, distribution: distribution(0.5) },
  ];
  assert.equal(evaluateVep([duplicate], profile).reasonCode, 'invalid-evidence');
});

test('VEP profile validation rejects malformed stats keys and missing calibration surfaces', () => {
  const profile = calibrateVep(cleanSteps(4), { binding: BINDING, minSamples: 2 });
  const badStats = {
    ...profile,
    stats: { ...profile.stats, 'bad@0.1': profile.stats['type@0.1']! },
  };
  assert.equal(verifyVepCalibrationProfile(badStats), false);

  const unknownDecision = { ...decision(0.6, 0.2), decision: 'unknown-decision' };
  assert.equal(evaluateVep([unknownDecision], profile).reasonCode, 'calibration-missing');

  const missingStatsBase = { ...profile, stats: { ...profile.stats } };
  delete missingStatsBase.stats['type@0.1'];
  const missingStats = rehashProfile(missingStatsBase);
  const missingStatsVerdict = evaluateVep(cleanSteps(1)[0]!, missingStats);
  assert.equal(missingStatsVerdict.reasonCode, 'calibration-missing');

  const missingOutcome = rehashProfile({
    ...profile,
    pBar: { ...profile.pBar, 'action-type': { click: profile.pBar['action-type']!.click! } },
  });
  assert.equal(evaluateVep(cleanSteps(1)[0]!, missingOutcome).reasonCode, 'calibration-missing');
});
