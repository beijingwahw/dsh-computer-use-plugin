import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const backend = require('../dist/physicalBackend.js');
const systemModule = require('../dist/system.js');
const { system, serialize, StaleDispatchError, hotkeyBlacklistHit, isHotkeyBlacklistError } = systemModule;
const { PhysicalExecutionAdapterImpl } = require('../dist/physicalExecution/adapter.js');
const { createExecute } = require('../dist/autonomy/runtime.js');
const { runAutonomousLoop } = require('../dist/autonomy/autoPilot.js');
const { GoalStateMachine } = require('../dist/autonomy/goalState.js');
const { composeSnapshot } = require('../dist/autonomy/worldSnapshot.js');
const { skillLibrary } = require('../dist/skillLibrary.js');

const savedLegacy = process.env.DSH_FORCE_LEGACY_SYSTEM;
afterEach(() => {
  backend._reset_forTests();
  system.setWindowDelegate(null);
  if (savedLegacy === undefined) delete process.env.DSH_FORCE_LEGACY_SYSTEM;
  else process.env.DSH_FORCE_LEGACY_SYSTEM = savedLegacy;
});

function fakeAdapter(calls: Array<{ method: string; args: any[] }>) {
  const ok = (value: any) => ({ ok: true, value });
  const adapter: Record<string, any> = {
    takeScreenshot: async (args: any) => {
      calls.push({ method: 'takeScreenshot', args: [args] });
      return ok({
        width: 100, height: 100,
        dhash: 'a'.repeat(16), phash: 'b'.repeat(16), region_dhash: 'c'.repeat(16),
        frame_id: 1, transport: 'base64', image_base64: Buffer.from('png').toString('base64'),
        unchanged: args.metaOnly === true, coordinate_map: { screen_width: 100, screen_height: 100 },
        salience: null, display: 0, surface: 'host:0',
      });
    },
    health: async (fresh?: boolean) => {
      calls.push({ method: 'health', args: [fresh] });
      return ok({ version: '0.10.0', screen: { width: 100, height: 100 }, execution_features: { uia_value_verification: true } });
    },
    getDisplays: async () => ok({ displays: [{ name: 'Display0', x: 0, y: 0, width: 100, height: 100, primary: true }] }),
    getCursor: async () => ok({ x: 10, y: 10 }),
    focusRect: async () => ok({ available: true, rect: { x0: 0.1, y0: 0.1, x1: 0.2, y1: 0.2 } }),
    clickMouse: async (args: any) => { calls.push({ method: 'clickMouse', args: [args] }); return ok(undefined); },
    typeText: async (args: any) => { calls.push({ method: 'typeText', args: [args] }); return ok({ typed_chars: args.text.length, verified: true }); },
    scrollPage: async (args: any) => { calls.push({ method: 'scrollPage', args: [args] }); return ok(undefined); },
    pressHotkey: async (args: any) => { calls.push({ method: 'pressHotkey', args: [args] }); return ok(undefined); },
    dragMouse: async (args: any) => { calls.push({ method: 'dragMouse', args: [args] }); return ok(undefined); },
    moveMouse: async (args: any) => { calls.push({ method: 'moveMouse', args: [args] }); return ok(undefined); },
    holdKey: async (args: any) => ok({ hold_id: 'h1', kind: 'key', target: args.key, ttl_ms: args.ttlMs, held: true }),
    holdMouse: async (args: any) => ok({ hold_id: 'h2', kind: 'mouse', target: args.button, ttl_ms: args.ttlMs, held: true }),
    releaseHold: async (args: any) => ok({ hold_id: args.holdId, released: true }),
    releaseAllHolds: async (args: any) => ok({ released: 1, hold_ids: ['h1'], reason: args.reason }),
    getInputHolds: async () => ok([{ hold_id: 'h1', kind: 'key', target: 'ctrl', ttl_ms: 1000, acquired_at: 0, expires_at: 1000 }]),
    getInputHoldAudit: async () => ok([]),
    hitTest: async (args: any) => ok({ name: 'Button', role: 'button', rect: { x0: 0.1, y0: 0.1, x1: 0.2, y1: 0.2 } }),
    hitTestBatch: async (args: any) => ok({ results: args.points.map(() => ({ name: 'Button', role: 'button' })) }),
    switchWindow: async (args: any) => ok({ method: 'native', matched: args.keyword, window_id: 'win32:1' }),
    switchWindowById: async (args: any) => ok({ method: 'native', matched: 'Target', window_id: args.windowId }),
    getWindows: async () => ok({ method: 'native', windows: [{ window_id: 'win32:1', title: 'Target', rect: { x: 0, y: 0, width: 100, height: 100 }, surface: 'host:0' }] }),
    getActiveWindow: async () => ok({ method: 'native', title: 'Target', window_id: 'win32:1', surface: 'host:0' }),
    getCursorKind: async () => ok({ kind: 'pointer' }),
    frameStats: async () => ok({ stats: [{ mean: 1, stdev: 0 }] }),
    frameRegionHash: async () => ok({ region_dhash: 'd'.repeat(16) }),
    frameRowmeans: async () => ok({ rows: [1, 2] }),
    frameDiff: async () => ok({ changed_regions: [], region_count: 0 }),
    ocrImage: async () => ok({ words: [] }),
    getUiTree: async () => ok({ elements: [], fault: null }),
    getDevices: async () => ok({ devices: [{ serial: 's1', state: 'device', surface_id: 'android:s1', resolution: { width: 100, height: 200 } }], degraded: false }),
    atomicAction: async (args: any) => ok({
      verb: args.verb, receipt: {},
      before: { dhash: 'a', phash: 'b', region_dhash: 'c', region_dhash2: 'd', frame_id: 1 },
      after: { stable: true, dhash: 'a', phash: 'b', region_dhash: 'c', region_dhash2: 'd', frame_id: 2, stable_distance: 0, polls: 1, elapsed_ms: 1 },
    }),
    waitStable: async () => ok({ stable: true, dhash: 'a', phash: 'b', region_dhash: 'c', region_dhash2: 'd', frame_id: 2, stable_distance: 0, polls: 1, elapsed_ms: 1 }),
    waitChange: async () => ok({ changed: true, dhash: 'a', distance: 1, elapsed_ms: 1 }),
  };
  return adapter;
}

