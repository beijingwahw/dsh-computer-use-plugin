// Dedicated interactive Windows test host only. Use the project's service
// manager to own the key, service process and mmap directory for this run.
import { createServer } from 'node:net';
import { once } from 'node:events';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { PhysicalServiceManager } from '../src/physicalExecution/serviceManager.ts';
import { selectionErrors } from '../scripts/test_execution.mjs';

if (process.platform !== 'win32') throw new Error('Requires Windows');
const filters = selectionErrors([], process.env.NODE_OPTIONS);
if (filters.length) throw new Error(filters.join('\n'));
const probe = createServer();
probe.listen(0, '127.0.0.1');
await once(probe, 'listening');
const tcpPort = probe.address().port;
probe.close();
await once(probe, 'close');
process.env.DSH_PYTHON = resolve('python_service/.venv/Scripts/python.exe');
// A Windows venv redirector and its interpreter have different PIDs. Run
// the stdlib Tk fixture directly so the child owns the window and receipt.
const base = spawnSync(process.env.DSH_PYTHON, ['-c', 'import sys;print(sys._base_executable)'],
  { encoding: 'utf8', windowsHide: true });
if (base.status !== 0 || !base.stdout?.trim()) throw new Error('Missing Tk interpreter');
const manager = new PhysicalServiceManager({
  tcpPort, env: { DSH_PHYSICAL_TCP_HOST: '127.0.0.1', DSH_PHYSICAL_DISPATCH_FENCING: 'true' },
});
try {
  const service = await manager.start();
  if (!service.ok) throw new Error(service.error.detail);
  const result = spawnSync(process.execPath, [
    '--test', '--test-reporter=spec', '--import', './test/register.mjs', 'test/realMachineWin.bench.ts',
  ], {
    env: { ...process.env, DSH_PYTHON: base.stdout.trim(), DSH_REAL_WINDOWS: '1', DSH_PHYSICAL_BASE_URL: service.baseUrl,
      DSH_PHYSICAL_KEY_PATH: service.keyPath, DSH_PHYSICAL_MMAP_DIR: service.mmapDir },
    stdio: 'inherit',
  });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
} finally {
  await manager.dispose();
}
