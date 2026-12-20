import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

type Counts = { files: number; declarations: number; possibleSkips: number };
const { inspectTestInventory } = await import(new URL('../scripts/test_inventory.mjs', import.meta.url).href) as {
  inspectTestInventory(root: string): {
    tests: Counts;
    benchmarks: Counts;
    files: string[];
    warnings: string[];
    errors: string[];
  };
};

function inspect(t: TestContext, files: Record<string, string>) {
  const root = mkdtempSync(join(tmpdir(), 'dsh-inventory-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [name, source] of Object.entries(files)) {
    const file = join(root, 'test', name);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, source);
  }
  return inspectTestInventory(root);
}

test('清单按注册点计数，静态检查不求值环境条件、执行用例或展开循环', t => {
  const report = inspect(t, {
    '层级/第二层/中文 路径.test.ts': `
      import check, { it as spec, describe as group } from 'node:test';
      import * as nt from 'node:test';
      throw new Error('must never execute');
      group('suite', () => {
        const register = process.env.CI ? check.skip : check;
        register('environment', () => {});
        for (const item of ['a', 'b']) spec(item, {skip: false}, () => {});
        nt.test('parent', async context => {
          await context.test('child', child => { child.skip('a'); child.skip('b'); });
        });
      });
      nt.suite.skip('not available', () => { spec('in skipped suite', () => {}); });
    `,
    'nested/cost.bench.ts': "const {test: run} = require('node:test'); run.todo('measure');",
    'fixtures/mutation_lint_weak.42.tmp.test.ts': 'invalid !!',
    'fixtures/probe.tmp.bench.ts': 'invalid !!',
    'fixtures/readme.ts': 'invalid !!',
  });
  assert.deepEqual(report.errors, []);
  assert.deepEqual(report.files, ['test/nested/cost.bench.ts', 'test/层级/第二层/中文 路径.test.ts']);
  assert.deepEqual(report.tests, { files: 1, declarations: 5, possibleSkips: 3 });
  assert.deepEqual(report.benchmarks, { files: 1, declarations: 1, possibleSkips: 1 });
});

test('清单区分 skip 选项、上下文辅助函数、别名与普通同名调用', t => {
  const report = inspect(t, { 'skip.test.ts': `
    import {test as run, skip as omit} from 'node:test';
    const options = reason ? {skip: reason} : {};
    const gate = (ctx) => { if (!available) ctx.skip(); };
    function unrelated(ctx) { function nested(ctx) { ctx.skip(); } }
    run('option', options, () => {});
    run({ ...options }, () => {});
    run('helper', t => gate(t));
    run('callback', gate);
    run('shadow', t => unrelated(t));
    run('manual', {skip: 'reason'});
    omit('disabled', () => {});
    run('normal', {skip: false, todo: false}, () => {});
  ` });
  assert.deepEqual(report.errors, []);
  assert.deepEqual(report.tests, { files: 1, declarations: 8, possibleSkips: 6 });
  assert.deepEqual(report.warnings, ['test/skip.test.ts:possible-skip-or-todo=6']);
});

test('清单拒绝遗留的定向注册，追踪选项展开和静态计算属性', t => {
  const report = inspect(t, { 'focus.test.ts': `
    import {test as run, describe} from 'node:test';
    const options = { ['only']: true };
    const maybeOnly = debug ? run.only : run;
    run('normal', {only: false}, () => { const data = { only: true }; });
    run('focused', {...options}, () => {});
    maybeOnly('alias', () => {});
    describe.only('suite', () => run('nested', {['skip']: reason}, () => {}));
    function unrelated(run) { run.only('shadow', () => {}); }
  ` });
  assert.deepEqual(report.errors, [6, 7, 8].map(n => 'test/focus.test.ts:focused-registration:' + n));
  assert.deepEqual(report.tests, { files: 1, declarations: 4, possibleSkips: 1 });
});

