// test/evolutionChain.test.ts
// 进化纪元执法：全链路六器官升级的世界级验收（不是"我改了"，而是"我证明了"）。
//   E1 熔断层：经验贝叶斯层级先验（跨会话矩法拟合 + 收缩语义 + 限幅律）
//   E2 跟踪层：滚动等变跟踪（全局平移共识 + 钉死 chrome 双族保号）
//   E3 语义层：OCR 混淆加权对齐（结构噪声近免费 / 语义偏离收紧）
//   E5 验证栈：指纹噪声底在线自标定（滑窗 μ+2σ 限幅 [1,3]，冷启动 = 旧字面量）
//   E6 记忆层：成败双证 Beta 信任（失败证据进后验分母）
// 纯函数/纯模块域测试 —— 无 ctx mock、无物理世界依赖。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// ─── E1 熔断层：fitBetaPriorMoM + 先验注入的后验判决 ───

test('E1: fitBetaPriorMoM —— 矩法拟合 / 收缩限幅 / 诚实回退', async () => {
  const { fitBetaPriorMoM, posteriorTripProbability } = await import('../src/guards/circuitBreakerGuard.ts');

  // 单会话：无舰队可比 —— 诚实退回无信息先验（旧行为逐位一致）
  const single = fitBetaPriorMoM([{ failures: 5, successes: 5 }]);
  assert.equal(single.a, 1);
  assert.equal(single.b, 1);

  // 故障舰队：多数会话高失败率 ⇒ 先验偏 a（失败质量）
  const flaky = fitBetaPriorMoM([
    { failures: 8, successes: 2 }, { failures: 7, successes: 3 }, { failures: 9, successes: 1 },
  ]);
  assert.ok(flaky.a > flaky.b, `故障舰队先验应偏失败侧 (a=${flaky.a}, b=${flaky.b})`);

  // 健康舰队：先验偏 b
  const healthy = fitBetaPriorMoM([
    { failures: 1, successes: 9 }, { failures: 0, successes: 10 }, { failures: 2, successes: 8 },
  ]);
  assert.ok(healthy.b > healthy.a, `健康舰队先验应偏成功侧 (a=${healthy.a}, b=${healthy.b})`);

  // 限幅律：先验伪计数 a+b ∈ [2, 12+1]（0.5 下限修正容差）—— 永不压过单会话证据
  for (const prior of [flaky, healthy]) {
    assert.ok(prior.a + prior.b <= 13.5, `先验强度超限: a+b=${prior.a + prior.b}`);
    assert.ok(prior.a >= 0.5 && prior.b >= 0.5, '先验分量不得低于 0.5（防点质量坍缩）');
  }

  // 收缩语义：同一冷窗口证据 (f=4, s=4)，故障舰队先验 ⇒ 更高熔断概率
  const pFlaky = posteriorTripProbability(4, 4, 0.5, flaky.a, flaky.b);
  const pHealthy = posteriorTripProbability(4, 4, 0.5, healthy.a, healthy.b);
  const pFlat = posteriorTripProbability(4, 4);
  assert.ok(pFlaky >= pFlat && pFlat >= pHealthy,
    `收缩序被破坏: flaky=${pFlaky} flat=${pFlat} healthy=${pHealthy}`);

  // 窗口主导律：满窗 20 证据下，先验的影响必须小于会话自己的证据
  //（20 败 0 胜：无论先验如何，熔断概率 ≈ 1；0 败 20 胜：≈ 0）
  assert.ok(posteriorTripProbability(20, 0, 0.5, flaky.a, flaky.b) >= 0.99);
  assert.ok(posteriorTripProbability(0, 20, 0.5, flaky.a, flaky.b) <= 0.01);

  // 接线执法：守卫判决路径已消费舰队先验
  const src = readFileSync(new URL('../src/guards/circuitBreakerGuard.ts', import.meta.url), 'utf8');
  // 融合裁定（E1 × 本地 SessionLruCache）：远程钉 Map spread `[...bySession.values()]`；
  // 本地 bySession 升级为 SessionLruCache（circuitBreakerGuard.ts:269），池化经
  // entries().map 适配 —— 律不变（守卫 pre 钩子把全体会话窗口的成败证据喂入矩法拟合）。
  assert.ok(src.includes('fitBetaPriorMoM(bySession.entries().map('), '守卫 pre 钩子池化舰队证据（SessionLruCache 适配器）');
  assert.ok(/failures: s\.window\.filter\(Boolean\)\.length/.test(src), '舰队证据 = 逐会话窗口失败计数（池化语义不变）');
});

