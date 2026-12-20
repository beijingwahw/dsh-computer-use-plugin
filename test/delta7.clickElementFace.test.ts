// test/delta7.clickElementFace.test.ts
// Δ-7 消费方义务兑现执法册（「计算了却丢弃」缺陷族第十三例 · #35 —— #34 漏网件）。
// clickElement 是 CombinedEffect 的第五消费方（elementVerify.settleAndVerify 与
// click 族四工具同一生产者）。#34 四孪生（click_mouse/type_text/drag_mouse/
// press_hotkey）已补 unverifiable，clickElement effect 锚点（clickElement.ts:463）
// 独丢 —— 只携 {detected, scale}。
// 生产者契约（actionVerifier.stable.ts:34-38 + actionVerifier.effect.ts:8-21）：
//   指纹退化 ⇒ EffectReport.effect_detected=null ⇒ CombinedEffect.detected 保守
//   false（绝不当变化采信）+ unverifiable 注记，消费方据此把「未验证」与「判定
//   无变化」区分开（提示模型截图细看，而非定罪盲点）。
// 具体危害：clickElement acceptance prose（clickElement.ts:425）在退化（detected
//   保守 false）时误告「the click did NOT take effect (missed target / wrong
//   window)」并令模型重试 —— 正是文档警告的「定罪盲点」。机读面补 unverifiable
//   后，消费方可区分「证据不可用」与「世界没响应」。
// 修复：effect 锚点纯加法补 ...(effect.unverifiable ? { unverifiable } : {})。
// 全离线确定性：elementVerify 注入缝（P2b-3 同律）+ 假 accessibility provider
//   + 假 fresh 探针 + 授予令牌 —— 零网络/零真截屏/零服务孵化。
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { Config } from '../src/config.ts';
import { approval, computeTargetDigest, resetApproval, setConfirmCodeChannel, type ConfirmCodeDelivery } from '../src/approval.ts';
import { system } from '../src/system.ts';
import { setAccessibilityProvider, extractInteractiveElements } from '../src/uiExtractor.ts';
import { createClickElementTool, elementVerify } from '../src/tools/clickElement.ts';
import type { BeforeState, CombinedEffect } from '../src/actionVerifier.ts';
import { setFreshnessPort, resetFreshnessProbe } from '../src/popupDetector.ts';
import { reversalEscrow } from '../src/reversalEscrow.ts';
import { CompensationTracker, configureCompensationTracker } from '../src/compensationTracker.ts';
import { _resetWindowFocusGuardForTest, observeScreenshotWindow } from '../src/windowFocusGuard.ts';

const originalSystem = {
  clickMouse: system.clickMouse.bind(system),
  getScreenSize: system.getScreenSize.bind(system),
};
const originalVerify = {
  captureBefore: elementVerify.captureBefore,
  settleAndVerify: elementVerify.settleAndVerify,
};

// 退化 CombinedEffect：detected 保守 false + unverifiable='screen:absent'
// （screen.effect_detected=null + unverifiable='absent' —— Δ-7 三态诚实降级）。
function degradedEffect(): CombinedEffect {
  return {
    detected: false,
    screen: { effect_detected: null, similarity_pct: 0, distance: 64, unverifiable: 'absent' },
    region: null,
    scale: 'none',
    afterBuffer: Buffer.alloc(0),
    afterHash: '',
    oscillation: null,
    unverifiable: 'screen:absent',
  };
}

function verifiedEffect(): CombinedEffect {
  return {
    ...degradedEffect(),
    detected: true,
    screen: { effect_detected: true, similarity_pct: 50, distance: 32 },
    unverifiable: undefined,
  };
}

beforeEach(() => {
  resetApproval();
  reversalEscrow.reset();
  configureCompensationTracker(null);
  // ΝΩ-5：恒 fresh 假探针 —— 过 W6R fail-closed 闸（P2b-3 同法）。
  setFreshnessPort({ groundingHash: () => 'a'.repeat(64), captureCurrentHash: async () => 'a'.repeat(64) });
  system.clickMouse = async () => { /* noop */ };
  system.getScreenSize = async () => ({ width: 1920, height: 1080 });
  // 元素树：id 1 = 危险（删除全部）—— before 快照仅在危险+令牌+验证开路径取
  // （clickElement.ts:230），故必须走危险元素 + 授予令牌才能抵达 effect 锚点。
  setAccessibilityProvider(async () => ({
    children: [
      { role: 'button', name: '删除全部', rect: { x: 400, y: 500, width: 100, height: 40 } },
    ],
  }));
  // P2b-3 注入缝：真取证面要拉起 D-5 物理微服务 —— 离线注入假件驱动退化判决。
  elementVerify.captureBefore = async (): Promise<BeforeState> => ({ screen: 'ab', region: null, focus: null });
  elementVerify.settleAndVerify = async (): Promise<CombinedEffect> => degradedEffect();
});

