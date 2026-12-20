import { Worker } from 'node:worker_threads';
import { observationSignal, taskTimeRemaining } from '../taskDeadline';

/** Bound the entire read, including network, body and worker parsing. */
export async function readSemanticBatch<T>(
  channel: 'HTTP' | 'IMAP',
  timeoutMs: number,
  operation: (signal: AbortSignal, deadline: number) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  const caller = observationSignal();
  const limit = Math.min(timeoutMs, taskTimeRemaining());
  const deadline = performance.now() + limit;
  const error = new Error('semantic ' + channel + ' request timeout');
  if (limit <= 0 || caller?.aborted) throw error;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let cancel: () => void;
  const timeout = new Promise<never>((_, reject) => {
    cancel = () => {
      controller.abort(error);
      reject(error);
    };
    caller?.addEventListener('abort', cancel, { once: true });
    timer = setTimeout(cancel, Math.ceil(limit));
  });
  try {
    return await Promise.race([Promise.resolve().then(() => {
      controller.signal.throwIfAborted();
      return operation(controller.signal, deadline);
    }), timeout]);
  } finally {
    clearTimeout(timer);
    caller?.removeEventListener('abort', cancel!);
  }
}

const MAX_JSON_DEPTH = 64;
const MAX_JSON_NODES = 16_384;

// Untrusted JSON.parse cannot be preempted on the main thread, so it runs in a terminable worker.
const JSON_PARSE_WORKER = `
const { parentPort } = require('node:worker_threads');
function withinLimits(value, maxDepth, maxNodes) {
  const stack = [{ value, depth: 0 }];
  let nodes = 0;
  while (stack.length > 0) {
    const entry = stack.pop();
    if (++nodes > maxNodes || entry.depth > maxDepth) return false;
    if (Array.isArray(entry.value)) {
      for (const item of entry.value) stack.push({ value: item, depth: entry.depth + 1 });
    } else if (entry.value !== null && typeof entry.value === 'object') {
      for (const item of Object.values(entry.value)) stack.push({ value: item, depth: entry.depth + 1 });
    }
  }
  return true;
}
parentPort.once('message', request => {
  try {
    if (request === null || typeof request !== 'object' || !Array.isArray(request.texts)) throw new Error('shape');
    const values = request.texts.map(text => {
      if (typeof text !== 'string') return null;
      try {
        const value = JSON.parse(text);
        return withinLimits(value, request.maxDepth, request.maxNodes) ? value : null;
      } catch {
        return null;
      }
    });
    parentPort.postMessage({ ok: true, values });
  } catch {
    parentPort.postMessage({ ok: false });
  }
});
`;

export async function parseSemanticJsonValues(
  texts: readonly string[],
  signal: AbortSignal,
  source: string,
): Promise<unknown[]> {
  if (signal.aborted) throw new Error(`${source} request timeout`);
  const worker = new Worker(JSON_PARSE_WORKER, { eval: true, execArgv: [] });
  return await new Promise<unknown[]>((resolve, reject) => {
    let settled = false;
    const cleanup = (): void => {
      signal.removeEventListener('abort', onAbort);
      void worker.terminate().catch(() => {});
    };
    const fail = (message: string): void => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error(`${source} ${message}`));
    };
    const onAbort = (): void => fail('request timeout');
    signal.addEventListener('abort', onAbort, { once: true });
    worker.once('message', (raw: unknown) => {
      if (settled) return;
      const result = raw as { ok?: unknown; values?: unknown } | null;
      if (result === null || typeof result !== 'object' || result.ok !== true ||
          !Array.isArray(result.values) || result.values.length !== texts.length) {
        fail('JSON parse failed');
        return;
      }
      settled = true;
      cleanup();
      resolve(result.values);
    });
    worker.once('error', () => fail('JSON parse worker failed'));
    worker.once('exit', () => fail('JSON parse worker stopped'));
    worker.postMessage({ texts: [...texts], maxDepth: MAX_JSON_DEPTH, maxNodes: MAX_JSON_NODES });
  });
}
