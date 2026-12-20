// test/dg52.vlmUsage.test.ts
// D-G52（ἈΓΩΝ·D-ΑΓ-12，R2-8 GAP-5）：事件流 VLM token 数保真 —— 成本面从「锚估」升「实测」。
//
// 根因：VLM 调用的 token 用量在 glmClient 结果面（res.usage）早已在场，但
// ① ask_screen 的工具锚点不透传；② drive trimEvents 裁剪只保 ts；
// ③ analyzeCore.vlmMeterFromEvents 无 token 面 —— 离线管线（session-events →
// vlm-meter 切片）只能按调用数锚估成本。
//
// 修法（D-G53 ts 同构三件）：
//   · 生产面：ask_screen 锚点透传 vlm_usage{promptTokens,completionTokens}
//    （res.usage 缺席 ⇒ 不产空壳 —— 零回归）；
//   · 裁剪面：trimEvents 在截断前从 data（顶层 ∪ state_anchor 内）提取
//     vlm_usage 落顶层字段（1200 字符截断免疫 —— D-G53 同律）；
//   · 消费面：vlmMeterFromEvents 增 tokens 面（samples/prompt/completion 累计）
//     ——usage 缺席 ⇒ samples 0 + 诚实注记（成本面回落锚估，不伪造）。
// 全离线确定性：假 client + 假事件帧，零网络零时钟。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAskScreenTool } from '../src/tools/askScreen.ts';
import type { Config } from '../src/config.ts';

const load = (p: string): Promise<any> => import(p);
const benchUrl = (f: string): string => new URL(`../bench/${f}`, import.meta.url).href;
const drive = await load(benchUrl('driveCore.mjs'));
const core = await load(benchUrl('analyzeCore.mjs'));

type Exec = (a: unknown) => Promise<string>;
const exec = (t: unknown): Exec => (t as unknown as { execute: Exec }).execute;
async function runJson(t: unknown, args: unknown): Promise<any> {
  return JSON.parse(await exec(t)(args));
}

const frame = (
  seq: number, type: string, data: Record<string, unknown>, eventExtra: Record<string, unknown> = {},
): any => ({ type: 'event', event: { seq, type, data, ...eventExtra } });

const T0 = 1700000000000; // epoch ms（extractTs 量级阈 >1e12）

async function tinyJpeg(): Promise<Buffer> {
  const { default: sharp } = await import('sharp');
  return sharp({ create: { width: 4, height: 4, channels: 3, background: { r: 90, g: 90, b: 90 } } })
    .jpeg().toBuffer();
}

// ═══ ① 生产面：ask_screen 锚点透传 vlm_usage；usage 缺席 ⇒ 不产空壳 ═══

test('D-G52①: ask_screen 锚点透传 vlm_usage —— 服务端 usage 在场则回执携带', async () => {
  const tool = createAskScreenTool({} as Config, {
    capture: async () => tinyJpeg(),
    client: {
      chat: async () => ({
        ok: true as const, text: '一个对话框开着', model: 'glm-4v-flash', latencyMs: 5,
        usage: { promptTokens: 120, completionTokens: 30 },
      }),
    } as never,
  });
  const out = await runJson(tool, { question: '屏幕上有什么？' });
  assert.equal(out.status, 'SUCCESS');
  assert.deepEqual(out.state_anchor.vlm_usage, { promptTokens: 120, completionTokens: 30 },
    'usage 必须透传进锚点（修复前：字段缺席）');
});

test('D-G52①b: 零回归 —— 服务端 usage 缺席 ⇒ 锚点不产 vlm_usage 空壳', async () => {
  const tool = createAskScreenTool({} as Config, {
    capture: async () => tinyJpeg(),
    client: {
      chat: async () => ({ ok: true as const, text: '答案', model: 'm', latencyMs: 5 }),
    } as never,
  });
  const out = await runJson(tool, { question: 'q' });
  assert.equal(out.status, 'SUCCESS');
  assert.equal('vlm_usage' in out.state_anchor, false, 'usage 缺席 ⇒ 不产空壳（glmClient 同律）');
});

// ═══ ② 裁剪面：trimEvents 顶层提拉 vlm_usage（截断免疫，D-G53 同律）═══

