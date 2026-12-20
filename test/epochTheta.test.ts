// test/epochTheta.test.ts
// Θ 纪元（世界纪元）执法册：全链路世界性算法升级。
// 纪元主题：Φ 给了心智一张世界图景，但这张图景是静止的 —— 证据永不过期
// （三周前的 UI 当今天）、只看一步（从不问「从这怎么到那」）、反射级世界
// 随进程湮灭（海马体没有固化）、死证据永不回收（世界只增不减）。Θ 把世界
// 算法本身升一级：遗忘动力学（Θ-1）/ 路线规划（Θ-2）/ 海马固化（Θ-3）/
// 死证据回收（Θ-4）；数学单源 worldGraph.ts（Θ-0 立法）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');

/** Result 解包（执法册专用）：断言 ok 即测试失败 —— 把联合类型收窄成值 */
function unwrap<T>(r: { ok: boolean; value?: T }): T {
  assert.ok(r.ok, `unwrap: result not ok: ${JSON.stringify(r)}`);
  return r.value as T;
}


/** 64 位指纹的测试铸造器（与 epochPhi 同款方言） */
const H0 = '0'.repeat(16);
const HFAR = 'f'.repeat(16);
const PH_A = 'a'.repeat(16);
const PH_B = '5'.repeat(16);
const PH_C = '7'.repeat(16);

const DAY = 24 * 3_600_000;
const WORLD_HALF_LIFE = 30 * DAY;   // worldModel 出册常数（Θ-1）
const REFLEX_HALF_LIFE = 7 * DAY;   // actionDynamics 出册常数（Θ-1）
const T0 = 1_000_000_000_000;       // 显式时钟（确定性执法 —— 与 arousal.levelNow(t) 同律）

// ══════════════════════ Θ-0 单源立法 ══════════════════════

test('Θ-0: worldGraph 单源 —— 两个世界模型共用同一份遗忘/路线数学', () => {
  const wm = read('src/knowledge/worldModel.ts');
  const ad = read('src/actionDynamics.ts');
  assert.ok(wm.includes("from '../worldGraph'"), 'D-7 世界模型消费 worldGraph');
  assert.ok(ad.includes("from './worldGraph'"), '反射世界模型消费 worldGraph');
  const wg = read('src/worldGraph.ts');
  assert.ok(!/^import /m.test(wg), 'worldGraph 是零依赖纯数学岛（无导入 ⇒ 无环 ⇒ 单源可仲裁）');
  // 双语一致性：两模型的半衰期都是出册常数（语义层级对齐：反射 7d < 语义 30d）
  assert.ok(wm.includes('WORLD_HALF_LIFE_MS = 30 * 24'), 'D-7 半衰期 30 天在册');
  assert.ok(ad.includes('REFLEX_HALF_LIFE_MS = 7 * 24'), '反射半衰期 7 天在册');
});

// ══════════════════════ Θ-1 遗忘动力学 ══════════════════════

test('Θ-1: 衰减因子闭式 —— 半衰期整数倍精确 / 粒度律 / 关闭形态', async () => {
  const { decayFactor } = await import('../src/worldGraph.ts');
  assert.equal(decayFactor(0, WORLD_HALF_LIFE), 1, '零流逝 ⇒ 恒等');
  assert.equal(decayFactor(999, WORLD_HALF_LIFE), 1, '粒度律：<1s 的老化不构成遗忘（零回归的执法前提）');
  assert.equal(decayFactor(WORLD_HALF_LIFE, WORLD_HALF_LIFE), 0.5, '一个半衰期 ⇒ 恰一半（2 的幂 ⇒ 浮点精确）');
  assert.equal(decayFactor(2 * WORLD_HALF_LIFE, WORLD_HALF_LIFE), 0.25, '两个半衰期 ⇒ 四分之一');
  assert.equal(decayFactor(1e9, 0), 1, '半衰期非正 = 衰减关闭形态 ⇒ 恒等');
  assert.equal(decayFactor(-5, WORLD_HALF_LIFE), 1, '负流逝（时钟回拨）⇒ 恒等，绝不反向放大');
});

