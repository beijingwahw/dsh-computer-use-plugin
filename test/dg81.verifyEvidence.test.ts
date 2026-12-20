// test/dg81.verifyEvidence.test.ts
// D-G81：verifyCore evalFileLike PASS 路径证据保真执法册。
// 旧病灶：PASS 回执只落 stat raw —— contains/containsRegex/sha256 谓词命中所采集的
// 内容/哈希观察被丢弃（仅 FAIL 路径落内容证据）⇒ 回放重判被迫字节精确重构。
// 修法纯加法：判定逻辑零改动，PASS 回执 raw 累积已采集的内容/哈希观察 ⇒ receipt-entailed。
// 加载策略同 w2bench：非字面量动态 import 挂载 bench/*.mjs（tsc 不解析 .mjs）。
import { test } from 'node:test';
import assert from 'node:assert/strict';

const load = (p: string): Promise<any> => import(p);
const benchUrl = (f: string): string => new URL(`../bench/${f}`, import.meta.url).href;
const verifyCore = await load(benchUrl('verifyCore.mjs'));

// 受控事实源：stat/readFileHead/sha256 各带可辨识 raw，便于断言证据是否随 PASS 落盘。
const PATH = '/fake/probe.txt';
const HEAD_TEXT = 'hello MARKER-ALPHA world';
const HASH = 'a1b2c3d4e5f6';
function world(overrides: any = {}) {
  return verifyCore.createMockWorld({
    stat: async () => ({ ok: true, exists: true, isFile: true, isDir: false, size: 42, raw: `stat ${PATH}: size=42 file=true` }),
    readFileHead: async () => ({ ok: true, text: HEAD_TEXT, raw: `read ${PATH} (42B, head ${HEAD_TEXT.length}B): ${HEAD_TEXT}` }),
    sha256: async () => ({ ok: true, hex: HASH, raw: `sha256 ${PATH}: ${HASH}` }),
    ...overrides,
  });
}

test('D-G81 a: contains 谓词 PASS 回执含内容证据（非仅 stat）', async () => {
  const r = await verifyCore.evaluateCheck({ kind: 'fileExists', path: PATH, contains: 'marker-alpha' }, world());
  assert.equal(r.status, 'pass');
  assert.ok(r.raw.includes('MARKER-ALPHA'), `PASS 回执须含命中内容头（得 ${r.raw}）`);
  assert.ok(r.raw.includes('read '), 'PASS 回执须含 readFileHead 观察');
});

test('D-G81 b: containsRegex 谓词 PASS 回执含内容证据', async () => {
  const r = await verifyCore.evaluateCheck({ kind: 'fileExists', path: PATH, containsRegex: 'MARKER-[A-Z]+' }, world());
  assert.equal(r.status, 'pass');
  assert.ok(r.raw.includes('MARKER-ALPHA'), `PASS 回执须含命中内容头（得 ${r.raw}）`);
});

test('D-G81 c: sha256 谓词 PASS 回执含哈希证据', async () => {
  const r = await verifyCore.evaluateCheck({ kind: 'fileExists', path: PATH, sha256: HASH }, world());
  assert.equal(r.status, 'pass');
  assert.ok(r.raw.includes(HASH), `PASS 回执须含命中哈希（得 ${r.raw}）`);
  assert.ok(r.raw.includes('sha256 '), 'PASS 回执须含 sha256 观察');
});

test('D-G81 d: contains+sha256 复合 PASS 回执两类证据俱在', async () => {
  const r = await verifyCore.evaluateCheck({ kind: 'fileExists', path: PATH, contains: 'marker-alpha', sha256: HASH }, world());
  assert.equal(r.status, 'pass');
  assert.ok(r.raw.includes('MARKER-ALPHA'), '内容证据在场');
  assert.ok(r.raw.includes(HASH), '哈希证据在场');
});

test('D-G81 e: 纯 fileExists PASS（无内容谓词）回执仍为 stat 观察（未采集 ⇒ 不凭空生证据）', async () => {
  const r = await verifyCore.evaluateCheck({ kind: 'fileExists', path: PATH }, world());
  assert.equal(r.status, 'pass');
  assert.ok(r.raw.includes('stat '), 'stat 观察在场');
  assert.ok(!r.raw.includes('MARKER-ALPHA'), '未采集内容 ⇒ 回执不得含内容头');
});

test('D-G81 f: FAIL 路径证据保真零回归（contains 未命中仍落内容头）', async () => {
  const r = await verifyCore.evaluateCheck({ kind: 'fileExists', path: PATH, contains: 'absent-token' }, world());
  assert.equal(r.status, 'fail');
  assert.ok(r.raw.includes('MARKER-ALPHA'), 'FAIL 回执仍含内容头（既有行为不变）');
});

test('D-G81 g: 判定逻辑零改动 —— 证据保真不改 pass/fail（anti-cheat 守卫）', async () => {
  const w = world();
  const passR = await verifyCore.evaluateVerify({ checks: [{ kind: 'fileExists', path: PATH, contains: 'marker-alpha', sha256: HASH }] }, w);
  assert.equal(passR.pass, true);
  assert.equal(passR.counts.pass, 1);
  const failR = await verifyCore.evaluateVerify({ checks: [{ kind: 'fileExists', path: PATH, sha256: 'deadbeef' }] }, w);
  assert.equal(failR.pass, false);
  assert.equal(failR.counts.fail, 1);
});