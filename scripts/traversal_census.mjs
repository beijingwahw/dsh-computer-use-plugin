// scripts/traversal_census.mjs
// ΠΑΛΙΓΓΕΝΕΣΙΑ-0（全量遍历律）：百分百代码遍历的机械执法器。
//
// 立法：仓内五大代码域（src / python_service / scripts / bench / test）+ types
// 的每一个工作树中未被忽略的代码文件，必须在遍历注册表（traversal-census.registry.json）
// 里有**恰一行裁决**：clean（遍历无真问题）/ upgraded（本纪元已升维）/
// debt（有真问题，findings 在案）/ generated（机器生成）/ suite-covered
//（测试面 —— 其审判权属测试套件与 genesis 审计系统，机械批量归类，不声称
// 逐件人裁）/ exempt（桩/纯类型声明，附理由）。幽灵行（注册表有、范围无）同红。
// **未来新文件无裁决即红** —— 「每个模块都被看见」从此是机械自持的仓律，
// 不是一次性宣言（模式仿 wiring_census.mjs 的豁免册执法）。
//
// 用法：
//   node scripts/traversal_census.mjs --check            执法（缺/幽灵/重复/非法 ⇒ exit 1）
//   node scripts/traversal_census.mjs --register-tests   为 test/** 批量补 suite-covered 行
//   node scripts/traversal_census.mjs --selftest         纯函数 diffTraversal 的自检
import { readFileSync, writeFileSync, existsSync, statSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');
const REGISTRY_PATH = join(REPO, 'scripts', 'traversal-census.registry.json');

/** 遍历域（代码文件的范围法 —— dist/node_modules/数据工件不在册法内） */
const SCOPE_DIRS = ['src', 'python_service', 'scripts', 'bench', 'test', 'types'];
/** 代码扩展名法 */
const CODE_EXT = /\.(ts|mts|cts|js|mjs|cjs|py|sh)$/;
/** 裁决枚举（册法）：suite-covered 是 test/** 的机械批量类 —— 审判权属套件 */
export const VERDICTS = ['clean', 'upgraded', 'debt', 'generated', 'suite-covered', 'exempt'];

/** 工作树中未被忽略的代码文件清单（含未暂存文件，排除已删除文件） */
export function scopeFiles() {
  const out = [];
  for (const dir of SCOPE_DIRS) {
    const r = spawnSync('git', ['-C', REPO, 'ls-files', '--cached', '--others', '--exclude-standard', '--', dir], { encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`git ls-files failed for ${dir}: ${r.stderr || r.status}`);
    for (const line of r.stdout.split('\n')) {
      const p = line.trim();
      if (p === '' || !CODE_EXT.test(p)) continue;
      const absolute = join(REPO, p);
      if (existsSync(absolute) && statSync(absolute).isFile()) out.push(p);
    }
  }
  out.sort();
  return out;
}

/** 纯函数执法核心：范围 × 注册表 ⇒ 违例清单（selftest 的执法对象） */
export function diffTraversal(scope, entries) {
  const byPath = new Map();
  const violations = [];
  for (const e of entries) {
    if (!e || typeof e.path !== 'string' || e.path === '') {
      violations.push({ kind: 'illegal-row', path: '(空)', detail: '行缺 path' });
      continue;
    }
    if (!VERDICTS.includes(e.verdict)) {
      violations.push({ kind: 'illegal-verdict', path: e.path, detail: `裁决 "${e.verdict}" 不在枚举 ${VERDICTS.join('|')}` });
      continue;
    }
    if (byPath.has(e.path)) {
      violations.push({ kind: 'duplicate', path: e.path, detail: '注册表内重复行' });
      continue;
    }
    byPath.set(e.path, e);
  }
  for (const p of scope) {
    if (!byPath.has(p)) {
      violations.push({ kind: 'missing', path: p, detail: '范围内代码文件无遍历裁决 —— 新文件必须随行登记' });
    }
  }
  for (const [p] of byPath) {
    if (!scope.includes(p)) {
      violations.push({ kind: 'ghost', path: p, detail: '幽灵行：注册表在册但文件不在遍历域（删除/改名须同步删行）' });
    }
  }
  violations.sort((a, b) => (a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0) || (a.path < b.path ? -1 : 1));
  return violations;
}

function loadRegistry() {
  if (!existsSync(REGISTRY_PATH)) {
    return { meta: {}, entries: [] };
  }
  return JSON.parse(readFileSync(REGISTRY_PATH, 'utf8'));
}

function saveRegistry(doc) {
  const sorted = [...doc.entries].sort((a, b) => (a.path < b.path ? -1 : 1));
  sorted.forEach(e => {
    delete e.band; // 带号是铸造期元数据，不属册法
  });
  writeFileSync(REGISTRY_PATH, JSON.stringify({ ...doc, entries: sorted }, null, 2) + '\n');
}

// ─── 主模式 ───
const mode = process.argv[2] ?? '--check';

if (mode === '--selftest') {
  // 纯函数执法核心的自检（genesis selftest 同门：执法器先受审）
  const cases = [];
  const ok = (name, cond) => cases.push([name, cond]);

  const scope = ['src/a.ts', 'src/b.ts', 'test/x.test.ts'];
  ok('全对齐零违例', diffTraversal(scope, [
    { path: 'src/a.ts', verdict: 'clean' },
    { path: 'src/b.ts', verdict: 'debt' },
    { path: 'test/x.test.ts', verdict: 'suite-covered' },
  ]).length === 0);
  ok('缺行即红', diffTraversal(scope, [
    { path: 'src/a.ts', verdict: 'clean' },
    { path: 'test/x.test.ts', verdict: 'suite-covered' },
  ]).some(v => v.kind === 'missing' && v.path === 'src/b.ts'));
  ok('幽灵行即红', diffTraversal(scope, [
    { path: 'src/a.ts', verdict: 'clean' },
    { path: 'src/b.ts', verdict: 'clean' },
    { path: 'test/x.test.ts', verdict: 'suite-covered' },
    { path: 'src/gone.ts', verdict: 'clean' },
  ]).some(v => v.kind === 'ghost' && v.path === 'src/gone.ts'));
  ok('非法裁决即红', diffTraversal(scope, [
    { path: 'src/a.ts', verdict: 'clean' },
    { path: 'src/b.ts', verdict: 'wibbly' },
    { path: 'test/x.test.ts', verdict: 'suite-covered' },
  ]).some(v => v.kind === 'illegal-verdict' && v.path === 'src/b.ts'));
  ok('重复行即红', diffTraversal(scope, [
    { path: 'src/a.ts', verdict: 'clean' },
    { path: 'src/a.ts', verdict: 'debt' },
    { path: 'src/b.ts', verdict: 'clean' },
    { path: 'test/x.test.ts', verdict: 'suite-covered' },
  ]).some(v => v.kind === 'duplicate'));
  ok('确定性（两次同序）', JSON.stringify(diffTraversal(scope, [
    { path: 'src/b.ts', verdict: 'debt' }, { path: 'src/a.ts', verdict: 'clean' },
    { path: 'test/x.test.ts', verdict: 'suite-covered' },
  ])) === JSON.stringify(diffTraversal(scope, [
    { path: 'src/a.ts', verdict: 'clean' }, { path: 'src/b.ts', verdict: 'debt' },
    { path: 'test/x.test.ts', verdict: 'suite-covered' },
  ])));

  const failed = cases.filter(([, c]) => !c);
  for (const [name] of failed) console.error(`✖ selftest: ${name}`);
  console.log(failed.length === 0
    ? `✔ traversal-census selftest: ${cases.length}/${cases.length} 通过`
    : `✖ traversal-census selftest: ${cases.length - failed.length}/${cases.length}，${failed.length} 红`);
  process.exit(failed.length === 0 ? 0 : 1);
}

if (mode === '--register-tests') {
  // test/** 批量归类：suite-covered（审判权属套件与 genesis 审计 —— 册法注记
  // 明示这是机械批量类，不声称逐件人裁）
  const doc = loadRegistry();
  const have = new Set(doc.entries.map(e => e.path));
  const scope = scopeFiles();
  let added = 0;
  for (const p of scope) {
    if (p.startsWith('test/') && !have.has(p)) {
      doc.entries.push({ path: p, verdict: 'suite-covered', epoch: 'ΠΑΛΙΓΓΕΝΕΣΙΑ', note: '测试面：审判权属套件+genesis 审计系统（机械批量类）' });
      added++;
    }
  }
  doc.meta = {
    ...doc.meta,
    note: '全量遍历注册表 —— 每行 = 一个代码文件的遍历裁决（ΠΑΛΙΓΓΕΝΕΣΙΑ-0 立法）。' +
      'test/** 为 suite-covered 机械批量类（审判权属测试套件与 genesis 审计，不声称逐件人裁）；' +
      '生产域（src/python_service/scripts/bench/types）为带级深读逐件裁决。' +
      '执法: node scripts/traversal_census.mjs --check（缺/幽灵/重复/非法 ⇒ exit 1）。',
  };
  saveRegistry(doc);
  console.log(`已为 test/** 补 ${added} 行 suite-covered → ${REGISTRY_PATH}`);
  process.exit(0);
}

// --check（缺省）
const scope = scopeFiles();
const doc = loadRegistry();
const violations = diffTraversal(scope, doc.entries);
const counts = {};
for (const e of doc.entries) counts[e.verdict] = (counts[e.verdict] ?? 0) + 1;
const dirCounts = {};
for (const p of scope) {
  const d = p.split('/')[0];
  dirCounts[d] = (dirCounts[d] ?? 0) + 1;
}
console.log(`遍历域: ${scope.length} 件代码文件（${Object.entries(dirCounts).map(([d, n]) => `${d} ${n}`).join(' · ')}）`);
console.log(`册: ${doc.entries.length} 行（${Object.entries(counts).map(([v, n]) => `${v} ${n}`).join(' · ') || '空'}）`);

if (violations.length > 0) {
  console.error(`\n✖ 遍历执法违例 ${violations.length} 项：`);
  for (const v of violations.slice(0, 30)) console.error(`  [${v.kind}] ${v.path} —— ${v.detail}`);
  if (violations.length > 30) console.error(`  … 其余 ${violations.length - 30} 项`);
  console.error('\n✖ 全量遍历执法失败：exit 1');
  process.exit(1);
}
console.log(`✔ 全量遍历执法通过：${scope.length} 件全数在册，无幽灵、无重复、裁决枚举合法`);
