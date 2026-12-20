import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTransitionGate, planTransitions, transitionStages } from '../src/autonomy/nativeTransitions.ts';
import { planNativeGoal } from '../src/autonomy/nativeGoal.ts';
import { uiaElementsFromTree, type UiaPerceptionResult } from '../src/autonomy/uiaPerception.ts';
import { Config } from '../src/config.ts';

const appear = 'Click button Open, then click button Next when it appears.';
const enable = 'Click button Open, then click button Next when it becomes enabled.';
const timed = 'Click button Open, wait 2 seconds, then click button Next.';
const terminal = 'Click button Open, then verify button Next appears.';
const tab = 'Click tab Open, then click button Next when it appears.';
function button(label: string, x: number) {
  return { label, role: 'button', confidence: 0.98, source: 'uia' as const, bbox: { x0: x, y0: 22, x1: x + 52, y1: 45 } };
}
function tree(next = false, selected?: boolean): UiaPerceptionResult {
  const first = button('Open', 13);
  return { windowRect: { x0: 0, x1: 320, y0: 0, y1: 320 },
    elements: [selected === undefined ? first : { ...first, role: 'tab', selected },
      ...(next ? [button('Next', 130)] : [])] };
}
function env(goal = appear, initial = tree(), budget = 8000) {
  const plan = planTransitions(goal, initial, 320, 320)!;
  assert.ok(plan);
  const state = { now: 100, reads: 0, hits: 0, confirms: 0, loss: false, freeze: false, deny: false,
    frames: [] as UiaPerceptionResult[], live: tree(true), sleeps: [] as number[] };
  const gate = createTransitionGate(plan, budget, {
    now: () => state.now,
    sleep: async ms => { state.sleeps.push(ms); if (!state.freeze) state.now += ms; },
    read: async () => { state.reads++; return state.frames.shift() ?? state.live; },
    confirm: async () => { state.confirms++; if (state.loss) throw new Error('window'); },
    hit: async () => { state.hits++; return !state.deny; },
  });
  const [first, second] = plan.stages.map(s => s.criterion);
  const dispatch = async (criterion: string, snapshot: UiaPerceptionResult) => {
    await gate.prepare(criterion);
    gate.allow(criterion, snapshot);
    gate.issue(criterion);
    gate.acknowledge(criterion);
  };
  return { plan, state, gate, first, second, start: () => dispatch(first, initial), dispatch };
}

test('staged grammar is opt-in and leaves ordinary all-target preflight intact', () => {
  assert.equal((Config as unknown as (o: object) => Config)({}).autonomyNativeTransitions, false);
  assert.equal(planNativeGoal(appear, tree(), 320, 320), null);
  assert.equal(planNativeGoal('Click button Open, then click button Next.', tree(), 320, 320), null);
  assert.equal(planTransitions('Click button Open, then click button Next.', tree(), 320, 320), null);
  const plan = env().plan;
  assert.equal(plan.points.length, 1);
  assert.equal(plan.steps[1].transition?.preflight, 'pending');
  assert.equal(plan.steps[1].transition?.timeout_ms, 4000);
  assert.equal(env(timed, tree(true)).plan.steps[1].transition?.minimum_delay_ms, 2000);
  assert.equal(env(terminal).plan.steps.length, 1);
  assert.equal(env(terminal).plan.postcondition?.label, 'Next');
});

test('quoted labels stay data and both languages express the same transitions', () => {
  assert.deepEqual(transitionStages('点击「Open」按钮，等待2秒，再点击「Next」按钮。'), transitionStages(timed));
  assert.deepEqual(transitionStages('切换到「Open」标签页，等到「Next」按钮出现后点击它。'), transitionStages(tab));
  assert.deepEqual(transitionStages('点击「Open」按钮，然后确认「Next」按钮出现。'), transitionStages(terminal));
  const steps = transitionStages('Click button "First, then click button Else", then click button Next when it appears.');
  assert.equal(steps?.length, 2);
  assert.equal(steps?.[0].label, 'First, then click button Else');
});

test('reject unrequested, malformed, ambiguous and high-risk sequences without a prefix', () => {
  for (const goal of ['Do not ' + timed, timed + ' Again', timed.replace('2', '0'), timed.replace('2', '11'),
    timed.replace('2', '0.1'), timed.replace('2', '-1'), timed.replace('2', '1e2'), appear.replace('Next', 'OPEN'),
    appear.replace('Next', 'Delete'), appear.replace('Open', 'Submit'), appear.replace('Next', 'it'),
    appear.replace('Next', '“Next'), appear.replace('Next', '"Next\u200B"'), appear.replace('Next', '"Next\n"'),
    appear + ', then click button Other when it appears.', 'Click button Open, then click button Next if possible.']) {
    assert.equal(transitionStages(goal), null, goal);
  }
  const chain = Array.from('ABCDEFX').map((s, i) => i ? ', then click button ' + s + ' when it appears' : 'Click button A').join('');
  assert.equal(transitionStages(chain), null);
});

test('only the stated pre-transition condition can admit a plan', () => {
  assert.equal(planTransitions(appear, tree(true), 320, 320), null);
  assert.equal(planTransitions(timed, tree(), 320, 320), null);
  assert.equal(planTransitions(enable, tree(), 320, 320), null);
  const disabled = { ...tree(), disabledControls: [button('Next', 100)] };
  assert.ok(planTransitions(enable, disabled, 320, 320));
  assert.equal(planTransitions(appear, disabled, 320, 320), null);
  assert.equal(planTransitions(appear, { ...tree(), disabledControls: [button('NEXT', 100)] }, 320, 320), null);
  assert.equal(planTransitions(tab, tree(false, true), 320, 320), null);
  assert.equal(planTransitions(tab, tree(), 320, 320), null);
  assert.equal(planTransitions(terminal, tree(true), 320, 320), null);
});

