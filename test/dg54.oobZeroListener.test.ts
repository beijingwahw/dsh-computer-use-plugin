// test/dg54.oobZeroListener.test.ts
// D-G54（ἈΓΩΝ·D-ΑΓ-14，R1-6 §7.1）：带外确认码「零监听者」投递诚实化 —— 消审批死锁话术。
//   根因：doctorChannel.armOutOfBandConfirmChannel 的 sink 调 ctx.emit 后**无条件 return true**。
//   cordis emit 返回 void（events.ts:194），零监听者时 dispatch 解析出空数组、码投进空总线
//   无人收，但 emit 不抛 ⇒ sink 谎报投递成功 ⇒ deliverConfirmCode 返回 sha256 ⇒
//   approval.request 误设 pa.confirmCodeHash（degraded 不标记）⇒ request_approval 回执
//   codeRequired=true，谎称「6 位码已显示在你的 approval console」——可人类根本没收到码 ⇒
//   用户无码可读、grant 永远等不到码 ⇒ 审批死锁；且 fail-closed 保护被静默绕过（degraded 未标）。
//   修法：sink 改用 cordis **公开 API** ctx.events.dispatch('emit',[event,payload]) 解析
//   （上下文过滤+绑定后的）监听者数组但**不发射**；零监听者 ⇒ return false（fail-closed，
//   degraded，诚实走既有 ABSENT 话术分支）；≥1 ⇒ 逐个发射恰一次（与 emit 同律）return true。
//   安全 invariant 不动：明文码只经总线，console 回执一律脱敏（doctorRules sec.confirm-code-oob-leak）。
//   离线实证：**真 cordis Context**（new Context()，README 快速-start 同款）零/一监听者端到端，
//   非 fake sink —— 证真实总线语义。真机宿主 UI 弹窗在环待长跑（故记部分闭环）。
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import * as cordis from '@deepseek-ai/cordis';
import { armOutOfBandConfirmChannel, APPROVAL_CONFIRM_CODE_EVENT } from '../src/doctorChannel.ts';
import { approval, resetApproval } from '../src/approval.ts';
import { deliverConfirmCode, confirmChannelArmed } from '../src/approval.security.ts';

// cordis 的 index.d.ts 经 `export * from './context.ts'` 重导出后，声明合并的
// interface+class Context 在 bundler 解析下只剩类型侧 —— 命名值导入 new Context()
// 触发 TS2693。命名空间导入取真实运行时构造器（README quick-start 同款），cast 仅
// 绕过纯静态解析 quirk：运行时 new 的是真 cordis 根容器（事件总线内建），非 fake sink。
const Context = (cordis as unknown as { Context: new () => any }).Context;

// ctx 用 any：'approval/confirm-code' 是插件自定义事件，不在 cordis Events 接口里（避免 typecheck 噪声）
let ctx: any;
const REQ = { ttlMs: 60_000 };

beforeEach(() => {
  resetApproval(); // 清簿记 + 卸载通道（setConfirmCodeChannel(null)）—— fail-closed 基线
  ctx = new Context(); // 真 cordis 根容器（事件总线内建，无需 plugin）
});

afterEach(async () => {
  resetApproval();
  try { await ctx?.fiber?.dispose(); } catch { /* 处置失败不炸测试收口 */ }
  ctx = undefined;
});

// ═══ ① 零监听者 fail-closed（D-G54 核心：修复前误设 hash ⇒ RED）═══

test('D-G54①: 真总线零监听者 —— 码投进空总线无人收 ⇒ degraded（不得谎报已投递）', () => {
  armOutOfBandConfirmChannel(ctx); // ctx 上无 'approval/confirm-code' 监听者
  assert.equal(confirmChannelArmed(), true, 'sink 已武装（通道在场）—— 但总线零监听者');
  const pa = approval.request('点击发送提交邮件给 Alice', REQ);
  assert.equal(pa.confirmCodeHash, undefined,
    '零监听者 ⇒ 投递失败 ⇒ 不得记 confirmCodeHash（修复前：emit 无条件 true ⇒ 误设 sha256）');
  assert.equal(pa.degraded, true, '零监听者 ⇒ degraded（fail-closed：grant 将被拒，无带外人证即无同意）');
  // 直接投递面同律（隔离 sink 裁决）
  assert.equal(deliverConfirmCode(pa), undefined, 'deliverConfirmCode 零监听者 ⇒ undefined');
});

// ═══ ② 一监听者正常投递 + 恰一次 + 明文码只经总线（零回归：正常案仍工作）═══

