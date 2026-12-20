// test/epochF.test.ts
// F 纪元（第六维·压缩认知与统计推断）回归测试 —— 六个引擎各一节，防其借尸还魂：
//   F-1 SEQUITUR 文法归纳：无损展开 / 规则效用 / 动机挖掘（压缩即学习）
//   F-2 极值理论延迟尾：GPD 矩估计恢复已知形状 / 样本不足诚实缺席
//   F-3 贝叶斯弹窗信念：Schmitt 迟滞（单帧触发 / 迟滞保持 / 双清洁退出）
//   F-4 LZ76 行为熵率：Kolmogorov 逼近（周期→低 / 多样→高）
//   F-5 Kalman 漂移滤波：非平稳跟踪（均值兼容 + 新观测主导 + 方差置信）
//   F-6 经验晶体反事实：同场景工具成功率前馈
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { sequitur, expandGrammar, expandSymbols } from '../src/sequitur.ts';
import { skillLibrary } from '../src/skillLibrary.ts';
import { fitGpdTail } from '../src/telemetry.ts';
import { telemetry } from '../src/telemetry.ts';
import { createGetMetricsTool } from '../src/tools/observabilityTools.ts';
import { SchmittPopupFilter, SprtPopupFilter, resetPopupBelief, resetPopupSprt, detectPopup } from '../src/popupDetector.ts';
import { journal, lempelZivComplexity, normalizedActionComplexity } from '../src/journal.ts';
import { swarm } from '../src/swarm.ts';

// ─── F-1：SEQUITUR 文法归纳 ───

test('F-1 无损性 + 规则效用：文法展开逐符号重建输入；一切规则引用 ≥2', () => {
  // 伪随机但确定的符号流（LCG）+ 一段重复注入
  const base: string[] = [];
  let x = 12345;
  for (let i = 0; i < 120; i++) {
    x = (1103515245 * x + 12345) % 2147483648;
    base.push(`s${x % 17}`);
  }
  const motif = ['m0', 'm1', 'm2', 'm3'];
  const seq = [...base.slice(0, 60), ...motif, ...base.slice(60), ...motif, ...motif.slice(0, 2)];
  const grammar = sequitur(seq);
  // 无损性（MDL 的前提：压缩不丢信息）
  assert.deepEqual(expandGrammar(grammar), seq);
  // 规则效用（无用规则必须被内联回消）
  for (const r of grammar.rules.values()) {
    assert.ok(r.usage >= 2, `规则 ${r.symbols.join(',')} 引用 ${r.usage} < 2 —— 效用约束被破`);
  }
});

test('F-1 重复子序列成规则：abc 出现三次 ⇒ 文法含该动机（长度 3）', () => {
  const seq = ['a', 'b', 'c', 'x', 'a', 'b', 'c', 'y', 'a', 'b', 'c'];
  const grammar = sequitur(seq);
  const motifs = [...grammar.rules.values()]
    .filter(r => r.expandedLength >= 3);
  assert.ok(motifs.length >= 1, '应归纳出 ≥3 步的规则');
  const syms = expandSymbols(grammar, motifs[0].symbols);
  assert.deepEqual(syms, ['a', 'b', 'c']);
  assert.equal(motifs[0].usage, 3, 'abc 动机被引用三次');
});

test('F-1 无结构输入 ⇒ 零规则（无重复即无文法）', () => {
  const grammar = sequitur(['q1', 'w2', 'e3', 'r4', 't5', 'y6']);
  assert.equal(grammar.rules.size, 0);
});

test('F-1 mineMotifs：日志中重复两次的序列块被挖出（跨任务动机发现）', async () => {
  journal.reset();
  skillLibrary.reset();
  skillLibrary.configure(true, '', 50);
  const block = [
    { tool: 'click_mouse', args: { x: 0.5, y: 0.5 } },
    { tool: 'type_text', args: { text: 'hi' } },
    { tool: 'scroll_page', args: { direction: 'down', amount: 3 } },
    { tool: 'press_hotkey', args: { keys: ['enter'] } },
  ];
  for (let round = 0; round < 2; round++) {
    for (const s of block) await journal.append({ ts: Date.now(), tool: s.tool, args: s.args, status: 'SUCCESS' });
  }
  const motifs = skillLibrary.mineMotifs();
  assert.ok(motifs.length >= 1, '应挖出至少一个重复动机');
  const m = motifs[0];
  // 文法归纳找的是极大重复块：整段四步轮次本身重复 ⇒ 动机 = 完整块
  assert.equal(m.steps.length, 4);
  assert.equal(m.usage, 2);
  assert.deepEqual(m.steps.map(s => s.tool), ['click_mouse', 'type_text', 'scroll_page', 'press_hotkey']);
});

// ─── F-2：极值理论延迟尾（GPD 矩估计）───

/** 确定性 GPD 样本：逆 CDF 均匀网格（无随机 —— 测试可复现） */
function gpdSamples(xi: number, sigma: number, n: number): number[] {
  return Array.from({ length: n }, (_, i) => {
    const u = (i + 0.5) / n; // (0,1) 均匀网格
    return xi === 0 ? -sigma * Math.log(u) : (sigma / xi) * (Math.pow(1 - u, -xi) - 1);
  });
}

