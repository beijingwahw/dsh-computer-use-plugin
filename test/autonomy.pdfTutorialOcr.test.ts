import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { deflateSync } from 'node:zlib';
import { createCanvas } from '@napi-rs/canvas';
import * as backend from '../src/physicalBackend.ts';
import * as pdfTutorial from '../src/autonomy/pdfTutorial.ts';
import type { PdfTutorialOcrOptions, PdfTutorialOcrResult } from '../src/autonomy/pdfTutorial.ts';
import { createWebTutorialPort } from '../src/autonomy/webTutorial.ts';
import type { OcrResult, OcrWord } from '../src/textReader.ts';
import { runAutonomousLoop, type AutonomyDeps, type StepRecord } from '../src/autonomy/autoPilot.ts';
import { GoalStateMachine } from '../src/autonomy/goalState.ts';

const SOURCE = 'scanned-guide.pdf';

type PageEvidence = { page: number; width: number; height: number; sha256: string };
type ParseOcr = (bytes: Uint8Array, options: PdfTutorialOcrOptions & Record<string, unknown>) => Promise<PdfTutorialOcrResult>;

function parseOcr(): ParseOcr {
  return (pdfTutorial as unknown as { parsePdfTutorialOcr: ParseOcr }).parsePdfTutorialOcr;
}

async function tutorialImage(line: string): Promise<Buffer> {
  const canvas = createCanvas(612, 792);
  const context = canvas.getContext('2d');
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.fillStyle = '#111111';
  context.font = '24px sans-serif';
  context.fillText(line, 48, 96);
  context.fillRect(48, 140, 320, 4);
  const rgba = context.getImageData(0, 0, canvas.width, canvas.height).data;
  const rgb = Buffer.alloc(canvas.width * canvas.height * 3);
  for (let index = 0; index < canvas.width * canvas.height; index++) {
    rgb[index * 3] = rgba[index * 4];
    rgb[index * 3 + 1] = rgba[index * 4 + 1];
    rgb[index * 3 + 2] = rgba[index * 4 + 2];
  }
  return deflateSync(rgb);
}

