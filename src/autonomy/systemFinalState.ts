import { isRecord as record } from '../dialects/recordShape';
import { Buffer } from 'node:buffer';
import { TextDecoder } from 'node:util';
import { execFileBounded } from '../processExec';
import type { FinalStateEnvDeps } from './envFinalState';
import type { FinalStateInputHoldDeps } from './inputHoldFinalState';

const PROCESS_KINDS = new Set(['processRunning', 'processAbsent']);
const WINDOW_KINDS = new Set(['windowExists', 'windowAbsent', 'windowCount']);
const REGISTRY_KINDS = new Set(['registryKey', 'registryValue']);
const WINDOW_SENTINEL = 'DSH_FINAL_STATE_WINDOWS_OK';
const MAX_COMMAND_BYTES = 1_048_576;
const MAX_PROCESS_ROWS = 8_192;
const MAX_WINDOWS = 1_024;
const MAX_TITLE_CHARS = 512;
const MAX_REGEX_CHARS = 256;
const MAX_NAME_CHARS = 255;
const MAX_NAMES = 32;
const MAX_REGISTRY_KEY_CHARS = 1_024;
const MAX_REGISTRY_VALUE_CHARS = 255;
const MAX_REGISTRY_MATCH_CHARS = 4_096;
const MAX_REGISTRY_VALUES = 4_096;
const UINT32_MAX = 0xffff_ffff;

export type ProcessStateCheck =
  | { kind: 'processRunning' | 'processAbsent'; name?: string; names?: string[]; pid?: number };

export type WindowStateCheck =
  | { kind: 'windowExists'; titleRegex: string }
  | { kind: 'windowAbsent'; titleRegex: string }
  | { kind: 'windowCount'; titleRegex: string; equals?: number; gte?: number; lte?: number };

export type RegistryKeyCheck =
  | { kind: 'registryKey'; hive: RegistryHive; key: string; exists?: boolean };

export type RegistryValueCheck =
  | { kind: 'registryValue'; hive: RegistryHive; key: string; value: string; equals?: string; contains?: string };

export type RegistryStateCheck = RegistryKeyCheck | RegistryValueCheck;
export type RegistryHive = 'HKCU' | 'HKLM' | 'HKCR' | 'HKU' | 'HKCC';
export type SystemStateCheck = ProcessStateCheck | WindowStateCheck | RegistryStateCheck;

export interface FinalStateSystemDeps extends FinalStateEnvDeps, FinalStateInputHoldDeps {
  platform?: string;
  run?: (file: string, args: readonly string[]) => Promise<{ stdout: Buffer; stderr: Buffer }>;
}

export interface SystemStateSession {
  evaluate(check: SystemStateCheck): Promise<{ pass: boolean; evidence: string }>;
}

interface ProcessRow { name: string; pid: number }

function fail(message: string): never {
  throw new Error(message);
}

function boundedName(value: unknown, where: string): string {
  if (typeof value !== 'string' || value.trim() !== value || value.length === 0 || value.length > MAX_NAME_CHARS ||
      /[\u0000-\u001f\u007f]/.test(value)) {
    fail(`${where} must be a trimmed process name of 1-${MAX_NAME_CHARS} characters without controls`);
  }
  return value;
}

function processNameKey(name: string): string {
  const lower = name.toLowerCase();
  return lower.endsWith('.exe') ? lower : `${lower}.exe`;
}

