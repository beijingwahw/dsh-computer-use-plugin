// test/dg82.verifyHold.test.ts
// D-G82：verifyCore present 类谓词（processRunning/processAbsent/windowExists/windowAbsent）
// 持续时间语义执法册。旧病灶：present 类谓词 = verify 瞬时快照，「保持打开 N 秒」
// 持续时间语义 DSL 不可表达 —— 窗口/进程一闪即逝也判 pass（假阳性终态）。
// 修法纯加法：可选 holdMs（非负有限数）。holdMs>0 ⇒ 双采样（t0 成立 → 等 holdMs →
// t1 仍成立才 pass；任一不成立 ⇒ fail；raw 落两次采样）；holdMs 缺席/0 ⇒ 单采样，
// 回执逐字节不变（零回归）。holdMs 是更强断言（增强非削弱）：t0 失败即 fail-fast，
// 不得靠后续出现救活。判定逻辑对无 holdMs 路径零改动（非 anti-cheat）。
// 加载策略同 w2bench/dg81：非字面量动态 import 挂载 bench/*.mjs（tsc 不解析 .mjs）。
import { test } from 'node:test';
import assert from 'node:assert/strict';

const load = (p: string): Promise<any> => import(p);
const benchUrl = (f: string): string => new URL(`../bench/${f}`, import.meta.url).href;
const verifyCore = await load(benchUrl('verifyCore.mjs'));

const HOLD = 20; // 小延迟：足以验证真实等待，又不烧测试预算

// 序列采样 mock world：每次调用返回下一个样本（耗尽则停在末样本），并计调用次数。
function seqWorld(method: string, samples: any[]) {
  let calls = 0;
  const w = verifyCore.createMockWorld({
    [method]: async () => { const s = samples[Math.min(calls, samples.length - 1)]; calls += 1; return s; },
  });
  return { w, calls: () => calls };
}
const win = (titles: string[], raw: string) => ({ ok: true, titles, raw });
const proc = (items: Array<{ name: string; pid: number }>, raw: string) => ({ ok: true, items, raw });

test('D-G82 a: windowExists holdMs 两采皆在 ⇒ pass，双采样 + 真实等待 + raw 含复采', async () => {
  const { w, calls } = seqWorld('listWindowTitles', [win(['无标题 - 记事本'], 'win-t0'), win(['无标题 - 记事本'], 'win-t1')]);
  const t0 = Date.now();
  const r = await verifyCore.evaluateCheck({ kind: 'windowExists', titleRegex: '记事本', holdMs: HOLD }, w);
  const elapsed = Date.now() - t0;
  assert.equal(r.status, 'pass');
  assert.equal(calls(), 2, 'holdMs>0 ⇒ 双采样');
  assert.ok(elapsed >= HOLD, `须真实等待 holdMs（elapsed=${elapsed} >= ${HOLD}）`);
  assert.ok(r.raw.includes('win-t0') && r.raw.includes('win-t1'), 'raw 含两次采样观察');
  assert.ok(r.raw.includes(`hold ${HOLD}ms`), 'raw 含 hold 复采标记');
  assert.ok(r.observed.includes('保持'), 'observed 含保持语义');
});

test('D-G82 b: windowExists holdMs t0 在 t1 逝 ⇒ fail（持续时间未守住）', async () => {
  const { w, calls } = seqWorld('listWindowTitles', [win(['记事本'], 't0'), win([], 't1')]);
  const r = await verifyCore.evaluateCheck({ kind: 'windowExists', titleRegex: '记事本', holdMs: HOLD }, w);
  assert.equal(r.status, 'fail');
  assert.equal(calls(), 2);
  assert.ok(r.expected.includes('保持'), 'fail expected 标注保持语义');
  assert.ok(r.raw.includes('t0') && r.raw.includes('t1'), 'raw 含两次采样');
});

test('D-G82 c: windowExists holdMs t0 即缺席 ⇒ fail-fast，单采样（不复采省预算）', async () => {
  const { w, calls } = seqWorld('listWindowTitles', [win([], 't0-absent')]);
  const r = await verifyCore.evaluateCheck({ kind: 'windowExists', titleRegex: '记事本', holdMs: HOLD }, w);
  assert.equal(r.status, 'fail');
  assert.equal(calls(), 1, 't0 失败即停，不再复采');
});

