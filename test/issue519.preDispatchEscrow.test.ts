import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import type { Config } from '../src/config.ts';
import {
  approval, computeTargetDigest, resetApproval, setConfirmCodeChannel, type ConfirmCodeDelivery,
} from '../src/approval.ts';
import { reversalEscrow, type ReversalPlan } from '../src/reversalEscrow.ts';
import { system } from '../src/system.ts';
import { contextManager } from '../src/contextManager.ts';
import * as backend from '../src/physicalBackend.ts';
import { pending } from '../src/approval.registry.ts';
import { setAccessibilityProvider, extractInteractiveElements } from '../src/uiExtractor.ts';
import { setFreshnessPort, resetFreshnessProbe } from '../src/popupDetector.ts';
import {
  createClickMouseTool, mouseVerify, notaryEvidence,
} from '../src/tools/clickMouse.ts';
import { createClickElementTool, elementVerify } from '../src/tools/clickElement.ts';
import { createDragMouseTool } from '../src/tools/dragMouse.ts';
import type { BeforeState, CombinedEffect } from '../src/actionVerifier.ts';
import { attachRefuteFace } from '../src/vlm/refute.ts';
import { CompensationTracker, configureCompensationTracker } from '../src/compensationTracker.ts';

type ToolKind = 'click_mouse' | 'click_element' | 'drag_mouse';
type Executable = { execute: (args: unknown) => Promise<string> };
const HASH_A = '0'.repeat(64);
const realNow = Date.now;
const originalSystem = {
  clickMouse: system.clickMouse.bind(system),
  dragMouse: system.dragMouse.bind(system),
  getScreenSize: system.getScreenSize.bind(system),
  captureScreen: system.captureScreen.bind(system),
};
const originalNotary = {
  readOcrLabel: notaryEvidence.readOcrLabel.bind(notaryEvidence),
  readStructuralName: notaryEvidence.readStructuralName.bind(notaryEvidence),
};
const originalVerify = {
  before: mouseVerify.captureBefore,
  settle: mouseVerify.settleAndVerify,
  elementBefore: elementVerify.captureBefore,
  elementSettle: elementVerify.settleAndVerify,
};
let now = 1_700_000_000_000;
let writes = { clicks: 0, drags: 0 };
let atomicDrags = 0;
let compensations: Array<{ method: string; label: string }> = [];
let hotkeys: string[][] = [];
let screenHash = '01'.repeat(32);
let nextScreenHash = '01'.repeat(32);
let compensationTracker: CompensationTracker | null = null;

const baseConfig = {
  enableApprovalGate: true,
  enableRiskGate: true,
  enableReversibilityLanes: true,
  dangerPatterns: 'delete,删除',
  riskPatterns: '',
  maxTextLength: 1000,
  focusMaxAgeMs: 60_000,
  enableNotarizationLock: false,
  notarySemanticHandshake: true,
  enableOcr: false,
  ocrLang: 'eng',
  verifyActions: true,
  dryRun: false,
  allowUnverifiedDangerous: false,
  adaptiveSettle: false,
  actionSettleMs: 1,
  noopSimilarityThreshold: 0.97,
  regionVerifyRadius: 0.15,
  physicsRules: '',
  intentVerify: false,
  autoRemember: false,
  enableUIMemory: false,
  enableActionDynamics: false,
  enableInteractivityProbe: false,
  enableRefuteCourt: false,
  enableJournal: false,
} as unknown as Config;

