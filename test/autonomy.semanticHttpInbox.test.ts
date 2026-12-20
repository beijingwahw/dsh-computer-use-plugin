import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, createHmac } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:https';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  buildAutonomyStack, GoalStateMachine, runAutonomousLoop, type AutonomyDeps,
} from '../src/autonomy/index.ts';
import { createSemanticHttpInbox, type SemanticHttpInboxOptions } from '../src/autonomy/semanticHttpInbox.ts';
import type { Config } from '../src/config.ts';

const KEY = 'ab'.repeat(32);
const NOW = 1_800_000_000_000;
const URL = 'https://semantic.example.test/updates';
const GOAL = '按当前限额付款';
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
// Test-only localhost key; embedding it lets the suite verify real TLS without external tooling.
const TLS_KEY = `-----BEGIN PRIVATE KEY-----
MIIEvgIBADANBgkqhkiG9w0BAQEFAASCBKgwggSkAgEAAoIBAQCuRk0osdlRZt31
tyomaC9lS39/g5siU1Q3hdxOmCEykwdPZAEviyFNCrr4HK09Y7mz3XSA1GCRVZ8v
heOd7PK4fc9SGRCiaAOfnOoQIPyDDfu9rSGUEC5HeAQWUFaCMLkYMs1durDtvEza
6QhF1R3vw4ZXf1Wf/fcHF7mZV0ZpiZ3jwo7NEEAYPW/ALgtnsWzbObAK3duqgBVX
EhSSRAVglxil9h0scMqt+PA4Jt/FbSn+OEZ48aiJqNZ1GMS0Mxbwj8yYFcpbn3QJ
PDAqNvFvMQPU4/WC7HOCEt7/3Zrhdi42s69pBKzBeW2Y8drP+p4geKidKESsS9yZ
xzAPiHwbAgMBAAECggEAAY9vUJYk4BTp4JgfLhKXqidZIdZRgaNEsl9rgoOLSONj
yjU/GskUi9xHNIQhNiOuKWzZgu9s+v7B86f8dpZ2ZvGgnWYOIvFNUSytFywiYDpn
aGCFFf/kZsCFV1x8+ZAGI9+fiZ96O+dYq34pnzaMwVY7I3CxbWAXj23TKdfaqhbX
8KJ0/1+kc4BX8Tqkj3ffB7Ukf9gs5E7dHYup1Lf+kypxhbETM7gGCnkEQPEbxAkR
M4nyGa/Pyo65ZBRvCcs+eT3lyJ1GyMT7eaHwZn9Xxpf361/4+CKg+DvLiFlR3xmc
ALcp+g3oWP+lj8G+hgcoVISZllGIFJAU8ykNFYe6BQKBgQDr98XOxa8RY1qywKFT
5FMyxmZNC+BEE8vTFOXCyJsjXSlmGM1I1UML/8CW6o2CR9RW/UtylNvUai6GHVoE
EPwpqCDXbf4h2DG2PTslY5Eq32MnOgeulScxOvfEIAGcXK22iW1M1IZ3CubLAjnp
+NsYNEMRkzM0f9WKeg22sZorFQKBgQC9EcQBTdlXEeGnRsJ96TX1Gx00euW1/kmu
GcTT6Vxz6NgFmcUIUydRU9zrt6XolNmCzbCLrQzzQb0wfDI+pYWuGdfjaH5zRXui
MQgaGVaH7llXCSQXQ1w6TcDDRAKXYDRxgHNdR8lVPGmKePRQZr9oGNEdbC8w2s9s
+aKq5QwWbwKBgE4d+J47U3muKpiCrOXY8LIefD+FbvkalJ+Mi4OwZauPa+Ug0NUL
xOZ0BI3xmGdI4ELsF84W+a+Yd05u6R3vgYtI3ZZ0E22g5NQv8SSvkZ9f1LNnwqNJ
PXBO1TdYYTAifl+vnz+QG/PM6BrM4d9TQzUAGDP5RzpaF5eAUInqwd8BAoGBAJKR
lCYCqKsD9K+NfjbHtImHdHN7lloogAvUdC5nKMG+TsDAvOrAM6mrXobpPld4FMp/
FA6jn3dwje5pSTYhcOlPpXnoRqarxbUtV3+MBvWng2CieHUERhn4rqdxMKUS8nTO
xCAbB2vpQlQTgipWDKnxGyM4+7he2BA90amzmFRHAoGBAJ+k4Kmj3b31dFuRm19a
+15EWLDIM8PUuqgBxB+OYI0T9+VnFNmVeJ3nyK84E/zDjyBnfwkQPMbMGsodvYqq
8COhwOIx6eYNYQLyG7pYDeAUyH8RZRZ0FY//riqgFCHEgyQPITGnwkb3whd7aXN8
0x2Hy20RT6+ENhEVnto4DAU4
-----END PRIVATE KEY-----`;
const TLS_CERT = `-----BEGIN CERTIFICATE-----
MIIDNTCCAh2gAwIBAgIUPCZ3/joUN++K9X0BIO6FUQeQtHswDQYJKoZIhvcNAQEL
BQAwFDESMBAGA1UEAwwJbG9jYWxob3N0MB4XDTI2MTEyNjA1MjcxM1oXDTM2MTEy
MzA1MjcxM1owFDESMBAGA1UEAwwJbG9jYWxob3N0MIIBIjANBgkqhkiG9w0BAQEF
AAOCAQ8AMIIBCgKCAQEArkZNKLHZUWbd9bcqJmgvZUt/f4ObIlNUN4XcTpghMpMH
T2QBL4shTQq6+BytPWO5s910gNRgkVWfL4XjnezyuH3PUhkQomgDn5zqECD8gw37
va0hlBAuR3gEFlBWgjC5GDLNXbqw7bxM2ukIRdUd78OGV39Vn/33Bxe5mVdGaYmd
48KOzRBAGD1vwC4LZ7Fs2zmwCt3bqoAVVxIUkkQFYJcYpfYdLHDKrfjwOCbfxW0p
/jhGePGoiajWdRjEtDMW8I/MmBXKW590CTwwKjbxbzED1OP1guxzghLe/92a4XYu
NrOvaQSswXltmPHaz/qeIHionShErEvcmccwD4h8GwIDAQABo38wfTAdBgNVHQ4E
FgQUFad42vT28RGuRDtTmO/S3SMPYJkwHwYDVR0jBBgwFoAUFad42vT28RGuRDtT
mO/S3SMPYJkwGgYDVR0RBBMwEYIJbG9jYWxob3N0hwR/AAABMA8GA1UdEwEB/wQF
MAMBAf8wDgYDVR0PAQH/BAQDAgKkMA0GCSqGSIb3DQEBCwUAA4IBAQACSSbHiA/b
f+HfFYQCM+Nvv3yhdX/zMiukqqnM7MT060de9LU5pj4Xi2786LttkkL+5FxREagq
FhgXUTeOF7uyKHwFa060l8dnrxgpnHi381cASrv5TmPMs/rdVm3cOqFoICG6ZVVF
eqlOxKMajL4o1PJPSbuKd6BCRDXLlG+Z3/6GPSE9NeOvqu/+0unOhgwGv+3Eap02
kZy/Y6GOOx+4uP1yNREau4V4JnPHzfkdIQHbH5hRVepPpaVxtzY71mYnXKF5/gqM
ssQecKbqiGeSoNq3zOxRuMiyrZ8cLLw3UUbgR9weBpBhsaUNQmgnbACGz7dwoxyH
1oRPSOnPg6eB
-----END CERTIFICATE-----`;
const dirs: string[] = [];
let savedKey: string | undefined;
let savedFetch: NonNullable<typeof globalThis.fetch>;

