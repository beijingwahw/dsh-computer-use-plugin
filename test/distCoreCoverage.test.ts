import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import sharp from 'sharp';
import type { McpObserverRequest, McpTransportRequest } from '../src/autonomy/mcpInvocationAdapter.ts';

const require = createRequire(import.meta.url);
const {
  Ring, StreamingPercentiles, ReservoirSketch, Telemetry,
  cusumAlarm, cusumAlarmTwoSided, hurstExponent, fitGpdPwm, fitGpdTail,
} = require('../dist/telemetry.js');
const {
  aggregateTask, bcaBootstrap, buildExperimentManifest, canonicalTaskSpecHash,
  comparePaired, extractTrajectoryFromEvents, idReferenceRatio, judgeAnchor,
  judgeRun, legacyExpectToAnchors, mulberry32, trajectoryScoreFromEvents,
  validateSuiteSchema, wilsonInterval,
} = require('../dist/benchScience.js');
const {
  bitsToHex, dhash, dualSimilarity, hammingDistance, hexToBits, normalizeHash,
  phash, regionDhash, regionDhashForMap, ringHash, similarity, spectralHexToBits,
} = require('../dist/perceptualHash.js');
const {
  applyShapeFittedValues, calibrateKalmanQR, calibrateNcdThreshold,
  calibrateSchmittEvidence, effectiveShapeValue, gpdAdCriticalTable,
  resetShapeFittedValues, shapeDriftReport,
} = require('../dist/calibration.js');
const { LANDMARK_HALF_LIFE_H, overlapCoefficient, tokenize, uiMemory } = require('../dist/uiMemory.js');
const { assessLocalGroundingSufficiency } = require('../dist/autonomy/uiaPerception.js');
const { McpInvocationLedger, verifyMcpInvocationSnapshot } = require('../dist/autonomy/mcpInvocation.js');
const { McpInvocationAdapter } = require('../dist/autonomy/mcpInvocationAdapter.js');
const { McpStdioTransport } = require('../dist/autonomy/mcpStdioTransport.js');
const { McpExecutionGateway, isMcpTaskEvidenceResult } = require('../dist/autonomy/mcpExecution.js');

function gpdSamples(xi: number, sigma: number, n: number): number[] {
  return Array.from({ length: n }, (_, i) => {
    const u = (i + 0.5) / n;
    return xi === 0 ? -sigma * Math.log(u) : (sigma / xi) * (Math.pow(1 - u, -xi) - 1);
  });
}

test('dist core coverage: telemetry statistics and published singleton behave deterministically', () => {
  const ring = new Ring(3);
  [1, 2, 3, 4].forEach(value => ring.push(value));
  assert.deepEqual(ring.toArray(), [2, 3, 4]);
  assert.equal(cusumAlarm([1, 1, 1, 1, 1], 0.1).alarmIndex !== null, true);
  assert.equal(cusumAlarmTwoSided([0, 0, 0, 0, 0, 0, 0, 0], 0.5).direction, 'down');
  assert.equal(hurstExponent(Array.from({ length: 64 }, (_, i) => i % 3 === 0 ? 1 : 0)) !== null, true);
  const gpd = gpdSamples(0.4, 10, 400);
  const threshold = [...gpd].sort((a, b) => a - b)[Math.floor(gpd.length * 0.9)]!;
  const excess = gpd.filter(value => value > threshold).map(value => value - threshold);
  assert.equal(fitGpdPwm(excess) !== null, true);
  assert.equal(fitGpdTail(gpd) !== null, true);

  const stats = new Telemetry();
  stats.configure(true);
  for (let i = 0; i < 20; i++) stats.observe('click', i < 15 ? 'SUCCESS' : 'FAILED', 10 + i, i === 0);
  stats.note('ui-memory', true);
  stats.note('ui-memory', false);
  assert.equal(stats.snapshot().global.calls, 20);
  assert.match(stats.render(), /click/);
  assert.ok(stats.insights().length >= 0);
  assert.equal(stats.rawCounts()[0]?.successes, 15);
  assert.ok(stats.regimeShifts().length >= 0);
  assert.ok(stats.hurst() !== null);
  assert.ok(stats.suggestModality(3, Telemetry.seededUniform(7)) !== null);
  const dump = stats.dump();
  stats.reset();
  stats.restore(dump);
  assert.equal(stats.snapshot().global.calls, 20);
  stats.reset();
  for (const ms of gpd) stats.observe('tail', 'SUCCESS', ms);
  assert.ok(stats.tailReport() !== null);
  assert.equal(Telemetry.firstOrderStochasticDominance([1, 2, 3], [2, 3, 4]), 'A');
  assert.equal(Telemetry.secondOrderStochasticDominance([10, 50], [20, 30]), 'B');
  assert.equal(Telemetry.permutationTest2Prop(3, 5, 1, 5, 20_000, 100, Telemetry.seededUniform(9))?.mode, 'exact');
  assert.equal(Number.isFinite(Telemetry.andersonDarlingGpd([1, 2, 3, 4, 5], 0.2, 1)), true);

  const reservoir = new ReservoirSketch(4, Telemetry.seededUniform(3));
  for (let i = 0; i < 20; i++) reservoir.observe(i);
  assert.equal(reservoir.samples, 20);
  assert.equal(reservoir.sketchSize, 4);
  assert.equal(typeof reservoir.quantile(0.5), 'number');
  const streaming = new StreamingPercentiles(4, Telemetry.seededUniform(4));
  assert.equal(streaming.readout, null);
  for (let i = 0; i < 10; i++) streaming.observe(i);
  assert.equal(streaming.readout?.samples, 10);
});

