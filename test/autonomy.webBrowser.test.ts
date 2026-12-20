import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createWebBrowserDriver,
  type WebBrowserTransport,
} from '../src/autonomy/index.ts';
import { BrowserFormRefused, createBrowserFormReader, createBrowserChoiceSession } from '../src/autonomy/webBrowser.ts';

type Attributes = Map<string, string>;

class FakeLabel {
  textContent: string;
  constructor(text: string) { this.textContent = text; }
}

class FakeElement {
  tagName: string;
  type = '';
  name = '';
  id = '';
  value = '';
  disabled = false;
  readOnly = false;
  hidden = false;
  isConnected = true;
  parentElement: FakeElement | null = null;
  labels: FakeLabel[] = [];
  attrs: Attributes = new Map();
  style: Record<string, string> = {};
  rect = { width: 100, height: 30 };
  validity = { valid: true };
  options: FakeElement[] = [];
  shadowRoot: FakeDocument | null = null;
  contentDocument: FakeDocument | null = null;
  children: FakeElement[] = [];
  events: string[] = [];
  listeners = new Map<string, Array<() => void>>();
  private rawChecked = false;
  readonly owner: FakeDocument;

  constructor(tagName: string, owner: FakeDocument) {
    this.tagName = tagName.toUpperCase();
    this.owner = owner;
    owner.elements.push(this);
  }

  get checked(): boolean { return this.rawChecked; }
  set checked(value: boolean) {
    this.rawChecked = value;
    if (value && this.type === 'radio' && this.name !== '') {
      for (const item of this.owner.elements) {
        if (item !== this && item.type === 'radio' && item.name === this.name) item.rawChecked = false;
      }
    }
  }

  getAttribute(name: string): string | null { return this.attrs.get(name) ?? null; }
  get form(): FakeElement | null {
    let current: FakeElement | null = this;
    while (current !== null) {
      if (current.tagName === 'FORM') return current;
      current = current.parentElement;
    }
    return null;
  }
  getRootNode(): FakeDocument {
    let current: FakeElement | null = this;
    while (current.parentElement !== null) current = current.parentElement;
    return current.owner;
  }
  getBoundingClientRect(): { width: number; height: number } { return this.rect; }
  closest(label: string): FakeElement | null {
    if (label !== 'label') return null;
    let current: FakeElement | null = this;
    while (current !== null) {
      if (current.tagName === 'LABEL') return current;
      current = current.parentElement;
    }
    return null;
  }
  dispatchEvent(event: Event): boolean {
    this.events.push(event.type);
    for (const listener of this.listeners.get(event.type) ?? []) listener();
    return true;
  }
  addEventListener(type: string, listener: () => void): void {
    const listeners = this.listeners.get(type) ?? [];
    listeners.push(listener);
    this.listeners.set(type, listeners);
  }
  append(...children: FakeElement[]): this {
    for (const child of children) {
      child.parentElement = this;
      this.children.push(child);
    }
    return this;
  }
}

class FakeText {
  textContent: string;
  constructor(text: string) { this.textContent = text; }
}

class FakeDocument {
  elements: FakeElement[] = [];
  children: FakeElement[] = [];
  append(...children: FakeElement[]): this {
    for (const child of children) {
      child.parentElement = null;
      this.children.push(child);
    }
    return this;
  }
  querySelectorAll(selector: string): FakeElement[] {
    assert.equal(selector, '*');
    const result: FakeElement[] = [];
    const visit = (node: FakeElement | FakeDocument): void => {
      for (const child of node.children) {
        result.push(child);
        visit(child);
      }
    };
    visit(this);
    return result;
  }
}

function label(text: string): FakeLabel { return new FakeLabel(text); }
function input(owner: FakeDocument, type: string, name: string, value: string, text: string): FakeElement {
  const element = new FakeElement('input', owner);
  element.type = type;
  element.name = name;
  element.value = value;
  element.labels = [label(text)];
  return element;
}
function select(owner: FakeDocument, name: string, text: string, values: string[]): FakeElement {
  const element = new FakeElement('select', owner);
  element.name = name;
  element.labels = [label(text)];
  element.options = values.map(value => {
    const option = new FakeElement('option', owner);
    option.value = value;
    return option;
  });
  element.value = values[0] ?? '';
  return element;
}

function harness(document: FakeDocument, targets?: unknown[], expectedTargetId = 'page-1') {
  let closed = 0;
  const location = { href: 'https://example.org/form' };
  const expressions: string[] = [];
  const userGestures: unknown[] = [];
  const transport: WebBrowserTransport = {
    request: async (method, params) => {
      assert.equal(method, 'Runtime.evaluate');
      assert.equal(params?.returnByValue, true);
      assert.equal(params?.awaitPromise, true);
      userGestures.push(params?.userGesture);
      const expression = String(params?.expression);
      expressions.push(expression);
      const value = await runInNewContext(expression, {
        document,
        location,
        Event,
        getComputedStyle: (element: FakeElement) => element.style,
      });
      return { result: { value } };
    },
    close: async () => { closed++; },
  };
  const options = {
    endpoint: 'http://127.0.0.1:9222',
    targetId: 'page-1',
    fetch: async () => new Response(JSON.stringify(targets ?? [{
      id: 'page-1', type: 'page', webSocketDebuggerUrl: 'ws://127.0.0.1:9222/devtools/page/page-1',
    }])),
    connect: async (url: string) => {
      assert.equal(url, `ws://127.0.0.1:9222/devtools/page/${expectedTargetId}`);
      return transport;
    },
  };
  return { options, expressions, location, userGestures, closed: () => closed };
}

