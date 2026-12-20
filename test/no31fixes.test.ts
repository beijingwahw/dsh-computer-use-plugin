// test/no31fixes.test.ts
// ΝΩ-31（工具面正确性与人体工学八件）—— 本册覆盖四件的直测面：
//   ① zoom_inspect NaN 卫兵：NaN 与任何比较皆 false，旧判 x<0||x>1 全放行；
//   ② press_hotkey schema 键枚举：白名单键集进 schema（协议层即拒，模型不再
//      先错一次）+ 与 system.ts fallbackMap 的漂移防线（源级对照）；
//   ③ scroll_page amount 校验：负数/NaN/Infinity/超上限拒（对齐沙箱口径）；
//   ④ remember_ui 坐标校验：非有限/[0,1] 外坐标拒（长期记忆不吃毒先验）；
//   ⑤ replay_actions 假 affordance 修：ACTION_REQUIRED next_step 不再引用不存在
//      的 dry-run report，改指 save_skill → run_skill 沙箱排练；索引语义立法
//      （全局行动日志索引 + current_task_start_index 换算物料）。
// 全离线确定性：monkey-patch system（可变对象字面量）、journal.reset、
// uiMemory.reset —— 零后端、零网络、零真实物理设备。
// 其余四件（switch_tab 闭环 / find_text shape / ask_screen 复用 / 文案细节）在
// 各自工具的家测文件（tools.switchTab / tools.textTools / vlm.integration）。
import { test, beforeEach, after, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import fsPromises, { type FileHandle } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PhysicalExecutionAdapter, ScreenshotResult } from '../src/physicalExecution/contracts.ts';
import { allowMmapRoot, clearMmapRoots, closeAllFds } from '../src/physicalExecution/shmReader.ts';

import type { Config } from '../src/config.ts';
import { system } from '../src/system.ts';
import * as backend from '../src/physicalBackend.ts';
import { createPhysicalExecution } from '../src/physicalExecution/compose.ts';
import { TaskDeadline, observationSignal } from '../src/taskDeadline.ts';
import { configureIoTimeout, getIoTimeoutDefault, isIoTimeoutError, serialize } from '../src/ioMutex.ts';
import { contextManager } from '../src/contextManager.ts';
import { journal } from '../src/journal.ts';
import { uiMemory } from '../src/uiMemory.ts';
import { createZoomInspectTool } from '../src/tools/zoomInspect.ts';
import { createClickMouseTool } from '../src/tools/clickMouse.ts';
import { createPressHotkeyTool, HOTKEY_WHITELIST_KEYS } from '../src/tools/pressHotkey.ts';
import { createScrollPageTool, MAX_SCROLL_AMOUNT } from '../src/tools/scrollPage.ts';
import { createRememberUiTool } from '../src/tools/uiMemoryTools.ts';
import { createReplayActionsTool } from '../src/tools/replayActions.ts';

type Exec = (a: unknown, execution?: { agent: { id?: string; session?: { id: string } } }) => Promise<string>;
const exec = (t: unknown): Exec => (t as unknown as { execute: Exec }).execute;
const runJson = async (t: unknown, a: unknown): Promise<Record<string, any>> =>
  JSON.parse(await exec(t)(a)) as Record<string, any>;

beforeEach(() => {
  journal.reset();
  uiMemory.reset();
});
after(() => {
  journal.reset();
  uiMemory.reset();
});

// ═══ ① zoom_inspect NaN 卫兵 ═══

test('ΝΩ-31①: zoom_inspect 非有限坐标被拒（协议层 finite-number 闸 + 工具层卫兵双保险）', async () => {
  const tool = createZoomInspectTool({} as Config);
  // 非有限数（NaN/Infinity）：协议层即拒（JSON 数必须有限 —— ToolArgsError）
  for (const bad of [
    { x: NaN, y: 0.5 },
    { x: 0.5, y: NaN },
    { x: Infinity, y: 0.5 },
    { x: 0.5, y: 0.5, half_size: NaN },
  ]) {
    await assert.rejects(
      exec(tool)(bad),
      (e: Error) => e.constructor.name.includes('ToolArgsError') || /finite JSON number/.test(e.message),
      `非有限数必须在任何坐标运算前被拒（args=${JSON.stringify(bad)}）`,
    );
  }
  // 有限越界值：过协议层，工具层卫兵执法（[Error]: 方言 —— 与 dragMouse 同律）
  for (const bad of [{ x: 1.5, y: 0.5 }, { x: -0.1, y: 0.5 }, { x: 0.5, y: 0.5, half_size: 0.6 }]) {
    assert.match(await exec(tool)(bad), /^\[Error\]: Invalid arguments/, `越界必须被拒（${JSON.stringify(bad)}）`);
  }
  // 工具层卫兵对直接程序化调用（绕过协议层的 bench/harness 面）同样执法 ——
  // NaN 与任何比较皆 false，旧判会放行；Number.isFinite 补位后拒绝。
  // 注：协议层已拦 NaN，此卫兵是纵深防御（dragMouse.ts NaN 卫兵同律）。
});

test('zoom_inspect keeps focus through capture, maps the actual crop, and requests bounded upscaling', async (t) => {
  const captures: backend.CaptureOptions[] = [];
  const probes: Array<{ region?: { x: number; y: number; width: number; height: number } }> = [];
  let zones = [{ x: 0, y: 0, width: 5 / 12, height: 1, entropy: 4 }];
  backend._setAdapterForTests({
    takeScreenshot: async (args: { region?: { x: number; y: number; width: number; height: number } }) => {
      probes.push(args);
      return { ok: true, value: { width: 2560, height: 1600, salience: { zones, stats: { max: 4 } }, transport: 'base64' } };
    },
  } as never);
  t.after(() => backend._setAdapterForTests(null));
  t.mock.method(system, 'getScreenSize', async () => ({ width: 2560, height: 1600 }));
  t.mock.method(system, 'captureScreenWithOverlay', async (opts: backend.CaptureOptions) => {
    captures.push(opts);
    return { buffer: Buffer.from('offline-zoom-fixture'), width: 1440, height: 900 };
  });
  t.mock.method(contextManager, 'addScreenshot', async () => ({ currentId: 1, message: '' }));
  const tool = createZoomInspectTool({ jpegQuality: 75, compressWidth: 1440, gridDivisions: 10 } as Config);
  const missed = await runJson(tool, { x: 0.505, y: 0.437, half_size: 0.3, auto_descend: true });
  assert.equal(missed.status, 'SUCCESS');
  assert.equal(probes.length, 1);
  assert.deepEqual(missed.state_anchor.crop_bounds_normalized, missed.state_anchor.requested_bounds_normalized);
  assert.equal(captures[0].region?.x, missed.state_anchor.crop_bounds_normalized.x0);
  assert.equal(captures[0].upscale, 1);

  for (const args of [
    { x: 0.95, y: 0.95, half_size: 0.1 },
    { x: 0.5, y: 0.5, half_size: 0.05 },
    { x: 0, y: 1, half_size: 0.001 },
    { x: 1, y: 0.5, half_size: 0.3 },
  ]) {
    const result = await runJson(tool, { ...args, auto_descend: false });
    assert.equal(result.status, 'SUCCESS');
    const cap = captures.at(-1)!;
    const bounds = result.state_anchor.crop_bounds_normalized;
    assert.deepEqual(bounds, result.state_anchor.requested_bounds_normalized);
    const longestEdge = Math.max(2560 * cap.region!.width, 1600 * cap.region!.height);
    assert.equal(cap.upscale, Math.min(8, Math.max(1, 1440 / longestEdge)));
    assert.ok(longestEdge * cap.upscale! <= 1440);
    assert.ok(cap.upscale! > 1);
    assert.equal(cap.gridDivisions, 20);
    assert.equal(cap.gridLabels, true);
    assert.equal(result.state_anchor.grid_coordinate_space, 'full-screen normalized');
    assert.match(result.next_step, /latest image/);
    assert.match(result.next_step, /not visible/);
    assert.equal(cap.maxWidth, 1440);
    const fx = (args.x - bounds.x0) / (bounds.x1 - bounds.x0);
    const fy = (args.y - bounds.y0) / (bounds.y1 - bounds.y0);
    assert.ok(fx >= 0 && fx <= 1 && fy >= 0 && fy <= 1);
  }
  assert.equal(probes.length, 1, 'auto_descend=false does not request salience');

  zones = [{ x: 0.2, y: 0.4, width: 0.6, height: 0.2, entropy: 4 }];
  const vertical = await runJson(tool, { x: 0.5, y: 0.5, half_size: 0.3 });
  assert.equal(vertical.status, 'SUCCESS');
  assert.equal(probes.length, 3);
  assert.equal(vertical.state_anchor.pyramid_descent.length, 2);
  assert.equal(captures.at(-1)!.region!.y, 0.4);
  assert.ok(Math.abs(captures.at(-1)!.region!.height - 0.2) < 1e-12);
  assert.match(vertical.state_anchor.mapping_formula, /full_x = x0/);
});

