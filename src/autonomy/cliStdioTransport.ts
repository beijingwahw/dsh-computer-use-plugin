// One-shot, no-shell CLI transport with an explicitly injected child-process
// port. It never inherits credentials, retries, restarts, queues concurrent
// calls, or exposes raw stdout/stderr in summaries.
import { canonicalDigest as digest } from '../contentDigest';
import { boundedInteger as boundedCount, safeCount } from '../dialects/numbers';
import { isPlainRecord as isRecord } from '../dialects/recordShape';
import { createHash } from 'node:crypto';
import type {
  CliTransportPort,
  CliTransportReasonCode,
  CliTransportRequest,
  CliTransportResult,
} from './cliInvocationAdapter';

export type CliStdioTransportState = 'disabled' | 'idle' | 'busy' | 'failed' | 'closed';

export interface CliStdioLaunchInput {
  executable: string;
  argv: string[];
  cwd?: string;
}

export interface CliStdioChildStdin {
  write(data: string): unknown;
  end(): unknown;
  on(event: 'error', callback: (error: Error) => void): unknown;
}

export interface CliStdioChildStdout {
  on(event: 'data', callback: (chunk: Buffer | string) => void): unknown;
}

export interface CliStdioChild {
  pid?: number;
  stdin: CliStdioChildStdin;
  stdout: CliStdioChildStdout;
  stderr: CliStdioChildStdout;
  once(event: 'error', callback: (error: Error) => void): unknown;
  once(event: 'exit', callback: (code: number | null, signal: string | null) => void): unknown;
  kill(signal?: NodeJS.Signals): unknown;
}

export interface CliStdioSpawnOptions {
  shell: false;
  windowsHide: true;
  stdio: ['pipe', 'pipe', 'pipe'];
  env: Readonly<Record<string, string>>;
  cwd?: string;
}

export type CliStdioSpawn = (
  executable: string,
  argv: readonly string[],
  options: CliStdioSpawnOptions,
) => CliStdioChild;

export interface CliStdioTransportOptions {
  enabled?: boolean;
  allowedLaunches: CliStdioLaunchInput[];
  spawn?: CliStdioSpawn;
  now?: () => number;
  timeoutMs?: number;
  maxStdoutBytes?: number;
  maxStderrBytes?: number;
}

export interface CliStdioTransportSnapshot {
  version: 1;
  secretSafe: true;
  authority: 'transport-observation-only';
  enabled: boolean;
  state: CliStdioTransportState;
  closed: boolean;
  childPid: number | null;
  allowedLaunchDigests: string[];
  limits: { timeoutMs: number; maxStdoutBytes: number; maxStderrBytes: number };
  counts: {
    invocations: number;
    spawns: number;
    returned: number;
    failed: number;
    unknown: number;
    timeouts: number;
    outputLimits: number;
    processExits: number;
    stdoutBytes: number;
    stderrBytes: number;
  };
  digest: string;
}

const CONTROL_RE = /[\u0000-\u001f\u007f]/;
const SHELL_COMMANDS = new Set([
  'cmd.exe', 'command.com', 'powershell.exe', 'powershell', 'pwsh.exe', 'pwsh',
  'sh', 'bash', 'zsh', 'fish', 'cmd', 'ps',
]);
const MAX_LAUNCHES = 128;
const MAX_ARGS = 64;
const MAX_COMMAND_CHARS = 1_024;
const MAX_ARGUMENT_CHARS = 4_096;

function commandBasename(command: string): string {
  const normalized = command.replace(/\\/g, '/');
  return normalized.slice(normalized.lastIndexOf('/') + 1).toLowerCase();
}

function validPath(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_COMMAND_CHARS
    && value === value.trim() && !CONTROL_RE.test(value);
}

function validLaunch(value: unknown): value is CliStdioLaunchInput {
  if (!isRecord(value) || !Object.hasOwn(value, 'executable') || !Object.hasOwn(value, 'argv')
      || Object.keys(value).some(key => key !== 'executable' && key !== 'argv' && key !== 'cwd')) return false;
  if (!validPath(value.executable) || SHELL_COMMANDS.has(commandBasename(value.executable))
      || !Array.isArray(value.argv) || value.argv.length > MAX_ARGS || Object.keys(value.argv).length !== value.argv.length
      || !value.argv.every(arg => typeof arg === 'string' && arg.length <= MAX_ARGUMENT_CHARS && !CONTROL_RE.test(arg))
      || (value.cwd !== undefined && !validPath(value.cwd))) return false;
  return true;
}

function sameLaunch(left: CliStdioLaunchInput, right: CliStdioLaunchInput): boolean {
  return left.executable === right.executable && left.argv.length === right.argv.length
    && left.argv.every((arg, index) => arg === right.argv[index]) && left.cwd === right.cwd;
}

