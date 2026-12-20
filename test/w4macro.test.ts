// test/w4macro.test.ts
// W4-1 执法册：旗舰 A1「技能宏重放执行接线 + 参数化宏动作」。
//
//   M-1 宏解析：skillId 直取 / templateId 绑洞成功 / 绑洞失败回退母体技能
//        （W3-2 语义）/ 双缺席诚实失败；
//   M-2 重锚定非盲重放：label/iou/contain 三通道命中 ⇒ 按当前帧元素重解算；
//        重锚定失败 / 锚点证据整体缺席 ⇒ 坐标步降级跳过（dispatch 计数 = 0，
//        绝不盲点原坐标）；text 参数覆盖 type_text 槽（参数化宏动作）；
//   M-3 链内节奏：4 步宏 ⇒ dhash 抽查恰 2 次（每 2 步）；连续两次「世界未动」
//        ⇒ 诚实中止；
//   M-4 预算：步数超支 / 时长超支（注入时钟）⇒ 中止并记 degraded；
//   M-5 排练门禁两路：可靠度过闸直放（not-required）；<0.5 + 场景 ⇒ 虚拟
//        排练（passed 放行并登记 MuscleMemory / failed 拒绝）；<0.5 无场景 ⇒
//        degraded 拒绝；模板产物恒必排练；
//   M-6 工具升级：match_skill 附 matchTemplates 召回段；run_skill 高可靠直放
//        （回归）+ macro_trace；低可靠被门禁拒绝；模板路径门禁同律；
//   M-7 G3 契约：listSkillDigests 结构 / addDormantSkill 幂等与脏输入拒绝 /
//        容量驱逐 / 休眠不入 match 主池；
//   M-8 增量账本接线：总闸缺省关 ⇒ 零观察（零回归）；开 ⇒ 首帧 keyframe、
//        同帧 silent（ScreenStateLedger.ingest → deliverIncremental 消费链）；
//   M-9 runtime 决策面：case 'macro' 重锚定点击（假 system 像素换算取证）+
//        轨迹摘要入 note；recall_skill 从「只报到达」升级为执行；无匹配 ⇒
//        no_effect（回归）。
// 全程离线确定性：注入 capture/dhashOf/readWords、假 GLM 缺席、monkey-patch
// 键鼠、注入时钟零真睡；sharp 现场生成真 PNG（增量账本分析管线）。
import { runJson } from './lib/toolResult.ts';
import { patchSystem as installPatch } from './lib/systemPatch.ts';
import { test, beforeEach, afterEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { default as sharp } from 'sharp';
import { kernelRegistry } from '../src/kernel/registry.ts';
import { skillLibrary, type SkillStep } from '../src/skillLibrary.ts';
import type { Config } from '../src/config.ts';
import { stopBackend } from '../src/physicalBackend.ts';
import {
  executeMacro, resolveMacroChain, defaultReanchor, macroTraceSummary,
  REANCHOR_IOU_GATE, MACRO_SPOT_PERIOD,
  type MacroAnchorElement, type MacroRunnerDeps, type MacroTrace,
} from '../src/macroExecutor.ts';
import {
  MacroRehearsalGate, resetMacroRehearsalGate, translateToSandboxActions,
  buildVirtualScene, MACRO_REHEARSAL_GATE,
} from '../src/sandbox/macroRehearsal.ts';
// ΑΩ-R20：排练门禁登记归一 —— 引擎侧共享持久 MuscleMemoryStore 的执法册物料
import { MuscleMemoryStore, sharedMuscleMemoryStore } from '../src/sandbox/memory.ts';
// ΝΩ-30：词表扩展/签名深键序的执法物料
import { VirtualScreen } from '../src/sandbox/virtualScreen.ts';
import { muscleReliability } from '../src/sandbox/types.ts';
import { deterministicReplay } from '../src/sandbox/engine.ts';
import { createMatchSkillTool, createRunSkillTool } from '../src/tools/skillTools.ts';
// ΝΩ-5：run_skill 令牌通道测试物料（授予须带外码 —— W6R fail-closed）
import { approval, resetApproval, setConfirmCodeChannel, type ConfirmCodeDelivery } from '../src/approval.ts';
import { createPerceive, createExecute, macroStepPointLabel } from '../src/autonomy/runtime.ts';
import { focusTracker, createExecFocusSource } from '../src/focusTracker.ts';
import type { RuntimeDeps } from '../src/autonomy/runtime.ts';
import type { WorldSnapshot } from '../src/autonomy/worldSnapshot.ts';
import type { PolicyAction } from '../src/autonomy/policyEngine.ts';

// ─── 共用铸模 ───

beforeEach(() => {
  skillLibrary.configure(true, '', 50);
  skillLibrary.reset();
  resetMacroRehearsalGate();
  kernelRegistry.reset();
});

afterEach(() => {
  kernelRegistry.reset();
});

// run_skill 的 Y-7 终态指纹走 captureProcessed ⇒ 懒拉起物理服务（生产设计；
// 测试进程无卸载钩子 —— 显式关停防事件循环悬挂，epochDelta.safety 同律）
after(async () => {
  await stopBackend();
});

const click = (x: number, y: number, extra: Record<string, unknown> = {}): SkillStep =>
  ({ tool: 'click_mouse', args: { x, y, ...extra } });
const typeStep = (text: string): SkillStep => ({ tool: 'type_text', args: { text } });

/** 假 dispatch 工坊：记录派发步，可选注入失败 */
function makeDispatch(opts: { failTools?: Set<string> } = {}) {
  const dispatched: SkillStep[] = [];
  const deps: MacroRunnerDeps['dispatch'] = async (step) => {
    dispatched.push(step);
    if (opts.failTools?.has(step.tool)) return { ok: false, note: 'injected failure' };
    return { ok: true, note: 'ok' };
  };
  return { dispatched, dispatch: deps };
}

/** 造低可靠技能：induce 后连败两次 ⇒ Beta 后验 (1+1)/(1+2+2)=0.4 < 0.5 */
function induceLowReliability(description: string, steps: SkillStep[]) {
  const s = skillLibrary.induce(description, steps)!;
  skillLibrary.recordOutcome(s.id, false);
  skillLibrary.recordOutcome(s.id, false);
  return s;
}

/** 造模板：两母体同骨架异参数 ⇒ distillTemplates 产 ≥1 模板 */
function distillOneTemplate(): number {
  skillLibrary.induce('登录门户甲', [click(0.2, 0.2), typeStep('alice')]);
  skillLibrary.induce('登录门户乙', [click(0.3, 0.3), typeStep('bob')]);
  const { created } = skillLibrary.distillTemplates();
  assert.ok(created.length >= 1, `蒸馏应产模板，实际 ${created.length}`);
  return created[0].id;
}

const anchor = (label: string, x0: number, y0: number, x1: number, y1: number): MacroAnchorElement =>
  ({ label, bbox: { x0, y0, x1, y1 } });

// ─── M-1：宏解析 ───

test('M-1a: skillId 直取 —— 解析产物为技能步骤链的拷贝', () => {
  const s = skillLibrary.induce('打开设置', [click(0.25, 0.25), typeStep('hello')])!;
  const r = resolveMacroChain({ skillId: s.id });
  assert.ok(r.ok);
  assert.equal(r.source.kind, 'skill');
  assert.equal(r.steps.length, 2);
  assert.equal(r.steps[0].tool, 'click_mouse');
  // 拷贝语义：改解析产物不触库内技能
  r.steps[0].args.x = 0.99;
  assert.equal(skillLibrary.get(s.id)!.steps[0].args.x, 0.25, '解析产物是拷贝（库内原链不动）');
});

test('M-1b: templateId 绑洞成功 —— holeReader 读值注入 + 常量槽回放', () => {
  const tplId = distillOneTemplate();
  const r = resolveMacroChain({
    templateId: tplId,
    holeReader: (req) => (req.type === 'number' ? 0.42 : req.type === 'string' ? 'carol' : undefined),
  });
  assert.ok(r.ok, `模板绑定应成功：${r.ok ? '' : r.detail}`);
  assert.equal(r.source.kind, 'template');
  assert.equal(r.steps[0].args.x, 0.42, '坐标洞绑定 reader 值');
  assert.equal(r.steps[1].args.text, 'carol', '文本洞绑定 reader 值');
});

test('M-1c: 绑洞失败 ⇒ 回退模板 parents 中可靠度最高的字面量技能（W3-2 语义）', () => {
  const tplId = distillOneTemplate();
  const r = resolveMacroChain({ templateId: tplId, holeReader: () => undefined });
  assert.ok(r.ok, '绑定失败应回退母体技能而非整体失败');
  assert.equal(r.source.kind, 'fallback-skill');
  assert.ok(r.fallbackReason?.includes('回退母体技能'));
  assert.ok(r.steps.length >= 2, '回退链完整可执行');
});

test('M-1d: 双缺席 ⇒ not-found 诚实失败；空链技能 ⇒ empty-chain', () => {
  const r1 = resolveMacroChain({});
  assert.ok(!r1.ok && r1.reason === 'not-found');
  const ghost = resolveMacroChain({ skillId: 999 });
  assert.ok(!ghost.ok && ghost.reason === 'not-found');
});

test('M-1e: 宏重锚保留双击次数 —— 重算坐标不抹去 click_count', async () => {
  const s = skillLibrary.induce('双击打开项目', [
    click(0.2, 0.2, { target_description: 'Project', click_count: 2 }),
  ])!;
  const { dispatched, dispatch } = makeDispatch();
  const trace = await executeMacro({ skillId: s.id }, {
    dispatch,
    anchors: () => [anchor('Project', 0.6, 0.6, 0.7, 0.68)],
    spotCheck: async () => true,
  });
  assert.ok(trace.ok);
  assert.equal(dispatched.length, 1);
  assert.equal(dispatched[0].args.click_count, 2);
  assert.ok(Math.abs(dispatched[0].args.x - 0.65) < 1e-12);
  assert.ok(Math.abs(dispatched[0].args.y - 0.64) < 1e-12);
});

// ─── M-2：重锚定非盲重放 ───

test('M-2a: label 通道 —— target_description 命中同名元素（已挪位）⇒ 按当前中心重解算', async () => {
  const s = skillLibrary.induce('点保存', [
    click(0.2, 0.2, { target_description: 'Save' }),
  ])!;
  const { dispatched, dispatch } = makeDispatch();
  const trace = await executeMacro({ skillId: s.id }, {
    dispatch,
    anchors: () => [anchor('Save', 0.6, 0.6, 0.7, 0.68)],
    spotCheck: async () => true,
  });
  assert.ok(trace.ok);
  assert.equal(dispatched.length, 1);
  const via = trace.steps[0].reanchor!;
  assert.equal(via.via, 'label', '标签通道命中');
  assert.ok(Math.abs(dispatched[0].args.x - 0.65) < 1e-9, `x 重解算为元素中心 0.65，实际 ${dispatched[0].args.x}`);
  assert.ok(Math.abs(dispatched[0].args.y - 0.64) < 1e-9, 'y 重解算为元素中心 0.64');
});

test('M-2b: iou 通道 —— 无标签时原坐标邻域窗与元素 bbox 的 IoU 过门（elementTracker 阈值同律）', async () => {
  const s = skillLibrary.induce('点提交', [click(0.5, 0.5)])!;
  const { dispatched, dispatch } = makeDispatch();
  const trace = await executeMacro({ skillId: s.id }, {
    dispatch,
    anchors: () => [anchor('Submit', 0.42, 0.44, 0.58, 0.56)], // 原点仍在框内且框与 0.06 窗 IoU 高
    spotCheck: async () => true,
  });
  assert.ok(trace.ok);
  assert.equal(trace.steps[0].reanchor!.via, 'iou');
  assert.ok(Math.abs(dispatched[0].args.x - 0.5) < 1e-9);
  // defaultReanchor 的直接单测：自适应窗与元素同尺度 ⇒ 点居中的 IoU 远过门
  //（元素 0.16×0.12 ⇒ side=0.12 ⇒ 窗 ⊆ 框 ⇒ IoU = 0.0144/0.0192 = 0.75 ≥ 0.4）
  const hit = defaultReanchor({ x: 0.5, y: 0.5 }, [anchor('Submit', 0.42, 0.44, 0.58, 0.56)]);
  assert.ok(hit && hit.via === 'iou');
  assert.ok(REANCHOR_IOU_GATE === 0.4, 'IoU 门与 elementTracker.IOU_MATCH 同律');
});

test('M-2c: contain 通道 —— 大目标（窗 IoU 天然低）按点包含 + 最小面积命中', () => {
  const big = anchor('Panel', 0.0, 0.0, 1.0, 1.0);
  const inner = anchor('OK', 0.48, 0.48, 0.54, 0.54);
  // 点在小元素内：iou 已能命中；点在大容器空白区 ⇒ contain 兜底
  const hitInner = defaultReanchor({ x: 0.51, y: 0.51 }, [big, inner]);
  assert.ok(hitInner, '点在具体控件内 ⇒ 命中');
  const hitBig = defaultReanchor({ x: 0.05, y: 0.05 }, [big]);
  assert.ok(hitBig && hitBig.via === 'contain', '大容器点走 contain 通道');
});

test('M-2d: 重锚定失败 ⇒ 降级跳过 + 绝不盲点原坐标（dispatch 不被调）', async () => {
  const s = skillLibrary.induce('点不存在的按钮', [click(0.9, 0.9), typeStep('hi')])!;
  const { dispatched, dispatch } = makeDispatch();
  const trace = await executeMacro({ skillId: s.id }, {
    dispatch,
    anchors: () => [anchor('Home', 0.0, 0.0, 0.1, 0.1)], // 与原坐标无任何重叠
  });
  assert.ok(trace.ok, 'type 步无坐标槽仍执行 ⇒ ok=true（坐标红律只辖坐标步）');
  assert.equal(trace.steps[0].status, 'degraded-skip');
  assert.ok(trace.degraded.includes('reanchor-failed'));
  assert.equal(dispatched.filter(x => x.tool === 'click_mouse').length, 0, '盲点红律：click 步零派发');
  // type 步无坐标槽，仍被派发（坐标红律只辖坐标步）
  assert.equal(dispatched.filter(x => x.tool === 'type_text').length, 1);
});

test('M-2e: 锚点证据整体缺席 ⇒ 全部坐标步降级（诚实拒绝，非盲放）', async () => {
  const s = skillLibrary.induce('无证据之点', [click(0.5, 0.5)])!;
  const { dispatched, dispatch } = makeDispatch();
  const trace = await executeMacro({ skillId: s.id }, { dispatch, anchors: () => [] });
  assert.ok(!trace.ok);
  assert.equal(dispatched.length, 0);
  assert.ok(trace.steps[0].note.includes('绝不盲点'));
});

test('M-2f: 参数化宏动作 —— args.text 覆盖 type_text 槽 / args.target 作重锚定标签提示', async () => {
  const s = skillLibrary.induce('给某人发消息', [click(0.5, 0.5), typeStep('旧文本')])!;
  const { dispatched, dispatch } = makeDispatch();
  const trace = await executeMacro(
    { skillId: s.id, args: { text: '新文本', target: 'Compose' } },
    {
      dispatch,
      anchors: () => [anchor('Compose', 0.3, 0.3, 0.4, 0.38)],
      spotCheck: async () => true,
    },
  );
  assert.ok(trace.ok);
  assert.equal(dispatched[1].args.text, '新文本', 'text 参数覆盖 type 槽');
  assert.equal(trace.steps[0].reanchor!.via, 'label');
  assert.equal(trace.steps[0].reanchor!.label, 'Compose');
});

test('M-2h①: drag 四坐标双端重锚 —— 起点与终点分别消费当前帧，不把目标标签吸到起点', async () => {
  const s = skillLibrary.induce('拖动到搜索框', [{
    tool: 'drag_mouse',
    args: {
      startX: 0.3, startY: 0.3, endX: 0.95, endY: 0.95,
      target_description: 'Search Box', modifiers: ['shift'],
    },
  }])!;
  const { dispatched, dispatch } = makeDispatch();
  const trace = await executeMacro({ skillId: s.id }, {
    dispatch,
    anchors: () => [
      anchor('Open Settings', 0.2, 0.2, 0.4, 0.4),
      anchor('Search Box', 0.6, 0.7, 0.8, 0.9),
    ],
  });
  assert.ok(trace.ok, `拖拽宏应执行：${JSON.stringify(trace)}`);
  assert.equal(dispatched.length, 1);
  assert.equal(Object.keys(dispatched[0].args).length, 6, '保留完整拖拽参数');
  assert.ok(Math.abs((dispatched[0].args.startX as number) - 0.3) < 1e-12);
  assert.ok(Math.abs((dispatched[0].args.startY as number) - 0.3) < 1e-12);
  assert.ok(Math.abs((dispatched[0].args.endX as number) - 0.7) < 1e-12);
  assert.ok(Math.abs((dispatched[0].args.endY as number) - 0.8) < 1e-12);
  assert.equal(dispatched[0].args.target_description, 'Search Box');
  assert.deepEqual(dispatched[0].args.modifiers, ['shift']);
  assert.ok(Math.abs(trace.steps[0].reanchor!.to.x - 0.3) < 1e-12);
  assert.ok(Math.abs(trace.steps[0].reanchor!.to.y - 0.3) < 1e-12);
  assert.ok(Math.abs(trace.steps[0].reanchor!.toEnd!.x - 0.7) < 1e-12);
  assert.ok(Math.abs(trace.steps[0].reanchor!.toEnd!.y - 0.8) < 1e-12);
});

test('M-2h②: drag 任一端点重锚失败 ⇒ 整步零派发，绝不只拖已证一端', async () => {
  for (const args of [
    { startX: 0.95, startY: 0.95, endX: 0.75, endY: 0.8, target_description: 'Search Box' },
    { startX: 0.3, startY: 0.3, endX: 0.95, endY: 0.95 },
  ]) {
    const s = skillLibrary.induce('拖拽失败', [{ tool: 'drag_mouse', args }])!;
    const { dispatched, dispatch } = makeDispatch();
    const trace = await executeMacro({ skillId: s.id }, {
      dispatch,
      anchors: () => [
        anchor('Open Settings', 0.2, 0.2, 0.4, 0.4),
        anchor('Search Box', 0.6, 0.7, 0.8, 0.9),
      ],
    });
    assert.equal(trace.ok, false);
    assert.equal(dispatched.length, 0);
    assert.equal(trace.steps[0].status, 'degraded-skip');
    assert.match(trace.steps[0].note, /重锚定失败/);
  }
});

test('M-2h③: drag 四坐标脏值/越界在派发前整步拒绝', async () => {
  const valid = { startX: 0.3, startY: 0.3, endX: 0.75, endY: 0.8 };
  for (const args of [
    { ...valid, startX: '0.3' },
    { ...valid, startY: Number.NaN },
    { ...valid, endX: Number.POSITIVE_INFINITY },
    { ...valid, endY: -0.01 },
    { ...valid, endX: 1.01 },
  ]) {
    const s = skillLibrary.induce('拖拽脏坐标', [{ tool: 'drag_mouse', args }])!;
    const { dispatched, dispatch } = makeDispatch();
    const trace = await executeMacro({ skillId: s.id }, {
      dispatch,
      anchors: () => [anchor('Open Settings', 0.2, 0.2, 0.4, 0.4)],
    });
    assert.equal(trace.ok, false);
    assert.equal(dispatched.length, 0);
    assert.equal(trace.steps[0].status, 'degraded-skip');
    assert.match(trace.steps[0].note, /坐标槽缺席\/脏值/);
  }
});

// ─── M-2g：重复标签近邻消歧（genuine 缺口闭合 —— 防成排同名按钮静默身份错认）───
// 病灶：旧标签通道 valid.find 取数组首个同名匹配，完全无视原坐标 ⇒ UI 成排
// 同名控件（OK/Delete/More）时静默重锚到错误物理元素（elementTracker 立法警惕
// 的「静默身份错认」类）。原点是录制时的意图落点 ⇒ 同名候选取中心最近者消歧。
// 下列①②⑥在旧实现下必败（返回数组首个而非最近者）—— 缺口真实可证，非洗白。
test('M-2g①: 重复标签 —— 原点近第二个同名控件 ⇒ 取最近者（非数组首个）', () => {
  const first = anchor('OK', 0.0, 0.0, 0.1, 0.1);   // 中心 (0.05,0.05)
  const second = anchor('OK', 0.8, 0.8, 0.9, 0.9);  // 中心 (0.85,0.85)
  const hit = defaultReanchor({ x: 0.85, y: 0.85, label: 'OK' }, [first, second]);
  assert.ok(hit && hit.via === 'label');
  assert.ok(Math.abs(hit.x - 0.85) < 1e-9 && Math.abs(hit.y - 0.85) < 1e-9,
    `应取近邻第二控件中心 0.85，实际 ${hit.x},${hit.y}（旧实现误取数组首个 0.05）`);
});

test('M-2g②: 重复标签 —— 原点近第一个 ⇒ 取第一个（近邻判据双向，非恒取末位）', () => {
  const first = anchor('OK', 0.0, 0.0, 0.1, 0.1);
  const second = anchor('OK', 0.8, 0.8, 0.9, 0.9);
  const hit = defaultReanchor({ x: 0.05, y: 0.05, label: 'OK' }, [first, second]);
  assert.ok(hit && hit.via === 'label');
  assert.ok(Math.abs(hit.x - 0.05) < 1e-9 && Math.abs(hit.y - 0.05) < 1e-9, '近邻第一控件');
});

test('M-2g③: 唯一标签匹配 ⇒ 行为与旧 find 逐位一致（零回归，M-2a 契约保留）', () => {
  const hit = defaultReanchor({ x: 0.2, y: 0.2, label: 'Save' }, [anchor('Save', 0.6, 0.6, 0.7, 0.68)]);
  assert.ok(hit && hit.via === 'label');
  assert.ok(Math.abs(hit.x - 0.65) < 1e-9 && Math.abs(hit.y - 0.64) < 1e-9, '唯一匹配仍取该元素中心（距离无关）');
});

test('M-2g④: 重复标签等距 ⇒ 确定性平手取数组序（同输入同输出，可回放）', () => {
  // 精确二进制分数坐标 ⇒ 真平手（中心 0.25/0.75 距原点 0.5 皆 0.0625，无浮点偏斜）
  const left = anchor('OK', 0.0, 0.0, 0.5, 1.0);   // 中心 (0.25,0.5)
  const right = anchor('OK', 0.5, 0.0, 1.0, 1.0);  // 中心 (0.75,0.5)
  const req = { x: 0.5, y: 0.5, label: 'OK' };     // 距两中心皆 0.25
  const a = defaultReanchor(req, [left, right]);
  const b = defaultReanchor(req, [left, right]);
  assert.ok(a && b && Math.abs(a.x - 0.25) < 1e-9, '等距取数组首个（左）');
  assert.deepEqual(a, b, '确定性：同输入同输出');
});

test('M-2g⑤: 三同名候选 ⇒ 取三者中最近者（非首非末，近邻全局择优）', () => {
  const cands = [
    anchor('More', 0.0, 0.0, 0.1, 0.1),  // (0.05,0.05)
    anchor('More', 0.4, 0.4, 0.5, 0.5),  // (0.45,0.45)
    anchor('More', 0.8, 0.8, 0.9, 0.9),  // (0.85,0.85)
  ];
  const hit = defaultReanchor({ x: 0.46, y: 0.44, label: 'More' }, cands);
  assert.ok(hit && hit.via === 'label');
  assert.ok(Math.abs(hit.x - 0.45) < 1e-9 && Math.abs(hit.y - 0.45) < 1e-9, '取中间最近候选');
});

test('M-2g⑥: executeMacro 集成 —— 成排同名锚点 ⇒ 派发到近邻中心（端到端非盲认）', async () => {
  const s = skillLibrary.induce('点确定', [click(0.85, 0.85, { target_description: 'OK' })])!;
  const { dispatched, dispatch } = makeDispatch();
  const trace = await executeMacro({ skillId: s.id }, {
    dispatch,
    anchors: () => [anchor('OK', 0.0, 0.0, 0.1, 0.1), anchor('OK', 0.8, 0.8, 0.9, 0.9)],
    spotCheck: async () => true,
  });
  assert.ok(trace.ok);
  assert.equal(trace.steps[0].reanchor!.via, 'label');
  assert.ok(Math.abs(dispatched[0].args.x - 0.85) < 1e-9,
    `端到端派发到近邻中心 0.85，实际 ${dispatched[0].args.x}（旧实现误派 0.05）`);
});

test('M-2g⑦: 折叠相等 + 近邻消歧复合 —— 大小写/空白折叠后同名仍按近邻择优，label 原文保真', () => {
  const far = anchor('ok', 0.0, 0.0, 0.1, 0.1);        // 折叠 'ok'，中心 (0.05,0.05)
  const near = anchor('  OK ', 0.8, 0.8, 0.9, 0.9);    // 折叠 'ok'，中心 (0.85,0.85)
  const hit = defaultReanchor({ x: 0.85, y: 0.85, label: 'OK' }, [far, near]);
  assert.ok(hit && hit.via === 'label');
  assert.ok(Math.abs(hit.x - 0.85) < 1e-9, '折叠同名后按近邻取第二候选');
  assert.equal(hit.label, '  OK ', '命中元素 label 原文保真（不回填折叠值）');
});

// ─── M-3：链内节奏（dhash 抽查） ───

test('M-3a: 4 步宏 ⇒ 抽查恰 2 次（每 2 步一次 —— MACRO_SPOT_PERIOD 同律）', async () => {
  const s = skillLibrary.induce('四步流程', [
    click(0.3, 0.3), typeStep('a'), click(0.3, 0.3), typeStep('b'),
  ])!;
  let spotCalls = 0;
  const { dispatch } = makeDispatch();
  const trace = await executeMacro({ skillId: s.id }, {
    dispatch,
    anchors: () => [anchor('X', 0.2, 0.2, 0.4, 0.4)],
    spotCheck: async () => { spotCalls++; return true; },
  });
  assert.ok(trace.ok);
  assert.equal(MACRO_SPOT_PERIOD, 2);
  assert.equal(spotCalls, 2, `4 步 ⇒ 2 次抽查，实际 ${spotCalls}`);
  assert.equal(trace.spotChecks.length, 2);
  assert.ok(trace.spotChecks.every(s => s.changed === true));
});

test('M-3b: 连续两次抽查「世界未动」⇒ 诚实中止（不再盲放余步）', async () => {
  const s = skillLibrary.induce('六步死链', [
    click(0.3, 0.3), typeStep('a'), click(0.3, 0.3), typeStep('b'),
    click(0.3, 0.3), typeStep('c'),
  ])!;
  const { dispatched, dispatch } = makeDispatch();
  const trace = await executeMacro({ skillId: s.id }, {
    dispatch,
    anchors: () => [anchor('X', 0.2, 0.2, 0.4, 0.4)],
    spotCheck: async () => false, // 世界纹丝不动
  });
  assert.ok(!trace.ok, '抽查反证中止 ⇒ ok=false');
  assert.equal(trace.aborted, 'spot-flat');
  assert.ok(trace.degraded.includes('spot-flat'));
  assert.equal(dispatched.length, 4, '第 4 步后中止 —— 余 2 步不盲放');
});

test('M-3c: 抽查端口抛异常 ⇒ 证据缺席（不反证、不中止）', async () => {
  const s = skillLibrary.induce('抽查端口炸裂', [
    click(0.3, 0.3), typeStep('a'), click(0.3, 0.3), typeStep('b'),
  ])!;
  const { dispatched, dispatch } = makeDispatch();
  const trace = await executeMacro({ skillId: s.id }, {
    dispatch,
    anchors: () => [anchor('X', 0.2, 0.2, 0.4, 0.4)],
    spotCheck: async () => { throw new Error('boom'); },
  });
  assert.ok(trace.ok, '抽查缺席不反证 —— 宏完整执行');
  assert.equal(dispatched.length, 4);
  assert.ok(trace.spotChecks.every(s => s.changed === null), '炸裂 ⇒ null（诚实缺席）');
});

// ─── M-4：预算（步数 / 时长） ───

test('M-4a: maxSteps=1 ⇒ 1 步后诚实中止（budget-steps）', async () => {
  const s = skillLibrary.induce('长链', [click(0.3, 0.3), typeStep('a'), typeStep('b')])!;
  const { dispatched, dispatch } = makeDispatch();
  const trace = await executeMacro({ skillId: s.id }, {
    dispatch,
    anchors: () => [anchor('X', 0.2, 0.2, 0.4, 0.4)],
    budget: { maxSteps: 1 },
  });
  assert.equal(dispatched.length, 1);
  assert.equal(trace.aborted, 'budget-steps(1)');
  assert.ok(trace.degraded.includes('budget-steps'));
});

test('M-4b: 注入时钟超支 ⇒ budget-ms 中止（确定性 —— 零真钟）', async () => {
  const s = skillLibrary.induce('慢链', [click(0.3, 0.3), typeStep('a'), typeStep('b')])!;
  let t = 0;
  const { dispatched, dispatch } = makeDispatch();
  const trace = await executeMacro({ skillId: s.id }, {
    dispatch,
    anchors: () => [anchor('X', 0.2, 0.2, 0.4, 0.4)],
    now: () => (t += 10), // 每步 +10ms ⇒ 第二步边界 20ms > timeoutMs 15
    budget: { timeoutMs: 15 },
  });
  assert.equal(dispatched.length, 1);
  assert.equal(trace.aborted, 'budget-ms(15)');
  assert.ok(trace.degraded.includes('budget-ms'));
});

// ─── M-5：排练门禁（两路 + 场景三态） ───

test('M-5a: 可靠度过闸（≥0.5）⇒ 免排练直放 —— not-required', () => {
  const gate = new MacroRehearsalGate();
  const v = gate.gate({ reliability: 0.7, steps: [click(0.5, 0.5)] });
  assert.equal(v.required, false);
  assert.equal(v.verdict, 'not-required');
  assert.equal(v.allowed, true);
  assert.equal(MACRO_REHEARSAL_GATE, 0.5, '门禁阈值 = Laplace 中性先验（与 sandbox DEFAULT_MIN_RELIABILITY 同口径）');
});

test('M-5b: 可靠度 <0.5 + 场景 ⇒ 虚拟排练通过 ⇒ 放行并登记 MuscleMemory', async () => {
  const s = induceLowReliability('低可靠但世界可达', [click(0.5, 0.5)]);
  const gate = new MacroRehearsalGate();
  const v = gate.gate({
    reliability: 0.4,
    steps: skillLibrary.get(s.id)!.steps,
    scene: [{ label: 'OK', bbox: { x0: 0.4, y0: 0.4, x1: 0.6, y1: 0.6 } }],
  });
  assert.equal(v.verdict, 'passed', `应排练通过：${v.note}`);
  assert.equal(v.allowed, true);
  assert.ok(v.muscleEntryId, '排练通过 ⇒ MuscleMemoryStore 登记');
  assert.equal(gate.registeredEntries(), 1);
  // 全链路：executeMacro 消费同门禁 ⇒ 低可靠技能经排练后照常执行
  const { dispatched, dispatch } = makeDispatch();
  const trace = await executeMacro({ skillId: s.id }, {
    dispatch,
    rehearsal: gate,
    anchors: () => [anchor('OK', 0.4, 0.4, 0.6, 0.6)],
    spotCheck: async () => true,
  });
  assert.ok(trace.ok, `排练放行后宏应执行：${macroTraceSummary(trace)}`);
  assert.equal(trace.rehearsalGate.verdict, 'passed');
  assert.equal(dispatched.length, 1);
});

test('M-5c: 虚拟排练反证（type 无落点）⇒ failed 拒绝 —— 宏不派发', async () => {
  const s = induceLowReliability('低可靠且世界不可达', [typeStep('nowhere')]);
  const gate = new MacroRehearsalGate();
  const v = gate.gate({
    reliability: 0.4,
    steps: skillLibrary.get(s.id)!.steps,
    scene: [{ label: 'Label', bbox: { x0: 0.1, y0: 0.1, x1: 0.2, y1: 0.2 } }], // 无 acceptsText 控件
  });
  assert.equal(v.verdict, 'failed', 'type 无聚焦控件 ⇒ 排练反证');
  assert.equal(v.allowed, false);
  // 全链路：门禁拒绝 ⇒ executeMacro 零派发
  const { dispatched, dispatch } = makeDispatch();
  const trace = await executeMacro({ skillId: s.id }, {
    dispatch, rehearsal: gate,
    anchors: () => [anchor('Label', 0.1, 0.1, 0.2, 0.2)],
  });
  assert.ok(!trace.ok);
  assert.ok(trace.degraded.includes('gate-rejected'));
  assert.equal(dispatched.length, 0, '门禁拒绝 ⇒ 宿主零派发');
});

test('M-5d: 可靠度 <0.5 且场景缺席 ⇒ degraded 诚实拒绝（低可靠 + 零世界证据不放行）', async () => {
  const gate = new MacroRehearsalGate();
  const v = gate.gate({ reliability: 0.3, steps: [click(0.5, 0.5)], scene: undefined });
  assert.equal(v.verdict, 'degraded');
  assert.equal(v.allowed, false);
  assert.ok(v.note.includes('不放行'));
});

test('M-5e: 模板绑定产物恒必排练（forceRehearsal —— 年轻证据零账本）', () => {
  const gate = new MacroRehearsalGate();
  const v = gate.gate({
    reliability: 0.9, forceRehearsal: true,
    steps: [click(0.5, 0.5)],
    scene: [{ label: 'Go', bbox: { x0: 0.45, y0: 0.45, x1: 0.55, y1: 0.55 } }],
  });
  assert.equal(v.required, true, '模板产物必排练 —— 数值闸豁免、结构闸执法');
  assert.equal(v.verdict, 'passed');
});

test('M-5f: 宏链 → SandboxAction 翻译与场景铸造（确定性 + 畸形拒收）', () => {
  const actions = translateToSandboxActions([click(0.1, 0.1), typeStep('x'), { tool: 'unknown_tool', args: {} } as SkillStep]);
  assert.equal(actions[0].kind, 'click_mouse');
  assert.equal(actions[1].kind, 'type_text');
  assert.equal(actions[2].kind, 'noop', '词汇表外工具 ⇒ noop（诚实缺席）');
  const scene = buildVirtualScene([
    { label: 'A', bbox: { x0: 0, y0: 0, x1: 0.5, y1: 0.5 } },
    { label: 'bad', bbox: { x0: NaN, y0: 0, x1: 1, y1: 1 } }, // 畸形框拒收
  ]);
  assert.equal(scene.length, 1);
  // deterministicReplay 出口消费宏链（sandbox 引擎的 replay 面吃宏方言）
  const replay = deterministicReplay(actions.slice(0, 1), { scene });
  assert.equal(replay.verdict, 'passed');
});

// ─── ΝΩ-30：排练门禁词表扩展 + 签名深键序（证据强度六件之两件）───

test('ΝΩ-30e: 词表扩展 —— click_element→坐标寻址；热键完整和弦映射；词表外诚实标注 unsupported', () => {
  // click_element（元素 ID 寻址）→ click_mouse 坐标寻址：空间参数透传，
  // 缓存通道方言（id/approval_token）剥除 —— 沙箱无运行时元素缓存世界
  const ce = translateToSandboxActions([
    { tool: 'click_element', args: { id: 5, x: 0.4, y: 0.4, approval_token: 'T', target_description: 'OK' } },
  ]);
  assert.equal(ce[0].kind, 'click_mouse', 'click_element 翻译为坐标寻址点击');
  assert.equal(ce[0].args.x, 0.4);
  assert.equal(ce[0].args.target_description, 'OK');
  assert.equal(ce[0].args.id, undefined, 'ID 缓存方言不入沙箱');
  assert.equal(ce[0].args.approval_token, undefined, '令牌方言不入沙箱');
  // 无坐标的 click_element：翻译成立（非 noop）—— 证据缺席归因于坐标缺席
  const ce2 = translateToSandboxActions([{ tool: 'click_element', args: { id: 9 } }]);
  assert.equal(ce2[0].kind, 'click_mouse');
  // 热键完整键和弦：esc 原样；ctrl+tab → 切签 next；ctrl+shift+tab → previous；他弦 unsupported
  assert.equal(translateToSandboxActions([{ tool: 'press_hotkey', args: { keys: ['esc'] } }])[0].kind, 'press_hotkey');
  const next = translateToSandboxActions([{ tool: 'press_hotkey', args: { keys: ['ctrl', 'tab'] } }]);
  assert.equal(next[0].kind, 'switch_tab');
  assert.equal(next[0].args.direction, 'next');
  const prev = translateToSandboxActions([{ tool: 'press_hotkey', args: { keys: ['Ctrl', 'Shift', 'Tab'] } }]);
  assert.equal(prev[0].kind, 'switch_tab');
  assert.equal(prev[0].args.direction, 'previous', '大小写归一');
  const w = translateToSandboxActions([{ tool: 'press_hotkey', args: { keys: ['ctrl', 'w'] } }]);
  assert.equal(w[0].kind, 'noop');
  assert.equal(w[0].args.unsupported_tool, 'press_hotkey', '无键盘模型的和弦 = 诚实 unsupported');
  // 词表外宿主工具：noop + unsupported_tool 点名（不再冒充元动作缺席）
  const unk = translateToSandboxActions([{ tool: 'take_screenshot', args: {} }]);
  assert.equal(unk[0].kind, 'noop');
  assert.equal(unk[0].args.unsupported_tool, 'take_screenshot');
  // VirtualScreen 的 unsupported 注点名工具（诚实标注的观测面）
  const vs = new VirtualScreen([{ role: 'button', name: 'b', rect: { x: 0.1, y: 0.1, width: 0.2, height: 0.1 } }]);
  const ev = vs.applyAction(unk[0]);
  assert.equal(ev.effectDetected, null, '零证据（诚实缺席）');
  assert.ok(ev.note.includes('take_screenshot'), `注点名词表外工具：${ev.note}`);
});

test('ΝΩ-30f: 含 click_element / ctrl+tab 的低可靠宏 —— 翻译后在场景上排练通过（不再结构性 degraded）', () => {
  const gate = new MacroRehearsalGate();
  // 旧词表：click_element ⇒ noop ⇒ 零证据 ⇒ degraded ⇒ 低可靠技能永久被拒
  const v = gate.gate({
    reliability: 0.2,
    steps: [{ tool: 'click_element', args: { id: 3, x: 0.5, y: 0.5 } }],
    scene: [{ label: 'Go', bbox: { x0: 0.45, y0: 0.45, x1: 0.55, y1: 0.55 } }],
  });
  assert.equal(v.verdict, 'passed', `元素点击步翻译后可排练：${v.note}`);
  assert.ok(v.muscleEntryId, '登记面在场');
  // 热键切签和弦：两标签场景（role 方言透传）上排练通过
  const v2 = gate.gate({
    reliability: 0.2,
    steps: [{ tool: 'press_hotkey', args: { keys: ['ctrl', 'tab'] } }],
    scene: [
      { label: 'Tab A', bbox: { x0: 0.05, y0: 0.05, x1: 0.15, y1: 0.09 }, role: 'tab' },
      { label: 'Tab B', bbox: { x0: 0.2, y0: 0.05, x1: 0.3, y1: 0.09 }, role: 'tab' },
    ],
  });
  assert.equal(v2.verdict, 'passed', `和弦翻译为切签后可排练：${v2.note}`);
});

test('ΝΩ-30g: 词表外工具链 —— degraded 且注点名词表外步数（诚实归因，不冒充 noop）', () => {
  const gate = new MacroRehearsalGate();
  const v = gate.gate({
    reliability: 0.2,
    steps: [{ tool: 'find_text', args: { query: 'x' } }, { tool: 'take_screenshot', args: {} }],
    scene: [{ label: 'Go', bbox: { x0: 0.45, y0: 0.45, x1: 0.55, y1: 0.55 } }],
  });
  assert.equal(v.verdict, 'degraded', '全词表外 ⇒ 零证据诚实拒绝');
  assert.equal(v.allowed, false);
  assert.equal(v.unsupportedSteps, 2, 'unsupported 步数观测面');
  assert.ok(v.note.includes('unsupported'), `归因在场：${v.note}`);
});

test('D-8: stepSignature normalizes held modifier aliases and empty lists', async () => {
  const { stepSignature } = await import('../src/sandbox/memory.ts');
  type SA = import('../src/sandbox/types.ts').SandboxAction;
  const plain = [{ kind: 'click_mouse', args: { x: 0.4, y: 0.6 } }] as SA[];
  const aliases = [{ kind: 'click_mouse', args: { x: 0.4, y: 0.6, modifiers: ['command', 'SHIFT', 'control', 'shift'] } }] as SA[];
  const canonical = [{ kind: 'click_mouse', args: { x: 0.4, y: 0.6, modifiers: ['ctrl', 'shift', 'cmd'] } }] as SA[];
  assert.equal(stepSignature(aliases), stepSignature(canonical));
  assert.notEqual(stepSignature(plain), stepSignature(canonical));
  assert.equal(
    stepSignature([{ kind: 'click_mouse', args: { x: 0.4, y: 0.6, modifiers: [] } }] as SA[]),
    stepSignature(plain),
  );
});
test('ΝΩ-30h: 深排序 canonical 单源收编', async () => {
  const { stepSignature } = await import('../src/sandbox/memory.ts');
  type SA = import('../src/sandbox/types.ts').SandboxAction;
  // 嵌套键序不同 = 同一动作序列（旧 replacer 只排顶层键 —— 嵌套键序不同即误判新技能）
  const a = [{ kind: 'drag_mouse', args: { start: { x: 0.1, y: 0.2 }, end: { x: 0.3, y: 0.4 } } }] as SA[];
  const b = [{ kind: 'drag_mouse', args: { end: { y: 0.4, x: 0.3 }, start: { y: 0.2, x: 0.1 } } }] as SA[];
  assert.equal(stepSignature(a), stepSignature(b), '深排序 ⇒ 键序无关');
  // 嵌套值不同 = 新技能（旧实现的白名单坍缩会让不同嵌套参数同签 —— 修复面）
  const c = [{ kind: 'drag_mouse', args: { start: { x: 0.9, y: 0.9 }, end: { x: 0.3, y: 0.4 } } }] as SA[];
  assert.notEqual(stepSignature(a), stepSignature(c), '嵌套值域入签');
  // 平铺 args 签名字面与旧实现逐字节一致（零回归）
  assert.equal(stepSignature([{ kind: 'click_mouse', args: { y: 0.5, x: 0.25 } }] as SA[]), 'click_mouse:{"x":0.25,"y":0.5}');
  // args 缺席 = 'undefined' 字面（load() 脏步方言不变）
  assert.equal(stepSignature([{ kind: 'noop', args: undefined as never }] as SA[]), 'noop:undefined');
  // 环形 args：签名收敛哨兵（旧实现 JSON.stringify 抛 RangeError —— 运行层铁律修复面）
  const cyc: Record<string, unknown> = { x: 1 };
  cyc.self = cyc;
  const sig = stepSignature([{ kind: 'type_text', args: cyc as never }] as SA[]);
  // ΠΑΝ-49 适配（本工单）：canonical 单源收编后环形/超深哨兵全库统一为
  // '"#unserializable"'（dialects/canonical.ts 单源 —— 旧 '"<cycle>"' 废弃，
  // memory.ts canonicalArgs 注释在案）。行为面不变：环形 args 收敛哨兵入签、
  // 绝不抛（运行层铁律）。
  assert.ok(typeof sig === 'string' && sig.includes('#unserializable'), `环形哨兵：${sig}`);
  // 行为面：深键序不同的同动作链 consolidate 去重强化（不重铸新条目）
  const store = new MuscleMemoryStore();
  const gate = new MacroRehearsalGate(store);
  const mk = (point: Record<string, unknown>): SkillStep[] =>
    [click(0.5, 0.5, { point })];
  const v1 = gate.gate({ reliability: 0.2, steps: mk({ x: 0.3, y: 0.4 }), scene: r20Scene });
  assert.equal(v1.verdict, 'passed', `排练通过：${v1.note}`);
  const v2 = gate.gate({ reliability: 0.2, steps: mk({ y: 0.4, x: 0.3 }), scene: r20Scene });
  assert.equal(v2.muscleEntryId, v1.muscleEntryId, '嵌套键序同动作 ⇒ 同签名去重强化（不误铸新技能）');
  assert.equal(store.get(v2.muscleEntryId!)!.rehearsalPassCount, 2, '强化计数延续');
});


// ─── M-5（ΑΩ-R20）：排练门禁登记与引擎侧持久 MuscleMemoryStore 归一 ───

const r20Scene = [{ label: 'OK', bbox: { x0: 0.4, y0: 0.4, x1: 0.6, y1: 0.6 } }];

test('M-5g: 排练通过 ⇒ 引擎侧共享持久 store 可见（无第二份会话级账）', () => {
  const g1 = new MacroRehearsalGate();
  const g2 = new MacroRehearsalGate();
  const v = g1.gate({ reliability: 0.4, steps: [click(0.5, 0.5)], scene: r20Scene });
  assert.equal(v.verdict, 'passed', `应排练通过：${v.note}`);
  assert.ok(v.muscleEntryId, '排练通过 ⇒ 登记面在场');
  // 归一铁证一：门禁实例间同账本（缺省构造不再各自造第二份存储）
  assert.equal(g2.registeredEntries(), 1, '另一门禁实例同账可见（不复制第二份存储）');
  // 归一铁证二：memory.ts 的引擎侧共享单例直接可查（登记/查询同源）
  const entry = sharedMuscleMemoryStore.get(v.muscleEntryId!);
  assert.ok(entry, '登记在引擎侧 sharedMuscleMemoryStore 直接可查');
  assert.equal(entry!.rehearsalPassCount, 1, '排练计数起步 = 1（可靠度计数不动）');
});

test('M-5h: 排练登记跨会话存活（落盘 → 新 store 载入 ⇒ 仍在且计数延续）', () => {
  const dir = mkdtempSync(join(tmpdir(), 'w4macro-r20-'));
  try {
    const persistent = new MuscleMemoryStore();
    persistent.configure(join(dir, 'muscle.json'));
    const gate = new MacroRehearsalGate(persistent);
    const v = gate.gate({
      reliability: 0.4, steps: [click(0.5, 0.5)], scene: r20Scene, trigger: '跨会话排练',
    });
    assert.equal(v.verdict, 'passed', `应排练通过：${v.note}`);
    // 新会话：全新 store 同路径载入（引擎侧 configure+load 生命周期；防御式恢复）
    const nextSession = new MuscleMemoryStore();
    nextSession.configure(join(dir, 'muscle.json'));
    assert.equal(nextSession.load(), 1, '登记跨会话恢复（防御式载入不连坐）');
    assert.ok(nextSession.get(v.muscleEntryId!), '排练登记新会话仍在');
    // 同签名再排练 ⇒ 去重强化（计数延续而非重铸新条目）
    const gate2 = new MacroRehearsalGate(nextSession);
    const v2 = gate2.gate({
      reliability: 0.4, steps: [click(0.5, 0.5)], scene: r20Scene, trigger: '跨会话排练',
    });
    assert.equal(v2.muscleEntryId, v.muscleEntryId, '同签名去重 —— 恢复后的条目被强化');
    assert.equal(nextSession.get(v.muscleEntryId!)!.rehearsalPassCount, 2, '排练计数跨会话延续');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('M-5i: 两处计数同源 —— 门禁登记与引擎侧宿主重放回写同账互见', () => {
  const store = new MuscleMemoryStore();
  const gate = new MacroRehearsalGate(store);
  const v = gate.gate({ reliability: 0.4, steps: [click(0.5, 0.5)], scene: r20Scene });
  assert.equal(v.verdict, 'passed', `应排练通过：${v.note}`);
  const id = v.muscleEntryId!;
  assert.equal(muscleReliability(store.get(id)!), 0.5, '零宿主重放 = Laplace 先验 0.5');
  // 引擎侧同账本回写宿主重放结局（可靠度唯一事实源）
  assert.ok(store.recordHostReplay(id, true), '回写命中门禁登记的同一条目');
  assert.ok(store.recordHostReplay(id, true));
  const after = store.get(id)!;
  assert.equal(after.hostReplayCount, 2);
  assert.equal(muscleReliability(after), (2 + 1) / (2 + 2), '宿主重放计数同账积累 —— 不再恒卡 0.5');
  assert.equal(gate.registeredEntries(), 1, '回写不铸新条目（改一处另一处可见 —— 同一存储）');
});

/** 造纯 string 洞模板：坐标同值（常量槽）+ 仅 text 异 ⇒ 唯一洞是文本 */
function distillTextHoleTemplate(): number {
  skillLibrary.induce('搜索甲', [click(0.5, 0.5), typeStep('alice')]);
  skillLibrary.induce('搜索乙', [click(0.5, 0.5), typeStep('bob')]);
  const { created } = skillLibrary.distillTemplates();
  assert.ok(created.length >= 1, `纯文本洞蒸馏应产模板，实际 ${created.length}`);
  const tpl = created.find(t => t.steps.some(st => Object.values(st.args).some(v => (v as any)?.kind === 'hole' && (v as any)?.type === 'string')));
  assert.ok(tpl, '存在 string 洞模板');
  return tpl.id;
}

// ─── M-7：G3 契约（digest 两 API + 休眠段） ───

test('M-7a: listSkillDigests —— G3 契约结构逐字对齐（skillId:string / stepsDigest:Array<Record<string,number>> / reliability:number）', () => {
  const a = skillLibrary.induce('打开甲', [click(0.25, 0.25)])!;
  skillLibrary.induce('打开乙', [click(0.75, 0.75)])!;
  const digests = skillLibrary.listSkillDigests();
  assert.equal(digests.length, 2);
  for (const d of digests) {
    assert.equal(typeof d.skillId, 'string', 'skillId 是 string（契约字面）');
    assert.equal(typeof d.sceneFingerprint, 'string');
    assert.ok(Array.isArray(d.stepsDigest));
    assert.equal(d.stepsDigest.length, 1);
    const step = d.stepsDigest[0];
    assert.equal(typeof step, 'object');
    assert.equal(Object.keys(step).length, 1, '每步一个 { 工具名: args哈希 }');
    const [tool, hash] = Object.entries(step)[0];
    assert.equal(tool, 'click_mouse');
    assert.equal(typeof hash, 'number', '哈希是 number（契约字面）');
    assert.ok(Number.isFinite(hash) && hash >= 0);
    assert.equal(typeof d.reliability, 'number');
    assert.ok(d.reliability > 0 && d.reliability <= 1);
  }
  // 确定性 + 区分度：同 args 同哈希、异 args 异哈希
  const [d1, d2] = digests;
  const h = (d: typeof d1) => Object.values(d.stepsDigest[0])[0];
  assert.notEqual(h(d1), h(d2), '不同坐标 ⇒ 不同摘要哈希');
  const again = skillLibrary.listSkillDigests();
  assert.equal(h(again.find(x => x.skillId === d1.skillId)!), h(d1), '纯确定性：同库同摘要');
  // skillId 与库内技能名对齐（人类可读标识）
  assert.ok(digests.some(x => x.skillId === a.name));
});

test('M-7b: addDormantSkill —— 合法登记 / 幂等拒绝 / 脏输入拒绝', () => {
  const ok = skillLibrary.addDormantSkill({
    skillId: 'node-b#skill-7', sceneFingerprint: 'ab'.repeat(8),
    stepsDigest: [{ click_mouse: 12345 }], reliability: 0.6, origin: 'federation/swarm-b',
  });
  assert.equal(ok, true);
  assert.equal(skillLibrary.addDormantSkill({
    skillId: 'node-b#skill-7', sceneFingerprint: '', stepsDigest: [], reliability: 0.5, origin: 'x',
  }), false, '同 skillId 幂等拒绝');
  assert.equal(skillLibrary.addDormantSkill({
    skillId: '', sceneFingerprint: '', stepsDigest: [{ a: 1 }], reliability: 0.5, origin: 'x',
  }), false, '空 skillId 拒绝');
  assert.equal(skillLibrary.addDormantSkill({
    skillId: 'x1', sceneFingerprint: '', stepsDigest: [], reliability: 0.5, origin: 'x',
  }), false, '空 stepsDigest 拒绝');
  assert.equal(skillLibrary.addDormantSkill({
    skillId: 'x2', sceneFingerprint: '', stepsDigest: [{ a: 'not-number' as unknown as number }], reliability: 0.5, origin: 'x',
  }), false, 'stepsDigest 值非 number 拒绝');
  assert.equal(skillLibrary.addDormantSkill({
    skillId: 'x3', sceneFingerprint: '', stepsDigest: [{ a: 1 }], reliability: 1.5, origin: 'x',
  }), false, 'reliability 越域拒绝');
  assert.equal(skillLibrary.listDormantSkills().length, 1);
});

test('M-7c: 休眠段容量驱逐（FIFO）+ 休眠不入 match 主池', () => {
  for (let i = 0; i < 33; i++) {
    skillLibrary.addDormantSkill({
      skillId: `d-${i}`, sceneFingerprint: '', stepsDigest: [{ click_mouse: i }],
      reliability: 0.5, origin: 'bench',
    });
  }
  const dormant = skillLibrary.listDormantSkills();
  assert.equal(dormant.length, 32, '容量 32');
  assert.equal(dormant[0].skillId, 'd-1', '最老（d-0）被 FIFO 驱逐');
  // 休眠隔离：外来摘要不污染本机召回
  const hits = skillLibrary.match('click_mouse 打开', undefined, 3);
  assert.equal(hits.length, 0, '休眠技能不进 match 主池（外来未验证 —— 诚实隔离）');
});

// ─── M-9：runtime 决策面（case 'macro' + recall_skill 升级） ───

/** system 键鼠 monkey-patch（w3wire 注入风格） */
const patchSystem = installPatch<Partial<Record<'clickMouse' | 'dragMouse' | 'typeText' | 'scroll' | 'pressHotkey' | 'getScreenSize', unknown>>>;

/** 假世界快照（800×600，两元素 —— 重锚定的当前帧证据） */
function fakeSnapshot(): WorldSnapshot {
  return {
    takenAt: 1, width: 800, height: 600,
    dhash: 'ab'.repeat(32),
    elements: [
      {
        label: 'Open Settings', role: 'button',
        bbox: { x0: 160, y0: 160, x1: 320, y1: 240 }, // 归一 (0.2,0.2)-(0.4,0.4)
        center: { x: 240, y: 200 },
        confidence: 0.9, source: 'vlm', interactive: true,
      },
      {
        label: 'Search Box', role: 'input',
        bbox: { x0: 520, y0: 480, x1: 680, y1: 540 },
        center: { x: 600, y: 510 },
        confidence: 0.8, source: 'vlm', interactive: true,
      },
    ],
    textDigest: 'Open Settings Search Box',
    popups: [], focusedRegion: null, sceneLabel: '', degraded: [],
  } as unknown as WorldSnapshot;
}

const baseRuntimeDeps = (snapRef: { current: WorldSnapshot | null }): RuntimeDeps => ({
  capture: async () => Buffer.from('fake-frame'),
  imageSize: async () => ({ width: 800, height: 600 }),
  dhashOf: async () => 'cd'.repeat(32), // 抽查证据：与快照 dhash 全异 ⇒ changed=true
  readWords: async () => [],
  groundVlm: async () => [],
  lastSnapshotRef: snapRef,
  now: () => 1000,
  sleep: async () => { /* 零真睡 */ },
});

const mkAction = (kind: string, payload?: Record<string, unknown>): PolicyAction => ({
  kind: kind as PolicyAction['kind'],
  ...(payload ? { payload } : {}),
  rationale: 'w4 测试', expectedEffect: 'w4 测试', utility: 0.5, riskTier: 'benign',
});

test('M-9a: case macro —— 重锚定点击按当前帧元素重解算（像素换算链取证）+ 轨迹摘要入 note', async () => {
  const s = skillLibrary.induce('打开设置', [
    click(0.05, 0.05, { target_description: 'Open Settings' }), // 原坐标已漂移
    typeStep('hello'),
  ])!;
  const snapRef = { current: fakeSnapshot() };
  const clicks: Array<{ x: number; y: number }> = [];
  const typed: string[] = [];
  const restore = patchSystem({
    getScreenSize: async () => ({ width: 1920, height: 1080 }),
    clickMouse: async (x: number, y: number) => { clicks.push({ x, y }); },
    typeText: async (t: string) => { typed.push(t); },
  });
  try {
    const execute = createExecute({
      ...baseRuntimeDeps(snapRef),
      spec: { goal: '打开设置', successCriteria: [] } as never,
    });
    const out = await execute(mkAction('macro', { skillId: s.id }) as never);
    assert.equal(out.outcome, 'progress', `宏应进展：${out.note}`);
    assert.equal(clicks.length, 1);
    // 重锚定到元素中心 (0.3, 0.333) ⇒ 像素 (576, 360) —— 归一化换算链取证
    assert.equal(clicks[0].x, 576, `x = 0.3*1920，实际 ${clicks[0].x}`);
    assert.equal(clicks[0].y, Math.round((200 / 600) * 1080), `y = 快照中心归一 × 1080，实际 ${clicks[0].y}`);
    assert.deepEqual(typed, ['hello']);
    assert.ok(out.note!.includes('宏执行'), 'note 含宏执行轨迹摘要');
    assert.ok(out.note!.includes('重锚定') || out.note!.includes('执行 2/2'), '轨迹含重锚定/步数证据');
    assert.equal(out.physicalDispatches, 2, '宏链的真实物理派发次数必须回传，不能从轨迹消失');
    assert.ok(out.verification && out.verification.degraded.length === 0, '无降级');
  } finally {
    restore();
  }
});

test('M-9a-click-semantics: case macro —— 双击、右键与修饰键保真到 system.clickMouse', async () => {
  const s = skillLibrary.induce('修饰右键双击打开项目', [
    click(0.05, 0.05, {
      target_description: 'Open Settings', click_count: 2, button: 'right',
      modifiers: ['control', 'SHIFT', 'control'],
    }),
  ])!;
  const calls: unknown[][] = [];
  const restore = patchSystem({
    getScreenSize: async () => ({ width: 1920, height: 1080 }),
    clickMouse: async (...args: unknown[]) => { calls.push(args); },
  });
  try {
    const execute = createExecute({
      ...baseRuntimeDeps({ current: fakeSnapshot() }),
      spec: { goal: '修饰右键双击打开项目', successCriteria: [] } as never,
    });
    const out = await execute(mkAction('macro', { skillId: s.id }) as never);
    assert.equal(out.outcome, 'progress', `点击语义宏应进展：${out.note}`);
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].slice(0, 6), [
      576, 360, 'right', 2, ['ctrl', 'shift'], { width: 1920, height: 1080 },
    ]);
    assert.equal(typeof calls[0][6], 'function', '保留语义新鲜度守卫');
    assert.equal(out.verification?.degraded.length, 0);
  } finally {
    restore();
  }
});

test('M-9a-click-defaults: case macro —— 省略点击语义保持左键单击无修饰键', async () => {
  const s = skillLibrary.induce('普通单击打开设置', [
    click(0.05, 0.05, { target_description: 'Open Settings' }),
  ])!;
  const calls: unknown[][] = [];
  const restore = patchSystem({
    getScreenSize: async () => ({ width: 1920, height: 1080 }),
    clickMouse: async (...args: unknown[]) => { calls.push(args); },
  });
  try {
    const execute = createExecute({
      ...baseRuntimeDeps({ current: fakeSnapshot() }),
      spec: { goal: '普通单击打开设置', successCriteria: [] } as never,
    });
    const out = await execute(mkAction('macro', { skillId: s.id }) as never);
    assert.equal(out.outcome, 'progress', `普通点击宏应进展：${out.note}`);
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].slice(0, 6), [
      576, 360, 'left', 1, undefined, { width: 1920, height: 1080 },
    ]);
  } finally {
    restore();
  }
});

