import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { UIElement } from '../src/physicalExecution/contracts.ts';
import type { LocalElement } from '../src/vlm/arbitration.ts';
import { Config as ConfigSchema, type Config } from '../src/config.ts';
import * as physicalBackend from '../src/physicalBackend.ts';
import { system } from '../src/system.ts';
import { resetGlmClient } from '../src/vlm/glmClient.ts';
import { buildAutonomyStack, type RuntimeDeps } from '../src/autonomy/index.ts';
import { createPerceive } from '../src/autonomy/runtime.perceive.ts';
import { buildCandidates } from '../src/autonomy/policyEngineUtil.ts';
import { resolveClick } from '../src/autonomy/clickTarget.ts';
import { composeSnapshot } from '../src/autonomy/worldSnapshot.ts';
import {
  assessLocalGroundingSufficiency,
  type LocalGroundingSufficiencyReason,
  mergeUiaAndOcrElements,
  scopeOcrWordsToUiaWindow,
  uiaElementsFromTree,
  uiaWindowRectFromTree,
} from '../src/autonomy/uiaPerception.ts';

const uia = (
  role: string,
  name: string,
  rect: UIElement['rect'],
  extra: Partial<UIElement> = {},
): UIElement => ({ source: 'L1-tree', role, name, rect, ...extra });

const local = (
  label: string,
  bbox: LocalElement['bbox'],
  role?: string,
  confidence = 0.9,
): LocalElement => ({ label, bbox, confidence, ...(role ? { role } : {}) });

test('only a binary L1 SelectionItem value authorizes a radio choice', () => {
  const rect = { x: 0, y: 0, width: 0.5, height: 0.5 };
  const controls = uiaElementsFromTree([
    uia('radiobutton', 'A', rect, { selected: true }),
    uia('radiobutton', 'B', rect, { selected: false }),
    uia('radiobutton', 'C', rect, { state: 'checked' }),
    uia('radiobutton', 'D', rect, { selected: true, source: 'L2-ocr' }),
    uia('radiobutton', 'E', rect, { selected: true, state: 'disabled' }),
  ], 500, 500);
  assert.deepEqual(controls.map(x => x.checked), [true, false, undefined, undefined]);
});

test('only an explicit L1 binary toggle has a readable checkbox value', () => {
  const rect = { x: 0, y: 0, width: 0.5, height: 0.5 };
  const controls = uiaElementsFromTree([
    uia('checkbox', 'A', rect, { state: 'checked' }),
    uia('checkbox', 'B', rect, { state: 'unchecked' }),
    uia('checkbox', 'C', rect, { state: 'enabled', selected: true }),
    uia('checkbox', 'D', rect, { state: 'checked', source: 'L2-ocr' }),
    uia('tabitem', 'E', rect, { state: 'checked', selected: true }),
    uia('checkbox', 'F', rect, { state: 'disabled' }),
  ], 500, 500);
  assert.deepEqual(controls.map(x => x.checked), [true, false, undefined, undefined, undefined]);
});

test('UIA-1: 归一化矩形转像素 bbox，并映射交互角色', () => {
  const elements = uiaElementsFromTree([
    uia('edit', 'Report', { x: 0.1, y: 0.2, width: 0.3, height: 0.1 }),
    uia('document', 'Editor', { x: 0.1, y: 0.4, width: 0.3, height: 0.2 }),
    uia('button', 'Apply', { x: 0.5, y: 0.7, width: 0.1, height: 0.05 }),
    uia('combobox', 'Choice', { x: 0.5, y: 0.5, width: 0.1, height: 0.05 }),
    uia('tabitem', 'Tab', { x: 0.5, y: 0.3, width: 0.1, height: 0.05 }),
    uia('menuitem', 'File', { x: 0.5, y: 0.1, width: 0.1, height: 0.05 }),
  ], 1000, 500);
  assert.deepEqual(elements.map(e => [e.label, e.role, e.bbox]), [
    ['Report', 'input', { x0: 100, y0: 100, x1: 400, y1: 150 }],
    ['Editor', 'input', { x0: 100, y0: 200, x1: 400, y1: 300 }],
    ['Apply', 'button', { x0: 500, y0: 350, x1: 600, y1: 375 }],
    ['Choice', 'select', { x0: 500, y0: 250, x1: 600, y1: 275 }],
    ['Tab', 'tab', { x0: 500, y0: 150, x1: 600, y1: 175 }],
    ['File', 'menu', { x0: 500, y0: 50, x1: 600, y1: 75 }],
  ]);
  assert.ok(elements.every(e => e.confidence === 0.98));
});

test('UIA-1d: UIA 与 OCR 合并保留结构化证据来源', () => {
  const uiaElements = uiaElementsFromTree([
    uia('edit', 'Report', { x: 0.1, y: 0.2, width: 0.3, height: 0.1 }),
  ], 1000, 500);
  assert.equal(uiaElements[0]?.source, 'uia');
  const merged = mergeUiaAndOcrElements(uiaElements, [
    { ...local('READY', { x0: 500, y0: 300, x1: 560, y1: 320 }), source: 'ocr' },
  ]);
  assert.deepEqual(merged.map(element => element.source), ['uia', 'ocr']);
});

