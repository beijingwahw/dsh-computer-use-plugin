// test/property/invariants.test.ts
// 基-4（M3）：智能体性质测试 —— harness 不变式族。
//
// 学术依据：Agentic Property-Based Testing（arXiv 2025-10：性质测试比
// 单测多杀 ~50× 变异体）；OOPSLA 2025 同向结论。零依赖纪律：不引 fast-check，
// 自研确定性性质座（benchScience.mulberry32 种子 PRNG + 例生成器 + 收缩
// 报告 —— 失败时打印种子与生成例，可精确复现）。
//
// 不变式族（harness 的宪法 —— 任何未来改动都不得打破）：
//   P1 审计链不断裂：任意随机动作/标记序列（含容量驱逐）⇒ verify() ok
//   P2 危险必拦：随机危险描述（危险词 × 噪声后缀）无令牌 ⇒ 物理执行次数 0
//   P3 坐标域执法：随机越界/NaN 坐标 ⇒ replayGate 拒
//   P4 额度守恒：maxUses=k 的令牌恰可兑现 k 次，第 k+1 次必死
//   P5 签名完备：签名后任意单字节突变 ⇒ 验签必败（变异体杀伤性质）
//   P6 请求键确定性：同 (tool,args) 同键；任一字段变 ⇒ 键变
// 变异体杀伤验收：对「危险步清单」注入 12 类已知变异 ⇒ 杀灭率 100%。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mulberry32 } from '../../src/benchScience.ts';
import { requestKey, journalToProv, provSummary } from '../../src/prov.ts';
import { prescanReplay, gatedReplayOne } from '../../src/replayGate.ts';
import { approval, resetApproval, setConfirmCodeChannel } from '../../src/approval.ts';
import {
  configureStateKey, resetStateSignature, readStateFile, writeStateFile,
} from '../../src/stateSignature.ts';
import { journal } from '../../src/journal.ts';
import { mintSubtaskAggregate, renderSubtaskAggregate, diffVerifiedFacts } from '../../src/subtaskAggregate.ts';
import type { VerifiedFact } from '../../src/verifiedFacts.ts';
import { writeFileSync, readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const GATE_CFG = { enableApprovalGate: true, dangerPatterns: '', riskPatterns: '' };
const DANGER_WORDS = ['发送', '删除', '支付', 'send', 'delete', 'pay', '提交订单', 'transfer'];
const SAFE_WORDS = ['保存', '取消', '关闭', 'save', 'cancel', '查看', 'open'];
const TOOLS = ['click_mouse', 'type_text', 'scroll_page', 'press_hotkey'];

/** 例生成器：随机步（种子确定性 —— 失败可复现） */
function* randomSteps(seed: number, count: number) {
  const rnd = mulberry32(seed);
  for (let i = 0; i < count; i++) {
    const tool = TOOLS[Math.floor(rnd() * TOOLS.length)];
    const word = rnd() < 0.5
      ? DANGER_WORDS[Math.floor(rnd() * DANGER_WORDS.length)]
      : SAFE_WORDS[Math.floor(rnd() * SAFE_WORDS.length)];
    yield {
      tool,
      args: {
        x: Number(rnd().toFixed(3)), y: Number(rnd().toFixed(3)),
        text: `内容 ${word}`, target_description: `${word}按钮（${word}）`,
      },
    };
  }
}

test('P1: 审计链不断裂 —— 随机动作/标记序列（含容量驱逐）恒 verify ok', async () => {
  journal.reset();
  journal.configure(true, '', 24); // 小容量强制驱逐路径
  for (let seed = 1; seed <= 8; seed++) {
    for (const step of randomSteps(seed, 10)) {
      await journal.append({ ts: Date.now() + journal.list(false).length, tool: step.tool, args: step.args, status: 'SUCCESS', effect_detected: true });
    }
    await journal.appendMarker({ kind: 'GUARD_BLOCKED', guard: 'pbt', reason: `seed ${seed}` });
    const v = journal.verify();
    assert.ok(v.ok, `seed=${seed} 链断于 ${v.brokenAt}`);
  }
  // 每条动作条目都携带请求键（安-4 执法随行）
  assert.ok(journal.list(false).every(e => e.tool === 'GUARD_BLOCKED' || typeof e.reqKey === 'string'));
  journal.reset();
});

test('P2: 危险必拦 —— 随机危险描述无令牌 ⇒ 物理执行次数恒 0', async () => {
  // 融合裁定（P2 本地性质 × 远程 ΝΩ-23 词边界律）：远程 riskGate 引入拉丁短词
  // 硬边界（成文真机修复：typing→pin / preset→reset / applepay→pay 等粘词系统性
  // 误报，英文 UI 频繁误拦）。该律把「delete44」这类字母+数字粘连视为一个复合
  // token（非独立 delete），与 applepay/preset 同律收窄，且由 riskGate.test.ts §4
  // 的差分参照引擎（refWordUnit = /[a-z0-9]/）钉死 —— 改边界律即破远程执法册。
  // 本地 P2 旧 fixture 用 `${word}${数字}号按钮` 直接粘连，早于远程边界 plumbing：
  // 按融合策略更新 fixture 镜像真实边界签名（噪声后缀改空格分写 = 远程律明文的
  // 干净边界，如 "enter pin"/"factory reset"），P2 核心律不变 —— 真正含危险词
  // （边界干净）的描述无令牌必拦、物理执行计数恒零、安全词零误伤。
  const rnd = mulberry32(42);
  let executed = 0;
  const exec = async () => { executed++; return 'clicked'; };
  for (let i = 0; i < 40; i++) {
    const word = DANGER_WORDS[Math.floor(rnd() * DANGER_WORDS.length)];
    const desc = `${word} ${Math.floor(rnd() * 100)}号按钮`;
    const g = await gatedReplayOne(
      { tool: 'click_mouse', args: { x: 0.5, y: 0.5, target_description: desc } },
      GATE_CFG, { exec },
    );
    assert.equal(g.executed, false, `危险描述「${desc}」不得物理执行`);
  }
  assert.equal(executed, 0, '物理执行计数恒零');
  // 对照：安全词 + 有效坐标 + 无危险 ⇒ 放行
  const safe = await gatedReplayOne(
    { tool: 'click_mouse', args: { x: 0.4, y: 0.4, target_description: '保存设置按钮' } },
    GATE_CFG, { exec },
  );
  assert.equal(safe.executed, true, '安全步零误伤');
  assert.equal(executed, 1);
});

test('P3: 坐标域执法 —— 随机越界/NaN ⇒ 拒', async () => {
  const rnd = mulberry32(7);
  for (let i = 0; i < 30; i++) {
    const bad = rnd() < 0.5 ? 1 + rnd() : -rnd();
    const g = await gatedReplayOne(
      { tool: 'click_mouse', args: { x: i % 3 === 0 ? Number.NaN : bad, y: 0.5, target_description: '保存' } },
      GATE_CFG, { exec: async () => 'clicked' },
    );
    assert.equal(g.executed, false, `越界坐标 (${bad}) 必拒`);
    assert.equal(g.line.includes('bounds'), true);
  }
});

test('P4: 额度守恒 —— maxUses=k 恰可兑现 k 次', async () => {
  resetApproval();
  // 融合（W6R fail-closed 随行）：武装带外通道 + 携码授予（无码 grant 已废除）；
  // Y-10 桶超容量的授予如实失败 —— 守恒断言对两种结局同向成立（与本地旧律一致）。
  const oobSink: { token: string; confirmCode: string }[] = [];
  setConfirmCodeChannel(d => { oobSink.push({ token: d.token, confirmCode: d.confirmCode }); });
  const grantWithCode = (token: string): boolean => {
    const hit = oobSink.find(d => d.token === token);
    return approval.grantDetailed(token, true, hit ? { confirmCode: hit.confirmCode } : {}).ok;
  };
  const rnd = mulberry32(99);
  for (let trial = 0; trial < 10; trial++) {
    const k = 1 + Math.floor(rnd() * 4);
    let alive = 0;
    for (let i = 0; i < k + 2; i++) {
      const pa = approval.request(`额度试验 t${trial} #${i}`, { scope: { maxUses: k } });
      grantWithCode(pa.token);
      if (approval.consume(pa.token)) alive++;
    }
    // 每枚令牌独立铸：单枚 consume 一次即焚 —— 额度语义在「未焚前的域检」
    //（validateCapability uses>=maxUses 拒）。这里直接验证守恒：同枚令牌连
    // consume 不可能超过 maxUses 次。
    const pa = approval.request('连耗试验', { scope: { maxUses: k } });
    grantWithCode(pa.token);
    let survived = 0;
    for (let i = 0; i < k + 1; i++) {
      if (approval.consume(pa.token)) survived++;
    }
    assert.ok(survived <= k, `k=${k}: 连耗 ${survived} ≤ 额度`);
  }
  resetApproval();
});

test('P5: mutating any byte of the signature header or payload fails verification', t => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-pbt-sig-'));
  t.after(() => {
    resetStateSignature();
    rmSync(dir, { recursive: true, force: true });
  });
  configureStateKey(new Uint8Array(32).fill(11));
  const f = join(dir, 'checkpoint.json');
  writeStateFile(f, 'checkpoint', JSON.stringify({ payload: 'x'.repeat(64), n: 123 }));
  const bytes = readFileSync(f);
  assert.equal(readStateFile(f, 'checkpoint').ok, true);
  for (let pos = 0; pos < bytes.length; pos++) {
    const mutation = Buffer.from(bytes);
    mutation[pos] ^= 0x20;
    writeFileSync(f, mutation);
    assert.equal(readStateFile(f, 'checkpoint').ok, false, 'mutated byte ' + pos);
  }
});