test('共享夹具通过具名别名和参数位置识别跳过，忽略同名遮蔽', t => {
  const report = inspect(t, {
    'lib/stub.ts': `
      throw new Error('helpers must never run');
      export function guard(flag, ctx) { if (!flag) ctx.skip(); }
      export function normal(ctx) { function other(ctx) { ctx.skip(); } }
    `,
    'nested/sample.test.ts': `
      import { test } from 'node:test';
      import { guard as wrapper, normal } from '../lib/stub.ts';
      test('skip', ctx => wrapper(false, ctx));
      test('different parameter', ctx => wrapper(ctx, {}));
      test('shadow', ctx => { const wrapper = () => {}; wrapper(false, ctx); });
      test('local', ctx => normal(ctx));
    `,
  });
  assert.deepEqual(report.errors, []);
  assert.deepEqual(report.tests, { files: 1, declarations: 4, possibleSkips: 1 });
});

test('清单拒绝注释、字符串、正则、空套件、同名遮蔽、类型导入和非 node:test 来源', t => {
  const report = inspect(t, {
    'text.test.ts': `// import test from 'node:test';
      const fake = "test('x', () => {})"; /pattern/.test(fake);`,
    'shadow.test.ts': `import test from 'node:test';
      function helper(test) {test('mock'); test.skip('mock');}
      obj.test('mock'); /value/.test('mock');`,
    'type.test.ts': "import type { test } from 'node:test'; test('mock');",
    'other.test.ts': "import { it } from 'other'; it('mock');",
    'empty-suite.test.ts': "import { describe } from 'node:test'; describe('empty', () => {});",
    'broken.test.ts': "import test from 'node:test'; test('incomplete', ",
    'empty.test.ts': '  ',
  });
  assert.equal(report.tests.declarations, 0);
  assert.deepEqual(report.warnings, []);
  assert.deepEqual(report.errors.filter(e => e.endsWith('missing-node-test-import')), [
    'test/other.test.ts:missing-node-test-import',
    'test/text.test.ts:missing-node-test-import',
    'test/type.test.ts:missing-node-test-import',
  ]);
  for (const name of ['shadow', 'empty-suite', 'text', 'type', 'other']) {
    assert.ok(report.errors.includes(`test/${name}.test.ts:missing-test-declaration`));
  }
  assert.ok(report.errors.some(e => /^test\/broken\.test\.ts:syntax:1:\d+:TS\d+$/.test(e)));
  assert.ok(report.errors.includes('test/empty.test.ts:empty'));
});

test('只有临时探针和基准时，清单禁止以零普通用例通过', t => {
  const report = inspect(t, {
    'probe.tmp.test.ts': "import {test} from 'node:test'; test('weak', () => {});",
    'ok.bench.ts': "import {test} from 'node:test'; test('cost', () => {});",
  });
  assert.deepEqual(report.errors, ['test:no-test-files']);
});

test('运行清单按文件核对，缺失、重复、空文件和失真的总计均会失败', async () => {
  const { reconcile } = await import(new URL('../scripts/test_execution.mjs', import.meta.url).href) as {
    reconcile(files: string[], reports: object[], total: unknown): string[];
  };
  const counts = { tests: 2, passed: 1, failed: 0, cancelled: 0, skipped: 1, todo: 0 };
  const one = { path: 'test/nested/甲.test.ts', counts };
  const two = { path: 'test/乙.test.ts', counts };
  const files = [one.path, two.path];
  const total = { ...counts, tests: 4, passed: 2, skipped: 2 };
  assert.deepEqual(reconcile(files, [two, one], total), []);
  for (const reports of [[one], [two, two], [one, two, two], [one, { ...two, path: 'temporary' }],
    [one, { ...two, counts: { ...counts, passed: 2 } }], [{ ...one, counts: null }, two]]) {
    assert.ok(reconcile(files, reports, total).length > 0);
  }
  const empty = { ...counts, tests: 0, passed: 0, skipped: 0 };
  assert.ok(reconcile([], [], empty).length > 0);
  assert.ok(reconcile(files, [one, { ...two, counts: empty }], counts).length > 0);
  assert.ok(reconcile(files, [one, two], { ...total, passed: 3, skipped: 1 }).length > 0);
  assert.ok(reconcile(files, [one, two], undefined).length > 0);
});

const executionModule = new URL('../scripts/test_execution.mjs', import.meta.url);

