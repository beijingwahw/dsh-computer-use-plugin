import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  ModelDrivenHybridPolicy,
  buildHybridPolicyPrompt,
  hybridPolicyCatalogDigest,
  hybridPolicyPromptDigest,
  parseHybridPolicyOutput,
  projectHybridPolicyCatalog,
  validateHybridPolicyArguments,
  validateHybridPolicyCatalog,
  validateHybridPolicyChoice,
  type HybridPolicyChoice,
  type HybridPolicyClient,
  type HybridPolicyClientReply,
  type HybridPolicyClientRequest,
} from '../src/autonomy/hybridPolicy.ts';
import { GoalStateMachine } from '../src/autonomy/goalState.ts';
import { composeSnapshot } from '../src/autonomy/worldSnapshot.ts';
import type { PolicyContext } from '../src/autonomy/policyEngine.ts';

const SURFACE = 'host:0';
const TARGET = {
  bbox: { x0: 10, y0: 20, x1: 110, y1: 60 },
  center: { x: 60, y: 40 },
  label: '+1',
};

function context(goalText = 'Increase the counter to 3'): PolicyContext {
  const spec = { goal: goalText, successCriteria: ['COUNT 3'], maxSteps: 12 };
  const goal = new GoalStateMachine(spec, () => 1_000);
  const snapshot = composeSnapshot({
    width: 512,
    height: 384,
    dhash: 'a'.repeat(16),
    now: 1_000,
    ocrText: 'COUNT 0',
    vlmElements: [{
      id: 'e1', label: '+1', role: 'button', bbox: TARGET.bbox,
      center: TARGET.center, confidence: 0.95, source: 'vlm',
    }],
  });
  return { snapshot, spec, goal: goal.progress, history: [], budgetRemaining: { steps: 12, ms: 30_000 } };
}

function clickChoice(overrides: Partial<HybridPolicyChoice> = {}): HybridPolicyChoice {
  return {
    id: 'gui:click:plus-one',
    kind: 'click',
    label: 'Click the +1 button',
    target: TARGET,
    riskTier: 'benign',
    sideEffect: true,
    verifiable: true,
    cost: 0.7,
    reliability: 0.55,
    verification: 'Independent final-state count must match.',
    ...overrides,
  };
}

function mcpChoice(overrides: Partial<HybridPolicyChoice> = {}): HybridPolicyChoice {
  return {
    id: 'mcp:fixture.increment_by',
    kind: 'mcp_invoke',
    label: 'Increment the shared counter by a bounded amount',
    argumentSchema: {
      type: 'object',
      required: ['amount'],
      properties: { amount: { type: 'number', minimum: 1, maximum: 5 } },
      additionalProperties: false,
    },
    riskTier: 'sensitive',
    sideEffect: true,
    verifiable: true,
    mcp: {
      serverId: 'fixture',
      toolId: 'fixture.increment_by',
      digest: '1'.repeat(64),
      allowedSurfaces: [SURFACE],
      approvalScopeDigest: null,
    },
    cost: 0.2,
    reliability: 0.9,
    verification: 'Independent observer must verify count and revision.',
    ...overrides,
  };
}

function cliChoice(overrides: Partial<HybridPolicyChoice> = {}): HybridPolicyChoice {
  return {
    id: 'cli:fixture.increment_by',
    kind: 'cli_invoke',
    label: 'Increment the shared counter through the host CLI tool',
    argumentSchema: {
      type: 'object',
      required: ['amount'],
      properties: { amount: { type: 'number', minimum: 1, maximum: 5 } },
      additionalProperties: false,
    },
    riskTier: 'sensitive',
    sideEffect: true,
    verifiable: true,
    cli: {
      toolId: 'fixture.increment_by',
      digest: '1'.repeat(64),
      allowedSurfaces: [SURFACE],
      approvalScopeDigest: null,
    },
    cost: 0.15,
    reliability: 0.9,
    verification: 'Independent observer must verify count and revision.',
    ...overrides,
  };
}