test('dist runtime coverage: system facade exercises capture, geometry, input, windows, and holds', async () => {
  delete process.env.DSH_FORCE_LEGACY_SYSTEM;
  const calls: Array<{ method: string; args: any[] }> = [];
  backend._setAdapterForTests(fakeAdapter(calls), {
    version: '0.10.0', screen: { width: 100, height: 100 }, execution_features: { uia_value_verification: true },
  });
  await system.configure({ dryRun: false, clickFocusGuard: false, typeFocusGuard: false, hotkeyBlacklist: 'alt+f4,meta', hostWindowMarkersCsv: 'dsh' });
  assert.equal(Buffer.isBuffer(await system.captureScreen()), true);
  assert.equal((await system.captureScreenWithOverlay({ gridDivisions: 2, gridLabels: true, crosshair: { x: 0.5, y: 0.5 } })).width, 100);
  assert.equal((await system.captureScreenWithOverlay({ metaOnly: true })).buffer, null);
  assert.equal(await system.frameRegionHash(1, { x: 0.5, y: 0.5, r: 0.1 }), 'd'.repeat(16));
  assert.deepEqual(await system.getScreenSize(), { width: 100, height: 100 });
  assert.deepEqual(await system.getMousePosition(), { x: 10, y: 10 });
  assert.equal((await system.getFocusedElementRect())?.available, true);
  assert.equal((await system.getAllDisplays())[0]?.name, 'Display0');
  assert.equal((await system.getActiveDisplay()).width, 100);
  await system.clickMouse(10, 10);
  await system.clickMouseSurface(0.1, 0.1, 'left', 'host:0');
  await system.dragMouseSurface({ x: 0.1, y: 0.1 }, { x: 0.2, y: 0.2 }, 'host:0');
  assert.deepEqual(await system.getSurfaceSize('host:0'), { width: 100, height: 100 });
  assert.deepEqual(await system.getSurfaceSize('android:s1'), { width: 100, height: 200 });
  await system.moveMouse(10, 10, 1);
  assert.equal(system.uiaValueVerificationAvailable(), true);
  assert.equal((await system.typeText('abc', false, undefined, undefined, undefined, true))?.typed_chars, 3);
  await system.dragMouse({ x: 10, y: 10 }, { x: 20, y: 20 });
  await system.scroll('down', 1);
  assert.deepEqual(await system.effectiveHotkeyKeys(['ctrl', 's']), ['ctrl', 's']);
  assert.equal((await system.holdKey('ctrl')).held, true);
  assert.equal((await system.holdMouse('left')).held, true);
  assert.equal((await system.releaseHold('h1')).released, true);
  assert.equal((await system.releaseAllHolds()).released, 1);
  assert.equal((await system.getInputHolds()).length, 1);
  assert.deepEqual(await system.getInputHoldAudit(), []);
  await system.pressHotkey(['ctrl', 's']);
  await assert.rejects(system.pressHotkey(['alt', 'f4']), /SYSTEM_HOTKEY_BLOCKED/);
  assert.equal(isHotkeyBlacklistError(new Error('[SYSTEM_HOTKEY_BLOCKED] x')), true);
  assert.equal(hotkeyBlacklistHit(['alt', 'alt', 'f4'], 'alt+f4'), 'alt+f4');
  assert.deepEqual(await system.listWindows(), { method: 'native', windows: [{ window_id: 'win32:1', title: 'Target', rect: { x: 0, y: 0, width: 100, height: 100 }, surface: 'host:0' }] });
  assert.equal((await system.switchWindowById('win32:1')).windowId, 'win32:1');
  assert.equal((await system.switchWindowByTitle('Target')).matched, 'Target');
  assert.deepEqual(await system.getForegroundWindowIdentity(), { title: 'Target', windowId: 'win32:1', surface: 'host:0' });
  assert.equal(await system.getForegroundWindowTitle(), 'Target');
  assert.equal(calls.some(call => call.method === 'clickMouse'), true);
  assert.equal(calls.some(call => call.method === 'typeText'), true);
  await system.configure({ dryRun: true, hotkeyBlacklist: '' });
  assert.deepEqual(await system.openUrl('https://example.com'), { method: 'dry-run' });
});

