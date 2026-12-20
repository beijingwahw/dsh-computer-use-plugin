// test/w1exec.test.ts
// W1-1（执行层四连改）单测：A2 ROI 区域化验证 / A3 动作前预检+焦点短路 /
// A4 bbox 不确定性感知点击 / A5 稳态门控节奏。全离线确定性 —— 假探针
// （ExecWorldProbe 注入：脚本化帧样本 + 假区域指纹串）、假 system 键鼠
// （monkey-patch 可变对象字面量，测试恢复原样）、假焦点源、注入时钟零真睡。
// 每项能力覆盖正 / 反 / 降级三路径；另含纯函数判决矩阵与探针桥（Result →
// null 降级方言）的协议转写测试。参考 autonomy.integration.test.ts 注入风格。
import { patchSystem as installPatch } from './lib/systemPatch.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { system } from '../src/system.ts';
import * as backend from '../src/physicalBackend.ts';
import {
  createExecute,
  createPerceive,
  pickClickPoint,
  gridRetryOffsets,
  combineRoiVerdict,
  w1HashDistance,
  W1_EXEC_TUNING,
  type RuntimeDeps,
  type RuntimeWord,
  type W1ExecTuning,
} from '../src/autonomy/runtime.ts';
import { composeSnapshot, findInSnapshot, type WorldSnapshot } from '../src/autonomy/worldSnapshot.ts';
import { PolicyEngine } from '../src/autonomy/policyEngine.ts';
import { buildAutonomyStack, type GoalSpec, type GoalProgress, type PolicyAction } from '../src/autonomy/index.ts';
import type { Config } from '../src/config.ts';
import {
  createExecWorldProbe,
  type ExecWorldProbe,
  type FrameSample,
} from '../src/physicalExecution/execProbe.ts';
import type { PhysicalExecutionAdapter } from '../src/physicalExecution/contracts.ts';
import { PhysicalExecutionAdapterImpl } from '../src/physicalExecution/adapter.ts';
import type { HealthInfo } from '../src/physicalExecution/contracts.ts';
import {
  focusTracker,
  predictedFresh,
  createExecFocusSource,
  NO_FOCUS,
  type ExecFocusSource,
} from '../src/focusTracker.ts';
import { estimateRowShift, stillTranslating } from '../src/motionEstimator.ts';
import { skillLibrary } from '../src/skillLibrary.ts';
import type { RuntimePolicyAction } from '../src/autonomy/runtime.types.ts';
import { recordVerifiedFact, resetVerifiedFactsForTests } from '../src/verifiedFacts.ts';

// ─── 假件工坊 ───

/** system 键鼠 monkey-patch（system 是可变对象字面量 —— 恢复器还原原样） */
type SystemPatch = Partial<Record<'clickMouse' | 'typeText' | 'scroll' | 'pressHotkey' | 'getScreenSize' | 'uiaValueVerificationAvailable', unknown>>;
const patchSystem = installPatch<SystemPatch>;

/** 剧本键鼠世界：记录一切派发；屏幕 1920×1080 */
function patchWorld(): {
  clicks: Array<{ x: number; y: number }>;
  typed: string[];
  scrolled: Array<{ dir: unknown; amount: unknown }>;
  hotkeys: string[][];
  restore: () => void;
} {
  const clicks: Array<{ x: number; y: number }> = [];
  const typed: string[] = [];
  const scrolled: Array<{ dir: unknown; amount: unknown }> = [];
  const hotkeys: string[][] = [];
  const restore = patchSystem({
    getScreenSize: async () => ({ width: 1920, height: 1080 }),
    clickMouse: async (x: number, y: number) => { clicks.push({ x, y }); },
    typeText: async (t: string) => { typed.push(t); },
    scroll: async (dir: unknown, amount: unknown) => { scrolled.push({ dir, amount }); },
    pressHotkey: async (keys: string[]) => { hotkeys.push(keys); },
  });
  return { clicks, typed, scrolled, hotkeys, restore };
}

/** 指纹串工厂：B(n) = 前 n 位 1 后 0 —— B(a) 与 B(b) 汉明距离恰为 |a-b| */
const B = (n: number): string => '1'.repeat(n) + '0'.repeat(64 - n);
const H0 = B(0);

/** 帧样本工厂（探针方言：1920×1080 采样帧） */
const S = (dh: string | null, rdh: string | null, id: number): FrameSample => ({
  dhash: dh, regionDhash: rdh, frameId: id, width: 1920, height: 1080,
});

/** 假探针：脚本化样本队列（耗尽 ⇒ null）+ 固定判决面 + 调用计数 */
type ProbeHit = { available: boolean; classification: 'control' | 'text' | 'unknown' | 'unavailable'; controlType: string | null; name?: string } | null;

interface ProbeScript {
  samples?: FrameSample[];
  hit?: ProbeHit;
  hits?: ProbeHit[];
  cursor?: string | null;
  regions?: Array<{ x: number; y: number; width: number; height: number }> | null;
  rows?: Record<number, number[]>;
  throwHit?: boolean;
  throwSample?: boolean;
}
function makeProbe(script: ProbeScript): { probe: ExecWorldProbe; calls: Record<string, number> } {
  const calls = { samples: 0, diffs: 0, rows: 0, hits: 0, cursors: 0 };
  const queue = [...(script.samples ?? [])];
  const hitQueue = [...(script.hits ?? [])];
  const probe: ExecWorldProbe = {
    sampleFrame: async () => {
      calls.samples++;
      if (script.throwSample) throw new Error('样本采样故障');
      return queue.length > 0 ? (queue.shift() as FrameSample) : null;
    },
    frameDiff: async () => { calls.diffs++; return script.regions ?? null; },
    frameRowMeans: async (id: number) => { calls.rows++; return script.rows?.[id] ?? null; },
    hitTestPoint: async () => {
      calls.hits++;
      if (script.throwHit) throw new Error('UIA 探针故障');
      return hitQueue.length > 0 ? hitQueue.shift() ?? null : script.hit ?? null;
    },
    cursorKind: async () => { calls.cursors++; return script.cursor ?? null; },
  };
  return { probe, calls };
}

/** 假焦点源（A3 注入）：set 后预测点随真实焦点源一起迁移 */
function fakeFocus(point: { x: number; y: number; extrapolated?: boolean }): {
  focus: ExecFocusSource; sets: Array<[number, number]>;
} {
  const sets: Array<[number, number]> = [];
  let current = { x: point.x, y: point.y, extrapolated: point.extrapolated === true };
  return {
    focus: {
      predicted: () => ({ ...current }),
      set: (nx: number, ny: number): void => {
        sets.push([nx, ny]);
        current = { x: nx, y: ny, extrapolated: false };
      },
    },
    sets,
  };
}

interface ExecOpts {
  probe?: ExecWorldProbe;
  focus?: ExecFocusSource;
  w1?: Partial<W1ExecTuning>;
  snapshot?: WorldSnapshot | null;
  readWords?: (buf: Buffer) => Promise<RuntimeWord[]>;
  dhashOf?: (buf: Buffer) => Promise<string | null>;
  /** ΑΩ-R12：drag 端口假件（缺席 ⇒ execute 走防御式降级路径） */
  drag?: RuntimeDeps['drag'];
  /** ΑΩ-R12：省略 deps.readWords（inspect 聚焦检视的诚实降级路径） */
  noReadWords?: boolean;
  preDispatchFrameHash?: RuntimeDeps['preDispatchFrameHash'];
  preDispatchTimeoutMs?: number;
  spec?: GoalSpec | (() => GoalSpec);
  focusedElementRect?: RuntimeDeps['focusedElementRect'];
  targetWindowId?: string;
  activeTargetWindowId?: () => string | undefined;
}

/** 铸造被测 execute + 观测账本（captures / sleeps 延迟读取）—— 全注入零真 IO */
function makeExecute(o: ExecOpts = {}): {
  execute: (action: RuntimePolicyAction) => Promise<import('../src/autonomy/runtime.ts').ExecOutcome>;
  getCaptures: () => number;
  sleeps: number[];
  /** ΝΩ-13：感知快照槽观测面（inspect 增量回流断言用 —— 与 deps 同一引用） */
  ref: () => { current: WorldSnapshot | null };
} {
  const captures: number[] = [];
  const sleeps: number[] = [];
  let clock = 1_000;
  const lastRef: { current: WorldSnapshot | null } = { current: o.snapshot === undefined ? null : o.snapshot };
  const deps: Omit<RuntimeDeps, 'spec'> & { spec: GoalSpec | (() => GoalSpec); width: number; height: number } = {
    capture: async () => { captures.push(1); return Buffer.from([captures.length]); },
    imageSize: async () => ({ width: 512, height: 384 }),
    dhashOf: o.dhashOf ?? (async () => 'aaaaaaaaaaaaaaaa'),
    ...(o.noReadWords ? {} : { readWords: o.readWords ?? (async (): Promise<RuntimeWord[]> => []) }),
    ...(o.drag ? { drag: o.drag } : {}),
    now: () => (clock += 50),
    sleep: async (ms: number) => { sleeps.push(ms); },
    lastSnapshotRef: lastRef,
    ...(o.preDispatchFrameHash ? { preDispatchFrameHash: o.preDispatchFrameHash } : {}),
    ...(o.preDispatchTimeoutMs !== undefined ? { preDispatchTimeoutMs: o.preDispatchTimeoutMs } : {}),
    ...(o.probe ? { probe: o.probe } : {}),
    ...(o.focus ? { focus: o.focus } : {}),
    ...(o.focusedElementRect ? { focusedElementRect: o.focusedElementRect } : {}),
    ...(o.targetWindowId ? { targetWindowId: o.targetWindowId } : {}),
    ...(o.activeTargetWindowId ? { activeTargetWindowId: o.activeTargetWindowId } : {}),
    ...(o.w1 ? { w1: o.w1 } : {}),
    spec: o.spec ?? { goal: 'W1 执行层验证', successCriteria: ['完成'] },
    width: 512,
    height: 384,
  };
  return { execute: createExecute(deps), getCaptures: () => captures.length, sleeps, ref: () => lastRef };
}

/** 标准点击目标：bbox {200,160,312,224}（112×64）中心 (256,192) → 屏幕像素 (960,540) */
function clickAction(over: { bbox?: { x0: number; y0: number; x1: number; y1: number }; center?: { x: number; y: number }; label?: string } = {}): PolicyAction {
  return {
    kind: 'click',
    target: {
      bbox: over.bbox ?? { x0: 200, y0: 160, x1: 312, y1: 224 },
      center: over.center ?? { x: 256, y: 192 },
      label: over.label ?? '目标',
    },
    rationale: 'W1 测试', expectedEffect: 'W1 测试', utility: 0.5, riskTier: 'benign',
  };
}

function physicalAction(
  kind: 'type' | 'scroll' | 'hotkey' | 'drag',
  payload: Record<string, unknown>,
  target?: { center: { x: number; y: number } },
): PolicyAction {
  const base = clickAction();
  return {
    ...base, kind, payload,
    target: kind === 'drag'
      ? { ...base.target!, center: target?.center ?? base.target!.center }
      : undefined,
  };
}

/** 含词级元素的感知快照（A2③ / A4 词质心的 before 侧证据；now 可注入 —— ΝΩ-13 回流断言用） */
function snapshotWithWords(
  words: Array<{ label: string; bbox: { x0: number; y0: number; x1: number; y1: number }; confidence?: number }>,
  now?: number,
): WorldSnapshot {
  return composeSnapshot({
    width: 512,
    height: 384,
    dhash: 'aaaaaaaaaaaaaaaa',
    localElements: words.map(w => ({ label: w.label, bbox: w.bbox, confidence: w.confidence ?? 0.9 })),
    ocrText: words.map(w => w.label).join(' '),
    ...(now !== undefined ? { now } : {}),
  });
}

const freshnessSnapshot = (): WorldSnapshot => ({ ...snapshotWithWords([]), dhash: H0 });

async function observeDisabledArea(
  area: { x0: number; y0: number; x1: number; y1: number },
  words: RuntimeWord[] = [],
): Promise<WorldSnapshot> {
  return createPerceive({
    capture: async () => Buffer.from('fixture'),
    imageSize: async () => ({ width: 512, height: 384 }),
    dhashOf: async () => null, groundVlm: async () => [], readWords: async () => words,
    uiaElements: async () => ({
      windowRect: { x0: 0, y0: 0, x1: 512, y1: 384 },
      elements: [{ label: 'Next', source: 'uia', role: 'button', confidence: 0.98,
        bbox: { x0: 10, y0: 10, x1: 410, y1: 110 } }],
      disabledControls: [{ label: 'private obstacle', source: 'uia', confidence: 0, bbox: area }],
    }),
  })();
}

test('UIA: a disabled OCR donor cannot pull a large target away from its clear centre', async () => {
  const world = patchWorld();
  try {
    const box = { x0: 80, y0: 40, x1: 120, y1: 80 };
    const snapshot = await observeDisabledArea(box, [
      { label: 'Stop', bbox: { x0: 90, y0: 54, x1: 110, y1: 66 }, confidence: 0.99 },
    ]);
    assert.deepEqual(snapshot.elements.map(e => e.interactive), [true, false]);
    assert.doesNotMatch(JSON.stringify(snapshot), /private obstacle/);
    box.x0 = 119; // An upstream mutation cannot change this observation.
    const { execute } = makeExecute({ snapshot });
    await execute(clickAction(snapshot.elements[0]));
    assert.deepEqual(world.clicks, [{ x: 788, y: 169 }]);
    await execute(clickAction(snapshot.elements[1]));
    await execute(clickAction({ ...snapshot.elements[0], center: { x: 420, y: 60 } }));
    assert.equal(world.clicks.length, 1);
  } finally { world.restore(); }
});

test('UIA: inspect enrichment keeps disabled geometry even with no original hit', async () => {
  const world = patchWorld();
  try {
    const snapshot = await observeDisabledArea({ x0: 220, y0: 160, x1: 278, y1: 208 });
    assert.ok(!snapshot.notes?.includes('uia-disabled-landing'));
    const { execute, ref } = makeExecute({ snapshot, readWords: async () => [
      { label: 'Apply', bbox: { x0: 230, y0: 180, x1: 258, y1: 200 }, confidence: 0.9 },
    ] });
    await execute({ ...clickAction(), kind: 'inspect' });
    const enriched = ref().current!;
    assert.notEqual(enriched, snapshot);
    const apply = enriched.elements.find(e => e.label === 'Apply')!;
    assert.equal(apply.interactive, false);
    assert.ok(enriched.notes?.includes('uia-disabled-landing'));
    assert.equal((await execute(clickAction(apply))).outcome, 'no_effect');
    assert.deepEqual(world.clicks, []);
    ref().current = snapshotWithWords([]);
    await execute(clickAction(apply));
    assert.equal(world.clicks.length, 1, 'a fresh frame does not inherit an old veto');
  } finally { world.restore(); }
});

test('UIA: screen rounding and a disabled first grid neighbour cannot bypass the veto', async () => {
  const world = patchWorld();
  try {
    const snapshot = await observeDisabledArea({ x0: 256, y0: 170, x1: 270, y1: 186 });
    const { probe } = makeProbe({ samples: [
      S(H0, H0, 1), S(H0, H0, 2), S(H0, H0, 3),
      S(H0, H0, 4), S(B(10), B(10), 5), S(B(12), B(12), 6),
    ] });
    const { execute } = makeExecute({ snapshot, probe });
    // x=255.9 is clear, but scales to physical x=960, mapping back to 256.
    const edge = clickAction({ center: { x: 255.9, y: 176 } });
    assert.equal((await execute(edge)).outcome, 'no_effect');
    assert.deepEqual(world.clicks, []);
    const result = await execute(clickAction());
    assert.equal(result.verification?.retries, 1);
    assert.deepEqual(world.clicks, [{ x: 960, y: 540 }, { x: 900, y: 540 }]);
  } finally { world.restore(); }
});

test('UIA: a new disabled observation while queued vetoes both click and targeted typing', async () => {
  const next = await observeDisabledArea({ x0: 250, y0: 180, x1: 264, y1: 198 });
  const { execute, ref } = makeExecute({
    snapshot: snapshotWithWords([]),
    focusedElementRect: async () => ({
      available: true, control_type: 'Edit', rect: { x: 0.3, y: 0.3, width: 0.4, height: 0.4 },
    }),
  });
  let attempts = 0, dispatched = 0;
  const queued = async (guard?: () => unknown) => {
    attempts++;
    ref().current = next;
    await guard?.();
    dispatched++;
  };
  const restore = patchSystem({
    getScreenSize: async () => ({ width: 1920, height: 1080 }),
    clickMouse: async (...args: Parameters<typeof system.clickMouse>) => queued(args[6]),
    typeText: async (...args: Parameters<typeof system.typeText>) => queued(args[3]),
  });
  try {
    for (const kind of ['click', 'type'] as const) {
      ref().current = snapshotWithWords([]);
      const result = await execute({ ...clickAction(), kind, payload: { text: 'Test' } });
      assert.equal(result.outcome, 'no_effect');
      assert.equal(result.dispatchFreshness, 'stale');
    }
    assert.deepEqual([attempts, dispatched], [2, 0]);
  } finally { restore(); }
});

test('UIA: drag checks the press location before dispatch and inside the queue', async () => {
  const world = patchWorld();
  try {
    const blocked = await observeDisabledArea({ x0: 250, y0: 180, x1: 264, y1: 198 });
    let entries = 0, sent = 0;
    const { execute, ref } = makeExecute({
      snapshot: blocked,
      drag: async (_sx, _sy, _ex, _ey, _size, guard) => {
        entries++;
        ref().current = blocked;
        await guard?.();
        sent++;
        return { ok: true };
      },
    });
    const action = physicalAction('drag', { end: { x: 350, y: 278 } }, { center: { x: 256, y: 192 } });
    const first = await execute(action);
    assert.equal(first.outcome, 'no_effect');
    assert.match(first.note!, /禁用/);
    assert.equal(entries, 0);
    ref().current = snapshotWithWords([]);
    assert.equal((await execute(action)).dispatchFreshness, 'stale');
    assert.deepEqual([entries, sent], [1, 0]);
    await execute(physicalAction('drag', { end: { x: 350, y: 278 } }, { center: { x: 264, y: 192 } }));
    assert.deepEqual([entries, sent], [2, 1]);
  } finally { world.restore(); }
});

test('UIA: replayed drags check the rebound start even when their destination is clear', async t => {
  const world = patchWorld();
  skillLibrary.configure(true, '', 50);
  const drags = t.mock.method(system, 'dragMouse', async () => {});
  try {
    const skill = skillLibrary.induce('Move card', [{ tool: 'drag_mouse',
      args: { startX: 0.5, startY: 0.5, endX: 0.41, endY: 0.16, target_description: 'Next' },
    }])!;
    skillLibrary.recordOutcome(skill.id, true);
    for (const blocked of [true, false]) {
      const snapshot = await observeDisabledArea(
        { x0: blocked ? 250 : 260, y0: 180, x1: 264, y1: 198 },
        [{ label: 'Card', bbox: { x0: 240, y0: 180, x1: 272, y1: 204 }, confidence: 0.9 }]);
      const { execute } = makeExecute({ snapshot });
      await execute({ kind: 'macro', payload: { skillId: skill.id },
        rationale: 'test', expectedEffect: 'test', utility: 0.5, riskTier: 'benign' });
      assert.equal(drags.mock.callCount(), blocked ? 0 : 1);
    }
  } finally { skillLibrary.reset(); world.restore(); }
});

test('UIA: a disabled targeted edit blocks clear/type before and after focus acquisition', async () => {
  const world = patchWorld();
  try {
    const edit = { available: true, control_type: 'Edit', rect: { x: 0.3, y: 0.3, width: 0.4, height: 0.4 } };
    for (const phase of ['snapshot', 'focused', 'changed']) {
      let focusReads = 0;
      const { execute } = makeExecute({
        snapshot: phase === 'snapshot' ? await observeDisabledArea({ x0: 220, y0: 160, x1: 278, y1: 208 }) : null,
        focusedElementRect: async () => ++focusReads === 1 && phase === 'changed' ? null : edit,
        probe: { hitTestPoint: async () => ({ available: true, classification: 'text', controlType: 'Edit',
          enabled: phase === 'snapshot' || focusReads === 1 }) },
      });
      const result = await execute({ ...clickAction(), kind: 'type', payload: { text: 'Test', clearFirst: true } });
      assert.equal(result.outcome, 'no_effect');
      assert.match(result.note!, /禁用/);
      assert.equal(focusReads, phase === 'snapshot' ? 0 : 2);
      assert.deepEqual(world.typed, []);
      assert.deepEqual(world.hotkeys, []);
    }
    assert.equal(world.clicks.length, 1, 'only the edit that changed after focusing was clicked');
  } finally { world.restore(); }
});

test('D-G181：入口取证后尺寸读取期间世界变化 ⇒ 真实点击零派发', async () => {
  const world = patchWorld();
  let currentHash = H0;
  const restoreSize = patchSystem({
    getScreenSize: async () => {
      currentHash = B(1);
      return { width: 1920, height: 1080 };
    },
  });
  try {
    let freshnessCalls = 0;
    const { execute } = makeExecute({
      snapshot: freshnessSnapshot(),
      preDispatchFrameHash: async () => { freshnessCalls++; return currentHash; },
    });
    const out = await execute(clickAction());
    assert.equal(freshnessCalls, 1, '内层真实派发边界必须重新取证');
    assert.equal(world.clicks.length, 0, '旧决策不得点中被替换的同坐标目标');
    assert.equal(out.outcome, 'no_effect');
    assert.equal(out.dispatchFreshness, 'stale', '零物理效果的新鲜度失效须交自动环重规划');
    assert.equal(
      (execute as typeof execute & { dispatchFreshnessBoundary?: boolean }).dispatchFreshnessBoundary,
      true,
      '执行器声明真实边界守卫',
    );
    assert.match(out.note ?? '', /新鲜度|画面已变化/);
  } finally {
    restoreSize();
    world.restore();
  }
});

test('D-G181：直接 execute 无快照时入口基线仍不能放过尺寸读取后的变化', async () => {
  const world = patchWorld();
  let currentHash = H0;
  const restoreSize = patchSystem({
    getScreenSize: async () => {
      currentHash = B(1);
      return { width: 1920, height: 1080 };
    },
  });
  try {
    let freshnessCalls = 0;
    const { execute } = makeExecute({
      preDispatchFrameHash: async () => { freshnessCalls++; return currentHash; },
    });
    const out = await execute(clickAction());
    assert.equal(freshnessCalls, 2, '动作入口与真实派发边界各取证一次');
    assert.equal(world.clicks.length, 0, '直接调用不得复用已陈旧的入口基线');
    assert.equal(out.outcome, 'no_effect');
    assert.match(out.note ?? '', /新鲜度|画面已变化/);
  } finally {
    restoreSize();
    world.restore();
  }
});

test('D-G181：内层指纹未变 ⇒ 原点击正常派发', async () => {
  const world = patchWorld();
  try {
    const { execute } = makeExecute({
      snapshot: freshnessSnapshot(),
      dhashOf: async () => H0,
      preDispatchFrameHash: async () => H0,
    });
    const out = await execute(clickAction());
    assert.equal(world.clicks.length, 1);
    assert.equal(out.outcome, 'no_effect');
  } finally {
    world.restore();
  }
});

test('D-G181：派发前分辨率变化即使指纹相同也不得沿用旧像素坐标', async () => {
  const world = patchWorld();
  let sizeReads = 0;
  const restoreSize = patchSystem({
    getScreenSize: async () => (++sizeReads === 1
      ? { width: 1920, height: 1080 }
      : { width: 1280, height: 720 }),
  });
  try {
    const { execute } = makeExecute({ preDispatchFrameHash: async () => H0 });
    const out = await execute(clickAction());
    assert.equal(world.clicks.length, 0, '分辨率变化后旧屏幕像素必须作废');
    assert.equal(out.outcome, 'no_effect');
    assert.equal(out.dispatchFreshness, 'stale');
    assert.match(out.note ?? '', /分辨率|坐标域|尺寸/);
  } finally {
    restoreSize();
    world.restore();
  }
});

