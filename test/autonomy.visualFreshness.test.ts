import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import sharp from 'sharp';
import { system } from '../src/system.ts';
import { runAutonomousLoop } from '../src/autonomy/autoPilot.ts';
import { GoalStateMachine } from '../src/autonomy/goalState.ts';
import type { PolicyAction } from '../src/autonomy/policyEngine.ts';
import * as source from '../src/autonomy/visualFreshness.ts';
import { buildAutonomyStack, createExecute, createPerceive, type RuntimeDeps, type RuntimePolicyAction } from '../src/autonomy/index.ts';
import type { GlmClient } from '../src/vlm/glmClient.ts';
import type { Config } from '../src/config.ts';

const release: typeof source = createRequire(import.meta.url)('../dist/autonomy/visualFreshness.js');
const width = 259, height = 137;
const hash = 'ab'.repeat(16);
const image = async (x = -1, y = -1, w = width) => {
  const data = Buffer.alloc(w * height * 3, 128);
  if (x >= 0) data[(y * w + x) * 3] = 255;
  return sharp(data, { raw: { width: w, height, channels: 3 } }).png().toBuffer();
};
const center = { x: 63, y: 64 };
const target = { label: 'Apply', center, bbox: { x0: 44, x1: 82, y0: 48, y1: 80 } };
const click: PolicyAction = {
  kind: 'click', target, payload: {}, rationale: 'test', expectedEffect: 'apply',
  utility: 1, riskTier: 'benign',
};
const spec = { goal: 'apply', successCriteria: [] };
const config = { autonomyW1Exec: false } as Config;
const offline: RuntimeDeps = {
  client: { configured: false } as GlmClient,
  readWords: async () => [],
  groundVlm: async () => [],
  dhashOf: async () => hash,
  sleep: async () => {},
};

test('an older observation on the same window cannot publish after a newer one', async () => {
  const old = await image(), changed = await image(12, 14);
  let entered!: () => void, finish!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  const released = new Promise<void>(resolve => { finish = resolve; });
  let count = 0;
  const slot: NonNullable<RuntimeDeps['lastSnapshotRef']> = { current: null };
  const ref: source.FrameReference = { current: null };
  const read = createPerceive({
    ...offline, lastSnapshotRef: slot,
    capture: async () => {
      if (count++) return changed;
      entered();
      await released;
      return old;
    },
  }, ref);
  const slow = read();
  await started;
  const latest = await read();
  const frame = ref.current;
  finish();
  await assert.rejects(slow, /superseded/);
  assert.equal(slot.current, latest);
  assert.equal(ref.current, frame);
  assert.equal(count, 2);
});

test('conditional reads sample every time, isolate buffers, and reject stale or malformed receipts', async t => {
  const backend = await import('../src/physicalBackend.ts');
  const png = await image();
  const calls: string[] = [];
  const token = 'b'.repeat(64);
  let mode = 'normal';
  const adapter = { takeScreenshot: async ({ exactFrameRef: ref, surface }: { exactFrameRef: string; surface?: string }) => {
    calls.push(ref);
    if (mode === 'offline') throw new Error('offline');
    const hit = !!ref || mode === 'unsolicited';
    return { ok: true, value: {
      transport: hit ? 'none' : 'base64', name: '', size: hit ? 0 : png.length,
      image_base64: hit ? '' : png.toString('base64'), width: hit ? 0 : width, height: hit ? 0 : height,
      exact_frame_id: mode === 'wrong' ? 'a'.repeat(64) : token, unchanged: hit, surface,
    } };
  } };
  backend._setAdapterForTests(adapter as never);
  t.after(() => backend._setAdapterForTests(null));
  const read = backend.createCleanFrameReader();
  (await read(undefined, 'a')).fill(0);
  const same = await read(undefined, 'a');
  assert.deepEqual(same, png);
  same.fill(0);
  assert.deepEqual(await read(undefined, 'a'), png);
  await read(undefined, 'b');
  await read('host:1', 'b');
  backend._setAdapterForTests({ ...adapter } as never);
  await read('host:1', 'b');
  assert.deepEqual(calls, ['', token, token, '', '', '']);
  mode = 'wrong';
  await assert.rejects(read('host:1', 'b'), /invalid conditional/);
  mode = 'unsolicited';
  await assert.rejects(read('host:1', 'b'), /invalid conditional/);
  mode = 'normal';
  await read('host:1', 'b');
  mode = 'offline';
  await assert.rejects(read('host:1', 'b'), /offline/);
  mode = 'normal';
  await read('host:1', 'b');
  assert.equal(calls.at(-1), '');
});

