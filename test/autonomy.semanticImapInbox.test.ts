import { afterEach, beforeEach, test as nodeTest } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:tls';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildAutonomyStack } from '../src/autonomy/index.ts';
import { createSemanticEnvelope } from '../src/autonomy/semanticEnvelope.ts';
import {
  createSemanticImapInbox,
  type SemanticImapInboxOptions,
  type SemanticImapSession,
} from '../src/autonomy/semanticImapInbox.ts';
import type { Config } from '../src/config.ts';

// These hooks snapshot and restore process.env. Keep the cases serial within
// this file so one test cannot restore another test's credentials or receipt
// directory while it is still running.
const test = (name: string, fn: () => void | Promise<void>) =>
  nodeTest(name, { concurrency: false }, fn);

const KEY = 'ab'.repeat(32);
const NOW = 1_800_000_000_000;
const GOAL = '按当前限额付款';
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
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
let savedEnv: Record<string, string | undefined>;

beforeEach(() => {
  savedEnv = {
    DSH_SEMANTIC_IMAP_USER: process.env.DSH_SEMANTIC_IMAP_USER,
    DSH_SEMANTIC_IMAP_PASS: process.env.DSH_SEMANTIC_IMAP_PASS,
    DSH_SEMANTIC_IMAP_TEST_KEY: process.env.DSH_SEMANTIC_IMAP_TEST_KEY,
  };
  process.env.DSH_SEMANTIC_IMAP_USER = 'pilot@example.test';
  process.env.DSH_SEMANTIC_IMAP_PASS = 'mail-secret';
  process.env.DSH_SEMANTIC_IMAP_TEST_KEY = KEY;
});

