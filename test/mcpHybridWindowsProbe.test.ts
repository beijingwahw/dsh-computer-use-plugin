import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const script = resolve(import.meta.dirname, '..', 'bench', 'probe-mcp-hybrid-windows-ab.mjs');
const evidence = resolve(import.meta.dirname, '..', 'bench', 'evidence', 'mcp-hybrid-windows-shared-state-smoke-hybrid-v3-local-grounding');
const childEnv = (): NodeJS.ProcessEnv => ({ ...process.env, NODE_V8_COVERAGE: '' });

test('Windows GUI/MCP hybrid probe: arguments validate and direct import does not execute', async () => {
  const source = `import { parseArgs } from ${JSON.stringify(new URL('../bench/probe-mcp-hybrid-windows-ab.mjs', import.meta.url).href)};
    const defaults = parseArgs([]);
    if (defaults.runs !== 3 || defaults.model !== 'glm-4v-flash' || defaults.smoke || defaults.smokeCaseId !== 'count-to-2' || defaults.replayOnly || defaults.offlineOnly || !defaults.outDir) process.exit(2);
    if (!parseArgs(['--smoke']).smoke || parseArgs(['--smoke','--smoke-case','count-to-3']).smokeCaseId !== 'count-to-3' || !parseArgs(['--replay-only']).replayOnly || !parseArgs(['--offline-only']).offlineOnly) process.exit(3);
    for (const argv of [['--replay-only','--offline-only'], ['--runs','0'], ['--runs','4'], ['--timeout-ms','10'], ['--model',''], ['--smoke-case','unknown'], ['--unknown']]) {
      let rejected = false; try { parseArgs(argv); } catch { rejected = true; }
      if (!rejected) process.exit(4);
    }`;
  await execFileAsync(process.execPath, ['--input-type=module', '--eval', source], { timeout: 30_000, env: childEnv() });
});

test('Windows GUI/MCP hybrid probe: uses hybrid-v3 and exact UIA local grounding sufficiency', async () => {
  const source = `import { WINDOWS_PROBE_PROMPT_VERSION, WINDOWS_PROBE_LOCAL_GROUNDING_SUFFICIENCY } from ${JSON.stringify(new URL('../bench/probe-mcp-hybrid-windows-ab.mjs', import.meta.url).href)};
    if (WINDOWS_PROBE_PROMPT_VERSION !== 'hybrid-v3' || WINDOWS_PROBE_LOCAL_GROUNDING_SUFFICIENCY !== true) process.exit(2);`;
  await execFileAsync(process.execPath, ['--input-type=module', '--eval', source], { timeout: 30_000, env: childEnv() });
});

test('Windows GUI/MCP hybrid probe: fixture UIA text projects current count with pixel geometry', async () => {
  const source = `import { projectFixtureUiaWords } from ${JSON.stringify(new URL('../bench/probe-mcp-hybrid-windows-ab.mjs', import.meta.url).href)};
    const size = { width: 1920, height: 1080 };
    const words = projectFixtureUiaWords({ elements: [
      { role: 'button', name: '+1', rect: { x: 0.1, y: 0.2, width: 0.1, height: 0.1 } },
      { role: 'text', name: 'COUNT 2', rect: { x: 0.2, y: 0.3, width: 0.2, height: 0.1 } },
    ] }, size);
    if (words.length !== 1 || words[0].label !== 'COUNT 2' || words[0].bbox.x0 !== 384 || words[0].bbox.y0 !== 324 || words[0].bbox.x1 !== 768 || words[0].bbox.y1 !== 432) process.exit(2);
    if (projectFixtureUiaWords({ elements: [{ role: 'button', name: 'COUNT 2', rect: { x: 0, y: 0, width: 1, height: 1 } }] }, size).length !== 0) process.exit(3);
    if (projectFixtureUiaWords({ elements: [{ role: 'text', name: 'COUNT 2', rect: { x: 0, y: 0, width: 0, height: 1 } }] }, size).length !== 0) process.exit(4);`;
  await execFileAsync(process.execPath, ['--input-type=module', '--eval', source], { timeout: 30_000, env: childEnv() });
});

