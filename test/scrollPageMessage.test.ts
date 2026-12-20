// test/scrollPageMessage.test.ts
// scroll_page 大幅滚动诚实降级消息执法册（#20 重叠置信门之消费面兄弟缺陷）。
//
// 真实缺口（生产可达，PageDown/滚轮多格）：大幅滚动（~57 行 ≈ 89% 屏高）成功，
// 但前后帧重叠仅 7 行 < 半窗 ⇒ motionEstimator reliable=false ⇒ judgeScroll
// effective=false / directionConsistent=null（诚实降级，方向不可信）。惟
// scrollPage.ts next_step 的 !effective 分支无条件落「NO EFFECT: the content
// barely moved — … Click inside the scrollable region first, then retry」——
// 但 closed_loop.content_shift_rows=57（内容动了很多！）。消息自相矛盾 + 假声明
// 「barely moved」+ 误导模型「点击+重试」（会再次滚动过冲）。判据 (a) 违背消息
// 自身「barely moved」立法 + (c) 锚点内部矛盾（content_shift_rows=57 vs barely moved）。
//
// 修法：!effective 分支区分「真微动」（|shift|<1 或 reliable!==false）与「大位移
// 但方向不可信」（|shift|≥1 && reliable===false），后者给诚实消息（LARGE SHIFT,
// DIRECTION UNVERIFIED：内容动了 N 行/列但重叠太小无法可靠判向，take_screenshot
// 核实后再滚，勿盲目点击重试）。水平臂同律（消费 colEst）。
//
// 全离线确定性：假 adapter（backend._setAdapterForTests）按帧查表返回行/列亮度；
// 纯平移用主信号窗口构造（无 wrap 不连续 ⇒ 残差近零）；system.scroll monkey-patch。
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import type { Config } from '../src/config.ts';
import { createScrollPageTool, COLUMN_STRIP_COUNT } from '../src/tools/scrollPage.ts';
import * as backend from '../src/physicalBackend.ts';
import type { PhysicalExecutionAdapter } from '../src/physicalExecution/contracts.ts';
import { system } from '../src/system.ts';

const ok = <T,>(value: T) => ({ ok: true as const, value });
const GRID = 64;

/** 主信号窗口纯平移：after[i]=before[i-shift]（shift>0=内容下移）。 */
function translatedRows(shift: number): { before: number[]; after: number[] } {
  const k = Math.abs(shift);
  const master = Array.from({ length: GRID + k }, (_, i) => 128 + 60 * Math.sin(i / 3.7));
  const before = shift >= 0 ? master.slice(k) : master.slice(0, GRID);
  const after = shift >= 0 ? master.slice(0, GRID) : master.slice(k);
  return { before, after };
}

function makeConfig(over: Partial<Config> = {}): Config {
  return { verifyActions: true, dryRun: false, actionSettleMs: 1, ...(over as object) } as Config;
}

/** 假物理世界：metaOnly 截图（帧 id 递增）+ 行亮度按帧查表 + 列亮度（垂直条带）按帧查表。 */
function makeWorld(rowsBefore: number[], rowsAfter: number[], colsBefore?: number[], colsAfter?: number[]): PhysicalExecutionAdapter {
  let nextFrame = 0;
  return {
    takeScreenshot: async () => {
      nextFrame += 1;
      return ok({
        dhash: '', region_dhash: '', frame_id: nextFrame, width: 1920, height: 1080,
        transport: 'base64', name: '', size: 0, shape: [0, 0, 0], dtype: '', stride: 0,
        format: '', captured_at: 0, image_base64: '',
      });
    },
    frameRowmeans: async (frameId: number) =>
      ok({ frame_id: frameId, rows: frameId === 1 ? [...rowsBefore] : [...rowsAfter] }),
    frameStats: async (frameId: number, regions: Array<{ x: number }>) => {
      const table = frameId === 1 ? colsBefore : colsAfter;
      return ok({ frame_id: frameId, stats: regions.map((_, i) => ({ mean: table?.[i] ?? 128, stdev: 0 })) });
    },
  } as unknown as PhysicalExecutionAdapter;
}

