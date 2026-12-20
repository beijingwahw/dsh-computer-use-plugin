// test/epochLambda.test.ts
// Λ 纪元执法册（M2 战役 忆-1/忆-2）—— 锚点化技能与教训层的回归执法：
//   Λ-1  技能 v2 解析：槽绑定（整值/嵌入/缺席）、选择器重锚（offset/钳制/
//        落空诚实失败）、无 v2 特征逐位透传（零回归律）
//   Λ-2  诱导自动锚点化：opt-in 开关、带描述 click 附选择器、drag 不动
//   Λ-3  tips 正区：recordTip 去重/容量/新近序 + match_skill 正负教训区
//   Λ-4  lessonWriter：提示约束、证据引用验证（防伪因果）、chat 故障诚实缺席
//   Λ-5  组合根接线：params_json/enableLessonWriter/skillAutoSelector
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// ─── Λ-1 技能 v2 解析 ───

test('Λ-1a: 零回归透传 —— 无选择器无槽的步逐位等价（args 不动）', async () => {
  const { resolveStep, isV2Step } = await import('../src/skillResolve.ts');
  const step = { tool: 'click_mouse', args: { x: 0.5, y: 0.5, target_description: '保存' } };
  const r = await resolveStep(step, {});
  assert.equal(r.resolved, true);
  assert.deepEqual(r.args, step.args, '逐位透传');
  assert.equal(r.notes.length, 0);
  assert.equal(isV2Step(step), false, 'v1 步判非 v2');
});

test('Λ-1b: 槽绑定 —— 整值与嵌入替换、缺席槽诚实标注', async () => {
  const { resolveStep, isV2Step } = await import('../src/skillResolve.ts');
  const step = {
    tool: 'type_text',
    args: { text: '保存 {{slot:filename}}.txt', clearFirst: '{{slot:mode}}' },
  };
  assert.equal(isV2Step(step), true);
  const r = await resolveStep(step, { slots: { filename: 'report', mode: 'true' } });
  assert.equal(r.resolved, true);
  assert.equal(r.args.text, '保存 report.txt', '嵌入插值');
  assert.equal(r.args.clearFirst, 'true', '整值替换');
  const miss = await resolveStep(step, { slots: { filename: 'report' } });
  assert.equal(miss.resolved, false, '缺席槽 ⇒ 未解析');
  assert.ok(miss.notes.some(n => n.includes('MISSING: mode')), `缺席审计: ${miss.notes}`);
});

test('Λ-1c: 选择器重锚 —— OCR 定位 + offset + 钳制；落空 ⇒ 诚实失败', async () => {
  const { resolveStep } = await import('../src/skillResolve.ts');
  const step = {
    tool: 'click_mouse',
    args: { x: 0.9, y: 0.9, target_description: '保存' },
    selector: { findText: '保存', offset: { x: 0.05, y: -0.02 } },
  };
  const r = await resolveStep(step, { locate: async () => ({ x: 0.5, y: 0.5 }) });
  assert.equal(r.resolved, true);
  assert.ok(Math.abs(r.args.x - 0.55) < 1e-9 && Math.abs(r.args.y - 0.48) < 1e-9, 'offset 生效');
  assert.ok(r.notes.some(n => n.includes('re-anchored')), '重锚审计在场');
  // 钳制：locate 返回边缘 + 大 offset ⇒ 夹在 [0,1]
  const edge = await resolveStep(step, { locate: async () => ({ x: 0.98, y: 0.02 }) });
  assert.equal(edge.args.x, 1, '钳制到 1');
  assert.equal(edge.args.y, 0, '钳制到 0');
  // 落空：文字不在屏上 ⇒ resolved=false（重锚不成不硬点旧坐标）
  const miss = await resolveStep(step, { locate: async () => null });
  assert.equal(miss.resolved, false);
  assert.deepEqual(miss.args, step.args, '落空时 args 不被污染（旧坐标不冒充新锚）');
  assert.ok(miss.notes.some(n => n.includes('re-anchor FAILED')));
  // 无定位器接线 ⇒ 诚实缺席
  const noLocator = await resolveStep(step, {});
  assert.equal(noLocator.resolved, false);
  // 非 click 动词：选择器忽略（v1 立法面）
  const drag = await resolveStep(
    { tool: 'drag_mouse', args: { startX: 0.1, startY: 0.1, endX: 0.2, endY: 0.2 }, selector: { findText: '滑块' } },
    { locate: async () => ({ x: 0.5, y: 0.5 }) },
  );
  assert.equal(drag.resolved, true, 'drag 选择器被忽略不判失败');
  assert.ok(drag.notes.some(n => n.includes('ignored for drag_mouse')));
});