test('UIA-1e: 本地 grounding 充分性仅接受唯一完整且高置信的 exact-window UIA', () => {
  const uiaLocal = (
    label: string,
    bbox: LocalElement['bbox'] = { x0: 10, y0: 10, x1: 80, y1: 40 },
    role: string | undefined = 'button',
    confidence = 0.98,
  ): LocalElement => ({ ...local(label, bbox, role, confidence), source: 'uia' });
  const assess = (
    candidateLabels: string[],
    localElements: LocalElement[],
    width = 200,
    height = 120,
  ) => assessLocalGroundingSufficiency({ candidateLabels, localElements, width, height });

  assert.deepEqual(assess([' Name ', 'NEXT NAME'], [
    uiaLocal('name'),
    uiaLocal('next   name', { x0: 90, y0: 10, x1: 170, y1: 40 }, 'button'),
  ]), {
    candidateLabelCount: 2,
    uniqueLocalLabelCount: 2,
    coveredLocalLabelCount: 2,
    sufficient: true,
    reasonCodes: ['sufficient'],
  });

  const cases: Array<{ name: string; report: ReturnType<typeof assess>; reason: LocalGroundingSufficiencyReason }> = [
    { name: 'missing candidate', report: assess(['A', 'B'], [uiaLocal('A')]), reason: 'missing-candidate' },
    { name: 'duplicate local', report: assess(['A'], [uiaLocal('A'), uiaLocal('a')]), reason: 'ambiguous-local' },
    { name: 'extra local', report: assess(['A'], [uiaLocal('A'), uiaLocal('B')]), reason: 'extra-local' },
    { name: 'unnamed local', report: assess(['A'], [uiaLocal('')]), reason: 'unnamed-local' },
    { name: 'missing role', report: assess(['A'], [uiaLocal('A', undefined, '')]), reason: 'missing-role' },
    { name: 'invalid box', report: assess(['A'], [uiaLocal('A', { x0: 10, y0: 10, x1: 10, y1: 40 })]), reason: 'invalid-box' },
    { name: 'out of bounds', report: assess(['A'], [uiaLocal('A', { x0: 190, y0: 10, x1: 210, y1: 40 })]), reason: 'out-of-bounds' },
    { name: 'low confidence', report: assess(['A'], [uiaLocal('A', undefined, 'button', 0.89)]), reason: 'low-confidence' },
    { name: 'OCR only', report: assess(['A'], [{ ...local('A', { x0: 10, y0: 10, x1: 80, y1: 40 }, 'button', 0.99), source: 'ocr' }]), reason: 'no-local-evidence' },
    { name: 'duplicate candidate', report: assess(['A', ' a '], [uiaLocal('A')]), reason: 'duplicate-candidate' },
    { name: 'candidate overflow', report: assess(Array.from({ length: 33 }, (_, i) => `C${i}`), []), reason: 'candidate-overflow' },
    { name: 'local overflow', report: assess(['A'], Array.from({ length: 129 }, () => uiaLocal('A'))), reason: 'local-overflow' },
    { name: 'invalid frame', report: assess(['A'], [uiaLocal('A')], 0, 120), reason: 'invalid-frame' },
  ];
  for (const entry of cases) {
    assert.equal(entry.report.sufficient, false, entry.name);
    assert.ok(entry.report.reasonCodes.includes(entry.reason), entry.name);
  }
});

test('UIA-1b: checkbox/radiobutton 映射为可交互 choice 角色', () => {
  const elements = uiaElementsFromTree([
    uia('checkbox', '订阅', { x: 0.1, y: 0.1, width: 0.1, height: 0.05 }),
    uia('radiobutton', '专业方案', { x: 0.3, y: 0.1, width: 0.1, height: 0.05 }),
  ], 1000, 500);
  assert.deepEqual(elements.map(e => [e.label, e.role]), [
    ['订阅', 'checkbox'],
    ['专业方案', 'radio'],
  ]);
  const snapshot = composeSnapshot({ width: 1000, height: 500, ocrText: '', localElements: elements, dhash: 'ab'.repeat(16) });
  assert.deepEqual(snapshot.elements.map(e => [e.label, e.role, e.interactive]), [
    ['订阅', 'checkbox', true],
    ['专业方案', 'radio', true],
  ]);
});

test('UIA-1c: listitem/treeitem 映射为可交互文件与导航角色', () => {
  const elements = uiaElementsFromTree([
    uia('listitem', 'proof.txt', { x: 0.1, y: 0.1, width: 0.2, height: 0.04 }),
    uia('treeitem', 'DEST', { x: 0.1, y: 0.2, width: 0.2, height: 0.04 }),
    uia('listitem', 'Disabled', { x: 0.1, y: 0.3, width: 0.2, height: 0.04 }, { state: 'disabled' }),
    uia('treeitem', 'Zero', { x: 0.1, y: 0.4, width: 0, height: 0.04 }),
  ], 1000, 500);
  assert.deepEqual(elements.map(e => [e.label, e.role]), [
    ['proof.txt', 'listitem'],
    ['DEST', 'treeitem'],
  ]);
  const snapshot = composeSnapshot({ width: 1000, height: 500, ocrText: '', localElements: elements, dhash: 'ab'.repeat(16) });
  assert.deepEqual(snapshot.elements.map(e => [e.label, e.role, e.interactive]), [
    ['proof.txt', 'listitem', true],
    ['DEST', 'treeitem', true],
  ]);
});

