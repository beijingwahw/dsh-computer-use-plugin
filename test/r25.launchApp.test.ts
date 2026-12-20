// Offline launch acceptance. All physical, inventory and restore channels are injected.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import {
  WindowsAdapter,
  resolveLaunchableApp,
  guiLaunchSpawnOptions,
  shaper,
  type AdapterDeps,
  type GuiAppSpawnChannel,
  type ShaperActionKind,
  type UndoRecipe,
} from '../src/environmentShaper.ts';
import type { WindowInfo } from '../src/physicalExecution/contracts.ts';
import { createShapeEnvironmentTool } from '../src/tools/shapeEnvironment.ts';

const launch = { kind: 'launch_app', app: 'notepad' } as const;
const saved = { ...shaper };
afterEach(() => { Object.assign(shaper, saved); });

function fixture(opts: {
  child?: (emitter: EventEmitter) => void;
  pid?: number;
  rows?: (index: number, current: WindowInfo) => WindowInfo[];
  close?: (script: string) => string;
  powershell?: boolean;
} = {}) {
  const calls: Parameters<GuiAppSpawnChannel>[] = [];
  const scripts: string[] = [];
  let unrefs = 0;
  let reads = 0;
  const current: WindowInfo = {
    window_id: 'win32:123', title: '无标题 – 记事本', process_id: 4242, process_name: 'Notepad.exe',
    parent_process_id: process.pid, rect: { x: 0, y: 0, width: 800, height: 600 },
  };
  const deps: AdapterDeps = {
    probe: () => opts.powershell !== false,
    launchGuiApp: (...args) => {
      calls.push(args);
      current.process_started = String(BigInt(Date.now() + 11_644_473_600_000) * 10_000n);
      const child = Object.assign(new EventEmitter(), {
        pid: 'pid' in opts ? opts.pid : 4242, unref: () => { unrefs++; },
      });
      queueMicrotask(() => opts.child?.(child));
      return child;
    },
    launchWindows: async () => {
      const n = reads++;
      const windows = opts.rows ? opts.rows(n, current) : n === 0 ? [] : [current];
      return { method: 'native', windows };
    },
    exec: async (cmd, args) => {
      assert.equal(cmd, 'powershell');
      assert.equal(args.at(-2), '-EncodedCommand');
      const script = Buffer.from(args.at(-1)!, 'base64').toString('utf16le');
      scripts.push(script);
      return { stdout: opts.close ? opts.close(script) : 'CLOSED\r\n' };
    },
  };
  return {
    adapter: new WindowsAdapter(deps), deps, current, calls, scripts,
    get reads() { return reads; }, get unrefs() { return unrefs; },
  };
}

test('R2-5 guiLaunchSpawnOptions: 四不变量 —— detached 逃逸 job / 零管道 / 零 shell / GUI 可见', () => {
  const o = guiLaunchSpawnOptions();
  assert.equal(o.detached, true, 'detached=true：逃出 libuv kill-on-close 作业（探针 M3 语义）');
  assert.equal(o.stdio, 'ignore', 'stdio=ignore：不持任何管道句柄');
  assert.equal(o.shell, false, 'shell=false：命令行零 shell 解析点（注入面传输层不存在）');
  assert.equal(o.windowsHide, false, 'windowsHide=false：启动的是给视觉管线看的窗口');
  assert.equal(Object.isFrozen(o), true, '冻结对象：调用方不可篡改语义');
});

test('R2-5 guiLaunchSpawnOptions: 纯函数 —— 重复调用同值（零外部状态）', () => {
  assert.deepEqual(guiLaunchSpawnOptions(), guiLaunchSpawnOptions());
});

test('R2-5 resolveLaunchableApp: 白名单命中（大小写/后缀/空白容差）', () => {
  assert.deepEqual(resolveLaunchableApp('notepad'), { canonical: 'notepad', exe: 'notepad.exe' });
  assert.deepEqual(resolveLaunchableApp('  NOTEPAD '), { canonical: 'notepad', exe: 'notepad.exe' });
  assert.deepEqual(resolveLaunchableApp('Notepad.exe'), { canonical: 'notepad', exe: 'notepad.exe' });
  assert.deepEqual(resolveLaunchableApp('paint'), { canonical: 'paint', exe: 'mspaint.exe' });
  assert.deepEqual(resolveLaunchableApp('calc'), { canonical: 'calc', exe: 'calc.exe' });
});

