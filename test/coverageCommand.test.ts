import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const coverageGate = await import(new URL('../scripts/coverage_gate.mjs', import.meta.url).href) as {
  coverageArguments(plan: {concurrency:number}): string[];
  parseFailingNames(output: string): string[];
  coveragePlan(value?: string): {concurrency:number;timeout:number};
  runnerFailure(result:object, plan:object, elapsedMs:number): string|null;
  parseTap(output: string): {
    all: number | null;
    files: Map<string, number>;
    coverageErrors: number;
    skipped: number;
    skippedTests: string[];
    todo: number;
    cancelled: number;
    summaryErrors: number;
    pass: number;
    fail: number;
    tests: number;
  };
  assessSuite(
    parsed: {
      tests: number;
      fail: number;
      all: number | null | undefined;
      coverageErrors?: number;
      summaryErrors?: number;
      files?: Map<string, number>;
      skipped?: number;
      skippedTests?: string[];
      todo?: number;
      cancelled?: number;
    },
    output: string,
    status: number | null,
    expectedFiles?: number,
  ): { error: string | null; timingExempt: string[]; realFailures: string[] };
  assessCoverage(
    parsed: { all: number; files: Map<string, number>; lineCounts?: Map<string, number>; skipped: number; skippedTests?: string[] },
    base: { globalLine: number; dirLines: Record<string, number>; skipped: number; skippedTests?: string[]; files?: Record<string, number> },
  ): string[];
  validateCoverageBaseline(base: unknown): string | null;
  mergeCoverageBaseline(parsed: unknown, previous: unknown): Record<string, unknown>;
};

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
  scripts: Record<string, string>;
};

function coverageArgs(): string[] {
  return pkg.scripts['test:coverage'].trim().split(/\s+/).slice(1).map(arg => arg.replace(/^"|"$/g, ''));
}

test('覆盖命令必须先注册 TypeScript 解析器再枚举测试文件', () => {
  const args = coverageArgs();
  const registerAt = args.indexOf('--import');
  const firstTestAt = args.findIndex(arg => arg.includes('.test.ts'));
  assert.ok(registerAt >= 0);
  assert.ok(firstTestAt > registerAt, `--import must precede test files: ${args.join(' ')}`);
  assert.equal(args[registerAt + 1], './test/register.mjs');
});

test('测试、基准与覆盖门禁跟随清单递归发现文件并排除变异临时文件', async () => {
  const { TEST_PATTERN, BENCH_PATTERN } = await import(new URL('../scripts/test_inventory.mjs', import.meta.url).href) as {
    TEST_PATTERN: string;
    BENCH_PATTERN: string;
  };
  const args = coverageArgs();
  assert.deepEqual(args, coverageGate.coverageArguments(coverageGate.coveragePlan()));
  assert.deepEqual(args.filter(arg => arg.endsWith('.test.ts')), [TEST_PATTERN]);
  assert.match(pkg.scripts.test, /^npm run test:inventory && /);
  for (const [script, pattern] of [['test', TEST_PATTERN], ['bench', BENCH_PATTERN]]) {
    assert.ok(pkg.scripts[script].includes('--test-reporter=./scripts/test_execution.mjs'));
    const command = pkg.scripts[script].split(/\s+/);
    assert.deepEqual(command.slice(command.indexOf('--import')), ['--import', './test/register.mjs', JSON.stringify(pattern)]);
  }
  assert.ok(args.includes('--experimental-test-coverage'));
  assert.ok(args.includes('--test-reporter=spec'), 'reporter must be pinned across Node versions');
});

test('coverage workers have bounded concurrency and a serial worker budget', () => {
  const plan = coverageGate.coveragePlan();
  assert.deepEqual(plan,{concurrency:4,timeout:900_000});
  for (const name of ['test','test:coverage']) assert.ok(pkg.scripts[name].includes('--test-concurrency=4 '));
  assert.equal(coverageGate.coveragePlan('1').timeout, 4 * plan.timeout);
  assert.equal(coverageGate.coveragePlan('6').timeout, plan.timeout);
  for (const arg of ['', '1.5', '0', '100', ' 4', '1\n']) assert.throws(()=>coverageGate.coveragePlan(arg),RangeError);
});

