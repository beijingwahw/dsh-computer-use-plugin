import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, symlinkSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { canonicalTaskSpecHash } from '../src/benchScience.ts';

const load = (p: string): Promise<any> => import(p);
const benchUrl = (f: string): string => new URL(`../bench/${f}`, import.meta.url).href;
const osworld = await load(benchUrl('osworldEvidence.mjs'));
const analyze = await load(benchUrl('analyzeCore.mjs'));
const roots: string[] = [];
after(() => { for (const root of roots) rmSync(root, { recursive: true, force: true }); });

type StaticService = {
  site: string;
  submodule: string;
  readmeListed: boolean;
  hostnames: string[];
  composeEvidence?: { snapshot: string; labels: Record<string, string>; hostnames: string[] };
};

type StaticRoute = {
  submodule: string;
  commit: string;
  snapshot: string;
  sha256: string;
  hostnames: string[];
};

type FixtureOptions = {
  score?: number;
  status?: 'success' | 'error';
  resultJson?: Record<string, unknown> | null;
  resultTxt?: string | null;
  traj?: Array<Record<string, unknown>> | null;
  error?: string | null;
  summary?: unknown;
  officialLayout?: boolean;
};

function fixture(options: FixtureOptions = {}) {
  const root = mkdtempSync(path.join(tmpdir(), 'osworld-evidence-'));
  roots.push(root);
  const run = path.join(root, 'run');
  const taskDir = options.officialLayout
    ? path.join(run, 'pyautogui', 'screenshot', 'model-a', 'chrome', 'task-001')
    : path.join(run, 'chrome', 'task-001');
  const summaryDir = path.join(run, 'summary');
  mkdirSync(taskDir, { recursive: true });
  mkdirSync(summaryDir, { recursive: true });
  const score = options.score ?? 0.5;
  const status = options.status ?? 'success';
  if (options.resultTxt !== null) writeFileSync(path.join(taskDir, 'result.txt'), options.resultTxt ?? `${score}\n`);
  if (options.resultJson !== null && options.resultJson !== undefined) {
    writeFileSync(path.join(taskDir, 'result.json'), JSON.stringify(options.resultJson));
  }
  if (options.traj !== null && options.traj !== undefined) {
    writeFileSync(path.join(taskDir, 'traj.jsonl'), options.traj.map((row) => JSON.stringify(row)).join('\n') + '\n');
  }
  const entry = {
    application: 'chrome', task_id: 'task-001', status, score,
    timestamp: '2026-11-28 00:00:00',
    ...(status === 'error' && options.error !== null ? { err_message: options.error ?? 'guest setup failed' } : {}),
  };
  const summaryFile = path.join(summaryDir, 'results.json');
  writeFileSync(summaryFile, JSON.stringify(options.summary ?? [entry]));
  return { root, run, taskDir, summaryFile };
}

test('OSWorld evidence: scalar partial score stays exact and step_num deduplicates multi-action turns', () => {
  const f = fixture({ traj: [
    { step_num: 1, action: 'pyautogui.click(1, 2)' },
    { step_num: 1, action: 'pyautogui.write("hello")' },
    { step_num: 2, action: 'ASK_USER', question: 'Which file?', user_answer: 'a.txt' },
  ] });
  const loaded = osworld.loadOsworldSummary(f.summaryFile);
  assert.equal(loaded.kind, 'osworld');
  assert.equal(loaded.suiteName, 'osworld-v2.1');
  assert.equal(loaded.provenance, 'unverified-artifact');
  const raw = loaded.raws[0];
  assert.equal(raw.receipt.pass, false);
  assert.equal(raw.officialScore, 0.5);
  assert.equal(raw.observedSteps, 2);
  assert.equal(raw.observedActions, 3);
  assert.equal(raw.askUserCount, 1);
  assert.equal(raw.resultKind, 'scalar');
  assert.deepEqual(raw.toolCalls, ['python_command', 'python_command', 'ASK_USER']);
  assert.equal(raw.evidenceHashes.trajectory,
    createHash('sha256').update(readFileSync(path.join(f.taskDir, 'traj.jsonl'))).digest('hex'));
});

test('OSWorld evidence: unverified artifacts never claim an official evaluator channel', () => {
  const f = fixture({ score: 1 });
  const loaded = osworld.loadOsworldSummary(f.summaryFile);
  assert.equal(loaded.provenance, 'unverified-artifact');
  assert.equal(loaded.raws[0].evaluationChannel, 'osworld-artifact-evaluator');
  assert.notEqual(loaded.raws[0].evaluationChannel, 'osworld-official-evaluator');
  const view = analyze.buildTaskView(loaded.raws[0]);
  assert.equal(view.evaluationChannel, 'osworld-artifact-evaluator');
  assert.equal(view.taskIdentity, 'chrome/task-001');
});

test('OSWorld evidence: summary must use the canonical summary/results.json layout', () => {
  const f = fixture();
  const nonCanonical = path.join(path.dirname(f.summaryFile), 'other.json');
  writeFileSync(nonCanonical, readFileSync(f.summaryFile));
  assert.throws(() => osworld.loadOsworldSummary(nonCanonical), /canonical|summary[\\/]results\.json/i);
});

test('OSWorld evidence: summary directory alias cannot escape the result root', () => {
  const f = fixture();
  const outside = path.join(f.root, 'outside-summary');
  mkdirSync(outside);
  writeFileSync(path.join(outside, 'results.json'), readFileSync(f.summaryFile));
  rmSync(path.dirname(f.summaryFile), { recursive: true, force: true });
  symlinkSync(outside, path.dirname(f.summaryFile), process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => osworld.loadOsworldSummary(f.summaryFile), /summary.*(?:escape|alias|canonical)|(?:escape|alias|canonical).*summary/i);
});

test('OSWorld evidence: summary hash binds exact raw bytes for every task view', () => {
  const f = fixture();
  const summaryBytes = Buffer.concat([
    Buffer.from('[{"application":"chrome","task_id":"task-001","status":"success","score":0.5,"note":"'),
    Buffer.from([0xff]),
    Buffer.from('"}]'),
  ]);
  writeFileSync(f.summaryFile, summaryBytes);
  const raw = osworld.loadOsworldSummary(f.summaryFile).raws[0];
  assert.equal(raw.evidencePaths.summary, path.join('summary', 'results.json'));
  assert.equal(raw.evidenceHashes.summary, createHash('sha256').update(summaryBytes).digest('hex'));
});

test('OSWorld evidence: artifact hashes cover original bytes even with non-UTF-8 content', () => {
  const f = fixture({ resultJson: { score: 0.5, note: 'x' }, traj: [{ step_num: 1, action: 'WAIT', note: 'x' }] });
  const resultBytes = Buffer.concat([
    Buffer.from('{"score":0.5,"note":"'), Buffer.from([0xff]), Buffer.from('"}'),
  ]);
  const trajectoryBytes = Buffer.concat([
    Buffer.from('{"step_num":1,"action":"WAIT","note":"'), Buffer.from([0xff]), Buffer.from('"}\n'),
  ]);
  writeFileSync(path.join(f.taskDir, 'result.json'), resultBytes);
  writeFileSync(path.join(f.taskDir, 'traj.jsonl'), trajectoryBytes);
  const raw = osworld.loadOsworldSummary(f.summaryFile).raws[0];
  assert.equal(raw.evidenceHashes.resultJson, createHash('sha256').update(resultBytes).digest('hex'));
  assert.equal(raw.evidenceHashes.trajectory, createHash('sha256').update(trajectoryBytes).digest('hex'));
});