function syntheticResult(reasonCode: CliTransportReasonCode, now: number): CliTransportResult {
  const resultDigest = digest({ synthetic: true, reasonCode });
  return {
    status: reasonCode === 'returned' ? 'returned'
      : reasonCode === 'tool-failed' || reasonCode === 'rejected-before-dispatch' ? 'failed' : 'unknown',
    reasonCode,
    exitCode: null,
    signal: null,
    stdoutDigest: null,
    stdoutBytes: 0,
    stderrDigest: null,
    stderrBytes: 0,
    resultDigest,
    resultBytes: 0,
    revision: resultDigest,
    observedAt: safeCount(now) ? now : 0,
    evidenceRefs: [],
  };
}

export class CliStdioTransport implements CliTransportPort {
  private readonly enabled: boolean;
  private readonly allowedLaunches: CliStdioLaunchInput[];
  private readonly allowedLaunchDigests: string[];
  private readonly spawn: CliStdioSpawn | undefined;
  private readonly now: () => number;
  private readonly timeoutMs: number;
  private readonly maxStdoutBytes: number;
  private readonly maxStderrBytes: number;
  private state: CliStdioTransportState;
  private closed = false;
  private childPid: number | null = null;
  private readonly counts = {
    invocations: 0,
    spawns: 0,
    returned: 0,
    failed: 0,
    unknown: 0,
    timeouts: 0,
    outputLimits: 0,
    processExits: 0,
    stdoutBytes: 0,
    stderrBytes: 0,
  };

  constructor(options: CliStdioTransportOptions) {
    if (!isRecord(options) || !Array.isArray(options.allowedLaunches)
        || options.allowedLaunches.length === 0 || options.allowedLaunches.length > MAX_LAUNCHES
        || Object.keys(options.allowedLaunches).length !== options.allowedLaunches.length
        || !options.allowedLaunches.every(validLaunch)
        || (options.enabled !== undefined && typeof options.enabled !== 'boolean')
        || (options.spawn !== undefined && typeof options.spawn !== 'function')
        || (options.now !== undefined && typeof options.now !== 'function')) {
      throw new TypeError('invalid CLI stdio transport options');
    }
    this.enabled = options.enabled === true;
    this.allowedLaunches = options.allowedLaunches.map(item => ({
      executable: item.executable,
      argv: [...item.argv],
      ...(item.cwd === undefined ? {} : { cwd: item.cwd }),
    }));
    this.allowedLaunchDigests = this.allowedLaunches.map(item => digest(item)).sort();
    this.spawn = options.spawn;
    this.now = options.now ?? (() => 0);
    this.timeoutMs = boundedCount(options.timeoutMs, 5_000, 1, 60_000);
    this.maxStdoutBytes = boundedCount(options.maxStdoutBytes, 1_048_576, 1, 8_388_608);
    this.maxStderrBytes = boundedCount(options.maxStderrBytes, 1_048_576, 1, 8_388_608);
    this.state = this.enabled ? 'idle' : 'disabled';
  }

