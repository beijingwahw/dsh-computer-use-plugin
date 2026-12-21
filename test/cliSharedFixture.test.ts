import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const venvPython = resolve(import.meta.dirname, '..', 'python_service', '.venv', 'Scripts', 'python.exe');
const python = [venvPython, process.platform === 'win32' ? 'python' : 'python3', 'python']
  .find(candidate => candidate === venvPython
    ? existsSync(candidate)
    : spawnSync(candidate, ['--version'], { stdio: 'ignore', windowsHide: true }).status === 0);
const guiFixture = resolve(import.meta.dirname, '..', 'bench', 'native-mcp-gui-shared-fixture.py');
const cliFixture = resolve(import.meta.dirname, '..', 'bench', 'native-cli-shared-fixture.mjs');
const childEnv = (): NodeJS.ProcessEnv => ({ ...process.env, NODE_V8_COVERAGE: '' });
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
  try { context = `; context=${JSON.stringify(diagnostic?.())}`; } catch { /* diagnostics must not mask timeout */ }
  throw new Error(`timeout waiting for ${path}; lastValue=${JSON.stringify(lastValue)}; lastError=${String(lastError)}${context}`);
}

test('Windows GUI/CLI fixture converges one locked state and visible label across processes', { skip: process.platform !== 'win32' }, async () => {
  const temp = await mkdtemp(join(tmpdir(), 'dsh-cli-gui-shared-'));
  const metaPath = join(temp, 'meta.json');
  const statePath = join(temp, 'state.json');
  const commandPath = join(temp, 'command.json');
  const stopPath = join(temp, 'stop');
  assert.ok(python, 'Python 3 is required for the GUI/CLI fixture');
  const window = spawn(python, ['-u', guiFixture, metaPath, statePath, commandPath, stopPath], {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: childEnv(),
  });
  let windowStderr = '';
  window.stderr.on('data', chunk => { windowStderr = (windowStderr + chunk.toString()).slice(-4_000); });
  const diagnostic = () => ({
    windowExitCode: window.exitCode,
    windowSignalCode: window.signalCode,
    windowStderr,
    lockExists: existsSync(`${statePath}.lock`),
  });
  try {
    await waitFor(metaPath, value => typeof value.target_id === 'string', 10_000, diagnostic);
    await waitFor(statePath, state => state.visibleLabel === 'COUNT 0', 10_000, diagnostic);

    await execFileAsync(process.execPath, [cliFixture, statePath, 'increment-by', '2'], { timeout: 10_000, env: childEnv() });
    await waitFor(statePath, state => state.count === 2 && state.revision === 1
      && state.lastTool === 'cli.increment_by' && state.lastSource === 'cli' && state.visibleLabel === 'COUNT 2', 10_000, diagnostic);

    await execFileAsync(process.execPath, [cliFixture, statePath, 'zero'], { timeout: 10_000, env: childEnv() });
    await waitFor(statePath, state => state.count === 0 && state.revision === 2
      && state.lastTool === 'cli.zero' && state.lastSource === 'cli' && state.visibleLabel === 'COUNT 0'
      // The label is written before the GUI writer releases the lock.
      && !existsSync(`${statePath}.lock`), 10_000, diagnostic);
    assert.deepEqual(JSON.parse(await readFile(statePath, 'utf8')).events, ['cli.increment_by', 'cli.zero']);
    assert.equal(existsSync(`${statePath}.lock`), false);
  } finally {
    await writeFile(stopPath, 'stop');
    await Promise.race([
      new Promise(resolveExit => window.once('exit', resolveExit)),
      sleep(3_000).then(() => { if (window.exitCode === null) window.kill(); }),
    ]);
    await rm(temp, { recursive: true, force: true });
  }
});