test('F-2 GPD 矩估计：ξ=0.4 重尾样本被恢复（Pickands 渐近域内）', () => {
  const fit = fitGpdTail(gpdSamples(0.4, 10, 400));
  assert.ok(fit, '400 样本应可拟合');
  assert.ok(Math.abs(fit!.xi - 0.4) <= 0.15, `ξ 估计 ${fit!.xi} 应在 0.4±0.15`);
  assert.ok(fit!.p999 > fit!.threshold, 'p999 外推应在阈值之上（极值外推本职）');
});

test('F-2 GPD 矩估计：指数尾（ξ=0）被识别为轻尾', () => {
  const fit = fitGpdTail(gpdSamples(0, 5, 400));
  assert.ok(fit);
  assert.ok(Math.abs(fit!.xi) <= 0.25, `ξ 应近 0，实际 ${fit!.xi}`);
});

test('F-2 样本不足 ⇒ null（拒绝拟合优于谎言拟合）', () => {
  assert.equal(fitGpdTail([1, 2, 3, 4, 5]), null);
  assert.equal(fitGpdTail([]), null);
});

test('F-2 telemetry.tailReport：GPD 形状的重尾延迟池产出非空报告（消费者集成）', () => {
  telemetry.reset();
  telemetry.configure(true);
  // 90% 常规延迟 + 10% 真 GPD(ξ=0.4) 形状尖峰（矩法对非 GPD 形状会诚实拒绝 ——
  // 上位保护：均匀尖峰 k<0.5 出域 ⇒ null，不伪装拟合）
  const spikes = gpdSamples(0.4, 200, 36);
  for (let i = 0; i < 360; i++) {
    const heavy = i % 10 === 0;
    telemetry.observe('take_screenshot', 'SUCCESS',
      heavy ? 460 + spikes[i / 10] : 40 + (i % 7) * 10);
  }
  const tail = telemetry.tailReport();
  assert.ok(tail, 'GPD 形状重尾池应可拟合');
  assert.ok(tail!.xi > 0.1, `重尾池应显正 ξ，实际 ${tail!.xi}`);
});

// ─── F-2b：consistent=false 与 AD 拒绝同律（telemetry.ts:237「消费方应按不可信处理 —— 与 Anderson-Darling 拒绝同律」）───
// 洞见层此前只按 fit 降级：双估计器分歧（consistent=false）却照出 p999 建议，
// 与 fit='poor' 不同律 —— 违背 GpdTail.consistent 立法。兄弟面（metricsDashboard
// prose「估计器分歧」、get_metrics latency_tail 机读）皆申报 consistent，独洞见层忽略。
test('F-2b get_metrics 洞见：consistent=false 与 fit poor 同律 —— 分歧时 p999 建议不出手 + 分歧警告在场', async () => {
  telemetry.reset();
  journal.reset();
  telemetry.configure(true);
  // F-2 同池：真 GPD(ξ=0.4) 形状 ⇒ AD fit='ok'；MoM 重尾域收敛慢 ⇒ |Δξ|>0.1 consistent=false
  const spikes = gpdSamples(0.4, 200, 36);
  for (let i = 0; i < 360; i++) {
    telemetry.observe('take_screenshot', 'SUCCESS',
      i % 10 === 0 ? 460 + spikes[i / 10] : 40 + (i % 7) * 10);
  }
  const tail = telemetry.tailReport();
  assert.ok(tail && tail.fit === 'ok' && tail.consistent === false && tail.xi >= 0.25,
    `目标域：fit ok ∧ 分歧 ∧ 重尾（实际 ${JSON.stringify(tail && { fit: tail.fit, consistent: tail.consistent, xi: tail.xi })}）`);
  type ToolLike = { execute: (a: unknown, e: unknown) => Promise<unknown> };
  const tool = createGetMetricsTool() as unknown as ToolLike;
  const j = JSON.parse(String(await tool.execute({}, undefined)));
  // 机读面照旧全量保真（consistent 在场 —— 兄弟面零变化）
  assert.equal(j.latency_tail.consistent, false, 'latency_tail 机读面 consistent 保真');
  // 同律降级：分歧时不出手 p999 建议（与 fit poor 同 —— 不可信的外推宁可不出手）
  assert.ok(!j.insights.some((s: string) => s.includes('HEAVY LATENCY TAIL')),
    'consistent=false ⇒ HEAVY LATENCY TAIL 建议不出手（与 AD 拒绝同律）');
  // 分歧警告在场（与 TAIL ESTIMATE UNRELIABLE 同族，点名 PWM 双估计器分歧）
  assert.ok(j.insights.some((s: string) => s.includes('TAIL ESTIMATE UNRELIABLE') && s.includes('PWM')),
    'consistent=false ⇒ 分歧警告在场（消费方按不可信处理）');
});