  async invoke(request: CliTransportRequest): Promise<CliTransportResult> {
    this.counts.invocations += 1;
    if (!this.enabled || this.closed || this.state !== 'idle' || this.spawn === undefined) {
      return syntheticResult('rejected-before-dispatch', this.now());
    }
    const signal = request?.signal;
    if (!isRecord(request) || typeof request.invocationId !== 'string' || !/^cli-[0-9a-f]{64}$/.test(request.invocationId)
        || typeof request.toolId !== 'string' || request.toolId.length === 0 || request.toolId.length > 128
        || !validPath(request.executable) || SHELL_COMMANDS.has(commandBasename(request.executable))
        || !Array.isArray(request.argv) || request.argv.length > MAX_ARGS || Object.keys(request.argv).length !== request.argv.length
        || !request.argv.every(arg => typeof arg === 'string' && arg.length <= MAX_ARGUMENT_CHARS && !CONTROL_RE.test(arg))
        || (request.cwd !== undefined && !validPath(request.cwd))
        || !safeCount(request.timeoutMs) || request.timeoutMs < 1 || request.timeoutMs > 60_000
        || !safeCount(request.maxStdoutBytes) || !safeCount(request.maxStderrBytes)
        || request.maxStdoutBytes < 1 || request.maxStderrBytes < 1
        || request.maxStdoutBytes > 8_388_608 || request.maxStderrBytes > 8_388_608
        || signal === null || typeof signal !== 'object' || typeof signal.aborted !== 'boolean'
        || typeof signal.addEventListener !== 'function' || typeof signal.removeEventListener !== 'function'
        || signal.aborted) {
      return syntheticResult('rejected-before-dispatch', this.now());
    }
    const launch: CliStdioLaunchInput = {
      executable: request.executable,
      argv: [...request.argv],
      ...(request.cwd === undefined ? {} : { cwd: request.cwd }),
    };
    if (!this.allowedLaunches.some(allowed => sameLaunch(allowed, launch))) {
      return syntheticResult('rejected-before-dispatch', this.now());
    }

    this.state = 'busy';
    let child: CliStdioChild | null = null;
    let settled = false;
    let outputLimit = false;
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let stdoutDigest: string | null = null;
    let stderrDigest: string | null = null;
    const stdoutHash = createHash('sha256');
    const stderrHash = createHash('sha256');
    let resolveResult: ((value: CliTransportResult) => void) | null = null;
    const resultPromise = new Promise<CliTransportResult>(resolve => { resolveResult = resolve; });

    const finish = (reasonCode: CliTransportReasonCode, exitCode: number | null, processSignal: string | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { signal.removeEventListener('abort', onAbort); } catch { /* best-effort listener cleanup */ }
      if (stdoutBytes > 0) stdoutDigest = stdoutHash.digest('hex');
      if (stderrBytes > 0) stderrDigest = stderrHash.digest('hex');
      const resultDigest = digest({
        reasonCode,
        exitCode,
        signal: processSignal,
        stdoutDigest,
        stdoutBytes,
        stderrDigest,
        stderrBytes,
      });
      const status: CliTransportResult['status'] = reasonCode === 'returned' ? 'returned'
        : reasonCode === 'tool-failed' || reasonCode === 'rejected-before-dispatch' ? 'failed' : 'unknown';
      if (status === 'returned') this.counts.returned += 1;
      else if (status === 'failed') this.counts.failed += 1;
      else this.counts.unknown += 1;
      this.state = 'idle';
      resolveResult?.({
        status,
        reasonCode,
        exitCode,
        signal: processSignal,
        stdoutDigest,
        stdoutBytes,
        stderrDigest,
        stderrBytes,
        resultDigest,
        resultBytes: stdoutBytes + stderrBytes,
        revision: resultDigest,
        observedAt: safeCount(this.now()) ? this.now() : 0,
        evidenceRefs: [],
      });
    };

    const kill = (): void => {
      if (child === null) return;
      try { child.kill('SIGKILL'); } catch { /* best-effort process cleanup */ }
    };
    const onAbort = (): void => {
      if (!settled) {
        kill();
        finish('dispatch-unknown', null, null);
      }
    };
    const timer = setTimeout(() => {
      if (settled) return;
      this.counts.timeouts += 1;
      kill();
      finish('timeout', null, null);
    }, Math.min(request.timeoutMs, this.timeoutMs));

    try {
      signal.addEventListener('abort', onAbort, { once: true });
    } catch {
      this.state = 'idle';
      return syntheticResult('rejected-before-dispatch', this.now());
    }

    try {
      child = this.spawn(launch.executable, [...launch.argv], {
        shell: false,
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
        env: {},
        ...(launch.cwd === undefined ? {} : { cwd: launch.cwd }),
      });
      this.childPid = child.pid ?? null;
      this.counts.spawns += 1;
      child.stdin.end();
      child.stdout.on('data', chunk => {
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        if (settled) return;
        const remaining = Math.max(0, request.maxStdoutBytes - stdoutBytes);
        const accepted = buffer.subarray(0, remaining);
        if (accepted.length > 0) {
          stdoutHash.update(accepted);
          stdoutBytes += accepted.length;
          this.counts.stdoutBytes += accepted.length;
        }
        if (buffer.length > remaining) {
          outputLimit = true;
          this.counts.outputLimits += 1;
          kill();
          finish('transport-error', null, null);
        }
      });
      child.stderr.on('data', chunk => {
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        if (settled) return;
        const remaining = Math.max(0, request.maxStderrBytes - stderrBytes);
        const accepted = buffer.subarray(0, remaining);
        if (accepted.length > 0) {
          stderrHash.update(accepted);
          stderrBytes += accepted.length;
          this.counts.stderrBytes += accepted.length;
        }
        if (buffer.length > remaining) {
          outputLimit = true;
          this.counts.outputLimits += 1;
          kill();
          finish('transport-error', null, null);
        }
      });
      child.once('error', () => {
        if (!settled) finish('transport-error', null, null);
      });
      child.once('exit', (code, processSignal) => {
        this.counts.processExits += 1;
        if (settled) return;
        if (outputLimit) return;
        if (processSignal !== null) finish('dispatch-unknown', code, processSignal);
        else if (code === 0) finish('returned', 0, null);
        else finish('tool-failed', code, null);
      });
    } catch {
      finish('rejected-before-dispatch', null, null);
    }

    const result = await resultPromise;
    this.childPid = null;
    return result;
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.state = 'closed';
  }

  snapshot(): CliStdioTransportSnapshot {
    const body = {
      version: 1 as const,
      secretSafe: true as const,
      authority: 'transport-observation-only' as const,
      enabled: this.enabled,
      state: this.state,
      closed: this.closed,
      childPid: this.childPid,
      allowedLaunchDigests: [...this.allowedLaunchDigests],
      limits: {
        timeoutMs: this.timeoutMs,
        maxStdoutBytes: this.maxStdoutBytes,
        maxStderrBytes: this.maxStderrBytes,
      },
      counts: { ...this.counts },
    };
    return { ...body, digest: digest(body) };
  }
}
