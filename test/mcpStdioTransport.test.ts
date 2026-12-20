import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createHash } from 'node:crypto';
import { canonicalJson } from '../src/dialects/canonical.ts';
import {
  McpStdioTransport,
  type McpStdioChild,
  type McpStdioLaunchInput,
  type McpStdioSpawnOptions,
  type McpStdioTransportOptions,
} from '../src/autonomy/mcpStdioTransport.ts';
import type { McpTransportRequest } from '../src/autonomy/mcpInvocationAdapter.ts';

const INVOCATION_ID = `mcp-${'1'.repeat(64)}`;
const LAUNCH: McpStdioLaunchInput = { command: 'fixture-server', args: ['--stdio', '--safe'] };

class FakeChild extends EventEmitter {
  pid = 4321;
  readonly stdout = new EventEmitter();
  readonly stderr = new EventEmitter();
  readonly writes: string[] = [];
  readonly stdin = Object.assign(new EventEmitter(), {
    write: (data: string) => { this.writes.push(data); return true; },
    end: () => undefined,
  });
  kills: NodeJS.Signals[] = [];

  kill(signal?: NodeJS.Signals): boolean {
    this.kills.push(signal ?? 'SIGTERM');
    return true;
  }

  asProcess(): McpStdioChild {
    return this as unknown as McpStdioChild;
  }
}

function transportWith(
  child: FakeChild,
  overrides: Partial<McpStdioTransportOptions> = {},
): { transport: McpStdioTransport; spawns: Array<{ command: string; args: readonly string[]; options: McpStdioSpawnOptions }> } {
  const spawns: Array<{ command: string; args: readonly string[]; options: McpStdioSpawnOptions }> = [];
  const transport = new McpStdioTransport({
    enabled: true,
    serverId: 'fixture',
    launch: LAUNCH,
    allowedLaunches: [LAUNCH],
    spawn: (command, args, options) => {
      spawns.push({ command, args, options });
      return child.asProcess();
    },
    now: () => 200,
    timeoutMs: 100,
    initializeTimeoutMs: 100,
    ...overrides,
  });
  return { transport, spawns };
}

function request(overrides: Partial<McpTransportRequest> = {}): McpTransportRequest {
  return {
    invocationId: INVOCATION_ID,
    serverId: 'fixture',
    toolId: 'fixture.read',
    arguments: { query: 'SECRET-QUERY' },
    timeoutMs: 100,
    signal: new AbortController().signal,
    ...overrides,
  };
}

function sendJson(child: FakeChild, value: unknown): void {
  child.stdout.emit('data', Buffer.from(`${JSON.stringify(value)}\n`, 'utf8'));
}

function initializeResponse(id: number | string = 1) {
  return {
    jsonrpc: '2.0', id,
    result: {
      protocolVersion: '2025-06-18',
      capabilities: {},
      serverInfo: { name: 'SECRET-SERVER', version: '1.0.0' },
    },
  };
}

async function completeInitialization(child: FakeChild): Promise<void> {
  sendJson(child, initializeResponse());
  await new Promise<void>(resolve => setImmediate(resolve));
}

test('MCP stdio transport is default-off and rejects invalid launch configuration', async () => {
  let spawns = 0;
  const child = new FakeChild();
  const disabled = new McpStdioTransport({
    serverId: 'fixture',
    launch: LAUNCH,
    allowedLaunches: [LAUNCH],
    spawn: () => { spawns += 1; return child.asProcess(); },
  });
  const denied = await disabled.invoke(request());
  assert.equal(denied.status, 'failed');
  assert.equal(denied.reasonCode, 'rejected-before-dispatch');
  assert.equal(spawns, 0);
  assert.equal(disabled.snapshot().state, 'disabled');

  assert.throws(() => new McpStdioTransport({
    serverId: 'fixture',
    launch: { command: 'cmd.exe', args: ['/c', 'echo unsafe'] },
    allowedLaunches: [{ command: 'cmd.exe', args: ['/c', 'echo unsafe'] }],
  }), /invalid MCP stdio transport options/);
  assert.throws(() => new McpStdioTransport({
    serverId: 'fixture',
    launch: LAUNCH,
    allowedLaunches: [{ command: 'other-server', args: ['--stdio', '--safe'] }],
  }), /invalid MCP stdio transport options/);
});

