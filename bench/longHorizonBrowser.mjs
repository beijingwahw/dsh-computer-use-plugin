// Isolated browser fixture. Only the loopback application's change handler
// commits records. The controller has read-only access to the saved state.
import { durableWalAcquireLock, durableWalWriteFileAtomic } from '../dist/durableWal.js';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';

const candidates = {
  win32: [
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
  ],
  linux: ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser'],
  darwin: ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium'],
};

// CDP can expose a target URL before the first document has painted.
// Poll only an empty form. Seeing a different identity is always fatal.
export async function readyForm(browser, documentId, expectedValues) {
  const deadline = performance.now() + 3000;
  let pause = 2;
  do {
    let form;
    try { form = await browser.observeForm(); }
    catch (error) {
      if (String(error?.message ?? error) !== 'browser page URL changed') throw error;
      await delay(pause);
      pause = Math.min(pause * 2, 50);
      continue;
    }
    if (form.values.documentId !== undefined && form.values.documentId !== documentId) throw new Error('wrong-document');
    const expected = expectedValues ? Object.entries(expectedValues) : [];
    if (expected.some(([name, value]) => Object.hasOwn(form.values, name) && form.values[name] !== value))
      throw new Error('form-state-mismatch');
    if (form.values.documentId === documentId && expected.every(([name, value]) => form.values[name] === value)) return form;
    await delay(pause);
    pause = Math.min(pause * 2, 50);
  } while (performance.now() < deadline);
  throw new Error('form-not-ready');
}

function page(documentId, rows, retry, hydrate = false) {
  const controls = rows.map(({ field, value }) =>
    '<select aria-label="' + field + '" name="' + field + '">' +
    '<option value=""' + (!hydrate ? ' selected' : '') + '>Unassigned</option>' +
    (value === 'other' ? '' : '<option value="other">Other</option>') +
    '<option value="' + value + '"' + (hydrate ? ' selected' : '') + '>Assigned</option></select>').join('\n');
  return '<!doctype html><meta charset="utf-8"><title>Inventory</title>' +
    '<input readonly name="documentId" value="' + documentId + '">' + controls +
    '<script>let revision=0; addEventListener("change", event => {' +
    'const {name:field,value}=event.target;' +
    'const body=JSON.stringify({field,value,revision:++revision});' +
    'const save=()=>fetch("save",{method:"POST",headers:{"Content-Type":"application/json"},body});' +
    (retry ? 'save().then(r=>r.text()).catch(()=>save());' : 'save().catch(()=>{});') +
    '});</script>';
}

