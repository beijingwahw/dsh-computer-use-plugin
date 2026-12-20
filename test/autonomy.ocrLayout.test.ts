import { test } from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import {
  detectRectangles,
  groupOcrLines,
  inferOcrRoleHints,
  type GrayFrame,
} from '../src/autonomy/ocrLayout.ts';
import { composeSnapshot } from '../src/autonomy/worldSnapshot.ts';
import { createPerceive } from '../src/autonomy/runtime.perceive.ts';
import { resetGlmClient } from '../src/vlm/index.ts';
import type { RuntimeWord } from '../src/autonomy/runtime.types.ts';

const word = (label: string, x0: number, y0: number, x1: number, y1: number, confidence = 0.95): RuntimeWord => ({
  label, bbox: { x0, y0, x1, y1 }, confidence,
});

async function formPng(): Promise<Buffer> {
  const svg = `<svg width="400" height="240" xmlns="http://www.w3.org/2000/svg">
    <rect width="400" height="240" fill="#d8d8d8"/>
    <rect x="40" y="50" width="260" height="40" fill="#ffffff" stroke="#202020" stroke-width="2"/>
    <rect x="40" y="130" width="140" height="40" fill="#efefef" stroke="#202020" stroke-width="2"/>
  </svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}

async function stackedFormPng(): Promise<Buffer> {
  const svg = `<svg width="400" height="320" xmlns="http://www.w3.org/2000/svg">
    <rect width="400" height="320" fill="#d8d8d8"/>
    <rect x="40" y="50" width="260" height="40" fill="#ffffff" stroke="#202020" stroke-width="2"/>
    <rect x="40" y="150" width="260" height="40" fill="#ffffff" stroke="#202020" stroke-width="2"/>
    <rect x="40" y="250" width="140" height="40" fill="#efefef" stroke="#202020" stroke-width="2"/>
  </svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}

async function sideBySideFormPng(): Promise<Buffer> {
  const svg = `<svg width="500" height="240" xmlns="http://www.w3.org/2000/svg">
    <rect width="500" height="240" fill="#d8d8d8"/>
    <rect x="40" y="50" width="180" height="40" fill="#ffffff" stroke="#202020" stroke-width="2"/>
    <rect x="280" y="50" width="180" height="40" fill="#ffffff" stroke="#202020" stroke-width="2"/>
    <rect x="40" y="150" width="140" height="40" fill="#efefef" stroke="#202020" stroke-width="2"/>
  </svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}

async function labelLeftFormPng(): Promise<Buffer> {
  const svg = `<svg width="500" height="240" xmlns="http://www.w3.org/2000/svg">
    <rect width="500" height="240" fill="#d8d8d8"/>
    <rect x="150" y="40" width="260" height="40" fill="#ffffff" stroke="#202020" stroke-width="2"/>
    <rect x="150" y="120" width="260" height="40" fill="#ffffff" stroke="#202020" stroke-width="2"/>
    <rect x="150" y="190" width="140" height="40" fill="#efefef" stroke="#202020" stroke-width="2"/>
  </svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}

async function withOfflineGlm<T>(fn: () => Promise<T>): Promise<T> {
  const keys = ['GLM_API_KEY', 'ZHIPUAI_API_KEY', 'ZAI_API_KEY'] as const;
  const saved = keys.map(k => [k, process.env[k]] as const);
  try {
    for (const k of keys) delete process.env[k];
    resetGlmClient();
    return await fn();
  } finally {
    for (const [k, v] of saved) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    resetGlmClient();
  }
}

test('OCR-1: 行分组按垂直重叠聚合同排词，保持从左到右确定性', () => {
  const lines = groupOcrLines([
    word('REPORT', 40, 20, 95, 38),
    word('NAME', 100, 21, 150, 38),
    word('SAVE', 40, 140, 80, 158),
    word('REPORT', 85, 141, 140, 158),
  ]);
  assert.deepEqual(lines.map(l => l.label), ['REPORT NAME', 'SAVE REPORT']);
  assert.deepEqual(lines[0].bbox, { x0: 40, y0: 20, x1: 150, y1: 38 });
  assert.deepEqual(lines[0].wordIndexes, [0, 1]);
});