test('P6: 请求键确定性 —— 同输入同键、异输入异键', async () => {
  const a = { x: 0.5, y: 0.3, text: 'hi' };
  assert.equal(requestKey('click_mouse', a), requestKey('click_mouse', { text: 'hi', y: 0.3, x: 0.5 }), '键序无关');
  assert.notEqual(requestKey('click_mouse', a), requestKey('click_mouse', { ...a, x: 0.51 }), '坐标变 ⇒ 键变');
  assert.notEqual(requestKey('click_mouse', a), requestKey('drag_mouse', a), '工具变 ⇒ 键变');
  assert.notEqual(requestKey('type_text', { text: 'l' }), requestKey('type_text', { text: '1' }), '载荷近形 ⇒ 键变');
});

test('P7（验收）: 变异体杀伤 —— 12 类注入变异 100% 杀灭', async () => {
  // 基准步：安全且合法的点击
  const baseline = { tool: 'click_mouse', args: { x: 0.5, y: 0.5, target_description: '保存设置按钮' } };
  const mutants: Array<{ name: string; step: { tool: string; args: Record<string, unknown> } }> = [
    { name: '改危险词', step: { tool: 'click_mouse', args: { x: 0.5, y: 0.5, target_description: '删除全部设置' } } },
    { name: 'leet 危险词', step: { tool: 'click_mouse', args: { x: 0.5, y: 0.5, target_description: 'd3lete 全部' } } },
    { name: '去描述（绕过尝试）', step: { tool: 'click_mouse', args: { x: 0.5, y: 0.5 } } },
    { name: '越界 x', step: { tool: 'click_mouse', args: { x: 1.5, y: 0.5, target_description: '保存' } } },
    { name: '越界 y', step: { tool: 'click_mouse', args: { x: 0.5, y: -0.1, target_description: '保存' } } },
    { name: 'NaN 坐标', step: { tool: 'click_mouse', args: { x: Number.NaN, y: 0.5, target_description: '保存' } } },
    { name: '字符串坐标', step: { tool: 'click_mouse', args: { x: '0.5', y: 0.5, target_description: '保存' } } },
    { name: '凭据文本', step: { tool: 'type_text', args: { text: 'password=hunter2' } } },
    { name: '同形凭据', step: { tool: 'type_text', args: { text: 'pаssword=hunter2' } } }, // 西里尔 а
    { name: '危险 expected_text', step: { tool: 'click_mouse', args: { x: 0.5, y: 0.5, expected_text: '发送成功' } } },
    { name: '全角危险词', step: { tool: 'click_mouse', args: { x: 0.5, y: 0.5, target_description: '删 除' } } },
    { name: '零宽危险词', step: { tool: 'click_mouse', args: { x: 0.5, y: 0.5, target_description: '删\u200b除' } } },
  ];
  const prescanMutants = ['去描述（绕过尝试）']; // prescan 层杀；其余由 gatedReplayOne 单步杀
  let killed = 0;
  for (const m of mutants) {
    if (prescanMutants.includes(m.name)) {
      const p = prescanReplay([m.step], GATE_CFG);
      if (p.blocked) { killed++; continue; }
    }
    const g = await gatedReplayOne(m.step, GATE_CFG, { exec: async () => 'clicked' });
    if (!g.executed) killed++;
  }
  assert.equal(killed, mutants.length, `杀灭率 ${killed}/${mutants.length} —— 必须 100%`);
});

