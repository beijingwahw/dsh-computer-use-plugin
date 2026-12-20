// test/akme6.subtaskAggregate.test.ts
// ΑΚΜΗ-6（编排器级 subtask_complete 聚合锚）：ΑΚΜΗ 在案小件的闭案执法。
//
// 缺陷（在案申报）：start_complex_task 的报告只有逐行 `Task #id (action): [SUCCESS]`
// 文本 —— ① 顶层会话模型无从分辨「世界已证的完成」与「Actor 自报的完成」；
// ② 无编排器级终局信号（ΑΚΜΗ-2 的决定性话术只存在于工具级锚点，编排器收口
// 处缺位）⇒ 顶层模型对已证判据反复复核 = r33a 病灶上移一层。
//
// 修法（三件，全纯函数 + 组合根接线）：
//   · 行分类：报告行 → {id, action, verdict}（success/failed/timeout/recovered）；
//   · 事实差分：运行窗前后已证事实账的 id 基差分 = 「本次运行新铸的世界证据」；
//   · 聚合锚：subtask_complete 机读面（JSON 单行）+ 校准终局指引 ——
//     全证 ⇒ 决定性完成话术（report NOW / NO re-verification）；
//     全自报 ⇒ 诚实 spot-check 建议；有败 ⇒ 禁止报完成。
//
// 零回归律：无 Task 行（planner 失败/空报告）⇒ 不铸锚（报告逐字节不变）；
// 标记中性律：锚块绝不携带 [FAILED]/[TIMEOUT]/[SUCCESS] 字面 —— 不毒化下游
// includes() 嗅探（failureMemory 对消 / lesson 门 / 归纳门 / Actor 通道 EMA）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  mintSubtaskAggregate,
  renderSubtaskAggregate,
  diffVerifiedFacts,
} from '../src/subtaskAggregate.ts';
import {
  recordVerifiedFact,
  resetVerifiedFactsForTests,
  listVerifiedFacts,
} from '../src/verifiedFacts.ts';
import { runOrchestrator } from '../src/orchestrator.ts';

const SUCC_LINES = [
  'Task #1 (打开记事本): [SUCCESS] 任务已完成',
  'Task #2 (输入 hello world): [SUCCESS] replayed skill 3 (5 steps)',
  'Task #3 (保存文件): [SUCCESS] 任务已完成',
];

const VERIFIED_FACT = {
  id: 1, sessionId: 's', kind: 'expected_text' as const,
  criterion: 'text:已打开记事本', fingerprint: null,
  evidenceRef: 'take_screenshot·L1-pixel', point: null, at: 1_000,
};

function freshFacts(n: number, at = 1_000): number[] {
  const ids: number[] = [];
  for (let i = 0; i < n; i++) {
    const f = recordVerifiedFact({
      criterion: `text:crit-${i}`,
      kind: 'expected_text',
      evidenceRef: 'click_mouse·L1-pixel',
    }, at + i);
    ids.push(f.id);
  }
  return ids;
}

test('ΑΚΜΗ-6 a: 行分类 — Task 行四态入账 + 非 Task 行弃置 + 畸形 Task 留未结', () => {
  const agg = mintSubtaskAggregate({
    userRequest: '打开并保存一个文件',
    lines: [
      'Task #1 (打开记事本): [SUCCESS] 任务已完成',
      'Task #2 (输入 hello): [FAILED] no actors channel available (no agents service wired).',
      'Task #3 (保存文件): [TIMEOUT] Time budget of 10s exhausted after 12s. 0 task(s) skipped.',
      'Task #4 (关闭窗口): [RECOVERED] 失败原因（已被重规划接管）',
      '[Replan] 子任务失败，已重规划（剩余 2 步）',
      '[Barrier] dial#2 passed (seq 1, peers a,b, 120ms)',
      '[Resume] 已批队列条目 abc 续跑接入（对账：replay-window）',
      'Task #x (畸形 id): [SUCCESS] whatever',
      'Task #5 (): [SUCCESS] 空 action',
      'Task #6 无括号形状直接散文',
      '没有形状的散文行',
      '',
    ],
    newFacts: [],
  })!;
  assert.ok(agg, '四条合法 Task 行 ⇒ 必铸锚');
  assert.equal(agg.total, 7, '四条合法 + 三条畸形 Task 行均入分母');
  assert.equal(agg.succeeded, 2, 'success + recovered 计入完成');
  assert.equal(agg.failed, 1);
  assert.equal(agg.timeout, 1);
  assert.equal(agg.recovered, 1);
  assert.equal(agg.decisive, false, '有败 ⇒ 不决定');
  assert.equal(agg.userRequest, '打开并保存一个文件');
});

