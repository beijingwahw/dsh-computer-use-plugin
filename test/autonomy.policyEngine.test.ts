// test/autonomy.policyEngine.test.ts
// 纪元 Φ（Φ-3 · 自主判断中枢）：policyEngine 全离线验证 —— 假 client 注入，绝不联网。
// 覆盖：七级确定性决策序 ①弹窗 ②判据匹配点击 ③文本宣称 ④僵局切换 ⑤技能召回
// ⑥预算升级 ⑦云脑兜底/未配置降级；关键词提取（中文 2-gram / 英文单词 / 停用词 /
// 纯数字 / 纪元 Δ WeakMap 缓存契约）；弹窗确认词面扩表（确定/同意/是/yes + 反例
// 取消/否/稍后仍走 Esc）；不确定判定（低置信 / 候选并列）与云脑咨询命中 / 越界回退 /
// 失败回退 / 异常回退；rationale / expectedEffect 非空与 utility 值域不变式。
// ΝΩ-10（决策面五合一）追加：② 候选透出（candidates 产出与缺席回退）、②′
// type/drag 产生通道（引号/后缀载荷正反例、drag 双落点锚定）、④ 三级退避
// （scroll→inspect→hotkey Tab 环回、Esc 不进轮换家族）、并列破平新鲜度端到端。
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  PolicyEngine,
  extractGoalKeywords,
  type AutonomyActionKind,
  type PolicyAction,
  type PolicyContext,
} from '../src/autonomy/policyEngine.ts';
import { resetGlmClient, type GlmClient as GlmClientLike } from '../src/vlm/glmClient.ts';
import type { SnapshotElement, WorldSnapshot } from '../src/autonomy/worldSnapshot.ts';
import type { GoalSpec, GoalProgress } from '../src/autonomy/goalState.ts';
import { buildCandidates } from '../src/autonomy/policyEngineUtil.ts';

// ─── 假件与工厂 ───

/** 假 chatJson 响应 —— 与 GlmClient.chatJson 契约同构 */
interface ChatJsonResp { ok: boolean; value?: unknown; error?: string; raw: string }

/** 注入用假 client —— 只实现 policyEngine 消费的 chatJson，并捕获每次请求 */
function fakeClient(
  respond: (call: { prompt: string; images: unknown[] }) => ChatJsonResp | Promise<ChatJsonResp>,
): { client: GlmClientLike; calls: Array<{ prompt: string; images: unknown[] }> } {
  const calls: Array<{ prompt: string; images: unknown[] }> = [];
  const stub = {
    chatJson: async (req: { prompt?: unknown; images?: unknown }): Promise<ChatJsonResp> => {
      const call = {
        prompt: typeof req.prompt === 'string' ? req.prompt : '',
        images: Array.isArray(req.images) ? req.images : [],
      };
      calls.push(call);
      return respond(call);
    },
  };
  return { client: stub as unknown as GlmClientLike, calls };
}

/** 恒成功的假 client（大多数用例只关决策序本身，不关云脑） */
function idleClient(): { client: GlmClientLike; calls: Array<{ prompt: string; images: unknown[] }> } {
  return fakeClient(() => ({ ok: true, raw: '', value: { index: 0, reason: 'unused' } }));
}

/** 元素工厂 —— bbox 缺省 {10,20,110,60}，center 取几何中心 */
function elem(label: string, o: Partial<SnapshotElement> = {}): SnapshotElement {
  const bbox = o.bbox ?? { x0: 10, y0: 20, x1: 110, y1: 60 };
  return {
    label,
    role: o.role ?? 'button',
    bbox,
    center: o.center ?? { x: (bbox.x0 + bbox.x1) / 2, y: (bbox.y0 + bbox.y1) / 2 },
    confidence: o.confidence ?? 0.8,
    source: o.source ?? 'local',
    interactive: o.interactive === undefined ? true : o.interactive,
  };
}

/** 快照工厂 —— 除覆盖项外全部取安静缺省（无弹窗 / 无聚焦 / 无降级） */
function snap(o: Partial<WorldSnapshot> = {}): WorldSnapshot {
  return {
    takenAt: 1,
    width: o.width ?? 1920,
    height: o.height ?? 1080,
    dhash: o.dhash ?? null,
    elements: o.elements ?? [],
    textDigest: o.textDigest ?? '',
    popups: o.popups ?? [],
    focusedRegion: o.focusedRegion ?? null,
    sceneLabel: o.sceneLabel ?? 'desktop',
    degraded: o.degraded ?? [],
  };
}

/** 目标规格工厂 —— 缺省判据与 prog 工厂联动（「登录」元素可 1.0 命中） */
function spec(o: { goal?: string; successCriteria?: string[]; failureCriteria?: string[] } = {}): GoalSpec {
  return {
    goal: o.goal ?? '打开登录页',
    successCriteria: o.successCriteria ?? ['页面出现「登录」入口'],
    ...(o.failureCriteria ? { failureCriteria: o.failureCriteria } : {}),
  };
}

/** 目标进度工厂 —— 全部判据 unverified */
function prog(criteria: string[]): GoalProgress {
  return {
    phase: 'acting',
    stepIndex: 1,
    criteriaStatus: criteria.map(c => ({ criterion: c, status: 'unverified' as const })),
    startedAt: 1,
    lastUpdateAt: 2,
    blockers: [],
  };
}

/** 决策上下文工厂 —— spec 与 prog 判据自动对齐 */
function ctx(o: {
  snapshot?: Partial<WorldSnapshot>;
  spec?: GoalSpec;
  goal?: GoalProgress;
  history?: PolicyContext['history'];
  skills?: PolicyContext['skills'];
  budgetRemaining?: PolicyContext['budgetRemaining'];
  vlmAdvice?: string;
} = {}): PolicyContext {
  const s = o.spec ?? spec();
  return {
    snapshot: snap(o.snapshot ?? {}),
    spec: s,
    goal: o.goal ?? prog(s.successCriteria),
    history: o.history ?? [],
    ...(o.skills !== undefined ? { skills: o.skills } : {}),
    ...(o.budgetRemaining !== undefined ? { budgetRemaining: o.budgetRemaining } : {}),
    ...(o.vlmAdvice !== undefined ? { vlmAdvice: o.vlmAdvice } : {}),
  } as PolicyContext;
}

/** 行动史条目用的极简动作字面量（ΝΩ-10：可选 payload —— 轮换史里 Tab 热键需要） */
function act(kind: AutonomyActionKind, payload?: Record<string, unknown>): PolicyAction {
  return {
    kind,
    ...(payload !== undefined ? { payload } : {}),
    rationale: '测试史',
    expectedEffect: '测试',
    utility: 0.5,
    riskTier: 'benign',
  };
}

/** ΝΩ-10：带落点标签的点击史条目（actionSignature 按 kind+label 归一 —— 新鲜度测试用） */
function clickAct(label: string): PolicyAction {
  const bbox = { x0: 10, y0: 20, x1: 110, y1: 60 };
  return {
    kind: 'click',
    target: { bbox, center: { x: (bbox.x0 + bbox.x1) / 2, y: (bbox.y0 + bbox.y1) / 2 }, label },
    rationale: '测试史',
    expectedEffect: '测试',
    utility: 0.5,
    riskTier: 'benign',
  };
}

// ─── D-G135：ask_vlm 建议回流 ───

test('D-G135: 上一轮云脑建议点击可见元素时，下一轮决策据此选择目标', async () => {
  const engine = new PolicyEngine({ client: idleClient().client });
  const decision = await engine.decide(ctx({
    spec: spec({ goal: '完成文档归档', successCriteria: ['归档完成'] }),
    snapshot: { elements: [elem('取消'), elem('保存')] },
    vlmAdvice: '请点击「保存」按钮',
  }));
  assert.equal(decision.action.kind, 'click');
  assert.equal(decision.action.target?.label, '保存');
  assert.match(decision.action.rationale, /云脑建议/);
});

test('D-G135: 肯定点击建议支持严格 JSON 与自然语言句式', async () => {
  const engine = new PolicyEngine({ client: idleClient().client });
  for (const [vlmAdvice, label] of [
    ['{"kind":"click","label":"保存"}', '保存'],
    ['{"action":"click","label":"Save"}', 'Save'],
    ['click the Save button', 'Save'],
    ['Please click Save', 'Save'],
    ['请点击保存按钮', '保存'],
    ['点击「稍后」', '稍后'],
    ['click "Later"', 'Later'],
    ['点击「项目[1]」', '项目[1]'],
  ] as const) {
    const decision = await engine.decide(ctx({
      spec: spec({ goal: '完成文档归档', successCriteria: ['归档完成'] }),
      snapshot: { elements: [elem(label)] },
      vlmAdvice,
    }));
    assert.equal(decision.action.kind, 'click', vlmAdvice);
    assert.equal(decision.action.target?.label, label, vlmAdvice);
  }
});

