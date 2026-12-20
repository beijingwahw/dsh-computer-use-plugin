#!/usr/bin/env node
// Durable orchestration state for real desktop evidence.
// The session is intentionally small: a canonical manifest plus a hash-chained
// append-only event log. A restart can resume from these two files without
// trusting process memory or re-running a successful gate.
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PLATFORMS = ['win32', 'linux', 'darwin'];
const GATES = ['native-input', 'restart-security', 'long-horizon-recovery'];
const sha256 = value => createHash('sha256').update(String(value), 'utf8').digest('hex');
const canonical = value => JSON.stringify(value);
const digestFile = path => sha256(readFileSync(path));

function atomicWrite(path, value) {
  mkdirSync(dirname(path), { recursive: true });
  const temp = `${path}.${process.pid}.${randomUUID()}.tmp`;
  writeFileSync(temp, value, { encoding: 'utf8', flag: 'wx' });
  renameSync(temp, path);
}

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

function ensureRunId(runId) {
  if (typeof runId !== 'string' || !/^[A-Za-z0-9._-]{1,160}$/.test(runId)) {
    throw new Error('runId must be a short path-safe identity');
  }
  return runId;
}

function ensurePlatform(platform) {
  if (!PLATFORMS.includes(platform)) throw new Error(`unsupported platform: ${platform}`);
  return platform;
}

function ensureGate(gate) {
  if (!GATES.includes(gate)) throw new Error(`unsupported gate: ${gate}`);
  return gate;
}

function emptyStatus(platforms) {
  return Object.fromEntries(platforms.map(platform => [platform, Object.fromEntries(GATES.map(gate => [gate, 'pending']))]));
}

