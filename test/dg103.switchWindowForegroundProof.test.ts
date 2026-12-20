import { afterEach, beforeEach, test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';

import { system } from '../src/system.ts';
import * as backend from '../src/physicalBackend.ts';
import { switchWindowTool } from '../src/tools/switchWindow.ts';
import { _setServerOcrFailedAt_forTest } from '../src/textReader.ts';

type Execute = (args: { titleKeyword: string }) => Promise<string>;
const execute = (switchWindowTool as unknown as { execute: Execute }).execute;

function stubSwitch(t: TestContext, matched: string | null): void {
  t.mock.method(system, 'switchWindowByTitle', async () => ({ method: 'native', matched }));
}

function stubForeground(t: TestContext, title: string | null): void {
  t.mock.method(system, 'getForegroundWindowTitle', async () => title);
}

function stubOcrTitle(title: string): void {
  backend._setAdapterForTests({
    getUiTree: async () => ({
      ok: true,
      value: {
        funnel_depth: 'L2', fault: null,
        elements: [{
          source: 'L2-ocr', name: title, score: 0.99,
          rect: { x: 0, y: 0, width: 1, height: 0.08 },
        }],
      },
    }),
  } as never);
}

beforeEach(() => _setServerOcrFailedAt_forTest(0));
afterEach(() => {
  backend._setAdapterForTests(null);
  _setServerOcrFailedAt_forTest(0);
});

test('D-G103-A: 激活后独立前台标题冲突时拒报切窗成功', async (t) => {
  stubSwitch(t, 'Target - Editor');
  stubForeground(t, 'Unrelated application');
  const out = JSON.parse(await execute({ titleKeyword: 'Target' }));
  assert.equal(out.status, 'FAILED');
  assert.match(out.action, /foreground title does NOT contain/);
  assert.match(out.state_anchor.error, /Unrelated application/);
  assert.doesNotMatch(out.next_step, /press_hotkey|alt.{0,4}tab|cmd.{0,4}tab/i);
});

test('D-G103-B: 独立前台标题是唯一 native-title 证据，选择回执不得替代观察', async (t) => {
  stubSwitch(t, 'Target - Editor');
  let probes = 0;
  t.mock.method(system, 'getForegroundWindowTitle', async () => {
    probes++;
    return 'Target - Editor [frontmost]';
  });
  const out = JSON.parse(await execute({ titleKeyword: 'Target' }));
  assert.equal(out.status, 'SUCCESS');
  assert.equal(probes, 1);
  assert.deepEqual(out.state_anchor.focus_handoff, {
    verified: true,
    foreground_title: 'Target - Editor [frontmost]',
    evidence: 'native-title',
  });
});

test('D-G103-C: 原生前台不可读时才降级 OCR，并以 OCR 标题而非 matched 取证', async (t) => {
  stubSwitch(t, 'Target - Editor');
  stubForeground(t, null);
  stubOcrTitle('Target - Editor');
  const out = JSON.parse(await execute({ titleKeyword: 'Target' }));
  assert.equal(out.status, 'SUCCESS');
  assert.deepEqual(out.state_anchor.focus_handoff, {
    verified: true,
    foreground_title: 'Target - Editor',
    evidence: 'ocr-titlebar',
  });
});

test('D-G103-D: OCR 前台标题冲突时拒报切窗成功', async (t) => {
  stubSwitch(t, 'Target - Editor');
  stubForeground(t, null);
  stubOcrTitle('Unrelated application');
  const out = JSON.parse(await execute({ titleKeyword: 'Target' }));
  assert.equal(out.status, 'FAILED');
  assert.match(out.state_anchor.error, /Unrelated application/);
});

test('D-G103-F: macOS 前台观察联合进程与 AX 窗口名，区分同进程多窗口', async () => {
  const saved = process.env.DSH_FORCE_LEGACY_SYSTEM;
  delete process.env.DSH_FORCE_LEGACY_SYSTEM;
  try {
    backend._setAdapterForTests({
      getActiveWindow: async () => ({
        ok: true,
        value: { method: 'native', title: 'Notes - Editor', process_name: 'Editor' },
      }),
    } as never);
    assert.equal(await system.getForegroundWindowTitle(), 'Editor|Notes - Editor');
  } finally {
    if (saved === undefined) delete process.env.DSH_FORCE_LEGACY_SYSTEM;
    else process.env.DSH_FORCE_LEGACY_SYSTEM = saved;
  }
});

test('D-G56: foreground identity preserves the backend stable window id', async () => {
  const saved = process.env.DSH_FORCE_LEGACY_SYSTEM;
  delete process.env.DSH_FORCE_LEGACY_SYSTEM;
  try {
    backend._setAdapterForTests({
      getActiveWindow: async () => ({
        ok: true,
        value: { method: 'native', title: 'Untitled - Notepad', window_id: 'win32:12345' },
      }),
    } as never);
    assert.deepEqual(await system.getForegroundWindowIdentity(), {
      title: 'Untitled - Notepad', windowId: 'win32:12345',
    });
  } finally {
    if (saved === undefined) delete process.env.DSH_FORCE_LEGACY_SYSTEM;
    else process.env.DSH_FORCE_LEGACY_SYSTEM = saved;
  }
});

test('D-G56: foreground identity preserves owner and modal metadata for owned dialogs', async () => {
  const saved = process.env.DSH_FORCE_LEGACY_SYSTEM;
  delete process.env.DSH_FORCE_LEGACY_SYSTEM;
  try {
    backend._setAdapterForTests({
      getActiveWindow: async () => ({
        ok: true,
        value: {
          method: 'native', title: '打开', window_id: 'win32:200',
          owner_window_id: 'win32:100', is_modal: true,
        },
      }),
    } as never);
    assert.deepEqual(await system.getForegroundWindowIdentity(), {
      title: '打开', windowId: 'win32:200', ownerWindowId: 'win32:100', isModal: true,
    });
  } finally {
    if (saved === undefined) delete process.env.DSH_FORCE_LEGACY_SYSTEM;
    else process.env.DSH_FORCE_LEGACY_SYSTEM = saved;
  }
});

test('D-G56: titleless foreground keeps stable identity without inventing a title', async () => {
  const saved = process.env.DSH_FORCE_LEGACY_SYSTEM;
  delete process.env.DSH_FORCE_LEGACY_SYSTEM;
  try {
    backend._setAdapterForTests({
      getActiveWindow: async () => ({
        ok: true,
        value: { method: 'native', title: null, window_id: 'win32:65794' },
      }),
    } as never);
    assert.deepEqual(await system.getForegroundWindowIdentity(), {
      title: null, windowId: 'win32:65794',
    });
    assert.equal(await system.getForegroundWindowTitle(), null);
  } finally {
    if (saved === undefined) delete process.env.DSH_FORCE_LEGACY_SYSTEM;
    else process.env.DSH_FORCE_LEGACY_SYSTEM = saved;
  }
});

test('D-G103-E: 原生与 OCR 均不可得时只报 API 已调用，不伪造前台已切换', async (t) => {
  stubSwitch(t, 'Target - Editor');
  stubForeground(t, null);
  backend._setAdapterForTests({
    getUiTree: async () => { throw new Error('OCR unavailable'); },
    takeScreenshot: async () => { throw new Error('capture unavailable'); },
  } as never);
  const out = JSON.parse(await execute({ titleKeyword: 'Target' }));
  assert.equal(out.status, 'SUCCESS');
  assert.match(out.action, /API succeeded/);
  assert.doesNotMatch(out.action, /^Switched to window/);
  assert.deepEqual(out.state_anchor.focus_handoff, {
    verified: false,
    foreground_title: null,
    evidence: 'unavailable',
  });
  assert.match(out.next_step, /take_screenshot/);
});