test('dist runtime coverage: backend helpers and evidence endpoints work with a fake adapter', async () => {
  delete process.env.DSH_FORCE_LEGACY_SYSTEM;
  const calls: Array<{ method: string; args: any[] }> = [];
  backend._setAdapterForTests(fakeAdapter(calls), { version: '0.10.0', screen: { width: 100, height: 100 }, execution_features: { uia_value_verification: true } });
  assert.equal(typeof backend.defaultKeyPath(), 'string');
  assert.equal(typeof backend.defaultMmapDir(), 'string');
  assert.equal(backend.svcVersionAtLeast('0.10.0', '0.8.0'), true);
  assert.deepEqual(backend.parseSurfaceId('host:2'), { kind: 'host', index: 2 });
  assert.deepEqual(backend.parseSurfaceId('android:s1'), { kind: 'android', serial: 's1' });
  assert.equal(backend.hostSurface(2), 'host:2');
  assert.equal(backend.androidSurface('s1'), 'android:s1');
  backend.noteFrameForDiff(1); backend.noteFrameForDiff(2); backend.noteFrameForDiff(3);
  assert.deepEqual(backend.lastTwoDiffFrames(), [2, 3]);
  assert.equal((await backend.captureProcessed({ metaOnly: true })).buffer, null);
  assert.equal((await backend.getDisplays()).length, 1);
  assert.equal((await backend.getScreenSize()).width, 100);
  assert.equal((await backend.getCursor()).x, 10);
  assert.equal((await backend.getCursorKind()).kind, 'pointer');
  assert.equal((await backend.getFocusRect()).available, true);
  assert.equal((await backend.hitTest(0.1, 0.1)).name, 'Button');
  assert.equal((await backend.hitTestBatch([{ x: 0.1, y: 0.1 }])).length, 1);
  assert.equal((await backend.frameStats(1, [{ x: 0, y: 0, width: 1, height: 1 }]))[0]?.mean, 1);
  assert.equal(await backend.frameRegionHash(1, { x: 0.5, y: 0.5, r: 0.1 }), 'd'.repeat(16));
  assert.deepEqual(await backend.frameRowmeans(1), [1, 2]);
  assert.equal((await backend.frameDiff({ frameA: 1, frameB: 2 })).region_count, 0);
  assert.deepEqual(await backend.ocrImage(Buffer.from('png')), { words: [] });
  assert.deepEqual(await backend.getUiTree({ source: 'tree' }), { elements: [], fault: null });
  assert.equal((await backend.listMobileDevices()).devices.length, 1);
  assert.deepEqual(await backend.listSurfaces(), { host: ['host:0'], android: ['android:s1'], degraded: false });
  assert.equal((await backend.atomicAction({ verb: 'click_mouse', params: {} })).after.stable, true);
  assert.equal((await backend.waitStable({})).stable, true);
  assert.equal((await backend.waitChange({})).changed, true);
  assert.equal(backend.spinalReflexAvailable(), true);
  assert.equal(backend.myelinAvailable(), true);
  assert.equal(backend.wideMyelinAvailable(), true);
  assert.equal(backend.inputHoldsAvailable(), true);
  assert.equal(backend.uiaValueVerificationAvailable(), true);
  assert.equal(backend.healthSnapshot()?.version, '0.10.0');
  assert.equal((await backend.ensureRuntimeProfile()) !== null, true);
  assert.equal(backend._hasManager_forTests(), false);
  assert.equal(backend._managedPid_forTests(), null);
  assert.equal(typeof backend.pacemakerStats().revives, 'number');
  await backend.stopBackend();
});