// ─── E2 跟踪层：滚动等变跟踪 ───

test('E2: 静态帧零回归 —— 无共识时标签稳定语义与旧算法一致', async () => {
  const { trackElements, resetElementTracker } = await import('../src/elementTracker.ts');
  resetElementTracker();
  const frame = [
    { x: 0.1, y: 0.1, width: 0.1, height: 0.05 },
    { x: 0.5, y: 0.3, width: 0.2, height: 0.06 },
    { x: 0.8, y: 0.7, width: 0.05, height: 0.05 },
  ];
  const l1 = trackElements(frame);
  const l2 = trackElements(frame); // 同位置重发 ⇒ 同标签（无位移 ⇒ 无共识触发）
  assert.deepEqual(l1, l2, '静态帧标签必须稳定');
  assert.equal(new Set(l2).size, 3, '三个元素三个号');
});

test('E2: 滚动帧保号 —— 整体平移后标签跨帧存活（旧算法的集体退役不复现）', async () => {
  const { trackElements, resetElementTracker } = await import('../src/elementTracker.ts');
  resetElementTracker();
  // 10 个小控件（行高 ≈ 自身高度）：滚动 0.25 后与原轨 IoU ≈ 0 —— 旧算法全退役
  const mk = (dy: number) => Array.from({ length: 10 }, (_, i) => ({
    x: 0.2, y: 0.05 + i * 0.08 + dy, width: 0.3, height: 0.05,
  }));
  const before = trackElements(mk(0));
  const after = trackElements(mk(0.25));
  const survived = after.filter(l => before.includes(l)).length;
  assert.ok(survived >= 8, `滚动 0.25 后应 ≥8/10 保号（实得 ${survived}/10）—— 旧贪心 IoU 在此为 0`);
});

test('E2: 钉死 chrome 双族 —— 滚动人群与固定标题栏同时保号', async () => {
  const { trackElements, resetElementTracker } = await import('../src/elementTracker.ts');
  resetElementTracker();
  const header = { x: 0.0, y: 0.0, width: 1.0, height: 0.05 };
  const rows = (dy: number) => Array.from({ length: 8 }, (_, i) => ({
    x: 0.2, y: 0.1 + i * 0.09 + dy, width: 0.3, height: 0.05,
  }));
  const f1 = trackElements([header, ...rows(0)]);
  const f2 = trackElements([header, ...rows(0.2)]);
  const headerSurvived = f2[0] === f1[0]; // 传入序保持：header 是第 0 个
  const rowsSurvived = f2.slice(1).filter(l => f1.includes(l)).length;
  assert.ok(headerSurvived, '固定标题栏必须保号（原位 IoU 回退通道）');
  assert.ok(rowsSurvived >= 6, `滚动人群应 ≥6/8 保号（实得 ${rowsSurvived}/8）`);
});

test('E2: 确定性 —— 同序列重放标签逐位一致', async () => {
  const { trackElements, resetElementTracker } = await import('../src/elementTracker.ts');
  const seq = [
    Array.from({ length: 6 }, (_, i) => ({ x: 0.1 + (i % 3) * 0.3, y: 0.1 + Math.floor(i / 3) * 0.3, width: 0.1, height: 0.1 })),
    Array.from({ length: 6 }, (_, i) => ({ x: 0.1 + (i % 3) * 0.3, y: 0.15 + Math.floor(i / 3) * 0.3, width: 0.1, height: 0.1 })),
  ];
  resetElementTracker();
  const run1 = seq.map(f => trackElements(f));
  resetElementTracker();
  const run2 = seq.map(f => trackElements(f));
  assert.deepEqual(run1, run2);
});

// ─── E3 语义层：OCR 混淆加权对齐 ───

test('E3: 混淆族近免费 —— OCR 结构噪声命中', async () => {
  const { ocrFuzzyIncludes, approximateSubstringWeighted } = await import('../src/fuzzy.ts');
  // 单混淆：l→1 / O→0 / S→5
  assert.ok(ocrFuzzyIncludes('labeled', 'labe1ed text'), 'l→1');
  assert.ok(ocrFuzzyIncludes('Google', 'G00gle'), 'O→0（双混淆）');
  assert.ok(ocrFuzzyIncludes('Send', '5end'), 'S→5');
  // 全角（NFKC 归一）
  assert.ok(ocrFuzzyIncludes('send', 'Ｓｅｎｄ'), '全角零代价');
  // 双字符重组：rn→m
  assert.ok(ocrFuzzyIncludes('modern', 'rnodern'), 'rn→m 重组');
  // 加权代价的连续读数
  const w = approximateSubstringWeighted('labeled', 'labe1ed');
  assert.equal(w?.cost, 0.25, '单混淆代价恰为 0.25');
  const w2 = approximateSubstringWeighted('rnodern', 'modern');
  assert.ok(w2 !== null && w2.cost <= 0.5, `rn→m 代价 ≤0.5（实得 ${w2?.cost}）`);
});