beforeEach(() => {
  savedKey = process.env.DSH_SEMANTIC_HTTP_TEST_KEY;
  savedFetch = globalThis.fetch;
  process.env.DSH_SEMANTIC_HTTP_TEST_KEY = KEY;
});

afterEach(() => {
  if (savedKey === undefined) delete process.env.DSH_SEMANTIC_HTTP_TEST_KEY;
  else process.env.DSH_SEMANTIC_HTTP_TEST_KEY = savedKey;
  globalThis.fetch = savedFetch;
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-semantic-http-'));
  dirs.push(dir);
  return dir;
}

function update(over: Record<string, unknown> = {}) {
  return {
    id: 'chat-17', source: 'teamchat', receivedAt: NOW, goal: GOAL,
    text: '预算上限改为50', amendments: [{ index: 0, from: '提交金额80', to: '提交金额50' }],
    ...over,
  };
}

function canonical(value: unknown, pilotId?: string): string {
  const u = value as Record<string, unknown>;
  const amendments = (u.amendments ?? []) as Array<Record<string, unknown>>;
  const invalidate = (u.invalidate ?? []) as number[];
  return JSON.stringify({
    pilotId: pilotId ?? null,
    update: {
      id: typeof u.id === 'string' ? u.id.trim() : u.id,
      source: typeof u.source === 'string' ? u.source.trim() : u.source,
      receivedAt: u.receivedAt,
      goal: u.goal,
      text: typeof u.text === 'string' ? u.text.trim() : u.text,
      amendments: amendments.map(a => ({
        index: a.index,
        from: a.from,
        to: typeof a.to === 'string' ? a.to.trim() : a.to,
      })),
      invalidate,
    },
  });
}

function envelope(value: unknown, pilotId?: string, key = KEY) {
  return {
    v: 1,
    ...(pilotId !== undefined ? { pilotId } : {}),
    update: value,
    mac: createHmac('sha256', Buffer.from(key, 'hex')).update(canonical(value, pilotId)).digest('hex'),
  };
}

function jsonResponse(value: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(value), {
    status: 200,
    headers: { 'content-type': 'application/json' },
    ...init,
  });
}