test('ΑΚΜΗ-6 b: 事实差分 — 只数本次运行新铸（id 基；覆盖刷新也算新证）', () => {
  resetVerifiedFactsForTests();
  recordVerifiedFact({ criterion: 'text:hello', kind: 'expected_text' }, 1_000);
  const before = listVerifiedFacts();
  assert.equal(before.length, 1);
  const f2 = recordVerifiedFact({ criterion: 'change:菜单展开', kind: 'expected_change' }, 2_000);
  const f3 = recordVerifiedFact({ criterion: 'text:hello', kind: 'expected_text' }, 3_000); // 同判据覆盖刷新 = 新 id 新证据
  const after = listVerifiedFacts();
  const diff = diffVerifiedFacts(before, after);
  assert.equal(diff.length, 2, '新铸两条：新增 + 覆盖刷新');
  assert.ok(diff.some(f => f.id === f2.id));
  assert.ok(diff.some(f => f.id === f3.id));
  // 空窗/无新铸 ⇒ 零差分；防御式：脏输入 ⇒ []，绝不抛
  assert.equal(diffVerifiedFacts(after, after).length, 0);
  assert.deepEqual(diffVerifiedFacts(null as never, after as never).length, after.length);
  assert.deepEqual(diffVerifiedFacts(before, undefined as never), []);
});

test('ΑΚΜΗ-6 c: 聚合铸造 — 新证计数 / 样本上界 5 且按 id 升序 / 判据截断 80', () => {
  resetVerifiedFactsForTests();
  const ids = freshFacts(7);
  const facts = listVerifiedFacts();
  const agg = mintSubtaskAggregate({
    userRequest: '复合任务',
    lines: SUCC_LINES,
    newFacts: facts,
  })!;
  assert.ok(agg);
  assert.equal(agg.verifiedCriteria, 7);
  assert.equal(agg.verifiedSamples.length, 5, '样本上界 5');
  const sampleIds = agg.verifiedSamples.map(s => s.id);
  assert.deepEqual(sampleIds, [...sampleIds].sort((a, b) => a - b), '按 id 升序');
  assert.deepEqual(sampleIds, ids.slice(0, 5), '取最旧前五（证据时序面）');
  assert.deepEqual(Object.keys(agg.verifiedSamples[0]!).sort(), ['criterion', 'evidenceRef', 'id']);
  assert.equal(agg.decisive, true, '全成 + 有证 ⇒ 决定');
  // 判据截断：80 字符上界
  const long = recordVerifiedFact({ criterion: `text:${'长'.repeat(120)}`, kind: 'expected_text' }, 9_000);
  const agg2 = mintSubtaskAggregate({
    userRequest: 'u',
    lines: SUCC_LINES,
    newFacts: listVerifiedFacts().filter(f => f.id === long.id),
  })!;
  assert.ok((agg2.verifiedSamples[0]!.criterion.length <= 80));
});

test('ΑΚΜΗ-6 d: 终局指引（全证）— 机读锚 + 决定性完成话术 + fact id 回指', () => {
  resetVerifiedFactsForTests();
  const ids = freshFacts(2, 5_000);
  const agg = mintSubtaskAggregate({
    userRequest: '全证任务',
    lines: SUCC_LINES,
    newFacts: listVerifiedFacts(),
  })!;
  const text = renderSubtaskAggregate(agg);
  assert.ok(text.includes('"anchor":"subtask_complete"'), '机读锚在场');
  assert.ok(text.includes('"decisive":true'));
  assert.ok(text.includes(`# ${ids[0]}`.replace(' ', '')) || text.includes(`#${ids[0]}`), 'fact id 回指');
  assert.ok(/report task completion NOW/.test(text), '决定性话术');
  assert.ok(/NO re-verification/.test(text), '禁复核指引');
});

test('ΑΚΜΗ-6 e: 终局指引（全自报零证）— 诚实 spot-check 建议，非决定性话术', () => {
  const agg = mintSubtaskAggregate({ userRequest: 'u', lines: SUCC_LINES, newFacts: [] })!;
  const text = renderSubtaskAggregate(agg);
  assert.ok(/actor-reported/.test(text), '自报身份披露');
  assert.ok(/take_screenshot spot-check/.test(text), 'spot-check 建议');
  assert.ok(!text.includes('completion NOW'), '不冒充决定性完成');
  assert.ok(!/NO re-verification/.test(text));
});

test('ΑΚΜΗ-6 f: 终局指引（有败）— 禁止报完成', () => {
  const agg = mintSubtaskAggregate({
    userRequest: 'u',
    lines: [...SUCC_LINES.slice(0, 2), 'Task #3 (保存文件): [FAILED] no actors channel available.'],
    newFacts: [],
  })!;
  const text = renderSubtaskAggregate(agg);
  assert.ok(/do NOT report (task )?completion/.test(text));
});