function output(choiceId: string, args: Record<string, unknown> = {}, confidence = 0.9) {
  return {
    choiceId,
    arguments: args,
    rationale: 'Use the host-provided choice that matches the task.',
    expectedEffect: 'The independent counter reaches the requested value.',
    confidence,
  };
}

function reply(value: unknown, overrides: Partial<HybridPolicyClientReply> = {}): HybridPolicyClientReply {
  const raw = JSON.stringify(value);
  return {
    ok: true,
    value,
    usage: { promptTokens: 100, completionTokens: 20 },
    latencyMs: 12,
    model: 'fake-model',
    providerId: 'fake',
    replySha256: createHash('sha256').update(raw, 'utf8').digest('hex'),
    replyBytes: Buffer.byteLength(raw, 'utf8'),
    ...overrides,
  };
}

function fakeClient(value: unknown, requests: HybridPolicyClientRequest[] = []): HybridPolicyClient {
  return {
    async decide(request) {
      requests.push(request);
      return reply(value);
    },
  };
}

test('hybrid policy catalog validation is closed, bounded and host-authored', () => {
  const hotkey: HybridPolicyChoice = {
    id: 'gui:hotkey:save', kind: 'hotkey', label: 'Save', fixedPayload: { keys: ['ctrl', 's'] },
    riskTier: 'benign', sideEffect: true, verifiable: true,
  };
  assert.equal(validateHybridPolicyCatalog([clickChoice(), mcpChoice(), hotkey]), true);
  assert.equal(validateHybridPolicyChoice(clickChoice({ id: 'bad id' })), false);
  assert.equal(validateHybridPolicyChoice(clickChoice({ target: undefined })), false);
  assert.equal(validateHybridPolicyChoice(mcpChoice({ mcp: undefined })), false);
  assert.equal(validateHybridPolicyChoice(hotkey), true);
  assert.equal(validateHybridPolicyChoice({ ...hotkey, fixedPayload: undefined }), false);
  assert.equal(validateHybridPolicyCatalog([clickChoice(), clickChoice()]), false);
  assert.equal(validateHybridPolicyChoice({ ...clickChoice(), surprise: true } as HybridPolicyChoice), false);
});

test('hybrid policy catalog projection hides host targets and fixed payloads while preserving style metadata', () => {
  const hotkey: HybridPolicyChoice = {
    id: 'gui:hotkey:save', kind: 'hotkey', label: 'Save shortcut', fixedPayload: { keys: ['ctrl', 's'] },
    riskTier: 'benign', sideEffect: true, verifiable: true,
  };
  const choices = [clickChoice(), mcpChoice(), hotkey];
  const neutral = projectHybridPolicyCatalog(choices, 'neutral') as any[];
  const costAware = projectHybridPolicyCatalog(choices, 'cost-aware') as any[];
  const verificationAware = projectHybridPolicyCatalog(choices, 'verification-aware') as any[];
  assert.equal(neutral.length, 3);
  assert.equal(neutral.every(item => !Object.hasOwn(item, 'target') && !Object.hasOwn(item, 'fixedPayload')), true);
  assert.equal(neutral[1].mcp.serverId, 'fixture');
  assert.equal(neutral[1].mcp.toolId, 'fixture.increment_by');
  assert.equal(Object.hasOwn(neutral[1], 'cost'), false);
  assert.equal(costAware[1].cost, 0.2);
  assert.equal(costAware[1].reliability, 0.9);
  assert.equal(verificationAware[1].verification.includes('Independent observer'), true);
  assert.equal(hybridPolicyCatalogDigest(choices), hybridPolicyCatalogDigest([...choices]));
  assert.notEqual(hybridPolicyCatalogDigest(choices), hybridPolicyCatalogDigest([...choices].reverse()));
});

