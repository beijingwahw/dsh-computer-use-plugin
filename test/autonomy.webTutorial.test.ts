import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createWebTutorialPort,
  loadWebTutorial,
  parseWebTutorialHtml,
  type WebTutorialDocument,
} from '../src/autonomy/webTutorial.ts';
import { runAutonomousLoop, type AutonomyDeps, type StepRecord } from '../src/autonomy/autoPilot.ts';
import { GoalStateMachine } from '../src/autonomy/goalState.ts';
import type { TutorialAuthorizationRequest } from '../src/autonomy/runtime.deps.ts';
import { createExecute, type RuntimeDeps } from '../src/autonomy/runtime.ts';
import { buildAutonomyStack } from '../src/autonomy/index.ts';

const SOURCE = 'https://guides.example.test/forms/update.html';

function documentOf(html: string, source = SOURCE): WebTutorialDocument {
  return parseWebTutorialHtml(html, { source });
}

function requestFor(action: StepRecord['action']): TutorialAuthorizationRequest {
  return {
    goal: '按指南更新表单',
    successCriteria: ['表单已更新'],
    specRevision: null,
    action,
    requestedAt: 1_000,
  };
}

function click(label: string): StepRecord['action'] {
  return {
    kind: 'click',
    target: { bbox: { x0: 1, y0: 2, x1: 30, y1: 40 }, center: { x: 10, y: 20 }, label },
    rationale: `点击 ${label}`,
    expectedEffect: '界面更新',
    utility: 0.8,
    riskTier: 'benign',
  };
}

function type(label: string, text: string): StepRecord['action'] {
  return {
    kind: 'type',
    target: { bbox: { x0: 1, y0: 2, x1: 30, y1: 40 }, center: { x: 10, y: 20 }, label },
    payload: { text },
    rationale: `向 ${label} 输入 ${text}`,
    expectedEffect: '字段已填写',
    utility: 0.8,
    riskTier: 'benign',
  };
}

const GUIDE = `<!doctype html><html><head><title>表单指南</title></head><body>
<nav>不要作为步骤</nav>
<article><h1>更新表单</h1><ol class="tutorial-steps">
  <li data-step-id="open">打开 <strong>账户</strong> 页面。</li>
  <li data-step-id="identity">
    填写 <label for="full-name">姓名</label> 为 {{full_name}}。
    <input id="full-name" name="full_name" required placeholder="真实姓名">
    <select id="country" name="country"><option value="US">美国</option><option value="CA">加拿大</option></select>
    如果 <span data-condition>国家/地区为美国</span>，再填写
    <label for="state">州</label> 为 {{state}}。
    <input id="state" name="state" data-condition="country == US">
  </li>
  <li data-step-id="save">点击 <button type="button">保存</button>。</li>
</ol></article></body></html>`;

test('Web 教程解析按语义顺序提取步骤、字段、条件与目标', () => {
  const document = documentOf(GUIDE);
  assert.equal(document.title, '更新表单');
  assert.deepEqual(document.steps.map(step => step.stepId), ['open', 'identity', 'save']);
  assert.equal(document.steps[0]?.instruction, '打开 账户 页面。');
  assert.deepEqual(document.steps[0]?.targets, ['账户']);
  assert.deepEqual(document.steps[1]?.fields.map(field => field.name), ['full_name', 'country', 'state']);
  assert.equal(document.steps[1]?.fields[0]?.required, true);
  assert.equal(document.steps[1]?.fields[0]?.placeholder, '真实姓名');
  assert.equal(document.steps[1]?.fields[2]?.condition, 'country == US');
  assert.deepEqual(document.steps[2]?.targets, ['保存']);
});

test('Web 教程解析解码实体、折叠空白并忽略脚本样式与注释', () => {
  const document = documentOf(`<main><ol><li>点击 <button>A &amp; B</button><!--x--><script>bad()</script><style>.x{}</style></li></ol></main>`);
  assert.equal(document.steps[0]?.instruction, '点击 A & B');
  assert.deepEqual(document.steps[0]?.targets, ['A & B']);
});

test('Web 教程解析拒绝空文档、重复步骤、超长指令与超量步骤', () => {
  assert.throws(() => documentOf('<p>没有步骤</p>'), /no tutorial steps/);
  assert.throws(() => documentOf('<ol><li data-step-id="x">A</li><li data-step-id="x">B</li></ol>'), /duplicate stepId/);
  assert.throws(() => documentOf(`<ol><li>${'x'.repeat(501)}</li></ol>`), /instruction/);
  const many = `<ol>${Array.from({ length: 129 }, (_, index) => `<li>步骤 ${index}</li>`).join('')}</ol>`;
  assert.throws(() => documentOf(many), /step limit/);
});

test('Web 教程解析接受精确容量界并排除嵌套列表字段与目标', () => {
  const exact = documentOf(`<ol><li>${'x'.repeat(500)}</li></ol>`, 's'.repeat(128));
  assert.equal(exact.steps[0]?.instruction.length, 500);
  assert.equal(exact.source.length, 128);
  const manyTargets = documentOf(`<ol><li>${Array.from({ length: 17 }, (_, index) => `<button>目标 ${index}</button>`).join('')}</li></ol>`);
  assert.equal(manyTargets.steps[0]?.targets.length, 16);
  const nested = documentOf('<ol><li>打开 <button>账户</button><ol><li>填写<input name="nested"></li></ol></li></ol>');
  assert.deepEqual(nested.steps[0]?.fields, []);
  assert.deepEqual(nested.steps[0]?.targets, ['账户']);
  assert.throws(() => documentOf(`<ol><li>${'<div>'.repeat(129)}x${'</div>'.repeat(129)}</li></ol>`), /structure limit/);
  assert.throws(() => documentOf(`<ol><li>步骤${'<span></span>'.repeat(20_001)}</li></ol>`), /structure limit/);
  assert.throws(() => documentOf(`<ol><li>填写${Array.from({ length: 33 }, (_, index) => `<input name="f${index}">`).join('')}</li></ol>`), /field limit/);
});

test('Web 教程解析保留非法数值实体并支持单引号属性', () => {
  const entities = 'A &#x110000; &#xD800; &#999999999999999999999;';
  const document = documentOf(`<ol><li>${entities}</li></ol>`);
  assert.equal(document.steps[0]?.instruction, entities);
  assert.equal(documentOf('<ol><li>&#65;</li></ol>').steps[0]?.instruction, 'A');
  const quoted = documentOf("<ol><li data-step-id='one'>点击 <button data-target='保存'>保存</button></li></ol>");
  assert.equal(quoted.steps[0]?.stepId, 'one');
  assert.deepEqual(quoted.steps[0]?.targets, ['保存']);
  const titled = documentOf(`<main><h1>${'题'.repeat(201)}</h1><ol><li>步骤</li></ol></main>`);
  assert.equal(titled.title.length, 200);
});

test('Web 教程解析拒绝无名重复字段与非法来源', () => {
  assert.throws(() => documentOf('<ol><li>填写<input name="x"><input name="x"></li></ol>'), /duplicate field/);
  assert.throws(() => parseWebTutorialHtml(GUIDE, { source: ' ' }), /source/);
  assert.throws(() => parseWebTutorialHtml(GUIDE, { source: 'x'.repeat(129) }), /source/);
});

test('宿主教程游标按顺序授权，结算前拒绝再次授权', async () => {
  const port = createWebTutorialPort({ document: documentOf(GUIDE), inputs: { full_name: 'Ada', state: 'CA' } });
  const first = await port.authorize(requestFor(click('账户')));
  assert.equal(first.status, 'allow');
  assert.equal(first.stepId, 'open');
  const early = await port.authorize(requestFor(click('账户')));
  assert.equal(early.status, 'block');
  assert.match(early.instruction, /尚未结算/);
  assert.equal(port.cursor, 0);
});

test('宿主教程游标只推进 progress，no_effect 留步，error/regress 停链', async () => {
  const port = createWebTutorialPort({ document: documentOf(GUIDE), inputs: { full_name: 'Ada', state: 'CA' } });
  const first = await port.authorize(requestFor(click('账户')));
  assert.equal(await port.acknowledge(first, { outcome: 'no_effect' }), true);
  assert.equal(port.cursor, 0);
  const retry = await port.authorize(requestFor(click('账户')));
  assert.equal(retry.status, 'allow');
  assert.equal(await port.acknowledge(retry, { outcome: 'error' }), false);
  assert.equal(port.cursor, 0);
  const again = await port.authorize(requestFor(click('账户')));
  assert.equal(again.status, 'allow');
  assert.equal(await port.acknowledge(again, { outcome: 'progress' }), true);
  assert.equal(port.cursor, 1);
});

test('宿主教程游标拒绝错步、错 pilot、畸形结算与重放结算', async () => {
  const port = createWebTutorialPort({ document: documentOf(GUIDE), inputs: { full_name: 'Ada', state: 'CA' }, pilotId: 'p1', goal: '按指南更新表单' });
  assert.equal((await port.authorize(requestFor(click('保存')))).status, 'block');
  assert.equal((await port.authorize({ ...requestFor(click('账户')), goal: '别的目标' })).status, 'block');
  const auth = await port.authorize(requestFor(click('账户')));
  assert.equal(await port.acknowledge(auth, { outcome: 'progress' }, 'p2'), false);
  assert.equal(await port.acknowledge({ ...auth, stepId: 'forged' }, { outcome: 'progress' }, 'p1'), false);
  assert.equal(await port.acknowledge(auth, { outcome: 'progress' }, 'p1'), true);
  assert.equal(await port.acknowledge(auth, { outcome: 'progress' }, 'p1'), false);
});

test('宿主教程输入精确绑定，type 动作必须命中字段且文本完全相等', async () => {
  const document = documentOf('<ol><li>填写 <label for="email">邮箱</label> 为 {{email}}。<input id="email" name="email" required></li></ol>');
  assert.throws(() => createWebTutorialPort({ document }), /missing input/);
  assert.throws(() => createWebTutorialPort({ document, inputs: { email: 'a@example.test', typo: 'x' } }), /unknown input/);
  const port = createWebTutorialPort({ document, inputs: { email: 'a@example.test' } });
  assert.equal((await port.authorize(requestFor(type('邮箱', 'wrong@example.test')))).status, 'block');
  assert.equal((await port.authorize(requestFor(type('别的字段', 'a@example.test')))).status, 'block');
  const allowed = await port.authorize(requestFor(type('邮箱', 'a@example.test')));
  assert.equal(allowed.status, 'allow');
  assert.match(allowed.instruction, /a@example\.test/);
});