test('M-9a-click-edge: case macro —— 重锚定到 (1,1) 时派发最后物理像素', async () => {
  const snap = fakeSnapshot();
  snap.elements = [{
    label: 'Edge', role: 'button',
    bbox: { x0: snap.width, y0: snap.height, x1: snap.width, y1: snap.height },
    center: { x: snap.width, y: snap.height },
    confidence: 0.99, source: 'vlm', interactive: true,
  }] as never;
  const s = skillLibrary.induce('边缘点击宏', [click(1, 1, { target_description: 'Edge' })])!;
  const calls: Array<[number, number]> = [];
  const restore = patchSystem({
    getScreenSize: async () => ({ width: 1920, height: 1080 }),
    clickMouse: async (x: number, y: number) => { calls.push([x, y]); },
  });
  try {
    const execute = createExecute({
      ...baseRuntimeDeps({ current: snap }),
      spec: { goal: '边缘点击宏', successCriteria: [] } as never,
    });
    const out = await execute(mkAction('macro', { skillId: s.id }) as never);
    assert.equal(out.outcome, 'progress', `边缘宏应进展：${out.note}`);
    assert.deepEqual(calls, [[1919, 1079]]);
  } finally {
    restore();
  }
});

test('M-9a-click-invalid: case macro —— 非法 button/click_count/modifiers 零物理派发', async () => {
  const cases: Array<{ name: string; args: Record<string, unknown> }> = [
    { name: 'button 大小写', args: { button: 'RIGHT' } },
    { name: 'button null', args: { button: null } },
    { name: 'click_count 零', args: { click_count: 0 } },
    { name: 'click_count 字符串', args: { click_count: '2' } },
    { name: 'click_count 浮点', args: { click_count: 1.5 } },
    { name: 'modifiers 非数组', args: { modifiers: 'shift' } },
    { name: 'modifiers 混合项', args: { modifiers: ['ctrl', 5] } },
    { name: 'modifiers 未知键', args: { modifiers: ['ctrl', 'hyper'] } },
  ];
  let calls = 0;
  const restore = patchSystem({
    getScreenSize: async () => ({ width: 1920, height: 1080 }),
    clickMouse: async () => { calls++; },
  });
  try {
    for (const [i, item] of cases.entries()) {
      const s = skillLibrary.induce(`非法点击语义 ${i} ${item.name}`, [
        click(0.05, 0.05, { target_description: 'Open Settings', ...item.args }),
      ])!;
      const execute = createExecute({
        ...baseRuntimeDeps({ current: fakeSnapshot() }),
        spec: { goal: item.name, successCriteria: [] } as never,
      });
      const out = await execute(mkAction('macro', { skillId: s.id }) as never);
      assert.equal(out.outcome, 'no_effect', `${item.name} 不得伪报进展：${out.note}`);
      assert.equal(calls, 0, `${item.name} 必须零物理派发`);
      assert.match(out.note ?? '', /派发失败 1/, `${item.name} 应诚实记录步骤失败`);
    }
  } finally {
    restore();
  }
});

