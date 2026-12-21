// test/physicalExecution.v090.test.ts
// 0.9.0 能力版本集成执法（M3 收官批）：**自 spawn 真实 Python 微服务**
//（uvicorn + 合成屏 DSH_PHYSICAL_TEST_SCREEN=1），全链（HMAC Cap Token →
// adapter → HTTP → 服务端）验证三个新面：
//   ① /v1/wait_change：首帧握手（changed=false + 参考指纹）与超时安静语义
//   ② /v1/get_ui_tree deep_l1：参数贯通 + 响应形状（合成屏无 UIA ⇒ L1 空/降级
//      fault 也是合法形状——deep 旗本身不得炸）
//   ③ health.version == 0.9.0（收养闸门的版本事实源）
// 环境闸：python 依赖缺席 ⇒ 诚实 skip（repo 既有 env-gate 传统）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { existsSync, mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPhysicalExecution } from '../src/physicalExecution/index.ts';
import { resolvePythonBin } from '../src/physicalExecution/pythonBin.ts';

const __dirname = dirname(fileURLToPath(import.meta.url));
const SERVICE_DIR = join(__dirname, '..', 'python_service');
const HOSTED_COVERAGE_SKIP = process.env.GITHUB_ACTIONS === 'true'
  && Boolean(process.env.NODE_V8_COVERAGE)
  ? 'hosted coverage runner resource budget'
  : false;

async function pythonDepsAvailable(): Promise<boolean> {
  return new Promise(resolve => {
    const p = spawn(resolvePythonBin(), ['-c', 'import fastapi, uvicorn, numpy, PIL'], { stdio: 'ignore' });
    p.on('error', () => resolve(false));
    p.on('exit', code => resolve(code === 0));
  });
}

interface Running {
  baseUrl: string;
  kill: () => Promise<void>;
}

function ephemeralPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (address === null || typeof address === 'string') {
        server.close();
        reject(new Error('ephemeral TCP probe did not return a numeric port'));
        return;
      }
      const { port } = address;
      server.close(error => error ? reject(error) : resolve(port));
    });
  });
}

