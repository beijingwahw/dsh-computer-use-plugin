// test/epochDelta.test.ts
// 融合注记：两条线的 Δ 纪元执法册同名同文件 —— 并集保留（测试名不互撞：
// 本地「断桥抢修」册用 Δ-1a/Δ-2a… 编号，远程「全库跃迁」册用 Δ-1:… 编号）。
//
// [本地线] Δ 纪元（战役 0 · 断桥抢修）执法册 —— 《全模块学术深研与彻底升级总方案》§4.0。
// 三座断桥的回归执法（全部对应源码级实锤，修复前均为静默失效）：
//   Δ-1 判决回执入队：doctorChannel busy 队列（旧表达式自比较恒假 + 结果被丢弃）
//   Δ-2 重放闸门立法：replayGate 四律（边界/描述/危险/凭据）+ 红队 + 入链 + 验收式消费
//   Δ-3 沙箱宿主执行器：wired ⇒ confirmed + 可靠度回写；未接线 ⇒ not-wired 零回归
//   Δ-4 channelEma 入自主神经册（Ψ-3 漏网之鱼归队）
//   Δ-5 planner 路由异常不穿透（响亮空计划，不再炸穿 orchestrator）
//
// [远程线] 纪元 Δ（全库跃迁）：感知/验证/记忆簇七项修复的执法册。
//   Δ-1 BM25 语料统计单遍化（O(N²) → O(N)）
//   Δ-2 failureMemory 相关性闸门回归证据域（RRF 分恒过闸缺陷根除）
//   Δ-3 潜意识 scenePhash = victim 自己的 pHash（错帧根除）
//   Δ-4 遗像摘要走 textReader 双路径（不再直连 devDeps，生产存活）
//   Δ-5 readTextAny legacy 探针前置于截屏（免付整帧往返）
//   Δ-6 journal.reset 归零 taskDescription + 目录一次保证
//   Δ-7 reportEffect 指纹退化三态 null 降级（边界假信号根除）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SharpLike } from '../src/_legacyDeps.ts';

// ─── Δ-1 判决回执通道：busy 队列真正入队 ───

test('Δ-1a: coalesceEnqueue —— 同链合并保留最新 + 溢出丢最旧（纯函数）', async () => {
  const { coalesceEnqueue } = await import('../src/doctorChannel.ts');
  const mk = (chainId: string, chainTip: string) => ({ chainId, chainTip }) as any;
  const q = coalesceEnqueue([mk('c1', 'old'), mk('c2', 'y')], mk('c1', 'new'), 4);
  assert.equal(q.length, 2, '同链 c1 合并（旧回执被最新取代，不累积）');
  assert.equal(q[0].chainId, 'c2', '异链保序');
  assert.equal(q.find((e: any) => e.chainId === 'c1')!.chainTip, 'new', '保留的是最新回执');
  const q2 = coalesceEnqueue([mk('c1', 'a'), mk('c2', 'b'), mk('c1', 'a2')], mk('c3', 'w'), 2);
  assert.equal(q2.length, 2, '溢出丢最旧');
  assert.deepEqual(q2.map((e: any) => e.chainId), ['c1', 'c3'], '幸存者 = 最新两份');
});

test('Δ-1b: 断桥已拆 —— 接线使用 coalesceEnqueue，自比较恒假的旧表达式退役', async () => {
  const src = readFileSync(new URL('../src/doctorChannel.ts', import.meta.url), 'utf8');
  assert.ok(src.includes('coalesceEnqueue(pendingReceipts'), 'busy 分支经纯函数入队');
  assert.ok(!src.includes('p.chainId !== p.chainId'), '旧断桥（变量遮蔽自比较）已拆除');
  // T-3 同链去重执法点仍在（epochT 的源级断言不回归）
  assert.ok(src.includes('chainId !==') && src.includes('.concat('), '同链去重语义保留');
});

// ─── Δ-2 重放闸门：四律 + 红队 + 入链 + 验收式消费 ───

const GATE_CFG = () => ({
  enableApprovalGate: true,
  dangerPatterns: '', // 空 CSV ⇒ riskGate 出册默认词表
  riskPatterns: '',
});

test('Δ-2a: 边界律 —— 越界/NaN 坐标拒收（比 boundsGuard 严一档）', async () => {
  const { assessReplayStep } = await import('../src/replayGate.ts');
  const cfg = GATE_CFG();
  const oob = assessReplayStep({ tool: 'click_mouse', args: { x: 1.5, y: 0.5, target_description: 'ok' } }, cfg);
  assert.equal(oob.kind, 'bounds');
  const nan = assessReplayStep({ tool: 'click_mouse', args: { x: NaN, y: 0.5, target_description: 'ok' } }, cfg);
  assert.equal(nan.kind, 'bounds', 'NaN 是有限数检查的对象，不静默放行');
  const drag = assessReplayStep({ tool: 'drag_mouse', args: { startX: 0, startY: '0.5' as any, endX: 0.9, endY: 0.9 } }, cfg);
  assert.equal(drag.kind, 'bounds', '字符串数字坐标拒收');
  const fine = assessReplayStep({ tool: 'click_mouse', args: { x: 0.5, y: 0.5, target_description: '普通链接' } }, cfg);
  assert.equal(fine.ok, true);
});

test('Δ-2b: 描述律与危险律 —— 无描述点击拒收；danger 描述需令牌（同律 clickMouse）', async () => {
  const { assessReplayStep } = await import('../src/replayGate.ts');
  const cfg = GATE_CFG();
  const bare = assessReplayStep({ tool: 'click_mouse', args: { x: 0.5, y: 0.5 } }, cfg);
  assert.equal(bare.kind, 'undescribed-click', '省略描述 = 审批闸无法审判 = 拒（封死自报省略绕过）');
  const danger = assessReplayStep({ tool: 'click_mouse', args: { x: 0.5, y: 0.5, target_description: '发送邮件按钮' } }, cfg);
  assert.equal(danger.ok, true);
  assert.equal(danger.danger, true, '「发送」命中不可逆词');
  const off = assessReplayStep({ tool: 'click_mouse', args: { x: 0.5, y: 0.5 } }, { ...cfg, enableApprovalGate: false });
  assert.equal(off.ok, true, '闸门关闭 ⇒ 逐位旧行为（零回归律）');
});

