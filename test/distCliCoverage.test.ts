import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import type { CliObserverRequest, CliTransportRequest } from '../src/autonomy/cliInvocationAdapter.ts';

const require = createRequire(import.meta.url);
const { CliInvocationLedger, buildCliArgv, verifyCliInvocationSnapshot } = require('../dist/autonomy/cliInvocation.js');
const { CliInvocationAdapter } = require('../dist/autonomy/cliInvocationAdapter.js');
const { CliStdioTransport } = require('../dist/autonomy/cliStdioTransport.js');
const { CliExecutionGateway, isCliTaskEvidenceResult } = require('../dist/autonomy/cliExecution.js');
const { ModelDrivenHybridPolicy, projectHybridPolicyCatalog, validateHybridPolicyChoice } = require('../dist/autonomy/hybridPolicy.js');

const SURFACE = 'host:0';
const SESSION = 'a'.repeat(64);
const LIFECYCLE = 'b'.repeat(64);
const RESULT = 'e'.repeat(64);
const REVISION = 'f'.repeat(64);
const tool = {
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
  provenance: ['test:dist-cli'],
};
const policy = {
  version: 1,
  enabled: true,
  allowedToolIds: [tool.id],
  allowedSurfaces: [SURFACE],
  allowedSessionDigests: [SESSION],
  allowedRiskTiers: ['benign'],
  allowedLifecycleRunIdDigests: [LIFECYCLE],
  requireApprovalForSideEffects: false,
  maxArgumentBytes: 4096,
  maxResponseBytes: 4096,
  maxInvocations: 8,
  maxReceiptAgeMs: 1000,
  requireIndependentReceipt: true,
};
const action = {
  kind: 'cli.invoke',
  targetDigest: '1'.repeat(64),
  payloadDigest: '2'.repeat(64),
  surface: SURFACE,
  sessionDigest: SESSION,
};
const request = {
  toolId: tool.id,
  action,
  arguments: { amount: 2 },
  lifecycleRunIdDigest: LIFECYCLE,
  evidenceRefs: [],
  requestedAt: 100,
  expiresAt: 1000,
};
const transportResult = {
  status: 'returned',
  reasonCode: 'returned',
  exitCode: 0,
  signal: null,
  stdoutDigest: '3'.repeat(64),
  stdoutBytes: 4,
  stderrDigest: null,
  stderrBytes: 0,
  resultDigest: RESULT,
  resultBytes: 4,
  revision: REVISION,
  observedAt: 200,
  evidenceRefs: [],
};

test('dist CLI core: default-off, host argv, independent receipt and snapshot integrity', () => {
  const disabled = new CliInvocationLedger(undefined, { now: () => 200 });
  assert.equal(disabled.registerTool(tool).ok, true);
  assert.equal(disabled.authorize(request).status, 'deny');
  assert.equal(verifyCliInvocationSnapshot(disabled.snapshot()), true);

  const ledger = new CliInvocationLedger(policy, { now: () => 200 });
  assert.equal(ledger.registerTool(tool).ok, true);
  assert.deepEqual(buildCliArgv(ledger.getTool(tool.id), { amount: 3 }), ['fixture.mjs', '--state', 'state.json', '3']);
  const decision = ledger.authorize(request);
  assert.equal(decision.status, 'allow');
  assert.equal(ledger.markDispatched({ invocationId: decision.invocationId, at: 200, action, lifecycleRunIdDigest: LIFECYCLE }).ok, true);
  const receipt = ledger.settle({
    invocationId: decision.invocationId,
    action,
    lifecycleRunIdDigest: LIFECYCLE,
    source: 'independent-observer',
    status: 'verified',
    resultDigest: RESULT,
    resultBytes: 4,
    revision: REVISION,
    observedAt: 200,
    evidenceRefs: [],
    now: 200,
  });
  assert.equal(receipt?.status, 'verified');
  assert.equal(verifyCliInvocationSnapshot(ledger.snapshot()), true);
  assert.equal(JSON.stringify(ledger.snapshot()).includes('state.json'), false);
});

