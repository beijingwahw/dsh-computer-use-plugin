import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { CliInvocationAdapter, type CliIndependentObserverPort, type CliObserverRequest, type CliTransportPort, type CliTransportRequest, type CliTransportResult } from '../src/autonomy/cliInvocationAdapter.ts';
import type { CliPolicyInput, CliReceiptInput, CliToolInput } from '../src/autonomy/cliInvocation.ts';
import { CliExecutionGateway, isCliTaskEvidenceResult, type CliExecutionOutcome, type CliExecutionPort, type CliExecutionRequest, type CliExecutionTool, type CliTaskEvidenceRequest } from '../src/autonomy/cliExecution.ts';
import { createExecute, type RuntimeDeps } from '../src/autonomy/runtime.ts';
import { runAutonomousLoop } from '../src/autonomy/autoPilot.ts';
import { GoalStateMachine } from '../src/autonomy/goalState.ts';
import { composeSnapshot, type WorldSnapshot } from '../src/autonomy/worldSnapshot.ts';
import { isDecisionStateWorldAction } from '../src/autonomy/decisionStateRuntime.ts';
import { isEodaWorldAction } from '../src/autonomy/eodaRuntime.ts';
import { buildAutonomyStack } from '../src/autonomy/index.ts';
import { journal } from '../src/journal.ts';
import type { Config } from '../src/config.ts';
import type { PolicyAction } from '../src/autonomy/policyEngine.ts';

const SURFACE = 'host:0';
const SESSION_ID = 'pilot-cli';
const LIFECYCLE_ID = 'run-cli';
const SESSION = createHash('sha256').update(SESSION_ID, 'utf8').digest('hex');
const LIFECYCLE = createHash('sha256').update(LIFECYCLE_ID, 'utf8').digest('hex');
const RESULT = 'e'.repeat(64);
const REVISION = 'f'.repeat(64);
const SECRET = 'SECRET-CLI-VALUE';

function tool(overrides: Partial<CliToolInput> = {}): CliToolInput {
  return {
    id: 'fixture.increment',
    executable: 'node',
    fixedArgs: ['fixture.mjs', '--state', 'state.json'],
    argumentOrder: ['amount'],
    argumentSchema: { amount: { type: 'integer', required: true, min: 1, max: 5 } },
    supportedActionKinds: ['cli.invoke'],
    riskTier: 'benign',
    sideEffect: true,
    verifiable: true,
    allowedSurfaces: [SURFACE],
    approvalScopeDigest: null,
    allowSensitiveArguments: false,
    maxArgumentBytes: 4096,
    provenance: ['test:cli-autonomy'],
    ...overrides,
  };
}

function policy(overrides: Partial<CliPolicyInput> = {}): CliPolicyInput {
  return {
    version: 1,
    enabled: true,
    allowedToolIds: ['fixture.increment'],
    allowedSurfaces: [SURFACE],
    allowedSessionDigests: [SESSION],
    allowedRiskTiers: ['benign', 'sensitive', 'destructive'],
    allowedLifecycleRunIdDigests: [LIFECYCLE],
    requireApprovalForSideEffects: false,
    maxArgumentBytes: 4096,
    maxResponseBytes: 4096,
    maxInvocations: 16,
    maxReceiptAgeMs: 1000,
    requireIndependentReceipt: true,
    ...overrides,
  };
}

function transportResult(overrides: Partial<CliTransportResult> = {}): CliTransportResult {
  return {
    status: 'returned', reasonCode: 'returned', exitCode: 0, signal: null,
    stdoutDigest: '3'.repeat(64), stdoutBytes: 10, stderrDigest: null, stderrBytes: 0,
    resultDigest: RESULT, resultBytes: 10, revision: REVISION,
    observedAt: 200, evidenceRefs: ['ev:2'], ...overrides,
  };
}

function receipt(input: CliObserverRequest, overrides: Partial<CliReceiptInput> = {}): CliReceiptInput {
  return {
    invocationId: input.invocationId,
    action: input.action,
    lifecycleRunIdDigest: input.lifecycleRunIdDigest,
    source: 'independent-observer',
    status: 'verified',
    resultDigest: RESULT,
    resultBytes: 10,
    revision: REVISION,
    observedAt: 200,
    evidenceRefs: ['ev:3'],
    ...overrides,
  };
}

