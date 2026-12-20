// test/tel3.fix.test.ts
// ΤΕΛΟΣ 纪元 工单 ΤΕΛ-3：激活能力限缩令牌的生产铸造面 + 消费点全景复核。
//
// 执法铁律（本册全量覆盖）：
//   · ΤΕΛ-3a 生产铸造绑定：request_approval 携 target ⇒ 铸出的令牌携 targetDigest
//     （macaroon 式 caveat），绑定令牌对不匹配目标 fail-closed 拒绝（拒绝先于
//     簿记变异、不焚毁令牌），匹配目标闭环兑现；
//   · ΤΕΛ-3b 全消费点 inventory：validate/beginAttempt/consume 三面全部携带
//     targetHint（行为级：重放路径兑换闭环；源级：其余工具的接线金丝雀）；
//   · ΤΕΛ-3c 兼容律：不携 target 的铸造路径输出面逐字节保持旧形态（键集锁定），
//     绑定是 opt-in 升级面 —— 未绑定令牌对 hint 免疫（既有行为零变化）。
// 全部用例离线确定性：码从带外 sink 采集、物理派发经假 system 拦截。
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import {
  approval, resetApproval, setConfirmCodeChannel, computeTargetDigest, targetRejectionOf,
  type ConfirmCodeDelivery,
} from '../src/approval.ts';
import { boundTargetOf } from '../src/approval.security.ts';
import { createRequestApprovalTool, createGrantApprovalTool } from '../src/tools/approvalTools.ts';
import { createDragMouseTool } from '../src/tools/dragMouse.ts';
import { replayOneTraced } from '../src/tools/replayActions.ts';
import { settleReplayApproval } from '../src/replayGate.ts';
import { SAFETY_GATE_BLOCK } from '../src/tools/actionGate.ts';
import { system } from '../src/system.ts';
import type { Config } from '../src/config.ts';

const here = dirname(fileURLToPath(import.meta.url));
const src = (p: string): string => readFileSync(join(here, '..', 'src', 'tools', p), 'utf8');

// ─── 带外码采集（生产中人类的视角 —— 模型只见 sha256 簿记） ───
const deliveries: ConfirmCodeDelivery[] = [];
function armChannel(): void {
  deliveries.length = 0;
  setConfirmCodeChannel(d => { deliveries.push({ ...d }); });
}
function codeOf(token: string): string {
  return deliveries.find(d => d.token === token)?.confirmCode ?? '';
}

/** 工具执行面便捷转换（w1approval 同律） */
type Exec = (args: unknown) => Promise<string>;
function exec(t: unknown): Exec {
  return (t as unknown as { execute: (a: unknown) => Promise<string> }).execute.bind(t);
}

const cfg = {
  enableApprovalGate: true, enableDemonstrations: false,
  approvalTokenTtlMs: 600_000, approvalMaxAttempts: 5,
} as unknown as Config;

// ─── 假 system：物理派发计数器（重放路径行为级断言的事实源） ───
const originals = {
  getScreenSize: system.getScreenSize.bind(system),
  clickMouse: system.clickMouse.bind(system),
  dragMouse: system.dragMouse.bind(system),
};
let clicks = 0;
let drags: unknown[][] = [];
function installFakeSystem(): void {
  clicks = 0;
  drags = [];
  system.getScreenSize = async () => ({ width: 1920, height: 1080 });
  system.clickMouse = async () => { clicks++; };
  system.dragMouse = async (...args: unknown[]) => { drags.push(args); };
}

beforeEach(() => {
  resetApproval(); // 令牌/桶/观察者/带外通道/绑定簿记一并归零
  installFakeSystem();
});
afterEach(() => {
  system.getScreenSize = originals.getScreenSize;
  system.clickMouse = originals.clickMouse;
  system.dragMouse = originals.dragMouse;
});

// ═══ ΤΕΛ-3a①：生产铸造绑定闭环（坐标级 click_mouse 方言） ═══

