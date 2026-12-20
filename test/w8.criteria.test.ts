// test/w8.criteria.test.ts
// W8-B4（任务一：判据证伪能力）执法测试 —— 两层：
//   A. criteriaEval 纯函数层：肯定/否定/容错边界/OCR 缺席诚实降级 四类用例
//      （否定判据 DSL：'mustNotAppear:' / '不得出现：' 前缀；fuzzy 容错沿用
//      fuzzy.ts ⌈m/6⌉ 立法 + <3 字符短模式只走精确匹配的 actionGate 同律护栏；
//      OCR 语料缺席 ⇒ degraded + 零证据 —— 否定判据绝不自动为真）；
//   B. autoPilot ⑧′ 环内接线层：生产终局复核同时执法正反判据，肯定条件只由
//      同一新鲜帧证真；缺席撤回旧 met，OCR 不可读保持 unverified，语义修订期间
//      的旧 OCR 不得跨文本授权。无复核端口时仅无视觉影响的兼容动作可沿用旧摘要，
//      其余路径 OCR 缺席 ⇒ 判据保持 unverified 靠步数保险丝收（aborted），肯定判据
//      fuzzy 近邻命中不在环内点火（「关门/开门」距离 1 类近邻不翻转既有终局语义 —— 器官层能力在册）。
// 全离线确定性：假感知（固定 textDigest）/ 假策略 / 假执行 / 注入时钟零真睡。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PolicyEngine } from '../src/autonomy/policyEngine.ts';
import {
  parseCriterion, evaluateCriteria, buildCriteriaPairs, fileSelectionCriteriaEvidence,
  isTypeCriterion, parseTypeCriterion, typeCriteriaEvidence, isFileSelectionCriterion, isClickCriterion,
  isScrollCriterion, parseScrollCriterion, scrollCriteriaEvidence,
} from '../src/autonomy/criteriaEval.ts';
import {
  runAutonomousLoop, GoalStateMachine,
  type AutonomyDeps, type PolicyAction, type WorldSnapshot,
} from '../src/autonomy/index.ts';

// ─── A1. DSL 解析：否定前缀形态（大小写/空白折叠 + 中英双语 + 全/半角冒号） ───

test('W8-判据①a: parseCriterion —— 否定前缀识别（中英 × 冒号 × 折叠）', () => {
  assert.deepEqual(parseCriterion('mustNotAppear:错误提示'), { polarity: 'must-not-appear', needle: '错误提示' });
  assert.deepEqual(parseCriterion('  MUSTNOTAPPEAR:  Error Banner  '), { polarity: 'must-not-appear', needle: 'error banner' });
  assert.deepEqual(parseCriterion('Must Not Appear: Error'), { polarity: 'must-not-appear', needle: 'error' });
  assert.deepEqual(parseCriterion('mustnotappear：错误'), { polarity: 'must-not-appear', needle: '错误' }, '全角冒号同律');
  assert.deepEqual(parseCriterion('不得出现：删除成功'), { polarity: 'must-not-appear', needle: '删除成功' });
  assert.deepEqual(parseCriterion('不得出现:删除成功'), { polarity: 'must-not-appear', needle: '删除成功' }, '半角冒号同律');
  // 无冒号的自然语句不是 DSL —— 恒为肯定字面判据（防误伤）
  assert.deepEqual(parseCriterion('屏幕不得出现错误'), { polarity: 'must-appear', needle: '屏幕不得出现错误' });
  assert.deepEqual(parseCriterion('Payment Success'), { polarity: 'must-appear', needle: 'payment success' });
  // 非法输入：非字符串/空白 ⇒ 空 needle（评估整条跳过）
  assert.deepEqual(parseCriterion(undefined), { polarity: 'must-appear', needle: '' });
  assert.deepEqual(parseCriterion('   '), { polarity: 'must-appear', needle: '' });
  // 前缀后无内容 ⇒ 非法否定判据（空 needle）
  assert.deepEqual(parseCriterion('mustNotAppear:'), { polarity: 'must-not-appear', needle: '' });
});

// ─── A2. 肯定判据：命中 ⇒ met；未命中 ⇒ 零证据（不证伪） ───

test('D-G145: SELECT/CHOOSE 文件判据是动作事实，普通视觉判据不误归类', () => {
  for (const raw of ['SELECT source.txt DOCUMENT', ' choose  proof.txt  DOCUMENT ']) {
    assert.equal(isFileSelectionCriterion(raw), true, raw);
  }
  for (const raw of ['UPLOAD source.txt DOCUMENT', 'SELECT source.txt', 'SELECT 文件 DOCUMENT', 'mustNotAppear:SELECT source.txt DOCUMENT', 'Payment Success']) {
    assert.equal(isFileSelectionCriterion(raw), false, raw);
  }
});

test('UI selection and file selection have disjoint evidence paths, including extensionless filenames', () => {
  for (const raw of ['Select "Dark Mode"', "Choose 'Add Folder'", 'Select 「夜间 模式」',
    'choose  12 pt', 'Select the Output menu', 'choose the Active tab.',
    'Select Sans Bold in the font chooser for the review notes.',
    'Choose the Northstar briefing in the playlist.']) {
    assert.equal(isClickCriterion(raw), true, raw);
    assert.equal(isFileSelectionCriterion(raw), false, raw);
  }
  for (const [raw, fileName, label] of [
    ['select README Manual', 'README', 'Manual'],
    ['select "two words.txt" Document', '"two words.txt"', 'Document'],
    ['choose the sample.txt menu', 'the sample.txt', 'menu'],
    ['select the upload menu', 'the', 'upload menu'],
    ['CHOOSE 12 pt', '12', 'pt'],
    ['SELECT the Output menu', 'the Output', 'menu'],
  ]) {
    assert.equal(isClickCriterion(raw), false, raw);
    assert.equal(isFileSelectionCriterion(raw), true, raw);
    assert.deepEqual(fileSelectionCriteriaEvidence([{ text: raw, index: 4 }], { fileName, label }),
      [{ index: 4, status: 'met' }], raw);
  }
  assert.deepEqual(fileSelectionCriteriaEvidence([{ text: 'choose 12 pt', index: 4 }],
    { fileName: '12', label: 'pt' }), []);
  for (const raw of ['select "Main Panel" now', 'choose "Q4 report.pdf"', 'select "malformed label',
    'choose 12 pt DOCUMENT', 'choose "A" "B"', 'mustNotAppear:select "Dark Mode"']) {
    assert.equal(isClickCriterion(raw), false, raw);
  }
});

test('file evidence preserves filename bytes and field order while folding the UI label', () => {
  const match = (raw: string, fileName: string, label = 'Main Document') =>
    fileSelectionCriteriaEvidence([{ text: raw, index: 7 }], { fileName, label });
  const positive = [{ index: 7, status: 'met' }];
  assert.deepEqual(match(' choose  Proof.v1.txt MAIN   DOCUMENT ', 'Proof.v1.txt'), positive);
  assert.deepEqual(match('SELECT Q4 REPORT.txt Main Document', 'Q4 REPORT.txt'), positive);
  assert.deepEqual(match('SELECT Q4  REPORT.txt Main Document', 'Q4  REPORT.txt'), positive);
  assert.deepEqual(match('SELECT report.txt DOCUMENT', 'report.txt', 'DOCUMENT'), positive);
  for (const [raw, selected] of [
    ['SELECT report.v1.txt Main Document', 'report-v1.txt'],
    ['SELECT report.v1.txt Main Document', 'REPORT.v1.TXT'],
    ['SELECT Q4 REPORT.txt Main Document', 'REPORT Q4.txt'],
    ['SELECT Q4 REPORT.txt Main Document', 'Q4  REPORT.txt'],
    ['SELECT Q4 REPORT.txt Main Document', 'Q4'],
    ['SELECT report.txt Document Main', 'report.txt'],
    ['SELECT report.txtMain Document', 'report.txt'],
    ['SELECT report.txt Main Document Applied', 'report.txt'],
    ['Main Document report.txt SELECT', 'report.txt'],
    ['UPLOAD report.txt Main Document', 'report.txt'],
    ['SELECT 文件.txt Main Document', '文件.txt'],
  ]) assert.deepEqual(match(raw, selected), [], raw);
});

