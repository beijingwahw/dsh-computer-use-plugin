import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Config } from '../src/config.ts';
import { resolveFinalStateObserver } from '../src/autonomy/finalStateObserver.ts';
import { createSystemStateSession, parseSystemStateCheck, type SystemStateCheck } from '../src/autonomy/systemFinalState.ts';

const GOAL = '关闭报表窗口';
const CRITERION = '报表进程已退出';
const SENTINEL = 'DSH_FINAL_STATE_WINDOWS_OK';
const REQUEST = { goal: GOAL, successCriteria: [CRITERION], specRevision: null, observedAt: 1 };

type CommandResult = { stdout: Buffer; stderr: Buffer };
type RunCommand = (file: string, args: readonly string[]) => Promise<CommandResult>;
type SystemDeps = { platform: string; run: RunCommand };

let dirs: string[];

beforeEach(() => {
  dirs = [];
});

afterEach(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-system-final-state-'));
  dirs.push(dir);
  return dir;
}

function checksFile(checks: unknown[]): string {
  const file = join(tempDir(), 'checks.json');
  writeFileSync(file, JSON.stringify({ version: 1, tasks: [{ goal: GOAL, successCriteria: [CRITERION], checks }] }));
  return file;
}

function observer(checks: unknown[], system: SystemDeps) {
  const file = checksFile(checks);
  return resolveFinalStateObserver({ finalStateChecksPath: file } as Config, undefined, system)!;
}

function processOutput(rows: Array<[string, number]>): CommandResult {
  const present = rows.length === 0 ? [['System', 4] as [string, number]] : rows;
  return { stdout: Buffer.from(present.map(([name, pid]) => `"${name}","${pid}","Console","1","1,000 K"`).join('\r\n') + '\r\n'), stderr: Buffer.alloc(0) };
}

function windowOutput(titles: string[]): CommandResult {
  const rows = titles.map((title, index) => `${index + 1}\t${Buffer.from(title, 'utf8').toString('base64')}`);
  return { stdout: Buffer.from([...rows, SENTINEL].join('\r\n') + '\r\n'), stderr: Buffer.alloc(0) };
}

function fakeSystem(rows: Array<[string, number]> = [], titles: string[] = []) {
  const calls: Array<{ file: string; args: readonly string[] }> = [];
  const run: RunCommand = async (file, args) => {
    calls.push({ file, args: [...args] });
    if (file === 'tasklist') return processOutput(rows);
    if (file === 'powershell.exe') return windowOutput(titles);
    throw new Error(`unexpected command: ${file}`);
  };
  return { platform: 'win32', run, calls };
}

test('进程名称与 PID 合取，.exe 大小写等价，同 PID 异名不得伪命中', async () => {
  const system = fakeSystem([['OTHER.EXE', 321], ['Node', 654]]);
  const samePidWrongName = observer([{ kind: 'processRunning', name: 'node.exe', pid: 321 }], system);
  assert.equal((await samePidWrongName(REQUEST)).status, 'fail');

  const matched = observer([{ kind: 'processRunning', name: 'NODE.EXE', pid: 654 }], system);
  assert.equal((await matched(REQUEST)).status, 'pass');
  const noPid = await observer([{ kind: 'processRunning', name: 'node' }], system)(REQUEST);
  assert.equal(noPid.status, 'pass');
  assert.doesNotMatch(noPid.evidence ?? '', /pid=undefined/);
});

test('同一观察请求只采样一次进程与窗口，processAbsent/windowAbsent/windowCount 同律', async () => {
  const system = fakeSystem([['node.exe', 654]], ['季度报表', '季度报表 - 副本']);
  const observe = observer([
    { kind: 'processRunning', name: 'node' },
    { kind: 'processAbsent', name: 'missing.exe' },
    { kind: 'windowExists', titleRegex: '^季度报表' },
    { kind: 'windowAbsent', titleRegex: '^邮件' },
    { kind: 'windowCount', titleRegex: '季度报表', equals: 2, gte: 2, lte: 2 },
  ], system);
  assert.equal((await observe(REQUEST)).status, 'pass');
  assert.deepEqual(system.calls.map(call => call.file), ['tasklist', 'powershell.exe']);
});

test('窗口计数与存在性失败独立判决，不把通道成功误作谓词通过', async () => {
  const system = fakeSystem([], ['季度报表']);
  const count = observer([{ kind: 'windowCount', titleRegex: '季度报表', equals: 2 }], system);
  assert.equal((await count(REQUEST)).status, 'fail');
  const absent = observer([{ kind: 'windowAbsent', titleRegex: '季度报表' }], system);
  assert.equal((await absent(REQUEST)).status, 'fail');
});

test('窗口计数证据保留实际数量与全部显式边界', async () => {
  const system = fakeSystem([], ['季度报表', '季度报表 - 副本']);
  const session = createSystemStateSession(system);
  const matched = await session.evaluate({ kind: 'windowCount', titleRegex: '^季度报表', equals: 2, gte: 1, lte: 2 });
  assert.equal(matched.pass, true);
  assert.equal(matched.evidence, 'windowCount passed: /^季度报表/i count=2 equals=2 gte=1 lte=2');
  const failed = await session.evaluate({ kind: 'windowCount', titleRegex: '^季度报表', equals: 3 });
  assert.equal(failed.pass, false);
  assert.equal(failed.evidence, 'windowCount failed: /^季度报表/i count=2 equals=3');
  const zero = await session.evaluate({ kind: 'windowCount', titleRegex: '^邮件$', equals: 0, gte: 0, lte: 0 });
  assert.equal(zero.pass, true);
  assert.equal(zero.evidence, 'windowCount passed: /^邮件$/i count=0 equals=0 gte=0 lte=0');
  assert.equal(system.calls.length, 1);
});

