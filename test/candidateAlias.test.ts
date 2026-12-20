import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeCandidateLabel,
  parseCandidateAliasGroupsJson,
  resolveCandidateAliases,
} from '../src/vlm/candidateAlias.ts';

test('candidate alias: normalizes NFKC, case, and whitespace without fuzzy matching', () => {
  assert.equal(normalizeCandidateLabel('  ＳＡＶＥ   AS  '), 'save as');
  const resolution = resolveCandidateAliases(['Save'], [{ canonical: 'Save', aliases: ['Store'] }]);
  assert.equal(resolution.resolve('ＳＴＯＲＥ'), 'save');
  assert.equal(resolution.resolve('Sve'), 'sve');
  assert.equal(resolution.matches('Sve'), false);
});

test('candidate alias: candidate aliases resolve to canonical allowed keys while raw labels stay unchanged', () => {
  const resolution = resolveCandidateAliases(['Store'], [{ canonical: 'Save', aliases: ['Store', 'Persist'] }]);
  assert.equal(resolution.report.applied, true);
  assert.equal(resolution.report.groupCount, 1);
  assert.equal(resolution.report.aliasCount, 2);
  assert.equal(resolution.report.resolvedCandidateCount, 1);
  assert.deepEqual([...resolution.allowedKeys], ['save']);
  assert.equal(resolution.matches('Save'), true);
  assert.equal(resolution.matches('Persist'), true);
  assert.equal(resolution.matches('Other'), false);
  assert.doesNotMatch(JSON.stringify(resolution.report), /Save|Store|Persist/);
});

test('candidate alias: unknown candidates retain exact normalized fallback', () => {
  const resolution = resolveCandidateAliases(['Owner'], [{ canonical: 'Save', aliases: ['Store'] }]);
  assert.equal(resolution.report.resolvedCandidateCount, 0);
  assert.equal(resolution.matches(' OWNER '), true);
  assert.equal(resolution.matches('Save'), false);
});

test('candidate alias: cross-group conflicts disable alias application and preserve exact fallback', () => {
  const resolution = resolveCandidateAliases(['Save'], [
    { canonical: 'Save', aliases: ['Shared'] },
    { canonical: 'Export', aliases: ['Shared'] },
  ]);
  assert.equal(resolution.report.applied, false);
  assert.equal(resolution.report.groupCount, 2);
  assert.equal(resolution.report.aliasCount, 2);
  assert.equal(resolution.matches('Save'), true);
  assert.equal(resolution.matches('Shared'), false);
});

test('candidate alias: malformed groups and over-capacity input fail soft', () => {
  const invalid = resolveCandidateAliases(['Save'], [{ canonical: '', aliases: ['Store'] }]);
  assert.equal(invalid.report.applied, false);
  assert.equal(invalid.matches('Save'), true);
  const tooMany = resolveCandidateAliases(['Save'], Array.from({ length: 65 }, (_, index) => ({ canonical: `C${index}`, aliases: [] })));
  assert.equal(tooMany.report.applied, false);
  assert.equal(tooMany.report.groupCount, 0);
});

test('candidate alias: JSON parser is strict, bounded, and empty preserves legacy behavior', () => {
  assert.deepEqual(parseCandidateAliasGroupsJson(''), { ok: true, groups: [] });
  assert.deepEqual(parseCandidateAliasGroupsJson('[{"canonical":"Save","aliases":["Store"]}]'), {
    ok: true,
    groups: [{ canonical: 'save', aliases: ['store'] }],
  });
  assert.deepEqual(parseCandidateAliasGroupsJson('{bad'), { ok: false, error: 'invalid-json' });
  assert.deepEqual(parseCandidateAliasGroupsJson('[{"canonical":"Save","aliases":"Store"}]'), { ok: false, error: 'invalid-shape' });
});

test('candidate alias: report digest is deterministic and secret-safe', () => {
  const groups = [{ canonical: 'Save', aliases: ['Store'] }];
  const first = resolveCandidateAliases(['Save'], groups).report;
  const second = resolveCandidateAliases(['Save'], groups).report;
  assert.deepEqual(first, second);
  assert.match(first.digest, /^[0-9a-f]{64}$/);
  assert.doesNotMatch(JSON.stringify(first), /Save|Store/);
});
