import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const script = resolve(import.meta.dirname, '..', 'bench', 'probe-mcp-hybrid-model-ab.mjs');
const evidence = resolve(import.meta.dirname, '..', 'bench', 'evidence', 'mcp-hybrid-model-synthetic-ab');
const evidenceV2 = resolve(import.meta.dirname, '..', 'bench', 'evidence', 'mcp-hybrid-model-synthetic-ab-v2');
const childEnv = (): NodeJS.ProcessEnv => ({ ...process.env, NODE_V8_COVERAGE: '' });

test('MCP hybrid model probe: arguments validate and direct import does not execute', async () => {
  const source = `import { parseArgs } from ${JSON.stringify(new URL('../bench/probe-mcp-hybrid-model-ab.mjs', import.meta.url).href)};
    const defaults = parseArgs([]);
    if (defaults.runs !== 3 || defaults.schemaVersion !== 'v1' || defaults.replayOnly || defaults.offlineOnly || !defaults.outDir) process.exit(2);
    if (parseArgs(['--schema','v2']).schemaVersion !== 'v2') process.exit(3);
    if (!parseArgs(['--replay-only']).replayOnly || !parseArgs(['--offline-only']).offlineOnly) process.exit(4);
    for (const argv of [['--replay-only','--offline-only'], ['--runs','0'], ['--runs','4'], ['--timeout-ms','10'], ['--model',''], ['--schema','v3'], ['--unknown']]) {
      let rejected = false; try { parseArgs(argv); } catch { rejected = true; }
      if (!rejected) process.exit(4);
    }`;
  await execFileAsync(process.execPath, ['--input-type=module', '--eval', source], { timeout: 30_000, env: childEnv() });
});

test('MCP hybrid model probe: saved real-GLM evidence passes zero-network offline replay with negative verdict preserved', async () => {
  const offlineRun = await execFileAsync(process.execPath, [script, '--offline-only', '--out-dir', evidence], { timeout: 30_000, env: childEnv() });
  const offline = JSON.parse(offlineRun.stdout.trim());
  assert.equal(offline.status, 'FAIL');
  assert.equal(offline.modelRequestCount, 0);
  assert.equal(offline.rows, 18);
  assert.equal(offline.assessment.promotionReady, false);
  assert.equal(offline.summary.arms['gui-model'].successes, 6);
  assert.equal(offline.summary.arms['hybrid-model'].successes, 0);
  assert.equal(offline.summary.arms['hybrid-model'].denied, 18);
  assert.equal(offline.summary.arms['hybrid-model'].mcpArgumentAccuracy, 0.25);

  const replayRun = await execFileAsync(process.execPath, [script, '--replay-only', '--out-dir', evidence], { timeout: 30_000, env: childEnv() });
  const replay = JSON.parse(replayRun.stdout.trim());
  assert.equal(replay.status, 'FAIL');
  assert.equal(replay.replayMatches, true);
  assert.equal(replay.modelRequestCount, 0);
  assert.equal(replay.evidenceDigest, offline.evidenceDigest);
  assert.equal(replay.replayDigest, offline.replayDigest);
});

test('MCP hybrid model probe: saved real-GLM v2 evidence passes zero-network offline replay with positive verdict preserved', async () => {
  const offlineRun = await execFileAsync(process.execPath, [script, '--schema', 'v2', '--offline-only', '--out-dir', evidenceV2], { timeout: 30_000, env: childEnv() });
  const offline = JSON.parse(offlineRun.stdout.trim());
  assert.equal(offline.status, 'PASS');
  assert.equal(offline.modelRequestCount, 0);
  assert.equal(offline.rows, 18);
  assert.equal(offline.assessment.promotionReady, true);
  assert.equal(offline.summary.arms['gui-model'].successes, 6);
  assert.equal(offline.summary.arms['hybrid-model'].successes, 9);
  assert.equal(offline.summary.arms['hybrid-model'].denied, 0);
  assert.equal(offline.summary.arms['hybrid-model'].mcpArgumentAccuracy, 1);
  assert.equal(offline.evidenceDigest, '2a6a940b2e3abc52b48c71f1a4cf2dd983a3c15066b85f16977c3731e7324637');
  assert.equal(offline.replayDigest, 'f59bb46c1cb5ba8cd4ab71e1d497e8ba8e161e3a834cd203f86aa8c0f3a6028c');

  const replayRun = await execFileAsync(process.execPath, [script, '--schema', 'v2', '--replay-only', '--out-dir', evidenceV2], { timeout: 30_000, env: childEnv() });
  const replay = JSON.parse(replayRun.stdout.trim());
  assert.equal(replay.status, 'PASS');
  assert.equal(replay.replayMatches, true);
  assert.equal(replay.modelRequestCount, 0);
  assert.equal(replay.evidenceDigest, offline.evidenceDigest);
  assert.equal(replay.replayDigest, offline.replayDigest);
});

test('MCP hybrid model probe: evidence and replay tampering fail closed', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'dsh-mcp-hybrid-tamper-'));
  try {
    await cp(evidence, temp, { recursive: true });
    const replay = JSON.parse(await readFile(join(temp, 'replay.json'), 'utf8'));
    replay.records[0].caseId = 'count-to-3';
    await writeFile(join(temp, 'replay.json'), JSON.stringify(replay));
    await assert.rejects(
      execFileAsync(process.execPath, [script, '--replay-only', '--out-dir', temp], { timeout: 30_000, env: childEnv() }),
      /replay records do not match/,
    );
    const runs = JSON.parse(await readFile(join(temp, 'runs.json'), 'utf8'));
    runs.rows[0].secretSafe = false;
    await writeFile(join(temp, 'runs.json'), JSON.stringify(runs));
    await assert.rejects(
      execFileAsync(process.execPath, [script, '--offline-only', '--out-dir', temp], { timeout: 30_000, env: childEnv() }),
      /contradictory row fields/,
    );
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});
