// Linux keyboard input runs inside a private X server. TextEdit receives
// application events only, with no global shortcuts or front-window lookup.
import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { closeSync, constants, existsSync, fstatSync, mkdtempSync, mkdirSync, openSync, readFileSync,
  writeFileSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';

const self = fileURLToPath(import.meta.url);
const digest = value => createHash('sha256').update(value).digest('hex');
const ms = start => Number((performance.now() - start).toFixed(2));
const fail = reason => ({ status: 'FAIL', inputGateExecuted: false, reason });
const skip = reason => ({ status: 'SKIP', inputGateExecuted: false, reason });

// TCC/Apple Events permission is checked with a read-only query before the
// marker document is created. This keeps a denied automation grant from
// reaching the mutating part of the TextEdit probe.
export function textEditAutomationPermission() {
  if (!existsSync('/usr/bin/osascript')) return false;
  const result = spawnSync('/usr/bin/osascript', [
    '-e', 'tell application id "com.apple.TextEdit" to get name',
  ], { encoding: 'utf8', timeout: 5000 });
  return result.error === undefined && result.status === 0 && /^TextEdit(?:\r?\n)?$/.test(result.stdout ?? '');
}

// Supply text at creation so a stale reference cannot redirect a later write.
// A lost response can mean that close already ran. On any error, propagate
// the failure without guessing which window to clean or replaying a close.
export const textEditScript = [
  'use framework "Foundation"',
  'use scripting additions',
  'on clockSeconds()',
  "return (current application's NSProcessInfo's processInfo()'s systemUptime()) as real",
  'end clockSeconds',
  'on microsecondsBetween(firstTick, lastTick)',
  'return (round ((lastTick - firstTick) * 1000000)) as text',
  'end microsecondsBetween',
  'on run argv',
  'set startTick to my clockSeconds()',
  'set probeMarker to item 1 of argv',
  'set expectedEditorPath to item 2 of argv',
  'set probeWindowID to missing value',
  'considering case',
  'set actualEditorPath to POSIX path of (path to application id "com.apple.TextEdit")',
  'if actualEditorPath is not expectedEditorPath and actualEditorPath is not (expectedEditorPath & "/") then error "TextEdit identity changed"',
  'end considering',
  'tell application id "com.apple.TextEdit"',
  'if (get name) is not "TextEdit" then error "TextEdit automation denied"',
  '-- editorIdentityVerified is established by the exact path check above',
  'set documentCountBefore to count of documents',
  'set idsBefore to id of every window',
  'set dispatchTick to my clockSeconds()',
  'set probeDocument to make new document with properties {text:probeMarker}',
  'set readTick to my clockSeconds()',
  'set documentCountDuring to count of documents',
  'if documentCountDuring is not (documentCountBefore + 1) then error "document count changed"',
  'set idsDuring to id of every window',
  'if (count idsDuring) is not ((count idsBefore) + 1) then error "window count changed"',
  'repeat with itemID in idsDuring',
  'set candidateID to contents of itemID',
  'if idsBefore does not contain candidateID then',
  'if (class of candidateID) is not integer then error "invalid window id"',
  'if candidateID < 1 then error "invalid window id"',
  'if probeWindowID is not missing value then error "ambiguous new window"',
  'set probeWindowID to candidateID',
  'end if',
  'end repeat',
  'if probeWindowID is missing value then error "no new window"',
  'if (get document of window id probeWindowID) is not probeDocument then error "document changed"',
  'if (get path of document of window id probeWindowID) is not missing value then error "document saved"',
  'set observedValue to (text of document of window id probeWindowID) as text',
  'considering case',
  'if observedValue is not probeMarker then error "probe ownership lost"',
  'end considering',
  'if (id of observedValue) is not (id of probeMarker) then error "probe text changed"',
  'set closeTick to my clockSeconds()',
  'close document of window id probeWindowID saving no',
  'set documentCountAfter to count of documents',
  'if documentCountAfter is not documentCountBefore then error "document cleanup failed"',
  'set idsAfter to id of every window',
  'if (count idsAfter) is not (count idsBefore) or idsAfter contains probeWindowID then error "window cleanup failed"',
  'repeat with itemID in idsBefore',
  'if idsAfter does not contain (contents of itemID) then error "window changed"',
  'end repeat',
  'end tell',
  'set endTick to my clockSeconds()',
  'set counts to (documentCountBefore as text) & "|" & (documentCountDuring as text) & "|" & (documentCountAfter as text)',
  'set inputTimes to (my microsecondsBetween(startTick, dispatchTick)) & "|" & (my microsecondsBetween(dispatchTick, readTick))',
  'set outputTimes to (my microsecondsBetween(readTick, closeTick)) & "|" & (my microsecondsBetween(closeTick, endTick))',
  'return "created|" & observedValue & "|" & counts & "|window-closed|" & inputTimes & "|" & outputTimes',
  'end run',
].join('\n');

export function textEditGate(editor, gui) {
  if (process.platform !== 'darwin' || !gui) return skip('no-graphical-session');
  if (!editor) return skip('no-textedit');
  if (!existsSync('/usr/bin/osascript')) return skip('no-osascript');
  if (!['/System/Applications/TextEdit.app', '/Applications/TextEdit.app'].includes(editor))
    return fail('textedit-invalid-path');
  const marker = 'DSH-MAC-TEXTEDIT-' + randomBytes(16).toString('hex');
  let expectedEditorPath;
  try { expectedEditorPath = realpathSync(editor); } catch { return fail('textedit-invalid-path'); }
  if (editor !== expectedEditorPath) return fail('textedit-invalid-path');
  const started = performance.now();
  const result = spawnSync('/usr/bin/osascript', ['-e', textEditScript, marker, expectedEditorPath], {
    encoding: 'utf8', timeout: 30_000,
  });
  const latencyMs = ms(started);
  if (result.error || result.status !== 0) {
    // Avoid logging application errors, which can contain private document data.
    const reason = result.error?.code === 'ETIMEDOUT' ? 'textedit-timeout' :
      /\(-1743\)/.test(result.stderr) ? 'textedit-automation-denied' : 'textedit-probe-failed';
    return { ...fail(reason), latencyMs, cleanupVerified: false };
  }
  return parseTextEditReceipt(result.stdout, marker, editor, latencyMs);
}

export function parseTextEditReceipt(output, marker, editor, latencyMs) {
  const fields = String(output).replace(/\r?\n$/, '').split('|');
  const [created, observed, before, during, after, closed, ...timings] = fields;
  const microseconds = timings.reduce((sum, n) => sum + Number(n), 0);
  if (fields.length !== 10 || created !== 'created' || closed !== 'window-closed' || observed !== marker ||
      !/^DSH-MAC-TEXTEDIT-[a-f0-9]{32}$/.test(marker) ||
      !['/System/Applications/TextEdit.app', '/Applications/TextEdit.app'].includes(editor) ||
      ![before, during, after, ...timings].every(n => /^(0|[1-9]\d*)$/.test(n) && Number.isSafeInteger(Number(n))) ||
      Number(during) !== Number(before) + 1 || before !== after ||
      !Number.isFinite(latencyMs) || latencyMs < 0.01 || latencyMs > 30_000 ||
      timings.some(n => n === '0') || microseconds > Math.round(latencyMs * 1000) + 7) {
    return { ...fail('textedit-readback-or-cleanup-mismatch'), cleanupVerified: false };
  }
  // AppleScript measures the four application phases in monotonic µs. Keep
  // process startup/exit in the outer latency so it is never credited to input.
  const [groundingMs, dispatchMs, verificationMs, cleanupMs] = timings.map(n => Number(n) / 1000);
  const totalMs = Number(latencyMs.toFixed(2));
  return {
    status: 'PASS', mode: 'native-textedit-applescript-input-gate', inputGateExecuted: true,
    latencyMs: totalMs, appDigest: digest(editor),
    phaseLatency: { groundingMs, dispatchMs, verificationMs, cleanupMs, totalMs,
      scope: 'textedit-process-through-close', definition: 'TextEdit process startup through verified close',
      hostOverheadMs: Math.max(0, Math.round(totalMs * 1000) - microseconds) / 1000 },
    documentCountBefore: Number(before), documentCountDuring: Number(during), documentCountAfter: Number(after),
    unsavedDocumentClosed: true, observedTextDigest: digest(observed), expectedTextDigest: digest(marker),
    checks: { applicationOpened: true, automationPermissionVerified: true, textWritten: true, readbackVerified: true,
      markerWrittenAtCreation: true, markerVerifiedBeforeClose: true, editorIdentityVerified: true,
      windowIdentityVerified: true, windowSetRestored: true,
      unsavedDocumentClosed: true, closeVerified: true, documentCountRestored: true },
  };
}

const flags = { gedit: ['--standalone'], mousepad: ['--disable-server'], kate: ['--new'],
  'gnome-text-editor': ['--standalone'], xed: ['--standalone'] };

export function linuxEditorGate(editor, available) {
  if (process.platform !== 'linux') return skip('non-linux-host');
  if (!Object.hasOwn(flags, editor)) return skip('no-supported-editor');
  for (const command of [editor, 'xvfb-run', 'Xvfb', 'xauth', 'openbox', 'dbus-run-session', 'xdotool']) {
    if (!available(command)) return skip('missing-' + command);
  }
  const started = performance.now();
  const temp = mkdtempSync(join(tmpdir(), 'dsh-private-x11-'));
  try {
    const env = { PATH: process.env.PATH, HOME: temp, TMPDIR: temp, DSH_PRIVATE_X11: '1', LANG: 'C.UTF-8',
      XDG_CONFIG_HOME: join(temp, 'config'), XDG_CACHE_HOME: join(temp, 'cache'),
      XDG_DATA_HOME: join(temp, 'data'), XDG_RUNTIME_DIR: join(temp, 'runtime'),
      GDK_BACKEND: 'x11', NO_AT_BRIDGE: '1', GSETTINGS_BACKEND: 'memory' };
    mkdirSync(env.XDG_RUNTIME_DIR, { mode: 0o700 });
    const result = spawnSync('xvfb-run', ['-a', '-s', '-screen 0 1280x800x24 -nolisten tcp -noreset',
      'dbus-run-session', '--', process.execPath, self, editor], {
      cwd: temp, env, encoding: 'utf8', timeout: 40_000, windowsHide: true,
    });
    if (result.error || result.signal || result.status !== 0) return {
      ...fail(result.error?.code === 'ETIMEDOUT' ? 'isolated-editor-session-timeout' : 'isolated-editor-session-failed'),
      sessionMs: ms(started), cleanupVerified: false,
    };
    const receipt = JSON.parse(result.stdout.trim().split(/\r?\n/).at(-1));
    return { ...receipt, sessionMs: ms(started) };
  } catch { return fail('isolated-editor-session-invalid'); }
  finally { rmSync(temp, { recursive: true, force: true }); }
}

async function waitUntil(predicate, reason, deadline) {
  // The predicate is sampled immediately and the first retry yields without
  // adding a millisecond timer. This trims the common compositor handoff while
  // retaining a bounded exponential backoff for slow or overloaded sessions.
  for (let delay = 0; ; delay = delay === 0 ? 1 : Math.min(50, delay * 2)) {
    if (performance.now() >= deadline) throw new Error(reason);
    const value = predicate();
    const remaining = deadline - performance.now();
    if (remaining <= 0) throw new Error(reason);
    if (value) return value;
    // The first retry is an event-loop handoff rather than a timer. Node's
    // zero-delay timer is clamped to roughly 1 ms and adds fixed latency to
    // every focus/readback proof. Later retries retain bounded backoff.
    if (delay === 0) await new Promise(resolveImmediate => setImmediate(resolveImmediate));
    else await sleep(Math.min(delay, remaining));
  }
}

// Observe the child handle directly. A timer limits the wait but cannot by
// itself count as evidence of exit. The fallback supports plain test doubles.
async function waitForExit(child, stopped, timeoutMs) {
  if (stopped(child)) return;
  if (typeof child.once === 'function' && typeof child.removeListener === 'function') {
    await new Promise(resolveExit => {
      const done = () => {
        clearTimeout(timer);
        child.removeListener('exit', done);
        resolveExit();
      };
      const timer = setTimeout(done, timeoutMs);
      child.once('exit', done);
      if (stopped(child)) done();
    });
  } else {
    const deadline = performance.now() + timeoutMs;
    while (!stopped(child) && performance.now() < deadline)
      await sleep(Math.min(25, Math.max(1, deadline - performance.now())));
  }
}

// Stop the two editors before their window manager. A grace timeout only
// permits escalation for the same child handle, never a lookup by name/PID.
export async function stopChildrenBounded(children, stopped, graceMs = 1000) {
  let clean = true;
  for (const child of [...children].reverse()) {
    if (stopped(child)) continue;
    try { child.kill('SIGTERM'); } catch { /* process may have exited */ }
    await waitForExit(child, stopped, graceMs);
    if (!stopped(child)) {
      try { child.kill('SIGKILL'); } catch { /* process may have exited */ }
      await waitForExit(child, stopped, 500);
    }
    if (!stopped(child)) clean = false;
  }
  return clean;
}

function ownsTitle(title, name) {
  // Allow the editor's dirty-state prefix and title suffix, never another
  // file with the marker basename embedded in its own name.
  const i = title.indexOf(name);
  return i >= 0 && name.length > 0 && !/[\p{L}\p{N}_.-]/u.test(title.charAt(i - 1) + title.charAt(i + name.length));
}

// A chained getactivewindow followed by another xdotool command pushes its
// result onto xdotool's window stack instead of printing it. Keep it last.
// A null result is inconclusive, never evidence of a focus refusal.
function focusedWindow(target, x, stopped) {
  if (stopped(target.child) || !Number.isSafeInteger(target.child.pid) || target.child.pid <= 0 ||
      !/^[1-9]\d*$/.test(target.id)) return null;
  const lines = x('getwindowpid', target.id, 'getwindowname', target.id, 'getactivewindow')?.split(/\r?\n/);
  if (lines?.length !== 3 || lines[0] !== String(target.child.pid) || !ownsTitle(lines[1], target.name) ||
      !/^[1-9]\d*$/.test(lines[2]) || x('getwindowfocus') !== lines[2] || stopped(target.child)) return null;
  return lines[2];
}

export function hasEditorFocus(target, x, stopped) {
  return focusedWindow(target, x, stopped) === target.id;
}

// A denial control has no keyboard payload. If focus has moved back to the
// target, fail the control without typing into either editor. The other arms
// share its final focus proof and may dispatch exactly one command.
export function dispatchEditorInput(target, x, stopped, action, deadline, now = () => performance.now()) {
  if (!Number.isFinite(deadline) || now() >= deadline) throw new Error('editor-session-expired');
  const active = focusedWindow(target, x, stopped);
  const startedAt = now();
  if (startedAt >= deadline) throw new Error('editor-session-expired');
  if (active === null || active !== target.id) return { sent: false, active };
  if (action === 'deny') throw new Error('focus-denial-failed');
  let args;
  if (action === 'save' || action === 'close') {
    args = ['key', '--delay', '0', action === 'save' ? 'ctrl+s' : 'ctrl+q'];
  } else if (typeof action?.marker === 'string' && /^dsh[a-f0-9]{32}$/.test(action.marker)) {
    args = ['type', '--delay', '0', action.marker];
  } else throw new Error('editor-invalid-command');
  // Once xdotool has started, an error or late return is not evidence that
  // nothing happened. Do not let the readiness loop retry that keystroke.
  if (x(...args) === null || now() >= deadline) throw new Error('editor-dispatch-uncertain');
  return { sent: true, active, startedAt };
}

function readProbeFile(name) {
  // Editors may save by rename. Reopen each sample without following links,
  // and never block on a replacement FIFO or accept a linked decoy.
  const fd = openSync(name, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 64) throw new Error('editor-readback-untrusted');
    return readFileSync(fd, 'utf8');
  } finally { closeSync(fd); }
}