test('UIA-2: 禁用、畸形、非交互 UIA 元素不得进入自主环', () => {
  const elements = uiaElementsFromTree([
    uia('button', 'Disabled', { x: 0.1, y: 0.1, width: 0.1, height: 0.1 }, { state: 'disabled' }),
    uia('edit', 'Zero', { x: 0.1, y: 0.1, width: 0, height: 0.1 }),
    uia('edit', 'NaN', { x: Number.NaN, y: 0.1, width: 0.1, height: 0.1 }),
    uia('pane', 'Container', { x: 0.1, y: 0.1, width: 0.1, height: 0.1 }),
    uia('text', 'Status', { x: 0.1, y: 0.1, width: 0.1, height: 0.1 }),
  ], 800, 600);
  assert.deepEqual(elements, []);
});

test('UIA-3: UIA 交互控件覆盖 OCR 时保留 UIA 几何，并可继承 OCR 标签', () => {
  const merged = mergeUiaAndOcrElements([
    local('', { x0: 40, y0: 50, x1: 300, y1: 90 }, 'input', 0.98),
    local('Apply', { x0: 40, y0: 130, x1: 180, y1: 170 }, 'button', 0.98),
  ], [
    local('REPORT NAME', { x0: 40, y0: 50, x1: 300, y1: 90 }, 'input'),
    local('APPLY REPORT', { x0: 45, y0: 135, x1: 175, y1: 165 }, 'button'),
    local('READY', { x0: 220, y0: 200, x1: 280, y1: 220 }, 'text'),
  ]);
  assert.deepEqual(merged.map(e => [e.label, e.role, e.bbox]), [
    ['REPORT NAME', 'input', { x0: 40, y0: 50, x1: 300, y1: 90 }],
    ['Apply', 'button', { x0: 40, y0: 130, x1: 180, y1: 170 }],
    ['READY', 'text', { x0: 220, y0: 200, x1: 280, y1: 220 }],
  ]);
});

test('UIA: a caption must include every contiguous covered word, independent of order and confidence', () => {
  const button = local('', { x0: 100, y0: 100, x1: 228, y1: 132 }, 'button', 0.98);
  const save = local('Save', { x0: 120, y0: 108, x1: 156, y1: 124 }, undefined, 0.95);
  const draft = local('Draft', { x0: 160, y0: 108, x1: 200, y1: 124 });
  for (const words of [[save, draft], [draft, save]]) {
    const merged = mergeUiaAndOcrElements([button], words);
    assert.deepEqual(merged.map(e => e.label), ['Save Draft']);
    const snap = composeSnapshot({ width: 300, height: 160, localElements: merged });
    const target = resolveClick(snap.elements, 'Click "Save Draft"');
    assert.ok(target && 'element' in target && target.element.label === 'Save Draft');
    assert.deepEqual(resolveClick(snap.elements, 'Click "Save"'), { reason: 'unresolved-target' });
  }
  for (const peer of [
    { ...draft, confidence: 0.25 },
    { ...draft, bbox: { x0: 185, y0: 108, x1: 225, y1: 124 } },
    { ...draft, bbox: { x0: 160, y0: 100, x1: 200, y1: 116 } },
    { ...draft, bbox: save.bbox },
  ]) {
    assert.equal(mergeUiaAndOcrElements([button], [save, peer])[0].label, '');
  }
  const peer = local('', { x0: 100, y0: 100, x1: 156, y1: 132 }, 'button');
  for (const controls of [[button, peer], [peer, button]]) {
    assert.deepEqual(mergeUiaAndOcrElements(controls, [save, draft]).map(e => e.label), ['', '']);
  }
});

test('UIA-3b: 大型文档容器不得吞掉其内选择控件 OCR 标签', () => {
  const merged = mergeUiaAndOcrElements([
    local('Page', { x0: 0, y0: 0, x1: 1000, y1: 500 }, 'input', 0.98),
  ], [
    local('STATE', { x0: 50, y0: 50, x1: 150, y1: 80 }),
    local('NEWS', { x0: 50, y0: 120, x1: 150, y1: 150 }),
    local('PLAN', { x0: 50, y0: 190, x1: 150, y1: 220 }),
  ]);
  assert.deepEqual(merged.map(e => e.label), ['Page', 'STATE', 'NEWS', 'PLAN']);
});

