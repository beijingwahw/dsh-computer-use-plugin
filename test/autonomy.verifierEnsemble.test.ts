import { test } from 'node:test';
import assert from 'node:assert/strict';
import { autonomyConfig as config } from './lib/autonomyConfig.ts';
import {
  buildAutonomyStack,
  GoalStateMachine,
  runAutonomousLoop,
  type AutonomyDeps,
  type RuntimeDeps,
} from '../src/autonomy/index.ts';
import { VerifierEnsembleMachine, type VerifierEnsemblePort } from '../src/autonomy/verifierEnsemble.ts';
import type { PolicyAction } from '../src/autonomy/policyEngine.ts';
import type { ExecVerification } from '../src/autonomy/runtime.types.ts';
import type { WorldSnapshot } from '../src/autonomy/worldSnapshot.ts';

function snapshot(): WorldSnapshot {
  return {
    takenAt: 1_000,
    width: 1_920,
    height: 1_080,
    dhash: 'a'.repeat(16),
    elements: [],
    textDigest: 'saved',
    popups: [],
    focusedRegion: null,
    sceneLabel: '',
    degraded: [],
  };
}

function click(): PolicyAction {
  return {
    kind: 'click',
    target: { label: 'Save', bbox: { x0: 100, y0: 100, x1: 180, y1: 140 }, center: { x: 140, y: 120 } },
    rationale: 'save',
    expectedEffect: 'saved',
    utility: 0.8,
    riskTier: 'benign',
  };
}

function verification(pass: boolean): ExecVerification {
  return {
    roiChanged: pass,
    expectedHit: pass,
    roiOcrChanged: null,
    fullscreenChanged: pass,
    noise: false,
    steady: true,
    steadyPolls: 2,
    retries: 0,
    degraded: [],
  };
}

function passObservation() {
  return {
    status: 'pass' as const,
    evidence: 'present',
    checkpoints: [{ index: 0, kind: 'fileExists', status: 'pass' as const, evidence: 'present' }],
    partialScore: { passed: 1, total: 1, score: 1 },
  };
}

function holdAction(
  kind: 'hold_key' | 'hold_mouse' | 'release_hold' | 'release_all_holds' | 'input_holds' | 'input_hold_audit',
  payload: Record<string, unknown> = {},
): PolicyAction {
  return { kind, payload, rationale: 'hold test', expectedEffect: 'lease state', utility: 0.5, riskTier: 'benign' };
}

function holdAnchor(state: string, reasonCode?: string): Record<string, unknown> {
  return {
    lifecycle_id: `IHL-${'a'.repeat(32)}`,
    state,
    ...(reasonCode !== undefined ? { reason_code: reasonCode } : {}),
  };
}

function loopDeps(overrides: Partial<AutonomyDeps> = {}): AutonomyDeps {
  return {
    goal: new GoalStateMachine({ goal: 'save', successCriteria: ['text:saved'], maxSteps: 1 }, () => 0),
    perceive: async () => snapshot(),
    policy: { decide: async () => ({ action: click(), uncertain: false, degraded: false }) },
    execute: async () => ({
      outcome: 'progress',
      physicalDispatches: 1,
      criteriaEvidence: [{ index: 0, status: 'met' }],
      verification: verification(true),
    }),
    finalStateObserver: async () => passObservation(),
    sleep: async () => {},
    now: () => 0,
    ...overrides,
  };
}

test('autonomy verifier ensemble: default off, opt-in construction, and explicit injection', () => {
  const offDeps: RuntimeDeps = { now: () => 0, sleep: async () => {} };
  const off = buildAutonomyStack(config({ autonomyVerifierEnsemble: false }), offDeps);
  assert.equal(off.verifierEnsemble, undefined);
  assert.equal(offDeps.verifierEnsemble, undefined);

  const onDeps: RuntimeDeps = { now: () => 0, sleep: async () => {} };
  const on = buildAutonomyStack(config({ autonomyVerifierEnsemble: true }), onDeps);
  assert.ok(on.verifierEnsemble instanceof VerifierEnsembleMachine);
  assert.equal(onDeps.verifierEnsemble, on.verifierEnsemble);
  assert.equal(typeof on.finalStateObserver, 'function');

  const injected = new VerifierEnsembleMachine({ now: () => 0 });
  const explicitDeps: RuntimeDeps = { now: () => 0, sleep: async () => {}, verifierEnsemble: injected };
  const explicit = buildAutonomyStack(config({ autonomyVerifierEnsemble: true }), explicitDeps);
  assert.equal(explicit.verifierEnsemble, injected);
});