test('Web 教程密码观察省略值不覆盖绑定输入并保留可见性与无效域', async () => {
  const document = documentOf('<ol><li>填写 <label for="password">密码</label> 为 {{password}}。<input id="password" name="password" type="password" minlength="8" required></li></ol>');
  const secret = 'bound-password';
  const port = createWebTutorialPort({
    document,
    inputs: { password: secret },
    observeForm: async () => ({ values: {}, visibleFields: ['password'] }),
  });
  const allowed = await port.authorize(requestFor(type('密码', secret)));
  assert.equal(allowed.status, 'allow', allowed.instruction);
  assert.equal(await port.acknowledge(allowed, { outcome: 'progress' }), true);
  assert.equal(port.cursor, 1);

  const invalid = createWebTutorialPort({
    document,
    inputs: { password: secret },
    observeForm: async () => ({ values: {}, visibleFields: ['password'], invalidFields: ['password'] }),
  });
  assert.equal((await invalid.authorize(requestFor(type('密码', secret)))).status, 'block');

  const hidden = createWebTutorialPort({
    document,
    inputs: { password: secret },
    observeForm: async () => ({ values: {}, visibleFields: [] }),
  });
  assert.equal((await hidden.authorize(requestFor(type('密码', secret)))).status, 'block');
});

test('Web 教程输入接受精确 500 字符界并拒绝 501 字符', async () => {
  const document = documentOf('<ol><li>填写 <label for="email">邮箱</label> 为 {{email}}。<input id="email" name="email"></li></ol>');
  const exact = createWebTutorialPort({ document, inputs: { email: 'x'.repeat(500) } });
  assert.equal((await exact.authorize(requestFor(type('邮箱', 'x'.repeat(500))))).status, 'allow');
  assert.throws(() => createWebTutorialPort({ document, inputs: { email: 'x'.repeat(501) } }), /input/);
});

test('Web 教程装载拒绝非 HTTPS、凭据、片段、本地字面量与超长 URL', async () => {
  const invalid = [
    'http://guides.example.test/a.html',
    'https://user:pass@guides.example.test/a.html',
    'https://guides.example.test/a.html#x',
    'https://localhost/a.html',
    'https://127.0.0.1/a.html',
    'https://[::1]/a.html',
    'https://[::ffff:127.0.0.1]/a.html',
    `https://guides.example.test/${'x'.repeat(2100)}`,
  ];
  for (const url of invalid) {
    await assert.rejects(loadWebTutorial({ url }), /URL|HTTPS|credentials|fragment|private|bounded/i);
  }
});

test('Web 教程装载拒绝解析到私网地址， trusted transport 不绕过 DNS 裁决', async () => {
  for (const entry of [
    { address: '10.0.0.8', family: 4 },
    { address: '10.1.2.3', family: 4 },
    { address: '0.1.2.3', family: 4 },
    { address: '0.128.0.1', family: 4 },
    { address: '100.64.0.1', family: 4 },
    { address: '169.254.169.254', family: 4 },
    { address: '172.31.255.255', family: 4 },
    { address: '192.0.0.255', family: 4 },
    { address: '192.168.1.1', family: 4 },
    { address: 'fc00::1', family: 6 },
    { address: 'fe80::1', family: 6 },
    { address: 'ff02::1', family: 6 },
    { address: '::ffff:10.0.0.1', family: 6 },
  ]) {
    await assert.rejects(loadWebTutorial({
      url: SOURCE,
      resolve: async () => [entry],
      transport: async () => new Response(GUIDE, { headers: { 'content-type': 'text/html' } }),
    }), /private|non-public/i);
  }
});

test('Web 教程装载接受公网 DNS 裁决并生成不含 query 的 source 身份', async () => {
  for (const entry of [
    { address: '93.184.216.34', family: 4 },
    { address: '192.0.1.1', family: 4 },
    { address: '2606:4700:4700::1111', family: 6 },
  ]) {
    const loaded = await loadWebTutorial({
      url: `${SOURCE}?secret=do-not-copy`,
      resolve: async () => [entry],
      transport: async () => new Response(GUIDE, { headers: { 'content-type': 'text/html; charset=utf-8' } }),
    });
    assert.equal(loaded.source, 'guides.example.test/forms/update.html');
    assert.equal(loaded.source.includes('secret'), false);
  }
});

test('Web 教程装载为超长路径生成有界且不含 query 的摘要来源', async () => {
  const path = `/${'segment/'.repeat(30)}guide.html?secret=do-not-copy`;
  const loaded = await loadWebTutorial({
    url: `https://guides.example.test${path}`,
    resolve: async () => [{ address: '93.184.216.34', family: 4 }],
    transport: async () => new Response(GUIDE, { headers: { 'content-type': 'text/html' } }),
  });
  assert.equal(loaded.source.length, 112);
  assert.match(loaded.source, /^.{95}#[0-9a-f]{16}$/);
  assert.equal(loaded.source.includes('secret'), false);
});

test('Web 教程装载拒绝非 2xx 状态并精确认知非法 UTF-8', async () => {
  const informational = {
    status: 199,
    headers: new Headers({ 'content-type': 'text/html' }),
    body: new Response(GUIDE).body,
  } as Response;
  await assert.rejects(loadWebTutorial({ url: SOURCE, transport: async () => informational }), /status 199/);
  await assert.rejects(loadWebTutorial({
    url: SOURCE,
    transport: async () => new Response(new Uint8Array([0xff, 0xfe]), { headers: { 'content-type': 'text/html' } }),
  }), /not valid UTF-8/);
});

test('Web 教程装载有界读取并拒绝状态、类型、编码、长度与非法 UTF-8', async () => {
  const ok = new Response(GUIDE, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } });
  const loaded = await loadWebTutorial({ url: SOURCE, transport: async () => ok });
  assert.deepEqual(loaded.steps.map(step => step.stepId), ['open', 'identity', 'save']);

  const failures: Array<() => Promise<Response>> = [
    async () => new Response('', { status: 302 }),
    async () => new Response(GUIDE, { headers: { 'content-type': 'application/json' } }),
    async () => new Response(GUIDE, { headers: { 'content-type': 'text/html; charset=iso-8859-1' } }),
    async () => new Response(GUIDE, { headers: { 'content-type': 'text/html', 'content-length': '999999' } }),
    async () => new Response(new Uint8Array([0xff, 0xfe]), { headers: { 'content-type': 'text/html' } }),
  ];
  for (const response of failures) {
    await assert.rejects(loadWebTutorial({ url: SOURCE, maxBytes: 1024, transport: async () => response() }));
  }
  await assert.rejects(loadWebTutorial({
    url: SOURCE,
    maxBytes: 16,
    transport: async () => new Response(GUIDE, { headers: { 'content-type': 'text/html' } }),
  }), /byte limit/i);
});

test('Web 教程装载接受精确 URL 与超时下界并拒绝越界配置', async () => {
  const prefix = 'https://guides.example.test/';
  const exactUrl = `${prefix}${'x'.repeat(2_048 - prefix.length)}`;
  const loaded = await loadWebTutorial({
    url: exactUrl,
    timeoutMs: 1,
    transport: async () => new Response(GUIDE, { headers: { 'content-type': 'text/html' } }),
  });
  assert.equal(loaded.source.length, 112);
  for (const timeoutMs of [0, 1.5, 60_001]) {
    await assert.rejects(loadWebTutorial({ url: SOURCE, timeoutMs }), /timeout/);
  }
  for (const maxBytes of [0, 4_194_305]) {
    await assert.rejects(loadWebTutorial({ url: SOURCE, maxBytes }), /byte limit/);
  }
});

test('Web 教程装载超时中止 trusted transport', async () => {
  await assert.rejects(loadWebTutorial({
    url: SOURCE,
    timeoutMs: 5,
    transport: async (_url, init) => await new Promise<Response>((_resolve, reject) => {
      init.signal?.addEventListener('abort', () => reject(new Error('aborted')));
    }),
  }), /timeout|aborted/i);
});

test('Web 教程装载缺省超时实际使用 5000ms', async t => {
  const originalSetTimeout = globalThis.setTimeout;
  const delays: number[] = [];
  t.mock.method(globalThis, 'setTimeout', ((callback: (...args: unknown[]) => void, delay?: number, ...args: unknown[]) => {
    if (delay === 5_000) {
      delays.push(delay);
      queueMicrotask(() => callback(...args));
      return originalSetTimeout(() => {}, 0);
    }
    return originalSetTimeout(callback, delay, ...args);
  }) as typeof setTimeout);
  await assert.rejects(loadWebTutorial({
    url: SOURCE,
    transport: async (_url, init) => await new Promise<Response>((_resolve, reject) => {
      init.signal?.addEventListener('abort', () => reject(new Error('aborted')));
    }),
  }), /timeout|aborted/i);
  assert.deepEqual(delays, [5_000]);
});

test('宿主教程游标拒绝超量目标与畸形绑定配置', () => {
  const document = documentOf('<ol><li>点击 <button>账户</button></li></ol>');
  const oversized = {
    ...document,
    steps: [{ ...document.steps[0]!, targets: Array.from({ length: 17 }, (_, index) => `目标 ${index}`) }],
  };
  const exactTargets = {
    ...document,
    steps: [{ ...document.steps[0]!, targets: Array.from({ length: 16 }, (_, index) => `目标 ${index}`) }],
  };
  assert.doesNotThrow(() => createWebTutorialPort({ document: exactTargets }));
  assert.throws(() => createWebTutorialPort({ document: oversized }), /metadata/);
  assert.doesNotThrow(() => createWebTutorialPort({ document: { ...document, title: 't'.repeat(200) } }));
  assert.throws(() => createWebTutorialPort({ document: { ...document, title: 't'.repeat(201) } }), /title/);
  assert.throws(() => createWebTutorialPort({ document, goal: 1 } as never), /goal/);
  assert.throws(() => createWebTutorialPort({ document, successCriteria: [1] } as never), /successCriteria/);
  assert.throws(() => createWebTutorialPort({ document, specRevision: undefined }), /specRevision/);
});