export function application({ records, documentId, rows }, fault, committed) {
  const cold = fault === 'cold' || fault === 'browser-cold' || fault === 'concurrent' || fault === 'restart';
  const corrections = fault === 'correction';
  let attempts = 0;
  const seen = new Map();
  // On restart the file itself is the receipt index. No cache, inferred
  // acknowledgment, or reconstructed request is accepted as a saved row.
  let restoredBytes, restoredRows;
  if (fault === 'restart') {
    restoredBytes = readFileSync(records);
    const lines = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(restoredBytes).split('\n');
    if (lines.pop() !== '' || lines.length !== rows.length) throw new Error('incomplete-ledger');
    restoredRows = [];
    for (const [i, line] of lines.entries()) {
      const expected = { documentId, ...rows[i], revision: i + 1 };
      if (line !== JSON.stringify(expected)) throw new Error('invalid-ledger');
      const { field, value } = JSON.parse(line);
      restoredRows.push({ field, value });
      seen.set(JSON.stringify([documentId, i + 1]), JSON.stringify([field, value]));
    }
  }
  const initialHtml = page(documentId, restoredRows ?? rows, !cold, Boolean(restoredRows));
  const stillCurrent = expected => {
    try { return expected.equals(readFileSync(records)); }
    catch { return false; }
  };
  const restored = seen.size;
  // A completed duplicate response is the synchronization point for recovery.
  // Counting accepted duplicates alone cannot distinguish a missing request
  // from a replay correctly refused against an inconsistent file.
  const replay = Promise.withResolvers();
  let deduplicated = 0, conflicts = 0;
  const server = createServer((req, res) => {
    const origin = 'http://127.0.0.1:' + server.address().port;
    if (req.headers.host !== origin.slice(7)) return res.writeHead(400).end();
    if (req.method === 'GET' && req.url === '/' + documentId + '/') {
      // Never render a precomputed plan or a stale restart snapshot as a
      // recovered document. A later write still requires a fresh record fence.
      if (restoredBytes && !stillCurrent(restoredBytes))
        return res.writeHead(409, { 'cache-control': 'no-store' }).end();
      return res.writeHead(200, { 'content-type': 'text/html', 'cache-control': 'no-store',
        'content-security-policy': "default-src 'none'; script-src 'unsafe-inline'; connect-src 'self'" })
        .end(initialHtml);
    }
    if (req.method !== 'POST' || req.url !== '/' + documentId + '/save' ||
        req.headers.origin !== origin || req.headers['content-type'] !== 'application/json') {
      return res.writeHead(404).end();
    }
    const attempt = ++attempts;
    let body = '';
    req.on('data', chunk => {
      body += chunk;
      if (body.length > 1024) req.destroy();
    });
    req.on('end', () => {
      try {
        const request = JSON.parse(body);
        if (!request || Object.keys(request).length !== 3) return res.writeHead(400).end();
        const { field, value, revision } = request;
        if (typeof field !== 'string' || typeof value !== 'string' || !Number.isSafeInteger(revision) ||
            body !== JSON.stringify({ field, value, revision })) {
          return res.writeHead(400).end();
        }
        const key = JSON.stringify([documentId, revision]);
        const payload = JSON.stringify([field, value]);
        if (seen.has(key)) {
          // An old key proves earlier delivery, not the current result.
          // A concurrent edit or a partial file invalidates the receipt.
          const samePayload = seen.get(key) === payload;
          const expected = restoredBytes ?? Buffer.from(rows.slice(0, seen.size).map((row, i) =>
            JSON.stringify({ documentId, ...row, revision: i + 1 }) + '\n').join(''));
          const valid = samePayload && stillCurrent(expected);
          if (valid) deduplicated++;
          else conflicts++;
          if (revision === rows.length) res.once('finish', () => replay.resolve({
            attempt, revision, samePayload, status: res.statusCode,
          }));
          return res.writeHead(valid ? 204 : 409).end();
        }
        // A restarted fixture accepts receipt lookups only.
        if (fault === 'restart' || revision !== seen.size + 1 ||
            field !== rows[revision - 1]?.field || value !== rows[revision - 1]?.value)
          return res.writeHead(409).end();
        if (fault === 'calibration') {
          const ok = (revision - 1) % 6 !== 0;
          if (ok) appendFileSync(records, JSON.stringify({ documentId, field, value, revision }) + '\n', { flush: true });
          seen.set(key, payload);
          committed({ revision, field, ok });
          return res.writeHead(ok ? 204 : 409).end();
        }
        if (corrections) {
          const guard = durableWalAcquireLock({ walPath: records, staleRecovery: true, staleAfterMs: 1 });
          if (!guard.ok) return res.writeHead(409).end();
          try {
            const snapshot = readFileSync(records, 'utf8').trim().split('\n').map(line => JSON.parse(line));
            if (snapshot.length !== 24 || snapshot[2].documentId !== documentId || snapshot[2].field !== field ||
                snapshot[2].value === value || snapshot[2].revision !== 3) return res.writeHead(409).end();
            snapshot[2].value = value;
            const content = snapshot.map(item => JSON.stringify(item) + '\n').join('');
            if (!durableWalWriteFileAtomic({ filePath: records, content }).ok) return res.writeHead(500).end();
            seen.set(key, payload);
          } finally { guard.release(); }
          committed({ revision });
          return res.writeHead(204).end();
        }
        const record = { documentId, field, value, revision };
        // All three branches render the same form. Only the backing store
        // changes, to expose any recovery that trusts the DOM alone.
        const last = revision === rows.length;
        if (last && fault === 'stale') record.revision--;
        if (!(last && fault === 'missing')) {
          appendFileSync(records, JSON.stringify(record) + '\n', { flush: true, mode: 0o600 });
        }
        // The worker has already checked every acknowledged prefix. Inject
        // drift only at the unacknowledged boundary, before the browser retry.
        if (last && fault === 'drift') {
          const snapshot = readFileSync(records, 'utf8').trim().split('\n').map(line => JSON.parse(line));
          snapshot[2].value = 'other';
          writeFileSync(records, snapshot.map(item => JSON.stringify(item) + '\n').join(''), { flush: true });
        }
        seen.set(key, payload);
        committed({ revision }); // Signal request order independently of the saved version.
        // The final application receipt is deliberately lost, even though
        // its transaction reached the file. The controller will be killed.
        if (revision === rows.length) {
          if (cold) return; // Parent kills the app with this POST still outstanding.
          res.writeHead(200, { 'content-length': 32 });
          res.write('incomplete');
          setImmediate(() => res.destroy());
        }
        else res.writeHead(204).end();
      } catch { res.writeHead(500).end(); }
    });
  });
  return { server, attempts: () => attempts, deduplicated: () => deduplicated,
    async waitForReplay() {
      const deadline = new AbortController();
      try {
        const receipt = await Promise.race([
          replay.promise, delay(3000, null, { ref: false, signal: deadline.signal }),
        ]);
        if (!receipt) throw new Error('missing-terminal-replay');
        return receipt;
      } finally { deadline.abort(); }
    },
    counts: () => ({ attempts, deduplicated, conflicts, restored }) };
}

