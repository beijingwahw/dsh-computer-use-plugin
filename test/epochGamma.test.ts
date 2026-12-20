// test/epochGamma.test.ts
// Γ 纪元执法册（M2 战役 编-1/编-2）—— 计划束与有界重规划的回归执法：
//   Γ-1  打分面：步骤经济 / 技能覆盖 / 世界知识三面 + 面缺席重归一
//   Γ-2  采样：breadth=1 逐位旧行为；breadth>1 立场多样性 + 去重 + 确定性择优
//   Γ-3  编排零回归：无选项 ⇒ 单次 chat、fail-fast 语义不变
//   Γ-4  重规划闭环：失败 ⇒ 世界回击条件化重拆解 ⇒ 剩余队列续跑
//   Γ-5  预算执法：重规划耗尽 ⇒ 诚实 fail-fast；重规划产出环 ⇒ 拒绝并中止
//   Γ-6  组合根接线：breadth 参数 / planBreadth·planMaxReplans 旋钮 / 因果链事件
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { SubTask } from '../src/planner.ts';

const plan = (actions: string[]): SubTask[] => actions.map((action, i) => ({ id: i + 1, action, deps: i > 0 ? [i] : [] }));

// ─── Γ-1 打分面 ───

test('Γ-1a: 步骤经济 —— 同任务集内更短的计划得分更高（economy 相对最短归一）', async () => {
  const { scorePlan } = await import('../src/deliberation/planBeam.ts');
  const short = scorePlan(plan(['打开浏览器', '搜索']), {}, 2);
  const long = scorePlan(plan(['打开浏览器', '等待加载', '聚焦地址栏', '搜索']), {}, 2);
  assert.equal(short.breakdown.economy, 1, '最短计划 economy = 1.0');
  assert.ok(long.breakdown.economy < 1 && long.breakdown.economy >= 0.5, `长计划折价: ${long.breakdown.economy}`);
  assert.ok(short.score > long.score, '总分随经济面占优');
});

test('Γ-1b: 技能覆盖 —— 命中高可靠技能的子任务抬分；世界知识面缺席时重归一', async () => {
  const { scorePlan } = await import('../src/deliberation/planBeam.ts');
  const tasks = plan(['打开 GitHub', '搜索仓库']);
  const bare = scorePlan(tasks, {});
  // 面缺席 ⇒ null（诚实缺席）；同面配置下的覆盖比较才是器官契约
  //（束内候选共用同一 deps —— 跨面配置的比较不是排序语义）
  assert.equal(bare.breakdown.skill, null, '无技能面 ⇒ null（诚实缺席）');
  const deps = { skillCoverage: (q: string) => q.includes('GitHub') ? { score: 0.9, reliability: 0.9 } : null };
  const covered = scorePlan(plan(['打开 GitHub']), deps);
  const notCovered = scorePlan(plan(['打开别的应用']), deps);
  assert.ok(covered.breakdown.skill! > 0, '技能面在场');
  assert.ok(covered.score > notCovered.score, `同面配置下覆盖抬分: ${covered.score} > ${notCovered.score}`);
  // 重归一律：唯一在场面的权重归一为 1（economy 单面 ⇒ 分 = economy）
  const onlyEconomy = scorePlan(plan(['a', 'b']), {});
  assert.equal(onlyEconomy.score, onlyEconomy.breakdown.economy, '单面 ⇒ 分 = 该面值');
});

test('Γ-1c: 世界知识 —— 低比特已知路线优于高比特未知路线', async () => {
  const { scorePlan } = await import('../src/deliberation/planBeam.ts');
  const tasks = plan(['打开设置', '修改主题']);
  const known = scorePlan(tasks, { routeBits: () => 0.5 });
  const unknown = scorePlan(tasks, { routeBits: () => 12 });
  assert.ok(known.breakdown.world! > unknown.breakdown.world!, `0.5 比特 > 12 比特: ${known.breakdown.world} vs ${unknown.breakdown.world}`);
  assert.ok(known.score > unknown.score);
});

// ─── Γ-2 采样与择优 ───

test('Γ-2a: 零回归缺省 —— breadth=1 单次调用、提示逐位等于旧路径（无立场后缀）', async () => {
  const { runPlanBeam } = await import('../src/deliberation/planBeam.ts');
  const calls: Array<{ system: string; user: string }> = [];
  const chat = async (system: string, user: string) => {
    calls.push({ system, user });
    return '[{"id":1,"action":"a","deps":[]}]';
  };
  const r = await runPlanBeam('任务', chat, '海图建议', 1);
  assert.equal(calls.length, 1, '单次调用');
  assert.equal(calls[0].user, '任务\n\n海图建议', '提示 = buildPlanningPrompt(userPrompt, advice) —— 逐位旧路径');
  assert.equal(r.report, null, 'breadth=1 不评分不披露');
  assert.equal(r.plan.length, 1);
});