test('MCP stdio transport initializes, frames tool calls and returns digest-only results', async () => {
  const child = new FakeChild();
  const { transport, spawns } = transportWith(child);
  const pending = transport.invoke(request());

  assert.equal(spawns.length, 1);
  assert.equal(spawns[0]?.command, 'fixture-server');
  assert.deepEqual(spawns[0]?.args, ['--stdio', '--safe']);
  assert.equal(spawns[0]?.options.shell, false);
  assert.equal(spawns[0]?.options.windowsHide, true);
  assert.deepEqual(spawns[0]?.options.stdio, ['pipe', 'pipe', 'pipe']);
  assert.deepEqual(spawns[0]?.options.env, {});

  const initLine = child.writes[0]!;
  const initMessage = JSON.parse(initLine.trim());
  assert.equal(initMessage.jsonrpc, '2.0');
  assert.equal(initMessage.id, 1);
  assert.equal(initMessage.method, 'initialize');
  assert.equal(initMessage.params.protocolVersion, '2025-06-18');
  assert.equal(initMessage.params.clientInfo.name, 'dsh-computer-use-plugin');

  const initialized = initializeResponse();
  const encoded = JSON.stringify(initialized);
  child.stdout.emit('data', Buffer.from(encoded.slice(0, 17), 'utf8'));
  child.stdout.emit('data', Buffer.from(`${encoded.slice(17)}\r\n`, 'utf8'));
  await new Promise<void>(resolve => setImmediate(resolve));

  assert.equal(child.writes.length, 3);
  assert.deepEqual(JSON.parse(child.writes[1]!.trim()), { jsonrpc: '2.0', method: 'notifications/initialized' });
  const toolMessage = JSON.parse(child.writes[2]!.trim());
  assert.equal(toolMessage.id, 2);
  assert.equal(toolMessage.method, 'tools/call');
  assert.equal(toolMessage.params.name, 'fixture.read');
  assert.deepEqual(toolMessage.params.arguments, { query: 'SECRET-QUERY' });

  const result = { content: [{ type: 'text', text: 'SECRET-RESULT' }] };
  sendJson(child, { jsonrpc: '2.0', id: 2, result });
  const outcome = await pending;
  assert.equal(outcome.status, 'returned');
  assert.equal(outcome.reasonCode, 'returned');
  assert.equal(outcome.resultDigest, createHash('sha256').update(canonicalJson(result), 'utf8').digest('hex'));
  assert.equal(outcome.resultBytes, Buffer.byteLength(canonicalJson(result), 'utf8'));
  assert.equal(outcome.revision, outcome.resultDigest);
  assert.equal(outcome.observedAt, 200);

  child.stderr.emit('data', Buffer.from('SECRET-STDERR', 'utf8'));
  const snapshot = transport.snapshot();
  assert.equal(snapshot.secretSafe, true);
  assert.equal(snapshot.state, 'ready');
  assert.equal(snapshot.initialized, true);
  assert.equal(snapshot.protocolVersion, '2025-06-18');
  assert.equal(snapshot.counts.spawns, 1);
  assert.equal(snapshot.counts.initializations, 1);
  assert.equal(snapshot.counts.toolCalls, 1);
  assert.equal(snapshot.counts.stderrBytes, Buffer.byteLength('SECRET-STDERR'));
  assert.equal(JSON.stringify(snapshot).includes('SECRET-QUERY'), false);
  assert.equal(JSON.stringify(snapshot).includes('SECRET-RESULT'), false);
  assert.equal(JSON.stringify(snapshot).includes('SECRET-SERVER'), false);
  assert.equal(JSON.stringify(snapshot).includes('SECRET-STDERR'), false);
  assert.equal(JSON.stringify(snapshot).includes('fixture-server'), false);

  await transport.close();
  assert.equal(snapshot.counts.processExits, 0);
  assert.equal(child.kills.includes('SIGKILL'), true);
});