function gatewayRequest(overrides: Partial<CliExecutionRequest> = {}): CliExecutionRequest {
  return {
    toolId: 'fixture.increment',
    arguments: { amount: 2 },
    surface: SURFACE,
    sessionDigest: SESSION,
    lifecycleRunIdDigest: LIFECYCLE,
    evidenceRefs: [],
    requestedAt: 100,
    expiresAt: 1000,
    ...overrides,
  };
}

function makeGateway(options: {
  policyInput?: CliPolicyInput;
  toolInput?: Partial<CliToolInput>;
  transport?: CliTransportPort;
  observer?: CliIndependentObserverPort;
  onTransport?: (input: CliTransportRequest) => void;
  onObserver?: (input: CliObserverRequest) => void;
} = {}) {
  const adapter = new CliInvocationAdapter({
    policy: options.policyInput ?? policy(),
    now: () => 200,
    transport: options.transport ?? {
      invoke: async input => {
        options.onTransport?.(input);
        return transportResult();
      },
    },
    observer: options.observer ?? {
      observe: async input => {
        options.onObserver?.(input);
        return receipt(input);
      },
    },
  });
  assert.equal(adapter.registerTool(tool(options.toolInput)).ok, true);
  return { adapter, gateway: new CliExecutionGateway({ adapter, now: () => 200 }) };
}

function snapshot(dhash = 'a'.repeat(16)): WorldSnapshot {
  return composeSnapshot({ width: 512, height: 384, dhash, now: 1000 });
}

type RuntimeTestDeps = RuntimeDeps & {
  spec: { goal: string; successCriteria: string[] };
  width: number;
  height: number;
};

function runtimeDeps(overrides: Partial<RuntimeTestDeps> = {}): RuntimeTestDeps {
  return {
    capture: async () => Buffer.from([1]),
    imageSize: async () => ({ width: 512, height: 384 }),
    dhashOf: async () => 'a'.repeat(16),
    readWords: async () => [],
    now: () => 1000,
    sleep: async () => {},
    lastSnapshotRef: { current: snapshot() },
    evidenceSurface: () => SURFACE,
    pilotId: SESSION_ID,
    lifecycleRunId: LIFECYCLE_ID,
    spec: { goal: 'g', successCriteria: [] },
    width: 512,
    height: 384,
    ...overrides,
  };
}

function cliAction(overrides: Partial<PolicyAction> = {}): PolicyAction {
  return {
    kind: 'cli_invoke',
    payload: { toolId: 'fixture.increment', arguments: { amount: 2 } },
    rationale: 'test CLI action',
    expectedEffect: 'fixture state changes',
    utility: 0.5,
    riskTier: 'benign',
    ...overrides,
  };
}

function executionTool(overrides: Partial<CliExecutionTool> = {}): CliExecutionTool {
  return {
    id: 'fixture.increment', digest: '1'.repeat(64),
    supportedActionKinds: ['cli.invoke'], riskTier: 'benign', sideEffect: true,
    verifiable: true, allowedSurfaces: [SURFACE], approvalScopeDigest: null, ...overrides,
  };
}

function executionOutcome(overrides: Partial<CliExecutionOutcome> = {}): CliExecutionOutcome {
  return {
    invocationId: `cli-${'2'.repeat(64)}`,
    status: 'verified',
    reasonCodes: ['verified'],
    dispatched: true,
    transportStatus: 'returned',
    resultDigest: RESULT,
    resultBytes: 10,
    revision: REVISION,
    observedAt: 1000,
    receiptDigest: '3'.repeat(64),
    exitCode: 0,
    signal: null,
    stdoutDigest: '4'.repeat(64),
    stdoutBytes: 10,
    stderrDigest: null,
    stderrBytes: 0,
    authority: 'action-receipt-only',
    successDeclared: false,
    ...overrides,
  };
}

