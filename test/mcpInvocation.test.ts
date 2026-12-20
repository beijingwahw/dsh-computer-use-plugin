import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { canonicalJson } from '../src/dialects/canonical.ts';
import {
  McpInvocationLedger,
  verifyMcpInvocationSnapshot,
  type McpActionIdentity,
  type McpInvocationRequest,
  type McpPolicyInput,
  type McpReceiptInput,
  type McpToolInput,
} from '../src/autonomy/mcpInvocation.ts';

const SURFACE = 'host:0';
const SESSION = 'a'.repeat(64);
const LIFECYCLE = 'b'.repeat(64);
const APPROVAL_SCOPE = 'c'.repeat(64);
const APPROVAL_TOKEN = 'd'.repeat(64);
const RESULT = 'e'.repeat(64);
const REVISION = 'f'.repeat(64);

function tool(overrides: Partial<McpToolInput> = {}): McpToolInput {
  return {
    id: 'fixture.read',
    serverId: 'fixture',
    supportedActionKinds: ['mcp.invoke'],
    riskTier: 'benign',
    sideEffect: false,
    verifiable: true,
    allowedSurfaces: [SURFACE],
    approvalScopeDigest: null,
    allowSensitiveArguments: false,
    maxArgumentBytes: 4_096,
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
    maxArgumentBytes: 4_096,
    maxResponseBytes: 4_096,
    maxInvocations: 8,
    maxReceiptAgeMs: 1_000,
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
    arguments: { query: 'report' },
    lifecycleRunIdDigest: LIFECYCLE,
    evidenceRefs: ['ev:1'],
    requestedAt: 100,
    expiresAt: 1_000,
    ...overrides,
  };
}

function approval(overrides: Partial<NonNullable<McpInvocationRequest['approval']>> = {}) {
  return {
    tokenDigest: APPROVAL_TOKEN,
    scopeDigest: APPROVAL_SCOPE,
    expiresAt: 2_000,
    ...overrides,
  };
}

function ledgerWith(overrides: Partial<McpPolicyInput> = {}, toolOverrides: Partial<McpToolInput> = {}, now = 200) {
  const ledger = new McpInvocationLedger(policy(overrides), { now: () => now });
  assert.equal(ledger.registerTool(tool(toolOverrides)).ok, true);
  return ledger;
}

function allow(ledger: McpInvocationLedger, overrides: Partial<McpInvocationRequest> = {}) {
  const decision = ledger.authorize(request(overrides));
  assert.equal(decision.status, 'allow');
  assert.ok(decision.invocationId);
  return decision;
}

function dispatch(ledger: McpInvocationLedger, invocationId: string, overrides: Partial<Parameters<McpInvocationLedger['markDispatched']>[0]> = {}) {
  return ledger.markDispatched({ invocationId, at: 200, action: action(), lifecycleRunIdDigest: LIFECYCLE, ...overrides });
}