test('M-9a-nonpointer-semantics: case macro —— type/scroll/hotkey 合法参数与缺席默认保真', async () => {
  const s = skillLibrary.induce('合法非指针宏参数', [
    { tool: 'type_text', args: { text: 'replace', clearFirst: true } },
    { tool: 'scroll_page', args: { direction: 'left', amount: 7 } },
    { tool: 'press_hotkey', args: { keys: ['ctrl', 's'] } },
    { tool: 'type_text', args: { text: 'append' } },
    { tool: 'type_text', args: { text: 'keep', clearFirst: false } },
    { tool: 'scroll_page', args: {} },
    { tool: 'scroll_page', args: { direction: 'up', amount: 0.5 } },
    { tool: 'scroll_page', args: { direction: 'right', amount: 10_000 } },
    { tool: 'press_hotkey', args: { keys: ['ctrl', 'a', 'b', 'c', 'd', 'e', 'f', 'g'] } },
  ])!;
  const typed: unknown[][] = [];
  const scrolled: unknown[][] = [];
  const hotkeys: unknown[][] = [];
  const restore = patchSystem({
    typeText: async (...args: unknown[]) => { typed.push(args); },
    scroll: async (...args: unknown[]) => { scrolled.push(args); },
    pressHotkey: async (...args: unknown[]) => { hotkeys.push(args); },
  });
  try {
    const execute = createExecute({
      ...baseRuntimeDeps({ current: fakeSnapshot() }),
      spec: { goal: '合法非指针宏参数', successCriteria: [] } as never,
    });
    const out = await execute(mkAction('macro', { skillId: s.id }) as never);
    assert.equal(out.outcome, 'progress', `合法非指针宏应进展：${out.note}`);
    assert.deepEqual(typed.map(args => args.slice(0, 2)), [['replace', true], ['append', false], ['keep', false]]);
    assert.deepEqual(scrolled.map(args => args.slice(0, 2)), [
      ['left', 7], ['down', 5], ['up', 0.5], ['right', 10_000],
    ]);
    assert.deepEqual(hotkeys.map(args => args[0]), [
      ['ctrl', 's'], ['ctrl', 'a', 'b', 'c', 'd', 'e', 'f', 'g'],
    ]);
    for (const args of [...typed, ...scrolled, ...hotkeys]) {
      assert.equal(typeof args[args.length - 1], 'function', '保留语义新鲜度守卫');
    }
  } finally {
    restore();
  }
});