async function run(editor) {
  const children = [];
  // Keep a reserve inside the outer 40s process deadline for stopping all
  // three owned children, even if several readiness phases are slow.
  const dispatchDeadline = performance.now() + 32_000;
  const until = (predicate, reason, timeout = 5000) =>
    waitUntil(predicate, reason, Math.min(dispatchDeadline, performance.now() + timeout));
  const launch = (program, args) => {
    const child = spawn(program, args, { stdio: 'ignore' });
    child.on('error', () => { child.failed = true; });
    children.push(child);
    return child;
  };
  const stopped = child => (child.failed && child.pid === undefined) || child.exitCode !== null || child.signalCode !== null;
  const xBefore = deadline => (...args) => {
    const remaining = Math.floor(deadline - performance.now());
    if (remaining <= 0) throw new Error('editor-session-expired');
    const r = spawnSync('xdotool', args, { timeout: Math.min(1500, remaining), encoding: 'utf8' });
    return !r.error && !r.signal && r.status === 0 ? r.stdout.trim() : null;
  };
  const x = xBefore(dispatchDeadline);
  const owns = (target, query = x) => {
    if (stopped(target.child) || !/^[1-9]\d*$/.test(target.id)) return false;
    const lines = query('getwindowpid', target.id, 'getwindowname', target.id)?.split(/\r?\n/);
    return lines?.length === 2 && lines[0] === String(target.child.pid) && ownsTitle(lines[1], target.name);
  };
  const windows = () => {
    const ids = x('search', '--name', '.*')?.split(/\s+/);
    if (!ids?.length || ids.some(id => !/^\d+$/.test(id))) throw new Error('editor-window-inventory-unavailable');
    return new Set(ids);
  };
  const focused = target => hasEditorFocus(target, x, stopped);
  let activationRetries = 0;
  const activate = async (target, query = x) => {
    // Only a non-mutating activation can be retried. Never resend a keystroke.
    for (;;) {
      if (!owns(target, query)) throw new Error('editor-ownership-lost');
      if (query('windowactivate', target.id) !== null) break;
      if (activationRetries >= 3) throw new Error('editor-activate-failed');
      await sleep(2 ** ++activationRetries);
    }
  };
  // The first matching sample dispatches synchronously. There is no second
  // focus read or await between the final proof and launching xdotool. The
  // predicate can repeat only when no key command has yet been launched.
  const sendOnFocus = async (target, action, reason) => {
    const deadline = Math.min(dispatchDeadline, performance.now() + 5000);
    const bounded = xBefore(deadline);
    await activate(target, bounded);
    return waitUntil(() => {
      if (stopped(target.child)) throw new Error('editor-exited');
      const result = dispatchEditorInput(target, bounded, stopped, action, deadline);
      return result.sent && result;
    }, reason, deadline);
  };
  const open = async () => {
    const name = 'dsh-' + randomBytes(10).toString('hex') + '.txt';
    writeFileSync(name, '', { flag: 'wx' });
    const child = launch(editor, [...flags[editor], resolve(name)]);
    return until(() => {
      if (stopped(child)) throw new Error('editor-exited');
      const ids = x('search', '--onlyvisible', '--pid', String(child.pid))?.split(/\s+/) ?? [];
      return ids.map(id => ({ id, name, child })).find(target => owns(target));
    }, 'editor-window-not-found', 10000);
  };
  const close = async target => {
    await sendOnFocus(target, 'close', 'editor-close-refused');
    await waitForExit(target.child, stopped, Math.max(0, Math.min(5000, dispatchDeadline - performance.now())));
    if (!stopped(target.child)) throw new Error('editor-process-cleanup-failed');
    if (target.child.exitCode !== 0) throw new Error('editor-abnormal-exit');
  };
  try {
    // A transient last-client disconnect can reset Xvfb between xvfb-run's
    // startup handshake and Openbox. Keep the server alive and prove both
    // the display and EWMH session are usable before opening any documents.
    await until(() => x('getdisplaygeometry') === '1280 800', 'editor-display-not-ready');
    const denied = spawnSync('xdotool', ['getdisplaygeometry'], {
      env: { ...process.env, XAUTHORITY: '/dev/null' }, timeout: 1500, stdio: 'ignore',
    });
    if (denied.error || denied.signal || !denied.status || x('getdisplaygeometry') !== '1280 800')
      throw new Error('editor-display-access-unverified');
    const wm = launch('openbox', ['--sm-disable']);
    await until(() => {
      if (stopped(wm)) throw new Error('editor-manager-exited');
      return x('get_desktop') === '0';
    }, 'editor-manager-not-ready');
    // Start both standalone editors before polling. Each has its own PID
    // and random file. Wait for both results before any dispatch or cleanup.
    const opened = await Promise.allSettled([open(), open()]);
    const failure = opened.find(result => result.status === 'rejected');
    if (failure) throw failure.reason;
    const [a, b] = opened.map(result => result.value);
    if (a.id === b.id || a.child.pid === b.child.pid) throw new Error('editor-target-collision');
    const before = windows();
    if (!before.has(a.id) || !before.has(b.id)) throw new Error('editor-window-inventory-incomplete');
    const marker = 'dsh' + randomBytes(16).toString('hex');
    await activate(a);
    await until(() => focused(a), 'editor-focus-failed');
    await activate(b);
    await until(() => focused(b), 'editor-focus-failed');
    // Same send function as the positive arm. A focus mismatch must refuse
    // before launching a keyboard command, even with a valid PID and title.
    const refusal = dispatchEditorInput(a, x, stopped, 'deny', dispatchDeadline);
    if (refusal.sent || refusal.active !== b.id || !focused(b) || !owns(a)) throw new Error('focus-denial-failed');
    const started = performance.now();
    const { startedAt: dispatchStarted } = await sendOnFocus(a, { marker }, 'editor-focus-failed');
    const groundingMs = dispatchStarted - started;
    // A focus change between typing and saving is terminal. Never reactivate
    // the window and submit a second keyboard command after losing ownership.
    if (!dispatchEditorInput(a, x, stopped, 'save', dispatchDeadline).sent) throw new Error('editor-input-failed');
    // GTK may add a single terminal line break when saving a text file.
    const verificationStarted = performance.now();
    const observed = await until(() => {
      const text = readProbeFile(a.name).replace(/\r?\n$/, '');
      return text === marker && text;
    }, 'editor-file-readback-mismatch');
    const ended = performance.now();
    const dispatchMs = verificationStarted - dispatchStarted;
    const verificationMs = ended - verificationStarted;
    const latencyMs = Number((ended - started).toFixed(2));
    await close(a);
    await close(b);
    const after = windows();
    if (after.has(a.id) || after.has(b.id) || stopped(wm) || x('get_desktop') !== '0')
      throw new Error('editor-window-cleanup-failed');
    if (readProbeFile(a.name).replace(/\r?\n$/, '') !== observed) throw new Error('editor-post-close-drift');
    if (readProbeFile(b.name).length) throw new Error('editor-decoy-changed');
    const cleanupMs = ms(ended);
    return {
      status: 'PASS', mode: 'native-linux-editor-input-gate', inputGateExecuted: true,
      latencyMs, cleanupMs, activationRetries, windowPid: a.child.pid, appDigest: digest(editor),
      observedTextDigest: digest(observed), expectedTextDigest: digest(marker),
      phaseLatency: { groundingMs: Number(groundingMs.toFixed(3)), dispatchMs: Number(dispatchMs.toFixed(3)),
        verificationMs: Number(verificationMs.toFixed(3)), totalMs: Number(latencyMs.toFixed(3)),
        scope: 'editor-activation-to-readback', definition: 'private editor activation through file readback; cleanup is separate' },
      checks: { applicationOpened: true, windowFocused: true, textWritten: true, fileReadbackVerified: true,
        isolatedXdgProfile: true, privateDisplay: true, windowManagerReady: true, exactWindowClosed: true, pidBound: true, focusMismatchRefused: true,
        unauthorizedDisplayRefused: true, postCloseReadbackVerified: true, windowInventoryVerified: true,
        decoyUnchanged: true },
      cleanup: { closeSent: true, closed: true, residualWindows: 0, residualProcesses: 0 },
      boundary: 'isolated Xvfb editor pair with probe-level focus check',
    };
  } finally {
    if (!await stopChildrenBounded(children, stopped)) throw new Error('editor-process-cleanup-failed');
  }
}

if (process.argv[1] && resolve(process.argv[1]) === self && process.platform === 'linux' && Object.hasOwn(flags, process.argv[2])) {
  const { HOME, TMPDIR, DISPLAY, XAUTHORITY, DSH_PRIVATE_X11 } = process.env;
  if (DSH_PRIVATE_X11 !== '1' || process.cwd() !== HOME || HOME !== TMPDIR ||
      !/^:\d+$/.test(DISPLAY ?? '') || !XAUTHORITY?.startsWith(HOME + '/xvfb-run.')) {
    throw new Error('private Xvfb session required');
  }
  const result = await run(process.argv[2]).catch(error => fail(/^(editor-|focus-)[a-z-]+$/.test(error.message)
    ? error.message : 'editor-execution-failed'));
  console.log(JSON.stringify(result));
}
