// test/physicalExecution.screenshotHandle.test.ts
// 集成测试：验证 ScreenshotHandle 的 RAII 生命周期 (read / transfer / release / GC 兜底)。
//
// 测试链路：
//   1. 启动 Python fixture 写入测试图像
//   2. 用 mock adapter 包装 ScreenshotHandle
//   3. 验证：
//      - read() Lazy Buffer 缓存（多次调返回同一引用）
//      - stream() 分块产出
//      - transfer() 拿走 Buffer + handle 立即失效
//      - release() 幂等
//      - released 标志正确
//   4. 关闭 Python 子进程
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { assertScreenshot, seedScreenshot, teardown } from './lib/screenshotFixture.ts';
import { join } from 'node:path';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { ScreenshotHandle, ScreenshotBatch } from '../src/physicalExecution/screenshotHandle.ts';
import { allowMmapRoot } from '../src/physicalExecution/shmReader.ts'; // ΠΑΝ-66：测试种子目录进白名单
import type {
  ClickResult, CursorKindInfo, DragResult, HealthInfo, HitTestResult, HotkeyResult, MoveResult,
  ActiveWindowResult, PhysicalError, PhysicalExecutionAdapter, Result, ScreenshotResult,
  ScrollResult, SwitchWindowResult, TypeResult, UiTreeResult,
} from '../src/physicalExecution/contracts.ts';

/** Mock adapter：记录 releaseShm 调用，模拟 Python 端 DELETE 行为 */
class MockAdapter implements PhysicalExecutionAdapter {
  public releasedNames: string[] = [];
  public releaseCallCount = 0;