test('F-2b 正控：consistent=true ∧ fit ok ∧ 重尾 ⇒ HEAVY LATENCY TAIL 建议照旧出手（既有消费者无感）', async () => {
  telemetry.reset();
  journal.reset();
  telemetry.configure(true);
  const spikes = gpdSamples(0.35, 200, 50);
  for (let i = 0; i < 500; i++) {
    telemetry.observe('take_screenshot', 'SUCCESS',
      i % 10 === 0 ? 460 + spikes[i / 10] : 40 + (i % 7) * 10);
  }
  const tail = telemetry.tailReport();
  assert.ok(tail && tail.fit === 'ok' && tail.consistent === true && tail.xi >= 0.25,
    `正控域：fit ok ∧ 一致 ∧ 重尾（实际 ${JSON.stringify(tail && { fit: tail.fit, consistent: tail.consistent, xi: tail.xi })}）`);
  type ToolLike = { execute: (a: unknown, e: unknown) => Promise<unknown> };
  const tool = createGetMetricsTool() as unknown as ToolLike;
  const j = JSON.parse(String(await tool.execute({}, undefined)));
  assert.ok(j.insights.some((s: string) => s.includes('HEAVY LATENCY TAIL')),
    'consistent=true ⇒ HEAVY LATENCY TAIL 建议照旧（零回归）');
});

// ─── F-3：贝叶斯弹窗信念（Schmitt 迟滞）───

test('F-3 单帧强证据立即 ON（旧行为兼容）；迟滞带内单帧噪声不翻转', () => {
  const f = new SchmittPopupFilter();
  // 单帧几何：ON（与旧逐帧布尔一致）
  let r = f.update({ geometric: true, semantic: false });
  assert.equal(r.active, true, '单帧几何证据 ⇒ 立即 ON');
  assert.ok(r.belief >= 0.6);
  // ON 态遇单帧清洁：落入迟滞带，保持 ON（传感器抖动不再震荡守卫）
  r = f.update({ geometric: false, semantic: false });
  assert.equal(r.active, true, '单帧清洁 ⇒ 迟滞保持（不翻转）');
  assert.ok(r.belief < 0.6 && r.belief > 0.35, `信念应落入迟滞带，实际 ${r.belief}`);
  // 第二帧清洁：跌破 OFF 线 ⇒ 放行
  r = f.update({ geometric: false, semantic: false });
  assert.equal(r.active, false, '双清洁帧 ⇒ 退出（真关了才放行）');
});

test('F-3 语义证据：与几何共现单帧 ON；单词命中需双帧（M6 降权律）', () => {
  const f = new SchmittPopupFilter();
  assert.equal(f.update({ geometric: false, semantic: false }).active, false);
  assert.equal(f.update({ geometric: false, semantic: false }).active, false);
  // 共现（语义+几何）：单帧 ON（最强证据不变）
  const co = new SchmittPopupFilter();
  assert.equal(co.update({ geometric: true, semantic: true }).active, true, '语义+几何共现 ⇒ 单帧 ON');
  // M6 对抗集实录：语义单词（无几何）降权 —— 单帧不足以 ON，双帧才触发
  const so = new SchmittPopupFilter();
  const r1 = so.update({ geometric: false, semantic: true });
  assert.equal(r1.active, false, `单词命中单帧信念 ${r1.belief} 不足 ON（降权 2.5 nats）`);
  const r2 = so.update({ geometric: false, semantic: true });
  assert.equal(r2.active, true, `单词命中双帧 ⇒ ON（连续弱证据累积）`);
  resetPopupBelief();
});

// ─── ΝΩ-32：popupDetector 语义通道帧复用（有 buffer ⇒ 零服务端自截）───
//
// 病灶：take_screenshot 已把 cap.buffer 传给 detectPopup，但语义 OCR 通道仍先走
// readTextAny（服务端 L2 自截一帧）—— 同一屏同一时刻的第二次截屏是纯浪费。
// 立法后：有 buffer ⇒ 帧通道（sharp 中央带裁剪 + 本地 OCR）零自截；buffer 缺席
// ⇒ 服务端 L2 旧路径零回归。全离线确定性：假 adapter（计数服务端面）+
// 假 OCR worker（textReader._setWorkerFactory_forTest 注入缝）+ 真像素帧（sharp）。