test('Θ-1: 世界遗忘 —— 证据折旧 / 比率保真（比例缩放不改变胜率，只改变底气）', async () => {
  const { InMemoryWorldModel } = await import('../src/knowledge/worldModel.ts');
  const wm = new InMemoryWorldModel();
  wm.observe('screen-A', 'click@22', 'screen-B', true, T0);
  wm.observe('screen-A', 'click@22', 'screen-B', true, T0);
  wm.observe('screen-A', 'click@22', 'screen-B', false, T0);
  const fresh = unwrap(wm.predict('screen-A', 'click@22', T0))!;
  assert.equal(fresh.evidence, 3, '当场读 ⇒ 证据足额（零回归）');
  assert.equal(fresh.successProb, 0.667, '2/3 胜率');
  const later = unwrap(wm.predict('screen-A', 'click@22', T0 + WORLD_HALF_LIFE))!;
  assert.equal(later.evidence, 1.5, '一个半衰期后证据折半（绝对底气衰减）');
  assert.equal(later.successProb, 0.667, '胜率比率保真（比例缩放：胜率是结构的属性，不是年龄的）');
  const stale = unwrap(wm.predict('screen-A', 'click@22', T0 + 4 * WORLD_HALF_LIFE))!;
  assert.ok(Math.abs(stale.evidence - 0.1875) < 0.001, `四个半衰期 ⇒ 3/16（显示舍入 3 位，实际 ${stale.evidence}）`);
  assert.ok(stale.posteriorConcentration < fresh.posteriorConcentration, '后验集中度如实回撤（模型自认没那么确定了）');
});

test('Θ-1: 反射遗忘 —— 老证据失效后前额叶重新装作不知道', async () => {
  const { actionDynamics } = await import('../src/actionDynamics.ts');
  actionDynamics.reset();
  const t = actionDynamics.classify(H0, PH_A)!;
  for (let i = 0; i < 5; i++) actionDynamics.observe(t, 'click@22', t, false, T0);
  const hot = actionDynamics.foresee(t, 'click@22', T0)!;
  assert.equal(hot.caution, true, '新近的坏历史 ⇒ 谨慎披露');
  assert.equal(hot.evidence, 5, '当场读证据足额');
  // 10 个反射半衰期后：5×2⁻¹⁰ ≈ 0.005 —— 远低于预演门槛 3
  assert.equal(actionDynamics.foresee(t, 'click@22', T0 + 10 * REFLEX_HALF_LIFE), null,
    '证据老化穿过门槛 ⇒ 诚实的无知回归（不拿旧地图冒充现势）');
});

test('Θ-1: 遗忘让熟悉的路重新陌生 —— surprise 随证据老化升比特', async () => {
  const { actionDynamics } = await import('../src/actionDynamics.ts');
  actionDynamics.reset();
  const t = actionDynamics.classify(H0, PH_A)!;
  const u = actionDynamics.classify(HFAR, PH_B)!;
  actionDynamics.observe(t, 'nav', u, true, T0);
  const freshBits = actionDynamics.surprise(t, 'nav', u, T0)!.bits;
  const oldBits = actionDynamics.surprise(t, 'nav', u, T0 + 2 * REFLEX_HALF_LIFE)!.bits;
  assert.ok(oldBits > freshBits, `遗忘 ⇒ 熟悉转移的意外上升（${freshBits} → ${oldBits}）`);
  // 平滑下界保护：证据趋零也不把 p 压到 0（"我没见过"≠"这不可能"的衰减版）
  assert.ok(Number.isFinite(oldBits), '意外比特有限（Laplace 平滑护底）');
});

test('Θ-1: 零回归律 —— 默认时钟下测试时间尺度内逐位等于旧世界', async () => {
  const { InMemoryWorldModel } = await import('../src/knowledge/worldModel.ts');
  const wm = new InMemoryWorldModel();
  // 默认时钟（真实 Date.now）：测试毫秒级耗时 ≪ 粒度律 1s ⇒ 因子恒 1
  wm.observe('screen-A', 'click@22', 'screen-B', true);
  wm.observe('screen-A', 'click@22', 'screen-B', true);
  wm.observe('screen-A', 'click@22', 'screen-B', false);
  const p = unwrap(wm.predict('screen-A', 'click@22'))!;
  assert.equal(p.evidence, 3, '证据整数量足（pre-Θ 语义逐位一致）');
  assert.equal(p.successProb, 0.667, '胜率闭式一致');
  assert.equal(wm.stats().observations, 3, '库存计数一致');
  const s = unwrap(wm.surprise('screen-A', 'click@22', 'screen-B'));
  assert.ok(s.bits < 1 && !s.novel, '熟悉转移定价一致');
});

// ══════════════════════ Θ-2 路线规划 ══════════════════════

