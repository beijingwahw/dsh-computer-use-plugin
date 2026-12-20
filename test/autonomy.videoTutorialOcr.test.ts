import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { promisify } from 'node:util';
import { resolvePythonBin } from '../src/physicalExecution/pythonBin.ts';
import {
  parseVideoTutorialOcr,
  trackVideoTutorialText,
  VideoTutorialOcrError,
  type VideoTutorialOcrOptions,
  type VideoTutorialTextOptions,
} from '../src/autonomy/videoTutorialOcr.ts';
import { createWebTutorialPort } from '../src/autonomy/webTutorial.ts';
import type { OcrResult, OcrWord } from '../src/textReader.ts';
import type { StepRecord } from '../src/autonomy/autoPilot.ts';

const execFileAsync = promisify(execFile);
let directory: string;
let cuts: Buffer;
let still: Buffer;

async function makeVideo(name: string, values: number[]): Promise<Buffer> {
  const output = join(directory, name);
  const script = [
    'import cv2, numpy as np, sys',
    'values = [int(x) for x in sys.argv[2].split(",")]',
    'writer = cv2.VideoWriter(sys.argv[1], cv2.VideoWriter_fourcc(*"MJPG"), 10.0, (160, 90))',
    'if not writer.isOpened(): raise RuntimeError("MJPG codec unavailable")',
    'try:',
    '    for value in values: writer.write(np.full((90, 160, 3), value, dtype=np.uint8))',
    'finally: writer.release()',
  ].join('\n');
  await execFileAsync(resolvePythonBin(), ['-c', script, output, values.join(',')], {
    cwd: join(process.cwd(), 'python_service'),
    env: { ...process.env, DSH_FORCE_LEGACY_SYSTEM: '1' },
    windowsHide: true,
    timeout: 30_000,
    maxBuffer: 1024 * 1024,
  });
  return readFile(output);
}

function word(
  text: string,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  confidence = 95,
): OcrWord {
  return {
    text,
    confidence,
    bbox_normalized: { x0, y0, x1, y1 },
    center_normalized: { x: (x0 + x1) / 2, y: (y0 + y1) / 2 },
  };
}

function textResult(text: string): OcrResult {
  const lines = text.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  return {
    text,
    words: lines.map((line, index) => word(line, 0.02, 0.05 + index * 0.1, 0.98, 0.12 + index * 0.1)),
  };
}

function locatedTextResult(text: string, x0: number, y0: number, x1: number, y1: number): OcrResult {
  return { text, words: [word(text, x0, y0, x1, y1)] };
}

async function withChildInjection(
  source: string,
  action: () => Promise<void>,
): Promise<void> {
  const site = await mkdtemp(join(directory, 'site-'));
  await writeFile(join(site, 'sitecustomize.py'), source);
  const previousPath = process.env.PYTHONPATH;
  process.env.PYTHONPATH = previousPath ? `${site}${delimiter}${previousPath}` : site;
  try {
    await action();
  } finally {
    if (previousPath === undefined) delete process.env.PYTHONPATH;
    else process.env.PYTHONPATH = previousPath;
    await rm(site, { recursive: true, force: true });
  }
}

function readerFor(frames: Readonly<Record<number, OcrResult>>) {
  const calls: Array<{ frameIndex: number; sha256: string; bytes: Buffer }> = [];
  const reader = async (image: Buffer, frame: { frameIndex: number; sha256: string }): Promise<OcrResult> => {
    calls.push({ frameIndex: frame.frameIndex, sha256: frame.sha256, bytes: Buffer.from(image) });
    return frames[frame.frameIndex] ?? textResult('');
  };
  return { calls, reader };
}

before(async () => {
  directory = await mkdtemp(join(tmpdir(), 'dsh-video-ocr-tutorial-'));
  cuts = await makeVideo('cuts.avi', [0, 0, 0, 0, 255, 255, 255, 255, 0, 0, 0, 0]);
  still = await makeVideo('still.avi', [0, 0, 0, 0]);
});

