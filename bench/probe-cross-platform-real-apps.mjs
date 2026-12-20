#!/usr/bin/env node
// Cross-platform native-application probe coordinator.
// Browser fallback is diagnostic only. The merged gate requires native editors.
import childProcess from 'node:child_process';
import { validateRealAppInputGateReport } from '../scripts/verify_real_app_input_gate_report.mjs';
import { readPreflightSnapshot, textEditBundles, textEditFields } from './textEditIdentity.mjs';
import { readMacTextEditReport, validateMacTextEditReport } from '../scripts/verify_macos_textedit_report.mjs';
import { linuxEditorGate, stopChildrenBounded } from './nativeEditorGates.mjs';
import { classifyWeakEnvironment } from './weakEnvironment.mjs';
import { observeNetworkBoundary } from './networkBoundary.mjs';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { evidenceCodeSha256 } from './evidenceCodeFingerprint.mjs';
import { discoverProbePage } from './probeCdpSession.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = process.argv[2]
  ? resolve(process.argv[2])
  : join(ROOT, 'bench', 'evidence', 'cross-platform-real-apps', 'report.json');
const WINDOWS_REPORT = process.argv[3]
  ? resolve(process.argv[3])
  : join(ROOT, 'bench', 'evidence', 'real-app-input-gate-e2e', 'probe.json');
const MAC_PREFLIGHT_REPORT = process.argv[4]
  ? resolve(process.argv[4])
  : join(ROOT, 'bench', 'evidence', 'cross-platform-real-apps', 'mac-preflight.json');
const MAC_TEXTEDIT_REPORT = process.argv[5]
  ? resolve(process.argv[5])
  : join(ROOT, 'bench', 'evidence', 'cross-platform-real-apps', 'macos-textedit.json');
const DIST_MANIFEST = join(ROOT, 'dist', '.manifest.json');
const currentPlatform = process.platform;
const sha256 = value => createHash('sha256').update(String(value), 'utf8').digest('hex');
const distManifestSha256 = sha256(readFileSync(DIST_MANIFEST, 'utf8'));
const evidenceCodeDigest = evidenceCodeSha256(ROOT);
const safeError = error => 'probe-error-' + sha256(error?.message ?? error).slice(0, 16);
const sleep = ms => new Promise(resolveSleep => setTimeout(resolveSleep, ms));
// Readiness and input are observable through window/CDP/file state. Poll once
// immediately, then back off up to a bounded interval until the deadline.
async function pollUntil(predicate, timeoutMs, { initialDelayMs = 5, maxDelayMs = 100, growth = 1.8 } = {}) {
  const deadline = performance.now() + timeoutMs;
  let delay = Math.max(0, initialDelayMs);
  while (true) {
    const budget = Math.floor(deadline - performance.now());
    if (budget <= 0) return null;
    const observed = await predicate(budget);
    if (observed && performance.now() <= deadline) return observed;
    const remaining = deadline - performance.now();
    if (remaining <= 0) return null;
    if (delay > 0) await sleep(Math.min(delay, remaining));
    delay = delay === 0 ? 1 : Math.min(maxDelayMs, Math.ceil(delay * growth));
  }
}

const browserCandidates = {
  win32: [
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  ],
  linux: ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser'],
  darwin: [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
  ],
};

function commandAvailable(candidate) {
  if (candidate.includes('/') || candidate.includes('\\')) return existsSync(candidate);
  const locator = currentPlatform === 'win32' ? 'where.exe' : 'which';
  try {
    const result = childProcess.spawnSync(locator, [candidate], { encoding: 'utf8', windowsHide: true });
    return result.status === 0;
  } catch {
    return false;
  }
}

function guiAvailable(platform) {
  if (platform === 'win32') return true;
  if (platform === 'linux') return Boolean(process.env.DISPLAY || process.env.WAYLAND_DISPLAY);
  if (platform === 'darwin' && currentPlatform === 'darwin') {
    const uid = process.getuid();
    const session = childProcess.spawnSync('/bin/launchctl', ['print', 'gui/' + uid], {
      stdio: 'ignore', timeout: 2000,
    });
    const owner = childProcess.spawnSync('/usr/bin/stat', ['-f', '%u', '/dev/console'], {
      encoding: 'utf8', timeout: 2000,
    });
    return session.status === 0 && owner.status === 0 && owner.stdout.trim() === String(uid);
  }
  return false;
}