test('D-G212: TYPE 判据严格解析与精确文本证据', () => {
  assert.equal(isTypeCriterion(' TYPE "B-proof" '), true);
  assert.equal(isTypeCriterion('TYPED "B-proof"'), false);
  assert.equal(parseTypeCriterion('TYPE "B-proof"'), 'B-proof');
  assert.equal(parseTypeCriterion('TYPE "B proof.txt"'), 'B proof.txt');
  for (const raw of ['TYPE ""', 'TYPE B-proof', 'TYPE "B-proof" extra', 'TYPE "B\nproof"', 'TYPE "B-proof"']) {
    if (raw === 'TYPE "B-proof"') continue;
    assert.equal(parseTypeCriterion(raw), null, raw);
  }
  assert.deepEqual(
    typeCriteriaEvidence([{ text: 'TYPE "B-proof"', index: 2 }], 'B-proof'),
    [{ index: 2, status: 'met' }],
  );
  assert.deepEqual(typeCriteriaEvidence([{ text: 'TYPE "B-proof"', index: 2 }], 'C-proof'), []);
});

test('D-G161: SCROLL 判据严格解析与精确方向/行数证据', () => {
  assert.equal(isScrollCriterion(' SCROLL down 5 '), true);
  assert.equal(isScrollCriterion('SCROLLED down 5'), false);
  assert.deepEqual(parseScrollCriterion('SCROLL down 5'), { direction: 'down', amount: 5 });
  assert.deepEqual(parseScrollCriterion('SCROLL up'), { direction: 'up', amount: 5 });
  for (const raw of ['SCROLL', 'SCROLL down 0', 'SCROLL down 1.5', 'SCROLL diagonal 5', 'SCROLL down 5 extra', 'SCROLL down 1001']) {
    assert.equal(parseScrollCriterion(raw), null, raw);
  }
  const criteria = [{ text: 'SCROLL down 5', index: 2 }];
  assert.deepEqual(scrollCriteriaEvidence(criteria, 'down', 5), [{ index: 2, status: 'met' }]);
  assert.deepEqual(scrollCriteriaEvidence(criteria, 'down', 4), []);
  assert.deepEqual(scrollCriteriaEvidence(criteria, 'up', 5), []);
});

test('W8-判据①b: 肯定判据 —— 精确命中（折叠）⇒ met；未命中 ⇒ 零证据', () => {
  const hit = evaluateCriteria([{ text: 'Payment  SUCCESS', index: 0 }], 'banner: payment success (done)');
  assert.deepEqual(hit.evidence, [{ index: 0, status: 'met', polarity: 'must-appear' }], '大小写+空白折叠后命中');
  assert.equal(hit.degraded, false);
  const miss = evaluateCriteria([{ text: '订单已提交', index: 3 }], '购物车 结算 优惠券');
  assert.deepEqual(miss.evidence, [], '未命中不产 violated —— 「没找到」不是「被证伪」（宁缺毋错）');
});

test('W8-判据①c: 紧凑 OCR 词元可覆盖连续判词，但不得反序/后缀/任意子串命中', () => {
  const criterion = 'ENTER "Q4 REPORT" REPORT NAME';
  const hit = evaluateCriteria([{ text: criterion, index: 0 }], 'ENTER "Q4 REPORT" REPORTNAME');
  assert.deepEqual(hit.evidence, [{ index: 0, status: 'met', polarity: 'must-appear' }]);
  for (const corpus of [
    'ENTER "Q4 REPORT" NAMEREPORT',
    'ENTER "Q4 REPORT" REPORTNAMEX',
    'ENTER "Q4 REPORT" MYREPORTNAME',
    'REPORTNAME',
  ]) {
    assert.deepEqual(evaluateCriteria([{ text: criterion, index: 0 }], corpus).evidence, [], corpus);
  }
  const negative = evaluateCriteria(
    [{ text: 'mustNotAppear:A B C D E F G H', index: 1 }],
    'ABCDEFGH',
  );
  assert.deepEqual(negative.evidence, [{ index: 1, status: 'met', polarity: 'must-not-appear' }], '否定面不消费肯定面紧凑覆盖通道');
});

test('different options, numbers, filenames and negated statements cannot prove completion', () => {
  const reject = [
    ['RegionSouth', 'RegionNorth'], ['Region South', 'Region North'],
    ['Order ID 1224', 'Order ID 1234'], ['Ticket_4931', 'Ticket_4932'],
    ['Invoice 42', 'Invoice 420'], ['金额80', '金额800元'], ['金额80', '金额50'],
    ['500', '1,500'], ['20', '20.01'], ['10', '10%'], ['15', '-15'], ['20', '20,123'],
    ['invoice 12.34', 'invoice 12,34'], ['Order42', 'Order42-copy'],
    ['report.pdf', 'report.doc'], ['proof.txt', 'proof.txt.bak'], ['report', 'other.report'],
    ['OK', 'SMOKE'], ['paid', 'unpaid'], ['paid', 'payment.paid.txt'],
    ['payment accepted', 'payment NOT accepted'], ['payment accepted', 'payment was accepted'],
    ['approved', 'not approved'], ['approved', 'no longer approved'],
    ['paid', 'not yet paid'], ['approved', 'not yet been approved'], ['paid', 'pending paid'], ['approved', "isn't approved"], ['payment success', 'no payment success'],
    ['payment success', 'not paymentsuccess'], ['success', 'unsuccessful'],
    ['订单已提交', '订单未提交'], ['已付款', '未付款'], ['未付款', '已付款'],
    ['支付成功', '未支付成功'], ['同意', '不同意'], ['已提交', '尚未提交'],
    ['已付款', '待付款'], ['已提交', '待提交'], ['通过', '不予通过'],
    ['订单交易处理成功', '订单交易处理失败'], ['已启用', '已停用'], ['付款', '无法付款'],
    ['号码一二三', '号码一三三'], ['UserName', 'UserNarne'], ['已付款', '付款中'],
  ];
  for (const [text, corpus] of reject) {
    for (const tolerance of [undefined, 0, 25]) {
      assert.deepEqual(evaluateCriteria([{ text, index: 3 }], corpus, { tolerance }).evidence,
        [], text + ' vs ' + corpus);
    }
  }
  for (const [text, corpus] of [
    ['RegionSouth', 'RegionNorth'], ['Invoice 42', 'Invoice 420'], ['paid', 'unpaid'],
    ['Order 45', 'Order 46'], ['已付款', '未付款'], ['UserName', 'UserNarne'],
  ]) {
    const [disjoint] = buildCriteriaPairs(['mustNotAppear:' + text]);
    assert.equal(evaluateCriteria([disjoint], corpus).evidence[0]?.status, 'met');
    assert.deepEqual(evaluateCriteria([disjoint], corpus, { corpusIncomplete: true }).evidence, []);
  }
  // Negative DSL forbids a literal occurrence, even within a denial.
  assert.equal(evaluateCriteria(buildCriteriaPairs(['mustNotAppear:paid']), 'not paid').evidence[0]?.status, 'violated');
});