test('D-G135: 否定、未知或不可交互建议不得制造点击', async () => {
  const engine = new PolicyEngine({ client: idleClient().client });
  const base = {
    spec: spec({ goal: '完成文档归档', successCriteria: ['归档完成'] }),
    snapshot: { elements: [elem('保存')] },
  };
  for (const vlmAdvice of [
    '不要点击保存', '无法点击保存', '不能点击保存', '不确定，点击保存',
    '请勿点击保存', '无需点击保存', '别点击保存', '不得点击保存',
    '不应点击保存', '未确认点击保存', '不是点击保存', '并非点击保存',
    '不点击保存', '未点击保存', '不用点击保存', '不需要点击保存', '无须点击保存',
    'no click Save', 'no need to click Save',
    '{"kind":"click","label":"保存","status":"unknown"}',
    '{"kind":"click","label":"保存","steps":[{"tool":"click_mouse"},{"tool":"type_text","text":"x"}]}',
    '{"kind":"click","label":"保存","next":{"action":"click","label":"删除"}}',
  ]) {
    const decision = await engine.decide(ctx({ ...base, vlmAdvice }));
    assert.notEqual(decision.action.kind, 'click', `${vlmAdvice} 不得绕过目标可见性与交互性`);
  }
  for (const vlmAdvice of ['Not sure, click Save', 'do not click Save', 'should not click Save', "shouldn't click Save"]) {
    const decision = await engine.decide(ctx({
      ...base,
      snapshot: { elements: [elem('Save')] },
      vlmAdvice,
    }));
    assert.notEqual(decision.action.kind, 'click', `${vlmAdvice} 不得制造点击`);
  }
  const nonInteractive = await engine.decide(ctx({
    ...base,
    snapshot: { elements: [elem('保存', { interactive: false })] },
    vlmAdvice: '点击「保存」',
  }));
  assert.notEqual(nonInteractive.action.kind, 'click', '不可交互建议不得制造点击');
  const unknownInteractivity = await engine.decide(ctx({
    ...base,
    snapshot: { elements: [elem('保存', { role: 'unknown', interactive: null })] },
    vlmAdvice: '点击保存',
  }));
  assert.notEqual(unknownInteractivity.action.kind, 'click', '交互证据不足不得制造点击');
});

test('D-G135: 非点击 JSON 与未确认点击不得回落成自然语言建议', async () => {
  const engine = new PolicyEngine({ client: idleClient().client });
  for (const [vlmAdvice, label] of [
    ['{"kind":"wait","reason":"点击保存"}', '保存'],
    ['Here is JSON: {"kind":"wait","reason":"点击保存"}', '保存'],
    ['```json\n{"kind":"noop","message":"click Save"}\n```', 'Save'],
    ['{"kind":"noop","message":"click Save"}', 'Save'],
    ['{"kind":"click","label":"保存","confirmed":"false"}', '保存'],
    ['{"kind":"click","label":"保存","confirmed":0}', '保存'],
    ['{"kind":"click","label":"保存","confirmed":null}', '保存'],
    ['{"kind":"click","label":"保存","shouldClick":false}', '保存'],
  ] as const) {
    const decision = await engine.decide(ctx({
      spec: spec({ goal: '完成文档归档', successCriteria: ['归档完成'] }),
      snapshot: { elements: [elem(label)] },
      vlmAdvice,
    }));
    assert.notEqual(decision.action.kind, 'click', `${vlmAdvice} 不得制造点击`);
  }
});

test('D-G135: 一句含多个点击目标不得任选其一', async () => {
  const engine = new PolicyEngine({ client: idleClient().client });
  for (const vlmAdvice of [
    '点击「保存」或点击「删除」',
    '点击「删除」或「保存」',
    '点击「删除」或保存',
    '先点击保存，再点击删除',
    'click Save or click Delete',
    "click 'Delete' or 'Save'",
    '点击删除，然后保存',
    '点击删除并输入密码',
    '点击删除，按回车', '点击删除，输入密码', '键入 click 删除', 'click Delete then press Enter',
    '点击删除；按回车', '点击删除。按回车', '点击删除，再按回车', '点击删除\n输入密码',
    'wait, then click Delete',
  ]) {
    const decision = await engine.decide(ctx({
      spec: spec({ goal: '完成文档归档', successCriteria: ['归档完成'] }),
      snapshot: { elements: [elem('保存'), elem('删除'), elem('Save'), elem('Delete')] },
      vlmAdvice,
    }));
    assert.notEqual(decision.action.kind, 'click', `${vlmAdvice} 不得任选破坏性目标`);
  }
});

test('D-G135: 中文延后连接词不得把复合建议截成即时点击', async () => {
  const engine = new PolicyEngine({ client: idleClient().client });
  const unauthorized: string[] = [];
  for (const vlmAdvice of [
    '点击「保存」，稍后滚动页面',
    '点击「保存」，待会儿拖动滑块',
    '稍后滚动页面，点击「保存」',
    '待会儿拖动滑块，然后点击「保存」',
    '点击「保存」，稍后再滚动页面',
    '点击「保存」，过一会儿再滚动页面',
    '点击「保存」，稍候再拖动滑块',
    '点击「保存」，之后再滚动页面',
    '点击「保存」，随后再滚动页面',
  ]) {
    const decision = await engine.decide(ctx({
      spec: spec({ goal: '完成文档归档', successCriteria: ['归档完成'] }),
      snapshot: { elements: [elem('保存')] },
      vlmAdvice,
    }));
    if (decision.action.kind === 'click') unauthorized.push(vlmAdvice);
  }
  assert.deepEqual(unauthorized, [], '含延后动作的建议不得只执行其中点击');
});

test('D-G135: 英文延后连接词不得把复合建议截成即时点击', async () => {
  const engine = new PolicyEngine({ client: idleClient().client });
  const unauthorized: string[] = [];
  for (const vlmAdvice of [
    'click Save, later scroll the page',
    'click Save, afterwards drag the slider',
    'click Save, subsequently scroll the page',
    'later verify the result and click Save',
    'afterwards submit the form and click Save',
    'subsequently open Settings before clicking Save',
    'click Save and afterwards confirm the dialog',
    'click Save, afterward review the changes',
    'click Save later',
  ]) {
    const decision = await engine.decide(ctx({
      spec: spec({ goal: '完成文档归档', successCriteria: ['归档完成'] }),
      snapshot: { elements: [elem('Save')] },
      vlmAdvice,
    }));
    if (decision.action.kind === 'click') unauthorized.push(vlmAdvice);
  }
  assert.deepEqual(unauthorized, [], 'Delayed advice must not authorize an immediate click');
});

test('D-G135: 云脑建议不得抢占确定性 type/drag/点击动作', async () => {
  const engine = new PolicyEngine({ client: idleClient().client });
  const typed = await engine.decide(ctx({
    spec: spec({ successCriteria: ['在姓名输入框输入 "Alice"'] }),
    snapshot: { elements: [elem('姓名', { role: 'input' }), elem('保存')] },
    vlmAdvice: '点击保存',
  }));
  assert.equal(typed.action.kind, 'type', '确定性键入优先于上一轮开放建议');
  assert.equal(typed.action.target?.label, '姓名');

  const dragged = await engine.decide(ctx({
    spec: spec({ successCriteria: ['把「图标A」拖到「文件夹B」'] }),
    snapshot: {
      elements: [elem('图标A'), elem('文件夹B', { bbox: { x0: 200, y0: 200, x1: 400, y1: 300 } }), elem('保存')],
    },
    vlmAdvice: '点击保存',
  }));
  assert.equal(dragged.action.kind, 'drag', '确定性拖拽优先于上一轮开放建议');

  const clicked = await engine.decide(ctx({
    spec: spec({ successCriteria: ['保存归档'] }),
    snapshot: { elements: [elem('保存'), elem('取消')] },
    vlmAdvice: '点击取消',
  }));
  assert.equal(clicked.action.kind, 'click');
  assert.equal(clicked.action.target?.label, '保存', '确定性判据点击优先于上一轮开放建议');
});

test('D-G135: 建议标签必须精确锚定唯一可交互元素', async () => {
  const engine = new PolicyEngine({ client: idleClient().client });
  const base = {
    spec: spec({ goal: '完成文档归档', successCriteria: ['归档完成'] }),
  };
  for (const [vlmAdvice, label] of [
    ['点击保存副本', '保存'],
    ['点击确定删除', '确定'],
  ] as const) {
    const decision = await engine.decide(ctx({ ...base, snapshot: { elements: [elem(label)] }, vlmAdvice }));
    assert.notEqual(decision.action.kind, 'click', `${vlmAdvice} 不得前缀误点「${label}」`);
  }
  const duplicate = await engine.decide(ctx({
    ...base,
    snapshot: { elements: [elem('保存'), elem('保存', { bbox: { x0: 120, y0: 20, x1: 220, y1: 60 } })] },
    vlmAdvice: '点击保存',
  }));
  assert.notEqual(duplicate.action.kind, 'click', '重复标签不得任选几何落点');
});

