// test/epochT.test.ts
// T 纪元（开天辟地第四击）：对称与传播 —— 四件 + 一项认证。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// ─── T-1 行为层：量化相似签名（抖动循环不再逃逸）───
// W6R-A9 修订：签名网格 0.01 → 0.001 收紧（微调不再 collapsing 同签逃逸），
// 并新增轨迹级粗网格（0.05）近参数判等 —— 两者协作：细网格管原样重试，
// 粗网格管微调循环。

test('T-1: 量化签名 —— 亚毫厘抖动同签；毫厘微调异签；结构差异异签', async () => {
  const src = readFileSync(new URL('../src/guards/repeatActionGuard.ts', import.meta.url), 'utf8');
  assert.ok(src.includes('Math.round(v * gridRecip) / gridRecip'), '网格量化器在场（W6R-A9 参数化）');
  assert.ok(src.includes('const SIGNATURE_GRID = 1000'), '签名网格 0.001（旧 0.01 收紧十倍）');
  assert.ok(src.includes('const TRAJECTORY_GRID = 20'), '轨迹级粗网格 0.05 在场');
  // 原子验证：量化函数行为（与源内 quantizedSig 同式）
  const quant = (args: unknown, gridRecip: number) => JSON.stringify(args, (_k, v) =>
    typeof v === 'number' && Number.isFinite(v) ? Math.round(v * gridRecip) / gridRecip : v);
  assert.equal(quant({ x: 0.5004, y: 0.5 }, 1000), quant({ x: 0.5, y: 0.5002 }, 1000), '半格内抖动同签（同一意图）');
  assert.notEqual(quant({ x: 0.501, y: 0.5 }, 1000), quant({ x: 0.5, y: 0.5 }, 1000), '毫厘微调异签（不再与原样重试同签逃逸）');
  assert.notEqual(quant({ x: 0.5, y: 0.5 }, 1000), quant({ x: 0.62, y: 0.5 }, 1000), '真实位移异签');
  assert.notEqual(quant({ x: 0.5 }, 1000), quant({ x: 0.5, text: 'a' }, 1000), '结构差异异签');
  // 轨迹级粗网格：同控件级微调近参数同桶；跨控件位移异桶
  assert.equal(quant({ x: 0.52 }, 20), quant({ x: 0.5 }, 20), '微调重试（≤半粗格）轨迹尺度同桶');
  assert.notEqual(quant({ x: 0.62 }, 20), quant({ x: 0.5 }, 20), '跨控件换目标异桶');
});

// ─── T-2 认证：期望词表对称半边已在（不造轮子）───

test('T-2: 期望物理词表对称性认证 —— appear/vanish、expand/collapse、up/down 成对', async () => {
  const src = readFileSync(new URL('../src/intent.ts', import.meta.url), 'utf8');
  for (const pair of [['toggle_on', 'toggle_off'], ['menu_expand', 'menu_collapse'],
    ['scroll_content_up', 'scroll_content_down'], ['text_appear', 'text_vanish']]) {
    assert.ok(src.includes(`'${pair[0]}'`) && src.includes(`'${pair[1]}'`), `${pair[0]}/${pair[1]} 对称在册`);
  }
});

// ─── T-3 通道层：同链去重（coalescing）───

test('T-3: 判决通道 —— 同 chainId 重复回执合并（保留最新）', async () => {
  const src = readFileSync(new URL('../src/doctorChannel.ts', import.meta.url), 'utf8');
  // Δ 纪元（审计#2）：原实现 filter(p => p.chainId !== p.chainId).concat(p) 自比恒 false
  // 且未赋值回——去重从未生效。融合（T-3 × 本地 Δ 纯函数提取）：活实现已从内联
  // findIndex+splice 重构为纯函数 coalesceEnqueue（filter 同链取代 + concat 最新；
  // epochDelta 行为册另钉）—— 执法点地址随迁，立法（同链合并保留最新）逐字不变。
  assert.ok(src.includes('coalesceEnqueue(pendingReceipts, p'), '同链去重执法点在场（活实现经 coalesceEnqueue 落地）');
  assert.ok(src.includes('queue.filter(q => q.chainId !== receipt.chainId).concat(receipt)'), '同链旧回执被最新取代（纯函数本体）');
  assert.ok(!src.includes('p.chainId !== p.chainId'), '死代码自比去重已退役');
});

