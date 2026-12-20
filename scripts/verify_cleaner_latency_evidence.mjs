#!/usr/bin/env node
// This module owns the input manifest and the scoring contract for the X11
// fixture. A passing measurement can show a slowdown. It is not native-app data.
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const DEFAULT_REPORT = join(ROOT, 'bench/evidence/linux-20261220-v16/cleaner-pairs.json');
// Frozen original fixture bytes from the v16 baseline. Never compare these
// paths with the candidate checkout or take the reference from a new report.
const BASELINE = Object.freeze({
  'test/realMachine.bench.ts': 'd4a77f6acb40b6377679ec479d8ad065814a5458f440978908cba02ce28887da',
  'test/realWorldHarness.ts': '6812220bec376aafdca8711f8b9beb9f1af4090629927377f3d91e4945ca1f26',
  'test/fixtures/realWorld.py': '1f26cafa86f21bc6b4dada921241dbe93dc1d59f60a0913cc3d005a7f77604f4',
});
const CANDIDATE = [...Object.keys(BASELINE), 'test/lib/fixtureProcess.ts', 'test/lib/privateX11.ts',
  'test/lib/recordCleaner.ts', 'test/lib/realWorldRun.ts'];
const SHARED = ['test/lib/benchOcr.ts', 'test/register.mjs', 'test/ts-resolve.mjs', 'eng.traineddata',
  'package-lock.json', 'bench/compare-record-cleaner.py', 'scripts/verify_cleaner_latency_evidence.mjs'];
const SUCCESS = ['completed', '1', '0', '0'];
const TRAP = ['failed', '3', '3', '1'];
const EXPECTED = [SUCCESS, TRAP, TRAP, SUCCESS, SUCCESS, TRAP];
const NODE_COUNTS = { tests: '1', pass: '1', fail: '0', skipped: '0', cancelled: '0', todo: '0' };
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const fingerprint = (root, paths) => Object.fromEntries(paths.map(path => [path, hash(readFileSync(join(root, path)))]));
const positive = value => Number.isFinite(value) && value > 0;

export function cleanerInputs(oldRoot) {
  if (oldRoot && !isDeepStrictEqual(fingerprint(oldRoot, Object.keys(BASELINE)), BASELINE))
    throw new Error('input:baseline:unrecognized fixture bytes');
  // Hash the shared application code once outside the timed interval. Only
  // trusted local paths are opened, even for receipts with extra manifest keys.
  const sources = readdirSync(join(ROOT, 'src'), { recursive: true })
    .filter(file => file.endsWith('.ts')).map(file => 'src/' + file.replaceAll('\\', '/')).sort();
  if (!sources.length) throw new Error('input:shared:missing sources');
  return {
    baseline: { ...BASELINE },
    candidate: fingerprint(ROOT, CANDIDATE),
    shared: { ...fingerprint(ROOT, SHARED), 'src/': hash(JSON.stringify(fingerprint(ROOT, sources))) },
  };
}

function median(values) {
  const sorted = values.sort((a, b) => a - b);
  const mid = sorted.length / 2;
  return (sorted[mid - 1] + sorted[mid]) / 2;
}

function validTimings({ stages, wallMs } = {}) {
  if (!Array.isArray(stages) || stages.length !== EXPECTED.length) return false;
  let elapsed = 0;
  for (const [i, stage] of stages.entries()) {
    if (!positive(stage?.totalMs)) return false;
    const valid = ms => Number.isFinite(ms) && ms >= 0 && ms <= stage.totalMs;
    const series = values => Array.isArray(values) && values.length === Number(EXPECTED[i][1]) && values.every(valid);
    if (!valid(stage.resetMs) || !valid(stage.ocrReadyMs) || !series(stage.visionMs) || !series(stage.dispatchToReceiptMs))
      return false;
    // The OCR worker is warmed concurrently with reset. The six tasks run serially.
    elapsed += stage.totalMs;
  }
  return elapsed <= wallMs + 0.01;
}

function completed(sample) {
  const summary = sample?.summary;
  return sample?.status === 'PASS' && sample.exitCode === 0 && sample.error === undefined &&
    Array.isArray(summary) && summary.length === Object.keys(NODE_COUNTS).length &&
    summary.every(field => Array.isArray(field) && field.length === 2 && typeof field[0] === 'string') &&
    isDeepStrictEqual(Object.fromEntries(summary), NODE_COUNTS);
}

