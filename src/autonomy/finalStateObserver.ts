import { isRecord as record } from '../dialects/recordShape';
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { open, stat } from 'node:fs/promises';
import { extname, isAbsolute } from 'node:path';
import { Worker } from 'node:worker_threads';
import type { Config } from '../config';
import { createEnvStateSession, isEnvStateCheckKind, parseEnvStateCheck, type EnvVarCheck } from './envFinalState';
import { createInputHoldStateSession, isInputHoldCheckKind, parseInputHoldCheck, type InputHoldStateCheck } from './inputHoldFinalState';
import { evaluateOfficeTextContains } from './officeFinalState';
import {
  compileFinalStateRegex,
  createSystemStateSession,
  isSystemStateCheckKind,
  parseSystemStateCheck,
  type FinalStateSystemDeps,
  type SystemStateCheck,
} from './systemFinalState';
import type { FinalStateObservation, FinalStateObserver, FinalStateObservationRequest } from './runtime.deps';

export function validateFinalStateObservation(value: FinalStateObservation): FinalStateObservation | undefined {
  const checkpoints = value.checkpoints;
  if (checkpoints !== undefined && (!Array.isArray(checkpoints) || checkpoints.length === 0 ||
      checkpoints.some((check, index) => !check || check.index !== index ||
        typeof check.kind !== 'string' || typeof check.evidence !== 'string' ||
        (check.status !== 'pass' && check.status !== 'fail' && check.status !== 'error')))) return undefined;
  if (checkpoints !== undefined) {
    const hasError = checkpoints.some(check => check.status === 'error');
    const allPassed = checkpoints.every(check => check.status === 'pass');
    if ((hasError && value.status !== 'error') || (!hasError && value.status === 'unavailable') ||
        (!hasError && (value.status === 'pass') !== allPassed)) return undefined;
  }
  if (value.partialScore === undefined) {
    return { status: value.status, evidence: value.evidence, checkpoints };
  }
  if (checkpoints === undefined || value.status === 'error' || value.status === 'unavailable') return undefined;
  const partial = value.partialScore;
  const passed = checkpoints.filter(check => check.status === 'pass').length;
  if (!partial || !Number.isInteger(partial.passed) || !Number.isInteger(partial.total) ||
      partial.passed !== passed || partial.total !== checkpoints.length ||
      partial.passed < 0 || partial.passed > partial.total ||
      !Number.isFinite(partial.score) || partial.score !== passed / checkpoints.length) return undefined;
  return {
    status: value.status, evidence: value.evidence, checkpoints,
    partialScore: { passed, total: checkpoints.length, score: passed / checkpoints.length },
  };
}

const MAX_CONFIG_BYTES = 1_048_576;
const MAX_FILE_BYTES = 1_048_576;
const DEFAULT_FILE_HEAD_BYTES = 65_536;
const MAX_HASH_BYTES = 64 * 1024 * 1024;
const FILE_REGEX_TIMEOUT_MS = 1_000;
const NONBLOCK_OPEN = constants.O_NONBLOCK ?? 0;
const MAX_TASKS = 256;
const MAX_CRITERIA = 256;
const MAX_CHECKS = 256;
const MAX_CHECK_DEPTH = 16;
const FILE_CHECK_KINDS = new Set(['fileExists', 'fileAbsent', 'dirExists', 'dirAbsent', 'fileContains', 'officeTextContains']);

interface FileIntegrity {
  minBytes?: number;
  maxBytes?: number;
  sha256?: string;
}

interface FileContent {
  contains?: string;
  containsRegex?: string;
  headBytes?: number;
}

type LeafCheck =
  | ({ kind: 'fileExists'; path: string } & FileIntegrity & FileContent)
  | { kind: 'fileAbsent' | 'dirExists' | 'dirAbsent'; path: string }
  | { kind: 'fileContains'; path: string; text: string }
  | { kind: 'officeTextContains'; path: string; contains: string; entry?: string; sheet?: string; slide?: number }
  | EnvVarCheck
  | SystemStateCheck
  | InputHoldStateCheck;
type Check =
  | LeafCheck
  | { kind: 'not'; check: Check }
  | { kind: 'allOf'; checks: Check[] }
  | { kind: 'anyOf'; checks: Check[] };