test('OSWorld evidence: official action/observation/model result layout is resolved', () => {
  const f = fixture({ officialLayout: true, score: 0.75, traj: [
    { phase_index: 1, step_num: 1, action: 'WAIT' },
  ] });
  const raw = osworld.loadOsworldSummary(f.summaryFile).raws[0];
  assert.equal(raw.officialScore, 0.75);
  assert.equal(raw.observedSteps, 1);
  assert.equal(raw.observedActions, 1);
  assert.equal(raw.evidencePaths.resultTxt,
    path.join('pyautogui', 'screenshot', 'model-a', 'chrome', 'task-001', 'result.txt'));
});

test('OSWorld evidence: ambiguous task identity across official runs is rejected', () => {
  const f = fixture({ officialLayout: true });
  const other = path.join(f.run, 'pyautogui', 'screenshot', 'model-b', 'chrome', 'task-001');
  mkdirSync(other, { recursive: true });
  writeFileSync(path.join(other, 'result.txt'), '0.5\n');
  assert.throws(() => osworld.loadOsworldSummary(f.summaryFile), /ambiguous|multiple|不止一个|歧义/i);
});

test('OSWorld evidence: dict result must agree with summary and scalar; phase-local steps do not collide', () => {
  const f = fixture({
    score: 0.75,
    resultJson: { score: 0.75, evaluator_detail: { matched: 3, total: 4 } },
    traj: [
      { phase_index: 1, step_num: 1, action: { action_type: 'DONE' } },
      { phase_index: 2, step_num: 1, action: { action_type: 'WAIT' } },
    ],
  });
  const raw = osworld.loadOsworldSummary(f.summaryFile).raws[0];
  assert.equal(raw.officialScore, 0.75);
  assert.equal(raw.resultKind, 'dict');
  assert.equal(raw.observedSteps, 2);
  assert.equal(raw.observedActions, 2);
});

test('OSWorld evidence: score disagreement in either official result file is rejected', () => {
  const scalar = fixture({ score: 0.5, resultTxt: '1\n' });
  assert.throws(() => osworld.loadOsworldSummary(scalar.summaryFile), /result\.txt.*score|score.*result\.txt/i);
  const dict = fixture({ score: 0.5, resultJson: { score: 0.25 } });
  assert.throws(() => osworld.loadOsworldSummary(dict.summaryFile), /result\.json.*score|score.*result\.json/i);
  const error = fixture({ status: 'error', score: 0, resultTxt: '1\n' });
  assert.throws(() => osworld.loadOsworldSummary(error.summaryFile), /result\.txt.*score|score.*result\.txt/i);
});

test('OSWorld evidence: result.txt rejects non-decimal numeric spellings', () => {
  for (const resultTxt of ['0x1\n', '0b1\n', '0o1\n']) {
    const f = fixture({ score: 1, resultTxt });
    assert.throws(() => osworld.loadOsworldSummary(f.summaryFile), /scalar score|finite number/i);
  }
  const decimal = fixture({ score: 0.5, resultTxt: '5e-1\n' });
  assert.equal(osworld.loadOsworldSummary(decimal.summaryFile).raws[0].officialScore, 0.5);
});

test('OSWorld evidence: successful summary without result evidence is not accepted', () => {
  const f = fixture({ resultTxt: null, traj: null });
  assert.throws(() => osworld.loadOsworldSummary(f.summaryFile), /result\.txt/);
});

test('OSWorld evidence: duplicate identities and path traversal are rejected before artifact lookup', () => {
  const duplicate = fixture({ summary: [
    { application: 'chrome', task_id: 'task-001', status: 'success', score: 0.5 },
    { application: 'chrome', task_id: 'task-001', status: 'success', score: 0.5 },
  ] });
  assert.throws(() => osworld.loadOsworldSummary(duplicate.summaryFile), /duplicate/i);
  const traversal = fixture({ summary: [
    { application: '../escape', task_id: 'task-001', status: 'success', score: 0.5 },
  ] });
  assert.throws(() => osworld.loadOsworldSummary(traversal.summaryFile), /application|path/i);
});

test('OSWorld evidence: task directory symlink cannot escape the result root', () => {
  const f = fixture();
  const outside = path.join(f.root, 'outside');
  mkdirSync(outside);
  writeFileSync(path.join(outside, 'result.txt'), '0.5\n');
  rmSync(f.taskDir, { recursive: true });
  symlinkSync(outside, f.taskDir, process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => osworld.loadOsworldSummary(f.summaryFile), /escapes run root/i);
});

test('OSWorld evidence: cross-task symlink cannot alias another task identity', () => {
  const f = fixture();
  const sibling = path.join(f.run, 'chrome', 'task-002');
  mkdirSync(sibling);
  writeFileSync(path.join(sibling, 'result.txt'), '0.5\n');
  rmSync(f.taskDir, { recursive: true });
  symlinkSync(sibling, f.taskDir, process.platform === 'win32' ? 'junction' : 'dir');
  writeFileSync(f.summaryFile, JSON.stringify([
    { application: 'chrome', task_id: 'task-001', status: 'success', score: 0.5 },
    { application: 'chrome', task_id: 'task-002', status: 'success', score: 0.5 },
  ]));
  assert.throws(() => osworld.loadOsworldSummary(f.summaryFile), /symbolic link|alias|identity/i);
});

test('OSWorld evidence: artifact path symlink cannot escape its task directory', () => {
  const f = fixture({ resultTxt: null, traj: null });
  const outside = path.join(f.root, 'outside-result');
  mkdirSync(outside);
  writeFileSync(path.join(outside, 'result.txt'), '0.5\n');
  symlinkSync(outside, path.join(f.taskDir, 'result.txt'), process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => osworld.loadOsworldSummary(f.summaryFile), /result\.txt.*escapes task result directory|escapes task result directory.*result\.txt/i);
});

test('OSWorld evidence: absent artifacts do not hide an escaping task directory symlink', () => {
  const f = fixture({ status: 'error', score: 0, resultTxt: null, traj: null });
  const outside = path.join(f.root, 'outside-empty');
  mkdirSync(outside);
  rmSync(f.taskDir, { recursive: true });
  symlinkSync(outside, f.taskDir, process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => osworld.loadOsworldSummary(f.summaryFile), /escapes run root/i);
});

test('OSWorld evidence: malformed trajectory is rejected instead of silently dropping actions', () => {
  const f = fixture();
  writeFileSync(path.join(f.taskDir, 'traj.jsonl'), '{"step_num":1,"action":"WAIT"}\nnot-json\n');
  assert.throws(() => osworld.loadOsworldSummary(f.summaryFile), /traj\.jsonl.*line 2|line 2.*traj\.jsonl/i);
});

test('OSWorld evidence: null phase is single-phase and non-action rows do not consume steps', () => {
  const f = fixture({ traj: [
    { phase_index: null, step_num: 1, model_thought: 'thinking' },
    { phase_index: null, step_num: 1, model_output: { action_type: 'parsing_error' } },
    { phase_index: null, step_num: 1, action: 'WAIT' },
    { phase_index: null, step_num: 2, model_output: { action_type: 'safety_error' } },
  ] });
  const raw = osworld.loadOsworldSummary(f.summaryFile).raws[0];
  assert.equal(raw.observedSteps, 1);
  assert.equal(raw.observedActions, 1);
  const errorsOnly = fixture({ traj: [
    { step_num: 1, model_output: { action_type: 'parsing_error' } },
    { step_num: 1, batch_rejected: true },
  ] });
  const empty = osworld.loadOsworldSummary(errorsOnly.summaryFile).raws[0];
  assert.equal(empty.observedSteps, 0);
  assert.equal(empty.observedActions, 0);
});

