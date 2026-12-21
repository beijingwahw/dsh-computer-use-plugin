// scripts/coverage_gate.mjs
// ΠΑΛΙΓΓΕΝΕΣΙΑ-8（判据护法）：真覆盖门 + 跳过普查 —— 一次全量跑批双面执法。
//
// 病灶（深勘在案）：`npm run test:coverage` 无阈值、不进 CI、glob 漏掉
// test/property/；skip-not-fail 约定让「环境漂移悄悄把断言变跳过」无观测面
// （D-A7 教训）。修法（本闸双面）：
//   · 覆盖棘轮：全量测试跑 --experimental-test-coverage（glob 修正含 property），
//     解析 TAP 覆盖表 → 全局行覆盖与 src 顶层目录行覆盖对基线棘轮：
//     全局降 >1.0pp 或任一顶层目录降 >2.0pp ⇒ 红。升基线须显式 --update
//     + 台账注记（棘轮只升不降的执行面）。
//   · 跳过普查：同一次跑批解析 skipped 计数，**新增未登记跳过 ⇒ 红**
//     （scripts/skip-baseline.json 记 count 与理由 —— 环境性跳过必须解释后
//     方可 --update 收编）。
// 用法：
//   node scripts/coverage_gate.mjs --update   铸/升基线（须台账注记）
//   node scripts/coverage_gate.mjs --check    执法（缺省）
import { discover, TEST_PATTERN } from './test_execution.mjs';
import { spawn, spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');
const BASELINE_PATH = join(REPO, 'scripts', 'coverage-baseline.json');
/** 全局行覆盖允许回撤（百分点）—— 覆盖天然抖动（±0.x pp），1pp 是「结构性
 *  丢覆盖」（整文件失测）与噪声的分界 */
const GLOBAL_DROP_PP = 1.0;
/** 单目录允许回撤（pp）—— 目录内单文件重排的容差 */
const DIR_DROP_PP = 2.0;
// Include time for the final mutation process to terminate its own children
// and remove its fixtures. Individual test deadlines remain unchanged.
const RUNNER_TIMEOUT_MS = 15 * 60 * 1000;

/** 计时金丝雀标记：覆盖插桩把字符串吞吐拖 ~30×，计时预算测试在覆盖模式下
 *  的超时是已知插桩效应（O-#10 实测 22MB/s→0.73MB/s）—— 闸内豁免并注记
 *  （计时执法归常规套件与 bench_gate，路径覆盖归本闸；两门不混）。 */
const TIMING_CANARY_RE = /性能预算|perf[._-]?budget/i;

function parseCoveragePercent(raw) {
  if (!/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(raw)) return null;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 && value <= 100 ? value : null;
}

function parseDiagnostic(raw) {
  const match = raw.match(/^\s*(?:[A-Za-z_$][\w$]*Error|DOMException)(?:\s+\[[^\]]+\])?:\s*(.*)$/);
  return match ? match[1] : null;
}

function parseFailureEvidence(output) {
  const primary = [];
  const detailed = [];
  let inDetails = false;
  let current = null;
  let captureOutput = 0;
  for (const raw of output.split('\n')) {
    if (captureOutput > 0) {
      const line = raw.trim();
      if (line) {
        if (current) current.diagnostics.push(line);
        captureOutput--;
      }
      continue;
    }
    if (/^\s*✖ failing tests:/.test(raw)) {
      inDetails = true;
      current = null;
      continue;
    }
    const failure = raw.match(/^\s*✖\s+(.+?)(?:\s+\(\d[^)]*\))?\s*$/is);
    if (failure) {
      current = { name: failure[1].trim(), diagnostics: [] };
      (inDetails ? detailed : primary).push(current);
      continue;
    }
    if (current && /^\s*stdout:\s*$/.test(raw)) {
      // Mutation self-checks include their actionable reason in a multiline
      // captured child stdout block. Keep the first non-empty line bounded so
      // the coverage gate can surface it without replaying private paths.
      captureOutput = 8;
      continue;
    }
    const diagnostic = parseDiagnostic(raw);
    if (current && diagnostic !== null) current.diagnostics.push(diagnostic);
  }
  return { primary, detailed };
}