test('recovery exposes only non-gesture reads and closes once, with the page pinned across navigation', async () => {
  const document = new FakeDocument();
  document.append(input(document, 'text', 'plan', 'value', 'Plan'));
  const h = harness(document);
  const options = { ...h.options, expectedPageUrl: h.location.href };
  await assert.rejects(createBrowserFormReader({ ...options, expectedPageUrl: ' ' }), /page URL/);
  await assert.rejects(createBrowserFormReader({ ...options, choiceSettlement: {} as never }), /read-only/);
  const reader = await createBrowserFormReader(options);
  assert.ok(Object.isFrozen(reader));
  assert.deepEqual(Reflect.ownKeys(reader).sort(), ['close', 'observeForm']);
  assert.equal((await reader.observeForm()).values.plan, 'value');
  options.expectedPageUrl = h.location.href += '#elsewhere';
  await assert.rejects(reader.observeForm(), /page URL changed/);
  await Promise.all([reader.close(), reader.close()]);
  await assert.rejects(reader.observeForm(), /closed/);
  assert.equal(h.closed(), 1);
  assert.deepEqual(h.userGestures, [false, false]);
});

test('choice sessions never expose file or spatial operations and recheck authorization before dispatch', async () => {
  const document = new FakeDocument();
  const state = select(document, 'state', 'State', ['CA', 'NY']);
  document.append(state);
  const h = harness(document);
  const session = await createBrowserChoiceSession({ ...h.options, expectedPageUrl: h.location.href });
  assert.ok(Object.isFrozen(session));
  assert.deepEqual(Reflect.ownKeys(session).sort(), ['close', 'observeForm', 'setChoice']);
  const choice = { label: 'State', value: 'NY' };
  await assert.rejects(session.setChoice(choice, undefined, () => false), BrowserFormRefused);
  assert.equal(h.expressions.length, 0);
  assert.deepEqual(state.events, []);
  await session.setChoice(choice, undefined, () => true);
  assert.equal((await session.observeForm()).values.state, 'NY');
  assert.deepEqual(h.userGestures, [true, false]);
  await session.close();
});

