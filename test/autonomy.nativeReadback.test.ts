import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Config } from '../src/config.ts';
import { createNativeReadback } from '../src/autonomy/nativeReadback.ts';
import { planNativeGoal } from '../src/autonomy/nativeGoal.ts';
import type { PolicyAction } from '../src/autonomy/policyEngine.ts';
import type { UiaPerceptionResult } from '../src/autonomy/uiaPerception.ts';

function fixture(values = [false, true, true], button = false) {
  const width = 600, height = 320;
  const tree: UiaPerceptionResult = {
    windowRect: { x0: 0, y0: 0, x1: width, y1: height },
    elements: values.map((checked, i) => ({
      source: 'uia', label: 'Field' + i, role: 'checkbox', confidence: 0.98, checked,
      bbox: { x0: 10, x1: 90, y0: 10 + i * 35, y1: 36 + i * 35 },
    })),
  };
  const names = tree.elements.map(e => '"' + e.label + '"');
  if (button) tree.elements.push({
    source: 'uia', label: 'Next', role: 'button', confidence: 0.98,
    bbox: { x0: 201, x1: 270, y0: 125, y1: 155 },
  });
  const goal = 'Check ' + names.join(', ') + (button ? ' then click "Next"' : '');
  const plan = planNativeGoal(goal, tree, width, height)!;
  const gate = createNativeReadback(plan, tree, width, height);
  const criteria = plan.steps.map(s => s.criterion);
  const action = (i: number): PolicyAction => ({
    kind: plan.steps[i].expected_input === 'click' ? 'click' : 'inspect',
    target: { label: tree.elements[i].label, center: { x: 50, y: 23 + i * 35 }, bbox: tree.elements[i].bbox },
    payload: { criterion: criteria[i], grounding: 'native-control', nativeRole: plan.steps[i].role },
    rationale: 'fixture', expectedEffect: 'verify', utility: 0.8, riskTier: 'benign',
  });
  return { tree, plan, width, height, criteria, gate, action };
}

test('readback is opt-in and every required click is a new decision in all 256 eight-field layouts', () => {
  assert.equal((Config as unknown as (o: object) => Config)({}).autonomyNativeBatchReadback, false);
  for (let mask = 0; mask < 256; mask++) {
    const fields = Array.from({ length: 8 }, (_, i) => (mask & 1 << i) !== 0);
    const { gate, plan } = fixture(fields, true);
    const needed = 1 + fields.filter((v, i) => !v || i === 0).length;
    assert.equal(gate?.decisions ?? plan.steps.length, needed);
    for (const { first_step, fields: size } of gate?.report().groups ?? []) {
      assert.ok(size > 1);
      assert.ok(fields.slice(first_step, first_step + size - 1).every(Boolean));
      assert.equal(fields.slice(first_step, first_step + size - 1).length, size - 1);
    }
  }
});

test('no compressed path across a sensitive field, a button prefix or an ambiguous receipt', () => {
  const { plan, tree, width, height } = fixture();
  for (const i of [0, 1]) {
    const changed = { ...plan, steps: structuredClone(plan.steps) };
    changed.steps[i].role = 'button';
    assert.equal(createNativeReadback(changed, tree, width, height), null);
  }
  plan.steps[1].click_risk = 'sensitive';
  assert.equal(createNativeReadback(plan, tree, width, height), null);
  plan.steps[1].click_risk = 'benign';
  plan.steps[1].criterion = plan.steps[0].criterion;
  assert.equal(createNativeReadback(plan, tree, width, height), null);
});

test('proof requires two reads around each peer hit, bound to the original receipt and single-use', async () => {
  const { gate, tree, criteria, action } = fixture(undefined, true);
  assert.ok(gate);
  assert.equal(gate.decisions, 2);
  assert.ok(gate.matches(criteria, action(0)));
  assert.equal(gate.matches(criteria, action(1)), false);
  assert.equal(gate.matches(criteria, action(3)), false);
  assert.equal(gate.matches(criteria.slice().reverse(), action(0)), false);
  assert.equal(gate.matches(criteria, { ...action(0), riskTier: 'sensitive' }), false);
  const pass = gate.begin(criteria[0])!;
  tree.elements[0].checked = true;
  assert.ok(pass.observe(tree));
  const seen: string[] = [];
  assert.ok(await pass.probe(async (x, y, name) => { seen.push(name); return x > 0 && y > 0; }));
  assert.deepEqual(seen, ['Field1', 'Field2']);
  assert.ok(pass.observe(tree));
  const primary = { criterion: criteria[0], checked: true, changed: true };
  assert.ok(pass.seal(primary));
  assert.deepEqual(gate.consume({ ...primary }, 0), []);
  assert.deepEqual(gate.consume(primary, 1), []);
  assert.equal(gate.peers(primary).length, 2);
  assert.deepEqual(gate.consume(primary, 0), [
    { index: 1, criterion: criteria[1], checked: true },
    { index: 2, criterion: criteria[2], checked: true },
  ]);
  assert.deepEqual(gate.consume(primary, 0), []);
  assert.equal(gate.begin(criteria[0]), null);
  assert.equal(gate.matches(criteria, action(0)), false);
  assert.equal(gate.matches(criteria, action(3)), true);
});

type Tree = UiaPerceptionResult;
const failures: Record<string, (tree: Tree) => void> = {
  'wrong state': t => { t.elements[1].checked = false; },
  'unknown state': t => { delete t.elements[2].checked; },
  'changed role': t => { t.elements[2].role = 'radio'; },
  'duplicate': t => { t.elements.push({ ...t.elements[2] }); },
  'disabled': t => { t.disabledControls = [{ ...t.elements[1] }]; },
  'changed geometry': t => { t.elements[2].bbox.x0++; },
  'changed root': t => { t.windowRect!.x1--; },
  'replaced name': t => { t.elements[1].label = 'Other'; },
  'missing peer': t => { t.elements.pop(); },
  'missing window': t => { t.windowRect = null; },
};

for (const [fault, change] of Object.entries(failures)) {
  test('shared verification rejects ' + fault + ' between independent reads', async () => {
    const { gate, tree, criteria } = fixture([true, true, true]);
    const witness = gate!.begin(criteria[0])!;
    const original = structuredClone(tree);
    assert.ok(witness.observe(tree));
    assert.ok(await witness.probe(async () => true));
    change(tree);
    assert.equal(witness.observe(tree), false);
    assert.equal(witness.seal({ criterion: criteria[0], changed: false, checked: true }), false);
    assert.equal(gate!.accepts(original), false);
    assert.equal(gate!.report().fields_verified_together, 0);
  });
}

for (const fault of ['no read', 'no probe', 'probe error', 'occluded', 'no second read', 'wrong anchor', 'wrong count']) {
  test('incomplete verification cannot certify peers — ' + fault, async () => {
    const { gate, tree, criteria } = fixture([true, true, true]);
    const witness = gate!.begin(criteria[0])!;
    if (fault !== 'no read') assert.ok(witness.observe(tree));
    if (fault !== 'no probe') await witness.probe(async () => {
      if (fault === 'probe error') throw new Error('probe');
      return fault !== 'occluded';
    });
    if (fault !== 'no second read') witness.observe(tree);
    const receipt = { criterion: criteria[fault === 'wrong anchor' ? 1 : 0], changed: fault === 'wrong count', checked: true };
    assert.equal(witness.seal(receipt), false);
    assert.deepEqual(gate!.consume(receipt, 0), []);
    assert.ok(gate!.report().stopped);
  });
}