test('OCR-2: 像素边框检测返回输入区与按钮区两个矩形', async () => {
  const png = await formPng();
  const { data, info } = await sharp(png).grayscale().raw().toBuffer({ resolveWithObject: true });
  const frame: GrayFrame = { width: info.width, height: info.height, data };
  const rects = detectRectangles(frame);
  assert.ok(rects.some(r => r.x0 === 40 && r.y0 === 50 && r.x1 === 300 && r.y1 === 90), JSON.stringify(rects));
  assert.ok(rects.some(r => r.x0 === 40 && r.y0 === 130 && r.x1 === 180 && r.y1 === 170), JSON.stringify(rects));
});

test('OCR-2b: 低对比度浅色输入框边框仍可检测', async () => {
  const png = await sharp({ create: { width: 400, height: 240, channels: 3, background: '#f0f0f0' } })
    .composite([{ input: Buffer.from('<svg width="400" height="240" xmlns="http://www.w3.org/2000/svg"><rect x="40" y="50" width="260" height="40" fill="#ffffff" stroke="#dfdfdf" stroke-width="1"/></svg>') }])
    .png().toBuffer();
  const { data, info } = await sharp(png).grayscale().raw().toBuffer({ resolveWithObject: true });
  const rects = detectRectangles({ width: info.width, height: info.height, data });
  assert.ok(rects.some(r => Math.abs(r.x0 - 40) <= 1 && Math.abs(r.y0 - 50) <= 1 && Math.abs(r.x1 - 300) <= 1 && Math.abs(r.y1 - 90) <= 1), JSON.stringify(rects));
});

test('OCR-3: 标签下方矩形产 input，紧凑文字被矩形包围产 button', async () => {
  const png = await formPng();
  const hints = await inferOcrRoleHints(png, [
    word('REPORT NAME', 40, 20, 150, 32),
    word('SAVE REPORT', 55, 142, 165, 154),
  ], 400, 240);
  assert.deepEqual(hints.map(h => [h.label, h.role]), [
    ['REPORT NAME', 'input'],
    ['SAVE REPORT', 'button'],
  ]);
  assert.deepEqual(hints[0].bbox, { x0: 40, y0: 50, x1: 300, y1: 90 });
  assert.deepEqual(hints[1].bbox, { x0: 40, y0: 130, x1: 180, y1: 170 });
  assert.deepEqual(hints[0].wordIndexes, [0]);
  assert.deepEqual(hints[1].wordIndexes, [1]);
});

test('OCR-3b: 控件来源框直接产提示，短标签不再被宽度启发式误杀', async () => {
  const png = await formPng();
  const hints = await inferOcrRoleHints(png, [{
    ...word('NAME', 40, 20, 150, 32),
    controlBbox: { x0: 40, y0: 50, x1: 300, y1: 90 },
  }], 400, 240);
  assert.deepEqual(hints.map(hint => [hint.label, hint.role, hint.bbox]), [
    ['NAME', 'button', { x0: 40, y0: 50, x1: 300, y1: 90 }],
  ]);
});

test('OCR-4: 无矩形正文与过远标签不产角色提示', async () => {
  const png = await sharp({ create: { width: 400, height: 240, channels: 3, background: '#d8d8d8' } }).png().toBuffer();
  assert.deepEqual(await inferOcrRoleHints(png, [word('普通正文说明', 20, 20, 380, 80)], 400, 240), []);
  const form = await formPng();
  assert.deepEqual(await inferOcrRoleHints(form, [word('REPORT NAME', 40, 5, 150, 20)], 400, 240), []);
});

test('OCR-5: 本地 input 角色穿过 composeSnapshot，VLM 融合角色仍优先', () => {
  const local = { label: 'REPORT NAME', role: 'input', bbox: { x0: 40, y0: 50, x1: 300, y1: 90 }, confidence: 0.9 };
  const solo = composeSnapshot({ width: 400, height: 240, ocrText: 'REPORT NAME', localElements: [local] });
  assert.equal(solo.elements[0].role, 'input');
  assert.equal(solo.elements[0].interactive, true);

  const vlm = { id: 'v1', label: 'REPORT NAME', role: 'button', bbox: { x0: 40, y0: 50, x1: 300, y1: 90 }, center: { x: 170, y: 70 }, confidence: 0.9, source: 'vlm' as const };
  const fused = composeSnapshot({ width: 400, height: 240, ocrText: 'REPORT NAME', vlmElements: [vlm], localElements: [local] });
  assert.equal(fused.elements[0].source, 'fusion');
  assert.equal(fused.elements[0].role, 'button');

  const unmatched = composeSnapshot({
    width: 400, height: 240, ocrText: 'REPORT NAME',
    vlmElements: [{ ...vlm, bbox: { x0: 300, y0: 10, x1: 390, y1: 50 }, center: { x: 345, y: 30 } }],
    localElements: [local],
  });
  assert.equal(unmatched.elements.find(e => e.source === 'local')?.role, 'input');
});