function fakePort(
  outcome: CliExecutionOutcome,
  calls: Array<{ request: CliExecutionRequest; dispatched: boolean }> = [],
  toolMetadata: CliExecutionTool | null = executionTool(),
): CliExecutionPort {
  return {
    describe: () => ({ available: true, supportedKinds: ['cli_invoke'], toolCount: 1, reason: 'test' }),
    resolve: () => toolMetadata,
    invoke: async (request, hooks) => {
      await hooks?.onDispatch?.();
      calls.push({ request, dispatched: true });
      return outcome;
    },
  };
}

afterEach(() => {
  journal.reset();
  journal.configure(true, '', 1000);
});

test('CLI execution gateway is default-off and never calls transport or observer', async () => {
  let transportCalls = 0;
  let observerCalls = 0;
  let boundaryCalls = 0;
  const { gateway } = makeGateway({
    policyInput: policy({ enabled: false }),
    onTransport: () => { transportCalls += 1; },
    onObserver: () => { observerCalls += 1; },
  });
  assert.equal(gateway.describe().available, false);
  const outcome = await gateway.invoke(gatewayRequest(), { onDispatch: () => { boundaryCalls += 1; } });
  assert.equal(outcome.status, 'denied');
  assert.deepEqual(outcome.reasonCodes, ['disabled']);
  assert.equal(outcome.dispatched, false);
  assert.equal(transportCalls, 0);
  assert.equal(observerCalls, 0);
  assert.equal(boundaryCalls, 0);
});

test('CLI execution gateway binds tool identity, host argv, observation and one boundary', async () => {
  const order: string[] = [];
  const { gateway, adapter } = makeGateway({
    onTransport: input => {
      order.push('transport');
      assert.equal(input.executable, 'node');
      assert.deepEqual(input.argv, ['fixture.mjs', '--state', 'state.json', '2']);
    },
    onObserver: () => { order.push('observer'); },
  });
  assert.equal(gateway.describe().available, true);
  assert.deepEqual(gateway.describe().supportedKinds, ['cli_invoke']);
  assert.equal(gateway.resolve({ toolId: 'fixture.increment' })?.riskTier, 'benign');
  assert.equal(gateway.resolve({ toolId: 'unknown' }), null);
  const outcome = await gateway.invoke(gatewayRequest({ observationDigest: '1'.repeat(64) }), {
    onDispatch: () => { order.push('boundary'); },
  });
  assert.deepEqual(order, ['boundary', 'transport', 'observer']);
  assert.equal(outcome.status, 'verified');
  assert.equal(outcome.dispatched, true);
  assert.equal(outcome.successDeclared, false);
  assert.equal(outcome.authority, 'action-receipt-only');
  assert.equal(JSON.stringify(outcome).includes('state.json'), false);
  assert.equal(JSON.stringify(adapter.snapshot()).includes('state.json'), false);
  const replay = await gateway.invoke(gatewayRequest({ observationDigest: '1'.repeat(64) }));
  assert.equal(replay.status, 'denied');
  assert.deepEqual(replay.reasonCodes, ['invocation-replay']);
});

test('CLI execution gateway rejects malformed and unknown requests with zero dispatch', async () => {
  let transportCalls = 0;
  let boundaryCalls = 0;
  const { gateway } = makeGateway({ onTransport: () => { transportCalls += 1; } });
  const malformed = await gateway.invoke({ ...gatewayRequest(), extra: true } as CliExecutionRequest, {
    onDispatch: () => { boundaryCalls += 1; },
  });
  assert.equal(malformed.status, 'error');
  assert.deepEqual(malformed.reasonCodes, ['invalid-request']);
  const unknown = await gateway.invoke(gatewayRequest({ toolId: 'unknown' }), {
    onDispatch: () => { boundaryCalls += 1; },
  });
  assert.equal(unknown.status, 'denied');
  assert.deepEqual(unknown.reasonCodes, ['tool-not-found']);
  assert.equal(transportCalls, 0);
  assert.equal(boundaryCalls, 0);
});