test('全量执行清单识别筛选参数和 NODE_OPTIONS 引号，只输出参数名', async () => {
  const { selectionErrors } = await import(executionModule.href) as {
    selectionErrors(args: string[], nodeOptions?: string): string[];
  };
  for (const option of ['--test-name-pattern', '--test-skip-pattern', '--test-only', '--test-shard',
    '--test-rerun-failures', '--experimental-test-tag-filter', '--test-tag-filter']) {
    const expected = ['filtered run cannot certify full inventory: ' + option];
    assert.deepEqual(selectionErrors([option, 'private']), expected);
    assert.deepEqual(selectionErrors([], '--no-warnings "' + option + '=private value"'), expected);
  }
  assert.deepEqual(selectionErrors(['--test_only'], '--test"-only"'), ['filtered run cannot certify full inventory: --test-only']);
  assert.deepEqual(selectionErrors(['--test', '--test-concurrency=4', '--test-reporter=spec'],
    '--title="a \\"quoted\\" --test-only value" --no-warnings'), []);
});

test('真实 Node 报告器拒绝同文件部分漏跑和重复总账，保留单独定向测试', t => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-inventory-run-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'test'));
  mkdirSync(join(root, 'scripts'));
  copyFileSync(executionModule, join(root, 'scripts', 'test_execution.mjs'));
  const file = 'test/sample.test.ts';
  writeFileSync(join(root, file), "import test from 'node:test'; test('first case', () => {}); test('second', () => {});");
  const reporter = '--test-reporter=./scripts/test_execution.mjs';
  const invoke = (args: string[], options = '') => {
    const env: NodeJS.ProcessEnv = { ...process.env, NODE_V8_COVERAGE: '', NODE_OPTIONS: options };
    delete env.NODE_TEST_CONTEXT;
    delete env.NODE_TEST_WORKER_ID;
    const result = spawnSync(process.execPath, args, {
      cwd: root, env, timeout: 10_000, windowsHide: true, encoding: 'utf8',
    });
    assert.ifError(result.error);
    return result;
  };
  const full = invoke(['--test', reporter, file], '--no-warnings --title="inventory --test-only text"');
  assert.equal(full.status, 0, full.stderr);
  assert.match(full.stdout, /1\/1 files accounted for, 2 tests/);
  const focused = invoke(['--test', '--test-reporter=spec', '--test-name-pattern=second', file]);
  assert.equal(focused.status, 0, focused.stderr);
  assert.match(focused.stdout, /tests 1\b/);
  for (const filtered of [
    invoke(['--test', reporter, '--test-name-pattern=second', file]),
    invoke(['--test', reporter, file], '--no-warnings "--test_skip_pattern=first case"'),
  ]) {
    assert.equal(filtered.status, 1, filtered.stderr);
    assert.match(filtered.stdout, /filtered run cannot certify full inventory/);
    assert.doesNotMatch(filtered.stdout, /files accounted for|first case|second/);
  }
  const drift = invoke(['--input-type=module', '--eval', `
    import reporter from './scripts/test_execution.mjs';
    import {writeFileSync} from 'node:fs';
    const counts = {tests: 2, passed: 2, failed: 0, skipped: 0, todo: 0, cancelled: 0};
    async function* events() {
      yield {type: 'test:summary', data: {file:'test/sample.test.ts', counts}};
      writeFileSync('test/helper.ts', 'export const changed = true;');
      yield {type: 'test:summary', data: {counts}};
    }
    for await (const line of reporter(events())) process.stdout.write(line);
  `]);
  assert.equal(drift.status, 1, drift.stderr);
  assert.match(drift.stdout, /test sources changed during execution/);
  assert.doesNotMatch(drift.stdout, /files accounted for/);
  const duplicate = invoke(['--input-type=module', '--eval', `
    import reporter from './scripts/test_execution.mjs';
    const counts = {tests: 2, passed: 2, failed: 0, skipped: 0, todo: 0, cancelled: 0};
    const event = file => ({type: 'test:summary', data: {file, counts}});
    for await (const line of reporter([event('test/sample.test.ts'), event(), event()])) process.stdout.write(line);
  `]);
  assert.equal(duplicate.status, 1, duplicate.stderr);
  assert.match(duplicate.stdout, /duplicate run summary/);
  assert.doesNotMatch(duplicate.stdout, /files accounted for/);
});
