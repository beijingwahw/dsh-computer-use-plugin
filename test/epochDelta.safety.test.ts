// test/epochDelta.safety.test.ts
// Δ 纪元（全库跃迁）安全核心执法：
//   审计#1（高危）：重放/技能执行（replayOne：replay_actions / run_skill /
//                   orchestrator 技能回退）直调 system 层，绕过工具层的审批与
//                   风险闸门 —— 修复后与 live 工具共用 actionGate.assertActionAllowed。
//   审计#2（高危）：clickMouse 的 validate（只查不烧）与验收式消费
//                   （consume/attemptFailed）之间的双花窗口 —— 修复后派发前经
//                   approval.beginAttempt 原子预留（attempts +1、在途互斥、
//                   超限焚毁），单次点击全链路 attempts 恰 +1。
import { runJson } from './lib/toolResult.ts';
import { test, beforeEach, afterEach, after } from 'node:test';
import assert from 'node:assert/strict';
import type { Config } from '../src/config.ts';
import { stopBackend } from '../src/physicalBackend.ts';
import * as backend from '../src/physicalBackend.ts';
import { system } from '../src/system.ts';
import { approval, resetApproval } from '../src/approval.ts';
import { createApprovalFixture } from './lib/approvalFixture.ts';
import { journal } from '../src/journal.ts';
import { skillLibrary } from '../src/skillLibrary.ts';
import { setFreshnessPort, resetFreshnessProbe } from '../src/popupDetector.ts';
import { createClickMouseTool } from '../src/tools/clickMouse.ts';
import { createTypeTextTool } from '../src/tools/typeText.ts';
// ΝΩ-5：replayOneTraced 的预留结算面（步终世界判决 → consume/attemptFailed）
import { createReplayActionsTool, replayOneVerified, replayOneTraced } from '../src/tools/replayActions.ts';

const replayLine = (
  entry: { tool: string; args?: Record<string, any> },
  config?: Parameters<typeof replayOneVerified>[1],
): Promise<string> => replayOneVerified(entry, config).then(result => result.line);
import { settleReplayApproval } from '../src/replayGate.ts';
import { assessReplayStep, prescanReplay } from '../src/replayCore.ts';
import { createRunSkillTool } from '../src/tools/skillTools.ts';
import { SAFETY_GATE_BLOCK } from '../src/tools/actionGate.ts';
import { focusTracker } from '../src/focusTracker.ts';
import { actionKeyOf } from '../src/actionDynamics.ts';

// ─── 假 system：物理派发计数器（拦截断言的事实源）───

const originals = {
  getScreenSize: system.getScreenSize.bind(system),
  clickMouse: system.clickMouse.bind(system),
  dragMouse: system.dragMouse.bind(system),
  pressHotkey: system.pressHotkey.bind(system),
  typeText: system.typeText.bind(system),
};
let clicks = 0;
let typed = 0;
let sizeCalls = 0;

function installFakeSystem(): void {
  clicks = typed = sizeCalls = 0;
  system.getScreenSize = async () => { sizeCalls++; return { width: 1920, height: 1080 }; };
  system.clickMouse = async () => { clicks++; };
  system.dragMouse = async () => {};
  system.pressHotkey = async () => {};
  system.typeText = async () => { typed++; };
}

beforeEach(() => {
  resetApproval();
  journal.reset();
  skillLibrary.reset();
  installFakeSystem();
});

/** W6R fail-closed：带外码采集 + 携码授予（无码 grant 已废除 —— 授予面一律走此助手）。
 *  armOob 在每次 request 前调用（码在铸造时刻投递）；多令牌按 token 对号。 */
const { armOob, grantOob } = createApprovalFixture();

afterEach(() => {
  system.getScreenSize = originals.getScreenSize;
  system.clickMouse = originals.clickMouse;
  system.dragMouse = originals.dragMouse;
  system.pressHotkey = originals.pressHotkey;
  system.typeText = originals.typeText;
});

// run_skill 的 Y-7 终态指纹走 captureProcessed ⇒ 懒拉起 D-5 物理服务（生产设计：
// 服务存活到插件卸载）。测试进程没有卸载钩子 —— 不显式关停则子进程占住事件循环，
// node --test 永不退出（与 src/index.ts 卸载序同律：物理微服务优雅关停）
after(async () => {
  await stopBackend();
});

/** click 工具测试配置：验证/探针/OCR 全关（聚焦闸门与预留时序，不碰 D-5 后端）。
 *  W6R：verifyActions=false 已不再单独构成「危险令牌派发即消费」的旁路 —— 本册
 *  聚焦双花窗口/计数时序，显式插入逃生门（allowUnverifiedDangerous=true 两把
 *  钥匙齐备）以保持旧方言；双钥匙执法的新回归见文末 W6R 组。 */
const clickCfg = {
  enableApprovalGate: true,
  dangerPatterns: 'send,发送,delete,删除,pay,支付',
  enableRiskGate: true,
  riskPatterns: '',
  maxTextLength: 1000,
  focusMaxAgeMs: 60_000,
  verifyActions: false,
  allowUnverifiedDangerous: true,
  dryRun: false,
  enableInteractivityProbe: false,
  intentVerify: false,
  enableOcr: false,
  autoRemember: false,
  adaptiveSettle: false,
  actionSettleMs: 1,
  noopSimilarityThreshold: 0.97,
  regionVerifyRadius: 0.15,
  physicsRules: '',
  replayMaxSteps: 100,
  enableJournal: true,
} as unknown as Config;

type Executable = { execute: (a: unknown) => Promise<string> };

// ─── ① 审计#1：危险步重放被拦截（假 system 计数 = 0）───

test('Δ-1: journal 危险步（发送/支付）重放被前置拦截 —— 物理派发计数 = 0', async () => {
  const cfg = { enableApprovalGate: true, dangerPatterns: 'send,发送,pay,支付' };
  // 无令牌：irreversible-action
  const clickLine = await replayLine(
    { tool: 'click_mouse', args: { x: 0.5, y: 0.5, target_description: '发送按钮' } }, cfg);
  assert.match(clickLine, /^FAILED:/, '走 replayActions 现有失败形态');
  assert.ok(clickLine.includes(SAFETY_GATE_BLOCK), '携带稳定拦截标记');
  assert.match(clickLine, /重放被安全闸门拦截/, '锚点写明拦截事实');
  assert.ok(clickLine.includes('irreversible-action'), '拒绝归因正确');
  assert.equal(clicks, 0, '物理点击未派发');
  assert.equal(sizeCalls, 0, '闸门前置：连屏幕尺寸都未读');
  // 伪造/未授予令牌：token-not-granted-or-expired（与工具层同律）
  const payLine = await replayLine(
    { tool: 'click_mouse', args: { x: 0.5, y: 0.5, target_description: '支付 now', approval_token: 'APR-FAKE' } }, cfg);
  assert.ok(payLine.includes('token-not-granted-or-expired'));
  assert.equal(clicks, 0);
  // J-14 跨通道法则在重放层同样生效：expected_text 第二信号通道
  const viaText = await replayLine(
    { tool: 'click_mouse', args: { x: 0.5, y: 0.5, target_description: '按钮', expected_text: '发送成功' } }, cfg);
  assert.ok(viaText.includes(SAFETY_GATE_BLOCK));
  assert.equal(clicks, 0);
});