for (const [name, api] of [['src', source], ['dist', release]] as const) {
  test(name + ' exact identity shares successful decoding but never memoizes a supplied sensor or a failed grid', async () => {
    const bytes = await image();
    const first = await api.measureFrame({}, bytes, 'a', null);
    assert.ok(first.hash && first.frame?.grid);
    const second = await api.measureFrame({}, Buffer.from(bytes), 'a', first.frame);
    assert.equal(second.hash, first.hash);
    assert.equal(second.frame, first.frame);
    const injected = await api.measureFrame({ dhashOf: async () => 'custom' }, bytes, 'a', first.frame);
    assert.equal(injected.hash, 'custom');
    const recovered = await api.measureFrame({}, bytes, 'a', { ...first.frame, grid: null });
    assert.ok(recovered.frame?.grid);
    assert.notEqual((await api.measureFrame({}, await image(11, 13), 'a', first.frame)).frame, first.frame);
  });
  test(name + ' compares actual image tiles across seams and at clipped corners', async () => {
    const { observeFrame, sameLandings } = api;
    const a = await image();
    const baseline = await observeFrame(a, 'one', null);
    const edge = { nx: 1, ny: 1 }, seam = { nx: 63 / width, ny: 64 / height };
    const near = await observeFrame(await image(65, 61), 'one', baseline);
    const end = await observeFrame(await image(258, 136), 'one', baseline);
    assert.equal(await observeFrame(a, 'one', baseline), baseline);
    assert.equal(sameLandings(baseline, baseline, [edge]), true);
    assert.equal(sameLandings(baseline, baseline, []), false);
    assert.equal(sameLandings(baseline, baseline, [{ nx: NaN, ny: 0 }]), false);
    assert.equal(sameLandings(baseline, near, [edge]), true);
    assert.equal(sameLandings(baseline, near, [seam]), false);
    assert.equal(sameLandings(baseline, end, [seam, edge]), false);
    assert.equal(sameLandings(baseline, await observeFrame(a, 'two', baseline), [edge]), false);
    assert.equal(sameLandings(baseline, await observeFrame(await image(-1, -1, 260), 'one', baseline), [seam]), false);
    const bad = await observeFrame(Buffer.from('bad'), 'one', null);
    assert.equal(sameLandings(baseline, bad, [edge]), false);
    const tooWide = await observeFrame(await image(-1, -1, 16385), 'one', null);
    assert.equal(tooWide.grid, null);
  });

  test(name + ' frame ports reject scope changes, failed capture and empty hashes without advancing the baseline', async () => {
    const a = await image();
    let windowId = 'one', bytes = a;
    const deps: RuntimeDeps = { ...offline, activeTargetWindowId: () => windowId, capture: async () => bytes };
    const { reference, frameHash, preDispatchFrameHash } = api.createFramePorts(deps);
    const initial = await api.observeFrame(a, api.visualScope(deps, null), null);
    reference.current = initial;
    assert.equal(await frameHash(), hash);
    windowId = 'two';
    assert.equal(await frameHash(), null);
    windowId = 'one';
    bytes = await image(1, 0);
    assert.equal(await frameHash(), null);
    assert.equal(await preDispatchFrameHash(), hash);
    assert.equal(reference.current, initial);
    bytes = Buffer.alloc(0);
    assert.equal(await frameHash(), null);
    bytes = a;
    deps.dhashOf = async () => ' ';
    assert.equal(await preDispatchFrameHash(), null);
    deps.dhashOf = async () => { windowId = 'other'; return hash; };
    assert.equal(await preDispatchFrameHash(), null);
    deps.capture = async () => { throw new Error('unavailable'); };
    assert.equal(await frameHash(), null);
    assert.equal(reference.current, initial);
  });
}

test('autonomy binds click and both drag endpoints to perception, preserves distant changes and does not publish tiles', async t => {
  let bytes = await image(), clicks = 0, drags = 0;
  t.mock.method(system, 'getScreenSize', async () => ({ width, height }));
  t.mock.method(system, 'clickMouse', async () => { clicks++; });
  const deps: RuntimeDeps = {
    ...offline, capture: async () => bytes,
    drag: async () => { drags++; return { ok: true }; },
  };
  const stack = buildAutonomyStack(config, deps);
  const execute = createExecute({ ...deps, spec });
  const snap = await stack.perceive();
  assert.doesNotMatch(JSON.stringify(snap), /hashes|tiles|[a-f\d]{64}/);
  const drag = { ...click, kind: 'drag', payload: { end: { x: 240, y: 125 } } } as RuntimePolicyAction;
  bytes = await image(65, 62);
  for (const action of [click, drag]) {
    const result = await execute(action);
    assert.equal(result.dispatchFreshness, 'stale');
    assert.match(result.note!, /目标区域/);
    assert.doesNotMatch(JSON.stringify(result), /[a-f\d]{64}/);
  }
  bytes = await image(240, 125);
  assert.equal((await execute(drag)).dispatchFreshness, 'stale');
  assert.equal(drags, 0);
  assert.equal(clicks, 0);
  await execute(click);
  assert.equal(clicks, 1);
  await stack.perceive();
  await execute(drag);
  assert.equal(drags, 1);
});

