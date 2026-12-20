import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { McpInvocationAdapter, type McpIndependentObserverPort, type McpObserverRequest, type McpTransportPort, type McpTransportRequest, type McpTransportResult } from '../src/autonomy/mcpInvocationAdapter.ts';
import type { McpPolicyInput, McpReceiptInput, McpToolInput } from '../src/autonomy/mcpInvocation.ts';
import { McpExecutionGateway, isMcpTaskEvidenceResult, type McpExecutionOutcome, type McpExecutionPort, type McpExecutionRequest, type McpExecutionTool, type McpTaskEvidenceRequest } from '../src/autonomy/mcpExecution.ts';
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
const SESSION_ID = 'pilot-a';
const LIFECYCLE_ID = 'run-a';
const SESSION = createHash('sha256').update(SESSION_ID, 'utf8').digest('hex');
const LIFECYCLE = createHash('sha256').update(LIFECYCLE_ID, 'utf8').digest('hex');
const RESULT = 'e'.repeat(64);
const REVISION = 'f'.repeat(64);
const SECRET = 'SECRET-MCP-VALUE';

function tool(overrides: Partial<McpToolInput> = {}): McpToolInput {
  return {
    id: 'fixture.increment',
    serverId: 'fixture-server',
    supportedActionKinds: ['mcp.invoke'],
    riskTier: 'benign',
    sideEffect: false,
    verifiable: true,
    allowedSurfaces: [SURFACE],
    approvalScopeDigest: null,
    allowSensitiveArguments: false,
    maxArgumentBytes: 4096,
    provenance: ['test:mcp-autonomy'],
    ...overrides,
  };
}

function policy(overrides: Partial<McpPolicyInput> = {}): McpPolicyInput {
  return {
    version: 1,
    enabled: true,
    allowedToolIds: ['fixture.increment'],
    allowedSurfaces: [SURFACE],
    allowedSessionDigests: [SESSION],
    allowedRiskTiers: ['benign', 'sensitive', 'destructive'],
    allowedLifecycleRunIdDigests: [LIFECYCLE],
    requireApprovalForSideEffects: true,
    maxArgumentBytes: 4096,
    maxResponseBytes: 4096,
    maxInvocations: 16,
    maxReceiptAgeMs: 1000,
    requireIndependentReceipt: true,
    ...overrides,
  };
}

function transportResult(overrides: Partial<McpTransportResult> = {}): McpTransportResult {
  return {
    status: 'returned', resultDigest: RESULT, resultBytes: 128, revision: REVISION,
    observedAt: 200, evidenceRefs: ['ev:2'], reasonCode: 'returned', ...overrides,
  };
}

function receipt(input: McpObserverRequest, overrides: Partial<McpReceiptInput> = {}): McpReceiptInput {
  return {
    invocationId: input.invocationId,
    action: input.action,
    lifecycleRunIdDigest: input.lifecycleRunIdDigest,
    source: 'independent-observer',
    status: 'verified',
    resultDigest: RESULT,
    resultBytes: 128,
    revision: REVISION,
    observedAt: 200,
    evidenceRefs: ['ev:3'],
    ...overrides,
  };
}

