import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyWeakEnvironment, WEAK_ENVIRONMENT_SCHEMA } from '../bench/weakEnvironment.mjs';

const ready = {
  platform: 'linux', graphicalSession: true, textEditorPresent: true, browserPresent: true,
  privateDisplayReady: true, tempWritable: true, processControl: true,
  isolatedProfile: true, userProfileUntouched: true, networkDisabled: true,
};

test('weak-environment matrix reports READY only from complete observed facts', () => {
  const result = classifyWeakEnvironment(ready);
  assert.equal(result.schema, WEAK_ENVIRONMENT_SCHEMA);
  assert.equal(result.status, 'READY');
  assert.deepEqual(result.missing, []);
  assert.deepEqual(result.degradations, []);
});

test('weak-environment matrix distinguishes blocked prerequisites from degraded boundaries', () => {
  const blocked = classifyWeakEnvironment({ ...ready, browserPresent: false });
  assert.equal(blocked.status, 'BLOCKED');
  assert.deepEqual(blocked.missing, ['browserPresent']);
  const degraded = classifyWeakEnvironment({ ...ready, networkDisabled: false });
  assert.equal(degraded.status, 'DEGRADED');
  assert.deepEqual(degraded.missing, []);
  assert.deepEqual(degraded.degradations, ['network-boundary-unconfirmed']);
});

test('TextEdit requires automation but no diagnostic browser', () => {
  const mac = { ...ready, platform: 'darwin', browserPresent: false, automationReady: true };
  assert.equal(classifyWeakEnvironment(mac).status, 'READY');
  assert.deepEqual(classifyWeakEnvironment({ ...mac, automationReady: false }).missing, ['automationReady']);
});

test('weak-environment matrix never persists paths or arbitrary values', () => {
  const result = classifyWeakEnvironment({ ...ready, path: 'private/path', note: 'secret', odd: 7 });
  assert.equal('path' in result.facts, false);
  assert.equal('note' in result.facts, false);
  assert.equal('odd' in result.facts, false);
});