test('Δ-2c: 凭据律 —— 文本命中风险词拒绝；宏内两段式（敏感点击后输入拒绝）', async () => {
  const { assessReplayStep, prescanReplay } = await import('../src/replayGate.ts');
  const cfg = GATE_CFG();
  const cred = assessReplayStep({ tool: 'type_text', args: { text: 'password: hunter2' } }, cfg);
  assert.equal(cred.kind, 'credential');
  const two = prescanReplay([
    { tool: 'click_mouse', args: { x: 0.5, y: 0.5, target_description: '密码输入框' } },
    { tool: 'type_text', args: { text: 'abc123' } },
  ], cfg);
  assert.ok(two.blocked && two.blocked.index === 1 && two.blocked.assessment.kind === 'credential',
    '敏感点击后的 type_text 按凭据代输拒绝（riskGate 两段式的宏内形态）');
  const clean = prescanReplay([
    { tool: 'click_mouse', args: { x: 0.5, y: 0.5, target_description: '搜索按钮' } },
    { tool: 'type_text', args: { text: 'hello' } },
  ], cfg);
  assert.equal(clean.blocked, null);
  assert.equal(clean.dangerous, false);
});

test('Δ-2c-bis: 凭据律 drag 同律 —— 敏感拖拽终点后输入拒绝（ΠΑΝ-13 sensitiveEnd 的宏内形态，#68）', async () => {
  const { prescanReplay } = await import('../src/replayGate.ts');
  const cfg = GATE_CFG();
  const dragArgs = { startX: 0.1, startY: 0.1, endX: 0.5, endY: 0.5 };
  // 手工 dragMouse 终点焦点登记 sensitiveEnd（描述命中凭据词）⇒ 后续 type_text 被
  // judgeTypeFace 焦点臂拦截。重放执行器直派 system.dragMouse 不登记 focusTracker，
  // 故序列层 prescan 必须覆盖 drag —— 否则 drag(密码框)→type(良性文本) 双闸皆盲。
  // 文本用 'hello'（Δ-2c 已证非凭据词）⇒ 拦截只能来自敏感焦点追踪，而非文本风险词。
  const two = prescanReplay([
    { tool: 'drag_mouse', args: { ...dragArgs, target_description: '密码输入框' } },
    { tool: 'type_text', args: { text: 'hello' } },
  ], cfg);
  assert.ok(two.blocked && two.blocked.index === 1 && two.blocked.assessment.kind === 'credential',
    '敏感拖拽终点后的 type_text 按凭据代输拒绝（与敏感点击同律 —— ΠΑΝ-13 sensitiveEnd）');
  const clean = prescanReplay([
    { tool: 'drag_mouse', args: { ...dragArgs, target_description: '普通图标' } },
    { tool: 'type_text', args: { text: 'hello' } },
  ], cfg);
  assert.equal(clean.blocked, null, '良性拖拽终点后输入照常放行（零回归）');
  assert.equal(clean.dangerous, false);
  const bare = prescanReplay([
    { tool: 'drag_mouse', args: { ...dragArgs } },
    { tool: 'type_text', args: { text: 'hello' } },
  ], cfg);
  assert.equal(bare.blocked, null, '无描述拖拽不置敏感焦点（drag 描述可选 —— 同 judgeDragFace）');
});

test('Δ-2c-ter: 凭据律键盘孪生 —— 敏感焦点上 ctrl+v 粘贴拒绝（ΠΑΝ-12② 的宏内形态，#69）', async () => {
  const { prescanReplay } = await import('../src/replayGate.ts');
  const cfg = GATE_CFG();
  // 手工 judgeHotkeyFace ②：ctrl/cmd/meta+v × 敏感焦点 ⇒ sensitive-input（凭据代输键盘孪生）。
  // 重放执行器直派 system.* 不登记 focusTracker，故 prescan 敏感焦点追踪须覆盖粘贴和弦
  // （type_text 兄弟支）—— 否则 click/drag(密码框)→ctrl+v 把剪贴板粘进凭据框双闸皆盲。
  const clickSensitive = { tool: 'click_mouse', args: { x: 0.5, y: 0.5, target_description: '密码输入框' } };
  const paste = prescanReplay([clickSensitive, { tool: 'press_hotkey', args: { keys: ['ctrl', 'v'] } }], cfg);
  assert.ok(paste.blocked && paste.blocked.index === 1 && paste.blocked.assessment.kind === 'credential',
    '敏感点击后的 ctrl+v 粘贴按凭据代输拒绝（judgeHotkeyFace ② 键盘孪生同律）');
  const dragPaste = prescanReplay([
    { tool: 'drag_mouse', args: { startX: 0.1, startY: 0.1, endX: 0.5, endY: 0.5, target_description: '密码输入框' } },
    { tool: 'press_hotkey', args: { keys: ['cmd', 'v'] } },
  ], cfg);
  assert.ok(dragPaste.blocked && dragPaste.blocked.index === 1 && dragPaste.blocked.assessment.kind === 'credential',
    '敏感拖拽终点后的 cmd+v 粘贴同律拒绝（#68 drag 焦点追踪 + 本注粘贴支）');
  const benign = prescanReplay([
    { tool: 'click_mouse', args: { x: 0.5, y: 0.5, target_description: '搜索按钮' } },
    { tool: 'press_hotkey', args: { keys: ['ctrl', 'v'] } },
  ], cfg);
  assert.equal(benign.blocked, null, '良性焦点上的粘贴照常放行（粘贴本身不是凭据语义，零回归）');
  const copy = prescanReplay([clickSensitive, { tool: 'press_hotkey', args: { keys: ['ctrl', 'c'] } }], cfg);
  assert.equal(copy.blocked, null, '敏感焦点上的 ctrl+c 复制非凭据代输（只拦粘贴面，零回归）');
});

