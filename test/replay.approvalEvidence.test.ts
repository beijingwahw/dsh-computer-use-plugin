import { afterEach, beforeEach, test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { approval, resetApproval, setConfirmCodeChannel, type ConfirmCodeDelivery } from '../src/approval.ts';
import { journal } from '../src/journal.ts';
import * as backend from '../src/physicalBackend.ts';
import { skillLibrary } from '../src/skillLibrary.ts';
import { system } from '../src/system.ts';
import type { Config } from '../src/config.ts';
import { replayTargetHintOf } from '../src/replayCore.ts';
import { createReplayActionsTool, replayOneVerified } from '../src/tools/replayActions.ts';

const replayLine = (
  entry: { tool: string; args?: Record<string, any> },
  config?: Parameters<typeof replayOneVerified>[1],
): Promise<string> => replayOneVerified(entry, config).then(result => result.line);
import { createClickMouseTool, mouseVerify } from '../src/tools/clickMouse.ts';
import { createRunSkillTool } from '../src/tools/skillTools.ts';
import { listVerifiedFacts, resetVerifiedFactsForTests } from '../src/verifiedFacts.ts';
import { resetMacroRehearsalGate } from '../src/sandbox/macroRehearsal.ts';
import { setFreshnessPort, resetFreshnessProbe } from '../src/popupDetector.ts';
import { configureCompensationTracker, type CompensationTrackerPort } from '../src/compensationTracker.ts';

const baseConfig = {
  enableApprovalGate: true,
  dangerPatterns: 'send,发送,delete,删除',
  enableRiskGate: false,
  riskPatterns: '',
  maxTextLength: 1000,
  focusMaxAgeMs: 60_000,
  verifyActions: true,
  dryRun: false,
  replayMaxSteps: 100,
  enableJournal: true,
  enableSkillLibrary: true,
} as unknown as Config;

const dangerousClick = {
  tool: 'click_mouse',
  args: { x: 0.25, y: 0.75, surface: 'host:1', target_description: 'delete order' },
};

let root = '';

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'replay-approval-evidence-'));
  skillLibrary.configure(true, join(root, 'skills.json'), 50);
  skillLibrary.reset();
  journal.reset();
  resetApproval();
  resetVerifiedFactsForTests();
  setConfirmCodeChannel(null);
  resetMacroRehearsalGate();
  resetFreshnessProbe();
  configureCompensationTracker(null);
});

afterEach(() => {
  backend._setAdapterForTests(null);
  skillLibrary.flush();
  skillLibrary.configure(true, '', 50);
  skillLibrary.reset();
  resetApproval();
  setConfirmCodeChannel(null);
  configureCompensationTracker(null);
  rmSync(root, { recursive: true, force: true });
});

function grant(t: TestContext): string {
  const deliveries: ConfirmCodeDelivery[] = [];
  setConfirmCodeChannel(value => { deliveries.push({ ...value }); });
  const minted = approval.mintBoundToken('replay evidence action', {
    target: replayTargetHintOf(dangerousClick.tool, dangerousClick.args),
    maxAttempts: 3,
  });
  assert.equal(minted.ok, true);
  if (!minted.ok) throw new Error('mint failed');
  assert.ok(deliveries[0]);
  assert.equal(approval.grantDetailed(minted.pa.token, true, { confirmCode: deliveries[0].confirmCode }).ok, true);
  t.after(() => setConfirmCodeChannel(null));
  return minted.pa.token;
}

function grantUnbound(t: TestContext): string {
  const deliveries: ConfirmCodeDelivery[] = [];
  setConfirmCodeChannel(value => { deliveries.push({ ...value }); });
  const minted = approval.request('replay direct action');
  assert.ok(deliveries[0]);
  assert.equal(approval.grantDetailed(minted.token, true, { confirmCode: deliveries[0].confirmCode }).ok, true);
  t.after(() => setConfirmCodeChannel(null));
  return minted.token;
}