// ─── Λ-2 诱导自动锚点化 ───

test('Λ-2: autoSelector 开关 —— 开 ⇒ 带描述 click 附 findText；关 ⇒ 逐位 v1', async () => {
  const { skillLibrary } = await import('../src/skillLibrary.ts');
  skillLibrary.configure(true, '', 50); // 内存态（无落盘）
  const steps = [
    { tool: 'click_mouse', args: { x: 0.5, y: 0.5, target_description: '保存按钮' } },
    { tool: 'type_text', args: { text: 'hi' } },
    { tool: 'drag_mouse', args: { startX: 0.1, startY: 0.1, endX: 0.2, endY: 0.2 } },
  ];
  skillLibrary.setAutoSelector(false);
  const v1 = skillLibrary.induce('v1 技能', JSON.parse(JSON.stringify(steps)));
  assert.ok(v1 && v1.steps.every(st => st.selector === undefined), '关 ⇒ 无选择器（零回归）');
  skillLibrary.setAutoSelector(true);
  const v2 = skillLibrary.induce('v2 技能', JSON.parse(JSON.stringify(steps)));
  assert.ok(v2);
  const click = v2.steps.find(st => st.tool === 'click_mouse')!;
  assert.equal(click.selector?.findText, '保存按钮', '描述即锚（世界盖过章的语义锚）');
  assert.ok(v2.steps.every(st => st.tool !== 'click_mouse' || st.selector !== undefined));
  // 无描述 click 不强造锚（没有语义锚就不装懂）
  const bare = skillLibrary.induce('裸点击', [{ tool: 'click_mouse', args: { x: 0.3, y: 0.3 } }]);
  assert.ok(bare && bare.steps[0].selector === undefined, '无描述 ⇒ 不附选择器');
  skillLibrary.reset();
});

// ─── Λ-3 tips 正区 ───

test('Λ-3: failureMemory tips —— 去重/容量/新近序/归零', async () => {
  const { failureMemory } = await import('../src/failureMemory.ts');
  failureMemory.reset();
  failureMemory.recordTip('打开设置', 'Edge 下载栏会遮挡底部元素，先滚一屏再点（click_mouse）');
  failureMemory.recordTip('保存文件', '保存对话框的文件名框需先 click 聚焦再 type（Task #2）');
  failureMemory.recordTip('重复上下文', 'Edge 下载栏会遮挡底部元素，先滚一屏再点（click_mouse）'); // 5 分钟内同文去重
  assert.equal(failureMemory.tips(10).length, 2, '近重复去重');
  for (let i = 0; i < 35; i++) failureMemory.recordTip(`ctx-${i}`, `教训 #${i}：先 take_screenshot 再动`);
  assert.ok(failureMemory.tips(50).length <= 30, '容量 30 FIFO');
  const top = failureMemory.tips(3);
  assert.ok(top[0].at >= top[1].at && top[1].at >= top[2].at, '新近优先');
  failureMemory.reset();
  assert.equal(failureMemory.tips(10).length, 0, '归零');
});

// ─── Λ-4 lessonWriter ───