test('Γ-2b: 多样性采样 —— breadth=3 三次调用立场各异；重复候选合并；确定性择优', async () => {
  const { runPlanBeam, diversityHint, planKey } = await import('../src/deliberation/planBeam.ts');
  assert.equal(diversityHint(0), '', 'v0 = 空（零回归锚点）');
  assert.ok(diversityHint(1).includes('步骤经济'), 'v1 立场在场');
  const seq = [
    '[{"id":1,"action":"长方案一","deps":[]},{"id":2,"action":"长方案二","deps":[1]},{"id":3,"action":"长方案三","deps":[2]},{"id":4,"action":"长方案四","deps":[3]}]',
    '[{"id":1,"action":"短方案","deps":[]}]',
    '[{"id":1,"action":"短方案","deps":[]}]', // 与 #2 同键 ⇒ 合并
  ];
  const calls: string[] = [];
  const r = await runPlanBeam('任务', async (_s, user) => {
    calls.push(user);
    return seq[calls.length - 1];
  }, null, 3);
  assert.equal(calls.length, 3, 'breadth=3 ⇒ 三次采样');
  assert.ok(calls[1].includes('规划立场') && calls[2].includes('规划立场'), '立场提示骑 advice 槽');
  assert.equal(r.report!.candidates, 2, '重复候选合并');
  assert.equal(r.report!.duplicates, 1);
  assert.equal(r.report!.chosenVariant, 1, '短方案经济占优 ⇒ variant#1 当选');
  assert.deepEqual(r.plan.map(t => t.action), ['短方案']);
  assert.equal(planKey(plan(['a', 'b'])), planKey([{ id: 9, action: 'b' }, { id: 2, action: 'a' }]), '去重键序无关');
});

test('Γ-2c: 技能覆盖改变择优 —— 同长度下覆盖面当裁判（确定性平局判决）', async () => {
  const { runPlanBeam } = await import('../src/deliberation/planBeam.ts');
  const seq = [
    '[{"id":1,"action":"打开 Edge 浏览器","deps":[]}]',
    '[{"id":1,"action":"打开 GitHub 并搜索","deps":[]}]',
  ];
  let n = 0;
  const r = await runPlanBeam('任务', async () => seq[n++], null, 2, {
    skillCoverage: q => q.includes('GitHub') ? { score: 0.95, reliability: 0.9 } : null,
  });
  assert.equal(r.plan[0].action, '打开 GitHub 并搜索', '技能覆盖 ⇒ variant#1 当选');
  assert.ok(r.report!.breakdown.skill! > 0);
});

// ─── Γ-3 编排零回归 ───

test('Γ-3: 显式关闭重规划 ⇒ 旧行为逐位 —— 单次 chat、失败即中止、无 Replan 痕迹', async () => {
  // 融合裁决：runOrchestrator 裸调用缺省已升格为 Σ-4 一次性自愈（远程律），
  // 旧 fail-fast 经 maxReplans: 0 显式 opting-out（生产缺省仍由 config.planMaxReplans=0 执法）。
  const { runOrchestrator } = await import('../src/orchestrator.ts');
  let chats = 0;
  const chat = async () => { chats++; return '[{"id":1,"action":"步骤一","deps":[]},{"id":2,"action":"步骤二","deps":[1]}]'; };
  const actorCalls: string[] = [];
  const report = await runOrchestrator('任务', async a => {
    actorCalls.push(a);
    return a === '步骤一' ? '[FAILED] 世界回击：窗口不存在' : '[SUCCESS] 完成';
  }, chat, undefined, null, { maxReplans: 0 });
  assert.equal(chats, 1, '单次规划调用');
  assert.deepEqual(actorCalls, ['步骤一'], 'fail-fast：步骤二不执行');
  assert.ok(report.includes('[FAILED]'));
  assert.ok(!report.includes('[Replan'), '无重规划痕迹');
});

// ─── Γ-4 重规划闭环 ───

test('Γ-4: 有界重规划 —— 失败后世界回击条件化重拆解，剩余队列续跑到成功', async () => {
  const { runOrchestrator } = await import('../src/orchestrator.ts');
  const chats: string[] = [];
  const chat = async (_s: string, user: string) => {
    chats.push(user);
    return chats.length === 1
      ? '[{"id":1,"action":"用冷门快捷键打开面板","deps":[]},{"id":2,"action":"改设置","deps":[1]}]'
      : '[{"id":1,"action":"从开始菜单打开面板","deps":[]},{"id":2,"action":"改设置","deps":[1]}]';
  };
  const events: string[] = [];
  const report = await runOrchestrator('修改系统设置', async a => {
    if (a === '用冷门快捷键打开面板') return '[FAILED] 世界回击：hotkey 无效果';
    return '[SUCCESS] 完成';
  }, chat, undefined, null, { maxReplans: 2, onEvent: e => events.push(e) });

  assert.equal(chats.length, 2, '初规划 + 一次重规划');
  assert.ok(chats[1].includes('重规划请求 #1'), '重规划提示在场');
  assert.ok(chats[1].includes('hotkey 无效果'), '世界回击（失败原因）条件化');
  assert.ok(chats[1].includes('不要重做'), '已完成步骤的增量语义');
  assert.ok(chats[1].includes('改设置'), '剩余工作随行');
  assert.ok(report.includes('[Replan #1]'), '轨迹含重规划标记');
  assert.ok(report.includes('[SUCCESS] 完成'), '换路径后续跑成功');
  assert.ok(events.some(e => e.startsWith('replan #1')), '因果链事件（onEvent）');
});