function fakeBefore(): BeforeState {
  return { screen: 'ab', region: null, focus: null };
}
function fakeEffect(detected: boolean): CombinedEffect {
  return {
    detected,
    screen: { effect_detected: detected, similarity_pct: detected ? 50 : 99.9, distance: detected ? 32 : 1 },
    region: null,
    scale: detected ? 'page-level' : 'none',
    afterBuffer: Buffer.alloc(0),
    afterHash: detected ? '10'.repeat(32) : HASH_A,
    oscillation: null,
  };
}
function armEscrow(): void {
  reversalEscrow.arm({
    now: () => now,
    storage: null,
    focusPort: { current: async () => 'Offline test window' },
    hashPort: { capture: async () => HASH_A },
    clipboardPort: { backup: async () => null, restore: async () => true },
    executorPort: {
      execute: async (step, _plan: ReversalPlan) => {
        compensations.push({ method: step.method, label: step.label });
        return { ok: true };
      },
    },
    hotkeyPort: {
      send: async keys => { hotkeys.push([...keys]); return { ok: true }; },
    },
    ...(compensationTracker ? { compensationObserver: compensationTracker.record } : {}),
  });
}
function installAtomicDrag(detected: boolean): void {
  backend._setAdapterForTests({
    takeScreenshot: async () => ({
      ok: true,
      value: {
        width: 1000, height: 1000, transport: 'base64', dhash: screenHash,
        image_base64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      },
    }),
    atomicAction: async () => {
      atomicDrags++;
      writes.drags++;
      return {
        ok: true,
        value: {
          verb: 'drag_mouse',
          before: { dhash: '01'.repeat(32), region_dhash: null, frame_id: 1 },
          after: {
            stable: true, dhash: nextScreenHash, region_dhash: null, region_dhash2: null,
            frame_id: 2, stable_distance: detected ? 64 : 0, polls: 1, elapsed_ms: 1,
          },
          receipt: { delivery: 'sent' },
        },
      };
    },
  } as never, { ok: true, version: '0.10.0', screen: { width: 1000, height: 1000 } } as never);
  assert.equal(backend.wideMyelinAvailable(), true, 'atomic drag adapter must be available');
}
function enableCompensationTracking(): CompensationTracker {
  compensationTracker = new CompensationTracker({ now: () => now });
  configureCompensationTracker(compensationTracker);
  armEscrow();
  return compensationTracker;
}
function grantedToken(description = 'delete file'): string {
  const deliveries: ConfirmCodeDelivery[] = [];
  setConfirmCodeChannel(delivery => { deliveries.push({ ...delivery }); });
  const requested = approval.request(description, { maxAttempts: 3 });
  assert.equal(approval.grantDetailed(requested.token, true, {
    confirmCode: deliveries.find(d => d.token === requested.token)?.confirmCode,
  }).ok, true);
  return requested.token;
}
function toolFor(kind: ToolKind, config: Config): Executable {
  if (kind === 'click_mouse') return createClickMouseTool(config) as Executable;
  if (kind === 'click_element') return createClickElementTool(config) as Executable;
  return createDragMouseTool(config) as Executable;
}
async function runTool(kind: ToolKind, token: string, config = baseConfig): Promise<any> {
  const args: Record<string, unknown> = kind === 'drag_mouse'
    ? { startX: 0.1, startY: 0.1, endX: 0.5, endY: 0.5, target_description: 'delete file', approval_token: token }
    : { target_description: 'delete file', approval_token: token };
  if (kind === 'click_mouse') Object.assign(args, { x: 0.5, y: 0.5 });
  if (kind === 'click_element') {
    const target = (await extractInteractiveElements()).find(el => el.name === 'delete file');
    assert.ok(target, 'fake accessibility tree must contain the delete target');
    Object.assign(args, { id: target.id });
  }
  const raw = await toolFor(kind, config).execute(args);
  return raw.startsWith('{') ? JSON.parse(raw) : { raw };
}
async function assertAborted(token: string): Promise<void> {
  await reversalEscrow.idle();
  assert.deepEqual(reversalEscrow.dumpInFlight(), [], 'pre-dispatch exit must leave no plan for TTL sweep');
  const records = reversalEscrow.dumpLedger().filter(record => record.approvalToken === token);
  assert.equal(records.at(-1)?.outcome, 'aborted-pre-dispatch');
  assert.equal(records.at(-1)?.trigger, 'pre-dispatch-aborted');
  now += 300_000;
  await reversalEscrow.sweep();
  await reversalEscrow.idle();
  assert.deepEqual(compensations, [], 'pre-dispatch abort must execute no compensation step');
  assert.deepEqual(hotkeys, [], 'pre-dispatch abort must never send Ctrl+Z');
}

