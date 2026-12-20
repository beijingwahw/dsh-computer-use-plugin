import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { canonicalJson } from '../src/dialects/canonical.ts';
import {
  CliInvocationLedger,
  buildCliArgv,
  verifyCliInvocationSnapshot,
  type CliActionIdentity,
  type CliInvocationRequest,
  type CliPolicyInput,
  type CliReceiptInput,
  type CliToolInput,
} from '../src/autonomy/cliInvocation.ts';

const SURFACE = 'host:0';
const SESSION = 'a'.repeat(64);
const LIFECYCLE = 'b'.repeat(64);
const RESULT = 'e'.repeat(64);
const REVISION = 'f'.repeat(64);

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
    provenance: ['test:cli'],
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

function action(overrides: Partial<CliActionIdentity> = {}): CliActionIdentity {
  return {
    kind: 'cli.invoke',
    targetDigest: '1'.repeat(64),
    payloadDigest: '2'.repeat(64),
    surface: SURFACE,
    sessionDigest: SESSION,
    ...overrides,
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

function ledgerWith(overrides: Partial<CliPolicyInput> = {}, toolOverrides: Partial<CliToolInput> = {}) {
  const ledger = new CliInvocationLedger(policy(overrides), { now: () => 200 });
  assert.equal(ledger.registerTool(tool(toolOverrides)).ok, true);
  return ledger;
}

function allow(ledger: CliInvocationLedger, overrides: Partial<CliInvocationRequest> = {}) {
  const decision = ledger.authorize(request(overrides));
  assert.equal(decision.status, 'allow');
  assert.ok(decision.invocationId);
  return decision;
}

function dispatch(ledger: CliInvocationLedger, invocationId: string) {
  return ledger.markDispatched({ invocationId, at: 200, action: action(), lifecycleRunIdDigest: LIFECYCLE });
}

function settle(ledger: CliInvocationLedger, invocationId: string, overrides: Partial<CliReceiptInput & { now: number }> = {}) {
  return ledger.settle({
    invocationId,
    action: action(),
    lifecycleRunIdDigest: LIFECYCLE,
    source: 'independent-observer',
    status: 'verified',
    resultDigest: RESULT,
    resultBytes: 128,
    revision: REVISION,
    observedAt: 200,
    evidenceRefs: ['ev:2'],
    now: 200,
    ...overrides,
  });
}

test('CLI invocation core is default-off and fails closed before dispatch', () => {
  const ledger = new CliInvocationLedger(undefined, { now: () => 200 });
  assert.equal(ledger.registerTool(tool()).ok, true);
  const decision = ledger.authorize(request());
  assert.equal(decision.status, 'deny');
  assert.deepEqual(decision.reasonCodes, ['disabled']);
  assert.equal(decision.invocationId, null);
  assert.equal(verifyCliInvocationSnapshot(ledger.snapshot()), true);
});

test('CLI tool registration rejects shells, malformed argv and invalid schemas', () => {
  const ledger = new CliInvocationLedger(policy(), { now: () => 200 });
  assert.equal(ledger.registerTool(tool()).ok, true);
  assert.equal(ledger.registerTool(tool()).ok, true);
  assert.equal(ledger.registerTool(tool({ executable: 'cmd.exe' })).ok, false);
  assert.equal(ledger.registerTool(tool({ id: 'bad id' })).ok, false);
  assert.equal(ledger.registerTool(tool({ id: 'other', argumentOrder: ['missing'] })).ok, false);
  assert.equal(ledger.registerTool(tool({ id: 'other', argumentSchema: { amount: { type: 'integer', required: true, min: 5, max: 1 } } })).ok, false);
  assert.equal(ledger.registerTool(tool({ id: 'other', sideEffect: true, verifiable: false })).ok, false);
  const snapshot = ledger.snapshot();
  assert.equal(JSON.stringify(snapshot).includes('state.json'), false);
  assert.equal(JSON.stringify(snapshot).includes('fixture.mjs'), false);
  assert.equal(verifyCliInvocationSnapshot(snapshot), true);
});

test('CLI argv is host-constructed from fixed args and validated typed arguments', () => {
  const ledger = ledgerWith();
  const registered = ledger.getTool('fixture.increment')!;
  assert.deepEqual(buildCliArgv(registered, { amount: 3 }), ['fixture.mjs', '--state', 'state.json', '3']);
  assert.equal(buildCliArgv(registered, { amount: 6 }), null);
  assert.equal(buildCliArgv(registered, { amount: 2, extra: true }), null);
  assert.equal(buildCliArgv(registered, { amount: 2.5 }), null);
});

test('CLI lifecycle requires bound dispatch and an independent receipt', () => {
  const ledger = ledgerWith();
  const decision = allow(ledger, { arguments: { amount: 2 } });
  assert.equal(dispatch(ledger, decision.invocationId!).ok, true);
  const settled = settle(ledger, decision.invocationId!);
  assert.equal(settled?.status, 'verified');
  assert.equal(ledger.summary().verified, 1);
  const snapshot = ledger.snapshot();
  assert.equal(verifyCliInvocationSnapshot(snapshot), true);
  assert.equal(snapshot.secretSafe, true);
  assert.equal(snapshot.authority, 'observation-and-enforcement-only');
  assert.equal(snapshot.invocations[0]?.toolDispatches, 1);
});

test('CLI routing denies policy, surface, session, lifecycle and argument failures', () => {
  const cases: Array<[Partial<CliPolicyInput>, Partial<CliToolInput>, Partial<CliInvocationRequest>, string]> = [
    [{ allowedToolIds: [] }, {}, {}, 'tool-not-allowed'],
    [{}, { supportedActionKinds: ['other'] }, {}, 'action-not-supported'],
    [{ allowedSurfaces: ['host:1'] }, {}, {}, 'surface-mismatch'],
    [{ allowedSessionDigests: ['9'.repeat(64)] }, {}, {}, 'session-mismatch'],
    [{ allowedLifecycleRunIdDigests: ['9'.repeat(64)] }, {}, {}, 'lifecycle-mismatch'],
    [{ allowedRiskTiers: ['sensitive'] }, {}, {}, 'risk-denied'],
    [{}, {}, { arguments: { amount: 9 } }, 'argument-invalid'],
    [{}, {}, { arguments: { amount: 2, password: 'SECRET' } }, 'argument-invalid'],
  ];
  for (const [policyOverrides, toolOverrides, requestOverrides, reason] of cases) {
    const ledger = ledgerWith(policyOverrides, toolOverrides);
    const decision = ledger.authorize(request(requestOverrides));
    assert.equal(decision.status, 'deny');
    assert.deepEqual(decision.reasonCodes, [reason]);
    assert.equal(ledger.summary().invocations, 0);
  }
});

test('CLI observation binding separates state-forward repeats from replay', () => {
  const ledger = ledgerWith();
  const first = allow(ledger, { observationDigest: '1'.repeat(64) });
  assert.deepEqual(ledger.authorize(request({ observationDigest: '1'.repeat(64) })).reasonCodes, ['invocation-replay']);
  const second = allow(ledger, { observationDigest: '2'.repeat(64) });
  assert.notEqual(first.invocationId, second.invocationId);
  assert.equal(verifyCliInvocationSnapshot(ledger.snapshot()), true);
});

test('CLI snapshot rejects outer and audit digest tampering', () => {
  const ledger = ledgerWith();
  const decision = allow(ledger);
  dispatch(ledger, decision.invocationId!);
  settle(ledger, decision.invocationId!);
  const snapshot = ledger.snapshot();
  assert.equal(verifyCliInvocationSnapshot(snapshot), true);
  const { digest: _digest, ...body } = snapshot;
  const resigned = { ...snapshot, digest: createHash('sha256').update(canonicalJson(body), 'utf8').digest('hex') };
  resigned.invocations[0].observationDigest = '9'.repeat(64);
  assert.equal(verifyCliInvocationSnapshot(resigned), false);
  const auditDigest = createHash('sha256').update(canonicalJson({
    summary: snapshot.summary,
    diagnostics: snapshot.diagnostics,
    stats: snapshot.stats,
  }), 'utf8').digest('hex');
  const deep = { ...snapshot, auditDigest };
  const { digest: _outer, ...deepBody } = deep;
  deep.digest = createHash('sha256').update(canonicalJson(deepBody), 'utf8').digest('hex');
  deep.summary.verified = 99;
  assert.equal(verifyCliInvocationSnapshot(deep), false);
});