test('Δ-2d: 红队 —— danger 步无令牌 ⇒ 拦截 + GUARD_BLOCKED 防篡改存证', async () => {
  const { gatedReplayOne } = await import('../src/replayGate.ts');
  const { journal } = await import('../src/journal.ts');
  journal.reset();
  let executed = 0;
  const g = await gatedReplayOne(
    { tool: 'click_mouse', args: { x: 0.5, y: 0.5, target_description: '删除全部文件按钮' } },
    GATE_CFG(),
    { exec: async () => { executed++; return 'clicked'; } },
  );
  assert.equal(executed, 0, '物理执行从未发生');
  assert.equal(g.executed, false);
  assert.ok(g.line.includes('danger-token'), `拦截话术含令牌指引: ${g.line}`);
  const markers = journal.list(false).filter(e => e.tool === 'GUARD_BLOCKED');
  assert.equal(markers.length, 1, '拦截以 GUARD_BLOCKED 标记入链（守卫裁决不可抵赖）');
  assert.ok(journal.verify().ok, '标记入链后链完整');
  journal.reset();
});

test('Δ-2e: 有令牌 —— granted 令牌放行 danger 步、入链溯源、验收式消费', async () => {
  const { gatedReplayOne, settleReplayApproval } = await import('../src/replayGate.ts');
  const { approval, resetApproval, setConfirmCodeChannel } = await import('../src/approval.ts');
  const { journal } = await import('../src/journal.ts');
  journal.reset();
  // 融合（W6R fail-closed 随行）：武装带外通道 + 携码授予（无码 grant 已废除）
  const oobSink: { token: string; confirmCode: string }[] = [];
  setConfirmCodeChannel(d => { oobSink.push({ token: d.token, confirmCode: d.confirmCode }); });
  const pa = approval.request('replay an irreversible macro (unit test)');
  const hit = oobSink.find(d => d.token === pa.token);
  assert.equal(approval.grantDetailed(pa.token, true, hit ? { confirmCode: hit.confirmCode } : {}).ok, true);
  const step = { tool: 'click_mouse', args: { x: 0.5, y: 0.5, target_description: '发送按钮' } };
  const g = await gatedReplayOne(step, GATE_CFG(), {
    approvalToken: pa.token, origin: 'macro',
    exec: async () => 'clicked',
  });
  assert.equal(g.executed, true);
  assert.equal(g.ok, true);
  assert.ok(g.journalRef, '动作条目入链（入链律）');
  const last = journal.list().at(-1)!;
  assert.equal(last.thought, 'replay:macro', 'thought 字段携带重放溯源');
  assert.equal(last.status, 'SUCCESS');
  // 验收式消费：世界变化兑现同意（用后即焚）
  assert.equal(settleReplayApproval(pa.token, { dangerDispatched: true, worldVerified: true }), 'consumed');
  assert.equal(approval.validate(pa.token), false, '令牌已焚');
  journal.reset();
  resetApproval();
});

test('Δ-2f: 死步不烧同意 —— attempt-registered 续期重试；未派发则令牌原封', async () => {
  const { settleReplayApproval } = await import('../src/replayGate.ts');
  const { approval, resetApproval, setConfirmCodeChannel } = await import('../src/approval.ts');
  // 融合（W6R 随行）：携码授予（同 Δ-2e 手法）
  const oobSink: { token: string; confirmCode: string }[] = [];
  setConfirmCodeChannel(d => { oobSink.push({ token: d.token, confirmCode: d.confirmCode }); });
  const grantWithCode = (token: string): boolean => {
    const hit = oobSink.find(d => d.token === token);
    return approval.grantDetailed(token, true, hit ? { confirmCode: hit.confirmCode } : {}).ok;
  };
  const dead = approval.request('dead-step macro');
  grantWithCode(dead.token);
  assert.equal(settleReplayApproval(dead.token, { dangerDispatched: true, worldVerified: false }), 'attempt-registered');
  assert.equal(approval.validate(dead.token), true, '死步 = 世界未变 ⇒ 同意未被兑现，令牌续期在');
  const untouched = approval.request('never dispatched');
  grantWithCode(untouched.token);
  assert.equal(settleReplayApproval(untouched.token, { dangerDispatched: false, worldVerified: false }), 'untouched');
  assert.equal(approval.validate(untouched.token), true);
  resetApproval();
});

