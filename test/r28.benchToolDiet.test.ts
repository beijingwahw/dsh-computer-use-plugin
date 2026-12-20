// test/r28.benchToolDiet.test.ts
// R28（工具面 token 经济，r27 实录立法）执法册：宿主工具面节食（diet）。
//   28b 纯函数语义 —— keep-set 法（session 类∪插件闭集∪run_code 永不摘除）、
//      roster 兜底名单法（host-shell/file/run-code 三类镜像 − run_code）、
//      probe 错误解析（宿主 unknown-name throw 文本内嵌全量 inherited 名册 ——
//      旧 `known global tools:` 与当前 `Restrictable tools:` 双格式严格解析）；
//   28a 单 agent 施食语义 —— mock 宿主实现宿主 restrict() 的**真实**校验序
//      （空 filter 抛 / run_code 抛 / 未知名抛且消息内嵌名册）：probe-parse
//      全表面摘除（含 roster 外真宿主工具 web_search 等）、probe 意外落地即
//      回收并走 roster 兜底、全量 deny 二次漂移回退 roster、通道缺席诚实降级、
//      **全故障臂绝不抛**（agent/created 是 serial 分发：listener 抛 = 否决
//      agent 发布 —— 炸掉宿主一切会话创建，灾难臂在此锁死）；
//   28w 接线语义 —— 缺省关零行为（ctx.on 零调用）、开 ⇒ agent/created 监听
//      + per-agent 施食、listener 全病态载荷不逃逸异常；
//   28d 接线说明书在册（源级正则）+ config 声明缺省关。
// 全离线确定性：mock 宿主 / 无网络 / 无真实注册。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  PLUGIN_TOOL_ALLOWLIST, HOST_TOOL_CLASS_MIRROR, HOST_SESSION_CLASS_TOOLS,
  benchToolVerdict, applyBenchToolDietToAgent, wireBenchToolDiet,
  benchDietDenyNames, benchDietRosterDenyNames, parseKnownGlobalTools,
} from '../src/guards/hostToolPolicy.ts';
import type { Config } from '../src/config.ts';

// ─── 测试基建：mock 宿主 agent ctx（restrict() 语义逐字锚自 asar 源码） ───

/** mock 的全表面快照形态：当前仍生效的 restriction 名集（断言 probe 被回收用）。 */
interface RestrictCall { allow?: string[]; deny?: string[] }

function hostAgentCtx(opts: {
  globals?: string[];
  throwOnAll?: Error;
  rosterMarker?: string;
} = {}) {
  // 真实感全表面：session 类(9) + shell/file 类 + roster 外真宿主工具 + 插件工具子集。
  // roster 外的 web_search/web_fetch/skill/schedule 是 probe-parse 全表面能力的判据。
  const globals = new Set(opts.globals ?? [
    'ask_user_question', 'ask_followup_question', 'todo_write', 'task_complete',
    'job_start', 'job_output', 'job_kill', 'job_wait',
    'pwsh', 'shell', 'bash', 'powershell',
    'read', 'write', 'edit', 'multiedit', 'apply_patch', 'list_dir', 'glob', 'grep',
    'web_search', 'web_fetch', 'skill', 'schedule',
    'take_screenshot', 'click_mouse', 'zoom_inspect', 'type_text', 'read_text',
  ]);
  const calls: RestrictCall[] = [];
  const active: Set<string> = new Set(); // 当前生效的 deny 名集（disposer 可回收）
  const tools = {
    restrict(filter: { allow?: readonly string[]; deny?: readonly string[] }): () => void {
      if (opts.throwOnAll) throw opts.throwOnAll;
      // 宿主源码序（dsh-tools/src/index.ts restrict()）：
      const named = [...(filter.allow ?? []), ...(filter.deny ?? [])];
      if (named.length === 0) {
        throw new Error('tools.restrict({}) is a no-op: pass `allow` and/or `deny` (an empty filter is almost always a materialized-empty-config bug)');
      }
      if (named.includes('run_code')) {
        throw new Error('tools.restrict() cannot name reserved PTC mode presentation transport "run_code"; restrict end-capability tools instead');
      }
      const unknown = named.filter(n => !globals.has(n));
      if (unknown.length > 0) {
        const marker = opts.rosterMarker ?? 'known global tools: ';
        throw new Error(`tools.restrict() names unknown global tool${unknown.length > 1 ? 's' : ''} ${unknown.map(n => `"${n}"`).join(', ')}; ${marker}${[...globals].sort().join(', ') || '(none)'}`);
      }
      calls.push({ ...(filter.allow ? { allow: [...filter.allow] } : {}), ...(filter.deny ? { deny: [...filter.deny] } : {}) });
      if (filter.deny) for (const n of filter.deny) active.add(n);
      return () => {
        if (filter.deny) for (const n of filter.deny) active.delete(n);
      };
    },
  };
  const agent = { id: 'sess-r28-test', ctx: { tools } };
  return { agent, calls, active: () => [...active].sort() };
}

