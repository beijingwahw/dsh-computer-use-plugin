import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const script = resolve(import.meta.dirname, '..', 'bench', 'probe-mcp-autonomy-execution-ab.mjs');
const childEnv = (): NodeJS.ProcessEnv => ({ ...process.env, NODE_V8_COVERAGE: '' });

test('MCP autonomy probe: arguments validate and direct import does not execute', async () => {
  const source = `import { parseArgs } from ${JSON.stringify(new URL('../bench/probe-mcp-autonomy-execution-ab.mjs', import.meta.url).href)};
    const defaults = parseArgs([]);
    if (defaults.replayOnly || defaults.offlineOnly || !defaults.outDir) process.exit(2);
    if (!parseArgs(['--replay-only']).replayOnly || !parseArgs(['--offline-only']).offlineOnly) process.exit(3);
    for (const argv of [['--replay-only','--offline-only'], ['--out-dir'], ['--unknown']]) {
      let rejected = false; try { parseArgs(argv); } catch { rejected = true; }
      if (!rejected) process.exit(4);
    }`;
  await execFileAsync(process.execPath, ['--input-type=module', '--eval', source], { timeout: 30_000, env: childEnv() });
});

test('MCP autonomy probe: injected paired A/B passes zero-network offline replay', async () => {
  const outDir = await mkdtemp(join(tmpdir(), 'dsh-mcp-autonomy-probe-'));
  try {
    const run = await execFileAsync(process.execPath, [script, '--out-dir', outDir], { timeout: 60_000, env: childEnv() });
    const produced = JSON.parse(run.stdout.trim());
    assert.equal(produced.summary.rows, 48);
    assert.equal(produced.summary.networkRequests, 0);
    assert.equal(produced.summary.requestCount, 0);
    assert.equal(produced.assessment.status, 'PASS');
    assert.equal(produced.assessment.promotionReady, true);
    assert.equal(produced.summary.arms.baseline.dispatched, 0);
    assert.equal(produced.summary.arms.contracted.verified, 3);
    assert.equal(produced.summary.arms.contracted.unverified, 3);
    assert.equal(produced.summary.arms.contracted.errors, 3);
    assert.equal(produced.summary.arms.contracted.zeroDispatch, 15);
    assert.equal(JSON.stringify(produced).includes('SECRET-MCP-AUTONOMY'), false);

    const offlineRun = await execFileAsync(process.execPath, [script, '--offline-only', '--out-dir', outDir], { timeout: 30_000, env: childEnv() });
    const offline = JSON.parse(offlineRun.stdout.trim());
    assert.equal(offline.status, 'PASS');
    assert.equal(offline.summary.rows, 48);
    assert.equal(offline.evidenceDigest, produced.assessment.evidenceDigest);
    assert.equal(offline.replayDigest, produced.assessment.replayDigest);

    const replayRun = await execFileAsync(process.execPath, [script, '--replay-only', '--out-dir', outDir], { timeout: 30_000, env: childEnv() });
    const replay = JSON.parse(replayRun.stdout.trim());
    assert.equal(replay.replayMatches, true);
    assert.equal(replay.evidenceDigest, offline.evidenceDigest);
    assert.equal(replay.replayDigest, offline.replayDigest);
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
});

test('MCP autonomy probe: evidence tampering fails closed', async () => {
  const outDir = await mkdtemp(join(tmpdir(), 'dsh-mcp-autonomy-tamper-'));
  try {
    await execFileAsync(process.execPath, [script, '--out-dir', outDir], { timeout: 60_000, env: childEnv() });
    const payload = JSON.parse(await readFile(join(outDir, 'runs.json'), 'utf8'));
    payload.rows[0].secretSafe = false;
    await writeFile(join(outDir, 'runs.json'), JSON.stringify(payload));
    await assert.rejects(
      execFileAsync(process.execPath, [script, '--offline-only', '--out-dir', outDir], { timeout: 30_000, env: childEnv() }),
      /invalid MCP autonomy evidence/,
    );
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
});
