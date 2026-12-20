import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSemanticUpdateInbox } from '../src/autonomy/semanticInbox.ts';
import { createSemanticEnvelope, parseSemanticEnvelope } from '../src/autonomy/semanticEnvelope.ts';
import { createSemanticSpoolProducer } from '../src/autonomy/semanticSpoolProducer.ts';
import { buildAutonomyStack, GoalStateMachine, runAutonomousLoop, type AutonomyDeps, type RuntimeDeps } from '../src/autonomy/index.ts';
import type { Config } from '../src/config.ts';

const KEY = 'ab'.repeat(32);
const NOW = 1_800_000_000_000;
const GOAL = '按当前限额付款';
const dirs: string[] = [];
let savedKey: string | undefined;

beforeEach(() => {
  savedKey = process.env.DSH_SEMANTIC_INBOX_TEST_KEY;
  process.env.DSH_SEMANTIC_INBOX_TEST_KEY = KEY;
});

afterEach(() => {
  if (savedKey === undefined) delete process.env.DSH_SEMANTIC_INBOX_TEST_KEY;
  else process.env.DSH_SEMANTIC_INBOX_TEST_KEY = savedKey;
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-semantic-inbox-'));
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

function put(dir: string, name: string, value: unknown): void {
  writeFileSync(join(dir, name), JSON.stringify(value));
}

function inbox(dir: string, now = () => NOW) {
  return createSemanticUpdateInbox({
    directory: dir,
    keyEnv: 'DSH_SEMANTIC_INBOX_TEST_KEY',
    allowedSources: ['teamchat', 'email'],
    now,
  });
}

test('语义信封生产: 规范化更新并由消费端独立验证 HMAC 与 pilot 域', () => {
  const secret = Buffer.from(KEY, 'hex');
  const value = update({ text: '  预算上限改为50  ', invalidate: [2] });
  const signed = createSemanticEnvelope(value, secret, ' pilot-a ');
  assert.equal(signed.v, 1);
  assert.equal(signed.pilotId, 'pilot-a');
  assert.equal(signed.update.text, '预算上限改为50');
  assert.deepEqual(parseSemanticEnvelope(signed, {
    secret, pilotId: 'pilot-a', allowedSources: new Set(['teamchat']), now: NOW,
  }), signed.update);
  assert.equal(parseSemanticEnvelope(signed, {
    secret, pilotId: 'pilot-b', allowedSources: new Set(['teamchat']), now: NOW,
  }), null);
  const shared = createSemanticEnvelope(update(), secret);
  assert.equal(Object.hasOwn(shared, 'pilotId'), false);
  assert.deepEqual(parseSemanticEnvelope(shared, {
    secret, allowedSources: new Set(['teamchat']), now: NOW,
  }), shared.update);
});

test('语义信封生产: 固定规范化输入产生稳定 MAC，篡改内容或密钥即拒绝', () => {
  const secret = Buffer.from(KEY, 'hex');
  const first = createSemanticEnvelope(update(), secret, 'pilot-a');
  const second = createSemanticEnvelope(update(), secret, 'pilot-a');
  assert.deepEqual(first, second);
  assert.notEqual(first.mac, createSemanticEnvelope(update(), Buffer.from('cd'.repeat(32), 'hex'), 'pilot-a').mac);
  const tampered = { ...first, update: { ...first.update, text: '改为999' } };
  assert.equal(parseSemanticEnvelope(tampered, {
    secret, pilotId: 'pilot-a', allowedSources: new Set(['teamchat']), now: NOW,
  }), null);
});

test('语义信封生产: 拒绝非法更新、pilot 与非 32 字节密钥', () => {
  const secret = Buffer.from(KEY, 'hex');
  assert.throws(() => createSemanticEnvelope({ source: 'teamchat' } as never, secret), /update/i);
  assert.throws(() => createSemanticEnvelope(update(), secret, '   '), /pilot/i);
  assert.throws(() => createSemanticEnvelope(update(), Buffer.alloc(31)), /secret/i);
  assert.throws(() => createSemanticEnvelope(update(), Buffer.alloc(33)), /secret/i);
});

test('语义 spool 生产: 原子落盘后可消费，重复生产幂等且同 ID 改稿拒绝', () => {
  const dir = tempDir();
  const producer = createSemanticSpoolProducer({ directory: dir });
  const secret = Buffer.from(KEY, 'hex');
  const path = producer.produce(update(), secret, 'pilot-a');
  assert.equal(producer.produce(update(), secret, 'pilot-a'), path);
  assert.throws(() => producer.produce(update({ text: '改为999' }), secret, 'pilot-a'), /identity/i);
  assert.deepEqual(readdirSync(dir).filter(name => name.endsWith('.tmp')), []);
  assert.deepEqual(inbox(dir).drain('pilot-a'), [update()]);
  assert.deepEqual(inbox(dir).drain('pilot-b'), []);
  assert.equal(JSON.parse(readFileSync(path, 'utf8')).v, 1);
});

test('语义 spool 生产: 空目录拒绝，pilot 域生成不同文件', () => {
  assert.throws(() => createSemanticSpoolProducer({ directory: '   ' }), /directory/i);
  const dir = tempDir();
  const producer = createSemanticSpoolProducer({ directory: `  ${dir}  ` });
  const secret = Buffer.from(KEY, 'hex');
  assert.notEqual(producer.produce(update(), secret, 'pilot-a'), producer.produce(update(), secret, 'pilot-b'));
});

test('语义 spool 生命周期: 确认后回收源信封，257 个顺序更新不再触顶', () => {
  const dir = tempDir();
  const producer = createSemanticSpoolProducer({ directory: dir });
  const port = inbox(dir);
  const secret = Buffer.from(KEY, 'hex');
  const values: Array<ReturnType<typeof update>> = [];
  for (let i = 0; i < 257; i++) {
    const value = update({ id: `chat-${i}` });
    values.push(value);
    producer.produce(value, secret, 'pilot-a');
    const delivered = port.drain('pilot-a');
    assert.deepEqual(delivered, [value]);
    port.acknowledge(delivered[0], 'pilot-a');
    assert.doesNotThrow(() => port.acknowledge(value, 'pilot-a'), '源文件缺席后确认仍应幂等');
  }
  assert.equal(readdirSync(dir).filter(name => name.endsWith('.json')).length, 0);
  for (const value of values) producer.produce(value, secret, 'pilot-a');
  assert.equal(readdirSync(dir).filter(name => name.endsWith('.json')).length, 257);
  assert.deepEqual(inbox(dir).drain('pilot-a'), [], '超过 256 个已确认崩溃遗留必须先回收再判限');
  assert.equal(readdirSync(dir).filter(name => name.endsWith('.json')).length, 0);
});

test('语义 spool 生命周期: 收据落盘后删除失败必须诚实报错并可重试', () => {
  const dir = tempDir();
  const producer = createSemanticSpoolProducer({ directory: dir });
  const port = inbox(dir);
  const secret = Buffer.from(KEY, 'hex');
  const path = producer.produce(update({ id: 'locked' }), secret, 'pilot-a');
  const delivered = port.drain('pilot-a');
  rmSync(path);
  mkdirSync(path);
  assert.throws(() => port.acknowledge(delivered[0], 'pilot-a'), /could not be removed/i);
  assert.equal(existsSync(path), true);
  rmSync(path, { recursive: true });
  writeFileSync(path, '{}');
  assert.doesNotThrow(() => port.acknowledge(delivered[0], 'pilot-a'));
  assert.equal(existsSync(path), false);
  assert.deepEqual(inbox(dir).drain('pilot-a'), []);
});

test('语义 spool 生命周期: 崩溃遗留的已确认信封在 drain 自愈，未确认与异 pilot 不动', () => {
  const dir = tempDir();
  const producer = createSemanticSpoolProducer({ directory: dir });
  const secret = Buffer.from(KEY, 'hex');
  const confirmed = producer.produce(update({ id: 'confirmed' }), secret, 'pilot-a');
  const pending = producer.produce(update({ id: 'pending' }), secret, 'pilot-a');
  const foreign = producer.produce(update({ id: 'foreign' }), secret, 'pilot-b');
  const first = inbox(dir);
  const delivered = first.drain('pilot-a');
  assert.deepEqual(delivered.map(value => (value as { id: string }).id).sort(), ['confirmed', 'pending']);
  first.acknowledge(delivered.find(value => (value as { id: string }).id === 'confirmed'), 'pilot-a');
  producer.produce(update({ id: 'confirmed' }), secret, 'pilot-a');
  assert.equal(existsSync(confirmed), true, '模拟收据已落盘但源文件未删除的崩溃窗口');

  const restarted = inbox(dir);
  assert.deepEqual(restarted.drain('pilot-b').map(value => (value as { id: string }).id), ['foreign']);
  assert.deepEqual(restarted.drain('pilot-a').map(value => (value as { id: string }).id), ['pending']);
  assert.equal(existsSync(confirmed), false, '已确认遗留信封必须由 drain 自愈回收');
  assert.equal(existsSync(pending), true, '未确认信封不得删除');
  assert.equal(existsSync(foreign), true, '异 pilot 信封不得删除');
});

test('授权语义入站: 合法 HMAC 消息规范化后进入消费队列', () => {
  const dir = tempDir();
  put(dir, '001.json', envelope(update()));
  assert.deepEqual(inbox(dir).drain(), [update()]);
});

test('授权语义入站: 伪造签名与未知来源零投递', () => {
  const dir = tempDir();
  put(dir, '001.json', envelope(update(), undefined, 'cd'.repeat(32)));
  put(dir, '002.json', envelope(update({ id: 'other', source: 'attacker' })));
  assert.deepEqual(inbox(dir).drain(), []);
});

test('授权语义入站: 密钥缺席或非法时 fail-closed', () => {
  const dir = tempDir();
  put(dir, '001.json', envelope(update()));
  delete process.env.DSH_SEMANTIC_INBOX_TEST_KEY;
  assert.throws(() => inbox(dir).drain(), /key/i);
  process.env.DSH_SEMANTIC_INBOX_TEST_KEY = 'not-hex';
  assert.throws(() => inbox(dir).drain(), /key/i);
});

test('授权语义入站: 过期与未来消息零投递', () => {
  const dir = tempDir();
  put(dir, '001.json', envelope(update({ receivedAt: NOW - 7 * 86_400_000 - 1 })));
  put(dir, '002.json', envelope(update({ id: 'future', receivedAt: NOW + 300_001 })));
  assert.deepEqual(inbox(dir).drain(), []);
});

test('授权语义入站: 重复 ID 同批只投递一次，未确认消息跨 drain 重投', () => {
  const dir = tempDir();
  put(dir, '001.json', envelope(update()));
  put(dir, '002.json', envelope(update()));
  const port = inbox(dir) as ReturnType<typeof inbox> & {
    acknowledge(update: unknown, pilotId?: string): void;
  };
  assert.equal(port.drain().length, 1);
  assert.equal(port.drain().length, 1, '未确认消息在同实例内也不得被 seen 缓存吞掉');
  port.acknowledge(update());
  assert.deepEqual(port.drain(), []);
});

test('授权语义入站: 未确认更新跨实例重投，持久确认后跨实例抑制', () => {
  const dir = tempDir();
  put(dir, '001.json', envelope(update()));
  const first = inbox(dir) as ReturnType<typeof inbox> & {
    acknowledge(update: unknown, pilotId?: string): void;
  };
  const delivered = first.drain();
  assert.equal(delivered.length, 1);
  assert.equal(inbox(dir).drain().length, 1, '业务确认前崩溃不得吞消息');
  assert.equal(typeof first.acknowledge, 'function');
  first.acknowledge(delivered[0]);
  assert.deepEqual(inbox(dir).drain(), [], '持久确认必须跨实例生效');
  assert.throws(() => first.acknowledge(update({ text: 'changed after receipt' })), /identity|mismatch/i);
  assert.doesNotThrow(() => first.acknowledge(update()));
  assert.throws(() => first.acknowledge(update({ id: 'never-delivered' })), /not delivered|未投递/i);
});

test('授权语义入站: 收据按 pilot 隔离且覆盖消息最老七天边界', () => {
  const dir = tempDir();
  put(dir, '001.json', envelope(update(), 'pilot-a'));
  const first = inbox(dir) as ReturnType<typeof inbox> & {
    acknowledge(update: unknown, pilotId?: string): void;
  };
  const delivered = first.drain('pilot-a');
  first.acknowledge(delivered[0], 'pilot-a');
  assert.deepEqual(inbox(dir).drain('pilot-b'), []);
  assert.deepEqual(inbox(dir).drain('pilot-a'), []);
  assert.deepEqual(inbox(dir, () => NOW + 7 * 86_400_000).drain('pilot-a'), [],
    '消息在最老七天边界仍合法时，收据必须仍有效');
  assert.deepEqual(inbox(dir, () => NOW + 7 * 86_400_000 + 1).drain('pilot-a'), []);
  assert.equal(readdirSync(join(dir, '.semantic-inbox-receipts')).filter(name => /^\.receipt-[0-9a-f]{64}\.\d+$/.test(name)).length, 0,
    '过期收据应清理，且不得压制任何未来新消息');
});

test('授权语义入站: 业务落账后确认失败停派，重启后陈旧修订幂等收口', async () => {
  const dir = tempDir();
  const receipts = join(dir, '.semantic-inbox-receipts');
  mkdirSync(receipts);
  put(dir, '001.json', envelope(update()));
  const goal = new GoalStateMachine({ goal: GOAL, successCriteria: ['提交金额80'], maxSteps: 1 }, () => 1);
  let persisted = ['提交金额80'];
  let executions = 0;
  const failed = await runAutonomousLoop({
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
    semanticUpdates: inbox(dir),
    onSemanticUpdate: () => {
      persisted = [...goal.spec.successCriteria];
      rmSync(receipts, { recursive: true, force: true });
      writeFileSync(receipts, 'receipt storage unavailable');
    },
  } as unknown as AutonomyDeps);
  assert.equal(failed.phase, 'blocked');
  assert.match(failed.summary, /去重|确认/);
  assert.equal(executions, 0);
  assert.deepEqual(persisted, ['提交金额50']);

  rmSync(receipts, { force: true });
  mkdirSync(receipts);
  const resumedGoal = new GoalStateMachine({ goal: GOAL, successCriteria: persisted, maxSteps: 1 }, () => 1);
  const seen: string[] = [];
  const resumed = await runAutonomousLoop({
    perceive: async () => ({ takenAt: 1, width: 1920, height: 1080, dhash: '9f3a', elements: [], textDigest: '', popups: [], focusedRegion: null, sceneLabel: '', degraded: [] }),
    policy: { decide: async (ctx: { spec: { successCriteria: string[] } }) => {
      seen.push(ctx.spec.successCriteria[0]);
      return { action: {
        kind: 'click' as const,
        target: { bbox: { x0: 10, y0: 20, x1: 60, y1: 50 }, center: { x: 35, y: 35 }, label: '提交50' },
        rationale: '测试动作', expectedEffect: '状态变化', utility: 0.8, riskTier: 'benign' as const,
      }, uncertain: false, degraded: false };
    } },
    execute: async () => ({ outcome: 'progress', criteriaEvidence: [{ index: 0, status: 'met' }] }),
    goal: resumedGoal,
    sleep: async () => {},
    now: () => 1,
    semanticUpdates: inbox(dir),
  } as unknown as AutonomyDeps);
  assert.equal(resumed.phase, 'achieved');
  assert.deepEqual(seen, ['提交金额50']);
  assert.equal(resumedGoal.specRevision, 0, '重投的陈旧修订不得二次改写判据');
  assert.deepEqual(inbox(dir).drain(), [], '重启后的陈旧重投必须被确认收口');
});

test('授权语义入站: 首条确认失败后同实例续跑必须重投整批未确认更新', async () => {
  const dir = tempDir();
  put(dir, '001.json', envelope(update({
    text: '预算上限改为70',
    amendments: [{ index: 0, from: '提交金额80', to: '提交金额70' }],
  })));
  put(dir, '002.json', envelope(update({
    id: 'chat-18',
    text: '预算上限改为50',
    amendments: [{ index: 0, from: '提交金额70', to: '提交金额50' }],
  })));
  const port = inbox(dir) as ReturnType<typeof inbox> & {
    acknowledge(update: unknown, pilotId?: string): void;
  };
  const deliveredBatches: string[][] = [];
  const source = {
    drain: () => {
      const batch = port.drain() as Array<{ id: string }>;
      deliveredBatches.push(batch.map(item => item.id));
      return batch;
    },
    acknowledge: (value: unknown, pilotId?: string) => {
      if (failAcknowledgement) throw new Error('receipt storage unavailable');
      port.acknowledge(value, pilotId);
    },
  };
  let failAcknowledgement = true;
  let persisted = ['提交金额80'];
  let executions = 0;
  const run = async () => {
    const goal = new GoalStateMachine({ goal: GOAL, successCriteria: persisted, maxSteps: 1 }, () => 1);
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
      semanticUpdates: source,
      onSemanticUpdate: () => { persisted = [...goal.spec.successCriteria]; },
    } as unknown as AutonomyDeps);
    return result;
  };

  assert.equal((await run()).phase, 'blocked');
  assert.deepEqual(persisted, ['提交金额70']);
  assert.equal(executions, 0);
  assert.equal((await run()).phase, 'blocked', '确认仍失败时不得吞掉后续更新并继续');
  assert.deepEqual(deliveredBatches, [
    ['chat-17', 'chat-18'],
    ['chat-17', 'chat-18'],
  ], '同实例也必须重投尚未确认的整批消息');
  assert.deepEqual(persisted, ['提交金额70']);
  assert.equal(executions, 0);

  failAcknowledgement = false;
  assert.equal((await run()).phase, 'achieved');
  assert.deepEqual(persisted, ['提交金额50']);
  assert.equal(executions, 1);
  assert.deepEqual(inbox(dir).drain(), []);
});