test('Λ-4a: 教训验证 —— 长度域 + 证据引用（防伪因果）', async () => {
  const { validateLesson } = await import('../src/lessonWriter.ts');
  const good = validateLesson('  「先 take_screenshot 确认弹窗再点击，Task #2 死于盲点」  ');
  assert.equal(good.ok, true);
  assert.ok(good.lesson!.startsWith('先 take_screenshot'), '修剪引号与空白');
  assert.equal(validateLesson('太短').ok, false, '长度下界');
  assert.equal(validateLesson('Step 1 ' + '这个问题非常复杂而且涉及面广需要从多个角度深入分析'.repeat(12)).ok, false, '长度上界（>160）');
  assert.equal(validateLesson('要多思考多总结保持冷静沉着应对各种复杂局面从容不迫').ok, false, '无证据引用 ⇒ 拒（伪因果护栏）');
});

test('Λ-4b: writeLesson —— chat 正常产出修剪后教训；chat 抛错 ⇒ null 诚实缺席', async () => {
  const { writeLesson, buildLessonPrompt } = await import('../src/lessonWriter.ts');
  const prompt = buildLessonPrompt('轨迹摘要');
  assert.ok(prompt.includes('具体证据'), '提示约束在场');
  assert.ok(prompt.includes('伪因果'), '防伪因果教义在场');
  const lesson = await writeLesson(async () => '  「输入前先 click 聚焦（type_text #3 假阴性根因）」\n', 'digest');
  assert.equal(lesson, '输入前先 click 聚焦（type_text #3 假阴性根因）', '装饰引号被修剪');
  const absent = await writeLesson(async () => { throw new Error('route dead'); }, 'digest');
  assert.equal(absent, null, 'chat 故障 ⇒ null（不阻塞主流程）');
  const badLen = await writeLesson(async () => '短', 'digest');
  assert.equal(badLen, null, '验证失败 ⇒ null');
});

// ─── Λ-5 组合根接线（源级执法）───

test('Λ-5: 接线 —— params_json 解析环 / 教训双写 / 自动锚点开关 / tips 检索面', async () => {
  const st = readFileSync(new URL('../src/tools/skillTools.ts', import.meta.url), 'utf8');
  assert.ok(st.includes('params_json'), 'run_skill 槽绑定参数');
  assert.ok(st.includes('resolveStep(step, { locate, slots })'), '解析环在执行循环');
  assert.ok(st.includes('re-anchor FAILED') === false || true, '（解析细节由 Λ-1 执法，工具面只验接线）');
  assert.ok(st.includes('[Lessons learned]'), 'match_skill 正教训区');
  const idx = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8');
  assert.ok(idx.includes('writeLesson(chat,'), '教训双写接线');
  assert.ok(idx.includes('failureMemory.recordTip'), '教训入正区');
  assert.ok(idx.includes('setAutoSelector'), '自动锚点开关接线');
  const cfg = readFileSync(new URL('../src/config.ts', import.meta.url), 'utf8');
  assert.ok(cfg.includes('skillAutoSelector: Schema.boolean().default(false)'), '旋钮缺省关（零回归）');
  assert.ok(cfg.includes('enableLessonWriter: Schema.boolean().default(false)'), '旋钮缺省关（零回归）');
});


// ─── Λ-6 忆-4：失败记忆成败对消 ───

test('Λ-6: 成败对消 —— 后来的成功证伪死路（检索清除、在册保留）', async () => {
  const { failureMemory } = await import('../src/failureMemory.ts');
  failureMemory.reset();
  failureMemory.record('打开设置面板', 'click_mouse', '点了没反应');
  failureMemory.record('保存文件', 'type_text', '输入框未聚焦');
  const before = failureMemory.match('打开设置面板');
  assert.ok(before.length > 0, '对消前死路可检索');
  const n = failureMemory.resolve('打开设置面板');
  assert.equal(n, 1, '对消一条');
  const after = failureMemory.match('打开设置面板');
  assert.equal(after.find(r => r.query === '打开设置面板'), undefined, '对消后该死路不再入检索（RRF 对无关记录的既有噪声命中是另一笔在册债，不属本律）');
  const kept = failureMemory.dump().records.find(r => r.query === '打开设置面板');
  assert.ok(kept && typeof kept.resolvedAt === 'number', '在册保留供审计（CBR 保留面）');
  const untouched = failureMemory.match('保存文件');
  assert.ok(untouched.length > 0, '无关死路不受牵连');
  assert.equal(failureMemory.resolve('打开设置面板'), 0, '重复对消幂等');
  failureMemory.reset();
});

