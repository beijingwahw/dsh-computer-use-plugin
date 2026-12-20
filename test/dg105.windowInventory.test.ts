import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';

import { system } from '../src/system.ts';
import * as backend from '../src/physicalBackend.ts';
import { listWindowsTool } from '../src/tools/listWindows.ts';
import { switchWindowTool } from '../src/tools/switchWindow.ts';
import { buildAllTools } from '../src/tools/index.ts';
import { PLUGIN_TOOL_ALLOWLIST } from '../src/guards/hostToolPolicy.ts';
import { PhysicalActionRouterImpl } from '../src/physicalExecution/router.ts';
import { PhysicalExecutionAdapterImpl } from '../src/physicalExecution/adapter.ts';
import { validateActionChainInput } from '../src/sandbox/actionSchema.ts';
import { clearTargetWindow, peekTargetWindow, recordTargetWindow, guardTypingFocus } from '../src/windowFocusGuard.ts';
import { replayOneTraced } from '../src/tools/replayActions.ts';

type Execute = (args: Record<string, unknown>) => Promise<string>;
const execute = (tool: unknown): Execute => (tool as { execute: Execute }).execute;

afterEach(() => backend._setAdapterForTests(null));

test('D-G59-A: list_windows is mounted as a read-only plugin tool', () => {
  assert.equal(listWindowsTool.name, 'list_windows');
  assert.ok(buildAllTools({} as never).some(tool => tool.name === 'list_windows'));
  assert.ok(PLUGIN_TOOL_ALLOWLIST.has('list_windows'));
});

test('D-G59-B: list_windows returns stable ids, duplicate titles and process paths without activation', async t => {
  const windows = [
    { window_id: 'win32:101', title: 'Projects', process_id: 111, process_name: 'explorer.exe', process_path: 'C:\\Windows\\explorer.exe' },
    { window_id: 'win32:202', title: 'Projects', process_id: 111, process_name: 'explorer.exe', process_path: 'C:\\Windows\\explorer.exe' },
    { window_id: 'win32:303', title: null, process_id: 222, process_name: 'notepad.exe', process_path: 'C:\\Windows\\System32\\notepad.exe' },
  ];
  t.mock.method(system, 'listWindows', async () => ({
    method: 'native',
    windows: windows.map(row => ({ ...row, process_started: '133456789012345679', parent_process_id: 42 })),
  }));
  const out = JSON.parse(await execute(listWindowsTool)({}));
  assert.equal(out.status, 'SUCCESS');
  assert.deepEqual(out.state_anchor.windows, windows);
  assert.equal(out.state_anchor.count, 3);
  assert.match(out.next_step, /switch_window/);
});

test('D-G59-C: list_windows reports old-service or native absence as structured failure', async t => {
  t.mock.method(system, 'listWindows', async () => { throw new Error('window inventory unavailable'); });
  const out = JSON.parse(await execute(listWindowsTool)({}));
  assert.equal(out.status, 'FAILED');
  assert.match(out.state_anchor.error, /window inventory unavailable/);
});

test('D-G59-D: switch_window accepts an exact window id and proves handoff by native identity', async t => {
  const calls: string[] = [];
  t.mock.method(system, 'switchWindowById', async (windowId: string) => {
    calls.push(windowId);
    return { method: 'native', matched: 'Projects', windowId };
  });
  t.mock.method(system, 'getForegroundWindowIdentity', async () => ({ title: 'Projects', windowId: 'win32:202' }));
  const out = JSON.parse(await execute(switchWindowTool)({ windowId: 'win32:202' }));
  assert.equal(out.status, 'SUCCESS');
  assert.deepEqual(calls, ['win32:202']);
  assert.deepEqual(out.state_anchor.focus_handoff, {
    verified: true,
    foreground_title: 'Projects',
    foreground_window_id: 'win32:202',
    evidence: 'native-window-id',
  });
});

test('D-G59-E: exact id handoff conflict fails closed instead of trusting the switch receipt', async t => {
  t.mock.method(system, 'switchWindowById', async () => ({ method: 'native', matched: 'Projects', windowId: 'win32:202' }));
  t.mock.method(system, 'getForegroundWindowIdentity', async () => ({ title: 'Projects', windowId: 'win32:303' }));
  const out = JSON.parse(await execute(switchWindowTool)({ windowId: 'win32:202' }));
  assert.equal(out.status, 'FAILED');
  assert.match(out.action, /does NOT match/);
  assert.match(out.state_anchor.error, /win32:303/);
  assert.equal(out.state_anchor.focus_handoff.verified, false);
});