type ExistenceCheck = Extract<LeafCheck, { kind: 'fileAbsent' | 'dirExists' | 'dirAbsent' }>;
interface ParseState { nodes: number }
interface TaskBinding { goal: string; successCriteria: string[]; checks: Check[] }
type Loaded = { tasks: TaskBinding[] } | { error: string };

type FileStats = Awaited<ReturnType<typeof stat>>;

function errorCode(error: unknown): string {
  return record(error) && typeof error.code === 'string' ? error.code : '';
}

function absent(error: unknown): boolean {
  return errorCode(error) === 'ENOENT' || errorCode(error) === 'ENOTDIR';
}

function fileObservationStable(before: FileStats, after: FileStats, current: FileStats): boolean {
  return before.size === after.size && before.mtimeMs === after.mtimeMs && before.ctimeMs === after.ctimeMs &&
    before.ino === after.ino && before.dev === after.dev && current.dev === after.dev && current.ino === after.ino &&
    current.size === after.size && current.mtimeMs === after.mtimeMs && current.ctimeMs === after.ctimeMs;
}

/** A different regular file was published while the opened handle stayed stable. */
export class StateFileReplaced extends Error {
  constructor() { super('file changed during content observation'); }
}

export async function readBoundedFinalStateFile(path: string, limit: number): Promise<Buffer> {
  const before = await stat(path);
  if (!before.isFile() || before.size > limit) throw new Error('not a bounded regular file');
  const handle = await open(path, constants.O_RDONLY | NONBLOCK_OPEN);
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size > limit) throw new Error('not a bounded regular file');
    const buffer = Buffer.allocUnsafe(limit + 1);
    let length = 0;
    while (length <= limit) {
      const { bytesRead } = await handle.read(buffer, length, limit + 1 - length, null);
      if (bytesRead === 0) break;
      length += bytesRead;
    }
    if (length > limit) throw new Error('file exceeds bounded read limit');
    const after = await handle.stat();
    const current = await stat(path);
    if (!fileObservationStable(before, after, current)) {
      const replaced = before.ino !== after.ino || current.ino !== after.ino;
      if (replaced && current.isFile() && current.size <= limit && after.dev === current.dev &&
          before.dev === after.dev && fileObservationStable(info, after, after)) throw new StateFileReplaced();
      throw new Error('file changed during content observation');
    }
    return buffer.subarray(0, length);
  } finally {
    await handle.close();
  }
}

async function matchesFileRegex(pattern: string, text: string): Promise<boolean> {
  const worker = new Worker(
    "const { parentPort, workerData } = require('node:worker_threads'); parentPort.postMessage({ matched: new RegExp(workerData.pattern, 'i').test(workerData.text) });",
    {
      eval: true,
      execArgv: [],
      workerData: { pattern, text },
      resourceLimits: { maxOldGenerationSizeMb: 64 },
    },
  );
  try {
    return await new Promise<boolean>((resolve, reject) => {
      let settled = false;
      const settle = (complete: () => void): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        complete();
      };
      const timer = setTimeout(() => settle(() => reject(new Error('fileExists containsRegex exceeded its 1 second deadline'))), FILE_REGEX_TIMEOUT_MS);
      worker.once('message', (message: unknown) => settle(() => {
        if (record(message) && typeof message.matched === 'boolean') resolve(message.matched);
        else reject(new Error('fileExists containsRegex worker returned malformed output'));
      }));
      worker.once('error', () => settle(() => reject(new Error('fileExists containsRegex worker failed'))));
      worker.once('exit', (code) => settle(() => reject(new Error(`fileExists containsRegex worker exited with code ${code}`))));
    });
  } finally {
    await worker.terminate();
  }
}

function parseFileIntegrity(value: Record<string, unknown>, where: string, allowed: boolean): FileIntegrity {
  const selected = ['minBytes', 'maxBytes', 'sha256'].filter(key => value[key] !== undefined);
  if (!allowed && selected.length > 0) throw new Error(`${where} does not support file integrity fields`);
  const parsed: FileIntegrity = {};
  for (const key of ['minBytes', 'maxBytes'] as const) {
    const bound = value[key];
    if (bound === undefined) continue;
    if (!Number.isSafeInteger(bound) || (bound as number) < 0) {
      throw new Error(`${where}.${key} must be a non-negative safe integer`);
    }
    parsed[key] = bound as number;
  }
  if (parsed.minBytes !== undefined && parsed.maxBytes !== undefined && parsed.minBytes > parsed.maxBytes) {
    throw new Error(`${where}.minBytes must not exceed maxBytes`);
  }
  if (value.sha256 !== undefined) {
    if (typeof value.sha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(value.sha256)) {
      throw new Error(`${where}.sha256 must contain exactly 64 hexadecimal characters`);
    }
    parsed.sha256 = value.sha256.toLowerCase();
  }
  return parsed;
}