test('宿主教程游标冻结步骤与授权快照，拒绝运行时畸形请求而非抛错', async () => {
  const port = createWebTutorialPort({ document: documentOf('<ol><li>点击 <button>账户</button></li></ol>') });
  assert.equal(Object.isFrozen(port.steps), true);
  assert.equal(Object.isFrozen(port.steps[0]), true);
  assert.equal(Object.isFrozen(port.steps[0]?.targets), true);
  const malformed = await port.authorize({ ...requestFor(click('账户')), successCriteria: undefined } as unknown as TutorialAuthorizationRequest);
  assert.equal(malformed.status, 'block');
  const authorization = await port.authorize(requestFor(click('账户')));
  assert.equal(Object.isFrozen(authorization), true);
  assert.throws(() => { (authorization as { stepId: string }).stepId = 'forged'; }, TypeError);
  assert.equal(await port.acknowledge(authorization, { outcome: 'progress' }), true);
});

test('宿主教程游标固化来源、输入与任务绑定快照', async () => {
  const document = documentOf('<ol><li>填写 <label for="email">邮箱</label> 为 {{email}}。<input id="email" name="email"></li></ol>');
  const inputs = { email: 'a@example.test' };
  const successCriteria = ['表单已更新'];
  const options = {
    document,
    inputs,
    goal: '按指南更新表单',
    successCriteria,
    specRevision: null as string | null,
    pilotId: 'p1',
  };
  const port = createWebTutorialPort(options);
  document.source = 'forged-source';
  inputs.email = 'forged@example.test';
  successCriteria[0] = '伪造判据';
  options.goal = '伪造目标';
  options.specRevision = 'forged-revision';
  options.pilotId = 'forged-pilot';
  assert.equal((await port.authorize(requestFor(type('邮箱', 'forged@example.test')))).status, 'block');
  const allowed = await port.authorize(requestFor(type('邮箱', 'a@example.test')));
  assert.equal(allowed.status, 'allow');
  assert.equal(allowed.source, SOURCE);
  assert.match(allowed.instruction, /a@example\.test/);
  assert.equal(await port.acknowledge(allowed, { outcome: 'progress' }, 'p1'), true);
});

test('Web 教程装载超时会取消忽略 abort 的自定义响应体 reader', async () => {
  let cancellations = 0;
  const response = new Response(new ReadableStream<Uint8Array>({
    start(controller) { controller.enqueue(new TextEncoder().encode('<ol><li>步骤</li></ol>')); },
    cancel() { cancellations++; },
  }), { headers: { 'content-type': 'text/html; charset=utf-8' } });
  await assert.rejects(loadWebTutorial({
    url: SOURCE,
    timeoutMs: 5,
    transport: async () => response,
  }), /timeout|aborted/i);
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(cancellations, 1);
});

test('Web 教程默认 HTTPS transport 钉住公网地址并关闭 Agent', async () => {
  const script = `
    import assert from 'node:assert/strict';
    import { mock } from 'node:test';
    const events = [];
    class Agent {
      constructor(options) {
        events.push(['agent', options]);
        const lookup = options.connect.lookup;
        lookup('guides.example.test', { all: true }, (...args) => events.push(['all', args]));
        lookup('guides.example.test', {}, (...args) => events.push(['one', args]));
      }
      close() { events.push(['close']); }
    }
    mock.module('undici', { namedExports: {
      Agent,
      fetch: async (url, init) => {
        events.push(['fetch', url, init]);
        return new Response('<ol><li>默认传输步骤</li></ol>', {
          headers: { 'content-type': 'text/html; charset=utf-8' },
        });
      },
    } });
    const { loadWebTutorial } = await import('./src/autonomy/webTutorial.ts');
    const document = await loadWebTutorial({
      url: 'https://guides.example.test/guide.html',
      maxBytes: 4096,
      resolve: async () => [{ address: '93.184.216.34', family: 4 }],
    });
    assert.equal(document.steps[0].instruction, '默认传输步骤');
    const [kind, options] = events[0];
    assert.equal(kind, 'agent');
    assert.equal(options.connect.autoSelectFamily, false);
    assert.equal(options.maxResponseSize, 4096);
    assert.deepEqual(events[1], ['all', [null, [{ address: '93.184.216.34', family: 4 }]]]);
    assert.deepEqual(events[2], ['one', [null, '93.184.216.34', 4]]);
    const [fetchKind, url, init] = events[3];
    assert.equal(fetchKind, 'fetch');
    assert.equal(url, 'https://guides.example.test/guide.html');
    assert.equal(init.method, 'GET');
    assert.equal(init.redirect, 'error');
    assert.equal(init.cache, 'no-store');
    assert.equal(init.dispatcher.constructor, Agent);
    assert.equal(init.signal instanceof AbortSignal, true);
    assert.deepEqual(init.headers, {
      accept: 'text/html,application/xhtml+xml',
      'cache-control': 'no-store',
    });
    assert.deepEqual(events.at(-1), ['close']);
  `;
  const child = spawnSync(process.execPath, [
    '--experimental-test-module-mocks',
    '--input-type=module',
    '--eval', script,
  ], {
    cwd: dirname(dirname(fileURLToPath(import.meta.url))),
    encoding: 'utf8',
    timeout: 30_000,
  });
  assert.equal(child.status, 0, `${child.stdout}\n${child.stderr}`);
});

test('Web 条件字段按确定性表达式与实时可见性消费，隐藏分支不得填写', async () => {
  const document = documentOf(`<ol>
    <li data-step-id="identity">填写 <label for="name">姓名</label> 为 {{name}}。<input id="name" name="name" required>
      <select id="country" name="country"><option value="US">美国</option><option value="CA">加拿大</option></select>
      <label for="state">州</label> 为 {{state}}。<input id="state" name="state" required data-condition="country == US &amp;&amp; (state != 'XX')">
    </li>
    <li data-step-id="save">点击 <button>保存</button>。</li>
  </ol>`);
  const hidden = createWebTutorialPort({
    document,
    inputs: { name: 'Ada' },
    observeForm: async () => ({ values: { country: 'CA' }, visibleFields: ['name', 'country', 'state'] }),
  });
  assert.equal((await hidden.authorize(requestFor(type('州', 'CA')))).status, 'block');
  const name = await hidden.authorize(requestFor(type('姓名', 'Ada')));
  assert.equal(name.status, 'allow');
  assert.equal(await hidden.acknowledge(name, { outcome: 'progress' }), true);
  assert.equal(hidden.cursor, 1);

  const visible = createWebTutorialPort({
    document,
    inputs: { name: 'Ada', state: 'CA' },
    observeForm: async () => ({ values: { country: 'US', state: '' }, visibleFields: ['name', 'country', 'state'] }),
  });
  const state = await visible.authorize(requestFor(type('州', 'CA')));
  assert.equal(state.status, 'allow');
  assert.equal(await visible.acknowledge(state, { outcome: 'progress' }), true);
  assert.equal(visible.cursor, 0);
  const visibleName = await visible.authorize(requestFor(type('姓名', 'Ada')));
  assert.equal(visibleName.status, 'allow');
  assert.equal(await visible.acknowledge(visibleName, { outcome: 'progress' }), true);
  assert.equal(visible.cursor, 1);
});

test('Web 条件字段未知事实 fail-closed，显式隐藏状态压过条件真值', async () => {
  const document = documentOf(`<ol><li>填写 <label for="name">姓名</label> 为 {{name}}。<input id="name" name="name" required>
    <select id="country" name="country"><option>US</option></select>
    <label for="state">州</label> 为 {{state}}。<input id="state" name="state" required data-condition="country == US">
  </li></ol>`);
  const unresolved = createWebTutorialPort({ document, inputs: { name: 'Ada', state: 'CA' } });
  const unresolvedState = await unresolved.authorize(requestFor(type('州', 'CA')));
  assert.equal(unresolvedState.status, 'block');
  assert.match(unresolvedState.instruction, /条件|condition/i);
  assert.equal(unresolved.cursor, 0);

  const notVisible = createWebTutorialPort({
    document,
    inputs: { name: 'Ada', state: 'CA' },
    observeForm: async () => ({ values: { country: 'US' }, visibleFields: ['name', 'country'] }),
  });
  const hiddenState = await notVisible.authorize(requestFor(type('州', 'CA')));
  assert.equal(hiddenState.status, 'block');
  assert.match(hiddenState.instruction, /不可见|inactive|hidden/i);
});

test('Web 条件字段拒绝未知标识符、任意代码与畸形观察快照', async () => {
  const invalidConditions = [
    'typo == US',
    'country === US',
    'country == US; fetch("https://bad.example")',
    'country == US ||',
    '(country == US && (state != "")',
  ];
  for (const condition of invalidConditions) {
    assert.throws(() => documentOf(`<ol><li>步骤<input name="state" data-condition="${condition}"></li></ol>`), /condition/i);
  }
  const document = documentOf(`<ol><li>步骤<select id="country" name="country"></select><input id="state" name="state" data-condition="country == US"></li></ol>`);
  for (const observeForm of [
    async () => ({ values: { typo: 'US' } }),
    async () => ({ values: { country: 1 } }),
    async () => ({ values: { country: 'US' }, visibleFields: ['state', 'state'] }),
    async () => ({ values: { country: 'US' }, visibleFields: ['typo'] }),
  ]) {
    const port = createWebTutorialPort({ document, observeForm: observeForm as never });
    const result = await port.authorize(requestFor(click('步骤')));
    assert.equal(result.status, 'block');
  }
});

