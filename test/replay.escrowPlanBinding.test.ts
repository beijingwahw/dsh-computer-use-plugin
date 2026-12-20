import { afterEach, beforeEach, test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Config } from '../src/config.ts';
import {
  approval,
  computeTargetDigest,
  resetApproval,
  setConfirmCodeChannel,
  type ConfirmCodeDelivery,
} from '../src/approval.ts';
import { reversalEscrow } from '../src/reversalEscrow.ts';
import {
  CompensationTracker,
  configureCompensationTracker,
} from '../src/compensationTracker.ts';
import { journal } from '../src/journal.ts';
import * as backend from '../src/physicalBackend.ts';
import { system } from '../src/system.ts';
import { replayTargetHintOf } from '../src/replayCore.ts';
import { gatedReplayOne } from '../src/replayGate.ts';
import { createReplayActionsTool, replayOneVerified } from '../src/tools/replayActions.ts';
import { createRunSkillTool } from '../src/tools/skillTools.ts';
import { skillLibrary } from '../src/skillLibrary.ts';
import { physicalBackendReplayExecutor } from '../src/sandbox/apply.ts';

const HASH_A = '0'.repeat(64);
const dangerousClick = {
  tool: 'click_mouse',
  args: { x: 0.25, y: 0.75, surface: 'host:1', target_description: 'delete order' },
};

const baseConfig = {
  enableApprovalGate: true,
  dangerPatterns: 'send,发送,delete,删除',
  enableRiskGate: false,
  riskPatterns: '',
  maxTextLength: 1000,
  focusMaxAgeMs: 60_000,
  enableNotarizationLock: false,
  notarySemanticHandshake: true,
  verifyActions: true,
  allowUnverifiedDangerous: false,
  dryRun: false,
  replayMaxSteps: 100,
  enableJournal: true,
  enableSkillLibrary: true,
  actionSpineLifecycle: true,
  enableReversibilityLanes: true,
  actionSpineCompensationLifecycle: true,
  actionSpineCompensationWaitMs: 0,
} as unknown as Config;

let tracker: CompensationTracker;
let root = '';

beforeEach(() => {
  resetApproval();
  reversalEscrow.reset();
  journal.reset();
  journal.configure(true, '', 1000);
  configureCompensationTracker(null);
  tracker = new CompensationTracker({ now: () => Date.now() });
  root = mkdtempSync(join(tmpdir(), 'replay-escrow-binding-'));
  skillLibrary.configure(true, join(root, 'skills.json'), 50);
  skillLibrary.reset();
});

afterEach(() => {
  backend._setAdapterForTests(null);
  resetApproval();
  reversalEscrow.reset();
  journal.reset();
  journal.configure(true, '', 1000);
  configureCompensationTracker(null);
  setConfirmCodeChannel(null);
  skillLibrary.flush();
  skillLibrary.configure(true, '', 50);
  skillLibrary.reset();
  rmSync(root, { recursive: true, force: true });
});

function armEscrow(): void {
  reversalEscrow.arm({
    now: () => Date.now(),
    hashPort: { capture: async () => HASH_A },
    executorPort: { execute: async () => ({ ok: true }) },
    hotkeyPort: { send: async () => ({ ok: true }) },
    compensationObserver: tracker.record,
  });
}

function grant(t: TestContext, target = dangerousClick): string {
  const deliveries: ConfirmCodeDelivery[] = [];
  setConfirmCodeChannel(value => { deliveries.push({ ...value }); });
  const minted = approval.mintBoundToken('replay escrow binding', {
    target: replayTargetHintOf(target.tool, target.args),
    maxAttempts: 3,
  });
  assert.equal(minted.ok, true);
  if (!minted.ok) throw new Error('mint failed');
  assert.ok(deliveries[0]);
  assert.equal(approval.grantDetailed(minted.pa.token, true, {
    confirmCode: deliveries[0].confirmCode,
  }).ok, true);
  t.after(() => setConfirmCodeChannel(null));
  return minted.pa.token;
}