function parseProcessCheck(value: Record<string, unknown>, where: string): ProcessStateCheck {
  const hasName = value.name !== undefined;
  const hasNames = value.names !== undefined;
  if (hasName === hasNames) fail(`${where} requires exactly one of name or names`);
  if (value.holdMs !== undefined) fail(`${where}.holdMs is unsupported`);
  let names: string[];
  if (hasName) {
    names = [boundedName(value.name, `${where}.name`)];
  } else {
    if (!Array.isArray(value.names) || value.names.length === 0 || value.names.length > MAX_NAMES) {
      fail(`${where}.names must contain 1-${MAX_NAMES} process names`);
    }
    names = value.names.map((name, index) => boundedName(name, `${where}.names[${index}]`));
  }
  const keys = names.map(processNameKey);
  if (new Set(keys).size !== keys.length) fail(`${where} contains duplicate process names`);
  let pid: number | undefined;
  if (value.pid !== undefined) {
    if (!Number.isInteger(value.pid) || (value.pid as number) <= 0 || (value.pid as number) > UINT32_MAX) {
      fail(`${where}.pid must be a positive 32-bit integer`);
    }
    pid = value.pid as number;
  }
  return { kind: value.kind as ProcessStateCheck['kind'], names, ...(pid === undefined ? {} : { pid }) };
}

export function compileFinalStateRegex(pattern: unknown, where: string, field = 'titleRegex'): RegExp {
  if (typeof pattern !== 'string' || pattern.length === 0 || pattern.length > MAX_REGEX_CHARS ||
      /[\u0000-\u001f\u007f]/.test(pattern)) {
    fail(`${where}.${field} must contain 1-${MAX_REGEX_CHARS} characters without controls`);
  }
  const groups: Array<{ hasQuantifier: boolean; hasAlternation: boolean }> = [];
  let canQuantify = false;
  let quantifierAfter = false;
  let groupHasQuantifier = false;
  let groupHasAlternation = false;
  let quantifiedAtoms = 0;
  let variableQuantifiers = 0;
  for (let index = 0; index < pattern.length; index++) {
    const char = pattern[index]!;
    if (char === '\\') {
      const escaped = pattern[++index];
      if (escaped === undefined) fail(`${where}.${field} has a trailing escape`);
      if (/[0-9]/.test(escaped)) fail(`${where}.${field} must not use backreferences`);
      if (/[A-Za-z]/.test(escaped) && !'dDwWsSbB'.includes(escaped)) {
        fail(`${where}.${field} uses an unsupported escape`);
      }
      canQuantify = !(escaped === 'b' || escaped === 'B');
      quantifierAfter = false;
      groupHasQuantifier = false;
      groupHasAlternation = false;
      continue;
    }
    if (char === '[') {
      let cursor = index + 1;
      if (pattern[cursor] === '^') cursor++;
      if (pattern[cursor] === ']') fail(`${where}.${field} must not use empty character classes`);
      let closed = false;
      for (; cursor < pattern.length; cursor++) {
        if (pattern[cursor] === '\\') cursor++;
        else if (pattern[cursor] === ']') {
          closed = true;
          index = cursor;
          break;
        }
      }
      if (!closed) fail(`${where}.${field} has an unterminated character class`);
      canQuantify = true;
      quantifierAfter = false;
      groupHasQuantifier = false;
      groupHasAlternation = false;
      continue;
    }
    if (char === '(') {
      if (pattern[index + 1] === '?') fail(`${where}.${field} must not use lookaround or named groups`);
      groups.push({ hasQuantifier: false, hasAlternation: false });
      canQuantify = false;
      quantifierAfter = false;
      groupHasQuantifier = false;
      groupHasAlternation = false;
      continue;
    }
    if (char === ')') {
      const inner = groups.pop();
      if (inner === undefined) fail(`${where}.${field} has an unmatched closing group`);
      if (groups.length > 0) {
        if (inner.hasQuantifier) groups[groups.length - 1]!.hasQuantifier = true;
        if (inner.hasAlternation) groups[groups.length - 1]!.hasAlternation = true;
      }
      canQuantify = true;
      quantifierAfter = false;
      groupHasQuantifier = inner.hasQuantifier;
      groupHasAlternation = inner.hasAlternation;
      continue;
    }
    if (char === '|') {
      if (groups.length > 0) groups[groups.length - 1]!.hasAlternation = true;
      canQuantify = false;
      quantifierAfter = false;
      groupHasQuantifier = false;
      groupHasAlternation = false;
      continue;
    }
    if (char === '*' || char === '+' || char === '?' || char === '{') {
      if (!canQuantify || quantifierAfter) fail(`${where}.${field} has an invalid quantifier`);
      let variable = char !== '{';
      if (char === '{') {
        const match = pattern.slice(index).match(/^\{(\d+)(?:,(\d*))?\}/);
        if (!match) fail(`${where}.${field} has an invalid bounded quantifier`);
        const lower = Number(match[1]);
        const upper = match[2] === undefined ? lower : match[2] === '' ? Number.POSITIVE_INFINITY : Number(match[2]);
        if (!Number.isSafeInteger(lower) || lower > 64 || (upper !== Number.POSITIVE_INFINITY && (!Number.isSafeInteger(upper) || upper > 64 || upper < lower))) {
          fail(`${where}.${field} has an excessive fixed repetition`);
        }
        variable = lower !== upper;
        index += match[0].length - 1;
      }
      if (groupHasQuantifier) fail(`${where}.${field} has a nested quantifier`);
      if (groupHasAlternation) fail(`${where}.${field} must not quantify an ambiguous alternation`);
      quantifiedAtoms++;
      variableQuantifiers += variable ? 1 : 0;
      if (quantifiedAtoms > 16 || variableQuantifiers > 1) fail(`${where}.${field} has too many variable expressions`);
      if (groups.length > 0) groups[groups.length - 1]!.hasQuantifier = true;
      canQuantify = false;
      quantifierAfter = true;
      groupHasQuantifier = false;
      groupHasAlternation = false;
      continue;
    }
    if (char === '^' || char === '$') {
      canQuantify = false;
      quantifierAfter = false;
      groupHasQuantifier = false;
      groupHasAlternation = false;
      continue;
    }
    if (char === ']') fail(`${where}.${field} has an unmatched closing character class`);
    canQuantify = true;
    quantifierAfter = false;
    groupHasQuantifier = false;
    groupHasAlternation = false;
  }
  if (groups.length > 0) fail(`${where}.${field} has an unclosed group`);
  try {
    return new RegExp(pattern, 'i');
  } catch {
    fail(`${where}.${field} is invalid`);
  }
}