test('dist CLI adapter and gateway preserve host argv and fail closed without independent evidence', async () => {
  const calls: string[] = [];
  const adapter = new CliInvocationAdapter({
    policy,
    now: () => 200,
    transport: {
      invoke: async (input: CliTransportRequest) => {
        calls.push('transport');
        assert.deepEqual(input.argv, ['fixture.mjs', '--state', 'state.json', '2']);
        return transportResult;
      },
    },
    observer: {
      observe: async (input: CliObserverRequest) => {
        calls.push('observer');
        return {
          invocationId: input.invocationId,
          action: input.action,
          lifecycleRunIdDigest: input.lifecycleRunIdDigest,
          source: 'independent-observer',
          status: 'verified',
          resultDigest: RESULT,
          resultBytes: 4,
          revision: REVISION,
          observedAt: 200,
          evidenceRefs: [],
        };
      },
    },
  });
  assert.equal(adapter.registerTool(tool).ok, true);
  const gateway = new CliExecutionGateway({ adapter, now: () => 200 });
  const outcome = await gateway.invoke({
    toolId: tool.id,
    arguments: { amount: 2 },
    surface: SURFACE,
    sessionDigest: SESSION,
    lifecycleRunIdDigest: LIFECYCLE,
    evidenceRefs: [],
    requestedAt: 100,
    expiresAt: 1000,
  }, { onDispatch: () => { calls.push('boundary'); } });
  assert.deepEqual(calls, ['boundary', 'transport', 'observer']);
  assert.equal(outcome.status, 'verified');
  assert.equal(outcome.successDeclared, false);
  assert.equal(isCliTaskEvidenceResult({ criteriaEvidence: [{ index: 0, status: 'met' }] }), true);

  const selfReported = new CliInvocationAdapter({
    policy,
    now: () => 200,
    transport: { invoke: async () => transportResult },
    observer: {
      observe: async (input: CliObserverRequest) => ({
        invocationId: input.invocationId,
        action: input.action,
        lifecycleRunIdDigest: input.lifecycleRunIdDigest,
        source: 'executor-self-report',
        status: 'verified',
        resultDigest: RESULT,
        resultBytes: 4,
        revision: REVISION,
        observedAt: 200,
        evidenceRefs: [],
      }),
    },
  });
  selfReported.registerTool(tool);
  const unverified = await selfReported.invoke(request);
  assert.equal(unverified.receipt?.status, 'unverified');
  assert.equal(unverified.receipt?.reasonCode, 'receipt-not-independent');
});

test('dist CLI transport is default-off and exposes only digest snapshots', async () => {
  const transport = new CliStdioTransport({ allowedLaunches: [{ executable: 'node', argv: ['fixture.mjs'] }] });
  const result = await transport.invoke({
    invocationId: `cli-${'1'.repeat(64)}`,
    toolId: tool.id,
    executable: 'node',
    argv: ['fixture.mjs'],
    timeoutMs: 10,
    maxStdoutBytes: 100,
    maxStderrBytes: 100,
    signal: new AbortController().signal,
  });
  assert.equal(result.reasonCode, 'rejected-before-dispatch');
  assert.equal(transport.snapshot().state, 'disabled');
  assert.equal(JSON.stringify(transport.snapshot()).includes('fixture.mjs'), false);
});

test('dist hybrid policy maps CLI choices without projecting launch details', async () => {
  const cli = {
    id: 'cli:fixture.increment',
    kind: 'cli_invoke',
    label: 'Increment through the trusted CLI tool',
    argumentSchema: {
      type: 'object', required: ['amount'],
      properties: { amount: { type: 'number', minimum: 1, maximum: 5 } }, additionalProperties: false,
    },
    riskTier: 'sensitive',
    sideEffect: true,
    verifiable: true,
    cli: { toolId: 'fixture.increment', digest: '1'.repeat(64), allowedSurfaces: [SURFACE] },
  };
  assert.equal(validateHybridPolicyChoice(cli), true);
  assert.equal(validateHybridPolicyChoice({ ...cli, cli: undefined }), false);
  const projected = projectHybridPolicyCatalog([cli]) as any[];
  assert.equal(projected[0].cli.toolId, 'fixture.increment');
  assert.equal(JSON.stringify(projected).includes('executable'), false);
  const value = {
    choiceId: cli.id,
    arguments: { amount: 4 },
    rationale: 'Use the trusted CLI choice.',
    expectedEffect: 'Counter reaches the target.',
    confidence: 0.9,
  };
  const model = new ModelDrivenHybridPolicy({
    client: { decide: async () => ({ ok: true, value, latencyMs: 1, model: 'fake', replySha256: 'a'.repeat(64), replyBytes: 10 }) },
    catalog: [cli],
  });
  const decision = await model.decide({
    spec: { goal: 'Count to 4', successCriteria: ['COUNT 4'] },
    goal: { criteriaStatus: [] },
    snapshot: { width: 100, height: 100, dhash: null, textDigest: 'COUNT 0', popups: [], degraded: [], elements: [] },
    history: [],
  } as any);
  assert.equal(decision.action.kind, 'cli_invoke');
  assert.deepEqual(decision.action.payload, { toolId: 'fixture.increment', arguments: { amount: 4 } });
});