test('D-G59-F: switch_window rejects missing or conflicting targets before dispatch', async t => {
  let dispatches = 0;
  t.mock.method(system, 'switchWindowByTitle', async () => { dispatches++; return { method: 'native', matched: 'Target' }; });
  t.mock.method(system, 'switchWindowById', async () => { dispatches++; return { method: 'native', matched: 'Target' }; });
  for (const args of [{}, { titleKeyword: 'Target', windowId: 'win32:101' }, { titleKeyword: '   ' }, { windowId: ' ' }]) {
    const out = JSON.parse(await execute(switchWindowTool)(args));
    assert.equal(out.status, 'FAILED', JSON.stringify(args));
  }
  assert.equal(dispatches, 0);
});

test('D-G59-G: system and backend preserve window inventory and exact-id receipts', async t => {
  const saved = process.env.DSH_FORCE_LEGACY_SYSTEM;
  delete process.env.DSH_FORCE_LEGACY_SYSTEM;
  clearTargetWindow();
  const inventory = { method: 'native' as const, windows: [{ window_id: 'win32:101', title: 'Projects' }] };
  let delegated = 0;
  system.setWindowDelegate(async () => { delegated++; return { matched: 'wrong' }; });
  backend._setAdapterForTests({
    getWindows: async () => ({ ok: true, value: inventory }),
    switchWindowById: async ({ windowId }: { windowId: string }) => ({
      ok: true, value: { method: 'native', matched: 'Projects', keyword: windowId, window_id: windowId },
    }),
  } as never);
  try {
    assert.deepEqual(await system.listWindows(), inventory);
    assert.deepEqual(await system.switchWindowById('win32:101'), {
      method: 'native', matched: 'Projects', windowId: 'win32:101',
    });
    assert.equal(delegated, 0, 'exact identity must never fall back to a title delegate');
    assert.equal(peekTargetWindow()?.windowId, 'win32:101');
  } finally {
    clearTargetWindow();
    system.setWindowDelegate(null);
    backend._setAdapterForTests(null);
    if (saved === undefined) delete process.env.DSH_FORCE_LEGACY_SYSTEM;
    else process.env.DSH_FORCE_LEGACY_SYSTEM = saved;
  }
});

test('D-G59-H: adapter uses dedicated read-only inventory and exact-id endpoints', async () => {
  const adapter = new PhysicalExecutionAdapterImpl();
  const calls: Array<{ path: string; body: unknown; signal?: AbortSignal }> = [];
  (adapter as any).callGet = async (path: string) => {
    calls.push({ path, body: undefined });
    return { ok: true, value: { method: 'native', windows: [] } };
  };
  (adapter as any).call = async (path: string, body: unknown, signal?: AbortSignal) => {
    calls.push({ path, body, signal });
    return { ok: true, value: { method: 'native', matched: 'Projects', keyword: 'win32:101', window_id: 'win32:101' } };
  };
  const signal = new AbortController().signal;
  assert.equal((await adapter.getWindows()).ok, true);
  assert.equal((await adapter.switchWindowById({ windowId: 'win32:101', signal })).ok, true);
  assert.deepEqual(calls, [
    { path: '/windows', body: undefined },
    { path: '/switch_window_by_id', body: { window_id: 'win32:101' }, signal },
  ]);
});

test('D-G59-I: router exact-id target never degrades to Alt+Tab or title matching', async t => {
  let exactCalls = 0;
  let titleCalls = 0;
  let hotkeyCalls = 0;
  const adapter = {
    switchWindowById: async () => { exactCalls++; return { ok: true as const, value: {
      method: 'native' as const, matched: 'Projects', keyword: 'win32:101', window_id: 'win32:101',
    } }; },
    switchWindow: async () => { titleCalls++; return { ok: true as const, value: {
      method: 'native' as const, matched: 'Projects', keyword: 'Projects',
    } }; },
    pressHotkey: async () => { hotkeyCalls++; return { ok: true as const, value: {} as never }; },
  } as never;
  const signal = new AbortController().signal;
  const result = await new PhysicalActionRouterImpl(adapter)
    .dispatch({ kind: 'switch_window', args: { windowId: 'win32:101' } }, 1, signal);
  assert.equal(result.failure, undefined);
  assert.deepEqual({ exactCalls, titleCalls, hotkeyCalls }, { exactCalls: 1, titleCalls: 0, hotkeyCalls: 0 });
});

