import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { GlmHybridPolicyClient } from '../src/autonomy/hybridPolicyGlmClient.ts';
import type { GlmChatResult, GlmVisionRequest } from '../src/vlm/glmClient.ts';

const request = {
  model: 'test-model',
  system: 'system prompt',
  prompt: '{"catalog":[]}',
  temperature: 0.25,
  maxTokens: 512,
  timeoutMs: 1234,
};

function result(overrides: Partial<GlmChatResult> = {}): GlmChatResult {
  return {
    ok: true,
    text: '{"choiceId":"gui:click:plus"}',
    json: { choiceId: 'gui:click:plus' },
    usage: { promptTokens: 100, completionTokens: 20 },
    latencyMs: 12,
    model: 'actual-model',
    providerId: 'fake-provider',
    ...overrides,
  };
}

test('GLM hybrid policy client forwards a bounded JSON request and returns digest-only reply metadata', async () => {
  const calls: GlmVisionRequest[] = [];
  const client = new GlmHybridPolicyClient({
    chat: {
      async chat(input) {
        calls.push(input);
        return result();
      },
    },
  });
  const reply = await client.decide(request);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], {
    images: [],
    system: request.system,
    prompt: request.prompt,
    jsonMode: true,
    temperature: 0.25,
    maxTokens: 512,
    timeoutMs: 1234,
    maxRetries: 0,
  });
  assert.equal(reply.ok, true);
  assert.deepEqual(reply.value, { choiceId: 'gui:click:plus' });
  assert.deepEqual(reply.usage, { promptTokens: 100, completionTokens: 20 });
  assert.equal(reply.latencyMs, 12);
  assert.equal(reply.model, 'actual-model');
  assert.equal(reply.providerId, 'fake-provider');
  assert.equal(reply.replySha256, createHash('sha256').update(calls[0] ? result().text : '', 'utf8').digest('hex'));
  assert.equal(reply.replyBytes, Buffer.byteLength(result().text, 'utf8'));
  assert.equal(Object.hasOwn(reply, 'text'), false);
  assert.equal(Object.hasOwn(reply, 'raw'), false);
});

test('GLM hybrid policy client unwraps only a single answer object from GLM JSON replies', async () => {
  const value = { choiceId: 'gui:click:plus', arguments: {}, rationale: 'choose', expectedEffect: 'count', confidence: 0.9 };
  const client = new GlmHybridPolicyClient({
    chat: { chat: async () => result({ text: JSON.stringify({ answer: value }), json: { answer: value } }) },
  });
  const reply = await client.decide(request);
  assert.equal(reply.ok, true);
  assert.deepEqual(reply.value, value);
  assert.equal(Object.hasOwn(reply.value as object, 'answer'), false);

  const percent = new GlmHybridPolicyClient({
    chat: { chat: async () => result({ text: JSON.stringify({ answer: { ...value, confidence: 90 } }), json: { answer: { ...value, confidence: 90 } } }) },
  });
  assert.deepEqual((await percent.decide(request)).value, { ...value, confidence: 0.9 });
});

test('GLM hybrid policy client maps failures to closed codes without leaking raw error or reply text', async () => {
  const failedText = 'SECRET-RAW-REPLY';
  const client = new GlmHybridPolicyClient({
    chat: { chat: async () => result({ ok: false, text: failedText, json: undefined, error: 'SECRET-RAW-ERROR' }) },
  });
  const reply = await client.decide(request);
  assert.equal(reply.ok, false);
  assert.equal(reply.error, 'glm-chat-failed');
  assert.equal(reply.replySha256, createHash('sha256').update(failedText, 'utf8').digest('hex'));
  assert.equal(reply.replyBytes, Buffer.byteLength(failedText, 'utf8'));
  assert.equal(JSON.stringify(reply).includes('SECRET-RAW'), false);

  const degraded = new GlmHybridPolicyClient({
    chat: { chat: async () => result({ ok: false, text: '', json: undefined, degraded: true }) },
  });
  assert.equal((await degraded.decide(request)).error, 'glm-unconfigured');
});

test('GLM hybrid policy client fails closed on missing JSON and thrown chat errors', async () => {
  const missingJson = new GlmHybridPolicyClient({
    chat: { chat: async () => result({ json: undefined }) },
  });
  const missing = await missingJson.decide(request);
  assert.equal(missing.ok, false);
  assert.equal(missing.error, 'glm-json-missing');

  const thrown = new GlmHybridPolicyClient({
    chat: { chat: async () => { throw new Error('SECRET-THROWN'); } },
  });
  const failure = await thrown.decide(request);
  assert.equal(failure.ok, false);
  assert.equal(failure.error, 'glm-chat-error');
  assert.equal(failure.replyBytes, 0);
  assert.equal(JSON.stringify(failure).includes('SECRET-THROWN'), false);
});

test('GLM hybrid policy client requires an explicit chat port and bounds retries', async () => {
  assert.throws(() => new GlmHybridPolicyClient({} as never), /explicit chat port/);
  const calls: GlmVisionRequest[] = [];
  const client = new GlmHybridPolicyClient({
    maxRetries: 99,
    chat: { chat: async input => { calls.push(input); return result(); } },
  });
  await client.decide(request);
  assert.equal(calls[0]?.maxRetries, 3);
});
