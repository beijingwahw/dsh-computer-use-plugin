import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import {
  createExecute, GoalStateMachine, PilotStore,
  type PolicyAction, type RuntimeDeps, type WebBrowserChoiceResult,
} from '../src/autonomy/index.ts';
import type { Config } from '../src/config.ts';
import { system } from '../src/system.ts';
import { runPilotLoop } from '../src/tools/autonomousRun.ts';

function clickAction(label: string, payload?: Record<string, unknown>): PolicyAction {
  return {
    kind: 'click',
    target: {
      bbox: { x0: 10, y0: 20, x1: 110, y1: 60 },
      center: { x: 60, y: 40 },
      label,
    },
    ...(payload === undefined ? {} : { payload }),
    rationale: `设置 ${label}`,
    expectedEffect: '选择已生效',
    utility: 0.9,
    riskTier: 'benign',
  };
}

function runtimeDeps(): RuntimeDeps {
  return {
    capture: async () => { throw new Error('choice execution must not sample the physical screen'); },
    imageSize: async () => ({ width: 640, height: 480 }),
    dhashOf: async () => null,
    readWords: async () => [],
    groundVlm: async () => [],
    now: () => 1_000,
    sleep: async () => undefined,
  };
}

function executeWith(deps: RuntimeDeps) {
  return createExecute({
    ...deps,
    spec: { goal: '更新表单', successCriteria: ['表单已更新'] },
  });
}

async function withoutPhysicalClicks(fn: (clicks: () => number) => Promise<void>): Promise<void> {
  const host = system as unknown as Record<string, unknown>;
  const savedClick = host.clickMouse;
  const savedSize = host.getScreenSize;
  const savedType = host.typeText;
  const savedScroll = host.scroll;
  const savedHotkey = host.pressHotkey;
  const savedDrag = host.dragMouse;
  let clicks = 0;
  host.getScreenSize = async () => ({ width: 640, height: 480 });
  host.clickMouse = async () => { clicks++; };
  host.typeText = async () => undefined;
  host.scroll = async () => undefined;
  host.pressHotkey = async () => undefined;
  host.dragMouse = async () => undefined;
  try {
    await fn(() => clicks);
  } finally {
    host.clickMouse = savedClick;
    host.getScreenSize = savedSize;
    host.typeText = savedType;
    host.scroll = savedScroll;
    host.pressHotkey = savedHotkey;
    host.dragMouse = savedDrag;
  }
}

test('D-G205: choice click without a DOM driver is fail-closed and never falls back to pixels', async () => {
  await withoutPhysicalClicks(async clicks => {
    for (const payload of [{ value: 'CA' }, { value: 'yes', checked: true }, { checked: false }, { value: 3 }]) {
      const result = await executeWith(runtimeDeps())(clickAction('州', payload));
      assert.notEqual(result.outcome, 'progress');
      assert.match(result.note ?? '', /DOM|浏览器|驱动/);
      assert.equal(clicks(), 0);
    }
  });
});

test('D-G205: ordinary click without a choice payload keeps the physical path', async () => {
  await withoutPhysicalClicks(async clicks => {
    const result = await executeWith(runtimeDeps())(clickAction('确定'));
    assert.equal(clicks(), 1);
    assert.doesNotMatch(result.note ?? '', /DOM|浏览器|驱动/);
  });
});

test('D-G205: select and checkbox choices route exact payloads through the DOM driver', async () => {
  await withoutPhysicalClicks(async clicks => {
    const calls: Array<{ label: string; value: string; checked?: boolean }> = [];
    const deps = runtimeDeps();
    deps.webBrowserChoice = { setChoice: async choice => {
      calls.push(choice);
      if (choice.label === '州') {
        return { name: 'state', type: 'select', value: choice.value, validityValid: true, ariaInvalid: false };
      }
      return {
        name: 'news', type: 'checkbox', value: choice.checked ? choice.value : '',
        checked: choice.checked, validityValid: true, ariaInvalid: false,
      };
    } };
    const execute = executeWith(deps);
    const selected = await execute(clickAction('州', { value: 'CA' }));
    const checked = await execute(clickAction('订阅', { value: 'yes', checked: true }));
    const unchecked = await execute(clickAction('订阅', { value: 'yes', checked: false }));
    assert.equal(selected.outcome, 'progress');
    assert.equal(checked.outcome, 'progress');
    assert.equal(unchecked.outcome, 'progress');
    assert.deepEqual(calls, [
      { label: '州', value: 'CA' },
      { label: '订阅', value: 'yes', checked: true },
      { label: '订阅', value: 'yes', checked: false },
    ]);
    assert.equal(clicks(), 0);
  });
});

