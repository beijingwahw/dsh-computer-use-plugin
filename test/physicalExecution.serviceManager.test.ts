// test/physicalExecution.serviceManager.test.ts
// ΝΩ-27 定向单测：优雅关停序列（HTTP /v1/shutdown 优先，信号链兜底）——
//   1. stopChildProcess 编排（导出纯函数）：HTTP ack ⇒ 宽限窗等自退（不发信号）；
//      无 ack ⇒ 既有 SIGTERM→3s→SIGKILL 链（graceMs=0 与旧行为逐字节等价）。
//   2. PhysicalServiceManager.dispose 顺序（白盒：注入 fake 子进程 + mock HTTP
//      管理面）—— dispose 必须先 POST /v1/shutdown（带 X-Cap-Token +
//      X-Request-Id nonce），ack 后宽限窗内等自退、零信号；HTTP 非 2xx 时退化信号链。
//
// Windows 背景：SIGTERM 即 TerminateProcess 硬杀 —— 3s 优雅窗形同虚设，
// HTTP 优雅关停是唯一能兑现 drain（拒新请求 + 排空在途）的通道。
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import childProcess, { type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { createServer, type Server } from 'node:http';
import { syncBuiltinESMExports } from 'node:module';
import { PassThrough } from 'node:stream';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  PhysicalServiceManager,
  SHUTDOWN_GRACE_MS,
  shutdownGraceMsForEnv,
  stopChildProcess,
  type StoppableChild,
} from '../src/physicalExecution/serviceManager.ts';

/** fake 子进程：记录 kill 信号序列，可编程 'exit'（真实 EventEmitter 语义：
 *  无监听时自退事件直接丢失，用来执法 stopChildProcess 必须先注册监听）。 */
class FakeChild extends EventEmitter implements StoppableChild {
  pid: number | undefined = 4242;
  exitCode: number | null = null;
  signalCode: string | null = null;
  readonly kills: string[] = [];

  kill(signal?: string | number): boolean {
    this.kills.push(String(signal ?? 'SIGTERM'));
    return true;
  }
  /** 模拟进程自退（优雅路径） */
  selfExit(): void {
    this.emitExit();
  }
  private emitExit(): void {
    this.exitCode = 0;
    this.emit('exit', 0, null);
  }
}

/** spawn 失败子进程：pid 缺席 ⇒ 关停前置守卫直接返回，不触发 HTTP。 */
class SpawnErrorChild extends EventEmitter {
  pid: number | undefined = undefined;
  exitCode: number | null = null;
  signalCode: string | null = null;
  readonly stdin = new PassThrough();
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();

  kill(_signal?: string | number): boolean { return true; }
}

/** 轮询等待谓词成立（真实 I/O 轮转 —— fetch/HTTP mock 的应答不在微任务里） */
async function waitFor(pred: () => boolean, timeoutMs = 2000, what = 'condition'): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!pred() && Date.now() < deadline) {
    await new Promise<void>(r => setTimeout(r, 10));
  }
  if (!pred()) throw new Error(`waitFor timeout: ${what}`);
}

test('ΝΩ-27 shutdown grace covers Python drain + lifespan budget + margin', () => {
  assert.equal(SHUTDOWN_GRACE_MS, 7_000, '3s drain + 3s lifespan + 1s margin');
});

