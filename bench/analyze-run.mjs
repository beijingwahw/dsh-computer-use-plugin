#!/usr/bin/env node
// bench/analyze-run.mjs — R1-7 实战优化回路的分析器 CLI:证据包 → 结构化分析报告(JSON+MD)+ 工单。
//
// 输入(二选一,自动识别):
//   · R1-4 drive-hardened 证据包目录 <out>/<suite>/(含 <task-id>/{hist,session-events,
//     journal-lines}.jsonl + receipt.json;开跑前自动先跑 R1-7 enrich-evidence 采集增强);
//   · battery.mjs 的 report.json(w2bench-report/1;results[].events 为 ev:call|result 形态,
//     无 per-task 目录 —— 增强与 journal 信号按缺席诚实降级)。
//
// 输出(写 <输入目录>/analysis/,--out 可改):
//   report.json   结构化全量(aggregate/patterns/compare/tickets/tasks)
//   report.md     人读版(失败归类表/跨任务模式/任务清单/工单)
//   tickets.json  工单清单(r17-ticket/1:现象/证据路径/疑似模块/优先级)—— 下一波优化的直接输入
//
// 基线固化(对齐 bench/baselines/ 既有机制):
//   首轮(无 <suite>.analysis.json 基线)自动把本轮 aggregate 存为基线;之后轮次自动
//   对比(共有任务同总体口径);--refresh-baseline 覆盖(旧基线归档 baselines/archive/)。
//
// ΑΝΒ-6(W-13,决策 D8)预期结局判读接线:
//   · drive 布局自动发现同目录 orchestrator-state.json(批跑终局:pass/fail/blocked)与
//     suite 任务表(--suite= 显式 > orchestrator-state.suiteFile > summary.suiteFile);
//   · suite expectedOutcome(planned-fail-canary/known-limitation)喂入视图 ⇒ analyzeCore
//     三态判读(canary-pass=正向证据/canary-violation=警讯/canary-fail=真失败;
//     limitation-blocked 单列不污染通过率/回归率);
//   · orchestrator-state 在案但无证据目录的任务(blocked 未执行)合成零证据视图入清单
//     —— 总表与编排器终局(如批3 23/2/1)可对账;两文件皆缺席 ⇒ 行为与 ΑΝΒ-6 前零变化。
//
// 确定性:同输入 ⇒ report.json/tickets.json 逐字节稳定(唯一例外:顶层 generatedAt 时戳)。
// 退出码:0 正常 · 2 用法错/无可分析任务 · 3 基线文件损坏(不静默丢弃,换 --refresh-baseline 重建)。
//
// 用法: node bench/analyze-run.mjs <suiteDir|report.json> [--out <dir>]
//         [--baseline <file>] [--refresh-baseline] [--no-save-baseline] [--no-enrich]
//         [--suite <file>] [--quiet]
//   或: node bench/analyze-run.mjs --osworld-summary=<summary/results.json> [options]
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { writeFile, mkdir, rename, copyFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  buildTaskView, aggregateViews, crossTaskPatterns, compareWithBaselineReport,
  buildTickets, renderReportMarkdown,
} from './analyzeCore.mjs';
import { enrichSuite } from './enrich-evidence.mjs';
import { loadOsworldSummary } from './osworldEvidence.mjs';
import { canonicalTaskSpecHash } from '../dist/benchScience.js';

const BENCH_DIR = fileURLToPath(new URL('./', import.meta.url));
const BASELINES_DIR = path.join(BENCH_DIR, 'baselines');
const ARCHIVE_DIR = path.join(BASELINES_DIR, 'archive');
const safeSeg = (id) => String(id).replace(/[^\w.-]/g, '_');
const TASK_SPEC_HASH = /^[a-f0-9]{64}$/;

function validateOptionalRunId(value, label) {
  if (value !== undefined && (typeof value !== 'string' || !value)) {
    throw new Error(`${label} runId must be a non-empty string`);
  }
}

function validateOptionalTaskSpecHash(value, label) {
  if (value !== undefined && (typeof value !== 'string' || !TASK_SPEC_HASH.test(value))) {
    throw new Error(`${label} taskSpecSha256 must be a lowercase 64-hex SHA-256`);
  }
}

// ─── 装载器:drive 证据包 → raw 视图材料 ───

