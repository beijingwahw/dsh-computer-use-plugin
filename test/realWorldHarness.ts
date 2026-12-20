import type { ExecutionStation, VisionStation } from '../src/knowledge/contracts.ts';
import { dispatchElementsToGrid } from '../src/knowledge/stations.ts';
import { ocrLines } from './lib/benchOcr.ts';
import { privateX11 } from './lib/privateX11.ts';
import { createCleaner, WIDTH, HEIGHT, type RealWorld } from './lib/recordCleaner.ts';
export { realWorldSkipReason } from './lib/privateX11.ts';
export { disposeOcr } from './lib/benchOcr.ts';

export async function startRealWorld(): Promise<RealWorld> {
  const driver = await privateX11();
  try { return createCleaner(driver); }
  catch (error) { await driver.dispose?.(); throw error; }
}

// A station belongs to exactly one application generation. A delayed OCR
// response or retry from a previous intent cannot target the next window.
function bind(world: RealWorld) {
  const generation = world.state().generation;
  return (signal?: AbortSignal) => {
    signal?.throwIfAborted();
    if (world.state().generation !== generation) throw new Error('Stale cleaner station');
  };
}

export function createRealVisionStation(world: RealWorld): VisionStation {
  const check = bind(world);
  return {
    async perceive({ payload }, signal) {
      check(signal);
      const png = await world.capture();
      const lines = await ocrLines(png);
      check(signal);
      const elements = lines.filter(({ bbox, text }) => process.platform !== 'win32' ||
        (bbox.y1 > 45 && !/^[§▪•]|record\s*cleaner|cleanup\s*utility\s*-?\s*x$/i.test(text))
      ).map(({ bbox, text }) => ({
        role: 'text', name: text.slice(0, 40),
        rect: { x: bbox.x0 / WIDTH, y: bbox.y0 / HEIGHT,
          width: (bbox.x1 - bbox.x0) / WIDTH, height: (bbox.y1 - bbox.y0) / HEIGHT },
      }));
      if (!elements.length) throw new Error('Empty OCR frame (' + png.length + ' bytes)');
      return dispatchElementsToGrid(elements, payload.grid, 'L2', 'L2-ocr');
    },
  };
}

export function createRealExecutionStation(world: RealWorld): ExecutionStation {
  const check = bind(world);
  return {
    async execute({ payload: action }, signal) {
      check(signal);
      const start = performance.now();
      if (action.kind !== 'click_mouse' || typeof action.args?.x !== 'number' || typeof action.args?.y !== 'number')
        throw new Error('Unsupported cleaner action: ' + action.kind);
      const hit = await world.click(action.args.x, action.args.y, signal);
      const durationMs = performance.now() - start;
      if (hit === 'clear log') return { action, status: 'success', durationMs };
      return { action, status: 'failure', durationMs,
        failure: { kind: 'host-error', detail: "real world: 'delete item' button is broken" } };
    },
  };
}