test('MCP stdio transport keeps tool errors reusable and never retries them', async () => {
  const child = new FakeChild();
  const { transport, spawns } = transportWith(child);
  const first = transport.invoke(request());
  await completeInitialization(child);
  sendJson(child, { jsonrpc: '2.0', id: 2, error: { code: -32603, message: 'SECRET-ERROR' } });
  const failed = await first;
  assert.equal(failed.status, 'failed');
  assert.equal(failed.reasonCode, 'tool-failed');
  assert.equal(transport.snapshot().state, 'ready');
  assert.equal(child.kills.length, 0);

  const second = transport.invoke(request({ invocationId: `mcp-${'2'.repeat(64)}`, arguments: { query: 'second' } }));
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(spawns.length, 1);
  assert.equal(child.writes.filter(line => JSON.parse(line).method === 'tools/call').length, 2);
  sendJson(child, { jsonrpc: '2.0', id: 3, result: { content: [{ type: 'text', text: 'ok' }] } });
  assert.equal((await second).status, 'returned');
});

test('MCP stdio transport rejects concurrent calls without spawning or queueing', async () => {
  const child = new FakeChild();
  const { transport, spawns } = transportWith(child);
  const first = transport.invoke(request());
  const second = await transport.invoke(request({ invocationId: `mcp-${'2'.repeat(64)}` }));
  assert.equal(second.reasonCode, 'rejected-before-dispatch');
  assert.equal(spawns.length, 1);
  assert.equal(child.writes.length, 1);
  await completeInitialization(child);
  sendJson(child, { jsonrpc: '2.0', id: 2, result: { content: [] } });
  assert.equal((await first).status, 'returned');
});

test('MCP stdio transport fails closed on malformed frames and never restarts', async () => {
  const malformedFrames: Array<Buffer | string> = [
    'not-json\n',
    Buffer.from([0xff, 0x0a]),
    JSON.stringify({ jsonrpc: '1.0', id: 1, result: {} }) + '\n',
    JSON.stringify({ jsonrpc: '2.0', id: 99, result: {} }) + '\n',
    JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'server/request' }) + '\n',
  ];
  for (const frame of malformedFrames) {
    const child = new FakeChild();
    const { transport, spawns } = transportWith(child);
    const pending = transport.invoke(request());
    await completeInitialization(child);
    child.stdout.emit('data', frame);
    const outcome = await pending;
    assert.equal(outcome.status, 'unknown');
    assert.equal(outcome.reasonCode, 'malformed-result');
    assert.equal(transport.snapshot().state, 'failed');
    assert.equal(transport.snapshot().failureCode, 'malformed-result');
    assert.equal(transport.snapshot().counts.protocolErrors, 1);
    assert.equal(child.kills.includes('SIGKILL'), true);
    const retry = await transport.invoke(request({ invocationId: `mcp-${'2'.repeat(64)}` }));
    assert.equal(retry.reasonCode, 'rejected-before-dispatch');
    assert.equal(spawns.length, 1);
  }
});

test('MCP stdio transport bounds message size and rejects non-JSON arguments before spawn', async () => {
  const child = new FakeChild();
  const { transport, spawns } = transportWith(child, { maxMessageBytes: 1024 });
  const oversized = await transport.invoke(request({ arguments: { query: 'x'.repeat(2048) } }));
  assert.equal(oversized.reasonCode, 'rejected-before-dispatch');
  assert.equal(spawns.length, 0);

  const cyclic: Record<string, unknown> = {};
  cyclic.self = cyclic;
  const invalid = await transport.invoke(request({ arguments: cyclic }));
  assert.equal(invalid.reasonCode, 'rejected-before-dispatch');
  assert.equal(spawns.length, 0);

  const pending = transport.invoke(request());
  await completeInitialization(child);
  child.stdout.emit('data', Buffer.alloc(1025, 0x61));
  const outcome = await pending;
  assert.equal(outcome.reasonCode, 'malformed-result');
  assert.equal(transport.snapshot().counts.protocolErrors, 1);
});