test('Web 条件字段观察抛错封锁且步骤内必填字段未齐不推进', async () => {
  const document = documentOf(`<ol>
    <li data-step-id="identity">填写 <label for="name">姓名</label> 为 {{name}}。<input id="name" name="name" required>
      <select id="country" name="country"></select>
      <label for="state">州</label> 为 {{state}}。<input id="state" name="state" required data-condition="country == US">
    </li><li data-step-id="save">点击 <button>保存</button>。</li>
  </ol>`);
  const throwing = createWebTutorialPort({
    document,
    inputs: { name: 'Ada', state: 'CA' },
    observeForm: async () => { throw new Error('observer failed'); },
  });
  assert.equal((await throwing.authorize(requestFor(type('姓名', 'Ada')))).status, 'block');

  const missing = createWebTutorialPort({
    document,
    inputs: { name: 'Ada' },
    observeForm: async () => ({ values: { country: 'US' } }),
  });
  const name = await missing.authorize(requestFor(type('姓名', 'Ada')));
  assert.equal(name.status, 'allow');
  assert.equal(await missing.acknowledge(name, { outcome: 'progress' }), true);
  assert.equal(missing.cursor, 0);
  const state = await missing.authorize(requestFor(type('州', 'CA')));
  assert.equal(state.status, 'block');
  assert.match(state.instruction, /missing input|缺少输入/i);
});

test('Web 条件字段同一占位符的无条件使用仍要求装配时绑定', () => {
  const document = documentOf(`<ol><li>填写 <label for="state">州</label> 为 {{state}}。<input id="state" name="state" required></li>
    <li>条件填写<select name="country"></select><input name="state" data-condition="country == US"></li></ol>`);
  assert.throws(() => createWebTutorialPort({ document }), /missing input 'state'/);
});

test('Web 条件字段分支隐藏后清除旧填写进度，重新激活须再次填写', async () => {
  const document = documentOf(`<ol><li>填写 <label for="name">姓名</label> 为 {{name}}。<input id="name" name="name" required>
    <label for="city">城市</label> 为 {{city}}。<input id="city" name="city" required>
    <select name="country"></select><label for="state">州</label> 为 {{state}}。<input id="state" name="state" required data-condition="country == US">
    <button>保存</button></li></ol>`);
  let country = 'US';
  const port = createWebTutorialPort({
    document,
    inputs: { name: 'Ada', city: 'LA', state: 'CA' },
    observeForm: async () => ({ values: { country } }),
  });
  for (const [label, text] of [['州', 'CA'], ['姓名', 'Ada']]) {
    const authorization = await port.authorize(requestFor(type(label, text)));
    assert.equal(authorization.status, 'allow');
    assert.equal(await port.acknowledge(authorization, { outcome: 'progress' }), true);
  }
  assert.equal(port.cursor, 0);
  country = 'CA';
  const name = await port.authorize(requestFor(type('姓名', 'Ada')));
  assert.equal(name.status, 'allow');
  assert.equal(await port.acknowledge(name, { outcome: 'progress' }), true);
  country = 'US';
  assert.equal((await port.authorize(requestFor(click('保存')))).status, 'block');
  const repeatedState = await port.authorize(requestFor(type('州', 'CA')));
  assert.equal(repeatedState.status, 'allow');
});

test('Web 条件字段保留缺失占位符且特殊字段名不读取对象原型', async () => {
  const document = documentOf(`<ol><li>填写 <label for="constructor">构造器</label> 为 {{constructor}}。<input id="constructor" name="constructor" required data-condition="country == CA">
    <select name="country"></select></li></ol>`);
  const port = createWebTutorialPort({ document, observeForm: async () => ({ values: { country: 'CA' } }) });
  assert.equal(port.steps[0]?.instruction.includes('{{constructor}}'), true);
  const result = await port.authorize(requestFor(type('构造器', 'Ada')));
  assert.equal(result.status, 'block');
  assert.match(result.instruction, /missing input/i);
});

test('Web 条件字段允许聚焦但阻止提前保存，并在分支和无条件字段可见性变化时重新裁决', async () => {
  const document = documentOf(`<ol>
    <li data-step-id="identity">填写 <label for="name">姓名</label> 为 {{name}}。<input id="name" name="name" required>
      <select id="country" name="country"></select>
      <label for="state">州</label> 为 {{state}}。<input id="state" name="state" required data-condition="country == US">
    </li><li data-step-id="save">点击 <button>保存</button>。</li>
  </ol>`);
  let country = 'US';
  let visibleFields = ['name', 'country', 'state'];
  const port = createWebTutorialPort({
    document,
    inputs: { name: 'Ada', state: 'CA' },
    observeForm: async () => ({ values: { country }, visibleFields }),
  });
  const focus = await port.authorize(requestFor(click('姓名')));
  assert.equal(focus.status, 'allow');
  assert.equal(await port.acknowledge(focus, { outcome: 'progress' }), true);
  assert.equal(port.cursor, 0);
  assert.equal((await port.authorize(requestFor(click('保存')))).status, 'block');
  visibleFields = ['country', 'state'];
  assert.equal((await port.authorize(requestFor(type('姓名', 'Ada')))).status, 'block');
  visibleFields = ['name', 'country'];
  country = 'CA';
  const name = await port.authorize(requestFor(type('姓名', 'Ada')));
  assert.equal(name.status, 'allow');
  assert.equal(await port.acknowledge(name, { outcome: 'progress' }), true);
  assert.equal(port.cursor, 1);
});

test('Web 条件表达式遵循优先级、三值短路与精确容量界', async () => {
  const document = documentOf(`<ol><li>填写 <label for="name">姓名</label> 为 {{name}}。<input id="name" name="name" required>
    <select id="country" name="country"></select><input id="state" name="state">
    <input id="optional" name="optional" data-condition="country == CA || country == US &amp;&amp; state == XX">
  </li></ol>`);
  const port = createWebTutorialPort({
    document,
    inputs: { name: 'Ada' },
    observeForm: async () => ({ values: { country: 'CA' } }),
  });
  const name = await port.authorize(requestFor(type('姓名', 'Ada')));
  assert.equal(name.status, 'allow');
  assert.equal(await port.acknowledge(name, { outcome: 'progress' }), true);
  assert.equal(port.cursor, 1);

  const name64 = 'f'.repeat(64);
  const comparisons = Array.from({ length: 16 }, () => 'country == CA').join(' && ');
  const atLimit = documentOf(`<ol><li>步骤<select name="country"></select><input name="${name64}" data-condition="${comparisons}"></li></ol>`);
  assert.equal(atLimit.steps[0]?.fields[1]?.name, name64);
  assert.throws(() => documentOf(`<ol><li>步骤<select name="country"></select><input name="f" data-condition="${comparisons} &amp;&amp; country == US"></li></ol>`), /token limit/i);
  assert.throws(() => documentOf(`<ol><li>步骤<select name="country"></select><input name="state" data-condition="country == 'CA\\'US'"></li></ol>`), /literal/i);
});

test('Web 条件字段异步观察期间拒绝并发授权', async () => {
  const document = documentOf('<ol><li>点击 <button>保存</button>。</li></ol>');
  let release: (() => void) | undefined;
  const blocked = new Promise<void>(resolve => { release = resolve; });
  let observations = 0;
  const port = createWebTutorialPort({
    document,
    observeForm: async () => {
      if (observations++ === 0) await blocked;
      return { values: {} };
    },
  });
  const first = port.authorize(requestFor(click('保存')));
  const second = await port.authorize(requestFor(click('保存')));
  assert.equal(second.status, 'block');
  release?.();
  assert.equal((await first).status, 'allow');
});

test('真实自主环跳过隐藏条件字段，并在可见分支填齐后才进入保存步', async () => {
  const document = documentOf(`<ol>
    <li data-step-id="identity">填写 <label for="name">姓名</label> 为 {{name}}。<input id="name" name="name" required>
      <select id="country" name="country"></select>
      <label for="state">州</label> 为 {{state}}。<input id="state" name="state" required data-condition="country == US">
    </li><li data-step-id="save">点击 <button>保存</button>。</li>
  </ol>`);
  const scenarios: Array<{ country: string; inputs: Record<string, string>; actions: StepRecord['action'][] }> = [
    { country: 'CA', inputs: { name: 'Ada' }, actions: [type('姓名', 'Ada'), click('保存')] },
    { country: 'US', inputs: { name: 'Ada', state: 'CA' }, actions: [type('州', 'CA'), type('姓名', 'Ada'), click('保存')] },
  ];
  for (const scenario of scenarios) {
    const port = createWebTutorialPort({
      document,
      inputs: scenario.inputs,
      observeForm: async () => ({ values: { country: scenario.country } }),
    });
    const actions = [...scenario.actions];
    const events: string[] = [];
    let index = 0;
    const deps = {
      perceive: async () => ({ takenAt: 1_000, width: 100, height: 100, dhash: 'abc', elements: [], textDigest: '', popups: [], focusedRegion: null, sceneLabel: 'test', degraded: [] }),
      policy: { decide: async () => ({ action: actions[index++], uncertain: false, degraded: false }) },
      execute: async () => { events.push('execute'); return { outcome: 'progress' as const }; },
      goal: new GoalStateMachine({ goal: '按指南更新表单', successCriteria: ['表单已更新'], maxSteps: 4, timeBudgetSec: 30 }),
      tutorialSteps: port,
      sleep: async () => {},
      now: () => 1_000,
    } as AutonomyDeps;
    const result = await runAutonomousLoop(deps, { maxSteps: 4 });
    assert.equal(port.cursor, 2);
    assert.equal(events.length, scenario.actions.length);
    assert.equal(result.phase, 'aborted', result.summary);
  }
});

test('Web 表单约束解析文本类型、长度、模式与数值/日期/时间边界', () => {
  const document = documentOf(`<ol><li>填写
    <input name="code" type="text" minlength="2" maxlength="8" pattern="[A-Z]{2}[0-9]{3}">
    <input name="email" type="email" required>
    <input name="amount" type="number" min="1" max="10" step="0.5">
    <input name="day" type="date" min="2020-01-01" max="2030-12-31" step="1">
    <input name="time" type="time" min="00:00" max="23:59" step="0.5">
    <textarea name="notes" minlength="1" maxlength="20"></textarea>
  </li></ol>`);
  const fields = document.steps[0]?.fields ?? [];
  assert.equal(fields[0]?.type, 'text');
  assert.equal(fields[0]?.minLength, 2);
  assert.equal(fields[0]?.maxLength, 8);
  assert.equal(fields[0]?.pattern, '[A-Z]{2}[0-9]{3}');
  assert.equal(fields[1]?.type, 'email');
  assert.equal(fields[2]?.min, '1');
  assert.equal(fields[2]?.max, '10');
  assert.equal(fields[2]?.step, '0.5');
  assert.equal(fields[3]?.type, 'date');
  assert.equal(fields[4]?.type, 'time');
  assert.equal(fields[5]?.type, 'textarea');
});