/** console 捕获（用后必须 restore）。 */
function captureConsole() {
  const logs: string[] = [];
  const ol = console.log;
  console.log = (...a: unknown[]) => { logs.push(a.map(String).join(' ')); };
  return { logs, restore() { console.log = ol; } };
}

const cfgOn = { benchToolDiet: true } as unknown as Config;
const cfgOff = { benchToolDiet: false } as unknown as Config;
const cfgUnset = {} as unknown as Config;

// ═══ 28b：纯函数语义 ═══

test('28b-①: benchDietDenyNames —— keep-set 法：session 类∪插件闭集∪run_code 永不摘除，其余全摘（去重+排序）', () => {
  const known = [
    ...HOST_SESSION_CLASS_TOOLS,            // 全保留
    ...[...PLUGIN_TOOL_ALLOWLIST].slice(0, 5), // 插件闭集子样保留
    'run_code',                             // 保留（宿主保留传输名，点名即抛）
    'bash', 'read', 'web_search', 'bash',   // 摘除（含 roster 外 web_search；重复去重）
  ];
  const deny = benchDietDenyNames(known);
  assert.deepEqual(deny, ['bash', 'read', 'web_search'], '只摘非 keep 集，去重且排序');
  for (const n of deny) {
    assert.ok(!HOST_SESSION_CLASS_TOOLS.has(n), `session 类不得摘: ${n}`);
    assert.ok(!PLUGIN_TOOL_ALLOWLIST.has(n), `插件闭集不得摘: ${n}`);
    assert.notEqual(n, 'run_code', '保留传输名不得摘');
  }
  assert.deepEqual(benchDietDenyNames([]), [], '空输入 ⇒ 空输出（total 纯函数）');
  assert.deepEqual(benchDietDenyNames([...HOST_SESSION_CLASS_TOOLS]), [], '全 keep 面 ⇒ 空摘除');
});

test('28b-②: benchDietRosterDenyNames —— host-shell∪host-file∪host-run-code 镜像 − run_code；与判决律单源一致', () => {
  const roster = benchDietRosterDenyNames();
  const expect = new Set<string>([
    ...(HOST_TOOL_CLASS_MIRROR['host-shell'] ?? []),
    ...(HOST_TOOL_CLASS_MIRROR['host-file'] ?? []),
    ...(HOST_TOOL_CLASS_MIRROR['host-run-code'] ?? []),
  ]);
  expect.delete('run_code');
  assert.deepEqual(roster, [...expect].sort(), '三类镜像展平 − run_code，排序');
  for (const n of roster) {
    assert.notEqual(n, 'run_code', '保留传输名不在兜底名单（点名即抛）');
    assert.ok(!HOST_SESSION_CLASS_TOOLS.has(n), `session 类不在兜底: ${n}`);
    assert.ok(!PLUGIN_TOOL_ALLOWLIST.has(n), `插件闭集不在兜底: ${n}`);
    // 节食（视野）与守卫（执行）单源一致：兜底名单全员 = 判决拒
    const v = benchToolVerdict(n);
    assert.equal(v.allow, false, `兜底名单 ${n} 与 benchToolVerdict 同拒（单源）`);
  }
});

