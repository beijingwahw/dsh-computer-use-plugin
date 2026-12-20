import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { system } from '../src/system.ts';
import * as backend from '../src/physicalBackend.ts';
import {
  switchTabTool,
  judgeTabSwitch,
  TAB_SWITCH_STABLE_DISTANCE,
  _setTabHashCaptureForTest,
} from '../src/tools/switchTab.ts';
import type { TabIdentityElement } from '../src/physicalExecution/tabIdentity.ts';

type Exec = (a: unknown) => Promise<string>;
const exec = (t: unknown): Exec => (t as unknown as { execute: Exec }).execute;

function patchPressHotkey(fn: (keys: string[], surface?: string) => Promise<void>): () => void {
  const host = system as unknown as Record<string, unknown>;
  const saved = host.pressHotkey;
  host.pressHotkey = fn;
  return () => { host.pressHotkey = saved; };
}

function tabTree(active: number | null, selected?: boolean[]): TabIdentityElement[] {
  return ['Alpha', 'Beta', 'Gamma'].map((name, index) => ({
    role: 'tabitem', name,
    rect: { x: index * 100, y: 0, width: 100, height: 20 },
    ...(active === null && selected === undefined ? {} : { selected: selected?.[index] ?? index === active }),
  }));
}

function injectIdentitySequence(trees: Array<TabIdentityElement[] | null>): void {
  let index = 0;
  backend._setTabIdentityCaptureForTest(async () => trees[Math.min(index++, trees.length - 1)] ?? null);
}

function injectHashSequence(hashes: string[]): void {
  let index = 0;
  _setTabHashCaptureForTest(async () => hashes[Math.min(index++, hashes.length - 1)] ?? null);
}

afterEach(() => {
  _setTabHashCaptureForTest(null);
  backend._setTabIdentityCaptureForTest(null);
  backend._setAdapterForTests(null);
});

test('switch_tab: direction 缺席在协议层被拒（required）', async () => {
  await assert.rejects(exec(switchTabTool)({}), (e: Error) => e.constructor.name.includes('ToolArgsError'));
});

test('switch_tab: 非法 direction —— 结构化 FAILED + 重试指引', async () => {
  const out = JSON.parse(await exec(switchTabTool)({ direction: 'sideways' }));
  assert.equal(out.status, 'FAILED');
  assert.equal(out.action, 'Tab switch validation failed.');
  assert.equal(out.state_anchor.error, 'Invalid direction.');
  assert.match(out.next_step, /direction "next" or "previous"/);
});

test('switch_tab: 枚举字面量区分大小写（"NEXT" 拒绝）', async () => {
  const out = JSON.parse(await exec(switchTabTool)({ direction: 'NEXT' }));
  assert.equal(out.status, 'FAILED');
});

test('D-G106: next 以独立选中态证明成功且发送 ctrl+tab', async () => {
  injectIdentitySequence([tabTree(0), tabTree(1)]);
  const chords: string[][] = [];
  const restore = patchPressHotkey(async keys => { chords.push([...keys]); });
  try {
    const out = JSON.parse(await exec(switchTabTool)({ direction: 'next' }));
    assert.equal(out.status, 'SUCCESS');
    assert.equal(out.state_anchor.tab_switch_evidence.active_tab_changed, true);
    assert.equal(out.state_anchor.tab_switch_evidence.active_tab_before, 'Alpha');
    assert.equal(out.state_anchor.tab_switch_evidence.active_tab_after, 'Beta');
    assert.match(out.next_step, /identity changed/);
    assert.deepEqual(chords, [['ctrl', 'tab']]);
  } finally {
    restore();
  }
});

test('D-G106: previous 以独立选中态证明成功且发送 ctrl+shift+tab', async () => {
  injectIdentitySequence([tabTree(1), tabTree(0)]);
  const chords: string[][] = [];
  const restore = patchPressHotkey(async keys => { chords.push([...keys]); });
  try {
    const out = JSON.parse(await exec(switchTabTool)({ direction: 'previous' }));
    assert.equal(out.status, 'SUCCESS');
    assert.deepEqual(out.state_anchor, {
      direction: 'previous', shortcut: 'ctrl+shift+tab',
      tab_switch_evidence: {
        active_tab_changed: true, active_tab_before: 'Beta', active_tab_after: 'Alpha',
        active_tab_index_before: 1, active_tab_index_after: 0,
        tab_count_before: 3, tab_count_after: 3,
        outcome: 'changed', screen_changed: null,
      },
    });
    assert.deepEqual(chords, [['ctrl', 'shift', 'tab']]);
  } finally {
    restore();
  }
});