function readJsonl(file) {
  if (!existsSync(file)) return [];
  const out = [];
  const lines = readFileSync(file, 'utf8').split('\n');
  for (let i = 0; i < lines.length; i++) {
    const text = lines[i].trim();
    if (!text) continue;
    let row;
    try { row = JSON.parse(text); } catch (error) {
      throw new Error(`${file} line ${i + 1} is not valid JSON: ${error.message}`);
    }
    if (!row || typeof row !== 'object' || Array.isArray(row)) {
      throw new Error(`${file} line ${i + 1} must contain an object`);
    }
    out.push(row);
  }
  return out;
}

function readEvidenceJson(file, fallback = null) {
  if (!existsSync(file)) return fallback;
  try { return JSON.parse(readFileSync(file, 'utf8')); }
  catch (error) { throw new Error(`${file} is not valid JSON: ${error.message}`); }
}

function readJson(file, fallback = null) {
  if (!existsSync(file)) return fallback;
  try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return fallback; }
}

// ─── ΑΝΒ-6: 预期结局元数据装载(suite 任务表 + orchestrator 终局) ───

/**
 * loadOutcomeMeta —— drive 布局的 ΑΝΒ-6 输入面(纯读,文件缺席诚实降级):
 *   · orchestrator-state.json(批跑终局):tasks[id].state(pass/fail/blocked)+
 *     seed.blockedBy(播种受阻原因 —— blocked 任务的唯一在案证据);
 *   · suite 任务表(--suite= 显式 > orch.suiteFile > summary.suiteFile,逐候选探盘):
 *     tasks[].expectedOutcome/outcomeNote(R5-3 §6.2 埋点)按 id 对齐;
 *   · 两者皆缺席 ⇒ {metaById/orchById 空表},调用方零变化。
 */
function loadOutcomeMeta(suiteDir, summary, cliSuite) {
  const orchFile = path.join(suiteDir, 'orchestrator-state.json');
  const orchExists = existsSync(orchFile);
  const orch = readEvidenceJson(orchFile, null);
  if (orchExists && (!orch || typeof orch !== 'object' || Array.isArray(orch))) {
    throw new Error(`${orchFile} must contain an object`);
  }
  if (orch && orch.suiteFile != null && typeof orch.suiteFile !== 'string') {
    throw new Error(`${orchFile} suiteFile must be a string`);
  }
  if (summary.suiteFile != null && typeof summary.suiteFile !== 'string') {
    throw new Error(`${path.join(suiteDir, 'summary.json')} suiteFile must be a string`);
  }
  if (orchExists && (!orch.tasks || typeof orch.tasks !== 'object' || Array.isArray(orch.tasks))) {
    throw new Error(`${orchFile} tasks must contain an object`);
  }
  const suiteCandidates = [cliSuite, orch?.suiteFile, summary?.suiteFile].filter((f) => typeof f === 'string' && f);
  let suite = null, suiteFileUsed = null;
  const seenSuiteCandidates = new Set();
  for (const f of suiteCandidates) {
    const resolved = path.resolve(f);
    if (seenSuiteCandidates.has(resolved)) continue;
    seenSuiteCandidates.add(resolved);
    if (!existsSync(f)) throw new Error(`declared suite file is missing: ${f}`);
    const cand = readEvidenceJson(f, null);
    if (!cand || typeof cand !== 'object' || Array.isArray(cand) || !Array.isArray(cand.tasks)) {
      throw new Error(`declared suite file must contain a tasks array: ${f}`);
    }
    suite = cand;
    suiteFileUsed = f;
    break;
  }
  const metaById = new Map(); // ΑΝΒ-6: expectedOutcome 元数据(只收合法值,未知宽容丢弃)
  for (const t of suite?.tasks ?? []) {
    if (!t || typeof t !== 'object' || Array.isArray(t) || typeof t.id !== 'string' || !t.id) {
      throw new Error(`declared suite contains an invalid task entry: ${suiteFileUsed}`);
    }
    if (metaById.has(t.id)) throw new Error(`suite task identity duplicated: ${t.id} in ${suiteFileUsed}`);
    metaById.set(t.id, {
      expectedOutcome: t.expectedOutcome ?? null,
      outcomeNote: typeof t.outcomeNote === 'string' ? t.outcomeNote : null,
      category: t.category ?? null,
      taskSpecSha256: canonicalTaskSpecHash(t),
    });
  }
  const orchById = new Map(); // ΑΝΒ-6: 编排器终局(state + 播种受阻原因)
  for (const [id, t] of Object.entries(orch?.tasks ?? {})) {
    if (!t || typeof t !== 'object' || Array.isArray(t)) {
      throw new Error(`${orchFile} tasks.${id} must contain an object`);
    }
    orchById.set(id, { state: typeof t.state === 'string' ? t.state : null, blockedBy: t.seed?.blockedBy ?? [] });
  }
  return {
    orchestratorFile: orchExists ? orchFile : null,
    suiteFile: suiteFileUsed,
    metaById, orchById,
  };
}