test('zoom_inspect with disabled grid does not describe nonexistent coordinate labels', async (t) => {
  let capture: backend.CaptureOptions | undefined;
  t.mock.method(system, 'getScreenSize', async () => ({ width: 2560, height: 1600 }));
  t.mock.method(system, 'captureScreenWithOverlay', async (opts: backend.CaptureOptions) => {
    capture = opts;
    return { buffer: Buffer.from('offline-zoom-fixture'), width: 1440, height: 900 };
  });
  t.mock.method(contextManager, 'addScreenshot', async () => ({ currentId: 1, message: '' }));
  const tool = createZoomInspectTool({ jpegQuality: 75, compressWidth: 1440, gridDivisions: 0 } as Config);
  const result = await runJson(tool, { x: 0.5, y: 0.5, auto_descend: false });
  assert.equal(result.status, 'SUCCESS');
  assert.equal(capture?.gridDivisions, 0);
  assert.equal(capture?.gridLabels, false);
  assert.equal(result.state_anchor.grid_coordinate_space, undefined);
  assert.doesNotMatch(result.next_step, /labels|interpolate/);
  assert.match(result.next_step, /mapping formula once/);
  assert.match(result.next_step, /not visible/);
});

test('captureProcessed sends coordinate labels only when requested', async (t) => {
  const requests: Array<{ overlay?: Record<string, unknown> }> = [];
  backend._setAdapterForTests({
    takeScreenshot: async (args: { overlay?: Record<string, unknown> }) => {
      requests.push(args);
      return { ok: true, value: { width: 1440, height: 900, transport: 'base64' } };
    },
  } as never);
  t.after(() => backend._setAdapterForTests(null));
  await backend.captureProcessed({ gridDivisions: 20, gridLabels: true, metaOnly: true });
  assert.deepEqual(requests[0].overlay, { grid_divisions: 20, grid_labels: true });
  await backend.captureProcessed({ gridDivisions: 10, metaOnly: true });
  assert.deepEqual(requests[1].overlay, { grid_divisions: 10 });
});

test('captureProcessed retains coordinate geometry only alongside returned image bytes', async (t) => {
  const coordinate_map = { x: 0.3, y: 0.8, width: 0.4, height: 0.2, screen_width: 1000, screen_height: 800 };
  let unchanged = false;
  backend._setAdapterForTests({
    takeScreenshot: async () => ({ ok: true, value: {
      width: 1440, height: 576, transport: 'base64', image_base64: 'AQID', coordinate_map, unchanged,
    } }),
  } as never);
  t.after(() => backend._setAdapterForTests(null));
  const image = await backend.captureProcessed();
  assert.deepEqual(image.buffer, Buffer.from([1, 2, 3]));
  assert.deepEqual(image.coordinateMap, coordinate_map);
  const metadata = await backend.captureProcessed({ metaOnly: true });
  assert.equal(metadata.coordinateMap, undefined);
  assert.equal(metadata.buffer, null);
  unchanged = true;
  const gated = await backend.captureProcessed();
  assert.equal(gated.coordinateMap, undefined);
  assert.equal(gated.buffer, null);
});

test('screenshot-local clicks map once before physical dispatch and preserve full-screen clicks', async (t) => {
  contextManager.reset();
  contextManager.configure(3, 600, false);
  t.after(() => contextManager.reset());
  const clicks: number[][] = [];
  t.mock.method(system, 'getScreenSize', async () => ({ width: 1000, height: 800 }));
  t.mock.method(system, 'clickMouse', async (x: number, y: number) => { clicks.push([x, y]); });
  const { currentId } = await contextManager.addScreenshot('data:image/png;base64,AA==', undefined, {
    coordinateMap: { x: 0.3, y: 0.8, width: 0.4, height: 0.2, screen_width: 1000, screen_height: 800 },
  });
  const tool = createClickMouseTool({} as Config);
  const result = await runJson(tool, {
    x: 0.25, y: 0.75, coordinate_space: 'screenshot', screenshot_id: currentId, target_description: 'test button',
  });
  assert.equal(result.status, 'SUCCESS');
  assert.deepEqual(clicks, [[400, 760]]);
  assert.equal(result.state_anchor.coordinate_mapping.screenshot_id, currentId);
  assert.deepEqual(result.state_anchor.coordinate_mapping.input, { x: 0.25, y: 0.75 });
  const direct = await runJson(tool, { x: 0.25, y: 0.75, target_description: 'test button' });
  assert.equal(direct.status, 'SUCCESS');
  assert.deepEqual(clicks[1], [250, 600]);
});

test('screenshot-local clicks reject missing, superseded, cross-session, and resized references', async (t) => {
  contextManager.reset();
  contextManager.configure(3, 600, false);
  t.after(() => contextManager.reset());
  const clicks: number[][] = [];
  let size = { width: 1000, height: 800 };
  t.mock.method(system, 'getScreenSize', async () => size);
  t.mock.method(system, 'clickMouse', async (x: number, y: number) => { clicks.push([x, y]); });
  const geometry = { coordinateMap: { x: 0.3, y: 0.8, width: 0.4, height: 0.2, screen_width: 1000, screen_height: 800 } };
  const first = await contextManager.addScreenshot('data:image/png;base64,AA==', undefined, geometry);
  const second = await contextManager.addScreenshot('data:image/png;base64,AQ==', undefined, geometry);
  const tool = createClickMouseTool({} as Config);
  const args = { x: 0.25, y: 0.75, coordinate_space: 'screenshot', target_description: 'test button' };
  for (const screenshot_id of [undefined, first.currentId, second.currentId + 100, 0.5]) {
    const result = await runJson(tool, { ...args, ...(screenshot_id !== undefined ? { screenshot_id } : {}) });
    assert.equal(result.status, 'FAILED');
    assert.match(result.next_step, /screenshot/);
  }
  size = { width: 2000, height: 1600 };
  assert.equal((await runJson(tool, { ...args, screenshot_id: second.currentId })).status, 'FAILED');
  size = { width: 1000, height: 800 };
  const other = await contextManager.addScreenshot('data:image/png;base64,Ag==', undefined, { ...geometry, sessionId: 'other-session' });
  assert.equal((await runJson(tool, { ...args, screenshot_id: other.currentId })).status, 'FAILED');
  assert.deepEqual(clicks, []);
});