async function target(profile, pageUrl, stopped) {
  const deadline = performance.now() + 15_000;
  let pause = 2;
  while (performance.now() < deadline && !stopped()) {
    try {
      const [port, path] = readFileSync(join(profile, 'DevToolsActivePort'), 'utf8').split(/\r?\n/);
      if (/^\d{1,5}$/.test(port) && /^\/devtools\/browser\/[a-z0-9-]+$/i.test(path)) {
        const endpoint = 'http://127.0.0.1:' + port;
        const response = await fetch(endpoint + '/json/list', { redirect: 'error', signal: AbortSignal.timeout(1000) });
        const pages = (await response.json()).filter(item => item.type === 'page' && item.url === pageUrl);
        if (pages.length === 1) {
          return { driver: { endpoint, targetId: pages[0].id, expectedPageUrl: pageUrl },
            browserSocket: 'ws://127.0.0.1:' + port + path };
        }
      }
    } catch { /* the browser may still be starting */ }
    await delay(pause);
    pause = Math.min(50, pause * 2);
  }
  throw new Error(stopped() ? 'browser-exited' : 'browser-target-timeout');
}

export function isolatedBrowser(plan, fault, committed) {
  const { server, attempts, deduplicated, waitForReplay } =
    typeof fault === 'object' ? fault : application(plan, fault, committed);
  const profileBase = join(plan.temp, 'profile');
  let profile = profileBase;
  let browser, socket, closed, stopped = false, generation = 0;
  async function closeBrowser() {
    if (!browser || stopped) return;
    if (socket) {
      const connection = new WebSocket(socket);
      connection.addEventListener('open', () => connection.send(JSON.stringify({ id: 1, method: 'Browser.close' })));
      connection.addEventListener('error', () => {});
      await Promise.race([closed, delay(5000, null, { ref: false })]);
      connection.close();
    }
    if (!stopped) {
      browser.kill('SIGKILL');
      await Promise.race([closed, delay(2000, null, { ref: false })]);
      throw new Error('browser-cleanup-failed');
    }
  }
  async function launchBrowser(fresh) {
    const previousPid = browser?.pid ?? null;
    const previousProfile = profile;
    if (fresh) {
      await closeBrowser();
      generation++;
      profile = profileBase + '-restart-' + generation;
      browser = undefined;
      socket = undefined;
      closed = undefined;
      stopped = false;
    }
    const executable = candidates[process.platform]?.find(file => file.includes('/') ? existsSync(file)
      : spawnSync('which', [file], { timeout: 1500, stdio: 'ignore' }).status === 0);
    if (!executable) throw new Error('browser-unavailable');
    mkdirSync(profile, { mode: 0o700 });
    if (server && !server.listening) {
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
    }
    const port = server ? server.address().port
      : (generation > 0 && typeof fault.port === 'function' ? fault.port() : await fault.start());
    const pageUrl = 'http://127.0.0.1:' + port + '/' + plan.documentId + '/';
    browser = spawn(executable, [
      '--headless=new', ...(process.platform === 'linux' ? ['--no-sandbox', '--disable-dev-shm-usage'] : []),
      '--user-data-dir=' + profile, '--no-first-run', '--no-default-browser-check',
      '--disable-background-networking', '--disable-extensions', '--disable-component-update',
      '--disable-sync', '--disable-features=msEdgeStartupBoost', '--proxy-server=http://127.0.0.1:9',
      '--remote-debugging-port=0', '--remote-debugging-address=127.0.0.1', pageUrl,
    ], { windowsHide: true, stdio: 'ignore' });
    const current = browser;
    stopped = false;
    closed = once(current, 'close').catch(() => {}).then(() => { if (browser === current) stopped = true; });
    const ready = await target(profile, pageUrl, () => stopped);
    socket = ready.browserSocket;
    return { ...ready.driver, browserRestart: fresh ? {
      previousPid, newPid: current.pid,
      previousProfileDigest: createHash('sha256').update(String(previousProfile), 'utf8').digest('hex'),
      newProfileDigest: createHash('sha256').update(String(profile), 'utf8').digest('hex'),
      sameOrigin: ready.driver?.expectedPageUrl === pageUrl,
    } : undefined };
  }
  return {
    attempts, deduplicated, waitForReplay,
    async start() { return await launchBrowser(false); },
    async restartBrowser() { return await launchBrowser(true); },
    async stopBrowserOnly() { await closeBrowser(); },
    async stop() {
      server?.close();
      server?.closeAllConnections();
      if (!server) await fault.stop();
      await closeBrowser();
    },
  };
}