test('D-G106: duplicate tab titles expose the changed active indices', async () => {
  const duplicateTabs = (active: number): TabIdentityElement[] => ['Alpha', 'Alpha'].map((name, index) => ({
    role: 'tabitem', name,
    rect: { x: index * 100, y: 0, width: 100, height: 20 },
    selected: index === active,
  }));
  injectIdentitySequence([duplicateTabs(1), duplicateTabs(0)]);
  const restore = patchPressHotkey(async () => {});
  try {
    const out = JSON.parse(await exec(switchTabTool)({ direction: 'next' }));
    assert.equal(out.status, 'SUCCESS');
    assert.equal(out.state_anchor.tab_switch_evidence.active_tab_changed, true);
    assert.equal(out.state_anchor.tab_switch_evidence.active_tab_index_before, 1);
    assert.equal(out.state_anchor.tab_switch_evidence.active_tab_index_after, 0);
    assert.equal(out.state_anchor.tab_switch_evidence.tab_count_before, 2);
    assert.equal(out.state_anchor.tab_switch_evidence.tab_count_after, 2);
    assert.match(out.next_step, /index 1.*index 0/i);
  } finally {
    restore();
  }
});

test('switch_tab: 协议暴露可选 surface，显式副屏身份贯穿派发与证据探针', async () => {
  const parameters = (switchTabTool as unknown as {
    parameters: { properties: Record<string, unknown> };
  }).parameters;
  const surfaceSchema = parameters.properties.surface as { required?: boolean } | undefined;
  assert.notEqual(surfaceSchema, undefined);
  assert.equal(surfaceSchema?.required, undefined);
  const captures: Array<string | undefined> = [];
  const trees = [tabTree(0), tabTree(1)];
  backend._setTabIdentityCaptureForTest(async surface => {
    captures.push(surface);
    return trees[Math.min(captures.length - 1, trees.length - 1)]!;
  });
  const calls: Array<{ keys: string[]; surface?: string }> = [];
  const restore = patchPressHotkey(async (keys, surface) => { calls.push({ keys: [...keys], surface }); });
  try {
    const out = JSON.parse(await exec(switchTabTool)({ direction: 'next', surface: 'host:1' }));
    assert.equal(out.status, 'SUCCESS');
    assert.equal(out.state_anchor.surface, 'host:1');
    assert.deepEqual(calls, [{ keys: ['ctrl', 'tab'], surface: 'host:1' }]);
    assert.deepEqual(captures, ['host:1', 'host:1']);
  } finally {
    restore();
  }
});

test('switch_tab: 显式副屏无同屏身份时诚实不可证，绝不借主屏 UIA 自证', async () => {
  const captures: Array<string | undefined> = [];
  backend._setTabIdentityCaptureForTest(async surface => {
    captures.push(surface);
    return surface === 'host:1' ? null : tabTree(0);
  });
  let dispatches = 0;
  let target: string | undefined;
  const restore = patchPressHotkey(async (_keys, surface) => { dispatches++; target = surface; });
  try {
    const out = JSON.parse(await exec(switchTabTool)({ direction: 'next', surface: 'host:1' }));
    assert.equal(out.status, 'FAILED');
    assert.match(out.state_anchor.error, /TAB_IDENTITY_UNAVAILABLE/);
    assert.equal(out.state_anchor.tab_switch_evidence.active_tab_changed, null);
    assert.equal(dispatches, 1);
    assert.equal(target, 'host:1');
    assert.deepEqual(captures, ['host:1']);
  } finally {
    restore();
  }
});

