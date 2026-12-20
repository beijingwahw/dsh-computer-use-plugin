import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  ModelDrivenHybridPolicy,
  buildHybridPolicyPrompt,
  hybridPolicyCatalogDigest,
  hybridPolicyPromptDigest,
  parseHybridPolicyOutput,
  projectHybridPolicyCatalog,
  validateHybridPolicyArguments,
  validateHybridPolicyCatalog,
  validateHybridPolicyChoice,
} = require('../dist/autonomy/hybridPolicy.js');
const { GlmHybridPolicyClient } = require('../dist/autonomy/hybridPolicyGlmClient.js');

const target = { bbox: { x0: 1, y0: 2, x1: 30, y1: 40 }, center: { x: 15, y: 20 }, label: '+1' };
const click = {
  id: 'gui:click:plus', kind: 'click', label: 'Increment', target,
  riskTier: 'benign', sideEffect: true, verifiable: true, cost: 0.7, reliability: 0.5,
  verification: 'Independent count must match.',
};
const mcp = {
  id: 'mcp:fixture.increment_by', kind: 'mcp_invoke', label: 'Increment by amount',
  argumentSchema: {
    type: 'object', required: ['amount'],
    properties: { amount: { type: 'number', minimum: 1, maximum: 5 } }, additionalProperties: false,
  },
  riskTier: 'sensitive', sideEffect: true, verifiable: true,
  mcp: { serverId: 'fixture', toolId: 'fixture.increment_by', digest: '1'.repeat(64), allowedSurfaces: ['host:0'], approvalScopeDigest: null },
  cost: 0.2, reliability: 0.9, verification: 'Independent observer required.',
};
const ctx = {
  spec: { goal: 'Count to 3', successCriteria: ['COUNT 3'] },
  goal: { criteriaStatus: [{ criterion: 'COUNT 3', status: 'unverified' }] },
  snapshot: { width: 100, height: 100, dhash: null, textDigest: 'COUNT 0', popups: [], degraded: [], elements: [] },
  history: [],
  budgetRemaining: { steps: 8, ms: 10_000 },
};
const output = (choiceId: string, args: Record<string, unknown> = {}, confidence = 0.9) => ({
  choiceId, arguments: args, rationale: 'Choose the matching host action.',
  expectedEffect: 'Counter reaches the target.', confidence,
});
const reply = (value: unknown) => ({
  ok: true, value, usage: { promptTokens: 10, completionTokens: 2 }, latencyMs: 1,
  model: 'fake', replySha256: 'a'.repeat(64), replyBytes: 10,
});

test('dist hybrid policy: catalog, projection and prompt contracts stay closed and deterministic', () => {
  assert.equal(validateHybridPolicyChoice(click), true);
  assert.equal(validateHybridPolicyChoice(mcp), true);
  assert.equal(validateHybridPolicyChoice({ ...click, target: undefined }), false);
  assert.equal(validateHybridPolicyChoice({ ...mcp, mcp: undefined }), false);
  assert.equal(validateHybridPolicyCatalog([click, mcp]), true);
  assert.equal(validateHybridPolicyCatalog([click, click]), false);
  const projected = projectHybridPolicyCatalog([click, mcp], 'cost-aware');
  assert.equal(projected.length, 2);
  assert.equal(Object.hasOwn(projected[0], 'target'), false);
  assert.equal(projected[1].mcp.toolId, 'fixture.increment_by');
  assert.equal(projected[1].cost, 0.2);
  const prompt = buildHybridPolicyPrompt(ctx, [click, mcp]);
  assert.equal(JSON.parse(prompt).version, 'hybrid-v2');
  assert.equal(JSON.parse(prompt).catalog.length, 2);
  const historyCtx = {
    ...ctx,
    history: [{
      action: { kind: 'mcp_invoke', payload: { serverId: 'fixture', toolId: 'fixture.increment_by', arguments: { amount: 2 } } },
      outcome: 'progress',
    }],
  };
  assert.deepEqual(JSON.parse(buildHybridPolicyPrompt(historyCtx, [mcp])).history[0].numericArguments, { amount: 2 });
  assert.equal(hybridPolicyCatalogDigest([click, mcp]), hybridPolicyCatalogDigest([click, mcp]));
  assert.equal(hybridPolicyPromptDigest(ctx, [click, mcp]), hybridPolicyPromptDigest(ctx, [click, mcp]));
});