test('Δ-1b: 凭据输入重放被拦截（风险闸门不豁免重放通道）', async () => {
  const line = await replayLine(
    { tool: 'type_text', args: { text: 'my password is hunter2' } },
    { enableRiskGate: true, riskPatterns: '' });
  assert.match(line, /^FAILED:/);
  assert.ok(line.includes(SAFETY_GATE_BLOCK));
  assert.ok(line.includes('sensitive-input'));
  assert.equal(typed, 0, '物理键入未派发');
  // 超长文本（前哨长度防御同律）
  const long = await replayLine(
    { tool: 'type_text', args: { text: 'x'.repeat(1001) } }, { maxTextLength: 1000 });
  assert.ok(long.includes('text-too-long'));
  assert.equal(typed, 0);
});

test('Δ-1c: replay_actions 工具面 —— 危险步 fail-fast 中止，锚点声明安全闸门', async () => {
  await journal.append({
    ts: 1, tool: 'click_mouse',
    args: { x: 0.5, y: 0.5, target_description: '发送订单' }, status: 'SUCCESS',
  });
  const out = await runJson(createReplayActionsTool(clickCfg), { confirm: true });
  assert.equal(out.status, 'PARTIAL_FAILURE', 'fail-fast：宏中止（与 Y-6 死步即停同律）');
  assert.ok(String(out.state_anchor.gate).includes('pre-dispatch safety gate'), '锚点声明拦截闸门');
  assert.ok(out.execution_log.includes('重放被安全闸门拦截'));
  assert.equal(out.state_anchor.diverged_at_step, 0, '第 0 步即被拦截');
  assert.equal(clicks, 0);
});

test('Δ-1d: run_skill 技能含危险步 ⇒ 计为失败步、不派发', async () => {
  const skill = skillLibrary.induce('发送周报邮件', [
    { tool: 'click_mouse', args: { x: 0.5, y: 0.5, target_description: '发送按钮' } },
  ]);
  assert.ok(skill, '技能铸成');
  const out = await runJson(createRunSkillTool(clickCfg), { id: skill.id, confirm: true });
  assert.equal(out.status, 'PARTIAL_FAILURE');
  assert.equal(out.state_anchor.steps_failed, 1, 'FAILED 前缀计入失败步（现有形态）');
  assert.ok(out.execution_log.includes('重放被安全闸门拦截'));
  assert.equal(clicks, 0);
});

// Screenshot coordinates are image-local, ephemeral references, never replayable full-screen coordinates.
const nonReplayableClickRefs: Record<string, unknown>[] = [
  { coordinate_space: 'screenshot', screenshot_id: 'old-frame' },
  { coordinate_space: 'screenshot' },
  { screenshot_id: 'dangling-frame' },
  { coordinate_space: 'full_screen', screenshot_id: 'old-frame' },
  { coordinate_space: 'unknown' },
  { coordinate_space: null },
  { screenshot_id: '' },
  { screenshot_id: null },
];

test('replay click coordinates: prescan rejects screenshot references before bounds/description checks', () => {
  for (const refs of nonReplayableClickRefs) {
    for (const enableApprovalGate of [true, false]) {
      const cfg = { ...clickCfg, enableApprovalGate };
      const step = { tool: 'click_mouse', args: { x: 0.25, y: 0.75, target_description: '发送', ...refs } };
      const assessment = assessReplayStep(step, cfg);
      assert.equal(assessment.ok, false, JSON.stringify(refs));
      assert.equal(assessment.kind, 'bounds');
      assert.equal(assessment.danger, false);
      assert.equal(assessment.credential, false);
      assert.match(assessment.reason ?? '', /take_screenshot.*re-observe.*re-ground.*live/);
      assert.deepEqual(prescanReplay([step], cfg).blocked, { index: 0, assessment });
      // The reference rejection must win even when coordinates and description are invalid/missing.
      assert.deepEqual(assessReplayStep({ tool: 'click_mouse', args: { x: NaN, ...refs } }, cfg), assessment);
    }
  }
});

test('replay click coordinates: direct executor rejects before approval validation/reservation or physical calls', async (t) => {
  armOob();
  const pa = approval.request('重放发送按钮');
  assert.equal(grantOob(pa.token), true);
  const validate = t.mock.method(approval, 'validate');
  const reserve = t.mock.method(approval, 'beginAttempt');
  for (const refs of nonReplayableClickRefs) {
    for (const enableApprovalGate of [true, false]) {
      const step = {
        tool: 'click_mouse',
        args: { x: 0.25, y: 0.75, target_description: '发送', approval_token: pa.token, ...refs },
      };
      const out = await replayOneTraced(step, { ...clickCfg, enableApprovalGate });
      assert.match(out.line, /^FAILED:/, JSON.stringify(refs));
      assert.ok(out.line.includes(SAFETY_GATE_BLOCK));
      assert.match(out.line, /take_screenshot.*re-observe.*re-ground.*live/);
      assert.equal(out.reservedApprovalToken, undefined);
      assert.equal(out.reservedTargetHint, undefined);
      assert.equal(validate.mock.callCount(), 0, 'reference rejection precedes approval validation');
      assert.equal(reserve.mock.callCount(), 0, 'reference rejection must not reserve approval');
      assert.equal(sizeCalls, 0, 'no physical screen-size lookup');
      assert.equal(clicks, 0, 'no physical click dispatch');
    }
  }
  assert.equal(approval.status(pa.token).present, true, 'rejection leaves the granted token intact');
});

test('replay click coordinates: explicit full_screen and legacy defaults preserve full-screen dispatch', async (t) => {
  const click = t.mock.method(system, 'clickMouse');
  for (const refs of [{}, { coordinate_space: 'full_screen' }]) {
    const step = { tool: 'click_mouse', args: { x: 0.25, y: 0.75, target_description: '菜单按钮', ...refs } };
    assert.equal(assessReplayStep(step, clickCfg).ok, true);
    assert.equal(prescanReplay([step], clickCfg).blocked, null);
    assert.equal((await replayOneTraced(step, clickCfg)).line, 'clicked');
    assert.deepEqual(click.mock.calls.at(-1)?.arguments, [
      480, 810, 'left', 1, undefined, { width: 1920, height: 1080 },
    ]);
  }
  assert.equal(clicks, 2);
  assert.equal(sizeCalls, 2);
});

