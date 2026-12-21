#!/usr/bin/env node
// scripts/mutation_lint.mjs
// ΝΩ-40 零依赖 AST 变异器 MVP —— 变异分数量化测试执法力。
// 背景：87 处 grep 源码取证断言对等价重构过度杀伤、对行为变异盲区；8 处永真断言
// 零执法力。本工具在目标 .ts 上生成行为变异体，逐个写回磁盘并跑指定测试：
//   编译诊断通过后，exit 0 = 存活（测试对该变异失明 —— 执法力盲区清单）；
//   非 0 / 超时 = 击杀。编译无效变异标 INVALID 并退出有效分母，不得虚增击杀。
// 分数 = 击杀 / 有效变异体总数。纯函数 + 好测试应高分；只断言导出存在的弱测试应低分。
//
// 五算子（typescript 编译 API 定位，字符串切片写回 —— 不经 printer 保字节序）：
//   (a) 条件翻转 neg-flip/neg-del/cond-flip：if/while/do/for/三元条件加 `!(...)`；
//       前缀 `!` 删除；`<`↔`>=`、`>`↔`<=` 关系翻转
//   (b) 边界置换 boundary：`<`↔`<=`、`>`↔`>=`、`<=`→`<`、`>=`→`>`
//   (c) 常量替换 const：整数字面量 ±1（各一 mutant）；true/false 取反
//   (d) 语句删除 stmt：`return <expr>` → `return undefined;`；表达式语句 → `;`
//   (e) 相等替换 eq：`===`↔`!==`
//
// ΠΑΝ-87（C2-6/M-1）：等价变异治理 —— 算子登记册 + 豁免面（显式理由）：
//   · 变异算子登记册 MUTATION_OPERATORS（op → 语义描述），报告面列示 —— 算子
//     面即立法面，新增算子必须登记；
//   · 等价变异豁免面 EQUIV_EXEMPT_CLASSES：对几乎所有测试等价的变异**不计入
//     分母**（此前只滤顶层 const 查表，函数体内/对象字面量查表、时序常量、日志
//     语句删除全部稀释分数），每类带显式理由，报告列示豁免清单（豁免是可见的
//     治理决定，不是静默吞报）：
//       const-data    —— const 数组/对象字面量查表数据（任意作用域；数据非逻辑）
//       timing-const  —— setTimeout/setInterval 时序实参（1000ms→1001 对行为
//                        断言几乎处处等价；断言时序的测试自会击杀非豁免位）
//       log-stmt      —— console.* 表达式语句删除（不捕获日志的测试等价）
//   · 自检默认化：--selfcheck-weak 全程只读写**一次性沙箱探针**
//     （src/fixtures/.mutation_lint_probe.<run-id>.tmp.ts + 弱测试临时文件，跑完即删、sha 校验），
//     绝不改真实源码 ⇒ 不再需要 MUTATION_LINT_SELFCHECK=1 独占环境变量。
//
// 运行机制：读原文件字节（Buffer 留存）→ utf8 解码 → 字符串切片生成变异源 → 靶文件编译诊断
//   → 原子替换 → 子进程 `node --test --test-reporter=tap --import ./test/register.mjs <tests>`
//   （cwd=项目根，timeout 120s；支持时启用原生 TS strip-types）→ finally 字节级还原
//   （写回原 Buffer）+ sha256 前后核验 + Buffer.compare 逐字节核验。
// 安全护栏：目标白名单（必须在 <root>/src/ 下且 .ts）；测试文件必须在 <root>/test/ 下；
//   同目录临时文件原子替换、共享冲突短重试、恢复失败保留原始字节备份；
//   SIGINT/SIGTERM/uncaughtException 先还原再退出；基线编译/测试不过即中止；嵌套测试环境
//   的 NODE_TEST_CONTEXT 必须清除，且 TAP 至少通过一个测试，空跑不得生成分数。
//
// CLI：
//   node scripts/mutation_lint.mjs --target src/dialects/hashing.ts \
//     --tests test/a.test.ts,test/b.test.ts --budget 30 --seed 42 [--dry-run]
//   --tests 逗号分隔多个测试文件；--budget 预算内确定性抽样（mulberry32(seed) 洗牌）；
//   --dry-run 只列将执行的变异体，不写盘不跑测试；
//   --baseline <json> 校验 scope/分数不降棘轮；--update-baseline 显式重捕基线；
//   --min-score <0..100> 绝对最低分（初始基线默认 100）；
//   --selfcheck-weak 自检（默认安全）：临时生成**沙箱探针目标**（src/fixtures/.mutation_lint_probe.<run-id>.tmp.ts，
//     跑完即删）+ 只断言「模块导出存在」的假弱测试，用它当唯一测试跑分 ——
//     弱测试应得低分；探针即靶 ⇒ 无需独占环境变量，可与并行测试同跑。
// 治理面：package.json 的 mutation:ratchet 已接入 verify，固定 scope/seed/预算真实跑分；
//   按模块定期 `--target <模块> --tests <该模块测试> --budget 30` 人工审读分数趋势。
// 零新增依赖：node 内建 + 既有 devDependency typescript。
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC_DIR = path.join(ROOT, 'src');
const TEST_DIR = path.join(ROOT, 'test');
const TEST_TIMEOUT_MS = 120_000;
const RUN_ID = `${process.pid}-${randomUUID()}`;
const WEAK_TEST_REL = `test/fixtures/mutation_lint_weak.${RUN_ID}.tmp.test.ts`;
const NODE_STRIP_TYPES_ARGS = process.allowedNodeEnvironmentFlags.has('--experimental-strip-types')
  ? ['--experimental-strip-types']
  : [];
// ΠΑΝ-87：自检沙箱探针（一次性目标——只断言导出的弱测试对它几乎全盲 ⇒ 低分；
// 跑完即删 + sha 校验；绝不触碰真实源码 ⇒ 自检无需独占环境变量）
const PROBE_REL = `src/fixtures/.mutation_lint_probe.${RUN_ID}.tmp.ts`;

