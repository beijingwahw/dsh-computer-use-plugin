import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import * as backend from '../src/physicalBackend.ts';
import { system } from '../src/system.ts';
import { listWindowsTool } from '../src/tools/listWindows.ts';

const savedLegacy = process.env.DSH_FORCE_LEGACY_SYSTEM;
afterEach(() => {
  backend._setAdapterForTests(null);
  if (savedLegacy === undefined) delete process.env.DSH_FORCE_LEGACY_SYSTEM;
  else process.env.DSH_FORCE_LEGACY_SYSTEM = savedLegacy;
});

test('window surface contract passes through list_windows without shape loss', async () => {
  delete process.env.DSH_FORCE_LEGACY_SYSTEM;
  const windows = [{
    window_id: 'win32:101',
    title: 'Target',
    rect: { x: -100, y: 20, width: 800, height: 600 },
    surface: 'host:1',
  }];
  backend._setAdapterForTests({
    getWindows: async () => ({ ok: true, value: { method: 'native', windows } }),
  } as never);
  assert.deepEqual(await system.listWindows(), { method: 'native', windows });
  const execute = (listWindowsTool as unknown as { execute: (args: Record<string, unknown>) => Promise<string> }).execute;
  const out = JSON.parse(await execute({}));
  assert.deepEqual(out.state_anchor.windows, windows);
});

test('foreground window identity exposes the native surface hint', async () => {
  delete process.env.DSH_FORCE_LEGACY_SYSTEM;
  backend._setAdapterForTests({
    getActiveWindow: async () => ({
      ok: true,
      value: {
        method: 'native',
        title: 'Target',
        window_id: 'win32:101',
        rect: { x: 10, y: 20, width: 800, height: 600 },
        surface: 'host:1',
      },
    }),
  } as never);
  assert.deepEqual(await system.getForegroundWindowIdentity(), {
    title: 'Target',
    windowId: 'win32:101',
    surface: 'host:1',
  });
});