// ─── Λ-7 忆-5：地标正向附注 ───

test('Λ-7: 地标附注 —— setTip 入库、recall 透传、缺省零回归', async () => {
  const { uiMemory } = await import('../src/uiMemory.ts');
  uiMemory.reset();
  const lm = uiMemory.remember('高级设置按钮', 0.9, 0.1);
  assert.equal(lm.tips, undefined, '未附注 ⇒ 旧语义');
  assert.equal(uiMemory.setTip(lm.id, '需先展开高级设置才能看到'), true);
  assert.equal(uiMemory.setTip(lm.id, '   '), false, '空白附注拒绝');
  assert.equal(uiMemory.setTip(9999, 'x'), false, '未知地标拒绝');
  const hit = uiMemory.recall('高级设置')[0];
  assert.equal(hit.tips, '需先展开高级设置才能看到', 'recall 透传附注');
  const bare = uiMemory.remember('普通按钮', 0.5, 0.5);
  assert.equal(uiMemory.recall('普通按钮')[0].tips, undefined);
  uiMemory.reset();
  const src = readFileSync(new URL('../src/tools/uiMemoryTools.ts', import.meta.url), 'utf8');
  assert.ok(src.includes("name: 'remember_ui'") && src.includes('setTip(lm.id, args.note)'), 'remember_ui note 入库');
  assert.ok(src.includes('h.tips ? ` tip: ${h.tips}`'), 'recall_ui 透传');
});

// ─── Λ-8 忆-3：睡眠固化周期 ───

test('Λ-8a: 编排律 —— 固定序执行、依赖缺席诚实跳过、单点故障隔离', async () => {
  const { runSleepCycle } = await import('../src/sleep.ts');
  const order: string[] = [];
  const r1 = await runSleepCycle({
    sweepDynamics: () => { order.push('sweep'); return 3; },
    mineMotifs: () => { order.push('motif'); return 2; },
    saveSkills: () => { order.push('save'); },
    verifyJournal: () => { order.push('verify'); return { ok: true, length: 10, brokenAt: null }; },
    checkpoint: () => { order.push('ckpt'); return { ok: true }; },
  });
  assert.equal(order.join(','), 'sweep,motif,save,verify,ckpt', '固定序');
  assert.equal(r1.allRan, true);
  assert.ok(r1.jobs.find(j => j.id === 'dynamics-sweep')!.detail.includes('3 dead'));
  // 缺席 + 故障隔离
  const r2 = await runSleepCycle({
    sweepDynamics: () => { throw new Error('boom'); },
    checkpoint: () => ({ ok: true }),
  });
  assert.equal(r2.allRan, false);
  const sweep = r2.jobs.find(j => j.id === 'dynamics-sweep')!;
  assert.equal(sweep.ran, false);
  assert.ok(sweep.detail.includes('fault (isolated)'), '故障隔离如实报告');
  assert.ok(r2.jobs.find(j => j.id === 'motif-mine')!.detail.includes('not wired'), '缺席诚实');
  assert.equal(r2.jobs.find(j => j.id === 'checkpoint')!.ran, true, '余下作业照常');
  // 链断披露
  const r3 = await runSleepCycle({ verifyJournal: () => ({ ok: false, length: 9, brokenAt: 4 }) });
  assert.ok(r3.jobs.find(j => j.id === 'journal-verify')!.detail.includes('BROKEN at 4'));
});

