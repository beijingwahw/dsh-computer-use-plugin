import { test } from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { createTakeScreenshotTool } from '../src/tools/takeScreenshot.ts';
import { contextManager } from '../src/contextManager.ts';
import { system } from '../src/system.ts';

// R27 真机实录：ctrl+n 后编辑区已空白且状态栏为 0 字符，但模型被拥挤的标签栏
// 迷惑，未继续输入直至超时。OS 前台标题是它无需猜测即可获得的权威身份事实。
const TINY_JPEG = await sharp({
  create: { width: 16, height: 16, channels: 3, background: { r: 128, g: 128, b: 128 } },
}).jpeg().toBuffer();
const DHASH = '0011223344556677';
const DISPLAY = { name: 'Primary', x: 0, y: 0, width: 1920, height: 1080 };
const CONFIG = {
  compressWidth: 1440, jpegQuality: 75, gridDivisions: 10,
  maxImageCount: 9, maxContextImageKb: 4096,
  enableElementIdMode: false, enableQuantumSense: false,
  enableOcr: false, popupKeywords: '', ocrLang: 'eng',
  stableScreenDistance: 3, clickFocusGuard: true,
} as any;

type Identity = { title: string | null; windowId?: string } | null;
type CaptureCall = { gate?: unknown };

function install(t: any, identity: () => Identity, calls: CaptureCall[] = []) {
  const order: string[] = [];
  t.mock.method(system, 'getActiveDisplay', async () => DISPLAY as never);
  t.mock.method(system, 'getMousePosition', async () => ({ x: 960, y: 540 }) as never);
  t.mock.method(system, 'getScreenSize', async () => ({ width: 1920, height: 1080 }) as never);
  t.mock.method(system, 'getForegroundWindowIdentity', async () => {
    order.push('probe');
    return identity();
  });
  t.mock.method(system, 'captureScreenWithOverlay', async (opts: any) => {
    order.push('capture');
    calls.push(opts);
    const unchanged = Boolean(opts.gate);
    return {
      buffer: unchanged ? null : TINY_JPEG,
      unchanged,
      dhash: DHASH,
      width: 1920, height: 1080, frameId: null,
      transport: 'base64', salience: null, display: null,
    } as never;
  });
  return order;
}

async function execute(tool: unknown, args: Record<string, unknown>, sessionId: string): Promise<any> {
  return JSON.parse(String(await (tool as { execute: (a: unknown, e?: unknown) => Promise<string> })
    .execute(args, { agent: { session: { id: sessionId } } })));
}

test('take_screenshot exposes OS foreground title and stable id before capture', async t => {
  contextManager.reset();
  const order = install(t, () => ({ title: 'Notepad|无标题 - Notepad', windowId: 'win32:100' }));
  const out = await execute(createTakeScreenshotTool(CONFIG), { force: true }, 'fg-fresh');
  assert.equal(out.status, 'SUCCESS');
  assert.deepEqual(order, ['probe', 'capture']);
  assert.equal(out.state_anchor.foreground_window.title, 'Notepad|无标题 - Notepad');
  assert.equal(out.state_anchor.foreground_window.window_id, 'win32:100');
  assert.match(out.state_anchor.foreground_window.note, /prefer this over guessing tab labels/i);
});

test('take_screenshot exposes stable id without inventing a title for titleless foreground windows', async t => {
  contextManager.reset();
  install(t, () => ({ title: null, windowId: 'win32:65794' }));
  const out = await execute(createTakeScreenshotTool(CONFIG), { force: true }, 'fg-titleless');
  assert.equal(out.status, 'SUCCESS');
  assert.equal(out.state_anchor.foreground_window.window_id, 'win32:65794');
  assert.equal('title' in out.state_anchor.foreground_window, false);
  assert.match(out.state_anchor.foreground_window.note, /no readable title/i);
  assert.match(out.state_anchor.foreground_window.note, /window_id is authoritative/i);
});

test('take_screenshot keeps unchanged only for the same foreground identity', async t => {
  contextManager.reset();
  const calls: CaptureCall[] = [];
  install(t, () => ({ title: 'Notepad|无标题 - Notepad', windowId: 'win32:100' }), calls);
  const tool = createTakeScreenshotTool(CONFIG);
  await execute(tool, { force: true }, 'fg-same');
  const out = await execute(tool, {}, 'fg-same');
  assert.equal(out.unchanged, true);
  assert.equal(out.state_anchor.foreground_window.window_id, 'win32:100');
  assert.ok(calls[1].gate, 'same identity retains pixel change gate');
});

test('take_screenshot rejects pixel-identical reuse when foreground title changes', async t => {
  contextManager.reset();
  let identity: Identity = { title: 'Editor|Old.txt', windowId: 'win32:100' };
  const calls: CaptureCall[] = [];
  install(t, () => identity, calls);
  const tool = createTakeScreenshotTool(CONFIG);
  await execute(tool, { force: true }, 'fg-title-change');
  identity = { title: 'Notepad|无标题 - Notepad', windowId: 'win32:100' };
  const out = await execute(tool, {}, 'fg-title-change');
  assert.notEqual(out.unchanged, true);
  assert.equal(calls[1].gate, undefined, 'identity change bypasses the pixel gate');
  assert.equal(out.state_anchor.foreground_window.title, 'Notepad|无标题 - Notepad');
});

test('take_screenshot rejects pixel-identical reuse for a same-title replacement window', async t => {
  contextManager.reset();
  let identity: Identity = { title: 'Notepad|无标题 - Notepad', windowId: 'win32:100' };
  const calls: CaptureCall[] = [];
  install(t, () => identity, calls);
  const tool = createTakeScreenshotTool(CONFIG);
  await execute(tool, { force: true }, 'fg-id-change');
  identity = { title: 'Notepad|无标题 - Notepad', windowId: 'win32:200' };
  const out = await execute(tool, {}, 'fg-id-change');
  assert.notEqual(out.unchanged, true);
  assert.equal(calls[1].gate, undefined, 'stable id change bypasses the pixel gate');
  assert.equal(out.state_anchor.foreground_window.window_id, 'win32:200');
});

test('take_screenshot omits foreground facts when the probe is unavailable or throws', async t => {
  contextManager.reset();
  install(t, () => null);
  const tool = createTakeScreenshotTool(CONFIG);
  const absent = await execute(tool, { force: true }, 'fg-absent');
  assert.equal(absent.status, 'SUCCESS');
  assert.equal('foreground_window' in absent.state_anchor, false);

  t.mock.method(system, 'getForegroundWindowIdentity', async () => { throw new Error('probe failed'); });
  const failed = await execute(tool, { force: true }, 'fg-throw');
  assert.equal(failed.status, 'SUCCESS');
  assert.equal('foreground_window' in failed.state_anchor, false);
});

test('take_screenshot does not probe or expose foreground facts when the guard is disabled', async t => {
  contextManager.reset();
  let probes = 0;
  install(t, () => { probes++; return { title: 'Notepad|无标题 - Notepad', windowId: 'win32:100' }; });
  const out = await execute(createTakeScreenshotTool({ ...CONFIG, clickFocusGuard: false } as never), { force: true }, 'fg-off');
  assert.equal(out.status, 'SUCCESS');
  assert.equal(probes, 0);
  assert.equal('foreground_window' in out.state_anchor, false);
});