test('runner errors precede parsing, even if a partial summary looked valid', () => {
  const plan=coverageGate.coveragePlan();
  for (const [code,reason] of [['ETIMEDOUT','超时'],['ENOBUFS','缓冲区'],['EIO','调用失败']]) {
    const message=coverageGate.runnerFailure({error:{code,message:'private'},status:0,stdout:'private'},plan,900003);
    assert.ok(message && message.includes(reason)&&message.includes('workers=4')&&message.includes('900003ms'));
    assert.ok(!message.includes('private'));
  }
  assert.match(coverageGate.runnerFailure({signal:'SIGTERM',status:null},plan,5)!,/异常中止/);
  for (const status of [0,1]) assert.equal(coverageGate.runnerFailure({status},plan,12),null);
});

function suiteFixture(overrides = {}) {
  return {
    files: new Map([['src/input.ts', 95]]),
    all: 95,
    coverageErrors: 0,
    skipped: 0,
    skippedTests: [],
    todo: 0,
    cancelled: 0,
    summaryErrors: 0,
    pass: 10,
    fail: 0,
    tests: 10,
    ...overrides,
  };
}

test('覆盖门拒绝无失败记录的运行器异常退出', () => {
  for (const status of [1, null]) {
    const result = coverageGate.assessSuite(suiteFixture(), 'tests 10\npass 10\n', status);
    assert.ok(result.error);
    assert.match(result.error, /运行器异常退出|退出状态.*矛盾/);
  }
});

test('覆盖门拒绝有失败计数但无法解析失败名的输出', () => {
  const result = coverageGate.assessSuite(
    suiteFixture({ pass: 8, fail: 2 }),
    'tests 10\npass 8\nfail 2\n',
    1,
  );
  assert.ok(result.error);
  assert.match(result.error, /未能解析失败名/);
});

test('覆盖门拒绝缺失或非法的覆盖汇总', () => {
  for (const all of [null, undefined, Number.NaN, Number.POSITIVE_INFINITY]) {
    const result = coverageGate.assessSuite(suiteFixture({ all }), 'tests 10\npass 10\n', 0);
    assert.ok(result.error);
    assert.match(result.error, /覆盖汇总/);
  }
});

test('覆盖率解析拒绝带垃圾后缀的数字', () => {
  const parsed = coverageGate.parseTap([
    'start of coverage report',
    'ℹ all files | 95junk | 90 | 90 |',
    'ℹ src | | | |',
    'ℹ  input.ts | 95junk | 90 | 90 |',
    'end of coverage report',
  ].join('\n'));
  assert.equal(parsed.all, null);
  assert.equal(parsed.files.size, 0);
});

test('覆盖门拒绝合法全局汇总下的畸形文件覆盖率', () => {
  const output = [
    'start of coverage report',
    'ℹ all files | 95 | 90 | 90 |',
    'ℹ src | | | |',
    'ℹ  input.ts | 95junk | 90 | 90 |',
    'end of coverage report',
    'tests 10',
    'pass 10',
    'fail 0',
  ].join('\n');
  const parsed = coverageGate.parseTap(output);
  assert.equal(parsed.all, 95);
  assert.equal(parsed.files.size, 0);
  assert.equal(parsed.coverageErrors, 1);
  const result = coverageGate.assessSuite(parsed, output, 0);
  assert.ok(result.error);
  assert.match(result.error, /覆盖报告/);
});

const timingDetail = 'AssertionError [ERR_ASSERTION]: 归一化 100x 字符 = 1200ms（预算 1000ms）';
const receipt = '[inventory] 2/2 files accounted for, 10 tests';
const timingFailure = `✖ 性能预算 canary (1ms)\n${timingDetail}`;

