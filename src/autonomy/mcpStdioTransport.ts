// MCP stdio transport with an explicitly injected child-process port. It never
// selects a shell, inherits credentials, restarts a failed server, retries a
// dispatched tool call, or exposes raw protocol/stderr text in summaries.
import { canonicalDigest as digest } from '../contentDigest';
import { boundedInteger as boundedCount, safeCount } from '../dialects/numbers';
import { isPlainRecord as isRecord } from '../dialects/recordShape';
import { isUtf8 } from 'node:buffer';
import { canonicalJson } from '../dialects/canonical';
import type {
  McpTransportPort,
  McpTransportReasonCode,
  McpTransportRequest,
  McpTransportResult,
} from './mcpInvocationAdapter';

export type McpStdioTransportState = 'disabled' | 'idle' | 'starting' | 'ready' | 'busy' | 'failed' | 'closed';
export type McpStdioFailureCode =
  | 'rejected-before-dispatch' | 'tool-failed' | 'dispatch-unknown' | 'timeout' | 'transport-error' | 'malformed-result';

export interface McpStdioLaunchInput {
  command: string;
  args: string[];
}

export interface McpStdioChildStdin {
  write(data: string): unknown;
  end(): unknown;
  on(event: 'error', callback: (error: Error) => void): unknown;
}

export interface McpStdioChildStdout {
  on(event: 'data', callback: (chunk: Buffer | string) => void): unknown;
}

export interface McpStdioChild {
  pid?: number;
  stdin: McpStdioChildStdin;
  stdout: McpStdioChildStdout;
  stderr: McpStdioChildStdout;
  once(event: 'error', callback: (error: Error) => void): unknown;
  once(event: 'exit', callback: (code: number | null, signal: string | null) => void): unknown;
  kill(signal?: NodeJS.Signals): unknown;
}

export interface McpStdioSpawnOptions {
  shell: false;
  windowsHide: true;
  stdio: ['pipe', 'pipe', 'pipe'];
  env: Readonly<Record<string, string>>;
}

export type McpStdioSpawn = (
  command: string,
  args: readonly string[],
  options: McpStdioSpawnOptions,
) => McpStdioChild;

export interface McpStdioTransportOptions {
  enabled?: boolean;
  serverId: string;
  launch: McpStdioLaunchInput;
  allowedLaunches: McpStdioLaunchInput[];
  spawn?: McpStdioSpawn;
  now?: () => number;
  timeoutMs?: number;
  initializeTimeoutMs?: number;
  maxMessageBytes?: number;
  clientInfo?: { name: string; version: string };
  protocolVersion?: string;
}

export interface McpStdioTransportSnapshot {
  version: 1;
  secretSafe: true;
  authority: 'transport-observation-only';
  serverId: string;
  launchDigest: string;
  state: McpStdioTransportState;
  enabled: boolean;
  initialized: boolean;
  closed: boolean;
  childPid: number | null;
  protocolVersion: string | null;
  serverInfoDigest: string | null;
  failureCode: McpStdioFailureCode | null;
  limits: {
    timeoutMs: number;
    initializeTimeoutMs: number;
    maxMessageBytes: number;
  };
  counts: {
    spawns: number;
    initializations: number;
    toolCalls: number;
    timeouts: number;
    protocolErrors: number;
    processExits: number;
    stderrBytes: number;
  };
  digest: string;
}

interface PendingRequest {
  id: number;
  kind: 'initialize' | 'tool-call';
  resolve(value: unknown): void;
  reject(error: Error): void;
  timer: ReturnType<typeof setTimeout>;
}

class McpStdioFailure extends Error {
  readonly code: McpStdioFailureCode;

