import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const venvPython = resolve(import.meta.dirname, '..', 'python_service', '.venv', 'Scripts', 'python.exe');
const python = [venvPython, process.platform === 'win32' ? 'python' : 'python3', 'python']
  .find(candidate => candidate === venvPython
    ? existsSync(candidate)
    : spawnSync(candidate, ['--version'], { stdio: 'ignore', windowsHide: true }).status === 0);
const fixture = resolve(import.meta.dirname, '..', 'bench', 'native-mcp-gui-shared-fixture.py');
const mcpFixture = resolve(import.meta.dirname, '..', 'bench', 'native-mcp-stdio-fixture.mjs');
const sleep = (ms: number) => new Promise(resolveSleep => setTimeout(resolveSleep, ms));

async function waitFor(path: string, predicate: (value: any) => boolean, timeoutMs = 10_000, diagnostic?: () => unknown) {
  const deadline = Date.now() + timeoutMs;
  let lastValue: unknown;
  let lastError: unknown;
  while (Date.now() < deadline) {
    try {
      lastValue = JSON.parse(await readFile(path, 'utf8'));
      if (predicate(lastValue)) return lastValue;
    } catch (error) {
      lastError = error;
    }
    await sleep(25);
  }
  let context = '';
  try {
    context = `; context=${JSON.stringify(diagnostic?.())}`;
  } catch { /* diagnostics must not mask the timeout */ }
  throw new Error(`timeout waiting for ${path}; lastValue=${JSON.stringify(lastValue)}; lastError=${String(lastError)}${context}`);
}

function startMcp(statePath: string) {
  const child = spawn(process.execPath, [mcpFixture, statePath], { stdio: ['pipe', 'pipe', 'pipe'] });
  const lines = createInterface({ input: child.stdout });
  const pending = new Map<number, (value: any) => void>();
  lines.on('line', line => {
    try {
      const message = JSON.parse(line);
      if (typeof message.id === 'number' && pending.has(message.id)) {
        pending.get(message.id)!(message);
        pending.delete(message.id);
      }
    } catch { /* fixture protocol is validated by the probe core */ }
  });
  let nextId = 1;
  const call = (method: string, params?: unknown) => new Promise<any>((resolveCall, reject) => {
    const id = nextId++;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`MCP fixture timeout: ${method}`)); }, 5_000);
    pending.set(id, value => { clearTimeout(timer); resolveCall(value); });
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, ...(params === undefined ? {} : { params }) })}\n`);
  });
  return { child, call };
}

test('Windows GUI/MCP fixture converges one locked state and visible label across processes', { skip: process.platform !== 'win32' }, async () => {
  const temp = await mkdtemp(join(tmpdir(), 'dsh-mcp-gui-shared-'));
  const metaPath = join(temp, 'meta.json');
  const statePath = join(temp, 'state.json');
  const commandPath = join(temp, 'command.json');
  const stopPath = join(temp, 'stop');
  assert.ok(python, 'Python 3 is required for the GUI/MCP fixture');
  const window = spawn(python, ['-u', fixture, metaPath, statePath, commandPath, stopPath], { stdio: ['ignore', 'pipe', 'pipe'] });
  let windowStderr = '';
  window.stderr.on('data', chunk => { windowStderr = (windowStderr + chunk.toString()).slice(-4_000); });
  let mcp: ReturnType<typeof startMcp> | null = null;
  try {
    await waitFor(metaPath, value => typeof value.target_id === 'string');
    await waitFor(statePath, state => state.visibleLabel === 'COUNT 0');
    const commandTemp = `${commandPath}.${process.pid}.tmp`;
    await writeFile(commandTemp, JSON.stringify({ command: 'set-count', count: 5 }));
    await rename(commandTemp, commandPath);
    await waitFor(statePath, state => state.count === 5 && state.visibleLabel === 'COUNT 5', 10_000, () => ({
      commandExists: existsSync(commandPath),
      windowExitCode: window.exitCode,
      windowSignalCode: window.signalCode,
      windowStderr,
    }));

    mcp = startMcp(statePath);
    const initialized = await mcp.call('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'fixture-test', version: '1.0.0' } });
    assert.equal(initialized.result.serverInfo.name, 'local-mcp-fixture');
    mcp.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
    const increment = await mcp.call('tools/call', { name: 'fixture.increment_by', arguments: { amount: 2 } });
    assert.equal(increment.result.isError, undefined);
    await waitFor(statePath, state => state.count === 7 && state.revision >= 2 && state.lastSource === 'mcp' && state.visibleLabel === 'COUNT 7');
    const zero = await mcp.call('tools/call', { name: 'fixture.zero', arguments: {} });
    assert.equal(zero.result.isError, undefined);
    // The Win32 fixture publishes visibleLabel inside the critical section,
    // before SetWindowTextW returns. Wait for the writer to release that lock.
    const finalState = await waitFor(statePath, state => state.count === 0 && state.revision === 3
      && state.lastSource === 'mcp' && state.lastTool === 'fixture.zero' && state.visibleLabel === 'COUNT 0'
      && !existsSync(`${statePath}.lock`), 10_000, () => ({
        lockExists: existsSync(`${statePath}.lock`), windowExitCode: window.exitCode, windowStderr,
      }));
    assert.ok(finalState !== null && typeof finalState === 'object' && 'events' in finalState);
    assert.deepEqual(finalState.events, ['host.set-count', 'fixture.increment_by', 'fixture.zero']);
    assert.equal(existsSync(`${statePath}.lock`), false);
  } finally {
    if (mcp) {
      mcp.child.stdin.end();
      mcp.child.kill();
    }
    await writeFile(stopPath, 'stop');
    await Promise.race([
      new Promise(resolveExit => window.once('exit', resolveExit)),
      sleep(3_000).then(() => { if (window.exitCode === null) window.kill(); }),
    ]);
    await rm(temp, { recursive: true, force: true });
  }
});