after(async () => {
  if (directory) await rm(directory, { recursive: true, force: true });
});

test('视频 OCR 教程保留逐帧 JPEG 证据并生产可授权步骤', async () => {
  const injected = readerFor({
    0: textResult('Step 1: Open the "Accounts" page.'),
    4: textResult('Step 2: Enter {{email}}* in the "Email" field.'),
    8: textResult('File Edit View'),
  });
  const result = await parseVideoTutorialOcr(cuts, {
    source: 'accounts.avi',
    title: 'Accounts guide',
    ocrReader: injected.reader,
  });

  assert.equal(result.schemaVersion, 1);
  assert.equal(result.source.name, 'accounts.avi');
  assert.equal(result.source.sha256, createHash('sha256').update(cuts).digest('hex'));
  assert.equal(result.document.source, 'accounts.avi');
  assert.equal(result.document.title, 'Accounts guide');
  assert.deepEqual(result.document.steps.map(step => step.stepId), ['step-1', 'step-2']);
  assert.deepEqual(result.document.steps[0].targets, ['Accounts']);
  assert.deepEqual(result.document.steps[1].fields, [{ name: 'email', label: 'Email', required: true }]);
  assert.deepEqual(result.frames.map(frame => frame.frameIndex), [0, 4, 8]);
  assert.deepEqual(result.frames.map(frame => frame.timeMs), [0, 400, 800]);
  assert.deepEqual(result.frames[0].reasons, ['first']);
  assert.deepEqual(result.frames[1].reasons, ['cut']);
  assert.equal(result.frames[2].text, 'File Edit View');
  assert.equal(result.truncated, false);
  assert.deepEqual(injected.calls.map(call => call.frameIndex), [0, 4, 8]);
  for (const call of injected.calls) {
    assert.equal(Buffer.from(call.bytes.subarray(0, 2)).toString('hex'), 'ffd8');
    assert.equal(createHash('sha256').update(call.bytes).digest('hex'), call.sha256);
  }

  const port = createWebTutorialPort({ document: result.document, inputs: { email: 'ada@example.test' } });
  const action: StepRecord['action'] = {
    kind: 'type',
    target: { bbox: { x0: 1, y0: 2, x1: 30, y1: 40 }, center: { x: 10, y: 20 }, label: 'Email' },
    payload: { text: 'ada@example.test' },
    rationale: '填写邮箱',
    expectedEffect: '已填写',
    utility: 0.8,
    riskTier: 'benign',
  };
  const first = await port.authorize({
    goal: 'Accounts guide', successCriteria: ['已保存'], specRevision: null, action, requestedAt: 1,
  });
  assert.equal(first.status, 'block');
  const click: StepRecord['action'] = {
    kind: 'click',
    target: { bbox: { x0: 1, y0: 2, x1: 30, y1: 40 }, center: { x: 10, y: 20 }, label: 'Accounts' },
    rationale: '打开账户页', expectedEffect: '账户页已打开', utility: 0.8, riskTier: 'benign',
  };
  const allowed = await port.authorize({
    goal: 'Accounts guide', successCriteria: ['已保存'], specRevision: null, action: click, requestedAt: 2,
  });
  assert.equal(allowed.status, 'allow');
});

test('视频 OCR 教程按词坐标重建行并忽略帧前说明', async () => {
  const injected = readerFor({
    0: {
      text: 'ignored raw text',
      words: [
        word('"Accounts"', 0.52, 0.20, 0.62, 0.28),
        word('the', 0.42, 0.20, 0.50, 0.28),
        word('Open', 0.20, 0.20, 0.40, 0.28),
        word('1:', 0.02, 0.20, 0.18, 0.28),
        word('page.', 0.64, 0.20, 0.98, 0.28),
      ],
    },
  });
  const result = await parseVideoTutorialOcr(still, { source: 'still.avi', ocrReader: injected.reader });
  assert.equal(result.document.steps[0].instruction, 'Open the "Accounts" page.');
  assert.deepEqual(result.document.steps[0].targets, ['Accounts']);
  assert.equal(result.frames[0].wordCount, 5);
});

