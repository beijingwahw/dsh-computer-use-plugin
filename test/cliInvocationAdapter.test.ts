import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CliInvocationAdapter,
  type CliInvocationAdapterOptions,
  type CliInvocationOutcome,
  type CliObserverRequest,
  type CliTransportRequest,
  type CliTransportResult,
} from '../src/autonomy/cliInvocationAdapter.ts';
import type {
  CliActionIdentity,
  CliInvocationRequest,
  CliPolicyInput,
  CliReceiptInput,
  CliToolInput,
} from '../src/autonomy/cliInvocation.ts';

const SURFACE = 'host:0';
const SESSION = 'a'.repeat(64);
const LIFECYCLE = 'b'.repeat(64);
const RESULT = 'e'.repeat(64);
const REVISION = 'f'.repeat(64);
const SECRET = 'SECRET-CLI-ARGUMENT';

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
    maxArgumentBytes: 4_096,
    provenance: ['test:cli-adapter'],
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
    allowedRiskTiers: ['benign'],
    allowedLifecycleRunIdDigests: [LIFECYCLE],
    requireApprovalForSideEffects: false,
    maxArgumentBytes: 4_096,
    maxResponseBytes: 4_096,
    maxInvocations: 8,
    maxReceiptAgeMs: 1_000,
    requireIndependentReceipt: true,
    ...overrides,
  };
}

function action(): CliActionIdentity {
  return {
    kind: 'cli.invoke',
    targetDigest: '1'.repeat(64),
    payloadDigest: '2'.repeat(64),
    surface: SURFACE,
    sessionDigest: SESSION,
  };
}

function request(overrides: Partial<CliInvocationRequest> = {}): CliInvocationRequest {
  return {
    toolId: 'fixture.increment',
    action: action(),
    arguments: { amount: 2 },
    lifecycleRunIdDigest: LIFECYCLE,
    evidenceRefs: ['ev:1'],
    requestedAt: 100,
    expiresAt: 1_000,
    ...overrides,
  };
}