afterEach(() => {
  system.clickMouse = originalSystem.clickMouse;
  system.getScreenSize = originalSystem.getScreenSize;
  elementVerify.captureBefore = originalVerify.captureBefore;
  elementVerify.settleAndVerify = originalVerify.settleAndVerify;
  setAccessibilityProvider(null as any);
  resetFreshnessProbe();
  reversalEscrow.reset();
  configureCompensationTracker(null);
});

// 审批闸门开、公证通道关、验证开（取证走假件）—— P2b-3 elCfg 同律。
const CFG = {
  enableApprovalGate: true,
  dangerPatterns: 'send,发送,delete,删除',
  enableRiskGate: false, riskPatterns: '',
  maxTextLength: 1000, focusMaxAgeMs: 60_000,
  enableNotarizationLock: false,
  verifyActions: true, dryRun: false,
  adaptiveSettle: false, actionSettleMs: 1, noopSimilarityThreshold: 0.97,
  regionVerifyRadius: 0.15, physicsRules: '', intentVerify: false,
  enableOcr: false, autoRemember: false, enableInteractivityProbe: false,
} as unknown as Config;

async function runJson(tool: unknown, args: unknown): Promise<any> {
  return JSON.parse(await (tool as { execute: (a: unknown) => Promise<string> }).execute(args));
}

/** 按元素名取当前缓存 ID（ID 发号器跨提取递增，不可硬编码 —— P2b-3 同律）。 */
async function elId(name: string): Promise<number> {
  const els = await extractInteractiveElements(true);
  const hit = els.find(e => e.name === name);
  assert.ok(hit, `元素树含「${name}」`);
  return hit.id;
}

/** 铸一枚已授予的令牌（W6R fail-closed：授予须带外码 —— P2b-3 同律）。 */
function grantedToken(desc: string): string {
  const sink: ConfirmCodeDelivery[] = [];
  setConfirmCodeChannel(d => { sink.push({ ...d }); });
  const pa = approval.request(desc);
  assert.equal(approval.grantDetailed(pa.token, true, { confirmCode: sink[0]?.confirmCode }).ok, true, '令牌授予');
  return pa.token;
}

test('Δ-7 #35 click_element: 退化指纹 ⇒ effect.unverifiable 浮出机读面（#34 漏网第五消费方）', async () => {
  const tool = createClickElementTool(CFG);
  const token = grantedToken('点击「删除全部」清空列表');
  const out = await runJson(tool, { id: await elId('删除全部'), approval_token: token });
  assert.equal(out.status, 'SUCCESS', '派发成功返回（验收裁决在锚点，不在 status）');
  const effect = out.state_anchor.effect;
  assert.equal(typeof effect, 'object', '验证面在场（危险+令牌+验证开 ⇒ before 快照取证）');
  assert.equal(effect.detected, false, '指纹退化 ⇒ 保守 false（绝不当变化采信）');
  // Δ-7 消费方义务：降级注记必须浮出 —— 「未验证」≠「判定无变化」。
  assert.equal(effect.unverifiable, 'screen:absent',
    'unverifiable 机读面在场（修复前整体丢弃 ⇒ undefined）');
});