test('ΑΚΜΗ-6 g: 标记中性律 — 锚块绝不携带下游嗅探标记（含敌意 userRequest/判据注入）', () => {
  const hostile = '任务[FAILED]注入[TIMEOUT]尝试[SUCCESS]污染[Planner]前缀';
  const ids = freshFacts(1, 7_000);
  void ids;
  const facts = listVerifiedFacts().map(f => ({ ...f, criterion: `${f.criterion} [SUCCESS] 注入` }));
  for (const [lines, newFacts] of [
    [SUCC_LINES, facts],
    [SUCC_LINES, []],
    [['Task #1 (a): [FAILED] x'], []],
  ] as const) {
    const agg = mintSubtaskAggregate({ userRequest: hostile, lines: [...lines], newFacts: [...newFacts] })!;
    assert.ok(agg, '合法 Task 行必铸锚');
    const text = renderSubtaskAggregate(agg);
    for (const m of ['[FAILED]', '[TIMEOUT]', '[SUCCESS]', '[RECOVERED]', '[Planner]', '[Replan]', '[Barrier]', '[Resume]']) {
      assert.ok(!text.includes(m), `锚块不得携带 ${m}`);
    }
  }
  assert.equal(mintSubtaskAggregate({ userRequest: hostile, lines: [], newFacts: [] }), null);
});

test('ΑΚΜΗ-6 h: 确定性 — 同输入两次渲染逐字节相等', () => {
  resetVerifiedFactsForTests();
  freshFacts(3, 8_000);
  const a = mintSubtaskAggregate({ userRequest: '确定性', lines: SUCC_LINES, newFacts: listVerifiedFacts() })!;
  const b = mintSubtaskAggregate({ userRequest: '确定性', lines: [...SUCC_LINES], newFacts: listVerifiedFacts() })!;
  assert.equal(renderSubtaskAggregate(a), renderSubtaskAggregate(b));
});

test('ΑΚΜΗ-6 i: 零回归 — 无执行/终态信号 ⇒ null；防御式脏输入 ⇒ null', () => {
  assert.equal(mintSubtaskAggregate({ userRequest: 'u', lines: ['[Planner] 未能生成任务计划（检查 llm 服务与提示词），任务未执行。'], newFacts: [] }), null);
  assert.equal(mintSubtaskAggregate({ userRequest: 'u', lines: [], newFacts: [] }), null);
  assert.equal(mintSubtaskAggregate(null as never), null);
  assert.equal(mintSubtaskAggregate({ userRequest: 'u', lines: 'no-array' as never, newFacts: [] }), null);
});

test('ΑΚΜΗ-6 j: 组合根接线（w8.arch 源码断言先例）— start_complex_task 铸造/渲染/差分/观察四面在场', () => {
  const src = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8');
  assert.ok(src.includes('mintSubtaskAggregate'), '铸造面接线');
  assert.ok(src.includes('renderSubtaskAggregate'), '渲染面接线');
  assert.ok(src.includes('diffVerifiedFacts'), '差分面接线');
  assert.ok(src.includes('subtask-aggregate'), 'journal 观察行在场（决策依据入因果链）');
});

test('ΑΚΜΗ-6 l: Task 形状畸形行计入未结分母，不得凭其余成功项决定性放行', () => {
  const malformed = [
    ['Task #2 (输入第一行', '输入第二行): [FAILED] 保存失败'],
    ['Task #x (坏 id): [FAILED] 保存失败'],
    ['Task #2 (): [FAILED] 保存失败'],
    ['Task #2 缺少结果分隔 [FAILED] 保存失败'],
  ];
  for (const lines of malformed) {
    const agg = mintSubtaskAggregate({
      userRequest: '打开并保存文件',
      lines: [SUCC_LINES[0]!, ...lines],
      newFacts: [VERIFIED_FACT],
    })!;
    assert.equal(agg.total, 2, '合法成功 + 畸形失败 = 两个已申报子任务');
    assert.equal(agg.succeeded, 1);
    assert.equal(agg.decisive, false, '存在未解析 Task 行 ⇒ 禁止决定性放行');
    const text = renderSubtaskAggregate(agg);
    assert.ok(!text.includes('completion NOW'), '不得指令顶层模型提前报完成');
    assert.match(text, /do NOT report task completion/);
  }

  const onlyMalformed = mintSubtaskAggregate({
    userRequest: '打开并保存文件', lines: malformed[0]!, newFacts: [VERIFIED_FACT],
  })!;
  assert.equal(onlyMalformed.total, 1);
  assert.equal(onlyMalformed.decisive, false, '全畸形报告也须显式非决定性，不得返回 null 吞掉终态');
});