test('D-G207: CDP driver configures downloads only into an existing absolute directory', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-cdp-download-'));
  const calls: Array<{ method: string; params?: Record<string, unknown> }> = [];
  const transport: WebBrowserTransport = {
    request: async (method, params) => {
      calls.push({ method, params });
      if (method === 'Page.setDownloadBehavior') return {};
      throw new Error(`unexpected CDP method: ${method}`);
    },
    close: async () => undefined,
  };
  const driver = await createWebBrowserDriver({
    endpoint: 'http://127.0.0.1:9222',
    targetId: 'page-1',
    fetch: async () => new Response(JSON.stringify([{ id: 'page-1', type: 'page', webSocketDebuggerUrl: 'ws://127.0.0.1:9222/devtools/page/page-1' }])),
    connect: async () => transport,
  });
  try {
    await driver.configureDownload(dir);
    assert.deepEqual(calls, [{ method: 'Page.setDownloadBehavior', params: { behavior: 'allow', downloadPath: dir } }]);
    const before = calls.length;
    await assert.rejects(driver.configureDownload('relative-dir'), /absolute/);
    await assert.rejects(driver.configureDownload(join(dir, 'missing')), /exist|directory/);
    const filePath = join(dir, 'not-a-directory.txt');
    writeFileSync(filePath, 'x', 'utf8');
    await assert.rejects(driver.configureDownload(filePath), /directory/);
    assert.equal(calls.length, before, 'invalid download directories must be rejected before CDP dispatch');
  } finally {
    await driver.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('D-G206: CDP driver sets an exact file input and verifies name/size before success', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-cdp-file-'));
  const filePath = join(dir, 'proof.txt');
  writeFileSync(filePath, 'proof', 'utf8');
  const calls: Array<{ method: string; params?: Record<string, unknown> }> = [];
  const transport: WebBrowserTransport = {
    request: async (method, params) => {
      calls.push({ method, params });
      if (method === 'Runtime.evaluate') return { result: { objectId: 'binding-1' } };
      if (method === 'Runtime.callFunctionOn') {
        assert.equal(params?.objectId, 'binding-1');
        if (params?.returnByValue === false) return { result: {
          objectId: String(params?.functionDeclaration).includes('target()') ? 'file-1' : 'selected-1',
        } };
        assert.deepEqual(params?.arguments, [{ objectId: 'selected-1' }]);
        return { result: { value: { name: 'document', type: 'file', fileName: 'proof.txt', size: 5, validityValid: true, ariaInvalid: false } } };
      }
      if (method === 'DOM.setFileInputFiles') return {};
      if (method === 'DOM.getFileInfo') return { path: filePath };
      if (method === 'Runtime.releaseObjectGroup') return {};
      throw new Error(`unexpected CDP method: ${method}`);
    },
    close: async () => undefined,
  };
  const driver = await createWebBrowserDriver({
    endpoint: 'http://127.0.0.1:9222',
    targetId: 'page-1',
    fetch: async () => new Response(JSON.stringify([{ id: 'page-1', type: 'page', webSocketDebuggerUrl: 'ws://127.0.0.1:9222/devtools/page/page-1' }])),
    connect: async () => transport,
  });
  try {
    const result = await driver.setFileInput({ label: '文档', filePath });
    assert.deepEqual(result, { name: 'document', type: 'file', fileName: 'proof.txt', size: 5, validityValid: true, ariaInvalid: false });
    assert.deepEqual(calls.map(call => call.method), [
      'Runtime.evaluate', 'Runtime.callFunctionOn', 'DOM.setFileInputFiles', 'Runtime.callFunctionOn',
      'DOM.getFileInfo', 'Runtime.callFunctionOn', 'Runtime.releaseObjectGroup',
    ]);
    assert.deepEqual(calls[2]?.params, { objectId: 'file-1', files: [filePath] });
    assert.deepEqual(calls[4]?.params, { objectId: 'selected-1' });
    assert.equal(calls.at(-1)?.params?.objectGroup, calls[0].params?.objectGroup);
    assert.equal(String(calls[0].params?.expression).includes(filePath), false);
    const before = calls.length;
    await assert.rejects(driver.setFileInput({ label: '文档', filePath: 'relative.txt' }), /absolute/);
    assert.equal(calls.length, before, 'relative paths must be rejected before CDP dispatch');
  } finally {
    await driver.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('D-G205: CDP driver executes exact select choice, events, and fresh DOM verification', async () => {
  const document = new FakeDocument();
  const state = select(document, 'state', '州', ['CA', 'NY']);
  document.append(state);
  const h = harness(document);
  const driver = await createWebBrowserDriver(h.options);
  const result = await driver.setChoice({ label: '州', value: 'NY' });
  assert.equal(result.name, 'state');
  assert.equal(result.type, 'select');
  assert.equal(result.value, 'NY');
  assert.equal(state.value, 'NY');
  assert.deepEqual(state.events, ['input', 'change']);
  await assert.rejects(driver.setChoice({ label: '州', value: 'ca' }), /does not exist exactly/);
  await assert.rejects(driver.setChoice({ label: '州', value: 'NY', checked: true }), /does not match the DOM control type/);
  assert.equal(state.value, 'NY');
  await driver.close();
  await driver.close();
  assert.equal(h.closed(), 1);
  await assert.rejects(driver.setChoice({ label: '州', value: 'CA' }), /closed/);
});

test('D-G205: CDP label matching accepts tutorial-normalized case without widening ambiguity', async () => {
  const document = new FakeDocument();
  const state = select(document, 'state', 'STATE', ['CA', 'NY']);
  document.append(state);
  const h = harness(document);
  const driver = await createWebBrowserDriver(h.options);
  const result = await driver.setChoice({ label: 'state', value: 'NY' });
  assert.equal(result.name, 'state');
  assert.equal(result.type, 'select');
  assert.equal(result.value, 'NY');
  assert.equal(state.value, 'NY');
  await driver.close();
});

test('D-G205: CDP checkbox supports exact check and uncheck, but rejects invalid or disabled controls', async () => {
  const document = new FakeDocument();
  const news = input(document, 'checkbox', 'news', 'yes', '订阅');
  document.append(news);
  const h = harness(document);
  const driver = await createWebBrowserDriver(h.options);
  assert.equal((await driver.setChoice({ label: '订阅', value: 'yes', checked: true })).value, 'yes');
  assert.equal(news.checked, true);
  assert.equal((await driver.setChoice({ label: '订阅', value: 'yes', checked: false })).value, '');
  assert.equal(news.checked, false);
  news.disabled = true;
  await assert.rejects(driver.setChoice({ label: '订阅', value: 'yes', checked: true }), /disabled or read-only/);
  news.disabled = false;
  news.readOnly = true;
  await assert.rejects(driver.setChoice({ label: '订阅', value: 'yes', checked: true }), /disabled or read-only/);
  news.readOnly = false;
  news.attrs.set('aria-invalid', 'true');
  await assert.rejects(driver.setChoice({ label: '订阅', value: 'yes', checked: true }), /remains invalid/);
});

test('CDP refuses stale page and option values before check or uncheck', async () => {
  for (const checked of [true, false]) {
    const document = new FakeDocument();
    const plan = input(document, 'checkbox', 'plan', 'new', 'Plan');
    plan.checked = !checked;
    document.append(plan);
    const h = harness(document);
    const driver = await createWebBrowserDriver({ ...h.options, expectedPageUrl: h.location.href });
    try {
      await assert.rejects(driver.setChoice({ label: 'Plan', value: 'old', checked }), BrowserFormRefused);
      h.location.href += '#different';
      await assert.rejects(driver.setChoice({ label: 'Plan', value: 'new', checked }), BrowserFormRefused);
      assert.equal(plan.checked, !checked);
      assert.deepEqual(plan.events, []);
    } finally { await driver.close(); }
  }
});

test('CDP refuses stale page during read-only form observation', async () => {
  const document = new FakeDocument();
  document.append(input(document, 'text', 'plan', 'value', 'Plan'));
  const h = harness(document);
  const driver = await createWebBrowserDriver({ ...h.options, expectedPageUrl: h.location.href });
  try {
    assert.equal((await driver.observeForm()).values.plan, 'value');
    h.location.href += '#changed';
    await assert.rejects(driver.observeForm(), /browser page URL changed/);
  } finally { await driver.close(); }
});

test('CDP requires a unique enabled option including its group and effective control state', async () => {
  const document = new FakeDocument();
  const state = select(document, 'state', 'State', ['CA', 'NY']);
  document.append(state);
  const driver = await createWebBrowserDriver(harness(document).options);
  const refuse = async () => {
    await assert.rejects(driver.setChoice({ label: 'State', value: 'NY' }), BrowserFormRefused);
    assert.equal(state.value, 'CA');
    assert.deepEqual(state.events, []);
  };
  try {
    const option = state.options[1];
    state.options.push(option);
    await refuse();
    state.options.pop();
    option.disabled = true;
    await refuse();
    option.disabled = false;
    const group = new FakeElement('optgroup', document);
    group.append(option);
    group.disabled = true;
    await refuse();
    group.disabled = false;
    state.attrs.set('aria-disabled', 'true');
    await refuse();
    state.attrs.delete('aria-disabled');
    Object.assign(state, { matches: (selector: string) => selector === ':disabled' });
    await refuse();
  } finally { await driver.close(); }
});

test('CDP converged selections stay quiet while revalidating the live control', async () => {
  for (const type of ['checkbox', 'radio', 'select']) {
    const document = new FakeDocument();
    const plan = type === 'select' ? select(document, 'plan', 'Plan', ['free', 'pro']) :
      input(document, type, 'plan', 'pro', 'Plan');
    const request = { label: 'Plan', value: 'pro', ...(type === 'select' ? {} : { checked: true }) };
    document.append(plan);
    const driver = await createWebBrowserDriver(harness(document).options);
    try {
      const result = await driver.setChoice(request);
      assert.deepEqual(await driver.setChoice(request), result);
      plan.validity.valid = false;
      await assert.rejects(driver.setChoice(request), BrowserFormRefused);
      assert.deepEqual(plan.events, ['input', 'change']);
    } finally { await driver.close(); }
  }
});

test('CDP frame traversal preserves limits and enclosing restrictions on reads and writes', async () => {
  const document = new FakeDocument(), inner = new FakeDocument();
  const frame = new FakeElement('iframe', document);
  document.append(frame);
  frame.contentDocument = inner;
  Object.assign(inner, { defaultView: { frameElement: frame } });
  const plan = select(inner, 'plan', 'Plan', ['free', 'pro']);
  inner.append(plan);
  const driver = await createWebBrowserDriver(harness(document).options);
  try {
    frame.style.opacity = '0';
    assert.deepEqual((await driver.observeForm()).visibleFields, []);
    await assert.rejects(driver.setChoice({ label: 'Plan', value: 'pro' }), BrowserFormRefused);
    frame.style.opacity = '1';
    assert.deepEqual((await driver.observeForm()).visibleFields, ['plan']);
    for (let i = 0; i < 20_000; i++) inner.append(new FakeElement('span', inner));
    await assert.rejects(driver.setChoice({ label: 'Plan', value: 'pro' }), /node limit/);
    await assert.rejects(driver.observeForm(), /node limit/);
    assert.deepEqual(plan.events, []);
  } finally { await driver.close(); }
});

test('CDP rechecks target identity after each handler and suppresses change on input drift', async () => {
  for (const event of ['input', 'change']) {
    for (const drift of ['name', 'option', 'url', 'value', 'form', 'microtask', 'unchecked-value']) {
      const document = new FakeDocument();
      const plan = drift === 'unchecked-value' ? input(document, 'checkbox', 'plan', 'pro', 'Plan') :
        select(document, 'plan', 'Plan', ['free', 'pro']);
      if (drift === 'unchecked-value') plan.checked = true;
      document.append(plan);
      const h = harness(document);
      const driver = await createWebBrowserDriver({ ...h.options, expectedPageUrl: h.location.href });
      plan.addEventListener(event, () => {
        if (drift === 'microtask') queueMicrotask(() => { plan.value = 'free'; });
        if (drift === 'name') plan.name = 'renamed';
        if (drift === 'url') h.location.href += '#new';
        if (drift === 'value' || drift === 'unchecked-value') plan.value = 'free';
        if (drift === 'option') plan.options = select(document, 'other', 'Other', ['free', 'pro']).options;
        if (drift === 'form') plan.parentElement = new FakeElement('form', document);
      });
      try {
        await assert.rejects(driver.setChoice({
          label: 'Plan', value: 'pro', ...(drift === 'unchecked-value' ? { checked: false } : {}),
        }), error => error instanceof Error && !(error instanceof BrowserFormRefused));
        assert.deepEqual(plan.events, event === 'input' ? ['input'] : ['input', 'change']);
      } finally { await driver.close(); }
    }
  }
});

test('D-G205: CDP radio uses the native same-name group and refuses uncheck or empty values', async () => {
  const document = new FakeDocument();
  const first = input(document, 'radio', 'plan', 'basic', '基础方案');
  const second = input(document, 'radio', 'plan', 'pro', '专业方案');
  document.append(first, second);
  const h = harness(document);
  const driver = await createWebBrowserDriver(h.options);
  const result = await driver.setChoice({ label: '专业方案', value: 'pro', checked: true });
  assert.equal(result.value, 'pro');
  assert.equal(first.checked, false);
  assert.equal(second.checked, true);
  await assert.rejects(driver.setChoice({ label: '专业方案', value: 'pro', checked: false }), /only be selected/);
  await assert.rejects(driver.setChoice({ label: '专业方案', value: '', checked: true }), /value and control name/);
});

test('D-G205: CDP radio resolves an authorized group label by exact option value without widening ambiguity', async () => {
  for (const firstLabel of ['基础方案', '订阅方案']) {
    const document = new FakeDocument();
    const first = input(document, 'radio', 'plan', 'basic', firstLabel);
    const second = input(document, 'radio', 'plan', 'pro', '订阅方案');
    document.append(first, second);
    const h = harness(document);
    const driver = await createWebBrowserDriver(h.options);
    try {
      const result = await driver.setChoice({ label: '订阅方案', value: 'pro', checked: true });
      assert.equal(result.value, 'pro');
      assert.equal(first.checked, false);
      assert.equal(second.checked, true);
      await assert.rejects(driver.setChoice({ label: '订阅方案', value: 'missing', checked: true }), /not visible/);
      const other = input(document, 'radio', 'other', 'pro', '订阅方案');
      document.append(other);
      await assert.rejects(driver.setChoice({ label: '订阅方案', value: 'pro', checked: true }), /ambiguous/);
      assert.equal(second.checked, true);
      assert.equal(other.checked, false);
    } finally {
      await driver.close();
    }
  }
});

test('D-G205: CDP radio never merges same-name groups owned by different forms', async () => {
  const document = new FakeDocument();
  const firstForm = new FakeElement('form', document);
  const secondForm = new FakeElement('form', document);
  const first = input(document, 'radio', 'plan', 'basic', '订阅方案');
  const second = input(document, 'radio', 'plan', 'pro', '订阅方案');
  firstForm.append(first);
  secondForm.append(second);
  document.append(firstForm, secondForm);
  const h = harness(document);
  const driver = await createWebBrowserDriver(h.options);
  try {
    await assert.rejects(driver.setChoice({ label: '订阅方案', value: 'pro', checked: true }), /ambiguous/);
    assert.equal(first.checked, false);
    assert.equal(second.checked, false);
  } finally {
    await driver.close();
  }
});

test('D-G205: CDP choice rejects hidden, ambiguous, retyped, or post-event changed targets', async () => {
  const document = new FakeDocument();
  const first = input(document, 'checkbox', 'first', 'yes', '同意');
  const duplicate = input(document, 'checkbox', 'second', 'yes', '同意');
  document.append(first, duplicate);
  const h = harness(document);
  const driver = await createWebBrowserDriver(h.options);
  await assert.rejects(driver.setChoice({ label: '同意', value: 'yes', checked: true }), /ambiguous/);
  duplicate.hidden = true;
  assert.equal((await driver.setChoice({ label: '同意', value: 'yes', checked: true })).value, 'yes');
  first.hidden = true;
  await assert.rejects(driver.setChoice({ label: '同意', value: 'yes', checked: true }), /not visible/);
  first.hidden = false;
  first.attrs.set('aria-label', '唯一同意');
  await assert.rejects(driver.setChoice({ label: '同意', value: 'yes', checked: true }), /not visible/);
  first.checked = false;
  first.addEventListener('change', () => {
    first.name = 'renamed';
    first.checked = false;
  });
  await assert.rejects(driver.setChoice({ label: '唯一同意', value: 'yes', checked: true }), /verification mismatch|changed during execution/);
});

test('D-G205: CDP choice rejects a same-shaped replacement control after events', async () => {
  const document = new FakeDocument();
  const original = input(document, 'checkbox', 'consent', 'yes', '同意');
  document.append(original);
  original.addEventListener('change', () => {
    const replacement = input(document, 'checkbox', 'consent', 'yes', '同意');
    replacement.checked = true;
    document.children = [];
    document.append(replacement);
  });
  const h = harness(document);
  const driver = await createWebBrowserDriver(h.options);
  try {
    await assert.rejects(driver.setChoice({ label: '同意', value: 'yes', checked: true }), /changed during execution/);
  } finally {
    await driver.close();
  }
});

test('D-G205: CDP form observation reports current values, visibility, and invalid fields', async () => {
  const document = new FakeDocument();
  const state = select(document, 'state', '州', ['CA', 'NY']);
  const news = input(document, 'checkbox', 'news', 'yes', '订阅');
  news.checked = true;
  const text = new FakeElement('input', document);
  text.type = 'email';
  text.name = 'email';
  text.value = 'bad';
  text.labels = [label('邮箱')];
  text.validity.valid = false;
  const hidden = input(document, 'text', 'secret', 'x', '隐藏');
  hidden.hidden = true;
  const password = input(document, 'password', 'password', 'do-not-return-this', '密码');
  password.validity.valid = false;
  Object.defineProperty(password, 'value', {
    get() { throw new Error('password value must not be read'); },
  });
  document.append(state, news, text, hidden, password);
  const h = harness(document);
  const driver = await createWebBrowserDriver(h.options);
  const observed = await driver.observeForm();
  assert.equal(observed.values.state, 'CA');
  assert.equal(observed.values.news, 'yes');
  assert.equal(observed.values.email, 'bad');
  assert.equal(Object.hasOwn(observed.values, 'password'), false);
  assert.equal(Object.hasOwn(observed.values, 'secret'), false);
  assert.deepEqual(observed.visibleFields, ['state', 'news', 'email', 'password']);
  assert.deepEqual(observed.invalidFields, ['email', 'password']);
  assert.ok(Object.isFrozen(observed.values));
  assert.ok(Object.isFrozen(observed.visibleFields));
});

test('D-G205: default WebSocket transport handles replies, deadlines, close, and message limits', async () => {
  class FakeSocket {
    readyState = 0;
    sent: Array<{ id: number }> = [];
    private listeners = new Map<string, Array<(event?: { data: unknown }) => void>>();
    private autoReply = true;
    url: string;
    constructor(url: string) {
      this.url = url;
      sockets.push(this);
      queueMicrotask(() => {
        this.readyState = 1;
        this.emit('open');
      });
    }
    addEventListener(type: string, listener: (event?: { data: unknown }) => void): void {
      const listeners = this.listeners.get(type) ?? [];
      listeners.push(listener);
      this.listeners.set(type, listeners);
    }
    send(data: string): void {
      const message = JSON.parse(data) as { id: number };
      this.sent.push(message);
      if (this.autoReply) queueMicrotask(() => this.emit('message', {
        data: JSON.stringify({ id: message.id, result: { result: { value: { values: {}, visibleFields: [], invalidFields: [] } } } }),
      }));
    }
    close(): void {
      this.readyState = 3;
      this.emit('close');
    }
    emit(type: string, event?: { data: unknown }): void {
      for (const listener of this.listeners.get(type) ?? []) listener(event);
    }
    stall(): void { this.autoReply = false; }
  }
  const original = globalThis.WebSocket;
  const sockets: FakeSocket[] = [];
  globalThis.WebSocket = FakeSocket as unknown as typeof WebSocket;
  try {
    const base = harness(new FakeDocument());
    const { connect: _connect, ...options } = base.options;
    const driver = await createWebBrowserDriver({ ...options, timeoutMs: 20 });
    const socket = sockets[0];
    assert.equal(socket.url, 'ws://127.0.0.1:9222/devtools/page/page-1');
    assert.deepEqual(await driver.observeForm(), { values: {}, visibleFields: [], invalidFields: [] });
    socket.stall();
    await assert.rejects(driver.observeForm(), /request timed out/);
    const oversized = driver.observeForm();
    socket.emit('message', { data: 'x'.repeat(1_000_001) });
    await assert.rejects(oversized, /byte limit/);
    const binary = driver.observeForm();
    socket.emit('message', { data: new Uint8Array([1]) });
    await assert.rejects(binary, /binary messages/);
    await driver.close();
    await assert.rejects(driver.observeForm(), /closed/);
  } finally {
    if (original === undefined) delete (globalThis as { WebSocket?: typeof WebSocket }).WebSocket;
    else globalThis.WebSocket = original;
  }
});

test('D-G205: CDP discovery and DOM observation enforce byte, node, and field limits', async () => {
  let connects = 0;
  const oversized = new Response(new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new Uint8Array(1_000_001));
      controller.close();
    },
  }));
  const base = harness(new FakeDocument());
  await assert.rejects(createWebBrowserDriver({
    ...base.options,
    fetch: async () => oversized,
    connect: async () => { connects++; return { request: async () => ({}), close: async () => undefined }; },
  }), /byte limit/);
  assert.equal(connects, 0);

  const crowded = new FakeDocument();
  for (let index = 0; index < 20_001; index++) crowded.append(new FakeElement('div', crowded));
  const nodeDriver = await createWebBrowserDriver(harness(crowded).options);
  await assert.rejects(nodeDriver.setChoice({ label: '州', value: 'CA' }), /node limit/);
  await assert.rejects(nodeDriver.observeForm(), /node limit/);

  const manyFields = new FakeDocument();
  for (let index = 0; index < 1_001; index++) manyFields.append(input(manyFields, 'text', `field-${index}`, 'x', `字段 ${index}`));
  const fieldDriver = await createWebBrowserDriver(harness(manyFields).options);
  await assert.rejects(fieldDriver.observeForm(), /field limit/);
});