test('click_element 绑定令牌回归：canonical 身份放行，恰派发一次且验收后才消费', async () => {
  const target = { tool: 'click_element', target_description: '删除全部' };
  const sink: ConfirmCodeDelivery[] = [];
  setConfirmCodeChannel(d => { sink.push({ ...d }); });
  const pa = approval.request('点击「删除全部」清空列表', { target });
  assert.equal(approval.grantDetailed(pa.token, true, { confirmCode: sink[0]?.confirmCode }).ok, true);

  let dispatches = 0;
  system.clickMouse = async () => {
    dispatches++;
    assert.equal(approval.status(pa.token).present, true, '派发前只预留，不消费同意');
    assert.equal(approval.status(pa.token).attempts, 1);
  };
  elementVerify.settleAndVerify = async (): Promise<CombinedEffect> => {
    assert.equal(approval.status(pa.token).present, true, '验收判决返回前令牌仍在场');
    return verifiedEffect();
  };

  const out = await runJson(createClickElementTool({ ...CFG, actionSpineLifecycle: true }), { id: await elId('删除全部'), approval_token: pa.token });
  assert.equal(out.status, 'SUCCESS', JSON.stringify(out));
  assert.equal(dispatches, 1, '物理点击恰一次');
  assert.equal(out.state_anchor.acceptance.verdict, 'verified');
  assert.equal(approval.status(pa.token).present, false, ' verified effect 后才焚毁令牌');
});

test('D-G56: click_element 的最终焦点闸在 system.clickMouse 边界执行', async t => {
  setAccessibilityProvider(async () => ({
    children: [{ role: 'button', name: '打开文件', rect: { x: 400, y: 500, width: 100, height: 40 } }],
  }));
  _resetWindowFocusGuardForTest();
  observeScreenshotWindow({ foregroundTitle: 'notepad|Untitled - Notepad' });
  t.mock.method(system, 'getForegroundWindowTitle', async () => 'DeepSeek Harness');
  let dispatches = 0;
  t.mock.method(system, 'clickMouse', async (...args: unknown[]) => {
    await (args[6] as () => Promise<void>)();
    dispatches++;
  });
  const tool = createClickElementTool({ ...CFG, clickFocusGuard: true });
  const out = await runJson(tool, { id: await elId('打开文件') });
  assert.notEqual(out.status, 'SUCCESS', JSON.stringify(out));
  assert.match(JSON.stringify(out), /focus-gate-blocked|foreground/i);
  assert.equal(dispatches, 0, '宿主抢焦时不得跨过最终派发边界');
});

test('click_element double-click: count reaches dispatch and single-click approval cannot authorize it', async t => {
  const click = t.mock.method(system, 'clickMouse');
  const id = await elId('删除全部');
  const singleTarget = { tool: 'click_element', target_description: '删除全部' };
  const sink: ConfirmCodeDelivery[] = [];
  setConfirmCodeChannel(d => { sink.push({ ...d }); });
  const single = approval.request('单击「删除全部」', { target: singleTarget });
  assert.equal(approval.grantDetailed(single.token, true, { confirmCode: sink[0]?.confirmCode }).ok, true);

  const rejected = await runJson(createClickElementTool(CFG), {
    id, approval_token: single.token, click_count: 2,
  });
  assert.notEqual(rejected.status, 'SUCCESS');
  assert.equal(click.mock.callCount(), 0);
  assert.equal(approval.status(single.token).present, true);

  const doubleTarget = { ...singleTarget, clickCount: 2 as const };
  const double = approval.request('双击「删除全部」', { target: doubleTarget });
  assert.equal(approval.grantDetailed(double.token, true, { confirmCode: sink[1]?.confirmCode }).ok, true);
  const accepted = await runJson(createClickElementTool(CFG), {
    id, approval_token: double.token, click_count: 2,
  });
  assert.equal(accepted.status, 'SUCCESS', JSON.stringify(accepted));
  const args = click.mock.calls.at(-1)?.arguments;
  assert.deepEqual(args?.slice(0, 6), [
    450, 520, 'left', 2, undefined, { width: 1920, height: 1080 },
  ]);
  assert.equal(typeof args?.[6], 'function', 'click_element 必须把最终审批/焦点复核传入串行派发边界');
});

test('D-G181：click_element 绑定元素提取时的完整几何，审批等待后不重采为新鲜证据', async t => {
  const expected = { width: 1920, height: 1080, displayKey: '["screen",0,0,1920,1080,true]' };
  setAccessibilityProvider(
    async () => ({ children: [
      { role: 'button', name: '删除全部', rect: { x: 400, y: 500, width: 100, height: 40 } },
    ] }),
    async () => expected,
  );
  const id = await elId('删除全部');
  const token = grantedToken('点击「删除全部」清空列表');
  let sizeReads = 0;
  system.getScreenSize = async () => {
    sizeReads++;
    throw new Error('screen geometry must come from the element extraction binding');
  };
  const click = t.mock.method(system, 'clickMouse');

  const out = await runJson(createClickElementTool(CFG), { id, approval_token: token });
  assert.equal(out.status, 'SUCCESS', JSON.stringify(out));
  assert.deepEqual(click.mock.calls.at(-1)?.arguments[5], expected);
  assert.equal(sizeReads, 0, '不得用派发前新几何洗白旧元素坐标');
});