test('E3: 语义偏离收紧 —— 旧平坦容差放进来的随机误配被拒', async () => {
  const { ocrFuzzyIncludes, fuzzyIncludes } = await import('../src/fuzzy.ts');
  // 旧容差：m=2 ⇒ ⌈2/6⌉=1 ⇒ 单字符随机误配放行（假确认）
  assert.ok(fuzzyIncludes('确定', '确宝'), '旧判决：单字符误配放行（基线事实）');
  assert.ok(!ocrFuzzyIncludes('确定', '确宝'), '新判决：跨族误配全价超预算');
  // 拉丁短词同律
  assert.ok(fuzzyIncludes('ok', 'ox'), '旧判决：ok↔ox 放行（基线事实）');
  assert.ok(!ocrFuzzyIncludes('ok', 'ox'), '新判决：k/x 跨族全价拒判');
  // 但真混淆仍放行（1 与 l 同族）
  assert.ok(ocrFuzzyIncludes('ok', '0k'), 'o/0 同族近免费');
});

test('E3: 预算亚线性律 + 接线执法', async () => {
  const { ocrCostBudget, ocrFuzzyIncludes } = await import('../src/fuzzy.ts');
  assert.equal(ocrCostBudget(1), 0.5);
  assert.equal(ocrCostBudget(3), 0.5);
  assert.equal(ocrCostBudget(6), 1.0);   // 0.25 + 0.75×⌈6/6⌉=1
  assert.equal(ocrCostBudget(12), 1.75); // 0.25 + 0.75×⌈12/6⌉=2
  assert.equal(ocrCostBudget(13), 2.5);  // 0.25 + 0.75×⌈13/6⌉=3
  // 长模式的稳健召回：每 6 字符一只全价 + 混淆族免费
  assert.ok(ocrFuzzyIncludes('verification', 'veriﬁcation'), '连字 ﬁ→fi（NFKC）');
  const near = 'verificatx0n c0de'; // x 是真偏离（全价），0 是混淆（0.25）
  assert.ok(ocrFuzzyIncludes('verification code', near), '17 字符 1 全价 + 0.25 混淆 ≤ 1.75 预算');
  // 接线：语义核对与窗口取证已走混淆加权
  const tr = readFileSync(new URL('../src/textReader.ts', import.meta.url), 'utf8');
  assert.ok(tr.includes('ocrFuzzyIncludes(needle, hay)'), 'semanticConfirm 走混淆加权');
  const sw = readFileSync(new URL('../src/tools/switchWindow.ts', import.meta.url), 'utf8');
  assert.ok(sw.includes('ocrFuzzyIncludes(needle, hay)'), 'switchWindow 取证走混淆加权');
});

// ─── E5 验证栈：噪声底自标定 ───

test('E5: 冷启动 = 旧字面量；干净管线不升；噪声管线升而封顶', async () => {
  const { noiseCalibrator, resetNoiseCalibrator } = await import('../src/noiseCalibrator.ts');
  resetNoiseCalibrator();
  assert.equal(noiseCalibrator.stableTolerance(), 1, '零样本 ⇒ 旧字面量 ≤1（启动期零回归）');
  for (let i = 0; i < 11; i++) noiseCalibrator.record(1);
  assert.equal(noiseCalibrator.stableTolerance(), 1, '11 < 12 样本仍不参战');
  noiseCalibrator.record(1);
  // 干净管线：μ=1, σ=0 ⇒ round(1+0)=1
  assert.equal(noiseCalibrator.stableTolerance(), 1, '干净管线容差恒 1');
  // 噪声管线：H0 距离 2-4 ⇒ μ+2σ ≈ 6+ ⇒ 封顶 3
  resetNoiseCalibrator();
  for (const d of [2, 4, 3, 2, 4, 3, 2, 4, 3, 3, 2, 4, 3, 3]) noiseCalibrator.record(d);
  const t = noiseCalibrator.stableTolerance();
  assert.ok(t >= 2 && t <= 3, `噪声管线容差应升入 [2,3]（实得 ${t}）`);
  const st = noiseCalibrator.stats();
  assert.ok(st.n === 14 && Number.isFinite(st.mean) && Number.isFinite(st.stdev), '统计面可审计');
  // 坏样本不毒化 + reset 归零
  noiseCalibrator.record(NaN);
  assert.equal(noiseCalibrator.stats().n, 14, 'NaN 不入样本');
  resetNoiseCalibrator();
  assert.deepEqual(noiseCalibrator.stats(), { n: 0, mean: 0, stdev: 0, tolerance: 1 });
});

