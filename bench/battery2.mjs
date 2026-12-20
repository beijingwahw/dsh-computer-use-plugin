#!/usr/bin/env node
// battery2.mjs —— Π 纪元（Π-1 电池 v2 · M1 基-1）：任务矩阵执行器·科学化。
//
// 与 battery.mjs（v1，保留为快速冒烟）的三处分野：
//   ① 多轮多种子：每任务 --runs 轮独立会话（隔离上下文），报告 Wilson 区间；
//   ② 判分升格：legacy expect（正则）自动转类型化锚点；v2 任务可用
//      anchors[]（tool_call / result_contains / no_turn_error / tool_absent）
//      + checkpoints[]（过程级 partial 得分）——「调用了工具」≠「做对了事」；
//   ③ 平局诚实：套件级均值报 BCa bootstrap 置信区间；两轮对比
//      （--compare 两个结果文件）走配对 BCa，CI 跨零 ⇒ statistical-tie。
// 效率仪表（Π-2 钩子）：每轮记录 toolCalls 数 / waitedMs / turnErrors —— 与
// 成功率同表呈现（步数降而成功率不降才算赢）。
//
// 用法：
//   node --import ./test/register.mjs bench/battery2.mjs <suite.json> \
//        [--runs 3] [--model glm-4.5v] [--provider zai-coding-cn] \
//        [--base http://127.0.0.1:3080/api/] [--out D:/dsh3/test-runs/results] [--concurrent 1]
//   node --import ./test/register.mjs bench/battery2.mjs --compare <a.json> <b.json>
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, basename } from 'node:path';
import {
  judgeRun, aggregateTask, bcaBootstrap, compareExperimentArms,
  buildExperimentManifest, legacyExpectToAnchors, trajectoryScoreFromEvents,
} from '../dist/benchScience.js';
import { config } from './config.mjs'; // ΑΩ-R30/D-G58:机器相关缺省单源（DSH_BENCH_* env 可覆盖）

const args = process.argv.slice(2);
if (args[0] === '--compare') {
  const [a, b] = args.slice(1);
  const ra = JSON.parse(readFileSync(a, 'utf8'));
  const rb = JSON.parse(readFileSync(b, 'utf8'));
  let cmp;
  try {
    cmp = compareExperimentArms(ra, rb, { nBoot: 5000, seed: 20260925 });
  } catch (error) {
    console.error(`PAIRED COMPARISON REFUSED: ${error.message}`);
    process.exit(1);
  }
  console.log(`\n==== PAIRED BCa COMPARISON (${basename(a)} vs ${basename(b)}) ====`);
  console.log(JSON.stringify(cmp, null, 1));
  if (cmp.verdict === 'statistical-tie') {
    console.log('HONESTY NOTE: CI crosses zero — this is a STATISTICAL TIE. Do not report it as a win.');
  }
  process.exit(0);
}

const suiteFile = args.find(a => !a.startsWith('--'));
const opt = (name, dflt) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : dflt;
};
const positiveInt = (name, dflt) => {
  const raw = opt(name, String(dflt));
  if (!/^[1-9]\d*$/.test(raw) || !Number.isSafeInteger(Number(raw))) {
    console.error(`[battery2] --${name} 必须是正安全整数`);
    process.exit(1);
  }
  return Number(raw);
};
const RUNS = positiveInt('runs', 3);
const BASE = opt('base', config.apiBase); // ΑΩ-R30/D-G58:端点缺省单源（--base 仍优先）
const MODEL = { provider: opt('provider', config.modelSelector.provider), model: opt('model', config.modelSelector.model) }; // ΑΩ-R30/D-G58:模型缺省单源
const OUT_DIR = opt('out', config.resultsDir); // ΑΩ-R30/D-G58:结果根缺省单源（D: 缺省=fail-fast tripwire，--out 仍优先）
const CONCURRENT = positiveInt('concurrent', 1);

if (!suiteFile) {
  console.error('usage: battery2.mjs <suite.json> [--runs 3] [--model M] [--base URL] [--out DIR]');
  process.exit(1);
}
const suite = JSON.parse(readFileSync(suiteFile, 'utf8'));
// 套件 schema 校验（加载层拒绝带病上线 —— 沙箱引擎同款分层契约）
for (const t of suite) {
  if (!t.id || typeof t.prompt !== 'string' || (!t.expect && !t.anchors)) {
    console.error(`[battery2] task ${t.id ?? '(no id)'} lacks id/prompt/(expect|anchors) — refusing to run a broken suite`);
    process.exit(1);
  }
}
const ARM = {
  ...MODEL,
  policy: process.env.DSH_BENCH_POLICY ?? 'battery2-default',
  commit: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(),
  seed: process.env.DSH_BENCH_SEED ?? '20260925',
};
const EXPERIMENT_MANIFEST = buildExperimentManifest(suite, ARM);