test('hybrid policy prompt is deterministic, structured and excludes raw host payload values', () => {
  const choices = [clickChoice(), mcpChoice()];
  const prompt = buildHybridPolicyPrompt(context(), choices);
  const parsed = JSON.parse(prompt);
  assert.equal(parsed.goal, 'Increase the counter to 3');
  assert.deepEqual(parsed.successCriteria, ['COUNT 3']);
  assert.equal(parsed.world.elements.length, 1);
  assert.equal(parsed.world.elements[0].label, '+1');
  assert.equal(parsed.catalog.length, 2);
  assert.equal(prompt.includes('fixedPayload'), false);
  assert.equal(prompt.includes('approvalToken'), false);
  assert.equal(hybridPolicyPromptDigest(context(), choices), hybridPolicyPromptDigest(context(), choices));
  assert.notEqual(hybridPolicyPromptDigest(context(), choices), hybridPolicyPromptDigest(context(), [clickChoice()]));
});

test('hybrid policy prompt retains nested MCP numeric arguments and requires delta computation', () => {
  const ctx = context();
  ctx.history = [{
    action: {
      kind: 'mcp_invoke',
      payload: { serverId: 'fixture', toolId: 'fixture.increment_by', arguments: { amount: 2 } },
      rationale: 'increment', expectedEffect: 'count increases', utility: 0.9, riskTier: 'sensitive',
    },
    outcome: 'progress',
  } as any];
  const parsed = JSON.parse(buildHybridPolicyPrompt(ctx, [mcpChoice()]));
  assert.equal(parsed.version, 'hybrid-v2');
  assert.deepEqual(parsed.history[0].numericArguments, { amount: 2 });
  assert.match(parsed.instruction, /compute the amount from the current observed world text and the goal/);
  assert.match(parsed.instruction, /never default to the minimum/);
  const v3 = JSON.parse(buildHybridPolicyPrompt(ctx, [mcpChoice()], 'neutral', 'hybrid-v3'));
  assert.equal(v3.version, 'hybrid-v3');
  assert.match(v3.instruction, /already satisfies a prerequisite or reset\/zero state/);
  assert.match(v3.instruction, /Never repeat an action whose expected effect is already present/);
  assert.match(v3.instruction, /use one call for the entire remaining delta/);
  assert.match(v3.instruction, /GUI click choices never accept arguments/);
  assert.notEqual(v3.instruction, parsed.instruction);
});

test('ModelDrivenHybridPolicy maps a valid MCP choice without trusting model risk or authority fields', async () => {
  const requests: HybridPolicyClientRequest[] = [];
  const policy = new ModelDrivenHybridPolicy({
    client: fakeClient(output(mcpChoice().id, { amount: 3 }), requests),
    catalog: [clickChoice(), mcpChoice()],
    model: 'test-model',
    temperature: 0.25,
    maxTokens: 512,
  });
  const decision = await policy.decide(context());
  assert.equal(decision.degraded, false);
  assert.equal(decision.action.kind, 'mcp_invoke');
  assert.deepEqual(decision.action.payload, {
    serverId: 'fixture', toolId: 'fixture.increment_by', arguments: { amount: 3 },
  });
  assert.equal(decision.action.riskTier, 'sensitive');
  assert.equal(decision.action.utility, 0.9);
  assert.equal(requests.length, 1);
  assert.equal(requests[0]?.model, 'test-model');
  assert.equal(requests[0]?.temperature, 0.25);
  assert.equal(JSON.parse(requests[0]!.prompt).catalog.length, 2);
  assert.match(decision.note ?? '', /^model-hybrid-policy:hybrid-v2:[0-9a-f]{64}:mcp:fixture\.increment_by:[0-9a-f]{64}$/);
});