function installFrames(t: TestContext, initial: 'changed' | 'unchanged' | 'unknown') {
  let mode = initial;
  let dispatched = false;
  const captures: Array<string | undefined> = [];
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
  return {
    captures,
    markDispatched: () => { dispatched = true; },
    setMode: (next: typeof mode) => { mode = next; dispatched = false; },
  };
}

function patchClick(t: TestContext, frames: ReturnType<typeof installFrames>): string[] {
  const calls: string[] = [];
  t.mock.method(system, 'clickMouseSurface', async () => {
    calls.push('click');
    frames.markDispatched();
  });
  return calls;
}

function countMints(t: TestContext): () => number {
  const original = reversalEscrow.mintPlan.bind(reversalEscrow);
  let calls = 0;
  t.mock.method(reversalEscrow, 'mintPlan', async (info: Parameters<typeof reversalEscrow.mintPlan>[0]) => {
    calls++;
    return original(info);
  });
  return () => calls;
}

test('replay escrow binding: default off never mints or queries compensation tracking', async t => {
  armEscrow();
  configureCompensationTracker(tracker);
  const mints = countMints(t);
  const token = grant(t);
  const frames = installFrames(t, 'changed');
  const calls = patchClick(t, frames);
  const result = await replayOneVerified({
    tool: dangerousClick.tool,
    args: { ...dangerousClick.args, approval_token: token },
  }, { ...baseConfig, enableReversibilityLanes: false });
  assert.equal(result.line, 'clicked');
  assert.deepEqual(calls, ['click']);
  assert.equal(mints(), 0);
  assert.equal(result.reversibilityLane, undefined);
  assert.equal(result.compensation, undefined);
});

test('replay escrow binding: lanes on without lifecycle never mint an orphan plan', async t => {
  armEscrow();
  const mints = countMints(t);
  const token = grant(t);
  const frames = installFrames(t, 'changed');
  const calls = patchClick(t, frames);
  const result = await replayOneVerified({
    tool: dangerousClick.tool,
    args: { ...dangerousClick.args, approval_token: token },
  }, { ...baseConfig, actionSpineLifecycle: false });
  assert.equal(result.line, 'clicked');
  assert.deepEqual(calls, ['click']);
  assert.equal(mints(), 0);
  assert.equal(result.reversibilityLane, undefined);
  assert.equal(result.compensation, undefined);
});

test('replay escrow binding: verified dangerous step reserves and consumes the exact minted plan', async t => {
  armEscrow();
  configureCompensationTracker(tracker);
  const token = grant(t);
  const frames = installFrames(t, 'changed');
  const calls = patchClick(t, frames);
  const reservations: Array<Parameters<typeof approval.beginAttempt>[1]> = [];
  const beginAttempt = approval.beginAttempt.bind(approval);
  t.mock.method(approval, 'beginAttempt', (value: string, opts?: Parameters<typeof approval.beginAttempt>[1]) => {
    reservations.push(opts);
    return beginAttempt(value, opts);
  });
  const result = await replayOneVerified({
    tool: dangerousClick.tool,
    args: { ...dangerousClick.args, approval_token: token },
  }, baseConfig);
  assert.equal(result.line, 'clicked');
  assert.deepEqual(calls, ['click']);
  const planId = result.reversibilityLane?.escrow_plan as string;
  assert.equal(typeof planId, 'string');
  assert.equal(reservations.length, 1);
  assert.equal(reservations[0]?.escrow?.planId, planId);
  assert.equal(reservations[0]?.escrow?.semantics, 'file-delete');
  assert.deepEqual(reservations[0]?.target, replayTargetHintOf(dangerousClick.tool, dangerousClick.args));
  assert.equal(result.reversibilityLane?.surface, 'host:1');
  assert.equal(result.reversibilityLane?.target_bound, true);
  assert.equal(result.compensation, undefined);
  assert.equal(approval.status(token).present, false);
  await reversalEscrow.idle();
  const record = reversalEscrow.dumpLedger().find(row => row.planId === planId);
  assert.equal(record?.outcome, 'verified');
  assert.equal(record?.surface, 'host:1');
  assert.equal(record?.targetDigest, computeTargetDigest(replayTargetHintOf(dangerousClick.tool, dangerousClick.args)));
  assert.equal(JSON.stringify(result).includes(record?.targetDigest ?? ''), false);
  assert.equal(JSON.stringify(result).includes(token), false);
});