test('R2-5 resolveLaunchableApp: 闭集外结构性拒绝（任意命令/路径/参数注入面不存在）', () => {
  assert.equal(resolveLaunchableApp('cmd'), null, 'cmd 不是 GUI 白名单成员');
  assert.equal(resolveLaunchableApp('notepad calc'), null, '参数拼接拒绝');
  assert.equal(resolveLaunchableApp('notepad&calc'), null, 'shell 元字符拒绝');
  assert.equal(resolveLaunchableApp('C:\\Windows\\System32\\notepad.exe'), null, '路径形态拒绝（只认键名）');
  assert.equal(resolveLaunchableApp(''), null);
  assert.equal(resolveLaunchableApp(undefined), null);
  assert.equal(resolveLaunchableApp(42), null);
  assert.equal(resolveLaunchableApp(null), null);
  assert.equal(resolveLaunchableApp('constructor'), null);
  assert.equal(resolveLaunchableApp('__proto__'), null);
});

test('launch: raw no-shell spawn, two native receipts, no PowerShell polls', async () => {
  const f = fixture();
  const recipe = await f.adapter.apply(launch);
  assert.deepEqual(recipe.before, {
    pid: 4242, hwnd: 123, ownerPid: 4242, processStarted: f.current.process_started, windowTitle: f.current.title,
  });
  assert.equal(recipe.titleHint, 'notepad');
  assert.deepEqual(f.calls, [['notepad.exe', [], guiLaunchSpawnOptions()]]);
  assert.equal(f.unrefs, 1);
  assert.equal(f.reads, 3);
  assert.equal(f.scripts.length, 0);
});

test('launch: whitelisting and valid native baseline are required before any effect', async () => {
  const f = fixture({ rows: (_, row) => [row, row] });
  await assert.rejects(f.adapter.apply({ ...launch, app: 'constructor' }), /whitelist/);
  assert.equal(f.reads, 0);
  await assert.rejects(f.adapter.apply(launch), /duplicate native window/);
  assert.equal(f.calls.length, 0);
  const bad = fixture({ rows: () => { throw new Error('native inventory offline'); } });
  await assert.rejects(bad.adapter.apply(launch), /native inventory offline/);
  assert.equal(bad.calls.length, 0);
});

test('launch: partial injections cannot silently use a real spawn or desktop', async () => {
  const f = fixture();
  await assert.rejects(new WindowsAdapter({ exec: f.deps.exec, launchGuiApp: f.deps.launchGuiApp }).apply(launch),
    /requires spawn and native window inventory/);
  await assert.rejects(new WindowsAdapter({ launchWindows: f.deps.launchWindows }).apply(launch),
    /requires spawn and native window inventory/);
  assert.deepEqual([f.reads, f.calls.length, f.scripts.length], [0, 0, 0]);
  assert.equal((await fixture({ powershell: false }).adapter.capabilities()).has('launch_app'), false);
});

test('launch: a pid, an error, or a launcher exit never establishes a window', async () => {
  await assert.rejects(fixture({ pid: undefined }).adapter.apply(launch), /no pid/);
  await assert.rejects(fixture({ child: c => c.emit('error', new Error('ENOENT')) }).adapter.apply(launch), /ENOENT/);
  await assert.rejects(fixture({ child: c => c.emit('exit', 2, null) }).adapter.apply(launch), /code=2/);
  await assert.rejects(fixture({ child: c => c.emit('exit', null, 'SIGTERM') }).adapter.apply(launch), /SIGTERM/);
  const exited = fixture({
    child: c => c.emit('exit', 0, null),
    rows: (i, row) => {
      if (i > 2) throw new Error('no successor');
      return i ? [row] : [];
    },
  });
  await assert.rejects(exited.adapter.apply(launch), /no successor/);
});

test('launch: repeated app-name splash receipts cannot become the undo title', async () => {
  const f = fixture({ rows: (i, row) => i === 0 ? [] :
    [{ ...row, title: i < 3 ? '记事本' : i < 5 ? 'Notepad' : '无标题 - Notepad' }] });
  const recipe = await f.adapter.apply(launch);
  assert.equal(recipe.before?.windowTitle, '无标题 - Notepad');
  assert.equal(f.reads, 7);
  assert.equal(f.calls.length, 1);
});

test('restore: an encoded command containing the title stays out of errors', async () => {
  const f = fixture({ close: () => { throw new Error('powershell -EncodedCommand ABC\nlaunch_app: title changed'); } });
  const result = await f.adapter.undoBatch([await f.adapter.apply(launch)]);
  assert.deepEqual(result, [{ ok: false, reason: 'launch_app: title changed' }]);
});

