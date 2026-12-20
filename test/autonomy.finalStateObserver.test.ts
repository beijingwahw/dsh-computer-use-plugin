import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, truncateSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import sharp from 'sharp';
import type { Config } from '../src/config.ts';
import { resetGlmClient } from '../src/vlm/index.ts';
import { system } from '../src/system.ts';
import { createAutonomousRunTool, type AutonomousRunDeps } from '../src/tools/autonomousRun.ts';
import { createAutonomyResumeTool } from '../src/tools/autonomyResume.ts';
import { PilotStore } from '../src/autonomy/pilotStore.ts';
import { resolveFinalStateObserver, validateFinalStateObservation } from '../src/autonomy/finalStateObserver.ts';
import type { FinalStateObservation } from '../src/autonomy/runtime.deps.ts';
import { buildAllTools } from '../src/tools/index.ts';

const GOAL = '打开门';
const CRITERION = '开门标牌';
const PNG = await sharp({
  create: { width: 64, height: 64, channels: 3, background: { r: 127, g: 127, b: 127 } },
}).png().toBuffer();

type ToolLike = { execute(args: unknown, context: unknown): Promise<unknown> };
async function runTool(tool: ToolLike, args: unknown): Promise<any> {
  return JSON.parse(String(await tool.execute(args, undefined)));
}

function config(over: Record<string, unknown> = {}): Config {
  return {
    autonomyEnabled: true,
    autonomyMaxSteps: 2,
    autonomyTimeBudgetSec: 300,
    autonomyAllowTiers: 'benign',
    autonomyVlmWhenUncertain: false,
    autonomyForbiddenKeywords: '',
    autonomyTracePath: over.autonomyTracePath ?? join(tempDir(), 'trace.jsonl'),
    ...over,
  } as Config;
}

function tokenFrom(out: any): string {
  const token = out.state_anchor.resume_token ?? String(out.state_anchor.error).match(/resume_token: (AUTO-[0-9a-f]+)/)?.[1];
  assert.equal(typeof token, 'string', JSON.stringify(out));
  return token;
}

function assertBlocked(out: any, trace: string, evidence: RegExp): void {
  assert.equal(out.status, 'FAILED', JSON.stringify(out));
  assert.match(out.state_anchor.error, evidence);
  const record = new PilotStore(trace).load(tokenFrom(out));
  assert.ok(record);
  assert.equal(record.phase, 'blocked');
  assert.equal(record.criteriaStatus[0]!.status, 'unverified');
}

function deps(readWords: AutonomousRunDeps['readWords'] = async () => [{
  label: CRITERION,
  bbox: { x0: 10, y0: 10, x1: 120, y1: 40 },
  confidence: 0.99,
}]): AutonomousRunDeps {
  return {
    capture: async () => PNG,
    readWords,
    groundVlm: async () => [],
    now: (() => { let t = 1_000; return () => (t += 50); })(),
    sleep: async () => {},
  };
}

const ENV_KEYS = ['GLM_API_KEY', 'ZHIPUAI_API_KEY', 'ZAI_API_KEY', 'GLM_BASE_URL', 'GLM_VLM_MODEL', 'DSH_FINAL_STATE_ENV_PROBE'];
let savedEnv: Array<[string, string | undefined]>;
let savedSystem: Record<string, unknown>;
let dirs: string[];

beforeEach(() => {
  savedEnv = ENV_KEYS.map(key => [key, process.env[key]]);
  for (const key of ENV_KEYS) delete process.env[key];
  resetGlmClient();
  savedSystem = {};
  const host = system as unknown as Record<string, unknown>;
  const inert: Record<string, unknown> = {
    getScreenSize: async () => ({ width: 1920, height: 1080 }),
    clickMouse: async () => {},
    typeText: async () => {},
    scroll: async () => {},
    pressHotkey: async () => {},
    dragMouse: async () => {},
  };
  for (const [key, value] of Object.entries(inert)) {
    savedSystem[key] = host[key];
    host[key] = value;
  }
  dirs = [];
});