// ── ΠΑΝ-87 变异算子登记册（算子面即立法面——新增算子必须在此登记并在报告列示） ──
export const MUTATION_OPERATORS = [
  { op: 'neg-flip', desc: '条件整体加 !(...)（if/while/do/for/三元）' },
  { op: 'neg-del', desc: '前缀 ! 删除（operand 加括号保优先级）' },
  { op: 'cond-flip', desc: '关系条件翻转：<↔>=、>↔<=' },
  { op: 'boundary', desc: '边界置换：<↔<=、>↔>=' },
  { op: 'const', desc: '常量替换：整数字面量 ±1；true/false 取反' },
  { op: 'stmt-ret', desc: '语句删除：return <expr> → return undefined;' },
  { op: 'stmt-del', desc: '语句删除：表达式语句 → ;' },
  { op: 'eq', desc: '相等替换：===↔!==' },
];

// ── ΠΑΝ-87 等价变异豁免面（显式理由——不计分母，报告列示；豁免是治理决定） ──
export const EQUIV_EXEMPT_CLASSES = [
  { cls: 'const-data', reason: 'const 数组/对象字面量查表数据（任意作用域）——数据非逻辑，变异对几乎所有测试等价，计入只会稀释分数' },
  { cls: 'timing-const', reason: 'setTimeout/setInterval 时序实参 ±1 —— 行为断言几乎处处不区分 1000/1001；真实时序断言自会击杀非豁免位' },
  { cls: 'log-stmt', reason: 'console.* 表达式语句删除 —— 不捕获日志输出的测试对该删除等价' },
];

// ── CLI ──
function usage(msg) {
  if (msg) console.error(`[mutation_lint] 参数错误：${msg}`);
  console.error(
    '用法：node scripts/mutation_lint.mjs --target src/xxx.ts --tests test/a.test.ts[,test/b.test.ts] ' +
    '[--budget 30] [--seed 42] [--dry-run] [--baseline <json> [--update-baseline] [--min-score 100]]\n' +
    '      node scripts/mutation_lint.mjs --selfcheck-weak [--budget 12]（沙箱探针自检——默认安全，无需独占环境变量）',
  );
  process.exit(3);
}
function parseArgs(argv) {
  const out = {
    budget: 30, seed: 42, dryRun: false, selfcheckWeak: false, target: '', tests: '',
    baseline: '', updateBaseline: false, minScore: null,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => (i + 1 < argv.length ? argv[++i] : usage(`${a} 缺值`));
    if (a === '--target') out.target = next();
    else if (a === '--tests') out.tests = next();
    else if (a === '--budget') out.budget = Number.parseInt(next(), 10);
    else if (a === '--seed') out.seed = Number.parseInt(next(), 10);
    else if (a === '--dry-run') out.dryRun = true;
    else if (a === '--selfcheck-weak') out.selfcheckWeak = true;
    else if (a === '--baseline') out.baseline = next();
    else if (a === '--update-baseline') out.updateBaseline = true;
    else if (a === '--min-score') out.minScore = Number(next());
    else usage(`未知参数 ${a}`);
  }
  if (!out.target && !out.selfcheckWeak) usage('--target 必填（或用 --selfcheck-weak）');
  if (out.selfcheckWeak && out.target) usage('--selfcheck-weak 自带沙箱目标，不接受 --target');
  if (!out.tests && !out.selfcheckWeak) usage('--tests 必填（或用 --selfcheck-weak）');
  if (!Number.isInteger(out.budget) || out.budget < 1) usage('--budget 须为正整数');
  if (!Number.isInteger(out.seed)) usage('--seed 须为整数');
  if (out.minScore !== null && (!Number.isFinite(out.minScore) || out.minScore < 0 || out.minScore > 100)) {
    usage('--min-score 须为 0..100');
  }
  if ((out.baseline || out.updateBaseline || out.minScore !== null) && out.selfcheckWeak) {
    usage('棘轮只接受真实 --target，不接受 --selfcheck-weak');
  }
  if (out.updateBaseline && !out.baseline) usage('--update-baseline 必须同时给出 --baseline');
  if (out.minScore !== null && !out.baseline) usage('--min-score 必须同时给出 --baseline');
  if (out.updateBaseline && out.dryRun) usage('--update-baseline 不接受 --dry-run');
  return out;
}

// ── 确定性 PRNG（零依赖 mulberry32；与 src/dialects/random.ts 同族算法，本地重写避免 src 依赖）──
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ── 白名单 ──
function underRoot(dir, p) {
  const rel = path.relative(dir, p);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}
function guardPaths(args) {
  const targetAbs = path.resolve(ROOT, args.target);
  if (!underRoot(SRC_DIR, targetAbs) || !/\.ts$/.test(targetAbs) || /\.d\.ts$/.test(targetAbs)) {
    usage(`目标白名单拒绝：${args.target}（只允许 src/ 下的 .ts 源文件）`);
  }
  const tests = args.tests
    ? args.tests.split(',').map((s) => s.trim()).filter(Boolean).map((p) => path.resolve(ROOT, p))
    : [];
  for (const t of tests) {
    if (!underRoot(TEST_DIR, t) || !fs.existsSync(t)) {
      usage(`测试文件不在 test/ 白名单或不存在：${t}`);
    }
  }
  if (!fs.existsSync(targetAbs)) usage(`目标文件不存在：${targetAbs}`);
  return { targetAbs, tests };
}
function guardBaselinePath(rel) {
  const abs = path.resolve(ROOT, rel);
  if (!underRoot(ROOT, abs) || !rel.endsWith('.json')) {
    usage(`棘轮基线拒绝：${rel}（只允许项目根下的 .json 文件）`);
  }
  return abs;
}

// ── 变异体生成（单遍 AST 行走；parent 链做静态过滤）──
/** ΠΑΝ-87 const-data 豁免定位：字面量位于 **const** 变量声明的数组/对象字面量
 *  初始化子树内（任意作用域——顶层与函数体/闭包内同律：查表数据非逻辑）。 */