test('顶层进程失败仍完整求值后续窗口检查点', async () => {
  const system = fakeSystem([], ['季度报表']);
  const observe = observer([
    { kind: 'processRunning', name: 'missing.exe' },
    { kind: 'windowExists', titleRegex: '季度报表' },
  ], system);
  const result = await observe(REQUEST);
  assert.equal(result.status, 'fail');
  assert.deepEqual(result.checkpoints?.map(check => check.status), ['fail', 'pass']);
  assert.deepEqual(result.partialScore, { passed: 1, total: 2, score: 0.5 });
  assert.deepEqual(system.calls.map(call => call.file), ['tasklist', 'powershell.exe']);
});

test('每次请求重新采样，但请求内仍共享同一快照', async () => {
  let present = true;
  const system = fakeSystem();
  system.run = async (file, args) => {
    system.calls.push({ file, args: [...args] });
    if (file === 'tasklist') return processOutput(present ? [['node.exe', 654]] : []);
    throw new Error(`unexpected command: ${file}`);
  };
  const observe = observer([
    { kind: 'processRunning', name: 'node.exe' },
    { kind: 'processAbsent', name: 'missing.exe' },
  ], system);
  assert.equal((await observe(REQUEST)).status, 'pass');
  present = false;
  assert.equal((await observe(REQUEST)).status, 'fail');
  assert.equal(system.calls.filter(call => call.file === 'tasklist').length, 2);
});

test('非 win32 平台无可用通道时 error，且不得尝试执行命令', async () => {
  let calls = 0;
  const run = async () => { calls++; throw new Error('must not run'); };
  const processObserver = observer([{ kind: 'processAbsent', name: 'missing.exe' }], {
    platform: 'linux',
    run,
  });
  assert.equal((await processObserver(REQUEST)).status, 'error');
  const windowObserver = observer([{ kind: 'windowAbsent', titleRegex: '^missing$' }], {
    platform: 'linux',
    run,
  });
  assert.equal((await windowObserver(REQUEST)).status, 'error');
  assert.equal(calls, 0);
});

test('默认进程与窗口命令使用有界、隐藏且免 shell 的执行参数', async () => {
  const original = childProcess.execFile;
  const calls: Array<{ file: string; args: readonly string[]; options: Record<string, unknown> }> = [];
  const fake = ((file: string, args: readonly string[], options: Record<string, unknown>, callback: (error: Error | null, stdout: Buffer, stderr: Buffer) => void) => {
    calls.push({ file, args: [...args], options });
    callback(null, (file === 'tasklist' ? processOutput([['node.exe', 654]]) : windowOutput(['季度报表'])).stdout, Buffer.alloc(0));
  }) as typeof childProcess.execFile;
  try {
    childProcess.execFile = fake;
    syncBuiltinESMExports();
    const session = createSystemStateSession({ platform: 'win32' });
    assert.equal((await session.evaluate({ kind: 'processRunning', name: 'node.exe' })).pass, true);
    assert.equal((await session.evaluate({ kind: 'windowExists', titleRegex: '^季度报表$' })).pass, true);
    assert.deepEqual(calls.map(call => call.file), ['tasklist', 'powershell.exe']);
    assert.equal(calls[0]!.options.windowsHide, true);
    assert.equal(calls[0]!.options.timeout, 3_000);
    assert.equal(calls[1]!.options.windowsHide, true);
    assert.equal(calls[1]!.options.timeout, 5_000);
    for (const call of calls) {
      assert.equal(call.options.maxBuffer, 1_048_577);
      assert.equal(call.options.encoding, 'buffer');
      assert.equal(call.options.shell, undefined);
    }
  } finally {
    childProcess.execFile = original;
    syncBuiltinESMExports();
  }
});

test('默认终局命令在后代持有 stdio 时仍按硬截止失败', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const original = childProcess.execFile;
  const states: Array<{ killSignals: string[]; destroyed: string[] }> = [];
  const fake = ((
    _file: string,
    _args: readonly string[],
    options: Record<string, unknown>,
    _callback: (error: Error | null, stdout: Buffer, stderr: Buffer) => void,
  ) => {
    const state = { killSignals: [] as string[], destroyed: [] as string[] };
    states.push(state);
    const stream = (name: string) => ({ destroy: () => { state.destroyed.push(name); } });
    const child = {
      kill: (signal: string) => { state.killSignals.push(signal); return true; },
      stdin: stream('stdin'),
      stdout: stream('stdout'),
      stderr: stream('stderr'),
    } as unknown as ReturnType<typeof childProcess.execFile>;
    // 模拟 execFile 自身 timeout：直接子进程被 SIGTERM，但回调仍等待后代持管的 close。
    setTimeout(() => child.kill('SIGTERM'), Number(options.timeout) || 0);
    return child;
  }) as typeof childProcess.execFile;
  try {
    childProcess.execFile = fake;
    syncBuiltinESMExports();
    const cases: Array<{ label: string; check: SystemStateCheck; timeout: number }> = [
      { label: 'process', check: { kind: 'processRunning', name: 'node.exe' }, timeout: 3_000 },
      { label: 'window', check: { kind: 'windowExists', titleRegex: '^x$' }, timeout: 5_000 },
      { label: 'registry', check: { kind: 'registryKey', hive: 'HKCU', key: 'Software\\DshFinalState' }, timeout: 3_000 },
    ];
    for (const entry of cases) {
      const session = createSystemStateSession({ platform: 'win32' });
      const pending = session.evaluate(entry.check);
      const outcome = pending.then(() => 'resolved', () => 'rejected');
      for (let i = 0; i < 8 && states.length < cases.indexOf(entry) + 1; i++) await Promise.resolve();
      assert.equal(states.length, cases.indexOf(entry) + 1, `${entry.label}: command must start`);
      t.mock.timers.tick(entry.timeout + 250);
      await new Promise<void>(resolve => setImmediate(resolve));
      const state = await Promise.race([outcome, Promise.resolve('pending')]);
      assert.equal(state, 'rejected', `${entry.label}: descendant-held stdio must not hang final-state observation`);
      await assert.rejects(pending);
    }
    assert.equal(states.length, 3);
    for (const state of states) {
      assert.ok(state.killSignals.includes('SIGKILL'), 'watchdog must escalate the direct child');
      assert.deepEqual([...state.destroyed].sort(), ['stderr', 'stdin', 'stdout']);
    }
  } finally {
    childProcess.execFile = original;
    syncBuiltinESMExports();
    t.mock.timers.reset();
  }
});