test('ΝΩ-32 F-3a: 调用方帧在场 ⇒ 词表命中（帧通道 OCR）且零自截（adapter 服务端面零调用）', async () => {
  const { default: sharp } = await import('sharp');
  const backend = await import('../src/physicalBackend.ts');
  const { _setWorkerFactory_forTest } = await import('../src/textReader.ts');

  // 服务端面计数器：take_screenshot（截屏）与 get_ui_tree（服务端自截 OCR）
  let serverShots = 0, uiTreeCalls = 0;
  backend._setAdapterForTests({
    takeScreenshot: async () => {
      serverShots++;
      return { ok: false as const, error: 'census: 不该发生服务端截屏' };
    },
    getUiTree: async () => {
      uiTreeCalls++;
      return { ok: false as const, error: 'census: 不该发生服务端自截 OCR' };
    },
  } as never);
  // 真像素帧（≥32px 才进帧通道）+ 假 OCR worker（词表命中的文本）
  const frame = await sharp(Buffer.alloc(200 * 200 * 3, 128), {
    raw: { width: 200, height: 200, channels: 3 },
  }).png().toBuffer();
  _setWorkerFactory_forTest(async () => ({
    recognize: async () => ({
      data: { text: 'We use cookies. Accept all?', words: [], lines: [] },
    }),
    terminate: async () => { /* 生命周期占位 */ },
  }) as never);
  resetPopupBelief();
  resetPopupSprt();
  try {
    const det = await detectPopup(frame, {
      enableOcr: true, popupKeywords: 'cookie,accept,更新', ocrLang: 'eng',
    }, null);
    assert.equal(det.semantic, true, '帧通道 OCR 命中词表');
    assert.ok(det.matchedKeywords.includes('cookie') && det.matchedKeywords.includes('accept'),
      `命中词随行（实际 ${JSON.stringify(det.matchedKeywords)}）`);
    assert.equal(serverShots, 0, '零服务端截屏（take_screenshot 面）');
    assert.equal(uiTreeCalls, 0, '零服务端自截 OCR（get_ui_tree 面）');
  } finally {
    backend._setAdapterForTests(null);
    _setWorkerFactory_forTest(null);
    resetPopupBelief();
    resetPopupSprt();
  }
});

test('ΝΩ-32 F-3b: 帧缺席（无帧调用方）⇒ 服务端 L2 路径零回归（getUiTree 恰一次）', async () => {
  const backend = await import('../src/physicalBackend.ts');
  let uiTreeCalls = 0;
  backend._setAdapterForTests({
    getUiTree: async () => {
      uiTreeCalls++;
      return {
        ok: true as const,
        value: {
          funnel_depth: 'l2',
          elements: [
            { source: 'L2-ocr', name: 'Accept cookies?', rect: { x: 0.2, y: 0.3, width: 0.6, height: 0.2 } },
          ],
        },
      };
    },
  } as never);
  resetPopupBelief();
  resetPopupSprt();
  try {
    const det = await detectPopup(null, {
      enableOcr: true, popupKeywords: 'cookie,accept', ocrLang: 'eng',
    }, null);
    assert.equal(det.semantic, true, '无帧路径照走服务端 L2（旧行为）');
    assert.equal(uiTreeCalls, 1, '服务端自截 OCR 恰一次（无帧专属，不重复）');
  } finally {
    backend._setAdapterForTests(null);
    resetPopupBelief();
    resetPopupSprt();
  }
});

test('ΝΩ-32 F-3c: 帧在场但 OCR 失败 ⇒ 语义证据诚实缺席（[]）且不回退自截（零自截律）', async () => {
  const { default: sharp } = await import('sharp');
  const backend = await import('../src/physicalBackend.ts');
  const { _setWorkerFactory_forTest, disposeOcr } = await import('../src/textReader.ts');

  let uiTreeCalls = 0;
  backend._setAdapterForTests({
    getUiTree: async () => {
      uiTreeCalls++;
      return { ok: false as const, error: 'census: 有帧不得回退自截' };
    },
  } as never);
  const frame = await sharp(Buffer.alloc(200 * 200 * 3, 128), {
    raw: { width: 200, height: 200, channels: 3 },
  }).png().toBuffer();
  // worker 池先清（F-3a 注入的 'eng' worker 会被 Map 缓存复用 —— 池不空则
  // 本用例的失败工厂根本不会被咨询）；帧通道 OCR 失败 ⇒ 语义缺席，不回退
  await disposeOcr();
  _setWorkerFactory_forTest(async () => {
    throw new Error('ocr offline');
  });
  resetPopupBelief();
  resetPopupSprt();
  try {
    const det = await detectPopup(frame, {
      enableOcr: true, popupKeywords: 'cookie,accept', ocrLang: 'eng',
    }, null);
    assert.equal(det.semantic, false, '语义证据诚实缺席');
    assert.deepEqual(det.matchedKeywords, []);
    assert.equal(uiTreeCalls, 0, '失败也不得回退服务端自截（零自截律）');
  } finally {
    backend._setAdapterForTests(null);
    _setWorkerFactory_forTest(null);
    resetPopupBelief();
    resetPopupSprt();
  }
});

