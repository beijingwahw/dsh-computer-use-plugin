// D-5 owns desktop capture and pointer dispatch. The shared cleaner owns the
// application process, generation checks and confirmation of each callback.
import { statSync } from 'node:fs';
import { createPhysicalExecution, type NativeWindowRect, type PhysicalExecutionAdapter } from '../src/physicalExecution/index.ts';
import { createCleaner, HEIGHT, WIDTH, readReceipt, type CleanerReceipt, type RealWorld } from './lib/recordCleaner.ts';

const baseUrl = process.env.DSH_PHYSICAL_BASE_URL ?? 'http://127.0.0.1:8421/v1';
const keyPath = process.env.DSH_PHYSICAL_KEY_PATH ?? '';

async function connect() {
  if (process.platform !== 'win32') throw new Error('Windows D-5 benchmark requires win32');
  // The adapter can create a key. This benchmark only joins an existing service.
  const key = keyPath && statSync(keyPath, { throwIfNoEntry: false });
  if (!key || !key.isFile() || key.size < 32) throw new Error('DSH_PHYSICAL_KEY_PATH must name the existing D-5 key');
  const adapter = createPhysicalExecution({
    baseUrl, keyPath, timeoutMs: 10_000, enableAuth: true,
    defaultCaps: ['screenshot', 'shm_delete', 'observe', 'click', 'switch_window'],
  });
  try {
    const init = await adapter.init();
    if (!init.ok) throw new Error('D-5 initialization failed: ' + init.error.detail);
    const health = await adapter.health(true, AbortSignal.timeout(3000));
    if (!health.ok) throw new Error('D-5 unavailable: ' + health.error.detail);
    const { status, platform, screen, execution_features, switch_window_method } = health.value;
    if (!health.value.dispatch_fencing || !health.value.dispatch_fence_epoch?.trim())
      throw new Error('D-5 dispatch fencing is unavailable');
    if (status !== 'ok' || platform !== 'win32' || switch_window_method !== 'native' ||
        execution_features?.expected_geometry !== true || execution_features.expected_window_identity !== true)
      throw new Error('D-5 requires a native Windows desktop with geometry and HWND checks');
    if (!screen || !('width' in screen) || !Number.isSafeInteger(screen.width) || !Number.isSafeInteger(screen.height) ||
        screen.width < WIDTH || screen.height < HEIGHT) throw new Error('Missing or undersized D-5 screen');
    return { adapter, screen: { width: screen.width, height: screen.height } };
  } catch (error) {
    adapter.reset();
    throw error;
  }
}

export async function windowsRealMachineGate(): Promise<{ ok: boolean; reason: string }> {
  try {
    const { adapter } = await connect();
    adapter.reset();
    return { ok: true, reason: 'Windows D-5 ready' };
  } catch (error) {
    if (process.env.DSH_REAL_WINDOWS === '1') throw error;
    return { ok: false, reason: error instanceof Error ? error.message : String(error) };
  }
}

async function foreground(adapter: PhysicalExecutionAdapter, receipt: CleanerReceipt, first = false): Promise<NativeWindowRect> {
  const { windowId, pid } = receipt;
  let active = await adapter.getActiveWindow();
  if (first && active.ok && active.value.window_id !== windowId) {
    // Topmost does not guarantee focus. Resolve exactly one owned window
    // before the first image. Never reacquire focus after perception.
    const listing = await adapter.getWindows?.();
    if (!listing?.ok || listing.value.windows.filter(w => w.window_id === windowId &&
        w.process_id === pid && w.title === 'Record Cleaner').length !== 1)
      throw new Error('Cleaner window ownership not confirmed');
    const result = await adapter.switchWindowById?.({ windowId, signal: AbortSignal.timeout(3000) });
    if (!result?.ok) throw new Error('Cleaner activation failed: ' + result?.error.detail);
    active = await adapter.getActiveWindow();
  }
  if (!active.ok) throw new Error('D-5 foreground probe failed: ' + active.error.detail);
  const { window_id, rect } = active.value;
  if (window_id !== windowId || !rect || ![rect.x, rect.y, rect.width, rect.height].every(Number.isSafeInteger))
    throw new Error('Cleaner is not the foreground window or its bounds are unavailable');
  return rect;
}