test('autonomy verifier ensemble: successful process and independent final-state pass achieve', async () => {
  const ensemble = new VerifierEnsembleMachine({ now: () => 0 });
  const result = await runAutonomousLoop(loopDeps({ verifierEnsemble: ensemble }));
  assert.equal(result.phase, 'achieved');
  const snapshot = ensemble.snapshot();
  assert.ok(snapshot.reports.some(report => report.kind === 'system' && report.status === 'pass'));
  assert.ok(snapshot.reports.some(report => report.kind === 'pixel' && report.status === 'pass'));
  assert.ok(snapshot.reports.some(report => report.kind === 'ocr' && report.scope === 'criterion'));
  assert.equal(snapshot.finalObservation?.status, 'pass');
});

test('autonomy verifier ensemble: final-state arbitration receives the current evidence surface', async () => {
  const ensemble = new VerifierEnsembleMachine({ now: () => 0 });
  let finalizedSurface: string | null | undefined;
  const port: VerifierEnsemblePort = {
    record: report => ensemble.record(report),
    finalize: (observation, surface) => {
      finalizedSurface = surface;
      return ensemble.finalize(observation, surface);
    },
    snapshot: () => ensemble.snapshot(),
    reset: () => ensemble.reset(),
  };
  const result = await runAutonomousLoop(loopDeps({
    verifierEnsemble: port,
    evidenceSurface: () => 'host:0',
  }));
  assert.equal(result.phase, 'achieved');
  assert.equal(finalizedSurface, 'host:0');
});

test('autonomy verifier ensemble: trusted process failure vetoes independent final-state pass', async () => {
  const ensemble = new VerifierEnsembleMachine({ now: () => 0 });
  const result = await runAutonomousLoop(loopDeps({
    verifierEnsemble: ensemble,
    execute: async () => ({
      outcome: 'no_effect',
      physicalDispatches: 1,
      criteriaEvidence: [{ index: 0, status: 'met' }],
      verification: verification(false),
    }),
  }));
  assert.equal(result.phase, 'blocked');
  assert.equal(ensemble.snapshot().finalObservation?.status, 'fail');
  assert.match(ensemble.snapshot().finalObservation?.evidence ?? '', /verifier ensemble conflict/);
});

test('autonomy verifier ensemble: missing independent observer fails closed', async () => {
  const deps: RuntimeDeps = {
    now: () => 0,
    sleep: async () => {},
    capture: async () => Buffer.from([0]),
    imageSize: async () => ({ width: 640, height: 480 }),
    dhashOf: async () => 'a'.repeat(16),
    readWords: async () => [],
    groundVlm: async () => [],
    uiaElements: null,
    criteriaRecheck: async () => 'saved',
  };
  const stack = buildAutonomyStack(config({ autonomyVerifierEnsemble: true }), deps);
  const goal = new GoalStateMachine({ goal: 'save', successCriteria: ['saved'], maxSteps: 1 }, () => 0);
  const result = await runAutonomousLoop({
    ...stack,
    goal,
    policy: { decide: async () => ({ action: click(), uncertain: false, degraded: false }) },
    execute: async () => ({
      outcome: 'progress',
      physicalDispatches: 1,
      criteriaEvidence: [{ index: 0, status: 'met' }],
      verification: verification(true),
    }),
  });
  assert.equal(result.phase, 'blocked');
  assert.match(result.summary, /independent final-state observer required/);
});