function inConstDataInitializer(node) {
  let inContainer = false;
  for (let n = node.parent; n; n = n.parent) {
    if (ts.isArrayLiteralExpression(n) || ts.isObjectLiteralExpression(n)) inContainer = true;
    if (ts.isVariableDeclaration(n)) {
      const list = n.parent;
      return inContainer && ts.isVariableDeclarationList(list) && (list.flags & ts.NodeFlags.Const) !== 0;
    }
  }
  return false;
}
/** ΠΑΝ-87 timing-const 豁免定位：setTimeout/setInterval 的数字实参（时序常量）。 */
function isTimingConstant(node) {
  if (!ts.isNumericLiteral(node)) return false;
  const p = node.parent;
  return ts.isCallExpression(p) && ts.isIdentifier(p.expression) && /^(setTimeout|setInterval)$/.test(p.expression.text);
}
/** ΠΑΝ-87 log-stmt 豁免定位：console.* 表达式语句（日志删除）。 */
function isConsoleStatement(node) {
  if (!ts.isExpressionStatement(node)) return false;
  const e = node.expression;
  return ts.isCallExpression(e) && ts.isPropertyAccessExpression(e.expression) &&
    ts.isIdentifier(e.expression.expression) && e.expression.expression.text === 'console';
}
function inTypePosition(node) {
  for (let n = node.parent; n; n = n.parent) if (ts.isTypeNode(n)) return true;
  return false;
}
function conditionOf(node) {
  if (
    ts.isIfStatement(node) || ts.isWhileStatement(node) || ts.isDoStatement(node) ||
    ts.isConditionalExpression(node)
  ) {
    return node.expression;
  }
  if (ts.isForStatement(node)) return node.condition; // may be undefined
  return undefined;
}
function collectMutants(sf, text) {
  const mutants = [];
  const push = (m) => {
    if (m.replacement !== text.slice(m.start, m.end)) mutants.push(m);
  };
  const pos = (n) => sf.getLineAndCharacterOfPosition(n.getStart(sf));
  const at = (n) => {
    const { line, character } = pos(n);
    return `L${line + 1}:C${character + 1}`;
  };
  const snippetOf = (s, e) => {
    const raw = text.slice(s, e).replace(/\s+/g, ' ').trim();
    return raw.length > 48 ? `${raw.slice(0, 45)}...` : raw;
  };
  const visit = (node) => {
    // (a-1) 条件翻转：条件整体加 !
    const cond = conditionOf(node);
    if (cond && cond.kind !== ts.SyntaxKind.PrefixUnaryExpression) {
      const s = cond.getStart(sf);
      const e = cond.end;
      push({
        op: 'neg-flip', start: s, end: e, replacement: `!(${text.slice(s, e)})`,
        line: at(cond), snippet: snippetOf(s, e),
      });
    }
    if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.ExclamationToken) {
      // (a-2) 前缀 ! 删除（operand 加括号保优先级）
      const s = node.getStart(sf);
      const e = node.end;
      push({
        op: 'neg-del', start: s, end: e, replacement: `(${node.operand.getText(sf)})`,
        line: at(node), snippet: snippetOf(s, e),
      });
    }
    if (ts.isBinaryExpression(node)) {
      const op = node.operatorToken;
      const s = op.getStart(sf);
      const e = op.end;
      const kind = op.kind;
      const add = (op2, name) =>
        push({ op: name, start: s, end: e, replacement: op2, line: at(node), snippet: snippetOf(node.getStart(sf), node.end) });
      if (kind === ts.SyntaxKind.EqualsEqualsEqualsToken) add('!==', 'eq');
      else if (kind === ts.SyntaxKind.ExclamationEqualsEqualsToken) add('===', 'eq');
      else if (kind === ts.SyntaxKind.LessThanToken) {
        add('>=', 'cond-flip');
        add('<=', 'boundary');
      } else if (kind === ts.SyntaxKind.GreaterThanToken) {
        add('<=', 'cond-flip');
        add('>=', 'boundary');
      } else if (kind === ts.SyntaxKind.LessThanEqualsToken) add('<', 'boundary');
      else if (kind === ts.SyntaxKind.GreaterThanEqualsToken) add('>', 'boundary');
    }
    if (ts.isNumericLiteral(node) && /^\d+$/.test(node.text) && !inTypePosition(node)) {
      // ΠΑΝ-87：等价变异豁免面（显式理由——const 查表数据 / 时序常量，不计分母）
      const v = Number.parseInt(node.text, 10);
      const s = node.getStart(sf);
      const e = node.end;
      const exemptCls = inConstDataInitializer(node) ? 'const-data'
        : isTimingConstant(node) ? 'timing-const' : undefined;
      for (const nv of [v - 1, v + 1]) {
        push({ op: 'const', start: s, end: e, replacement: String(nv), line: at(node), snippet: snippetOf(s, e), exemptCls });
      }
    }
    if (
      (node.kind === ts.SyntaxKind.TrueKeyword || node.kind === ts.SyntaxKind.FalseKeyword) &&
      !inTypePosition(node)
    ) {
      const s = node.getStart(sf);
      const e = node.end;
      push({
        op: 'const', start: s, end: e, replacement: node.kind === ts.SyntaxKind.TrueKeyword ? 'false' : 'true',
        line: at(node), snippet: snippetOf(s, e),
        // ΠΑΝ-87：布尔查表位与数字位同律
        exemptCls: inConstDataInitializer(node) ? 'const-data' : undefined,
      });
    }
    if (ts.isReturnStatement(node) && node.expression) {
      const s = node.getStart(sf);
      const e = node.end;
      push({ op: 'stmt-ret', start: s, end: e, replacement: 'return undefined;', line: at(node), snippet: snippetOf(s, e) });
    }
    if (ts.isExpressionStatement(node) && !ts.isStringLiteral(node.expression)) {
      const s = node.getStart(sf);
      const e = node.end;
      push({
        op: 'stmt-del', start: s, end: e, replacement: ';', line: at(node), snippet: snippetOf(s, e),
        // ΠΑΝ-87：console.* 语句删除 = log-stmt 等价变异（显式理由，不计分母）
        exemptCls: isConsoleStatement(node) ? 'log-stmt' : undefined,
      });
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return mutants;
}

// ── 靶文件编译诊断（只报靶文件；依赖噪声不得伪装成无效变异）──
function loadCompilerOptions() {
  const config = ts.readConfigFile(path.join(ROOT, 'tsconfig.json'), ts.sys.readFile);
  if (config.error) throw new Error(ts.flattenDiagnosticMessageText(config.error.messageText, '\n'));
  return ts.parseJsonConfigFileContent(config.config, ts.sys, ROOT).options;
}
const COMPILER_OPTIONS = loadCompilerOptions();
function targetCompileDiagnostics(targetAbs, sourceText) {
  const options = { ...COMPILER_OPTIONS, noEmit: true };
  const host = ts.createCompilerHost(options, true);
  const originalGetSourceFile = host.getSourceFile.bind(host);
  const originalReadFile = host.readFile.bind(host);
  host.getSourceFile = (fileName, languageVersion, onError, shouldCreateNewSourceFile) => {
    if (path.resolve(fileName) === targetAbs) {
      return ts.createSourceFile(fileName, sourceText, languageVersion, true);
    }
    return originalGetSourceFile(fileName, languageVersion, onError, shouldCreateNewSourceFile);
  };
  host.readFile = (fileName) => path.resolve(fileName) === targetAbs
    ? sourceText
    : originalReadFile(fileName);
  const program = ts.createProgram({ rootNames: [targetAbs], options, host });
  return ts.getPreEmitDiagnostics(program)
    .filter((d) => d.file && path.resolve(d.file.fileName) === targetAbs)
    .map((d) => {
      const pos = d.file.getLineAndCharacterOfPosition(d.start ?? 0);
      return `TS${d.code} L${pos.line + 1}:C${pos.character + 1} ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`;
    });
}

// ── 原子写靶（Windows 共享冲突时短重试；最终失败保留原始字节备份）──
function replaceTarget(targetAbs, contents) {
  const wait = new Int32Array(new SharedArrayBuffer(4));
  for (let attempt = 0; attempt < 5; attempt++) {
    // 每次尝试独立随机名 + wx 独占创建：预置硬链/符号链不得被覆盖或误删。
    const tempAbs = `${targetAbs}.mutation-lint-${randomUUID()}.tmp`;
    let fd = null;
    let owned = false;
    try {
      fd = fs.openSync(tempAbs, 'wx', fs.statSync(targetAbs).mode);
      owned = true;
      fs.writeFileSync(fd, contents);
      fs.closeSync(fd);
      fd = null;
      fs.renameSync(tempAbs, targetAbs);
      return;
    } catch (err) {
      if (fd !== null) { try { fs.closeSync(fd); } catch { /* 已关闭 */ } }
      if (attempt === 4) {
        const backup = owned ? `（原始字节备份：${tempAbs}）` : '（未创建临时文件）';
        throw new Error(`原子替换失败${backup}：${err.message}`);
      }
      // 只有本进程 wx 创建成功的文件才可删除；EEXIST 属于另一个运行。
      if (owned) {
        try { fs.unlinkSync(tempAbs); } catch { /* 已消失 */ }
      }
      if (err.code !== 'EEXIST') Atomics.wait(wait, 0, 0, 50);
    }
  }
}

// ── 子进程跑测试 ──
let activeRun = null;
function signalTree(child, force) {
  if (!child.pid) return Promise.resolve({ ok: true });
  if (process.platform === 'win32') {
    return new Promise((resolveSignal) => {
      let settled = false;
      let stderr = '';
      const finish = (ok, error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolveSignal({ ok, error });
      };
      const killer = spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: ['ignore', 'ignore', 'pipe'] });
      const timer = setTimeout(() => {
        try { killer.kill(); } catch { /* 已退出 */ }
        finish(false, 'taskkill 超时');
      }, 5_000);
      killer.stderr.on('data', (chunk) => { stderr = capture(stderr, chunk, 4_096); });
      killer.once('error', (err) => finish(false, `taskkill 启动失败：${err.message}`));
      killer.once('close', (code) => finish(
        code === 0,
        code === 0 ? undefined : `taskkill exit=${code}${stderr.trim() ? `：${stderr.trim()}` : ''}`,
      ));
    });
  }
  try {
    process.kill(-child.pid, force ? 'SIGKILL' : 'SIGTERM');
    return Promise.resolve({ ok: true });
  } catch (err) {
    return Promise.resolve({ ok: err.code === 'ESRCH', error: err.code === 'ESRCH' ? undefined : `进程组信号失败：${err.message}` });
  }
}
function linuxProcessGroupHasLiveMember(pgid) {
  if (process.platform !== 'linux') return null;
  try {
    for (const entry of fs.readdirSync('/proc')) {
      if (!/^\d+$/.test(entry)) continue;
      let stat;
      try { stat = fs.readFileSync(`/proc/${entry}/stat`, 'utf8'); } catch { continue; }
      const closeParen = stat.lastIndexOf(')');
      if (closeParen < 0) continue;
      const fields = stat.slice(closeParen + 2).split(' ');
      // After pid/comm, fields are state (3), ppid (4), pgrp (5).
      if (fields[2] === String(pgid) && fields[0] !== 'Z') return true;
    }
    return false;
  } catch {
    return null;
  }
}
function capture(current, chunk, limit = 65_536) {
  return current.length < limit ? current + chunk.toString('utf8').slice(0, limit - current.length) : current;
}
function tapSummary(stdout, testFiles) {
  const summary = { tests: 0, pass: 0, fail: 0, skipped: 0, executed: 0 };
  for (const match of stdout.matchAll(/^# (tests|pass|fail|skipped) (\d+)\s*$/gm)) {
    summary[match[1]] = Number(match[2]);
  }
  // 空模块也会生成一个同名文件级 ok 点（Node 据此报 1 test/1 pass）。
  // 只认不匹配本次测试文件路径的真实 TAP 测试点，拒绝文件包装器冒充执行。
  const filePoints = new Set(testFiles.flatMap((abs) => {
    const rel = path.relative(ROOT, abs).replace(/\\/g, '/');
    return [rel, abs.replace(/\\/g, '/')];
  }));
  for (const match of stdout.matchAll(/^(?:not )?ok \d+ - (.+)$/gm)) {
    const name = match[1].replace(/\\/g, '/').replace(/\/+/g, '/').replace(/^\.\//, '').trimEnd();
    if (!filePoints.has(name)) summary.executed++;
  }
  return summary;
}
function runTests(testFiles) {
  return new Promise((resolve, reject) => {
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    delete env.NODE_TEST_WORKER_ID;
    const child = spawn(
      process.execPath,
      [
        '--test', '--test-reporter=tap', ...NODE_STRIP_TYPES_ARGS,
        '--import', './test/register.mjs',
        ...testFiles.map((p) => path.relative(ROOT, p)),
      ],
      { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32' },
    );
    let done = false;
    let closed = false;
    let timedOut = false;
    let termination = null;
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout = capture(stdout, chunk); });
    child.stderr.on('data', (chunk) => { stderr = capture(stderr, chunk); });
    const terminate = () => {
      if (termination) return termination;
      termination = (async () => {
        const terminationStarted = Date.now();
        let cleanupError = null;
        const note = (result) => {
          if (!result.ok && cleanupError === null) cleanupError = result.error ?? '测试进程树终止失败';
        };
        // A child can report an asynchronous kill error just after its pipes
        // close. Keep the cleanup verdict open for one short turn window so
        // that error still blocks restore.
        const settleCleanupErrors = async () => {
          await new Promise(resolve => setTimeout(resolve, 250));
          if (cleanupError === null) return;
          // Once an error is observed, retain the full SIGTERM→SIGKILL
          // escalation window even if the group already looks gone. This
          // keeps an injected child error from racing ahead of the verdict.
          const remaining = 2_000 - (Date.now() - terminationStarted);
          if (remaining > 0) await new Promise(resolve => setTimeout(resolve, remaining));
          note(await signalTree(child, true));
        };
        // child.kill 可能异步 emit error（如 EPERM）；记录失败但仍须等待树消失。
        child.once('error', (err) => note({ ok: false, error: `测试子进程错误：${err.message}` }));
        if (process.platform === 'win32') {
          const waitForClose = (timeoutMs) => new Promise((resolveClose) => {
            if (closed) { resolveClose(true); return; }
            const onClose = () => {
              clearTimeout(closeTimer);
              resolveClose(true);
            };
            const closeTimer = setTimeout(() => {
              child.removeListener('close', onClose);
              resolveClose(false);
            }, timeoutMs);
            child.once('close', onClose);
          });
          // 保持 Windows taskkill /T /F 行为；失败时仍有原来的有界直接子进程兜底。
          note(await signalTree(child, false));
          if (!closed && !(await waitForClose(2_000))) {
            note(await signalTree(child, true));
            if (!closed && !(await waitForClose(2_000))) {
              try { child.kill('SIGKILL'); } catch (err) { note({ ok: false, error: err.message }); }
              await waitForClose(100);
              child.stdout.destroy();
              child.stderr.destroy();
            }
          }
          await settleCleanupErrors();
          return { ok: cleanupError === null, error: cleanupError ?? undefined };
        }
        const groupAlive = () => {
          if (!child.pid) return false;
          const procfs = linuxProcessGroupHasLiveMember(child.pid);
          if (procfs !== null) return procfs;
          try {
            process.kill(-child.pid, 0);
            return true;
          } catch (err) {
            // EPERM/未知错误不能证明组已消失；只有 ESRCH 可安全放行。
            return err.code !== 'ESRCH';
          }
        };
        // A closed ChildProcess can still have descendants holding inherited
        // pipes, while a zombie group leader is no longer able to read the
        // mutation target. The live-member check above is the safety boundary.
        const treeGone = () => !groupAlive();
        const waitForTree = async (timeoutMs) => {
          const deadline = Date.now() + timeoutMs;
          while (!treeGone()) {
            if (Date.now() >= deadline) return false;
            await new Promise((resolveWait) => {
              setTimeout(resolveWait, Math.min(25, deadline - Date.now()));
            });
          }
          return true;
        };
        note(await signalTree(child, false));
        if (await waitForTree(2_000)) {
          await settleCleanupErrors();
          return { ok: cleanupError === null, error: cleanupError ?? undefined };
        }
        note(await signalTree(child, true));
        if (await waitForTree(2_000)) {
          await settleCleanupErrors();
          return { ok: cleanupError === null, error: cleanupError ?? undefined };
        }
        note({ ok: false, error: '测试进程树在有界升级后仍未关闭，可能仍有后代存活' });
        child.stdout.destroy();
        child.stderr.destroy();
        // A failed cleanup deliberately leaves the target dirty. Drop the
        // ChildProcess event-loop reference so the caller can exit with code 4
        // and report the blocked restore instead of hanging on the survivor.
        try { child.unref(); } catch { /* 已解除或已退出 */ }
        return { ok: false, error: cleanupError };
      })();
      return termination;
    };
    activeRun = { child, terminate };
    if (shuttingDown) {
      void terminate().then((cleanup) => finish({ code: null, timedOut: false, cleanup }));
    }
    const finish = (result) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (activeRun?.child === child) activeRun = null;
      if (shuttingDown) {
        reject(new Error('测试进程已由退出护栏终止'));
        return;
      }
      resolve({ ...result, ...tapSummary(stdout, testFiles), stdout, stderr });
    };
    const timer = setTimeout(() => {
      if (done) return;
      timedOut = true;
      void terminate().then((cleanup) => finish({ code: null, timedOut, cleanup }));
    }, TEST_TIMEOUT_MS);
    child.on('error', (err) => {
      if (termination) {
        // 终止期的错误由 terminate 记录；不得提前 restore 存活进程树。
        return;
      }
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (activeRun?.child === child) activeRun = null;
      reject(err);
    });
    child.on('close', (code, signal) => {
      closed = true;
      clearTimeout(timer);
      if (termination) {
        void termination.then((cleanup) => finish({ code: signal ? null : code, timedOut, cleanup }));
      } else {
        finish({ code: signal ? null : code, timedOut });
      }
    });
  });
}