test('replay double-click: count reaches dispatch and invalid values emit no input', async (t) => {
  const click = t.mock.method(system, 'clickMouse');
  const step = {
    tool: 'click_mouse',
    args: { x: 0.25, y: 0.75, target_description: '打开菜单', click_count: 2 },
  };
  assert.equal(assessReplayStep(step, clickCfg).ok, true);
  assert.equal(prescanReplay([step], clickCfg).blocked, null);
  assert.equal((await replayOneTraced(step, clickCfg)).line, 'clicked');
  assert.deepEqual(click.mock.calls.at(-1)?.arguments, [
    480, 810, 'left', 2, undefined, { width: 1920, height: 1080 },
  ]);

  const calls = click.mock.callCount();
  const sizes = sizeCalls;
  for (const click_count of [0, 3, -1, 1.5, '2', null, true]) {
    const invalid = { ...step, args: { ...step.args, click_count } };
    assert.equal(assessReplayStep(invalid, clickCfg).ok, false);
    assert.match((await replayOneTraced(invalid, clickCfg)).line, /click_count must be integer 1 or 2/);
  }
  assert.equal(click.mock.callCount(), calls);
  assert.equal(sizeCalls, sizes);
});

test('replay drag coordinates: fresh geometry reaches the physical dispatch boundary', async t => {
  const drag = t.mock.method(system, 'dragMouse');
  const step = {
    tool: 'drag_mouse',
    args: { startX: 0.2, startY: 0.3, endX: 0.8, endY: 0.9, target_description: '移动到文件夹' },
  };
  assert.equal(assessReplayStep(step, clickCfg).ok, true);
  assert.equal((await replayOneTraced(step, clickCfg)).line, 'dragged');
  assert.deepEqual(drag.mock.calls.at(-1)?.arguments, [
    { x: 384, y: 324 },
    { x: 1536, y: 972 },
    undefined,
    { width: 1920, height: 1080 },
  ]);
});

test('click_mouse double-click: approval binds click count and invalid values emit no input', async (t) => {
  const click = t.mock.method(system, 'clickMouse');
  const target = { tool: 'click_mouse', x: 0.25, y: 0.75, target_description: '删除全部' };
  armOob();
  const single = approval.request('单击「删除全部」', { target });
  assert.equal(grantOob(single.token), true);

  const rejected = await runJson(createClickMouseTool(clickCfg), {
    x: 0.25, y: 0.75, target_description: '删除全部',
    approval_token: single.token, click_count: 2,
  });
  assert.notEqual(rejected.status, 'SUCCESS');
  assert.equal(click.mock.callCount(), 0);
  assert.equal(approval.status(single.token).present, true);

  const double = approval.request('双击「删除全部」', {
    target: { ...target, clickCount: 2 as const },
  });
  assert.equal(grantOob(double.token), true);
  const accepted = await runJson(createClickMouseTool(clickCfg), {
    x: 0.25, y: 0.75, target_description: '删除全部',
    approval_token: double.token, click_count: 2,
  });
  assert.equal(accepted.status, 'SUCCESS', JSON.stringify(accepted));
  const dispatched = click.mock.calls.at(-1)?.arguments;
  assert.deepEqual(dispatched?.slice(0, 6), [
    480, 810, 'left', 2, undefined, { width: 1920, height: 1080 },
  ]);
  assert.equal(typeof dispatched?.[6], 'function', 'final approval guard must reach the dispatch boundary');

  const calls = click.mock.callCount();
  const sizes = sizeCalls;
  for (const click_count of [0, 3, -1, 1.5, '2', null, true]) {
    await assert.rejects(
      runJson(createClickMouseTool(clickCfg), {
        x: 0.25, y: 0.75, target_description: '打开菜单', click_count,
      }),
      /click_count.*(?:integer|one of \[1,2\])/,
    );
  }
  assert.equal(click.mock.callCount(), calls);
  assert.equal(sizeCalls, sizes);
});

test('click_mouse double-click: dry-run emits no physical input', async (t) => {
  system.clickMouse = originals.clickMouse;
  await system.configure({ ...clickCfg, dryRun: true });
  t.after(async () => { await system.configure(clickCfg); });
  let dispatches = 0;
  backend._setAdapterForTests({
    clickMouse: async () => { dispatches++; },
  } as never);
  t.after(() => backend._setAdapterForTests(null));
  const out = await runJson(createClickMouseTool({ ...clickCfg, dryRun: true }), {
    x: 0.25, y: 0.75, target_description: '打开菜单', click_count: 2,
  });
  assert.equal(out.status, 'SUCCESS', JSON.stringify(out));
  assert.equal(dispatches, 0);
});

test('action dynamics isolates double-click identity while preserving single-click compatibility', () => {
  const single = actionKeyOf({ kind: 'click_mouse', args: { x: 0.25, y: 0.75 } });
  assert.equal(actionKeyOf({ kind: 'click_mouse', args: { x: 0.25, y: 0.75, click_count: 1 } }), single);
  const double = actionKeyOf({ kind: 'click_mouse', args: { x: 0.25, y: 0.75, click_count: 2 } });
  assert.notEqual(double, single);
  assert.match(double, /click_count=2$/);
});

// ─── ①-b ΠΑΝ-12/13 侧门在重放执行器的同律封堵（replayOneTraced 此前只闸 click/type）───
// 缺陷：press_hotkey 步直派 system.pressHotkey（无 assertActionAllowed）—— 键盘侧门
//（enter 激活危险默认钮零审批 / 敏感焦点 ctrl+v 凭据粘贴）在宏重放里原样复活；
// drag_mouse 的危险律虽在 assessReplayStep（#47）算出，但 replay_actions 只消费
// prescan.blocked、执行器不闸 drag ⇒ 危险拖拽在 replay_actions 路径无令牌照拖。
// 修法：执行器闸门统一覆盖四物理写动词（与手工工具同一事实源 assertActionAllowed）。