function parseWindowCheck(value: Record<string, unknown>, where: string): WindowStateCheck {
  if (value.holdMs !== undefined) fail(`${where}.holdMs is unsupported`);
  compileFinalStateRegex(value.titleRegex, where);
  if (value.kind !== 'windowCount') return { kind: value.kind as 'windowExists' | 'windowAbsent', titleRegex: value.titleRegex as string };
  const comparisons: Array<'equals' | 'gte' | 'lte'> = ['equals', 'gte', 'lte'];
  const selected = comparisons.filter(key => value[key] !== undefined);
  if (selected.length === 0) fail(`${where} requires equals, gte, or lte`);
  const parsed: Pick<Extract<WindowStateCheck, { kind: 'windowCount' }>, 'equals' | 'gte' | 'lte'> = {};
  for (const key of selected) {
    const count = value[key];
    if (!Number.isInteger(count) || (count as number) < 0 || (count as number) > MAX_WINDOWS) {
      fail(`${where}.${key} must be an integer from 0 to ${MAX_WINDOWS}`);
    }
    parsed[key] = count as number;
  }
  return { kind: 'windowCount', titleRegex: value.titleRegex as string, ...parsed };
}

const REGISTRY_HIVES: Record<string, RegistryHive> = {
  HKCU: 'HKCU', HKLM: 'HKLM', HKCR: 'HKCR', HKU: 'HKU', HKCC: 'HKCC',
  HKEY_CURRENT_USER: 'HKCU', HKEY_LOCAL_MACHINE: 'HKLM', HKEY_CLASSES_ROOT: 'HKCR',
  HKEY_USERS: 'HKU', HKEY_CURRENT_CONFIG: 'HKCC',
};