function installFrames(t: TestContext, mode: 'changed' | 'unchanged' | 'unknown') {
  const captures: Array<string | undefined> = [];
  let dispatched = false;
  backend._setAdapterForTests({
    takeScreenshot: async (req?: { surface?: string }) => {
      captures.push(req?.surface);
      const dhash = mode === 'unknown'
        ? null
        : !dispatched || mode === 'unchanged' ? '0000000000000000' : 'ffffffffffffffff';
      return {
        ok: true,
        value: {
          dhash,
          width: 1920,
          height: 1080,
          unchanged: false,
          frame_id: null,
          transport: 'base64',
          surface: typeof req?.surface === 'string' ? req.surface : null,
        },
      };
    },
    getUiTree: async () => ({ ok: true, value: { funnel_depth: 'L2', elements: [] } }),
  } as never);
  t.after(() => backend._setAdapterForTests(null));
  return { captures, markDispatched: () => { dispatched = true; } };
}

function patchDispatch(t: TestContext, frames: ReturnType<typeof installFrames>) {
  const calls: string[] = [];
  t.mock.method(system, 'clickMouseSurface', async () => {
    calls.push('click');
    frames.markDispatched();
  });
  t.mock.method(system, 'typeText', async () => { calls.push('type'); });
  t.mock.method(system, 'scroll', async () => { calls.push('scroll'); });
  return calls;
}

test('replay lifecycle without an escrow plan never queries compensation tracking', async t => {
  let trackerCalls = 0;
  const tracker: CompensationTrackerPort = {
    track: () => {
      trackerCalls++;
      throw new Error('replay without a plan must not track compensation');
    },
    snapshot: () => {
      trackerCalls++;
      return null;
    },
    wait: async () => {
      trackerCalls++;
      return null;
    },
  };
  configureCompensationTracker(tracker);
  const token = grant(t);
  const frames = installFrames(t, 'changed');
  const calls = patchDispatch(t, frames);
  const result = await replayOneVerified({
    tool: dangerousClick.tool,
    args: { ...dangerousClick.args, approval_token: token },
  }, { ...baseConfig, actionSpineLifecycle: true });
  assert.equal(result.line, 'clicked');
  assert.deepEqual(calls, ['click']);
  assert.equal(trackerCalls, 0);
  assert.equal((result as unknown as Record<string, unknown>).compensation, undefined);
});

test('default replay rejects dangerous dispatch when verification is disabled without the explicit escape hatch', async t => {
  const token = grant(t);
  const frames = installFrames(t, 'changed');
  const calls = patchDispatch(t, frames);
  const line = await replayLine({
    tool: dangerousClick.tool,
    args: { ...dangerousClick.args, approval_token: token },
  }, { ...baseConfig, verifyActions: false });
  assert.match(line, /^FAILED:.*effect-verification-required/);
  assert.deepEqual(calls, []);
  assert.deepEqual(frames.captures, []);
  assert.equal(approval.status(token).attempts, 0);
  assert.equal(approval.status(token).present, true);
});

for (const scenario of [
  { mode: 'changed' as const, consumed: true, prefix: 'clicked' },
  { mode: 'unchanged' as const, consumed: false, prefix: 'FAILED:' },
  { mode: 'unknown' as const, consumed: false, prefix: 'UNVERIFIED:' },
]) {
  test(`default replay settles dangerous approval from same-surface evidence: ${scenario.mode}`, async t => {
    const token = grant(t);
    const frames = installFrames(t, scenario.mode);
    const calls = patchDispatch(t, frames);
    const line = await replayLine({
      tool: dangerousClick.tool,
      args: { ...dangerousClick.args, approval_token: token },
    }, baseConfig);
    assert.ok(line.startsWith(scenario.prefix), line);
    assert.deepEqual(calls, ['click']);
    assert.deepEqual(frames.captures, scenario.mode === 'unknown' ? ['host:1'] : ['host:1', 'host:1']);
    assert.equal(approval.status(token).present, !scenario.consumed);
    if (!scenario.consumed) assert.equal(approval.status(token).attempts, 1);
  });

  test(`run_skill settles dangerous approval from step evidence and stops on refuted or unknown effects: ${scenario.mode}`, async t => {
    const token = grant(t);
    const frames = installFrames(t, scenario.mode);
    const calls = patchDispatch(t, frames);
    const skill = skillLibrary.induce('dangerous skill evidence', [
      dangerousClick,
      { tool: 'scroll_page', args: { direction: 'down', amount: 2, surface: 'host:1' } },
    ])!;
    const out = JSON.parse(await createRunSkillTool(baseConfig).execute({
      id: skill.id, confirm: true, approval_token: token,
    }));
    assert.equal(approval.status(token).present, !scenario.consumed);
    assert.deepEqual(calls, scenario.consumed ? ['click', 'scroll'] : ['click']);
    assert.equal(out.state_anchor.steps_failed, scenario.consumed ? 0 : 1);
    if (!scenario.consumed) assert.equal(approval.status(token).attempts, 1);
    if (!scenario.consumed) {
      assert.equal(out.status, 'PARTIAL_FAILURE');
      assert.equal(out.state_anchor.halted_at_step, 0);
    }
  });
}