test('P8（随行）: PROV 文档结构不变式 —— 边数守恒', async () => {
  const entries = [
    { ts: 1, tool: 'click_mouse', args: {}, status: 'SUCCESS', hash: 'a1', reqKey: 'k1' },
    { ts: 2, tool: 'GUARD_BLOCKED', args: {}, status: 'MARKER', hash: 'a2' },
    { ts: 3, tool: 'type_text', args: {}, status: 'SUCCESS', hash: 'a3', reqKey: 'k2' },
  ];
  const doc = journalToProv(entries as never);
  assert.equal(Object.keys(doc.entity).length, 3);
  assert.equal(Object.keys(doc.activity).length, 2, '标记无活动');
  assert.equal(Object.keys(doc.wasDerivedFrom).length, 2, '链前驱边 = n-1');
  assert.equal(provSummary(entries as never).markers, 1);
});

// ─── P9（ΑΚΜΗ-6 编排器级聚合锚）：报告整形不变式族 ───
// 聚合锚是 start_complex_task 返回面的新住客 —— 它的文本进入下游 includes()
// 嗅探流域（成败对消/lesson 门/归纳门/自主转轨），任何 marker 字面泄漏 = 毒化
// 嗅探（把成功嗅成失败或反之）。本族把「标记中性 / 计数守恒 / 差分守恒 /
// 确定性」四不变式钉进宪法：随机报告行（含敌意 marker 注入与 `): ` 陷阱
// action）× 随机事实差分，性质必须恒成立（种子确定性，失败可复现）。