test('M-9a-nonpointer-invalid: case macro —— 非法 type/scroll/hotkey 参数零物理派发', async () => {
  const cases: Array<{ name: string; step: SkillStep }> = [
    { name: 'clearFirst 字符串', step: { tool: 'type_text', args: { text: 'hello', clearFirst: 'true' } } },
    { name: 'clearFirst null', step: { tool: 'type_text', args: { text: 'hello', clearFirst: null } } },
    { name: 'clearFirst 数字', step: { tool: 'type_text', args: { text: 'hello', clearFirst: 1 } } },
    { name: 'scroll 方向大小写', step: { tool: 'scroll_page', args: { direction: 'UP' } } },
    { name: 'scroll 方向原型链', step: { tool: 'scroll_page', args: { direction: 'toString' } } },
    { name: 'scroll 方向 null', step: { tool: 'scroll_page', args: { direction: null } } },
    { name: 'scroll 数量零', step: { tool: 'scroll_page', args: { direction: 'down', amount: 0 } } },
    { name: 'scroll 数量负值', step: { tool: 'scroll_page', args: { direction: 'down', amount: -1 } } },
    { name: 'scroll 数量 NaN', step: { tool: 'scroll_page', args: { direction: 'down', amount: NaN } } },
    { name: 'scroll 数量 Infinity', step: { tool: 'scroll_page', args: { direction: 'down', amount: Infinity } } },
    { name: 'scroll 数量字符串', step: { tool: 'scroll_page', args: { direction: 'down', amount: '3' } } },
    { name: 'scroll 数量超上限', step: { tool: 'scroll_page', args: { direction: 'down', amount: 10_001 } } },
    { name: 'hotkey 混合项', step: { tool: 'press_hotkey', args: { keys: ['ctrl', 5] } } },
    { name: 'hotkey 空白项', step: { tool: 'press_hotkey', args: { keys: ['ctrl', ' '] } } },
    { name: 'hotkey 非数组', step: { tool: 'press_hotkey', args: { keys: 'ctrl' } } },
    { name: 'hotkey 超键数', step: { tool: 'press_hotkey', args: { keys: ['ctrl', 'a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'] } } },
  ];
  const calls: string[] = [];
  const failures: string[] = [];
  const restore = patchSystem({
    typeText: async () => { calls.push('typeText'); },
    scroll: async (...args: unknown[]) => { calls.push(`scroll:${String(args[0])}`); },
    pressHotkey: async (...args: unknown[]) => { calls.push(`pressHotkey:${JSON.stringify(args[0])}`); },
  });
  try {
    for (const [i, item] of cases.entries()) {
      const before = calls.length;
      const s = skillLibrary.induce(`非法非指针语义 ${i} ${item.name}`, [item.step])!;
      const execute = createExecute({
        ...baseRuntimeDeps({ current: fakeSnapshot() }),
        spec: { goal: item.name, successCriteria: [] } as never,
      });
      const out = await execute(mkAction('macro', { skillId: s.id }) as never);
      if (out.outcome !== 'no_effect') failures.push(`${item.name}: outcome=${out.outcome}`);
      const actualCalls = calls.slice(before);
      if (actualCalls.length > 0) failures.push(`${item.name}: calls=${actualCalls.join(',')}`);
      if (!/派发失败 1/.test(out.note ?? '')) failures.push(`${item.name}: note=${out.note}`);
    }
    assert.deepEqual(failures, [], '所有非法非指针参数都必须零物理派发且诚实失败');
  } finally {
    restore();
  }
});

