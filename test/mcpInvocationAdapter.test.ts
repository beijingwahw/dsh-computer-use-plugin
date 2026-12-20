import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  McpInvocationAdapter,
  type McpInvocationAdapterOptions,
  type McpInvocationOutcome,
  type McpObserverRequest,
  type McpTransportRequest,
  type McpTransportResult,
} from '../src/autonomy/mcpInvocationAdapter.ts';
import type {
  McpActionIdentity,
  McpInvocationRequest,
  McpPolicyInput,
  McpReceiptInput,
  McpToolInput,
} from '../src/autonomy/mcpInvocation.ts';

const SURFACE = 'host:0';
const SESSION = 'a'.repeat(64);
const LIFECYCLE = 'b'.repeat(64);
const APPROVAL_SCOPE = 'c'.repeat(64);
const RESULT = 'e'.repeat(64);
const REVISION = 'f'.repeat(64);

function tool(overrides: Partial<McpToolInput> = {}): McpToolInput {
  return {
    id: 'fixture.read',
    serverId: 'fixture-server',
    supportedActionKinds: ['mcp.invoke'],
    riskTier: 'benign',
    sideEffect: false,
    verifiable: true,
    allowedSurfaces: [SURFACE],
    approvalScopeDigest: null,
    allowSensitiveArguments: false,
    maxArgumentBytes: 4096,
    provenance: ['test:fixture'],
    ...overrides,
  };
}

function policy(overrides: Partial<McpPolicyInput> = {}): McpPolicyInput {
  return {
    version: 1,
    enabled: true,
    allowedToolIds: ['fixture.read'],
    allowedSurfaces: [SURFACE],
    allowedSessionDigests: [SESSION],
    allowedRiskTiers: ['benign'],
    allowedLifecycleRunIdDigests: [LIFECYCLE],
    requireApprovalForSideEffects: true,
    maxArgumentBytes: 4096,
    maxResponseBytes: 4096,
    maxInvocations: 8,
    maxReceiptAgeMs: 1000,
    requireIndependentReceipt: true,
    ...overrides,
  };
}

function action(overrides: Partial<McpActionIdentity> = {}): McpActionIdentity {
  return {
    kind: 'mcp.invoke',
    targetDigest: '1'.repeat(64),
    payloadDigest: '2'.repeat(64),
    surface: SURFACE,
    sessionDigest: SESSION,
    ...overrides,
  };
}

function request(overrides: Partial<McpInvocationRequest> = {}): McpInvocationRequest {
  return {
    toolId: 'fixture.read',
    action: action(),
    arguments: { query: 'SECRET-QUERY' },
    lifecycleRunIdDigest: LIFECYCLE,
    evidenceRefs: ['ev:1'],
    requestedAt: 100,
    expiresAt: 1000,
    ...overrides,
  };
}

function transportResult(overrides: Partial<McpTransportResult> = {}): McpTransportResult {
  return {
    status: 'returned',
    resultDigest: RESULT,
    resultBytes: 128,
    revision: REVISION,
    observedAt: 200,
    evidenceRefs: ['ev:2'],
    reasonCode: 'returned',
    ...overrides,
  };
}