test('D-G135: 屏外或几何不可判的建议目标不得制造点击', async () => {
  const engine = new PolicyEngine({ client: idleClient().client });
  const base = { spec: spec({ goal: '完成文档归档', successCriteria: ['归档完成'] }) };
  for (const element of [
    elem('保存', { bbox: { x0: 5000, y0: 5000, x1: 5100, y1: 5060 }, center: { x: 5050, y: 5030 } }),
    elem('保存', { bbox: { x0: 1900, y0: 1000, x1: 1921, y1: 1060 }, center: { x: 1910, y: 1030 } }),
    elem('保存', { bbox: { x0: 100, y0: 100, x1: 100, y1: 100 }, center: { x: 100, y: 100 } }),
    elem('保存', { bbox: { x0: Number.NaN, y0: 20, x1: 110, y1: 60 }, center: { x: Number.NaN, y: 40 } }),
    elem('保存', { bbox: { x0: 10, y0: 20, x1: 110, y1: 60 }, center: { x: 5000, y: 40 } }),
  ]) {
    const decision = await engine.decide(ctx({ ...base, snapshot: { elements: [element] }, vlmAdvice: '点击保存' }));
    assert.notEqual(decision.action.kind, 'click', JSON.stringify(element));
  }
  for (const snapshot of [{ width: 0, height: 1080 }, { width: 1920, height: Number.NaN }]) {
    const decision = await engine.decide(ctx({ ...base, snapshot: { ...snapshot, elements: [elem('保存')] }, vlmAdvice: '点击保存' }));
    assert.notEqual(decision.action.kind, 'click', JSON.stringify(snapshot));
  }
  const duplicateAcrossGeometry = await engine.decide(ctx({
    ...base,
    snapshot: { elements: [
      elem('删除', { bbox: { x0: 5000, y0: 5000, x1: 5100, y1: 5060 }, center: { x: 5050, y: 5030 } }),
      elem('删除'),
    ] },
    vlmAdvice: '点击删除',
  }));
  assert.notEqual(duplicateAcrossGeometry.action.kind, 'click', '屏外重复标签不得被几何过滤掩盖');
});

// ─── Φ-3a 关键词提取 ───

test('Φ-3a: extractGoalKeywords —— 中文 2-gram、去重保序（goal+criteria 联合分词）', () => {
  assert.equal(typeof extractGoalKeywords, 'function');
  const kw = extractGoalKeywords(spec({ goal: '打开设置页面', successCriteria: ['设置面板可见'] }));
  assert.deepEqual(kw, ['打开', '开设', '设置', '置页', '页面', '置面', '面板', '板可', '可见']);
});

test('Φ-3a: 中英混合分词 —— CJK 段按 2-gram、英文按单词、标点切段、单字中文停用词滤除', () => {
  const kw = extractGoalKeywords(
    spec({ goal: '在 Chrome 中登录 GitHub 账号', successCriteria: ['地址栏包含 github.com 且显示用户名'] }),
  );
  assert.deepEqual(kw, [
    'chrome', '中登', '登录', 'github', '账号',
    '地址', '址栏', '栏包', '包含', 'com', '且显', '显示', '示用', '用户', '户名',
  ]);
  assert.equal(kw.includes('在'), false, '中文单字停用词应被滤除');
});

test('Φ-3a: 纯数字丢弃、英文停用词滤除、failureCriteria 不入关键词流', () => {
  assert.deepEqual(
    extractGoalKeywords(spec({ goal: '输入 12345 并确认', successCriteria: [] })),
    ['输入', '并确', '确认'],
  );
  assert.deepEqual(
    extractGoalKeywords(spec({ goal: 'the user must be logged in', successCriteria: [] })),
    ['user', 'logged'], // must/should/will/can 皆在停用词表
  );
  const kw = extractGoalKeywords(
    spec({ goal: '保存文件', successCriteria: [], failureCriteria: ['磁盘损坏'] }),
  );
  assert.deepEqual(kw, ['保存', '存文', '文件']);
});

test('Φ-3a: 关键词缓存（纪元 Δ）—— 同一 spec 对象复用命中同果，不同对象互不串台', async () => {
  const s = spec({ goal: '打开设置页面', successCriteria: ['设置面板可见'] });
  const first = extractGoalKeywords(s);
  const second = extractGoalKeywords(s);
  assert.deepEqual(second, first, '语义不变式：重复调用结果逐字相同');
  assert.equal(second, first, 'WeakMap 缓存契约：同一 spec 对象命中同一数组（零重分词）');
  const fresh = spec({ goal: '打开设置页面', successCriteria: ['设置面板可见'] });
  const other = extractGoalKeywords(fresh);
  assert.deepEqual(other, first, '不同对象内容同果');
  assert.notEqual(other, first, '不同对象各自计算，缓存按身份隔离');
  // 决策路径多次复用同一 spec：行为与首调逐字一致（缓存透明性）
  const engine = new PolicyEngine();
  const d1 = await engine.decide(ctx({ spec: s }));
  const d2 = await engine.decide(ctx({ spec: s }));
  assert.deepEqual(d2.action, d1.action);
});

// ─── Φ-3b ① 弹窗优先 ───

test('Φ-3b: ① popups 非空且无确认类元素 ⇒ hotkey Esc（payload 恰为 {keys:[esc]}，utility 0.9，压过一切元素匹配）', async () => {
  const { client, calls } = idleClient();
  const engine = new PolicyEngine({ client, useVlmWhenUncertain: true });
  const dec = await engine.decide(
    ctx({ snapshot: snap({ popups: ['是否允许此应用通知'], elements: [elem('登录')] }) }),
  );
  assert.equal(dec.action.kind, 'hotkey');
  assert.deepEqual(dec.action.payload, { keys: ['esc'] });
  assert.equal(dec.action.utility, 0.9);
  assert.equal(dec.action.target, undefined);
  assert.equal(dec.uncertain, false);
  assert.equal(dec.degraded, false);
  assert.match(dec.action.rationale, /弹窗/);
  assert.ok(dec.action.expectedEffect.length > 0);
  assert.equal(calls.length, 0, '弹窗处置确定性动作，不得触云脑');
});

test('Φ-3b: ① 弹窗内确认类元素（允许）⇒ 点击之（utility 0.9）；确认元素不可交互 ⇒ 回退 Esc', async () => {
  const engine = new PolicyEngine();
  // ΤΕΛ-5 D-G22：确认元素须落弹窗栖息地（1920×1080 中央 40% 带 [576,1344]×[324,756]）
  const DLG = { x0: 700, y0: 420, x1: 800, y1: 460 };
  const dec = await engine.decide(
    ctx({ snapshot: snap({ popups: ['更新可用'], elements: [elem('稍后'), elem('允许', { confidence: 0.7, bbox: DLG })] }) }),
  );
  assert.equal(dec.action.kind, 'click');
  assert.equal(dec.action.target?.label, '允许');
  assert.equal(dec.action.utility, 0.9, '弹窗处置效用恒 0.9（契约），不随元素置信');
  assert.equal(dec.action.riskTier, 'benign');
  assert.match(dec.action.rationale, /弹窗/);

  const esc = await engine.decide(
    ctx({
      snapshot: snap({
        popups: ['更新可用'],
        elements: [elem('允许', { interactive: false, bbox: DLG }), elem('稍后')],
      }),
    }),
  );
  assert.equal(esc.action.kind, 'hotkey');
  assert.deepEqual(esc.action.payload, { keys: ['esc'] });
});

test('Φ-3b: ① 确认词面扩表（纪元 Δ）—— 确定/同意/是/yes 皆判确认元素并点击，不再反落 Esc', async () => {
  const engine = new PolicyEngine();
  const DLG = { x0: 700, y0: 420, x1: 800, y1: 460 }; // ΤΕΛ-5 D-G22：弹窗栖息地内
  for (const label of ['确定', '同意', '是', 'Yes', 'OK 恢复出厂设置']) {
    const dec = await engine.decide(
      ctx({ snapshot: snap({ popups: ['系统提示'], elements: [elem(label, { confidence: 0.7, bbox: DLG })] }) }),
    );
    assert.equal(dec.action.kind, 'click', `label=${label} 应识别为确认类元素`);
    assert.equal(dec.action.target?.label, label);
    assert.equal(dec.action.utility, 0.9, '弹窗处置效用恒 0.9');
  }
  // 混合候选：高置信「取消」不含确认词面，低置信「是(Y)」胜出（确认滤镜先筛再排序）
  const dec = await engine.decide(
    ctx({
      snapshot: snap({
        popups: ['放弃更改？'],
        elements: [elem('取消', { confidence: 0.95 }), elem('是(Y)', { confidence: 0.6, bbox: DLG })],
      }),
    }),
  );
  assert.equal(dec.action.kind, 'click');
  assert.equal(dec.action.target?.label, '是(Y)');
});