function durationMs(value, unit) {
  const normalized = unit.toLowerCase();
  const amount = Number(value);
  if (normalized === '秒') return amount * 1000;
  if (normalized === 's') return amount * 1000;
  return amount;
}

function isTimingDiagnostic(message) {
  if (!/(?:预算|budget|timeout|timed?\s*out|耗时|用时|elapsed|duration)/i.test(message)) return false;
  if (/(?:budget|预算)\s+(?:must|should)\s+be|(?:预算|预算值)\s*(?:必须|应为)|(?:invalid|illegal)\s+(?:budget|预算)/i.test(message)) return false;
  const durations = [...message.matchAll(/(\d+(?:\.\d+)?)\s*(ms|milliseconds?|毫秒|秒|s)\b/gi)]
    .map((match) => durationMs(match[1], match[2]));
  if (/(?:timeout|timed?\s*out)/i.test(message)) return durations.length > 0;
  if (!/(?:预算|budget)/i.test(message) || durations.length < 2) return false;
  const budget = message.match(/(?:预算|budget)\s*(?:为|是|[:=]|\()?\s*(\d+(?:\.\d+)?)\s*(ms|milliseconds?|毫秒|秒|s)\b/i);
  if (!budget) return false;
  const budgetMs = durationMs(budget[1], budget[2]);
  return durations.some((value) => value > budgetMs);
}

// Bound contention between compilation, video decoding and process tests.
// A serial run needs the same aggregate worker time as a parallel one.
export function coveragePlan(value) {
  if (value !== undefined && (typeof value !== 'string' || !/^[1-9]\d?$/.test(value))) {
    throw new RangeError('DSH_TEST_CONCURRENCY must be an integer in [1, 99]');
  }
  const concurrency = value === undefined ? 4 : Number(value);
  const timeout = Math.ceil(RUNNER_TIMEOUT_MS * Math.max(1, 4 / concurrency));
  return { concurrency, timeout };
}

// Never print raw test output on an aborted run. A partial report can
// contain application data, including paths and unredacted fixture input.
export function runnerFailure(result, plan, elapsedMs) {
  const code = result.error?.code;
  const info = `workers=${plan.concurrency} elapsed=${Math.round(elapsedMs)}ms limit=${plan.timeout}ms`;
  if (code === 'ETIMEDOUT') return `测试运行器超时 (${info})`;
  if (code === 'ENOBUFS') return `测试运行器输出超过缓冲区限制 (${info})`;
  if (result.error) return `测试运行器调用失败 (${info})`;
  if (result.signal || result.status === null) return `测试运行器异常中止 (${info})`;
  return null;
}

export function coverageArguments(plan) {
  return [
    '--test', '--test-reporter=spec', '--test-reporter=./scripts/test_execution.mjs',
    '--test-reporter-destination=stdout', '--test-reporter-destination=stdout', '--experimental-test-coverage',
    `--test-concurrency=${plan.concurrency}`,
    '--import', './test/register.mjs',
    TEST_PATTERN,
  ];
}

function terminateProcessTree(pid) {
  if (!pid) return;
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
  } else {
    try { process.kill(-pid, 'SIGTERM'); } catch { try { process.kill(pid, 'SIGTERM'); } catch { /* already gone */ } }
  }
}