test('Web 表单约束拒绝不支持的控件、非法属性和有界模式语法', () => {
  const invalid = [
    '<select name="x" multiple><option value="a">A</option></select>',
    '<input name="x" type="email" min="1">',
    '<input name="x" minlength="-1">',
    '<input name="x" minlength="501">',
    '<input name="x" minlength="3" maxlength="2">',
    '<input name="x" pattern="">',
    '<input name="x" pattern="(?=a)">',
    '<input name="x" pattern="a|b">',
    '<input name="x" pattern="a{33}">',
    '<input name="x" pattern="[a">',
    '<input name="x" type="number" step="0">',
    '<input name="x" type="number" min="no">',
    '<input name="x" type="date" min="2023-02-29">',
    '<input name="x" type="time" max="24:00">',
    '<select name="x" min="1"></select>',
    '<textarea name="x" type="text"></textarea>',
    '<textarea name="x" pattern="a"></textarea>',
    '<input name="x" type="number" pattern="a">',
    '<input name="x" type="url" min="1">',
    '<input name="x" type="date" step="0">',
    '<input name="x" type="date" step="1.5">',
    '<input name="x" type="time" step="-1">',
    '<input name="x" type="number" min="2" max="1">',
    '<input name="x" pattern="(?<=a)">',
    '<input name="x" pattern="(a)\\1">',
    '<input name="x" pattern="\\p{L}">',
    '<input name="x" pattern="\\q">',
    '<input name="x" pattern="a**">',
    '<input name="x" pattern="a{2,1}">',
    '<input name="x" pattern="[[]">',
    '<input name="x" pattern="[]">',
    '<input name="x" pattern="()">',
    '<input name="x" pattern="(a">',
    '<input name="x" pattern="a)">',
  ];
  for (const control of invalid) {
    assert.throws(() => documentOf(`<ol><li>步骤${control}</li></ol>`), /constraint|pattern|type|attribute|select|options|radio/i, control);
  }
  assert.throws(() => documentOf(`<ol><li>步骤<input name="x" pattern="${'a'.repeat(257)}"></li></ol>`), /pattern/i);
  assert.throws(() => documentOf(`<ol><li>步骤<input name="x" pattern="${'a'.repeat(129)}"></li></ol>`), /token|pattern/i);
});

test('Web 表单约束在装配时拒绝无效精确输入并接受原生边界', () => {
  const cases: Array<{ control: string; value: string; valid: boolean }> = [
    { control: '<input name="email" type="email">', value: 'a@example.test', valid: true },
    { control: '<input name="email" type="email">', value: 'not-an-email', valid: false },
    { control: '<input name="code" minlength="2" maxlength="4">', value: 'AB', valid: true },
    { control: '<input name="code" minlength="2" maxlength="4">', value: 'A', valid: false },
    { control: '<input name="code" minlength="2" maxlength="4">', value: 'ABCDE', valid: false },
    { control: '<input name="code" pattern="^(AB){2}[0-9]{2}$">', value: 'ABAB12', valid: true },
    { control: '<input name="code" pattern="^(AB){2}[0-9]{2}$">', value: 'ABAB1', valid: false },
    { control: '<input name="code" pattern="^(ab)?c+d{2,3}$">', value: 'abcddd', valid: true },
    { control: '<input name="code" pattern="^(ab)?c+d{2,3}$">', value: 'cddd', valid: true },
    { control: '<input name="code" pattern="^(ab)?c+d{2,3}$">', value: 'cdddd', valid: false },
    { control: '<input name="code" pattern="^[^a-c]$">', value: 'X', valid: true },
    { control: '<input name="code" pattern="^[^a-c]$">', value: 'b', valid: false },
    { control: '<input name="code" pattern="^a\\.b$">', value: 'a.b', valid: true },
    { control: '<input name="code" pattern="^猫$">', value: '猫', valid: true },
    { control: '<input name="code" pattern="^.$">', value: '😀', valid: true },
    { control: '<input name="url" type="url">', value: 'https://example.test/a', valid: true },
    { control: '<input name="url" type="url">', value: 'example.test/a', valid: false },
    { control: '<input name="amount" type="number" min="1" max="10" step="0.5">', value: '1.5', valid: true },
    { control: '<input name="amount" type="number" min="0" step="0.1">', value: '0.3', valid: true },
    { control: '<input name="amount" type="number" min="0" step="0.1">', value: '0.31', valid: false },
    { control: '<input name="amount" type="number" min="1" max="10" step="1">', value: '1e1', valid: true },
    { control: '<input name="amount" type="number" min="1" max="10" step="0.5">', value: '1.2', valid: false },
    { control: '<input name="amount" type="number" min="1" max="10" step="0.5">', value: '10.5', valid: false },
    { control: '<input name="day" type="date" min="2020-01-01" max="2030-12-31">', value: '2024-02-29', valid: true },
    { control: '<input name="day" type="date" min="2020-01-01" step="2">', value: '2020-01-03', valid: true },
    { control: '<input name="day" type="date" min="2020-01-01" step="2">', value: '2020-01-02', valid: false },
    { control: '<input name="day" type="date" min="2020-01-01" max="2030-12-31">', value: '2023-02-29', valid: false },
    { control: '<input name="time" type="time" min="00:00" max="23:59" step="0.5">', value: '23:59:00.5', valid: false },
    { control: '<input name="time" type="time" min="00:00" max="23:59" step="0.5">', value: '00:00:00.5', valid: true },
    { control: '<input name="time" type="time" min="00:01" step="0.5">', value: '00:01:00.5', valid: true },
  ];
  for (const entry of cases) {
    const name = /name="([^"]+)"/.exec(entry.control)?.[1] ?? 'field';
    const document = documentOf(`<ol><li>填写 {{${name}}}${entry.control}</li></ol>`);
    if (entry.valid) assert.doesNotThrow(() => createWebTutorialPort({ document, inputs: { [name]: entry.value } }), entry.control);
    else assert.throws(() => createWebTutorialPort({ document, inputs: { [name]: entry.value } }), /constraint|invalid/i, entry.control);
  }
});

test('Web 表单约束活跃条件分支缺少占位输入时封锁保存', async () => {
  const document = documentOf(`<ol><li>选择国家并填写州 {{state}}。
    <select name="country"></select><input name="state" data-condition="country == US"><button>保存</button>
  </li></ol>`);
  const port = createWebTutorialPort({ document, observeForm: async () => ({ values: { country: 'US' } }) });
  const result = await port.authorize(requestFor(click('保存')));
  assert.equal(result.status, 'block');
  assert.match(result.instruction, /missing input|缺少输入/i);
  assert.equal(port.cursor, 0);
});

test('Web 表单约束消费宿主无效快照并阻止未修复字段推进', async () => {
  const document = documentOf(`<ol><li>填写 <label for="name">姓名</label> {{name}} 和 <label for="city">城市</label> {{city}}。
    <input id="name" name="name" required><input id="city" name="city" required><button>保存</button>
  </li></ol>`);
  let invalidFields: string[] = [];
  const port = createWebTutorialPort({
    document,
    inputs: { name: 'Ada', city: 'LA' },
    observeForm: async () => ({ values: {}, invalidFields }),
  });
  const name = await port.authorize(requestFor(type('姓名', 'Ada')));
  assert.equal(name.status, 'allow');
  assert.equal(await port.acknowledge(name, { outcome: 'progress' }), true);
  invalidFields = ['name'];
  assert.equal((await port.authorize(requestFor(type('姓名', 'Ada')))).status, 'block');
  const city = await port.authorize(requestFor(type('城市', 'LA')));
  assert.equal(city.status, 'allow');
  assert.equal(await port.acknowledge(city, { outcome: 'progress' }), true);
  assert.equal(port.cursor, 0);
  const blockedSave = await port.authorize(requestFor(click('保存')));
  assert.equal(blockedSave.status, 'block');
  assert.match(blockedSave.instruction, /无效|invalid|constraint/i);
  invalidFields = [];
  assert.equal((await port.authorize(requestFor(click('保存')))).status, 'allow');
});

test('Web 表单约束拒绝畸形宿主无效字段列表', async () => {
  const document = documentOf('<ol><li>点击 <button>保存</button>。</li></ol>');
  for (const invalidFields of [['name', 'name'], ['typo'], [1], 'name']) {
    const port = createWebTutorialPort({ document, observeForm: async () => ({ values: {}, invalidFields }) as never });
    assert.equal((await port.authorize(requestFor(click('保存')))).status, 'block');
  }
});

test('Web 表单约束只裁决活跃字段的实时值并允许聚焦修复', async () => {
  const document = documentOf(`<ol><li>选择国家并填写 {{state}} 后保存。
    <select name="country"></select><input name="state" type="email" data-condition="country == US"><button>保存</button>
  </li></ol>`);
  let country = 'CA';
  const port = createWebTutorialPort({
    document,
    inputs: { state: 'good@example.test' },
    observeForm: async () => ({ values: { country, state: 'bad' } }),
  });
  const allowed = await port.authorize(requestFor(click('保存')));
  assert.equal(allowed.status, 'allow');
  assert.equal(await port.acknowledge(allowed, { outcome: 'no_effect' }), true);
  country = 'US';
  assert.equal((await port.authorize(requestFor(click('保存')))).status, 'block');
  const repair = await port.authorize(requestFor(type('state', 'good@example.test')));
  assert.equal(repair.status, 'allow', repair.instruction);
  assert.equal(await port.acknowledge(repair, { outcome: 'progress' }), true);
  assert.equal(port.cursor, 1);
  assert.equal((await port.authorize(requestFor(click('保存')))).status, 'block');
});