test('ModelDrivenHybridPolicy maps CLI choices without exposing launch details or authority', async () => {
  const requests: HybridPolicyClientRequest[] = [];
  const choice = cliChoice();
  const policy = new ModelDrivenHybridPolicy({
    client: fakeClient(output(choice.id, { amount: 4 }), requests),
    catalog: [clickChoice(), choice],
    model: 'test-model',
  });
  const decision = await policy.decide(context());
  assert.equal(decision.degraded, false);
  assert.equal(decision.action.kind, 'cli_invoke');
  assert.deepEqual(decision.action.payload, { toolId: 'fixture.increment_by', arguments: { amount: 4 } });
  assert.equal(decision.action.riskTier, 'sensitive');
  const prompt = requests[0]?.prompt ?? '';
  assert.equal(prompt.includes('fixture.increment_by'), true);
  assert.equal(prompt.includes('executable'), false);
  assert.equal(prompt.includes('fixedArgs'), false);
  assert.equal(prompt.includes('cwd'), false);
  assert.equal(validateHybridPolicyChoice(cliChoice({ cli: undefined })), false);
  assert.equal(validateHybridPolicyChoice(cliChoice({ mcp: { serverId: 'fixture', toolId: 'fixture.increment_by' } })), false);
});

test('ModelDrivenHybridPolicy maps GUI choices from host targets and fixed payloads', async () => {
  const typeChoice: HybridPolicyChoice = {
    ...clickChoice({ id: 'gui:type:name', label: 'Type the name' }),
    kind: 'type',
    argumentSchema: {
      type: 'object', required: ['text'], properties: { text: { type: 'string', maxLength: 64 } }, additionalProperties: false,
    },
  };
  const scrollChoice: HybridPolicyChoice = {
    id: 'gui:scroll:down', kind: 'scroll', label: 'Scroll down',
    argumentSchema: {
      type: 'object', required: ['direction', 'amount'],
      properties: { direction: { type: 'string', enum: ['down'] }, amount: { type: 'number', minimum: 1, maximum: 10 } },
      additionalProperties: false,
    },
    riskTier: 'benign', sideEffect: false, verifiable: true,
  };
  const hotkeyChoice: HybridPolicyChoice = {
    id: 'gui:hotkey:save', kind: 'hotkey', label: 'Save', fixedPayload: { keys: ['ctrl', 's'] },
    riskTier: 'benign', sideEffect: true, verifiable: true,
  };
  const cases: Array<[HybridPolicyChoice, Record<string, unknown>, any]> = [
    [clickChoice(), {}, { kind: 'click', target: TARGET }],
    [typeChoice, { text: 'ALPHA' }, { kind: 'type', target: TARGET, payload: { text: 'ALPHA' } }],
    [scrollChoice, { direction: 'down', amount: 3 }, { kind: 'scroll', payload: { direction: 'down', amount: 3 } }],
    [hotkeyChoice, {}, { kind: 'hotkey', payload: { keys: ['ctrl', 's'] } }],
  ];
  for (const [choice, args, expected] of cases) {
    const policy = new ModelDrivenHybridPolicy({ client: fakeClient(output(choice.id, args)), catalog: [choice] });
    const decision = await policy.decide(context());
    assert.equal(decision.action.kind, expected.kind);
    if (expected.target) assert.deepEqual(decision.action.target, expected.target);
    if (expected.payload) assert.deepEqual(decision.action.payload, expected.payload);
  }
});

test('hybrid policy rejects model-authored coordinates, authority fields and unsafe arguments', async () => {
  const unsafe = { ...output(clickChoice().id), target: TARGET, riskTier: 'destructive', approval: { tokenDigest: 'x' } };
  const policy = new ModelDrivenHybridPolicy({ client: fakeClient(unsafe), catalog: [clickChoice()] });
  const decision = await policy.decide(context());
  assert.equal(decision.action.kind, 'escalate');
  assert.equal(decision.degraded, true);
  assert.match(decision.note ?? '', /unsafe-output/);

  const invalidOutputs: Array<[unknown, string]> = [
    [output('mcp:unknown'), 'unknown-choice'],
    [output(mcpChoice().id, { amount: 99 }), 'invalid-arguments'],
    [output(mcpChoice().id, { amount: 3, token: 'SECRET' }), 'invalid-arguments'],
    [output(mcpChoice().id, {}), 'invalid-arguments'],
    [output(mcpChoice().id, { amount: 3 }, 0.1), 'low-confidence'],
  ];
  for (const [value, code] of invalidOutputs) {
    const candidate = new ModelDrivenHybridPolicy({ client: fakeClient(value), catalog: [mcpChoice()] });
    const result = await candidate.decide(context());
    assert.equal(result.action.kind, 'escalate');
    assert.match(result.note ?? '', new RegExp(code));
  }
  const strictConfidence = new ModelDrivenHybridPolicy({
    client: fakeClient(output(mcpChoice().id, { amount: 3 }, 0.7)),
    catalog: [mcpChoice()],
    minConfidence: 0.8,
  });
  const strictDecision = await strictConfidence.decide(context());
  assert.equal(strictDecision.action.kind, 'escalate');
  assert.match(strictDecision.note ?? '', /low-confidence/);
});

