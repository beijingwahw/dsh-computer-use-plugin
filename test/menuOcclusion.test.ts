import assert from 'node:assert/strict';
import { test } from 'node:test';
import { menuOccluded } from '../src/autonomy/menuOcclusion.ts';
import type { SnapshotElement } from '../src/autonomy/worldSnapshot.ts';

function token(label: string, x: number, y: number, width = 44, h = 12): SnapshotElement {
  return { label, role: 'unknown', source: 'local', interactive: null, confidence: 0.92,
    bbox: { x0: x, y0: y, x1: x + width, y1: y + h }, center: { x: x + width / 2, y: y + h / 2 } };
}
const menu = token('View', 240, 30);
const bar = [token('Edit', 150, 30), menu, token('Tools', 320, 30)];
const cancel = token('Cancel', 500, 480);
const ok = token('OK', 600, 481);
const title = [token('Preferences', 395, 150, 110), token('×', 580, 151, 9, 10)];
const covered = (...body: SnapshotElement[]) => menuOccluded([...bar, ...body], menu, 1000, 800);

test('separate dialog actions suppress an OCR menu at different scales and OCR orders', () => {
  for (const scale of [0.5, 1, 3]) {
    const scaleBy = (e: SnapshotElement) => token(e.label, e.bbox.x0 * scale, e.bbox.y0 * scale,
      (e.bbox.x1 - e.bbox.x0) * scale, (e.bbox.y1 - e.bbox.y0) * scale);
    const items = [...bar, cancel, ok].map(scaleBy);
    const target = items[1];
    const before = structuredClone(items);
    assert.equal(menuOccluded(items, target, 1000 * scale, 800 * scale), true);
    assert.deepEqual(items, before);
    assert.equal(menuOccluded([...items].reverse(), target, 1000 * scale, 800 * scale), true);
  }
  assert.equal(covered(token('帮助', 380, 580), token('关闭', 580, 579)), true);
  assert.equal(covered(token('取消', 430, 420), token('确定', 510, 420)), true);
});

test('a detached dialog close mark needs a title and separate lower controls', () => {
  const fields = [token('Width:', 240, 530), token('Height:', 410, 532)];
  assert.equal(covered(...title, cancel), true);
  assert.equal(covered(...title, ...fields), true);
  assert.equal(covered(...title), false);
  assert.equal(covered(title[1], ...fields), false);
  assert.equal(covered(...title, fields[0]), false);
  assert.equal(covered(...title, fields[0], token('Height:', 410, 570)), false);
  assert.equal(covered(...title, token('Cancel', 765, 480)), false);
  assert.equal(covered(token('Volume', 510, 150), title[1], cancel), false);
});

test('ordinary content, toolbar labels and nearby words do not establish dialog buttons', () => {
  assert.equal(covered(), false);
  assert.equal(covered(cancel, token('Help', 570, 30)), false);
  assert.equal(covered(cancel, token('Save', 350, 610)), false);
  assert.equal(covered(cancel, token('OK', 550, 480)), false);
  assert.equal(covered(token('Cancel', 500, 780), token('Apply', 580, 780)), false);
  assert.equal(covered(token('Canceling', 500, 480), ok), false);
  assert.equal(covered(cancel, { ...ok, confidence: 0.4 }), false);
  assert.equal(covered(cancel, { ...ok, role: 'text', interactive: false }), false);
});

test('invalid bounds and structured controls are outside this OCR veto', () => {
  const elements = [...bar, cancel, ok];
  for (const invalid of [NaN, Infinity, -1, 0]) {
    assert.equal(menuOccluded(elements, menu, invalid, 800), false);
    assert.equal(menuOccluded(elements, menu, 1000, invalid), false);
    assert.equal(covered(cancel, { ...ok, center: { x: invalid, y: 487 } }), false);
  }
  assert.equal(menuOccluded(elements, menu, 620, 800), false);
  assert.equal(menuOccluded(elements, token('View', 240, 490), 1000, 800), false);
  assert.equal(menuOccluded(elements, { ...menu, role: 'button', interactive: true }, 1000, 800), false);
  assert.equal(menuOccluded(elements, { ...menu, role: 'menu', source: 'fusion' }, 1000, 800), false);
});