function registryHive(value: unknown, where: string): RegistryHive {
  if (value === undefined) return 'HKCU';
  if (typeof value !== 'string') fail(`${where}.hive must name a supported registry hive`);
  const hive = REGISTRY_HIVES[value.toUpperCase()];
  if (hive === undefined) fail(`${where}.hive is not a supported registry hive`);
  return hive;
}

function registryKey(value: unknown, where: string): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_REGISTRY_KEY_CHARS ||
      value.trim() !== value || /[\u0000-\u001f\u007f]/.test(value) || /^[\\/]/.test(value) ||
      value.split('\\').some(part => part === '' || part === '.' || part === '..')) {
    fail(`${where}.key must be a bounded relative registry key without empty or traversal components`);
  }
  return value;
}

function registryValueName(value: unknown, where: string): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_REGISTRY_VALUE_CHARS ||
      value.trim() !== value || /[\u0000-\u001f\u007f]/.test(value)) {
    fail(`${where}.value must be a trimmed registry value name of 1-${MAX_REGISTRY_VALUE_CHARS} characters`);
  }
  return value;
}

function parseRegistryCheck(value: Record<string, unknown>, where: string): RegistryStateCheck {
  if (value.holdMs !== undefined) fail(`${where}.holdMs is unsupported`);
  const hive = registryHive(value.hive, where);
  const key = registryKey(value.key, where);
  if (value.kind === 'registryKey') {
    if (value.exists !== undefined && typeof value.exists !== 'boolean') fail(`${where}.exists must be boolean`);
    return { kind: 'registryKey', hive, key, ...(value.exists === undefined ? {} : { exists: value.exists }) };
  }
  const name = registryValueName(value.value, where);
  const selected = ['equals', 'contains'].filter(field => value[field] !== undefined);
  if (selected.length > 1) fail(`${where} equals and contains are mutually exclusive`);
  const parsed: Pick<RegistryValueCheck, 'equals' | 'contains'> = {};
  for (const field of selected as Array<'equals' | 'contains'>) {
    const match = value[field];
    if (typeof match !== 'string' || match.length > MAX_REGISTRY_MATCH_CHARS ||
        (field === 'contains' && match.length === 0) || match.includes('\0')) {
      fail(`${where}.${field} must be a bounded string without NUL`);
    }
    parsed[field] = match;
  }
  return { kind: 'registryValue', hive, key, value: name, ...parsed };
}

export function isSystemStateCheckKind(kind: string): kind is SystemStateCheck['kind'] {
  return PROCESS_KINDS.has(kind) || WINDOW_KINDS.has(kind) || REGISTRY_KINDS.has(kind);
}

export function parseSystemStateCheck(value: unknown, where: string): SystemStateCheck {
  if (!record(value) || typeof value.kind !== 'string' || !isSystemStateCheckKind(value.kind)) {
    fail(`${where} is not a supported process/window/registry check`);
  }
  if (REGISTRY_KINDS.has(value.kind)) return parseRegistryCheck(value, where);
  return PROCESS_KINDS.has(value.kind) ? parseProcessCheck(value, where) : parseWindowCheck(value, where);
}

function decodeOem(buffer: Buffer): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch {
    return new TextDecoder('ibm866').decode(buffer);
  }
}

function commandResult(result: { stdout: Buffer; stderr: Buffer }, label: string): { stdout: Buffer; stderr: Buffer } {
  if (!Buffer.isBuffer(result.stdout) || !Buffer.isBuffer(result.stderr)) fail(`${label} channel returned non-binary output`);
  if (result.stdout.length > MAX_COMMAND_BYTES) fail(`${label} channel output exceeds limit`);
  if (result.stderr.length !== 0) fail(`${label} channel returned stderr`);
  return result;
}

