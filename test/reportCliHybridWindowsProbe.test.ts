import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { digest, sha } from './lib/evidenceDigest.ts';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import {
  REPORT_CLI_HYBRID_PROMPT_VERSION,
  choicesFor,
  parseArgs,
} from '../bench/probe-report-cli-hybrid-windows-smoke.mjs';
import {
  REPORT_CLI_HYBRID_ARMS,
  REPORT_CLI_HYBRID_CASES,
  reportCliHybridCaseDefinition,
  reportCliHybridEvidenceDigest,
  reportCliHybridExpectedActions,
  reportCliHybridExpectedTruth,
  reportCliHybridFileTruth,
  reportCliHybridReplayDigest,
  reportCliHybridReplayRecords,
  type ReportCliHybridAction,
  type ReportCliHybridEvidenceRow,
} from '../bench/reportCliHybridWindowsBenchmarkCore.mjs';

const execFileAsync = promisify(execFile);
const script = resolve(import.meta.dirname, '..', 'bench', 'probe-report-cli-hybrid-windows-smoke.mjs');
const childEnv = (): NodeJS.ProcessEnv => ({ ...process.env, NODE_V8_COVERAGE: '' });
function makeRows(): ReportCliHybridEvidenceRow[] {
  const output: ReportCliHybridEvidenceRow[] = [];
  for (const caseId of REPORT_CLI_HYBRID_CASES) {
    const definition = reportCliHybridCaseDefinition(caseId);
    for (const arm of REPORT_CLI_HYBRID_ARMS) {
      const expected = reportCliHybridExpectedActions(caseId, arm as 'gui-model' | 'gui-cli-model');
      const actions: ReportCliHybridAction[] = expected.map((item, index) => ({
        kind: item.kind, choiceId: item.choiceId, outcome: 'progress', effect: item.effect,
        toolId: item.toolId ?? null, textDigest: item.textDigest ?? null, keys: item.keys ?? null,
        physicalDispatches: item.physicalDispatches ?? 1,
        macroDigest: item.kind === 'macro' ? sha(`macro-${caseId}-${arm}-${index}`) : null,
      }));
      const requests = actions.map((action, index) => ({
        requestSha256: sha(`request-${caseId}-${arm}-${index}`), promptSha256: sha(`prompt-${caseId}-${arm}-${index}`),
        catalogSha256: sha(`catalog-${caseId}-${arm}-${index}`), model: 'fake-model', temperature: 0, maxTokens: 1024,
        cacheHit: false, replySha256: sha(`reply-${caseId}-${arm}-${index}`), replyBytes: 100,
        choiceId: action.choiceId, argumentDigest: null,
        promptTokens: 100, completionTokens: 20, latencyMs: 10, ok: true, imageByteDrift: false, imageIdentityDrift: false,
      }));
      const cliActions = actions.filter(action => action.kind === 'cli_invoke');
      const guiActions = actions.filter(action => action.kind !== 'cli_invoke');
      const after = reportCliHybridExpectedTruth(caseId, arm as 'gui-model' | 'gui-cli-model');
      output.push({
        caseId, run: 1, arm: arm as 'gui-model' | 'gui-cli-model', model: 'fake-model', promptVersion: REPORT_CLI_HYBRID_PROMPT_VERSION,
        catalogSha256: sha(`catalog-${caseId}-${arm}`), steps: actions.length, phase: 'achieved', achieved: true, finalStateStatus: 'pass',
        actions,
        cliCalls: cliActions.map((action, index) => ({
          toolId: action.toolId!, status: 'verified', dispatched: true, argumentCorrect: true, reasonCodes: ['verified'],
          observationDigest: sha(`observation-${caseId}-${arm}-${index}`), invocationId: `cli-${sha(`invocation-${caseId}-${arm}-${index}`)}`,
        })),
        guiCalls: guiActions.map(action => ({ choiceId: action.choiceId!, outcome: action.outcome, physicalDispatches: action.physicalDispatches })),
        modelRequests: requests.length, canonicalRequests: requests.length, cacheHits: 0,
        promptTokens: requests.reduce((sum, item) => sum + item.promptTokens, 0),
        completionTokens: requests.reduce((sum, item) => sum + item.completionTokens, 0),
        latencyMs: requests.reduce((sum, item) => sum + item.latencyMs, 0), requests,
        fixture: { before: reportCliHybridFileTruth(definition.initialText), after, stateDigest: digest(after) },
        uiaChecks: { textMatches: true, titleClean: true },
        staleBuffer: { hostMutated: definition.hostMutation !== null, staleBeforeReload: definition.hostMutation !== null, reloadObserved: actions.some(action => action.kind === 'macro') },
        cleanup: { notepadExited: true, cliChildExited: true, backendStopped: true, residualNotepadProcesses: 0, fetchRestored: true, tempRemoved: true },
        secretSafe: true, networkRequests: 0,
      });
    }
  }
  return output;
}

async function writeEvidence(dir: string): Promise<ReportCliHybridEvidenceRow[]> {
  const rows = makeRows();
  await writeFile(join(dir, 'runs.json'), JSON.stringify({
    model: 'fake-model', runs: 1, rows,
    evidenceDigest: reportCliHybridEvidenceDigest(rows), replayDigest: reportCliHybridReplayDigest(rows),
  }));
  await writeFile(join(dir, 'replay.json'), JSON.stringify({ digest: reportCliHybridReplayDigest(rows), records: reportCliHybridReplayRecords(rows) }));
  return rows;
}