test('ΝΩ-27 动态宽限窗解析 Python 关停预算方言', () => {
  assert.equal(shutdownGraceMsForEnv({}), 7_000);
  assert.equal(shutdownGraceMsForEnv({ DSH_PHYSICAL_SHUTDOWN_TIMEOUT_S: '5' }), 9_000);
  assert.equal(shutdownGraceMsForEnv({ DSH_PHYSICAL_SHUTDOWN_TIMEOUT_S: ' 0.5 ' }), 4_500);
  assert.equal(shutdownGraceMsForEnv({ DSH_PHYSICAL_SHUTDOWN_TIMEOUT_S: '5e-1' }), 4_500);
  assert.equal(shutdownGraceMsForEnv({ DSH_PHYSICAL_SHUTDOWN_TIMEOUT_S: '1_0' }), 14_000);
  for (const value of ['', '0', '-1', 'nan', 'inf', 'not-a-number', '0x10']) {
    assert.equal(
      shutdownGraceMsForEnv({ DSH_PHYSICAL_SHUTDOWN_TIMEOUT_S: value }),
      7_000,
      `非法预算 ${JSON.stringify(value)} 回退默认窗`,
    );
  }
  assert.equal(
    shutdownGraceMsForEnv({ DSH_PHYSICAL_SHUTDOWN_TIMEOUT_S: '2500000' }),
    2_147_483_647,
    '超出 Node 定时器上限时封顶，避免 setTimeout 溢出成立即执行',
  );
});

test('ΝΩ-27 stopChildProcess: HTTP 请求先行 —— ack 后宽限窗等自退，零信号', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const child = new FakeChild();
    const order: string[] = [];
    const done = stopChildProcess(child, async () => {
      order.push('http-shutdown');
      return true; // 服务 ack
    });
    // 让 HTTP promise settle（微任务）后、宽限窗内自退
    await new Promise<void>(r => setImmediate(r));
    assert.deepEqual(order, ['http-shutdown'], 'HTTP 优雅关停请求最先发出');
    assert.deepEqual(child.kills, [], 'ack 后宽限窗内未发任何信号（Windows SIGTERM=硬杀）');
    child.selfExit(); // 服务排空后自退
    await done;
    assert.deepEqual(child.kills, [], '自退成功 ⇒ 全程零信号（最优雅路径）');
  } finally {
    mock.timers.reset();
  }
});

test('ΝΩ-27 stopChildProcess: HTTP 在途自退不得丢失 exit 并补发信号', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  const child = new FakeChild();
  let resolveHttp!: (acked: boolean) => void;
  const http = new Promise<boolean>(resolve => { resolveHttp = resolve; });
  const done = stopChildProcess(child, () => http, { graceMs: 1000, sigkillMs: 3000 });
  try {
    child.selfExit();
    resolveHttp(true);
    await new Promise<void>(r => setImmediate(r));
    mock.timers.tick(1000);
    assert.deepEqual(child.kills, [], 'HTTP 在途已自退 ⇒ 宽限到期也不得向旧 PID 补发 SIGTERM');
    await done;
  } finally {
    mock.timers.tick(3000);
    await done;
    mock.timers.reset();
  }
});

test('ΝΩ-27 stopChildProcess: HTTP 无 ack 但在途自退仍零信号', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  const child = new FakeChild();
  let resolveHttp!: (acked: boolean) => void;
  const http = new Promise<boolean>(resolve => { resolveHttp = resolve; });
  const done = stopChildProcess(child, () => http, { graceMs: 1000, sigkillMs: 3000 });
  try {
    child.selfExit();
    resolveHttp(false);
    await new Promise<void>(r => setImmediate(r));
    mock.timers.tick(1);
    assert.deepEqual(child.kills, [], '无 ack 但进程已自退 ⇒ 不得发送 SIGTERM/SIGKILL');
    await done;
  } finally {
    mock.timers.tick(3000);
    await done;
    mock.timers.reset();
  }
});

test('ΝΩ-27 stopChildProcess: ack 但宽限超时未退 ⇒ 退化 SIGTERM→SIGKILL 链', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const child = new FakeChild(); // 永不自退（服务卡死）
    const done = stopChildProcess(child, async () => true, { graceMs: 1000, sigkillMs: 3000 });
    await new Promise<void>(r => setImmediate(r));
    assert.deepEqual(child.kills, [], '宽限窗（<1000ms）内不发信号');
    mock.timers.tick(1000); // 宽限到期
    assert.deepEqual(child.kills, ['SIGTERM'], '宽限到期 ⇒ SIGTERM（既有链起点）');
    mock.timers.tick(2999);
    assert.deepEqual(child.kills, ['SIGTERM'], 'SIGKILL 前的 3s 窗内不再补发');
    mock.timers.tick(1);
    assert.deepEqual(child.kills, ['SIGTERM', 'SIGKILL'], '3s 到 ⇒ SIGKILL（既有链终点）');
    await done;
  } finally {
    mock.timers.reset();
  }
});