test('视频 OCR 教程拒绝同帧非编号续行，避免 UI 文本升格为动作', async () => {
  const injected = readerFor({
    0: textResult('1. Open "Accounts".\nStatus: "Delete all accounts"'),
  });
  await assert.rejects(
    parseVideoTutorialOcr(still, { source: 'still.avi', ocrReader: injected.reader }),
    { name: 'VideoTutorialOcrError', kind: 'ambiguous-continuation' },
  );
});

test('视频 OCR 教程拒绝否定/禁止指令，避免引文升级为授权目标', async () => {
  for (const text of [
    '1. Never click "Delete all".',
    '1. 不要点击 "Delete all"。',
    '1. 请勿点击 "Delete all"。',
    '1. 不准点击 "Delete all"。',
    '1. 别点击 "Delete all"。',
  ]) {
    const injected = readerFor({ 0: textResult(text) });
    await assert.rejects(
      parseVideoTutorialOcr(still, { source: 'still.avi', ocrReader: injected.reader }),
      { name: 'VideoTutorialOcrError', kind: 'unsafe-instruction' },
    );
  }
});

test('视频 OCR 教程拒绝没有显式编号的 UI 文本与空读', async () => {
  for (const text of ['File Edit View', 'Open the application and click Save']) {
    const injected = readerFor({ 0: textResult(text) });
    await assert.rejects(
      parseVideoTutorialOcr(still, { source: 'still.avi', ocrReader: injected.reader }),
      { name: 'VideoTutorialOcrError', kind: 'no-explicit-steps' },
    );
  }
  const empty = readerFor({ 0: textResult('') });
  await assert.rejects(
    parseVideoTutorialOcr(still, { source: 'still.avi', ocrReader: empty.reader }),
    { name: 'VideoTutorialOcrError', kind: 'no-word-evidence' },
  );
});

test('视频 OCR 教程拒绝空词表回退与跨列多步骤标记', async () => {
  const noWords = readerFor({ 0: { text: '1. Click "Delete all".', words: [] } });
  await assert.rejects(
    parseVideoTutorialOcr(still, { source: 'still.avi', ocrReader: noWords.reader }),
    { name: 'VideoTutorialOcrError', kind: 'no-word-evidence' },
  );
  const columns = readerFor({
    0: {
      text: '1: Open "A" 2: Click "B"',
      words: [
        word('1:', 0.01, 0.10, 0.08, 0.20),
        word('Open', 0.09, 0.10, 0.20, 0.20),
        word('"A"', 0.21, 0.10, 0.28, 0.20),
        word('2:', 0.70, 0.105, 0.77, 0.205),
        word('Click', 0.78, 0.105, 0.89, 0.205),
        word('"B"', 0.90, 0.105, 0.97, 0.205),
      ],
    },
  });
  await assert.rejects(
    parseVideoTutorialOcr(still, { source: 'still.avi', ocrReader: columns.reader }),
    { name: 'VideoTutorialOcrError', kind: 'ambiguous-layout' },
  );
});

test('视频 OCR 教程拒绝缺号、重号、超长与畸形占位符', async () => {
  const invalid = [
    ['1. First.', '3. Third.'],
    ['1. First.', '1. Duplicate.'],
    ['2. Starts late.'],
    ['1. ' + 'x'.repeat(501)],
    ['1. Enter {{bad-name}}.'],
    ['1. ' + Array.from({ length: 33 }, (_, index) => `{{field${index}}}`).join(' ')],
    Array.from({ length: 129 }, (_, index) => `${index + 1}. Step text.`),
  ];
  for (const lines of invalid) {
    const injected = readerFor({ 0: textResult(lines.join('\n')) });
    await assert.rejects(
      parseVideoTutorialOcr(still, { source: 'still.avi', ocrReader: injected.reader }),
      { name: 'VideoTutorialOcrError' },
      lines.join('\n'),
    );
  }
});