// ── 临时弱测试（自检轮 b：只断言导出存在 —— 零行为执法的假测试样本）──
function weakTestContent(targetRelFromRoot) {
  const rel = path.relative(path.dirname(path.join(ROOT, WEAK_TEST_REL)), path.join(ROOT, targetRelFromRoot))
    .split(path.sep).join('/');
  const specifier = rel.startsWith('.') ? rel : `./${rel}`;
  return [
    '// .mutation_lint 临时弱测试（跑完即删）：只断言模块导出存在 —— 零行为执法。',
    "import { test } from 'node:test';",
    "import assert from 'node:assert/strict';",
    `import * as mod from '${specifier}';`,
    "test('weak: exports exist', () => {",
    "  assert.ok(mod && typeof mod === 'object' && Object.keys(mod).length > 0, '模块可加载且有导出');",
    '});',
    '',
  ].join('\n');
}

// ── 确定性棘轮基线（scope 内容哈希 + 固定 seed/预算 + 分数不降）──
function readBaseline(abs) {
  if (!fs.existsSync(abs)) return null;
  const saved = JSON.parse(fs.readFileSync(abs, 'utf8'));
  if (saved.version !== 1 || typeof saved.scopeSha256 !== 'string' ||
      !Number.isFinite(saved.baselineScore) || !Number.isFinite(saved.minScore)) {
    throw new Error(`棘轮基线格式无效：${path.relative(ROOT, abs)}`);
  }
  return saved;
}
function mutationScope(targetRel, testFiles, targetHash, budget, seed) {
  const tests = testFiles.map((p) => path.relative(ROOT, p).split(path.sep).join('/'));
  const testHashes = testFiles.map((p) => createHash('sha256').update(fs.readFileSync(p)).digest('hex'));
  const payload = { target: targetRel, tests, testHashes, targetHash, budget, seed };
  return {
    ...payload,
    scopeSha256: createHash('sha256').update(JSON.stringify(payload)).digest('hex'),
  };
}
function assertBaselineScope(saved, scope) {
  const same = saved.scopeSha256 === scope.scopeSha256 && saved.target === scope.target &&
    JSON.stringify(saved.tests) === JSON.stringify(scope.tests) &&
    saved.budget === scope.budget && saved.seed === scope.seed;
  if (!same) {
    throw new Error('棘轮基线 scope 漂移（靶/测试内容或 seed/预算已变）——审阅后显式 --update-baseline 重捕');
  }
}