test('ΝΩ-27 stopChildProcess: 最大宽限不溢出 SIGKILL 延时', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const child = new FakeChild();
    const done = stopChildProcess(child, async () => true, {
      graceMs: 2_147_483_647,
      sigkillMs: 3_000,
    });
    await new Promise<void>(r => setImmediate(r));
    mock.timers.tick(2_147_483_647);
    assert.deepEqual(child.kills, ['SIGTERM']);
    mock.timers.tick(2_999);
    assert.deepEqual(child.kills, ['SIGTERM'], 'SIGKILL 仍应等待完整 3s');
    mock.timers.tick(1);
    assert.deepEqual(child.kills, ['SIGTERM', 'SIGKILL']);
    await done;
  } finally {
    mock.timers.reset();
  }
});

test('ΝΩ-27 stopChildProcess: HTTP 无 ack（服务不可达/请求抛错）⇒ 与旧行为等价 —— SIGTERM 即发，3s 后 SIGKILL', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const declined = new FakeChild();
    const d1 = stopChildProcess(declined, async () => false);
    await new Promise<void>(r => setImmediate(r)); // HTTP promise settle
    mock.timers.tick(1); // graceMs=0 的 SIGTERM 定时器到点
    assert.deepEqual(declined.kills, ['SIGTERM'], '无 ack ⇒ SIGTERM 立即（graceMs=0，旧 _killProcess 行为）');
    assert.equal(declined.exitCode, null, '进程未退 —— killer 窗仍在计时');
    declined.selfExit(); // resolve 收口（SIGKILL 计时器随之拆除）
    await d1;

    const threw = new FakeChild();
    const d2 = stopChildProcess(threw, async () => { throw new Error('fetch failed'); });
    await new Promise<void>(r => setImmediate(r));
    mock.timers.tick(1);
    assert.deepEqual(threw.kills, ['SIGTERM'], '请求抛错 ⇒ 同样按无 ack 走信号链（best-effort 吞错）');
    threw.selfExit();
    await d2;
  } finally {
    mock.timers.reset();
  }
});

test('ΝΩ-27 stopChildProcess: 前置同旧律 —— 未 spawn（pid 缺席）/已退进程不发 HTTP 不发信号', async () => {
  const never = new FakeChild();
  never.pid = undefined; // spawn 未成功
  let httpCalled = false;
  await stopChildProcess(never, async () => { httpCalled = true; return true; });
  assert.equal(httpCalled, false, '无可杀进程 ⇒ HTTP 请求也不发');
  assert.deepEqual(never.kills, []);

  const dead = new FakeChild();
  dead.exitCode = 1; // 已退（exitCode 在场）
  await stopChildProcess(dead, async () => true);
  assert.deepEqual(dead.kills, [], '已退进程零动作');
});

test('ΝΩ-27 spawn 快照保存有效 env 的动态宽限窗', async t => {
  const child = new SpawnErrorChild();
  const spawnMock = t.mock.method(childProcess, 'spawn', (() => {
    queueMicrotask(() => child.emit('error', new Error('spawn ENOENT')));
    return child as unknown as ChildProcess;
  }) as typeof childProcess.spawn);
  syncBuiltinESMExports();
  const mgr = new PhysicalServiceManager({
    tcpPort: 0,
    startupTimeoutMs: 50,
    env: { DSH_PHYSICAL_SHUTDOWN_TIMEOUT_S: '8' },
  });
  try {
    const result = await mgr.start();
    assert.equal(result.ok, false);
    assert.equal(result.error?.kind, 'spawn_failed');
    assert.equal(
      (mgr as unknown as { _shutdownGraceMs: number })._shutdownGraceMs,
      12_000,
      '3s drain + 8s lifespan + 1s margin',
    );
  } finally {
    spawnMock.mock.restore();
    syncBuiltinESMExports();
    await mgr.dispose();
  }
});