function loadDriveSuite(suiteDir, cliSuite = null) {
  const summary = readEvidenceJson(path.join(suiteDir, 'summary.json'), {});
  if (!summary || typeof summary !== 'object' || Array.isArray(summary)) {
    throw new Error(`${path.join(suiteDir, 'summary.json')} must contain an object`);
  }
  validateOptionalRunId(summary.runId, path.join(suiteDir, 'summary.json'));
  const hasTasks = Object.prototype.hasOwnProperty.call(summary, 'tasks');
  const hasTaskRecords = Object.prototype.hasOwnProperty.call(summary, 'taskRecords');
  if (hasTasks && hasTaskRecords) {
    throw new Error(`${path.join(suiteDir, 'summary.json')} must not declare both tasks and taskRecords`);
  }
  const taskRecords = hasTasks ? summary.tasks : hasTaskRecords ? summary.taskRecords : [];
  if (!Array.isArray(taskRecords) || taskRecords.some((record) => !record || typeof record !== 'object' ||
      Array.isArray(record) || typeof record.id !== 'string' || !record.id)) {
    throw new Error(`${path.join(suiteDir, 'summary.json')} tasks must contain valid task records`);
  }
  const skippedIds = summary.skippedIds ?? [];
  if (!Array.isArray(skippedIds) || skippedIds.some((id) => typeof id !== 'string' || !id)) {
    throw new Error(`${path.join(suiteDir, 'summary.json')} skippedIds must contain non-empty task ids`);
  }
  if (new Set(skippedIds).size !== skippedIds.length) {
    throw new Error(`${path.join(suiteDir, 'summary.json')} skippedIds contains duplicate task ids`);
  }
  const outcomeMeta = loadOutcomeMeta(suiteDir, summary, cliSuite);
  const taskIds = readdirSync(suiteDir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && existsSync(path.join(suiteDir, d.name, 'receipt.json')))
    .map((d) => d.name)
    .sort();
  const dirIds = new Set(taskIds);
  const recordByDir = new Map();
  const recordIds = new Set();
  for (const record of taskRecords) {
    if (recordIds.has(record.id)) {
      throw new Error(`summary task identity duplicated: ${record.id}`);
    }
    validateOptionalRunId(record.runId, `summary task ${record.id}`);
    validateOptionalTaskSpecHash(record.taskSpecSha256, `summary task ${record.id}`);
    const suiteHash = outcomeMeta.metaById.get(record.id)?.taskSpecSha256;
    if (record.taskSpecSha256 !== undefined && suiteHash !== undefined && record.taskSpecSha256 !== suiteHash) {
      throw new Error(`summary task ${record.id} taskSpecSha256 does not match declared suite task specification`);
    }
    if (summary.runId !== undefined && record.runId !== undefined && record.runId !== summary.runId) {
      throw new Error(`summary task ${record.id} runId does not match summary runId ${summary.runId}`);
    }
    recordIds.add(record.id);
    const dirName = safeSeg(record.id);
    const prior = recordByDir.get(dirName);
    if (prior && prior.id !== record.id) {
      throw new Error(`summary task identity collision: ${prior.id} and ${record.id} map to the same evidence directory ${dirName}`);
    }
    recordByDir.set(dirName, record);
    if (!dirIds.has(dirName)) {
      throw new Error(`summary task ${record.id} is missing receipt evidence: ${path.join(suiteDir, dirName, 'receipt.json')}`);
    }
  }
  const skippedSet = new Set(skippedIds);
  for (const id of skippedIds) {
    if (recordIds.has(id)) {
      throw new Error(`summary task ${id} is both executed and listed in skippedIds`);
    }
  }
  const loadReceiptRaw = (dirName) => {
    const td = path.join(suiteDir, dirName);
    const receiptFile = path.join(td, 'receipt.json');
    const receipt = readEvidenceJson(receiptFile, null);
    if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt)) {
      throw new Error(`${receiptFile} must contain an object`);
    }
    if (receipt.taskId !== undefined &&
        (typeof receipt.taskId !== 'string' || !receipt.taskId || safeSeg(receipt.taskId) !== dirName)) {
      throw new Error(`${receiptFile} taskId does not match its evidence directory ${dirName}`);
    }
    const summaryRecord = recordByDir.get(dirName);
    const mappedId = summaryRecord?.id;
    if (receipt.taskId === undefined && mappedId !== undefined && mappedId !== dirName) {
      throw new Error(`${receiptFile} must identify its raw taskId ${mappedId}; the safeSeg directory is ambiguous`);
    }
    const taskId = receipt.taskId ?? mappedId ?? dirName;
    if (mappedId !== undefined && mappedId !== taskId) {
      throw new Error(`${receiptFile} taskId does not match summary task ${mappedId} for evidence directory ${dirName}`);
    }
    validateOptionalRunId(receipt.runId, receiptFile);
    validateOptionalTaskSpecHash(receipt.taskSpecSha256, receiptFile);
    for (const expectedRunId of [summary.runId, summaryRecord?.runId]) {
      if (expectedRunId !== undefined && receipt.runId !== undefined && receipt.runId !== expectedRunId) {
        throw new Error(`${receiptFile} runId does not match summary runId ${expectedRunId}`);
      }
    }
    const suiteHash = outcomeMeta.metaById.get(taskId)?.taskSpecSha256;
    if (receipt.taskSpecSha256 !== undefined && suiteHash !== undefined && receipt.taskSpecSha256 !== suiteHash) {
      throw new Error(`${receiptFile} taskSpecSha256 does not match declared suite task specification`);
    }
    if (summaryRecord?.taskSpecSha256 !== undefined && receipt.taskSpecSha256 !== undefined &&
        summaryRecord.taskSpecSha256 !== receipt.taskSpecSha256) {
      throw new Error(`${receiptFile} taskSpecSha256 does not match summary task ${mappedId}`);
    }
    return {
      taskId,
      category: null,
      receipt,
      histRows: readJsonl(path.join(td, 'hist.jsonl')),
      events: readJsonl(path.join(td, 'session-events.jsonl')),
      journalRows: readJsonl(path.join(td, 'journal-lines.jsonl')),
      enriched: {
        vlmMeter: readEvidenceJson(path.join(td, 'vlm-meter.json')),
        retryChain: readEvidenceJson(path.join(td, 'retry-chain.json')),
        kernelSnapshot: readEvidenceJson(path.join(td, 'kernel-snapshot.json')),
        journalStats: readEvidenceJson(path.join(td, 'journal-stats.json')),
        frames: readEvidenceJson(path.join(td, 'frames', 'manifest.json')),
      },
      evidencePaths: {
        taskDir: dirName,
        receipt: `${dirName}/receipt.json`,
        hist: `${dirName}/hist.jsonl`,
        events: `${dirName}/session-events.jsonl`,
        journal: `${dirName}/journal-lines.jsonl`,
        vlmMeter: `${dirName}/vlm-meter.json`,
        retryChain: `${dirName}/retry-chain.json`,
        frames: `${dirName}/frames/`,
      },
    };
  };
  const applyOutcomeMeta = (raw, { includeOrchestrator = true } = {}) => {
    const m = outcomeMeta.metaById.get(raw.taskId);
    if (m) {
      raw.expectedOutcome = m.expectedOutcome;
      raw.outcomeNote = m.outcomeNote;
      if (!raw.category) raw.category = m.category ?? null;
    }
    const o = includeOrchestrator ? outcomeMeta.orchById.get(raw.taskId) : null;
    if (o) {
      raw.orchestratorState = o.state;
      if (o.state === 'blocked' && Array.isArray(o.blockedBy) && o.blockedBy.length > 0) raw.orchestratorBlockedBy = o.blockedBy;
    }
  };
  const raws = [...taskRecords].sort((a, b) => a.id.localeCompare(b.id)).map((record) => {
    const raw = loadReceiptRaw(safeSeg(record.id));
    raw.category = record.category ?? null;
    raw.taskSpecSha256 = record.taskSpecSha256
      ?? raw.receipt.taskSpecSha256
      ?? outcomeMeta.metaById.get(record.id)?.taskSpecSha256
      ?? null;
    raw.isRerun = !!record.rerunOf;
    applyOutcomeMeta(raw);
    return raw;
  });
  const synthesized = new Set();
  const synthesize = (id, { orchestrator = null, evidencePaths }) => {
    if (synthesized.has(id)) return;
    synthesized.add(id);
    const m = outcomeMeta.metaById.get(id);
    const raw = {
      taskId: id,
      category: m?.category ?? null,
      taskSpecSha256: m?.taskSpecSha256 ?? null,
      receipt: { pass: null, trajectoryPass: null },
      histRows: [], events: [], journalRows: [], enriched: null,
      evidencePaths,
      expectedOutcome: m?.expectedOutcome ?? null,
      outcomeNote: m?.outcomeNote ?? null,
    };
    if (orchestrator) {
      raw.orchestratorState = orchestrator.state;
      raw.orchestratorBlockedBy = Array.isArray(orchestrator.blockedBy) ? orchestrator.blockedBy : [];
    }
    raws.push(raw);
  };
  for (const id of [...skippedIds].sort()) {
    synthesize(id, { evidencePaths: { summary: 'summary.json' } });
  }
  const expectedIds = [...new Set([...outcomeMeta.metaById.keys(), ...outcomeMeta.orchById.keys()])].sort();
  for (const id of expectedIds) {
    if (recordIds.has(id) || skippedSet.has(id)) continue;
    synthesize(id, {
      orchestrator: outcomeMeta.orchById.get(id) ?? null,
      evidencePaths: outcomeMeta.orchById.has(id)
        ? { orchestrator: 'orchestrator-state.json' }
        : { suite: outcomeMeta.suiteFile },
    });
  }
  return {
    kind: 'drive',
    runId: summary.runId ?? path.basename(suiteDir),
    suiteName: summary.suiteName ?? path.basename(suiteDir),
    evidenceRoot: path.resolve(suiteDir),
    outcomeMeta: { orchestratorFile: outcomeMeta.orchestratorFile, suiteFile: outcomeMeta.suiteFile },
    raws,
  };
}

