import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Config } from '../src/config.ts';
import { createNativeText } from '../src/autonomy/nativeText.ts';
import { textGoalMarker, textRequests } from '../src/autonomy/nativeTextSyntax.ts';
import type { PolicyContext } from '../src/autonomy/policyEngine.ts';
import { AutonomyConstitution } from '../src/autonomy/autonomyConstitution.ts';
import type { UiaPerceptionResult } from '../src/autonomy/uiaPerception.ts';
import type { EditInspection } from '../src/physicalExecution/contracts.ts';

const instruction = 'Fill "City" with "Oslo" and fill "Team" with "North"';

function world(names = ['City', 'Team']) {
  const tree: UiaPerceptionResult = {
    windowRect: { x0: 0, y0: 0, x1: 640, y1: 400 },
    elements: [...names, 'Next'].map((label, i) => ({
      source: 'uia', label, role: label === 'Next' ? 'button' : 'input', confidence: 0.98,
      bbox: { x0: 30, x1: 210, y0: 10 + i * 40, y1: 36 + i * 40 },
    })),
  };
  const rows: NonNullable<EditInspection['fields']> = names.map((_, i) =>
    ({ token: String(i).repeat(64), state: 'empty', focused: false }));
  const ports: Parameters<typeof createNativeText>[1] = {
    width: 640, height: 400, windowId: 'win32:12345', budgetMs: 5000,
    confirm: async () => {}, read: async () => tree, inspect: async () => ({ available: true, fields: rows }),
    hit: async (_, y) => {
      const item = tree.elements.find(e => e.bbox.y0 <= y * 400 && y * 400 < e.bbox.y1)!;
      const edit = item.role === 'input';
      return { available: true, enabled: true, name: item.label || undefined,
        classification: edit ? 'text' : 'control', controlType: edit ? 'Edit' : 'Button' };
    },
  };
  const start = async (goal = instruction) => {
    const run = await createNativeText(goal, ports);
    assert.ok(run);
    const ctx = {
      spec: { goal: textGoalMarker, successCriteria: run.plan.steps.map(s => s.criterion) },
      snapshot: { width: 640, height: 400, popups: [] },
    } as unknown as PolicyContext;
    const decide = async () => (await run.decide(ctx)).action;
    return { run, ctx, decide };
  };
  return { start, rows, ports, tree };
}

test('opt-in, bilingual grammar, literal boundaries, and no implicit activation', () => {
  assert.equal((Config as unknown as (o: object) => Config)({}).autonomyNativeText, false);
  assert.deepEqual(textRequests('在「城市」中输入「杭州」，在“部门”里填写“工程部”。'), [
    { label: '城市', expected: '杭州' }, { label: '部门', expected: '工程部' },
  ]);
  assert.deepEqual(textRequests('Type "GlaS" in all lower case letters in the text input.'),
    [{ label: '', expected: 'glas' }]);
  assert.deepEqual(textRequests('Type "z9" in uppercase into "Code".'),
    [{ label: 'Code', expected: 'Z9' }]);
  assert.deepEqual(textRequests('Enter "A and B, Inc." into the "Company" field.'),
    [{ label: 'Company', expected: 'A and B, Inc.' }]);
  for (const s of ['Fill "City" with "x" or "y"', 'Fill "City" with ""', 'Fill "Bank card" with "xx"',
    'Fill "Password" with "xx"', '在「验证码」里填写「12345」', 'Fill "City" with "a\\nb"',
    'Fill "City" with "a\nb"', 'Fill "City" with "a\u202eb"', 'Fill "City" with "bad" and submit',
    'Type "ab" into "Shell"', instruction + ' and fill "City" with "Rome"', 'enter it into the text field',
    'Fill "City" with "' + 'a'.repeat(129) + '"']) assert.equal(textRequests(s), null, s);
});

test('absence, ambiguity, occlusion, duplicate tokens, field contents and unstable preflight prevent a plan', async () => {
  for (const defect of ['missing', 'disabled', 'ocr', 'moved', 'offscreen', 'conflict', 'collision',
    'overlap', 'truncated', 'absent', 'legacy', 'malformed', 'wrongWindow', 'unknown', 'mismatch']) {
    const { rows, tree, ports } = world();
    let n = 0;
    if (defect === 'missing') tree.elements.splice(0, 1);
    if (defect === 'disabled') tree.disabledControls = [tree.elements[1]];
    if (defect === 'ocr') tree.elements[0].source = 'ocr';
    if (defect === 'moved') ports.read = async () => { tree.elements[0].bbox.x0 += ++n; return tree; };
    if (defect === 'offscreen') tree.elements[0].bbox.x0 = -1;
    if (defect === 'conflict') rows[1].state = 'other';
    if (defect === 'collision') rows[1].token = rows[0].token;
    if (defect === 'overlap') tree.elements[1].bbox.y0 = 30;
    if (defect === 'truncated') rows.pop();
    if (defect === 'absent') ports.hit = async () => null;
    if (defect === 'legacy') ports.inspect = async () => { throw new Error('legacy'); };
    if (defect === 'malformed') rows[1].token = '?';
    if (defect === 'wrongWindow') ports.windowId = 'x11:12345';
    if (defect === 'unknown') ports.inspect = async () => ({ available: false, fields: rows });
    if (defect === 'mismatch') ports.inspect = async () => {
      if (++n === 2) rows[1].state = 'matched';
      return { available: true, fields: rows };
    };
    assert.equal(await createNativeText(instruction, ports), null, defect);
  }
});