test('视频 OCR 教程过滤低置信与假设置信词且不把其余 UI 词升格为步骤', async () => {
  const injected = readerFor({
    0: {
      text: 'Step 1: Open Accounts Tooltip Secret',
      words: [
        word('Step', 0.01, 0.1, 0.10, 0.2, 95),
        word('1:', 0.11, 0.1, 0.18, 0.2, 95),
        word('Open', 0.19, 0.1, 0.32, 0.2, 95),
        word('Accounts', 0.33, 0.1, 0.55, 0.2, 99),
        word('Tooltip', 0.60, 0.4, 0.75, 0.5, 20),
        { ...word('Secret', 0.80, 0.4, 0.95, 0.5, 99), confidenceAssumed: true },
      ],
    },
  });
  const result = await parseVideoTutorialOcr(still, { source: 'still.avi', ocrReader: injected.reader });
  assert.equal(result.document.steps[0].instruction, 'Open Accounts');
  assert.equal(result.frames[0].wordCount, 4);

  const emptyInstruction = readerFor({
    0: {
      text: 'Step 1: Open',
      words: [word('Step', 0.01, 0.1, 0.10, 0.2), word('1:', 0.11, 0.1, 0.18, 0.2), word('Open', 0.19, 0.1, 0.32, 0.2, 20)],
    },
  });
  await assert.rejects(
    parseVideoTutorialOcr(still, { source: 'still.avi', ocrReader: emptyInstruction.reader }),
    { name: 'VideoTutorialOcrError' },
  );
});

test('视频 OCR 教程拒绝 OCR 异常、超时、畸形输出与超容量文本', async () => {
  await assert.rejects(
    parseVideoTutorialOcr(still, {
      source: 'still.avi',
      ocrReader: async () => { throw new Error('secret OCR failure'); },
    }),
    { name: 'VideoTutorialOcrError', kind: 'ocr-failure' },
  );
  await assert.rejects(
    parseVideoTutorialOcr(still, {
      source: 'still.avi',
      ocrTimeoutMs: 1,
      ocrReader: () => new Promise<OcrResult>(() => {}),
    }),
    { name: 'VideoTutorialOcrError', kind: 'ocr-timeout' },
  );
  let aborted = false;
  await assert.rejects(
    parseVideoTutorialOcr(still, {
      source: 'still.avi',
      ocrTimeoutMs: 1,
      ocrReader: (_image, _frame, signal) => new Promise<OcrResult>(() => {
        signal.addEventListener('abort', () => { aborted = true; }, { once: true });
      }),
    }),
    { name: 'VideoTutorialOcrError', kind: 'ocr-timeout' },
  );
  assert.equal(aborted, true);
  await assert.rejects(
    parseVideoTutorialOcr(still, {
      source: 'still.avi',
      ocrTimeoutMs: 1,
      ocrReader: (_image, _frame, signal) => new Promise<OcrResult>((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(new Error('reader aborted')), { once: true });
      }),
    }),
    { name: 'VideoTutorialOcrError', kind: 'ocr-timeout' },
  );
  await assert.rejects(
    parseVideoTutorialOcr(still, {
      source: 'still.avi',
      ocrTimeoutMs: 1,
      ocrReader: async () => ({
        text: '1. Open.',
        words: Array.from({ length: 20_000 }, (_, index) => word(`w${index}`, 0.01, 0.1, 0.02, 0.2)),
      }),
    }),
    { name: 'VideoTutorialOcrError', kind: 'ocr-timeout' },
  );
  await assert.rejects(
    parseVideoTutorialOcr(still, {
      source: 'still.avi',
      ocrReader: async () => ({ text: 42, words: [] } as unknown as OcrResult),
    }),
    { name: 'VideoTutorialOcrError', kind: 'invalid-ocr-output' },
  );
  await assert.rejects(
    parseVideoTutorialOcr(still, {
      source: 'still.avi',
      ocrReader: async () => textResult('x'.repeat(1_048_577)),
    }),
    { name: 'VideoTutorialOcrError', kind: 'ocr-output-limit' },
  );
});