test('CLI execution gateway fails closed when the dispatch boundary throws', async () => {
  let transportCalls = 0;
  const { gateway, adapter } = makeGateway({ onTransport: () => { transportCalls += 1; } });
  const outcome = await gateway.invoke(gatewayRequest(), {
    onDispatch: () => { throw new Error('SECRET-BOUNDARY-ERROR'); },
  });
  assert.equal(outcome.status, 'error');
  assert.equal(outcome.dispatched, false);
  assert.equal(outcome.transportStatus, 'error');
  assert.equal(transportCalls, 0);
  assert.equal(adapter.snapshot().stats.boundaries, 1);
  assert.equal(adapter.summary().unverified, 1);
  assert.equal(JSON.stringify(outcome).includes('SECRET-BOUNDARY-ERROR'), false);
});

test('CLI execution gateway preserves unknown dispatch and never retries', async () => {
  let transportCalls = 0;
  const { gateway } = makeGateway({
    transport: {
      invoke: async () => {
        transportCalls += 1;
        return transportResult({
          status: 'unknown', reasonCode: 'dispatch-unknown', resultDigest: null,
          resultBytes: 0, revision: null, observedAt: null, evidenceRefs: [],
        });
      },
    },
    observer: { observe: async () => null },
  });
  const outcome = await gateway.invoke(gatewayRequest());
  assert.equal(outcome.status, 'error');
  assert.equal(outcome.dispatched, true);
  assert.equal(outcome.transportStatus, 'unknown');
  assert.equal(transportCalls, 1);
  assert.ok(outcome.reasonCodes.includes('transport-unknown'));
});

test('CLI runtime action is unavailable without an explicitly injected port', async () => {
  const execute = createExecute(runtimeDeps());
  const outcome = await execute(cliAction());
  assert.equal(outcome.outcome, 'no_effect');
  assert.equal(outcome.note, 'cli_invoke:unavailable');
  assert.equal(outcome.physicalDispatches, 0);
  assert.equal(outcome.cliEvidence, undefined);
});

test('CLI runtime maps independent receipts honestly and keeps evidence secret-safe', async () => {
  const cases: Array<[CliExecutionOutcome['status'], boolean, 'progress' | 'no_effect' | 'error']> = [
    ['verified', true, 'progress'],
    ['failed', true, 'error'],
    ['unverified', true, 'no_effect'],
    ['denied', false, 'no_effect'],
    ['escalated', false, 'no_effect'],
    ['error', true, 'error'],
  ];
  for (const [status, dispatched, expected] of cases) {
    const calls: Array<{ request: CliExecutionRequest; dispatched: boolean }> = [];
    const port = fakePort(executionOutcome({ status, dispatched, reasonCodes: [status] }), calls);
    const execute = createExecute(runtimeDeps({ cliExecution: port }));
    const outcome = await execute(cliAction());
    assert.equal(outcome.outcome, expected, status);
    assert.equal(outcome.physicalDispatches, dispatched ? 1 : 0, status);
    assert.equal(outcome.cliEvidence?.status, status, status);
    assert.equal(outcome.cliEvidence?.successDeclared, false, status);
    assert.equal(calls.length, 1, status);
    assert.equal(calls[0]?.request.surface, SURFACE, status);
    assert.equal(calls[0]?.request.sessionDigest, SESSION, status);
    assert.equal(calls[0]?.request.lifecycleRunIdDigest, LIFECYCLE, status);
    assert.equal(JSON.stringify(outcome).includes(SECRET), false, status);
  }
});

test('CLI runtime derives observation digest from the current host snapshot', async () => {
  const calls: Array<{ request: CliExecutionRequest; dispatched: boolean }> = [];
  const deps = runtimeDeps({ cliExecution: fakePort(executionOutcome(), calls) });
  const execute = createExecute(deps);
  await execute(cliAction());
  await execute(cliAction());
  assert.equal(calls.length, 2);
  assert.match(calls[0]?.request.observationDigest ?? '', /^[0-9a-f]{64}$/);
  assert.equal(calls[0]?.request.observationDigest, calls[1]?.request.observationDigest);
  deps.lastSnapshotRef!.current = snapshot('b'.repeat(16));
  await execute(cliAction());
  assert.notEqual(calls[1]?.request.observationDigest, calls[2]?.request.observationDigest);
});