test('D-G205: CDP exact label, target, value, and observation capacities pass while one-over rejects', async () => {
  const document = new FakeDocument();
  const name = 'n'.repeat(512);
  const label = '选'.repeat(512);
  const value = 'v'.repeat(500);
  const observed = 'x'.repeat(10_000);
  const state = select(document, name, label, [value]);
  state.value = observed;
  document.append(state);
  const targetId = 'p'.repeat(128);
  const base = harness(document, undefined, targetId);
  let fetches = 0;
  const driver = await createWebBrowserDriver({
    ...base.options,
    targetId,
    fetch: async () => {
      fetches++;
      return new Response(JSON.stringify([{
        id: targetId, type: 'page', webSocketDebuggerUrl: `ws://127.0.0.1:9222/devtools/page/${targetId}`,
      }]));
    },
  });
  assert.equal((await driver.setChoice({ label, value })).name, name);
  state.name = `${name}x`;
  await assert.rejects(driver.observeForm(), /form values are invalid/);
  state.name = name;
  state.value = `${observed}x`;
  await assert.rejects(driver.observeForm(), /form values are invalid/);
  await assert.rejects(driver.setChoice({ label: `${label}x`, value }), /choice is invalid/);
  await assert.rejects(driver.setChoice({ label, value: `${value}x` }), /choice is invalid/);
  const before = fetches;
  await assert.rejects(createWebBrowserDriver({
    ...base.options,
    targetId: `${targetId}x`,
    connect: async () => { throw new Error('must not connect'); },
  }), /target page id is invalid/);
  assert.equal(fetches, before);
  await driver.close();

  const rawResult = async (value: unknown) => createWebBrowserDriver({
    ...base.options,
    targetId,
    fetch: async () => new Response(JSON.stringify([{
      id: targetId, type: 'page', webSocketDebuggerUrl: `ws://127.0.0.1:9222/devtools/page/${targetId}`,
    }])),
    connect: async () => ({
      request: async () => ({ result: { value } }),
      close: async () => undefined,
    }),
  });
  const exactChoiceName = await rawResult({
    name, type: 'select', value, validityValid: true, ariaInvalid: false,
  });
  assert.equal((await exactChoiceName.setChoice({ label, value })).name, name);
  const exactObservedName = await rawResult({ values: { [name]: 'x' }, visibleFields: [], invalidFields: [] });
  assert.equal((await exactObservedName.observeForm()).values[name], 'x');
  const longChoiceName = await rawResult({
    name: `${name}x`, type: 'select', value, validityValid: true, ariaInvalid: false,
  });
  await assert.rejects(longChoiceName.setChoice({ label, value }), /CDP choice (result|observation) is invalid/);
  const longObservedName = await rawResult({
    values: { [`${name}x`]: 'x' }, visibleFields: [], invalidFields: [],
  });
  await assert.rejects(longObservedName.observeForm(), /CDP form (observation is|values are) invalid/);
});

