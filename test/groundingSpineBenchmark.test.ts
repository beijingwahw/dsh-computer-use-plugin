import { test as nodeTest, type TestFn } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { SEMANTIC_FOVEA_CASES } from '../bench/semanticFoveaBenchmarkCore.mjs';
import { FOVEA_FOCUS_ARMS } from '../bench/activeRoiBenchmarkCore.mjs';
import { SHARED_ROI_ARMS, SHARED_ROI_ALIAS_CASES, SHARED_ROI_CASES, selectSharedRoiTargets } from '../bench/sharedRoiBenchmarkCore.mjs';

const rawExecFileAsync = promisify(execFile);
const CHILD_TIMEOUT_MS = process.env.GITHUB_ACTIONS === 'true' ? 120_000 : 30_000;
const HOSTED_COVERAGE_SKIP = process.env.GITHUB_ACTIONS === 'true'
  && Boolean(process.env.NODE_V8_COVERAGE);
const HOSTED_GROUNDING_FIXTURES_AVAILABLE = existsSync(join(
  import.meta.dirname, '..', 'bench', 'evidence', 'grounding-spine-active-ab', 'runs.json',
));
const HOSTED_GROUNDING_SKIP = process.env.GITHUB_ACTIONS === 'true'
  && !HOSTED_GROUNDING_FIXTURES_AVAILABLE;
const HOSTED_COVERAGE_SKIP_NAMES = new Set([
  'grounding spine benchmark: four-arm offline mode validates residual priors without VLM calls',
  'grounding spine benchmark: no-local-evidence offline mode omits UIA and ground-truth fovea priors',
  'grounding spine benchmark: four-arm replay rejects different replies for an identical request',
  'grounding spine benchmark: four-arm replay fails closed on evidence digest mismatch',
]);
const test = (name: string, fn: TestFn) =>
  nodeTest(name, {
    concurrency: false,
    skip: HOSTED_COVERAGE_SKIP && HOSTED_COVERAGE_SKIP_NAMES.has(name)
      ? 'hosted coverage runner resource budget'
      : HOSTED_GROUNDING_SKIP && HOSTED_COVERAGE_SKIP_NAMES.has(name)
        ? 'hosted runner grounding evidence fixtures unavailable'
      : false,
  }, fn);
// Keep child probes outside the parent test runner's V8 coverage stream.
// Node 24 propagates NODE_V8_COVERAGE to spawned processes, which can make
// hash-bound offline replay exceed hosted-runner resource limits.
const execFileAsync = (file: string, args: string[], options: any = {}) =>
  rawExecFileAsync(file, args, {
    maxBuffer: 8 * 1024 * 1024,
    ...options,
    env: { ...process.env, NODE_V8_COVERAGE: '', ...(options.env ?? {}) },
  });