test('OCR-6: createPerceive 默认从真实像素推断角色，无 VLM 也可供 type 策略', async () => {
  await withOfflineGlm(async () => {
    const png = await formPng();
    const perceive = createPerceive({
      capture: async () => png,
      imageSize: async () => ({ width: 400, height: 240 }),
      dhashOf: async () => 'ab'.repeat(16),
      readWords: async () => [
        word('REPORT NAME', 40, 20, 150, 32),
        word('SAVE REPORT', 55, 142, 165, 154),
      ],
      groundVlm: async () => [],
      now: () => 1234,
    });
    const snap = await perceive();
    assert.deepEqual(snap.elements.map(e => [e.label, e.role, e.interactive]), [
      ['REPORT NAME', 'input', true],
      ['SAVE REPORT', 'button', true],
    ]);
    assert.ok(snap.notes?.includes('ocr-role-inferred'));
  });
});

test('OCR-6b: createPerceive uses structured local geometry to refine a wrong same-label VLM box', async () => {
  await withOfflineGlm(async () => {
    const png = await formPng();
    const perceive = createPerceive({
      capture: async () => png,
      imageSize: async () => ({ width: 400, height: 240 }),
      dhashOf: async () => 'ab'.repeat(16),
      readWords: async () => [
        word('REPORT NAME', 40, 20, 150, 32),
        word('SAVE REPORT', 55, 142, 165, 154),
      ],
      groundVlm: async () => [{
        id: 'v1',
        label: 'REPORT NAME',
        role: 'input',
        bbox: { x0: 300, y0: 10, x1: 390, y1: 50 },
        center: { x: 345, y: 30 },
        confidence: 0.8,
        source: 'vlm',
      }],
      now: () => 1234,
    });
    const snap = await perceive();
    const refined = snap.elements.find(element => element.label === 'REPORT NAME');
    assert.ok(refined);
    assert.deepEqual(refined.bbox, { x0: 40, y0: 50, x1: 300, y1: 90 });
    assert.equal(refined.role, 'input');
    assert.equal(refined.source, 'fusion');
    assert.ok(snap.notes?.includes('vlm-local-refined:1'));
  });
});

test('OCR-7: 像素推断失败诚实降级为旧 local unknown 路径', async () => {
  await withOfflineGlm(async () => {
    const perceive = createPerceive({
      capture: async () => Buffer.from('not-an-image'),
      imageSize: async () => ({ width: 400, height: 240 }),
      dhashOf: async () => 'ab'.repeat(16),
      readWords: async () => [word('REPORT NAME', 40, 20, 150, 38)],
      groundVlm: async () => [],
      now: () => 1234,
    });
    const snap = await perceive();
    assert.equal(snap.elements[0].role, 'unknown');
    assert.equal(snap.elements[0].interactive, null);
  });
});

test('OCR-8: 同一水平行的并排标签按大间距切分，普通词间空格不切', () => {
  const lines = groupOcrLines([
    word('REPORT NAME', 40, 20, 150, 32),
    word('OWNER', 280, 20, 340, 32),
    word('SAVE REPORT', 55, 262, 165, 274),
  ]);
  assert.deepEqual(lines.map(l => l.label), ['REPORT NAME', 'OWNER', 'SAVE REPORT']);
  assert.deepEqual(lines.map(l => l.wordIndexes), [[0], [1], [2]]);
});

