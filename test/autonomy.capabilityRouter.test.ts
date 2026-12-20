import { test } from 'node:test';
import assert from 'node:assert/strict';
import { autonomyConfig as config } from './lib/autonomyConfig.ts';
import {
  buildAutonomyStack,
  CapabilityRouterMachine,
  GoalStateMachine,
  runAutonomousLoop,
  type AutonomyDeps,
  type RuntimeDeps,
} from '../src/autonomy/index.ts';
import type { CapabilityRoute, CapabilityRouterPort } from '../src/autonomy/capabilityRouter.ts';
import type { PolicyAction, PolicyContext } from '../src/autonomy/policyEngine.ts';
import type { WorldSnapshot } from '../src/autonomy/worldSnapshot.ts';

function snapshot(role = 'select', label = 'STATE'): WorldSnapshot {
  return {
    takenAt: 1_000,
    width: 1_920,
    height: 1_080,
    dhash: 'a'.repeat(64),
    elements: [{
      label, role, bbox: { x0: 10, y0: 10, x1: 50, y1: 30 },
      center: { x: 30, y: 20 }, confidence: 0.95, source: 'uia' as never, interactive: true,
    }],
    textDigest: '', popups: [], focusedRegion: null, sceneLabel: '', degraded: [],
  };
}

function click(label = 'STATE', criterion = 'select STATE=NY'): PolicyAction {
  return {
    kind: 'click',
    target: { label, bbox: { x0: 10, y0: 10, x1: 50, y1: 30 }, center: { x: 30, y: 20 } },
    payload: { criterion, matchScore: 0.9 },
    rationale: 'set field',
    expectedEffect: 'value updated',
    utility: 0.9,
    riskTier: 'benign',
  };
}

function webChoiceDriver() {
  return {
    setChoice: async (choice: { label: string; value: string; checked?: boolean }) => ({
      name: choice.label.toLowerCase(), type: 'select' as const, value: choice.value,
      validityValid: true as const, ariaInvalid: false as const,
    }),
  };
}

function loopDeps(overrides: Partial<AutonomyDeps> = {}): AutonomyDeps {
  return {
    goal: new GoalStateMachine({ goal: 'choose', successCriteria: ['text:done'], maxSteps: 1 }, () => 1_000),
    perceive: async () => snapshot(),
    policy: { decide: async () => ({ action: click(), uncertain: false, degraded: false }) },
    execute: async () => ({ outcome: 'no_effect', physicalDispatches: 1 }),
    sleep: async () => {},
    now: () => 1_000,
    ...overrides,
  };
}

test('autonomy capability router: default off, opt-in construction, and explicit injection', () => {
  const offDeps: RuntimeDeps = { now: () => 1_000, sleep: async () => {} };
  const off = buildAutonomyStack(config({ autonomyCapabilityRouter: false }), offDeps);
  assert.equal(off.capabilityRouter, undefined);
  assert.equal(offDeps.capabilityRouter, undefined);

  const onDeps: RuntimeDeps = { now: () => 1_000, sleep: async () => {} };
  const on = buildAutonomyStack(config({ autonomyCapabilityRouter: true }), onDeps);
  assert.ok(on.capabilityRouter instanceof CapabilityRouterMachine);
  assert.equal(onDeps.capabilityRouter, on.capabilityRouter);

  const injected = new CapabilityRouterMachine();
  const explicitDeps: RuntimeDeps = { now: () => 1_000, sleep: async () => {}, capabilityRouter: injected };
  const explicit = buildAutonomyStack(config({ autonomyCapabilityRouter: true }), explicitDeps);
  assert.equal(explicit.capabilityRouter, injected);
});

test('autonomy capability router: unique select intent is rewritten before dispatch and audited safely', async () => {
  const executed: PolicyAction[] = [];
  const result = await runAutonomousLoop(loopDeps({
    capabilityRouter: new CapabilityRouterMachine(),
    webBrowserChoice: webChoiceDriver(),
    execute: async action => { executed.push(action); return { outcome: 'no_effect', physicalDispatches: 1 }; },
  }));
  assert.equal(result.phase, 'aborted');
  assert.equal(executed.length, 1);
  assert.equal(executed[0]?.payload?.value, 'NY');
  assert.equal(result.capabilityRoute?.selected, 'web-dom');
  assert.equal(result.capabilityRoute?.reasonCode, 'structured-choice-rewrite');
  assert.equal(result.capabilityRoute?.action.payloadFlags.value, true);
  assert.doesNotMatch(JSON.stringify(result.capabilityRoute), /select STATE=NY/);
});