test('授权语义入站: pilot 与 id 中的 NUL 不得撞跨域去重键', () => {
  const dir = tempDir();
  put(dir, '001.json', envelope(update({ id: 'b\u0000c' }), 'a'));
  put(dir, '002.json', envelope(update({ id: 'c' }), 'a\u0000b'));
  const port = inbox(dir) as ReturnType<typeof inbox> & {
    acknowledge(update: unknown, pilotId?: string): void;
  };
  const first = port.drain('a');
  assert.equal(first.length, 1);
  port.acknowledge(first[0], 'a');
  assert.equal(inbox(dir).drain('a\u0000b').length, 1, '不同 pilot 不得共享去重键');
});

test('授权语义入站: 目录首尾空白不分裂收据路径，陈旧崩溃临时文件会清理', () => {
  const dir = tempDir();
  const receipts = join(dir, '.semantic-inbox-receipts');
  mkdirSync(receipts);
  const stale = join(receipts, `.receipt-${'0'.repeat(64)}.123.456.abcdef.tmp`);
  writeFileSync(stale, 'interrupted');
  const old = new Date(Date.now() - 120_000);
  utimesSync(stale, old, old);
  put(dir, '001.json', envelope(update()));
  const spaced = ` ${dir} `;
  const port = inbox(spaced) as ReturnType<typeof inbox> & {
    acknowledge(update: unknown, pilotId?: string): void;
  };
  const delivered = port.drain();
  assert.equal(delivered.length, 1);
  assert.equal(existsSync(stale), false);
  port.acknowledge(delivered[0]);
  assert.deepEqual(inbox(spaced).drain(), []);
});

