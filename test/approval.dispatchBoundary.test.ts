import { afterEach, beforeEach, test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import type { Config } from '../src/config.ts';
import { approval, resetApproval, setConfirmCodeChannel, type ConfirmCodeDelivery } from '../src/approval.ts';
import { journal } from '../src/journal.ts';
import * as backend from '../src/physicalBackend.ts';
import { serialize } from '../src/ioMutex.ts';
import { system } from '../src/system.ts';
import { createClickMouseTool, mouseVerify } from '../src/tools/clickMouse.ts';
import { createDragMouseTool } from '../src/tools/dragMouse.ts';

type Executable = { execute: (args: unknown) => Promise<string> };
type ToolKind = 'click_mouse' | 'drag_mouse';
type DispatchMode = 'fallback' | 'atomic' | 'surface';

const deliveries: ConfirmCodeDelivery[] = [];
let writes = 0;
const realNow = Date.now;
const savedLegacy = process.env.DSH_FORCE_LEGACY_SYSTEM;
const config = {
  enableApprovalGate: true,
  enableRiskGate: false,
  dangerPatterns: 'delete,删除',
  riskPatterns: '',
  maxTextLength: 1000,
  focusMaxAgeMs: 60_000,
  enableNotarizationLock: false,
  enableOcr: false,
  enableInteractivityProbe: false,
  enableJournal: false,
  enableUIMemory: false,
  enableActionDynamics: false,
  autoRemember: false,
  verifyActions: false,
  allowUnverifiedDangerous: true,
  dryRun: false,
  adaptiveSettle: false,
  actionSettleMs: 1,
  noopSimilarityThreshold: 0.97,
  regionVerifyRadius: 0,
} as unknown as Config;

function grantedToken(t: TestContext): string {
  deliveries.length = 0;
  setConfirmCodeChannel(delivery => { deliveries.push({ ...delivery }); });
  const pa = approval.request('delete the selected record');
  assert.equal(approval.grantDetailed(pa.token, true, {
    confirmCode: deliveries[0]?.confirmCode,
  }).ok, true);
  t.after(() => setConfirmCodeChannel(null));
  return pa.token;
}

function installAdapter(enableAtomic = false): void {
  const adapter = {
    getDisplays: async () => ({
      ok: true,
      value: { displays: [{ name: 'primary', x: 0, y: 0, width: 1000, height: 1000, primary: true }] },
    }),
    getScreenSize: async () => ({ ok: true, value: { width: 1000, height: 1000 } }),
    health: async () => ({
      ok: true,
      value: { ok: true, version: '0.10.0', screen: { width: 1000, height: 1000 } },
    }),
    takeScreenshot: async () => ({
      ok: true,
      value: {
        width: 1000,
        height: 1000,
        transport: 'base64',
        image_base64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
        dhash: writes > 0 ? 'eeeeeeeeeeeeeeee' : '1111111111111111',
      },
    }),
    clickMouse: async () => {
      writes++;
      return { ok: true, value: undefined };
    },
    dragMouse: async () => {
      writes++;
      return { ok: true, value: undefined };
    },
    atomicAction: async ({ verb }: { verb: string }) => {
      writes++;
      return {
        ok: true,
        value: {
          verb,
          before: { dhash: '1111111111111111', region_dhash: null, frame_id: 1 },
          after: {
            stable: true,
            dhash: 'eeeeeeeeeeeeeeee',
            region_dhash: null,
            region_dhash2: null,
            frame_id: 2,
            stable_distance: 64,
            polls: 1,
            elapsed_ms: 1,
          },
          receipt: { delivery: 'sent' },
        },
      };
    },
  };
  backend._setAdapterForTests(
    adapter as never,
    enableAtomic
      ? { ok: true, version: '0.10.0', screen: { width: 1000, height: 1000 } } as never
      : null,
  );
}

function toolFor(kind: ToolKind, mode: DispatchMode, lifecycle = false, audit = false): Executable {
  const cfg = {
    ...config,
    verifyActions: mode === 'atomic',
    actionSpineLifecycle: lifecycle,
    actionSpineLifecycleAudit: audit,
  } as Config;
  return (kind === 'click_mouse' ? createClickMouseTool(cfg) : createDragMouseTool(cfg)) as Executable;
}

function argsFor(kind: ToolKind, token: string, surface = false): Record<string, unknown> {
  const args = kind === 'click_mouse'
    ? { x: 0.5, y: 0.5, target_description: 'delete record', approval_token: token }
    : { startX: 0.1, startY: 0.1, endX: 0.5, endY: 0.5, target_description: 'delete record', approval_token: token };
  return surface ? { ...args, coordinate_space: 'surface', surface: 'host:0' } : args;
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

function invalidate(kind: 'revoked' | 'expired', token: string): void {
  if (kind === 'revoked') approval.revoke(token);
  else Date.now = () => realNow() + 24 * 60 * 60 * 1000;
}

beforeEach(() => {
  delete process.env.DSH_FORCE_LEGACY_SYSTEM;
  resetApproval();
  journal.reset();
  writes = 0;
  installAdapter();
});

afterEach(() => {
  Date.now = realNow;
  backend._setAdapterForTests(null);
  resetApproval();
  journal.reset();
  setConfirmCodeChannel(null);
  if (savedLegacy === undefined) delete process.env.DSH_FORCE_LEGACY_SYSTEM;
  else process.env.DSH_FORCE_LEGACY_SYSTEM = savedLegacy;
});

for (const toolKind of ['click_mouse', 'drag_mouse'] as const) {
  const modes: DispatchMode[] = toolKind === 'click_mouse'
    ? ['fallback', 'atomic', 'surface']
    : ['fallback', 'atomic'];

  for (const mode of modes) {
    for (const invalidation of ['revoked', 'expired'] as const) {
      test(`${toolKind} ${mode}: ${invalidation} before dispatch blocks the world write`, async t => {
        const token = grantedToken(t);
        if (mode === 'atomic') installAdapter(true);
        let reserved = false;
        let blocker: Promise<void> | undefined;
        const reachedReservation = deferred();
        const beginAttempt = approval.beginAttempt.bind(approval);
        t.mock.method(approval, 'beginAttempt', (value: string, opts?: Parameters<typeof approval.beginAttempt>[1]) => {
          const result = beginAttempt(value, opts);
          if (result && !reserved) {
            reserved = true;
            if (mode === 'atomic') {
              invalidate(invalidation, token);
            } else {
              const queueGate = new Promise<void>(resolve => { releaseQueue = resolve; });
              blocker = serialize(() => queueGate, 0);
              reachedReservation.resolve();
            }
          }
          return result;
        });
        const settlements: Array<string | undefined> = [];
        const aborts: Array<string | undefined> = [];
        const attemptFailed = approval.attemptFailed.bind(approval);
        t.mock.method(approval, 'attemptFailed', (value: string, reason?: string) => {
          settlements.push(reason);
          return attemptFailed(value, reason);
        });
        const abortPreDispatch = approval.abortPreDispatch.bind(approval);
        t.mock.method(approval, 'abortPreDispatch', (value: string, opts: Parameters<typeof approval.abortPreDispatch>[1]) => {
          aborts.push(opts.reason);
          return abortPreDispatch(value, opts);
        });

        const pending = toolFor(toolKind, mode).execute(argsFor(toolKind, token, mode === 'surface'));
        let raw: string;
        if (mode === 'atomic') {
          raw = await pending;
        } else {
          await reachedReservation.promise;
          invalidate(invalidation, token);
          releaseQueue();
          await blocker;
          raw = await pending;
        }

        assert.equal(reserved, true, 'test must reach approval reservation');
        assert.equal(writes, 0, `${toolKind} reached physical dispatch after ${invalidation}`);
        assert.doesNotMatch(raw, /Mouse dragged|"status": "SUCCESS"/);
        assert.deepEqual(settlements, [], 'a blocked dispatch is not a delivery-uncertain failure');
        assert.deepEqual(aborts, ['action exited before physical dispatch boundary'],
          'blocked reservation must use the explicit no-compensation abort settlement');
      });
    }

    test(`${toolKind} ${mode}: valid approval still dispatches exactly once`, async t => {
      const token = grantedToken(t);
      if (mode === 'atomic') installAdapter(true);
      const raw = await toolFor(toolKind, mode).execute(argsFor(toolKind, token, mode === 'surface'));
      assert.equal(writes, 1, raw);
      assert.doesNotMatch(raw, /"status": "FAILED"|^\[Error\]/);
    });

    test(`${toolKind} ${mode}: lifecycle valid approval dispatches once and settles`, async t => {
      const token = grantedToken(t);
      if (mode === 'atomic') installAdapter(true);
      const raw = await toolFor(toolKind, mode, true).execute(argsFor(toolKind, token, mode === 'surface'));
      assert.equal(writes, 1, raw);
      assert.doesNotMatch(raw, /"status": "FAILED"|^\[Error\]/);
      assert.equal(approval.status(token).present, false, `verified or explicitly unverified dispatch consumes consent: ${raw}`);
    });

    test(`${toolKind} ${mode}: lifecycle audit writes one secret-safe marker`, async t => {
      const token = grantedToken(t);
      if (mode === 'atomic') installAdapter(true);
      const raw = await toolFor(toolKind, mode, true, true).execute(argsFor(toolKind, token, mode === 'surface'));
      assert.equal(writes, 1, raw);
      const rows = journal.list(false).filter(entry => entry.tool === 'ACTION_LIFECYCLE');
      assert.equal(rows.length, 1);
      assert.equal(rows[0]?.status, 'MARKER');
      assert.equal(rows[0]?.args.boundaryCrossed, true);
      assert.equal(rows[0]?.args.dispatched, true);
      assert.equal(rows[0]?.args.settlement, 'consumed');
      assert.equal(JSON.stringify(rows).includes(token), false);
      assert.equal(journal.verify().ok, true);
      assert.equal(journal.list(true).some(entry => entry.tool === 'ACTION_LIFECYCLE'), false);
    });

    test(`${toolKind} ${mode}: lifecycle final-guard rejection aborts before dispatch`, async t => {
      const token = grantedToken(t);
      if (mode === 'atomic') installAdapter(true);
      const beginAttempt = approval.beginAttempt.bind(approval);
      t.mock.method(approval, 'beginAttempt', (value: string, opts?: Parameters<typeof approval.beginAttempt>[1]) => {
        const reserved = beginAttempt(value, opts);
        if (reserved) approval.revoke(value);
        return reserved;
      });
      const abortPreDispatch = approval.abortPreDispatch.bind(approval);
      const aborts: Array<string | undefined> = [];
      t.mock.method(approval, 'abortPreDispatch', (value: string, opts: Parameters<typeof approval.abortPreDispatch>[1]) => {
        aborts.push(opts.reason);
        return abortPreDispatch(value, opts);
      });
      const raw = await toolFor(toolKind, mode, true).execute(argsFor(toolKind, token, mode === 'surface'));
      assert.equal(writes, 0, raw);
      assert.doesNotMatch(raw, /Mouse dragged|"status": "SUCCESS"/);
      assert.equal(approval.status(token).attempts ?? 0, 0);
      assert.deepEqual(aborts, ['dispatch-failed']);
    });
  }

  test(`${toolKind} fallback: lifecycle post-boundary uncertainty releases the reservation for retry`, async t => {
    const token = grantedToken(t);
    if (toolKind === 'click_mouse') {
      t.mock.method(system, 'clickMouse', async (...args: unknown[]) => {
        const guard = args[6] as () => Promise<unknown>;
        await guard();
        writes++;
        throw new Error('transport lost after dispatch');
      });
    } else {
      t.mock.method(system, 'dragMouse', async (...args: unknown[]) => {
        const guard = args[4] as () => Promise<unknown>;
        await guard();
        writes++;
        throw new Error('transport lost after dispatch');
      });
    }
    const raw = await toolFor(toolKind, 'fallback', true).execute(argsFor(toolKind, token));
    assert.equal(writes, 1, raw);
    assert.doesNotMatch(raw, /"status": "SUCCESS"|^Mouse dragged/);
    assert.equal(approval.status(token).attempts, 1);
    assert.equal(approval.status(token).present, true);
    assert.equal(approval.beginAttempt(token), true, 'uncertain dispatch must release the in-flight reservation');
    approval.attemptFailed(token, 'test cleanup');
  });

  test(`${toolKind} fallback: lifecycle redemption failure never reports success`, async t => {
    const token = grantedToken(t);
    t.mock.method(approval, 'consume', () => false);
    const raw = await toolFor(toolKind, 'fallback', true).execute(argsFor(toolKind, token));
    assert.equal(writes, 1, raw);
    assert.doesNotMatch(raw, /"status": "SUCCESS"|^Mouse dragged/);
    assert.match(raw, /approval redemption failed/i);
    assert.equal(approval.status(token).attempts, 1);
    assert.equal(approval.status(token).present, true);
  });
}

test('click_mouse lifecycle settles a verification exception without leaking the reservation', async t => {
  const token = grantedToken(t);
  t.mock.method(system, 'clickMouse', async (...args: unknown[]) => {
    const guard = args[6] as () => Promise<unknown>;
    await guard();
    writes++;
  });
  t.mock.method(mouseVerify, 'settleAndVerify', async () => { throw new Error('verifier exploded'); });
  const raw = await createClickMouseTool({ ...config, verifyActions: true, actionSpineLifecycle: true } as Config).execute({
    ...argsFor('click_mouse', token), expected_change: 'dialog opens',
  });
  assert.equal(writes, 1, raw);
  assert.match(raw, /verifier exploded/);
  assert.equal(approval.status(token).attempts, 1);
  assert.equal(approval.status(token).present, true);
  assert.equal(approval.beginAttempt(token), true);
  approval.attemptFailed(token, 'test cleanup');
});

let releaseQueue!: () => void;