  configure(): void { /* noop */ }
  async init(): Promise<Result<void, PhysicalError>> { return { ok: true, value: undefined }; }
  async health(): Promise<Result<HealthInfo, PhysicalError>> { return { ok: true, value: {} as HealthInfo }; }
  async clickMouse(): Promise<Result<ClickResult, PhysicalError>> { return { ok: true, value: {} as ClickResult }; }
  async typeText(): Promise<Result<TypeResult, PhysicalError>> { return { ok: true, value: {} as TypeResult }; }
  async scrollPage(): Promise<Result<ScrollResult, PhysicalError>> { return { ok: true, value: {} as ScrollResult }; }
  async pressHotkey(): Promise<Result<HotkeyResult, PhysicalError>> { return { ok: true, value: {} as HotkeyResult }; }
  async holdKey(): Promise<Result<import('../src/physicalExecution/contracts.ts').InputHoldResult, PhysicalError>> { return { ok: true, value: {} as import('../src/physicalExecution/contracts.ts').InputHoldResult }; }
  async holdMouse(): Promise<Result<import('../src/physicalExecution/contracts.ts').InputHoldResult, PhysicalError>> { return { ok: true, value: {} as import('../src/physicalExecution/contracts.ts').InputHoldResult }; }
  async releaseHold(): Promise<Result<import('../src/physicalExecution/contracts.ts').ReleaseHoldResult, PhysicalError>> { return { ok: true, value: {} as import('../src/physicalExecution/contracts.ts').ReleaseHoldResult }; }
  async releaseAllHolds(): Promise<Result<import('../src/physicalExecution/contracts.ts').ReleaseAllHoldsResult, PhysicalError>> { return { ok: true, value: {} as import('../src/physicalExecution/contracts.ts').ReleaseAllHoldsResult }; }
  async getInputHolds(): Promise<Result<import('../src/physicalExecution/contracts.ts').ActiveInputHold[], PhysicalError>> { return { ok: true, value: [] }; }
  async getInputHoldAudit(): Promise<Result<import('../src/physicalExecution/contracts.ts').InputHoldAuditEntry[], PhysicalError>> { return { ok: true, value: [] }; }
  async dragMouse(): Promise<Result<DragResult, PhysicalError>> { return { ok: true, value: {} as DragResult }; }
  async takeScreenshot(): Promise<Result<ScreenshotResult, PhysicalError>> { return { ok: true, value: {} as ScreenshotResult }; }
  async takeScreenshotHandle(): Promise<Result<ScreenshotHandle, PhysicalError>> { return { ok: true, value: {} as ScreenshotHandle }; }
  async waitStable(): Promise<Result<import('../src/physicalExecution/contracts.ts').WaitStableResult, PhysicalError>> { return { ok: true, value: { stable: true, dhash: null, stable_distance: 0, polls: 0, elapsed_ms: 0 } }; }
  async atomicAction(): Promise<Result<import('../src/physicalExecution/contracts.ts').AtomicActionResult, PhysicalError>> { return { ok: false, error: { kind: 'internal_error', detail: 'mock: atomic action not implemented' } }; }
  async ocrImage(): Promise<Result<never, PhysicalError>> { throw new Error('unexpected image OCR'); }
  async getUiTree(): Promise<Result<UiTreeResult, PhysicalError>> { return { ok: true, value: {} as UiTreeResult }; }
  async switchWindow(): Promise<Result<SwitchWindowResult, PhysicalError>> { return { ok: true, value: {} as SwitchWindowResult }; }
  // R2-3（焦点保卫）：前台探测假实现 —— handle 测试不消费，仅满足接口面
  async getActiveWindow(): Promise<Result<ActiveWindowResult, PhysicalError>> { return { ok: true, value: { method: 'native', title: null } }; }
  async getCursor(): Promise<Result<{ x: number; y: number }, PhysicalError>> { return { ok: true, value: { x: 0, y: 0 } }; }
  async getCursorKind(): Promise<Result<CursorKindInfo, PhysicalError>> { return { ok: true, value: { kind: 'arrow' } }; }
  async hitTest(): Promise<Result<HitTestResult, PhysicalError>> { return { ok: true, value: { available: false, classification: 'unavailable' } }; }
  async hitTestBatch(): Promise<Result<{ results: HitTestResult[] }, PhysicalError>> { return { ok: true, value: { results: [] } }; }
  async focusRect(): Promise<Result<{ available: false }, PhysicalError>> { return { ok: true, value: { available: false } }; } // R31 占位
  async moveMouse(): Promise<Result<MoveResult, PhysicalError>> { return { ok: true, value: { pixel: { x: 0, y: 0 } } }; }
  async getDisplays(): Promise<Result<{ displays: Array<{ name: string; x: number; y: number; width: number; height: number; primary?: boolean }> }, PhysicalError>> { return { ok: true, value: { displays: [] } }; }
  async frameStats(): Promise<Result<{ frame_id: number; stats: Array<{ mean: number | null; stdev: number | null }> }, PhysicalError>> { return { ok: true, value: { frame_id: 0, stats: [] } }; }
  async frameRowmeans(): Promise<Result<{ frame_id: number; rows: number[] }, PhysicalError>> { return { ok: true, value: { frame_id: 0, rows: [] } }; }
  async frameDiff(): Promise<Result<{ frame_a: number; frame_b: number; changed_regions: Array<{ x: number; y: number; width: number; height: number }>; region_count: number; block_threshold: number; annotated_image_base64?: string }, PhysicalError>> { return { ok: true, value: { frame_a: 0, frame_b: 0, changed_regions: [], region_count: 0, block_threshold: 0 } }; }

  async releaseShm(name: string): Promise<Result<{ released: boolean }, PhysicalError>> {
    this.releaseCallCount++;
    this.releasedNames.push(name);
    return { ok: true, value: { released: true } };
  }

  reset(): void { /* noop */ }
  async waitChange(): Promise<{ ok: true; value: { changed: boolean; dhash: string | null; distance: number | null; elapsed_ms: number } }> {
    return { ok: true, value: { changed: false, dhash: null, distance: null, elapsed_ms: 0 } };
  }
}