function gatewayRequest(overrides: Partial<McpExecutionRequest> = {}): McpExecutionRequest {
  return {
    serverId: 'fixture-server',
    toolId: 'fixture.increment',
    arguments: { value: 1, note: SECRET },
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
  policyInput?: McpPolicyInput;
  toolInput?: Partial<McpToolInput>;
  transport?: McpTransportPort;
  observer?: McpIndependentObserverPort;
  onTransport?: (input: McpTransportRequest) => void;
  onObserver?: (input: McpObserverRequest) => void;
} = {}) {
  const adapter = new McpInvocationAdapter({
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
  return { adapter, gateway: new McpExecutionGateway({ adapter, now: () => 200 }) };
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

function mcpAction(overrides: Partial<PolicyAction> = {}): PolicyAction {
  return {
    kind: 'mcp_invoke',
    payload: { serverId: 'fixture-server', toolId: 'fixture.increment', arguments: { value: 1, note: SECRET } },
    rationale: 'test MCP action',
    expectedEffect: 'fixture state changes',
    utility: 0.5,
    riskTier: 'benign',
    ...overrides,
  };
}

function executionTool(overrides: Partial<McpExecutionTool> = {}): McpExecutionTool {
  return {
    id: 'fixture.increment', serverId: 'fixture-server', digest: '1'.repeat(64),
    supportedActionKinds: ['mcp.invoke'], riskTier: 'benign', sideEffect: false,
    verifiable: true, allowedSurfaces: [SURFACE], approvalScopeDigest: null, ...overrides,
  };
}

function executionOutcome(overrides: Partial<McpExecutionOutcome> = {}): McpExecutionOutcome {
  return {
    invocationId: `mcp-${'2'.repeat(64)}`,
    status: 'verified',
    reasonCodes: ['verified'],
    dispatched: true,
    transportStatus: 'returned',
    resultDigest: RESULT,
    resultBytes: 128,
    revision: REVISION,
    observedAt: 1000,
    receiptDigest: '3'.repeat(64),
    authority: 'action-receipt-only',
    successDeclared: false,
    ...overrides,
  };
}

function fakePort(
  outcome: McpExecutionOutcome,
  calls: Array<{ request: McpExecutionRequest; dispatched: boolean }> = [],
  toolMetadata: McpExecutionTool | null = executionTool(),
): McpExecutionPort {
  return {
    describe: () => ({ available: true, supportedKinds: ['mcp_invoke'], toolCount: 1, reason: 'test' }),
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

test('MCP execution gateway is default-off and never calls transport or observer', async () => {
  let transportCalls = 0;
  let observerCalls = 0;
  let boundaryCalls = 0;
  const { gateway } = makeGateway({
    policyInput: policy({ enabled: false }),
    onTransport: () => { transportCalls += 1; },
    onObserver: () => { observerCalls += 1; },
  });
  assert.equal(gateway.describe().available, false);
  assert.deepEqual(gateway.describe().supportedKinds, []);
  const outcome = await gateway.invoke(gatewayRequest(), { onDispatch: () => { boundaryCalls += 1; } });
  assert.equal(outcome.status, 'denied');
  assert.deepEqual(outcome.reasonCodes, ['disabled']);
  assert.equal(outcome.dispatched, false);
  assert.equal(transportCalls, 0);
  assert.equal(observerCalls, 0);
  assert.equal(boundaryCalls, 0);
});

test('MCP execution gateway binds exact tool identity and fires one boundary before transport', async () => {
  const order: string[] = [];
  const { gateway, adapter } = makeGateway({
    onTransport: input => {
      order.push('transport');
      assert.equal(input.serverId, 'fixture-server');
      assert.equal(input.toolId, 'fixture.increment');
      assert.equal(input.arguments.note, SECRET);
    },
    onObserver: () => { order.push('observer'); },
  });
  assert.equal(gateway.describe().available, true);
  assert.deepEqual(gateway.describe().supportedKinds, ['mcp_invoke']);
  assert.equal(gateway.describe().toolCount, 1);
  assert.equal(gateway.resolve({ serverId: 'fixture-server', toolId: 'fixture.increment' })?.riskTier, 'benign');
  assert.equal(gateway.resolve({ serverId: 'other-server', toolId: 'fixture.increment' }), null);
  assert.equal(gateway.resolve({ serverId: 'fixture-server', toolId: 'other.tool' }), null);
  const outcome = await gateway.invoke(gatewayRequest(), { onDispatch: () => { order.push('boundary'); } });
  assert.deepEqual(order, ['boundary', 'transport', 'observer']);
  assert.equal(outcome.status, 'verified');
  assert.equal(outcome.dispatched, true);
  assert.equal(outcome.successDeclared, false);
  assert.equal(outcome.authority, 'action-receipt-only');
  assert.equal(JSON.stringify(outcome).includes(SECRET), false);
  assert.equal(JSON.stringify(adapter.snapshot()).includes(SECRET), false);
});

test('MCP execution gateway binds host observation digest into invocation identity', async () => {
  let transportCalls = 0;
  const { gateway, adapter } = makeGateway({ onTransport: () => { transportCalls += 1; } });
  const first = await gateway.invoke(gatewayRequest({ observationDigest: '1'.repeat(64) }));
  const replay = await gateway.invoke(gatewayRequest({ observationDigest: '1'.repeat(64) }));
  const second = await gateway.invoke(gatewayRequest({ observationDigest: '2'.repeat(64) }));
  assert.equal(first.status, 'verified');
  assert.equal(replay.status, 'denied');
  assert.deepEqual(replay.reasonCodes, ['invocation-replay']);
  assert.equal(second.status, 'verified');
  assert.notEqual(first.invocationId, second.invocationId);
  assert.equal(transportCalls, 2);
  const snapshot = adapter.snapshot();
  assert.equal(snapshot.invocations.find(item => item.invocationId === first.invocationId)?.observationDigest, '1'.repeat(64));
  assert.equal(snapshot.invocations.find(item => item.invocationId === second.invocationId)?.observationDigest, '2'.repeat(64));
});

test('MCP execution gateway rejects malformed, unknown and cross-server requests with zero dispatch', async () => {
  let transportCalls = 0;
  let boundaryCalls = 0;
  const { gateway } = makeGateway({ onTransport: () => { transportCalls += 1; } });
  const malformed = await gateway.invoke({ ...gatewayRequest(), extra: true } as McpExecutionRequest, {
    onDispatch: () => { boundaryCalls += 1; },
  });
  assert.equal(malformed.status, 'error');
  assert.deepEqual(malformed.reasonCodes, ['invalid-request']);
  const unknown = await gateway.invoke(gatewayRequest({ toolId: 'unknown.tool' }), {
    onDispatch: () => { boundaryCalls += 1; },
  });
  assert.equal(unknown.status, 'denied');
  assert.deepEqual(unknown.reasonCodes, ['tool-not-found']);
  const crossServer = await gateway.invoke(gatewayRequest({ serverId: 'other-server' }), {
    onDispatch: () => { boundaryCalls += 1; },
  });
  assert.equal(crossServer.status, 'denied');
  assert.deepEqual(crossServer.reasonCodes, ['tool-not-found']);
  assert.equal(transportCalls, 0);
  assert.equal(boundaryCalls, 0);
});

test('MCP execution gateway fails closed when the dispatch boundary throws', async () => {
  let transportCalls = 0;
  const { gateway, adapter } = makeGateway({ onTransport: () => { transportCalls += 1; } });
  const outcome = await gateway.invoke(gatewayRequest({ arguments: { value: 2 } }), {
    onDispatch: () => { throw new Error('SECRET-BOUNDARY-ERROR'); },
  });
  assert.equal(outcome.status, 'error');
  assert.equal(outcome.dispatched, false);
  assert.equal(outcome.transportStatus, 'error');
  assert.equal(transportCalls, 0);
  assert.equal(adapter.snapshot().stats.boundaries, 1);
  assert.equal(adapter.snapshot().invocations[0]?.toolDispatches, 1);
  assert.equal(adapter.summary().unverified, 1);
  assert.equal(JSON.stringify(outcome).includes('SECRET-BOUNDARY-ERROR'), false);
});

test('MCP execution gateway preserves unknown dispatch and never retries', async () => {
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
  const outcome = await gateway.invoke(gatewayRequest({ arguments: { value: 3 } }));
  assert.equal(outcome.status, 'error');
  assert.equal(outcome.dispatched, true);
  assert.equal(outcome.transportStatus, 'unknown');
  assert.equal(transportCalls, 1);
  assert.ok(outcome.reasonCodes.includes('transport-unknown'));
});

test('MCP runtime action is unavailable without an explicitly injected port', async () => {
  const execute = createExecute(runtimeDeps());
  const outcome = await execute(mcpAction());
  assert.equal(outcome.outcome, 'no_effect');
  assert.equal(outcome.note, 'mcp_invoke:unavailable');
  assert.equal(outcome.physicalDispatches, 0);
  assert.equal(outcome.mcpEvidence, undefined);
});

test('MCP runtime maps independent receipts honestly and keeps evidence secret-safe', async () => {
  const cases: Array<[McpExecutionOutcome['status'], boolean, 'progress' | 'no_effect' | 'error']> = [
    ['verified', true, 'progress'],
    ['failed', true, 'error'],
    ['unverified', true, 'no_effect'],
    ['denied', false, 'no_effect'],
    ['escalated', false, 'no_effect'],
    ['error', true, 'error'],
  ];
  for (const [status, dispatched, expected] of cases) {
    const calls: Array<{ request: McpExecutionRequest; dispatched: boolean }> = [];
    const port = fakePort(executionOutcome({ status, dispatched, reasonCodes: [status] }), calls);
    const execute = createExecute(runtimeDeps({ mcpExecution: port }));
    const outcome = await execute(mcpAction());
    assert.equal(outcome.outcome, expected, status);
    assert.equal(outcome.physicalDispatches, dispatched ? 1 : 0, status);
    assert.equal(outcome.mcpEvidence?.status, status, status);
    assert.equal(outcome.mcpEvidence?.successDeclared, false, status);
    assert.equal(calls.length, 1, status);
    assert.equal(calls[0]?.request.surface, SURFACE, status);
    assert.equal(calls[0]?.request.sessionDigest, SESSION, status);
    assert.equal(calls[0]?.request.lifecycleRunIdDigest, LIFECYCLE, status);
    assert.equal(JSON.stringify(outcome).includes(SECRET), false, status);
  }
});

test('MCP runtime derives observation digest from the current host snapshot', async () => {
  const calls: Array<{ request: McpExecutionRequest; dispatched: boolean }> = [];
  const deps = runtimeDeps({ mcpExecution: fakePort(executionOutcome(), calls) });
  const execute = createExecute(deps);
  await execute(mcpAction());
  await execute(mcpAction());
  assert.equal(calls.length, 2);
  assert.match(calls[0]?.request.observationDigest ?? '', /^[0-9a-f]{64}$/);
  assert.equal(calls[0]?.request.observationDigest, calls[1]?.request.observationDigest);
  deps.lastSnapshotRef!.current = snapshot('b'.repeat(16));
  await execute(mcpAction());
  assert.equal(calls.length, 3);
  assert.notEqual(calls[1]?.request.observationDigest, calls[2]?.request.observationDigest);
  const semantic = snapshot('b'.repeat(16));
  semantic.textDigest = 'COUNT 1';
  deps.lastSnapshotRef!.current = semantic;
  await execute(mcpAction());
  assert.equal(calls.length, 4);
  assert.notEqual(calls[2]?.request.observationDigest, calls[3]?.request.observationDigest);
});

test('MCP task evidence validator accepts only bounded secret-safe criterion evidence', () => {
  assert.equal(isMcpTaskEvidenceResult({ criteriaEvidence: [{ index: 0, status: 'met' }], evidenceRefs: ['ev:1'] }), true);
  assert.equal(isMcpTaskEvidenceResult({ criteriaEvidence: [] }), true);
  assert.equal(isMcpTaskEvidenceResult({ criteriaEvidence: [{ index: 0, status: 'met' }, { index: 0, status: 'violated' }] }), false);
  assert.equal(isMcpTaskEvidenceResult({ criteriaEvidence: [{ index: -1, status: 'met' }] }), false);
  assert.equal(isMcpTaskEvidenceResult({ criteriaEvidence: [{ index: 0, status: 'unknown' }] }), false);
  assert.equal(isMcpTaskEvidenceResult({ criteriaEvidence: [], rawResult: SECRET }), false);
  assert.equal(isMcpTaskEvidenceResult({ criteriaEvidence: [], evidenceRefs: ['secret'] }), false);
});

test('MCP runtime requests independent task evidence only after a verified receipt', async () => {
  const requests: McpTaskEvidenceRequest[] = [];
  const execute = createExecute(runtimeDeps({
    spec: { goal: 'g', successCriteria: ['criterion'] },
    mcpExecution: fakePort(executionOutcome()),
    mcpTaskEvidence: {
      observe: async request => {
        requests.push(request);
        return { criteriaEvidence: [{ index: 0, status: 'met' }], evidenceRefs: ['ev:9'] };
      },
    },
  }));
  const outcome = await execute(mcpAction());
  assert.equal(outcome.outcome, 'progress');
  assert.deepEqual(outcome.criteriaEvidence, [{ index: 0, status: 'met' }]);
  assert.equal(requests.length, 1);
  assert.equal(requests[0]?.serverId, 'fixture-server');
  assert.equal(requests[0]?.toolId, 'fixture.increment');
  assert.equal(requests[0]?.outcomeStatus, 'verified');
  assert.equal(requests[0]?.surface, SURFACE);
  assert.equal(requests[0]?.sessionDigest, SESSION);
  assert.equal(requests[0]?.lifecycleRunIdDigest, LIFECYCLE);
  assert.equal(requests[0]?.snapshotDhash, 'a'.repeat(16));
  assert.match(requests[0]?.actionDigest ?? '', /^[0-9a-f]{64}$/);
  assert.equal(JSON.stringify(requests[0]).includes(SECRET), false);

  for (const status of ['failed', 'unverified', 'denied', 'escalated', 'error'] as const) {
    let calls = 0;
    const nonVerified = createExecute(runtimeDeps({
      mcpExecution: fakePort(executionOutcome({ status, dispatched: status !== 'denied' && status !== 'escalated', reasonCodes: [status] })),
      mcpTaskEvidence: { observe: async () => { calls += 1; return { criteriaEvidence: [{ index: 0, status: 'met' }] }; } },
    }));
    const result = await nonVerified(mcpAction({ payload: {
      serverId: 'fixture-server', toolId: 'fixture.increment', arguments: { value: status.length },
    } }));
    assert.equal(result.criteriaEvidence, undefined, status);
    assert.equal(calls, 0, status);
  }

  const outOfRange = createExecute(runtimeDeps({
    spec: { goal: 'g', successCriteria: ['criterion'] },
    mcpExecution: fakePort(executionOutcome()),
    mcpTaskEvidence: { observe: async () => ({ criteriaEvidence: [{ index: 1, status: 'met' }] }) },
  }));
  const invalidIndex = await outOfRange(mcpAction());
  assert.equal(invalidIndex.criteriaEvidence, undefined);
});

test('MCP runtime fails closed when task evidence is absent, late, throwing or malformed', async () => {
  const ports = [
    undefined,
    { observe: async () => null },
    { observe: async () => { throw new Error('SECRET-TASK-EVIDENCE'); } },
    { observe: async () => new Promise<never>(() => {}) },
    { observe: async () => ({ criteriaEvidence: [{ index: 0, status: 'met' }], rawResult: SECRET } as never) },
  ];
  for (const mcpTaskEvidence of ports) {
    const execute = createExecute(runtimeDeps({
      mcpExecution: fakePort(executionOutcome()),
      mcpTaskEvidence,
      mcpTaskEvidenceTimeoutMs: 5,
    }));
    const outcome = await execute(mcpAction());
    assert.equal(outcome.outcome, 'progress');
    assert.equal(outcome.criteriaEvidence, undefined);
    assert.equal(JSON.stringify(outcome).includes('SECRET-TASK-EVIDENCE'), false);
    assert.equal(JSON.stringify(outcome).includes(SECRET), false);
  }
});

test('MCP runtime rejects malformed payloads, unknown tools and surface mismatch before invoke', async () => {
  const calls: Array<{ request: McpExecutionRequest; dispatched: boolean }> = [];
  const port = fakePort(executionOutcome(), calls);
  const execute = createExecute(runtimeDeps({ mcpExecution: port }));
  const extra = await execute(mcpAction({ payload: {
    serverId: 'fixture-server', toolId: 'fixture.increment', approval: 'forged',
  } }));
  assert.equal(extra.outcome, 'no_effect');
  assert.equal(extra.note, 'mcp_invoke:invalid-arguments');
  const mismatch = await execute(mcpAction({ payload: {
    serverId: 'fixture-server', toolId: 'fixture.increment', surface: 'host:1',
  } }));
  assert.equal(mismatch.outcome, 'no_effect');
  assert.equal(mismatch.note, 'mcp_invoke:surface-mismatch');
  const unknownExecute = createExecute(runtimeDeps({
    mcpExecution: fakePort(executionOutcome(), calls, null),
  }));
  const unknown = await unknownExecute(mcpAction());
  assert.equal(unknown.outcome, 'no_effect');
  assert.equal(unknown.note, 'mcp_invoke:tool-not-found');
  assert.equal(calls.length, 0);
});

test('MCP runtime freshness rejection is zero-dispatch and stale', async () => {
  const calls: Array<{ request: McpExecutionRequest; dispatched: boolean }> = [];
  const execute = createExecute(runtimeDeps({
    mcpExecution: fakePort(executionOutcome(), calls),
    preDispatchFrameHash: async () => 'b'.repeat(16),
  }));
  const outcome = await execute(mcpAction());
  assert.equal(outcome.outcome, 'no_effect');
  assert.equal(outcome.note, 'mcp_invoke:stale-dispatch');
  assert.equal(outcome.dispatchFreshness, 'stale');
  assert.equal(outcome.physicalDispatches, 0);
  assert.equal(calls.length, 0);
});

test('MCP runtime crosses Action Spine exactly once and allows honest preflight denial', async () => {
  journal.configure(true, '', 1000);
  const dispatchedCalls: Array<{ request: McpExecutionRequest; dispatched: boolean }> = [];
  const dispatched = createExecute(runtimeDeps({
    actionSpineLifecycle: true,
    actionSpineLifecycleAudit: true,
    mcpExecution: fakePort(executionOutcome(), dispatchedCalls),
  }));
  const verified = await dispatched(mcpAction());
  assert.equal(verified.outcome, 'progress');
  assert.equal(verified.physicalDispatches, 1);
  assert.equal(dispatchedCalls.length, 1);
  let rows = journal.list(false).filter(entry => entry.tool === 'ACTION_LIFECYCLE');
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.args.actionKey, 'autonomy:mcp-invoke');
  assert.equal(rows[0]?.args.boundaryCrossed, true);

  journal.reset();
  journal.configure(true, '', 1000);
  const deniedCalls: Array<{ request: McpExecutionRequest; dispatched: boolean }> = [];
  const deniedPort: McpExecutionPort = {
    describe: () => ({ available: true, supportedKinds: ['mcp_invoke'], toolCount: 1, reason: 'test' }),
    resolve: () => executionTool(),
    invoke: async request => {
      deniedCalls.push({ request, dispatched: false });
      return executionOutcome({ status: 'denied', dispatched: false, transportStatus: 'not-called', reasonCodes: ['tool-not-allowed'] });
    },
  };
  const denied = createExecute(runtimeDeps({
    actionSpineLifecycle: true,
    actionSpineLifecycleAudit: true,
    mcpExecution: deniedPort,
  }));
  const blocked = await denied(mcpAction({ payload: {
    serverId: 'fixture-server', toolId: 'fixture.increment', arguments: { value: 9 },
  } }));
  assert.equal(blocked.outcome, 'no_effect');
  assert.equal(blocked.physicalDispatches, 0);
  assert.equal(deniedCalls.length, 1);
  rows = journal.list(false).filter(entry => entry.tool === 'ACTION_LIFECYCLE');
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.args.boundaryCrossed, false);
});

test('MCP world-action classification includes autonomy sidecars', () => {
  assert.equal(isDecisionStateWorldAction(mcpAction()), true);
  assert.equal(isEodaWorldAction(mcpAction()), true);
});

test('MCP stack config is default-off and only forwards an explicitly enabled port', () => {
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
  const offDeps = runtimeDeps({ mcpExecution: port, mcpTaskEvidence: taskEvidence });
  const offStack = buildAutonomyStack(config(), offDeps);
  assert.equal(offStack.mcpExecution, undefined);
  assert.equal(offDeps.mcpExecution, port, 'stack must not mutate the caller injection');
  assert.equal(offDeps.mcpTaskEvidence, taskEvidence, 'stack must not mutate the caller task evidence injection');
  const onDeps = runtimeDeps({ mcpExecution: port });
  const onStack = buildAutonomyStack(config({ autonomyMcpExecution: true }), onDeps);
  assert.equal(onStack.mcpExecution, port);
});

test('MCP autoPilot preserves independent task evidence through visual recheck and still requires final-state pass', async () => {
  const port = fakePort(executionOutcome());
  const goalSpec = { goal: 'g', successCriteria: ['fixture count is 1'], maxSteps: 2 };
  const goal = new GoalStateMachine(goalSpec, () => 1000);
  let finalStateCalls = 0;
  let actions = 0;
  const execute = createExecute(runtimeDeps({
    spec: goalSpec,
    mcpExecution: port,
    mcpTaskEvidence: {
      observe: async () => ({ criteriaEvidence: [{ index: 0, status: 'met' }], evidenceRefs: ['ev:9'] }),
    },
  }));
  const result = await runAutonomousLoop({
    perceive: async () => snapshot(),
    policy: {
      decide: async () => ({
        action: actions++ === 0
          ? mcpAction({ payload: { serverId: 'fixture-server', toolId: 'fixture.increment', arguments: {} } })
          : { kind: 'declare', rationale: 'recheck', expectedEffect: 'none', utility: 0.1, riskTier: 'benign' },
        uncertain: false,
        degraded: false,
      }),
    },
    execute,
    goal,
    mcpExecution: port,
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
    mcpExecution: port,
    mcpTaskEvidence: {
      observe: async () => ({ criteriaEvidence: [{ index: 0, status: 'met' }], evidenceRefs: ['ev:9'] }),
    },
  }));
  const blocked = await runAutonomousLoop({
    perceive: async () => snapshot(),
    policy: {
      decide: async () => ({
        action: blockedActions++ === 0
          ? mcpAction({ payload: { serverId: 'fixture-server', toolId: 'fixture.increment', arguments: {} } })
          : { kind: 'declare', rationale: 'recheck', expectedEffect: 'none', utility: 0.1, riskTier: 'benign' },
        uncertain: false,
        degraded: false,
      }),
    },
    execute: blockedExecute,
    goal: blockedGoal,
    mcpExecution: port,
    criteriaRecheck: async () => 'unrelated visual text',
    finalStateObserver: async () => ({ status: 'fail', evidence: 'independent fixture mismatch' }),
    now: () => 1000,
    sleep: async () => {},
  }, { maxSteps: 2 });
  assert.equal(blocked.phase, 'blocked');
  assert.notEqual(blockedGoal.progress.criteriaStatus[0]?.status, 'met');
});

test('MCP autoPilot enriches trusted risk before constitution and never executes vetoed actions', async () => {
  const cases: Array<[Partial<McpExecutionTool>, PolicyAction['riskTier']]> = [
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
      policy: { decide: async () => ({ action: mcpAction(), uncertain: false, degraded: false }) },
      execute: async () => { executions += 1; return { outcome: 'no_effect' }; },
      goal,
      mcpExecution: fakePort(executionOutcome(), [], executionTool(toolOverrides)),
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
    if (expectedRisk !== 'benign') assert.equal(result.escalateReason, 'approval-required');
  }
});