function options(over: Partial<SemanticHttpInboxOptions> = {}): SemanticHttpInboxOptions {
  return {
    url: URL,
    keyEnv: 'DSH_SEMANTIC_HTTP_TEST_KEY',
    allowedSources: ['teamchat', 'email'],
    receiptDirectory: tempDir(),
    now: () => NOW,
    timeoutMs: 1000,
    maxResponseBytes: 65_536,
    transport: async () => jsonResponse({ v: 1, envelopes: [envelope(update(), 'pilot-a')] }),
    ...over,
  };
}

test('HTTPS 语义源: 请求签名、TLS 直连与合法消息保真', async () => {
  let seenUrl = '';
  let seenInit: RequestInit | undefined;
  const port = createSemanticHttpInbox(options({
    transport: async (url, init) => {
      seenUrl = String(url);
      seenInit = init;
      return jsonResponse({ v: 1, envelopes: [envelope(update(), 'pilot-a')] });
    },
  }));
  assert.deepEqual(await port.drain('pilot-a'), [update()]);
  assert.equal(seenUrl, URL);
  assert.equal(seenInit?.method, 'GET');
  assert.equal(seenInit?.redirect, 'error');
  assert.equal(seenInit?.cache, 'no-store');
  const headers = new Headers(seenInit?.headers);
  assert.equal(headers.get('x-dsh-pilot-id'), 'pilot-a');
  assert.equal(headers.get('x-dsh-timestamp'), String(NOW));
  assert.equal(headers.get('x-dsh-key-id'), createHash('sha256').update(Buffer.from(KEY, 'hex')).digest('hex'));
  const emptyHash = createHash('sha256').update('').digest('hex');
  const expected = createHmac('sha256', Buffer.from(KEY, 'hex'))
    .update(`GET\n${URL}\npilot-a\n${NOW}\n${emptyHash}`, 'utf8').digest('hex');
  assert.equal(headers.get('x-dsh-signature'), expected);
});