test('MCP stdio transport handles initialize/tool timeouts and process exit without retry', async () => {
  const initChild = new FakeChild();
  const initTransport = transportWith(initChild, { initializeTimeoutMs: 5 }).transport;
  const initResult = await initTransport.invoke(request());
  assert.equal(initResult.reasonCode, 'rejected-before-dispatch');
  assert.equal(initTransport.snapshot().failureCode, 'timeout');
  assert.equal(initTransport.snapshot().counts.timeouts, 1);
  assert.equal(initChild.kills.includes('SIGKILL'), true);

  const toolChild = new FakeChild();
  const toolTransport = transportWith(toolChild, { timeoutMs: 5 }).transport;
  const toolPending = toolTransport.invoke(request());
  await completeInitialization(toolChild);
  const toolResult = await toolPending;
  assert.equal(toolResult.status, 'unknown');
  assert.equal(toolResult.reasonCode, 'timeout');
  assert.equal(toolTransport.snapshot().counts.toolCalls, 1);
  assert.equal(toolTransport.snapshot().counts.timeouts, 1);

  const exitChild = new FakeChild();
  const exitTransport = transportWith(exitChild).transport;
  const exitPending = exitTransport.invoke(request());
  await completeInitialization(exitChild);
  exitChild.emit('exit', 1, null);
  const exitResult = await exitPending;
  assert.equal(exitResult.reasonCode, 'dispatch-unknown');
  assert.equal(exitTransport.snapshot().counts.processExits, 1);
  assert.equal(exitTransport.snapshot().state, 'failed');
});

test('MCP stdio transport recovers when abort listener registration throws', async () => {
  const child = new FakeChild();
  const { transport, spawns } = transportWith(child);
  const brokenSignal = {
    aborted: false,
    addEventListener: () => { throw new Error('SECRET-ABORT-LISTENER'); },
    removeEventListener: () => undefined,
  } as unknown as AbortSignal;
  const rejected = await transport.invoke(request({ signal: brokenSignal }));
  assert.equal(rejected.reasonCode, 'rejected-before-dispatch');
  assert.equal(transport.snapshot().state, 'idle');
  assert.equal(spawns.length, 0);

  const pending = transport.invoke(request({ invocationId: `mcp-${'2'.repeat(64)}` }));
  await completeInitialization(child);
  sendJson(child, { jsonrpc: '2.0', id: 2, result: { content: [{ type: 'text', text: 'ok' }] } });
  const recovered = await pending;
  assert.equal(recovered.status, 'returned');
  assert.equal(spawns.length, 1);
  assert.equal(transport.snapshot().state, 'ready');
});

test('MCP stdio transport honors abort signals and closes pending work', async () => {
  const child = new FakeChild();
  const { transport } = transportWith(child);
  const controller = new AbortController();
  const pending = transport.invoke(request({ signal: controller.signal }));
  controller.abort();
  const outcome = await pending;
  assert.equal(outcome.reasonCode, 'rejected-before-dispatch');
  assert.equal(transport.snapshot().failureCode, 'rejected-before-dispatch');
  assert.equal(child.kills.includes('SIGKILL'), true);

  const closingChild = new FakeChild();
  const closing = transportWith(closingChild).transport;
  const closingPending = closing.invoke(request());
  await closing.close();
  const closingResult = await closingPending;
  assert.equal(closingResult.reasonCode, 'rejected-before-dispatch');
  assert.equal(closing.snapshot().state, 'closed');
});