for (const scenario of [
  { mode: 'changed' as const, consumed: true, prefix: 'clicked' },
  { mode: 'unchanged' as const, consumed: false, prefix: 'FAILED:' },
  { mode: 'unknown' as const, consumed: false, prefix: 'UNVERIFIED:' },
]) {
  test(`replay lifecycle settles dangerous approval from same-surface evidence: ${scenario.mode}`, async t => {
    const token = grant(t);
    const frames = installFrames(t, scenario.mode);
    const calls = patchDispatch(t, frames);
    const line = await replayLine({
      tool: dangerousClick.tool,
      args: { ...dangerousClick.args, approval_token: token },
    }, { ...baseConfig, actionSpineLifecycle: true });
    assert.ok(line.startsWith(scenario.prefix), line);
    assert.deepEqual(calls, ['click']);
    assert.deepEqual(frames.captures, scenario.mode === 'unknown' ? ['host:1'] : ['host:1', 'host:1']);
    assert.equal(approval.status(token).present, !scenario.consumed);
    if (!scenario.consumed) assert.equal(approval.status(token).attempts, 1);
  });

  test(`run_skill lifecycle settles dangerous approval from step evidence: ${scenario.mode}`, async t => {
    const token = grant(t);
    const frames = installFrames(t, scenario.mode);
    const calls = patchDispatch(t, frames);
    const skill = skillLibrary.induce('dangerous skill lifecycle evidence', [
      dangerousClick,
      { tool: 'scroll_page', args: { direction: 'down', amount: 2, surface: 'host:1' } },
    ])!;
    const out = JSON.parse(await createRunSkillTool({ ...baseConfig, actionSpineLifecycle: true }).execute({
      id: skill.id, confirm: true, approval_token: token,
    }));
    assert.equal(approval.status(token).present, !scenario.consumed);
    assert.deepEqual(calls, scenario.consumed ? ['click', 'scroll'] : ['click']);
    assert.equal(out.state_anchor.steps_failed, scenario.consumed ? 0 : 1);
    if (!scenario.consumed) {
      assert.equal(out.status, 'PARTIAL_FAILURE');
      assert.equal(out.state_anchor.halted_at_step, 0);
      assert.equal(approval.status(token).attempts, 1);
    }
  });
}

test('macro replay lifecycle consumes a verified dangerous step and continues', async t => {
  const token = grant(t);
  const frames = installFrames(t, 'changed');
  const calls = patchDispatch(t, frames);
  await journal.append({ ts: 1, ...dangerousClick, status: 'SUCCESS' });
  await journal.append({
    ts: 2, tool: 'type_text', args: { text: 'continue after verified click', surface: 'host:1' }, status: 'SUCCESS',
  });
  const out = JSON.parse(await createReplayActionsTool({ ...baseConfig, actionSpineLifecycle: true }).execute({
    confirm: true, approval_token: token,
  }));
  assert.equal(out.status, 'SUCCESS', out.execution_log);
  assert.deepEqual(calls, ['click', 'type']);
  assert.equal(approval.status(token).present, false);
});

