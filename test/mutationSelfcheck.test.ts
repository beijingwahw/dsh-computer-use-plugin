// test/mutationSelfcheck.test.ts
// ΝΩ-40 变异器回归自检（scripts/mutation_lint.mjs 的护栏自证）。
// ΠΑΝ-87（C2-6/M-1）：自检默认化——--selfcheck-weak 全程只读写一次性沙箱探针
// （src/fixtures/.mutation_lint_probe.<run-id>.tmp.ts + 弱测试临时文件，跑完即删 + 清理校验），
// 绝不改真实源码 ⇒ 不再需要 MUTATION_LINT_SELFCHECK=1 独占显式环境变量
// （旧门槛 = 自检本身无执法的治理缺口）。校验点：进程退出 0、弱测试得低分
// （只断言导出的测试近乎全盲）、算子登记册在报告可见、等价变异豁免按类列示
// （显式理由、不计分母）、沙箱探针与弱测试零残留。
import { test as nodeTest, type TestFn, type TestOptions } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RUN_ID = `${process.pid}-${randomUUID()}`;
const childEnv = { ...process.env, NODE_V8_COVERAGE: '' };
const test = (
  name: string,
  optionsOrFn: TestOptions | TestFn,
  maybeFn?: TestFn,
) => typeof optionsOrFn === 'function'
  ? nodeTest(name, { concurrency: false }, optionsOrFn)
  : nodeTest(name, { ...optionsOrFn, concurrency: false }, maybeFn);

function runMutationFixture(
  targetRel: string,
  testRel: string,
  targetText: string,
  testText: string,
  extraArgs: string[] = [],
  preloadRel?: string,
  timeoutMs = 220_000,
  expectRestored = true,
) {
  const target = path.join(root, targetRel);
  const testFile = path.join(root, testRel);
  const fixtureDir = path.dirname(target);
  assert.ok(!fs.existsSync(target), '一次性靶不预存在');
  assert.ok(!fs.existsSync(testFile), '一次性测试不预存在');
  fs.mkdirSync(fixtureDir, { recursive: true });
  fs.mkdirSync(path.dirname(testFile), { recursive: true });
  fs.writeFileSync(target, targetText, 'utf8');
  fs.writeFileSync(testFile, testText, 'utf8');
  try {
    const result = spawnSync(
      process.execPath,
      [
        ...(preloadRel ? ['--import', pathToFileURL(path.join(root, preloadRel)).href] : []),
        path.join(root, 'scripts', 'mutation_lint.mjs'), '--target', targetRel, '--tests', testRel, ...extraArgs,
      ],
      { cwd: root, encoding: 'utf8', timeout: timeoutMs, env: childEnv },
    );
    if (expectRestored) {
      assert.equal(fs.readFileSync(target, 'utf8'), targetText, '变异器必须字节级还原一次性靶');
    } else {
      assert.notEqual(fs.readFileSync(target, 'utf8'), targetText, '清理失败时禁止还原仍被存活进程树读取的靶');
    }
    return result;
  } finally {
    if (fs.existsSync(target)) fs.unlinkSync(target);
    if (fs.existsSync(testFile)) fs.unlinkSync(testFile);
  }
}

function selfcheckArtifacts(stdout: string) {
  const probeRel = stdout.match(/\[mutation_lint\] 自检探针路径：(.+)/)?.[1];
  const weakRel = stdout.match(/\[mutation_lint\] 弱测试路径：(.+)/)?.[1];
  assert.ok(probeRel, `自检探针路径未披露\n${stdout}`);
  assert.ok(weakRel, `弱测试路径未披露\n${stdout}`);
  return { probe: path.join(root, probeRel), weak: path.join(root, weakRel) };
}

function cleanupSelfcheckArtifacts(stdout: string) {
  for (const label of ['自检探针路径', '弱测试路径']) {
    const rel = stdout.match(new RegExp(`\\[mutation_lint\\] ${label}：(.+)`))?.[1];
    if (!rel) continue;
    const abs = path.join(root, rel);
    if (fs.existsSync(abs)) fs.unlinkSync(abs);
  }
}

test('D-G97①: 类型无效变异标 INVALID、退出有效分母，不得借测试失败虚增击杀', { timeout: 240_000 }, () => {
  const stem = `mutationG97Invalid.${RUN_ID}`;
  const targetRel = `src/fixtures/${stem}.tmp.ts`;
  const testRel = `test/fixtures/${stem}.tmp.test.ts`;
  const targetText = [
    'export function clamp(v: number): number {',
    '  if (v < 0) return 0;',
    '  if (v > 10) return 10;',
    '  return v;',
    '}',
    '',
  ].join('\n');
  const testText = [
    "import { test } from 'node:test';",
    "import assert from 'node:assert/strict';",
    `import { clamp } from '../../src/fixtures/${stem}.tmp.ts';`,
    "test('clamp behavior', () => {",
    '  assert.equal(clamp(-1), 0);',
    '  assert.equal(clamp(0.5), 0.5);',
    '  assert.equal(clamp(5), 5);',
    '  assert.equal(clamp(9.5), 9.5);',
    '  assert.equal(clamp(11), 10);',
    '});',
    '',
  ].join('\n');
  const r = runMutationFixture(
    targetRel,
    testRel,
    targetText,
    testText,
    ['--budget', '12', '--seed', '42'],
  );
  assert.equal(r.status, 0, `stdout:\n${r.stdout}\nstderr:\n${r.stderr}`);
  assert.match(r.stdout, /抽样 12 个/);
  assert.match(r.stdout, /INVALID/);
  const invalid = Number(r.stdout.match(/编译无效 (\d+) 个/)?.[1]);
  assert.ok(invalid > 0, '显式 number 返回类型下的 return undefined 必须被编译诊断拦截');
  const ledger = r.stdout.match(/变异体 (\d+)（计分池 \d+，等价豁免 \d+）｜击杀 (\d+)（含超时击杀 \d+）｜存活 (\d+)/);
  assert.ok(ledger, `变异账缺失\n${r.stdout}`);
  const total = Number(ledger[1]);
  const killed = Number(ledger[2]);
  const survivors = Number(ledger[3]);
  assert.ok(total < 12, '无效变异不得留在有效分母');
  assert.equal(total, killed + survivors, '有效分母只能包含 KILL 与 SURVIVE');
  assert.match(r.stdout, /执法力分数：100\.0%/);
});