beforeEach(() => {
  compensationTracker = null;
  configureCompensationTracker(null);
  resetApproval();
  reversalEscrow.reset();
  attachRefuteFace(null);
  now = 1_700_000_000_000;
  Date.now = () => now;
  writes = { clicks: 0, drags: 0 };
  atomicDrags = 0;
  compensations = [];
  hotkeys = [];
  screenHash = '01'.repeat(32);
  nextScreenHash = '01'.repeat(32);
  backend._setAdapterForTests({
    takeScreenshot: async () => ({
      ok: true,
      value: {
        width: 1000, height: 1000, transport: 'base64', dhash: screenHash,
        image_base64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      },
    }),
  } as never, null);
  system.getScreenSize = async () => ({ width: 1000, height: 1000 });
  system.clickMouse = async (...args: unknown[]) => {
    const guard = args[6] as (() => Promise<unknown>) | undefined;
    await guard?.();
    writes.clicks++;
  };
  system.dragMouse = async (...args: unknown[]) => {
    const guard = args[4] as (() => Promise<unknown>) | undefined;
    await guard?.();
    screenHash = nextScreenHash;
    writes.drags++;
  };
  notaryEvidence.readOcrLabel = async () => 'delete file';
  notaryEvidence.readStructuralName = async () => null;
  mouseVerify.captureBefore = async () => fakeBefore();
  mouseVerify.settleAndVerify = async () => fakeEffect(true);
  elementVerify.captureBefore = async () => fakeBefore();
  elementVerify.settleAndVerify = async () => fakeEffect(true);
  setFreshnessPort({
    groundingHash: () => HASH_A,
    captureCurrentHash: async () => HASH_A,
  });
  setAccessibilityProvider(async () => ({
    children: [{ role: 'button', name: 'delete file', rect: { x: 400, y: 500, width: 100, height: 40 } }],
  }));
  armEscrow();
});

afterEach(() => {
  backend._setAdapterForTests(null);
  Date.now = realNow;
  system.clickMouse = originalSystem.clickMouse;
  system.dragMouse = originalSystem.dragMouse;
  system.getScreenSize = originalSystem.getScreenSize;
  system.captureScreen = originalSystem.captureScreen;
  attachRefuteFace(null);
  notaryEvidence.readOcrLabel = originalNotary.readOcrLabel;
  notaryEvidence.readStructuralName = originalNotary.readStructuralName;
  mouseVerify.captureBefore = originalVerify.before;
  mouseVerify.settleAndVerify = originalVerify.settle;
  elementVerify.captureBefore = originalVerify.elementBefore;
  elementVerify.settleAndVerify = originalVerify.elementSettle;
  setAccessibilityProvider(null as never);
  resetFreshnessProbe();
  reversalEscrow.reset();
  resetApproval();
  compensationTracker = null;
  configureCompensationTracker(null);
});