function parseProcesses(result: { stdout: Buffer; stderr: Buffer }): ProcessRow[] {
  const output = commandResult(result, 'process');
  const text = decodeOem(output.stdout).replace(/^\uFEFF/, '');
  const lines = text.split(/\r?\n/).filter(line => line !== '');
  if (lines.length === 0 || lines.length > MAX_PROCESS_ROWS) fail('process channel returned an invalid row count');
  return lines.map((line, index): ProcessRow => {
    const match = line.match(/^"((?:[^"]|"")*)","([0-9]+)",/);
    if (!match) fail(`process channel returned malformed CSV at row ${index + 1}`);
    const name = match[1]!.replace(/""/g, '"');
    const pid = Number(match[2]);
    if (name.length === 0 || name.length > MAX_NAME_CHARS || /[\u0000-\u001f\u007f]/.test(name) ||
        !Number.isSafeInteger(pid) || pid <= 0 || pid > UINT32_MAX) {
      fail(`process channel returned an invalid row at ${index + 1}`);
    }
    return { name, pid };
  });
}

function decodeWindowTitle(encoded: string): string {
  if (encoded.length === 0 || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded)) {
    fail('window channel returned invalid base64');
  }
  const bytes = Buffer.from(encoded, 'base64');
  if (bytes.toString('base64') !== encoded) fail('window channel returned non-canonical base64');
  let title: string;
  try {
    title = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    fail('window channel returned invalid UTF-8');
  }
  if (title.length === 0 || title.length > MAX_TITLE_CHARS || title.trim() === '' || /[\u0000\u0001-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(title)) {
    fail('window channel returned an invalid title');
  }
  return title;
}

function parseWindows(result: { stdout: Buffer; stderr: Buffer }): string[] {
  const output = commandResult(result, 'window');
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(output.stdout).replace(/^\uFEFF/, '');
  } catch {
    fail('window channel returned invalid UTF-8');
  }
  const lines = text.split(/\r?\n/);
  if (lines[lines.length - 1] === '') lines.pop();
  const titles: string[] = [];
  let sentinel = false;
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!;
    if (sentinel) fail('window channel returned data after its success sentinel');
    if (line === WINDOW_SENTINEL) {
      sentinel = true;
      continue;
    }
    if (titles.length >= MAX_WINDOWS) fail('window channel returned too many windows');
    const match = line.match(/^([1-9][0-9]*)\t([A-Za-z0-9+/]*={0,2})$/);
    if (!match || Number(match[1]) > UINT32_MAX) fail('window channel returned malformed output');
    titles.push(decodeWindowTitle(match[2]!));
  }
  if (!sentinel) fail('window channel is missing its success sentinel');
  return titles;
}

function decodeRegistryText(buffer: Buffer, label: string): string {
  for (const encoding of ['utf-8', 'gb18030', 'ibm866'] as const) {
    try {
      const text = new TextDecoder(encoding, { fatal: true }).decode(buffer).replace(/^\uFEFF/, '');
      if (!text.includes('\0')) return text;
    } catch { /* try the next Windows console encoding */ }
  }
  fail(`${label} channel returned invalid text`);
}

interface RegistryValueRow { name: string; type: string; data: string }
interface RegistrySnapshot { exists: boolean; values: RegistryValueRow[] }

function registryHeader(line: string): { hive: RegistryHive; key: string } | undefined {
  const separator = line.indexOf('\\');
  if (separator < 0) return undefined;
  const hive = REGISTRY_HIVES[line.slice(0, separator).toUpperCase()];
  if (hive === undefined) return undefined;
  const key = line.slice(separator + 1);
  if (key.length === 0 || key.length > MAX_REGISTRY_KEY_CHARS || /[\u0000-\u001f\u007f]/.test(key)) return undefined;
  return { hive, key };
}