test('授权语义入站: 小数时间戳不得进入可确认投递', () => {
  const dir = tempDir();
  put(dir, '001.json', envelope(update({ receivedAt: NOW + 0.5 })));
  assert.deepEqual(inbox(dir).drain(), []);
});

test('授权语义入站: 损坏收据 fail-closed，不得静默恢复重复投递', () => {
  const dir = tempDir();
  const receipts = join(dir, '.semantic-inbox-receipts');
  mkdirSync(receipts);
  writeFileSync(join(receipts, '.receipt-corrupt'), '{broken');
  put(dir, '001.json', envelope(update()));
  assert.throws(() => inbox(dir).drain(), /receipt|收据/i);
});

test('授权语义入站: 无 HMAC 的可计算收据不得伪造跨重启抑制', () => {
  const dir = tempDir();
  const receipts = join(dir, '.semantic-inbox-receipts');
  mkdirSync(receipts);
  const key = JSON.stringify(['', 'chat-17']);
  const hash = createHash('sha256').update(key).digest('hex');
  const expiresAt = NOW + 7 * 86_400_000;
  writeFileSync(
    join(receipts, `.receipt-${hash}.${expiresAt}`),
    JSON.stringify({ v: 1, key, expiresAt }),
  );
  put(dir, '001.json', envelope(update()));
  assert.throws(() => inbox(dir).drain(), /receipt|收据/i);
});