test('28b-③: parseKnownGlobalTools —— 宿主 unknown-name throw 文本解析（格式逐字锚自 asar 源码）', () => {
  // 单未知名（宿主源码模板：`names unknown global tool ${…}; known global tools: ${sorted.join(', ') || '(none)'}`）
  const single = 'tools.restrict() names unknown global tool "zz_bench_diet_probe"; known global tools: apply_patch, ask_user_question, bash, read, web_search';
  assert.deepEqual(parseKnownGlobalTools(single), ['apply_patch', 'ask_user_question', 'bash', 'read', 'web_search']);
  // 复未知名（复数 s）
  const plural = 'tools.restrict() names unknown global tools "a_probe", "b_probe"; known global tools: bash, read';
  assert.deepEqual(parseKnownGlobalTools(plural), ['bash', 'read']);
  // 空名册 '(none)'
  assert.deepEqual(parseKnownGlobalTools('tools.restrict() names unknown global tool "x"; known global tools: (none)'), []);
  // 无标记 / 病态 token / 空 ⇒ null（绝不臆造）
  assert.equal(parseKnownGlobalTools('some other host error'), null);
  assert.equal(parseKnownGlobalTools('known global tools: bash, bad name with spaces'), null);
  assert.equal(parseKnownGlobalTools(''), null);
  assert.equal(parseKnownGlobalTools('known global tools: '), null);
});

test('28b-④: parseKnownGlobalTools —— 锁定宿主当前 Restrictable tools 文本同律解析', () => {
  const current = 'tools.restrict() names unknown inherited tool "zz_bench_diet_probe"; a restriction filters what this scope inherits, never what it registers itself. Restrictable tools: apply_patch, ask_user_question, bash, office_convert, read, web_search';
  assert.deepEqual(parseKnownGlobalTools(current), ['apply_patch', 'ask_user_question', 'bash', 'office_convert', 'read', 'web_search']);
  assert.deepEqual(parseKnownGlobalTools('tools.restrict() names unknown inherited tool "x"; Restrictable tools: (none)'), []);
  assert.equal(parseKnownGlobalTools('Restrictable tools: bash, bad name with spaces'), null, '病态 token 仍不臆造');
  assert.equal(parseKnownGlobalTools('Restrictable tools: '), null, '空尾仍走兜底');
});

// ═══ 28a：单 agent 施食语义（mock 宿主真实校验序） ═══

test('28a-①: probe-parse 全表面摘除 —— 一次探测 + 一次全量 deny；含 roster 外真宿主工具；probe 即时回收', () => {
  const h = hostAgentCtx();
  const out = applyBenchToolDietToAgent(h.agent);
  assert.equal(out.status, 'enforced');
  assert.equal(out.source, 'probe-parse');
  // 调用形态：第 1 拍 probe（deny 单探测名，必抛于真实宿主 ⇒ 无记录于 calls？——
  // mock 与真实宿主同律：probe 名不在 globals ⇒ throw ⇒ calls 不记。故 calls 恰 1 拍全量 deny。
  assert.equal(h.calls.length, 1, 'probe 抛于校验序（不落 calls）⇒ 恰一次全量 deny 调用');
  const deny = h.calls[0]!.deny ?? [];
  assert.deepEqual(deny, [
    'apply_patch', 'bash', 'edit', 'glob', 'grep', 'list_dir', 'multiedit',
    'powershell', 'pwsh', 'read', 'schedule', 'shell', 'skill', 'web_fetch',
    'web_search', 'write',
  ].sort(), '摘除面 = 全表面 − session − 插件 − run_code（web_search/skill/schedule 等 roster 外件全数在内）');
  for (const n of deny) {
    assert.ok(!HOST_SESSION_CLASS_TOOLS.has(n), `session 保留: ${n}`);
    assert.ok(!PLUGIN_TOOL_ALLOWLIST.has(n), `插件保留: ${n}`);
  }
  if (out.status === 'enforced') assert.deepEqual([...out.denied].sort(), [...deny].sort(), 'outcome 名单与调用一致');
});

