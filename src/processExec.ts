import { execFile } from 'node:child_process';
import { Buffer } from 'node:buffer';

const DEFAULT_MAX_BUFFER = 1_048_576;
const REAP_GRACE_MS = 250;

export interface ProcessExecOptions {
  readonly timeout: number;
  readonly maxBuffer?: number;
  readonly windowsHide?: boolean;
  readonly killSignal?: NodeJS.Signals;
}

export interface ProcessExecResult {
  readonly stdout: Buffer;
  readonly stderr: Buffer;
}

/**
 * `execFile` settles on child `close`, which also waits for stdio EOF. A
 * descendant inheriting stdout/stderr can therefore keep the callback pending
 * after the direct child is killed. This wrapper keeps native execFile
 * semantics for normal completion and adds an independent hard deadline that
 * kills only the direct child, closes parent-side streams, and never replays.
 */
export function execFileBounded(
  file: string,
  args: readonly string[],
  options: ProcessExecOptions,
): Promise<ProcessExecResult> {
  return new Promise((resolve, reject) => {
    const maxBuffer = options.maxBuffer ?? DEFAULT_MAX_BUFFER;
    let child: ReturnType<typeof execFile> | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let settled = false;
    let stdout = Buffer.alloc(0);
    let stderr = Buffer.alloc(0);

    const collect = (current: Buffer, chunk: unknown): Buffer => {
      if (!Buffer.isBuffer(chunk)) return current;
      const room = Math.max(0, maxBuffer - current.length);
      return room === 0 ? current : Buffer.concat([current, chunk.subarray(0, room)]);
    };
    const destroyStdio = (): void => {
      for (const stream of [child?.stdin, child?.stdout, child?.stderr]) {
        try { stream?.destroy(); } catch { /* best-effort parent-side cleanup */ }
      }
    };
    const finish = (error: Error | null, out: Buffer, err: Buffer): void => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      if (error) {
        Object.assign(error, { stdout: out, stderr: err });
        reject(error);
      } else resolve({ stdout: out, stderr: err });
    };

    try {
      child = execFile(file, [...args], {
        ...(options.windowsHide === undefined ? {} : { windowsHide: options.windowsHide }),
        timeout: options.timeout,
        maxBuffer,
        ...(options.killSignal === undefined ? {} : { killSignal: options.killSignal }),
        encoding: 'buffer',
      }, (error, out, err) => {
        finish(
          error,
          Buffer.isBuffer(out) ? out : Buffer.alloc(0),
          Buffer.isBuffer(err) ? err : Buffer.alloc(0),
        );
      });
    } catch (error) {
      finish(error instanceof Error ? error : new Error(String(error)), stdout, stderr);
      return;
    }
    if (settled) return;
    if (typeof child?.stdout?.on === 'function') child.stdout.on('data', chunk => { stdout = collect(stdout, chunk); });
    if (typeof child?.stderr?.on === 'function') child.stderr.on('data', chunk => { stderr = collect(stderr, chunk); });
    timer = setTimeout(() => {
      if (settled) return;
      try { child?.kill('SIGKILL'); } catch { /* already exited or unreapable */ }
      destroyStdio();
      finish(Object.assign(new Error(`command timed out after ${options.timeout}ms: ${file}`), {
        code: 'ETIMEDOUT',
        killed: true,
        signal: 'SIGKILL',
      }), stdout, stderr);
    }, options.timeout + REAP_GRACE_MS);
  });
}
