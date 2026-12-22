import { afterEach, beforeEach, test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { approval, resetApproval, setConfirmCodeChannel } from '../src/approval.ts';
import { gatedReplayOne, settleReplayApproval } from '../src/replayGate.ts';
import { replayOneVerified } from '../src/tools/replayActions.ts';
import { journal } from '../src/journal.ts';
import * as backend from '../src/physicalBackend.ts';
import { system } from '../src/system.ts';
import { CausalSpine } from '../src/kernel/causalSpine.ts';

const config = {
  enableApprovalGate: true,
  enableRiskGate: false,
  dangerPatterns: 'delete,删除',
  riskPatterns: '',
  verifyActions: true,
  dryRun: false,
  allowUnverifiedDangerous: false,
};

beforeEach(() => {
  resetApproval();
  journal.reset();
});
afterEach(() => {
  backend._setAdapterForTests(null);
  resetApproval();
  journal.reset();
  setConfirmCodeChannel(null);
});

function grant(t: TestContext): string {
  const deliveries: Array<{ token: string; confirmCode: string }> = [];
  setConfirmCodeChannel(delivery => { deliveries.push({ ...delivery }); });
  const pa = approval.request('settlement exception test');
  assert.equal(approval.grantDetailed(pa.token, true, { confirmCode: deliveries[0].confirmCode }).ok, true);
  t.after(() => setConfirmCodeChannel(null));
  return pa.token;
}

function assertReservationReleased(t: TestContext, token: string): void {
  assert.equal(approval.status(token).attempts, 1, 'settlement must not double-count the dispatched attempt');
  assert.equal(approval.beginAttempt(token), true, 'a failed redemption must release the in-flight reservation');
  assert.equal(approval.attemptFailed(token, 'test cleanup').valid, true);
}

test('settleReplayApproval converts a consume exception into a settled redemption failure', async t => {
  const token = grant(t);
  assert.equal(approval.beginAttempt(token), true);
  t.mock.method(approval, 'consume', () => { throw new Error('ledger write fault'); });
  const attemptFailed = approval.attemptFailed.bind(approval);
  const settlement = t.mock.method(approval, 'attemptFailed', (value: string, reason?: string) => attemptFailed(value, reason));

  assert.equal(settleReplayApproval(token, {
    dangerDispatched: true,
    worldVerified: true,
  }), 'redemption-failed');
  assert.ok(settlement.mock.calls.some(call => call.arguments[0] === token
    && call.arguments[1] === 'approval-redemption-failed'));
  assertReservationReleased(t, token);
});

for (const effect of [false, null] as const) {
  test(`gatedReplayOne journals dangerous ${effect} evidence as failure and retains consent`, async t => {
    const token = grant(t);
    const out = await gatedReplayOne({
      tool: 'click_mouse',
      args: { x: 0.5, y: 0.5, target_description: 'delete order' },
    }, config, {
      approvalToken: token,
      exec: async () => 'clicked',
      verifyEffect: async () => effect,
    });
    assert.equal(out.executed, true);
    assert.equal(out.ok, false);
    assert.equal(out.effectVerified, effect);
    assert.match(out.line, /^FAILED:/);
    assert.equal(journal.list().at(-1)?.status, 'FAILED');
    assert.equal(journal.list().some(entry => entry.status === 'SUCCESS'), false);
    assert.equal(approval.status(token).attempts, 1);
    assertReservationReleased(t, token);
  });
}

test('gatedReplayOne preserves explicit unverified-dangerous escape hatch', async t => {
  const token = grant(t);
  const out = await gatedReplayOne({
    tool: 'click_mouse',
    args: { x: 0.5, y: 0.5, target_description: 'delete order' },
  }, { ...config, verifyActions: false, allowUnverifiedDangerous: true }, {
    approvalToken: token,
    exec: async () => 'clicked',
    verifyEffect: async () => null,
  });
  assert.equal(out.ok, true);
  assert.equal(out.effectVerified, null);
  assert.equal(approval.status(token).attempts, 1);
  assertReservationReleased(t, token);
});

test('gatedReplayOne keeps non-dangerous unknown evidence on the dispatch baseline', async t => {
  const out = await gatedReplayOne({
    tool: 'scroll_page',
    args: { direction: 'down', amount: 1 },
  }, config, {
    exec: async () => 'scrolled',
    verifyEffect: async () => null,
  });
  assert.equal(out.ok, true);
  assert.equal(out.effectVerified, null);
  assert.equal(journal.list().at(-1)?.status, 'SUCCESS');
});

test('gatedReplayOne completes a safe step on the shared causal spine', async () => {
  const spine = new CausalSpine({ runId: 'safe-replay-private-correlation' });
  const out = await gatedReplayOne({
    tool: 'scroll_page',
    args: { direction: 'down', amount: 1 },
  }, config, {
    exec: async () => 'scrolled',
    verifyEffect: async () => null,
    causalSpine: spine,
  });
  assert.equal(out.ok, true);
  assert.equal(out.causal?.stage, 'terminal');
  assert.equal(out.causal?.status, 'unknown');
  assert.equal(spine.validate().ok, true);
  assert.doesNotMatch(JSON.stringify(out.causal), /safe-replay-private-correlation/);
});

test('gatedReplayOne returns a terminal causal failure when the safety gate blocks', async () => {
  const spine = new CausalSpine({ runId: 'blocked-replay-private-correlation' });
  const out = await gatedReplayOne({
    tool: 'click_mouse',
    args: { x: 0.5, y: 0.5, target_description: 'delete order' },
  }, config, { causalSpine: spine, exec: async () => 'must not dispatch' });
  assert.equal(out.ok, false);
  assert.equal(out.executed, false);
  assert.equal(out.causal?.stage, 'terminal');
  assert.equal(out.causal?.status, 'failed');
  assert.equal(spine.validate().ok, true);
});

test('replayOneVerified releases its reservation when verified consent redemption throws', async t => {
  const token = grant(t);
  let clicks = 0;
  t.mock.method(system, 'getScreenSize', async () => ({ width: 1000, height: 1000 }));
  t.mock.method(system, 'clickMouse', async () => { clicks++; });
  backend._setAdapterForTests({
    takeScreenshot: async () => ({
      ok: true,
      value: {
        width: 1000, height: 1000, transport: 'base64',
        dhash: clicks > 0 ? 'ffffffffffffffff' : '0000000000000000',
      },
    }),
  } as never);
  t.mock.method(approval, 'consume', () => { throw new Error('ledger write fault'); });
  const attemptFailed = approval.attemptFailed.bind(approval);
  const settlement = t.mock.method(approval, 'attemptFailed', (value: string, reason?: string) => attemptFailed(value, reason));

  const out = await replayOneVerified({
    tool: 'click_mouse',
    args: { x: 0.5, y: 0.5, target_description: 'delete order', approval_token: token },
  }, config);

  assert.equal(clicks, 1);
  assert.match(out.line, /^FAILED: clicked — approval redemption failed after verified world change$/);
  assert.ok(settlement.mock.calls.some(call => call.arguments[0] === token
    && call.arguments[1] === 'approval redemption failed'));
  assertReservationReleased(t, token);
});

test('gatedReplayOne lifecycle consumes a verified dangerous step exactly once', async t => {
  const token = grant(t);
  const spine = new CausalSpine({ runId: 'replay-private-correlation' });
  const out = await gatedReplayOne({
    tool: 'click_mouse',
    args: { x: 0.5, y: 0.5, target_description: 'delete order' },
  }, { ...config, actionSpineLifecycle: true }, {
    approvalToken: token,
    exec: async (_step, boundary) => {
      boundary?.markDispatched();
      assert.equal(approval.status(token).attempts, 1, 'lifecycle must reserve before physical dispatch');
      return 'clicked';
    },
    verifyEffect: async () => true,
    causalSpine: spine,
  });
  assert.equal(out.executed, true);
  assert.equal(out.ok, true);
  assert.equal(out.effectVerified, true);
  assert.equal(out.reservedApprovalToken, undefined);
  assert.equal(approval.status(token).present, false);
  assert.equal(journal.list().at(-1)?.status, 'SUCCESS');
  assert.equal(out.causal?.stage, 'terminal');
  assert.equal(spine.validate().ok, true);
  assert.doesNotMatch(JSON.stringify(out.causal), /replay-private-correlation/);
});

for (const effect of [false, null] as const) {
  test(`gatedReplayOne lifecycle retains consent for ${effect} evidence`, async t => {
    const token = grant(t);
    const out = await gatedReplayOne({
      tool: 'click_mouse',
      args: { x: 0.5, y: 0.5, target_description: 'delete order' },
    }, { ...config, actionSpineLifecycle: true }, {
      approvalToken: token,
      exec: async (_step, boundary) => { boundary?.markDispatched(); return 'clicked'; },
      verifyEffect: async () => effect,
    });
    assert.equal(out.executed, true);
    assert.equal(out.ok, false);
    assert.equal(out.effectVerified, effect);
    assert.equal(out.reservedApprovalToken, undefined);
    assert.equal(approval.status(token).attempts, 1);
    assert.equal(journal.list().at(-1)?.status, 'FAILED');
    assertReservationReleased(t, token);
  });
}

test('gatedReplayOne lifecycle aborts an executor that never crosses the physical boundary', async t => {
  const token = grant(t);
  const out = await gatedReplayOne({
    tool: 'click_mouse',
    args: { x: 0.5, y: 0.5, target_description: 'delete order' },
  }, { ...config, actionSpineLifecycle: true }, {
    approvalToken: token,
    exec: async () => 'clicked',
    verifyEffect: async () => true,
  });
  assert.equal(out.ok, false);
  assert.match(out.line, /boundary was not crossed/);
  assert.equal(approval.status(token).attempts, 0);
  assert.equal(approval.status(token).present, true);
});

test('gatedReplayOne lifecycle settles thrown redemption before journaling failure', async t => {
  const token = grant(t);
  t.mock.method(approval, 'consume', () => { throw new Error('ledger write fault'); });
  const attemptFailed = approval.attemptFailed.bind(approval);
  const settlement = t.mock.method(approval, 'attemptFailed', (value: string, reason?: string) => attemptFailed(value, reason));
  const out = await gatedReplayOne({
    tool: 'click_mouse',
    args: { x: 0.5, y: 0.5, target_description: 'delete order' },
  }, { ...config, actionSpineLifecycle: true }, {
    approvalToken: token,
    exec: async (_step, boundary) => { boundary?.markDispatched(); return 'clicked'; },
    verifyEffect: async () => true,
  });
  assert.equal(out.ok, false);
  assert.equal(out.effectVerified, true);
  assert.match(out.line, /approval redemption failed/);
  assert.equal(journal.list().at(-1)?.status, 'FAILED');
  assert.ok(settlement.mock.calls.some(call => call.arguments[0] === token
    && call.arguments[1] === 'approval-redemption-failed'));
  assertReservationReleased(t, token);
});

test('gatedReplayOne settles a thrown redemption before journaling the final failure', async t => {
  const token = grant(t);
  t.mock.method(approval, 'consume', () => { throw new Error('ledger write fault'); });
  const attemptFailed = approval.attemptFailed.bind(approval);
  const settlement = t.mock.method(approval, 'attemptFailed', (value: string, reason?: string) => attemptFailed(value, reason));

  const out = await gatedReplayOne({
    tool: 'click_mouse',
    args: { x: 0.5, y: 0.5, target_description: 'delete order' },
  }, config, {
    approvalToken: token,
    origin: 'settlement-fault-test',
    exec: async () => 'clicked',
    verifyEffect: async () => true,
  });

  assert.equal(out.executed, true);
  assert.equal(out.ok, false);
  assert.equal(out.effectVerified, true);
  assert.equal(out.reservedApprovalToken, undefined, 'the gate already settled this reservation');
  assert.match(out.line, /approval redemption failed after verified world change/);
  assert.equal(journal.list().at(-1)?.status, 'FAILED');
  assert.equal(journal.list().some(entry => entry.status === 'SUCCESS'), false);
  assert.ok(settlement.mock.calls.some(call => call.arguments[0] === token
    && call.arguments[1] === 'approval-redemption-failed'));
  assertReservationReleased(t, token);
});