test('28a-②: probe 意外落地（探测名在场）⇒ 立即回收 + roster 兜底逐名试探，缺席名跳过', () => {
  const h = hostAgentCtx({ globals: [
    ...HOST_SESSION_CLASS_TOOLS,
    'bash', 'read', 'grep',             // roster 内：逐名 deny 成功
    'totally_new_host_tool',            // roster 外：probe-parse 缺席时兜底不覆盖（诚实面）
    'zz_bench_diet_probe',              // 探测名在场 ⇒ probe 不抛 ⇒ 走兜底臂
    'take_screenshot',
  ] });
  const out = applyBenchToolDietToAgent(h.agent);
  assert.equal(out.status, 'enforced');
  assert.equal(out.source, 'roster-probe');
  if (out.status === 'enforced') assert.deepEqual(out.denied, ['bash', 'grep', 'read'], '兜底名单 = roster 在场三件');
  // probe restriction 被立即回收：生效集恰为兜底三件（探测名不在生效集）
  assert.deepEqual(h.active(), ['bash', 'grep', 'read'], 'probe 落地即回收，生效集 = 兜底名单');
});

test('28a-③: 全量 deny 二次抛（解析后名册漂移）⇒ 回退 roster 逐名兜底', () => {
  const h = hostAgentCtx({
    globals: ['ask_user_question', 'bash', 'read', 'take_screenshot'],
  });
  // 第 2 次起 deny 调用抛：全量 deny 臂失败 ⇒ roster 臂逐名（bash/read 成功）
  const origRestrict = h.agent.ctx.tools.restrict;
  let n = 0;
  (h.agent.ctx.tools as { restrict: typeof origRestrict }).restrict = (filter) => {
    n++;
    if (n >= 2) throw new Error('mid-flight roster drift');
    return origRestrict.call(h.agent.ctx.tools, filter);
  };
  const out = applyBenchToolDietToAgent(h.agent);
  // 第 1 拍 probe 抛（探测名不在场 ⇒ 真名册文本），第 2 拍全量 deny 抛 ⇒ 兜底臂同样被
  // 覆盖臂抛拦截（n≥2）⇒ 全员跳过 ⇒ 诚实降级
  assert.equal(out.status, 'degraded', '全臂被抛 ⇒ 诚实降级（绝不逃逸异常）');
});

test('28a-④: restrict 通道缺席 ⇒ degraded 诚实降级，绝不抛', () => {
  const cap = captureConsole();
  try {
    for (const bad of [
      undefined, null, {}, { ctx: null }, { ctx: {} }, { ctx: { tools: {} } },
      { ctx: { tools: { restrict: 'not-a-fn' } } },
    ]) {
      const out = applyBenchToolDietToAgent(bad);
      assert.equal(out.status, 'degraded', `病态 agent ${JSON.stringify(bad) ?? String(bad)} ⇒ degraded`);
      if (out.status === 'degraded') assert.equal(out.reason, 'restrict-channel-absent');
    }
  } finally { cap.restore(); }
});

test('28a-⑤: 灾难臂 —— 宿主 restrict 全故障 ⇒ degraded 且零异常逃逸（agent/created serial 分发：listener 抛 = 否决 agent 发布）', () => {
  const h = hostAgentCtx({ throwOnAll: new Error('host exploded') });
  let escaped: unknown = null;
  try {
    const out = applyBenchToolDietToAgent(h.agent);
    assert.equal(out.status, 'degraded');
    if (out.status === 'degraded') assert.equal(out.reason, 'nothing-to-deny');
  } catch (e) { escaped = e; }
  assert.equal(escaped, null, '绝不逃逸异常（炸 agent 创建 = 炸宿主一切会话）');
});

test('28a-⑥: 全表面皆 keep 面 ⇒ enforced 空摘除（无第二次 restrict 调用）', () => {
  const h = hostAgentCtx({ globals: [...HOST_SESSION_CLASS_TOOLS, 'take_screenshot', 'zoom_inspect'] });
  const out = applyBenchToolDietToAgent(h.agent);
  assert.equal(out.status, 'enforced');
  if (out.status === 'enforced') {
    assert.deepEqual(out.denied, [], '无可摘除面');
    assert.equal(out.source, 'probe-parse');
  }
  assert.equal(h.calls.length, 0, '全 keep 面 ⇒ probe 后不再发 deny（probe 自身抛于校验序不落 calls）');
});