test('screenshot-local mapping does not bypass the irreversible-action approval gate', async (t) => {
  contextManager.reset();
  contextManager.configure(3, 600, false);
  t.after(() => contextManager.reset());
  const click = t.mock.method(system, 'clickMouse', async () => { throw new Error('must not dispatch'); });
  const { currentId } = await contextManager.addScreenshot('data:image/png;base64,AA==', undefined, {
    coordinateMap: { x: 0.2, y: 0.4, width: 0.5, height: 0.4, screen_width: 1000, screen_height: 800 },
  });
  const out = await runJson(createClickMouseTool({ enableApprovalGate: true } as Config), {
    x: 0.5, y: 0.5, coordinate_space: 'screenshot', screenshot_id: currentId, target_description: 'delete permanently',
  });
  assert.equal(out.status, 'ACTION_REQUIRED');
  assert.equal(click.mock.callCount(), 0);
});

test('zoom-to-click carries native geometry and binds both tools to the host session', async (t) => {
  contextManager.reset();
  contextManager.configure(3, 600, false);
  t.after(() => contextManager.reset());
  const coordinateMap = { x: 0.3, y: 0.8, width: 0.4, height: 0.2, screen_width: 1000, screen_height: 800 };
  t.mock.method(system, 'getScreenSize', async () => ({ width: 1000, height: 800 }));
  t.mock.method(system, 'captureScreenWithOverlay', async () => ({
    buffer: Buffer.from('offline-zoom'), width: 1440, height: 576, coordinateMap,
  }));
  const clicks: number[][] = [];
  t.mock.method(system, 'clickMouse', async (x: number, y: number) => { clicks.push([x, y]); });
  const zoom = createZoomInspectTool({ jpegQuality: 75, compressWidth: 1440, gridDivisions: 10 } as Config);
  const click = createClickMouseTool({} as Config);
  for (const agent of [{ id: 'same-session' }, { session: { id: 'nested-session' } }]) {
    const image = JSON.parse(await exec(zoom)({ x: 0.5, y: 0.9, auto_descend: false }, { agent }));
    assert.match(image.state_anchor.click_coordinates, /coordinate_space="screenshot"/);
    const args = { x: 0.25, y: 0.75, coordinate_space: 'screenshot', screenshot_id: image.state_anchor.screenshot_id, target_description: 'test button' };
    assert.equal(JSON.parse(await exec(click)(args, { agent: { id: 'unrelated-session' } })).status, 'FAILED');
    assert.equal(JSON.parse(await exec(click)(args, { agent })).status, 'SUCCESS');
  }
  assert.deepEqual(clicks, [[400, 760], [400, 760]]);
});

test('screenshot references are rechecked after awaited validation before dispatch', async (t) => {
  contextManager.reset();
  contextManager.configure(3, 600, false);
  t.after(() => contextManager.reset());
  const geometry = { coordinateMap: { x: 0, y: 0, width: 1, height: 1, screen_width: 1000, screen_height: 800 } };
  const first = await contextManager.addScreenshot('data:image/png;base64,AA==', undefined, geometry);
  t.mock.method(system, 'getScreenSize', async () => {
    await contextManager.addScreenshot('data:image/png;base64,AQ==', undefined, geometry);
    return { width: 1000, height: 800 };
  });
  const click = t.mock.method(system, 'clickMouse', async () => {});
  const out = await runJson(createClickMouseTool({} as Config), {
    x: 0.5, y: 0.5, coordinate_space: 'screenshot', screenshot_id: first.currentId, target_description: 'test button',
  });
  assert.equal(out.status, 'FAILED');
  assert.match(out.state_anchor.error, /superseded/);
  assert.equal(click.mock.callCount(), 0);
});

test('screenshot coordinates reject absent image or geometry and isolate stored geometry', async (t) => {
  contextManager.reset();
  contextManager.configure(3, 600, false);
  t.after(() => contextManager.reset());
  const map = { x: 0.1, y: 0.2, width: 0.3, height: 0.4, screen_width: 1000, screen_height: 800 };
  for (const [image, coordinateMap] of [
    ['', map], ['data:image/png;base64,AA==', undefined],
    ['data:image/png;base64,AA==', { ...map, width: 0 }],
    ['data:image/png;base64,AA==', { ...map, x: -0.1 }],
    ['data:image/png;base64,AA==', { ...map, width: 1 }],
    ['data:image/png;base64,AA==', { ...map, height: NaN }],
    ['data:image/png;base64,AA==', { ...map, screen_width: 0 }],
  ] as const) {
    const { currentId } = await contextManager.addScreenshot(image, undefined, { coordinateMap });
    assert.equal(contextManager.screenshotCoordinates(currentId), undefined);
  }
  const { currentId } = await contextManager.addScreenshot('data:image/png;base64,AA==', undefined, { coordinateMap: map });
  const snapshot = { ...map };
  map.x = 0.9;
  assert.deepEqual(contextManager.screenshotCoordinates(currentId), snapshot);
  contextManager.screenshotCoordinates(currentId)!.x = 0.9;
  assert.deepEqual(contextManager.screenshotCoordinates(currentId), snapshot);
  contextManager.reset();
  assert.equal(contextManager.screenshotCoordinates(currentId), undefined);
});

test('concurrent screenshot registration issues unique identities and accepts only the latest', async (t) => {
  contextManager.reset();
  contextManager.configure(3, 600, false);
  t.after(() => contextManager.reset());
  t.mock.method(Date, 'now', () => 1234);
  const geometry = { coordinateMap: { x: 0, y: 0, width: 1, height: 1, screen_width: 1000, screen_height: 800 } };
  const results = await Promise.all(Array.from({ length: 5 }, () =>
    contextManager.addScreenshot('data:image/png;base64,AA==', undefined, geometry)));
  assert.equal(new Set(results.map(r => r.currentId)).size, 5);
  for (const result of results.slice(0, -1)) assert.equal(contextManager.screenshotCoordinates(result.currentId), undefined);
  assert.deepEqual(contextManager.screenshotCoordinates(results.at(-1)!.currentId), geometry.coordinateMap);
});

// ═══ ② press_hotkey schema 键枚举 ═══