  constructor(code: McpStdioFailureCode) {
    super(code);
    this.name = 'McpStdioFailure';
    this.code = code;
  }
}

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const INVOCATION_ID_RE = /^mcp-[0-9a-f]{64}$/;
const CONTROL_RE = /[\u0000-\u001f\u007f]/;
const SHELL_COMMANDS = new Set([
  'cmd.exe', 'command.com', 'powershell.exe', 'powershell', 'pwsh.exe', 'pwsh',
  'sh', 'bash', 'zsh', 'fish', 'cmd', 'ps',
]);
const DEFAULT_PROTOCOL_VERSION = '2025-06-18';
const DEFAULT_CLIENT_INFO = Object.freeze({ name: 'dsh-computer-use-plugin', version: '1.0.0' });
const MAX_LAUNCHES = 16;
const MAX_ARGS = 32;
const MAX_ARGUMENT_CHARS = 4_096;
const MAX_ARGUMENT_DEPTH = 16;
const MAX_ARGUMENT_ITEMS = 64;
const MAX_COMMAND_CHARS = 1_024;

function validJsonArguments(value: unknown): boolean {
  let items = 0;
  const seen = new WeakSet<object>();
  const walk = (item: unknown, depth: number): boolean => {
    if (depth > MAX_ARGUMENT_DEPTH || ++items > MAX_ARGUMENT_ITEMS) return false;
    if (item === null || typeof item === 'boolean') return true;
    if (typeof item === 'string') return item.length <= MAX_ARGUMENT_CHARS;
    if (typeof item === 'number') return Number.isFinite(item);
    if (typeof item !== 'object' || seen.has(item)) return false;
    seen.add(item);
    try {
      if (Array.isArray(item)) {
        if (Object.keys(item).length !== item.length) return false;
        for (let index = 0; index < item.length; index += 1) {
          if (!Object.hasOwn(item, index) || !walk(item[index], depth + 1)) return false;
        }
        return true;
      }
      if (!isRecord(item)) return false;
      for (const key of Object.keys(item)) {
        if (!walk(item[key], depth + 1)) return false;
      }
      return true;
    } finally {
      seen.delete(item);
    }
  };
  return isRecord(value) && walk(value, 0);
}

function commandBasename(command: string): string {
  const normalized = command.replace(/\\/g, '/');
  return normalized.slice(normalized.lastIndexOf('/') + 1).toLowerCase();
}

function validLaunch(value: unknown): value is McpStdioLaunchInput {
  if (!isRecord(value) || !Object.hasOwn(value, 'command') || !Object.hasOwn(value, 'args')
      || Object.keys(value).length !== 2 || typeof value.command !== 'string' || !Array.isArray(value.args)
      || value.args.length > MAX_ARGS || Object.keys(value.args).length !== value.args.length) return false;
  const command = value.command.trim();
  if (command === '' || command.length > MAX_COMMAND_CHARS || command !== value.command
      || CONTROL_RE.test(command) || SHELL_COMMANDS.has(commandBasename(command))) return false;
  for (let index = 0; index < value.args.length; index += 1) {
    const arg = value.args[index];
    if (typeof arg !== 'string' || arg.length > MAX_ARGUMENT_CHARS || CONTROL_RE.test(arg)) return false;
  }
  return true;
}

function sameLaunch(left: McpStdioLaunchInput, right: McpStdioLaunchInput): boolean {
  return left.command === right.command && left.args.length === right.args.length
    && left.args.every((arg, index) => arg === right.args[index]);
}

function validClientInfo(value: unknown): value is { name: string; version: string } {
  return isRecord(value) && Object.keys(value).length === 2 && typeof value.name === 'string'
    && value.name.length > 0 && value.name.length <= 128 && !CONTROL_RE.test(value.name)
    && typeof value.version === 'string' && value.version.length > 0
    && value.version.length <= 64 && !CONTROL_RE.test(value.version);
}

function validJsonRpcEnvelope(value: unknown): value is Record<string, unknown> {
  if (!isRecord(value) || value.jsonrpc !== '2.0') return false;
  const allowed = new Set(['jsonrpc', 'id', 'method', 'params', 'result', 'error']);
  if (Object.keys(value).some(key => !allowed.has(key))) return false;
  const hasMethod = value.method !== undefined;
  const hasResult = value.result !== undefined;
  const hasError = value.error !== undefined;
  if (hasMethod && (hasResult || hasError)) return false;
  if (!hasMethod && hasResult === hasError) return false;
  if (value.id !== undefined && typeof value.id !== 'number' && typeof value.id !== 'string' && value.id !== null) return false;
  if (hasMethod && (typeof value.method !== 'string' || value.method.length === 0
      || value.method.length > 128 || CONTROL_RE.test(value.method))) return false;
  return true;
}

