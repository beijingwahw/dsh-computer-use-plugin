// 真实 HTTP、鉴权、mmap-file、释放链路。默认服务只产生合成图。
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  createPhysicalExecution, CapabilityCache, syncCapabilityFromHealth,
} from '../src/physicalExecution/index.ts';
import { resolvePythonBin } from '../src/physicalExecution/pythonBin.ts';
import { allowMmapRoot, clearMmapRoots } from '../src/physicalExecution/shmReader.ts';
import { startPythonService, stopPythonService, type PyService } from './lib/serviceHarness.mjs';

const external = process.env.DSH_PHYSICAL_BASE_URL !== undefined || process.env.DSH_PHYSICAL_KEY_PATH !== undefined;
let service: PyService | null = null;
let ownedDir: string | undefined;

before(async () => {
  if (external) return;
  service = await startPythonService({
    bin: resolvePythonBin(),
    env: ({ port, keyPath }) => {
      const dir = ownedDir = dirname(keyPath);
      const mmap = join(dir, 'shots');
      mkdirSync(mmap);
      allowMmapRoot(mmap);
      // TEST_SCREEN 仅在 pyautogui 不可用时生效。只在子进程中阻止真实截屏。
      writeFileSync(join(dir, 'pyautogui.py'), 'raise ImportError("synthetic screen only")\n', { flag: 'wx' });
      return {
        PYTHONPATH: dir,
        DSH_PHYSICAL_TCP_HOST: '127.0.0.1',
        DSH_PHYSICAL_TCP_PORT: String(port),
        DSH_PHYSICAL_TRANSPORT: 'tcp',
        DSH_PHYSICAL_ALLOW_EXTERNAL: 'false',
        DSH_PHYSICAL_PID_ATTESTATION: 'false',
        DSH_PHYSICAL_KEY_PATH: keyPath,
        DSH_PHYSICAL_MMAP_DIR: mmap,
        DSH_PHYSICAL_SHOT_TRANSPORT: 'mmap-file',
        DSH_PHYSICAL_SHOT_BACKEND: 'gdi',
        DSH_PHYSICAL_TEST_SCREEN: '1',
        DSH_PHYSICAL_ANDROID_ENABLED: 'false',
        DSH_PHYSICAL_RAW_INPUT: 'false',
      };
    },
  });
  assert.ok(service, 'isolated Python physical service failed to start');
});

after(async () => {
  if (!ownedDir) return;
  try {
    const child = service?.proc;
    const closed = child && child.exitCode === null && child.signalCode === null
      ? once(child, 'close', { signal: AbortSignal.timeout(5000) }) : undefined;
    stopPythonService(service);
    await closed;
  } finally {
    clearMmapRoots();
    // 启动即退时共享 harness 会返回 null，此时也要清理一次性密钥。
    rmSync(ownedDir, { recursive: true, force: true, maxRetries: 3 });
  }
});

async function connect() {
  const keyPath = service?.keyPath ?? process.env.DSH_PHYSICAL_KEY_PATH ?? '/tmp/dsh-test.key';
  // configure 会在密钥缺失时创建新文件。外部服务必须使用已有密钥。
  assert.ok(existsSync(keyPath), 'missing physical service key');
  const adapter = createPhysicalExecution({
    baseUrl: service?.baseUrl ?? process.env.DSH_PHYSICAL_BASE_URL ?? 'http://127.0.0.1:8421/v1',
    timeoutMs: 5000, keyPath, tokenTtlSeconds: 60, enableAuth: true,
  });
  const initialized = await adapter.init();
  assert.ok(initialized.ok, 'physical adapter key initialization failed');
  return adapter;
}

test('adapter.health: 探活 + 返回能力声明', async () => {
  const adapter = await connect();
  const result = await adapter.health();
  assert.ok(result.ok, 'health must succeed');
  if (!result.ok) return; // type narrow
  assert.equal(result.value.status, 'ok');
  assert.equal(result.value.platform, process.platform, 'platform = 服务所在 OS（O 纪元：Windows 真机解禁）');
  assert.equal(result.value.screenshot_transport, 'mmap-file');
  assert.ok(['hotkey_only', 'native'].includes(result.value.switch_window_method!),
    `switch_window_method ∈ {hotkey_only(Linux), native(Win)}：${result.value.switch_window_method}`);
});

test('adapter.health: authenticated startup snapshot avoids duplicate health request', async () => {
  const keyPath = service?.keyPath ?? process.env.DSH_PHYSICAL_KEY_PATH ?? '/tmp/dsh-test.key';
  assert.ok(existsSync(keyPath), 'missing physical service key');
  const first = await fetch(`${service?.baseUrl ?? process.env.DSH_PHYSICAL_BASE_URL}/health`);
  const envelope = await first.json() as { status: string; data?: any };
  assert.equal(envelope.status, 'success');
  const adapter = createPhysicalExecution({
    baseUrl: service?.baseUrl ?? process.env.DSH_PHYSICAL_BASE_URL ?? 'http://127.0.0.1:8421/v1',
    timeoutMs: 5000, keyPath, enableAuth: true,
    initialHealth: envelope.data,
  });
  const initialized = await adapter.init();
  assert.ok(initialized.ok);
  const result = await adapter.health();
  assert.ok(result.ok);
  if (result.ok) assert.equal(result.value.version, envelope.data.version);
});