test('valid witnesses are local and can follow another conflicting occurrence', () => {
  for (const [text, corpus] of [
    ['paid', 'unpaid  not paid  paid.'], ['approved', 'not approved, now approved'],
    ['payment success', 'not paymentsuccess. paymentsuccess'],
    ['Order 456', 'Order 4567 then ORDER 456.'], ['金额80', '提交金额80元'],
    ['report.txt', 'report.txt.bak report.txt.'], ['report', '报告report可见'],
    ['支付成功', '未支付成功，支付成功'], ['Payment Success', 'payrnnt success banner'],
    ['支付成功清单', '未付款 支付成巧清单 待办事项'], ['Payment Success', 'payrnent success banner'], ['payment done', 'payrnent failed payrnent done'], ['完成任务', '以上操作完成任务了'],
  ]) assert.equal(evaluateCriteria(buildCriteriaPairs([text]), corpus).evidence[0]?.status, 'met', corpus);
  assert.deepEqual(evaluateCriteria(buildCriteriaPairs(['Payment Success']), 'payrnnt success',
    { tolerance: 1 }).evidence, []);
});

// ─── A3. 否定判据：命中禁词 ⇒ violated；语料在场未命中 ⇒ met ───

test('W8-判据②: 否定判据 —— 命中 ⇒ violated（证伪面）；在场未命中 ⇒ met', () => {
  const hit = evaluateCriteria([{ text: 'mustNotAppear:错误提示', index: 1 }], '操作完成 错误提示 重新加载');
  assert.deepEqual(hit.evidence, [{ index: 1, status: 'violated', polarity: 'must-not-appear' }], 'OCR 命中否定词 ⇒ 判据为假');
  const clean = evaluateCriteria([{ text: '不得出现：删除成功', index: 1 }], '操作完成 文件保留 重新加载');
  assert.deepEqual(clean.evidence, [{ index: 1, status: 'met', polarity: 'must-not-appear' }], '语料在场且无禁词 ⇒ 本次观察支持判据为真');
  // 混合判据账：肯定未命中（零证据）+ 否定命中（violated）并存
  const mixed = evaluateCriteria(
    [{ text: '订单已提交', index: 0 }, { text: 'mustNotAppear:error', index: 1 }],
    'system error occurred',
  );
  assert.deepEqual(mixed.evidence, [{ index: 1, status: 'violated', polarity: 'must-not-appear' }]);
});

// ─── A4. fuzzy 容错边界：⌈m/6⌉ 立法 + 短模式护栏 ───

test('W8-判据③a: fuzzy 容错 —— 距离在 ⌈m/6⌉ 内命中、越界不命中（沿用 fuzzy.ts 立法）', () => {
  // 'payment success' 15 字符 ⇒ 容差 ⌈15/6⌉ = 3
  const near = evaluateCriteria([{ text: 'Payment Success', index: 0 }], 'payrnnt success banner');
  assert.deepEqual(near.evidence, [{ index: 0, status: 'met', polarity: 'must-appear' }], 'OCR 噪声距离 2 ≤ 3 ⇒ 容错命中（补精确匹配之漏）');
  const far = evaluateCriteria([{ text: 'Payment Success', index: 0 }], 'payxxxx success banner');
  assert.deepEqual(far.evidence, [], '距离 4 > 3 ⇒ 不命中（容差即边界，不放水）');
  // 否定判据同律吃容错：禁词带 OCR 噪声也算命中（证伪面宁可敏感）
  const negNear = evaluateCriteria([{ text: 'mustNotAppear:删除成功', index: 0 }], '操作完成 删陟成功 重新加载');
  assert.deepEqual(negNear.evidence, [{ index: 0, status: 'violated', polarity: 'must-not-appear' }], '禁词距离 1 ≤ ⌈4/6⌉=1 ⇒ violated');
});

test('W8-判据③b: 短模式护栏 —— <3 字符只走精确匹配（actionGate wholeHit 同律）', () => {
  // 'ab' 对 '0k' 的编辑距离 1 ≤ ⌈2/6⌉=1 —— fuzzy 会误命中，护栏必须拦下
  const pos = evaluateCriteria([{ text: 'ab', index: 0 }], '0k');
  assert.deepEqual(pos.evidence, [], '短模式不走 fuzzy：肯定判据零证据');
  const neg = evaluateCriteria([{ text: 'mustNotAppear:ab', index: 0 }], '0k');
  assert.deepEqual(neg.evidence, [{ index: 0, status: 'met', polarity: 'must-not-appear' }], '短模式不走 fuzzy：否定判据不因近似而 violated');
  // 精确通道不受护栏影响：恰好出现 ⇒ 正常命中
  const exact = evaluateCriteria([{ text: 'ab', index: 0 }], 'xx ab yy');
  assert.deepEqual(exact.evidence, [{ index: 0, status: 'met', polarity: 'must-appear' }]);
});

// ─── A5. OCR 缺席诚实降级：否定判据不得自动为真（三态判决纪律） ───

test('W8-判据④: OCR 缺席/不可读 ⇒ degraded + 零证据 —— 否定判据绝不自动为真', () => {
  for (const corpus of [null, undefined, '', '   \t\n  ']) {
    const out = evaluateCriteria(
      [{ text: 'mustNotAppear:错误', index: 0 }, { text: '任务完成', index: 1 }],
      corpus as string | null | undefined,
    );
    assert.deepEqual(out.evidence, [], `语料 ${JSON.stringify(corpus)} ⇒ 零证据`);
    assert.equal(out.degraded, true, '诚实申报降级');
    assert.ok(out.notes.length >= 1 && out.notes[0]!.includes('缺席'), '注记如实在案');
  }
});

// ─── A6. 防御式：垃圾输入绝不抛 ───

test('W8-判据⑤: 防御式 —— 非法判据对/垃圾下标整条跳过，绝不抛', () => {
  const out = evaluateCriteria(
    [
      null, { text: 123, index: 1 }, { text: '  ', index: 2 }, { text: 'ok', index: -1 },
      { text: 'ok', index: 1.5 }, { text: 'mustNotAppear:', index: 3 }, { text: 'ok done', index: 4 },
    ] as Array<{ text: unknown; index: number }>,
    'all ok done here',
  );
  assert.deepEqual(out.evidence, [{ index: 4, status: 'met', polarity: 'must-appear' }], '唯一合法条目按原下标产出');
  assert.equal(out.degraded, false);
  assert.deepEqual(buildCriteriaPairs('garbage'), [], '非数组判据账 ⇒ 空账');
  assert.deepEqual(
    buildCriteriaPairs(['ok', 42, '  ', 'done']),
    [{ text: 'ok', index: 0 }, { text: 'done', index: 3 }],
    '非法剔除但下标不平移（锚定 spec 原位）',
  );
});

// ─── B. autoPilot ⑧′ 环内接线（全离线轻量环） ───

/** 固定 OCR 语料的世界快照（textDigest 即 ⑧′ 的语料源） */
function snapshotOf(textDigest: string, degraded: string[] = []): WorldSnapshot {
  return {
    takenAt: 1, width: 1920, height: 1080, dhash: 'ff00ff00ff00ff00',
    elements: [], textDigest, popups: [], focusedRegion: null, sceneLabel: '', degraded,
  };
}