test('UIA-4: 仅部分重叠或未被覆盖的 OCR 元素保留，合并确定性可回放', () => {
  const uiaList = [local('Apply', { x0: 40, y0: 50, x1: 180, y1: 90 }, 'button', 0.98)];
  const ocrList = [
    local('Apply Report', { x0: 45, y0: 55, x1: 175, y1: 85 }, 'button'),
    local('Nearby', { x0: 180, y0: 50, x1: 260, y1: 90 }, 'text'),
  ];
  const first = mergeUiaAndOcrElements(uiaList, ocrList);
  const second = mergeUiaAndOcrElements(uiaList, ocrList);
  assert.deepEqual(first, second);
  assert.deepEqual(first.map(e => e.label), ['Apply', 'Nearby']);
});

async function withOfflineGlm<T>(fn: () => Promise<T>): Promise<T> {
  const keys = ['GLM_API_KEY', 'ZHIPUAI_API_KEY', 'ZAI_API_KEY'] as const;
  const saved = keys.map(key => [key, process.env[key]] as const);
  try {
    for (const key of keys) delete process.env[key];
    resetGlmClient();
    return await fn();
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    resetGlmClient();
  }
}

const runtimeWord = (label: string, x0: number, y0: number, x1: number, y1: number) => ({
  label, bbox: { x0, y0, x1, y1 }, confidence: 0.95,
});

test('UIA-9: 从精确 UIA 树提取根窗口像素矩形，畸形/缺席返回 null', () => {
  const tree = [
    uia('window', 'Target', { x: 0.1, y: 0.2, width: 0.3, height: 0.4 }),
    uia('edit', 'Report', { x: 0.1, y: 0.2, width: 0.3, height: 0.1 }),
    uia('window', 'Zero', { x: 0.1, y: 0.2, width: 0, height: 0.1 }),
  ];
  assert.deepEqual(uiaWindowRectFromTree(tree, 1000, 500), { x0: 100, y0: 100, x1: 400, y1: 300 });
  assert.equal(uiaWindowRectFromTree([tree[1]], 1000, 500), null);
  assert.equal(uiaWindowRectFromTree([
    uia('window', 'NaN', { x: Number.NaN, y: 0.2, width: 0.3, height: 0.4 }),
  ], 1000, 500), null);
});

test('UIA-10: OCR 词按中心包含过滤，边界保留、外部/畸形剔除且不修改输入', () => {
  const words = [
    runtimeWord('INSIDE', 20, 20, 60, 40),
    runtimeWord('OUTSIDE', 220, 20, 260, 40),
    runtimeWord('EDGE', 190, 40, 210, 60),
    runtimeWord('DIRTY', Number.NaN, 20, 60, 40),
    runtimeWord('INVERTED', 60, 40, 20, 20),
  ];
  const result = scopeOcrWordsToUiaWindow(words, { x0: 0, y0: 0, x1: 200, y1: 100 });
  assert.deepEqual(result.words.map(word => word.label), ['INSIDE', 'EDGE']);
  assert.equal(result.filtered, 3);
  assert.equal(words.length, 5);
  assert.deepEqual(scopeOcrWordsToUiaWindow(words, null), { words, filtered: 0 });
});

test('UIA-11: 结构化 UIA 根窗口矩形同时作用域 OCR 元素与判据语料', async () => {
  await withOfflineGlm(async () => {
    const perceive = createPerceive({
      capture: async () => Buffer.from('not-an-image'),
      imageSize: async () => ({ width: 1000, height: 500 }),
      dhashOf: async () => 'ab'.repeat(16),
      readWords: async () => [
        runtimeWord('REPORT NAME', 40, 50, 180, 70),
        runtimeWord('APPLY REPORT', 45, 135, 175, 155),
        runtimeWord('READY', 220, 200, 280, 220),
        runtimeWord('StepCode', 700, 20, 780, 40),
        runtimeWord('VMware', 720, 60, 800, 80),
      ],
      groundVlm: async () => [],
      uiaElements: async () => ({
        elements: [
          local('', { x0: 40, y0: 50, x1: 300, y1: 90 }, 'input', 0.98),
          local('Apply', { x0: 40, y0: 130, x1: 180, y1: 170 }, 'button', 0.98),
        ],
        windowRect: { x0: 0, y0: 0, x1: 500, y1: 400 },
      }),
      now: () => 1234,
    });
    const snap = await perceive();
    assert.deepEqual(snap.elements.map(e => [e.label, e.role]), [
      ['REPORT NAME', 'input'],
      ['Apply', 'button'],
      ['READY', 'unknown'],
    ]);
    assert.ok(!snap.textDigest.includes('StepCode'));
    assert.ok(!snap.textDigest.includes('VMware'));
    assert.ok(snap.notes?.includes('ocr-window-scoped'));
    assert.ok(snap.notes?.includes('uia-perceived'));
  });
});