for (const kind of ['click_mouse', 'click_element', 'drag_mouse'] as const) {
  test(`issue 519: ${kind} stale evidence after mint aborts before TTL without compensation`, async t => {
    const config = {
      ...baseConfig,
      enableNotarizationLock: true,
      enableOcr: true,
    } as Config;
    if (kind === 'click_mouse') {
      t.mock.method(system, 'getScreenSize', async () => {
        now += 11_000;
        return { width: 1000, height: 1000 };
      });
    } else if (kind === 'click_element') {
      t.mock.method(elementVerify, 'captureBefore', async () => {
        now += 11_000;
        return fakeBefore();
      });
    } else {
      t.mock.method(system, 'getScreenSize', async () => {
        now += 11_000;
        return { width: 1000, height: 1000 };
      });
    }
    const token = grantedToken();
    const result = await runTool(kind, token, config);
    assert.equal(result.state_anchor.reason, 'notary-evidence-stale');
    assert.deepEqual(writes, { clicks: 0, drags: 0 }, 'rejection must perform zero physical writes');
    assert.equal(approval.status(token).attempts, 0);
    assert.equal(pending.get(token)?.inFlight ?? 0, 0);
    await assertAborted(token);
  });

  test(`issue 519: ${kind} final guard rejection releases its reservation without compensation`, async t => {
    const token = grantedToken();
    const beginAttempt = approval.beginAttempt.bind(approval);
    t.mock.method(approval, 'beginAttempt', (value: string, opts?: Parameters<typeof approval.beginAttempt>[1]) => {
      const reserved = beginAttempt(value, opts);
      if (reserved) approval.revoke(value);
      return reserved;
    });
    const abortPreDispatch = approval.abortPreDispatch.bind(approval);
    let releaseReservation: boolean | undefined;
    t.mock.method(approval, 'abortPreDispatch', (value: string, opts: Parameters<typeof approval.abortPreDispatch>[1]) => {
      releaseReservation = opts.releaseReservation;
      return abortPreDispatch(value, opts);
    });
    const result = await runTool(kind, token);
    if (kind === 'drag_mouse') assert.match(result.raw, /safety-gate-blocked/);
    else assert.match(result.state_anchor.error, /safety-gate-blocked/);
    assert.deepEqual(writes, { clicks: 0, drags: 0 });
    assert.equal(releaseReservation, true, 'the abort must release this invocation’s own reservation');
    await assertAborted(token);
  });

  test(`issue 519: ${kind} incomplete dry-run aborts instead of compensating a nonexistent write`, async t => {
    const token = grantedToken();
    if (kind === 'drag_mouse') {
      t.mock.method(system, 'dragMouse', async () => {
        throw new Error('dry-run transport failed before completion');
      });
    } else {
      t.mock.method(system, 'clickMouse', async () => {
        throw new Error('dry-run transport failed before completion');
      });
    }

    const result = await runTool(kind, token, { ...baseConfig, dryRun: true } as Config);
    if (kind === 'drag_mouse') assert.match(result.raw, /dry-run transport failed before completion/);
    else {
      assert.equal(result.status, 'FAILED');
      assert.match(result.state_anchor.error, /dry-run transport failed before completion/);
    }
    assert.deepEqual(writes, { clicks: 0, drags: 0 });
    assert.equal(approval.status(token).attempts, 0, 'an incomplete dry-run has not used the approval attempt');
    assert.equal(pending.get(token)?.inFlight ?? 0, 0);
    await assertAborted(token);
  });

  for (const detected of [true, false]) {
    test(`issue 519: ${kind} dispatched ${detected ? 'success' : 'no-effect'} keeps existing escrow semantics`, async () => {
      const token = grantedToken();
      nextScreenHash = detected ? '10'.repeat(32) : '01'.repeat(32);
      if (kind === 'drag_mouse') {
        backend._setAdapterForTests({
          takeScreenshot: async () => ({
            ok: true,
            value: {
              width: 1000, height: 1000, transport: 'base64', dhash: screenHash,
              image_base64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
            },
          }),
          atomicAction: async () => {
            atomicDrags++;
            writes.drags++;
            return {
              ok: true,
              value: {
                verb: 'drag_mouse',
                before: { dhash: '01'.repeat(32), region_dhash: null, frame_id: 1 },
                after: {
                  stable: true, dhash: nextScreenHash, region_dhash: null, region_dhash2: null,
                  frame_id: 2, stable_distance: detected ? 64 : 0, polls: 1, elapsed_ms: 1,
                },
                receipt: { delivery: 'sent' },
              },
            };
          },
        } as never, { ok: true, version: '0.10.0', screen: { width: 1000, height: 1000 } } as never);
        assert.equal(backend.wideMyelinAvailable(), true, 'atomic drag adapter must be available');
      }
      mouseVerify.settleAndVerify = async () => fakeEffect(detected);
      elementVerify.settleAndVerify = async () => fakeEffect(detected);
      const result = await runTool(kind, token, { ...baseConfig, actionSettleMs: 100 });
      assert.equal(result.status, 'SUCCESS', JSON.stringify({ result, atomicDrags }));
      assert.equal(writes.clicks + writes.drags, 1);
      if (kind === 'drag_mouse') assert.equal(atomicDrags, 1, 'drag must use the atomic test adapter');
      await reversalEscrow.idle();
      const record = reversalEscrow.dumpLedger().filter(row => row.approvalToken === token).at(-1);
      const expectedHint = kind === 'click_mouse'
        ? { tool: 'click_mouse' as const, x: 0.5, y: 0.5, target_description: 'delete file' }
        : kind === 'click_element'
          ? { tool: 'click_element' as const, target_description: 'delete file' }
          : { tool: 'drag_mouse' as const, target_description: 'delete file' };
      assert.equal(result.state_anchor.reversibility_lane.target_bound, true);
      assert.equal(record?.targetDigest, computeTargetDigest(expectedHint));
      assert.deepEqual(reversalEscrow.dumpInFlight(), []);
      if (detected) {
        assert.equal(result.state_anchor.acceptance.verdict, 'verified', JSON.stringify(result));
        assert.equal(approval.validate(token), false);
        assert.equal(record?.outcome, 'verified');
        assert.deepEqual(compensations, []);
        assert.deepEqual(hotkeys, []);
      } else {
        assert.equal(result.state_anchor.acceptance.verdict, 'retry-allowed');
        assert.equal(approval.status(token).attempts, 1);
        assert.equal(pending.get(token)?.inFlight ?? 0, 0);
        assert.equal(record?.outcome, 'compensated-verified');
        assert.ok(compensations.length > 0, 'a real dispatched no-effect must still compensate');
        assert.deepEqual(hotkeys, [['ctrl', 'z']]);
      }
    });
  }
}