test('Δ-1e: press_hotkey 危险上下文重放被拦截 —— 键盘侧门 ΠΑΝ-12③ 同律（物理派发 = 0）', async () => {
  const cfg = {
    enableApprovalGate: true, dangerPatterns: 'send,发送,delete,删除,pay,支付',
    enableRiskGate: true, riskPatterns: '', focusMaxAgeMs: 60_000,
    allowUnverifiedDangerous: true,
  };
  let hotkeys = 0;
  const origHotkey = system.pressHotkey.bind(system);
  system.pressHotkey = async () => { hotkeys++; };
  try {
    // enter 激活危险默认钮（删除确认对话框）—— 无令牌 ⇒ irreversible-action
    const line = await replayLine(
      { tool: 'press_hotkey', args: { keys: ['enter'], context_description: '删除订单确认对话框的默认按钮' } }, cfg);
    assert.match(line, /^FAILED:/, '走 replayActions 现有失败形态');
    assert.ok(line.includes(SAFETY_GATE_BLOCK), '携带稳定拦截标记');
    assert.ok(line.includes('irreversible-action'), '危险上下文无令牌归因');
    assert.equal(hotkeys, 0, '物理热键未派发');
    // 伪造/未授予令牌 ⇒ token-not-granted-or-expired（与手工 press_hotkey 同律）
    const fake = await replayLine(
      { tool: 'press_hotkey', args: { keys: ['enter'], context_description: '支付确认', approval_token: 'APR-FAKE' } }, cfg);
    assert.ok(fake.includes('token-not-granted-or-expired'));
    assert.equal(hotkeys, 0);
    // 良性热键（ctrl+c 无危险上下文）⇒ 照常派发（零回归）
    const benign = await replayLine({ tool: 'press_hotkey', args: { keys: ['ctrl', 'c'] } }, cfg);
    assert.equal(benign, 'hotkey pressed');
    assert.equal(hotkeys, 1);
    // 恢复键豁免（R5-1）：ctrl+z 即使自述含「删除」字样 —— 恢复的是被删对象，不制造危险
    const recovery = await replayLine(
      { tool: 'press_hotkey', args: { keys: ['ctrl', 'z'], context_description: '撤销刚才的删除' } }, cfg);
    assert.equal(recovery, 'hotkey pressed', 'isRecoveryChord 豁免在重放层同律');
    assert.equal(hotkeys, 2);
    // 已授予令牌的危险热键 ⇒ 派发即消费（手工 pressHotkey 无效果验证面同律）
    armOob();
    const pa = approval.request('重放：enter 激活删除确认');
    assert.equal(grantOob(pa.token), true);
    const granted = await replayLine(
      { tool: 'press_hotkey', args: { keys: ['enter'], context_description: '删除订单确认对话框', approval_token: pa.token } }, cfg);
    assert.equal(granted, 'hotkey pressed');
    assert.equal(hotkeys, 3);
    assert.equal(approval.validate(pa.token), false, '危险热键派发即消费（一次性令牌律）');
  } finally {
    system.pressHotkey = origHotkey;
  }
});

test('Δ-1f: press_hotkey 敏感焦点粘贴 / 黑名单和弦重放被拦截（ΠΑΝ-12②① 同律）', async () => {
  const cfg = {
    enableApprovalGate: true, dangerPatterns: '', enableRiskGate: true, riskPatterns: '',
    focusMaxAgeMs: 60_000, hotkeyBlacklist: 'alt+f4,meta',
  };
  let hotkeys = 0;
  const origHotkey = system.pressHotkey.bind(system);
  system.pressHotkey = async () => { hotkeys++; };
  try {
    // ② 凭据粘贴面：敏感焦点（密码框）上 ctrl+v —— 凭据不代劳（system 层不查焦点，唯闸门执法）
    focusTracker.set(0.5, 0.5, true);
    const paste = await replayLine({ tool: 'press_hotkey', args: { keys: ['ctrl', 'v'] } }, cfg);
    assert.match(paste, /^FAILED:/);
    assert.ok(paste.includes(SAFETY_GATE_BLOCK));
    assert.ok(paste.includes('sensitive-input'), '敏感焦点粘贴归因');
    assert.equal(hotkeys, 0);
    focusTracker.clear();
    // 非敏感焦点的 ctrl+v ⇒ 照常派发（零回归：粘贴本身不是凭据语义）
    const normalPaste = await replayLine({ tool: 'press_hotkey', args: { keys: ['ctrl', 'v'] } }, cfg);
    assert.equal(normalPaste, 'hotkey pressed');
    assert.equal(hotkeys, 1);
    // ① 黑名单和弦（OS 壳层逃逸）⇒ 结构化前置拒绝（令牌不可解；system 层 P1-3 之外的闸门同律）
    const blacklist = await replayLine({ tool: 'press_hotkey', args: { keys: ['alt', 'f4'] } }, cfg);
    assert.match(blacklist, /^FAILED:/);
    assert.ok(blacklist.includes('blacklisted-hotkey'));
    assert.equal(hotkeys, 1, '黑名单和弦未派发');
  } finally {
    system.pressHotkey = origHotkey;
    focusTracker.clear();
  }
});

test('Δ-1g: drag_mouse 危险目的地重放被拦截 —— replay_actions 路径同律（#47 补完，物理拖拽 = 0）', async () => {
  const cfg = {
    enableApprovalGate: true, dangerPatterns: 'delete,删除,回收站',
    enableRiskGate: true, riskPatterns: '', focusMaxAgeMs: 60_000,
    allowUnverifiedDangerous: true,
  };
  let drags = 0;
  const origDrag = system.dragMouse.bind(system);
  system.dragMouse = async () => { drags++; };
  const dragArgs = { startX: 0.2, startY: 0.2, endX: 0.8, endY: 0.8 };
  try {
    // 危险目的地无令牌 ⇒ irreversible-action（此前 prescan.dangerous 被丢弃、执行器不闸 drag）
    const line = await replayLine(
      { tool: 'drag_mouse', args: { ...dragArgs, target_description: '拖进回收站删除全部文件' } }, cfg);
    assert.match(line, /^FAILED:/);
    assert.ok(line.includes(SAFETY_GATE_BLOCK));
    assert.ok(line.includes('irreversible-action'));
    assert.equal(drags, 0, '物理拖拽未派发');
    // 良性拖拽（无描述）⇒ 照常派发（ΠΑΝ-13 描述可选律：滑块/窗口拖拽不设硬前置）
    const benign = await replayLine({ tool: 'drag_mouse', args: { ...dragArgs } }, cfg);
    assert.equal(benign, 'dragged');
    assert.equal(drags, 1);
    // 已授予令牌的危险拖拽 ⇒ 派发 + 步终 consume（预留-结算闭环，click 同律）
    armOob();
    const pa = approval.request('重放：拖进回收站');
    assert.equal(grantOob(pa.token), true);
    const granted = await replayLine(
      { tool: 'drag_mouse', args: { ...dragArgs, target_description: '拖进回收站删除全部文件', approval_token: pa.token } }, cfg);
    assert.equal(granted, 'dragged');
    assert.equal(drags, 2);
    assert.equal(approval.validate(pa.token), false, '危险拖拽步终 consume（一次同意一次世界验证）');
  } finally {
    system.dragMouse = origDrag;
  }
});