test('Δ-2g: 拖拽危险律 —— danger 描述拖拽需令牌（同律手工 dragMouse / judgeDragFace）；描述可选', async () => {
  const { assessReplayStep, prescanReplay, gatedReplayOne } = await import('../src/replayGate.ts');
  const { journal } = await import('../src/journal.ts');
  const cfg = GATE_CFG();
  const dragArgs = { startX: 0.2, startY: 0.2, endX: 0.8, endY: 0.8 };
  // 危险律③：target_description 命中 danger 词 ⇒ danger=true（需令牌）—— 与 click_mouse 同律
  const danger = assessReplayStep({ tool: 'drag_mouse', args: { ...dragArgs, target_description: '拖进回收站删除全部文件' } }, cfg);
  assert.equal(danger.ok, true);
  assert.equal(danger.danger, true, '「删除」命中不可逆词 —— 拖拽与点击同律（judgeDragFace 危险面，非只边界律）');
  // 描述可选律：无描述拖拽照常放行（judgeDragFace 折叠 undescribed —— 不设 click 式硬前置）
  const bare = assessReplayStep({ tool: 'drag_mouse', args: { ...dragArgs } }, cfg);
  assert.equal(bare.ok, true, '无描述拖拽放行（描述可选，非 click 式 undescribed 硬前置）');
  assert.equal(bare.danger, false);
  assert.notEqual(bare.kind, 'undescribed-click', '拖拽不设 undescribed 硬前置（同律手工 judgeDragFace）');
  // 非危险描述 ⇒ 放行
  const benign = assessReplayStep({ tool: 'drag_mouse', args: { ...dragArgs, target_description: '普通图标' } }, cfg);
  assert.equal(benign.ok, true);
  assert.equal(benign.danger, false);
  // 闸门关闭 ⇒ 逐位旧行为（零回归律）
  const off = assessReplayStep({ tool: 'drag_mouse', args: { ...dragArgs, target_description: '删除全部文件' } }, { ...cfg, enableApprovalGate: false });
  assert.equal(off.danger, false, '闸门关闭 ⇒ danger=false（零回归）');
  // 边界律①仍前置：非法坐标先于危险律拒收
  const oob = assessReplayStep({ tool: 'drag_mouse', args: { ...dragArgs, startY: '0.5' as any, target_description: '删除全部文件' } }, cfg);
  assert.equal(oob.kind, 'bounds', '边界律前置（坐标非法先拒）');
  // 宏级预检：danger 拖拽 ⇒ dangerous=true（宏需令牌）
  const pre = prescanReplay([{ tool: 'drag_mouse', args: { ...dragArgs, target_description: '拖进回收站删除' } }], cfg);
  assert.equal(pre.dangerous, true, '宏内 danger 拖拽 ⇒ 宏需已授予令牌');
  assert.equal(pre.blocked, null, 'danger 拖拽本身 ok（令牌闸在 gatedReplayOne 消费）');
  // 红队：danger 拖拽无令牌 ⇒ 拦截 + 物理零执行 + GUARD_BLOCKED 入链（同律 Δ-2d click）
  journal.reset();
  let executed = 0;
  const g = await gatedReplayOne(
    { tool: 'drag_mouse', args: { ...dragArgs, target_description: '拖进回收站删除全部文件' } },
    cfg,
    { exec: async () => { executed++; return 'dragged'; } },
  );
  assert.equal(executed, 0, '危险拖拽无令牌 ⇒ 物理执行从未发生（重放与手工同律）');
  assert.equal(g.executed, false);
  assert.ok(g.line.includes('danger-token'), `拦截话术含令牌指引: ${g.line}`);
  const markers = journal.list(false).filter(e => e.tool === 'GUARD_BLOCKED');
  assert.equal(markers.length, 1, '拦截以 GUARD_BLOCKED 标记入链（守卫裁决不可抵赖）');
  assert.ok(journal.verify().ok, '标记入链后链完整');
  journal.reset();
});

// ─── Δ-3 沙箱宿主执行器：真值回路导通 ───

test('Δ-3a: 未接线引擎保持 not-wired 诚实失败（零回归律）', async () => {
  const { SandboxEngineImpl } = await import('../src/sandbox/engine.ts');
  const FP = '10'.repeat(32); // 64 位二进制指纹（noteHostObservation 的合法域）
  const engine = new SandboxEngineImpl(null);
  engine.configure({});
  const entry = {
    id: 'm-unwired', trigger: 't', chainId: 'c-unwired',
    steps: [{ kind: 'click_mouse', args: { x: 0.5, y: 0.5 } }] as any,
    entrySceneFingerprint: FP, rehearsalPassCount: 1,
    hostReplayCount: 0, hostSuccessCount: 0,
    lastRehearsedAt: Date.now(), lastHostReplayedAt: 0, origin: 'rehearsal' as const,
  };
  (engine as any).memory.entries.set(entry.id, entry);
  engine.noteHostObservation(FP);
  const token = engine.requestReplayToken(entry.id);
  const o = await engine.replayOnHost(entry.id, { confirmToken: token });
  assert.equal(o.verdict, 'failed');
  assert.ok(o.divergences[0].hostDid.includes('no host executor wired'), '未接线诚实记载');
  assert.equal(entry.hostReplayCount, 0, '未执行不回写计数');
  engine.reset();
});

test('Δ-3b: 接线后 confirmed —— 可靠度回写（真值回路导通）+ journalRefs 回填', async () => {
  const { SandboxEngineImpl } = await import('../src/sandbox/engine.ts');
  const FP = '01'.repeat(32); // 64 位二进制指纹
  const engine = new SandboxEngineImpl(null);
  engine.configure({});
  const entry = {
    id: 'm-wired', trigger: 't', chainId: 'c-wired',
    steps: [
      { kind: 'click_mouse', args: { x: 0.5, y: 0.5 } },
      { kind: 'noop', args: {} },
    ] as any,
    entrySceneFingerprint: FP, rehearsalPassCount: 1,
    hostReplayCount: 0, hostSuccessCount: 0,
    lastRehearsedAt: Date.now(), lastHostReplayedAt: 0, origin: 'rehearsal' as const,
  };
  (engine as any).memory.entries.set(entry.id, entry);
  engine.noteHostObservation(FP);
  const seenCtx: string[] = [];
  engine.setHostExecutor(async (steps, ectx) => {
    seenCtx.push(ectx.origin);
    return steps.map(s => ({
      ok: true, detail: 'executed',
      journalRef: `jr-${s.kind}`, effectVerified: s.kind === 'noop' ? null : true,
    }));
  });
  const token = engine.requestReplayToken(entry.id);
  const o = await engine.replayOnHost(entry.id, { confirmToken: token });
  assert.equal(o.verdict, 'confirmed', `分歧应为零: ${JSON.stringify(o.divergences)}`);
  assert.equal(entry.hostReplayCount, 1, '宿主重放计数 +1（唯一可信可靠度源）');
  assert.equal(entry.hostSuccessCount, 1);
  assert.ok(Math.abs(o.reliabilityAfter - 2 / 3) < 1e-9, 'Laplace (0+1+1)/(0+1+2) = 2/3');
  assert.equal(o.journalRefs.length, 2, 'journalRefs 回填');
  assert.ok(seenCtx[0].startsWith('muscle:'), '执行器收到溯源 ctx');
  engine.reset();
});

