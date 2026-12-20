import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { resolvePythonBin } from '../../src/physicalExecution/pythonBin.ts';
import { launchFixture } from './fixtureProcess.ts';

export interface CleanerDriver {
  env?: NodeJS.ProcessEnv;
  capture(): Promise<Buffer> | Buffer;
  click(px: number, py: number, windowId: string, signal?: AbortSignal): Promise<void> | void;
  dispose?(): Promise<void>;
}

export interface CleanerReceipt {
  generation: string;
  pid: number;
  windowId: string;
  clicks: Array<{ button: 'delete item' | 'clear log' }>;
  done: boolean;
}

export const WIDTH = 800;
export const HEIGHT = 600;
const fixture = join(import.meta.dirname, '..', 'fixtures', 'realWorld.py');

export function readReceipt(file: string, generation: string, pid: number): CleanerReceipt {
  const row = JSON.parse(readFileSync(file, 'utf8'));
  const id = process.platform === 'win32' ? /^win32:[1-9]\d*$/ : /^x11:[1-9]\d*$/;
  if (row?.started !== true || row.generation !== generation || row.pid !== pid ||
      typeof row.windowId !== 'string' || !id.test(row.windowId)) throw new Error('Unbound cleaner receipt');
  if (!Array.isArray(row.clicks) || typeof row.done !== 'boolean' || (row.done && !row.clicks.length))
    throw new Error('Invalid cleaner state');
  for (const [i, entry] of row.clicks.entries()) {
    const expected = row.done && i === row.clicks.length - 1 ? 'clear log' : 'delete item';
    if (entry?.button !== expected) throw new Error('Invalid cleaner click history');
  }
  return row;
}

// The history is a run of trap hits followed by at most one terminal success.
// readReceipt validates that language, so matching counts and done flags
// uniquely determine the complete prefix.
export function receiptDelta(before: CleanerReceipt, after: CleanerReceipt): string | undefined {
  const delta = after.clicks.length - before.clicks.length;
  if (before.generation !== after.generation || before.pid !== after.pid ||
      before.windowId !== after.windowId || before.done || delta < 0 || delta > 1 || (!delta && after.done))
    throw new Error('Stale or ambiguous cleaner click');
  return delta ? after.clicks.at(-1)!.button : undefined;
}

export type RealWorld = ReturnType<typeof createCleaner>;
export function createCleaner(driver: CleanerDriver) {
  const dir = mkdtempSync(join(tmpdir(), 'd7-cleaner-'));
  const statePath = join(dir, 'state.json');
  let app: Awaited<ReturnType<typeof launchFixture>> | undefined;
  let last: CleanerReceipt | undefined;
  let pending: Promise<unknown> | undefined;
  let disposed = false;
  let uncertain = true;

  function state(): CleanerReceipt {
    if (disposed || !last || !app || uncertain) throw new Error('Cleaner needs reset');
    const row = readReceipt(statePath, last.generation, app.pid);
    if (row.windowId !== last.windowId || row.clicks.length !== last.clicks.length || row.done !== last.done)
      throw new Error('Unexpected external cleaner update');
    return row;
  }
  async function exclusive<T>(work: () => Promise<T>): Promise<T> {
    if (disposed || pending) throw new Error('Cleaner disposed or busy');
    const operation = work();
    pending = operation;
    try { return await operation; }
    finally { pending = undefined; }
  }
  return {
    statePath, state,
    reset: () => exclusive(async () => {
      uncertain = true;
      await app?.stop();
      last = undefined;
      rmSync(statePath, { force: true });
      const generation = randomUUID();
      app = await launchFixture(resolvePythonBin(), [fixture, statePath, generation], driver.env ?? process.env);
      try {
        const row = readReceipt(statePath, generation, app.pid);
        if (app.ready !== generation || row.clicks.length || row.done) throw new Error('Dirty cleaner startup');
        last = row;
        uncertain = false;
      } catch (error) {
        await app.stop();
        throw error;
      }
    }),
    capture: () => exclusive(async () => {
      if (state().done || !app?.alive()) throw new Error('Cannot capture a closed cleaner');
      const png = await driver.capture();
      state();
      return png;
    }),
    click: (x: number, y: number, signal?: AbortSignal) => exclusive(async () => {
      signal?.throwIfAborted();
      if (![x, y].every(v => Number.isFinite(v) && v >= 0 && v < 1))
        throw new Error('Invalid cleaner coordinates');
      const before = state();
      if (before.done || !app?.alive()) throw new Error('Cannot click a closed cleaner');
      // A transport error or timeout could mean the write already happened.
      // Only an unambiguous receipt or a new process may allow another write.
      uncertain = true;
      await driver.click(Math.min(WIDTH - 1, Math.round(WIDTH * x)),
        Math.min(HEIGHT - 1, Math.round(HEIGHT * y)), before.windowId, signal);
      const deadline = performance.now() + 1500;
      for (let delay = 1; ; delay = Math.min(delay * 2, 16)) {
        signal?.throwIfAborted();
        const after = readReceipt(statePath, before.generation, before.pid);
        const hit = receiptDelta(before, after);
        if (hit) {
          last = after;
          uncertain = false;
          return hit;
        }
        if (performance.now() >= deadline || !app.alive()) throw new Error('Unconfirmed cleaner click');
        await sleep(delay, undefined, { signal });
      }
    }),
    async dispose() {
      if (disposed) return;
      disposed = true;
      await pending?.catch(() => undefined);
      try { await app?.stop(); }
      finally {
        try { await driver.dispose?.(); }
        finally { rmSync(dir, { recursive: true, force: true, maxRetries: 4 }); }
      }
    },
  };
}