test('unlabelled request requires a unique anonymous Edit including disabled alternatives', async () => {
  const goal = 'Enter "Andy" into the text field.';
  assert.ok(await createNativeText(goal, world(['']).ports));
  for (const names of [['Named'], ['', 'City'], ['', '']]) {
    assert.equal(await createNativeText(goal, world(names).ports), null);
  }
});

test('a private input cannot be obtained outside dispatch or proven by a generic progress receipt', async () => {
  for (const defect of ['missing receipt', 'missing dispatch', 'missing read', 'wrong token', 'wrong action', 'none']) {
    const { rows, start } = world();
    const { run, decide } = await start();
    const action = await decide();
    assert.equal(action.kind, 'type');
    assert.throws(() => run.input());
    assert.doesNotMatch(JSON.stringify([action, run.plan, run.report()]), /Oslo|North|0{64}/);
    if (defect === 'wrong action') action.payload!.text = 'other';
    const result = await run.execute(action, async () => {
      assert.notEqual(defect, 'wrong action');
      assert.equal(run.input().text, 'Oslo');
      rows[0].focused = true;
      assert.equal(await run.guard(true), 'win32:12345');
      if (defect !== 'missing read') rows[0].state = 'matched';
      if (defect === 'wrong token') rows[0].token = '3'.repeat(64);
      run.acknowledge(defect !== 'missing receipt');
      return { outcome: 'progress', physicalDispatches: defect === 'missing dispatch' ? 0 : 1 };
    });
    assert.equal(result.outcome, defect === 'none' ? 'progress' : 'error');
    assert.equal(run.proves(0, 'FIELD STATE #1'), defect === 'none');
    assert.equal(run.proves(1, 'FIELD STATE #2'), false);
    assert.throws(() => run.input());
    if (defect === 'none') {
      rows[0].state = 'empty';
      await run.review();
      assert.equal(run.proves(0, 'FIELD STATE #1'), false);
    }
  }
});

test('the original literal participates in host risk classification without being stored in the action', async () => {
  const { run, decide } = await world().start();
  const action = await decide();
  const constitution = run.constitution(new AutonomyConstitution({ forbiddenKeywords: ['Oslo'] }));
  const result = constitution.check(action, { stepsTaken: 0, consecutiveNoEffect: 0 });
  assert.ok(result.requiresApproval || !result.allowed);
  assert.doesNotMatch(JSON.stringify(action), /Oslo/);
});

test('each of 256 eight-field masks emits only required writes and verifies all fields', async () => {
  const names = Array.from({ length: 8 }, (_, i) => 'Column' + i);
  const goal = names.map(name => 'Fill "' + name + '" with "Text"').join(' and ');
  for (let mask = 0; mask < 256; mask++) {
    const { start, rows } = world(names);
    rows.forEach((r, i) => { if (mask & 1 << i) r.state = 'matched'; });
    const needed = rows.filter(r => r.state === 'empty').length;
    const { run, decide } = await start(goal);
    for (const [i, row] of rows.entries()) {
      const action = await decide();
      assert.equal(action.kind, row.state === 'matched' ? 'inspect' : 'type');
      const outcome = await run.execute(action, async () => {
        assert.equal(run.input().token, rows[i].token);
        run.acknowledge(true);
        row.state = 'matched';
        return { outcome: 'progress', physicalDispatches: 1 };
      });
      assert.equal(outcome.criteriaEvidence?.[0].index, i);
    }
    assert.equal(run.report().writes, needed);
    assert.equal(run.report().complete, true);
  }
});

test('terminal button is explicit, separately authorized, single-use and bound to all final field values', async () => {
  for (const defect of ['drift', 'omitted guard', 'no effect', 'none']) {
    const { rows, start } = world();
    rows.forEach(r => { r.state = 'matched'; });
    const { run, decide } = await start(instruction + ' then press "Next"');
    const first = await decide();
    assert.equal(run.constitution(new AutonomyConstitution({ allowAutonomousTiers: ['benign'] })).check(
      first, { stepsTaken: 0, consecutiveNoEffect: 0 }).requiresApproval, true);
    await run.execute(first, async () => assert.fail());
    await run.execute(await decide(), async () => assert.fail());
    const click = await decide();
    assert.equal(click.kind, 'click');
    assert.equal(click.riskTier, 'sensitive');
    let sends = 0;
    const result = await run.execute(click, async () => {
      if (defect === 'drift') rows[1].state = 'other';
      if (defect !== 'omitted guard') {
        await run.issue(click.payload?.criterion);
        await assert.rejects(run.issue(click.payload?.criterion));
      }
      sends++;
      return { outcome: defect === 'no effect' ? 'no_effect' : 'progress', physicalDispatches: 1 };
    });
    assert.equal(result.outcome, defect === 'none' ? 'progress' : 'error');
    assert.equal(run.report().complete, defect === 'none');
    assert.equal(sends, defect === 'drift' ? 0 : 1);
  }
});