function syntheticResult(code: McpStdioFailureCode, now: number, invocationId: string): McpTransportResult {
  const summaryDigest = digest({ synthetic: true, code, invocationId });
  return {
    status: code === 'rejected-before-dispatch' || code === 'tool-failed' ? 'failed' : 'unknown',
    resultDigest: summaryDigest,
    resultBytes: 0,
    revision: summaryDigest,
    observedAt: safeCount(now) ? now : 0,
    evidenceRefs: [],
    reasonCode: code,
  };
}

export class McpStdioTransport implements McpTransportPort {
  private readonly enabled: boolean;
  private readonly serverId: string;
  private readonly launch: McpStdioLaunchInput;
  private readonly launchDigest: string;
  private readonly spawn: McpStdioSpawn | undefined;
  private readonly now: () => number;
  private readonly timeoutMs: number;
  private readonly initializeTimeoutMs: number;
  private readonly maxMessageBytes: number;
  private readonly clientInfo: { name: string; version: string };
  private readonly protocolVersion: string;
  private child: McpStdioChild | null = null;
  private childPid: number | null = null;
  private state: McpStdioTransportState;
  private initialized = false;
  private closed = false;
  private negotiatedProtocolVersion: string | null = null;
  private serverInfoDigest: string | null = null;
  private failureCode: McpStdioFailureCode | null = null;
  private stdoutBuffer = Buffer.alloc(0);
  private readonly pending = new Map<number, PendingRequest>();
  private nextRequestId = 1;
  private readonly counts = {
    spawns: 0,
    initializations: 0,
    toolCalls: 0,
    timeouts: 0,
    protocolErrors: 0,
    processExits: 0,
    stderrBytes: 0,
  };

  constructor(options: McpStdioTransportOptions) {
    if (!isRecord(options) || typeof options.serverId !== 'string' || !ID_RE.test(options.serverId)
        || !validLaunch(options.launch) || !Array.isArray(options.allowedLaunches)
        || options.allowedLaunches.length === 0 || options.allowedLaunches.length > MAX_LAUNCHES
        || Object.keys(options.allowedLaunches).length !== options.allowedLaunches.length
        || !options.allowedLaunches.every(validLaunch)
        || !options.allowedLaunches.some(allowed => sameLaunch(allowed, options.launch))
        || (options.clientInfo !== undefined && !validClientInfo(options.clientInfo))
        || (options.protocolVersion !== undefined && (typeof options.protocolVersion !== 'string'
          || options.protocolVersion.length === 0 || options.protocolVersion.length > 64
          || CONTROL_RE.test(options.protocolVersion)))
        || (options.enabled !== undefined && typeof options.enabled !== 'boolean')
        || (options.spawn !== undefined && typeof options.spawn !== 'function')
        || (options.now !== undefined && typeof options.now !== 'function')) {
      throw new TypeError('invalid MCP stdio transport options');
    }
    this.enabled = options.enabled === true;
    this.serverId = options.serverId;
    this.launch = { command: options.launch.command, args: [...options.launch.args] };
    this.launchDigest = digest(this.launch);
    this.spawn = options.spawn;
    this.now = options.now ?? (() => 0);
    this.timeoutMs = boundedCount(options.timeoutMs, 5_000, 1, 60_000);
    this.initializeTimeoutMs = boundedCount(options.initializeTimeoutMs, 5_000, 1, 60_000);
    this.maxMessageBytes = boundedCount(options.maxMessageBytes, 1_048_576, 1_024, 8_388_608);
    this.clientInfo = options.clientInfo === undefined
      ? { ...DEFAULT_CLIENT_INFO } : { name: options.clientInfo.name, version: options.clientInfo.version };
    this.protocolVersion = options.protocolVersion ?? DEFAULT_PROTOCOL_VERSION;
    this.state = this.enabled ? 'idle' : 'disabled';
  }