test('Φ-3b: ① 反例 —— 纯否定/中性词面（取消/否/稍后/关闭）不算确认元素，仍走 Esc', async () => {
  const engine = new PolicyEngine();
  const dec = await engine.decide(
    ctx({ snapshot: snap({ popups: ['放弃更改？'], elements: [elem('取消'), elem('否'), elem('稍后')] }) }),
  );
  assert.equal(dec.action.kind, 'hotkey');
  assert.deepEqual(dec.action.payload, { keys: ['esc'] });
  assert.equal(dec.action.target, undefined);
});

test('Φ-3b: 纯空白 popups 条目不算弹窗 ⇒ 决策序继续走到 ② 元素匹配', async () => {
  const { client } = idleClient();
  const engine = new PolicyEngine({ client });
  const dec = await engine.decide(
    ctx({ snapshot: snap({ popups: ['   '], elements: [elem('登录', { confidence: 0.9 })] }) }),
  );
  assert.equal(dec.action.kind, 'click');
  assert.equal(dec.action.target?.label, '登录');
});

// ─── Φ-3c ② 判据匹配点击 ───

test('Φ-3c: ② 未 met 判据关键词命中可交互元素 ⇒ click 最佳候选（utility=元素置信，target 带几何，零云脑）', async () => {
  const { client, calls } = idleClient();
  const engine = new PolicyEngine({ client, useVlmWhenUncertain: true });
  const dec = await engine.decide(
    ctx({
      snapshot: snap({ elements: [elem('登录', { confidence: 0.88 }), elem('帮助')] }),
    }),
  );
  assert.equal(dec.action.kind, 'click');
  assert.equal(dec.action.target?.label, '登录');
  assert.deepEqual(dec.action.target?.center, { x: 60, y: 40 });
  assert.deepEqual(dec.action.target?.bbox, { x0: 10, y0: 20, x1: 110, y1: 60 });
  assert.equal(dec.action.utility, 0.88);
  assert.equal(dec.uncertain, false);
  assert.equal(dec.degraded, false);
  assert.equal(dec.action.payload?.criterion, '页面出现「登录」入口');
  assert.equal(typeof dec.action.payload?.matchScore, 'number');
  assert.ok(dec.action.rationale.length > 0 && dec.action.expectedEffect.length > 0);
  assert.equal(calls.length, 0, '匹配置信充分（1.0 ≥ 0.55 且无并列）时不得触云脑');
});

test('Φ-3c: interactive===false 的匹配元素被跳过；点击风险词法分层（敏感/破坏）', async () => {
  const { client } = idleClient();
  const engine = new PolicyEngine({ client });
  const dec = await engine.decide(
    ctx({
      spec: spec({ successCriteria: ['完成「发送消息」操作'] }),
      snapshot: snap({
        elements: [elem('删除文件', { interactive: false }), elem('发送消息', { confidence: 0.6 })],
      }),
    }),
  );
  assert.equal(dec.action.kind, 'click');
  assert.equal(dec.action.target?.label, '发送消息', '不可交互的匹配元素不得参选');
  assert.equal(dec.action.riskTier, 'sensitive');

  const destructive = await engine.decide(
    ctx({
      spec: spec({ successCriteria: ['回收站已清空'] }),
      snapshot: snap({ elements: [elem('清空回收站', { confidence: 0.5 })] }),
    }),
  );
  assert.equal(destructive.action.kind, 'click');
  assert.equal(destructive.action.riskTier, 'destructive');
});

// ─── Φ-3d ③ 文本宣称 ───

test('Φ-3d: ③ 无元素匹配但 textDigest 含判据全部关键词 ⇒ declare（utility 0.6，交验证层）；digest 不全 ⇒ 不宣称', async () => {
  const { client, calls } = idleClient();
  const engine = new PolicyEngine({ client });
  const dec = await engine.decide(
    ctx({
      spec: spec({ successCriteria: ['页面显示欢迎语'] }),
      snapshot: snap({ elements: [elem('天气')], textDigest: '本页面显示欢迎语，欢迎回来' }),
    }),
  );
  assert.equal(dec.action.kind, 'declare');
  assert.equal(dec.action.utility, 0.6);
  assert.equal(dec.action.payload?.criterion, '页面显示欢迎语');
  assert.equal(dec.uncertain, false);
  assert.equal(dec.degraded, false);
  assert.equal(calls.length, 0);

  // 反例：digest 缺「示欢/迎语」等关键词 ⇒ 不宣称，落到 ⑦ ask_vlm
  const fallback = await engine.decide(
    ctx({
      spec: spec({ successCriteria: ['页面显示欢迎语'] }),
      snapshot: snap({ elements: [elem('天气')], textDigest: '加载中，请稍候' }),
    }),
  );
  assert.equal(fallback.action.kind, 'ask_vlm');
});

// ─── Φ-3e ④ 僵局切换 ───

test('Φ-3e: ④ 尾部同类 no_effect ≥2 次 ⇒ 切换 scroll（payload 恰为 {direction:down}，utility 0.5）', async () => {
  const { client } = idleClient();
  const engine = new PolicyEngine({ client });
  const dec = await engine.decide(
    ctx({
      snapshot: snap({ elements: [elem('天气')] }),
      history: [
        { action: act('click'), outcome: 'no_effect' },
        { action: act('click'), outcome: 'no_effect' },
      ],
    }),
  );
  assert.equal(dec.action.kind, 'scroll');
  assert.deepEqual(dec.action.payload, { direction: 'down' });
  assert.equal(dec.action.utility, 0.5);
  assert.equal(dec.uncertain, false);
  assert.match(dec.action.rationale, /连续 2 次无效果/);
});

// ─── Φ-3e′ 僵局落点退场（B3 死链回归：② 不得抢占 ④）───

test('Φ-3e′: 唯一匹配候选即僵局失败落点 ⇒ ② 退场让位 ④ scroll（不重 click 死链）', async () => {
  const { client } = idleClient();
  const engine = new PolicyEngine({ client });
  const dec = await engine.decide(
    ctx({
      snapshot: snap({ elements: [elem('登录')] }),
      history: [
        { action: clickAct('登录'), outcome: 'no_effect' },
        { action: clickAct('登录'), outcome: 'no_effect' },
      ],
    }),
  );
  assert.equal(dec.action.kind, 'scroll', '失败死链被剔除 ⇒ 落穿 ④ 僵局切换');
  assert.deepEqual(dec.action.payload, { direction: 'down' });
});

test('Φ-3e′: 单次 no_effect（count<2）不剔除 ⇒ ② 仍点匹配元素（留一次重试）', async () => {
  const { client } = idleClient();
  const engine = new PolicyEngine({ client });
  const dec = await engine.decide(
    ctx({
      snapshot: snap({ elements: [elem('登录')] }),
      history: [{ action: clickAct('登录'), outcome: 'no_effect' }],
    }),
  );
  assert.equal(dec.action.kind, 'click');
  assert.equal(dec.action.target?.label, '登录');
});

test('Φ-3e′: 僵局失败落点剔除后仍有新鲜匹配候选 ⇒ ② 点新鲜者（试替代路，非 scroll）', async () => {
  const { client } = idleClient();
  const engine = new PolicyEngine({ client });
  const dec = await engine.decide(
    ctx({
      snapshot: snap({ elements: [elem('登录'), elem('登录入口')] }),
      history: [
        { action: clickAct('登录'), outcome: 'no_effect' },
        { action: clickAct('登录'), outcome: 'no_effect' },
      ],
    }),
  );
  assert.equal(dec.action.kind, 'click');
  assert.equal(dec.action.target?.label, '登录入口', '失败落点退场，新鲜候选顶上');
});

test('Φ-3e: ④ scroll/inspect 轮换 —— 上次切换是 scroll ⇒ 这次 inspect；region 取 focusedRegion，缺省全屏', async () => {
  const { client } = idleClient();
  const engine = new PolicyEngine({ client });
  const dec = await engine.decide(
    ctx({
      snapshot: snap({ elements: [elem('天气')], focusedRegion: { x0: 100, y0: 200, x1: 600, y1: 500 } }),
      history: [
        { action: act('click'), outcome: 'no_effect' },
        { action: act('click'), outcome: 'no_effect' },
        { action: act('scroll'), outcome: 'no_effect' },
      ],
    }),
  );
  assert.equal(dec.action.kind, 'inspect');
  assert.deepEqual(dec.action.payload?.region, { x0: 100, y0: 200, x1: 600, y1: 500 });

  const full = await engine.decide(
    ctx({
      snapshot: snap({ elements: [elem('天气')] }),
      history: [
        { action: act('click'), outcome: 'no_effect' },
        { action: act('click'), outcome: 'no_effect' },
        { action: act('scroll'), outcome: 'no_effect' },
      ],
    }),
  );
  assert.equal(full.action.kind, 'inspect');
  assert.deepEqual(full.action.payload?.region, { x0: 0, y0: 0, x1: 1920, y1: 1080 });
});