test('OSWorld evidence: official error summary preserves zero score and honest missing-step state', () => {
  const f = fixture({ status: 'error', score: 0, resultTxt: null, traj: null, error: 'provider unavailable' });
  const raw = osworld.loadOsworldSummary(f.summaryFile).raws[0];
  assert.equal(raw.receipt.pass, false);
  assert.equal(raw.receipt.harnessError, 'provider unavailable');
  assert.equal(raw.officialScore, 0);
  assert.equal(raw.observedSteps, null);
  assert.equal(raw.observedActions, null);
  const view = analyze.buildTaskView(raw);
  assert.equal(view.steps, null);
  assert.equal(view.actions, null);
  const aggregate = analyze.aggregateViews([view]);
  assert.equal(aggregate.steps.min, null);
  assert.equal(aggregate.steps.mean, null);
});

test('OSWorld evidence: official timeout error row remains importable and marked timed out', () => {
  const message = 'Time limit exceeded in chrome/task-001';
  const f = fixture({ status: 'error', score: 0, resultTxt: null, traj: [{ Error: message }], error: null });
  const raw = osworld.loadOsworldSummary(f.summaryFile).raws[0];
  assert.equal(raw.officialStatus, 'error');
  assert.equal(raw.officialScore, 0);
  assert.equal(raw.observedSteps, 0);
  assert.equal(raw.observedActions, 0);
  assert.equal(raw.receipt.timedOut, true);
  assert.equal(raw.receipt.harnessError, message);
});

test('OSWorld evidence: timeout terminal row must match the exact official task identity', () => {
  for (const message of [
    'Time limit exceeded in ',
    'Time limit exceeded in chrome/another-task',
    'Time limit exceeded in chrome/task-001 ',
    'provider unavailable',
  ]) {
    const f = fixture({ status: 'error', score: 0, resultTxt: null, traj: [{ Error: message }] });
    assert.throws(() => osworld.loadOsworldSummary(f.summaryFile), /terminal Error row|official timeout/i);
  }
});

test('OSWorld evidence: timeout Error rows with extra fields are rejected even with valid step_num', () => {
  for (const row of [
    { Error: 'Time limit exceeded in chrome/task-001', step_num: 1 },
    { Error: 'Time limit exceeded in chrome/task-001', step_num: 1, action: 'WAIT' },
  ]) {
    const f = fixture({ status: 'error', score: 0, resultTxt: null, traj: [row] });
    assert.throws(() => osworld.loadOsworldSummary(f.summaryFile), /terminal Error row|only Error/i);
  }
});

test('OSWorld evidence: timeout terminal row preserves preceding observed actions', () => {
  const f = fixture({
    status: 'error',
    score: 0,
    resultTxt: null,
    traj: [
      { step_num: 1, action: 'WAIT' },
      { step_num: 2, action: 'DONE' },
      { Error: 'Time limit exceeded in chrome/task-001' },
    ],
  });
  const raw = osworld.loadOsworldSummary(f.summaryFile).raws[0];
  assert.equal(raw.observedSteps, 2);
  assert.equal(raw.observedActions, 2);
  assert.equal(raw.receipt.timedOut, true);
});

test('OSWorld evidence: terminal Error rows are rejected for successful or non-terminal trajectories', () => {
  const success = fixture({ traj: [{ Error: 'Time limit exceeded in chrome/task-001' }] });
  assert.throws(() => osworld.loadOsworldSummary(success.summaryFile), /step_num/);
  const nonTerminal = fixture({ status: 'error', score: 0, resultTxt: null, traj: [
    { Error: 'Time limit exceeded in chrome/task-001' },
    { step_num: 1, action: 'WAIT' },
  ] });
  assert.throws(() => osworld.loadOsworldSummary(nonTerminal.summaryFile), /terminal|last/i);
});

test('OSWorld evidence: baseline comparison preserves application/task identity for same task_id', () => {
  const spec = 'a'.repeat(64);
  const raw = (category: string, pass: boolean) => analyze.buildTaskView({
    taskId: 'task-001', taskSpecSha256: spec, category, officialScore: pass ? 1 : 0,
    officialStatus: 'success', evaluationChannel: 'osworld-official-evaluator',
    receipt: { pass, e2: { present: false } },
    histRows: [], events: [], journalRows: [], observedSteps: 1, observedActions: 1,
  });
  const current = analyze.aggregateViews([raw('chrome', false), raw('vlc', true)]);
  const baseline = { aggregate: analyze.aggregateViews([raw('chrome', true), raw('vlc', false)]) };
  const comparison = analyze.compareWithBaselineReport(current, baseline);
  assert.equal(comparison.sharedTasks, 2);
  assert.deepEqual(comparison.regressed, ['chrome/task-001']);
  assert.deepEqual(comparison.improved, ['vlc/task-001']);
});

test('OSWorld evidence: summary specification hashes are validated and preserved for binding', () => {
  const spec = 'b'.repeat(64);
  const f = fixture({ summary: [{
    application: 'chrome', task_id: 'task-001', status: 'success', score: 0.5, taskSpecSha256: spec,
  }] });
  const raw = osworld.loadOsworldSummary(f.summaryFile).raws[0];
  assert.equal(raw.taskSpecSha256, spec);
  assert.equal(analyze.buildTaskView(raw).taskSpecSha256, spec);
  const invalid = fixture({ summary: [{
    application: 'chrome', task_id: 'task-001', status: 'success', score: 0.5, taskSpecSha256: 'not-a-hash',
  }] });
  assert.throws(() => osworld.loadOsworldSummary(invalid.summaryFile), /taskSpecSha256/);
});

test('OSWorld evidence: unbound artifact reports cannot be paired across runs', () => {
  const raw = (pass: boolean) => analyze.buildTaskView({
    taskId: 'task-001', category: 'chrome', officialScore: pass ? 1 : 0,
    officialStatus: 'success', evaluationChannel: 'osworld-artifact-evaluator',
    receipt: { pass, e2: { present: false } },
    histRows: [], events: [], journalRows: [], observedSteps: 1, observedActions: 1,
  });
  assert.throws(() => analyze.compareWithBaselineReport(
    analyze.aggregateViews([raw(false)]),
    { aggregate: analyze.aggregateViews([raw(true)]) },
  ), /taskSpecSha256/);
});

test('OSWorld evidence: explicit action FAIL is counted as a tool error without changing the official score', () => {
  const f = fixture({ score: 1, traj: [{ step_num: 1, action: 'WAIT', info: { fail: true } }] });
  const raw = osworld.loadOsworldSummary(f.summaryFile).raws[0];
  const view = analyze.buildTaskView(raw);
  assert.equal(raw.officialScore, 1);
  assert.equal(raw.histRows.find((row: any) => row.ev === 'result').isError, true);
  assert.equal(view.toolErrors, 1);
});

function driveFixture() {
  const root = mkdtempSync(path.join(tmpdir(), 'drive-evidence-'));
  roots.push(root);
  const suite = path.join(root, 'suite');
  const taskDir = path.join(suite, 't1');
  mkdirSync(taskDir, { recursive: true });
  writeFileSync(path.join(suite, 'summary.json'), JSON.stringify({
    runId: 'run-1', suiteName: 'suite-1',
    tasks: [
      { id: 't1', category: 'chrome', pass: true },
      { id: 't2', category: 'vlc', pass: false },
    ],
  }));
  writeFileSync(path.join(taskDir, 'receipt.json'), JSON.stringify({
    taskId: 't1', pass: true, trajectoryPass: true, timedOut: false, waitedMs: 10,
    retries: [], e2: { present: false },
  }));
  return { root, suite, taskDir };
}