test('ΤΕΛ-3a①: request_approval 携 target ⇒ 令牌携 targetDigest；不匹配 fail-closed 拒绝；匹配闭环兑现', async () => {
  armChannel();
  const reqTool = createRequestApprovalTool(cfg);
  const grantTool = createGrantApprovalTool(cfg);

  // 铸造：模型声明「这次同意买的是什么」（tool + 坐标域 + 目标描述）
  const target = { tool: 'click_mouse', x: 0.42, y: 0.61, target_description: '发送按钮' };
  const reqRaw = await exec(reqTool)({ description: 'click 发送 to submit the email', target });
  const reqOut = JSON.parse(reqRaw);
  assert.equal(reqOut.status, 'PENDING_USER_CONSENT');
  // 绑定事实透明化：state_anchor.target_binding.bound=true；指引声明强制比对
  assert.equal(reqOut.state_anchor.target_binding.bound, true, '铸造面如实申报绑定成立');
  assert.match(reqOut.next_step, /TARGET-BOUND/, '铸造面指引：兑换必须携同一形状');
  const token = reqOut.state_anchor.token as string;

  // ΤΕΛ-3a 核心：铸出的令牌真携 targetDigest（与声明形状的规范化摘要逐字节一致）
  assert.equal(boundTargetOf(token), computeTargetDigest(target), '令牌簿记携带声明目标的规范化摘要');
  assert.equal(approval.status(token).targetBound, true, 'status 面同样申报 targetBound');

  // 授予（用户交码）⇒ 授予回执对绑定令牌如实标注（未绑定路径零新键见 ΤΕΛ-3c①）
  const gRaw = await exec(grantTool)({ token, grant: true, confirm_code: codeOf(token) });
  const gOut = JSON.parse(gRaw);
  assert.equal(gOut.status, 'GRANTED');
  assert.equal(gOut.state_anchor.target_bound, true, '授予回执申报 target_bound');
  assert.match(gOut.next_step, /TARGET-BOUND/);

  // 执法：不匹配目标 fail-closed 拒绝（validate/beginAttempt/consume 三面）
  const drifted = { ...target, x: 0.9 };
  assert.equal(approval.validate(token, drifted), false, '错坐标 ⇒ validate 拒绝');
  const rej = targetRejectionOf();
  assert.ok(rej && rej.token === token, '拒绝透明化在册');
  if (rej) assert.equal(rej.reason, 'target-mismatch', '拒绝成因 = target-mismatch');
  assert.equal(approval.beginAttempt(token, { target: drifted }), false, '错坐标 ⇒ 预留拒绝');
  assert.equal(approval.consume(token, drifted), false, '错坐标 ⇒ 消费拒绝');
  assert.equal(approval.status(token).present, true, '不匹配不焚毁（合法持有者可再来）');

  // 兑换闭环：匹配目标（千分位抖动带内）⇒ 预留 + 验收式消费成功 + 一次性焚毁
  const jittered = { ...target, x: 0.4204, y: 0.6096 }; // 量化到 1/1000 后与声明同桶
  assert.equal(approval.beginAttempt(token, { target: jittered }), true, '抖动带内 ⇒ 预留成功');
  assert.equal(approval.consume(token, jittered), true, '匹配 ⇒ 验收消费成功');
  assert.equal(approval.status(token).present, false, '兑现后焚毁（一次同意恰一次兑现）');
});

// ═══ ΤΕΛ-3a②：描述级绑定（click_element 方言）—— ID 寻址的绑定粒度 ═══