test('macro replay lifecycle stops on a dead step and retains consent', async t => {
  const token = grant(t);
  const frames = installFrames(t, 'unchanged');
  const calls = patchDispatch(t, frames);
  await journal.append({ ts: 1, ...dangerousClick, status: 'SUCCESS' });
  await journal.append({
    ts: 2, tool: 'scroll_page', args: { direction: 'down', amount: 2, surface: 'host:1' }, status: 'SUCCESS',
  });
  const out = JSON.parse(await createReplayActionsTool({ ...baseConfig, actionSpineLifecycle: true }).execute({
    confirm: true, approval_token: token,
  }));
  assert.equal(out.status, 'PARTIAL_FAILURE');
  assert.match(out.state_anchor.gate, /dead-step|NO screen change/i);
  assert.deepEqual(calls, ['click']);
  assert.equal(approval.status(token).present, true);
  assert.equal(approval.status(token).attempts, 1);
});

test('macro replay lifecycle finalizes exactly once when after-capture throws', async t => {
  const token = grant(t);
  let captures = 0;
  backend._setAdapterForTests({
    takeScreenshot: async () => {
      captures++;
      if (captures === 2) throw new Error('capture chain lost');
      return {
        ok: true,
        value: {
          dhash: '0000000000000000', width: 1920, height: 1080,
          transport: 'base64', surface: 'host:1',
        },
      };
    },
  } as never);
  t.mock.method(system, 'clickMouseSurface', async () => {});
  await journal.append({ ts: 1, ...dangerousClick, status: 'SUCCESS' });
  const out = JSON.parse(await createReplayActionsTool({ ...baseConfig, actionSpineLifecycle: true }).execute({
    confirm: true, approval_token: token,
  }));
  assert.equal(out.status, 'PARTIAL_FAILURE');
  assert.match(out.state_anchor.gate, /forensic failure/i);
  assert.equal(captures, 2);
  assert.equal(approval.status(token).attempts, 1);
  assert.equal(approval.beginAttempt(token, { target: replayTargetHintOf(dangerousClick.tool, dangerousClick.args) }), true);
  approval.attemptFailed(token, 'test cleanup');
});

test('macro replay lifecycle reports redemption failure and stops later steps', async t => {
  const token = grant(t);
  t.mock.method(approval, 'consume', () => false);
  const frames = installFrames(t, 'changed');
  const calls = patchDispatch(t, frames);
  await journal.append({ ts: 1, ...dangerousClick, status: 'SUCCESS' });
  await journal.append({
    ts: 2, tool: 'scroll_page', args: { direction: 'down', amount: 2, surface: 'host:1' }, status: 'SUCCESS',
  });
  const out = JSON.parse(await createReplayActionsTool({ ...baseConfig, actionSpineLifecycle: true }).execute({
    confirm: true, approval_token: token,
  }));
  assert.equal(out.status, 'PARTIAL_FAILURE');
  assert.match(out.state_anchor.gate, /redemption failed/i);
  assert.deepEqual(calls, ['click']);
  assert.equal(approval.status(token).present, true);
  assert.equal(approval.status(token).attempts, 1);
});

test('default replay reports failure when explicit unverified approval redemption fails', async t => {
  const token = grant(t);
  t.mock.method(approval, 'consume', () => false);
  const frames = installFrames(t, 'changed');
  const calls = patchDispatch(t, frames);
  const line = await replayLine({
    tool: dangerousClick.tool,
    args: { ...dangerousClick.args, approval_token: token },
  }, { ...baseConfig, verifyActions: false, allowUnverifiedDangerous: true });
  assert.match(line, /^FAILED:.*approval redemption failed/);
  assert.deepEqual(calls, ['click']);
  assert.deepEqual(frames.captures, []);
  assert.equal(approval.status(token).present, true);
  assert.equal(approval.status(token).attempts, 1);
});

test('macro dangerous replay cannot bypass effect verification with verifyActions=false alone', async t => {
  const token = grant(t);
  const frames = installFrames(t, 'changed');
  const calls = patchDispatch(t, frames);
  await journal.append({ ts: 1, ...dangerousClick, status: 'SUCCESS' });
  const out = JSON.parse(await createReplayActionsTool({ ...baseConfig, verifyActions: false }).execute({
    confirm: true, approval_token: token,
  }));
  assert.equal(out.status, 'PARTIAL_FAILURE');
  assert.match(out.execution_log, /effect-verification-required/);
  assert.deepEqual(calls, []);
  assert.deepEqual(frames.captures, []);
  assert.equal(approval.status(token).attempts, 0);
  assert.equal(approval.status(token).present, true);
});

