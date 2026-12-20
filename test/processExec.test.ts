import { test } from 'node:test';
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { execFileBounded, type ProcessExecOptions } from '../src/processExec.ts';
import { WindowsAdapter } from '../src/environmentShaper.ts';
import { resolveListenerOwnership } from '../src/vlm/autoAdopt.ts';
import { currentWindowsUser } from '../src/filePerms.ts';

const GRACE_MS = 250;

test('processExec: 正常 stdout/stderr 与退出码保持 execFile 语义', async () => {
  const result = await execFileBounded(process.execPath, [
    '-e', "process.stdout.write('out'); process.stderr.write('err');",
  ], { timeout: 2_000 });
  assert.equal(result.stdout.toString(), 'out');
  assert.equal(result.stderr.toString(), 'err');
});

test('processExec: 非零退出保留数字 code 与双输出', async () => {
  await assert.rejects(
    execFileBounded(process.execPath, [
      '-e', "process.stdout.write('partial'); process.stderr.write('failed'); process.exit(7);",
    ], { timeout: 2_000 }),
    (error: unknown) => {
      const value = error as { code?: unknown; stdout?: unknown; stderr?: unknown };
      assert.equal(value.code, 7);
      assert.equal(Buffer.isBuffer(value.stdout), true);
      assert.equal(Buffer.isBuffer(value.stderr), true);
      assert.equal((value.stdout as Buffer).toString(), 'partial');
      assert.equal((value.stderr as Buffer).toString(), 'failed');
      return true;
    },
  );
});

test('processExec: maxBuffer 超限仍走 execFile 原生错误，不伪报成功', async () => {
  await assert.rejects(
    execFileBounded(process.execPath, ['-e', "process.stdout.write('x'.repeat(4096));"], {
      timeout: 2_000,
      maxBuffer: 1_024,
    }),
    (error: unknown) => {
      const value = error as { code?: unknown; stdout?: unknown };
      assert.equal(value.code, 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER');
      assert.equal(Buffer.isBuffer(value.stdout), true);
      assert.ok((value.stdout as Buffer).length <= 1_024);
      return true;
    },
  );
});

test('processExec: 后代持有 stdio 时 watchdog 有界 SIGKILL 并销毁父侧流', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const original = childProcess.execFile;
  const state = { killSignals: [] as string[], destroyed: [] as string[] };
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
    options: ProcessExecOptions,
    _callback: (error: Error | null, stdout: Buffer, stderr: Buffer) => void,
  ) => {
    setTimeout(() => child.kill(options.killSignal ?? 'SIGTERM'), options.timeout);
    return child;
  }) as typeof childProcess.execFile;
  try {
    childProcess.execFile = fake;
    syncBuiltinESMExports();
    const pending = execFileBounded('fake', [], { timeout: 100, killSignal: 'SIGTERM' });
    const outcome = pending.then(() => 'resolved', () => 'rejected');
    t.mock.timers.tick(100 + GRACE_MS);
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(await Promise.race([outcome, Promise.resolve('pending')]), 'rejected');
    await assert.rejects(pending, (error: unknown) => {
      const value = error as { code?: unknown; killed?: unknown; signal?: unknown; stdout?: unknown; stderr?: unknown };
      assert.equal(value.code, 'ETIMEDOUT');
      assert.equal(value.killed, true);
      assert.equal(value.signal, 'SIGKILL');
      assert.equal(Buffer.isBuffer(value.stdout), true);
      assert.equal(Buffer.isBuffer(value.stderr), true);
      return true;
    });
    assert.deepEqual(state.killSignals, ['SIGTERM', 'SIGKILL']);
    assert.deepEqual([...state.destroyed].sort(), ['stderr', 'stdin', 'stdout']);
  } finally {
    childProcess.execFile = original;
    syncBuiltinESMExports();
    t.mock.timers.reset();
  }
});