test('D-G181：宏首步派发前世界变化 ⇒ 零物理派发', async () => {
  const s = skillLibrary.induce('动态宏首步', [click(0.05, 0.05, { target_description: 'Open Settings' }), typeStep('hello')])!;
  const snapRef = { current: fakeSnapshot() };
  const clicks: Array<{ x: number; y: number }> = [];
  const typed: string[] = [];
  const restore = patchSystem({
    getScreenSize: async () => ({ width: 1920, height: 1080 }),
    clickMouse: async (x: number, y: number) => { clicks.push({ x, y }); },
    typeText: async (t: string) => { typed.push(t); },
  });
  try {
    const execute = createExecute({
      ...baseRuntimeDeps(snapRef),
      preDispatchFrameHash: async () => 'ff' + 'ab'.repeat(31),
      spec: { goal: '动态宏', successCriteria: [] } as never,
    });
    const out = await execute(mkAction('macro', { skillId: s.id }) as never);
    assert.equal(out.outcome, 'no_effect');
    assert.deepEqual(clicks, []);
    assert.deepEqual(typed, []);
    assert.equal(out.dispatchFreshness, 'stale', '宏首步零物理效果时交自动环重规划');
    assert.match(out.note ?? '', /新鲜度|画面已变化/);
  } finally {
    restore();
  }
});