test('dist runtime coverage: serialize preserves queue order and recovers after failures', async () => {
  const order: string[] = [];
  const outer = serialize(async () => {
    order.push('outer:start');
    await serialize(async () => { order.push('inner'); });
    order.push('outer:end');
  });
  const follower = serialize(async () => { order.push('follower'); });
  await Promise.all([outer, follower]);
  assert.deepEqual(order, ['outer:start', 'inner', 'outer:end', 'follower']);
  await assert.rejects(serialize(async () => { throw new Error('boom'); }), /boom/);
  assert.equal(await serialize(async () => 42), 42);
  assert.equal(new StaleDispatchError('stale') instanceof Error, true);
});

test('dist runtime coverage: physical adapter validates configuration and maps every public payload', async () => {
  const unconfigured = new PhysicalExecutionAdapterImpl();
  assert.equal((await unconfigured.init()).ok, false);
  assert.equal((await unconfigured.health()).ok, false);
  assert.equal((await unconfigured.clickMouse({ x: 0.1, y: 0.2 })).ok, false);
  assert.equal((await unconfigured.callGet('/cursor')).ok, false);
  assert.equal((await unconfigured.releaseShm('frame')).ok, false);
  assert.throws(() => unconfigured.configure({ baseUrl: 'file:///tmp', timeoutMs: 0, enableAuth: false }));

  const adapter = new PhysicalExecutionAdapterImpl();
  adapter.configure({ baseUrl: 'http://127.0.0.1:1/v1', timeoutMs: 1_000, enableAuth: false });
  assert.equal((await adapter.init()).ok, true);
  assert.equal(adapter.runtimeProfile(), null);
  const calls: Array<{ path: string; body: any; signal?: AbortSignal; features: string[] }> = [];
  (adapter as any).call = async (path: string, body: any, signal?: AbortSignal, features: string[] = []) => {
    calls.push({ path, body, signal, features });
    return { ok: true, value: { path } };
  };
  (adapter as any).callGet = async (path: string, signal?: AbortSignal, features: string[] = []) => {
    calls.push({ path, body: undefined, signal, features });
    return { ok: true, value: { path } };
  };

  assert.equal((await adapter.clickMouse({
    x: 0.1, y: 0.2, button: 'right', clickCount: 2, dryRun: true, surface: 'host:0',
    modifiers: ['ctrl'], expectedGeometry: { width: 100, height: 100 }, expectedWindowId: 'win32:1',
  })).ok, true);
  assert.equal((await adapter.clickMouse({ x: 0.1, y: 0.2, surface: 'android:s1', expectedWindowId: 'win32:1' })).ok, false);
  assert.equal((await adapter.typeText({ text: 'hello', clearFirst: true, verifyValue: true, expectedWindowId: 'win32:1' })).ok, true);
  assert.equal((await adapter.typeText({ text: 'hello', surface: 'android:s1', verifyValue: true })).ok, false);
  assert.equal((await adapter.scrollPage({ direction: 'down', amount: 1, surface: 'host:0' })).ok, true);
  assert.equal((await adapter.pressHotkey({ keys: ['ctrl', 's'], expectedEffectiveKeys: ['ctrl', 's'], expectedWindowId: 'win32:1' })).ok, true);
  assert.equal((await adapter.holdKey({ key: 'ctrl', ttlMs: 500 })).ok, true);
  assert.equal((await adapter.holdMouse({ button: 'left' })).ok, true);
  assert.equal((await adapter.releaseHold({ holdId: 'h1' })).ok, true);
  assert.equal((await adapter.releaseAllHolds({ reason: 'test' })).ok, true);
  assert.equal((await adapter.getInputHolds()).ok, true);
  assert.equal((await adapter.getInputHoldAudit()).ok, true);
  assert.equal((await adapter.dragMouse({
    start: { x: 0.1, y: 0.2 }, end: { x: 0.3, y: 0.4 }, modifiers: ['shift'],
    expectedGeometry: { width: 100, height: 100 }, expectedWindowId: 'win32:1', surface: 'host:0',
  })).ok, true);
  assert.equal((await adapter.moveMouse({ x: 10, y: 20, durationMs: 5, surface: 'host:0' })).ok, true);
  assert.equal((await adapter.takeScreenshot({
    format: 'jpeg', quality: 80, region: { x0: 0, y0: 0, x1: 10, y1: 10 }, overlay: true,
    maxWidth: 100, upscale: true, wantHashes: true, wantRegionHash: true, gate: true,
    keepFrame: true, keepEvidence: true, metaOnly: true, wantSalience: true, display: 0, surface: 'host:0',
  })).ok, true);
  assert.equal((await adapter.getDevices()).ok, true);
  assert.equal((await adapter.getCursor()).ok, true);
  assert.equal((await adapter.getCursorKind()).ok, true);
  assert.equal((await adapter.hitTest({ x: 0.1, y: 0.2 })).ok, true);
  assert.equal((await adapter.focusRect()).ok, true);
  assert.equal((await adapter.hitTestBatch({ points: [{ x: 0.1, y: 0.2 }] })).ok, true);
  assert.equal((await adapter.getDisplays()).ok, true);
  assert.equal((await adapter.frameStats(1, [{ x: 0, y: 0, width: 10, height: 10 }])).ok, true);
  assert.equal((await adapter.frameRegionHash(1, { x: 0, y: 0, width: 10, height: 10 })).ok, true);
  assert.equal((await adapter.frameRowmeans(1, 32)).ok, true);
  assert.equal((await adapter.frameDiff({ frameA: 1, frameB: 2, block: 16, annotate: true })).ok, true);
  assert.equal((await adapter.waitStable({ pollMs: 10, maxWaitMs: 100, tolerance: 2, wantRegionHash: true, keepFrame: true })).ok, true);
  assert.equal((await adapter.waitChange({ referenceDhash: 'a'.repeat(16), minDistance: 4, timeoutMs: 100, pollMs: 10 })).ok, true);
  assert.equal((await adapter.atomicAction({
    verb: 'click_mouse', params: { x: 0.1, y: 0.2, click_count: 2, modifiers: ['ctrl'], dry_run: true, surface: 'host:0' },
    expectedWindowId: 'win32:1', expectedEffectiveKeys: ['ctrl', 's'], expectedGeometry: { width: 100, height: 100 },
    pollMs: 10, maxWaitMs: 100, tolerance: 2, wantRegionHash: true, wantRegionHash2: true, keepFrame: true,
  })).ok, true);
  assert.equal((await adapter.atomicAction({ verb: 'scroll_page', params: {}, expectedWindowId: 'win32:1' })).ok, false);
  assert.equal((await adapter.atomicAction({ verb: 'type_text', params: { text: 'x', surface: 'android:s1', verify_value: true } })).ok, false);
  assert.equal((await adapter.ocrImage({ imageBase64: 'aGVsbG8=' })).ok, true);
  assert.equal((await adapter.getUiTree({ source: 'tree', surface: 'host:0', region: { x0: 0, y0: 0, x1: 10, y1: 10 }, funnelCeiling: 'L1', deepL1: true, windowId: 'win32:1' })).ok, true);
  assert.equal((await adapter.switchWindow({ keyword: 'Target' })).ok, true);
  assert.equal((await adapter.switchWindowById({ windowId: 'win32:1' })).ok, true);
  assert.equal((await adapter.getWindows()).ok, true);
  assert.equal((await adapter.getActiveWindow()).ok, true);

  (adapter as any).takeScreenshot = async () => ({ ok: true, value: { transport: 'base64', width: 10, height: 10 } });
  const handle = await adapter.takeScreenshotHandle({});
  assert.equal(handle.ok, true);
  await handle.value.release();
  (adapter as any).takeScreenshot = async () => ({ ok: false, error: { kind: 'test', detail: 'failed' } });
  assert.equal((await adapter.takeScreenshotHandle({})).ok, false);

  assert.equal(calls.some(call => call.path === '/click_mouse' && call.body.click_count === 2), true);
  assert.equal(calls.some(call => call.path === '/action' && call.body.want_region_hash2 === true), true);
  assert.equal(calls.some(call => call.path === '/get_ui_tree' && call.body.funnel_ceiling === 'L1'), true);
  const missing = { execution_features: {} };
  (adapter as any).state.healthCache = { info: missing, fetchedAt: performance.now() };
  (adapter as any).readHealth = async () => ({ ok: true, value: missing });
  assert.equal((await (adapter as any).requireFeatures(adapter.state, ['missing'])).ok, false);
  assert.equal(await (adapter as any).requireFeatures(adapter.state, []), null);
  (adapter as any).state.config.enableAuth = true;
  (adapter as any).state.key = null;
  assert.equal((adapter as any).buildAuthHeadersSync()['X-Cap-Token'], '');
  (adapter as any).state.key = Buffer.alloc(32, 7);
  assert.ok((adapter as any).buildAuthHeadersSync()['X-Cap-Token'].length > 0);
  adapter.reset();
  assert.equal(adapter.runtimeProfile(), null);
});