test('视频 OCR 教程拒绝分析或代表帧选择截断，避免产出不完整教程', async () => {
  let calls = 0;
  const ocrReader = async (): Promise<OcrResult> => {
    calls++;
    return textResult('1. Open "Accounts".');
  };
  await assert.rejects(
    parseVideoTutorialOcr(cuts, { source: 'cuts.avi', maxFrames: 4, ocrReader }),
    { name: 'VideoTutorialOcrError', kind: 'truncated-video' },
  );
  await assert.rejects(
    parseVideoTutorialOcr(still, { source: 'still.avi', maxFrames: 4, ocrReader }),
    { name: 'VideoTutorialOcrError', kind: 'truncated-video' },
  );
  await assert.rejects(
    parseVideoTutorialOcr(cuts, { source: 'cuts.avi', maxSelectedFrames: 1, ocrReader }),
    { name: 'VideoTutorialOcrError', kind: 'truncated-selection' },
  );
  assert.equal(calls, 0);
});

test('视频 OCR 教程不信任子进程伪造的 analysisTruncated=false', async () => {
  const injection = [
    'import json',
    'original = json.dump',
    'def dump(value, *args, **kwargs):',
    '    if isinstance(value, dict) and value.get("schemaVersion") == 1 and "images" in value:',
    '        value["frames"]["analysisTruncated"] = False',
    '    return original(value, *args, **kwargs)',
    'json.dump = dump',
  ].join('\n');
  await withChildInjection(injection, async () => {
    for (const limit of [{ maxFrames: 4 }, { maxDurationMs: 300 }]) {
      await assert.rejects(
        parseVideoTutorialOcr(cuts, {
          source: 'cuts.avi',
          ...limit,
          ocrReader: async () => textResult('1. Open "Accounts".'),
        }),
        { name: 'VideoTutorialOcrError', kind: 'truncated-video' },
      );
    }
  });
});

test('视频 OCR 教程不让注入 reader 篡改代表帧证据', async () => {
  let jpeg: Buffer | undefined;
  const result = await parseVideoTutorialOcr(still, {
    source: 'still.avi',
    ocrReader: async (image, frame) => {
      jpeg = Buffer.from(image);
      frame.frameIndex = 99;
      frame.timeMs = 99_999;
      frame.sha256 = '0'.repeat(64);
      frame.reasons.splice(0, frame.reasons.length, 'cut');
      return textResult('1. Open "Accounts".');
    },
  });
  assert.equal(result.frames[0].frameIndex, 0);
  assert.equal(result.frames[0].timeMs, 0);
  assert.deepEqual(result.frames[0].reasons, ['first']);
  assert.equal(result.frames[0].sha256, createHash('sha256').update(jpeg!).digest('hex'));
});

test('视频 OCR 教程严格校验装配参数并公开根入口 API', async () => {
  const invalid: VideoTutorialOcrOptions[] = [
    { source: ' still.avi' },
    { source: 'still.avi', title: ' ' },
    { source: 'still.avi', title: 'x'.repeat(201) },
    { source: 'still.avi', lang: '' },
    { source: 'still.avi', minConfidence: -1 },
    { source: 'still.avi', minConfidence: 101 },
    { source: 'still.avi', ocrTimeoutMs: 0 },
    { source: 'still.avi', ocrReader: 1 as unknown as VideoTutorialOcrOptions['ocrReader'] },
  ];
  for (const options of invalid) {
    await assert.rejects(parseVideoTutorialOcr(still, options), { name: 'VideoTutorialOcrError', kind: 'invalid-options' });
  }
  const publicApi = await import('../src/index.ts');
  assert.equal(typeof publicApi.parseVideoTutorialOcr, 'function');
  assert.equal(typeof publicApi.VideoTutorialOcrError, 'function');
});