function platformCapabilities(platform) {
  if (platform !== currentPlatform) return { textEditor: null, browser: null, gui: false };
  const editorCandidates = platform === 'win32'
    ? ['notepad.exe']
    : platform === 'linux'
      ? ['gedit', 'gnome-text-editor', 'kate', 'mousepad', 'xed']
      : platform === 'darwin' ? textEditBundles : [];
  return {
    textEditor: editorCandidates.find(commandAvailable) ?? null,
    browser: (browserCandidates[platform] ?? []).find(commandAvailable) ?? null,
    gui: guiAvailable(platform),
  };
}

function tempWritable() {
  let probe;
  try { probe = mkdtempSync(join(tmpdir(), 'dsh-environment-preflight-')); return true; }
  catch { return false; }
  finally { if (probe) rmSync(probe, { recursive: true, force: true }); }
}

function weakEnvironment(platform, capabilities) {
  const tools = platform === 'linux'
    ? ['xvfb-run', 'Xvfb', 'xauth', 'openbox', 'dbus-run-session', 'xdotool']
    : [];
  const networkBoundary = observeNetworkBoundary({ platform });
  const environment = classifyWeakEnvironment({
    platform,
    // Linux nativeEditorGate owns a private Xvfb session and reports its
    // display only after the gate starts. Treat that independently verified
    // private display as a graphical session for the environment verdict.
    graphicalSession: capabilities.gui === true || (platform === 'linux' && capabilities.privateDisplay === true),
    textEditorPresent: Boolean(capabilities.textEditor),
    browserPresent: Boolean(capabilities.browser),
    privateDisplayReady: platform !== 'linux' || tools.every(commandAvailable),
    automationReady: platform !== 'darwin' || existsSync('/usr/bin/osascript'),
    tempWritable: tempWritable(),
    processControl: typeof process.kill === 'function',
    isolatedProfile: platform === 'win32' || platform === 'linux',
    userProfileUntouched: true,
    // The browser is isolated and pointed at a loopback sink, but the probe
    // does not independently prove host-wide network isolation. Keep this
    // false so the receipt is explicitly DEGRADED instead of overstating it.
    loopbackOnly: networkBoundary.loopbackOnly,
    defaultRouteAbsent: networkBoundary.defaultRouteAbsent,
    networkDisabled: networkBoundary.networkDisabled,
  });
  return { ...environment, networkBoundary };
}

const exited = child => child.exitCode !== null || child.signalCode !== null;

async function waitForCdp(profile, pageUrl, child, timeoutMs = 15_000) {
  return await pollUntil(async remaining => {
    if (!child.pid || exited(child)) throw new Error('browser-exited-during-startup');
    return discoverProbePage(profile, pageUrl, remaining);
  }, timeoutMs);
}