test('D-G181：宏步间建立新基线，后续步骤变化时停链', async () => {
  const s = skillLibrary.induce('动态宏第二步', [click(0.05, 0.05, { target_description: 'Open Settings' }), typeStep('hello')])!;
  const snapRef = { current: fakeSnapshot() };
  const baseline = 'ab'.repeat(32);
  const hashes = [baseline, baseline, 'ff' + 'ab'.repeat(31)];
  let freshnessCalls = 0;
  const clicks: Array<{ x: number; y: number }> = [];
  const typed: string[] = [];
  const restore = patchSystem({
    getScreenSize: async () => ({ width: 1920, height: 1080 }),
    clickMouse: async (x: number, y: number) => { clicks.push({ x, y }); },
    typeText: async (t: string) => { typed.push(t); },
  });
  try {
    const execute = createExecute({
      ...baseRuntimeDeps(snapRef),
      preDispatchFrameHash: async () => hashes[Math.min(freshnessCalls++, hashes.length - 1)],
      spec: { goal: '动态宏', successCriteria: [] } as never,
    });
    const out = await execute(mkAction('macro', { skillId: s.id }) as never);
    assert.equal(freshnessCalls, 3, '首步前、首步后、第二步前均须取证');
    assert.equal(clicks.length, 1);
    assert.deepEqual(typed, []);
    assert.equal(out.outcome, 'no_effect');
    assert.equal(out.dispatchFreshness, undefined, '宏已有前序物理效果，不得伪报整链零派发');
    assert.match(out.note ?? '', /新鲜度|画面已变化/);
  } finally {
    restore();
  }
});

test('M-9a-drag: case macro —— REPLAYABLE drag 双端重锚后经 system.dragMouse 恰好派发一次', async () => {
  const s = skillLibrary.induce('拖动到搜索框', [{
    tool: 'drag_mouse',
    args: {
      startX: 0.3, startY: 0.3, endX: 0.95, endY: 0.95,
      target_description: 'Search Box', modifiers: ['shift'],
    },
  }])!;
  const snapRef = { current: fakeSnapshot() };
  const drags: Array<{ start: { x: number; y: number }; end: { x: number; y: number }; modifiers: unknown; size: unknown; guard: unknown }> = [];
  const restore = patchSystem({
    getScreenSize: async () => ({ width: 1920, height: 1080 }),
    dragMouse: async (start: { x: number; y: number }, end: { x: number; y: number }, modifiers: unknown, size: unknown, guard: unknown) => {
      drags.push({ start, end, modifiers, size, guard });
    },
  });
  const attemptsBefore = skillLibrary.get(s.id)!.attemptCount;
  try {
    const execute = createExecute({
      ...baseRuntimeDeps(snapRef),
      spec: { goal: '拖动到搜索框', successCriteria: [] } as never,
    });
    const out = await execute(mkAction('macro', { skillId: s.id }) as never);
    assert.equal(out.outcome, 'progress', `拖拽宏应进展：${out.note}`);
    assert.equal(drags.length, 1);
    assert.deepEqual(drags[0].start, { x: 576, y: 360 });
    assert.deepEqual(drags[0].end, { x: 1440, y: 918 });
    assert.deepEqual(drags[0].modifiers, ['shift'], '宏步修饰键原样透传物理拖拽');
    assert.deepEqual(drags[0].size, { width: 1920, height: 1080 });
    assert.equal(typeof drags[0].guard, 'function', '派发保留语义新鲜度守卫');
    assert.equal(out.verification?.degraded.length, 0);
    assert.equal(skillLibrary.get(s.id)!.attemptCount, attemptsBefore + 1, '成功执行回写技能账本');
  } finally {
    restore();
  }
});

test('M-9a-drag-stale: 拖拽宏首步世界变化 ⇒ system.dragMouse 零派发并诚实停链', async () => {
  const s = skillLibrary.induce('动态拖动', [{
    tool: 'drag_mouse',
    args: {
      startX: 0.3, startY: 0.3, endX: 0.95, endY: 0.95,
      target_description: 'Search Box',
    },
  }])!;
  let drags = 0;
  const restore = patchSystem({
    getScreenSize: async () => ({ width: 1920, height: 1080 }),
    dragMouse: async () => { drags++; },
  });
  try {
    const execute = createExecute({
      ...baseRuntimeDeps({ current: fakeSnapshot() }),
      preDispatchFrameHash: async () => 'ff' + 'ab'.repeat(31),
      spec: { goal: '动态拖动', successCriteria: [] } as never,
    });
    const out = await execute(mkAction('macro', { skillId: s.id }) as never);
    assert.equal(out.outcome, 'no_effect');
    assert.equal(drags, 0);
    assert.equal(out.dispatchFreshness, 'stale');
    assert.match(out.note ?? '', /新鲜度|画面已变化/);
  } finally {
    restore();
  }
});