test('D-G205: CDP discovery deadline rejects a fetch transport that ignores abort', async () => {
  const base = harness(new FakeDocument());
  let signal: AbortSignal | null | undefined;
  let guard: ReturnType<typeof setTimeout> | undefined;
  try {
    await assert.rejects(Promise.race([
      createWebBrowserDriver({
        ...base.options,
        timeoutMs: 20,
        fetch: async (_url, init) => {
          signal = init?.signal;
          return new Promise<Response>(() => undefined);
        },
      }),
      new Promise<never>((_, reject) => {
        guard = setTimeout(() => reject(new Error('CDP discovery deadline did not settle')), 500);
      }),
    ]), /discovery.*timed out|timeout/i);
    assert.equal(signal?.aborted, true);
  } finally {
    if (guard !== undefined) clearTimeout(guard);
  }
});

test('D-G205: CDP discovery timeout cancels pending and late response body readers', async () => {
  const base = harness(new FakeDocument());
  let cancels = 0;
  const response = (cancel: () => void | Promise<void> = async () => { cancels++; }) => ({
    ok: true,
    body: {
      getReader: () => ({
        read: () => new Promise<never>(() => undefined),
        cancel,
      }),
    },
  }) as unknown as Response;

  await assert.rejects(createWebBrowserDriver({
    ...base.options,
    timeoutMs: 20,
    fetch: async () => response(),
  }), /discovery timed out/i);
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(cancels, 1);

  let release: ((value: Response) => void) | undefined;
  await assert.rejects(createWebBrowserDriver({
    ...base.options,
    timeoutMs: 20,
    fetch: () => new Promise<Response>(resolve => { release = resolve; }),
  }), /discovery timed out/i);
  release?.(response());
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(cancels, 2);

  await assert.rejects(createWebBrowserDriver({
    ...base.options,
    timeoutMs: 20,
    fetch: async () => response(() => { throw new Error('cancel failed'); }),
  }), /discovery timed out/i);
});