export async function startRealWorldWin(): Promise<RealWorld> {
  const { adapter, screen } = await connect();
  let observedGeneration: string | undefined;
  let frame: { receipt: CleanerReceipt; rect: NativeWindowRect; left: number; top: number } | undefined;
  try {
    const world: RealWorld = createCleaner({
      async capture() {
        frame = undefined;
        const receipt = world.state();
        const first = observedGeneration !== receipt.generation;
        observedGeneration = receipt.generation;
        const rect = await foreground(adapter, receipt, first);
        // Win32 reports the outer window, including any invisible frame.
        // Clip only its origin and never stretch a truncated OCR image.
        const left = Math.max(0, rect.x), top = Math.max(0, rect.y);
        if (left + WIDTH > Math.min(screen.width, rect.x + rect.width) ||
            top + HEIGHT > Math.min(screen.height, rect.y + rect.height))
          throw new Error('Cleaner capture would extend beyond the window or primary screen');
        const result = await adapter.takeScreenshotHandle({
          format: 'png',
          region: { x: left / screen.width, y: top / screen.height,
            width: WIDTH / screen.width, height: HEIGHT / screen.height },
        });
        if (!result.ok) throw new Error('D-5 screenshot failed: ' + result.error.detail);
        let png: Buffer;
        try {
          const { width, height, coordinate_map: map } = result.value.meta;
          if (width !== WIDTH || height !== HEIGHT || !map || map.screen_width !== screen.width ||
              map.screen_height !== screen.height || ![map.x, map.y, map.width, map.height].every(Number.isFinite) ||
              Math.round(map.x * screen.width) !== left || Math.round(map.y * screen.height) !== top ||
              Math.round(map.width * screen.width) !== WIDTH || Math.round(map.height * screen.height) !== HEIGHT)
            throw new Error('D-5 screenshot geometry changed');
          png = await result.value.read();
        } finally {
          await result.value.release();
        }
        frame = { receipt, rect, left, top };
        return png;
      },
      async click(px, py, windowId, signal) {
        const seen = frame;
        frame = undefined;
        signal?.throwIfAborted();
        if (!seen || seen.receipt.windowId !== windowId) throw new Error('No matching unconsumed cleaner frame');
        const rect = await foreground(adapter, seen.receipt);
        if (rect.x !== seen.rect.x || rect.y !== seen.rect.y ||
            rect.width !== seen.rect.width || rect.height !== seen.rect.height)
          throw new Error('Cleaner moved after OCR');
        // A new process can reuse an HWND. Recheck the generation and the
        // unmodified click history after the asynchronous foreground query.
        const current = readReceipt(world.statePath, seen.receipt.generation, seen.receipt.pid);
        if (current.windowId !== windowId || current.done || current.clicks.length !== seen.receipt.clicks.length)
          throw new Error('Cleaner changed after OCR');
        signal?.throwIfAborted();
        const x = seen.left + px, y = seen.top + py;
        const click = await adapter.clickMouse({
          x: x / screen.width, y: y / screen.height, button: 'left',
          expectedWindowId: windowId, expectedGeometry: screen, signal,
        });
        if (!click.ok) throw new Error('D-5 click failed: ' + click.error.detail);
        if (click.value.pixel.x !== x || click.value.pixel.y !== y ||
            click.value.screen.width !== screen.width || click.value.screen.height !== screen.height)
          throw new Error('D-5 click receipt disagrees with the captured pixels');
      },
      async dispose() { adapter.reset(); },
    });
    return world;
  } catch (error) {
    adapter.reset();
    throw error;
  }
}