test('Web 表单约束在运行时消费模式与宿主活跃无效域', async () => {
  const patterned = documentOf('<ol><li>保存<input name="code" pattern="^\\d{2}-\\w{2}\\s$"><button>保存</button></li></ol>');
  let value = '12-A_!';
  const runtime = createWebTutorialPort({ document: patterned, observeForm: async () => ({ values: { code: value } }) });
  assert.equal((await runtime.authorize(requestFor(click('保存')))).status, 'block');
  value = '12-A_ ';
  const valid = await runtime.authorize(requestFor(click('保存')));
  assert.equal(valid.status, 'allow');
  assert.equal(await runtime.acknowledge(valid, { outcome: 'no_effect' }), true);
  value = '12-A_\n';
  assert.equal((await runtime.authorize(requestFor(click('保存')))).status, 'block');

  const conditional = documentOf(`<ol><li>选择国家并保存。
    <select name="country"></select><input name="state" type="email" data-condition="country == US"><button>保存</button>
  </li></ol>`);
  let country = 'CA';
  const host = createWebTutorialPort({
    document: conditional,
    observeForm: async () => ({ values: { country }, invalidFields: ['state'] }),
  });
  assert.equal((await host.authorize(requestFor(click('保存')))).status, 'allow');
  country = 'US';
  assert.equal((await host.authorize(requestFor(click('保存')))).status, 'block');
});

test('Web 表单约束拒绝空步骤文档与畸形结算结果且不吞掉待结算授权', async () => {
  const empty = { ...documentOf('<ol><li>点击 <button>保存</button>。</li></ol>'), steps: [] };
  assert.throws(() => createWebTutorialPort({ document: empty }), /steps are invalid/);

  const port = createWebTutorialPort({ document: documentOf('<ol><li>点击 <button>保存</button>。</li></ol>') });
  const authorization = await port.authorize(requestFor(click('保存')));
  assert.equal(await port.acknowledge(authorization, { outcome: 'unknown' } as never), false);
  assert.equal(port.cursor, 0);
  assert.equal((await port.authorize(requestFor(click('保存')))).status, 'block');
  assert.equal(await port.acknowledge(authorization, { outcome: 'progress' }), true);
  assert.equal(port.cursor, 1);
});

function choose(label: string, value: string, checked?: boolean): StepRecord['action'] {
  return {
    ...click(label),
    payload: { value, ...(checked === undefined ? {} : { checked }) },
    rationale: `设置 ${label}`,
    expectedEffect: '选择已更新',
  };
}

test('Web 选择控件解析精确选项与 radio 组，并拒绝歧义元数据', () => {
  const document = documentOf(`<ol><li>选择 <label for="plan">方案</label> {{plan}}。
    <select id="plan" name="plan" required><option value="us">美国</option><option value="ca">加拿大</option><option>英国</option></select>
    <input id="email-opt" type="checkbox" name="email_opt" value="yes" aria-label="邮件通知">
    <input type="radio" name="tier" value="basic" aria-label="级别"><input type="radio" name="tier" value="pro" aria-label="级别">
  </li></ol>`);
  const fields = document.steps[0]?.fields ?? [];
  assert.equal(fields[0]?.type, 'select');
  assert.deepEqual(fields[0]?.options, ['us', 'ca', '英国']);
  assert.equal(fields[1]?.type, 'checkbox');
  assert.deepEqual(fields[1]?.options, ['yes']);
  assert.equal(fields[2]?.type, 'radio');
  assert.equal(fields[2]?.label, '级别');
  assert.deepEqual(fields[2]?.options, ['basic', 'pro']);
  assert.equal(fields.length, 3);
  for (const control of [
    '<select name="x" multiple><option value="a">A</option></select>',
    '<select name="x"><option value="">Empty</option><option value="a">A</option></select>',
    '<select name="x"><option value="a">A</option><option value="a">B</option></select>',
    '<input type="radio" name="x" value="a" data-condition="y == 1"><input type="radio" name="x" value="b">',
    '<input type="radio" name="x" value="a"><input type="checkbox" name="x" value="b">',
  ]) {
    assert.throws(() => documentOf(`<ol><li>步骤${control}</li></ol>`), /select|radio|duplicate|condition|options/i);
  }
});

test('Web select 选择要求精确字段和选项载荷，聚焦不冒充完成', async () => {
  const document = documentOf('<ol><li>选择 <label for="country">国家</label> {{country}}。<select id="country" name="country" required><option value="US">美国</option><option value="CA">加拿大</option></select><button>保存</button></li><li>完成<button>结束</button></li></ol>');
  const port = createWebTutorialPort({ document, inputs: { country: 'US' } });
  assert.equal((await port.authorize(requestFor(choose('国家', 'us')))).status, 'block');
  assert.equal((await port.authorize(requestFor(choose('国家', 'US', true)))).status, 'block');
  assert.equal((await port.authorize(requestFor(choose('加拿大', 'CA')))).status, 'block');
  const focus = await port.authorize(requestFor(click('国家')));
  assert.equal(focus.status, 'allow');
  assert.equal(await port.acknowledge(focus, { outcome: 'progress' }), true);
  assert.equal(port.cursor, 0);
  assert.equal((await port.authorize(requestFor(click('保存')))).status, 'block');
  const selected = await port.authorize(requestFor(choose('country', 'US')));
  assert.equal(selected.status, 'allow');
  assert.equal(await port.acknowledge(selected, { outcome: 'progress' }), true);
  assert.equal(port.cursor, 1);
});

test('Web checkbox 以精确选项勾选或取消，no_effect 不结算且必填不可取消', async () => {
  const document = documentOf('<ol><li><label for="notice">通知</label><input id="notice" type="checkbox" name="notice" value="yes" required> {{notice}}<button>保存</button></li><li>完成</li></ol>');
  const port = createWebTutorialPort({ document, inputs: { notice: 'yes' } });
  assert.equal((await port.authorize(requestFor(choose('通知', 'yes', false)))).status, 'block');
  assert.equal((await port.authorize(requestFor(choose('通知', 'yes')))).status, 'block');
  const check = await port.authorize(requestFor(choose('通知', 'yes', true)));
  assert.equal(check.status, 'allow');
  assert.equal(await port.acknowledge(check, { outcome: 'no_effect' }), true);
  assert.equal((await port.authorize(requestFor(click('保存')))).status, 'block');
  const retry = await port.authorize(requestFor(choose('通知', 'yes', true)));
  assert.equal(retry.status, 'allow');
  assert.equal(await port.acknowledge(retry, { outcome: 'progress' }), true);
  assert.equal(port.cursor, 1);

  const optional = createWebTutorialPort({ document: documentOf('<ol><li><input type="checkbox" name="notice" value="yes" aria-label="通知"> {{notice}}<input name="name" required aria-label="姓名"> {{name}}<button>保存</button></li><li>完成</li></ol>'), inputs: { notice: '', name: 'Ada' } });
  const uncheck = await optional.authorize(requestFor(choose('通知', 'yes', false)));
  assert.equal(uncheck.status, 'allow');
  assert.equal(await optional.acknowledge(uncheck, { outcome: 'progress' }), true);
  assert.equal(optional.cursor, 0);
  const recheck = await optional.authorize(requestFor(choose('通知', 'yes', true)));
  assert.equal(recheck.status, 'allow');
  assert.equal(await optional.acknowledge(recheck, { outcome: 'progress' }), true);
  assert.equal(optional.cursor, 0);
});

test('Web radio 同名控件归组且只授权一个精确导出值', async () => {
  const document = documentOf('<ol><li><input type="radio" name="tier" value="basic" required aria-label="级别"><input type="radio" name="tier" value="pro" aria-label="级别"> {{tier}}<button>保存</button></li><li>完成</li></ol>');
  const port = createWebTutorialPort({ document, inputs: { tier: 'pro' } });
  assert.equal((await port.authorize(requestFor(choose('级别', 'PRO', true)))).status, 'block');
  assert.equal((await port.authorize(requestFor(choose('级别', 'pro', false)))).status, 'block');
  const selected = await port.authorize(requestFor(choose('tier', 'pro', true)));
  assert.equal(selected.status, 'allow');
  assert.equal(await port.acknowledge(selected, { outcome: 'progress' }), true);
  assert.equal(port.cursor, 1);
  assert.throws(() => createWebTutorialPort({ document, inputs: { tier: 'unknown' } }), /options|constraint/i);
});

test('Web 选择控件消费宿主无效域且未知观察选项拒绝保存', async () => {
  const document = documentOf('<ol><li><select name="country" required><option value="US">美国</option></select> {{country}}<input type="checkbox" name="consent" value="yes" required aria-label="同意"> {{consent}}<button>保存</button></li><li>完成</li></ol>');
  let invalidFields: string[] = ['country'];
  let values: Record<string, string> = { country: 'US', consent: 'yes' };
  const port = createWebTutorialPort({ document, inputs: { country: 'US', consent: 'yes' }, observeForm: async () => ({ values, invalidFields }) });
  assert.equal((await port.authorize(requestFor(choose('country', 'US')))).status, 'block');
  invalidFields = [];
  const country = await port.authorize(requestFor(choose('country', 'US')));
  assert.equal(country.status, 'allow');
  assert.equal(await port.acknowledge(country, { outcome: 'progress' }), true);
  assert.equal(port.cursor, 0);
  invalidFields = ['consent'];
  assert.equal((await port.authorize(requestFor(choose('同意', 'yes', true)))).status, 'block');
  invalidFields = [];
  const consent = await port.authorize(requestFor(choose('同意', 'yes', true)));
  assert.equal(consent.status, 'allow');
  assert.equal(await port.acknowledge(consent, { outcome: 'progress' }), true);
  assert.equal(port.cursor, 1);

  values = { country: 'XX', consent: 'yes' };
  const invalid = createWebTutorialPort({ document, inputs: { country: 'US', consent: 'yes' }, observeForm: async () => ({ values }) });
  assert.equal((await invalid.authorize(requestFor(click('保存')))).status, 'block');
});