test('ΝΩ-32 F-3d: take_screenshot 工具面 —— OCR 开启 ⇒ popupDetector 零额外截屏（cap.buffer 直通）', async () => {
  const { default: sharp } = await import('sharp');
  const { createTakeScreenshotTool } = await import('../src/tools/takeScreenshot.ts');
  const { system } = await import('../src/system.ts');
  const backend = await import('../src/physicalBackend.ts');
  const { _setWorkerFactory_forTest, disposeOcr } = await import('../src/textReader.ts');

  // 工具自身捕获走假 system（captureScreenWithOverlay）；服务端 adapter 只数
  // 「额外」截屏 —— 立法后 popupDetector 不得再产生任何一次
  let extraShots = 0, uiTreeCalls = 0;
  backend._setAdapterForTests({
    takeScreenshot: async () => {
      extraShots++;
      return { ok: false as const, error: 'census: 不该有额外服务端截屏' };
    },
    getUiTree: async () => {
      uiTreeCalls++;
      return { ok: false as const, error: 'census: 不该有服务端自截 OCR' };
    },
  } as never);

  const jpeg = await sharp(Buffer.alloc(400 * 300 * 3, 128), {
    raw: { width: 400, height: 300, channels: 3 },
  }).jpeg().toBuffer();
  const savedSystem: Record<string, unknown> = {};
  const host = system as unknown as Record<string, unknown>;
  const fakeSystem = {
    getActiveDisplay: async () => ({ name: 'Primary', x: 0, y: 0, width: 1920, height: 1080 }),
    getMousePosition: async () => ({ x: 960, y: 540 }),
    getScreenSize: async () => ({ width: 1920, height: 1080 }),
    captureScreenWithOverlay: async () => ({
      buffer: jpeg, width: 400, height: 300,
      dhash: '0011223344556677', phash: null, regionDhash: null,
      unchanged: false, frameId: null, transport: 'base64', salience: null,
    }),
  };
  for (const [k, v] of Object.entries(fakeSystem)) {
    savedSystem[k] = host[k];
    host[k] = v;
  }
  // worker 池先清（前用例的 'eng' worker 会被 Map 缓存 —— 本用例文本自证）
  await disposeOcr();
  _setWorkerFactory_forTest(async () => ({
    recognize: async () => ({
      data: { text: 'Accept cookies to continue', words: [], lines: [] },
    }),
    terminate: async () => { /* 生命周期占位 */ },
  }) as never);
  resetPopupBelief();
  resetPopupSprt();
  const tool: any = createTakeScreenshotTool({
    compressWidth: 1440, jpegQuality: 75, gridDivisions: 10,
    maxImageCount: 9, maxContextImageKb: 4096,
    enableElementIdMode: false, enableQuantumSense: false,
    enableOcr: true, popupKeywords: 'cookie,accept', ocrLang: 'eng',
    stableScreenDistance: 3,
  } as never);
  try {
    // 融合（ΝΩ-32 × M6 降权律）：语义单词无几何佐证（均匀灰帧 ⇒ 几何 false）单帧
    // 不足 ON（adv-04 实录，本册 F-3 钉）—— 双帧连续词证累积才触发。故连拍两帧：
    // 首帧词证经 cap.buffer 命中但信念未越 ON 线，次帧累积 ⇒ 弹窗态在场。零额外
    // 截屏律跨两帧不变（cap.buffer 直通，服务端 take_screenshot/get_ui_tree 面零调用）。
    // #45 生产者交叉核对（算出层先绿）：belief 后验由 SchmittPopupFilter 算出并
    // display-round（popupDetector.ts:225 Math.round(belief*1000)/1000）。新鲜滤波器
    // 喂同证据序列（均匀灰帧 ⇒ geometric=false；cookie 词证 ⇒ semantic=true；M6
    // 降权 2.5 nats/帧）复算两帧后验 —— 与工具内 'default' 会话滤波器同先验同核读。
    const producerFilter = new SchmittPopupFilter();
    const popupEv = { geometric: false, semantic: true };
    const beliefFrame1 = producerFilter.update(popupEv).belief;
    const beliefFrame2 = producerFilter.update(popupEv).belief;
    // #51 生产者交叉核对（算出层先绿）：SPRT 第二意见由 SprtPopupFilter 算出并
    // display-round（popupDetector.ts:489/492/493）。新鲜滤波器喂同证据序列复算 ——
    // 单帧语义 LLR=ln(45)≈3.807 > 上界 ln(19)≈2.944 ⇒ 首帧即判 popup（信息论最优
    // 停止，异于 Schmitt 双帧迟滞）；次帧终判锁定（SPRT 停止语义，frames 不增）。
    const producerSprt = new SprtPopupFilter();
    const sprtFrame1 = producerSprt.update(popupEv);
    const sprtFrame2 = producerSprt.update(popupEv);
    const sprtAnchor = (s: typeof sprtFrame1) => ({
      decision: s.decision, log_likelihood_ratio: s.logLikelihoodRatio,
      frames: s.frames, bounds: s.bounds,
    });
    const first = JSON.parse(String(await tool.execute({}, undefined)));
    assert.equal(first.status, 'SUCCESS', '工具面照常成功（首帧）');
    assert.equal(first.state_anchor.popup_detected, false, 'M6：单帧语义单词不足 ON（降权 2.5 nats）');
    assert.match(first.state_anchor.popup_evidence, /cookie/, '首帧语义通道已经 cap.buffer 命中词表');
    // #45：belief 机读保真 —— 「证据强度的透明面」（popupDetector.ts:105-106）此前
    // 整体丢弃于 take_screenshot 锚（只沉布尔 verdict + 定性 evidence prose）。首帧
    // verdict=false 但 belief 已在场（迟滞累积中）—— 连续后验与布尔判决正交，解释
    // R1-8「popup_detected 与 popup_evidence 表观矛盾」的证据强度（迟滞保持）。
    assert.equal(first.state_anchor.popup_belief, beliefFrame1,
      'take_screenshot 锚补齐 popup_belief（与 producer SchmittPopupFilter 同源同刻；首帧迟滞未越 ON 但后验在场）');
    // #51：SPRT 第二意见机读保真 —— 「序贯证据的连续读数」+「审计可回放」
    // （popupDetector.ts:439/443）+「消费方按需取用」（:428）此前整体丢弃：detectPopup
    // 每帧喂 SPRT（:410）却把 update() 结果丢弃（PopupDetection 无 sprt 字段），无访问器
    // 无消费面。首帧 Schmitt 未越 ON（verdict=false）而 SPRT 单帧语义即判 popup ——
    // 第二意见与工程迟滞正交，机读面不得比 producer 更不忠实（与 belief 同律）。
    assert.deepEqual(first.state_anchor.popup_sprt, sprtAnchor(sprtFrame1),
      'take_screenshot 锚补齐 popup_sprt（SPRT 第二意见与 producer SprtPopupFilter 同源同刻）');
    assert.equal(sprtFrame1.decision, 'popup',
      'SPRT 单帧语义即判 popup（Wald 上界 ln19≈2.944 < ln45≈3.807）—— 异于 Schmitt 双帧迟滞（第二意见价值）');
    const raw = String(await tool.execute({}, undefined));
    const out = JSON.parse(raw);
    assert.equal(out.status, 'SUCCESS', '工具面照常成功');
    assert.equal(out.state_anchor.popup_detected, true, '双帧词证累积 ⇒ 弹窗态在场（M6 降权律，cap.buffer 直通）');
    assert.match(out.state_anchor.popup_evidence, /cookie/, '锚点证据含命中词');
    assert.equal(out.state_anchor.popup_belief, beliefFrame2,
      '次帧 popup_belief 累积抬升（双帧词证 ⇒ 后验越 ON 线）—— 机读面不得比 producer 更不忠实');
    assert.deepEqual(out.state_anchor.popup_sprt, sprtAnchor(sprtFrame2),
      '次帧 popup_sprt 终判锁定（SPRT 停止语义：判过即停，frames 不增）—— 与 producer 同源同刻');
    assert.equal(sprtFrame2.frames, sprtFrame1.frames,
      'SPRT 终判后帧数锁定（producer 交叉核对自证：停止语义）');
    assert.ok(beliefFrame2 > beliefFrame1, 'producer 后验随词证累积单调抬升（交叉核对自证）');
    assert.equal(extraShots, 0, 'popupDetector 零额外服务端截屏（take_screenshot 面零调用）');
    assert.equal(uiTreeCalls, 0, 'popupDetector 零服务端自截 OCR（get_ui_tree 面零调用）');
  } finally {
    for (const [k, v] of Object.entries(savedSystem)) host[k] = v;
    backend._setAdapterForTests(null);
    _setWorkerFactory_forTest(null);
    resetPopupBelief();
    resetPopupSprt();
  }
});