test('ΤΕΛ-3a②: 描述级 target（click_element 方言）铸造绑定 + 元素名匹配兑现', async () => {
  armChannel();
  const reqTool = createRequestApprovalTool(cfg);
  const out = JSON.parse(await exec(reqTool)({
    description: 'click the 归档 button',
    target: { tool: 'click_element', target_description: '归档' },
  }));
  assert.equal(out.state_anchor.target_binding.bound, true);
  const token = out.state_anchor.token as string;
  assert.equal(
    boundTargetOf(token),
    computeTargetDigest({ tool: 'click_element', target_description: '归档' }),
    '描述级绑定：摘要只含 tool+目标描述（坐标缺席不参与）',
  );
  assert.equal(approval.grantDetailed(token, true, { confirmCode: codeOf(token) }).ok, true);
  // 与 clickElement 消费点同形状（tool:'click_element' + 元素名）⇒ 兑换通过
  assert.equal(
    approval.consume(token, { tool: 'click_element', target_description: '归档' }),
    true, '同方言描述 ⇒ 兑换成功',
  );
  // 异方言（click_mouse 同描述）⇒ 摘要不同 ⇒ fail-closed（tool 是能力身份的一部分）
  const req2 = JSON.parse(await exec(reqTool)({
    description: 'click the 归档 button again',
    target: { tool: 'click_mouse', target_description: '归档' },
  }));
  const t2 = req2.state_anchor.token as string;
  approval.grantDetailed(t2, true, { confirmCode: codeOf(t2) });
  assert.equal(
    approval.consume(t2, { tool: 'click_element', target_description: '归档' }),
    false, '跨工具方言 ⇒ 拒绝（同意买的是 click_mouse，不是 click_element）',
  );
});

// ═══ ΤΕΛ-3a④：生产 request_approval 热键键形绑定 ═══

test('ΤΕΛ-3a④: 生产铸造面保留 press_hotkey keys，并规范化大小写/顺序/重复', async () => {
  armChannel();
  const reqTool = createRequestApprovalTool(cfg);
  const out = JSON.parse(await exec(reqTool)({
    description: 'close the order window with ctrl+w',
    target: {
      tool: 'press_hotkey', surface: 'host:1', target_description: '关闭订单窗口',
      keys: [' W ', 'CTRL', 'ctrl'],
    },
  }));
  assert.equal(out.state_anchor.target_binding.bound, true);
  const token = out.state_anchor.token as string;
  assert.equal(
    boundTargetOf(token),
    computeTargetDigest({
      tool: 'press_hotkey', surface: 'host:1', target_description: '关闭订单窗口', keys: ['ctrl', 'w'],
    }),
    '生产铸造面不能丢弃热键键形；规范化后与兑换 canonical hint 同摘要',
  );
  approval.grantDetailed(token, true, { confirmCode: codeOf(token) });
  assert.equal(approval.consume(token, {
    tool: 'press_hotkey', surface: 'host:1', target_description: '关闭订单窗口', keys: ['w', 'ctrl'],
  }), true, '同键异序/大小写 ⇒ 同一绑定，兑换成功');
});

// ═══ ΤΕΛ-3a③：垃圾 target 防御式（绝不抛 + 诚实申报绑定缺席） ═══

test('ΤΕΛ-3a③: target 为垃圾形态 ⇒ 不抛、令牌按未绑定铸造、输出面如实申报成因', async () => {
  armChannel();
  const reqTool = createRequestApprovalTool(cfg);
  // 对象形语义垃圾（类型合法但无可绑定身份）⇒ execute 内防御式解析：
  // 绑定缺席 + 成因申报（request 宽容面 + 输出面诚实申报，绝不静默降级）
  for (const bad of [{ target_description: 'tool 缺席' }, { tool: '   ' }]) {
    const out = JSON.parse(await exec(reqTool)({ description: 'pay the bill', target: bad }));
    assert.equal(out.status, 'PENDING_USER_CONSENT', `垃圾形态 ${JSON.stringify(bad)} 不炸铸造主流程`);
    assert.equal(out.state_anchor.target_binding.bound, false, '绑定未成立如实申报');
    assert.match(out.state_anchor.target_binding.reason, /invalid-target-shape/, '成因可归因');
    const token = out.state_anchor.token as string;
    assert.equal(boundTargetOf(token), undefined, '簿记无绑定（不铸「看似绑定实则空」的摘要）');
  }
  // 非对象形/嵌套字段类型错 ⇒ dsh-tools schema 边界结构化拒绝（框架
  // fail-closed，与 description 传错类型同一方言 —— 不经 execute，绝不静默放行）
  for (const bad of ['not-an-object', 42, ['array'], { tool: 42, x: 'NaN' }]) {
    await assert.rejects(
      exec(reqTool)({ description: 'pay the bill', target: bad }),
      /invalid arguments/,
      `非对象形态/字段类型错 ${JSON.stringify(bad)} 在框架边界被拒`,
    );
  }
});