test('Φ-3e: 尾部 no_effect 但 kind 交替（无同类成对）⇒ 不触发 ④，落到 ⑦ ask_vlm', async () => {
  const { client } = idleClient();
  const engine = new PolicyEngine({ client });
  const dec = await engine.decide(
    ctx({
      snapshot: snap({ elements: [elem('天气')] }),
      history: [
        { action: act('click'), outcome: 'no_effect' },
        { action: act('scroll'), outcome: 'no_effect' },
      ],
    }),
  );
  assert.equal(dec.action.kind, 'ask_vlm');
});

// ─── Φ-3f ⑤ 技能召回 ───

test('Φ-3f: ⑤ 技能描述与目标重合 ⇒ recall_skill（utility=reliability×0.8，取重合技能中可靠度最高者）；无重合 ⇒ 跳过', async () => {
  const { client } = idleClient();
  const engine = new PolicyEngine({ client });
  const dec = await engine.decide(
    ctx({
      spec: spec({ goal: '打开浏览器并登录账号', successCriteria: ['登录成功'] }),
      skills: [
        { id: 'login-flow', description: '在浏览器中打开网页并登录账号', reliability: 0.9 },
        { id: 'weather', description: '查询天气预报', reliability: 0.99 },
      ],
    }),
  );
  assert.equal(dec.action.kind, 'recall_skill');
  assert.equal(dec.action.payload?.skillId, 'login-flow');
  assert.ok(Math.abs((dec.action.utility as number) - 0.72) < 1e-9, `utility 应为 0.9×0.8，实得 ${dec.action.utility}`);
  assert.match(dec.action.rationale, /login-flow/);

  const none = await engine.decide(
    ctx({
      spec: spec({ goal: '打开浏览器并登录账号', successCriteria: ['登录成功'] }),
      skills: [{ id: 'weather', description: '查询天气预报', reliability: 0.99 }],
    }),
  );
  assert.equal(none.action.kind, 'ask_vlm', '无重合技能不得召回');
});

// ─── Φ-3g ⑥ 预算升级 / ⑦ 云脑兜底 ───

test('Φ-3g: ⑥ 预算将尽（steps≤2 或 ms≤15000）⇒ escalate utility 0.4；预算尚足则不升级', async () => {
  const { client } = idleClient();
  const engine = new PolicyEngine({ client });
  const bySteps = await engine.decide(
    ctx({ snapshot: snap({ elements: [elem('天气')] }), budgetRemaining: { steps: 2, ms: 60000 } }),
  );
  assert.equal(bySteps.action.kind, 'escalate');
  assert.equal(bySteps.action.utility, 0.4);
  assert.equal(bySteps.action.payload?.reason, 'budget-low');
  assert.equal(bySteps.action.payload?.stepsLeft, 2);

  const byMs = await engine.decide(
    ctx({ snapshot: snap({ elements: [elem('天气')] }), budgetRemaining: { steps: 50, ms: 15000 } }),
  );
  assert.equal(byMs.action.kind, 'escalate');

  const ample = await engine.decide(
    ctx({ snapshot: snap({ elements: [elem('天气')] }), budgetRemaining: { steps: 3, ms: 16000 } }),
  );
  assert.equal(ample.action.kind, 'ask_vlm', '步数 3 > 2 且毫秒 16000 > 15000 不得升级');
});

test('Φ-3g: ⑦ 兜底 ask_vlm —— uncertain:true、问题含目标、且 decide 自身不拨号（执行层持图发问）', async () => {
  const { client, calls } = idleClient();
  const engine = new PolicyEngine({ client });
  const dec = await engine.decide(ctx({ snapshot: snap({ elements: [elem('天气')] }) }));
  assert.equal(dec.action.kind, 'ask_vlm');
  assert.equal(dec.uncertain, true);
  assert.equal(dec.degraded, false);
  assert.equal(dec.action.utility, 0.3);
  assert.match(String(dec.action.payload?.question), /打开登录页/);
  assert.ok(dec.action.rationale.length > 0 && dec.action.expectedEffect.length > 0);
  assert.equal(calls.length, 0, 'ask_vlm 是动作不是调用：决策中枢无像素，发问由执行层执行');
});

// ─── Φ-3h ⑦ 未配置降级（环境变量受控，绝不联网） ───

test('Φ-3h: 云脑未配置（无注入 client 且环境无 key）⇒ escalate + degraded:true', async () => {
  const keys = ['GLM_API_KEY', 'ZHIPUAI_API_KEY', 'ZAI_API_KEY'] as const;
  const saved = keys.map(k => [k, process.env[k]] as const);
  try {
    for (const k of keys) delete process.env[k];
    resetGlmClient(); // 清掉可能的已配置单例，保证 isGlmConfigured 走环境变量重探测
    const engine = new PolicyEngine(); // 无任何注入
    const dec = await engine.decide(ctx({ snapshot: snap({ elements: [elem('天气')] }) }));
    assert.equal(dec.action.kind, 'escalate');
    assert.equal(dec.degraded, true);
    assert.equal(dec.uncertain, true);
    assert.equal(dec.action.payload?.reason, 'no-deterministic-action');
    assert.match(dec.action.rationale, /未配置/);
  } finally {
    for (const [k, v] of saved) { if (v !== undefined) process.env[k] = v; }
    resetGlmClient();
  }
});

// ─── Φ-3i 不确定判定与云脑咨询 ───

test('Φ-3i: 候选并列（分差 <0.05）⇒ uncertain ⇒ 云脑咨询命中 ⇒ 采纳云脑所选（而非确定性最佳）', async () => {
  const { client, calls } = fakeClient(() => ({
    ok: true, raw: '', value: { index: 1, reason: '登录是系统入口' },
  }));
  const engine = new PolicyEngine({ client, useVlmWhenUncertain: true });
  const dec = await engine.decide(
    ctx({
      spec: spec({ goal: '进入系统', successCriteria: ['登录系统成功'] }),
      snapshot: snap({
        elements: [
          elem('登录', { confidence: 0.7 }),
          elem('系统', { confidence: 0.95, bbox: { x0: 200, y0: 200, x1: 400, y1: 260 } }),
        ],
      }),
    }),
  );
  // 确定性排序应为「系统」（同分取置信高者），云脑选 index 1 ⇒「登录」
  assert.equal(dec.action.kind, 'click');
  assert.equal(dec.action.target?.label, '登录');
  assert.equal(dec.action.utility, 0.7);
  assert.deepEqual(dec.action.target?.center, { x: 60, y: 40 });
  assert.equal(dec.uncertain, true, '本地证据并列，uncertain 保持');
  assert.equal(dec.degraded, false);
  assert.match(String(dec.note), /云脑/);
  assert.equal(calls.length, 1, '只咨询一次');
  assert.match(calls[0].prompt, /登录系统成功/, '提示词应含未达成判据');
  assert.match(calls[0].prompt, /index/, '提示词应索要 index');
  assert.deepEqual(calls[0].images, [], '快照无像素，纯文本语义仲裁');
  assert.match(dec.action.rationale, /云脑/);
});

test('Φ-3i: 云脑越界 / 调用失败 / 抛异常 ⇒ 一律回退确定性最佳并标 degraded:true，绝不 reject', async () => {
  const snapshot = snap({
    elements: [
      elem('登录', { confidence: 0.7 }),
      elem('系统', { confidence: 0.95 }),
    ],
  });
  const base = { spec: spec({ goal: '进入系统', successCriteria: ['登录系统成功'] }), snapshot };

  const oob = fakeClient(() => ({ ok: true, raw: '', value: { index: 99, reason: '手滑' } }));
  const d1 = await new PolicyEngine({ client: oob.client }).decide(ctx(base));
  assert.equal(d1.action.kind, 'click');
  assert.equal(d1.action.target?.label, '系统', '越界 ⇒ 回退确定性最佳（同分取置信高者）');
  assert.equal(d1.action.utility, 0.95);
  assert.equal(d1.degraded, true);
  assert.equal(d1.uncertain, true);
  assert.match(String(d1.note), /越界/);

  const fail = fakeClient(() => ({ ok: false, error: 'mock glm outage', raw: '' }));
  const d2 = await new PolicyEngine({ client: fail.client }).decide(ctx(base));
  assert.equal(d2.action.target?.label, '系统');
  assert.equal(d2.degraded, true);
  assert.ok((d2.note ?? '').length > 0);

  const boom = fakeClient(() => { throw new Error('boom'); });
  const d3 = await new PolicyEngine({ client: boom.client }).decide(ctx(base));
  assert.equal(d3.action.kind, 'click');
  assert.equal(d3.action.target?.label, '系统');
  assert.equal(d3.degraded, true);
  assert.match(String(d3.note), /异常/);
});

test('Φ-3i: 匹配置信不足（<0.55）⇒ uncertain；useVlmWhenUncertain=false ⇒ 零咨询、保留确定性选择', async () => {
  const { client, calls } = idleClient();
  const engine = new PolicyEngine({ client, useVlmWhenUncertain: false });
  const dec = await engine.decide(
    ctx({
      snapshot: snap({ elements: [elem('注册登录', { confidence: 0.66 })] }),
    }),
  );
  // 标签 3 个 token 仅「登录」命中判据 ⇒ 覆盖率 1/3 < 0.55 ⇒ uncertain
  assert.equal(dec.action.kind, 'click');
  assert.equal(dec.action.target?.label, '注册登录');
  assert.equal(dec.action.utility, 0.66);
  assert.equal(dec.uncertain, true);
  assert.equal(dec.degraded, false);
  assert.equal(calls.length, 0, '咨询开关关闭时不得拨号');
});