test('HTTPS 语义源: 未确认消息同实例与跨实例重投，确认后持久抑制', async () => {
  const opts = options();
  const first = createSemanticHttpInbox(opts);
  assert.equal((await first.drain('pilot-a')).length, 1);
  assert.equal((await first.drain('pilot-a')).length, 1);
  const second = createSemanticHttpInbox(opts);
  const delivered = await second.drain('pilot-a');
  assert.equal(delivered.length, 1);
  second.acknowledge(delivered[0]!, 'pilot-a');
  assert.deepEqual(await first.drain('pilot-a'), []);
  assert.deepEqual(await createSemanticHttpInbox(opts).drain('pilot-a'), []);
  assert.throws(() => second.acknowledge(update({ text: 'changed after receipt' }), 'pilot-a'), /identity|mismatch/i);
  assert.doesNotThrow(() => second.acknowledge(update(), 'pilot-a'));
  assert.throws(() => second.acknowledge(update({ id: 'never-delivered' }), 'pilot-a'), /not delivered|未投递/i);
});

test('HTTPS 语义源: 同批重复只投一次，伪造签名/错域/未知来源/陈旧消息零投递', async () => {
  const port = createSemanticHttpInbox(options({
    transport: async () => jsonResponse({ v: 1, envelopes: [
      envelope(update(), 'pilot-a'),
      envelope(update(), 'pilot-a'),
      envelope(update(), 'pilot-a', 'cd'.repeat(32)),
      envelope(update(), 'pilot-b'),
      envelope(update({ source: 'attacker' }), 'pilot-a'),
      envelope(update({ id: 'old', receivedAt: NOW - 7 * 86_400_000 - 1 }), 'pilot-a'),
      envelope(update({ id: 'future', receivedAt: NOW + 300_001 }), 'pilot-a'),
    ] }),
  }));
  assert.deepEqual(await port.drain('pilot-a'), [update()]);
});

test('HTTPS 语义源: 非 2xx、非法 JSON、错误内容类型与畸形响应 fail-closed', async () => {
  const failures: Array<[() => Promise<Response>, RegExp]> = [
    [async () => jsonResponse({}, { status: 503 }), /503|status/i],
    [async () => new Response('{broken', { headers: { 'content-type': 'application/json' } }), /JSON|parse/i],
    [async () => new Response('{}', { headers: { 'content-type': 'text/plain' } }), /content-type/i],
    [async () => jsonResponse({ v: 2, envelopes: [] }), /version|shape/i],
    [async () => jsonResponse({ v: 1, envelopes: {} }), /envelopes|shape/i],
  ];
  for (const [transport, pattern] of failures) {
    const port = createSemanticHttpInbox(options({ transport }));
    await assert.rejects(port.drain('pilot-a'), pattern);
  }
});

test('HTTPS 语义源: 响应字节与消息数量有界', async () => {
  const byLength = createSemanticHttpInbox(options({
    maxResponseBytes: 32,
    transport: async () => jsonResponse({ v: 1, envelopes: [] }, { headers: { 'content-type': 'application/json', 'content-length': '100' } }),
  }));
  await assert.rejects(byLength.drain('pilot-a'), /large|limit|bytes/i);
  const byStream = createSemanticHttpInbox(options({
    maxResponseBytes: 32,
    transport: async () => new Response('x'.repeat(100), { headers: { 'content-type': 'application/json' } }),
  }));
  await assert.rejects(byStream.drain('pilot-a'), /large|limit|bytes/i);
  const byCount = createSemanticHttpInbox(options({
    transport: async () => jsonResponse({ v: 1, envelopes: Array.from({ length: 257 }, (_, i) => envelope(update({ id: `chat-${i}` }), 'pilot-a')) }),
  }));
  await assert.rejects(byCount.drain('pilot-a'), /limit|many|envelopes/i);
});