test('D-G206: file click routes the host-bound path through CDP and never falls back to pixels', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-runtime-file-'));
  const filePath = join(dir, 'proof.txt');
  writeFileSync(filePath, 'proof', 'utf8');
  try {
    await withoutPhysicalClicks(async clicks => {
      const calls: Array<{ label: string; filePath: string }> = [];
      const deps = runtimeDeps();
      deps.tutorialSteps = {
        authorize: async () => ({ status: 'allow', stepId: 'step-1', source: 'host', instruction: 'upload' }),
        acknowledge: async () => true,
      } as RuntimeDeps['tutorialSteps'];
      deps.webBrowserChoice = {
        setChoice: async () => { throw new Error('choice must not be called'); },
        setFileInput: async input => {
          calls.push(input);
          return {
            name: 'document', type: 'file', fileName: basename(filePath), size: statSync(filePath).size,
            validityValid: true, ariaInvalid: false,
          };
        },
      };
      const result = await executeWith(deps)(clickAction('文档', { filePath }));
      assert.equal(result.outcome, 'progress');
      assert.deepEqual(calls, [{ label: '文档', filePath }]);
      assert.equal(clicks(), 0);

      const noTutorial = runtimeDeps();
      noTutorial.webBrowserChoice = deps.webBrowserChoice;
      const blocked = await executeWith(noTutorial)(clickAction('文档', { filePath }));
      assert.notEqual(blocked.outcome, 'progress');
      assert.match(blocked.note ?? '', /教程|授权/);
      assert.equal(clicks(), 0);
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('D-G208: verified file selection settles only exact select/choose file criteria', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-runtime-file-evidence-'));
  const filePath = join(dir, 'proof.txt');
  writeFileSync(filePath, 'proof', 'utf8');
  try {
    await withoutPhysicalClicks(async clicks => {
      const deps = {
        ...runtimeDeps(),
        spec: {
          goal: '选择附件并更新表单',
          successCriteria: [
            'SELECT proof.txt DOCUMENT',
            'UPLOAD proof.txt DOCUMENT',
            'SELECT proof.txt OTHER',
            'SELECT other.txt DOCUMENT',
            'SELECT proof.txt DOCUMENT SERVER APPLIED',
          ],
        },
      };
      deps.tutorialSteps = {
        authorize: async () => ({ status: 'allow', stepId: 'step-1', source: 'host', instruction: 'select' }),
        acknowledge: async () => true,
      } as RuntimeDeps['tutorialSteps'];
      deps.webBrowserChoice = {
        setChoice: async () => { throw new Error('choice must not be called'); },
        setFileInput: async () => ({
          name: 'document', type: 'file', fileName: basename(filePath), size: statSync(filePath).size,
          validityValid: true, ariaInvalid: false,
        }),
      };
      const result = await createExecute(deps)(clickAction('document', { filePath }));
      assert.equal(result.outcome, 'progress');
      assert.deepEqual(result.criteriaEvidence, [{ index: 0, status: 'met' }]);
      assert.equal(clicks(), 0);
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('D-G220: choice dispatch rechecks the physical frame before changing the DOM', async () => {
  await withoutPhysicalClicks(async clicks => {
    for (const scenario of [
      { hashes: ['abc', 'ffff'], expected: 'no_effect', choices: 0 },
      { hashes: ['abc', null], expected: 'no_effect', choices: 0 },
      { hashes: ['abc', 'abc'], expected: 'progress', choices: 1 },
    ]) {
      let samples = 0;
      let choices = 0;
      const deps = runtimeDeps();
      deps.preDispatchFrameHash = async () => scenario.hashes[samples++] ?? null;
      deps.webBrowserChoice = { setChoice: async choice => {
        choices++;
        return { name: 'state', type: 'select', value: choice.value, validityValid: true, ariaInvalid: false };
      } };
      const execute = executeWith(deps);
      const result = await execute(clickAction('州', { value: 'CA' }));
      assert.equal(result.outcome, scenario.expected, scenario.hashes.join(' -> '));
      assert.equal(samples, 2, scenario.hashes.join(' -> '));
      assert.equal(choices, scenario.choices, scenario.hashes.join(' -> '));
      assert.equal(clicks(), 0);
      if (scenario.expected === 'no_effect') assert.match(result.note ?? '', /画面已变化或不可判/);
    }
  });
});

test('D-G205: malformed choice payloads and contradictory select checked never dispatch', async () => {
  await withoutPhysicalClicks(async clicks => {
    let calls = 0;
    const deps = runtimeDeps();
    deps.webBrowserChoice = { setChoice: async () => {
      calls++;
      return { name: 'state', type: 'select', value: 'CA', validityValid: true, ariaInvalid: false };
    } };
    const execute = executeWith(deps);
    for (const payload of [
      { value: 3 }, { value: 'CA', checked: undefined },
      { value: 'CA', checked: false }, { value: 'yes', checked: 'true' },
      { checked: true },
    ]) {
      const result = await execute(clickAction('州', payload));
      assert.notEqual(result.outcome, 'progress');
      assert.equal(clicks(), 0, JSON.stringify(payload));
    }
    assert.equal(calls, 1);
  });
});

test('D-G205: autonomous_run 显式 CDP 配置失败时封锁跑环且不回退像素', async () => {
  let connects = 0;
  const deps: Parameters<typeof runPilotLoop>[0]['deps'] = {
    webBrowserDriver: {
      endpoint: 'http://example.com:9222',
      targetId: 'page-1',
      connect: async () => { connects++; throw new Error('must not connect'); },
    },
  };
  const report = await runPilotLoop({
    toolName: 'autonomous_run',
    deps,
  } as Parameters<typeof runPilotLoop>[0]);
  assert.match(report, /browser choice driver unavailable/);
  assert.match(report, /explicit loopback URL/);
  assert.equal(connects, 0);
  assert.equal(deps.webBrowserChoice, undefined);
});

test('D-G205: autonomous_run 成功跑环期间注入显式 CDP 驱动并在退出后清理关闭', async () => {
  await withoutPhysicalClicks(async () => {
    let closes = 0;
    let captures = 0;
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
      'base64',
    );
    const deps = {
      ...runtimeDeps(),
      capture: async () => {
        captures++;
        assert.equal(closes, 0);
        assert.equal(typeof deps.webBrowserChoice?.setChoice, 'function');
        return png;
      },
      client: {
        configured: true,
        chatJson: async () => ({
          ok: true,
          value: { elements: [{ id: 'state', label: '州', role: 'combobox', bbox: [10, 20, 110, 60], confidence: 0.9 }] },
          raw: '',
        }),
        chat: async () => ({ ok: true, text: '' }),
      },
      webBrowserDriver: {
        endpoint: 'http://127.0.0.1:9222',
        targetId: 'page-1',
        fetch: async () => new Response(JSON.stringify([{
          id: 'page-1', type: 'page', webSocketDebuggerUrl: 'ws://127.0.0.1:9222/devtools/page/page-1',
        }])),
        connect: async () => ({
          request: async () => ({ result: { value: { name: 'state', type: 'select', value: 'CA', validityValid: true, ariaInvalid: false } } }),
          close: async () => { closes++; },
        }),
      },
    } as unknown as Parameters<typeof runPilotLoop>[0]['deps'];
    const spec = { goal: '更新州', successCriteria: ['州已更新'], maxSteps: 1, timeBudgetSec: 5 };
    const store = new PilotStore();
    const now = () => 1_000;
    const token = store.begin(spec, now());
    const report = await runPilotLoop({
      toolName: 'autonomous_run',
      config: {
        autonomyEnabled: true,
        autonomyMaxSteps: 1,
        autonomyTimeBudgetSec: 5,
        autonomyAllowTiers: 'benign',
        autonomyVlmWhenUncertain: false,
        autonomyForbiddenKeywords: '',
      } as Config,
      deps,
      spec,
      goalMachine: new GoalStateMachine(spec, now),
      store,
      token,
    });
    assert.equal(typeof report, 'string');
    assert.ok(captures > 0);
    assert.equal(closes, 1);
    assert.equal(deps.webBrowserChoice, undefined);
  });
});

test('D-G205: out-of-range choice timeout uses the bounded default instead of overflowing a timer', async () => {
  await withoutPhysicalClicks(async clicks => {
    const deps = runtimeDeps();
    deps.webBrowserChoiceTimeoutMs = 2_147_483_648;
    deps.webBrowserChoice = { setChoice: async () => {
      await new Promise(resolve => setTimeout(resolve, 20));
      return { name: 'state', type: 'select', value: 'CA', validityValid: true, ariaInvalid: false };
    } };
    const result = await executeWith(deps)(clickAction('州', { value: 'CA' }));
    assert.equal(result.outcome, 'progress');
    assert.equal(clicks(), 0);
  });
});

test('D-G205: driver failure, timeout, or mismatched DOM observation cannot report progress', async () => {
  await withoutPhysicalClicks(async clicks => {
    const base = runtimeDeps();
    const throwing: RuntimeDeps = { ...base, webBrowserChoice: { setChoice: async () => { throw new Error('target missing'); } } };
    const hanging: RuntimeDeps = {
      ...base,
      webBrowserChoice: { setChoice: () => new Promise<WebBrowserChoiceResult>(() => undefined) },
      webBrowserChoiceTimeoutMs: 5,
    };
    const lying: RuntimeDeps = {
      ...base,
      webBrowserChoice: { setChoice: async () => ({ name: 'state', type: 'select', value: 'NY', validityValid: true, ariaInvalid: false }) },
    };
    const invalid: RuntimeDeps = {
      ...base,
      webBrowserChoice: { setChoice: async () => ({
        name: 'state', type: 'select', value: 'CA', validityValid: false, ariaInvalid: false,
      } as unknown as WebBrowserChoiceResult) },
    };
    const lyingUnchecked: RuntimeDeps = {
      ...base,
      webBrowserChoice: { setChoice: async () => ({
        name: 'news', type: 'checkbox', value: 'yes', checked: false, validityValid: true, ariaInvalid: false,
      }) },
    };
    for (const deps of [throwing, hanging, lying, invalid]) {
      const result = await executeWith(deps)(clickAction('州', { value: 'CA' }));
      assert.notEqual(result.outcome, 'progress');
      assert.equal(clicks(), 0);
    }
    const unchecked = await executeWith(lyingUnchecked)(clickAction('订阅', { value: 'yes', checked: false }));
    assert.notEqual(unchecked.outcome, 'progress');
    assert.equal(clicks(), 0);
  });
});