test('默认终局命令正常回调后清除硬截止，不迟到杀进程', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const original = childProcess.execFile;
  const state = { killSignals: [] as string[], destroyed: [] as string[] };
  let callback: ((error: Error | null, stdout: Buffer, stderr: Buffer) => void) | undefined;
  const stream = (name: string) => ({ destroy: () => { state.destroyed.push(name); } });
  const child = {
    kill: (signal: string) => { state.killSignals.push(signal); return true; },
    stdin: stream('stdin'),
    stdout: stream('stdout'),
    stderr: stream('stderr'),
  } as unknown as ReturnType<typeof childProcess.execFile>;
  const fake = ((
    _file: string,
    _args: readonly string[],
    _options: Record<string, unknown>,
    cb: (error: Error | null, stdout: Buffer, stderr: Buffer) => void,
  ) => {
    callback = cb;
    return child;
  }) as typeof childProcess.execFile;
  try {
    childProcess.execFile = fake;
    syncBuiltinESMExports();
    const session = createSystemStateSession({ platform: 'win32' });
    const pending = session.evaluate({ kind: 'processRunning', name: 'node.exe' });
    for (let i = 0; i < 8 && callback === undefined; i++) await Promise.resolve();
    assert.equal(typeof callback, 'function');
    callback!(null, processOutput([['node.exe', 654]]).stdout, Buffer.alloc(0));
    assert.equal((await pending).pass, true);
    t.mock.timers.tick(10_000);
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.deepEqual(state.killSignals, []);
    assert.deepEqual(state.destroyed, []);
  } finally {
    childProcess.execFile = original;
    syncBuiltinESMExports();
    t.mock.timers.reset();
  }
});

test('命令失败、stderr、畸形 CSV、缺失窗口哨兵与非法 base64 均为 error', async () => {
  const cases: Array<{ file: string; result: CommandResult | Error }> = [
    { file: 'tasklist', result: new Error('spawn ENOENT') },
    { file: 'tasklist', result: { stdout: Buffer.from('INFO: no tasks\r\n'), stderr: Buffer.alloc(0) } },
    { file: 'tasklist', result: { stdout: processOutput([['node.exe', 1]]).stdout, stderr: Buffer.from('warning') } },
    { file: 'powershell.exe', result: { stdout: Buffer.from('1\tZm9v\n'), stderr: Buffer.alloc(0) } },
    { file: 'powershell.exe', result: { stdout: Buffer.from(`1\t!!!\n${SENTINEL}\n`), stderr: Buffer.alloc(0) } },
    { file: 'powershell.exe', result: { stdout: Buffer.from(`1\t/w==\n${SENTINEL}\n`), stderr: Buffer.alloc(0) } },
  ];
  for (const entry of cases) {
    const system = fakeSystem();
    system.run = async file => {
      if (file !== entry.file) throw new Error(`unexpected command: ${file}`);
      if (entry.result instanceof Error) throw entry.result;
      return entry.result;
    };
    const check = entry.file === 'tasklist'
      ? { kind: 'processAbsent', name: 'missing.exe' }
      : { kind: 'windowAbsent', titleRegex: '^missing$' };
    const result = await observer([check], system)(REQUEST);
    assert.equal(result.status, 'error', `${entry.file}: ${result.evidence}`);
  }
});

test('选择器只进入匹配与证据，不进入 shell 命令，原始标题和进程清单不泄漏', async () => {
  const marker = '"; Remove-Item C:/sentinel; #';
  const system = fakeSystem([['SECRET-PROCESS.EXE', 99]], ['SECRET-TITLE']);
  const result = await observer([
    { kind: 'processAbsent', name: marker },
    { kind: 'windowAbsent', titleRegex: '^missing$' },
  ], system)(REQUEST);
  assert.equal(result.status, 'pass');
  assert.deepEqual(system.calls[0]!.args, ['/FO', 'CSV', '/NH']);
  assert.equal(system.calls[1]!.file, 'powershell.exe');
  assert.equal(system.calls[1]!.args[0], '-NoProfile');
  assert.equal(system.calls[1]!.args[1], '-NonInteractive');
  assert.equal(system.calls[1]!.args[2], '-EncodedCommand');
  assert.equal(system.calls[1]!.args.length, 4);
  const script = Buffer.from(system.calls[1]!.args[3]!, 'base64').toString('utf16le');
  assert.match(script, /EnumWindows/);
  assert.match(script, /IsWindowVisible/);
  assert.match(script, /DSH_FINAL_STATE_WINDOWS_OK/);
  assert.doesNotMatch(script, /Get-Process|Invoke-Expression/);
  assert.doesNotMatch(result.evidence ?? '', /SECRET-PROCESS|SECRET-TITLE|Remove-Item/);
});