/** 观察性动作（declare —— 不改世界但走完整 ②→⑦→⑧ 链，⑧′ 随行） */
const OBSERVE_ACTION: PolicyAction = {
  kind: 'declare',
  rationale: '测试桩：观察一拍',
  expectedEffect: '不改变世界',
  utility: 0.5,
  riskTier: 'benign',
};

const WORLD_ACTION: PolicyAction = {
  kind: 'click',
  target: { bbox: { x0: 10, y0: 20, x1: 60, y1: 50 }, center: { x: 35, y: 35 }, label: '变更安全状态' },
  rationale: '测试桩：改变屏幕安全状态',
  expectedEffect: '禁词状态发生变化',
  utility: 0.8,
  riskTier: 'benign',
};

/** 轻量环依赖：感知恒返固定语料屏 / 策略恒 declare / 执行 progress（零判据证据） */
function loopDeps(
  goal: GoalStateMachine,
  textDigest: string,
  opts: { degraded?: string[]; negativeRecheck?: () => Promise<string | null> } = {},
): AutonomyDeps {
  return {
    perceive: async () => snapshotOf(textDigest, opts.degraded),
    policy: { decide: async () => ({ action: OBSERVE_ACTION, uncertain: false, degraded: false }) },
    execute: async () => ({ outcome: 'progress' as const }),
    goal,
    now: () => 1_700_000_000_000,
    sleep: async () => {},
    ...(opts.negativeRecheck ? { negativeRecheck: opts.negativeRecheck } : {}),
  };
}

test('PolicyEngine dispatches verified SELECT captions, but refuses ambiguous labels and file requests', async () => {
  const policy = new PolicyEngine({ useVlmWhenUncertain: false });
  for (const [criterion, label, role, count, reason] of [
    ['Select "Print Layout"', 'Print Layout', 'button', 1, ''],
    ['Choose 14 pt', '14pt', 'unknown', 1, ''],
    ['select the View menu', 'View', 'menu', 1, ''],
    ['Choose "Print Layout"', 'Print Layout', 'button', 2, 'ambiguous-target'],
    ['Select "Print Layout"', 'Print Layout', 'button', 0, 'unresolved-target'],
    ['Select the View.txt menu', 'View.txt', 'menu', 1, 'file-selection-requires-host-tutorial'],
  ] as const) {
    const goal = new GoalStateMachine({ goal: criterion, successCriteria: [criterion], maxSteps: 1 });
    const snapshot = snapshotOf(label);
    for (let i = 0; i < count; i++) {
      const x = 100 * i;
      snapshot.elements.push({ label, role, source: 'local', confidence: 0.92,
        interactive: role === 'unknown' ? null : true, bbox: { x0: x, y0: 10, x1: x + 80, y1: 40 },
        center: { x: x + 40, y: 25 } });
    }
    const { action } = await policy.decide({ snapshot, spec: goal.spec, goal: goal.progress, history: [] });
    assert.equal(action.kind, reason ? 'escalate' : 'click', criterion);
    assert.equal(action.payload?.criterion, criterion);
    if (reason) assert.equal(action.payload?.reason, reason, criterion);
    else assert.equal(action.target?.label, label, criterion);
  }
});

test('UI selection requires a matching click receipt, never a caption visible before dispatch', async () => {
  const criterion = 'Select "Print Layout"';
  for (const physicalDispatches of [0, 1]) {
    const goal = new GoalStateMachine({ goal: criterion, successCriteria: [criterion], maxSteps: 1 });
    const deps = loopDeps(goal, criterion);
    const action: PolicyAction = {
      ...WORLD_ACTION, target: { ...WORLD_ACTION.target!, label: 'Print Layout' }, payload: { criterion },
    };
    deps.policy = { decide: async () => ({ action, uncertain: false, degraded: false }) };
    deps.execute = async () => ({ outcome: 'progress', physicalDispatches,
      criteriaEvidence: [{ index: 0, status: 'met' }] });
    deps.criteriaRecheck = async () => physicalDispatches ? '' : criterion;
    const run = await runAutonomousLoop(deps, { maxSteps: 1 });
    assert.equal(run.phase, physicalDispatches ? 'achieved' : 'aborted');
    assert.equal(goal.progress.criteriaStatus[0].status, physicalDispatches ? 'met' : 'unverified');
  }
});

test('same-frame review revokes a wrong option, amount or denied status even after apparent progress', async () => {
  for (const [expected, seen] of [
    ['RegionSouth', 'RegionNorth'], ['Invoice 42', 'Invoice 420'],
    ['Order accepted', 'Order NOT accepted'], ['订单已提交', '订单未提交'],
  ]) {
    const goal = new GoalStateMachine({ goal: 'Read status', successCriteria: [expected], maxSteps: 1 });
    const deps = loopDeps(goal, seen);
    deps.execute = async () => ({ outcome: 'progress', criteriaEvidence: [{ index: 0, status: 'met' }] });
    deps.criteriaRecheck = async () => seen;
    const run = await runAutonomousLoop(deps, { maxSteps: 1 });
    assert.equal(run.phase, 'aborted', seen);
    assert.equal(goal.progress.criteriaStatus[0]?.status, 'unverified');
  }
});

test('W8-环①: 否定判据命中 ⇒ failed 终局（证伪面进闭环 —— 第一个执行步即熔断）', async () => {
  const goal = new GoalStateMachine({
    goal: '清理临时文件',
    successCriteria: ['mustNotAppear:删除失败'],
    maxSteps: 4,
  });
  const r = await runAutonomousLoop(loopDeps(goal, '清理完成 删除失败 重试'), { maxSteps: 4 });
  assert.equal(r.phase, 'failed', 'OCR 命中否定词 ⇒ goalState 判定律第 1 条 failed');
  assert.equal(r.steps, 1, '第一个执行步 ⑧′ 回填 violated ⇒ ⑨ 即熔断');
  assert.equal(goal.progress.criteriaStatus[0]!.status, 'violated');
});

test('W8-环②: 否定判据缺席 + 肯定判据命中（execute 通道）⇒ achieved（两通道合流）', async () => {
  const goal = new GoalStateMachine({
    goal: '提交订单',
    successCriteria: ['订单已提交', 'mustNotAppear:错误提示'],
    maxSteps: 4,
  });
  // 极性分工：肯定面 met 归 execute 侧判据证据（runtime 既定管辖）；否定面归 ⑧′
  const deps = loopDeps(goal, '订单已提交 感谢您的购买');
  deps.execute = async () => ({
    outcome: 'progress' as const,
    criteriaEvidence: [{ index: 0, status: 'met' as const }],
  });
  const r = await runAutonomousLoop(deps, { maxSteps: 4 });
  assert.equal(r.phase, 'achieved', '肯定命中（execute 通道）+ 否定在场未命中（⑧′ met）⇒ 全 met');
  assert.equal(r.steps, 1);
  const cs = goal.progress.criteriaStatus;
  assert.equal(cs[0]!.status, 'met');
  assert.equal(cs[1]!.status, 'met');
});

test('W8-环③: OCR 缺席（textDigest 空）⇒ 否定判据保持 unverified，靠步数保险丝收', async () => {
  const goal = new GoalStateMachine({
    goal: '清理临时文件',
    successCriteria: ['mustNotAppear:删除失败'],
    maxSteps: 2,
  });
  const r = await runAutonomousLoop(loopDeps(goal, ''), { maxSteps: 2 });
  assert.equal(r.phase, 'aborted', '看不见 ⇒ 不判（否定判据不自动为真）⇒ 保险丝收场');
  assert.equal(r.steps, 2);
  assert.equal(goal.progress.criteriaStatus[0]!.status, 'unverified', '诚实：从未被证真也从未被证伪');
});