for (const kind of ['click_mouse', 'drag_mouse'] as const) {
  test(`issue 519: ${kind} compensation anchor is opt-in and reports the real deferred receipt`, async () => {
    const tracker = enableCompensationTracking();
    nextScreenHash = '01'.repeat(32);
    if (kind === 'drag_mouse') installAtomicDrag(false);
    mouseVerify.settleAndVerify = async () => fakeEffect(false);
    const token = grantedToken();
    const result = await runTool(kind, token, {
      ...baseConfig,
      actionSpineLifecycle: true,
      actionSpineCompensationLifecycle: true,
    } as Config);
    assert.equal(result.status, 'SUCCESS', JSON.stringify(result));
    const planId = result.state_anchor.reversibility_lane.escrow_plan as string;
    assert.equal(typeof planId, 'string');
    assert.deepEqual(result.state_anchor.compensation, {
      plan_id: planId,
      status: result.state_anchor.compensation.status,
      disposition: 'wait',
      reason_code: 'compensation-in-flight',
    });
    assert.ok(
      ['requested', 'claimed', 'executing', 'verifying'].includes(result.state_anchor.compensation.status),
      'deferred pointer anchor must report a real in-flight compensation snapshot',
    );
    assert.equal(JSON.stringify(result).includes(token), false);
    await reversalEscrow.idle();
    assert.equal(tracker.snapshot(planId)?.outcome, 'verified');
  });

  test(`issue 519: ${kind} compensation lifecycle off preserves the legacy output shape`, async () => {
    nextScreenHash = '01'.repeat(32);
    if (kind === 'drag_mouse') installAtomicDrag(false);
    mouseVerify.settleAndVerify = async () => fakeEffect(false);
    const token = grantedToken();
    const result = await runTool(kind, token, {
      ...baseConfig,
      actionSpineLifecycle: true,
      actionSpineCompensationLifecycle: false,
    } as Config);
    assert.equal(result.status, 'SUCCESS', JSON.stringify(result));
    assert.equal(result.state_anchor.compensation, undefined);
    assert.equal(writes.clicks + writes.drags, 1);
  });
}

test('issue 519: click_mouse catch exposes compensation only on the structured failure receipt', async t => {
  const tracker = enableCompensationTracking();
  t.mock.method(system, 'clickMouse', async (...args: unknown[]) => {
    const guard = args[6] as (() => Promise<unknown>) | undefined;
    await guard?.();
    writes.clicks++;
    throw new Error('transport lost after dispatch');
  });
  const token = grantedToken();
  const result = await runTool('click_mouse', token, {
    ...baseConfig,
    actionSpineLifecycle: true,
    actionSpineCompensationLifecycle: true,
  } as Config);
  assert.equal(result.status, 'FAILED');
  assert.equal(result.state_anchor.compensation.disposition, 'wait');
  assert.equal(JSON.stringify(result).includes(token), false);
  await reversalEscrow.idle();
  const planId = reversalEscrow.dumpLedger().find(row => row.approvalToken === token)?.planId;
  assert.ok(planId);
  assert.equal(tracker.snapshot(planId)?.outcome, 'verified');
});

