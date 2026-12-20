import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { canonicalDigest, textDigest } from '../src/contentDigest';
import { canonicalJson } from '../src/dialects/canonical';
import { isPlainRecord, isRecord, exactKeys, keyMatcher, validDigest } from '../src/dialects/recordShape';
import { boundedInteger, clampUnit, finiteOr, isFiniteNumber, isUnit, positiveLimit, safeCount } from '../src/dialects/numbers';
import { compareText } from '../src/dialects/textOrder';
import { hasEvidenceRefFields, hasActionFields, hasSignatureFields } from '../src/evidenceFields';
import * as ledger from '../src/autonomy/invocationCommon';
import * as identity from '../src/autonomy/runtimeActionIdentity';

test('structured and raw digests preserve byte domains and the existing canonical encoding', () => {
  const shared = { b: 1, a: '甲', missing: undefined };
  const cycle: unknown[] = [];
  cycle.push(cycle);
  const expected = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');
  for (const item of [shared, { a: '甲', b: 1 }, [shared, shared], cycle, undefined, null, 'abc', -0, 18, '\ud800']) {
    assert.equal(canonicalDigest(item), expected(canonicalJson(item)));
    if (typeof item === 'string') assert.equal(textDigest(item), expected(item));
  }
  assert.notEqual(textDigest('abc'), canonicalDigest('abc'));
  assert.equal(identity.digestOf, canonicalDigest);
  assert.equal(identity.textDigestOf, textDigest);
  const before = canonicalDigest(shared);
  shared.b++;
  assert.notEqual(before, canonicalDigest(shared));
  assert.throws(() => canonicalDigest(1n), TypeError);
  assert.throws(() => canonicalDigest({ get x() { throw Error('read rejected'); } }), /read rejected/);
});

test('the ordinary record check and the strict ledger check are distinct', () => {
  assert.equal(ledger.isRecord, isPlainRecord);
  for (const bad of [null, undefined, NaN, 0, '', false, [], () => true]) {
    assert.equal(isRecord(bad), false);
    assert.equal(isPlainRecord(bad), false);
  }
  const custom = Object.create({ inherited: true });
  assert.equal(isPlainRecord({}), true);
  assert.equal(isPlainRecord(Object.create(null)), true);
  assert.equal(isPlainRecord(custom), false);
  assert.equal(isRecord(custom), true);
  assert.equal(exactKeys(custom, []), true);
  const keys = ['one', 'two', 'two'];
  const compiled = keyMatcher(keys);
  keys.push('extra');
  assert.equal(compiled({ two: 2, one: 1 }), true);
  assert.equal(exactKeys({ two: 2, one: 1 }, keys), false);
  assert.equal(compiled({ two: 2, bad: 1 }), false);
  assert.equal(exactKeys({ two: 2 }, ['two', 'two']), true);
  let calls = 0;
  assert.ok(compiled({ one: 1, get two() { calls++; return 2; } }));
  assert.equal(calls, 0);
  assert.equal(validDigest('f'.repeat(64)), true);
  for (const bad of [null, 7, 'F'.repeat(64), 'a'.repeat(63), 'z'.repeat(64)]) assert.equal(validDigest(bad), false);
});

test('fixed field sets keep rejecting extras and substitutions', () => {
  for (const [allows, keys] of [
    [hasSignatureFields, ['publicKey','signature']],
    [hasActionFields, ['surface','kind','targetDigest','payloadDigest','sessionDigest']],
    [hasEvidenceRefFields, ['nodeDigest','nodeId','kind','relation','at','expiredAsOf','status']],
  ] as const) {
    const record = Object.fromEntries(keys.map(k => [k, null]));
    assert.ok(allows(record));
    assert.equal(allows({ ...record, extra:true }), false);
    for (const remove of keys) {
      const replaced = { ...record, other:null } as Record<string,unknown>;
      delete replaced[remove];
      assert.equal(allows(replaced), false);
    }
  }
});

test('boundaries, fallback semantics and UTF-16 ordering are stable', () => {
  for (const n of [null, undefined, '2', {}, NaN, Infinity, -Infinity, -1, 1.2, -0, 0, 1, 11, Number.MAX_SAFE_INTEGER, 2 ** 54]) {
    const valid = typeof n === 'number' && Number.isFinite(n);
    assert.equal(isFiniteNumber(n), valid);
    assert.equal(safeCount(n), valid && Number.isSafeInteger(n) && n >= 0);
    assert.equal(isUnit(n), valid && n >= 0 && n <= 1);
    assert.equal(finiteOr(n, -1), valid ? n : -1);
    assert.equal(positiveLimit(n, 0, 10), valid ? Math.min(10,Math.max(1,Math.floor(n))) : 0);
    assert.equal(boundedInteger(n, -1, 2, 5), valid ? Math.min(5,Math.max(2,Math.floor(n))) : -1);
    if (typeof n === 'number') assert.equal(clampUnit(n), Math.max(0,Math.min(1,n)));
  }
  const names = ['x', 'x2', 'x10', '中', 'X', '😀', '\ufffd', 'x'];
  assert.deepEqual([...names].sort(compareText), [...names].sort());
  assert.equal(compareText('a','a'), 0);
});
