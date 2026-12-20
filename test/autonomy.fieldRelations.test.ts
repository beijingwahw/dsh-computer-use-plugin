import { test } from 'node:test';
import assert from 'node:assert/strict';
import { alignFields } from '../src/autonomy/fieldRelations.ts';
import { fieldLayoutFromTree, fieldWindowRect, normalizeUiaPerceptionPayload, uiaElementsFromTree } from '../src/autonomy/uiaPerception.ts';
import { createNativeText, matchesEditHit } from '../src/autonomy/nativeText.ts';
import { textRequests, textGoalMarker } from '../src/autonomy/nativeTextSyntax.ts';
import type { UIElement, EditTarget } from '../src/physicalExecution/contracts.ts';
import type { PolicyContext } from '../src/autonomy/policyEngine.ts';

const box = (x0: number, y0: number, width = 48, height = 20) => ({ x0, y0, x1: x0+width, y1: y0+height });

test('native text only adopts an enabled scoped Pane matching an independent primary HWND rectangle', async () => {
  const id = 'win32:357';
  const win = { window_id: id, surface: 'host:0', title: null, rect: { x: 10, y: 10, width: 60, height: 60 } };
  const pane: UIElement = { source: 'L1-tree', name: '', role: 'pane', state: 'enabled',
    rect: { x: .1, y: .1, width: .6, height: .6 } };
  const window = { ...pane, role: 'window' };
  const t = { elements: [pane, window], funnel_depth: 'L1' as const, l3_invoked: false, fault: null, captured_at: 1 };
  const reject = async () => { throw new Error('unavailable'); };
  const check = (tree = t, windows = [win], key = id) => fieldWindowRect(tree, 100, 100, key,
    async () => ({ method: 'native', windows }));
  assert.deepEqual(await check(), box(10, 10, 60, 60));
  assert.deepEqual(await fieldWindowRect({ ...t, elements: [window] }, 100, 100, id, reject), await check());
  assert.equal(await fieldWindowRect(t, 100, 100, id, reject), null);
  for (const windows of [[], [win, win], [{ ...win, window_id: 'win32:99' }],
    [{ ...win, surface: 'host:1' }], [{ ...win, rect: { ...win.rect, width: 59 } }]]) {
    assert.equal(await check(t, windows), null);
  }
  assert.equal(await check(t, [win], 'other'), null);
  assert.equal(await check({ ...t, l3_invoked: true }), null);
  assert.equal(await check({ ...t, elements: [] }), null);
  for (const root of [{ ...pane, state: 'disabled' as const }, { ...pane, role: 'group' },
    { ...pane, rect: { ...pane.rect, x: -1 } }]) {
    assert.equal(await check({ ...t, elements: [root, window] }), null);
  }
});

test('reciprocal matches survive scaling, translation and reversal of both input lists', () => {
  for (const s of [.75, 1, 1.25, 1.5, 2, 3]) {
    for (const n of [1, 3, 10, 37]) {
      const labels = Array.from({ length: n }, (_, i) => box(10, 10+40*i*s, 52*s, 18*s));
      const edits = labels.map((b, i) => box(10+80*s, b.y0-3*s, (i+1)*89*s, 24*s)).reverse();
      for (const list of [labels, [...labels].reverse()]) {
        const matches = alignFields(list, edits);
        assert.equal(matches.length, n);
        for (const p of matches) {
          assert.equal(p.side, 'right');
          assert.equal(list[p.label].y0 - 3*s, edits[p.edit].y0);
        }
      }
    }
  }
});

test('ties, unclear direction, reverse captions, degenerate or excessive graphs do not force an assignment', () => {
  const label = box(100, 100);
  const right = box(160, 100);
  const below = box(100, 124);
  assert.deepEqual(alignFields([label], [right, right]), []);
  assert.deepEqual(alignFields([label, label], [right]), []);
  assert.deepEqual(alignFields([label], [below, right]), []);
  assert.deepEqual(alignFields([label], [right], 'below'), []);
  const vertical = [box(100, 74), below];
  assert.deepEqual(alignFields([label], vertical), []);
  assert.equal(alignFields([label], vertical, 'below')[0].edit, 1);
  assert.deepEqual(alignFields([box(-1, 50)], [right]), []);
  assert.deepEqual(alignFields([label], [box(NaN, 35)]), []);
  assert.deepEqual(alignFields([label], [box(160, 100, 0)]), []);
  assert.deepEqual(alignFields([label], []), []);
  assert.deepEqual(alignFields([label], Array(513).fill(right)), []);
  assert.deepEqual(alignFields(Array(1000).fill(label), Array(110).fill(right)), []);
});

test('spatial syntax consumes a complete instruction and cannot turn a screen label into an action', () => {
  assert.deepEqual(textRequests('在「城市」右侧的输入框中输入「杭州」，在「社区」下方输入框填写「西湖」'), [
    { label: '城市', expected: '杭州', side: 'right' }, { label: '社区', expected: '西湖', side: 'below' },
  ]);
  assert.deepEqual(textRequests('Fill the text field to the right of "City" with "Oslo"'),
    [{ label: 'City', expected: 'Oslo', side: 'right' }]);
  assert.deepEqual(textRequests('Fill field below "Team" with "High"'),
    [{ label: 'Team', expected: 'High', side: 'below' }]);
  for (const s of ['Fill field near "City" with "X"', 'Fill field below "Password" with "X"',
    'Fill field right of "Team" with "X" and continue', '在「密码」右侧的输入框中输入「北京」']) {
    assert.equal(textRequests(s), null);
  }
});

