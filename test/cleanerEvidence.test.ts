// @test-tier contract
import assert from 'node:assert/strict';
import test from 'node:test';

// All mutations are isolated in memory. The archive need not exist in CI.
const inputs = {
  baseline: { fixture: 'a'.repeat(64) },
  candidate: { fixture: 'b'.repeat(64) },
  shared: { 'src/': 'c'.repeat(64) },
};
const runId = 'fixture-123';

function sample(wallMs: number) {
  const results = [1, 3, 3, 1, 1, 3].map(n => n === 1 ? ['completed', '1', '0', '0'] : ['failed', '3', '3', '1']);
  return { wallMs, status: 'PASS', exitCode: 0, results,
    summary: Object.entries({ tests: '1', pass: '1', fail: '0', skipped: '0', cancelled: '0', todo: '0' }) };
}

function pair(baseline: number, candidate: number, reverse: boolean) {
  const result = sample(candidate);
  const stages = result.results.map(row => ({
    totalMs: 10, resetMs: 3, ocrReadyMs: 2, visionMs: Array<number>(Number(row[1])).fill(1),
    dispatchToReceiptMs: Array<number>(Number(row[1])).fill(1),
  }));
  return {
    order: reverse ? ['candidate', 'baseline'] : ['baseline', 'candidate'],
    baseline: sample(baseline), candidate: { ...result, stages },
  };
}

function raw() {
  return { schema: 1, platform: 'linux', started: '2026-12-20T00:00:00.000Z', node: 'v24.0.0',
    runId, pairCount: 2, files: structuredClone(inputs), pairs: [pair(100, 75, false), pair(400, 200, true)] };
}

type Payload = ReturnType<typeof raw>;
type Receipt = Payload & {
  status: string;
  evidenceDigest: string;
  medianWallMs?: { baseline: number; candidate: number };
  medianPairedReductionPct?: number;
  errors?: string[];
};
const { finishCleanerReport, validateCleanerReport } = await import(
  new URL('../scripts/verify_cleaner_latency_evidence.mjs', import.meta.url).href
) as {
  finishCleanerReport(data: Payload, files: typeof inputs, id: string): Receipt;
  validateCleanerReport(data: unknown, files: typeof inputs, id: string): string[];
};
const finish = (data = raw()) => finishCleanerReport(data, inputs, runId);
const validate = (data: unknown) => validateCleanerReport(data, inputs, runId);

test('cleaner measures paired changes separately from changes in median wall times', () => {
  const report = finish();
  assert.equal(report.status, 'PASS');
  assert.deepEqual(report.medianWallMs, { baseline: 250, candidate: 137.5 });
  assert.equal(report.medianPairedReductionPct, 37.5);
  assert.deepEqual(validate(JSON.parse(JSON.stringify(report))), []);
  report.medianPairedReductionPct = 45;
  assert.ok(validate(report).includes('medianPairedReductionPct:does not match pairs'));
  assert.ok(validate(report).includes('evidenceDigest:payload mismatch'));
});

test('cleaner reports a slowdown without claiming that the comparison failed', () => {
  const data = raw();
  data.pairs = [pair(100, 150, false), pair(200, 250, true)];
  const report = finish(data);
  assert.equal(report.medianPairedReductionPct, -37.5);
  assert.deepEqual(validate(report), []);
});

test('cleaner rejects stale or missing input groups, including a baseline replaced by candidate bytes', () => {
  for (const group of ['baseline', 'candidate', 'shared'] as const) {
    const report = finish();
    Object.assign(report.files[group], { [Object.keys(report.files[group])[0]]: '0'.repeat(64) });
    assert.ok(validate(report).some(e => e.startsWith('input:' + group + ':') && e.endsWith(':stale-hash')));
  }
  const report = finish();
  report.files.baseline = report.files.candidate;
  assert.ok(validate(report).includes('input:baseline:fixture:stale-hash'));
  assert.ok(validate({ ...report, files: {} }).includes('inputs:incomplete or changed manifest'));
});

test('cleaner retains both order and outcome diagnostics without computing partial statistics', () => {
  const data = raw();
  data.pairs[0].order.reverse();
  data.pairs[0].candidate.results[0][0] = 'failed';
  const failed = finish(data);
  assert.equal(failed.status, 'FAIL');
  assert.ok(failed.errors?.includes('pair-0:invalid order'));
  assert.ok(failed.errors?.includes('pair-0:candidate:result contract mismatch'));
  assert.equal(failed.medianWallMs, undefined);
  assert.equal(failed.medianPairedReductionPct, undefined);
});

test('cleaner rejects incomplete stages, failed or skipped arms, and incomplete runs', () => {
  const data = raw();
  data.pairs[0].candidate.stages[0].visionMs = [];
  data.pairs[1].candidate.exitCode = 1;
  data.pairs[1].baseline.summary[3][1] = '1';
  data.pairCount = 4;
  const errors = finish(data).errors ?? [];
  assert.ok(errors.includes('pair-0:candidate:invalid stage timings'));
  assert.ok(errors.includes('pair-1:candidate:failed execution'));
  assert.ok(errors.includes('pair-1:baseline:failed execution'));
  assert.ok(errors.some(e => e.startsWith('pairs:')));
});

test('cleaner rejects legacy, wrong-host and unrelated run data', () => {
  const report = finish();
  const { runId: _run, schema: _schema, platform: _platform, status: _status, ...archive } = report;
  assert.ok(validate(archive).includes('metadata:status must be PASS'));
  assert.ok(validate({ ...report, runId: 'other' }).includes('metadata:runId missing or mismatched'));
  assert.ok(validate({ ...report, platform: 'win32' }).includes('metadata:expected Linux schema 1'));
});
