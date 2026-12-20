import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Config } from '../src/config.ts';
import { createNativeTransfer, transferBindings } from '../src/autonomy/nativeTransfer.ts';
import type { UiaPerceptionResult } from '../src/autonomy/uiaPerception.ts';
import type { ListWindowsResult, UiTreeResult } from '../src/physicalExecution/contracts.ts';
import type { PolicyAction } from '../src/autonomy/policyEngine.ts';

const goal = 'Copy checkbox "Mono" to "Sound" and sync tab "Inbox" to checkbox "Mail".';
const bindings = transferBindings(goal)!;
const request = { source: 'tree', windowId: 'win32:1', deepL1: true, funnelCeiling: 'L1' };

function fixture() {
  const list: ListWindowsResult = { method: 'native', windows: [1, 2].map(i => ({
    title: 'Fixture ' + i, process_id: 101 + i, window_id: 'win32:' + i, surface: 'host:0',
    rect: { x: 0, y: 0, width: 500, height: 300 },
  })) };
  const raw: UiTreeResult = {
    elements: [
      { source: 'L1-tree', role: 'pane', name: 'Fixture 1', rect: { x: 0, y: 0, width: 1, height: 1 } },
      { source: 'L1-tree', role: 'checkbox', name: 'Mono', state: 'checked',
        rect: { x: 0.1, y: 0.1, width: 0.2, height: 0.1 } },
      { source: 'L1-tree', role: 'tabitem', name: 'Inbox', selected: false,
        rect: { x: 0.1, y: 0.4, width: 0.2, height: 0.1 } },
    ],
    funnel_depth: 'L1', fault: null, captured_at: 10, l3_invoked: false,
  };
  const tree: UiaPerceptionResult = {
    windowRect: { x0: 0, y0: 0, x1: 500, y1: 300 },
    elements: ['Sound', 'Mail', 'Spare'].map((label, i) => ({
      label, role: 'checkbox', source: 'uia', confidence: 0.98, checked: i !== 0,
      bbox: { x0: 21, y0: 22 + 50 * i, x1: 81, y1: 52 + 50 * i },
    })),
  };
  const state = { list, raw, tree, hits: 0, deny: false, change: false, lost: false, calls: 0 };
  const ports = {
    width: 500, height: 300, budgetMs: 5000,
    inventory: async () => list,
    confirm: async () => { if (state.lost) throw new Error('lost'); },
    source: async (args: unknown) => { assert.deepEqual(args, request); state.calls++; return raw; },
    destination: async () => tree,
    hit: async () => {
      state.hits++;
      if (state.change) raw.elements[1].state = 'unchecked';
      return !state.deny;
    },
  };
  const gate = createNativeTransfer(bindings, 'win32:1', 'win32:2', ports)!;
  return { ...state, state, ports, gate };
}

test('transfer is independent and off by default, names are data even with separators', () => {
  assert.equal((Config as unknown as (o: object) => Config)({}).autonomyNativeTransfer, false);
  assert.deepEqual(bindings, [{ from: 'Mono', role: 'checkbox', to: 'Sound' }, { from: 'Inbox', role: 'tab', to: 'Mail' }]);
  assert.deepEqual(transferBindings('请将「白天」单选项同步到「亮色」，将“欢迎，页面”标签页同步到“主屏”复选框。'), [
    { from: '白天', role: 'radio', to: '亮色' }, { from: '欢迎，页面', role: 'tab', to: '主屏' },
  ]);
  assert.deepEqual(transferBindings('Copy checkbox "A and B" to "C, then click Next".'),
    [{ from: 'A and B', role: 'checkbox', to: 'C, then click Next' }]);
  for (const g of ['Copy checkbox A to B', 'Copy checkbox "X" to "Delete"', 'Copy button "X" to "Y"',
    goal + ' then click Submit', 'Copy checkbox "A" to "X" and copy tab "B" to "ｘ"',
    'Copy checkbox "A" to "Z" and sync radio "a" to "B"', '将「A」复选框同步到「B」并提交',
    'Copy tab "X" to "Y"\n', 'Copy tab "X" to " Y"', 'Copy tab "X" to "Y" or "Z"',
    Array.from({ length: 13 }, (_, i) => 'Copy tab "X' + i + '" to "Y' + i + '"').join(' and ')]) {
    assert.equal(transferBindings(g), null, g);
  }
});

test('canonical distinct identities and budget are required before reading the source', async () => {
  const { ports, state } = fixture();
  for (const id of ['win32:2', 'win32:00', 'win32:3 ', 'macos:1', 'win32:4294967296', undefined]) {
    assert.equal(createNativeTransfer(bindings, id, 'win32:2', ports), null);
  }
  const gate = createNativeTransfer(bindings, 'win32:1', 'win32:2', { ...ports, budgetMs: 0 })!;
  assert.equal(await gate.read(), null);
  assert.equal(gate.report().stopped, 'time-budget');
  assert.equal(state.calls, 0);
});