// ═══ ΤΕΛ-3c①：兼容律 —— 无 target 的铸造路径输出面逐字节保持旧形态 ═══

test('ΤΕΛ-3c①: 不携 target ⇒ 输出键集与旧形态完全一致（绑定是 opt-in 升级面）', async () => {
  armChannel();
  const reqTool = createRequestApprovalTool(cfg);
  const grantTool = createGrantApprovalTool(cfg);
  const raw = await exec(reqTool)({ description: 'send the report' });
  // 键集锁定：state_anchor 恰含旧七键（token/action/expires_in_seconds/retry_budget/
  // confirm_code_required/confirm_channel/staging）—— 绑定面零渗漏
  const out = JSON.parse(raw);
  assert.deepEqual(
    Object.keys(out.state_anchor).sort(),
    ['action', 'confirm_channel', 'confirm_code_required', 'expires_in_seconds',
      'retry_budget', 'staging', 'token'].sort(),
    '无 target 调用的 state_anchor 键集与接线前逐字节一致',
  );
  assert.ok(!raw.includes('target_binding') && !raw.includes('target_bound') && !raw.includes('TARGET-BOUND'),
    '旧形态文本面零新词');
  const token = out.state_anchor.token as string;
  assert.equal(boundTargetOf(token), undefined, '未绑定（兼容面）');

  // 授予回执同样零新键（target_bound 只对绑定令牌入键）
  const gRaw = await exec(grantTool)({ token, grant: true, confirm_code: codeOf(token) });
  const gOut = JSON.parse(gRaw);
  assert.deepEqual(Object.keys(gOut.state_anchor).sort(), ['granted', 'token'].sort());
  assert.ok(!gRaw.includes('target_bound') && !gRaw.includes('TARGET-BOUND'));

  // 未绑定令牌对 hint 免疫：无 hint 裸消费成功（ΠΑΝ-5 兼容律的运行面证据）
  assert.equal(approval.consume(token), true, '裸 consume 照常成功（未绑定 ⇒ hint 免疫）');
  assert.equal(approval.status(token).present, false, '消费后焚毁（旧语义）');
});

// ═══ ΤΕΛ-3c②：公开结算面三参旧签名向后兼容（未绑定令牌零行为） ═══

test('ΤΕΛ-3c②: settleReplayApproval 三参旧签名照常工作（hint 可选 —— 未绑定令牌免疫）', async () => {
  armChannel();
  const pa = approval.request('delete the file');
  approval.grantDetailed(pa.token, true, { confirmCode: codeOf(pa.token) });
  assert.equal(approval.beginAttempt(pa.token), true, '无 opts 的 beginAttempt 照常（旧签名）');
  settleReplayApproval(pa.token, { dangerDispatched: true, worldVerified: true }); // 三参旧形态
  assert.equal(approval.status(pa.token).present, false, '旧签名结算照常焚毁');
});

// ═══ ΤΕΛ-3b①：重放路径兑换闭环（行为级 —— 预留/结算双端 hint 接线的执法证据） ═══