test('CLI task evidence validator accepts only bounded secret-safe criterion evidence', () => {
  assert.equal(isCliTaskEvidenceResult({ criteriaEvidence: [{ index: 0, status: 'met' }], evidenceRefs: ['ev:1'] }), true);
  assert.equal(isCliTaskEvidenceResult({ criteriaEvidence: [] }), true);
  assert.equal(isCliTaskEvidenceResult({ criteriaEvidence: [{ index: 0, status: 'met' }, { index: 0, status: 'violated' }] }), false);
  assert.equal(isCliTaskEvidenceResult({ criteriaEvidence: [{ index: -1, status: 'met' }] }), false);
  assert.equal(isCliTaskEvidenceResult({ criteriaEvidence: [], rawResult: SECRET }), false);
});

test('CLI runtime requests independent task evidence only after a verified receipt', async () => {
  const requests: CliTaskEvidenceRequest[] = [];
  const execute = createExecute(runtimeDeps({
    spec: { goal: 'g', successCriteria: ['criterion'] },
    cliExecution: fakePort(executionOutcome()),
    cliTaskEvidence: {
      observe: async request => {
        requests.push(request);
        return { criteriaEvidence: [{ index: 0, status: 'met' }], evidenceRefs: ['ev:9'] };
      },
    },
  }));
  const outcome = await execute(cliAction());
  assert.equal(outcome.outcome, 'progress');
  assert.deepEqual(outcome.criteriaEvidence, [{ index: 0, status: 'met' }]);
  assert.equal(requests.length, 1);
  assert.equal(requests[0]?.toolId, 'fixture.increment');
  assert.equal(requests[0]?.outcomeStatus, 'verified');
  assert.equal(requests[0]?.surface, SURFACE);
  assert.equal(requests[0]?.sessionDigest, SESSION);
  assert.equal(requests[0]?.lifecycleRunIdDigest, LIFECYCLE);
  assert.equal(requests[0]?.snapshotDhash, 'a'.repeat(16));
  assert.equal(JSON.stringify(requests[0]).includes(SECRET), false);

  for (const status of ['failed', 'unverified', 'denied', 'escalated', 'error'] as const) {
    let calls = 0;
    const nonVerified = createExecute(runtimeDeps({
      cliExecution: fakePort(executionOutcome({ status, dispatched: status !== 'denied' && status !== 'escalated', reasonCodes: [status] })),
      cliTaskEvidence: { observe: async () => { calls += 1; return { criteriaEvidence: [{ index: 0, status: 'met' }] }; } },
    }));
    const result = await nonVerified(cliAction());
    assert.equal(result.criteriaEvidence, undefined, status);
    assert.equal(calls, 0, status);
  }
});

test('CLI runtime fails closed when task evidence is absent, late, throwing or malformed', async () => {
  const ports = [
    undefined,
    { observe: async () => null },
    { observe: async () => { throw new Error('SECRET-TASK-EVIDENCE'); } },
    { observe: async () => new Promise<never>(() => {}) },
    { observe: async () => ({ criteriaEvidence: [{ index: 0, status: 'met' }], rawResult: SECRET } as never) },
  ];
  for (const cliTaskEvidence of ports) {
    const execute = createExecute(runtimeDeps({
      cliExecution: fakePort(executionOutcome()),
      cliTaskEvidence,
      cliTaskEvidenceTimeoutMs: 5,
    }));
    const outcome = await execute(cliAction());
    assert.equal(outcome.outcome, 'progress');
    assert.equal(outcome.criteriaEvidence, undefined);
    assert.equal(JSON.stringify(outcome).includes('SECRET-TASK-EVIDENCE'), false);
  }
});

test('CLI runtime rejects malformed payloads, unknown tools, surface mismatch and stale dispatch', async () => {
  const calls: Array<{ request: CliExecutionRequest; dispatched: boolean }> = [];
  const port = fakePort(executionOutcome(), calls);
  const execute = createExecute(runtimeDeps({ cliExecution: port }));
  const extra = await execute(cliAction({ payload: { toolId: 'fixture.increment', approval: 'forged' } }));
  assert.equal(extra.note, 'cli_invoke:invalid-arguments');
  const mismatch = await execute(cliAction({ payload: { toolId: 'fixture.increment', surface: 'host:1' } }));
  assert.equal(mismatch.note, 'cli_invoke:surface-mismatch');
  const unknownExecute = createExecute(runtimeDeps({ cliExecution: fakePort(executionOutcome(), calls, null) }));
  const unknown = await unknownExecute(cliAction());
  assert.equal(unknown.note, 'cli_invoke:tool-not-found');
  const staleExecute = createExecute(runtimeDeps({
    cliExecution: port,
    preDispatchFrameHash: async () => 'b'.repeat(16),
  }));
  const stale = await staleExecute(cliAction());
  assert.equal(stale.note, 'cli_invoke:stale-dispatch');
  assert.equal(stale.dispatchFreshness, 'stale');
  assert.equal(calls.length, 0);
});