  async invoke(request: McpTransportRequest): Promise<McpTransportResult> {
    const invocationId = isRecord(request) && typeof request.invocationId === 'string'
      ? request.invocationId : `mcp-${'0'.repeat(64)}`;
    const reject = (code: McpStdioFailureCode = 'rejected-before-dispatch') => syntheticResult(code, this.now(), invocationId);
    if (!this.enabled || this.unavailable()) return reject();
    if (this.state === 'starting' || this.state === 'busy' || this.pending.size > 0) return reject();
    const signal = request?.signal;
    if (!isRecord(request) || typeof request.invocationId !== 'string' || !INVOCATION_ID_RE.test(request.invocationId)
        || request.serverId !== this.serverId || typeof request.toolId !== 'string' || !ID_RE.test(request.toolId)
        || !validJsonArguments(request.arguments) || signal === null || typeof signal !== 'object'
        || typeof signal.aborted !== 'boolean' || typeof signal.addEventListener !== 'function'
        || typeof signal.removeEventListener !== 'function' || signal.aborted) return reject();
    try {
      const serializedArguments = canonicalJson(request.arguments);
      if (Buffer.byteLength(serializedArguments, 'utf8') > this.maxMessageBytes) return reject();
    } catch {
      return reject();
    }
    this.state = 'starting';
    let toolCallSent = false;
    const onAbort = () => {
      if (this.state === 'starting' || this.state === 'busy') {
        this.fail(toolCallSent ? 'dispatch-unknown' : 'rejected-before-dispatch');
      }
    };
    try {
      request.signal.addEventListener('abort', onAbort, { once: true });
    } catch {
      this.state = this.child === null ? 'idle' : 'ready';
      return reject();
    }
    try {
      if (this.child === null) this.startChild();
      if (!this.initialized) await this.initialize();
      if (this.unavailable()) return reject(toolCallSent ? this.failureCode ?? 'dispatch-unknown' : 'rejected-before-dispatch');
      this.state = 'busy';
      toolCallSent = true;
      this.counts.toolCalls += 1;
      const response = await this.sendRequest('tools/call', {
        name: request.toolId,
        arguments: request.arguments,
      }, this.timeoutMs, 'tool-call');
      if (this.unavailable()) return reject(this.failureCode ?? 'dispatch-unknown');
      const result = this.normalizeToolResult(response);
      this.state = 'ready';
      return result;
    } catch (error) {
      const code = error instanceof McpStdioFailure ? error.code : 'transport-error';
      if (code === 'tool-failed' && toolCallSent && !this.unavailable()) {
        this.state = 'ready';
        return syntheticResult('tool-failed', this.now(), request.invocationId);
      }
      if (code !== 'rejected-before-dispatch') this.fail(code);
      const failure = this.unavailable() ? this.failureCode ?? code : code;
      return syntheticResult(toolCallSent ? failure : 'rejected-before-dispatch', this.now(), request.invocationId);
    } finally {
      try { request.signal.removeEventListener('abort', onAbort); } catch { /* best-effort listener cleanup */ }
      if (this.state === 'starting') this.state = this.child === null ? 'idle' : 'ready';
    }
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.state = 'closed';
    this.rejectPending(new McpStdioFailure('dispatch-unknown'));
    const child = this.child;
    this.child = null;
    this.childPid = null;
    this.stdoutBuffer = Buffer.alloc(0);
    if (child === null) return;
    try { child.stdin.end(); } catch { /* best-effort close */ }
    try { child.kill('SIGKILL'); } catch { /* best-effort close */ }
  }

  snapshot(): McpStdioTransportSnapshot {
    const body = {
      version: 1 as const,
      secretSafe: true as const,
      authority: 'transport-observation-only' as const,
      serverId: this.serverId,
      launchDigest: this.launchDigest,
      state: this.state,
      enabled: this.enabled,
      initialized: this.initialized,
      closed: this.closed,
      childPid: this.childPid,
      protocolVersion: this.negotiatedProtocolVersion,
      serverInfoDigest: this.serverInfoDigest,
      failureCode: this.failureCode,
      limits: {
        timeoutMs: this.timeoutMs,
        initializeTimeoutMs: this.initializeTimeoutMs,
        maxMessageBytes: this.maxMessageBytes,
      },
      counts: { ...this.counts },
    };
    return { ...body, digest: digest(body) };
  }