test('不安全或歧义的系统检查配置在装载时 error，不静默降级语义', async () => {
  const invalid: unknown[] = [
    { kind: 'processRunning' },
    { kind: 'processRunning', name: 'node', names: ['node'] },
    { kind: 'processRunning', name: 'node', pid: 0 },
    { kind: 'processRunning', name: 'node', holdMs: 20 },
    { kind: 'processAbsent', names: [] },
    { kind: 'windowExists' },
    { kind: 'windowExists', titleRegex: '(a+)+$' },
    { kind: 'windowExists', titleRegex: 'a.*b.*c.*d.*e' },
    { kind: 'windowExists', titleRegex: 'a{1000}' },
    { kind: 'windowCount', titleRegex: 'x' },
    { kind: 'windowCount', titleRegex: 'x', equals: -1 },
  ];
  for (const check of invalid) {
    const system = fakeSystem();
    const result = await observer([check], system)(REQUEST);
    assert.equal(result.status, 'error', JSON.stringify(check));
    assert.equal(system.calls.length, 0);
  }
});

test('多进程选择器按任一名称命中，PID 仍与同一行名称合取', async () => {
  const system = fakeSystem([['node.exe', 11], ['chrome.exe', 12]]);
  const observe = observer([{ kind: 'processRunning', names: ['missing', 'CHROME'], pid: 12 }], system);
  assert.equal((await observe(REQUEST)).status, 'pass');

  const wrongPid = observer([{ kind: 'processRunning', names: ['missing', 'chrome'], pid: 11 }], system);
  assert.equal((await wrongPid(REQUEST)).status, 'fail');
});

test('安全正则子集接受普通分组与单一通配，拒绝歧义量化和过量不定量词', async () => {
  const system = fakeSystem([['System', 4]], ['季度报表']);
  for (const pattern of ['^(季度|年度)报表$', '^季度.*表$', '^(季度报表)+$']) {
    const result = await observer([{ kind: 'windowExists', titleRegex: pattern }], system)(REQUEST);
    assert.equal(result.status, 'pass', pattern);
  }
  const callsBeforeInvalid = system.calls.length;
  for (const pattern of ['(a|aa)+$', 'a.*b.*c', '', 'a\\1', '(?=a)']) {
    const result = await observer([{ kind: 'windowExists', titleRegex: pattern }], system)(REQUEST);
    assert.equal(result.status, 'error', pattern);
    assert.equal(system.calls.length, callsBeforeInvalid);
  }
});

test('字符类、分组和重复上限按精确边界接受或拒绝', () => {
  const accepted = [
    '^[^a]+$',
    '^[^\\]]+$',
    '^[a\\]]+$',
    '^(ab)+$',
    '^((ab)c)+$',
    '^a{64}$',
    '^a{2}b{3}$',
    '^a{2}\\d+$',
    '^\\d+$',
    '^\\w+$',
    '^\\s$',
    '^(\\bword\\b)$',
    '^((a){2})b{2}$',
    '^((a|b)c{2})$',
    '^(){2}$',
    'a{2}b'.repeat(16).slice(0, -1),
    'x'.repeat(256),
  ];
  for (const titleRegex of accepted) {
    assert.doesNotThrow(() => parseSystemStateCheck({ kind: 'windowExists', titleRegex }, 'check'), titleRegex);
  }
  const rejected = [
    '^[]$',
    '^[^]$',
    '^((ab){2}c)+$',
    '^((a{2})c)+$',
    '^((a|aa)b)+$',
    '^[^](a|aa)*]$',
    '^(a{2}b{2})+$',
    '^(a{2}b){2}$',
    '^a{65}$',
    '^a{64,63}$',
    '^a{2,65}$',
    '^a{2,3}b{4,5}$',
    'a{2}b'.repeat(17).slice(0, -1),
    'x'.repeat(257),
  ];
  for (const titleRegex of rejected) {
    assert.throws(() => parseSystemStateCheck({ kind: 'windowExists', titleRegex }, 'check'), /titleRegex/, titleRegex);
  }
  assert.equal(parseSystemStateCheck({ kind: 'windowExists', titleRegex: '^[^\\]]+$' }, 'check').kind, 'windowExists');
  assert.throws(
    () => parseSystemStateCheck({ kind: 'windowExists', titleRegex: '^(unclosed' }, 'check'),
    /unclosed group/,
  );
  assert.throws(
    () => parseSystemStateCheck({ kind: 'windowExists', titleRegex: '^)$' }, 'check'),
    /unmatched closing group/,
  );
});