function transportResult(overrides: Partial<CliTransportResult> = {}): CliTransportResult {
  return {
    status: 'returned',
    reasonCode: 'returned',
    exitCode: 0,
    signal: null,
    stdoutDigest: '3'.repeat(64),
    stdoutBytes: 10,
    stderrDigest: null,
    stderrBytes: 0,
    resultDigest: RESULT,
    resultBytes: 10,
    revision: REVISION,
    observedAt: 200,
    evidenceRefs: ['ev:2'],
    ...overrides,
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

function adapterWith(options: Partial<CliInvocationAdapterOptions> = {}, toolOverrides: Partial<CliToolInput> = {}) {
  const adapter = new CliInvocationAdapter({ policy: policy(), now: () => 200, ...options });
  assert.equal(adapter.registerTool(tool(toolOverrides)).ok, true);
  return adapter;
}

test('CLI adapter is default-off and never calls injected ports', async () => {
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
});

test('CLI adapter blocks missing transport or observer before dispatch', async () => {
  const noTransport = adapterWith({ transport: undefined, observer: { observe: async () => null } });
  const first = await noTransport.invoke(request());
  assert.equal(first.dispatched, false);
  assert.ok(first.reasonCodes.includes('transport-unavailable'));
  assert.equal(noTransport.summary().aborted, 1);

  let transportCalls = 0;
  const noObserver = adapterWith({
    transport: { invoke: async () => { transportCalls += 1; return transportResult(); } },
    observer: undefined,
  });
  const second = await noObserver.invoke(request());
  assert.equal(second.dispatched, false);
  assert.ok(second.reasonCodes.includes('observer-unavailable'));
  assert.equal(transportCalls, 0);
});

test('CLI adapter constructs host argv, fires one boundary and settles independently', async () => {
  const transportCalls: CliTransportRequest[] = [];
  const observerCalls: CliObserverRequest[] = [];
  const order: string[] = [];
  const adapter = adapterWith({
    transport: {
      invoke: async input => {
        order.push('transport');
        transportCalls.push(input);
        return transportResult();
      },
    },
    observer: {
      observe: async input => {
        order.push('observer');
        observerCalls.push(input);
        return receipt(input);
      },
    },
  });
  const outcome = await adapter.invoke(request({ arguments: { amount: 3 } }), {
    onDispatch: () => { order.push('boundary'); },
  });
  assert.equal(outcome.dispatched, true);
  assert.equal(outcome.receipt?.status, 'verified');
  assert.equal(outcome.successDeclared, false);
  assert.equal(outcome.authority, 'action-receipt-only');
  assert.deepEqual(order, ['boundary', 'transport', 'observer']);
  assert.equal(transportCalls.length, 1);
  assert.equal(transportCalls[0]?.executable, 'node');
  assert.deepEqual(transportCalls[0]?.argv, ['fixture.mjs', '--state', 'state.json', '3']);
  assert.equal(transportCalls[0]?.timeoutMs, 5_000);
  assert.equal(transportCalls[0]?.maxStdoutBytes, 1_048_576);
  assert.equal(transportCalls[0]?.maxStderrBytes, 1_048_576);
  assert.equal(observerCalls.length, 1);
  assert.equal(adapter.summary().verified, 1);
  assert.equal(JSON.stringify(outcome).includes('state.json'), false);
  assert.equal(JSON.stringify(adapter.snapshot()).includes('state.json'), false);
});

test('CLI adapter never lets executor self-report become verified', async () => {
  const adapter = adapterWith({
    transport: { invoke: async () => transportResult() },
    observer: { observe: async input => receipt(input, { source: 'executor-self-report' }) },
  });
  const outcome = await adapter.invoke(request());
  assert.equal(outcome.dispatched, true);
  assert.equal(outcome.receipt?.status, 'unverified');
  assert.equal(outcome.receipt?.reasonCode, 'receipt-not-independent');
  assert.equal(adapter.summary().verified, 0);
});

test('CLI adapter handles empty, throwing, timing-out and malformed observers fail-closed', async () => {
  const cases: Array<[string, CliInvocationAdapterOptions['observer'], CliInvocationOutcome['reasonCodes'][number]]> = [
    ['empty', { observe: async () => null }, 'observer-unavailable'],
    ['error', { observe: async () => { throw new Error('SECRET-OBSERVER-ERROR'); } }, 'observer-error'],
    ['timeout', { observe: async () => new Promise<CliReceiptInput | null>(() => {}) }, 'observer-timeout'],
    ['malformed', { observe: async () => ({ source: 'independent-observer' } as unknown as CliReceiptInput) }, 'observer-malformed'],
  ];
  for (const [name, observer, reason] of cases) {
    const adapter = adapterWith({
      transport: { invoke: async () => transportResult() },
      observer,
      observerTimeoutMs: 5,
    });
    const outcome = await adapter.invoke(request({ arguments: { amount: name === 'empty' ? 1 : 2 } }));
    assert.equal(outcome.dispatched, true, name);
    assert.equal(outcome.receipt?.status, 'unverified', name);
    assert.ok(outcome.reasonCodes.includes(reason), name);
    assert.equal(JSON.stringify(outcome).includes('SECRET-OBSERVER-ERROR'), false, name);
  }
});

test('CLI adapter handles transport throw, timeout and malformed result without retry', async () => {
  let throwCalls = 0;
  const throwing = adapterWith({
    transport: { invoke: async () => { throwCalls += 1; throw new Error('SECRET-TRANSPORT-ERROR'); } },
    observer: { observe: async input => receipt(input) },
  });
  const thrown = await throwing.invoke(request());
  assert.equal(thrown.dispatched, true);
  assert.equal(thrown.transportStatus, 'error');
  assert.equal(throwCalls, 1);
  assert.equal(JSON.stringify(thrown).includes('SECRET-TRANSPORT-ERROR'), false);

  let timeoutCalls = 0;
  const timing = adapterWith({
    transport: { invoke: async () => { timeoutCalls += 1; return new Promise<CliTransportResult>(() => {}); } },
    observer: { observe: async input => receipt(input) },
    timeoutMs: 5,
  });
  const timedOut = await timing.invoke(request());
  assert.equal(timedOut.transportStatus, 'timeout');
  assert.equal(timeoutCalls, 1);

  const malformed = adapterWith({
    transport: { invoke: async () => ({ status: 'returned' } as unknown as CliTransportResult) },
    observer: { observe: async input => receipt(input) },
  });
  const malformedOutcome = await malformed.invoke(request());
  assert.equal(malformedOutcome.transportStatus, 'malformed');
  assert.equal(malformedOutcome.receipt?.status, 'unverified');
});

test('CLI adapter rejects invalid arguments before transport and preserves secret-safe snapshots', async () => {
  let transportCalls = 0;
  const adapter = adapterWith({
    transport: { invoke: async () => { transportCalls += 1; return transportResult(); } },
    observer: { observe: async input => receipt(input) },
  });
  const outcome = await adapter.invoke(request({ arguments: { amount: 99 } }));
  assert.equal(outcome.dispatched, false);
  assert.deepEqual(outcome.decision.reasonCodes, ['argument-invalid']);
  assert.equal(transportCalls, 0);
  assert.equal(JSON.stringify(adapter.snapshot()).includes(SECRET), false);
});