// ─── Φ-3j 鲁棒性与输出不变式 ───

test('Φ-3j: 绝不抛异常 —— null/空 ctx / 垃圾元素数组均收敛为合法决策', async () => {
  const { client } = idleClient();
  const engine = new PolicyEngine({ client });
  // null ctx：全字段防御缺省 ⇒ 走完决策序落到 ⑦，而非异常
  const d1 = await engine.decide(null as unknown as PolicyContext);
  assert.ok(['ask_vlm', 'escalate'].includes(d1.action.kind));

  const d2 = await engine.decide({} as PolicyContext);
  assert.ok(['ask_vlm', 'escalate'].includes(d2.action.kind));

  // 毒化属性访问抛错 ⇒ 收敛为内部异常升级（catch 臂执法）
  const poisoned = {
    snapshot: { get elements(): never { throw new Error('poison'); } },
  } as unknown as PolicyContext;
  const d4 = await engine.decide(poisoned);
  assert.equal(d4.action.kind, 'escalate');
  assert.equal(d4.degraded, true);
  assert.equal(d4.action.payload?.reason, 'policy-engine-internal-error');

  const junk = await engine.decide(
    ctx({
      snapshot: snap({
        elements: [null, 5, 'x', { label: '登录' }] as unknown as SnapshotElement[],
      }),
    }),
  );
  assert.equal(junk.action.kind, 'click');
  assert.equal(junk.action.target?.label, '登录');
});

test('Φ-3j: 输出不变式 —— 各级决策的 rationale/expectedEffect 恒非空中文、utility ∈ [0,1]、riskTier 三值之一', async () => {
  const { client } = idleClient();
  const engine = new PolicyEngine({ client });
  const scenarios: PolicyContext[] = [
    ctx({ snapshot: snap({ popups: ['提示'], elements: [elem('允许')] }) }),                       // ①
    ctx({ snapshot: snap({ elements: [elem('登录', { confidence: 0.88 })] }) }),                    // ②
    ctx({ spec: spec({ successCriteria: ['页面显示欢迎语'] }), snapshot: snap({ textDigest: '页面显示欢迎语' }) }), // ③
    ctx({ snapshot: snap({ elements: [elem('天气')] }), history: [{ action: act('click'), outcome: 'no_effect' }, { action: act('click'), outcome: 'no_effect' }] }), // ④
    ctx({ spec: spec({ goal: '打开浏览器并登录账号', successCriteria: ['登录成功'] }), skills: [{ id: 's1', description: '浏览器登录账号流程', reliability: 0.8 }] }), // ⑤
    ctx({ snapshot: snap({ elements: [elem('天气')] }), budgetRemaining: { steps: 1, ms: 5000 } }),  // ⑥
    ctx({ snapshot: snap({ elements: [elem('天气')] }) }),                                          // ⑦
  ];
  for (const c of scenarios) {
    const dec = await engine.decide(c);
    assert.ok(dec.action.rationale.length >= 4, `rationale 非空：${dec.action.kind}`);
    assert.ok(dec.action.expectedEffect.length >= 4, `expectedEffect 非空：${dec.action.kind}`);
    assert.ok(dec.action.utility >= 0 && dec.action.utility <= 1, `utility 值域：${dec.action.utility}`);
    assert.ok(['benign', 'sensitive', 'destructive'].includes(dec.action.riskTier));
    assert.equal(typeof dec.uncertain, 'boolean');
    assert.equal(typeof dec.degraded, 'boolean');
  }
});

// ─── ΝΩ-10（决策面五合一）：候选透出 / ②′ type·drag 产生通道 / ④ 三级退避 / 新鲜度破平 ───

test('ΝΩ-10: ② 候选透出 —— candidates 携带 breakTieBand 后排名（首位=确定性最佳、动作同构、截 8 名），其余各级缺席', async () => {
  const { client } = idleClient();
  const engine = new PolicyEngine({ client });
  const dec = await engine.decide(
    ctx({
      snapshot: snap({
        elements: [
          elem('登录', { confidence: 0.9 }),
          elem('登录帮助', { confidence: 0.8 }),
          elem('注册登录', { confidence: 0.7 }),
        ],
      }),
    }),
  );
  assert.equal(dec.action.kind, 'click');
  assert.ok(Array.isArray(dec.candidates), '② 级候选存在 ⇒ candidates 字段产出');
  const cands = dec.candidates ?? [];
  assert.equal(cands.length, 3);
  assert.equal(cands[0].target?.label, '登录', '首位 = 确定性最佳（覆盖率 1.0）');
  assert.equal(cands[1].target?.label, '登录帮助', '次位按 得分→置信→原序 稳定排序');
  for (const c of cands) {
    assert.equal(c.kind, 'click');
    assert.ok(c.rationale.length >= 4 && c.expectedEffect.length >= 4, '候选动作与真实动作同构（rationale/expectedEffect 非空）');
    assert.ok(c.utility >= 0 && c.utility <= 1);
    assert.ok(['benign', 'sensitive', 'destructive'].includes(c.riskTier));
  }

  // 9 个等分候选 ⇒ 截前 8（与云脑咨询候选上限同一带宽礼仪）
  const nine = await engine.decide(
    ctx({
      snapshot: snap({
        elements: Array.from({ length: 9 }, (_, i) => elem(`登录${'一二三四五六七八九'[i]}`, { confidence: 0.6 })),
      }),
    }),
  );
  assert.equal(nine.candidates?.length, 8, '9 候选截 8');

  // 缺席回退：① 弹窗 / ③ 宣称 / ④ 僵局 / ⑦ 兜底 均不带 candidates 字段
  const popup = await engine.decide(
    ctx({ snapshot: snap({ popups: ['提示'], elements: [elem('允许')] }) }),
  );
  assert.equal(popup.candidates, undefined, '① 弹窗级无候选透出');
  const decl = await engine.decide(
    ctx({
      spec: spec({ successCriteria: ['页面显示欢迎语'] }),
      snapshot: snap({ elements: [elem('天气')], textDigest: '页面显示欢迎语' }),
    }),
  );
  assert.equal(decl.action.kind, 'declare');
  assert.equal(decl.candidates, undefined, '③ 宣称级无候选透出');
  const stuck = await engine.decide(
    ctx({
      snapshot: snap({ elements: [elem('天气')] }),
      history: [
        { action: act('click'), outcome: 'no_effect' },
        { action: act('click'), outcome: 'no_effect' },
      ],
    }),
  );
  assert.equal(stuck.action.kind, 'scroll');
  assert.equal(stuck.candidates, undefined, '④ 僵局级无候选透出');
  const vlm = await engine.decide(ctx({ snapshot: snap({ elements: [elem('天气')] }) }));
  assert.equal(vlm.action.kind, 'ask_vlm');
  assert.equal(vlm.candidates, undefined, '⑦ 兜底级无候选透出');
});

test('D-G158: 显式 CLICK 标签含停用词或括号助记符时仍精确匹配唯一按钮', async () => {
  const engine = new PolicyEngine({ client: idleClient().client });
  const criteria = ['CLICK "是(Y)"'];
  const elements = [elem('否(N)'), elem('是(Y)')];
  const candidates = buildCandidates(elements, [{ criterion: criteria[0], status: 'unverified' }]);
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0].element.label, '是(Y)');
  assert.equal(candidates[0].score, 1);

  const decision = await engine.decide(ctx({
    spec: spec({ successCriteria: criteria }),
    snapshot: { elements },
  }));
  assert.equal(decision.action.kind, 'click');
  assert.equal(decision.action.target?.label, '是(Y)');
  assert.equal(decision.action.payload?.criterion, criteria[0]);
});

test('D-G209: 显式 CLICK/HOTKEY 判据按顺序产生动作，畸形热键不回落后续点击', async () => {
  const engine = new PolicyEngine({ client: idleClient().client });
  const criteria = ['CLICK "A-proof"', 'HOTKEY Ctrl+C', 'CLICK "Z-DEST"', 'HOTKEY Ctrl+V'];
  const elements = [elem('Z-DEST'), elem('A-proof')];

  const first = await engine.decide(ctx({
    spec: spec({ successCriteria: criteria }),
    snapshot: { elements },
  }));
  assert.equal(first.action.kind, 'click');
  assert.equal(first.action.target?.label, 'A-proof', '首个显式点击判据必须先于后续目标');

  const afterSource = prog(criteria);
  afterSource.criteriaStatus[0].status = 'met';
  const copy = await engine.decide(ctx({
    spec: spec({ successCriteria: criteria }),
    goal: afterSource,
    snapshot: { elements },
  }));
  assert.equal(copy.action.kind, 'hotkey');
  assert.deepEqual(copy.action.payload?.keys, ['ctrl', 'c']);

  const malformed = await engine.decide(ctx({
    spec: spec({ successCriteria: ['HOTKEY Ctrl+C extra', 'CLICK "Z-DEST"'] }),
    snapshot: { elements },
  }));
  assert.notEqual(malformed.action.kind, 'hotkey');
  assert.notEqual(malformed.action.target?.label, 'Z-DEST', '畸形 HOTKEY 判据不得放行后续点击');
});