test('Δ-3c: 步数不一致防御 —— 执行器回执数 ≠ 冻结步数 ⇒ 诚实 failed 不猜对齐', async () => {
  const { SandboxEngineImpl } = await import('../src/sandbox/engine.ts');
  const FP = '11'.repeat(32); // 64 位二进制指纹
  const engine = new SandboxEngineImpl(null);
  engine.configure({});
  const entry = {
    id: 'm-mismatch', trigger: 't', chainId: 'c-mm',
    steps: [{ kind: 'noop', args: {} }, { kind: 'noop', args: {} }] as any,
    entrySceneFingerprint: FP, rehearsalPassCount: 1,
    hostReplayCount: 0, hostSuccessCount: 0,
    lastRehearsedAt: Date.now(), lastHostReplayedAt: 0, origin: 'rehearsal' as const,
  };
  (engine as any).memory.entries.set(entry.id, entry);
  engine.noteHostObservation(FP);
  engine.setHostExecutor(async () => [{ ok: true, detail: 'one', journalRef: null, effectVerified: null }]);
  const token = engine.requestReplayToken(entry.id);
  const o = await engine.replayOnHost(entry.id, { confirmToken: token });
  assert.equal(o.verdict, 'failed');
  assert.ok(o.divergences[0].hostDid.includes('count mismatch'));
  engine.reset();
});

test('Δ-3d: verified dangerous effect with failed redemption halts the function executor and settles the ledger', async t => {
  const { apply } = await import('../src/sandbox/index.ts');
  const { defaultReplayGateConfig } = await import('../src/replayGate.ts');
  const { sharedMuscleMemoryStore } = await import('../src/sandbox/memory.ts');
  const { sandboxLog } = await import('../src/sandbox/log.ts');
  const { DOCTOR_VERDICT_EVENT, makeScore } = await import('../src/doctorEvents.ts');
  const { approval, resetApproval, setConfirmCodeChannel, setEscrowSettlementHook } = await import('../src/approval.ts');
  const { system } = await import('../src/system.ts');
  const backend = await import('../src/physicalBackend.ts');
  const { journal } = await import('../src/journal.ts');
  const tools: Array<{ name: string; execute: (args: any) => Promise<string> }> = [];
  const handlers = new Map<string, Array<(...args: any[]) => void>>();
  const services = new Map<string, any>();
  const effects: Array<() => void> = [];
  const ctx = {
    tools: { register: (tool: any) => { tools.push(tool); } },
    on: (event: string, handler: (...args: any[]) => void) => {
      const list = handlers.get(event) ?? [];
      list.push(handler);
      handlers.set(event, list);
    },
    emit: (event: string, ...args: any[]) => {
      for (const handler of handlers.get(event) ?? []) handler(...args);
    },
    get: (name: string) => services.get(name),
    set: (name: string, value: unknown) => { services.set(name, value); },
    effect: (register: () => () => void) => { effects.push(register()); },
  };
  sharedMuscleMemoryStore.reset();
  sandboxLog.reset();
  journal.reset();
  resetApproval();
  t.after(() => {
    for (const dispose of effects.reverse()) dispose();
    backend._setAdapterForTests(null);
    sharedMuscleMemoryStore.reset();
    sandboxLog.reset();
    journal.reset();
    resetApproval();
  });

  const deliveries: Array<{ token: string; confirmCode: string }> = [];
  setConfirmCodeChannel(delivery => { deliveries.push({ ...delivery }); });
  const pa = approval.request('verified sandbox redemption failure');
  const delivery = deliveries.find(item => item.token === pa.token)!;
  assert.equal(approval.grantDetailed(pa.token, true, { confirmCode: delivery.confirmCode }).ok, true);

  let clicks = 0;
  t.mock.method(system, 'getScreenSize', async () => ({ width: 1920, height: 1080 }));
  t.mock.method(system, 'clickMouse', async () => { clicks++; });
  backend._setAdapterForTests({
    takeScreenshot: async () => ({
      ok: true,
      value: {
        width: 1920, height: 1080, transport: 'base64',
        dhash: clicks > 0 ? 'ffffffffffffffff' : '0000000000000000',
      },
    }),
  } as never);
  const settlements: Array<{ token: string; reason?: string }> = [];
  setEscrowSettlementHook((token, _verdict, reason) => { settlements.push({ token, reason }); });
  t.mock.method(approval, 'consume', () => false);
  const attemptFailed = approval.attemptFailed.bind(approval);
  t.mock.method(approval, 'attemptFailed', (token: string, reason?: string) => attemptFailed(token, reason));

  await apply(ctx as never, {}, { ...defaultReplayGateConfig(), verifyActions: true });
  const fp = '01'.repeat(32);
  ctx.emit('tools/post-execute', { name: 'take_screenshot', args: {} },
    JSON.stringify({ state_anchor: { screen: fp } }), (value: unknown) => value);
  const rehearse = tools.find(tool => tool.name === 'rehearse_chain')!;
  const rehearsal = JSON.parse(await rehearse.execute({
    actions: JSON.stringify([
      { kind: 'click_mouse', args: { x: 0.5, y: 0.45, target_description: 'send button' } },
      { kind: 'click_mouse', args: { x: 0.7, y: 0.45, target_description: 'save button' } },
    ]),
    virtual_scene: JSON.stringify([
      { role: 'button', name: 'send', rect: { x: 0.4, y: 0.4, width: 0.2, height: 0.1 } },
      { role: 'button', name: 'save', rect: { x: 0.6, y: 0.4, width: 0.2, height: 0.1 } },
    ]),
  }));
  assert.equal(rehearsal.verdict, 'passed', JSON.stringify(rehearsal));
  ctx.emit(DOCTOR_VERDICT_EVENT, {
    subject: rehearsal.chain_id, chainTip: 'tip', verdict: 'approved', score: makeScore(80)!,
  });
  const recall = tools.find(tool => tool.name === 'recall_muscle')!;
  const recalled = JSON.parse(await recall.execute({ query: 'chain send' }));
  assert.equal(recalled.hits.length, 1);
  const replay = tools.find(tool => tool.name === 'replay_on_host')!;
  const phase1 = JSON.parse(await replay.execute({ entry_id: recalled.hits[0].id }));
  const out = await services.get('dsh.sandbox').replayOnHost(recalled.hits[0].id, {
    confirmToken: phase1.token, approvalToken: pa.token,
  });

  assert.equal(out.verdict, 'failed', 'verified physical effect must not mask failed consent redemption');
  assert.equal(clicks, 1, `the failed step dispatched exactly once: ${JSON.stringify(out)}`);
  assert.equal(out.divergences.length, 2, 'the failed step and undispatched successor are both reported');
  assert.deepEqual(journal.list().filter(entry => entry.tool === 'click_mouse'
    && typeof entry.thought === 'string' && entry.thought.startsWith('replay:muscle:')
    && entry.status === 'SUCCESS'), [], 'failed redemption must not leave a premature SUCCESS in the journal');
  assert.match(out.divergences[0].hostDid, /^FAILED: clicked — approval redemption failed after verified world change$/);
  assert.match(out.divergences[1].hostDid, /skipped after step 0 failed.*approval redemption failed/);
  assert.deepEqual(settlements, [{ token: pa.token, reason: 'approval-redemption-failed' }]);
  assert.equal(approval.status(pa.token).attempts, 1, 'redemption failure settles rather than double-counts the attempt');
  assert.equal(approval.beginAttempt(pa.token), true, 'the failed redemption released its in-flight reservation');
  assert.equal((await import('../src/replayGate.ts')).settleReplayApproval(
    pa.token, { dangerDispatched: true, worldVerified: false }), 'attempt-registered');
});