test('radio and pane derive only explicit state, inspect already correct fields', async () => {
  const { raw, tree, ports } = fixture();
  Object.assign(raw.elements[1], { role: 'radiobutton', selected: true, state: 'enabled' });
  tree.elements[0].checked = true;
  const radio = createNativeTransfer(transferBindings('将「Mono」单选项同步到「Sound」。')!, 'win32:1', 'win32:2', ports)!;
  assert.ok(await radio.read());
  assert.ok(await radio.read());
  const step = radio.plan()!.steps[0];
  assert.equal(step.expected_input, 'observe');
  const action: PolicyAction = { kind: 'inspect', riskTier: 'benign', rationale: 'Inspect', expectedEffect: 'Confirm',
    utility: 0.8, target: { label: 'Sound', bbox: tree.elements[0].bbox, center: { x: 51, y: 37 } },
    payload: { grounding: 'native-control', nativeRole: 'checkbox', criterion: step.criterion } };
  assert.equal(radio.matches(goal, [step.criterion], action), false);
  assert.ok(radio.matches('将「Mono」单选项同步到「Sound」。', [step.criterion], action));
  assert.ok(await radio.verify({ outcome: 'progress', physicalDispatches: 0,
    selectionEvidence: { criterion: step.criterion, checked: true, changed: false } }));
  assert.equal(radio.report().complete, true);
  assert.equal(radio.report().dispatches_allowed, 0);
  assert.doesNotMatch(JSON.stringify(radio.report()), /Fixture|Spare|Mono/);
});

test('a 20-code-point wire prefix cannot identify a read-only source', async () => {
  for (const length of [19, 20]) {
    const { raw, ports } = fixture();
    const name = '订'.repeat(length);
    raw.elements[1].name = name;
    const pairs = transferBindings('Copy checkbox "' + name + '" to "Sound"')!;
    const gate = createNativeTransfer(pairs, 'win32:1', 'win32:2', ports)!;
    assert.equal(!!await gate.read(), length === 19);
  }
});

type Fixture = ReturnType<typeof fixture>;
const faults: Record<string, (f: Fixture) => void> = {
  'non-native evidence': f => { f.raw.elements[1].source = 'L2-ocr'; },
  'ambiguous source': f => { f.raw.elements.push({ ...f.raw.elements[1], name: 'MONO' }); },
  'truncated padded alias': f => { f.raw.elements[1].name = 'Mono                '; },
  'offscreen duplicate': f => { f.raw.elements.push({ ...f.raw.elements[1], rect: { x: -2, y: 0, width: 1, height: 1 } }); },
  'masked state': f => { f.raw.elements[1].state = 'masked'; },
  'L3 invoked': f => { f.raw.l3_invoked = true; },
  'partial tree': f => { f.raw.fault = { source: 'L1', detail: 'partial' }; },
  'nested fake root': f => { f.raw.elements[0].role = 'document'; f.raw.elements.push({ ...f.raw.elements[0], role: 'window' }); },
  'root size mismatch': f => { f.raw.elements[0].rect.width = 0.9; },
  'missing tab state': f => { f.raw.elements[2].selected = null; },
  'changed source': f => { f.raw.elements[1].state = 'unchecked'; },
  'swapped process': f => { f.list.windows[0].process_id = 500; },
  'duplicated handle': f => { f.list.windows.push(f.list.windows[0]); },
  'missing source': f => { f.list.windows.shift(); },
  'other display': f => { f.list.windows[0].surface = 'host:1'; },
  'renamed destination': f => { f.list.windows[1].title = 'Other'; },
  'lost foreground': f => { f.state.lost = true; },
  'moved destination': f => { f.tree.elements[1].bbox.x0++; },
  'disabled duplicate': f => { f.tree.disabledControls = [{ ...f.tree.elements[0], label: 'sound' }]; },
  'unrequested edit': f => { f.tree.elements[2].checked = false; },
  'future field changed': f => { f.tree.elements[1].checked = false; },
  'wrong destination role': f => { f.tree.elements[0].role = 'radio'; },
};
for (const [reason, mutate] of Object.entries(faults)) {
  test('permanent stop on ' + reason, async () => {
    const f = fixture();
    assert.ok(await f.gate.read());
    assert.ok(await f.gate.read());
    const criterion = f.gate.plan()!.steps[0].criterion;
    mutate(f);
    await assert.rejects(f.gate.issue(criterion));
    assert.equal(await f.gate.read(), null);
    assert.equal(f.gate.report().dispatches_allowed, 0);
    assert.equal(f.gate.report().complete, false);
  });
}

for (const fault of ['none', 'hit', 'last read', 'duplicate', 'wrong receipt', 'regressed']) {
  test('transfer dispatch and independent final checks — ' + fault, async () => {
    const { gate, state, tree } = fixture();
    assert.ok(await gate.read());
    assert.ok(await gate.read());
    for (const [i, { criterion }] of gate.plan()!.steps.entries()) {
      await gate.issue(criterion);
      if (fault === 'duplicate') {
        await assert.rejects(gate.issue(criterion));
        assert.equal(gate.report().dispatches_allowed, 1);
        return;
      }
      tree.elements[i].checked = i === 0;
      if (i === 1) {
        state.deny = fault === 'hit';
        state.change = fault === 'last read';
        if (fault === 'regressed') tree.elements[0].checked = false;
      }
      const ok = await gate.verify({ outcome: 'progress', physicalDispatches: fault === 'wrong receipt' ? 0 : 1,
        selectionEvidence: { criterion, checked: i === 0, changed: true } });
      if (!ok) break;
    }
    assert.equal(gate.report().complete, fault === 'none');
    if (fault === 'none') assert.deepEqual(gate.report(), {
      fields: 2, verified: 2, paired_reads: 6, dispatches_allowed: 2, clicks_confirmed: 2, final_reads: 2, complete: true,
    });
    if (fault === 'last read') assert.equal(gate.report().final_reads, 1);
  });
}