test('覆盖门要求唯一且匹配的清单回执，计时豁免不能掩盖文件漏跑', () => {
  const mismatch = '[inventory] 1 discrepancies\nmissing file test/missing.test.ts';
  for (const fail of [0, 1]) {
    const parsed = suiteFixture({ pass: 10 - fail, fail });
    const summary = `${fail ? timingFailure : ''}\ntests 10\npass ${10 - fail}\nfail ${fail}\n`;
    for (const invalid of [
      '', mismatch, receipt + '\n' + mismatch, receipt + '\n' + receipt,
      receipt.replace('2/2', '1/2'), receipt.replace('2/2', '1/1'), receipt.replace('10 tests', '11 tests'),
    ]) {
      const result = coverageGate.assessSuite(parsed, summary + invalid, fail, 2);
      assert.match(result.error ?? '', /测试清单/);
      assert.deepEqual(result.timingExempt, []);
    }
    assert.equal(coverageGate.assessSuite(parsed, summary + receipt + '\r\n', fail, 2).error, null);
  }
});

test('覆盖门拒绝信号终止或与失败计数矛盾的退出状态', () => {
  for (const status of [null, 2]) {
    const result = coverageGate.assessSuite(
      suiteFixture({ pass: 9, fail: 1 }),
      `${timingFailure}\ntests 10\npass 9\nfail 1\n`,
      status,
    );
    assert.ok(result.error);
    assert.match(result.error, /运行器异常退出/);
  }
  const contradictory = coverageGate.assessSuite(
    suiteFixture({ pass: 9, fail: 1 }),
    `${timingFailure}\ntests 10\npass 9\nfail 1\n`,
    0,
  );
  assert.ok(contradictory.error);
  assert.match(contradictory.error, /退出状态 \d+ 与失败计数 \d+ 矛盾/);
});

test('覆盖门拒绝计时名下的普通断言或缺失失败详情', () => {
  for (const detail of [
    'AssertionError [ERR_ASSERTION]: 身份检查必须为 true',
    '',
  ]) {
    const result = coverageGate.assessSuite(
      suiteFixture({ pass: 9, fail: 1 }),
      `✖ 性能预算 canary (1ms)\n${detail}\ntests 10\npass 9\nfail 1\n`,
      1,
    );
    assert.ok(result.error);
    assert.match(result.error, /计时豁免/);
    assert.deepEqual(result.realFailures, ['性能预算 canary']);
  }
});

test('覆盖门拒绝普通预算断言伪装成计时失败', () => {
  const result = coverageGate.assessSuite(
    suiteFixture({ pass: 9, fail: 1 }),
    '✖ 性能预算 config rejects unsafe budget (1ms)\nAssertionError: budget must be 1000ms, got 5\ntests 10\npass 9\nfail 1\n',
    1,
  );
  assert.ok(result.error);
  assert.match(result.error, /计时豁免/);
  assert.deepEqual(result.realFailures, ['性能预算 config rejects unsafe budget']);
});

test('覆盖门只豁免计时失败，并保留混合失败的真实红项', () => {
  const real = '✖ src/input.ts 身份拒绝 (1ms)';
  const timingOnly = coverageGate.assessSuite(
    suiteFixture({ pass: 9, fail: 1 }),
    `${timingFailure}\ntests 10\npass 9\nfail 1\n${receipt}\n`,
    1,
  );
  assert.equal(timingOnly.error, null);
  assert.deepEqual(timingOnly.timingExempt, ['性能预算 canary']);

  const mixed = coverageGate.assessSuite(
    suiteFixture({ pass: 8, fail: 2 }),
    `${timingFailure}\n${real}\nAssertionError [ERR_ASSERTION]: 身份检查必须为 true\ntests 10\npass 8\nfail 2\n`,
    1,
  );
  assert.ok(mixed.error);
  assert.match(mixed.error, /非计时失败/);
  assert.deepEqual(mixed.realFailures, ['src/input.ts 身份拒绝']);
});

