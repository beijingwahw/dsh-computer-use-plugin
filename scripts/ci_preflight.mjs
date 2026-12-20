// CI 环境预检
//
// 这个脚本只依赖 Node 内置模块，因此会在 npm ci 之前运行。它把三类容易
// 互相掩盖的失败提前变成明确错误。
//   1. 当前 Node 必须落在 package.json 声明的 engines 范围内
//   2. 锁文件只能指向官方 npm registry，避免镜像的 audit API 差异
//   3. 直接依赖必须与 Node 20 的发布面兼容，尤其是 undici 不能升级到
//      需要 Node 22 zstd API 的 8.x
//
// 用法：node scripts/ci_preflight.mjs
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const readJson = (name) => JSON.parse(readFileSync(join(ROOT, name), 'utf8'));
const pkg = readJson('package.json');
const lock = readJson('package-lock.json');
const errors = [];
const warnings = [];

function parseVersion(value) {
  const match = String(value).trim().match(/^(\d+)(?:\.(\d+))?(?:\.(\d+))?/);
  return match ? [Number(match[1]), Number(match[2] ?? 0), Number(match[3] ?? 0)] : null;
}

function compare(a, b) {
  for (let i = 0; i < 3; i += 1) {
    if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  }
  return 0;
}

function declaredBounds(range) {
  const lower = String(range).match(/>=\s*(\d+(?:\.\d+){0,2})/);
  const upper = String(range).match(/<\s*(\d+(?:\.\d+){0,2})/);
  return {
    lower: lower ? parseVersion(lower[1]) : null,
    upper: upper ? parseVersion(upper[1]) : null,
  };
}

const node = parseVersion(process.versions.node);
const bounds = declaredBounds(pkg.engines?.node ?? '');
if (!bounds.lower || !bounds.upper) {
  errors.push(`package.json engines.node must declare an inclusive lower and exclusive upper bound: ${pkg.engines?.node ?? '(missing)'}`);
} else {
  if (compare(node, bounds.lower) < 0 || compare(node, bounds.upper) >= 0) {
    errors.push(`Node ${process.versions.node} is outside engines.node ${pkg.engines.node}`);
  }
}

const lockPackages = lock.packages ?? {};
const direct = lockPackages['']?.dependencies ?? {};
if (JSON.stringify(lockPackages['']?.engines ?? null) !== JSON.stringify(pkg.engines ?? null)) {
  errors.push('lockfile root engines contract differs from package.json');
}
for (const [name, expected] of Object.entries(pkg.dependencies ?? {})) {
  const entry = lockPackages[`node_modules/${name}`];
  if (!entry?.version) errors.push(`lockfile is missing direct dependency ${name}`);
  if (direct[name] !== expected) errors.push(`lockfile root range drift for ${name}: ${direct[name] ?? '(missing)'} != ${expected}`);
}

for (const [name, expectedMin] of [['sharp', [0, 35, 5]]]) {
  const actual = parseVersion(lockPackages[`node_modules/${name}`]?.version ?? '');
  if (!actual || compare(actual, expectedMin) < 0) {
    errors.push(`${name} must be >= ${expectedMin.join('.')} for the published security baseline`);
  }
}

const undici = parseVersion(lockPackages['node_modules/undici']?.version ?? '');
if (!undici || undici[0] !== 7) {
  errors.push(`undici must remain on the Node 20-compatible 7.x line, found ${lockPackages['node_modules/undici']?.version ?? '(missing)'}`);
} else if (compare(node, [20, 18, 1]) < 0) {
  errors.push(`Node ${process.versions.node} is too old for undici 7.x, which requires Node 20.18.1 or newer`);
}

const resolvedHosts = new Set();
for (const entry of Object.values(lockPackages)) {
  if (typeof entry?.resolved !== 'string') continue;
  try { resolvedHosts.add(new URL(entry.resolved).host); } catch { errors.push(`invalid lockfile URL: ${entry.resolved}`); }
}
const nonOfficial = [...resolvedHosts].filter((host) => host !== 'registry.npmjs.org');
if (nonOfficial.length > 0) errors.push(`lockfile contains non-official registry host(s): ${nonOfficial.join(', ')}`);

const configuredRegistry = process.env.npm_config_registry ?? process.env.NPM_CONFIG_REGISTRY;
if (process.env.CI && configuredRegistry && !/registry\.npmjs\.org\/?$/i.test(configuredRegistry)) {
  errors.push(`CI npm registry must be https://registry.npmjs.org, found ${configuredRegistry}`);
}
if (!configuredRegistry) warnings.push('npm registry is not explicit in this shell; CI sets npm_config_registry explicitly');

const result = {
  node: process.versions.node,
  engines: pkg.engines?.node ?? null,
  sharp: lockPackages['node_modules/sharp']?.version ?? null,
  undici: lockPackages['node_modules/undici']?.version ?? null,
  registryHosts: [...resolvedHosts].sort(),
  warnings,
  errors,
};
console.log(JSON.stringify(result, null, 2));
if (errors.length > 0) {
  console.error(`CI preflight failed with ${errors.length} error(s)`);
  process.exit(1);
}
console.log('CI preflight passed');