function runDriveAnalysis(suite: string, extraArgs: string[] = []) {
  return spawnSync(process.execPath, [
    fileURLToPath(benchUrl('analyze-run.mjs')), suite,
    `--out=${path.join(suite, 'analysis')}`, '--no-save-baseline', '--no-enrich', '--quiet',
    ...extraArgs,
  ], { encoding: 'utf8' });
}

test('drive evidence: a summary task without its receipt fails closed instead of shrinking the report', () => {
  const f = driveFixture();
  const result = runDriveAnalysis(f.suite);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /t2.*receipt|receipt.*t2/i);
  assert.equal(existsSync(path.join(f.suite, 'analysis', 'report.json')), false);
});

test('drive evidence: 续跑 skippedIds 保留在分母，陈旧通过回执不能冒充本轮结果', () => {
  const f = driveFixture();
  writeFileSync(path.join(f.suite, 'summary.json'), JSON.stringify({
    runId: 'run-2', suiteName: 'suite-1',
    tasks: [{ id: 't1', category: 'chrome', pass: true }],
    skippedIds: ['t2'],
  }));
  const skippedDir = path.join(f.suite, 't2');
  mkdirSync(skippedDir, { recursive: true });
  writeFileSync(path.join(skippedDir, 'receipt.json'), JSON.stringify({ taskId: 't2', pass: true }));
  const result = runDriveAnalysis(f.suite);
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(readFileSync(path.join(f.suite, 'analysis', 'report.json'), 'utf8'));
  assert.equal(report.aggregate.tasks, 2);
  assert.equal(report.aggregate.pass, 1);
  assert.equal(report.aggregate.unknown, 1);
  assert.equal(report.aggregate.passRate, 0.5);
  const skipped = report.aggregate.tasksSummary.find((row: any) => row.taskId === 't2');
  assert.equal(skipped.pass, null);
  assert.equal(skipped.failureCategory, 'unknown');
});

test('drive evidence: suite 全集中的未执行任务进入分母，不因缺回执而消失', () => {
  const f = driveFixture();
  const suiteFile = path.join(f.root, 'suite-full.json');
  const suiteTasks = [
    { id: 't1', category: 'chrome' },
    { id: 't2', category: 'vlc' },
  ];
  writeFileSync(suiteFile, JSON.stringify({ tasks: suiteTasks }));
  writeFileSync(path.join(f.suite, 'summary.json'), JSON.stringify({
    runId: 'run-1', suiteName: 'suite-1', suiteFile,
    tasks: [{ id: 't1', category: 'chrome', pass: true }],
  }));
  const result = runDriveAnalysis(f.suite, [`--suite=${suiteFile}`]);
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(readFileSync(path.join(f.suite, 'analysis', 'report.json'), 'utf8'));
  assert.equal(report.aggregate.tasks, 2);
  assert.equal(report.aggregate.pass, 1);
  assert.equal(report.aggregate.unknown, 1);
  assert.equal(report.aggregate.passRate, 0.5);
  const suiteOnly = report.aggregate.tasksSummary.find((row: any) => row.taskId === 't2');
  assert.equal(suiteOnly.pass, null);
  assert.equal(suiteOnly.taskSpecSha256, canonicalTaskSpecHash(suiteTasks[1]));
});

test('drive evidence: summary 自报哈希必须与声明 suite 的原始任务规范一致', () => {
  const f = driveFixture();
  const secondDir = path.join(f.suite, 't2');
  mkdirSync(secondDir, { recursive: true });
  writeFileSync(path.join(secondDir, 'receipt.json'), JSON.stringify({ taskId: 't2', pass: false }));
  const suiteFile = path.join(f.root, 'suite-hash.json');
  writeFileSync(suiteFile, JSON.stringify({ tasks: [
    { id: 't1', category: 'chrome', prompt: 'actual task' },
    { id: 't2', category: 'vlc' },
  ] }));
  writeFileSync(path.join(f.suite, 'summary.json'), JSON.stringify({
    runId: 'run-1', suiteName: 'suite-1', suiteFile,
    tasks: [
      { id: 't1', category: 'chrome', pass: true, taskSpecSha256: 'a'.repeat(64) },
      { id: 't2', category: 'vlc', pass: false },
    ],
  }));
  const result = runDriveAnalysis(f.suite, [`--suite=${suiteFile}`]);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /taskSpecSha256/i);
  assert.equal(existsSync(path.join(f.suite, 'analysis', 'report.json')), false);
});

test('drive evidence: 编排器在案但无终态的任务仍以 unknown 保留在分母', () => {
  const f = driveFixture();
  writeFileSync(path.join(f.suite, 'summary.json'), JSON.stringify({
    runId: 'run-1', suiteName: 'suite-1',
    tasks: [{ id: 't1', category: 'chrome', pass: true }],
  }));
  writeFileSync(path.join(f.suite, 'orchestrator-state.json'), JSON.stringify({
    tasks: { t2: {} },
  }));
  const result = runDriveAnalysis(f.suite);
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(readFileSync(path.join(f.suite, 'analysis', 'report.json'), 'utf8'));
  assert.equal(report.aggregate.tasks, 2);
  assert.equal(report.aggregate.unknown, 1);
  assert.equal(report.aggregate.tasksSummary.find((row: any) => row.taskId === 't2').pass, null);
});

test('drive evidence: 声明但缺失或畸形的 suite 不得静默缩小任务全集', () => {
  for (const suiteBody of [null, { tasks: [null] }, { tasks: [{ id: 7 }] }, { tasks: {} }]) {
    const f = driveFixture();
    const suiteFile = path.join(f.root, 'suite-declared.json');
    if (suiteBody === null) {
      writeFileSync(path.join(f.suite, 'summary.json'), JSON.stringify({
        runId: 'run-1', suiteName: 'suite-1', suiteFile,
        tasks: [{ id: 't1', category: 'chrome', pass: true }],
      }));
    } else {
      writeFileSync(suiteFile, JSON.stringify(suiteBody));
      writeFileSync(path.join(f.suite, 'summary.json'), JSON.stringify({
        runId: 'run-1', suiteName: 'suite-1', suiteFile,
        tasks: [{ id: 't1', category: 'chrome', pass: true }],
      }));
    }
    const result = runDriveAnalysis(f.suite);
    assert.notEqual(result.status, 0, JSON.stringify(suiteBody));
    assert.match(result.stderr, /suite|套件/i);
    assert.equal(existsSync(path.join(f.suite, 'analysis', 'report.json')), false);
  }
});

test('drive evidence: summary 同时声明 tasks 与 taskRecords 时拒绝猜取其一', () => {
  const f = driveFixture();
  writeFileSync(path.join(f.suite, 'summary.json'), JSON.stringify({
    runId: 'run-1', suiteName: 'suite-1',
    tasks: [{ id: 't1', category: 'chrome', pass: true }],
    taskRecords: [{ id: 't2', category: 'vlc', pass: false }],
  }));
  const result = runDriveAnalysis(f.suite);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /tasks.*taskRecords|taskRecords.*tasks|ambiguous|歧义|同时/i);
  assert.equal(existsSync(path.join(f.suite, 'analysis', 'report.json')), false);
});