async function rpc(method, payload) {
  const r = await fetch(BASE + method, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ type: 'client-request', rpcId: crypto.randomUUID(), method, payload }),
  });
  if (!r.ok) throw new Error(`HTTP ${r.status} on ${method}`);
  const j = await r.json();
  if (!j.result?.ok) throw new Error(`rpc ${method}: ${JSON.stringify(j.result).slice(0, 300)}`);
  return j.result.value;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitDone(sessionId, timeoutMs = 420000) {
  await sleep(2000);
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    try {
      const v = await rpc('session.list', {});
      const s = v.items.find((i) => i.sessionId === sessionId);
      if (s && !s.running) return { ok: true, waitedMs: Date.now() - t0 };
    } catch { /* transient */ }
    await sleep(3000);
  }
  await rpc('session.cancel', { sessionId }).catch(() => {});
  return { ok: false, waitedMs: Date.now() - t0 };
}

function compact(history) {
  const calls = new Map();
  const out = [];
  const resultTexts = [];
  for (const entry of history.events) {
    const e = entry.event;
    if (!e?.type) continue;
    if (e.type === 'tool/call') {
      calls.set(e.data.callId, { name: e.data.name, args: e.data.arguments });
      out.push({ ev: 'call', name: e.data.name, args: String(e.data.arguments).slice(0, 300) });
    } else if (e.type === 'tool/result') {
      const c = e.data.message?.content?.[0];
      const text = c?.content?.map((p) => p.text || '').join('\n') ?? '';
      out.push({
        ev: 'result', name: calls.get(c?.toolCallId)?.name ?? '?',
        isError: !!c?.isError,
        text: text.length > 1600 ? text.slice(0, 1600) + '…' : text,
      });
      resultTexts.push(text);
    } else if (e.type === 'assistant/message') {
      const text = (e.data?.content ?? []).map((p) => p.text || '').join('');
      if (text.trim()) out.push({ ev: 'assistant', text: text.slice(0, 1200) });
    } else if (e.type === 'turn/end' && e.data?.reason?.kind === 'error') {
      out.push({ ev: 'turn_error', error: JSON.stringify(e.data.reason.error).slice(0, 300) });
    }
  }
  return { events: out, resultTexts };
}

async function runOnce(t, runIdx, manifest) {
  const spec = manifest.tasks.find(item => item.id === t.id);
  const rec = {
    id: t.id, category: t.category, run: runIdx,
    taskSpecSha256: spec.specSha256, seed: manifest.arm.seed,
    prompt: t.prompt.slice(0, 120), startedAt: new Date().toISOString(),
  };
  try {
    const s = await rpc('session.create', {});
    rec.sessionId = s.sessionId;
    await rpc('session.selectModel', { sessionId: s.sessionId, ...MODEL });
    await rpc('session.prompt', {
      sessionId: s.sessionId, mode: 'queue',
      content: [{ type: 'text', text: t.prompt }], clientTimeZone: 'Asia/Shanghai',
    });
    const w = await waitDone(s.sessionId, t.timeoutMs ?? 420000);
    rec.timedOut = !w.ok;
    rec.waitedMs = w.waitedMs;
    const h = await rpc('session.history', { sessionId: s.sessionId });
    const { events, resultTexts } = compact(h);
    rec.events = events;
    rec.toolCalls = events.filter((e) => e.ev === 'call').map((e) => e.name);
    rec.toolCallCount = rec.toolCalls.length;      // Π-2 效率仪表：步数
    rec.toolErrors = events.filter((e) => e.ev === 'result' && e.isError).length;
    rec.turnErrors = events.filter((e) => e.ev === 'turn_error').length;
    // 基-6（因果对接）：同一台仪器度量 —— verifierEnsemble 轨迹分与 noop 率
    const traj = trajectoryScoreFromEvents(events);
    rec.trajectoryScore = traj.score;
    rec.noopRate = traj.components.effectRate !== null ? traj.components.noopRate : null;
    // Π-1 判分：类型化锚点 + checkpoint partial（benchScience 纯函数单源）
    const verdict = judgeRun(t, {
      hay: JSON.stringify(events),
      toolCalls: rec.toolCalls,
      resultTexts,
      turnErrors: rec.turnErrors,
    });
    Object.assign(rec, verdict);
  } catch (e) {
    rec.harnessError = e.message;
    rec.pass = false;
    rec.score = 0;
  }
  rec.finishedAt = new Date().toISOString();
  return rec;
}

async function runTaskPool(tasks, runIdx, results, manifest) {
  const queue = [...tasks];
  const workers = Array.from({ length: CONCURRENT }, async () => {
    while (queue.length) {
      const t = queue.shift();
      const rec = await runOnce(t, runIdx, manifest);
      results.push(rec);
      const status = rec.pass ? 'PASS' : rec.pass === false ? 'FAIL' : '?';
      console.log(`[r${runIdx + 1}] ${status} ${t.category}/${t.id} score=${rec.score?.toFixed(2)} ` +
        `tools=${rec.toolCallCount ?? '-'} waited=${Math.round((rec.waitedMs ?? 0) / 1000)}s`);
    }
  });
  await Promise.all(workers);
}

