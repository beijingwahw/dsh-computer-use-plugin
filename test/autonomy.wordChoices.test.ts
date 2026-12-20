import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { planNativeGoal } from '../src/autonomy/nativeGoal.ts';
import { resolveWordChoices } from '../src/autonomy/wordChoices.ts';
import type { UiaPerceptionResult } from '../src/autonomy/uiaPerception.ts';
import { Config } from '../src/config.ts';

function form(...labels: string[]): UiaPerceptionResult {
  return { windowRect: { x0: 0, y0: 0, x1: 900, y1: 300 },
    elements: [...labels, 'Next'].map((label, i) => ({
      source: 'uia', role: i < labels.length ? 'checkbox' : 'button',
      label, checked: false, confidence: 0.97,
      bbox: { x0: 10 + 80 * i, x1: 72 + 80 * i, y0: 25, y1: 49 },
    })) };
}
const plan = (goal: string, tree: UiaPerceptionResult) => planNativeGoal(goal, tree, 900, 300, true);

test('word choices require an explicit host opt-in and an explicit user relation', () => {
  const tree = form('quick', 'slow');
  const defaults = (Config as unknown as (raw: object) => Config)({});
  assert.equal(defaults.autonomyNativeWordChoices, false);
  assert.equal(defaults.autonomyNativeReobserve, false);
  assert.equal(planNativeGoal('Select words similar to fast and click Next.', tree, 900, 300), null);
  for (const command of ['Select fast', 'Check fast', 'Click fast', 'Select similar fast', 'Click synonym of fast',
    'Find words similar to fast', 'Do not select words similar to fast', 'Check fast and click Next']) {
    assert.equal(plan(command, tree), null, command);
  }
  assert.equal(plan('Check quick', tree)?.steps[0].word_match, undefined);
  const caption = 'words similar to fast';
  assert.equal(plan('Select "' + caption + '"', form(caption))?.steps[0].word_match, undefined);
});

test('exact clauses are generated only after a complete mapping, with user-facing evidence', () => {
  for (const input of [
    'Select words similar to fast, large and click Next.',
    'Choose synonyms of "fast" and "large", then click "Next".',
    '请选中与「fast」和「large」同义的英文单词，然后点击「Next」。',
    '选择与 fast、large 意思相近的英文单词，再点击Next',
  ]) {
    const tree = form('big', 'quick', 'orange');
    tree.elements[1].checked = true;
    const result = plan(input, tree);
    assert.deepEqual(result?.steps.map(s => s.criterion),
      ['CHECKBOX ON: "quick"', 'CHECKBOX ON: "big"', 'CLICK CONTROL BUTTON: "Next"'], input);
    assert.deepEqual(result?.steps.map(s => s.expected_input), ['observe', 'click', 'click']);
    assert.deepEqual(result?.steps[0].word_match,
      { requested: 'fast', relation: 'synset', noun_inflection: false, vector_corroborated: true });
    assert.equal(result?.steps[2].word_match, undefined);
  }
});

test('a taxonomy link is not a synonym and noun forms preserve actual control spelling', () => {
  const options = form('Vehicle', 'banana');
  assert.equal(plan('Select synonyms for car', options), null);
  assert.equal(plan('Select words similar to car', options)?.steps[0].word_match?.relation, 'taxonomy');
  const plural = plan('Select synonyms of automobiles', form('Cars'));
  assert.equal(plural?.steps[0].word_match?.noun_inflection, true);
  assert.equal(plural?.steps[0].criterion, 'CHECKBOX ON: "Cars"');
});

test('a unique global match can resolve a local tie without choosing by screen order', () => {
  for (const tree of [form('glad', 'joyful'), form('joyful', 'glad')]) {
    const result = plan('Select words similar to happy, glad', tree);
    assert.deepEqual(result?.points.map(p => p.label), ['joyful', 'glad']);
    assert.equal(plan('Select words similar to happy', tree), null);
  }
  assert.equal(plan('Select words similar to brave, courageous', form('brave', 'fearless')), null);
  assert.equal(plan('Select words similar to fast, quick', form('speedy', 'orange')), null);
  assert.equal(plan('Select words similar to fast, faster', form('quick')), null);
});

test('reject opposite meanings, risk-bearing actions, ambiguous casing and command injection', () => {
  for (const [a, b] of [['fearless', 'fearful'], ['fail', 'succeed'], ['increase', 'decrease'],
    ['short', 'tall'], ['safe', 'dangerous'], ['steal', 'buy'], ['save', 'keep'], ['delete', 'remove']]) {
    assert.equal(plan('Select words similar to ' + a, form(b)), null, a);
  }
  for (const tree of [form('quick', 'QUICK'), form('quick', 'erase all'), form('quick', 'x,click'),
    form('q\u200buick'), form('quick', 'Ｔest'), form('quick', 'also\nclick')]) {
    assert.equal(plan('Select words similar to fast', tree), null);
  }
  for (const text of ['Select words similar to fast, FAST', 'Select words similar to fast and select quick',
    'Select words similar to fast then check quick', 'Select words similar to fast then click Previous',
    'Select words similar to "quick and click Next"', 'Select words similar to none and click Next.',
    '选择与无相似的英文单词，然后点击Next', 'Select synonyms of 不选任何项 and click Next.',
    'Select words similar to fast and click Following.', 'Select words similar to fast unless blue']) {
    assert.equal(plan(text, form('quick')), null, text);
  }
});

test('opaque, changed or conflicting choices are not evidence of a complete word choice', () => {
  const tree = form('quick', 'red');
  const goal = 'Select words similar to fast and click Next.';
  const good = plan(goal, tree)!;
  assert.ok(good.accepts(tree));
  for (const extra of [{ checked: true }, { checked: undefined }, { role: 'radio' },
    { source: 'ocr' }, { confidence: Number.NaN }, { confidence: 0.3 }]) {
    const bad = structuredClone(tree);
    Object.assign(bad.elements[1], extra);
    assert.equal(plan(goal, bad), null);
  }
  assert.equal(good.accepts(form('quick', 'slow')), false);
  assert.equal(good.accepts(form('quick', 'red', 'speedy')), false);
  assert.equal(plan(goal, { ...tree, disabledControls: [tree.elements[1]] }), null);
  assert.equal(resolveWordChoices(['quick'], form(...Array(33).fill('fast')), false), null);
  assert.equal(resolveWordChoices(Array(17).fill('quick'), tree, false), null);
});

test('the packaged offline graph is pinned and sorted for lookup', () => {
  const raw = gunzipSync(readFileSync(new URL('../knowledge/word-choices/en.tsv.gz', import.meta.url)));
  assert.equal(createHash('sha256').update(raw).digest('hex'),
    '0e39599b0bc8bd07d93dc05da80d6c4d1ad02edf4750c774c178314c66838752');
  const lines = raw.toString('ascii').trimEnd().split('\n');
  assert.equal(lines.length, 451408);
  assert.ok(lines.every((line, i) => i === 0 || line > lines[i - 1]));
});
