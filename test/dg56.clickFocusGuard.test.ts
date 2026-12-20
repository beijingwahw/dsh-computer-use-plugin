import { afterEach, beforeEach, test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import type { Config } from '../src/config.ts';
import { approval, resetApproval, setConfirmCodeChannel, type ConfirmCodeDelivery } from '../src/approval.ts';
import * as backend from '../src/physicalBackend.ts';
import { system } from '../src/system.ts';
import {
  _resetWindowFocusGuardForTest,
  clearTargetWindow,
  observeScreenshotWindow,
  recordTargetWindow,
} from '../src/windowFocusGuard.ts';
import { createClickMouseTool } from '../src/tools/clickMouse.ts';
import { createTypeTextTool } from '../src/tools/typeText.ts';
import { createDragMouseTool } from '../src/tools/dragMouse.ts';
import { createPressHotkeyTool } from '../src/tools/pressHotkey.ts';
import { productionCanaryPorts } from '../src/guards/canaryGuard.ts';
import { createTakeScreenshotTool } from '../src/tools/takeScreenshot.ts';
import { createZoomInspectTool } from '../src/tools/zoomInspect.ts';
import { contextManager } from '../src/contextManager.ts';
import { actWithEvidence } from '../src/actionVerifier.ts';
import { guardClickFocus } from '../src/windowFocusGuard.ts';

const cfg = {
  dryRun: false,
  clickFocusGuard: true,
  typeFocusGuard: true,
  hostWindowMarkersCsv: 'dsh,deepseek harness',
  enableApprovalGate: false,
  enableRiskGate: false,
  dangerPatterns: '',
  riskPatterns: '',
  focusMaxAgeMs: 60_000,
  enableNotarizationLock: false,
  enableOcr: false,
  enableInteractivityProbe: false,
  enableJournal: false,
  enableUIMemory: false,
  enableActionDynamics: false,
  autoRemember: false,
  verifyActions: false,
  adaptiveSettle: false,
  actionSettleMs: 1,
  noopSimilarityThreshold: 0.97,
  regionVerifyRadius: 0,
} as unknown as Config;

let writes = 0;
let foreground: string | null = 'notepad|Untitled - Notepad';
let foregroundWindowId: string | undefined = 'win32:100';
let probes = 0;
let clickRequests: Array<Record<string, unknown>> = [];
let typeRequests: Array<Record<string, unknown>> = [];
let dragRequests: Array<Record<string, unknown>> = [];
let hotkeyRequests: Array<Record<string, unknown>> = [];
let atomicRequests: Array<Record<string, unknown>> = [];
const original = {
  clickMouse: system.clickMouse.bind(system),
  clickMouseSurface: system.clickMouseSurface.bind(system),
  getForegroundWindowTitle: system.getForegroundWindowTitle.bind(system),
  getForegroundWindowIdentity: system.getForegroundWindowIdentity?.bind(system),
  typeText: system.typeText.bind(system),
  getActiveDisplay: system.getActiveDisplay.bind(system),
  getMousePosition: system.getMousePosition.bind(system),
  captureScreenWithOverlay: system.captureScreenWithOverlay.bind(system),
};
const savedLegacy = process.env.DSH_FORCE_LEGACY_SYSTEM;

function installAdapter(enableAtomic = false, supportsWindowIdentity = true): void {
  backend._setAdapterForTests({
    getDisplays: async () => ({
      ok: true,
      value: { displays: [{ name: 'primary', x: 0, y: 0, width: 1000, height: 1000, primary: true }] },
    }),
    getScreenSize: async () => ({ ok: true, value: { width: 1000, height: 1000 } }),
    health: async () => ({
      ok: true,
      value: {
        ok: true, version: '0.10.0', screen: { width: 1000, height: 1000 },
        ...(supportsWindowIdentity ? { execution_features: { expected_window_identity: true, atomic_deadline: true, atomic_dry_run: true } } : {}),
      },
    }),
    clickMouse: async (args: Record<string, unknown>) => {
      if (args.expectedWindowId !== undefined && !supportsWindowIdentity) {
        return { ok: false, error: { kind: 'invalid_state', detail: 'physical service lacks required execution features: expected_window_identity', delivery: 'not_sent' } };
      }
      clickRequests.push(args);
      writes++;
      return { ok: true, value: undefined };
    },
    typeText: async (args: Record<string, unknown>) => {
      if (args.expectedWindowId !== undefined && !supportsWindowIdentity) {
        return { ok: false, error: { kind: 'invalid_state', detail: 'physical service lacks required execution features: expected_window_identity', delivery: 'not_sent' } };
      }
      typeRequests.push(args);
      writes++;
      return { ok: true, value: { typed_chars: String(args.text ?? '').length } };
    },
    dragMouse: async (args: Record<string, unknown>) => {
      if (args.expectedWindowId !== undefined && !supportsWindowIdentity) {
        return { ok: false, error: { kind: 'invalid_state', detail: 'physical service lacks required execution features: expected_window_identity', delivery: 'not_sent' } };
      }
      dragRequests.push(args);
      writes++;
      return { ok: true, value: undefined };
    },
    pressHotkey: async (args: Record<string, unknown>) => {
      if (args.expectedWindowId !== undefined && !supportsWindowIdentity) {
        return { ok: false, error: { kind: 'invalid_state', detail: 'physical service lacks required execution features: expected_window_identity', delivery: 'not_sent' } };
      }
      hotkeyRequests.push(args);
      writes++;
      return { ok: true, value: { pressed: args.keys, held: [] } };
    },
    takeScreenshot: async () => ({
      ok: true,
      value: {
        width: 1000, height: 1000, transport: 'base64',
        dhash: writes > 0 ? 'ffffffffffffffff' : '0000000000000000',
        phash: null, region_dhash: null, frame_id: 1,
      },
    }),
    atomicAction: async (args: Record<string, unknown>) => {
      const params = {
        ...(args.params as Record<string, unknown>),
        ...(args.expectedWindowId !== undefined ? { expected_window_id: args.expectedWindowId } : {}),
      };
      if (params.expected_window_id !== undefined && !supportsWindowIdentity) {
        return { ok: false, error: { kind: 'invalid_state', detail: 'physical service lacks required execution features: expected_window_identity', delivery: 'not_sent' } };
      }
      atomicRequests.push({ ...args, params });
      writes++;
      return {
        ok: true,
        value: {
          verb: args.verb,
          before: { dhash: '0000000000000000', region_dhash: null, frame_id: 1 },
          after: {
            stable: true, dhash: 'ffffffffffffffff', region_dhash: null,
            region_dhash2: null, frame_id: 2, stable_distance: 64, polls: 1, elapsed_ms: 1,
          },
          receipt: { delivery: 'sent' },
        },
      };
    },
  } as never, enableAtomic
    ? { ok: true, version: '0.10.0', screen: { width: 1000, height: 1000 }, ...(supportsWindowIdentity ? { execution_features: { expected_window_identity: true } } : {}) } as never
    : null);
}

beforeEach(async () => {
  delete process.env.DSH_FORCE_LEGACY_SYSTEM;
  resetApproval();
  writes = 0;
  probes = 0;
  clickRequests = [];
  typeRequests = [];
  dragRequests = [];
  hotkeyRequests = [];
  atomicRequests = [];
  foreground = 'notepad|Untitled - Notepad';
  foregroundWindowId = 'win32:100';
  _resetWindowFocusGuardForTest();
  recordTargetWindow({ keyword: 'notepad', matchedTitle: foreground });
  installAdapter();
  system.getForegroundWindowTitle = async () => { probes++; return foreground; };
  system.getForegroundWindowIdentity = async () => {
    probes++;
    return foreground === null ? null : { title: foreground, ...(foregroundWindowId ? { windowId: foregroundWindowId } : {}) };
  };
  await system.configure(cfg);
});

afterEach(async () => {
  resetApproval();
  setConfirmCodeChannel(null);
  system.clickMouse = original.clickMouse;
  system.clickMouseSurface = original.clickMouseSurface;
  system.getForegroundWindowTitle = original.getForegroundWindowTitle;
  system.typeText = original.typeText;
  if (original.getForegroundWindowIdentity) system.getForegroundWindowIdentity = original.getForegroundWindowIdentity;
  system.getActiveDisplay = original.getActiveDisplay;
  system.getMousePosition = original.getMousePosition;
  system.captureScreenWithOverlay = original.captureScreenWithOverlay;
  backend._setAdapterForTests(null);
  clearTargetWindow();
  contextManager.reset();
  await system.configure({ dryRun: false } as Config);
  if (savedLegacy === undefined) delete process.env.DSH_FORCE_LEGACY_SYSTEM;
  else process.env.DSH_FORCE_LEGACY_SYSTEM = savedLegacy;
});

test('D-G56: host focus theft blocks an ordinary click before physical dispatch', async () => {
  foreground = 'DeepSeek Harness';
  await assert.rejects(system.clickMouse(10, 10), /focus|foreground|host/i);
  assert.equal(writes, 0);
  assert.ok(probes > 0, 'the final dispatch boundary must observe foreground focus');
});

test('D-G56: unreadable foreground fails closed', async () => {
  foreground = null;
  await assert.rejects(system.clickMouse(10, 10), /focus|foreground|unknown/i);
  assert.equal(writes, 0);
});

test('D-G56: a different foreground window blocks the recorded target click', async () => {
  foreground = 'chrome|Example';
  await assert.rejects(system.clickMouse(10, 10), /focus|foreground|target|mismatch/i);
  assert.equal(writes, 0);
});

test('D-G56: matching observed target dispatches exactly once', async () => {
  await system.clickMouse(10, 10);
  assert.equal(writes, 1);
  assert.ok(probes > 0);
});

test('D-G56: ordinary host clicks bind the observed stable window identity through the adapter', async () => {
  observeScreenshotWindow({ foregroundTitle: foreground!, windowId: 'win32:100', surface: 'host:0' });
  await system.clickMouse(10, 10);
  assert.equal(writes, 1);
  assert.equal(clickRequests[0]?.expectedWindowId, 'win32:100');
});

test('queued icon identity must match the latest foreground for both host click paths', async () => {
  const stale = async () => 'win32:101';
  observeScreenshotWindow({ foregroundTitle: foreground!, windowId: 'win32:100', surface: 'host:0' });
  await assert.rejects(system.clickMouse(10, 10, 'left', 1, undefined, undefined, stale), /identity changed/);
  await assert.rejects(system.clickMouseSurface(0.1, 0.2, 'left', 'host:0', 1, undefined, stale), /identity changed/);
  await assert.rejects(system.clickMouseSurface(0.1, 0.2, 'left', 'android:offline-device', 1, undefined, stale), /Android/);
  assert.equal(writes, 0);
});

test('a caller-bound window is forwarded even when the optional desktop focus guard is off', async () => {
  await system.configure({ ...cfg, clickFocusGuard: false });
  const window = async () => 'win32:100';
  await system.clickMouse(10, 10, 'left', 1, undefined, undefined, window);
  await system.clickMouseSurface(0.1, 0.2, 'left', 'host:0', 1, undefined, window);
  assert.deepEqual(clickRequests.map(r => r.expectedWindowId), ['win32:100', 'win32:100']);
});

test('D-G56: atomic clicks bind the observed stable window identity inside params', async () => {
  installAdapter(true);
  observeScreenshotWindow({ foregroundTitle: foreground!, windowId: 'win32:100', surface: 'host:0' });
  const out = await createClickMouseTool({ ...cfg, verifyActions: true, actionSettleMs: 10 }).execute({
    x: 0.1, y: 0.2, target_description: 'open file',
  });
  assert.equal(writes, 1, out);
  assert.equal(atomicRequests[0]?.expectedWindowId, 'win32:100');
  const params = atomicRequests[0]?.params as Record<string, unknown>;
  assert.equal(params.expected_window_id, 'win32:100');
});

test('D-G56: old services without identity support reject an observed click before dispatch', async () => {
  installAdapter(false, false);
  observeScreenshotWindow({ foregroundTitle: foreground!, windowId: 'win32:100', surface: 'host:0' });
  await assert.rejects(system.clickMouse(10, 10), /expected_window_identity|capabilit|feature/i);
  assert.equal(writes, 0);
  assert.equal(clickRequests.length, 0);
});

test('D-G56: same-title windows with different stable ids cannot inherit click authorization', async () => {
  observeScreenshotWindow({ foregroundTitle: foreground!, windowId: 'win32:100', surface: 'host:0' });
  foregroundWindowId = 'win32:200';
  await assert.rejects(system.clickMouse(10, 10), /window identity|window_id/i);
  assert.equal(writes, 0);
});

test('D-G56: missing stable identity cannot silently downgrade an id-bound observation', async () => {
  observeScreenshotWindow({ foregroundTitle: foreground!, windowId: 'win32:100', surface: 'host:0' });
  system.getForegroundWindowIdentity = async () => ({ title: foreground! });
  await assert.rejects(system.clickMouse(10, 10), /window identity|window_id/i);
  assert.equal(writes, 0);
});

test('D-G56: titleless foreground with the observed stable id authorizes one click', async () => {
  observeScreenshotWindow({ foregroundTitle: null, windowId: 'win32:65794', surface: 'host:0' });
  system.getForegroundWindowIdentity = async () => ({ title: null, windowId: 'win32:65794' });
  await system.clickMouse(10, 10);
  assert.equal(writes, 1);
  assert.equal(clickRequests[0]?.expectedWindowId, 'win32:65794');
});

test('D-G56: titleless foreground with a different stable id cannot inherit click authorization', async () => {
  observeScreenshotWindow({ foregroundTitle: null, windowId: 'win32:65794', surface: 'host:0' });
  system.getForegroundWindowIdentity = async () => ({ title: null, windowId: 'win32:70000' });
  await assert.rejects(system.clickMouse(10, 10), /window identity|window_id/i);
  assert.equal(writes, 0);
});

test('D-G56: titleless foreground without stable identity still fails closed', async () => {
  observeScreenshotWindow({ foregroundTitle: null, surface: 'host:0' });
  system.getForegroundWindowIdentity = async () => ({ title: null });
  await assert.rejects(system.clickMouse(10, 10), /no observed click target/i);
  assert.equal(writes, 0);
});

test('D-G56: a host title cannot ride a titleless observation with the same stable id', async () => {
  observeScreenshotWindow({ foregroundTitle: null, windowId: 'win32:65794', surface: 'host:0' });
  system.getForegroundWindowIdentity = async () => ({ title: 'DeepSeek Harness', windowId: 'win32:65794' });
  await assert.rejects(system.clickMouse(10, 10), /agent host itself/i);
  assert.equal(writes, 0);
});

test('D-G56: titleless stable identity authorizes clicks but never blind typing', async () => {
  system.getForegroundWindowIdentity = async () => ({ title: null, windowId: 'win32:65794' });
  await assert.rejects(system.typeText('hello'), /foreground title unavailable/i);
  assert.equal(writes, 0);
});

test('D-G56: a fresh zoom capture binds subsequent clicks to its stable window id', async () => {
  contextManager.reset();
  system.captureScreenWithOverlay = async () => ({
    buffer: Buffer.from('same-title-other-window'), dhash: 'ffffffffffffffff', surface: 'host:0',
    frameId: 2, width: 1000, height: 1000, transport: 'base64', salience: null,
  }) as never;
  const out = JSON.parse(String(await createZoomInspectTool({
    ...cfg, compressWidth: 1000, gridDivisions: 4, jpegQuality: 75,
  }).execute({ x: 0.5, y: 0.5, auto_descend: false })));
  assert.equal(out.status, 'SUCCESS', JSON.stringify(out));
  foregroundWindowId = 'win32:200';
  await assert.rejects(system.clickMouse(10, 10), /window identity|window_id/i);
  assert.equal(writes, 0);
});

test('D-G56: dry-run never dispatches and need not probe host focus', async () => {
  await system.configure({ ...cfg, dryRun: true });
  foreground = 'DeepSeek Harness';
  await system.clickMouse(10, 10);
  assert.equal(writes, 0);
  assert.equal(probes, 0);
});

test('D-G56: explicit Android routing bypasses host-window focus without bypassing routing', async () => {
  foreground = 'DeepSeek Harness';
  await system.clickMouseSurface(0.1, 0.2, 'left', 'android:offline-device');
  assert.equal(writes, 1);
  assert.equal(probes, 0);
  assert.equal(Object.hasOwn(clickRequests[0]!, 'expectedWindowId'), false);
});

test('D-G56: explicit host display routing cannot bypass the foreground focus gate', async () => {
  foreground = 'DeepSeek Harness';
  await assert.rejects(
    system.clickMouseSurface(0.1, 0.2, 'left', 'host:0'),
    /focus|foreground|host/i,
  );
  assert.equal(writes, 0);
  assert.equal(probes, 1, 'host surface still dispatches into the foreground window');
});

test('D-G56: click_mouse tool cannot skip focus via explicit host display routing', async () => {
  foreground = 'DeepSeek Harness';
  const out = await createClickMouseTool(cfg).execute({
    x: 0.1, y: 0.2, surface: 'host:0', coordinate_space: 'surface', target_description: 'open file',
  });
  assert.doesNotMatch(out, /"status": "SUCCESS"/);
  assert.match(out, /focus-gate-blocked|foreground|host/i);
  assert.equal(writes, 0);
  assert.ok(probes > 0, 'the tool and system host dispatch paths must both honor focus');
});

test('D-G56: an Android screenshot observation cannot authorize a host click', async () => {
  observeScreenshotWindow({ foregroundTitle: 'DeepSeek Harness', surface: 'android:offline-device' });
  await assert.rejects(system.clickMouse(10, 10), /different surface/i);
  assert.equal(writes, 0);
  assert.equal(probes, 0, 'surface mismatch is rejected before probing the host');
});

test('D-G56: non-dangerous click_mouse cannot bypass the final focus gate', async () => {
  foreground = 'DeepSeek Harness';
  const out = await createClickMouseTool(cfg).execute({
    x: 0.1, y: 0.2, target_description: 'open file',
  });
  assert.doesNotMatch(out, /"status": "SUCCESS"/);
  assert.equal(writes, 0);
});

test('D-G56: dangerous click_mouse cannot bypass stable window identity at final dispatch', async (t: TestContext) => {
  observeScreenshotWindow({ foregroundTitle: foreground!, windowId: 'win32:100', surface: 'host:0' });
  foregroundWindowId = 'win32:200';
  const deliveries: ConfirmCodeDelivery[] = [];
  setConfirmCodeChannel(delivery => { deliveries.push({ ...delivery }); });
  const pa = approval.request('delete the selected record');
  assert.equal(approval.grantDetailed(pa.token, true, { confirmCode: deliveries[0]?.confirmCode }).ok, true);
  t.after(() => setConfirmCodeChannel(null));

  const out = await createClickMouseTool({
    ...cfg, enableApprovalGate: true, dangerPatterns: 'delete', allowUnverifiedDangerous: true,
  }).execute({ x: 0.1, y: 0.2, target_description: 'delete record', approval_token: pa.token });
  assert.doesNotMatch(out, /"status": "SUCCESS"/);
  assert.match(out, /window identity|window_id/i);
  assert.equal(writes, 0);
  assert.equal(approval.status(pa.token).present, true, 'a blocked dispatch must not consume approval');
});

test('D-G56: no screenshot observation or switched target fails closed without probing', async () => {
  _resetWindowFocusGuardForTest();
  await assert.rejects(system.clickMouse(10, 10), /no observed click target/i);
  assert.equal(writes, 0);
  assert.equal(probes, 0);
});

test('D-G56: screenshot observation takes precedence over a stale switched target', async () => {
  observeScreenshotWindow({ foregroundTitle: 'chrome|Example', sessionId: 's2', surface: 'host:0' });
  foreground = 'chrome|Example';
  await system.clickMouse(10, 10);
  assert.equal(writes, 1);
  assert.equal(probes, 1);
});

test('D-G56: unreadable screenshot observation invalidates switched-target fallback', async () => {
  observeScreenshotWindow({ foregroundTitle: null, sessionId: 's2' });
  await assert.rejects(system.clickMouse(10, 10), /no observed click target/i);
  assert.equal(writes, 0);
  assert.equal(probes, 0, 'authoritative missing evidence must not probe as if a target existed');
});

test('D-G56: a foreground probe exception blocks dispatch', async () => {
  system.getForegroundWindowIdentity = async () => { throw new Error('probe channel failed'); };
  await assert.rejects(system.clickMouse(10, 10), /foreground probe failed/i);
  assert.equal(writes, 0);
});

test('D-G56: explicitly disabling the guard preserves legacy dispatch behavior', async () => {
  await system.configure({ ...cfg, clickFocusGuard: false });
  _resetWindowFocusGuardForTest();
  foreground = 'DeepSeek Harness';
  await system.clickMouse(10, 10);
  assert.equal(writes, 1);
  assert.equal(probes, 0);
  assert.equal(Object.hasOwn(clickRequests[0]!, 'expectedWindowId'), false);
});

test('D-G56: focus stolen while a click waits in the IO queue is rechecked before dispatch', async () => {
  let release!: () => void;
  let entered!: () => void;
  const blocked = new Promise<void>(resolve => { release = resolve; });
  const reachedBackend = new Promise<void>(resolve => { entered = resolve; });
  backend._setAdapterForTests({
    getDisplays: async () => ({ ok: true, value: { displays: [{ name: 'primary', x: 0, y: 0, width: 1000, height: 1000, primary: true }] } }),
    getScreenSize: async () => ({ ok: true, value: { width: 1000, height: 1000 } }),
    health: async () => ({ ok: true, value: { ok: true, version: '0.10.0', screen: { width: 1000, height: 1000 }, execution_features: { expected_window_identity: true } } }),
    clickMouse: async () => {
      writes++;
      entered();
      await blocked;
      return { ok: true, value: undefined };
    },
  } as never);
  const first = system.clickMouse(10, 10);
  await reachedBackend;
  const second = system.clickMouse(20, 20);
  foreground = 'chrome|Example';
  release();
  await first;
  await assert.rejects(second, /does not match the observed click target/i);
  assert.equal(writes, 1, 'the queued second click must not reach the backend');
  assert.equal(probes, 2, 'each queued click gets its own final focus observation');
});

test('D-G56: atomic click_mouse runs the focus guard before its physical write', async () => {
  installAdapter(true);
  foreground = 'DeepSeek Harness';
  const out = await createClickMouseTool({ ...cfg, verifyActions: true, actionSettleMs: 10 }).execute({
    x: 0.1, y: 0.2, target_description: 'open file',
  });
  assert.doesNotMatch(out, /"status": "SUCCESS"/);
  assert.equal(writes, 0);
  assert.ok(probes > 0, 'atomic dispatch must pass through the same focus guard');
});

test('D-G56: unchanged screenshots still replace the click-focus observation', async () => {
  contextManager.reset();
  await contextManager.addScreenshot('data:image/png;base64,AA==', 'ffffffffffffffff');
  observeScreenshotWindow({ foregroundTitle: 'notepad|Untitled - Notepad', sessionId: 's1' });
  system.getActiveDisplay = async () => ({ name: 'Primary', x: 0, y: 0, width: 1000, height: 1000 }) as never;
  system.getMousePosition = async () => ({ x: 500, y: 500 }) as never;
  system.captureScreenWithOverlay = async () => ({
    unchanged: true, dhash: 'ffffffffffffffff', buffer: null,
    width: 1000, height: 1000, frameId: null, transport: 'base64', salience: null,
  }) as never;
  const tool = createTakeScreenshotTool(cfg);
  foreground = 'chrome|Example';
  const out = JSON.parse(String(await tool.execute({}, { agent: { session: { id: 's2' } } })));
  assert.equal(out.unchanged, true);
  await system.clickMouse(10, 10);
  assert.equal(writes, 1, '新截图观察到的前台窗口应成为点击目标');

  foreground = 'notepad|Untitled - Notepad';
  foregroundWindowId = 'win32:200';
  const sameTitle = JSON.parse(String(await tool.execute({}, { agent: { session: { id: 's2b' } } })));
  assert.equal(sameTitle.unchanged, true);
  foregroundWindowId = 'win32:100';
  await assert.rejects(system.clickMouse(10, 10), /window identity|window_id/i);
  assert.equal(writes, 1, '同名窗口的稳定标识变化必须撤销旧点击授权');

  foreground = null;
  const unreadable = JSON.parse(String(await tool.execute({}, { agent: { session: { id: 's3' } } })));
  assert.equal(unreadable.unchanged, true);
  await assert.rejects(system.clickMouse(10, 10), /no observed click target/i);
  assert.equal(writes, 1, '不可读的新鲜观察不得借用上一窗口的点击授权');
});

test('D-G56: production canary clicks cannot bypass the host focus guard', async () => {
  installAdapter(true);
  const ports = productionCanaryPorts(cfg);
  foreground = 'DeepSeek Harness';
  assert.equal(await ports.click!({ x: 0.5, y: 0.5 }), false);
  assert.equal(writes, 0);
  assert.equal(probes, 1, 'healthy host dispatch must reach the focus gate');
  foreground = 'notepad|Untitled - Notepad';
  assert.equal(await ports.click!({ x: 0.5, y: 0.5 }), true);
  assert.equal(writes, 1);
  assert.equal(probes, 2, 'allowed host dispatch must also verify focus');
});

test('D-G56: a fresh zoom capture replaces the click-focus observation', async () => {
  contextManager.reset();
  observeScreenshotWindow({ foregroundTitle: 'notepad|Untitled - Notepad', surface: 'host:0' });
  const order: string[] = [];
  system.getForegroundWindowIdentity = async () => { order.push('probe'); return foreground === null ? null : { title: foreground, windowId: foregroundWindowId }; };
  system.captureScreenWithOverlay = async () => {
    order.push('capture');
    return {
      buffer: Buffer.from('fresh-zoom'), dhash: 'ffffffffffffffff', surface: 'host:0',
      frameId: 2, width: 1000, height: 1000, transport: 'base64', salience: null,
    } as never;
  };
  foreground = 'chrome|Example';
  const out = JSON.parse(String(await createZoomInspectTool({
    ...cfg, compressWidth: 1000, gridDivisions: 4, jpegQuality: 75,
  }).execute({ x: 0.5, y: 0.5, auto_descend: false })));
  assert.equal(out.status, 'SUCCESS', JSON.stringify(out));
  assert.deepEqual(order, ['probe', 'capture'], '窗口身份必须在最终捕获前观察');
  await system.clickMouse(10, 10);
  assert.equal(writes, 1, '新鲜 zoom 画面观察到的前台窗口应成为点击目标');
});

test('D-G56: an unreadable zoom observation invalidates switched-target fallback', async () => {
  contextManager.reset();
  system.captureScreenWithOverlay = async () => ({
    buffer: Buffer.from('unreadable-zoom'), dhash: 'ffffffffffffffff', surface: 'host:0',
    frameId: 2, width: 1000, height: 1000, transport: 'base64', salience: null,
  }) as never;
  foreground = null;
  const out = JSON.parse(String(await createZoomInspectTool({
    ...cfg, compressWidth: 1000, gridDivisions: 4, jpegQuality: 75,
  }).execute({ x: 0.5, y: 0.5, auto_descend: false })));
  assert.equal(out.status, 'SUCCESS', JSON.stringify(out));
  foreground = 'notepad|Untitled - Notepad';
  await assert.rejects(system.clickMouse(10, 10), /no observed click target/i);
  assert.equal(writes, 0, '不可读的新鲜 zoom 观察不得借用旧切窗目标的点击授权');
});

test('D-G56: ordinary typing binds the preflight stable window identity through the adapter', async () => {
  await system.typeText('hello', true);
  assert.equal(writes, 1);
  assert.equal(typeRequests[0]?.expectedWindowId, 'win32:100');
});

test('D-G56: atomic typing binds the preflight stable window identity inside params', async () => {
  installAdapter(true);
  const out = await createTypeTextTool({ ...cfg, verifyActions: true, actionSettleMs: 10 }).execute({
    text: 'hello', clearFirst: true,
  });
  assert.match(out, /"status": "SUCCESS"/);
  assert.equal(writes, 1, out);
  assert.equal(atomicRequests[0]?.expectedWindowId, 'win32:100');
  assert.equal((atomicRequests[0]?.params as Record<string, unknown>).expected_window_id, 'win32:100');
});

test('D-G56: old services reject identity-bound typing before dispatch', async () => {
  installAdapter(false, false);
  await assert.rejects(system.typeText('hello'), /expected_window_identity|capabilit|feature/i);
  assert.equal(writes, 0);
  assert.equal(typeRequests.length, 0);
});

test('D-G56: host focus blocks ordinary typing without physical dispatch', async () => {
  foreground = 'DeepSeek Harness';
  await assert.rejects(system.typeText('hello'), /focus|foreground|host/i);
  assert.equal(writes, 0);
  assert.ok(probes > 0);
});

test('D-G56: host focus blocks atomic typing without physical dispatch', async () => {
  installAdapter(true);
  foreground = 'DeepSeek Harness';
  const out = await createTypeTextTool({ ...cfg, verifyActions: true, actionSettleMs: 10 }).execute({ text: 'hello' });
  assert.doesNotMatch(out, /"status": "SUCCESS"/);
  assert.equal(writes, 0);
  assert.ok(probes > 0);
});

test('D-G56: same-title replacement cannot inherit the typing preflight identity', async () => {
  foregroundWindowId = 'win32:200';
  await assert.rejects(system.typeText('hello', false, undefined, undefined, 'win32:100'), /window identity|window_id/i);
  assert.equal(writes, 0);
});

test('D-G56: missing identity cannot downgrade an identity-bound typing request', async () => {
  system.getForegroundWindowIdentity = async () => ({ title: foreground! });
  await assert.rejects(system.typeText('hello', false, undefined, undefined, 'win32:100'), /window identity|window_id/i);
  assert.equal(writes, 0);
});

test('D-G56: typing dry-run neither probes host focus nor dispatches', async () => {
  await system.configure({ ...cfg, dryRun: true });
  foreground = 'DeepSeek Harness';
  await system.typeText('hello');
  assert.equal(writes, 0);
  assert.equal(probes, 0);
});

test('D-G56: Android typing bypasses host identity without bypassing routing', async () => {
  foreground = 'DeepSeek Harness';
  await system.typeText('hello', false, 'android:offline-device');
  assert.equal(writes, 1);
  assert.equal(probes, 0);
  assert.equal(Object.hasOwn(typeRequests[0]!, 'expectedWindowId'), false);
});

test('D-G56: explicit host typing still passes the host focus gate', async () => {
  foreground = 'DeepSeek Harness';
  await assert.rejects(system.typeText('hello', false, 'host:0'), /focus|foreground|host/i);
  assert.equal(writes, 0);
  assert.ok(probes > 0);
});

test('D-G56: focus stolen while typing waits in the IO queue is rechecked before dispatch', async () => {
  let release!: () => void;
  let entered!: () => void;
  const blocked = new Promise<void>(resolve => { release = resolve; });
  const reachedBackend = new Promise<void>(resolve => { entered = resolve; });
  backend._setAdapterForTests({
    getDisplays: async () => ({ ok: true, value: { displays: [{ name: 'primary', x: 0, y: 0, width: 1000, height: 1000, primary: true }] } }),
    getScreenSize: async () => ({ ok: true, value: { width: 1000, height: 1000 } }),
    health: async () => ({ ok: true, value: { ok: true, version: '0.10.0', screen: { width: 1000, height: 1000 }, execution_features: { expected_window_identity: true } } }),
    typeText: async () => {
      writes++;
      entered();
      await blocked;
      return { ok: true, value: { typed_chars: 1 } };
    },
  } as never);
  const first = system.typeText('a');
  await reachedBackend;
  const second = system.typeText('b');
  foreground = 'DeepSeek Harness';
  release();
  await first;
  await assert.rejects(second, /focus|foreground|host/i);
  assert.equal(writes, 1);
  assert.equal(probes, 2);
});

test('D-G56: a failed zoom capture preserves the prior valid focus observation', async () => {
  contextManager.reset();
  observeScreenshotWindow({ foregroundTitle: 'notepad|Untitled - Notepad', surface: 'host:0' });
  system.captureScreenWithOverlay = async () => ({
    buffer: null, dhash: 'ffffffffffffffff', surface: 'host:0',
    frameId: 2, width: 1000, height: 1000, transport: 'base64', salience: null,
  }) as never;
  foreground = 'chrome|Example';
  const out = JSON.parse(String(await createZoomInspectTool({
    ...cfg, compressWidth: 1000, gridDivisions: 4, jpegQuality: 75,
  }).execute({ x: 0.5, y: 0.5, auto_descend: false })));
  assert.equal(out.status, 'FAILED');
  foreground = 'notepad|Untitled - Notepad';
  await system.clickMouse(10, 10);
  assert.equal(writes, 1, '失败捕获不得污染上一份有效焦点证据');
});

// #505：以下测试直接驱动生产 actWithEvidence 与真实 guardClickFocus，
// backend.atomicAction 由现有集成 fake 录制；不重写身份选择/序列化逻辑。
const ATOMIC_VERIFY_OPTIONS = {
  adaptive: false, settleMs: 10, threshold: 0.97, regionRadius: 0, tool: 'hotkey',
};

async function observedHostDispatchGuard(surface?: string): Promise<string | undefined> {
  // Android 没有可继承的宿主窗口身份，也不得读取宿主前台证据。
  if (surface?.startsWith('android:')) return undefined;
  const outcome = await guardClickFocus(['dsh', 'deepseek harness'], {
    probeIdentity: () => system.getForegroundWindowIdentity(),
  });
  if (outcome.blocked) throw new Error(`[focus-gate-blocked] ${outcome.reason}`);
  return outcome.windowId;
}

test('#505 ordinary atomic hotkey without an effective-key snapshot still runs the focus guard and carries windowId', async t => {
  installAdapter(true);
  t.mock.method(system, 'effectiveHotkeyKeys', async () => undefined as never);
  const guardCalls: Array<readonly string[]> = [];
  const result = await actWithEvidence(
    'press_hotkey', { keys: ['ctrl', 's'] }, null, ATOMIC_VERIFY_OPTIONS,
    null, null, undefined,
    async keys => {
      guardCalls.push(keys);
      return observedHostDispatchGuard();
    },
  );
  assert.notEqual(result, null);
  assert.deepEqual(guardCalls, [[]], '无快照也必须在物理写入前调用焦点守卫');
  assert.ok(probes > 0);
  assert.equal(writes, 1);
  assert.equal(atomicRequests[0]?.expectedWindowId, 'win32:100');
  assert.deepEqual(atomicRequests[0]?.params, { keys: ['ctrl', 's'], expected_window_id: 'win32:100' });
});

test('#505 ordinary atomic hotkey without an effective-key snapshot fails closed on host focus theft', async t => {
  installAdapter(true);
  foreground = 'DeepSeek Harness';
  t.mock.method(system, 'effectiveHotkeyKeys', async () => undefined as never);
  await assert.rejects(actWithEvidence(
    'press_hotkey', { keys: ['ctrl', 's'] }, null, ATOMIC_VERIFY_OPTIONS,
    null, null, undefined,
    async () => observedHostDispatchGuard(),
  ), /focus-gate-blocked|host/i);
  assert.equal(writes, 0);
  assert.equal(atomicRequests.length, 0);
  assert.ok(probes > 0);
});

test('#505 explicit host-surface atomic hotkey binds the observed stable window identity', async t => {
  installAdapter(true);
  t.mock.method(system, 'effectiveHotkeyKeys', async () => undefined as never);
  const params = { keys: ['ctrl', 's'], surface: 'host:1' };
  const result = await actWithEvidence(
    'press_hotkey', params, null, ATOMIC_VERIFY_OPTIONS,
    null, null, undefined,
    async () => observedHostDispatchGuard(params.surface),
  );
  assert.notEqual(result, null);
  assert.equal(writes, 1);
  assert.equal(atomicRequests[0]?.expectedWindowId, 'win32:100');
  assert.deepEqual(atomicRequests[0]?.params, { ...params, expected_window_id: 'win32:100' });
});

test('#505 Android atomic hotkey neither probes nor inherits the host window identity', async t => {
  installAdapter(true);
  t.mock.method(system, 'effectiveHotkeyKeys', async () => undefined as never);
  const params = { keys: ['enter'], surface: 'android:emulator-5554' };
  const result = await actWithEvidence(
    'press_hotkey', params, null, ATOMIC_VERIFY_OPTIONS,
    null, null, undefined,
    async () => observedHostDispatchGuard(params.surface),
  );
  assert.notEqual(result, null);
  assert.equal(writes, 1);
  assert.equal(probes, 0);
  assert.equal(Object.hasOwn(atomicRequests[0]!, 'expectedWindowId'), false);
  assert.deepEqual(atomicRequests[0]?.params, params);
});

test('#505 Android atomic request carrying a host window identity is rejected before backend dispatch', async t => {
  installAdapter(true);
  t.mock.method(system, 'effectiveHotkeyKeys', async () => undefined as never);
  await assert.rejects(actWithEvidence(
    'press_hotkey', { keys: ['enter'], surface: 'android:emulator-5554', expected_window_id: 'win32:100' },
    null, ATOMIC_VERIFY_OPTIONS, null, null, undefined,
    async () => observedHostDispatchGuard('android:emulator-5554'),
  ), /window identity|window_id|android|host/i);
  assert.equal(writes, 0);
  assert.equal(atomicRequests.length, 0);
});

for (const verb of ['drag_mouse', 'press_hotkey'] as const) {
  test(`#505 actWithEvidence accepts focus-guard window identity for atomic ${verb}`, async () => {
    installAdapter(true);
    const params = verb === 'drag_mouse'
      ? { start: { x: 0.2, y: 0.3 }, end: { x: 0.8, y: 0.9 } }
      : { keys: ['ctrl', 's'] };
    const result = await actWithEvidence(
      verb, params, null, ATOMIC_VERIFY_OPTIONS, null, null, undefined,
      async () => 'win32:100',
    );
    assert.notEqual(result, null);
    assert.equal(writes, 1);
    assert.equal(atomicRequests[0]?.verb, verb);
    assert.equal(atomicRequests[0]?.expectedWindowId, 'win32:100');
    assert.deepEqual(atomicRequests[0]?.params, { ...params, expected_window_id: 'win32:100' });
  });
}

test('#505 ordinary system hotkey preserves the dispatch-guard window identity', async () => {
  await system.pressHotkey(['ctrl', 's'], undefined, async () => 'win32:100' as unknown as void);
  assert.equal(writes, 1);
  assert.equal(hotkeyRequests[0]?.expectedWindowId, 'win32:100');
});

test('#505 ordinary system drag preserves the dispatch-guard window identity', async () => {
  await system.dragMouse(
    { x: 100, y: 100 }, { x: 200, y: 200 }, undefined, undefined,
    async () => 'win32:100',
  );
  assert.equal(writes, 1);
  assert.equal(dragRequests[0]?.expectedWindowId, 'win32:100');
});

test('#505 ordinary hotkey tool binds the observed stable window identity', async () => {
  const out = await createPressHotkeyTool({ ...cfg, verifyActions: false }).execute({ keys: ['ctrl', 's'] });
  assert.match(out, /"status": "SUCCESS"/);
  assert.equal(writes, 1, out);
  assert.equal(hotkeyRequests[0]?.expectedWindowId, 'win32:100');
});

test('#505 ordinary drag tool binds the observed stable window identity', async () => {
  const out = await createDragMouseTool({ ...cfg, verifyActions: false }).execute({
    startX: 0.1, startY: 0.2, endX: 0.8, endY: 0.9,
  });
  assert.match(out, /"status": "SUCCESS"/);
  assert.equal(writes, 1, out);
  assert.equal(dragRequests[0]?.expectedWindowId, 'win32:100');
});

test('#505 ordinary hotkey tool fails closed on host focus theft', async () => {
  foreground = 'DeepSeek Harness';
  const out = await createPressHotkeyTool({ ...cfg, verifyActions: false }).execute({ keys: ['ctrl', 's'] });
  assert.doesNotMatch(out, /"status": "SUCCESS"/);
  assert.equal(writes, 0);
  assert.ok(probes > 0);
});

test('#505 ordinary drag tool fails closed on host focus theft', async () => {
  foreground = 'DeepSeek Harness';
  const out = await createDragMouseTool({ ...cfg, verifyActions: false }).execute({
    startX: 0.1, startY: 0.2, endX: 0.8, endY: 0.9,
  });
  assert.doesNotMatch(out, /"status": "SUCCESS"/);
  assert.equal(writes, 0);
  assert.ok(probes > 0);
});