test('D-G181：system 像素派发必须复核同一份屏幕几何', async () => {
  const legacy = process.env.DSH_FORCE_LEGACY_SYSTEM;
  delete process.env.DSH_FORCE_LEGACY_SYSTEM;
  const clicks: Array<{ x: number; y: number }> = [];
  backend._setAdapterForTests({
    getDisplays: async () => ({ ok: true, value: { displays: [{ name: 'changed', x: 0, y: 0, width: 1280, height: 720 }] } }),
    health: async () => ({ ok: true, value: { screen: { width: 1280, height: 720 } } }),
    clickMouse: async (args: { x: number; y: number }) => {
      clicks.push({ x: args.x, y: args.y });
      return { ok: true, value: {} };
    },
  } as never);
  try {
    await assert.rejects(
      system.clickMouse(960, 540, 'left', 1, undefined, { width: 1920, height: 1080 }),
      /geometry|resolution|尺寸|分辨率/,
      '旧像素不得按新显示器几何重新归一化',
    );
    assert.equal(clicks.length, 0);
    await system.clickMouse(640, 360, 'left', 1, undefined, { width: 1280, height: 720 });
    assert.deepEqual(clicks, [{ x: 0.5, y: 0.5 }]);
  } finally {
    backend._setAdapterForTests(null);
    if (legacy === undefined) delete process.env.DSH_FORCE_LEGACY_SYSTEM;
    else process.env.DSH_FORCE_LEGACY_SYSTEM = legacy;
  }
});

test('D-G181：runtime 点击与拖拽把决策时屏幕尺寸贯穿到 system 内层', async () => {
  const clickSizes: unknown[] = [];
  const dragSizes: unknown[] = [];
  const restore = patchSystem({
    getScreenSize: async () => ({ width: 1920, height: 1080 }),
    clickMouse: async (_x: number, _y: number, _button: string, _count: number, _mods: unknown, size: unknown) => {
      clickSizes.push(size);
    },
  });
  try {
    const { execute } = makeExecute({
      drag: async (_sx, _sy, _ex, _ey, size) => {
        dragSizes.push(size);
        return { ok: true };
      },
    });
    await execute(clickAction());
    await execute({
      kind: 'drag', target: { bbox: { x0: 240, y0: 180, x1: 272, y1: 204 }, center: { x: 256, y: 192 }, label: '滑块' },
      payload: { end: { x: 400, y: 300 } },
      rationale: 't', expectedEffect: 't', utility: 0.5, riskTier: 'benign',
    });
    assert.deepEqual(clickSizes, [{ width: 1920, height: 1080 }]);
    assert.deepEqual(dragSizes, [{ width: 1920, height: 1080 }]);
  } finally {
    restore();
  }
});

test('D-G181：system 拖拽不得按变化后的屏幕几何解释旧像素', async () => {
  const legacy = process.env.DSH_FORCE_LEGACY_SYSTEM;
  delete process.env.DSH_FORCE_LEGACY_SYSTEM;
  let drags = 0;
  backend._setAdapterForTests({
    getDisplays: async () => ({ ok: true, value: { displays: [{ name: 'changed', x: 0, y: 0, width: 1280, height: 720 }] } }),
    health: async () => ({ ok: true, value: { screen: { width: 1280, height: 720 } } }),
    dragMouse: async () => { drags++; return { ok: true, value: {} }; },
  } as never);
  try {
    await assert.rejects(
      system.dragMouse({ x: 960, y: 540 }, { x: 1440, y: 810 }, undefined, { width: 1920, height: 1080 }),
      /geometry|resolution|尺寸|分辨率/,
    );
    assert.equal(drags, 0);
  } finally {
    backend._setAdapterForTests(null);
    if (legacy === undefined) delete process.env.DSH_FORCE_LEGACY_SYSTEM;
    else process.env.DSH_FORCE_LEGACY_SYSTEM = legacy;
  }
});

test('D-G181：几何缓存预热后分辨率变化仍必须拒发旧像素', async () => {
  const legacy = process.env.DSH_FORCE_LEGACY_SYSTEM;
  delete process.env.DSH_FORCE_LEGACY_SYSTEM;
  backend._reset_forTests();
  let width = 1920;
  let height = 1080;
  let clicks = 0;
  backend._setAdapterForTests({
    getDisplays: async () => ({ ok: true, value: { displays: [{ name: 'dynamic', x: 0, y: 0, width, height }] } }),
    health: async () => ({ ok: true, value: { screen: { width, height } } }),
    clickMouse: async () => { clicks++; return { ok: true, value: {} }; },
  } as never);
  try {
    await backend.getScreenSize();
    await backend.getDisplays();
    width = 1280;
    height = 720;
    await assert.rejects(
      system.clickMouse(960, 540, 'left', 1, undefined, { width: 1920, height: 1080 }),
      /geometry|resolution|尺寸|分辨率/,
      '缓存不得把旧几何伪装成实时证据',
    );
    assert.equal(clicks, 0);
  } finally {
    backend._reset_forTests();
    if (legacy === undefined) delete process.env.DSH_FORCE_LEGACY_SYSTEM;
    else process.env.DSH_FORCE_LEGACY_SYSTEM = legacy;
  }
});

test('D-G181：fresh health 必须绕开 TTL 缓存', async () => {
  const originalFetch = globalThis.fetch;
  let fetches = 0;
  const health = (width: number): HealthInfo => ({
    status: 'ok', version: '0.9.0', platform: 'win32', python: 'test',
    screen: { width, height: 1080 }, capabilities: [],
    switch_window_method: 'native',
    ui_funnel: { l1_tree: 'available', l2_ocr: 'available', l3_vlm: 'none', l3_arbitration_enabled: false },
    screenshot_transport: 'base64', auth: { pid_attestation: false, capability_token: false },
  });
  globalThis.fetch = async () => {
    fetches++;
    return new Response(JSON.stringify({ status: 'success', data: health(fetches === 1 ? 1920 : 1280) }), {
      status: 200, headers: { 'content-type': 'application/json' },
    });
  };
  const adapter = new PhysicalExecutionAdapterImpl();
  adapter.configure({ baseUrl: 'http://127.0.0.1:1/v1', timeoutMs: 1000, keyPath: '/tmp/unused', enableAuth: false });
  try {
    const first = await adapter.health();
    assert.ok(first.ok && 'width' in first.value.screen && first.value.screen.width === 1920);
    const cached = await adapter.health();
    assert.ok(cached.ok && 'width' in cached.value.screen && cached.value.screen.width === 1920);
    assert.equal(fetches, 1, '普通探活保持 TTL 缓存');
    const fresh = await adapter.health(true);
    assert.ok(fresh.ok && 'width' in fresh.value.screen && fresh.value.screen.width === 1280, 'fresh 探活不得返回缓存旧尺寸');
    assert.equal(fetches, 2);
  } finally {
    adapter.reset();
    globalThis.fetch = originalFetch;
  }
});

test('D-G181：fresh 尺寸必须与稳定清单的主屏尺寸一致', async () => {
  const legacy = process.env.DSH_FORCE_LEGACY_SYSTEM;
  delete process.env.DSH_FORCE_LEGACY_SYSTEM;
  backend._reset_forTests();
  let displays = [
    { name: 'Primary', x: 0, y: 0, width: 1280, height: 720, primary: true },
  ];
  backend._setAdapterForTests({
    getDisplays: async () => ({ ok: true, value: { displays } }),
    health: async () => ({ ok: true, value: { screen: { width: 1920, height: 1080 } } }),
  } as never);
  try {
    await assert.rejects(system.getScreenSize(true), /geometry|resolution|尺寸|分辨率/);
    displays = [
      { name: 'Primary', x: 0, y: 0, width: 1920, height: 1080, primary: true },
      { name: 'Side', x: 1920, y: 0, width: 1920, height: 1080, primary: true },
    ];
    await assert.rejects(system.getScreenSize(true), /geometry|resolution|尺寸|分辨率/);
  } finally {
    backend._reset_forTests();
    if (legacy === undefined) delete process.env.DSH_FORCE_LEGACY_SYSTEM;
    else process.env.DSH_FORCE_LEGACY_SYSTEM = legacy;
  }
});