test('ΤΕΛ-3b①: 绑定令牌的危险重放步 —— 匹配形状贯通预留+结算；不匹配在闸门 fail-closed', async () => {
  armChannel();
  const gate = {
    dangerPatterns: 'delete,删除', enableNotarizationLock: false,
    verifyActions: false, allowUnverifiedDangerous: true,
  };

  // 绑定令牌：与重放步参数同一形状（tool/x/y/描述 —— replayTargetHintOf 方言）
  const pa = approval.request('删除归档文件', {
    target: { tool: 'click_mouse', x: 0.5, y: 0.5, target_description: '删除' },
  });
  approval.grantDetailed(pa.token, true, { confirmCode: codeOf(pa.token) });

  // 匹配：闸门（ΠΑΝ-114 validate 携 hint）+ beginAttempt（ΤΕΛ-3b 预留面携 hint）
  // + 步终结算 consume（ΤΕΛ-3b 携 hint）全链贯通 —— clicks=1 证明物理派发发生
  const ok = await replayOneTraced({
    tool: 'click_mouse',
    args: { x: 0.5, y: 0.5, target_description: '删除', approval_token: pa.token },
  }, gate);
  assert.equal(ok.line, 'clicked', '绑定令牌 + 匹配形状 ⇒ 重放贯通（预留未被 target-hint-required 拒绝）');
  assert.equal(clicks, 1, '物理派发恰一次');
  assert.deepEqual(
    ok.reservedTargetHint,
    { tool: 'click_mouse', x: 0.5, y: 0.5, target_description: '删除' },
    '预留形状随结果携带（结算 consume 的比对凭据）',
  );
  settleReplayApproval(pa.token, { dangerDispatched: true, worldVerified: true }, ok.reservedTargetHint);
  assert.equal(approval.status(pa.token).present, false, '绑定令牌以匹配形状验收式兑现（闭环）');

  // 不匹配：绑定到另一坐标 ⇒ 闸门 validate（同标准 hint）先行拒绝 —— fail-closed
  const pb = approval.request('删除另一处文件', {
    target: { tool: 'click_mouse', x: 0.9, y: 0.1, target_description: '删除' },
  });
  approval.grantDetailed(pb.token, true, { confirmCode: codeOf(pb.token) });
  const blocked = await replayOneTraced({
    tool: 'click_mouse',
    args: { x: 0.5, y: 0.5, target_description: '删除', approval_token: pb.token },
  }, gate);
  assert.ok(blocked.line.includes(SAFETY_GATE_BLOCK), '不匹配目标 ⇒ 重放被安全闸门拦截');
  assert.equal(blocked.reservedApprovalToken, undefined, '拦截先于预留（未派发）');
  assert.equal(approval.status(pb.token).present, true, '令牌未焚毁（fail-closed 不等于惩罚持有者）');
});

// ═══ D-8：修饰键审批生产铸造与 drag 闸门同形 ═══

test('D-8①: request_approval.target.modifiers 进入生产绑定摘要，非法语义拒绝铸造', async () => {
  armChannel();
  const reqTool = createRequestApprovalTool(cfg);
  const target = {
    tool: 'drag_mouse', target_description: '删除', modifiers: [' SHIFT ', 'control', 'shift'],
  };
  const out = JSON.parse(await exec(reqTool)({ description: 'modified drag to delete', target }));
  assert.equal(out.status, 'PENDING_USER_CONSENT');
  assert.equal(out.state_anchor.target_binding.bound, true);
  const token = out.state_anchor.token as string;
  assert.equal(
    boundTargetOf(token),
    computeTargetDigest({ ...target, modifiers: ['ctrl', 'shift'] }),
    '公开铸造面不得丢弃修饰键能力域',
  );
  const invalid = await exec(reqTool)({
    description: 'modified drag to delete',
    target: { ...target, modifiers: ['UNKNOWN'] },
  });
  assert.match(invalid, /Invalid target\.modifiers/);
  assert.ok(!invalid.includes('PENDING_USER_CONSENT'), '非法修饰键不得铸造审批令牌');
});