test('授权语义入站: 合法 v1 收据只抑制重投，重启后不能证明确认身份', async () => {
  const dir = tempDir();
  const receipts = join(dir, '.semantic-inbox-receipts');
  mkdirSync(receipts);
  const key = JSON.stringify(['', 'chat-17']);
  const hash = createHash('sha256').update(key).digest('hex');
  const expiresAt = NOW + 7 * 86_400_000;
  const mac = createHmac('sha256', Buffer.from(KEY, 'hex'))
    .update(JSON.stringify({ v: 1, key, expiresAt })).digest('hex');
  writeFileSync(
    join(receipts, `.receipt-${hash}.${expiresAt}`),
    JSON.stringify({ v: 1, key, expiresAt, mac }),
  );
  put(dir, '001.json', envelope(update()));
  const port = inbox(dir) as ReturnType<typeof inbox> & {
    acknowledge(update: unknown, pilotId?: string): void;
  };
  assert.deepEqual(await port.drain(), []);
  assert.throws(() => port.acknowledge(update()), /identity|mismatch/i);
  assert.deepEqual(await inbox(dir).drain(), []);
});

test('授权语义入站: 收据文件名与正文到期时间必须一致', () => {
  const dir = tempDir();
  const receipts = join(dir, '.semantic-inbox-receipts');
  mkdirSync(receipts);
  const key = JSON.stringify(['', 'chat-17']);
  const hash = createHash('sha256').update(key).digest('hex');
  const expiresAt = NOW + 7 * 86_400_000;
  const mac = createHmac('sha256', Buffer.from(KEY, 'hex'))
    .update(JSON.stringify({ v: 1, key, expiresAt })).digest('hex');
  writeFileSync(join(receipts, `.receipt-${hash}.${expiresAt + 1}`), JSON.stringify({ v: 1, key, expiresAt, mac }));
  put(dir, '001.json', envelope(update()));
  assert.throws(() => inbox(dir).drain(), /receipt|收据/i);
});