test('OCR-9: 上下与并排多输入框分别配对到正确矩形', async () => {
  const stacked = await inferOcrRoleHints(await stackedFormPng(), [
    word('REPORT NAME', 40, 20, 150, 32),
    word('OWNER', 40, 120, 100, 132),
    word('SAVE REPORT', 55, 262, 165, 274),
  ], 400, 320);
  assert.deepEqual(stacked.map(h => [h.label, h.role, h.bbox]), [
    ['REPORT NAME', 'input', { x0: 40, y0: 50, x1: 300, y1: 90 }],
    ['OWNER', 'input', { x0: 40, y0: 150, x1: 300, y1: 190 }],
    ['SAVE REPORT', 'button', { x0: 40, y0: 250, x1: 180, y1: 290 }],
  ]);

  const side = await inferOcrRoleHints(await sideBySideFormPng(), [
    word('REPORT NAME', 40, 20, 150, 32),
    word('OWNER', 280, 20, 340, 32),
    word('SAVE REPORT', 55, 162, 165, 174),
  ], 500, 240);
  assert.deepEqual(side.map(h => [h.label, h.role, h.bbox]), [
    ['REPORT NAME', 'input', { x0: 40, y0: 50, x1: 220, y1: 90 }],
    ['OWNER', 'input', { x0: 280, y0: 50, x1: 460, y1: 90 }],
    ['SAVE REPORT', 'button', { x0: 40, y0: 150, x1: 180, y1: 190 }],
  ]);
});

test('OCR-10: 标签在左、输入在右按同行右侧矩形配对', async () => {
  const hints = await inferOcrRoleHints(await labelLeftFormPng(), [
    word('REPORT NAME', 40, 48, 140, 60),
    word('OWNER', 40, 128, 100, 140),
    word('SAVE REPORT', 165, 202, 275, 214),
  ], 500, 240);
  assert.deepEqual(hints.map(h => [h.label, h.role, h.bbox]), [
    ['REPORT NAME', 'input', { x0: 150, y0: 40, x1: 410, y1: 80 }],
    ['OWNER', 'input', { x0: 150, y0: 120, x1: 410, y1: 160 }],
    ['SAVE REPORT', 'button', { x0: 150, y0: 190, x1: 290, y1: 230 }],
  ]);
});

test('OCR-11: createPerceive 保留多字段角色与顺序', async () => {
  await withOfflineGlm(async () => {
    const perceive = createPerceive({
      capture: async () => sideBySideFormPng(),
      imageSize: async () => ({ width: 500, height: 240 }),
      dhashOf: async () => 'ab'.repeat(16),
      readWords: async () => [
        word('REPORT NAME', 40, 20, 150, 32),
        word('OWNER', 280, 20, 340, 32),
        word('SAVE REPORT', 55, 162, 165, 174),
      ],
      groundVlm: async () => [],
      now: () => 1234,
    });
    const snap = await perceive();
    assert.deepEqual(snap.elements.map(e => [e.label, e.role, e.interactive]), [
      ['REPORT NAME', 'input', true],
      ['OWNER', 'input', true],
      ['SAVE REPORT', 'button', true],
    ]);
  });
});

test('OCR-12: 标签在输入框右侧时不反向配对', async () => {
  const png = await sharp({ create: { width: 500, height: 120, channels: 3, background: '#d8d8d8' } })
    .composite([{ input: Buffer.from('<svg width="500" height="120" xmlns="http://www.w3.org/2000/svg"><rect x="40" y="40" width="260" height="40" fill="#ffffff" stroke="#202020" stroke-width="2"/></svg>') }])
    .png().toBuffer();
  assert.deepEqual(await inferOcrRoleHints(png, [word('REPORT NAME', 320, 48, 420, 62)], 500, 120), []);
});

test('OCR-13: 更近的右侧输入区压过下方按钮矩形', async () => {
  const svg = `<svg width="500" height="320" xmlns="http://www.w3.org/2000/svg">
    <rect width="500" height="320" fill="#d8d8d8"/>
    <rect x="150" y="40" width="260" height="40" fill="#ffffff" stroke="#202020" stroke-width="2"/>
    <rect x="40" y="85" width="140" height="40" fill="#efefef" stroke="#202020" stroke-width="2"/>
  </svg>`;
  const png = await sharp(Buffer.from(svg)).png().toBuffer();
  const hints = await inferOcrRoleHints(png, [
    word('NOTE', 40, 48, 100, 60),
    word('SAVE REPORT', 55, 97, 165, 109),
  ], 500, 320);
  assert.deepEqual(hints.map(h => [h.label, h.role, h.bbox]), [
    ['NOTE', 'input', { x0: 150, y0: 40, x1: 410, y1: 80 }],
    ['SAVE REPORT', 'button', { x0: 40, y0: 85, x1: 180, y1: 125 }],
  ]);
});