test('autonomy verifier ensemble: ensemble failures block completion instead of failing open', async () => {
  const throwing = {
    record: () => { throw new Error('ensemble offline'); },
    finalize: () => { throw new Error('ensemble offline'); },
    snapshot: () => ({ reports: [], processVerdicts: [], finalObservation: null, stats: { reports: 0, evictedReports: 0, finalizations: 0 } }),
    reset: () => { throw new Error('ensemble offline'); },
  } as VerifierEnsemblePort;
  const result = await runAutonomousLoop(loopDeps({ verifierEnsemble: throwing }));
  assert.equal(result.phase, 'blocked');
  assert.match(result.summary, /verifier ensemble failed/);
});

test('autonomy verifier ensemble: input-hold uncertainty is not covered by the legacy generic path', async () => {
  const off = await runAutonomousLoop(loopDeps({
    policy: { decide: async () => ({ action: holdAction('hold_key', { key: 'alt' }), uncertain: false, degraded: false }) },
    execute: async () => ({
      outcome: 'error',
      criteriaEvidence: [{ index: 0, status: 'met' }],
      inputHold: holdAnchor('acquire-unknown', 'acquire-unknown'),
    }),
  }));
  assert.equal(off.phase, 'achieved', 'default-off parity intentionally retains the historical path');
});

test('autonomy verifier ensemble: acquire-unknown without physicalDispatches vetoes final-state pass', async () => {
  const ensemble = new VerifierEnsembleMachine({ now: () => 0 });
  const result = await runAutonomousLoop(loopDeps({
    verifierEnsemble: ensemble,
    policy: { decide: async () => ({ action: holdAction('hold_key', { key: 'alt' }), uncertain: false, degraded: false }) },
    execute: async () => ({
      outcome: 'error',
      criteriaEvidence: [{ index: 0, status: 'met' }],
      inputHold: {
        ...holdAnchor('acquire-unknown', 'acquire-unknown'),
        hold_id: 'raw-hold-id', target: 'TOP-SECRET-KEY', note: 'secret exception text',
      },
    }),
  }));
  assert.equal(result.phase, 'blocked');
  assert.equal(ensemble.snapshot().finalObservation?.status, 'fail');
  assert.match(ensemble.snapshot().finalObservation?.evidence ?? '', /verifier ensemble conflict/);
  const report = ensemble.snapshot().reports.find(item => item.sourceRef.startsWith('autonomy:input-hold:'));
  assert.equal(report?.status, 'fail');
  const serialized = JSON.stringify(ensemble.snapshot());
  assert.doesNotMatch(serialized, /raw-hold-id|TOP-SECRET-KEY|secret exception text/);
});

test('autonomy verifier ensemble: release-unknown without physicalDispatches vetoes final-state pass', async () => {
  const ensemble = new VerifierEnsembleMachine({ now: () => 0 });
  const result = await runAutonomousLoop(loopDeps({
    verifierEnsemble: ensemble,
    policy: { decide: async () => ({ action: holdAction('release_hold', { hold_id: 'raw-hold-id' }), uncertain: false, degraded: false }) },
    execute: async () => ({
      outcome: 'error',
      criteriaEvidence: [{ index: 0, status: 'met' }],
      inputHold: holdAnchor('release-unknown', 'release-unknown'),
    }),
  }));
  assert.equal(result.phase, 'blocked');
  assert.equal(ensemble.snapshot().finalObservation?.status, 'fail');
});

test('autonomy verifier ensemble: release-failed after physical dispatch vetoes final-state pass', async () => {
  const ensemble = new VerifierEnsembleMachine({ now: () => 0 });
  const result = await runAutonomousLoop(loopDeps({
    verifierEnsemble: ensemble,
    policy: { decide: async () => ({ action: holdAction('release_hold', { hold_id: 'raw-hold-id' }), uncertain: false, degraded: false }) },
    execute: async () => ({
      outcome: 'error',
      physicalDispatches: 1,
      criteriaEvidence: [{ index: 0, status: 'met' }],
      verification: verification(true),
      inputHold: holdAnchor('release-failed', 'release-failed'),
    }),
  }));
  assert.equal(result.phase, 'blocked');
  assert.equal(ensemble.snapshot().finalObservation?.status, 'fail');
  assert.ok(ensemble.snapshot().reports.some(item => item.sourceRef.startsWith('autonomy:input-hold:') && item.status === 'fail'));
});