test('授权语义入站: HMAC 密钥轮换后不得复用旧密钥认证的收据缓存', () => {
  const dir = tempDir();
  put(dir, '001.json', envelope(update()));
  const port = inbox(dir);
  const delivered = port.drain();
  assert.equal(delivered.length, 1);
  port.acknowledge(delivered[0]);
  assert.deepEqual(port.drain(), []);

  process.env.DSH_SEMANTIC_INBOX_TEST_KEY = 'cd'.repeat(32);
  assert.throws(() => port.drain(), /receipt|收据/i, '轮换后的新密钥必须重新验证旧收据');
  assert.throws(() => inbox(dir).drain(), /receipt|收据/i, '新实例同样不得接受旧密钥收据');
});

test('授权语义入站: pilot 域不匹配零投递', () => {
  const dir = tempDir();
  put(dir, '001.json', envelope(update(), 'pilot-a'));
  const port = inbox(dir);
  assert.deepEqual(port.drain('pilot-b'), []);
  assert.equal(port.drain('pilot-a').length, 1);
});

test('授权语义入站: 畸形信封、非法更新与目录伪装零投递', () => {
  const dir = tempDir();
  put(dir, '001.json', { v: 2, update: update(), mac: '00' });
  put(dir, '002.json', envelope(update({ amendments: [] })));
  mkdirSync(join(dir, '003.json'));
  assert.deepEqual(inbox(dir).drain(), []);
});