test('D-G97④: 原子替换遇一次性 UNKNOWN 共享冲突时重试，靶字节还原且无临时残留', { timeout: 120_000 }, () => {
  const stem = `mutationG97Atomic.${RUN_ID}`;
  const targetRel = `src/fixtures/${stem}.tmp.ts`;
  const testRel = `test/fixtures/${stem}.tmp.test.ts`;
  const preloadRel = `test/fixtures/${stem}Fail.mjs`;
  const markerRel = `test/fixtures/${stem}Fail.marker`;
  const targetAbs = path.join(root, targetRel);
  const markerAbs = path.join(root, markerRel);
  const targetText = 'export function twice(n: number): number { return n * 2; }\n';
  const testText = [
    "import { test } from 'node:test';",
    "import assert from 'node:assert/strict';",
    `import { twice } from '../../src/fixtures/${stem}.tmp.ts';`,
    "test('twice behavior', () => { assert.equal(twice(3), 6); assert.equal(twice(-2), -4); });",
    '',
  ].join('\n');
  const preloadText = [
    "import fs from 'node:fs';",
    'const original = fs.renameSync;',
    'let injected = false;',
    'fs.renameSync = (from, to) => {',
    `  if (!injected && String(to) === ${JSON.stringify(targetAbs)}) {`,
    '    injected = true;',
    `    fs.writeFileSync(${JSON.stringify(markerAbs)}, 'injected');`,
    "    throw Object.assign(new Error('injected UNKNOWN'), { code: 'UNKNOWN' });",
    '  }',
    '  return original(from, to);',
    '};',
    '',
  ].join('\n');
  assert.ok(!fs.existsSync(markerAbs), '注入标记不预存在');
  fs.writeFileSync(path.join(root, preloadRel), preloadText, 'utf8');
  try {
    const r = runMutationFixture(
      targetRel,
      testRel,
      targetText,
      testText,
      ['--budget', '2', '--seed', '42'],
      preloadRel,
    );
    assert.equal(r.status, 0, `stdout:\n${r.stdout}\nstderr:\n${r.stderr}`);
    assert.equal(fs.readFileSync(markerAbs, 'utf8'), 'injected', '一次性 UNKNOWN 必须真实注入');
    assert.match(r.stdout, /RESTORE-OK（字节级一致）/);
    const fixtureDir = path.dirname(targetAbs);
    const leftovers = fs.existsSync(fixtureDir)
      ? fs.readdirSync(fixtureDir)
        .filter((name) => name.includes(stem) && name.includes('.mutation-lint-'))
      : [];
    assert.deepEqual(leftovers, [], '成功路径不得遗留原子写临时文件');
  } finally {
    if (fs.existsSync(markerAbs)) fs.unlinkSync(markerAbs);
    if (fs.existsSync(path.join(root, preloadRel))) fs.unlinkSync(path.join(root, preloadRel));
  }
});

test('D-G97②: 测试子进程在支持时启用原生 TS strip-types，不把旧 Node 支持当默认能力', () => {
  const source = fs.readFileSync(path.join(root, 'scripts', 'mutation_lint.mjs'), 'utf8');
  const runTests = source.slice(source.indexOf('function runTests'), source.indexOf('// ── 临时弱测试'));
  assert.match(source, /allowedNodeEnvironmentFlags[\s\S]*--experimental-strip-types/);
  assert.match(runTests, /\.\.\.NODE_STRIP_TYPES_ARGS/);
});

test('D-G97③: 弱测试生成低分基线也让 100% 棘轮失败，且 verify 真实消费棘门', { timeout: 240_000 }, () => {
  const stem = `mutationG97Ratchet.${RUN_ID}`;
  const targetRel = `src/fixtures/${stem}.tmp.ts`;
  const testRel = `test/fixtures/${stem}.tmp.test.ts`;
  const baselineRel = `.mutation_lint_${stem}.tmp.json`;
  const baseline = path.join(root, baselineRel);
  assert.ok(!fs.existsSync(baseline), '一次性棘轮基线不预存在');
  const targetText = [
    'export function scale(n: number): number {',
    '  const factor = 2;',
    '  if (n < 0) return 0;',
    '  return n * factor;',
    '}',
    '',
  ].join('\n');
  const testText = [
    "import { test } from 'node:test';",
    "import assert from 'node:assert/strict';",
    `import * as mod from '../../src/fixtures/${stem}.tmp.ts';`,
    "test('weak: exports exist', () => {",
    "  assert.ok(mod && typeof mod === 'object' && Object.keys(mod).length > 0);",
    '});',
    '',
  ].join('\n');
  try {
    const r = runMutationFixture(
      targetRel,
      testRel,
      targetText,
      testText,
      ['--budget', '3', '--seed', '42', '--baseline', baselineRel, '--update-baseline', '--min-score', '100'],
    );
    assert.notEqual(r.status, 0, `弱测试不应通过 100% 棘门\nstdout:\n${r.stdout}\nstderr:\n${r.stderr}`);
    assert.match(`${r.stdout}\n${r.stderr}`, /棘轮未通过/);
    const saved = JSON.parse(fs.readFileSync(baseline, 'utf8'));
    assert.equal(saved.minScore, 100);
    assert.ok(saved.baselineScore < 100, '基线必须如实记录弱测试低分，不得伪造 100%');
  } finally {
    if (fs.existsSync(baseline)) fs.unlinkSync(baseline);
  }
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  assert.match(pkg.scripts['mutation:ratchet'], /scripts\/mutation_lint\.mjs/);
  assert.match(pkg.scripts.verify, /mutation:ratchet/);
});

test('ΠΑΝ-87 mutation_lint 自检默认化：沙箱探针跑通 + 弱测试低分 + 豁免登记可见 + 零残留（无需环境变量）', { timeout: 240_000 }, () => {
  const r = spawnSync(
    process.execPath,
    [
      path.join(root, 'scripts', 'mutation_lint.mjs'),
      '--selfcheck-weak',
      '--budget', '8',
      '--seed', '42',
    ],
    { cwd: root, encoding: 'utf8', timeout: 220_000 },
  );
  try {
    assert.equal(r.status, 0, `自检非零退出\nstdout:\n${r.stdout}\nstderr:\n${r.stderr}`);
  // 弱测试近乎全盲 ⇒ 低分（自检语义核心：弱测试应得低分）
  assert.match(r.stdout, /自检判定：弱测试分数 [0-9.]+%（期望 ≤ 40 —— 只断言导出的测试应近乎全盲） ✓/);
  // ΠΑΝ-87 治理面：算子登记册 + 豁免登记（显式理由）在报告可见
  assert.match(r.stdout, /变异算子登记册 8 算子：/);
  assert.match(r.stdout, /豁免 \[const-data\] ×\d+ —— /, 'const-data 豁免按类列示（显式理由，不计分母）');
  assert.match(r.stdout, /豁免 \[timing-const\] ×\d+ —— /);
  assert.match(r.stdout, /豁免 \[log-stmt\] ×\d+ —— /);
  assert.match(r.stdout, /基线通过（exit=0；测试执行：1 tests \/ 1 pass）/, '嵌套 node:test 环境不得空跑');
  assert.match(r.stdout, /治理面：package\.json 的 mutation:ratchet 已接入 verify/, '治理契约已接入真实 verify');
  // 沙箱清理：一次性探针与弱测试零残留
  assert.match(r.stdout, /沙箱探针清理：REMOVED（一次性探针已删）/);
  const artifacts = selfcheckArtifacts(r.stdout);
  assert.ok(!fs.existsSync(artifacts.probe), '探针不残留');
  assert.ok(!fs.existsSync(artifacts.weak), '弱测试临时文件不残留');
  } finally {
    cleanupSelfcheckArtifacts(r.stdout);
  }
});