function observerReceipt(input: McpObserverRequest, overrides: Partial<McpReceiptInput> = {}): McpReceiptInput {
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

function adapterWith(options: Partial<McpInvocationAdapterOptions> = {}, toolOverrides: Partial<McpToolInput> = {}) {
  const adapter = new McpInvocationAdapter({ policy: policy(), now: () => 200, ...options });
  assert.equal(adapter.registerTool(tool(toolOverrides)).ok, true);
  return adapter;
}

test('MCP adapter is default-off and never calls injected ports', async () => {
  let transportCalls = 0;
  let observerCalls = 0;
  const adapter = adapterWith({
    policy: undefined,
    transport: { invoke: async () => { transportCalls += 1; return transportResult(); } },
    observer: { observe: async () => { observerCalls += 1; return null; } },
  });
  const outcome = await adapter.invoke(request());
  assert.equal(outcome.decision.status, 'deny');
  assert.deepEqual(outcome.decision.reasonCodes, ['disabled']);
  assert.equal(outcome.dispatched, false);
  assert.equal(outcome.transportStatus, 'not-called');
  assert.equal(transportCalls, 0);
  assert.equal(observerCalls, 0);
  assert.equal(adapter.summary().invocations, 0);
});

test('MCP adapter blocks missing transport or observer before dispatch', async () => {
  const noTransport = adapterWith({ transport: undefined, observer: { observe: async () => null } });
  const first = await noTransport.invoke(request());
  assert.equal(first.dispatched, false);
  assert.ok(first.reasonCodes.includes('transport-unavailable'));
  assert.equal(noTransport.summary().aborted, 1);
  assert.equal(noTransport.summary().dispatched, 0);

  let transportCalls = 0;
  const noObserver = adapterWith({
    transport: { invoke: async () => { transportCalls += 1; return transportResult(); } },
    observer: undefined,
  });
  const second = await noObserver.invoke(request());
  assert.equal(second.dispatched, false);
  assert.ok(second.reasonCodes.includes('observer-unavailable'));
  assert.equal(transportCalls, 0);
  assert.equal(noObserver.summary().aborted, 1);
  assert.equal(noObserver.summary().dispatched, 0);
});

test('MCP adapter binds server/tool/action/lifecycle and settles only from an independent observer', async () => {
  const transportCalls: McpTransportRequest[] = [];
  const observerCalls: McpObserverRequest[] = [];
  const adapter = adapterWith({
    transport: {
      invoke: async input => {
        transportCalls.push(input);
        return transportResult();
      },
    },
    observer: {
      observe: async input => {
        observerCalls.push(input);
        return observerReceipt(input);
      },
    },
  });
  const outcome = await adapter.invoke(request());
  assert.equal(outcome.decision.status, 'allow');
  assert.equal(outcome.dispatched, true);
  assert.equal(outcome.transportStatus, 'returned');
  assert.equal(outcome.receipt?.status, 'verified');
  assert.equal(outcome.receipt?.reasonCode, 'verified');
  assert.equal(outcome.successDeclared, false);
  assert.equal(outcome.authority, 'action-receipt-only');
  assert.equal(transportCalls.length, 1);
  assert.equal(observerCalls.length, 1);
  assert.equal(transportCalls[0]?.serverId, 'fixture-server');
  assert.equal(transportCalls[0]?.toolId, 'fixture.read');
  assert.equal(transportCalls[0]?.arguments.query, 'SECRET-QUERY');
  assert.equal(transportCalls[0]?.timeoutMs, 5000);
  assert.equal(transportCalls[0]?.signal.aborted, false);
  assert.equal(observerCalls[0]?.invocationId, outcome.decision.invocationId);
  assert.equal(observerCalls[0]?.lifecycleRunIdDigest, LIFECYCLE);
  assert.equal(adapter.summary().verified, 1);
  assert.equal(JSON.stringify(outcome).includes('SECRET-QUERY'), false);
  assert.equal(JSON.stringify(adapter.snapshot()).includes('SECRET-QUERY'), false);
});

test('MCP adapter rejects allowlist and approval failures with zero port calls', async () => {
  let transportCalls = 0;
  let observerCalls = 0;
  const ports = {
    transport: { invoke: async () => { transportCalls += 1; return transportResult(); } },
    observer: { observe: async () => { observerCalls += 1; return null; } },
  };
  const denied = adapterWith({ ...ports, policy: policy({ allowedToolIds: [] }) });
  const first = await denied.invoke(request());
  assert.deepEqual(first.decision.reasonCodes, ['tool-not-allowed']);
  assert.equal(first.dispatched, false);

  const approval = adapterWith(ports, { sideEffect: true, approvalScopeDigest: APPROVAL_SCOPE });
  const second = await approval.invoke(request());
  assert.equal(second.decision.status, 'escalate');
  assert.deepEqual(second.decision.reasonCodes, ['approval-required']);
  assert.equal(second.dispatched, false);
  assert.equal(transportCalls, 0);
  assert.equal(observerCalls, 0);
});

test('MCP adapter never lets executor self-report become verified', async () => {
  const adapter = adapterWith({
    transport: { invoke: async () => transportResult() },
    observer: {
      observe: async input => observerReceipt(input, { source: 'executor-self-report' }),
    },
  });
  const outcome = await adapter.invoke(request());
  assert.equal(outcome.dispatched, true);
  assert.equal(outcome.receipt?.status, 'unverified');
  assert.equal(outcome.receipt?.reasonCode, 'receipt-not-independent');
  assert.ok(outcome.reasonCodes.includes('observer-mismatch'));
  assert.equal(adapter.summary().verified, 0);
  assert.equal(adapter.summary().unverified, 1);
});

test('MCP adapter handles empty, throwing, timing-out and malformed observers fail-closed', async () => {
  const cases: Array<[string, McpInvocationAdapterOptions['observer'], McpInvocationOutcome['reasonCodes'][number]]> = [
    ['empty', { observe: async () => null }, 'observer-unavailable'],
    ['error', { observe: async () => { throw new Error('SECRET-OBSERVER-ERROR'); } }, 'observer-error'],
    ['timeout', { observe: async () => new Promise<McpReceiptInput | null>(() => {}) }, 'observer-timeout'],
    ['malformed', { observe: async () => ({ source: 'independent-observer' } as unknown as McpReceiptInput) }, 'observer-malformed'],
  ];
  for (const [name, observer, reason] of cases) {
    const adapter = adapterWith({
      transport: { invoke: async () => transportResult() },
      observer,
      observerTimeoutMs: 5,
    });
    const outcome = await adapter.invoke(request({ arguments: { query: name } }));
    assert.equal(outcome.dispatched, true, name);
    assert.equal(outcome.receipt?.status, 'unverified', name);
    assert.ok(outcome.reasonCodes.includes(reason), name);
    assert.equal(JSON.stringify(outcome).includes('SECRET-OBSERVER-ERROR'), false, name);
  }
});

test('MCP adapter handles transport throw, timeout and malformed result without retry', async () => {
  let throwCalls = 0;
  const throwing = adapterWith({
    transport: { invoke: async () => { throwCalls += 1; throw new Error('SECRET-TRANSPORT-ERROR'); } },
    observer: { observe: async () => null },
  });
  const first = await throwing.invoke(request({ arguments: { query: 'throw' } }));
  assert.equal(first.transportStatus, 'error');
  assert.ok(first.reasonCodes.includes('transport-error'));
  assert.equal(throwCalls, 1);

  let timeoutCalls = 0;
  let timeoutSignal: AbortSignal | undefined;
  const timingOut = adapterWith({
    transport: {
      invoke: async input => {
        timeoutCalls += 1;
        timeoutSignal = input.signal;
        return new Promise<McpTransportResult>(() => {});
      },
    },
    observer: { observe: async () => null },
    timeoutMs: 5,
  });
  const second = await timingOut.invoke(request({ arguments: { query: 'timeout' } }));
  assert.equal(second.transportStatus, 'timeout');
  assert.ok(second.reasonCodes.includes('transport-timeout'));
  assert.equal(timeoutCalls, 1);
  assert.equal(timeoutSignal?.aborted, true);

  let malformedCalls = 0;
  const malformed = adapterWith({
    transport: {
      invoke: async () => {
        malformedCalls += 1;
        return { status: 'returned', raw: 'SECRET-RESULT' } as unknown as McpTransportResult;
      },
    },
    observer: { observe: async () => null },
  });
  const third = await malformed.invoke(request({ arguments: { query: 'malformed' } }));
  assert.equal(third.transportStatus, 'malformed');
  assert.ok(third.reasonCodes.includes('transport-malformed'));
  assert.equal(malformedCalls, 1);
  assert.equal(JSON.stringify(third).includes('SECRET-RESULT'), false);
  assert.equal(JSON.stringify(third).includes('SECRET-TRANSPORT-ERROR'), false);
});

test('MCP adapter rejects observer binding mismatches and duplicate invocations', async () => {
  const mismatch = adapterWith({
    transport: { invoke: async () => transportResult() },
    observer: {
      observe: async input => observerReceipt(input, { lifecycleRunIdDigest: '9'.repeat(64) }),
    },
  });
  const first = await mismatch.invoke(request());
  assert.equal(first.receipt?.status, 'unverified');
  assert.ok(first.reasonCodes.includes('observer-mismatch'));

  let transportCalls = 0;
  const replay = adapterWith({
    transport: { invoke: async () => { transportCalls += 1; return transportResult(); } },
    observer: { observe: async input => observerReceipt(input) },
  });
  const allowed = await replay.invoke(request());
  assert.equal(allowed.receipt?.status, 'verified');
  const duplicate = await replay.invoke(request());
  assert.equal(duplicate.decision.status, 'deny');
  assert.deepEqual(duplicate.decision.reasonCodes, ['invocation-replay']);
  assert.equal(duplicate.dispatched, false);
  assert.equal(transportCalls, 1);
});