test('Popup recovery screenshots cannot reuse the change gate while blocked', async () => {
  const { default: sharp } = await import('sharp');
  const { createTakeScreenshotTool } = await import('../src/tools/takeScreenshot.ts');
  const { system } = await import('../src/system.ts');
  const { updatePopupState, resetPopupState } = await import('../src/guards/popupGuard.ts');
  const image = await sharp({ create: { width: 200, height: 200, channels: 3, background: '#808080' } }).jpeg().toBuffer();
  const captures: Array<{ gate?: unknown }> = [];
  const host = system as unknown as Record<string, unknown>;
  const saved = new Map<string, unknown>();
  const replacement = {
    getActiveDisplay: async () => ({ name: 'Primary', x: 0, y: 0, width: 200, height: 200 }),
    getMousePosition: async () => ({ x: 100, y: 100 }),
    getScreenSize: async () => ({ width: 200, height: 200 }),
    captureScreenWithOverlay: async (opts: { gate?: unknown }) => {
      captures.push(opts);
      return { buffer: image, width: 200, height: 200, dhash: '0011223344556677',
        unchanged: false, frameId: null, transport: 'base64' };
    },
  };
  for (const [key, value] of Object.entries(replacement)) {
    saved.set(key, host[key]);
    host[key] = value;
  }
  resetPopupState();
  resetPopupBelief();
  const tool = createTakeScreenshotTool({ compressWidth: 200, jpegQuality: 75, gridDivisions: 10,
    maxImageCount: 9, maxContextImageKb: 4096, enableElementIdMode: false,
    enableQuantumSense: false, enableOcr: false, stableScreenDistance: 3 } as never);
  try {
    assert.equal(JSON.parse(String(await (tool as any).execute({ force: true }))).status, 'SUCCESS');
    updatePopupState(true);
    assert.equal(JSON.parse(String(await (tool as any).execute({}))).status, 'SUCCESS');
    assert.equal(captures.length, 2);
    assert.equal(captures[1].gate, undefined, 'An active popup needs image reassessment, not cached popup state');
  } finally {
    for (const [key, value] of saved) host[key] = value;
    resetPopupState();
    resetPopupBelief();
    resetPopupSprt();
  }
});

