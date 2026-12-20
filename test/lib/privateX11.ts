import { execFileSync, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolvePythonBin } from '../../src/physicalExecution/pythonBin.ts';
import { launchFixture } from './fixtureProcess.ts';
import type { CleanerDriver } from './recordCleaner.ts';

export function realWorldSkipReason(): false | string {
  let reason = '';
  if (process.platform !== 'linux') reason = 'Private X11 benchmark requires Linux';
  else {
    try {
      execFileSync('which', ['Xvfb', 'xdotool', 'import'], { stdio: 'ignore', timeout: 3000 });
      execFileSync(resolvePythonBin(), ['-c', 'import tkinter'], { stdio: 'ignore', timeout: 5000 });
    } catch {
      reason = 'Missing Xvfb, xdotool, ImageMagick import or Python tkinter';
    }
  }
  if (reason && process.env.DSH_REAL_X11 === '1') throw new Error(reason);
  return reason || false;
}

// The server chooses and locks a free display atomically. No caller-supplied
// DISPLAY or Xauthority is used, including when two suites start concurrently.
export async function privateX11(): Promise<CleanerDriver> {
  const home = mkdtempSync(join(tmpdir(), 'd7-x11-'));
  const auth = join(home, 'Xauthority');
  const env = { ...process.env, DISPLAY: '', HOME: home, XAUTHORITY: auth };
  let server: Awaited<ReturnType<typeof launchFixture>> | undefined;
  async function dispose() {
    await server?.stop(true);
    rmSync(home, { recursive: true, force: true });
  }
  try {
    // Xauthority FamilyWild, empty address and display number. Only this
    // private file carries the cookie, including before -displayfd is known.
    writeFileSync(auth, Buffer.concat([
      Buffer.from([0xff, 0xff, 0, 0, 0, 0, 0, 18]), Buffer.from('MIT-MAGIC-COOKIE-1'),
      Buffer.from([0, 16]), randomBytes(16),
    ]), { mode: 0o600 });
    server = await launchFixture('Xvfb', [
      '-displayfd', '1', '-screen', '0', '800x600x24', '-nolisten', 'tcp', '-noreset', '-auth', auth,
    ], env);
    if (!/^\d+$/.test(server.ready)) throw new Error('Invalid Xvfb display number');
    env.DISPLAY = ':' + server.ready;
    function run(command: string, args: string[]) {
      if (!server?.alive()) throw new Error('Private X server exited');
      return execFileSync(command, args, { env, timeout: 5000, maxBuffer: 16 * 1024 * 1024 });
    }
    const geometry = ['getdisplaygeometry'];
    const denied = spawnSync('xdotool', geometry, {
      env: { ...env, XAUTHORITY: '/dev/null' }, stdio: 'ignore', timeout: 3000,
    });
    if (denied.error || denied.signal || !denied.status || run('xdotool', geometry).toString().trim() !== '800 600')
      throw new Error('Private X11 authorization or geometry check failed');
    return {
      env, dispose,
      capture: () => run('import', ['-window', 'root', 'png:-']),
      click(x, y) {
        run('xdotool', ['mousemove', String(x), String(y), 'mousedown', '1', 'mouseup', '1']);
      },
    };
  } catch (error) {
    await dispose();
    throw error;
  }
}