test('replay escrow binding: no-effect compensates the exact plan and exposes a real receipt', async t => {
  armEscrow();
  configureCompensationTracker(tracker);
  const token = grant(t);
  const frames = installFrames(t, 'unchanged');
  const calls = patchClick(t, frames);
  const result = await replayOneVerified({
    tool: dangerousClick.tool,
    args: { ...dangerousClick.args, approval_token: token },
  }, baseConfig);
  assert.match(result.line, /^FAILED:/);
  assert.deepEqual(calls, ['click']);
  const planId = result.reversibilityLane?.escrow_plan as string;
  assert.equal(typeof planId, 'string');
  assert.equal(result.compensation?.plan_id, planId);
  assert.equal(result.compensation?.disposition, 'wait');
  assert.equal(approval.status(token).present, true);
  assert.equal(approval.status(token).attempts, 1);
  await reversalEscrow.idle();
  await tracker.wait(planId, 1_000);
  assert.equal(tracker.snapshot(planId)?.outcome, 'verified');
  assert.equal(JSON.stringify(result).includes(token), false);
});

test('replay escrow binding: reservation denial aborts the exact plan without compensation', async t => {
  armEscrow();
  configureCompensationTracker(tracker);
  const token = grant(t);
  const frames = installFrames(t, 'changed');
  const calls = patchClick(t, frames);
  t.mock.method(approval, 'beginAttempt', () => false);
  const result = await replayOneVerified({
    tool: dangerousClick.tool,
    args: { ...dangerousClick.args, approval_token: token },
  }, baseConfig);
  assert.match(result.line, /attempt-in-flight-or-budget-exhausted/);
  assert.deepEqual(calls, []);
  assert.equal(approval.status(token).attempts, 0);
  assert.equal(result.compensation, undefined);
  await reversalEscrow.idle();
  const planId = result.reversibilityLane?.escrow_plan as string;
  assert.equal(typeof planId, 'string');
  assert.equal(reversalEscrow.dumpLedger().find(row => row.planId === planId)?.outcome, 'aborted-pre-dispatch');
  assert.equal(tracker.snapshot(planId), null);
});

test('replay escrow binding: pre-boundary executor failure aborts the exact plan', async t => {
  armEscrow();
  configureCompensationTracker(tracker);
  const token = grant(t);
  const result = await gatedReplayOne({
    tool: dangerousClick.tool,
    args: dangerousClick.args,
  }, baseConfig, {
    approvalToken: token,
    exec: async () => { throw new Error('failed before physical boundary'); },
    verifyEffect: async () => true,
  });
  assert.equal(result.ok, false);
  assert.equal(result.executed, true);
  assert.equal(result.compensation, undefined);
  await reversalEscrow.idle();
  const planId = result.reversibilityLane?.escrow_plan as string;
  assert.equal(typeof planId, 'string');
  assert.equal(reversalEscrow.dumpLedger().find(row => row.planId === planId)?.outcome, 'aborted-pre-dispatch');
});

