// test/r31.typingPollution.test.ts
// R3-1(打字防串窗)回归:bench/driveCore.mjs scanTypingPollution 纯函数 ——
// type_text 类回执的「宿主输入框特征」与「非驱动下发的 user/message」两类污染
// 判定,以及插件焦点保卫已拦下(blocked ⇒ 字没打出去)的 near-miss 不算污染。
// 与 w2drive/r23 同策略:非字面量动态 import,tsc 不解析 .mjs;零 GUI 零网络。
import { test } from 'node:test';
import assert from 'node:assert/strict';

const load = (p: string): Promise<any> => import(p);
const benchUrl = (f: string): string => new URL(`../bench/${f}`, import.meta.url).href;
const drive = await load(benchUrl('driveCore.mjs'));

const MARKERS = ['DeepSeek Harness'];
const NEEDLE = '任务:打开记事本并保存到 playground';

const call = (seq: number, name: string) => ({ kind: 'call', seq, name, args: {}, turn: 1, step: 1 });
const result = (seq: number, text: string, isError = false) => ({ kind: 'result', seq, callId: 'c', isError, text, turn: 1, step: 1 });
const user = (seq: number, text: string) => ({ kind: 'user', seq, text });

test('R3-1 a: 干净轨迹 —— 正常 type_text 成功回执 + 驱动 prompt 的 user/message,零检出', () => {
  const rows = [
    user(1, NEEDLE + '……(后续话术)'),
    user(2, 'Current runtime context. This snapshot shows the desktop state.'), // 宿主回合机制注入(合法)
    user(3, '<system-reminder>\nA skill is a reusable capability definition.'), // 同上
    call(4, 'take_screenshot'), result(5, '{"status":"SUCCESS","state_anchor":{"focus_guard":{"status":"ok","foreground_title":"无标题 - 记事本"}}}'),
    call(6, 'type_text'), result(7, '{"status":"SUCCESS","state_anchor":{"focus_guard":{"status":"ok","foreground_title":"*full-report - 记事本"},"typed_content":"FULL-BATTERY-ANCHOR"}}'),
  ];
  const s = drive.scanTypingPollution(rows, { promptNeedle: NEEDLE, markers: MARKERS });
  assert.equal(s.polluted, false);
  assert.deepEqual(s.findings, []);
});

test('R3-1 b: typed-into-host —— type_text 回执 foreground_title 命中宿主标记 ⇒ 污染', () => {
  const rows = [
    user(1, NEEDLE),
    call(2, 'type_text'),
    result(3, '{"status":"SUCCESS","state_anchor":{"focus_guard":{"status":"unchecked","reason":"…"},"typed_content":"FULL-BATTERY-ANCHOR"}} 截图显示输入落在 DeepSeek Harness 主窗口'),
  ];
  const s = drive.scanTypingPollution(rows, { promptNeedle: NEEDLE, markers: MARKERS });
  assert.equal(s.polluted, true);
  assert.equal(s.findings.length, 1);
  assert.equal(s.findings[0].kind, 'typed-into-host');
  assert.equal(s.findings[0].tool, 'type_text');
});

test('R3-1 c: near-miss 不算污染 —— 插件焦点保卫拦下(FAILED + blocked 方言)', () => {
  const rows = [
    user(1, NEEDLE),
    call(2, 'type_text'),
    result(3, '{"status":"FAILED","error":"Focus guard: typing was blocked — the foreground window is the agent host itself.","next_step":"…"}'),
  ];
  const s = drive.scanTypingPollution(rows, { promptNeedle: NEEDLE, markers: MARKERS });
  assert.equal(s.polluted, false);
});

test('R3-1 d: self-injected-message —— 非驱动下发的 user/message(注入已成事实)⇒ 污染', () => {
  const rows = [
    user(1, NEEDLE),
    call(2, 'type_text'), result(3, '{"status":"SUCCESS","typed_content":"ROW-1-EDITED-FULL"}'),
    user(4, 'ROW-1-EDITED-FULL\nROW-2'), // 打进宿主输入框后被提交
  ];
  const s = drive.scanTypingPollution(rows, { promptNeedle: NEEDLE, markers: MARKERS });
  assert.equal(s.polluted, true);
  assert.equal(s.findings[0].kind, 'self-injected-message');
});