test('ScreenshotHandle.read: Lazy Buffer 缓存（多次调返回同一引用）', async () => {
  const mmapDir = mkdtempSync(join(tmpdir(), 'dsh-handle-test-'));
  const { proc, metaPromise } = seedScreenshot('mmap-file', mmapDir);
  const adapter = new MockAdapter();
  try {
    const meta = await metaPromise;
    const handle = new ScreenshotHandle(meta, adapter);

    assert.equal(handle.released, false);
    const buf1 = await handle.read();
    const buf2 = await handle.read();
    assert.equal(buf1, buf2, 'read() must return cached Buffer on second call');
    assert.equal(buf1.length, meta._expected_size);
    assertScreenshot(buf1, meta);
    assert.equal(buf1[0], 0x89); // PNG magic

    // 未 release：adapter 不应被调用
    assert.equal(adapter.releaseCallCount, 0);
  } finally {
    await teardown(proc);
    rmSync(mmapDir, { recursive: true, force: true });
  }
});

test('ScreenshotHandle.stream: 分块产出，总和等于 size', async () => {
  const mmapDir = mkdtempSync(join(tmpdir(), 'dsh-handle-test-'));
  const { proc, metaPromise } = seedScreenshot('mmap-file', mmapDir);
  const adapter = new MockAdapter();
  try {
    const meta = await metaPromise;
    const handle = new ScreenshotHandle(meta, adapter);

    const chunks: Buffer[] = [];
    for await (const chunk of handle.stream()) {
      chunks.push(chunk);
    }
    const total = chunks.reduce((acc, c) => acc + c.length, 0);
    assert.equal(total, meta._expected_size);
    assertScreenshot(Buffer.concat(chunks), meta);
    assert.ok(chunks.length > 0);
    assert.equal(chunks[0][0], 0x89);
  } finally {
    await teardown(proc);
    rmSync(mmapDir, { recursive: true, force: true });
  }
});

test('ScreenshotHandle.transfer: 拿走 Buffer + handle 失效 + adapter.releaseShm 被调', async () => {
  const mmapDir = mkdtempSync(join(tmpdir(), 'dsh-handle-test-'));
  const { proc, metaPromise } = seedScreenshot('mmap-file', mmapDir);
  const adapter = new MockAdapter();
  try {
    const meta = await metaPromise;
    const handle = new ScreenshotHandle(meta, adapter);

    const buf = await handle.transfer();
    assert.equal(buf.length, meta._expected_size);
    assertScreenshot(buf, meta);
    assert.equal(buf[0], 0x89);

    // transfer 后 handle 失效
    assert.equal(handle.released, true);

    // 后续 read 应抛错
    await assert.rejects(
      () => handle.read(),
      /already released/,
    );

    // adapter.releaseShm 应被调一次（Python 端 DELETE）
    assert.equal(adapter.releaseCallCount, 1);
    assert.deepEqual(adapter.releasedNames, [meta.name]);
  } finally {
    await teardown(proc);
    rmSync(mmapDir, { recursive: true, force: true });
  }
});

test('ScreenshotHandle.release: 幂等，多次调用安全', async () => {
  const mmapDir = mkdtempSync(join(tmpdir(), 'dsh-handle-test-'));
  const { proc, metaPromise } = seedScreenshot('mmap-file', mmapDir);
  const adapter = new MockAdapter();
  try {
    const meta = await metaPromise;
    const handle = new ScreenshotHandle(meta, adapter);

    await handle.release();
    assert.equal(handle.released, true);

    // 二次 release 不抛错
    await handle.release();
    assert.equal(handle.released, true);

    // read 后抛错
    await assert.rejects(() => handle.read(), /already released/);

    // adapter.releaseShm 应被调一次（不是两次）
    assert.equal(adapter.releaseCallCount, 1);
  } finally {
    await teardown(proc);
    rmSync(mmapDir, { recursive: true, force: true });
  }
});