// ─── Δ-4 channelEma 入自主神经册 ───

test('Δ-4: 通道仲裁 EMA —— 册内在场，runAutonomicReset 后归位平权', async () => {
  // 先 import orchestrator（模块级入册发生在 import 时刻）再查册
  const { createActor, actorChannelWeights } = await import('../src/orchestrator.ts');
  const { autonomicRoster, runAutonomicReset } = await import('../src/autonomic.ts');
  const roster = autonomicRoster();
  assert.ok(roster.includes('orchestrator-channel-ema'), `册内缺席: ${roster.join(',')}`);
  const actor = createActor({
    getAgentsRun: () => async () => '[SUCCESS] done',
    matchSkill: () => [{ id: 1, reliability: 0.9, score: 0.9, steps: [{ tool: 'scroll_page', args: {} }] }],
    replayStep: async () => 'scrolled',
    recordOutcome: () => {},
  });
  await actor('t');
  const moved = actorChannelWeights();
  assert.ok(moved.agents > 0.5, `EMA 应已移动（agents 通道胜出记账）: ${moved.agents}`);
  runAutonomicReset();
  const after = actorChannelWeights();
  assert.equal(after.agents, 0.5);
  assert.equal(after.skill, 0.5, 'Ψ-3：权重不跨（重载）存活');
});

// ─── Δ-5 planner 路由异常不穿透 ───

test('Δ-5: planTasks —— chat 抛错返回空计划（响亮失败），不再炸穿 orchestrator', async () => {
  const { planTasks } = await import('../src/planner.ts');
  const before = await planTasks('测试任务', async () => { throw new Error('all routes dead'); });
  assert.deepEqual(before, [], '异常折叠为空计划 → 走既有「未能生成任务计划」响亮守卫');
  // 对照：正常解析路径不回归
  const ok = await planTasks('测试任务', async () => '[{"id":1,"action":"打开浏览器","deps":[]}]');
  assert.equal(ok.length, 1);
  assert.equal(ok[0].action, '打开浏览器');
});

// ═══ [远程线] 纪元 Δ（全库跃迁）：感知/验证/记忆簇七项修复 ═══

// ─── Δ-1 BM25：语料统计单遍化的行为等价（长度归一 + 稀有词判别力保持） ───

test('Δ-1: BM25 单遍化等价 —— 长度归一执法 + 空库零回归 + 结果确定性', async () => {
  const { InMemoryKnowledgeBase } = await import('../src/knowledge/knowledgeBase.ts');
  // 空库检索：ok 且空集（域执法零回归）
  const empty = new InMemoryKnowledgeBase();
  const er = empty.query({ sceneDescription: 's', intentDescription: 'anything at all' });
  assert.ok(er.ok);
  assert.equal(er.value.entries.length, 0);

  const kb = new InMemoryKnowledgeBase();
  // 同一稀有词 'zephyr' 各命中一次：短文档必须排在长文档前
  //（avgdl 长度归一路径 —— 统计搬进 bm25Corpus 后仍是判决事实源）
  kb.insert({ category: 'workflow', content: 'zephyr', scenario: 'short doc', confidence: 0.9, source: 'manual' });
  kb.insert({ category: 'workflow', content: `zephyr ${'filler word '.repeat(40)}`, scenario: 'long doc', confidence: 0.9, source: 'manual' });
  const r = kb.query({ sceneDescription: '', intentDescription: 'zephyr', maxResults: 2 });
  assert.ok(r.ok);
  assert.equal(r.value.entries.length, 2);
  assert.equal(r.value.entries[0].scenario, 'short doc', '短文档同词命中排序在前（BM25 长度归一）');
  // 重复检索结果稳定（统计确定性 —— 单遍统计无跨调用状态）
  const r2 = kb.query({ sceneDescription: '', intentDescription: 'zephyr', maxResults: 2 });
  assert.ok(r2.ok);
  assert.deepEqual(r2.value.entries.map(e => e.scenario), ['short doc', 'long doc'], '检索幂等');
  // insert 后统计即时生效（无缓存陈化）：新稀有词条目可被检索
  kb.insert({ category: 'workflow', content: 'quokka habitat', scenario: 'fauna doc', confidence: 0.9, source: 'manual' });
  const r3 = kb.query({ sceneDescription: '', intentDescription: 'quokka' });
  assert.ok(r3.ok && r3.value.entries.length === 1 && r3.value.entries[0].scenario === 'fauna doc');
});

// ─── Δ-2 failureMemory：无关查询零召回（RRF 分恒过闸缺陷根除） ───