test('ΝΩ-31②: press_hotkey keys 枚举进 schema —— 白名单键集对模型可见（协议层即拒）', async () => {
  const tool = createPressHotkeyTool();
  const params = (tool as unknown as { parameters: Record<string, any> }).parameters;
  // dsh-tools 编译为 JSON Schema：{type:'object', properties:{keys:{items:{enum}}}}
  const keys = params?.properties?.keys ?? params?.keys;
  assert.ok(keys, 'parameters.properties.keys 在场');
  // dsh-tools 编译为 JSON Schema：items.enum（作者面为 items: { type, enum }）
  const en: unknown[] = keys?.items?.enum ?? keys?.enum;
  assert.ok(Array.isArray(en) && en.length >= 20, `枚举必须呈现（实测 ${JSON.stringify(en).slice(0, 60)}...）`);
  for (const k of ['ctrl', 'cmd', 'alt', 'shift', 'enter', 'tab', 'space', 'backspace', 'delete', 'esc', 'f1', 'f12', 'a', 'c', 'v', 'z',
    // R2-2: 全字母表 + 导航键入枚举（ctrl+s 保存 / ctrl+home·ctrl+end 行级导航 /
    // shift+end 选整行 —— suite-full 编辑任务主路径）
    's', 'l', 't', 'home', 'end', 'up', 'down', 'left', 'right']) {
    assert.ok(en.includes(k), `合法键 ${k} 必须在枚举里`);
  }
  // R2-2: 立法变更——字母键属应用内安全面（OS 壳层逃逸和弦仍由黑名单独立执法），
  // x/q 不再是"白名单外"样本；not-in-enum 样本改为仍刻意排除的 OS 壳层别名与
  // 无需求面的键（win/meta/printscreen/insert/capslock）。
  // D-G57: 数字键 0-9 已入白名单（与字母同律），'7' 不再是排除样本（移除）。
  for (const k of ['meta', 'win', 'printscreen', 'insert', 'capslock']) {
    assert.ok(!en.includes(k), `白名单外键 ${k} 不得进枚举`);
  }
  assert.deepEqual([...en].sort(), [...HOTKEY_WHITELIST_KEYS].sort(), '枚举 = 导出白名单键集');
  // 协议层即拒：白名单外键名 ToolArgsError（不再先派发再由 system 层拒绝）
  // R2-2: 样本键从 x（现已合法）换成仍被排除的 win
  await assert.rejects(
    exec(tool)({ keys: ['ctrl', 'win'] }),
    (e: Error) => e.constructor.name.includes('ToolArgsError'),
    'schema 枚举在协议层执法',
  );
});