test('a stale click is replanned from new grounding and only the new coordinate reaches the mouse', async t => {
  const a = await image(), b = await image(65, 62);
  let bytes = a;
  const seen: number[] = [], sent: number[] = [];
  t.mock.method(system, 'getScreenSize', async () => ({ width, height }));
  t.mock.method(system, 'clickMouse', async (x: number) => { sent.push(x); });
  const deps: RuntimeDeps = {
    ...offline, capture: async () => bytes,
    groundVlm: async buf => {
      const x = buf.equals(a) ? 63 : 162;
      return [{ label: 'Apply', id: 'e1', role: 'button', confidence: 1, source: 'vlm',
        center: { x, y: 64 }, bbox: { x0: x - 10, x1: x + 10, y0: 54, y1: 74 } }];
    },
  };
  const stack = buildAutonomyStack(config, deps);
  const goal = new GoalStateMachine({ goal: 'Apply', successCriteria: ['saved'], maxSteps: 1 });
  const result = await runAutonomousLoop({
    goal, perceive: stack.perceive, execute: createExecute({ ...deps, spec: goal.spec }),
    sleep: async () => {},
    policy: { decide: async ({ snapshot }) => {
      const current = snapshot.elements[0];
      seen.push(current.center.x);
      bytes = b; // Change the live pixels after perception, before the first dispatch.
      return { action: { ...click, target: current }, uncertain: false, degraded: false };
    } },
  });
  assert.deepEqual(seen, [63, 162]);
  assert.deepEqual(sent, [162]);
  assert.equal(result.steps, 1);
  assert.notEqual(result.phase, 'achieved', 'a new click alone cannot prove a save');
});

test('a reused tool binds its retained dispatch port to the next run’s observation', async t => {
  let bytes = await image(), clicks = 0;
  t.mock.method(system, 'getScreenSize', async () => ({ width, height }));
  t.mock.method(system, 'clickMouse', async () => { clicks++; });
  const deps: RuntimeDeps = { ...offline, capture: async () => bytes };
  await buildAutonomyStack(config, deps).perceive();
  const first = bytes;
  bytes = await image(64, 64);
  const stack = buildAutonomyStack(config, deps);
  await stack.perceive();
  const execute = createExecute({ ...deps, spec });
  bytes = first;
  assert.equal((await execute(click)).dispatchFreshness, 'stale');
  assert.equal(clicks, 0);
});

test('an explicitly disabled live hit vetoes even a hand cursor, absence preserves legacy behaviour', async t => {
  const bytes = await image();
  let clicks = 0, enabled: boolean | undefined = false;
  t.mock.method(system, 'getScreenSize', async () => ({ width, height }));
  t.mock.method(system, 'clickMouse', async () => { clicks++; });
  const deps: RuntimeDeps = {
    ...offline, capture: async () => bytes,
    probe: {
      hitTestPoint: async () => ({ available: true, classification: 'control', controlType: 'Button', enabled }),
      cursorKind: async () => 'hand',
    },
  };
  const stack = buildAutonomyStack(config, deps);
  await stack.perceive();
  const execute = createExecute({ ...deps, spec });
  const blocked = await execute(click);
  assert.match(blocked.note!, /已禁用/);
  assert.equal(clicks, 0);
  enabled = undefined;
  await execute(click);
  assert.equal(clicks, 1);
});

test('LRU returns current OCR and rejects changed geometry, expired entries, clock reversal and evictions', async () => {
  let now = 100, x = 2, calls = 0, label = 'A';
  const perceive = createPerceive({
    ...offline, capture: async () => Buffer.from('same bytes'), imageSize: async () => ({ width, height }),
    now: () => now,
    readWords: async () => [{ label, confidence: 1, bbox: { x0: x, y0: 1, x1: x + 1, y1: 3 } }],
    groundVlm: async () => {
      calls++;
      return [{ ...target, role: 'button', source: 'vlm', id: 'e1', confidence: 1 }];
    },
  });
  await perceive();
  x++;
  await perceive();
  assert.equal(calls, 2);
  for (const text of ['B', 'C', 'A', 'D']) {
    label = text;
    assert.equal((await perceive()).textDigest, text);
  }
  assert.equal(calls, 5);
  label = 'A';
  now += 29_999;
  assert.ok((await perceive()).notes?.includes('vlm-reused-unchanged'));
  now++;
  await perceive();
  now--;
  await perceive();
  assert.equal(calls, 7);
  x--;
  await perceive();
  assert.equal(calls, 8);
});
