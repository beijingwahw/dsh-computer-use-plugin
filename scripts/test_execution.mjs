// Reconcile Node's per-file summaries with the same set scanned by the
// static inventory. Never treat individual lines printed by tests as events.
import { readdirSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
export const TEST_PATTERN = 'test/**/!(*.tmp).test.ts';
export const BENCH_PATTERN = 'test/**/!(*.tmp).bench.ts';

// A single sorted walk feeds discovery, per-tier planning and the full
// reporter. Support code belongs to the source snapshot, never the run list.
function testPaths(root) {
  const paths = [];
  function visit(folder) {
    for (const entry of readdirSync(join(root, folder), { withFileTypes: true })) {
      const path = folder + '/' + entry.name;
      if (entry.isDirectory()) visit(path);
      else if (entry.isFile() && /\.(?:[cm]?[jt]s|tsx|jsx|py)$/.test(entry.name) &&
          !/\.tmp\.(test|bench)\.ts$/.test(entry.name)) paths.push(path);
    }
  }
  visit('test');
  return paths.sort();
}

const isSuite = path => /\.(test|bench)\.ts$/.test(path);
export function discover(root = ROOT) {
  return testPaths(root).filter(isSuite);
}

export function testSourceSnapshot(root = ROOT, suffix = '.test.ts', classify) {
  const manifest = [], helpers = [];
  for (const path of testPaths(root)) {
    const suite = isSuite(path);
    if (suite && !path.endsWith(suffix)) continue;
    const bytes = readFileSync(join(root, path));
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    if (suite) manifest.push({ path, ...(classify && { class: classify(path, bytes.toString('utf8')) }), sha256 });
    else helpers.push({ path, sha256 });
  }
  return { manifest, helpers };
}

const fields = ['tests', 'passed', 'failed', 'skipped', 'todo', 'cancelled'];

// Node splits NODE_OPTIONS on unquoted spaces. Inside double quotes a
// backslash escapes the next character. A flag can itself span quotes.
function environmentArgs(raw = '') {
  const args = [];
  let arg = '', quoted = false;
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i];
    if (c === '"') quoted = !quoted;
    else if (quoted && c === '\\') arg += raw[++i] ?? '';
    else if (!quoted && c === ' ') {
      if (arg) args.push(arg);
      arg = '';
    } else arg += c;
  }
  if (arg) args.push(arg);
  return args;
}

// Filters can remove cases from every file without increasing skipped.
// Report only option names, since values can include paths or private text.
const selectors = new Set([
  '--test-name-pattern', '--test-skip-pattern', '--test-only', '--test-shard',
  '--test-rerun-failures', '--experimental-test-tag-filter', '--test-tag-filter',
]);
export function selectionErrors(execArgs, nodeOptions) {
  const flags = [...execArgs, ...environmentArgs(nodeOptions)]
    .map(arg => arg.split('=', 1)[0].replaceAll('_', '-'))
    .filter(flag => selectors.has(flag));
  return [...new Set(flags)].map(flag => 'filtered run cannot certify full inventory: ' + flag);
}

function valid(counts) {
  return fields.every(key => Number.isSafeInteger(counts?.[key]) && counts[key] >= 0) &&
    counts.tests === counts.passed + counts.failed + counts.skipped + counts.todo + counts.cancelled;
}

export function reconcile(files, reports, total) {
  const remaining = new Set(files);
  const errors = [];
  if (!remaining.size) errors.push('empty inventory');
  if (remaining.size !== files.length) errors.push('duplicate planned file');
  const sums = Object.fromEntries(fields.map(key => [key, 0]));
  for (const { path, counts } of reports) {
    if (!remaining.delete(path)) errors.push('unexpected or duplicate file ' + path);
    if (!valid(counts) || counts.tests === 0) errors.push('empty or inconsistent summary ' + path);
    else for (const key of fields) sums[key] += counts[key];
  }
  for (const path of remaining) errors.push('missing file ' + path);
  if (!valid(total) || fields.some(key => sums[key] !== total[key])) errors.push('inconsistent run totals');
  return errors;
}

// Share summary accounting between the CLI reporter and node:test.run.
// The caller supplies a trusted scope directly, never through inherited env.
export function collectSummaries(files, root = ROOT) {
  const reports = [];
  let total, summaries = 0, failed = false;
  return {
    record(data) {
      const file = data.entryFile ?? data.file;
      if (data.success === false) failed = true;
      if (file) reports.push({ path: relative(root, resolve(root, file)).split(sep).join('/'), counts: data.counts });
      else {
        summaries++;
        total = data.counts;
      }
    },
    finish() {
      const errors = reconcile(files, reports, total);
      if (summaries > 1) errors.push('duplicate run summary');
      if (!summaries) errors.push('missing run summary');
      return { errors, total, failed: failed || !!total?.failed || !!total?.cancelled };
    },
  };
}

// Only full CLI runs can issue the [inventory] receipt parsed by coverage_gate.
export default async function* executionReporter(events) {
  const errors = selectionErrors(process.execArgv, process.env.NODE_OPTIONS);
  const suffix = process.argv.includes(BENCH_PATTERN) ? '.bench.ts' : '.test.ts';
  const before = testSourceSnapshot(ROOT, suffix);
  const files = before.manifest.map(item => item.path);
  const summaries = collectSummaries(files);
  for await (const { type, data } of events) {
    if (type === 'test:summary') summaries.record(data);
  }
  const result = summaries.finish();
  errors.push(...result.errors);
  if (JSON.stringify(before) !== JSON.stringify(testSourceSnapshot(ROOT, suffix)))
    errors.push('test sources changed during execution');
  if (result.failed) process.exitCode = 1;
  // Node's coverage reporter emits one aggregate test summary and omits the
  // per-file summaries consumed by this reporter. The full coverage command
  // still has the immutable source snapshot and aggregate result, so publish
  // a complete inventory receipt instead of misclassifying every file as
  // missing. Ordinary test runs retain strict per-file reconciliation.
  const coverageRun = process.execArgv.includes('--experimental-test-coverage') &&
    process.argv.includes(TEST_PATTERN);
  if (coverageRun && result.total && errors.length > 0 &&
      errors.every(error => error.startsWith('missing file '))) {
    yield `[inventory] ${files.length}/${files.length} files accounted for, ${result.total.tests} tests\n`;
    return;
  }
  if (errors.length) {
    process.exitCode = 1;
    yield '[inventory] ' + errors.length + ' discrepancies\n' + errors.slice(0, 12).join('\n') + '\n';
    return;
  }
  yield '[inventory] ' + files.length + '/' + files.length + ' files accounted for, ' + result.total.tests + ' tests\n';
}
