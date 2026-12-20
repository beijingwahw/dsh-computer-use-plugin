// Explicit GLM adapter for the model-driven hybrid policy. The adapter only
// calls an injected chat port; it never reads credentials, stores raw replies,
// opens a network connection itself, or declares task success.
import { textDigest as digestText } from '../contentDigest';
import type { GlmChatResult, GlmVisionRequest } from '../vlm/glmClient';
import type { HybridPolicyClient, HybridPolicyClientReply, HybridPolicyClientRequest } from './hybridPolicy';

export interface GlmHybridChatPort {
  chat(request: GlmVisionRequest): Promise<GlmChatResult>;
}

export interface GlmHybridPolicyClientOptions {
  chat: GlmHybridChatPort;
  /** Default 0: benchmark and policy calls must not hide retries or cost. */
  maxRetries?: number;
}

function safeCount(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

function finiteLatency(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0;
}

function boundedRetries(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.min(3, Math.max(0, Math.floor(value)))
    : 0;
}

function normalizeJsonValue(value: unknown): unknown {
  let normalized = value;
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    const keys = Object.keys(value);
    if (keys.length === 1 && keys[0] === 'answer') {
      const answer = (value as Record<string, unknown>).answer;
      if (answer !== null && typeof answer === 'object' && !Array.isArray(answer)) normalized = answer;
    }
  }
  if (normalized !== null && typeof normalized === 'object' && !Array.isArray(normalized)) {
    const confidence = (normalized as Record<string, unknown>).confidence;
    if (typeof confidence === 'number' && Number.isFinite(confidence) && confidence > 1 && confidence <= 100) {
      return { ...(normalized as Record<string, unknown>), confidence: confidence / 100 };
    }
  }
  return normalized;
}

export class GlmHybridPolicyClient implements HybridPolicyClient {
  private readonly chat: GlmHybridChatPort;
  private readonly maxRetries: number;

  constructor(options: GlmHybridPolicyClientOptions) {
    if (options?.chat === undefined || typeof options.chat.chat !== 'function') {
      throw new TypeError('GlmHybridPolicyClient requires an explicit chat port');
    }
    this.chat = options.chat;
    this.maxRetries = boundedRetries(options.maxRetries);
  }

  async decide(request: HybridPolicyClientRequest): Promise<HybridPolicyClientReply> {
    const emptyDigest = digestText('');
    let result: GlmChatResult;
    try {
      result = await this.chat.chat({
        images: [],
        system: request.system,
        prompt: request.prompt,
        jsonMode: true,
        temperature: request.temperature,
        maxTokens: request.maxTokens,
        timeoutMs: request.timeoutMs,
        maxRetries: this.maxRetries,
      });
    } catch {
      return {
        ok: false,
        latencyMs: 0,
        model: request.model,
        replySha256: emptyDigest,
        replyBytes: 0,
        error: 'glm-chat-error',
      };
    }
    const text = typeof result?.text === 'string' ? result.text : '';
    const replySha256 = digestText(text);
    const replyBytes = Buffer.byteLength(text, 'utf8');
    const model = typeof result?.model === 'string' && result.model.trim() !== '' ? result.model : request.model;
    const latencyMs = finiteLatency(result?.latencyMs);
    const providerId = typeof result?.providerId === 'string' && result.providerId.trim() !== ''
      ? result.providerId
      : undefined;
    const usage = {
      ...(safeCount(result?.usage?.promptTokens) === undefined ? {} : { promptTokens: safeCount(result?.usage?.promptTokens) }),
      ...(safeCount(result?.usage?.completionTokens) === undefined ? {} : { completionTokens: safeCount(result?.usage?.completionTokens) }),
    };
    if (result?.ok !== true) {
      return {
        ok: false,
        latencyMs,
        model,
        ...(providerId === undefined ? {} : { providerId }),
        ...(Object.keys(usage).length === 0 ? {} : { usage }),
        replySha256,
        replyBytes,
        error: result?.degraded === true ? 'glm-unconfigured' : 'glm-chat-failed',
      };
    }
    if (result.json === undefined) {
      return {
        ok: false,
        latencyMs,
        model,
        ...(providerId === undefined ? {} : { providerId }),
        ...(Object.keys(usage).length === 0 ? {} : { usage }),
        replySha256,
        replyBytes,
        error: 'glm-json-missing',
      };
    }
    return {
      ok: true,
      value: normalizeJsonValue(result.json),
      latencyMs,
      model,
      ...(providerId === undefined ? {} : { providerId }),
      ...(Object.keys(usage).length === 0 ? {} : { usage }),
      replySha256,
      replyBytes,
    };
  }
}
