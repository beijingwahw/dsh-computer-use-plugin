import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { verifyBehaviorNarrative } from '../src/autonomy/behaviorNarrative.ts';
import {
  LONG_HORIZON_MULTI_ARMS,
  LONG_HORIZON_MULTI_CASE_IDS,
  LONG_HORIZON_MULTI_FAMILY,
  expectedLongHorizonMultiCaseResult,
  getLongHorizonMultiCaseDefinition,
  longHorizonMultiCaseEvidenceDigest,
  longHorizonMultiCaseResultSha256,
  type LongHorizonMultiCaseRow,
} from '../bench/longHorizonMultiCaseCore.mjs';

const execFileAsync = promisify(execFile);
const probePath = resolve(import.meta.dirname, '..', 'bench', 'probe-harness-evolution-multi-case-replay.mjs');
const probeUrl = pathToFileURL(probePath).href;
const childEnv = (): NodeJS.ProcessEnv => ({ ...process.env, NODE_V8_COVERAGE: '' });
const hex = (value: number) => value.toString(16).padStart(2, '0').repeat(32).slice(0, 64);

async function runModule(source: string): Promise<any> {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-harness-multi-helper-'));
  try {
    const script = join(dir, 'probe-test.mjs');
    await writeFile(script, source);
    const { stdout } = await execFileAsync(process.execPath, [script], {
      timeout: 30_000,
      maxBuffer: 1024 * 1024,
      env: childEnv(),
    });
    return JSON.parse(stdout.trim());
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function request(index: number) {
  return {
    width: 1000 - index,
    height: 700 - index,
    tokens: 200,
    imageSha256: hex(index + 1),
    promptSha256: hex(index + 5),
    requestSha256: hex(index + 9),
    cacheHit: false,
  };
}

function sourceRows(): LongHorizonMultiCaseRow[] {
  const rows: LongHorizonMultiCaseRow[] = [];
  for (let run = 1; run <= 3; run++) {
    for (const caseId of LONG_HORIZON_MULTI_CASE_IDS) {
      const definition = getLongHorizonMultiCaseDefinition(caseId);
      for (const arm of LONG_HORIZON_MULTI_ARMS) {
        const ok = arm === 'stage-aware';
        const actions = Array.from({ length: 8 }, (_, index) => ({
          kind: index % 2 === 0 ? 'type' : 'click',
          label: index % 2 === 0 ? 'NAME' : 'NEXT STEP',
          outcome: ok ? 'progress' : 'no_effect',
        }));
        rows.push({
          caseId,
          family: LONG_HORIZON_MULTI_FAMILY,
          run,
          arm,
          ok,
          stepCount: actions.length,
          requestFailures: 0,
          actions,
          requests: [request(1), request(2), request(3), request(4)],
          semanticUpdate: { applied: true, observedAtStep: 2 },
          recoveredStages: ok ? [...definition.recoveryStageIds] : [],
          repeatedCompletedStage: false,
          finalState: {
            status: ok ? 'pass' : 'error',
            ...(ok ? { partialScore: { passed: 3, total: 3, score: 1 } } : {}),
          },
          fixture: ok
            ? { stage: 3, ...expectedLongHorizonMultiCaseResult(caseId), resultSha256: longHorizonMultiCaseResultSha256(caseId) }
            : { stage: 3, name: 'ALPHA', amount: '100', saved: true, resultSha256: hex(99) },
          cleanup: {
            fixtureExited: true,
            residualFixtureWindows: 0,
            backendStopped: true,
            fetchRestored: true,
            tempRemoved: true,
          },
        });
      }
    }
  }
  return rows;
}

test('harness evolution multi-case replay: arguments and narrative normalization are deterministic', async () => {
  const result = await runModule(`
    import { parseArgs, narrativeFromRow, evidenceFromRow } from ${JSON.stringify(probeUrl)};
    const errors = [];
    for (const argv of [['--replay-only','--offline-only'], ['--source'], ['--unknown']]) {
      try { parseArgs(argv); } catch (error) { errors.push(String(error.message)); }
    }
    const row = {
      caseId: 'synthetic', run: 1, arm: 'baseline', ok: false, stepCount: 2,
      requests: [{ tokens: 5 }, { tokens: 7 }],
      actions: [
        { kind: 'click', label: 'BACK', outcome: 'no_effect' },
        { kind: 'type', label: 'NAME', outcome: 'progress' },
      ],
      finalState: { status: 'error' },
    };
    console.log(JSON.stringify({ errors, narrative: narrativeFromRow(row), evidence: evidenceFromRow(row) }));
  `);
  assert.equal(result.errors.length, 3);
  assert.match(result.errors[0], /mutually exclusive/);
  assert.match(result.errors[1], /requires a path/);
  assert.match(result.errors[2], /unknown argument/);
  assert.equal(verifyBehaviorNarrative(result.narrative), true);
  assert.deepEqual(result.narrative.actions.map((action: any) => action.effect), ['no-change', 'observed-change']);
  assert.ok(result.narrative.actions.every((action: any) => action.physicalDispatches === null));
  assert.equal(result.narrative.durationMs, 0);
  assert.equal(result.evidence.cost.tokens, 12);
  assert.equal(result.evidence.success, false);
});

test('harness evolution multi-case replay: offline CLI evaluates held-out tasks and replay matches', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-harness-multi-cli-'));
  try {
    const rows = sourceRows();
    const source = join(dir, 'source.json');
    const out = join(dir, 'out');
    await writeFile(source, JSON.stringify({
      evidenceDigest: longHorizonMultiCaseEvidenceDigest(rows),
      model: 'synthetic',
      runs: 3,
      arms: [...LONG_HORIZON_MULTI_ARMS],
      caseIds: [...LONG_HORIZON_MULTI_CASE_IDS],
      rows,
    }));
    await execFileAsync(process.execPath, [probePath, '--offline-only', '--source', source, '--out-dir', out], {
      timeout: 30_000,
      env: childEnv(),
    });
    const summary = JSON.parse(await readFile(join(out, 'summary.json'), 'utf8'));
    assert.equal(summary.status, 'PASS');
    assert.equal(summary.requestCount, 0);
    assert.equal(summary.sourceRuns, 3);
    assert.equal(summary.evaluation.heldOut, true);
    assert.equal(summary.evaluation.verdict, 'pass');
    assert.equal(summary.assessment.promotionReady, true);
    assert.equal(summary.boundaries.physicalDispatch, false);
    await execFileAsync(process.execPath, [probePath, '--replay-only', '--out-dir', out], {
      timeout: 30_000,
      env: childEnv(),
    });
    const replay = JSON.parse(await readFile(join(out, 'summary-replay.json'), 'utf8'));
    assert.equal(replay.replayMatches, true);
    assert.equal(replay.requestCount, 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