test('launch: changing title, replacement and intervening absence reset confirmation', async () => {
  const f = fixture({ rows: (i, row) => {
    if (i === 0 || i === 4) return [];
    if (i === 1) return [{ ...row, title: 'Loading' }];
    if (i === 2) return [{ ...row, window_id: 'win32:124' }];
    return [row];
  } });
  const recipe = await f.adapter.apply(launch);
  assert.equal(recipe.before!.hwnd, 123);
  assert.equal(f.reads, 7);
});

test('launch: unrelated titles, existing owners, old creation time and incomplete evidence never count', async () => {
  const f = fixture({ rows: (i, row) => {
    if (!i) return [{ ...row, process_id: 777 }];
    if (i > 2) throw new Error('end of native receipts');
    return [
      row, // old HWND
      { ...row, window_id: 'win32:2', process_id: 777, parent_process_id: 4242 }, // existing owner
      { ...row, window_id: 'win32:3', process_id: 999 }, // unrelated with same name and title
      { ...row, window_id: 'win32:4', process_started: undefined },
      { ...row, window_id: 'win32:5', process_started: '116444736000000000' },
      { ...row, window_id: 'win32:6', process_name: 'ApplicationFrameHost.exe' },
      { ...row, window_id: 'win32:7', title: null },
      { ...row, window_id: 'win32:8', rect: undefined },
    ];
  } });
  await assert.rejects(f.adapter.apply(launch), /end of native receipts/);
  assert.equal(f.calls.length, 1);
  assert.equal(f.scripts.length, 0);
});

test('launch: refuse an ambiguous new owner rather than arbitrarily choosing the first HWND', async () => {
  const f = fixture({ rows: (i, row) => i ? [row, { ...row, window_id: 'win32:124' }] : [] });
  await assert.rejects(f.adapter.apply(launch), /ambiguous windows/);
  assert.equal(f.calls.length, 1);
});

test('launch: packaged app handoff follows an evidenced child, independent of title locale', async () => {
  const f = fixture({
    child: c => c.emit('exit', 0, null),
    rows: (i, row) => i ? [
      { ...row, process_id: 321, parent_process_id: 4242, process_name: 'CalculatorApp.exe', title: '電卓' },
      { ...row, window_id: 'win32:55', process_id: 19, process_name: 'CalculatorApp.exe', title: 'Calculator' },
    ] : [],
  });
  const recipe = await f.adapter.apply({ ...launch, app: 'calc' });
  assert.deepEqual(recipe.before, {
    pid: 4242, hwnd: 123, ownerPid: 321, processStarted: f.current.process_started, windowTitle: '電卓',
  });
  await f.adapter.undo(recipe);
  assert.match(f.scripts[0]!, /Get-Process -Id 321 /);
});

test('restore: old PID-only records and invalid persisted identities never trigger writes', async () => {
  const f = fixture();
  const recipe = await f.adapter.apply(launch);
  const broken: UndoRecipe[] = [
    { kind: 'launch_app', before: { pid: 4242 } },
    { ...recipe, before: { ...recipe.before, processStarted: "1'; exit; '" } },
    { ...recipe, before: { ...recipe.before, hwnd: -1 } },
    { ...recipe, before: { ...recipe.before, ownerPid: Number.NaN } },
    { ...recipe, before: { ...recipe.before, windowTitle: '' } },
    { ...recipe, titleHint: 'explorer' },
  ];
  const results = await f.adapter.undoBatch(broken);
  assert.ok(results.every(r => !r.ok && /incomplete window identity/.test(r.reason!)));
  assert.equal(f.scripts.length, 0);
});

test('restore: title is opaque data, identity checks precede one close, absence is verified', async () => {
  const f = fixture();
  f.current.title = "Bob's $(Get-Process) 文档 - Notepad";
  await f.adapter.undo(await f.adapter.apply(launch));
  const [script] = f.scripts;
  assert.ok(script);
  assert.doesNotMatch(script, /taskkill|Stop-Process/i);
  assert.ok(!script.includes(f.current.title));
  assert.ok(script.includes(Buffer.from(f.current.title, 'utf16le').toString('base64')));
  const post = script.indexOf('::PostMessage(');
  assert.ok(post > 0);
  for (const check of ['::IsWindow(', '::GetWindowText(', '::GetWindowThreadProcessId(', f.current.process_started!, '$p.HasExited']) {
    assert.ok(script.includes(check) && script.indexOf(check) < post, check);
  }
  assert.match(script.slice(post), /while .*::IsWindow/);
});

