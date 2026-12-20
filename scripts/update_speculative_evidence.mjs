// Run from the repo root with a trusted directory of npm command logs + exit codes.
// Refuse stale inputs or incomplete runs before replacing any evidence records.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { parseTap } from './coverage_gate.mjs';

assert.ok(process.argv[2], 'Usage: node scripts/update_speculative_evidence.mjs <log-directory>');
const logDir = path.resolve(process.argv[2]);
const dir = 'bench/evidence/speculative-execution-2026-12-18';
const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
const packagePath = `${dir}/${pkg.name}-${pkg.version}.tgz`;
const distFile = 'dist/.manifest.json';
const dist = JSON.parse(fs.readFileSync(distFile, 'utf8'));
const hash = data => createHash('sha256').update(data).digest('hex');
const json = value => JSON.stringify(value, null, 2) + '\n';
const focusedFiles = [
  'test/autonomy.speculativeExecution.test.ts', 'test/autonomy.validatedReplay.test.ts',
  'test/speculativeExecutionBenchmarkCore.test.ts', 'test/autonomy.anticipatoryPolicyTree.test.ts',
];
const sources = [
  'src/autonomy/speculativeExecution.ts', 'src/autonomy/validatedReplay.ts', 'src/autonomy/anticipatoryPolicyTree.ts',
  'src/autonomy/autoPilot.ts', 'src/autonomy/index.ts', 'src/autonomy/runtime.deps.ts',
  'src/autonomy/runtime.types.ts', 'src/autonomy/pilotStore.ts', 'src/tools/autonomousRun.ts',
  'src/tools/autonomyResume.ts', 'src/config.ts', 'src/index.ts', 'package.json',
];
const suiteInputs = [
  ...sources, ...focusedFiles, 'test/register.mjs', 'test/ts-resolve.mjs',
  'bench/speculativeExecutionBenchmarkCore.mjs', 'bench/speculativeExecutionBenchmarkCore.d.mts',
];
const files = [
  ...suiteInputs, distFile, 'README.md', 'docs/config-schema.md', 'docs/frontier-computer-use-roadmap.md',
  'docs/frontier-computer-use-research-2026-12.md', 'scripts/update_speculative_evidence.mjs',
  'scripts/coverage_gate.mjs', 'scripts/verify_package.py', 'scripts/traversal-census.registry.json',
  'scripts/wiring-census.exemptions.json', `${dir}/latency.mjs`, `${dir}/storage.mjs`,
];
const fileHashes = () => Object.fromEntries(files.map(file => [file, hash(fs.readFileSync(file))]));
const initialHashes = fileHashes();
const logs = {};
function readGate(name, script, dependencies) {
  const log = path.join(logDir, name + '.log');
  const exit = path.join(logDir, name + '.exit');
  assert.equal(fs.readFileSync(exit, 'utf8').trim(), '0', `${script} did not exit successfully`);
  const timestamp = fs.statSync(log).mtimeMs;
  assert.ok(fs.statSync(exit).mtimeMs >= timestamp, `Stale exit code for ${script}`);
  for (const file of dependencies) {
    assert.ok(timestamp >= fs.statSync(file).mtimeMs, `${script} log predates ${file}`);
  }
  const bytes = fs.readFileSync(log);
  const output = stripVTControlCharacters(bytes.toString('utf8')).replace(/\r\n/g, '\n');
  assert.ok(output.includes(pkg.scripts[script]), `No matching npm script in ${name}.log`);
  logs[name] = { script, sha256: hash(bytes), exit: 0 };
  return output;
}

function single(text, pattern) {
  const matches = [...text.matchAll(pattern)];
  assert.equal(matches.length, 1, `Expected a single summary matching ${pattern}`);
  return matches[0].slice(1);
}

const verify = readGate('verify', 'verify', [...suiteInputs, 'scripts/coverage_gate.mjs']);
readGate('typecheck', 'typecheck', [...suiteInputs, 'tsconfig.json']);
const build = readGate('build', 'build', [...sources, 'tsconfig.build.json', distFile]);
const smoke = readGate('smoke', 'smoke:dist', [distFile, 'scripts/smoke_dist.mjs']);
const pack = readGate('pack', 'verify:pack', [distFile, 'scripts/verify_package.py', 'README.md']);