function parseFileContent(value: Record<string, unknown>, where: string, allowed: boolean): FileContent {
  const selected = ['contains', 'containsRegex', 'headBytes'].filter(key => value[key] !== undefined);
  if (!allowed && selected.length > 0) throw new Error(`${where} does not support file content fields`);
  if (selected.length === 0) return {};
  if (value.contains === undefined && value.containsRegex === undefined) {
    throw new Error(`${where}.headBytes requires contains or containsRegex`);
  }
  const parsed: FileContent = {};
  if (value.contains !== undefined) {
    if (typeof value.contains !== 'string' || value.contains.length === 0 || value.contains.length > 4_096 || value.contains.includes('\0')) {
      throw new Error(`${where}.contains must contain 1-4096 characters without NUL`);
    }
    parsed.contains = value.contains;
  }
  if (value.containsRegex !== undefined) {
    compileFinalStateRegex(value.containsRegex, where, 'containsRegex');
    parsed.containsRegex = value.containsRegex as string;
  }
  if (value.headBytes !== undefined) {
    if (!Number.isSafeInteger(value.headBytes) || (value.headBytes as number) < 1 || (value.headBytes as number) > MAX_FILE_BYTES) {
      throw new Error(`${where}.headBytes must be an integer from 1 to ${MAX_FILE_BYTES}`);
    }
    parsed.headBytes = value.headBytes as number;
  }
  return parsed;
}

function parseLeafCheck(check: Record<string, unknown>, where: string): LeafCheck {
  if (isEnvStateCheckKind(check.kind as string)) {
    return parseEnvStateCheck(check, where);
  }
  if (isSystemStateCheckKind(check.kind as string)) {
    parseFileIntegrity(check, where, false);
    if (check.kind === 'registryValue') {
      if (check.containsRegex !== undefined || check.headBytes !== undefined) {
        throw new Error(`${where} does not support file regex or head fields`);
      }
    } else {
      parseFileContent(check, where, false);
    }
    return parseSystemStateCheck(check, where);
  }
  if (!FILE_CHECK_KINDS.has(check.kind as string)) {
    throw new Error(`${where} has an unknown kind`);
  }
  if (typeof check.path !== 'string' || check.path.length === 0 || check.path.length > 32_768 ||
      check.path.includes('\0') || !isAbsolute(check.path)) {
    throw new Error(`${where}.path must be an absolute bounded path`);
  }
  if (check.kind === 'officeTextContains') {
    parseFileIntegrity(check, where, false);
    if (check.containsRegex !== undefined || check.headBytes !== undefined) {
      throw new Error(`${where} does not support file regex or head fields`);
    }
    const extension = extname(check.path).toLowerCase();
    if (!['.docx', '.xlsx', '.pptx', '.odp'].includes(extension)) {
      throw new Error(`${where} supports only .docx, .xlsx, .pptx, or .odp`);
    }
    if (typeof check.contains !== 'string' || check.contains.length === 0 || check.contains.length > 4_096 || check.contains.includes('\0')) {
      throw new Error(`${where}.contains must contain 1-4096 characters without NUL`);
    }
    if (check.entry !== undefined && (typeof check.entry !== 'string' || check.entry.length === 0 || check.entry.length > 1024 ||
        check.entry.includes('\0') || check.entry.includes('\\') || check.entry.startsWith('/') || check.entry.split('/').some(part => part === '' || part === '.' || part === '..'))) {
      throw new Error(`${where}.entry must be a bounded safe package-relative path`);
    }
    if (check.sheet !== undefined && (typeof check.sheet !== 'string' || check.sheet.trim() === '' || check.sheet !== check.sheet.trim() || check.sheet.length > 200)) {
      throw new Error(`${where}.sheet must be a trimmed name of at most 200 characters`);
    }
    if (check.slide !== undefined && (typeof check.slide !== 'number' || !Number.isInteger(check.slide) || check.slide < 1 || check.slide > 128)) {
      throw new Error(`${where}.slide must be an integer from 1 to 128`);
    }
    if ((check.entry !== undefined && check.sheet !== undefined) || (check.slide !== undefined && (check.entry !== undefined || check.sheet !== undefined))) {
      throw new Error(`${where} entry, sheet, and slide are mutually exclusive`);
    }
    if (extension !== '.xlsx' && check.sheet !== undefined) {
      throw new Error(`${where}.sheet is supported only for .xlsx`);
    }
    if (extension !== '.odp' && check.slide !== undefined) {
      throw new Error(`${where}.slide is supported only for .odp`);
    }
    return {
      kind: check.kind,
      path: check.path,
      contains: check.contains,
      ...(check.entry !== undefined ? { entry: check.entry } : {}),
      ...(check.sheet !== undefined ? { sheet: check.sheet } : {}),
      ...(check.slide !== undefined ? { slide: check.slide } : {}),
    };
  }
  if (check.kind === 'fileContains') {
    parseFileIntegrity(check, where, false);
    parseFileContent(check, where, false);
    if (typeof check.text !== 'string' || check.text.length === 0 || check.text.length > 4_096) {
      throw new Error(`${where}.text must contain 1-4096 characters`);
    }
    return { kind: check.kind, path: check.path, text: check.text };
  }
  if (check.kind === 'fileExists') {
    return {
      kind: check.kind,
      path: check.path,
      ...parseFileIntegrity(check, where, true),
      ...parseFileContent(check, where, true),
    };
  }
  parseFileIntegrity(check, where, false);
  parseFileContent(check, where, false);
  return { kind: check.kind as ExistenceCheck['kind'], path: check.path };
}