  private startChild(): void {
    if (this.spawn === undefined) throw new McpStdioFailure('rejected-before-dispatch');
    let spawned: McpStdioChild | null = null;
    try {
      spawned = this.spawn(this.launch.command, [...this.launch.args], {
        shell: false,
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
        env: {},
      });
      this.child = spawned;
      this.childPid = spawned.pid ?? null;
      this.counts.spawns += 1;
      spawned.stdout.on('data', chunk => this.onStdout(chunk));
      spawned.stderr.on('data', chunk => this.onStderr(chunk));
      spawned.stdin.on('error', () => this.fail('transport-error'));
      spawned.once('error', () => this.fail('transport-error'));
      spawned.once('exit', () => {
        this.counts.processExits += 1;
        this.fail('dispatch-unknown');
      });
    } catch (error) {
      this.child = null;
      this.childPid = null;
      if (spawned !== null) {
        try { spawned.stdin.end(); } catch { /* best-effort cleanup */ }
        try { spawned.kill('SIGKILL'); } catch { /* best-effort cleanup */ }
      }
      throw error instanceof McpStdioFailure ? error : new McpStdioFailure('transport-error');
    }
  }

  private async initialize(): Promise<void> {
    this.counts.initializations += 1;
    const response = await this.sendRequest('initialize', {
      protocolVersion: this.protocolVersion,
      capabilities: {},
      clientInfo: this.clientInfo,
    }, this.initializeTimeoutMs, 'initialize');
    if (!isRecord(response) || typeof response.protocolVersion !== 'string'
        || response.protocolVersion.length === 0 || response.protocolVersion.length > 64
        || CONTROL_RE.test(response.protocolVersion) || !isRecord(response.capabilities)
        || !isRecord(response.serverInfo) || typeof response.serverInfo.name !== 'string'
        || response.serverInfo.name.length === 0 || response.serverInfo.name.length > 128
        || CONTROL_RE.test(response.serverInfo.name) || typeof response.serverInfo.version !== 'string'
        || response.serverInfo.version.length === 0 || response.serverInfo.version.length > 64
        || CONTROL_RE.test(response.serverInfo.version)) {
      throw new McpStdioFailure('malformed-result');
    }
    this.negotiatedProtocolVersion = response.protocolVersion;
    this.serverInfoDigest = digest(response.serverInfo);
    this.initialized = true;
    this.sendNotification('notifications/initialized');
  }

  private normalizeToolResult(response: unknown): McpTransportResult {
    if (!isRecord(response) || !Array.isArray(response.content)
        || !response.content.every(item => isRecord(item) && typeof item.type === 'string'
          && item.type.length > 0 && item.type.length <= 64 && !CONTROL_RE.test(item.type))
        || (response.isError !== undefined && typeof response.isError !== 'boolean')) {
      throw new McpStdioFailure('malformed-result');
    }
    const resultDigest = digest(response);
    return {
      status: response.isError === true ? 'failed' : 'returned',
      resultDigest,
      resultBytes: Buffer.byteLength(canonicalJson(response), 'utf8'),
      revision: resultDigest,
      observedAt: this.now(),
      evidenceRefs: [],
      reasonCode: response.isError === true ? 'tool-failed' : 'returned',
    };
  }