test('UIA-12: 结构化 UIA 窗口矩形缺席时保留 OCR 并诚实注记', async () => {
  await withOfflineGlm(async () => {
    const perceive = createPerceive({
      capture: async () => Buffer.from('not-an-image'),
      imageSize: async () => ({ width: 1000, height: 500 }),
      dhashOf: async () => 'ab'.repeat(16),
      readWords: async () => [
        runtimeWord('READY', 220, 200, 280, 220),
        runtimeWord('StepCode', 700, 20, 780, 40),
      ],
      groundVlm: async () => [],
      uiaElements: async () => ({ elements: [], windowRect: null }),
      now: () => 1234,
    });
    const snap = await perceive();
    assert.deepEqual(snap.elements.map(e => e.label), ['READY', 'StepCode']);
    assert.ok(snap.textDigest.includes('StepCode'));
    assert.ok(snap.notes?.includes('uia-window-rect-unavailable'));
    assert.ok(!snap.notes?.includes('ocr-window-scoped'));
  });
});

test('UIA-5: createPerceive 合并 UIA 与 OCR，UIA 交互控件优先且零 VLM', async () => {
  await withOfflineGlm(async () => {
    let observedSize: { width: number; height: number } | null = null;
    const perceive = createPerceive({
      capture: async () => Buffer.from('not-an-image'),
      imageSize: async () => ({ width: 1000, height: 500 }),
      dhashOf: async () => 'ab'.repeat(16),
      readWords: async () => [
        runtimeWord('REPORT NAME', 40, 50, 180, 70),
        runtimeWord('APPLY REPORT', 45, 135, 175, 155),
        runtimeWord('READY', 220, 200, 280, 220),
      ],
      groundVlm: async () => [],
      uiaElements: async size => {
        observedSize = size;
        return [
          local('', { x0: 40, y0: 50, x1: 300, y1: 90 }, 'input', 0.98),
          local('Apply', { x0: 40, y0: 130, x1: 180, y1: 170 }, 'button', 0.98),
        ];
      },
      now: () => 1234,
    });
    const snap = await perceive();
    assert.deepEqual(observedSize, { width: 1000, height: 500 });
    assert.deepEqual(snap.elements.map(e => [e.label, e.role]), [
      ['REPORT NAME', 'input'],
      ['Apply', 'button'],
      ['READY', 'unknown'],
    ]);
    assert.ok(snap.notes?.includes('uia-perceived'));
    assert.ok(!snap.degraded.includes('uia'));
  });
});

test('UIA-6: UIA 端口失败诚实降级，OCR 证据仍保留', async () => {
  await withOfflineGlm(async () => {
    const perceive = createPerceive({
      capture: async () => Buffer.from('not-an-image'),
      imageSize: async () => ({ width: 1000, height: 500 }),
      dhashOf: async () => 'ab'.repeat(16),
      readWords: async () => [runtimeWord('READY', 220, 200, 280, 220)],
      groundVlm: async () => [],
      uiaElements: async () => null,
      now: () => 1234,
    });
    const snap = await perceive();
    assert.deepEqual(snap.elements.map(e => e.label), ['READY']);
    assert.ok(snap.notes?.includes('uia-degraded'));
    assert.ok(snap.degraded.includes('uia'));
  });
});

test('UIA-7: 未注入 UIA 端口时保持旧感知路径', async () => {
  await withOfflineGlm(async () => {
    const perceive = createPerceive({
      capture: async () => Buffer.from('not-an-image'),
      imageSize: async () => ({ width: 1000, height: 500 }),
      dhashOf: async () => 'ab'.repeat(16),
      readWords: async () => [runtimeWord('READY', 220, 200, 280, 220)],
      groundVlm: async () => [],
      now: () => 1234,
    });
    const snap = await perceive();
    assert.deepEqual(snap.elements.map(e => [e.label, e.role]), [['READY', 'unknown']]);
    assert.ok(!snap.notes?.some(note => note.startsWith('uia-')));
    assert.ok(!snap.degraded.includes('uia'));
  });
});

function stackConfig(over: Partial<Config> = {}): Config {
  return {
    autonomyEnabled: true,
    autonomyMaxSteps: 4,
    autonomyTimeBudgetSec: 30,
    autonomyAllowTiers: 'benign',
    autonomyVlmWhenUncertain: false,
    autonomyForbiddenKeywords: '',
    autonomyW1Exec: false,
    autonomyW1FrameGate: false,
    enableProphecy: false,
    enableSelfModel: false,
    enableEpistemicGate: false,
    ...over,
  } as Config;
}

test('UIA: disabled words remain readable without lending their label to an overlapping button', async () => {
  await withOfflineGlm(async () => {
    let blocked = true;
    const perceive = createPerceive({
      capture: async () => Buffer.from('fixture'),
      imageSize: async () => ({ width: 512, height: 384 }),
      dhashOf: async () => null, groundVlm: async () => [],
      readWords: async () => [runtimeWord('Save', 90, 22, 114, 42)],
      uiaElements: async () => ({
        windowRect: { x0: 0, y0: 0, x1: 512, y1: 384 },
        elements: [local('', { x0: 10, y0: 10, x1: 130, y1: 60 }, 'button')],
        disabledControls: blocked ? [local('', { x0: 86, y0: 20, x1: 116, y1: 44 })] : [],
      }),
    });
    const snap = await perceive();
    assert.equal(snap.textDigest, 'Save');
    assert.deepEqual(snap.elements.map(e => [e.label, e.interactive]), [['', true], ['Save', false]]);
    assert.deepEqual(resolveClick(snap.elements, 'Click "Save"'), { reason: 'unresolved-target' });
    blocked = false;
    assert.deepEqual((await perceive()).elements.map(e => [e.label, e.interactive]), [['Save', true]]);
  });
});