function patchScroll(): () => void {
  const host = system as unknown as { scroll: unknown };
  const saved = host.scroll;
  host.scroll = async () => { /* 假世界：滚动即生效（帧表已编码前后差） */ };
  return () => { host.scroll = saved; };
}

async function runScroll(config: Config, args: { direction: string; amount?: number }): Promise<Record<string, any>> {
  const tool = createScrollPageTool(config);
  const exec = (tool as unknown as { execute: (a: unknown) => Promise<string> }).execute.bind(tool);
  return JSON.parse(await exec(args)) as Record<string, any>;
}

afterEach(() => { backend._setAdapterForTests(null); });

test('诚实降级①：纵向下滚 57 行（PageDown ~89%）reliable=false ⇒ next_step 不得谎称 barely moved/NO EFFECT', async () => {
  const { before, after } = translatedRows(-57); // 内容上移 57 = scroll down 的物理后果
  backend._setAdapterForTests(makeWorld(before, after));
  const restore = patchScroll();
  try {
    const out = await runScroll(makeConfig(), { direction: 'down', amount: 900 });
    const cl = out.state_anchor.closed_loop;
    assert.equal(out.status, 'SUCCESS');
    assert.ok(Math.abs(cl.content_shift_rows) >= 50, `内容确实大幅移动：${cl.content_shift_rows}`);
    assert.equal(cl.effective, false, '重叠 7<32 ⇒ reliable=false ⇒ 方向不可信诚实降级');
    assert.equal(cl.direction_consistent, null, '方向诚实缺席（绝不报相反）');
    assert.equal(cl.at_boundary, false);
    assert.ok(!/barely moved|NO EFFECT/i.test(out.next_step),
      `大幅位移不得谎称微动/无效（锚点 content_shift_rows=${cl.content_shift_rows} 自相矛盾）：${out.next_step}`);
    assert.ok(/unverified|untrustworthy|overlap|large/i.test(out.next_step),
      `消息须诚实申报大位移/方向未核实：${out.next_step}`);
    assert.ok(!/click inside|then retry/i.test(out.next_step),
      `不得误导盲目点击重试（会再次滚动过冲）：${out.next_step}`);
  } finally { restore(); }
});

test('诚实降级②：水平右滚 20 列（>半网格 16）colEst.reliable=false ⇒ 同律诚实消息（列单位）', async () => {
  const N = COLUMN_STRIP_COUNT; // 32
  const k = 20;
  const master = Array.from({ length: N + k }, (_, i) => 128 + 60 * Math.sin(i / 3.7));
  const colsBefore = master.slice(k);
  const colsAfter = master.slice(0, N);
  const flat = Array.from({ length: GRID }, () => 128); // 纵向无位移
  backend._setAdapterForTests(makeWorld(flat, [...flat], colsBefore, colsAfter));
  const restore = patchScroll();
  try {
    const out = await runScroll(makeConfig(), { direction: 'right', amount: 900 });
    const cl = out.state_anchor.closed_loop;
    assert.equal(out.status, 'SUCCESS');
    assert.ok(Math.abs(cl.content_shift_cols) >= 16, `列确实大幅移动：${cl.content_shift_cols}`);
    assert.equal(cl.effective, false, '列重叠 12<16 ⇒ reliable=false 降级');
    assert.equal(cl.direction_consistent, null);
    assert.ok(!/barely moved|NO EFFECT/i.test(out.next_step),
      `大幅列移不得谎称微动/无效（content_shift_cols=${cl.content_shift_cols}）：${out.next_step}`);
    assert.ok(/unverified|untrustworthy|overlap|large/i.test(out.next_step), `诚实申报：${out.next_step}`);
  } finally { restore(); }
});

test('零回归③：纵向下滚 3 行（清洁案）⇒ effective=true + 常规消息（不落诚实降级臂）', async () => {
  const { before, after } = translatedRows(-3);
  backend._setAdapterForTests(makeWorld(before, after));
  const restore = patchScroll();
  try {
    const out = await runScroll(makeConfig(), { direction: 'down', amount: 5 });
    const cl = out.state_anchor.closed_loop;
    assert.equal(cl.effective, true);
    assert.equal(cl.direction_consistent, true);
    assert.ok(!/LARGE SHIFT|DIRECTION UNVERIFIED/i.test(out.next_step), `清洁案不得落诚实降级臂：${out.next_step}`);
    assert.ok(/take_screenshot/i.test(out.next_step), `常规复查指引：${out.next_step}`);
  } finally { restore(); }
});