test('dist runtime coverage: MCP autonomy handler is default-off and maps trusted receipts honestly', async () => {
  const surface = 'host:0';
  const snapshot = composeSnapshot({ width: 512, height: 384, dhash: 'a'.repeat(16), now: 1000 });
  const action = {
    kind: 'mcp_invoke',
    payload: { serverId: 'fixture', toolId: 'fixture.increment', arguments: { value: 1, note: 'SECRET-RUNTIME' } },
    rationale: 'test', expectedEffect: 'fixture changes', utility: 0.5, riskTier: 'benign',
  };
  const base = {
    capture: async () => Buffer.from([1]),
    imageSize: async () => ({ width: 512, height: 384 }),
    dhashOf: async () => 'a'.repeat(16),
    readWords: async () => [],
    now: () => 1000,
    sleep: async () => {},
    lastSnapshotRef: { current: snapshot },
    evidenceSurface: () => surface,
    pilotId: 'pilot-a',
    lifecycleRunId: 'run-a',
    spec: { goal: 'g', successCriteria: ['fixture count is 1'] },
    width: 512,
    height: 384,
  };
  const unavailable = await createExecute(base)(action);
  assert.equal(unavailable.outcome, 'no_effect');
  assert.equal(unavailable.note, 'mcp_invoke:unavailable');
  assert.equal(unavailable.physicalDispatches, 0);

  const calls: any[] = [];
  const port = {
    describe: () => ({ available: true, supportedKinds: ['mcp_invoke'], toolCount: 1, reason: 'test' }),
    resolve: () => ({
      id: 'fixture.increment', serverId: 'fixture', digest: '1'.repeat(64),
      supportedActionKinds: ['mcp.invoke'], riskTier: 'benign', sideEffect: false,
      verifiable: true, allowedSurfaces: [surface], approvalScopeDigest: null,
    }),
    invoke: async (request: unknown, hooks?: { onDispatch?: () => void | Promise<void> }) => {
      await hooks?.onDispatch?.();
      calls.push(request);
      return {
        invocationId: `mcp-${'2'.repeat(64)}`, status: 'verified', reasonCodes: ['verified'],
        dispatched: true, transportStatus: 'returned', resultDigest: 'e'.repeat(64),
        resultBytes: 128, revision: 'f'.repeat(64), observedAt: 1000,
        receiptDigest: '3'.repeat(64), authority: 'action-receipt-only', successDeclared: false,
      };
    },
  };
  const taskEvidenceRequests: any[] = [];
  const verified = await createExecute({
    ...base,
    mcpExecution: port,
    mcpTaskEvidence: {
      observe: async (request: unknown) => {
        taskEvidenceRequests.push(request);
        return { criteriaEvidence: [{ index: 0, status: 'met' }], evidenceRefs: ['ev:9'] };
      },
    },
  })(action);
  assert.equal(verified.outcome, 'progress');
  assert.equal(verified.physicalDispatches, 1);
  assert.equal(verified.mcpEvidence?.status, 'verified');
  assert.deepEqual(verified.criteriaEvidence, [{ index: 0, status: 'met' }]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].surface, surface);
  assert.match(calls[0].observationDigest, /^[0-9a-f]{64}$/);
  assert.equal(taskEvidenceRequests.length, 1);
  assert.equal(taskEvidenceRequests[0].outcomeStatus, 'verified');
  assert.equal(JSON.stringify(verified).includes('SECRET-RUNTIME'), false);
});