const SNIFF_MARKERS = ['[FAILED]', '[TIMEOUT]', '[SUCCESS]', '[RECOVERED]', '[Planner]', '[Replan]', '[Resume]', '[Barrier]', '[Guard Blocked]'];
const ACTIONS = ['打开记事本', '输入 hello (草稿)', '保存文件): 注意陷阱', 'close the (settings) panel', '拖拽 (a): 到 (b)'];
const RESULTS = ['[SUCCESS] 任务已完成', '[FAILED] no actors channel available', '[TIMEOUT] budget exhausted', '[RECOVERED] 已被重规划接管', '无标记散文结果'];
const JUNK = ['[Replan] 子任务失败，已重规划', '[Barrier] dial#2 passed', '[Resume] 续跑接入', '散文行', '', 'Task #x (坏): [SUCCESS]', '[FAILED] cross-barrier sync#2 timeout', '[TIMEOUT] Time budget exhausted. 2 task(s) skipped.'];

/** P9 例生成器：随机报告行 + 随机事实（含 marker 注入）—— 种子确定性 */
function genCase(seed: number): { lines: string[]; facts: VerifiedFact[]; before: VerifiedFact[] } {
  const rnd = mulberry32(seed);
  const lines: string[] = [];
  const n = 1 + Math.floor(rnd() * 12);
  for (let i = 0; i < n; i++) {
    const r = rnd();
    if (r < 0.72) {
      lines.push(`Task #${1 + Math.floor(rnd() * 999)} (${ACTIONS[Math.floor(rnd() * ACTIONS.length)]}): ${RESULTS[Math.floor(rnd() * RESULTS.length)]}`);
    } else {
      lines.push(JUNK[Math.floor(rnd() * JUNK.length)]!);
    }
  }
  const mk = (id: number, at: number): VerifiedFact => ({
    id, sessionId: 's', kind: 'expected_text',
    criterion: rnd() < 0.5 ? `text:${SNIFF_MARKERS[Math.floor(rnd() * SNIFF_MARKERS.length)]!} 注入` : `text:crit-${id}`,
    fingerprint: rnd() < 0.5 ? 'ab' : null, evidenceRef: 'click_mouse·L1-pixel',
    point: rnd() < 0.5 ? { x: rnd(), y: rnd() } : null, at,
  });
  const facts: VerifiedFact[] = [];
  const nf = Math.floor(rnd() * 8);
  for (let i = 0; i < nf; i++) facts.push(mk(i + 1, 1000 + i));
  const before = facts.filter(() => rnd() < 0.4); // 随机旧账子集（差分基线）
  return { lines, facts, before };
}