for (const failure of ['null', 'throw'] as const) {
  test(`D-G136: 动作后重采${failure}不得借动作前净帧伪造否定 met`, async () => {
    const goal = new GoalStateMachine({
      goal: '触发错误后检查安全终局',
      successCriteria: ['任务完成', 'mustNotAppear:错误提示'],
      maxSteps: 1,
    });
    let currentText = '任务完成';
    const deps = loopDeps(goal, currentText, {
      negativeRecheck: async () => {
        if (failure === 'throw') throw new Error('terminal capture unavailable');
        return null;
      },
    });
    deps.perceive = async () => snapshotOf(currentText);
    deps.policy = { decide: async () => ({ action: WORLD_ACTION, uncertain: false, degraded: false }) };
    deps.execute = async () => {
      currentText = '任务完成 错误提示';
      return {
        outcome: 'progress' as const,
        criteriaEvidence: [{ index: 0, status: 'met' as const }],
      };
    };
    const r = await runAutonomousLoop(deps, { maxSteps: 1 });
    assert.equal(r.phase, 'aborted', '动作前净帧不能证明动作后无禁词');
    assert.equal(r.steps, 1);
    assert.equal(goal.progress.criteriaStatus[0]?.status, 'met');
    assert.equal(goal.progress.criteriaStatus[1]?.status, 'unverified');
  });

  test(`D-G136: 动作后重采${failure}不得借动作前违规帧伪造否定 violated`, async () => {
    const goal = new GoalStateMachine({
      goal: '清除错误后检查安全终局',
      successCriteria: ['任务完成', 'mustNotAppear:错误提示'],
      maxSteps: 1,
    });
    let currentText = '任务完成 错误提示';
    const deps = loopDeps(goal, currentText, {
      negativeRecheck: async () => {
        if (failure === 'throw') throw new Error('terminal capture unavailable');
        return null;
      },
    });
    deps.perceive = async () => snapshotOf(currentText);
    deps.policy = { decide: async () => ({ action: WORLD_ACTION, uncertain: false, degraded: false }) };
    deps.execute = async () => {
      currentText = '任务完成';
      return {
        outcome: 'progress' as const,
        criteriaEvidence: [{ index: 0, status: 'met' as const }],
      };
    };
    const r = await runAutonomousLoop(deps, { maxSteps: 1 });
    assert.equal(r.phase, 'aborted', '动作前违规帧不能证明动作后仍有禁词');
    assert.equal(r.steps, 1);
    assert.equal(goal.progress.criteriaStatus[0]?.status, 'met');
    assert.equal(goal.progress.criteriaStatus[1]?.status, 'unverified');
  });
}

test('D-G134: 否定复核不可用时截断摘要盲区保持 unverified，不伪造 achieved', async () => {
  const prefix = '任务完成'.repeat(400);
  const goal = new GoalStateMachine({
    goal: '长页面安全检查',
    successCriteria: ['任务完成', 'mustNotAppear:错误提示'],
    maxSteps: 2,
  });
  const deps = loopDeps(goal, prefix, {
    degraded: ['digest-truncated'],
    negativeRecheck: async () => null,
  });
  deps.execute = async () => ({
    outcome: 'progress' as const,
    criteriaEvidence: [{ index: 0, status: 'met' as const }],
  });
  const r = await runAutonomousLoop(deps, { maxSteps: 2 });
  assert.equal(r.phase, 'aborted', '部分语料不能证明盲区无禁词 ⇒ 不得 achieved');
  assert.equal(goal.progress.criteriaStatus[0]?.status, 'met');
  assert.equal(goal.progress.criteriaStatus[1]?.status, 'unverified');
});

test('D-G134: 截断复核撤回旧否定 met，不再让后续肯定命中伪造 achieved', async () => {
  const prefix = '任务完成'.repeat(400);
  const goal = new GoalStateMachine({
    goal: '长页面跨帧安全检查',
    successCriteria: ['任务完成', 'mustNotAppear:错误提示'],
    maxSteps: 2,
  });
  goal.begin();
  goal.recordCriterion(1, 'met');
  const deps = loopDeps(goal, prefix, {
    degraded: ['digest-truncated'],
    negativeRecheck: async () => null,
  });
  deps.execute = async () => ({
    outcome: 'progress' as const,
    criteriaEvidence: [{ index: 0, status: 'met' as const }],
  });
  const r = await runAutonomousLoop(deps, { maxSteps: 2 });
  assert.equal(r.phase, 'aborted', '本轮否定证据未知应撤回旧 met，不得与肯定命中合成假终局');
  assert.equal(goal.progress.criteriaStatus[0]?.status, 'met');
  assert.equal(goal.progress.criteriaStatus[1]?.status, 'unverified');
});

test('D-G134: 否定复核的当帧全文仍可发现截断线后的禁词', async () => {
  const prefix = '任务完成'.repeat(400);
  const goal = new GoalStateMachine({
    goal: '长页面安全检查',
    successCriteria: ['mustNotAppear:错误提示'],
    maxSteps: 2,
  });
  const r = await runAutonomousLoop(loopDeps(goal, prefix, {
    degraded: ['digest-truncated'],
    negativeRecheck: async () => `${prefix}错误提示`,
  }), { maxSteps: 2 });
  assert.equal(r.phase, 'failed', '全文重采不受摘要截断限制');
  assert.equal(goal.progress.criteriaStatus[0]?.status, 'violated');
});

test('W8-环④: 肯定判据的 fuzzy 近邻命中不在环内点火 —— 既有终局语义零回归', async () => {
  // 「关门标记」对「开门标记」编辑距离 1 ≤ ⌈4/6⌉=1 —— 器官层 fuzzy 会命中，但
  // 无复核端口的兼容路径中，环内 ⑧′ 只执法否定面（肯定面 met 归 execute 通道），
  // 短判据的近邻误命中绝不翻转既有终局语义（w5steer 全链换支场景的行为契约）。
  const goal = new GoalStateMachine({
    goal: '开关门流程演示',
    successCriteria: ['开门标记', '关门标记'],
    maxSteps: 2,
  });
  const r = await runAutonomousLoop(loopDeps(goal, '开门标记 任务界面'), { maxSteps: 2 });
  assert.equal(r.phase, 'aborted', '肯定判据缺一 ⇒ 照旧步保险丝中止（零回归）');
  assert.equal(goal.progress.criteriaStatus[1]!.status, 'unverified');
  // 器官层对照：同一输入下 fuzzy 肯定面确实命中（能力在册，环内不消费 —— 分工纪律）
  const organ = evaluateCriteria([{ text: '关门标记', index: 1 }], '开门标记 任务界面');
  assert.deepEqual(organ.evidence, [{ index: 1, status: 'met', polarity: 'must-appear' }]);
});