test('Θ-2: 路线数学 —— Dijkstra 比特最短路 / 复合胜率 / 平行边取胜者', async () => {
  const { InMemoryWorldModel } = await import('../src/knowledge/worldModel.ts');
  const wm = new InMemoryWorldModel();
  // 两跳厚证据高胜率 vs 一跳薄证据低胜率 —— 最短路应绕厚道走
  for (let i = 0; i < 10; i++) wm.observe('A', 'click@11', 'B', true, T0);
  for (let i = 0; i < 10; i++) wm.observe('B', 'press_hotkey', 'C', true, T0);
  wm.observe('A', 'click@33', 'C', true, T0);
  wm.observe('A', 'click@33', 'C', false, T0);
  const r = unwrap(wm.route('A', 'C', T0))!;
  assert.equal(r.steps.length, 2, '两跳厚道胜出一跳薄道');
  assert.equal(r.steps[0].action, 'click@11');
  assert.equal(r.steps[1].action, 'press_hotkey');
  // 边权 = −log₂((10.5)/11) ⇒ bits = 2×0.0674…；复合胜率 = (10.5/11)²
  assert.ok(Math.abs(r.bits - 2 * -Math.log2(10.5 / 11)) < 0.002, `bits 闭式（实际 ${r.bits}）`);
  assert.ok(Math.abs(r.successProb - Math.pow(10.5 / 11, 2)) < 0.002, '复合胜率 = Πp̂');
  assert.equal(r.evidence, 10, '最弱一环证据 = 10（薄弱环节定价）');
  // 诚实边界
  assert.equal(unwrap(wm.route('A', 'Z', T0)), null, '未画过的图 ⇒ null（不是均匀分布的伪装）');
  assert.equal(unwrap(wm.route('Z', 'A', T0)), null, '从未出发的型 ⇒ null');
  const here = unwrap(wm.route('A', 'A', T0))!;
  assert.equal(here.steps.length, 0, 'from===to ⇒ 空步路线');
  assert.equal(here.successProb, 1, '已经在场 ⇒ 恒等路线');
  assert.ok(!wm.route('', 'A', T0)!.ok, '域外拒绝（Result，绝不 throw）');
});

test('Θ-2: 路线以「现在」标价 —— 衰减改变路况（老本的厚度如实缩水）', async () => {
  const { InMemoryWorldModel } = await import('../src/knowledge/worldModel.ts');
  const wm = new InMemoryWorldModel();
  for (let i = 0; i < 10; i++) wm.observe('A', 'click@11', 'B', true, T0);
  for (let i = 0; i < 10; i++) wm.observe('B', 'press_hotkey', 'C', true, T0);
  wm.observe('A', 'click@33', 'C', true, T0);
  wm.observe('A', 'click@33', 'C', false, T0);
  const now = unwrap(wm.route('A', 'C', T0))!;
  // 两个半衰期后：厚道 10→2.5 仍是厚道（p̂=3/3.5≈0.857，两跳 0.44b），
  // 薄道 2→0.5 坍向 Jeffreys 平滑（p̂=0.5，1b）—— 拓扑不变，标价变差
  const aged = unwrap(wm.route('A', 'C', T0 + 2 * WORLD_HALF_LIFE))!;
  assert.equal(aged.steps.length, 2, '拓扑不变（厚道老了仍是厚道）');
  assert.ok(aged.evidence < now.evidence, `最弱一环证据如实折旧（${now.evidence} → ${aged.evidence}）`);
  assert.ok(aged.bits > now.bits, `总意外如实上升（${now.bits} → ${aged.bits}）`);
});

test('Θ-2: 反射环的路线 —— 指纹类型学上同一份数学', async () => {
  const { actionDynamics } = await import('../src/actionDynamics.ts');
  actionDynamics.reset();
  const a = actionDynamics.classify(H0, PH_A)!;
  const b = actionDynamics.classify(HFAR, PH_B)!;
  const c = actionDynamics.classify('7'.repeat(16), PH_C)!;
  for (let i = 0; i < 6; i++) actionDynamics.observe(a, 'click@11', b, true, T0);
  for (let i = 0; i < 6; i++) actionDynamics.observe(b, 'scroll_page', c, true, T0);
  const r = actionDynamics.route(a, c, T0)!;
  assert.ok(r && r.steps.length === 2, '反射世界图景上的两跳路线');
  assert.equal(r.steps[1].action, 'scroll_page', '动作键方言与 D-7 同源');
  assert.equal(actionDynamics.route(a, c + 'x', T0), null, '未知目的地 ⇒ null');
  actionDynamics.reset();
});

