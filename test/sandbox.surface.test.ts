import { afterEach, test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { apply } from '../src/sandbox/index.ts';
import { SandboxEngineImpl } from '../src/sandbox/engine.ts';
import { MuscleMemoryStore, stepSignature } from '../src/sandbox/memory.ts';
import { createDefaultIdGenerator, type HostExecutor, type RehearsalOutcome, type SandboxAction } from '../src/sandbox/types.ts';
import { sniffHostObservation } from '../src/sandbox/events.ts';
import { physicalBackendHostExecutor } from '../src/sandbox/apply.ts';
import { makeScore } from '../src/doctorEvents.ts';
import { DOCTOR_VERDICT_EVENT } from '../src/doctorEvents.ts';
import { approval, resetApproval, setConfirmCodeChannel, type ConfirmCodeDelivery } from '../src/approval.ts';
import { replayTargetHintOf } from '../src/replayCore.ts';
import * as backend from '../src/physicalBackend.ts';
import { system } from '../src/system.ts';
import { sandboxLog } from '../src/sandbox/log.ts';
import { journal } from '../src/journal.ts';
import { CausalSpine } from '../src/kernel/causalSpine.ts';

const FP = '01'.repeat(32);
const engines: SandboxEngineImpl[] = [];

afterEach(() => {
  while (engines.length > 0) engines.pop()!.reset();
});

function fixture(surface?: string | null, steps: SandboxAction[] = [
  { kind: 'click_mouse', args: { x: 0.5, y: 0.5, target_description: 'open panel' } },
]) {
  const dispatched: SandboxAction[] = [];
  const executor: HostExecutor = {
    executeAction: async action => {
      dispatched.push(action);
      return { ok: true, note: 'offline executor' };
    },
  };
  const engine = new SandboxEngineImpl(null, new MuscleMemoryStore());
  engine.configure({});
  engine.wireHostExecutor(executor);
  engines.push(engine);
  const outcome: RehearsalOutcome = {
    chainId: `chain-surface-${String(surface)}`, snapshotId: 'snap-surface', verdict: 'passed',
    steps: steps.map((action, index) => ({
      index, action, effectDetected: true, expectationMet: null, latencyMs: 1,
    })),
    failedAtIndex: null, score: makeScore(50)!, verificationLayers: [],
    totalLatencyMs: 1, chainTip: 'tip-surface', reportPath: 'in-memory',
    entrySceneFingerprint: FP,
    ...(surface !== undefined ? { entrySceneSurface: surface } : {}),
    createdAt: 1,
  } as RehearsalOutcome;
  const consolidated = engine.consolidate(outcome, 'approved');
  assert.ok(consolidated.ok && consolidated.value);
  return { engine, dispatched, entryId: consolidated.value!.id };
}

function note(engine: SandboxEngineImpl, surface?: string | null): void {
  (engine.noteHostObservation as (fp: string, surface?: string | null) => void)(FP, surface);
}

function token(engine: SandboxEngineImpl, entryId: string, surface?: string | null): string {
  return (engine.requestReplayToken as (id: string, surface?: string | null) => string)(entryId, surface);
}

function grantedBoundToken(t: TestContext, action: SandboxAction, maxAttempts = 4): string {
  const deliveries: ConfirmCodeDelivery[] = [];
  setConfirmCodeChannel(value => { deliveries.push({ ...value }); });
  const minted = approval.mintBoundToken('sandbox object bound action', {
    target: replayTargetHintOf(action.kind, action.args), maxAttempts,
  });
  assert.equal(minted.ok, true, !minted.ok
    ? `${minted.reason}: ${JSON.stringify(replayTargetHintOf(action.kind, action.args))}`
    : 'mint failed');
  if (!minted.ok) throw new Error('mint failed');
  assert.ok(deliveries[0]);
  const grant = approval.grantDetailed(minted.pa.token, true, { confirmCode: deliveries[0].confirmCode });
  assert.equal(grant.ok, true, !grant.ok ? JSON.stringify(grant) : 'grant failed');
  t.after(() => setConfirmCodeChannel(null));
  return minted.pa.token;
}

async function replay(engine: SandboxEngineImpl, entryId: string, confirmToken: string, surface?: string | null) {
  return engine.replayOnHost(entryId, {
    confirmToken,
    ...(surface !== undefined ? { surface } : {}),
  } as never);
}

test('sandbox legacy fingerprint gate keeps untagged primary-screen replay working', async () => {
  const { engine, dispatched, entryId } = fixture();
  note(engine);
  const out = await replay(engine, entryId, token(engine, entryId));
  assert.equal(out.verdict, 'confirmed');
  assert.equal(dispatched.length, 1);
});

test('sandbox identical fingerprints cannot authorize another surface', async () => {
  const { engine, dispatched, entryId } = fixture('host:1');
  note(engine, 'host:2');
  const out = await replay(engine, entryId, token(engine, entryId, 'host:2'), 'host:2');
  assert.equal(out.verdict, 'failed');
  assert.equal(dispatched.length, 0);
});

test('sandbox legacy entry cannot borrow an explicitly tagged secondary observation', async () => {
  const { engine, dispatched, entryId } = fixture();
  note(engine, 'host:1');
  const out = await replay(engine, entryId, token(engine, entryId, 'host:1'), 'host:1');
  assert.equal(out.verdict, 'failed');
  assert.equal(dispatched.length, 0);
});

test('sandbox explicit same-surface observation replays and confirm token is surface-bound', async () => {
  const { engine, dispatched, entryId } = fixture('host:1');
  note(engine, 'host:1');
  const snapshot = await engine.createSnapshot();
  assert.ok(snapshot.ok);
  assert.equal(snapshot.value.screenDhash, FP);
  assert.equal(snapshot.value.surface, 'host:1');
  const out = await replay(engine, entryId, token(engine, entryId, 'host:1'), 'host:1');
  assert.equal(out.verdict, 'confirmed');
  assert.equal(dispatched.length, 1);

  const second = fixture('host:1');
  note(second.engine, 'host:1');
  const wrongTarget = await replay(
    second.engine, second.entryId, token(second.engine, second.entryId, 'host:1'), 'host:2',
  );
  assert.equal(wrongTarget.verdict, 'failed');
  assert.equal(second.dispatched.length, 0);
});

test('sandbox malformed surface observation is ignored without poisoning valid evidence', async () => {
  const { engine, dispatched, entryId } = fixture('host:1');
  note(engine, '');
  note(engine, 'host:1');
  const out = await replay(engine, entryId, token(engine, entryId, 'host:1'), 'host:1');
  assert.equal(out.verdict, 'confirmed');
  assert.equal(dispatched.length, 1);
});

test('sandbox memory signatures and recall keep surfaces isolated while legacy null stays canonical', (t) => {
  t.mock.method(Date, 'now', () => 1_700_000_000_000);
  const steps: SandboxAction[] = [{ kind: 'click_mouse', args: { x: 0.5, y: 0.5 } }];
  assert.equal(stepSignature(steps), stepSignature(steps, null));
  assert.notEqual(stepSignature(steps), stepSignature(steps, 'host:0'));
  assert.notEqual(stepSignature(steps, 'host:0'), stepSignature(steps, 'host:1'));

  const store = new MuscleMemoryStore();
  const idGen = createDefaultIdGenerator();
  const primary = store.consolidate(idGen, 'open panel', 'legacy', steps, FP);
  const reinforced = store.consolidate(idGen, 'open panel again', 'legacy-null', steps, FP, null);
  const explicit = store.consolidate(idGen, 'open panel', 'secondary', steps, FP, 'host:1');
  assert.equal(reinforced.id, primary.id);
  assert.equal(primary.rehearsalPassCount, 2);
  assert.notEqual(explicit.id, primary.id);
  assert.equal(store.size(), 2);

  const secondaryHits = store.recall({ text: 'open panel', currentSceneFingerprint: FP, currentSurface: 'host:1' });
  assert.equal(secondaryHits[0]?.entry.id, explicit.id);
  const primaryHits = store.recall({ text: 'open panel', currentSceneFingerprint: FP, currentSurface: 'host:0' });
  const wrongSurfaceHits = store.recall({ text: 'open panel', currentSceneFingerprint: FP, currentSurface: 'host:2' });
  const primaryScore = primaryHits.find(h => h.entry.id === primary.id)?.score;
  const wrongSurfaceScore = wrongSurfaceHits.find(h => h.entry.id === primary.id)?.score;
  assert.equal(primaryScore, wrongSurfaceScore, '异屏同指纹不得获得主屏条目的场景加成');
});

test('sandbox host observation keeps fingerprint and surface in one validated receipt', () => {
  assert.deepEqual(sniffHostObservation(JSON.stringify({ state_anchor: { screen: FP, surface: 'host:1' } })), {
    fingerprint: FP, surface: 'host:1',
  });
  assert.deepEqual(sniffHostObservation(JSON.stringify({ screen: FP })), { fingerprint: FP, surface: null });
  assert.equal(sniffHostObservation(JSON.stringify({ screen: FP, surface: '' })), null);
  assert.equal(sniffHostObservation(JSON.stringify({ screen: FP, surface: 7 })), null);
  assert.equal(sniffHostObservation(JSON.stringify({ state_anchor: { surface: null }, surface: 'host:1', screen: FP }))?.surface, null);
  assert.equal(sniffHostObservation(JSON.stringify({ state_anchor: { surface: 'host:2' }, surface: 'host:1', screen: FP }))?.surface, 'host:2');
});

test('sandbox rehearsal never labels another screen observation with an explicit surface', async () => {
  const engine = new SandboxEngineImpl(null, new MuscleMemoryStore());
  engine.configure({});
  engines.push(engine);
  note(engine, 'host:2');
  const chain = {
    id: 'chain-mismatched-mint', origin: 'manual' as const,
    entrySceneSurface: 'host:1',
    actions: [{ kind: 'click_mouse' as const, args: { x: 0.5, y: 0.5 } }],
    virtualScene: [{ role: 'button', name: 'panel', rect: { x: 0.4, y: 0.4, width: 0.2, height: 0.2 } }],
  };
  const outcome = await engine.rehearse(chain);
  assert.equal(outcome.verdict, 'passed');
  assert.equal(outcome.entrySceneFingerprint, undefined);
  assert.equal(outcome.entrySceneSurface, 'host:1');

  const automatic = await engine.rehearse({ ...chain, id: 'chain-auto-mint', entrySceneSurface: undefined });
  assert.equal(automatic.entrySceneFingerprint, FP);
  assert.equal(automatic.entrySceneSurface, 'host:2');
});

test('sandbox replay binds an untagged pointer step to the memory entry surface', async () => {
  const original: SandboxAction = { kind: 'click_mouse', args: { x: 0.25, y: 0.75, target_description: 'open panel' } };
  const { engine, dispatched, entryId } = fixture('host:1', [original]);
  note(engine, 'host:1');
  const out = await replay(engine, entryId, token(engine, entryId, 'host:1'), 'host:1');
  assert.equal(out.verdict, 'confirmed');
  assert.equal(dispatched[0]?.args?.surface, 'host:1');
  assert.equal(original.args?.surface, undefined, '冻结条目不得在执行时被原地改写');
});

test('sandbox replay binds an untagged switch_tab step to the memory entry surface', async () => {
  const original: SandboxAction = { kind: 'switch_tab', args: { direction: 'next' } };
  const { engine, dispatched, entryId } = fixture('host:1', [original]);
  note(engine, 'host:1');
  const out = await replay(engine, entryId, token(engine, entryId, 'host:1'), 'host:1');
  assert.equal(out.verdict, 'confirmed');
  assert.equal(dispatched[0]?.args?.surface, 'host:1');
  assert.equal(original.args?.surface, undefined, '冻结条目不得在执行时被原地改写');
});

test('sandbox replay rejects a pointer step whose explicit surface conflicts with its entry', async () => {
  const { engine, dispatched, entryId } = fixture('host:1', [
    { kind: 'drag_mouse', args: { startX: 0.1, startY: 0.2, endX: 0.3, endY: 0.4, surface: 'host:2' } },
  ]);
  note(engine, 'host:1');
  const out = await replay(engine, entryId, token(engine, entryId, 'host:1'), 'host:1');
  assert.equal(out.verdict, 'failed');
  assert.equal(dispatched.length, 0);
});

test('sandbox replay rejects physical steps that cannot honor an explicit entry surface', async () => {
  const { engine, dispatched, entryId } = fixture('host:1', [
    { kind: 'click_mouse', args: { x: 0.25, y: 0.75, target_description: 'open panel' } },
    { kind: 'type_text', args: { text: 'surface-bound input', target_description: 'focused field' } },
  ]);
  note(engine, 'host:1');
  const out = await replay(engine, entryId, token(engine, entryId, 'host:1'), 'host:1');
  assert.equal(out.verdict, 'failed');
  assert.equal(dispatched.length, 0);
});

test('sandbox function replay receives entry-bound pointer surfaces without mutating memory', async () => {
  const engine = new SandboxEngineImpl(null, new MuscleMemoryStore());
  engine.configure({});
  engines.push(engine);
  const received: SandboxAction[] = [];
  engine.setHostExecutor(async steps => {
    received.push(...steps);
    return steps.map(() => ({ ok: true, detail: 'offline', journalRef: null, effectVerified: null }));
  });
  const steps: SandboxAction[] = [{ kind: 'click_mouse', args: { x: 0.5, y: 0.5 } }];
  const outcome: RehearsalOutcome = {
    chainId: 'chain-function-surface', snapshotId: 'snap-function', verdict: 'passed',
    steps: steps.map((action, index) => ({
      index, action, effectDetected: true, expectationMet: null, latencyMs: 1,
    })),
    failedAtIndex: null, score: makeScore(50)!, verificationLayers: [],
    totalLatencyMs: 1, chainTip: 'tip-function', reportPath: 'in-memory',
    entrySceneFingerprint: FP, entrySceneSurface: 'host:1', createdAt: 1,
  } as RehearsalOutcome;
  const consolidated = engine.consolidate(outcome, 'approved');
  assert.ok(consolidated.ok && consolidated.value);
  note(engine, 'host:1');
  const out = await replay(engine, consolidated.value!.id,
    token(engine, consolidated.value!.id, 'host:1'), 'host:1');
  assert.equal(out.verdict, 'confirmed');
  assert.equal(received[0]?.args?.surface, 'host:1');
  assert.equal(consolidated.value!.steps[0]?.args?.surface, undefined);
});

test('sandbox object executor routes explicit-surface click/drag and captures the same baseline screen', async () => {
  const calls: Array<{ method: string; args: unknown[] }> = [];
  const captures: Array<string | undefined> = [];
  const system = {
    system: {
      scroll: async (...args: unknown[]) => { calls.push({ method: 'scroll', args }); },
      getScreenSize: async () => ({ width: 1920, height: 1080 }),
      clickMouse: async (...args: unknown[]) => { calls.push({ method: 'clickMouse', args }); },
      dragMouse: async (...args: unknown[]) => { calls.push({ method: 'dragMouse', args }); },
      clickMouseSurface: async (...args: unknown[]) => { calls.push({ method: 'clickMouseSurface', args }); },
      dragMouseSurface: async (...args: unknown[]) => { calls.push({ method: 'dragMouseSurface', args }); },
      pressHotkey: async (...args: unknown[]) => {
        calls.push({ method: 'pressHotkey', args });
        const guard = args[2];
        if (typeof guard === 'function') await guard(args[0]);
      },
    },
    isHotkeyBlacklistError: () => false,
  };
  const executor = physicalBackendHostExecutor(system as never, { appendMarker: () => {} }, {
    captureBeforeProbe: async (surface?: string) => {
      captures.push(surface);
      return null;
    },
  });
  const click = await executor.executeAction({
    kind: 'click_mouse', args: { x: 0.25, y: 0.75, surface: 'host:1' },
  });
  assert.equal(click.ok, true);
  assert.deepEqual(calls.at(-1), { method: 'clickMouseSurface', args: [0.25, 0.75, 'left', 'host:1'] });
  assert.equal(captures.at(-1), 'host:1');

  const drag = await executor.executeAction({
    kind: 'drag_mouse',
    args: { startX: 0.1, startY: 0.2, endX: 0.3, endY: 0.4, surface: 'android:SERIAL' },
  });
  assert.equal(drag.ok, true);
  assert.deepEqual(calls.at(-1), {
    method: 'dragMouseSurface',
    args: [{ x: 0.1, y: 0.2 }, { x: 0.3, y: 0.4 }, 'android:SERIAL'],
  });
  assert.equal(captures.at(-1), 'android:SERIAL');

  const scroll = await executor.executeAction({
    kind: 'scroll_page', args: { direction: 'down', amount: 3, surface: 'host:2' },
  });
  assert.equal(scroll.ok, true);
  assert.deepEqual(calls.at(-1), { method: 'scroll', args: ['down', 3, 'host:2'] });
  assert.equal(captures.at(-1), 'host:2');

  const hotkey = await executor.executeAction({
    kind: 'press_hotkey', args: { keys: ['ctrl', 'x'], surface: 'host:3' },
  });
  assert.equal(hotkey.ok, true);
  const hotkeyCall = calls.at(-1)!;
  assert.equal(hotkeyCall.method, 'pressHotkey');
  assert.deepEqual(hotkeyCall.args.slice(0, 2), [['ctrl', 'x'], 'host:3']);
  assert.equal(typeof hotkeyCall.args[2], 'function');
  assert.equal(captures.at(-1), 'host:3');

  const beforeInvalid = calls.length;
  const invalid = await executor.executeAction({
    kind: 'click_mouse', args: { x: 0.25, y: 0.75, surface: ' ' },
  });
  assert.equal(invalid.ok, false);
  assert.equal(calls.length, beforeInvalid);
  for (const kind of ['scroll_page', 'press_hotkey'] as const) {
    const rejected = await executor.executeAction({
      kind, args: kind === 'scroll_page'
        ? { direction: 'down', amount: 1, surface: '' }
        : { keys: ['enter'], surface: 1 },
    });
    assert.equal(rejected.ok, false);
    assert.match(rejected.note, /surface must be a non-empty identity/);
  }
  assert.equal(calls.length, beforeInvalid);
});

test('sandbox object executor projects a verified secret-safe causal snapshot', async () => {
  const spine = new CausalSpine({ runId: 'sandbox-object-private-correlation' });
  const executor = physicalBackendHostExecutor({
    system: {
      scroll: async () => {},
    },
    isHotkeyBlacklistError: () => false,
  } as never, { appendMarker: () => {} }, {
    captureBeforeProbe: async () => null,
    causalSpine: spine,
  });
  const result = await executor.executeAction({
    kind: 'scroll_page', args: { direction: 'down', amount: 1 },
  });
  assert.equal(result.ok, true);
  assert.equal(result.causal?.stage, 'terminal');
  assert.equal(result.causal?.status, 'unknown');
  assert.equal(spine.validate().ok, true);
  assert.doesNotMatch(JSON.stringify(result.causal), /sandbox-object-private-correlation/);
});

async function surfaceRuntime(t: TestContext) {
  const observations: unknown[] = [];
  const tools = new Map<string, { execute: (args: any) => Promise<any> }>();
  let sandboxService: { replayOnHost: (id: string, opts: any) => Promise<any> } | undefined;
  const disposers: Array<() => void> = [];
  const ctx = {
    effect: (dispose: () => void) => { disposers.push(dispose); },
    on: (event: string, listener: (...payload: any[]) => unknown) => {
      observations.push([event, listener]);
      return () => {};
    },
    emit: async (event: string, ...args: any[]) => {
      for (const [name, listener] of observations as Array<[string, (...payload: any[]) => unknown]>) {
        if (name === event) await listener(...args);
      }
    },
    provide: () => {},
    inject: () => {},
    set: (name: string, value: any) => { if (name === 'dsh.sandbox') sandboxService = value; },
    get: () => ({}),
    tools: {
      register: (tool: { name: string; execute: (args: any) => Promise<any> }) => { tools.set(tool.name, tool); },
    },
  } as any;
  await apply(ctx, {});
  t.after(() => { for (const dispose of disposers) dispose(); });
  return {
    ctx,
    observe: async () => ctx.emit('tools/post-execute',
      { tool: 'take_screenshot', args: {} },
      JSON.stringify({ state_anchor: { screen: '01'.repeat(32), surface: 'host:1' } }),
      (value: any) => value),
    approve: async (chainId: string, chainTip: string) => ctx.emit(DOCTOR_VERDICT_EVENT, {
      subject: chainId, chainTip, verdict: 'approved', score: makeScore(80),
    }),
    execute: async (name: string, args: any) => {
      const tool = tools.get(name);
      assert.ok(tool, `${name} registered`);
      return tool.execute(args);
    },
    replay: async (id: string, opts: any) => {
      assert.ok(sandboxService);
      return sandboxService.replayOnHost(id, opts);
    },
  };
}

test('sandbox object dangerous step reserves approval before dispatch and consumes only with step evidence', async t => {
  resetApproval();
  setConfirmCodeChannel(null);
  const deliveries: ConfirmCodeDelivery[] = [];
  setConfirmCodeChannel(value => { deliveries.push({ ...value }); });
  t.after(() => { resetApproval(); setConfirmCodeChannel(null); });
  const args: Record<string, any> = {
    x: 0.25, y: 0.75, surface: 'host:1', target_description: 'delete order', click_count: 2,
  };
  const action = { kind: 'click_mouse' as const, args };
  const target = replayTargetHintOf(action.kind, action.args);
  const minted = approval.mintBoundToken('sandbox object delete order', { target, maxAttempts: 2 });
  assert.equal(minted.ok, true);
  if (!minted.ok) throw new Error('mint failed');
  assert.ok(deliveries[0]);
  assert.equal(approval.grantDetailed(minted.pa.token, true, { confirmCode: deliveries[0].confirmCode }).ok, true);
  action.args = { ...action.args, approval_token: minted.pa.token };

  const captures: Array<string | undefined> = [];
  const dispatches: unknown[][] = [];
  const system = {
    system: {
      scroll: async () => {},
      clickMouseSurface: async (...args: unknown[]) => {
        dispatches.push(args);
        assert.equal(approval.status(minted.pa.token).attempts, 1, '预留必须先于物理派发');
      },
    },
    isHotkeyBlacklistError: () => false,
  };
  const executor = physicalBackendHostExecutor(system as never, { appendMarker: () => {} }, {
    captureBeforeProbe: async (surface?: string) => {
      captures.push(surface);
      return { screen: '0'.repeat(64), region: null, focus: null, surface };
    },
    verifyStepEffectProbe: async (_before, step) => {
      assert.equal(step.args?.surface, 'host:1');
      return true;
    },
  });
  const result = await executor.executeAction(action);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(approval.status(minted.pa.token).present, false, '有步级世界证据才消费同意');
  assert.deepEqual(dispatches, [[0.25, 0.75, 'left', 'host:1', 2]]);
  assert.deepEqual(captures, ['host:1']);
});

test('D-8 sandbox: invalid modifiers reject before approval reservation and never leak in-flight tokens', async t => {
  resetApproval();
  t.after(() => resetApproval());
  let dispatches = 0;
  const system = {
    system: {
      scroll: async () => {},
      clickMouse: async () => { dispatches++; },
      clickMouseSurface: async () => { dispatches++; },
      dragMouse: async () => { dispatches++; },
      dragMouseSurface: async () => { dispatches++; },
    },
    isHotkeyBlacklistError: () => false,
  };
  const executor = physicalBackendHostExecutor(system as never, { appendMarker: () => {} }, {
    captureBeforeProbe: async () => ({ screen: '0'.repeat(64), region: null, focus: null, surface: undefined }),
    verifyStepEffectProbe: async () => true,
  });
  for (const base of [
    { kind: 'click_mouse' as const, args: { x: 0.25, y: 0.75, target_description: 'delete order' } },
    { kind: 'drag_mouse' as const, args: {
      startX: 0.2, startY: 0.3, endX: 0.8, endY: 0.9, target_description: 'delete order',
    } },
  ]) {
    const token = grantedBoundToken(t, base, 6);
    for (const modifiers of [null, 'shift', ['UNKNOWN'], ['ctrl', 'alt', 'shift', 'cmd', 'ctrl']]) {
      const attemptsBefore = approval.status(token).attempts;
      const result = await executor.executeAction({
        ...base, args: { ...base.args, modifiers, approval_token: token },
      } as SandboxAction);
      assert.equal(result.ok, false);
      assert.match(result.note, /modifiers invalid/i);
      assert.equal(dispatches, 0);
      assert.equal(approval.status(token).attempts, attemptsBefore, '非法参数不得消耗审批预算');
      assert.equal(approval.beginAttempt(token, { target: replayTargetHintOf(base.kind, base.args) }), true,
        '非法调用不得留下在途预留，同一令牌仍可合法重试');
      approval.attemptFailed(token, 'test cleanup');
    }
  }
});

test('sandbox object dangerous step settles approval when verified redemption fails', async t => {
  resetApproval();
  setConfirmCodeChannel(null);
  t.after(() => { resetApproval(); setConfirmCodeChannel(null); });
  const base = {
    kind: 'click_mouse' as const,
    args: { x: 0.25, y: 0.75, surface: 'host:1', target_description: 'delete order' },
  };
  const approvalToken = grantedBoundToken(t, base);
  const action = { ...base, args: { ...base.args, approval_token: approvalToken } };
  let dispatches = 0;
  const system = {
    system: {
      scroll: async () => {},
      clickMouseSurface: async () => { dispatches++; },
    },
    isHotkeyBlacklistError: () => false,
  };
  t.mock.method(approval, 'consume', () => false);
  const settlement = t.mock.method(approval, 'attemptFailed');
  const executor = physicalBackendHostExecutor(system as never, { appendMarker: () => {} }, {
    captureBeforeProbe: async (surface?: string) => ({
      screen: '0'.repeat(64), region: null, focus: null, surface,
    }),
    verifyStepEffectProbe: async () => true,
  });
  const result = await executor.executeAction(action);
  assert.equal(result.ok, false, JSON.stringify(result));
  assert.equal(result.effectVerified, true);
  assert.match(result.note ?? '', /approval redemption failed/i);
  assert.equal(dispatches, 1);
  assert.ok(settlement.mock.calls.some(call => call.arguments[0] === approvalToken
    && call.arguments[1] === 'approval-redemption-failed'));
});

test('sandbox object dangerous step fails and releases approval when verified redemption throws', async t => {
  resetApproval();
  setConfirmCodeChannel(null);
  t.after(() => { resetApproval(); setConfirmCodeChannel(null); });
  const base = {
    kind: 'click_mouse' as const,
    args: { x: 0.25, y: 0.75, surface: 'host:1', target_description: 'delete order' },
  };
  const approvalToken = grantedBoundToken(t, base);
  const action = { ...base, args: { ...base.args, approval_token: approvalToken } };
  let dispatches = 0;
  const system = {
    system: {
      scroll: async () => {},
      clickMouseSurface: async () => { dispatches++; },
    },
    isHotkeyBlacklistError: () => false,
  };
  t.mock.method(approval, 'consume', () => { throw new Error('ledger write fault'); });
  const attemptFailed = approval.attemptFailed.bind(approval);
  const settlement = t.mock.method(approval, 'attemptFailed', (token: string, reason?: string) => attemptFailed(token, reason));
  const executor = physicalBackendHostExecutor(system as never, { appendMarker: () => {} }, {
    captureBeforeProbe: async (surface?: string) => ({
      screen: '0'.repeat(64), region: null, focus: null, surface,
    }),
    verifyStepEffectProbe: async () => true,
  });
  const result = await executor.executeAction(action);
  assert.equal(result.ok, false, JSON.stringify(result));
  assert.equal(result.effectVerified, true);
  assert.match(result.note ?? '', /approval redemption failed/i);
  assert.equal(dispatches, 1);
  assert.ok(settlement.mock.calls.some(call => call.arguments[0] === approvalToken
    && call.arguments[1] === 'approval-redemption-failed'));
  assert.equal(approval.status(approvalToken).attempts, 1);
  assert.equal(approval.beginAttempt(approvalToken, { target: replayTargetHintOf(base.kind, base.args) }), true, JSON.stringify({
    status: approval.status(approvalToken),
    settlements: settlement.mock.calls.map(call => call.arguments),
  }));
  assert.equal(approval.attemptFailed(approvalToken, 'test cleanup').valid, true);
});

test('sandbox object dangerous step stops on dead or unknown evidence and retains consent', async t => {
  resetApproval();
  setConfirmCodeChannel(null);
  t.after(() => { resetApproval(); setConfirmCodeChannel(null); });
  const base = {
    kind: 'click_mouse' as const,
    args: { x: 0.25, y: 0.75, surface: 'host:1', target_description: 'delete order' },
  };
  const approvalToken = grantedBoundToken(t, base);
  const action = { ...base, args: { ...base.args, approval_token: approvalToken } };
  let evidence: boolean | null = false;
  let shouldThrow = false;
  let dispatches = 0;
  const markers: Array<Record<string, unknown>> = [];
  const system = {
    system: {
      scroll: async () => {},
      clickMouseSurface: async () => {
        dispatches++;
        if (shouldThrow) throw new Error('delivery failed');
      },
    },
    isHotkeyBlacklistError: () => false,
  };
  const executor = physicalBackendHostExecutor(system as never, { appendMarker: marker => { markers.push(marker); } }, {
    captureBeforeProbe: async (surface?: string) => ({
      screen: '0'.repeat(64), region: null, focus: null, surface,
    }),
    verifyStepEffectProbe: async () => evidence,
  });

  const dead = await executor.executeAction(action);
  assert.equal(dead.ok, false);
  assert.equal(dead.effectVerified, false);
  assert.equal(approval.status(approvalToken).present, true);
  assert.equal(approval.status(approvalToken).attempts, 1);
  assert.equal(markers.at(-1)?.result, 'failed');

  evidence = null;
  const unknown = await executor.executeAction(action);
  assert.equal(unknown.ok, false);
  assert.equal(unknown.effectVerified, null);
  assert.equal(approval.status(approvalToken).present, true);
  assert.equal(approval.status(approvalToken).attempts, 2);
  assert.equal(markers.at(-1)?.result, 'failed');

  shouldThrow = true;
  const thrown = await executor.executeAction(action);
  assert.equal(thrown.ok, false);
  assert.equal(approval.status(approvalToken).present, true);
  assert.equal(approval.status(approvalToken).attempts, 3);
  assert.equal(markers.at(-1)?.result, 'threw');

  shouldThrow = false;
  evidence = true;
  const verified = await executor.executeAction(action);
  assert.equal(verified.ok, true);
  assert.equal(verified.effectVerified, true);
  assert.equal(approval.status(approvalToken).present, false);
  assert.equal(markers.at(-1)?.result, 'ok');
  assert.equal(dispatches, 4);
});

test('sandbox object dangerous step fails closed when its before baseline is absent', async t => {
  resetApproval();
  setConfirmCodeChannel(null);
  t.after(() => { resetApproval(); setConfirmCodeChannel(null); });
  const base = {
    kind: 'click_mouse' as const,
    args: { x: 0.25, y: 0.75, surface: 'host:1', target_description: 'delete order' },
  };
  const approvalToken = grantedBoundToken(t, base);
  let dispatches = 0;
  const markers: Array<Record<string, unknown>> = [];
  const executor = physicalBackendHostExecutor({
    system: {
      scroll: async () => {},
      clickMouseSurface: async () => { dispatches++; },
    },
    isHotkeyBlacklistError: () => false,
  } as never, { appendMarker: marker => { markers.push(marker); } }, {
    captureBeforeProbe: async () => null,
  });

  const out = await executor.executeAction({
    ...base, args: { ...base.args, approval_token: approvalToken },
  });
  assert.equal(dispatches, 1);
  assert.equal(out.ok, false);
  assert.equal(out.effectVerified, null);
  assert.match(out.note ?? '', /unverified|evidence/i);
  assert.equal(markers.at(-1)?.result, 'failed');
  assert.equal(approval.status(approvalToken).attempts, 1);
  assert.equal(approval.beginAttempt(approvalToken, { target: replayTargetHintOf(base.kind, base.args) }), true);
  assert.equal(approval.attemptFailed(approvalToken, 'test cleanup').valid, true);
});

test('sandbox object dangerous step rejects bound-target and capability mismatches before dispatch', async t => {
  resetApproval();
  setConfirmCodeChannel(null);
  t.after(() => { resetApproval(); setConfirmCodeChannel(null); });
  const base = {
    kind: 'click_mouse' as const,
    args: { x: 0.25, y: 0.75, surface: 'host:1', target_description: 'delete order' },
  };
  const boundToken = grantedBoundToken(t, base);
  let dispatches = 0;
  const system = {
    system: {
      scroll: async () => {},
      clickMouseSurface: async () => { dispatches++; },
    },
    isHotkeyBlacklistError: () => false,
  };
  const executor = physicalBackendHostExecutor(system as never, { appendMarker: () => {} }, {
    captureBeforeProbe: async () => ({ screen: '0'.repeat(64), region: null, focus: null }),
    verifyStepEffectProbe: async () => true,
  });
  const wrongSurface = await executor.executeAction({
    ...base, args: { ...base.args, surface: 'host:2', approval_token: boundToken },
  });
  assert.equal(wrongSurface.ok, false);
  assert.match(wrongSurface.note, /(?:safety gate rejected|approval attempt unavailable)/);
  assert.equal(dispatches, 0);
  assert.equal(approval.status(boundToken).attempts, 0);
  assert.equal(approval.status(boundToken).present, true);

  const deliveries: ConfirmCodeDelivery[] = [];
  setConfirmCodeChannel(value => { deliveries.push({ ...value }); });
  const scoped = approval.mintBoundToken('sandbox object scoped action', {
    target: replayTargetHintOf(base.kind, base.args),
    scope: { actions: ['press_hotkey'] },
  });
  assert.equal(scoped.ok, true);
  if (!scoped.ok) throw new Error('mint failed');
  assert.ok(deliveries[0]);
  assert.equal(approval.grantDetailed(scoped.pa.token, true, { confirmCode: deliveries[0].confirmCode }).ok, true);
  const wrongCapability = await executor.executeAction({
    ...base, args: { ...base.args, approval_token: scoped.pa.token },
  });
  assert.equal(wrongCapability.ok, false);
  assert.match(wrongCapability.note, /outside-approval-capability/);
  assert.equal(dispatches, 0);
  assert.equal(approval.status(scoped.pa.token).attempts, 0);
  assert.equal(approval.status(scoped.pa.token).present, true);
});

test('sandbox object drag validates its explicit capability at the drop point', async t => {
  resetApproval();
  setConfirmCodeChannel(null);
  t.after(() => { resetApproval(); setConfirmCodeChannel(null); });
  const base = {
    kind: 'drag_mouse' as const,
    args: {
      startX: 0.1, startY: 0.1, endX: 0.5, endY: 0.5,
      surface: 'host:1', target_description: 'delete file',
    },
  };
  const deliveries: ConfirmCodeDelivery[] = [];
  setConfirmCodeChannel(value => { deliveries.push({ ...value }); });
  const minted = approval.mintBoundToken('sandbox object drag region', {
    target: replayTargetHintOf(base.kind, base.args),
    scope: {
      actions: ['drag_mouse'],
      surface: 'host:1',
      region: { x: 0.4, y: 0.4, width: 0.2, height: 0.2 },
    },
  });
  assert.equal(minted.ok, true);
  if (!minted.ok) throw new Error('mint failed');
  assert.ok(deliveries[0]);
  assert.equal(approval.grantDetailed(minted.pa.token, true, { confirmCode: deliveries[0].confirmCode }).ok, true);

  const validateCapability = approval.validateCapability.bind(approval);
  const capability = t.mock.method(approval, 'validateCapability', validateCapability);
  let dispatches = 0;
  const executor = physicalBackendHostExecutor({
    system: {
      dragMouseSurface: async () => { dispatches++; },
    },
    isHotkeyBlacklistError: () => false,
  } as never, { appendMarker: () => {} }, {
    captureBeforeProbe: async () => ({ screen: '0'.repeat(64), region: null, focus: null }),
    verifyStepEffectProbe: async () => true,
  });
  const out = await executor.executeAction({
    ...base, args: { ...base.args, approval_token: minted.pa.token },
  });
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.equal(dispatches, 1);
  assert.deepEqual(capability.mock.calls.at(-1)?.arguments, [
    minted.pa.token,
    { tool: 'drag_mouse', x: 0.5, y: 0.5, surface: 'host:1' },
  ]);
  assert.equal(approval.status(minted.pa.token).present, false);
});

test('sandbox object dangerous step blocks a concurrent second dispatch on one approval token', async t => {
  resetApproval();
  setConfirmCodeChannel(null);
  t.after(() => { resetApproval(); setConfirmCodeChannel(null); });
  const base = {
    kind: 'click_mouse' as const,
    args: { x: 0.25, y: 0.75, surface: 'host:1', target_description: 'delete order' },
  };
  const approvalToken = grantedBoundToken(t, base);
  const action = { ...base, args: { ...base.args, approval_token: approvalToken } };
  let dispatches = 0;
  const executor = physicalBackendHostExecutor({
    system: {
      scroll: async () => {},
      clickMouseSurface: async () => { dispatches++; },
    },
    isHotkeyBlacklistError: () => false,
  } as never, { appendMarker: () => {} }, {
    captureBeforeProbe: async (surface?: string) => ({
      screen: '0'.repeat(64), region: null, focus: null, surface,
    }),
    verifyStepEffectProbe: async () => true,
  });

  const [first, second] = await Promise.all([
    executor.executeAction(action),
    executor.executeAction(action),
  ]);
  assert.equal(first.ok, true);
  assert.equal(second.ok, false);
  assert.equal(dispatches, 1);
  assert.equal(approval.status(approvalToken).present, false);
});

test('sandbox legacy entry rejects explicit type_text surface instead of dropping its routing identity', async () => {
  const { engine, dispatched, entryId } = fixture(null, [
    { kind: 'type_text', args: { text: 'must not cross screens', surface: 'host:1' } },
  ]);
  note(engine);
  const out = await replay(engine, entryId, token(engine, entryId));
  assert.equal(out.verdict, 'failed');
  assert.equal(dispatched.length, 0);
  const rejected = sandboxLog.list().find(entry => entry.kind === 'host-replay-gate'
    && entry.data?.gate === 'dispatch-surface-unsupported');
  assert.equal(rejected?.data?.kind, 'type_text');
  assert.equal(rejected?.data?.actionSurface, 'host:1');
});

test('sandbox function replay stops after dangerous unknown world evidence and journals failure', async t => {
  const runtime = await surfaceRuntime(t);
  resetApproval();
  journal.reset();
  setConfirmCodeChannel(null);
  t.after(() => { resetApproval(); journal.reset(); setConfirmCodeChannel(null); });
  await runtime.observe();
  backend._setAdapterForTests({
    takeScreenshot: async () => ({
      ok: true,
      value: { width: 1920, height: 1080, transport: 'base64', dhash: null, surface: 'host:1' },
    }),
  } as never);
  t.after(() => backend._setAdapterForTests(null));
  const dispatches: string[] = [];
  t.mock.method(system, 'clickMouseSurface', async () => { dispatches.push('click_mouse'); });
  t.mock.method(system, 'scroll', async () => { dispatches.push('scroll_page'); });

  const dangerousClick: SandboxAction = {
    kind: 'click_mouse',
    args: { x: 0.5, y: 0.5, surface: 'host:1', target_description: 'delete order' },
  };
  const actions: SandboxAction[] = [
    dangerousClick,
    { kind: 'scroll_page', args: { direction: 'down', amount: 2, surface: 'host:1' } },
  ];
  const rehearsal = await runtime.execute('rehearse_chain', {
    actions: JSON.stringify(actions),
    virtual_scene: JSON.stringify([{ role: 'document', name: 'order', rect: { x: 0, y: 0, width: 1, height: 1 }, scrollable: true }]),
    entry_scene_fingerprint: FP,
    entry_scene_surface: 'host:1',
  }).then(JSON.parse);
  assert.equal(rehearsal.verdict, 'passed');
  await runtime.approve(rehearsal.chain_id, rehearsal.chain_tip);
  const recalled = await runtime.execute('recall_muscle', { query: rehearsal.chain_id }).then(JSON.parse);
  const consent = await runtime.execute('replay_on_host', { entry_id: recalled.hits[0].id, surface: 'host:1' }).then(JSON.parse);
  const approvalToken = grantedBoundToken(t, dangerousClick, 2);

  const outcome = await runtime.replay(recalled.hits[0].id, {
    confirmToken: consent.token, approvalToken, surface: 'host:1',
  });

  assert.equal(outcome.verdict, 'failed');
  assert.deepEqual(dispatches, ['click_mouse'], '危险未知效果后的滚动步不得派发');
  assert.equal(outcome.divergences[1]?.stepIndex, 1);
  assert.match(outcome.divergences[1]?.hostDid ?? '', /skipped after step 0 failed/);
  assert.equal(journal.list().at(-1)?.status, 'FAILED');
  assert.equal(journal.list().some(entry => entry.status === 'SUCCESS'), false);
  assert.equal(approval.status(approvalToken).attempts, 1);
  assert.equal(approval.status(approvalToken).present, true, '未知效果保留同意供重试');
});

test('sandbox function replay stops after its first blocked dangerous step', async t => {
  const runtime = await surfaceRuntime(t);
  resetApproval();
  setConfirmCodeChannel(null);
  t.after(() => { resetApproval(); setConfirmCodeChannel(null); });
  await runtime.observe();
  backend._setAdapterForTests({
    getInputHolds: async () => ({ ok: true, value: [] }),
    takeScreenshot: async () => ({
      ok: true,
      value: { width: 1920, height: 1080, transport: 'base64', dhash: '0'.repeat(16) },
    }),
  } as never);
  t.after(() => backend._setAdapterForTests(null));
  const dispatches: string[] = [];
  t.mock.method(system, 'clickMouseSurface', async () => { dispatches.push('click_mouse'); });
  t.mock.method(system, 'scroll', async () => { dispatches.push('scroll_page'); });
  t.mock.method(system, 'pressHotkey', async () => { dispatches.push('press_hotkey'); });

  const actions: SandboxAction[] = [
    { kind: 'click_mouse', args: { x: 0.5, y: 0.5, surface: 'host:1', target_description: 'open panel' } },
    { kind: 'press_hotkey', args: { keys: ['ctrl', 'x'], surface: 'host:1', context_description: 'delete order' } },
    { kind: 'scroll_page', args: { direction: 'down', amount: 2, surface: 'host:1' } },
  ];
  const rehearsal = await runtime.execute('rehearse_chain', {
    actions: JSON.stringify(actions),
    virtual_scene: JSON.stringify([{ role: 'document', name: 'panel', rect: { x: 0, y: 0, width: 1, height: 1 }, scrollable: true }]),
    entry_scene_fingerprint: FP,
    entry_scene_surface: 'host:1',
  }).then(JSON.parse);
  assert.equal(rehearsal.verdict, 'passed');
  await runtime.approve(rehearsal.chain_id, rehearsal.chain_tip);
  const recalled = await runtime.execute('recall_muscle', { query: rehearsal.chain_id }).then(JSON.parse);
  const consent = await runtime.execute('replay_on_host', { entry_id: recalled.hits[0].id, surface: 'host:1' }).then(JSON.parse);
  const outcome = await runtime.replay(recalled.hits[0].id, {
    confirmToken: consent.token, surface: 'host:1',
  });
  assert.equal(outcome.verdict, 'failed');
  assert.deepEqual(dispatches, ['click_mouse'], '首败后不得继续派发后续滚动步');
});

for (const scenario of [
  { name: 'secondary changes while primary stays still', primary: false, secondary: true, confirmed: true },
  { name: 'primary changes while secondary stays still', primary: true, secondary: false, confirmed: false },
] as const) {
  test(`sandbox scroll/hotkey verification follows its entry surface: ${scenario.name}`, async t => {
    const runtime = await surfaceRuntime(t);
    resetApproval();
    setConfirmCodeChannel(null);
    let delivery: ConfirmCodeDelivery | undefined;
    setConfirmCodeChannel((value: ConfirmCodeDelivery) => { delivery = value; });
    t.after(() => { resetApproval(); setConfirmCodeChannel(null); });
    await runtime.observe();

    const captures: Array<string | undefined> = [];
    let version = 0;
    backend._setAdapterForTests({
      getInputHolds: async () => ({ ok: true, value: [] }),
      takeScreenshot: async (args?: { surface?: string }) => {
        captures.push(args?.surface);
        const surfaceChanged = args?.surface === 'host:1' ? scenario.secondary : scenario.primary;
        return {
          ok: true,
          value: { width: 1920, height: 1080, transport: 'base64',
            dhash: version % 2 === 1 && surfaceChanged ? 'f'.repeat(16) : '0'.repeat(16) },
        };
      },
    } as never);
    t.after(() => backend._setAdapterForTests(null));
    const dispatches: unknown[][] = [];
    t.mock.method(system, 'scroll', async (...args: unknown[]) => { dispatches.push(args); version++; });
    t.mock.method(system, 'pressHotkey', async (...args: unknown[]) => { dispatches.push(args); version++; });

    const scroll: SandboxAction = {
      kind: 'scroll_page', args: { direction: 'down', amount: 3, surface: 'host:1' },
    };
    const hotkey: SandboxAction = {
      kind: 'press_hotkey', args: { keys: ['ctrl', 'x'], context_description: '删除订单确认对话框', surface: 'host:1' },
    };
    const actions: SandboxAction[] = scenario.secondary ? [scroll, hotkey] : [hotkey, scroll];
    const rehearsal = await runtime.execute('rehearse_chain', {
      actions: JSON.stringify(actions),
      virtual_scene: JSON.stringify([{ role: 'document', name: 'scrollable document', rect: { x: 0, y: 0, width: 1, height: 1 }, scrollable: true }]),
      entry_scene_fingerprint: '01'.repeat(32),
      entry_scene_surface: 'host:1',
    }).then(JSON.parse);
    assert.equal(rehearsal.verdict, 'passed');
    await runtime.approve(rehearsal.chain_id, rehearsal.chain_tip);
    const recalled = await runtime.execute('recall_muscle', { query: rehearsal.chain_id }).then(JSON.parse);
    assert.equal(recalled.status, 'SUCCESS');
    const entryId = recalled.hits[0].id;
    const consent = await runtime.execute('replay_on_host', { entry_id: entryId, surface: 'host:1' }).then(JSON.parse);
    assert.equal(consent.status, 'PENDING_USER_CONSENT');

    const targetHint = replayTargetHintOf(hotkey.kind, hotkey.args);
    const minted = approval.mintBoundToken('sandbox bound hotkey replay', { target: targetHint, maxAttempts: 2 });
    assert.equal(minted.ok, true);
    if (!minted.ok) throw new Error('mint failed');
    assert.ok(delivery);
    assert.equal(approval.grantDetailed(minted.pa.token, true, { confirmCode: delivery.confirmCode }).ok, true);

    const outcome = await runtime.replay(entryId, {
      confirmToken: consent.token,
      approvalToken: minted.pa.token, surface: 'host:1',
    });
    assert.equal(outcome.verdict, scenario.confirmed ? 'confirmed' : 'failed',
      JSON.stringify({ outcome, captures, dispatches, gates: sandboxLog.list().filter(e => e.kind === 'host-replay-gate') }));
    assert.deepEqual(captures, scenario.confirmed
      ? ['host:1', 'host:1', 'host:1', 'host:1']
      : ['host:1', 'host:1']);
    assert.deepEqual(dispatches.map(args => Array.isArray(args[0]) ? args.slice(0, 2) : args.slice(0, 3)), scenario.confirmed
      ? [['down', 3, 'host:1'], [['ctrl', 'x'], 'host:1']]
      : [[['ctrl', 'x'], 'host:1']]);
    assert.equal(typeof dispatches.find(args => Array.isArray(args[0]))?.[2], 'function', 'sandbox hotkeys retain the final effective-key guard');
    assert.equal(approval.status(minted.pa.token).present, !scenario.confirmed,
      JSON.stringify({ outcome, captures, dispatches, approval: approval.status(minted.pa.token) }));
    if (!scenario.confirmed) {
      assert.equal(approval.status(minted.pa.token).attempts, 1, '主屏变化不得替代副屏死步证据');
      assert.equal(outcome.divergences[1]?.stepIndex, 1, '死步后的滚动步必须诚实标记为跳过');
    }
  });
}
