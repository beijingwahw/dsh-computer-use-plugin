#!/usr/bin/env node
// Local, network-free CLI fixture. It shares the same locked atomic state file
// as the native Windows GUI and MCP fixtures. Raw output is never evidence.
import { createHash } from 'node:crypto';
import { closeSync, existsSync, fsyncSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';

const statePath = process.argv[2];
const command = process.argv[3];
if (!statePath || !command) throw new Error('state path and command required');
const SECRET_STDOUT = 'SECRET-CLI-STDOUT-DO-NOT-LOG';
const SECRET_STDERR = 'SECRET-CLI-STDERR-DO-NOT-LOG';
const canonical = value => {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
};
const digest = value => createHash('sha256').update(canonical(value), 'utf8').digest('hex');
const lockPath = `${statePath}.lock`;
const sleepSync = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
let tempSequence = 0;

function defaultState() {
  return {
    version: 1,
    count: 0,
    revision: 0,
    lastTool: null,
    lastSource: null,
    lastAmount: null,
    events: [],
    windowRect: null,
    controlRects: {},
    lastCommandError: null,
    visibleLabel: 'COUNT 0',
  };
}

function readState() {
  if (!existsSync(statePath)) return defaultState();
  const state = JSON.parse(readFileSync(statePath, 'utf8'));
  return { ...defaultState(), ...state };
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
  throw new Error('shared CLI state lock timeout');
}

function releaseStateLock() {
  try { unlinkSync(lockPath); } catch (error) { if (error?.code !== 'ENOENT') throw error; }
}

function writeStateAtomic(state) {
  const temp = `${statePath}.${process.pid}.${Date.now()}.${tempSequence++}.tmp`;
  const fd = openSync(temp, 'w');
  try {
    writeFileSync(fd, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  const deadline = Date.now() + 2_000;
  while (true) {
    try {
      renameSync(temp, statePath);
      return;
    } catch (error) {
      if (!['EACCES', 'EPERM', 'EBUSY'].includes(error?.code) || Date.now() >= deadline) throw error;
      sleepSync(10);
    }
  }
}

function mutate(tool, { increment = false, zero = false, amount = 1 } = {}) {
  acquireStateLock();
  try {
    const state = readState();
    if (zero) state.count = 0;
    else if (increment) state.count += amount;
    state.revision += 1;
    state.lastTool = tool;
    state.lastSource = 'cli';
    state.lastAmount = increment ? amount : null;
    state.events.push(tool);
    writeStateAtomic(state);
    return state;
  } finally {
    releaseStateLock();
  }
}

if (!existsSync(statePath)) {
  acquireStateLock();
  try {
    if (!existsSync(statePath)) writeStateAtomic(defaultState());
  } finally {
    releaseStateLock();
  }
}

if (command === 'increment-by') {
  const amount = Number(process.argv[4]);
  if (!Number.isSafeInteger(amount) || amount < 1 || amount > 5) {
    process.stderr.write('invalid amount\n');
    process.exit(2);
  }
  const state = mutate('cli.increment_by', { increment: true, amount });
  process.stdout.write(`${JSON.stringify({ count: state.count, revision: state.revision, stateDigest: digest(state) })}\n`);
} else if (command === 'zero') {
  const state = mutate('cli.zero', { zero: true });
  process.stdout.write(`${JSON.stringify({ count: state.count, revision: state.revision, stateDigest: digest(state) })}\n`);
} else if (command === 'fail') {
  mutate('cli.fail', { increment: true });
  process.stderr.write('fixture failure\n');
  process.exit(7);
} else if (command === 'timeout') {
  mutate('cli.timeout', { increment: true });
  sleepSync(5_000);
  process.stdout.write('late success\n');
} else if (command === 'secret') {
  const state = mutate('cli.secret', { increment: true });
  process.stdout.write(`${SECRET_STDOUT}\n`);
  process.stderr.write(SECRET_STDERR);
  process.stdout.write(`${JSON.stringify({ stateDigest: digest(state) })}\n`);
} else {
  process.stderr.write('unknown command\n');
  process.exit(2);
}