test('28a-⑦: 接收者保全（r28b 真机实录回归锁）—— restrict 必须方法调用形态，detached 即宿主 TypeError', () => {
  // r28b 实录：detached 调用（this=undefined）⇒ 宿主内部「Cannot read properties of
  // undefined (reading 'ctx')」双 agent 双降级。本桩用 function 形态断言 this===tools：
  // detached 调用复现原故障文本 ⇒ 施食必须失败 ⇒ 回归面锁死。
  const globals = new Set(['ask_user_question', 'bash', 'read', 'take_screenshot']);
  const calls: RestrictCall[] = [];
  const tools = {
    restrict(this: unknown, filter: { allow?: readonly string[]; deny?: readonly string[] }): () => void {
      if (this !== tools) { // detached 调用（this=undefined/异物）⇒ 复现宿主原故障文本
        throw new TypeError("Cannot read properties of undefined (reading 'ctx')");
      }
      const named = [...(filter.allow ?? []), ...(filter.deny ?? [])];
      const unknown = named.filter(n => !globals.has(n));
      if (unknown.length > 0) {
        throw new Error(`tools.restrict() names unknown global tool ${unknown.map(n => `"${n}"`).join(', ')}; known global tools: ${[...globals].sort().join(', ')}`);
      }
      if (filter.deny) calls.push({ deny: [...filter.deny] });
      return () => { if (filter.deny) for (const n of filter.deny) void n; };
    },
  } as { restrict: (f: { deny: readonly string[] }) => (() => void) };
  const out = applyBenchToolDietToAgent({ id: 'sess-receiver-lock', ctx: { tools } });
  assert.equal(out.status, 'enforced', '方法调用形态 ⇒ 宿主通道畅通（接收者在位）');
  if (out.status === 'enforced') assert.deepEqual(out.denied, ['bash', 'read'], 'probe-parse 全表面摘除正常');
  assert.equal(calls.length, 1, '恰一次全量 deny');
});

test('28a-⑧: 当前宿主 Restrictable tools 格式 ⇒ probe-parse 全表面摘除（含 roster 外 office_convert/web_search）', () => {
  const h = hostAgentCtx({
    globals: ['ask_user_question', 'bash', 'read', 'office_convert', 'web_search', 'take_screenshot'],
    rosterMarker: 'Restrictable tools: ',
  });
  const out = applyBenchToolDietToAgent(h.agent);
  assert.equal(out.status, 'enforced');
  assert.equal(out.source, 'probe-parse', '当前锁定宿主格式不得静默退化成局部 roster');
  const deny = ['bash', 'office_convert', 'read', 'web_search'];
  assert.deepEqual(h.calls.map(c => c.deny ?? []), [deny], '一次全量 deny 覆盖 roster 外工具');
  assert.deepEqual(h.active(), deny, '模型可见面与 outcome 一致');
  if (out.status === 'enforced') assert.deepEqual(out.denied, deny);
});

// ═══ 28w：接线语义 ═══

test('28w-①: 缺省关 ⇒ disabled + ctx.on 零调用 + 零日志（接线后不开启 = 逐字节等价）', () => {
  for (const cfg of [cfgOff, cfgUnset]) {
    const listeners: Array<{ ev: string }> = [];
    const ctx = { on(ev: string) { listeners.push({ ev }); return () => {}; } } as any;
    const cap = captureConsole();
    try {
      const out = wireBenchToolDiet(ctx, cfg);
      assert.equal(out.status, 'disabled');
      assert.equal(listeners.length, 0, 'ctx.on 零调用');
      assert.equal(cap.logs.length, 0, '零日志');
    } finally { cap.restore(); }
  }
});