test('ΠΑΝ-87 dry-run 面：豁免位在 dry-run 列示（等价变异豁免可见性）', { timeout: 60_000 }, () => {
  const r = spawnSync(
    process.execPath,
    [path.join(root, 'scripts', 'mutation_lint.mjs'), '--selfcheck-weak', '--dry-run', '--seed', '7'],
    { cwd: root, encoding: 'utf8', timeout: 50_000 },
  );
  try {
    assert.equal(r.status, 0, `dry-run 非零退出\nstdout:\n${r.stdout}\nstderr:\n${r.stderr}`);
  assert.match(r.stdout, /候选变异体 \d+ 个 = 计分 \d+ \+ 等价豁免 \d+/);
  assert.match(r.stdout, /等价变异豁免 \d+ 处（不计分母；逐类理由）/);
  assert.match(r.stdout, /--dry-run：未写盘、未跑测试。/);
  const artifacts = selfcheckArtifacts(r.stdout);
  assert.ok(!fs.existsSync(artifacts.probe), 'dry-run 后探针同样清理');
  assert.ok(!fs.existsSync(artifacts.weak), 'dry-run 后弱测试同样清理');
  } finally {
    cleanupSelfcheckArtifacts(r.stdout);
  }
});

test('D-G97⑤: 两个并行自检进程的一次性靶与测试文件互不碰撞', { timeout: 500_000 }, async () => {
  const args = [
    '--test', '--test-name-pattern=D-G97①', '--import', './test/register.mjs',
    'test/mutationSelfcheck.test.ts',
  ];
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  delete env.NODE_TEST_WORKER_ID;
  const rootTestFiles = fs.readdirSync(path.join(root, 'test')).filter((name) => name.endsWith('.test.ts'));
  const run = (childArgs: string[], onStdout?: (stdout: string) => void, timeoutMs = 220_000) => new Promise<{
    status: number | null; stdout: string; stderr: string; timedOut: boolean;
  }>((resolve, reject) => {
    const child = spawn(process.execPath, childArgs, { cwd: root, env, detached: process.platform !== 'win32' });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let killTimer: ReturnType<typeof setTimeout> | undefined;
    const terminateTree = () => {
      if (!child.pid) return;
      if (process.platform === 'win32') {
        const graceful = spawnSync('taskkill', ['/pid', String(child.pid), '/T'], { stdio: 'ignore' });
        if (graceful.status !== 0) spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
      } else {
        let signalled = false;
        try { process.kill(-child.pid, 'SIGTERM'); signalled = true; } catch { /* 进程已退出 */ }
        if (signalled) {
          killTimer = setTimeout(() => {
            try { process.kill(-child.pid!, 'SIGKILL'); } catch { /* 进程组已退出 */ }
          }, 2_000);
          killTimer.unref();
        } else {
          try { process.kill(-child.pid, 'SIGKILL'); } catch { /* 进程组已退出 */ }
        }
      }
    };
    const timer = setTimeout(() => { timedOut = true; terminateTree(); }, timeoutMs);
    timer.unref();
    child.stdout.on('data', (chunk: Buffer | string) => { stdout += chunk; onStdout?.(stdout); });
    child.stderr.on('data', (chunk: Buffer | string) => { stderr += chunk; });
    child.on('error', (error) => { clearTimeout(timer); if (killTimer) clearTimeout(killTimer); reject(error); });
    child.on('close', (status: number | null) => {
      clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      resolve({ status, stdout, stderr, timedOut });
    });
  });
  const results = await Promise.all([run(args), run(args)]);
  for (const [index, result] of results.entries()) {
    assert.equal(result.timedOut, false, `并行自检 ${index + 1} 超时`);
    assert.match(result.stdout, /✔ D-G97①:/, `并行自检 ${index + 1} 未实际执行目标测试\nstdout:\n${result.stdout}\nstderr:\n${result.stderr}`);
    assert.equal(result.status, 0, `并行自检 ${index + 1} 失败\nstdout:\n${result.stdout}\nstderr:\n${result.stderr}`);
  }
  const selfcheckArgs = [path.join(root, 'scripts', 'mutation_lint.mjs'), '--selfcheck-weak', '--budget', '2', '--seed', '42'];
  let weakTestDiscovered = false;
  const selfcheckResults = await Promise.all([
    run(selfcheckArgs, (stdout) => {
      const weakRel = stdout.match(/\[mutation_lint\] 弱测试路径：(.+)/)?.[1];
      if (weakRel && path.dirname(weakRel) === 'test') weakTestDiscovered ||= rootTestFiles.includes(path.basename(weakRel));
    }),
    run(selfcheckArgs),
  ]);
  const artifactPaths = [];
  for (const [index, result] of selfcheckResults.entries()) {
    assert.equal(result.timedOut, false, `并行弱测试自检 ${index + 1} 超时`);
    assert.equal(result.status, 0, `并行弱测试自检 ${index + 1} 失败\nstdout:\n${result.stdout}\nstderr:\n${result.stderr}`);
    const artifacts = selfcheckArtifacts(result.stdout);
    assert.ok(!fs.existsSync(artifacts.probe), `并行探针 ${index + 1} 未清理`);
    assert.ok(!fs.existsSync(artifacts.weak), `并行弱测试 ${index + 1} 未清理`);
    assert.match(path.relative(root, artifacts.weak).split(path.sep).join('/'), /^test\/fixtures\//, '弱测试不得进入 test/*.test.ts 发现域');
    artifactPaths.push(artifacts.probe, artifacts.weak);
  }
  assert.equal(weakTestDiscovered, false, '运行中的弱测试不得被根目录测试 glob 发现');
  assert.equal(new Set(artifactPaths).size, 4, '并行自检必须披露四个互不相同的实例路径');
  const hangingTree = [
    "const { spawn } = require('node:child_process');",
    "spawn(process.execPath, ['-e', \"process.on('SIGTERM', () => {}); setInterval(() => {}, 1000);\"], { stdio: 'inherit' });",
    "process.on('SIGTERM', () => {});",
    'setInterval(() => {}, 1000);',
  ].join(' ');
  const started = Date.now();
  const hung = await run(['-e', hangingTree], undefined, 100);
  assert.equal(hung.timedOut, true, '忽略 SIGTERM 的祖孙进程必须触发超时升级');
  assert.ok(Date.now() - started < 10_000, `超时进程树未在升级窗口内关闭：${hung.stdout}\n${hung.stderr}`);
});

test('D-G97⑥: 生产 runTests 超时关闭整个进程树与继承管道后才返回', { timeout: 60_000 }, async () => {
  const stem = `mutationG97Tree.${RUN_ID}`;
  const targetRel = `src/fixtures/${stem}.tmp.ts`;
  const testRel = `test/fixtures/${stem}.tmp.test.ts`;
  const preloadRel = `test/fixtures/${stem}Timeout.mjs`;
  const pidRel = `test/fixtures/${stem}Descendant.pid`;
  const survivorRel = `test/fixtures/${stem}Descendant.survived`;
  const aliveAtKillRel = `test/fixtures/${stem}Descendant.alive-at-kill`;
  const pidAbs = path.join(root, pidRel);
  const survivorAbs = path.join(root, survivorRel);
  const aliveAtKillAbs = path.join(root, aliveAtKillRel);
  const preloadAbs = path.join(root, preloadRel);
  assert.ok(!fs.existsSync(pidAbs), '后代 PID 标记不预存在');
  assert.ok(!fs.existsSync(survivorAbs), '后代存活标记不预存在');
  assert.ok(!fs.existsSync(aliveAtKillAbs), '超时结算后代状态标记不预存在');
  fs.writeFileSync(preloadAbs, [
    "import fs from 'node:fs';",
    "import childProcess from 'node:child_process';",
    "import { syncBuiltinESMExports } from 'node:module';",
    'const originalSpawn = childProcess.spawn;',
    'const originalSetTimeout = globalThis.setTimeout;',
    'const originalLog = console.log;',
    'let armed = false;',
    'globalThis.setTimeout = (callback, delay, ...args) => originalSetTimeout(callback, armed && delay === 120_000 ? 1_000 : delay, ...args);',
    'childProcess.spawn = (...args) => {',
    "  if (armed && args[0] === 'taskkill') {",
    '    const script = "setTimeout(() => require(\'node:child_process\').spawnSync(\'taskkill\', " + JSON.stringify(args[1]) + ", { stdio: \'ignore\' }), 300);";',
    "    return originalSpawn(process.execPath, ['-e', script], args[2]);",
    '  }',
    '  const child = originalSpawn(...args);',
    '  if (!armed) child.once(\'close\', () => { armed = true; });',
    '  return child;',
    '};',
    'console.log = (...args) => {',
    `  if (String(args[0]).includes('KILL(超时)') && fs.existsSync(${JSON.stringify(pidAbs)})) {`,
    '    let alive = true;',
    "    try { process.kill(Number(fs.readFileSync(pidAbs, 'utf8')), 0); } catch { alive = false; }",
    `    fs.writeFileSync(${JSON.stringify(aliveAtKillAbs)}, String(alive));`,
    '  }',
    '  return originalLog(...args);',
    '};',
    'syncBuiltinESMExports();',
    '',
  ].join('\n'), 'utf8');
  try {
    const descendantCode = [
      "process.on('SIGTERM', () => {});",
      `setTimeout(() => require('node:fs').writeFileSync(${JSON.stringify(survivorAbs)}, 'survived'), 10_000);`,
      'setInterval(() => {}, 1000);',
    ].join(' ');
    const targetText = 'export function required(): number { return 1; }\n';
    const testText = [
      "import { test } from 'node:test';",
      "import assert from 'node:assert/strict';",
      "import { spawn } from 'node:child_process';",
      "import fs from 'node:fs';",
      `import { required } from '../../src/fixtures/${stem}.tmp.ts';`,
      "test('production timeout process tree', () => {",
      '  if (required() !== 1) {',
      `    const child = spawn(process.execPath, ['-e', ${JSON.stringify(descendantCode)}], { stdio: 'inherit' });`,
      `    fs.writeFileSync(${JSON.stringify(pidAbs)}, String(child.pid));`,
      '    setInterval(() => {}, 1000);',
      '  }',
      '  assert.equal(required(), 1);',
      '});',
      '',
    ].join('\n');
    const r = runMutationFixture(targetRel, testRel, targetText, testText, ['--budget', '1', '--seed', '42'], preloadRel);
    assert.equal(r.status, 0, `stdout:\n${r.stdout}\nstderr:\n${r.stderr}`);
    assert.match(r.stdout, /KILL\(超时\)/);
    assert.match(r.stdout, /RESTORE-OK（字节级一致）/);
    assert.ok(fs.existsSync(aliveAtKillAbs), '超时结算必须现场观察后代是否仍存活');
    assert.equal(fs.readFileSync(aliveAtKillAbs, 'utf8'), 'false', 'runTests 必须等待后代关闭后才报告超时击杀');
    assert.ok(fs.existsSync(pidAbs), '变异臂必须真实 spawn 忽略 SIGTERM 的后代');
    await new Promise((resolve) => setTimeout(resolve, 1_200));
    assert.equal(fs.existsSync(survivorAbs), false, `生产超时返回后后代不得继续运行\nstdout:\n${r.stdout}\nstderr:\n${r.stderr}`);
    const pid = Number(fs.readFileSync(pidAbs, 'utf8'));
    let alive = true;
    try { process.kill(pid, 0); } catch { alive = false; }
    assert.equal(alive, false, `后代进程仍在：pid=${pid}`);
  } finally {
    if (fs.existsSync(pidAbs)) {
      const pid = Number(fs.readFileSync(pidAbs, 'utf8'));
      if (Number.isInteger(pid) && pid > 0) {
        if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore' });
        else { try { process.kill(pid, 'SIGKILL'); } catch { /* 已退出 */ } }
      }
    }
    for (const abs of [preloadAbs, pidAbs, survivorAbs, aliveAtKillAbs]) if (fs.existsSync(abs)) fs.unlinkSync(abs);
  }
});

test('D-G97⑦: 全部变异编译无效时拒绝零有效分母假绿', { timeout: 60_000 }, () => {
  const stem = `mutationG97Zero.${RUN_ID}`;
  const targetRel = `src/fixtures/${stem}.tmp.ts`;
  const testRel = `test/fixtures/${stem}.tmp.test.ts`;
  const targetText = 'export function broken(): number { return undefined as unknown as number; }\n';
  const testText = [
    "import { test } from 'node:test';",
    "import assert from 'node:assert/strict';",
    `import { broken } from '../../src/fixtures/${stem}.tmp.ts';`,
    "test('baseline remains executable', () => { assert.equal(broken(), undefined); });",
    '',
  ].join('\n');
  const r = runMutationFixture(targetRel, testRel, targetText, testText, ['--budget', '1', '--seed', '42']);
  assert.equal(r.status, 2, `stdout:\n${r.stdout}\nstderr:\n${r.stderr}`);
  assert.match(`${r.stdout}\n${r.stderr}`, /有效变异分母为 0/);
  assert.doesNotMatch(`${r.stdout}\n${r.stderr}`, /执法力分数：/);
  assert.match(r.stdout, /RESTORE-OK（字节级一致）/);
});

test('D-G97⑧: 弱测试临时文件删除失败必须非零退出', { timeout: 60_000 }, () => {
  const stem = `mutationG97Cleanup.${RUN_ID}`;
  const preloadRel = `test/fixtures/${stem}Cleanup.mjs`;
  const preloadAbs = path.join(root, preloadRel);
  let artifacts: { probe: string; weak: string } | null = null;
  let observed: { probeExists: boolean; weakExists: boolean } | null = null;
  fs.writeFileSync(preloadAbs, [
    "import fs from 'node:fs';",
    'const originalUnlink = fs.unlinkSync;',
    'fs.unlinkSync = (target, ...args) => {',
    "  if (String(target).includes('mutation_lint_weak.')) {",
    "    throw Object.assign(new Error('injected weak-test unlink failure'), { code: 'EPERM' });",
    '  }',
    '  return originalUnlink(target, ...args);',
    '};',
    '',
  ].join('\n'), 'utf8');
  let r: ReturnType<typeof spawnSync> | undefined;
  try {
    r = spawnSync(process.execPath, [
      '--import', pathToFileURL(preloadAbs).href,
      path.join(root, 'scripts', 'mutation_lint.mjs'), '--selfcheck-weak', '--budget', '1', '--seed', '42',
    ], { cwd: root, encoding: 'utf8', timeout: 50_000, env: childEnv });
  } finally {
    // 先披露/观察/清理再断言：任一断言失败都不能泄漏弱测试。
    if (r) {
      artifacts = selfcheckArtifacts(String(r.stdout));
      observed = {
        probeExists: fs.existsSync(artifacts.probe),
        weakExists: fs.existsSync(artifacts.weak),
      };
      cleanupSelfcheckArtifacts(String(r.stdout));
    }
    if (fs.existsSync(preloadAbs)) fs.unlinkSync(preloadAbs);
  }
  assert.ok(r, '自检必须返回可观察结果');
  assert.equal(r.status, 4, `stdout:\n${r.stdout}\nstderr:\n${r.stderr}`);
  assert.match(`${r.stdout}\n${r.stderr}`, /还原清理失败/);
  assert.match(String(r.stdout), /弱测试临时文件已删除：否（FAIL）/);
  assert.equal(observed!.probeExists, false, '探针仍须独立清理');
  assert.equal(observed!.weakExists, true, '注入失败必须留下可见证据');
});

test('D-G97⑨: 首个探针写入前的 SIGTERM 也由已安装护栏清理', { timeout: 30_000 }, () => {
  const stem = `mutationG97Signal.${RUN_ID}`;
  const preloadRel = `test/fixtures/${stem}Signal.mjs`;
  const markerRel = `test/fixtures/${stem}Probe.path`;
  const preloadAbs = path.join(root, preloadRel);
  const markerAbs = path.join(root, markerRel);
  fs.writeFileSync(preloadAbs, [
    "import fs from 'node:fs';",
    'const originalWrite = fs.writeFileSync;',
    'let injected = false;',
    'fs.writeFileSync = (target, ...args) => {',
    '  const result = originalWrite(target, ...args);',
    "  if (!injected && String(target).includes('.mutation_lint_probe.')) {",
    '    injected = true;',
    `    originalWrite(${JSON.stringify(markerAbs)}, String(target));`,
    "    if (process.platform === 'win32') process.emit('SIGTERM', 'SIGTERM');",
    "    else process.kill(process.pid, 'SIGTERM');",
    '    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);',
    '  }',
    '  return result;',
    '};',
    '',
  ].join('\n'), 'utf8');
  try {
    const r = spawnSync(process.execPath, [
      '--import', pathToFileURL(preloadAbs).href,
      path.join(root, 'scripts', 'mutation_lint.mjs'), '--selfcheck-weak', '--dry-run', '--budget', '1',
    ], { cwd: root, encoding: 'utf8', timeout: 20_000, env: childEnv });
    assert.notEqual(r.status, 0, `stdout:\n${r.stdout}\nstderr:\n${r.stderr}\nsignal:${r.signal}`);
    assert.ok(fs.existsSync(markerAbs), '信号必须真实注入到首个探针写入窗口');
    const probeAbs = fs.readFileSync(markerAbs, 'utf8');
    assert.equal(fs.existsSync(probeAbs), false, '早期信号也不得遗留一次性探针');
    const source = fs.readFileSync(path.join(root, 'scripts', 'mutation_lint.mjs'), 'utf8');
    const handlerAt = source.indexOf("for (const sig of ['SIGINT', 'SIGTERM'])");
    const writeAt = source.indexOf('fs.writeFileSync(probeAbs');
    assert.ok(handlerAt >= 0 && writeAt > handlerAt, '信号护栏必须先于首个探针写入安装');
  } finally {
    if (fs.existsSync(markerAbs)) {
      const probeAbs = fs.readFileSync(markerAbs, 'utf8');
      if (fs.existsSync(probeAbs)) fs.unlinkSync(probeAbs);
    }
    if (fs.existsSync(preloadAbs)) fs.unlinkSync(preloadAbs);
    if (fs.existsSync(markerAbs)) fs.unlinkSync(markerAbs);
  }
});

test('D-G97⑩: 运行中收到退出信号先关闭测试进程树再还原靶文件', { timeout: 60_000 }, async () => {
  const stem = `mutationG97Shutdown.${RUN_ID}`;
  const targetRel = `src/fixtures/${stem}.tmp.ts`;
  const testRel = `test/fixtures/${stem}.tmp.test.ts`;
  const preloadRel = `test/fixtures/${stem}Shutdown.mjs`;
  const pidRel = `test/fixtures/${stem}Descendant.pid`;
  const survivorRel = `test/fixtures/${stem}Descendant.survived`;
  const spawnCountRel = `test/fixtures/${stem}Spawn.count`;
  const preloadAbs = path.join(root, preloadRel);
  const pidAbs = path.join(root, pidRel);
  const survivorAbs = path.join(root, survivorRel);
  const spawnCountAbs = path.join(root, spawnCountRel);
  fs.writeFileSync(preloadAbs, [
    "import fs from 'node:fs';",
    "import childProcess from 'node:child_process';",
    "import { syncBuiltinESMExports } from 'node:module';",
    'const originalSpawn = childProcess.spawn;',
    'let testSpawns = 0;',
    'childProcess.spawn = (...args) => {',
    '  const child = originalSpawn(...args);',
    "  if (Array.isArray(args[1]) && args[1].includes('--test')) {",
    '    testSpawns++;',
    `    fs.writeFileSync(${JSON.stringify(spawnCountAbs)}, String(testSpawns));`,
    '  }',
    '  return child;',
    '};',
    'syncBuiltinESMExports();',
    'const signal = () => {',
    "  if (process.platform === 'win32') process.emit('SIGTERM', 'SIGTERM');",
    "  else process.kill(process.pid, 'SIGTERM');",
    '};',
    `const poll = setInterval(() => {`,
    `  if (fs.existsSync(${JSON.stringify(pidAbs)})) {`,
    '    clearInterval(poll);',
    '    setTimeout(signal, 100);',
    '  }',
    '}, 20);',
    'setTimeout(() => { clearInterval(poll); signal(); }, 10_000);',
    '',
  ].join('\n'), 'utf8');
  try {
    const descendantCode = [
      "process.on('SIGTERM', () => {});",
      `setTimeout(() => require('node:fs').writeFileSync(${JSON.stringify(survivorAbs)}, 'survived'), 2_500);`,
      'setInterval(() => {}, 1000);',
    ].join(' ');
    const targetText = 'export function required(): number { return 1; }\n';
    const testText = [
      "import { test } from 'node:test';",
      "import assert from 'node:assert/strict';",
      "import { spawn } from 'node:child_process';",
      "import fs from 'node:fs';",
      `import { required } from '../../src/fixtures/${stem}.tmp.ts';`,
      "test('mutant intentionally hangs', () => {",
      '  if (required() !== 1) {',
      `    const child = spawn(process.execPath, ['-e', ${JSON.stringify(descendantCode)}], { stdio: 'inherit' });`,
      `    fs.appendFileSync(${JSON.stringify(pidAbs)}, \`${'${child.pid}'}\\n\`);`,
      '    setInterval(() => {}, 1000);',
      '  }',
      '  assert.equal(required(), 1);',
      '});',
      '',
    ].join('\n');
    const r = runMutationFixture(targetRel, testRel, targetText, testText, ['--budget', '2'], preloadRel);
    assert.notEqual(r.status, 0, `stdout:\n${r.stdout}\nstderr:\n${r.stderr}`);
    assert.match(`${r.stdout}\n${r.stderr}`, /已终止测试进程树并还原/);
    await new Promise((resolve) => setTimeout(resolve, 1_200));
    assert.equal(fs.existsSync(survivorAbs), false, '退出信号处理后后代不得继续运行');
    const pids = fs.readFileSync(pidAbs, 'utf8').trim().split(/\s+/).map(Number);
    assert.equal(pids.length, 1, '退出护栏不得让主循环继续启动下一变异体测试');
    assert.equal(fs.readFileSync(spawnCountAbs, 'utf8'), '2', '只允许基线和首个变异体各启动一次测试进程');
    const pid = pids[0];
    let alive = true;
    try { process.kill(pid, 0); } catch { alive = false; }
    assert.equal(alive, false, `退出信号处理后后代仍在：pid=${pid}`);
  } finally {
    if (fs.existsSync(pidAbs)) {
      for (const pid of fs.readFileSync(pidAbs, 'utf8').trim().split(/\s+/).map(Number)) {
        if (!Number.isInteger(pid) || pid <= 0) continue;
        if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore' });
        else { try { process.kill(pid, 'SIGKILL'); } catch { /* 已退出 */ } }
      }
    }
    for (const abs of [preloadAbs, pidAbs, survivorAbs, spawnCountAbs]) if (fs.existsSync(abs)) fs.unlinkSync(abs);
  }
});

test('D-G97⑪: 进程树终止工具失败不得把存活后代计为超时击杀', { timeout: 45_000 }, () => {
  const stem = `mutationG97TreeFailure.${RUN_ID}`;
  const targetRel = `src/fixtures/${stem}.tmp.ts`;
  const testRel = `test/fixtures/${stem}.tmp.test.ts`;
  const preloadRel = `test/fixtures/${stem}Failure.mjs`;
  const pidRel = `test/fixtures/${stem}Descendant.pid`;
  const survivorRel = `test/fixtures/${stem}Descendant.survived`;
  const pidAbs = path.join(root, pidRel);
  const survivorAbs = path.join(root, survivorRel);
  const preloadAbs = path.join(root, preloadRel);
  fs.writeFileSync(preloadAbs, [
    "import childProcess from 'node:child_process';",
    "import { syncBuiltinESMExports } from 'node:module';",
    'const originalSpawn = childProcess.spawn;',
    'const originalSetTimeout = globalThis.setTimeout;',
    'const originalKill = process.kill;',
    'let armed = false;',
    'globalThis.setTimeout = (callback, delay, ...args) => originalSetTimeout(callback, armed && delay === 120_000 ? 300 : delay, ...args);',
    'childProcess.spawn = (...args) => {',
    '  const child = args[0] === \'taskkill\'',
    "    ? originalSpawn(process.execPath, ['-e', 'process.exit(1)'], args[2])",
    '    : originalSpawn(...args);',
    "  if (!armed) child.once('close', () => { armed = true; });",
    '  return child;',
    '};',
    'process.kill = (pid, signal) => {',
    "  if (pid < 0) throw Object.assign(new Error('injected process-group denial'), { code: 'EPERM' });",
    '  return originalKill(pid, signal);',
    '};',
    'syncBuiltinESMExports();',
    '',
  ].join('\n'), 'utf8');
  try {
    const descendantCode = [
      "process.on('SIGTERM', () => {});",
      `setTimeout(() => require('node:fs').writeFileSync(${JSON.stringify(survivorAbs)}, 'survived'), 10_000);`,
      'setInterval(() => {}, 1000);',
    ].join(' ');
    const targetText = 'export function required(): number { return 1; }\n';
    const testText = [
      "import { test } from 'node:test';",
      "import assert from 'node:assert/strict';",
      "import { spawn } from 'node:child_process';",
      "import fs from 'node:fs';",
      `import { required } from '../../src/fixtures/${stem}.tmp.ts';`,
      "test('mutant hangs when tree termination is unavailable', () => {",
      '  if (required() !== 1) {',
      `    const child = spawn(process.execPath, ['-e', ${JSON.stringify(descendantCode)}], { stdio: 'inherit' });`,
      `    fs.writeFileSync(${JSON.stringify(pidAbs)}, \`${'${process.pid}'}\\n${'${child.pid}'}\\n\`);`,
      '    setInterval(() => {}, 1000);',
      '  }',
      '  assert.equal(required(), 1);',
      '});',
      '',
    ].join('\n');
    const r = runMutationFixture(
      targetRel, testRel, targetText, testText,
      ['--budget', '1', '--seed', '42'], preloadRel, 30_000, false,
    );
    assert.equal(r.status, 4, `stdout:\n${r.stdout}\nstderr:\n${r.stderr}`);
    assert.match(`${r.stdout}\n${r.stderr}`, /测试进程树清理失败：/);
    assert.doesNotMatch(r.stdout, /KILL\(超时\)/);
    assert.match(r.stderr, /跳过还原：.*靶文件可能仍被存活测试树读取/);
    assert.doesNotMatch(r.stdout, /RESTORE-OK/);
  } finally {
    if (fs.existsSync(pidAbs)) {
      for (const pid of fs.readFileSync(pidAbs, 'utf8').trim().split(/\s+/).map(Number)) {
        if (!Number.isInteger(pid) || pid <= 0) continue;
        if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore' });
        else {
          try { process.kill(-pid, 'SIGKILL'); } catch { /* 组已退出 */ }
          try { process.kill(pid, 'SIGKILL'); } catch { /* 已退出 */ }
        }
      }
    }
    for (const abs of [preloadAbs, pidAbs, survivorAbs]) if (fs.existsSync(abs)) fs.unlinkSync(abs);
  }
});

test('D-G97⑫: 原子写临时名逐次随机且 wx 独占，预置硬链不得覆盖或删除', { timeout: 120_000 }, () => {
  const stem = `mutationG97Exclusive.${RUN_ID}`;
  const targetRel = `src/fixtures/${stem}.tmp.ts`;
  const testRel = `test/fixtures/${stem}.tmp.test.ts`;
  const preloadRel = `test/fixtures/${stem}Exclusive.mjs`;
  const sentinelRel = `test/fixtures/${stem}Other-run.tmp`;
  const collisionRel = `test/fixtures/${stem}Collision.path`;
  const preloadAbs = path.join(root, preloadRel);
  const sentinelAbs = path.join(root, sentinelRel);
  const collisionAbs = path.join(root, collisionRel);
  const targetText = 'export function twice(n: number): number { return n * 2; }\n';
  const testText = [
    "import { test } from 'node:test';",
    "import assert from 'node:assert/strict';",
    `import { twice } from '../../src/fixtures/${stem}.tmp.ts';`,
    "test('twice behavior', () => assert.equal(twice(3), 6));",
    '',
  ].join('\n');
  fs.writeFileSync(sentinelAbs, 'another run owns this inode');
  let collision: string | null = null;
  fs.writeFileSync(preloadAbs, [
    "import fs from 'node:fs';",
    'const originalOpen = fs.openSync;',
    'let injected = false;',
    'fs.openSync = (target, flags, mode) => {',
    "  if (!injected && String(target).includes('.mutation-lint-') && String(flags).includes('wx')) {",
    '    injected = true;',
    `    fs.linkSync(${JSON.stringify(sentinelAbs)}, String(target));`,
    `    fs.writeFileSync(${JSON.stringify(collisionAbs)}, String(target));`,
    '  }',
    '  return originalOpen(target, flags, mode);',
    '};',
    '',
  ].join('\n'), 'utf8');
  try {
    const r = runMutationFixture(
      targetRel, testRel, targetText, testText,
      ['--budget', '1', '--seed', '42'], preloadRel,
    );
    assert.equal(r.status, 0, `stdout:\n${r.stdout}\nstderr:\n${r.stderr}`);
    assert.equal(fs.readFileSync(sentinelAbs, 'utf8'), 'another run owns this inode', '不得覆盖另一个运行的硬链内容');
    collision = fs.readFileSync(collisionAbs, 'utf8');
    assert.match(collision, /\.mutation-lint-[0-9a-f-]{36}\.tmp$/, '临时名必须含随机 UUID，而非 PID');
    assert.equal(fs.existsSync(collision), true, 'EEXIST 的临时文件属于另一个运行，不得误删');
  } finally {
    collision ??= fs.existsSync(collisionAbs) ? fs.readFileSync(collisionAbs, 'utf8') : null;
    if (collision && fs.existsSync(collision)) fs.unlinkSync(collision);
    for (const abs of [preloadAbs, sentinelAbs, collisionAbs]) if (fs.existsSync(abs)) fs.unlinkSync(abs);
  }
});

test('D-G97⑬: 真实靶 --dry-run 不执行原子替换或还原写盘', { timeout: 60_000 }, () => {
  const stem = `mutationG97DryTarget.${RUN_ID}`;
  const targetRel = `src/fixtures/${stem}.tmp.ts`;
  const testRel = `test/fixtures/${stem}.tmp.test.ts`;
  const preloadRel = `test/fixtures/${stem}Dry.mjs`;
  const markerRel = `test/fixtures/${stem}Write.marker`;
  const targetAbs = path.join(root, targetRel);
  const preloadAbs = path.join(root, preloadRel);
  const markerAbs = path.join(root, markerRel);
  const targetText = 'export function required(): number { return 1; }\n';
  const testText = [
    "import { test } from 'node:test';",
    "import assert from 'node:assert/strict';",
    `import { required } from '../../src/fixtures/${stem}.tmp.ts';`,
    "test('required behavior', () => assert.equal(required(), 1));",
    '',
  ].join('\n');
  fs.writeFileSync(preloadAbs, [
    "import fs from 'node:fs';",
    'const originalOpen = fs.openSync;',
    'const originalRename = fs.renameSync;',
    'const rejectWrite = (target) => {',
    "  if (String(target).includes('.mutation-lint-') || String(target) === " + JSON.stringify(targetAbs) + ') {',
    `    fs.writeFileSync(${JSON.stringify(markerAbs)}, String(target));`,
    "    throw new Error('dry-run attempted a target write');",
    '  }',
    '};',
    'fs.openSync = (target, flags, ...args) => { if (String(flags).includes("wx")) rejectWrite(target); return originalOpen(target, flags, ...args); };',
    'fs.renameSync = (from, to) => { rejectWrite(to); return originalRename(from, to); };',
    '',
  ].join('\n'), 'utf8');
  try {
    const r = runMutationFixture(targetRel, testRel, targetText, testText, ['--dry-run', '--budget', '1'], preloadRel);
    assert.equal(r.status, 0, `stdout:\n${r.stdout}\nstderr:\n${r.stderr}`);
    assert.equal(fs.existsSync(markerAbs), false, 'dry-run 连 finally 还原也不得写靶');
    assert.match(r.stdout, /--dry-run：未写盘、未跑测试。/);
  } finally {
    for (const abs of [preloadAbs, markerAbs]) if (fs.existsSync(abs)) fs.unlinkSync(abs);
  }
});

test('D-G97⑭: 空模块的文件级 TAP ok 不得充当基线或变异测试执行', { timeout: 120_000 }, () => {
  const targetText = 'export function required(): number { return 1; }\n';
  const emptyStem = `mutationG97EmptyBaseline.${RUN_ID}`;
  const empty = runMutationFixture(
    `src/fixtures/${emptyStem}.tmp.ts`, `test/fixtures/${emptyStem}.tmp.test.ts`, targetText, '',
    ['--budget', '1', '--seed', '42'],
  );
  assert.equal(empty.status, 2, `stdout:\n${empty.stdout}\nstderr:\n${empty.stderr}`);
  assert.match(empty.stderr, /tests=1，pass=1，executed=0/, '必须识别 Node 空模块伪造的 1/1 汇总');
  assert.doesNotMatch(empty.stdout, /执法力分数：/);

  const mutantStem = `mutationG97EmptyMutant.${RUN_ID}`;
  const conditional = runMutationFixture(
    `src/fixtures/${mutantStem}.tmp.ts`, `test/fixtures/${mutantStem}.tmp.test.ts`, targetText,
    [
      "import { test } from 'node:test';",
      "import assert from 'node:assert/strict';",
      `import { required } from '../../src/fixtures/${mutantStem}.tmp.ts';`,
      'if (required() === 1) test("only baseline registers a test", () => assert.equal(required(), 1));',
      '',
    ].join('\n'),
    ['--budget', '1', '--seed', '42'],
  );
  assert.equal(conditional.status, 2, `stdout:\n${conditional.stdout}\nstderr:\n${conditional.stderr}`);
  assert.match(conditional.stderr, /变异测试未实际执行.*executed=0/);
  assert.doesNotMatch(conditional.stdout, /执法力分数：|\| KILL/);
});

test('D-G97⑮: 退出期 child error 是清理失败，须等待树升级且不得虚报已还原', { timeout: 45_000 }, () => {
  const stem = `mutationG97ShutdownFailure.${RUN_ID}`;
  const targetRel = `src/fixtures/${stem}.tmp.ts`;
  const testRel = `test/fixtures/${stem}.tmp.test.ts`;
  const preloadRel = `test/fixtures/${stem}ShutdownFailure.mjs`;
  const pidRel = `test/fixtures/${stem}Descendant.pid`;
  const preloadAbs = path.join(root, preloadRel);
  const pidAbs = path.join(root, pidRel);
  fs.writeFileSync(preloadAbs, [
    "import fs from 'node:fs';",
    "import childProcess from 'node:child_process';",
    "import { syncBuiltinESMExports } from 'node:module';",
    'const originalSpawn = childProcess.spawn;',
    'let armed = false, mutantChild;',
    'childProcess.spawn = (...args) => {',
    "  const child = process.platform === 'win32' && args[0] === 'taskkill'",
    "    ? originalSpawn(process.execPath, ['-e', \"setTimeout(() => { console.error('injected taskkill failure'); process.exit(1); }, 2500)\"], args[2])",
    '    : originalSpawn(...args);',
    "  if (Array.isArray(args[1]) && args[1].includes('--test')) {",
    '    if (armed) {',
    '      mutantChild = child;',
    '    } else {',
    "      child.once('close', () => { armed = true; });",
    '    }',
    '  }',
    '  return child;',
    '};',
    'syncBuiltinESMExports();',
    'const signal = () => {',
    "  if (process.platform === 'win32') process.emit('SIGTERM', 'SIGTERM');",
    "  else process.kill(process.pid, 'SIGTERM');",
    '};',
    `const poll = setInterval(() => {`,
    // Wait until the descendant really exists. A fixed delay from spawn can
    // inject the error before shutdown on a busy runner.
    `  if (mutantChild && fs.existsSync(${JSON.stringify(pidAbs)})) {`,
    '    clearInterval(poll);',
    '    signal();',
    "    setTimeout(() => mutantChild.emit('error', Object.assign(new Error('injected child kill EPERM'), { code: 'EPERM' })), 150);",
    '  }',
    '}, 20);',
    'setTimeout(() => { clearInterval(poll); signal(); }, 10_000);',
    '',
  ].join('\n'), 'utf8');
  try {
    const descendantCode = [
      "process.on('SIGTERM', () => {});",
      'setInterval(() => {}, 1000);',
    ].join(' ');
    const targetText = 'export function required(): number { return 1; }\n';
    const testText = [
      "import { test } from 'node:test';",
      "import assert from 'node:assert/strict';",
      "import { spawn } from 'node:child_process';",
      "import fs from 'node:fs';",
      `import { required } from '../../src/fixtures/${stem}.tmp.ts';`,
      "test('mutant hangs before shutdown cleanup failure', () => {",
      '  if (required() !== 1) {',
      `    const child = spawn(process.execPath, ['-e', ${JSON.stringify(descendantCode)}], { stdio: 'inherit' });`,
      `    fs.writeFileSync(${JSON.stringify(pidAbs)}, String(child.pid));`,
      '    setInterval(() => {}, 1000);',
      '  }',
      '  assert.equal(required(), 1);',
      '});',
      '',
    ].join('\n');
    const started = Date.now();
    const r = runMutationFixture(
      targetRel, testRel, targetText, testText,
      ['--budget', '1', '--seed', '42'], preloadRel, 30_000, false,
    );
    assert.equal(r.status, 4, `stdout:\n${r.stdout}\nstderr:\n${r.stderr}`);
    assert.ok(Date.now() - started >= 1_800, 'child error 不得绕过 SIGTERM→SIGKILL 升级等待');
    assert.match(r.stderr, /测试子进程错误：injected child kill EPERM/);
    assert.match(r.stderr, /未还原 .*禁止覆盖仍可能存活的靶文件/);
    assert.doesNotMatch(`${r.stdout}\n${r.stderr}`, /已终止测试进程树并还原|RESTORE-OK/);
  } finally {
    if (fs.existsSync(pidAbs)) {
      const pid = Number(fs.readFileSync(pidAbs, 'utf8'));
      if (Number.isInteger(pid) && pid > 0) {
        if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore' });
        else {
          try { process.kill(-pid, 'SIGKILL'); } catch { /* 组已退出 */ }
          try { process.kill(pid, 'SIGKILL'); } catch { /* 已退出 */ }
        }
      }
    }
    for (const abs of [preloadAbs, pidAbs]) if (fs.existsSync(abs)) fs.unlinkSync(abs);
  }
});