  private sendRequest(
    method: string,
    params: unknown,
    timeoutMs: number,
    kind: PendingRequest['kind'],
  ): Promise<unknown> {
    const id = this.nextRequestId++;
    const message = { jsonrpc: '2.0', id, method, params };
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.counts.timeouts += 1;
        this.fail('timeout');
      }, timeoutMs);
      this.pending.set(id, { id, kind, resolve, reject, timer });
      try {
        this.writeMessage(message);
      } catch (error) {
        const pending = this.pending.get(id);
        if (pending !== undefined) {
          clearTimeout(pending.timer);
          this.pending.delete(id);
        }
        reject(error instanceof McpStdioFailure ? error : new McpStdioFailure('transport-error'));
      }
    });
  }

  private sendNotification(method: string): void {
    this.writeMessage({ jsonrpc: '2.0', method });
  }

  private writeMessage(message: unknown): void {
    if (this.child === null || this.closed) throw new McpStdioFailure('transport-error');
    let line: string;
    try {
      line = canonicalJson(message);
    } catch {
      throw new McpStdioFailure('malformed-result');
    }
    if (Buffer.byteLength(line, 'utf8') > this.maxMessageBytes) throw new McpStdioFailure('malformed-result');
    try {
      this.child.stdin.write(`${line}\n`);
    } catch {
      throw new McpStdioFailure('transport-error');
    }
  }

  private onStdout(chunk: Buffer | string): void {
    if (this.closed || this.state === 'failed') return;
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, 'utf8');
    this.stdoutBuffer = Buffer.concat([this.stdoutBuffer, bytes]);
    for (;;) {
      const newline = this.stdoutBuffer.indexOf(0x0a);
      if (newline < 0) {
        if (this.stdoutBuffer.length > this.maxMessageBytes) this.fail('malformed-result');
        return;
      }
      let line = this.stdoutBuffer.subarray(0, newline);
      this.stdoutBuffer = this.stdoutBuffer.subarray(newline + 1);
      if (line.length > 0 && line[line.length - 1] === 0x0d) line = line.subarray(0, line.length - 1);
      if (line.length === 0) continue;
      if (line.length > this.maxMessageBytes || !isUtf8(line)) {
        this.fail('malformed-result');
        return;
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(line.toString('utf8'));
      } catch {
        this.fail('malformed-result');
        return;
      }
      this.onMessage(parsed);
      if (this.unavailable()) return;
    }
  }

  private onStderr(chunk: Buffer | string): void {
    const bytes = Buffer.isBuffer(chunk) ? chunk.length : Buffer.byteLength(chunk, 'utf8');
    this.counts.stderrBytes = Math.min(Number.MAX_SAFE_INTEGER, this.counts.stderrBytes + bytes);
  }

  private onMessage(message: unknown): void {
    if (!validJsonRpcEnvelope(message)) {
      this.fail('malformed-result');
      return;
    }
    if (typeof message.method === 'string') {
      if (message.id !== undefined) this.fail('malformed-result');
      return;
    }
    if (typeof message.id !== 'number' && typeof message.id !== 'string') {
      this.fail('malformed-result');
      return;
    }
    if (typeof message.id === 'string' && !/^(0|[1-9]\d*)$/.test(message.id)) {
      this.fail('malformed-result');
      return;
    }
    const id = typeof message.id === 'number' ? message.id : Number(message.id);
    if (!Number.isSafeInteger(id)) {
      this.fail('malformed-result');
      return;
    }
    const pending = this.pending.get(id);
    if (pending === undefined) {
      this.fail('malformed-result');
      return;
    }
    clearTimeout(pending.timer);
    this.pending.delete(id);
    if (message.error !== undefined) {
      pending.reject(new McpStdioFailure(pending.kind === 'tool-call' ? 'tool-failed' : 'transport-error'));
      return;
    }
    pending.resolve(message.result);
  }

  private unavailable(): boolean {
    return this.closed || this.state === 'failed' || this.state === 'closed';
  }

  private fail(code: McpStdioFailureCode): void {
    if (this.unavailable()) return;
    if (code === 'malformed-result') this.counts.protocolErrors += 1;
    this.failureCode = code;
    this.state = 'failed';
    this.rejectPending(new McpStdioFailure(code));
    this.stdoutBuffer = Buffer.alloc(0);
    const child = this.child;
    this.child = null;
    this.childPid = null;
    if (child !== null) {
      try { child.stdin.end(); } catch { /* best-effort close */ }
      try { child.kill('SIGKILL'); } catch { /* best-effort close */ }
    }
  }

  private rejectPending(error: Error): void {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
  }
}