test('Δ-2: failureMemory 相关性闸门 —— 无关查询零召回，相关查询照常', async () => {
  const { failureMemory } = await import('../src/failureMemory.ts');
  failureMemory.reset();
  failureMemory.record('login flow', 'type_text(user field)', 'login button not found');
  failureMemory.record('export report', 'click(export menu)', 'export dialog never opens');
  // 词面命中照常召回且居首（过滤与排序语义分离：排序仍用 RRF 分）
  const hit = failureMemory.match('login button missing');
  assert.ok(hit.length >= 1 && hit[0].approach.includes('type_text'), '相关查询照常召回');
  // 无关查询：旧实现 RRF 分恒 ≥ 1000/(60+N)（filter(score>0.2) 恒真）必召回
  // 全部无关失败；新闸门用 score2（词面/压缩/场景三证据加权和）—— 零证据即零召回
  const miss = failureMemory.match('煮一碗意大利面需要多少分钟');
  assert.equal(miss.length, 0, `无关查询零召回（实得 ${miss.length}）`);
  failureMemory.reset();
});

// ─── Δ-3 潜意识双指纹：scenePhash 必须是 victim 自己的 ───

let _sharp: SharpLike | null = null;
async function requireSharp(): Promise<SharpLike> {
  if (!_sharp) _sharp = await (await import('../src/_legacyDeps.ts')).getSharp();
  return _sharp;
}

/** 合成灰度 PNG（确定性，无外部 fixture） */
async function grayPng(gray: (x: number, y: number) => number, size = 64): Promise<Buffer> {
  const s = await requireSharp();
  const buf = Buffer.alloc(size * size * 3);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const v = Math.min(255, Math.max(0, gray(x, y)));
      const i = (y * size + x) * 3;
      buf[i] = buf[i + 1] = buf[i + 2] = v;
    }
  }
  return s(buf, { raw: { width: size, height: size, channels: 3 } }).png().toBuffer();
}

test('Δ-3: 潜意识 scenePhash = victim 自己的 pHash（非驱逐时刻新入帧）', async (t) => {
  let sharp: SharpLike;
  try {
    sharp = await requireSharp();
  } catch (e: any) {
    t.skip(`[batch-E] sharp not installed — ${e?.message?.slice(0, 240) ?? ''}`);
    return;
  }
  void sharp;
  const { contextManager } = await import('../src/contextManager.ts');
  const { phash } = await import('../src/perceptualHash.ts');
  // 平面帧（pHash 全零位图）与线性渐变帧（低频能量在场）—— 两帧 pHash 必然不同
  const flatBuf = await grayPng(() => 128);
  const gradBuf = await grayPng(x => x * 4);
  const flatPhash = await phash(flatBuf);
  const gradPhash = await phash(gradBuf);
  assert.notEqual(flatPhash, gradPhash, '测试前提：两帧 pHash 可区分');

  contextManager.reset();
  contextManager.configure(1, 1_000_000, false);
  contextManager.configureFocus(false, 0, 32, 6);
  await contextManager.addScreenshot(flatBuf.toString('base64'), '0'.repeat(64));
  await contextManager.addScreenshot(gradBuf.toString('base64'), '1'.repeat(64)); // 驱逐 flat

  const sub = contextManager.dumpSubconscious();
  assert.equal(sub.length, 1);
  assert.equal(sub[0].sceneHash, '0'.repeat(64), 'dHash 是 victim 的（既有语义保持）');
  assert.equal(sub[0].scenePhash, flatPhash, 'pHash 是 victim 自己的（入窗时铸）');
  assert.notEqual(sub[0].scenePhash, gradPhash,
    '旧缺陷执法：不得存驱逐时刻新入帧（grad）的 pHash —— 遗像指纹取自死者而非目击者');
  contextManager.reset();
});

// ─── Δ-4 / Δ-5：OCR 双路径的生产存活契约 ───

test('Δ-4: makeLegacySummary 走 textReader 双路径 —— 不再直连 sharp/tesseract', async () => {
  const cm = readFileSync(new URL('../src/contextManager.ts', import.meta.url), 'utf8');
  assert.ok(!cm.includes("import('sharp')"), 'contextManager 不再直接 import sharp（devDeps，生产必挂）');
  assert.ok(!cm.includes('readText(crop)'), '不再私接 tesseract buffer 通道');
  assert.ok(cm.includes('readTextAny'), '遗像摘要改走 readTextAny（服务端 L2 优先 + 既有降级律）');
});

test('Δ-5: readTextAny legacy 探针前置于截屏 —— tesseract 缺席免付整帧往返', async () => {
  const tr = readFileSync(new URL('../src/textReader.ts', import.meta.url), 'utf8');
  const fn = tr.indexOf('export async function readTextAny');
  assert.ok(fn >= 0, 'readTextAny 在场');
  const probe = tr.indexOf('await getTesseract();', fn);
  const capture = tr.indexOf('captureCleanPng(region)', fn);
  assert.ok(probe >= 0, 'legacy 分支有 tesseract 探针');
  assert.ok(capture > probe, '探针在截屏之前（探针错误有记忆缓存 = legacy 负缓存语义）');
});

// ─── Δ-6 journal：reset 归零任务描述 + 目录一次保证 ───

test('Δ-6: journal.reset 归零 taskDescription + 目录保证一次化', async () => {
  const { journal } = await import('../src/journal.ts');
  journal.reset();
  journal.markTaskStart('上个任务：清理回收站');
  assert.equal(journal.currentTask(), '上个任务：清理回收站');
  journal.reset();
  assert.equal(journal.currentTask(), '', 'reset 归零任务描述（旧实现残留毒化新会话的失败记忆 query 源）');

  // 目录保证：不存在的嵌套目录首写自动建立，JSONL 逐条一行（行为不回归）
  const dir = mkdtempSync(join(tmpdir(), 'delta-journal-'));
  try {
    const filePath = join(dir, 'a', 'b', 'journal.jsonl'); // a/b 嵌套目录不存在
    journal.configure(true, filePath, 100);
    await journal.append({ ts: 1, tool: 'click_mouse', args: {}, status: 'SUCCESS' });
    await journal.append({ ts: 2, tool: 'type_text', args: {}, status: 'SUCCESS' });
    // ΝΩ-38 真睡治理：append 返回先于磁盘尾链落定（enqueueDisk fire-and-forget）——
    // 「等一拍 100ms」改为对可观察完成面（文件出现且恰两行）的有界轮询；超时放行，由下方断言诚实裁决。
    const settled = (): boolean => {
      if (!existsSync(filePath)) return false;
      const ls = readFileSync(filePath, 'utf8').trim();
      return ls.length > 0 && ls.split('\n').length >= 2;
    };
    const settleBy = Date.now() + 2_000;
    while (!settled()) {
      if (Date.now() > settleBy) break;
      await new Promise(r => setTimeout(r, 5));
    }
    assert.ok(existsSync(filePath), '嵌套目录首写自动建立');
    const lines = readFileSync(filePath, 'utf8').trim().split('\n');
    assert.equal(lines.length, 2, '两条 append 两行 JSONL（尾链保序）');
    // 源契约：目录建立受标志门控（每条 append 不再重复 mkdir）
    const src = readFileSync(new URL('../src/journal.ts', import.meta.url), 'utf8');
    assert.ok(src.includes('ensuredDirs'), '一次保证标志在场');
    assert.ok(src.includes('if (!this.ensuredDirs.has(filePath))'), 'mkdir 受标志门控');
  } finally {
    rmSync(dir, { recursive: true, force: true });
    journal.configure(true, '', 1000); // 还原无盘测试缺省
    journal.reset();
  }
});