test('drive evidence: 畸形 orchestrator 任务条目不得从任务全集中消失', () => {
  for (const tasks of [{ t2: null }, { t2: 42 }, []]) {
    const f = driveFixture();
    writeFileSync(path.join(f.suite, 'summary.json'), JSON.stringify({
      runId: 'run-1', suiteName: 'suite-1',
      tasks: [{ id: 't1', category: 'chrome', pass: true }],
    }));
    writeFileSync(path.join(f.suite, 'orchestrator-state.json'), JSON.stringify({ tasks }));
    const result = runDriveAnalysis(f.suite);
    assert.notEqual(result.status, 0, JSON.stringify(tasks));
    assert.match(result.stderr, /orchestrator|编排器/i);
    assert.equal(existsSync(path.join(f.suite, 'analysis', 'report.json')), false);
  }
});

test('drive evidence: skippedIds 重复或与已执行任务重叠时拒绝生成报告', () => {
  for (const skippedIds of [['t2', 't2'], ['t1']]) {
    const f = driveFixture();
    writeFileSync(path.join(f.suite, 'summary.json'), JSON.stringify({
      runId: 'run-1', suiteName: 'suite-1',
      tasks: [{ id: 't1', category: 'chrome', pass: true }],
      skippedIds,
    }));
    const result = runDriveAnalysis(f.suite);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /skippedIds|duplicate|both executed/i);
    assert.equal(existsSync(path.join(f.suite, 'analysis', 'report.json')), false);
  }
});

test('drive evidence: suite 重复任务身份被拒绝，不能覆盖全集成员', () => {
  const f = driveFixture();
  const suiteFile = path.join(f.root, 'suite-duplicate.json');
  writeFileSync(suiteFile, JSON.stringify({ tasks: [
    { id: 't1', category: 'chrome' },
    { id: 't1', category: 'vlc' },
  ] }));
  writeFileSync(path.join(f.suite, 'summary.json'), JSON.stringify({
    runId: 'run-1', suiteName: 'suite-1',
    tasks: [{ id: 't1', category: 'chrome', pass: true }],
  }));
  const result = runDriveAnalysis(f.suite, [`--suite=${suiteFile}`]);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /suite task identity duplicated|duplicate/i);
  assert.equal(existsSync(path.join(f.suite, 'analysis', 'report.json')), false);
});

test('drive evidence: 不在 summary、suite 或编排器任务全集的陈旧回执目录被忽略', () => {
  const f = driveFixture();
  writeFileSync(path.join(f.suite, 'summary.json'), JSON.stringify({
    runId: 'run-1', suiteName: 'suite-1',
    tasks: [{ id: 't1', category: 'chrome', pass: true }],
  }));
  const staleDir = path.join(f.suite, 'stale');
  mkdirSync(staleDir, { recursive: true });
  writeFileSync(path.join(staleDir, 'receipt.json'), JSON.stringify({ taskId: 'stale', pass: true }));
  const result = runDriveAnalysis(f.suite);
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(readFileSync(path.join(f.suite, 'analysis', 'report.json'), 'utf8'));
  assert.equal(report.aggregate.tasks, 1);
  assert.equal(report.aggregate.pass, 1);
  assert.equal(report.aggregate.tasksSummary.some((row: any) => row.taskId === 'stale'), false);
});

test('drive evidence: 无任务宇宙的 summary 不把回执目录当全集', () => {
  const f = driveFixture();
  writeFileSync(path.join(f.suite, 'summary.json'), JSON.stringify({
    runId: 'run-1', suiteName: 'suite-1',
  }));
  const result = runDriveAnalysis(f.suite);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /无可分析任务|task universe|任务全集/i);
  assert.equal(existsSync(path.join(f.suite, 'analysis', 'report.json')), false);
});

test('drive evidence: summary 的 taskSpecSha256 保留到聚合任务行', () => {
  const f = driveFixture();
  const taskSpecSha256 = 'a'.repeat(64);
  writeFileSync(path.join(f.suite, 'summary.json'), JSON.stringify({
    runId: 'run-1', suiteName: 'suite-1',
    tasks: [{ id: 't1', category: 'chrome', pass: true, taskSpecSha256 }],
  }));
  const result = runDriveAnalysis(f.suite);
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(readFileSync(path.join(f.suite, 'analysis', 'report.json'), 'utf8'));
  assert.equal(report.aggregate.tasksSummary.find((row: any) => row.taskId === 't1').taskSpecSha256, taskSpecSha256);
});

test('drive evidence: summary 与 receipt 的 runId 交叉绑定，旧回执不得混入本轮', () => {
  const cases = [
    { summaryRunId: 'run-1', recordRunId: undefined, receiptRunId: 'run-old' },
    { summaryRunId: 'run-1', recordRunId: 'run-other', receiptRunId: 'run-1' },
    { summaryRunId: 'run-1', recordRunId: 'run-1', receiptRunId: 'run-other' },
  ];
  for (const value of cases) {
    const f = driveFixture();
    const secondDir = path.join(f.suite, 't2');
    mkdirSync(secondDir, { recursive: true });
    writeFileSync(path.join(secondDir, 'receipt.json'), JSON.stringify({ taskId: 't2', pass: false }));
    writeFileSync(path.join(f.taskDir, 'receipt.json'), JSON.stringify({
      taskId: 't1', pass: true, runId: value.receiptRunId,
    }));
    writeFileSync(path.join(f.suite, 'summary.json'), JSON.stringify({
      runId: value.summaryRunId, suiteName: 'suite-1',
      tasks: [
        { id: 't1', category: 'chrome', pass: true, ...(value.recordRunId ? { runId: value.recordRunId } : {}) },
        { id: 't2', category: 'vlc', pass: false },
      ],
    }));
    const result = runDriveAnalysis(f.suite);
    assert.notEqual(result.status, 0, JSON.stringify(value));
    assert.match(result.stderr, /runId/i);
    assert.equal(existsSync(path.join(f.suite, 'analysis', 'report.json')), false);
  }
});

test('drive evidence: summary 与 receipt 的 taskSpecSha256 必须格式合法且相互一致', () => {
  const cases = [
    { summaryHash: 'a'.repeat(64), receiptHash: 'b'.repeat(64) },
    { summaryHash: 'not-a-hash', receiptHash: undefined },
    { summaryHash: undefined, receiptHash: 'not-a-hash' },
  ];
  for (const value of cases) {
    const f = driveFixture();
    const secondDir = path.join(f.suite, 't2');
    mkdirSync(secondDir, { recursive: true });
    writeFileSync(path.join(secondDir, 'receipt.json'), JSON.stringify({ taskId: 't2', pass: false }));
    writeFileSync(path.join(f.taskDir, 'receipt.json'), JSON.stringify({
      taskId: 't1', pass: true,
      ...(value.receiptHash ? { taskSpecSha256: value.receiptHash } : {}),
    }));
    writeFileSync(path.join(f.suite, 'summary.json'), JSON.stringify({
      runId: 'run-1', suiteName: 'suite-1',
      tasks: [
        { id: 't1', category: 'chrome', pass: true, ...(value.summaryHash ? { taskSpecSha256: value.summaryHash } : {}) },
        { id: 't2', category: 'vlc', pass: false },
      ],
    }));
    const result = runDriveAnalysis(f.suite);
    assert.notEqual(result.status, 0, JSON.stringify(value));
    assert.match(result.stderr, /taskSpecSha256/i);
    assert.equal(existsSync(path.join(f.suite, 'analysis', 'report.json')), false);
  }
});