// ─── T-4 服务层：全抖动指数退避 ───

test('T-4: 全抖动退避 —— uniform(0, cap) 取代定值（惊群解相关）', async () => {
  const src = readFileSync(new URL('../src/physicalExecution/serviceManager.ts', import.meta.url), 'utf8');
  assert.ok(src.includes('Math.random() * cap'), '全抖动公式在场');
  assert.ok(!/setTimeout\(r, backoff\);\s*\n\s*\/\/ 指数退避 50ms/.test(src), '定值退避已退役');
});

// ─── T-5 证据层：反事实效应量传播 ───

test('T-5: what_if 决策点 —— 路线率（Laplace）+ 最优对照的 Cohen h', async () => {
  const { journal } = await import('../src/journal.ts');
  journal.reset();
  const scene = '#12 dHash=' + 'ab'.repeat(32);
  // 同场景：本路线（type_text）连败 ×3；异路线（click_mouse）连胜 ×3
  for (let i = 0; i < 3; i++) {
    await journal.append({ ts: Date.now(), tool: 'type_text', args: { text: 'hi' }, status: 'FAILED', effect_detected: false, observe: scene });
    await journal.append({ ts: Date.now(), tool: 'click_mouse', args: { x: 0.5, y: 0.5 }, status: 'SUCCESS', effect_detected: true, observe: scene });
  }
  const dps = journal.findDecisionPoints({});
  const typeDp = dps.find(d => d.entry.tool === 'type_text')!;
  assert.ok(typeDp, '决策点在场');
  const alt = typeDp.alternatives.find(a => a.action.startsWith('click_mouse'))!;
  assert.ok(alt.routeRate !== undefined && alt.routeRate > 0.7, `异路线率（Laplace）≈ 4/5=0.8：${alt.routeRate}`);
  assert.equal(alt.routeN, 3, '路线样本数');
  assert.ok(typeDp.effectH != null && typeDp.effectH! > 0.5, `最优对照效应量 |h|>0.5（中效应以上）：${typeDp.effectH}`);
  // T-5 机读面保真：what_if 工具面须携同一量化 —— effectH 此前从所有通道整体丢弃、
  // routeRate/routeN 仅四舍五入百分比存活于 evidence prose ⇒ 量化特征的机读面却是定性的。
  const { createWhatIfTool } = await import('../src/tools/cognitions.ts');
  type ToolLike = { execute: (a: unknown, e: unknown) => Promise<unknown> };
  const tool = createWhatIfTool() as unknown as ToolLike;
  const j = JSON.parse(String(await tool.execute({}, undefined)));
  const detail = j.state_anchor.decision_points_detail;
  assert.ok(Array.isArray(detail), 'decision_points_detail 结构化机读面在场');
  const typeDetail = detail.find((d: { tool: string }) => d.tool === 'type_text');
  assert.ok(typeDetail, 'type_text 决策点机读在场');
  assert.equal(typeDetail.effect_h, typeDp.effectH, '机读 effect_h 与 journal 同值（此前整体丢弃）');
  const altDetail = typeDetail.alternatives.find((a: { action: string }) => a.action.startsWith('click_mouse'));
  assert.equal(altDetail.route_rate, alt.routeRate, '机读 route_rate 与 journal 同值（3 位小数，非四舍五入百分比）');
  assert.equal(altDetail.route_n, alt.routeN, '机读 route_n 与 journal 同值');
  assert.ok(typeof j.analysis === 'string' && j.analysis.includes('click_mouse'), 'prose analysis 照旧在场（人读面零回归）');
  journal.reset();
});