test('Popup semantic keywords do not match code identifiers or unrelated word fragments', async () => {
  const { default: sharp } = await import('sharp');
  const { _setWorkerFactory_forTest, disposeOcr } = await import('../src/textReader.ts');
  const frame = await sharp({ create: { width: 200, height: 200, channels: 3, background: '#808080' } }).png().toBuffer();
  let text = '';
  await disposeOcr();
  _setWorkerFactory_forTest(async () => ({
    recognize: async () => ({ data: { text, words: [], lines: [] } }),
    terminate: async () => {},
  }) as never);
  try {
    for (const [sample, expected] of [
      ['semanticConfirm confirmation preupdate update_cache unacceptable cookieStore', []],
      ['Confirm? Accept cookies. Update available.', ['confirm', 'accept', 'cookie']],
      ['确认更新', ['更新']],
    ] as const) {
      text = sample;
      const result = await detectPopup(frame, {
        enableOcr: true, popupKeywords: 'confirm,accept,cookie,update,更新',
      });
      assert.deepEqual(result.matchedKeywords, expected, sample);
    }
    resetPopupBelief();
    resetPopupSprt();
    const opts = { enableOcr: true, popupKeywords: 'confirm' };
    text = 'Confirm';
    assert.equal((await detectPopup(frame, opts, null, 'popup-A')).sprt?.decision, 'popup');
    text = 'Ordinary document';
    const otherSession = await detectPopup(frame, opts, null, 'popup-B');
    assert.equal(otherSession.sprt?.decision, null, 'SPRT must not inherit another session\'s terminal verdict');
    assert.equal(otherSession.sprt?.frames, 1);
  } finally {
    await disposeOcr();
    _setWorkerFactory_forTest(null);
    resetPopupBelief();
    resetPopupSprt();
  }
});

test('Popup OCR outage and empty recognition retain evidence instead of inventing clean frames', async () => {
  const { default: sharp } = await import('sharp');
  const { _setWorkerFactory_forTest, disposeOcr } = await import('../src/textReader.ts');
  const clean = await sharp({ create: { width: 200, height: 200, channels: 3, background: '#141414' } }).png().toBuffer();
  const panel = await sharp({ create: { width: 80, height: 80, channels: 3, background: '#f0f0f0' } }).png().toBuffer();
  const modal = await sharp(clean).composite([{ input: panel, left: 60, top: 60 }]).png().toBuffer();
  let text = 'Confirm';
  let failed = false;
  await disposeOcr();
  _setWorkerFactory_forTest(async () => ({
    recognize: async () => {
      if (failed) throw new Error('OCR unavailable');
      return { data: { text, words: [], lines: [] } };
    },
    terminate: async () => {},
  }) as never);
  resetPopupBelief();
  resetPopupSprt();
  const opts = { enableOcr: true, popupKeywords: 'confirm' };
  try {
    const positive = await detectPopup(modal, opts);
    assert.equal(positive.popup, true);
    failed = true;
    for (let i = 0; i < 8; i++) {
      const unavailable = await detectPopup(clean, opts);
      assert.equal(unavailable.popup, true, 'Recognition errors cannot clear the latch');
      assert.equal(unavailable.evidence.semantic, null);
      assert.equal(unavailable.belief, positive.belief);
    }
    failed = false;
    text = '';
    for (let i = 0; i < 3; i++) assert.equal((await detectPopup(clean, opts)).popup, true);
    text = 'Ordinary document';
    const firstNegative = await detectPopup(clean, opts);
    assert.equal(firstNegative.popup, true);
    assert.deepEqual(firstNegative.evidence, { geometric: false, semantic: false });
    assert.equal(firstNegative.sprt?.decision, null, 'Contrary observed evidence starts a new SPRT episode');
    assert.equal(firstNegative.sprt?.frames, 1);
    const secondNegative = await detectPopup(clean, opts);
    assert.equal(secondNegative.popup, false);
    assert.equal(secondNegative.sprt?.decision, 'clean');
    text = 'Confirm';
    assert.equal((await detectPopup(modal, opts)).popup, true, 'New positive evidence must still block');
  } finally {
    await disposeOcr();
    _setWorkerFactory_forTest(null);
    resetPopupBelief();
    resetPopupSprt();
  }
});

// ─── F-4：LZ76 行为熵率 ───

test('F-4 LZ76：周期流低熵率 / 多样流高熵率 / 诚实下限', () => {
  // 周期 1：400 个同符号 → 短语对数增长（≈log₂n），熵率 ≪ 1
  const periodic = normalizedActionComplexity(Array.from({ length: 400 }, () => 'a'));
  assert.ok(periodic !== null && periodic <= 0.3, `同符号熵率 ${periodic} 应 ≤0.3`);
  // 周期 2：ab 交替 → 短语翻倍增长，同样低熵
  const alt: string[] = [];
  for (let i = 0; i < 200; i++) { alt.push('a', 'b'); }
  const altRate = normalizedActionComplexity(alt);
  assert.ok(altRate !== null && altRate <= 0.35, `交替熵率 ${altRate} 应 ≤0.35`);
  // 多样流：40 个互异符号 → 与同字母表随机等复杂
  const diverse = normalizedActionComplexity(Array.from({ length: 40 }, (_, i) => `t${i}`));
  assert.ok(diverse !== null && diverse >= 0.9, `互异熵率 ${diverse} 应 ≥0.9`);
  // 诚实下限
  assert.equal(normalizedActionComplexity(['a', 'b']), null);
  assert.equal(lempelZivComplexity([]), 0);
});