test('M-9a-drag-label: 宏步屏读标签取拖拽终点，不借用起点或主屏外元素', () => {
  const snap = fakeSnapshot();
  const label = macroStepPointLabel('drag_mouse', {
    startX: 0.05, startY: 0.05, endX: 0.75, endY: 0.85,
  }, snap);
  assert.equal(label, 'Search Box');
});

test('M-9b: case macro —— payload 缺席宏定位 ⇒ no_effect；未知技能 ⇒ 诚实失败', async () => {
  const snapRef = { current: fakeSnapshot() };
  const execute = createExecute({
    ...baseRuntimeDeps(snapRef),
    spec: { goal: 'g', successCriteria: [] } as never,
  });
  const noTarget = await execute(mkAction('macro', {}) as never);
  assert.equal(noTarget.outcome, 'no_effect');
  assert.ok(noTarget.note!.includes('缺席宏定位'));
  const ghost = await execute(mkAction('macro', { skillId: 424242 }) as never);
  assert.equal(ghost.outcome, 'no_effect');
  assert.ok(ghost.note!.includes('宏解析失败'), `note=${ghost.note}`);
});

test('M-9c: recall_skill 升级 —— 命中即经宏执行器落地（派发计数 > 0 + 轨迹摘要）；无匹配 ⇒ no_effect（回归）', async () => {
  skillLibrary.induce('打开设置并搜索', [click(0.05, 0.05, { target_description: 'Open Settings' })])!;
  const snapRef = { current: fakeSnapshot() };
  const clicks: Array<{ x: number; y: number }> = [];
  const restore = patchSystem({
    getScreenSize: async () => ({ width: 1920, height: 1080 }),
    clickMouse: async (x: number, y: number) => { clicks.push({ x, y }); },
    typeText: async () => { /* 不应到达 */ },
  });
  try {
    const execute = createExecute({
      ...baseRuntimeDeps(snapRef),
      spec: { goal: '打开设置并搜索', successCriteria: [] } as never,
    });
    const out = await execute(mkAction('recall_skill') as never);
    assert.equal(out.outcome, 'progress', `recall_skill 应执行宏：${out.note}`);
    assert.equal(clicks.length, 1, '召回即落地（不再只报到达）');
    assert.ok(out.note!.includes('宏执行'), 'note 携宏轨迹摘要');
  } finally {
    restore();
  }
  // 无匹配 ⇒ no_effect（既有语义零回归）
  skillLibrary.reset();
  const snapRef2 = { current: fakeSnapshot() };
  const execute2 = createExecute({
    ...baseRuntimeDeps(snapRef2),
    spec: { goal: '完全不相关的目标', successCriteria: [] } as never,
  });
  const miss = await execute2(mkAction('recall_skill') as never);
  assert.equal(miss.outcome, 'no_effect');
  assert.ok(miss.note!.includes('无匹配'));
});

test('M-9d: macro 可靠度回写闭环 —— 执行后技能账本 attemptCount+1', async () => {
  const s = skillLibrary.induce('回写闭环', [click(0.05, 0.05, { target_description: 'Open Settings' })])!;
  const before = skillLibrary.get(s.id)!.attemptCount;
  const snapRef = { current: fakeSnapshot() };
  const restore = patchSystem({
    getScreenSize: async () => ({ width: 1920, height: 1080 }),
    clickMouse: async () => { /* 记账即可 */ },
    typeText: async () => { /* noop */ },
  });
  try {
    const execute = createExecute({
      ...baseRuntimeDeps(snapRef),
      spec: { goal: 'g', successCriteria: [] } as never,
    });
    await execute(mkAction('macro', { skillId: s.id }) as never);
    assert.equal(skillLibrary.get(s.id)!.attemptCount, before + 1, '宏执行回写技能账本');
  } finally {
    restore();
  }
});

// Δ 纪元（敏感焦点标记 · 宏步面）：宏步点击落点按 args.target_description 凭据
// 语义标记敏感（手工 clickMouse focusRegisterStage 同律）—— 标记 feed ΠΑΝ-56
// 宏步 type 闸的焦点通道：此前宏步点击恒 sensitive=false，纯宏会话焦点通道
// 结构性死亡（点密码框后 type 步照常上屏）。
test('M-9e: Δ 敏感焦点标记 —— 宏步点击凭据落点标记敏感，后续 type 步被 ΠΑΝ-56 焦点通道拦截', async () => {
  focusTracker.clear();
  const credSnap: WorldSnapshot = {
    ...fakeSnapshot(),
    elements: [
      {
        label: '密码输入框', role: 'input',
        bbox: { x0: 520, y0: 480, x1: 680, y1: 540 },
        center: { x: 600, y: 510 },
        confidence: 0.9, source: 'vlm', interactive: true,
      },
    ],
    textDigest: '密码输入框',
  } as unknown as WorldSnapshot;
  const s = skillLibrary.induce('登录', [
    click(0.05, 0.05, { target_description: '密码输入框' }),
    typeStep('hello'),
  ])!;
  const clicks: Array<{ x: number; y: number }> = [];
  const typed: string[] = [];
  const restore = patchSystem({
    getScreenSize: async () => ({ width: 1920, height: 1080 }),
    clickMouse: async (x: number, y: number) => { clicks.push({ x, y }); },
    typeText: async (t: string) => { typed.push(t); },
  });
  try {
    const execute = createExecute({
      ...baseRuntimeDeps({ current: credSnap }),
      focus: createExecFocusSource(),
      spec: { goal: '登录', successCriteria: [] } as never,
    });
    const out = await execute(mkAction('macro', { skillId: s.id }) as never);
    assert.equal(clicks.length, 1, '点击步照常派发（标记是旁路不拦动作）');
    assert.equal(focusTracker.isSensitive(), true, '凭据语义宏步落点标记敏感');
    assert.deepEqual(typed, [], '后续 type 步被 ΠΑΝ-56 闸焦点通道拦截（凭据不代劳）');
    assert.ok(out.note!.includes('ΠΑΝ-56'), 'note 留痕安全闸拦截步数');
    // 对照：benign 目标宏步不标记，type 步照常（零回归）
    focusTracker.clear();
    const s2 = skillLibrary.induce('打开设置', [
      click(0.05, 0.05, { target_description: 'Open Settings' }),
      typeStep('hello'),
    ])!;
    const execute2 = createExecute({
      ...baseRuntimeDeps({ current: fakeSnapshot() }),
      focus: createExecFocusSource(),
      spec: { goal: '打开设置', successCriteria: [] } as never,
    });
    await execute2(mkAction('macro', { skillId: s2.id }) as never);
    assert.equal(focusTracker.isSensitive(), false, 'benign 宏步落点不标记敏感');
    assert.deepEqual(typed, ['hello'], 'benign 焦点上 type 步照常派发');
  } finally {
    restore();
    focusTracker.clear();
  }
});

test('M-9f: Δ 拖拽终点敏感标记 —— 凭据落点后续 type 步被 ΠΑΝ-56 焦点通道拦截', async () => {
  focusTracker.clear();
  const credSnap: WorldSnapshot = {
    ...fakeSnapshot(),
    elements: [
      fakeSnapshot().elements[0],
      {
        label: '密码输入框', role: 'input',
        bbox: { x0: 520, y0: 480, x1: 680, y1: 540 },
        center: { x: 600, y: 510 },
        confidence: 0.9, source: 'vlm', interactive: true,
      },
    ],
    textDigest: 'Open Settings 密码输入框',
  } as unknown as WorldSnapshot;
  const s = skillLibrary.induce('拖入凭据', [
    {
      tool: 'drag_mouse',
      args: {
        startX: 0.3, startY: 0.3, endX: 0.31, endY: 0.47,
        target_description: '密码输入框',
      },
    },
    typeStep('hello'),
  ])!;
  const drags: Array<{ end: { x: number; y: number } }> = [];
  const typed: string[] = [];
  const restore = patchSystem({
    getScreenSize: async () => ({ width: 1920, height: 1080 }),
    dragMouse: async (_start: { x: number; y: number }, end: { x: number; y: number }) => { drags.push({ end }); },
    typeText: async (t: string) => { typed.push(t); },
  });
  try {
    const execute = createExecute({
      ...baseRuntimeDeps({ current: credSnap }),
      focus: createExecFocusSource(),
      spec: { goal: '拖入凭据', successCriteria: [] } as never,
    });
    const out = await execute(mkAction('macro', { skillId: s.id }) as never);
    assert.equal(drags.length, 1, `拖拽本体照常派发：${out.note}`);
    assert.deepEqual(drags[0].end, { x: 1440, y: 918 }, '终点重锚到凭据元素中心');
    assert.equal(focusTracker.isSensitive(), true, '敏感语义落在拖拽终点');
    assert.deepEqual(typed, [], '凭据焦点阻止后续文本上屏');
    assert.match(out.note ?? '', /ΠΑΝ-56/);
  } finally {
    restore();
    focusTracker.clear();
  }
});

// ─── M-8：增量账本接线（createPerceive 消费链 + 总闸零回归） ───

async function grayPng(luma: number): Promise<Buffer> {
  return sharp({ create: { width: 400, height: 300, channels: 3, background: { r: luma, g: luma, b: luma } } })
    .png().toBuffer();
}

test('M-8a: 总闸缺省关 ⇒ 增量观察面零写入（零回归铁证）', async () => {
  assert.equal(kernelRegistry.getOrDefault('visualDiff.incremental', 0), 0, '缺省关');
  const png = await grayPng(96);
  const observer: { current: { verdict: unknown; delivery: unknown } | null } = { current: null };
  const perceive = createPerceive({
    capture: async () => png,
    imageSize: async () => ({ width: 400, height: 300 }),
    dhashOf: async () => 'ab'.repeat(32),
    readWords: async () => [],
    groundVlm: async () => [],
    now: () => 1000,
    incrementalObserver: observer as never,
  });
  await perceive();
  await perceive();
  assert.equal(observer.current, null, '开关关 ⇒ 观察面零写入 —— 感知行为与接线前一致');
});

test('M-8b: 总闸开 ⇒ ScreenStateLedger.ingest → deliverIncremental 消费链（首帧 keyframe / 同帧 silent）', async () => {
  // 测试内注册 + 开闸（w3incremental 同律；生产由 index.ts 铸入）
  kernelRegistry.register({ key: 'visualDiff.incremental', organ: 'perception', defaultValue: 0, min: 0, max: 1 });
  await kernelRegistry.set('visualDiff.incremental', 1);
  const png = await grayPng(96);
  const observer: { current: { verdict: { kind: string; generation: number }; delivery: unknown } | null } = { current: null };
  const frames = [png, png]; // 第二帧与首帧相同 ⇒ silent
  let i = 0;
  const perceive = createPerceive({
    capture: async () => frames[Math.min(i++, frames.length - 1)],
    imageSize: async () => ({ width: 400, height: 300 }),
    dhashOf: async () => 'ab'.repeat(32),
    readWords: async () => [],
    groundVlm: async () => [],
    now: () => 1000,
    incrementalObserver: observer as never,
  });
  const snap1 = await perceive();
  assert.ok(snap1, '主感知不受增量旁路影响');
  assert.ok(observer.current, '开关开 ⇒ 观察面收到判决');
  assert.equal(observer.current!.verdict.kind, 'keyframe', '账本冷启动 ⇒ 首帧关键帧');
  assert.equal(observer.current!.verdict.generation, 1);
  assert.equal(observer.current!.delivery, null, '附件服务缺席 ⇒ deliverIncremental null（诚实降级）');
  await perceive();
  assert.equal(observer.current!.verdict.kind, 'silent', '同帧再入账 ⇒ silent（免投递）');
});

// ─── M-6：工具升级（match_skill 模板段 + run_skill 门禁/轨迹） ───

