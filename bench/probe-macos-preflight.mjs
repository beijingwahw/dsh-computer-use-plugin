#!/usr/bin/env node
// Read-only macOS desktop preflight. This checks the conditions required by
// the native TextEdit probe without creating a document or touching a user
// profile. Browser presence remains an optional diagnostic capability.
import childProcess from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { evidenceCodeSha256 } from './evidenceCodeFingerprint.mjs';
import { macPreflightCodeSha256 } from './macPreflightFingerprint.mjs';
import { preflightBytes, textEditBundles } from './textEditIdentity.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const distManifestSha256 = createHash('sha256').update(readFileSync(resolve(ROOT, 'dist/.manifest.json'))).digest('hex');
const BROWSER_CANDIDATES = ['/Applications/Google Chrome.app', '/Applications/Chromium.app'];
// Resolve the bundle before the first Apple Event. Reading a document count
// exercises Automation permission without opening, inspecting or closing a file.
const textEditPermissionScript = [
  'on run argv',
  'set expectedEditorPath to item 1 of argv',
  'set actualEditorPath to POSIX path of (path to application id "com.apple.TextEdit")',
  'considering case',
  'if actualEditorPath is not expectedEditorPath and actualEditorPath is not (expectedEditorPath & "/") then return "identity-mismatch"',
  'end considering',
  'tell application id "com.apple.TextEdit"',
  'count documents',
  'return (get name) as text',
  'end tell',
  'end run',
].join('\n');

function singleLine(result) {
  if (result?.status !== 0 || result.error || result.signal || typeof result.stdout !== 'string') return null;
  return result.stdout.replace(/\r?\n$/, '');
}

function defaultRun(command, args) {
  try {
    const result = childProcess.spawnSync(command, args, { encoding: 'utf8', timeout: 5000, windowsHide: true });
    const timedOut = result.error?.code === 'ETIMEDOUT' || result.signal === 'SIGTERM';
    return { status: result.error || result.signal ? null : result.status, stdout: result.stdout,
      denied: /\(-1743\)/.test(result.stderr ?? ''), timedOut };
  } catch (error) {
    return { status: null, stdout: '', timedOut: error?.code === 'ETIMEDOUT' };
  }
}

export function collectMacPreflight({
  platform = process.platform,
  exists = existsSync,
  run = defaultRun,
  uid = typeof process.geteuid === 'function' ? process.geteuid() : null,
  consoleOwner = null,
} = {}) {
  if (platform !== 'darwin') {
    return {
      schema: 1, status: 'SKIP', platform: 'darwin', reason: 'non-darwin-host',
      ...(process.env.DSH_EVIDENCE_RUN && { runId: process.env.DSH_EVIDENCE_RUN }),
      evidenceCodeSha256: evidenceCodeSha256(ROOT),
      macPreflightCodeSha256: macPreflightCodeSha256(ROOT),
      distManifestSha256,
      checks: { kernel: false, textEditor: false, osascript: false, automationPermission: false,
        graphicalSession: false, browser: false },
    };
  }
  const textEditorPath = textEditBundles.find(path => exists(path)) ?? null;
  const browserPath = BROWSER_CANDIDATES.find(path => exists(path)) ?? null;
  const osascript = exists('/usr/bin/osascript');
  const validUser = Number.isSafeInteger(uid) && uid > 0;
  const observedConsoleOwner = validUser && (consoleOwner ?? singleLine(run('/usr/bin/stat', ['-f', '%u', '/dev/console'])));
  const session = validUser && observedConsoleOwner === String(uid) && run('/bin/launchctl', ['print', 'gui/' + uid]);
  const graphicalSession = session?.status === 0 && !session.error && !session.signal;
  const automation = graphicalSession && textEditorPath && osascript &&
    run('/usr/bin/osascript', ['-e', textEditPermissionScript, textEditorPath]);
  const automationPermission = singleLine(automation) === 'TextEdit';
  const checks = {
    kernel: true,
    textEditor: Boolean(textEditorPath),
    osascript,
    automationPermission,
    graphicalSession,
    browser: Boolean(browserPath),
  };
  const reasons = [
    ['textEditor', 'no-textedit'], ['osascript', 'no-osascript'],
    ['graphicalSession', 'no-graphical-session'],
    ['automationPermission', automation?.timedOut === true ? 'textedit-automation-timeout' :
      automation?.denied === true ? 'textedit-automation-denied' :
      automation?.status === 0 ? 'textedit-identity-mismatch' : 'textedit-automation-failed'],
  ];
  const reason = reasons.find(([key]) => checks[key] !== true)?.[1];
  return {
    schema: 1,
    status: reason ? 'FAIL' : 'PASS',
    platform: 'darwin',
    ...(process.env.DSH_EVIDENCE_RUN && { runId: process.env.DSH_EVIDENCE_RUN }),
    evidenceCodeSha256: evidenceCodeSha256(ROOT),
    macPreflightCodeSha256: macPreflightCodeSha256(ROOT),
    distManifestSha256,
    ...(reason ? { reason } : {}),
    ...(textEditorPath && { appDigest: createHash('sha256').update(textEditorPath).digest('hex') }),
    checks,
    capabilities: { textEditor: Boolean(textEditorPath), browser: Boolean(browserPath), gui: graphicalSession },
  };
}

export function writeMacPreflightReport(path, report) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, preflightBytes(report), 'utf8');
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  const output = process.argv[2] ? resolve(process.argv[2]) : joinDefaultOutput();
  const report = collectMacPreflight();
  writeMacPreflightReport(output, report);
  console.log(JSON.stringify(report));
  if (report.status !== 'PASS') process.exitCode = 1;
}

function joinDefaultOutput() {
  return resolve(ROOT, 'bench', 'evidence', 'cross-platform-real-apps', 'mac-preflight.json');
}
