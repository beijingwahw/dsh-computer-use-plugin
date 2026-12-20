// test/dg106.tabIdentity.test.ts
// D-G106: active-tab identity is independent evidence; a changed screen is not a switched tab.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  observeTabSwitch,
  type TabIdentityElement,
} from '../src/physicalExecution/tabIdentity.ts';

const rect = (x: number) => ({ x, y: 0.1, width: 0.1, height: 0.05 });
const tab = (name: string, selected: boolean, x: number): TabIdentityElement => ({
  role: 'tabitem', name, selected, rect: rect(x),
});
const tabs = (active: number): TabIdentityElement[] => [
  tab('Inbox', active === 0, 0.1),
  tab('Archive', active === 1, 0.2),
  tab('Settings', active === 2, 0.3),
];

async function observeSnapshots(
  ...snapshots: Array<ReadonlyArray<TabIdentityElement> | null>
) {
  let captures = 0;
  return observeTabSwitch(
    async () => snapshots[captures++] ?? null,
    async () => 'delivered',
    0,
  );
}

test('D-G106: stable tab list with a different selected index proves active_tab_changed', async () => {
  const { identity } = await observeSnapshots(tabs(0), tabs(2));
  assert.equal(identity.outcome, 'changed');
  assert.equal(identity.before.activeIndex, 0);
  assert.equal(identity.after?.activeIndex, 2);
});

test('D-G106: identical active tab is unchanged even when unrelated screen evidence changes', async () => {
  const { identity } = await observeSnapshots(tabs(1), tabs(1));
  assert.equal(identity.outcome, 'unchanged');
});

test('D-G106: active/inactive title decoration does not fabricate ambiguity', async () => {
  const { identity } = await observeSnapshots(
    [tab('Alpha', true, 0.1), tab('Beta -', false, 0.2)],
    [tab('Alpha -', false, 0.1), tab('Beta', true, 0.2)],
  );
  assert.equal(identity.outcome, 'changed');
  assert.equal(identity.after?.activeIndex, 1);
});

test('D-G106: decoration-only change with the same active tab remains unchanged', async () => {
  const { identity } = await observeSnapshots(
    [tab('Alpha', true, 0.1), tab('Beta -', false, 0.2)],
    [tab('Alpha', true, 0.1), tab('Beta', false, 0.2)],
  );
  assert.equal(identity.outcome, 'unchanged');
});

test('D-G106: missing selected evidence is unavailable, never inferred from enabled state', async () => {
  const { identity } = await observeSnapshots([
    { role: 'tabitem', name: 'Inbox', state: 'enabled' } as TabIdentityElement,
    tab('Archive', false, 0.2),
  ], tabs(1));
  assert.equal(identity.before.status, 'unavailable');
  assert.equal(identity.outcome, 'unavailable');
  assert.equal(identity.after, undefined, 'unusable before evidence must not manufacture an after verdict');
});

test('D-G106: zero or multiple selected tabs are ambiguous', async () => {
  for (const elements of [
    [tab('A', false, 0.1), tab('B', false, 0.2)],
    [tab('A', true, 0.1), tab('B', true, 0.2)],
  ]) {
    const { identity } = await observeSnapshots(elements);
    assert.equal(identity.before.status, 'ambiguous');
    assert.equal(identity.outcome, 'ambiguous');
  }
});

test('D-G106: a changed tab list cannot prove that the same logical tab became active', async () => {
  const { identity } = await observeSnapshots(
    tabs(0),
    [tab('Inbox', false, 0.1), tab('New tab', true, 0.2)],
  );
  assert.equal(identity.outcome, 'ambiguous');
});

test('D-G106: no tabitems means unavailable rather than a vacuous success', async () => {
  for (const elements of [[], null]) {
    const { identity } = await observeSnapshots(elements);
    assert.equal(identity.before.status, 'unavailable');
    assert.equal(identity.outcome, 'unavailable');
  }
});

test('D-G106: observer dispatches exactly once and does not wait for after-evidence when before is unavailable', async () => {
  let captures = 0;
  let deliveries = 0;
  const result = await observeTabSwitch(
    async () => { captures++; return []; },
    async () => { deliveries++; return 'delivered'; },
    0,
  );
  assert.equal(result.delivery, 'delivered');
  assert.equal(result.identity.outcome, 'unavailable');
  assert.equal(captures, 1);
  assert.equal(deliveries, 1);
});

test('D-G106: observer captures after only a usable before snapshot and preserves delivery failure', async () => {
  const snapshots = [tabs(0), tabs(1)];
  let captures = 0;
  const changed = await observeTabSwitch(
    async () => snapshots[captures++] ?? null,
    async () => 'ok',
    0,
  );
  assert.equal(changed.identity.outcome, 'changed');
  assert.equal(captures, 2);

  let failedCaptures = 0;
  await assert.rejects(
    observeTabSwitch(
      async () => { failedCaptures++; return tabs(0); },
      async () => { throw new Error('delivery failed'); },
      0,
    ),
    /delivery failed/,
  );
  assert.equal(failedCaptures, 1, 'failed delivery has no after snapshot');
});