test('进程名、名称列表与 PID 在精确上限处保持契约', async () => {
  const maxPid = 0xffff_ffff;
  const system = fakeSystem([['x'.repeat(255), maxPid]]);
  const maxName = observer([{ kind: 'processRunning', name: 'x'.repeat(255), pid: maxPid }], system);
  assert.equal((await maxName(REQUEST)).status, 'pass');
  const names = Array.from({ length: 32 }, (_, index) => `process-${index}.exe`);
  const maxNames = observer([{ kind: 'processAbsent', names }], system);
  assert.equal((await maxNames(REQUEST)).status, 'pass');
  const minPid = observer([{ kind: 'processRunning', name: 'min.exe', pid: 1 }], fakeSystem([['min.exe', 1]]));
  assert.equal((await minPid(REQUEST)).status, 'pass');

  const invalid = [
    { kind: 'processRunning', name: 'x'.repeat(256) },
    { kind: 'processRunning', names: [...names, 'extra.exe'] },
    { kind: 'processRunning', name: 'node.exe', pid: maxPid + 1 },
  ];
  for (const check of invalid) {
    assert.throws(() => parseSystemStateCheck(check, 'check'));
  }
});

test('进程与窗口通道接受精确容量上限，超出一行即 error', async () => {
  const maxRows = Array.from({ length: 8_192 }, (_, index) => [`p${index}.exe`, index + 1] as [string, number]);
  const processSystem = fakeSystem(maxRows);
  assert.equal((await observer([{ kind: 'processRunning', name: 'p0.exe' }], processSystem)(REQUEST)).status, 'pass');
  const processOverflow = fakeSystem([...maxRows, ['overflow.exe', 8_193]]);
  assert.equal((await observer([{ kind: 'processAbsent', name: 'missing.exe' }], processOverflow)(REQUEST)).status, 'error');

  const titles = Array.from({ length: 1_024 }, (_, index) => `w${index}`);
  const windowSystem = fakeSystem([['System', 4]], titles);
  assert.equal((await observer([{ kind: 'windowCount', titleRegex: '^w', equals: 1_024 }], windowSystem)(REQUEST)).status, 'pass');
  assert.equal((await observer([{ kind: 'windowCount', titleRegex: '^missing$', equals: 0 }], windowSystem)(REQUEST)).status, 'pass');
  const windowOverflow = fakeSystem([['System', 4]], [...titles, 'overflow']);
  assert.equal((await observer([{ kind: 'windowAbsent', titleRegex: '^missing$' }], windowOverflow)(REQUEST)).status, 'error');
});

test('命令 stdout 恰好 1 MiB 可解析，超出一字节即 error', async () => {
  const base = processOutput([['node.exe', 654]]).stdout.subarray(0, -2);
  const exact = Buffer.concat([base, Buffer.alloc(1_048_576 - base.length - 2, 0x20), Buffer.from('\r\n')]);
  for (const [stdout, status] of [[exact, 'pass'], [Buffer.concat([exact, Buffer.from('x')]), 'error']] as const) {
    const system = fakeSystem();
    system.run = async () => ({ stdout, stderr: Buffer.alloc(0) });
    const result = await observer([{ kind: 'processRunning', name: 'node.exe' }], system)(REQUEST);
    assert.equal(result.status, status, `stdout bytes=${stdout.length}`);
  }
});

test('窗口 PID 与标题长度精确上限可解析，第二行畸形进程报告行号', async () => {
  const title = 'x'.repeat(512);
  const encoded = Buffer.from(title).toString('base64');
  const system = fakeSystem();
  system.run = async () => ({
    stdout: Buffer.from(`4294967295\t${encoded}\n${SENTINEL}\n`),
    stderr: Buffer.alloc(0),
  });
  assert.equal((await observer([{ kind: 'windowExists', titleRegex: '^x+$' }], system)(REQUEST)).status, 'pass');

  system.run = async () => ({
    stdout: Buffer.from('"node.exe","654","Console"\nmalformed\n'),
    stderr: Buffer.alloc(0),
  });
  const result = await observer([{ kind: 'processAbsent', name: 'missing.exe' }], system)(REQUEST);
  assert.equal(result.status, 'error');
  assert.match(result.evidence ?? '', /row 2/);
});

test('OEM 进程名按真实字节解码，非法 PID 行号与空窗口标题均 fail-closed', async () => {
  const oem = fakeSystem();
  oem.run = async () => ({
    stdout: Buffer.concat([Buffer.from('"'), Buffer.from([0xe0]), Buffer.from('.exe","1","Console","1","1,000 K"\r\n')]),
    stderr: Buffer.alloc(0),
  });
  assert.equal((await observer([{ kind: 'processRunning', name: 'р.exe' }], oem)(REQUEST)).status, 'pass');

  const invalidRow = fakeSystem();
  invalidRow.run = async () => ({
    stdout: Buffer.from('"node.exe","654","Console"\r\n"bad.exe","0","Console"\r\n'),
    stderr: Buffer.alloc(0),
  });
  const rowResult = await observer([{ kind: 'processAbsent', name: 'missing.exe' }], invalidRow)(REQUEST);
  assert.equal(rowResult.status, 'error');
  assert.match(rowResult.evidence ?? '', /row at 2/);

  for (const stdout of [`1\t\n${SENTINEL}\n`, `0\tZm9v\n${SENTINEL}\n`]) {
    const windows = fakeSystem();
    windows.run = async () => ({ stdout: Buffer.from(stdout), stderr: Buffer.alloc(0) });
    assert.equal((await observer([{ kind: 'windowAbsent', titleRegex: '^missing$' }], windows)(REQUEST)).status, 'error');
  }
});