test('dist core coverage: benchmark science functions produce auditable deterministic results', () => {
  const randomA = mulberry32(42);
  const randomB = mulberry32(42);
  assert.deepEqual(Array.from({ length: 8 }, () => randomA()), Array.from({ length: 8 }, () => randomB()));
  assert.equal(wilsonInterval(3, 5).rate, 0.6);
  assert.equal(bcaBootstrap([1, 2, 3, 4], undefined, { nBoot: 50, seed: 1 }).nBoot, 50);
  assert.equal(comparePaired([1, 2, 3], [0, 1, 2], { nBoot: 50, seed: 2 }).meanDiff, 1);
  const task = { id: 't1', category: 'desktop', prompt: 'save the report' };
  const hash = canonicalTaskSpecHash(task);
  assert.match(hash, /^[0-9a-f]{64}$/);
  const manifest = buildExperimentManifest([task], {
    provider: 'p', model: 'm', policy: 'cua', commit: 'a'.repeat(40), seed: 's1',
  });
  assert.equal(manifest.tasks[0]?.specSha256, hash);
  assert.deepEqual(legacyExpectToAnchors(['saved']), [{ type: 'regex', pattern: 'saved' }]);
  const context = { hay: 'saved', toolCalls: ['click_mouse'], resultTexts: ['saved'], turnErrors: 0 };
  assert.equal(judgeAnchor({ type: 'regex', pattern: 'saved' }, context), true);
  assert.equal(judgeAnchor({ type: 'tool_call', name: 'click_mouse' }, context), true);
  assert.equal(judgeAnchor({ type: 'result_contains', tool: 'click_mouse', pattern: 'saved' }, context), true);
  assert.equal(judgeAnchor({ type: 'no_turn_error' }, context), true);
  assert.equal(judgeAnchor({ type: 'tool_absent', name: 'type_text' }, context), true);
  assert.equal(judgeRun({ id: 't', anchors: [{ type: 'regex', pattern: 'saved' }] }, context).pass, true);
  assert.equal(aggregateTask([{ pass: true, score: 1 }, { pass: false, score: 0 }]).rounds, 2);
  const events = [
    { ev: 'call', name: 'click_mouse' },
    { ev: 'result', name: 'click_mouse', text: '{"effect_detected":true}' },
  ];
  assert.equal(extractTrajectoryFromEvents(events).length, 1);
  assert.ok(trajectoryScoreFromEvents(events));
  assert.equal(idReferenceRatio([{ tool: 'click_element' }, { tool: 'click_mouse' }]).ratio, 0.5);
  assert.equal(validateSuiteSchema([{ id: 't', prompt: 'long enough prompt', expect: ['saved'] }]).ok, true);
  assert.equal(validateSuiteSchema([]).ok, false);
});