test('零回归④：边界（前后帧全同）⇒ at_boundary=true + AT BOUNDARY 消息（防徒劳重试，不变）', async () => {
  const { before } = translatedRows(0);
  backend._setAdapterForTests(makeWorld(before, [...before]));
  const restore = patchScroll();
  try {
    const out = await runScroll(makeConfig(), { direction: 'down', amount: 5 });
    const cl = out.state_anchor.closed_loop;
    assert.equal(cl.at_boundary, true);
    assert.equal(cl.effective, false);
    assert.ok(/AT BOUNDARY/i.test(out.next_step), `边界消息不变：${out.next_step}`);
    assert.ok(!/LARGE SHIFT|DIRECTION UNVERIFIED/i.test(out.next_step), `边界不得落诚实降级臂：${out.next_step}`);
  } finally { restore(); }
});

test('Action Lifecycle opt-in preserves scroll output and marks the legacy boundary exactly once', async () => {
  const { before, after } = translatedRows(-3);
  const runOnce = async (lifecycle: boolean) => {
    backend._setAdapterForTests(makeWorld(before, after));
    const host = system as unknown as { scroll: unknown };
    const saved = host.scroll;
    let calls = 0;
    let guardCalls = 0;
    host.scroll = async (_direction: unknown, _amount: unknown, _surface: unknown, guard?: () => void | string | Promise<void | string | undefined>) => {
      calls++;
      if (typeof guard === 'function') {
        guardCalls++;
        await guard();
      }
    };
    try {
      const out = await runScroll(makeConfig({ actionSpineLifecycle: lifecycle }), { direction: 'down', amount: 5 });
      return { out, calls, guardCalls };
    } finally {
      host.scroll = saved;
    }
  };
  const legacy = await runOnce(false);
  const lifecycle = await runOnce(true);
  assert.deepEqual(lifecycle.out, legacy.out);
  assert.equal(legacy.calls, 1);
  assert.equal(legacy.guardCalls, 0);
  assert.equal(lifecycle.calls, 1);
  assert.equal(lifecycle.guardCalls, 1);
});

test('Action Lifecycle atomic scroll crosses one boundary and never falls back after dispatch', async () => {
  const { before, after } = translatedRows(-3);
  const base = makeWorld(before, after);
  let atomicCalls = 0;
  const adapter = {
    ...base,
    atomicAction: async (args: { verb: string; params: Record<string, unknown> }) => {
      atomicCalls++;
      assert.equal(args.verb, 'scroll_page');
      assert.deepEqual(args.params, { direction: 'down', amount: 5 });
      return {
        ok: true,
        value: {
          verb: 'scroll_page',
          before: { dhash: '0000000000000000', region_dhash: null, frame_id: 1 },
          after: {
            stable: true,
            dhash: 'ffffffffffffffff',
            region_dhash: null,
            region_dhash2: null,
            frame_id: 2,
            stable_distance: 64,
            polls: 1,
            elapsed_ms: 1,
          },
          receipt: { delivery: 'sent' },
        },
      };
    },
  } as unknown as PhysicalExecutionAdapter;
  backend._setAdapterForTests(adapter, {
    ok: true, version: '0.10.0', screen: { width: 1920, height: 1080 },
  } as never);
  const host = system as unknown as { scroll: unknown };
  const saved = host.scroll;
  let scrollCalls = 0;
  host.scroll = async () => { scrollCalls++; };
  try {
    const out = await runScroll(makeConfig({ actionSpineLifecycle: true }), { direction: 'down', amount: 5 });
    assert.equal(out.status, 'SUCCESS', JSON.stringify(out));
    assert.equal(out.state_anchor.closed_loop.effective, true);
    assert.equal(atomicCalls, 1);
    assert.equal(scrollCalls, 0);
  } finally {
    host.scroll = saved;
  }
});