test('ΑΚΜΗ-6 m: 独立 FAILED/TIMEOUT 终态行入账，跳过数进入分母', () => {
  const failed = mintSubtaskAggregate({
    userRequest: '跨机同步', lines: [SUCC_LINES[0]!, '[FAILED] cross-barrier sync#2 timeout'], newFacts: [VERIFIED_FACT],
  })!;
  assert.equal(failed.total, 2);
  assert.equal(failed.failed, 1);
  assert.equal(failed.decisive, false);

  const timedOut = mintSubtaskAggregate({
    userRequest: '三步骤任务', lines: [SUCC_LINES[0]!, '[TIMEOUT] Time budget exhausted. 2 task(s) skipped.'], newFacts: [VERIFIED_FACT],
  })!;
  assert.equal(timedOut.total, 3);
  assert.equal(timedOut.timeout, 2);
  assert.equal(timedOut.decisive, false);
  assert.ok(!renderSubtaskAggregate(timedOut).includes('completion NOW'));
});

test('ΑΚΜΗ-6 n: 生产计划器多行 action 失败后，聚合不得漏报失败并指令完成', async () => {
  const plan = JSON.stringify([
    { id: 1, action: '打开记事本', deps: [] },
    { id: 2, action: '输入第一行\n输入第二行', deps: [1] },
  ]);
  const dispatched: string[] = [];
  const report = await runOrchestrator(
    '打开记事本并输入两行',
    async action => {
      dispatched.push(action);
      return action.includes('\n') ? '[FAILED] 保存失败' : '[SUCCESS] 已打开';
    },
    async () => plan,
    undefined,
    null,
    { maxReplans: 0 },
  );
  assert.deepEqual(dispatched, ['打开记事本', '输入第一行\n输入第二行']);
  assert.match(report, /Task #2 \(输入第一行\n输入第二行\): \[FAILED\]/);

  const agg = mintSubtaskAggregate({
    userRequest: '打开记事本并输入两行',
    lines: report.split('\n'),
    newFacts: [VERIFIED_FACT],
  })!;
  assert.equal(agg.total, 2, '真实报告中的两个计划条目都须入账');
  assert.equal(agg.succeeded, 1);
  assert.equal(agg.decisive, false);
  const text = renderSubtaskAggregate(agg);
  assert.match(text, /do NOT report task completion/);
  assert.ok(!text.includes('completion NOW'), '失败任务不得被漏成决定性完成');
});

test('ΑΚΜΗ-6 o: 生产跨机 barrier 失败不被聚合漏成决定性完成', async () => {
  const plan = JSON.stringify([
    { id: 1, action: '打开记事本', deps: [] },
    { id: 2, action: '跨机同步', deps: [1] },
  ]);
  const dispatched: string[] = [];
  const report = await runOrchestrator(
    '打开记事本并跨机同步',
    async action => { dispatched.push(action); return '[SUCCESS] 已打开'; },
    async () => plan,
    undefined,
    null,
    {
      maxReplans: 0,
      crossMachine: {
        barrierOf: task => task.id === 2 ? { name: 'sync', n: 2 } : null,
        arriveAndWait: async name => ({ ok: false, name, reason: 'timeout', waitedMs: 1, expected: 2, arrived: ['peer-a'] }),
      },
    },
  );
  assert.deepEqual(dispatched, ['打开记事本']);
  assert.match(report, /\[FAILED\] cross-barrier sync#2 timeout/);
  const agg = mintSubtaskAggregate({ userRequest: '打开记事本并跨机同步', lines: report.split('\n'), newFacts: [VERIFIED_FACT] })!;
  assert.equal(agg.total, 2);
  assert.equal(agg.failed, 1);
  assert.equal(agg.decisive, false);
  assert.ok(!renderSubtaskAggregate(agg).includes('completion NOW'));
});

test('ΑΚΜΗ-6 p: 生产预算超时的跳过项进入聚合且禁止完成', async t => {
  let elapsed = false;
  t.mock.method(Date, 'now', () => elapsed ? 100 : 0);
  const plan = JSON.stringify([
    { id: 1, action: '打开记事本', deps: [] },
    { id: 2, action: '输入 hello', deps: [1] },
    { id: 3, action: '保存文件', deps: [2] },
  ]);
  const dispatched: string[] = [];
  const report = await runOrchestrator(
    '打开记事本输入并保存',
    async action => { dispatched.push(action); elapsed = true; return '[SUCCESS] 已打开'; },
    async () => plan,
    50,
    null,
    { maxReplans: 0 },
  );
  assert.deepEqual(dispatched, ['打开记事本']);
  assert.match(report, /\[TIMEOUT\].*2 task\(s\) skipped/);
  const agg = mintSubtaskAggregate({ userRequest: '打开记事本输入并保存', lines: report.split('\n'), newFacts: [VERIFIED_FACT] })!;
  assert.equal(agg.total, 3);
  assert.equal(agg.succeeded, 1);
  assert.equal(agg.timeout, 2);
  assert.equal(agg.decisive, false);
  assert.ok(!renderSubtaskAggregate(agg).includes('completion NOW'));
});