// ── ΠΑΝ-87 自检沙箱探针（一次性目标：真实源码零接触 ⇒ 自检无需独占环境变量）──
// 内容覆盖全部 8 算子 + 三类等价豁免位（const-data/timing-const/log-stmt）——
// 弱测试对它几乎全盲 ⇒ 期望低分；确定性内容（无时钟无随机）。
const PROBE_CONTENT = [
  '// ΠΑΝ-87 变异器自检沙箱探针（一次性——跑完即删；不属于源码面，勿 import）。',
  'export const PEG_TABLE = [3, 5, 8]; // const-data 豁免位（查表数据非逻辑）',
  'export function clamp(v: number, lo: number, hi: number): number {',
  '  if (v < lo) return lo;',
  '  if (v > hi) return hi;',
  '  return v;',
  '}',
  'export function isDone(steps: number): boolean {',
  '  return steps === 4;',
  '}',
  'export function label(n: number): string {',
  "  const t = n >= 2 ? 'multi' : 'single';",
  "  console.log('probe-label', t); // log-stmt 豁免位（日志删除）",
  '  return t;',
  '}',
  'export function retryDelay(): number {',
  '  return 500;',
  '}',
  'export function scheduleTick(): void {',
  "  setTimeout(() => void 0, 1000); // timing-const 豁免位（时序常量）",
  '}',
  '',
].join('\n');