// ─── ② 回归：无危险词重放照常 ───

test('Δ-2: 无危险词/非敏感步重放照常执行（回归）', async () => {
  const line1 = await replayLine(
    { tool: 'click_mouse', args: { x: 0.25, y: 0.25, target_description: '菜单按钮' } },
    { enableApprovalGate: true, dangerPatterns: 'send,发送' });
  assert.equal(line1, 'clicked', '安全点击照常派发');
  assert.equal(clicks, 1);
  const line2 = await replayLine({ tool: 'type_text', args: { text: 'hello world' } }, {});
  assert.equal(line2, 'typed', '普通文本照常键入');
  assert.equal(typed, 1);
  // replay_actions 工具面完整回归：安全步走完即 SUCCESS（Y-6 门控不受扰）
  await journal.append({
    ts: 2, tool: 'click_mouse',
    args: { x: 0.25, y: 0.25, target_description: '菜单按钮' }, status: 'SUCCESS',
  });
  const out = await runJson(createReplayActionsTool(clickCfg), { confirm: true });
  assert.equal(out.status, 'SUCCESS');
  assert.equal(out.state_anchor.replayed_steps, 1);
  assert.equal(clicks, 2, '日志步真实派发');
});

// ─── ③ 审计#2：并发双 click 同令牌恰一次派发 ───

test('Δ-3: 并发双 click 同令牌恰一次派发（双花窗口闭合）', async () => {
  const tool = createClickMouseTool(clickCfg);
  armOob(); // W6R：授予须带外码
  const pa = approval.request('click 发送 to submit the report');
  assert.equal(grantOob(pa.token), true);

  // 同步路障：两个 execute 都已通过 validate（只查不烧）、都在等待屏幕尺寸 ——
  // 精确复刻审计#2 的窗口（validate 与派发之间的多个 await）
  let release!: (s: { width: number; height: number }) => void;
  const barrier = new Promise<{ width: number; height: number }>(r => { release = r; });
  let barrierCalls = 0;
  system.getScreenSize = async () => { barrierCalls++; return barrier; };

  const args = { x: 0.5, y: 0.5, target_description: '发送', approval_token: pa.token };
  const p1 = (tool as Executable).execute(args);
  const p2 = (tool as Executable).execute(args);
  for (let i = 0; i < 50; i++) await Promise.resolve(); // 双双抵达路障
  assert.equal(barrierCalls, 2, '两个并发回合都已越过 validate（旧实现在此双花）');
  release({ width: 1920, height: 1080 });

  const [r1, r2] = await Promise.all([p1, p2]);
  const a1 = JSON.parse(r1);
  const a2 = JSON.parse(r2);
  assert.equal(clicks, 1, '物理点击恰派发一次');
  const statuses = [a1.status, a2.status].sort();
  assert.deepEqual(statuses, ['ACTION_REQUIRED', 'SUCCESS'], '一个回合派发成功，另一回合被拒');
  const denied = a1.status === 'ACTION_REQUIRED' ? a1 : a2;
  assert.equal(denied.state_anchor.reason, 'attempt-in-flight-or-budget-exhausted');
  const ok = a1.status === 'SUCCESS' ? a1 : a2;
  assert.equal(
    ok.state_anchor.acceptance.verdict, 'unverified-dispatch-consumed',
    'V 纪元方言保持：验证关闭 ⇒ 派发即消费',
  );
  assert.equal(approval.validate(pa.token), false, '兑现后令牌焚毁（用后即焚不变）');
});

// ─── ④ 审计#2：令牌耗尽路径的 attempts 计数语义 ───

test('Δ-4a: 计数时序 —— beginAttempt 预留 + attemptFailed 结算，单次点击 attempts 恰 +1', () => {
  armOob(); // W6R：授予须带外码
  const pa = approval.request('click 支付', { maxAttempts: 2, ttlMs: 60_000 });
  grantOob(pa.token);
  // 第 1 次点击：预留 +1 → 验收失败结算（不再 ++）
  assert.equal(approval.beginAttempt(pa.token), true);
  assert.equal(approval.status(pa.token).attempts, 1, '派发预留即计数');
  const r1 = approval.attemptFailed(pa.token, 'no-effect');
  assert.equal(r1.valid, true);
  assert.equal(approval.status(pa.token).attempts, 1, '全链路恰 +1（结算不重复计数）');
  assert.equal(r1.remainingAttempts, 1);
  // 第 2 次点击：在途互斥 ⇒ 并发预留被拒；结算后可再预留
  assert.equal(approval.beginAttempt(pa.token), true);
  assert.equal(approval.beginAttempt(pa.token), false, '在途回合未结算：并发预留被拒');
  approval.attemptFailed(pa.token, 'no-effect');
  assert.equal(approval.status(pa.token).attempts, 2, '第 2 次点击仍恰 +1');
  assert.equal(approval.status(pa.token).remainingAttempts, 0);
  // 第 3 次预留：attempts 将越过 maxAttempts=2 ⇒ 派发前焚毁
  assert.equal(approval.beginAttempt(pa.token), false, '预算耗尽在派发前执法');
  assert.equal(approval.validate(pa.token), false, '焚毁后不可再放行');
  assert.equal(approval.status(pa.token).present, false);
});

test('Δ-4b: 工具面在途预留拒绝 + 结算后同令牌重试（B-3 异常重试语义保持）', async () => {
  const tool = createClickMouseTool(clickCfg);
  armOob(); // W6R：授予须带外码
  const pa = approval.request('click 发送');
  grantOob(pa.token);
  // 另一回合已持在途预留：本回合在派发前被拒（不双花）
  assert.equal(approval.beginAttempt(pa.token), true);
  const denied = await runJson(tool, { x: 0.5, y: 0.5, target_description: '发送', approval_token: pa.token });
  assert.equal(denied.status, 'ACTION_REQUIRED');
  assert.equal(denied.state_anchor.reason, 'attempt-in-flight-or-budget-exhausted');
  assert.equal(clicks, 0, '无预留不得派发');
  // 在途回合按验收失败结算：令牌保留（V 纪元：未生效尝试不消耗同意）
  approval.attemptFailed(pa.token, 'no-effect');
  assert.equal(approval.status(pa.token).attempts, 1, '被拒回合未派发 ⇒ 不计数；在途结算后 attempts=1');
  // 同令牌重试：预留 → 派发 → 验证关闭方言（派发即消费）→ 用后即焚
  const ok = await runJson(tool, { x: 0.5, y: 0.5, target_description: '发送', approval_token: pa.token });
  assert.equal(ok.status, 'SUCCESS');
  assert.equal(clicks, 1);
  assert.equal(ok.state_anchor.acceptance.verdict, 'unverified-dispatch-consumed');
  assert.equal(approval.status(pa.token).present, false, '派发即消费：令牌焚毁（用后即焚）');
  assert.equal(approval.validate(pa.token), false);
  // 焚毁后再试：审批域拒绝（与双花无关的老路径）
  const after = await runJson(tool, { x: 0.5, y: 0.5, target_description: '发送', approval_token: pa.token });
  assert.equal(after.status, 'ACTION_REQUIRED');
  assert.equal(after.state_anchor.reason, 'token-not-granted-or-expired');
  assert.equal(clicks, 1, '焚毁令牌不再派发');
});