test('W8-环⑥: 肯定判据跨帧并集不得伪造终局完成', async () => {
  const goal = new GoalStateMachine({
    goal: '把 legacy_report_final.txt 改名为 approved_report_final.txt',
    successCriteria: ['legacy_report_final.txt', 'approved_report_final.txt'],
    maxSteps: 3,
  });
  let frame = 0;
  const deps = loopDeps(goal, 'legacy_report_final.txt') as AutonomyDeps & {
    criteriaRecheck?: () => Promise<string | null>;
  };
  deps.perceive = async () => snapshotOf(++frame === 1
    ? 'legacy_report_final.txt 文件管理器'
    : 'approved_report_final.txt 文件管理器');
  deps.execute = async () => ({
    outcome: 'progress' as const,
    criteriaEvidence: [{ index: frame === 1 ? 0 : 1, status: 'met' as const }],
  });
  deps.criteriaRecheck = async () => frame === 1
    ? 'legacy_report_final.txt 文件管理器'
    : 'approved_report_final.txt 文件管理器';
  const r = await runAutonomousLoop(deps, { maxSteps: 3 });
  assert.equal(r.phase, 'aborted', '旧帧的 legacy_report_final.txt 不能与新帧的 approved_report_final.txt 合成终局成功');
  assert.equal(r.steps, 3);
  assert.equal(goal.progress.criteriaStatus[0]?.status, 'unverified', '终局帧已无旧文件名，历史 met 必须撤回');
  assert.equal(goal.progress.criteriaStatus[1]?.status, 'met');
});

test('W8-环⑦: 同一新鲜终局帧同时证真全部判据才可 achieved', async () => {
  const goal = new GoalStateMachine({
    goal: '确认最终文件与错误状态',
    successCriteria: ['old.txt', 'final.txt', 'mustNotAppear:错误提示'],
    maxSteps: 3,
  });
  let frame = 0;
  let rechecks = 0;
  const deps = loopDeps(goal, 'old.txt') as AutonomyDeps & {
    criteriaRecheck?: () => Promise<string | null>;
  };
  deps.perceive = async () => snapshotOf(++frame === 1 ? 'old.txt' : 'old.txt final.txt');
  deps.execute = async () => ({
    outcome: 'progress' as const,
    criteriaEvidence: [{ index: frame === 1 ? 0 : 1, status: 'met' as const }],
  });
  deps.criteriaRecheck = async () => {
    rechecks++;
    return frame <= 1 ? 'old.txt 文件管理器' : 'old.txt final.txt 文件管理器';
  };
  const r = await runAutonomousLoop(deps, { maxSteps: 3 });
  assert.equal(r.phase, 'achieved');
  assert.equal(r.steps, 2);
  assert.equal(rechecks, 2, '非全 met 开环不提前复核；两个执行步各复核一次，正反判据不重复截屏');
  assert.ok(goal.progress.criteriaStatus.every(c => c.status === 'met'));
});

test('W8-环⑧: 新鲜判据语料不可用时撤回旧肯定 met，不借历史证据完成', async () => {
  const goal = new GoalStateMachine({
    goal: '等待最终画面可核',
    successCriteria: ['任务完成'],
    maxSteps: 2,
  });
  const deps = loopDeps(goal, '任务完成') as AutonomyDeps & {
    criteriaRecheck?: () => Promise<string | null>;
  };
  deps.execute = async () => ({
    outcome: 'progress' as const,
    criteriaEvidence: [{ index: 0, status: 'met' as const }],
  });
  deps.criteriaRecheck = async () => null;
  const r = await runAutonomousLoop(deps, { maxSteps: 2 });
  assert.equal(r.phase, 'aborted');
  assert.equal(goal.progress.criteriaStatus[0]?.status, 'unverified');
});

test('W8-环⑨: 续跑回放的旧 met 在首次派发前重新核对，不直接终局', async () => {
  const goal = new GoalStateMachine({
    goal: '续跑核对最终文件',
    successCriteria: ['legacy_report_final.txt', 'approved_report_final.txt'],
    maxSteps: 2,
  });
  goal.begin();
  goal.recordAll('met');
  let rechecks = 0;
  const deps = loopDeps(goal, 'legacy_report_final.txt') as AutonomyDeps & {
    criteriaRecheck?: () => Promise<string | null>;
  };
  deps.criteriaRecheck = async () => {
    rechecks++;
    return 'approved_report_final.txt 文件管理器';
  };
  const r = await runAutonomousLoop(deps, { maxSteps: 2 });
  assert.equal(r.phase, 'aborted', '回放账不能替代当前终局帧');
  assert.equal(rechecks, 3, '开环先复核，随后每个执行步继续复核');
  assert.equal(goal.progress.criteriaStatus[0]?.status, 'unverified');
  assert.equal(goal.progress.criteriaStatus[1]?.status, 'met');
});

test('W8-环⑪: 开环复核期间判据被修订，旧 OCR 不得按原下标证真新判据', async () => {
  const goal = new GoalStateMachine({
    goal: '续跑核对修订后的终局',
    successCriteria: ['alpha-terminal'],
    maxSteps: 1,
  });
  goal.begin();
  goal.recordAll('met');
  let releaseReview!: (text: string) => void;
  let reviewStarted!: () => void;
  const started = new Promise<void>(resolve => { reviewStarted = resolve; });
  const review = new Promise<string>(resolve => { releaseReview = resolve; });
  let rechecks = 0;
  const deps = loopDeps(goal, 'alpha-terminal');
  deps.criteriaRecheck = async () => {
    rechecks++;
    if (rechecks === 1) {
      reviewStarted();
      return review;
    }
    return 'alpha-terminal 文件管理器';
  };
  const pending = runAutonomousLoop(deps, { maxSteps: 1 });
  await started;
  assert.equal(goal.amendCriterion(0, 'omega-completion'), true);
  releaseReview('alpha-terminal 文件管理器');
  const r = await pending;
  assert.equal(r.phase, 'aborted', '修订后的主张必须重新取证，旧 OCR 不得完成新终局');
  assert.equal(r.steps, 1, '开环旧证据作废后进入正常执行步');
  assert.equal(rechecks, 2);
  assert.equal(goal.progress.criteriaStatus[0]?.status, 'unverified');
});

test('W8-环⑩: 开环同帧已全 met 时零动作诚实完成', async () => {
  const goal = new GoalStateMachine({
    goal: '续跑核对已完成任务',
    successCriteria: ['任务完成', 'mustNotAppear:错误提示'],
    maxSteps: 2,
  });
  goal.begin();
  goal.recordAll('met');
  const deps = loopDeps(goal, '任务完成') as AutonomyDeps & {
    criteriaRecheck?: () => Promise<string | null>;
  };
  deps.criteriaRecheck = async () => '任务完成 文件管理器';
  const r = await runAutonomousLoop(deps, { maxSteps: 2 });
  assert.equal(r.phase, 'achieved');
  assert.equal(r.steps, 0, '终局条件已由开环新鲜帧证真，不制造多余动作');
});

test('D-G209: HOTKEY 判据由本次派发回执证明，OCR 缺席不得撤回', async () => {
  const goal = new GoalStateMachine({
    goal: '复制文件',
    successCriteria: ['HOTKEY Ctrl+C', 'VISUAL DONE'],
    maxSteps: 2,
  });
  const deps = loopDeps(goal, 'VISUAL DONE') as AutonomyDeps & {
    criteriaRecheck?: () => Promise<string | null>;
  };
  const action: PolicyAction = {
    kind: 'hotkey', payload: { keys: ['ctrl', 'c'] },
    rationale: '测试桩：真实复制快捷键', expectedEffect: '判据由执行回执结算',
    utility: 0.9, riskTier: 'benign',
  };
  deps.policy = { decide: async () => ({ action, uncertain: false, degraded: false }) };
  deps.execute = async () => ({
    outcome: 'progress' as const,
    criteriaEvidence: [{ index: 0, status: 'met' as const }],
  });
  deps.criteriaRecheck = async () => 'VISUAL DONE';
  const r = await runAutonomousLoop(deps, { maxSteps: 2 });
  assert.equal(r.phase, 'achieved');
  assert.equal(r.steps, 1);
  assert.deepEqual(goal.progress.criteriaStatus.map(c => c.status), ['met', 'met']);
});