test('UIA: disabled OCR stays readable when an overlapping model box would otherwise absorb it', async () => {
  await withOfflineGlm(async () => {
    let calls = 0;
    const perceive = createPerceive({
      capture: async () => Buffer.from('fixture'),
      imageSize: async () => ({ width: 200, height: 100 }),
      dhashOf: async () => 'ab'.repeat(16),
      readWords: async () => [runtimeWord('Save', 50, 30, 100, 60)],
      uiaElements: async () => ({
        windowRect: null, elements: [],
        disabledControls: [local('', { x0: 73, y0: 25, x1: 100, y1: 65 })],
      }),
      groundVlm: async () => {
        calls++;
        return [{ id: 'e1', source: 'vlm', label: 'Help', role: 'button', confidence: 0.85,
          bbox: { x0: 38, y0: 30, x1: 88, y1: 60 }, center: { x: 63, y: 45 } }];
      },
    });
    for (const snap of [await perceive(), await perceive()]) {
      assert.deepEqual(snap.elements.map(e => [e.label, e.interactive]), [['Help', true], ['Save', false]]);
      assert.deepEqual(resolveClick(snap.elements, 'Click "Save"'), { reason: 'unresolved-target' });
    }
    assert.equal(calls, 1);
  });
});

test('ordinary scoped UIA supplies only disabled L1 geometry and blocks OCR at that landing', async () => {
  await withOfflineGlm(async () => {
    const tree = [
      uia('window', 'Target', { x: 0, y: 0, width: 1, height: 1 }),
      uia('button', 'private disabled name', { x: 0.1, y: 0.2, width: 0.2, height: 0.1 },
        { state: 'disabled', control_token: 'private-id' }),
      uia('button', 'Save', { x: 0.6, y: 0.2, width: 0.2, height: 0.1 }, { state: 'disabled', source: 'L2-ocr' }),
    ];
    physicalBackend._setAdapterForTests({
      getUiTree: async () => ({ ok: true, value: {
        elements: tree, funnel_depth: 'L1', fault: null, captured_at: 1, l3_invoked: false,
      } }),
    } as never);
    try {
      const deps: RuntimeDeps = { targetWindowId: 'win32:101' };
      buildAutonomyStack(stackConfig({ autonomyUiaPerception: true, autonomyNativeControl: false }), deps);
      const data = await deps.uiaElements!({ width: 1000, height: 500 });
      assert.ok(data && !Array.isArray(data));
      assert.deepEqual(data.elements, []);
      assert.deepEqual(data.disabledControls, [
        { bbox: { x0: 100, y0: 100, x1: 300, y1: 150 }, label: '', confidence: 0, source: 'uia' },
      ]);
      const perceive = createPerceive({
        uiaElements: deps.uiaElements,
        capture: async () => Buffer.from('fixture'),
        imageSize: async () => ({ width: 1000, height: 500 }),
        dhashOf: async () => null,
        groundVlm: async () => [],
        readWords: async () => [
          runtimeWord('Save', 150, 110, 250, 140),
          runtimeWord('Save', 650, 110, 750, 140),
        ],
      });
      const snap = await perceive();
      assert.equal(snap.textDigest, 'Save Save');
      assert.deepEqual(snap.elements.map(e => e.interactive), [false, null]);
      assert.ok(snap.notes?.includes('uia-disabled-landing'));
      const candidates = buildCandidates(snap.elements, [{ criterion: 'Click "Save"', status: 'unverified' }]);
      assert.deepEqual(candidates.map(c => c.element.center.x), [700]);
      assert.doesNotMatch(JSON.stringify(snap), /private/);
    } finally {
      physicalBackend._setAdapterForTests(null);
    }
  });
});