test('窗口标题经 UTF-8 base64 保留换行和制表符，不会破坏逐行协议', async () => {
  const system = fakeSystem([['System', 4]], ['line\n\tbreak']);
  const result = await observer([{ kind: 'windowExists', titleRegex: '^line[\\s\\S]*break$' }], system)(REQUEST);
  assert.equal(result.status, 'pass');
});

test('空进程清单、超限输出、非规范 base64、重复哨兵和超长标题均 fail-closed', async () => {
  const cases: Array<{ file: string; stdout: Buffer }> = [
    { file: 'tasklist', stdout: Buffer.alloc(0) },
    { file: 'tasklist', stdout: Buffer.alloc(1_048_577, 0x20) },
    { file: 'powershell.exe', stdout: Buffer.from(`1\tZh==\n${SENTINEL}\n`) },
    { file: 'powershell.exe', stdout: Buffer.from(`${SENTINEL}\n${SENTINEL}\n`) },
    { file: 'powershell.exe', stdout: Buffer.from(`1\t${Buffer.from('x'.repeat(513)).toString('base64')}\n${SENTINEL}\n`) },
  ];
  for (const entry of cases) {
    const system = fakeSystem();
    system.run = async file => {
      if (file !== entry.file) throw new Error(`unexpected command: ${file}`);
      return { stdout: entry.stdout, stderr: Buffer.alloc(0) };
    };
    const check = entry.file === 'tasklist'
      ? { kind: 'processAbsent', name: 'missing.exe' }
      : { kind: 'windowAbsent', titleRegex: '^missing$' };
    const result = await observer([check], system)(REQUEST);
    assert.equal(result.status, 'error', `${entry.file}:${entry.stdout.length}`);
  }
});

function registryOutput(root: string, rows: Array<[string, string, string]>): CommandResult {
  return {
    stdout: Buffer.from([
      '',
      root,
      '',
      ...rows.map(([name, type, data]) => `    ${name}    ${type}    ${data}`),
      '',
      '',
    ].join('\r\n')),
    stderr: Buffer.alloc(0),
  };
}

function registryError(
  status: number,
  message: string,
  stdout: Buffer = Buffer.alloc(0),
  stderr: Buffer = Buffer.from(message),
): Error & { status: number; stdout: Buffer; stderr: Buffer } {
  return Object.assign(new Error('reg query failed'), { status, stdout, stderr });
}

function fakeRegistry(rows: Array<[string, string, string]> = []) {
  const calls: Array<{ file: string; args: readonly string[] }> = [];
  const run: RunCommand = async (file, args) => {
    calls.push({ file, args: [...args] });
    if (file !== 'reg.exe') throw new Error(`unexpected command: ${file}`);
    return registryOutput('HKCU\\Software\\DshFinalState', rows);
  };
  return { platform: 'win32', run, calls };
}

test('注册表键与值观察消费存在、缺席、精确值与包含语义，且不泄漏值原文', async () => {
  let rows: Array<[string, string, string]> = [['Mode', 'REG_SZ', 'Quarterly-Sealed']];
  const system = fakeRegistry();
  const commands: Array<{ file: string; args: readonly string[] }> = [];
  system.run = async (file, args) => {
    commands.push({ file, args: [...args] });
    return registryOutput('HKEY_CURRENT_USER\\Software\\DshFinalState', rows);
  };
  const observe = observer([
    { kind: 'registryKey', key: 'Software\\DshFinalState' },
    { kind: 'registryValue', key: 'Software\\DshFinalState', value: 'Mode', equals: 'Quarterly-Sealed' },
    { kind: 'registryValue', key: 'Software\\DshFinalState', value: 'Mode', contains: 'sealed' },
  ], system);
  const passed = await observe(REQUEST);
  assert.equal(passed.status, 'pass');
  assert.deepEqual(commands[0], {
    file: 'reg.exe',
    args: ['query', 'HKCU\\Software\\DshFinalState'],
  });
  assert.deepEqual(commands[1], {
    file: 'reg.exe',
    args: ['query', 'HKCU\\Software\\DshFinalState', '/v', 'Mode'],
  });
  assert.equal(commands.length, 2);
  assert.doesNotMatch(passed.evidence ?? '', /Quarterly-Sealed|sealed/);

  const wrong = await observer([
    { kind: 'registryValue', key: 'Software\\DshFinalState', value: 'Mode', equals: 'other' },
  ], system)(REQUEST);
  assert.equal(wrong.status, 'fail');
  assert.doesNotMatch(wrong.evidence ?? '', /Quarterly-Sealed|other/);

  rows = [['Other', 'REG_SZ', 'x']];
  const missingValue = await observer([
    { kind: 'registryValue', key: 'Software\\DshFinalState', value: 'Mode' },
  ], system)(REQUEST);
  assert.equal(missingValue.status, 'fail');
});