test('issue 519: drag_mouse catch keeps its legacy string dialect while compensation remains observable', async t => {
  const tracker = enableCompensationTracking();
  t.mock.method(system, 'dragMouse', async (...args: unknown[]) => {
    const guard = args[4] as (() => Promise<unknown>) | undefined;
    await guard?.();
    writes.drags++;
    throw new Error('transport lost after dispatch');
  });
  const token = grantedToken();
  const result = await runTool('drag_mouse', token, {
    ...baseConfig,
    actionSpineLifecycle: true,
    actionSpineCompensationLifecycle: true,
  } as Config);
  assert.match(result.raw, /^\[Error\]: Drag operation failed\./);
  assert.equal(result.raw.includes('"compensation"'), false);
  await reversalEscrow.idle();
  const planId = reversalEscrow.dumpLedger().find(row => row.approvalToken === token)?.planId;
  assert.ok(planId);
  assert.equal(tracker.snapshot(planId)?.outcome, 'verified');
});

test('issue 519: click_mouse refutation-court rejection closes its pre-reservation plan', async () => {
  const token = grantedToken();
  attachRefuteFace({
    primaryId: 'offline-primary',
    brains: [{
      id: 'offline-second-opinion',
      configured: true,
      chatJson: async () => ({
        ok: true,
        value: {
          verdict: 'refuted',
          confidence: 0.9,
          reason: 'the target description contradicts the screen',
        },
        raw: '{}',
      }),
    }],
  });
  system.captureScreen = async () => Buffer.from('offline in-memory frame');
  const result = await runTool('click_mouse', token, { ...baseConfig, enableRefuteCourt: true });
  assert.match(result.state_anchor.error, /guard: refute-court/);
  assert.deepEqual(writes, { clicks: 0, drags: 0 });
  assert.equal(approval.status(token).attempts, 0, 'court rejection precedes beginAttempt');
  await assertAborted(token);
});

test('issue 519: click_element capture exception after mint aborts before reservation', async t => {
  const token = grantedToken();
  t.mock.method(elementVerify, 'captureBefore', async () => {
    throw new Error('offline capture failed before dispatch');
  });
  const result = await runTool('click_element', token);
  assert.equal(result.status, 'FAILED');
  assert.deepEqual(writes, { clicks: 0, drags: 0 });
  assert.equal(approval.status(token).attempts, 0);
  await assertAborted(token);
});

test('issue 519: minted plan closes when approval reservation is denied', async t => {
  const token = grantedToken();
  t.mock.method(approval, 'beginAttempt', () => false);
  const result = await runTool('click_mouse', token);
  assert.equal(result.state_anchor.reason, 'attempt-in-flight-or-budget-exhausted');
  assert.deepEqual(writes, { clicks: 0, drags: 0 });
  assert.equal(approval.status(token).attempts, 0);
  assert.equal(pending.get(token)?.inFlight ?? 0, 0);
  await assertAborted(token);
});

test('issue 519: final screenshot recheck after reservation aborts and refunds the unused attempt', async t => {
  const token = grantedToken();
  const map = { x: 0, y: 0, width: 0.5, height: 0.5, screen_width: 1000, screen_height: 1000 };
  let reads = 0;
  t.mock.method(contextManager, 'screenshotCoordinates', () => (++reads <= 2 ? map : undefined));
  const raw = await toolFor('click_mouse', baseConfig).execute({
    x: 0.5, y: 0.5, target_description: 'delete file', approval_token: token,
    coordinate_space: 'screenshot', screenshot_id: 7, session_id: 'offline-session',
  });
  const result = JSON.parse(raw);
  assert.equal(result.status, 'FAILED');
  assert.match(result.state_anchor.error, /superseded before dispatch/);
  assert.equal(reads, 3);
  assert.deepEqual(writes, { clicks: 0, drags: 0 });
  assert.equal(approval.status(token).attempts, 0, 'a definitely unused attempt must be refunded');
  assert.equal(pending.get(token)?.inFlight ?? 0, 0);
  await assertAborted(token);
});