test('F-4 journal.actionComplexity：交替动作日志 ⇒ 近周期签名', async () => {
  journal.reset();
  for (let i = 0; i < 400; i++) {
    await journal.append({
      ts: Date.now(), tool: i % 2 === 0 ? 'click_mouse' : 'scroll_page',
      args: i % 2 === 0 ? { x: 0.5, y: 0.5 } : { direction: 'down', amount: 3 }, status: 'SUCCESS',
    });
  }
  const c = journal.actionComplexity();
  assert.equal(c.length, 400);
  // 短语倍增签名：400 个动作只切出个位数短语（指数压缩 = 确定性行为）
  assert.ok(c.phrases <= 12, `交替行为短语数 ${c.phrases} 应个位数量级（卡死签名）`);
  assert.ok(c.normalized !== null && c.normalized <= 0.35, `交替行为熵率 ${c.normalized} 应 ≤0.35`);
});

// ─── F-5：Kalman 漂移滤波 ───

test('F-5 Kalman：双观测与均值兼容（0.05,0.07 → ≈0.06）；置信度 ∈ (0,1]', () => {
  swarm.reset();
  swarm.configure('', 300_000, 500);
  const h = '1'.repeat(64);
  swarm.observeDrift(h, 0.05, -0.03);
  swarm.observeDrift(h, 0.07, -0.05);
  const p = swarm.predictDrift(h);
  assert.ok(p, '同场景应可预测');
  assert.ok(Math.abs(p!.dx - 0.06) < 0.01, `双观测估计 ${p!.dx} 应近均值 0.06`);
  assert.ok(p!.confidence > 0 && p!.confidence <= 1, `置信度 ${p!.confidence} 应 ∈ (0,1]`);
  // 远场景不预测（门控不变）
  assert.equal(swarm.predictDrift('0'.repeat(64)), null);
});

test('F-5 Kalman 遗忘性：非平稳世界中新观测主导（等权均值做不到）', () => {
  swarm.reset();
  const h = '2'.repeat(64);
  swarm.observeDrift(h, 0, 0);
  swarm.observeDrift(h, 0, 0);
  swarm.observeDrift(h, 0, 0);
  swarm.observeDrift(h, 0.2, 0); // UI 刚改版：漂移跳变
  const p = swarm.predictDrift(h);
  // 等权均值 = 0.05；Kalman（稳态 K≈2/3）≈ 0.12+ —— 旧世界被遗忘
  assert.ok(p && p.dx > 0.1, `改版后估计 ${p?.dx} 应显著偏向新观测（>0.1）`);
});

// ─── F-6：经验晶体反事实 ───

test('F-6 counterfactual：同场景工具成功率前馈（attempts≥2 才入场）', async () => {
  swarm.reset();
  swarm.configure('', 300_000, 500);
  journal.reset();
  const scene = '#1 dHash=cafebeef popup=false';
  journal.noteObservation(scene);
  await journal.append({ ts: 1, tool: 'click_mouse', args: { x: 0.5 }, status: 'SUCCESS', effect_detected: true, observe: scene });
  await journal.append({ ts: 2, tool: 'click_mouse', args: { x: 0.6 }, status: 'SUCCESS', effect_detected: true, observe: scene });
  await journal.append({ ts: 3, tool: 'press_hotkey', args: { keys: ['enter'] }, status: 'FAILED', observe: scene });
  await journal.append({ ts: 4, tool: 'press_hotkey', args: { keys: ['enter'] }, status: 'FAILED', observe: scene });
  // 单次经验噪声地板之下的条目（不入场）
  await journal.append({ ts: 5, tool: 'drag_mouse', args: {}, status: 'SUCCESS', effect_detected: true, observe: scene });

  const fullHash = 'cafebeef' + '0'.repeat(56);
  const cf = swarm.counterfactual(fullHash);
  assert.equal(cf.length, 2, '两个 (scene,tool) 晶体入场（drag 单次被噪声地板挡下）');
  assert.equal(cf[0].tool, 'click_mouse', '尝试更多者优先');
  assert.equal(cf[0].successRate, 1);
  assert.equal(cf[0].attempts, 2);
  assert.equal(cf[1].tool, 'press_hotkey');
  assert.equal(cf[1].successRate, 0);
  assert.equal(cf[1].attempts, 2);
  // 异场景前缀 ⇒ 空前馈（诚实缺席）
  assert.equal(swarm.counterfactual('deadbeef' + '0'.repeat(56)).length, 0);
});