function parseCheck(value: unknown, where: string, state: ParseState, depth = 0): Check {
  state.nodes++;
  if (state.nodes > MAX_CHECKS) throw new Error(`${where} exceeds the ${MAX_CHECKS}-node limit`);
  if (!record(value) || typeof value.kind !== 'string') {
    throw new Error(`${where} has an unknown kind`);
  }
  if (value.kind === 'not') {
    if (depth >= MAX_CHECK_DEPTH) throw new Error(`${where} exceeds the ${MAX_CHECK_DEPTH}-level combinator depth limit`);
    return { kind: 'not', check: parseCheck(value.check, `${where}.check`, state, depth + 1) };
  }
  if (value.kind === 'allOf' || value.kind === 'anyOf') {
    if (depth >= MAX_CHECK_DEPTH) throw new Error(`${where} exceeds the ${MAX_CHECK_DEPTH}-level combinator depth limit`);
    if (!Array.isArray(value.checks) || value.checks.length === 0 || value.checks.length > MAX_CHECKS) {
      throw new Error(`${where}.checks must contain 1-${MAX_CHECKS} checks`);
    }
    return {
      kind: value.kind,
      checks: value.checks.map((child, index) => parseCheck(child, `${where}.checks[${index}]`, state, depth + 1)),
    };
  }
  if (isInputHoldCheckKind(value.kind)) return parseInputHoldCheck(value, where);
  return parseLeafCheck(value, where);
}

function parseBinding(value: unknown, index: number): TaskBinding {
  if (!record(value)) throw new Error(`tasks[${index}] must be an object`);
  const { goal, successCriteria, checks } = value;
  if (typeof goal !== 'string' || goal.trim() === '' || goal.trim() !== goal || goal.length > 500) {
    throw new Error(`tasks[${index}].goal must be trimmed and contain 1-500 characters`);
  }
  if (!Array.isArray(successCriteria) || successCriteria.length === 0 || successCriteria.length > MAX_CRITERIA ||
      !successCriteria.every(c => typeof c === 'string' && c.trim() !== '' && c.trim() === c && c.length <= 200)) {
    throw new Error(`tasks[${index}].successCriteria must contain 1-${MAX_CRITERIA} trimmed criteria of at most 200 characters`);
  }
  if (!Array.isArray(checks) || checks.length === 0 || checks.length > MAX_CHECKS) {
    throw new Error(`tasks[${index}].checks must contain 1-${MAX_CHECKS} checks`);
  }
  const state: ParseState = { nodes: 0 };
  const parsed = checks.map((check, checkIndex) =>
    parseCheck(check, `tasks[${index}].checks[${checkIndex}]`, state));
  return { goal, successCriteria: [...successCriteria], checks: parsed };
}