test('D-G181：普通 click/drag adapter 条件透传完整几何且缺席不增键', async () => {
  const originalFetch = globalThis.fetch;
  const bodies: Array<Record<string, unknown>> = [];
  globalThis.fetch = async (input, init) => {
    if (String(input).endsWith('/v1/health')) {
      return new Response(JSON.stringify({ status: 'success', data: {
        status: 'ok', version: '0.9.0', execution_features: { expected_geometry: true },
      } }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
    return new Response(JSON.stringify({ status: 'success', data: { ok: true } }), {
      status: 200, headers: { 'content-type': 'application/json' },
    });
  };
  const adapter = new PhysicalExecutionAdapterImpl();
  adapter.configure({ baseUrl: 'http://127.0.0.1:1/v1', timeoutMs: 1000, keyPath: '/tmp/unused', enableAuth: false });
  const expectedGeometry = { width: 1920, height: 1080, displayKey: '["Primary",0,0,1920,1080,true]' };
  try {
    assert.ok((await adapter.clickMouse({ x: 0.5, y: 0.5, expectedGeometry })).ok);
    assert.ok((await adapter.dragMouse({ start: { x: 0.2, y: 0.3 }, end: { x: 0.8, y: 0.9 }, expectedGeometry })).ok);
    assert.ok((await adapter.clickMouse({ x: 0.5, y: 0.5 })).ok);
    assert.ok((await adapter.dragMouse({ start: { x: 0.2, y: 0.3 }, end: { x: 0.8, y: 0.9 } })).ok);
    assert.deepEqual(bodies.map(body => body.expected_geometry), [expectedGeometry, expectedGeometry, undefined, undefined]);
    assert.equal('expected_geometry' in bodies[2], false);
    assert.equal('expected_geometry' in bodies[3], false);
  } finally {
    adapter.reset();
    globalThis.fetch = originalFetch;
  }
});

test('D-G181：system 普通点击与拖拽把同一新鲜快照送达 adapter', async () => {
  const legacy = process.env.DSH_FORCE_LEGACY_SYSTEM;
  delete process.env.DSH_FORCE_LEGACY_SYSTEM;
  backend._reset_forTests();
  const seen: unknown[] = [];
  backend._setAdapterForTests({
    getDisplays: async () => ({ ok: true, value: { displays: [{ name: 'Primary', x: 0, y: 0, width: 1920, height: 1080, primary: true }] } }),
    health: async (fresh?: boolean) => {
      assert.equal(fresh, true);
      return { ok: true, value: { screen: { width: 1920, height: 1080 } } };
    },
    clickMouse: async (args: { expectedGeometry?: unknown }) => { seen.push(args.expectedGeometry); return { ok: true, value: {} }; },
    dragMouse: async (args: { expectedGeometry?: unknown }) => { seen.push(args.expectedGeometry); return { ok: true, value: {} }; },
  } as never);
  try {
    const expected = await system.getScreenSize(true);
    await system.clickMouse(960, 540, 'left', 1, ['ctrl'], expected);
    await system.dragMouse({ x: 960, y: 540 }, { x: 1440, y: 810 }, ['ctrl'], expected);
    assert.deepEqual(seen, [expected, expected]);
  } finally {
    backend._reset_forTests();
    if (legacy === undefined) delete process.env.DSH_FORCE_LEGACY_SYSTEM;
    else process.env.DSH_FORCE_LEGACY_SYSTEM = legacy;
  }
});

const execFileAsync = promisify(execFile);

async function legacyGeometryProbe(scenario: string): Promise<{ ok: boolean; displayKey?: string; reads: number }> {
  const { stdout } = await execFileAsync(process.execPath, [
    '--import', './test/register.mjs', '--input-type=module', '-e', `
      import { registerHooks } from 'node:module';
      const scenario = process.argv[1];
      const primary = { name: 'Primary', x: 0, y: 0, width: 1920, height: 1080, primary: true };
      const side = { name: 'Side', x: 1920, y: -120, width: 1280, height: 1024, primary: false };
      const full = [primary, side];
      const source = \`
        let reads = 0;
        export const readCount = () => reads;
        export const mouse = {};
        export const keyboard = {};
        export const Button = {};
        export const Key = {};
        export const screen = {
          width: async () => 1920,
          height: async () => 1080,
          getAllDisplays: async () => {
            reads++;
            const scenario = process.argv[1];
            const primary = { name: 'Primary', x: 0, y: 0, width: 1920, height: 1080, primary: true };
            const side = { name: 'Side', x: 1920, y: -120, width: 1280, height: 1024, primary: false };
            if (scenario === 'unreadable') throw new Error('display inventory unavailable');
            if (scenario === 'empty') return [];
            if (scenario === 'invalid') return [{ ...primary, width: Number.NaN }];
            if (scenario === 'moved' && reads === 2) return [primary, { ...side, x: 2560 }];
            if (scenario === 'merged' && reads === 2) return [primary];
            return [primary, side];
          },
        };
      \`;
      registerHooks({
        resolve(specifier, context, nextResolve) {
          if (specifier === '@nut-tree/nut-js') {
            return { url: 'data:text/javascript,' + encodeURIComponent(source), shortCircuit: true };
          }
          return nextResolve(specifier, context);
        },
      });
      const { system } = await import('./src/system.ts');
      try {
        const size = await system.getScreenSize(true);
        const nut = await import('@nut-tree/nut-js');
        console.log(JSON.stringify({ ok: true, displayKey: size.displayKey, reads: nut.readCount() }));
      } catch (error) {
        const nut = await import('@nut-tree/nut-js');
        console.log(JSON.stringify({ ok: false, reads: nut.readCount() }));
      }
    `, scenario,
  ], { cwd: process.cwd(), timeout: 30_000, env: { ...process.env, DSH_FORCE_LEGACY_SYSTEM: '1' } });
  return JSON.parse(stdout.trim());
}

test('D-G181：legacy 新鲜几何绑定完整显示器清单', async () => {
  const result = await legacyGeometryProbe('stable');
  assert.equal(result.ok, true);
  assert.equal(result.reads, 2);
  assert.equal(result.displayKey, JSON.stringify([
    ['Primary', 0, 0, 1920, 1080, true],
    ['Side', 1920, -120, 1280, 1024, false],
  ]));
});

test('D-G181：legacy 同尺寸布局变化或清单不可判必须拒发', async () => {
  for (const scenario of ['moved', 'merged', 'empty', 'invalid', 'unreadable']) {
    const result = await legacyGeometryProbe(scenario);
    assert.equal(result.ok, false, `${scenario} 不得获得可派发的几何身份`);
  }
});

test('D-G181：总分辨率不变但显示器合并仍不得沿用旧坐标域', async () => {
  const legacy = process.env.DSH_FORCE_LEGACY_SYSTEM;
  delete process.env.DSH_FORCE_LEGACY_SYSTEM;
  backend._reset_forTests();
  let displays = [
    { name: 'left', x: 0, y: 0, width: 1920, height: 1080, primary: true },
    { name: 'right', x: 1920, y: 0, width: 1920, height: 1080 },
  ];
  let clicks = 0;
  backend._setAdapterForTests({
    getDisplays: async () => ({ ok: true, value: { displays } }),
    health: async () => ({ ok: true, value: { screen: { width: 1920, height: 1080 } } }),
    clickMouse: async () => { clicks++; return { ok: true, value: {} }; },
  } as never);
  try {
    const expected = await system.getScreenSize(true);
    assert.equal(typeof expected.displayKey, 'string');
    displays = [{ name: 'merged', x: 0, y: 0, width: 3840, height: 1080, primary: true }];
    await assert.rejects(
      system.clickMouse(960, 540, 'left', 1, undefined, expected),
      /geometry|resolution|尺寸|分辨率/,
    );
    assert.equal(clicks, 0);
  } finally {
    backend._reset_forTests();
    if (legacy === undefined) delete process.env.DSH_FORCE_LEGACY_SYSTEM;
    else process.env.DSH_FORCE_LEGACY_SYSTEM = legacy;
  }
});

test('D-G181：几何读取期间显示器布局变化必须判为不可判', async () => {
  const legacy = process.env.DSH_FORCE_LEGACY_SYSTEM;
  delete process.env.DSH_FORCE_LEGACY_SYSTEM;
  backend._reset_forTests();
  let reads = 0;
  backend._setAdapterForTests({
    getDisplays: async () => ({
      ok: true,
      value: { displays: [++reads === 1
        ? { name: 'left', x: 0, y: 0, width: 1920, height: 1080, primary: true }
        : { name: 'right', x: 1920, y: 0, width: 1920, height: 1080, primary: true }] },
    }),
    health: async () => ({ ok: true, value: { screen: { width: 3840, height: 1080 } } }),
  } as never);
  try {
    await assert.rejects(system.getScreenSize(true), /geometry|resolution|尺寸|分辨率/);
  } finally {
    backend._reset_forTests();
    if (legacy === undefined) delete process.env.DSH_FORCE_LEGACY_SYSTEM;
    else process.env.DSH_FORCE_LEGACY_SYSTEM = legacy;
  }
});

test('D-G181：runtime 派发前识别同尺寸显示器布局变化', async () => {
  const legacy = process.env.DSH_FORCE_LEGACY_SYSTEM;
  delete process.env.DSH_FORCE_LEGACY_SYSTEM;
  backend._reset_forTests();
  let displays = [
    { name: 'left', x: 0, y: 0, width: 1920, height: 1080, primary: true },
    { name: 'right', x: 1920, y: 0, width: 1920, height: 1080 },
  ];
  let primaryWidth = 1920;
  backend._setAdapterForTests({
    getDisplays: async () => ({ ok: true, value: { displays } }),
    health: async () => ({ ok: true, value: { screen: { width: primaryWidth, height: 1080 } } }),
    clickMouse: async () => ({ ok: true, value: {} }),
  } as never);
  const realGetScreenSize = system.getScreenSize.bind(system);
  let reads = 0;
  let clicks = 0;
  const restore = patchSystem({
    getScreenSize: async (fresh?: boolean) => {
      const size = await realGetScreenSize(fresh);
      if (++reads === 1) {
        displays = [{ name: 'merged', x: 0, y: 0, width: 3840, height: 1080, primary: true }];
        primaryWidth = 3840;
      }
      return size;
    },
    clickMouse: async () => { clicks++; },
  });
  try {
    const { execute } = makeExecute();
    const out = await execute(clickAction());
    assert.equal(clicks, 0);
    assert.equal(out.outcome, 'no_effect');
    assert.equal(out.dispatchFreshness, 'stale');
  } finally {
    restore();
    backend._reset_forTests();
    if (legacy === undefined) delete process.env.DSH_FORCE_LEGACY_SYSTEM;
    else process.env.DSH_FORCE_LEGACY_SYSTEM = legacy;
  }
});

test('D-G181：互斥队列释放前显示器变化 ⇒ 点击与拖拽均零派发', async () => {
  const legacy = process.env.DSH_FORCE_LEGACY_SYSTEM;
  delete process.env.DSH_FORCE_LEGACY_SYSTEM;
  backend._reset_forTests();
  let changed = false;
  let releaseType!: () => void;
  let enteredType!: () => void;
  const typeEntered = new Promise<void>(resolve => { enteredType = resolve; });
  const typeReleased = new Promise<void>(resolve => { releaseType = resolve; });
  let clicks = 0;
  let drags = 0;
  const geometry = () => changed
    ? { displays: [{ name: 'changed', x: 0, y: 0, width: 1280, height: 720 }], screen: { width: 1280, height: 720 } }
    : { displays: [{ name: 'stable', x: 0, y: 0, width: 1920, height: 1080 }], screen: { width: 1920, height: 1080 } };
  backend._setAdapterForTests({
    getDisplays: async () => ({ ok: true, value: { displays: geometry().displays } }),
    health: async () => ({ ok: true, value: { screen: geometry().screen } }),
    typeText: async () => {
      enteredType();
      await typeReleased;
      return { ok: true, value: {} };
    },
    clickMouse: async () => { clicks++; return { ok: true, value: {} }; },
    dragMouse: async () => { drags++; return { ok: true, value: {} }; },
  } as never);
  try {
    const expected = await system.getScreenSize(true);
    const blockedType = system.typeText('hold');
    await typeEntered;
    const click = system.clickMouse(960, 540, 'left', 1, undefined, expected);
    const drag = system.dragMouse({ x: 960, y: 540 }, { x: 1440, y: 810 }, undefined, expected);
    await new Promise<void>(resolve => setImmediate(resolve));
    changed = true;
    releaseType();
    await blockedType;
    await assert.rejects(click, /geometry|resolution|尺寸|分辨率/);
    await assert.rejects(drag, /geometry|resolution|尺寸|分辨率/);
    assert.equal(clicks, 0, '队列等待后不得派发旧坐标点击');
    assert.equal(drags, 0, '队列等待后不得派发旧坐标拖拽');
  } finally {
    releaseType();
    backend._reset_forTests();
    if (legacy === undefined) delete process.env.DSH_FORCE_LEGACY_SYSTEM;
    else process.env.DSH_FORCE_LEGACY_SYSTEM = legacy;
  }
});

test('D-G181：互斥队列等待期间语义修订 ⇒ runtime 点击零派发', async () => {
  const legacy = process.env.DSH_FORCE_LEGACY_SYSTEM;
  delete process.env.DSH_FORCE_LEGACY_SYSTEM;
  backend._reset_forTests();
  let releaseType!: () => void;
  let enteredType!: () => void;
  const typeEntered = new Promise<void>(resolve => { enteredType = resolve; });
  const typeReleased = new Promise<void>(resolve => { releaseType = resolve; });
  let clicks = 0;
  backend._setAdapterForTests({
    getDisplays: async () => ({ ok: true, value: { displays: [{ name: 'stable', x: 0, y: 0, width: 1920, height: 1080 }] } }),
    health: async () => ({ ok: true, value: { screen: { width: 1920, height: 1080 } } }),
    typeText: async () => {
      enteredType();
      await typeReleased;
      return { ok: true, value: {} };
    },
    clickMouse: async () => { clicks++; return { ok: true, value: {} }; },
  } as never);
  let spec: GoalSpec = { goal: '按当前限额付款', successCriteria: ['提交金额80'] };
  try {
    const { execute } = makeExecute({
      spec: () => spec,
      preDispatchFrameHash: async () => H0,
    });
    const blockedType = system.typeText('hold');
    await typeEntered;
    const pending = execute(clickAction());
    await new Promise<void>(resolve => setImmediate(resolve));
    spec = { ...spec, successCriteria: ['提交金额50'] };
    releaseType();
    await blockedType;
    const out = await pending;
    assert.equal(clicks, 0, '队列释放时旧语义决策不得派发');
    assert.equal(out.outcome, 'no_effect');
    assert.equal(out.dispatchFreshness, 'stale');
  } finally {
    releaseType();
    backend._reset_forTests();
    if (legacy === undefined) delete process.env.DSH_FORCE_LEGACY_SYSTEM;
    else process.env.DSH_FORCE_LEGACY_SYSTEM = legacy;
  }
});

test('D-G181：互斥队列等待期间语义修订 ⇒ runtime 拖拽零派发', async () => {
  const legacy = process.env.DSH_FORCE_LEGACY_SYSTEM;
  delete process.env.DSH_FORCE_LEGACY_SYSTEM;
  backend._reset_forTests();
  let releaseType!: () => void;
  let enteredType!: () => void;
  const typeEntered = new Promise<void>(resolve => { enteredType = resolve; });
  const typeReleased = new Promise<void>(resolve => { releaseType = resolve; });
  let drags = 0;
  backend._setAdapterForTests({
    getDisplays: async () => ({ ok: true, value: { displays: [{ name: 'stable', x: 0, y: 0, width: 1920, height: 1080 }] } }),
    health: async () => ({ ok: true, value: { screen: { width: 1920, height: 1080 } } }),
    typeText: async () => {
      enteredType();
      await typeReleased;
      return { ok: true, value: {} };
    },
    dragMouse: async () => { drags++; return { ok: true, value: {} }; },
  } as never);
  let spec: GoalSpec = { goal: '移动当前文件', successCriteria: ['移动到文件夹A'] };
  try {
    const { execute } = makeExecute({
      spec: () => spec,
      preDispatchFrameHash: async () => H0,
      drag: async (sx, sy, ex, ey, size, guard) => {
        await system.dragMouse({ x: sx, y: sy }, { x: ex, y: ey }, undefined, size, guard);
        return { ok: true };
      },
    });
    const blockedType = system.typeText('hold');
    await typeEntered;
    const pending = execute({
      kind: 'drag', target: { bbox: { x0: 240, y0: 180, x1: 272, y1: 204 }, center: { x: 256, y: 192 }, label: '文件' },
      payload: { end: { x: 400, y: 300 } },
      rationale: 't', expectedEffect: 't', utility: 0.5, riskTier: 'benign',
    });
    await new Promise<void>(resolve => setImmediate(resolve));
    spec = { ...spec, successCriteria: ['移动到文件夹B'] };
    releaseType();
    await blockedType;
    const out = await pending;
    assert.equal(drags, 0, '队列释放时旧语义决策不得拖拽');
    assert.equal(out.outcome, 'no_effect');
    assert.equal(out.dispatchFreshness, 'stale');
  } finally {
    releaseType();
    backend._reset_forTests();
    if (legacy === undefined) delete process.env.DSH_FORCE_LEGACY_SYSTEM;
    else process.env.DSH_FORCE_LEGACY_SYSTEM = legacy;
  }
});

test('D-G181：互斥队列等待期间语义修订 ⇒ type 显式目标聚焦零点击零键入', async () => {
  const legacy = process.env.DSH_FORCE_LEGACY_SYSTEM;
  delete process.env.DSH_FORCE_LEGACY_SYSTEM;
  backend._reset_forTests();
  let releaseType!: () => void;
  let enteredType!: () => void;
  const typeEntered = new Promise<void>(resolve => { enteredType = resolve; });
  const typeReleased = new Promise<void>(resolve => { releaseType = resolve; });
  let clicks = 0;
  backend._setAdapterForTests({
    getDisplays: async () => ({ ok: true, value: { displays: [{ name: 'stable', x: 0, y: 0, width: 1920, height: 1080 }] } }),
    health: async () => ({ ok: true, value: { screen: { width: 1920, height: 1080 } } }),
    typeText: async (_text: string) => {
      enteredType();
      await typeReleased;
      return { ok: true, value: {} };
    },
    clickMouse: async () => { clicks++; return { ok: true, value: {} }; },
  } as never);
  let spec: GoalSpec = { goal: '填写当前表单', successCriteria: ['姓名为Alice'] };
  try {
    const { probe } = makeProbe({
      hit: { available: true, classification: 'control', controlType: 'EditControl' },
    });
    const { execute } = makeExecute({
      snapshot: freshnessSnapshot(),
      spec: () => spec,
      preDispatchFrameHash: async () => H0,
      probe,
      focusedElementRect: async () => ({ available: false }),
    });
    const blockedType = system.typeText('hold');
    await typeEntered;
    const action = clickAction();
    const pending = execute({
      ...action,
      kind: 'type',
      payload: { text: 'Alice', clearFirst: true },
    });
    await new Promise<void>(resolve => setImmediate(resolve));
    spec = { ...spec, successCriteria: ['姓名为Bob'] };
    releaseType();
    await blockedType;
    const out = await pending;
    assert.equal(clicks, 0, '旧目标语义不得在队列释放后聚焦点击');
    assert.equal(out.outcome, 'no_effect');
    assert.equal(out.dispatchFreshness, 'stale');
  } finally {
    releaseType();
    backend._reset_forTests();
    if (legacy === undefined) delete process.env.DSH_FORCE_LEGACY_SYSTEM;
    else process.env.DSH_FORCE_LEGACY_SYSTEM = legacy;
  }
});

test('D-G181：互斥队列等待期间语义修订 ⇒ 宏点击 stale 必须停链且零后续键入', { timeout: 5_000 }, async () => {
  const legacy = process.env.DSH_FORCE_LEGACY_SYSTEM;
  delete process.env.DSH_FORCE_LEGACY_SYSTEM;
  backend._reset_forTests();
  skillLibrary.reset();
  skillLibrary.configure(true, '', 50);
  let releaseType!: () => void;
  let enteredType!: () => void;
  const typeEntered = new Promise<void>(resolve => { enteredType = resolve; });
  const typeReleased = new Promise<void>(resolve => { releaseType = resolve; });
  let clicks = 0;
  const typed: string[] = [];
  backend._setAdapterForTests({
    getDisplays: async () => ({ ok: true, value: { displays: [{ name: 'stable', x: 0, y: 0, width: 1920, height: 1080 }] } }),
    health: async () => ({ ok: true, value: { screen: { width: 1920, height: 1080 } } }),
    typeText: async ({ text }: { text: string }) => {
      typed.push(text);
      if (text === 'hold') {
        enteredType();
        await typeReleased;
      }
      return { ok: true, value: {} };
    },
    clickMouse: async () => { clicks++; return { ok: true, value: {} }; },
  } as never);
  let spec: GoalSpec = { goal: '执行当前归档流程', successCriteria: ['归档到文件夹A'] };
  try {
    const skill = skillLibrary.induce('D-G181 宏点击后键入', [
      { tool: 'click_mouse', args: { x: 0.5, y: 0.5, target_description: '目标' } },
      { tool: 'type_text', args: { text: 'must not continue' } },
    ]);
    assert.ok(skill);
    skillLibrary.recordOutcome(skill.id, true);
    const { execute } = makeExecute({
      snapshot: {
        ...snapshotWithWords([{ label: '目标', bbox: { x0: 200, y0: 160, x1: 312, y1: 224 } }]),
        dhash: H0,
      },
      spec: () => spec,
      preDispatchFrameHash: async () => H0,
    });
    const blockedType = system.typeText('hold');
    await typeEntered;
    const pending = execute({
      kind: 'macro',
      payload: { skillId: skill.id },
      rationale: 't', expectedEffect: 't', utility: 0.5, riskTier: 'benign',
    });
    await new Promise<void>(resolve => setImmediate(resolve));
    spec = { ...spec, successCriteria: ['归档到文件夹B'] };
    releaseType();
    await blockedType;
    const out = await pending;
    assert.equal(clicks, 0, '旧语义宏点击不得派发');
    assert.deepEqual(typed, ['hold'], '宏首步 stale 后不得继续键入');
    assert.equal(out.outcome, 'no_effect');
    assert.equal(out.dispatchFreshness, 'stale');
    assert.match(out.note ?? '', /dispatch-stale/);
  } finally {
    releaseType();
    skillLibrary.reset();
    backend._reset_forTests();
    if (legacy === undefined) delete process.env.DSH_FORCE_LEGACY_SYSTEM;
    else process.env.DSH_FORCE_LEGACY_SYSTEM = legacy;
  }
});

test('D-G181：宏队列守卫判 stale 后规格瞬态回退也不得复活旧链', async () => {
  const legacy = process.env.DSH_FORCE_LEGACY_SYSTEM;
  delete process.env.DSH_FORCE_LEGACY_SYSTEM;
  skillLibrary.configure(true, '', 50);
  const initialSpec: GoalSpec = { goal: '执行当前归档流程', successCriteria: ['归档到文件夹A'] };
  let spec = initialSpec;
  let guardCalls = 0;
  let clicks = 0;
  const typed: string[] = [];
  const restore = patchSystem({
    getScreenSize: async () => ({ width: 1920, height: 1080 }),
    clickMouse: async (
      _x: number, _y: number, _button: string, _count: 1 | 2,
      _modifiers: readonly string[] | undefined, _size: unknown, guard?: () => void,
    ) => {
      guardCalls++;
      spec = { ...initialSpec, successCriteria: ['归档到文件夹B'] };
      try {
        guard?.();
      } finally {
        spec = initialSpec;
      }
      clicks++;
    },
    typeText: async (text: string) => { typed.push(text); return { ok: true }; },
  });
  try {
    const skill = skillLibrary.induce('D-G181 宏守卫瞬态回退', [
      { tool: 'click_mouse', args: { x: 0.5, y: 0.5, target_description: '目标' } },
      { tool: 'type_text', args: { text: 'must not continue' } },
    ]);
    assert.ok(skill);
    skillLibrary.recordOutcome(skill.id, true);
    const { execute } = makeExecute({
      snapshot: {
        ...snapshotWithWords([{ label: '目标', bbox: { x0: 200, y0: 160, x1: 312, y1: 224 } }]),
        dhash: H0,
      },
      spec: () => spec,
      preDispatchFrameHash: async () => H0,
    });
    const out = await execute({
      kind: 'macro', payload: { skillId: skill.id },
      rationale: 't', expectedEffect: 't', utility: 0.5, riskTier: 'benign',
    });
    assert.equal(guardCalls, 1, `必须真实进入队列内语义守卫：${JSON.stringify(out)}`);
    assert.equal(clicks, 0);
    assert.deepEqual(typed, [], 'catch 必须保留终态，后续 type 不得因供应商回退而执行');
    assert.equal(out.outcome, 'no_effect');
    assert.equal(out.dispatchFreshness, 'stale');
    assert.match(out.note ?? '', /dispatch-stale/);
  } finally {
    restore();
    skillLibrary.reset();
    if (legacy === undefined) delete process.env.DSH_FORCE_LEGACY_SYSTEM;
    else process.env.DSH_FORCE_LEGACY_SYSTEM = legacy;
  }
});

for (const stepCase of [
  { tool: 'type_text', args: { text: 'must not type' } },
  { tool: 'scroll_page', args: { direction: 'down', amount: 3 } },
  { tool: 'press_hotkey', args: { keys: ['f5'] } },
]) {
  test(`D-G181：宏 ${stepCase.tool} 队列内语义修订零派发并停链`, async () => {
    const legacy = process.env.DSH_FORCE_LEGACY_SYSTEM;
    delete process.env.DSH_FORCE_LEGACY_SYSTEM;
    skillLibrary.configure(true, '', 50);
    const initialSpec: GoalSpec = { goal: '执行当前归档流程', successCriteria: ['归档到文件夹A'] };
    let spec = initialSpec;
    let guardCalls = 0;
    let clicks = 0;
    let dispatches = 0;
    const enterGuard = (guard?: () => void): void => {
      guardCalls++;
      spec = { ...initialSpec, successCriteria: ['归档到文件夹B'] };
      try {
        guard?.();
      } finally {
        spec = initialSpec;
      }
    };
    const restore = patchSystem({
      getScreenSize: async () => ({ width: 1920, height: 1080 }),
      clickMouse: async () => { clicks++; },
      typeText: async (
        _text: string, _clearFirst: boolean, _surface: string | undefined, guard?: () => void,
      ) => { enterGuard(guard); dispatches++; },
      scroll: async (
        _direction: string, _amount: number, _surface: string | undefined, guard?: () => void,
      ) => { enterGuard(guard); dispatches++; },
      pressHotkey: async (
        _keys: string[], _surface: string | undefined, guard?: () => void,
      ) => { enterGuard(guard); dispatches++; },
    });
    try {
      const skill = skillLibrary.induce(`D-G181 ${stepCase.tool} 队列语义守卫`, [
        stepCase,
        { tool: 'click_mouse', args: { x: 0.5, y: 0.5, target_description: '目标' } },
      ]);
      assert.ok(skill);
      skillLibrary.recordOutcome(skill.id, true);
      const { execute } = makeExecute({
        snapshot: {
          ...snapshotWithWords([{ label: '目标', bbox: { x0: 200, y0: 160, x1: 312, y1: 224 } }]),
          dhash: H0,
        },
        spec: () => spec,
        preDispatchFrameHash: async () => H0,
      });
      const out = await execute({
        kind: 'macro', payload: { skillId: skill.id },
        rationale: 't', expectedEffect: 't', utility: 0.5, riskTier: 'benign',
      });
      assert.equal(guardCalls, 1, `必须传入队列内语义守卫：${JSON.stringify(out)}`);
      assert.equal(dispatches, 0);
      assert.equal(clicks, 0, 'stale 必须保留终态，后续点击不得执行');
      assert.equal(out.outcome, 'no_effect');
      assert.equal(out.dispatchFreshness, 'stale');
      assert.match(out.note ?? '', /dispatch-stale/);
    } finally {
      restore();
      skillLibrary.reset();
      if (legacy === undefined) delete process.env.DSH_FORCE_LEGACY_SYSTEM;
      else process.env.DSH_FORCE_LEGACY_SYSTEM = legacy;
    }
  });
}

test('D-G135：派发前异步取帧期间语义修订 ⇒ 指纹不变也零点击', async () => {
  const world = patchWorld();
  let spec: GoalSpec = { goal: '按当前限额付款', successCriteria: ['提交金额80'] };
  try {
    const { execute } = makeExecute({
      snapshot: freshnessSnapshot(),
      spec: () => spec,
      preDispatchFrameHash: async () => {
        spec = { ...spec, successCriteria: ['提交金额50'] };
        return H0;
      },
    });
    const out = await execute(clickAction());
    assert.equal(world.clicks.length, 0, '同坐标旧目标不得跨语义修订派发');
    assert.equal(out.outcome, 'no_effect');
    assert.equal(out.dispatchFreshness, 'stale');
    assert.match(out.note ?? '', /目标语义已修订/);
  } finally {
    world.restore();
  }
});

test('D-G135：无视觉取帧端口时尺寸读取期间语义修订仍零点击', async () => {
  const world = patchWorld();
  let spec: GoalSpec = { goal: '按当前限额付款', successCriteria: ['提交金额80'] };
  const restoreSize = patchSystem({
    getScreenSize: async () => {
      spec = { ...spec, successCriteria: ['提交金额50'] };
      return { width: 1920, height: 1080 };
    },
  });
  try {
    const { execute } = makeExecute({ snapshot: freshnessSnapshot(), spec: () => spec });
    const out = await execute(clickAction());
    assert.equal(world.clicks.length, 0);
    assert.equal(out.outcome, 'no_effect');
    assert.equal(out.dispatchFreshness, 'stale');
    assert.match(out.note ?? '', /目标语义已修订/);
  } finally {
    restoreSize();
    world.restore();
  }
});

test('D-G135：语义签名不可判时不得以 null 相等放行点击', async () => {
  const world = patchWorld();
  let failSpecRead = false;
  try {
    const { execute } = makeExecute({
      snapshot: freshnessSnapshot(),
      spec: () => {
        if (failSpecRead) throw new Error('spec unavailable');
        return { goal: '按当前限额付款', successCriteria: ['提交金额80'] };
      },
      preDispatchFrameHash: async () => H0,
    });
    failSpecRead = true;
    const out = await execute(clickAction());
    assert.equal(world.clicks.length, 0, '语义不可判不得盲发');
    assert.equal(out.outcome, 'no_effect');
    assert.equal(out.dispatchFreshness, 'stale');
    assert.match(out.note ?? '', /目标语义已修订/);
  } finally {
    world.restore();
  }
});

test('D-G135：语义读取异常或 null 时构造不抛且物理动作拒发', async () => {
  for (const read of [
    (): GoalSpec => { throw new Error('spec unavailable'); },
    (() => null) as unknown as () => GoalSpec,
  ]) {
    const world = patchWorld();
    try {
      let execute: ReturnType<typeof makeExecute>['execute'] | undefined;
      assert.doesNotThrow(() => { execute = makeExecute({ spec: read }).execute; }, '规格读取故障不得击穿非抛契约');
      const out = await execute!(clickAction());
      assert.equal(world.clicks.length, 0, '语义不可判不得盲发');
      assert.equal(out.outcome, 'no_effect');
      assert.equal(out.dispatchFreshness, 'stale');
      assert.match(out.note ?? '', /目标语义已修订/);
    } finally {
      world.restore();
    }
  }
});

test('D-G135：派发后采样期间语义抛错或变 null 均零派发', async () => {
  for (const fail of ['throw', 'null'] as const) {
    const world = patchWorld();
    let failRead = false;
    try {
      const { execute } = makeExecute({
        snapshot: freshnessSnapshot(),
        spec: () => {
          if (!failRead) return { goal: '按当前限额付款', successCriteria: ['提交金额80'] };
          if (fail === 'throw') throw new Error('spec unavailable');
          return null as unknown as GoalSpec;
        },
        preDispatchFrameHash: async () => { failRead = true; return H0; },
      });
      const out = await execute(clickAction());
      assert.equal(world.clicks.length, 0, `${fail} 后采样不可判必须拒发`);
      assert.equal(out.outcome, 'no_effect');
      assert.equal(out.dispatchFreshness, 'stale');
    } finally {
      world.restore();
    }
  }
});

test('D-G181：网格重试前世界变化 ⇒ 第二次点击零派发', async () => {
  const world = patchWorld();
  try {
    const { probe } = makeProbe({ samples: [S(H0, H0, 1), S(H0, H0, 2), S(H0, H0, 3), S(H0, H0, 4)] });
    const hashes = [H0, B(1)];
    let freshnessCalls = 0;
    const { execute } = makeExecute({
      snapshot: freshnessSnapshot(),
      probe,
      preDispatchFrameHash: async () => hashes[Math.min(freshnessCalls++, hashes.length - 1)],
    });
    const out = await execute(clickAction());
    assert.equal(freshnessCalls, 2, '首发与每次重试派发前都必须复核');
    assert.equal(world.clicks.length, 1, '变化后禁止网格邻位盲点');
    assert.equal(out.outcome, 'no_effect');
    assert.equal(out.dispatchFreshness, undefined, '已有物理效果的部分动作不得伪报零派发');
    assert.match(out.note ?? '', /新鲜度|画面已变化/);
  } finally {
    world.restore();
  }
});

test('D-G181：type/scroll/hotkey/drag 内层变化均零物理派发', async t => {
  const cases: Array<{ name: string; action: PolicyAction; count: (w: ReturnType<typeof patchWorld>, dragCalls: number) => number }> = [
    { name: 'type', action: physicalAction('type', { text: 'hello' }), count: w => w.typed.length },
    { name: 'scroll', action: physicalAction('scroll', { direction: 'down', amount: 2 }), count: w => w.scrolled.length },
    { name: 'hotkey', action: physicalAction('hotkey', { keys: ['ctrl', 'a'] }), count: w => w.hotkeys.length },
    { name: 'drag', action: physicalAction('drag', { end: { x: 200, y: 200 } }, { center: { x: 100, y: 100 } }), count: (_w, dragCalls) => dragCalls },
  ];
  for (const c of cases) {
    await t.test(c.name, async () => {
      const world = patchWorld();
      let dragCalls = 0;
      try {
        const { execute } = makeExecute({
          snapshot: freshnessSnapshot(),
          preDispatchFrameHash: async () => B(1),
          drag: async () => { dragCalls++; return { ok: true }; },
        });
        const out = await execute(c.action);
        assert.equal(c.count(world, dragCalls), 0, `${c.name} 不得盲发`);
        assert.equal(out.outcome, 'no_effect');
        assert.match(out.note ?? '', /新鲜度|画面已变化/);
      } finally {
        world.restore();
      }
    });
  }
});

test('D-G181：内层指纹端口挂起按上限收敛且零派发', { timeout: 500 }, async () => {
  const world = patchWorld();
  try {
    const { execute } = makeExecute({
      snapshot: freshnessSnapshot(),
      preDispatchFrameHash: async () => new Promise<string | null>(() => {}),
      preDispatchTimeoutMs: 5,
    });
    const out = await execute(clickAction());
    assert.equal(world.clicks.length, 0);
    assert.equal(out.outcome, 'no_effect');
    assert.match(out.note ?? '', /新鲜度|不可判/);
  } finally {
    world.restore();
  }
});

// ─── A2：ROI 区域化验证 ───

test('A2 正：动作点 ROI 区域指纹变 ⇒ progress（免全帧截屏）', async () => {
  const world = patchWorld();
  try {
    // 样本序：before(H0) → 稳态门 g1(B10)/g2(B12)（门内距离 2 ≤ 2 判稳，g2 为 after 帧）
    const { probe } = makeProbe({ samples: [S(H0, H0, 1), S(B(10), B(10), 2), S(B(12), B(12), 3)] });
    const { execute, getCaptures } = makeExecute({ probe });
    const out = await execute(clickAction());
    assert.equal(out.outcome, 'progress');
    assert.ok(out.verification, 'verification 明细在场');
    assert.equal(out.verification?.roiChanged, true, 'ROI 区域指纹判变');
    assert.equal(out.verification?.fullscreenChanged, true);
    assert.equal(out.verification?.noise, false);
    assert.equal(out.verification?.steady, true, '稳态门判稳');
    assert.equal(world.clicks.length, 1);
    assert.equal(world.clicks[0].x, 960);
    assert.equal(world.clicks[0].y, 540);
    assert.equal(getCaptures(), 0, '探针路径未到抽查期 ⇒ 零全帧截屏');
  } finally {
    world.restore();
  }
});

test('A2 反：全屏变而 ROI 不动 ⇒ 判噪声（no_effect，防时钟/闪烁假阳性）', async () => {
  const world = patchWorld();
  try {
    // 全屏 B12 变化，区域指纹恒 H0；frameDiff 无变化区
    const { probe } = makeProbe({
      samples: [S(H0, H0, 1), S(B(10), H0, 2), S(B(12), H0, 3)],
      regions: [],
    });
    const { execute } = makeExecute({ probe });
    const out = await execute(clickAction());
    assert.equal(out.outcome, 'no_effect', '噪声不算进展');
    assert.equal(out.verification?.noise, true);
    assert.equal(out.verification?.roiChanged, false);
    assert.equal(out.verification?.expectedHit, false);
    assert.equal(out.verification?.fullscreenChanged, true);
    assert.ok(out.note?.includes('判噪声'), 'note 如实记噪声判决');
  } finally {
    world.restore();
  }
});

test('A2 结构读回：ROI 噪声但 UIA 目标控件身份变化 ⇒ progress', async () => {
  const world = patchWorld();
  const before = { available: true, classification: 'control' as const, controlType: 'ButtonControl', name: 'BACK' };
  const after = { available: true, classification: 'unknown' as const, controlType: null };
  try {
    const { probe, calls } = makeProbe({
      samples: [S(H0, H0, 1), S(B(10), H0, 2), S(B(12), H0, 3)],
      hits: [before, after],
      regions: [],
    });
    const { execute } = makeExecute({ probe, w1: { clickRetryMax: 0 } });
    const action = clickAction();
    action.target = { ...action.target!, label: 'BACK' };
    const out = await execute(action);
    assert.equal(out.outcome, 'progress');
    assert.equal(out.physicalDispatches, 1);
    assert.equal(out.verification?.noise, false);
    assert.equal(out.verification?.fullscreenChanged, true);
    assert.equal(calls.hits, 2, '点击前精确命中与点击后结构读回各一次');
    assert.match(out.note ?? '', /UIA 目标控件身份变化/);
  } finally {
    world.restore();
  }
});

test('A2 结构读回：像素未检测到变化但 UIA 身份变化仍可确认推进', async () => {
  const world = patchWorld();
  const before = { available: true, classification: 'control' as const, controlType: 'ButtonControl', name: 'BACK' };
  const after = { available: true, classification: 'unknown' as const, controlType: null };
  try {
    const { probe, calls } = makeProbe({
      samples: [S(H0, H0, 1), S(H0, H0, 2), S(H0, H0, 3)],
      hits: [before, after],
      regions: [],
    });
    const { execute } = makeExecute({ probe, w1: { clickRetryMax: 0 } });
    const action = clickAction();
    action.target = { ...action.target!, label: 'BACK' };
    const out = await execute(action);
    assert.equal(out.outcome, 'progress');
    assert.equal(out.verification?.fullscreenChanged, false);
    assert.equal(calls.hits, 2);
  } finally {
    world.restore();
  }
});

test('A2 结构读回：身份不变、读回不可用或点击前不精确均不得升级', async () => {
  const world = patchWorld();
  const before = { available: true, classification: 'control' as const, controlType: 'ButtonControl', name: 'BACK' };
  const cases: Array<{ hits: ProbeHit[]; expectedHits: number }> = [
    { hits: [before, before], expectedHits: 2 },
    { hits: [before, { available: false, classification: 'unavailable', controlType: null }], expectedHits: 2 },
    { hits: [{ ...before, name: '其他' }, { available: true, classification: 'unknown', controlType: null }], expectedHits: 1 },
  ];
  try {
    for (const item of cases) {
      const { probe, calls } = makeProbe({
        samples: [S(H0, H0, 1), S(B(10), H0, 2), S(B(12), H0, 3)],
        hits: item.hits,
        regions: [],
      });
      const { execute } = makeExecute({ probe, w1: { clickRetryMax: 0 } });
      const action = clickAction();
      action.target = { ...action.target!, label: 'BACK' };
      const out = await execute(action);
      assert.equal(out.outcome, 'no_effect');
      assert.equal(out.verification?.noise, true);
      assert.equal(calls.hits, item.expectedHits);
    }
  } finally {
    world.restore();
  }
});

test('A2 反：世界真静止（全屏与 ROI 皆未动）⇒ 平凡 no_effect 非噪声', async () => {
  const world = patchWorld();
  try {
    const { probe } = makeProbe({ samples: [S(H0, H0, 1), S(H0, H0, 2), S(H0, H0, 3)] });
    const { execute } = makeExecute({ probe });
    const out = await execute(clickAction());
    assert.equal(out.outcome, 'no_effect');
    assert.equal(out.verification?.noise, false);
    assert.equal(out.verification?.roiChanged, false);
  } finally {
    world.restore();
  }
});

test('A2 正：frameDiff 变化区与预期区域交叠 ⇒ progress（区域指纹缺席时第二证补位）', async () => {
  const world = patchWorld();
  try {
    // 区域指纹全程 null ⇒ roiChanged null；变化区（归一化 0.45–0.55 方框）与
    // 目标框（0.391–0.609 × 0.417–0.583）交叠 ⇒ expectedHit true
    const { probe, calls } = makeProbe({
      samples: [S(H0, null, 1), S(H0, null, 2), S(H0, null, 3)],
      regions: [{ x: 864, y: 486, width: 192, height: 108 }],
    });
    const { execute } = makeExecute({ probe });
    const out = await execute(clickAction());
    assert.equal(out.outcome, 'progress');
    assert.equal(out.verification?.roiChanged, null, '区域指纹缺席');
    assert.equal(out.verification?.expectedHit, true, '交叠命中');
    assert.equal(calls.diffs, 1, 'frameDiff 恰调用一次');
  } finally {
    world.restore();
  }
});

test('A2 正：ROI 内 OCR 词级标签集变 ⇒ progress（第三证补位）', async () => {
  const world = patchWorld();
  try {
    const { probe } = makeProbe({ samples: [S(H0, null, 1), S(H0, null, 2), S(H0, null, 3)], regions: [] });
    const { execute, getCaptures } = makeExecute({
      probe,
      snapshot: snapshotWithWords([{ label: '旧词', bbox: { x0: 236, y0: 188, x1: 276, y1: 196 } }]),
      readWords: async () => [
        { label: '新词', bbox: { x0: 240, y0: 180, x1: 270, y1: 210 }, confidence: 0.9 },
      ],
    });
    const out = await execute(clickAction());
    assert.equal(out.outcome, 'progress');
    assert.equal(out.verification?.roiOcrChanged, true, 'ROI 词集判变');
    assert.equal(out.verification?.roiChanged, null);
    assert.ok(getCaptures() >= 1, 'OCR 补位需要一次全帧截屏');
  } finally {
    world.restore();
  }
});

test('A2 反：ROI 内 OCR 词未变 ⇒ no_effect（OCR 证据在场 ⇒ 不降级）', async () => {
  const world = patchWorld();
  try {
    const { probe } = makeProbe({ samples: [S(H0, null, 1), S(H0, null, 2), S(H0, null, 3)], regions: [] });
    const { execute } = makeExecute({
      probe,
      snapshot: snapshotWithWords([{ label: '旧词', bbox: { x0: 236, y0: 188, x1: 276, y1: 196 } }]),
      readWords: async () => [
        { label: '旧词', bbox: { x0: 240, y0: 180, x1: 270, y1: 210 }, confidence: 0.9 },
      ],
    });
    const out = await execute(clickAction());
    assert.equal(out.outcome, 'no_effect');
    assert.equal(out.verification?.roiOcrChanged, false);
    assert.ok(!out.verification?.degraded.includes('roi'), 'OCR 证据在场 ⇒ 不记 roi 降级');
  } finally {
    world.restore();
  }
});

test('A2 降级：探针缺席 ⇒ 诚实回退全屏 dhash（degraded 记 roi，行为与接线前一致）', async () => {
  const world = patchWorld();
  try {
    const { execute, getCaptures } = makeExecute({}); // 无探针
    const out = await execute(clickAction());
    assert.equal(out.outcome, 'progress', '旧管线：before 帧缺席 ⇒ 首见世界判变');
    assert.ok(out.verification?.degraded.includes('roi'));
    assert.equal(getCaptures(), 1, '降级路径恰一次截屏');
    assert.ok(out.note?.includes('点击像素 (960, 540)'), '点击 note 旧格式保持');
  } finally {
    world.restore();
  }
});

test('A2 降级：无 OCR 证据时元素缺席不得伪报世界变化', async () => {
  const world = patchWorld();
  try {
    const snap = snapshotWithWords([{ label: '目标', bbox: { x0: 200, y0: 160, x1: 312, y1: 224 } }]);
    const { execute } = makeExecute({ snapshot: snap, dhashOf: async () => snap.dhash, readWords: async () => [] });
    const out = await execute(clickAction());
    assert.equal(out.outcome, 'no_effect', '后帧零元素是感知缺席，不是 1→0 的结构突变');
    assert.equal(out.verification?.fullscreenChanged, false);
    assert.equal(world.clicks.length, 1);
  } finally {
    world.restore();
  }
});

test('A2 降级：探针采样失败 ⇒ 回退截屏管线并记 steady-sample', async () => {
  const world = patchWorld();
  try {
    const { probe } = makeProbe({ samples: [] }); // 样本耗尽 ⇒ null
    const { execute, getCaptures } = makeExecute({ probe });
    const out = await execute(clickAction());
    assert.equal(out.outcome, 'progress');
    assert.ok(out.verification?.degraded.includes('steady-sample'));
    assert.ok(out.verification?.degraded.includes('roi'));
    assert.equal(getCaptures(), 1);
    assert.ok(out.note?.includes('W1降级'));
  } finally {
    world.restore();
  }
});

test('A2：type 动作 ROI = 外推焦点（焦点源注入），ROI 变 ⇒ progress', async () => {
  const world = patchWorld();
  try {
    const { probe } = makeProbe({ samples: [S(H0, H0, 1), S(B(10), B(10), 2), S(B(12), B(12), 3)] });
    const { focus } = fakeFocus({ x: 0.5, y: 0.5 });
    const { execute } = makeExecute({ probe, focus });
    const out = await execute({
      kind: 'type', payload: { text: 'hello' },
      rationale: 't', expectedEffect: 't', utility: 0.5, riskTier: 'benign',
    });
    assert.equal(out.outcome, 'progress');
    assert.equal(out.verification?.roiChanged, true);
    assert.deepEqual(world.typed, ['hello']);
  } finally {
    world.restore();
  }
});

// ─── Δ 纪元（凭据律补全）：自主环 policy type 动作的凭据闸（宪法→riskGate 委托接线） ───
// 病灶：policy 执行面 handleType 直通 system.typeText，凭据文本零拦截 —— 宪法
//（autonomyConstitution.ts 分权制衡律）把凭据代输显式委托 riskGate 独立管辖，但
// policy 执行面从未 invoke；宏步经 gateMacroStepFor 已闸（ΠΑΝ-56-b 同律钉），
// policy 面漏闸 = 兄弟不对称。手工 typeText / 宏步 / 重放三面同律拦截的凭据文本，
// 自主环 policy 面此前照常上屏（system.typeText 无凭据兜底）。
test('Δ 凭据律：policy type 携凭据文本 ⇒ 不派发（leet 归一命中，与手工/宏步同律）', async () => {
  const world = patchWorld();
  focusTracker.clear();
  try {
    const { execute } = makeExecute({});
    // leet 凭据（p@ssw0rd → password）：criterion.includes('密码') 窄防御与宪法
    // 危险词扫描皆不命中，唯 riskGate 归一匹配命中 —— 正是 policy 面漏闸的凭据。
    const out = await execute({
      kind: 'type', payload: { text: 'MyP@ssw0rd123' },
      rationale: 't', expectedEffect: 't', utility: 0.5, riskTier: 'benign',
    });
    assert.notEqual(out.outcome, 'progress', '凭据代输不派发（fail-closed）');
    assert.deepEqual(world.typed, [], '凭据文本绝不上屏（system.typeText 零调用）');
    assert.match(out.note ?? '', /凭据|sensitive-input/, '拦截话术诚实归因');
    // 明文凭据同律拦截
    await execute({
      kind: 'type', payload: { text: 'password123' },
      rationale: 't', expectedEffect: 't', utility: 0.5, riskTier: 'benign',
    });
    assert.deepEqual(world.typed, [], '明文凭据亦不派发');
    // 对照：普通文本照常键入（benign 零回归 —— 凭据闸不误伤）
    await execute({
      kind: 'type', payload: { text: '普通备注' },
      rationale: 't', expectedEffect: 't', utility: 0.5, riskTier: 'benign',
    });
    assert.deepEqual(world.typed, ['普通备注'], '普通文本照常键入（凭据闸不误伤 benign）');
  } finally {
    world.restore();
    focusTracker.clear();
  }
});

// ─── Δ 纪元（凭据孪生律补全）：自主环 policy hotkey 闸门 + 敏感焦点标记 ───
// 病灶（#49 明载后续窗口）：① handleHotkey 直通 system.pressHotkey 零闸门 ——
// 敏感焦点上 ctrl+v 把剪贴板粘进凭据框（judgeHotkeyFace ② 的键盘孪生闸在
// policy 面缺席；手工 pressHotkey / 宏步 gateMacroStepFor / 重放 replayOneTraced
// 三面同律拦截）；② 自主环 click/drag 落点登记恒 sensitive=false —— 纯自主会话
// 焦点永不被标记敏感，judgeTypeFace/judgeHotkeyFace 的焦点通道结构性死亡
//（手工 clickMouse focusRegisterStage / dragMouse sensitiveEnd 按描述凭据语义
// 标记，policy 面漏标 = 兄弟不对称）。
test('Δ 凭据孪生律：policy hotkey 敏感焦点 ctrl+v 不派发 / 危险上下文需审批 / benign 照常', async () => {
  const world = patchWorld();
  focusTracker.clear();
  try {
    const { execute } = makeExecute({});
    const hotkey = (keys: string[], context_description?: string): PolicyAction => ({
      kind: 'hotkey',
      payload: { keys, ...(context_description !== undefined ? { context_description } : {}) },
      rationale: 't', expectedEffect: 't', utility: 0.5, riskTier: 'benign',
    });
    // 敏感焦点在场（手工点击密码框的共享微状态 —— focusTracker 跨工具契约）
    focusTracker.set(0.5, 0.5, true);
    const out = await execute(hotkey(['ctrl', 'v']));
    assert.notEqual(out.outcome, 'progress', '敏感焦点粘贴不派发（fail-closed）');
    assert.deepEqual(world.hotkeys, [], 'ctrl+v 绝不落在凭据框（system.pressHotkey 零调用）');
    assert.match(out.note ?? '', /sensitive-input|凭据/, '拦截话术诚实归因');
    // 对照：同一敏感焦点上 ctrl+c（复制非粘贴）照常派发 —— ② 只辖粘贴面
    await execute(hotkey(['ctrl', 'c']));
    assert.deepEqual(world.hotkeys, [['ctrl', 'c']], '复制和弦不误伤（粘贴面专属律）');
    // 危险上下文 enter 激活（ΠΑΝ-12 ③ 同律：自主环无审批令牌可消费 ⇒ 拒绝派发）
    const out2 = await execute(hotkey(['enter'], '删除订单确认对话框'));
    assert.notEqual(out2.outcome, 'progress', '危险上下文热键不派发');
    assert.match(out2.note ?? '', /irreversible-action|危险/, '拦截话术诚实归因');
    // 恢复键豁免（R5-1 同律：自述含「删除」描述的是被恢复对象）
    await execute(hotkey(['ctrl', 'z'], '删除订单确认对话框'));
    assert.deepEqual(world.hotkeys[1], ['ctrl', 'z'], 'undo 恢复和弦豁免照常派发');
    // 焦点 cleared ⇒ ctrl+v 照常派发（敏感焦点律不越权于无标记世界）
    focusTracker.clear();
    await execute(hotkey(['ctrl', 'v']));
    assert.deepEqual(world.hotkeys[2], ['ctrl', 'v'], '无敏感焦点 ⇒ 粘贴照常（零回归）');
    assert.equal(world.hotkeys.length, 3, '被拦的两步零派发');
  } finally {
    world.restore();
    focusTracker.clear();
  }
});

test('D-G209: runtime 快捷键判据只在精确键且真实派发后回填', async () => {
  const world = patchWorld();
  focusTracker.clear();
  try {
    const spec: GoalSpec = { goal: '复制文件', successCriteria: ['HOTKEY Ctrl+C', 'HOTKEY Ctrl+V'] };
    const { execute } = makeExecute({ spec });
    const hit = await execute(physicalAction('hotkey', { keys: ['ctrl', 'c'] }));
    assert.equal(hit.outcome, 'progress');
    assert.deepEqual(hit.criteriaEvidence, [{ index: 0, status: 'met' }]);

    const miss = await execute(physicalAction('hotkey', { keys: ['ctrl', 'x'] }));
    assert.equal(miss.criteriaEvidence, undefined, '错键不得回填 Ctrl+C 判据');

    const staleExecute = makeExecute({
      spec,
      snapshot: snapshotWithWords([]),
      preDispatchFrameHash: async () => B(1),
    }).execute;
    const stale = await staleExecute(physicalAction('hotkey', { keys: ['ctrl', 'c'] }));
    assert.equal(stale.dispatchFreshness, 'stale');
    assert.equal(stale.criteriaEvidence, undefined, 'freshness 拒绝不得回填判据');
    assert.deepEqual(world.hotkeys, [['ctrl', 'c'], ['ctrl', 'x']], '被拒步骤零物理派发');
  } finally {
    world.restore();
    focusTracker.clear();
  }
});

function snapshotWithRenameButtons(count: number): WorldSnapshot {
  return composeSnapshot({
    width: 512,
    height: 384,
    dhash: H0,
    vlmElements: Array.from({ length: count }, (_, index) => ({
      id: `rename-${index}`,
      label: index === 0 ? '重命名\u200B' : 'rename',
      role: 'button',
      bbox: { x0: 100 + index * 20, y0: 20, x1: 140 + index * 20, y1: 40 },
      center: { x: 120 + index * 20, y: 30 },
      confidence: 0.95,
      source: 'vlm' as const,
    })),
  });
}

test('D-G214: F2 进入编辑态才成功，其他热键零额外观察', async () => {
  const world = patchWorld();
  focusTracker.clear();
  try {
    let focusReads = 0;
    const { execute, sleeps } = makeExecute({
      spec: { goal: '重命名文件', successCriteria: ['HOTKEY F2'] },
      focusedElementRect: async () => {
        focusReads++;
        return focusReads === 1
          ? { available: true, control_type: 'ListItemControl', rect: { x: 0.1, y: 0.1, width: 0.2, height: 0.02 } }
          : { available: true, control_type: 'EditControl', rect: { x: 0.1, y: 0.1, width: 0.2, height: 0.02 } };
      },
    });
    const renamed = await execute(physicalAction('hotkey', { keys: ['f2'] }));
    assert.equal(renamed.outcome, 'progress');
    assert.deepEqual(world.hotkeys, [['f2']]);
    assert.deepEqual(world.clicks, [], 'F2 已生效时不得点击恢复按钮');
    assert.equal(focusReads, 2, 'F2 前读取列表项焦点，后验读取编辑态');
    assert.deepEqual(sleeps, [], 'F2 立即生效时不得增加睡眠');

    let otherFocusReads = 0;
    const other = makeExecute({
      spec: { goal: '复制文件', successCriteria: ['HOTKEY Ctrl+C'] },
      focusedElementRect: async () => {
        otherFocusReads++;
        return { available: true, control_type: 'EditControl', rect: { x: 0, y: 0, width: 1, height: 1 } };
      },
    });
    const copied = await other.execute(physicalAction('hotkey', { keys: ['ctrl', 'c'] }));
    assert.equal(copied.outcome, 'progress');
    assert.equal(otherFocusReads, 0, '非 F2 热键不得引入焦点观察');
    assert.deepEqual(other.sleeps, [], '非 F2 热键不得增加睡眠');
  } finally {
    world.restore();
    focusTracker.clear();
  }
});

test('D-G214: F2 失败仅点击唯一重命名按钮一次并复核编辑态', async () => {
  const world = patchWorld();
  focusTracker.clear();
  try {
    let focusReads = 0;
    const { execute } = makeExecute({
      spec: { goal: '重命名文件', successCriteria: ['HOTKEY F2'] },
      snapshot: snapshotWithRenameButtons(1),
      focusedElementRect: async () => {
        focusReads++;
        return world.clicks.length > 0
          ? { available: true, control_type: 'EditControl', rect: { x: 0.1, y: 0.1, width: 0.2, height: 0.02 } }
          : { available: true, control_type: 'ListItemControl', rect: { x: 0.1, y: 0.1, width: 0.2, height: 0.02 } };
      },
    });
    const renamed = await execute(physicalAction('hotkey', { keys: ['f2'] }));
    assert.equal(renamed.outcome, 'progress');
    assert.deepEqual(world.hotkeys, [['f2']]);
    assert.deepEqual(world.clicks, [{ x: 450, y: 84 }], '只允许点击唯一重命名按钮中心一次');
    assert.equal(renamed.physicalDispatches, 2, 'F2 与恢复点击各记一次真实派发');
    assert.match(renamed.note ?? '', /重命名按钮/, '恢复归因必须可见');
    assert.ok(focusReads >= 3, '恢复后必须独立复核编辑态');
  } finally {
    world.restore();
    focusTracker.clear();
  }
});

test('D-G214: F2 失败且重命名按钮缺席或重复时零恢复点击', async () => {
  for (const count of [0, 2]) {
    const world = patchWorld();
    focusTracker.clear();
    try {
      const { execute } = makeExecute({
        spec: { goal: '重命名文件', successCriteria: ['HOTKEY F2'] },
        snapshot: snapshotWithRenameButtons(count),
        focusedElementRect: async () => ({ available: true, control_type: 'ListItemControl', rect: { x: 0.1, y: 0.1, width: 0.2, height: 0.02 } }),
      });
      const renamed = await execute(physicalAction('hotkey', { keys: ['f2'] }));
      assert.equal(renamed.outcome, 'no_effect');
      assert.deepEqual(world.hotkeys, [['f2']]);
      assert.deepEqual(world.clicks, [], `重命名按钮数量 ${count} 时不得盲点恢复`);
      assert.equal(renamed.physicalDispatches, 1);
      assert.match(renamed.note ?? '', /未进入编辑态|重命名按钮/, '失败必须诚实归因');
    } finally {
      world.restore();
      focusTracker.clear();
    }
  }
});

test('D-G155: runtime CLICK 判据由真实派发与 UIA 焦点矩形命中结算', async () => {
  const world = patchWorld();
  const spec: GoalSpec = { goal: '聚焦查找框', successCriteria: ['CLICK "目标"'] };
  const targetRect = { x: 200 / 512, y: 160 / 384, width: 112 / 512, height: 64 / 384 };
  try {
    const { execute } = makeExecute({
      spec,
      snapshot: snapshotWithWords([]),
      focusedElementRect: async () => ({ available: true, control_type: 'EditControl', rect: targetRect }),
    });
    const hit = await execute({ ...clickAction(), payload: { criterion: 'CLICK "目标"' } });
    assert.equal(hit.outcome, 'progress');
    assert.equal(hit.physicalDispatches, 1);
    assert.deepEqual(hit.criteriaEvidence, [{ index: 0, status: 'met' }]);

    const wrongFocus = makeExecute({
      spec,
      snapshot: snapshotWithWords([]),
      focusedElementRect: async () => ({
        available: true, control_type: 'EditControl', rect: { x: 0, y: 0, width: 0.01, height: 0.01 },
      }),
    });
    const miss = await wrongFocus.execute({ ...clickAction(), payload: { criterion: 'CLICK "目标"' } });
    assert.equal(miss.criteriaEvidence, undefined, 'UIA 焦点未命中目标不得回填 CLICK');
  } finally {
    world.restore();
  }
});

test('D-G155: runtime 按钮 CLICK 由真实派发与 UIA hitTest 精确控件名结算', async () => {
  const world = patchWorld();
  const spec: GoalSpec = { goal: '关闭替换栏', successCriteria: ['CLICK "目标"'] };
  try {
    const { execute } = makeExecute({
      spec,
      snapshot: snapshotWithWords([]),
      focusedElementRect: async () => ({ available: false }),
      probe: makeProbe({
        hit: { available: true, classification: 'control', controlType: 'ButtonControl', name: '目标' },
      }).probe,
    });
    const hit = await execute({ ...clickAction(), payload: { criterion: 'CLICK "目标"' } });
    assert.equal(hit.outcome, 'progress');
    assert.equal(hit.physicalDispatches, 1);
    assert.deepEqual(hit.criteriaEvidence, [{ index: 0, status: 'met' }]);

    const wrongName = makeExecute({
      spec,
      snapshot: snapshotWithWords([]),
      focusedElementRect: async () => ({ available: false }),
      probe: makeProbe({
        hit: { available: true, classification: 'control', controlType: 'ButtonControl', name: '其他' },
      }).probe,
    });
    const miss = await wrongName.execute({ ...clickAction(), payload: { criterion: 'CLICK "目标"' } });
    assert.equal(miss.criteriaEvidence, undefined, 'hitTest 控件名不精确不得回填 CLICK');
  } finally {
    world.restore();
  }
});

test('D-G212: runtime TYPE 判据只在真实派发且 UIA 焦点值命中后回填', async () => {
  const world = patchWorld();
  const typed: string[] = [];
  const restore = patchSystem({
    typeText: async (text: string) => {
      typed.push(text);
      return { value_match: { available: true, matched: true } };
    },
    uiaValueVerificationAvailable: () => true,
  });
  try {
    const spec: GoalSpec = { goal: '重命名文件', successCriteria: ['TYPE "B-proof"'] };
    const editableFocus = async () => ({ available: true, control_type: 'EditControl', rect: { x: 0.1, y: 0.1, width: 0.2, height: 0.02 } });
    const { execute } = makeExecute({ spec, focusedElementRect: editableFocus });
    const action: PolicyAction = {
      kind: 'type', payload: { text: 'B-proof', clearFirst: true, criterion: 'TYPE "B-proof"' },
      rationale: '测试桩：重命名键入', expectedEffect: 'UIA 值命中',
      utility: 0.9, riskTier: 'benign',
    };
    const hit = await execute(action);
    assert.equal(hit.outcome, 'progress');
    assert.equal(hit.physicalDispatches, 1);
    assert.deepEqual(hit.criteriaEvidence, [{ index: 0, status: 'met' }]);

    const wrong = await execute({ ...action, payload: { ...action.payload, text: 'C-proof' } });
    assert.equal(wrong.criteriaEvidence, undefined, '错文本不得回填 TYPE 判据');

    const staleExecute = makeExecute({
      spec,
      snapshot: snapshotWithWords([]),
      focusedElementRect: editableFocus,
      preDispatchFrameHash: async () => B(1),
    }).execute;
    const stale = await staleExecute(action);
    assert.equal(stale.dispatchFreshness, 'stale');
    assert.equal(stale.criteriaEvidence, undefined, 'freshness 拒绝不得回填 TYPE 判据');
    assert.deepEqual(typed, ['B-proof', 'C-proof'], '被拒步骤零物理派发');

    const beforeBlocked = typed.length;
    const blockedExecute = makeExecute({
      spec,
      focusedElementRect: async () => ({ available: true, control_type: 'ListItemControl', rect: { x: 0.1, y: 0.1, width: 0.2, height: 0.02 } }),
    }).execute;
    const blocked = await blockedExecute(action);
    assert.equal(blocked.outcome, 'no_effect');
    assert.equal(blocked.physicalDispatches, undefined, '列表项焦点上的显式 TYPE 不得伪报物理派发');
    assert.equal(typed.length, beforeBlocked, '显式 TYPE 在非可编辑焦点上必须零派发');
    assert.match(blocked.note ?? '', /可编辑|编辑态/, '拒写原因必须明确');
  } finally {
    restore();
    world.restore();
  }
});

test('D-G161: runtime SCROLL 判据只在真实派发且方向/行数精确匹配后回填', async () => {
  const world = patchWorld();
  try {
    const spec: GoalSpec = { goal: '滚动到底部', successCriteria: ['SCROLL down 5'] };
    const { execute } = makeExecute({ spec });
    const action: PolicyAction = {
      kind: 'scroll', payload: { direction: 'down', amount: 5, criterion: 'SCROLL down 5' },
      rationale: '测试桩：向下滚动', expectedEffect: '显示底部内容',
      utility: 0.9, riskTier: 'benign',
    };
    const hit = await execute(action);
    assert.equal(hit.outcome, 'progress');
    assert.equal(hit.physicalDispatches, 1);
    assert.deepEqual(hit.criteriaEvidence, [{ index: 0, status: 'met' }]);

    const wrong = await execute({ ...action, payload: { ...action.payload, amount: 4 } });
    assert.equal(wrong.criteriaEvidence, undefined, '错行数不得回填 SCROLL 判据');

    const staleExecute = makeExecute({
      spec,
      snapshot: snapshotWithWords([]),
      preDispatchFrameHash: async () => B(1),
    }).execute;
    const stale = await staleExecute(action);
    assert.equal(stale.dispatchFreshness, 'stale');
    assert.equal(stale.criteriaEvidence, undefined, 'freshness 拒绝不得回填 SCROLL 判据');
    assert.deepEqual(world.scrolled, [{ dir: 'down', amount: 5 }, { dir: 'down', amount: 4 }], '被拒步骤零物理派发');
  } finally {
    world.restore();
  }
});

test('D-G162: runtime SCROLL 在全屏 dHash 未变但 OCR 内容集合变化时判 progress', async () => {
  const world = patchWorld();
  try {
    const spec: GoalSpec = { goal: '滚动暴露底部按钮', successCriteria: ['SCROLL down 5'] };
    const before = snapshotWithWords([
      { label: 'SCROLL START', bbox: { x0: 20, y0: 40, x1: 120, y1: 60 } },
      { label: 'SCROLL PROOF', bbox: { x0: 20, y0: 80, x1: 140, y1: 100 } },
    ]);
    const { execute } = makeExecute({
      spec,
      snapshot: before,
      dhashOf: async () => before.dhash,
      readWords: async () => [
        { label: 'APPLY REPORT', bbox: { x0: 40, y0: 300, x1: 160, y1: 324 }, confidence: 0.9 },
      ],
    });
    const result = await execute({
      kind: 'scroll', payload: { direction: 'down', amount: 5, criterion: 'SCROLL down 5' },
      rationale: '测试桩：滚动暴露底部按钮', expectedEffect: '出现 APPLY REPORT',
      utility: 0.9, riskTier: 'benign',
    });
    assert.equal(result.outcome, 'progress');
    assert.equal(result.physicalDispatches, 1);
    assert.deepEqual(result.criteriaEvidence, [{ index: 0, status: 'met' }]);
    assert.match(result.note ?? '', /OCR|内容集合/);
  } finally {
    world.restore();
  }
});

test('D-G162: runtime SCROLL 在 OCR 内容集合未变时保持 no_effect', async () => {
  const world = patchWorld();
  try {
    const spec: GoalSpec = { goal: '滚动空白页', successCriteria: ['SCROLL down 5'] };
    const base = snapshotWithWords([
      { label: 'SCROLL START', bbox: { x0: 20, y0: 40, x1: 120, y1: 60 } },
    ]);
    const before = {
      ...base,
      elements: [
        ...base.elements,
        { label: 'UIA ONLY', role: 'button' as const, bbox: { x0: 200, y0: 200, x1: 260, y1: 240 }, center: { x: 230, y: 220 }, confidence: 0.98, source: 'local' as const, interactive: true },
      ],
    };
    const { execute } = makeExecute({
      spec,
      snapshot: before,
      dhashOf: async () => before.dhash,
      readWords: async () => [
        { label: 'SCROLL START', bbox: { x0: 20, y0: 40, x1: 120, y1: 60 }, confidence: 0.9 },
      ],
    });
    const result = await execute({
      kind: 'scroll', payload: { direction: 'down', amount: 5, criterion: 'SCROLL down 5' },
      rationale: '测试桩：滚动空白页', expectedEffect: '内容不变',
      utility: 0.9, riskTier: 'benign',
    });
    assert.equal(result.outcome, 'no_effect');
    assert.equal(result.criteriaEvidence, undefined);
  } finally {
    world.restore();
  }
});

test('D-G156: runtime TYPE 使用当前模态对话框窗口身份而非固定主窗', async () => {
  const world = patchWorld();
  const expectedWindowIds: Array<string | undefined> = [];
  const restore = patchSystem({
    typeText: async (
      _text: string, _clearFirst: boolean, _surface: string | undefined,
      _guard: unknown, expectedWindowId?: string,
    ) => { expectedWindowIds.push(expectedWindowId); return {}; },
    uiaValueVerificationAvailable: () => false,
  });
  try {
    const { execute } = makeExecute({
      targetWindowId: 'win32:100',
      activeTargetWindowId: () => 'win32:200',
    });
    const out = await execute({
      kind: 'type', payload: { text: 'C:\\temp\\notepad-open-b.txt', clearFirst: true },
      rationale: '测试桩：对话框路径键入', expectedEffect: 'UIA 值命中',
      utility: 0.9, riskTier: 'benign',
    });
    assert.equal(out.outcome, 'progress');
    assert.deepEqual(expectedWindowIds, ['win32:200']);
  } finally {
    restore();
    world.restore();
  }
});

test('D-G209: runtime 点击结果只在真实物理派发后回报次数', async () => {
  const world = patchWorld();
  try {
    const { probe } = makeProbe({
      samples: [S(H0, H0, 1), S(B(10), B(10), 2), S(B(12), B(12), 3)],
    });
    const { execute } = makeExecute({ probe });
    const out = await execute({ ...clickAction(), payload: { criterion: 'CLICK "目标"' } });
    assert.equal(world.clicks.length, 1);
    assert.equal(out.physicalDispatches, 1);
  } finally {
    world.restore();
  }
});

test('Δ 敏感焦点标记：policy click/drag 落点按目标 label 凭据语义标记 —— 后续 type/粘贴同律拦截', async () => {
  const world = patchWorld();
  focusTracker.clear();
  try {
    // 真焦点源（生产接线同件 createExecFocusSource）—— 标记须落进共享微状态
    const { execute } = makeExecute({ focus: createExecFocusSource() });
    const credTarget = { bbox: { x0: 200, y0: 160, x1: 312, y1: 224 }, center: { x: 256, y: 192 }, label: '密码输入框' };
    await execute({
      kind: 'click', target: credTarget,
      rationale: 't', expectedEffect: 't', utility: 0.5, riskTier: 'benign',
    });
    assert.equal(world.clicks.length, 1, '点击照常派发（标记是旁路不拦动作）');
    assert.equal(focusTracker.isSensitive(), true, '凭据语义目标落点标记敏感（手工 focusRegisterStage 同律）');
    // 标记 feed #49 type 闸的焦点通道：benign 文本落在敏感焦点亦不代劳
    const outType = await execute({
      kind: 'type', payload: { text: '普通备注' },
      rationale: 't', expectedEffect: 't', utility: 0.5, riskTier: 'benign',
    });
    assert.notEqual(outType.outcome, 'progress', '敏感焦点上 type 不派发（焦点通道生效）');
    assert.deepEqual(world.typed, [], '文本绝不上屏');
    // 标记 feed hotkey ②：ctrl+v 同律拦截
    const outPaste = await execute({
      kind: 'hotkey', payload: { keys: ['ctrl', 'v'] },
      rationale: 't', expectedEffect: 't', utility: 0.5, riskTier: 'benign',
    });
    assert.notEqual(outPaste.outcome, 'progress', '敏感焦点上 ctrl+v 不派发');
    assert.deepEqual(world.hotkeys, [], '剪贴板绝不粘进凭据框');
    // 对照：benign 目标落点不标记（零回归 —— 标记不误伤）
    focusTracker.clear();
    await execute({
      kind: 'click',
      target: { bbox: { x0: 200, y0: 160, x1: 312, y1: 224 }, center: { x: 256, y: 192 }, label: '目标' },
      rationale: 't', expectedEffect: 't', utility: 0.5, riskTier: 'benign',
    });
    assert.equal(focusTracker.isSensitive(), false, 'benign 目标不标记敏感');
    await execute({
      kind: 'type', payload: { text: '普通备注' },
      rationale: 't', expectedEffect: 't', utility: 0.5, riskTier: 'benign',
    });
    assert.deepEqual(world.typed, ['普通备注'], 'benign 焦点上文本照常键入');
    // drag 终点同律标记（手工 dragMouse sensitiveEnd —— 拖进密码框）
    focusTracker.clear();
    const { execute: executeDrag } = makeExecute({
      focus: createExecFocusSource(),
      drag: async () => ({ ok: true }),
    });
    await executeDrag({
      kind: 'drag', target: credTarget, payload: { end: { x: 400, y: 300 } },
      rationale: 't', expectedEffect: 't', utility: 0.5, riskTier: 'benign',
    });
    assert.equal(focusTracker.isSensitive(), true, '凭据语义拖拽终点标记敏感');
    focusTracker.clear();
    await executeDrag({
      kind: 'drag',
      target: { bbox: { x0: 200, y0: 160, x1: 312, y1: 224 }, center: { x: 256, y: 192 }, label: '滑块' },
      payload: { end: { x: 400, y: 300 } },
      rationale: 't', expectedEffect: 't', utility: 0.5, riskTier: 'benign',
    });
    assert.equal(focusTracker.isSensitive(), false, 'benign 拖拽终点不标记（零回归）');
  } finally {
    world.restore();
    focusTracker.clear();
  }
});

// ─── A3：动作前预检 + 焦点短路 ───

test('A3 正：hitTest 判纯文本且光标无反证 ⇒ 免截屏短路 no_effect', async () => {
  const world = patchWorld();
  try {
    const { probe, calls } = makeProbe({
      samples: [S(H0, H0, 1)],
      hit: { available: true, classification: 'text', controlType: 'TextControl' },
      cursor: 'ibeam',
    });
    const { execute, getCaptures } = makeExecute({ probe });
    const out = await execute(clickAction());
    assert.equal(out.outcome, 'no_effect');
    assert.ok(out.note?.includes('预检否决'), 'note 记预检否决');
    assert.equal(out.physicalDispatches, undefined, '预检否决不得伪造物理派发');
    assert.equal(world.clicks.length, 0, '未派发点击');
    assert.equal(getCaptures(), 0, '免一轮截屏');
    assert.equal(calls.samples, 0, '连帧采样都省了');
    assert.equal(calls.cursors, 1, '光标交叉印证恰一次');
  } finally {
    world.restore();
  }
});

test('A3 反证：hitTest 判文本但光标 hand ⇒ 物理证据优先放行点击', async () => {
  const world = patchWorld();
  try {
    const { probe } = makeProbe({
      samples: [S(H0, H0, 1), S(B(10), B(10), 2), S(B(12), B(12), 3)],
      hit: { available: true, classification: 'text', controlType: 'TextControl' },
      cursor: 'hand',
    });
    const { execute } = makeExecute({ probe });
    const out = await execute(clickAction());
    assert.equal(world.clicks.length, 1, '冲突时按物理证据放行');
    assert.equal(out.outcome, 'progress');
  } finally {
    world.restore();
  }
});

test('A3 容错：hitTest 不可用 / 抛异常 / unknown ⇒ 一律放行（绝不阻塞主路径）', async () => {
  const world = patchWorld();
  try {
    const cases: ProbeScript[] = [
      { hit: { available: false, classification: 'unavailable', controlType: null } },
      { throwHit: true },
      { hit: { available: true, classification: 'unknown', controlType: null } },
    ];
    for (const script of cases) {
      script.samples = [S(H0, H0, 1), S(B(10), B(10), 2), S(B(12), B(12), 3)];
      const { probe } = makeProbe(script);
      const { execute } = makeExecute({ probe });
      const out = await execute(clickAction());
      assert.equal(world.clicks.length, cases.indexOf(script) + 1, '每种降级都放行派发');
      assert.equal(out.outcome, 'progress');
    }
  } finally {
    world.restore();
  }
});

test('A3 容错：Edit 控件虽分类 text 但可点击聚焦 ⇒ 放行', async () => {
  const world = patchWorld();
  try {
    const { probe, calls } = makeProbe({
      samples: [S(H0, H0, 1), S(B(10), B(10), 2), S(B(12), B(12), 3)],
      hit: { available: true, classification: 'text', controlType: 'EditControl' },
    });
    const { execute } = makeExecute({ probe });
    await execute(clickAction());
    assert.equal(world.clicks.length, 1);
    assert.equal(calls.cursors, 0, 'Edit 判定在前 —— 光标印证不必发起');
  } finally {
    world.restore();
  }
});

test('A3 正：同一目标前次无效果且焦点未漂移 ⇒ 第二次点击短路', async () => {
  const world = patchWorld();
  try {
    const { probe, calls } = makeProbe({ samples: [S(H0, H0, 1), S(H0, H0, 2), S(H0, H0, 3)] });
    const { focus, sets } = fakeFocus({ x: 0.1, y: 0.1 });
    const { execute } = makeExecute({ probe, focus, w1: { clickRetryMax: 0 } });
    const first = await execute(clickAction());
    assert.equal(first.outcome, 'no_effect');
    assert.equal(world.clicks.length, 1, '首发真实派发');
    assert.deepEqual(sets, [[0.5, 0.5]], '首发登记焦点落点');
    const samplesAfterFirst = calls.samples;

    const second = await execute(clickAction());
    assert.equal(second.outcome, 'no_effect');
    assert.ok(second.note?.includes('焦点短路'));
    assert.equal(second.physicalDispatches, undefined, '焦点短路不得伪造物理派发');
    assert.equal(world.clicks.length, 1, '同目标第二次免重复派发');
    assert.equal(sets.length, 1, '短路不重新登记焦点');
    assert.equal(calls.samples, samplesAfterFirst, '短路零新增采样');
  } finally {
    world.restore();
  }
});

test('A3 反：同一目标前次已推进 ⇒ 重复激活必须再次派发', async () => {
  const world = patchWorld();
  try {
    const { probe } = makeProbe({
      samples: [
        S(H0, H0, 1), S(B(10), B(10), 2), S(B(12), B(12), 3),
        S(H0, H0, 4), S(B(10), B(10), 5), S(B(12), B(12), 6),
        S(H0, H0, 7), S(B(10), B(10), 8), S(B(12), B(12), 9),
      ],
    });
    const { focus, sets } = fakeFocus({ x: 0.1, y: 0.1 });
    const { execute } = makeExecute({ probe, focus });
    const outcomes = [];
    for (let i = 0; i < 3; i++) outcomes.push((await execute(clickAction({ label: '+1' }))).outcome);
    assert.deepEqual(outcomes, ['progress', 'progress', 'progress'], '推进后的同目标重复激活不得被焦点短路');
    assert.equal(world.clicks.length, 3, '每次合法激活都真实派发');
    assert.deepEqual(sets, [[0.5, 0.5], [0.5, 0.5], [0.5, 0.5]], '每次派发各自登记落点');
  } finally {
    world.restore();
  }
});

test('A3 反：前次无效果但宿主观察已变化 ⇒ 不得焦点短路', async () => {
  const world = patchWorld();
  try {
    const { probe } = makeProbe({
      samples: [
        S(H0, H0, 1), S(H0, H0, 2), S(H0, H0, 3),
        S(H0, H0, 4), S(B(10), B(10), 5), S(B(12), B(12), 6),
      ],
    });
    const { focus } = fakeFocus({ x: 0.1, y: 0.1 });
    const { execute, ref } = makeExecute({ probe, focus, w1: { clickRetryMax: 0 } });
    const first = await execute(clickAction({ label: '+1' }));
    assert.equal(first.outcome, 'no_effect');
    assert.equal(world.clicks.length, 1);

    ref().current = composeSnapshot({ width: 512, height: 384, dhash: B(10), ocrText: 'COUNT 1', now: 2_000 });
    const second = await execute(clickAction({ label: '+1' }));
    assert.equal(second.outcome, 'progress', 'ROI 外计数文本变化形成新观察，不得沿用旧焦点短路');
    assert.equal(second.physicalDispatches, 1);
    assert.equal(world.clicks.length, 2);
  } finally {
    world.restore();
  }
});

test('A3 反：同坐标更换控件身份不得焦点短路', async () => {
  const world = patchWorld();
  try {
    const { probe } = makeProbe({
      samples: [
        S(H0, H0, 1), S(H0, H0, 2), S(H0, H0, 3),
        S(H0, H0, 4), S(B(10), B(10), 5), S(B(12), B(12), 6),
      ],
    });
    const { focus, sets } = fakeFocus({ x: 0.1, y: 0.1 });
    const { execute } = makeExecute({ probe, focus, w1: { clickRetryMax: 0 } });
    const first = await execute(clickAction({ label: 'NEXT NAME' }));
    const second = await execute(clickAction({ label: 'NEXT AMOUNT' }));
    assert.equal(first.outcome, 'no_effect');
    assert.equal(second.outcome, 'progress', '同坐标新标签必须重新派发');
    assert.equal(world.clicks.length, 2);
    assert.deepEqual(sets, [[0.5, 0.5], [0.5, 0.5]], '两次点击各自登记落点');
  } finally {
    world.restore();
  }
});

test('A3 反：语义修订后同坐标同标签也不得沿用旧焦点短路', async () => {
  const world = patchWorld();
  try {
    const { probe } = makeProbe({
      samples: [
        S(H0, H0, 1), S(H0, H0, 2), S(H0, H0, 3),
        S(H0, H0, 4), S(B(10), B(10), 5), S(B(12), B(12), 6),
      ],
    });
    const { focus } = fakeFocus({ x: 0.1, y: 0.1 });
    let spec: GoalSpec = { goal: '阶段一', successCriteria: [] };
    const { execute } = makeExecute({ probe, focus, spec: () => spec, w1: { clickRetryMax: 0 } });
    const first = await execute(clickAction({ label: 'NEXT' }));
    spec = { goal: '阶段二', successCriteria: [] };
    const second = await execute(clickAction({ label: 'NEXT' }));
    assert.equal(first.outcome, 'no_effect');
    assert.equal(second.outcome, 'progress', '语义修订必须使旧点击身份失效');
    assert.equal(world.clicks.length, 2);
  } finally {
    world.restore();
  }
});

test('A3 反：当前 UIA 控件名与目标不一致不得焦点短路', async () => {
  const world = patchWorld();
  try {
    const { probe } = makeProbe({
      hits: [
        { available: true, classification: 'control', controlType: 'ButtonControl', name: 'NEXT' },
        { available: true, classification: 'control', controlType: 'ButtonControl', name: 'NEXT' },
        { available: true, classification: 'control', controlType: 'ButtonControl', name: 'OTHER' },
        { available: true, classification: 'control', controlType: 'ButtonControl', name: 'OTHER' },
      ],
      samples: [
        S(H0, H0, 1), S(H0, H0, 2), S(H0, H0, 3),
        S(H0, H0, 4), S(B(10), B(10), 5), S(B(12), B(12), 6),
      ],
    });
    const { focus } = fakeFocus({ x: 0.1, y: 0.1 });
    const { execute } = makeExecute({ probe, focus, w1: { clickRetryMax: 0 } });
    const first = await execute(clickAction({ label: 'NEXT' }));
    const second = await execute(clickAction({ label: 'NEXT' }));
    assert.equal(first.outcome, 'no_effect');
    assert.equal(second.outcome, 'progress', 'UIA 身份反证必须压过旧焦点证据');
    assert.equal(world.clicks.length, 2);
  } finally {
    world.restore();
  }
});

test('A3 反：非点击动作使旧点击身份失效', async () => {
  const world = patchWorld();
  try {
    const { probe } = makeProbe({
      samples: [
        S(H0, H0, 1), S(H0, H0, 2), S(H0, H0, 3),
        S(H0, H0, 4), S(B(10), B(10), 5), S(B(12), B(12), 6),
      ],
    });
    const { focus } = fakeFocus({ x: 0.1, y: 0.1 });
    const { execute } = makeExecute({ probe, focus, w1: { clickRetryMax: 0 } });
    const first = await execute(clickAction({ label: 'NEXT' }));
    const observed = await execute({
      kind: 'inspect', payload: {}, rationale: 'observe', expectedEffect: 'none', utility: 0, riskTier: 'benign',
    });
    const second = await execute(clickAction({ label: 'NEXT' }));
    assert.equal(first.outcome, 'no_effect');
    assert.equal(observed.outcome, 'no_effect');
    assert.equal(second.outcome, 'progress', '观察动作后不得沿用旧点击身份');
    assert.equal(world.clicks.length, 2);
  } finally {
    world.restore();
  }
});

test('A3 反：焦点远点 ⇒ 正常派发并登记落点（下次短路的证据源）', async () => {
  const world = patchWorld();
  try {
    const { probe } = makeProbe({ samples: [S(H0, H0, 1), S(B(10), B(10), 2), S(B(12), B(12), 3)] });
    const { focus, sets } = fakeFocus({ x: 0.1, y: 0.1 });
    const { execute } = makeExecute({ probe, focus });
    const out = await execute(clickAction());
    assert.equal(out.outcome, 'progress');
    assert.equal(world.clicks.length, 1);
    assert.deepEqual(sets, [[0.5, 0.5]], '点击后登记归一化落点');
  } finally {
    world.restore();
  }
});

test('A3 默认：未注入焦点源 ⇒ 禁用态哨兵远点，行为与接线前一致', async () => {
  const world = patchWorld();
  try {
    const { probe } = makeProbe({ samples: [S(H0, H0, 1), S(B(10), B(10), 2), S(B(12), B(12), 3)] });
    const { execute } = makeExecute({ probe });
    await execute(clickAction());
    assert.equal(world.clicks.length, 1, '禁用态绝不短路');
  } finally {
    world.restore();
  }
});

// ─── A4：bbox 不确定性感知点击 ───

test('A4 正：大框（400×300）点击词级 bbox 质心（文字重心）而非几何中心', async () => {
  const world = patchWorld();
  try {
    const { probe } = makeProbe({ samples: [S(H0, H0, 1), S(B(10), B(10), 2), S(B(12), B(12), 3)] });
    const { execute } = makeExecute({
      probe,
      snapshot: snapshotWithWords([
        { label: '提交', bbox: { x0: 150, y0: 150, x1: 210, y1: 190 }, confidence: 0.9 },
        { label: '取消', bbox: { x0: 380, y0: 300, x1: 440, y1: 340 }, confidence: 0.6 },
      ]),
    });
    // 加权重心 = (0.9×180 + 0.6×410)/1.5 = 272，(0.9×170 + 0.6×320)/1.5 = 230
    // 屏幕像素 = round(272/512×1920)=1020，round(230/384×1080)=647
    const out = await execute(clickAction({
      bbox: { x0: 100, y0: 100, x1: 500, y1: 400 },
      center: { x: 300, y: 250 },
    }));
    assert.equal(world.clicks.length, 1);
    assert.equal(world.clicks[0].x, 1020, '词级质心 x');
    assert.equal(world.clicks[0].y, 647, '词级质心 y');
    assert.ok(out.note?.includes('词级质心 2 词'));
  } finally {
    world.restore();
  }
});

test('A4 正：小框（短边 8px < 24）落点向几何中心收缩 20%', async () => {
  const world = patchWorld();
  try {
    const { probe } = makeProbe({ samples: [S(H0, H0, 1), S(B(10), B(10), 2), S(B(12), B(12), 3)] });
    const { execute } = makeExecute({ probe });
    // 框 {248,188,264,196} 中点 (256,192)；脏 center (260,195) 收 20% ⇒ (259.2, 194.4)
    // 屏幕像素 = round(259.2/512×1920)=972，round(194.4/384×1080)=547
    const out = await execute(clickAction({
      bbox: { x0: 248, y0: 188, x1: 264, y1: 196 },
      center: { x: 260, y: 195 },
    }));
    assert.equal(world.clicks.length, 1);
    assert.equal(world.clicks[0].x, 972);
    assert.equal(world.clicks[0].y, 547);
    assert.ok(out.note?.includes('小框收缩'));
  } finally {
    world.restore();
  }
});

test('A4 正：miss 后 3×3 去中心网格重试，邻位命中即停（ROI 验证）', async () => {
  const world = patchWorld();
  try {
    // 首发全静 ⇒ miss；第 1 邻位（上，步长 16px）ROI 变 ⇒ 命中即停
    const { probe } = makeProbe({
      samples: [
        S(H0, H0, 1), S(H0, H0, 2), S(H0, H0, 3),          // 首发：miss
        S(H0, H0, 4), S(B(10), B(10), 5), S(B(12), B(12), 6), // 邻位 (256,176)：命中
      ],
    });
    const { execute } = makeExecute({ probe });
    const out = await execute(clickAction());
    assert.equal(out.outcome, 'progress');
    assert.equal(world.clicks.length, 2, '首发 + 1 次重试即停');
    assert.deepEqual(world.clicks, [{ x: 960, y: 540 }, { x: 960, y: 495 }]);
    assert.equal(out.verification?.retries, 1);
    assert.ok(out.note?.includes('第 1 次网格重试命中'));
  } finally {
    world.restore();
  }
});

test('A4 反：8 邻位全部 miss ⇒ 穷尽收兵，如实记 no_effect', async () => {
  const world = patchWorld();
  try {
    const samples = Array.from({ length: 30 }, (_, i) => S(H0, H0, i + 1)); // 9 次点击 × 3 样本
    const { probe } = makeProbe({ samples });
    const { execute } = makeExecute({ probe });
    const out = await execute(clickAction());
    assert.equal(out.outcome, 'no_effect');
    assert.equal(world.clicks.length, 9, '首发 + 8 邻位');
    assert.equal(out.verification?.retries, 8);
    assert.ok(out.note?.includes('网格重试 8/8 邻位未命中'));
    const ys = new Set(world.clicks.map(c => `${c.x},${c.y}`));
    assert.equal(ys.size, 9, '9 个落点互不重复');
  } finally {
    world.restore();
  }
});

test('A4 降级：探针缺席 ⇒ ROI 判决缺席，miss 不触发网格盲扫（重试克制）', async () => {
  const world = patchWorld();
  try {
    const snap = composeSnapshot({ width: 512, height: 384, dhash: 'aaaaaaaaaaaaaaaa' });
    const { execute } = makeExecute({ snapshot: snap }); // 无探针；前后 dhash 同 ⇒ no_effect
    const out = await execute(clickAction());
    assert.equal(out.outcome, 'no_effect');
    assert.equal(world.clicks.length, 1, '不重试 —— 单发');
    assert.equal(out.verification?.retries, 0);
    assert.ok(out.verification?.degraded.includes('roi'));
  } finally {
    world.restore();
  }
});

// ─── A5：稳态门控节奏 ───

test('A5 正：连续两帧（150ms 间隔）汉明 ≤ 2 ⇒ 判稳放行，零多余等待', async () => {
  const world = patchWorld();
  try {
    const { probe } = makeProbe({ samples: [S(H0, H0, 1), S(B(10), B(10), 2), S(B(12), B(12), 3)] });
    const { execute, sleeps } = makeExecute({ probe });
    const out = await execute(clickAction());
    assert.equal(out.verification?.steady, true);
    assert.equal(out.verification?.steadyPolls, 1, '一次轮询即稳');
    assert.deepEqual(sleeps, [150], '恰睡一个轮询间隔');
    assert.equal(out.outcome, 'progress');
  } finally {
    world.restore();
  }
});

test('A5 降级：连续抖动超时 ⇒ 强制放行并记 steady-timeout（degraded）', async () => {
  const world = patchWorld();
  try {
    // 每帧都与前帧差 ≥ 4 位 ⇒ 永不稳；w1 覆盖缩短节奏：100ms 轮询 / 600ms 超时
    const gateSamples = Array.from({ length: 9 }, (_, i) => S(B(4 * (i + 1)), null, i + 1));
    const { probe } = makeProbe({ samples: [S(H0, null, 0), ...gateSamples] });
    const { execute, sleeps } = makeExecute({ probe, w1: { steadyPollMs: 100, steadyTimeoutMs: 600 } });
    const out = await execute(clickAction());
    assert.equal(out.verification?.steady, false, '未达稳态');
    assert.ok(out.verification?.degraded.includes('steady-timeout'));
    assert.ok(out.note?.includes('W1降级'));
    assert.equal(sleeps.length, 7, 'maxPolls = ceil(600/100)+1 = 7 次轮询封顶（防死循环）');
    assert.equal(out.verification?.steadyPolls, 7);
    assert.equal(world.clicks.length, 1, '超时强制放行 —— 动作照常完成');
  } finally {
    world.restore();
  }
});

test('A5 滚动：哈希已稳但内容仍平移 ⇒ motionEstimator 续等至静止', async () => {
  const world = patchWorld();
  try {
    // 三帧哈希全同（hashSteady 恒真），但 g1→g2 行亮度平移 5 行 ⇒ 续等；g2→g3 静止 ⇒ 稳
    const ramp = Array.from({ length: 64 }, (_, i) => i * 0.01);
    const rampShift5 = Array.from({ length: 64 }, (_, i) => (i + 5) * 0.01);
    const { probe, calls } = makeProbe({
      samples: [S(H0, null, 10), S(H0, null, 11), S(H0, null, 12), S(H0, null, 13)],
      rows: { 11: ramp, 12: rampShift5, 13: rampShift5 },
    });
    const { execute } = makeExecute({ probe });
    const out = await execute({
      kind: 'scroll', payload: { direction: 'down', amount: 5 },
      rationale: 's', expectedEffect: 's', utility: 0.5, riskTier: 'benign',
    });
    assert.deepEqual(world.scrolled, [{ dir: 'down', amount: 5 }]);
    assert.equal(out.verification?.steady, true);
    assert.equal(out.verification?.steadyPolls, 2, '平移期续等一轮后判稳');
    assert.equal(calls.rows, 4, '两对帧各取两次行亮度');
  } finally {
    world.restore();
  }
});

test('A5 滚动：行亮度缺席 ⇒ 回退纯哈希门（第一轮即稳）', async () => {
  const world = patchWorld();
  try {
    const { probe, calls } = makeProbe({
      samples: [S(H0, null, 1), S(H0, null, 2), S(H0, null, 3)],
      rows: {},
    });
    const { execute } = makeExecute({ probe });
    const out = await execute({
      kind: 'scroll', payload: { direction: 'up' },
      rationale: 's', expectedEffect: 's', utility: 0.5, riskTier: 'benign',
    });
    assert.equal(out.verification?.steady, true);
    assert.equal(out.verification?.steadyPolls, 1);
    assert.equal(calls.rows, 2, '行亮度取过但缺席（null）⇒ 不阻塞');
  } finally {
    world.restore();
  }
});

test('A5 降级：探针缺席 ⇒ 不走稳态门（零等待，steady=null）', async () => {
  const world = patchWorld();
  try {
    const snap = composeSnapshot({ width: 512, height: 384, dhash: 'aaaaaaaaaaaaaaaa' });
    const { execute, sleeps } = makeExecute({ snapshot: snap });
    await execute(clickAction());
    assert.equal(sleeps.length, 0, '零睡眠零等待');
    assert.equal((await execute(clickAction())).verification?.steady ?? null, null);
  } finally {
    world.restore();
  }
});

// ─── 纯函数判决矩阵 ───

test('纯函数：combineRoiVerdict 判决矩阵全覆盖', () => {
  const cap = (v: Partial<import('../src/autonomy/runtime.ts').RoiVerdictInput>) => ({
    roiChanged: null, expectedHit: null, roiOcrChanged: null, fullscreenChanged: null,
    roiCapability: true, ...v,
  });
  // ROI 能力缺席 ⇒ 降级全屏
  assert.deepEqual(combineRoiVerdict(cap({ roiCapability: false, fullscreenChanged: true })), { outcome: 'progress', noise: false, degraded: ['roi'] });
  assert.deepEqual(combineRoiVerdict(cap({ roiCapability: false, fullscreenChanged: false })), { outcome: 'no_effect', noise: false, degraded: ['roi'] });
  assert.deepEqual(combineRoiVerdict(cap({ roiCapability: false, fullscreenChanged: null })), { outcome: 'no_effect', noise: false, degraded: ['roi'] });
  // 三证任一 ⇒ progress
  assert.equal(combineRoiVerdict(cap({ roiChanged: true })).outcome, 'progress');
  assert.equal(combineRoiVerdict(cap({ expectedHit: true, fullscreenChanged: false })).outcome, 'progress');
  assert.equal(combineRoiVerdict(cap({ roiOcrChanged: true })).outcome, 'progress');
  // 三证皆无 ⇒ 全屏变 ⇒ 噪声；全屏未变 ⇒ 平凡 no_effect
  const noise = combineRoiVerdict(cap({ roiChanged: false, expectedHit: false, roiOcrChanged: false, fullscreenChanged: true }));
  assert.deepEqual(noise, { outcome: 'no_effect', noise: true, degraded: [] });
  const still = combineRoiVerdict(cap({ roiChanged: false, fullscreenChanged: false }));
  assert.deepEqual(still, { outcome: 'no_effect', noise: false, degraded: [] });
});

test('纯函数：gridRetryOffsets —— 8 邻位、无中心、无重复、确定性序', () => {
  const offs = gridRetryOffsets();
  assert.equal(offs.length, 8);
  assert.ok(!offs.some(o => o.dx === 0 && o.dy === 0), '去中心');
  assert.equal(new Set(offs.map(o => `${o.dx},${o.dy}`)).size, 8, '无重复');
  assert.deepEqual(gridRetryOffsets(), offs, '确定性序');
});

test('纯函数：pickClickPoint 边界 —— 无框直通 / 脏 center 夹回 / 词出安全带不入集', () => {
  // 无合法框 ⇒ 中心直通
  const d1 = pickClickPoint({ center: { x: 10, y: 20 } }, []);
  assert.deepEqual({ x: d1.x, y: d1.y, via: d1.via }, { x: 10, y: 20, via: 'center' });
  // 脏 center（框外）⇒ 夹回框内
  const d2 = pickClickPoint({ bbox: { x0: 0, y0: 0, x1: 100, y1: 50 }, center: { x: 500, y: -5 } }, []);
  assert.equal(d2.x, 100);
  assert.equal(d2.y, 0);
  // 大框无内嵌词 ⇒ 几何中心
  const d3 = pickClickPoint({ bbox: { x0: 0, y0: 0, x1: 400, y1: 300 }, center: { x: 200, y: 150 } }, []);
  assert.equal(d3.via, 'center');
  assert.equal(d3.words, 0);
  // 词中心在内缩 10% 安全带之外 ⇒ 不入词集（贴边词不可信）
  const d4 = pickClickPoint(
    { bbox: { x0: 0, y0: 0, x1: 400, y1: 300 }, center: { x: 200, y: 150 } },
    [{ label: '贴边词', bbox: { x0: 1, y0: 150, x1: 30, y1: 170 }, confidence: 0.9 }],
  );
  assert.equal(d4.via, 'center', '安全带外词不入集');
  // 近自尺寸元素（面积 > 60% 目标）⇒ 视为目标镜像，不入词集
  const d5 = pickClickPoint(
    { bbox: { x0: 0, y0: 0, x1: 400, y1: 300 }, center: { x: 200, y: 150 } },
    [{ label: '大块', bbox: { x0: 10, y0: 10, x1: 390, y1: 290 }, confidence: 0.9 }],
  );
  assert.equal(d5.via, 'center');
});

test('纯函数：w1HashDistance —— hex/位串统一、无效与不可比诚实缺席', () => {
  assert.equal(w1HashDistance(B(3), B(5)), 2);
  assert.equal(w1HashDistance('0'.repeat(64), '0'.repeat(63) + '1'), 1);
  assert.equal(w1HashDistance('ab12', 'ab12'), 0);
  assert.equal(w1HashDistance(null, 'ab'), null);
  assert.equal(w1HashDistance('', 'ab'), null);
  assert.equal(w1HashDistance('abcd', 'ab'), null, '归一后长度不齐 ⇒ 不可比');
});

// ─── motionEstimator / focusTracker 的 W1-1 新面 ───

test('motionEstimator：stillTranslating 判决矩阵（脏输入不炸）', () => {
  assert.equal(stillTranslating({ shift: 5, residual: 0.1, bestInteger: 5 }), true);
  assert.equal(stillTranslating({ shift: -3.2, residual: 0.4, bestInteger: -3 }), true);
  assert.equal(stillTranslating({ shift: 0.2, residual: 0.1, bestInteger: 0 }), false, '位移不足');
  assert.equal(stillTranslating({ shift: 5, residual: 0.8, bestInteger: 5 }), false, '平移假设不成立');
  assert.equal(stillTranslating({ shift: Number.NaN, residual: 0.1, bestInteger: 0 }), false);
  assert.equal(stillTranslating(null), false);
  // 与 estimateRowShift 的集成事实：平移 5 行的行亮度序列 ⇒ 仍在平移
  const a = Array.from({ length: 64 }, (_, i) => i * 0.01);
  const b = Array.from({ length: 64 }, (_, i) => (i + 5) * 0.01);
  assert.equal(stillTranslating(estimateRowShift(a, b)), true);
});

test('focusTracker：predictedFresh 只认自家 origin 标签的新鲜记录', () => {
  focusTracker.clear();
  try {
    assert.deepEqual(predictedFresh('w1-exec'), NO_FOCUS, '无记录 ⇒ 哨兵远点');
    focusTracker.set(0.5, 0.5, false, 'w1-exec');
    assert.deepEqual(predictedFresh('w1-exec'), { x: 0.5, y: 0.5, extrapolated: false });
    focusTracker.set(0.2, 0.2); // 工具层无标签记录
    assert.deepEqual(predictedFresh('w1-exec'), NO_FOCUS, '外来记录不构成短路证据');
    focusTracker.set(0.4, 0.4, false, 'w1-exec');
    assert.deepEqual(predictedFresh('w1-exec', -1), NO_FOCUS, '过期 ⇒ 哨兵（maxAge 门槛）');
  } finally {
    focusTracker.clear();
  }
});

test('focusTracker：createExecFocusSource 工厂 —— 登记即外推、脏坐标不入账', () => {
  focusTracker.clear();
  try {
    const src = createExecFocusSource('w1-test');
    assert.deepEqual(src.predicted(), { x: -9, y: -9, extrapolated: false });
    src.set(0.25, 0.75);
    assert.deepEqual(src.predicted(), { x: 0.25, y: 0.75, extrapolated: false });
    src.set(Number.NaN, 0);
    assert.equal(src.predicted().x, 0.25, '脏坐标被拒 ⇒ 焦点保持');
  } finally {
    focusTracker.clear();
  }
});

// ─── 探针桥：PhysicalExecutionAdapter Result 方言 → null 降级方言 ───

const ok = <T,>(value: T) => ({ ok: true as const, value });
const fail = { ok: false as const, error: { kind: 'internal_error' as const, detail: 'boom' } };

function adapt(methods: Record<string, unknown>): PhysicalExecutionAdapter {
  return methods as unknown as PhysicalExecutionAdapter;
}

test('探针桥：成功臂的协议转写（hitTest/cursor/sample/frameDiff/rowMeans）', async () => {
  const probe = createExecWorldProbe(adapt({
    hitTest: async () => ok({ available: true, classification: 'text', control_type: 'TextControl' }),
    getCursorKind: async () => ok({ kind: 'hand' }),
    takeScreenshot: async () => ok({
      dhash: 'ab12cd34', region_dhash: '', frame_id: 7, width: 1920, height: 1080,
      transport: 'base64', name: '', size: 0, shape: [0, 0, 0], dtype: '', stride: 0,
      format: '', captured_at: 0, image_base64: '',
    }),
    frameDiff: async () => ok({
      changed_regions: [{ x: 1, y: 2, width: 3, height: 4 }, { x: 'a', y: 2, width: 3, height: 4 }, null],
      frame_a: 1, frame_b: 2, region_count: 3, block_threshold: 24,
    }),
    frameRowmeans: async () => ok({ frame_id: 7, rows: [1, 2, 3] }),
  }));
  assert.deepEqual(await probe.hitTestPoint?.(0.25, 0.5), { available: true, classification: 'text', controlType: 'TextControl' });
  assert.equal(await probe.cursorKind?.(), 'hand');
  assert.deepEqual(await probe.sampleFrame?.({ keepFrame: true }), {
    dhash: 'ab12cd34', regionDhash: null, frameId: 7, width: 1920, height: 1080,
  });
  assert.deepEqual(await probe.frameDiff?.(1, 2), [{ x: 1, y: 2, width: 3, height: 4 }], '脏区域被消毒剔除');
  assert.deepEqual(await probe.frameRowMeans?.(7), [1, 2, 3]);
});

test('探针桥：按钮内文本命中时采用可交互祖先的控件名与类型', async () => {
  const probe = createExecWorldProbe(adapt({
    hitTest: async () => ok({
      available: true,
      classification: 'control',
      control_type: 'Text',
      name: '',
      matched_depth: 1,
      enabled: false,
      chain: [{ type: 'Button', name: '退出查找和替换', depth: 1 }],
    }),
  }));
  assert.deepEqual(await probe.hitTestPoint?.(0.25, 0.5), {
    available: true,
    classification: 'control',
    controlType: 'Button',
    enabled: false,
    name: '退出查找和替换',
  });
});

test('探针桥：失败臂 / 异常 / 脏形状 ⇒ 一律 null（绝不抛、绝不阻塞主路径）', async () => {
  const bad = createExecWorldProbe(adapt({
    hitTest: async () => fail,
    getCursorKind: async () => { throw new Error('cursor 端点故障'); },
    takeScreenshot: async () => ok('不是对象'),
    frameDiff: async () => ok({ changed_regions: '不是数组' }),
    frameRowmeans: async () => ok({ rows: [1, Number.NaN] }),
  }));
  assert.equal(await bad.hitTestPoint?.(0.25, 0.5), null);
  assert.equal(await bad.cursorKind?.(), null);
  assert.equal(await bad.sampleFrame?.(), null);
  assert.equal(await bad.frameDiff?.(1, 2), null);
  assert.equal(await bad.frameRowMeans?.(1), null);
});

test('探针桥：未知 classification / 空光标形态 ⇒ 消毒为保守值', async () => {
  const probe = createExecWorldProbe(adapt({
    hitTest: async () => ok({ available: true, classification: 'weird', control_type: 42 }),
    getCursorKind: async () => ok({ kind: '' }),
    takeScreenshot: async () => ok({ frame_id: 'x' }),
    frameDiff: async () => fail,
    frameRowmeans: async () => ok({ rows: [] }),
  }));
  assert.deepEqual(await probe.hitTestPoint?.(0, 0), { available: true, classification: 'unavailable', controlType: null });
  assert.equal(await probe.cursorKind?.(), null);
  const s = await probe.sampleFrame?.();
  assert.ok(s);
  assert.equal(s?.frameId, null, '非数字帧 id 消毒为 null');
  assert.equal(s?.dhash, null);
  assert.equal(await probe.frameRowMeans?.(1), null, '空行亮度序列 = 无证据');
});

test('W1_EXEC_TUNING 缺省值契约（集成阶段接 config 的对照基线）', () => {
  assert.equal(W1_EXEC_TUNING.roiRadiusPx, 128);
  assert.equal(W1_EXEC_TUNING.roiHammingTolerance, 2);
  assert.equal(W1_EXEC_TUNING.steadyPollMs, 150);
  assert.equal(W1_EXEC_TUNING.steadyTimeoutMs, 2000);
  assert.equal(W1_EXEC_TUNING.steadyHamming, 2);
  assert.equal(W1_EXEC_TUNING.clickRetryMax, 8);
  assert.equal(W1_EXEC_TUNING.smallBboxPx, 24);
  assert.equal(W1_EXEC_TUNING.smallShrinkRatio, 0.2);
});

// ─── ΑΩ-R12：inspect 聚焦检视 / drag 拖拽端口（执行面落地） ───
// inspect：围绕检视点开 ROI 窗（W1 tuning roiRadiusPx=128）词级 OCR —— 窗内词
// 入摘要（信息增益）、窗外词不入；绝不移动鼠标绝不点击（零像素影响）；OCR
// 端口缺席/检视点缺席 ⇒ 诚实降级 no_effect + 注记。
// drag：像素换算（与 click 同律）后经 deps.drag 端口派发；端口缺席 ⇒ no_effect
// + 诚实注记；端口报失败 ⇒ error 诚实归因。

test('ΑΩ-R12 inspect 正：ROI 窗内词入摘要、窗外词不入（payload.region 方言，零键鼠）', async () => {
  const world = patchWorld();
  try {
    const { execute, getCaptures } = makeExecute({
      readWords: async () => [
        { label: '窗内词', bbox: { x0: 240, y0: 180, x1: 280, y1: 200 }, confidence: 0.9 },
        { label: '窗外词', bbox: { x0: 8, y0: 8, x1: 48, y1: 28 }, confidence: 0.9 },
      ],
    });
    // 策略引擎僵局切换方言：payload.region（快照像素域）中心 (256,192)
    const out = await execute({
      kind: 'inspect',
      payload: { region: { x0: 200, y0: 160, x1: 312, y1: 224 } },
      rationale: 'ΑΩ-R12', expectedEffect: '无像素影响', utility: 0.5, riskTier: 'benign',
    });
    assert.equal(out.outcome, 'no_effect', '观察性动作 —— 零像素影响照旧');
    assert.ok(out.note?.includes('窗内词'), 'ROI 窗内词进摘要（信息增益）');
    assert.ok(!out.note?.includes('窗外词'), 'ROI 窗外词不进摘要');
    assert.ok(out.note?.includes('读到 1 词'), '词数如实记账');
    assert.ok(out.note?.includes('聚焦检视'), 'note 记检视归因');
    assert.equal(world.clicks.length, 0, '绝不点击');
    assert.equal(world.typed.length, 0, '绝不键入');
    assert.equal(world.scrolled.length, 0, '绝不滚动');
    assert.equal(world.hotkeys.length, 0, '绝不按键');
    assert.ok(getCaptures() >= 1, '检视需一帧截屏做 OCR');
    assert.equal(out.verification?.noise, false, '零世界动作的诚实账');
    assert.deepEqual(out.verification?.degraded, []);
  } finally {
    world.restore();
  }
});

test('ΑΩ-R12 inspect 正：target.center 优先于 payload.region（换算链同 click）', async () => {
  const world = patchWorld();
  try {
    const { execute } = makeExecute({
      readWords: async () => [
        { label: '近点词', bbox: { x0: 90, y0: 100, x1: 130, y1: 120 }, confidence: 0.9 },
        { label: '远点词', bbox: { x0: 280, y0: 280, x1: 320, y1: 320 }, confidence: 0.9 },
      ],
    });
    const out = await execute({
      kind: 'inspect',
      target: { bbox: { x0: 60, y0: 60, x1: 140, y1: 140 }, center: { x: 100, y: 100 }, label: '焦点区' },
      payload: { region: { x0: 400, y0: 300, x1: 500, y1: 360 } }, // region 在场但 target.center 优先
      rationale: 'ΑΩ-R12', expectedEffect: '无像素影响', utility: 0.5, riskTier: 'benign',
    });
    assert.equal(out.outcome, 'no_effect');
    assert.ok(out.note?.includes('近点词'), 'target.center 邻域词入摘要');
    assert.ok(!out.note?.includes('远点词'), '远点词不入摘要');
  } finally {
    world.restore();
  }
});

test('ΑΩ-R12 inspect 降级：deps.readWords 缺席 ⇒ no_effect + 诚实注记（不伪读）', async () => {
  const { execute, getCaptures } = makeExecute({ noReadWords: true });
  const out = await execute({
    kind: 'inspect',
    payload: { region: { x0: 200, y0: 160, x1: 312, y1: 224 } },
    rationale: 'ΑΩ-R12', expectedEffect: '无像素影响', utility: 0.5, riskTier: 'benign',
  });
  assert.equal(out.outcome, 'no_effect');
  assert.ok(out.note?.includes('deps.readWords'), 'note 诚实归因 OCR 端口缺席');
  assert.equal(getCaptures(), 0, '端口缺席 ⇒ 不截屏（零浪费）');
  assert.deepEqual(out.verification?.degraded, []);
});

test('ΑΩ-R12 inspect 降级：检视点缺席（无 target.center / payload.region）⇒ 不动作', async () => {
  const world = patchWorld();
  try {
    const { execute, getCaptures } = makeExecute({ readWords: async () => [] });
    const out = await execute({
      kind: 'inspect',
      rationale: 'ΑΩ-R12', expectedEffect: '无像素影响', utility: 0.5, riskTier: 'benign',
    });
    assert.equal(out.outcome, 'no_effect');
    assert.ok(out.note?.includes('检视点缺席'), 'note 诚实归因');
    assert.equal(getCaptures(), 0);
  } finally {
    world.restore();
  }
});

test('ΑΩ-R12 drag 正：端口注入 ⇒ 换算像素四元组派发（快照像素 → 归一化 → 屏幕像素）', async () => {
  const world = patchWorld();
  try {
    const calls: Array<[number, number, number, number]> = [];
    const { focus, sets } = fakeFocus({ x: -9, y: -9 });
    const { execute } = makeExecute({
      focus,
      drag: async (sx, sy, ex, ey) => { calls.push([sx, sy, ex, ey]); return { ok: true }; },
    });
    const out = await execute({
      kind: 'drag',
      target: { bbox: { x0: 200, y0: 160, x1: 312, y1: 224 }, center: { x: 256, y: 192 }, label: '滑块' },
      payload: { end: { x: 400, y: 300 } },
      rationale: 'ΑΩ-R12', expectedEffect: '滑块右移', utility: 0.5, riskTier: 'benign',
    });
    assert.deepEqual(calls, [[960, 540, 1500, 844]], '起点/终点均按 click 同律换算为屏幕像素');
    assert.deepEqual(sets, [[400 / 512, 300 / 384]], '落点登记于终点（归一化）');
    assert.equal(world.clicks.length, 0, 'drag 不经 system.clickMouse（端口破环）');
    assert.ok(out.verification, '世界动作走三区判决管线');
    assert.equal(out.outcome, 'progress', '无探针 ⇒ 全屏降级判决：before 帧缺席首见判变');
    assert.ok(out.verification?.degraded.includes('roi'), '探针缺席记 roi 降级');
    assert.ok(out.note?.includes('拖拽像素 (960, 540) → (1500, 844)'), 'note 记派发轨迹');
  } finally {
    world.restore();
  }
});

test('coordinate edge: click target at snapshot bottom-right clamps to last physical pixel', async () => {
  const world = patchWorld();
  try {
    const { probe } = makeProbe({ hit: { available: true, classification: 'control', controlType: 'Button' } });
    const { execute } = makeExecute({ probe });
    const out = await execute(clickAction({
      bbox: { x0: 480, y0: 352, x1: 512, y1: 384 },
      center: { x: 512, y: 384 },
    }));
    assert.deepEqual(world.clicks, [{ x: 1919, y: 1079 }]);
    assert.equal(out.outcome, 'progress');
  } finally {
    world.restore();
  }
});

test('coordinate edge: type target hitTest 使用归一化坐标而非物理像素', async () => {
  const world = patchWorld();
  const hits: Array<[number, number]> = [];
  try {
    const { execute } = makeExecute({
      focusedElementRect: async () => ({
        available: true, control_type: 'EditControl',
        rect: { x: 0.99, y: 0.99, width: 0.01, height: 0.01 },
      }),
      probe: {
        hitTestPoint: async (x: number, y: number) => {
          hits.push([x, y]);
          return { available: true, classification: 'control', controlType: 'EditControl' };
        },
      },
    });
    const out = await execute({
      kind: 'type',
      target: { bbox: { x0: 480, y0: 352, x1: 512, y1: 384 }, center: { x: 512, y: 384 }, label: 'edge field' },
      payload: { text: 'x' },
      rationale: 'coordinate edge', expectedEffect: 'typed', utility: 0.5, riskTier: 'benign',
    });
    assert.deepEqual(hits, [[1, 1]]);
    assert.deepEqual(world.typed, ['x']);
    assert.equal(out.outcome, 'progress');
  } finally {
    world.restore();
  }
});

test('ΑΩ-R12 drag 降级：端口缺席 / 终点缺席 ⇒ no_effect + 诚实注记（不动作）', async () => {
  const world = patchWorld();
  try {
    const { execute } = makeExecute(); // 不注入 drag 端口
    const base: PolicyAction = {
      kind: 'drag',
      target: { bbox: { x0: 200, y0: 160, x1: 312, y1: 224 }, center: { x: 256, y: 192 }, label: '滑块' },
      rationale: 'ΑΩ-R12', expectedEffect: '滑块右移', utility: 0.5, riskTier: 'benign',
    };
    const out1 = await execute({ ...base, payload: { end: { x: 400, y: 300 } } });
    assert.equal(out1.outcome, 'no_effect', '端口缺席 ⇒ 与接线前 default 空转同结局');
    assert.ok(out1.note?.includes('deps.drag'), '多一句可审计归因');

    const calls: Array<[number, number, number, number]> = [];
    const { execute: execute2 } = makeExecute({
      drag: async (sx, sy, ex, ey) => { calls.push([sx, sy, ex, ey]); return { ok: true }; },
    });
    const out2 = await execute2({ ...base }); // 有端口但 payload.end 缺席
    assert.equal(out2.outcome, 'no_effect');
    assert.ok(out2.note?.includes('payload.end'), 'note 诚实归因终点缺席');
    assert.equal(calls.length, 0, '绝不派发');
  } finally {
    world.restore();
  }
});

test('ΑΩ-R12 drag 失败：端口报 ok:false ⇒ error 诚实归因（外层收口不抛）', async () => {
  const world = patchWorld();
  try {
    const { execute } = makeExecute({ drag: async () => ({ ok: false, error: '物理层拒绝' }) });
    const out = await execute({
      kind: 'drag',
      target: { bbox: { x0: 200, y0: 160, x1: 312, y1: 224 }, center: { x: 256, y: 192 }, label: '滑块' },
      payload: { end: { x: 400, y: 300 } },
      rationale: 'ΑΩ-R12', expectedEffect: '滑块右移', utility: 0.5, riskTier: 'benign',
    });
    assert.equal(out.outcome, 'error', '端口失败 = 派发失败 ⇒ error（与 click 派发异常同律）');
    assert.ok(out.note?.includes('物理层拒绝'), 'note 携端口错误归因');
    assert.ok(out.note?.includes('execute:'), '外层 error 收口格式保持');
  } finally {
    world.restore();
  }
});

// ─── ΝΩ-13（执行回路三修）：inspect 产物回流 / 重试抽查去重 / type 焦点回填 ───
// 一修：handleInspect 的 ROI 新词合成 LocalElement 增量，保留旧 fusion/local 证据，
// 仅与旧 VLM 单源仲裁后重铸进 lastSnapshotRef（takenAt 刷新、degraded 记
// 'inspect-merged'、dhash 原样透传）—— 下一步 policy.decide 可见；幂等闸防重复
// 检视虚增，防御式保旧快照。
// 二修：click 网格重试传 spotOverride:false —— spotDue 到期时抽查在首发消费
// 一次即止，8 邻位重试不再重复截屏+OCR。
// 三修：type 的外推焦点是哨兵远点（焦点源禁用）而 hitTest 端口在场 ⇒ 用最近
// click 派发落点经 hitTest 证实后回填 ROI 判决；端口缺席/证实失败 ⇒ 全屏（旧行为）。

test('ΝΩ-13 一修正：ROI 新词重铸进快照槽 —— decide 检索面可见、幂等不虚增', async () => {
  const world = patchWorld();
  try {
    const before = snapshotWithWords(
      [{ label: '旧词', bbox: { x0: 236, y0: 188, x1: 276, y1: 196 } }],
      1_000,
    );
    const { execute, ref } = makeExecute({
      snapshot: before,
      readWords: async () => [
        { label: '检视新词', bbox: { x0: 240, y0: 180, x1: 280, y1: 200 }, confidence: 0.9 },
        { label: '窗外词', bbox: { x0: 8, y0: 8, x1: 48, y1: 28 }, confidence: 0.9 },
      ],
    });
    const action: PolicyAction = {
      kind: 'inspect',
      payload: { region: { x0: 200, y0: 160, x1: 312, y1: 224 } },
      rationale: 'ΝΩ-13', expectedEffect: '无像素影响', utility: 0.5, riskTier: 'benign',
    };
    const out = await execute(action);
    assert.equal(out.outcome, 'no_effect', '观察性动作结局照旧');
    assert.ok(out.note?.includes('增量回流 1 词'), 'note 记回流账');
    const merged = ref().current;
    assert.ok(merged, '快照槽在位');
    assert.ok(findInSnapshot(merged, '检视新词').length >= 1, '检视新词对检索面可见（decide 同源）');
    assert.ok(!merged.elements.some(el => el.label === '窗外词'), 'ROI 窗外词不入增量');
    assert.ok(merged.elements.some(el => el.label === '旧词'), '旧元素保持');
    assert.ok(merged.degraded.includes('inspect-merged'), 'degraded 诚实记 inspect-merged');
    assert.equal(merged.dhash, before.dhash, '零像素影响 —— 指纹原样透传');
    assert.ok(merged.takenAt > before.takenAt, 'takenAt 刷新（注入时钟步进）');
    assert.ok(merged.textDigest.includes('检视新词'), '文本摘要携带增量');
    // 幂等闸：重复检视同一区域 —— 同标签同位置词已在账上 ⇒ 零新增量零重铸
    const out2 = await execute(action);
    assert.ok(!out2.note?.includes('增量回流'), '全在账 ⇒ 不再记回流');
    assert.equal(ref().current, merged, '无增量 ⇒ 快照对象不换（零虚增零抖动）');
  } finally {
    world.restore();
  }
});

test('#99：inspect 重叠新词不得把既有 fusion 复利加成或漂移落点', async () => {
  const world = patchWorld();
  try {
    const before = composeSnapshot({
      width: 512,
      height: 384,
      dhash: 'aaaaaaaaaaaaaaaa',
      vlmElements: [{
        id: 'v-target', label: '目标', role: 'button',
        bbox: { x0: 200, y0: 160, x1: 312, y1: 224 },
        center: { x: 256, y: 192 }, confidence: 0.6, source: 'vlm',
      }],
      localElements: [{
        label: '目标', bbox: { x0: 204, y0: 164, x1: 308, y1: 220 }, confidence: 0.6,
      }],
      ocrText: '目标',
      notes: ['vlm-reused-unchanged'],
      now: 1_000,
    });
    const original = before.elements[0];
    assert.equal(original.source, 'fusion');
    let round = 0;
    const { execute, ref } = makeExecute({
      snapshot: before,
      readWords: async () => [{
        label: `旁证${++round}`,
        bbox: { x0: 190, y0: 150, x1: 300, y1: 210 },
        confidence: 0.6,
      }],
    });
    const inspect: PolicyAction = {
      kind: 'inspect',
      payload: { region: { x0: 200, y0: 160, x1: 312, y1: 224 } },
      rationale: '#99', expectedEffect: '无像素影响', utility: 0.5, riskTier: 'benign',
    };
    for (let i = 0; i < 3; i++) await execute(inspect);
    const merged = ref().current;
    assert.ok(merged);
    const target = merged.elements.find(el => el.label === '目标');
    assert.ok(target, '既有目标仍可检索');
    assert.equal(target.confidence, original.confidence, '检视新增旁证不得重复叠加旧 fusion 一致加成');
    assert.deepEqual(target.bbox, original.bbox, '既有融合框不得被再次加权漂移');
    assert.deepEqual(target.center, original.center, '既有点击中心不得随检视漂移');
    assert.equal(target.source, 'fusion', '双源来源不得降级或重铸');
    assert.deepEqual(merged.notes, before.notes, 'VLM 复用注记不得被增量重铸抹掉');

    const spec: GoalSpec = { goal: '点击目标', successCriteria: ['点击目标'] };
    const goal: GoalProgress = {
      phase: 'acting', stepIndex: 4,
      criteriaStatus: [{ criterion: '点击目标', status: 'unverified' }],
      startedAt: 1, lastUpdateAt: 2, blockers: [],
    };
    const decision = await new PolicyEngine({ useVlmWhenUncertain: false }).decide({
      snapshot: merged, spec, goal, history: [],
    });
    assert.equal(decision.action.kind, 'click');
    assert.equal(decision.action.utility, original.confidence, 'policy 效用消费面不得收到虚增置信');
    assert.deepEqual(decision.action.target?.center, original.center, 'policy 点击落点不得收到漂移中心');
  } finally {
    world.restore();
  }
});

test('#99：旧 VLM 单源可与新 OCR 融合一次，后续检视不得复利', async () => {
  const world = patchWorld();
  try {
    const before = composeSnapshot({
      width: 512,
      height: 384,
      dhash: 'aaaaaaaaaaaaaaaa',
      vlmElements: [{
        id: 'v-target', label: '目标', role: 'button',
        bbox: { x0: 200, y0: 160, x1: 312, y1: 224 },
        center: { x: 256, y: 192 }, confidence: 0.6, source: 'vlm',
      }],
      ocrText: '目标',
      now: 1_000,
    });
    let round = 0;
    const { execute, ref } = makeExecute({
      snapshot: before,
      readWords: async () => [{
        label: `旁证${++round}`,
        bbox: { x0: 204, y0: 164, x1: 308, y1: 220 },
        confidence: 0.6,
      }],
    });
    const inspect: PolicyAction = {
      kind: 'inspect',
      payload: { region: { x0: 200, y0: 160, x1: 312, y1: 224 } },
      rationale: '#99', expectedEffect: '无像素影响', utility: 0.5, riskTier: 'benign',
    };
    await execute(inspect);
    const once = ref().current?.elements.find(el => el.label === '目标');
    assert.ok(once);
    assert.equal(once.source, 'fusion', '新 OCR 与旧 VLM 单源的首次一致仍应融合');
    assert.equal(once.confidence, 0.75, '首次融合恰含一次一致加成');
    await execute(inspect);
    const twice = ref().current?.elements.find(el => el.label === '目标');
    assert.ok(twice);
    assert.deepEqual(twice, once, '已成 fusion 的证据在后续检视中保持原值');
    assert.ok(ref().current?.elements.some(el => el.label === '旁证2'), '第二次不同标签旁证仍作为本地增量可见');
  } finally {
    world.restore();
  }
});

test('#99：inspect 非重叠新词保留 fusion 来源、快照诚实注记与既有降级', async () => {
  const world = patchWorld();
  try {
    const before = composeSnapshot({
      width: 512,
      height: 384,
      dhash: 'aaaaaaaaaaaaaaaa',
      vlmElements: [{
        id: 'v-target', label: '目标', role: 'button',
        bbox: { x0: 200, y0: 160, x1: 312, y1: 224 },
        center: { x: 256, y: 192 }, confidence: 0.6, source: 'vlm',
      }],
      localElements: [{
        label: '目标', bbox: { x0: 204, y0: 164, x1: 308, y1: 220 }, confidence: 0.6,
      }],
      ocrText: '目标',
      notes: ['vlm-reused-unchanged'],
      now: 1_000,
    });
    before.degraded.push('elements', 'ocr', 'prior-sensor-degraded');
    const { execute, ref } = makeExecute({
      snapshot: before,
      readWords: async () => [{
        label: '远处新词', bbox: { x0: 340, y0: 240, x1: 380, y1: 270 }, confidence: 0.9,
      }],
    });
    await execute({
      kind: 'inspect',
      payload: { region: { x0: 200, y0: 160, x1: 312, y1: 224 } },
      rationale: '#99', expectedEffect: '无像素影响', utility: 0.5, riskTier: 'benign',
    });
    const merged = ref().current;
    assert.ok(merged);
    assert.equal(merged.elements.find(el => el.label === '目标')?.source, 'fusion', '无关增量不得抹掉既有双源来源');
    assert.deepEqual(merged.notes, ['vlm-reused-unchanged'], '门控复用声明须跨增量重铸保留');
    assert.ok(merged.degraded.includes('prior-sensor-degraded'), '既有传感器降级声明不得被重铸抹掉');
    assert.ok(!merged.degraded.includes('elements') && !merged.degraded.includes('ocr'), '本轮已补足元素与 OCR 证据，旧降级不得继续声明');
    assert.ok(merged.degraded.includes('inspect-merged'), '增量声明仍须入账');
  } finally {
    world.restore();
  }
});

test('#175：inspect 同标签异位词按捕获像素去重，不被短边归一放大容差误删', async () => {
  const world = patchWorld();
  try {
    const before = snapshotWithWords([
      { label: '重复', bbox: { x0: 190, y0: 182, x1: 210, y1: 202 } },
    ], 1_000);
    const { execute, ref } = makeExecute({
      snapshot: before,
      readWords: async () => [
        { label: '重复', bbox: { x0: 190, y0: 182, x1: 210, y1: 202 }, confidence: 0.9 },
        { label: '重复', bbox: { x0: 340, y0: 182, x1: 360, y1: 202 }, confidence: 0.9 },
      ],
    });
    const out = await execute({
      kind: 'inspect',
      payload: { region: { x0: 128, y0: 64, x1: 384, y1: 320 } },
      rationale: '#175', expectedEffect: '无像素影响', utility: 0.5, riskTier: 'benign',
    });
    assert.ok(out.note?.includes('增量回流 1 词'), '相距 150px 的同标签异位词不得被 170.7px 的横向容差误去重');
    const centers = ref().current?.elements.filter(el => el.label === '重复').map(el => el.center.x);
    assert.deepEqual(centers, [200, 350], '两个同标签落点都须保留');
  } finally {
    world.restore();
  }
});

test('#175：融合保留 VLM 标签时，重复检视同一 OCR 旁证仍须幂等', async () => {
  const world = patchWorld();
  try {
    const before = composeSnapshot({
      width: 512,
      height: 384,
      dhash: 'aaaaaaaaaaaaaaaa',
      vlmElements: [{
        id: 'v-target', label: '目标', role: 'button',
        bbox: { x0: 200, y0: 160, x1: 312, y1: 224 },
        center: { x: 256, y: 192 }, confidence: 0.6, source: 'vlm',
      }],
      now: 1_000,
    });
    const { execute, ref } = makeExecute({
      snapshot: before,
      readWords: async () => [{
        label: '旁证', bbox: { x0: 204, y0: 164, x1: 308, y1: 220 }, confidence: 0.6,
      }],
    });
    const inspect: PolicyAction = {
      kind: 'inspect',
      payload: { region: { x0: 200, y0: 160, x1: 312, y1: 224 } },
      rationale: '#175', expectedEffect: '无像素影响', utility: 0.5, riskTier: 'benign',
    };
    const first = await execute(inspect);
    assert.ok(first.note?.includes('增量回流 1 词'));
    const once = ref().current;
    assert.equal(once?.elements.find(el => el.label === '目标')?.source, 'fusion');
    const second = await execute(inspect);
    assert.ok(!second.note?.includes('增量回流'), '已融入融合证据的 OCR 旁证不得在次轮重复新增');
    assert.equal(ref().current, once, '重复旁证零增量时快照对象不换');
  } finally {
    world.restore();
  }
});

test('#175：旧 OCR 摘要满额时，inspect 新词仍须进入摘要并诚实申报截断', async () => {
  const world = patchWorld();
  try {
    const before = composeSnapshot({
      width: 512,
      height: 384,
      dhash: 'aaaaaaaaaaaaaaaa',
      ocrText: '旧'.repeat(2_000),
      now: 1_000,
    });
    assert.equal(before.textDigest.length, 2_000);
    const { execute, ref } = makeExecute({
      snapshot: before,
      readWords: async () => [{
        label: '新证据', bbox: { x0: 240, y0: 180, x1: 280, y1: 204 }, confidence: 0.9,
      }],
    });
    await execute({
      kind: 'inspect',
      payload: { region: { x0: 200, y0: 160, x1: 312, y1: 224 } },
      rationale: '#175', expectedEffect: '无像素影响', utility: 0.5, riskTier: 'benign',
    });
    const merged = ref().current;
    assert.ok(merged);
    assert.ok(merged.textDigest.includes('新证据'), '最新检视词不得被旧摘要满额截尾');
    assert.ok(merged.degraded.includes('digest-truncated'), '摘要仍是部分证据，截断须诚实入账');
  } finally {
    world.restore();
  }
});

test('#176：无指纹时同一感知代际的隐藏 OCR 旁证仍须幂等', async () => {
  const world = patchWorld();
  try {
    const before = composeSnapshot({
      width: 512,
      height: 384,
      vlmElements: [{
        id: 'v-target', label: '目标', role: 'button',
        bbox: { x0: 200, y0: 160, x1: 312, y1: 224 },
        center: { x: 256, y: 192 }, confidence: 0.6, source: 'vlm',
      }],
      now: 1_000,
    });
    assert.equal(before.dhash, null);
    const { execute, ref } = makeExecute({
      snapshot: before,
      readWords: async () => [{
        label: '旁证', bbox: { x0: 204, y0: 164, x1: 308, y1: 220 }, confidence: 0.6,
      }],
    });
    const inspect: PolicyAction = {
      kind: 'inspect',
      payload: { region: { x0: 200, y0: 160, x1: 312, y1: 224 } },
      rationale: '#176', expectedEffect: '无像素影响', utility: 0.5, riskTier: 'benign',
    };
    await execute(inspect);
    const once = ref().current;
    await execute(inspect);
    assert.equal(ref().current, once, '无指纹不得让同一快照代际的隐藏旁证重复新增');
  } finally {
    world.restore();
  }
});

test('#176：完整感知替换快照后，旧代际旁证账不得压制新 OCR 证据', async () => {
  const world = patchWorld();
  try {
    const before = composeSnapshot({
      width: 512,
      height: 384,
      dhash: 'aaaaaaaaaaaaaaaa',
      vlmElements: [{
        id: 'v-target', label: '目标', role: 'button',
        bbox: { x0: 200, y0: 160, x1: 312, y1: 224 },
        center: { x: 256, y: 192 }, confidence: 0.6, source: 'vlm',
      }],
      now: 1_000,
    });
    const { execute, ref } = makeExecute({
      snapshot: before,
      readWords: async () => [{
        label: '旁证', bbox: { x0: 204, y0: 164, x1: 308, y1: 220 }, confidence: 0.6,
      }],
    });
    const inspect: PolicyAction = {
      kind: 'inspect',
      payload: { region: { x0: 200, y0: 160, x1: 312, y1: 224 } },
      rationale: '#176', expectedEffect: '无像素影响', utility: 0.5, riskTier: 'benign',
    };
    await execute(inspect);
    ref().current = composeSnapshot({
      width: 512,
      height: 384,
      dhash: 'aaaaaaaaaaaaaaaa',
      vlmElements: [{
        id: 'v-new', label: '目标', role: 'button',
        bbox: { x0: 200, y0: 160, x1: 312, y1: 224 },
        center: { x: 256, y: 192 }, confidence: 0.6, source: 'vlm',
      }],
      now: 2_000,
    });
    const out = await execute(inspect);
    assert.ok(out.note?.includes('增量回流 1 词'), '新感知代际必须能重新接纳当前 OCR 旁证');
    assert.equal(ref().current?.elements.find(el => el.label === '目标')?.source, 'fusion');
  } finally {
    world.restore();
  }
});

test('ΝΩ-13 一修防御：OCR 读取失败 ⇒ 旧快照原样保持（检视诚实降级不伪读）', async () => {
  const world = patchWorld();
  try {
    const before = snapshotWithWords(
      [{ label: '旧词', bbox: { x0: 236, y0: 188, x1: 276, y1: 196 } }],
      1_000,
    );
    const { execute, ref } = makeExecute({
      snapshot: before,
      readWords: async () => { throw new Error('OCR 端口故障'); },
    });
    const out = await execute({
      kind: 'inspect',
      payload: { region: { x0: 200, y0: 160, x1: 312, y1: 224 } },
      rationale: 'ΝΩ-13', expectedEffect: '无像素影响', utility: 0.5, riskTier: 'benign',
    });
    assert.equal(out.outcome, 'no_effect');
    assert.ok(out.note?.includes('读取失败'), '诚实降级注记保持');
    assert.equal(ref().current, before, '旧快照原样保持（回流绝不伪造）');
  } finally {
    world.restore();
  }
});

test('ΝΩ-13 二修：spotDue 到期首发抽查恰一次，8 邻位重试零抽查', async () => {
  const world = patchWorld();
  try {
    // 样本序：两发命中（各 3 帧）+ 第三发全静 miss（首发 3 帧 + 8 邻位各 3 帧）
    const hitFrames = (base: number): FrameSample[] => [
      S(H0, H0, base), S(B(10), B(10), base + 1), S(B(12), B(12), base + 2),
    ];
    const missAll = Array.from({ length: 27 }, (_, i) => S(H0, H0, 100 + i));
    const { probe } = makeProbe({ samples: [...hitFrames(1), ...hitFrames(4), ...missAll] });
    let readCalls = 0;
    const { execute, getCaptures } = makeExecute({
      probe,
      readWords: async (): Promise<RuntimeWord[]> => { readCalls++; return []; },
    });
    await execute(clickAction()); // verifiedCount→1（1%3≠0）
    await execute(clickAction()); // verifiedCount→2（2%3≠0）
    assert.equal(readCalls, 0, '未到期零抽查');
    assert.equal(getCaptures(), 0, '探针在场且无 OCR 需求 ⇒ 零全帧截屏');
    const out = await execute(clickAction()); // verifiedCount→3 ⇒ spotDue 首发；重试全 miss
    assert.equal(out.outcome, 'no_effect');
    assert.equal(world.clicks.length, 2 + 9, '前两发命中 + 第三发首发与 8 邻位全 miss');
    assert.equal(out.verification?.retries, 8);
    assert.equal(readCalls, 1, '判据抽查恰首发一次 —— 重试期不再抽查');
    assert.equal(getCaptures(), 1, '抽查截屏恰一次（重试零截屏）');
  } finally {
    world.restore();
  }
});

test('ΑΚΜΗ-1 证据帧绑定：动作后判据抽查不得借用动作前屏幕的已证事实', async () => {
  const world = patchWorld();
  resetVerifiedFactsForTests();
  try {
    const criterion = '归档完成';
    const before = { ...snapshotWithWords([]), dhash: B(0) };
    recordVerifiedFact({
      sessionId: '_anon', criterion, kind: 'expected_text', fingerprint: before.dhash,
    });
    let reads = 0;
    const { execute, getCaptures } = makeExecute({
      snapshot: before,
      spec: { goal: '执行归档', successCriteria: [criterion] },
      dhashOf: async buf => buf[0] === 3 ? B(20) : before.dhash,
      readWords: async () => { reads++; return []; },
    });
    await execute(clickAction());
    await execute(clickAction());
    const out = await execute(clickAction());
    assert.equal(reads, 1, '第三步触发判据抽查');
    assert.equal(getCaptures(), 3);
    assert.deepEqual(out.criteriaEvidence ?? [], [], '新屏无 OCR 判据且指纹漂移 ⇒ 旧屏事实无授权');
  } finally {
    resetVerifiedFactsForTests();
    world.restore();
  }
});

test('ΑΚΜΗ-1 探针旁路绑定：抽查截屏指纹优先于探针样本与动作前快照', async () => {
  const world = patchWorld();
  resetVerifiedFactsForTests();
  try {
    const criterion = '归档完成';
    const before = { ...snapshotWithWords([]), dhash: B(0) };
    recordVerifiedFact({
      sessionId: '_anon', criterion, kind: 'expected_text', fingerprint: before.dhash,
    });
    const { probe } = makeProbe({
      samples: Array.from({ length: 9 }, (_, i) => {
        const frame = i % 3;
        return S(before.dhash, frame === 0 ? before.dhash : B(12), i + 1);
      }),
    });
    const { execute, getCaptures } = makeExecute({
      probe,
      snapshot: before,
      spec: { goal: '执行归档', successCriteria: [criterion] },
      dhashOf: async () => B(20),
      readWords: async () => [],
    });
    await execute(clickAction());
    await execute(clickAction());
    assert.equal(getCaptures(), 0, '未到期时探针旁路不截屏');
    const out = await execute(clickAction());
    assert.equal(getCaptures(), 1, '到期抽查读取实际证据帧');
    assert.deepEqual(out.criteriaEvidence ?? [], [], '探针样本同屏不得替实际 OCR 截屏作证');
  } finally {
    resetVerifiedFactsForTests();
    world.restore();
  }
});

test('ΑΚΜΗ-1 同屏复用：动作后证据帧未漂移时已证事实仍可免重复 OCR 判据', async () => {
  const world = patchWorld();
  resetVerifiedFactsForTests();
  try {
    const criterion = '归档完成';
    const before = { ...snapshotWithWords([]), dhash: B(0) };
    recordVerifiedFact({
      sessionId: '_anon', criterion, kind: 'expected_text', fingerprint: before.dhash,
    });
    const { execute } = makeExecute({
      snapshot: before,
      spec: { goal: '执行归档', successCriteria: [criterion] },
      dhashOf: async () => before.dhash,
      readWords: async () => [],
    });
    await execute(clickAction());
    await execute(clickAction());
    const out = await execute(clickAction());
    assert.deepEqual(out.criteriaEvidence, [{ index: 0, status: 'met' }]);
  } finally {
    resetVerifiedFactsForTests();
    world.restore();
  }
});

test('ΝΩ-13 三修正：哨兵焦点 + hitTest 在场 ⇒ click 落点回填 ROI 判决', async () => {
  const world = patchWorld();
  try {
    // click 命中（3 帧）→ type：before 区域指纹 B(10) → 门后 B(14)（距 4 > 2 ⇒ ROI 变而全屏静）
    const { probe, calls } = makeProbe({
      samples: [
        S(H0, H0, 1), S(B(10), B(10), 2), S(B(12), B(12), 3),
        S(H0, B(10), 4), S(H0, B(10), 5), S(H0, B(14), 6),
      ],
      hit: { available: true, classification: 'control', controlType: 'EditControl' },
    });
    const { execute } = makeExecute({ probe }); // 不注入 focus ⇒ 禁用态哨兵远点
    await execute(clickAction()); // 真实派发 ⇒ 闭包记落点 (0.5, 0.5)
    const out = await execute({
      kind: 'type', payload: { text: 'hello' },
      rationale: 't', expectedEffect: 't', utility: 0.5, riskTier: 'benign',
    });
    assert.deepEqual(world.typed, ['hello']);
    assert.equal(out.outcome, 'progress');
    assert.equal(out.verification?.roiChanged, true, '回填焦点 ⇒ ROI 三区判决（非全屏降级）');
    assert.equal(out.verification?.fullscreenChanged, false, '全屏静 —— Toast 类局部反馈不漏');
    assert.ok(!out.verification?.degraded.includes('roi'), 'ROI 证据链在场');
    assert.ok(out.note?.includes('hitTest 回填'), 'note 记回填归因');
    assert.equal(calls.hits, 2, 'click 预检 + type 回填各恰一次 hitTest');
  } finally {
    world.restore();
  }
});

test('ΝΩ-13 三修降级：hitTest 端口缺席 ⇒ 哨兵焦点保持全屏判决（旧行为）', async () => {
  const world = patchWorld();
  try {
    // 最小探针：只有帧采样（hitTestPoint 方法缺席 —— 端口缺席的诚实降级面）
    const queue: FrameSample[] = [
      S(H0, H0, 1), S(B(10), B(10), 2), S(B(12), B(12), 3), // click：命中（落点已记）
      S(H0, null, 4), S(B(6), null, 5), S(B(10), null, 6),  // type：全屏变（降级判决面）
    ];
    const minimal: ExecWorldProbe = {
      sampleFrame: async () => queue.shift() ?? null,
      frameDiff: async () => null,
      frameRowMeans: async () => null,
    };
    const { execute } = makeExecute({ probe: minimal }); // 不注入 focus ⇒ 哨兵
    await execute(clickAction());
    const out = await execute({
      kind: 'type', payload: { text: 'hello' },
      rationale: 't', expectedEffect: 't', utility: 0.5, riskTier: 'benign',
    });
    assert.deepEqual(world.typed, ['hello']);
    assert.equal(out.verification?.roiChanged, null, '无 ROI 判决');
    assert.ok(out.verification?.degraded.includes('roi'), '诚实降级记 roi（与接线前一致）');
    assert.ok(!out.note?.includes('回填'), '无回填归因');
    assert.equal(out.outcome, 'progress', '全屏变 ⇒ progress（旧行为保持）');
  } finally {
    world.restore();
  }
});

test('ΝΩ-13 三修降级：hitTest 证实失败（unavailable）⇒ 全屏判决（诚实降级）', async () => {
  const world = patchWorld();
  try {
    const { probe, calls } = makeProbe({
      samples: [
        S(H0, H0, 1), S(B(10), B(10), 2), S(B(12), B(12), 3),
        S(H0, null, 4), S(B(6), null, 5), S(B(10), null, 6),
      ],
      hit: { available: false, classification: 'unavailable', controlType: null },
    });
    const { execute } = makeExecute({ probe }); // 不注入 focus ⇒ 哨兵
    await execute(clickAction());
    const out = await execute({
      kind: 'type', payload: { text: 'hello' },
      rationale: 't', expectedEffect: 't', utility: 0.5, riskTier: 'benign',
    });
    assert.deepEqual(world.typed, ['hello']);
    assert.equal(out.verification?.roiChanged, null, '证实失败 ⇒ 不回填');
    assert.ok(out.verification?.degraded.includes('roi'), '诚实降级记 roi');
    assert.ok(!out.note?.includes('回填'), '无回填归因');
    assert.equal(calls.hits, 2, 'click 预检 + type 证实尝试各恰一次');
    assert.equal(out.outcome, 'progress', '全屏变 ⇒ progress（旧行为保持）');
  } finally {
    world.restore();
  }
});

// ─── OSWorld 跨动作保持：自主执行面 ───

function autonomyHoldAction(kind: string, payload: Record<string, unknown> = {}): RuntimePolicyAction {
  return {
    kind, payload, rationale: '测试跨动作保持', expectedEffect: '输入保持状态按契约变化',
    utility: 0.5, riskTier: 'benign',
  } as RuntimePolicyAction;
}

function makeHoldRuntime() {
  const calls: string[] = [];
  const active = new Map<string, { hold_id: string; kind: 'key' | 'mouse'; target: string; ttl_ms: number; remaining_ms: number }>();
  let seq = 0;
  const inputHolds = {
    holdKey: async (key: string, ttlMs = 30_000) => {
      calls.push(`holdKey:${key}:${ttlMs}`);
      const hold_id = `key-lease-${++seq}`;
      active.set(hold_id, { hold_id, kind: 'key', target: key, ttl_ms: ttlMs, remaining_ms: ttlMs });
      return { hold_id, kind: 'key' as const, target: key, ttl_ms: ttlMs, held: true, dry_run: false };
    },
    holdMouse: async (button: 'left' | 'right' | 'middle' = 'left', ttlMs = 30_000) => {
      calls.push(`holdMouse:${button}:${ttlMs}`);
      const hold_id = `mouse-lease-${++seq}`;
      active.set(hold_id, { hold_id, kind: 'mouse', target: button, ttl_ms: ttlMs, remaining_ms: ttlMs });
      return { hold_id, kind: 'mouse' as const, target: button, ttl_ms: ttlMs, held: true, dry_run: false };
    },
    releaseHold: async (holdId: string) => {
      calls.push(`releaseHold:${holdId}`);
      const released = active.delete(holdId);
      return { hold_id: holdId, released, reason: released ? 'explicit' : 'not-found' };
    },
    releaseAllHolds: async (reason = 'explicit') => {
      calls.push(`releaseAllHolds:${reason}`);
      const hold_ids = [...active.keys()];
      active.clear();
      return { released: hold_ids.length, hold_ids, reason };
    },
    getInputHolds: async () => { calls.push('getInputHolds'); return [...active.values()]; },
    getInputHoldAudit: async () => { calls.push('getInputHoldAudit'); return []; },
  };
  const execute = createExecute({
    spec: { goal: '保持输入', successCriteria: [] },
    inputHolds,
    capture: async () => { throw new Error('租约状态动作不得截屏'); },
    sleep: async () => {},
  });
  return { execute, inputHolds, active, calls };
}

test('OSWorld autonomy dispatches all six hold/observe faces without visual verification', async () => {
  const { execute, active, calls } = makeHoldRuntime();
  const key = await execute(autonomyHoldAction('hold_key', { key: 'alt', ttl_ms: 1200 }));
  const mouse = await execute(autonomyHoldAction('hold_mouse', { button: 'left', ttl_ms: 1300 }));
  assert.equal(key.outcome, 'progress');
  assert.equal(mouse.outcome, 'progress');
  assert.equal(key.verification?.fullscreenChanged, null);
  assert.equal(mouse.verification?.roiChanged, null);
  const holds = await execute(autonomyHoldAction('input_holds'));
  const audit = await execute(autonomyHoldAction('input_hold_audit'));
  assert.equal(holds.outcome, 'no_effect');
  assert.equal(audit.outcome, 'no_effect');
  assert.match(holds.note ?? '', /key-lease-1/);
  assert.match(audit.note ?? '', /审计/);
  const release = await execute(autonomyHoldAction('release_hold', { hold_id: 'key-lease-1' }));
  assert.equal(release.outcome, 'progress');
  const releaseAll = await execute(autonomyHoldAction('release_all_holds', { reason: 'test-done' }));
  assert.equal(releaseAll.outcome, 'progress');
  assert.equal(active.size, 0);
  assert.deepEqual(calls, [
    'holdKey:alt:1200', 'holdMouse:left:1300', 'getInputHolds', 'getInputHoldAudit',
    'releaseHold:key-lease-1', 'releaseAllHolds:test-done',
  ]);
});

test('OSWorld autonomy rejects malformed hold payloads before any backend dispatch', async () => {
  const { execute, calls, active } = makeHoldRuntime();
  const invalid = [
    autonomyHoldAction('hold_key', { key: '   ' }),
    autonomyHoldAction('hold_key', { key: 'ctrl', ttl_ms: 0 }),
    autonomyHoldAction('hold_key', { key: 'ctrl', ttl_ms: 120_001 }),
    autonomyHoldAction('hold_key', { key: 'ctrl', ttl_ms: 1.5 }),
    autonomyHoldAction('hold_key', { key: 'x'.repeat(65) }),
    autonomyHoldAction('hold_mouse', { button: 'side' }),
    autonomyHoldAction('release_hold', { hold_id: '' }),
    autonomyHoldAction('release_hold', { hold_id: 'x'.repeat(129) }),
    autonomyHoldAction('release_all_holds', { reason: 42 }),
    autonomyHoldAction('release_all_holds', { reason: 'x'.repeat(65) }),
  ];
  for (const action of invalid) {
    const result = await execute(action);
    assert.equal(result.outcome, 'error', `${String(action.kind)} malformed payload must fail`);
  }
  assert.deepEqual(calls, []);
  assert.equal(active.size, 0);
});

test('OSWorld autonomy accepts exact public hold text bounds without dispatching malformed values', async () => {
  const { execute, calls, active } = makeHoldRuntime();
  const key = await execute(autonomyHoldAction('hold_key', { key: 'x'.repeat(64), ttl_ms: 1000 }));
  const id = key.verification ? (await execute(autonomyHoldAction('input_holds'))).note?.match(/key-lease-1/)?.[0] : undefined;
  assert.equal(key.outcome, 'progress');
  assert.equal(id, 'key-lease-1');
  const releaseId = 'x'.repeat(128);
  active.set(releaseId, { hold_id: releaseId, kind: 'key', target: 'alt', ttl_ms: 30_000, remaining_ms: 30_000 });
  const release = await execute(autonomyHoldAction('release_hold', { hold_id: releaseId }));
  assert.equal(release.outcome, 'progress');
  const all = await execute(autonomyHoldAction('release_all_holds', { reason: 'x'.repeat(64) }));
  assert.equal(all.outcome, 'progress');
  assert.deepEqual(calls, [
    `holdKey:${'x'.repeat(64)}:1000`, 'getInputHolds',
    `releaseHold:${releaseId}`, `releaseAllHolds:${'x'.repeat(64)}`,
  ]);
  assert.equal(active.size, 0);
});

test('OSWorld autonomy hotkey judges active held keys and fails closed on hold-state read failure', async () => {
  const blocked = makeHoldRuntime();
  await blocked.inputHolds.holdKey('alt');
  const dispatches: string[][] = [];
  const recordDispatch = (keys: readonly string[]): void => { dispatches.push([...keys]); };
  const execute = createExecute({
    spec: { goal: '有效热键', successCriteria: [] },
    inputHolds: blocked.inputHolds,
    hotkeyBlacklistCsv: 'alt+f4',
    pressHotkey: async (keys: readonly string[], guard?: (effective: readonly string[]) => void | Promise<void>) => {
      await guard?.([...keys, 'alt']);
      recordDispatch(keys);
    },
    capture: async () => { throw new Error('被拦截热键不得截屏'); },
    sleep: async () => {},
  });
  const result = await execute(autonomyHoldAction('hotkey', { keys: ['f4'] }));
  assert.equal(result.outcome, 'no_effect');
  assert.match(result.note ?? '', /黑名单|blacklist/);
  assert.deepEqual(dispatches, []);

  const unreadable = createExecute({
    spec: { goal: '有效热键', successCriteria: [] },
    inputHolds: { ...blocked.inputHolds, getInputHolds: async () => { throw new Error('holds unavailable'); } },
    hotkeyBlacklistCsv: 'alt+f4',
    pressHotkey: async (keys: readonly string[], guard?: (effective: readonly string[]) => void | Promise<void>) => {
      await guard?.(keys);
      recordDispatch(keys);
    },
    capture: async () => { throw new Error('不可判热键不得截屏'); },
    sleep: async () => {},
  });
  const failed = await unreadable(autonomyHoldAction('hotkey', { keys: ['f4'] }));
  assert.equal(failed.outcome, 'no_effect');
  assert.match(failed.note ?? '', /保持状态|holds/);
  assert.deepEqual(dispatches, []);
});

test('OSWorld buildAutonomyStack wires config hotkey blacklist without overriding explicit policy', async () => {
  const { inputHolds } = makeHoldRuntime();
  const dispatches: string[][] = [];
  const deps: RuntimeDeps = {
    inputHolds,
    pressHotkey: async (keys: readonly string[], guard?: (effective: readonly string[]) => void | Promise<void>) => {
      await guard?.(keys);
      dispatches.push([...keys]);
    },
    capture: async () => Buffer.from([1]),
    imageSize: async () => ({ width: 1920, height: 1080 }),
    dhashOf: async () => 'aaaaaaaaaaaaaaaa',
    readWords: async (): Promise<RuntimeWord[]> => [],
    sleep: async () => {},
  };
  const config = {
    hotkeyBlacklist: 'alt+f4',
    autonomyW1Exec: false,
    autonomyW1FrameGate: false,
  } as Config;
  buildAutonomyStack(config, deps);
  assert.equal(deps.hotkeyBlacklistCsv, 'alt+f4');
  await inputHolds.holdKey('alt');
  const execute = createExecute({ ...deps, spec: { goal: '配置热键闸', successCriteria: [] } });
  const blocked = await execute(autonomyHoldAction('hotkey', { keys: ['f4'] }));
  assert.equal(blocked.outcome, 'no_effect');
  assert.deepEqual(dispatches, []);

  const explicitDeps: RuntimeDeps = { ...deps, hotkeyBlacklistCsv: 'ctrl+w' };
  buildAutonomyStack(config, explicitDeps);
  assert.equal(explicitDeps.hotkeyBlacklistCsv, 'ctrl+w');
  const explicitExecute = createExecute({ ...explicitDeps, spec: { goal: '显式热键闸', successCriteria: [] } });
  await explicitExecute(autonomyHoldAction('hotkey', { keys: ['f4'] }));
  assert.deepEqual(dispatches, [['f4']]);
});

test('OSWorld autonomy cleanup retries only failed owned leases without skipping siblings', async () => {
  const { inputHolds } = makeHoldRuntime();
  const releaseHold = inputHolds.releaseHold;
  const calls: string[] = [];
  let firstPass = true;
  const execute = createExecute({
    spec: { goal: '保持输入清理', successCriteria: [] },
    inputHolds: {
      ...inputHolds,
      releaseHold: async (holdId: string) => {
        calls.push(holdId);
        if (firstPass && holdId === 'key-lease-1') return { hold_id: holdId, released: false, reason: 'busy' };
        if (firstPass && holdId === 'key-lease-2') throw new Error('transport interrupted');
        return releaseHold(holdId);
      },
    },
    capture: async () => { throw new Error('租约状态动作不得截屏'); },
    sleep: async () => {},
  });
  await execute(autonomyHoldAction('hold_key', { key: 'alt' }));
  await execute(autonomyHoldAction('hold_key', { key: 'shift' }));
  await execute(autonomyHoldAction('hold_key', { key: 'ctrl' }));
  const cleanup = (execute as typeof execute & { releaseInputHolds?: (reason: string) => Promise<void> }).releaseInputHolds;
  assert.equal(typeof cleanup, 'function');

  await cleanup?.('first-pass');
  assert.deepEqual(calls, ['key-lease-1', 'key-lease-2', 'key-lease-3']);
  assert.deepEqual((await inputHolds.getInputHolds()).map(hold => hold.hold_id), ['key-lease-1', 'key-lease-2']);

  firstPass = false;
  await cleanup?.('retry-pass');
  assert.deepEqual(calls.slice(3), ['key-lease-1', 'key-lease-2']);
  assert.deepEqual(await inputHolds.getInputHolds(), []);
});

test('OSWorld autonomy cleanup releases only leases created by this executor', async () => {
  const { execute, inputHolds, calls } = makeHoldRuntime();
  await execute(autonomyHoldAction('hold_key', { key: 'ctrl' }));
  await inputHolds.holdMouse('right');
  await execute(autonomyHoldAction('release_hold', { hold_id: 'stale-lease' }));
  const cleanup = (execute as typeof execute & { releaseInputHolds?: (reason: string) => Promise<void> }).releaseInputHolds;
  assert.equal(typeof cleanup, 'function');
  await cleanup?.('test-finish');
  assert.deepEqual(calls.slice(-2), ['releaseHold:stale-lease', 'releaseHold:key-lease-1']);
  assert.deepEqual((await inputHolds.getInputHolds()).map(hold => hold.hold_id), ['mouse-lease-2']);
});