test('hybrid policy fails closed on absent, empty, throwing, malformed, error and timeout clients/catalogs', async () => {
  const absentClient = await new ModelDrivenHybridPolicy({ catalog: [clickChoice()] }).decide(context());
  assert.match(absentClient.note ?? '', /client-unavailable/);
  const absentCatalog = await new ModelDrivenHybridPolicy({ client: fakeClient(output(clickChoice().id)) }).decide(context());
  assert.match(absentCatalog.note ?? '', /catalog-unavailable/);
  const emptyCatalog = await new ModelDrivenHybridPolicy({ client: fakeClient(output(clickChoice().id)), catalog: [] }).decide(context());
  assert.match(emptyCatalog.note ?? '', /empty-catalog/);
  const throwingCatalog = await new ModelDrivenHybridPolicy({
    client: fakeClient(output(clickChoice().id)),
    catalog: { list: async () => { throw new Error('catalog secret'); } },
  }).decide(context());
  assert.match(throwingCatalog.note ?? '', /catalog-unavailable/);
  assert.equal(JSON.stringify(throwingCatalog).includes('catalog secret'), false);

  const malformed = await new ModelDrivenHybridPolicy({
    client: { decide: async () => ({ ok: true } as unknown as HybridPolicyClientReply) },
    catalog: [clickChoice()],
  }).decide(context());
  assert.match(malformed.note ?? '', /malformed-reply/);
  const clientError = await new ModelDrivenHybridPolicy({
    client: { decide: async () => reply(null, { ok: false, error: 'closed-error' }) },
    catalog: [clickChoice()],
  }).decide(context());
  assert.match(clientError.note ?? '', /client-error/);
  const thrown = await new ModelDrivenHybridPolicy({
    client: { decide: async () => { throw new Error('SECRET-CLIENT'); } },
    catalog: [clickChoice()],
  }).decide(context());
  assert.match(thrown.note ?? '', /client-error/);
  assert.equal(JSON.stringify(thrown).includes('SECRET-CLIENT'), false);
  const timeout = await new ModelDrivenHybridPolicy({
    client: { decide: async () => new Promise<HybridPolicyClientReply>(() => {}) },
    catalog: [clickChoice()],
    timeoutMs: 5,
  }).decide(context());
  assert.match(timeout.note ?? '', /client-timeout/);
});

test('hybrid policy argument validation enforces closed schemas, bounds, enums and sensitive-key rejection', () => {
  const choice = mcpChoice();
  assert.equal(validateHybridPolicyArguments(choice, { amount: 3 }), true);
  assert.equal(validateHybridPolicyArguments(choice, { amount: 0 }), false);
  assert.equal(validateHybridPolicyArguments(choice, { amount: 6 }), false);
  assert.equal(validateHybridPolicyArguments(choice, { amount: '3' }), false);
  assert.equal(validateHybridPolicyArguments(choice, { amount: 3, extra: true }), false);
  assert.equal(validateHybridPolicyArguments(choice, { amount: 3, token: 'x' }), false);
  assert.equal(validateHybridPolicyArguments(clickChoice(), {}), true);
  assert.equal(validateHybridPolicyArguments(clickChoice(), { x: 1 }), false);
  const parsed = parseHybridPolicyOutput(output(choice.id, { amount: 3 }), [choice]);
  assert.equal(parsed.ok, true);
});