test('ScreenshotHandle: base64 模式不调 adapter.releaseShm（无外部资源）', async () => {
  const mmapDir = mkdtempSync(join(tmpdir(), 'dsh-handle-test-'));
  const { proc, metaPromise } = seedScreenshot('base64', mmapDir);
  const adapter = new MockAdapter();
  try {
    const meta = await metaPromise;
    assert.equal(meta.transport, 'base64');

    const handle = new ScreenshotHandle(meta, adapter);
    const buf = await handle.read();
    assert.equal(buf.length, meta._expected_size);
    assertScreenshot(buf, meta);

    await handle.release();
    // base64 模式无外部资源：adapter.releaseShm 不应被调
    assert.equal(adapter.releaseCallCount, 0);
  } finally {
    await teardown(proc);
    rmSync(mmapDir, { recursive: true, force: true });
  }
});

test('ScreenshotHandle: truncated mmap-file fails closed through read, stream, and transfer', async () => {
  const mmapDir = mkdtempSync(join(tmpdir(), 'dsh-handle-short-'));
  const actual = Buffer.from('short');
  const name = join(mmapDir, 'short.bin');
  const meta: ScreenshotResult = {
    transport: 'mmap-file', name, size: actual.length + 11,
    shape: [actual.length + 11, 1, 1], dtype: 'uint8', stride: actual.length + 11,
    format: 'PNG', width: actual.length + 11, height: 1, captured_at: 0, image_base64: '',
  };
  const adapter = new MockAdapter();
  let handle: ScreenshotHandle | undefined;
  try {
    allowMmapRoot(mmapDir);
    writeFileSync(name, actual);
    handle = new ScreenshotHandle(meta, adapter);
    const isTruncated = (err: any): boolean => {
      assert.equal(err.kind, 'screen_capture_failed');
      assert.match(String(err.detail), /expected 16.*read 5/);
      return true;
    };
    await assert.rejects(() => handle!.read(), isTruncated);
    await assert.rejects(async () => {
      for await (const _chunk of handle!.stream()) { /* consume to EOF */ }
    }, isTruncated);
    await assert.rejects(() => handle!.transfer(), isTruncated);
    assert.equal(handle.released, false, 'failed reads do not transfer ownership');
    assert.equal(adapter.releaseCallCount, 0);
  } finally {
    await handle?.release();
    rmSync(mmapDir, { recursive: true, force: true });
  }
});

test('ScreenshotBatch: 批量管理多个 handle + releaseAll', async () => {
  const mmapDir = mkdtempSync(join(tmpdir(), 'dsh-batch-test-'));
  const { proc: proc1, metaPromise: p1 } = seedScreenshot('mmap-file', mmapDir);
  const { proc: proc2, metaPromise: p2 } = seedScreenshot('mmap-file', mmapDir);
  const adapter = new MockAdapter();
  try {
    const [m1, m2] = await Promise.all([p1, p2]);
    const batch = new ScreenshotBatch();
    const h1 = await batch.add(Promise.resolve(new ScreenshotHandle(m1, adapter)));
    const h2 = await batch.add(Promise.resolve(new ScreenshotHandle(m2, adapter)));

    const [b1, b2] = await Promise.all([h1.read(), h2.read()]);
    assert.equal(b1.length, m1._expected_size);
    assertScreenshot(b1, m1);
    assert.equal(b2.length, m2._expected_size);
    assertScreenshot(b2, m2);

    await batch.releaseAll();
    assert.equal(h1.released, true);
    assert.equal(h2.released, true);
    assert.equal(adapter.releaseCallCount, 2);
  } finally {
    await Promise.all([teardown(proc1), teardown(proc2)]);
    rmSync(mmapDir, { recursive: true, force: true });
  }
});