test('switch_tab: 非法 surface 在取证与派发前拒绝', async () => {
  let captures = 0;
  backend._setTabIdentityCaptureForTest(async () => { captures++; return tabTree(0); });
  let dispatches = 0;
  const restore = patchPressHotkey(async () => { dispatches++; });
  try {
    for (const surface of ['', ' ', null, 1, 'host:x', 'android:']) {
      if (typeof surface !== 'string') {
        await assert.rejects(exec(switchTabTool)({ direction: 'next', surface }), /"surface" must be a string/);
        continue;
      }
      const out = JSON.parse(await exec(switchTabTool)({ direction: 'next', surface }));
      assert.equal(out.status, 'FAILED');
      assert.match(out.state_anchor.error, /Invalid surface|invalid surface/i);
    }
    assert.equal(captures, 0);
    assert.equal(dispatches, 0);
  } finally {
    restore();
  }
});

test('switch_tab: pressHotkey 抛错 —— 诚实 FAILED + 浏览器焦点提示', async () => {
  let captures = 0;
  backend._setTabIdentityCaptureForTest(async () => { captures++; return tabTree(0); });
  const restore = patchPressHotkey(async () => { throw new Error('[SYSTEM_HOTKEY_BLOCKED] 拦截'); });
  try {
    const out = JSON.parse(await exec(switchTabTool)({ direction: 'next' }));
    assert.equal(out.status, 'FAILED');
    assert.equal(out.state_anchor.error, '[SYSTEM_HOTKEY_BLOCKED] 拦截');
    assert.match(out.next_step, /browser may not be focused/);
    assert.equal(captures, 1, '派发异常后不伪取后态');
  } finally {
    restore();
  }
});

test('switch_tab: 全链 —— ctrl+tab 经 system 黑名单与互斥直达 backend', async () => {
  const savedLegacy = process.env.DSH_FORCE_LEGACY_SYSTEM;
  delete process.env.DSH_FORCE_LEGACY_SYSTEM;
  injectIdentitySequence([tabTree(0), tabTree(1)]);
  const seen: Array<{ keys: string[]; dryRun: boolean }> = [];
  backend._setAdapterForTests({
    pressHotkey: async (args: { keys: string[]; dryRun?: boolean }) => {
      seen.push({ keys: [...args.keys], dryRun: args.dryRun === true });
      return { ok: true as const, value: { pressed: args.keys } };
    },
  } as never);
  try {
    const out = JSON.parse(await exec(switchTabTool)({ direction: 'previous' }));
    assert.equal(out.status, 'SUCCESS');
    assert.deepEqual(seen.map(s => s.keys), [['ctrl', 'shift', 'tab']]);
    assert.ok(seen.every(s => !s.dryRun));
  } finally {
    backend._setAdapterForTests(null);
    if (savedLegacy === undefined) delete process.env.DSH_FORCE_LEGACY_SYSTEM;
    else process.env.DSH_FORCE_LEGACY_SYSTEM = savedLegacy;
  }
});

test('switch_tab: output.render 返回文本块', () => {
  const tool = switchTabTool as unknown as {
    output: { render: (a: unknown, v: string) => Array<{ type: string; text: string }> };
  };
  assert.deepEqual(tool.output.render({}, 'hello'), [{ type: 'text', text: 'hello' }]);
});

test('judgeTabSwitch: 纯函数保留辅助指纹的缺席与阈值语义', () => {
  assert.equal(judgeTabSwitch(null, '00000000'), null);
  assert.equal(judgeTabSwitch('00000000', null), null);
  assert.equal(judgeTabSwitch('', '00000000'), null);
  const before = '0'.repeat(64);
  const flip = (n: number) => '0'.repeat(64 - n) + '1'.repeat(n);
  assert.equal(judgeTabSwitch(before, flip(TAB_SWITCH_STABLE_DISTANCE)), false);
  assert.equal(judgeTabSwitch(before, flip(TAB_SWITCH_STABLE_DISTANCE + 1)), true);
  assert.equal(judgeTabSwitch('0'.repeat(16), '0'.repeat(16)), false);
  assert.equal(judgeTabSwitch('0'.repeat(16), 'f'.repeat(16)), true);
});

