import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  approval,
  resetApproval,
  setConfirmCodeChannel,
  type ConfirmCodeDelivery,
} from '../src/approval.ts';
import {
  reserveActionAttempt,
  runActionSpine,
  settleActionAttempt,
} from '../src/tools/actionSpine.ts';

const deliveries: ConfirmCodeDelivery[] = [];

beforeEach(() => {
  resetApproval();
  deliveries.length = 0;
  setConfirmCodeChannel(delivery => { deliveries.push({ ...delivery }); });
});

afterEach(() => {
  resetApproval();
  setConfirmCodeChannel(null);
});

function grantedToken(description = 'delete order'): string {
  const pa = approval.request(description, {
    target: { tool: 'click_mouse', x: 0.5, y: 0.5, target_description: description },
  });
  const delivery = deliveries.find(item => item.token === pa.token);
  assert.ok(delivery, 'OOB delivery must exist');
  assert.equal(approval.grantDetailed(pa.token, true, { confirmCode: delivery.confirmCode }).ok, true);
  return pa.token;
}

const targetHint = { tool: 'click_mouse', x: 0.5, y: 0.5, target_description: 'delete order' } as const;

test('action spine: non-dangerous actions dispatch without touching approval state', async () => {
  let dispatches = 0;
  const out = await runActionSpine({
    dangerous: false,
    dryRun: false,
    verifyActions: true,
    allowUnverifiedDangerous: false,
    dispatch: async () => { dispatches++; return 'clicked'; },
    verify: async () => true,
  });
  assert.equal(out.ok, true);
  assert.equal(out.dispatched, true);
  assert.equal(out.value, 'clicked');
  assert.equal(out.settlement, 'not-applicable');
  assert.equal(dispatches, 1);
});

test('action spine: verified dangerous action consumes exactly one reserved attempt', async () => {
  const token = grantedToken();
  let dispatches = 0;
  const out = await runActionSpine({
    token,
    dangerous: true,
    targetHint,
    dryRun: false,
    verifyActions: true,
    allowUnverifiedDangerous: false,
    dispatch: async () => { dispatches++; return 'clicked'; },
    verify: async () => true,
  });
  assert.equal(out.ok, true);
  assert.equal(out.settlement, 'consumed');
  assert.equal(dispatches, 1);
  assert.equal(approval.status(token).present, false);
});

test('action spine: no-effect dangerous action releases the reservation for retry', async () => {
  const token = grantedToken();
  const out = await runActionSpine({
    token,
    dangerous: true,
    targetHint,
    dryRun: false,
    verifyActions: true,
    allowUnverifiedDangerous: false,
    dispatch: async () => 'clicked',
    verify: async () => false,
  });
  assert.equal(out.ok, true);
  assert.equal(out.settlement, 'attempt-registered');
  assert.equal(approval.status(token).attempts, 1);
  assert.equal(approval.status(token).present, true);
  assert.equal(reserveActionAttempt({ token, dangerous: true, targetHint }).reserved, true);
  approval.attemptFailed(token, 'test cleanup');
});

test('action spine: concurrent reservation is rejected before a second dispatch', async () => {
  const token = grantedToken();
  assert.equal(reserveActionAttempt({ token, dangerous: true, targetHint }).reserved, true);
  assert.equal(reserveActionAttempt({ token, dangerous: true, targetHint }).reserved, false);
  approval.attemptFailed(token, 'test cleanup');
});

test('action spine: pre-dispatch failure never reserves or dispatches', async () => {
  const token = grantedToken();
  let dispatches = 0;
  const out = await runActionSpine({
    token,
    dangerous: true,
    targetHint,
    dryRun: false,
    verifyActions: true,
    allowUnverifiedDangerous: false,
    beforeDispatch: async () => { throw new Error('freshness unavailable'); },
    dispatch: async () => { dispatches++; return 'clicked'; },
    verify: async () => true,
  });
  assert.equal(out.ok, false);
  assert.equal(out.dispatched, false);
  assert.equal(out.settlement, 'aborted-pre-dispatch');
  assert.equal(dispatches, 0);
  assert.equal(approval.status(token).attempts, 0);
  assert.equal(approval.status(token).present, true);
});

test('action spine: dispatch uncertainty settles as a failed attempt, not success', async () => {
  const token = grantedToken();
  const out = await runActionSpine({
    token,
    dangerous: true,
    targetHint,
    dryRun: false,
    verifyActions: true,
    allowUnverifiedDangerous: false,
    dispatch: async () => { throw new Error('transport timeout'); },
    verify: async () => true,
  });
  assert.equal(out.ok, false);
  assert.equal(out.dispatched, true);
  assert.equal(out.settlement, 'attempt-registered');
  assert.match(out.error ?? '', /transport timeout/);
  assert.equal(approval.status(token).attempts, 1);
  assert.equal(approval.status(token).present, true);
});

test('action spine: unverified dispatch is consumed only through the explicit double-key escape', () => {
  const token = grantedToken();
  assert.equal(reserveActionAttempt({ token, dangerous: true, targetHint }).reserved, true);
  const blocked = settleActionAttempt({
    token,
    dangerous: true,
    targetHint,
    reservationHeld: true,
    dispatched: true,
    worldVerified: null,
    verificationAvailable: false,
    dryRun: false,
    verifyActions: false,
    allowUnverifiedDangerous: false,
  });
  assert.equal(blocked, 'attempt-registered');
  assert.equal(approval.status(token).present, true);
  approval.attemptFailed(token, 'test cleanup');

  const escaped = grantedToken();
  assert.equal(reserveActionAttempt({ token: escaped, dangerous: true, targetHint }).reserved, true);
  const consumed = settleActionAttempt({
    token: escaped,
    dangerous: true,
    targetHint,
    reservationHeld: true,
    dispatched: true,
    worldVerified: null,
    verificationAvailable: false,
    dryRun: false,
    verifyActions: false,
    allowUnverifiedDangerous: true,
  });
  assert.equal(consumed, 'consumed');
  assert.equal(approval.status(escaped).present, false);
});