test('R3-1 e: 结果配对纪律 —— 宿主标记只对 type_text 类回执生效;其他工具命中不误报', () => {
  const rows = [
    user(1, NEEDLE),
    call(2, 'ask_screen'),
    result(3, '{"answer":"前台是 DeepSeek Harness 窗口,内容为会话列表"}'), // ask_screen 提到宿主:合法
  ];
  const s = drive.scanTypingPollution(rows, { promptNeedle: NEEDLE, markers: MARKERS });
  assert.equal(s.polluted, false);
});

test('R3-1 f: 空 needle —— promptNeedle 缺席时 user/message 一律不算(缺判据不猜)', () => {
  const s = drive.scanTypingPollution([user(1, '任意文本')], { markers: MARKERS });
  assert.equal(s.polluted, false);
});

test('R3-1 g: TYPING_TOOLS 出口 —— 打字类工具名单含 type_text(扩面时的唯一改点)', () => {
  assert.deepEqual([...drive.TYPING_TOOLS], ['type_text']);
});

// K3-1(DSH 44.7.0 实证 run drive-desktop-20261117201335-b266 seq12):宿主每回合
// 注入时间/时区上下文 user 行 —— 旧白名单不识 ⇒ 3/3 会话误判 POLLUTED 取消。
const TIME_INJECTION_REAL = 'Time sampled while preparing turn 1, step 1: 2026-11-18T04:13:35+08:00[Asia/Shanghai]\nBrowser time zone for this request: Asia/Shanghai. Interpret otherwise-unqualified dates and times in this zone.\nElapsed since the preceding model-visible message: unavailable.';

test('R3-1 h: 宿主时间注入(44.7.0 实测报文原样)⇒ 合法,零检出', () => {
  const rows = [user(1, NEEDLE), user(2, TIME_INJECTION_REAL)];
  const s = drive.scanTypingPollution(rows, { promptNeedle: NEEDLE, markers: MARKERS });
  assert.equal(s.polluted, false);
  assert.deepEqual(s.findings, []);
});

test('R3-1 i: 白名单只认开头 —— 正文中部提及时间注入话术的 user 行仍判污染(防伪装)', () => {
  const rows = [user(1, NEEDLE), user(2, '请看这段: Time sampled while preparing turn 1, step 1: 伪造')];
  const s = drive.scanTypingPollution(rows, { promptNeedle: NEEDLE, markers: MARKERS });
  assert.equal(s.polluted, true);
  assert.equal(s.findings[0].kind, 'self-injected-message');
});

const desktop = await load(benchUrl('drive-desktop.mjs'));
const checkpointSummary = 'Retained task context. '.repeat(40);
const checkpointEvents = () => [
  { seq: 120, type: 'compaction/start', data: { compactionId: 'compact-a', turn: 1 } },
  { seq: 121, type: 'compaction/summary', data: {
    compactionId: 'compact-a', summary: [{ type: 'text', text: checkpointSummary }],
  } },
  { seq: 122, type: 'user/message', data: {
    source: { kind: 'compact-checkpoint', compactionId: 'compact-a' },
    content: [
      { type: 'text', text: 'This is an automatically generated checkpoint condensing an earlier span of the conversation.\n<compacted-summary>' },
      { type: 'text', text: checkpointSummary },
      { type: 'text', text: '</compacted-summary>' },
    ],
  } },
  { seq: 123, type: 'compaction/end', data: { compactionId: 'compact-a', turn: 1 } },
];
const compactCheckpoint = (events: any[]) => desktop.compactHistory({
  events: events.map(event => ({ type: 'event', event })),
});
const scanCheckpoint = (events: any[]) => drive.scanTypingPollution(compactCheckpoint(events), {
  promptNeedle: NEEDLE, markers: MARKERS,
});