test('CLI runtime crosses Action Spine exactly once and allows honest preflight denial', async () => {
  journal.configure(true, '', 1000);
  const dispatchedCalls: Array<{ request: CliExecutionRequest; dispatched: boolean }> = [];
  const dispatched = createExecute(runtimeDeps({
    actionSpineLifecycle: true,
    actionSpineLifecycleAudit: true,
    cliExecution: fakePort(executionOutcome(), dispatchedCalls),
  }));
  const verified = await dispatched(cliAction());
  assert.equal(verified.outcome, 'progress');
  assert.equal(verified.physicalDispatches, 1);
  assert.equal(dispatchedCalls.length, 1);
  let rows = journal.list(false).filter(entry => entry.tool === 'ACTION_LIFECYCLE');
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.args.actionKey, 'autonomy:cli-invoke');
  assert.equal(rows[0]?.args.boundaryCrossed, true);

  journal.reset();
  journal.configure(true, '', 1000);
  const deniedCalls: Array<{ request: CliExecutionRequest; dispatched: boolean }> = [];
  const deniedPort: CliExecutionPort = {
    describe: () => ({ available: true, supportedKinds: ['cli_invoke'], toolCount: 1, reason: 'test' }),
    resolve: () => executionTool(),
    invoke: async request => {
      deniedCalls.push({ request, dispatched: false });
      return executionOutcome({ status: 'denied', dispatched: false, transportStatus: 'not-called', reasonCodes: ['tool-not-allowed'] });
    },
  };
  const denied = createExecute(runtimeDeps({
    actionSpineLifecycle: true,
    actionSpineLifecycleAudit: true,
    cliExecution: deniedPort,
  }));
  const blocked = await denied(cliAction());
  assert.equal(blocked.outcome, 'no_effect');
  assert.equal(blocked.physicalDispatches, 0);
  assert.equal(deniedCalls.length, 1);
  rows = journal.list(false).filter(entry => entry.tool === 'ACTION_LIFECYCLE');
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.args.boundaryCrossed, false);
});

test('CLI world-action classification includes autonomy sidecars', () => {
  assert.equal(isDecisionStateWorldAction(cliAction()), true);
  assert.equal(isEodaWorldAction(cliAction()), true);
});

test('CLI stack config is default-off and only forwards an explicitly enabled port', () => {
  const config = (overrides: Partial<Config> = {}): Config => ({
    autonomyEnabled: true,
    autonomyW1Exec: false,
    autonomyW1FrameGate: false,
    enableProphecy: false,
    enableSelfModel: false,
    enableEpistemicGate: false,
    ...overrides,
  } as Config);
  const port = fakePort(executionOutcome());
  const taskEvidence = { observe: async () => ({ criteriaEvidence: [{ index: 0, status: 'met' as const }] }) };
  const offDeps = runtimeDeps({ cliExecution: port, cliTaskEvidence: taskEvidence });
  const offStack = buildAutonomyStack(config(), offDeps);
  assert.equal(offStack.cliExecution, undefined);
  assert.equal(offDeps.cliExecution, port);
  assert.equal(offDeps.cliTaskEvidence, taskEvidence);
  const onStack = buildAutonomyStack(config({ autonomyCliExecution: true }), runtimeDeps({ cliExecution: port }));
  assert.equal(onStack.cliExecution, port);
});

