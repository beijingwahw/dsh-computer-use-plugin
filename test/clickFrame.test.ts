import test, { after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import type { Config } from '../src/config.ts';
import { contextManager } from '../src/contextManager.ts';
import * as backend from '../src/physicalBackend.ts';
import { createClickMouseTool } from '../src/tools/clickMouse.ts';
import { createFindTextTool } from '../src/tools/textTools.ts';
import { createZoomInspectTool } from '../src/tools/zoomInspect.ts';
import { createTakeScreenshotTool } from '../src/tools/takeScreenshot.ts';
import { system } from '../src/system.ts';
import { _resetWindowFocusGuardForTest } from '../src/windowFocusGuard.ts';
import { journal } from '../src/journal.ts';

const legacy = process.env.DSH_FORCE_LEGACY_SYSTEM;
delete process.env.DSH_FORCE_LEGACY_SYSTEM;
after(() => {
  if (legacy === undefined) delete process.env.DSH_FORCE_LEGACY_SYSTEM;
  else process.env.DSH_FORCE_LEGACY_SYSTEM = legacy;
});
const token = '1a'.repeat(16);
const size = { width: 1000, height: 800 };
const screen = { screen_width: 1000, screen_height: 800 };
const map = { x: .3, y: .4, width: .4, height: .2, ...screen };
const agent = { id: 'local-session' };
const run = async (tool: any, args: object, actor = agent) => JSON.parse(await tool.execute(args, { agent: actor }));
const settings = { jpegQuality: 75, compressWidth: 1440, gridDivisions: 10, regionVerifyRadius: 0,
  noopSimilarityThreshold: .97, actionSettleMs: 150, maxImageCount: 3, dryRun: false } as Config;
const point = (id: number) => ({ coordinate_space: 'screenshot', screenshot_id: id,
  x: .25, y: .75, target_description: 'Review label' });
const zoom = () => run(createZoomInspectTool(settings), { x: .5, y: .5, auto_descend: false });

function install(atomic = false, frame: string | null = token, deny: boolean | 'unknown' = false, frameText?: (q: unknown) => Promise<unknown>) {
  const calls: any[] = [];
  const health = { ok: true, screen: size, version: atomic ? '0.10.0' : '0.6.0' };
  const write = async (args: any) => {
    calls.push(args);
    if (deny) return { ok: false, error: { kind: 'invalid_state', ...(deny === 'unknown' ? {} : { delivery: 'not_sent' }),
      detail: 'screenshot target check failed (context)' } };
    return { ok: true, value: { verb: 'click_mouse', before: { dhash: '0000000000000000' },
      after: { dhash: 'ffffffffffffffff', stable: true, polls: 1, elapsed_ms: 1 }, receipt: {} } };
  };
  backend._setAdapterForTests({
    health: async () => ({ ok: true, value: health }),
    getDisplays: async () => ({ ok: true, value: { displays: [{ name: 'main', x: 0, y: 0, ...size, primary: true }] } }),
    takeScreenshot: async (opts: any) => ({ ok: true, value: { width: 1000, height: 800, frame_id: 74,
      transport: 'base64', image_base64: 'YWJj', region_dhash: null, dhash: null, unchanged: false,
      ...(opts.keepEvidence ? { coordinate_map: map, ...(frame === null ? {} : { click_frame: frame }) } : {}) } }),
    clickMouse: write, atomicAction: write, frameText,
  } as never, health as never);
  return calls;
}

afterEach(() => {
  backend._reset_forTests();
  contextManager.reset();
  _resetWindowFocusGuardForTest();
  journal.reset();
});

const bound = 'cf'.repeat(16);
const found = { frame_id: 74, view: [300, 320, 700, 480], status: 'located', point: [400,440], target_frame: bound };
const query = (id: number, opts: object = {}, who = agent) => run(createFindTextTool(settings),
  { screenshot_id: id, keyword: 'Open', row_label: 'HARBOR', ...opts }, who);
const nextImage = async () => (await zoom()).state_anchor.screenshot_id;

for (const atomic of [false, true]) for (const lifecycle of [false, true]) {
  test(`row text stays private, crop-relative and single-use, atomic=${atomic}, lifecycle=${lifecycle}`, async () => {
    const reads: unknown[] = [];
    const calls = install(atomic, token, false, async (q: unknown) => {
      reads.push(q);
      return { ok: true, value: found };
    });
    const tool = createClickMouseTool({ ...settings, verifyActions: atomic, actionSpineLifecycle: lifecycle });
    const id = await nextImage();
    assert.equal((await query(id, {}, { id: 'other' })).status, 'FAILED');
    const result = await query(id);
    assert.equal(result.status, 'SUCCESS', JSON.stringify(result));
    const a = result.state_anchor;
    assert.deepEqual(a.point, { coordinate_space: 'screenshot', screenshot_id: id, x: .25, y: .75 });
    assert.equal(a.row_matched, true);
    assert.equal(a.verified, false);
    assert.equal(a.interactivity, 'unprobed');
    assert.deepEqual(reads, [{ click_frame: token, keyword: 'Open', row_label: 'HARBOR' }]);
    for (const override of [{ x: .26 }, { button: 'right' }, { click_count: 2 }, { modifiers: ['shift'] }]) {
      assert.equal((await run(tool, { ...point(id), ...override })).status, 'FAILED');
    }
    assert.equal(calls.length, 0);
    const clicked = await run(tool, { ...a.point, target_description: 'Open local project' });
    assert.equal(clicked.status, 'SUCCESS', JSON.stringify(clicked));
    assert.equal(clicked.state_anchor.coordinate_mapping.text_target_check, 'requested');
    assert.equal(atomic ? calls[0].params.expected_click_frame : calls[0].expectedClickFrame, bound);
    assert.equal((await run(tool, point(id))).status, 'FAILED');
    assert.equal((await query(id)).status, 'FAILED');
    assert.equal(calls.length, 1);
    const shown = JSON.stringify([result, clicked, contextManager.lastImageRecord(), contextManager.getContextForModel()]);
    assert.ok(!shown.includes(token) && !shown.includes(bound));
  });
}

for (const atomic of [false, true]) {
  test(`screen text uses Windows control evidence without sending identities to the model, atomic=${atomic}`, async t => {
    const reads: unknown[] = [];
    const writes = install(atomic, token, false, async q => {
      reads.push(q);
      return { ok: true, value: { ...found, control_check: 'bound' } };
    });
    t.mock.method(system, 'getForegroundWindowIdentity', async () => ({ title: 'Test', windowId: 'win32:11' }));
    const cfg = { ...settings, clickFocusGuard: true, enableInteractivityProbe: true, verifyActions: atomic };
    const image = await run(createZoomInspectTool(cfg), { x: .5, y: .5, auto_descend: false });
    const id = image.state_anchor.screenshot_id;
    const match = await query(id, atomic ? { require_control: true } : {});
    assert.equal(match.status, 'SUCCESS');
    assert.equal(match.state_anchor.control_check, 'bound');
    assert.equal(match.state_anchor.interactivity, 'control');
    assert.equal(match.state_anchor.verified, false);
    assert.deepEqual(reads, [{ click_frame: token, keyword: 'Open', row_label: 'HARBOR',
      expected_window_id: 'win32:11', ...(atomic ? { require_control: true } : {}) }]);
    for (const privateValue of [bound, token, 'win32:11']) assert.ok(!JSON.stringify(match).includes(privateValue));
    const result = await run(createClickMouseTool(cfg), point(id));
    assert.equal(result.status, 'SUCCESS', JSON.stringify(result));
    assert.equal(result.state_anchor.coordinate_mapping.control_check, 'requested');
    assert.equal(writes.length, 1);
    assert.equal(atomic ? writes[0].params.expected_click_frame : writes[0].expectedClickFrame, bound);
    assert.equal(writes[0].expectedWindowId, 'win32:11');
  });
}

test('strict control request cannot reuse an unprobed frame or downgrade a missing attestation', async t => {
  let answer: unknown = found;
  const writes = install(false, token, false, async () => ({ ok: true, value: answer }));
  const id = await nextImage();
  assert.equal((await query(id)).state_anchor.matches, 1);
  assert.equal((await query(id, { require_control: true })).status, 'FAILED');
  assert.equal((await run(createClickMouseTool(settings), point(id))).status, 'FAILED');
  const find = createFindTextTool(settings);
  assert.equal((await run(find, { keyword: 'Open', require_control: true })).status, 'FAILED');
  t.mock.method(system, 'getForegroundWindowIdentity', async () => ({ title: 'Test', windowId: 'win32:11' }));
  const shot = await run(createZoomInspectTool({ ...settings, clickFocusGuard: true }), { x: .5, y: .5, auto_descend: false });
  const next = shot.state_anchor.screenshot_id;
  for (const extra of [{}, { control_check: true }, { control_check: 'present' }]) {
    answer = { ...found, ...extra };
    assert.equal((await query(next, { require_control: true })).status, 'FAILED');
    assert.equal((await run(createClickMouseTool(settings), point(next))).status, 'FAILED');
  }
  for (const status of ['control_unavailable', 'control_conflict']) {
    answer = { ...found, status };
    const result = await query(next, { require_control: true });
    assert.equal(result.state_anchor.matches, 0);
    assert.equal(result.state_anchor.reason, status);
    assert.equal(result.state_anchor.point, undefined);
    assert.equal((await run(createClickMouseTool(settings), point(next))).status, 'FAILED');
  }
  assert.equal(writes.length, 0);
});

test('card heading is explicit, mutually exclusive with row and bound to the same frame', async () => {
  const reads: unknown[] = [];
  const writes = install(false, token, false, async (q: unknown) => {
    reads.push(q);
    return { ok: true, value: found };
  });
  const id = await nextImage();
  const args = { screenshot_id: id, keyword: 'Open', card_label: 'Amber Project' };
  const find = createFindTextTool(settings);
  assert.equal((await run(find, { ...args, row_label: 'Amber' })).status, 'FAILED');
  assert.equal((await run(find, { ...args, card_label: '  ' })).status, 'FAILED');
  const match = (await run(find, args)).state_anchor;
  assert.equal(match.card_matched, true);
  assert.equal(match.row_matched, false);
  assert.deepEqual(reads, [{ click_frame: token, keyword: 'Open', card_label: 'Amber Project' }]);
  assert.equal(writes.length, 0);
  const r = await run(createClickMouseTool(settings), { ...match.point, target_description: 'Open Amber Project' });
  assert.equal(r.status, 'SUCCESS');
  assert.equal(writes[0].expectedClickFrame, bound);
});

test('frame lookup rejects unsupported modes and older services before any click', async () => {
  const calls = install();
  const id = await nextImage();
  assert.equal((await run(createFindTextTool(settings), { keyword: 'open', row_label: 'Harbor' })).status, 'FAILED');
  await assert.rejects(query(id, { row_label: 5 }), /row_label.*string/);
  for (const opts of [{ pointer: true }, { selection: true }, { row_label: '' },
    { keyword: 'A'.repeat(121) }, { screenshot_id: id+.5 }, {}]) {
    assert.equal((await query(id, opts)).status, 'FAILED');
  }
  assert.equal((await run(createClickMouseTool(settings), point(id))).status, 'FAILED');
  assert.equal(calls.length, 0);
});

test('new search replaces a previous point and forbids fallback after a miss or invalid receipt', async () => {
  let receipt: any = found;
  const calls = install(false, token, false, async () => ({ ok: true, value: receipt }));
  const id = await nextImage();
  const tool = createClickMouseTool(settings);
  for (const status of ['owner_missing','target_missing','owner_ambiguous','target_ambiguous','uncertain']) {
    receipt = found;
    assert.equal((await query(id)).state_anchor.matches, 1);
    receipt = { ...found, status };
    const r = await query(id);
    assert.equal(r.state_anchor.matches, 0);
    assert.equal(r.state_anchor.reason, status);
    assert.equal(r.state_anchor.point, undefined);
    assert.equal((await run(tool, point(id))).status, 'FAILED');
  }
  for (const bad of [{ frame_id: 2 }, { target_frame: token }, { target_frame: 'broken' },
    { point: [700,400] }, { point: [500,319] }, { point: [501.1,400] }, { view: [301,320,700,480] },
    { status: 'unexpected' }]) {
    receipt = { ...found, ...bad };
    assert.equal((await query(id)).status, 'FAILED');
    assert.equal((await run(tool, point(id))).status, 'FAILED');
  }
  assert.equal(calls.length, 0);
});

test('a pending query blocks clicks, a replacement screenshot discards late results', async () => {
  let settle!: (r: any) => void;
  let start!: () => void;
  const began = new Promise<void>(r => { start = r; });
  const calls = install(false, token, false, async () => new Promise(r => { settle = r; start(); }));
  const id = await nextImage();
  const pending = query(id);
  await began;
  assert.equal((await query(id)).status, 'FAILED');
  assert.equal((await run(createClickMouseTool(settings), point(id))).status, 'FAILED');
  const newer = await nextImage();
  settle({ ok: true, value: found });
  assert.equal((await pending).status, 'FAILED');
  assert.equal(contextManager.screenshotBinding(newer, agent.id)?.token, token);
  assert.equal(calls.length, 0);
});

for (const atomic of [false, true]) for (const lifecycle of [false, true]) {
  test(`screenshot click keeps its crop and private reference, atomic=${atomic}, lifecycle=${lifecycle}`, async () => {
    const calls = install(atomic);
    const z = await zoom();
    assert.equal(z.status, 'SUCCESS', JSON.stringify(z));
    assert.ok(!JSON.stringify([z, contextManager.lastImageRecord(), contextManager.getContextForModel()]).includes(token));
    const id = z.state_anchor.screenshot_id;
    const tool = createClickMouseTool({ ...settings, verifyActions: atomic, actionSpineLifecycle: lifecycle });
    assert.equal((await run(tool, point(id), { id: 'other' })).status, 'FAILED');
    assert.equal(calls.length, 0);
    const result = await run(tool, point(id));
    assert.equal(result.status, 'SUCCESS', JSON.stringify(result));
    assert.equal(result.state_anchor.coordinate_mapping.screenshot_check, 'requested');
    assert.ok(!JSON.stringify(result).includes(token));
    assert.equal(calls.length, 1);
    const call = calls[0];
    assert.equal(atomic ? call.params.expected_click_frame : call.expectedClickFrame, token);
    assert.equal(call.expectedGeometry.width, size.width);
    const coords = atomic ? call.params : call;
    assert.equal(coords.x, .4);
    assert.equal(coords.y, .55);
  });

  test(`both routes send the reported pixel at a half-pixel tie, atomic=${atomic}, lifecycle=${lifecycle}`, async () => {
    const calls = install(atomic);
    const tool = createClickMouseTool({ ...settings, verifyActions: atomic, actionSpineLifecycle: lifecycle });
    const result = await run(tool, { ...point((await zoom()).state_anchor.screenshot_id), x: .53125, y: (400.5/800 - map.y)/map.height });
    assert.equal(result.status, 'SUCCESS', JSON.stringify(result));
    const coords = atomic ? calls[0].params : calls[0];
    assert.deepEqual(result.state_anchor.absolute_pixels, { x: 513, y: 401 });
    assert.deepEqual([coords.x, coords.y], [513/1000, 401/800]);
    assert.equal(calls.length, 1);
  });

  test(`an unconfirmed send retires the image without promising delivery, atomic=${atomic}, lifecycle=${lifecycle}`, async () => {
    const calls = install(atomic, token, 'unknown');
    const tool = createClickMouseTool({ ...settings, verifyActions: atomic, actionSpineLifecycle: lifecycle });
    const args = point((await zoom()).state_anchor.screenshot_id);
    const result = await run(tool, args);
    assert.equal(result.status, 'FAILED');
    assert.equal(result.state_anchor.delivery, 'unknown');
    assert.match(result.next_step, /Do not repeat/);
    assert.equal((await run(tool, args)).status, 'FAILED');
    assert.equal(calls.length, 1);
  });

  test(`stale screenshot refusal prevents retries, atomic=${atomic}, lifecycle=${lifecycle}`, async () => {
    const calls = install(atomic, token, true);
    const tool = createClickMouseTool({ ...settings, verifyActions: atomic, actionSpineLifecycle: lifecycle });
    const args = point((await zoom()).state_anchor.screenshot_id);
    const result = await run(tool, args);
    assert.equal(result.state_anchor.delivery, 'not_sent');
    assert.equal(result.state_anchor.screenshot_id, args.screenshot_id);
    assert.equal(contextManager.screenshotCoordinates(args.screenshot_id, agent.id), undefined);
    assert.equal((await run(tool, args)).status, 'FAILED');
    assert.equal(result.status, 'FAILED');
    assert.match(result.state_anchor.error, /screenshot target check failed/);
    assert.match(result.next_step, /fresh screenshot/);
    assert.equal(calls.length, 1);
  });
}

test('no reference downgrade with an old service, malformed binding, or legacy system', async t => {
  for (const value of [null, '', 'x'.repeat(32), '0'.repeat(33)]) {
    const calls = install(false, value);
    const result = await run(createClickMouseTool(settings), point((await zoom()).state_anchor.screenshot_id));
    assert.equal(result.status, 'FAILED');
    assert.equal(calls.length, 0);
  }
  const saved = process.env.DSH_FORCE_LEGACY_SYSTEM;
  t.after(() => {
    if (saved === undefined) delete process.env.DSH_FORCE_LEGACY_SYSTEM;
    else process.env.DSH_FORCE_LEGACY_SYSTEM = saved;
  });
  process.env.DSH_FORCE_LEGACY_SYSTEM = '1';
  await assert.rejects(system.clickMouse(10, 10, 'left', 1, undefined, size, undefined, undefined, token), /physical service/);
});

test('new capture queued during dispatch invalidates the previous image', async t => {
  const calls = install();
  const id = (await zoom()).state_anchor.screenshot_id;
  const original = system.clickMouse;
  t.mock.method(system, 'clickMouse', async (...args: Parameters<typeof original>) => {
    await zoom();
    return original(...args);
  });
  const result = await run(createClickMouseTool(settings), point(id));
  assert.equal(result.status, 'FAILED');
  assert.match(result.state_anchor.error, /superseded/);
  assert.equal(calls.length, 0);
  assert.equal(contextManager.screenshotBinding(id, agent.id), undefined);
  const fresh = contextManager.lastImageRecord()!.id;
  assert.notEqual(fresh, id);
  assert.equal(contextManager.screenshotBinding(fresh, agent.id)?.token, token);
});

test('take_screenshot keeps captured window identity through a later focus change', async t => {
  const calls = install();
  const cfg = { ...settings, clickFocusGuard: true };
  t.mock.method(system, 'getActiveDisplay', async () => ({ name: 'main', x: 0, y: 0, ...size, primary: true }));
  t.mock.method(system, 'getMousePosition', async () => ({ x: 100, y: 100 }));
  let windowId = 'win32:11';
  t.mock.method(system, 'getForegroundWindowIdentity', async () => ({ title: 'Test', windowId }));
  const shot = await run(createTakeScreenshotTool(cfg), { force: true });
  assert.equal(shot.status, 'SUCCESS', JSON.stringify(shot));
  assert.ok(!JSON.stringify(shot).includes(token));
  const args = point(shot.state_anchor.screenshot_id);
  assert.equal((await run(createClickMouseTool(cfg), args)).status, 'SUCCESS');
  assert.equal(calls[0].expectedClickFrame, token);
  assert.equal(calls[0].expectedWindowId, windowId);
  windowId = 'win32:12';
  const result = await run(createClickMouseTool(cfg), args);
  assert.notEqual(result.status, 'SUCCESS');
  assert.equal(calls.length, 1);
});