test('replay escrow binding: post-boundary executor uncertainty compensates exactly once', async t => {
  armEscrow();
  configureCompensationTracker(tracker);
  const token = grant(t);
  let boundaryCrossed = false;
  const result = await gatedReplayOne({
    tool: dangerousClick.tool,
    args: dangerousClick.args,
  }, baseConfig, {
    approvalToken: token,
    exec: async (_step, boundary) => {
      boundary?.markDispatched();
      boundaryCrossed = true;
      throw new Error('transport lost after dispatch');
    },
    verifyEffect: async () => null,
  });
  assert.equal(boundaryCrossed, true);
  assert.equal(result.ok, false);
  assert.equal(result.compensation?.disposition, 'wait');
  await reversalEscrow.idle();
  const planId = result.reversibilityLane?.escrow_plan as string;
  await tracker.wait(planId, 1_000);
  assert.equal(tracker.snapshot(planId)?.outcome, 'verified');
  assert.equal(reversalEscrow.dumpLedger().filter(row => row.planId === planId).length, 1);
});

test('replay escrow binding: same-token retry mints a new exact plan', async t => {
  armEscrow();
  configureCompensationTracker(tracker);
  const token = grant(t);
  const frames = installFrames(t, 'unchanged');
  const calls = patchClick(t, frames);
  const first = await replayOneVerified({
    tool: dangerousClick.tool,
    args: { ...dangerousClick.args, approval_token: token },
  }, baseConfig);
  assert.match(first.line, /^FAILED:/);
  const firstPlan = first.reversibilityLane?.escrow_plan as string;
  frames.setMode('changed');
  const second = await replayOneVerified({
    tool: dangerousClick.tool,
    args: { ...dangerousClick.args, approval_token: token },
  }, baseConfig);
  assert.equal(second.line, 'clicked');
  const secondPlan = second.reversibilityLane?.escrow_plan as string;
  assert.notEqual(firstPlan, secondPlan);
  assert.deepEqual(calls, ['click', 'click']);
  await reversalEscrow.idle();
  assert.equal(reversalEscrow.dumpLedger().find(row => row.planId === firstPlan)?.outcome, 'compensated-verified');
  assert.equal(reversalEscrow.dumpLedger().find(row => row.planId === secondPlan)?.outcome, 'verified');
});

test('replay escrow binding: gated replay without verifyEffect keeps the legacy no-mint contract', async t => {
  armEscrow();
  const mints = countMints(t);
  const token = grant(t);
  const result = await gatedReplayOne({
    tool: dangerousClick.tool,
    args: dangerousClick.args,
  }, baseConfig, {
    approvalToken: token,
    exec: async () => 'clicked',
  });
  assert.equal(result.ok, true);
  assert.equal(mints(), 0);
  assert.equal(result.reversibilityLane, undefined);
  assert.equal(result.compensation, undefined);
});

test('replay escrow binding: gated verified replay consumes the exact minted plan', async t => {
  armEscrow();
  configureCompensationTracker(tracker);
  const token = grant(t);
  const result = await gatedReplayOne({
    tool: dangerousClick.tool,
    args: dangerousClick.args,
  }, baseConfig, {
    approvalToken: token,
    exec: async (_step, boundary) => {
      boundary?.markDispatched();
      return 'clicked';
    },
    verifyEffect: async () => true,
  });
  assert.equal(result.ok, true, result.line);
  const planId = result.reversibilityLane?.escrow_plan as string;
  assert.equal(typeof planId, 'string');
  assert.equal(result.compensation, undefined);
  await reversalEscrow.idle();
  assert.equal(reversalEscrow.dumpLedger().find(row => row.planId === planId)?.outcome, 'verified');
});

test('replay escrow binding: target mismatch rejects before mint or dispatch', async t => {
  armEscrow();
  const mints = countMints(t);
  const token = grant(t, {
    tool: 'click_mouse',
    args: { x: 0.1, y: 0.1, surface: 'host:1', target_description: 'send order' },
  });
  const frames = installFrames(t, 'changed');
  const calls = patchClick(t, frames);
  const result = await replayOneVerified({
    tool: dangerousClick.tool,
    args: { ...dangerousClick.args, approval_token: token },
  }, baseConfig);
  assert.match(result.line, /safety-gate-blocked/);
  assert.deepEqual(calls, []);
  assert.equal(mints(), 0);
  assert.equal(result.reversibilityLane, undefined);
});

