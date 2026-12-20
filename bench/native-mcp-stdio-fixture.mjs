#!/usr/bin/env node
// Local, network-free MCP stdio fixture. State is the independent observation
// channel; protocol results never contain credentials or host data.
import { createHash } from 'node:crypto';
import { closeSync, existsSync, fsyncSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

const statePath = process.argv[2];
if (!statePath) throw new Error('state path required');
const SECRET_RESULT = 'SECRET-MCP-RESULT-DO-NOT-LOG';
const SECRET_STDERR = 'SECRET-MCP-STDERR-DO-NOT-LOG';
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

function readState() {
  if (!existsSync(statePath)) {
    return { version: 1, count: 0, revision: 0, lastTool: null, lastSource: null, events: [], windowRect: null, controlRects: {} };
  }
  const state = JSON.parse(readFileSync(statePath, 'utf8'));
  if (!Object.hasOwn(state, 'lastSource')) state.lastSource = null;
  if (!Object.hasOwn(state, 'windowRect')) state.windowRect = null;
  if (!Object.hasOwn(state, 'controlRects')) state.controlRects = {};
  return state;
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
  throw new Error('shared MCP state lock timeout');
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

function mutate(tool, { increment = false, reset = false, zero = false, amount = 1, source = 'mcp' } = {}) {
  acquireStateLock();
  try {
    const state = readState();
    if (reset || zero) state.count = 0;
    else if (increment) state.count += amount;
    state.revision += 1;
    state.lastTool = tool;
    state.lastSource = source;
    state.events.push(tool);
    writeStateAtomic(state);
    return state;
  } finally {
    releaseStateLock();
  }
}

function send(value) {
  process.stdout.write(`${JSON.stringify(value)}\n`);
}

function toolResult(name, args = {}) {
  if (name === 'fixture.increment') {
    const state = mutate(name, { increment: true });
    return { content: [{ type: 'text', text: `count:${state.count}` }] };
  }
  if (name === 'fixture.increment_by') {
    const amount = args?.amount;
    if (!Number.isInteger(amount) || amount < 1 || amount > 5) {
      return { content: [{ type: 'text', text: 'invalid amount' }], isError: true };
    }
    const state = mutate(name, { increment: true, amount });
    return { content: [{ type: 'text', text: `count:${state.count}` }], stateDigest: digest(state) };
  }
  if (name === 'fixture.reset') {
    const state = mutate(name, { reset: true });
    return { content: [{ type: 'text', text: `count:${state.count}` }], stateDigest: digest(state) };
  }
  if (name === 'fixture.zero') {
    const state = mutate(name, { zero: true });
    return { content: [{ type: 'text', text: `count:${state.count}` }], stateDigest: digest(state) };
  }
  if (name === 'fixture.fail') {
    mutate(name);
    return { content: [{ type: 'text', text: 'fixture failure' }], isError: true };
  }
  if (name === 'fixture.timeout') {
    mutate(name, { increment: true });
    return null;
  }
  if (name === 'fixture.malformed') {
    mutate(name, { increment: true });
    process.stdout.write('{not-json}\n');
    return null;
  }
  if (name === 'fixture.secret') {
    const state = mutate(name, { increment: true });
    process.stderr.write(SECRET_STDERR);
    return { content: [{ type: 'text', text: SECRET_RESULT }], stateDigest: digest(state) };
  }
  return { content: [{ type: 'text', text: 'unknown tool' }], isError: true };
}

if (!existsSync(statePath)) {
  acquireStateLock();
  try {
    if (!existsSync(statePath)) writeStateAtomic(readState());
  } finally {
    releaseStateLock();
  }
}

const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
lines.on('line', line => {
  let message;
  try { message = JSON.parse(line); } catch { return; }
  if (message.method === 'notifications/initialized') return;
  if (message.method === 'initialize') {
    send({
      jsonrpc: '2.0',
      id: message.id,
      result: {
        protocolVersion: '2025-06-18',
        capabilities: {},
        serverInfo: { name: 'local-mcp-fixture', version: '1.0.0' },
      },
    });
    return;
  }
  if (message.method === 'tools/call') {
    const result = toolResult(message.params?.name, message.params?.arguments);
    if (result !== null) send({ jsonrpc: '2.0', id: message.id, result });
    return;
  }
  if (message.id !== undefined) {
    send({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'method not found' } });
  }
});