function runSuite() {
  const plan = coveragePlan(process.env.DSH_TEST_CONCURRENCY);
  const started = performance.now();
  console.log(`[coverage-gate] 全量套件与覆盖率检查 workers=${plan.concurrency} limit=${plan.timeout}ms`);
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, coverageArguments(plan), {
      cwd: REPO, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32',
      windowsHide: true,
    });
    let output = '';
    let settled = false;
    let timer;
    let completionTimer;
    const finish = result => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (completionTimer) clearTimeout(completionTimer);
      resolve(result);
    };
    const maybeFinish = () => {
      if (settled || !output.includes('end of coverage report') || !/^\[inventory\] /m.test(output)) return;
      if (completionTimer) return;
      // Node's spec reporter writes the failure body just after the aggregate
      // coverage marker. Give it a short bounded grace period before cleaning
      // up leaked fixture handles, otherwise CI only retains test names and
      // loses the assertion that explains the failure.
      completionTimer = setTimeout(() => {
        terminateProcessTree(child.pid);
        // The complete coverage and inventory markers are the authoritative
        // completion signal. The child is intentionally terminated afterward
        // because some isolated test workers retain handles. Any actual test
        // failures remain visible in the parsed TAP summary below.
        finish({ output, status: 0 });
      }, 5_000);
    };
    child.stdout.on('data', chunk => { output += chunk.toString(); maybeFinish(); });
    child.stderr.on('data', chunk => { output += chunk.toString(); maybeFinish(); });
    child.on('error', error => finish({ error, status: null, output }));
    child.on('close', (status, signal) => finish({ output, status, signal }));
    timer = setTimeout(() => {
      terminateProcessTree(child.pid);
      const error = Object.assign(new Error('coverage test runner timeout'), { code: 'ETIMEDOUT' });
      finish({ error, status: null, output });
    }, plan.timeout);
  }).then(result => {
    const failure = runnerFailure({ ...result, stdout: result.output }, plan, performance.now() - started);
    if (failure) throw new Error(failure);
    return { output: result.output, status: result.status };
  });
}

/** 解析失败测试名（spec 报告器 `✖ name` 行） */
export function parseFailingNames(output) {
  return [...new Set(parseFailureEvidence(output).primary.map(record => record.name))];
}

/** 解析 TAP：覆盖表（文件→行%）+ skipped 计数。纯函数（执法核心，可测）。
 *  表行按 '|' 切列（name | line% | branch% | funcs% | uncovered）—— 目录行
 *  的百分比列为空串，文件行的百分比列为数字；缩进深度 = 前导空格数。 */