async function main() {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const outDir = join(OUT_DIR, `battery2-${basename(suiteFile, '.json')}-${stamp}`);
  mkdirSync(outDir, { recursive: true });
  const results = [];
  for (let r = 0; r < RUNS; r++) {
    await runTaskPool(suite, r, results, EXPERIMENT_MANIFEST);
    // 崩溃韧性：每轮落盘 partial（旧电池的战地纪律保留）
    writeFileSync(join(outDir, `round-${r + 1}.json`), JSON.stringify(results.filter(x => x.run === r), null, 1));
    await sleep(1500);
  }

  // ── 聚合：单任务 Wilson + 套件 BCa + 效率同表（Π-1/Π-2 的报告面）──
  const taskReports = suite.map((t) => {
    const runs = results.filter(x => x.id === t.id);
    const aggregate = aggregateTask(runs.map(x => ({ pass: !!x.pass, score: x.score ?? 0 })));
    return {
      id: t.id, category: t.category, aggregate,
      anchors: (t.anchors ?? legacyExpectToAnchors(t.expect ?? [])).length,
      checkpoints: t.checkpoints?.length ?? 0,
      efficiency: {
        meanToolCalls: runs.length ? runs.reduce((s, x) => s + (x.toolCallCount ?? 0), 0) / runs.length : null,
        meanWaitedMs: runs.length ? runs.reduce((s, x) => s + (x.waitedMs ?? 0), 0) / runs.length : null,
        turnErrors: runs.reduce((s, x) => s + (x.turnErrors ?? 0), 0),
        timedOut: runs.filter(x => x.timedOut).length,
        // 基-6：轨迹合奏分与 noop 率（与插件侧 self_diagnose 同一台仪器）
        meanTrajectoryScore: runs.some(x => x.trajectoryScore != null)
          ? runs.filter(x => x.trajectoryScore != null).reduce((s, x) => s + x.trajectoryScore, 0)
            / runs.filter(x => x.trajectoryScore != null).length
          : null,
        meanNoopRate: runs.some(x => x.noopRate != null)
          ? runs.filter(x => x.noopRate != null).reduce((s, x) => s + x.noopRate, 0)
            / runs.filter(x => x.noopRate != null).length
          : null,
      },
    };
  });
  const suiteScores = taskReports.map(t => t.aggregate.meanScore);
  const suiteBca = bcaBootstrap(suiteScores, xs => xs.reduce((s, v) => s + v, 0) / Math.max(1, xs.length), { nBoot: 5000, seed: 20260925 });
  const overall = {
    suite: basename(suiteFile), runs: RUNS, model: MODEL.model, stamp,
    experimentManifest: EXPERIMENT_MANIFEST,
    tasks: taskReports,
    suiteLevel: {
      meanScore: suiteBca.estimate,
      bca95: [suiteBca.low, suiteBca.high],
      passRate: results.length ? results.filter(x => x.pass).length / results.length : 0,
      judgedRounds: results.length,
      unknownRuns: results.filter(x => x.harnessError).length,
    },
    honesty: {
      note: 'suite-level mean with BCa 95% CI; single-run differences inside the CI are noise — report ties as ties',
      ciWidth: Number((suiteBca.high - suiteBca.low).toFixed(3)),
    },
  };
  const finalPath = join(outDir, 'final.json');
  writeFileSync(finalPath, JSON.stringify({ overall, results }, null, 1));
  console.log('\n==== BATTERY v2 SUMMARY ====');
  for (const t of taskReports) {
    const w = t.aggregate;
    console.log(`${t.id}: rate=${w.rate.toFixed(2)} wilson95=[${w.low.toFixed(2)}, ${w.high.toFixed(2)}] ` +
      `score=${w.meanScore.toFixed(2)} agreement=${w.agreement.toFixed(2)} tools≈${t.efficiency.meanToolCalls ?? '-'} ` +
      `traj=${t.efficiency.meanTrajectoryScore?.toFixed(2) ?? '-'} noop=${t.efficiency.meanNoopRate?.toFixed(2) ?? '-'}`);
  }
  console.log(`SUITE: mean=${overall.suiteLevel.meanScore.toFixed(3)} ` +
    `BCa95=[${overall.suiteLevel.bca95[0].toFixed(3)}, ${overall.suiteLevel.bca95[1].toFixed(3)}] ` +
    `(CI width ${overall.honesty.ciWidth}) passRate=${overall.suiteLevel.passRate.toFixed(3)}`);
  console.log(`report: ${finalPath}`);
}

main().catch((e) => { console.error('BATTERY2 ERROR:', e); process.exit(1); });