test('HTTPS 语义源: 超时中止传输并抛错', async () => {
  const port = createSemanticHttpInbox(options({
    timeoutMs: 5,
    transport: async (_url, init) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new Error('request aborted')), { once: true });
    }),
  }));
  await assert.rejects(port.drain('pilot-a'), /abort|timeout/i);
});

test('HTTPS 语义源: 总超时覆盖响应体完成后的同步 JSON 解析', async () => {
  const padding = `[${'0,'.repeat(524_250)}0]`;
  const body = `{"v":1,"envelopes":[],"padding":${padding}}`;
  assert.ok(Buffer.byteLength(body) <= 1_048_576);
  const port = createSemanticHttpInbox(options({
    timeoutMs: 1,
    maxResponseBytes: 1_048_576,
    transport: async () => new Response(body, { headers: { 'content-type': 'application/json' } }),
  }));
  await assert.rejects(port.drain('pilot-a'), /timeout|超时/i);
});

test('HTTPS 语义源: JSON 深度与节点数超限拒绝投递', async () => {
  const values = [
    '['.repeat(65) + '0' + ']'.repeat(65),
    `[${Array.from({ length: 16_385 }, () => '0').join(',')}]`,
  ];
  for (const padding of values) {
    const body = `{"v":1,"envelopes":[],"padding":${padding}}`;
    const port = createSemanticHttpInbox(options({
      maxResponseBytes: Buffer.byteLength(body),
      transport: async () => new Response(body, { headers: { 'content-type': 'application/json' } }),
    }));
    await assert.rejects(port.drain('pilot-a'), /JSON|parse/i);
  }
});

test('HTTPS 语义源: 失败响应的清理挂起不得突破总超时', async (t) => {
  t.mock.method(Date, 'now', () => 1_000);
  const port = createSemanticHttpInbox(options({
    timeoutMs: 5,
    transport: async () => new Response(new ReadableStream({
      start(controller) { controller.enqueue(new TextEncoder().encode('{}')); },
      cancel: () => new Promise(() => {}),
    }), {
      status: 503,
      headers: { 'content-type': 'application/json' },
    }),
  }));
  await assert.rejects(Promise.race([
    port.drain('pilot-a'),
    new Promise<never>((_resolve, reject) => setTimeout(() => reject(new Error('cleanup escaped timeout')), 250)),
  ]), /503|response status/i);
});

test('HTTPS 语义源: 拒绝非 TLS、URL 凭据与不完整配置', () => {
  assert.throws(() => createSemanticHttpInbox(options({ url: 'http://semantic.example.test/updates' })), /https|TLS/i);
  assert.throws(() => createSemanticHttpInbox(options({ url: 'https://user:pass@semantic.example.test/updates' })), /credential|username|password/i);
  assert.throws(() => createSemanticHttpInbox(options({ url: '' })), /url|required/i);
  assert.throws(() => createSemanticHttpInbox(options({ allowedSources: [] })), /source|required/i);
  assert.throws(() => createSemanticHttpInbox(options({ receiptDirectory: '' })), /receipt|required/i);
  assert.throws(() => createSemanticHttpInbox(options({ timeoutMs: 0 })), /timeout/i);
});

test('HTTPS 语义源: 异步 drain 在自主决策前消费并重规划', async () => {
  const port = createSemanticHttpInbox(options());
  const goal = new GoalStateMachine({ goal: GOAL, successCriteria: ['提交金额80'], maxSteps: 2 }, () => 1);
  const seen: string[] = [];
  const executed: string[] = [];
  const deps = {
    perceive: async () => ({ takenAt: 1, width: 1920, height: 1080, dhash: '9f3a', elements: [], textDigest: '', popups: [], focusedRegion: null, sceneLabel: '', degraded: [] }),
    policy: { decide: async (ctx: { spec: { successCriteria: string[] } }) => {
      seen.push(ctx.spec.successCriteria[0]);
      return {
        action: {
          kind: 'click' as const,
          target: { bbox: { x0: 10, y0: 20, x1: 60, y1: 50 }, center: { x: 35, y: 35 }, label: seen[0] },
          rationale: '测试动作', expectedEffect: '状态变化', utility: 0.8, riskTier: 'benign' as const,
        },
        uncertain: false,
        degraded: false,
      };
    } },
    execute: async (action: { target?: { label?: string } }) => {
      executed.push(action.target?.label ?? '');
      return { outcome: 'progress' as const, criteriaEvidence: [{ index: 0, status: 'met' as const }] };
    },
    goal,
    sleep: async () => {},
    now: () => 1,
    pilotId: 'pilot-a',
    semanticUpdates: port,
  } as unknown as AutonomyDeps;
  const result = await runAutonomousLoop(deps);
  assert.equal(result.phase, 'achieved');
  assert.deepEqual(seen, ['提交金额50']);
  assert.deepEqual(executed, ['提交金额50']);
});