test('D-G106: 选中态改变即成功，视觉指纹相同不得推翻身份证据', async () => {
  injectIdentitySequence([tabTree(0), tabTree(1)]);
  injectHashSequence(['0'.repeat(64), '0'.repeat(64)]);
  const restore = patchPressHotkey(async () => {});
  try {
    const out = JSON.parse(await exec(switchTabTool)({ direction: 'next' }));
    assert.equal(out.status, 'SUCCESS');
    assert.equal(out.state_anchor.tab_switch_evidence.active_tab_changed, true);
    assert.equal(out.state_anchor.tab_switch_evidence.screen_changed, false);
  } finally {
    restore();
  }
});

test('D-G106: 选中态不变即 FAILED，视觉变化不得冒充切签成功', async () => {
  injectIdentitySequence([tabTree(0), tabTree(0)]);
  injectHashSequence(['0'.repeat(16), 'f'.repeat(16)]);
  let dispatches = 0;
  const restore = patchPressHotkey(async () => { dispatches++; });
  try {
    const out = JSON.parse(await exec(switchTabTool)({ direction: 'previous' }));
    assert.equal(out.status, 'FAILED');
    assert.match(out.state_anchor.error, /TAB_IDENTITY_CONFLICT/);
    assert.equal(out.state_anchor.tab_switch_evidence.active_tab_changed, false);
    assert.equal(out.state_anchor.tab_switch_evidence.screen_changed, true);
    assert.match(out.next_step, /do not repeat/i);
    assert.equal(dispatches, 1);
  } finally {
    restore();
  }
});

test('D-G106: 多选中态歧义即 FAILED，不猜目标且不自动重发', async () => {
  injectIdentitySequence([tabTree(0), tabTree(null, [true, true, false])]);
  let dispatches = 0;
  const restore = patchPressHotkey(async () => { dispatches++; });
  try {
    const out = JSON.parse(await exec(switchTabTool)({ direction: 'next' }));
    assert.equal(out.status, 'FAILED');
    assert.match(out.state_anchor.error, /TAB_IDENTITY_AMBIGUOUS/);
    assert.equal(out.state_anchor.tab_switch_evidence.active_tab_changed, null);
    assert.equal(out.state_anchor.tab_switch_evidence.active_tab_after, 'ambiguous');
    assert.equal(dispatches, 1);
  } finally {
    restore();
  }
});

test('D-G106: 选中态不可得即 FAILED，API 可能已执行且禁止盲重发', async () => {
  injectIdentitySequence([tabTree(null)]);
  let dispatches = 0;
  const restore = patchPressHotkey(async () => { dispatches++; });
  try {
    const out = JSON.parse(await exec(switchTabTool)({ direction: 'next' }));
    assert.equal(out.status, 'FAILED');
    assert.match(out.state_anchor.error, /TAB_IDENTITY_UNAVAILABLE.*API may have executed/);
    assert.equal(out.state_anchor.tab_switch_evidence.active_tab_changed, null);
    assert.equal(out.state_anchor.tab_switch_evidence.active_tab_after, 'not-observed');
    assert.match(out.next_step, /do not repeat/i);
    assert.equal(dispatches, 1);
  } finally {
    restore();
  }
});

test('D-G106: 后端不在场不懒启动服务，但仍派发一次并诚实报告不可证', async () => {
  assert.equal(backend.healthSnapshot(), null);
  let dispatches = 0;
  const restore = patchPressHotkey(async () => { dispatches++; });
  try {
    const out = JSON.parse(await exec(switchTabTool)({ direction: 'next' }));
    assert.equal(out.status, 'FAILED');
    assert.match(out.state_anchor.error, /TAB_IDENTITY_UNAVAILABLE/);
    assert.equal(dispatches, 1);
  } finally {
    restore();
  }
});

test('D-G106: 辅助指纹探针抛错不推翻真实身份成功', async () => {
  injectIdentitySequence([tabTree(0), tabTree(1)]);
  _setTabHashCaptureForTest(async () => { throw new Error('probe down'); });
  const restore = patchPressHotkey(async () => {});
  try {
    const out = JSON.parse(await exec(switchTabTool)({ direction: 'next' }));
    assert.equal(out.status, 'SUCCESS');
    assert.equal(out.state_anchor.tab_switch_evidence.screen_changed, null);
  } finally {
    restore();
  }
});