export function createEvidenceSession({ directory, runId, platforms = PLATFORMS, runnerManifests = {}, distManifestSha256, evidenceCodeSha256 }) {
  if (!directory) throw new Error('session directory is required');
  ensureRunId(runId);
  const selected = [...new Set(platforms)].map(ensurePlatform);
  if (!selected.length) throw new Error('at least one platform is required');
  const manifest = {
    schema: 2,
    runId,
    createdAt: new Date().toISOString(),
    platforms: selected,
    gates: GATES,
    distManifestSha256: distManifestSha256 || null,
    evidenceCodeSha256: evidenceCodeSha256 || null,
    runnerManifests: Object.fromEntries(selected.map(platform => {
      const receipt = runnerManifests[platform];
      return [platform, receipt?.evidenceDigest || null];
    })),
    status: 'OPEN',
    gateStatus: emptyStatus(selected),
    eventCount: 0,
    lastEventHash: null,
  };
  const dir = resolve(directory);
  mkdirSync(dir, { recursive: true });
  const manifestPath = resolve(dir, 'session.json');
  const eventsPath = resolve(dir, 'events.jsonl');
  if (existsSync(manifestPath) || existsSync(eventsPath)) throw new Error('session already exists');
  atomicWrite(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  atomicWrite(eventsPath, '');
  return manifest;
}

function loadSession(directory) {
  const dir = resolve(directory);
  const manifestPath = resolve(dir, 'session.json');
  const eventsPath = resolve(dir, 'events.jsonl');
  if (!existsSync(manifestPath) || !existsSync(eventsPath)) throw new Error('incomplete evidence session');
  const manifest = readJson(manifestPath);
  if (manifest.schema !== 2 || !Array.isArray(manifest.platforms) || !Array.isArray(manifest.gates)) {
    throw new Error('unsupported or malformed session manifest');
  }
  const lines = readFileSync(eventsPath, 'utf8').split('\n').filter(Boolean);
  const events = lines.map(line => JSON.parse(line));
  let previous = null;
  for (let index = 0; index < events.length; index += 1) {
    const event = events[index];
    if (event.sequence !== index + 1) throw new Error('event sequence gap');
    if (event.previousHash !== previous) throw new Error('event previousHash mismatch');
    const { eventHash, ...unsigned } = event;
    if (eventHash !== sha256(canonical(unsigned))) throw new Error('event hash mismatch');
    previous = eventHash;
  }
  if (manifest.eventCount !== events.length || manifest.lastEventHash !== previous) throw new Error('manifest event cursor mismatch');
  return { dir, manifest, events, manifestPath, eventsPath };
}

export function readEvidenceSession(directory) {
  return loadSession(directory);
}

export function recordEvidenceGate(directory, { platform, gate, status, receiptSha256 = null, attempt = 1, detail = null }) {
  const session = loadSession(directory);
  ensurePlatform(platform); ensureGate(gate);
  if (!session.manifest.platforms.includes(platform)) throw new Error('platform is not part of this session');
  if (!['PASS', 'FAIL', 'SKIP'].includes(status)) throw new Error('status must be PASS, FAIL, or SKIP');
  if (!Number.isInteger(attempt) || attempt < 1) throw new Error('attempt must be positive');
  if (session.manifest.status === 'FINAL') throw new Error('session is already finalized');
  if (status === 'SKIP' && platform === 'darwin') throw new Error('darwin cannot be skipped in a final session');
  const current = session.manifest.gateStatus[platform][gate];
  if (current === 'PASS') throw new Error('passing gate cannot be overwritten');
  const unsigned = {
    schema: 1,
    sequence: session.events.length + 1,
    at: new Date().toISOString(),
    platform, gate, status, attempt,
    receiptSha256,
    detail,
    previousHash: session.manifest.lastEventHash,
  };
  const event = { ...unsigned, eventHash: sha256(canonical(unsigned)) };
  writeFileSync(session.eventsPath, `${JSON.stringify(event)}\n`, { encoding: 'utf8', flag: 'a' });
  session.manifest.gateStatus[platform][gate] = status === 'PASS' ? 'PASS' : status;
  session.manifest.eventCount = event.sequence;
  session.manifest.lastEventHash = event.eventHash;
  atomicWrite(session.manifestPath, `${JSON.stringify(session.manifest, null, 2)}\n`);
  return event;
}

export function sessionStatus(directory) {
  const session = loadSession(directory);
  const pending = [];
  const failed = [];
  for (const platform of session.manifest.platforms) for (const gate of session.manifest.gates) {
    const status = session.manifest.gateStatus[platform]?.[gate] || 'pending';
    if (status === 'pending') pending.push(`${platform}/${gate}`);
    if (status === 'FAIL' || status === 'SKIP') failed.push(`${platform}/${gate}:${status}`);
  }
  return { ...session.manifest, pending, failed, resumable: session.manifest.status === 'OPEN' && failed.length === 0 };
}

export function finalizeEvidenceSession(directory) {
  const session = loadSession(directory);
  const status = sessionStatus(directory);
  if (status.pending.length || status.failed.length) {
    throw new Error(`session cannot finalize; pending=${status.pending.join(',') || 'none'} failed=${status.failed.join(',') || 'none'}`);
  }
  session.manifest.status = 'FINAL';
  session.manifest.finalizedAt = new Date().toISOString();
  session.manifest.finalDigest = sha256(canonical(session.manifest));
  atomicWrite(session.manifestPath, `${JSON.stringify(session.manifest, null, 2)}\n`);
  return session.manifest;
}

function argument(name, args) {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  const args = process.argv.slice(2);
  const command = args[0];
  try {
    const directory = argument('--dir', args);
    if (command === 'create') {
      const platforms = (argument('--platforms', args) || PLATFORMS.join(',')).split(',').filter(Boolean);
      const runnerManifestFile = argument('--runner-manifest', args);
      const runnerManifest = runnerManifestFile ? readJson(resolve(runnerManifestFile)) : null;
      const manifest = createEvidenceSession({
        directory,
        runId: argument('--run-id', args) || process.env.DSH_EVIDENCE_RUN,
        platforms,
        runnerManifests: runnerManifest ? { [platforms[0]]: runnerManifest } : {},
        distManifestSha256: runnerManifest?.distManifestSha256,
        evidenceCodeSha256: runnerManifest?.evidenceCodeSha256,
      });
      console.log(JSON.stringify(manifest, null, 2));
    } else if (command === 'record') {
      console.log(JSON.stringify(recordEvidenceGate(directory, { platform: argument('--platform', args), gate: argument('--gate', args), status: argument('--status', args), attempt: Number(argument('--attempt', args) || 1), receiptSha256: argument('--receipt-sha256', args) || null, detail: argument('--detail', args) || null }), null, 2));
    } else if (command === 'status') console.log(JSON.stringify(sessionStatus(directory), null, 2));
    else if (command === 'finalize') console.log(JSON.stringify(finalizeEvidenceSession(directory), null, 2));
    else throw new Error('usage: evidence_session.mjs <create|record|status|finalize> --dir <path>');
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