test('drive evidence: 哈希缺省继承声明 suite，receipt 自报哈希不得偏离', () => {
  const f = driveFixture();
  const suiteFile = path.join(f.root, 'suite-receipt-hash.json');
  const suiteTasks = [
    { id: 't1', category: 'chrome', prompt: 'actual task' },
    { id: 't2', category: 'vlc' },
  ];
  writeFileSync(suiteFile, JSON.stringify({ tasks: suiteTasks }));
  const secondDir = path.join(f.suite, 't2');
  mkdirSync(secondDir, { recursive: true });
  writeFileSync(path.join(secondDir, 'receipt.json'), JSON.stringify({ taskId: 't2', pass: false }));
  writeFileSync(path.join(f.suite, 'summary.json'), JSON.stringify({
    runId: 'run-1', suiteName: 'suite-1', suiteFile,
    tasks: [
      { id: 't1', category: 'chrome', pass: true },
      { id: 't2', category: 'vlc', pass: false },
    ],
  }));
  const accepted = runDriveAnalysis(f.suite, [`--suite=${suiteFile}`]);
  assert.equal(accepted.status, 0, accepted.stderr);
  const report = JSON.parse(readFileSync(path.join(f.suite, 'analysis', 'report.json'), 'utf8'));
  assert.equal(report.aggregate.tasksSummary.find((row: any) => row.taskId === 't1').taskSpecSha256,
    canonicalTaskSpecHash(suiteTasks[0]));

  const rejected = driveFixture();
  writeFileSync(path.join(rejected.taskDir, 'receipt.json'), JSON.stringify({
    taskId: 't1', pass: true, taskSpecSha256: 'a'.repeat(64),
  }));
  writeFileSync(path.join(rejected.suite, 'summary.json'), JSON.stringify({
    runId: 'run-1', suiteName: 'suite-1', suiteFile,
    tasks: [{ id: 't1', category: 'chrome', pass: true }],
  }));
  const result = runDriveAnalysis(rejected.suite, [`--suite=${suiteFile}`]);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /taskSpecSha256/i);
  assert.equal(existsSync(path.join(rejected.suite, 'analysis', 'report.json')), false);
});

test('drive evidence: 显式空 suite 参数不得静默退回摘要声明', () => {
  const f = driveFixture();
  const secondDir = path.join(f.suite, 't2');
  mkdirSync(secondDir, { recursive: true });
  writeFileSync(path.join(secondDir, 'receipt.json'), JSON.stringify({ taskId: 't2', pass: false }));
  const result = runDriveAnalysis(f.suite, ['--suite=']);
  assert.notEqual(result.status, 0);
  assert.match(`${result.stdout}\n${result.stderr}`, /suite/i);
  assert.equal(existsSync(path.join(f.suite, 'analysis', 'report.json')), false);
});

test('drive evidence: 缺规范哈希时拒绝固化跨实验基线', () => {
  const f = driveFixture();
  writeFileSync(path.join(f.suite, 'summary.json'), JSON.stringify({
    runId: 'run-1', suiteName: 'suite-1',
    tasks: [{ id: 't1', category: 'chrome', pass: true }],
  }));
  const baselineFile = path.join(f.root, 'baseline.json');
  const out = path.join(f.suite, 'analysis');
  const result = spawnSync(process.execPath, [
    fileURLToPath(benchUrl('analyze-run.mjs')), f.suite,
    `--out=${out}`, `--baseline=${baselineFile}`, '--no-enrich', '--quiet',
  ], { encoding: 'utf8' });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /taskSpecSha256|基线/);
  assert.equal(existsSync(baselineFile), false);
  assert.equal(existsSync(path.join(out, 'report.json')), false);
});

test('battery evidence: 纯复跑输入拒绝生成空分母报告', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'battery-rerun-only-'));
  roots.push(root);
  const reportFile = path.join(root, 'report.json');
  writeFileSync(reportFile, JSON.stringify({
    runId: 'rerun-only', suiteFile: 'suite.json',
    results: [{ id: 't1', rerunOf: 't1', pass: true, taskSpecSha256: 'a'.repeat(64), events: [] }],
  }));
  const out = path.join(root, 'analysis');
  const result = spawnSync(process.execPath, [
    fileURLToPath(benchUrl('analyze-run.mjs')), reportFile,
    `--out=${out}`, '--no-save-baseline', '--quiet',
  ], { encoding: 'utf8' });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /rerun|复跑|无可分析任务/i);
  assert.equal(existsSync(path.join(out, 'report.json')), false);
});

test('battery evidence: 重复主轮任务身份被拒绝，不能重复计入分母', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'battery-duplicate-'));
  roots.push(root);
  const reportFile = path.join(root, 'report.json');
  writeFileSync(reportFile, JSON.stringify({
    runId: 'duplicate', suiteFile: 'suite.json',
    results: [
      { id: 't1', pass: true, taskSpecSha256: 'a'.repeat(64), events: [] },
      { id: 't1', pass: false, taskSpecSha256: 'a'.repeat(64), events: [] },
    ],
  }));
  const out = path.join(root, 'analysis');
  const result = spawnSync(process.execPath, [
    fileURLToPath(benchUrl('analyze-run.mjs')), reportFile,
    `--out=${out}`, '--no-save-baseline', '--quiet',
  ], { encoding: 'utf8' });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /duplicated|duplicate|重复/i);
  assert.equal(existsSync(path.join(out, 'report.json')), false);
});

test('drive evidence: malformed receipt, summary and JSONL are rejected instead of silently degraded', () => {
  const cases: Array<[string, string, string, RegExp]> = [
    ['receipt', 't1/receipt.json', '{broken', /receipt\.json/i],
    ['summary', 'summary.json', '{broken', /summary\.json/i],
    ['history', 't1/hist.jsonl', '{"kind":"call","name":"WAIT"}\n{broken\n', /hist\.jsonl.*line 2/i],
  ];
  for (const [name, relative, content, error] of cases) {
    const f = driveFixture();
    const secondDir = path.join(f.suite, 't2');
    mkdirSync(secondDir, { recursive: true });
    writeFileSync(path.join(secondDir, 'receipt.json'), JSON.stringify({ taskId: 't2', pass: false }));
    writeFileSync(path.join(f.suite, relative), content);
    const result = runDriveAnalysis(f.suite);
    assert.notEqual(result.status, 0, name);
    assert.match(result.stderr, error, name);
    assert.equal(existsSync(path.join(f.suite, 'analysis', 'report.json')), false, name);
  }
});

test('drive evidence: raw task IDs map to production safeSeg directories without losing identity or category', () => {
  const f = driveFixture();
  const renamedDir = path.join(f.suite, 'task_one');
  mkdirSync(renamedDir, { recursive: true });
  writeFileSync(path.join(renamedDir, 'receipt.json'), JSON.stringify({
    taskId: 'task/one', pass: true, trajectoryPass: true, timedOut: false,
    waitedMs: 10, retries: [], e2: { present: false },
  }));
  writeFileSync(path.join(f.suite, 'summary.json'), JSON.stringify({
    runId: 'run-1', suiteName: 'suite-1',
    tasks: [
      { id: 't1', category: 'chrome', pass: true },
      { id: 'task/one', category: 'vlc', pass: true },
    ],
  }));
  const result = runDriveAnalysis(f.suite);
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(readFileSync(path.join(f.suite, 'analysis', 'report.json'), 'utf8'));
  const task = report.aggregate.tasksSummary.find((row: any) => row.taskId === 'task/one');
  assert.equal(task.category, 'vlc');
  assert.equal(task.pass, true);
});