test('ΝΩ-31②: 白名单键集与 system.ts fallbackMap 同源（漂移防线 —— system 改键集此处红）', () => {
  const src = readFileSync(new URL('../src/system.ts', import.meta.url), 'utf8');
  const m = src.match(/const fallbackMap[^{]*\{([\s\S]*?)\}/);
  assert.ok(m, 'system.ts 的 _getKey fallbackMap 块必须可定位');
  // 键后随引号值（fallbackMap 的值全部是字符串字面）—— 多键同行亦可全提
  const systemKeys = [...m[1].matchAll(/([a-z0-9]+)(?=\s*:\s*')/g)].map(x => x[1]);
  assert.ok(systemKeys.length >= 20, 'fallbackMap 键提取成立（防正则空匹配假绿）');
  assert.deepEqual(
    [...systemKeys].sort(),
    [...HOTKEY_WHITELIST_KEYS].sort(),
    'schema 枚举必须逐键镜像 system 层白名单（单一执法事实源的呈现面）',
  );
});

// ═══ ③ scroll_page amount 校验 ═══

/** system.scroll monkey-patch（w7wire patchScroll 同法 —— 可变对象字面量） */
function patchScroll(): () => void {
  const host = system as unknown as { scroll: unknown };
  const saved = host.scroll;
  host.scroll = async () => { /* 假世界：滚动即生效 */ };
  return () => { host.scroll = saved; };
}

test('ΝΩ-31③: scroll_page 负数/超上限被拒 —— 结构化 FAILED + 正数指引（非有限数协议层即拒）', async () => {
  const restore = patchScroll();
  try {
    const tool = createScrollPageTool({} as Config);
    // 非有限数：协议层 finite-number 闸（ToolArgsError）
    for (const amount of [NaN, Infinity, -Infinity]) {
      await assert.rejects(
        exec(tool)({ direction: 'down', amount }),
        (e: Error) => e.constructor.name.includes('ToolArgsError') || /finite JSON number/.test(e.message),
        `amount=${amount} 非有限必须在任何滚动派发前被拒`,
      );
    }
    // 有限非法值：工具层校验执法（负数反向滚的旧漏洞在此闭合）
    for (const amount of [-3, -0.1]) {
      const out = await runJson(tool, { direction: 'down', amount });
      assert.equal(out.status, 'FAILED', `amount=${amount} 必须被拒`);
      assert.equal(out.action, 'Scroll validation failed.');
      assert.match(out.state_anchor.error, /finite positive number/, `错误事实（amount=${amount}）`);
      assert.match(out.next_step, /positive amount/, '恢复指引：正数 + 方向由 direction 决定');
      assert.match(out.next_step, /direction/, '指明负号不反向滚');
    }
    const over = await runJson(tool, { direction: 'down', amount: MAX_SCROLL_AMOUNT + 1 });
    assert.equal(over.status, 'FAILED');
    assert.match(over.state_anchor.error, new RegExp(`exceeds the limit ${MAX_SCROLL_AMOUNT}`));
    // 合法正数照常放行（回归）
    const okOut = await runJson(tool, { direction: 'down', amount: 5 });
    assert.equal(okOut.status, 'SUCCESS');
    // 缺省 amount=5 合法（回归）
    const defOut = await runJson(tool, { direction: 'up' });
    assert.equal(defOut.status, 'SUCCESS');
  } finally {
    restore();
  }
});

// ═══ ④ remember_ui 坐标校验 ═══

test('ΝΩ-31④: remember_ui 越界/非有限坐标被拒 —— 拒绝铸入长期记忆', async () => {
  const tool = createRememberUiTool();
  // 非有限数：协议层 finite-number 闸（ToolArgsError）
  for (const bad of [
    { x: NaN, y: 0.5 },
    { x: 0.5, y: Infinity },
  ]) {
    await assert.rejects(
      exec(tool)({ description: '毒先验', screenshot_id: 999, ...bad }),
      (e: Error) => e.constructor.name.includes('ToolArgsError') || /finite JSON number/.test(e.message),
      `坐标 ${JSON.stringify(bad)} 非有限必须被拒`,
    );
  }
  // 有限越界值：工具层校验执法
  for (const bad of [
    { x: 1.5, y: 0.5 },
    { x: -0.1, y: 0.5 },
    { x: 0.5, y: 2 },
  ]) {
    const out = await runJson(tool, { description: '毒先验', screenshot_id: 999, ...bad });
    assert.equal(out.status, 'FAILED', `坐标 ${JSON.stringify(bad)} 必须被拒`);
    assert.equal(out.action, 'Landmark validation failed.');
    assert.match(out.state_anchor.error, /finite numbers within 0.0-1.0/);
    assert.match(out.next_step, /VERIFIED positions/, '指引：坐标取自验证锚点而非估算');
  }
  assert.equal(uiMemory.size, 0, '非法坐标零入账（长期记忆不吃毒）');
  // 合法坐标须绑定最近截图证据后入账（无证据不得伪造可预验记忆）
  const { default: sharp } = await import('sharp');
  const png = await sharp({
    create: { width: 32, height: 32, channels: 3, background: { r: 128, g: 128, b: 128 } },
  }).png().toBuffer();
  contextManager.reset();
  try {
    const added = await contextManager.addScreenshot(`data:image/png;base64,${png.toString('base64')}`, '0'.repeat(16));
    const ok = await runJson(tool, { description: '合法按钮', x: 0.5, y: 0.5, screenshot_id: added.currentId });
    assert.equal(ok.status, 'SUCCESS');
    assert.equal(ok.state_anchor.pre_verifiable, true);
    assert.equal(uiMemory.size, 1);
  } finally {
    contextManager.reset();
  }
});

// ═══ ⑤ replay_actions 假 affordance 修 + 索引语义 ═══

const replayCfg = { enableJournal: true, replayMaxSteps: 100 } as unknown as Config;

test('ΝΩ-31⑤: replay_actions ACTION_REQUIRED —— next_step 无幽灵 dry-run，改指 save_skill→run_skill 沙箱排练', async () => {
  await journal.append({ ts: 1, tool: 'click_mouse', args: { x: 0.5, y: 0.5 }, status: 'SUCCESS' });
  const out = await runJson(createReplayActionsTool(replayCfg), { confirm: false });
  assert.equal(out.status, 'ACTION_REQUIRED');
  assert.ok(!/dry-run report/.test(out.next_step), '幽灵出口（不存在的 dry-run report）必须消失');
  assert.match(out.next_step, /save_skill/, '真实排练路径：先固化成技能');
  assert.match(out.next_step, /run_skill/, '再技能执行（沙箱排练闸在其上）');
  assert.match(out.next_step, /confirm=true/, '直接执行通道仍在场');
});

test('ΝΩ-31⑤: 索引语义立法 —— ACTION_REQUIRED 锚点给全局索引域 + 任务起点换算物料', async () => {
  // 两段任务：[0,1] 属前一任务；markTaskStart 后 [2,3] 属当前任务
  await journal.append({ ts: 1, tool: 'click_mouse', args: { x: 0.1, y: 0.1 }, status: 'SUCCESS' });
  await journal.append({ ts: 2, tool: 'type_text', args: { text: 'a' }, status: 'SUCCESS' });
  journal.markTaskStart('当前任务');
  await journal.append({ ts: 3, tool: 'scroll_page', args: { direction: 'down' }, status: 'SUCCESS' });
  await journal.append({ ts: 4, tool: 'click_mouse', args: { x: 0.2, y: 0.2 }, status: 'SUCCESS' });

  const out = await runJson(createReplayActionsTool(replayCfg), { confirm: false });
  assert.equal(out.status, 'ACTION_REQUIRED');
  assert.equal(out.state_anchor.journal_actions, 4, '全局行动流长度（marker/观察不计）');
  assert.equal(out.state_anchor.current_task_start_index, 2, '任务起点 = markTaskStart 边界的全局索引');
  assert.match(out.state_anchor.index_space, /global action journal/, '索引域声明：全局而非任务内');
  // 换算语义自证：任务内偏移 0/1 ⇔ 全局 2/3
  assert.equal(out.state_anchor.current_task_start_index + 0, 2);
  assert.equal(out.state_anchor.current_task_start_index + 1, 3);
});

// captureProcessed 句柄生命周期：真实临时文件 + 容量 8 的假注册表，无服务/桌面/TTL。
function lifecycleMeta(overrides: Partial<ScreenshotResult> = {}): ScreenshotResult {
  return {
    transport: 'none', name: '', size: 0, shape: [1, 1, 3], dtype: 'uint8',
    stride: 3, format: 'PNG', width: 1, height: 1, captured_at: 1, image_base64: '',
    ...overrides,
  };
}

async function mmapCaptureFixture(t: TestContext, readFailure?: Error, payload = Buffer.from('offline-shot')) {
  backend._reset_forTests();
  const root = await fsPromises.mkdtemp(join(tmpdir(), 'dsh-capture-lifecycle-'));
  allowMmapRoot(root);
  const handles: FileHandle[] = [];
  const closed: FileHandle[] = [];
  // 当前 shmReader 无 FD stats 出口；观察真实 open/close，计数只在 close 完成后增加。
  const realOpen = fsPromises.open;
  const openMock = t.mock.method(fsPromises, 'open', async (...args: Parameters<typeof realOpen>) => {
    const fh = await realOpen(...args);
    handles.push(fh);
    const close = fh.close.bind(fh);
    t.mock.method(fh, 'close', async () => { await close(); closed.push(fh); });
    if (readFailure) t.mock.method(fh, 'read', async () => { throw readFailure; });
    return fh;
  });
  syncBuiltinESMExports();
  t.after(async () => {
    backend._reset_forTests();
    try {
      await closeAllFds();
      await fsPromises.rm(root, { recursive: true, force: true });
    } finally {
      clearMmapRoots();
      openMock.mock.restore();
      syncBuiltinESMExports();
    }
  });

  const active = new Set<string>();
  const names: string[] = [];
  const deletes: string[] = [];
  const requests: unknown[] = [];
  const coordinate_map = { x: 0.3, y: 0.8, width: 0.4, height: 0.2, screen_width: 1000, screen_height: 800 };
  const assertClosed = () => {
    assert.equal(closed.length, handles.length, 'DELETE must await completion of every Node FD close');
    assert.ok(handles.every(fh => fh.fd === -1), 'no cached FD may remain open at DELETE');
  };
  const owner: Pick<PhysicalExecutionAdapter, 'takeScreenshot' | 'releaseShm'> = {
    async takeScreenshot(args) {
      requests.push(args);
      if (active.size >= 8) return { ok: false, error: { kind: 'screen_capture_failed', detail: 'shm registry full (8/8)' } };
      const name = join(root, `shot-${names.length}.bin`);
      await fsPromises.writeFile(name, payload);
      names.push(name);
      active.add(name);
      return { ok: true, value: {
        ...lifecycleMeta({ transport: 'mmap-file', name, size: payload.length, coordinate_map }),
        display: 2, surface: 'host:2',
      } };
    },
    async releaseShm(name) {
      assertClosed();
      assert.ok(active.has(name), 'DELETE must target a handle allocated by this adapter');
      deletes.push(name);
      await fsPromises.rm(name, { force: true });
      active.delete(name);
      return { ok: true, value: { released: true } };
    },
  };
  backend._installBodyForTests(owner as PhysicalExecutionAdapter, 'http://offline.invalid/v1', {
    probe: async () => { assert.fail('cleanup must not enter pacemaker probe'); },
    revive: async () => { assert.fail('cleanup must not revive or replay'); },
  });
  return { root, owner, active, names, deletes, requests, payload, coordinate_map, handles, closed, assertClosed };
}

test('a cancelled screenshot stops only its fetch and never serializes the task signal', async t => {
  backend._reset_forTests();
  t.after(() => backend._reset_forTests());
  const baseUrl = 'http://offline.invalid/v1';
  const adapter = createPhysicalExecution({ baseUrl, keyPath: '', enableAuth: false, timeoutMs: 30_000 });
  backend._setAdapterForTests(adapter);
  const calls: Array<{ signal: AbortSignal; body: string }> = [];
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(String(url), baseUrl + '/take_screenshot');
    const signal = init.signal!;
    calls.push({ signal, body: String(init.body) });
    if (calls.length === 1) return new Promise<Response>((_, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    });
    return new Response(JSON.stringify({ status: 'success', data: lifecycleMeta(), latency_ms: 1 }), {
      headers: { 'content-type': 'application/json' },
    });
  });
  const capture = () => backend.captureProcessed({ metaOnly: true });
  let inFlight!: ReturnType<typeof capture>;
  const first = new TaskDeadline(60).observe('screenshot', () => (inFlight = capture()));
  assert.equal((await capture()).buffer, null);
  await assert.rejects(first, /deadline reached during screenshot/);
  assert.equal(calls.length, 2);
  assert.ok(calls[0].signal.aborted);
  await assert.rejects(inFlight, /deadline reached during screenshot/);
  assert.ok(!calls[1].signal.aborted);
  assert.equal(calls[0].body, calls[1].body);
  assert.equal('signal' in JSON.parse(calls[0].body), false);
  assert.equal(backend.pacemakerStats().revives, 0);
});

test('an expired observation cannot start a screenshot or repeat it after backend revival', async t => {
  backend._reset_forTests();
  t.after(() => backend._reset_forTests());
  let resume!: () => void;
  const revival = new Promise<void>(resolve => { resume = resolve; });
  const dead = t.mock.fn(async () => ({
    ok: false, error: { kind: 'transport_error', detail: 'offline refused', delivery: 'not_sent' },
  }));
  const fresh = t.mock.fn(async () => ({ ok: true, value: lifecycleMeta() }));
  backend._installBodyForTests({ takeScreenshot: dead } as never, 'http://offline.invalid/v1', {
    probe: async () => false,
    revive: async () => {
      await revival;
      backend._setAdapterForTests({ takeScreenshot: fresh } as never);
      return true;
    },
  });
  let observed!: Promise<backend.ProcessedCapture>, queued!: Promise<backend.ProcessedCapture>;
  let touched = false;
  await assert.rejects(new TaskDeadline(50).observe('queued', () => {
    queued = revival.then(() => backend.captureProcessed({
      get gridDivisions() { touched = true; return 10; },
    }));
    return observed = backend.captureProcessed({ metaOnly: true });
  }), /deadline reached during queued/);
  resume();
  await Promise.all([observed, queued].map(p => assert.rejects(p, /deadline reached during queued/)));
  assert.equal(touched, false);
  assert.equal(dead.mock.callCount(), 1);
  assert.equal(fresh.mock.callCount(), 0);
  assert.equal(backend.pacemakerStats().revives, 1);
  assert.equal((await backend.captureProcessed({ metaOnly: true })).buffer, null);
  assert.equal(fresh.mock.callCount(), 1);
});

test('a late mmap reply is released once without reading its abandoned bytes', async t => {
  const f = await mmapCaptureFixture(t);
  const take = f.owner.takeScreenshot.bind(f.owner);
  t.mock.method(f.owner, 'takeScreenshot', async (args: { signal?: AbortSignal }) => {
    const signal = observationSignal()!;
    assert.equal(args.signal, signal);
    if (!signal.aborted) await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
    return take();
  });
  let late!: Promise<backend.ProcessedCapture>;
  await assert.rejects(new TaskDeadline(40).observe('mmap', () => (late = backend.captureProcessed())),
    /deadline reached during mmap/);
  await assert.rejects(late, /deadline reached during mmap/);
  assert.equal(f.handles.length, 0);
  assert.equal(f.deletes.length, 1);
  assert.deepEqual(f.deletes, f.names);
  assert.equal(f.active.size, 0);
});

test('observation cancellation stays out of writes and ordinary dispatch captures', async t => {
  backend._reset_forTests();
  t.after(() => backend._reset_forTests());
  const calls: Array<{ method: string; signal?: AbortSignal }> = [];
  backend._setAdapterForTests({
    async takeScreenshot({ signal }: { signal?: AbortSignal }) {
      calls.push({ method: 'capture', signal });
      return { ok: true, value: lifecycleMeta() };
    },
    async moveMouse({ signal }: { signal?: AbortSignal }) {
      calls.push({ method: 'move', signal });
      return { ok: true, value: {} };
    },
  } as never);
  const task = new TaskDeadline(5000);
  const explicit = new AbortController().signal;
  await task.observe('check', async () => {
    assert.ok(observationSignal());
    await backend.moveMouse(0, 0, 0, true);
    await backend.moveMouse(0, 0, 0, true, explicit);
  });
  await task.dispatch(() => backend.captureProcessed({ metaOnly: true }));
  assert.deepEqual(calls.map(c => c.method), ['move', 'move', 'capture']);
  assert.equal(calls[0].signal, undefined);
  assert.equal(calls[1].signal, explicit);
  assert.equal(calls[2].signal, undefined);
});

// Record entry into the adapter itself. A caller-side timeout alone must not
// count as a successful cancellation of a queued physical action.
async function deadlineInputFixture(t: TestContext) {
  const previous = process.env.DSH_FORCE_LEGACY_SYSTEM;
  const timeout = getIoTimeoutDefault();
  const calls: string[] = [];
  const record = (name: string) => async () => {
    calls.push(name);
    return { ok: true, value: { method: 'fixture', matched: null, window_id: 'fixture', typed_chars: 1 } };
  };
  const adapter = {
    clickMouse: record('click'), dragMouse: record('drag'), scrollPage: record('scroll'),
    typeText: record('type'), pressHotkey: record('hotkey'),
    holdKey: record('hold-key'), holdMouse: record('hold-mouse'),
    switchWindow: record('title'), switchWindowById: record('id'),
    releaseHold: record('release'), releaseAllHolds: record('release-all'),
  };
  process.env.DSH_FORCE_LEGACY_SYSTEM = '0';
  backend._reset_forTests();
  backend._setAdapterForTests(adapter as never);
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('offline input fixture'); });
  t.after(async () => {
    configureIoTimeout(timeout);
    await system.configure({ dryRun: false } as Config);
    backend._reset_forTests();
    if (previous === undefined) delete process.env.DSH_FORCE_LEGACY_SYSTEM;
    else process.env.DSH_FORCE_LEGACY_SYSTEM = previous;
  });
  await system.configure({ dryRun: false } as Config);
  const inputs = () => [
    system.clickMouseSurface(0.1, 0.2, 'left', 'host:0'),
    system.dragMouseSurface({ x: 0.1, y: 0.2 }, { x: 0.4, y: 0.5 }, 'host:0'),
    system.scroll('down', 1), system.typeText('x'), system.pressHotkey(['F7']),
    system.holdKey('F7'), system.holdMouse('left'),
    system.switchWindowByTitle('fixture'), system.switchWindowById('fixture'),
  ];
  return { calls, adapter, inputs };
}