test('D-G212: 显式 TYPE 判据按顺序产生当前焦点键入，畸形判据不回落后续点击', async () => {
  const engine = new PolicyEngine({ client: idleClient().client });
  const criteria = ['CLICK "A-proof"', 'HOTKEY F2', 'TYPE "B-proof"', 'HOTKEY Enter'];
  const elements = [elem('A-proof')];
  const first = await engine.decide(ctx({ spec: spec({ successCriteria: criteria }), snapshot: { elements } }));
  assert.equal(first.action.kind, 'click');

  const afterClick = prog(criteria);
  afterClick.criteriaStatus[0].status = 'met';
  const rename = await engine.decide(ctx({ spec: spec({ successCriteria: criteria }), goal: afterClick, snapshot: { elements } }));
  assert.equal(rename.action.kind, 'hotkey');
  assert.deepEqual(rename.action.payload?.keys, ['f2']);

  const afterF2 = prog(criteria);
  afterF2.criteriaStatus[0].status = 'met';
  afterF2.criteriaStatus[1].status = 'met';
  const typed = await engine.decide(ctx({ spec: spec({ successCriteria: criteria }), goal: afterF2, snapshot: { elements } }));
  assert.equal(typed.action.kind, 'type');
  assert.deepEqual(typed.action.payload, { text: 'B-proof', clearFirst: true, criterion: 'TYPE "B-proof"' });
  assert.equal(typed.action.target, undefined);

  const malformed = await engine.decide(ctx({
    spec: spec({ successCriteria: ['TYPE ""', 'CLICK "A-proof"'] }),
    snapshot: { elements },
  }));
  assert.equal(malformed.action.kind, 'escalate');
  assert.equal(malformed.action.payload?.reason, 'malformed-type-criterion');
  assert.notEqual(malformed.action.target?.label, 'A-proof');
});

test('D-G161: 显式 SCROLL 判据按顺序产生精确滚动，畸形判据不回落后续点击', async () => {
  const engine = new PolicyEngine({ client: idleClient().client });
  const criteria = ['SCROLL down 5', 'CLICK "BOTTOM APPLY"'];
  const elements = [elem('BOTTOM APPLY')];

  const first = await engine.decide(ctx({ spec: spec({ successCriteria: criteria }), snapshot: { elements } }));
  assert.equal(first.action.kind, 'scroll');
  assert.deepEqual(first.action.payload, { direction: 'down', amount: 5, criterion: 'SCROLL down 5' });
  assert.equal(first.action.target, undefined);

  const afterScroll = prog(criteria);
  afterScroll.criteriaStatus[0].status = 'met';
  const apply = await engine.decide(ctx({
    spec: spec({ successCriteria: criteria }), goal: afterScroll, snapshot: { elements },
  }));
  assert.equal(apply.action.kind, 'click');
  assert.equal(apply.action.target?.label, 'BOTTOM APPLY');

  for (const raw of ['SCROLL', 'SCROLL down 0', 'SCROLL down 1.5', 'SCROLL diagonal 5', 'SCROLL down 5 extra']) {
    const malformed = await engine.decide(ctx({
      spec: spec({ successCriteria: [raw, 'CLICK "BOTTOM APPLY"'] }), snapshot: { elements },
    }));
    assert.equal(malformed.action.kind, 'escalate', raw);
    assert.equal(malformed.action.payload?.reason, 'malformed-scroll-criterion', raw);
    assert.notEqual(malformed.action.target?.label, 'BOTTOM APPLY', raw);
  }
});

test('D-G145: SELECT/CHOOSE 文件判据按顺序 fail-closed，不退化为像素点击', async () => {
  const engine = new PolicyEngine({ client: idleClient().client });
  const criteria = ['SELECT source.txt DOCUMENT', 'CLICK APPLY REPORT', 'CLICK GET REPORT'];
  const elements = [elem('DOCUMENT'), elem('GET REPORT'), elem('APPLY REPORT')];
  const first = await engine.decide(ctx({ spec: spec({ successCriteria: criteria }), snapshot: { elements } }));
  assert.equal(first.action.kind, 'escalate');
  assert.equal(first.action.payload?.reason, 'file-selection-requires-host-tutorial');
  assert.equal(first.action.target, undefined);

  const afterSelection = prog(criteria);
  afterSelection.criteriaStatus[0].status = 'met';
  const apply = await engine.decide(ctx({
    spec: spec({ successCriteria: criteria }),
    goal: afterSelection,
    snapshot: { elements },
  }));
  assert.equal(apply.action.kind, 'click');
  assert.equal(apply.action.target?.label, 'APPLY REPORT');
});

test('D-G208: 快捷键候选必须完整匹配和弦键，Ctrl+S 不得被 Ctrl+N 冒充', () => {
  const criteria = [{ criterion: 'CLICK Ctrl+S', status: 'unverified' as const }];
  const candidates = buildCandidates([
    elem('Ctrl+N'),
    elem('Ctrl+S'),
    elem('Ctrl+Shift+S'),
  ], criteria);
  assert.deepEqual(candidates.map(candidate => candidate.element.label), ['Ctrl+S']);
  assert.equal(candidates[0]?.score, 1);
});

test('ΝΩ-10: ②′ type 正例 —— 引号载荷优先（intentGrammar 无损提取）、密码判据记 sensitive；后缀兜底提取', async () => {
  const { client, calls } = idleClient();
  const engine = new PolicyEngine({ client });
  const dec = await engine.decide(
    ctx({
      spec: spec({ successCriteria: ['在密码框输入"hunter2"'] }),
      snapshot: snap({ elements: [elem('密码框', { role: 'input', confidence: 0.75 })] }),
    }),
  );
  assert.equal(dec.action.kind, 'type');
  assert.equal(dec.action.target?.label, '密码框');
  assert.deepEqual((dec.action.payload as { text?: string } | undefined)?.text, 'hunter2');
  assert.deepEqual(dec.action.target?.center, { x: 60, y: 40 });
  assert.equal(dec.action.utility, 0.75, 'type 效用 = 元素置信（与 ② 点击同律）');
  assert.equal(dec.action.riskTier, 'sensitive', '键入凭据判据（含「密码」）预分类 sensitive');
  assert.equal(dec.uncertain, false);
  assert.equal(dec.degraded, false);
  assert.equal(calls.length, 0, '②′ 是确定性通道，不触云脑');

  // 后缀兜底：无引号时取语义锚词后的合格残段
  const suffix = await engine.decide(
    ctx({
      spec: spec({ successCriteria: ['姓名栏输入张三'] }),
      snapshot: snap({ elements: [elem('姓名栏', { role: 'input', confidence: 0.8 })] }),
    }),
  );
  assert.equal(suffix.action.kind, 'type');
  assert.equal((suffix.action.payload as { text?: string } | undefined)?.text, '张三');
  assert.equal(suffix.action.riskTier, 'benign');
});

test('D-G101: 目标标签加引号不得遮蔽真实输入载荷；混合引号与无引号后缀均保真', async () => {
  const { client, calls } = idleClient();
  const engine = new PolicyEngine({ client });
  for (const criterion of [
    '在「姓名」输入框输入 "Alice"',
    '在「姓名」输入框输入「Alice」',
    '在「姓名」输入框输入 Alice',
  ]) {
    for (const label of ['姓名', '姓名 Alice', '姓名 姓名']) {
      const dec = await engine.decide(ctx({
        spec: spec({ successCriteria: [criterion] }),
        snapshot: snap({ elements: [elem(label, { role: 'input', confidence: 0.9 })] }),
      }));
      assert.equal(dec.action.kind, 'type', `${criterion} / ${label}`);
      assert.equal(dec.action.target?.label, label, criterion);
      assert.equal((dec.action.payload as { text?: string } | undefined)?.text, 'Alice', `${criterion} / ${label}`);
    }
  }
  assert.equal(calls.length, 0, '确定性载荷提取不触云脑');
});

test('OCR-紧凑标签: REPORTNAME 匹配 REPORT NAME 并自主产 type', async () => {
  const { client, calls } = idleClient();
  const engine = new PolicyEngine({ client });
  const dec = await engine.decide(ctx({
    spec: spec({ successCriteria: ['输入 "Q4 REPORT" 到 REPORT NAME', '点击 SAVE REPORT'] }),
    snapshot: snap({ elements: [
      elem('REPORTNAME', { role: 'input', confidence: 0.88 }),
      elem('SAVE REPORT', { role: 'button', confidence: 0.79 }),
    ] }),
  }));
  assert.equal(dec.action.kind, 'type');
  assert.equal(dec.action.target?.label, 'REPORTNAME');
  assert.deepEqual((dec.action.payload as { text?: string } | undefined)?.text, 'Q4 REPORT');
  assert.equal(calls.length, 0);
});