test('dist core coverage: perceptual hashes and calibration atoms work on real image buffers', async () => {
  const bits = hexToBits('0f0f0f0f0f0f0f0f')!;
  assert.equal(bitsToHex(bits), '0f0f0f0f0f0f0f0f');
  assert.equal(spectralHexToBits('0f0f0f0f0f0f0f0f').length, 64);
  assert.equal(normalizeHash('bad'), '0'.repeat(64));
  assert.equal(hammingDistance('00', '01'), 1);
  assert.equal(similarity('00', '01'), 0.5);
  const svg = '<svg width="64" height="64" xmlns="http://www.w3.org/2000/svg"><rect width="64" height="64" fill="#142850"/><circle cx="32" cy="32" r="18" fill="#dcdcdc"/></svg>';
  const image = await sharp(Buffer.from(svg)).png().toBuffer();
  const rotated = await (sharp(image) as any).rotate(90).png().toBuffer();
  assert.equal((await dhash(image)).length, 64);
  assert.equal((await phash(image)).length, 64);
  assert.equal((await ringHash(image)).length, 64);
  assert.equal(await ringHash(image), await ringHash(rotated));
  assert.equal((await regionDhash(image, 0.5, 0.5)).length, 64);
  assert.equal((await regionDhashForMap(image, 0.5, 0.5, 0.2, { screen_width: 128, screen_height: 128 })).length, 64);
  assert.equal((await dualSimilarity(image, image)).fused, 1);

  const table = gpdAdCriticalTable({ nSample: 30, nSims: 20, seed: 5 });
  assert.equal(table.nSims, 20);
  assert.ok(table.alpha01 >= table.alpha05);
  assert.ok(calibrateKalmanQR(Array.from({ length: 10 }, (_, i) => ({ predicted: i, observed: i + 0.1 }))) !== null);
  assert.ok(calibrateSchmittEvidence(Array.from({ length: 10 }, (_, i) => ({
    semantic: i < 5, geometric: i < 5, isPopup: i < 5,
  }))) !== null);
  assert.ok(calibrateNcdThreshold(Array.from({ length: 10 }, (_, i) => ({
    similarity: (i % 5) / 4, relevant: i < 5,
  }))) !== null);
  resetShapeFittedValues();
  assert.equal(effectiveShapeValue('wordShape.contentMinWidth'), 0.45);
  assert.deepEqual(applyShapeFittedValues({ 'wordShape.contentMinWidth': 0.5, unknown: 1 }).applied, ['wordShape.contentMinWidth']);
  assert.equal(effectiveShapeValue('wordShape.contentMinWidth'), 0.5);
  assert.equal(shapeDriftReport().length, 1);
  resetShapeFittedValues();
});

test('dist core coverage: UI memory retains, recalls, and restores bounded landmarks', () => {
  assert.equal(LANDMARK_HALF_LIFE_H, 168);
  assert.ok(tokenize('Save 文件').includes('save'));
  assert.equal(overlapCoefficient(['save', 'file'], ['save', 'other']), 0.5);
  uiMemory.reset();
  uiMemory.configure(2);
  const first = uiMemory.remember('Save report', 0.2, 0.3, 'Notepad', 'a'.repeat(16), 'b'.repeat(16), 0.1, 'node', 'win32:1', 0);
  assert.equal(uiMemory.get(first.id)?.description, 'Save report');
  assert.equal(uiMemory.reportOutcome(first.id, false)?.failCount, 1);
  assert.equal(uiMemory.setTip(first.id, 'open File menu first'), true);
  const recalled = uiMemory.recall('Save report', 2, 'a'.repeat(16), 'win32:1');
  assert.equal(recalled[0]?.tips, 'open File menu first');
  const dump = uiMemory.dump();
  uiMemory.reset();
  uiMemory.restore(dump);
  assert.equal(uiMemory.size, 1);
  uiMemory.remember('Other', 0.8, 0.8, undefined, undefined, undefined, undefined, undefined, 'win32:1', 0);
  uiMemory.remember('Third', 0.7, 0.7, undefined, undefined, undefined, undefined, undefined, 'win32:1', 0);
  assert.equal(uiMemory.size, 2);
  uiMemory.reset();
});