function evaluate(report, files, expectedRunId) {
  const errors = [];
  if (report?.schema !== 1 || report.platform !== 'linux') errors.push('metadata:expected Linux schema 1');
  if (typeof report?.runId !== 'string' || !report.runId.trim() ||
      (expectedRunId !== undefined && expectedRunId !== report.runId)) errors.push('metadata:runId missing or mismatched');
  if (typeof report?.started !== 'string' || !Number.isFinite(Date.parse(report.started)) ||
      typeof report?.node !== 'string' || !/^v\d+\.\d+\.\d+$/.test(report.node)) errors.push('metadata:invalid start or Node version');
  if (!isDeepStrictEqual(report?.files, files)) {
    errors.push('inputs:incomplete or changed manifest');
    for (const [group, expected] of Object.entries(files))
      for (const [path, sha] of Object.entries(expected))
        if (report?.files?.[group]?.[path] !== sha) errors.push('input:' + group + ':' + path + ':stale-hash');
  }
  const pairs = Array.isArray(report?.pairs) ? report.pairs : [];
  if (pairs.length < 2 || pairs.length % 2 || report?.pairCount !== pairs.length)
    errors.push('pairs:expected the declared even number of pairs >= 2');
  for (const [index, pair] of pairs.entries()) {
    const expectedOrder = index % 2 === 0 ? ['baseline', 'candidate'] : ['candidate', 'baseline'];
    if (!isDeepStrictEqual(pair?.order, expectedOrder)) errors.push('pair-' + index + ':invalid order');
    for (const arm of ['baseline', 'candidate']) {
      const sample = pair?.[arm];
      const label = 'pair-' + index + ':' + arm + ':';
      if (!completed(sample)) errors.push(label + 'failed execution');
      if (!positive(sample?.wallMs)) errors.push(label + 'invalid wallMs');
      if (!isDeepStrictEqual(sample?.results, EXPECTED)) errors.push(label + 'result contract mismatch');
      if (arm === 'candidate' && (!sample || !validTimings(sample))) errors.push(label + 'invalid stage timings');
    }
  }
  if (errors.length) return { errors };
  const medianWallMs = { baseline: median(pairs.map(p => p.baseline.wallMs)),
    candidate: median(pairs.map(p => p.candidate.wallMs)) };
  const medianPairedReductionPct = median(pairs.map(p => 100 * (1 - p.candidate.wallMs / p.baseline.wallMs)));
  if (![...Object.values(medianWallMs), medianPairedReductionPct].every(Number.isFinite))
    return { errors: ['statistics:nonfinite'] };
  return { errors, medianWallMs, medianPairedReductionPct };
}

// The producer sends only raw observations. Failed runs retain all samples,
// but can never carry aggregate figures from a successful subset.
export function finishCleanerReport(raw, files, expectedRunId) {
  const { schema, platform, runId, pairCount, started, node, files: inputs, pairs } = raw;
  const data = { schema, platform, runId, pairCount, started, node, files: inputs, pairs };
  const { errors, medianWallMs, medianPairedReductionPct } = evaluate(data, files, expectedRunId);
  const payload = errors.length ? { ...data, status: 'FAIL', errors }
    : { ...data, status: 'PASS', medianWallMs, medianPairedReductionPct };
  return { ...payload, evidenceDigest: hash(JSON.stringify(payload)) };
}

export function validateCleanerReport(report, files = cleanerInputs(), expectedRunId = process.env.DSH_EVIDENCE_RUN) {
  if (!report || typeof report !== 'object' || Array.isArray(report)) return ['invalid report'];
  const { errors, medianWallMs, medianPairedReductionPct } = evaluate(report, files, expectedRunId);
  if (report.status !== 'PASS' || report.errors !== undefined) errors.push('metadata:status must be PASS');
  if (medianWallMs && !isDeepStrictEqual(report.medianWallMs, medianWallMs)) errors.push('medianWallMs:does not match pairs');
  if (medianWallMs && report.medianPairedReductionPct !== medianPairedReductionPct)
    errors.push('medianPairedReductionPct:does not match pairs');
  const { evidenceDigest, ...payload } = report;
  if (evidenceDigest !== hash(JSON.stringify(payload))) errors.push('evidenceDigest:payload mismatch');
  return errors;
}

export function validateCleanerLatencyEvidence(reportPath = DEFAULT_REPORT) {
  try {
    const report = JSON.parse(readFileSync(resolve(reportPath), 'utf8'));
    return validateCleanerReport(report);
  }
  catch (error) { return [error instanceof Error ? error.message : String(error)]; }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [command, oldRoot] = process.argv.slice(2);
  if (command === '--inputs' || command === '--finish') {
    if (!oldRoot) throw new Error('baseline tree required');
    const files = cleanerInputs(resolve(oldRoot));
    const result = command === '--inputs' ? files
      : finishCleanerReport(JSON.parse(readFileSync(0, 'utf8')), files, process.env.DSH_EVIDENCE_RUN);
    console.log(JSON.stringify(result, null, 2));
  } else {
    const errors = validateCleanerLatencyEvidence(command);
    if (errors.length) { errors.forEach(error => console.error('✖ ' + error)); process.exitCode = 1; }
    else console.log('✔ cleaner latency evidence verified: ' + resolve(command ?? DEFAULT_REPORT));
  }
}