afterEach(() => {
  const host = system as unknown as Record<string, unknown>;
  for (const [key, value] of Object.entries(savedSystem)) host[key] = value;
  for (const [key, value] of savedEnv) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  resetGlmClient();
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-final-observer-'));
  dirs.push(dir);
  return dir;
}

function checksFile(checks: unknown[], goal = GOAL, successCriteria = [CRITERION]): string {
  const file = join(tempDir(), 'checks.json');
  writeFileSync(file, JSON.stringify({ version: 1, tasks: [{ goal, successCriteria, checks }] }));
  return file;
}

function envSystemDeps(readEnv: (name: string) => string | undefined): Parameters<typeof resolveFinalStateObserver>[2] {
  return { platform: 'linux', readEnv } as unknown as Parameters<typeof resolveFinalStateObserver>[2];
}

test('生产 autonomous_run 接受 OSWorld 2.0 规模的 32 条判据并由独立终局观察同时核验', async () => {
  const output = join(tempDir(), 'long-horizon.txt');
  writeFileSync(output, 'ready');
  const criteria = Array.from({ length: 32 }, (_, index) => `检查点-${index + 1}`);
  const file = checksFile([{ kind: 'fileExists', path: output }], GOAL, criteria);
  const tool = createAutonomousRunTool(
    config({ finalStateChecksPath: file }),
    deps(async () => criteria.map((label, index) => ({
      label,
      bbox: { x0: 10 + index, y0: 10, x1: 120 + index, y1: 40 },
      confidence: 0.99,
    }))),
  );
  const out = await runTool(tool, {
    goal: GOAL,
    success_criteria: criteria,
    max_steps: 1,
    final_state_observation: { status: 'pass' },
    final_state_checks: [{ kind: 'fileExists', path: 'C:/forged.txt' }],
  });
  assert.equal(out.status, 'SUCCESS', JSON.stringify(out));
  assert.equal(out.state_anchor.phase, 'achieved');
  assert.equal(out.state_anchor.criteria.total, 32);
  assert.equal(out.state_anchor.criteria.met, 32);
});

test('finalStateObserver 全量求值顶层检查点并报告严格部分分，错误不冒充失败', async () => {
  const dir = tempDir();
  const present = join(dir, 'present.txt');
  const missing = join(dir, 'missing.txt');
  const file = checksFile([
    { kind: 'fileExists', path: present },
    { kind: 'fileExists', path: missing },
    { kind: 'allOf', checks: [
      { kind: 'fileExists', path: present },
      { kind: 'fileContains', path: present, text: 'absent-text' },
    ] },
  ]);
  writeFileSync(present, 'ready');
  const observer = resolveFinalStateObserver(config({ finalStateChecksPath: file }), undefined)!;
  const result = await observer(request([CRITERION]));
  assert.equal(result.status, 'fail');
  assert.deepEqual(result.checkpoints?.map(check => check.status), ['pass', 'fail', 'fail']);
  assert.equal(result.partialScore?.passed, 1);
  assert.equal(result.partialScore?.total, 3);
  assert.equal(result.partialScore?.score, 1 / 3);

  const invalidObserver = resolveFinalStateObserver(config({
    finalStateChecksPath: checksFile([
      { kind: 'fileExists', path: present },
      { kind: 'envVar', name: 'BROKEN_FINAL_STATE_PROBE' },
    ]),
  }), undefined, envSystemDeps(() => { throw new Error('probe failed'); }))!;
  const invalid = await invalidObserver(request([CRITERION]));
  assert.equal(invalid.status, 'error');
  assert.deepEqual(invalid.checkpoints?.map(check => check.status), ['pass', 'error']);
  assert.equal(invalid.partialScore, undefined);
});

test('生产 autonomous_run 在失败与成功锚点中消费真实终局部分分', async () => {
  const dir = tempDir();
  const present = join(dir, 'present.txt');
  const missing = join(dir, 'missing.txt');
  writeFileSync(present, 'ready');
  const file = checksFile([
    { kind: 'fileExists', path: present },
    { kind: 'fileExists', path: missing },
  ]);
  const failed = await runTool(createAutonomousRunTool(config({ finalStateChecksPath: file }), deps()), {
    goal: GOAL, success_criteria: [CRITERION], max_steps: 1,
  });
  assert.equal(failed.status, 'FAILED');
  assert.match(failed.state_anchor.error, /Final-state checkpoints: 1\/2 passed, partial score 0\.5/);
  assert.deepEqual(failed.state_anchor.final_state.partialScore, { passed: 1, total: 2, score: 0.5 });
  assert.deepEqual(failed.state_anchor.final_state.checkpoints.map((check: { status: string }) => check.status), ['pass', 'fail']);
  assert.match(failed.state_anchor.resume_token, /^AUTO-[0-9a-f]+$/);
  assert.equal(failed.state_anchor.resume_token, String(failed.state_anchor.error).match(/resume_token: (AUTO-[0-9a-f]+)/)?.[1]);

  const passed = await runTool(createAutonomousRunTool(config({
    finalStateChecksPath: checksFile([{ kind: 'fileExists', path: present }, { kind: 'fileExists', path: present }]),
  }), deps()), { goal: GOAL, success_criteria: [CRITERION], max_steps: 1 });
  assert.equal(passed.status, 'SUCCESS');
  assert.deepEqual(passed.state_anchor.final_state.partialScore, { passed: 2, total: 2, score: 1 });
  assert.equal(passed.state_anchor.final_state.status, 'pass');

  const erroredDeps = deps();
  erroredDeps.finalStateObserver = async () => ({
    status: 'error', evidence: 'probe failed',
    checkpoints: [
      { index: 0, kind: 'fileExists', status: 'pass', evidence: 'present' },
      { index: 1, kind: 'envVar', status: 'error', evidence: 'probe failed' },
    ],
  });
  const errored = await runTool(createAutonomousRunTool(config(), erroredDeps), {
    goal: GOAL, success_criteria: [CRITERION], max_steps: 1,
  });
  assert.equal(errored.status, 'FAILED');
  assert.equal(errored.state_anchor.final_state.status, 'error');
  assert.equal(errored.state_anchor.final_state.partialScore, undefined);
  assert.deepEqual(errored.state_anchor.final_state.checkpoints.map((check: { status: string }) => check.status), ['pass', 'error']);
  assert.match(errored.state_anchor.resume_token, /^AUTO-[0-9a-f]+$/);
});

test('终局完整性校验重算部分分并逐项拒绝畸形检查点和算术', () => {
  const passed = { index: 0, kind: 'fileExists', status: 'pass' as const, evidence: 'present' };
  const valid: FinalStateObservation = {
    status: 'fail', evidence: 'missing',
    checkpoints: [passed, { index: 1, kind: 'fileExists', status: 'fail', evidence: 'missing' }],
    partialScore: { passed: 1, total: 2, score: 0.5 },
  };
  assert.deepEqual(validateFinalStateObservation(valid), valid);
  const invalid: unknown[] = [
    { ...valid, checkpoints: [] },
    { ...valid, checkpoints: [{ ...passed, index: 1 }, valid.checkpoints![1]] },
    { ...valid, checkpoints: [{ ...passed, kind: 1 }, valid.checkpoints![1]] },
    { ...valid, checkpoints: [{ ...passed, evidence: null }, valid.checkpoints![1]] },
    { ...valid, checkpoints: [{ ...passed, status: 'unavailable' }, valid.checkpoints![1]] },
    { ...valid, status: 'pass' },
    { ...valid, status: 'unavailable' },
    { ...valid, checkpoints: [passed, { ...passed, index: 1, status: 'error' }] },
    { ...valid, partialScore: { passed: 2, total: 2, score: 1 } },
    { ...valid, partialScore: { passed: 1, total: 3, score: 1 / 3 } },
    { ...valid, partialScore: { passed: 1.5, total: 2, score: 0.5 } },
    { ...valid, partialScore: { passed: 1, total: 2, score: Number.NaN } },
    { ...valid, partialScore: { passed: 1, total: 2, score: 0.6 } },
    { ...valid, partialScore: null },
    { ...valid, checkpoints: undefined },
  ];
  for (const observation of invalid) {
    assert.equal(validateFinalStateObservation(observation as FinalStateObservation), undefined);
  }
});

test('生产终局部分分拒绝伪造计数与检查点状态', async () => {
  const observations: FinalStateObservation[] = [
    {
      status: 'fail', evidence: 'forged counters',
      checkpoints: [
        { index: 0, kind: 'fileExists', status: 'fail', evidence: 'missing' },
        { index: 1, kind: 'fileExists', status: 'fail', evidence: 'missing' },
      ],
      partialScore: { passed: 2, total: 2, score: 1 },
    },
    {
      status: 'fail', evidence: 'hidden checkpoint error',
      checkpoints: [
        { index: 0, kind: 'fileExists', status: 'pass', evidence: 'present' },
        { index: 1, kind: 'envVar', status: 'error', evidence: 'probe failed' },
      ],
      partialScore: { passed: 1, total: 2, score: 0.5 },
    },
    {
      status: 'unavailable', evidence: 'unavailable with partial score',
      checkpoints: [{ index: 0, kind: 'fileExists', status: 'pass', evidence: 'present' }],
      partialScore: { passed: 1, total: 1, score: 1 },
    },
    {
      status: 'fail', evidence: 'forged checkpoint status',
      checkpoints: [
        { index: 0, kind: 'fileExists', status: 'fail', evidence: 'missing' },
      ],
      partialScore: { passed: 1, total: 1, score: 1 },
    },
  ];
  for (const observation of observations) {
    const forged = deps();
    forged.finalStateObserver = async () => observation;
    const rejected = await runTool(createAutonomousRunTool(config(), forged), {
      goal: GOAL, success_criteria: [CRITERION], max_steps: 1,
    });
    assert.equal(rejected.status, 'FAILED');
    assert.notEqual(rejected.state_anchor.phase, 'achieved');
    assert.equal(rejected.state_anchor.final_state, undefined);
    assert.doesNotMatch(rejected.state_anchor.error, /partial score/);
  }
});

test('finalStateObserver 接受 256 条精确绑定判据并拒绝第 257 条', async () => {
  const output = join(tempDir(), 'ok.txt');
  writeFileSync(output, 'ok');
  const accepted = Array.from({ length: 256 }, (_, index) => `判据-${index + 1}`);
  const observer = resolveFinalStateObserver(
    config({ finalStateChecksPath: checksFile([{ kind: 'fileExists', path: output }], GOAL, accepted) }),
    undefined,
  )!;
  assert.equal((await observer(request(accepted))).status, 'pass');

  const rejected = [...accepted, '判据-257'];
  const result = await resolveFinalStateObserver(
    config({ finalStateChecksPath: checksFile([{ kind: 'fileExists', path: output }], GOAL, rejected) }),
    undefined,
  )!(request(rejected));
  assert.equal(result.status, 'error');
  assert.match(result.evidence ?? '', /successCriteria.*256|1-256/i);
});

test('生产 autonomous_run 消费宿主绑定的文件与目录终态，模型不能自铸观察', async () => {
  const dir = tempDir();
  const output = join(dir, 'report.txt');
  writeFileSync(output, 'report complete');
  const file = checksFile([
    { kind: 'fileExists', path: output },
    { kind: 'dirExists', path: dir },
    { kind: 'fileContains', path: output, text: 'complete' },
  ]);
  const tool = createAutonomousRunTool(config({ finalStateChecksPath: file }), deps());
  const out = await runTool(tool, {
    goal: GOAL,
    success_criteria: [CRITERION],
    max_steps: 1,
    final_state_observation: { status: 'pass' },
    final_state_checks: [{ kind: 'fileExists', path: 'C:/forged.txt' }],
  });
  assert.equal(out.status, 'SUCCESS', JSON.stringify(out));
  assert.equal(out.state_anchor.phase, 'achieved');
  assert.match(out.next_step, /independent final-state observation/);
  assert.equal('final_state_observation' in tool.parameters, false);
  assert.equal('final_state_checks' in tool.parameters, false);
});

test('生产 autonomous_run 消费文件字节界与 SHA-256，模型不能自铸完整性结果', async () => {
  const dir = tempDir();
  const output = join(dir, 'report.bin');
  const bytes = Buffer.from([0x00, 0xff, 0x41, 0x0d, 0x0a]);
  writeFileSync(output, bytes);
  const digest = createHash('sha256').update(bytes).digest('hex');
  const file = checksFile([
    { kind: 'fileExists', path: output, minBytes: bytes.length, maxBytes: bytes.length, sha256: digest.toUpperCase() },
    { kind: 'fileContains', path: join(dir, 'report.txt'), text: 'complete' },
  ]);
  writeFileSync(join(dir, 'report.txt'), 'report complete');
  const tool = createAutonomousRunTool(config({ finalStateChecksPath: file }), deps());
  const out = await runTool(tool, {
    goal: GOAL,
    success_criteria: [CRITERION],
    max_steps: 1,
    final_state_observation: { status: 'pass' },
    final_state_checks: [{ kind: 'fileExists', path: output, sha256: '0'.repeat(64) }],
  });
  assert.equal(out.status, 'SUCCESS', JSON.stringify(out));
  assert.equal(out.state_anchor.phase, 'achieved');
  assert.match(out.next_step, /independent final-state observation/);
});

test('fileExists 字节界与 SHA-256 独立失败，并在下一请求重新观察变化', async () => {
  const output = join(tempDir(), 'artifact.bin');
  const original = Buffer.from('complete');
  writeFileSync(output, original);
  const digest = createHash('sha256').update(original).digest('hex');
  const observerFor = (extra: Record<string, unknown>) => resolveFinalStateObserver(
    config({ finalStateChecksPath: checksFile([{ kind: 'fileExists', path: output, ...extra }]) }),
    undefined,
  )!;
  const exact = observerFor({ minBytes: original.length, maxBytes: original.length, sha256: digest });
  assert.equal((await exact(request())).status, 'pass');
  const tooSmall = await observerFor({ minBytes: original.length + 1 })(request());
  assert.equal(tooSmall.status, 'fail');
  assert.match(tooSmall.evidence ?? '', /fileExists.*size=8.*minBytes=9/);
  const tooLarge = await observerFor({ maxBytes: original.length - 1 })(request());
  assert.equal(tooLarge.status, 'fail');
  assert.match(tooLarge.evidence ?? '', /fileExists.*size=8.*maxBytes=7/);
  const wrongHash = await observerFor({ sha256: '0'.repeat(64) })(request());
  assert.equal(wrongHash.status, 'fail');
  assert.match(wrongHash.evidence ?? '', new RegExp(`sha256=${digest}.*expected=${'0'.repeat(64)}`));

  writeFileSync(output, 'tampered');
  assert.equal((await exact(request())).status, 'fail');
});

test('fileExists 内容条件与大小、摘要合取，contains 与正则均忽略大小写', async () => {
  const output = join(tempDir(), 'report.txt');
  const bytes = Buffer.from('FULL-BATTERY-ANCHOR\r\nROW-1\r\n季度报表 ROW-6\r\n');
  writeFileSync(output, bytes);
  const digest = createHash('sha256').update(bytes).digest('hex');
  const observerFor = (extra: Record<string, unknown>) => resolveFinalStateObserver(
    config({ finalStateChecksPath: checksFile([{ kind: 'fileExists', path: output, ...extra }]) }),
    undefined,
  )!;
  assert.equal((await observerFor({
    minBytes: bytes.length,
    maxBytes: bytes.length,
    sha256: digest,
    contains: '季度报表',
    containsRegex: '\\brow-6\\b',
  })(request())).status, 'pass');
  assert.equal((await observerFor({ contains: 'row-1', containsRegex: '\\brow-1\\b' })(request())).status, 'pass');

  for (const extra of [
    { contains: 'ROW-2' },
    { containsRegex: '\\bROW-2\\b' },
    { contains: 'FULL-BATTERY-ANCHOR', containsRegex: '\\bROW-2\\b' },
    { sha256: digest, contains: 'ROW-2' },
  ]) {
    const result = await observerFor(extra)(request());
    assert.equal(result.status, 'fail', JSON.stringify(extra));
    assert.match(result.evidence ?? '', /fileExists/);
  }
});

test('fileExists 默认只读 64 KiB，headBytes 精确边界之外的命中不得授权', async () => {
  const output = join(tempDir(), 'large.txt');
  const marker = 'TAIL-MARKER-324';
  writeFileSync(output, Buffer.concat([Buffer.alloc(65_536, 0x61), Buffer.from(marker)]));
  const observerFor = (headBytes?: number) => resolveFinalStateObserver(
    config({ finalStateChecksPath: checksFile([{
      kind: 'fileExists', path: output, contains: marker, ...(headBytes === undefined ? {} : { headBytes }),
    }]) }),
    undefined,
  )!;
  assert.equal((await observerFor()(request())).status, 'fail');
  const outsideDefault = await observerFor()(request());
  assert.match(outsideDefault.evidence ?? '', /headBytes=65536.*contains=missed/);
  assert.equal((await observerFor(65_536 + marker.length - 1)(request())).status, 'fail');
  assert.equal((await observerFor(65_536 + marker.length)(request())).status, 'pass');

  writeFileSync(output, Buffer.concat([Buffer.alloc(65_536 - marker.length, 0x61), Buffer.from(marker)]));
  assert.equal((await observerFor()(request())).status, 'pass');
  assert.equal((await observerFor(65_535)(request())).status, 'fail');
  assert.equal((await observerFor(65_536)(request())).status, 'pass');

  writeFileSync(output, Buffer.concat([Buffer.alloc(1_048_575, 0x61), Buffer.from('Z')]));
  const boundary = resolveFinalStateObserver(config({
    finalStateChecksPath: checksFile([{ kind: 'fileExists', path: output, headBytes: 1_048_576, contains: 'Z' }]),
  }), undefined)!;
  assert.equal((await boundary(request())).status, 'pass');

  writeFileSync(output, Buffer.concat([Buffer.from('HEAD-MARKER-324'), Buffer.alloc(1_048_577)]));
  const prefixOnly = resolveFinalStateObserver(config({
    finalStateChecksPath: checksFile([{ kind: 'fileExists', path: output, contains: 'head-marker-324' }]),
  }), undefined)!;
  assert.equal((await prefixOnly(request())).status, 'pass');
});

test('fileExists 内容正则超时终止 worker，不阻塞主事件循环或伪授权', async () => {
  const output = join(tempDir(), 'regex-deadline.txt');
  writeFileSync(output, Buffer.concat([Buffer.alloc(1_048_575, 0x61), Buffer.from('b')]));
  const observer = resolveFinalStateObserver(config({
    finalStateChecksPath: checksFile([{ kind: 'fileExists', path: output, headBytes: 1_048_576, containsRegex: 'a+$' }]),
  }), undefined)!;
  const started = Date.now();
  const result = await observer(request());
  assert.equal(result.status, 'error');
  assert.match(result.evidence ?? '', /containsRegex.*1 second deadline/);
  assert.equal(result.evidence?.includes('a+$'), false);
  assert.ok(Date.now() - started < 8_000, 'regex deadline must remain enforceable from the main thread');
});

test('fileExists 在异步正则匹配期间改稿则撤回内容授权', async () => {
  const output = join(tempDir(), 'regex-race.txt');
  const bytes = Buffer.alloc(20_000, 0x61);
  writeFileSync(output, bytes);
  // Pin the initial mtime well outside the current file system timestamp tick.
  utimesSync(output, 1_600_000_000, 1_600_000_000);
  const observer = resolveFinalStateObserver(config({
    finalStateChecksPath: checksFile([{ kind: 'fileExists', path: output, containsRegex: 'a+$' }]),
  }), undefined)!;
  assert.equal((await observer(request())).status, 'pass');
  // A real worker has received a copy of the passing text, but its answer has
  // not been consumed. Inject exactly one same-size rewrite in that window.
  let rewritten = false;
  const rewrite = () => {
    bytes[bytes.length - 1] = 0x62;
    writeFileSync(output, bytes);
    rewritten = true;
  };
  process.once('worker', rewrite);
  let result;
  try {
    result = await observer(request());
  } finally {
    process.off('worker', rewrite);
  }
  assert.ok(rewritten, 'the content check must run in a real worker');
  assert.equal(result.status, 'error');
  assert.match(result.evidence ?? '', /file changed during content or sha256 observation/);
});

test('fileExists 不把零尺寸伪文件当成空内容或空摘要', async () => {
  const output = join(tempDir(), 'zero-size-proxy.txt');
  const oversize = join(tempDir(), 'zero-size-proxy-oversize.bin');
  const bytes = Buffer.from('Linux version 6.8 proxy content');
  writeFileSync(output, bytes);
  writeFileSync(oversize, '');
  truncateSync(oversize, 64 * 1024 * 1024 + 1);
  const digest = createHash('sha256').update(bytes).digest('hex');
  const checks = [
    checksFile([{ kind: 'fileExists', path: output, containsRegex: '^$' }]),
    checksFile([{ kind: 'fileExists', path: output, sha256: digest }]),
    checksFile([{ kind: 'fileExists', path: oversize, sha256: '0'.repeat(64) }]),
  ];
  const script = `
    import fs from 'node:fs/promises';
    import { syncBuiltinESMExports } from 'node:module';
    const originalStat = fs.stat;
    const originalOpen = fs.open;
    const targets = JSON.parse(process.env.DSH_ZERO_TARGETS);
    const zeroSize = info => Object.assign(Object.create(Object.getPrototypeOf(info)), info, { size: 0 });
    fs.stat = async (path, ...args) => targets.includes(path)
      ? zeroSize(await originalStat(path, ...args)) : originalStat(path, ...args);
    fs.open = async (path, ...args) => {
      const handle = await originalOpen(path, ...args);
      if (targets.includes(path)) {
        const originalHandleStat = handle.stat.bind(handle);
        handle.stat = async () => zeroSize(await originalHandleStat());
      }
      return handle;
    };
    syncBuiltinESMExports();
    const { resolveFinalStateObserver } = await import(process.env.DSH_OBSERVER_MODULE);
    const results = [];
    for (const finalStateChecksPath of JSON.parse(process.env.DSH_ZERO_CHECKS)) {
      const observer = resolveFinalStateObserver({ finalStateChecksPath }, undefined);
      results.push(await observer({ goal: '打开门', successCriteria: ['开门标牌'], specRevision: null, observedAt: Date.now() }));
    }
    console.log(JSON.stringify(results));
  `;
  const { stdout } = await promisify(execFile)(process.execPath, [
    '--import', new URL('./register.mjs', import.meta.url).href,
    '--input-type=module', '--eval', script,
  ], {
    env: {
      ...process.env,
      DSH_ZERO_TARGETS: JSON.stringify([output, oversize]),
      DSH_ZERO_CHECKS: JSON.stringify(checks),
      DSH_OBSERVER_MODULE: new URL('../src/autonomy/finalStateObserver.ts', import.meta.url).href,
    },
    timeout: 10_000,
  });
  const results = JSON.parse(stdout);
  assert.deepEqual(results.map((result: { status: string }) => result.status), ['fail', 'pass', 'error']);
});

test('fileContains 读取期间改稿则撤回内容授权', async () => {
  const output = join(tempDir(), 'contains-race.txt');
  writeFileSync(output, 'complete');
  const checks = checksFile([{ kind: 'fileContains', path: output, text: 'complete' }]);
  const script = `
    import { writeFileSync } from 'node:fs';
    import fs from 'node:fs/promises';
    import { syncBuiltinESMExports } from 'node:module';
    const originalOpen = fs.open;
    fs.open = async (path, ...args) => {
      const handle = await originalOpen(path, ...args);
      if (path === process.env.DSH_CONTAINS_TARGET) {
        const originalRead = handle.read.bind(handle);
        let changed = false;
        handle.read = async (...readArgs) => {
          const result = await originalRead(...readArgs);
          if (!changed) {
            changed = true;
            writeFileSync(path, 'tampered-longer');
          }
          return result;
        };
      }
      return handle;
    };
    syncBuiltinESMExports();
    const { resolveFinalStateObserver } = await import(process.env.DSH_OBSERVER_MODULE);
    const observer = resolveFinalStateObserver({ finalStateChecksPath: process.env.DSH_OBSERVER_CHECKS }, undefined);
    const result = await observer({ goal: '打开门', successCriteria: ['开门标牌'], specRevision: null, observedAt: Date.now() });
    console.log(JSON.stringify(result));
  `;
  const { stdout } = await promisify(execFile)(process.execPath, [
    '--import', new URL('./register.mjs', import.meta.url).href,
    '--input-type=module', '--eval', script,
  ], {
    env: {
      ...process.env,
      DSH_CONTAINS_TARGET: output,
      DSH_OBSERVER_MODULE: new URL('../src/autonomy/finalStateObserver.ts', import.meta.url).href,
      DSH_OBSERVER_CHECKS: checks,
    },
    timeout: 5_000,
  });
  const result = JSON.parse(stdout);
  assert.equal(result.status, 'error');
  assert.match(result.evidence, /file changed during content observation/);
});

test('fileExists 内容观察在 stat 后替换为非普通文件时非阻塞拒绝', { timeout: 10_000 }, async () => {
  const output = join(tempDir(), 'swapped.txt');
  writeFileSync(output, 'ready');
  const checks = checksFile([{ kind: 'fileExists', path: output, contains: 'ready' }]);
  const script = `
    import { execFileSync } from 'node:child_process';
    import { mkdirSync, unlinkSync } from 'node:fs';
    import fs from 'node:fs/promises';
    import { syncBuiltinESMExports } from 'node:module';
    const originalOpen = fs.open;
    fs.open = async (path, ...args) => {
      if (path === process.env.DSH_FIFO_TARGET) {
        unlinkSync(path);
        if (process.platform === 'win32') mkdirSync(path);
        else execFileSync('mkfifo', [path]);
      }
      return originalOpen(path, ...args);
    };
    syncBuiltinESMExports();
    const { resolveFinalStateObserver } = await import(process.env.DSH_OBSERVER_MODULE);
    const observer = resolveFinalStateObserver({ finalStateChecksPath: process.env.DSH_OBSERVER_CHECKS }, undefined);
    const result = await observer({ goal: '打开门', successCriteria: ['开门标牌'], specRevision: null, observedAt: Date.now() });
    console.log(JSON.stringify(result));
  `;
  const { stdout } = await promisify(execFile)(process.execPath, [
    '--import', new URL('./register.mjs', import.meta.url).href,
    '--input-type=module', '--eval', script,
  ], {
    env: {
      ...process.env,
      DSH_FIFO_TARGET: output,
      DSH_OBSERVER_MODULE: new URL('../src/autonomy/finalStateObserver.ts', import.meta.url).href,
      DSH_OBSERVER_CHECKS: checks,
    },
    timeout: 5_000,
  });
  const result = JSON.parse(stdout);
  assert.equal(result.status, 'fail');
  assert.match(result.evidence, /not a regular file/);
});

test('fileExists 打开后句柄不再是普通文件则拒绝读取', async () => {
  const output = join(tempDir(), 'handle-shape.txt');
  writeFileSync(output, 'ready');
  const checks = checksFile([{ kind: 'fileExists', path: output, contains: 'ready' }]);
  const script = `
    import fs from 'node:fs/promises';
    import { syncBuiltinESMExports } from 'node:module';
    const originalOpen = fs.open;
    fs.open = async (path, ...args) => path === process.env.DSH_HANDLE_TARGET ? {
      stat: async () => ({ isFile: () => false }),
      read: async () => { throw new Error('non-file handle must not be read'); },
      close: async () => {},
    } : originalOpen(path, ...args);
    syncBuiltinESMExports();
    const { resolveFinalStateObserver } = await import(process.env.DSH_OBSERVER_MODULE);
    const observer = resolveFinalStateObserver({ finalStateChecksPath: process.env.DSH_OBSERVER_CHECKS }, undefined);
    const result = await observer({ goal: '打开门', successCriteria: ['开门标牌'], specRevision: null, observedAt: Date.now() });
    console.log(JSON.stringify(result));
  `;
  const { stdout } = await promisify(execFile)(process.execPath, [
    '--import', new URL('./register.mjs', import.meta.url).href,
    '--input-type=module', '--eval', script,
  ], {
    env: {
      ...process.env,
      DSH_HANDLE_TARGET: output,
      DSH_OBSERVER_MODULE: new URL('../src/autonomy/finalStateObserver.ts', import.meta.url).href,
      DSH_OBSERVER_CHECKS: checks,
    },
    timeout: 5_000,
  });
  const result = JSON.parse(stdout);
  assert.equal(result.status, 'fail');
  assert.match(result.evidence, /not a regular file/);
});

test('fileExists 内容失败证据不泄漏文件数据或选择子原文', async () => {
  const output = join(tempDir(), 'secret.txt');
  writeFileSync(output, 'public draft');
  const contains = 'SECRET-CONTAINS-324';
  const containsRegex = 'SECRET-REGEX-324';
  const observer = resolveFinalStateObserver(config({
    finalStateChecksPath: checksFile([{ kind: 'fileExists', path: output, contains, containsRegex }]),
  }), undefined)!;
  const result = await observer(request());
  assert.equal(result.status, 'fail');
  assert.equal(result.evidence?.includes(contains), false);
  assert.equal(result.evidence?.includes(containsRegex), false);
  assert.equal(result.evidence?.includes('public draft'), false);
  assert.match(result.evidence ?? '', /contains=missed/);
  assert.match(result.evidence ?? '', /containsRegex=missed/);
});

test('fileExists 拒绝非法、越界、危险或错放的内容字段', async () => {
  const output = join(tempDir(), 'ok.txt');
  writeFileSync(output, 'ok');
  const valid = { kind: 'fileExists', path: output };
  const invalid: unknown[] = [
    { ...valid, contains: '' },
    { ...valid, contains: 1 },
    { ...valid, contains: 'a'.repeat(4_097) },
    { ...valid, contains: 'a\0b' },
    { ...valid, containsRegex: '' },
    { ...valid, containsRegex: 1 },
    { ...valid, containsRegex: 'a'.repeat(257) },
    { ...valid, containsRegex: '(a+)+$' },
    { ...valid, containsRegex: 'a{1000}' },
    { ...valid, containsRegex: '(?=a)' },
    { ...valid, containsRegex: '\\' },
    { ...valid, containsRegex: '[z-a]' },
    { ...valid, containsRegex: '[^](a|aa)*]' },
    { ...valid, headBytes: 0 },
    { ...valid, headBytes: -1 },
    { ...valid, headBytes: 1.5 },
    { ...valid, headBytes: 1_048_577 },
    { ...valid, headBytes: '64' },
    { ...valid, headBytes: 64 },
    { kind: 'fileAbsent', path: output, contains: 'ok' },
    { kind: 'dirExists', path: output, containsRegex: 'ok' },
    { kind: 'fileContains', path: output, text: 'ok', headBytes: 64 },
    { kind: 'officeTextContains', path: join(tempDir(), 'x.docx'), contains: 'ok', containsRegex: 'ok' },
    { kind: 'processRunning', name: 'node.exe', contains: 'ok' },
  ];
  for (const check of invalid) {
    const observer = resolveFinalStateObserver(config({ finalStateChecksPath: checksFile([check]) }), undefined)!;
    assert.equal((await observer(request())).status, 'error', JSON.stringify(check));
  }
  const invalidRegex = '[z-a]';
  const observer = resolveFinalStateObserver(config({
    finalStateChecksPath: checksFile([{ ...valid, containsRegex: invalidRegex }]),
  }), undefined)!;
  const result = await observer(request());
  assert.equal(result.status, 'error');
  assert.equal(result.evidence?.includes(invalidRegex), false);
});

test('生产 autonomous_run 的文件内容失败撤回 OCR met，模型不能自铸内容结果', async () => {
  const output = join(tempDir(), 'result.txt');
  writeFileSync(output, 'draft only');
  const file = checksFile([{ kind: 'fileExists', path: output, contains: 'REPORT-READY' }]);
  const cfg = config({ finalStateChecksPath: file });
  const out = await runTool(createAutonomousRunTool(cfg, deps()), {
    goal: GOAL,
    success_criteria: [CRITERION],
    max_steps: 1,
    final_state_checks: [{ kind: 'fileExists', path: output, contains: 'REPORT-READY' }],
  });
  assertBlocked(out, cfg.autonomyTracePath, /fileExists/);
});

test('生产 autonomy_resume 同样消费文件内容条件并 fail-closed', async () => {
  const trace = join(tempDir(), 'trace.jsonl');
  let words: AutonomousRunDeps['readWords'] = async () => [];
  const first = await runTool(
    createAutonomousRunTool(config({ autonomyTracePath: trace }), deps(words)),
    { goal: GOAL, success_criteria: [CRITERION], max_steps: 1 },
  );
  assert.equal(first.status, 'FAILED');
  const token = tokenFrom(first);
  words = async () => [{ label: CRITERION, bbox: { x0: 10, y0: 10, x1: 120, y1: 40 }, confidence: 0.99 }];
  const output = join(tempDir(), 'result.txt');
  writeFileSync(output, 'draft only');
  const file = checksFile([{ kind: 'fileExists', path: output, containsRegex: '\\bREPORT-READY\\b' }]);
  const cfg = config({ autonomyTracePath: trace, finalStateChecksPath: file });
  const resumed = await runTool(createAutonomyResumeTool(cfg, deps(words)), { token });
  assertBlocked(resumed, trace, /fileExists/);
});

test('fileExists 完整性失败会撤回自主环 OCR 判据并 blocked', async () => {
  const output = join(tempDir(), 'result.txt');
  writeFileSync(output, 'partial');
  const file = checksFile([{ kind: 'fileExists', path: output, minBytes: 64, sha256: 'a'.repeat(64) }]);
  const cfg = config({ finalStateChecksPath: file });
  const out = await runTool(createAutonomousRunTool(cfg, deps()), {
    goal: GOAL,
    success_criteria: [CRITERION],
    max_steps: 1,
  });
  assertBlocked(out, cfg.autonomyTracePath, /fileExists.*size=7.*minBytes=64/);
});

test('fileExists 对空文件、缺失文件和目录保持独立真值', async () => {
  const dir = tempDir();
  const empty = join(dir, 'empty.bin');
  const missing = join(dir, 'missing.bin');
  writeFileSync(empty, Buffer.alloc(0));
  const emptyDigest = createHash('sha256').update(Buffer.alloc(0)).digest('hex');
  const checks = [
    { kind: 'fileExists', path: empty, minBytes: 0, maxBytes: 0, sha256: emptyDigest },
    { kind: 'fileExists', path: missing, minBytes: 0, sha256: emptyDigest },
    { kind: 'fileExists', path: dir, minBytes: 0, sha256: emptyDigest },
  ];
  const results: string[] = [];
  for (const check of checks) {
    const observer = resolveFinalStateObserver(config({ finalStateChecksPath: checksFile([check]) }), undefined)!;
    results.push((await observer(request())).status);
  }
  assert.deepEqual(results, ['pass', 'fail', 'fail']);
});

test('fileExists 仅散列时有界读取，纯大小检查不受散列上限影响', async () => {
  const output = join(tempDir(), 'large.bin');
  writeFileSync(output, 'x');
  truncateSync(output, 64 * 1024 * 1024 + 1);
  const sizeOnly = resolveFinalStateObserver(config({
    finalStateChecksPath: checksFile([{ kind: 'fileExists', path: output, minBytes: 64 * 1024 * 1024 + 1 }]),
  }), undefined)!;
  assert.equal((await sizeOnly(request())).status, 'pass');
  const hashed = resolveFinalStateObserver(config({
    finalStateChecksPath: checksFile([{ kind: 'fileExists', path: output, sha256: 'a'.repeat(64) }]),
  }), undefined)!;
  const result = await hashed(request());
  assert.equal(result.status, 'error');
  assert.match(result.evidence ?? '', /sha256.*64 MiB|64 MiB.*sha256/);

  truncateSync(output, 64 * 1024 * 1024);
  writeFileSync(output, Buffer.alloc(0));
  truncateSync(output, 64 * 1024 * 1024);
  const expected = createHash('sha256');
  const zeros = Buffer.alloc(64 * 1024);
  for (let offset = 0; offset < 64 * 1024 * 1024; offset += zeros.length) expected.update(zeros);
  const boundary = resolveFinalStateObserver(config({
    finalStateChecksPath: checksFile([{ kind: 'fileExists', path: output, minBytes: 64 * 1024 * 1024, maxBytes: 64 * 1024 * 1024, sha256: expected.digest('hex') }]),
  }), undefined)!;
  assert.equal((await boundary(request())).status, 'pass');
});

test('fileExists 拒绝非法或错放的大小界与摘要字段', async () => {
  const absolute = join(tempDir(), 'ok');
  const valid = { kind: 'fileExists', path: absolute };
  const invalid: unknown[] = [
    { ...valid, minBytes: -1 },
    { ...valid, maxBytes: 1.5 },
    { ...valid, minBytes: Number.MAX_SAFE_INTEGER + 1 },
    { ...valid, minBytes: 2, maxBytes: 1 },
    { ...valid, sha256: 'a'.repeat(63) },
    { ...valid, sha256: 'g'.repeat(64) },
    { ...valid, sha256: 123 },
    { kind: 'fileAbsent', path: absolute, minBytes: 0 },
    { kind: 'dirExists', path: absolute, maxBytes: 1 },
    { kind: 'fileContains', path: absolute, text: 'x', sha256: 'a'.repeat(64) },
    { kind: 'officeTextContains', path: join(tempDir(), 'x.docx'), contains: 'x', minBytes: 0 },
    { kind: 'processRunning', name: 'node.exe', maxBytes: 1 },
  ];
  for (const check of invalid) {
    const observer = resolveFinalStateObserver(config({ finalStateChecksPath: checksFile([check]) }), undefined)!;
    assert.equal((await observer(request())).status, 'error', JSON.stringify(check));
  }
});

test('畸形 JSON 的解析原文不得进入终局证据', async () => {
  const secret = 'SECRET-CONFIG-FRAGMENT-318';
  const file = join(tempDir(), 'malformed.json');
  writeFileSync(file, `{"version":1,"tasks":[],"note":"${secret}"`);
  const observer = resolveFinalStateObserver(config({ finalStateChecksPath: file }), undefined)!;
  const result = await observer(request());
  assert.equal(result.status, 'error');
  assert.equal(result.evidence, 'final-state checks configuration: configuration is not valid JSON');
  assert.equal(result.evidence?.includes(secret), false);
});

test('生产 autonomous_run 消费宿主绑定的进程与窗口终态，模型不能自铸检查', async () => {
  const file = checksFile([
    { kind: 'processRunning', name: 'node.exe', pid: process.pid },
    { kind: 'windowExists', titleRegex: '^开门标牌$' },
  ]);
  const title = Buffer.from(CRITERION, 'utf8').toString('base64');
  const system = {
    platform: 'win32',
    run: async (executable: string) => {
      if (executable === 'tasklist') {
        return {
          stdout: Buffer.from(`"node.exe","${process.pid}","Console","1","1,000 K"\r\n`),
          stderr: Buffer.alloc(0),
        };
      }
      if (executable === 'powershell.exe') {
        return {
          stdout: Buffer.from(`123\t${title}\r\nDSH_FINAL_STATE_WINDOWS_OK\r\n`),
          stderr: Buffer.alloc(0),
        };
      }
      throw new Error(`unexpected executable: ${executable}`);
    },
  };
  const tool = createAutonomousRunTool(config({ finalStateChecksPath: file }), deps(), system);
  const out = await runTool(tool, {
    goal: GOAL,
    success_criteria: [CRITERION],
    max_steps: 1,
    final_state_observation: { status: 'pass' },
    final_state_checks: [{ kind: 'processAbsent', name: 'forged.exe' }],
  });
  assert.equal(out.status, 'SUCCESS', JSON.stringify(out));
  assert.equal(out.state_anchor.phase, 'achieved');
  assert.match(out.next_step, /independent final-state observation/);
  assert.equal('final_state_observation' in tool.parameters, false);
  assert.equal('final_state_checks' in tool.parameters, false);
});

test('生产 autonomous_run 消费宿主绑定的注册表键与值，模型不能自铸检查', async () => {
  const file = checksFile([
    { kind: 'registryKey', key: 'Software\\DshFinalState' },
    { kind: 'registryValue', key: 'Software\\DshFinalState', value: 'Mode', equals: 'Quarterly-Sealed' },
  ]);
  const calls: string[][] = [];
  const tool = createAutonomousRunTool(config({ finalStateChecksPath: file }), deps(), {
    platform: 'win32',
    run: async (executable, args) => {
      assert.equal(executable, 'reg.exe');
      calls.push([...args]);
      return {
        stdout: Buffer.from('HKEY_CURRENT_USER\\Software\\DshFinalState\r\n    Mode    REG_SZ    Quarterly-Sealed\r\n'),
        stderr: Buffer.alloc(0),
      };
    },
  });
  const out = await runTool(tool, {
    goal: GOAL,
    success_criteria: [CRITERION],
    max_steps: 1,
    final_state_observation: { status: 'pass' },
    final_state_checks: [{ kind: 'registryKey', key: 'Software\\Forged', exists: false }],
  });
  assert.equal(out.status, 'SUCCESS', JSON.stringify(out));
  assert.equal(out.state_anchor.phase, 'achieved');
  assert.deepEqual(calls, [
    ['query', 'HKCU\\Software\\DshFinalState'],
    ['query', 'HKCU\\Software\\DshFinalState', '/v', 'Mode'],
  ]);
  assert.equal('final_state_observation' in tool.parameters, false);
  assert.equal('final_state_checks' in tool.parameters, false);
});

test('生产终局观察消费 envVar 有值、空值与 equals/contains 合取，证据不泄漏变量值', async () => {
  const name = 'DSH_FINAL_STATE_ENV_PROBE';
  process.env[name] = 'Quarterly-Sealed';
  const observer = resolveFinalStateObserver(config({ finalStateChecksPath: checksFile([
    { kind: 'envVar', name },
    { kind: 'envVar', name, equals: 'Quarterly-Sealed' },
    { kind: 'envVar', name, contains: 'quarterly' },
    { kind: 'envVar', name, equals: 'Quarterly-Sealed', contains: 'SEALED' },
  ]) }), undefined)!;
  assert.equal((await observer(request())).status, 'pass');

  const wrongEquals = resolveFinalStateObserver(config({ finalStateChecksPath: checksFile([
    { kind: 'envVar', name, equals: 'expected-selector-secret' },
  ]) }), undefined)!;
  const equalsResult = await wrongEquals(request());
  assert.equal(equalsResult.status, 'fail');
  assert.equal(equalsResult.evidence?.includes('Quarterly-Sealed'), false);
  assert.equal(equalsResult.evidence?.includes('expected-selector-secret'), false);

  const wrongContains = resolveFinalStateObserver(config({ finalStateChecksPath: checksFile([
    { kind: 'envVar', name, contains: 'missing-selector-secret' },
  ]) }), undefined)!;
  const containsResult = await wrongContains(request());
  assert.equal(containsResult.status, 'fail');
  assert.equal(containsResult.evidence?.includes('Quarterly-Sealed'), false);
  assert.equal(containsResult.evidence?.includes('missing-selector-secret'), false);

  delete process.env[name];
  const missing = resolveFinalStateObserver(config({ finalStateChecksPath: checksFile([{ kind: 'envVar', name }]) }), undefined)!;
  assert.equal((await missing(request())).status, 'fail');

  process.env[name] = '';
  const empty = resolveFinalStateObserver(config({ finalStateChecksPath: checksFile([
    { kind: 'envVar', name, equals: '' },
  ]) }), undefined)!;
  assert.equal((await empty(request())).status, 'pass');
});

test('envVar 在同一终局请求内快照，下一请求重采样，读取异常脱敏 fail-closed', async () => {
  const name = 'DSH_FINAL_STATE_ENV_PROBE';
  const values = ['first', 'second'];
  let calls = 0;
  const observer = resolveFinalStateObserver(config({ finalStateChecksPath: checksFile([
    { kind: 'envVar', name, equals: 'first' },
    { kind: 'envVar', name, equals: 'first' },
  ]) }), undefined, envSystemDeps(() => {
    calls += 1;
    return values.shift();
  }))!;
  assert.equal((await observer(request())).status, 'pass');
  assert.equal(calls, 1);
  assert.equal((await observer(request())).status, 'fail');
  assert.equal(calls, 2);

  const secret = 'reader-secret-value';
  const broken = resolveFinalStateObserver(config({ finalStateChecksPath: checksFile([
    { kind: 'envVar', name },
  ]) }), undefined, envSystemDeps(() => { throw new Error(secret); }))!;
  const result = await broken(request());
  assert.equal(result.status, 'error');
  assert.equal(result.evidence?.includes(secret), false);
});

test('envVar 非法配置零读取，变量名、选择子与实际值均有界', async () => {
  const name = 'DSH_FINAL_STATE_ENV_PROBE';
  let reads = 0;
  const systemDeps = envSystemDeps(() => { reads += 1; return 'value'; });
  const invalid: Array<[unknown, RegExp]> = [
    [{ kind: 'envVar' }, /checks\[0\]\.name/],
    [{ kind: 'envVar', name: '' }, /checks\[0\]\.name/],
    [{ kind: 'envVar', name: 'A=B' }, /checks\[0\]\.name/],
    [{ kind: 'envVar', name: 'A\nB' }, /checks\[0\]\.name/],
    [{ kind: 'envVar', name: 'A'.repeat(256) }, /checks\[0\]\.name/],
    [{ kind: 'envVar', name, equals: 1 }, /checks\[0\]\.equals/],
    [{ kind: 'envVar', name, equals: 'x\0y' }, /checks\[0\]\.equals/],
    [{ kind: 'envVar', name, equals: 'x'.repeat(4097) }, /checks\[0\]\.equals/],
    [{ kind: 'envVar', name, contains: '' }, /checks\[0\]\.contains/],
    [{ kind: 'envVar', name, contains: 1 }, /checks\[0\]\.contains/],
    [{ kind: 'envVar', name, contains: 'x'.repeat(4097) }, /checks\[0\]\.contains/],
    [{ kind: 'envVar', name, holdMs: 1 }, /checks\[0\]\.holdMs/],
    [{ kind: 'envVar', name, exists: false }, /checks\[0\]\.exists/],
    [{ kind: 'envVar', name, containsRegex: 'x' }, /checks\[0\] does not support/],
    [{ kind: 'envVar', name, headBytes: 1 }, /checks\[0\] does not support/],
    [{ kind: 'envVar', name, minBytes: 0 }, /checks\[0\] does not support/],
    [{ kind: 'envVar', name, maxBytes: 1 }, /checks\[0\] does not support/],
    [{ kind: 'envVar', name, sha256: 'a'.repeat(64) }, /checks\[0\] does not support/],
  ];
  for (const [check, evidence] of invalid) {
    const observer = resolveFinalStateObserver(config({ finalStateChecksPath: checksFile([check]) }), undefined, systemDeps)!;
    const result = await observer(request());
    assert.equal(result.status, 'error', JSON.stringify(check));
    assert.match(result.evidence ?? '', evidence);
  }
  assert.equal(reads, 0);

  const maxName = 'A'.repeat(255);
  const boundedValue = 'x'.repeat(4096);
  const maxValue = 'x'.repeat(32767);
  const bounded = resolveFinalStateObserver(config({ finalStateChecksPath: checksFile([
    { kind: 'envVar', name: maxName, equals: boundedValue, contains: boundedValue },
  ]) }), undefined, envSystemDeps(() => boundedValue))!;
  assert.equal((await bounded(request())).status, 'pass');

  const longValue = resolveFinalStateObserver(config({ finalStateChecksPath: checksFile([
    { kind: 'envVar', name, contains: boundedValue },
  ]) }), undefined, envSystemDeps(() => maxValue))!;
  assert.equal((await longValue(request())).status, 'pass');

  const oversized = resolveFinalStateObserver(config({ finalStateChecksPath: checksFile([
    { kind: 'envVar', name },
  ]) }), undefined, envSystemDeps(() => `${maxValue}x`))!;
  const oversizedResult = await oversized(request());
  assert.equal(oversizedResult.status, 'error');
  assert.equal(oversizedResult.evidence?.includes(maxValue), false);

  const malformed = resolveFinalStateObserver(config({ finalStateChecksPath: checksFile([
    { kind: 'envVar', name },
  ]) }), undefined, envSystemDeps((() => 1) as unknown as (name: string) => string | undefined))!;
  assert.equal((await malformed(request())).status, 'error');

  const nulValue = 'public-prefix\0secret-suffix';
  const nul = resolveFinalStateObserver(config({ finalStateChecksPath: checksFile([
    { kind: 'envVar', name },
  ]) }), undefined, envSystemDeps(() => nulValue))!;
  const nulResult = await nul(request());
  assert.equal(nulResult.status, 'error');
  assert.equal(nulResult.evidence?.includes('secret-suffix'), false);
});

test('生产 autonomous_run 消费宿主绑定的 envVar，模型不能自铸环境检查或结果', async () => {
  const name = 'DSH_FINAL_STATE_ENV_PROBE';
  process.env[name] = 'Quarterly-Sealed';
  const file = checksFile([{ kind: 'envVar', name, equals: 'Quarterly-Sealed', contains: 'sealed' }]);
  const tool = createAutonomousRunTool(config({ finalStateChecksPath: file }), deps());
  const out = await runTool(tool, {
    goal: GOAL,
    success_criteria: [CRITERION],
    max_steps: 1,
    final_state_observation: { status: 'pass' },
    final_state_checks: [{ kind: 'envVar', name: 'DSH_FORGED_ENV', equals: 'forged' }],
  });
  assert.equal(out.status, 'SUCCESS', JSON.stringify(out));
  assert.equal(out.state_anchor.phase, 'achieved');
  assert.match(out.next_step, /independent final-state observation/);
  assert.equal('final_state_observation' in tool.parameters, false);
  assert.equal('final_state_checks' in tool.parameters, false);
});

test('生产 autonomous_run 的独立文件失败撤回 OCR met 并阻塞', async () => {
  const dir = tempDir();
  const output = join(dir, 'report.txt');
  writeFileSync(output, 'draft only');
  const file = checksFile([{ kind: 'fileContains', path: output, text: 'complete' }]);
  const cfg = config({ finalStateChecksPath: file });
  const out = await runTool(
    createAutonomousRunTool(cfg, deps()),
    { goal: GOAL, success_criteria: [CRITERION], max_steps: 1 },
  );
  assertBlocked(out, cfg.autonomyTracePath, /fileContains/);
});

test('目标或判据不精确绑定不得套用其他任务的检查', async () => {
  const dir = tempDir();
  const file = checksFile([{ kind: 'fileExists', path: join(dir, 'ok') }]);
  writeFileSync(join(dir, 'ok'), 'ok');
  const cfg = config({ finalStateChecksPath: file });
  const out = await runTool(
    createAutonomousRunTool(cfg, deps()),
    { goal: '另一个任务', success_criteria: [CRITERION], max_steps: 1 },
  );
  assertBlocked(out, cfg.autonomyTracePath, /unavailable/);
});

test('检查配置缺失或非法时 fail-closed，不得退回 OCR 伪达成', async () => {
  const file = join(tempDir(), 'missing.json');
  const cfg = config({ finalStateChecksPath: file });
  const out = await runTool(
    createAutonomousRunTool(cfg, deps()),
    { goal: GOAL, success_criteria: [CRITERION], max_steps: 1 },
  );
  assertBlocked(out, cfg.autonomyTracePath, /error/);
});

test('显式宿主 observer 优先于文件配置，非法显式 observer 不得静默降级', async () => {
  const file = checksFile([{ kind: 'fileExists', path: join(tempDir(), 'missing') }]);
  let calls = 0;
  const explicit = deps();
  explicit.finalStateObserver = async request => {
    calls++;
    assert.equal(request.goal, GOAL);
    assert.deepEqual(request.successCriteria, [CRITERION]);
    return { status: 'pass', evidence: 'trusted host oracle' };
  };
  const passed = await runTool(
    createAutonomousRunTool(config({ finalStateChecksPath: file }), explicit),
    { goal: GOAL, success_criteria: [CRITERION], max_steps: 1 },
  );
  assert.equal(passed.status, 'SUCCESS');
  assert.equal(calls, 1);

  const invalid = deps();
  (invalid as Record<string, unknown>).finalStateObserver = { status: 'pass' };
  const cfg = config({ finalStateChecksPath: file });
  const blocked = await runTool(
    createAutonomousRunTool(cfg, invalid),
    { goal: GOAL, success_criteria: [CRITERION], max_steps: 1 },
  );
  assertBlocked(blocked, cfg.autonomyTracePath, /error/);
});

test('生产 autonomy_resume 同样消费宿主绑定的终局观察', async () => {
  const dir = tempDir();
  const trace = join(dir, 'trace.jsonl');
  let words: AutonomousRunDeps['readWords'] = async () => [];
  const runDeps = deps(words);
  const first = await runTool(
    createAutonomousRunTool(config({ autonomyTracePath: trace }), runDeps),
    { goal: GOAL, success_criteria: [CRITERION], max_steps: 1 },
  );
  assert.equal(first.status, 'FAILED');
  const token = tokenFrom(first);
  words = async () => [{ label: CRITERION, bbox: { x0: 10, y0: 10, x1: 120, y1: 40 }, confidence: 0.99 }];
  const file = checksFile([{ kind: 'fileExists', path: join(dir, 'not-created') }]);
  const cfg = config({ autonomyTracePath: trace, finalStateChecksPath: file });
  const resumed = await runTool(
    createAutonomyResumeTool(cfg, deps(words)),
    { token },
  );
  assertBlocked(resumed, trace, /fileExists/);
});

test('生产 autonomy_resume 同样消费宿主绑定的注册表终局观察', async () => {
  const trace = join(tempDir(), 'trace.jsonl');
  let words: AutonomousRunDeps['readWords'] = async () => [];
  const first = await runTool(
    createAutonomousRunTool(config({ autonomyTracePath: trace }), deps(words)),
    { goal: GOAL, success_criteria: [CRITERION], max_steps: 1 },
  );
  assert.equal(first.status, 'FAILED');
  const token = tokenFrom(first);
  words = async () => [{ label: CRITERION, bbox: { x0: 10, y0: 10, x1: 120, y1: 40 }, confidence: 0.99 }];
  const file = checksFile([
    { kind: 'registryValue', key: 'Software\\DshFinalState', value: 'Mode', equals: 'Quarterly-Sealed' },
  ]);
  const cfg = config({ autonomyTracePath: trace, finalStateChecksPath: file });
  let calls = 0;
  const resumeDeps = deps(words);
  resumeDeps.finalStateObserver = resolveFinalStateObserver(cfg, undefined, {
    platform: 'win32',
    run: async (executable, args) => {
      calls++;
      assert.equal(executable, 'reg.exe');
      assert.deepEqual(args, ['query', 'HKCU\\Software\\DshFinalState', '/v', 'Mode']);
      return {
        stdout: Buffer.from('HKEY_CURRENT_USER\\Software\\DshFinalState\r\n    Mode    REG_SZ    Draft\r\n'),
        stderr: Buffer.alloc(0),
      };
    },
  });
  const resumed = await runTool(createAutonomyResumeTool(cfg, resumeDeps), { token });
  assertBlocked(resumed, trace, /registryValue/);
  assert.equal(calls, 1);
});

test('生产 autonomy_resume 同样消费宿主绑定的 envVar 并 fail-closed', async () => {
  const trace = join(tempDir(), 'trace.jsonl');
  let words: AutonomousRunDeps['readWords'] = async () => [];
  const first = await runTool(
    createAutonomousRunTool(config({ autonomyTracePath: trace }), deps(words)),
    { goal: GOAL, success_criteria: [CRITERION], max_steps: 1 },
  );
  assert.equal(first.status, 'FAILED');
  const token = tokenFrom(first);
  words = async () => [{ label: CRITERION, bbox: { x0: 10, y0: 10, x1: 120, y1: 40 }, confidence: 0.99 }];
  const file = checksFile([
    { kind: 'envVar', name: 'DSH_FINAL_STATE_ENV_PROBE', equals: 'Quarterly-Sealed' },
  ]);
  const cfg = config({ autonomyTracePath: trace, finalStateChecksPath: file });
  let calls = 0;
  const resumeDeps = deps(words);
  resumeDeps.finalStateObserver = resolveFinalStateObserver(cfg, undefined, {
    readEnv: () => { calls++; return 'Draft'; },
  });
  const resumed = await runTool(createAutonomyResumeTool(cfg, resumeDeps), { token });
  assertBlocked(resumed, trace, /envVar/);
  assert.equal(calls, 1);
});

test('未配置终局观察保持旧 OCR 契约', async () => {
  const out = await runTool(
    createAutonomousRunTool(config(), deps()),
    { goal: GOAL, success_criteria: [CRITERION], max_steps: 1 },
  );
  assert.equal(out.status, 'SUCCESS');
  assert.match(out.next_step, /OCR evidence/);
});

function request(successCriteria = [CRITERION], goal = GOAL) {
  return { goal, successCriteria, specRevision: null, observedAt: 1 };
}

test('fileAbsent/dirAbsent 与路径类型判决具有独立真值', async () => {
  const dir = tempDir();
  const missing = join(dir, 'missing');
  const file = checksFile([
    { kind: 'fileAbsent', path: missing },
    { kind: 'dirAbsent', path: missing },
  ]);
  const observer = resolveFinalStateObserver(config({ finalStateChecksPath: file }), undefined)!;
  assert.equal((await observer(request())).status, 'pass');
  writeFileSync(missing, 'now present');
  assert.equal((await observer(request())).status, 'fail');

  const wrongType = checksFile([{ kind: 'dirExists', path: missing }]);
  const typeObserver = resolveFinalStateObserver(config({ finalStateChecksPath: wrongType }), undefined)!;
  assert.equal((await typeObserver(request())).status, 'fail');
});

test('判据顺序是任务绑定的一部分，不得重排套用', async () => {
  const file = checksFile(
    [{ kind: 'fileExists', path: join(tempDir(), 'missing') }],
    GOAL,
    [CRITERION, '第二判据'],
  );
  const observer = resolveFinalStateObserver(config({ finalStateChecksPath: file }), undefined)!;
  assert.equal((await observer(request(['第二判据', CRITERION]))).status, 'unavailable');
});

test('非法版本、重复绑定、相对路径与未知谓词均拒绝装载', async () => {
  const absolute = join(tempDir(), 'ok');
  const validCheck = { kind: 'fileExists', path: absolute };
  const task = { goal: GOAL, successCriteria: [CRITERION], checks: [validCheck] };
  const invalid: unknown[] = [
    { version: 2, tasks: [task] },
    { version: 1, tasks: [] },
    { version: 1, tasks: [task, task] },
    { version: 1, tasks: [{ ...task, checks: [{ kind: 'processRunning', path: absolute }] }] },
    { version: 1, tasks: [{ ...task, checks: [{ kind: 'fileExists', path: 'relative.txt' }] }] },
    { version: 1, tasks: [{ ...task, checks: [] }] },
    { version: 1, tasks: [{ ...task, successCriteria: Array.from({ length: 257 }, (_, i) => `判据 ${i}`) }] },
    { version: 1, tasks: [{ ...task, checks: [{ kind: 'fileContains', path: absolute, text: '' }] }] },
  ];
  for (const doc of invalid) {
    const file = join(tempDir(), 'invalid.json');
    writeFileSync(file, JSON.stringify(doc));
    const observer = resolveFinalStateObserver(config({ finalStateChecksPath: file }), undefined)!;
    const result = await observer(request());
    assert.equal(result.status, 'error', JSON.stringify(doc));
  }
});

test('检查配置与文件内容读取都有硬上限，超限视为通道错误', async () => {
  const oversizedConfig = join(tempDir(), 'oversized.json');
  writeFileSync(oversizedConfig, Buffer.alloc(1_048_577, 0x20));
  const configObserver = resolveFinalStateObserver(config({ finalStateChecksPath: oversizedConfig }), undefined)!;
  assert.equal((await configObserver(request())).status, 'error');

  const output = join(tempDir(), 'large.txt');
  writeFileSync(output, Buffer.alloc(1_048_577, 0x61));
  const file = checksFile([{ kind: 'fileContains', path: output, text: 'a' }]);
  const fileObserver = resolveFinalStateObserver(config({ finalStateChecksPath: file }), undefined)!;
  assert.equal((await fileObserver(request())).status, 'error');
});

test('配置和文件的精确 1 MiB 上界均可消费', async () => {
  const output = join(tempDir(), 'boundary.txt');
  writeFileSync(output, Buffer.alloc(1_048_576, 0x61));
  const file = checksFile([{ kind: 'fileContains', path: output, text: 'a' }]);
  const padded = JSON.stringify({
    version: 1,
    tasks: [{ goal: GOAL, successCriteria: [CRITERION], checks: [{ kind: 'fileContains', path: output, text: 'a' }] }],
  });
  writeFileSync(file, padded + ' '.repeat(1_048_576 - Buffer.byteLength(padded)));
  const observer = resolveFinalStateObserver(config({ finalStateChecksPath: file }), undefined)!;
  assert.deepEqual(await observer(request()), {
    status: 'pass',
    evidence: '1 independent host-bound final-state checks passed',
    checkpoints: [{ index: 0, kind: 'fileContains', status: 'pass', evidence: `fileContains passed: ${output}` }],
    partialScore: { passed: 1, total: 1, score: 1 },
  });
});

test('任务、判据、检查与文本数量和大小的精确边界生效', async () => {
  const output = join(tempDir(), 'ok');
  writeFileSync(output, 'a'.repeat(4_096));
  const goal = 'g'.repeat(500);
  const criterion = 'c'.repeat(200);
  const maxChecks = Array.from({ length: 256 }, () => ({ kind: 'fileExists', path: output }));
  const maxTasks = Array.from({ length: 256 }, (_, index) => ({
    goal: index === 255 ? goal : `task-${index}`,
    successCriteria: [criterion],
    checks: [{ kind: index === 255 ? 'fileContains' : 'fileExists', path: output, ...(index === 255 ? { text: 'a'.repeat(4_096) } : {}) }],
  }));
  const file = join(tempDir(), 'limits.json');
  writeFileSync(file, JSON.stringify({ version: 1, tasks: maxTasks }));
  const observer = resolveFinalStateObserver(config({ finalStateChecksPath: file }), undefined)!;
  assert.equal((await observer(request([criterion], goal))).status, 'pass');

  writeFileSync(file, JSON.stringify({
    version: 1,
    tasks: [{ goal: GOAL, successCriteria: [CRITERION], checks: maxChecks }],
  }));
  const checksObserver = resolveFinalStateObserver(config({ finalStateChecksPath: file }), undefined)!;
  assert.equal((await checksObserver(request())).status, 'pass');

  const invalid = [
    { goal: 'g'.repeat(501), successCriteria: [CRITERION], checks: maxChecks.slice(0, 1) },
    { goal: GOAL, successCriteria: [criterion, ...Array.from({ length: 256 }, () => 'extra')], checks: maxChecks.slice(0, 1) },
    { goal: GOAL, successCriteria: ['c'.repeat(201)], checks: maxChecks.slice(0, 1) },
    { goal: GOAL, successCriteria: [CRITERION], checks: [...maxChecks, maxChecks[0]] },
    { goal: GOAL, successCriteria: [CRITERION], checks: [{ kind: 'fileContains', path: output, text: 'a'.repeat(4_097) }] },
  ];
  for (const task of invalid) {
    writeFileSync(file, JSON.stringify({ version: 1, tasks: [task] }));
    const invalidObserver = resolveFinalStateObserver(config({ finalStateChecksPath: file }), undefined)!;
    const result = await invalidObserver(request([task.successCriteria[0]], String(task.goal)));
    assert.equal(result.status, 'error', JSON.stringify({ goal: task.goal.length, criteria: task.successCriteria.map(c => c.length), checks: task.checks.length }));
  }
  writeFileSync(file, JSON.stringify({ version: 1, tasks: [...maxTasks, { goal: 'overflow', successCriteria: [CRITERION], checks: maxChecks.slice(0, 1) }] }));
  const tasksObserver = resolveFinalStateObserver(config({ finalStateChecksPath: file }), undefined)!;
  assert.equal((await tasksObserver(request())).status, 'error');
});

test('配置在观察器首次使用时快照，运行中换文件不得改写既有授权', async () => {
  const output = join(tempDir(), 'ok');
  writeFileSync(output, 'ok');
  const file = checksFile([{ kind: 'fileExists', path: output }]);
  const observer = resolveFinalStateObserver(config({ finalStateChecksPath: file }), undefined)!;
  assert.equal((await observer(request())).status, 'pass');
  writeFileSync(file, JSON.stringify({ version: 1, tasks: [] }));
  assert.equal((await observer(request())).status, 'pass');
});

test('buildAllTools 正常组装 run/resume 且不暴露观察参数', () => {
  const cfg = config({ finalStateChecksPath: join(tempDir(), 'missing.json') });
  const tools = buildAllTools(cfg);
  for (const name of ['autonomous_run', 'autonomy_resume']) {
    const tool = tools.find(candidate => candidate.name === name);
    assert.ok(tool, name);
    assert.equal('final_state_observer' in tool.parameters, false);
    assert.equal('final_state_checks' in tool.parameters, false);
    assert.equal('final_state_checks_path' in tool.parameters, false);
  }
});

test('组合终局条件 allOf/anyOf/not 进入生产 autonomous_run，模型不能自铸结果', async () => {
  const dir = tempDir();
  const output = join(dir, 'report.txt');
  const forbidden = join(dir, 'forbidden.txt');
  writeFileSync(output, 'REPORT-READY\napproved');
  const file = checksFile([{
    kind: 'allOf',
    checks: [
      { kind: 'fileExists', path: output, contains: 'report-ready' },
      { kind: 'not', check: { kind: 'fileContains', path: forbidden, text: 'DRAFT' } },
      { kind: 'anyOf', checks: [
        { kind: 'fileExists', path: join(dir, 'missing.txt') },
        { kind: 'fileContains', path: output, text: 'approved' },
      ] },
    ],
  }]);
  const tool = createAutonomousRunTool(config({ finalStateChecksPath: file }), deps());
  const out = await runTool(tool, {
    goal: GOAL,
    success_criteria: [CRITERION],
    max_steps: 1,
    final_state_observation: { status: 'pass' },
    final_state_checks: [{ kind: 'anyOf', checks: [{ kind: 'fileExists', path: 'C:/forged.txt' }] }],
  });
  assert.equal(out.status, 'SUCCESS', JSON.stringify(out));
  assert.equal(out.state_anchor.phase, 'achieved');
  assert.match(out.next_step, /independent final-state observation/);
  assert.equal('final_state_observation' in tool.parameters, false);
  assert.equal('final_state_checks' in tool.parameters, false);
});

test('组合终局条件保持三态语义：not 错误穿透、allOf fail 优先、anyOf 可被真实 pass 救回', async () => {
  const output = join(tempDir(), 'ok.txt');
  writeFileSync(output, 'ok');
  const readEnv = (name: string): string | undefined => {
    if (name === 'BROKEN') throw new Error('synthetic env channel failure');
    if (name === 'GOOD') return 'yes';
    return undefined;
  };
  const observerFor = (check: unknown) => resolveFinalStateObserver(
    config({ finalStateChecksPath: checksFile([check]) }),
    undefined,
    envSystemDeps(readEnv),
  )!;
  const pass = { kind: 'envVar', name: 'GOOD', equals: 'yes' };
  const fail = { kind: 'envVar', name: 'MISSING', equals: 'yes' };
  const error = { kind: 'envVar', name: 'BROKEN', equals: 'yes' };
  const cases: Array<[unknown, string]> = [
    [{ kind: 'not', check: pass }, 'fail'],
    [{ kind: 'not', check: fail }, 'pass'],
    [{ kind: 'not', check: error }, 'error'],
    [{ kind: 'allOf', checks: [pass, { kind: 'fileExists', path: output }] }, 'pass'],
    [{ kind: 'allOf', checks: [error, fail] }, 'fail'],
    [{ kind: 'allOf', checks: [pass, error] }, 'error'],
    [{ kind: 'anyOf', checks: [error, pass] }, 'pass'],
    [{ kind: 'anyOf', checks: [fail, error] }, 'fail'],
    [{ kind: 'anyOf', checks: [error, { kind: 'not', check: error }] }, 'error'],
  ];
  for (const [check, expected] of cases) {
    const result = await observerFor(check)(request());
    assert.equal(result.status, expected, JSON.stringify(check));
  }
});

test('组合终局条件限制总节点数与递归深度，畸形组合零观察', async () => {
  const output = join(tempDir(), 'ok.txt');
  writeFileSync(output, 'ok');
  const leaf = { kind: 'fileExists', path: output };
  const nested = (depth: number): unknown => {
    let value: unknown = leaf;
    for (let index = 0; index < depth; index++) value = { kind: 'not', check: value };
    return value;
  };
  const observerFor = (check: unknown) => resolveFinalStateObserver(
    config({ finalStateChecksPath: checksFile([check]) }), undefined,
  )!;
  assert.equal((await observerFor(nested(16))(request())).status, 'pass');
  assert.equal((await observerFor(nested(17))(request())).status, 'error');
  assert.equal((await observerFor({ kind: 'allOf', checks: Array.from({ length: 255 }, () => leaf) })(request())).status, 'pass');
  const tooManyNodes = await observerFor({ kind: 'allOf', checks: Array.from({ length: 256 }, () => leaf) })(request());
  assert.equal(tooManyNodes.status, 'error');
  assert.match(tooManyNodes.evidence ?? '', /256|limit|nodes/i);

  for (const check of [
    { kind: 'not' },
    { kind: 'not', check: null },
    { kind: 'allOf', checks: [] },
    { kind: 'anyOf', checks: {} },
    { kind: 'allOf', checks: [leaf, { kind: 'unknown' }] },
  ]) {
    const result = await observerFor(check)(request());
    assert.equal(result.status, 'error', JSON.stringify(check));
  }
});

test('生产 autonomous_run 的组合失败撤回 OCR met，autonomy_resume 同样 fail-closed', async () => {
  const dir = tempDir();
  const output = join(dir, 'result.txt');
  writeFileSync(output, 'draft only');
  const checks = [{ kind: 'allOf', checks: [
    { kind: 'fileExists', path: output },
    { kind: 'fileContains', path: output, text: 'REPORT-READY' },
  ] }];
  const cfg = config({ finalStateChecksPath: checksFile(checks) });
  const out = await runTool(createAutonomousRunTool(cfg, deps()), {
    goal: GOAL, success_criteria: [CRITERION], max_steps: 1,
  });
  assertBlocked(out, cfg.autonomyTracePath, /allOf.*fileContains/);

  const trace = join(tempDir(), 'trace.jsonl');
  let words: AutonomousRunDeps['readWords'] = async () => [];
  const first = await runTool(
    createAutonomousRunTool(config({ autonomyTracePath: trace }), deps(words)),
    { goal: GOAL, success_criteria: [CRITERION], max_steps: 1 },
  );
  assert.equal(first.status, 'FAILED');
  words = async () => [{ label: CRITERION, bbox: { x0: 10, y0: 10, x1: 120, y1: 40 }, confidence: 0.99 }];
  const resumed = await runTool(
    createAutonomyResumeTool(config({ autonomyTracePath: trace, finalStateChecksPath: checksFile(checks) }), deps(words)),
    { token: tokenFrom(first) },
  );
  assertBlocked(resumed, trace, /allOf.*fileContains/);
});