test('计时豁免识别 spec 报告器汇总后的真实失败详情', () => {
  const output = [
    '✖ 性能预算 canary (1ms)',
    'tests 10',
    'pass 9',
    'fail 1',
    '✖ failing tests:',
    'test at test/input.test.ts:1:1',
    '✖ 性能预算 canary (1ms)',
    `  ${timingDetail}`,
    receipt,
  ].join('\n');
  const result = coverageGate.assessSuite(
    suiteFixture({ pass: 9, fail: 1 }),
    output,
    1,
  );
  assert.equal(result.error, null);
  assert.deepEqual(result.timingExempt, ['性能预算 canary']);
});

test('失败名解析覆盖缩进嵌套项且不重复计入失败汇总', () => {
  const output = [
    '  ✖ 性能预算 canary (1ms)',
    '✖ failing tests:',
    '✖ 性能预算 canary (1ms)',
  ].join('\n');
  assert.deepEqual(coverageGate.parseFailingNames(output), ['性能预算 canary']);
});

test('覆盖门拒绝只解析出部分失败记录的输出', () => {
  const result = coverageGate.assessSuite(
    suiteFixture({ pass: 8, fail: 2 }),
    `${timingFailure}\ntests 10\npass 8\nfail 2\n`,
    1,
  );
  assert.ok(result.error);
  assert.match(result.error, /失败记录数 \d+ 不一致/);
});

test('重复同名失败按记录计数，不能因去重绕过完整性校验', () => {
  const output = `${timingFailure}\n${timingFailure}\ntests 10\npass 8\nfail 2\n${receipt}\n`;
  const result = coverageGate.assessSuite(suiteFixture({ pass: 8, fail: 2 }), output, 1);
  assert.equal(result.error, null);
  assert.deepEqual(result.timingExempt, ['性能预算 canary']);
});

test('覆盖门拒绝 fail=0 却夹带计时失败记录', () => {
  const output = `${timingFailure}\ntests 10\npass 9\nfail 0\n`;
  const result = coverageGate.assessSuite(suiteFixture({ pass: 9 }), output, 0);
  assert.ok(result.error);
  assert.match(result.error, /失败记录数 1 不一致/);
});

test('每条计时失败必须各自带有预算与耗时详情', () => {
  const sharedEvidence = [
    '✖ 性能预算 canary one (1ms)',
    timingDetail,
    '✖ 性能预算 canary two (1ms)',
    'tests 10',
    'pass 8',
    'fail 2',
    receipt,
  ].join('\n');
  const refused = coverageGate.assessSuite(suiteFixture({ pass: 8, fail: 2 }), sharedEvidence, 1);
  assert.ok(refused.error);
  assert.match(refused.error, /计时豁免/);
  assert.deepEqual(refused.realFailures, ['性能预算 canary two']);

  const independentEvidence = sharedEvidence.replace(
    '✖ 性能预算 canary two (1ms)',
    `✖ 性能预算 canary two (1ms)\n${timingDetail.replace('1200ms', '1300ms')}`,
  );
  const accepted = coverageGate.assessSuite(suiteFixture({ pass: 8, fail: 2 }), independentEvidence, 1);
  assert.equal(accepted.error, null);
});

test('覆盖门拒绝 todo 与 cancelled 未执行断言', () => {
  for (const field of ['todo', 'cancelled'] as const) {
    const result = coverageGate.assessSuite(
      suiteFixture({ pass: 9, tests: 10, [field]: 1 }),
      `tests 10\npass 9\nfail 0\nskipped 0\n${field} 1\n`,
      0,
    );
    assert.ok(result.error);
    assert.match(result.error, new RegExp(`${field}`));
  }
});

test('覆盖率解析保留跳过身份并统计 todo/cancelled', () => {
  const parsed = coverageGate.parseTap([
    '﹣ src/input.ts environment skip (1.2ms) # SKIP',
    '﹣ src/input.ts dynamic skip (0.4ms) # sharp unavailable',
    '✔ src/input.ts future assertion (0.1ms) # TODO',
    'ℹ tests 10',
    'ℹ pass 6',
    'ℹ fail 0',
    'ℹ cancelled 1',
    'ℹ skipped 2',
    'ℹ todo 1',
  ].join('\n'));
  assert.deepEqual(parsed.skippedTests, ['src/input.ts environment skip', 'src/input.ts dynamic skip']);
  assert.equal(parsed.todo, 1);
  assert.equal(parsed.cancelled, 1);
  assert.equal(parsed.summaryErrors, 0);
});