// ─── 闸门抽取的语义等价性（live 工具面回归锚）───

test('Δ-5: click 闸门等价 —— J-14 跨通道 / 归因 / 闸门关闭豁免 / O 纪元 schema 必填', async () => {
  const tool = createClickMouseTool(clickCfg);
  // J-14：描述无害但 expected_text 携带危险语义 ⇒ 拦截并归因第二通道
  const out = await runJson(tool, {
    x: 0.5, y: 0.5, target_description: 'submit area', expected_text: '点击后出现 发送订单 确认',
  });
  assert.equal(out.status, 'ACTION_REQUIRED');
  assert.equal(out.state_anchor.danger_signal, 'expected_text', '归因到第二信号通道');
  assert.equal(out.state_anchor.reason, 'irreversible-action');
  assert.equal(clicks, 0);
  // 令牌在场但未授予：归因 token-not-granted-or-expired（请求≠同意）
  const out2 = await runJson(tool, { x: 0.5, y: 0.5, target_description: 'Send 按钮', approval_token: 'APR-FAKE' });
  assert.equal(out2.state_anchor.reason, 'token-not-granted-or-expired');
  // O 纪元（#18）：target_description schema 必填 —— 协议层硬前置不因抽取而弱化
  await assert.rejects(
    (tool as Executable).execute({ x: 0.5, y: 0.5 }),
    /missing required property "target_description"/,
  );
  // 非 schema 调用方（重放层）的 N 纪元运行时硬前置：双通道全沉默 ⇒ 拒绝
  const legacy = await replayLine({ tool: 'click_mouse', args: { x: 0.5, y: 0.5 } }, { dangerPatterns: 'send' });
  assert.ok(legacy.includes('undescribed-click'), '审批闸门无法审判无名目标');
  // 闸门关闭 ⇒ 危险词不再拦截（语义只属审批域），且无需令牌即派发
  const off = createClickMouseTool({ ...clickCfg, enableApprovalGate: false });
  const out4 = await runJson(off, { x: 0.3, y: 0.3, target_description: 'Send' });
  assert.equal(out4.status, 'SUCCESS');
  assert.equal(out4.state_anchor.approval_gate, 'gate-disabled');
  assert.equal(clicks, 1);
});

test('Δ-6: type_text 闸门等价 —— 敏感文本拦截不回显 / 超长拒绝 / 正常放行', async () => {
  const tool = createTypeTextTool(clickCfg);
  const blocked = await runJson(tool, { text: '验证码 123456 请查收' });
  assert.equal(blocked.status, 'ACTION_REQUIRED');
  assert.equal(blocked.state_anchor.typed_content, '[REDACTED]', '绝不回显敏感内容');
  assert.equal(typed, 0);
  const tooLong = await (tool as Executable).execute({ text: 'x'.repeat(1001) });
  assert.match(tooLong, /^\[Error\]: Text too long\. Maximum length is 1000 characters\.$/);
  assert.equal(typed, 0);
  const ok = await runJson(tool, { text: 'hello world' });
  assert.equal(ok.status, 'SUCCESS');
  assert.equal(typed, 1);
});

// ─── ⑤ W6R（安全收口）：验证总开关旁路 + 探针 fail-open 的双重逃生门执法 ───

test('W6R-A: verifyActions=false 单独关闭 ⇒ 危险令牌派发被拒（双钥匙：还须 allowUnverifiedDangerous=true）', async () => {
  // 新鲜度探针 fresh（越过探针 fail-closed，聚焦验证旁路执法本身）
  setFreshnessPort({ groundingHash: () => 'a'.repeat(64), captureCurrentHash: async () => 'a'.repeat(64) });
  try {
    const tool = createClickMouseTool({ ...clickCfg, allowUnverifiedDangerous: false });
    armOob(); // W6R：授予须带外码
    const pa = approval.request('click 发送');
    assert.equal(grantOob(pa.token), true);
    const out = await runJson(tool, { x: 0.5, y: 0.5, target_description: '发送', approval_token: pa.token });
    assert.equal(out.status, 'ACTION_REQUIRED', '验证不可用 ⇒ 拒绝派发（不再静默走派发即焚）');
    assert.equal(out.state_anchor.reason, 'effect-verification-required');
    assert.match(out.next_step, /verifyActions=true/, '出路一：重开验证');
    assert.match(out.next_step, /allowUnverifiedDangerous=true/, '出路二：显式逃生门');
    assert.equal(clicks, 0, '物理零派发');
    assert.equal(approval.validate(pa.token), true, '令牌未烧（阻断在预留之前）');
    assert.equal(approval.status(pa.token).attempts, 0);
    // 非 dangerous 动作不受双钥匙约束：verifyActions=false 的原语义（benign 验证可关）保持
    const benign = await runJson(tool, { x: 0.3, y: 0.3, target_description: '菜单按钮' });
    assert.equal(benign.status, 'SUCCESS', 'benign 动作照常派发（无误杀）');
    assert.equal(benign.state_anchor.effect, 'verification-off', '非令牌动作维持 verifyActions 原语义');
    assert.equal(clicks, 1);
  } finally {
    resetFreshnessProbe();
  }
});