test('restore: unknown close result survives checkpoint and retry only observes', async () => {
  const f = fixture({ close: script => script.includes('::PostMessage(') ? '' : 'CLOSED' });
  const recipe = await f.adapter.apply(launch);
  await assert.rejects(f.adapter.undo(recipe), /missing close confirmation/);
  const savedRecipe = structuredClone(recipe);
  assert.equal(savedRecipe.before?.closeRequested, true);
  await f.adapter.undo(savedRecipe);
  assert.equal(f.scripts.length, 2);
  assert.doesNotMatch(f.scripts[1]!, /::PostMessage\(/);
});

test('restore: changed identity remains pending and does not prevent subsequent steps', async () => {
  const f = fixture({ close: () => { throw new Error('window owner changed'); } });
  const recipe = await f.adapter.apply(launch);
  const outcomes = await f.adapter.undoBatch([recipe, { kind: 'raise_window' }]);
  assert.deepEqual(outcomes, [{ ok: false, reason: 'window owner changed' }, { ok: true }]);
});

function useWinAdapter(adapter: WindowsAdapter, caps: ShaperActionKind[] = ['launch_app']): void {
  shaper.setAdapterForTest(adapter);
  Object.assign(shaper, { caps: new Set(caps), undoLog: [] });
  shaper.configure(false, false);
}

test('shaper: a launch registers the exact identity and restore settles one duty', async () => {
  const f = fixture();
  useWinAdapter(f.adapter);
  const result = await shaper.apply(launch);
  assert.equal(result.ok, true);
  assert.deepEqual([result.pid, result.ownerPid, result.hwnd], [4242, 4242, 123]);
  assert.match(result.token ?? '', /^undo-\d+$/);
  assert.equal(shaper.undoDepth(), 1);
  const checkpoint = structuredClone(shaper.dumpUndoLog());
  shaper.clearUndoLog();
  shaper.restoreUndoLog(checkpoint);
  const restored = await shaper.restoreAll();
  assert.equal(restored[0]!.ok, true);
  assert.equal(f.scripts.length, 1);
  assert.equal(shaper.undoDepth(), 0);
});

test('shaper: capability and whitelist refusals happen before inventory and spawn', async () => {
  const f = fixture();
  useWinAdapter(f.adapter, []);
  assert.match((await shaper.apply(launch)).reason ?? '', /capability "launch_app" is unavailable/);
  useWinAdapter(f.adapter);
  assert.match((await shaper.apply({ ...launch, app: 'regedit' })).reason ?? '', /whitelisted app name/);
  assert.deepEqual([f.reads, f.calls.length, shaper.undoDepth()], [0, 0, 0]);
});

const execute = (createShapeEnvironmentTool() as unknown as { execute: (a: unknown) => Promise<string> }).execute;
test('tool: exposes precise window coordinates for follow-up inspection', async () => {
  useWinAdapter(fixture().adapter);
  const out = JSON.parse(await execute({ action: 'apply', ...launch }));
  assert.equal(out.status, 'SUCCESS');
  assert.equal(out.state_anchor.window_id, 'win32:123');
  assert.equal(out.state_anchor.owner_pid, 4242);
  assert.equal(out.state_anchor.pid, 4242);
  assert.match(out.next_step, /save prompts/);
});

test('tool: no blind retry on an uncertain launch, no undo ownership asserted', async () => {
  const f = fixture({ rows: i => { if (i) throw new Error('inventory lost'); return []; } });
  useWinAdapter(f.adapter);
  const out = JSON.parse(await execute({ action: 'apply', ...launch }));
  assert.equal(out.status, 'FAILED');
  assert.match(out.state_anchor.error, /pid 4242.*inventory lost/);
  assert.match(out.next_step, /Inspect list_windows/);
  assert.equal(shaper.undoDepth(), 0);
  assert.equal(f.calls.length, 1);
});

test('tool: unknown app exposes the allowlist', async () => {
  useWinAdapter(fixture().adapter);
  const out = JSON.parse(await execute({ action: 'apply', ...launch, app: 'evil.exe' }));
  assert.equal(out.status, 'FAILED');
  assert.match(out.state_anchor.error, /notepad \| calc \| mspaint/);
});
