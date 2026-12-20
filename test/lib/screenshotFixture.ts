import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import type { ScreenshotResult } from '../../src/physicalExecution/contracts.ts';
import { resolvePythonBin } from '../../src/physicalExecution/pythonBin.ts';
import { allowMmapRoot } from '../../src/physicalExecution/shmReader.ts';

const fixture = fileURLToPath(new URL('../fixtures/seed_screenshot.py', import.meta.url));
interface SeededMeta extends ScreenshotResult {
  _expected_size: number;
  _expected_sha256: string;
}

export function assertScreenshot(bytes: Buffer, meta: SeededMeta) {
  assert.equal(bytes.length, meta._expected_size);
  assert.equal(createHash('sha256').update(bytes).digest('hex'), meta._expected_sha256);
}

export function seedScreenshot(transport: 'base64' | 'mmap-file' | 'shm', dir: string) {
  if (transport === 'mmap-file') allowMmapRoot(dir);
  const proc = spawn(resolvePythonBin(), [fixture, transport, dir], { stdio: ['pipe', 'pipe', 'inherit'] });
  let timer: NodeJS.Timeout;
  const metaPromise = new Promise<SeededMeta>((resolve, reject) => {
    let buffer = '';
    timer = setTimeout(() => reject(new Error('Python screenshot fixture timed out')), 15_000);
    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', (chunk: string) => {
      buffer += chunk;
      if (buffer.length > 128 * 1024) return reject(new Error('Oversized screenshot fixture receipt'));
      const end = buffer.indexOf('\n');
      if (end === -1) return;
      try {
        const meta: SeededMeta = JSON.parse(buffer.slice(0, end));
        assert.equal(meta.transport, transport);
        assert.match(meta._expected_sha256, /^[0-9a-f]{64}$/);
        resolve(meta);
      } catch (error) { reject(error); }
    });
    proc.once('error', reject);
    proc.stdout.once('error', reject);
    proc.stdin.once('error', reject);
    proc.once('close', code => reject(new Error('Python fixture closed before metadata, code ' + code)));
    proc.stdout.once('end', () => reject(new Error('Python fixture ended before metadata')));
  }).finally(() => clearTimeout(timer));
  return { proc, metaPromise };
}

export async function teardown(proc: ChildProcess) {
  if (!proc.pid || proc.exitCode !== null || proc.signalCode !== null) return;
  await new Promise<void>((resolve, reject) => {
    const kill = setTimeout(() => proc.kill('SIGKILL'), 3000);
    const deadline = setTimeout(() => reject(new Error('Screenshot fixture did not exit')), 5000);
    proc.once('close', (code, signal) => {
      clearTimeout(kill);
      clearTimeout(deadline);
      if (signal || code !== 0) reject(new Error('Screenshot fixture cleanup failed'));
      else resolve();
    });
    proc.stdin?.end();
  });
}