test('W6R-B: 新鲜度探针缺席 ⇒ 危险令牌派发被拒（fail-closed）；逃生门 ⇒ 恢复旧方言 + degraded 观测', async () => {
  resetFreshnessProbe(); // 端口缺席（默认态：组合根接线前/离线测试）
  const tool = createClickMouseTool({ ...clickCfg, allowUnverifiedDangerous: false });
  armOob();
  const pa = approval.request('click 支付');
  assert.equal(grantOob(pa.token), true);
  const out = await runJson(tool, { x: 0.5, y: 0.5, target_description: '支付', approval_token: pa.token });
  assert.equal(out.status, 'ACTION_REQUIRED', '探针缺席 ⇒ 拒绝派发（fail-closed，不再降级放行）');
  assert.equal(out.state_anchor.reason, 'freshness-probe-unavailable');
  assert.equal(out.state_anchor.freshness_probe.note, 'probe-port-absent', '缺席原因如实随锚点');
  assert.match(out.next_step, /RETRY/, '出路一：重试（先 take_screenshot 铸接地指纹）');
  assert.match(out.next_step, /allowUnverifiedDangerous=true/, '出路三：显式逃生门');
  assert.equal(clicks, 0, '物理零派发');
  assert.equal(approval.validate(pa.token), true, '令牌未烧');
  assert.ok(
    journal.list(false).some(e => e.tool === 'GUARD_BLOCKED' && e.args?.guard === 'freshness-probe'
      && String(e.args?.reason).includes('probe-unavailable')),
    'fail-closed 拦截以 GUARD 方言入防篡改链',
  );

  // 逃生门（两把钥匙齐备）：探针缺席恢复 degraded 放行 + 验证旁路旧方言（派发即消费）
  const escaped = createClickMouseTool(clickCfg); // allowUnverifiedDangerous: true
  const ok = await runJson(escaped, { x: 0.5, y: 0.5, target_description: '支付', approval_token: pa.token });
  assert.equal(ok.status, 'SUCCESS', '逃生门 ⇒ 探针缺席降级放行（旧行为）');
  assert.equal(clicks, 1);
  assert.equal(ok.state_anchor.freshness.verdict, 'degraded', '降级不静默 —— 锚点观测');
  assert.equal(ok.state_anchor.acceptance.verdict, 'unverified-dispatch-consumed', '旧方言：派发即消费');
  assert.equal(approval.validate(pa.token), false, '用后即焚');
});

// ─── ⑥ ΝΩ-5：审批协议执行侧对齐 —— replayOne 预留-结算闭环 + run_skill 令牌通道 ───

test('ΝΩ-5-E: replay_actions 危险步成功 ⇒ 步终 consume 验收式（令牌不再永久 in-flight）', async () => {
  armOob(); // W6R：授予须带外码
  const pa = approval.request('重放：点击 发送订单 提交');
  assert.equal(grantOob(pa.token), true);
  await journal.append({
    ts: 1, tool: 'click_mouse',
    args: { x: 0.5, y: 0.5, target_description: '发送订单', approval_token: pa.token }, status: 'SUCCESS',
  });
  const out = await runJson(createReplayActionsTool(clickCfg), { confirm: true });
  assert.equal(out.status, 'SUCCESS', '危险步带有效令牌重放照常执行');
  assert.ok(String(out.state_anchor.detail).includes('clicked'), '步回执为动作方言');
  assert.equal(clicks, 1, '物理派发恰一次');
  // 旧缺陷（审批悬账）：beginAttempt 预留后无人结算 ⇒ 令牌永久 in-flight，
  // 同令牌重放被在途互斥结构性拒绝。新法：成功 ⇒ consume（世界已承接效果）。
  assert.equal(approval.validate(pa.token), false, '步终 consume：令牌焚毁（一次同意一次世界验证）');
  assert.equal(approval.status(pa.token).present, false);
});

test('ΝΩ-5-F: replay_actions 危险步派发异常 ⇒ FAILED 步结算 attemptFailed（令牌保留可重试，预留不悬账）', async () => {
  armOob();
  const pa = approval.request('重放：点击 支付 now');
  assert.equal(grantOob(pa.token), true);
  await journal.append({
    ts: 2, tool: 'click_mouse',
    args: { x: 0.5, y: 0.5, target_description: '支付 now', approval_token: pa.token }, status: 'SUCCESS',
  });
  system.clickMouse = async () => { clicks++; throw new Error('dispatch boom'); };
  const out = await runJson(createReplayActionsTool(clickCfg), { confirm: true });
  assert.equal(out.status, 'PARTIAL_FAILURE', '派发失败即停（fail-fast 保持）');
  assert.equal(out.state_anchor.gate, 'step dispatch failure (system-layer exception) — 该步未执行即失败');
  // 异常结算：attemptFailed 释放预留 + 计数恰 +1，令牌保留（B-3 异常重试语义）
  assert.equal(approval.validate(pa.token), true, '令牌保留（未生效尝试不消耗同意）');
  assert.equal(approval.status(pa.token).attempts, 1, '预留 + 结算恰 +1（不重复计数）');
  assert.equal(approval.beginAttempt(pa.token), true, '预留已释放 —— 同令牌可再预留（不悬账）');
  settleReplayApproval(pa.token, { dangerDispatched: true, worldVerified: false }); // 归还簿记语义
});

test('ΝΩ-5-G: settleReplayApproval 世界判决两臂 —— 死步/失败 ⇒ attemptFailed 续期；成功 ⇒ consume', async () => {
  armOob();
  const pa = approval.request('结算单元：删除全部');
  assert.equal(grantOob(pa.token), true);
  // 死步臂（dead-step / FAILED 共用 worldVerified=false）：预留 → 结算 ⇒ 续期
  assert.equal(approval.beginAttempt(pa.token), true);
  settleReplayApproval(pa.token, { dangerDispatched: true, worldVerified: false });
  assert.equal(approval.validate(pa.token), true, '死步 ⇒ 令牌保留');
  assert.equal(approval.status(pa.token).attempts, 1, '恰 +1');
  // 成功臂：预留 → 结算 ⇒ consume 焚毁
  assert.equal(approval.beginAttempt(pa.token), true);
  settleReplayApproval(pa.token, { dangerDispatched: true, worldVerified: true });
  assert.equal(approval.validate(pa.token), false, '成功 ⇒ 验收式消费（焚毁）');
  // dangerDispatched=false ⇒ no-op（绝不抛）
  settleReplayApproval(undefined, { dangerDispatched: true, worldVerified: false });
});

test('ΝΩ-5-H: replayOne 字符串方言面（index.ts 宏派发接线）就地结算 —— 预留不悬账', async () => {
  armOob();
  const pa = approval.request('宏派发：发送周报');
  assert.equal(grantOob(pa.token), true);
  const line = await replayLine(
    { tool: 'click_mouse', args: { x: 0.5, y: 0.5, target_description: '发送周报', approval_token: pa.token } },
    clickCfg);
  assert.equal(line, 'clicked');
  assert.equal(approval.validate(pa.token), false, '字符串面无步终观测 ⇒ 包装层就地 consume（保守近似）');
  // 失败臂：派发异常 ⇒ 包装层 attemptFailed（令牌保留）
  armOob();
  const pb = approval.request('宏派发失败臂：支付');
  assert.equal(grantOob(pb.token), true);
  system.clickMouse = async () => { clicks++; throw new Error('boom'); };
  const failed = await replayLine(
    { tool: 'click_mouse', args: { x: 0.5, y: 0.5, target_description: '支付', approval_token: pb.token } },
    clickCfg);
  assert.match(failed, /^FAILED:/);
  assert.equal(approval.validate(pb.token), true, '失败 ⇒ attemptFailed 续期（不悬账、不焚毁）');
});

