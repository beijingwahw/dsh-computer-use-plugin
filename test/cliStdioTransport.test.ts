import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createHash } from 'node:crypto';
import {
  CliStdioTransport,
  type CliStdioChild,
  type CliStdioLaunchInput,
  type CliStdioSpawnOptions,
  type CliStdioTransportOptions,
} from '../src/autonomy/cliStdioTransport.ts';
import type { CliTransportRequest } from '../src/autonomy/cliInvocationAdapter.ts';

const INVOCATION_ID = `cli-${'1'.repeat(64)}`;
const LAUNCH: CliStdioLaunchInput = { executable: 'node', argv: ['fixture.mjs', '--safe'], cwd: 'C:\\fixture' };

class FakeChild extends EventEmitter {
  pid = 4321;
  readonly stdout = new EventEmitter();
  readonly stderr = new EventEmitter();
  readonly stdin = Object.assign(new EventEmitter(), {
    write: (_data: string) => true,
    end: () => undefined,
  });
  readonly kills: NodeJS.Signals[] = [];

  kill(signal?: NodeJS.Signals): boolean {
    this.kills.push(signal ?? 'SIGTERM');
    return true;
  }

  asProcess(): CliStdioChild {
    return this as unknown as CliStdioChild;
  }
}

function transportWith(
  child: FakeChild,
  overrides: Partial<CliStdioTransportOptions> = {},
): { transport: CliStdioTransport; spawns: Array<{ executable: string; argv: readonly string[]; options: CliStdioSpawnOptions }> } {
  const spawns: Array<{ executable: string; argv: readonly string[]; options: CliStdioSpawnOptions }> = [];
  const transport = new CliStdioTransport({
    enabled: true,
    allowedLaunches: [LAUNCH],
    spawn: (executable, argv, options) => {
      spawns.push({ executable, argv, options });
      return child.asProcess();
    },
    now: () => 200,
    timeoutMs: 100,
    ...overrides,
  });
  return { transport, spawns };
}

function request(overrides: Partial<CliTransportRequest> = {}): CliTransportRequest {
  return {
    invocationId: INVOCATION_ID,
    toolId: 'fixture.increment',
    executable: LAUNCH.executable,
    argv: [...LAUNCH.argv],
    cwd: LAUNCH.cwd,
    timeoutMs: 100,
    maxStdoutBytes: 1_024,
    maxStderrBytes: 1_024,
    signal: new AbortController().signal,
    ...overrides,
  };
}

test('CLI stdio transport is default-off and rejects shell launch configuration', async () => {
  let spawns = 0;
  const child = new FakeChild();
  const disabled = new CliStdioTransport({
    allowedLaunches: [LAUNCH],
    spawn: () => { spawns += 1; return child.asProcess(); },
  });
  const denied = await disabled.invoke(request());
  assert.equal(denied.status, 'failed');
  assert.equal(denied.reasonCode, 'rejected-before-dispatch');
  assert.equal(spawns, 0);
  assert.equal(disabled.snapshot().state, 'disabled');

  assert.throws(() => new CliStdioTransport({
    allowedLaunches: [{ executable: 'cmd.exe', argv: ['/c', 'echo unsafe'] }],
  }), /invalid CLI stdio transport options/);
  assert.throws(() => new CliStdioTransport({ allowedLaunches: [] }), /invalid CLI stdio transport options/);
});

test('CLI stdio transport spawns without shell and returns digest-only output', async () => {
  const child = new FakeChild();
  const { transport, spawns } = transportWith(child);
  const pending = transport.invoke(request());
  assert.equal(spawns.length, 1);
  assert.equal(spawns[0]?.executable, 'node');
  assert.deepEqual(spawns[0]?.argv, ['fixture.mjs', '--safe']);
  assert.equal(spawns[0]?.options.shell, false);
  assert.equal(spawns[0]?.options.windowsHide, true);
  assert.deepEqual(spawns[0]?.options.stdio, ['pipe', 'pipe', 'pipe']);
  assert.deepEqual(spawns[0]?.options.env, {});
  assert.equal(spawns[0]?.options.cwd, 'C:\\fixture');

  child.stdout.emit('data', Buffer.from('SECRET-STDOUT', 'utf8'));
  child.stderr.emit('data', Buffer.from('SECRET-STDERR', 'utf8'));
  child.emit('exit', 0, null);
  const outcome = await pending;
  assert.equal(outcome.status, 'returned');
  assert.equal(outcome.reasonCode, 'returned');
  assert.equal(outcome.exitCode, 0);
  assert.equal(outcome.stdoutBytes, Buffer.byteLength('SECRET-STDOUT'));
  assert.equal(outcome.stderrBytes, Buffer.byteLength('SECRET-STDERR'));
  assert.equal(outcome.stdoutDigest, createHash('sha256').update('SECRET-STDOUT').digest('hex'));
  assert.equal(outcome.stderrDigest, createHash('sha256').update('SECRET-STDERR').digest('hex'));
  assert.equal(outcome.resultBytes, outcome.stdoutBytes + outcome.stderrBytes);
  assert.equal(outcome.observedAt, 200);
  assert.equal(JSON.stringify(outcome).includes('SECRET-STDOUT'), false);
  assert.equal(JSON.stringify(outcome).includes('SECRET-STDERR'), false);
  assert.equal(JSON.stringify(transport.snapshot()).includes('SECRET-STDOUT'), false);
  assert.equal(JSON.stringify(transport.snapshot()).includes('fixture.mjs'), false);
  assert.equal(transport.snapshot().counts.spawns, 1);
  assert.equal(transport.snapshot().counts.processExits, 1);
});

