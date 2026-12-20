import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { createPressHotkeyTool } from '../src/tools/pressHotkey.ts';
import { system } from '../src/system.ts';
import { _resetWindowFocusGuardForTest, observeScreenshotWindow } from '../src/windowFocusGuard.ts';

const CONFIG = {
  dryRun: false,
  clickFocusGuard: true,
  hostWindowMarkersCsv: 'dsh,deepseek harness',
  enableApprovalGate: false,
  enableRiskGate: false,
  dangerPatterns: '',
  riskPatterns: '',
  verifyActions: false,
  regionVerifyRadius: 0,
  focusMaxAgeMs: 60_000,
  enableActionDynamics: false,
  enableOcr: false,
  enableInteractivityProbe: false,
} as any;

type Identity = { title: string | null; windowId?: string } | null;

beforeEach(() => {
  _resetWindowFocusGuardForTest();
});

function install(t: any, before: Identity, after: Identity) {
  let probes = 0;
  let dispatches = 0;
  observeScreenshotWindow({
    foregroundTitle: before?.title ?? null,
    windowId: before?.windowId,
    surface: 'host:0',
  });
  t.mock.method(system, 'effectiveHotkeyKeys', async (keys: readonly string[]) => [...keys]);
  t.mock.method(system, 'getForegroundWindowIdentity', async () => {
    probes++;
    return probes === 1 ? before : after;
  });
  t.mock.method(system, 'pressHotkey', async (keys: readonly string[], _surface: unknown, guard?: (keys: readonly string[]) => unknown) => {
    dispatches++;
    await guard?.([...keys]);
  });
  return { probes: () => probes, dispatches: () => dispatches };
}

async function run(config: any, args: Record<string, unknown>): Promise<any> {
  return JSON.parse(String(await createPressHotkeyTool(config).execute(args)));
}

test('press_hotkey exposes authoritative ctrl+n foreground title transition', async t => {
  const body = install(t,
    { title: 'Notepad|old.txt - Notepad', windowId: 'win32:100' },
    { title: 'Notepad|无标题 - Notepad', windowId: 'win32:100' });
  const out = await run(CONFIG, { keys: ['ctrl', 'n'] });
  assert.equal(out.status, 'SUCCESS');
  assert.deepEqual(out.state_anchor.foreground_transition.before, { title: 'Notepad|old.txt - Notepad', window_id: 'win32:100' });
  assert.deepEqual(out.state_anchor.foreground_transition.after, { title: 'Notepad|无标题 - Notepad', window_id: 'win32:100' });
  assert.equal(out.state_anchor.foreground_transition.changed, true);
  assert.match(out.next_step, /Foreground window changed/);
  assert.match(out.next_step, /无标题 - Notepad/);
  assert.match(out.next_step, /focus transition, not semantic success/);
  assert.equal(body.probes(), 2, 'one guard probe plus one post-dispatch probe');
  assert.equal(body.dispatches(), 1);
});

test('press_hotkey treats a same-title stable-id replacement as a focus transition', async t => {
  install(t,
    { title: 'Notepad|无标题 - Notepad', windowId: 'win32:100' },
    { title: 'Notepad|无标题 - Notepad', windowId: 'win32:200' });
  const out = await run(CONFIG, { keys: ['ctrl', 'n'] });
  assert.equal(out.state_anchor.foreground_transition.changed, true);
  assert.equal(out.state_anchor.foreground_transition.before.window_id, 'win32:100');
  assert.equal(out.state_anchor.foreground_transition.after.window_id, 'win32:200');
});

test('press_hotkey reports titleless foreground identity without printing null', async t => {
  install(t,
    { title: null, windowId: 'win32:65794' },
    { title: null, windowId: 'win32:65794' });
  const out = await run(CONFIG, { keys: ['ctrl', 'n'] });
  assert.equal(out.status, 'SUCCESS');
  assert.deepEqual(out.state_anchor.foreground_transition.before, { title: null, window_id: 'win32:65794' });
  assert.deepEqual(out.state_anchor.foreground_transition.after, { title: null, window_id: 'win32:65794' });
  assert.equal(out.state_anchor.foreground_transition.changed, false);
  assert.match(out.next_step, /untitled win32:65794/);
  assert.doesNotMatch(out.next_step, /"null"| remained null/);
});

test('press_hotkey reports an unchanged foreground without claiming semantic success', async t => {
  install(t,
    { title: 'Notepad|无标题 - Notepad', windowId: 'win32:100' },
    { title: 'Notepad|无标题 - Notepad', windowId: 'win32:100' });
  const out = await run(CONFIG, { keys: ['ctrl', 'n'] });
  assert.equal(out.state_anchor.foreground_transition.changed, false);
  assert.match(out.next_step, /Foreground window remained/);
  assert.match(out.next_step, /app-internal|no visible effect/);
});

test('press_hotkey keeps post-dispatch probe absence honest', async t => {
  install(t,
    { title: 'Notepad|old.txt - Notepad', windowId: 'win32:100' },
    null);
  const out = await run(CONFIG, { keys: ['ctrl', 'n'] });
  assert.equal(out.state_anchor.foreground_transition.after, null);
  assert.equal(out.state_anchor.foreground_transition.changed, null);
  assert.equal(out.next_step, "Call 'take_screenshot' to verify the shortcut took effect.");
});

test('press_hotkey adds no foreground probes or anchor when the guard is disabled', async t => {
  const body = install(t,
    { title: 'Notepad|old.txt - Notepad', windowId: 'win32:100' },
    { title: 'Notepad|无标题 - Notepad', windowId: 'win32:100' });
  const out = await run({ ...CONFIG, clickFocusGuard: false }, { keys: ['ctrl', 'n'] });
  assert.equal(body.probes(), 0);
  assert.equal('foreground_transition' in out.state_anchor, false);
});

test('press_hotkey dry-run neither probes nor reports a foreground transition', async t => {
  const body = install(t,
    { title: 'Notepad|old.txt - Notepad', windowId: 'win32:100' },
    { title: 'Notepad|无标题 - Notepad', windowId: 'win32:100' });
  const out = await run({ ...CONFIG, dryRun: true }, { keys: ['ctrl', 'n'] });
  assert.equal(body.probes(), 0);
  assert.equal('foreground_transition' in out.state_anchor, false);
});

test('press_hotkey explicit surface keeps legacy dispatch without global foreground attribution', async t => {
  const body = install(t,
    { title: 'Notepad|old.txt - Notepad', windowId: 'win32:100' },
    { title: 'Notepad|无标题 - Notepad', windowId: 'win32:100' });
  const out = await run(CONFIG, { keys: ['ctrl', 'n'], surface: 'host:1' });
  assert.equal(body.probes(), 1, 'only the existing pre-dispatch guard probe');
  assert.equal('foreground_transition' in out.state_anchor, false);
});
