// test/dg98.p2Sweep.test.ts
// D-G98（ΠΑΛΙΓΓΕΝΕΣΙΑ·PG-0 遍历）：注册表 23 条 P2 findings 的清偿执法册 —— 先红后绿。
//
// 每条 finding 一个编号（与 scripts/traversal-census.registry.json 的 findings/cleared
// 逐条对应）：行为级能落地的走行为级，宿主/进程级不可注入的走源级金丝雀
//（与仓内既有惯例同律：epochPhi 对 actWithEvidence、tel3 对 consume 点）。
//   P2-01 actionVerifier  髓鞘路径轮询节奏不读内核键 verify.pollMs
//   P2-02 approval.queue  stageAction 令牌经 String() 强转而非 normalizeToken 收口
//   P2-03 autoPilot       PilotEscalateReason 联合缺 'steer-drift' 且无人使用（类型名存实亡）
//   P2-04 benchScience    extractTrajectoryFromEvents 的 calls Map 建后永不写入
//   P2-05 calibration     import './telemetry.js' 带扩展名，与主仓无扩展名方言不一
//   P2-06 doctorRules     sec.confirm-code-oob-leak 只认同行的 console + confirmCode
//   P2-07 hotkeySemantics MODIFIERS 含 win/windows/super 而分类律对其无立法
//   P2-08 index.ts        工作流入库经 globalThis.__dsh_kb_instance 取 KB（双通道隐藏耦合）
//   P2-09 knowledge/adapters  DoctorVerdictBridge.pending 挂账数组无容量上限
//   P2-10 orchestration   plan-ready 事件臂未把 chain 臂传入 run（ΠΑΝ-118 消费面不可达）
//   P2-11 serviceManager  spawn 的 'error' 事件挂两个监听各写一处
//   P2-12 skillFederation receive() 对非幂等端口 listSkillDigests() 重复求值
//   P2-13 telemetry       restore() 直写 counters 绕过 LRU 键域上界
//   P2-14 clickMouse      能力域预检以裸 validate 为门 ⇒ 绑定令牌的域执法被整段跳过
//   P2-15 observabilityTools 置换检验用取整成功率反推成败计数
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const srcOf = (rel: string): string => readFileSync(new URL(`../src/${rel}`, import.meta.url), 'utf8');

// ─── P2-01 actionVerifier：髓鞘路径轮询节奏读内核键 ───

test('P2-01: actWithEvidence 的 pollMs 与 settleAndVerify 同律 —— verify.pollMs 覆盖优先 + Math.max(1,…) 护栏', () => {
  const src = srcOf('actionVerifier.ts');
  const fn = src.slice(src.indexOf('export async function actWithEvidence('));
  assert.match(
    fn,
    /pollMs: Math\.max\(1, kernelRegistry\.getOrDefault\('verify\.pollMs', motorTiming\.suggestPollMs\(opts\.tool\)\)\)/,
    '髓鞘通道轮询节奏必须读内核键（旧：只读 motorTiming 节律，verify.pollMs 旋钮对它失灵）',
  );
  // 对照：旧三段通路的同款表达式（两路同律是本条 finding 的判据）
  assert.match(src, /const pollMs = Math\.max\(1, kernelRegistry\.getOrDefault\('verify\.pollMs', motorTiming\.suggestPollMs\(opts\.tool\)\)\)/);
  // 内核键在册（缺省 150 —— 未注册时 getOrDefault 回声 ⇒ 与旧字面量逐位一致）
  const specs = srcOf('kernel/productionSpecs.ts');
  assert.match(specs, /key: 'verify\.pollMs',\s+organ: 'verify',\s+defaultValue: 150,/);
});

// ─── P2-02 approval.queue：令牌经 normalizeToken 收口 ───