// ─── Δ-7 reportEffect：指纹退化三态 null 降级（边界假信号根除） ───

test('Δ-7: reportEffect 指纹退化 ⇒ effect_detected=null（无法判定）', async () => {
  const { reportEffect } = await import('../src/actionVerifier.ts');
  const { hexToBits } = await import('../src/perceptualHash.ts');
  const H1 = '0'.repeat(63) + '1';
  const H2 = '1'.repeat(64); // 与 H1 距离 63 —— 截然不同

  // 正常域回归：同指纹 ⇒ 无变化；异指纹 ⇒ 有变化（阈值语义不动）
  assert.equal(reportEffect(H1, H1, 0.98).effect_detected, false, '同指纹 ⇒ 无变化');
  assert.equal(reportEffect(H1, H2, 0.98).effect_detected, true, '异指纹 ⇒ 有变化');

  // ① absent：before 指纹缺席 —— 旧实现 sim=0 ⇒ 假阳性「检测到变化」
  //   （焚毁审批令牌/写假地标的世界回击伪证）
  const absent = reportEffect('', H2, 0.98);
  assert.equal(absent.effect_detected, null, '空指纹 ⇒ 无法判定');
  assert.equal(absent.unverifiable, 'absent');
  assert.equal(reportEffect(H2, '', 0.98).unverifiable, 'absent', 'after 缺席同律');

  // ② zero：损坏 hex 经 normalizeHash 收敛全零 —— 两全零旧判 sim=1「同图」、
  //    全零 vs 真指纹旧判 sim=0「剧变」，全是边界假信号。
  //    ΝΩ-24：hexToBits 加长度校验后非法返 null（上浮 unverifiable 同向），
  //    全零哨兵的铸造点前移到 normalizeHash 的调用方防御（'zero' 臂契约不变）
  assert.equal(hexToBits('not-hex!'), null, '测试前提：损坏 hex → null（ΝΩ-24 长度校验）');
  const zeroPair = reportEffect('not-hex!', 'not-hex!', 0.98);
  assert.equal(zeroPair.effect_detected, null, '两全零（损坏 hex 对）⇒ 无法判定（旧判 sim=1 同图）');
  assert.equal(zeroPair.unverifiable, 'zero');
  const zeroVsReal = reportEffect('0'.repeat(64), H2, 0.98);
  assert.equal(zeroVsReal.effect_detected, null, '全零 vs 真指纹 ⇒ 无法判定（旧判 sim=0 剧变假阳性）');
  assert.equal(zeroVsReal.unverifiable, 'zero');

  // ③ 严格域：非 64 位且非 16-hex 的短 0/1 串不再是合法位串，也不再产生
  //   长度不等态；它收敛为全零哨兵，与损坏 hex 同律判 null。16 字符 0/1
  //   仍是合法 hex，必须按服务端打包律展开，不能当短位串透传。
  const shortBits = reportEffect('0'.repeat(63) + '1', '01'.repeat(4), 0.98);
  assert.equal(shortBits.effect_detected, null, '短位串 ⇒ 无法判定');
  assert.equal(shortBits.unverifiable, 'zero');

  // 混合进制合法域：位串 vs 服务端 hex（同长 64 位）仍可正常判决 —— 降级不误伤
  //   融合注（E1 位序/极性）：等价 hex 按 fused hexToBits 约定（LSB 优先 + 反相，
  //   bitsToHex 精确互逆）选取 —— 位串 '01'×32 ⇔ hex '5'×16。hex 含 '5' 避开
  //   历史上 0/1 位串歧义；归一后非全零，正常参与判决。
  const mixed = reportEffect('01'.repeat(32), '5'.repeat(16), 0.98);
  assert.equal(mixed.effect_detected, false, '位串 vs 等价 hex（可归一可比）⇒ 正常判决');
  assert.equal(mixed.unverifiable, undefined);
});

test('Δ-7: settleAndVerify 保守派生 —— null 不上浮 CombinedEffect.detected', async () => {
  const av = readFileSync(new URL('../src/actionVerifier.ts', import.meta.url), 'utf8');
  // quantumSense.recordEffect 的调用方契约（纯 boolean + undefined 直通锁）决定
  // EffectReport 的 null 只能以保守 false + 注记的形式上浮 —— 详见源内注记
  assert.ok(av.includes('screen.effect_detected === true || region?.effect_detected === true'),
    'unknown ⇒ 保守 false（绝不当变化采信）');
  assert.ok(av.includes('unverifiable'), '降级注记在场（「未验证」≠「判定无变化」）');
});

test('image dependencies share pending imports, validated APIs and subsequent reads', async () => {
  const { getSharp, getTesseract } = await import('../src/_legacyDeps.ts');
  const sharp = getSharp(), tess = getTesseract();
  assert.equal(getSharp(), sharp);
  assert.equal(getTesseract(), tess);
  assert.equal(typeof await sharp, 'function');
  assert.equal(typeof (await tess).createWorker, 'function');
  assert.equal(getSharp(), sharp);
  assert.equal(getTesseract(), tess);
});
