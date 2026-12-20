import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// Only the isolated profile can supply a debugging endpoint. Never accept
// redirects, target URL prefixes, or a browser socket as a page socket.
export function probeBrowserSocket(profile) {
  let lines;
  try { lines = readFileSync(join(profile, 'DevToolsActivePort'), 'utf8').split(/\r?\n/); }
  catch { return null; }
  const [port, path] = lines;
  if (!/^[1-9]\d{0,4}$/.test(port) || Number(port) > 65535 || !/^\/devtools\/browser\/[a-z0-9-]+$/i.test(path)) return null;
  return `ws://127.0.0.1:${port}${path}`;
}

export async function discoverProbePage(profile, pageUrl, remainingMs = 1000, request = fetch) {
  const browserSocket = probeBrowserSocket(profile);
  if (!browserSocket || remainingMs < 1) return null;
  if (!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/$/.test(pageUrl) || new URL(pageUrl).href !== pageUrl)
    throw new Error('cdp-invalid-fixture');
  const host = new URL(browserSocket).host;
  let targets;
  try {
    const response = await request(`http://${host}/json/list`, {
      redirect: 'error', signal: AbortSignal.timeout(Math.min(1000, Math.floor(remainingMs))),
    });
    if (!response.ok) return null;
    targets = await response.json();
  } catch { return null; } // Startup races are retryable only before opening the page.
  const pages = Array.isArray(targets) ? targets.filter(item => item?.type === 'page' && item.url === pageUrl) : [];
  if (pages.length === 0) return null;
  const [page] = pages;
  if (pages.length !== 1 || typeof page.id !== 'string' || !/^[a-z0-9_-]+$/i.test(page.id) ||
      page.webSocketDebuggerUrl !== `ws://${host}/devtools/page/${page.id}`) throw new Error('cdp-invalid-page-target');
  let opened = false;
  return {
    browserSocket,
    open(options) {
      if (opened || probeBrowserSocket(profile) !== browserSocket) throw new Error('cdp-stale-target');
      opened = true;
      return openPageSession(page.webSocketDebuggerUrl, pageUrl, options);
    },
  };
}

// This function runs synchronously in the target document. Never split a
// navigation check and a DOM mutation across two protocol round trips.
function inspectField(pageUrl, title, edge, action) {
  if (location.href !== pageUrl || document.title !== title) return null;
  const fields = document.querySelectorAll('#value');
  const field = fields[0];
  if (fields.length !== 1 || !(field instanceof HTMLInputElement) || !field.isConnected ||
      field.disabled || field.readOnly || (edge && field.name !== 'reportValue')) return null;
  if (action === 'read') return field.value;
  if (action === 'ground') return true;
  if (action === 'reset' && edge) field.value = '';
  if (field.value !== '') return false;
  field.focus();
  return document.activeElement === field && field.isConnected && field.value === '' &&
    location.href === pageUrl && document.title === title;
}

function openPageSession(target, pageUrl, {
  title, mode, connect = url => new WebSocket(url), now = () => performance.now(),
}) {
  const edge = mode === 'edge';
  if ((!edge && mode !== 'diagnostic') || !title) throw new Error('cdp-invalid-mode');
  const timeoutMs = edge ? 3000 : 5000;
  let sequence = 0, pending, socket, closed = false, ready = false;
  let expected = edge ? 'reset' : 'ground';
  function close(error = new Error('cdp-closed')) {
    if (closed) return;
    closed = true;
    if (pending) {
      clearTimeout(pending.timer);
      pending.reject(error);
      pending = undefined;
    }
    try { socket?.close(); } catch { /* terminal even if the transport is already broken */ }
  }
  function send() {
    const call = pending;
    if (!ready || closed || !call || call.sent) return;
    try {
      if (now() >= call.deadline) return close(new Error('cdp-timeout'));
      call.beforeSend?.();
      if (closed || socket.readyState !== 1) return close();
      if (now() >= call.deadline) return close(new Error('cdp-timeout'));
      call.sent = true;
      socket.send(call.frame);
    } catch (error) { close(error); }
  }
  function receive(event) {
    const call = pending;
    if (!call?.sent || closed) return;
    if (now() >= call.deadline) return close(new Error('cdp-timeout'));
    let reply;
    try { reply = JSON.parse(String(event.data)); }
    catch { return close(new Error('cdp-invalid-response')); }
    if (reply?.id !== call.id) return;
    const result = reply.result;
    if (reply.error !== undefined || reply.exceptionDetails !== undefined || !result ||
        typeof result !== 'object' || Array.isArray(result) || result.exceptionDetails !== undefined)
      return close(new Error('cdp-invalid-response'));
    const value = result.result?.value;
    if (call.action === 'insert') {
      if (Object.keys(result).length) return close(new Error('cdp-invalid-input-response'));
    } else if (call.action === 'read' ? typeof value !== 'string' : value !== true) {
      return close(new Error('cdp-fixture-refused-' + call.action));
    }
    clearTimeout(call.timer);
    pending = undefined;
    expected = call.next;
    call.resolve(value);
  }
  // A busy session rejects overlapping work rather than queuing stale input.
  // A transport failure permanently retires this target, even before a reply.
  function run(action, next, text, beforeSend) {
    if (closed) return Promise.reject(new Error('cdp-closed'));
    if (pending) return Promise.reject(new Error('cdp-busy'));
    if ((action !== expected && !(edge && action === 'reset')) ||
        (action === 'insert' && (typeof beforeSend !== 'function' || typeof text !== 'string')))
      return Promise.reject(new Error('cdp-out-of-order'));
    const deadline = now() + timeoutMs;
    const id = ++sequence;
    const command = action === 'insert'
      ? { method: 'Input.insertText', params: { text } }
      : { method: 'Runtime.evaluate', params: {
        expression: `(${inspectField})(...${JSON.stringify([pageUrl, title, edge, action])})`,
        returnByValue: true, ...(edge ? { awaitPromise: true, userGesture: true } : {}),
      } };
    const frame = JSON.stringify({ id, ...command });
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => close(new Error('cdp-timeout')), Math.max(1, deadline - now()));
      pending = { id, action, next, frame, beforeSend, resolve, reject, timer, deadline };
      try {
        if (!socket) {
          socket = connect(target);
          socket.addEventListener('open', () => { ready = true; send(); }, { once: true });
          socket.addEventListener('message', receive);
          socket.addEventListener('error', () => close(new Error('cdp-socket-error')));
          socket.addEventListener('close', () => close());
        } else send();
      } catch (error) { close(error); }
    });
  }
  const read = () => run('read', edge ? 'read' : 'done');
  return edge ? { close, read, reset: () => run('reset', 'read') } : {
    close, read, ground: () => run('ground', 'focus'), focus: () => run('focus', 'insert'),
    insertText: (text, beforeSend) => run('insert', 'read', text, beforeSend),
  };
}