afterEach(() => {
  for (const [name, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-semantic-imap-'));
  dirs.push(dir);
  return dir;
}

function update(over: Record<string, unknown> = {}) {
  return {
    id: 'mail-17', source: 'email', receivedAt: NOW, goal: GOAL,
    text: '预算上限改为50', amendments: [{ index: 0, from: '提交金额80', to: '提交金额50' }],
    ...over,
  };
}

function envelope(value: unknown = update(), pilotId = 'pilot-a', key = KEY) {
  return createSemanticEnvelope(value as Parameters<typeof createSemanticEnvelope>[0], Buffer.from(key, 'hex'), pilotId);
}

function mail(body: string | Buffer, over: { from?: string; type?: string; encoding?: string } = {}): Buffer {
  const from = over.from ?? 'Sender <sender@example.test>';
  const type = over.type ?? 'text/plain; charset=utf-8';
  const encoding = over.encoding ?? '7bit';
  return Buffer.from(`From: ${from}\r\nTo: pilot@example.test\r\nSubject: semantic update\r\nMIME-Version: 1.0\r\nContent-Type: ${type}\r\nContent-Transfer-Encoding: ${encoding}\r\n\r\n${typeof body === 'string' ? body : body.toString('utf8')}\r\n`, 'utf8');
}

function fakeSession(messages: Array<{ uid: number; bytes: Buffer }>, calls: string[] = []): SemanticImapSession {
  return {
    async login() { calls.push('LOGIN'); },
    async select() { calls.push('SELECT'); },
    async searchUnseen() { calls.push('SEARCH UNSEEN'); return messages.map(message => message.uid); },
    async fetchPeek(uid) {
      calls.push(`FETCH BODY.PEEK[] ${uid}`);
      const message = messages.find(candidate => candidate.uid === uid);
      if (!message) throw new Error('unexpected UID');
      return message.bytes;
    },
    async logout() { calls.push('LOGOUT'); },
  };
}

function options(over: Partial<SemanticImapInboxOptions> = {}): SemanticImapInboxOptions {
  return {
    host: 'imap.example.test',
    mailbox: 'INBOX',
    userEnv: 'DSH_SEMANTIC_IMAP_USER',
    passEnv: 'DSH_SEMANTIC_IMAP_PASS',
    keyEnv: 'DSH_SEMANTIC_IMAP_TEST_KEY',
    allowedSources: ['email'],
    allowedSenders: ['sender@example.test'],
    receiptDirectory: tempDir(),
    now: () => NOW,
    timeoutMs: 1000,
    maxMessages: 256,
    maxMessageBytes: 65_536,
    transport: async () => fakeSession([{ uid: 7, bytes: mail(JSON.stringify(envelope())) }]),
    ...over,
  };
}

test('IMAP 语义源: 只走 LOGIN/SELECT/UID SEARCH UNSEEN/UID FETCH BODY.PEEK，环境凭据不进配置', async () => {
  const calls: string[] = [];
  let seen: { host: string; port: number; mailbox: string; username: string; password: string } | undefined;
  const port = createSemanticImapInbox(options({
    transport: async request => {
      seen = request;
      return fakeSession([{ uid: 7, bytes: mail(JSON.stringify(envelope())) }], calls);
    },
  }));
  assert.deepEqual(await port.drain('pilot-a'), [update()]);
  assert.deepEqual(calls, ['LOGIN', 'SELECT', 'SEARCH UNSEEN', 'FETCH BODY.PEEK[] 7', 'LOGOUT']);
  assert.equal(seen?.host, 'imap.example.test');
  assert.equal(seen?.port, 993);
  assert.equal(seen?.mailbox, 'INBOX');
  assert.equal(seen?.username, 'pilot@example.test');
  assert.equal(seen?.password, 'mail-secret');
});

test('IMAP 语义源: 配置边界拒绝明文主机注入、坏端口、CRLF 与空来源/收据目录', () => {
  assert.throws(() => createSemanticImapInbox(options({ host: 'imap.example.test\r\nA1 LOGIN x' })), /host|CRLF|control/i);
  assert.throws(() => createSemanticImapInbox(options({ host: '' })), /host/i);
  assert.throws(() => createSemanticImapInbox(options({ port: 0 })), /port/i);
  assert.throws(() => createSemanticImapInbox(options({ mailbox: 'INBOX\r\nA1 NOOP' })), /mailbox|CRLF|control/i);
  assert.throws(() => createSemanticImapInbox(options({ userEnv: 'BAD-NAME' })), /environment|env/i);
  assert.throws(() => createSemanticImapInbox(options({ allowedSources: [] })), /sources/i);
  assert.throws(() => createSemanticImapInbox(options({ receiptDirectory: ' ' })), /receipt/i);
  assert.throws(() => createSemanticImapInbox(options({ timeoutMs: 0 })), /timeout/i);
  assert.throws(() => createSemanticImapInbox(options({ maxMessageBytes: 0 })), /byte|limit/i);
});

test('IMAP 语义源: 缺少凭据或 HMAC 密钥时 fail-closed', async () => {
  delete process.env.DSH_SEMANTIC_IMAP_PASS;
  const port = createSemanticImapInbox(options());
  await assert.rejects(port.drain('pilot-a'), /credential|password|environment|env/i);
  process.env.DSH_SEMANTIC_IMAP_PASS = 'mail-secret';
  delete process.env.DSH_SEMANTIC_IMAP_TEST_KEY;
  await assert.rejects(port.drain('pilot-a'), /key|secret|hex/i);
});

test('IMAP 语义源: 只接受单体 text/plain 完整 JSON，支持 base64，拒绝 multipart/html/散文/坏 UTF-8', async () => {
  const json = JSON.stringify(envelope());
  const accepted = createSemanticImapInbox(options({
    transport: async () => fakeSession([
      { uid: 1, bytes: mail(json) },
      { uid: 2, bytes: mail(Buffer.from(json, 'utf8').toString('base64'), { encoding: 'base64' }) },
      { uid: 3, bytes: mail('please change the budget to 50') },
      { uid: 4, bytes: mail('<html><body>invoice</body></html>', { type: 'text/html' }) },
      { uid: 5, bytes: mail('multipart body', { type: 'multipart/mixed; boundary=x' }) },
      { uid: 6, bytes: Buffer.concat([mail(''), Buffer.from([0xff, 0xfe])]) },
    ]),
  }));
  assert.deepEqual(await accepted.drain('pilot-a'), [update()]);
});

test('IMAP 语义源: 伪造/错 pilot/未知来源/未知发件人/陈旧消息零投递，同批重复只投一次', async () => {
  const port = createSemanticImapInbox(options({
    transport: async () => fakeSession([
      { uid: 1, bytes: mail(JSON.stringify(envelope())) },
      { uid: 2, bytes: mail(JSON.stringify(envelope())) },
      { uid: 3, bytes: mail(JSON.stringify(envelope(update(), 'pilot-a', 'cd'.repeat(32)))) },
      { uid: 4, bytes: mail(JSON.stringify(envelope(update(), 'pilot-b'))) },
      { uid: 5, bytes: mail(JSON.stringify(envelope(update({ source: 'attacker' })))) },
      { uid: 6, bytes: mail(JSON.stringify(envelope()), { from: 'attacker@example.test' }) },
      { uid: 7, bytes: mail(JSON.stringify(envelope(update({ id: 'old', receivedAt: NOW - 7 * 86_400_000 - 1 })))) },
    ]),
  }));
  assert.deepEqual(await port.drain('pilot-a'), [update()]);
});

test('IMAP 语义源: 未确认同实例与跨实例重投，确认后跨重启抑制且身份篡改拒绝', async () => {
  const opts = options();
  const first = createSemanticImapInbox(opts);
  assert.equal((await first.drain('pilot-a')).length, 1);
  assert.equal((await first.drain('pilot-a')).length, 1);
  const second = createSemanticImapInbox(opts);
  const delivered = await second.drain('pilot-a');
  assert.equal(delivered.length, 1);
  assert.throws(() => second.acknowledge(update({ text: '改为999' }), 'pilot-a'), /identity|mismatch/i);
  second.acknowledge(delivered[0], 'pilot-a');
  assert.deepEqual(await first.drain('pilot-a'), []);
  assert.deepEqual(await createSemanticImapInbox(opts).drain('pilot-a'), []);
  assert.throws(() => second.acknowledge(update({ text: '改为999' }), 'pilot-a'), /identity|mismatch/i);
  assert.doesNotThrow(() => second.acknowledge(update(), 'pilot-a'));
  assert.throws(() => second.acknowledge(update({ id: 'never-delivered' }), 'pilot-a'), /not delivered|未投递/i);
});

test('IMAP 语义源: 收据落盘失败不确认，已投递条目保持可重投', async () => {
  const receiptFile = join(tempDir(), 'not-a-directory');
  writeFileSync(receiptFile, 'x');
  const port = createSemanticImapInbox(options({ receiptDirectory: receiptFile }));
  const delivered = await port.drain('pilot-a');
  assert.throws(() => port.acknowledge(delivered[0], 'pilot-a'), /receipt|persist|directory/i);
  assert.equal((await port.drain('pilot-a')).length, 1);
});

test('IMAP 语义源: 搜索数量、UID 与单封字节有界，超限即停派', async () => {
  const tooMany = createSemanticImapInbox(options({
    maxMessages: 2,
    transport: async () => fakeSession([{ uid: 1, bytes: mail('{}') }, { uid: 2, bytes: mail('{}') }, { uid: 3, bytes: mail('{}') }]),
  }));
  await assert.rejects(tooMany.drain('pilot-a'), /limit|many|messages/i);
  const badUid = createSemanticImapInbox(options({
    transport: async () => ({ ...fakeSession([]), async searchUnseen() { return [0]; } }),
  }));
  await assert.rejects(badUid.drain('pilot-a'), /UID|uid/i);
  const tooLarge = createSemanticImapInbox(options({
    maxMessageBytes: 32,
    transport: async () => fakeSession([{ uid: 1, bytes: Buffer.alloc(33, 0x20) }]),
  }));
  await assert.rejects(tooLarge.drain('pilot-a'), /large|limit|bytes/i);
});

test('IMAP 语义源: 总超时覆盖连接与读取并向 transport 发取消信号', async () => {
  let signal: AbortSignal | undefined;
  const port = createSemanticImapInbox(options({
    timeoutMs: 20,
    transport: async (_request, abortSignal) => {
      signal = abortSignal;
      await new Promise<void>(resolve => abortSignal.addEventListener('abort', () => resolve(), { once: true }));
      throw new Error('transport aborted');
    },
  }));
  await assert.rejects(port.drain('pilot-a'), /timeout|超时/i);
  assert.equal(signal?.aborted, true);
});

test('IMAP 语义源: 总超时覆盖 FETCH 完成后的同步 JSON 解析', async () => {
  const payload = `[${'0,'.repeat(7999)}0]`;
  const messages = Array.from({ length: 64 }, (_, index) => ({ uid: index + 1, bytes: mail(payload) }));
  const port = createSemanticImapInbox(options({
    timeoutMs: 5,
    transport: async () => fakeSession(messages),
  }));
  await assert.rejects(port.drain('pilot-a'), /timeout|超时/i);
});

test('IMAP 语义源: 批量总字节与 JSON 深度/节点数有界', async () => {
  const oversized = createSemanticImapInbox(options({
    maxMessageBytes: 4_194_304,
    transport: async () => fakeSession(Array.from({ length: 65 }, (_, index) => ({
      uid: index + 1,
      bytes: Buffer.alloc(65_536, 0x20),
    }))),
  }));
  await assert.rejects(oversized.drain('pilot-a'), /batch|byte|limit/i);

  const deep = `${'['.repeat(100)}0${']'.repeat(100)}`;
  const wide = `[${'0,'.repeat(16_384)}0]`;
  const base = JSON.stringify(envelope()).slice(0, -1);
  const complex = createSemanticImapInbox(options({
    transport: async () => fakeSession([
      { uid: 1, bytes: mail(`${base},"extra":${deep}}`) },
      { uid: 2, bytes: mail(`${base},"extra":${wide}}`) },
    ]),
  }));
  assert.deepEqual(await complex.drain('pilot-a'), []);
});

test('IMAP 语义源: buildAutonomyStack 三源互斥且残缺 IMAP 配置 fail-closed', () => {
  const base = {
    autonomyEnabled: true,
    autonomySemanticImapHost: 'imap.example.test',
    autonomySemanticImapMailbox: 'INBOX',
    autonomySemanticImapUserEnv: 'DSH_SEMANTIC_IMAP_USER',
    autonomySemanticImapPassEnv: 'DSH_SEMANTIC_IMAP_PASS',
    autonomySemanticImapKeyEnv: 'DSH_SEMANTIC_IMAP_TEST_KEY',
    autonomySemanticImapSources: 'email',
    autonomySemanticImapSenders: 'sender@example.test',
    autonomySemanticImapReceiptDir: tempDir(),
  };
  const stack = buildAutonomyStack(base as unknown as Config, { now: () => NOW });
  assert.equal(typeof stack.semanticUpdates?.drain, 'function');
  assert.throws(() => buildAutonomyStack({
    ...base,
    autonomySemanticInboxDir: tempDir(),
    autonomySemanticInboxSources: 'email',
  } as unknown as Config), /simultaneous|exclusive|同时|互斥/i);
  assert.throws(() => buildAutonomyStack({
    ...base,
    autonomySemanticHttpUrl: 'https://semantic.example.test/updates',
    autonomySemanticHttpSources: 'email',
    autonomySemanticHttpReceiptDir: tempDir(),
  } as unknown as Config), /simultaneous|exclusive|同时|互斥/i);
  assert.throws(() => buildAutonomyStack({
    ...base,
    autonomySemanticImapSources: '',
  } as unknown as Config), /required|sources|来源/i);
});

test('IMAP 语义源: 真实环回 TLS 验证系统 CA、hostname 与 IMAP 命令方言', async () => {
  const receiptDirectory = tempDir();
  const caPath = join(receiptDirectory, 'loopback-ca.pem');
  writeFileSync(caPath, TLS_CERT);
  const commands: string[] = [];
  let stallFetch = false;
  let emptyFetch = false;
  const sockets = new Set<import('node:tls').TLSSocket>();
  const server = createServer({ key: TLS_KEY, cert: TLS_CERT }, socket => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.write('* OK IMAP ready\r\n');
    let buffer = '';
    socket.on('data', chunk => {
      buffer += chunk.toString('utf8');
      let newline: number;
      while ((newline = buffer.indexOf('\r\n')) >= 0) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 2);
        const match = /^([A-Za-z0-9]+) (.+)$/.exec(line);
        if (!match) continue;
        const tag = match[1]!;
        const command = match[2]!;
        commands.push(command);
        if (command.startsWith('LOGIN ')) socket.write(`${tag} OK LOGIN completed\r\n`);
        else if (command.startsWith('SELECT ')) socket.write(`* 1 EXISTS\r\n${tag} OK [READ-WRITE] SELECT completed\r\n`);
        else if (command === 'UID SEARCH UNSEEN') socket.write(`* SEARCH ${emptyFetch ? '7 8' : '7'}\r\n${tag} OK SEARCH completed\r\n`);
        else if (command === 'UID FETCH 7 (BODY.PEEK[])' && emptyFetch) {
          socket.write(`* 1 FETCH (UID 7 BODY[] {0}\r\n)\r\n${tag} OK FETCH completed\r\n`);
        } else if (command === 'UID FETCH 8 (BODY.PEEK[])') {
          const bytes = mail(JSON.stringify(envelope()));
          socket.write(`* 1 FETCH (UID 8 BODY[] {${bytes.length}}\r\n`);
          socket.write(bytes);
          socket.write(`)\r\n${tag} OK FETCH completed\r\n`);
        } else if (command === 'UID FETCH 7 (BODY.PEEK[])') {
          if (stallFetch) {
            socket.write('* 1 FETCH (UID 7 BODY[] {64}\r\nx');
            return;
          }
          const bytes = mail(JSON.stringify(envelope()));
          socket.write(`* 1 FETCH (UID 7 BODY[] {${bytes.length}}\r\n`);
          socket.write(bytes);
          socket.write(`)\r\n${tag} OK FETCH completed\r\n`);
        } else if (command === 'LOGOUT') {
          socket.end(`* BYE\r\n${tag} OK LOGOUT completed\r\n`);
        } else socket.write(`${tag} BAD unsupported\r\n`);
      }
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const moduleUrl = pathToFileURL(process.env.DSH_IMAP_TEST_MODULE ?? join(ROOT, 'src/autonomy/semanticImapInbox.ts')).href;
  const registerUrl = pathToFileURL(join(ROOT, 'test/register.mjs')).href;
  const client = `
    const { createSemanticImapInbox } = await import(${JSON.stringify(moduleUrl)});
    const port = createSemanticImapInbox({
      host: process.env.DSH_IMAP_HOST,
      port: Number(process.env.DSH_IMAP_PORT),
      mailbox: 'INBOX',
      userEnv: 'DSH_SEMANTIC_IMAP_USER',
      passEnv: 'DSH_SEMANTIC_IMAP_PASS',
      keyEnv: 'DSH_SEMANTIC_IMAP_TEST_KEY',
      allowedSources: ['email'],
      allowedSenders: ['sender@example.test'],
      receiptDirectory: process.env.DSH_IMAP_RECEIPT_DIR,
      now: () => Number(process.env.DSH_IMAP_NOW),
      timeoutMs: Number(process.env.DSH_IMAP_TIMEOUT_MS),
    });
    const updates = await port.drain('pilot-a');
    console.log(JSON.stringify(updates));
  `;
  const runChild = async (overrides: Record<string, string> = {}) => {
    const child = spawn(process.execPath, ['--import', registerUrl, '--input-type=module', '--eval', client], {
      cwd: ROOT,
      env: {
        ...process.env,
        NODE_EXTRA_CA_CERTS: caPath,
        DSH_SEMANTIC_IMAP_USER: 'pilot@example.test',
        DSH_SEMANTIC_IMAP_PASS: 'mail-secret',
        DSH_SEMANTIC_IMAP_TEST_KEY: KEY,
        DSH_IMAP_HOST: 'localhost',
        DSH_IMAP_PORT: String(address.port),
        DSH_IMAP_RECEIPT_DIR: receiptDirectory,
        DSH_IMAP_NOW: String(NOW),
        DSH_IMAP_TIMEOUT_MS: '3000',
        ...overrides,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 10_000,
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
    const [code] = await once(child, 'close');
    return { code, stdout, stderr };
  };
  try {
    const positive = await runChild();
    assert.equal(positive.code, 0, positive.stderr);
    assert.deepEqual(JSON.parse(positive.stdout), [update()]);
    assert.deepEqual(commands, [
      'LOGIN "pilot@example.test" "mail-secret"',
      'SELECT "INBOX"',
      'UID SEARCH UNSEEN',
      'UID FETCH 7 (BODY.PEEK[])',
      'LOGOUT',
    ]);

    const untrusted = await runChild({ NODE_EXTRA_CA_CERTS: '' });
    assert.notEqual(untrusted.code, 0);
    assert.match(untrusted.stderr, /self-signed|certificate|authority|CERT/i);

    const wrongHost = await runChild({ DSH_IMAP_HOST: '::ffff:127.0.0.1' });
    assert.notEqual(wrongHost.code, 0);
    assert.match(wrongHost.stderr, /hostname|altname|ERR_TLS_CERT_ALTNAME_INVALID/i);

    emptyFetch = true;
    commands.length = 0;
    const withEmptyMail = await runChild();
    assert.equal(withEmptyMail.code, 0, withEmptyMail.stderr);
    assert.deepEqual(JSON.parse(withEmptyMail.stdout), [update()], '合法零长度 literal 应作为空邮件跳过，后续有效邮件继续投递');
    assert.deepEqual(commands, [
      'LOGIN "pilot@example.test" "mail-secret"',
      'SELECT "INBOX"',
      'UID SEARCH UNSEEN',
      'UID FETCH 7 (BODY.PEEK[])',
      'UID FETCH 8 (BODY.PEEK[])',
      'LOGOUT',
    ]);
    emptyFetch = false;

    stallFetch = true;
    let stalled: Awaited<ReturnType<typeof runChild>>;
    try {
      stalled = await runChild({ DSH_IMAP_TIMEOUT_MS: '80' });
    } finally {
      stallFetch = false;
    }
    assert.notEqual(stalled.code, 0);
    assert.match(stalled.stderr, /timeout|超时/i);
  } finally {
    for (const socket of sockets) socket.destroy();
    await new Promise<void>(resolveClose => server.close(() => resolveClose()));
  }
});