const toolCfg = {
  enableApprovalGate: false, dangerPatterns: '', enableRiskGate: false, riskPatterns: '',
  maxTextLength: 1000, focusMaxAgeMs: 60_000, verifyActions: false, dryRun: false,
  enableInteractivityProbe: false, intentVerify: false, enableOcr: false, autoRemember: false,
  adaptiveSettle: false, actionSettleMs: 1, noopSimilarityThreshold: 0.97, regionVerifyRadius: 0.15,
  physicsRules: '', replayMaxSteps: 100, enableJournal: true, enableSkillLibrary: true,
  enableRecombination: false,
} as unknown as Config;

type Executable = { execute: (a: unknown) => Promise<string> };


test('M-6a: match_skill 附 matchTemplates 召回段（参数化模板并列呈现）', async () => {
  distillOneTemplate();
  const out = await (createMatchSkillTool(toolCfg) as Executable).execute({ query: '登录门户' });
  assert.ok(out.includes('[Parameterized templates'), `输出应含模板召回段：${out.slice(0, 400)}`);
  assert.ok(out.includes('template_id='));
  assert.ok(out.includes('holes='));
  // 字面量命中段保持既有形态（回归）
  assert.ok(out.includes('matching skill(s)'));
});

test('M-6b: match_skill 无模板 ⇒ 输出无模板段（零回归）', async () => {
  skillLibrary.induce('打开设置', [click(0.25, 0.25)])!;
  const out = await (createMatchSkillTool(toolCfg) as Executable).execute({ query: '打开设置' });
  assert.ok(out.includes('matching skill(s)'));
  assert.ok(!out.includes('[Parameterized templates'), '无模板 ⇒ 无模板段');
});

test('M-6c: run_skill 高可靠直放（回归）+ macro_trace 携门禁判词', async () => {
  let clicks = 0;
  const restore = patchSystem({
    getScreenSize: async () => ({ width: 1920, height: 1080 }),
    clickMouse: async () => { clicks++; },
    typeText: async () => { /* noop */ },
  });
  try {
    const s = skillLibrary.induce('打开设置', [click(0.25, 0.25)])!; // 1/1 ⇒ 0.667 过闸
    const out = await runJson(createRunSkillTool(toolCfg), { id: s.id, confirm: true });
    assert.equal(clicks, 1, '高可靠 ⇒ 免排练直放（既有行为零回归）');
    assert.equal(out.macro_trace.rehearsal_gate.verdict, 'not-required');
    assert.equal(out.macro_trace.source.kind, 'skill');
    assert.ok(['SUCCESS', 'SUCCESS_UNVERIFIED', 'PARTIAL_FAILURE'].includes(out.status));
  } finally {
    restore();
  }
});

test('M-6d: run_skill 低可靠 ⇒ 排练门禁拒绝（REHEARSAL_GATE_REJECTED，零派发）', async () => {
  let clicks = 0;
  const restore = patchSystem({
    getScreenSize: async () => ({ width: 1920, height: 1080 }),
    clickMouse: async () => { clicks++; },
    typeText: async () => { /* noop */ },
  });
  try {
    const s = induceLowReliability('屡败流程', [click(0.25, 0.25)]); // 0.4 < 0.5
    const out = await runJson(createRunSkillTool(toolCfg), { id: s.id, confirm: true });
    assert.equal(out.status, 'REHEARSAL_GATE_REJECTED');
    assert.equal(clicks, 0, '门禁拒绝 ⇒ 零派发');
    assert.equal(out.macro_trace.rehearsal_gate.verdict, 'degraded');
    assert.ok(out.next_step.includes('rehearsal gate'));
  } finally {
    restore();
  }
});

test('M-6e: run_skill 模板路径 —— 纯文本洞绑定成功 ⇒ 入闸必排练（门禁同律执法）', async () => {
  let typed: string[] = [];
  const restore = patchSystem({
    getScreenSize: async () => ({ width: 1920, height: 1080 }),
    clickMouse: async () => { /* noop */ },
    typeText: async (t: string) => { typed.push(t); },
  });
  try {
    const tplId = distillTextHoleTemplate();
    // 纯 string 洞 + text 参数 ⇒ 绑定成功（模板路径）⇒ 必排练 ⇒ 工具层无
    // 帧元素场景 ⇒ 诚实拒绝（诚实拒绝优于盲目派发 —— 集成阶段接场景源后放行）
    const out = await runJson(createRunSkillTool(toolCfg), { template_id: tplId, confirm: true, text: 'carol' });
    assert.equal(out.status, 'REHEARSAL_GATE_REJECTED');
    assert.equal(out.macro_trace.source.kind, 'template', '宏解析经模板路径（绑定成功才入闸）');
    assert.equal(out.macro_trace.rehearsal_gate.required, true, '模板产物恒必排练');
    assert.equal(typed.length, 0, '拒绝 ⇒ 零派发');
  } finally {
    restore();
  }
});

test('M-6f: run_skill 模板绑定失败 ⇒ 回退母体技能执行（W3-2 语义的工具面兑现）', async () => {
  let clicks = 0;
  const restore = patchSystem({
    getScreenSize: async () => ({ width: 1920, height: 1080 }),
    clickMouse: async () => { clicks++; },
    typeText: async () => { /* noop */ },
  });
  try {
    const tplId = distillOneTemplate();
    // 不给 text ⇒ string 洞绑定失败 ⇒ 回退母体字面量技能（1/1=0.667 过闸直放）
    const out = await runJson(createRunSkillTool(toolCfg), { template_id: tplId, confirm: true });
    assert.equal(out.macro_trace.source.kind, 'fallback-skill', '绑定失败回退母体技能');
    assert.ok(out.macro_trace.fallback_reason.includes('回退母体技能'));
    assert.ok(clicks >= 1, '回退链照常执行');
    assert.equal(out.macro_trace.rehearsal_gate.verdict, 'not-required', '母体可靠度过闸');
  } finally {
    restore();
  }
});

// ΝΩ-30 观测面的工具消费侧执法（#39「计算了却丢弃」）：producer 算出 unsupportedSteps
// 并立法「观测面：诚实归因」（macroRehearsal.ts:59-60），惟 run_skill 的 rehearsal_gate
// 机读面整体丢弃（全 src 零消费者）。本册钉死同值透传 + 诚实缺席两态。
test('M-6h: run_skill rehearsal_gate 透传 unsupportedSteps 观测面（ΝΩ-30 诚实归因，#39）', async () => {
  let clicks = 0;
  const restore = patchSystem({
    getScreenSize: async () => ({ width: 1920, height: 1080 }),
    clickMouse: async () => { clicks++; },
    typeText: async () => { /* noop */ },
  });
  try {
    // 词表外工具链（find_text / take_screenshot 无沙箱状态模型 ⇒ noop+unsupported_tool）
    const unsupportedSteps: SkillStep[] = [
      { tool: 'find_text', args: { query: 'x' } },
      { tool: 'take_screenshot', args: {} },
    ];
    // producer 同源交叉核对：同链直调门禁确算出 unsupportedSteps=2（ΝΩ-30g 同律）
    const direct = new MacroRehearsalGate().gate({ reliability: 0.4, steps: unsupportedSteps });
    assert.equal(direct.verdict, 'degraded', '全词表外 ⇒ 零证据诚实拒绝');
    assert.equal(direct.unsupportedSteps, 2, 'producer 观测面：词表外步数=2（ΝΩ-30 立法）');

    const s = induceLowReliability('词表外流程', unsupportedSteps); // 0.4 < 0.5 ⇒ 必排练
    const out = await runJson(createRunSkillTool(toolCfg), { id: s.id, confirm: true });
    assert.equal(out.status, 'REHEARSAL_GATE_REJECTED');
    assert.equal(clicks, 0, '门禁拒绝 ⇒ 零派发');
    const gate = out.macro_trace.rehearsal_gate;
    assert.equal(gate.verdict, 'degraded');
    // #39 修复面：unsupportedSteps 原样透传为机读键（此前整体丢弃，零引用）
    assert.equal(gate.unsupported_steps, 2, 'rehearsal_gate 机读面携 unsupported 步数（诚实归因第一候选）');
    assert.equal(gate.unsupported_steps, direct.unsupportedSteps, '同源同值透传，不重算不改值');

    // 诚实缺席：支持步链（unsupportedSteps=0 ⇒ undefined）⇒ 键整体缺席
    //（镜像兄弟 muscle_entry 条件展开 —— 不硬造 0 键，与 producer || undefined 同律）
    const s2 = induceLowReliability('支持步流程', [click(0.25, 0.25)]);
    const out2 = await runJson(createRunSkillTool(toolCfg), { id: s2.id, confirm: true });
    assert.equal(out2.status, 'REHEARSAL_GATE_REJECTED');
    assert.equal(out2.macro_trace.rehearsal_gate.verdict, 'degraded');
    assert.ok(!('unsupported_steps' in out2.macro_trace.rehearsal_gate), '零词表外步 ⇒ 诚实缺席');
  } finally {
    restore();
  }
});

// ─── ΝΩ-5：run_skill 的 approval_token 令牌通道（危险步重放的法律通道） ───

test('M-6g: run_skill 危险步 —— 新令牌透传过闸 + 步终 consume；无令牌诚实拒绝', async () => {
  resetApproval(); // 审批簿记隔离（本册 beforeEach 不含审批面）
  let clicks = 0;
  const restore = patchSystem({
    getScreenSize: async () => ({ width: 1920, height: 1080 }),
    clickMouse: async () => { clicks++; },
    typeText: async () => { /* noop */ },
  });
  const gatedCfg = {
    ...toolCfg, enableApprovalGate: true, dangerPatterns: 'send,发送',
    allowUnverifiedDangerous: true,
  } as unknown as Config;
  try {
    // 技能录制时携带旧令牌（一次性 + TTL ⇒ 重放时刻必失效 —— 旧缺陷：结构性永远失败）
    const s = skillLibrary.induce('发送周报', [
      click(0.5, 0.5, { target_description: '发送周报', approval_token: 'APR-STALE-RECORDED' }),
    ])!;
    // ① 无 approval_token 参数：steps 里的旧令牌失效 ⇒ 危险步诚实拒绝、零派发
    const denied = await runJson(createRunSkillTool(gatedCfg), { id: s.id, confirm: true });
    assert.equal(denied.status, 'PARTIAL_FAILURE');
    assert.equal(denied.state_anchor.steps_failed, 1);
    assert.ok(denied.execution_log.includes('token-not-granted-or-expired'), '拒绝归因：旧令牌失效');
    assert.equal(clicks, 0, '诚实拒绝：物理零派发');
    // ② 带新铸已授予令牌（W6R：授予须带外码 —— 内联武装采集 sink）
    const sink: ConfirmCodeDelivery[] = [];
    setConfirmCodeChannel(d => { sink.push({ ...d }); });
    const pa = approval.request('重放技能「发送周报」的危险步');
    assert.equal(approval.grantDetailed(pa.token, true, { confirmCode: sink[0]?.confirmCode }).ok, true, '令牌授予');
    const ok = await runJson(createRunSkillTool(gatedCfg), { id: s.id, confirm: true, approval_token: pa.token });
    assert.equal(ok.state_anchor.steps_failed, 0, '新令牌覆盖危险步令牌槽 ⇒ 过闸执行');
    assert.ok(ok.execution_log.includes('clicked'), '步回执为动作方言');
    assert.equal(clicks, 1);
    assert.equal(approval.validate(pa.token), false, '步终 consume：新令牌验收式焚毁（预留不悬账）');
  } finally {
    restore();
    setConfirmCodeChannel(null);
  }
});

// ─── 兜底：轨迹摘要的 Token 纪律形态 ───

test('M-10: macroTraceSummary —— 判词可读 + 轨迹字段完备（审计面）', async () => {
  const s = skillLibrary.induce('摘要', [click(0.3, 0.3)])!;
  const { dispatch } = makeDispatch();
  const trace: MacroTrace = await executeMacro({ skillId: s.id }, {
    dispatch,
    anchors: () => [anchor('X', 0.2, 0.2, 0.4, 0.4)],
    spotCheck: async () => true,
  });
  const summary = macroTraceSummary(trace);
  assert.ok(summary.includes('宏源自 skill'));
  assert.ok(summary.includes('执行 1/1'));
  assert.ok(summary.includes('排练门禁免验'));
  // 轨迹结构完备（消费方契约）
  assert.equal(typeof trace.ok, 'boolean');
  assert.equal(typeof trace.reliability, 'number');
  assert.ok(Array.isArray(trace.steps));
  assert.ok(Array.isArray(trace.spotChecks));
  assert.ok(Array.isArray(trace.degraded));
  assert.ok(trace.budget.maxSteps > 0 && trace.budget.timeoutMs > 0);
});