test('dist runtime coverage: MCP task evidence survives OCR recheck but final-state failure still blocks', async () => {
  const surface = 'host:0';
  const snapshot = composeSnapshot({ width: 512, height: 384, dhash: 'a'.repeat(16), now: 1000 });
  const port = {
    describe: () => ({ available: true, supportedKinds: ['mcp_invoke'], toolCount: 1, reason: 'test' }),
    resolve: () => ({
      id: 'fixture.increment', serverId: 'fixture', digest: '1'.repeat(64),
      supportedActionKinds: ['mcp.invoke'], riskTier: 'benign', sideEffect: false,
      verifiable: true, allowedSurfaces: [surface], approvalScopeDigest: null,
    }),
    invoke: async (_request: unknown, hooks?: { onDispatch?: () => void | Promise<void> }) => {
      await hooks?.onDispatch?.();
      return {
        invocationId: `mcp-${'2'.repeat(64)}`, status: 'verified', reasonCodes: ['verified'],
        dispatched: true, transportStatus: 'returned', resultDigest: 'e'.repeat(64),
        resultBytes: 128, revision: 'f'.repeat(64), observedAt: 1000,
        receiptDigest: '3'.repeat(64), authority: 'action-receipt-only', successDeclared: false,
      };
    },
  };
  const run = async (finalStatus: 'pass' | 'fail') => {
    const spec = { goal: 'g', successCriteria: ['fixture count is 1'], maxSteps: 2 };
    const goal = new GoalStateMachine(spec, () => 1000);
    let actions = 0;
    const execute = createExecute({
      capture: async () => Buffer.from([1]),
      imageSize: async () => ({ width: 512, height: 384 }),
      dhashOf: async () => 'a'.repeat(16),
      readWords: async () => [],
      now: () => 1000,
      sleep: async () => {},
      lastSnapshotRef: { current: snapshot },
      evidenceSurface: () => surface,
      pilotId: 'pilot-a',
      lifecycleRunId: 'run-a',
      spec,
      width: 512,
      height: 384,
      mcpExecution: port,
      mcpTaskEvidence: { observe: async () => ({ criteriaEvidence: [{ index: 0, status: 'met' }] }) },
    });
    const result = await runAutonomousLoop({
      perceive: async () => snapshot,
      policy: {
        decide: async () => ({
          action: actions++ === 0
            ? { kind: 'mcp_invoke', payload: { serverId: 'fixture', toolId: 'fixture.increment', arguments: {} }, rationale: 'test', expectedEffect: 'fixture changes', utility: 0.5, riskTier: 'benign' }
            : { kind: 'declare', rationale: 'recheck', expectedEffect: 'none', utility: 0.1, riskTier: 'benign' },
          uncertain: false,
          degraded: false,
        }),
      },
      execute,
      goal,
      mcpExecution: port,
      criteriaRecheck: async () => 'unrelated visual text',
      finalStateObserver: async () => ({ status: finalStatus, evidence: 'independent fixture state' }),
      now: () => 1000,
      sleep: async () => {},
    }, { maxSteps: 2 });
    return { result, goal };
  };
  const passed = await run('pass');
  assert.equal(passed.result.phase, 'achieved');
  assert.equal(passed.result.steps, 1);
  assert.equal(passed.goal.progress.criteriaStatus[0]?.status, 'met');
  const failed = await run('fail');
  assert.equal(failed.result.phase, 'blocked');
  assert.notEqual(failed.goal.progress.criteriaStatus[0]?.status, 'met');
});