test('macro stops and reports failure when verified approval redemption fails', async t => {
  const token = grant(t);
  t.mock.method(approval, 'consume', () => false);
  const frames = installFrames(t, 'changed');
  const calls = patchDispatch(t, frames);
  await journal.append({ ts: 1, ...dangerousClick, status: 'SUCCESS' });
  await journal.append({
    ts: 2, tool: 'scroll_page', args: { direction: 'down', amount: 2, surface: 'host:1' }, status: 'SUCCESS',
  });
  const out = JSON.parse(await createReplayActionsTool(baseConfig).execute({
    confirm: true, approval_token: token,
  }));
  assert.equal(out.status, 'PARTIAL_FAILURE');
  assert.equal(out.state_anchor.gate, 'dangerous step effect verified but approval redemption failed — consent was not consumed');
  assert.match(out.execution_log, /approval redemption failed/);
  assert.deepEqual(calls, ['click']);
  assert.equal(approval.status(token).present, true);
  assert.equal(approval.status(token).attempts, 1);
});

test('run_skill stops after verified approval redemption fails', async t => {
  const token = grant(t);
  t.mock.method(approval, 'consume', () => false);
  const frames = installFrames(t, 'changed');
  const calls = patchDispatch(t, frames);
  const skill = skillLibrary.induce('dangerous skill redemption failure', [
    dangerousClick,
    { tool: 'scroll_page', args: { direction: 'down', amount: 2, surface: 'host:1' } },
  ])!;
  const out = JSON.parse(await createRunSkillTool(baseConfig).execute({
    id: skill.id, confirm: true, approval_token: token,
  }));
  assert.equal(out.status, 'PARTIAL_FAILURE');
  assert.equal(out.state_anchor.halted_at_step, 0);
  assert.equal(out.state_anchor.steps_failed, 1);
  assert.match(out.execution_log, /approval redemption failed/);
  assert.deepEqual(calls, ['click']);
  assert.equal(approval.status(token).present, true);
  assert.equal(approval.status(token).attempts, 1);
});

test('run_skill stops after a dangerous step is rejected for a missing token', async t => {
  const frames = installFrames(t, 'changed');
  const calls = patchDispatch(t, frames);
  const skill = skillLibrary.induce('dangerous skill missing token', [
    dangerousClick,
    { tool: 'scroll_page', args: { direction: 'down', amount: 2, surface: 'host:1' } },
  ])!;
  const out = JSON.parse(await createRunSkillTool(baseConfig).execute({ id: skill.id, confirm: true }));
  assert.equal(out.status, 'PARTIAL_FAILURE');
  assert.equal(out.state_anchor.halted_at_step, 0);
  assert.equal(out.state_anchor.steps_failed, 1);
  assert.match(out.execution_log, /safety-gate-blocked/);
  assert.deepEqual(calls, []);
});

test('run_skill stops when a later dangerous step reuses an already consumed token', async t => {
  const deliveries: ConfirmCodeDelivery[] = [];
  setConfirmCodeChannel(value => { deliveries.push({ ...value }); });
  const minted = approval.request('reused replay token', { maxAttempts: 1 });
  assert.equal(approval.grantDetailed(minted.token, true, { confirmCode: deliveries[0].confirmCode }).ok, true);
  const frames = installFrames(t, 'changed');
  const calls = patchDispatch(t, frames);
  const skill = skillLibrary.induce('dangerous skill token reuse', [
    dangerousClick,
    { tool: 'click_mouse', args: { ...dangerousClick.args, x: 0.35, target_description: 'delete another order' } },
    { tool: 'scroll_page', args: { direction: 'down', amount: 2, surface: 'host:1' } },
  ])!;
  const out = JSON.parse(await createRunSkillTool(baseConfig).execute({
    id: skill.id, confirm: true, approval_token: minted.token,
  }));
  assert.equal(out.status, 'PARTIAL_FAILURE');
  assert.equal(out.state_anchor.halted_at_step, 1);
  assert.equal(out.state_anchor.steps_failed, 1);
  assert.match(out.execution_log, /safety-gate-blocked/);
  assert.deepEqual(calls, ['click']);
  assert.equal(approval.status(minted.token).present, false);
});