test('HTTPS 语义源: 异步确认失败停派且零执行', async () => {
  const goal = new GoalStateMachine({ goal: GOAL, successCriteria: ['提交金额80'], maxSteps: 1 }, () => 1);
  let executions = 0;
  const result = await runAutonomousLoop({
    perceive: async () => ({ takenAt: 1, width: 1920, height: 1080, dhash: '9f3a', elements: [], textDigest: '', popups: [], focusedRegion: null, sceneLabel: '', degraded: [] }),
    policy: { decide: async () => ({ action: {
      kind: 'click' as const,
      target: { bbox: { x0: 10, y0: 20, x1: 60, y1: 50 }, center: { x: 35, y: 35 }, label: '提交50' },
      rationale: '测试动作', expectedEffect: '状态变化', utility: 0.8, riskTier: 'benign' as const,
    }, uncertain: false, degraded: false }) },
    execute: async () => { executions++; return { outcome: 'progress', criteriaEvidence: [{ index: 0, status: 'met' }] }; },
    goal,
    sleep: async () => {},
    now: () => 1,
    pilotId: 'pilot-a',
    semanticUpdates: {
      drain: async () => [update()],
      acknowledge: async () => { throw new Error('receipt unavailable'); },
    },
  } as unknown as AutonomyDeps);
  assert.equal(result.phase, 'blocked');
  assert.match(result.summary, /确认|去重/);
  assert.equal(executions, 0);
});

test('HTTPS 语义源: 配置默认关，显式注入优先，HTTP 与 spool 同配拒绝', async () => {
  const off: Record<string, unknown> = {};
  buildAutonomyStack({ autonomyEnabled: true } as Config, off);
  assert.equal(off.semanticUpdates, undefined);

  const explicit = { drain: () => [], acknowledge: () => {} };
  const injected: Record<string, unknown> = { semanticUpdates: explicit };
  buildAutonomyStack({
    autonomyEnabled: true,
    autonomySemanticHttpUrl: URL,
    autonomySemanticHttpSources: 'teamchat',
    autonomySemanticHttpReceiptDir: tempDir(),
  } as unknown as Config, injected);
  assert.equal(injected.semanticUpdates, explicit);

  assert.throws(() => buildAutonomyStack({
    autonomyEnabled: true,
    autonomySemanticInboxDir: tempDir(),
    autonomySemanticInboxSources: 'teamchat',
    autonomySemanticHttpUrl: URL,
    autonomySemanticHttpSources: 'teamchat',
    autonomySemanticHttpReceiptDir: tempDir(),
  } as unknown as Config), /both|simultaneous|同时/i);
});

test('HTTPS 语义源: buildAutonomyStack 注入的生产端口可用假 fetch 离线消费', async () => {
  const receiptDirectory = tempDir();
  const stack = buildAutonomyStack({
    autonomyEnabled: true,
    autonomySemanticHttpUrl: URL,
    autonomySemanticHttpKeyEnv: 'DSH_SEMANTIC_HTTP_TEST_KEY',
    autonomySemanticHttpSources: 'teamchat',
    autonomySemanticHttpReceiptDir: receiptDirectory,
    autonomySemanticHttpTimeoutMs: 1000,
  } as unknown as Config, { now: () => NOW });
  assert.ok(stack.semanticUpdates);
  globalThis.fetch = async () => jsonResponse({ v: 1, envelopes: [envelope(update(), 'pilot-a')] });
  assert.deepEqual(await stack.semanticUpdates.drain('pilot-a'), [update()]);
});