test('D-G181：生产几何供给不可判 ⇒ click_element 零派发', async t => {
  setAccessibilityProvider(
    async () => ({ children: [
      { role: 'button', name: '删除全部', rect: { x: 400, y: 500, width: 100, height: 40 } },
    ] }),
    async () => { throw new Error('geometry unavailable'); },
  );
  const id = await elId('删除全部');
  const token = grantedToken('点击「删除全部」清空列表');
  const click = t.mock.method(system, 'clickMouse');

  const out = await runJson(createClickElementTool(CFG), { id, approval_token: token });
  assert.equal(out.status, 'FAILED');
  assert.match(out.error ?? out.message ?? JSON.stringify(out), /geometry|坐标域| indeterminate/i);
  assert.equal(click.mock.callCount(), 0);
  assert.equal(approval.status(token).present, true, '阻断在预留前，同意不被焚毁');
});

test('click_element double-click: invalid counts fail before extraction or dispatch', async t => {
  const click = t.mock.method(system, 'clickMouse');
  for (const click_count of [0, 3, -1, 1.5, '2', null, true]) {
    await assert.rejects(
      runJson(createClickElementTool(CFG), { id: 1, click_count }),
      /click_count.*(?:integer|one of \[1,2\])/,
    );
  }
  assert.equal(click.mock.callCount(), 0);
});

test('click_element 托管道回归：mint 的 planId/semantics 随 beginAttempt 传入且结算无孤儿', async t => {
  reversalEscrow.arm({ now: () => Date.now() });
  elementVerify.settleAndVerify = async (): Promise<CombinedEffect> => verifiedEffect();
  const token = grantedToken('点击「删除全部」清空列表');
  const reservations: Array<Parameters<typeof approval.beginAttempt>[1]> = [];
  const beginAttempt = approval.beginAttempt.bind(approval);
  t.mock.method(approval, 'beginAttempt', (tok: string, opts?: Parameters<typeof approval.beginAttempt>[1]) => {
    reservations.push(opts);
    return beginAttempt(tok, opts);
  });

  const out = await runJson(createClickElementTool({ ...CFG, enableReversibilityLanes: true }), {
    id: await elId('删除全部'), approval_token: token,
  });
  assert.equal(out.status, 'SUCCESS');
  const planId = out.state_anchor.reversibility_lane.escrow_plan as string;
  assert.equal(typeof planId, 'string');
  assert.equal(reservations.length, 1);
  assert.equal(reservations[0]?.escrow?.planId, planId);
  assert.equal(reservations[0]?.escrow?.semantics, 'file-delete');
  assert.deepEqual(reservations[0]?.target, { tool: 'click_element', target_description: '删除全部' });
  assert.equal(out.state_anchor.reversibility_lane.target_bound, true);
  await reversalEscrow.idle();
  assert.deepEqual(reversalEscrow.dumpInFlight(), [], '验收消费后无孤儿预案');
  assert.equal(reversalEscrow.dumpLedger().length, 1);
  assert.equal(reversalEscrow.dumpLedger()[0]?.planId, planId);
  assert.equal(reversalEscrow.dumpLedger()[0]?.outcome, 'verified');
  assert.equal(reversalEscrow.dumpLedger()[0]?.targetDigest,
    computeTargetDigest({ tool: 'click_element', target_description: '删除全部' }));
});