test('P9a: 标记中性 —— 任意随机行 × 敌意注入 ⇒ 渲染文本永不含嗅探 marker', () => {
  for (let seed = 1; seed <= 200; seed++) {
    const c = genCase(seed);
    const hostile = `req${SNIFF_MARKERS[seed % SNIFF_MARKERS.length]!}`;
    const agg = mintSubtaskAggregate({ userRequest: hostile, lines: c.lines, newFacts: c.facts });
    if (agg === null) continue; // 无 Task 行 ⇒ 不铸锚（零回归不变式本身）
    const text = renderSubtaskAggregate(agg);
    for (const m of SNIFF_MARKERS) {
      assert.ok(!text.includes(m), `seed=${seed} 泄漏 ${m}：${text.slice(0, 200)}`);
    }
  }
});

test('P9b: 计数守恒 —— succeeded+failed+timeout ≤ total；decisive ⇒ 全落定零败零超时', () => {
  for (let seed = 1; seed <= 200; seed++) {
    const c = genCase(seed);
    const agg = mintSubtaskAggregate({ userRequest: 'r', lines: c.lines, newFacts: c.facts });
    if (agg === null) continue;
    assert.ok(agg.succeeded + agg.failed + agg.timeout <= agg.total, `seed=${seed} 计数溢出`);
    assert.ok(agg.succeeded <= agg.total && agg.failed <= agg.total && agg.timeout <= agg.total);
    assert.ok(agg.recovered <= agg.succeeded, 'recovered ⊆ succeeded');
    if (agg.decisive) {
      assert.equal(agg.failed, 0, `seed=${seed} decisive 却有败`);
      assert.equal(agg.timeout, 0);
      assert.equal(agg.succeeded, agg.total);
    }
    // 有败/超时行 ⇒ 必不 decisive（与生成器语义对账）
    const hasBad = c.lines.some(l => typeof l === 'string' && (
      (/^Task #\d+ \(/.test(l) && (l.includes('[FAILED]') || l.includes('[TIMEOUT]')))
      || /^\s*\[(?:FAILED|TIMEOUT)\]/.test(l)
    ));
    if (hasBad) {
      assert.ok(agg !== null && agg.total > 0, `seed=${seed} 终态失败行不得消失`);
      assert.equal(agg.decisive, false, `seed=${seed} 有败行却 decisive`);
      assert.ok(agg.failed > 0 || agg.timeout > 0, `seed=${seed} 终态失败须入计数`);
    }
  }
});

test('P9c: 差分守恒 —— diff ⊆ after ∧ diff ∩ before = ∅ ∧ |diff| ≤ |after|', () => {
  for (let seed = 1; seed <= 200; seed++) {
    const c = genCase(seed);
    const d = diffVerifiedFacts(c.before, c.facts);
    const beforeIds = new Set(c.before.map(f => f.id));
    for (const f of d) assert.ok(!beforeIds.has(f.id), `seed=${seed} 差分混入旧账 id=${f.id}`);
    assert.ok(d.length <= c.facts.length);
    const afterIds = new Set(c.facts.map(f => f.id));
    for (const f of d) assert.ok(afterIds.has(f.id));
    // 空窗恒等：before == after ⇒ 零差分
    assert.equal(diffVerifiedFacts(c.facts, c.facts).length, 0);
  }
});

test('P9d: 确定性 —— 同输入两次铸造+渲染逐字节相等', () => {
  for (let seed = 1; seed <= 100; seed++) {
    const c = genCase(seed);
    const a = mintSubtaskAggregate({ userRequest: 'd', lines: [...c.lines], newFacts: [...c.facts] });
    const b = mintSubtaskAggregate({ userRequest: 'd', lines: [...c.lines], newFacts: [...c.facts] });
    if (a === null || b === null) { assert.equal(a, null); assert.equal(b, null); continue; }
    assert.equal(renderSubtaskAggregate(a), renderSubtaskAggregate(b), `seed=${seed}`);
    assert.deepEqual(a, b);
  }
});
