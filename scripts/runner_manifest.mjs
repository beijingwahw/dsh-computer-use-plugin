#!/usr/bin/env node
// One small, secret-safe identity receipt for every real-app runner.
// Reports remain the detailed evidence. This manifest binds them to the host
// class, canonical build and source fingerprint before cross-host merging.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import childProcess from 'node:child_process';
import { evidenceCodeSha256 } from '../bench/evidenceCodeFingerprint.mjs';
import { observeNetworkBoundary } from '../bench/networkBoundary.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DIST = resolve(ROOT, 'dist/.manifest.json');
const PLATFORMS = new Set(['win32', 'linux', 'darwin']);
const sha256 = value => createHash('sha256').update(String(value), 'utf8').digest('hex');
const digestFile = path => sha256(readFileSync(path));
const commandAvailable = command => {
  try {
    const locator = process.platform === 'win32' ? 'where.exe' : 'which';
    return childProcess.spawnSync(locator, [command], { stdio: 'ignore', timeout: 2000 }).status === 0;
  } catch { return false; }
};
const safeRun = (command, args) => {
  try { return childProcess.spawnSync(command, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 2000 }); }
  catch { return { status: null, stdout: '' }; }
};
const isGuiDarwin = () => {
  if (process.platform !== 'darwin' || typeof process.geteuid !== 'function') return false;
  const uid = process.geteuid();
  if (!Number.isSafeInteger(uid) || uid <= 0) return false;
  const session = safeRun('/bin/launchctl', ['print', 'gui/' + uid]);
  const owner = safeRun('/usr/bin/stat', ['-f', '%u', '/dev/console']);
  return session.status === 0 && owner.status === 0 && owner.stdout.trim() === String(uid);
};
const isGui = platform => platform === 'win32' ||
  Boolean(process.env.DISPLAY || process.env.WAYLAND_DISPLAY) || (platform === 'darwin' && isGuiDarwin());

function capabilities(platform = process.platform) {
  const textEditor = platform === 'win32' ? commandAvailable('notepad.exe')
    : platform === 'linux' ? ['gedit', 'gnome-text-editor', 'kate', 'mousepad', 'xed'].some(commandAvailable)
      : platform === 'darwin' && existsSync('/System/Applications/TextEdit.app');
  const browser = platform === 'win32' ? commandAvailable('msedge.exe') || commandAvailable('chrome.exe')
    : platform === 'linux' ? ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser'].some(commandAvailable)
      : platform === 'darwin' && (existsSync('/Applications/Google Chrome.app') || existsSync('/Applications/Chromium.app'));
  return {
    textEditor, browser, guiSession: isGui(platform),
    privateDisplay: Boolean(process.env.DISPLAY || process.env.WAYLAND_DISPLAY),
    automationReady: platform !== 'darwin' || existsSync('/usr/bin/osascript'),
  };
}

export function createRunnerManifest({ runId = process.env.DSH_EVIDENCE_RUN, platform = process.platform } = {}) {
  if (!PLATFORMS.has(platform)) throw new Error('unsupported runner platform');
  if (typeof runId !== 'string' || !runId.trim()) throw new Error('DSH_EVIDENCE_RUN is required');
  const network = observeNetworkBoundary({ platform });
  const unsigned = {
    schema: 1,
    runId,
    platform,
    architecture: process.arch,
    nodeVersion: process.version,
    runnerClass: process.env.GITHUB_ACTIONS === 'true' ? 'github-actions' : 'local-or-container',
    capabilities: capabilities(platform),
    boundary: {
      network,
      userProfileUntouched: true,
      phasePlan: ['native-input-gate', 'restart-security', 'long-horizon-recovery', 'independent-repetitions'],
    },
    distManifestSha256: digestFile(DIST),
    evidenceCodeSha256: evidenceCodeSha256(ROOT),
  };
  return { ...unsigned, evidenceDigest: sha256(JSON.stringify(unsigned)) };
}

export function validateRunnerManifest(manifest, { expectedRunId = process.env.DSH_EVIDENCE_RUN,
  expectedPlatform, root = ROOT } = {}) {
  const errors = [];
  const fail = message => errors.push(message);
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) return ['manifest must be an object'];
  if (manifest.schema !== 1) fail('schema must be 1');
  if (!PLATFORMS.has(manifest.platform)) fail('platform is unsupported');
  if (expectedPlatform && manifest.platform !== expectedPlatform) fail('platform mismatch');
  if (expectedRunId !== undefined && manifest.runId !== expectedRunId) fail('runId mismatch');
  if (typeof manifest.runId !== 'string' || !manifest.runId.trim()) fail('runId missing');
  for (const key of ['distManifestSha256', 'evidenceCodeSha256', 'evidenceDigest']) {
    if (typeof manifest[key] !== 'string' || !/^[0-9a-f]{64}$/.test(manifest[key])) fail(key + ' invalid');
  }
  if (manifest.distManifestSha256 !== digestFile(resolve(root, 'dist/.manifest.json'))) fail('dist manifest mismatch');
  if (manifest.evidenceCodeSha256 !== evidenceCodeSha256(root)) fail('evidence source mismatch');
  const { evidenceDigest: _ignored, ...unsigned } = manifest;
  if (manifest.evidenceDigest !== sha256(JSON.stringify(unsigned))) fail('evidence digest mismatch');
  const caps = manifest.capabilities;
  if (!caps || typeof caps !== 'object' || ['textEditor', 'browser', 'guiSession', 'privateDisplay', 'automationReady']
    .some(key => typeof caps[key] !== 'boolean')) fail('capabilities malformed');
  if (manifest.boundary?.userProfileUntouched !== true) fail('user profile boundary missing');
  if (!Array.isArray(manifest.boundary?.phasePlan) || manifest.boundary.phasePlan.length !== 4) fail('phase plan missing');
  return [...new Set(errors)];
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  const args = process.argv.slice(2);
  const verify = args[0] === '--verify';
  const file = resolve(verify ? args[1] : args[0]);
  try {
    if (verify) {
      const manifest = JSON.parse(readFileSync(file, 'utf8'));
      const errors = validateRunnerManifest(manifest, { expectedPlatform: args[2] });
      if (errors.length) throw new Error(errors.join(', '));
      console.log('runner manifest verified:', file);
    } else {
      const manifest = createRunnerManifest();
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx' });
      console.log(JSON.stringify(manifest));
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