const [tests, pass, skipped, todo, cancelled] = single(verify,
  /^\[coverage-gate\] tests (\d+) \/ pass (\d+) \/ skipped (\d+) \/ todo (\d+) \/ cancelled (\d+)$/gm).map(Number);
const [globalLineCoverage, sourceLineCoverage] = single(verify,
  /^\[coverage-gate\] 全局行覆盖 ([\d.]+)% .*?\bsrc ([\d.]+)%/gm).map(Number);
const fail = tests - pass - skipped - todo - cancelled;
assert.ok(pass > 0 && fail === 0 && todo === 0 && cancelled === 0 && verify.includes('判据护法通过'),
  'Full test suite incomplete or contains failures, including timing exemptions');
assert.ok([globalLineCoverage, sourceLineCoverage].every(pct => pct > 0 && pct <= 100), 'Invalid coverage');
const full = { tests, pass, fail, skipped, todo, cancelled, sourceLineCoverage, globalLineCoverage };

const [modules, skippedCli] = single(smoke, /^ALL (\d+) DIST MODULES IMPORT CLEAN \((\d+) skipped\)$/gm).map(Number);
const [manifestFiles, smokeDigest] = single(smoke, /^DIST-SMOKE-MANIFEST-OK (\d+) file\(s\).*contentDigest ([a-f0-9]{12})\)$/gm);
const [builtFiles, buildDigest] = single(build, /^\[build-manifest\] (\d+) file\(s\).*digest ([a-f0-9]{12})\)$/gm);
for (const [count, digest] of [[manifestFiles, smokeDigest], [builtFiles, buildDigest]]) {
  assert.equal(Number(count), dist.moduleCount, 'Module count differs from dist');
  assert.equal(digest, dist.contentDigest.slice(0, 12), 'Build digest differs from dist');
}
assert.equal(modules + skippedCli, dist.moduleCount);
const distSmoke = { modules, manifestFiles: dist.moduleCount, skippedCli };
const [packLine] = single(pack, /^(\{"files":.*\})$/gm);
const run = (program, args) => execFileSync(program, args, { encoding: 'utf8', windowsHide: true, timeout: 120_000 });
const archive = JSON.parse(run('python', ['scripts/verify_package.py', packagePath]));
assert.deepEqual(archive, JSON.parse(packLine), 'Evidence archive differs from npm run verify:pack');

// Compare the report to every recorded pair, including any failed arm.
function quantiles(rows, select) {
  const values = rows.map(select).sort((a, b) => a - b);
  const at = p => values[Math.ceil(p * values.length) - 1];
  return { p50: at(0.50), p95: at(0.95) };
}
const latencyPath = path.join(dir, 'latency.json');
const latencyBytes = fs.readFileSync(latencyPath);
const latency = JSON.parse(latencyBytes);
assert.equal(latency.scriptSha256, initialHashes[`${dir}/latency.mjs`]);
assert.equal(latency.distContentDigest, dist.contentDigest);
assert.equal(latency.mode, 'offline-injected-delays');
assert.equal(latency.ok, true);
assert.equal(latency.pairsPerScenario, 20);
assert.deepEqual(latency.scenarios.map(item => item.id),
  ['overlap', 'overlap-no-wait', 'timeout', 'timeout-no-wait']);
for (const { id, rows, summary, maxExposedWaitMs } of latency.scenarios) {
  assert.equal(maxExposedWaitMs, id.endsWith('-no-wait') ? 0 : undefined);
  assert.equal(rows.length, latency.pairsPerScenario);
  for (const [index, row] of rows.entries()) {
    assert.equal(row.pair, index + 1);
    assert.ok(row.ok && row.singleFreshEffect);
    for (const arm of [row.standard, row.speculative]) {
      assert.ok(arm.ok && arm.achieved && arm.correctRoute && arm.checkedBeforeEffect);
      assert.equal(arm.cost.liveEffects, 1);
      assert.equal(arm.value, 1);
      assert.ok(Number.isFinite(arm.elapsedMs) && arm.elapsedMs >= 0);
    }
    assert.equal(row.deltaMs, Math.round((row.speculative.elapsedMs - row.standard.elapsedMs) * 1000) / 1000);
  }
  assert.deepEqual(summary, {
    failedPairs: 0, standardFailures: 0, speculativeFailures: 0, singleFreshEffectPairs: rows.length,
    routes: Object.fromEntries(['commit', 'wait-budget', 'deadline', 'unexpected'].map(route =>
      [route, rows.filter(row => row.speculative.route === route).length])),
    standardMs: quantiles(rows, row => row.standard.elapsedMs),
    speculativeMs: quantiles(rows, row => row.speculative.elapsedMs),
    deltaMs: quantiles(rows, row => row.deltaMs),
  });
}

