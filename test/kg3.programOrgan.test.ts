// test/kg3.programOrgan.test.ts
// ΠΑΛΙΓΓΕΝΕΣΙΑ-3（程序器官）：示范 → 参数化程序综合的执法册 —— 先红后绿。
//
// 病灶：技能库的归纳停留在「模板/DTW 检索」（相似即重放），从多次示范里
// **综合出参数化程序**（循环变量 + 守卫条件）的能力缺席 —— 重复性工作流
// 每次都靠检索相似度硬套。修法：LGG 反统一（least general generalization）
// —— ≤3 次量化动作轨迹，逐位置反统一出参数槽；守卫条件从世界谓词合成
//（每步前置谓词的交集）；产出参数化程序，第 4 次留出示范精确复现、族外
// 拒绝、守卫破坏拒跑。
//
// 准入门槛：① 3 示范 ⇒ 程序精确复现第 4 次留出示范（确定性种子）；② 族外
// 示范（不同动作序列形状）⇒ 拒绝归纳（honest null）；③ 守卫破坏 ⇒ 拒跑。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mulberry32 } from '../src/dialects/random.ts';
import {
  induceProgram, runProgram, type ProgramTrace, type ProgramAction,
} from '../src/cosmogony/programOrgan.ts';

/** 合成动作（量化方言）：click@qx qy / type / scroll@dir —— 与 prophecyActionKey 同门 */
const act = (kind: string, x?: number, y?: number): ProgramAction =>
  x === undefined ? { kind } : { kind, region: [x, y] as [number, number] };

/** 示范族：打开设置 → 点第 qx 列的选项卡 → 输入 —— 「选项卡列号」是参数 */
const demoFamily = (param: number, seedOffset: number): ProgramTrace => ({
  // 世界谓词：每步的前置（settings_open 等 —— 守卫合成的素材）
  steps: [
    { action: act('click', 0, 3), pre: { settings_icon_visible: true } },
    { action: act('click', param, 1), pre: { settings_open: true, tabs_row_visible: true } },
    { action: act('type'), pre: { input_focused: true } },
  ],
  meta: { seedOffset },
});

test('PG-3 a: 准入审判① —— 3 示范 ⇒ LGG 程序精确复现第 4 次留出示范', () => {
  // 三次示范：参数分别 1/2/3（同一位置的不同取值 ⇒ 反统一出参数槽）
  const demos = [demoFamily(1, 0), demoFamily(2, 1), demoFamily(3, 2)];
  const prog = induceProgram(demos);
  assert.ok(prog, '同形三示范 ⇒ 必可归纳');
  // 程序形状：3 步、中步带参数槽
  assert.equal(prog!.steps.length, 3);
  const slot = prog!.steps[1]!;
  assert.ok('param' in slot && (slot as { param?: unknown }).param === true,
    '第二步坐标反统一为参数槽');

  // 留出第 4 次（参数 2）：绑定参数 ⇒ 逐步动作精确复现
  const held = demoFamily(2, 99);
  const run = runProgram(prog!, { param: 2 });
  assert.ok(run.ok, '程序可跑');
  assert.deepEqual(run.actions, held.steps.map(s => s.action),
    '留出示范逐动作精确复现');
  // 其它参数值也复现同族形状
  const run5 = runProgram(prog!, { param: 0 });
  assert.deepEqual(run5.actions?.[1], act('click', 0, 1), '参数 0 绑定 ⇒ click@0 1');
});

test('PG-3 b: 准入审判② —— 族外拒绝（形状不齐 ⇒ honest null，绝不硬归纳）', () => {
  // 异形示范：步数不同 / 动作类不同 —— LGG 无公共骨架 ⇒ null
  const bad1: ProgramTrace = { steps: [
    { action: act('click', 0, 3), pre: { a: true } },
    { action: act('scroll'), pre: { b: true } },
  ] };
  assert.equal(induceProgram([demoFamily(1, 0), demoFamily(2, 1), bad1]), null,
    '步数不齐 ⇒ 拒绝');
  const bad2: ProgramTrace = { steps: [
    { action: act('click', 0, 3), pre: {} },
    { action: act('drag', 2, 1), pre: {} },
    { action: act('type'), pre: {} },
  ] };
  assert.equal(induceProgram([demoFamily(1, 0), bad2, demoFamily(3, 2)]), null,
    '动作类不齐 ⇒ 拒绝（保守：一票否决，不搞多数表决硬凑）');
  // 少于 2 次示范 ⇒ null（单例无以谈泛化）
  assert.equal(induceProgram([demoFamily(1, 0)]), null);
  assert.equal(induceProgram([]), null);
  // 完全相同的三示范（零变异）⇒ 可归纳但无参数槽（常量程序也是合法 LGG）
  const same = induceProgram([demoFamily(2, 0), demoFamily(2, 1), demoFamily(2, 2)]);
  assert.ok(same && !('param' in (same!.steps[1] ?? {})), '零变异 ⇒ 常量步（无槽）');
});