test('E5: 接线执法 —— settle 环消费标定容差并回喂样本', async () => {
  // 融合注记：W6-2 分区后稳定轮询住 actionVerifier.stable.ts（桶再导出），
  // 器官全文 = 桶 + 卫星 —— 判据/回喂两读点随器官走，不随文件地址走。
  const av = readFileSync(new URL('../src/actionVerifier.ts', import.meta.url), 'utf8')
    + readFileSync(new URL('../src/actionVerifier.stable.ts', import.meta.url), 'utf8');
  assert.ok(av.includes('noiseCalibrator.stableTolerance()'), '稳定判据走标定容差');
  assert.ok(av.includes('noiseCalibrator.record(d)'), '已判稳定的观测距离回喂数据流');
  // Ψ 纪元（Ψ-3）修法：卸载链收口为自主神经册统一点名 —— 标定器的复位反射
  // 改在器官出生地入册（noiseCalibrator.ts 自注册 'noise-calibrator'）。
  const nc = readFileSync(new URL('../src/noiseCalibrator.ts', import.meta.url), 'utf8');
  assert.ok(nc.includes("registerAutonomic({ id: 'noise-calibrator'"), '标定器复位反射已入自主神经册');
  const idx = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8');
  assert.ok(idx.includes('runAutonomicReset()'), '卸载清理链经自主神经册统一点名');
});

// ─── E6 记忆层：成败双证 Beta 信任 ───

test('E6: 失败证据进后验 —— 坏地标的召回排名被世界验证收紧', async () => {
  const mod = await import('../src/uiMemory.ts');
  const uiMemory = mod.uiMemory;
  uiMemory.reset();
  const good = uiMemory.remember('settings button', 0.9, 0.05);
  const bad = uiMemory.remember('settings button', 0.5, 0.4);
  // 同描述不同位置：两张卡。初始信任同分布。
  // 坏位置连续三次被世界证伪（点击无效果/目标漂移）
  for (let i = 0; i < 3; i++) uiMemory.reportOutcome(bad.id, false);
  const rank = uiMemory.recall('settings button', 5);
  assert.equal(rank[0].id, good.id, '三次证伪后好位置必须反超（旧形态无从区分）');
  const badLm = uiMemory.get(bad.id)!;
  assert.equal(badLm.failCount, 3, '失败计数累积');
  // f=0 时信任与文档域 [0.05→0.3] 逐位一致：刚铸造的卡 ageH≈0
  // ⇒ decay≈1、recency≈0.1、文本重合=1 —— score 有闭式 1 + trust + 0.1
  //（E3 修复：trust 斜率 0.1→0.25 —— 渐近线从 0.15 修正为 docblock 宣称的 0.3）
  const fresh = uiMemory.remember('another target', 0.3, 0.3);
  assert.equal(fresh.failCount ?? 0, 0, '新卡无失败计数（旧语义缺省）');
  const s0 = uiMemory.recall('another target', 1)[0].score;
  const oldStyleTrust = 0.25 * ((fresh.successCount + 1) / (fresh.successCount + 2)) + 0.05;
  assert.ok(Math.abs(s0 - (1.0 + oldStyleTrust + 0.1)) < 0.01,
    `f=0 信任未漂移（score=${s0}，旧式闭式=${(1.0 + oldStyleTrust + 0.1).toFixed(4)}）`);
  // dump/restore 往返保失败计数
  const dump = uiMemory.dump();
  uiMemory.reset();
  uiMemory.restore(dump);
  assert.equal(uiMemory.get(bad.id)!.failCount, 3, 'checkpoint 往返保失败证据');
});

test('E6: 接线执法 —— clickMouse 的两个失败判决点回写', async () => {
  const cm = readFileSync(new URL('../src/tools/clickMouse.ts', import.meta.url), 'utf8');
  const pre = cm.indexOf("uiMemory.reportOutcome(from_memory_id, false)");
  const post = cm.lastIndexOf("uiMemory.reportOutcome(from_memory_id, false)");
  assert.ok(pre > 0 && post > 0 && pre !== post, '预验漂移与效果验证两个失败点都已回写');
});