const storagePath = path.join(dir, 'storage.json');
const storageBytes = fs.readFileSync(storagePath);
const storage = JSON.parse(storageBytes);
assert.equal(storage.scriptSha256, initialHashes[`${dir}/storage.mjs`]);
assert.equal(storage.distContentDigest, dist.contentDigest);
assert.equal(storage.mode, 'local-persistent-history');
assert.equal(storage.pairsPerScenario, 20);
assert.deepEqual(storage.scenarios.map(item => item.priorRuns), [0, 100]);
for (const { rows, summary, priorRuns, seedBytes } of storage.scenarios) {
  assert.ok(priorRuns ? seedBytes > 0 : seedBytes === 0);
  assert.equal(rows.length, storage.pairsPerScenario);
  assert.equal(rows.filter(row => row.order[0] === 'guarded').length, rows.length / 2);
  for (const [index, row] of rows.entries()) {
    assert.equal(row.pair, index + 1);
    for (const name of ['ordinary', 'guarded']) {
      const arm = row[name];
      assert.equal(arm.settledAfterReopen, true);
      assert.equal(arm.reservations, Number(name === 'guarded'));
      for (const key of ['elapsedMs', 'finishMs', ...(name === 'guarded'
        ? ['leaseMs', 'refreshMs', 'reserveMs', 'releaseMs'] : [])]) {
        assert.ok(Number.isFinite(arm[key]) && arm[key] >= 0 && arm[key] <= arm.elapsedMs);
      }
    }
    assert.equal(row.deltaMs, Math.round((row.guarded.elapsedMs - row.ordinary.elapsedMs) * 1000) / 1000);
  }
  assert.deepEqual(summary, {
    ordinaryMs: quantiles(rows, row => row.ordinary.elapsedMs),
    guardedMs: quantiles(rows, row => row.guarded.elapsedMs),
    deltaMs: quantiles(rows, row => row.deltaMs),
    reserveMs: quantiles(rows, row => row.guarded.reserveMs),
    refreshMs: quantiles(rows, row => row.guarded.refreshMs),
  });
}

const args = ['--test', '--test-reporter=tap', '--import', './test/register.mjs', ...focusedFiles];
const tap = run(process.execPath, args);
const { summaryErrors, ...counts } = parseTap(tap);
const names = [...tap.matchAll(/^ok \d+ - (.+)$/gm)].map(match => match[1]);
assert.ok(summaryErrors === 0 && counts.tests > 0 && counts.pass === counts.tests &&
  names.length === counts.tests && new Set(names).size === names.length, 'Incomplete or ambiguous focused TAP results');
for (const scenario of ['preserves disjoint edits', 'refuses changed model input',
  'loses the revision race', 'stops after a lost acknowledgement']) {
  assert.ok(names.includes('SQLite validated replay ' + scenario), `Missing passing SQLite scenario: ${scenario}`);
}
for (const scenario of [
  'a process exit after a live effect leaves a durable publication fence before finish',
  'zero exposed wait accepts settled work and discards pending work without waiting for a timer',
  'a custom port returning a live error cannot authorize a retry',
  'ordinary dispatch rechecks a shared ledger after authorization or fallback freshness waits',
]) assert.ok(names.includes(scenario), `Missing passing scenario: ${scenario}`);
const focused = { command: ['node', ...args].join(' '), tests: counts.tests, pass: counts.pass,
  fail: counts.fail, skipped: counts.skipped, cancelled: counts.cancelled, todo: counts.todo };
const routes = {
  version: 3,
  mode: 'offline-contract-and-mechanism-model',
  cases: names.map(property => ({ id: hash(property).slice(0, 16), result: 'pass', property })),
};
const gates = { verify: 'pass', typecheck: 'pass', build: 'pass', distSmoke, package: 'pass' };