// ─── 装载器:battery report.json → raw 视图材料(rec 转写为 receipt 形) ───

function loadBatteryReport(reportFile) {
  const report = readJson(reportFile, null);
  if (!report || !Array.isArray(report.results)) return null;
  const primaryIds = new Set();
  const raws = report.results.map((rec) => {
    if (!rec || typeof rec !== 'object' || Array.isArray(rec) || typeof rec.id !== 'string' || !rec.id) {
      throw new Error(`battery report contains an invalid task record: ${reportFile}`);
    }
    if (!rec.rerunOf) {
      if (primaryIds.has(rec.id)) throw new Error(`battery primary task identity duplicated: ${rec.id}`);
      primaryIds.add(rec.id);
    }
    return {
      taskId: rec.id,
      taskSpecSha256: rec.taskSpecSha256 ?? null,
      category: rec.category ?? null,
      isRerun: !!rec.rerunOf,
      receipt: {
        pass: rec.pass,
        trajectoryPass: rec.trajectoryPass ?? null,
        failedExpectations: rec.failedExpectations ?? null,
        timedOut: rec.timedOut === true,
        waitedMs: rec.waitedMs ?? null,
        timeoutPlan: null,
        harnessError: rec.harnessError ?? null,
        interrupted: false,
        promptUncertain: false,
        retries: [],
        e2: rec.verify ? { present: true, result: rec.verify } : { present: false },
      },
      histRows: rec.events ?? [],
      events: [],
      journalRows: [],
      enriched: null,
      evidencePaths: { report: path.basename(reportFile) },
    };
  });
  return {
    kind: 'battery',
    runId: report.runId ?? path.basename(reportFile),
    suiteName: report.suiteFile ? path.basename(report.suiteFile).replace(/\.json$/, '') : 'battery',
    evidenceRoot: path.dirname(path.resolve(reportFile)),
    raws,
  };
}