// Capture the callback in a child process to avoid nondeterministic GC timing.
const FINALIZER_CONTRACT_CHILD = String.raw`
  import assert from 'node:assert/strict';
  import fs from 'node:fs';
  import { join } from 'node:path';
  import { syncBuiltinESMExports } from 'node:module';

  const [outcome, mmapDir] = process.argv.slice(1);
  const NativeFinalizationRegistry = globalThis.FinalizationRegistry;
  const originalOpen = fs.promises.open;
  const registrations = [];
  const fixturePaths = new Set();
  const openedFiles = new Map();
  const unhandled = [];
  let reader;

  process.on('unhandledRejection', (error) => {
    unhandled.push(error);
    console.error('Unhandled finalizer rejection:', error);
    process.exitCode = 1;
  });

  try {
    globalThis.FinalizationRegistry = class {
      constructor(callback) { this.callback = callback; }
      register(target, held, token) {
        registrations.push({ target, held, token, callback: this.callback });
      }
      unregister(token) {
        const index = registrations.findIndex(entry => entry.token === token);
        if (index === -1) return false;
        registrations.splice(index, 1);
        return true;
      }
    };
    fs.promises.open = async (...args) => {
      // Forward all arguments unchanged, including the production open flags.
      const fh = await Reflect.apply(originalOpen, fs.promises, args);
      if (fixturePaths.has(args[0])) openedFiles.set(args[0], fh);
      return fh;
    };
    syncBuiltinESMExports();

    const { ScreenshotHandle } = await import(${JSON.stringify(new URL('../src/physicalExecution/screenshotHandle.ts', import.meta.url).href)});
    reader = await import(${JSON.stringify(new URL('../src/physicalExecution/shmReader.ts', import.meta.url).href)});
    globalThis.FinalizationRegistry = NativeFinalizationRegistry;
    reader.allowMmapRoot(mmapDir);

    const expected = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aB1sAAAAASUVORK5CYII=',
      'base64',
    );
    const originalName = join(mmapDir, 'original.png');
    const meta = {
      transport: outcome === 'base64' ? 'base64' : 'mmap-file',
      name: originalName,
      size: expected.length,
      shape: [1, 1, 4], dtype: 'uint8', stride: 4, format: 'PNG',
      width: 1, height: 1, captured_at: 0,
      image_base64: expected.toString('base64'),
    };
    let originalFh;
    const remoteCalls = [];
    let resolveReleaseEntered;
    const releaseEntered = new Promise(resolve => { resolveReleaseEntered = resolve; });
    const adapter = {
      async releaseShm(name) {
        // Observing only after settlement would miss remote-first cleanup.
        const call = { owner: this, name, fd: originalFh?.fd };
        remoteCalls.push(call);
        resolveReleaseEntered(call);
        if (outcome === 'reject') throw new Error('mock remote release rejection');
        return { ok: true, value: { released: true } };
      },
    };
    const handle = new ScreenshotHandle(meta, adapter);

    if (outcome === 'base64') {
      assert.deepEqual(await handle.read(), expected);
      // Even a nonempty name must not make inline bytes register for cleanup.
      assert.equal(registrations.length, 0, 'base64 must not register a finalizer');
      assert.equal(openedFiles.size, 0, 'base64 must not open a fixture FD');
      assert.equal(remoteCalls.length, 0, 'base64 must not release remote storage');
    } else {
      fs.writeFileSync(originalName, expected);
      fixturePaths.add(fs.realpathSync(originalName));
      const copied = await handle.read();
      originalFh = openedFiles.get(fs.realpathSync(originalName));
      assert.ok(originalFh, 'read() must open the actual mmap fixture');
      assert.ok(originalFh.fd >= 0, 'read() must leave a cached FD for the finalizer');
      assert.deepEqual(copied, expected);
      const matching = registrations.filter(entry => entry.target === handle);
      assert.equal(matching.length, 1, 'mmap handle must register exactly once');

      const laterName = join(mmapDir, 'later.png');
      fs.writeFileSync(laterName, expected);
      fixturePaths.add(fs.realpathSync(laterName));
      const laterCalls = [];
      const laterAdapter = {
        async releaseShm(name) {
          laterCalls.push(name);
          return { ok: true, value: { released: true } };
        },
      };
      const laterHandle = new ScreenshotHandle({ ...meta, name: laterName }, laterAdapter);
      assert.deepEqual(await laterHandle.read(), expected);
      const laterFh = openedFiles.get(fs.realpathSync(laterName));
      assert.ok(laterFh && laterFh.fd >= 0, 'later handle must have its own cached FD');

      // Awaiting the callback could hide an unhandled rejection.
      matching[0].callback(matching[0].held);
      let timer;
      const entry = await Promise.race([
        releaseEntered,
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error(
            'Finalizer did not enter the original adapter.releaseShm within 2 seconds',
          )), 2000);
        }),
      ]).finally(() => clearTimeout(timer));
      // Drain rejection reporting turns, not GC or an arbitrary polling delay.
      await new Promise(resolve => setImmediate(resolve));
      await new Promise(resolve => setImmediate(resolve));

      assert.deepEqual(unhandled, [], 'remote rejection must be handled by the finalizer');
      assert.equal(remoteCalls.length, 1, 'one callback must make one remote release');
      assert.equal(entry.owner, adapter, 'finalizer must use the original adapter');
      assert.equal(entry.name, originalName, 'finalizer must use the original name');
      assert.deepEqual(laterCalls, [], 'finalizer must not call a later adapter');
      assert.ok(laterFh.fd >= 0, 'finalizer must not evict an unrelated cached FD');
      assert.deepEqual(copied, expected, 'copied bytes must survive finalizer cleanup');
      assert.deepEqual(
        { fdAtRemoteRelease: entry.fd, fdAfterRemoteSettlement: originalFh.fd },
        { fdAtRemoteRelease: -1, fdAfterRemoteSettlement: -1 },
        'GC finalizer must evict its Node FD before remote release and leave it closed after ' + outcome,
      );
    }
  } finally {
    globalThis.FinalizationRegistry = NativeFinalizationRegistry;
    fs.promises.open = originalOpen;
    syncBuiltinESMExports();
    // Cleanup only this isolated child's fixture cache, after all observations.
    await reader?.closeAllFds();
  }
`;