test('on-time physical inputs reach the offline adapter in queue order', async t => {
  const { calls, inputs } = await deadlineInputFixture(t);
  await new TaskDeadline(5000).dispatch(() => Promise.all(inputs()));
  assert.deepEqual(calls, ['click', 'drag', 'scroll', 'type', 'hotkey', 'hold-key', 'hold-mouse', 'title', 'id']);
});

for (const expiry of ['io', 'starved-timer', 'task'] as const) {
  test('expired queued inputs never reach the adapter, but releases still drain in order (' + expiry + ')', async t => {
    const { calls, inputs } = await deadlineInputFixture(t);
    const io = expiry !== 'task';
    configureIoTimeout(io ? 25 : 0);
    let release!: () => void;
    const blocked = new Promise<void>(resolve => { release = resolve; });
    const head = serialize(async () => {
      if (expiry === 'starved-timer') {
        // Timer callbacks cannot run before this job and its microtasks drain.
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60);
      } else await blocked;
      calls.push('head');
    }, 0);
    let elapsed = 0;
    const batch = new TaskDeadline(5000, () => elapsed).dispatch(() => ({
      ordinary: Promise.allSettled(inputs()),
      cleanup: Promise.allSettled([system.releaseHold('fixture'), system.releaseAllHolds('fixture')]),
    }));
    if (!io) elapsed = 5001;
    if (expiry === 'io') await new Promise<void>(resolve => setTimeout(resolve, 60));
    release();
    await head;
    const results = await batch.ordinary;
    await batch.cleanup;
    await serialize(async () => { calls.push('drained'); }, 0);
    assert.deepEqual(calls, ['head', 'release', 'release-all', 'drained']);
    assert.ok(results.every(r => r.status === 'rejected' && (!io || isIoTimeoutError(r.reason))));
    await system.scroll('down', 1);
    assert.equal(calls.at(-1), 'scroll');
  });
}