test('D-8②: drag_mouse 两道闸门与兑换共用修饰键形状，匹配兑现而漂移拒绝', async () => {
  armChannel();
  const dragCfg = {
    ...cfg, dangerPatterns: 'delete,删除', riskPatterns: 'delete,删除',
    enableRiskGate: true, enableNotarizationLock: false,
    verifyActions: false, allowUnverifiedDangerous: true,
  } as unknown as Config;
  const tool = createDragMouseTool(dragCfg);
  const target = { tool: 'drag_mouse', target_description: '删除', modifiers: ['ctrl', 'shift'] };
  const pa = approval.request('modified drag to delete', { target });
  const granted = approval.grantDetailed(pa.token, true, { confirmCode: codeOf(pa.token) });
  assert.equal(granted.ok, true, !granted.ok ? JSON.stringify(granted) : 'grant failed');
  const accepted = JSON.parse(await exec(tool)({
    startX: 0.2, startY: 0.3, endX: 0.8, endY: 0.9,
    target_description: '删除', modifiers: ['SHIFT', 'control'], approval_token: pa.token,
  }));
  assert.notEqual(accepted.status, 'ACTION_REQUIRED', JSON.stringify(accepted));
  assert.equal(drags.length, 1);
  assert.deepEqual(drags[0]?.[2], ['ctrl', 'shift']);
  assert.deepEqual(drags[0]?.[3], { width: 1920, height: 1080 }, '实时几何必须贯穿拖拽派发');
  assert.equal(approval.status(pa.token).present, false);

  const drift = approval.request('different modified drag to delete', {
    target: { ...target, modifiers: ['ctrl'] },
  });
  approval.grantDetailed(drift.token, true, { confirmCode: codeOf(drift.token) });
  const rejected = JSON.parse(await exec(tool)({
    startX: 0.2, startY: 0.3, endX: 0.8, endY: 0.9,
    target_description: '删除', modifiers: ['ctrl', 'shift'], approval_token: drift.token,
  }));
  assert.equal(rejected.status, 'ACTION_REQUIRED');
  assert.equal(drags.length, 1, '能力域漂移先于派发拒绝');
  assert.equal(approval.status(drift.token).present, true);
});