test('P2-11 spawn error: 单一监听同时供给 start 结果与健康状态，且不做 HTTP 探活', async t => {
  const child = new SpawnErrorChild();
  let fetchCalls = 0;
  const fetchMock = t.mock.method(globalThis, 'fetch', async () => {
    fetchCalls += 1;
    return new Response(null, { status: 503 });
  });
  const spawnMock = t.mock.method(childProcess, 'spawn', (() => {
    queueMicrotask(() => child.emit('error', new Error('spawn ENOENT')));
    return child as unknown as ChildProcess;
  }) as typeof childProcess.spawn);
  syncBuiltinESMExports();
  const mgr = new PhysicalServiceManager({ tcpPort: 0, startupTimeoutMs: 50 });
  try {
    const result = await mgr.start();
    assert.equal(result.ok, false);
    assert.equal(result.error?.kind, 'spawn_failed');
    assert.match(result.error.detail, /spawn ENOENT/);
    assert.equal(child.listenerCount('error'), 1, '同因双写退役后只剩一个监听');
    assert.equal(fetchCalls, 0, 'spawn 失败在健康探针前早退');
    assert.equal(
      (mgr as unknown as { _lastSpawnError: Error | null })._lastSpawnError?.message,
      'spawn ENOENT',
      '健康/结果面共享同一错误事实',
    );
  } finally {
    spawnMock.mock.restore();
    fetchMock.mock.restore();
    syncBuiltinESMExports();
    await mgr.dispose();
  }
});

/** mock HTTP 管理面：录像 /v1/shutdown 请求（头/路径/方法），可编程状态码 */
interface ShutdownRecording {
  server: Server;
  requests: Array<{ method: string; url: string; capToken: string | undefined; requestId: string | undefined }>;
  respondStatus: number;
}

async function startShutdownMock(): Promise<ShutdownRecording> {
  const rec: ShutdownRecording = {
    server: null as unknown as Server, requests: [], respondStatus: 200,
  };
  rec.server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      rec.requests.push({
        method: req.method ?? '?',
        url: req.url ?? '?',
        capToken: req.headers['x-cap-token'] as string | undefined,
        requestId: req.headers['x-request-id'] as string | undefined,
      });
      res.writeHead(rec.respondStatus, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'success', data: { draining: true }, latency_ms: 0 }));
    });
  });
  await new Promise<void>(resolve => rec.server.listen(0, '127.0.0.1', resolve));
  return rec;
}

/** 白盒接线：把 manager 的连接事实指到 mock 管理面 + fake 子进程
 *  （_baseUrl/_keyPath/proc/_keyCleanup 均私有 —— 单测白盒注入，生产语义不变；
 *  临时密钥目录由 manager._cleanupLocal 走 _keyCleanup 清理） */
function wireManager(mgr: PhysicalServiceManager, rec: ShutdownRecording, child: FakeChild): void {
  const inner = mgr as unknown as {
    _baseUrl: string;
    _keyPath: string;
    proc: FakeChild | null;
    _keyCleanup: (() => void) | null;
  };
  // 真密钥文件（mintToken 需 ≥32 字节密钥 —— 与服务端 ensure_key 同构）
  const dir = mkdtempSync(join(tmpdir(), 'no27-mgr-key-'));
  const keyPath = join(dir, 'cap.key');
  writeFileSync(keyPath, 'a'.repeat(64), 'utf-8');
  inner._baseUrl = `http://127.0.0.1:${(rec.server.address() as { port: number }).port}/v1`;
  inner._keyPath = keyPath;
  inner.proc = child;
  inner._keyCleanup = () => { try { rmSync(dir, { recursive: true, force: true }); } catch { /* noop */ } };
}