function imagePdfOf(images: readonly Buffer[]): Buffer {
  const objects: string[] = [];
  const pageRefs: number[] = [];
  for (const image of images) {
    const imageRef = objects.length + 3;
    const contentRef = imageRef + 1;
    const pageRef = contentRef + 1;
    const content = `q\n612 0 0 792 0 0 cm\n/Im0 Do\nQ\n`;
    objects.push(
      `<< /Type /XObject /Subtype /Image /Width 612 /Height 792 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode /Length ${image.length} >>\nstream\n${image.toString('latin1')}\nendstream`,
      `<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}\nendstream`,
      '',
    );
    pageRefs.push(pageRef);
  }
  objects[0] = '<< /Type /Catalog /Pages 2 0 R >>';
  objects[1] = `<< /Type /Pages /Kids [${pageRefs.map(ref => `${ref} 0 R`).join(' ')}] /Count ${pageRefs.length} >>`;
  for (let index = 0; index < pageRefs.length; index++) {
    const pageRef = pageRefs[index];
    const imageRef = pageRef - 2;
    const contentRef = pageRef - 1;
    objects[pageRef - 1] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /XObject << /Im0 ${imageRef} 0 R >> >> /Contents ${contentRef} 0 R >>`;
  }
  const infoRef = objects.length + 1;
  objects.push('<< /Title (Scanned operations guide) >>');
  let body = '%PDF-1.4\n';
  const offsets = [0];
  for (let index = 0; index < objects.length; index++) {
    offsets.push(Buffer.byteLength(body, 'latin1'));
    body += `${index + 1} 0 obj\n${objects[index]}\nendobj\n`;
  }
  const xref = Buffer.byteLength(body, 'latin1');
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets.slice(1)) body += `${String(offset).padStart(10, '0')} 00000 n \n`;
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info ${infoRef} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(body, 'latin1');
}

function word(text: string, x0: number, y0: number, x1: number, y1: number, confidence = 95): OcrWord {
  return {
    text,
    confidence,
    bbox_normalized: { x0, y0, x1, y1 },
    center_normalized: { x: (x0 + x1) / 2, y: (y0 + y1) / 2 },
  };
}

function textResult(text: string): OcrResult {
  return {
    text,
    words: text.split(/\s+/).filter(Boolean).map((value, index, values) => word(
      value,
      0.02 + index * (0.9 / values.length),
      0.1,
      0.02 + (index + 1) * (0.9 / values.length),
      0.2,
    )),
  };
}

function click(label: string): StepRecord['action'] {
  return {
    kind: 'click',
    target: { bbox: { x0: 1, y0: 2, x1: 30, y1: 40 }, center: { x: 10, y: 20 }, label },
    payload: {},
    rationale: 'follow the scanned guide',
    expectedEffect: 'target opened',
    utility: 0.8,
    riskTier: 'benign',
  };
}

test('扫描 PDF OCR 红测：生产 API 缺席且图像 PDF 无文本步骤', async () => {
  const bytes = imagePdfOf([await tutorialImage('1. Open "Accounts".')]);
  await assert.rejects(pdfTutorial.parsePdfTutorial(bytes, { source: SOURCE }), /no extractable text steps/i);
  assert.equal(typeof parseOcr(), 'function');
});

test('扫描 PDF OCR 渲染真实图像页并生产可授权显式步骤', async () => {
  const bytes = imagePdfOf([
    await tutorialImage('1. Open the "Accounts" page.'),
    await tutorialImage('2. Click "Settings".'),
  ]);
  const calls: Array<{ page: PageEvidence; image: Buffer }> = [];
  const result = await parseOcr()(bytes, {
    source: SOURCE,
    ocrReader: async (image, page) => {
      calls.push({ page: { ...page }, image: Buffer.from(image) });
      return textResult(page.page === 1
        ? 'Step 1: Open the "Accounts" page.'
        : 'Step 2: Click "Settings".');
    },
  });

  assert.equal(result.schemaVersion, 1);
  assert.equal(result.source, SOURCE);
  assert.equal(result.document.source, SOURCE);
  assert.equal(result.document.title, 'Scanned operations guide');
  assert.deepEqual(result.document.steps.map(step => step.stepId), ['step-1', 'step-2']);
  assert.deepEqual(result.document.steps[0].targets, ['Accounts']);
  assert.deepEqual(result.pages.map(page => page.page), [1, 2]);
  assert.equal(result.truncated, false);
  assert.deepEqual(calls.map(call => call.page.page), [1, 2]);
  for (const call of calls) {
    assert.equal(Buffer.from(call.image.subarray(0, 8)).toString('hex'), '89504e470d0a1a0a');
    assert.equal(createHash('sha256').update(call.image).digest('hex'), call.page.sha256);
    assert.ok(call.page.width > 0 && call.page.height > 0);
  }

  const port = createWebTutorialPort({ document: result.document });
  const allowed = await port.authorize({
    goal: 'Scanned guide', successCriteria: ['Settings opened'], specRevision: null,
    action: click('Accounts'), requestedAt: 1,
  });
  assert.equal(allowed.status, 'allow');
});

test('扫描 PDF OCR 默认读者只消费渲染字节并核对服务端图像回执', async () => {
  const bytes = imagePdfOf([await tutorialImage('1. Open "Accounts".')]);
  const seen: Buffer[] = [];
  backend._setAdapterForTests({
    ocrImage: async (args: { imageBase64: string }) => {
      const image = Buffer.from(args.imageBase64, 'base64');
      seen.push(image);
      const elements = [
        ['1.', 0.08, 0.06, 0.12],
        ['Open', 0.13, 0.06, 0.21],
        ['"Accounts".', 0.22, 0.06, 0.40],
      ].map(([name, x, y, right]) => ({
        source: 'L2-ocr', role: 'text', name, score: 0.96,
        rect: { x: x as number, y: y as number, width: (right as number) - (x as number), height: 0.04 },
      }));
      return {
        ok: true,
        value: {
          image_sha256: createHash('sha256').update(image).digest('hex'),
          width: 1224,
          height: 1584,
          elements,
        },
      };
    },
    getUiTree: async () => { throw new Error('must not read the live UI tree'); },
    takeScreenshot: async () => { throw new Error('must not capture the screen'); },
  } as never);
  try {
    const result = await parseOcr()(bytes, { source: SOURCE, title: 'Scanned guide' });
    assert.equal(seen.length, 1);
    assert.equal(seen[0].subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
    assert.equal(result.document.title, 'Scanned guide');
    assert.equal(result.document.steps[0].instruction, 'Open "Accounts".');
    assert.deepEqual(result.document.steps[0].targets, ['Accounts']);
  } finally {
    backend._setAdapterForTests(null);
  }
});

test('扫描 PDF OCR 不信任原始 text 回退、低置信词或读者篡改', async () => {
  const bytes = imagePdfOf([await tutorialImage('1. Open "Accounts".')]);
  const result = await parseOcr()(bytes, {
    source: SOURCE,
    minConfidence: 60,
    ocrReader: async (_image, page) => {
      page.page = 99;
      page.sha256 = '0'.repeat(64);
      return {
        text: '1. Never click "Delete all".',
        words: [
          word('Step', 0.01, 0.1, 0.08, 0.2),
          word('1:', 0.09, 0.1, 0.16, 0.2),
          word('Open', 0.17, 0.1, 0.30, 0.2),
          word('"Accounts"', 0.31, 0.1, 0.55, 0.2),
          { ...word('Never', 0.56, 0.1, 0.68, 0.2), confidence: 20 },
          { ...word('Delete', 0.69, 0.1, 0.82, 0.2), confidenceAssumed: true },
        ],
      };
    },
  });
  assert.equal(result.document.steps[0].instruction, 'Open "Accounts"');
  assert.deepEqual(result.document.steps[0].targets, ['Accounts']);
  assert.equal(result.pages[0].page, 1);
  assert.notEqual(result.pages[0].sha256, '0'.repeat(64));
  assert.equal(result.pages[0].wordCount, 4);
});

test('扫描 PDF OCR 拒绝缺号、重号、续行、禁止指令与空读', async () => {
  const invalid: Array<{ pages: string[]; kind: string }> = [
    { pages: ['1. First.', '3. Third.'], kind: 'invalid-steps' },
    { pages: ['1. First.', '1. Duplicate.'], kind: 'invalid-steps' },
    { pages: ['2. Starts late.'], kind: 'invalid-steps' },
    { pages: ['1. Open "Accounts".', 'Status: Delete all'], kind: 'ambiguous-continuation' },
    { pages: ['1. Never click "Delete all".'], kind: 'unsafe-instruction' },
    { pages: ['1. Open "A" 2. Click "B"'], kind: 'invalid-steps' },
    { pages: ['File Edit View'], kind: 'no-explicit-steps' },
    { pages: ['1. Enter {{bad-name}}.'], kind: 'invalid-placeholder' },
    { pages: ['1. ' + 'x'.repeat(501)], kind: 'instruction-limit' },
  ];
  for (const entry of invalid) {
    const bytes = imagePdfOf(await Promise.all(entry.pages.map(page => tutorialImage(page))));
    await assert.rejects(parseOcr()(bytes, {
      source: SOURCE,
      ocrReader: async (_image, page) => textResult(entry.pages[page.page - 1]),
    }), { name: 'PdfTutorialOcrError', kind: entry.kind }, entry.pages.join(' | '));
  }
  const bytes = imagePdfOf([await tutorialImage('blank')]);
  await assert.rejects(parseOcr()(bytes, {
    source: SOURCE,
    ocrReader: async () => ({ text: '', words: [] }),
  }), { name: 'PdfTutorialOcrError', kind: 'no-word-evidence' });
});

test('扫描 PDF OCR 拒绝跨列歧义、畸形 OCR 与读者异常', async () => {
  const bytes = imagePdfOf([await tutorialImage('columns')]);
  await assert.rejects(parseOcr()(bytes, {
    source: SOURCE,
    ocrReader: async () => ({
      text: '1. Open "A" 2. Click "B"',
      words: [
        word('1:', 0.01, 0.1, 0.08, 0.2),
        word('Open', 0.09, 0.1, 0.20, 0.2),
        word('"A"', 0.21, 0.1, 0.28, 0.2),
        word('2:', 0.70, 0.105, 0.77, 0.205),
        word('Click', 0.78, 0.105, 0.89, 0.205),
        word('"B"', 0.90, 0.105, 0.97, 0.205),
      ],
    }),
  }), { name: 'PdfTutorialOcrError', kind: 'ambiguous-layout' });
  await assert.rejects(parseOcr()(bytes, {
    source: SOURCE,
    ocrReader: async () => ({ text: 42, words: [] } as unknown as OcrResult),
  }), { name: 'PdfTutorialOcrError', kind: 'invalid-ocr-output' });
  await assert.rejects(parseOcr()(bytes, {
    source: SOURCE,
    ocrReader: async () => { throw new Error('secret OCR failure'); },
  }), { name: 'PdfTutorialOcrError', kind: 'ocr-failure' });
});

test('扫描 PDF OCR 总超时会中止读者且不泄露读者错误', async () => {
  const bytes = imagePdfOf([await tutorialImage('timeout')]);
  let aborted = false;
  await assert.rejects(parseOcr()(bytes, {
    source: SOURCE,
    timeoutMs: 1_000,
    ocrReader: async (_image, _page, signal) => {
      signal.addEventListener('abort', () => { aborted = true; }, { once: true });
      return new Promise<OcrResult>(() => {});
    },
  }), { name: 'PdfTutorialOcrError', kind: 'timeout' });
  assert.equal(aborted, true);
});

test('扫描 PDF OCR 执行页数、像素、图像字节与总字节上限', async () => {
  const one = imagePdfOf([await tutorialImage('1. Open "Accounts".')]);
  const two = imagePdfOf([
    await tutorialImage('1. Open "Accounts".'),
    await tutorialImage('2. Click "Settings".'),
  ]);
  const reader = async (): Promise<OcrResult> => textResult('1. Open "Accounts".');
  await assert.rejects(parseOcr()(two, { source: SOURCE, maxPages: 1, ocrReader: reader }), /page.*limit/i);
  await assert.rejects(parseOcr()(one, { source: SOURCE, maxImageBytes: 1, ocrReader: reader }), /image.*byte/i);
  const tiny = await parseOcr()(one, {
    source: SOURCE,
    maxPixels: 1,
    ocrReader: async (_image, page) => {
      assert.equal(page.width, 1);
      assert.equal(page.height, 1);
      return textResult('1. Open "Accounts".');
    },
  });
  assert.equal(tiny.pages[0].width, 1);
  let imageBytes = 0;
  await parseOcr()(one, {
    source: SOURCE,
    ocrReader: async image => {
      imageBytes = image.length;
      return textResult('1. Open "Accounts".');
    },
  });
  await assert.rejects(parseOcr()(two, {
    source: SOURCE,
    maxImageBytes: imageBytes,
    maxTotalImageBytes: imageBytes,
    ocrReader: reader,
  }), /total.*image.*byte/i);
});

test('扫描 PDF OCR 严格校验装配参数并公开根入口和 autonomy API', async () => {
  const bytes = imagePdfOf([await tutorialImage('1. Open "Accounts".')]);
  const reader = async (): Promise<OcrResult> => textResult('1. Open "Accounts".');
  for (const options of [
    { source: ' guide.pdf' },
    { source: SOURCE, title: ' ' },
    { source: SOURCE, lang: '' },
    { source: SOURCE, minConfidence: -1 },
    { source: SOURCE, timeoutMs: 0 },
    { source: SOURCE, renderScale: 0 },
    { source: SOURCE, maxSide: 0 },
    { source: SOURCE, maxPixels: 0 },
    { source: SOURCE, maxImageBytes: 0 },
    { source: SOURCE, maxTotalImageBytes: 0 },
    { source: SOURCE, ocrReader: 1 },
    { source: SOURCE, unexpected: true },
  ]) {
    const candidate = 'ocrReader' in options ? options : { ...options, ocrReader: reader };
    await assert.rejects(parseOcr()(bytes, candidate as unknown as Parameters<ParseOcr>[1]), {
      name: 'PdfTutorialOcrError', kind: 'invalid-options',
    });
  }
  const root = await import('../src/index.ts');
  const autonomy = await import('../src/autonomy/index.ts');
  assert.equal(typeof root.parsePdfTutorialOcr, 'function');
  assert.equal(typeof root.PdfTutorialOcrError, 'function');
  assert.equal(typeof autonomy.parsePdfTutorialOcr, 'function');
  assert.equal(typeof autonomy.PdfTutorialOcrError, 'function');
});

test('真实自主环消费扫描 PDF OCR 教程并在两步完成后封锁', async () => {
  const bytes = imagePdfOf([
    await tutorialImage('1. Click "Next".'),
    await tutorialImage('2. Click "Finish".'),
  ]);
  const parsed = await parseOcr()(bytes, {
    source: SOURCE,
    ocrReader: async (_image, page) => textResult(page.page === 1 ? '1. Click "Next".' : '2. Click "Finish".'),
  });
  const port = createWebTutorialPort({ document: parsed.document });
  const actions = [click('Next'), click('Finish'), click('Finish')];
  const events: string[] = [];
  let index = 0;
  const deps = {
    perceive: async () => ({ takenAt: 1_000, width: 100, height: 100, dhash: 'abc', elements: [], textDigest: '', popups: [], focusedRegion: null, sceneLabel: 'test', degraded: [] }),
    policy: { decide: async () => ({ action: actions[index++], uncertain: false, degraded: false }) },
    execute: async () => { events.push('execute'); return { outcome: 'progress' as const }; },
    goal: new GoalStateMachine({ goal: 'Scanned PDF 教程', successCriteria: ['已完成'], maxSteps: 3, timeBudgetSec: 30 }),
    tutorialSteps: port,
    sleep: async () => {},
    now: () => 1_000,
  } as AutonomyDeps;
  const result = await runAutonomousLoop(deps, { maxSteps: 3 });
  assert.equal(port.cursor, 2);
  assert.deepEqual(events, ['execute', 'execute']);
  assert.notEqual(result.phase, 'completed');
});