test('D-G213: 重复 HOTKEY 判据每次派发只结算当前有序项', async () => {
  const criteria = ['HOTKEY Enter', 'HOTKEY Enter'];
  const goal = new GoalStateMachine({
    goal: '连续两次确认',
    successCriteria: criteria,
    maxSteps: 2,
  });
  const deps = loopDeps(goal, '') as AutonomyDeps & {
    criteriaRecheck?: () => Promise<string | null>;
  };
  let step = 0;
  deps.policy = {
    decide: async () => ({
      action: {
        kind: 'hotkey',
        payload: { keys: ['enter'], criterion: criteria[step] },
        rationale: `测试桩：第 ${step + 1} 次确认`, expectedEffect: '当前有序判据由回执结算',
        utility: 0.9, riskTier: 'benign',
      },
      uncertain: false, degraded: false,
    }),
  };
  deps.execute = async () => {
    step++;
    return {
      outcome: 'progress' as const,
      criteriaEvidence: [
        { index: 0, status: 'met' as const },
        { index: 1, status: 'met' as const },
      ],
    };
  };
  deps.criteriaRecheck = async () => null;
  const r = await runAutonomousLoop(deps, { maxSteps: 2 });
  assert.equal(r.phase, 'achieved');
  assert.equal(r.steps, 2, '一次 Enter 不得代替两次有序确认');
  assert.deepEqual(goal.progress.criteriaStatus.map(c => c.status), ['met', 'met']);
});

test('D-G209: OCR 文本不得冒充 HOTKEY 派发证据', async () => {
  const goal = new GoalStateMachine({
    goal: '复制文件',
    successCriteria: ['HOTKEY Ctrl+C'],
    maxSteps: 1,
  });
  const deps = loopDeps(goal, 'HOTKEY Ctrl+C') as AutonomyDeps & {
    criteriaRecheck?: () => Promise<string | null>;
  };
  deps.criteriaRecheck = async () => 'HOTKEY Ctrl+C';
  const r = await runAutonomousLoop(deps, { maxSteps: 1 });
  assert.equal(r.phase, 'aborted');
  assert.equal(goal.progress.criteriaStatus[0]!.status, 'unverified');
});

test('D-G209: 续跑预置 HOTKEY met 无本次派发证据必须撤回', async () => {
  const goal = new GoalStateMachine({
    goal: '复制文件',
    successCriteria: ['HOTKEY Ctrl+C'],
    maxSteps: 1,
  });
  goal.begin();
  goal.recordAll('met');
  const deps = loopDeps(goal, 'HOTKEY Ctrl+C') as AutonomyDeps & {
    criteriaRecheck?: () => Promise<string | null>;
  };
  deps.criteriaRecheck = async () => 'HOTKEY Ctrl+C';
  const r = await runAutonomousLoop(deps, { maxSteps: 1 });
  assert.equal(r.phase, 'aborted');
  assert.equal(goal.progress.criteriaStatus[0]!.status, 'unverified');
});

test('D-G209: 真实 CLICK 后的新鲜证据锁定为历史动作事实，后续帧缺席不得撤回', async () => {
  const goal = new GoalStateMachine({
    goal: '复制文件',
    successCriteria: ['CLICK "A-proof"', 'VISUAL DONE'],
    maxSteps: 2,
  });
  const deps = loopDeps(goal, 'VISUAL DONE') as AutonomyDeps & {
    criteriaRecheck?: () => Promise<string | null>;
  };
  const click: PolicyAction = {
    kind: 'click',
    target: {
      bbox: { x0: 10, y0: 20, x1: 60, y1: 50 }, center: { x: 35, y: 35 }, label: 'A-proof',
    },
    payload: { criterion: 'CLICK "A-proof"', matchScore: 1 },
    rationale: '测试桩：真实点击源文件', expectedEffect: 'UIA 选择状态变化',
    utility: 0.9, riskTier: 'benign',
  };
  let frame = 0;
  deps.policy = { decide: async () => ({ action: ++frame === 1 ? click : OBSERVE_ACTION, uncertain: false, degraded: false }) };
  deps.execute = async () => ({ outcome: 'no_effect' as const, physicalDispatches: 1 });
  deps.criteriaRecheck = async () => frame === 1 ? 'CLICK "A-proof"' : 'VISUAL DONE';
  const r = await runAutonomousLoop(deps, { maxSteps: 2 });
  assert.equal(r.phase, 'achieved');
  assert.equal(r.steps, 2);
  assert.deepEqual(goal.progress.criteriaStatus.map(c => c.status), ['met', 'met']);
});

test('D-G209: 语义修订保留未变 CLICK 判据的本轮派发证据', async () => {
  const goal = new GoalStateMachine({
    goal: '修订金额后保存',
    successCriteria: ['CLICK "NEXT NAME"', 'ENTER "100" AMOUNT', 'CLICK "SAVE REPORT"'],
    maxSteps: 3,
  });
  const deps = loopDeps(goal, '') as AutonomyDeps & {
    criteriaRecheck?: () => Promise<string | null>;
  };
  const click: PolicyAction = {
    kind: 'click',
    target: {
      bbox: { x0: 10, y0: 20, x1: 60, y1: 50 }, center: { x: 35, y: 35 }, label: 'NEXT NAME',
    },
    payload: { criterion: 'CLICK "NEXT NAME"', matchScore: 1 },
    rationale: '测试桩：真实点击下一阶段', expectedEffect: '阶段推进',
    utility: 0.9, riskTier: 'benign',
  };
  let executions = 0;
  let rechecks = 0;
  const seen: string[][] = [];
  deps.policy = { decide: async ctx => {
    seen.push(ctx.goal.criteriaStatus.map(item => item.status));
    return { action: executions === 0 ? click : OBSERVE_ACTION, uncertain: false, degraded: false };
  } };
  deps.execute = async () => {
    executions++;
    return executions === 1
      ? { outcome: 'progress' as const, physicalDispatches: 1, criteriaEvidence: [{ index: 0, status: 'met' as const }] }
      : { outcome: 'progress' as const };
  };
  deps.criteriaRecheck = async () => ++rechecks === 1 ? 'CLICK "NEXT NAME"' : 'ENTER "200" AMOUNT';
  deps.semanticUpdates = {
    drain: () => executions >= 2 ? [{
      id: 'amount-200', source: 'host-user', receivedAt: 1, goal: '修订金额后保存',
      text: '金额改为200',
      amendments: [{ index: 1, from: 'ENTER "100" AMOUNT', to: 'ENTER "200" AMOUNT' }],
      invalidate: [2],
    }] : [],
    acknowledge: async () => {},
  };
  const result = await runAutonomousLoop(deps, { maxSteps: 3 });
  assert.equal(result.phase, 'aborted');
  assert.deepEqual(goal.progress.criteriaStatus.map(item => item.status), ['met', 'met', 'unverified']);
  assert.equal(seen.at(-1)?.[0], 'met', '未变 CLICK 判据不得因无关语义修订被撤回');
});