async function runBrowserInputGate(platform, browser) {
  if (!guiAvailable(platform)) return { status: 'SKIP', reason: 'no-graphical-session', inputGateExecuted: false };
  if (!browser) return { status: 'SKIP', reason: 'no-supported-browser', inputGateExecuted: false };
  const started = process.hrtime.bigint();
  const temp = mkdtempSync(join(tmpdir(), 'dsh-cross-platform-browser-'));
  const profile = join(temp, 'profile');
  let server;
  let child;
  let session;
  let dispatched = false;
  try {
    mkdirSync(profile, { recursive: true });
    const title = `DSH Cross Platform ${process.pid}`;
    const marker = `DSH-${platform.toUpperCase()}-${process.pid}-${Date.now()}`;
    const world = { ready: false, events: 0, typed: '' };
    const page = `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title></head><body>
      <label for="value">Input gate</label><input id="value" autocomplete="off" spellcheck="false">
      <script>
        const report = (path, body) => fetch(path, { method: 'POST', headers: {'content-type':'application/json'}, body: JSON.stringify(body) }).catch(() => {});
        addEventListener('load', () => report('/ready', { ready: true }));
        document.querySelector('#value').addEventListener('input', event => report('/event', { value: event.target.value }));
      </script></body></html>`;
    server = createServer((req, res) => {
      if (req.method === 'GET' && req.url === '/health') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ready: world.ready }));
        return;
      }
      if (req.method === 'POST' && (req.url === '/ready' || req.url === '/event')) {
        const chunks = [];
        req.on('data', chunk => chunks.push(chunk));
        req.on('end', () => {
          try {
            const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
            if (req.url === '/ready') world.ready = body.ready === true;
            if (req.url === '/event') { world.events += 1; world.typed = String(body.value ?? ''); }
            res.writeHead(204);
          } catch {
            res.writeHead(400);
          }
          res.end();
        });
        return;
      }
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(page);
    });
    await new Promise((resolveListen, rejectListen) => {
      server.once('error', rejectListen);
      server.listen(0, '127.0.0.1', resolveListen);
    });
    const pageUrl = `http://127.0.0.1:${server.address().port}/`;
    const args = [
      `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check',
      '--disable-background-networking', '--disable-component-update', '--disable-sync',
      '--disable-extensions', '--remote-debugging-port=0', '--remote-debugging-address=127.0.0.1',
      '--proxy-server=http://127.0.0.1:9', `--app=${pageUrl}`,
    ];
    child = childProcess.spawn(browser, args, { stdio: ['ignore', 'ignore', 'ignore'], windowsHide: true });
    child.on('error', () => { /* readiness will fail */ });
    const cdp = await waitForCdp(profile, pageUrl, child);
    if (!cdp) return { status: 'FAIL', reason: 'browser-cdp-page-not-ready', inputGateExecuted: false };
    const ready = await pollUntil(() => world.ready, 5_000, { initialDelayMs: 1, maxDelayMs: 25 });
    if (!ready) return { status: 'FAIL', reason: 'browser-page-ready-event-missing', inputGateExecuted: false };
    session = cdp.open({ title, mode: 'diagnostic' });
    await session.ground();
    const dispatchStarted = process.hrtime.bigint();
    const groundingMs = Number(dispatchStarted - started) / 1e6;
    await session.focus();
    if (exited(child) || world.events !== 0)
      return { status: 'FAIL', reason: 'browser-focus-refused', inputGateExecuted: false };
    await session.insertText(marker, () => {
      if (exited(child) || world.events !== 0) throw new Error('browser-changed-before-dispatch');
      dispatched = true;
    });
    const verificationStarted = process.hrtime.bigint();
    const dispatchMs = Number(verificationStarted - dispatchStarted) / 1e6;
    const eventObserved = await pollUntil(() => world.events > 0, 5_000, { initialDelayMs: 1, maxDelayMs: 25 });
    const observedValue = await session.read();
    const ended = process.hrtime.bigint();
    const verificationMs = Number(ended - verificationStarted) / 1e6;
    const inputMs = Number(ended - started) / 1e6;
    const verified = eventObserved === true && world.events === 1 && world.typed === marker &&
      observedValue === marker && !exited(child);
    return {
      status: verified ? 'PASS' : 'FAIL',
      reason: verified ? undefined : 'browser-input-readback-mismatch',
      mode: 'native-browser-cdp-input-oracle', browserDigest: sha256(browser),
      pageTitleDigest: sha256(title), inputGateExecuted: true,
      latency: { inputMs: Math.round(inputMs * 100) / 100, scope: 'browser-fixture-to-readback', definition: 'isolated page creation through independent DOM readback' },
      phaseLatency: { scope: 'browser-fixture-to-readback', definition: 'isolated page creation through independent DOM readback',
        groundingMs: Number(groundingMs.toFixed(3)), dispatchMs: Number(dispatchMs.toFixed(3)),
        verificationMs: Number(verificationMs.toFixed(3)), totalMs: Number(inputMs.toFixed(3)) },
      inputGateArms: { focusRequested: true, cdpInputDispatched: true,
        independentPageEvent: eventObserved === true && world.events === 1, domReadback: observedValue === marker },
      observedTextDigest: sha256(observedValue), expectedTextDigest: sha256(marker),
      boundary: 'isolated browser process and page input oracle; host-level editor focus-denial gate remains pending',
    };
  } catch (error) {
    return { status: 'FAIL', reason: safeError(error), inputGateExecuted: dispatched };
  } finally {
    session?.close();
    if (server?.listening) {
      server.close();
      server.closeAllConnections();
    }
    // A kill request does not prove exit. Preserve the isolated directory
    // when it might still be in use and reject even a successful readback.
    if (child?.pid && !await stopChildrenBounded([child], exited, 2000)) {
      child.unref();
      return { status: 'FAIL', reason: 'browser-cleanup-unconfirmed', inputGateExecuted: dispatched };
    }
    rmSync(temp, { recursive: true, force: true, maxRetries: 4 });
  }
}

async function probePlatform(platform) {
  const capabilities = platformCapabilities(platform);
  if (platform !== currentPlatform) {
    return { platform, status: 'SKIP', reason: 'non-host-platform', capabilities,
      environment: weakEnvironment(platform, capabilities), inputGateExecuted: false };
  }
  if (platform === 'win32') {
    const environment = weakEnvironment(platform, capabilities);
    if (!existsSync(WINDOWS_REPORT)) return { platform, status: 'SKIP', reason: 'windows-evidence-missing', capabilities, environment, inputGateExecuted: false };
    try {
      const native = JSON.parse(readFileSync(WINDOWS_REPORT, 'utf8'));
      if (validateRealAppInputGateReport(native).length || native.runId !== process.env.DSH_EVIDENCE_RUN ||
          native.evidenceCodeSha256 !== evidenceCodeDigest || native.distManifestSha256 !== sha256(readFileSync(DIST_MANIFEST, 'utf8'))) {
        return { platform, status: 'FAIL', reason: 'windows-evidence-invalid-or-stale', capabilities, environment, inputGateExecuted: false };
      }
      return { platform, status: 'PASS', mode: 'delegated-full-input-gate', capabilities, inputGateExecuted: true,
        environment,
        sourceEvidenceDigest: native.evidenceDigest, latency: native.latency, probeTotalMs: native.probeTotalMs,
        emptyBufferRenamed: native.cleanup.emptyBufferRenamed };
    } catch (error) {
      return { platform, status: 'FAIL', reason: safeError(error), capabilities, environment, inputGateExecuted: false };
    }
  }
  if (platform === 'darwin') {
    const environment = weakEnvironment(platform, capabilities);
    const reject = reason => ({ platform, status: 'FAIL', reason, capabilities, environment, inputGateExecuted: false });
    if (!existsSync(MAC_PREFLIGHT_REPORT)) return reject('mac-preflight-missing');
    if (!existsSync(MAC_TEXTEDIT_REPORT)) return reject('macos-textedit-missing');
    try {
      const { report: macPreflight } = readPreflightSnapshot(MAC_PREFLIGHT_REPORT);
      const receipt = readMacTextEditReport(MAC_TEXTEDIT_REPORT);
      const errors = validateMacTextEditReport(receipt, { expectedRunId: process.env.DSH_EVIDENCE_RUN, preflight: macPreflight });
      if (errors.length || receipt.status !== 'PASS' || receipt.runId !== process.env.DSH_EVIDENCE_RUN ||
          receipt.distManifestSha256 !== distManifestSha256 || receipt.evidenceCodeSha256 !== evidenceCodeDigest ||
          !capabilities.gui || receipt.appDigest !== sha256(capabilities.textEditor) || environment.status === 'BLOCKED')
        return reject('macos-textedit-invalid-or-stale');
      return { platform, capabilities, environment, macPreflight,
        ...Object.fromEntries(textEditFields.map(key => [key, receipt[key]])),
        textEditEvidenceDigest: receipt.evidenceDigest, textEditReceipt: receipt };
    } catch (error) {
      return reject(safeError(error));
    }
  }
  const native = await linuxEditorGate(capabilities.textEditor, commandAvailable);
  if (native.checks?.privateDisplay) capabilities.privateDisplay = true;
  const environment = weakEnvironment(platform, capabilities);
  if (native.status !== 'SKIP') return { platform, capabilities, environment, ...native };
  const browser = await runBrowserInputGate(platform, capabilities.browser);
  return { platform, capabilities, environment, nativeUnavailable: native.reason, ...browser };
}

const report = {
  schema: 1,
  ...(process.env.DSH_EVIDENCE_RUN && { runId: process.env.DSH_EVIDENCE_RUN }),
  scope: 'cross-platform native application capability matrix with Windows, Linux and macOS editor gates and diagnostic browser fallback',
  host: { platform: currentPlatform, arch: process.arch, nodeVersion: process.version },
  distManifestSha256,
  evidenceCodeSha256: evidenceCodeDigest,
  platforms: [],
  boundary: { currentHostOnly: true, inputGateRequiredForPass: true, nonWindowsInputGatePending: true, userBrowserProfileTouched: false, crossPlatform: true },
};

try {
  for (const platform of ['win32', 'linux', 'darwin']) report.platforms.push(await probePlatform(platform));
  const current = report.platforms.find(item => item.platform === currentPlatform);
  report.status = current?.status === 'PASS' ? 'PASS' : current?.status === 'SKIP' ? 'SKIP' : 'FAIL';
  report.boundary.nonWindowsInputGatePending = !report.platforms
    .filter(item => item.platform !== 'win32')
    .some(item => item.inputGateExecuted === true && item.status === 'PASS');
} catch (error) {
  report.status = 'FAIL';
  report.error = safeError(error);
}
const persisted = { ...report, evidenceDigest: null };
persisted.evidenceDigest = sha256(JSON.stringify(persisted));
mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, JSON.stringify(persisted, null, 2) + '\n', 'utf8');
console.log(JSON.stringify(persisted));
if (report.status === 'FAIL') process.exitCode = 1;