test('P2-02: stageAction 令牌类型收口 —— 非字符串令牌（可 String() 强转出真令牌的对象）一律 invalid-token', async () => {
  const { approval, resetApproval } = await import('../src/approval.ts');
  const { setConfirmCodeChannel } = await import('../src/approval.security.ts');
  const { approvalQueue } = await import('../src/approval.queue.ts');
  resetApproval();
  const sink: Array<{ token: string; confirmCode: string }> = [];
  setConfirmCodeChannel(d => { sink.push({ ...d }); });
  try {
    const pa = approval.request('P2-02：删除归档文件');
    assert.ok(sink.length === 1, '带外通道在场（暂存资格）');
    // 病灶复现：旧律 String(obj).trim() 把对象强转成真令牌 ⇒ 类型非法输入被暂存入队
    const coerced = { toString: () => pa.token };
    const evil = approvalQueue.stageAction({
      token: coerced as unknown as string, description: 'x', stagingTimeoutMs: 0,
    });
    assert.equal(evil.ok, false, `非字符串令牌不得入队：${JSON.stringify(evil)}`);
    assert.equal(evil.reason, 'invalid-token');
    // 对照：字符串令牌（含空白）照旧可暂存 —— normalizeToken 的 trim 面与旧律等价
    const ok = approvalQueue.stageAction({
      token: `  ${pa.token}\n`, description: 'x', stagingTimeoutMs: 0,
    });
    assert.equal(ok.ok, true, JSON.stringify(ok));
    // 源级：入口经 normalizeToken（全账本 ΠΑΝ-7 同律），不再 String() 强转
    const q = srcOf('approval.queue.ts');
    assert.match(q, /pending\.get\(normalizeToken\(req\?\.token\)\)/);
    assert.ok(!q.includes("pending.get(String(req?.token ?? '').trim())"), '旧强转面退役');
  } finally {
    resetApproval();
  }
});

// ─── P2-03 autoPilot：升级归因联合名实相符 ───

test('P2-03: PilotEscalateReason 覆盖全部生产点字面量（含 steer-drift）且字段/局部变量真用该类型', () => {
  const src = srcOf('autonomy/autoPilot.ts');
  const union = /export type PilotEscalateReason = ([^;]+);/.exec(src);
  assert.ok(union, '联合在册');
  const members = new Set(union![1].split('|').map(s => s.trim().replace(/^'|'$/g, '')));
  const produced = [...new Set([...src.matchAll(/escalateReason = '([a-z-]+)'/g)].map(m => m[1]))];
  assert.ok(produced.length >= 6, `生产点取样充分：${produced.join(',')}`);
  for (const p of produced) assert.ok(members.has(p), `生产点 '${p}' 不在 PilotEscalateReason 联合内`);
  assert.ok(members.has('steer-drift'), "联合补章 'steer-drift'");
  assert.deepEqual([...members].sort(), [...produced].sort(), '联合与生产点一一对应（无幽灵成员）');
  assert.match(src, /escalateReason\?: PilotEscalateReason;/, 'PilotResult 字段用联合（旧：裸 string）');
  assert.match(src, /let escalateReason: PilotEscalateReason \| undefined;/, '局部变量用联合（编译期拦截手误字面量）');
});

// ─── P2-04 benchScience：死 Map 退役 ───

test('P2-04: extractTrajectoryFromEvents 无死 Map —— 配对律（事件序）逐字节不变', async () => {
  const src = srcOf('benchScience.ts');
  const body = src.slice(src.indexOf('export function extractTrajectoryFromEvents'), src.indexOf('export function trajectoryScoreFromEvents'));
  assert.ok(!/const calls = new Map/.test(body), '建后永不写入的 calls Map 退役');
  assert.ok(!/calls\.size;/.test(body), '占位空读退役');
  const { extractTrajectoryFromEvents, trajectoryScoreFromEvents } = await import('../src/benchScience.ts');
  const events = [
    { ev: 'call', name: 'click_mouse' }, { ev: 'result', text: '{"effect_detected": true}', name: 'click_mouse' },
    { ev: 'call', name: 'type_text' }, { ev: 'result', text: 'nope', isError: true },
    { ev: 'result', text: '{"effect_detected": false}' }, // name '?' 面：回退事件序配对
    { ev: 'call', name: 'scroll_page' },
  ];
  const out = extractTrajectoryFromEvents(events as never);
  assert.deepEqual(out, [
    { ts: 0, tool: 'click_mouse', args: {}, status: 'SUCCESS', effect_detected: true },
    { ts: 1, tool: 'type_text', args: {}, status: 'FAILED', effect_detected: undefined },
    { ts: 2, tool: 'scroll_page', args: {}, status: 'SUCCESS', effect_detected: false },
  ]);
  assert.equal(typeof trajectoryScoreFromEvents(events as never).score, 'number');
});

// ─── P2-05 calibration：导入方言归一 ───

test('P2-05: calibration.ts 的相对导入走无扩展名方言（宿主 bundler 约定）', () => {
  const src = srcOf('calibration.ts');
  assert.match(src, /import \{ Telemetry, fitGpdPwm \} from '\.\/telemetry';/);
  assert.ok(!/from '\.\/[A-Za-z]+\.js'/.test(src), '同文件无带扩展名相对导入');
});