test('replay escrow binding: replay input cannot supply its own plan id', async t => {
  armEscrow();
  configureCompensationTracker(tracker);
  const token = grant(t);
  const frames = installFrames(t, 'changed');
  const calls = patchClick(t, frames);
  const result = await replayOneVerified({
    tool: dangerousClick.tool,
    args: {
      ...dangerousClick.args,
      approval_token: token,
      escrowPlanId: 'ESC-FAKE-INPUT',
      plan_id: 'ESC-FAKE-INPUT-2',
    },
  }, baseConfig);
  assert.equal(result.line, 'clicked');
  assert.deepEqual(calls, ['click']);
  const planId = result.reversibilityLane?.escrow_plan as string;
  assert.equal(typeof planId, 'string');
  assert.notEqual(planId, 'ESC-FAKE-INPUT');
  assert.notEqual(planId, 'ESC-FAKE-INPUT-2');
  await reversalEscrow.idle();
  assert.deepEqual(reversalEscrow.dumpLedger().map(row => row.planId), [planId]);
});

test('replay escrow binding: macro aggregates only the halted step compensation', async t => {
  armEscrow();
  configureCompensationTracker(tracker);
  const token = grant(t);
  const frames = installFrames(t, 'unchanged');
  const calls = patchClick(t, frames);
  await journal.append({ ts: 1, ...dangerousClick, status: 'SUCCESS' });
  const out = JSON.parse(await createReplayActionsTool(baseConfig).execute({
    confirm: true,
    approval_token: token,
  }));
  assert.equal(out.status, 'PARTIAL_FAILURE', out.execution_log);
  assert.deepEqual(calls, ['click']);
  assert.equal(out.state_anchor.compensation_step, 0);
  assert.ok(out.state_anchor.compensation, JSON.stringify(out));
  assert.equal(out.state_anchor.compensation.plan_id, out.state_anchor.reversibility_lane.escrow_plan, JSON.stringify(out));
  assert.equal(JSON.stringify(out).includes(token), false);
});

test('replay escrow binding: run_skill aggregates the halted step compensation', async t => {
  armEscrow();
  configureCompensationTracker(tracker);
  const token = grant(t);
  const frames = installFrames(t, 'unchanged');
  const calls = patchClick(t, frames);
  const skill = skillLibrary.induce('replay escrow skill', [dangerousClick]);
  assert.ok(skill);
  const out = JSON.parse(await createRunSkillTool(baseConfig).execute({
    id: skill.id,
    confirm: true,
    approval_token: token,
  }));
  assert.equal(out.status, 'PARTIAL_FAILURE', out.execution_log);
  assert.deepEqual(calls, ['click']);
  assert.equal(out.state_anchor.compensation_step, 0);
  assert.equal(out.state_anchor.compensation.plan_id, out.state_anchor.reversibility_lane.escrow_plan);
  assert.equal(JSON.stringify(out).includes(token), false);
});

test('replay escrow binding: sandbox host replay propagates the real compensation receipt', async t => {
  armEscrow();
  configureCompensationTracker(tracker);
  const token = grant(t);
  const frames = installFrames(t, 'unchanged');
  const calls = patchClick(t, frames);
  const results = await physicalBackendReplayExecutor(baseConfig)([{
    kind: 'click_mouse',
    args: { ...dangerousClick.args },
  }], { approvalToken: token, origin: 'test' });
  assert.equal(results.length, 1);
  assert.equal(results[0].ok, false);
  assert.deepEqual(calls, ['click']);
  assert.equal(results[0].compensation?.plan_id, results[0].reversibilityLane?.escrow_plan);
  assert.equal(JSON.stringify(results).includes(token), false);
});