test('注册表缺席只认明确 not-found 与退出码 1，ACL、语法和未知失败不得伪装 absent', async () => {
  const absentCases = [
    'ERROR: The system was unable to find the specified registry key or value.',
    'ERROR: 系统找不到指定的注册表项或值。',
    'ERROR: Das System kann den angegebenen Registrierungsschlüssel oder -wert nicht finden.',
    'ERROR: Le système ne peut pas trouver la clé ou la valeur de registre spécifiée.',
    'ERROR: El sistema no puede encontrar la clave o el valor del Registro especificados.',
    'エラー: 指定されたレジストリ キーまたは値が見つかりません。',
  ];
  for (const message of absentCases) {
    const system = fakeRegistry();
    system.run = async () => { throw registryError(1, message); };
    const result = await observer([
      { kind: 'registryKey', key: 'Software\\Missing', exists: false },
    ], system)(REQUEST);
    assert.equal(result.status, 'pass', message);
  }
  const errors = [
    registryError(1, 'ERROR: Access is denied.'),
    registryError(1, 'ERROR: 拒绝访问。'),
    registryError(1, 'ERROR: Invalid syntax.'),
    registryError(1, 'ERROR: unknown registry failure'),
    registryError(5, 'ERROR: Access is denied.'),
  ];
  for (const error of errors) {
    const system = fakeRegistry();
    system.run = async () => { throw error; };
    const result = await observer([
      { kind: 'registryKey', key: 'Software\\Missing', exists: false },
    ], system)(REQUEST);
    assert.equal(result.status, 'error', error.stderr.toString());
    assert.doesNotMatch(result.evidence ?? '', /Access is denied|拒绝访问|Invalid syntax|unknown registry failure/);
  }
});

test('注册表配置严格限定 hive、路径、值名与选择子，非法项零命令执行', async () => {
  const invalid: unknown[] = [
    { kind: 'registryKey' },
    { kind: 'registryKey', key: '' },
    { kind: 'registryKey', key: '\\Software\\Dsh' },
    { kind: 'registryKey', key: 'Software\\..\\Dsh' },
    { kind: 'registryKey', key: 'Software\0Dsh' },
    { kind: 'registryKey', key: 'Software\\Dsh', hive: 'HKXYZ' },
    { kind: 'registryKey', key: 'Software\\Dsh', exists: 'false' },
    { kind: 'registryKey', key: 'Software\\Dsh', holdMs: 1 },
    { kind: 'registryValue', key: 'Software\\Dsh' },
    { kind: 'registryValue', key: 'Software\\Dsh', value: '' },
    { kind: 'registryValue', key: 'Software\\Dsh', value: 'Mode', equals: 1 },
    { kind: 'registryValue', key: 'Software\\Dsh', value: 'Mode', contains: null },
  ];
  for (const check of invalid) {
    const system = fakeRegistry();
    const result = await observer([check], system)(REQUEST);
    assert.equal(result.status, 'error', JSON.stringify(check));
    assert.equal(system.calls.length, 0);
  }
  assert.doesNotThrow(() => parseSystemStateCheck({
    kind: 'registryKey', key: 'Software\\Dsh', hive: 'HKEY_CURRENT_USER',
  }, 'check'));
});

test('注册表每请求重新采样，畸形输出、重复值、超限与非 Windows 均 fail-closed', async () => {
  let exists = true;
  const system = fakeRegistry();
  system.run = async (file, args) => {
    system.calls.push({ file, args: [...args] });
    if (!exists) throw registryError(1, 'ERROR: The system was unable to find the specified registry key or value.');
    return registryOutput('HKCU\\Software\\DshFinalState', [['Mode', 'REG_SZ', 'one']]);
  };
  const observe = observer([{ kind: 'registryKey', key: 'Software\\DshFinalState' }], system);
  assert.equal((await observe(REQUEST)).status, 'pass');
  exists = false;
  assert.equal((await observe(REQUEST)).status, 'fail');
  assert.equal(system.calls.length, 2);

  const malformed = [
    Buffer.from('HKCU\\Software\\Wrong\r\n'),
    Buffer.from('HKCU\\Software\\DshFinalState\r\n    Mode    REG_SZ    one\r\n    Mode    REG_SZ    two\r\n'),
    Buffer.from('HKCU\\Software\\DshFinalState\r\nnot a registry row\r\n'),
    Buffer.alloc(1_048_577, 0x78),
  ];
  for (const stdout of malformed) {
    const bad = fakeRegistry();
    bad.run = async () => ({ stdout, stderr: Buffer.alloc(0) });
    const result = await observer([{ kind: 'registryKey', key: 'Software\\DshFinalState' }], bad)(REQUEST);
    assert.equal(result.status, 'error');
  }
  let calls = 0;
  const linux = await observer([{ kind: 'registryKey', key: 'Software\\DshFinalState' }], {
    platform: 'linux', run: async () => { calls++; throw new Error('must not run'); },
  })(REQUEST);
  assert.equal(linux.status, 'error');
  assert.equal(calls, 0);
});

test('注册表默认通道保留退出码与 stderr 供 absent 分类，并使用免 shell 有界执行', async () => {
  const original = childProcess.execFile;
  const calls: Array<{ file: string; args: readonly string[]; options: Record<string, unknown> }> = [];
  const fake = ((file: string, args: readonly string[], options: Record<string, unknown>, callback: (error: Error & { code?: number } | null, stdout: Buffer, stderr: Buffer) => void) => {
    calls.push({ file, args: [...args], options });
    callback(Object.assign(new Error('failed'), { code: 1 }), Buffer.alloc(0), Buffer.from('ERROR: Access is denied.'));
  }) as typeof childProcess.execFile;
  try {
    childProcess.execFile = fake;
    syncBuiltinESMExports();
    const session = createSystemStateSession({ platform: 'win32' });
    await assert.rejects(
      session.evaluate({ kind: 'registryKey', hive: 'HKCU', key: 'Software\\DshFinalState', exists: false }),
      /registry channel returned access denied/,
    );
    assert.deepEqual(calls[0], {
      file: 'reg.exe',
      args: ['query', 'HKCU\\Software\\DshFinalState'],
      options: { windowsHide: true, timeout: 3_000, maxBuffer: 1_048_577, encoding: 'buffer' },
    });
  } finally {
    childProcess.execFile = original;
    syncBuiltinESMExports();
  }
});