async function loadBindings(path: string): Promise<Loaded> {
  try {
    const raw = await readBoundedFinalStateFile(path, MAX_CONFIG_BYTES);
    const doc: unknown = JSON.parse(raw.toString('utf8'));
    if (!record(doc) || doc.version !== 1 || !Array.isArray(doc.tasks) || doc.tasks.length === 0 || doc.tasks.length > MAX_TASKS) {
      throw new Error('configuration must have version 1 and 1-256 tasks');
    }
    const tasks = doc.tasks.map(parseBinding);
    const keys = new Set<string>();
    for (const task of tasks) {
      const key = JSON.stringify([task.goal, task.successCriteria]);
      if (keys.has(key)) throw new Error('duplicate goal/successCriteria binding');
      keys.add(key);
    }
    return { tasks };
  } catch (error) {
    if (error instanceof SyntaxError) return { error: 'configuration is not valid JSON' };
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

async function existence(check: ExistenceCheck): Promise<boolean> {
  try {
    const info = await stat(check.path);
    return check.kind === 'dirExists' ? info.isDirectory() : false;
  } catch (error) {
    if (absent(error)) return check.kind === 'fileAbsent' || check.kind === 'dirAbsent';
    throw error;
  }
}

async function evaluateFileExists(check: Extract<Check, { kind: 'fileExists' }>): Promise<{ pass: boolean; evidence: string }> {
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  try {
    const initial = await stat(check.path);
    if (!initial.isFile()) return { pass: false, evidence: `fileExists failed: ${check.path} is not a regular file` };
    const needsContent = check.contains !== undefined || check.containsRegex !== undefined;
    const initialSizeEvidence = `size=${initial.size}${check.minBytes === undefined ? '' : ` minBytes=${check.minBytes}`}${check.maxBytes === undefined ? '' : ` maxBytes=${check.maxBytes}`}`;
    if ((check.minBytes !== undefined && initial.size < check.minBytes) ||
        (check.maxBytes !== undefined && initial.size > check.maxBytes)) {
      return { pass: false, evidence: `fileExists failed: ${check.path} ${initialSizeEvidence}` };
    }
    if (!needsContent && check.sha256 === undefined) return { pass: true, evidence: `fileExists passed: ${check.path} ${initialSizeEvidence}` };
    handle = await open(check.path, constants.O_RDONLY | NONBLOCK_OPEN);
    const before = await handle.stat();
    if (!before.isFile()) return { pass: false, evidence: `fileExists failed: ${check.path} is not a regular file` };
    const sizeEvidence = `size=${before.size}${check.minBytes === undefined ? '' : ` minBytes=${check.minBytes}`}${check.maxBytes === undefined ? '' : ` maxBytes=${check.maxBytes}`}`;
    if ((check.minBytes !== undefined && before.size < check.minBytes) ||
        (check.maxBytes !== undefined && before.size > check.maxBytes)) {
      return { pass: false, evidence: `fileExists failed: ${check.path} ${sizeEvidence}` };
    }
    if (check.sha256 !== undefined && before.size > MAX_HASH_BYTES) throw new Error('fileExists sha256 exceeds the 64 MiB hash limit');

    const headBytes = needsContent ? check.headBytes ?? DEFAULT_FILE_HEAD_BYTES : 0;
    const head = Buffer.allocUnsafe(headBytes);
    const buffer = Buffer.allocUnsafe(64 * 1024);
    const hash = check.sha256 === undefined ? undefined : createHash('sha256');
    let read = 0;
    let headLength = 0;
    const readLimit = before.size === 0 ? (hash === undefined ? headBytes : MAX_HASH_BYTES) : before.size;
    while (read < readLimit && (hash !== undefined || headLength < headBytes)) {
      const remaining = readLimit - read;
      const wanted = hash === undefined ? Math.min(buffer.length, remaining, headBytes - headLength) : Math.min(buffer.length, remaining);
      if (wanted <= 0) break;
      const { bytesRead } = await handle.read(buffer, 0, wanted, null);
      if (bytesRead === 0) break;
      read += bytesRead;
      hash?.update(buffer.subarray(0, bytesRead));
      if (headLength < headBytes) {
        const take = Math.min(bytesRead, headBytes - headLength);
        buffer.copy(head, headLength, 0, take);
        headLength += take;
      }
    }
    if (before.size === 0 && hash !== undefined && read === MAX_HASH_BYTES) {
      const { bytesRead } = await handle.read(buffer, 0, 1, null);
      if (bytesRead !== 0) throw new Error('fileExists sha256 exceeds the 64 MiB hash limit');
    }
    const observations: string[] = [];
    let pass = true;
    if (needsContent) {
      const text = head.subarray(0, headLength).toString('utf8');
      observations.push(`headBytes=${headLength}`);
      if (check.contains !== undefined) {
        const matched = text.toLowerCase().includes(check.contains.toLowerCase());
        pass = pass && matched;
        observations.push(`contains=${matched ? 'matched' : 'missed'}`);
      }
      if (check.containsRegex !== undefined) {
        const matched = await matchesFileRegex(check.containsRegex, text);
        pass = pass && matched;
        observations.push(`containsRegex=${matched ? 'matched' : 'missed'}`);
      }
    }
    if (hash !== undefined) {
      const actual = hash.digest('hex');
      pass = pass && actual === check.sha256;
      observations.push(`sha256=${actual} expected=${check.sha256}`);
    }
    const after = await handle.stat();
    const current = await stat(check.path);
    if ((hash !== undefined && before.size > 0 && read !== before.size) ||
        headLength !== Math.min(before.size === 0 ? read : before.size, headBytes) ||
        !fileObservationStable(before, after, current)) {
      throw new Error('file changed during content or sha256 observation');
    }
    return { pass, evidence: `fileExists ${pass ? 'passed' : 'failed'}: ${check.path} ${sizeEvidence} ${observations.join(' ')}` };
  } catch (error) {
    if (absent(error) || errorCode(error) === 'EISDIR') {
      return { pass: false, evidence: `fileExists failed: ${check.path}` };
    }
    throw error;
  } finally {
    await handle?.close();
  }
}

type Evaluation = { status: 'pass' | 'fail' | 'error'; evidence: string };

async function evaluateLeaf(
  check: LeafCheck,
  system: ReturnType<typeof createSystemStateSession>,
  env: ReturnType<typeof createEnvStateSession>,
  inputHolds: ReturnType<typeof createInputHoldStateSession>,
): Promise<Evaluation> {
  if (check.kind === 'inputHoldsEmpty') {
    const result = await inputHolds.evaluate(check);
    return { status: result.pass ? 'pass' : 'fail', evidence: result.evidence };
  }
  if (check.kind === 'envVar') {
    const result = await env.evaluate(check);
    return { status: result.pass ? 'pass' : 'fail', evidence: result.evidence };
  }
  if (!('path' in check)) {
    const result = await system.evaluate(check);
    return { status: result.pass ? 'pass' : 'fail', evidence: result.evidence };
  }
  if (check.kind === 'officeTextContains') {
    const result = await evaluateOfficeTextContains(check);
    return { status: result.pass ? 'pass' : 'fail', evidence: result.evidence };
  }
  if (check.kind === 'fileExists') {
    const result = await evaluateFileExists(check);
    return { status: result.pass ? 'pass' : 'fail', evidence: result.evidence };
  }
  if (check.kind === 'fileContains') {
    let text: string;
    try {
      text = (await readBoundedFinalStateFile(check.path, MAX_FILE_BYTES)).toString('utf8');
    } catch (error) {
      if (absent(error) || errorCode(error) === 'EISDIR') {
        return { status: 'fail', evidence: `${check.kind} failed: ${check.path}` };
      }
      throw error;
    }
    const pass = text.includes(check.text);
    return { status: pass ? 'pass' : 'fail', evidence: `${check.kind} ${pass ? 'passed' : 'failed'}: ${check.path}` };
  }
  const pass = await existence(check);
  return { status: pass ? 'pass' : 'fail', evidence: `${check.kind} ${pass ? 'passed' : 'failed'}: ${check.path}` };
}

async function evaluateSafe(
  check: Check,
  system: ReturnType<typeof createSystemStateSession>,
  env: ReturnType<typeof createEnvStateSession>,
  inputHolds: ReturnType<typeof createInputHoldStateSession>,
): Promise<Evaluation> {
  try {
    return await evaluate(check, system, env, inputHolds);
  } catch (error) {
    return { status: 'error', evidence: `${check.kind} error: ${error instanceof Error ? error.message : String(error)}` };
  }
}

async function evaluate(
  check: Check,
  system: ReturnType<typeof createSystemStateSession>,
  env: ReturnType<typeof createEnvStateSession>,
  inputHolds: ReturnType<typeof createInputHoldStateSession>,
): Promise<Evaluation> {
  if (check.kind === 'not') {
    const inner = await evaluateSafe(check.check, system, env, inputHolds);
    if (inner.status === 'error') return { status: 'error', evidence: `not error: ${inner.evidence}` };
    return inner.status === 'pass'
      ? { status: 'fail', evidence: `not failed: ${inner.evidence}` }
      : { status: 'pass', evidence: `not passed: ${inner.evidence}` };
  }
  if (check.kind === 'allOf') {
    let firstError: Evaluation | undefined;
    for (const child of check.checks) {
      const result = await evaluateSafe(child, system, env, inputHolds);
      if (result.status === 'fail') return { status: 'fail', evidence: `allOf failed: ${result.evidence}` };
      if (result.status === 'error') firstError ??= result;
    }
    return firstError
      ? { status: 'error', evidence: `allOf error: ${firstError.evidence}` }
      : { status: 'pass', evidence: `allOf passed: ${check.checks.length} checks` };
  }
  if (check.kind === 'anyOf') {
    let firstError: Evaluation | undefined;
    let firstFail: Evaluation | undefined;
    for (const child of check.checks) {
      const result = await evaluateSafe(child, system, env, inputHolds);
      if (result.status === 'pass') return { status: 'pass', evidence: `anyOf passed: ${result.evidence}` };
      if (result.status === 'error') firstError ??= result;
      else firstFail ??= result;
    }
    if (firstError && !firstFail) return { status: 'error', evidence: `anyOf error: ${firstError.evidence}` };
    return { status: 'fail', evidence: `anyOf failed: ${(firstFail ?? firstError)?.evidence ?? 'no alternative passed'}` };
  }
  return evaluateLeaf(check, system, env, inputHolds);
}

function configuredObserver(path: string, systemDeps: FinalStateSystemDeps): FinalStateObserver {
  let loaded: Promise<Loaded> | undefined;
  return async (request: FinalStateObservationRequest) => {
    loaded ??= loadBindings(path);
    const config = await loaded;
    if ('error' in config) return { status: 'error', evidence: `final-state checks configuration: ${config.error}` };
    const task = config.tasks.find(candidate =>
      candidate.goal === request.goal &&
      candidate.successCriteria.length === request.successCriteria.length &&
      candidate.successCriteria.every((criterion, index) => criterion === request.successCriteria[index]));
    if (!task) {
      return { status: 'unavailable', evidence: 'no final-state checks exactly bound to this goal and successCriteria' };
    }
    const system = createSystemStateSession(systemDeps);
    const env = createEnvStateSession(systemDeps);
    const inputHolds = createInputHoldStateSession(systemDeps, request.surface);
    const checkpoints = [];
    for (const [index, check] of task.checks.entries()) {
      try {
        const result = await evaluate(check, system, env, inputHolds);
        checkpoints.push({ index, kind: check.kind, ...result });
      } catch (error) {
        checkpoints.push({
          index, kind: check.kind, status: 'error' as const,
          evidence: `${check.kind} error: ${error instanceof Error ? error.message : String(error)}`,
        });
      }
    }
    const firstError = checkpoints.find(check => check.status === 'error');
    if (firstError !== undefined) return { status: 'error', evidence: firstError.evidence, checkpoints };
    const firstFailure = checkpoints.find(check => check.status === 'fail');
    const passed = checkpoints.filter(check => check.status === 'pass').length;
    const total = checkpoints.length;
    if (firstFailure !== undefined) {
      return {
        status: 'fail', evidence: firstFailure.evidence, checkpoints,
        partialScore: { passed, total, score: total === 0 ? 0 : passed / total },
      };
    }
    return {
      status: 'pass', evidence: `${passed} independent host-bound final-state checks passed`,
      checkpoints, partialScore: { passed, total, score: 1 },
    };
  };
}

export function resolveFinalStateObserver(
  config: Config,
  explicit: unknown,
  systemDeps: FinalStateSystemDeps = {},
): FinalStateObserver | undefined {
  if (explicit !== undefined) {
    return typeof explicit === 'function'
      ? explicit as FinalStateObserver
      : async () => ({ status: 'error', evidence: 'invalid explicit finalStateObserver' });
  }
  const path = config?.finalStateChecksPath;
  if (path === undefined || path === null || path === '') return undefined;
  if (typeof path !== 'string') {
    return async () => ({ status: 'error', evidence: 'finalStateChecksPath must be a string' });
  }
  if (path.trim() === '') return undefined;
  return configuredObserver(path, systemDeps);
}