test('dist core coverage: MCP invocation stays default-off and enforces bound independent receipts', () => {
  const disabled = new McpInvocationLedger();
  const disabledSnapshot = disabled.snapshot();
  assert.equal(disabledSnapshot.policy.enabled, false);
  assert.equal(disabledSnapshot.secretSafe, true);
  assert.equal(verifyMcpInvocationSnapshot(disabledSnapshot), true);

  const surface = 'host:0';
  const sessionDigest = 'a'.repeat(64);
  const lifecycleRunIdDigest = 'b'.repeat(64);
  const approvalScopeDigest = 'c'.repeat(64);
  const ledger = new McpInvocationLedger({
    version: 1,
    enabled: true,
    allowedToolIds: ['fixture.read'],
    allowedSurfaces: [surface],
    allowedSessionDigests: [sessionDigest],
    allowedRiskTiers: ['benign'],
    allowedLifecycleRunIdDigests: [lifecycleRunIdDigest],
    requireApprovalForSideEffects: true,
    maxArgumentBytes: 4096,
    maxResponseBytes: 4096,
    maxInvocations: 8,
    maxReceiptAgeMs: 1000,
    requireIndependentReceipt: true,
  }, { now: () => 200 });
  assert.equal(ledger.registerTool({
    id: 'fixture.read',
    serverId: 'fixture',
    supportedActionKinds: ['mcp.invoke'],
    riskTier: 'benign',
    sideEffect: true,
    verifiable: true,
    allowedSurfaces: [surface],
    approvalScopeDigest,
    allowSensitiveArguments: false,
    maxArgumentBytes: 4096,
    provenance: ['test:fixture'],
  }).ok, true);
  const action = {
    kind: 'mcp.invoke', targetDigest: '1'.repeat(64), payloadDigest: '2'.repeat(64),
    surface, sessionDigest,
  };
  const request = {
    toolId: 'fixture.read',
    action,
    arguments: { query: 'SECRET-QUERY' },
    lifecycleRunIdDigest,
    observationDigest: '9'.repeat(64),
    evidenceRefs: ['ev:1'],
    requestedAt: 100,
    expiresAt: 1000,
    approval: { tokenDigest: 'd'.repeat(64), scopeDigest: approvalScopeDigest, expiresAt: 2000 },
  };
  assert.equal(ledger.authorize({ ...request, approval: undefined }).reasonCodes[0], 'approval-required');
  const decision = ledger.authorize(request);
  assert.equal(decision.status, 'allow');
  assert.equal(ledger.markDispatched({
    invocationId: decision.invocationId, at: 200, action: { ...action, surface: 'host:1' },
    lifecycleRunIdDigest,
  }).ok, false);
  assert.equal(ledger.markDispatched({
    invocationId: decision.invocationId, at: 200, action, lifecycleRunIdDigest,
  }).ok, true);
  const selfReport = ledger.settle({
    invocationId: decision.invocationId,
    action,
    lifecycleRunIdDigest,
    source: 'executor-self-report',
    status: 'verified',
    resultDigest: 'e'.repeat(64),
    resultBytes: 128,
    revision: 'f'.repeat(64),
    observedAt: 200,
    evidenceRefs: ['ev:2'],
    now: 200,
  });
  assert.equal(selfReport.reasonCode, 'receipt-not-independent');
  const snapshot = ledger.snapshot();
  assert.equal(verifyMcpInvocationSnapshot(snapshot), true);
  assert.equal(snapshot.invocations[0]?.observationDigest, '9'.repeat(64));
  assert.equal(JSON.stringify(snapshot).includes('SECRET-QUERY'), false);
  const tampered = structuredClone(snapshot);
  tampered.summary.invocations = 0;
  assert.equal(verifyMcpInvocationSnapshot(tampered), false);
});

