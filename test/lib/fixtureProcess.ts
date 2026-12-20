import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

// Each fixture owns a single, direct child. The first stdout line is its
// readiness receipt. Reap this exact process before reusing any state path.
export async function launchFixture(command: string, args: string[], env: NodeJS.ProcessEnv) {
  const child = spawn(command, args, { env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const closed = new Promise<void>(resolve => child.once('close', () => resolve()));
  const alive = () => !!child.pid && child.exitCode === null && child.signalCode === null;
  const stop = async (graceful = false) => {
    if (!alive()) return closed;
    if (!graceful) child.kill('SIGKILL');
    else child.kill('SIGTERM');
    const fallback = setTimeout(() => { if (alive()) child.kill('SIGKILL'); }, 1000);
    try { await closed; } finally { clearTimeout(fallback); }
  };
  let diagnostic = '';
  child.stderr.setEncoding('utf8').on('data', chunk => { diagnostic = (diagnostic + chunk).slice(-512); });
  const lines = createInterface({ input: child.stdout });
  let timer: NodeJS.Timeout | undefined;
  try {
    const ready = await new Promise<string>((resolve, reject) => {
      timer = setTimeout(() => reject(new Error(command + ' startup timed out')), 8000);
      child.on('error', reject);
      child.once('close', () => reject(new Error(command + ' exited before ready: ' + diagnostic)));
      lines.once('line', resolve);
    });
    if (!alive()) throw new Error(command + ' exited at startup: ' + diagnostic);
    return { pid: child.pid!, ready, alive, stop };
  } catch (error) {
    await stop();
    throw error;
  } finally {
    clearTimeout(timer);
    lines.close();
  }
}