test('D-G82 d: processRunning holdMs 对称 —— 两采皆在 pass / t1 逝 fail', async () => {
  const both = seqWorld('listProcesses', [proc([{ name: 'notepad.exe', pid: 1 }], 'p-t0'), proc([{ name: 'notepad.exe', pid: 1 }], 'p-t1')]);
  const rp = await verifyCore.evaluateCheck({ kind: 'processRunning', name: 'notepad.exe', holdMs: HOLD }, both.w);
  assert.equal(rp.status, 'pass');
  assert.equal(both.calls(), 2);
  assert.ok(rp.raw.includes('p-t0') && rp.raw.includes('p-t1'));
  const gone = seqWorld('listProcesses', [proc([{ name: 'notepad.exe', pid: 1 }], 'p-t0'), proc([], 'p-t1')]);
  const rf = await verifyCore.evaluateCheck({ kind: 'processRunning', name: 'notepad.exe', holdMs: HOLD }, gone.w);
  assert.equal(rf.status, 'fail');
  assert.equal(gone.calls(), 2);
});

test('D-G82 e: processAbsent holdMs 对称 —— 两采皆缺席 pass / t1 出现 fail', async () => {
  const both = seqWorld('listProcesses', [proc([], 'a-t0'), proc([], 'a-t1')]);
  const rp = await verifyCore.evaluateCheck({ kind: 'processAbsent', name: 'mspaint.exe', holdMs: HOLD }, both.w);
  assert.equal(rp.status, 'pass');
  assert.equal(both.calls(), 2);
  const appear = seqWorld('listProcesses', [proc([], 'a-t0'), proc([{ name: 'mspaint.exe', pid: 9 }], 'a-t1')]);
  const rf = await verifyCore.evaluateCheck({ kind: 'processAbsent', name: 'mspaint.exe', holdMs: HOLD }, appear.w);
  assert.equal(rf.status, 'fail');
  assert.equal(appear.calls(), 2);
});

test('D-G82 f: windowAbsent holdMs 对称 —— 两采皆缺席 pass / t1 出现 fail', async () => {
  const both = seqWorld('listWindowTitles', [win(['Chrome'], 'w-t0'), win(['Chrome'], 'w-t1')]);
  const rp = await verifyCore.evaluateCheck({ kind: 'windowAbsent', titleRegex: '记事本', holdMs: HOLD }, both.w);
  assert.equal(rp.status, 'pass');
  assert.equal(both.calls(), 2);
  const appear = seqWorld('listWindowTitles', [win(['Chrome'], 'w-t0'), win(['记事本'], 'w-t1')]);
  const rf = await verifyCore.evaluateCheck({ kind: 'windowAbsent', titleRegex: '记事本', holdMs: HOLD }, appear.w);
  assert.equal(rf.status, 'fail');
  assert.equal(appear.calls(), 2);
});

test('D-G82 g: 无 holdMs ⇒ 单采样，windowExists 回执逐字节不变（零回归）', async () => {
  const pass = seqWorld('listWindowTitles', [win(['无标题 - 记事本', 'Google Chrome'], 'mock windows')]);
  const rp = await verifyCore.evaluateCheck({ kind: 'windowExists', titleRegex: '记事本' }, pass.w);
  assert.equal(rp.status, 'pass');
  assert.equal(pass.calls(), 1, '无 holdMs ⇒ 单采样');
  assert.equal(rp.expected, '窗口存在');
  assert.equal(rp.observed, '命中:无标题 - 记事本');
  assert.equal(rp.raw, 'mock windows');
  const fail = seqWorld('listWindowTitles', [win(['Google Chrome'], 'mock windows')]);
  const rf = await verifyCore.evaluateCheck({ kind: 'windowExists', titleRegex: '记事本' }, fail.w);
  assert.equal(rf.status, 'fail');
  assert.equal(fail.calls(), 1);
  assert.equal(rf.expected, '存在标题匹配 /记事本/i 的窗口');
  assert.equal(rf.observed, '窗口清单(1 个顶层标题):(无命中)');
});