test('autonomy capability router: file selection escalates without guessing a path or dispatching pixels', async () => {
  let executions = 0;
  const result = await runAutonomousLoop(loopDeps({
    goal: new GoalStateMachine({ goal: 'upload', successCriteria: ['select proof.txt DOCUMENT'], maxSteps: 1 }, () => 1_000),
    perceive: async () => snapshot('button', 'DOCUMENT'),
    policy: { decide: async () => ({ action: click('DOCUMENT', 'select proof.txt DOCUMENT'), uncertain: false, degraded: false }) },
    capabilityRouter: new CapabilityRouterMachine(),
    execute: async () => { executions++; return { outcome: 'no_effect' }; },
  }));
  assert.equal(executions, 0);
  assert.equal(result.escalated, true);
  assert.equal(result.capabilityRoute?.selected, 'file');
  assert.equal(result.capabilityRoute?.reasonCode, 'file-selection-escalation');
  assert.equal(result.trajectory[0]?.action.kind, 'escalate');
});

test('autonomy capability router: exceptions and malformed or unsafe injected routes preserve the original action', async () => {
  const executed: PolicyAction[] = [];
  const throwing: CapabilityRouterPort = { route: () => { throw new Error('router offline'); } };
  const failed = await runAutonomousLoop(loopDeps({
    capabilityRouter: throwing,
    execute: async action => { executed.push(action); return { outcome: 'no_effect' }; },
  }));
  assert.equal(executed[0]?.payload?.value, undefined);
  assert.equal(failed.capabilityRoute, undefined);

  const valid = new CapabilityRouterMachine().route({
    action: click(), snapshot: snapshot(),
    capabilities: [
      { kind: 'gui', available: true, supportedKinds: ['click'], cost: 0.7, reliability: 0.55, sideEffect: true, verifiable: true, reason: 'gui' },
      { kind: 'web-dom', available: true, supportedKinds: ['click'], cost: 0.2, reliability: 0.95, sideEffect: true, verifiable: true, reason: 'dom' },
    ],
  });
  const targetChange = structuredClone(valid);
  targetChange.action.target!.center.x += 1;
  const unsafe: CapabilityRouterPort = { route: () => targetChange as CapabilityRoute };
  const preserved = await runAutonomousLoop(loopDeps({
    capabilityRouter: unsafe,
    execute: async action => { executed.push(action); return { outcome: 'no_effect' }; },
  }));
  assert.equal(executed[1]?.target?.center.x, 30);
  assert.equal(preserved.capabilityRoute, undefined);
});

test('autonomy capability router: the previous secret-safe route summary is available to custom policy', async () => {
  let seen: PolicyContext['capabilityRoute'];
  let calls = 0;
  const result = await runAutonomousLoop(loopDeps({
    goal: new GoalStateMachine({ goal: 'choose', successCriteria: ['text:done'], maxSteps: 2 }, () => 1_000),
    capabilityRouter: new CapabilityRouterMachine(),
    webBrowserChoice: webChoiceDriver(),
    policy: { decide: async ctx => {
      calls++;
      if (calls === 2) seen = ctx.capabilityRoute;
      return { action: click(), uncertain: false, degraded: false };
    } },
  }));
  assert.equal(result.steps, 2);
  assert.equal(seen?.selected, 'web-dom');
  assert.equal(seen?.reasonCode, 'structured-choice-rewrite');
  assert.equal(seen?.action.payloadFlags.value, true);
});

test('autonomy capability router: typed text and file paths never enter the public route summary', async () => {
  const secret = 'TOP-SECRET';
  const action: PolicyAction = {
    ...click('Password', 'type Password'),
    kind: 'type',
    payload: { text: secret, filePath: 'C:/private/file.txt', approval_token: 'APR-SECRET', criterion: 'type Password' },
  };
  const result = await runAutonomousLoop(loopDeps({
    capabilityRouter: new CapabilityRouterMachine(),
    policy: { decide: async () => ({ action, uncertain: false, degraded: false }) },
  }));
  assert.ok(result.capabilityRoute);
  assert.doesNotMatch(JSON.stringify(result.capabilityRoute), /TOP-SECRET|C:\/private\/file\.txt|APR-SECRET/);
  assert.equal(result.capabilityRoute?.action.payloadFlags.text, true);
  assert.equal(result.capabilityRoute?.action.payloadFlags.filePath, true);
  assert.equal(result.capabilityRoute?.action.payloadFlags.approvalToken, true);
});

test('autonomy capability router: rewritten actions still pass through constitution before execution', async () => {
  let executions = 0;
  let constitutionSaw: PolicyAction | undefined;
  const result = await runAutonomousLoop(loopDeps({
    capabilityRouter: new CapabilityRouterMachine(),
    webBrowserChoice: webChoiceDriver(),
    constitution: { check: action => {
      constitutionSaw = action;
      return { allowed: false, riskTier: 'benign', requiresApproval: false, reason: 'test veto' };
    } },
    execute: async () => { executions++; return { outcome: 'no_effect' }; },
  }));
  assert.equal(constitutionSaw?.payload?.value, 'NY');
  assert.equal(executions, 0);
  assert.equal(result.escalated, true);
  assert.equal(result.capabilityRoute?.selected, 'web-dom');
});