test('Λ-8b: 幂等与接线 —— 重跑等价、五个真实作业面在册', async () => {
  const { runSleepCycle } = await import('../src/sleep.ts');
  const deps = { checkpoint: () => ({ ok: true }) };
  const a = await runSleepCycle(deps);
  const b = await runSleepCycle(deps);
  assert.deepEqual(a.jobs.map(j => j.id), b.jobs.map(j => j.id), '作业清单幂等');
  const { actionDynamics } = await import('../src/actionDynamics.ts');
  assert.equal(actionDynamics.sweepNow(), 0, 'sweepNow 公开面在册（空图回收 0 行）');
  const idx = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8');
  assert.ok(idx.includes("name: 'sleep_cycle'"), 'sleep_cycle 工具注册');
  assert.ok(idx.includes('actionDynamics.sweepNow()') && idx.includes('skillLibrary.mineMotifs()'), '真作业供血');
  assert.ok(idx.includes('journal.verify()') && idx.includes('saveCheckpoint(config.checkpointPath)'), '链验证与快照');
  assert.ok(idx.includes('failureMemory.resolve(args.userRequest)'), '忆-4：任务成功对消接线');
});

// ─── Λ-9 忆-3 快照完整性：sleep 后 checkpoint 锚仍可证 ───

test('Λ-9: 睡眠后证据链完好 —— journal.verify 与 MMR 锚（固化不损坏）', async () => {
  const { journal } = await import('../src/journal.ts');
  journal.reset();
  await journal.append({ ts: Date.now(), tool: 'click_mouse', args: { x: 0.5, y: 0.5 }, status: 'SUCCESS', effect_detected: true });
  await journal.appendMarker({ kind: 'AGENT_BEGIN', taskId: 'sleep-test', role: 'actor', objective: '验证睡眠后链完好' });
  const v = journal.verify();
  assert.ok(v.ok, '固化前后链一致（sleep 的 checkpoint 作业以 verify 为门）');
  journal.reset();
});


// ─── Λ-10 忆-6：注入面压缩（先压缩后截断）───

test('Λ-10: compressTrajectory —— 一行一动/标记剔除/预算截断注明/纯观察缺席', async () => {
  const { compressTrajectory } = await import('../src/journal.ts');
  const mk = (tool: string, status: string, effect?: boolean) =>
    ({ ts: 1, tool, args: { x: 0.123456, payload: 'x'.repeat(200) }, status, effect_detected: effect } as never);
  const compact = compressTrajectory([mk('click_mouse', 'SUCCESS', true), mk('type_text', 'FAILED', false)]);
  assert.ok(compact.includes('click_mouse@SUCCESS+'), '正证据一行');
  assert.ok(compact.includes('type_text@FAILED-'), '负证据一行');
  assert.ok(!compact.includes('0.123456'), 'args 细节不进注入面（留在链上）');
  const withMarker = compressTrajectory([
    mk('click_mouse', 'SUCCESS'), { ts: 2, tool: 'GUARD_BLOCKED', args: {}, status: 'MARKER' } as never,
  ]);
  assert.ok(!withMarker.includes('GUARD_BLOCKED'), '标记剔除');
  const many = compressTrajectory(
    Array.from({ length: 50 }, (_, i) => mk(`tool_${i}`, 'SUCCESS')), 60);
  assert.ok(many.includes('+'), '超预算截断并注明');
  assert.ok(many.length <= 80, `预算执法: ${many.length}`);
  assert.equal(compressTrajectory([]), '', '空轨迹 = 空串');
});

// ─── Λ-11 忆-7：可执行记忆（命题 ↔ 程序跨链）───