// ─── P2-06 doctorRules：确认码带外纪律跨行语句 ───

test('P2-06: sec.confirm-code-oob-leak 跨行 console 语句 = critical（定位调用起始行）；注释/字面量提及/调用外引用放行', async () => {
  const { DOCTOR_RULES } = await import('../src/qualityDoctor.ts');
  const R = DOCTOR_RULES.find(r => r.id === 'sec.confirm-code-oob-leak')!;
  const ctxOf = (content: string) => ({
    sources: [{ path: 'doctorChannel.ts', content }],
    chain: { entries: [], chainIntact: true },
    snapshot: null,
    config: {},
    warn: () => {},
  }) as never;
  // 病灶：console.log( 与 confirmCode 不同行 —— 旧规则恒漏检
  const leak = [
    'export function receipt(d: { confirmCode: string }) {',
    '  console.log(',
    "    'your code:',",
    '    d.confirmCode,',
    '  );',
    '}',
  ].join('\n');
  const out = await R.scan(ctxOf(leak));
  assert.equal(out.length, 1, '跨行明文码必须命中');
  assert.equal(out[0].severity, 'critical');
  assert.equal(out[0].location.line, 2, '定位到 console 调用起始行');

  // 模板字符串插值（同构的真实泄漏形态）
  const tpl = 'console.warn(\n  `code=${d.confirmCode}`,\n);';
  assert.equal((await R.scan(ctxOf(tpl))).length, 1, '模板插值携带明文码 = 泄漏');

  // 放行面：脱敏回执 / 调用内注释提及 / 字面量提及 / 调用外的合法引用 / 事件总线 / 带豁免标记
  const clean = [
    '  console.warn(',
    "    '确认码已投递',",
    '    { token: d.token }, // confirmCode 不进 console（注释说明，非代码）',
    '  );',
    "  console.info('field confirmCode is never printed');",
    '  const masked = mask(d.confirmCode);',
    "  emit('approval/confirm-code', { confirmCode: d.confirmCode });",
    '  console.log(d.confirmCode); // doctor-exempt: 审计面显式豁免',
    '  /* console.log(d.confirmCode); */',
  ].join('\n');
  assert.deepEqual(await R.scan(ctxOf(clean)), []);

  // 同行形态零回归（既有执法面）
  assert.equal((await R.scan(ctxOf("console.log('your code:', d.confirmCode);"))).length, 1);
});

// ─── P2-07 hotkeySemantics：OS 键立法 ───