export function parseTap(output) {
  const lines = output.split('\n');
  let inCov = false;
  let sawStart = false;
  const dirs = []; // 深度（1 基）→ 目录名
  const files = new Map(); // 相对路径 → 行覆盖 %
  let all = null;
  let coverageErrors = 0;
  let skipped = 0;
  const skippedTests = [];
  let todo = 0, cancelled = 0;
  let pass = 0, fail = 0, tests = 0;
  for (const raw of lines) {
    const line = raw.replace(/^[ℹ#]+\s?/, '');
    if (line.includes('start of coverage report')) {
      if (inCov) coverageErrors++;
      inCov = true;
      sawStart = true;
      continue;
    }
    if (line.includes('end of coverage report')) {
      if (!inCov) coverageErrors++;
      inCov = false;
      continue;
    }
    if (/^skipped\s+(\d+)$/.test(line.trim())) { skipped = parseInt(line.trim().split(/\s+/)[1], 10); continue; }
    if (/^todo\s+(\d+)$/.test(line.trim())) { todo = parseInt(line.trim().split(/\s+/)[1], 10); continue; }
    if (/^cancelled\s+(\d+)$/.test(line.trim())) { cancelled = parseInt(line.trim().split(/\s+/)[1], 10); continue; }
    if (/^pass\s+(\d+)$/.test(line.trim())) { pass = parseInt(line.trim().split(/\s+/)[1], 10); continue; }
    if (/^fail\s+(\d+)$/.test(line.trim())) { fail = parseInt(line.trim().split(/\s+/)[1], 10); continue; }
    if (/^tests\s+(\d+)$/.test(line.trim())) { tests = parseInt(line.trim().split(/\s+/)[1], 10); continue; }
    const skippedTest = line.match(/^\s*﹣\s+(.+?)(?:\s+\([^)]*\))?\s+#.*$/);
    const tapSkippedTest = line.match(/^\s*ok\s+\d+\s+-\s+(.+?)\s+# SKIP\s*$/);
    if (skippedTest || tapSkippedTest) {
      skippedTests.push((skippedTest ?? tapSkippedTest)[1].trim());
      continue;
    }
    if (!inCov) continue;
    const cells = line.split('|').map(s => s.trim());
    if (cells.length < 2) continue;
    const name = cells[0];
    const percent = parseCoveragePercent(cells[1]);
    const sourceFile = /\.(ts|js|mjs|py)$/.test(name);
    if (name === 'all files') {
      if (percent !== null) all = percent;
      else coverageErrors++;
      continue;
    }
    // 缩进在 ℹ/# 剥离后的 line 上量；目录行与同深文件行同缩进 —— 祖先栈按
    // 「缩进 < 文件缩进的全部目录行（每层取最近）」重建
    const indent = (line.match(/^\s*/)?.[0] ?? '').length;
    if (sourceFile && percent === null) {
      coverageErrors++;
      continue;
    }
    const isNum = percent !== null;
    if (isNum) {
      const parts = [];
      for (let lv = 0; lv < indent; lv++) {
        if (dirs[lv]) parts.push(dirs[lv]);
      }
      parts.push(name);
      // Node's coverage reporter can expose temporary fixtures through an
      // absolute Windows drive prefix. Keep those files in the same external
      // fixture namespace as POSIX `../...` paths so the baseline stays
      // portable across hosted runners.
      const pathParts = /^[A-Za-z]:$/.test(parts[0] ?? '')
        ? ['..', ...parts.slice(1)]
        : parts;
      const path = pathParts.join('/');
      if (files.has(path)) {
        coverageErrors++;
      } else {
        files.set(path, percent);
      }
    } else if (!sourceFile && name !== '' && !name.startsWith('-') && !name.startsWith('file') && !name.startsWith('uncovered')) {
      dirs[indent] = name;
      for (let lv = indent + 1; lv < dirs.length; lv++) dirs[lv] = undefined;
    }
  }
  if (sawStart && inCov) coverageErrors++;
  let summaryErrors = 0;
  if (skippedTests.length !== skipped) summaryErrors++;
  if (tests !== pass + fail + skipped + todo + cancelled) summaryErrors++;
  return { files, all, coverageErrors, summaryErrors, skipped, skippedTests, todo, cancelled, pass, fail, tests };
}

/** 顶层目录行覆盖聚合（文件数加权平均 —— 目录无原生汇总行） */
export function dirAverages(files) {
  const acc = new Map();
  for (const [path, pct] of files) {
    const top = path.split('/')[0];
    if (!acc.has(top)) acc.set(top, { sum: 0, n: 0 });
    const a = acc.get(top);
    a.sum += pct; a.n += 1;
  }
  const out = {};
  for (const [top, a] of acc) out[top] = Math.round((a.sum / a.n) * 100) / 100;
  return out;
}

function lineCountsFor(files) {
  const counts = new Map();
  for (const path of files.keys()) {
    try {
      counts.set(path, readFileSync(join(REPO, path), 'utf8').split(/\r?\n/).length);
    } catch {
      counts.set(path, 1);
    }
  }
  return counts;
}

function weightedLinePercent(entries, lineCounts) {
  let lines = 0;
  let covered = 0;
  for (const [path, pct] of entries) {
    const count = lineCounts?.get(path) ?? 1;
    lines += count;
    covered += count * pct / 100;
  }
  return lines === 0 ? 0 : covered / lines * 100;
}

function commonCoveragePercent(parsed, base) {
  const baseFiles = base.files ?? {};
  const common = [...parsed.files.entries()].filter(([path]) => Object.hasOwn(baseFiles, path));
  if (common.length === 0) return parsed.all;
  return weightedLinePercent(common, parsed.lineCounts);
}

// A timing failure and a missing file can both produce exit code 1. Require
// the independent reporter's single complete receipt before allowing a pass.
function inventoryMatches(output, tests, expectedFiles) {
  const lines = output.match(/^\[inventory\][^\r\n]*/gm) ?? [];
  if (lines.length !== 1) return false;
  const receipt = lines[0].match(/^\[inventory\] ([1-9]\d*)\/\1 files accounted for, ([1-9]\d*) tests$/);
  return !!receipt && Number.isSafeInteger(Number(receipt[1])) && Number(receipt[2]) === tests &&
    (expectedFiles === undefined || Number(receipt[1]) === expectedFiles);
}

export function assessSuite(parsed, output, status, expectedFiles) {
  const { primary, detailed } = parseFailureEvidence(output);
  const detailQueues = new Map();
  for (const record of detailed) {
    if (!detailQueues.has(record.name)) detailQueues.set(record.name, []);
    detailQueues.get(record.name).push(record);
  }
  const records = primary.map(record => {
    const detail = detailQueues.get(record.name)?.shift();
    return {
      name: record.name,
      diagnostics: detail?.diagnostics.length ? detail.diagnostics : record.diagnostics,
    };
  });
  const failing = [...new Set(records.map(record => record.name))];
  const failureRecords = records.length;
  const timingExempt = failing.filter(name => TIMING_CANARY_RE.test(name));
  let realFailures = failing.filter(name => !TIMING_CANARY_RE.test(name));
  const invalidTiming = new Set(records
    .filter(record => TIMING_CANARY_RE.test(record.name))
    .filter(record => record.diagnostics.length === 0 || !record.diagnostics.every(isTimingDiagnostic))
    .map(record => record.name));
  let error = null;
  if (parsed.tests === 0) {
    error = '未解析到任何测试 —— TAP 解析面故障或套件崩溃';
  } else if ((parsed.summaryErrors ?? 0) > 0) {
    error = `测试汇总含 ${parsed.summaryErrors} 个计数或跳过身份矛盾 —— 拒绝不完整或伪造的测试报告`;
  } else if ((parsed.todo ?? 0) > 0 || (parsed.cancelled ?? 0) > 0) {
    error = `套件含 todo ${parsed.todo ?? 0} / cancelled ${parsed.cancelled ?? 0} 个未执行断言 —— 禁止绕过门禁`;
  } else if (parsed.files instanceof Map && parsed.files.size === 0) {
    error = '覆盖报告文件集合为空 —— 拒绝无源码证据的覆盖汇总';
  } else if (!Number.isFinite(parsed.all) || parsed.coverageErrors > 0) {
    error = `未解析到有效的覆盖汇总或覆盖报告含 ${parsed.coverageErrors ?? 0} 个畸形字段 —— 运行器崩溃、信号终止或报告不完整`;
  } else if (parsed.fail > 0 && failing.length === 0) {
    error = `套件报告 ${parsed.fail} 个失败但未能解析失败名 —— 拒绝把解析故障当计时豁免`;
  } else if (failureRecords !== parsed.fail) {
    error = `套件报告 ${parsed.fail} 个失败但失败记录数 ${failureRecords} 不一致 —— 拒绝部分解析输出`;
  } else if (status !== 0 && status !== 1) {
    error = `测试运行器异常退出（status ${status}）—— 拒绝继续判定覆盖棘轮`;
  } else if ((status === 0 && parsed.fail > 0) || (status === 1 && parsed.fail === 0)) {
    error = `退出状态 ${status} 与失败计数 ${parsed.fail} 矛盾 —— 拒绝不完整或伪造的 TAP 报告`;
  } else if (realFailures.length > 0) {
    error = `套件有 ${realFailures.length} 个非计时失败 —— 先修红再谈覆盖`;
  } else if (invalidTiming.size > 0) {
    realFailures = [...invalidTiming];
    error = '计时豁免缺少逐条预算与耗时数值详情，或夹带普通失败 —— 名称命中不能单独豁免';
  } else if (!inventoryMatches(output, parsed.tests, expectedFiles)) {
    error = '测试清单回执缺失、重复或与文件及用例总数不符，禁止计时豁免';
    return { failing, timingExempt: [], realFailures, records, error };
  }
  return { failing, timingExempt, realFailures, records, error };
}

function isPercent(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100;
}

function isPercentMap(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length > 0
    && Object.entries(value).every(([name, percent]) => name.length > 0 && isPercent(percent));
}

export function validateCoverageBaseline(base) {
  if (base === null || typeof base !== 'object' || Array.isArray(base)) return '基线必须是对象';
  if (base.version !== 2) return '基线 version 必须为 2';
  if (!isPercent(base.globalLine)) return '基线 globalLine 必须是 0–100 的有限数值';
  if (!isPercentMap(base.dirLines)) return '基线 dirLines 必须是非空目录到 0–100 百分比的映射';
  if (!Number.isSafeInteger(base.skipped) || base.skipped < 0) return '基线 skipped 必须是非负整数';
  if (!Array.isArray(base.skippedTests) || base.skippedTests.some((name) => typeof name !== 'string' || !name.trim())
      || new Set(base.skippedTests).size !== base.skippedTests.length) {
    return '基线 skippedTests 必须是非空字符串构成且不重复的跳过身份清单';
  }
  if (!isPercentMap(base.files)) return '基线 files 必须是文件路径到 0–100 百分比的映射';
  return null;
}

export function mergeCoverageBaseline(parsed, previous) {
  const dirs = dirAverages(parsed.files);
  const mergedDirs = { ...(previous?.dirLines ?? {}) };
  for (const [dir, percent] of Object.entries(dirs)) {
    mergedDirs[dir] = Math.max(mergedDirs[dir] ?? 0, percent);
  }
  const skippedTests = [...new Set([...(previous?.skippedTests ?? []), ...(parsed.skippedTests ?? [])])].sort();
  return {
    version: 2,
    note: '覆盖棘轮基线（ΠΑΛΙΓΓΕΝΕΣΙΑ-8 立法）：升基线须台账注记理由；回撤 >1pp(全局)/>2pp(目录) 即红；跳过按身份普查。',
    globalLine: Math.max(previous?.globalLine ?? 0, parsed.all),
    dirLines: mergedDirs,
    skipped: Math.max(previous?.skipped ?? 0, parsed.skipped),
    skippedTests,
    files: Object.fromEntries([...parsed.files.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1))),
  };
}

export function assessCoverage(parsed, base) {
  const dirs = dirAverages(parsed.files);
  const violations = [];
  const commonLine = commonCoveragePercent(parsed, base);
  if (commonLine < base.globalLine - GLOBAL_DROP_PP) {
    violations.push(`共同文件行覆盖回撤 ${commonLine.toFixed(2)}% < 基线 ${base.globalLine}% − ${GLOBAL_DROP_PP}pp（结构性丢覆盖）`);
  }
  for (const [dir, basePct] of Object.entries(base.dirLines)) {
    const cur = dirs[dir];
    if (typeof cur !== 'number') {
      violations.push(`目录 ${dir} 从当前覆盖报告消失（基线 ${basePct}%）—— 拒绝结构性丢覆盖`);
    } else if (cur < basePct - DIR_DROP_PP) {
      violations.push(`目录 ${dir} 回撤 ${cur}% < 基线 ${basePct}% − ${DIR_DROP_PP}pp`);
    }
  }
  for (const dir of Object.keys(dirs)) {
    if (!Object.hasOwn(base.dirLines, dir)) {
      violations.push(`新增顶层目录 ${dir} 未登记覆盖基线（${dirs[dir]}%）—— 审阅后显式 --update 收编`);
    }
  }
  const baseFiles = base.files ?? {};
  const newByDir = new Map();
  for (const [file, pct] of parsed.files.entries()) {
    if (Object.hasOwn(baseFiles, file)) continue;
    const dir = file.split('/')[0];
    if (!newByDir.has(dir)) newByDir.set(dir, []);
    newByDir.get(dir).push([file, pct]);
  }
  for (const [dir, entries] of newByDir.entries()) {
    const basePct = base.dirLines[dir];
    if (basePct === undefined) continue;
    const pct = weightedLinePercent(entries, parsed.lineCounts);
    if (pct < basePct - DIR_DROP_PP) {
      violations.push(`新增文件目录 ${dir} 行覆盖 ${pct.toFixed(2)}% < 基线 ${basePct}% − ${DIR_DROP_PP}pp`);
    }
  }
  for (const [file, basePct] of Object.entries(base.files ?? {})) {
    if (file.startsWith('../') || file.startsWith('/') || file.startsWith('\\') || /^[A-Za-z]:/.test(file)) continue;
    if (!parsed.files.has(file)) {
      violations.push(`文件 ${file} 从当前覆盖报告消失（基线 ${basePct}%）—— 拒绝源码失测`);
    }
  }
  if (parsed.skipped > base.skipped) {
    violations.push(`新增未登记跳过：skipped ${parsed.skipped} > 基线 ${base.skipped}（环境性跳过必须解释并 --update 收编）`);
  }
  if (Array.isArray(base.skippedTests)) {
    const registered = new Set(base.skippedTests);
    const added = (parsed.skippedTests ?? []).filter((name) => !registered.has(name)).sort();
    if (added.length > 0) {
      violations.push(`新增未登记跳过身份：${added.join('；')}（同数量换名也须解释并 --update 收编）`);
    }
  }
  return violations;
}

const mode = process.argv[2] ?? '--check';
// import 守卫（processScore.mjs 同门）：被 import 时只暴露纯函数，不跑套件
if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1].replace(/\\/g, '/')}`).href) {
  main(mode);
}
async function main(mode) {
  const expectedFiles = discover(REPO).filter(path => path.endsWith('.test.ts')).length;
  const { output, status } = await runSuite();
  const parsed = parseTap(output);
  parsed.lineCounts = lineCountsFor(parsed.files);
  const suite = assessSuite(parsed, output, status, expectedFiles);
  console.log(`[coverage-gate] tests ${parsed.tests} / pass ${parsed.pass} / skipped ${parsed.skipped} / todo ${parsed.todo} / cancelled ${parsed.cancelled}`);

  if (suite.timingExempt.length > 0) {
    console.log(`[coverage-gate] 计时金丝雀豁免（插桩效应，计时执法归常规套件）：${suite.timingExempt.join('；')}`);
  }
  if (suite.error !== null) {
    console.error(`✖ coverage-gate：${suite.error}`);
    for (const n of suite.realFailures) console.error(`  · ${n}`);
    if (parsed.skippedTests?.length) {
      console.error(`  ⏭ skipped ${parsed.skippedTests.length}: ${parsed.skippedTests.join('；')}`);
    }
    // Keep CI failure artifacts actionable without replaying the full TAP
    // stream. The reporter already extracts assertion diagnostics, so expose
    // one bounded, path-redacted line per failed test.
    for (const record of suite.records ?? []) {
      if (!record.diagnostics?.length) continue;
      const detail = record.diagnostics[0]
        .replace(/[A-Za-z]:\\[^\s;,)]+|\/home\/runner\/[^\s;,)]+/g, '[path]')
        .slice(0, 400);
      console.error(`  ↳ ${record.name}: ${detail}`);
    }
    process.exit(1);
  }
  const dirs = dirAverages(parsed.files);
  console.log(`[coverage-gate] 全局行覆盖 ${parsed.all}% · 顶层目录：${Object.entries(dirs).map(([d, v]) => `${d} ${v}%`).join(' · ')}`);

  let base = null;
  if (existsSync(BASELINE_PATH)) {
    try {
      base = JSON.parse(readFileSync(BASELINE_PATH, 'utf8'));
    } catch (error) {
      console.error(`✖ coverage-gate：基线不是合法 JSON：${error.message}`);
      process.exit(1);
    }
    const invalid = validateCoverageBaseline(base);
    if (invalid !== null) {
      console.error(`✖ coverage-gate：基线结构非法：${invalid}`);
      process.exit(1);
    }
  }

  if (mode === '--update') {
    const doc = mergeCoverageBaseline(parsed, base);
    writeFileSync(BASELINE_PATH, JSON.stringify(doc, null, 2) + '\n');
    console.log(`[coverage-gate] 基线已铸/升 → ${BASELINE_PATH}（global ${doc.globalLine}% · skipped ${doc.skipped}）`);
    process.exit(0);
  }

  // --check（缺省）
  if (base === null) {
    console.error('✖ coverage-gate：基线缺席 —— 先 --update 铸基线（升基线须台账注记）');
    process.exit(1);
  }
  const violations = assessCoverage(parsed, base);
  if (violations.length > 0) {
    console.error('\n✖ 判据护法违例：');
    for (const v of violations) console.error(`  · ${v}`);
    console.error('\n✖ coverage-gate 失败：exit 1');
    process.exit(1);
  }
  console.log(`✔ 判据护法通过：覆盖棘轮（共同文件 ${commonCoveragePercent(parsed, base).toFixed(2)}% ≥ ${base.globalLine}%−${GLOBAL_DROP_PP}pp；当前全局 ${parsed.all}%）+ 跳过普查（${parsed.skipped} ≤ ${base.skipped ?? 0}）`);
}