test('Windows GUI/MCP hybrid probe: exact foreground handoff is independently verified and bounded', async () => {
  const source = `import { ensureFixtureForeground } from ${JSON.stringify(new URL('../bench/probe-mcp-hybrid-windows-ab.mjs', import.meta.url).href)};
    let foreground = 'other';
    let switches = 0;
    const system = {
      async getForegroundWindowIdentity() { return { windowId: foreground }; },
      async switchWindowById(id) { switches += 1; foreground = id; },
    };
    await ensureFixtureForeground(system, 'win32:target');
    if (switches !== 1) process.exit(2);
    foreground = 'other';
    switches = 0;
    const stuck = {
      async getForegroundWindowIdentity() { return { windowId: 'other' }; },
      async switchWindowById() { switches += 1; },
    };
    let rejected = false;
    try { await ensureFixtureForeground(stuck, 'win32:target'); } catch { rejected = true; }
    if (!rejected || switches !== 5) process.exit(3);`;
  await execFileAsync(process.execPath, ['--input-type=module', '--eval', source], { timeout: 30_000, env: childEnv() });
});

test('Windows GUI/MCP hybrid probe: saved smoke evidence passes zero-network offline replay', async () => {
  const offlineRun = await execFileAsync(process.execPath, [script, '--offline-only', '--out-dir', evidence], { timeout: 30_000, env: childEnv() });
  const offline = JSON.parse(offlineRun.stdout.trim());
  assert.equal(offline.status, 'PASS');
  assert.equal(offline.rows, 2);
  assert.equal(offline.requestCount, 6);
  assert.equal(offline.recordedRequestCount, 6);
  assert.equal(offline.promotionReady, false);
  assert.equal(offline.summary.arms['gui-model'].successes, 1);
  assert.equal(offline.summary.arms['hybrid-model'].successes, 1);
  assert.equal(offline.summary.arms['hybrid-model'].denied, 0);
  assert.equal(offline.summary.arms['hybrid-model'].mcpArgumentAccuracy, 1);
  assert.equal(offline.summary.arms['hybrid-model'].requestFailures, 0);
  assert.equal(offline.summary.arms['gui-model'].requestFailures, 0);
  assert.equal(offline.evidenceDigest, '7430acd2515b39345a4d3e52293210584c204e92c5b1e4df3d6c2034a59361f9');
  assert.equal(offline.replayDigest, '01450784d3b852a52b737107e2942ec930e183a14712715e304d4acabb8da638');

  const replayRun = await execFileAsync(process.execPath, [script, '--replay-only', '--out-dir', evidence], { timeout: 30_000, env: childEnv() });
  const replay = JSON.parse(replayRun.stdout.trim());
  assert.equal(replay.status, 'PASS');
  assert.equal(replay.replayMatches, true);
  assert.equal(replay.evidenceDigest, offline.evidenceDigest);
  assert.equal(replay.replayDigest, offline.replayDigest);
});

test('Windows GUI/MCP hybrid probe: saved smoke evidence and replay tampering fail closed', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'dsh-mcp-hybrid-windows-tamper-'));
  try {
    await cp(evidence, temp, { recursive: true });
    const replay = JSON.parse(await readFile(join(temp, 'replay.json'), 'utf8'));
    replay.records[0].caseId = 'count-to-3';
    await writeFile(join(temp, 'replay.json'), JSON.stringify(replay));
    await assert.rejects(
      execFileAsync(process.execPath, [script, '--replay-only', '--out-dir', temp], { timeout: 30_000, env: childEnv() }),
      /replay records do not match/,
    );
    const payload = JSON.parse(await readFile(join(temp, 'smoke-runs.json'), 'utf8'));
    payload.rows[0].secretSafe = false;
    await writeFile(join(temp, 'smoke-runs.json'), JSON.stringify(payload));
    await assert.rejects(
      execFileAsync(process.execPath, [script, '--offline-only', '--out-dir', temp], { timeout: 30_000, env: childEnv() }),
      /contradictory row fields/,
    );
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});