test('autonomy verifier ensemble: release-all-unknown without physicalDispatches vetoes final-state pass', async () => {
  const ensemble = new VerifierEnsembleMachine({ now: () => 0 });
  const result = await runAutonomousLoop(loopDeps({
    verifierEnsemble: ensemble,
    policy: { decide: async () => ({ action: holdAction('release_all_holds', { reason: 'done' }), uncertain: false, degraded: false }) },
    execute: async () => ({
      outcome: 'error',
      criteriaEvidence: [{ index: 0, status: 'met' }],
      inputHold: holdAnchor('release-all-unknown', 'release-all-unknown'),
    }),
  }));
  assert.equal(result.phase, 'blocked');
  assert.equal(ensemble.snapshot().finalObservation?.status, 'fail');
});

test('autonomy verifier ensemble: malformed durable success state fails closed', async () => {
  const ensemble = new VerifierEnsembleMachine({ now: () => 0 });
  const result = await runAutonomousLoop(loopDeps({
    verifierEnsemble: ensemble,
    policy: { decide: async () => ({ action: holdAction('hold_mouse', { button: 'left' }), uncertain: false, degraded: false }) },
    execute: async () => ({
      outcome: 'progress',
      physicalDispatches: 1,
      criteriaEvidence: [{ index: 0, status: 'met' }],
      verification: verification(true),
      inputHold: holdAnchor('released'),
    }),
  }));
  assert.equal(result.phase, 'blocked');
  assert.equal(ensemble.snapshot().finalObservation?.status, 'fail');
});

test('autonomy verifier ensemble: confirmed hold and release receipts remain passing evidence', async t => {
  for (const item of [
    { action: holdAction('hold_key', { key: 'alt' }), state: 'held' },
    { action: holdAction('release_hold', { hold_id: 'raw-hold-id' }), state: 'released' },
    { action: holdAction('release_all_holds', { reason: 'done' }), state: 'released' },
  ] as const) {
    await t.test(item.state + ':' + item.action.kind, async () => {
      const ensemble = new VerifierEnsembleMachine({ now: () => 0 });
      const result = await runAutonomousLoop(loopDeps({
        verifierEnsemble: ensemble,
        policy: { decide: async () => ({ action: item.action, uncertain: false, degraded: false }) },
        execute: async () => ({
          outcome: 'progress',
          physicalDispatches: 1,
          criteriaEvidence: [{ index: 0, status: 'met' }],
          verification: verification(true),
          inputHold: holdAnchor(item.state),
        }),
      }));
      assert.equal(result.phase, 'achieved');
      assert.ok(ensemble.snapshot().reports.some(report =>
        report.sourceRef.startsWith('autonomy:input-hold:') && report.status === 'pass'));
    });
  }
});

test('autonomy verifier ensemble: observational input-hold actions produce no process report', async () => {
  const ensemble = new VerifierEnsembleMachine({ now: () => 0 });
  const result = await runAutonomousLoop(loopDeps({
    verifierEnsemble: ensemble,
    policy: { decide: async () => ({ action: holdAction('input_holds'), uncertain: false, degraded: false }) },
    execute: async () => ({
      outcome: 'no_effect',
      physicalDispatches: 1,
      criteriaEvidence: [{ index: 0, status: 'met' }],
    }),
  }));
  assert.equal(result.phase, 'achieved');
  assert.equal(ensemble.snapshot().reports.some(report => report.sourceRef.startsWith('autonomy:input-hold:')), false);
  assert.equal(ensemble.snapshot().reports.some(report => report.kind === 'system' && report.scope === 'process'), false);
});
