// bench/dsh-install.mjs — DSH 安装位置跨平台自动发现（适配所有安装位置）。
//
// 动机：bench 部署/驱动工具（sync-and-restart.sh / config.mjs）此前缺省写死单一
//   开发机路径（/d/DeepSeekHarness、D:\dsh3\test-runs）—— 换机/换盘/换安装位即失效。
//   本模块跨 Windows/macOS/Linux 枚举 DSH 标准安装位 + 数据 dir(.dsh) + profiles +
//   插件加载点，env 仍可覆写（最高优先）。纯函数候选枚举（platform/env/homedir 注入）
//   与 fs 探测分离 ⇒ 可离线单测；fs 适配器可注入（缺省 node:fs）。
//
// 真实安装结构（勘验 v44.7.0 per-user 安装）：
//   宿主根   = %LOCALAPPDATA%/Programs/DeepSeek Harness（含 exe + resources/ + version）
//   CLI      = <root>/resources/runtime/cli/bin/dsh.cmd（开发克隆则在 <root>/dsh.cmd）
//   捆绑 store = <root>/resources/app.asar.unpacked/dsh/node_modules/<plugin>
//   开发 store = <root>/bin/store/v11/projects/<hash>/node_modules/<plugin>
//   数据 dir = ~/.dsh（profiles/<name>/node_modules/<plugin> 是运行时加载点）
//
// CLI：node bench/dsh-install.mjs [--json | --sh]
//   --json  结构化发现结果（机器消费）
//   --sh    shell 可 eval 的缺省变量（sync-and-restart.sh 消费；空值=未发现）
//   缺省    人类可读摘要
import * as nodeFs from 'node:fs';
import { homedir as osHomedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export const PLUGIN_NAME = 'dsh-computer-use-plugin';
export const APP_NAME = 'DeepSeek Harness';

const defaultFs = {
  existsSync: (p) => nodeFs.existsSync(p),
  readFileSync: (p, enc) => nodeFs.readFileSync(p, enc),
  readdirSync: (p) => nodeFs.readdirSync(p),
  isDirectory: (p) => { try { return nodeFs.statSync(p).isDirectory(); } catch { return false; } },
};

const uniq = (arr) => [...new Set(arr)];
const isWin = (platform) => platform === 'win32';
const isMac = (platform) => platform === 'darwin';

/**
 * 候选宿主安装根（纯函数，零 fs）—— env 覆写最高优先，其后平台标准位。
 * 返回 [{ root, source }]（去重，保序：env → 标准 → 开发克隆扫描）。
 */
export function installCandidates({ platform = process.platform, env = process.env, homedir = osHomedir() } = {}) {
  const out = [];
  const push = (root, source) => { if (root && root.trim()) out.push({ root: root.trim(), source }); };

  // env 覆写（最高优先）：DSH_HOME / DSH_BENCH_DSH_ROOT 单根；DSH_DEV_ROOTS 逗号分隔多根
  push(env.DSH_HOME, 'env:DSH_HOME');
  push(env.DSH_BENCH_DSH_ROOT, 'env:DSH_BENCH_DSH_ROOT');
  for (const r of (env.DSH_DEV_ROOTS ?? '').split(',')) push(r, 'env:DSH_DEV_ROOTS');

  if (isWin(platform)) {
    const local = env.LOCALAPPDATA ?? join(homedir, 'AppData', 'Local');
    const pf = env.ProgramFiles ?? 'C:\\Program Files';
    const pf86 = env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)';
    push(join(local, 'Programs', APP_NAME), 'win-per-user');
    push(join(pf, APP_NAME), 'win-per-machine');
    push(join(pf86, APP_NAME), 'win-per-machine-x86');
    // 开发克隆扫描：各盘根下的 DeepSeekHarness / DeepSeek Harness（有界 existsSync，
    // 由发现器 isValidInstall 二次校验）。DSH_BENCH_SCAN_DRIVES=0 可关。
    if (env.DSH_BENCH_SCAN_DRIVES !== '0') {
      const drives = uniq([env.SystemDrive ?? 'C:', ...'CDEFGHIJKLMNOPQRSTUVWXYZ'.split('').map((d) => `${d}:`)]);
      for (const d of drives) {
        push(join(`${d}\\`, 'DeepSeekHarness'), 'win-dev-clone');
        push(join(`${d}\\`, APP_NAME), 'win-dev-clone');
      }
    }
  } else if (isMac(platform)) {
    push(`/Applications/${APP_NAME}.app`, 'mac-system');
    push(join(homedir, 'Applications', `${APP_NAME}.app`), 'mac-user');
    push(`/Applications/DeepSeekHarness.app`, 'mac-system-alt');
  } else {
    push(join('/opt', APP_NAME), 'linux-opt');
    push('/opt/deepseek-harness', 'linux-opt-alt');
    push('/opt/DeepSeekHarness', 'linux-opt-alt2');
    push(join(homedir, '.local', 'share', APP_NAME), 'linux-user');
    push(join(homedir, '.local', 'share', 'deepseek-harness'), 'linux-user-alt');
    push('/usr/share/deepseek-harness', 'linux-system');
    push('/usr/lib/deepseek-harness', 'linux-system-alt');
    push(join(homedir, 'Applications', APP_NAME), 'linux-appimage-dir');
  }

  const seen = new Set();
  return out.filter(({ root }) => {
    const key = isWin(platform) ? root.toLowerCase() : root;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** 候选数据 dir（.dsh）—— env 覆写优先，缺省 ~/.dsh（与 src/physicalBackend 同律）。 */
export function dataDirCandidates({ platform = process.platform, env = process.env, homedir = osHomedir() } = {}) {
  const out = [];
  const push = (root, source) => { if (root && root.trim()) out.push({ root: root.trim(), source }); };
  push(env.DSH_DATA_DIR, 'env:DSH_DATA_DIR');
  push(env.DSH_BENCH_DSH_DATA, 'env:DSH_BENCH_DSH_DATA');
  push(join(homedir, '.dsh'), 'home-dot-dsh');
  const seen = new Set();
  return out.filter(({ root }) => { if (seen.has(root)) return false; seen.add(root); return true; });
}

/** 宿主安装有效性（零行为副作用）：exe / version / resources/app.asar 任一在场。 */
export function isValidInstall(root, platform = process.platform, fs = defaultFs) {
  const exe = isWin(platform) ? join(root, `${APP_NAME}.exe`)
    : isMac(platform) ? join(root, 'Contents', 'MacOS', APP_NAME)
    : join(root, APP_NAME);
  const exeAlt = isWin(platform) ? null : join(root, 'deepseek-harness');
  const checks = [exe, join(root, 'version'), join(root, 'resources', 'app.asar'), join(root, 'Contents', 'Resources', 'app.asar')];
  if (exeAlt) checks.push(exeAlt);
  return checks.some((p) => fs.existsSync(p));
}

/** 解析单个有效安装：exe / version / cli / 捆绑+开发 store 插件副本。 */
export function resolveInstall(root, platform = process.platform, fs = defaultFs) {
  const mac = isMac(platform);
  const resBase = mac ? join(root, 'Contents', 'Resources') : join(root, 'resources');
  const exe = isWin(platform) ? join(root, `${APP_NAME}.exe`)
    : mac ? join(root, 'Contents', 'MacOS', APP_NAME)
    : (fs.existsSync(join(root, APP_NAME)) ? join(root, APP_NAME) : join(root, 'deepseek-harness'));

  let version = null;
  for (const vp of [join(root, 'version'), join(resBase, 'version')]) {
    if (fs.existsSync(vp)) { try { version = String(fs.readFileSync(vp, 'utf8')).trim(); break; } catch { /* ignore */ } }
  }

  const cliCandidates = isWin(platform)
    ? [join(resBase, 'runtime', 'cli', 'bin', 'dsh.cmd'), join(root, 'dsh.cmd')]
    : [join(resBase, 'runtime', 'cli', 'bin', 'dsh'), join(root, 'dsh')];
  const cli = cliCandidates.find((p) => fs.existsSync(p)) ?? null;

  const storePluginDirs = [];
  // 真实安装捆绑 store
  const bundled = join(resBase, 'app.asar.unpacked', 'dsh', 'node_modules', PLUGIN_NAME);
  if (fs.existsSync(bundled)) storePluginDirs.push(bundled);
  // 开发克隆 store：bin/store/v11/projects/<hash>/node_modules/<plugin>
  const projects = join(root, 'bin', 'store', 'v11', 'projects');
  if (fs.isDirectory(projects)) {
    let hashes = [];
    try { hashes = fs.readdirSync(projects); } catch { hashes = []; }
    for (const h of hashes) {
      const p = join(projects, h, 'node_modules', PLUGIN_NAME);
      if (fs.existsSync(p)) storePluginDirs.push(p);
    }
  }
  return { root, exe, version, cli, storePluginDirs };
}

/** 解析数据 dir 下所有 profile 的插件加载点（运行时真正 require 的副本）。 */
export function resolveProfiles(dataDir, fs = defaultFs) {
  const profilesRoot = join(dataDir, 'profiles');
  if (!fs.isDirectory(profilesRoot)) return [];
  let names = [];
  try { names = fs.readdirSync(profilesRoot); } catch { names = []; }
  const out = [];
  for (const name of names) {
    const dir = join(profilesRoot, name);
    if (!fs.isDirectory(dir)) continue;
    const pluginDir = join(dir, 'node_modules', PLUGIN_NAME);
    out.push({ name, dir, pluginDir, pluginPresent: fs.existsSync(pluginDir) });
  }
  return out;
}

/**
 * 完整发现：候选 → 有效性过滤 → 解析；数据 dir + profiles + 全部插件副本汇总。
 * 返回 { platform, dataDir, dataDirSource, installs[], profiles[], pluginCopies[] }。
 */
export function discover({ platform = process.platform, env = process.env, homedir = osHomedir(), fs = defaultFs } = {}) {
  const installs = installCandidates({ platform, env, homedir })
    .filter(({ root }) => fs.isDirectory(root) && isValidInstall(root, platform, fs))
    .map(({ root, source }) => ({ ...resolveInstall(root, platform, fs), source }));

  const dataCand = dataDirCandidates({ platform, env, homedir }).find(({ root }) => fs.isDirectory(root)) ?? null;
  const dataDir = dataCand?.root ?? join(homedir, '.dsh');
  const profiles = resolveProfiles(dataDir, fs);

  const pluginCopies = uniq([
    ...installs.flatMap((i) => i.storePluginDirs),
    ...profiles.filter((p) => p.pluginPresent).map((p) => p.pluginDir),
  ]);

  return { platform, dataDir, dataDirSource: dataCand?.source ?? 'home-dot-dsh (default)', installs, profiles, pluginCopies };
}

// ─── CLI ───
function shEscape(s) { return `'${String(s).replace(/'/g, `'\\''`)}'`; }

function printSh(d) {
  const first = d.installs[0] ?? null;
  const store = first?.storePluginDirs[0] ?? '';
  const profile = d.profiles.find((p) => p.pluginPresent)?.pluginDir ?? d.profiles[0]?.pluginDir ?? '';
  const lines = [
    `DSH_DISCOVERED_ROOT=${shEscape(first?.root ?? '')}`,
    `DSH_DISCOVERED_CLI=${shEscape(first?.cli ?? '')}`,
    `DSH_DISCOVERED_VERSION=${shEscape(first?.version ?? '')}`,
    `DSH_DISCOVERED_STORE=${shEscape(store)}`,
    `DSH_DISCOVERED_PROFILE=${shEscape(profile)}`,
    `DSH_DISCOVERED_DATA=${shEscape(d.dataDir)}`,
    `DSH_DISCOVERED_COUNT=${d.installs.length}`,
  ];
  process.stdout.write(lines.join('\n') + '\n');
}

function printHuman(d) {
  process.stdout.write(`DSH 安装发现（platform=${d.platform}）\n`);
  process.stdout.write(`数据 dir: ${d.dataDir}（${d.dataDirSource}）\n`);
  if (d.installs.length === 0) process.stdout.write('未发现有效宿主安装（设 DSH_HOME 指向安装根，或 DSH_DEV_ROOTS 列开发克隆）\n');
  for (const i of d.installs) {
    process.stdout.write(`\n● ${i.root}（${i.source}）\n`);
    process.stdout.write(`  version: ${i.version ?? '?'}  cli: ${i.cli ?? '未发现'}\n`);
    for (const s of i.storePluginDirs) process.stdout.write(`  store 插件副本: ${s}\n`);
  }
  process.stdout.write('\nprofiles:\n');
  for (const p of d.profiles) process.stdout.write(`  ${p.name}: ${p.pluginDir}${p.pluginPresent ? '（插件在场）' : '（插件缺席）'}\n`);
  process.stdout.write(`\n插件副本合计: ${d.pluginCopies.length}\n`);
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const d = discover();
  if (process.argv.includes('--json')) process.stdout.write(JSON.stringify(d, null, 2) + '\n');
  else if (process.argv.includes('--sh')) printSh(d);
  else printHuman(d);
}