// ═══ ΤΕΛ-3b②：全消费点 inventory（源级金丝雀 —— 接线的完备性执法） ═══
//
// 物理动作工具统一经 Action Spine 预留/结算；金丝雀同时检查：
//   1. 每个工具把与能力域比对同形状的 targetHint 交给 spine；
//   2. spine 的预留与两条验收消费分支都保留该 hint；
//   3. 迁移工具不存在绕过 spine 的裸 consume/beginAttempt 旁路。
test('ΤΕΛ-3b②: 全消费点 inventory —— 每一处兑换面都携 targetHint（源级金丝雀）', () => {
  const approvalTools = src('approvalTools.ts');
  const actionSpine = src('actionSpine.ts');
  const clickMouse = src('clickMouse.ts');
  const dragMouse = src('dragMouse.ts');
  const clickElement = src('clickElement.ts');
  const pressHotkey = src('pressHotkey.ts');
  const replayActions = src('replayActions.ts');
  const skillTools = src('skillTools.ts');
  const actionGate = src('actionGate.ts');

  // ΤΕΛ-3a 生产铸造面：target 透传 approval.request 的 opts.target
  assert.match(approvalTools, /\.\.\.\(mintTarget !== undefined \? \{ target: mintTarget \} : \{\}\)/,
    'request_approval 把模型声明透传到 request 的 opts.target');

  // Action Spine：预留保留 target/escrow；两条验收消费分支按同形状 hint 兑换。
  assert.match(actionSpine, /approval\.beginAttempt\(input\.token, \{/,
    'spine 原子预留经 approval.beginAttempt');
  assert.match(actionSpine, /\.\.\.\(input\.targetHint \? \{ target: input\.targetHint \} : \{\}\)/,
    'spine 预留携调用方 targetHint');
  assert.match(actionSpine, /approval\.consume\(token, hint(?:, planId)?\)/,
    'spine 兑换助手携比对凭据');
  assert.equal((actionSpine.match(/redeemApprovalWithHint\(input\.token, input\.targetHint(?:, input\.escrowPlanId)?\)/g) ?? []).length, 2,
    'spine 的 verified 与 unverified-dispatch 两条消费分支均携预留同形状 hint');
  assert.match(actionSpine, /releaseReservation: input\.reservationHeld/,
    'spine 预派发中止只释放本回合自有预留');

  // clickMouse：坐标级 hint 单源铸造并同时交给预留与验收结算；托管道预案不丢失。
  assert.match(clickMouse, /const approvalTargetHint = \{\s*tool: 'click_mouse' as const, x, y, surface, \.\.\.clickBinding/,
    'clickMouse 坐标级 targetHint 单源铸造');
  assert.match(clickMouse, /reserveActionAttempt\(\{[\s\S]*?targetHint: approvalTargetHint/,
    'clickMouse 派发预留携坐标级 targetHint');
  assert.match(clickMouse, /settleActionAttemptDetailed\(\{[\s\S]*?targetHint: approvalTargetHint/,
    'clickMouse 验收结算携同一坐标级 targetHint');
  assert.match(clickMouse, /reserveActionAttempt\(\{[\s\S]*?escrowPlanId: laneGate\.applied \? laneGate\.escrowPlanId : undefined,\s*escrowSemantics: laneGate\.applied \? laneGate\.verdict\.semantics : undefined,/,
    'clickMouse 预留携 laneGate 托管道预案与语义');

  // dragMouse：描述级 hint（含修饰键能力域）单源铸造并贯穿预留与结算。
  assert.match(dragMouse, /const approvalTargetHint = \{\s*tool: 'drag_mouse' as const, target_description: effTarget, \.\.\.dragBinding/,
    'dragMouse 描述级 targetHint 单源铸造');
  assert.match(dragMouse, /reserveActionAttempt\(\{[\s\S]*?targetHint: approvalTargetHint/,
    'dragMouse 派发预留携描述级 targetHint');
  assert.match(dragMouse, /reserveActionAttempt\(\{[\s\S]*?escrowPlanId: laneGate\.applied \? laneGate\.escrowPlanId : undefined,\s*escrowSemantics: laneGate\.applied \? laneGate\.verdict\.semantics : undefined,/,
    'dragMouse 预留携 laneGate 托管道预案与语义');
  assert.match(dragMouse, /settleActionAttemptDetailed\(\{[\s\S]*?targetHint: approvalTargetHint,\s*escrowPlanId: laneGate\.applied \? laneGate\.escrowPlanId : undefined,/,
    'dragMouse 验收结算携同一描述级 hint 与托管道预案');

  // clickElement：描述级 hint（含双击次数/修饰键）单源铸造并贯穿预留与结算。
  assert.match(clickElement, /approvalTargetHint = \{\s*tool: 'click_element' as const, target_description: effTargetName, \.\.\.clickBinding/,
    'clickElement 描述与次数 targetHint 单源铸造');
  assert.match(clickElement, /reserveActionAttempt\(\{[\s\S]*?targetHint: approvalTargetHint/,
    'clickElement 派发预留携描述与次数 targetHint');
  assert.match(clickElement, /reserveActionAttempt\(\{[\s\S]*?escrowPlanId: laneGate\.applied \? laneGate\.escrowPlanId : undefined,\s*escrowSemantics: laneGate\.applied \? laneGate\.verdict\.semantics : undefined,/,
    'clickElement 预留携 laneGate 托管道预案与语义');
  assert.match(clickElement, /settleActionAttemptDetailed\(\{[\s\S]*?targetHint: approvalTargetHint,\s*escrowPlanId: preDispatchPlanId,/,
    'clickElement 验收结算携同一描述级 hint 与预派发预案');

  // pressHotkey：canonical hint 同时用于预留、正常结算与异常结算。
  assert.match(pressHotkey, /replayTargetHintOf\('press_hotkey', \{ keys: effectiveKeys, context_description, surface \}\)/,
    'pressHotkey 预留与消费共用含有效保持键的 canonical targetHint');
  assert.match(pressHotkey, /reserveActionAttempt\(\{[\s\S]*?targetHint: approvalTarget/,
    'pressHotkey 派发预留携 canonical targetHint');
  assert.equal((pressHotkey.match(/settleActionAttemptDetailed\(\{/g) ?? []).length, 2,
    'pressHotkey 正常与异常路径都经 spine 结算');
  assert.equal((pressHotkey.match(/settleActionAttemptDetailed\(\{[\s\S]*?targetHint: approvalTarget/g) ?? []).length, 2,
    'pressHotkey 两条结算路径均携预留时的同形状 hint');

  // replayActions：canonical hint 预留；统一证据面携预留形状结算
  assert.match(replayActions, /approval\.beginAttempt\(String\(a\.approval_token\), \{ target: hint \}\)/,
    '重放步派发预留携 targetHint');
  assert.match(replayActions, /export async function replayOneVerified\(/,
    '默认重放与技能共用步级世界证据结算面');
  assert.match(replayActions, /settleReservedApproval\(result\.reservedApprovalToken, false, 'replay-step-verified', result\.reservedTargetHint\)/,
    '阳性世界证据按预留形状经统一结算面 consume');
  assert.match(replayActions, /settleReservedApproval\(result\.reservedApprovalToken, true,[\s\S]*?result\.reservedTargetHint\)/,
    '死步/不可证按预留形状 attemptFailed');
  assert.match(skillTools, /replayOneVerified\(effective, config\)/,
    'run_skill 委托统一证据结算面，不把 API 成功当世界证据');

  // actionGate（ΠΑΝ-114 已接保持）：validate 两处携 targetHintOf
  assert.equal((actionGate.match(/approval\.validate\(approval_token, (targetHintOf\(kind, a\)|hotkeyHint)\)/g) ?? []).length, 2,
    '闸门两处 validate 携与 consume 同标准的 hint');

  // 完备性执法：迁移工具不得绕过 spine 直接 consume/beginAttempt/attemptFailed/abortPreDispatch。
  for (const f of ['clickMouse.ts', 'dragMouse.ts', 'clickElement.ts', 'pressHotkey.ts']) {
    const text = src(f);
    assert.equal((text.match(/approval\.consume\(/g) ?? []).length, 0, `${f} 不得绕过 spine 直接 consume`);
    assert.equal((text.match(/approval\.beginAttempt\(/g) ?? []).length, 0, `${f} 不得绕过 spine 直接 beginAttempt`);
    assert.equal((text.match(/approval\.attemptFailed\(/g) ?? []).length, 0, `${f} 不得绕过 spine 直接 attemptFailed`);
    assert.equal((text.match(/approval\.abortPreDispatch\(/g) ?? []).length, 0, `${f} 不得绕过 spine 直接 abortPreDispatch`);
  }

  // 所有保留的直接兑换面必须携第二参；spine 自身也在同一执法范围内。
  for (const f of ['actionSpine.ts', 'replayActions.ts']) {
    const text = src(f);
    const totalConsume = (text.match(/approval\.consume\(/g) ?? []).length;
    const armedConsume = (text.match(/approval\.consume\([^;]*?,/g) ?? []).length;
    assert.equal(armedConsume, totalConsume, `${f} 的 approval.consume 全部携比对凭据（无裸调用）`);
    const totalBegin = (text.match(/approval\.beginAttempt\(/g) ?? []).length;
    const armedBegin = (text.match(/approval\.beginAttempt\([^;]*?,\s*\{/g) ?? []).length;
    assert.equal(armedBegin, totalBegin, `${f} 的 approval.beginAttempt 全部携比对凭据（无裸调用）`);
  }
});