test('dist runtime coverage: focus shortcut preserves repeatable activation and dead-world honesty', async () => {
  const savedClick = system.clickMouse;
  const savedSize = system.getScreenSize;
  let clicked = false;
  let clicks = 0;
  system.clickMouse = async () => { clicks += 1; clicked = true; };
  system.getScreenSize = async () => ({ width: 512, height: 384 });
  try {
    let focusPoint = { x: -9, y: -9, extrapolated: false };
    const deps: any = {
      capture: async () => clicked ? Buffer.from([2]) : Buffer.from([1]),
      imageSize: async () => ({ width: 512, height: 384 }),
      dhashOf: async (buffer: Buffer) => buffer[0] === 1 ? 'a'.repeat(16) : 'b'.repeat(16),
      readWords: async () => [],
      now: () => 1000,
      sleep: async () => {},
      focus: {
        predicted: () => ({ ...focusPoint }),
        set: (x: number, y: number) => { focusPoint = { x, y, extrapolated: false }; },
      },
      w1: { clickRetryMax: 0 },
      lastSnapshotRef: { current: null },
      spec: { goal: 'g', successCriteria: [] },
      width: 512,
      height: 384,
    };
    const execute = createExecute(deps);
    const action = {
      kind: 'click',
      target: { bbox: { x0: 100, y0: 100, x1: 200, y1: 140 }, center: { x: 150, y: 120 }, label: '+1' },
      rationale: 'repeatable activation', expectedEffect: 'increment', utility: 0.5, riskTier: 'benign',
    };
    const first = await execute(action);
    assert.equal(first.outcome, 'progress');
    assert.equal(first.physicalDispatches, 1);
    assert.equal(clicks, 1);

    deps.lastSnapshotRef.current = composeSnapshot({ width: 512, height: 384, dhash: 'b'.repeat(16), now: 1000 });
    const second = await execute(action);
    assert.equal(second.outcome, 'no_effect');
    assert.equal(second.physicalDispatches, 1, 'progress 后的同目标重复激活不得短路');
    assert.equal(clicks, 2);

    const third = await execute(action);
    assert.equal(third.outcome, 'no_effect');
    assert.match(third.note ?? '', /焦点短路/);
    assert.equal(third.physicalDispatches, undefined);
    assert.equal(clicks, 2, '确认 no_effect 后的重复点击才短路');

    deps.lastSnapshotRef.current = composeSnapshot({ width: 512, height: 384, dhash: '0'.repeat(16), now: 1000 });
    const fourth = await execute(action);
    assert.equal(fourth.outcome, 'progress', '宿主观察变化后不得沿用旧焦点短路');
    assert.equal(fourth.physicalDispatches, 1);
    assert.equal(clicks, 3);
  } finally {
    system.clickMouse = savedClick;
    system.getScreenSize = savedSize;
  }
});