test('D-G205: CDP driver deadlines reject connect and request transports that ignore timeout', async () => {
  const base = harness(new FakeDocument());
  let guard: ReturnType<typeof setTimeout> | undefined;
  const bounded = async <T>(operation: Promise<T>): Promise<T> => {
    try {
      return await Promise.race([
        operation,
        new Promise<never>((_, reject) => {
          guard = setTimeout(() => reject(new Error('CDP transport deadline did not settle')), 500);
        }),
      ]);
    } finally {
      if (guard !== undefined) clearTimeout(guard);
      guard = undefined;
    }
  };
  try {
    await assert.rejects(bounded(createWebBrowserDriver({
      ...base.options,
      timeoutMs: 20,
      connect: async () => new Promise<WebBrowserTransport>(() => undefined),
    })), /connection timed out/i);

    let release: ((transport: WebBrowserTransport) => void) | undefined;
    let lateCloses = 0;
    await assert.rejects(bounded(createWebBrowserDriver({
      ...base.options,
      timeoutMs: 20,
      connect: async () => new Promise<WebBrowserTransport>(resolve => { release = resolve; }),
    })), /connection timed out/i);
    release?.({
      request: async () => ({}),
      close: async () => { lateCloses++; },
    });
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(lateCloses, 1);

    const driver = await createWebBrowserDriver({
      ...base.options,
      timeoutMs: 20,
      connect: async () => ({ request: async () => new Promise<unknown>(() => undefined), close: async () => undefined }),
    });
    try {
      await assert.rejects(bounded(driver.observeForm()), /request timed out/i);
    } finally {
      await driver.close();
    }
  } finally {
    if (guard !== undefined) clearTimeout(guard);
  }
});