test('Web select 结算后重新观察条件，不跳过新激活的必填字段', async () => {
  const document = documentOf('<ol><li><select name="country" required><option value="US">美国</option><option value="CA">加拿大</option></select> {{country}}<input name="state" required data-condition="country == US"> {{state}}<button>保存</button></li><li>完成</li></ol>');
  const port = createWebTutorialPort({ document, inputs: { country: 'US', state: 'CA' }, observeForm: async () => ({ values: { country: 'CA' } }) });
  const selected = await port.authorize(requestFor(choose('country', 'US')));
  assert.equal(selected.status, 'allow');
  assert.equal(await port.acknowledge(selected, { outcome: 'progress' }), true);
  assert.equal(port.cursor, 0);
  assert.equal((await port.authorize(requestFor(click('保存')))).status, 'block');
  const state = await port.authorize(requestFor(type('state', 'CA')));
  assert.equal(state.status, 'allow');
  assert.equal(await port.acknowledge(state, { outcome: 'progress' }), true);
  assert.equal(port.cursor, 1);
});

test('Web 选择结算重观察期间拒绝并发授权且观察失败不推进', async () => {
  const document = documentOf('<ol><li><select name="country" required><option value="US">美国</option></select> {{country}}</li><li>完成</li></ol>');
  let release: (() => void) | undefined;
  const blocked = new Promise<void>(resolve => { release = resolve; });
  let observations = 0;
  const port = createWebTutorialPort({
    document,
    inputs: { country: 'US' },
    observeForm: async () => {
      if (observations++ === 0) return { values: { country: 'US' } };
      await blocked;
      return { values: { country: 'US' } };
    },
  });
  const selected = await port.authorize(requestFor(choose('country', 'US')));
  assert.equal(selected.status, 'allow');
  const settlement = port.acknowledge(selected, { outcome: 'progress' });
  assert.equal((await port.authorize(requestFor(click('country')))).status, 'block');
  release?.();
  assert.equal(await settlement, true);
  assert.equal(port.cursor, 1);

  let failSettlement = false;
  const failing = createWebTutorialPort({
    document,
    inputs: { country: 'US' },
    observeForm: async () => {
      if (failSettlement) throw new Error('stale');
      return { values: { country: 'US' } };
    },
  });
  const authorized = await failing.authorize(requestFor(choose('country', 'US')));
  assert.equal(authorized.status, 'allow');
  failSettlement = true;
  assert.equal(await failing.acknowledge(authorized, { outcome: 'progress' }), false);
  assert.equal(failing.cursor, 0);
});

test('根入口公开 Web 教程解析、装载与游标生产 API', async () => {
  const publicApi = await import('../src/index.ts');
  assert.equal(typeof publicApi.parseWebTutorialHtml, 'function');
  assert.equal(typeof publicApi.loadWebTutorial, 'function');
  assert.equal(typeof publicApi.createWebTutorialPort, 'function');
});

test('真实自主环消费 Web 教程端口并在两步成功后封锁完成游标', async () => {
  const port = createWebTutorialPort({
    document: documentOf('<ol><li>点击 <button>下一步</button></li><li>点击 <button>完成</button></li></ol>'),
  });
  const actions = [click('下一步'), click('完成')];
  const events: string[] = [];
  let index = 0;
  const deps = {
    perceive: async () => ({ takenAt: 1_000, width: 100, height: 100, dhash: 'abc', elements: [], textDigest: '', popups: [], focusedRegion: null, sceneLabel: 'test', degraded: [] }),
    policy: { decide: async () => ({ action: actions[index++], uncertain: false, degraded: false }) },
    execute: async () => { events.push('execute'); return { outcome: 'progress' as const }; },
    goal: new GoalStateMachine({ goal: '按指南更新表单', successCriteria: ['表单已更新'], maxSteps: 3, timeBudgetSec: 30 }),
    tutorialSteps: port,
    sleep: async () => {},
    now: () => 1_000,
  } as AutonomyDeps;
  const result = await runAutonomousLoop(deps, { maxSteps: 3 });
  assert.equal(port.cursor, 2);
  assert.equal(events.length, 2);
  assert.equal(result.phase, 'aborted', result.summary);
});

test('D-G205: Web 教程为当前选择字段提议唯一可见目标的精确 choice', async () => {
  const document = documentOf(`<ol><li>设置
    <label for="state">州</label> {{state}}<select id="state" name="state" required><option value="CA">加州</option><option value="NY">纽约</option></select>
    <label for="news">订阅</label> {{news}}<input id="news" name="news" type="checkbox" value="yes" required>
    <label for="plan">方案</label> {{plan}}<input id="plan" name="plan" type="radio" value="pro" required>
  </li></ol>`);
  const values: Record<string, string> = { state: 'NY', news: '', plan: '' };
  const port = createWebTutorialPort({
    document,
    inputs: { state: 'CA', news: 'yes', plan: 'pro' },
    observeForm: async () => ({ values, visibleFields: ['state', 'news', 'plan'] }),
  });
  const element = (label: string, x: number) => ({
    label, role: 'input', bbox: { x0: x, y0: 10, x1: x + 40, y1: 30 },
    center: { x: x + 20, y: 20 }, confidence: 1, source: 'local' as const, interactive: true,
  });
  const snapshot = {
    takenAt: 1_000, width: 300, height: 100, dhash: 'abc',
    elements: [element('州', 10), element('订阅', 100), element('方案', 200)],
    textDigest: '', popups: [], focusedRegion: null, sceneLabel: 'test', degraded: [],
  };
  const state = await port.proposeChoice?.(snapshot);
  assert.deepEqual(state && { label: state.label, value: state.value, ...(Object.hasOwn(state, 'checked') ? { checked: state.checked } : {}) }, { label: '州', value: 'CA' });
  assert.equal(state?.target.center.x, 30);
  const stateAuth = await port.authorize(requestFor({
    ...click('州'), target: { ...state!.target, label: state!.label }, payload: { value: state!.value },
  }));
  assert.equal(stateAuth.status, 'allow');
  assert.equal(await port.acknowledge(stateAuth, { outcome: 'no_effect' }), true);
  assert.equal(port.cursor, 0);
  assert.equal((await port.proposeChoice?.(snapshot))?.label, '州');
  const retry = await port.authorize(requestFor({
    ...click('州'), target: { ...state!.target, label: state!.label }, payload: { value: state!.value },
  }));
  assert.equal(await port.acknowledge(retry, { outcome: 'progress' }), true);
  values.state = 'CA';
  const news = await port.proposeChoice?.(snapshot);
  assert.deepEqual(news && { label: news.label, value: news.value, checked: news.checked }, { label: '订阅', value: 'yes', checked: true });
  const newsAuth = await port.authorize(requestFor({
    ...click('订阅'), target: { ...news!.target, label: news!.label }, payload: { value: news!.value, checked: news!.checked },
  }));
  assert.equal(await port.acknowledge(newsAuth, { outcome: 'progress' }), true);
  values.news = 'yes';
  const plan = await port.proposeChoice?.(snapshot);
  assert.deepEqual(plan && { label: plan.label, value: plan.value, checked: plan.checked }, { label: '方案', value: 'pro', checked: true });
});

test('D-G205: 同标签静态文本不得遮蔽唯一可交互选择控件', async () => {
  const document = documentOf('<ol><li>选择 <label for="state">STATE</label> {{state}}<select id="state" name="state" required><option value="CA">CA</option></select></li></ol>');
  const port = createWebTutorialPort({
    document,
    inputs: { state: 'CA' },
    observeForm: async () => ({ values: { state: '' }, visibleFields: ['state'], invalidFields: [] }),
  });
  const control = { label: 'STATE', role: 'select', bbox: { x0: 40, y0: 40, x1: 120, y1: 70 }, center: { x: 80, y: 55 }, confidence: 0.98, source: 'local' as const, interactive: true };
  const staticText = { label: 'STATE', role: 'unknown', bbox: { x0: 10, y0: 10, x1: 35, y1: 25 }, center: { x: 22, y: 17 }, confidence: 0.8, source: 'local' as const, interactive: null };
  const snapshot = { takenAt: 1_000, width: 200, height: 100, dhash: 'abc', elements: [staticText, control], textDigest: '', popups: [], focusedRegion: null, sceneLabel: 'test', degraded: [] };
  const proposal = await port.proposeChoice?.(snapshot);
  assert.equal(proposal?.label, 'state');
  assert.equal(proposal?.value, 'CA');
  assert.deepEqual(proposal?.target.center, { x: 80, y: 55 });
});

test('D-G206: Web 教程 file 字段提议宿主绑定 filePath 并拒绝其他路径', async () => {
  const filePath = resolve('bench/evidence/autonomy-edge-file-upload-e2e/proof.txt');
  const document = documentOf('<ol><li>上传 <label for="document">文档</label> {{document}}<input id="document" name="document" type="file" aria-required="true"></li></ol>');
  const observeForm = async () => ({ values: { document: '' }, visibleFields: ['document'], invalidFields: [] });
  const port = createWebTutorialPort({ document, inputs: { document: filePath }, observeForm });
  const target = { label: '文档', role: 'input', bbox: { x0: 10, y0: 10, x1: 50, y1: 30 }, center: { x: 30, y: 20 }, confidence: 0.98, source: 'local' as const, interactive: true };
  const snapshot = { takenAt: 1_000, width: 100, height: 100, dhash: 'abc', elements: [target], textDigest: '', popups: [], focusedRegion: null, sceneLabel: 'test', degraded: [] };
  const proposal = await port.proposeChoice?.(snapshot);
  assert.equal(proposal?.label, '文档');
  assert.equal(proposal?.filePath, filePath);
  assert.equal(proposal?.value, undefined);
  const allowed = await port.authorize(requestFor({ ...click('文档'), payload: { filePath } }));
  assert.equal(allowed.status, 'allow');
  assert.equal(await port.acknowledge(allowed, { outcome: 'progress' }), true);
  assert.equal(port.cursor, 1);

  const other = createWebTutorialPort({ document, inputs: { document: filePath }, observeForm });
  const blocked = await other.authorize(requestFor({ ...click('文档'), payload: { filePath: resolve('bench/other.txt') } }));
  assert.equal(blocked.status, 'block');
  assert.throws(() => documentOf('<ol><li>上传<input type="file" name="document" multiple></li></ol>'), /multiple/);
  assert.throws(() => createWebTutorialPort({ document, inputs: { document: 'relative.txt' } }), /invalid/);
});

