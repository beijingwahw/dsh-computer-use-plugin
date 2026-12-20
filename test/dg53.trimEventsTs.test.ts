// test/dg53.trimEventsTs.test.ts
// D-G53（ἈΓΩΝ·D-ΑΓ-13，R1-7 家族）：drive trimEvents 裁剪保 ts —— vlm-meter 延迟面证据保真。
//   根因：trimEvents（drive-hardened/drive-desktop 两处重复定义）裁剪事件流时只保
//   seq/type/turn/step/name/data(1200 字符封顶)，丢 ts ⇒ session-events.jsonl 无 ts ⇒
//   analyzeCore.vlmMeterFromEvents 的 call→result 延迟样本空 ⇒ p50/p95=null（诚实缺席，
//   但本可数）。ts 丢失两形态：① ts 在 event/entry 顶层（trimEvents 根本不采）；
//   ② ts 在大 tool/result data 尾部（message.content 长文本/screenshot  payload 把 ts
//   挤出 1200 字符截断窗）。journal 侧 ts 由 journalWindow 保 raw 行不受影响；本修针对
//   session-events 面。
//   修法：trimEvents 收编入 driveCore（共享纯核，eventCapture 同族），裁剪前从
//   event/entry/data 三处提取 ts 落为顶层字段（避免 1200 字符截断丢 ts）；两 drive 脚本
//   改 import（消重复，单一事实源）。下游 extractTs 据此算延迟。ts 缺席 ⇒ null（诚实不伪造）。
//   离线实证：trimEvents 纯函数保 ts（三位置 + 大数据截断位）+ 管线 trimEvents→
//   vlmMeterFromEvents 算出 p50/p95（非 null）+ 零回归（无 ts ⇒ null，旧字段逐字节不变）。
//   真机批 p50/p95 实数填充待下次长跑基线重固化（冻结 artifact 不改）；journal 切片
//   缺席（多窗同族）属 D-G59 家族另案 —— 故记部分闭环。
// 全离线确定性：纯函数，零 IO/零网络/零时钟（r61 同方言）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const load = (p: string): Promise<any> => import(p);
const benchUrl = (f: string): string => new URL(`../bench/${f}`, import.meta.url).href;
const drive = await load(benchUrl('driveCore.mjs'));
const core = await load(benchUrl('analyzeCore.mjs'));

// session/page 帧形状（r61 同方言）：{type:'event',event:{seq,type,data}}
const frame = (
  seq: number, type: string, data: Record<string, unknown>, eventExtra: Record<string, unknown> = {},
): any => ({ type: 'event', event: { seq, type, data, ...eventExtra } });

const T0 = 1700000000000; // epoch ms（extractTs 量级阈 >1e12）

// ═══ ① trimEvents 保 ts —— 三位置（event 顶层 / data 内 / entry 顶层）═══

test('D-G53①: trimEvents 保 ts —— event.ts / data.ts / entry.ts 三位置皆落顶层 ts', () => {
  // event 顶层 ts（旧 trimEvents 根本不采顶层 ts）
  const a = drive.trimEvents({ events: [frame(1, 'tool/call', { callId: 'c1' }, { ts: T0 })] });
  assert.equal(a[0].ts, T0, 'event.ts 必须保（顶层位置）');
  // data 内 ts
  const b = drive.trimEvents({ events: [frame(2, 'tool/call', { callId: 'c2', ts: T0 + 1 })] });
  assert.equal(b[0].ts, T0 + 1, 'data.ts 必须保（payload 位置）');
  // entry(frame) 顶层 ts
  const c = drive.trimEvents({ events: [{ type: 'event', ts: T0 + 2, event: { seq: 3, type: 'tool/call', data: {} } }] });
  assert.equal(c[0].ts, T0 + 2, 'entry.ts 必须保（帧顶层位置）');
  // 别名键（extractTs 同词表 timestamp/at/time）亦保
  const d = drive.trimEvents({ events: [frame(4, 'tool/call', { callId: 'c4', timestamp: T0 + 3 })] });
  assert.equal(d[0].ts, T0 + 3, 'timestamp 别名必须保（extractTs 同词表）');
});

// ═══ ② 大数据截断位 ts 不丢（裁剪前抽取）—— 截断危害真实性的铁证 ═══