test('drive evidence: colliding safeSeg task identities are rejected instead of sharing receipt evidence', () => {
  const f = driveFixture();
  const collisionDir = path.join(f.suite, 'task_one');
  mkdirSync(collisionDir, { recursive: true });
  writeFileSync(path.join(collisionDir, 'receipt.json'), JSON.stringify({ taskId: 'task/one', pass: true }));
  writeFileSync(path.join(f.suite, 'summary.json'), JSON.stringify({
    tasks: [
      { id: 'task/one', category: 'chrome', pass: true },
      { id: 'task_one', category: 'vlc', pass: true },
    ],
  }));
  const result = runDriveAnalysis(f.suite);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /collision|ambiguous|same.*director/i);
  assert.equal(existsSync(path.join(f.suite, 'analysis', 'report.json')), false);
});

test('drive evidence: a receipt from another safeSeg identity is rejected', () => {
  const f = driveFixture();
  const secondDir = path.join(f.suite, 't2');
  mkdirSync(secondDir, { recursive: true });
  writeFileSync(path.join(secondDir, 'receipt.json'), JSON.stringify({ taskId: 't2', pass: false }));
  writeFileSync(path.join(f.taskDir, 'receipt.json'), JSON.stringify({ taskId: 'other/task', pass: true }));
  const result = runDriveAnalysis(f.suite);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /taskId.*match|identity/i);
  assert.equal(existsSync(path.join(f.suite, 'analysis', 'report.json')), false);
});

test('OSWorld evidence: analyze-run consumes OSWorld-layout artifacts without claiming official or local E2 provenance', () => {
  const f = fixture({ officialLayout: true, score: 0.5, traj: [
    { step_num: 1, action: 'WAIT' },
    { step_num: 1, action: 'DONE' },
  ] });
  const out = path.join(f.root, 'analysis');
  const manifestFile = expectedManifestFile(f.root);
  const stdout = execFileSync(process.execPath, [
    fileURLToPath(benchUrl('analyze-run.mjs')),
    `--osworld-summary=${f.summaryFile}`,
    `--osworld-manifest=${manifestFile}`,
    `--out=${out}`,
    '--no-save-baseline',
    '--quiet',
  ], { stdio: 'pipe', encoding: 'utf8' });
  assert.match(stdout, /官方均分: 0\.5/);
  const report = JSON.parse(readFileSync(path.join(out, 'report.json'), 'utf8'));
  assert.equal(report.input.kind, 'osworld');
  assert.equal(report.input.provenance, 'unverified-artifact');
  assert.equal(report.input.expectedTaskCount, 1);
  assert.equal(report.input.expectedManifestSha256,
    createHash('sha256').update(readFileSync(manifestFile)).digest('hex'));
  assert.equal(report.aggregate.scoreSummary.mean, 0.5);
  assert.equal(report.aggregate.scoreSummary.partial, 1);
  assert.equal(report.taskViews[0].officialScore, 0.5);
  assert.equal(report.taskViews[0].officialStatus, 'success');
  assert.equal(report.taskViews[0].taskIdentity, 'chrome/task-001');
  assert.equal(report.taskViews[0].steps, 1);
  assert.equal(report.taskViews[0].actions, 2);
  assert.equal(report.taskViews[0].askUserCount, 0);
  assert.equal(report.taskViews[0].evaluationChannel, 'osworld-artifact-evaluator');
  assert.deepEqual(report.taskViews[0].e2, { present: false, pass: null, channelError: false });
  assert.equal(report.taskViews[0].evidenceHashes.summary,
    createHash('sha256').update(readFileSync(f.summaryFile)).digest('hex'));
  assert.equal(report.taskViews[0].evidenceHashes.resultTxt,
    createHash('sha256').update(readFileSync(path.join(f.taskDir, 'result.txt'))).digest('hex'));
  assert.match(readFileSync(path.join(out, 'report.md'), 'utf8'), /官方均分/);
});

function expectedManifestFile(root: string, tasks = [{ application: 'chrome', task_id: 'task-001' }]) {
  const file = path.join(root, 'expected-tasks.json');
  writeFileSync(file, JSON.stringify({ schema: 'osworld-expected-tasks/1', suiteName: 'osworld-v2.1', tasks }));
  return file;
}

test('OSWorld evidence: expected manifest rejects missing and unexpected tasks without shrinking the denominator', () => {
  const f = fixture({ score: 1 });
  const missing = expectedManifestFile(f.root, [
    { application: 'chrome', task_id: 'task-001' },
    { application: 'mailhub', task_id: 'task-002' },
  ]);
  assert.throws(() => osworld.loadOsworldSummary(f.summaryFile, { manifestFile: missing }), /missing.*mailhub\/task-002/i);

  const unexpected = expectedManifestFile(f.root, [{ application: 'mailhub', task_id: 'task-002' }]);
  assert.throws(() => osworld.loadOsworldSummary(f.summaryFile, { manifestFile: unexpected }), /unexpected.*chrome\/task-001|missing.*mailhub\/task-002/i);
});

test('OSWorld evidence: expected manifest binds raw bytes and validates its own identity universe', () => {
  const f = fixture({ score: 1 });
  const manifestFile = expectedManifestFile(f.root);
  const loaded = osworld.loadOsworldSummary(f.summaryFile, { manifestFile });
  assert.equal(loaded.expectedTaskCount, 1);
  assert.equal(loaded.raws[0].evidenceHashes.manifest,
    createHash('sha256').update(readFileSync(manifestFile)).digest('hex'));

  const duplicate = expectedManifestFile(f.root, [
    { application: 'chrome', task_id: 'task-001' },
    { application: 'chrome', task_id: 'task-001' },
  ]);
  assert.throws(() => osworld.loadOsworldSummary(f.summaryFile, { manifestFile: duplicate }), /duplicate/i);
  const unsafe = expectedManifestFile(f.root, [{ application: '../chrome', task_id: 'task-001' }]);
  assert.throws(() => osworld.loadOsworldSummary(f.summaryFile, { manifestFile: unsafe }), /unsafe|invalid/i);
});

test('OSWorld evidence: analyze-run applies the expected manifest and refuses incomplete imports', () => {
  const f = fixture({ score: 1 });
  const manifestFile = expectedManifestFile(f.root, [
    { application: 'chrome', task_id: 'task-001' },
    { application: 'mailhub', task_id: 'task-002' },
  ]);
  const out = path.join(f.root, 'analysis');
  const result = spawnSync(process.execPath, [
    fileURLToPath(benchUrl('analyze-run.mjs')),
    `--osworld-summary=${f.summaryFile}`,
    `--osworld-manifest=${manifestFile}`,
    `--out=${out}`,
    '--no-save-baseline',
    '--quiet',
  ], { stdio: 'pipe', encoding: 'utf8' });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /missing.*mailhub\/task-002/i);
  assert.equal(existsSync(path.join(out, 'report.json')), false);
});