test('OCR-14: 宽标签的 1.3 倍输入框不得被拒配并转占下方字段', async () => {
  const svg = `<svg width="500" height="500" xmlns="http://www.w3.org/2000/svg">
    <rect width="500" height="500" fill="#d8d8d8"/>
    <rect x="76" y="123" width="187" height="25" fill="#ffffff" stroke="#202020" stroke-width="2"/>
    <rect x="139" y="179" width="349" height="27" fill="#ffffff" stroke="#202020" stroke-width="2"/>
  </svg>`;
  const png = await sharp(Buffer.from(svg)).png().toBuffer();
  const hints = await inferOcrRoleHints(png, [
    word('RFPORTNAME', 77, 107, 221, 125),
    word('NOTE', 75, 188, 134, 213),
  ], 500, 500);
  assert.deepEqual(hints.map(h => [h.label, h.role, h.bbox]), [
    ['RFPORTNAME', 'input', { x0: 76, y0: 123, x1: 263, y1: 148 }],
    ['NOTE', 'input', { x0: 139, y0: 179, x1: 488, y1: 206 }],
  ]);
});

test('OCR-15: 远处窗口标题不得抢占下方字段输入框', async () => {
  const svg = `<svg width="500" height="1000" xmlns="http://www.w3.org/2000/svg">
    <rect width="500" height="1000" fill="#d8d8d8"/>
    <rect x="76" y="123" width="187" height="25" fill="#ffffff" stroke="#202020" stroke-width="2"/>
    <rect x="139" y="179" width="349" height="27" fill="#ffffff" stroke="#202020" stroke-width="2"/>
  </svg>`;
  const png = await sharp(Buffer.from(svg)).png().toBuffer();
  const hints = await inferOcrRoleHints(png, [
    word('1 D-Autonomy Multi 3', 51, 40, 195, 63),
    word('RFPORTNAME', 77, 107, 221, 125),
    word('NOTE', 75, 188, 134, 213),
  ], 500, 1000);
  assert.deepEqual(hints.map(h => [h.label, h.role, h.bbox]), [
    ['RFPORTNAME', 'input', { x0: 76, y0: 123, x1: 263, y1: 148 }],
    ['NOTE', 'input', { x0: 139, y0: 179, x1: 488, y1: 206 }],
  ]);
});

test('OCR-16: 仅与矩形边缘相接的外部文字不得抢占按钮', async () => {
  const svg = `<svg width="1000" height="1000" xmlns="http://www.w3.org/2000/svg">
    <rect width="1000" height="1000" fill="#d8d8d8"/>
    <rect x="79" y="256" width="147" height="37" fill="#efefef" stroke="#202020" stroke-width="2"/>
  </svg>`;
  const png = await sharp(Buffer.from(svg)).png().toBuffer();
  const hints = await inferOcrRoleHints(png, [
    word('控制面', 12, 245, 46, 260),
    word('SAVE REPORT', 83, 262, 219, 286),
  ], 1000, 1000);
  assert.deepEqual(hints.map(h => [h.label, h.role, h.bbox]), [
    ['SAVE REPORT', 'button', { x0: 79, y0: 256, x1: 226, y1: 293 }],
  ]);
});

test('OCR-17: 已占用输入框内的值文本不得转配下方字段', async () => {
  const svg = `<svg width="500" height="500" xmlns="http://www.w3.org/2000/svg">
    <rect width="500" height="500" fill="#d8d8d8"/>
    <rect x="40" y="50" width="260" height="40" fill="#ffffff" stroke="#202020" stroke-width="2"/>
    <rect x="40" y="110" width="260" height="40" fill="#ffffff" stroke="#202020" stroke-width="2"/>
  </svg>`;
  const png = await sharp(Buffer.from(svg)).png().toBuffer();
  const hints = await inferOcrRoleHints(png, [
    word('REPORT NAME', 40, 20, 150, 32),
    word('Q4REPORT', 60, 58, 180, 83),
    word('OWNER', 40, 100, 100, 112),
  ], 500, 500);
  assert.deepEqual(hints.map(h => [h.label, h.role, h.bbox]), [
    ['REPORT NAME', 'input', { x0: 40, y0: 50, x1: 300, y1: 90 }],
    ['OWNER', 'input', { x0: 40, y0: 110, x1: 300, y1: 150 }],
  ]);
});