function settle(ledger: McpInvocationLedger, invocationId: string, overrides: Partial<McpReceiptInput & { now: number }> = {}) {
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

function resignSnapshot(snapshot: any): any {
  const { digest: _digest, ...body } = snapshot;
  return { ...snapshot, digest: createHash('sha256').update(canonicalJson(body), 'utf8').digest('hex') };
}

function resignSnapshotDeep(snapshot: any): any {
  const auditDigest = createHash('sha256').update(canonicalJson({
    summary: snapshot.summary,
    diagnostics: snapshot.diagnostics,
    stats: snapshot.stats,
  }), 'utf8').digest('hex');
  const withAudit = { ...snapshot, auditDigest };
  const { digest: _digest, ...body } = withAudit;
  return { ...withAudit, digest: createHash('sha256').update(canonicalJson(body), 'utf8').digest('hex') };
}

test('MCP invocation core is default-off and fails closed before dispatch', () => {
  const ledger = new McpInvocationLedger(undefined, { now: () => 200 });
  assert.equal(ledger.registerTool(tool()).ok, true);
  const decision = ledger.authorize(request());
  assert.equal(decision.status, 'deny');
  assert.deepEqual(decision.reasonCodes, ['disabled']);
  assert.equal(decision.invocationId, null);
  assert.equal(ledger.summary().invocations, 0);
  assert.equal(verifyMcpInvocationSnapshot(ledger.snapshot()), true);
});

test('MCP invocation core validates policy/tool registration and bounds tool count', () => {
  assert.throws(() => new McpInvocationLedger({ ...policy(), enabled: 'yes' } as unknown as McpPolicyInput), /invalid MCP invocation policy/);
  const ledger = new McpInvocationLedger(policy(), { maxTools: 1 });
  assert.equal(ledger.registerTool(tool()).ok, true);
  assert.equal(ledger.registerTool(tool()).ok, true);
  assert.equal(ledger.registerTool(tool({ serverId: 'other' })).ok, false);
  assert.equal(ledger.registerTool(tool({ id: 'fixture.write' })).ok, false);
  assert.equal(ledger.registerTool(tool({ id: 'bad id' })).ok, false);
  assert.equal(ledger.registerTool(tool({ id: 'unsafe', sideEffect: true, verifiable: false })).ok, false);
  const resolved = ledger.getTool('fixture.read');
  assert.equal(resolved?.serverId, 'fixture');
  resolved!.allowedSurfaces.push('host:1');
  assert.deepEqual(ledger.getTool('fixture.read')?.allowedSurfaces, [SURFACE]);
});

test('MCP invocation lifecycle requires bound dispatch and an independent receipt', () => {
  const ledger = ledgerWith();
  const decision = allow(ledger, { arguments: { query: 'SECRET-QUERY' } });
  assert.equal(ledger.summary().authorized, 1);
  assert.equal(dispatch(ledger, decision.invocationId!).ok, true);
  assert.equal(ledger.summary().dispatched, 1);
  const settled = settle(ledger, decision.invocationId!);
  assert.equal(settled?.status, 'verified');
  assert.equal(settled?.reasonCode, 'verified');
  assert.equal(ledger.summary().verified, 1);
  const snapshot = ledger.snapshot();
  assert.equal(verifyMcpInvocationSnapshot(snapshot), true);
  assert.equal(snapshot.secretSafe, true);
  assert.equal(snapshot.authority, 'observation-and-enforcement-only');
  assert.equal(JSON.stringify(snapshot).includes('SECRET-QUERY'), false);
  assert.equal(snapshot.invocations[0]?.toolDispatches, 1);
  assert.equal(snapshot.receipts[0]?.resultDigest, RESULT);
});

test('MCP routing denies unknown, unlisted, unsupported, wrong-surface, wrong-session, wrong-lifecycle and wrong-risk calls', () => {
  const cases: Array<[Partial<McpPolicyInput>, Partial<McpToolInput>, Partial<McpInvocationRequest>, string]> = [
    [{ allowedToolIds: [] }, {}, {}, 'tool-not-allowed'],
    [{}, { supportedActionKinds: ['other'] }, {}, 'action-not-supported'],
    [{ allowedSurfaces: ['host:1'] }, {}, {}, 'surface-mismatch'],
    [{}, { allowedSurfaces: ['host:1'] }, {}, 'surface-mismatch'],
    [{ allowedSessionDigests: ['9'.repeat(64)] }, {}, {}, 'session-mismatch'],
    [{ allowedLifecycleRunIdDigests: ['9'.repeat(64)] }, {}, {}, 'lifecycle-mismatch'],
    [{ allowedRiskTiers: ['sensitive'] }, {}, {}, 'risk-denied'],
  ];
  for (const [policyOverrides, toolOverrides, requestOverrides, reason] of cases) {
    const ledger = ledgerWith(policyOverrides, toolOverrides);
    const decision = ledger.authorize(request(requestOverrides));
    assert.equal(decision.status, 'deny');
    assert.deepEqual(decision.reasonCodes, [reason]);
    assert.equal(decision.invocationId, null);
    assert.equal(ledger.summary().invocations, 0);
  }
  const ledger = ledgerWith();
  assert.deepEqual(ledger.authorize(request({ toolId: 'missing' })).reasonCodes, ['tool-not-found']);
});

test('MCP side-effect approval is explicit, scoped, unexpired and never stores the token', () => {
  const ledger = ledgerWith({}, { sideEffect: true, approvalScopeDigest: APPROVAL_SCOPE });
  const required = ledger.authorize(request({ arguments: { query: 'SECRET-APPROVAL-QUERY' } }));
  assert.equal(required.status, 'escalate');
  assert.deepEqual(required.reasonCodes, ['approval-required']);
  assert.equal(required.invocationId, null);
  assert.deepEqual(ledger.authorize(request({ approval: approval({ scopeDigest: '9'.repeat(64) }) })).reasonCodes, ['approval-mismatch']);
  assert.deepEqual(ledger.authorize(request({ approval: approval({ expiresAt: 200 }) })).reasonCodes, ['approval-expired']);
  const decision = allow(ledger, { approval: approval() });
  assert.equal(JSON.stringify(ledger.snapshot()).includes(APPROVAL_TOKEN), false);
  assert.equal(JSON.stringify(ledger.snapshot()).includes('SECRET-APPROVAL-QUERY'), false);
  assert.equal(decision.status, 'allow');
});

test('MCP arguments are canonical, bounded, sensitive-key aware and fail closed on malformed values', () => {
  const ledger = ledgerWith({}, { maxArgumentBytes: 128 });
  assert.deepEqual(ledger.authorize(request({ arguments: { password: 'SECRET' } })).reasonCodes, ['sensitive-argument']);
  assert.deepEqual(ledger.authorize(request({ arguments: { query: 'x'.repeat(129) } })).reasonCodes, ['argument-too-large']);
  const cyclic: Record<string, unknown> = {};
  cyclic.self = cyclic;
  const sparse = new Array(2);
  sparse[1] = 'x';
  for (const args of [
    { value: undefined }, { value: 1n }, { value: Number.NaN }, { value: () => 1 },
    { value: 'bad\u0000text' }, cyclic, { value: sparse },
  ]) {
    assert.deepEqual(ledger.authorize(request({ arguments: args as Record<string, unknown> })).reasonCodes, ['argument-invalid']);
  }
  const first = allow(ledger, { arguments: { b: 2, a: 1 } });
  const replay = ledger.authorize(request({ arguments: { a: 1, b: 2 } }));
  assert.deepEqual(replay.reasonCodes, ['invocation-replay']);
  assert.equal(replay.invocationId, null);
  assert.equal(first.argumentDigest, replay.argumentDigest);
});

test('MCP invocation observation binding separates state-forward repeats from replay', () => {
  const ledger = ledgerWith();
  const first = allow(ledger, { observationDigest: '1'.repeat(64) });
  const replay = ledger.authorize(request({ observationDigest: '1'.repeat(64) }));
  assert.deepEqual(replay.reasonCodes, ['invocation-replay']);
  assert.equal(replay.invocationId, null);
  const second = allow(ledger, { observationDigest: '2'.repeat(64) });
  assert.notEqual(first.invocationId, second.invocationId);
  assert.deepEqual(ledger.authorize(request({ observationDigest: 'bad' })).reasonCodes, ['invalid-request']);
  const snapshot = ledger.snapshot();
  assert.equal(snapshot.invocations.find(item => item.invocationId === first.invocationId)?.observationDigest, '1'.repeat(64));
  assert.equal(snapshot.invocations.find(item => item.invocationId === second.invocationId)?.observationDigest, '2'.repeat(64));
  assert.equal(verifyMcpInvocationSnapshot(snapshot), true);
});

test('MCP dispatch rejects expiry and identity/lifecycle mismatches without incrementing dispatch count', () => {
  const ledger = ledgerWith();
  const decision = allow(ledger);
  assert.equal(dispatch(ledger, decision.invocationId!, { at: 1_000 }).reasonCode, 'invocation-expired');
  assert.equal(ledger.summary().expired, 1);
  assert.equal(ledger.snapshot().invocations[0]?.toolDispatches, 0);

  const second = allow(ledger, { arguments: { query: 'other' } });
  assert.equal(dispatch(ledger, second.invocationId!, { action: action({ surface: 'host:1' }) }).reasonCode, 'lifecycle-mismatch');
  assert.equal(ledger.snapshot().invocations.find(item => item.invocationId === second.invocationId)?.toolDispatches, 0);
  assert.equal(dispatch(ledger, second.invocationId!, { lifecycleRunIdDigest: '9'.repeat(64) }).reasonCode, 'lifecycle-mismatch');
  assert.equal(dispatch(ledger, second.invocationId!).ok, true);
  assert.equal(dispatch(ledger, second.invocationId!).reasonCode, 'invalid-transition');
});

test('MCP receipts cannot self-verify, go stale, exceed bounds or mismatch lifecycle', () => {
  const selfReport = ledgerWith();
  const first = allow(selfReport);
  dispatch(selfReport, first.invocationId!);
  assert.equal(settle(selfReport, first.invocationId!, { source: 'executor-self-report' })?.reasonCode, 'receipt-not-independent');
  assert.equal(selfReport.summary().unverified, 1);

  const stale = ledgerWith();
  const second = allow(stale);
  dispatch(stale, second.invocationId!);
  assert.equal(settle(stale, second.invocationId!, { observedAt: 0, now: 2_000 })?.reasonCode, 'receipt-stale');

  const oversized = ledgerWith({ maxResponseBytes: 64 });
  const third = allow(oversized);
  dispatch(oversized, third.invocationId!);
  assert.equal(settle(oversized, third.invocationId!, { resultBytes: 65 })?.reasonCode, 'receipt-invalid');

  const mismatch = ledgerWith();
  const fourth = allow(mismatch);
  dispatch(mismatch, fourth.invocationId!);
  assert.equal(settle(mismatch, fourth.invocationId!, { lifecycleRunIdDigest: '9'.repeat(64) })?.reasonCode, 'lifecycle-mismatch');

  const failed = ledgerWith();
  const fifth = allow(failed);
  dispatch(failed, fifth.invocationId!);
  assert.equal(settle(failed, fifth.invocationId!, { status: 'failed' })?.status, 'failed');
  assert.equal(failed.summary().failed, 1);
});

test('MCP abort is pre-dispatch only and capacity/replay fail closed until reset', () => {
  const ledger = ledgerWith({ maxInvocations: 1 });
  const first = allow(ledger);
  assert.deepEqual(ledger.authorize(request({ arguments: { query: 'second' } })).reasonCodes, ['capacity-exceeded']);
  const aborted = ledger.abort({ invocationId: first.invocationId!, at: 200, action: action(), lifecycleRunIdDigest: LIFECYCLE });
  assert.equal(aborted?.reasonCode, 'aborted');
  assert.equal(ledger.summary().aborted, 1);
  assert.deepEqual(ledger.authorize(request({ arguments: { query: 'second' } })).reasonCodes, ['capacity-exceeded']);
  ledger.reset();
  assert.equal(ledger.summary().invocations, 0);
  assert.equal(ledger.summary().tools, 1);
  assert.equal(allow(ledger, { arguments: { query: 'second' } }).status, 'allow');
});

test('MCP denial diagnostics never retain malformed or secret-bearing tool ids', () => {
  const ledger = ledgerWith();
  const secretToolId = 'SECRET/TOOL\nID';
  const decision = ledger.authorize(request({ toolId: secretToolId }));
  assert.deepEqual(decision.reasonCodes, ['invalid-request']);
  const snapshot = ledger.snapshot();
  assert.equal(JSON.stringify(snapshot).includes(secretToolId), false);
  assert.equal(snapshot.diagnostics.some(item => item.toolId === secretToolId), false);
  assert.equal(verifyMcpInvocationSnapshot(snapshot), true);
});

test('MCP snapshots are deterministic and reject tampering even with a recomputed outer digest', () => {
  const ledger = ledgerWith();
  const decision = allow(ledger);
  dispatch(ledger, decision.invocationId!);
  settle(ledger, decision.invocationId!);
  const snapshot = ledger.snapshot();
  assert.equal(verifyMcpInvocationSnapshot(snapshot), true);
  assert.deepEqual(ledger.snapshot(), snapshot);

  const wrongSummary = structuredClone(snapshot);
  wrongSummary.summary.verified = 0;
  assert.equal(verifyMcpInvocationSnapshot(resignSnapshot(wrongSummary)), false);

  const wrongStats = structuredClone(snapshot);
  wrongStats.stats.boundaries += 1;
  assert.equal(verifyMcpInvocationSnapshot(resignSnapshot(wrongStats)), false);
  assert.equal(verifyMcpInvocationSnapshot(resignSnapshotDeep(wrongStats)), false);

  const wrongDiagnostics = structuredClone(snapshot);
  wrongDiagnostics.diagnostics[0]!.code = 'failed';
  assert.equal(verifyMcpInvocationSnapshot(resignSnapshot(wrongDiagnostics)), false);
  assert.equal(verifyMcpInvocationSnapshot(resignSnapshotDeep(wrongDiagnostics)), false);

  const wrongLastReason = structuredClone(snapshot);
  wrongLastReason.summary.lastReasonCode = 'failed';
  assert.equal(verifyMcpInvocationSnapshot(resignSnapshot(wrongLastReason)), false);
  assert.equal(verifyMcpInvocationSnapshot(resignSnapshotDeep(wrongLastReason)), false);

  const wrongPolicy = structuredClone(snapshot);
  wrongPolicy.policy.allowedSurfaces = ['host:1'];
  assert.equal(verifyMcpInvocationSnapshot(resignSnapshot(wrongPolicy)), false);

  const wrongTool = structuredClone(snapshot);
  wrongTool.tools[0]!.maxArgumentBytes += 1;
  assert.equal(verifyMcpInvocationSnapshot(resignSnapshot(wrongTool)), false);

  const wrongInvocation = structuredClone(snapshot);
  wrongInvocation.invocations[0]!.toolDispatches = 0;
  assert.equal(verifyMcpInvocationSnapshot(resignSnapshot(wrongInvocation)), false);

  const wrongObservation = structuredClone(snapshot);
  wrongObservation.invocations[0]!.observationDigest = '9'.repeat(64);
  assert.equal(verifyMcpInvocationSnapshot(resignSnapshot(wrongObservation)), false);

  const wrongReceipt = structuredClone(snapshot);
  wrongReceipt.receipts[0]!.status = 'failed';
  wrongReceipt.receipts[0]!.digest = createHash('sha256').update(canonicalJson({
    ...wrongReceipt.receipts[0], digest: undefined,
  }), 'utf8').digest('hex');
  assert.equal(verifyMcpInvocationSnapshot(resignSnapshot(wrongReceipt)), false);
});