test('HTTPS 语义源: 真实环回 TLS 验证双向 HMAC 与跨实例确认', async () => {
  const receiptDirectory = tempDir();
  const caPath = join(receiptDirectory, 'loopback-ca.pem');
  writeFileSync(caPath, TLS_CERT);
  let endpoint = '';
  let requests = 0;
  let requestError: unknown;
  const emptyHash = createHash('sha256').update('').digest('hex');
  const server = createServer({ key: TLS_KEY, cert: TLS_CERT }, (req, res) => {
    requests++;
    try {
      assert.equal(req.method, 'GET');
      assert.equal(req.url, '/updates');
      assert.equal(req.headers['x-dsh-pilot-id'], 'pilot-a');
      assert.equal(req.headers['x-dsh-timestamp'], String(NOW));
      assert.equal(req.headers['x-dsh-key-id'], createHash('sha256').update(Buffer.from(KEY, 'hex')).digest('hex'));
      const expected = createHmac('sha256', Buffer.from(KEY, 'hex'))
        .update(`GET\n${endpoint}\npilot-a\n${NOW}\n${emptyHash}`, 'utf8').digest('hex');
      assert.equal(req.headers['x-dsh-signature'], expected);
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify({ v: 1, envelopes: [envelope(update(), 'pilot-a')] }));
    } catch (error) {
      requestError = error;
      res.writeHead(500);
      res.end();
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  endpoint = `https://127.0.0.1:${address.port}/updates`;
  const moduleUrl = pathToFileURL(join(ROOT, 'src/autonomy/semanticHttpInbox.ts')).href;
  const registerUrl = pathToFileURL(join(ROOT, 'test/register.mjs')).href;
  const client = `
    const { createSemanticHttpInbox } = await import(${JSON.stringify(moduleUrl)});
    const options = {
      url: process.env.DSH_TLS_URL,
      keyEnv: 'DSH_SEMANTIC_HTTP_TEST_KEY',
      allowedSources: ['teamchat'],
      receiptDirectory: process.env.DSH_TLS_RECEIPT_DIR,
      now: () => Number(process.env.DSH_TLS_NOW),
      timeoutMs: 3000,
    };
    const firstPort = createSemanticHttpInbox(options);
    const first = await firstPort.drain('pilot-a');
    firstPort.acknowledge(first[0], 'pilot-a');
    const second = await firstPort.drain('pilot-a');
    const restarted = createSemanticHttpInbox(options);
    const third = await restarted.drain('pilot-a');
    console.log(JSON.stringify({ first, second, third }));
  `;
  try {
    const child = spawn(process.execPath, [
      '--import', registerUrl, '--input-type=module', '--eval', client,
    ], {
      cwd: ROOT,
      env: {
        ...process.env,
        NODE_EXTRA_CA_CERTS: caPath,
        DSH_SEMANTIC_HTTP_TEST_KEY: KEY,
        DSH_TLS_URL: endpoint,
        DSH_TLS_RECEIPT_DIR: receiptDirectory,
        DSH_TLS_NOW: String(NOW),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 10_000,
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
    const [code] = await once(child, 'close');
    assert.equal(code, 0, stderr);
    assert.equal(requestError, undefined);
    assert.equal(requests, 3);
    const result = JSON.parse(stdout) as { first: unknown[]; second: unknown[]; third: unknown[] };
    assert.deepEqual(result.first, [update()]);
    assert.deepEqual(result.second, []);
    assert.deepEqual(result.third, []);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolveClose, reject) => server.close(error => error ? reject(error) : resolveClose()));
  }
});