test('issue 519: exception after the dispatch boundary still compensates uncertain delivery', async t => {
  const token = grantedToken();
  t.mock.method(system, 'clickMouse', async (...args: unknown[]) => {
    const guard = args[6] as () => Promise<unknown>;
    await guard();
    writes.clicks++;
    throw new Error('transport lost after dispatch');
  });
  const result = await runTool('click_mouse', token);
  assert.equal(result.status, 'FAILED');
  assert.equal(writes.clicks, 1);
  await reversalEscrow.idle();
  const record = reversalEscrow.dumpLedger().filter(row => row.approvalToken === token).at(-1);
  assert.equal(record?.outcome, 'compensated-verified');
  assert.ok(compensations.length > 0);
  assert.deepEqual(hotkeys, [['ctrl', 'z']]);
  assert.equal(pending.get(token)?.inFlight ?? 0, 0);
});

test('issue 519: click_element without escrow refunds a reservation when system exits before its guard', async t => {
  const token = grantedToken();
  const config = { ...baseConfig, enableReversibilityLanes: false } as Config;
  let failBeforeDispatch = true;
  t.mock.method(system, 'clickMouse', async (...args: unknown[]) => {
    const guard = args[6] as () => Promise<unknown>;
    if (failBeforeDispatch) {
      failBeforeDispatch = false;
      throw new Error('transport failed before dispatch guard');
    }
    await guard();
    writes.clicks++;
  });

  const first = await runTool('click_element', token, config);
  assert.equal(first.status, 'FAILED');
  assert.deepEqual(writes, { clicks: 0, drags: 0 });
  assert.equal(approval.status(token).attempts, 0, 'definite pre-dispatch failure must refund the attempt');
  assert.equal(pending.get(token)?.inFlight ?? 0, 0, 'ordinary approval must not retain an inFlight reservation');
  await reversalEscrow.idle();
  assert.deepEqual(reversalEscrow.dumpInFlight(), []);
  assert.deepEqual(reversalEscrow.dumpLedger().filter(record => record.approvalToken === token), [],
    'disabled reversibility lanes must not mint or settle an escrow plan');
  assert.deepEqual(compensations, []);
  assert.deepEqual(hotkeys, []);

  const retry = await runTool('click_element', token, config);
  assert.equal(retry.status, 'SUCCESS', JSON.stringify(retry));
  assert.equal(writes.clicks, 1);
  assert.equal(approval.validate(token), false, 'verified retry consumes the same approval token');
});

test('issue 519: plan-specific abort cannot close or release a newer same-token plan', async () => {
  const token = grantedToken();
  const first = await reversalEscrow.mintPlan({
    semantics: 'file-delete', description: 'delete file', approvalToken: token, tool: 'click_mouse',
  });
  const second = await reversalEscrow.mintPlan({
    semantics: 'file-delete', description: 'delete file', approvalToken: token, tool: 'click_mouse',
  });
  assert.equal(first.ok, true);
  assert.equal(second.ok, true);
  if (!first.ok || !second.ok) return;
  assert.equal(approval.beginAttempt(token, {
    escrow: { planId: second.plan.planId, semantics: 'file-delete' },
  }), true);

  approval.abortPreDispatch(token, {
    planId: first.plan.planId, releaseReservation: false, reason: 'older invocation exited',
  });
  await reversalEscrow.idle();
  assert.deepEqual(reversalEscrow.dumpInFlight().map(plan => plan.planId), [second.plan.planId]);
  assert.equal(pending.get(token)?.inFlight ?? 0, 1, 'old abort must not release the newer reservation');
  assert.equal(approval.status(token).attempts, 1);

  approval.abortPreDispatch(token, {
    planId: second.plan.planId, releaseReservation: true, reason: 'newer invocation exited',
  });
  await assertAborted(token);
  assert.equal(approval.status(token).attempts, 0);
  assert.equal(pending.get(token)?.inFlight ?? 0, 0);
});