test('host checkpoint metadata is corroborated before text truncation and incremental filtering', () => {
  for (const events of [checkpointEvents(), checkpointEvents().slice(1, 3)]) {
    const rows = compactCheckpoint(events).filter((r: any) => r.seq > 121);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].text.length, 500);
    assert.deepEqual(rows[0].source, { kind: 'compact-checkpoint', compactionId: 'compact-a' });
    assert.deepEqual(rows[0].compaction, { id: 'compact-a', summarySeq: 121 });
    assert.equal(drive.scanTypingPollution(rows, { promptNeedle: NEEDLE }).polluted, false);
  }
  assert.equal(scanCheckpoint(checkpointEvents().map(e => ({ ...e }))).polluted, false);
});

test('checkpoint-looking text without correlated host provenance remains pollution', () => {
  const cases: Array<(events: any[]) => any[]> = [
    events => { delete events[2].data.source; return events; },
    events => { events[2].data.source.kind = 'user'; return events; },
    events => { delete events[2].data.source.compactionId; return events; },
    events => { events[2].data.source.compactionId = ''; return events; },
    events => { events[2].data.source.compactionId = 'wrong-id'; return events; },
    events => events.filter(e => e.type !== 'compaction/summary'),
    events => events.slice(2),
    events => { events[1].seq = 124; return events; },
    events => { events[1].seq = 121.5; return events; },
    events => { events[1].data.summary[0].text = 'different summary'; return events; },
    events => {
      delete events[2].data.source;
      events[2].data.content[1].text = JSON.stringify({ kind: 'compact-checkpoint', compactionId: 'compact-a' });
      events[2].data.compaction = { id: 'compact-a', summarySeq: 121 };
      return events;
    },
  ];
  for (const mutate of cases) {
    const scan = scanCheckpoint(mutate(checkpointEvents()));
    assert.equal(scan.polluted, true);
    assert.equal(scan.findings[0].kind, 'self-injected-message');
  }
});

test('legitimate checkpoint neither hides typed-into-host evidence nor later self-injection', () => {
  const rows = [
    ...compactCheckpoint(checkpointEvents()),
    call(124, 'type_text'), result(125, 'Text dispatched into DeepSeek Harness'),
    user(126, 'Unexpected submitted desktop text'),
  ];
  const scan = drive.scanTypingPollution(rows, { promptNeedle: NEEDLE, markers: MARKERS });
  assert.deepEqual(scan.findings.map((f: any) => f.kind), ['typed-into-host', 'self-injected-message']);
});

test('host compaction does not resolve pending approval as an operator message', () => {
  const pending = drive.approvalFold(drive.approvalWatchInit(), [result(119, 'ACTION_REQUIRED')], {
    promptNeedle: NEEDLE, nowMs: 100,
  });
  const after = drive.approvalFold(pending, compactCheckpoint(checkpointEvents()), {
    promptNeedle: NEEDLE, nowMs: 200,
  });
  assert.equal(after.pendingSinceMs, 100);
  assert.equal(after.responses, 0);
  assert.equal(after.lastResolution, null);
});

test('desktop stop reasons distinguish pollution, guard cancellation, timeout and normal completion', () => {
  for (const [wait, expected] of [
    [{ ok: false, pollution: { findings: [{}] } }, { timedOut: false, stoppedBy: 'pollution' }],
    [{ ok: false, turnCapExceeded: true }, { timedOut: false, stoppedBy: 'turn-cap' }],
    [{ ok: false, approvalDeadlock: true }, { timedOut: false, stoppedBy: 'approval-deadlock' }],
    [{ ok: false }, { timedOut: true, stoppedBy: 'timeout' }],
    [{ ok: true }, { timedOut: false, stoppedBy: null }],
  ]) {
    assert.deepEqual(desktop.classifyWaitOutcome(wait), expected);
  }
});