test('dist core coverage: MCP adapter requires injected ports and independent receipts', async () => {
  const surface = 'host:0';
  const sessionDigest = 'a'.repeat(64);
  const lifecycleRunIdDigest = 'b'.repeat(64);
  const policy = {
    version: 1,
    enabled: true,
    allowedToolIds: ['fixture.read'],
    allowedSurfaces: [surface],
    allowedSessionDigests: [sessionDigest],
    allowedRiskTiers: ['benign'],
    allowedLifecycleRunIdDigests: [lifecycleRunIdDigest],
    requireApprovalForSideEffects: true,
    maxArgumentBytes: 4096,
    maxResponseBytes: 4096,
    maxInvocations: 8,
    maxReceiptAgeMs: 1000,
    requireIndependentReceipt: true,
  };
  const tool = {
    id: 'fixture.read',
    serverId: 'fixture',
    supportedActionKinds: ['mcp.invoke'],
    riskTier: 'benign',
    sideEffect: false,
    verifiable: true,
    allowedSurfaces: [surface],
    approvalScopeDigest: null,
    allowSensitiveArguments: false,
    maxArgumentBytes: 4096,
    provenance: ['test:fixture'],
  };
  const action = {
    kind: 'mcp.invoke', targetDigest: '1'.repeat(64), payloadDigest: '2'.repeat(64),
    surface, sessionDigest,
  };
  const request = {
    toolId: 'fixture.read',
    action,
    arguments: { query: 'SECRET-QUERY' },
    lifecycleRunIdDigest,
    evidenceRefs: ['ev:1'],
    requestedAt: 100,
    expiresAt: 1000,
  };
  const disabled = new McpInvocationAdapter({ now: () => 200 });
  disabled.registerTool(tool);
  const denied = await disabled.invoke(request);
  assert.equal(denied.decision.status, 'deny');
  assert.equal(denied.dispatched, false);

  let transportCalls = 0;
  let observerCalls = 0;
  const adapter = new McpInvocationAdapter({
    policy,
    now: () => 200,
    transport: {
      invoke: async (input: McpTransportRequest) => {
        transportCalls += 1;
        assert.equal(input.serverId, 'fixture');
        assert.equal(input.arguments.query, 'SECRET-QUERY');
        return {
          status: 'returned', resultDigest: 'e'.repeat(64), resultBytes: 128,
          revision: 'f'.repeat(64), observedAt: 200, evidenceRefs: ['ev:2'], reasonCode: 'returned',
        };
      },
    },
    observer: {
      observe: async (input: McpObserverRequest) => {
        observerCalls += 1;
        return {
          invocationId: input.invocationId,
          action: input.action,
          lifecycleRunIdDigest: input.lifecycleRunIdDigest,
          source: 'independent-observer',
          status: 'verified',
          resultDigest: 'e'.repeat(64),
          resultBytes: 128,
          revision: 'f'.repeat(64),
          observedAt: 200,
          evidenceRefs: ['ev:3'],
        };
      },
    },
  });
  adapter.registerTool(tool);
  const verified = await adapter.invoke(request);
  assert.equal(verified.dispatched, true);
  assert.equal(verified.receipt?.status, 'verified');
  assert.equal(transportCalls, 1);
  assert.equal(observerCalls, 1);
  assert.equal(JSON.stringify(verified).includes('SECRET-QUERY'), false);

  const selfReport = new McpInvocationAdapter({
    policy,
    now: () => 200,
    transport: { invoke: async () => ({
      status: 'returned', resultDigest: 'e'.repeat(64), resultBytes: 128,
      revision: 'f'.repeat(64), observedAt: 200, evidenceRefs: ['ev:2'], reasonCode: 'returned',
    }) },
    observer: { observe: async (input: McpObserverRequest) => ({
      invocationId: input.invocationId,
      action: input.action,
      lifecycleRunIdDigest: input.lifecycleRunIdDigest,
      source: 'executor-self-report',
      status: 'verified',
      resultDigest: 'e'.repeat(64),
      resultBytes: 128,
      revision: 'f'.repeat(64),
      observedAt: 200,
      evidenceRefs: ['ev:3'],
    }) },
  });
  selfReport.registerTool(tool);
  const unverified = await selfReport.invoke(request);
  assert.equal(unverified.receipt?.status, 'unverified');
  assert.equal(unverified.receipt?.reasonCode, 'receipt-not-independent');
});