test('dist runtime coverage: macro execution reports every real physical dispatch', async () => {
  skillLibrary.configure(true, '', 50);
  skillLibrary.reset();
  const skill = skillLibrary.induce('dist macro dispatch accounting', [
    { tool: 'type_text', args: { text: 'alpha', clearFirst: true } },
    { tool: 'press_hotkey', args: { keys: ['ctrl', 's'] } },
  ]);
  assert.ok(skill);
  const savedType = system.typeText;
  const savedHotkey = system.pressHotkey;
  const typed: string[] = [];
  const hotkeys: string[][] = [];
  system.typeText = async (text: string) => { typed.push(text); };
  system.pressHotkey = async (keys: readonly string[]) => { hotkeys.push([...keys]); };
  try {
    const execute = createExecute({
      capture: async () => Buffer.from([1]),
      imageSize: async () => ({ width: 512, height: 384 }),
      dhashOf: async () => 'a'.repeat(16),
      readWords: async () => [],
      now: () => 1000,
      sleep: async () => {},
      lastSnapshotRef: { current: composeSnapshot({ width: 512, height: 384, dhash: 'a'.repeat(16), now: 1000 }) },
      spec: { goal: 'g', successCriteria: [] },
      width: 512,
      height: 384,
    });
    const out = await execute({
      kind: 'macro', payload: { skillId: skill.id },
      rationale: 'test', expectedEffect: 'two physical steps', utility: 0.5, riskTier: 'benign',
    } as never);
    assert.equal(out.outcome, 'progress');
    assert.equal(out.physicalDispatches, 2);
    assert.deepEqual(typed, ['alpha']);
    assert.deepEqual(hotkeys, [['ctrl', 's']]);
  } finally {
    system.typeText = savedType;
    system.pressHotkey = savedHotkey;
  }
});