function parseRegistryOutput(result: { stdout: Buffer; stderr: Buffer }, root: string): RegistrySnapshot {
  const output = commandResult(result, 'registry');
  const lines = decodeRegistryText(output.stdout, 'registry').split(/\r?\n/).filter(line => line !== '');
  const header = lines.length === 0 ? undefined : registryHeader(lines[0]!);
  const rootSeparator = root.indexOf('\\');
  const rootHive = root.slice(0, rootSeparator);
  const rootKey = root.slice(rootSeparator + 1);
  if (header?.hive !== rootHive || header.key.toLowerCase() !== rootKey.toLowerCase()) {
    fail('registry channel returned an unexpected key header');
  }
  const values: RegistryValueRow[] = [];
  let names = new Set<string>();
  let valueCount = 0;
  let inRoot = true;
  for (let index = 1; index < lines.length; index++) {
    const line = lines[index]!;
    if (valueCount >= MAX_REGISTRY_VALUES) fail('registry channel returned too many values');
    if (/^ {0,4}HKEY_[A-Z_]+\\/.test(line)) {
      const section = registryHeader(line.trimStart());
      if (section === undefined || section.hive !== header.hive ||
          !section.key.toLowerCase().startsWith(`${rootKey.toLowerCase()}\\`)) {
        fail(`registry channel returned an unexpected subkey header at row ${index + 1}`);
      }
      inRoot = false;
      names = new Set<string>();
      continue;
    }
    const match = line.match(/^ {4}(.*?) {4}(REG_[A-Z0-9_]+)(?: {4}(.*))?$/);
    if (!match || match[1]!.length === 0 || match[1]!.length > MAX_REGISTRY_VALUE_CHARS ||
        /[\u0000-\u001f\u007f]/.test(match[1]!)) {
      fail(`registry channel returned a malformed value row at row ${index + 1}`);
    }
    valueCount++;
    if (!inRoot) continue;
    const nameKey = match[1]!.toLowerCase();
    if (names.has(nameKey)) fail(`registry channel returned a duplicate value at row ${index + 1}`);
    names.add(nameKey);
    values.push({ name: match[1]!, type: match[2]!, data: match[3] ?? '' });
  }
  return { exists: true, values };
}

function registryFailure(error: unknown): { status?: number; message: string } {
  const status = record(error) && typeof error.status === 'number' ? error.status
    : record(error) && typeof error.code === 'number' ? error.code : undefined;
  const stdout = record(error) ? error.stdout : undefined;
  const stderr = record(error) ? error.stderr : undefined;
  if (!Buffer.isBuffer(stdout) || !Buffer.isBuffer(stderr)) fail('registry channel returned non-binary error output');
  if (stdout.length > MAX_COMMAND_BYTES || stderr.length > MAX_COMMAND_BYTES) {
    fail('registry channel error output exceeds limit');
  }
  const message = decodeRegistryText(stderr, 'registry error');
  return { status, message };
}

function defaultRegistryRun(file: string, args: readonly string[]): Promise<{ stdout: Buffer; stderr: Buffer }> {
  return execFileBounded(file, args, {
    windowsHide: true,
    timeout: 3_000,
    maxBuffer: MAX_COMMAND_BYTES + 1,
  }).catch(error => {
    if (record(error) && typeof error.code === 'number') Object.assign(error, { status: error.code });
    throw error;
  });
}