test('D-G53②: data >1200 字符且 ts 在尾部 —— 截断后的 data 串确实丢 ts，但顶层 ts 保真', () => {
  // ts 在 2000+ 字符长文本之后 ⇒ JSON.stringify 把 ts 排在尾部 ⇒ slice(0,1200) 必截掉
  const big = { callId: 'c1', blob: 'x'.repeat(2000), ts: T0 };
  const rows = drive.trimEvents({ events: [frame(1, 'tool/result', big)] });
  assert.ok(rows[0].data.length <= 1200, 'data 仍 1200 封顶（截断律不变）');
  // 铁证：ts 键排在 2000 字符 blob 之后 ⇒ 1200 截断窗内根本不含 "ts" 键
  // （截断串非合法 JSON，不可 JSON.parse；下游 parseEventData try/catch 降级读顶层 row.ts）
  assert.ok(!rows[0].data.includes('"ts"'), '截断后的 data 串确实丢 ts 键（截断危害真实）');
  // 但顶层 ts 在裁剪前已抽取 ⇒ 保真
  assert.equal(rows[0].ts, T0, '顶层 ts 须在截断前抽取保真（修复前：undefined）');
});

// ═══ ③ 管线实证：trimEvents → vlmMeterFromEvents 算出 p50/p95（非 null）═══

test('D-G53③: 管线 trimEvents→vlmMeterFromEvents —— 大 result data 截断位 ts 保真后延迟可数', () => {
  // 真实形态：VLM 族 call/result 配对；result 携长文本 payload（ts 在尾部，旧版被截断丢）
  const bigResult = (name: string, callId: string, ts: number): Record<string, unknown> => ({
    name,
    message: { content: [{ toolCallId: callId, isError: false, text: 'y'.repeat(2000) }] },
    ts, // ts 在 2000 字符文本之后 ⇒ 超 1200 截断窗
  });
  const raw = { events: [
    frame(1, 'tool/call', { name: 'click_element', callId: 'c1', ts: T0 }),
    frame(2, 'tool/result', bigResult('click_element', 'c1', T0 + 2500)),
    frame(3, 'tool/call', { name: 'zoom_inspect', callId: 'c2', ts: T0 + 3000 }),
    frame(4, 'tool/result', bigResult('zoom_inspect', 'c2', T0 + 3400)),
  ] };
  const trimmed = drive.trimEvents(raw);
  const m = core.vlmMeterFromEvents(trimmed);
  assert.equal(m.calls, 2);
  assert.equal(m.latency.samples, 2, 'ts 保真 ⇒ 延迟样本非空（修复前：result ts 被截断 ⇒ 0）');
  assert.equal(m.latency.p50, 2500); // 最近邻秩法:[400,2500] 的 0.5 分位 → 秩 1（w2analyze 同律）
  assert.equal(m.latency.p95, 2500);
});

// ═══ ④ 零回归：无 ts ⇒ null（诚实缺席）；旧字段逐字节不变 ═══

test('D-G53④: 零回归 —— 无 ts 事件 ts=null/延迟诚实缺席；seq/type/turn/step/name/data 旧字段不变', () => {
  const data = { name: 'read_text', callId: 'x1', turn: 2, step: 3 };
  const raw = { events: [
    frame(1, 'tool/call', data),
    frame(2, 'tool/result', { name: 'read_text', callId: 'x1' }),
  ] };
  const rows = drive.trimEvents(raw);
  assert.equal(rows[0].ts, null, '无 ts ⇒ null（不伪造时钟）');
  // 旧字段逐字节不变（加 ts 字段是纯加法，不动既有证据形状）
  assert.equal(rows[0].seq, 1);
  assert.equal(rows[0].type, 'tool/call');
  assert.equal(rows[0].turn, 2);
  assert.equal(rows[0].step, 3);
  assert.equal(rows[0].name, 'read_text');
  assert.equal(rows[0].data, JSON.stringify(data));
  const m = core.vlmMeterFromEvents(rows);
  assert.equal(m.calls, 1);
  assert.equal(m.latency.samples, 0);
  assert.equal(m.latency.p50, null, '无 ts ⇒ 延迟诚实缺席（计数照常，不伪造）');
});

// ═══ ⑤ 两 drive 脚本收编 import（消重复，单一事实源）═══

test('D-G53⑤: drive-hardened/drive-desktop 改 import driveCore.trimEvents（本地重复定义已消）', () => {
  for (const f of ['drive-hardened.mjs', 'drive-desktop.mjs']) {
    const src = readFileSync(new URL(`../bench/${f}`, import.meta.url), 'utf8');
    assert.ok(!/function trimEvents\(/.test(src), `${f} 不应再有本地 trimEvents 定义（收编入 driveCore 单一事实源）`);
    assert.ok(
      /import\s*\{[^}]*\btrimEvents\b[^}]*\}\s*from\s*'\.\/driveCore\.mjs'/.test(src),
      `${f} 必须从 driveCore import trimEvents`,
    );
  }
});