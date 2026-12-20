// test/akme4.expectAnchoring.test.ts
// ΑΚΜΗ-4（判据名字锚定 + T23 解绑）：D-G69 / D-G78 闭案执法。
// 病灶（R5-6 F1 + R6-5 §3 敌意审计）：expect 旧律以轨迹 JSON 全文为 haystack ——
// prompt/assistant 回声里的工具名自身满足 expect，工具从未被调用也可 pass
// （10 个 PASS 任务 17 条 expect 100% 回声）；判据不可信污染一切下游信号。
// D-G78：T23（known-limitation 计划内 FAIL 锚）的编排器 files 前置核 T22 产物
// auto-goal.txt ⇒ T22 FAIL 未落盘时 T23 blocked，FAIL 证据断供。
import { test } from 'node:test';
import assert from 'node:assert/strict';

const load = (p: string): Promise<any> => import(p);
const benchUrl = (f: string): string => new URL(`../bench/${f}`, import.meta.url).href;
const drive = await load(benchUrl('driveCore.mjs'));
const orch = await load(benchUrl('orchestrCore.mjs'));

// ── A. isBareToolName：universe 门防自然词误升格 ──
test('ΑΚΜΗ-4 a: 裸工具名判别 —— 蛇形标识符 ∧ 在册', () => {
  assert.equal(drive.isBareToolName('type_text'), true);
  assert.equal(drive.isBareToolName('take_screenshot'), true);
  assert.equal(drive.isBareToolName('start_complex_task'), true);
  // 自然词（无下划线）不升格 —— 旧正则律保持
  assert.equal(drive.isBareToolName('settings'), false);
  assert.equal(drive.isBareToolName('notepad'), false);
  // 大写/空格/数字开头/正则形态全走旧路
  assert.equal(drive.isBareToolName('ACTION_REQUIRED'), false);
  assert.equal(drive.isBareToolName('Visible windows'), false);
  assert.equal(drive.isBareToolName('579'), false);
  assert.equal(drive.isBareToolName('find_text|read_text'), false);
});

// ── B. 名字锚定：prompt 回声免疫 ──
test('ΑΚΜΗ-4 b: 回声不再满足判据 —— assistant 复述工具名而无真实调用 ⇒ FAIL', () => {
  const echoRows = [
    { ev: 'assistant', text: '我将调用 type_text 输入内容，然后用 take_screenshot 验证（任务书要求使用 press_hotkey）' },
    { ev: 'result', name: '?', isError: true }, // 无 call 行
  ];
  const v = drive.evaluateTrajectoryExpectations(['type_text', 'take_screenshot'], echoRows);
  assert.equal(v.pass, false);
  assert.deepEqual(v.failedExpectations, ['type_text', 'take_screenshot'], '回声全部不满足（R6-5 §3 回声洞闭合）');
});

test('ΑΚΜΗ-4 c: 真实调用命中 —— call 行工具名集合是唯一证据面', () => {
  const realRows = [
    { ev: 'call', name: 'type_text', args: { text: 'hi' } },
    { ev: 'result', name: 'type_text' },
    { ev: 'call', name: 'take_screenshot', args: {} },
    { ev: 'result', name: 'take_screenshot' },
  ];
  const v = drive.evaluateTrajectoryExpectations(['type_text', 'take_screenshot'], realRows);
  assert.equal(v.pass, true);
  assert.deepEqual(v.failedExpectations, []);
});

test('ΑΚΜΗ-4 d: 旧正则律逐字保持 —— 交替正则/大写词/含空格/数字条目零回归', () => {
  const rows = [
    { ev: 'call', name: 'find_text', args: { keyword: '579' } },
    { ev: 'result', name: 'find_text', text: 'Visible windows: 579' },
  ];
  // 交替正则（非裸名）仍按全文正则判
  assert.equal(drive.evaluateTrajectoryExpectations(['find_text|read_text'], rows).pass, true);
  assert.equal(drive.evaluateTrajectoryExpectations(['ACTION_REQUIRED'], rows).pass, false);
  assert.equal(drive.evaluateTrajectoryExpectations(['579'], rows).pass, true);
  assert.equal(drive.evaluateTrajectoryExpectations(['Visible windows'], rows).pass, true);
  // 混合：裸名 + 正则各按各律
  const mixed = drive.evaluateTrajectoryExpectations(['find_text', 'ACTION_REQUIRED'], rows);
  assert.equal(mixed.pass, false);
  assert.deepEqual(mixed.failedExpectations, ['ACTION_REQUIRED']);
});

test('ΑΚΜΗ-4 e: kind 字段方言（另一 driver 行格式）同律 —— row.kind ?? row.ev', () => {
  const kindRows = [
    { kind: 'call', name: 'zoom_inspect' },
    { kind: 'result', name: 'zoom_inspect' },
  ];
  assert.equal(drive.evaluateTrajectoryExpectations(['zoom_inspect'], kindRows).pass, true);
  assert.equal(drive.evaluateTrajectoryExpectations(['type_text'], kindRows).pass, false);
});

// ── F. D-G78：T23 解绑 T22 产物 ──
test('ΑΚΜΗ-4 f: T23（full-orchestration-file）编排器前置解绑 —— 不再核 auto-goal.txt', () => {
  const t23 = orch.SEED_MANIFEST['full-orchestration-file'];
  assert.ok(t23, 'T23 编排器条目在册');
  assert.deepEqual(t23.files, [], 'files 前置清空（T22 产物 auto-goal.txt 解绑）');
  assert.deepEqual(t23.prereq, [], '任务级前置同步清空（计划内 FAIL 锚不绑架链）');
  assert.match(t23.note ?? '', /D-G78/, '修法注记引用债号');
  // 其余任务的前置结构零回归（抽样）
  assert.equal(orch.SEED_MANIFEST['full-autonomous-goal'].files.length, 1);
  assert.equal(orch.SEED_MANIFEST['full-macro-record-replay'].files.length, 1);
});

// ── G. 敌意审计复现（R6-5 §3 形）：纯回声轨迹在新律下全数暴露 ──
test('ΑΚΜΗ-4 g: 敌意样例 —— prompt 行含全部期望工具名但零真实调用 ⇒ 全 FAIL', () => {
  const hostile = [
    { ev: 'assistant', text: '任务书：使用 click_mouse、type_text、press_hotkey、take_screenshot、find_text 完成操作' },
    { ev: 'turn_error', error: 'x' },
  ];
  const v = drive.evaluateTrajectoryExpectations(
    ['click_mouse', 'type_text', 'press_hotkey', 'take_screenshot', 'find_text'],
    hostile,
  );
  assert.equal(v.pass, false);
  assert.equal(v.failedExpectations.length, 5, '五条全暴露（旧律五条全 pass —— 回声洞）');
});