async function queryRegistry(
  check: RegistryStateCheck,
  platform: string,
  run: (file: string, args: readonly string[]) => Promise<{ stdout: Buffer; stderr: Buffer }>,
): Promise<RegistrySnapshot> {
  if (platform !== 'win32') fail('registry final-state observation requires a win32 host');
  const root = `${check.hive}\\${check.key}`;
  const args = ['query', root];
  if (check.kind === 'registryValue') args.push('/v', check.value);
  let result: { stdout: Buffer; stderr: Buffer };
  try {
    result = await run('reg.exe', args);
  } catch (error) {
    const failure = registryFailure(error);
    const message = failure.message.toLowerCase();
    if (/access is denied|拒绝访问|0x00000005|privilege/i.test(failure.message)) {
      fail('registry channel returned access denied');
    }
    if (/invalid syntax|无效语法|incorrect (?:parameter|syntax)|参数不正确/i.test(failure.message)) {
      fail('registry channel rejected its query syntax');
    }
    if (failure.status === 1 && /unable to find|cannot find|0x00000002|系统找不到指定的|找不到指定的注册表|nicht finden|nicht gefunden|introuvable|pas trouver|peut pas trouver|no se encuentra|no se puede encontrar|puede encontrar|見つかりません|指定された.*見つかり/.test(message)) {
      return { exists: false, values: [] };
    }
    fail('registry channel returned an unclassified command failure');
  }
  return parseRegistryOutput(result, root);
}

function defaultRun(file: string, args: readonly string[]): Promise<{ stdout: Buffer; stderr: Buffer }> {
  return execFileBounded(file, args, {
    windowsHide: true,
    timeout: file === 'powershell.exe' ? 5_000 : 3_000,
    maxBuffer: MAX_COMMAND_BYTES + 1,
  });
}

const WINDOW_SCRIPT = [
  "$ErrorActionPreference='Stop';",
  "$code=@'",
  'using System;',
  'using System.Text;',
  'using System.Runtime.InteropServices;',
  'public static class DshFinalStateWindowProbe {',
  '[DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc callback, IntPtr value);',
  '[DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr window);',
  '[DllImport("user32.dll")] public static extern int GetWindowTextLength(IntPtr window);',
  '[DllImport("user32.dll")] public static extern int GetWindowText(IntPtr window, StringBuilder text, int count);',
  'public delegate bool EnumWindowsProc(IntPtr window, IntPtr value);',
  'public static string[] Capture() {',
  'var values = new System.Collections.Generic.List<string>();',
  'bool ok = EnumWindows((window, value) => {',
  'if (!IsWindowVisible(window)) return true;',
  'int length = GetWindowTextLength(window);',
  'if (length <= 0) return true;',
  'if (length > 512) throw new InvalidOperationException("window title exceeds bound");',
  'var text = new StringBuilder(length + 1);',
  'int copied = GetWindowText(window, text, text.Capacity);',
  'if (copied > 0 && !String.IsNullOrWhiteSpace(text.ToString())) values.Add(Convert.ToBase64String(Encoding.UTF8.GetBytes(text.ToString())));',
  'return true;',
  '}, IntPtr.Zero);',
  'if (!ok) throw new InvalidOperationException("EnumWindows failed");',
  'return values.ToArray();',
  '}',
  '}',
  "'@;",
  '[Console]::OutputEncoding = New-Object Text.UTF8Encoding($false);',
  'foreach ($value in [DshFinalStateWindowProbe]::Capture()) { Write-Output $value; }',
  `Write-Output '${WINDOW_SENTINEL}';`,
].join('\n');