test('OSWorld service evidence: pinned snapshots verify 24 runtime apps without claiming an authoritative 31-service roster', () => {
  const evidence = osworld.loadOsworldServiceEvidence();
  const services = evidence.services as StaticService[];
  assert.equal(services.length, 24);
  assert.equal(evidence.verification.snapshotHashesVerified, true);
  assert.equal(evidence.verification.snapshotCount, 30);
  assert.equal(evidence.verification.composeRuntimeApps, 24);
  assert.equal(evidence.verification.readmeRows, 22);
  assert.equal(evidence.verification.additionalComposeRouteEvidence, 2);
  assert.equal(evidence.verification.composeRouteEvidence, 24);
  assert.equal(evidence.verification.composeRouteCount, 25);
  assert.equal(evidence.verification.composeUniqueHostnameCount, 25);
  assert.equal(evidence.scope.composeHostnameCount, 25);
  assert.equal(evidence.scope.composeHostnameGapToClaim, 6);
  assert.equal(evidence.scope.authoritativeTaskFacingServiceCount, null);
  assert.equal(evidence.scope.unresolvedIdentitySlots, 1);
  assert.equal(evidence.scope.deployed, false);
  assert.equal(evidence.scope.running, false);
  assert.equal(evidence.scope.taskPass, false);
  assert.deepEqual(evidence.excludedTemplates, ['basesite']);
  assert.deepEqual(services.filter(service => !service.readmeListed).map(service => service.submodule).sort(),
    ['insurance_claim_web', 'trippza_web']);
  assert.deepEqual(services.find(service => service.submodule === 'trippza_web')?.composeEvidence?.labels, {
    caddy: '${CADDY_SCHEME-http://}trippza.${HOST_SUFFIX:-localhost}',
    'caddy.reverse_proxy': 'trippza_web:3000',
  });
  assert.deepEqual(services.find(service => service.submodule === 'insurance_claim_web')?.composeEvidence?.labels, {
    caddy: '${CADDY_SCHEME-http://}insurance-claim.${HOST_SUFFIX:-localhost}',
    'caddy.0_reverse_proxy': '/api* insurance_claim_web_backend:8000',
    'caddy.1_reverse_proxy': '/mcp* insurance_claim_web_backend:8000',
    'caddy.3_reverse_proxy': 'insurance_claim_web_frontend:80',
  });
  assert.deepEqual(services.find(service => service.submodule === 'streamview_web')?.hostnames,
    ['streamview', 'studio.streamview']);
  assert.deepEqual(services.find(service => service.submodule === 'streamview_web')?.composeEvidence?.hostnames,
    ['streamview.localhost', 'studio.streamview.localhost']);
  assert.equal(services.every(service => service.composeEvidence?.snapshot === `${service.submodule}/web-compose.yml`), true);
  assert.equal(evidence.composeRouteInventory.runtimeAppCount, 24);
  assert.equal(evidence.composeRouteInventory.routeCount, 25);
  assert.equal(evidence.composeRouteInventory.uniqueHostnameCount, 25);
  assert.equal(evidence.composeRouteInventory.claimedServiceCount, 31);
  assert.equal(evidence.composeRouteInventory.hostnameCountGap, 6);
  assert.equal(evidence.composeRouteInventory.authoritativeTaskFacingServiceCount, null);
  assert.equal(evidence.composeRouteInventory.routes.length, 24);
  assert.equal(services.some(service => ['HexoBlog', 'MiniLeaf'].includes(service.site)), false);
  assert.equal(evidence.paperAudit.table6Names.length, 25);
  assert.equal(evidence.paperAudit.table7Names.length, 23);
  assert.equal(evidence.paperAudit.table9ExactlyOneTaskNameCount, 31);
  assert.equal(evidence.paperAudit.table9ExactlyOneTaskNames.length, 31);
  assert.equal(evidence.paperAudit.htmlTable9ExactlyOneTaskNameCount, 30);
  assert.equal(evidence.paperAudit.htmlTable9ExactlyOneTaskNames.length, 30);
  assert.match(evidence.paperAudit.table9ExtractionDiscrepancy, /does not include Toolathlon/i);
  assert.equal(evidence.paperAudit.namedTableItemCount, 79);
  assert.equal(evidence.paperAudit.exactUniqueNamedItemCount, 60);
  assert.equal(evidence.paperAudit.table6Table9OverlapCount, 12);
  assert.equal(evidence.paperAudit.table7Table9OverlapCount, 7);
  assert.deepEqual(evidence.paperAudit.table9AdditionalNames, ['HexoBlog', 'MiniLeaf', 'Toolathlon']);
  assert.equal(evidence.paperAudit.table9ExactlyOneTaskNames.includes('HexoBlog'), true);
  assert.equal(evidence.paperAudit.table9ExactlyOneTaskNames.includes('MiniLeaf'), true);
  assert.equal(evidence.paperAudit.table9ExactlyOneTaskNames.includes('Toolathlon'), true);
});

test('OSWorld service evidence: snapshot byte drift and README mapping drift are rejected', () => {
  const source = fileURLToPath(new URL('../bench/evidence/osworld-web-60c89fe/', import.meta.url));
  const root = mkdtempSync(path.join(tmpdir(), 'osworld-service-evidence-'));
  roots.push(root);
  const copy = path.join(root, 'snapshot');
  cpSync(source, copy, { recursive: true });
  const composeFile = path.join(copy, 'docker-compose.yml');
  writeFileSync(composeFile, readFileSync(composeFile, 'utf8') + '\n# drift\n');
  assert.throws(() => osworld.loadOsworldServiceEvidence(copy), /hash mismatch/i);

  cpSync(source, copy, { recursive: true });
  const registryFile = path.join(copy, 'services.json');
  const registry = JSON.parse(readFileSync(registryFile, 'utf8'));
  registry.services.find((service: StaticService) => service.submodule === 'trippza_web').readmeListed = true;
  writeFileSync(registryFile, JSON.stringify(registry));
  assert.throws(() => osworld.loadOsworldServiceEvidence(copy), /README mapping mismatch/i);

  registry.services.find((service: StaticService) => service.submodule === 'trippza_web').readmeListed = false;
  registry.source.files['../escape.json'] = '0'.repeat(64);
  writeFileSync(registryFile, JSON.stringify(registry));
  assert.throws(() => osworld.loadOsworldServiceEvidence(copy), /snapshot entry is invalid/i);

  cpSync(source, copy, { recursive: true });
  const incomplete = JSON.parse(readFileSync(registryFile, 'utf8'));
  delete incomplete.source.files['parent-tree.json'];
  writeFileSync(registryFile, JSON.stringify(incomplete));
  assert.throws(() => osworld.loadOsworldServiceEvidence(copy), /all pinned source and Compose snapshots/i);

  cpSync(source, copy, { recursive: true });
  const streamComposeFile = path.join(copy, 'streamview_web', 'web-compose.yml');
  writeFileSync(streamComposeFile, readFileSync(streamComposeFile, 'utf8') + '\n# drift\n');
  assert.throws(() => osworld.loadOsworldServiceEvidence(copy), /hash mismatch/i);

  cpSync(source, copy, { recursive: true });
  const routeDrift = JSON.parse(readFileSync(registryFile, 'utf8'));
  routeDrift.composeRouteInventory.routes.find((route: StaticRoute) => route.submodule === 'streamview_web').hostnames = ['streamview.localhost'];
  writeFileSync(registryFile, JSON.stringify(routeDrift));
  assert.throws(() => osworld.loadOsworldServiceEvidence(copy), /Compose route evidence mismatch/i);

  cpSync(source, copy, { recursive: true });
  const nestedHidden = JSON.parse(readFileSync(registryFile, 'utf8'));
  nestedHidden.source.files['trippza_web/.gitmodules'] = '0'.repeat(64);
  writeFileSync(registryFile, JSON.stringify(nestedHidden));
  assert.throws(() => osworld.loadOsworldServiceEvidence(copy), /snapshot entry is invalid/i);
});