test('PG-3 c: 准入审判③ —— 守卫合成与守卫破坏拒跑', () => {
  const demos = [demoFamily(1, 0), demoFamily(2, 1), demoFamily(3, 2)];
  const prog = induceProgram(demos)!;
  // 守卫 = 各步前置谓词（跨示范恒真者入册）
  assert.ok(prog!.steps[0]!.guard && (prog!.steps[0]!.guard as Record<string, unknown>).settings_icon_visible === true);
  assert.ok(prog!.steps[1]!.guard && (prog!.steps[1]!.guard as Record<string, unknown>).settings_open === true);

  // 世界破坏守卫（settings 未开）⇒ 拒跑并指认破约步
  const worldBad = { settings_icon_visible: true, settings_open: false, tabs_row_visible: true, input_focused: true };
  const r1 = runProgram(prog!, { param: 2 }, worldBad);
  assert.equal(r1.ok, false, '守卫破坏 ⇒ 拒跑');
  assert.equal(r1.violatedStep, 1, '指认第 2 步（0 基 1）破约');
  // 世界满足全部守卫 ⇒ 全程放行
  const worldOk = { settings_icon_visible: true, settings_open: true, tabs_row_visible: true, input_focused: true };
  const r2 = runProgram(prog!, { param: 2 }, worldOk);
  assert.ok(r2.ok && r2.actions?.length === 3);
});

test('PG-3 d: 边界免疫 + 确定性 + 参数化多槽 + 快照往返', () => {
  // 垃圾入参全吸收
  const junk: unknown[] = [null, 42, 'x', [null, null], [{ steps: 'no' }]];
  for (const j of junk) assert.doesNotThrow(() => induceProgram(j as never));
  assert.equal(induceProgram('junk' as never), null);
  assert.doesNotThrow(() => runProgram(null as never, {}));

  // 双参数槽：两处坐标各自变 ⇒ 两个独立槽（绑定值须在量化域 [0,3] 内）
  const twoSlot = (a: number, b: number): ProgramTrace => ({ steps: [
    { action: act('click', a, 3), pre: { s: true } },
    { action: act('click', b, 1), pre: { s: true } },
  ] });
  const p2 = induceProgram([twoSlot(1, 5 % 4), twoSlot(2, 6 % 4), twoSlot(3, 7 % 4)])!;
  const r2 = runProgram(p2, { param0: 3, param1: 0 });
  assert.deepEqual([r2.actions?.[0], r2.actions?.[1]], [act('click', 3, 3), act('click', 0, 1)],
    '双槽独立绑定');

  // 确定性：同输入逐字节同程序
  const d = [twoSlot(1, 5), twoSlot(2, 6), twoSlot(3, 7)];
  assert.deepEqual(induceProgram(d), induceProgram(d));

  // 序列化往返（技能入学消费面）
  const p3 = induceProgram([demoFamily(1, 0), demoFamily(2, 1), demoFamily(3, 2)])!;
  const round = induceProgram.deserialize(induceProgram.serialize(p3));
  assert.ok(round);
  assert.deepEqual(runProgram(round!, { param: 2 }).actions,
    runProgram(p3, { param: 2 }).actions, '序列化往返 ⇒ 程序行为逐字节等价');
  assert.equal(induceProgram.deserialize('junk'), null);

  // 随机烟测：任意参数绑定的输出恒为合法动作形状（区域夹 [0,3]）
  const rng = mulberry32(555);
  for (let i = 0; i < 100; i++) {
    const r = runProgram(p3, { param: Math.floor(rng() * 10) - 3 });
    assert.ok(r.ok && r.actions?.length === 3);
    for (const a of r.actions!) {
      if (a.region) {
        assert.ok(a.region[0] >= 0 && a.region[0] <= 3 && a.region[1] >= 0 && a.region[1] <= 3,
          '区域量化夹 [0,3]（方言纪律）');
      }
    }
  }
});
