import { test } from 'node:test';
import assert from 'node:assert/strict';
import { autonomyConfig as config } from './lib/autonomyConfig.ts';
import {
  buildAutonomyStack,
  CapabilityRouterMachine,
  GoalStateMachine,
  InterfaceRepository,
  runAutonomousLoop,
  type AutonomyDeps,
  type InterfaceRepositoryPort,
  type RuntimeDeps,
} from '../src/autonomy/index.ts';
import type { PolicyAction } from '../src/autonomy/policyEngine.ts';
import type { CapabilityRouteSummary } from '../src/autonomy/capabilityRouter.ts';
import type { WorldSnapshot } from '../src/autonomy/worldSnapshot.ts';

function snapshot(): WorldSnapshot {
  return {
    takenAt: 1_000,
    width: 1_920,
    height: 1_080,
    dhash: 'a'.repeat(64),
    elements: [],
    textDigest: '',
    popups: [],
    focusedRegion: null,
    sceneLabel: '',
    degraded: [],
  };
}

function click(): PolicyAction {
  return {
    kind: 'click',
    target: { label: 'Save', bbox: { x0: 10, y0: 10, x1: 50, y1: 30 }, center: { x: 30, y: 20 } },
    rationale: 'save',
    expectedEffect: 'saved',
    utility: 0.8,
    riskTier: 'benign',
  };
}

function loopDeps(overrides: Partial<AutonomyDeps> = {}): AutonomyDeps {
  return {
    goal: new GoalStateMachine({ goal: 'save', successCriteria: ['text:done'], maxSteps: 1 }, () => 1_000),
    perceive: async () => snapshot(),
    policy: { decide: async () => ({ action: click(), uncertain: false, degraded: false }) },
    execute: async () => ({ outcome: 'no_effect', physicalDispatches: 1 }),
    sleep: async () => {},
    now: () => 1_000,
    ...overrides,
  };
}

function webDomDefinition(repo: InterfaceRepository, version = 1, cost = 0.2) {
  return repo.register({
    id: 'web-choice',
    version,
    kind: 'web-dom',
    supportedKinds: ['click'],
    cost,
    reliability: version === 1 ? 0.95 : 1,
    sideEffect: true,
    verifiable: true,
    reason: `repository web choice v${version}`,
    provenance: ['interface-repository-test'],
  });
}

function candidate(route: CapabilityRouteSummary | undefined) {
  return route?.candidates.find(item => item.capability === 'web-dom');
}

test('autonomy interface repository: default off, opt-in construction, and explicit injection', () => {
  const offDeps: RuntimeDeps = { now: () => 1_000, sleep: async () => {} };
  const off = buildAutonomyStack(config({ autonomyInterfaceRepository: false }), offDeps);
  assert.equal(off.interfaceRepository, undefined);
  assert.equal(offDeps.interfaceRepository, undefined);

  const onDeps: RuntimeDeps = { now: () => 1_000, sleep: async () => {} };
  const on = buildAutonomyStack(config({ autonomyInterfaceRepository: true }), onDeps);
  assert.ok(on.interfaceRepository instanceof InterfaceRepository);
  assert.equal(onDeps.interfaceRepository, on.interfaceRepository);

  const injected = new InterfaceRepository();
  const explicitDeps: RuntimeDeps = { now: () => 1_000, sleep: async () => {}, interfaceRepository: injected };
  const explicit = buildAutonomyStack(config({ autonomyInterfaceRepository: true }), explicitDeps);
  assert.equal(explicit.interfaceRepository, injected);
});

test('autonomy interface repository: active metadata changes routing scores without changing port availability', async () => {
  const repo = new InterfaceRepository();
  webDomDefinition(repo, 1, 0.2);
  const withDriver = await runAutonomousLoop(loopDeps({
    capabilityRouter: new CapabilityRouterMachine(),
    interfaceRepository: repo,
    webBrowserChoice: { setChoice: async choice => ({ name: choice.label, type: 'select', value: choice.value, validityValid: true, ariaInvalid: false }) },
  }));
  assert.equal(candidate(withDriver.capabilityRoute)?.available, true);
  assert.equal(candidate(withDriver.capabilityRoute)?.score, 0.572);

  webDomDefinition(repo, 2, 0);
  const upgraded = await runAutonomousLoop(loopDeps({
    capabilityRouter: new CapabilityRouterMachine(),
    interfaceRepository: repo,
    webBrowserChoice: { setChoice: async choice => ({ name: choice.label, type: 'select', value: choice.value, validityValid: true, ariaInvalid: false }) },
  }));
  assert.equal(candidate(upgraded.capabilityRoute)?.score, 0.65);

  repo.rollback('web-choice', 1);
  const rolledBack = await runAutonomousLoop(loopDeps({
    capabilityRouter: new CapabilityRouterMachine(),
    interfaceRepository: repo,
    webBrowserChoice: { setChoice: async choice => ({ name: choice.label, type: 'select', value: choice.value, validityValid: true, ariaInvalid: false }) },
  }));
  assert.equal(candidate(rolledBack.capabilityRoute)?.score, 0.572);
});

test('autonomy interface repository: repository metadata cannot make an absent driver available', async () => {
  const repo = new InterfaceRepository();
  webDomDefinition(repo, 1, 0.2);
  webDomDefinition(repo, 2, 0);
  const result = await runAutonomousLoop(loopDeps({
    capabilityRouter: new CapabilityRouterMachine(),
    interfaceRepository: repo,
  }));
  assert.equal(candidate(result.capabilityRoute)?.available, false);
  assert.equal(candidate(result.capabilityRoute)?.score, 0.65);
});

test('autonomy interface repository: repository failures fall back to historical descriptors', async () => {
  const broken: InterfaceRepositoryPort = {
    register: () => null,
    activate: () => null,
    rollback: () => null,
    resolve: () => null,
    history: () => [],
    list: () => { throw new Error('repository offline'); },
    snapshot: () => ({ revision: 0, interfaces: 0, versions: 0, active: [] }),
    lastError: () => 'offline',
  };
  const result = await runAutonomousLoop(loopDeps({
    capabilityRouter: new CapabilityRouterMachine(),
    interfaceRepository: broken,
    webBrowserChoice: { setChoice: async choice => ({ name: choice.label, type: 'select', value: choice.value, validityValid: true, ariaInvalid: false }) },
  }));
  assert.equal(candidate(result.capabilityRoute)?.available, true);
  assert.equal(candidate(result.capabilityRoute)?.score, 0.572);
});