test('28w-②: 开 ⇒ agent/created 监听挂线；事件派发 ⇒ 该 agent 施食（restrict 收到全量 deny）', () => {
  const listeners = new Map<string, (payload: unknown) => unknown>();
  const ctx = { on(ev: string, fn: (payload: unknown) => unknown) { listeners.set(ev, fn); return () => listeners.delete(ev); } } as any;
  const cap = captureConsole();
  try {
    const out = wireBenchToolDiet(ctx, cfgOn);
    assert.equal(out.status, 'wired');
    assert.ok(listeners.has('agent/created'), 'agent/created 监听在挂');
    assert.equal(cap.logs.length, 1, '挂线概要一行');
    assert.match(cap.logs[0]!, /BenchToolDiet/);
    // 派发：mock agent ⇒ 全量 deny 施食
    const h = hostAgentCtx();
    listeners.get('agent/created')!({ agent: h.agent });
    assert.equal(h.calls.length, 1, 'per-agent 施食发生');
    assert.ok((h.calls[0]!.deny ?? []).includes('bash'), '宿主 shell 面被摘');
  } finally { cap.restore(); }
});

test('28w-③: listener 全病态载荷不逃逸异常（serial 分发否决面锁死）', () => {
  const listeners = new Map<string, (payload: unknown) => unknown>();
  const ctx = { on(ev: string, fn: (payload: unknown) => unknown) { listeners.set(ev, fn); return () => listeners.delete(ev); } } as any;
  wireBenchToolDiet(ctx, cfgOn);
  for (const payload of [undefined, null, {}, { agent: null }, { agent: { ctx: null } }]) {
    let escaped: unknown = null;
    try { listeners.get('agent/created')!(payload); } catch (e) { escaped = e; }
    assert.equal(escaped, null, `病态载荷 ${JSON.stringify(payload) ?? String(payload)} 不逃逸`);
  }
});

test('28w-④: 双钩幂等 —— 同一 agent 的 created 与 session-start 双到 ⇒ 施食恰一次', () => {
  const listeners = new Map<string, (payload: unknown) => unknown>();
  const ctx = { on(ev: string, fn: (payload: unknown) => unknown) { listeners.set(ev, fn); return () => listeners.delete(ev); } } as any;
  wireBenchToolDiet(ctx, cfgOn);
  assert.ok(listeners.has('agent/created'), 'agent/created 钩在挂');
  assert.ok(listeners.has('agent/session-start'), 'agent/session-start 钩在挂');
  const cap = captureConsole();
  try {
    const h = hostAgentCtx();
    listeners.get('agent/created')!({ agent: h.agent });
    listeners.get('agent/session-start')!({ agent: h.agent, source: 'fresh' });
    assert.equal(h.calls.length, 1, '双钩双到 ⇒ 全量 deny 恰一次（WeakSet 幂等）');
    // 不同 agent 对象（新会话）⇒ 各自施食
    const h2 = hostAgentCtx();
    listeners.get('agent/session-start')!({ agent: h2.agent, source: 'fresh' });
    assert.equal(h2.calls.length, 1, '新 agent 正常施食');
  } finally { cap.restore(); }
});

// ═══ 28d：接线说明书在册（源级正则）+ config 声明缺省关 ═══

test('28d-①: src/index.ts 挂线在册（applyBenchDiscipline 之后）', () => {
  const src = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8');
  const iDisc = src.indexOf('applyBenchDiscipline(ctx, config);');
  const iDiet = src.indexOf('wireBenchToolDiet(ctx, config);');
  assert.ok(iDisc >= 0, 'applyBenchDiscipline 挂线在册');
  assert.ok(iDiet > iDisc, 'wireBenchToolDiet 挂线在册且居其后');
});

test('28d-②: config 声明 benchToolDiet 且缺省关（零回归立法面）', () => {
  const cfgSrc = readFileSync(new URL('../src/config.ts', import.meta.url), 'utf8');
  assert.match(cfgSrc, /benchToolDiet/, 'config 接口/schema 声明在场');
  const m = cfgSrc.match(/benchToolDiet:\s*Schema\.boolean\(\)\.default\(false\)/);
  assert.ok(m, 'schema 缺省 false（不开启 = 零行为）');
});
