import type { BrowserClick, PreparedBrowserClick } from './browserTarget';
import { assertContactAvailable, contactReads, correlatedBrowserRequest, reserveContact } from './browserContactDeadline';
import { randomUUID } from 'node:crypto';
import { bindBrowserChoiceSettlement, checkBrowserChoiceSettlement, type BrowserChoiceSettlement, type BrowserChoicePlan } from './browserChoiceSettlement';
import { statSync } from 'node:fs';
import { basename, isAbsolute, resolve } from 'node:path';
import type { WebTutorialFormObservation } from './webTutorial';

/** Only for a confirmed refusal before any form write or event. */
export class BrowserFormRefused extends Error {}

export type WebBrowserChoiceType = 'select' | 'checkbox' | 'radio';
export type WebBrowserFieldType = WebBrowserChoiceType | 'file';

export interface WebBrowserChoice {
  label: string;
  value: string;
  checked?: boolean;
}

export interface WebBrowserChoiceResult {
  name: string;
  type: WebBrowserChoiceType;
  value: string;
  checked?: boolean;
  validityValid: true;
  ariaInvalid: false;
}

export interface WebBrowserFileInput {
  label: string;
  filePath: string;
}

export interface WebBrowserFileResult {
  name: string;
  type: 'file';
  fileName: string;
  size: number;
  validityValid: true;
  ariaInvalid: false;
}

export interface WebBrowserChoicePort {
  /** Presence restricts the executor to the single planned choice. Host-only. */
  checkChoiceSettlement?(): ReturnType<typeof checkBrowserChoiceSettlement>;
  setChoice(choice: WebBrowserChoice, signal?: AbortSignal, stillAuthorized?: () => boolean): Promise<WebBrowserChoiceResult>;
  setFileInput?(input: WebBrowserFileInput, signal?: AbortSignal): Promise<WebBrowserFileResult>;
}

export interface WebBrowserDriver extends WebBrowserChoicePort {
  prepareClick(input: BrowserClick): Promise<PreparedBrowserClick>;
  setFileInput(input: WebBrowserFileInput, signal?: AbortSignal): Promise<WebBrowserFileResult>;
  configureDownload(downloadPath: string): Promise<void>;
  observeForm(): Promise<WebTutorialFormObservation>;
  close(): Promise<void>;
}

export type BrowserFormReader = Readonly<Pick<WebBrowserDriver, 'observeForm' | 'close'>>;
export type BrowserChoiceSession = BrowserFormReader & Readonly<Pick<WebBrowserDriver, 'setChoice' | 'checkChoiceSettlement'>>;

export interface WebBrowserTransport {
  request(method: string, params?: Record<string, unknown>): Promise<unknown>;
  close(): Promise<void>;
}

export interface WebBrowserDriverOptions {
  endpoint: string;
  targetId: string;
  /** Required for single-use DOM activations, pinned by the host. */
  expectedPageUrl?: string;
  /** Bind exactly one application-issued, transactional choice. Host configuration only. */
  choiceSettlement?: BrowserChoiceSettlement;
  pointCalibration?: boolean;
  pointRefinement?: boolean;
  pointSearch?: boolean;
  choiceTouch?: boolean;
  numericTouch?: boolean;
  suggestionTouch?: boolean;
  gestureSubmitTouch?: boolean;
  timeoutMs?: number;
  fetch?: typeof fetch;
  connect?: (webSocketUrl: string, timeoutMs: number) => Promise<WebBrowserTransport>;
}

interface SocketLike {
  readyState: number;
  send(data: string): void;
  close(): void;
  addEventListener(type: 'open', listener: () => void): void;
  addEventListener(type: 'message', listener: (event: { data: unknown }) => void): void;
  addEventListener(type: 'error', listener: () => void): void;
  addEventListener(type: 'close', listener: () => void): void;
}

type SocketConstructor = new (url: string) => SocketLike;

const MAX_TARGET_BYTES = 1_000_000;
const MAX_CDP_MESSAGE_BYTES = 1_000_000;
const MAX_DOM_NODES = 20_000;
const MAX_OBSERVED_FIELDS = 1_000;
const MAX_FILE_PATH_CHARS = 4_096;
const MAX_FILE_BYTES = 10 * 1024 * 1024;

function positiveTimeout(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback;
}

function validateFilePath(value: unknown): { filePath: string; fileName: string; size: number } {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_FILE_PATH_CHARS ||
      value.includes('\u0000') || !isAbsolute(value)) {
    throw new Error('web browser file path must be an absolute bounded path');
  }
  let stat;
  try { stat = statSync(value); } catch { throw new Error('web browser file path does not exist'); }
  if (!stat.isFile()) throw new Error('web browser file path is not a regular file');
  if (stat.size > MAX_FILE_BYTES) throw new Error('web browser file exceeds the size limit');
  return { filePath: value, fileName: basename(value), size: stat.size };
}

function validateDownloadDirectory(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_FILE_PATH_CHARS ||
      value.includes('\u0000') || !isAbsolute(value)) {
    throw new Error('web browser download directory must be an absolute bounded path');
  }
  let stat;
  try { stat = statSync(value); } catch { throw new Error('web browser download directory does not exist'); }
  if (!stat.isDirectory()) throw new Error('web browser download path is not a directory');
  return value;
}

function loopbackUrl(raw: unknown, protocol: 'http:' | 'ws:'): URL {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 2_048) {
    throw new Error('CDP endpoint must be an explicit loopback URL');
  }
  let url: URL;
  try { url = new URL(raw); } catch { throw new Error('CDP endpoint is not a valid URL'); }
  const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (url.protocol !== protocol || !['localhost', '127.0.0.1', '::1'].includes(hostname) ||
      url.username !== '' || url.password !== '' || url.search !== '' || url.hash !== '') {
    throw new Error('CDP endpoint must be an explicit loopback URL without credentials');
  }
  return url;
}

