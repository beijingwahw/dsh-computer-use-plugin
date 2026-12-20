// test/dshInstall.test.ts —— DSH 跨平台安装发现执法册（bench/dsh-install.mjs）。
//
// 纯函数候选枚举（platform/env/homedir 注入）+ mock fs 适配器（路径用 node:path
// join 构造，与模块 join 同平台同分隔符 ⇒ 精确匹配）⇒ 全离线确定性，零真 fs/网络。
// 覆盖：三平台标准位 + env 覆写优先 + 去重 / 有效性判据 / 真实安装 vs 开发克隆解析 /
// profiles 插件加载点 / discover 集成。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join, dirname, basename } from 'node:path';
import { spawnSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import {
  PLUGIN_NAME, APP_NAME,
  installCandidates, dataDirCandidates, isValidInstall,
  resolveInstall, resolveProfiles, discover,
  type FsAdapter,
} from '../bench/dsh-install.mjs';

// ─── mock fs：files（路径→内容）+ dirs（显式目录）；祖先目录隐式补齐 ───
function mockFs(spec: { files?: Record<string, string>; dirs?: string[] }): FsAdapter {
  const files = spec.files ?? {};
  const allDirs = new Set<string>(spec.dirs ?? []);
  const addAncestors = (p: string) => {
    let cur = p;
    for (;;) { const parent = dirname(cur); if (parent === cur) break; allDirs.add(parent); cur = parent; }
  };
  for (const f of Object.keys(files)) addAncestors(f);
  for (const d of spec.dirs ?? []) addAncestors(d);
  const exists = new Set<string>([...Object.keys(files), ...allDirs]);
  return {
    existsSync: (p) => exists.has(p),
    readFileSync: (p) => { if (p in files) return files[p]; throw new Error(`ENOENT ${p}`); },
    readdirSync: (p) => {
      const children = new Set<string>();
      for (const e of exists) if (dirname(e) === p) children.add(basename(e));
      return [...children];
    },
    isDirectory: (p) => allDirs.has(p),
  };
}

const roots = (cands: { root: string }[]) => cands.map((c) => c.root);

// ═══ ① 候选枚举：env 覆写优先 + 三平台标准位 + 去重 ═══
test('dshInstall①: installCandidates env 最高优先 + 三平台标准位 + 去重', () => {
  // env DSH_HOME 居首
  const envHome = installCandidates({ platform: 'win32', env: { DSH_HOME: 'X:\\custom\\dsh', DSH_BENCH_SCAN_DRIVES: '0' }, homedir: 'C:\\Users\\t' });
  assert.equal(envHome[0].root, 'X:\\custom\\dsh');
  assert.equal(envHome[0].source, 'env:DSH_HOME');

  // win32 标准位（per-user / per-machine）
  const win = installCandidates({ platform: 'win32', env: { LOCALAPPDATA: 'C:\\Users\\t\\AppData\\Local', ProgramFiles: 'C:\\Program Files', DSH_BENCH_SCAN_DRIVES: '0' }, homedir: 'C:\\Users\\t' });
  assert.ok(roots(win).includes(join('C:\\Users\\t\\AppData\\Local', 'Programs', APP_NAME)), 'win per-user');
  assert.ok(roots(win).includes(join('C:\\Program Files', APP_NAME)), 'win per-machine');

  // macOS / Linux 标准位（字面绝对路径，平台无关）
  const mac = installCandidates({ platform: 'darwin', env: {}, homedir: '/Users/t' });
  assert.ok(roots(mac).includes(`/Applications/${APP_NAME}.app`), 'mac /Applications');
  const linux = installCandidates({ platform: 'linux', env: {}, homedir: '/home/t' });
  assert.ok(roots(linux).includes(join('/opt', APP_NAME)), 'linux /opt');
  assert.ok(roots(linux).includes('/opt/deepseek-harness'), 'linux /opt alt');

  // 去重：DSH_HOME 与标准位同根 ⇒ 仅一次（win 大小写不敏感）
  const dup = installCandidates({ platform: 'win32', env: { DSH_HOME: 'c:\\users\\t\\appdata\\local\\programs\\deepseek harness', LOCALAPPDATA: 'C:\\Users\\t\\AppData\\Local', DSH_BENCH_SCAN_DRIVES: '0' }, homedir: 'C:\\Users\\t' });
  const lower = roots(dup).map((r) => r.toLowerCase());
  assert.equal(lower.filter((r) => r === 'c:\\users\\t\\appdata\\local\\programs\\deepseek harness').length, 1, '同根去重');

  // DSH_DEV_ROOTS 逗号分隔多根
  const dev = installCandidates({ platform: 'linux', env: { DSH_DEV_ROOTS: '/a/dsh,/b/dsh' }, homedir: '/home/t' });
  assert.ok(roots(dev).includes('/a/dsh') && roots(dev).includes('/b/dsh'), 'DSH_DEV_ROOTS 多根');

  // 盘根扫描开关
  const scanOn = installCandidates({ platform: 'win32', env: { SystemDrive: 'C:' }, homedir: 'C:\\Users\\t' });
  assert.ok(scanOn.some((c) => c.source === 'win-dev-clone'), '缺省开盘根扫描');
  const scanOff = installCandidates({ platform: 'win32', env: { DSH_BENCH_SCAN_DRIVES: '0' }, homedir: 'C:\\Users\\t' });
  assert.ok(!scanOff.some((c) => c.source === 'win-dev-clone'), 'DSH_BENCH_SCAN_DRIVES=0 关扫描');
});

// ═══ ② 数据 dir 候选：env 优先 + ~/.dsh 缺省 ═══
test('dshInstall②: dataDirCandidates env 优先 + homedir/.dsh 缺省', () => {
  const def = dataDirCandidates({ platform: 'linux', env: {}, homedir: '/home/t' });
  assert.equal(def[def.length - 1].root, join('/home/t', '.dsh'));
  const ov = dataDirCandidates({ platform: 'win32', env: { DSH_DATA_DIR: 'Z:\\data' }, homedir: 'C:\\Users\\t' });
  assert.equal(ov[0].root, 'Z:\\data');
  assert.equal(ov[0].source, 'env:DSH_DATA_DIR');
});

// ═══ ③ 有效性判据：exe / version / app.asar 任一在场 ═══
test('dshInstall③: isValidInstall exe/version/app.asar 任一在场即有效', () => {
  const root = join('C:\\', 'dsh');
  assert.equal(isValidInstall(root, 'win32', mockFs({ files: { [join(root, `${APP_NAME}.exe`)]: '' } })), true, 'win exe');
  assert.equal(isValidInstall(root, 'win32', mockFs({ files: { [join(root, 'version')]: '44.7.0' } })), true, 'version');
  assert.equal(isValidInstall(root, 'win32', mockFs({ files: { [join(root, 'resources', 'app.asar')]: '' } })), true, 'app.asar');
  assert.equal(isValidInstall(root, 'win32', mockFs({})), false, '空 ⇒ 无效');
  // macOS / Linux 命名
  assert.equal(isValidInstall(root, 'darwin', mockFs({ files: { [join(root, 'Contents', 'MacOS', APP_NAME)]: '' } })), true, 'mac exe');
  assert.equal(isValidInstall(root, 'linux', mockFs({ files: { [join(root, 'deepseek-harness')]: '' } })), true, 'linux alt exe');
});

// ═══ ④ 解析：真实安装（捆绑 store + resources cli）vs 开发克隆（projects glob + root cli） ═══
test('dshInstall④: resolveInstall 真实安装 vs 开发克隆', () => {
  // 真实安装：version + resources/runtime/cli/bin/dsh.cmd + 捆绑 store 插件
  const root = join('C:\\', 'Programs', APP_NAME);
  const cli = join(root, 'resources', 'runtime', 'cli', 'bin', 'dsh.cmd');
  const bundled = join(root, 'resources', 'app.asar.unpacked', 'dsh', 'node_modules', PLUGIN_NAME);
  const real = resolveInstall(root, 'win32', mockFs({
    files: { [join(root, 'version')]: '44.7.0\n', [cli]: '', [bundled]: '' },
  }));
  assert.equal(real.version, '44.7.0', 'version 读并 trim');
  assert.equal(real.cli, cli, '真实安装 cli 在 resources/runtime/cli/bin');
  assert.deepEqual(real.storePluginDirs, [bundled], '捆绑 store 插件副本');

  // 开发克隆：root/dsh.cmd + bin/store/v11/projects/<hash>/node_modules/<plugin>
  const dev = join('D:\\', 'DeepSeekHarness');
  const devCli = join(dev, 'dsh.cmd');
  const h1 = join(dev, 'bin', 'store', 'v11', 'projects', 'aaa', 'node_modules', PLUGIN_NAME);
  const h2 = join(dev, 'bin', 'store', 'v11', 'projects', 'bbb', 'node_modules', PLUGIN_NAME);
  const clone = resolveInstall(dev, 'win32', mockFs({
    files: { [devCli]: '', [h1]: '', [h2]: '' },
    dirs: [join(dev, 'bin', 'store', 'v11', 'projects')],
  }));
  assert.equal(clone.cli, devCli, '开发克隆 cli 在根');
  assert.equal(clone.storePluginDirs.length, 2, 'projects 多 hash glob');
  assert.ok(clone.storePluginDirs.includes(h1) && clone.storePluginDirs.includes(h2));
});

// ═══ ⑤ profiles 插件加载点解析 ═══
test('dshInstall⑤: resolveProfiles 枚举 + pluginPresent 双态', () => {
  const data = join('C:\\Users\\t', '.dsh');
  const pDesktop = join(data, 'profiles', 'desktop');
  const pWeb = join(data, 'profiles', 'web');
  const pluginDesktop = join(pDesktop, 'node_modules', PLUGIN_NAME);
  const fs = mockFs({ files: { [pluginDesktop]: '' }, dirs: [pDesktop, pWeb] });
  const profiles = resolveProfiles(data, fs);
  assert.equal(profiles.length, 2);
  const desktop = profiles.find((p) => p.name === 'desktop')!;
  const web = profiles.find((p) => p.name === 'web')!;
  assert.equal(desktop.pluginPresent, true, 'desktop 插件在场');
  assert.equal(desktop.pluginDir, pluginDesktop);
  assert.equal(web.pluginPresent, false, 'web 插件缺席');
  // 无 profiles dir ⇒ []
  assert.deepEqual(resolveProfiles(join('C:\\', 'empty'), mockFs({})), []);
});

// ═══ ⑥ discover 集成：有效安装 + 数据 dir + profiles + 插件副本汇总 ═══
test('dshInstall⑥: discover 集成汇总 + 空世界诚实缺席', () => {
  const home = join('C:\\Users\\t');
  const root = join(home, 'AppData', 'Local', 'Programs', APP_NAME);
  const data = join(home, '.dsh');
  const bundled = join(root, 'resources', 'app.asar.unpacked', 'dsh', 'node_modules', PLUGIN_NAME);
  const profilePlugin = join(data, 'profiles', 'desktop', 'node_modules', PLUGIN_NAME);
  const fs = mockFs({
    files: {
      [join(root, `${APP_NAME}.exe`)]: '', [join(root, 'version')]: '44.7.0',
      [join(root, 'resources', 'runtime', 'cli', 'bin', 'dsh.cmd')]: '',
      [bundled]: '', [profilePlugin]: '',
    },
    dirs: [data, join(data, 'profiles', 'desktop')],
  });
  const d = discover({ platform: 'win32', env: { LOCALAPPDATA: join(home, 'AppData', 'Local'), DSH_BENCH_SCAN_DRIVES: '0' }, homedir: home, fs });
  assert.equal(d.installs.length, 1, '发现一个有效安装');
  assert.equal(d.installs[0].root, root);
  assert.equal(d.installs[0].source, 'win-per-user');
  assert.equal(d.dataDir, data);
  assert.equal(d.profiles.length, 1);
  assert.ok(d.pluginCopies.includes(bundled), '汇总捆绑 store 副本');
  assert.ok(d.pluginCopies.includes(profilePlugin), '汇总 profile 副本');

  // 空世界：无安装/无 profile ⇒ 诚实缺席，dataDir 回落缺省
  const empty = discover({ platform: 'linux', env: {}, homedir: '/home/none', fs: mockFs({}) });
  assert.deepEqual(empty.installs, []);
  assert.deepEqual(empty.profiles, []);
  assert.deepEqual(empty.pluginCopies, []);
  assert.equal(empty.dataDir, join('/home/none', '.dsh'));
});

// ─── ⑦ config.mjs opt-in 接线（DSH_BENCH_AUTO_DISCOVER）——发现派生缺省 testRuns ───
// 子进程加载 config.mjs（纯 ESM），剥尽继承的 DSH_BENCH_* 后施覆盖（隔离保新鲜求值）。
// DSH_DATA_DIR 指向真实存在的 tmp ⇒ discover().dataDir 确定 ⇒ 派生值离线可断言。
// 无 env / flag=0 ⇒ D: fail-fast tripwire 逐字保留（D-G58① 同律,零回归）。
const CFG_URL = new URL('../bench/config.mjs', import.meta.url).href;
function loadConfig(override: Record<string, string> = {}): any {
  const baseEnv: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (!k.startsWith('DSH_BENCH_') && k !== 'DSH_DATA_DIR' && typeof v === 'string') baseEnv[k] = v;
  }
  const r = spawnSync(process.execPath, [
    '--input-type=module', '-e',
    `const { config } = await import(${JSON.stringify(CFG_URL)}); process.stdout.write(JSON.stringify(config));`,
  ], { env: { ...baseEnv, ...override }, encoding: 'utf8' });
  assert.equal(r.status, 0, `config.mjs 子进程加载失败: ${r.stderr}`);
  return JSON.parse(r.stdout);
}
const normWin = (p: string) => p.replace(/\//g, '\\');

test('dshInstall⑦: config.mjs AUTO_DISCOVER opt-in 派生 + tripwire 零回归 + 显式 env 优先', () => {
  // 无 flag ⇒ D: tripwire 逐字保留（与 D-G58① 同律）
  const trip = loadConfig();
  assert.equal(trip.testRuns, 'D:\\dsh3\\test-runs');
  assert.equal(trip.playground, 'D:\\dsh3\\test-runs\\playground');
  // flag=0 ⇒ 仍 tripwire（显式关）
  assert.equal(loadConfig({ DSH_BENCH_AUTO_DISCOVER: '0' }).testRuns, 'D:\\dsh3\\test-runs');

  // flag=1 + DSH_DATA_DIR=真实 tmp ⇒ 缺省根 = <dataDir>/test-runs（发现派生,适配安装位）
  const data = mkdtempSync(join(tmpdir(), 'dsh-cfg-'));
  const c = loadConfig({ DSH_BENCH_AUTO_DISCOVER: '1', DSH_DATA_DIR: data });
  assert.equal(c.testRuns, normWin(join(data, 'test-runs')));
  assert.equal(c.playground, normWin(join(data, 'test-runs', 'playground')));
  assert.equal(c.resultsDir, `${normWin(join(data, 'test-runs'))}/results`);

  // 显式 DSH_BENCH_TEST_RUNS 仍最高优先（压过发现派生）
  const exp = loadConfig({ DSH_BENCH_AUTO_DISCOVER: '1', DSH_DATA_DIR: data, DSH_BENCH_TEST_RUNS: 'C:\\x\\test-runs' });
  assert.equal(exp.testRuns, 'C:\\x\\test-runs');
  assert.equal(exp.playground, 'C:\\x\\test-runs\\playground');
});