// ─── 基线(既有 bench/baselines/ 机制对齐:suite 维度单文件 + archive 归档) ───

async function saveBaseline(file, { schema, runId, suiteName, aggregate }) {
  await mkdir(path.dirname(file), { recursive: true });
  if (existsSync(file)) {
    // 覆盖前归档(时间戳前缀,与 baselines/archive/ 既有形态一致)
    const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
    try {
      await mkdir(ARCHIVE_DIR, { recursive: true });
      await copyFile(file, path.join(ARCHIVE_DIR, `${stamp}-${path.basename(file)}`));
    } catch { /* 归档失败不阻断 */ }
  }
  const body = { schema, runId, suiteName, savedAt: new Date().toISOString(), aggregate };
  await writeFile(file + '.tmp', JSON.stringify(body, null, 1), 'utf8');
  await rename(file + '.tmp', file);
  return file;
}

// ─── CLI ───

function usage() {
  console.log(`用法: node bench/analyze-run.mjs <suiteDir|report.json> [options]
     node bench/analyze-run.mjs --osworld-summary=<summary/results.json> [options]
  --osworld-summary=<file> 导入 OSWorld 2.1 官方结果与轨迹(只读,不启动环境)
  --osworld-manifest=<file> 期望任务清单;拒绝缺失或清单外任务,不缩分母
  --out=<dir>             输出目录(缺省 <输入目录>/analysis/)
  --baseline=<file>       显式基线文件(缺省 bench/baselines/<suite>.analysis.json)
  --refresh-baseline      覆盖基线(旧档归档 baselines/archive/)
  --no-save-baseline      不固化基线(只分析)
  --no-enrich             跳过采集增强(drive 布局默认前置 enrich-evidence)
  --suite=<file>          ΑΝΒ-6 显式 suite 任务表(expectedOutcome 判读输入;
                          缺省自动发现:orchestrator-state.suiteFile > summary.suiteFile)
  --quiet                 少打印
退出码 0/2/3(3=基线损坏 —— --refresh-baseline 重建)`);
}