test('CLI autoPilot preserves independent task evidence through visual recheck and still requires final-state pass', async () => {
  const port = fakePort(executionOutcome());
  const goalSpec = { goal: 'g', successCriteria: ['fixture count is 2'], maxSteps: 2 };
  const goal = new GoalStateMachine(goalSpec, () => 1000);
  let finalStateCalls = 0;
  let actions = 0;
  const execute = createExecute(runtimeDeps({
    spec: goalSpec,
    cliExecution: port,
    cliTaskEvidence: { observe: async () => ({ criteriaEvidence: [{ index: 0, status: 'met' }], evidenceRefs: ['ev:9'] }) },
  }));
  const result = await runAutonomousLoop({
    perceive: async () => snapshot(),
    policy: {
      decide: async () => ({
        action: actions++ === 0
          ? cliAction()
          : { kind: 'declare', rationale: 'recheck', expectedEffect: 'none', utility: 0.1, riskTier: 'benign' },
        uncertain: false,
        degraded: false,
      }),
    },
    execute,
    goal,
    cliExecution: port,
    criteriaRecheck: async () => 'unrelated visual text',
    finalStateObserver: async () => {
      finalStateCalls += 1;
      return { status: 'pass', evidence: 'independent fixture state' };
    },
    now: () => 1000,
    sleep: async () => {},
  }, { maxSteps: 2 });
  assert.equal(result.phase, 'achieved');
  assert.equal(result.steps, 1);
  assert.equal(finalStateCalls, 1);
  assert.equal(goal.progress.criteriaStatus[0]?.status, 'met');

  const blockedGoal = new GoalStateMachine(goalSpec, () => 1000);
  let blockedActions = 0;
  const blockedExecute = createExecute(runtimeDeps({
    spec: goalSpec,
    cliExecution: port,
    cliTaskEvidence: { observe: async () => ({ criteriaEvidence: [{ index: 0, status: 'met' }], evidenceRefs: ['ev:9'] }) },
  }));
  const blocked = await runAutonomousLoop({
    perceive: async () => snapshot(),
    policy: {
      decide: async () => ({
        action: blockedActions++ === 0
          ? cliAction()
          : { kind: 'declare', rationale: 'recheck', expectedEffect: 'none', utility: 0.1, riskTier: 'benign' },
        uncertain: false,
        degraded: false,
      }),
    },
    execute: blockedExecute,
    goal: blockedGoal,
    cliExecution: port,
    criteriaRecheck: async () => 'unrelated visual text',
    finalStateObserver: async () => ({ status: 'fail', evidence: 'independent fixture mismatch' }),
    now: () => 1000,
    sleep: async () => {},
  }, { maxSteps: 2 });
  assert.equal(blocked.phase, 'blocked');
  assert.notEqual(blockedGoal.progress.criteriaStatus[0]?.status, 'met');
});

test('CLI autoPilot enriches trusted risk before constitution and never executes vetoed actions', async () => {
  const cases: Array<[Partial<CliExecutionTool>, PolicyAction['riskTier']]> = [
    [{ riskTier: 'benign', sideEffect: false }, 'benign'],
    [{ riskTier: 'benign', sideEffect: true }, 'sensitive'],
    [{ riskTier: 'destructive', sideEffect: false }, 'destructive'],
  ];
  for (const [toolOverrides, expectedRisk] of cases) {
    const seen: PolicyAction['riskTier'][] = [];
    let executions = 0;
    const goal = new GoalStateMachine({ goal: 'g', successCriteria: [], maxSteps: 1 }, () => 1000);
    const result = await runAutonomousLoop({
      perceive: async () => snapshot(),
      policy: { decide: async () => ({ action: cliAction(), uncertain: false, degraded: false }) },
      execute: async () => { executions += 1; return { outcome: 'no_effect' }; },
      goal,
      cliExecution: fakePort(executionOutcome(), [], executionTool(toolOverrides)),
      constitution: {
        check: action => {
          seen.push(action.riskTier);
          return { allowed: true, riskTier: action.riskTier, requiresApproval: action.riskTier !== 'benign', reason: 'test' };
        },
      },
      now: () => 1000,
      sleep: async () => {},
    }, { maxSteps: 1 });
    assert.deepEqual(seen, [expectedRisk]);
    assert.equal(executions, expectedRisk === 'benign' ? 1 : 0);
    assert.equal(result.escalated, expectedRisk !== 'benign');
  }
});
