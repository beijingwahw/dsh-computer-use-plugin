// test/dg58.benchConfigSingleSource.test.ts
// D-G58（ΑΩ-R30 漏网件收口）：bench 机器相关缺省单源化 —— run-baseline.mjs /
// battery2.mjs 此前硬编码 base/model/out 缺省（'http://127.0.0.1:3080/api/' /
// 'glm-4.5v'/'zai-coding-cn' / 'D:/dsh3/test-runs/results'），致 DSH_BENCH_* env
// 覆盖对这两件静默失效（宪法开批 export 律落空）+ 与 config.mjs 单源漂移。
// ΑΩ-R30 单源化已应用于 battery.mjs(v1)/drive-hardened/drive-desktop/dsh-drive/
// batch-orchestrator，本两件是漏网 stragglers。本册两面执法：
//   ① config.mjs 单源权威的环境派生行为（spawn 子进程注入 env 实证 —— 模块加载
//     读 env，子进程隔离保每次新鲜求值，不污染本进程 env）；
//   ② 两漏网件单源接线（源级断言，与 epochGamma/epochPi bench CLI 源级执法同律）
//     —— 缺省表达式改读 config，硬编码字面量缺省退役，CLI 覆盖优先保留。
// D: 缺省 = fail-fast tripwire 保留（config.mjs DEFAULT_TEST_RUNS 不动）；无 env
// 时缺省值逐字等价（零回归）。非 anti-cheat：不碰 bench 任务/断言/冻结基线
// （epochPi:735 D: 基线路径不动），只收口机器相关缺省的单源 Quelle。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

const CFG_URL = new URL('../bench/config.mjs', import.meta.url).href;

// 子进程加载 config.mjs（纯 ESM 无 TS 依赖），注入 env 后取 config 快照。
// 先剥尽继承的 DSH_BENCH_*（防父进程 env 泄漏污染缺省臂），再施覆盖。
function loadConfig(override: Record<string, string> = {}): any {
  const baseEnv: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (!k.startsWith('DSH_BENCH_') && typeof v === 'string') baseEnv[k] = v;
  }
  const r = spawnSync(process.execPath, [
    '--input-type=module', '-e',
    `const { config } = await import(${JSON.stringify(CFG_URL)}); process.stdout.write(JSON.stringify(config));`,
  ], { env: { ...baseEnv, ...override }, encoding: 'utf8' });
  assert.equal(r.status, 0, `config.mjs 子进程加载失败: ${r.stderr}`);
  return JSON.parse(r.stdout);
}

test('D-G58①: config.mjs 单源缺省（无 env）—— D: fail-fast tripwire + 端点/模型缺省逐字保留', () => {
  const c = loadConfig();
  assert.equal(c.testRuns, 'D:\\dsh3\\test-runs');
  assert.equal(c.resultsDir, 'D:\\dsh3\\test-runs/results');
  assert.equal(c.playground, 'D:\\dsh3\\test-runs\\playground');
  assert.equal(c.apiBase, 'http://127.0.0.1:3080/api/');
  assert.deepEqual(c.modelSelector, { provider: 'zai-coding-cn', model: 'glm-4.5v' });
});

test('D-G58②: DSH_BENCH_TEST_RUNS 覆盖 ⇒ results/playground 随之派生（换机一行 export 整体迁移）', () => {
  const c = loadConfig({ DSH_BENCH_TEST_RUNS: 'C:\\x\\test-runs' });
  assert.equal(c.testRuns, 'C:\\x\\test-runs');
  assert.equal(c.resultsDir, 'C:\\x\\test-runs/results');
  assert.equal(c.playground, 'C:\\x\\test-runs\\playground');
});

test('D-G58③: DSH_BENCH_RESULTS 显式覆盖优先于 TEST_RUNS 派生（playground 仍从 TEST_RUNS）', () => {
  const c = loadConfig({ DSH_BENCH_TEST_RUNS: 'C:\\x\\test-runs', DSH_BENCH_RESULTS: 'E:\\y\\res' });
  assert.equal(c.resultsDir, 'E:\\y\\res');
  assert.equal(c.playground, 'C:\\x\\test-runs\\playground');
});

test('D-G58④: DSH_BENCH_ENDPOINT/PROVIDER/MODEL 覆盖 ⇒ apiBase/modelSelector 随之（端点尾斜杠剥除）', () => {
  const c = loadConfig({ DSH_BENCH_ENDPOINT: 'http://127.0.0.1:9999/', DSH_BENCH_PROVIDER: 'prov-x', DSH_BENCH_MODEL: 'model-y' });
  assert.equal(c.endpoint, 'http://127.0.0.1:9999');
  assert.equal(c.apiBase, 'http://127.0.0.1:9999/api/');
  assert.deepEqual(c.modelSelector, { provider: 'prov-x', model: 'model-y' });
});

test('D-G58⑤: run-baseline.mjs 单源接线 —— base/out 缺省读 config，硬编码字面量缺省退役，CLI 覆盖优先', () => {
  const src = readFileSync(new URL('../bench/run-baseline.mjs', import.meta.url), 'utf8');
  assert.match(src, /import\s*\{[^}]*\bconfig\b[^}]*\}\s*from\s*'\.\/config\.mjs'/, 'import config 单源');
  assert.ok(src.includes("opt('base') ?? config.apiBase"), '--base 覆盖优先 + config.apiBase 缺省');
  assert.ok(src.includes("opt('out') ?? config.resultsDir"), '--out 覆盖优先 + config.resultsDir 缺省');
  // 旧硬编码缺省表达式退役（精确锚，不误伤用法示例注释）
  assert.ok(!src.includes("opt('base') ?? 'http://127.0.0.1:3080/api/'"), 'base 硬编码缺省退役');
  assert.ok(!src.includes("opt('out') ?? 'D:/dsh3/test-runs/results'"), 'out 硬编码缺省退役');
});

test('D-G58⑥: battery2.mjs 单源接线 —— BASE/MODEL/OUT_DIR 缺省读 config，硬编码字面量缺省退役，CLI 覆盖优先', () => {
  const src = readFileSync(new URL('../bench/battery2.mjs', import.meta.url), 'utf8');
  assert.match(src, /import\s*\{[^}]*\bconfig\b[^}]*\}\s*from\s*'\.\/config\.mjs'/, 'import config 单源');
  assert.ok(src.includes("opt('base', config.apiBase)"), '--base 覆盖优先 + config.apiBase 缺省');
  assert.ok(src.includes("opt('provider', config.modelSelector.provider)"), '--provider 覆盖优先 + config 缺省');
  assert.ok(src.includes("opt('model', config.modelSelector.model)"), '--model 覆盖优先 + config 缺省');
  assert.ok(src.includes("opt('out', config.resultsDir)"), '--out 覆盖优先 + config.resultsDir 缺省');
  // 旧硬编码缺省表达式退役
  assert.ok(!src.includes("opt('base', 'http://127.0.0.1:3080/api/')"), 'BASE 硬编码缺省退役');
  assert.ok(!src.includes("opt('provider', 'zai-coding-cn')"), 'provider 硬编码缺省退役');
  assert.ok(!src.includes("opt('model', 'glm-4.5v')"), 'model 硬编码缺省退役');
  assert.ok(!src.includes("opt('out', 'D:/dsh3/test-runs/results')"), 'OUT_DIR 硬编码缺省退役');
});