function parseArgs(argv) {
  const opts = { input: null, osworldSummary: null, osworldManifest: null, out: null, baseline: null, suite: null, refreshBaseline: false, saveBaseline: true, enrich: true, quiet: false, help: false };
  for (const a of argv) {
    if (a === '--refresh-baseline') opts.refreshBaseline = true;
    else if (a === '--no-save-baseline') opts.saveBaseline = false;
    else if (a === '--no-enrich') opts.enrich = false;
    else if (a === '--quiet') opts.quiet = true;
    else if (a === '--help' || a === '-h') opts.help = true;
    else if (a.startsWith('--out=')) opts.out = a.slice(6);
    else if (a.startsWith('--baseline=')) opts.baseline = a.slice(11);
    else if (a.startsWith('--suite=')) {
      const suiteFile = a.slice(8);
      if (!suiteFile) { console.error('--suite requires a non-empty file path'); process.exit(2); }
      opts.suite = suiteFile;
    }
    else if (a.startsWith('--osworld-summary=')) opts.osworldSummary = a.slice(18);
    else if (a.startsWith('--osworld-manifest=')) opts.osworldManifest = a.slice(19);
    else if (a.startsWith('--')) { usage(); process.exit(2); }
    else opts.input = a;
  }
  return opts;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help || (!opts.input && !opts.osworldSummary) || (opts.input && opts.osworldSummary)
      || (opts.osworldManifest !== null && !opts.osworldSummary)) {
    usage(); process.exit(opts.help ? 0 : 2);
  }
  const inputPath = opts.osworldSummary ?? opts.input;
  if (!existsSync(inputPath)) { console.error(`输入不存在: ${inputPath}`); process.exit(2); }

  // 输入识别 + 装载
  const isBattery = !opts.osworldSummary && opts.input.endsWith('.json');
  let loaded = null;
  if (opts.osworldSummary) {
    loaded = loadOsworldSummary(opts.osworldSummary, opts.osworldManifest === null ? {} : { manifestFile: opts.osworldManifest });
  } else if (isBattery) {
    loaded = loadBatteryReport(opts.input);
    if (!loaded) { console.error(`不是 w2bench-report 形态(缺 results[]): ${opts.input}`); process.exit(2); }
  } else {
    // drive 布局:先采集增强(幂等;--no-enrich 跳过 —— 增强件缺席时信号诚实降级)
    if (opts.enrich) await enrichSuite(opts.input, { quiet: opts.quiet });
    loaded = loadDriveSuite(opts.input, opts.suite); // ΑΝΒ-6: suite 元数据/orchestrator 终局随装载
    if (loaded.raws.length === 0) { console.error(`未发现可分析任务: drive 任务全集为空(需 summary.tasks/taskRecords、skippedIds、suite 或 orchestrator 任务身份): ${opts.input}`); process.exit(2); }
  }
  if (loaded.raws.length === 0) { console.error('无可分析任务'); process.exit(2); }

  // 视图构建(纯变换;rerun 标记透传到聚合过滤)
  const views = loaded.raws.map((raw) => {
    const v = buildTaskView(raw);
    v.isRerun = !!raw.isRerun;
    return v;
  });
  if (!views.some((v) => !v.isRerun)) {
    console.error('无可分析任务:输入仅含复跑记录');
    process.exit(2);
  }
  const aggregate = aggregateViews(views);
  const patterns = crossTaskPatterns(views);

  // 基线:缺省 bench/baselines/<suite>.analysis.json;首轮固化,之后对比
  const baselineFile = opts.baseline ?? path.join(BASELINES_DIR, `${safeSeg(loaded.suiteName)}.analysis.json`);
  const baseline = opts.refreshBaseline ? null : readJson(baselineFile, null);
  if (existsSync(baselineFile) && !opts.refreshBaseline && (!baseline || !baseline.aggregate
      || !Array.isArray(baseline.aggregate.tasksSummary))) {
    console.error(`基线损坏(无 aggregate 域): ${baselineFile} —— 用 --refresh-baseline 重建,不静默丢弃`);
    process.exit(3);
  }
  if (loaded.kind === 'battery' && aggregate.tasksSummary.some((task) =>
    typeof task.taskSpecSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(task.taskSpecSha256))) {
    console.error('battery 分析报告缺 taskSpecSha256 —— 拒绝生成可跨实验配对的基线(请重跑 battery 后再分析)');
    process.exit(3);
  }
  const compare = baseline ? compareWithBaselineReport(aggregate, baseline) : null;

  const tickets = buildTickets({ views: views.filter((v) => !v.isRerun), aggregate, patterns, compare, evidenceRoot: '' });
  const analysis = {
    schema: 'r17-analysis-report/1',
    generatedBy: 'R1-7 analyze-run(证据采集→缺陷分析→优化工单 回路)',
    generatedAt: new Date().toISOString(), // 确定性例外:唯一时戳字段
    input: {
      path: path.resolve(inputPath), kind: loaded.kind, suiteName: loaded.suiteName,
      runId: loaded.runId, provenance: loaded.provenance ?? null,
      ...(loaded.expectedTaskCount === undefined ? {} : {
        expectedTaskCount: loaded.expectedTaskCount,
        expectedManifestSha256: loaded.expectedManifestSha256,
      }),
    },
    evidenceRoot: loaded.evidenceRoot,
    // ΑΝΒ-6: 判读输入面溯源(orchestrator-state/suite 任务表的实际命中文件;缺席 null)
    outcomeMeta: loaded.outcomeMeta ?? null,
    aggregate, patterns,
    baseline: { file: baselineFile, existed: !!baseline, refreshed: opts.refreshBaseline, savedThisRun: false },
    compare,
    tickets,
    taskViews: views.filter((v) => !v.isRerun).map((v) => ({
      taskId: v.taskId, taskSpecSha256: v.taskSpecSha256 ?? null,
      category: v.category, pass: v.pass, failureCategory: v.failureCategory,
      ...(v.taskIdentity ? { taskIdentity: v.taskIdentity } : {}),
      steps: v.steps, toolCalls: v.toolCalls,
      ...(Number.isFinite(v.officialScore) ? {
        actions: v.actions,
        officialScore: v.officialScore,
        officialStatus: v.officialStatus,
        evaluationChannel: v.evaluationChannel,
        askUserCount: v.askUserCount,
        evidenceHashes: v.evidenceHashes,
        e2: v.e2,
      } : {}),
      timedOut: v.timedOut, waitedMs: v.waitedMs,
      effectiveTimeoutMs: v.effectiveTimeoutMs, toolErrors: v.toolErrors, turnErrors: v.turnErrors,
      maxConsecutiveRepeat: v.maxConsecutiveRepeat,
      vlm: v.vlm, journal: v.journal, rpc: v.rpc, retryChain: v.retryChain,
      guardBlocked: v.guardBlocked, approvalDeadlock: v.approvalDeadlock,
      harnessError: v.harnessError, promptUncertain: v.promptUncertain,
      failedExpectations: v.failedExpectations,
      // ΑΝΒ-6: 三态判读随行(canary-pass/violation/fail · limitation-blocked;无元数据 null)
      expectedOutcome: v.expectedOutcome ?? null,
      outcomeVerdict: v.outcomeVerdict ?? null,
      outcomeReason: v.outcomeReason ?? null,
      orchestratorState: v.orchestratorState ?? null,
      orchestratorBlockedBy: v.orchestratorBlockedBy ?? null,
      kernel: v.kernel, frames: v.frames, evidencePaths: v.evidencePaths,
    })),
  };

  // 基线固化(首轮 or --refresh-baseline;--no-save-baseline 只读不写)
  if (opts.saveBaseline && (!baseline || opts.refreshBaseline)) {
    if (loaded.kind === 'drive' && aggregate.tasksSummary.some((task) =>
      typeof task.taskSpecSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(task.taskSpecSha256))) {
      console.error('drive 分析报告缺 taskSpecSha256 —— 拒绝固化无法跨实验配对的基线(请重跑 drive 后再分析)');
      process.exit(3);
    }
    await saveBaseline(baselineFile, { schema: 'r17-analysis-baseline/1', runId: loaded.runId, suiteName: loaded.suiteName, aggregate });
    analysis.baseline.savedThisRun = true;
  }

  // 落盘:<输入目录>/analysis/{report.json,report.md,tickets.json}
  const outDir = opts.out ?? ((isBattery || opts.osworldSummary)
    ? path.join(path.dirname(path.resolve(inputPath)), 'analysis')
    : path.join(opts.input, 'analysis'));
  await mkdir(outDir, { recursive: true });
  const md = renderReportMarkdown({
    runId: loaded.runId, suiteName: loaded.suiteName, aggregate, patterns, compare, tickets,
    // ΑΝΒ-6: 三态区分(此前 --no-enrich 的 drive 输入被误标 battery)
    enrichStats: loaded.kind === 'osworld' ? 'OSWorld 官方结果导入 —— 仅校验产物,不启动环境;release/provenance 未独立证明'
      : loaded.kind !== 'drive' ? 'battery 报告输入 —— journal/VLM 计量信号按缺席降级'
        : opts.enrich ? 'vlm-meter/retry-chain/kernel-snapshot/journal-stats/frames 已前置补齐(enrich-evidence)'
          : 'drive 输入(--no-enrich:增强件按盘上现状消费,缺席诚实降级)',
  });
  await writeFile(path.join(outDir, 'report.json'), JSON.stringify(analysis, null, 1), 'utf8');
  await writeFile(path.join(outDir, 'report.md'), md, 'utf8');
  await writeFile(path.join(outDir, 'tickets.json'), JSON.stringify({
    schema: 'r17-tickets/1', generatedAt: analysis.generatedAt,
    evidenceRoot: loaded.evidenceRoot, sourceRun: loaded.runId, suite: loaded.suiteName,
    tickets,
  }, null, 1), 'utf8');

  // 控制台摘要
  console.log(`R1-7 analyze: ${loaded.runId}(${loaded.kind}) 任务=${aggregate.tasks} 通过=${aggregate.pass}(${Math.round((aggregate.passRate ?? 0) * 1000) / 10}%)`);
  const fbj = JSON.stringify(aggregate.failuresByCategory);
  console.log(`  失败归类: ${fbj === '{}' ? '无失败' : fbj}`);
  if (aggregate.scoreSummary) {
    const s = aggregate.scoreSummary;
    console.log(`  官方均分: ${s.mean} · n=${s.count} min=${s.min} max=${s.max} 部分分=${s.partial}`);
  }
  // ΑΝΒ-6: 金丝雀/limitation 分列汇报(purePassRate 不与 canary 混算)
  const cc = aggregate.canaryCoverage, lm = aggregate.limitations;
  if ((cc?.tasks ?? 0) + (lm?.count ?? 0) > 0) {
    console.log(`  纯通过率: ${aggregate.purePass}/${aggregate.pureTasks}(${Math.round((aggregate.purePassRate ?? 0) * 1000) / 10}%)` +
      ` · 金丝雀: 执行${cc.executed}/过${cc.passed}/违例${cc.violations}/真败${cc.realFails}` +
      ` · limitation: ${lm.count}(未执行${lm.notRun})`);
    if (aggregate.orchestratorFinal) {
      const o = aggregate.orchestratorFinal;
      console.log(`  orchestrator 终局对账: pass=${o.pass} fail=${o.fail} blocked=${o.blocked}`);
    }
  }
  if (compare) console.log(`  基线对比: 共有${compare.sharedTasks} Δ=${compare.passRateDelta} 回归=[${compare.regressed.join(',') || '-'}] 改善=[${compare.improved.join(',') || '-'}]`);
  console.log(`  工单: ${tickets.length} 条(P0=${tickets.filter((t) => t.priority === 'P0').length} P1=${tickets.filter((t) => t.priority === 'P1').length} P2=${tickets.filter((t) => t.priority === 'P2').length})`);
  console.log(`  报告: ${path.join(outDir, 'report.md')}`);
  console.log(`  工单: ${path.join(outDir, 'tickets.json')}`);
  if (analysis.baseline.savedThisRun) console.log(`  基线已固化: ${baselineFile}`);
}

const invoked = process.argv[1] ? pathToFileURL(path.resolve(process.argv[1])).href : null;
if (invoked && import.meta.url === invoked) {
  main().catch((e) => { console.error('ANALYZE ERROR:', e); process.exit(1); });
}