test('fresh UIA veto is reapplied after VLM reuse and never becomes cached actionability', async () => {
  await withOfflineGlm(async () => {
    let calls = 0, observations = 0;
    const control = { ...local('Apply', { x0: 10, y0: 10, x1: 90, y1: 50 }, 'button'), source: 'uia' };
    const obstacle = { ...control, bbox: { x0: 50, y0: 30, x1: 90, y1: 50 } };
    const perceive = createPerceive({
      capture: async () => Buffer.from('same image'),
      imageSize: async () => ({ width: 200, height: 120 }),
      dhashOf: async () => 'ab'.repeat(16),
      now: () => 100,
      readWords: async () => [],
      uiaElements: async () => {
        observations++;
        obstacle.bbox.x0 = 50;
        return { elements: [], windowRect: { x0: 0, y0: 0, x1: 200, y1: 120 },
          disabledControls: observations === 2 ? [] : [obstacle] };
      },
      groundVlm: async () => {
        calls++;
        // Re-use of a mutable upstream box must not change observed geometry.
        obstacle.bbox.x0 = 71;
        return [
          { ...control, id: 'e1', source: 'vlm', role: 'button', center: { x: 50, y: 30 } },
          { ...control, id: 'e2', label: 'Other', source: 'vlm', role: 'button',
            bbox: { x0: 80, y0: 15, x1: 100, y1: 45 }, center: { x: 90, y: 30 } },
        ];
      },
    });
    const a = await perceive(), b = await perceive(), c = await perceive();
    assert.deepEqual([calls, observations], [1, 3]);
    assert.deepEqual([a, b, c].map(s => s.elements.map(e => e.interactive)), [[false, true], [true, true], [false, true]]);
    assert.deepEqual([a, b, c].map(s => s.notes?.includes('uia-disabled-landing')), [true, false, true]);
    assert.ok(b.notes?.includes('vlm-reused-unchanged') && c.notes?.includes('vlm-reused-unchanged'));
  });
});

test('disabled geometry never crosses to a new window or applies on a foreign surface', async () => {
  await withOfflineGlm(async () => {
    let id = 'win32:100', calls = 0;
    const deps: RuntimeDeps = {
      activeTargetWindowId: () => id,
      lastSnapshotRef: { current: null },
      capture: async () => Buffer.from('fixture'),
      imageSize: async () => ({ width: 200, height: 120 }),
      dhashOf: async () => null,
      readWords: async () => [runtimeWord('Ready', 20, 20, 50, 50)],
      uiaElements: async () => {
        calls++;
        return { elements: [], windowRect: null,
          disabledControls: [local('Ready', { x0: 0, y0: 0, x1: 100, y1: 100 })] };
      },
      groundVlm: async () => { id = 'win32:200'; return []; },
    };
    await assert.rejects(createPerceive(deps)(), /visual scope changed/);
    assert.equal(deps.lastSnapshotRef!.current, null);
    const snap = await createPerceive({
      ...deps, surfaceDirector: {
        current: () => 'host:1', resolve: () => ({ ok: true, surface: 'host:1' }),
      } as RuntimeDeps['surfaceDirector'],
    })();
    assert.equal(calls, 1);
    assert.equal(snap.elements[0].interactive, null);
  });
});

test('native evidence requires L1 provenance and retains disabled controls only as obstacles', async () => {
  await withOfflineGlm(async () => {
    const rect = { x: 0, y: 0, width: 1, height: 1 };
    const elements = [uia('window', 'Main', rect), uia('button', 'Save', rect, { state: 'disabled' })];
    physicalBackend._setAdapterForTests({
      getUiTree: async () => ({ ok: true, value: {
        elements, funnel_depth: 'L1', fault: null, captured_at: 1, l3_invoked: false,
      } }),
    } as never);
    try {
      const deps: RuntimeDeps = { targetWindowId: 'win32:100' };
      buildAutonomyStack(stackConfig({ autonomyUiaPerception: true, autonomyNativeControl: true }), deps);
      const result = await deps.uiaElements!({ width: 800, height: 600 });
      assert.ok(result && !Array.isArray(result));
      assert.equal(result.elements.length, 0);
      assert.equal(result.disabledControls?.[0].label, 'Save');
      elements.push(uia('button', 'Save', rect, { source: 'L2-ocr' }));
      assert.equal(await deps.uiaElements!({ width: 800, height: 600 }), null);
    } finally {
      physicalBackend._setAdapterForTests(null);
    }
  });
});

test('UIA-9: 模态对话框在前台时默认 UIA 读取活动对话框而非固定主窗', async () => {
  await withOfflineGlm(async () => {
    const originalIdentity = system.getForegroundWindowIdentity;
    const originalSwitch = system.switchWindowById;
    const calls: unknown[] = [];
    const switches: string[] = [];
    let foreground: { title: string; windowId: string; ownerWindowId?: string; isModal?: boolean } = {
      title: '打开', windowId: 'win32:200', ownerWindowId: 'win32:100', isModal: true,
    };
    system.getForegroundWindowIdentity = async () => foreground;
    system.switchWindowById = async (windowId: string) => {
      switches.push(windowId);
      foreground = { title: 'main', windowId };
      return { method: 'native', matched: 'main', windowId };
    };
    physicalBackend._setAdapterForTests({
      getUiTree: async (args: unknown) => {
        calls.push(args);
        return {
          ok: true,
          value: {
            elements: [uia('window', 'Dialog', { x: 0.2, y: 0.2, width: 0.6, height: 0.5 })],
            funnel_depth: 'L1' as const, fault: null, captured_at: 1, l3_invoked: false,
          },
        };
      },
    } as never);
    try {
      const deps: RuntimeDeps & { activeTargetWindowId?: () => string | undefined } = { targetWindowId: 'win32:100' };
      buildAutonomyStack(stackConfig({ autonomyUiaPerception: true }), deps);
      await deps.beforePerceive!();
      await deps.uiaElements!({ width: 1000, height: 500 });
      assert.deepEqual(switches, [], '模态对话框不得触发主窗切换');
      assert.deepEqual(calls, [{ source: 'tree', funnelCeiling: 'L1', deepL1: true, windowId: 'win32:200' }]);
      assert.equal(deps.activeTargetWindowId?.(), 'win32:200');
    } finally {
      physicalBackend._setAdapterForTests(null);
      system.getForegroundWindowIdentity = originalIdentity;
      system.switchWindowById = originalSwitch;
    }
  });
});