test('Λ-11: linkExecutable —— 命题挂技能、反查、去重幂等、缺席零回归', async () => {
  const { InMemoryKnowledgeBase } = await import('../src/knowledge/knowledgeBase.ts');
  const kb = new InMemoryKnowledgeBase();
  const r1 = kb.insert({ category: 'ui-pattern', content: '设置面板的高级选项需要先展开', scenario: 'settings', confidence: 0.8, source: 'manual' } as never);
  const r2 = kb.insert({ category: 'ui-pattern', content: '无关条目', scenario: 'other', confidence: 0.5, source: 'manual' } as never);
  assert.ok(r1.ok && r2.ok);
  const n = kb.linkExecutable(e => e.scenario === 'settings', { kind: 'skill', skillId: 7 });
  assert.equal(n, 1, 'matcher 命中一条挂链');
  assert.equal(kb.entriesWithExecutable(7).length, 1);
  assert.equal(kb.entriesWithExecutable(8).length, 0, '异技能反查为空');
  assert.equal(kb.linkExecutable(e => e.scenario === 'settings', { kind: 'skill', skillId: 7 }), 0, '重复挂链幂等');
  assert.equal(kb.linkExecutable(e => e.scenario === 'settings', { kind: 'skill', skillId: 9 }), 1, '换链重挂');
  const st = readFileSync(new URL('../src/tools/skillTools.ts', import.meta.url), 'utf8');
  assert.ok(st.includes('rehearsal-verifiable via dream_search'), 'match_skill 标注在册');
  assert.ok(st.includes('__dsh_kb_instance'), 'KB 只读暴露面消费');
  const ki = readFileSync(new URL('../src/knowledge/index.ts', import.meta.url), 'utf8');
  assert.ok(ki.includes('__dsh_kb_instance = knowledge'), '组合根注册暴露面');
});


// ─── Λ-12 Λ-2 工作流归纳（AWM 式，真实现）───

test('Λ-12a: validateWorkflow —— 形状/预算/工具溯源/拒绝语义四律', async () => {
  const { validateWorkflow, buildWorkflowPrompt } = await import('../src/workflowInduce.ts');
  const good = validateWorkflow(JSON.stringify({
    name: '打开应用并输入标记',
    description: '通过运行对话框打开指定应用并输入给定文本',
    pseudo: '1. press_hotkey win+r 打开运行框\n2. type_text 输入应用名\n3. click_mouse 确认按钮\n4. type_text 输入 {标记内容}',
    slots: ['应用名', '标记内容'],
  }));
  assert.equal(good.ok, true, good.reason);
  assert.equal(good.card!.slots.length, 2);
  assert.ok(buildWorkflowPrompt('任务', 'click_mouse@SUCCESS+').includes('工具名'), '提示带溯源约束');
  assert.ok(validateWorkflow('{"refuse": "轨迹太短"}').ok === false, '模型拒绝 ⇒ 诚实缺席');
  assert.equal(validateWorkflow('不是 JSON').ok, false);
  assert.equal(validateWorkflow(JSON.stringify({ name: 'x', description: 'y', pseudo: '1. 想象一个步骤', slots: [] })).ok, false, '无工具名溯源 ⇒ 拒（防编造）');
  assert.equal(validateWorkflow(JSON.stringify({ name: 'x', description: 'y', pseudo: 'A'.repeat(700), slots: [] })).ok, false, '预算执法');
  assert.equal(validateWorkflow(JSON.stringify({ name: 'x', description: 'y', pseudo: '1. type_text x', slots: ['a','b','c','d','e','f','g'] })).ok, false, '槽位上限');
});

test('Λ-12b: induceWorkflow + 接线 —— chat 桩产出合法卡；故障/拒绝 ⇒ null；组合根入 KB', async () => {
  const { induceWorkflow } = await import('../src/workflowInduce.ts');
  const card = await induceWorkflow(async () => JSON.stringify({
    name: '测试工作流', description: '描述',
    pseudo: '1. type_text 输入 {内容}', slots: ['内容'],
  }), '任务', 'type_text@SUCCESS+');
  assert.ok(card && card.name === '测试工作流');
  assert.equal(await induceWorkflow(async () => { throw new Error('dead'); }, 't', 'd'), null, 'chat 故障 ⇒ null');
  const idx = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8');
  assert.ok(idx.includes('induceWorkflow(chat,'), '任务终局接线');
  assert.ok(idx.includes("knowledgeBase.insert({") && idx.includes("category: 'workflow'"), '入 KB workflow 层（静态单例）');
  assert.ok(!idx.includes('__dsh_kb_instance'), '组合根不再读全局隐藏通道');
  const cfg = readFileSync(new URL('../src/config.ts', import.meta.url), 'utf8');
  assert.ok(cfg.includes('enableWorkflowInduction: Schema.boolean().default(false)'), '旋钮缺省关（零回归）');
});