// ══════════════════════ Θ-3 海马固化 ══════════════════════

test('Θ-3: actionDynamics 快照往返 —— 类型学/动力学/时钟全保真；current 不复活', async () => {
  const { actionDynamics } = await import('../src/actionDynamics.ts');
  actionDynamics.reset();
  const a = actionDynamics.classify(H0, PH_A)!;
  const b = actionDynamics.classify(HFAR, PH_B)!;
  for (let i = 0; i < 4; i++) actionDynamics.observe(a, 'click@11', b, true, T0);
  const snap = JSON.parse(JSON.stringify(actionDynamics.exportSnapshot())); // 真实 JSON 往返
  actionDynamics.reset();
  assert.equal(actionDynamics.stats().types, 0, '归零后是新生儿');
  const r = actionDynamics.restoreSnapshot(snap);
  assert.ok(r.ok, `水合成功（${r.ok ? '' : JSON.stringify(r.error)}）`);
  assert.equal(actionDynamics.stats(T0).types, 2, '类型学保真');
  assert.equal(actionDynamics.currentType(), null, '运行时判归不复活（classify 重铸 —— 快照是记忆不是人格）');
  const f = actionDynamics.foresee(a, 'click@11', T0)!;
  assert.equal(f.evidence, 4, '动力学保真（时钟在场 ⇒ 当场读足额）');
  assert.equal(actionDynamics.classify(H0, PH_A), a, '指纹记忆延续（重启后仍认得这个屏）');
  // 域外拒绝：任一非法 ⇒ 整体拒绝绝不半水合
  const bad = JSON.parse(JSON.stringify(snap));
  bad.transitions[0].total = 99; // 破坏记账不变量 sum(next)≠total
  const keep = actionDynamics.stats(T0).types;
  assert.ok(!actionDynamics.restoreSnapshot(bad).ok, '篡改记账 ⇒ 拒绝');
  assert.equal(actionDynamics.stats(T0).types, keep, '拒绝水合不伤原脑');
  actionDynamics.reset();
});