test('CLI stdio transport maps nonzero exit to failed without retry', async () => {
  const child = new FakeChild();
  const { transport, spawns } = transportWith(child);
  const pending = transport.invoke(request());
  child.emit('exit', 7, null);
  const outcome = await pending;
  assert.equal(outcome.status, 'failed');
  assert.equal(outcome.reasonCode, 'tool-failed');
  assert.equal(outcome.exitCode, 7);
  assert.equal(spawns.length, 1);
  assert.equal(child.kills.length, 0);
});

test('CLI stdio transport times out after dispatch as unknown and kills the child', async () => {
  const child = new FakeChild();
  const { transport } = transportWith(child, { timeoutMs: 5 });
  const outcome = await transport.invoke(request({ timeoutMs: 5 }));
  assert.equal(outcome.status, 'unknown');
  assert.equal(outcome.reasonCode, 'timeout');
  assert.equal(child.kills.includes('SIGKILL'), true);
  assert.equal(transport.snapshot().counts.timeouts, 1);
});

test('CLI stdio transport aborts after dispatch as unknown', async () => {
  const child = new FakeChild();
  const { transport } = transportWith(child);
  const controller = new AbortController();
  const pending = transport.invoke(request({ signal: controller.signal }));
  controller.abort();
  const outcome = await pending;
  assert.equal(outcome.status, 'unknown');
  assert.equal(outcome.reasonCode, 'dispatch-unknown');
  assert.equal(child.kills.includes('SIGKILL'), true);
});

test('CLI stdio transport bounds stdout and stderr without exposing bytes', async () => {
  const child = new FakeChild();
  const { transport } = transportWith(child);
  const pending = transport.invoke(request({ maxStdoutBytes: 4, maxStderrBytes: 3 }));
  child.stdout.emit('data', Buffer.from('ABCDE', 'utf8'));
  const outcome = await pending;
  assert.equal(outcome.status, 'unknown');
  assert.equal(outcome.reasonCode, 'transport-error');
  assert.equal(outcome.stdoutBytes, 4);
  assert.equal(transport.snapshot().counts.outputLimits, 1);
  assert.equal(JSON.stringify(outcome).includes('ABCDE'), false);
});

test('CLI stdio transport rejects concurrent calls and launch mismatches without queueing', async () => {
  const child = new FakeChild();
  const { transport, spawns } = transportWith(child);
  const first = transport.invoke(request());
  const second = await transport.invoke(request({ invocationId: `cli-${'2'.repeat(64)}` }));
  assert.equal(second.reasonCode, 'rejected-before-dispatch');
  assert.equal(spawns.length, 1);
  child.emit('exit', 0, null);
  assert.equal((await first).status, 'returned');

  const mismatch = await transport.invoke(request({
    invocationId: `cli-${'3'.repeat(64)}`,
    argv: ['other.mjs'],
  }));
  assert.equal(mismatch.reasonCode, 'rejected-before-dispatch');
  assert.equal(spawns.length, 1);
});

test('CLI stdio transport restores idle when abort listener registration throws', async () => {
  const child = new FakeChild();
  const { transport, spawns } = transportWith(child);
  const signal = {
    aborted: false,
    addEventListener: () => { throw new Error('SECRET-ABORT-LISTENER'); },
    removeEventListener: () => {},
  } as unknown as AbortSignal;
  const first = await transport.invoke(request({ signal }));
  assert.equal(first.reasonCode, 'rejected-before-dispatch');
  assert.equal(spawns.length, 0);
  const second = transport.invoke(request({ invocationId: `cli-${'2'.repeat(64)}` }));
  child.emit('exit', 0, null);
  assert.equal((await second).status, 'returned');
  assert.equal(spawns.length, 1);
});