test('授权语义入站: 恰好 65536 字节的合法候选仍有界读入', () => {
  const dir = tempDir();
  const text = JSON.stringify(envelope(update()));
  writeFileSync(join(dir, '001.json'), text + ' '.repeat(65_536 - Buffer.byteLength(text)));
  assert.deepEqual(inbox(dir).drain(), [update()]);
});

test('授权语义入站: 超长文件与缺失目录不形成盲放', () => {
  const dir = tempDir();
  writeFileSync(join(dir, '001.json'), ' '.repeat(65_537));
  assert.deepEqual(inbox(dir).drain(), []);
  assert.throws(() => inbox(join(dir, 'missing')).drain(), /directory|ENOENT/i);
});

test('授权语义入站: 自主环在决策前消费签名更新并重规划', async () => {
  const dir = tempDir();
  put(dir, '001.json', envelope(update()));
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
    semanticUpdates: inbox(dir),
  } as unknown as AutonomyDeps;
  const result = await runAutonomousLoop(deps);
  assert.ok(seen.length >= 1);
  assert.ok(seen.every(criterion => criterion === '提交金额50'));
  assert.ok(executed.length >= 1);
  assert.ok(executed.every(label => label === '提交金额50'));
  assert.equal(result.phase, 'achieved');
});

test('授权语义入站: 缺省关，配置门开启后由 buildAutonomyStack 注入', async () => {
  const dir = tempDir();
  put(dir, '001.json', envelope(update(), 'pilot-a'));
  const off: RuntimeDeps = {};
  buildAutonomyStack({ autonomyEnabled: true } as Config, off);
  assert.equal(off.semanticUpdates, undefined);

  const on: RuntimeDeps = { pilotId: 'pilot-a', now: () => NOW };
  buildAutonomyStack({
    autonomyEnabled: true,
    autonomySemanticInboxDir: dir,
    autonomySemanticInboxKeyEnv: 'DSH_SEMANTIC_INBOX_TEST_KEY',
    autonomySemanticInboxSources: 'teamchat,email',
  } as Config, on);
  assert.ok(on.semanticUpdates);
  assert.equal((await on.semanticUpdates.drain('pilot-a')).length, 1);
});