test('注册表解析隔离根值与子键分组，并精确保留值数据前导空格', async () => {
  const stdout = Buffer.from([
    '',
    'HKEY_CURRENT_USER\\Software\\DshFinalState',
    '',
    '    Mode    REG_SZ      leading',
    '',
    '    HKEY_CURRENT_USER\\Software\\DshFinalState\\Child',
    '    Mode    REG_SZ    child-only',
    '',
  ].join('\r\n'));
  const system = fakeRegistry();
  system.run = async () => ({ stdout, stderr: Buffer.alloc(0) });
  assert.equal((await observer([
    { kind: 'registryKey', key: 'Software\\DshFinalState' },
  ], system)(REQUEST)).status, 'pass');
  assert.equal((await observer([
    { kind: 'registryValue', key: 'Software\\DshFinalState', value: 'Mode', equals: '  leading' },
  ], system)(REQUEST)).status, 'pass');

  const zeroIndented = fakeRegistry();
  zeroIndented.run = async () => ({
    stdout: Buffer.from([
      'HKCU\\Software\\DshFinalState',
      '    Mode    REG_SZ    root',
      'HKEY_CURRENT_USER\\Software\\DshFinalState\\Child',
      '    Mode    REG_SZ    child-only',
    ].join('\r\n')),
    stderr: Buffer.alloc(0),
  });
  assert.equal((await observer([
    { kind: 'registryValue', key: 'Software\\DshFinalState', value: 'Mode', equals: 'root' },
  ], zeroIndented)(REQUEST)).status, 'pass');

  const isolated = fakeRegistry();
  isolated.run = async () => ({
    stdout: Buffer.from([
      'HKCU\\Software\\DshFinalState',
      '    HKEY_CURRENT_USER\\Software\\DshFinalState\\Child',
      '    ChildOnly    REG_SZ    present',
    ].join('\r\n')),
    stderr: Buffer.alloc(0),
  });
  assert.equal((await observer([
    { kind: 'registryValue', key: 'Software\\DshFinalState', value: 'ChildOnly' },
  ], isolated)(REQUEST)).status, 'fail');

  const outside = fakeRegistry();
  outside.run = async () => ({
    stdout: Buffer.from('HKCU\\Software\\DshFinalState\r\n    HKEY_CURRENT_USER\\Software\\Other\r\n'),
    stderr: Buffer.alloc(0),
  });
  assert.equal((await observer([
    { kind: 'registryKey', key: 'Software\\DshFinalState' },
  ], outside)(REQUEST)).status, 'error');
});

test('注册表失败通道校验双输出，超限或非二进制输出不得伪装 absent', async () => {
  const failures: unknown[] = [
    registryError(1, 'ERROR: The system was unable to find the specified registry key or value.', Buffer.alloc(1_048_577)),
    registryError(1, 'ERROR: The system was unable to find the specified registry key or value.', Buffer.alloc(0), Buffer.alloc(1_048_577)),
    Object.assign(new Error('failed'), { status: 1, stderr: Buffer.from('unable to find') }),
    Object.assign(new Error('failed'), { status: 1, stdout: '', stderr: Buffer.from('unable to find') }),
  ];
  for (const failure of failures) {
    const system = fakeRegistry();
    system.run = async () => { throw failure; };
    const result = await observer([
      { kind: 'registryKey', key: 'Software\\Missing', exists: false },
    ], system)(REQUEST);
    assert.equal(result.status, 'error');
    assert.match(result.evidence ?? '', /registry channel/);
  }
});

test('注册表键、值名、匹配串与值行数精确容量边界', async () => {
  const boundaryRows: Array<[string, string, string]> = Array.from(
    { length: 4_096 },
    (_, index) => [`Value${index}`, 'REG_SZ', 'x'],
  );
  for (const [rows, status] of [[boundaryRows, 'pass'], [[...boundaryRows, ['Overflow', 'REG_SZ', 'x']], 'error']] as const) {
    const system = fakeRegistry(rows as Array<[string, string, string]>);
    const result = await observer([
      { kind: 'registryKey', key: 'Software\\DshFinalState' },
    ], system)(REQUEST);
    assert.equal(result.status, status);
  }

  const key = 'K'.repeat(1_024);
  const value = 'V'.repeat(255);
  const match = 'M'.repeat(4_096);
  const valid = fakeRegistry([[value, 'REG_SZ', match]]);
  valid.run = async () => registryOutput(`HKEY_CURRENT_USER\\${key}`, [[value, 'REG_SZ', match]]);
  const validResult = await observer([
    { kind: 'registryValue', key, value, equals: match },
  ], valid)(REQUEST);
  assert.equal(validResult.status, 'pass');
  const invalid: unknown[] = [
    { kind: 'registryKey', key: `${key}K` },
    { kind: 'registryValue', key, value: `${value}V` },
    { kind: 'registryValue', key, value, equals: `${match}M` },
    { kind: 'registryValue', key, value, contains: '' },
    { kind: 'registryValue', key, value, equals: 'x', contains: 'x' },
    { kind: 'registryValue', key, value, equals: 'x\0y' },
  ];
  for (const check of invalid) {
    const system = fakeRegistry();
    const result = await observer([check], system)(REQUEST);
    assert.equal(result.status, 'error');
    assert.equal(system.calls.length, 0);
  }
});