test('click_mouse fails after verified dispatch when the reserved approval is revoked', async t => {
  const token = grantUnbound(t);
  t.mock.method(system, 'getScreenSize', async () => ({ width: 1920, height: 1080 }));
  setFreshnessPort({ groundingHash: () => 'a'.repeat(64), captureCurrentHash: async () => 'a'.repeat(64) });
  t.mock.method(mouseVerify, 'captureBefore', async () => ({ screen: 'a'.repeat(64), region: null, focus: null }));
  t.mock.method(mouseVerify, 'settleAndVerify', async () => ({
    detected: true,
    screen: { effect_detected: true, similarity_pct: 50, distance: 32 },
    region: null, scale: 'page-level', afterBuffer: Buffer.alloc(0), afterHash: 'b'.repeat(64), oscillation: null,
  }));
  const settlements: Array<string | undefined> = [];
  const attemptFailed = approval.attemptFailed.bind(approval);
  t.mock.method(approval, 'attemptFailed', (tok: string, reason?: string) => {
    settlements.push(reason);
    return attemptFailed(tok, reason);
  });
  let clicks = 0;
  t.mock.method(system, 'clickMouse', async () => {
    clicks++;
    assert.equal(approval.grant(token, false), true);
  });
  const raw = await createClickMouseTool({
    ...baseConfig, adaptiveSettle: false, actionSettleMs: 1, noopSimilarityThreshold: 0.97,
    regionVerifyRadius: 0.15, physicsRules: '', intentVerify: false, enableOcr: false,
  }).execute({
    x: 0.25, y: 0.75, target_description: 'delete order',
    expected_change: 'order deleted', approval_token: token,
  });
  assert.equal(clicks, 1, raw);
  const out = JSON.parse(raw);
  assert.equal(out.status, 'FAILED');
  assert.equal(out.state_anchor.acceptance, undefined);
  assert.equal(out.state_anchor.verified_fact, undefined);
  assert.equal(listVerifiedFacts().length, 0);
  assert.match(out.state_anchor.error, /approval redemption failed/i);
  assert.match(out.next_step, /do not blindly retry/i);
  assert.ok(settlements.includes('approval-redemption-failed'));
  assert.equal(approval.status(token).present, false);
});

test('click_mouse fails after unverified escape-hatch dispatch when approval redemption fails', async t => {
  const token = grantUnbound(t);
  t.mock.method(system, 'getScreenSize', async () => ({ width: 1920, height: 1080 }));
  let clicks = 0;
  t.mock.method(system, 'clickMouse', async () => {
    clicks++;
    assert.equal(approval.grant(token, false), true);
  });
  const raw = await createClickMouseTool({
    ...baseConfig, verifyActions: false, allowUnverifiedDangerous: true,
  }).execute({
    x: 0.25, y: 0.75, target_description: 'delete order', approval_token: token,
  });
  assert.equal(clicks, 1, raw);
  const out = JSON.parse(raw);
  assert.equal(out.status, 'FAILED');
  assert.equal(out.state_anchor.acceptance, undefined);
  assert.doesNotMatch(JSON.stringify(out), /token consumed|unverified-dispatch-consumed/);
  assert.match(out.state_anchor.error, /approval redemption failed/i);
});

test('run_skill prescans credential semantics after slot binding and before any dispatch', async t => {
  const frames = installFrames(t, 'changed');
  const calls = patchDispatch(t, frames);
  const skill = skillLibrary.induce('slot-bound credential skill', [
    { tool: 'click_mouse', args: { x: 0.25, y: 0.75, surface: 'host:1', target_description: '{{slot:target}}' } },
    { tool: 'type_text', args: { text: '{{slot:value}}' } },
  ])!;
  const out = await createRunSkillTool({
    ...baseConfig, riskPatterns: 'password,密码,token,secret',
  }).execute({
    id: skill.id,
    confirm: true,
    params_json: JSON.stringify({ target: 'password field', value: 'correct horse battery staple' }),
  });
  assert.match(out, /rejected at replay-gate.*credential/);
  assert.deepEqual(calls, []);
});