test('D-G52②: data >1200 字符且 vlm_usage 在尾部 —— 截断后的 data 串确实丢键，但顶层保真', () => {
  // 真实形态：result 的锚 JSON（含 state_anchor.vlm_usage）排在 2000 字符长文本之后
  const big = {
    callId: 'c1', blob: 'x'.repeat(2000),
    state_anchor: { vlm_usage: { promptTokens: 120, completionTokens: 30 } },
    ts: T0,
  };
  const rows = drive.trimEvents({ events: [frame(1, 'tool/result', big)] });
  assert.ok(rows[0].data.length <= 1200, 'data 仍 1200 封顶（截断律不变）');
  assert.ok(!rows[0].data.includes('vlm_usage'), '截断后的 data 串确实丢 usage 键（截断危害真实）');
  assert.deepEqual(rows[0].vlm_usage, { promptTokens: 120, completionTokens: 30 },
    '顶层 vlm_usage 须在截断前抽取保真（修复前：undefined）');
  assert.equal(rows[0].ts, T0, 'ts 保真不回归（D-G53 律不受本件影响）');
  // data 顶层直挂（非 state_anchor 内）同律提拉
  const rowsB = drive.trimEvents({ events: [frame(2, 'tool/result', { vlm_usage: { promptTokens: 7, completionTokens: 3 } })] });
  assert.deepEqual(rowsB[0].vlm_usage, { promptTokens: 7, completionTokens: 3 }, '顶层直挂同律');
  // 零回归：无 usage ⇒ 不产 vlm_usage 字段（旧行逐字节不变）
  const rowsC = drive.trimEvents({ events: [frame(3, 'tool/call', { name: 'read_text', callId: 'x1' })] });
  assert.equal('vlm_usage' in rowsC[0], false, '无 usage ⇒ 零新增字段');
});

// ═══ ③ 管线实证：trimEvents → vlmMeterFromEvents —— token 面可数 ═══

test('D-G52③: 管线 trimEvents→vlmMeterFromEvents —— tokens 面累计（截断位保真后）', () => {
  const bigResult = (callId: string, ts: number, p: number, c: number): Record<string, unknown> => ({
    message: { content: [{ toolCallId: callId, isError: false, text: 'y'.repeat(2000) }] },
    state_anchor: { vlm_usage: { promptTokens: p, completionTokens: c } },
    ts,
  });
  const raw = { events: [
    frame(1, 'tool/call', { name: 'ask_screen', callId: 'c1', ts: T0 }),
    frame(2, 'tool/result', bigResult('c1', T0 + 2500, 120, 30)),
    frame(3, 'tool/call', { name: 'ask_screen', callId: 'c2', ts: T0 + 3000 }),
    frame(4, 'tool/result', bigResult('c2', T0 + 3400, 80, 20)),
  ] };
  const m = core.vlmMeterFromEvents(drive.trimEvents(raw));
  assert.equal(m.calls, 2);
  assert.equal(m.latency.samples, 2, 'ts 面（D-G53）不回归');
  assert.deepEqual(m.tokens, { samples: 2, prompt: 200, completion: 50 },
    'token 面累计：两样本 prompt 120+80 / completion 30+20（修复前：面缺席）');
});

// ═══ ④ 零回归：无 usage ⇒ 诚实缺席注记；旧字段不变 ═══

test('D-G52④: 零回归 —— 无 usage 事件 tokens 面 samples=0 + 注记；calls/latency/byKind 旧面不变', () => {
  const raw = { events: [
    frame(1, 'tool/call', { name: 'ask_screen', callId: 'c1', ts: T0 }),
    frame(2, 'tool/result', { message: { content: [{ toolCallId: 'c1', isError: false }] }, ts: T0 + 100 }),
  ] };
  const m = core.vlmMeterFromEvents(drive.trimEvents(raw));
  assert.equal(m.calls, 1);
  assert.equal(m.tokens.samples, 0);
  assert.equal(m.tokens.prompt, null);
  assert.equal(m.tokens.completion, null);
  assert.ok(typeof m.tokens.note === 'string' && m.tokens.note.length > 0,
    '缺席注记在场（成本面回落锚估的诚实声明）');
  assert.equal(m.latency.samples, 1);
  // 独立性半面：result 无 ts 但有 usage ⇒ 延迟缺席照旧、token 面照数（两面互不绑架）
  const raw2 = { events: [
    frame(1, 'tool/call', { name: 'ask_screen', callId: 'c1' }),
    frame(2, 'tool/result', { vlm_usage: { promptTokens: 10, completionTokens: 4 } }),
  ] };
  const m2 = core.vlmMeterFromEvents(drive.trimEvents(raw2));
  assert.equal(m2.latency.samples, 0, 'ts 缺席 ⇒ 延迟面照旧缺席');
  assert.deepEqual(m2.tokens, { samples: 1, prompt: 10, completion: 4 }, 'usage 在场 ⇒ token 面照数');
});