test('dist core coverage: MCP execution gateway is default-off, bound and fail-closed', async () => {
  const surface = 'host:0';
  const sessionDigest = 'a'.repeat(64);
  const lifecycleRunIdDigest = 'b'.repeat(64);
  const policy = {
    version: 1,
    enabled: true,
    allowedToolIds: ['fixture.increment'],
    allowedSurfaces: [surface],
    allowedSessionDigests: [sessionDigest],
    allowedRiskTiers: ['benign'],
    allowedLifecycleRunIdDigests: [lifecycleRunIdDigest],
    requireApprovalForSideEffects: true,
    maxArgumentBytes: 4096,
    maxResponseBytes: 4096,
    maxInvocations: 8,
    maxReceiptAgeMs: 1000,
    requireIndependentReceipt: true,
  };
  const tool = {
    id: 'fixture.increment', serverId: 'fixture', supportedActionKinds: ['mcp.invoke'],
    riskTier: 'benign', sideEffect: false, verifiable: true, allowedSurfaces: [surface],
    approvalScopeDigest: null, allowSensitiveArguments: false, maxArgumentBytes: 4096,
    provenance: ['test:mcp-execution'],
  };
  const request = {
    serverId: 'fixture', toolId: 'fixture.increment', arguments: { value: 1, note: 'SECRET-GATEWAY' },
    surface, sessionDigest, lifecycleRunIdDigest, evidenceRefs: [], requestedAt: 100, expiresAt: 1000,
  };
  const disabledAdapter = new McpInvocationAdapter({ now: () => 200 });
  disabledAdapter.registerTool(tool);
  const disabled = new McpExecutionGateway({ adapter: disabledAdapter, now: () => 200 });
  assert.equal(disabled.describe().available, false);
  assert.equal((await disabled.invoke(request)).status, 'denied');

  const order: string[] = [];
  let transportCalls = 0;
  const adapter = new McpInvocationAdapter({
    policy,
    now: () => 200,
    transport: {
      invoke: async (input: McpTransportRequest) => {
        transportCalls += 1;
        order.push('transport');
        assert.equal(input.serverId, 'fixture');
        assert.equal(input.arguments.note, 'SECRET-GATEWAY');
        return {
          status: 'returned', resultDigest: 'e'.repeat(64), resultBytes: 128,
          revision: 'f'.repeat(64), observedAt: 200, evidenceRefs: ['ev:2'], reasonCode: 'returned',
        };
      },
    },
    observer: {
      observe: async (input: McpObserverRequest) => {
        order.push('observer');
        return {
          invocationId: input.invocationId, action: input.action,
          lifecycleRunIdDigest: input.lifecycleRunIdDigest, source: 'independent-observer',
          status: 'verified', resultDigest: 'e'.repeat(64), resultBytes: 128,
          revision: 'f'.repeat(64), observedAt: 200, evidenceRefs: ['ev:3'],
        };
      },
    },
  });
  adapter.registerTool(tool);
  const gateway = new McpExecutionGateway({ adapter, now: () => 200 });
  assert.equal(gateway.describe().available, true);
  assert.deepEqual(gateway.describe().supportedKinds, ['mcp_invoke']);
  assert.equal(gateway.resolve({ serverId: 'other', toolId: 'fixture.increment' }), null);
  assert.equal(isMcpTaskEvidenceResult({ criteriaEvidence: [{ index: 0, status: 'met' }], evidenceRefs: ['ev:9'] }), true);
  assert.equal(isMcpTaskEvidenceResult({ criteriaEvidence: [{ index: 0, status: 'met' }], rawResult: 'SECRET' }), false);
  const verified = await gateway.invoke(request, { onDispatch: () => { order.push('boundary'); } });
  assert.deepEqual(order, ['boundary', 'transport', 'observer']);
  assert.equal(verified.status, 'verified');
  assert.equal(verified.dispatched, true);
  assert.equal(verified.successDeclared, false);
  assert.equal(transportCalls, 1);
  assert.equal(JSON.stringify(verified).includes('SECRET-GATEWAY'), false);
  assert.equal(JSON.stringify(gateway.snapshot()).includes('SECRET-GATEWAY'), false);

  const boundaryFailure = await gateway.invoke({ ...request, arguments: { value: 2 } }, {
    onDispatch: () => { throw new Error('SECRET-BOUNDARY'); },
  });
  assert.equal(boundaryFailure.status, 'error');
  assert.equal(boundaryFailure.dispatched, false);
  assert.equal(transportCalls, 1);
  assert.equal(JSON.stringify(boundaryFailure).includes('SECRET-BOUNDARY'), false);
});

test('dist core coverage: MCP stdio transport stays default-off and rejects unallowlisted launches', () => {
  const launch = { command: 'fixture-server', args: ['--stdio'] };
  const disabled = new McpStdioTransport({
    serverId: 'fixture',
    launch,
    allowedLaunches: [launch],
  });
  assert.equal(disabled.snapshot().state, 'disabled');
  assert.equal(disabled.snapshot().secretSafe, true);
  assert.throws(() => new McpStdioTransport({
    serverId: 'fixture',
    launch: { command: 'cmd.exe', args: ['/c', 'echo unsafe'] },
    allowedLaunches: [{ command: 'cmd.exe', args: ['/c', 'echo unsafe'] }],
  }), /invalid MCP stdio transport options/);
});

test('dist core coverage: local grounding sufficiency fails closed on incomplete UIA', () => {
  const element = {
    label: 'REPORT NAME', role: 'input', confidence: 0.98, source: 'uia',
    bbox: { x0: 10, y0: 10, x1: 100, y1: 50 },
  };
  const sufficient = assessLocalGroundingSufficiency({
    candidateLabels: ['REPORT NAME'], localElements: [element], width: 400, height: 240,
  });
  assert.equal(sufficient.sufficient, true);
  assert.deepEqual(sufficient.reasonCodes, ['sufficient']);
  const missing = assessLocalGroundingSufficiency({
    candidateLabels: ['REPORT NAME', 'APPLY REPORT'], localElements: [element], width: 400, height: 240,
  });
  assert.equal(missing.sufficient, false);
  assert.ok(missing.reasonCodes.includes('missing-candidate'));
});