// ── 主流程 ──
const args = parseArgs(process.argv.slice(2));

// ΠΑΝ-87：selfcheck-weak ⇒ 沙箱探针即靶（写一次性探针 + 弱测试；restore = 删除）
const selfcheckProbe = args.selfcheckWeak;
const probeAbs = path.join(ROOT, PROBE_REL);
const args2 = selfcheckProbe ? { ...args, target: PROBE_REL, tests: '' } : args;
const { targetAbs, tests } = selfcheckProbe ? { targetAbs: probeAbs, tests: [] } : guardPaths(args2);
const targetRel = path.relative(ROOT, targetAbs).split(path.sep).join('/');
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
const original = selfcheckProbe ? Buffer.from(PROBE_CONTENT, 'utf8') : fs.readFileSync(targetAbs);
const originalText = original.toString('utf8');
const shaBefore = sha256(original);
const weakTestAbs = selfcheckProbe ? path.join(ROOT, WEAK_TEST_REL) : null;
const testFiles = selfcheckProbe ? [weakTestAbs] : tests;
const baselineAbs = args.baseline ? guardBaselinePath(args.baseline) : null;

// 还原护栏必须先于任何临时文件写入安装；清理失败不得伪装成已还原。
let restored = false;
let targetDirty = false;
let restoreBlocked = null;
let shuttingDown = false;
function blockRestore(error) {
  restoreBlocked ??= error;
}
function removeOwned(abs) {
  try { fs.unlinkSync(abs); } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
}
function restoreNow() {
  if (restoreBlocked) throw restoreBlocked;
  if (restored) return;
  let firstError = null;
  const attempt = (fn) => {
    try { fn(); } catch (err) { firstError ??= err; }
  };
  if (selfcheckProbe) attempt(() => removeOwned(targetAbs));
  else if (!args.dryRun && targetDirty) attempt(() => {
    replaceTarget(targetAbs, original);
    targetDirty = false;
  });
  if (weakTestAbs) attempt(() => removeOwned(weakTestAbs));
  if (firstError) throw firstError;
  restored = true;
}
async function shutdown(code, err) {
  if (shuttingDown) return;
  shuttingDown = true;
  if (err) console.error('[mutation_lint] 未捕获异常：', err);
  let exitCode = code;
  try {
    while (activeRun) {
      const run = activeRun;
      const cleanup = await run.terminate();
      if (activeRun === run) activeRun = null;
      if (!cleanup.ok) {
        const failure = new Error(cleanup.error ?? '测试进程树终止失败');
        blockRestore(failure);
        console.error('[mutation_lint] 测试进程树终止失败：', failure);
        exitCode = 4;
      }
    }
  } catch (terminationError) {
    blockRestore(terminationError);
    console.error('[mutation_lint] 测试进程树终止失败：', terminationError);
    exitCode = 4;
  }
  if (restoreBlocked) {
    console.error(`[mutation_lint] 未还原 ${targetRel}：测试进程树清理失败，禁止覆盖仍可能存活的靶文件。`);
    process.exit(exitCode);
  }
  try { restoreNow(); } catch (cleanupError) {
    console.error('[mutation_lint] 退出清理失败：', cleanupError);
    process.exit(4);
  }
  console.error(`[mutation_lint] 已终止测试进程树并还原 ${targetRel}`);
  process.exit(exitCode);
}
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => { void shutdown(130); });
}
process.on('uncaughtException', (err) => { void shutdown(1, err); });

