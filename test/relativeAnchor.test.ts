import { test } from 'node:test';
import assert from 'node:assert/strict';
import { relative } from '../src/autonomy/namedTarget.ts';
import { PolicyEngine } from '../src/autonomy/policyEngine.ts';
import { GoalStateMachine } from '../src/autonomy/goalState.ts';
import type { SnapshotElement } from '../src/autonomy/worldSnapshot.ts';

function word(label: string, x: number, y = 100, w = 48, confidence = 0.92): SnapshotElement {
  return { label, source: 'local', role: 'unknown', interactive: null, confidence,
    center: { x: x + w / 2, y: y + 10 }, bbox: { x0: x, y0: y, x1: x + w, y1: y + 20 } };
}
const button = (x: number, y = 100) => ({ ...word('Open', x, y), role: 'button', interactive: true });
const first = word('System', 80, 100, 64);
const second = word('Tools', 150, 101, 40, 0.73);
const open = button(245);
const row = 'Click the "Open" button in the row for "System Tools"';

async function decide(elements: SnapshotElement[], goal = row, width = 500, criterion = goal) {
  const machine = new GoalStateMachine({ goal, successCriteria: [criterion], maxSteps: 1 });
  const engine = new PolicyEngine({ useVlmWhenUncertain: false });
  const { action } = await engine.decide({ history: [], spec: machine.spec, goal: machine.progress,
    snapshot: { width, height: 300, takenAt: 1, elements, textDigest: '', popups: [], focusedRegion: null,
      sceneLabel: '', dhash: null, degraded: [] } });
  return action;
}

test('a split OCR anchor binds the requested row without making the anchor itself a target', async () => {
  const elements = [button(245, 200), second, open, first, word('System', 80, 200), word('Logs', 138, 200)];
  const before = structuredClone(elements);
  for (const order of [elements, [...elements].reverse()]) {
    const result = relative(order, 'system tools', 'open', 'row', 'button');
    assert.ok('index' in result);
    assert.equal(order[result.index], open);
    assert.deepEqual(result.statusEvidence?.bbox, { x0: 80, x1: 190, y0: 100, y1: 121 });
    assert.deepEqual(result.statusEvidence?.center, { x: 135, y: 110.5 });
    assert.equal(result.statusEvidence?.confidence, second.confidence);
    assert.deepEqual((await decide(order)).target?.center, open.center);
    assert.deepEqual((await decide(order, '点击“System Tools”右侧的“Open”按钮')).target?.center, open.center);
  }
  assert.deepEqual(elements, before);
});

test('anchor extent includes every constituent for both directional matching and screen bounds', async () => {
  const left = button(10);
  const goal = 'Click "Open" left of "System Tools"';
  const elements = [left, first, second];
  assert.equal((await decide(elements, goal, 190)).kind, 'click');
  assert.equal((await decide(elements, goal, 189)).kind, 'escalate');
  assert.equal((await decide(elements, goal, 189, 'Click "Open"')).payload?.reason, 'goal-click-constraint');
  assert.equal((await decide([first, second, button(150)], 'Click "Open" right of "System Tools"')).kind, 'escalate');
  assert.equal((await decide([first, second, button(150, 165)], 'Click "Open" below "System Tools"')).kind, 'click');
});

test('fragments, extra words, shallow confidence, line breaks and repeated anchors cannot identify a row', async () => {
  for (const words of [
    [first], [first, word('Tools', 183)], [first, word('Tools', 150, 136)],
    [first, { ...second, confidence: 0.59 }], [first, { ...second, interactive: false }],
    [first, second, word('Beta', 197)], [word('Old', 28), first, second],
    [first, second, word('System', 80, 200), word('Tools', 138, 200)],
    [first, second, { ...word('System Tools', 80, 200), role: 'text', interactive: false }],
    [first, second, button(345)], [first, second, ...Array.from({ length: 17 }, () => word('System', 40, 200))],
  ]) {
    assert.equal((await decide([...words, open])).kind, 'escalate');
  }
  const drift = [word('A', 10), word('B', 62, 106), word('C', 114, 112), open];
  assert.equal((await decide(drift, 'Click "Open" in the row for "A B C"')).kind, 'escalate');
});