test('D-G54②: 真总线一监听者 —— 投递成功记 hash、监听者恰收一次明文 6 位码', () => {
  const received: any[] = [];
  ctx.on(APPROVAL_CONFIRM_CODE_EVENT, (payload: any) => { received.push(payload); });
  armOutOfBandConfirmChannel(ctx);
  const pa = approval.request('删除该文件（不可恢复）', REQ);
  assert.ok(pa.confirmCodeHash !== undefined, '有监听者 ⇒ 投递成功 ⇒ 记 sha256');
  assert.notEqual(pa.degraded, true, '有监听者 ⇒ 不 degraded');
  assert.equal(received.length, 1, '监听者恰收一次（dispatch 解析后发射恰一次，不重复）');
  assert.match(received[0].confirmCode, /^\d{6}$/, '明文 6 位确认码经总线投给人类');
  assert.equal(received[0].token, pa.token, '载荷 token 对号');
  assert.equal(received[0].description, '删除该文件（不可恢复）');
});

// ═══ ③ status 透明化：零监听者 ⇒ confirmCodeRequired=false/degraded=true（回执诚实分支的事实源）═══

test('D-G54③: status 透明化 —— 零监听者 confirmCodeRequired=false/degraded=true；一监听者反之', () => {
  // 零监听者
  armOutOfBandConfirmChannel(ctx);
  const pa0 = approval.request('支付订单', REQ);
  const st0 = approval.status(pa0.token);
  assert.equal(st0.confirmCodeRequired, false, '零监听者 ⇒ 回执 codeRequired=false ⇒ 走既有 ABSENT 诚实话术（非「码在 console」）');
  assert.equal(st0.degraded, true);
  // 一监听者
  resetApproval();
  ctx.on(APPROVAL_CONFIRM_CODE_EVENT, () => {});
  armOutOfBandConfirmChannel(ctx);
  const pa1 = approval.request('提交表单', REQ);
  const st1 = approval.status(pa1.token);
  assert.equal(st1.confirmCodeRequired, true, '一监听者 ⇒ codeRequired=true（码确已投给人类，话术准确）');
  assert.notEqual(st1.degraded, true);
});

// ═══ ④ 监听者 dispose 后动态归零（投递裁决随真实监听者集变化，非武装时一次性快照）═══

test('D-G54④: 监听者卸载后动态归零 —— 再铸造即 fail-closed（不持陈旧「已投递」假设）', () => {
  const off = ctx.on(APPROVAL_CONFIRM_CODE_EVENT, () => {});
  armOutOfBandConfirmChannel(ctx);
  const pa1 = approval.request('动作甲', REQ);
  assert.ok(pa1.confirmCodeHash !== undefined, '监听者在场 ⇒ 投递成功');
  off(); // 卸载监听者（cordis disposer）
  const pa2 = approval.request('动作乙', REQ);
  assert.equal(pa2.confirmCodeHash, undefined, '监听者卸载 ⇒ 零监听者 ⇒ fail-closed（动态随真实总线）');
  assert.equal(pa2.degraded, true);
});

// ═══ ⑤ ctx/总线缺席既有 fail-closed 保持（零回归：W6R 通道缺席语义不动）═══

test('D-G54⑤: ctx 缺席 / 无事件总线 —— 既有 fail-closed 逐字保持', () => {
  armOutOfBandConfirmChannel(undefined); // ctx 缺席
  const pa0 = approval.request('无 ctx', REQ);
  assert.equal(pa0.confirmCodeHash, undefined);
  assert.equal(pa0.degraded, true);
  // ctx 在场但无 events 总线（畸形宿主）
  resetApproval();
  armOutOfBandConfirmChannel({} as any);
  const pa1 = approval.request('无总线', REQ);
  assert.equal(pa1.confirmCodeHash, undefined, '无 events.dispatch ⇒ 通道缺席语义（fail-closed）');
  assert.equal(pa1.degraded, true);
});

// ═══ ⑥ 安全 invariant：console 回执脱敏 —— 明文码绝不进任何 console 语句 ═══

test('D-G54⑥: console 脱敏不变 —— 投递回执（成功/零监听者）均不含明文 6 位码', () => {
  const logs: string[] = [];
  const origLog = console.log, origWarn = console.warn;
  console.log = (...a: any[]) => { logs.push(a.map(String).join(' ')); };
  console.warn = (...a: any[]) => { logs.push(a.map(String).join(' ')); };
  try {
    // 成功投递（一监听者）：取明文码
    let plain = '';
    ctx.on(APPROVAL_CONFIRM_CODE_EVENT, (p: any) => { plain = p.confirmCode; });
    armOutOfBandConfirmChannel(ctx);
    approval.request('发送消息', REQ);
    assert.match(plain, /^\d{6}$/, '监听者收到明文码（前提）');
    // 零监听者投递（另一 ctx）
    const ctx2: any = new Context();
    armOutOfBandConfirmChannel(ctx2);
    approval.request('删除记录', REQ);
    try { ctx2.fiber?.dispose(); } catch { /* ignore */ }
    // 铁证：任何 console 语句都不含明文码（脱敏纪律 —— 宿主可能回传 console 进模型上下文）
    for (const line of logs) {
      assert.ok(!line.includes(plain), `console 回执不得含明文码：${line}`);
    }
    assert.ok(logs.length > 0, '确有脱敏回执产出（成功「已投递(6位)」/ 零监听者「投递失败」）');
  } finally {
    console.log = origLog; console.warn = origWarn;
  }
});