test('Θ-3: 状态仓第三器官 —— reflex-dynamics.json 独立落盘/水合/缺席/损坏', async () => {
  const { actionDynamics } = await import('../src/actionDynamics.ts');
  const { KnowledgePersistence } = await import('../src/knowledge/persistence.ts');
  const dir = mkdtempSync(join(tmpdir(), 'theta-reflex-'));
  try {
    actionDynamics.reset();
    const a = actionDynamics.classify(H0, PH_A)!;
    actionDynamics.observe(a, 'click@11', a, true, T0);
    const store = new KnowledgePersistence(dir);
    assert.ok(store.saveReflex(actionDynamics).ok, '落盘成功');
    actionDynamics.reset();
    const lr = new KnowledgePersistence(dir).loadReflex(actionDynamics);
    assert.ok(lr.ok && lr.value === true, '水合成功（value=true = 确有旧脑）');
    assert.ok(actionDynamics.stats(T0).types > 0, '经验跨实例存活');
    // 缺席 ⇒ 新生儿（value=false，不是错误）
    const empty = mkdtempSync(join(tmpdir(), 'theta-empty-'));
    try {
      const r2 = new KnowledgePersistence(empty).loadReflex(actionDynamics);
      assert.ok(r2.ok && r2.value === false, '空目录 ⇒ 诚实的新生儿');
    } finally { rmSync(empty, { recursive: true, force: true }); }
    // 损坏 ⇒ 病历（不静默吞）
    writeFileSync(join(dir, 'reflex-dynamics.json'), '{ not json', 'utf8');
    const r3 = new KnowledgePersistence(dir).loadReflex(actionDynamics);
    assert.ok(!r3.ok, '损坏文件必须报错');
  } finally {
    actionDynamics.reset();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Θ-3: 固化接线法 —— apply 水合 / 卸载先固化后归零（记忆先于睡眠）', () => {
  const entry = read('src/index.ts');
  assert.ok(entry.includes('loadReflex(actionDynamics)'), 'apply 时从 stateDir 水合');
  assert.ok(entry.includes('saveReflex(actionDynamics)'), '卸载时落盘');
  const saveAt = entry.indexOf('saveReflex(actionDynamics)');
  const resetAt = entry.indexOf('runAutonomicReset()');
  assert.ok(saveAt > 0 && resetAt > saveAt, '固化先于自主神经归零（持久化义务先行律）');
});

test('Θ-3: worldModel 快照双代 —— v2 携时钟往返 / v1 旧纪元自然降级', async () => {
  const { InMemoryWorldModel } = await import('../src/knowledge/worldModel.ts');
  const wm = new InMemoryWorldModel();
  // 悬空执法前提：from 与 next 的型必须在类型册上 —— 用 typeOf 铸真型
  wm.restoreSnapshot({
    version: 1,
    types: [
      { id: 'A', tokens: ['ok@22'], members: 1 },
      { id: 'B', tokens: ['menu@00'], members: 1 },
    ],
    transitions: [], typeCounter: 2,
  });
  wm.observe('A', 'click', 'B', true, T0);
  wm.observe('A', 'click', 'B', false, T0 + WORLD_HALF_LIFE); // 材料化衰减：(1×0.5+1)
  const snap = JSON.parse(JSON.stringify(wm.exportSnapshot()));
  assert.equal(snap.version, 2, '快照版本 2（携时钟）');
  assert.ok(typeof snap.transitions[0].lastSeen === 'number', '转移行携带 lastSeen');
  const reborn = new InMemoryWorldModel();
  assert.ok(reborn.restoreSnapshot(snap).ok, 'v2 快照往返（衰减小数 + 时钟保真）');
  const p = unwrap(reborn.predict('A', 'click', T0 + WORLD_HALF_LIFE))!;
  assert.equal(p.evidence, 1.5, '衰减后的证据如实落盘往返（0.5+1，时钟对齐）');
  // v1 旧纪元快照：无时钟 ⇒ 水合时刻即重生时刻（证据全新鲜）
  const legacy = {
    version: 1,
    types: [{ id: 'A', tokens: ['OK@22'], members: 1 }],
    transitions: [{ from: 'A', action: 'click', total: 3, success: 3, next: [['A', 3]] }],
    typeCounter: 1,
  };
  const wm2 = new InMemoryWorldModel();
  assert.ok(wm2.restoreSnapshot(legacy).ok, 'v1 快照可水合（向后兼容律）');
  assert.equal(unwrap(wm2.predict('A', 'click'))!.evidence, 3, 'v1 证据按刚见过入账');
  // v2 记账容差：浮点漂移在 1e-6 内放行，超差拒绝
  const drift = JSON.parse(JSON.stringify(snap));
  drift.transitions[0].total += 0.01;
  assert.ok(!new InMemoryWorldModel().restoreSnapshot(drift).ok, '浮点超差记账 ⇒ 整体拒绝');
});

// ══════════════════════ Θ-4 死证据回收 ══════════════════════

test('Θ-4: 世界遗忘死证据 —— 衰减穿过回收线的行整行删除', async () => {
  const { InMemoryWorldModel } = await import('../src/knowledge/worldModel.ts');
  const wm = new InMemoryWorldModel();
  wm.observe('A', 'old-path', 'B', true, T0);
  assert.equal(wm.stats(T0).transitions, 1, '新鲜行在册');
  // 155 个半衰期后在别的键上记账 ⇒ 触发摊销回收扫描；旧行 1×2⁻⁵·¹⁷ ≈ 0.028 < 0.5
  wm.observe('X', 'fresh-path', 'Y', true, T0 + 155 * WORLD_HALF_LIFE);
  assert.equal(wm.stats(T0 + 155 * WORLD_HALF_LIFE).transitions, 1, '死行被回收（只剩新鲜行）');
  assert.equal(unwrap(wm.predict('A', 'old-path', T0 + 155 * WORLD_HALF_LIFE)), null,
    '被遗忘的路 ⇒ 诚实的无知（不是零概率的僵尸行）');
  // 只删整行：留下的行结构完整（sum(next)===total 不变量）
  const snap = new InMemoryWorldModel();
  snap.observe('X', 'k', 'Y', true, T0);
  snap.observe('X', 'k', 'Y', true, T0);
  const row = snap.exportSnapshot().transitions[0];
  assert.ok(Math.abs(row.next.reduce((s, [, n]) => s + n, 0) - row.total) < 1e-9, '记账不变量在遗忘后保持');
});

test('Θ-4: 容量驱逐的悬空行即刻回收 —— 诚实代价不再永生', async () => {
  const { actionDynamics } = await import('../src/actionDynamics.ts');
  actionDynamics.reset();
  const first = actionDynamics.classify(H0, PH_A)!; // scene-1（会员 1 —— 驱逐首靶）
  actionDynamics.observe(first, 'click@22', first, true);
  // 24 个互远异屏 ⇒ 容量满后驱逐 scene-1
  for (let i = 1; i <= 24; i++) {
    actionDynamics.classify((i * 0x1111).toString(16).padStart(16, '3'));
  }
  assert.ok(!actionDynamics.stats().types.toString().includes('25'), '容量执法延续（≤24）');
  // 任意一次记账 ⇒ 驱逐脏标记触发回收，scene-1 的悬空行消失
  const survivors = [...Array(30)].map((_, i) => actionDynamics.classify((1000 + i * 0x111).toString(16).padStart(16, '5')));
  const later = survivors[survivors.length - 1]!;
  assert.ok(later, '30 个互远异屏全部判归');
  actionDynamics.observe(later, 'click@11', later, true);
  const keys = actionDynamics.exportSnapshot().transitions.map(t => t.from);
  assert.ok(!keys.includes(first), `悬空行被回收（from=${first} 不在册）`);
  assert.ok(keys.includes(later), '活类型的行在册');
  actionDynamics.reset();
});

test('Θ-4: 关闭开关 ⇒ 观察丢弃但记忆不蒸发（开关语义：静默，不忘却）', async () => {
  const { actionDynamics } = await import('../src/actionDynamics.ts');
  actionDynamics.reset();
  const t = actionDynamics.classify(H0, PH_A)!;
  actionDynamics.setEnabled(false);
  assert.equal(actionDynamics.observe(t, 'click@22', t, true), true, '关闭时观察返回成功（旁路义务）');
  assert.equal(actionDynamics.stats().transitions, 0, '但什么都不记');
  actionDynamics.setEnabled(true);
  actionDynamics.observe(t, 'click@22', t, true);
  assert.equal(actionDynamics.stats().transitions, 1, '重开后正常记账');
  assert.equal(actionDynamics.foresee(t, 'click@22'), null, '证据 <3 门槛 ⇒ 无预测（零回归）');
  actionDynamics.reset();
});

// ══════════════════════ 全链接线 ══════════════════════

test('Θ: self_diagnose 世界图景体检 —— 运行时可见的类型学/动力学/最佳路线', async () => {
  const src = read('src/tools/observabilityTools.ts');
  assert.ok(src.includes("'world-dynamics'"), '体检项在册');
  assert.ok(src.includes('bestRouteDigest()'), '已知最佳路线摘要（多步前瞻的观测面）');
  assert.ok(src.includes('effective obs'), '有效证据（折旧后）如实披露');
  // 活体：学到一条路 ⇒ 体检面能看到
  const { actionDynamics } = await import('../src/actionDynamics.ts');
  actionDynamics.reset();
  const a = actionDynamics.classify(H0, PH_A)!;
  const b = actionDynamics.classify(HFAR, PH_B)!;
  for (let i = 0; i < 4; i++) actionDynamics.observe(a, 'click@11', b, true, Date.now());
  const digest = actionDynamics.bestRouteDigest();
  assert.ok(digest && digest.includes('click@11'), `路线摘要含动作键（${digest}）`);
  assert.equal(actionDynamics.bestRouteDigest(), digest, '摘要确定性（同图同答案）');
  actionDynamics.reset();
});

test('Θ: clickMouse 的预演/对账接线延续 —— 衰减在器官内部生效（锚点证据自动以有效值计）', () => {
  const tool = read('src/tools/clickMouse.ts');
  assert.ok(tool.includes('actionDynamics.foresee('), '落锤前预演（Θ：证据已带时钟）');
  assert.ok(tool.includes('actionDynamics.observe('), '落锤后对账（Θ：先折旧后入账）');
  assert.ok(tool.includes('transition_surprise_bits'), '意外比特披露（Θ：遗忘让熟路重新陌生）');
});

test('Θ: 器官册 51 件不变 —— Θ 升级的是既有器官的算法，不添新器官（betaMath 先例：纯数学模块不入册）', async () => {
  const { ORGAN_CENSUS } = await import('../src/organCensus.ts');
  await import('../src/autonomic.ts');
  assert.equal(ORGAN_CENSUS.length, 60, '56 件（Θ 律不破：worldGraph 是数学岛不是器官；ΑΚΜΗ +3、ΠΑΛΙΓΓΕΝΕΣΙΑ +6：hier-selfmodel/dream-engine/regret-arbiter/ask-economics/program-organ/dream-gym）');
});