const explicit = 'Fill the field right of "City" with "Oslo"';
function make() {
  const raw: UIElement[] = [
    { role: 'text', source: 'L1-tree', state: 'enabled', name: 'City:', rect: { x: .1, y: .1, width: .15, height: .05 } },
    { role: 'edit', source: 'L1-tree', state: 'enabled', name: '', rect: { x: .3, y: .1, width: .5, height: .05 } },
  ];
  const read = () => normalizeUiaPerceptionPayload({
    elements: uiaElementsFromTree(raw, 400, 400), disabledControls: uiaElementsFromTree(raw, 400, 400, true),
    windowRect: box(0, 0, 400, 400), fieldLayout: fieldLayoutFromTree(raw, 400, 400),
  });
  const captures: EditTarget[][] = [];
  const ports: Parameters<typeof createNativeText>[1] = {
    read: async () => read(), confirm: async () => {}, width: 400, height: 400, layout: 'execute',
    windowId: 'win32:901', budgetMs: 5000,
    inspect: async (_id, targets) => {
      captures.push(targets);
      return { available: true, fields: [{ token: 'f'.repeat(64), state: 'empty', focused: false }] };
    },
    hit: async x => ({ available: true, enabled: true, controlType: x < .25 ? 'Text' : 'Edit',
      name: x < .25 ? 'City:' : undefined, classification: 'text' }),
  };
  return { raw, read, ports, captures };
}

test('projected labels stay outside action candidates, with no OCR or Document fallback', async () => {
  const { raw, ports, read, captures } = make();
  const tree = read()!;
  assert.equal(tree.elements.length, 1);
  assert.equal(tree.fieldLayout?.labels.length, 1);
  assert.equal(tree.fieldLayout?.edits[0].name, '');
  const session = await createNativeText(explicit, ports);
  assert.ok(session);
  assert.equal(session.plan.steps[0].field, 'City');
  assert.equal(session.plan.steps[0].position, 'right');
  assert.equal(session.plan.steps[0].inferred, false);
  assert.equal(captures.length, 2);
  assert.deepEqual(captures[0], [{ label: '', expected: 'Oslo', box: [120,40,320,60],
    anchor: { label: 'City:', side: 'right', box: [40,40,100,60] } }]);
  assert.ok(matchesEditHit(await ports.hit(.5,.1), ''));
  raw[1].role = 'document';
  assert.equal(read()!.fieldLayout?.edits.length, 0);
  assert.equal(await createNativeText(explicit, ports), null);
  raw[1].role = 'edit';
  raw[0].source = 'L2-ocr';
  assert.equal(read()?.fieldLayout, undefined);
  assert.equal(await createNativeText(explicit, ports), null);
});

test('inferred label positions are strictly preview-only, even with an injected dispatch callback', async () => {
  const { ports } = make();
  const goal = 'Fill "City" with "Oslo"';
  assert.equal(await createNativeText(goal, ports), null);
  const session = await createNativeText(goal, { ...ports, layout: 'preview' });
  assert.ok(session);
  assert.equal(session.plan.steps[0].inferred, true);
  const decision = await session.decide({} as PolicyContext);
  assert.equal(decision.action.kind, 'escalate');
  const result = await session.execute(decision.action, async () => assert.fail('must never dispatch'));
  assert.equal(result.outcome, 'error');
});

test('disabled, duplicate, conflicting, missing or mismatched labels stop before comparison', async () => {
  for (const error of ['label', 'edit', 'duplicate', 'mismatch', 'renamed', 'hidden', 'offscreen', 'unstable', 'unnamed']) {
    const { raw, ports, captures, read } = make();
    if (error === 'label') raw[0].state = 'disabled';
    if (error === 'edit') raw[1].state = 'disabled';
    if (error === 'duplicate') raw.push({ ...raw[0], name: 'City' });
    if (error === 'mismatch') ports.hit = async () => null;
    if (error === 'renamed') raw[1].name = 'Other';
    if (error === 'unnamed') raw[0].name = '';
    if (error === 'hidden') raw[0].rect.width = 0;
    if (error === 'offscreen') raw[0].rect.y = .7;
    if (error === 'unstable') {
      ports.read = async () => {
        const tree = read();
        raw[0].rect.x += .005;
        return tree;
      };
    }
    assert.equal(await createNativeText(explicit, ports), null, error);
    assert.equal(captures.length, 0);
  }
});

test('a queued action loses authority if its static label changes while the Edit rectangle remains stable', async () => {
  const { raw, ports } = make();
  const session = await createNativeText(explicit, ports);
  assert.ok(session);
  const ctx = { spec: { goal: textGoalMarker, successCriteria: session.plan.steps.map(s => s.criterion) },
    snapshot: { width: 400, height: 400, popups: [] } } as unknown as PolicyContext;
  const { action } = await session.decide(ctx);
  assert.equal(action.target?.label, 'City');
  const result = await session.execute(action, async () => {
    assert.equal(session.input().anchor?.label, 'City:');
    raw[0].name = 'Town';
    await session.guard(false);
    assert.fail('late action');
  });
  assert.equal(result.outcome, 'error');
  assert.equal(session.report().writes, 0);
});