test('ΝΩ-5-I: run_skill 带新令牌跑危险步成功（旧令牌覆盖）；无令牌 ⇒ 诚实拒绝', async () => {
  // 技能录制时携带旧令牌（一次性 + TTL ⇒ 重放时刻必失效 —— 旧缺陷：结构性永远失败）
  const skill = skillLibrary.induce('发送订单流程', [
    { tool: 'click_mouse', args: { x: 0.5, y: 0.5, target_description: '发送订单', approval_token: 'APR-STALE-RECORDED' } },
  ]);
  assert.ok(skill, '技能铸成');
  // ① 无 approval_token 参数：steps 里的旧令牌必失效 ⇒ 危险步诚实拒绝、零派发
  const denied = await runJson(createRunSkillTool(clickCfg), { id: skill.id, confirm: true });
  assert.equal(denied.status, 'PARTIAL_FAILURE');
  assert.equal(denied.state_anchor.steps_failed, 1);
  assert.ok(denied.execution_log.includes('token-not-granted-or-expired'), '拒绝归因：旧令牌失效');
  assert.equal(clicks, 0, '诚实拒绝：物理零派发');
  // ② 带新铸已授予令牌：覆盖危险步令牌槽 ⇒ 过闸派发 + 步终 consume
  armOob();
  const pa = approval.request('重放技能「发送订单流程」的危险步');
  assert.equal(grantOob(pa.token), true);
  const ok = await runJson(createRunSkillTool(clickCfg), { id: skill.id, confirm: true, approval_token: pa.token });
  assert.equal(ok.state_anchor.steps_failed, 0, '危险步带新令牌照常执行');
  assert.ok(ok.execution_log.includes('clicked'), '步回执为动作方言');
  assert.equal(clicks, 1);
  assert.equal(approval.validate(pa.token), false, '步终 consume：新令牌验收式焚毁（不悬账）');
});

const dangerousSkillCases = [
  { tool: 'click_mouse', method: 'clickMouse', args: { x: 0.5, y: 0.5, target_description: 'send button' } },
  { tool: 'drag_mouse', method: 'dragMouse', args: { startX: 0.1, startY: 0.1, endX: 0.8, endY: 0.8, target_description: 'delete file' } },
  { tool: 'press_hotkey', method: 'pressHotkey', args: { keys: ['enter'], context_description: 'pay now' } },
] as const;

for (const item of dangerousSkillCases) {
  test(`run_skill halts immediately on a plain FAILED dangerous ${item.tool}`, async t => {
    armOob();
    const pa = approval.request(`executor fault on ${item.tool}`);
    assert.equal(grantOob(pa.token), true);
    let dispatches = 0;
    t.mock.method(system as any, item.method, async () => {
      dispatches++;
      throw new Error('executor fault');
    });
    const skill = skillLibrary.induce(`faulting ${item.tool} workflow`, [
      { tool: item.tool, args: { ...item.args } },
      { tool: 'type_text', args: { text: 'must not leak' } },
    ]);
    assert.ok(skill);
    const out = await runJson(createRunSkillTool(clickCfg), {
      id: skill.id, confirm: true, approval_token: pa.token,
    });
    assert.equal(out.status, 'PARTIAL_FAILURE');
    assert.equal(out.state_anchor.steps_failed, 1);
    assert.equal(out.state_anchor.halted_at_step, 0);
    assert.equal(out.state_anchor.halted_tool, item.tool);
    assert.match(out.execution_log, /FAILED: executor fault/);
    assert.doesNotMatch(out.execution_log, /must not leak/);
    assert.match(out.next_step, /REPLAY HALTED/);
    assert.equal(dispatches, 1, 'the dangerous step was attempted once');
    assert.equal(typed, 0, 'the subsequent input step remained undispatched');
  });

  test(`run_skill halts immediately on an UNVERIFIED dangerous ${item.tool}`, async t => {
    armOob();
    const pa = approval.request(`unverified effect on ${item.tool}`);
    assert.equal(grantOob(pa.token), true);
    let dispatches = 0;
    t.mock.method(system as any, item.method, async () => { dispatches++; });
    backend._setAdapterForTests({
      takeScreenshot: async () => { throw new Error('world evidence unavailable'); },
    } as never);
    t.after(() => backend._setAdapterForTests(null));
    const skill = skillLibrary.induce(`unverified ${item.tool} workflow`, [
      { tool: item.tool, args: { ...item.args } },
      { tool: 'type_text', args: { text: 'must not leak' } },
    ]);
    assert.ok(skill);
    const out = await runJson(createRunSkillTool({ ...clickCfg, verifyActions: true }), {
      id: skill.id, confirm: true, approval_token: pa.token,
    });
    assert.equal(out.status, 'PARTIAL_FAILURE');
    assert.equal(out.state_anchor.steps_failed, 1);
    assert.equal(out.state_anchor.halted_at_step, 0);
    assert.equal(out.state_anchor.halted_tool, item.tool);
    assert.match(out.execution_log, /UNVERIFIED:.*approval effect unverified/);
    assert.doesNotMatch(out.execution_log, /must not leak/);
    assert.match(out.next_step, /REPLAY HALTED/);
    assert.equal(dispatches, 1);
    assert.equal(typed, 0, 'the subsequent input step remained undispatched');
    assert.equal(approval.validate(pa.token), true, 'unverified effect retains consent for retry');
  });
}

test('run_skill preserves continue semantics for a non-dangerous failed step', async t => {
  t.mock.method(system, 'typeText', async (text: string) => {
    typed++;
    if (text === 'explode') throw new Error('executor fault');
  });
  const skill = skillLibrary.induce('non-dangerous continue workflow', [
    { tool: 'type_text', args: { text: 'explode' } },
    { tool: 'type_text', args: { text: 'still runs' } },
  ]);
  assert.ok(skill);
  const out = await runJson(createRunSkillTool(clickCfg), { id: skill.id, confirm: true });
  assert.equal(out.status, 'PARTIAL_FAILURE');
  assert.equal(out.state_anchor.steps_failed, 1);
  assert.equal(out.state_anchor.halted_at_step, undefined, 'non-dangerous failure does not change the legacy continue policy');
  assert.equal(typed, 2, 'the later non-dangerous step was still dispatched');
  assert.match(out.execution_log, /still runs|typed/);
});
