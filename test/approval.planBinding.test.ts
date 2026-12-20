import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  approval,
  resetApproval,
  setConfirmCodeChannel,
  type ConfirmCodeDelivery,
} from '../src/approval.ts';
import { reversalEscrow } from '../src/reversalEscrow.ts';
import { settleActionAttemptDetailed } from '../src/tools/actionSpine.ts';

function grantedToken(): string {
  const deliveries: ConfirmCodeDelivery[] = [];
  setConfirmCodeChannel(delivery => { deliveries.push({ ...delivery }); });
  const requested = approval.request('replace text', { maxAttempts: 3 });
  assert.equal(approval.grantDetailed(requested.token, true, {
    confirmCode: deliveries.find(delivery => delivery.token === requested.token)?.confirmCode,
  }).ok, true);
  return requested.token;
}

async function mintPair(token: string): Promise<{ stalePlanId: string; currentPlanId: string }> {
  const stale = await reversalEscrow.mintPlan({
    semantics: 'text-input',
    approvalToken: token,
    tool: 'type_text',
  });
  assert.equal(stale.ok, true, JSON.stringify(stale));
  if (!stale.ok) throw new Error('unreachable');
  const current = await reversalEscrow.mintPlan({
    semantics: 'text-input',
    approvalToken: token,
    tool: 'type_text',
  });
  assert.equal(current.ok, true, JSON.stringify(current));
  if (!current.ok) throw new Error('unreachable');
  assert.notEqual(stale.plan.planId, current.plan.planId);
  assert.deepEqual(reversalEscrow.dumpInFlight().map(plan => plan.planId), [current.plan.planId]);
  return { stalePlanId: stale.plan.planId, currentPlanId: current.plan.planId };
}

let compensationCalls = 0;

beforeEach(() => {
  resetApproval();
  reversalEscrow.reset();
  compensationCalls = 0;
  reversalEscrow.arm({
    now: () => Date.now(),
    executorPort: {
      execute: async () => {
        compensationCalls++;
        return { ok: true };
      },
    },
  });
});

afterEach(() => {
  resetApproval();
  reversalEscrow.reset();
  setConfirmCodeChannel(null);
});

test('approval plan binding: stale verified settlement cannot close a newer plan', async () => {
  const token = grantedToken();
  const { stalePlanId, currentPlanId } = await mintPair(token);
  const result = settleActionAttemptDetailed({
    token,
    dangerous: true,
    escrowPlanId: stalePlanId,
    reservationHeld: false,
    dispatched: true,
    worldVerified: true,
    verificationAvailable: true,
    dryRun: false,
    verifyActions: true,
    allowUnverifiedDangerous: false,
  });
  await reversalEscrow.idle();
  assert.equal(result.verdict, 'consumed');
  assert.deepEqual(reversalEscrow.dumpInFlight().map(plan => plan.planId), [currentPlanId]);
  assert.equal(compensationCalls, 0);
  assert.equal(reversalEscrow.dumpLedger().find(record => record.planId === stalePlanId)?.outcome, 'aborted-pre-dispatch');
});

test('approval plan binding: stale failed settlement cannot compensate a newer plan', async () => {
  const token = grantedToken();
  const { stalePlanId, currentPlanId } = await mintPair(token);
  const result = settleActionAttemptDetailed({
    token,
    dangerous: true,
    escrowPlanId: stalePlanId,
    reservationHeld: false,
    dispatched: true,
    worldVerified: false,
    verificationAvailable: true,
    dryRun: false,
    verifyActions: true,
    allowUnverifiedDangerous: false,
    failureReason: 'no-effect',
  });
  await reversalEscrow.idle();
  assert.equal(result.verdict, 'attempt-registered');
  assert.deepEqual(reversalEscrow.dumpInFlight().map(plan => plan.planId), [currentPlanId]);
  assert.equal(compensationCalls, 0);
  assert.equal(reversalEscrow.dumpLedger().find(record => record.planId === stalePlanId)?.outcome, 'aborted-pre-dispatch');
});

test('approval plan binding: stale aborted settlement cannot close a newer plan', async () => {
  const token = grantedToken();
  const { stalePlanId, currentPlanId } = await mintPair(token);
  const result = settleActionAttemptDetailed({
    token,
    dangerous: true,
    escrowPlanId: stalePlanId,
    reservationHeld: false,
    dispatched: false,
    worldVerified: null,
    verificationAvailable: false,
    dryRun: false,
    verifyActions: true,
    allowUnverifiedDangerous: false,
    failureReason: 'pre-dispatch-aborted',
  });
  await reversalEscrow.idle();
  assert.equal(result.verdict, 'aborted-pre-dispatch');
  assert.deepEqual(reversalEscrow.dumpInFlight().map(plan => plan.planId), [currentPlanId]);
  assert.equal(compensationCalls, 0);
});