test('an asynchronous foreground check can consume the last task budget before typing', async t => {
  const { calls } = await deadlineInputFixture(t);
  await system.configure({ dryRun: false, typeFocusGuard: true } as Config);
  let elapsed = 0;
  t.mock.method(system, 'getForegroundWindowIdentity', async () => {
    calls.push('focus');
    await Promise.resolve();
    elapsed = 5001;
    return { title: 'Fixture', windowId: 'fixture' };
  });
  const result = await Promise.allSettled([new TaskDeadline(5000, () => elapsed)
    .dispatch(() => system.typeText('x', false, undefined, () => { calls.push('guard'); }))]);
  assert.deepEqual(calls, ['guard', 'focus']);
  assert.equal(result[0].status, 'rejected');
});

for (const expires of [false, true]) {
  test('physical adapter checks remaining task time after feature discovery, expired=' + expires, async t => {
    const { calls } = await deadlineInputFixture(t);
    const baseUrl = 'http://offline.invalid/v1';
    const adapter = createPhysicalExecution({ baseUrl, keyPath: '', enableAuth: false, timeoutMs: 5000 });
    backend._setAdapterForTests(adapter);
    let elapsed = 0;
    t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
      const path = String(url).slice(baseUrl.length);
      calls.push(init.method + ' ' + path);
      if (path === '/health' && expires) elapsed = 5001;
      const data = path === '/health'
        ? { execution_features: { input_holds: true } }
        : { hold_id: 'fixture', kind: 'key', target: 'F7', ttl_ms: 30000, held: true, dry_run: false };
      return new Response(JSON.stringify({ status: 'success', data, latency_ms: 1 }), {
        headers: { 'content-type': 'application/json' },
      });
    });
    const result = await Promise.allSettled([new TaskDeadline(5000, () => elapsed)
      .dispatch(() => system.holdKey('F7'))]);
    assert.deepEqual(calls, expires ? ['GET /health'] : ['GET /health', 'POST /hold_key']);
    assert.equal(result[0].status, expires ? 'rejected' : 'fulfilled');
    assert.equal(backend.pacemakerStats().probes, 0);
  });
}

test('a timed-out preflight must not dispatch after it finishes or release the lane early', async t => {
  const { calls } = await deadlineInputFixture(t);
  let resume!: () => void;
  const ready = new Promise<void>(resolve => { resume = resolve; });
  configureIoTimeout(25);
  const scroll = system.scroll('down', 1, undefined, async () => {
    calls.push('guard');
    await ready;
    calls.push('guard-complete');
  });
  const follower = serialize(async () => { calls.push('follower'); }, 0);
  try {
    await assert.rejects(scroll, isIoTimeoutError);
    assert.deepEqual(calls, ['guard']);
  } finally {
    resume();
    await follower;
  }
  assert.deepEqual(calls, ['guard', 'guard-complete', 'follower']);
});

test('a definitely unsent input cannot be retried after the task expires during backend revival', async t => {
  const { calls, adapter } = await deadlineInputFixture(t);
  let elapsed = 0;
  backend._installBodyForTests({
    async switchWindowById() {
      calls.push('not-sent');
      return { ok: false, error: { kind: 'transport_error', delivery: 'not_sent', detail: 'fixture' } };
    },
  } as never, 'http://offline.invalid/v1', {
    probe: async () => false,
    revive: async () => {
      calls.push('revive');
      backend._setAdapterForTests(adapter as never);
      elapsed = 5001;
      return true;
    },
  });
  const result = await Promise.allSettled([new TaskDeadline(5000, () => elapsed)
    .dispatch(() => system.switchWindowById('fixture'))]);
  assert.deepEqual(calls, ['not-sent', 'revive']);
  assert.equal(result[0].status, 'rejected');
});

test('the atomic path queues before focus checks and rechecks before the dispatch boundary', async t => {
  const { calls, adapter } = await deadlineInputFixture(t);
  const { actWithEvidence } = await import('../src/actionVerifier.ts');
  backend._setAdapterForTests({
    ...adapter, async atomicAction() { calls.push('atomic'); throw new Error('unexpected atomic input'); },
  } as never, { version: '1.0.0' } as never);
  let elapsed = 0;
  const atomic = () => actWithEvidence('click_mouse', {}, null,
    { adaptive: false, settleMs: 100, threshold: 0.97, regionRadius: 0 },
    undefined, undefined, undefined, async () => { calls.push('guard'); elapsed = 5001; },
    () => calls.push('dispatch'));
  let resume!: () => void;
  const gate = new Promise<void>(resolve => { resume = resolve; });
  const head = serialize(() => gate, 0);
  configureIoTimeout(30);
  try {
    await assert.rejects(atomic(), isIoTimeoutError);
    assert.deepEqual(calls, []);
  } finally {
    resume();
    await head;
  }
  configureIoTimeout(5000);
  await assert.rejects(new TaskDeadline(5000, () => elapsed).dispatch(atomic), isIoTimeoutError);
  assert.deepEqual(calls, ['guard']);
});

test('a title fallback cannot start a new IO budget after a synchronous overrun', async t => {
  const { calls } = await deadlineInputFixture(t);
  backend._setAdapterForTests({
    async switchWindow() {
      calls.push('preflight');
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 70);
      return { ok: false, error: { kind: 'window_unavailable', delivery: 'not_sent', detail: 'offline' } };
    },
  } as never);
  system.setWindowDelegate(async () => { calls.push('delegate'); });
  t.after(() => system.setWindowDelegate(null));
  configureIoTimeout(30);
  await assert.rejects(system.switchWindowByTitle('fixture'), isIoTimeoutError);
  assert.deepEqual(calls, ['preflight']);
});

test('captureProcessed shm lifecycle: 32 mmap reads delete immediately, retain bytes and forward all options', async (t) => {
  t.mock.method(Date, 'now', () => 1_000_000); // TTL cannot rescue either registry or FD cache.
  const f = await mmapCaptureFixture(t, undefined, Buffer.alloc(1024 * 1024 + 17, 0xa5));
  const opts: backend.CaptureOptions = {
    format: 'png', quality: 81, region: { x: 0.3, y: 0.8, width: 0.4, height: 0.2 },
    gridDivisions: 20, gridLabels: true, autoFoveate: true, crosshair: { x: 0.5, y: 0.9 },
    boxes: [{ x: 0.3, y: 0.8, width: 0.1, height: 0.1, label: 'fixture' }],
    maxWidth: 1440, upscale: 3, wantHashes: true, wantRegionHash: { x: 0.5, y: 0.9, r: 0.1 },
    gate: { dhashRef: '0', distance: 2 }, keepFrame: true, metaOnly: false,
    wantSalience: true, display: 2, surface: 'host:2',
  };
  const buffers: Buffer[] = [];
  for (let i = 0; i < 32; i++) {
    const shot = await backend.captureProcessed(opts);
    assert.ok(shot.buffer);
    buffers.push(shot.buffer);
    assert.equal(f.active.size, 0, 'each capture must return its registry slot before resolving');
    assert.equal(f.deletes.length, i + 1);
    assert.equal(f.closed.length, i + 1);
    assert.equal(existsSync(f.names[i]), false);
    assert.deepEqual(shot.coordinateMap, f.coordinate_map);
    assert.equal(shot.display, 2);
    assert.equal(shot.surface, 'host:2');
  }
  for (const buffer of buffers) assert.deepEqual(buffer, f.payload, 'Buffer must outlive all backing files and FDs');
  assert.equal(f.handles.length, 32, 'exercise real opens, including the streaming readShm branch');
  const { gridDivisions, gridLabels, autoFoveate, crosshair, boxes, ...rest } = opts;
  assert.deepEqual(f.requests, Array.from({ length: 32 }, () => ({
    ...rest, overlay: { grid_divisions: gridDivisions, grid_labels: gridLabels, auto_foveate: autoFoveate, crosshair, boxes },
  })));
});

