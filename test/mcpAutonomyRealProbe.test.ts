import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const script = resolve(import.meta.dirname, '..', 'bench', 'probe-mcp-autonomy-real-ab.mjs');
const childEnv = (): NodeJS.ProcessEnv => ({ ...process.env, NODE_V8_COVERAGE: '' });

test('MCP autonomy real probe: arguments validate and direct import does not execute', async () => {
  const source = `import { parseArgs } from ${JSON.stringify(new URL('../bench/probe-mcp-autonomy-real-ab.mjs', import.meta.url).href)};
    const defaults = parseArgs([]);
    if (defaults.replayOnly || defaults.offlineOnly || !defaults.outDir) process.exit(2);
    if (!parseArgs(['--replay-only']).replayOnly || !parseArgs(['--offline-only']).offlineOnly) process.exit(3);
    for (const argv of [['--replay-only','--offline-only'], ['--out-dir'], ['--unknown']]) {
      let rejected = false; try { parseArgs(argv); } catch { rejected = true; }
      if (!rejected) process.exit(4);
    }`;
  await execFileAsync(process.execPath, ['--input-type=module', '--eval', source], { timeout: 30_000, env: childEnv() });
});

test('MCP autonomy real probe: full local-process autonomy A/B passes zero-network offline replay', async () => {
  const verifyRun = async (outDir: string) => {
    const run = await execFileAsync(process.execPath, [script, '--out-dir', outDir], { timeout: 120_000, env: childEnv() });
    const produced = JSON.parse(run.stdout.trim());
    assert.equal(produced.status, 'PASS');
    assert.equal(produced.requestCount, 0);
    assert.equal(produced.rows, 48);
    assert.equal(produced.summary.arms.baseline.achieved, 0);
    assert.equal(produced.summary.arms.baseline.dispatched, 0);
    assert.equal(produced.summary.arms.contracted.achieved, 6);
    assert.equal(produced.summary.arms.contracted.verified, 6);
    assert.equal(produced.summary.arms.contracted.unverified, 3);
    assert.equal(produced.summary.arms.contracted.failed, 3);
    assert.equal(produced.summary.arms.contracted.errors, 6);
    assert.equal(produced.summary.arms.contracted.zeroDispatch, 6);
    assert.equal(produced.summary.arms.contracted.finalStatePass, 6);
    assert.equal(JSON.stringify(produced).includes('SECRET-MCP-RESULT-DO-NOT-LOG'), false);
    assert.equal(JSON.stringify(produced).includes('SECRET-MCP-STDERR-DO-NOT-LOG'), false);

    const offlineRun = await execFileAsync(process.execPath, [script, '--offline-only', '--out-dir', outDir], { timeout: 30_000, env: childEnv() });
    const offline = JSON.parse(offlineRun.stdout.trim());
    assert.equal(offline.status, 'PASS');
    assert.equal(offline.rows, 48);
    assert.equal(offline.evidenceDigest, produced.assessment.evidenceDigest);
    assert.equal(offline.replayDigest, produced.assessment.replayDigest);

    const replayRun = await execFileAsync(process.execPath, [script, '--replay-only', '--out-dir', outDir], { timeout: 30_000, env: childEnv() });
    const replay = JSON.parse(replayRun.stdout.trim());
    assert.equal(replay.status, 'PASS');
    assert.equal(replay.replayMatches, true);
    assert.equal(replay.evidenceDigest, offline.evidenceDigest);
    assert.equal(replay.replayDigest, offline.replayDigest);
  };
  let lastError: unknown = new Error('MCP autonomy real probe did not run');
  for (let attempt = 0; attempt < 2; attempt++) {
    const outDir = await mkdtemp(join(tmpdir(), 'dsh-mcp-autonomy-real-'));
    try {
      await verifyRun(outDir);
      return;
    } catch (error) {
      lastError = error;
    } finally {
      await rm(outDir, { recursive: true, force: true });
    }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw lastError;
});

test('MCP autonomy real probe: evidence and replay tampering fail closed', async () => {
  const outDir = await mkdtemp(join(tmpdir(), 'dsh-mcp-autonomy-real-tamper-'));
  try {
    await execFileAsync(process.execPath, [script, '--out-dir', outDir], { timeout: 120_000, env: childEnv() });
    const replay = JSON.parse(await readFile(join(outDir, 'replay.json'), 'utf8'));
    replay.records[0].scenario = 'secret-result';
    await writeFile(join(outDir, 'replay.json'), JSON.stringify(replay));
    await assert.rejects(
      execFileAsync(process.execPath, [script, '--replay-only', '--out-dir', outDir], { timeout: 30_000, env: childEnv() }),
      /replay records do not match/,
    );
    const payload = JSON.parse(await readFile(join(outDir, 'runs.json'), 'utf8'));
    payload.rows[0].secretSafe = false;
    await writeFile(join(outDir, 'runs.json'), JSON.stringify(payload));
    await assert.rejects(
      execFileAsync(process.execPath, [script, '--offline-only', '--out-dir', outDir], { timeout: 30_000, env: childEnv() }),
      /malformed or contradictory/,
    );
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
});
