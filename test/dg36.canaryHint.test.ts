// test/dg36.canaryHint.test.ts
// D-G36 执法册：canaryLogic 让位探针补 targetHint 透传（绑定令牌精确让位）。
// 病灶：classifyCanaryTrigger 第 2 步 approval.validate(token) 裸调（无 hint）——
// 绑定令牌（ΠΑΝ-5 macaroon caveat）下 targetBindingCheck 恒 'target-hint-required'
// ⇒ false ⇒ 金丝雀误判「无审批」继续往下走，对本已获用户批准的目标多跑一次可逆
// 微探针试演（安全方向冗余，非绕过：actionGate 派发闸仍强制比对）。修法：本地铸
// targetHintOf 同款 hint（{tool, x?, y?, target_description ?? expected_text}，
// computeTargetDigest 中央规范化）传 validate(token, hint)：绑定相符 ⇒ 正确让位
// approval-present；未绑定令牌零行为（hint 无关 —— 兼容律）。先复现红后修绿。
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { classifyCanaryTrigger, type CanaryEpistemicPorts } from '../src/guards/canaryLogic.ts';
import { approval, resetApproval } from '../src/approval.ts';
import { createApprovalFixture } from './lib/approvalFixture.ts';

const DANGER = 'send,delete,支付';

// 自包含认识论端口（opts 注入优先于模块注册位）：恒 high×proceed×有预测 ——
// 让「绑定不符 ⇒ 不让位」对照分支确定可达 rehearse（不依赖内核阈/生产装配）。
const EP: CanaryEpistemicPorts = {
  costPriorOfCall: () => 'high',
  adviseAction: () => ({ entropy: 0, confidence: 0.9, advise: 'proceed', reasons: [] }),
  predictEffects: () => ['激活元素 Expand Advanced Options'],
};

/** 标准高危点击（幂等切换标签 + 显式预期后果 + 高自报置信） */
const CLICK = {
  x: 0.5, y: 0.5,
  target_description: 'Expand Advanced Options',
  expected_change: 'advanced settings panel expands',
  confidence: 0.95,
};

// W6R fail-closed：带外码采集 + 携码授予（无码 grant 已废除）
const { armOob, grantOob } = createApprovalFixture({ resetOnArm: true });

beforeEach(() => { resetApproval(); armOob(); });

test('D-G36①: click_mouse 绑定令牌目标相符 ⇒ 让位 approval-present（裸 validate 无 hint 恒拒的病灶修复）', () => {
  const pa = approval.request('expand advanced options', {
    target: { tool: 'click_mouse', x: 0.5, y: 0.5, target_description: 'Expand Advanced Options' },
  });
  assert.ok(grantOob(pa.token), '授予成功');
  const t = classifyCanaryTrigger(
    'click_mouse', { ...CLICK, approval_token: pa.token },
    { dangerPatterns: DANGER, epistemics: EP },
  );
  assert.equal(t.kind, 'skip');
  assert.equal((t as any).why, 'approval-present', '绑定相符 ⇒ 人已裁决，金丝雀不重复打扰（不再多跑试演）');
});

test('D-G36②: click_mouse 绑定令牌目标不符 ⇒ 不让位（hint 真比对，非盲传）—— 照常试演', () => {
  const pa = approval.request('expand advanced options', {
    target: { tool: 'click_mouse', x: 0.5, y: 0.5, target_description: 'Expand Advanced Options' },
  });
  grantOob(pa.token);
  // 同坐标但不同目标描述（仍幂等）⇒ 绑定摘要不符 ⇒ validate false ⇒ 不让位
  const t = classifyCanaryTrigger(
    'click_mouse', { ...CLICK, target_description: 'Expand Different Panel', approval_token: pa.token },
    { dangerPatterns: DANGER, epistemics: EP },
  );
  assert.equal(t.kind, 'rehearse', '绑定不覆盖此目标 ⇒ 金丝雀照常试演（与 actionGate 派发闸同判）');
});

test('D-G36③: click_mouse 未绑定令牌 ⇒ 让位 approval-present（hint 无关，零回归兼容律）', () => {
  const pa = approval.request('pre-test'); // 无 opts.target ⇒ 不绑定
  grantOob(pa.token);
  const t = classifyCanaryTrigger(
    'click_mouse', { ...CLICK, approval_token: pa.token },
    { dangerPatterns: DANGER, epistemics: EP },
  );
  assert.equal((t as any).why, 'approval-present', '未绑定令牌行为逐位不变');
});

test('D-G36④: type_text 绑定令牌相符 ⇒ 让位（hint 透传覆盖第二动作工具）', () => {
  const pa = approval.request('type into field', { target: { tool: 'type_text' } });
  grantOob(pa.token);
  const t = classifyCanaryTrigger(
    'type_text', { text: 'hello', expected_change: 'field filled', confidence: 0.95, approval_token: pa.token },
    { dangerPatterns: DANGER, epistemics: EP },
  );
  assert.equal((t as any).why, 'approval-present');
});

test('D-G36⑤: 源级金丝雀 —— validate 携 hint（非裸调），hint 按 targetHintOf 同款字段铸造', () => {
  const src = readFileSync(new URL('../src/guards/canaryLogic.ts', import.meta.url), 'utf8');
  assert.ok(src.includes('approval.validate(token, hint)'), '让位探针 validate 携 targetHint（D-G36 接线金丝雀）');
  assert.ok(/hint\.target_description\s*=/.test(src), 'hint 铸目标描述通道（target_description ?? expected_text）');
});