test('adapter.takeScreenshotHandle: HTTP 端到端 + RAII 生命周期', async (t) => {
  const adapter = await connect();

  // 1. takeScreenshotHandle —— 调 /v1/take_screenshot，返回 ScreenshotHandle
  const result = await adapter.takeScreenshotHandle({ format: 'png' });
  assert.ok(result.ok, 'takeScreenshotHandle must succeed');
  if (!result.ok) return;
  const handle = result.value;
  t.after(() => handle.release());

  assert.equal(handle.meta.transport, 'mmap-file');
  assert.ok(handle.meta.name, 'mmap-file transport must have file path');
  assert.equal(handle.meta.format, 'PNG');
  if (service) {
    assert.equal(dirname(handle.meta.name), join(service.tmpDir, 'shots'));
    assert.deepEqual([handle.meta.width, handle.meta.height], [128, 128]);
  }
  assert.ok(handle.meta.width > 0 && handle.meta.height > 0, `positive dims: ${handle.meta.width}x${handle.meta.height}`);
  assert.equal(handle.released, false);

  // 2. read —— 读出字节
  const buf = await handle.read();
  assert.ok(buf.length > 0);
  assert.equal(buf.length, handle.meta.size);
  assert.equal(buf.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  assert.equal(buf.readUInt32BE(16), handle.meta.width);
  assert.equal(buf.readUInt32BE(20), handle.meta.height);

  // 3. 二次 read —— Lazy Buffer 缓存
  const buf2 = await handle.read();
  assert.equal(buf, buf2, 'second read() must return cached Buffer');

  // 4. release —— 显式释放（触发 adapter.releaseShm → Python DELETE）
  await handle.release();
  assert.equal(handle.released, true);

  assert.equal(existsSync(handle.meta.name), false, 'mmap file leaked after release');

  // 5. 二次 release 幂等
  await handle.release();
});

test('adapter.takeScreenshotHandle: stream + transfer 语义', async (t) => {
  const adapter = await connect();

  const result = await adapter.takeScreenshotHandle();
  assert.ok(result.ok);
  if (!result.ok) return;
  const handle = result.value;
  t.after(() => handle.release());

  // stream —— 分块产出
  const chunks: Buffer[] = [];
  for await (const chunk of handle.stream()) {
    chunks.push(chunk);
  }
  const total = chunks.reduce((acc, c) => acc + c.length, 0);
  assert.ok(total > 0);
  assert.equal(chunks[0][0], 0x89);

  // transfer —— 拿走 Buffer + handle 失效
  const buf = await handle.transfer();
  assert.ok(buf.length > 0);
  assert.equal(handle.released, true);

  assert.deepEqual(Buffer.concat(chunks), buf);
  assert.equal(existsSync(handle.meta.name), false, 'mmap file leaked after transfer');

  // 后续 read 抛错
  await assert.rejects(() => handle.read(), /already released/);
});

test('adapter: CapabilityCache 从 health 同步状态', async () => {
  const adapter = await connect();
  const health = await adapter.health();
  assert.ok(health.ok);
  if (!health.ok) return;

  const cache = new CapabilityCache();
  syncCapabilityFromHealth(cache, health.value);

  assert.ok(['hotkey_only', 'native'].includes(cache.switchWindowRoute() as string),
    `route ∈ {hotkey_only, native}：${cache.switchWindowRoute()}`);
  assert.equal(cache.screenshotTransport(), 'mmap-file');
  assert.equal(cache.isInitialized(), true);

  // 失效后回到 unknown
  cache.invalidate();
  assert.equal(cache.switchWindowRoute(), 'unknown');
  assert.equal(cache.isInitialized(), false);
});

test('adapter: 未配置时返回 internal_error', async () => {
  // 直接构造一个未 configure 的 adapter（绕过工厂）
  const { PhysicalExecutionAdapterImpl } = await import('../src/physicalExecution/adapter.ts');
  const adapter = new PhysicalExecutionAdapterImpl();
  const result = await adapter.health();
  assert.ok(!result.ok);
  if (result.ok) return;
  assert.equal(result.error.kind, 'internal_error');
});

test('adapter: 错误的 baseUrl 配置时 throw（加载层铁律）', async () => {
  assert.throws(
    () => createPhysicalExecution({
      baseUrl: 'ftp://invalid',
      timeoutMs: 1000,
      keyPath: '/tmp/dsh-test.key',
    } as any),
    /invalid configuration/,
  );
});
