import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

type Plan = {
  tier: string;
  counts: { fast: number; contract: number; real: number };
  manifest: { path: string; class: string; sha256: string }[];
  helpers: { path: string; sha256: string }[];
  totalFiles: number;
  selectedFiles: string[];
  digest: string;
};
const { compileTestPlan, assertCurrentPlan, classify } =
  await import(new URL('../scripts/test_plan.mjs', import.meta.url).href) as {
    compileTestPlan(tier: string, root: string): Plan;
    assertCurrentPlan(plan: Plan, tier: string, root: string): void;
    classify(path: string): string;
  };

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'dsh-tier-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'test', 'nested'), { recursive: true });
  const write = (name: string, source = '') => writeFileSync(join(root, 'test', name), source);
  write('nested/中文 路径.test.ts', "const example = '// @test-tier real';");
  write('checkpoint.test.ts');
  write('service.test.ts', "// Header\n// @test-tier real\nthrow new Error('never evaluate tests');");
  write('worker.test.ts', "import {spawn} from 'node:child_process';");
  write('stale.tmp.test.ts');
  write('screen.bench.ts');
  return { root, write };
}

test('test plans partition nested files and count only normal tests', t => {
  const { root } = fixture(t);
  const all = compileTestPlan('all', root);
  assert.deepEqual(all, compileTestPlan('all', root));
  assert.match(all.digest, /^[a-f0-9]{64}$/);
  assert.deepEqual(all.counts, {fast: 1, contract: 2, real: 1});
  assert.equal(all.totalFiles, 4);
  assert.deepEqual(all.manifest.map(item => item.path), all.selectedFiles);
  const fast = compileTestPlan('fast', root);
  const contract = compileTestPlan('contract', root);
  const real = compileTestPlan('real', root);
  assert.deepEqual(fast.selectedFiles, ['test/nested/中文 路径.test.ts']);
  assert.deepEqual(contract.selectedFiles, ['test/checkpoint.test.ts', ...fast.selectedFiles, 'test/worker.test.ts']);
  assert.deepEqual(real.selectedFiles, ['test/service.test.ts']);
  assert.deepEqual([...contract.selectedFiles, ...real.selectedFiles].sort(), all.selectedFiles);
  assertCurrentPlan(contract, 'contract', root);
});

test('mock routers and desktop report validation do not imply a running service', () => {
  assert.equal(classify('test/physicalExecution.router.test.ts'), 'contract');
  assert.equal(classify('test/crossPlatformRealAppsReport.test.ts'), 'contract');
  assert.equal(classify('test/physicalExecution.adapter.http.test.ts'), 'real');
});

test('test plan rejects unknown tiers, ambiguous declarations and empty scopes', t => {
  const { root, write } = fixture(t);
  assert.throws(() => compileTestPlan('surprise', root), /unknown test tier/);
  for (const header of ['', 'surprise', 'fast extra', 'all', 'real\n// @test-tier fast']) {
    write('service.test.ts', '// @test-tier ' + header);
    assert.throws(() => compileTestPlan('all', root), /@test-tier/);
  }
  write('service.test.ts', '// @test-tier contract');
  assert.throws(() => assertCurrentPlan(compileTestPlan('real', root), 'real', root), /empty planned scope/);
});

test('inventory reconciliation detects omitted files, mutated plans and source drift', async t => {
  const { root, write } = fixture(t);
  const plan = compileTestPlan('contract', root);
  for (const selectedFiles of [[], plan.selectedFiles.slice(1), [...plan.selectedFiles, plan.selectedFiles[0]],
    ['test/unknown.test.ts'], [...plan.selectedFiles].reverse()]) {
    assert.throws(() => assertCurrentPlan({ ...plan, selectedFiles }, 'contract', root), /differs/);
  }
  assert.throws(() => assertCurrentPlan({ ...plan, digest: '0'.repeat(64) }, 'contract', root), /differs/);
  assert.throws(() => assertCurrentPlan(plan, 'all', root), /differs/);
  write('checkpoint.test.ts', 'changed');
  assert.throws(() => assertCurrentPlan(plan, 'contract', root), /differs/);
  write('checkpoint.test.ts');
  write('added.test.ts');
  assert.throws(() => assertCurrentPlan(plan, 'contract', root), /differs/);
});

test('helper and loader drift invalidates plans without registering support code as tests', t => {
  const { root, write } = fixture(t);
  write('register.mjs', 'const version = 1;');
  write('nested/共享.ts', 'export const ready = true;');
  const plan = compileTestPlan('fast', root);
  assert.deepEqual(plan.helpers.map(h => h.path), ['test/nested/共享.ts', 'test/register.mjs']);
  assert.deepEqual(plan.selectedFiles, ['test/nested/中文 路径.test.ts']);
  write('stale.tmp.test.ts', 'mutation scratch');
  assertCurrentPlan(plan, 'fast', root);
  write('nested/共享.ts', 'export const ready = false;');
  assert.throws(() => assertCurrentPlan(plan, 'fast', root), /differs/);
  const updated = compileTestPlan('fast', root);
  write('register.mjs', 'const version = 2;');
  assert.throws(() => assertCurrentPlan(updated, 'fast', root), /differs/);
});

test('programmatic runner catches failure status even with consistent counts', async t => {
  const { root } = fixture(t);
  const { collectSummaries } = await import(new URL('../scripts/test_execution.mjs', import.meta.url).href) as {
    collectSummaries(files: string[], root: string): {
      record(event: object): void;
      finish(): { errors: string[]; failed: boolean };
    };
  };
  const file = 'test/worker.test.ts';
  const counts = { tests: 1, passed: 1, failed: 0, skipped: 0, todo: 0, cancelled: 0 };
  const summaries = collectSummaries([file], root);
  summaries.record({ entryFile: join(root, file), counts, success: false });
  assert.ok(summaries.finish().errors.includes('missing run summary'));
  summaries.record({ counts, success: true });
  assert.deepEqual(summaries.finish().errors, []);
  assert.equal(summaries.finish().failed, true);
  summaries.record({ counts });
  assert.ok(summaries.finish().errors.includes('duplicate run summary'));
});