if (selfcheckProbe) {
  fs.mkdirSync(path.dirname(probeAbs), { recursive: true });
  fs.writeFileSync(probeAbs, PROBE_CONTENT, 'utf8');
  console.log(`[mutation_lint] 自检探针路径：${PROBE_REL}`);
  // POSIX delivers a self-SIGTERM after synchronous JavaScript yields. Give
  // the handler a turn before creating the second artifact so an early signal
  // cannot recreate files after the cleanup guard has run.
  await new Promise(resolve => setImmediate(resolve));
  if (!shuttingDown) {
    fs.mkdirSync(path.dirname(weakTestAbs), { recursive: true });
    fs.writeFileSync(weakTestAbs, weakTestContent(targetRel), 'utf8');
    console.log(`[mutation_lint] 弱测试路径：${WEAK_TEST_REL}`);
  }
}

try {
  const savedBaseline = baselineAbs ? readBaseline(baselineAbs) : null;
  const scope = baselineAbs ? mutationScope(targetRel, testFiles, shaBefore, args.budget, args.seed) : null;
  if (baselineAbs && !args.updateBaseline) {
    if (!savedBaseline) throw new Error(`棘轮基线不存在：${args.baseline}`);
    assertBaselineScope(savedBaseline, scope);
  }
  const sf = ts.createSourceFile(targetAbs, originalText, ts.ScriptTarget.Latest, true);
  const all = collectMutants(sf, originalText);
  // ΠΑΝ-87：等价变异豁免面——豁免位不计分母（显式理由），预算只花在计分位。
  const exempted = all.filter((m) => m.exemptCls);
  const scoredPool = all.filter((m) => !m.exemptCls);
  const exemptByCls = {};
  for (const m of exempted) exemptByCls[m.exemptCls] = (exemptByCls[m.exemptCls] ?? 0) + 1;

  // 确定性抽样：seed 洗牌后取前 budget 个（计分池内）。
  const order = scoredPool.map((_, i) => i);
  const rng = mulberry32(args.seed);
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  const sampled = order.slice(0, Math.min(args.budget, scoredPool.length)).map((i) => scoredPool[i]);

  console.log(`[mutation_lint] 目标 ${targetRel}${selfcheckProbe ? '（自检沙箱探针——跑完即删）' : `（sha256 ${shaBefore.slice(0, 16)}…）`}`);
  console.log(`[mutation_lint] 候选变异体 ${all.length} 个 = 计分 ${scoredPool.length} + 等价豁免 ${exempted.length}，预算 ${args.budget}，seed ${args.seed} ⇒ 抽样 ${sampled.length} 个`);
  console.log(`[mutation_lint] 测试：${testFiles.map((p) => path.relative(ROOT, p)).join(' + ')}`);
  // ΠΑΝ-87 治理面：算子登记册 + 豁免登记面（报告可见——豁免是治理决定不是静默吞报）
  console.log(`[mutation_lint] 变异算子登记册 ${MUTATION_OPERATORS.length} 算子：${MUTATION_OPERATORS.map((o) => o.op).join('/')}`);

  if (args.dryRun) {
    sampled.forEach((m, i) => {
      console.log(`[${String(i + 1).padStart(sampled.length.toString().length)}] ${m.op.padEnd(9)} ${m.line.padEnd(9)} ${m.snippet}`);
    });
    if (exempted.length) {
      console.log(`── 等价变异豁免 ${exempted.length} 处（不计分母；逐类理由）──`);
      for (const c of EQUIV_EXEMPT_CLASSES) {
        const n = exemptByCls[c.cls] ?? 0;
        if (n > 0) console.log(`  [${c.cls}] ×${n} —— ${c.reason}`);
      }
    }
    console.log('[mutation_lint] --dry-run：未写盘、未跑测试。');
    // ΠΑΝ-87：不在此 process.exit —— finally 的清理面（探针/弱测试删除）必须执行
  } else {
    const baselineDiagnostics = targetCompileDiagnostics(targetAbs, originalText);
    if (baselineDiagnostics.length) {
      console.error(`[mutation_lint] 基线靶文件编译失败（${baselineDiagnostics.length} 诊断）—— 中止，未做任何变异。`);
      for (const d of baselineDiagnostics.slice(0, 8)) console.error(`  ${d}`);
      process.exitCode = 2;
    } else {
      const baseline = await runTests(testFiles);
      if (baseline.cleanup && !baseline.cleanup.ok) {
        const failure = new Error(`测试进程树清理失败：${baseline.cleanup.error}`);
        blockRestore(failure);
        console.error(`${failure.message} —— 中止，不生成分数。`);
        process.exitCode = 2;
      } else if (baseline.timedOut || baseline.code !== 0 || baseline.tests === 0 || baseline.pass === 0 || baseline.executed === 0) {
        console.error(`[mutation_lint] 基线测试未通过或未实际执行（exit=${baseline.code}${baseline.timedOut ? ' TIMEOUT' : ''}，tests=${baseline.tests}，pass=${baseline.pass}，executed=${baseline.executed}）—— 中止，未做任何变异。`);
        process.exitCode = 2;
      } else {
        console.log(`[mutation_lint] 基线通过（exit=0；测试执行：${baseline.tests} tests / ${baseline.pass} pass）；真实 TAP 测试点 ${baseline.executed}，开始逐变异体执法。`);

        const survivors = [];
        let killed = 0;
        let timeoutKills = 0;
        let invalid = 0;
        const idxWidth = String(sampled.length).length;
        for (let i = 0; i < sampled.length; i++) {
          if (shuttingDown) throw new Error('测试进程已由退出护栏终止');
          const m = sampled[i];
          const mutated =
            originalText.slice(0, m.start) + m.replacement + originalText.slice(m.end);
          const diagnostics = targetCompileDiagnostics(targetAbs, mutated);
          if (diagnostics.length) {
            invalid++;
            console.log(
              `[${String(i + 1).padStart(idxWidth)}/${sampled.length}] ${'INVALID'.padEnd(10)} ${m.op.padEnd(9)} ${m.line.padEnd(9)} ${m.snippet} —— ${diagnostics[0]}`,
            );
            continue;
          }
          replaceTarget(targetAbs, Buffer.from(mutated, 'utf8'));
          targetDirty = true;
          const r = await runTests(testFiles);
          if (shuttingDown) throw new Error('测试进程已由退出护栏终止');
          if (r.cleanup && !r.cleanup.ok) {
            const failure = new Error(`测试进程树清理失败：${r.cleanup.error}`);
            blockRestore(failure);
            console.error(`${failure.message} —— 中止，不将超时计为击杀。`);
            process.exitCode = 2;
            break;
          }
          if (!r.timedOut && (r.tests === 0 || r.pass + r.fail === 0 || r.executed === 0)) {
            console.error(`[mutation_lint] 变异测试未实际执行（tests=${r.tests}，pass=${r.pass}，fail=${r.fail}，executed=${r.executed}）—— 中止，分数无效。`);
            process.exitCode = 2;
            break;
          }
          const dead = r.timedOut || r.code !== 0;
          if (dead) {
            killed++;
            if (r.timedOut) timeoutKills++;
          } else {
            survivors.push(m);
          }
          const verdict = r.timedOut ? 'KILL(超时)' : dead ? 'KILL' : 'SURVIVE';
          console.log(
            `[${String(i + 1).padStart(idxWidth)}/${sampled.length}] ${verdict.padEnd(10)} ${m.op.padEnd(9)} ${m.line.padEnd(9)} ${m.snippet}`,
          );
        }

        if (process.exitCode !== 2) {
          const total = sampled.length - invalid;
          if (total === 0) {
            console.error('[mutation_lint] 有效变异分母为 0（未抽到计分位或全部编译无效）—— 不生成分数、不判通过。');
            process.exitCode = 2;
          } else {
            const score = (killed / total) * 100;
            console.log('── 变异账（ΠΑΝ-87：豁免/编译无效位不计分母）──');
            console.log(`变异体 ${total}（计分池 ${scoredPool.length}，等价豁免 ${exempted.length}）｜击杀 ${killed}（含超时击杀 ${timeoutKills}）｜存活 ${survivors.length}`);
            console.log(`编译无效 ${invalid} 个（不计分母；不得借编译失败虚增击杀）`);
            for (const c of EQUIV_EXEMPT_CLASSES) {
              const n = exemptByCls[c.cls] ?? 0;
              if (n > 0) console.log(`  豁免 [${c.cls}] ×${n} —— ${c.reason}`);
            }
            console.log(`执法力分数：${score.toFixed(1)}%（存活即测试盲区）`);
            if (selfcheckProbe) {
              console.log(`自检判定：弱测试分数 ${score.toFixed(1)}%（期望 ≤ 40 —— 只断言导出的测试应近乎全盲）${score > 40 ? ' ✗ 自检异常' : ' ✓'}`);
              if (score > 40) process.exitCode = 5;
            }
            if (baselineAbs) {
              const minScore = args.updateBaseline
                ? Math.max(savedBaseline?.minScore ?? 0, args.minScore ?? 100)
                : savedBaseline.minScore;
              const baselineScore = args.updateBaseline
                ? Math.max(savedBaseline?.baselineScore ?? 0, score)
                : savedBaseline.baselineScore;
              if (!args.updateBaseline && (savedBaseline.sampled !== sampled.length ||
                  savedBaseline.valid !== total || savedBaseline.invalid !== invalid)) {
                throw new Error('棘轮有效分母漂移（编译诊断/抽样结果已变）——审阅后显式 --update-baseline 重捕');
              }
              const nextBaseline = {
                version: 1,
                ...scope,
                sampled: sampled.length,
                valid: total,
                invalid,
                killed,
                survivors: survivors.length,
                measuredScore: score,
                baselineScore,
                minScore,
              };
              if (args.updateBaseline) {
                fs.writeFileSync(baselineAbs, `${JSON.stringify(nextBaseline, null, 2)}\n`, 'utf8');
                console.log(`棘轮基线已写入：${args.baseline}（measured=${score.toFixed(1)}%，floor=${baselineScore.toFixed(1)}%，min=${minScore.toFixed(1)}%）`);
              }
              const passed = total > 0 && score + 1e-9 >= minScore && score + 1e-9 >= baselineScore;
              console.log(`棘轮判定：${score.toFixed(1)}% ${passed ? '>=' : '<'} min ${minScore.toFixed(1)}% / baseline ${baselineScore.toFixed(1)}% —— ${passed ? 'PASS' : 'FAIL'}`);
              if (!passed) {
                console.error(`棘轮未通过：实测 ${score.toFixed(1)}%，要求 min ${minScore.toFixed(1)}% 且不降 baseline ${baselineScore.toFixed(1)}%。`);
                process.exitCode = 7;
              }
            }
            if (survivors.length) {
              console.log('存活盲区清单：');
              for (const m of survivors) console.log(`  - ${m.op} ${m.line} ${m.snippet}`);
            }
            console.log('治理面：package.json 的 mutation:ratchet 已接入 verify；固定 scope/seed/预算真实跑分，弱测试与空跑均不得通过。');
          }
        }
      }
    }
  }
} catch (err) {
  console.error(`[mutation_lint] ${err.message}`);
  process.exitCode = 2;
} finally {
  if (restoreBlocked) {
    console.error(`[mutation_lint] 跳过还原：${restoreBlocked.message}；靶文件可能仍被存活测试树读取。`);
    process.exitCode = 4;
  } else {
    try { restoreNow(); } catch (err) {
      console.error('[mutation_lint] 还原清理失败：', err);
      process.exitCode = 4;
    }
    if (selfcheckProbe) {
      const gone = !fs.existsSync(probeAbs);
      console.log(`[mutation_lint] 沙箱探针清理：${gone ? 'REMOVED（一次性探针已删）' : 'FAIL（探针仍在盘上）'}`);
      if (!gone) process.exitCode = 4;
    } else {
      const afterBuf = fs.readFileSync(targetAbs);
      const shaAfter = sha256(afterBuf);
      const byteEqual = Buffer.compare(afterBuf, original) === 0;
      console.log(`[mutation_lint] 还原校验：sha256(before)=${shaBefore}`);
      console.log(`[mutation_lint] 还原校验：sha256(after) =${shaAfter} ${shaBefore === shaAfter && byteEqual ? 'RESTORE-OK（字节级一致）' : 'RESTORE-FAIL'}`);
      if (shaBefore !== shaAfter || !byteEqual) process.exitCode = 4;
    }
    if (weakTestAbs) {
      const gone = !fs.existsSync(weakTestAbs);
      console.log(`[mutation_lint] 弱测试临时文件已删除：${gone ? '是' : '否（FAIL）'}`);
      if (!gone) process.exitCode = 4;
    }
  }
}
