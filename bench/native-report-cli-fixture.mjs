#!/usr/bin/env node
// Network-free report-file CLI fixture. The report and its digest-only state file
// are the shared truth for later real Notepad/Edge GUI+CLI workflows.
import { createHash } from 'node:crypto';
import { closeSync, existsSync, fsyncSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';

const reportPath = process.argv[2];
const statePath = process.argv[3];
const command = process.argv[4];
if (!reportPath || !statePath || !command) throw new Error('report path, state path and command required');

const SECRET_STDOUT = 'SECRET-REPORT-STDOUT-DO-NOT-LOG';
const SECRET_STDERR = 'SECRET-REPORT-STDERR-DO-NOT-LOG';
const lockPath = `${statePath}.lock`;
const sleepSync = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
let tempSequence = 0;

const sha256 = value => createHash('sha256').update(value).digest('hex');
const normalizeText = value => value.replace(/\r\n?/g, '\n').split('\n').map(line => line.replace(/[ \t]+$/g, '')).join('\n').replace(/\n*$/, '\n');

function defaultState() {
  return {
    version: 1,
    revision: 0,
    lastTool: null,
    lastSource: null,
    events: [],
    fileSha256: '',
    fileBytes: 0,
    normalizedTextSha256: '',
  };
}

function readState() {
  if (!existsSync(statePath)) return defaultState();
  return { ...defaultState(), ...JSON.parse(readFileSync(statePath, 'utf8')) };
}

function acquireStateLock() {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    try {
      writeFileSync(lockPath, JSON.stringify({ pid: process.pid, createdAt: Date.now() }), { encoding: 'utf8', flag: 'wx' });
      return;
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error;
      try {
        if (Date.now() - statSync(lockPath).mtimeMs > 10_000) {
          unlinkSync(lockPath);
          continue;
        }
      } catch { /* lock disappeared; retry */ }
      sleepSync(10);
    }
  }
  throw new Error('shared report state lock timeout');
}

function releaseStateLock() {
  try { unlinkSync(lockPath); } catch (error) { if (error?.code !== 'ENOENT') throw error; }
}

function writeAtomic(path, value) {
  const temp = `${path}.${process.pid}.${Date.now()}.${tempSequence++}.tmp`;
  const fd = openSync(temp, 'w');
  try {
    writeFileSync(fd, value, 'utf8');
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  const deadline = Date.now() + 2_000;
  while (true) {
    try {
      renameSync(temp, path);
      return;
    } catch (error) {
      if (!['EACCES', 'EPERM', 'EBUSY'].includes(error?.code) || Date.now() >= deadline) throw error;
      sleepSync(10);
    }
  }
}

function fileTruth() {
  const bytes = readFileSync(reportPath);
  const text = bytes.toString('utf8');
  const normalized = normalizeText(text);
  return {
    fileSha256: sha256(bytes),
    fileBytes: bytes.length,
    normalizedTextSha256: sha256(normalized),
  };
}

function mutate(tool, transform) {
  acquireStateLock();
  try {
    const beforeBytes = readFileSync(reportPath);
    const beforeText = beforeBytes.toString('utf8');
    const nextText = transform(beforeText);
    const nextBytes = Buffer.from(nextText, 'utf8');
    const changed = !nextBytes.equals(beforeBytes);
    if (changed) writeAtomic(reportPath, nextText);
    const state = readState();
    if (changed) state.revision += 1;
    state.lastTool = tool;
    state.lastSource = 'cli';
    state.events.push(tool);
    Object.assign(state, fileTruth());
    writeAtomic(statePath, `${JSON.stringify(state, null, 2)}\n`);
    return { changed, state };
  } finally {
    releaseStateLock();
  }
}

function result(tool, value) {
  const truth = fileTruth();
  process.stdout.write(`${JSON.stringify({
    status: 'ok',
    toolId: tool,
    changed: value.changed,
    revision: value.state.revision,
    ...truth,
  })}\n`);
}

if (!existsSync(statePath)) {
  acquireStateLock();
  try {
    if (!existsSync(statePath)) writeAtomic(statePath, `${JSON.stringify({ ...defaultState(), ...fileTruth() }, null, 2)}\n`);
  } finally {
    releaseStateLock();
  }
}

if (command === 'normalize' || command === 'noop') {
  result('report.normalize', mutate('report.normalize', normalizeText));
} else if (command === 'set-status') {
  const status = process.argv[5];
  if (!['FINAL', 'APPROVED'].includes(status)) {
    process.stderr.write('invalid status\n');
    process.exit(2);
  }
  result('report.set_status', mutate('report.set_status', text => normalizeText(text).replace(/^STATUS:.*$/m, `STATUS: ${status}`)));
} else if (command === 'replace-token') {
  result('report.replace_token', mutate('report.replace_token', text => normalizeText(text).replace('NOTES: ALPHA beta', 'NOTES: OMEGA beta')));
} else if (command === 'finalize') {
  result('report.finalize', mutate('report.finalize', text => normalizeText(text).replace(/^STATUS:.*$/m, 'STATUS: FINAL')));
} else if (command === 'approve') {
  result('report.approve', mutate('report.approve', text => normalizeText(text).replace(/^STATUS:.*$/m, 'STATUS: APPROVED')));
} else if (command === 'update-fields') {
  result('report.update_fields', mutate('report.update_fields', text => normalizeText(text)
    .replace(/^OWNER:.*$/m, 'OWNER: Bob')
    .replace(/^STATUS:.*$/m, 'STATUS: FINAL')));
} else if (command === 'append-footer') {
  result('report.append_footer', mutate('report.append_footer', text => `${normalizeText(text)}FOOTER: VERIFIED\n`));
} else if (command === 'noop-final') {
  result('report.noop', mutate('report.noop', text => text));
} else if (command === 'read-state') {
  const state = readState();
  process.stdout.write(`${JSON.stringify({
    status: 'ok',
    toolId: 'report.read_state',
    changed: false,
    revision: state.revision,
    ...fileTruth(),
  })}\n`);
} else if (command === 'fail') {
  mutate('report.fail', text => `${normalizeText(text)}FORCED FAILURE\n`);
  process.stderr.write('fixture failure\n');
  process.exit(7);
} else if (command === 'timeout') {
  mutate('report.timeout', text => `${normalizeText(text)}TIMEOUT MUTATION\n`);
  sleepSync(5_000);
  process.stdout.write('late success\n');
} else if (command === 'secret') {
  mutate('report.secret', text => `${normalizeText(text)}SECRET FOOTER\n`);
  process.stdout.write(`${SECRET_STDOUT}\n`);
  process.stderr.write(SECRET_STDERR);
  const truth = fileTruth();
  process.stdout.write(`${JSON.stringify({ status: 'ok', toolId: 'report.secret', ...truth })}\n`);
} else {
  process.stderr.write('unknown command\n');
  process.exit(2);
}