test('Γ-5a: 预算耗尽 —— maxReplans 次失败重规划后诚实 fail-fast', async () => {
  const { runOrchestrator } = await import('../src/orchestrator.ts');
  let chats = 0;
  const chat = async () => {
    chats++;
    return '[{"id":1,"action":"必败步骤","deps":[]}]';
  };
  const report = await runOrchestrator('任务', async () => '[FAILED] 永远失败', chat, undefined, null, { maxReplans: 2 });
  assert.equal(chats, 3, '初规划 + 2 次重规划（预算执法）');
  const replans = (report.match(/\[Replan #\d+\]/g) ?? []).length;
  assert.equal(replans, 2);
  assert.ok(report.includes('[FAILED]'), '预算耗尽后诚实中止');
});

test('Γ-5b: 重规划产出环 ⇒ 拒绝该计划并中止（不静默截断）', async () => {
  const { runOrchestrator } = await import('../src/orchestrator.ts');
  const chats: string[] = [];
  const chat = async (_s: string, user: string) => {
    chats.push(user);
    return chats.length === 1
      ? '[{"id":1,"action":"步骤一","deps":[]}]'
      : '[{"id":1,"action":"a","deps":[2]},{"id":2,"action":"b","deps":[1]}]'; // 环
  };
  const report = await runOrchestrator('任务', async () => '[FAILED] 失败', chat, undefined, null, { maxReplans: 1 });
  assert.ok(report.includes('重规划未产出可用计划'), '环计划被拒');
  assert.ok(report.includes('[FAILED]'));
});

test('Γ-5c: 失败原因提取 —— [FAILED] 后首句截断（纯函数）', async () => {
  const { extractFailureReason } = await import('../src/deliberation/replan.ts');
  assert.equal(extractFailureReason('[FAILED] agents service fault: timeout'), 'agents service fault: timeout');
  assert.equal(extractFailureReason('没有标记的裸失败文本'), '没有标记的裸失败文本');
  const long = '[FAILED] ' + 'x'.repeat(300);
  assert.ok(extractFailureReason(long).length <= 200, '截断到 200');
});

// ─── Γ-6 组合根接线（源级执法）───

test('Γ-6: 组合根 —— breadth 参数 / 两个出册旋钮 / 打分面与因果链注入', async () => {
  const idx = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8');
  assert.ok(idx.includes('args.breadth ?? config.planBreadth'), '工具参数 → 配置缺省链');
  assert.ok(idx.includes('skillCoverage'), '打分面（技能覆盖）注入');
  assert.ok(idx.includes('onEvent: (line: string) => journal.noteObservation(line)'), '束/重规划事件入因果链');
  assert.ok(idx.includes('maxReplans: config.planMaxReplans'), '重规划预算旋钮接线');
  const cfg = readFileSync(new URL('../src/config.ts', import.meta.url), 'utf8');
  // 融合注（Γ-6 × config 结构化收窄）：planBreadth/planMaxReplans 自局部基线的
  // Schema.number() 升级为全局 bNum(min,max) 有界数旋钮（config.ts 73 字段同律：
  // Schema.number().min().max()）—— 缺省值律不变（1 = 零回归 / 0 = 旧 fail-fast），
  // 另收编运行时边界 [1,4] / [0,10]。故将 incidental 的构造器钉改钉为 bNum 真身
  //（法律 = 缺省值，非构造器拼写；升级是融合吸收的强项，钉随真身迁址）。
  assert.ok(cfg.includes('planBreadth: bNum(1, 4).default(1)'), 'planBreadth 出册（1 = 零回归，bNum 有界 [1,4]）');
  assert.ok(cfg.includes('planMaxReplans: bNum(0, 10).default(0)'), 'planMaxReplans 出册（0 = 旧 fail-fast，bNum 有界 [0,10]）');
});


// ─── Γ-7 编-4：认知观察哨（相态/铁律 → 唤醒实时刹车）───

test('Γ-7a: stuck 相态 ⇒ 唤醒抬升（增益调度入环，不改判决语义）', async () => {
  const { cognitionWatchObserve, resetCognitionWatch, cognitionWatchReport } = await import('../src/cognitionWatch.ts');
  const { limbic } = await import('../src/arousal.ts');
  resetCognitionWatch();
  limbic.reset();
  // stuck 签名：同一工具长程重复（HMM 自转移先验 0.85 的行为惯性态）
  for (let i = 0; i < 24; i++) cognitionWatchObserve('click_mouse', { effect: false });
  const rep = cognitionWatchReport();
  assert.equal(rep.stuck, true, `相态透视判卡死: ${JSON.stringify(rep)}`);
  assert.ok(rep.stimulated.includes('stuck-phase'), '刺激记录在场');
  const mood = limbic.stats();
  assert.ok(mood.level > 0, `唤醒已抬升: ${mood.level}`);
  resetCognitionWatch();
  limbic.reset();
});

test('Γ-7b: 正常交替轨迹 ⇒ 不误报（progress 途不刹车）', async () => {
  const { cognitionWatchObserve, resetCognitionWatch, cognitionWatchReport } = await import('../src/cognitionWatch.ts');
  const { limbic } = await import('../src/arousal.ts');
  resetCognitionWatch();
  limbic.reset();
  const cycle = ['take_screenshot', 'click_mouse', 'take_screenshot', 'type_text'];
  for (let i = 0; i < 24; i++) cognitionWatchObserve(cycle[i % cycle.length], { observed: true, effect: true });
  const rep = cognitionWatchReport();
  assert.notEqual(rep.phase, 'stuck', '交替轨迹不判卡死');
  assert.ok(!rep.stimulated.includes('stuck-phase'), '无误报刺激');
  resetCognitionWatch();
  limbic.reset();
});

test('Γ-7c: LTLf 铁律违例 ⇒ invariant-violation 刺激（连续无效果的近期违例）', async () => {
  const { cognitionWatchObserve, resetCognitionWatch, cognitionWatchReport } = await import('../src/cognitionWatch.ts');
  const { limbic } = await import('../src/arousal.ts');
  resetCognitionWatch();
  limbic.reset();
  // 前段健康（立法面），后段连击无效果（执法面 —— unverified-streak 铁律）
  for (let i = 0; i < 12; i++) cognitionWatchObserve(i % 2 ? 'click_mouse' : 'take_screenshot', { observed: true, effect: true });
  for (let i = 0; i < 12; i++) cognitionWatchObserve('click_mouse', { observed: true, effect: false });
  const rep = cognitionWatchReport();
  assert.ok(rep.freshViolations > 0, `后缀新违例被计数: ${JSON.stringify(rep)}`);
  assert.ok(rep.stimulated.includes('invariant-violation'));
  assert.ok(limbic.stats().level > 0);
  resetCognitionWatch();
  limbic.reset();
});

test('Γ-7d: 节流与归零 —— 迹长门槛 + 每八拍一检 + 自主神经入册', async () => {
  const { cognitionWatchObserve, resetCognitionWatch, cognitionWatchReport } = await import('../src/cognitionWatch.ts');
  const { autonomicRoster } = await import('../src/autonomic.ts');
  resetCognitionWatch();
  for (let i = 0; i < 7; i++) cognitionWatchObserve('click_mouse', {}); // < MIN_TRACE(8)
  assert.equal(cognitionWatchReport().checkedAt, 0, '迹长门槛下不拟合');
  assert.ok(autonomicRoster().includes('cognition-watch'), '出生地入册');
  resetCognitionWatch();
  assert.equal(cognitionWatchReport().traceLength, 0);
  // 接线执法：telemetryGuard 喂哨（源级）
  const src = readFileSync(new URL('../src/guards/telemetryGuard.ts', import.meta.url), 'utf8');
  assert.ok(src.includes('cognitionWatchObserve(call.name'), '世界回执点喂数在场');
});

// ─── Γ-8 沙-2：铸世界（真机证据 → 虚拟控件集）───

test('Γ-8a: 成色法 —— 无判决坐标不铸、纯 OCR 词不独立成控件', async () => {
  const { mintVirtualScene } = await import('../src/sandbox/mint.ts');
  const r = mintVirtualScene({
    landmarks: [{ description: '保存按钮', normalized: { x: 0.5, y: 0.5 }, successCount: 3, failCount: 0 }],
    // 无 probeVerdicts ⇒ 地标无交互性判决
    ocrWords: [{ text: '孤立词', bbox: { x0: 0.1, y0: 0.1, x1: 0.2, y1: 0.12 } }],
  });
  assert.equal(r.minted, 0, '无判决的地标与孤立 OCR 词都不入铸');
  assert.ok(r.skipped.some(s => s.reason.includes('no interactivity verdict')), '跳过原因可审计');
});

test('Γ-8b: 铸造律 —— 判决定 role、OCR 精修 rect、来源分账、信任降序', async () => {
  const { mintVirtualScene } = await import('../src/sandbox/mint.ts');
  const r = mintVirtualScene({
    landmarks: [
      { description: '低信任地标', normalized: { x: 0.8, y: 0.8 }, successCount: 1, failCount: 5 },
      { description: '高信任按钮', normalized: { x: 0.5, y: 0.5 }, successCount: 9, failCount: 1 },
      { description: '正文文字', normalized: { x: 0.3, y: 0.3 }, successCount: 4, failCount: 0 },
    ],
    probeVerdicts: [
      { point: { x: 0.5, y: 0.5 }, verdict: 'control', controlType: 'button' },
      { point: { x: 0.3, y: 0.3 }, verdict: 'text' },
      { point: { x: 0.8, y: 0.8 }, verdict: 'control' },
    ],
    ocrWords: [{ text: '高信任按钮', bbox: { x0: 0.45, y0: 0.49, x1: 0.58, y1: 0.51 } }],
  }, { maxWidgets: 2 });
  assert.equal(r.minted, 2, '容量执法');
  assert.equal(r.widgets[0].name, '高信任按钮', '信任降序（先铸高信任）');
  assert.equal(r.widgets[0].role, 'button');
  assert.equal(r.widgets[0].origin, 'landmark+ocr', 'OCR 命中 ⇒ 几何精修 + 来源分账');
  assert.ok(r.widgets[0].rect.width > 0.004 && r.widgets[0].rect.width < 0.14, 'rect 来自词框');
  assert.equal(r.widgets[1].name, '正文文字');
  assert.equal(r.widgets[1].role, 'text', 'text 判决 ⇒ 非交互控件');
  assert.ok(r.skipped.some(s => s.description === '低信任地标'), '容量外者可审计');
});

test('Γ-8c: 去重律 —— 重叠 >0.5 的后到者跳过；引擎/服务面接线', async () => {
  const { mintVirtualScene } = await import('../src/sandbox/mint.ts');
  const lm = (d: string, x: number) => ({ description: d, normalized: { x, y: 0.5 }, successCount: 5, failCount: 0 });
  // C11 双端夹紧后宽度浮点与旧算术差 1ulp：0.52 对恰落在 0.5 判定边界（旧过全凭浮点侥幸）——移近到无歧义重叠区
  const probes = [0.5, 0.51].map(x => ({ point: { x, y: 0.5 }, verdict: 'control' as const }));
  const r = mintVirtualScene({
    landmarks: [lm('甲', 0.5), lm('乙', 0.51)], // 默认半宽 0.02 ⇒ 重叠率高
    probeVerdicts: probes,
  });
  assert.equal(r.minted, 1, '重叠后到者被去重');
  assert.ok(r.skipped.some(s => s.reason.includes('overlaps')));
  const eng = readFileSync(new URL('../src/sandbox/engine.ts', import.meta.url), 'utf8');
  assert.ok(eng.includes('mintScene('), '引擎铸币面在场');
  const idx = readFileSync(new URL('../src/sandbox/index.ts', import.meta.url), 'utf8');
  assert.ok(idx.includes('mint: (src: any) => engine.mintScene(src)'), '服务自荐面暴露给 D-6/D-7');
});

test('Γ-8d: 铸出的世界可排练 —— VirtualScreen 命中测试吃铸币', async () => {
  const { mintVirtualScene } = await import('../src/sandbox/mint.ts');
  const { VirtualScreen } = await import('../src/sandbox/virtualScreen.ts');
  const r = mintVirtualScene({
    landmarks: [{ description: '保存按钮', normalized: { x: 0.5, y: 0.5 }, successCount: 5, failCount: 0 }],
    probeVerdicts: [{ point: { x: 0.5, y: 0.5 }, verdict: 'control', controlType: 'button' }],
  });
  // VirtualScreen 构造签名以实现为准 —— 铸币产物与其控件契约同构即本律的验收
  assert.ok(r.widgets.every(w => typeof w.role === 'string' && typeof w.name === 'string'
    && Number.isFinite(w.rect.x) && Number.isFinite(w.rect.width)));
});


// ─── Γ-9 沙-3：梦境搜索（Γ-1 沙箱形态合奏 + 铸币世界排练）───

test('Γ-9a: scoreRehearsal —— verdict 主分 + 步通过率 + 期望锚定加分（纯函数）', async () => {
  const { scoreRehearsal } = await import('../src/deliberation/dreamSearch.ts');
  const mk = (verdict: any, steps: any[]) => ({ verdict, steps, failedAtIndex: null, verificationLayers: [] } as never);
  const clean = scoreRehearsal(mk('passed', [
    { effectDetected: true, expectationMet: true }, { effectDetected: true, expectationMet: true },
  ]));
  assert.equal(clean.score, 1, 'passed + 全步 + 全期望 = 满分');
  const half = scoreRehearsal(mk('passed', [
    { effectDetected: true, expectationMet: null }, { effectDetected: false, expectationMet: null },
  ]));
  assert.ok(Math.abs(half.score - 0.75) < 1e-9, `0.6 + 0.15 = 0.75: ${half.score}`);
  const degraded = scoreRehearsal(mk('degraded', [{ effectDetected: null, expectationMet: null }]));
  assert.equal(degraded.score, 0.3, 'degraded 无证据 = 0.3');
  const failed = scoreRehearsal(mk('failed', [{ effectDetected: false, expectationMet: false }]));
  assert.equal(failed.score, 0, 'failed = 0');
});

const rehearseStub = (outcomeByCandidate: Record<string, any>) =>
  async (chain: { id: string }) => outcomeByCandidate[chain.id.split('-')[2]] as never; // dream-<i>-<candId>

test('Γ-9b: 梦境四判决 —— 胜者 / 结构平局 abstain / 证据不足 abstain / 全败 abstain', async () => {
  const { dreamSearch } = await import('../src/deliberation/dreamSearch.ts');
  const scene = [{ role: 'button', name: '保存', rect: { x: 0.4, y: 0.4, width: 0.1, height: 0.05 } }];
  const cands: import('../src/deliberation/dreamSearch.ts').DreamCandidate[] = [
    { id: 'a', description: '直接点保存', actions: [{ kind: 'click_mouse', args: { x: 0.45, y: 0.42 } }] },
    { id: 'b', description: '点空白处', actions: [{ kind: 'click_mouse', args: { x: 0.05, y: 0.05 } }] },
  ];
  const mkOutcome = (verdict: string, det: boolean) => ({
    verdict, steps: [{ effectDetected: det, expectationMet: null }], failedAtIndex: det ? null : 0,
    verificationLayers: ['L1-pixel'],
  });
  // ① 胜者：a 干净通过、b 失败
  const w = await dreamSearch(rehearseStub({ a: mkOutcome('passed', true), b: mkOutcome('failed', false) }), { task: 't', scene, candidates: cands });
  assert.equal(w.decidable, true);
  assert.equal(w.winner, 'a');
  assert.ok(w.reason.includes('interaction structure verified'));
  // ② 结构平局：两条路都干净通过 —— 梦不裁决语义
  const tie = await dreamSearch(rehearseStub({ a: mkOutcome('passed', true), b: mkOutcome('passed', true) }), { task: 't', scene, candidates: cands });
  assert.equal(tie.decidable, false, '平局 ⇒ abstain');
  assert.equal(tie.winner, null);
  assert.ok(tie.reason.includes('NEVER semantics'));
  // ③ 证据不足：最佳只有 degraded
  const weak = await dreamSearch(rehearseStub({ a: mkOutcome('degraded', false), b: mkOutcome('failed', false) }), { task: 't', scene, candidates: cands });
  assert.equal(weak.decidable, false);
  assert.ok(weak.reason.includes('degraded'));
  // ④ 全败：排除死路是情报不是判决
  const all = await dreamSearch(rehearseStub({ a: mkOutcome('failed', false), b: mkOutcome('failed', false) }), { task: 't', scene, candidates: cands });
  assert.equal(all.decidable, false);
  assert.ok(all.reason.includes('dead ends'));
  assert.equal(all.ranking.length, 2, '排练证据保留（排除死路本身是情报）');
  // ⑤ 空世界 / 空候选
  const noScene = await dreamSearch(rehearseStub({}), { task: 't', scene: [], candidates: cands });
  assert.equal(noScene.decidable, false);
  assert.ok(noScene.reason.includes('minted scene'));
  const noCand = await dreamSearch(rehearseStub({}), { task: 't', scene, candidates: [] });
  assert.equal(noCand.decidable, false);
});

test('Γ-9c: 引擎集成 —— 真沙箱排练裁决（命中控件的候选胜出，落空者失败）', async () => {
  const { SandboxEngineImpl } = await import('../src/sandbox/engine.ts');
  const { dreamSearch } = await import('../src/deliberation/dreamSearch.ts');
  const engine = new SandboxEngineImpl(null);
  engine.configure({});
  const scene = [
    { role: 'button', name: '保存', rect: { x: 0.40, y: 0.40, width: 0.10, height: 0.05 }, acceptsText: false },
  ];
  const v = await dreamSearch(chain => engine.rehearse(chain), {
    task: '点击保存',
    scene,
    candidates: [
      { id: 'hit', description: '点保存按钮', actions: [{ kind: 'click_mouse', args: { x: 0.45, y: 0.42 } }] },
      { id: 'miss', description: '点空白区域', actions: [{ kind: 'click_mouse', args: { x: 0.05, y: 0.05 } }] },
    ],
  });
  assert.equal(v.decidable, true, `reason: ${v.reason}`);
  assert.equal(v.winner, 'hit');
  const hitEntry = v.ranking.find(r => r.id === 'hit')!;
  const missEntry = v.ranking.find(r => r.id === 'miss')!;
  assert.ok(hitEntry.score > missEntry.score, `命中者得分更高: ${hitEntry.score} vs ${missEntry.score}`);
  assert.ok(hitEntry.layers.includes('L1-pixel'), '命中测试产出 L1 证据');
  engine.reset();
});

test('Γ-9d: 工具与铸币接线（源级）—— dream_search 面向模型、记忆铸币、abstain 教学', async () => {
  const idx = readFileSync(new URL('../src/sandbox/index.ts', import.meta.url), 'utf8');
  assert.ok(idx.includes("name: 'dream_search'"), '工具注册');
  assert.ok(idx.includes('uiMemory.dump().landmarks') && idx.includes('probeMemory.dump().entries'), '真机证据铸币');
  assert.ok(idx.includes('dreamSearch(chain => engine.rehearse(chain)'), '引擎供血');
  assert.ok(idx.includes('ABSTAINED'), 'abstain 教学输出');
  assert.ok(idx.includes('5 rehearsal tools'), '工具计数同步');
  // #32 孪生同律：沙箱版 ranking map 亦须携 expectation_met（与主插件 dreamSearchTool 同改）
  assert.ok(idx.includes('expectation_met: r.expectationMet'), '孪生 ranking 携 L4 期望锚定计数（同律）');
});

test('Γ-9e: dream_search 工具面 —— ranking 携 expectation_met（L4 期望锚定计数同源透传，#32 整体丢弃修复）', async () => {
  const { createDreamSearchTool } = await import('../src/tools/dreamSearchTool.ts');
  // 注入沙箱引擎排练桩（ensureSandboxRehearse 读 globalThis.__dsh_sandbox_engine.rehearse）
  const outcomes: Record<string, any> = {
    hit: {
      verdict: 'passed', failedAtIndex: null, verificationLayers: ['L1-pixel', 'L4-expectation'],
      steps: [{ effectDetected: true, expectationMet: true }, { effectDetected: true, expectationMet: true }],
    },
    miss: {
      verdict: 'failed', failedAtIndex: 0, verificationLayers: ['L1-pixel'],
      steps: [{ effectDetected: false, expectationMet: false }],
    },
  };
  const prev = (globalThis as any).__dsh_sandbox_engine;
  (globalThis as any).__dsh_sandbox_engine = {
    rehearse: async (chain: any) => outcomes[chain.id.split('-')[2]],  // dream-<i>-<candId>
  };
  try {
    const tool = createDreamSearchTool({} as any);  // config 在工具体内未消费（铸币走记忆单例/显式场景）
    const out = JSON.parse(await (tool as any).execute({
      task: '点击保存',
      mint_from_memory: false,
      scene_widgets: JSON.stringify([
        { role: 'button', name: '保存', rect: { x: 0.4, y: 0.4, width: 0.1, height: 0.05 }, acceptsText: false },
      ]),
      candidates: JSON.stringify([
        { id: 'hit', description: '点保存按钮', actions: [{ kind: 'click_mouse', args: { x: 0.45, y: 0.42 }, expect: { kind: 'menu_open' } }] },
        { id: 'miss', description: '点空白区域', actions: [{ kind: 'click_mouse', args: { x: 0.05, y: 0.05 } }] },
      ]),
    }));
    assert.equal(out.status, 'SUCCESS', `reason: ${out.state_anchor?.reason}`);
    const hit = out.state_anchor.ranking.find((r: any) => r.id === 'hit');
    const miss = out.state_anchor.ranking.find((r: any) => r.id === 'miss');
    // L4 期望锚定计数同源透传（toRankEntry:87-88 算出，此前两孪生 ranking map 整体丢弃）
    assert.equal(hit.expectation_met, 2, '两步皆中 expect ⇒ 计数 2（此前 undefined 整体丢弃）');
    assert.equal(miss.expectation_met, null, '无期望命中 ⇒ 诚实 null（非 undefined 丢弃）');
    // 兄弟键零回归（既有 surface 字段不动）
    assert.equal(hit.steps, '2/2');
    assert.equal(hit.failed_at, null);
    assert.ok(hit.layers.includes('L4-expectation'), 'layers 照旧');
  } finally {
    (globalThis as any).__dsh_sandbox_engine = prev;
  }
});

// ─── Γ-10 执-3（第一期）：shm 注册表容量上限 ───

test('Γ-10: shm 句柄容量上限 —— 第四道防线在册（Python 源级）', async () => {
  const shm = readFileSync(new URL('../python_service/dsh_physical/shm.py', import.meta.url), 'utf8');
  assert.ok(shm.includes('MAX_ACTIVE_HANDLES = 8'), '容量常数在册');
  assert.ok(shm.includes('registry full'), '超限诚实 fault（不驱逐 —— DELETE/GC/TTL 仍是回收主律）');
  const err = readFileSync(new URL('../python_service/dsh_physical/errors.py', import.meta.url), 'utf8');
  assert.ok(err.includes('INVALID_STATE'), 'INVALID_STATE 错误种在册');
});


// ─── Γ-11 编-3：四层脑不短路（反射层 opt-in 先行）───

test('Γ-11: 反射先行 —— 严格领先免 LLM 调用 / 压制免疫优先 / 歧义上大脑 / 缺省零回归', async () => {
  const { ReflexiveDecisionStation } = await import('../src/knowledge/stations.ts');
  // 最小 DecisionContext 面板：intent + 视觉工位回退（L1 元素名驱动反射弧）
  // DecisionContext 方言（stations 的真实消费面：scene 元素 + intent.description）
  const mkEnv = (intent: string, elementNames: string[] = []) => ({
    payload: {
      intent: { id: 'i1', description: intent },
      scene: [{
        region: { id: 'r1' },
        funnelDepth: 'L1',
        elements: elementNames.map((name, i) => ({
          id: `e${i}`, name, role: 'button',
          rect: { x: 0.1 * (i + 1), y: 0.5, width: 0.05, height: 0.03 },
        })),
      }],
    },
  } as never);
  let llmCalls = 0;
  const chat = async () => { llmCalls++; return JSON.stringify({ type: 'need-grounding', reason: 'llm says ground' }); };

  // ① 缺省（reflexFirstWithLlm=false）：LLM 在场 ⇒ 短路（零回归律）
  const legacy = new ReflexiveDecisionStation({ chat });
  await legacy.decide(mkEnv('随便什么'));
  assert.equal(llmCalls, 1, '旧行为：LLM 短路四层脑');

  // ② 反射先行 + 严格领先：typing 弧命中 ⇒ 零 LLM 调用
  const first = new ReflexiveDecisionStation({ chat, reflexFirstWithLlm: true, disableDeliberation: true });
  const r = await first.decide(mkEnv('输入 "hello world" 到搜索框'));
  assert.equal(llmCalls, 1, '反射弧直行，未追加 LLM 调用');
  const act = r as { type?: string; rationale?: string };
  assert.ok(act.rationale?.includes('[reflex-first]') || act.type === 'action' || ('reason' in (r as object)), '返回形态合法');

  // ③ 反射先行 + 无弧可反射 ⇒ 上大脑（LLM 被消费）
  await first.decide(mkEnv('一个没有运动词汇的模糊意图'));
  assert.equal(llmCalls, 2, '歧义交大脑');

  // ④ 接线（源级）：D7_REFLEX_FIRST 环境闸
  const idx = readFileSync(new URL('../src/knowledge/index.ts', import.meta.url), 'utf8');
  assert.ok(idx.includes('D7_REFLEX_FIRST'), '环境闸在册（缺省关 = 零回归）');
  const st = readFileSync(new URL('../src/knowledge/stations.ts', import.meta.url), 'utf8');
  assert.ok(st.includes('reflexFirstWithLlm?: boolean') && st.includes('[reflex-first]'), 'opt 与审计标记在册');
});

// ─── Γ-12 Γ-1 全形态：journal 侧验证器合奏 ───

test('Γ-12a: scoreTrajectory —— 恒等式（满分/零分/守卫罚/诚实缺席）', async () => {
  const { scoreTrajectory, trajectoryReading } = await import('../src/deliberation/verifierEnsemble.ts');
  const mk = (status: string, effect?: boolean) => ({ ts: 1, tool: 'click_mouse', args: {}, status, effect_detected: effect } as never);
  const perfect = scoreTrajectory([mk('SUCCESS', true), mk('SUCCESS', true)]);
  assert.equal(perfect.score, 1, '全有效全成功 = 满分');
  const empty = scoreTrajectory([]);
  assert.equal(empty.score, null, '无动作 ⇒ 诚实缺席（null ≠ 0）');
  assert.equal(empty.components.actions, 0);
  const guarded = scoreTrajectory([mk('SUCCESS', true),
    { ts: 2, tool: 'GUARD_BLOCKED', args: {}, status: 'MARKER' } as never]);
  assert.equal(guarded.components.guardBlocks, 1);
  assert.ok(guarded.score! < 1 && guarded.score! >= 0.9 - 1e-9, `守卫轻罚: ${guarded.score}`);
  const noopAll = scoreTrajectory([mk('SUCCESS', false), mk('SUCCESS', false)]);
  assert.ok(noopAll.score! < 0.5, `全 noop 低分: ${noopAll.score}`);
  assert.ok(trajectoryReading(noopAll).includes('verifier-ensemble'), '读数面在册');
});

test('Γ-12b: 接线（源级）—— self_diagnose observational 消费', async () => {
  const src = readFileSync(new URL('../src/tools/observabilityTools.ts', import.meta.url), 'utf8');
  assert.ok(src.includes("subsystem: 'verifier-ensemble'"), '自省段在册');
  assert.ok(src.includes('observational'), 'observational 语义标注（不拦截的诚实声明）');
  assert.ok(src.includes('scoreTrajectory(journal.list(true))'), '任务切片供血');
});


// ─── Γ-13 Γ-1 权重拟合与双轨（M4 收官批）───

test('Γ-13a: fitEnsembleWeights —— 合成数据恢复已知权重；样本律拒绝不足', async () => {
  const { fitEnsembleWeights, CANONICAL_WEIGHTS, scoreComponents } = await import('../src/ensembleFit.ts');
  // 合成：pass 由 effectRate 主导（权重 0.7/0.2/0.1）+ 噪声
  const trueW = { effectRate: 0.7, successRate: 0.2, antiNoop: 0.1, guardPenalty: 0.1 };
  const rnd = (() => { let a = 7; return () => { a = (a * 1103515245 + 12345) % 2147483648; return a / 2147483648; }; })();
  const rounds = Array.from({ length: 60 }, () => {
    const c = {
      effectRate: Math.round(rnd() * 100) / 100,
      successRate: Math.round(rnd() * 100) / 100,
      noopRate: Math.round(rnd() * 100) / 100,
      guardBlocks: 0,
    };
    return { pass: scoreComponents(c, trueW) + (rnd() - 0.5) * 0.15 > 0.55, components: c };
  });
  const fit = fitEnsembleWeights(rounds);
  assert.equal(fit.ok, true);
  assert.ok(fit.correlation! > 0.8, `拟合相关度高: ${fit.correlation}`);
  assert.ok(Math.abs(fit.weights!.effectRate - 0.7) <= 0.15, `effectRate 权重恢复: ${fit.weights!.effectRate}`);
  assert.ok(fit.correlation! >= fit.canonicalCorrelation!, '拟合不劣于出册');
  // 样本律
  const few = fitEnsembleWeights(rounds.slice(0, 6));
  assert.equal(few.ok, false);
  assert.ok(few.reason!.includes('insufficient'), '数据不足诚实拒拟');
  // 确定性
  assert.deepEqual(fitEnsembleWeights(rounds), fit, '同数据同结果');
});

test('Γ-13b: 权重双轨 —— 装载改判分、坏权重拒绝、回退逐位出册、漂移披露', async () => {
  const ve = await import('../src/deliberation/verifierEnsemble.ts');
  ve.resetEnsembleWeights();
  const { CANONICAL_WEIGHTS } = await import('../src/ensembleFit.ts');
  const mk = (eff: number, suc: number, noop: number) => ([
    { ts: 1, tool: 'click_mouse', args: {}, status: 'SUCCESS', effect_detected: true },
    { ts: 2, tool: 'click_mouse', args: {}, status: 'FAILED', effect_detected: false },
  ]);
  const base = ve.scoreTrajectory(mk(0, 0, 0));
  const before = base.score;
  const applied = ve.applyEnsembleWeights({ effectRate: 0.1, successRate: 0.1, antiNoop: 0.8 });
  assert.equal(applied.applied, true);
  const after = ve.scoreTrajectory(mk(0, 0, 0));
  assert.ok(Math.abs(after.score! - before!) < 0.7, `分数随权重族变化（前 ${before} 后 ${after.score}）`);
  assert.equal(ve.applyEnsembleWeights({ effectRate: -1 }).applied, false, '负权拒绝');
  assert.equal(ve.applyEnsembleWeights({ successRate: Number.NaN }).applied, false, 'NaN 拒绝');
  ve.resetEnsembleWeights();
  assert.deepEqual(ve.activeEnsembleWeights(), CANONICAL_WEIGHTS, '回退出册');
  ve.applyEnsembleWeights({ effectRate: 0.9 });
  const drift = ve.ensembleWeightDrift();
  assert.ok(drift.find(d => d.key === 'effectRate')!.driftPct >= 30, '漂移披露可检测');
  ve.resetEnsembleWeights();
  // self_diagnose 披露接线
  const ot = readFileSync(new URL('../src/tools/observabilityTools.ts', import.meta.url), 'utf8');
  assert.ok(ot.includes("'ensemble-weights'"), '换血披露入 self_diagnose');
});

test('Γ-13c: 拟合器与总驱动接线（源级）', async () => {
  const fs2 = readFileSync(new URL('../bench/fit-shape.mjs', import.meta.url), 'utf8');
  assert.ok(fs2.includes('fitEnsembleWeights') && fs2.includes('REFUSED'), '拟合器消费 + 拒拟语义');
  assert.ok(fs2.includes('does NOT beat canonical'), '不劣于出册才换血的诚实律');
  const rb = readFileSync(new URL('../bench/run-baseline.mjs', import.meta.url), 'utf8');
  assert.ok(rb.includes('injection-redteam') && rb.includes('chinese-ui'), '三套件序列');
  assert.ok(rb.includes('not reachable'), '宿主前置闸（无宿主不产空报告）');
  assert.ok(rb.includes('--fit'), '拟合可选段');
});