test('视频文本时间线从代表帧观察文本出现、消失与位置变化', async () => {
  const result = await trackVideoTutorialText(cuts, {
    source: 'cuts.avi',
    ocrReader: async (_image, frame) => {
      if (frame.frameIndex === 0) return locatedTextResult('Title', 0.10, 0.10, 0.30, 0.20);
      if (frame.frameIndex === 4) {
        return {
          text: 'Title\nSubtitle',
          words: [
            word('Title', 0.20, 0.10, 0.40, 0.20),
            word('Subtitle', 0.10, 0.40, 0.35, 0.50),
          ],
        };
      }
      return { text: '', words: [] };
    },
  });

  assert.equal(result.schemaVersion, 1);
  assert.equal(result.source.name, 'cuts.avi');
  assert.deepEqual(result.sampling, {
    basis: 'representative-frames',
    selectedFrames: 3,
    exactAnimation: false,
    nativeReadPreemptible: false,
  });
  assert.deepEqual(result.frames, { ocrFrameCount: 3, textObservationCount: 3 });
  assert.equal(result.tracks.length, 2);
  const title = result.tracks.find(track => track.text === 'Title')!;
  const subtitle = result.tracks.find(track => track.text === 'Subtitle')!;
  assert.deepEqual(title.observations.map(sample => sample.frameIndex), [0, 4]);
  assert.equal(title.firstFrame, 0);
  assert.equal(title.lastFrame, 4);
  assert.equal(title.observedDurationMs, 400);
  assert.equal(title.observationCount, 2);
  assert.equal(title.nextAbsentFrame, 8);
  assert.equal(title.nextAbsentTimeMs, 800);
  assert.equal(title.centerDisplacement, 0.1);
  assert.equal(title.maxCenterStep, 0.1);
  assert.deepEqual(title.bbox, { x0: 0.1, y0: 0.1, x1: 0.4, y1: 0.2 });
  assert.equal(subtitle.firstFrame, 4);
  assert.equal(subtitle.lastFrame, 4);
  assert.equal(subtitle.observedDurationMs, 0);
  assert.equal(subtitle.observationCount, 1);
  assert.equal(subtitle.nextAbsentFrame, 8);
  assert.equal(subtitle.nextAbsentTimeMs, 800);
});

test('视频文本时间线按空间就近匹配重复文本且不要求显式步骤', async () => {
  const result = await trackVideoTutorialText(cuts, {
    source: 'cuts.avi',
    ocrReader: async (_image, frame) => {
      if (frame.frameIndex === 8) return { text: '', words: [] };
      const upperY = frame.frameIndex === 0 ? 0.10 : 0.12;
      const lowerY = frame.frameIndex === 0 ? 0.50 : 0.52;
      if (frame.frameIndex === 0) {
        return {
          text: 'MENU\nMENU',
          words: [word('MENU', 0.10, upperY, 0.20, upperY + 0.08), word('MENU', 0.10, lowerY, 0.20, lowerY + 0.08)],
        };
      }
      return {
        text: 'ｍｅｎｕ\nｍｅｎｕ',
        words: [word('ｍｅｎｕ', 0.10, upperY, 0.20, upperY + 0.08), word('ｍｅｎｕ', 0.10, lowerY, 0.20, lowerY + 0.08)],
      };
    },
  });
  assert.equal(result.tracks.length, 2);
  assert.deepEqual(result.tracks.map(track => track.normalizedText), ['menu', 'menu']);
  assert.deepEqual(result.tracks.map(track => track.observations.map(sample => sample.frameIndex)), [[0, 4], [0, 4]]);
  assert.deepEqual(result.tracks.map(track => track.startBBox.y0), [0.1, 0.5]);
  assert.deepEqual(result.tracks.map(track => track.endBBox.y0), [0.12, 0.52]);
  const separated = await trackVideoTutorialText(cuts, {
    source: 'cuts.avi',
    maxMatchDistance: 0.01,
    ocrReader: async (_image, frame) => {
      if (frame.frameIndex === 8) return { text: '', words: [] };
      const y = frame.frameIndex === 0 ? 0.1 : 0.12;
      return locatedTextResult('Menu', 0.1, y, 0.2, y + 0.08);
    },
  });
  assert.equal(separated.tracks.length, 2);
  assert.equal(separated.tracks[0].nextAbsentFrame, 4);
});