async function evaluateRegistry(
  check: RegistryStateCheck,
  platform: string,
  run: (file: string, args: readonly string[]) => Promise<{ stdout: Buffer; stderr: Buffer }>,
  snapshots: Map<string, Promise<RegistrySnapshot>>,
): Promise<{ pass: boolean; evidence: string }> {
  const queryKey = JSON.stringify([
    check.hive, check.key, check.kind, check.kind === 'registryValue' ? check.value.toLowerCase() : null,
  ]);
  let pending = snapshots.get(queryKey);
  if (pending === undefined) {
    pending = queryRegistry(check, platform, run);
    snapshots.set(queryKey, pending);
  }
  const snapshot = await pending;
  const selector = `${check.hive}\\${check.key}${check.kind === 'registryValue' ? `\\${check.value}` : ''}`;
  if (check.kind === 'registryKey') {
    const expected = check.exists !== false;
    const pass = snapshot.exists === expected;
    return { pass, evidence: `registryKey ${pass ? 'passed' : 'failed'}: ${selector} exists=${snapshot.exists}` };
  }
  if (!snapshot.exists) return { pass: false, evidence: `registryValue failed: ${selector} key absent` };
  const matches = snapshot.values.filter(value => value.name.toLowerCase() === check.value.toLowerCase());
  if (matches.length === 0) return { pass: false, evidence: `registryValue failed: ${selector} value absent` };
  if (matches.length !== 1) fail('registry channel returned an ambiguous value match');
  const actual = matches[0]!;
  const pass = check.equals === undefined && check.contains === undefined
    ? true
    : check.equals !== undefined
      ? actual.data === check.equals
      : actual.data.toLowerCase().includes(check.contains!.toLowerCase());
  return { pass, evidence: `registryValue ${pass ? 'passed' : 'failed'}: ${selector} value present type=${actual.type}` };
}

export function createSystemStateSession(deps: FinalStateSystemDeps = {}): SystemStateSession {
  const platform = deps.platform ?? process.platform;
  const run = deps.run ?? defaultRun;
  const registryRun = deps.run ?? defaultRegistryRun;
  let processes: Promise<ProcessRow[]> | undefined;
  let windows: Promise<string[]> | undefined;
  const registrySnapshots = new Map<string, Promise<RegistrySnapshot>>();
  const requireWindows = (): void => {
    if (platform !== 'win32') fail('process/window final-state observation requires a win32 host');
  };
  const processSnapshot = (): Promise<ProcessRow[]> => {
    requireWindows();
    processes ??= Promise.resolve().then(() => run('tasklist', ['/FO', 'CSV', '/NH'])).then(parseProcesses);
    return processes;
  };
  const windowSnapshot = (): Promise<string[]> => {
    requireWindows();
    const encoded = Buffer.from(WINDOW_SCRIPT, 'utf16le').toString('base64');
    windows ??= Promise.resolve().then(() => run('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded])).then(parseWindows);
    return windows;
  };
  return {
    async evaluate(check): Promise<{ pass: boolean; evidence: string }> {
      if (check.kind === 'registryKey' || check.kind === 'registryValue') {
        return evaluateRegistry(check, platform, registryRun, registrySnapshots);
      }
      if (!('titleRegex' in check)) {
        const rows = await processSnapshot();
        const names = new Set((check.names ?? [check.name!]).map(processNameKey));
        const matches = rows.some(row => names.has(processNameKey(row.name)) && (check.pid === undefined || row.pid === check.pid));
        const pass = check.kind === 'processRunning' ? matches : !matches;
        const selector = `${(check.names ?? [check.name!]).join('|')}${check.pid === undefined ? '' : ` pid=${check.pid}`}`;
        return { pass, evidence: `${check.kind} ${pass ? 'passed' : 'failed'}: ${selector}` };
      }
      const titles = await windowSnapshot();
      const pattern = compileFinalStateRegex(check.titleRegex, 'window check');
      let count = 0;
      for (const title of titles) {
        if (pattern.test(title)) count++;
      }
      const pass = check.kind === 'windowExists' ? count > 0
        : check.kind === 'windowAbsent' ? count === 0
          : (check.equals === undefined || count === check.equals) &&
            (check.gte === undefined || count >= check.gte) &&
            (check.lte === undefined || count <= check.lte);
      const bounds = check.kind === 'windowCount'
        ? ` count=${count}${check.equals === undefined ? '' : ` equals=${check.equals}`}${check.gte === undefined ? '' : ` gte=${check.gte}`}${check.lte === undefined ? '' : ` lte=${check.lte}`}`
        : ` count=${count}`;
      return { pass, evidence: `${check.kind} ${pass ? 'passed' : 'failed'}: /${check.titleRegex}/i${bounds}` };
    },
  };
}