test('UIA-10: 瞬时 UIA fault 在有界重试后恢复窗口作用域', async () => {
  await withOfflineGlm(async () => {
    const calls: unknown[] = [];
    const sleeps: number[] = [];
    const tree = {
      elements: [uia('window', 'Target', { x: 0.05, y: 0.1, width: 0.5, height: 0.6 })],
      funnel_depth: 'L1' as const, fault: null, captured_at: 1, l3_invoked: false,
    };
    let attempt = 0;
    physicalBackend._setAdapterForTests({
      getUiTree: async (args: unknown) => {
        calls.push(args);
        if (attempt++ === 0) {
          return { ok: true, value: { ...tree, fault: { source: 'L1', detail: 'transient' } } };
        }
        return { ok: true, value: tree };
      },
    } as never);
    try {
      const deps: RuntimeDeps = {
        targetWindowId: 'win32:4242',
        sleep: async ms => { sleeps.push(ms); },
      };
      buildAutonomyStack(stackConfig({ autonomyUiaPerception: true }), deps);
      const result = await deps.uiaElements!({ width: 1000, height: 500 });
      assert.equal(calls.length, 2);
      assert.deepEqual(sleeps, [50]);
      assert.ok(result && !Array.isArray(result));
      assert.deepEqual(result.windowRect, { x0: 50, y0: 50, x1: 550, y1: 350 });
    } finally {
      physicalBackend._setAdapterForTests(null);
    }
  });
});

test('UIA-8: 配置缺省关闭，仅开启且给定 targetWindowId 时补默认端口', async () => {
  await withOfflineGlm(async () => {
    const resolved = (ConfigSchema as unknown as (input: unknown) => Config)({});
    assert.equal(resolved.autonomyUiaPerception, false);

    const off: RuntimeDeps = { targetWindowId: 'win32:4242' };
    buildAutonomyStack(stackConfig({ autonomyUiaPerception: false }), off);
    assert.equal(off.uiaElements, undefined);

    const noTarget: RuntimeDeps = {};
    buildAutonomyStack(stackConfig({ autonomyUiaPerception: true }), noTarget);
    assert.equal(noTarget.uiaElements, undefined);

    const disabled: RuntimeDeps = { targetWindowId: 'win32:4242', uiaElements: null };
    buildAutonomyStack(stackConfig({ autonomyUiaPerception: true }), disabled);
    assert.equal(disabled.uiaElements, null, '显式 null 禁用默认 UIA 接线');

    const calls: unknown[] = [];
    const tree = {
      elements: [
        uia('window', 'Target', { x: 0.05, y: 0.1, width: 0.5, height: 0.6 }),
        uia('edit', 'Report', { x: 0.1, y: 0.2, width: 0.3, height: 0.1 }),
      ],
      funnel_depth: 'L1' as const, fault: null, captured_at: 1, l3_invoked: false,
    };
    physicalBackend._setAdapterForTests({
      getUiTree: async (args: unknown) => { calls.push(args); return { ok: true, value: tree }; },
    } as never);
    try {
      const enabled: RuntimeDeps = { targetWindowId: 'win32:4242' };
      buildAutonomyStack(stackConfig({ autonomyUiaPerception: true }), enabled);
      assert.equal(typeof enabled.uiaElements, 'function');
      const result = await enabled.uiaElements!({ width: 1000, height: 500 });
      assert.deepEqual(calls, [{
        source: 'tree', funnelCeiling: 'L1', deepL1: true, windowId: 'win32:4242',
      }]);
      assert.ok(result && !Array.isArray(result));
      assert.deepEqual(result.windowRect, { x0: 50, y0: 50, x1: 550, y1: 350 });
      assert.deepEqual(result.elements.map(e => [e.label, e.role, e.bbox]), [
        ['Report', 'input', { x0: 100, y0: 100, x1: 400, y1: 150 }],
      ]);

      physicalBackend._setAdapterForTests({
        getUiTree: async () => ({
          ok: true,
          value: { ...tree, fault: { source: 'L1', detail: 'uia unavailable' } },
        }),
      } as never);
      assert.equal(await enabled.uiaElements!({ width: 1000, height: 500 }), null);

      const own = async (): Promise<LocalElement[] | null> => [];
      const explicit: RuntimeDeps = { targetWindowId: 'win32:4242', uiaElements: own };
      buildAutonomyStack(stackConfig({ autonomyUiaPerception: true }), explicit);
      assert.equal(explicit.uiaElements, own, '显式端口优先，默认端口不得覆盖');
    } finally {
      physicalBackend._setAdapterForTests(null);
    }
  });
});