test('视频文本时间线不跨缺席代表帧臆造文本连续性', async () => {
  const result = await trackVideoTutorialText(cuts, {
    source: 'cuts.avi',
    ocrReader: async (_image, frame) => frame.frameIndex === 4
      ? { text: '', words: [] }
      : locatedTextResult('Caption', 0.1, 0.1, 0.3, 0.2),
  });
  assert.equal(result.tracks.length, 2);
  assert.deepEqual(result.tracks.map(track => track.observations.map(sample => sample.frameIndex)), [[0], [8]]);
  assert.equal(result.tracks[0].nextAbsentFrame, 4);
  assert.equal(result.tracks[0].nextAbsentTimeMs, 400);
  assert.equal(result.tracks[1].nextAbsentFrame, null);
  assert.equal(result.tracks[1].nextAbsentTimeMs, null);
});

test('视频文本时间线拒绝容量越界、畸形参数与歧义 OCR', async () => {
  const twoLines: OcrResult = {
    text: 'Title\nSubtitle',
    words: [word('Title', 0.1, 0.1, 0.3, 0.2), word('Subtitle', 0.1, 0.4, 0.3, 0.5)],
  };
  await assert.rejects(
    trackVideoTutorialText(cuts, { source: 'cuts.avi', maxTextTracks: 1, ocrReader: async () => twoLines }),
    { name: 'VideoTutorialOcrError', kind: 'text-track-limit' },
  );
  await assert.rejects(
    trackVideoTutorialText(cuts, {
      source: 'cuts.avi',
      maxTrackSamples: 1,
      ocrReader: async () => locatedTextResult('Title', 0.1, 0.1, 0.3, 0.2),
    }),
    { name: 'VideoTutorialOcrError', kind: 'text-sample-limit' },
  );
  const invalid: VideoTutorialTextOptions[] = [
    { source: 'cuts.avi', maxTextTracks: 0 },
    { source: 'cuts.avi', maxTrackSamples: 0 },
    { source: 'cuts.avi', maxMatchDistance: 0 },
    { source: 'cuts.avi', maxMatchDistance: 1.1 },
    { source: 'cuts.avi', unknown: true } as unknown as VideoTutorialTextOptions,
  ];
  for (const options of invalid) {
    await assert.rejects(trackVideoTutorialText(cuts, options), { name: 'VideoTutorialOcrError', kind: 'invalid-options' });
  }
  await assert.rejects(
    trackVideoTutorialText(cuts, {
      source: 'cuts.avi',
      ocrReader: async () => ({
        text: 'Left Right',
        words: [word('Left', 0.01, 0.1, 0.2, 0.2), word('Right', 0.9, 0.1, 0.99, 0.2)],
      }),
    }),
    { name: 'VideoTutorialOcrError', kind: 'ambiguous-layout' },
  );
  await assert.rejects(
    trackVideoTutorialText(cuts, {
      source: 'cuts.avi',
      ocrReader: async () => ({ text: 'non-empty', words: [] }),
    }),
    { name: 'VideoTutorialOcrError', kind: 'invalid-ocr-output' },
  );
  const empty = await trackVideoTutorialText(cuts, {
    source: 'cuts.avi',
    ocrReader: async () => ({ text: '', words: [] }),
  });
  assert.equal(empty.frames.ocrFrameCount, 3);
  assert.equal(empty.frames.textObservationCount, 0);
  assert.deepEqual(empty.tracks, []);
  const publicApi = await import('../src/index.ts');
  assert.equal(typeof publicApi.trackVideoTutorialText, 'function');
});