test('click_element compensation anchor is opt-in and reports verified recovery', async () => {
  const tracker = new CompensationTracker({ now: () => Date.now() });
  configureCompensationTracker(tracker);
  reversalEscrow.arm({
    now: () => Date.now(),
    hashPort: { capture: async () => '0'.repeat(64) },
    executorPort: { execute: async () => ({ ok: true }) },
    compensationObserver: tracker.record,
  });
  elementVerify.settleAndVerify = async (): Promise<CombinedEffect> => degradedEffect();

  const enabledToken = grantedToken('点击「删除全部」清空列表');
  const enabled = await runJson(createClickElementTool({
    ...CFG,
    enableReversibilityLanes: true,
    actionSpineLifecycle: true,
    actionSpineCompensationLifecycle: true,
    actionSpineCompensationWaitMs: 1_000,
  } as Config), { id: await elId('删除全部'), approval_token: enabledToken });
  assert.equal(enabled.status, 'SUCCESS', JSON.stringify(enabled));
  assert.deepEqual(enabled.state_anchor.compensation, {
    plan_id: enabled.state_anchor.reversibility_lane.escrow_plan,
    status: 'verified',
    disposition: 'retry-allowed',
    reason_code: 'compensation-verified',
  });
  assert.equal(JSON.stringify(enabled).includes(enabledToken), false);

  const disabledToken = grantedToken('点击「删除全部」清空列表');
  const disabled = await runJson(createClickElementTool({
    ...CFG,
    enableReversibilityLanes: true,
    actionSpineLifecycle: true,
    actionSpineCompensationLifecycle: false,
    actionSpineCompensationWaitMs: 1_000,
  } as Config), { id: await elId('删除全部'), approval_token: disabledToken });
  assert.equal(disabled.status, 'SUCCESS', JSON.stringify(disabled));
  assert.equal(disabled.state_anchor.compensation, undefined);
});

// 源级金丝雀：第五锚点同律补键（防回归 —— 静默丢键即红，四孪生同律）。
test('D-8 audit: click_element modified approval binds the canonical pointer identity', async () => {
  const target = { tool: 'click_element', target_description: '删除全部', modifiers: ['ctrl'] };
  const sink: ConfirmCodeDelivery[] = [];
  setConfirmCodeChannel(d => { sink.push({ ...d }); });
  const pa = approval.request('按住 Control 点击「删除全部」清空列表', { target });
  assert.equal(approval.grantDetailed(pa.token, true, { confirmCode: sink[0]?.confirmCode }).ok, true);

  let dispatches = 0;
  system.clickMouse = async (_x: number, _y: number, _button: string, ...rest: unknown[]) => {
    dispatches++;
    assert.deepEqual(rest.slice(0, 3), [1, ['ctrl'], { width: 1920, height: 1080 }]);
  assert.equal(typeof rest[3], 'function', '最终派发闸必须随坐标与修饰键一同传入');
    assert.equal(approval.status(pa.token).present, true);
  };
  elementVerify.settleAndVerify = async (): Promise<CombinedEffect> => {
    assert.equal(approval.status(pa.token).present, true);
    return verifiedEffect();
  };

  const out = await runJson(createClickElementTool(CFG), {
    id: await elId('删除全部'), approval_token: pa.token, modifiers: ['control'],
  });
  assert.equal(out.status, 'SUCCESS', JSON.stringify(out));
  assert.equal(dispatches, 1);
  assert.equal(out.state_anchor.acceptance.verdict, 'verified');
  assert.equal(approval.status(pa.token).present, false);
});

test('D-8 audit: click_element modifier drift cannot spend the token or dispatch', async () => {
  const target = { tool: 'click_element', target_description: '删除全部', modifiers: ['ctrl'] };
  const sink: ConfirmCodeDelivery[] = [];
  setConfirmCodeChannel(d => { sink.push({ ...d }); });
  const pa = approval.request('按住 Control 点击「删除全部」清空列表', { target });
  assert.equal(approval.grantDetailed(pa.token, true, { confirmCode: sink[0]?.confirmCode }).ok, true);

  let dispatches = 0;
  system.clickMouse = async () => { dispatches++; };
  const out = await runJson(createClickElementTool(CFG), {
    id: await elId('删除全部'), approval_token: pa.token, modifiers: ['shift'],
  });
  assert.notEqual(out.status, 'SUCCESS', JSON.stringify(out));
  assert.equal(out.state_anchor.reason, 'token-not-granted-or-expired');
  assert.equal(dispatches, 0);
  assert.equal(approval.status(pa.token).present, true);
  assert.equal(approval.status(pa.token).attempts, 0);
});

test('Δ-7 #35 源级: clickElement effect 锚点纯加法携带 unverifiable 键', () => {
  const src = readFileSync(new URL('../src/tools/clickElement.ts', import.meta.url), 'utf8');
  assert.ok(src.includes('...(effect.unverifiable ? { unverifiable: effect.unverifiable } : {})'),
    'clickElement: effect 锚点纯加法补 unverifiable（消费方义务兑现，四孪生同律）');
});