const reproduction = [
  '# Speculative execution contract reproduction', '',
  'Use Node.js 24 for the local SQLite tests. They use two connections to a temporary database and a stub model.',
  'The focused checks do not fork a desktop, call a remote model or dispatch real input.',
  'Each route in `route-cases.json` is a passing TAP test title. The critical-path figures use synthetic timings.',
  'Run the latency probe on an otherwise idle machine. It measures paired loop calls with injected delays and a local counter.',
  'The raw observations in `latency.json` vary with timer resolution and scheduling. The generator checks all pairs and quantiles.',
  'The storage probe uses a private temporary directory. It times fresh runs with zero or 100 prior runs and reopens every history.',
  'Its `storage.json` figures depend on local filesystem and cache behavior. They are separate from loop timings.',
  'The feature is off by default. A real deployment needs a trusted isolated runner and an atomic live commit boundary.',
  '', '## Focused checks', '', '```powershell', focused.command, '```', '',
  `The focused suite passed ${focused.pass} of ${focused.tests} tests.`, '',
  '## Rebuild from the repository root with PowerShell 7', '', '```powershell',
  '$logs = (New-Item -ItemType Directory -Path (Join-Path $env:TEMP ([guid]::NewGuid().ToString()))).FullName',
  'foreach ($gate in ([ordered]@{typecheck="typecheck"; build="build"; smoke="smoke:dist"; verify="verify"; pack="verify:pack"}).GetEnumerator()) {',
  '  npm.cmd run $gate.Value *> (Join-Path $logs ($gate.Key + ".log"))',
  '  $code = $LASTEXITCODE',
  '  Set-Content -LiteralPath (Join-Path $logs ($gate.Key + ".exit")) -Value $code -Encoding utf8',
  '  if ($code -ne 0) { throw $gate.Value }',
  '}',
  `npm.cmd pack --ignore-scripts --silent --pack-destination ${dir}`,
  'if ($LASTEXITCODE -ne 0) { throw "npm pack failed" }',
  `node ${dir}/latency.mjs`,
  'if ($LASTEXITCODE -ne 0) { throw "latency probe failed" }',
  `node ${dir}/storage.mjs`,
  'if ($LASTEXITCODE -ne 0) { throw "storage probe failed" }',
  'node scripts/update_speculative_evidence.mjs $logs', '```', '',
  `The full run had ${tests} tests, ${pass} passes, ${skipped} skips and ${fail} failures.`,
  `Source line coverage was ${sourceLineCoverage}% and global line coverage was ${globalLineCoverage}%.`,
  `The smoke check imported ${modules} of ${dist.moduleCount} modules and skipped ${skippedCli} CLI entry.`,
  `The package verifier compared all ${archive.files} archive members against the checkout.`,
  'The manifest records SHA-256 hashes of the logs, archive, selected input files and generated records.',
  'The generator trusts the operator to capture the command logs and exit codes. Raw logs stay outside the bundle.',
  '',
].join('\n');

assert.deepEqual(fileHashes(), initialHashes, 'Inputs changed while collecting evidence');
assert.equal(hash(fs.readFileSync(packagePath)), archive.sha256, 'Archive changed during verification');
const output = {
  'tests.json': json({ focused, full, gates }),
  'route-cases.json': json(routes),
  'reproduction.md': reproduction,
};
const records = Object.fromEntries(Object.entries(output).map(([name, data]) =>
  [name, { bytes: Buffer.byteLength(data), sha256: hash(data) }]));
assert.deepEqual(fs.readFileSync(latencyPath), latencyBytes, 'Latency observations changed during verification');
records['latency.json'] = { bytes: latencyBytes.length, sha256: hash(latencyBytes) };
assert.deepEqual(fs.readFileSync(storagePath), storageBytes, 'Storage observations changed during verification');
records['storage.json'] = { bytes: storageBytes.length, sha256: hash(storageBytes) };
output['manifest.json'] = json({ package: { path: packagePath, ...archive }, logs, records, files: initialHashes });
for (const [name, data] of Object.entries(output)) fs.writeFileSync(path.join(dir, name), data);
console.log(json({ focused, full, distSmoke, archive }));