test('dist hybrid policy: valid model output maps to host-authored MCP and GUI actions', async () => {
  const mcpPolicy = new ModelDrivenHybridPolicy({ client: { decide: async () => reply(output(mcp.id, { amount: 3 })) }, catalog: [click, mcp] });
  const mcpDecision = await mcpPolicy.decide(ctx);
  assert.equal(mcpDecision.action.kind, 'mcp_invoke');
  assert.deepEqual(mcpDecision.action.payload, { serverId: 'fixture', toolId: 'fixture.increment_by', arguments: { amount: 3 } });
  assert.equal(mcpDecision.action.riskTier, 'sensitive');
  assert.equal(mcpDecision.degraded, false);

  const clickPolicy = new ModelDrivenHybridPolicy({ client: { decide: async () => reply(output(click.id)) }, catalog: [click] });
  const clickDecision = await clickPolicy.decide(ctx);
  assert.equal(clickDecision.action.kind, 'click');
  assert.deepEqual(clickDecision.action.target, target);
});

test('dist hybrid policy: invalid output, arguments and low confidence fail closed', async () => {
  const cases: Array<[unknown, string]> = [
    [{ ...output(click.id), target }, 'unsafe-output'],
    [output('mcp:unknown'), 'unknown-choice'],
    [output(mcp.id, { amount: 9 }), 'invalid-arguments'],
    [output(mcp.id, { amount: 3, token: 'secret' }), 'invalid-arguments'],
    [output(mcp.id, { amount: 3 }, 0.1), 'low-confidence'],
  ];
  for (const [value, code] of cases) {
    const policy = new ModelDrivenHybridPolicy({ client: { decide: async () => reply(value) }, catalog: [click, mcp] });
    const decision = await policy.decide(ctx);
    assert.equal(decision.action.kind, 'escalate');
    assert.equal(decision.degraded, true);
    assert.match(decision.note, new RegExp(code));
  }
  assert.equal(validateHybridPolicyArguments(mcp, { amount: 3 }), true);
  assert.equal(validateHybridPolicyArguments(mcp, { amount: 3, extra: true }), false);
  assert.equal(parseHybridPolicyOutput(output(mcp.id, { amount: 3 }), [mcp]).ok, true);
});

test('dist hybrid policy: absent, throwing, malformed and timed-out clients never dispatch', async () => {
  const absent = await new ModelDrivenHybridPolicy({ catalog: [click] }).decide(ctx);
  assert.match(absent.note, /client-unavailable/);
  const thrown = await new ModelDrivenHybridPolicy({
    client: { decide: async () => { throw new Error('SECRET'); } }, catalog: [click],
  }).decide(ctx);
  assert.match(thrown.note, /client-error/);
  assert.equal(JSON.stringify(thrown).includes('SECRET'), false);
  const malformed = await new ModelDrivenHybridPolicy({
    client: { decide: async () => ({ ok: true }) }, catalog: [click],
  }).decide(ctx);
  assert.match(malformed.note, /malformed-reply/);
  const timeout = await new ModelDrivenHybridPolicy({
    client: { decide: async () => new Promise(() => {}) }, catalog: [click], timeoutMs: 5,
  }).decide(ctx);
  assert.match(timeout.note, /client-timeout/);
});

test('dist hybrid policy: GLM adapter forwards JSON mode without hidden retries and leaks no raw reply', async () => {
  const calls: any[] = [];
  const client = new GlmHybridPolicyClient({
    chat: {
      chat: async (input: any) => {
        calls.push(input);
        return {
          ok: true,
          text: '{"choiceId":"gui:click:plus","arguments":{},"rationale":"choose","expectedEffect":"count","confidence":0.9}',
          json: { choiceId: 'gui:click:plus', arguments: {}, rationale: 'choose', expectedEffect: 'count', confidence: 0.9 },
          usage: { promptTokens: 10, completionTokens: 2 },
          latencyMs: 3,
          model: 'fake',
        };
      },
    },
  });
  const reply = await client.decide({ model: 'fake', system: 's', prompt: 'p', temperature: 0.2, maxTokens: 100, timeoutMs: 1000 });
  assert.equal(reply.ok, true);
  assert.equal(calls[0].jsonMode, true);
  assert.equal(calls[0].maxRetries, 0);
  assert.deepEqual(calls[0].images, []);
  assert.equal(Object.hasOwn(reply, 'text'), false);
  assert.equal(Object.hasOwn(reply, 'raw'), false);
  const failed = new GlmHybridPolicyClient({
    chat: { chat: async () => ({ ok: false, text: 'SECRET-RAW', error: 'SECRET-ERROR', latencyMs: 1, model: 'fake' }) },
  });
  const failure = await failed.decide({ model: 'fake', system: 's', prompt: 'p', temperature: 0, maxTokens: 10, timeoutMs: 10 });
  assert.equal(failure.error, 'glm-chat-failed');
  assert.equal(JSON.stringify(failure).includes('SECRET-RAW'), false);
  assert.equal(JSON.stringify(failure).includes('SECRET-ERROR'), false);
});