test('P2-07: 修饰键词表三通道各有着落 —— OS 键（win/windows/super）不是剪贴板通道；OS 键 + tab = window', async () => {
  const { classifyHotkey } = await import('../src/hotkeySemantics.ts');
  const clipboardCh = ['ctrl', 'control', 'cmd', 'command', 'meta'];
  const osKeys = ['win', 'windows', 'super'];
  for (const m of clipboardCh) {
    assert.equal(classifyHotkey([m, 'c']).category, 'copy', `${m}+c`);
    assert.equal(classifyHotkey([m, 'v']).category, 'paste', `${m}+v`);
  }
  // Win+V = 剪贴板历史面板、Win+C = Copilot/Teams、Super+C（GNOME）非复制 ——
  // OS 键并入 ctrlish 即把系统面板误判为剪贴板操作：显式立「非剪贴板通道」。
  for (const m of osKeys) {
    assert.equal(classifyHotkey([m, 'c']).category, 'unknown', `${m}+c 不是 copy`);
    assert.equal(classifyHotkey([m, 'v']).category, 'unknown', `${m}+v 不是 paste`);
    assert.equal(classifyHotkey([m, 'x']).category, 'unknown', `${m}+x 不是 cut`);
    assert.deepEqual(classifyHotkey([m, 'tab']), { category: 'window', expectsScreenChange: true }, `${m}+tab = 任务视图/应用切换器`);
    assert.deepEqual(classifyHotkey(['tab', m]), { category: 'window', expectsScreenChange: true }, `tab+${m} 序无关`);
    assert.deepEqual(classifyHotkey(['shift', m, 'tab']), { category: 'window', expectsScreenChange: true }, `shift+${m}+tab = 反向应用切换`);
    assert.deepEqual(classifyHotkey([m]), { category: 'window', expectsScreenChange: true }, `单 ${m} 键窗口语义`);
  }
  // 词表完备性：源内 MODIFIERS 的每个键都在三通道之一有判决（无「在词表却无立法」的孤儿）
  const src = srcOf('hotkeySemantics.ts');
  const mods = /const MODIFIERS = new Set\(\[([^\]]+)\]\)/.exec(src)![1]
    .match(/'([a-z]+)'/g)!.map(s => s.replace(/'/g, ''));
  assert.ok(mods.length >= 11);
  for (const m of mods) {
    const chord = classifyHotkey([m, 'c']);
    assert.ok(['copy', 'unknown'].includes(chord.category), `${m} 属某通道`);
  }
  // OS 键集显式在源（不是靠 ctrlish 的缺席「顺带」成立）
  assert.match(src, /const OS_KEYS = new Set\(\['win', 'windows', 'super'\]\)/);
});

// ─── P2-08 index.ts：工作流入库走单例单通道 ───

test('P2-08: 组合根工作流入库只经静态导入的 knowledgeBase 单例 —— 不再读 globalThis 隐藏通道', () => {
  const idx = srcOf('index.ts');
  assert.ok(!idx.includes('__dsh_kb_instance'), '组合根零 globalThis KB 读取（双通道隐藏耦合退役）');
  assert.match(idx, /knowledgeBase\.insert\(\{\s*category: 'workflow'/, '入库经单例（与睡眠免疫幕同一实例）');
  // 同一性立法在册：单例导出 === initializeKnowledgeBase() 的产物（ΠΑΝ-43 双脑合一）
  const kb = srcOf('knowledge/knowledgeBase.ts');
  assert.match(kb, /export const knowledgeBase: InMemoryKnowledgeBase = initializeKnowledgeBase\(\);/);
});

// ─── P2-09 knowledge/adapters：挂账等待室有界 ───

test('P2-09: DoctorVerdictBridge.pending 有界 —— 超帽 FIFO 淘汰最老挂账；帽内零损失', async () => {
  const { DoctorVerdictBridge } = await import('../src/knowledge/adapters.ts');
  const outcome = (id: string) => ({
    intent: { id, description: 'g' },
    action: { kind: 'noop', args: {} },
    result: { action: { kind: 'noop', args: {} }, status: 'success', durationMs: 1 },
    retryCount: 0,
    totalDurationMs: 1,
  }) as never;
  const b = new DoctorVerdictBridge();
  for (let i = 0; i < 600; i++) b.defer(i, outcome(`o${i}`));
  assert.equal(b.pendingCount, 500, '等待室封顶 500（与回执缓存同帽）');
  const settled = b.settleAll();
  assert.equal(settled.length, 500);
  assert.equal(settled[0].subject, 'o100:100', '淘汰的是最老挂账（FIFO）');
  assert.equal(settled[499].subject, 'o599:599', '最新挂账保留');
  assert.equal(settled.every(s => s.settledBy === 'run-end'), true, '无回执 ⇒ 诚实降级');
  assert.equal(b.pendingCount, 0, '冲账即清空');
  // 帽内：全部保留、次序不变
  const c = new DoctorVerdictBridge();
  for (let i = 0; i < 500; i++) c.defer(i, outcome(`c${i}`));
  assert.equal(c.pendingCount, 500);
  assert.equal(c.settleAll().length, 500);
});

// ─── P2-10 orchestration：事件臂透传 chain 臂 ───

test('P2-10: D-6 plan-ready 事件臂把载荷 chain 传入 run（opts.planReadyChain）—— ΠΑΝ-118 消费面经事件入口可达', () => {
  const src = srcOf('orchestration/index.ts');
  const arm = src.slice(src.indexOf('(ctx as any).on(COGNITION_PLAN_READY_EVENT'), src.indexOf('} else {\n    console.log(\'[Orchestration] plan-ready channel conceded'));
  assert.ok(arm.length > 0, '事件臂定位');
  assert.match(arm, /orchestrator\.run\(intent,\s*\{[^}]*planReadyChain:/, '事件臂携 chain 入 run');
  // run 侧形状闸在场（毒链不入场 —— 事件载荷是外部输入）
  const pipe = srcOf('orchestration/pipeline.ts');
  assert.match(pipe, /decodePlanReadyChain\(opts\?\.planReadyChain\)/);
});

// ─── P2-11 serviceManager：spawn 'error' 单监听 ───

test('P2-11: python 服务 spawn 的 error 事件恰一个监听（同因双写退役）', () => {
  const src = srcOf('physicalExecution/serviceManager.ts');
  assert.equal((src.match(/proc\.on\('error'/g) ?? []).length, 1, 'error 监听单写点');
  // 两处簿记由同一监听供养（start 结果面 + 探活/健康面）
  assert.match(src, /proc\.on\('error', \(err: Error\) => \{\s*spawnError = err\.message;\s*this\._lastSpawnError = err;\s*\}\);/);
  assert.match(src, /probeHealth\(this\._baseUrl, timeoutMs, proc, key, \(\) => spawnError\)/, 'start 结果面照旧');
  assert.match(src, /this\._lastSpawnError/, '探活/健康面照旧');
});

// ─── P2-12 skillFederation：端口单次求值 ───

test('P2-12: receive() 对端口 listSkillDigests() 恰求值一次（非幂等端口不被重复调用）', async () => {
  const { skillFederation, SKILL_MIN_AGGREGATE_SOURCES } = await import('../src/skillFederation.ts');
  let calls = 0;
  const port = {
    listSkillDigests() { calls += 1; return []; },
    addDormantSkill() { return true; },
  };
  skillFederation.reset();
  try {
    skillFederation.configure(port as never);
    const rep = skillFederation.receive([{
      fingerprint: 'abcdef12:seed',
      aggregatedFrom: SKILL_MIN_AGGREGATE_SOURCES,
      slotStats: { dx: { median: 0.35, iqr: 0.05 }, dy: { median: 0.3, iqr: 0.1 } },
      reliability: 0.85,
      useCount: 12,
    }], { rng: () => 0.99, trust: 1, now: () => 1000 });
    assert.ok(rep.injected >= 0, '接收绝不抛');
    assert.equal(calls, 1, `端口求值次数（旧律 2）：${calls}`);
    // 显式注入 localSkillCount 时零端口读取（既有优先律不变）
    calls = 0;
    skillFederation.receive([{
      fingerprint: 'abcdef12:seed2',
      aggregatedFrom: SKILL_MIN_AGGREGATE_SOURCES,
      slotStats: { dx: { median: 0.35, iqr: 0.05 }, dy: { median: 0.3, iqr: 0.1 } },
      reliability: 0.85,
      useCount: 12,
    }], { rng: () => 0.99, trust: 1, now: () => 1000, localSkillCount: 2 });
    assert.equal(calls, 0);
  } finally {
    skillFederation.reset();
  }
});

// ─── P2-13 telemetry：restore 守键域上界 ───

test('P2-13: restore() 恢复的计数器守 COUNTER_KEY_CAP —— 脏档超帽 FIFO 淘汰并记 evicted；帽内往返无损', async () => {
  const { Telemetry } = await import('../src/telemetry.ts');
  const t = new Telemetry();
  const dirty = Array.from({ length: 300 }, (_, i) => ({ counter: `k${String(i).padStart(3, '0')}`, hits: 1, misses: 0 }));
  t.restore({ counters: dirty });
  const snap = t.snapshot();
  const kd = snap.key_domain;
  assert.ok(kd.counters <= kd.counters_cap, `恢复后键域 ${kd.counters} ≤ 帽 ${kd.counters_cap}（旧律：直写 Map.set 绕过 LRU 上界）`);
  assert.equal(kd.counters, kd.counters_cap);
  assert.equal(kd.counters_evicted, 300 - kd.counters_cap, '淘汰计数入账（与 note() 同律）');
  assert.deepEqual(
    snap.counters.map((c: { counter: string }) => c.counter).slice(-2),
    ['k298', 'k299'],
    '保留的是最新键（FIFO 淘汰最老）',
  );
  // 帽内往返：dump → restore 逐键无损
  const u = new Telemetry();
  u.configure(true);
  for (let i = 0; i < 100; i++) u.note(`c${i}`, i % 2 === 0);
  const dump = u.dump();
  const v = new Telemetry();
  v.restore(dump);
  assert.equal(v.snapshot().counters.length, 100);
  assert.equal(v.snapshot().key_domain.counters_evicted, 0);
});

// ─── P2-14 clickMouse：能力域预检门携目标提示 ───

test('P2-14: 绑定令牌的能力域执法不再被裸 validate 短路 —— 预检门携坐标级 targetHint（与 beginAttempt 同形状）', async () => {
  const { approval, resetApproval } = await import('../src/approval.ts');
  const { setConfirmCodeChannel } = await import('../src/approval.security.ts');
  resetApproval();
  const sink: Array<{ token: string; confirmCode: string }> = [];
  setConfirmCodeChannel(d => { sink.push({ ...d }); });
  try {
    // 既有执法册对这一对的对照：绑定令牌（域 = 仅确认对话框区域）
    const target = { tool: 'click_mouse', x: 0.5, y: 0.5, target_description: '发送' };
    const minted = approval.mintBoundToken('点发送', {
      target,
      scope: { region: { x: 0.3, y: 0.3, width: 0.4, height: 0.3 } },
    });
    assert.equal(minted.ok, true);
    approval.grantDetailed(minted.ok ? minted.pa.token : '', true, { confirmCode: sink[0]!.confirmCode });
    const tok = minted.ok ? minted.pa.token : '';
    // 病灶机理：裸 validate 对绑定令牌恒 false（target-hint-required）⇒ 旧门的 if 整段不进
    assert.equal(approval.validate(tok), false, '裸 validate：绑定令牌 fail-closed');
    const hint = { tool: 'click_mouse', x: 0.5, y: 0.5, target_description: '发送' };
    assert.equal(approval.validate(tok, hint), true, '携提示 validate：活');
    assert.equal(approval.validateCapability(tok, { tool: 'click_mouse', x: 0.05, y: 0.05 }).ok, false,
      '域外点击的能力域判决本应拒绝 —— 旧门让它永不被调用');
  } finally {
    resetApproval();
  }
  const cm = srcOf('tools/clickMouse.ts');
  assert.match(
    cm,
    /if \(dangerous && approval_token\s+&& approval\.validate\(approval_token, \{\s*tool: 'click_mouse', x, y,/,
    '能力域预检门携带坐标级目标提示',
  );
  assert.ok(!cm.includes('approval.validate(approval_token)) {'), '裸 validate 门退役');
  // Action Spine centralizes reservation and both acceptance-consumption branches.
  // The tool must still hand the same coordinate-level hint to both lifecycle ends.
  assert.match(
    cm,
    /const approvalTargetHint = \{\s*tool: 'click_mouse' as const, x, y, surface, \.\.\.clickBinding/,
    '坐标级目标提示在 clickMouse 单源铸造',
  );
  assert.match(
    cm,
    /reserveActionAttempt\(\{[\s\S]*?targetHint: approvalTargetHint/,
    '派发预留经 Action Spine 携坐标级目标提示',
  );
  assert.match(
    cm,
    /settleActionAttemptDetailed\(\{[\s\S]*?targetHint: approvalTargetHint/,
    '验收结算经 Action Spine 携同一坐标级目标提示',
  );
  const spine = srcOf('tools/actionSpine.ts');
  assert.equal((spine.match(/redeemApprovalWithHint\(input\.token, input\.targetHint(?:, input\.escrowPlanId)?\)/g) ?? []).length, 2,
    'Action Spine 的两条验收消费分支均按预留同形状 hint 兑换');
});

// ─── P2-15 observabilityTools：置换检验吃精确计数 ───

test('P2-15: 置换检验的成败计数来自原始账（rawCounts），不再由取整成功率反推', async () => {
  const { Telemetry } = await import('../src/telemetry.ts');
  const t = new Telemetry();
  t.configure(true);
  // 3000 次调用 1 次成功：成功率取整为 0.0% ⇒ 旧推断 round(0.0%×3000)=0（与真值差 1）
  t.observe('a', 'SUCCESS', 5);
  for (let i = 0; i < 2999; i++) t.observe('a', 'FAILED', 5);
  const row = t.snapshot().tools.find(x => x.tool === 'a')!;
  const inferred = Math.round(((row.success_rate ?? 0) / 100) * row.calls);
  assert.equal(row.calls, 3000);
  assert.notEqual(inferred, 1, `夹具自检：旧推断确实近似（推断 ${inferred} ≠ 真 1）`);
  const raw = t.rawCounts().find(r => r.tool === 'a');
  assert.deepEqual(raw, { tool: 'a', calls: 3000, successes: 1 }, '原始账精确');
  const ot = srcOf('tools/observabilityTools.ts');
  assert.match(ot, /telemetry\.rawCounts\(\)/, 'get_metrics 的置换检验消费原始账');
  assert.ok(!ot.includes('Math.round(((a.success_rate ?? 0) / 100) * a.calls)'), '取整反推退役');
  assert.ok(!ot.includes('Math.round(((b.success_rate ?? 0) / 100) * b.calls)'), '取整反推退役');
});