test('跳过普查拒绝同数量换名的新增未登记跳过', () => {
  const violations = coverageGate.assessCoverage(
    { all: 95, files: new Map([['src/input.ts', 95]]), skipped: 1, skippedTests: ['new environment skip'] },
    { globalLine: 90, dirLines: { src: 90 }, skipped: 1, skippedTests: ['old environment skip'] },
  );
  assert.ok(violations.some(v => /新增未登记跳过身份/.test(v)));
  assert.ok(violations.some(v => /new environment skip/.test(v)));
});

test('覆盖棘轮拒绝基线目录从当前覆盖报告消失', () => {
  const violations = coverageGate.assessCoverage(
    { all: 95, files: new Map([['bench/input.mjs', 90]]), skipped: 0 },
    { globalLine: 90, dirLines: { bench: 80, src: 90 }, skipped: 0 },
  );
  assert.ok(violations.some(v => /目录 src .*消失/.test(v)));
});

test('覆盖棘轮拒绝新增顶层目录，即使全局与既有目录都达标', () => {
  const violations = coverageGate.assessCoverage(
    { all: 95, files: new Map([['src/input.ts', 95], ['new-module/zero.ts', 0]]), skipped: 0 },
    { globalLine: 90, dirLines: { src: 90 }, skipped: 0 },
  );
  assert.ok(violations.some(v => /新增顶层目录 new-module/.test(v)));
});

test('覆盖基线严格校验版本、百分比、目录与跳过身份', () => {
  const valid = { version: 2, globalLine: 95, dirLines: { src: 95 }, skipped: 0, skippedTests: [], files: { 'src/input.ts': 95 } };
  assert.equal(coverageGate.validateCoverageBaseline(valid), null);
  const invalid = [
    null,
    [],
    { ...valid, version: 1 },
    { ...valid, globalLine: null },
    { ...valid, globalLine: 101 },
    { ...valid, dirLines: [] },
    { ...valid, dirLines: { src: -1 } },
    { ...valid, skipped: -1 },
    { ...valid, skippedTests: ['ok', 1] },
    { ...valid, files: [] },
    { ...valid, files: { 'src/input.ts': 'high' } },
  ];
  for (const base of invalid) assert.ok(coverageGate.validateCoverageBaseline(base));
});

test('覆盖基线更新只升不降并接纳显式新增目录', () => {
  const previous = {
    version: 2,
    globalLine: 96,
    dirLines: { src: 97, bench: 80 },
    skipped: 9,
    skippedTests: ['old environment skip'],
    files: { 'src/input.ts': 96 },
  };
  const parsed = suiteFixture({
    all: 94,
    files: new Map([['src/input.ts', 90], ['new-module/new.ts', 100]]),
    skipped: 1,
    skippedTests: ['new environment skip'],
  });
  const merged = coverageGate.mergeCoverageBaseline(parsed, previous);
  assert.equal(merged.version, 2);
  assert.equal(merged.globalLine, 96);
  assert.deepEqual(merged.dirLines, { src: 97, bench: 80, 'new-module': 100 });
  assert.equal(merged.skipped, 9);
  assert.deepEqual(merged.skippedTests, ['new environment skip', 'old environment skip']);
  assert.deepEqual(merged.files, { 'new-module/new.ts': 100, 'src/input.ts': 90 });
  assert.equal(coverageGate.validateCoverageBaseline(merged), null);
});

test('覆盖棘轮按共同文件宇宙比较全局，新增文件按目录基线单独执法', () => {
  const base = {
    globalLine: 90,
    dirLines: { src: 95, dist: 50 },
    skipped: 0,
    files: { 'src/old.ts': 95 },
  };
  const parsed = {
    all: 59,
    files: new Map([['src/old.ts', 95], ['dist/new.js', 55]]),
    lineCounts: new Map([['src/old.ts', 100], ['dist/new.js', 1000]]),
    skipped: 0,
  };
  assert.deepEqual(coverageGate.assessCoverage(parsed, base), []);

  const lowNew = {
    ...parsed,
    files: new Map([['src/old.ts', 95], ['dist/new.js', 40]]),
  };
  const violations = coverageGate.assessCoverage(lowNew, base);
  assert.ok(violations.some(value => /新增文件目录 dist/.test(value)));
});