test('Notepad report CLI hybrid probe parses bounded arguments and keeps hybrid-v3', () => {
  const defaults = parseArgs([]);
  assert.equal(defaults.runs, 1);
  assert.equal(defaults.model, 'glm-4v-flash');
  assert.equal(defaults.replayOnly, false);
  assert.equal(defaults.offlineOnly, false);
  assert.equal(REPORT_CLI_HYBRID_PROMPT_VERSION, 'hybrid-v3');
  assert.equal(parseArgs(['--runs', '3', '--model', 'glm-4v-flash', '--timeout-ms', '5000']).runs, 3);
  for (const argv of [['--replay-only', '--offline-only'], ['--runs', '0'], ['--runs', '4'], ['--timeout-ms', '10'], ['--model', ''], ['--unknown']]) {
    assert.throws(() => parseArgs(argv));
  }
});

test('Notepad report CLI hybrid catalog exposes only the current host-owned stage', () => {
  const definition = reportCliHybridCaseDefinition('normalize-finalize');
  assert.deepEqual(choicesFor({ definition, arm: 'gui-model', reloadSkillId: 1, typeSkillId: 2 }).map(item => item.id), ['gui:macro:type-report']);
  assert.deepEqual(choicesFor({ definition, arm: 'gui-model', reloadSkillId: 1, typeSkillId: 2, history: [{ action: { kind: 'macro', payload: { skillId: 2 } }, outcome: 'progress' }] }).map(item => item.id), ['gui:hotkey:save']);
  assert.deepEqual(choicesFor({ definition, arm: 'gui-cli-model', reloadSkillId: 1, typeSkillId: 2 }).map(item => item.id), ['cli:normalize']);
  assert.deepEqual(choicesFor({ definition, arm: 'gui-cli-model', reloadSkillId: 1, typeSkillId: 2, history: [{ action: { kind: 'cli_invoke', payload: { toolId: 'report.normalize' } }, outcome: 'progress' }] }).map(item => item.id), ['cli:set-status']);
  assert.deepEqual(choicesFor({ definition, arm: 'gui-cli-model', reloadSkillId: 1, typeSkillId: 2, history: [
    { action: { kind: 'cli_invoke', payload: { toolId: 'report.normalize' } }, outcome: 'progress' },
    { action: { kind: 'cli_invoke', payload: { toolId: 'report.finalize' } }, outcome: 'progress' },
  ] }).map(item => item.id), ['gui:macro:reload']);
  assert.deepEqual(choicesFor({ definition: reportCliHybridCaseDefinition('stale-buffer-reload'), arm: 'gui-model', reloadSkillId: 1, typeSkillId: 2 }).map(item => item.id), ['gui:macro:reload']);
});

test('Notepad report CLI hybrid probe validates zero-network offline evidence and ordered replay', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-report-cli-hybrid-probe-test-'));
  try {
    await writeEvidence(dir);
    const offlineRun = await execFileAsync(process.execPath, [script, '--offline-only', '--out-dir', dir], { timeout: 30_000, env: childEnv() });
    const offline = JSON.parse(offlineRun.stdout.trim());
    assert.equal(offline.status, 'PASS');
    assert.equal(offline.requestCount, 0);
    assert.equal(offline.rows, 4);
    assert.equal(offline.promotionReady, false);
    assert.equal(offline.summaries['gui-model'].successes, 2);
    assert.equal(offline.summaries['gui-cli-model'].successes, 2);
    const replayRun = await execFileAsync(process.execPath, [script, '--replay-only', '--out-dir', dir], { timeout: 30_000, env: childEnv() });
    const replay = JSON.parse(replayRun.stdout.trim());
    assert.equal(replay.status, 'PASS');
    assert.equal(replay.requestCount, 0);
    assert.equal(replay.replayMatches, true);
    assert.equal(replay.evidenceDigest, offline.evidenceDigest);
    assert.equal(replay.replayDigest, offline.replayDigest);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('Notepad report CLI hybrid probe rejects evidence and replay tampering', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-report-cli-hybrid-probe-tamper-'));
  try {
    const rows = await writeEvidence(dir);
    const replay = JSON.parse(await readFile(join(dir, 'replay.json'), 'utf8'));
    replay.records[0].caseId = 'stale-buffer-reload';
    await writeFile(join(dir, 'replay.json'), JSON.stringify(replay));
    await assert.rejects(execFileAsync(process.execPath, [script, '--replay-only', '--out-dir', dir], { timeout: 30_000, env: childEnv() }), /replay records do not match/);
    rows[0]!.secretSafe = false as unknown as true;
    const payload = JSON.parse(await readFile(join(dir, 'runs.json'), 'utf8'));
    payload.rows = rows;
    await writeFile(join(dir, 'runs.json'), JSON.stringify(payload));
    await assert.rejects(execFileAsync(process.execPath, [script, '--offline-only', '--out-dir', dir], { timeout: 30_000, env: childEnv() }), /contradictory row fields/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