async function runFinalizerContract(outcome: 'resolve' | 'reject' | 'base64'): Promise<void> {
  const mmapDir = mkdtempSync(join(tmpdir(), 'dsh-finalizer-contract-'));
  try {
    const child = spawn(process.execPath, [
      '--import', new URL('./register.mjs', import.meta.url).href,
      '--input-type=module', '--eval', FINALIZER_CONTRACT_CHILD, outcome, mmapDir,
    ], {
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 10_000,
      killSignal: 'SIGKILL',
    });
    let stdout = '';
    let stderr = '';
    child.stdout!.on('data', chunk => { stdout += chunk.toString(); });
    child.stderr!.on('data', chunk => { stderr += chunk.toString(); });
    const result = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
      child.once('error', reject);
      child.once('close', (code, signal) => resolve({ code, signal }));
    });
    assert.equal(result.code, 0,
      `Finalizer contract (${outcome}) child failed (signal: ${result.signal}).\n${stdout}\n${stderr}`);
  } finally {
    // Parent owns this directory, so even a timed-out child leaves no fixtures.
    rmSync(mmapDir, { recursive: true, force: true });
  }
}

for (const outcome of ['resolve', 'reject'] as const) {
  test(`ScreenshotHandle finalizer: evicts its cached FD before remote ${outcome}`, { timeout: 15_000 }, async () => {
    await runFinalizerContract(outcome);
  });
}

test('ScreenshotHandle finalizer: base64 does not register', { timeout: 15_000 }, async () => {
  await runFinalizerContract('base64');
});