test('覆盖棘轮仍拒绝共同文件行覆盖回撤', () => {
  const violations = coverageGate.assessCoverage(
    {
      all: 80,
      files: new Map([['src/old.ts', 80]]),
      lineCounts: new Map([['src/old.ts', 100]]),
      skipped: 0,
    },
    { globalLine: 90, dirLines: { src: 95 }, skipped: 0, files: { 'src/old.ts': 95 } },
  );
  assert.ok(violations.some(value => /共同文件行覆盖回撤/.test(value)));
});

test('覆盖棘轮拒绝仓库内基线文件消失但忽略仓库外临时夹具', () => {
  const violations = coverageGate.assessCoverage(
    { all: 95, files: new Map([['src/kept.ts', 95]]), skipped: 0 },
    {
      globalLine: 90,
      dirLines: { src: 90 },
      skipped: 0,
      files: { 'src/kept.ts': 95, 'src/gone.ts': 80, '../tmp/mock.mjs': 100 },
    },
  );
  assert.ok(violations.some(v => /文件 src\/gone\.ts .*消失/.test(v)));
  assert.ok(!violations.some(v => /tmp\/mock/.test(v)));
});

test('覆盖率解析接纳带数字覆盖率的未知扩展名文件', () => {
  const parsed = coverageGate.parseTap([
    'start of coverage report',
    'ℹ all files | 95 | 90 | 90 |',
    'ℹ src | | | |',
    'ℹ  plugin.rs | 95 | 90 | 90 |',
    'end of coverage report',
  ].join('\n'));
  assert.equal(parsed.files.get('src/plugin.rs'), 95);
  assert.equal(parsed.coverageErrors, 0);
});

test('覆盖率解析将 Windows 驱动器绝对路径归入外部夹具命名空间', () => {
  const parsed = coverageGate.parseTap([
    'start of coverage report',
    'ℹ all files | 95 | 90 | 90 |',
    'ℹ C: | | | |',
    'ℹ  Users | | | |',
    'ℹ   runner | | | |',
    'ℹ    Temp | | | |',
    'ℹ     fixture.mjs | 100 | 100 | 100 |',
    'end of coverage report',
  ].join('\n'));
  assert.equal(parsed.files.get('../Users/runner/Temp/fixture.mjs'), 100);
  assert.equal(parsed.coverageErrors, 0);
});

test('覆盖率解析拒绝重复文件行与不完整报告边界', () => {
  const duplicate = coverageGate.parseTap([
    'start of coverage report',
    'ℹ all files | 95 | 90 | 90 |',
    'ℹ src | | | |',
    'ℹ  input.ts | 95 | 90 | 90 |',
    'ℹ  input.ts | 80 | 90 | 90 |',
    'end of coverage report',
  ].join('\n'));
  assert.equal(duplicate.files.get('src/input.ts'), 95);
  assert.ok(duplicate.coverageErrors > 0);

  for (const lines of [
    ['ℹ all files | 95 | 90 | 90 |', 'end of coverage report'],
    ['start of coverage report', 'ℹ all files | 95 | 90 | 90 |'],
  ]) {
    const parsed = coverageGate.parseTap(lines.join('\n'));
    assert.ok(parsed.coverageErrors > 0);
  }
});

test('覆盖门拒绝合法全局汇总下的空文件集合', () => {
  const output = [
    'start of coverage report',
    'ℹ all files | 95 | 90 | 90 |',
    'end of coverage report',
    'tests 10',
    'pass 10',
    'fail 0',
  ].join('\n');
  const result = coverageGate.assessSuite(coverageGate.parseTap(output), output, 0);
  assert.ok(result.error);
  assert.match(result.error, /文件集合为空|没有覆盖文件/);
});