test('OCR-紧凑标签: SAVEREPORT 可匹配点击判据，反序/后缀噪声不得匹配', async () => {
  const { client } = idleClient();
  const engine = new PolicyEngine({ client });
  const click = await engine.decide(ctx({
    spec: spec({ successCriteria: ['点击 SAVE REPORT'] }),
    snapshot: snap({ elements: [elem('SAVEREPORT', { role: 'button', confidence: 0.8 })] }),
  }));
  assert.equal(click.action.kind, 'click');
  assert.equal(click.action.target?.label, 'SAVEREPORT');

  const criteria = [{ criterion: '输入 "Q4 REPORT" 到 REPORT NAME', status: 'unverified' as const }];
  assert.deepEqual(buildCandidates([
    elem('NAMEREPORT', { role: 'input' }),
    elem('REPORTNAMEX', { role: 'input' }),
    elem('MYREPORTNAME', { role: 'input' }),
  ], criteria), []);
});

test('ΝΩ-10: ②′ type 反例 —— 纯标签判据无载荷 / 候选非 input 角色 / 点击动词守卫 ⇒ 不产 type，回退 ② 点击', async () => {
  const { client } = idleClient();
  const engine = new PolicyEngine({ client });
  // 「输入密码」：后缀 =「密码」是语义锚词 ⇒ 拿不准不产
  const noPayload = await engine.decide(
    ctx({
      spec: spec({ successCriteria: ['输入密码'] }),
      snapshot: snap({ elements: [elem('密码框', { role: 'input' })] }),
    }),
  );
  assert.equal(noPayload.action.kind, 'click', '无载荷可提取 ⇒ 走 ② 点击（聚焦交给执行层）');
  assert.equal(noPayload.action.target?.label, '密码框');

  // 匹配候选是 button 角色 ⇒ 不是键入落点
  const notInput = await engine.decide(
    ctx({
      spec: spec({ successCriteria: ['在输入框输入"hi"'] }),
      snapshot: snap({ elements: [elem('输入框', { role: 'button' })] }),
    }),
  );
  assert.equal(notInput.action.kind, 'click', 'role≠input ⇒ ②′ 不点火');

  // 判据明说「点击」⇒ 尊重点击意图
  const clickIntent = await engine.decide(
    ctx({
      spec: spec({ successCriteria: ['点击输入框并输入"hi"'] }),
      snapshot: snap({ elements: [elem('输入框', { role: 'input' })] }),
    }),
  );
  assert.equal(clickIntent.action.kind, 'click', '点击动词守卫 ⇒ 不产 type');
});

test('ΝΩ-10: ②′ drag 正反例 —— 两个引号落点锚定快照 ⇒ 产 drag（payload.end=目的地中心）；落点不足不产', async () => {
  const { client } = idleClient();
  const engine = new PolicyEngine({ client });
  const dec = await engine.decide(
    ctx({
      spec: spec({ successCriteria: ['把「图标A」拖到「文件夹B」'] }),
      snapshot: snap({
        elements: [
          elem('图标A'),
          elem('文件夹B', { bbox: { x0: 200, y0: 200, x1: 400, y1: 300 }, confidence: 0.7 }),
        ],
      }),
    }),
  );
  assert.equal(dec.action.kind, 'drag');
  assert.equal(dec.action.target?.label, '图标A', 'target = 被拖的源元素');
  const payload = dec.action.payload as { end?: { x: number; y: number }; toLabel?: string } | undefined;
  assert.deepEqual(payload?.end, { x: 300, y: 250 }, 'payload.end = 目的地元素中心（执行层契约）');
  assert.equal(payload?.toLabel, '文件夹B');
  assert.equal(dec.action.utility, Math.min(0.8, 0.7), 'drag 效用 = 源/目的置信取小（保守）');
  assert.equal(dec.action.riskTier, 'benign');

  // 反例：只有一个引号落点 ⇒ 拿不准不产，回退 ② 点击
  const lone = await engine.decide(
    ctx({
      spec: spec({ successCriteria: ['把「图标A」拖动'] }),
      snapshot: snap({ elements: [elem('图标A')] }),
    }),
  );
  assert.equal(lone.action.kind, 'click', '落点不足 ⇒ drag 不点火');

  // 风险预分类扫源+目的双标签：拖到「删除区」⇒ destructive
  const danger = await engine.decide(
    ctx({
      spec: spec({ successCriteria: ['把「图标A」拖到「删除区」'] }),
      snapshot: snap({ elements: [elem('图标A'), elem('删除区')] }),
    }),
  );
  assert.equal(danger.action.kind, 'drag');
  assert.equal(danger.action.riskTier, 'destructive');
});

test('ΝΩ-10: ④ 僵局三级退避 —— scroll → inspect → hotkey Tab → scroll 环回；Esc 热键不进轮换家族', async () => {
  const { client } = idleClient();
  const engine = new PolicyEngine({ client });
  const stagnant = [
    { action: act('click'), outcome: 'no_effect' as const },
    { action: act('click'), outcome: 'no_effect' as const },
  ];
  // 第 1 棒：无切换史 ⇒ scroll（旧缺省不变）
  const s1 = await engine.decide(ctx({ snapshot: snap({ elements: [elem('天气')] }), history: stagnant }));
  assert.equal(s1.action.kind, 'scroll');
  // 第 2 棒：上次 scroll ⇒ inspect（旧二元轮换不变）
  const s2 = await engine.decide(
    ctx({
      snapshot: snap({ elements: [elem('天气')] }),
      history: [...stagnant, { action: act('scroll', { direction: 'down' }), outcome: 'no_effect' }],
    }),
  );
  assert.equal(s2.action.kind, 'inspect');
  // 第 3 棒：上次 inspect ⇒ hotkey Tab 焦点周游（第三级，与探索层 hotkey#tab 同先例）
  const s3 = await engine.decide(
    ctx({
      snapshot: snap({ elements: [elem('天气')] }),
      history: [...stagnant, { action: act('inspect'), outcome: 'no_effect' }],
    }),
  );
  assert.equal(s3.action.kind, 'hotkey');
  assert.deepEqual(s3.action.payload, { keys: ['tab'] });
  assert.equal(s3.action.utility, 0.5, '第三级效用与 scroll/inspect 同基线');
  assert.match(s3.action.rationale, /连续 2 次无效果/);
  assert.match(s3.action.rationale, /Tab/);
  // 环回：上次 Tab 热键 ⇒ scroll
  const s4 = await engine.decide(
    ctx({
      snapshot: snap({ elements: [elem('天气')] }),
      history: [...stagnant, { action: act('hotkey', { keys: ['tab'] }), outcome: 'no_effect' }],
    }),
  );
  assert.equal(s4.action.kind, 'scroll');
  // Esc 热键不是切换家族成员：只见过 Esc ⇒ 轮换状态视为无史 ⇒ scroll
  const esc = await engine.decide(
    ctx({
      snapshot: snap({ elements: [elem('天气')] }),
      history: [...stagnant, { action: act('hotkey', { keys: ['esc'] }), outcome: 'no_effect' }],
    }),
  );
  assert.equal(esc.action.kind, 'scroll', '弹窗 Esc 不算切换动作');
});

test('ΝΩ-10: 并列破平吃新鲜度 —— 点过且 no_effect 的带内候选让位给点过且有进展者（端到端）', async () => {
  // 两候选同分并列（均 1.0 覆盖率、同置信）⇒ 带内交 Φ-9 沙盘：
  //   甲按钮（点过且 no_effect）：info = 0.3 − 0.1 = 0.2
  //   乙按钮（点过但有进展）　：info = 0.3（基线不修正，progress ×0.6 另记账）
  // 旧律（无 no_effect 透传）两人 info 恒 0.1 ⇒ 效用全并列取输入序（甲胜）；
  // 新律乙胜 —— 带内从「标签陌生度」单维扩出「新鲜度」维。
  const engine = new PolicyEngine({ useVlmWhenUncertain: false });
  const history: PolicyContext['history'] = [
    { action: clickAct('甲按钮'), outcome: 'no_effect' },
    { action: clickAct('乙按钮'), outcome: 'progress' },
  ];
  const dec = await engine.decide(
    ctx({
      spec: spec({ goal: '完成选择', successCriteria: ['点击甲按钮或乙按钮'] }),
      snapshot: snap({ elements: [elem('甲按钮'), elem('乙按钮')] }),
      history,
    }),
  );
  assert.equal(dec.action.kind, 'click');
  assert.equal(dec.action.target?.label, '乙按钮', '点过且 no_effect 的甲让位给有点进展的乙');
  assert.equal(dec.candidates?.[0].target?.label, '乙按钮', '排名候选同样体现新鲜度破平');
});