async function bootService(keyPath: string): Promise<Running> {
  const port = await ephemeralPort();
  // server.py 无 __main__ 守卫（库形态）—— 经 -c 显式调用 run()
  const proc = spawn(resolvePythonBin(), ['-c', [
    'import sys, types',
    'pyautogui = types.ModuleType("pyautogui")',
    'def _synthetic_only():',
    '    raise RuntimeError("synthetic integration screen")',
    'pyautogui.screenshot = _synthetic_only',
    'pyautogui.size = lambda: (128, 128)',
    'sys.modules["pyautogui"] = pyautogui',
    'from dsh_physical.server import run',
    'run()',
  ].join('\n')], {
    cwd: SERVICE_DIR,
    env: {
      ...process.env,
      // pyautogui imports the X11 backend before the synthetic-screen fallback
      // can run. A headless runner may omit DISPLAY entirely, so provide a
      // harmless X11 identity for import-time initialization only.
      DISPLAY: process.env.DISPLAY ?? ':99',
      DSH_PHYSICAL_TRANSPORT: 'tcp',
      DSH_PHYSICAL_TCP_PORT: String(port),
      DSH_PHYSICAL_TEST_SCREEN: '1',
      DSH_PHYSICAL_SYNTHETIC_ONLY: '1',
      DSH_PHYSICAL_PID_ATTESTATION: 'false',
      DSH_PHYSICAL_KEY_PATH: keyPath,
      DSH_PHYSICAL_SHOTS: mkdtempSync(join(tmpdir(), 'dsh-shots-')),
      DSH_PHYSICAL_TRANSPORT_IMG: 'base64', // 集成面无需 shm 通道
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderrTail = '';
  let earlyExit: string | undefined;
  const processDone = new Promise<void>(resolve => {
    proc.once('error', error => {
      earlyExit = `spawn error: ${error.message}`;
      resolve();
    });
    proc.once('exit', (code, signal) => {
      earlyExit = `exited before readiness (code=${code}, signal=${signal})`;
      resolve();
    });
  });
  proc.stderr!.on('data', (c: Buffer) => { stderrTail = (stderrTail + c.toString()).slice(-2000); });
  const baseUrl = `http://127.0.0.1:${port}/v1`;
  const t0 = Date.now();
  // 探活：uvicorn 冷启动（含 imports）给足 20s
  while (Date.now() - t0 < 20_000) {
    if (earlyExit !== undefined) {
      throw new Error(`physical service ${earlyExit} — stderr tail: ${stderrTail.slice(-500)}`);
    }
    try {
      const r = await fetch(`${baseUrl}/health`, { signal: AbortSignal.timeout(800) });
      if (r.ok) {
        return {
          baseUrl,
          kill: async () => {
            if (proc.exitCode === null && proc.signalCode === null) proc.kill();
            await processDone;
          },
        };
      }
    } catch { /* not yet up */ }
    await new Promise(r => setTimeout(r, 300));
  }
  if (proc.exitCode === null && proc.signalCode === null) proc.kill();
  await processDone;
  throw new Error(`service failed to boot within 20s — stderr tail: ${stderrTail.slice(-500)}`);
}

test('发布物理执行桶与后端门面可独立装配', async () => {
  const executionModule = '../dist/physicalExecution/index.js';
  const backendModule = '../dist/physicalBackend.js';
  const execution = await import(executionModule);
  const backend = await import(backendModule);
  assert.equal(typeof execution.createPhysicalExecution, 'function');
  assert.equal(typeof execution.PhysicalActionRouterImpl, 'function');
  assert.equal(typeof backend.defaultKeyPath, 'function');
  assert.equal(typeof backend.healthSnapshot, 'function');
});

test('D-G59 发布产物保留窗口身份校验、端点映射与 X11/macOS 精确路由', async () => {
  const contractsModule = '../dist/physicalExecution/contracts.js';
  const adapterModule = '../dist/physicalExecution/adapter.js';
  const routerModule = '../dist/physicalExecution/router.js';
  const actionSchemaModule = '../dist/sandbox/actionSchema.js';
  const contracts = await import(contractsModule);
  const { PhysicalExecutionAdapterImpl } = await import(adapterModule);
  const { PhysicalActionRouterImpl } = await import(routerModule);
  const { validateActionChainInput } = await import(actionSchemaModule);

  assert.equal(contracts.isCanonicalNativeWindowId('win32:101'), true);
  assert.equal(contracts.isCanonicalNativeWindowId('x11:101'), true);
  assert.equal(contracts.isCanonicalNativeWindowId('macos:101'), true);
  for (const invalid of ['win32:0', 'x11:0', 'macos:0', 'win32:4294967296', 'x11:4294967296', 'macos:4294967296', '101', null]) {
    assert.equal(contracts.isCanonicalNativeWindowId(invalid), false);
  }
  assert.equal(validateActionChainInput([{ kind: 'switch_window', args: { windowId: 'x11:101' } }]).ok, true);
  assert.equal(validateActionChainInput([{ kind: 'switch_window', args: { windowId: 'macos:101' } }]).ok, true);
  assert.equal(validateActionChainInput([{ kind: 'switch_window', args: { windowId: 'x11:0' } }]).ok, false);
  assert.equal(validateActionChainInput([{ kind: 'switch_window', args: { windowId: 'macos:0' } }]).ok, false);

  const adapter = new PhysicalExecutionAdapterImpl();
  const calls: Array<{ path: string; body: unknown; signal?: AbortSignal }> = [];
  (adapter as any).callGet = async (path: string) => {
    calls.push({ path, body: undefined });
    return { ok: true, value: { method: 'native', windows: [] } };
  };
  (adapter as any).call = async (path: string, body: unknown, signal?: AbortSignal) => {
    calls.push({ path, body, signal });
    return { ok: true, value: { method: 'native', matched: 'Projects', keyword: 'x11:101', window_id: 'x11:101' } };
  };
  const signal = new AbortController().signal;
  assert.equal((await adapter.getWindows()).ok, true);
  assert.equal((await adapter.switchWindowById({ windowId: 'x11:101', signal })).ok, true);
  assert.deepEqual(calls, [
    { path: '/windows', body: undefined },
    { path: '/switch_window_by_id', body: { window_id: 'x11:101' }, signal },
  ]);

  for (const windowId of ['x11:101', 'macos:101']) {
    let exactCalls = 0;
    let titleCalls = 0;
    let hotkeyCalls = 0;
    const routerAdapter = {
      switchWindowById: async ({ windowId: received }: { windowId: string }) => {
        exactCalls++;
        assert.equal(received, windowId);
        return { ok: true, value: {
          method: 'native', matched: 'Projects', keyword: received, window_id: received,
        } };
      },
      switchWindow: async () => { titleCalls++; return { ok: true, value: {
        method: 'native', matched: 'Projects', keyword: 'Projects',
      } }; },
      pressHotkey: async () => { hotkeyCalls++; return { ok: true, value: {} } },
    };
    const routed = await new PhysicalActionRouterImpl(routerAdapter as never)
      .dispatch({ kind: 'switch_window', args: { windowId } }, 1);
    assert.equal(routed.failure, undefined);
    assert.deepEqual({ exactCalls, titleCalls, hotkeyCalls }, { exactCalls: 1, titleCalls: 0, hotkeyCalls: 0 });
  }
});

test('0.10.0 集成：wait_change 握手/超时 + deep_l1 贯通 + 版本闸（真服务，合成屏）', { skip: HOSTED_COVERAGE_SKIP }, async () => {
  if (!(await pythonDepsAvailable())) {
    console.log('[v090-integration] SKIP: python deps (fastapi/uvicorn/numpy/PIL) unavailable');
    return;
  }
  const workDir = mkdtempSync(join(tmpdir(), 'dsh-v090-'));
  const keyPath = join(workDir, 'test.key');
  // 密钥与 capToken.ensureKey 同构（32 随机字节 hex —— 服务端 bootstrap 读同格式）
  writeFileSync(keyPath, Array.from({ length: 32 }, () => Math.floor(Math.random() * 256).toString(16).padStart(2, '0')).join(''), { flag: 'wx' });
  try {
    const svc = await bootService(keyPath);
    try {
      const adapter = createPhysicalExecution({
        baseUrl: svc.baseUrl, timeoutMs: 8000, keyPath, tokenTtlSeconds: 60, enableAuth: true,
      } as never);
      await adapter.init();

      // ③ 版本闸：0.9.0 感知能力现由 0.10.0 传输提供（新增输入保持租约）
      const h = await adapter.health();
      assert.ok(h.ok, 'health ok');
      assert.equal((h.value as any).version, '0.10.0', 'capability version 0.10.0');

      // ① wait_change 首帧握手：合成屏静止 ⇒ changed=false + 参考指纹非空
      const hs = await adapter.waitChange({ timeoutMs: 1200 });
      assert.ok(hs.ok, `wait_change handshake: ${JSON.stringify(hs)}`);
      assert.equal(hs.value.changed, false);
      assert.ok(typeof hs.value.dhash === 'string' && hs.value.dhash.length >= 16, '握手返回参考指纹');
      assert.equal(hs.value.distance, null, '握手无距离语义');
      // 静止屏超时：changed=false + 距离在容忍内（世界安静也是事实）
      const waitQuiet = () => adapter.waitChange({
        referenceDhash: hs.value.dhash!, minDistance: 24, timeoutMs: 2000, pollMs: 250,
      });
      let quiet = await waitQuiet();
      // Hosted runners occasionally let the final capture budget race the
      // quiet deadline. A fresh observation is still valid for a static
      // synthetic screen, so retry the observation before failing the gate.
      for (let attempt = 1; !quiet.ok && attempt < 3; attempt++) {
        await new Promise(resolve => setTimeout(resolve, 50));
        quiet = await waitQuiet();
      }
      assert.ok(quiet.ok, `wait_change quiet: ${JSON.stringify(quiet)}`);
      assert.equal(quiet.value.changed, false, '静止屏 ⇒ 安静超时');
      assert.ok(quiet.value.elapsed_ms >= 1000, `等待真实发生: ${quiet.value.elapsed_ms}ms`);

      // ② get_ui_tree deep_l1：旗贯通 + 形状合法（合成屏无 UIA ⇒ 空/降级皆合法）
      const tree = await adapter.getUiTree({ source: 'tree', funnelCeiling: 'L1', deepL1: true });
      assert.ok(tree.ok, `get_ui_tree deep_l1: ${JSON.stringify(tree)}`);
      const v = tree.value as any;
      assert.ok(Array.isArray(v.elements), 'elements 数组形状');
      assert.ok(['L1', 'L2', 'L3', 'empty'].includes(v.funnel_depth), `funnel_depth 合法: ${v.funnel_depth}`);

      // 旧路径零回归：deepL1 缺省（false）同形
      const treeLegacy = await adapter.getUiTree({ source: 'tree', funnelCeiling: 'L1' });
      assert.ok(treeLegacy.ok && Array.isArray((treeLegacy.value as any).elements), '缺省路径同形');
    } finally {
      await svc.kill();
    }
  } finally {
    try { rmSync(workDir, { recursive: true, force: true }); } catch { /* Windows 文件锁兜底 */ }
  }
});
