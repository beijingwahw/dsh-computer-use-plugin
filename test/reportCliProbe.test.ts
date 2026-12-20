import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const script = resolve(import.meta.dirname, '..', 'bench', 'probe-report-cli-ab.mjs');
const evidence = resolve(import.meta.dirname, '..', 'bench', 'evidence', 'report-cli-paired-ab');
const childEnv = (): NodeJS.ProcessEnv => ({ ...process.env, NODE_V8_COVERAGE: '' });

test('report CLI probe: arguments validate and direct import does not execute', async () => {
  const source = `import { parseArgs } from ${JSON.stringify(new URL('../bench/probe-report-cli-ab.mjs', import.meta.url).href)};
    if (parseArgs([]).runs !== 3 || !parseArgs(['--replay-only']).replayOnly) process.exit(2);
    for (const argv of [['--runs','0'], ['--replay-only','--offline-only'], ['--out-dir']]) {
      let rejected = false; try { parseArgs(argv); } catch { rejected = true; }
      if (!rejected) process.exit(3);
    }`;
  await execFileAsync(process.execPath, ['--input-type=module', '--eval', source], { timeout: 30_000, env: childEnv() });
});

test('report CLI probe: saved real-process evidence passes zero-network offline replay', async () => {
  const outDir = await mkdtemp(join(tmpdir(), 'dsh-report-cli-offline-'));
  try {
    await copyFile(join(evidence, 'runs.json'), join(outDir, 'runs.json'));
    await copyFile(join(evidence, 'replay.json'), join(outDir, 'replay.json'));
    const offlineRun = await execFileAsync(process.execPath, [script, '--offline-only', '--out-dir', outDir], {
      timeout: 30_000,
      env: childEnv(),
    });
    const offline = JSON.parse(offlineRun.stdout.trim());
    assert.equal(offline.status, 'PASS');
    assert.equal(offline.requestCount, 0);
    assert.equal(offline.rows, 60);
    assert.equal(offline.assessment.blockedObservations, 9);
    assert.equal(offline.assessment.independentVerificationPasses, 12);
    assert.equal(offline.assessment.unknownDispatchPasses, 6);
    assert.equal(offline.assessment.idempotentNoopPasses, 3);
    assert.equal(offline.assessment.topLevelGoalComplete, false);
    const replayRun = await execFileAsync(process.execPath, [script, '--replay-only', '--out-dir', outDir], {
      timeout: 30_000,
      env: childEnv(),
    });
    const replay = JSON.parse(replayRun.stdout.trim());
    assert.equal(replay.status, 'PASS');
    assert.equal(replay.requestCount, 0);
    assert.equal(replay.replayMatches, true);
    assert.equal(replay.evidenceDigest, offline.evidenceDigest);
    assert.equal(replay.replayDigest, offline.replayDigest);
    const saved = JSON.parse(await readFile(join(outDir, 'summary-replay.json'), 'utf8'));
    assert.equal(saved.status, 'PASS');
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
});

test('report CLI probe: replay order and evidence digest tampering fail closed', async () => {
  const outDir = await mkdtemp(join(tmpdir(), 'dsh-report-cli-replay-tamper-'));
  try {
    await copyFile(join(evidence, 'runs.json'), join(outDir, 'runs.json'));
    const replay = JSON.parse(await readFile(join(evidence, 'replay.json'), 'utf8'));
    replay.records[0].toolId = 'report.secret';
    await writeFile(join(outDir, 'replay.json'), JSON.stringify(replay));
    await assert.rejects(
      execFileAsync(process.execPath, [script, '--replay-only', '--out-dir', outDir], { timeout: 30_000, env: childEnv() }),
      /replay records do not match/,
    );
    const payload = JSON.parse(await readFile(join(evidence, 'runs.json'), 'utf8'));
    payload.evidenceDigest = '0'.repeat(64);
    await writeFile(join(outDir, 'runs.json'), JSON.stringify(payload));
    await assert.rejects(
      execFileAsync(process.execPath, [script, '--offline-only', '--out-dir', outDir], { timeout: 30_000, env: childEnv() }),
      /evidence digest mismatch/,
    );
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
});
