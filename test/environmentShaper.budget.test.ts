// R31 子进程预算回归：环境整形与 ACL 收紧不得无限等待外部命令。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  LinuxAdapter,
  WindowsAdapter,
  DarwinAdapter,
  shaperExecOptions,
  shaperProbeOptions,
  type AdapterDeps,
} from '../src/environmentShaper.ts';

import { shaper, type ShaperActionKind } from '../src/environmentShaper.ts';
import { configureIoTimeout, getIoTimeoutDefault, serialize } from '../src/ioMutex.ts';
import { TaskDeadline } from '../src/taskDeadline.ts';

test('preflight cannot consume the budget and then issue a native change', async () => {
  for (const Adapter of [LinuxAdapter, WindowsAdapter, DarwinAdapter]) {
    let elapsed = 0;
    const calls: string[] = [];
    const adapter = new Adapter({
      exec: async (cmd, args) => {
        calls.push(cmd + ' ' + args.join(' '));
        elapsed = 5001;
        return { stdout: '42||Editor' };
      },
    });
    await assert.rejects(new TaskDeadline(5000, () => elapsed)
      .dispatch(() => adapter.apply({ kind: 'maximize_window', titleHint: 'Editor' })), /TIMEOUT/);
    assert.ok(calls.length > 0);
    assert.doesNotMatch(calls.join(' '), /wmctrl -a|ShowWindowAsync\(\[IntPtr\]42|set size of w to/);
  }
});

test('late native completion is reversible and concurrent restores settle its recipe once', async () => {
  const timeout = getIoTimeoutDefault();
  const caps = new Set<ShaperActionKind>(['raise_window']);
  const saved = { ...shaper };
  const seen: string[] = [];
  let resume!: () => void;
  const gate = new Promise<void>(resolve => { resume = resolve; });
  shaper.setAdapterForTest({
    platform: 'fixture', async capabilities() { return caps; },
    async getWindowGeometry() { return null; },
    async apply() { seen.push('entered'); await gate; seen.push('applied'); return { kind: 'raise_window' }; },
    async undo() { seen.push('undo'); },
  });
  Object.assign(shaper, { caps, undoLog: [] });
  try {
    configureIoTimeout(30);
    const result = await shaper.apply({ kind: 'raise_window', titleHint: 'Editor' });
    assert.equal(result.ok, false);
    assert.match(result.reason ?? '', /TIMEOUT/);
    configureIoTimeout(5000);
    const restoring = [shaper.restoreAll(), shaper.restoreAll()];
    resume();
    const restored = (await Promise.all(restoring)).flat();
    assert.deepEqual(restored.map(item => item.ok), [true]);
    assert.deepEqual(seen, ['entered', 'applied', 'undo']);
    assert.equal(shaper.undoDepth(), 0);
  } finally {
    resume();
    await serialize(async () => {}, 0);
    configureIoTimeout(timeout);
    Object.assign(shaper, saved);
  }
});

const EXEC_TIMEOUT_MS = 10_000;
const PROBE_TIMEOUT_MS = 2_000;

test('R31 shaperExecOptions: 冻结的 10s 硬超时与隐藏窗口语义', () => {
  const options = shaperExecOptions();
  assert.deepEqual(options, { timeout: EXEC_TIMEOUT_MS, killSignal: 'SIGKILL', windowsHide: true });
  assert.equal(Object.isFrozen(options), true);
  assert.notEqual(shaperExecOptions(), options, '每次调用返回独立冻结对象，避免调用方篡改共享常量');
});

test('R31 shaperProbeOptions: which/where 共用 2s 硬超时，保留各自输出语义', () => {
  assert.deepEqual(shaperProbeOptions('which'), {
    stdio: 'ignore', timeout: PROBE_TIMEOUT_MS, killSignal: 'SIGKILL', windowsHide: true,
  });
  assert.deepEqual(shaperProbeOptions('where'), {
    encoding: 'utf8', timeout: PROBE_TIMEOUT_MS, killSignal: 'SIGKILL', windowsHide: true,
  });
  assert.equal(Object.isFrozen(shaperProbeOptions('which')), true);
  assert.equal(Object.isFrozen(shaperProbeOptions('where')), true);
});

test('R31 LinuxAdapter: 能力探测接收有界 probe 选项，窗口动作接收有界 exec 选项', async () => {
  const probes: Array<{ cmd: string; options: unknown }> = [];
  const execs: Array<{ cmd: string; args: string[]; options: unknown }> = [];
  const deps: AdapterDeps = {
    probe: (cmd, options) => { probes.push({ cmd, options }); return true; },
    exec: async (cmd, args, options) => { execs.push({ cmd, args: [...args], options }); return { stdout: '' }; },
    env: { DISPLAY: ':0' },
  };
  const adapter = new LinuxAdapter(deps);
  await adapter.capabilities();
  await adapter.apply({ kind: 'raise_window', titleHint: 'Editor' });
  assert.deepEqual(probes.map(p => p.cmd), ['wmctrl', 'xdotool', 'gsettings']);
  for (const probe of probes) assert.deepEqual(probe.options, shaperProbeOptions('which'));
  assert.equal(execs.length, 1);
  assert.equal(execs[0]!.cmd, 'wmctrl');
  assert.deepEqual(execs[0]!.options, shaperExecOptions());
});

test('WindowsAdapter: raise and identity-checked close both carry the 10s exec budget', async () => {
  const execs: Array<{ cmd: string; args: string[]; options: unknown }> = [];
  const adapter = new WindowsAdapter({
    probe: () => true,
    exec: async (cmd, args, options) => {
      execs.push({ cmd, args: [...args], options });
      return { stdout: execs.length === 1 ? '42||Editor' : 'CLOSED' };
    },
  });
  await adapter.apply({ kind: 'raise_window', titleHint: 'Editor' });
  await adapter.undo({ kind: 'launch_app', titleHint: 'notepad', before: {
    pid: 4242, hwnd: 123, ownerPid: 4242, processStarted: '134137154010100000', windowTitle: 'Notepad',
  } });
  assert.deepEqual(execs.map(call => call.cmd), ['powershell', 'powershell']);
  for (const call of execs) assert.deepEqual(call.options, shaperExecOptions());
});

test('Windows launch: elapsed task deadline inside baseline prevents any CreateProcess call', async () => {
  let elapsed = 0;
  let spawns = 0;
  const adapter = new WindowsAdapter({
    launchWindows: async () => { elapsed = 5001; return { method: 'native', windows: [] }; },
    launchGuiApp: () => { spawns++; throw new Error('unexpected launch'); },
  });
  await assert.rejects(new TaskDeadline(5000, () => elapsed)
    .dispatch(() => adapter.apply({ kind: 'launch_app', app: 'notepad' })), /deadline reached during launch-baseline/);
  assert.equal(spawns, 0);
});

test('Windows launch: a hung inventory after spawn is bounded and never replays the write', async () => {
  let spawns = 0;
  const adapter = new WindowsAdapter({
    launchTimeoutMs: 100,
    launchWindows: async () => spawns ? new Promise<never>(() => {}) : { method: 'native', windows: [] },
    launchGuiApp: () => { spawns++; return { pid: 42, on() {}, unref() {} }; },
  });
  await assert.rejects(adapter.apply({ kind: 'launch_app', app: 'notepad' }),
    /unconfirmed window after spawn \(pid 42\).*deadline reached during launch-window/);
  assert.equal(spawns, 1);
});

test('R31 DarwinAdapter: osascript 探测与执行均携带硬超时', async () => {
  const probes: unknown[] = [];
  const execs: Array<{ cmd: string; options: unknown }> = [];
  const adapter = new DarwinAdapter({
    probe: (_cmd, options) => { probes.push(options); return true; },
    exec: async (cmd, _args, options) => { execs.push({ cmd, options }); return { stdout: 'Finder||Editor' }; },
  });
  await adapter.capabilities();
  await adapter.apply({ kind: 'raise_window', titleHint: 'Editor' });
  assert.deepEqual(probes, [shaperProbeOptions('which')]);
  assert.equal(execs.length, 1);
  assert.equal(execs[0]!.cmd, 'osascript');
  assert.deepEqual(execs[0]!.options, shaperExecOptions());
});