test('D-G205: choice 提议在弹窗、隐藏、歧义、无效或观察失败时不覆盖策略', async () => {
  const document = documentOf('<ol><li>选择 <label for="state">州</label> {{state}}<select id="state" name="state" required><option value="CA">加州</option></select></li></ol>');
  const target = { label: '州', role: 'select', bbox: { x0: 10, y0: 10, x1: 50, y1: 30 }, center: { x: 30, y: 20 }, confidence: 1, source: 'local' as const, interactive: true };
  const snapshot = { takenAt: 1_000, width: 100, height: 100, dhash: 'abc', elements: [target], textDigest: '', popups: [] as string[], focusedRegion: null, sceneLabel: 'test', degraded: [] as string[] };
  for (const options of [
    { visibleFields: ['state'], elements: [target], popups: ['对话框'] },
    { visibleFields: [], elements: [target], popups: [] },
    { visibleFields: ['state'], elements: [target, target], popups: [] },
    { visibleFields: ['state'], elements: [target], popups: [], invalidFields: ['state'] },
  ]) {
    const port = createWebTutorialPort({
      document, inputs: { state: 'CA' },
      observeForm: async () => ({ values: {}, visibleFields: options.visibleFields, invalidFields: options.invalidFields }),
    });
    assert.equal(await port.proposeChoice?.({ ...snapshot, elements: options.elements, popups: options.popups }), null);
  }
  const throwing = createWebTutorialPort({
    document, inputs: { state: 'CA' }, observeForm: async () => { throw new Error('offline'); },
  });
  assert.equal(await throwing.proposeChoice?.(snapshot), null);
});

test('D-G205: 生产铸栈保留教程选择端口与宿主 DOM 驱动', async () => {
  const port = createWebTutorialPort({
    document: documentOf('<ol><li>设置 <label for="state">州</label> {{state}}<select id="state" name="state" required><option value="CA">加州</option></select></li></ol>'),
    inputs: { state: 'CA' },
    observeForm: async () => ({ values: { state: '' }, visibleFields: ['state'], invalidFields: [] }),
  });
  const webBrowserChoice: NonNullable<RuntimeDeps['webBrowserChoice']> = {
    setChoice: async choice => ({ name: 'state', type: 'select', value: choice.value, validityValid: true, ariaInvalid: false }),
  };
  const deps: RuntimeDeps = {
    capture: async () => { throw new Error('choice must not capture pixels'); },
    preDispatchFrameHash: async () => 'abc',
    webBrowserChoice,
    webBrowserChoiceTimeoutMs: 25,
    tutorialSteps: port,
    tutorialGateTimeoutMs: 40,
  };
  const config = {
    enableEpistemicGate: false,
    enableSelfModel: false,
    enableProphecy: false,
    autonomyW1FrameGate: false,
  } as Parameters<typeof buildAutonomyStack>[0];
  const stack = buildAutonomyStack(config, deps);
  assert.equal(stack.tutorialSteps, port);
  assert.equal(stack.tutorialGateTimeoutMs, 40);
  assert.equal(deps.webBrowserChoice, webBrowserChoice);
  assert.equal(deps.webBrowserChoiceTimeoutMs, 25);
  const execute = createExecute({ ...deps, spec: { goal: '按指南更新表单', successCriteria: ['表单已更新'] } });
  const outcome = await execute({
    kind: 'click',
    target: { label: '州', bbox: { x0: 10, y0: 10, x1: 50, y1: 30 }, center: { x: 30, y: 20 } },
    payload: { value: 'CA' },
    rationale: '按 Web 教程精确设置选择字段 州',
    expectedEffect: '浏览器 DOM 选择值已复核',
    utility: 0.9,
    riskTier: 'benign',
  });
  assert.equal(outcome.outcome, 'progress');
});

test('D-G206: 自主环将教程 filePath 提议转为 CDP 文件动作并在 runtime 复核后结算', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-web-file-'));
  const filePath = join(dir, 'proof.txt');
  writeFileSync(filePath, 'proof', 'utf8');
  try {
    const document = documentOf('<ol><li>上传 <label for="document">文档</label> {{document}}<input id="document" name="document" type="file" aria-required="true"></li></ol>');
    const values: Record<string, string> = { document: '' };
    const port = createWebTutorialPort({
      document,
      inputs: { document: filePath },
      observeForm: async () => ({ values, visibleFields: ['document'], invalidFields: [] }),
    });
    const calls: Array<{ label: string; filePath: string }> = [];
    const runtime: RuntimeDeps = {
      capture: async () => { throw new Error('file upload must not capture pixels'); },
      imageSize: async () => ({ width: 300, height: 100 }),
      dhashOf: async () => null,
      readWords: async () => [],
      groundVlm: async () => [],
      now: () => 1_000,
      sleep: async () => undefined,
      webBrowserChoice: {
        setChoice: async () => { throw new Error('choice must not be called'); },
        setFileInput: async input => {
          calls.push(input);
          values.document = input.filePath;
          return {
            name: 'document', type: 'file', fileName: basename(input.filePath), size: statSync(input.filePath).size,
            validityValid: true, ariaInvalid: false,
          };
        },
      },
    };
    const element = {
      label: '文档', role: 'input', bbox: { x0: 10, y0: 10, x1: 50, y1: 30 },
      center: { x: 30, y: 20 }, confidence: 1, source: 'local' as const, interactive: true,
    };
    const directProposal = await port.proposeChoice?.({
      takenAt: 1_000, width: 300, height: 100, dhash: 'abc', elements: [element],
      textDigest: '', popups: [], focusedRegion: null, sceneLabel: 'test', degraded: [],
    });
    assert.equal(directProposal?.filePath, filePath);
    let policyCalls = 0;
    const result = await runAutonomousLoop({
      perceive: async () => ({
        takenAt: 1_000, width: 300, height: 100, dhash: 'abc', elements: [element],
        textDigest: '', popups: [], focusedRegion: null, sceneLabel: 'test', degraded: [],
      }),
      policy: { decide: async () => { policyCalls++; throw new Error('file upload should be produced by tutorial'); } },
      execute: createExecute({ ...runtime, tutorialSteps: port, spec: { goal: '按指南更新表单', successCriteria: ['表单已更新'] } }),
      goal: new GoalStateMachine({ goal: '按指南更新表单', successCriteria: ['表单已更新'], maxSteps: 1, timeBudgetSec: 30 }),
      tutorialSteps: port,
      sleep: async () => undefined,
      now: () => 1_000,
    } as AutonomyDeps, { maxSteps: 1 });
    assert.equal(policyCalls, 0, JSON.stringify(result.trajectory));
    assert.deepEqual(calls, [{ label: '文档', filePath }]);
    assert.equal(port.cursor, 1);
    assert.equal(result.trajectory.length, 1);
    assert.equal(result.trajectory[0]?.outcome, 'progress');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('D-G205: 自主环生产 choice 并经真实 runtime 复核后才结算教程', async () => {
  const document = documentOf(`<ol><li>设置
    <label for="state">州</label> {{state}}<select id="state" name="state" required><option value="CA">加州</option></select>
    <label for="news">订阅</label> {{news}}<input id="news" name="news" type="checkbox" value="yes" required>
    <label for="plan">方案</label> {{plan}}<input id="plan" name="plan" type="radio" value="pro" required>
  </li></ol>`);
  const values: Record<string, string> = { state: '', news: '', plan: '' };
  const port = createWebTutorialPort({
    document, inputs: { state: 'CA', news: 'yes', plan: 'pro' },
    observeForm: async () => ({ values, visibleFields: ['state', 'news', 'plan'] }),
  });
  const calls: Array<{ label: string; value: string; checked?: boolean }> = [];
  const runtime: RuntimeDeps = {
    capture: async () => { throw new Error('choice must not capture pixels'); },
    imageSize: async () => ({ width: 300, height: 100 }),
    dhashOf: async () => null,
    readWords: async () => [],
    groundVlm: async () => [],
    now: () => 1_000,
    sleep: async () => undefined,
    webBrowserChoice: { setChoice: async choice => {
      calls.push(choice);
      const name = choice.label === '州' ? 'state' : choice.label === '订阅' ? 'news' : 'plan';
      const type = name === 'state' ? 'select' : name === 'news' ? 'checkbox' : 'radio';
      values[name] = type !== 'select' && !choice.checked ? '' : choice.value;
      return {
        name, type, value: values[name], validityValid: true, ariaInvalid: false,
        ...(type === 'select' ? {} : { checked: choice.checked }),
      } as Awaited<ReturnType<NonNullable<RuntimeDeps['webBrowserChoice']>['setChoice']>>;
    } },
  };
  const element = (label: string, x: number) => ({
    label, role: 'input', bbox: { x0: x, y0: 10, x1: x + 40, y1: 30 },
    center: { x: x + 20, y: 20 }, confidence: 1, source: 'local' as const, interactive: true,
  });
  let policyCalls = 0;
  const result = await runAutonomousLoop({
    perceive: async () => ({
      takenAt: 1_000, width: 300, height: 100, dhash: 'abc',
      elements: [element('州', 10), element('订阅', 100), element('方案', 200)],
      textDigest: '', popups: [], focusedRegion: null, sceneLabel: 'test', degraded: [],
    }),
    policy: { decide: async () => { policyCalls++; throw new Error('choice should be produced by tutorial'); } },
    execute: createExecute({ ...runtime, spec: { goal: '按指南更新表单', successCriteria: ['表单已更新'] } }),
    goal: new GoalStateMachine({ goal: '按指南更新表单', successCriteria: ['表单已更新'], maxSteps: 3, timeBudgetSec: 30 }),
    tutorialSteps: port,
    sleep: async () => undefined,
    now: () => 1_000,
  } as AutonomyDeps, { maxSteps: 3 });
  assert.equal(policyCalls, 0);
  assert.deepEqual(calls, [
    { label: '州', value: 'CA' },
    { label: '订阅', value: 'yes', checked: true },
    { label: '方案', value: 'pro', checked: true },
  ]);
  assert.equal(port.cursor, 1);
  assert.equal(result.trajectory.length, 3);
  assert.ok(result.trajectory.every(step => step.outcome === 'progress'));
});