test('processExec 消费面: environmentShaper 默认 exec 走统一有界通道', async () => {
  const original = childProcess.execFile;
  const calls: Array<{ file: string; args: readonly string[]; options: Record<string, unknown> }> = [];
  const fake = ((
    file: string,
    args: readonly string[],
    options: Record<string, unknown>,
    callback: (error: Error | null, stdout: Buffer, stderr: Buffer) => void,
  ) => {
    calls.push({ file, args: [...args], options });
    callback(null, Buffer.from('42||Editor\n'), Buffer.alloc(0));
    return {} as ReturnType<typeof childProcess.execFile>;
  }) as typeof childProcess.execFile;
  try {
    childProcess.execFile = fake;
    syncBuiltinESMExports();
    const adapter = new WindowsAdapter({ probe: () => true });
    const recipe = await adapter.apply({ kind: 'raise_window', titleHint: 'Editor' });
    assert.equal(recipe.matchedTitle, 'Editor');
    assert.equal(calls.length, 1);
    assert.equal(calls[0]!.file, 'powershell');
    assert.equal(calls[0]!.options.timeout, 10_000);
    assert.equal(calls[0]!.options.killSignal, 'SIGKILL');
    assert.equal(calls[0]!.options.windowsHide, true);
    assert.equal(calls[0]!.options.encoding, 'buffer');
    assert.equal(calls[0]!.options.maxBuffer, 1_048_576);
  } finally {
    childProcess.execFile = original;
    syncBuiltinESMExports();
  }
});

test('processExec 消费面: autoAdopt 归属取证走统一有界通道', async () => {
  const original = childProcess.execFile;
  const calls: Array<{ file: string; options: Record<string, unknown> }> = [];
  const self = process.platform === 'win32' ? (currentWindowsUser() ?? '').toLowerCase() : '';
  const fake = ((
    file: string,
    _args: readonly string[],
    options: Record<string, unknown>,
    callback: (error: Error | null, stdout: Buffer, stderr: Buffer) => void,
  ) => {
    calls.push({ file, options });
    if (process.platform === 'win32') {
      if (file === 'netstat') callback(null, Buffer.from('TCP 127.0.0.1:11434 0.0.0.0:0 LISTENING 1234\r\n'), Buffer.alloc(0));
      else callback(null, Buffer.from(`${self}\n`), Buffer.alloc(0));
    } else {
      if (file === 'lsof') callback(null, Buffer.from('1234\n'), Buffer.alloc(0));
      else callback(null, Buffer.from(`${process.getuid?.() ?? 0}\n`), Buffer.alloc(0));
    }
    return {} as ReturnType<typeof childProcess.execFile>;
  }) as typeof childProcess.execFile;
  try {
    childProcess.execFile = fake;
    syncBuiltinESMExports();
    const ownership = await resolveListenerOwnership('http://127.0.0.1:11434/v1');
    assert.equal(ownership, process.platform === 'win32' && self === '' ? 'unknown' : 'same-user');
    assert.equal(calls.length, process.platform === 'win32' && self === '' ? 1 : 2);
    for (const call of calls) {
      assert.equal(call.options.timeout, 3_000);
      assert.equal(call.options.encoding, 'buffer');
      assert.equal(call.options.maxBuffer, 1_048_576);
      if (process.platform === 'win32') assert.equal(call.options.windowsHide, true);
      else assert.equal(call.options.windowsHide, undefined);
    }
  } finally {
    childProcess.execFile = original;
    syncBuiltinESMExports();
  }
});

test('processExec: 正常 callback 清除 watchdog，不迟到杀进程', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const original = childProcess.execFile;
  const state = { killSignals: [] as string[], destroyed: [] as string[] };
  const stream = (name: string) => ({ destroy: () => { state.destroyed.push(name); } });
  const child = {
    kill: (signal: string) => { state.killSignals.push(signal); return true; },
    stdin: stream('stdin'),
    stdout: stream('stdout'),
    stderr: stream('stderr'),
  } as unknown as ReturnType<typeof childProcess.execFile>;
  let callback: ((error: Error | null, stdout: Buffer, stderr: Buffer) => void) | undefined;
  const fake = ((
    _file: string,
    _args: readonly string[],
    _options: { timeout: number },
    cb: (error: Error | null, stdout: Buffer, stderr: Buffer) => void,
  ) => {
    callback = cb;
    return child;
  }) as typeof childProcess.execFile;
  try {
    childProcess.execFile = fake;
    syncBuiltinESMExports();
    const pending = execFileBounded('fake', [], { timeout: 100 });
    for (let i = 0; i < 8 && callback === undefined; i++) await Promise.resolve();
    assert.equal(typeof callback, 'function');
    callback!(null, Buffer.from('ok'), Buffer.alloc(0));
    assert.equal((await pending).stdout.toString(), 'ok');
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