test('D-G59-M: router accepts canonical x11/macos exact ids without title or hotkey fallback', async () => {
  for (const windowId of ['x11:101', 'macos:101']) {
    let exactCalls = 0;
    let titleCalls = 0;
    let hotkeyCalls = 0;
    const adapter = {
      switchWindowById: async ({ windowId: received }: { windowId: string }) => {
        exactCalls++;
        assert.equal(received, windowId);
        return { ok: true as const, value: {
          method: 'native' as const, matched: 'Projects', keyword: received, window_id: received,
        } };
      },
      switchWindow: async () => { titleCalls++; return { ok: true as const, value: {
        method: 'native' as const, matched: 'Projects', keyword: 'Projects',
      } }; },
      pressHotkey: async () => { hotkeyCalls++; return { ok: true as const, value: {} as never }; },
    } as never;
    const result = await new PhysicalActionRouterImpl(adapter)
      .dispatch({ kind: 'switch_window', args: { windowId } }, 1);
    assert.equal(result.failure, undefined);
    assert.deepEqual({ exactCalls, titleCalls, hotkeyCalls }, { exactCalls: 1, titleCalls: 0, hotkeyCalls: 0 });
  }
});

test('D-G59-J: sandbox schema accepts exactly one window target and rejects conflicts', () => {
  assert.equal(validateActionChainInput([
    { kind: 'switch_window', args: { windowId: 'win32:101' } },
  ]).ok, true);
  assert.equal(validateActionChainInput([
    { kind: 'switch_window', args: { windowId: 'x11:101' } },
  ]).ok, true);
  assert.equal(validateActionChainInput([
    { kind: 'switch_window', args: { windowId: 'macos:101' } },
  ]).ok, true);
  for (const args of [
    { windowId: 'win32:101', titleKeyword: 'Projects' },
    { windowId: 'win32:0' },
    { windowId: 'win32:4294967296' },
    { windowId: 'x11:0' },
    { windowId: 'x11:4294967296' },
    { windowId: 'macos:0' },
    { windowId: 'macos:4294967296' },
    { windowId: ' ' },
  ]) {
    assert.equal(validateActionChainInput([{ kind: 'switch_window', args }]).ok, false, JSON.stringify(args));
  }
});

test('D-G59-K: replay preserves exact window identity instead of replaying it as a title', async t => {
  const calls: string[] = [];
  t.mock.method(system, 'switchWindowById', async (windowId: string) => {
    calls.push(windowId);
    return { method: 'native', matched: 'Projects', windowId };
  });
  t.mock.method(system, 'getForegroundWindowIdentity', async () => ({ title: 'Projects', windowId: 'win32:101' }));
  const out = await replayOneTraced({ tool: 'switch_window', args: { windowId: 'win32:101' } });
  assert.match(out.line, /^window switched \(foreground verified by native-window-id/);
  assert.deepEqual(calls, ['win32:101']);
});

test('D-G59-L: typing refocus uses the recorded exact id when the host grabs focus', async () => {
  clearTargetWindow();
  recordTargetWindow({ keyword: 'win32:101', matchedTitle: 'Projects', windowId: 'win32:101' });
  const refocusCalls: Array<[string, string | undefined]> = [];
  let probes = 0;
  try {
    const outcome = await guardTypingFocus(['Step Code'], {
      probeIdentity: async () => ++probes === 1
        ? { title: 'Step Code', windowId: 'win32:999' }
        : { title: 'Projects', windowId: 'win32:101' },
      refocus: async (keyword, windowId) => {
        refocusCalls.push([keyword, windowId]);
        return { matched: 'Projects', windowId: 'win32:101' };
      },
    });
    assert.equal(outcome.blocked, false);
    assert.equal(outcome.status, 'refocused');
    assert.deepEqual(refocusCalls, [['win32:101', 'win32:101']]);
  } finally {
    clearTargetWindow();
  }
});