test('D-G209: OCR 文本不得冒充 CLICK 派发证据', async () => {
  const goal = new GoalStateMachine({
    goal: '复制文件',
    successCriteria: ['CLICK "A-proof"'],
    maxSteps: 1,
  });
  const deps = loopDeps(goal, 'CLICK "A-proof"') as AutonomyDeps & {
    criteriaRecheck?: () => Promise<string | null>;
  };
  deps.criteriaRecheck = async () => 'CLICK "A-proof"';
  const r = await runAutonomousLoop(deps, { maxSteps: 1 });
  assert.equal(r.phase, 'aborted');
  assert.equal(goal.progress.criteriaStatus[0]!.status, 'unverified');
});

test('D-G209: CLICK 零物理派发不得被当帧文本锁定', async () => {
  const goal = new GoalStateMachine({
    goal: '复制文件',
    successCriteria: ['CLICK "A-proof"'],
    maxSteps: 1,
  });
  const deps = loopDeps(goal, 'CLICK "A-proof"') as AutonomyDeps & {
    criteriaRecheck?: () => Promise<string | null>;
  };
  const click: PolicyAction = {
    kind: 'click',
    target: {
      bbox: { x0: 10, y0: 20, x1: 60, y1: 50 }, center: { x: 35, y: 35 }, label: 'A-proof',
    },
    payload: { criterion: 'CLICK "A-proof"', matchScore: 1 },
    rationale: '测试桩：焦点短路', expectedEffect: '无物理点击',
    utility: 0.9, riskTier: 'benign',
  };
  deps.policy = { decide: async () => ({ action: click, uncertain: false, degraded: false }) };
  deps.execute = async () => ({ outcome: 'no_effect' as const, physicalDispatches: 0 });
  deps.criteriaRecheck = async () => 'CLICK "A-proof"';
  const r = await runAutonomousLoop(deps, { maxSteps: 1 });
  assert.equal(r.phase, 'aborted');
  assert.equal(goal.progress.criteriaStatus[0]!.status, 'unverified');
});

test('D-G209: 续跑预置 CLICK met 无本次派发证据必须撤回', async () => {
  const goal = new GoalStateMachine({
    goal: '复制文件',
    successCriteria: ['CLICK "A-proof"'],
    maxSteps: 1,
  });
  goal.begin();
  goal.recordAll('met');
  const deps = loopDeps(goal, 'CLICK "A-proof"') as AutonomyDeps & {
    criteriaRecheck?: () => Promise<string | null>;
  };
  deps.criteriaRecheck = async () => 'CLICK "A-proof"';
  const r = await runAutonomousLoop(deps, { maxSteps: 1 });
  assert.equal(r.phase, 'aborted');
  assert.equal(goal.progress.criteriaStatus[0]!.status, 'unverified');
});

test('D-G212: TYPE 判据由真实派发与 UIA 值回执证明，OCR 缺席不得撤回', async () => {
  const goal = new GoalStateMachine({
    goal: '重命名文件',
    successCriteria: ['TYPE "B-proof"', 'VISUAL DONE'],
    maxSteps: 2,
  });
  const deps = loopDeps(goal, 'VISUAL DONE') as AutonomyDeps & {
    criteriaRecheck?: () => Promise<string | null>;
  };
  const action: PolicyAction = {
    kind: 'type', payload: { text: 'B-proof', clearFirst: true, criterion: 'TYPE "B-proof"' },
    rationale: '测试桩：真实键入', expectedEffect: 'UIA 焦点值命中',
    utility: 0.9, riskTier: 'benign',
  };
  let frame = 0;
  deps.policy = { decide: async () => ({ action: ++frame === 1 ? action : OBSERVE_ACTION, uncertain: false, degraded: false }) };
  deps.execute = async () => ({
    outcome: 'progress' as const,
    physicalDispatches: 1,
    criteriaEvidence: [{ index: 0, status: 'met' as const }],
  });
  deps.criteriaRecheck = async () => frame === 1 ? null : 'VISUAL DONE';
  const r = await runAutonomousLoop(deps, { maxSteps: 2 });
  assert.equal(r.phase, 'achieved');
  assert.equal(r.steps, 2);
  assert.deepEqual(goal.progress.criteriaStatus.map(c => c.status), ['met', 'met']);
});

test('D-G212: OCR 文本不得冒充 TYPE 派发证据', async () => {
  const goal = new GoalStateMachine({
    goal: '重命名文件',
    successCriteria: ['TYPE "B-proof"'],
    maxSteps: 1,
  });
  const deps = loopDeps(goal, 'TYPE "B-proof"') as AutonomyDeps & {
    criteriaRecheck?: () => Promise<string | null>;
  };
  deps.criteriaRecheck = async () => 'TYPE "B-proof"';
  const r = await runAutonomousLoop(deps, { maxSteps: 1 });
  assert.equal(r.phase, 'aborted');
  assert.equal(goal.progress.criteriaStatus[0]!.status, 'unverified');
});

test('D-G212: TYPE 零物理派发或错文本回执不得锁定', async () => {
  for (const exec of [
    { outcome: 'no_effect' as const, physicalDispatches: 0, criteriaEvidence: [{ index: 0, status: 'met' as const }] },
    { outcome: 'progress' as const, physicalDispatches: 1, criteriaEvidence: [{ index: 0, status: 'met' as const }] },
  ]) {
    const goal = new GoalStateMachine({
      goal: '重命名文件',
      successCriteria: ['TYPE "B-proof"'],
      maxSteps: 1,
    });
    const deps = loopDeps(goal, 'TYPE "B-proof"') as AutonomyDeps & {
      criteriaRecheck?: () => Promise<string | null>;
    };
    const action: PolicyAction = {
      kind: 'type', payload: { text: exec.physicalDispatches === 0 ? 'B-proof' : 'C-proof', clearFirst: true, criterion: 'TYPE "B-proof"' },
      rationale: '测试桩', expectedEffect: '测试',
      utility: 0.9, riskTier: 'benign',
    };
    deps.policy = { decide: async () => ({ action, uncertain: false, degraded: false }) };
    deps.execute = async () => exec;
    deps.criteriaRecheck = async () => 'TYPE "B-proof"';
    const r = await runAutonomousLoop(deps, { maxSteps: 1 });
    assert.equal(r.phase, 'aborted');
    assert.equal(goal.progress.criteriaStatus[0]!.status, 'unverified');
  }
});

test('D-G212: 续跑预置 TYPE met 无本次派发证据必须撤回', async () => {
  const goal = new GoalStateMachine({
    goal: '重命名文件',
    successCriteria: ['TYPE "B-proof"'],
    maxSteps: 1,
  });
  goal.begin();
  goal.recordAll('met');
  const deps = loopDeps(goal, 'TYPE "B-proof"') as AutonomyDeps & {
    criteriaRecheck?: () => Promise<string | null>;
  };
  deps.criteriaRecheck = async () => 'TYPE "B-proof"';
  const r = await runAutonomousLoop(deps, { maxSteps: 1 });
  assert.equal(r.phase, 'aborted');
  assert.equal(goal.progress.criteriaStatus[0]!.status, 'unverified');
});

test('W8-环⑤: 既有语义零回归 —— 无否定判据且未命中 ⇒ 照旧跑到保险丝（aborted）', async () => {
  const goal = new GoalStateMachine({
    goal: '打开记事本',
    successCriteria: ['会议纪要已输入'],
    maxSteps: 2,
  });
  const r = await runAutonomousLoop(
    loopDeps(goal, 'quarterly fruit basket invoice redux newsletter'),
    { maxSteps: 2 },
  );
  assert.equal(r.phase, 'aborted', '判据从未命中 ⇒ 旧语义不变（步数保险丝）');
  assert.equal(goal.progress.criteriaStatus[0]!.status, 'unverified');
});