async function readTargetList(response: Response, signal: AbortSignal): Promise<unknown> {
  if (!response.ok || response.body === null) throw new Error(`CDP target discovery failed: HTTP ${response.status}`);
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let total = 0;
  let text = '';
  let cancelRequested = false;
  const cancel = () => {
    if (cancelRequested) return;
    cancelRequested = true;
    void Promise.resolve().then(() => reader.cancel()).catch(() => undefined);
  };
  if (signal.aborted) {
    cancel();
    throw new Error('CDP target discovery timed out');
  }
  signal.addEventListener('abort', cancel, { once: true });
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      total += part.value.byteLength;
      if (total > MAX_TARGET_BYTES) throw new Error('CDP target discovery exceeded its byte limit');
      text += decoder.decode(part.value, { stream: true });
    }
    text += decoder.decode();
  } finally {
    signal.removeEventListener('abort', cancel);
    if (!cancelRequested) await reader.cancel().catch(() => undefined);
  }
  return JSON.parse(text) as unknown;
}

async function discoverSocketUrl(fetcher: typeof fetch, endpoint: URL, targetId: string, timeoutMs: number): Promise<string> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new Error('CDP target discovery timed out'));
    }, timeoutMs);
  });
  try {
    return await Promise.race([
      (async () => {
        const response = await fetcher(`${endpoint.href}json/list`, {
          redirect: 'error', signal: controller.signal,
        });
        return targetSocketUrl(await readTargetList(response, controller.signal), targetId);
      })(),
      deadline,
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

async function withDeadline<T>(operation: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(message)), timeoutMs);
  });
  try {
    return await Promise.race([operation, deadline]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

async function connectTransport(
  connect: (webSocketUrl: string, timeoutMs: number) => Promise<WebBrowserTransport>,
  webSocketUrl: string,
  timeoutMs: number,
): Promise<WebBrowserTransport> {
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const pending = (async () => connect(webSocketUrl, timeoutMs))();
  void pending.then(transport => {
    if (timedOut) void Promise.resolve().then(() => transport.close()).catch(() => undefined);
  }, () => undefined);
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      reject(new Error('CDP connection timed out'));
    }, timeoutMs);
  });
  try {
    return await Promise.race([pending, deadline]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function targetSocketUrl(targets: unknown, targetId: string): string {
  if (!Array.isArray(targets)) throw new Error('CDP target discovery did not return a list');
  const matches = targets.filter((item): item is Record<string, unknown> => {
    if (item === null || typeof item !== 'object') return false;
    const row = item as Record<string, unknown>;
    return row.type === 'page' && row.id === targetId;
  });
  if (matches.length !== 1 || typeof matches[0].webSocketDebuggerUrl !== 'string') {
    throw new Error('CDP target page is absent or ambiguous');
  }
  const url = loopbackUrl(matches[0].webSocketDebuggerUrl, 'ws:');
  if (!url.pathname.startsWith('/devtools/page/') || url.pathname !== `/devtools/page/${targetId}`) {
    throw new Error('CDP target WebSocket does not match the requested page');
  }
  return url.href;
}

function createSocketTransport(
  url: string,
  timeoutMs: number,
  capturedSocket?: SocketConstructor | null,
): Promise<WebBrowserTransport> {
  const Socket = capturedSocket === null ? undefined :
    capturedSocket ?? (globalThis as unknown as { WebSocket?: SocketConstructor }).WebSocket;
  if (typeof Socket !== 'function') throw new Error('WebSocket is unavailable for the CDP driver');
  return new Promise((resolve, reject) => {
    let socket: SocketLike;
    try { socket = new Socket(url); } catch (error) { reject(error); return; }
    let opened = false;
    let closed = false;
    let nextId = 1;
    let openingTimer: ReturnType<typeof setTimeout> | undefined;
    const pending = new Map<number, {
      resolve: (value: unknown) => void;
      reject: (error: Error) => void;
      detach: () => void;
    }>();

    const rejectPending = (error: Error): void => {
      for (const entry of pending.values()) {
        entry.detach();
        entry.reject(error);
      }
      pending.clear();
    };
    const fail = (error: Error): void => {
      if (!opened) {
        if (openingTimer !== undefined) clearTimeout(openingTimer);
        reject(error);
      }
      rejectPending(error);
    };
    const finishOpen = (): void => {
      if (opened || closed) return;
      opened = true;
      if (openingTimer !== undefined) clearTimeout(openingTimer);
      resolve({
        request: (method, params = {}) => {
          if (!opened || closed || socket.readyState !== 1) return Promise.reject(new Error('CDP socket is closed'));
          if (typeof method !== 'string' || method.length === 0 || method.length > 128) {
            return Promise.reject(new Error('CDP method is invalid'));
          }
          const reads = contactReads();
          const id = nextId++;
          return new Promise((resolveRequest, rejectRequest) => {
            const timer = setTimeout(() => {
              detach();
              rejectRequest(new Error(`CDP request timed out: ${method}`));
            }, timeoutMs);
            const retire = () => {
              detach();
              rejectRequest(new Error('Contact expired'));
            };
            const detach = () => {
              clearTimeout(timer);
              pending.delete(id);
              reads?.delete(retire);
            };
            reads?.add(retire);
            pending.set(id, { resolve: resolveRequest, reject: rejectRequest, detach });
            try { socket.send(JSON.stringify({ id, method, params })); }
            catch (error) {
              detach();
              rejectRequest(error instanceof Error ? error : new Error('CDP send failed'));
            }
          });
        },
        close: async () => {
          if (closed) return;
          closed = true;
          rejectPending(new Error('CDP socket closed'));
          try { socket.close(); } catch { /* already closed */ }
        },
      });
    };

    socket.addEventListener('open', finishOpen);
    socket.addEventListener('message', event => {
      if (typeof event.data !== 'string') { fail(new Error('CDP binary messages are unsupported')); return; }
      if (Buffer.byteLength(event.data) > MAX_CDP_MESSAGE_BYTES) {
        fail(new Error('CDP message exceeded its byte limit'));
        return;
      }
      let message: unknown;
      try { message = JSON.parse(event.data); } catch { fail(new Error('CDP message is not JSON')); return; }
      if (message === null || typeof message !== 'object') return;
      const row = message as Record<string, unknown>;
      if (typeof row.id !== 'number') return;
      const entry = pending.get(row.id);
      if (entry === undefined) return;
      entry.detach();
      if (row.error !== undefined) {
        const detail = row.error !== null && typeof row.error === 'object'
          ? String((row.error as Record<string, unknown>).message ?? 'CDP error') : 'CDP error';
        entry.reject(new Error(detail.slice(0, 500)));
      } else {
        entry.resolve(row.result);
      }
    });
    socket.addEventListener('error', () => fail(new Error('CDP socket error')));
    socket.addEventListener('close', () => {
      closed = true;
      fail(new Error('CDP socket closed before completion'));
    });
    openingTimer = setTimeout(() => {
      closed = true;
      try { socket.close(); } catch { /* best effort */ }
      fail(new Error('CDP connection timed out'));
    }, timeoutMs);
  });
}

/** Keep the optional host URL check in the renderer task that performs the write. */
function pageGuardExpression(expectedPageUrl?: string): string {
  if (expectedPageUrl === undefined) return '';
  return `if (typeof location === 'undefined' || location.href !== ${JSON.stringify(expectedPageUrl)}) throw new Error('browser page URL changed');`;
}

// Inject the same bounded walk in all form operations. A shadow root or an
// accessible child document does not reset the enclosing page's restrictions.
const formTraversal = `
    const enclosing = node => {
      if (node.assignedSlot || node.parentElement) return node.assignedSlot || node.parentElement;
      const root = node.getRootNode();
      return root.nodeType === 11 ? root.host : root.defaultView?.frameElement;
    };
    const visible = element => {
      if (!element.isConnected) return false;
      let hops = 0;
      for (let node = element; node; node = enclosing(node)) {
        if (++hops > ${MAX_DOM_NODES}) throw new Error('DOM ancestor limit exceeded');
        if (node.hidden || node.inert || normalize(node.getAttribute('aria-hidden')).toLowerCase() === 'true') return false;
        const style = getComputedStyle(node);
        if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse' ||
            style.opacity === '0' || style.contentVisibility === 'hidden') return false;
        if (node === element || node.tagName === 'IFRAME') {
          const rect = node.getBoundingClientRect();
          if (!(rect.width > 0 && rect.height > 0)) return false;
        }
      }
      return true;
    };
    const disabled = element => {
      if (element.disabled || element.readOnly || element.matches?.(':disabled')) return true;
      let hops = 0;
      for (let node = element; node; node = enclosing(node)) {
        if (++hops > ${MAX_DOM_NODES}) throw new Error('DOM ancestor limit exceeded');
        if (node.inert || normalize(node.getAttribute('aria-disabled')).toLowerCase() === 'true') return true;
      }
      return false;
    };
    const collect = accept => {
      const controls = [];
      let nodes = 0;
      const visit = (root, depth) => {
        if (!root) return;
        if (depth > 16) throw new Error('DOM traversal exceeded its depth limit');
        for (const element of root.querySelectorAll('*')) {
          if (++nodes > ${MAX_DOM_NODES}) throw new Error('DOM traversal exceeded its node limit');
          if (element.shadowRoot) visit(element.shadowRoot, depth + 1);
          if (element.tagName === 'IFRAME') {
            let child;
            try { child = element.contentDocument; } catch { /* inaccessible cross-origin frame */ }
            visit(child, depth + 1);
          }
          if (accept(element)) controls.push(element);
        }
      };
      visit(document, 0);
      return controls;
    };`;

function choiceExpression(choice: WebBrowserChoice, expectedPageUrl?: string,
  guarded?: { key: string; plan: Readonly<BrowserChoicePlan> }): string {
  return `(async () => {
    const label = ${JSON.stringify(choice.label)};
    const value = ${JSON.stringify(choice.value)};
    const checked = ${choice.checked === undefined ? 'undefined' : JSON.stringify(choice.checked)};
    const normalize = text => String(text ?? '').replace(/\\s+/g, ' ').trim();
    const labelOf = element => {
      const aria = normalize(element.getAttribute('aria-label'));
      if (aria) return aria;
      const labels = element.labels ? Array.from(element.labels) : [];
      const text = normalize(labels.map(item => item.textContent).join(' '));
      if (text) return text;
      const wrapping = element.closest('label');
      return wrapping ? normalize(wrapping.textContent) : '';
    };
    ${formTraversal}
    const typeOf = element => element.tagName === 'SELECT' ? 'select' :
      (element.type === 'checkbox' || element.type === 'radio' ? element.type : null);
    const find = () => {
      const visibleControls = collect(element => (element.tagName === 'SELECT' || element.tagName === 'INPUT') && typeOf(element)).filter(visible);
      let matches = visibleControls.filter(element => normalize(labelOf(element)).toLowerCase() === normalize(label).toLowerCase());
      if (checked === true && value.length > 0 && matches.length > 0 && matches.every(element => typeOf(element) === 'radio')) {
        const anchor = matches[0];
        const sameGroup = element => element.name === anchor.name &&
          element.form === anchor.form && element.getRootNode() === anchor.getRootNode();
        if (matches.every(sameGroup)) matches = visibleControls.filter(element => typeOf(element) === 'radio' && sameGroup(element) && element.value === value);
      }
      if (matches.length !== 1) throw new Error(matches.length === 0 ? 'choice target is not visible' : 'choice target label is ambiguous');
      return matches[0];
    };
    const optionOf = element => {
      const options = Array.from(element.options).filter(option => option.value === value);
      if (element.multiple || options.length !== 1) throw new Error('select option does not exist exactly once');
      const option = options[0];
      const group = option.parentElement;
      if (option.hidden || disabled(option) || (group?.tagName === 'OPTGROUP' && (group.disabled || group.hidden))) {
        throw new Error('select option is disabled or hidden');
      }
      return option;
    };
    ${guarded ? 'let started = false;' : 'let beforeWrite = true;'}
    try {
      ${pageGuardExpression(expectedPageUrl)}
      const element = find();
      const type = typeOf(element);
      if (disabled(element)) throw new Error('choice target is disabled or read-only');
      if (checked === undefined ? type !== 'select' : type === 'select') throw new Error('choice payload does not match the DOM control type');
      const option = type === 'select' ? optionOf(element) : null;
      if (type !== 'select') {
        if (value.length === 0 || !element.name) throw new Error('choice option value and control name are required');
        if (type === 'radio' && checked !== true) throw new Error('radio can only be selected');
        if (element.value !== value || element.indeterminate) throw new Error('choice option value or state does not match');
      }
      // A retained DOM object is live. Snapshot identity before either listener can rename or reparent it.
      const { name, id, form } = element;
      const root = element.getRootNode();
      const caption = labelOf(element);
      const resultName = name || id || caption;
      if (!resultName || resultName.length > 512) throw new Error('choice target name is invalid');
      const matchesValue = () => element.value === value && (type === 'select'
        ? element.selectedIndex !== -1 : element.checked === checked && !element.indeterminate);
      const initialValue = element.value, initialChecked = element.checked;
      const recheck = (after = true) => {
        ${pageGuardExpression(expectedPageUrl)}
        ${guarded ? `if (type !== ${JSON.stringify(guarded.plan.type)} || name !== ${JSON.stringify(guarded.plan.name)} ||
            caption !== label || element.getAttribute('data-operation-id') !== ${JSON.stringify(guarded.plan.operation)})
          throw new Error('Unbound application choice');` : ''}
        if (find() !== element || typeOf(element) !== type || element.name !== name || element.id !== id ||
            element.form !== form || element.getRootNode() !== root || labelOf(element) !== caption ||
            disabled(element) || (option && optionOf(element) !== option)) throw new Error('choice target changed during execution');
        if (after ? !matchesValue() : matchesValue() || element.value !== initialValue ||
            element.checked !== initialChecked || element.indeterminate) throw new Error('DOM choice verification mismatch');
      };
      const receipt = () => {
        const ariaInvalid = normalize(element.getAttribute('aria-invalid')).toLowerCase();
        if (!element.validity || !element.validity.valid || (ariaInvalid !== '' && ariaInvalid !== 'false')) throw new Error('choice target remains invalid');
        const result = { name: resultName, type, value: checked === false ? '' : element.value, validityValid: true, ariaInvalid: false };
        if (type !== 'select') result.checked = element.checked;
        return result;
      };
      const apply = async () => {
        if (!matchesValue()) {
          ${guarded ? 'started = true;' : 'beforeWrite = false;'}
          if (type === 'select') element.value = value;
          else element.checked = checked;
          element.dispatchEvent(new Event('input', { bubbles: true }));
          await Promise.resolve();
          recheck();
          element.dispatchEvent(new Event('change', { bubbles: true }));
          await Promise.resolve();
          recheck();
        }
        return receipt();
      };
      ${guarded ? `
      recheck(false);
      const key = ${JSON.stringify(guarded.key)};
      let used = false, done = false;
      const handle = Object.freeze({
        prepare() {
          if (used) return false;
          try { recheck(false); return true; } catch { return false; }
        },
        async once() {
          if (used) throw new Error('Choice already attempted');
          used = true;
          try {
            recheck(false);
            await apply();
            done = true;
            return true;
          } catch { return started ? 'uncertain' : 'refused'; }
        },
        read() {
          if (!done) return null;
          recheck();
          return receipt();
        },
        revoke() { used = true; delete globalThis[key]; }
      });
      Object.defineProperty(globalThis, key, {value:handle, configurable:true});
      return handle;` : 'return await apply();'}
    } catch (error) {
      return { error: String(error && error.message || error).slice(0, 500), beforeWrite: ${guarded ? '!started' : 'beforeWrite'} };
    }
  })()`;
}

// Keep the original DOM identity and metadata in the renderer. Never include
// the host path in page JavaScript. Only CDP sees the absolute path.
function fileInputExpression(label: string, expectedPageUrl?: string): string {
  return `(() => {
    const label = ${JSON.stringify(label)};
    const normalize = text => String(text ?? '').replace(/\\s+/g, ' ').trim();
    const labelOf = element => normalize(element.getAttribute('aria-label')) ||
      normalize(Array.from(element.labels || []).map(item => item.textContent).join(' ')) ||
      normalize(element.closest('label')?.textContent) || normalize(element.id);
    ${formTraversal}
    const find = () => {
      const matches = collect(element => element.tagName === 'INPUT' && element.type === 'file').filter(element => visible(element) && normalize(labelOf(element)).toLowerCase() === normalize(label).toLowerCase());
      if (matches.length !== 1) throw new Error(matches.length === 0 ? 'file input target is not visible' : 'file input target label is ambiguous');
      return matches[0];
    };
    ${pageGuardExpression(expectedPageUrl)}
    const element = find();
    const { name, id, form } = element;
    const root = element.getRootNode(), caption = labelOf(element), url = location.href;
    const field = name || id || caption;
    const check = length => {
      if (location.href !== url || find() !== element || !field || field.length > 512 ||
          element.name !== name || element.id !== id || element.form !== form ||
          element.getRootNode() !== root || labelOf(element) !== caption ||
          element.multiple || element.webkitdirectory || disabled(element) || !element.files || element.files.length !== length)
        throw new Error('file input is not eligible or has changed');
    };
    // A populated input can belong to a prior attempt, including a different
    // file with identical name and size. Never overwrite it or fire more events.
    check(0);
    return {
      target() { check(0); return element; },
      selected() { check(1); return element.files[0]; },
      receipt(file) {
        check(1);
        const invalid = normalize(element.getAttribute('aria-invalid')).toLowerCase();
        if (file !== element.files[0] || element.validity?.valid !== true || (invalid && invalid !== 'false'))
          throw new Error('file input verification failed');
        return { name: field, type: 'file', fileName: file.name, size: file.size, validityValid: true, ariaInvalid: false };
      }
    };
  })()`;
}

function observationExpression(expectedPageUrl?: string): string {
  return `(() => {
    ${pageGuardExpression(expectedPageUrl)}
    const normalize = text => String(text ?? '').replace(/\\s+/g, ' ').trim();
    const labelOf = element => normalize(element.getAttribute('aria-label')) ||
      normalize(Array.from(element.labels || []).map(item => item.textContent).join(' ')) ||
      normalize(element.closest('label')?.textContent) || normalize(element.id);
    ${formTraversal}
    const controls = collect(element => element.tagName === 'SELECT' || element.tagName === 'TEXTAREA' || element.tagName === 'INPUT');
    const values = Object.create(null);
    const visibleFields = [];
    const invalidFields = [];
    for (const element of controls) {
      if (!visible(element) || element.disabled || element.type === 'hidden') continue;
      const name = element.name || element.id || labelOf(element);
      if (!name) continue;
      if (element.type !== 'password') {
        const value = element.type === 'file'
          ? (element.files && element.files[0] ? element.files[0].name : '')
          : element.type === 'checkbox' || element.type === 'radio' ? (element.checked ? element.value : '') : element.value;
        if (element.type !== 'radio' || element.checked) values[name] = value;
      }
      visibleFields.push(name);
      const ariaInvalid = normalize(element.getAttribute('aria-invalid')).toLowerCase();
      if (!element.validity || !element.validity.valid || (ariaInvalid !== '' && ariaInvalid !== 'false')) invalidFields.push(name);
      if (visibleFields.length > ${MAX_OBSERVED_FIELDS}) throw new Error('form observation exceeded its field limit');
    }
    const pageUrl = typeof location === 'undefined' ? '' : String(location.href ?? '');
    const pageMatches = ${expectedPageUrl === undefined ? 'true' : `pageUrl === ${JSON.stringify(expectedPageUrl)}`};
    if (!pageMatches) throw new Error('browser page URL changed');
    return { values, visibleFields: Array.from(new Set(visibleFields)), invalidFields: Array.from(new Set(invalidFields)) };
  })()`;
}

function evaluatedValue(result: unknown): unknown {
  if (result === null || typeof result !== 'object') throw new Error('CDP evaluation returned no result');
  const row = result as Record<string, unknown>;
  if (row.exceptionDetails !== undefined) {
    const details = row.exceptionDetails as Record<string, unknown>;
    const exception = details.exception as Record<string, unknown> | undefined;
    const description = typeof exception?.description === 'string' ? exception.description : '';
    throw new Error(description.includes('browser page URL changed') ? 'browser page URL changed' : 'CDP evaluation raised an exception');
  }
  if (row.result === null || typeof row.result !== 'object') throw new Error('CDP evaluation returned no value');
  return (row.result as Record<string, unknown>).value;
}

function evaluatedObjectId(result: unknown): string {
  if (result === null || typeof result !== 'object') throw new Error('CDP evaluation returned no result');
  const row = result as Record<string, unknown>;
  if (row.exceptionDetails !== undefined) throw new Error('CDP evaluation raised an exception');
  if (row.result === null || typeof row.result !== 'object') throw new Error('CDP evaluation returned no object');
  const objectId = (row.result as Record<string, unknown>).objectId;
  if (typeof objectId !== 'string' || objectId === '') throw new Error('CDP evaluation returned no object id');
  return objectId;
}

function stringArray(value: unknown, name: string): string[] {
  if (!Array.isArray(value) || value.length > MAX_OBSERVED_FIELDS ||
      value.some(item => typeof item !== 'string' || item.length === 0 || item.length > 512)) {
    throw new Error(`CDP ${name} is invalid`);
  }
  return [...new Set(value as string[])];
}

function validateChoiceResult(raw: unknown, choice: WebBrowserChoice): WebBrowserChoiceResult {
  if (raw === null || typeof raw !== 'object') throw new Error('CDP choice result is invalid');
  const row = raw as Record<string, unknown>;
  if (typeof row.error === 'string') {
    if (row.beforeWrite === true) throw new BrowserFormRefused(row.error.slice(0, 500));
    throw new Error(row.error.slice(0, 500));
  }
  if (typeof row.name !== 'string' || row.name.length === 0 || row.name.length > 512 ||
      typeof row.type !== 'string' || !['select', 'checkbox', 'radio'].includes(row.type) || typeof row.value !== 'string' ||
      row.validityValid !== true || row.ariaInvalid !== false) {
    throw new Error('CDP choice observation is invalid');
  }
  const type = row.type as WebBrowserChoiceType;
  if (type === 'select') {
    if (choice.checked !== undefined || Object.hasOwn(row, 'checked') || row.value !== choice.value) {
      throw new Error('CDP select observation does not match the choice');
    }
  } else {
    if (typeof row.checked !== 'boolean' || row.checked !== choice.checked || choice.value.length === 0 ||
        (type === 'radio' && row.checked !== true) || row.value !== (row.checked ? choice.value : '')) {
      throw new Error('CDP checkbox or radio observation does not match the choice');
    }
  }
  return {
    name: row.name, type, value: row.value,
    ...(type === 'select' ? {} : { checked: row.checked as boolean }),
    validityValid: true, ariaInvalid: false,
  };
}

function validateFileResult(
  raw: unknown,
  input: WebBrowserFileInput,
  file: { fileName: string; size: number },
): WebBrowserFileResult {
  if (raw === null || typeof raw !== 'object') throw new Error('CDP file result is invalid');
  const row = raw as Record<string, unknown>;
  if (typeof row.error === 'string') throw new Error(row.error.slice(0, 500));
  if (typeof row.name !== 'string' || row.name.length === 0 || row.name.length > 512 ||
      row.type !== 'file' || row.fileName !== file.fileName || row.size !== file.size ||
      row.validityValid !== true || row.ariaInvalid !== false) {
    throw new Error('CDP file observation does not match the input');
  }
  return { name: row.name, type: 'file', fileName: row.fileName, size: row.size, validityValid: true, ariaInvalid: false };
}

function validateObservation(raw: unknown): WebTutorialFormObservation {
  if (raw === null || typeof raw !== 'object') throw new Error('CDP form observation is invalid');
  const row = raw as Record<string, unknown>;
  if (row.values === null || typeof row.values !== 'object' || Array.isArray(row.values)) {
    throw new Error('CDP form values are invalid');
  }
  const values = row.values as Record<string, unknown>;
  const entries = Object.entries(values);
  if (entries.length > MAX_OBSERVED_FIELDS || entries.some(([name, value]) =>
    name.length === 0 || name.length > 512 || typeof value !== 'string' || value.length > 10_000)) {
    throw new Error('CDP form values are invalid');
  }
  return {
    values: Object.freeze(Object.fromEntries(entries) as Record<string, string>),
    visibleFields: Object.freeze(stringArray(row.visibleFields, 'visible fields')),
    invalidFields: Object.freeze(stringArray(row.invalidFields, 'invalid fields')),
  };
}

// The observer owns the original renderer handle. A second, disposable
// connection may invoke its one-shot method, but cannot issue a second write.
// Polling reads are never sent through a connection whose write reply was lost.
async function dispatchSettledChoice(binding: ReturnType<typeof bindBrowserChoiceSettlement>,
  choice: WebBrowserChoice, observer: WebBrowserTransport, socket: string, timeoutMs: number,
  connect: (webSocketUrl: string, timeoutMs: number) => Promise<WebBrowserTransport>,
  outer: AbortSignal | undefined, changed: () => boolean, begin: () => void): Promise<WebBrowserChoiceResult> {
  const { plan } = binding;
  if (choice.label !== plan.label || choice.value !== plan.value || choice.checked !== plan.checked)
    throw new BrowserFormRefused('Unplanned application choice');
  const key = 'choice-' + randomUUID();
  let expiry = performance.now() + timeoutMs;
  const controller = new AbortController();
  const signal = controller.signal;
  const cancel = () => controller.abort();
  outer?.addEventListener('abort', cancel, { once: true });
  let timer: ReturnType<typeof setTimeout> | undefined;
  let writer: WebBrowserTransport | undefined, handle: string | undefined;
  const explicitRefusal = Symbol('choice-refused');
  let issued = false;
  const requireLive = () => {
    binding.intact(signal);
    if (outer?.aborted || changed() || performance.now() >= expiry) throw new Error('Choice verification expired');
  };
  const request = async (port: WebBrowserTransport, method: string, params?: Record<string, unknown>) => {
    requireLive();
    const result = await port.request(method, params);
    requireLive();
    return result;
  };
  const frame = async () => {
    const raw = await request(observer, 'Page.getFrameTree') as {
      frameTree?: { frame?: { id?: string; loaderId?: string; url?: string; urlFragment?: string } }
    };
    const f = raw?.frameTree?.frame;
    if (!f || typeof f.id !== 'string' || !f.id || typeof f.loaderId !== 'string' || !f.loaderId ||
        f.url + (f.urlFragment ?? '') !== plan.pageUrl) throw new Error('Choice page changed');
    return { id: f.id, loader: f.loaderId };
  };
  const run = async () => {
    const first = await frame();
    const checkFrame = async () => {
      const current = await frame();
      if (first.id !== current.id || first.loader !== current.loader) throw new Error('Choice document changed');
    };
    const world = async (port: WebBrowserTransport) => {
      const r = await request(port, 'Page.createIsolatedWorld', { frameId: first.id, worldName: key }) as
        { executionContextId?: number };
      if (!Number.isSafeInteger(r?.executionContextId) || !(r.executionContextId! > 0)) throw new Error('No choice world');
      return r.executionContextId!;
    };
    const contextId = await world(observer);
    handle = evaluatedObjectId(await request(observer, 'Runtime.evaluate', {
      contextId, objectGroup: key, expression: choiceExpression(choice, plan.pageUrl, { key, plan }),
      awaitPromise: true, returnByValue: false, silent: true, userGesture: false,
    }));
    const readHandle = async (fn: string) => evaluatedValue(await request(observer, 'Runtime.callFunctionOn', {
      objectId: handle, functionDeclaration: fn, returnByValue: true, silent: true, userGesture: false,
    }));
    if (await readHandle('function(){return this.prepare()}') !== true) throw new Error('Unbound choice');
    const channel = await connectTransport(connect, socket, Math.max(1, Math.ceil(expiry - performance.now())));
    if (signal.aborted) { await channel.close(); throw new Error('Choice expired'); }
    writer = channel;
    const writerContext = await world(channel);
    const ref = evaluatedObjectId(await request(channel, 'Runtime.evaluate', {
      contextId: writerContext, expression: 'globalThis[' + JSON.stringify(key) + ']',
      returnByValue: false, silent: true, userGesture: false,
    }));
    await binding.claim(signal);
    await checkFrame();
    await binding.verifyClaim(signal, false);
    requireLive();
    // Slow or missing commits can be inspected later without another input.
    // The evidence budget never extends the original transport deadline.
    expiry = Math.min(expiry, performance.now() + binding.waitMs);
    clearTimeout(timer);
    timer = setTimeout(cancel, Math.max(1, Math.ceil(expiry - performance.now())));
    begin();
    issued = true;
    // Transport errors do not prove anything. A separate reader can still
    // observe completion. A positive refusal is safe only before the setter.
    const sent = channel.request('Runtime.callFunctionOn', {
      objectId: ref, functionDeclaration:
        'function(){const beforeWrite = this.prepare(); return beforeWrite ? this.once() : "refused"}',
      returnByValue: true, awaitPromise: true, userGesture: true, silent: true,
    }).then(raw => {
      const ack = evaluatedValue(raw);
      if (ack === 'refused') throw explicitRefusal;
      if (ack !== true) throw new Error('Application control rejected the change');
    }, () => undefined);
    // A missing packet must not cost a full timeout when both proofs are ready.
    const confirm = async () => {
      await binding.confirm(signal);
      const raw = await readHandle('function(){return this.read()}');
      const result = validateChoiceResult(raw, choice);
      if (result.name !== plan.name || result.type !== plan.type) throw new Error('Choice receipt mismatch');
      await checkFrame();
      await binding.verify(signal);
      return result;
    };
    // Neither a normal reply nor a dropped one can authorize progress alone.
    const proof = confirm();
    await Promise.race([sent, proof]);
    return proof;
  };
  try {
    const timeout = new Promise<never>((_, reject) => {
      const expire = () => reject(new Error('Choice settlement expired'));
      signal.addEventListener('abort', expire, { once: true });
      timer = setTimeout(cancel, timeoutMs);
    });
    const result = await Promise.race([run(), timeout]);
    requireLive();
    return result;
  } catch (error) {
    // A host read exception (even BrowserFormRefused) is not an acknowledgement
    // from the renderer. Only this invocation can produce explicitRefusal.
    if (!issued || error === explicitRefusal) throw new BrowserFormRefused('Choice refused before input');
    throw new Error('Application choice could not be confirmed');
  } finally {
    clearTimeout(timer);
    outer?.removeEventListener('abort', cancel);
    controller.abort();
    // The renderer capability is inaccessible to the main page. Invalidate it
    // and release remote references even if the writer has lost its reply.
    if (handle) void observer.request('Runtime.callFunctionOn', {
      objectId: handle, functionDeclaration: 'function(){this.revoke()}', silent: true,
    }).catch(() => {});
    void observer.request('Runtime.releaseObjectGroup', { objectGroup: key }).catch(() => {});
    if (writer) void writer.close().catch(() => {});
  }
}

/** Recovery receives only a URL-bound read and a close capability. */
export function createBrowserFormReader(options: WebBrowserDriverOptions & { expectedPageUrl: string }): Promise<BrowserFormReader> {
  return openBrowserSession(options, 'read');
}

export function createBrowserChoiceSession(options: WebBrowserDriverOptions & { expectedPageUrl: string }): Promise<BrowserChoiceSession> {
  return openBrowserSession(options, 'choice');
}

export function createWebBrowserDriver(options: WebBrowserDriverOptions): Promise<WebBrowserDriver> {
  return openBrowserSession(options, 'full');
}

function openBrowserSession(options: WebBrowserDriverOptions, mode: 'read'): Promise<BrowserFormReader>;
function openBrowserSession(options: WebBrowserDriverOptions, mode: 'choice'): Promise<BrowserChoiceSession>;
function openBrowserSession(options: WebBrowserDriverOptions, mode: 'full'): Promise<WebBrowserDriver>;
async function openBrowserSession(options: WebBrowserDriverOptions, mode: 'read' | 'choice' | 'full'):
    Promise<BrowserFormReader | BrowserChoiceSession | WebBrowserDriver> {
  if (options === null || typeof options !== 'object') throw new Error('CDP driver options are required');
  const { targetId, fetch: customFetch, connect: customConnect, expectedPageUrl,
    choiceSettlement: settlementSource } = options;
  if (mode !== 'full' && (typeof expectedPageUrl !== 'string' || !expectedPageUrl.trim() || expectedPageUrl.length > 4096))
    throw new Error('A bounded page URL is required for form sessions');
  if (mode === 'read' && settlementSource !== undefined)
    throw new Error('A read-only session cannot bind a choice plan');
  const endpoint = loopbackUrl(options.endpoint, 'http:');
  if (endpoint.pathname !== '/') throw new Error('CDP endpoint must be the loopback debugger origin');
  if (typeof targetId !== 'string' || targetId.length === 0 || targetId.length > 128 ||
      !/^[A-Za-z0-9-]+$/.test(targetId)) throw new Error('CDP target page id is invalid');
  const timeoutMs = positiveTimeout(options.timeoutMs, 2_000);
  const fetcher = customFetch ?? fetch;
  if (typeof fetcher !== 'function') throw new Error('CDP fetch transport is unavailable');
  const settlement = settlementSource === undefined ? undefined : bindBrowserChoiceSettlement(settlementSource);
  if (settlement && (expectedPageUrl !== settlement.plan.pageUrl || targetId !== settlement.plan.targetId ||
      customConnect !== undefined || customFetch !== undefined || timeoutMs > 30_000))
    throw new Error('Settlement requires a pinned native browser connection');
  const calibration = mode === 'full' && options.pointCalibration === true ? { origin: endpoint.origin, target: targetId } : undefined;
  // Spatial drivers are only needed by general sessions. No socket or renderer
  // handle exists if module loading or the parallel read-only discovery fails.
  const [socketUrl, clickDriver] = await Promise.all([
    discoverSocketUrl(fetcher, endpoint, targetId, timeoutMs),
    mode === 'full' ? import('./browserTarget') : undefined,
  ]);
  if (expectedPageUrl !== undefined && new URL(socketUrl).host !== endpoint.host) {
    throw new Error('Page WebSocket must match the configured debugger host and port');
  }
  const capturedSocket = (globalThis as unknown as { WebSocket?: SocketConstructor }).WebSocket ?? null;
  const nativeConnect = customConnect === undefined;
  const connect = customConnect ?? ((url: string, timeout: number) =>
    createSocketTransport(url, timeout, capturedSocket));
  if (typeof connect !== 'function') throw new Error('CDP connection transport is unavailable');
  const transport = await connectTransport(connect, socketUrl, timeoutMs);
  let closed = false;
  const evaluate = async (expression: string, userGesture: boolean): Promise<unknown> => {
    const raw = await withDeadline(transport.request('Runtime.evaluate', {
      expression, returnByValue: true, awaitPromise: true, userGesture,
    }), timeoutMs, 'CDP request timed out: Runtime.evaluate');
    if (closed) throw new Error('CDP driver is closed');
    return evaluatedValue(raw);
  };
  const reader = Object.freeze({
    observeForm: async () => {
      if (closed) throw new Error('CDP driver is closed');
      return validateObservation(await evaluate(observationExpression(expectedPageUrl), false));
    },
    close: async () => {
      if (closed) return;
      closed = true;
      await withDeadline(transport.close(), timeoutMs, 'CDP close timed out');
    },
  });
  if (mode === 'read') return reader;
  // Discovery already pins the exact page. Loopback host aliases may refer
  // to the same socket, so key by the actual debugger port and target path.
  const socket = new URL(socketUrl);
  const bindRequest = () => {
    const send: WebBrowserTransport['request'] = (method, args) =>
      withDeadline(transport.request(method, args), timeoutMs, 'Browser evidence request timed out');
    return nativeConnect ?
      correlatedBrowserRequest(send, (socket.port || '80') + socket.pathname) : send;
  };
  const formRequest = bindRequest();
  let formState: 'idle' | 'busy' | 'unknown' = 'idle';
  const writeForm = async <T>(signal: AbortSignal | undefined,
    run: (beginWrite: () => void) => Promise<T>): Promise<T> => {
    if (closed || signal?.aborted) throw new BrowserFormRefused('CDP driver is closed or request expired');
    if (formState !== 'idle') throw new Error('Browser form write in progress or unconfirmed');
    // Share ownership with native contacts, even across driver instances.
    const release = reserveContact(formRequest);
    formState = 'busy';
    let attempted = false;
    try {
      const receipt = await run(() => {
        if (signal?.aborted || closed) throw new BrowserFormRefused('CDP driver is closed or request expired');
        attempted = true;
      });
      if (closed || signal?.aborted) throw new Error('CDP driver is closed or request expired');
      formState = 'idle';
      return receipt;
    } catch (error) {
      if (!attempted || error instanceof BrowserFormRefused) {
        formState = 'idle';
        throw error instanceof BrowserFormRefused ? error :
          new BrowserFormRefused(error instanceof Error ? error.message : 'Form target unavailable');
      }
      formState = 'unknown';
      throw error;
    } finally {
      release?.(formState === 'idle');
    }
  };
  const choices = Object.freeze({
    ...reader,
    ...(settlementSource && settlement ? { checkChoiceSettlement: () => {
      try {
        if (options.choiceSettlement !== settlementSource || options.targetId !== targetId ||
            expectedPageUrl !== options.expectedPageUrl) throw new Error('Changed choice plan');
        settlement.intact(new AbortController().signal);
      }
      catch { return Promise.resolve({ status: 'unavailable' as const }); }
      return checkBrowserChoiceSettlement(settlementSource);
    } } : {}),
    setChoice: async (choice: WebBrowserChoice, signal?: AbortSignal, stillAuthorized?: () => boolean): Promise<WebBrowserChoiceResult> => {
      if (closed) throw new Error('CDP driver is closed');
      if (choice === null || typeof choice !== 'object' || typeof choice.label !== 'string' ||
          choice.label.trim() === '' || choice.label.length > 512 || typeof choice.value !== 'string' ||
          choice.value.length > 500 || (choice.checked !== undefined && typeof choice.checked !== 'boolean')) {
        throw new BrowserFormRefused('web browser choice is invalid');
      }
      if (choice.checked === false && choice.value.length === 0) throw new BrowserFormRefused('checkbox choice value is empty');
      const requested = { label: choice.label, value: choice.value, checked: choice.checked };
      return writeForm(signal, async beginWrite => {
        if (settlement) {
          return dispatchSettledChoice(settlement, requested, transport, socketUrl, timeoutMs, connect, signal,
            () => closed || (stillAuthorized !== undefined && stillAuthorized() !== true) ||
              options.choiceSettlement !== settlementSource ||
              options.expectedPageUrl !== settlement.plan.pageUrl || options.targetId !== settlement.plan.targetId, beginWrite);
        }
        if (stillAuthorized && stillAuthorized() !== true) throw new BrowserFormRefused('Choice authorization expired');
        const expression = choiceExpression(requested, expectedPageUrl);
        beginWrite();
        return validateChoiceResult(await evaluate(expression, true), requested);
      });
    },
  });
  if (!clickDriver) return choices;
  return Object.freeze({
    ...choices,
    prepareClick: async (input: BrowserClick) => {
      if (settlement) throw new Error('A choice plan cannot authorize other browser input');
      const request = bindRequest();
      assertContactAvailable(request);
      return clickDriver.prepareBrowserClick(input, expectedPageUrl, request,
        timeoutMs, () => closed, calibration, options.pointRefinement===true, options.choiceTouch===true, options.gestureSubmitTouch===true,
        options.pointSearch===true, options.numericTouch===true, options.suggestionTouch===true);
    },
    configureDownload: async (downloadPath: string): Promise<void> => {
      if (closed) throw new Error('CDP driver is closed');
      if (settlement) throw new Error('A choice plan cannot authorize downloads');
      const directory = validateDownloadDirectory(downloadPath);
      await withDeadline(transport.request('Page.setDownloadBehavior', {
        behavior: 'allow', downloadPath: directory,
      }), timeoutMs, 'CDP request timed out: Page.setDownloadBehavior');
      if (closed) throw new Error('CDP driver is closed');
    },
    setFileInput: async (input: WebBrowserFileInput, signal?: AbortSignal): Promise<WebBrowserFileResult> => {
      if (settlement) throw new BrowserFormRefused('A choice plan cannot authorize file input');
      if (input === null || typeof input !== 'object' || typeof input.label !== 'string' ||
          input.label.trim() === '' || input.label.length > 512) {
        throw new BrowserFormRefused('web browser file input is invalid');
      }
      return writeForm(signal, async beginWrite => {
        const file = validateFilePath(input.filePath);
        const objectGroup = 'form-' + randomUUID();
        const expires = performance.now() + timeoutMs;
        const request = async (method: string, params: Record<string, unknown>) => {
          const remaining = expires - performance.now();
          if (remaining <= 0 || signal?.aborted || closed) throw new Error('File input request expired');
          const raw = await withDeadline(transport.request(method, params), Math.ceil(remaining),
            'CDP request timed out: ' + method);
          if (closed || signal?.aborted || performance.now() >= expires) throw new Error('File input request expired');
          return raw;
        };
        try {
          const ref = evaluatedObjectId(await request('Runtime.evaluate', {
            expression: fileInputExpression(input.label, expectedPageUrl), objectGroup, returnByValue: false,
            awaitPromise: false, userGesture: false, silent: true,
          }));
          const call = (functionDeclaration: string, selected?: string) => request('Runtime.callFunctionOn', {
            objectId: ref, objectGroup, functionDeclaration, returnByValue: !!selected, silent: true,
            userGesture: false, ...(selected ? { arguments: [{ objectId: selected }] } : {}),
          });
          const objectId = evaluatedObjectId(await call('function(){return this.target()}'));
          beginWrite();
          // Chromium dispatches the input/change pair. Readback must never emit it again.
          const ack = await request('DOM.setFileInputFiles', { objectId, files: [file.filePath] });
          if (!ack || typeof ack !== 'object' || Array.isArray(ack) || Object.keys(ack).length)
            throw new Error('Invalid file input acknowledgement');
          const selected = evaluatedObjectId(await call('function(){return this.selected()}'));
          const info = await request('DOM.getFileInfo', { objectId: selected }) as {path?: unknown};
          if (typeof info?.path !== 'string' || !isAbsolute(info.path) || resolve(info.path) !== resolve(file.filePath))
            throw new Error('Browser file source does not match the requested file');
          return validateFileResult(evaluatedValue(await call('function(file){return this.receipt(file)}', selected)), input, file);
        } finally {
          // Cleanup is an independent, bounded request. A missing cleanup reply
          // cannot turn a verified change into a retryable write.
          try {
            void withDeadline(transport.request('Runtime.releaseObjectGroup', { objectGroup }),
              timeoutMs, 'File handle cleanup timed out').catch(() => {});
          } catch { /* Connection close also releases the object group. */ }
        }
      });
    },
  });
}