test('D-G205: CDP requests started before close cannot return success after close', async () => {
  const base = harness(new FakeDocument());
  const releases: Array<(value: unknown) => void> = [];
  const driver = await createWebBrowserDriver({
    ...base.options,
    connect: async () => ({
      request: () => new Promise<unknown>(resolve => { releases.push(resolve); }),
      close: async () => undefined,
    }),
  });
  const choice = driver.setChoice({ label: '州', value: 'CA' });
  const observation = driver.observeForm();
  const settled = Promise.allSettled([choice, observation]);
  await driver.close();
  releases[0]?.({ result: { value: { name: 'state', type: 'select', value: 'CA', validityValid: true, ariaInvalid: false } } });
  releases[1]?.({ result: { value: { values: {}, visibleFields: [], invalidFields: [] } } });
  const results = await settled;
  assert.deepEqual(results.map(result => result.status), ['rejected', 'rejected']);
  for (const result of results) {
    assert.equal(result.status, 'rejected');
    if (result.status === 'rejected') assert.match(String(result.reason), /driver is closed/i);
  }
});

test('D-G205: CDP driver close rejects a transport that ignores the deadline and stays idempotent', async () => {
  const base = harness(new FakeDocument());
  let closes = 0;
  const driver = await createWebBrowserDriver({
    ...base.options,
    timeoutMs: 20,
    connect: async () => ({
      request: async () => ({}),
      close: async () => { closes++; return new Promise<void>(() => undefined); },
    }),
  });
  let guard: ReturnType<typeof setTimeout> | undefined;
  try {
    await assert.rejects(Promise.race([
      driver.close(),
      new Promise<never>((_, reject) => {
        guard = setTimeout(() => reject(new Error('CDP close deadline did not settle')), 500);
      }),
    ]), /close timed out/i);
    await driver.close();
    assert.equal(closes, 1);
  } finally {
    if (guard !== undefined) clearTimeout(guard);
  }
});