test('timed stage counts verification latency and never waits in the input queue', async () => {
  const { start, state, second, gate, dispatch } = env(timed, tree(true));
  await start();
  state.now += 763;
  await dispatch(second, tree(true));
  assert.equal(state.sleeps.reduce((a, b) => a + b), 1237);
  assert.ok(state.sleeps.every(ms => ms <= 100));
  assert.equal(gate.report().receipts[1].since_previous_ms, 2000);
  assert.equal(gate.report().complete, true);
  assert.throws(() => gate.issue(second), /out-of-order/);
});

test('no early, unconfirmed, repeated or out-of-order click can acquire a permit', async () => {
  for (const mode of ['early', 'unconfirmed', 'missing', 'duplicate', 'wrong']) {
    const { gate, start, first, second } = env(timed, tree(true));
    if (mode === 'unconfirmed') assert.throws(() => gate.issue(first), /missing-live-check/);
    if (mode === 'missing') assert.throws(() => gate.acknowledge(first), /missing-permit/);
    if (mode === 'wrong') await assert.rejects(gate.prepare(second), /out-of-order/);
    if (mode === 'duplicate' || mode === 'early') {
      await start();
      if (mode === 'duplicate') await assert.rejects(gate.prepare(first), /out-of-order/);
      else { gate.allow(second, tree(true)); assert.throws(() => gate.issue(second), /too-early/); }
    }
    assert.equal(gate.report().complete, false);
  }
});

test('foreground loss, insufficient time and a stalled clock latch a failure', async () => {
  for (const mode of ['loss', 'budget', 'stalled', 'rewind']) {
    const { gate, start, second, state } = env(timed, tree(true), mode === 'budget' ? 1500 : 8000);
    await start();
    state.loss = mode === 'loss';
    state.freeze = mode === 'stalled';
    if (mode === 'rewind') state.now--;
    await assert.rejects(gate.prepare(second), /stopped/);
    state.loss = false;
    assert.equal(gate.current(tree(true)), false);
    assert.equal(gate.report().receipts.length, 1);
  }
});

test('a click returned after the deadline stays reported without enabling the suffix', async () => {
  const { gate, first, state } = env();
  await gate.prepare(first);
  gate.allow(first, tree());
  gate.issue(first);
  state.now += 8001;
  assert.throws(() => gate.acknowledge(first), /late-receipt/);
  assert.equal(gate.report().receipts.length, 1);
  assert.equal(gate.report().complete, false);
});

test('two post-click observations pin the new geometry through the queue', async () => {
  const { start, state, second, gate, first } = env();
  assert.equal(gate.matches([first, second]), true);
  assert.equal(gate.matches([second, first]), false);
  await start();
  state.frames.push(tree(), tree(), tree(true));
  await gate.observe();
  assert.equal(state.reads, 4);
  assert.equal(state.hits, 2);
  assert.equal(gate.current(tree(true)), true);
  const moved = tree(true);
  moved.elements[1].bbox.x1++;
  assert.equal(gate.current(moved), false);
  assert.throws(() => gate.allow(second, moved), /changed-control/);
});

for (const mode of ['covered', 'window', 'unstable', 'wrongRole', 'duplicate', 'missing', 'earlySuffix', 'lostTab']) {
  test('reject transition observation with ' + mode, async () => {
    const goal = mode === 'lostTab' ? tab : mode === 'earlySuffix' ? appear.slice(0, -1) + ', then verify button Done appears.' : appear;
    const { start, state, gate } = env(goal, mode === 'lostTab' ? tree(false, false) : tree());
    await start();
    if (mode === 'covered') state.deny = true;
    if (mode === 'window') state.live.windowRect!.x0++;
    if (mode === 'unstable') state.frames.push(tree(true), tree());
    if (mode === 'wrongRole') state.live.elements[1].role = 'link';
    if (mode === 'duplicate') state.live.elements.push(button('NEXT', 222));
    if (mode === 'missing') state.live = tree();
    if (mode === 'earlySuffix') state.live.elements.push(button('Done', 222));
    if (mode === 'lostTab') state.live = tree(true, false);
    await assert.rejects(gate.observe(), /stopped/);
    assert.ok(state.reads <= 68);
    assert.equal(gate.report().receipts.length, 1);
    assert.equal(gate.report().complete, false);
    await assert.rejects(gate.observe(), /stopped/);
  });
}

test('terminal check cannot be clicked or claimed through an acknowledgement alone', async () => {
  const { start, gate, second, state } = env(terminal);
  await start();
  assert.equal(gate.report().complete, false);
  await gate.verifyResult();
  assert.equal(gate.report().complete, true);
  assert.equal(gate.report().result_verified, true);
  assert.equal(state.hits, 2);
  assert.equal(gate.report().receipts.length, 1);
  await assert.rejects(gate.prepare(second), /out-of-order/);
});

test('only L1 tab items carry boolean selection evidence', () => {
  const elements = uiaElementsFromTree([true, false, undefined].map((selected, i) => ({
    role: 'tabitem', name: String(i), selected, source: 'L1-tree' as const,
    rect: { x: i / 4, y: 0, width: 0.1, height: 0.2 },
  })), 320, 320);
  assert.deepEqual(elements.map(e => e.selected), [true, false, undefined]);
});