test('OCR-18: 抗锯齿分散到两列的右边框仍闭合矩形', () => {
  const width = 400;
  const height = 240;
  const data = Buffer.alloc(width * height, 240);
  const put = (x: number, y: number, value: number): void => { data[y * width + x] = value; };
  for (let y = 50; y <= 90; y++) {
    for (let x = 40; x <= 302; x++) put(x, y, 255);
  }
  for (let y = 50; y <= 90; y++) {
    put(40, y, 200);
    put(300, y, 250);
    put(301, y, 245);
  }
  for (let x = 40; x <= 302; x++) {
    put(x, 50, 200);
    put(x, 90, 200);
  }
  const rects = detectRectangles({ width, height, data });
  assert.ok(rects.some(r =>
    r.x0 >= 39 && r.x0 <= 41 && r.y0 >= 49 && r.y0 <= 51 &&
    r.x1 >= 300 && r.x1 <= 303 && r.y1 >= 89 && r.y1 <= 91,
  ), JSON.stringify(rects));
});

test('OCR-19: 抗锯齿横边端点碎片化在最小边带预算内仍闭合', () => {
  const width = 1000;
  const height = 1000;
  const data = Buffer.alloc(width * height, 240);
  const put = (x: number, y: number, value: number): void => { data[y * width + x] = value; };
  for (let y = 200; y <= 236; y++) {
    for (let x = 150; x <= 695; x++) put(x, y, 255);
  }
  for (let x = 150; x <= 695; x++) {
    put(x, 199, 229);
    put(x, 200, 199);
    put(x, 201, 255);
  }
  for (let x = 150; x <= 158; x++) {
    put(x, 235, 255);
    put(x, 236, 240);
  }
  for (let x = 159; x <= 695; x++) {
    put(x, 234, 246);
    put(x, 235, 239);
    put(x, 236, 240);
  }
  for (let y = 200; y <= 236; y++) {
    put(149, y, 240);
    put(150, y, 200);
    put(151, y, 255);
    put(693, y, 255);
    put(694, y, 246);
    put(695, y, 239);
    put(696, y, 240);
  }
  const rects = detectRectangles({ width, height, data });
  assert.ok(rects.some(r =>
    r.x0 >= 149 && r.x0 <= 152 && r.y0 >= 199 && r.y0 <= 202 &&
    r.x1 >= 693 && r.x1 <= 696 && r.y1 >= 234 && r.y1 <= 237,
  ), JSON.stringify(rects));
});

test('OCR-20: 左侧标签与输入框少量重叠时优先真实输入框而非下方按钮', async () => {
  const svg = `<svg width="1000" height="1000" xmlns="http://www.w3.org/2000/svg">
    <rect width="1000" height="1000" fill="#f0f0f0"/>
    <rect x="150" y="200" width="545" height="35" fill="#ffffff" stroke="#202020" stroke-width="2"/>
    <rect x="77" y="282" width="200" height="48" fill="#efefef" stroke="#202020" stroke-width="2"/>
  </svg>`;
  const png = await sharp(Buffer.from(svg)).png().toBuffer();
  const hints = await inferOcrRoleHints(png, [
    word('NOTE', 76, 216, 156, 244),
    word('APPLY REPORT', 75, 288, 272, 321),
  ], 1000, 1000);
  assert.deepEqual(hints.map(h => [h.label, h.role, h.bbox]), [
    ['NOTE', 'input', { x0: 150, y0: 200, x1: 695, y1: 235 }],
    ['APPLY REPORT', 'button', { x0: 77, y0: 282, x1: 277, y1: 330 }],
  ]);
});

test('OCR-21: 宽状态句不得抢占下方真实输入框', async () => {
  const svg = `<svg width="1000" height="1000" xmlns="http://www.w3.org/2000/svg">
    <rect width="1000" height="1000" fill="#f0f0f0"/>
    <rect x="150" y="200" width="545" height="35" fill="#ffffff" stroke="#202020" stroke-width="2"/>
    <rect x="77" y="282" width="200" height="48" fill="#efefef" stroke="#202020" stroke-width="2"/>
  </svg>`;
  const png = await sharp(Buffer.from(svg)).png().toBuffer();
  const hints = await inferOcrRoleHints(png, [
    word('ENTER "Q4 REPORT" REPORT NAME', 50, 150, 350, 190),
    word('NOTE', 76, 216, 156, 244),
    word('APPLY REPORT', 75, 288, 272, 321),
  ], 1000, 1000);
  assert.deepEqual(hints.map(h => [h.label, h.role, h.bbox]), [
    ['NOTE', 'input', { x0: 150, y0: 200, x1: 695, y1: 235 }],
    ['APPLY REPORT', 'button', { x0: 77, y0: 282, x1: 277, y1: 330 }],
  ]);
});