test('ΝΩ-27 dispose 顺序: 先 POST /v1/shutdown（Cap Token + Request-Id nonce）→ ack 后等自退，全程零信号', async () => {
  const rec = await startShutdownMock();
  const mgr = new PhysicalServiceManager();
  const child = new FakeChild();
  wireManager(mgr, rec, child);
  try {
    const disposePromise = mgr.dispose();
    // dispose 内部：HTTP 请求（真实 fetch —— 轮询等它抵达 mock 管理面）
    await waitFor(() => rec.requests.length === 1, 2000, '/v1/shutdown 请求抵达');
    assert.deepEqual(child.kills, [], 'HTTP 在任何信号之前；ack 后宽限窗内零信号');
    const req = rec.requests[0]!;
    assert.equal(req.method, 'POST');
    assert.equal(req.url, '/v1/shutdown');
    assert.ok(req.capToken, '携带 X-Cap-Token（服务端管理面强制）');
    assert.ok(req.requestId, '携带 X-Request-Id（nonce 防重放强制头）');
    child.selfExit(); // 服务排空完成自退
    await disposePromise;
    assert.deepEqual(child.kills, [], '自退路径：SIGTERM/SIGKILL 全程未用');
    assert.equal(mgr.disposed, true, 'dispose 完成（幂等收口）');
  } finally {
    await new Promise<void>(r => rec.server.close(() => r()));
  }
});

test('ΝΩ-27 dispose 退化: HTTP 401（占坑者/密钥不符）⇒ 不当 ack，退化 SIGTERM 信号链', async () => {
  const rec = await startShutdownMock();
  rec.respondStatus = 401; // 管理面拒绝 —— 诚实非 ack
  const mgr = new PhysicalServiceManager();
  const child = new FakeChild();
  wireManager(mgr, rec, child);
  try {
    const disposePromise = mgr.dispose();
    await waitFor(() => rec.requests.length === 1, 2000, '/v1/shutdown 请求抵达（即使将被拒）');
    // graceMs=0 ⇒ SIGTERM 在 ack 判定后立即定时（0ms）——真实计时器，稍候即发
    await waitFor(() => child.kills.length >= 1, 2000, 'SIGTERM 发出');
    assert.equal(child.kills[0], 'SIGTERM', '非 2xx ack ⇒ 既有信号链启动（SIGTERM 先行）');
    child.selfExit(); // 进程随后退出（信号致死或自退，均收口）
    await disposePromise;
    assert.equal(mgr.disposed, true);
  } finally {
    await new Promise<void>(r => rec.server.close(() => r()));
  }
});

test('ΝΩ-27 dispose 按 Python 关停预算动态延长宽限窗', async t => {
  mock.timers.enable({ apis: ['setTimeout'] });
  const rec = await startShutdownMock();
  let markRequest!: () => void;
  const requested = new Promise<void>(resolve => { markRequest = resolve; });
  const fetchMock = t.mock.method(globalThis, 'fetch', async () => {
    markRequest();
    return new Response(
      JSON.stringify({ status: 'success', data: { draining: true } }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  });
  const mgr = new PhysicalServiceManager({
    env: { DSH_PHYSICAL_SHUTDOWN_TIMEOUT_S: '5' },
  });
  const child = new FakeChild();
  wireManager(mgr, rec, child);
  try {
    const disposePromise = mgr.dispose();
    await requested;
    assert.equal(fetchMock.mock.callCount(), 1, '/v1/shutdown 请求抵达');
    for (let i = 0; i < 10; i++) await new Promise<void>(r => setImmediate(r));

    mock.timers.tick(6_999);
    assert.deepEqual(child.kills, [], '旧固定 7s 窗尚未到期也不得发信号');
    mock.timers.tick(2_000);
    assert.deepEqual(child.kills, [], '5s Python 预算需要 3s drain + 5s lifespan + 1s margin');
    mock.timers.tick(1);
    assert.deepEqual(child.kills, ['SIGTERM'], '动态 9s 宽限到期后才发 SIGTERM');
    child.selfExit();
    await disposePromise;
  } finally {
    fetchMock.mock.restore();
    mock.timers.reset();
    await new Promise<void>(r => rec.server.close(() => r()));
  }
});