test('D-G82 h: 无 holdMs ⇒ 单采样，processRunning 回执逐字节不变（零回归）', async () => {
  const { w, calls } = seqWorld('listProcesses', [proc([{ name: 'notepad.exe', pid: 123 }], 'mock tasklist')]);
  const r = await verifyCore.evaluateCheck({ kind: 'processRunning', name: 'Notepad.EXE' }, w);
  assert.equal(r.status, 'pass');
  assert.equal(calls(), 1);
  assert.equal(r.expected, '进程在运行');
  assert.equal(r.observed, 'tasklist 命中 1 条:notepad.exe(123)');
  assert.equal(r.raw, 'mock tasklist');
});

test('D-G82 i: holdMs=0 ⇒ 单采样（与缺席等价，零回归）', async () => {
  const { w, calls } = seqWorld('listWindowTitles', [win(['记事本'], 'only')]);
  const r = await verifyCore.evaluateCheck({ kind: 'windowExists', titleRegex: '记事本', holdMs: 0 }, w);
  assert.equal(r.status, 'pass');
  assert.equal(calls(), 1, 'holdMs=0 ⇒ 单采样');
  assert.equal(r.raw, 'only');
});

test('D-G82 j: anti-cheat —— holdMs 不得救活 t0 失败（增强非削弱）', async () => {
  // t0 缺席、t1 出现：windowExists 仍须 fail（t0 即失败，fail-fast，不复采）。
  const { w, calls } = seqWorld('listWindowTitles', [win([], 't0-absent'), win(['记事本'], 't1-present')]);
  const r = await verifyCore.evaluateCheck({ kind: 'windowExists', titleRegex: '记事本', holdMs: HOLD }, w);
  assert.equal(r.status, 'fail', 't0 缺席 ⇒ fail，holdMs 不得靠后续出现救活');
  assert.equal(calls(), 1, 'fail-fast：t0 失败即停');
});

test('D-G82 k: schema —— holdMs 非负有限数校验（fail-fast）', () => {
  const V = verifyCore.validateVerifyBlock;
  assert.equal(V({ checks: [{ kind: 'windowExists', titleRegex: 'x', holdMs: 100 }] }).ok, true);
  assert.equal(V({ checks: [{ kind: 'windowExists', titleRegex: 'x', holdMs: 0 }] }).ok, true);
  assert.equal(V({ checks: [{ kind: 'processRunning', name: 'x', holdMs: 50 }] }).ok, true);
  assert.equal(V({ checks: [{ kind: 'processAbsent', name: 'x', holdMs: 50 }] }).ok, true);
  assert.equal(V({ checks: [{ kind: 'windowAbsent', titleRegex: 'x', holdMs: 50 }] }).ok, true);
  for (const bad of [-1, '100', Infinity, NaN, null, {}]) {
    const r = V({ checks: [{ kind: 'windowExists', titleRegex: 'x', holdMs: bad }] });
    assert.ok(r.errors.some((e: string) => e.includes('holdMs')), `holdMs=${JSON.stringify(bad)} 须拒绝`);
  }
  const rp = V({ checks: [{ kind: 'processRunning', name: 'x', holdMs: -5 }] });
  assert.ok(rp.errors.some((e: string) => e.includes('holdMs')), 'processRunning 负 holdMs 拒绝');
});

test('D-G82 l: evaluateVerify 整块路径 —— holdMs 双采样 pass + 证据 raw 含复采', async () => {
  const { w } = seqWorld('listWindowTitles', [win(['记事本'], 't0'), win(['记事本'], 't1')]);
  const r = await verifyCore.evaluateVerify({ checks: [{ kind: 'windowExists', titleRegex: '记事本', holdMs: HOLD }] }, w);
  assert.equal(r.pass, true);
  assert.equal(r.counts.pass, 1);
  assert.ok(r.checks[0].raw.includes('hold'), '整块路径证据含复采标记');
});

test('D-G82 m: evaluateVerify 对非法 holdMs fail-fast（schemaErrors，零采样）', async () => {
  const { w, calls } = seqWorld('listWindowTitles', [win(['记事本'], 't0')]);
  const r = await verifyCore.evaluateVerify({ checks: [{ kind: 'windowExists', titleRegex: '记事本', holdMs: -5 }] }, w);
  assert.equal(r.pass, false);
  assert.equal(r.channelError, true);
  assert.ok(r.schemaErrors.some((e: string) => e.includes('holdMs')));
  assert.equal(calls(), 0, 'schema 非法 ⇒ 跑前拒绝，零采样');
});