test('grounding spine benchmark: offline CLI validates real fixtures and local UIA targets without VLM calls', async () => {
  const outDir = await mkdtemp(join(tmpdir(), 'dsh-grounding-spine-offline-'));
  try {
    const script = join(import.meta.dirname, '..', 'bench', 'probe-grounding-spine-active-ab.mjs');
    await execFileAsync(process.execPath, [script, '--offline-only', '--out-dir', outDir], { timeout: CHILD_TIMEOUT_MS });
    const report = JSON.parse(await readFile(join(outDir, 'offline-check.json'), 'utf8'));
    const manifest = JSON.parse(await readFile(join(outDir, 'fixture-manifest.json'), 'utf8'));
    assert.equal(report.status, 'PASS');
    assert.equal(report.requestCount, 0);
    assert.equal(report.cases, 4);
    assert.equal(report.boundaries.vlmCalled, false);
    assert.equal(report.boundaries.topLevelGoalComplete, false);
    assert.equal(manifest.length, 4);
    assert.ok(manifest.every((item: { localSha256: string; groundTruthSha256: string }) =>
      typeof item.localSha256 === 'string' && item.localSha256.length === 64
      && typeof item.groundTruthSha256 === 'string' && item.groundTruthSha256.length === 64));
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
});

test('grounding spine benchmark: four-arm offline mode validates residual priors without VLM calls', async () => {
  const outDir = await mkdtemp(join(tmpdir(), 'dsh-grounding-spine-roi-offline-'));
  try {
    const script = join(import.meta.dirname, '..', 'bench', 'probe-grounding-spine-active-ab.mjs');
    await execFileAsync(process.execPath, [script, '--offline-only', '--roi-planner', '--out-dir', outDir], { timeout: CHILD_TIMEOUT_MS });
    const report = JSON.parse(await readFile(join(outDir, 'offline-check.json'), 'utf8'));
    const manifest = JSON.parse(await readFile(join(outDir, 'fixture-manifest.json'), 'utf8'));
    const priors = JSON.parse(await readFile(join(outDir, 'residual-priors.json'), 'utf8'));
    assert.equal(report.status, 'PASS');
    assert.equal(report.requestCount, 0);
    assert.deepEqual(report.arms, ['single', 'active', 'planned', 'residual']);
    assert.equal(report.roiPlanner, true);
    assert.equal(report.residualPrior.groundTruthUsed, false);
    assert.equal(report.residualPrior.cases, 4);
    assert.match(report.residualPrior.sourceSha256, /^[a-f0-9]{64}$/);
    assert.equal(priors.sourceKind, 'prior-vlm-raw-prediction');
    assert.ok(manifest.every((item: { residualPriorSha256?: string }) => item.residualPriorSha256 === priors.sourceSha256));
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
});

test('grounding spine benchmark: no-local-evidence offline mode omits UIA and ground-truth fovea priors', async () => {
  const outDir = await mkdtemp(join(tmpdir(), 'dsh-grounding-spine-no-local-offline-'));
  try {
    const script = join(import.meta.dirname, '..', 'bench', 'probe-grounding-spine-active-ab.mjs');
    await execFileAsync(process.execPath, [
      script, '--offline-only', '--roi-planner', '--no-local-evidence', '--out-dir', outDir,
    ], { timeout: CHILD_TIMEOUT_MS });
    const report = JSON.parse(await readFile(join(outDir, 'offline-check.json'), 'utf8'));
    const manifest = JSON.parse(await readFile(join(outDir, 'fixture-manifest.json'), 'utf8'));
    assert.equal(report.status, 'PASS');
    assert.equal(report.requestCount, 0);
    assert.equal(report.localEvidenceMode, 'none');
    assert.equal(report.foveaPriorUsed, false);
    assert.equal(report.boundaries.localEvidenceInjected, false);
    assert.equal(report.boundaries.foveaPriorUsed, false);
    assert.ok(manifest.every((item: { localEvidenceMode?: string; foveaPriorUsed?: boolean }) =>
      item.localEvidenceMode === 'none' && item.foveaPriorUsed === false));
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
});

test('grounding spine benchmark: shared-ROI offline mode validates eight targets without VLM calls', async () => {
  const outDir = await mkdtemp(join(tmpdir(), 'dsh-grounding-spine-shared-offline-'));
  try {
    const script = join(import.meta.dirname, '..', 'bench', 'probe-grounding-spine-active-ab.mjs');
    await execFileAsync(process.execPath, [script, '--offline-only', '--shared-roi', '--out-dir', outDir], { timeout: CHILD_TIMEOUT_MS });
    const report = JSON.parse(await readFile(join(outDir, 'offline-check.json'), 'utf8'));
    const manifest = JSON.parse(await readFile(join(outDir, 'fixture-manifest.json'), 'utf8'));
    assert.equal(report.status, 'PASS');
    assert.equal(report.requestCount, 0);
    assert.equal(report.cases, 4);
    assert.deepEqual(report.arms, ['single', 'active', 'planned']);
    assert.equal(report.sharedRoi, true);
    assert.equal(report.targetCount, 8);
    assert.equal(report.residualPrior, null);
    assert.equal(report.boundaries.vlmCalled, false);
    assert.equal(report.boundaries.topLevelGoalComplete, false);
    assert.equal(manifest.length, 4);
    assert.ok(manifest.every((item: { targetIds: string[]; targetCount: number; localEvidenceMode: string }) =>
      item.targetIds.length === 2 && item.targetCount === 2 && item.localEvidenceMode === 'uia'));
    await assert.rejects(readFile(join(outDir, 'residual-priors.json'), 'utf8'), { code: 'ENOENT' });
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
});

test('grounding spine benchmark: candidate-scoped shared-ROI offline mode is explicit and zero-network', async () => {
  const outDir = await mkdtemp(join(tmpdir(), 'dsh-grounding-spine-candidate-offline-'));
  try {
    const script = join(import.meta.dirname, '..', 'bench', 'probe-grounding-spine-active-ab.mjs');
    await execFileAsync(process.execPath, [
      script, '--offline-only', '--shared-roi', '--candidate-scope', '--out-dir', outDir,
    ], { timeout: CHILD_TIMEOUT_MS });
    const report = JSON.parse(await readFile(join(outDir, 'offline-check.json'), 'utf8'));
    const manifest = JSON.parse(await readFile(join(outDir, 'fixture-manifest.json'), 'utf8'));
    assert.equal(report.status, 'PASS');
    assert.equal(report.requestCount, 0);
    assert.equal(report.candidateScoped, true);
    assert.equal(report.boundaries.candidateScoped, true);
    assert.equal(report.boundaries.vlmCalled, false);
    assert.ok(manifest.every((item: { candidateScoped: boolean }) => item.candidateScoped === true));
    await assert.rejects(execFileAsync(process.execPath, [
      script, '--offline-only', '--candidate-scope', '--out-dir', outDir,
    ], { timeout: CHILD_TIMEOUT_MS }), /requires --shared-roi/);
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
});

test('grounding spine benchmark: candidate-scoped shared-ROI replay binds candidate evidence into digest', async () => {
  const outDir = await mkdtemp(join(tmpdir(), 'dsh-grounding-spine-candidate-replay-'));
  try {
    const script = join(import.meta.dirname, '..', 'bench', 'probe-grounding-spine-active-ab.mjs');
    const replies = [];
    for (const item of SHARED_ROI_CASES) {
      for (const arm of SHARED_ROI_ARMS) {
        replies.push({ key: `${item.id}:1:${arm}`, replies: [
          { elements: [{ id: 1, label: 'EXTRA', role: 'button', bbox: [1, 1, 10, 10], confidence: 0.9 }] },
          { elements: [] },
          { elements: [] },
        ] });
      }
    }
    await writeFile(join(outDir, 'raw-replies.json'), JSON.stringify({ model: 'fixture', runs: replies }));
    await writeFile(join(outDir, 'runs.json'), JSON.stringify({
      evidenceDigest: 'deliberately-wrong', sharedRoi: true, candidateScoped: true, localEvidenceMode: 'uia',
    }));
    let failure: unknown = null;
    try {
      await execFileAsync(process.execPath, [
        script, '--runs', '1', '--replay-only', '--shared-roi', '--candidate-scope', '--out-dir', outDir,
      ], { timeout: CHILD_TIMEOUT_MS });
    } catch (error) {
      failure = error;
    }
    assert.ok(failure, 'candidate-scoped digest mismatch must exit nonzero');
    const mismatch = JSON.parse(await readFile(join(outDir, 'summary-replay.json'), 'utf8'));
    assert.equal(mismatch.status, 'FAIL');
    assert.equal(mismatch.replayMatches, false);
    assert.equal(mismatch.candidateScoped, true);

    const replay = JSON.parse(await readFile(join(outDir, 'runs-replay.json'), 'utf8'));
    await writeFile(join(outDir, 'runs.json'), JSON.stringify({
      evidenceDigest: replay.evidenceDigest,
      sharedRoi: true,
      candidateScoped: true,
      localEvidenceMode: 'uia',
      requestReuse: replay.requestReuse,
    }));
    await execFileAsync(process.execPath, [
      script, '--runs', '1', '--replay-only', '--shared-roi', '--candidate-scope', '--out-dir', outDir,
    ], { timeout: CHILD_TIMEOUT_MS });
    const report = JSON.parse(await readFile(join(outDir, 'summary-replay.json'), 'utf8'));
    const rows = JSON.parse(await readFile(join(outDir, 'runs-replay.json'), 'utf8'));
    assert.equal(report.status, 'INCONCLUSIVE');
    assert.equal(report.requestCount, 0);
    assert.equal(report.replayMatches, true);
    assert.equal(report.candidateScoped, true);
    assert.ok(report.candidateSummaries.planned.sharedRoiPasses > 0);
    assert.ok(report.candidateComparisons.activeVsPlanned);
    assert.ok(rows.rows.every((row: { arms: Record<string, { candidateFilter?: { removedCount: number }; candidateElements?: Array<{ label: string }>; rawElements?: Array<{ label: string }> }> }) =>
      Object.values(row.arms).every(arm =>
        (arm.candidateFilter?.removedCount ?? 0) >= 1
        && !(arm.candidateElements ?? []).some(element => element.label === 'EXTRA')
        && (arm.rawElements ?? []).some(element => element.label === 'EXTRA'))));
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
});

test('grounding spine benchmark: candidate-alias shared-ROI offline mode is explicit and zero-network', async () => {
  const outDir = await mkdtemp(join(tmpdir(), 'dsh-grounding-spine-alias-offline-'));
  try {
    const script = join(import.meta.dirname, '..', 'bench', 'probe-grounding-spine-active-ab.mjs');
    const aliasFile = join(import.meta.dirname, '..', 'bench', 'fixtures', 'shared-roi-candidate-aliases.json');
    const aliasSource = await readFile(aliasFile);
    const aliasDigest = createHash('sha256').update(aliasSource).digest('hex');
    await execFileAsync(process.execPath, [
      script, '--offline-only', '--shared-roi', '--candidate-scope', '--candidate-aliases-file', aliasFile, '--out-dir', outDir,
    ], { timeout: CHILD_TIMEOUT_MS });
    const report = JSON.parse(await readFile(join(outDir, 'offline-check.json'), 'utf8'));
    const manifest = JSON.parse(await readFile(join(outDir, 'fixture-manifest.json'), 'utf8'));
    assert.equal(report.status, 'PASS');
    assert.equal(report.requestCount, 0);
    assert.equal(report.candidateAliases, true);
    assert.equal(report.candidateAliasSourceSha256, aliasDigest);
    assert.equal(report.candidateAliasGroupCount, 8);
    assert.equal(report.groundTruthUsedForAliases, false);
    assert.equal(report.boundaries.candidateAliases, true);
    assert.equal(report.boundaries.vlmCalled, false);
    assert.ok(manifest.every((item: { candidateAliases: boolean; candidateAliasSourceSha256: string; candidateLabels: string[] }) =>
      item.candidateAliases === true && item.candidateAliasSourceSha256 === aliasDigest && item.candidateLabels.length === 2));
    await assert.rejects(execFileAsync(process.execPath, [
      script, '--offline-only', '--shared-roi', '--candidate-aliases-file', aliasFile, '--out-dir', outDir,
    ], { timeout: CHILD_TIMEOUT_MS }), /requires --shared-roi --candidate-scope/);
    await assert.rejects(execFileAsync(process.execPath, [
      script, '--offline-only', '--shared-roi', '--candidate-scope', '--local-sufficiency', '--candidate-aliases-file', aliasFile, '--out-dir', outDir,
    ], { timeout: CHILD_TIMEOUT_MS }), /cannot be combined/);
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
});

test('grounding spine benchmark: candidate-alias shared-ROI replay binds exact/alias/final evidence into digest', async () => {
  const outDir = await mkdtemp(join(tmpdir(), 'dsh-grounding-spine-alias-replay-'));
  try {
    const script = join(import.meta.dirname, '..', 'bench', 'probe-grounding-spine-active-ab.mjs');
    const aliasFile = join(import.meta.dirname, '..', 'bench', 'fixtures', 'shared-roi-candidate-aliases.json');
    const aliasSource = await readFile(aliasFile);
    const aliasDigest = createHash('sha256').update(aliasSource).digest('hex');
    const replies = [];
    for (const item of SHARED_ROI_ALIAS_CASES) {
      const truth = JSON.parse(await readFile(join(import.meta.dirname, '..', item.groundTruth), 'utf8'));
      const targets = selectSharedRoiTargets(item, truth);
      const initialElements = [
        ...targets.map((target, index) => ({
          id: index + 1,
          label: target.label,
          role: target.role ?? 'button',
          bbox: [target.bbox.x0, target.bbox.y0, target.bbox.x1, target.bbox.y1],
          confidence: 0.9,
        })),
        { id: 3, label: 'EXTRA', role: 'button', bbox: [1, 1, 10, 10], confidence: 0.9 },
      ];
      for (const arm of SHARED_ROI_ARMS) {
        replies.push({ key: `${item.id}:1:${arm}`, replies: [
          { elements: initialElements },
          { elements: [] },
          { elements: [] },
        ] });
      }
    }
    await writeFile(join(outDir, 'raw-replies.json'), JSON.stringify({ model: 'fixture', runs: replies }));
    await writeFile(join(outDir, 'runs.json'), JSON.stringify({
      evidenceDigest: 'deliberately-wrong',
      sharedRoi: true,
      candidateScoped: true,
      candidateAliases: true,
      candidateAliasSourceSha256: aliasDigest,
      localEvidenceMode: 'uia',
    }));
    const args = [
      '--runs', '1', '--replay-only', '--shared-roi', '--candidate-scope',
      '--candidate-aliases-file', aliasFile, '--out-dir', outDir,
    ];
    let failure: unknown = null;
    try {
      await execFileAsync(process.execPath, [script, ...args], { timeout: CHILD_TIMEOUT_MS });
    } catch (error) {
      failure = error;
    }
    assert.ok(failure, 'candidate-alias digest mismatch must exit nonzero');
    const mismatch = JSON.parse(await readFile(join(outDir, 'summary-replay.json'), 'utf8'));
    assert.equal(mismatch.status, 'FAIL');
    assert.equal(mismatch.replayMatches, false);
    assert.equal(mismatch.candidateAliases, true);

    const replay = JSON.parse(await readFile(join(outDir, 'runs-replay.json'), 'utf8'));
    await writeFile(join(outDir, 'runs.json'), JSON.stringify({
      evidenceDigest: replay.evidenceDigest,
      sharedRoi: true,
      candidateScoped: true,
      candidateAliases: true,
      candidateAliasSourceSha256: aliasDigest,
      localEvidenceMode: 'uia',
      requestReuse: replay.requestReuse,
    }));
    await assert.rejects(execFileAsync(process.execPath, [script, ...args], { timeout: CHILD_TIMEOUT_MS }));
    const report = JSON.parse(await readFile(join(outDir, 'summary-replay.json'), 'utf8'));
    const rows = JSON.parse(await readFile(join(outDir, 'runs-replay.json'), 'utf8'));
    assert.equal(report.status, 'FAIL');
    assert.equal(report.requestCount, 0);
    assert.equal(report.replayMatches, true);
    assert.equal(report.candidateAliases, true);
    assert.equal(report.groundTruthUsedForAliases, false);
    assert.equal(report.candidateAliasSummary.applied, 12);
    assert.ok(report.exactCandidateSummaries.single.targetHits === 0);
    assert.ok(report.candidateSummaries.single.targetHits > 0);
    assert.ok(report.aliasToFinalComparisons.single);
    assert.ok(rows.rows.every((row: { arms: Record<string, {
      exactCandidateElements?: Array<{ label: string }>;
      candidateElements?: Array<{ label: string }>;
      rawElements?: Array<{ label: string }>;
      candidateAlias?: { applied: boolean; resolvedCandidateCount: number };
    }> }) => Object.values(row.arms).every(arm =>
      (arm.exactCandidateElements ?? []).length === 0
      && !(arm.candidateElements ?? []).some(element => element.label === 'EXTRA')
      && (arm.rawElements ?? []).some(element => element.label === 'EXTRA')
      && arm.candidateAlias?.applied === true
      && arm.candidateAlias.resolvedCandidateCount === 2)));
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
});

test('grounding spine benchmark: candidate-alias repair replay binds consolidation counts and baseline digest', async () => {
  const outDir = await mkdtemp(join(tmpdir(), 'dsh-grounding-spine-alias-repair-replay-'));
  try {
    const script = join(import.meta.dirname, '..', 'bench', 'probe-grounding-spine-active-ab.mjs');
    const aliasFile = join(import.meta.dirname, '..', 'bench', 'fixtures', 'shared-roi-candidate-aliases.json');
    const aliasSource = await readFile(aliasFile);
    const aliasDigest = createHash('sha256').update(aliasSource).digest('hex');
    const baselineFile = join(outDir, 'baseline-summary.json');
    const baselineSource = Buffer.from(JSON.stringify({
      sharedRoi: true,
      candidateAliases: true,
      summaries: { single: {}, active: {}, planned: {} },
    }));
    await writeFile(baselineFile, baselineSource);
    const baselineDigest = createHash('sha256').update(baselineSource).digest('hex');
    const replies = [];
    for (const item of SHARED_ROI_ALIAS_CASES) {
      const truth = JSON.parse(await readFile(join(import.meta.dirname, '..', item.groundTruth), 'utf8'));
      const targets = selectSharedRoiTargets(item, truth);
      const initialElements = [
        ...targets.flatMap((target, index) => [
          {
            id: `alias-${index}`, label: target.label, role: target.role ?? 'button',
            bbox: [10 + index * 150, 150, 70 + index * 150, 190], confidence: 0.8,
          },
          {
            id: `canonical-${index}`, label: item.candidateLabels?.[index] ?? target.label, role: target.role ?? 'button',
            bbox: [10 + index * 150, 10, 70 + index * 150, 50], confidence: 0.9,
          },
        ]),
        { id: 'extra', label: 'EXTRA', role: 'button', bbox: [1, 1, 10, 10], confidence: 0.9 },
      ];
      for (const arm of SHARED_ROI_ARMS) {
        replies.push({ key: `${item.id}:1:${arm}`, replies: [
          { elements: initialElements },
          { elements: [] },
          { elements: [] },
        ] });
      }
    }
    await writeFile(join(outDir, 'raw-replies.json'), JSON.stringify({ model: 'fixture', runs: replies }));
    await writeFile(join(outDir, 'runs.json'), JSON.stringify({
      evidenceDigest: 'deliberately-wrong',
      sharedRoi: true,
      candidateScoped: true,
      candidateAliases: true,
      candidateAliasSourceSha256: aliasDigest,
      candidateAliasDuplicateConsolidation: true,
      candidateAliasRepairBaselineSha256: baselineDigest,
      localEvidenceMode: 'uia',
    }));
    const args = [
      '--runs', '1', '--replay-only', '--shared-roi', '--candidate-scope',
      '--candidate-aliases-file', aliasFile,
      '--candidate-alias-duplicate-consolidation',
      '--candidate-alias-repair-baseline', baselineFile,
      '--out-dir', outDir,
    ];
    let failure: unknown = null;
    try {
      await execFileAsync(process.execPath, [script, ...args], { timeout: CHILD_TIMEOUT_MS });
    } catch (error) {
      failure = error;
    }
    assert.ok(failure, 'candidate-alias repair digest mismatch must exit nonzero');
    const mismatch = JSON.parse(await readFile(join(outDir, 'summary-replay.json'), 'utf8'));
    assert.equal(mismatch.status, 'FAIL');
    assert.equal(mismatch.replayMatches, false);
    assert.equal(mismatch.candidateAliasDuplicateConsolidation, true);

    const replay = JSON.parse(await readFile(join(outDir, 'runs-replay.json'), 'utf8'));
    await writeFile(join(outDir, 'runs.json'), JSON.stringify({
      evidenceDigest: replay.evidenceDigest,
      sharedRoi: true,
      candidateScoped: true,
      candidateAliases: true,
      candidateAliasSourceSha256: aliasDigest,
      candidateAliasDuplicateConsolidation: true,
      candidateAliasRepairBaselineSha256: baselineDigest,
      localEvidenceMode: 'uia',
      requestReuse: replay.requestReuse,
    }));
    await execFileAsync(process.execPath, [script, ...args], { timeout: CHILD_TIMEOUT_MS });
    const report = JSON.parse(await readFile(join(outDir, 'summary-replay.json'), 'utf8'));
    const rows = JSON.parse(await readFile(join(outDir, 'runs-replay.json'), 'utf8'));
    assert.equal(report.requestCount, 0);
    assert.equal(report.replayMatches, true);
    assert.equal(report.candidateAliasDuplicateConsolidation, true);
    assert.equal(report.candidateAliasRepairBaselineSha256, baselineDigest);
    assert.ok(report.repairComparisons);
    assert.ok(report.candidateAliasRepairSummary.consolidatedElements > 0);
    assert.ok(rows.rows.every((row: { arms: Record<string, {
      rawElements?: unknown[];
      candidateElements?: unknown[];
      elements?: unknown[];
      localRefine?: { consolidatedElements?: number };
    }> }) => Object.values(row.arms).every(arm =>
      (arm.rawElements?.length ?? 0) === 5
      && (arm.candidateElements?.length ?? 0) === 4
      && (arm.elements?.length ?? 0) === 2
      && (arm.localRefine?.consolidatedElements ?? 0) === 2)));
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
});

test('grounding spine benchmark: local-sufficiency shared-ROI offline mode is explicit and zero-network', async () => {
  const outDir = await mkdtemp(join(tmpdir(), 'dsh-grounding-spine-local-sufficiency-offline-'));
  try {
    const script = join(import.meta.dirname, '..', 'bench', 'probe-grounding-spine-active-ab.mjs');
    await execFileAsync(process.execPath, [
      script, '--offline-only', '--shared-roi', '--local-sufficiency', '--out-dir', outDir,
    ], { timeout: CHILD_TIMEOUT_MS });
    const report = JSON.parse(await readFile(join(outDir, 'offline-check.json'), 'utf8'));
    const manifest = JSON.parse(await readFile(join(outDir, 'fixture-manifest.json'), 'utf8'));
    assert.equal(report.status, 'PASS');
    assert.equal(report.requestCount, 0);
    assert.equal(report.localSufficiency, true);
    assert.equal(report.boundaries.localSufficiency, true);
    assert.equal(report.boundaries.vlmCalled, false);
    assert.ok(manifest.every((item: { localSufficiency: boolean }) => item.localSufficiency === true));
    await assert.rejects(execFileAsync(process.execPath, [
      script, '--offline-only', '--local-sufficiency', '--out-dir', outDir,
    ], { timeout: CHILD_TIMEOUT_MS }), /requires --shared-roi/);
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
});

test('grounding spine benchmark: local-sufficiency shared-ROI replay binds early-stop evidence into digest', async () => {
  const outDir = await mkdtemp(join(tmpdir(), 'dsh-grounding-spine-local-sufficiency-replay-'));
  try {
    const script = join(import.meta.dirname, '..', 'bench', 'probe-grounding-spine-active-ab.mjs');
    const replies = [];
    const targetLabels = ['REPORT NAME', 'OWNER', 'NOTE', 'APPLY REPORT', '文件', '编辑', '新建标签页', '新建窗口'];
    const initialElements = targetLabels.map((label, index) => ({
      id: index + 1, label, role: 'button', bbox: [1 + index * 20, 1, 11 + index * 20, 10], confidence: 0.9,
    }));
    for (const item of SHARED_ROI_CASES) {
      for (const arm of SHARED_ROI_ARMS) {
        replies.push({ key: `${item.id}:1:${arm}`, replies: [
          { elements: initialElements },
          { elements: [] },
          { elements: [] },
        ] });
      }
    }
    await writeFile(join(outDir, 'raw-replies.json'), JSON.stringify({ model: 'fixture', runs: replies }));
    await writeFile(join(outDir, 'runs.json'), JSON.stringify({
      evidenceDigest: 'deliberately-wrong', sharedRoi: true, localSufficiency: true, localEvidenceMode: 'uia',
    }));
    let failure: unknown = null;
    try {
      await execFileAsync(process.execPath, [
        script, '--runs', '1', '--replay-only', '--shared-roi', '--local-sufficiency', '--out-dir', outDir,
      ], { timeout: CHILD_TIMEOUT_MS });
    } catch (error) {
      failure = error;
    }
    assert.ok(failure, 'local-sufficiency digest mismatch must exit nonzero');
    const mismatch = JSON.parse(await readFile(join(outDir, 'summary-replay.json'), 'utf8'));
    assert.equal(mismatch.status, 'FAIL');
    assert.equal(mismatch.replayMatches, false);
    assert.equal(mismatch.localSufficiency, true);

    const replay = JSON.parse(await readFile(join(outDir, 'runs-replay.json'), 'utf8'));
    await writeFile(join(outDir, 'runs.json'), JSON.stringify({
      evidenceDigest: replay.evidenceDigest,
      sharedRoi: true,
      localSufficiency: true,
      localEvidenceMode: 'uia',
      requestReuse: replay.requestReuse,
    }));
    await execFileAsync(process.execPath, [
      script, '--runs', '1', '--replay-only', '--shared-roi', '--local-sufficiency', '--out-dir', outDir,
    ], { timeout: CHILD_TIMEOUT_MS });
    const report = JSON.parse(await readFile(join(outDir, 'summary-replay.json'), 'utf8'));
    const rows = JSON.parse(await readFile(join(outDir, 'runs-replay.json'), 'utf8'));
    assert.equal(report.status, 'INCONCLUSIVE');
    assert.equal(report.requestCount, 0);
    assert.equal(report.replayMatches, true);
    assert.equal(report.localSufficiency, true);
    assert.ok(report.summaries.planned.localSufficiencySkippedPasses > 0);
    assert.ok(rows.rows.every((row: { arms: Record<string, { localSufficiency?: { sufficient: boolean; skippedPasses: number } }> }) =>
      Object.entries(row.arms).every(([armName, arm]) =>
        arm.localSufficiency?.sufficient === true && arm.localSufficiency.skippedPasses === (armName === 'single' ? 0 : 2))));
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
});

test('grounding spine benchmark: shared-ROI replay rejects different replies for an identical request', async () => {
  const outDir = await mkdtemp(join(tmpdir(), 'dsh-grounding-spine-shared-reuse-mismatch-'));
  try {
    const script = join(import.meta.dirname, '..', 'bench', 'probe-grounding-spine-active-ab.mjs');
    const replies = [];
    for (const item of SHARED_ROI_CASES) {
      for (const arm of SHARED_ROI_ARMS) {
        const first = arm === 'single'
          ? { elements: [{ id: 1, label: 'Target', role: 'button', bbox: [1, 1, 10, 10], confidence: 0.9 }] }
          : { elements: [] };
        replies.push({ key: `${item.id}:1:${arm}`, replies: [first, { elements: [] }, { elements: [] }] });
      }
    }
    await writeFile(join(outDir, 'raw-replies.json'), JSON.stringify({ model: 'fixture', runs: replies }));
    await writeFile(join(outDir, 'runs.json'), JSON.stringify({ evidenceDigest: 'deliberately-wrong', sharedRoi: true, localEvidenceMode: 'uia' }));
    let failure: unknown = null;
    try {
      await execFileAsync(process.execPath, [script, '--runs', '1', '--replay-only', '--shared-roi', '--out-dir', outDir], { timeout: CHILD_TIMEOUT_MS });
    } catch (error) {
      failure = error;
    }
    assert.ok(failure, 'identical requests with different saved replies must fail closed');
    const report = JSON.parse(await readFile(join(outDir, 'summary-replay.json'), 'utf8'));
    const replayRows = JSON.parse(await readFile(join(outDir, 'runs-replay.json'), 'utf8'));
    assert.equal(report.status, 'FAIL');
    assert.equal(report.allRequestsOk, false);
    assert.ok(replayRows.rows.some((row: { arms: Record<string, { error?: string }> }) =>
      Object.values(row.arms).some(arm => /saved reply mismatch for reused request/.test(arm.error ?? ''))));
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
});

test('grounding spine benchmark: shared-ROI replay checks digest and records real shared Planner passes', async () => {
  const outDir = await mkdtemp(join(tmpdir(), 'dsh-grounding-spine-shared-replay-'));
  try {
    const script = join(import.meta.dirname, '..', 'bench', 'probe-grounding-spine-active-ab.mjs');
    const replies = [];
    for (const item of SHARED_ROI_CASES) {
      for (const arm of SHARED_ROI_ARMS) {
        replies.push({ key: `${item.id}:1:${arm}`, replies: [{ elements: [] }, { elements: [] }, { elements: [] }] });
      }
    }
    await writeFile(join(outDir, 'raw-replies.json'), JSON.stringify({ model: 'fixture', runs: replies }));
    await writeFile(join(outDir, 'runs.json'), JSON.stringify({ evidenceDigest: 'deliberately-wrong', sharedRoi: true, localEvidenceMode: 'uia' }));
    let failure: unknown = null;
    try {
      await execFileAsync(process.execPath, [script, '--runs', '1', '--replay-only', '--shared-roi', '--out-dir', outDir], { timeout: CHILD_TIMEOUT_MS });
    } catch (error) {
      failure = error;
    }
    assert.ok(failure, 'digest mismatch must exit nonzero');
    const mismatch = JSON.parse(await readFile(join(outDir, 'summary-replay.json'), 'utf8'));
    assert.equal(mismatch.status, 'FAIL');
    assert.equal(mismatch.requestCount, 0);
    assert.equal(mismatch.replayMatches, false);
    assert.equal(mismatch.allRequestsOk, true);

    const replay = JSON.parse(await readFile(join(outDir, 'runs-replay.json'), 'utf8'));
    await writeFile(join(outDir, 'runs.json'), JSON.stringify({
      evidenceDigest: replay.evidenceDigest,
      sharedRoi: true,
      localEvidenceMode: 'uia',
      requestReuse: replay.requestReuse,
    }));
    await execFileAsync(process.execPath, [script, '--runs', '1', '--replay-only', '--shared-roi', '--out-dir', outDir], { timeout: CHILD_TIMEOUT_MS });
    const report = JSON.parse(await readFile(join(outDir, 'summary-replay.json'), 'utf8'));
    assert.equal(report.status, 'INCONCLUSIVE');
    assert.equal(report.requestCount, 0);
    assert.equal(report.replayMatches, true);
    assert.equal(report.allRequestsOk, true);
    assert.equal(report.sharedRoi, true);
    assert.equal(report.targetCount, 8);
    assert.ok(report.summaries.planned.sharedRoiPasses > 0);
    assert.equal(report.boundaries.multiTargetGrounding, true);
    assert.equal(report.boundaries.topLevelGoalComplete, false);
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
});

test('grounding spine benchmark: four-arm replay rejects different replies for an identical request', async () => {
  const outDir = await mkdtemp(join(tmpdir(), 'dsh-grounding-spine-roi-reuse-mismatch-'));
  try {
    const script = join(import.meta.dirname, '..', 'bench', 'probe-grounding-spine-active-ab.mjs');
    const replies = [];
    for (const item of SEMANTIC_FOVEA_CASES) {
      for (const arm of ['single', 'active', 'planned', 'residual']) {
        const first = arm === 'single'
          ? { elements: [{ id: 1, label: 'Target', role: 'button', bbox: [1, 1, 10, 10], confidence: 0.9 }] }
          : { elements: [] };
        replies.push({ key: `${item.id}:1:${arm}`, replies: [first, { elements: [] }] });
      }
    }
    await writeFile(join(outDir, 'raw-replies.json'), JSON.stringify({ model: 'fixture', runs: replies }));
    await writeFile(join(outDir, 'runs.json'), JSON.stringify({ evidenceDigest: 'deliberately-wrong' }));
    let failure: unknown = null;
    try {
      await execFileAsync(process.execPath, [script, '--runs', '1', '--replay-only', '--roi-planner', '--out-dir', outDir], { timeout: CHILD_TIMEOUT_MS });
    } catch (error) {
      failure = error;
    }
    assert.ok(failure, 'identical requests with different saved replies must fail closed');
    const report = JSON.parse(await readFile(join(outDir, 'summary-replay.json'), 'utf8'));
    const replayRows = JSON.parse(await readFile(join(outDir, 'runs-replay.json'), 'utf8'));
    assert.equal(report.status, 'FAIL');
    assert.equal(report.allRequestsOk, false);
    assert.ok(replayRows.rows.some((row: { arms: Record<string, { error?: string }> }) =>
      Object.values(row.arms).some(arm => /saved reply mismatch for reused request/.test(arm.error ?? ''))));
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
});

test('grounding spine benchmark: FoveaFocus offline mode is explicit and zero-network', async () => {
  const outDir = await mkdtemp(join(tmpdir(), 'dsh-grounding-spine-fovea-offline-'));
  try {
    const script = join(import.meta.dirname, '..', 'bench', 'probe-grounding-spine-active-ab.mjs');
    await execFileAsync(process.execPath, [
      script, '--offline-only', '--fovea-focus', '--out-dir', outDir,
    ], { timeout: CHILD_TIMEOUT_MS });
    const report = JSON.parse(await readFile(join(outDir, 'offline-check.json'), 'utf8'));
    const manifest = JSON.parse(await readFile(join(outDir, 'fixture-manifest.json'), 'utf8'));
    assert.equal(report.status, 'PASS');
    assert.equal(report.requestCount, 0);
    assert.deepEqual(report.arms, ['single', 'active', 'planned', 'fovea']);
    assert.equal(report.foveaFocus, true);
    assert.equal(report.residualPrior, null);
    assert.equal(report.boundaries.foveaFocus, true);
    assert.equal(report.boundaries.vlmCalled, false);
    assert.ok(manifest.every((item: { foveaFocus: boolean }) => item.foveaFocus === true));
    await assert.rejects(execFileAsync(process.execPath, [
      script, '--offline-only', '--fovea-focus', '--shared-roi', '--out-dir', outDir,
    ], { timeout: CHILD_TIMEOUT_MS }), /cannot be combined/);
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
});

test('grounding spine benchmark: FoveaFocus depth mode is explicit, three-pass, and zero-network offline', async () => {
  const outDir = await mkdtemp(join(tmpdir(), 'dsh-grounding-spine-fovea-depth-offline-'));
  try {
    const script = join(import.meta.dirname, '..', 'bench', 'probe-grounding-spine-active-ab.mjs');
    await execFileAsync(process.execPath, [
      script, '--offline-only', '--fovea-depth', '--out-dir', outDir,
    ], { timeout: CHILD_TIMEOUT_MS });
    const report = JSON.parse(await readFile(join(outDir, 'offline-check.json'), 'utf8'));
    const manifest = JSON.parse(await readFile(join(outDir, 'fixture-manifest.json'), 'utf8'));
    assert.equal(report.status, 'PASS');
    assert.equal(report.requestCount, 0);
    assert.equal(report.foveaFocus, true);
    assert.equal(report.foveaDepth, true);
    assert.equal(report.maxPasses, 3);
    assert.equal(report.boundaries.foveaDepth, true);
    assert.equal(report.boundaries.vlmCalled, false);
    assert.ok(manifest.every((item: { foveaFocus: boolean; foveaDepth: boolean; maxPasses: number }) =>
      item.foveaFocus === true && item.foveaDepth === true && item.maxPasses === 3));
    await assert.rejects(execFileAsync(process.execPath, [
      script, '--offline-only', '--fovea-depth', '--shared-roi', '--out-dir', outDir,
    ], { timeout: CHILD_TIMEOUT_MS }), /cannot be combined/);
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
});

test('grounding spine benchmark: FoveaFocus unanchored depth mode is explicit and zero-network offline', async () => {
  const outDir = await mkdtemp(join(tmpdir(), 'dsh-grounding-spine-fovea-depth-unanchored-offline-'));
  try {
    const script = join(import.meta.dirname, '..', 'bench', 'probe-grounding-spine-active-ab.mjs');
    await execFileAsync(process.execPath, [
      script, '--offline-only', '--fovea-depth-unanchored', '--out-dir', outDir,
    ], { timeout: CHILD_TIMEOUT_MS });
    const report = JSON.parse(await readFile(join(outDir, 'offline-check.json'), 'utf8'));
    const manifest = JSON.parse(await readFile(join(outDir, 'fixture-manifest.json'), 'utf8'));
    assert.equal(report.status, 'PASS');
    assert.equal(report.requestCount, 0);
    assert.equal(report.foveaFocus, true);
    assert.equal(report.foveaDepth, true);
    assert.equal(report.foveaDepthUnanchored, true);
    assert.equal(report.maxPasses, 3);
    assert.equal(report.localEvidenceMode, 'none');
    assert.equal(report.foveaPriorUsed, false);
    assert.equal(report.boundaries.localEvidenceInjected, false);
    assert.equal(report.boundaries.foveaDepthUnanchored, true);
    assert.ok(manifest.every((item: { foveaDepthUnanchored: boolean; localEvidenceMode: string; maxPasses: number }) =>
      item.foveaDepthUnanchored === true && item.localEvidenceMode === 'none' && item.maxPasses === 3));
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
});

test('grounding spine benchmark: FoveaFocus unanchored depth replay binds no-local mode into evidence', async () => {
  const outDir = await mkdtemp(join(tmpdir(), 'dsh-grounding-spine-fovea-depth-unanchored-replay-'));
  try {
    const script = join(import.meta.dirname, '..', 'bench', 'probe-grounding-spine-active-ab.mjs');
    const replies = [];
    for (const item of SEMANTIC_FOVEA_CASES) {
      for (const arm of FOVEA_FOCUS_ARMS) {
        replies.push({ key: `${item.id}:1:${arm}`, replies: [
          { elements: [] },
          { elements: [] },
          { elements: [] },
        ] });
      }
    }
    await writeFile(join(outDir, 'raw-replies.json'), JSON.stringify({ model: 'fixture', runs: replies }));
    await writeFile(join(outDir, 'runs.json'), JSON.stringify({
      evidenceDigest: 'deliberately-wrong', foveaFocus: true, foveaDepth: true,
      foveaDepthUnanchored: true, maxPasses: 3, localEvidenceMode: 'none',
    }));
    const args = ['--runs', '1', '--replay-only', '--fovea-depth-unanchored', '--out-dir', outDir];
    let failure: unknown = null;
    try {
      await execFileAsync(process.execPath, [script, ...args], { timeout: CHILD_TIMEOUT_MS });
    } catch (error) {
      failure = error;
    }
    assert.ok(failure, 'FoveaFocus unanchored depth digest mismatch must exit nonzero');
    const mismatch = JSON.parse(await readFile(join(outDir, 'summary-replay.json'), 'utf8'));
    assert.equal(mismatch.status, 'FAIL');
    assert.equal(mismatch.replayMatches, false);
    assert.equal(mismatch.foveaDepthUnanchored, true);

    const replay = JSON.parse(await readFile(join(outDir, 'runs-replay.json'), 'utf8'));
    await writeFile(join(outDir, 'runs.json'), JSON.stringify({
      evidenceDigest: replay.evidenceDigest,
      foveaFocus: true,
      foveaDepth: true,
      foveaDepthUnanchored: true,
      maxPasses: 3,
      localEvidenceMode: 'none',
      requestReuse: replay.requestReuse,
    }));
    await execFileAsync(process.execPath, [script, ...args], { timeout: CHILD_TIMEOUT_MS });
    const report = JSON.parse(await readFile(join(outDir, 'summary-replay.json'), 'utf8'));
    assert.equal(report.status, 'INCONCLUSIVE');
    assert.equal(report.requestCount, 0);
    assert.equal(report.replayMatches, true);
    assert.equal(report.foveaDepthUnanchored, true);
    assert.equal(report.localEvidenceMode, 'none');
    assert.equal(report.foveaDepthObserved, false);
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
});

test('grounding spine benchmark: FoveaFocus depth replay binds three-pass mode into evidence', async () => {
  const outDir = await mkdtemp(join(tmpdir(), 'dsh-grounding-spine-fovea-depth-replay-'));
  try {
    const script = join(import.meta.dirname, '..', 'bench', 'probe-grounding-spine-active-ab.mjs');
    const replies = [];
    for (const item of SEMANTIC_FOVEA_CASES) {
      for (const arm of FOVEA_FOCUS_ARMS) {
        replies.push({ key: `${item.id}:1:${arm}`, replies: [
          { elements: [] },
          { elements: [] },
          { elements: [] },
        ] });
      }
    }
    await writeFile(join(outDir, 'raw-replies.json'), JSON.stringify({ model: 'fixture', runs: replies }));
    await writeFile(join(outDir, 'runs.json'), JSON.stringify({
      evidenceDigest: 'deliberately-wrong', foveaFocus: true, foveaDepth: true,
      maxPasses: 3, localEvidenceMode: 'uia',
    }));
    const args = ['--runs', '1', '--replay-only', '--fovea-depth', '--out-dir', outDir];
    let failure: unknown = null;
    try {
      await execFileAsync(process.execPath, [script, ...args], { timeout: CHILD_TIMEOUT_MS });
    } catch (error) {
      failure = error;
    }
    assert.ok(failure, 'FoveaFocus depth digest mismatch must exit nonzero');
    const mismatch = JSON.parse(await readFile(join(outDir, 'summary-replay.json'), 'utf8'));
    assert.equal(mismatch.status, 'FAIL');
    assert.equal(mismatch.replayMatches, false);
    assert.equal(mismatch.foveaDepth, true);

    const replay = JSON.parse(await readFile(join(outDir, 'runs-replay.json'), 'utf8'));
    await writeFile(join(outDir, 'runs.json'), JSON.stringify({
      evidenceDigest: replay.evidenceDigest,
      foveaFocus: true,
      foveaDepth: true,
      maxPasses: 3,
      localEvidenceMode: 'uia',
      requestReuse: replay.requestReuse,
    }));
    await execFileAsync(process.execPath, [script, ...args], { timeout: CHILD_TIMEOUT_MS });
    const report = JSON.parse(await readFile(join(outDir, 'summary-replay.json'), 'utf8'));
    assert.equal(report.status, 'INCONCLUSIVE');
    assert.equal(report.requestCount, 0);
    assert.equal(report.replayMatches, true);
    assert.equal(report.foveaFocus, true);
    assert.equal(report.foveaDepth, true);
    assert.equal(report.maxPasses, 3);
    assert.equal(report.foveaDepthObserved, false);
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
});

test('grounding spine benchmark: FoveaFocus replay binds width/depth reports into evidence', async () => {
  const outDir = await mkdtemp(join(tmpdir(), 'dsh-grounding-spine-fovea-replay-'));
  try {
    const script = join(import.meta.dirname, '..', 'bench', 'probe-grounding-spine-active-ab.mjs');
    const replies = [];
    for (const item of SEMANTIC_FOVEA_CASES) {
      for (const arm of FOVEA_FOCUS_ARMS) {
        replies.push({ key: `${item.id}:1:${arm}`, replies: [
          { elements: [{ id: 1, label: 'Target', role: 'button', bbox: [10, 10, 30, 30], confidence: 0.4 }] },
          { elements: [] },
        ] });
      }
    }
    await writeFile(join(outDir, 'raw-replies.json'), JSON.stringify({ model: 'fixture', runs: replies }));
    await writeFile(join(outDir, 'runs.json'), JSON.stringify({
      evidenceDigest: 'deliberately-wrong', foveaFocus: true, localEvidenceMode: 'uia',
    }));
    const args = ['--runs', '1', '--replay-only', '--fovea-focus', '--out-dir', outDir];
    let failure: unknown = null;
    try {
      await execFileAsync(process.execPath, [script, ...args], { timeout: CHILD_TIMEOUT_MS });
    } catch (error) {
      failure = error;
    }
    assert.ok(failure, 'FoveaFocus digest mismatch must exit nonzero');
    const mismatch = JSON.parse(await readFile(join(outDir, 'summary-replay.json'), 'utf8'));
    assert.equal(mismatch.status, 'FAIL');
    assert.equal(mismatch.replayMatches, false);
    assert.equal(mismatch.foveaFocus, true);

    const replay = JSON.parse(await readFile(join(outDir, 'runs-replay.json'), 'utf8'));
    await writeFile(join(outDir, 'runs.json'), JSON.stringify({
      evidenceDigest: replay.evidenceDigest,
      foveaFocus: true,
      localEvidenceMode: 'uia',
      requestReuse: replay.requestReuse,
    }));
    await execFileAsync(process.execPath, [script, ...args], { timeout: CHILD_TIMEOUT_MS });
    const report = JSON.parse(await readFile(join(outDir, 'summary-replay.json'), 'utf8'));
    const rows = JSON.parse(await readFile(join(outDir, 'runs-replay.json'), 'utf8'));
    assert.equal(report.status, 'INCONCLUSIVE');
    assert.equal(report.requestCount, 0);
    assert.equal(report.replayMatches, true);
    assert.equal(report.foveaFocus, true);
    assert.ok(report.summaries.fovea.foveaFocusPasses > 0);
    assert.ok(report.comparisons.plannedVsFovea);
    assert.ok(rows.rows.every((row: { arms: Record<string, { passes: Array<{ fovea?: unknown }> }> }) =>
      row.arms.fovea.passes.some(pass => pass.fovea !== undefined)));
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
});

test('grounding spine benchmark: four-arm replay fails closed on evidence digest mismatch', async () => {
  const outDir = await mkdtemp(join(tmpdir(), 'dsh-grounding-spine-roi-replay-'));
  try {
    const script = join(import.meta.dirname, '..', 'bench', 'probe-grounding-spine-active-ab.mjs');
    const replies = [];
    for (const item of SEMANTIC_FOVEA_CASES) {
      for (const arm of ['single', 'active', 'planned', 'residual']) {
        replies.push({ key: `${item.id}:1:${arm}`, replies: [{ elements: [] }, { elements: [] }] });
      }
    }
    await writeFile(join(outDir, 'raw-replies.json'), JSON.stringify({ model: 'fixture', runs: replies }));
    await writeFile(join(outDir, 'runs.json'), JSON.stringify({ evidenceDigest: 'deliberately-wrong' }));
    let failure: unknown = null;
    try {
      await execFileAsync(process.execPath, [script, '--runs', '1', '--replay-only', '--roi-planner', '--out-dir', outDir], { timeout: CHILD_TIMEOUT_MS });
    } catch (error) {
      failure = error;
    }
    assert.ok(failure, 'digest mismatch must exit nonzero');
    const report = JSON.parse(await readFile(join(outDir, 'summary-replay.json'), 'utf8'));
    assert.equal(report.status, 'FAIL');
    assert.equal(report.requestCount, 0);
    assert.equal(report.replayMatches, false);
    assert.equal(report.allRequestsOk, true);
    assert.equal(report.boundaries.topLevelGoalComplete, false);
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
});