for (const readFails of [false, true]) {
  test(`captureProcessed shm lifecycle: adapter replacement during screenshot, readFails=${readFails}`, async (t) => {
    const f = await mmapCaptureFixture(t, readFails ? new Error('offline read failure') : undefined);
    const newRelease = t.mock.fn(async () => ({ ok: true, value: { released: true } }));
    const take = f.owner.takeScreenshot.bind(f.owner);
    t.mock.method(f.owner, 'takeScreenshot', async (args: Parameters<PhysicalExecutionAdapter['takeScreenshot']>[0]) => {
      const result = await take(args);
      backend._setAdapterForTests({ releaseShm: newRelease } as never);
      return result;
    });
    if (readFails) {
      await assert.rejects(backend.captureProcessed(), (err: any) => {
        assert.equal(err.kind, 'screen_capture_failed');
        assert.match(err.detail, /offline read failure/);
        assert.equal(err instanceof AggregateError, false, 'successful cleanup preserves the original read error');
        return true;
      });
    } else {
      assert.deepEqual((await backend.captureProcessed()).buffer, f.payload);
    }
    assert.deepEqual(f.deletes, f.names, 'only the allocating adapter receives DELETE');
    assert.equal(newRelease.mock.callCount(), 0);
    assert.equal(f.handles.length, 1);
    assert.equal(f.closed.length, 1);
    assert.equal(f.active.size, 0);
    assert.equal(existsSync(f.names[0]), false);
  });
}

test('captureProcessed shm lifecycle: readShm open failure still releases the named handle', async (t) => {
  const f = await mmapCaptureFixture(t);
  const take = f.owner.takeScreenshot.bind(f.owner);
  t.mock.method(f.owner, 'takeScreenshot', async (args: Parameters<PhysicalExecutionAdapter['takeScreenshot']>[0]) => {
    const result = await take(args);
    if (result.ok) await fsPromises.unlink(result.value.name);
    return result;
  });
  await assert.rejects(backend.captureProcessed(), (err: any) => err.kind === 'element_not_found');
  assert.deepEqual(f.deletes, f.names);
  assert.equal(f.active.size, 0);
  assert.equal(f.handles.length, 0);
});

test('captureProcessed shm lifecycle: pacemaker retry binds the successful allocator', async (t) => {
  const f = await mmapCaptureFixture(t);
  const deadRelease = t.mock.fn(async () => ({ ok: true, value: { released: true } }));
  const deadTake = t.mock.fn(async () => ({ ok: false, error: { kind: 'transport_error', detail: 'offline refused', delivery: 'not_sent' } }));
  backend._installBodyForTests({ takeScreenshot: deadTake, releaseShm: deadRelease } as never, 'http://offline.invalid/v1', {
    probe: async () => false,
    revive: async () => { backend._setAdapterForTests(f.owner as PhysicalExecutionAdapter); return true; },
  });
  assert.deepEqual((await backend.captureProcessed()).buffer, f.payload);
  assert.equal(deadTake.mock.callCount(), 1);
  assert.equal(deadRelease.mock.callCount(), 0);
  assert.deepEqual(f.deletes, f.names);
  assert.equal(backend.pacemakerStats().revives, 1);
});

test('captureProcessed shm lifecycle: base64, metaOnly, unchanged and none issue zero DELETEs', async (t) => {
  backend._reset_forTests();
  t.after(() => backend._reset_forTests());
  let meta = lifecycleMeta({ transport: 'base64', image_base64: 'AQID', size: 3 });
  const release = t.mock.fn(async () => ({ ok: true, value: { released: true } }));
  backend._setAdapterForTests({ takeScreenshot: async () => ({ ok: true, value: meta }), releaseShm: release } as never);
  assert.deepEqual((await backend.captureProcessed()).buffer, Buffer.from([1, 2, 3]));
  meta = lifecycleMeta();
  assert.equal((await backend.captureProcessed({ metaOnly: true })).buffer, null);
  meta = lifecycleMeta({ unchanged: true });
  assert.equal((await backend.captureProcessed()).buffer, null);
  meta = lifecycleMeta();
  await assert.rejects(backend.captureProcessed(), /screenshot returned no image \(transport=none\)/);
  assert.equal(release.mock.callCount(), 0);
});

test('captureProcessed shm lifecycle: named shm read failure also calls owner DELETE', async (t) => {
  backend._reset_forTests();
  t.after(() => backend._reset_forTests());
  // Linux: absent object; Windows: unsupported transport. Neither accesses a real desktop.
  const name = `dsh-offline-missing-${process.pid}-${Date.now()}`;
  const release = t.mock.fn(async (releasedName: string) => {
    assert.equal(releasedName, name);
    return { ok: true, value: { released: true } };
  });
  backend._setAdapterForTests({
    takeScreenshot: async () => ({ ok: true, value: lifecycleMeta({ transport: 'shm', name, size: 3 }) }),
    releaseShm: release,
  } as never);
  await assert.rejects(backend.captureProcessed(), (err: any) => {
    assert.equal(err.kind, process.platform === 'win32' ? 'invalid_args' : 'element_not_found');
    return true;
  });
  assert.equal(release.mock.callCount(), 1);
});

for (const readFails of [false, true]) {
  for (const releaseThrows of [false, true]) {
    test(`captureProcessed shm lifecycle: honest cleanup errors, readFails=${readFails}, releaseThrows=${releaseThrows}`, async (t) => {
      const f = await mmapCaptureFixture(t, readFails ? new Error('offline read failure') : undefined);
      const releaseError = new Error('offline release failure');
      const release = t.mock.method(f.owner, 'releaseShm', async (name: string) => {
        assert.equal(name, f.names[0]);
        f.assertClosed();
        if (releaseThrows) throw releaseError;
        return { ok: false, error: { kind: 'transport_error', detail: releaseError.message } };
      });
      await assert.rejects(backend.captureProcessed(), (err: any) => {
        let cleanupError = err;
        if (readFails) {
          assert.ok(err instanceof AggregateError);
          assert.equal(err.errors.length, 2);
          assert.equal(err.errors[0].kind, 'screen_capture_failed');
          assert.match(err.errors[0].detail, /offline read failure/);
          cleanupError = err.errors[1];
        }
        if (releaseThrows) assert.equal(cleanupError, releaseError);
        else {
          assert.ok(cleanupError instanceof backend.PhysicalBackendError);
          assert.equal(cleanupError.kind, 'transport_error');
          assert.match(cleanupError.message, /release_shm failed: transport_error: offline release failure/);
        }
        return true;
      });
      assert.equal(release.mock.callCount(), 1, 'no cleanup retry');
      assert.equal(backend.pacemakerStats().probes, 0, 'cleanup never enters live()');
      assert.equal(backend.pacemakerStats().revives, 0);
      assert.equal(f.handles.length, 1);
      assert.equal(f.closed.length, 1);
      assert.equal(f.active.size, 1, 'failed DELETE must not pretend registry release');
    });
  }
}