test('D-G205: CDP discovery rejects remote endpoints, wrong pages, and redirects before connecting', async () => {
  let connects = 0;
  const base = harness(new FakeDocument());
  for (const endpoint of ['http://example.com:9222', 'https://127.0.0.1:9222', 'http://127.0.0.1:9222/json/list']) {
    await assert.rejects(createWebBrowserDriver({ ...base.options, endpoint }), /loopback/);
  }
  await assert.rejects(createWebBrowserDriver({
    ...base.options,
    fetch: async () => new Response(JSON.stringify([{ id: 'other', type: 'page', webSocketDebuggerUrl: 'ws://127.0.0.1:9222/devtools/page/other' }])),
  }), /absent or ambiguous/);
  await assert.rejects(createWebBrowserDriver({
    ...base.options,
    fetch: async () => new Response(JSON.stringify([{ id: 'page-1', type: 'page', webSocketDebuggerUrl: 'ws://example.com/devtools/page/page-1' }])),
  }), /loopback/);
  await assert.rejects(createWebBrowserDriver({
    ...base.options,
    fetch: async (_url, init) => {
      assert.equal(init?.redirect, 'error');
      return new Response('', { status: 302, headers: { location: 'http://example.com/json/list' } });
    },
    connect: async () => { connects++; return { request: async () => ({}), close: async () => undefined }; },
  }), /HTTP 302/);
  assert.equal(connects, 0);
});
